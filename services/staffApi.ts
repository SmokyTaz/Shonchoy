export type StaffRole = 'owner' | 'cashier';

export type StaffSession = { ownerId: string; role: StaffRole; businessName?: string | null };

export type StaffMe = {
  uid: string;
  session: StaffSession;
  businessName: string | null;
  pendingInvite: { ownerId: string; businessName: string; role: 'cashier' } | null;
};

export type StaffMemberView = { uid: string; name: string; email: string; role: 'cashier'; addedAt: string };
export type StaffInviteView = { email: string; invitedAt: string; role: 'cashier' };

export type StaffApiError = Error & { code: string; status?: number };

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;
type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function staffError(code: string, message: string, status?: number): StaffApiError {
  return Object.assign(new Error(message), { code, status });
}

export function staffSessionCacheKey(uid: string): string {
  return `shonchoy_staff_session_${uid}`;
}

function parseSession(value: unknown, uid: string): StaffSession | null {
  if (!value || typeof value !== 'object') return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.ownerId !== 'string' || !raw.ownerId) return null;
  if (raw.role === 'owner' && raw.ownerId === uid) return { ownerId: uid, role: 'owner' };
  if (raw.role === 'cashier' && raw.ownerId !== uid) {
    return {
      ownerId: raw.ownerId,
      role: 'cashier',
      businessName: typeof raw.businessName === 'string' ? raw.businessName : null,
    };
  }
  return null;
}

/**
 * Talks to /api/v1/staff. The session (which shop this person works in, and
 * as what) is remembered per account on this device, so a cashier can still
 * open the till when the network is down. The server checks every call again.
 */
export function createStaffClient(deps: {
  getIdToken: () => Promise<string>;
  fetch?: FetchFn;
  storage?: StorageLike | null;
}) {
  const doFetch: FetchFn = deps.fetch ?? ((input, init) => fetch(input, init));
  const storage = deps.storage ?? null;

  async function request<T>(path: string, method: 'GET' | 'POST', body?: unknown): Promise<T> {
    let response: Response;
    try {
      const token = await deps.getIdToken();
      response = await doFetch(path, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw staffError('shonchoy/unavailable', 'network');
    }
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      throw staffError(
        typeof payload.code === 'string' ? payload.code : 'shonchoy/unavailable',
        typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`,
        response.status
      );
    }
    return payload as T;
  }

  const remember = (uid: string, session: StaffSession) => {
    try {
      storage?.setItem(staffSessionCacheKey(uid), JSON.stringify(session));
    } catch {
      // Private browsing or a full quota: the server still decides.
    }
  };

  return {
    cachedSession(uid: string): StaffSession | null {
      try {
        const raw = storage?.getItem(staffSessionCacheKey(uid));
        return raw ? parseSession(JSON.parse(raw), uid) : null;
      } catch {
        return null;
      }
    },
    forget(uid: string) {
      try {
        storage?.removeItem(staffSessionCacheKey(uid));
      } catch {
        // Nothing to clear.
      }
    },
    async me(uid: string): Promise<StaffMe> {
      const payload = await request<Record<string, unknown>>('/api/v1/staff/me', 'GET');
      const session = parseSession(
        { ...(payload.session as object), businessName: payload.businessName },
        uid
      );
      if (!session) throw staffError('shonchoy/unavailable', 'Unexpected staff session.');
      remember(uid, session);
      const invite = payload.pendingInvite as StaffMe['pendingInvite'];
      return {
        uid,
        session,
        businessName: typeof payload.businessName === 'string' ? payload.businessName : null,
        pendingInvite:
          invite && typeof invite.ownerId === 'string'
            ? { ownerId: invite.ownerId, businessName: String(invite.businessName ?? ''), role: 'cashier' }
            : null,
      };
    },
    async accept(uid: string, ownerId: string, businessName: string): Promise<StaffSession> {
      await request('/api/v1/staff/accept', 'POST', { ownerId });
      const session: StaffSession = { ownerId, role: 'cashier', businessName };
      remember(uid, session);
      return session;
    },
    async decline(): Promise<void> {
      await request('/api/v1/staff/decline', 'POST', {});
    },
    async leave(uid: string): Promise<StaffSession> {
      await request('/api/v1/staff/leave', 'POST', {});
      const session: StaffSession = { ownerId: uid, role: 'owner' };
      remember(uid, session);
      return session;
    },
    async list(): Promise<{ members: StaffMemberView[]; invites: StaffInviteView[] }> {
      const payload = await request<{ members?: StaffMemberView[]; invites?: StaffInviteView[] }>(
        '/api/v1/staff',
        'GET'
      );
      return { members: payload.members ?? [], invites: payload.invites ?? [] };
    },
    async invite(email: string): Promise<void> {
      await request('/api/v1/staff/invites', 'POST', { email });
    },
    async revoke(email: string): Promise<void> {
      await request('/api/v1/staff/invites/revoke', 'POST', { email });
    },
    async remove(memberUid: string): Promise<void> {
      await request(`/api/v1/staff/members/${encodeURIComponent(memberUid)}/remove`, 'POST', {});
    },
  };
}

export type StaffClient = ReturnType<typeof createStaffClient>;

/** What a role may do in the app. The server enforces the same split. */
export function staffPermissions(role: StaffRole) {
  const owner = role === 'owner';
  return {
    sell: true,
    takePayments: true,
    viewDayEnd: true,
    exportData: owner,
    cancelInvoices: owner,
    editInventory: owner,
    editCustomers: owner,
    manageStaff: owner,
    editSettings: owner,
    viewCollections: owner,
  };
}

export type StaffPermissions = ReturnType<typeof staffPermissions>;

export type StaffGateState =
  | { kind: 'checking' }
  | { kind: 'ready'; session: StaffSession }
  | { kind: 'invite'; invite: NonNullable<StaffMe['pendingInvite']> }
  | { kind: 'unavailable' };

/**
 * Decide what the staff gate shows after asking the server. A session cached
 * on this device keeps the till open when the network is down; the server
 * still re-checks every ledger call.
 */
export function staffGateAfterCheck(
  result: { me: StaffMe } | { error: unknown },
  cached: StaffSession | null
): StaffGateState {
  if ('me' in result) {
    const { me } = result;
    if (me.pendingInvite && me.session.role === 'owner') return { kind: 'invite', invite: me.pendingInvite };
    return { kind: 'ready', session: me.session };
  }
  return cached ? { kind: 'ready', session: cached } : { kind: 'unavailable' };
}
