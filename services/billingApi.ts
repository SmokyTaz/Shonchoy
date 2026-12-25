import { REMINDER_DAYS, type BillingStatus, type PlanId } from '../domain/billing.ts';
import { ledgerShopHeaders } from './ledgerApi.ts';

export type BillingEventView = {
  id: string;
  plan: PlanId;
  months: number;
  amount: number;
  method: string;
  reference: string;
  paidUntil: string;
  recordedAt: string;
};

export type BillingView = {
  role: 'owner' | 'cashier';
  admin: boolean;
  plan: PlanId | null;
  status: BillingStatus;
  periodEndsAt: string;
  readOnlyAt: string;
  daysLeft: number;
  writable: boolean;
  trialEndsAt: string;
  paidUntil: string | null;
  // Owner only:
  reference?: string;
  plans?: { id: PlanId; months: number; priceBdt: number }[];
  history?: BillingEventView[];
};

export type AdminShopView = Omit<BillingView, 'role' | 'admin'> & {
  ownerId: string;
  email: string;
  businessName: string;
};

export type BillingApiError = Error & { code: string; status?: number };

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

function billingError(code: string, message: string, status?: number): BillingApiError {
  return Object.assign(new Error(message), { code, status });
}

export function createBillingClient(deps: { getIdToken: () => Promise<string>; fetch?: FetchFn }) {
  const doFetch: FetchFn = deps.fetch ?? ((input, init) => fetch(input, init));

  async function request<T>(path: string, method: 'GET' | 'POST', body?: unknown): Promise<T> {
    let response: Response;
    try {
      const token = await deps.getIdToken();
      response = await doFetch(path, {
        method,
        headers: {
          Authorization: `Bearer ${token}`,
          ...ledgerShopHeaders(),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
    } catch {
      throw billingError('shonchoy/unavailable', 'network');
    }
    const payload = (await response.json().catch(() => ({}))) as Record<string, unknown>;
    if (!response.ok) {
      throw billingError(
        typeof payload.code === 'string' ? payload.code : 'shonchoy/unavailable',
        typeof payload.error === 'string' ? payload.error : `Request failed (${response.status})`,
        response.status
      );
    }
    return payload as T;
  }

  return {
    get: () => request<BillingView>('/api/v1/billing', 'GET'),
    lookup: (query: { email: string } | { ownerId: string }) =>
      request<AdminShopView>('/api/v1/billing/admin/lookup', 'POST', query),
    recordPayment: (body: {
      ownerId: string;
      requestId: string;
      plan: PlanId;
      periods: number;
      amount: number;
      method: string;
      reference: string;
    }) => request<AdminShopView & { replayed: boolean }>('/api/v1/billing/admin/payments', 'POST', body),
  };
}

export type BillingClient = ReturnType<typeof createBillingClient>;

export type BillingNotice = { tone: 'info' | 'warning' | 'blocked'; days: number; date: string } | null;

/**
 * What the shop should be told now, if anything. Quiet until the last
 * REMINDER_DAYS of the trial or paid period; then a reminder, a warning
 * through grace, and a notice once the books are read-only.
 */
export function billingNotice(view: Pick<BillingView, 'status' | 'daysLeft' | 'periodEndsAt' | 'readOnlyAt'> | null): BillingNotice {
  if (!view) return null;
  if (view.status === 'read-only') return { tone: 'blocked', days: 0, date: view.readOnlyAt };
  if (view.status === 'grace') return { tone: 'warning', days: view.daysLeft, date: view.readOnlyAt };
  if (view.daysLeft <= REMINDER_DAYS) return { tone: 'info', days: view.daysLeft, date: view.periodEndsAt };
  return null;
}
