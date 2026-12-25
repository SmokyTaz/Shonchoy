import type { Express, NextFunction, Request, RequestHandler, Response } from 'express';
import { FieldValue, type Firestore } from 'firebase-admin/firestore';
import { z } from 'zod';
import type { Actor, StaffRole } from './ledger/actor.ts';
import { captureServerError } from './observability.ts';

/** Most staff (active members plus open invites) one shop can have. */
export const MAX_STAFF_PER_SHOP = 10;
/**
 * How long one server instance trusts a membership check before asking again.
 * Zero: every cashier request reads the staff record, so a removal takes effect
 * on the next request on every server instance (Fahad's review, FR-07). The
 * cost is one document read per cashier request; owners on their own shop skip it.
 */
export const MEMBERSHIP_CACHE_MS = 0;
export const SHOP_HEADER = 'x-shonchoy-shop';

export type StaffMember = {
  uid: string;
  name: string;
  email: string;
  role: 'cashier';
  active: boolean;
  addedAt: string;
};

export type StaffInvite = {
  email: string;
  ownerId: string;
  role: 'cashier';
  businessName: string;
  invitedAt: string;
};

export type ShopAccess = { ownerId: string; role: StaffRole; actor: Actor };

export class StaffError extends Error {
  readonly code: string;
  readonly status: number;
  constructor(code: string, message: string, status: number) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export interface StaffStore {
  /** Active or removed membership of uid in ownerId's shop. */
  getMember(ownerId: string, uid: string): Promise<StaffMember | null>;
  /** The shop uid works in as staff, if any. */
  membershipOf(uid: string): Promise<{ ownerId: string; role: 'cashier' } | null>;
  inviteFor(email: string): Promise<StaffInvite | null>;
  list(ownerId: string): Promise<{ members: StaffMember[]; invites: StaffInvite[] }>;
  invite(ownerId: string, email: string, businessName: string, now: Date): Promise<StaffInvite>;
  revokeInvite(ownerId: string, email: string): Promise<void>;
  accept(uid: string, email: string, name: string, ownerId: string, now: Date): Promise<StaffMember>;
  decline(email: string): Promise<void>;
  /** Ends a membership; called by the owner (remove) or the member (leave). */
  remove(ownerId: string, uid: string, now: Date): Promise<void>;
}

export function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

const emailSchema = z
  .string()
  .trim()
  .max(254)
  .email()
  .transform(normalizeEmail)
  .refine((email) => !email.includes('/'));

function iso(value: unknown): string {
  if (value && typeof (value as { toDate?: unknown }).toDate === 'function') {
    return (value as { toDate: () => Date }).toDate().toISOString();
  }
  if (value instanceof Date) return value.toISOString();
  return typeof value === 'string' ? value : '';
}

// ---------------------------------------------------------------------------
// In-memory store (unit tests)
// ---------------------------------------------------------------------------

export function createMemoryStaffStore(): StaffStore {
  const members = new Map<string, StaffMember & { ownerId: string }>();
  const invites = new Map<string, StaffInvite>();
  const key = (ownerId: string, uid: string) => `${ownerId}/${uid}`;
  const openCount = (ownerId: string) =>
    [...members.values()].filter((m) => m.ownerId === ownerId && m.active).length +
    [...invites.values()].filter((i) => i.ownerId === ownerId).length;
  return {
    async getMember(ownerId, uid) {
      const m = members.get(key(ownerId, uid));
      if (!m) return null;
      const { ownerId: _o, ...rest } = m;
      return rest;
    },
    async membershipOf(uid) {
      const m = [...members.values()].find((x) => x.uid === uid && x.active);
      return m ? { ownerId: m.ownerId, role: 'cashier' } : null;
    },
    async inviteFor(email) {
      return invites.get(email) ?? null;
    },
    async list(ownerId) {
      return {
        members: [...members.values()]
          .filter((m) => m.ownerId === ownerId && m.active)
          .map(({ ownerId: _o, ...rest }) => rest),
        invites: [...invites.values()].filter((i) => i.ownerId === ownerId),
      };
    },
    async invite(ownerId, email, businessName, now) {
      const existing = invites.get(email);
      if (existing && existing.ownerId !== ownerId) {
        throw new StaffError('shonchoy/staff-invite-taken', 'This email already has an invite from another shop.', 409);
      }
      if (existing) return existing;
      if (openCount(ownerId) >= MAX_STAFF_PER_SHOP) {
        throw new StaffError('shonchoy/staff-limit', `A shop can have at most ${MAX_STAFF_PER_SHOP} staff.`, 409);
      }
      const invite: StaffInvite = { email, ownerId, role: 'cashier', businessName, invitedAt: now.toISOString() };
      invites.set(email, invite);
      return invite;
    },
    async revokeInvite(ownerId, email) {
      if (invites.get(email)?.ownerId === ownerId) invites.delete(email);
    },
    async accept(uid, email, name, ownerId, now) {
      const invite = invites.get(email);
      if (!invite || invite.ownerId !== ownerId) {
        throw new StaffError('shonchoy/staff-invite-missing', 'This invite is no longer open.', 404);
      }
      if ([...members.values()].some((m) => m.uid === uid && m.active)) {
        throw new StaffError('shonchoy/staff-already-member', 'Leave your current shop first.', 409);
      }
      const member = { uid, name, email, role: 'cashier' as const, active: true, addedAt: now.toISOString(), ownerId };
      members.set(key(ownerId, uid), member);
      invites.delete(email);
      const { ownerId: _o, ...rest } = member;
      return rest;
    },
    async decline(email) {
      invites.delete(email);
    },
    async remove(ownerId, uid) {
      const m = members.get(key(ownerId, uid));
      if (m) m.active = false;
    },
  };
}

// ---------------------------------------------------------------------------
// Firestore store
//
//   users/{ownerId}/staff/{uid}   member record (kept after removal, active=false)
//   staffMemberships/{uid}        which shop uid works in (one at a time)
//   staffInvites/{email}          open invite, deleted on accept/decline/revoke
//
// All three are written only by the server. Firestore rules let a cashier read
// the shop's records when users/{ownerId}/staff/{uid}.active is true.
// ---------------------------------------------------------------------------

export function createFirestoreStaffStore(db: Firestore): StaffStore {
  const memberRef = (ownerId: string, uid: string) => db.doc(`users/${ownerId}/staff/${uid}`);
  const membershipRef = (uid: string) => db.doc(`staffMemberships/${uid}`);
  const inviteRef = (email: string) => db.doc(`staffInvites/${email}`);
  const toMember = (data: FirebaseFirestore.DocumentData): StaffMember => ({
    uid: String(data.uid),
    name: String(data.name ?? ''),
    email: String(data.email ?? ''),
    role: 'cashier',
    active: data.active === true,
    addedAt: iso(data.addedAt),
  });
  const toInvite = (data: FirebaseFirestore.DocumentData): StaffInvite => ({
    email: String(data.email),
    ownerId: String(data.ownerId),
    role: 'cashier',
    businessName: String(data.businessName ?? ''),
    invitedAt: iso(data.invitedAt),
  });

  return {
    async getMember(ownerId, uid) {
      const snap = await memberRef(ownerId, uid).get();
      return snap.exists ? toMember(snap.data()!) : null;
    },
    async membershipOf(uid) {
      const snap = await membershipRef(uid).get();
      const data = snap.data();
      return snap.exists && data?.active === true ? { ownerId: String(data.ownerId), role: 'cashier' } : null;
    },
    async inviteFor(email) {
      const snap = await inviteRef(email).get();
      return snap.exists ? toInvite(snap.data()!) : null;
    },
    async list(ownerId) {
      const [members, invites] = await Promise.all([
        db.collection(`users/${ownerId}/staff`).where('active', '==', true).get(),
        db.collection('staffInvites').where('ownerId', '==', ownerId).get(),
      ]);
      return {
        members: members.docs.map((d) => toMember(d.data())),
        invites: invites.docs.map((d) => toInvite(d.data())),
      };
    },
    async invite(ownerId, email, businessName, now) {
      return db.runTransaction(async (tx) => {
        const ref = inviteRef(email);
        const existing = await tx.get(ref);
        if (existing.exists) {
          const invite = toInvite(existing.data()!);
          if (invite.ownerId !== ownerId) {
            throw new StaffError('shonchoy/staff-invite-taken', 'This email already has an invite from another shop.', 409);
          }
          return invite;
        }
        const [active, open] = await Promise.all([
          tx.get(db.collection(`users/${ownerId}/staff`).where('active', '==', true)),
          tx.get(db.collection('staffInvites').where('ownerId', '==', ownerId)),
        ]);
        if (active.size + open.size >= MAX_STAFF_PER_SHOP) {
          throw new StaffError('shonchoy/staff-limit', `A shop can have at most ${MAX_STAFF_PER_SHOP} staff.`, 409);
        }
        tx.create(ref, { email, ownerId, role: 'cashier', businessName, invitedAt: now });
        return { email, ownerId, role: 'cashier', businessName, invitedAt: now.toISOString() };
      });
    },
    async revokeInvite(ownerId, email) {
      await db.runTransaction(async (tx) => {
        const snap = await tx.get(inviteRef(email));
        if (snap.exists && snap.data()!.ownerId === ownerId) tx.delete(inviteRef(email));
      });
    },
    async accept(uid, email, name, ownerId, now) {
      return db.runTransaction(async (tx) => {
        const [invite, membership] = await Promise.all([tx.get(inviteRef(email)), tx.get(membershipRef(uid))]);
        if (!invite.exists || invite.data()!.ownerId !== ownerId) {
          throw new StaffError('shonchoy/staff-invite-missing', 'This invite is no longer open.', 404);
        }
        if (membership.exists && membership.data()!.active === true) {
          throw new StaffError('shonchoy/staff-already-member', 'Leave your current shop first.', 409);
        }
        const record = { uid, name, email, role: 'cashier', active: true, addedAt: now };
        tx.set(memberRef(ownerId, uid), record);
        tx.set(membershipRef(uid), { ownerId, role: 'cashier', active: true, updatedAt: now });
        tx.delete(inviteRef(email));
        return { uid, name, email, role: 'cashier' as const, active: true, addedAt: now.toISOString() };
      });
    },
    async decline(email) {
      await inviteRef(email).delete();
    },
    async remove(ownerId, uid, now) {
      await db.runTransaction(async (tx) => {
        const [member, membership] = await Promise.all([tx.get(memberRef(ownerId, uid)), tx.get(membershipRef(uid))]);
        if (member.exists) tx.update(memberRef(ownerId, uid), { active: false, removedAt: now });
        if (membership.exists && membership.data()!.ownerId === ownerId) {
          tx.update(membershipRef(uid), { active: false, updatedAt: FieldValue.serverTimestamp() });
        }
      });
    },
  };
}

// ---------------------------------------------------------------------------
// Which shop a request acts on, and who is acting
// ---------------------------------------------------------------------------

type AuthRequest = Request & {
  user?: { uid?: string; email?: string; email_verified?: boolean; name?: string };
  shop?: ShopAccess;
};

export function shopOf(req: Request): ShopAccess {
  const shop = (req as AuthRequest).shop;
  if (!shop) throw new Error('resolveShop must run before shopOf');
  return shop;
}

function displayName(user: NonNullable<AuthRequest['user']>): string {
  const raw = user.name || (user.email ? user.email.split('@')[0] : '') || 'Staff';
  return raw.slice(0, 80);
}

/**
 * Decide which shop a ledger call acts on. With no shop header, or the
 * caller's own uid, it is the caller's own shop. Any other shop id needs an
 * active staff record there, read on every request by default (cacheMs 0), so
 * a removal anywhere is refused everywhere on the next call.
 */
export function createShopResolver(options: {
  store: StaffStore;
  now?: () => number;
  cacheMs?: number;
}) {
  const now = options.now ?? Date.now;
  const cacheMs = options.cacheMs ?? MEMBERSHIP_CACHE_MS;
  const cache = new Map<string, number>();
  const middleware: RequestHandler = async (req, res, next) => {
    const authReq = req as AuthRequest;
    const user = authReq.user;
    if (!user?.uid) return res.status(401).json({ error: 'Unauthorized', code: 'shonchoy/unauthorized' });
    const header = req.headers[SHOP_HEADER];
    const requested = (Array.isArray(header) ? header[0] : header)?.trim();
    const name = displayName(user);
    if (!requested || requested === user.uid) {
      authReq.shop = { ownerId: user.uid, role: 'owner', actor: { uid: user.uid, role: 'owner', name } };
      return next();
    }
    if (!/^[A-Za-z0-9_-]{1,128}$/.test(requested)) {
      return res.status(400).json({ error: 'Invalid shop.', code: 'shonchoy/invalid-request' });
    }
    const cacheKey = `${requested}/${user.uid}`;
    const cachedUntil = cache.get(cacheKey) ?? 0;
    if (cachedUntil <= now()) {
      try {
        const member = await options.store.getMember(requested, user.uid);
        if (!member?.active) {
          cache.delete(cacheKey);
          return res.status(403).json({ error: 'You are not staff at this shop.', code: 'shonchoy/not-staff' });
        }
        if (cacheMs > 0) {
          cache.set(cacheKey, now() + cacheMs);
          if (cache.size > 5_000) cache.clear();
        }
      } catch (error) {
        captureServerError(error, { route: 'staff:resolve', status: 503, uid: user.uid });
        return res.status(503).json({ error: 'Could not check staff access. Please try again.', code: 'shonchoy/unavailable' });
      }
    }
    authReq.shop = { ownerId: requested, role: 'cashier', actor: { uid: user.uid, role: 'cashier', name } };
    return next();
  };
  return {
    middleware,
    forget(ownerId: string, uid: string) {
      cache.delete(`${ownerId}/${uid}`);
    },
  };
}

export function requireRole(...roles: StaffRole[]): RequestHandler {
  return (req: Request, res: Response, next: NextFunction) => {
    const shop = (req as AuthRequest).shop;
    if (!shop || !roles.includes(shop.role)) {
      return res.status(403).json({
        error: 'Only the shop owner can do this.',
        code: 'shonchoy/owner-only',
      });
    }
    return next();
  };
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

function requireVerified(req: AuthRequest, res: Response, next: NextFunction) {
  if (!req.user?.uid) return res.status(401).json({ error: 'Unauthorized', code: 'shonchoy/unauthorized' });
  if (!req.user.email_verified || !req.user.email) {
    return res.status(403).json({ error: 'A verified account is required.', code: 'shonchoy/forbidden' });
  }
  return next();
}

/**
 * GET  /api/v1/staff/me                       session for this person, plus any open invite
 * POST /api/v1/staff/accept   { ownerId }     join the shop that invited this email
 * POST /api/v1/staff/decline                  drop the open invite
 * POST /api/v1/staff/leave                    stop working at the current shop
 * GET  /api/v1/staff                          owner: members and open invites
 * POST /api/v1/staff/invites  { email }       owner: invite a cashier
 * POST /api/v1/staff/invites/revoke { email } owner: withdraw an invite
 * POST /api/v1/staff/members/:uid/remove      owner: remove a cashier
 */
export function mountStaffRoutes(deps: {
  app: Express;
  requireAuth: RequestHandler;
  limiter: RequestHandler;
  store: StaffStore;
  resolver: ReturnType<typeof createShopResolver>;
  businessNameOf: (ownerId: string) => Promise<string>;
  now?: () => Date;
}): void {
  const { app, requireAuth, limiter, store, resolver } = deps;
  const now = deps.now ?? (() => new Date());
  const pre = [requireAuth, requireVerified, limiter] as RequestHandler[];
  const handle =
    (route: string, fn: (req: AuthRequest, res: Response) => Promise<unknown>): RequestHandler =>
    async (req, res) => {
      try {
        const body = await fn(req as AuthRequest, res);
        if (!res.headersSent) res.json(body ?? { ok: true });
      } catch (error) {
        if (error instanceof StaffError) {
          return res.status(error.status).json({ error: error.message, code: error.code });
        }
        if (error instanceof z.ZodError) {
          return res.status(400).json({ error: 'Invalid request.', code: 'shonchoy/invalid-request' });
        }
        captureServerError(error, { route, status: 503, uid: (req as AuthRequest).user?.uid });
        return res.status(503).json({ error: 'Could not reach the account service. Please try again.', code: 'shonchoy/unavailable' });
      }
    };
  const ownOnly: RequestHandler = async (req, res, next) => {
    // Staff management is for shop owners. Someone working as a cashier
    // elsewhere cannot invite people into a shop of their own at the same time.
    const uid = (req as AuthRequest).user!.uid!;
    try {
      if (await store.membershipOf(uid)) {
        return res.status(403).json({ error: 'Only the shop owner can do this.', code: 'shonchoy/owner-only' });
      }
    } catch (error) {
      captureServerError(error, { route: 'staff:owner-check', status: 503, uid });
      return res.status(503).json({ error: 'Could not check staff access. Please try again.', code: 'shonchoy/unavailable' });
    }
    return next();
  };

  app.get(
    '/api/v1/staff/me',
    ...pre,
    handle('/api/v1/staff/me', async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      const uid = req.user!.uid!;
      const email = normalizeEmail(req.user!.email!);
      const [membership, invite] = await Promise.all([store.membershipOf(uid), store.inviteFor(email)]);
      return {
        uid,
        session: membership ? { ownerId: membership.ownerId, role: 'cashier' } : { ownerId: uid, role: 'owner' },
        businessName: membership ? await deps.businessNameOf(membership.ownerId) : null,
        pendingInvite:
          invite && invite.ownerId !== uid && !membership
            ? { ownerId: invite.ownerId, businessName: invite.businessName, role: invite.role }
            : null,
      };
    })
  );

  app.post(
    '/api/v1/staff/accept',
    ...pre,
    handle('/api/v1/staff/accept', async (req) => {
      const { ownerId } = z.object({ ownerId: z.string().regex(/^[A-Za-z0-9_-]{1,128}$/) }).parse(req.body ?? {});
      const user = req.user!;
      if (ownerId === user.uid) throw new StaffError('shonchoy/invalid-request', 'You own this shop.', 400);
      const member = await store.accept(user.uid!, normalizeEmail(user.email!), displayName(user), ownerId, now());
      return { session: { ownerId, role: 'cashier' }, member };
    })
  );

  app.post(
    '/api/v1/staff/decline',
    ...pre,
    handle('/api/v1/staff/decline', async (req) => {
      await store.decline(normalizeEmail(req.user!.email!));
      return { ok: true };
    })
  );

  app.post(
    '/api/v1/staff/leave',
    ...pre,
    handle('/api/v1/staff/leave', async (req) => {
      const uid = req.user!.uid!;
      const membership = await store.membershipOf(uid);
      if (membership) {
        await store.remove(membership.ownerId, uid, now());
        resolver.forget(membership.ownerId, uid);
      }
      return { session: { ownerId: uid, role: 'owner' } };
    })
  );

  app.get(
    '/api/v1/staff',
    ...pre,
    ownOnly,
    handle('/api/v1/staff', async (req, res) => {
      res.setHeader('Cache-Control', 'no-store');
      return store.list(req.user!.uid!);
    })
  );

  app.post(
    '/api/v1/staff/invites',
    ...pre,
    ownOnly,
    handle('/api/v1/staff/invites', async (req) => {
      const { email } = z.object({ email: emailSchema }).parse(req.body ?? {});
      const ownerId = req.user!.uid!;
      if (email === normalizeEmail(req.user!.email!)) {
        throw new StaffError('shonchoy/invalid-request', 'You cannot invite yourself.', 400);
      }
      const invite = await store.invite(ownerId, email, (await deps.businessNameOf(ownerId)).slice(0, 120), now());
      return { invite };
    })
  );

  app.post(
    '/api/v1/staff/invites/revoke',
    ...pre,
    ownOnly,
    handle('/api/v1/staff/invites/revoke', async (req) => {
      const { email } = z.object({ email: emailSchema }).parse(req.body ?? {});
      await store.revokeInvite(req.user!.uid!, email);
      return { ok: true };
    })
  );

  app.post(
    '/api/v1/staff/members/:uid/remove',
    ...pre,
    ownOnly,
    handle('/api/v1/staff/members/:uid/remove', async (req) => {
      const uid = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/).parse(req.params.uid);
      const ownerId = req.user!.uid!;
      await store.remove(ownerId, uid, now());
      resolver.forget(ownerId, uid);
      return { ok: true };
    })
  );
}
