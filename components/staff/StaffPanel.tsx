import React, { useCallback, useEffect, useState } from 'react';
import { UserPlus, Users } from 'lucide-react';
import type { Locale } from '../../types';
import type { StaffClient, StaffInviteView, StaffMemberView } from '../../services/staffApi';

const COPY = {
  en: {
    title: 'Staff',
    intro:
      'Cashiers sign in with their own Google account. They can make sales, take payments and see the day-end totals. They cannot cancel invoices, change prices or stock, edit customers, export data or change settings. Every sale shows who made it.',
    emailLabel: 'Cashier’s email address',
    invite: 'Invite',
    inviting: 'Inviting…',
    invited: 'Invite sent. Ask them to sign in to Shonchoy with that email address.',
    members: 'Cashiers',
    invites: 'Waiting for them to sign in',
    none: 'No cashiers yet.',
    revoke: 'Withdraw',
    remove: 'Remove',
    confirmRemove: (name: string) => `Remove ${name}? They lose access to your shop straight away. Their past sales stay in your books.`,
    loadFailed: 'Could not load your staff. Check your connection.',
    retry: 'Try again',
    errors: {
      'shonchoy/staff-limit': 'You can have up to 10 cashiers and invites.',
      'shonchoy/staff-invite-taken': 'That email address already has an invite from another shop.',
      'shonchoy/invalid-request': 'Check the email address. You cannot invite yourself.',
      default: 'That did not work. Check your connection and try again.',
    } as Record<string, string>,
  },
  bn: {
    title: 'কর্মী',
    intro:
      'ক্যাশিয়ার নিজের গুগল অ্যাকাউন্ট দিয়ে সাইন ইন করেন। তাঁরা বিক্রি করতে, পেমেন্ট নিতে ও দিনশেষের হিসাব দেখতে পারেন। ইনভয়েস বাতিল, দাম বা স্টক বদল, গ্রাহক সম্পাদনা, তথ্য এক্সপোর্ট বা সেটিংস বদল করতে পারেন না। প্রতিটি বিক্রিতে কে করেছেন তা দেখা যায়।',
    emailLabel: 'ক্যাশিয়ারের ইমেইল ঠিকানা',
    invite: 'আমন্ত্রণ পাঠান',
    inviting: 'পাঠানো হচ্ছে…',
    invited: 'আমন্ত্রণ পাঠানো হয়েছে। তাঁকে ওই ইমেইল দিয়ে সঞ্চয়ে সাইন ইন করতে বলুন।',
    members: 'ক্যাশিয়ার',
    invites: 'সাইন ইনের অপেক্ষায়',
    none: 'এখনো কোনো ক্যাশিয়ার নেই।',
    revoke: 'ফিরিয়ে নিন',
    remove: 'সরিয়ে দিন',
    confirmRemove: (name: string) => `${name}-কে সরিয়ে দেবেন? তিনি সঙ্গে সঙ্গে আপনার দোকানে ঢুকতে পারবেন না। তাঁর আগের বিক্রি আপনার হিসাবে থাকবে।`,
    loadFailed: 'কর্মীদের তালিকা আনা যায়নি। সংযোগ দেখুন।',
    retry: 'আবার চেষ্টা করুন',
    errors: {
      'shonchoy/staff-limit': 'সর্বোচ্চ ১০ জন ক্যাশিয়ার ও আমন্ত্রণ রাখা যায়।',
      'shonchoy/staff-invite-taken': 'এই ইমেইলে অন্য দোকানের আমন্ত্রণ আছে।',
      'shonchoy/invalid-request': 'ইমেইল ঠিকানা দেখুন। নিজেকে আমন্ত্রণ জানানো যায় না।',
      default: 'কাজটি হয়নি। সংযোগ দেখে আবার চেষ্টা করুন।',
    } as Record<string, string>,
  },
} as const;

export const StaffPanel: React.FC<{ locale: Locale; staff: StaffClient }> = ({ locale, staff }) => {
  const ui = COPY[locale];
  const [members, setMembers] = useState<StaffMemberView[]>([]);
  const [invites, setInvites] = useState<StaffInviteView[]>([]);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [email, setEmail] = useState('');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);

  const load = useCallback(async () => {
    setStatus('loading');
    try {
      const next = await staff.list();
      setMembers(next.members);
      setInvites(next.invites);
      setStatus('ready');
    } catch {
      setStatus('error');
    }
  }, [staff]);

  useEffect(() => {
    void load();
  }, [load]);

  const run = async (fn: () => Promise<void>, ok?: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await fn();
      if (ok) setMessage({ kind: 'ok', text: ok });
      await load();
    } catch (error) {
      const code = (error as { code?: string }).code ?? '';
      setMessage({ kind: 'error', text: ui.errors[code] ?? ui.errors.default });
    } finally {
      setBusy(false);
    }
  };

  const focus = 'focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-700';

  return (
    <section aria-labelledby="staff-title" className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
      <div className="flex items-start gap-3 pb-4 border-b border-slate-100">
        <div className="p-2 bg-slate-100 text-slate-700 rounded-lg shrink-0">
          <Users size={18} aria-hidden="true" />
        </div>
        <div>
          <h2 id="staff-title" className="text-sm font-semibold text-slate-900">
            {ui.title}
          </h2>
          <p className="mt-1 text-xs text-slate-600 leading-relaxed">{ui.intro}</p>
        </div>
      </div>

      <form
        className="flex flex-col gap-2 sm:flex-row sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          const value = email.trim();
          if (!value) return;
          void run(async () => {
            await staff.invite(value);
            setEmail('');
          }, ui.invited);
        }}
      >
        <label className="flex-1 text-xs font-medium text-slate-700">
          {ui.emailLabel}
          <input
            type="email"
            required
            autoComplete="off"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            className={`mt-1 block min-h-11 w-full rounded-lg border border-slate-300 px-3 text-sm ${focus}`}
          />
        </label>
        <button
          type="submit"
          disabled={busy}
          className={`inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-emerald-700 px-4 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60 ${focus}`}
        >
          <UserPlus size={15} aria-hidden="true" /> {busy ? ui.inviting : ui.invite}
        </button>
      </form>

      {message && (
        <p role={message.kind === 'error' ? 'alert' : 'status'} className={`text-sm ${message.kind === 'error' ? 'text-red-700' : 'text-emerald-800'}`}>
          {message.text}
        </p>
      )}

      {status === 'error' && (
        <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-red-700">
          <span>{ui.loadFailed}</span>
          <button type="button" onClick={() => void load()} className={`min-h-11 rounded-lg border border-red-300 px-3 text-xs font-medium ${focus}`}>
            {ui.retry}
          </button>
        </div>
      )}

      {status === 'ready' && (
        <div className="space-y-4">
          <div>
            <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{ui.members}</h3>
            {members.length === 0 ? (
              <p className="mt-2 text-sm text-slate-600">{ui.none}</p>
            ) : (
              <ul className="mt-2 divide-y divide-slate-100">
                {members.map((m) => (
                  <li key={m.uid} className="flex items-center justify-between gap-3 py-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-medium text-slate-900">{m.name}</p>
                      <p className="truncate text-xs text-slate-600">{m.email}</p>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => {
                        if (window.confirm(ui.confirmRemove(m.name || m.email))) void run(() => staff.remove(m.uid));
                      }}
                      className={`min-h-11 shrink-0 rounded-lg border border-slate-300 px-3 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-60 ${focus}`}
                    >
                      {ui.remove}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          {invites.length > 0 && (
            <div>
              <h3 className="text-xs font-semibold uppercase tracking-wide text-slate-500">{ui.invites}</h3>
              <ul className="mt-2 divide-y divide-slate-100">
                {invites.map((i) => (
                  <li key={i.email} className="flex items-center justify-between gap-3 py-2">
                    <p className="min-w-0 truncate text-sm text-slate-800">{i.email}</p>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void run(() => staff.revoke(i.email))}
                      className={`min-h-11 shrink-0 rounded-lg border border-slate-300 px-3 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-60 ${focus}`}
                    >
                      {ui.revoke}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </section>
  );
};
