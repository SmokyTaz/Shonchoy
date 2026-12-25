/**
 * Subscription dates for a Shonchoy shop. Shared by the server (which decides)
 * and the browser (which only explains). Dates are ISO strings.
 *
 * The rules follow the Terms ("Trial, prices and payment") and the roadmap's
 * F2 plan-state rules:
 * - A new shop can use everything free for TRIAL_DAYS.
 * - One product, paid monthly or yearly (prices in services/subscriptionBilling.ts).
 *   A payment moves `paidUntil` forward from the latest of now, the trial end and
 *   the current paidUntil, so paying early never loses days.
 * - If the trial ends without payment, the books become read-only at once.
 * - If a paid period ends, there are GRACE_DAYS when everything still works.
 * - Read-only means no new sales, payments, corrections, stock or item changes.
 *   Seeing, downloading and backing up the books always works, and nothing is
 *   deleted. Paying restores full use.
 */
import {
  SHONCHOY_SUBSCRIPTION_MONTHLY_BDT,
  SHONCHOY_SUBSCRIPTION_YEARLY_BDT,
} from '../services/subscriptionBilling.ts';

export const TRIAL_DAYS = 7;
export const GRACE_DAYS = 7;
/** The app starts reminding the owner this many days before the end. */
export const REMINDER_DAYS = 7;
const DAY_MS = 86_400_000;

export type PlanId = 'monthly' | 'yearly';

export type Plan = {
  id: PlanId;
  months: number;
  priceBdt: number;
  name: { en: string; bn: string };
};

export const PLANS: Record<PlanId, Plan> = {
  monthly: {
    id: 'monthly',
    months: 1,
    priceBdt: SHONCHOY_SUBSCRIPTION_MONTHLY_BDT,
    name: { en: 'Monthly', bn: 'মাসিক' },
  },
  yearly: {
    id: 'yearly',
    months: 12,
    priceBdt: SHONCHOY_SUBSCRIPTION_YEARLY_BDT,
    name: { en: 'Yearly', bn: 'বার্ষিক' },
  },
};

export function isPlanId(value: unknown): value is PlanId {
  return value === 'monthly' || value === 'yearly';
}

export type BillingRecord = {
  /** The last plan paid for; null until the first payment. */
  plan: PlanId | null;
  trialEndsAt: string;
  paidUntil: string | null;
};

export type BillingStatus = 'trial' | 'active' | 'grace' | 'read-only';

export type BillingState = {
  status: BillingStatus;
  /** When the current trial or paid period ends. */
  periodEndsAt: string;
  /** When the books become read-only if nothing is paid. */
  readOnlyAt: string;
  /** Whole days left before periodEndsAt (or readOnlyAt in grace); 0 when past. */
  daysLeft: number;
  writable: boolean;
};

function time(iso: string | null | undefined): number {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : 0;
}

export function newBillingRecord(now: Date): BillingRecord {
  return {
    plan: null,
    trialEndsAt: new Date(now.getTime() + TRIAL_DAYS * DAY_MS).toISOString(),
    paidUntil: null,
  };
}

export function billingState(record: BillingRecord, now: Date): BillingState {
  const at = now.getTime();
  const trialEnd = time(record.trialEndsAt);
  const paidEnd = time(record.paidUntil);
  const everPaid = paidEnd > 0;
  const periodEnd = Math.max(trialEnd, paidEnd);
  // Grace follows a paid period only; an unpaid trial goes read-only at its end.
  const readOnlyAt = everPaid && paidEnd >= trialEnd ? paidEnd + GRACE_DAYS * DAY_MS : trialEnd;
  let status: BillingStatus;
  if (paidEnd > at) status = 'active';
  else if (trialEnd > at) status = 'trial';
  else if (readOnlyAt > at) status = 'grace';
  else status = 'read-only';
  const until = status === 'grace' ? readOnlyAt : periodEnd;
  return {
    status,
    periodEndsAt: new Date(periodEnd).toISOString(),
    readOnlyAt: new Date(readOnlyAt).toISOString(),
    daysLeft: Math.max(0, Math.ceil((until - at) / DAY_MS)),
    writable: status !== 'read-only',
  };
}

/** Adds whole calendar months, keeping the day where the month has it. */
export function addMonths(from: Date, months: number): Date {
  const result = new Date(from.getTime());
  const day = result.getUTCDate();
  result.setUTCDate(1);
  result.setUTCMonth(result.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(result.getUTCFullYear(), result.getUTCMonth() + 1, 0)).getUTCDate();
  result.setUTCDate(Math.min(day, lastDay));
  return result;
}

/** paidUntil after paying for `months` now. Paying early adds to the end, never loses days. */
export function extendPaidUntil(record: BillingRecord, months: number, now: Date): string {
  const start = Math.max(now.getTime(), time(record.paidUntil), time(record.trialEndsAt));
  return addMonths(new Date(start), months).toISOString();
}

/** Short code the owner quotes when paying, so the payment can be matched to the shop. */
export function shopPaymentReference(ownerId: string): string {
  const clean = ownerId.replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return `SH-${clean.slice(0, 8)}`;
}
