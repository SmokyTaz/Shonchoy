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
/**
 * When a fresh billing read fails, a record this instance read successfully
 * within this window may still decide a write. Older than this, or never read,
 * and money writes stop (503) until billing can be read again.
 */
export const BILLING_STALE_MAX_MS = 10 * 60_000;
/** How long a billing read may take before it counts as failed. */
export const BILLING_READ_TIMEOUT_MS = 3_000;

/** The exact price of a payment: the plan's price times the periods it covers. */
export function expectedPaymentBdt(plan: PlanId, periods: number): number {
  return PLANS[plan].priceBdt * periods;
}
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
      if (prior) {
        assertSameReplay(prior, input);
        return { record: { ...records.get(ownerId)! }, event: prior, replayed: true };
      }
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

/** A retried payment must be the same payment; a reused request id with other details is refused. */
function assertSameReplay(prior: BillingEvent, input: PaymentInput): void {
  if (prior.plan !== input.plan || prior.months !== input.months || prior.amount !== input.amount) {
    throw new BillingError(
      'shonchoy/billing-request-reused',
      'This payment id was already used for a different payment. Start a new payment.',
      409
    );
  }
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Billing read did not answer within ${ms} ms`)), ms);
    promise.then(
      (value) => { clearTimeout(timer); resolve(value); },
      (error) => { clearTimeout(timer); reject(error); }
    );
  });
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
          const event = readEvent(prior.id, prior.data() as Record<string, unknown>);
          assertSameReplay(event, input);
          return { record: current, event, replayed: true };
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
  staleMaxMs?: number;
  readTimeoutMs?: number;
}) {
  const now = options.now ?? (() => new Date());
  const cacheMs = options.cacheMs ?? BILLING_CACHE_MS;
  const staleMaxMs = options.staleMaxMs ?? BILLING_STALE_MAX_MS;
  const readTimeoutMs = options.readTimeoutMs ?? BILLING_READ_TIMEOUT_MS;
  // readAt is when the record was last read successfully.
  const cache = new Map<string, { record: BillingRecord; readAt: number }>();

  async function record(ownerId: string): Promise<BillingRecord> {
    const hit = cache.get(ownerId);
    const at = now().getTime();
    if (hit && hit.readAt + cacheMs > at) return hit.record;
    const fresh = await withTimeout(options.store.ensure(ownerId, now()), readTimeoutMs);
    if (cache.size > 5_000) cache.clear();
    cache.set(ownerId, { record: fresh, readAt: at });
    return fresh;
  }

  /** A record read successfully within the stale window, for when a fresh read fails. */
  function lastKnown(ownerId: string): BillingRecord | null {
    const hit = cache.get(ownerId);
    if (!hit) return null;
    return now().getTime() - hit.readAt <= staleMaxMs ? hit.record : null;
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
     * against the owner's subscription. If billing cannot be read, the last
     * record this instance read in the past BILLING_STALE_MAX_MS decides;
     * without one, the write is refused with 503 so nothing is recorded on an
     * unknown entitlement. Reads, reports and exports never pass this guard.
     * The offline queue keeps a refused sale and sends it again later.
     */
    requireWritable: (async (req: Request, res: Response, next: NextFunction) => {
      let ownerId = '';
      let r: BillingRecord | null = null;
      try {
        ownerId = shopOf(req).ownerId;
        r = await record(ownerId);
      } catch (error) {
        captureServerError(error, { route: 'billing-guard', status: 503, uid: ownerId || undefined });
        r = ownerId ? lastKnown(ownerId) : null;
        if (!r) {
          res.setHeader('Retry-After', '30');
          return res.status(503).json({
            error: 'Shonchoy could not check the subscription just now, so nothing was saved. Try again in a moment.',
            code: 'shonchoy/billing-unavailable',
          });
        }
      }
      const s = billingState(r, now());
      if (!s.writable) {
        return res.status(402).json({
          error: 'The Shonchoy subscription has ended, so the books are read-only. You can still see and download them. Paying restores full use.',
          code: 'shonchoy/billing-expired',
          details: { readOnlyAt: s.readOnlyAt },
        });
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
    /** Whole taka; must equal the plan's price times the periods (no partial or zero payments). */
    amount: z.number().int().positive().max(1_000_000),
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
      const expected = expectedPaymentBdt(body.plan, body.periods);
      if (body.amount !== expected) {
        return res.status(400).json({
          error: `This payment must be exactly ৳${expected.toLocaleString('en-US')} for ${body.periods} ${body.plan === 'yearly' ? 'year' : 'month'}${body.periods === 1 ? '' : 's'}. Record the right amount, or settle a partial or extra payment with the shop first.`,
          code: 'shonchoy/billing-amount-mismatch',
          details: { expected },
        });
      }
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
