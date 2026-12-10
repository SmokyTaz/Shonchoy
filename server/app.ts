import path from 'path';
import { readFileSync } from 'node:fs';
import { getFirestore, type Firestore } from 'firebase-admin/firestore';
import { ZodError } from 'zod';
import express, {
  type Express,
  type Request,
  type RequestHandler,
} from 'express';
import { cert, getApp, getApps, initializeApp, type App } from 'firebase-admin/app';
import { getAuth, type Auth, type DecodedIdToken } from 'firebase-admin/auth';
import {
  applyEmulatorEnvironment,
  PRODUCTION_MARKER_FILE,
  resolveFirebaseTarget,
  STAGING_MARKER_FILE,
  type FirebaseTarget,
} from '../services/firebaseTarget.ts';
import { resolveProductionRuntime } from './productionFirebase.ts';
import { resolveStagingRuntime } from './stagingFirebase.ts';
import { restoreLedger, RestoreConflict } from './restoreLedger.ts';
import {
  createFirestoreRateLimitStore,
  createRateLimiter,
  securityHeaders,
  type RateLimitStore,
} from './httpGuards.ts';
import { createAdminLedgerStore } from './ledger/adminStore.ts';
import { createLedgerLogger } from './ledger/log.ts';
import { mountLedgerRoutes } from './ledger/routes.ts';

export type AuthRequest = Request & {
  user?: DecodedIdToken;
};

export type CreateAppOptions = {
  env?: NodeJS.ProcessEnv;
  adminApp?: App;
  adminAuth?: Auth;
  database?: Firestore;
  rateLimitStore?: RateLimitStore;
  serveSpa?: boolean;
};

function initFirebase(env: NodeJS.ProcessEnv): {
  target: FirebaseTarget;
  adminApp: App;
  adminAuth: Auth;
  database: Firestore;
} {
  const target = resolveFirebaseTarget(env);
  if (target.mode === 'emulator') {
    applyEmulatorEnvironment(env, target);
  }
  const staging = resolveStagingRuntime(target, env, () =>
    readFileSync(path.resolve(process.cwd(), 'dist', STAGING_MARKER_FILE), 'utf8')
  );
  const production = staging
    ? null
    : resolveProductionRuntime(target, env, () =>
        readFileSync(path.resolve(process.cwd(), 'dist', PRODUCTION_MARKER_FILE), 'utf8')
      );
  let adminApp: App;
  if (staging) {
    try {
      adminApp = initializeApp(
        { projectId: target.projectId, credential: cert(staging) },
        'shonchoy-staging'
      );
    } catch (cause) {
      throw new Error('Unable to initialize Firebase Admin with the dedicated staging service account.', { cause });
    }
  } else if (production) {
    try {
      adminApp = initializeApp(
        { projectId: target.projectId, credential: cert(production) },
        'shonchoy-production'
      );
    } catch (cause) {
      throw new Error('Unable to initialize Firebase Admin with the dedicated production service account.', { cause });
    }
  } else {
    adminApp = getApps().length ? getApp() : initializeApp({ projectId: target.projectId });
  }
  const database =
    target.mode === 'hosted' && target.firestoreDatabaseId
      ? getFirestore(adminApp, target.firestoreDatabaseId)
      : getFirestore(adminApp);
  return { target, adminApp, adminAuth: getAuth(adminApp), database };
}

/**
 * Build the Express app without listening. Used by local `server.ts` and the
 * Vercel `api/entry.ts` → bundled `api/index.js` entry. Additive B-1 ledger routes are mounted; browser
 * Firestore writes remain unchanged until B-2.
 */
export async function createApp(options: CreateAppOptions = {}): Promise<Express> {
  const env = options.env ?? process.env;
  const boot =
    options.adminApp && options.adminAuth && options.database
      ? {
          target: resolveFirebaseTarget(env),
          adminApp: options.adminApp,
          adminAuth: options.adminAuth,
          database: options.database,
        }
      : initFirebase(env);

  if (!options.adminApp && boot.target.mode === 'emulator') {
    console.log(
      `Shonchoy local Firebase: emulator project ${boot.target.projectId}, Firestore ${boot.target.firestoreEmulatorHost}, Auth ${boot.target.authEmulatorHost}. Set SHONCHOY_ALLOW_HOSTED_FIREBASE=1 to use the hosted project instead.`
    );
  } else if (!options.adminApp && env.NODE_ENV !== 'production' && boot.target.mode === 'hosted') {
    console.warn(
      `Shonchoy local Firebase: using hosted project ${boot.target.projectId} because SHONCHOY_ALLOW_HOSTED_FIREBASE=1.`
    );
  }

  const app = express();
  app.disable('x-powered-by');
  app.use(
    securityHeaders({
      production: env.NODE_ENV === 'production',
      enforceCsp: env.SHONCHOY_CSP_ENFORCE === '1',
    })
  );

  const requireAuth: RequestHandler = async (req, res, next) => {
    const authReq = req as AuthRequest;
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Unauthorized: Missing authentication token.' });
    }
    const token = authHeader.slice('Bearer '.length).trim();
    if (!token) {
      return res.status(401).json({ error: 'Unauthorized: Empty authentication token.' });
    }
    try {
      authReq.user = await boot.adminAuth.verifyIdToken(token);
      return next();
    } catch (err) {
      const code =
        typeof (err as { code?: unknown }).code === 'string'
          ? (err as { code: string }).code
          : 'auth/unknown';
      console.warn(`Firebase ID token verification failed (${code}).`);
      return res.status(401).json({ error: 'Unauthorized: Invalid or expired session.' });
    }
  };

  const rateLimits = options.rateLimitStore ?? createFirestoreRateLimitStore(boot.database);
  const perOwner = (
    windowMs: number,
    max: number,
    scope: string,
    onStoreError: 'fail-open' | 'fail-closed'
  ) =>
    createRateLimiter({
      windowMs,
      max,
      scope,
      store: rateLimits,
      onStoreError,
      key: (req) => (req as AuthRequest).user?.uid,
    });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.post(
    '/api/v1/restore',
    requireAuth,
    perOwner(10 * 60_000, 5, 'restore', 'fail-closed'),
    express.json({ limit: '4mb' }),
    async (req: AuthRequest, res) => {
      if (!req.user?.email_verified) {
        return res.status(403).json({ error: 'A verified owner account is required.' });
      }
      try {
        return res.json(await restoreLedger(boot.database, req.user.uid, req.body));
      } catch (error) {
        if (error instanceof ZodError) {
          return res.status(400).json({ error: 'Invalid backup at ' + error.issues[0].path.join('.') });
        }
        if (error instanceof RestoreConflict) {
          return res.status(409).json({ error: error.message });
        }
        return res
          .status(409)
          .json({ error: 'Restore could not commit. Check database access, backup size and record conflicts.' });
      }
    }
  );

  app.use(express.json({ limit: '100kb' }));

  mountLedgerRoutes({
    app,
    requireAuth,
    store: createAdminLedgerStore(boot.database),
    log: createLedgerLogger(),
    limiters: {
      sale: perOwner(60_000, 120, 'sale', 'fail-open'),
      payment: perOwner(60_000, 120, 'payment', 'fail-open'),
      correction: perOwner(60_000, 60, 'correction', 'fail-open'),
      itemCreate: perOwner(10 * 60_000, 300, 'item-create', 'fail-open'),
      // Both reports walk the owner's full history, so they share one bucket.
      report: perOwner(60_000, 60, 'report', 'fail-open'),
    },
  });

  const serveSpa = options.serveSpa !== false;
  if (serveSpa) {
    if (env.NODE_ENV !== 'production') {
      const { createServer: createViteServer } = await import('vite');
      const vite = await createViteServer({
        server: { middlewareMode: true },
        appType: 'spa',
      });
      app.use(vite.middlewares);
    } else {
      const distPath = path.resolve(process.cwd(), 'dist');
      app.use(express.static(distPath));
      app.get('/{*path}', (_req, res) => {
        res.sendFile(path.join(distPath, 'index.html'));
      });
    }
  }

  return app;
}
