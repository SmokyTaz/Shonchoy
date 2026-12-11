import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import type { Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import {
  billingState,
  extendPaidUntil,
  isPlanId,
  newBillingRecord,
  PLANS,
  shopPaymentReference,
  type BillingRecord,
  type BillingState,
  type PlanId,
} from '../domain/billing.ts';
import { captureServerError } from './observability.ts';
import { shopOf } from './staff.ts';

/** How long one server instance trusts a billing read before reading again. */
export const BILLING_CACHE_MS = 30_000;
const HISTORY_LIMIT = 24;

export const PAYMENT_METHODS = ['bkash', 'nagad', 'bank', 'cash', 'card', 'other'] as const;
export type PaymentMethodId = (typeof PAYMENT_METHODS)[number];

export type BillingEvent = {
  id: string;
  kind: 'payment';
  plan: PlanId;
  months: number;
  amount: number;
  method: PaymentMethodId;
  reference: string;
  paidUntil: string;
  recordedBy: string;
  recordedAt: string;
};

export class BillingError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export type PaymentInput = {
  requestId: string;
  plan: PlanId;
  months: number;
  amount: number;
  method: PaymentMethodId;
  reference: string;
  recordedBy: string;
};

/**
 * Billing records are written only by the server: the record itself on first
 * use (a fresh trial), and payments by an operator. Clients cannot read or
 * write them directly (firestore.rules).
 */
export interface BillingStore {
  /** The shop's record, starting a trial if it has none. */
  ensure(ownerId: string, now: Date): Promise<BillingRecord>;
  /** Idempotent by requestId: recording the same payment twice returns the first. */
  recordPayment(ownerId: string, input: PaymentInput, now: Date): Promise<{ record: BillingRecord; event: BillingEvent; replayed: boolean }>;
  history(ownerId: string, limit: number): Promise<BillingEvent[]>;
}

export function createMemoryBillingStore(): BillingStore & { records: Map<string, BillingRecord> } {
  const records = new Map<string, BillingRecord>();
  const events = new Map<string, BillingEvent[]>();
  return {
    records,
    async ensure(ownerId, now) {
      let record = records.get(ownerId);
      if (!record) {
        record = newBillingRecord(now);
        records.set(ownerId, record);
      }
      return { ...record };
    },
    async recordPayment(ownerId, input, now) {
      const list = events.get(ownerId) ?? [];
      const prior = list.find((e) => e.id === input.requestId);
      if (prior) return { record: { ...records.get(ownerId)! }, event: prior, replayed: true };
      const current = records.get(ownerId) ?? newBillingRecord(now);
      const paidUntil = extendPaidUntil(current, input.months, now);
      const record = { ...current, plan: input.plan, paidUntil };
      const event: BillingEvent = {
        id: input.requestId,
        kind: 'payment',
        plan: input.plan,
        months: input.months,
        amount: input.amount,
        method: input.method,
        reference: input.reference,
        paidUntil,
        recordedBy: input.recordedBy,
        recordedAt: now.toISOString(),
      };
      records.set(ownerId, record);
      events.set(ownerId, [...list, event]);
      return { record: { ...record }, event, replayed: false };
    },
    async history(ownerId, limit) {
      return [...(events.get(ownerId) ?? [])].reverse().slice(0, limit);
    },
  };
}

function toIso(value: unknown): string {
  if (value && typeof (value as { toDate?: unknown }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  if (value instanceof Date) return value.toISOString();
  return typeof value === 'string' ? value : '';
}

function readRecord(data: Record<string, unknown>): BillingRecord {
  return {
    plan: isPlanId(data.plan) ? data.plan : null,
    trialEndsAt: toIso(data.trialEndsAt),
    paidUntil: data.paidUntil ? toIso(data.paidUntil) : null,
  };
}

function readEvent(id: string, data: Record<string, unknown>): BillingEvent {
  return {
    id,
    kind: 'payment',
    plan: isPlanId(data.plan) ? data.plan : 'monthly',
    months: Number(data.months) || 0,
    amount: Number(data.amount) || 0,
    method: (PAYMENT_METHODS as readonly string[]).includes(String(data.method))
      ? (data.method as PaymentMethodId)
      : 'other',
    reference: String(data.reference ?? ''),
    paidUntil: toIso(data.paidUntil),
    recordedBy: String(data.recordedBy ?? ''),
    recordedAt: toIso(data.recordedAt),
  };
}

/** Paths: users/{ownerId}/billing/current and users/{ownerId}/billingEvents/{requestId}. */
export function createFirestoreBillingStore(db: Firestore): BillingStore {
  const recordRef = (ownerId: string) =>
    db.collection('users').doc(ownerId).collection('billing').doc('current');
  const eventsRef = (ownerId: string) =>
    db.collection('users').doc(ownerId).collection('billingEvents');
  const store = (record: BillingRecord, now: Date) => ({
    plan: record.plan,
    trialEndsAt: new Date(record.trialEndsAt),
    paidUntil: record.paidUntil ? new Date(record.paidUntil) : null,
    updatedAt: now,
  });
  return {
    async ensure(ownerId, now) {
      const ref = recordRef(ownerId);
      const snap = await ref.get();
      if (snap.exists) return readRecord(snap.data() as Record<string, unknown>);
      return db.runTransaction(async (tx) => {
        const again = await tx.get(ref);
        if (again.exists) return readRecord(again.data() as Record<string, unknown>);
        const record = newBillingRecord(now);
        tx.create(ref, { ...store(record, now), ownerId, createdAt: now });
        return record;
      });
    },
    async recordPayment(ownerId, input, now) {
      const ref = recordRef(ownerId);
      const eventRef = eventsRef(ownerId).doc(input.requestId);
      return db.runTransaction(async (tx) => {
        const [snap, prior] = await Promise.all([tx.get(ref), tx.get(eventRef)]);
        const current = snap.exists ? readRecord(snap.data() as Record<string, unknown>) : newBillingRecord(now);
        if (prior.exists) {
          return { record: current, event: readEvent(prior.id, prior.data() as Record<string, unknown>), replayed: true };
        }
        const paidUntil = extendPaidUntil(current, input.months, now);
        const record: BillingRecord = { ...current, plan: input.plan, paidUntil };
        const event: BillingEvent = {
          id: input.requestId,
          kind: 'payment',
          plan: input.plan,
          months: input.months,
          amount: input.amount,
          method: input.method,
          reference: input.reference,
          paidUntil,
          recordedBy: input.recordedBy,
          recordedAt: now.toISOString(),
        };
        if (snap.exists) tx.update(ref, store(record, now));
        else tx.create(ref, { ...store(record, now), ownerId, createdAt: now });
        tx.create(eventRef, {
          ...event,
          paidUntil: new Date(paidUntil),
          recordedAt: now,
          ownerId,
        });
        return { record, event, replayed: false };
      });
    },
    async history(ownerId, limit) {
      const snap = await eventsRef(ownerId).orderBy('recordedAt', 'desc').limit(limit).get();
      return snap.docs.map((d) => readEvent(d.id, d.data() as Record<string, unknown>));
    },
  };
}

/**
 * Reads a shop's billing state with a short per-instance cache, and turns it
 * into the checks the rest of the server needs.
 */
export function createBillingGuard(options: {
  store: BillingStore;
  now?: () => Date;
  cacheMs?: number;
}) {
  const now = options.now ?? (() => new Date());
  const cacheMs = options.cacheMs ?? BILLING_CACHE_MS;
  const cache = new Map<string, { record: BillingRecord; until: number }>();

  async function record(ownerId: string): Promise<BillingRecord> {
    const hit = cache.get(ownerId);
    const at = now().getTime();
    if (hit && hit.until > at) return hit.record;
    const fresh = await options.store.ensure(ownerId, now());
    if (cache.size > 5_000) cache.clear();
    cache.set(ownerId, { record: fresh, until: at + cacheMs });
    return fresh;
  }

  return {
    record,
    async state(ownerId: string): Promise<{ record: BillingRecord; state: BillingState }> {
      const r = await record(ownerId);
      return { record: r, state: billingState(r, now()) };
    },
    forget(ownerId: string) {
      cache.delete(ownerId);
    },
    /**
     * Ledger writes stop once the trial, or a paid period and its grace days,
     * have ended. Runs after the shop is resolved, so a cashier is checked
     * against the owner's subscription. If billing cannot be read, the write
     * goes ahead: a billing outage must never stop a shop from trading.
     */
    requireWritable: (async (req: Request, res: Response, next: NextFunction) => {
      let ownerId = '';
      try {
        ownerId = shopOf(req).ownerId;
        const r = await record(ownerId);
        const s = billingState(r, now());
        if (!s.writable) {
          return res.status(402).json({
            error: 'The Shonchoy subscription has ended, so the books are read-only. You can still see and download them. Paying restores full use.',
            code: 'shonchoy/billing-expired',
            details: { readOnlyAt: s.readOnlyAt },
          });
        }
      } catch (error) {
        captureServerError(error, { route: 'billing-guard', status: 200, uid: ownerId || undefined });
      }
      return next();
    }) as RequestHandler,
  };
}

export type BillingGuard = ReturnType<typeof createBillingGuard>;

export type BillingConfig = {
  /** Firebase uids allowed to record payments (SHONCHOY_ADMIN_UIDS). */
  adminUids: Set<string>;
};

export function billingConfigFromEnv(env: Record<string, string | undefined>): BillingConfig {
  return {
    adminUids: new Set(
      (env.SHONCHOY_ADMIN_UIDS ?? '')
        .split(',')
        .map((uid) => uid.trim())
        .filter((uid) => /^[A-Za-z0-9_-]{1,128}$/.test(uid))
    ),
  };
}

type AuthRequest = Request & {
  user?: { uid?: string; email?: string; email_verified?: boolean };
};

const paymentSchema = z
  .object({
    ownerId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/),
    requestId: z.string().regex(/^[A-Za-z0-9_-]{8,128}$/),
    plan: z.enum(['monthly', 'yearly']),
    /** How many months (monthly) or years (yearly) this payment covers. */
    periods: z.number().int().min(1).max(12),
    amount: z.number().nonnegative().max(1_000_000),
    method: z.enum(PAYMENT_METHODS),
    reference: z.string().trim().max(80),
  })
  .strict();

const lookupSchema = z.union([
  z.object({ email: z.string().trim().toLowerCase().email().max(254) }).strict(),
  z.object({ ownerId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) }).strict(),
]);

export function mountBillingRoutes(deps: {
  app: Express;
  requireAuth: RequestHandler;
  resolveShop: RequestHandler;
  limiter: RequestHandler;
  store: BillingStore;
  guard: BillingGuard;
  config: BillingConfig;
  /** Owner's uid and email for an email address (Firebase Auth), or null. */
  findOwner: (query: { email?: string; ownerId?: string }) => Promise<{ uid: string; email: string } | null>;
  businessNameOf: (ownerId: string) => Promise<string>;
  now?: () => Date;
}): void {
  const { app, requireAuth, resolveShop, limiter, store, guard, config } = deps;
  const now = deps.now ?? (() => new Date());

  const verified = (req: Request, res: Response, next: NextFunction) => {
    const user = (req as AuthRequest).user;
    if (!user?.uid) return res.status(401).json({ error: 'Unauthorized', code: 'shonchoy/unauthorized' });
    if (!user.email_verified) {
      return res.status(403).json({ error: 'A verified account is required.', code: 'shonchoy/forbidden' });
    }
    return next();
  };
  const isAdmin = (req: Request) => config.adminUids.has((req as AuthRequest).user?.uid ?? '');
  const adminOnly = (req: Request, res: Response, next: NextFunction) =>
    isAdmin(req)
      ? next()
      : res.status(403).json({ error: 'Only the Shonchoy operator can do this.', code: 'shonchoy/admin-only' });

  const fail = (res: Response, error: unknown, route: string, uid?: string) => {
    if (error instanceof z.ZodError) {
      return res.status(400).json({ error: 'Invalid request.', code: 'shonchoy/invalid-request' });
    }
    if (error instanceof BillingError) {
      return res.status(error.status).json({ error: error.message, code: error.code });
    }
    captureServerError(error, { route, status: 503, uid });
    return res.status(503).json({ error: 'Billing is unavailable. Try again.', code: 'shonchoy/unavailable' });
  };

  const plans = () =>
    (Object.keys(PLANS) as PlanId[]).map((id) => ({
      id,
      months: PLANS[id].months,
      priceBdt: PLANS[id].priceBdt,
    }));

  const view = async (ownerId: string, full: boolean) => {
    const { record, state } = await guard.state(ownerId);
    const base = {
      plan: record.plan,
      ...state,
      trialEndsAt: record.trialEndsAt,
      paidUntil: record.paidUntil,
    };
    if (!full) return base;
    return {
      ...base,
      reference: shopPaymentReference(ownerId),
      plans: plans(),
      history: await store.history(ownerId, HISTORY_LIMIT),
    };
  };

  // The shop's plan as the owner (full) or a cashier (status only) sees it.
  app.get('/api/v1/billing', requireAuth, verified, resolveShop, limiter, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    const shop = shopOf(req);
    try {
      return res.json({
        role: shop.role,
        admin: isAdmin(req),
        ...(await view(shop.ownerId, shop.role === 'owner')),
      });
    } catch (error) {
      return fail(res, error, '/api/v1/billing', shop.ownerId);
    }
  });

  app.post('/api/v1/billing/admin/lookup', requireAuth, verified, adminOnly, limiter, async (req, res) => {
    res.set('Cache-Control', 'no-store');
    try {
      const query = lookupSchema.parse(req.body);
      const owner = await deps.findOwner(query);
      if (!owner) {
        return res.status(404).json({ error: 'No Shonchoy account matches.', code: 'shonchoy/shop-not-found' });
      }
      return res.json({
        ownerId: owner.uid,
        email: owner.email,
        businessName: await deps.businessNameOf(owner.uid),
        ...(await view(owner.uid, true)),
      });
    } catch (error) {
      return fail(res, error, '/api/v1/billing/admin/lookup', (req as AuthRequest).user?.uid);
    }
  });

  app.post('/api/v1/billing/admin/payments', requireAuth, verified, adminOnly, limiter, async (req, res) => {
    const admin = (req as AuthRequest).user!;
    try {
      const body = paymentSchema.parse(req.body);
      const owner = await deps.findOwner({ ownerId: body.ownerId });
      if (!owner) {
        return res.status(404).json({ error: 'No Shonchoy account matches.', code: 'shonchoy/shop-not-found' });
      }
      const result = await store.recordPayment(
        body.ownerId,
        {
          requestId: body.requestId,
          plan: body.plan,
          months: PLANS[body.plan].months * body.periods,
          amount: body.amount,
          method: body.method,
          reference: body.reference,
          recordedBy: admin.email || admin.uid!,
        },
        now()
      );
      guard.forget(body.ownerId);
      return res.json({ replayed: result.replayed, event: result.event, ...(await view(body.ownerId, true)) });
    } catch (error) {
      return fail(res, error, '/api/v1/billing/admin/payments', admin.uid);
    }
  });
}
