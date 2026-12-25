import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import { ZodError } from 'zod';
import { CustomerMatchError } from '../../services/customerMatch.ts';
import { buildDayEndReport } from '../../services/dayEndReport.ts';
import { LedgerError, isLedgerError } from './errors.ts';
import {
  createLedgerLogger,
  outcomeForStatus,
  type LedgerLogger,
} from './log.ts';
import {
  archiveBodySchema,
  cancelBodySchema,
  createItemBodySchema,
  dayEndQuerySchema,
  paymentBodySchema,
  saleBodySchema,
  stockAdjustBodySchema,
} from './schemas.ts';
import type { AdminLedgerStore } from './types.ts';
import { captureServerError } from '../observability.ts';
import { withActor, type StaffRole } from './actor.ts';
import { requireRole, shopOf } from '../staff.ts';

type AuthRequest = Request & {
  user?: { uid?: string; email_verified?: boolean };
};

export type LedgerRouterDeps = {
  app: Express;
  requireAuth: RequestHandler;
  store: AdminLedgerStore;
  limiters: {
    sale: RequestHandler;
    payment: RequestHandler;
    correction: RequestHandler;
    itemCreate: RequestHandler;
    report: RequestHandler;
  };
  log?: LedgerLogger;
  /**
   * Decides which shop the call acts on and who is acting (see server/staff.ts).
   * Without one, every caller acts on their own shop as its owner.
   */
  resolveShop?: RequestHandler;
  /**
   * Runs before every ledger write (server/billing.ts): once a shop's trial or
   * paid period and grace have ended, the books are read-only. Reports never
   * pass it, so a shop can always see and download its own records.
   */
  /** Checks run before every write, after the shop is resolved (consent, billing). */
  writeGate?: RequestHandler | RequestHandler[];
};

const ownShop: RequestHandler = (req, _res, next) => {
  const user = (req as AuthRequest).user!;
  (req as Request & { shop?: unknown }).shop = {
    ownerId: user.uid!,
    role: 'owner',
    actor: { uid: user.uid!, role: 'owner', name: 'Owner' },
  };
  next();
};

const OWNER: StaffRole[] = ['owner'];
const ANY_STAFF: StaffRole[] = ['owner', 'cashier'];

function requireVerifiedOwner(req: AuthRequest, res: Response, next: NextFunction) {
  if (!req.user?.uid) {
    return res.status(401).json({
      error: 'Unauthorized: Missing authentication token.',
      code: 'shonchoy/unauthorized',
    });
  }
  if (!req.user.email_verified) {
    return res.status(403).json({
      error: 'A verified owner account is required.',
      code: 'shonchoy/forbidden',
    });
  }
  return next();
}

function sendError(res: Response, error: unknown): Response {
  if (error instanceof ZodError) {
    const path = error.issues[0]?.path?.join('.') || '';
    return res.status(400).json({
      error: path ? `Invalid request at ${path}` : 'Invalid request.',
      code: 'shonchoy/invalid-request',
    });
  }
  if (error instanceof CustomerMatchError) {
    return res.status(409).json({
      error: error.message,
      code: error.code,
      customerId: error.customerId,
    });
  }
  if (isLedgerError(error)) {
    return res.status(error.status).json({
      error: error.message,
      code: error.code,
      details: error.details,
    });
  }
  return res.status(500).json({
    error: 'The ledger request could not be completed.',
    code: 'shonchoy/invalid-request',
  });
}

/**
 * Mount additive B-1 ledger routes on an Express app.
 * Does not replace restore/advisor wiring in server.ts.
 */
export function mountLedgerRoutes(deps: LedgerRouterDeps): void {
  const { app, requireAuth, store, limiters } = deps;
  const log = deps.log ?? createLedgerLogger();

  const wrap =
    (
      route: string,
      requestIdOf: (req: Request) => string | undefined,
      handler: (req: AuthRequest, res: Response) => Promise<unknown>
    ): RequestHandler =>
    async (req, res) => {
      const started = Date.now();
      const authReq = req as AuthRequest;
      try {
        const body = await withActor(shopOf(req).actor, () => handler(authReq, res));
        if (res.headersSent) return;
        const replayed =
          body && typeof body === 'object' && 'replayed' in body
            ? Boolean((body as { replayed?: boolean }).replayed)
            : false;
        log({
          route,
          uid: authReq.user?.uid,
          requestId: requestIdOf(req),
          outcome: outcomeForStatus(200, replayed),
          ms: Date.now() - started,
        });
        return res.json(body);
      } catch (error) {
        const response = sendError(res, error);
        const status = response.statusCode || 500;
        if (status >= 500) {
          captureServerError(error, {
            route,
            status,
            requestId: (req as Request & { requestId?: string }).requestId,
            uid: authReq.user?.uid,
          });
        }
        const code =
          error instanceof LedgerError
            ? error.code
            : error instanceof CustomerMatchError
              ? error.code
              : error instanceof ZodError
                ? 'shonchoy/invalid-request'
                : undefined;
        log({
          route,
          uid: authReq.user?.uid,
          requestId: requestIdOf(req),
          outcome: outcomeForStatus(status),
          ms: Date.now() - started,
          code,
        });
      }
    };

  const resolveShop = deps.resolveShop ?? ownShop;
  // Cashiers can sell, take payments and see the day-end summary. Everything
  // that changes past records, prices or stock by hand stays with the owner.
  const gate = (limiter: RequestHandler, roles: StaffRole[] = OWNER) => [
    requireAuth,
    requireVerifiedOwner,
    resolveShop,
    requireRole(...roles),
    limiter,
  ];
  const writeGate = deps.writeGate ? [deps.writeGate].flat() : [];
  const writing = (limiter: RequestHandler, roles: StaffRole[] = OWNER) => [
    ...gate(limiter, roles),
    ...writeGate,
  ];

  app.post(
    '/api/v1/ledger/sales',
    ...writing(limiters.sale, ANY_STAFF),
    wrap(
      '/api/v1/ledger/sales',
      (req) => (req.body as { requestId?: string } | undefined)?.requestId,
      async (req) => {
        const body = saleBodySchema.parse(req.body);
        return store.createSale(shopOf(req).ownerId, body);
      }
    )
  );

  app.post(
    '/api/v1/ledger/payments',
    ...writing(limiters.payment, ANY_STAFF),
    wrap(
      '/api/v1/ledger/payments',
      (req) => (req.body as { transactionId?: string } | undefined)?.transactionId,
      async (req) => {
        const body = paymentBodySchema.parse(req.body);
        return store.recordPayment(shopOf(req).ownerId, body);
      }
    )
  );

  app.post(
    '/api/v1/ledger/invoices/:id/cancel',
    ...writing(limiters.correction),
    wrap(
      '/api/v1/ledger/invoices/:id/cancel',
      (req) => (req.body as { requestId?: string } | undefined)?.requestId,
      async (req) => {
        const body = cancelBodySchema.parse(req.body);
        const invoiceId = String(req.params.id || '');
        return store.cancelInvoice(shopOf(req).ownerId, { ...body, invoiceId });
      }
    )
  );

  app.post(
    '/api/v1/ledger/stock-adjustments',
    ...writing(limiters.correction),
    wrap(
      '/api/v1/ledger/stock-adjustments',
      (req) => (req.body as { requestId?: string } | undefined)?.requestId,
      async (req) => {
        const body = stockAdjustBodySchema.parse(req.body);
        return store.adjustStock(shopOf(req).ownerId, body);
      }
    )
  );

  app.post(
    '/api/v1/ledger/items',
    ...writing(limiters.itemCreate),
    wrap(
      '/api/v1/ledger/items',
      (req) => (req.body as { requestId?: string } | undefined)?.requestId,
      async (req) => {
        const body = createItemBodySchema.parse(req.body);
        return store.createItem(shopOf(req).ownerId, body);
      }
    )
  );

  app.post(
    '/api/v1/ledger/items/:id/archive',
    ...writing(limiters.correction),
    wrap(
      '/api/v1/ledger/items/:id/archive',
      (req) => (req.body as { requestId?: string } | undefined)?.requestId,
      async (req) => {
        const body = archiveBodySchema.parse(req.body);
        return store.archiveItem(shopOf(req).ownerId, {
          requestId: body.requestId,
          id: String(req.params.id || ''),
        });
      }
    )
  );

  app.post(
    '/api/v1/ledger/customers/:id/archive',
    ...writing(limiters.correction),
    wrap(
      '/api/v1/ledger/customers/:id/archive',
      (req) => (req.body as { requestId?: string } | undefined)?.requestId,
      async (req) => {
        const body = archiveBodySchema.parse(req.body);
        return store.archiveCustomer(shopOf(req).ownerId, {
          requestId: body.requestId,
          id: String(req.params.id || ''),
        });
      }
    )
  );

  // Day-end numbers must not depend on the client's capped live-listener window.
  app.get(
    '/api/v1/ledger/reports/day-end',
    ...gate(limiters.report, ANY_STAFF),
    wrap(
      '/api/v1/ledger/reports/day-end',
      () => undefined,
      async (req) => {
        const { day } = dayEndQuerySchema.parse(req.query);
        const { invoices, payments, creditNotes } = await store.dayEnd(
          shopOf(req).ownerId,
          day
        );
        return buildDayEndReport(day, invoices, payments, creditNotes);
      }
    )
  );

  // All-time money totals: the client listener keeps only the newest 400 rows.
  app.get(
    '/api/v1/ledger/reports/collections',
    ...gate(limiters.report),
    wrap(
      '/api/v1/ledger/reports/collections',
      () => undefined,
      async (req) => store.collections(shopOf(req).ownerId)
    )
  );
}
