import React from 'react';
import type { Locale } from '../../types';
import { billingNotice, type BillingView } from '../../services/billingApi';

function day(iso: string, locale: Locale): string {
  return new Date(iso).toLocaleDateString(locale === 'bn' ? 'bn-BD' : 'en-GB', {
    day: 'numeric',
    month: 'long',
    timeZone: 'Asia/Dhaka',
  });
}

const COPY = {
  en: {
    trialEnding: (days: number, date: string) =>
      days === 0
        ? 'Your free trial ends today. After that the books are view-only until you pay.'
        : `Your free trial ends on ${date} (${days} day${days === 1 ? '' : 's'} left). After that the books are view-only until you pay.`,
    paidEnding: (days: number, date: string) =>
      days === 0 ? 'Your subscription ends today.' : `Your subscription ends on ${date} (${days} day${days === 1 ? '' : 's'} left).`,
    grace: (date: string) => `Your subscription has ended. The books become view-only on ${date} unless it is renewed.`,
    blocked: 'The subscription has ended, so the books are view-only: no new sales, payments or stock changes. You can still see and download everything.',
    ownerAction: 'See Subscription in Account to pay.',
    cashierAction: 'Ask the shop owner to renew.',
    open: 'Subscription',
  },
  bn: {
    trialEnding: (days: number, date: string) =>
      days === 0
        ? 'আপনার ফ্রি ট্রায়াল আজ শেষ। এরপর পেমেন্ট না করা পর্যন্ত হিসাব শুধু দেখা যাবে।'
        : `আপনার ফ্রি ট্রায়াল ${date} শেষ হবে (আর ${days} দিন)। এরপর পেমেন্ট না করা পর্যন্ত হিসাব শুধু দেখা যাবে।`,
    paidEnding: (days: number, date: string) =>
      days === 0 ? 'আপনার সাবস্ক্রিপশন আজ শেষ।' : `আপনার সাবস্ক্রিপশন ${date} শেষ হবে (আর ${days} দিন)।`,
    grace: (date: string) => `আপনার সাবস্ক্রিপশনের মেয়াদ শেষ। নবায়ন না করলে ${date} থেকে হিসাব শুধু দেখা যাবে।`,
    blocked: 'সাবস্ক্রিপশনের মেয়াদ শেষ, তাই হিসাব এখন শুধু দেখা যাবে: নতুন বিক্রি, পেমেন্ট বা স্টক বদল করা যাবে না। সব হিসাব দেখা ও ডাউনলোড করা যাবে।',
    ownerAction: 'পেমেন্ট করতে অ্যাকাউন্টে সাবস্ক্রিপশন দেখুন।',
    cashierAction: 'নবায়নের জন্য দোকানের মালিককে বলুন।',
    open: 'সাবস্ক্রিপশন',
  },
} as const;

export const BillingBanner: React.FC<{
  locale: Locale;
  view: BillingView | null;
  onOpenBilling?: () => void;
}> = ({ locale, view, onOpenBilling }) => {
  const notice = billingNotice(view);
  if (!view || !notice) return null;
  const copy = COPY[locale];
  const date = day(notice.date, locale);
  const message =
    notice.tone === 'blocked'
      ? copy.blocked
      : notice.tone === 'warning'
        ? copy.grace(date)
        : view.status === 'trial'
          ? copy.trialEnding(notice.days, date)
          : copy.paidEnding(notice.days, date);
  const owner = view.role === 'owner';
  const tone =
    notice.tone === 'blocked'
      ? 'bg-red-50 border-red-200 text-red-800'
      : notice.tone === 'warning'
        ? 'bg-amber-50 border-amber-200 text-amber-900'
        : 'bg-sky-50 border-sky-200 text-sky-900';
  return (
    <div
      role={notice.tone === 'info' ? 'status' : 'alert'}
      className={`mb-6 flex flex-col gap-2 rounded-lg border p-3.5 text-sm sm:flex-row sm:items-center sm:justify-between ${tone}`}
    >
      <span>
        {message} {owner ? copy.ownerAction : copy.cashierAction}
      </span>
      {owner && onOpenBilling && (
        <button
          type="button"
          onClick={onOpenBilling}
          className="min-h-11 shrink-0 self-start rounded-lg border border-current px-3 text-xs font-semibold sm:self-auto"
        >
          {copy.open}
        </button>
      )}
    </div>
  );
};
