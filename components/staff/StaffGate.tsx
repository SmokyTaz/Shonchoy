import React, { useCallback, useEffect, useMemo, useState } from 'react';
import type { User } from 'firebase/auth';
import type { Locale } from '../../types';
import { signOutWorkspace } from '../../services/firebase';
import { bindLedgerShop } from '../../services/ledgerApi';
import {
  createStaffClient,
  staffGateAfterCheck,
  type StaffClient,
  type StaffGateState,
  type StaffSession,
} from '../../services/staffApi';

const COPY = {
  en: {
    checking: 'Checking your shop…',
    unavailable: 'We could not reach Shonchoy. Check your internet connection and try again.',
    retry: 'Try again',
    inviteTitle: 'You have been invited',
    inviteBody: (shop: string) =>
      `${shop} has invited you to work as a cashier. A cashier can make sales and take payments. The owner can remove you at any time.`,
    join: 'Join as cashier',
    notNow: 'No, use my own shop',
    working: 'Saving…',
    failed: 'That did not work. Check your connection and try again.',
    signOut: 'Sign out',
  },
  bn: {
    checking: 'আপনার দোকান যাচাই হচ্ছে…',
    unavailable: 'সঞ্চয়ের সাথে সংযোগ করা যায়নি। ইন্টারনেট সংযোগ দেখে আবার চেষ্টা করুন।',
    retry: 'আবার চেষ্টা করুন',
    inviteTitle: 'আপনাকে আমন্ত্রণ জানানো হয়েছে',
    inviteBody: (shop: string) =>
      `${shop} আপনাকে ক্যাশিয়ার হিসেবে কাজ করতে আমন্ত্রণ জানিয়েছে। ক্যাশিয়ার বিক্রি করতে ও পেমেন্ট নিতে পারেন। মালিক যেকোনো সময় আপনাকে সরিয়ে দিতে পারেন।`,
    join: 'ক্যাশিয়ার হিসেবে যোগ দিন',
    notNow: 'না, নিজের দোকান ব্যবহার করব',
    working: 'সংরক্ষণ হচ্ছে…',
    failed: 'কাজটি হয়নি। সংযোগ দেখে আবার চেষ্টা করুন।',
    signOut: 'সাইন আউট',
  },
} as const;

interface StaffGateProps {
  user: User;
  locale: Locale;
  children: (session: StaffSession, staff: StaffClient, refresh: () => void) => React.ReactNode;
}

/**
 * Decides which shop this person works in: their own (owner) or one that
 * invited them (cashier). Ledger calls then name that shop, and the server
 * checks the membership on every call.
 */
export const StaffGate: React.FC<StaffGateProps> = ({ user, locale, children }) => {
  const staff = useMemo(
    () =>
      createStaffClient({
        getIdToken: () => user.getIdToken(),
        storage: typeof window !== 'undefined' ? window.localStorage : null,
      }),
    [user]
  );
  const [state, setState] = useState<StaffGateState>(() => {
    const cached = staff.cachedSession(user.uid);
    return cached ? { kind: 'ready', session: cached } : { kind: 'checking' };
  });
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const ui = COPY[locale];

  const check = useCallback(async (): Promise<StaffGateState> => {
    const cached = staff.cachedSession(user.uid);
    try {
      return staffGateAfterCheck({ me: await staff.me(user.uid) }, cached);
    } catch (error) {
      return staffGateAfterCheck({ error }, cached);
    }
  }, [staff, user.uid]);

  const [generation, setGeneration] = useState(0);
  const refresh = useCallback(() => setGeneration((n) => n + 1), []);

  useEffect(() => {
    let active = true;
    check().then((next) => {
      if (active) setState((current) => (current.kind === 'ready' && next.kind === 'unavailable' ? current : next));
    });
    return () => {
      active = false;
    };
  }, [check, generation]);

  const session = state.kind === 'ready' ? state.session : null;
  // Bind before children render so their first ledger call names the right shop.
  if (session) bindLedgerShop(session.role === 'cashier' ? session.ownerId : null);
  useEffect(() => () => bindLedgerShop(null), []);

  if (session) {
    return <React.Fragment key={`${session.role}:${session.ownerId}`}>{children(session, staff, refresh)}</React.Fragment>;
  }

  const act = async (fn: () => Promise<StaffSession | void>) => {
    setBusy(true);
    setFailed(false);
    try {
      const next = await fn();
      setState(next ? { kind: 'ready', session: next } : await check());
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col gap-6 p-4 sm:p-6" lang={locale}>
      <span className="max-w-4xl w-full mx-auto text-lg font-bold tracking-tight text-slate-900">
        {locale === 'bn' ? 'সঞ্চয়' : 'Shonchoy'}
      </span>
      <main className="max-w-lg w-full mx-auto bg-white border border-slate-200 rounded-xl p-5 sm:p-8 space-y-5">
        {state.kind === 'checking' && (
          <p aria-busy="true" className="text-sm text-slate-600">
            {ui.checking}
          </p>
        )}

        {state.kind === 'unavailable' && (
          <div className="space-y-4">
            <p role="alert" className="text-sm text-slate-700">
              {ui.unavailable}
            </p>
            <button
              type="button"
              onClick={() => {
                setState({ kind: 'checking' });
                refresh();
              }}
              className="min-h-11 w-full rounded-lg bg-slate-900 px-4 text-sm font-semibold text-white"
            >
              {ui.retry}
            </button>
          </div>
        )}

        {state.kind === 'invite' && (
          <section aria-labelledby="staff-invite-title" className="space-y-4">
            <h1 id="staff-invite-title" className="text-lg font-semibold text-slate-900">
              {ui.inviteTitle}
            </h1>
            <p className="text-sm text-slate-700">{ui.inviteBody(state.invite.businessName || '—')}</p>
            {failed && (
              <p role="alert" className="text-sm text-red-700">
                {ui.failed}
              </p>
            )}
            <div className="flex flex-col gap-2">
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void act(() => staff.accept(user.uid, state.invite.ownerId, state.invite.businessName))
                }
                className="min-h-11 w-full rounded-lg bg-emerald-700 px-4 text-sm font-semibold text-white hover:bg-emerald-800 disabled:opacity-60"
              >
                {busy ? ui.working : ui.join}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await staff.decline();
                    return { ownerId: user.uid, role: 'owner' };
                  })
                }
                className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-4 text-sm font-medium text-slate-800 hover:bg-slate-50 disabled:opacity-60"
              >
                {ui.notNow}
              </button>
            </div>
          </section>
        )}

        <button
          type="button"
          onClick={() => void signOutWorkspace()}
          className="min-h-11 text-sm font-medium text-slate-700 underline underline-offset-2"
        >
          {ui.signOut}
        </button>
      </main>
    </div>
  );
};
