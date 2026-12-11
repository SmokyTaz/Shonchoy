import React, { useState } from 'react';
import { Store } from 'lucide-react';
import type { Locale } from '../../types';
import { LEGAL_TEXT_IS_DRAFT } from '../../domain/legal';

const COPY = {
  en: {
    title: 'Your account',
    workingAt: (shop: string) => `You work at ${shop} as a cashier.`,
    can: 'You can make sales, take payments and see the day-end totals. The owner looks after prices, stock, customers and settings.',
    leave: 'Leave this shop',
    confirmLeave: 'Leave this shop? You will need a new invite from the owner to come back.',
    leaving: 'Leaving…',
    failed: 'That did not work. Check your connection and try again.',
    signOut: 'Sign out',
    privacy: 'Privacy Policy',
    terms: 'Terms of Service',
    draft: 'Draft, awaiting legal review',
  },
  bn: {
    title: 'আপনার অ্যাকাউন্ট',
    workingAt: (shop: string) => `আপনি ${shop}-এ ক্যাশিয়ার হিসেবে কাজ করছেন।`,
    can: 'আপনি বিক্রি করতে, পেমেন্ট নিতে ও দিনশেষের হিসাব দেখতে পারেন। দাম, স্টক, গ্রাহক ও সেটিংস মালিক দেখেন।',
    leave: 'এই দোকান ছেড়ে দিন',
    confirmLeave: 'এই দোকান ছেড়ে দেবেন? ফিরে আসতে মালিকের কাছ থেকে নতুন আমন্ত্রণ লাগবে।',
    leaving: 'ছেড়ে দেওয়া হচ্ছে…',
    failed: 'কাজটি হয়নি। সংযোগ দেখে আবার চেষ্টা করুন।',
    signOut: 'সাইন আউট',
    privacy: 'গোপনীয়তা নীতি',
    terms: 'ব্যবহারের শর্তাবলী',
    draft: 'খসড়া, আইনি পর্যালোচনার অপেক্ষায়',
  },
} as const;

export const CashierAccount: React.FC<{
  locale: Locale;
  shopName: string;
  onLeave: () => Promise<void>;
  onSignOut: () => Promise<void>;
}> = ({ locale, shopName, onLeave, onSignOut }) => {
  const ui = COPY[locale];
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const focus = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700';
  return (
    <section aria-labelledby="cashier-account-title" className="max-w-2xl bg-white border border-slate-200 rounded-xl p-6 space-y-4">
      <div className="flex items-start gap-3">
        <div className="p-2 bg-slate-100 text-slate-700 rounded-lg shrink-0">
          <Store size={18} aria-hidden="true" />
        </div>
        <div>
          <h2 id="cashier-account-title" className="text-sm font-semibold text-slate-900">
            {ui.title}
          </h2>
          <p className="mt-1 text-sm text-slate-800">{ui.workingAt(shopName)}</p>
          <p className="mt-1 text-xs text-slate-600 leading-relaxed">{ui.can}</p>
        </div>
      </div>
      {failed && (
        <p role="alert" className="text-sm text-red-700">
          {ui.failed}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            if (!window.confirm(ui.confirmLeave)) return;
            setBusy(true);
            setFailed(false);
            try {
              await onLeave();
            } catch {
              setFailed(true);
            } finally {
              setBusy(false);
            }
          }}
          className={`min-h-11 rounded-lg border border-slate-300 px-4 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-60 ${focus}`}
        >
          {busy ? ui.leaving : ui.leave}
        </button>
        <button
          type="button"
          onClick={() => void onSignOut()}
          className={`min-h-11 rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white ${focus}`}
        >
          {ui.signOut}
        </button>
      </div>
      <p className="text-xs text-slate-600">
        <a href={`/privacy?lang=${locale}`} className="underline underline-offset-2">{ui.privacy}</a>
        {' · '}
        <a href={`/terms?lang=${locale}`} className="underline underline-offset-2">{ui.terms}</a>
        {LEGAL_TEXT_IS_DRAFT && <span> ({ui.draft})</span>}
      </p>
    </section>
  );
};
