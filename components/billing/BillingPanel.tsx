import React from 'react';
import { CreditCard } from 'lucide-react';
import type { Locale } from '../../types';
import { formatBDT } from '../../i18n';
import { PLANS } from '../../domain/billing';
import type { BillingView } from '../../services/billingApi';
import { SHONCHOY_SUBSCRIPTION_RECEIVE_NUMBER } from '../../services/subscriptionBilling';
import { SUPPORT_EMAIL, SUPPORT_PHONE } from '../legal/legalContent';

const COPY = {
  en: {
    title: 'Shonchoy subscription',
    loading: 'Checking your subscription…',
    failed: 'Could not load your subscription. Check your connection and try again.',
    retry: 'Try again',
    status: {
      trial: 'Free trial',
      active: 'Paid',
      grace: 'Ended, still working for a few days',
      'read-only': 'Ended, books are view-only',
    },
    statusLabel: 'Status',
    until: { trial: 'Trial ends', active: 'Paid until', grace: 'View-only from', 'read-only': 'View-only since' },
    price: (plan: 'monthly' | 'yearly') => (plan === 'monthly' ? 'per month' : 'per year'),
    howTitle: 'How to pay',
    payTo: (to: string) => `Send the payment by bKash or Nagad to ${to} (the same number for both).`,
    reference: (ref: string) => `Write ${ref} as the reference so we can match it to your shop.`,
    contact: (email: string, phone: string) =>
      `Then send the transaction ID (TrxID) and your shop name to ${email} or ${phone}. Your subscription is turned on once the payment is checked.`,
    earlyNote: 'Paying early adds to the end of your current period, so you never lose days.',
    walletNote: 'The bKash and Nagad numbers in your shop details are for your customers paying you, not for this subscription.',
    history: 'Payments',
    months: (n: number) => (n % 12 === 0 ? `${n / 12} year${n === 12 ? '' : 's'}` : `${n} month${n === 1 ? '' : 's'}`),
  },
  bn: {
    title: 'সঞ্চয় সাবস্ক্রিপশন',
    loading: 'সাবস্ক্রিপশন দেখা হচ্ছে…',
    failed: 'সাবস্ক্রিপশন দেখা যায়নি। সংযোগ দেখে আবার চেষ্টা করুন।',
    retry: 'আবার চেষ্টা করুন',
    status: {
      trial: 'ফ্রি ট্রায়াল',
      active: 'পরিশোধিত',
      grace: 'মেয়াদ শেষ, আর কয়েক দিন চালু',
      'read-only': 'মেয়াদ শেষ, হিসাব শুধু দেখা যাবে',
    },
    statusLabel: 'অবস্থা',
    until: { trial: 'ট্রায়াল শেষ', active: 'পরিশোধ করা আছে', grace: 'শুধু দেখা যাবে যেদিন থেকে', 'read-only': 'শুধু দেখা যাচ্ছে যেদিন থেকে' },
    price: (plan: 'monthly' | 'yearly') => (plan === 'monthly' ? 'প্রতি মাসে' : 'প্রতি বছরে'),
    howTitle: 'কীভাবে পরিশোধ করবেন',
    payTo: (to: string) => `বিকাশ বা নগদে ${to} নম্বরে টাকা পাঠান (দুটোতেই একই নম্বর)।`,
    reference: (ref: string) => `রেফারেন্সে ${ref} লিখুন, যাতে আমরা আপনার দোকানের সাথে মেলাতে পারি।`,
    contact: (email: string, phone: string) =>
      `তারপর ট্রানজেকশন আইডি (TrxID) ও দোকানের নাম ${email} বা ${phone}-এ জানান। পেমেন্ট যাচাই হলে সাবস্ক্রিপশন চালু হবে।`,
    earlyNote: 'আগে পরিশোধ করলে চলতি মেয়াদের শেষে দিন যোগ হয়, কোনো দিন হারাবে না।',
    walletNote: 'দোকানের তথ্যে দেওয়া বিকাশ/নগদ নম্বর আপনার গ্রাহকদের পেমেন্টের জন্য, এই সাবস্ক্রিপশনের জন্য নয়।',
    history: 'পরিশোধ',
    months: (n: number) => (n % 12 === 0 ? `${n / 12} বছর` : `${n} মাস`),
  },
} as const;

export function billingDate(iso: string | null | undefined, locale: Locale): string {
  if (!iso) return '';
  return new Date(iso).toLocaleDateString(locale === 'bn' ? 'bn-BD' : 'en-GB', {
    day: 'numeric',
    month: 'long',
    year: 'numeric',
    timeZone: 'Asia/Dhaka',
  });
}

export const BillingPanel: React.FC<{
  locale: Locale;
  view: BillingView | null;
  failed: boolean;
  onRetry: () => void;
  /** Operator tools, shown under the shop's own plan when the server says so. */
  adminPanel?: React.ReactNode;
}> = ({ locale, view, failed, onRetry, adminPanel }) => {
  const ui = COPY[locale];
  const dateFor =
    view?.status === 'grace' || view?.status === 'read-only' ? view?.readOnlyAt : view?.periodEndsAt;

  return (
    <section id="billing" aria-labelledby="billing-title" className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
      <div className="flex items-start gap-3 pb-4 border-b border-slate-100">
        <div className="p-2 bg-slate-100 text-slate-700 rounded-lg shrink-0">
          <CreditCard size={18} aria-hidden="true" />
        </div>
        <h2 id="billing-title" className="text-sm font-semibold text-slate-900 pt-1.5">
          {ui.title}
        </h2>
      </div>

      {!view ? (
        failed ? (
          <div className="flex flex-wrap items-center gap-3 text-sm text-slate-700">
            <span>{ui.failed}</span>
            <button type="button" onClick={onRetry} className="min-h-11 rounded-lg border border-slate-300 px-3 text-xs font-semibold">
              {ui.retry}
            </button>
          </div>
        ) : (
          <p className="text-sm text-slate-600">{ui.loading}</p>
        )
      ) : (
        <>
          <dl className="grid grid-cols-1 gap-3 sm:grid-cols-2 text-sm">
            <div>
              <dt className="text-xs text-slate-500">{ui.statusLabel}</dt>
              <dd className="font-semibold text-slate-900">
                {ui.status[view.status]}
                {view.plan && view.status !== 'trial' ? ` · ${PLANS[view.plan].name[locale]}` : ''}
              </dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">{ui.until[view.status]}</dt>
              <dd className="font-semibold text-slate-900">{billingDate(dateFor, locale)}</dd>
            </div>
          </dl>

          {view.plans && (
            <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {view.plans.map((plan) => (
                <li
                  key={plan.id}
                  className={`rounded-xl border p-4 ${plan.id === view.plan && view.status !== 'trial' ? 'border-emerald-700' : 'border-slate-200'}`}
                >
                  <p className="font-semibold text-slate-900">{PLANS[plan.id].name[locale]}</p>
                  <p className="mt-1 text-sm text-slate-900">
                    <span className="font-semibold tabular-nums">{formatBDT(plan.priceBdt)}</span> {ui.price(plan.id)}
                  </p>
                </li>
              ))}
            </ul>
          )}

          {view.reference && (
            <div className="rounded-xl bg-slate-50 p-4 text-sm text-slate-800 space-y-1">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{ui.howTitle}</h3>
              <p>{ui.payTo(SHONCHOY_SUBSCRIPTION_RECEIVE_NUMBER)}</p>
              <p>{ui.reference(view.reference)}</p>
              <p>{ui.contact(SUPPORT_EMAIL, SUPPORT_PHONE)}</p>
              <p className="text-xs text-slate-600">{ui.earlyNote}</p>
              <p className="text-xs text-slate-600">{ui.walletNote}</p>
            </div>
          )}

          {view.history && view.history.length > 0 && (
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{ui.history}</h3>
              <ul className="mt-2 divide-y divide-slate-100 text-sm">
                {view.history.map((event) => (
                  <li key={event.id} className="flex flex-wrap justify-between gap-2 py-2">
                    <span>
                      {billingDate(event.recordedAt, locale)} · {ui.months(event.months)}
                    </span>
                    <span className="tabular-nums font-medium">{formatBDT(event.amount)}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </>
      )}

      {adminPanel}
    </section>
  );
};
