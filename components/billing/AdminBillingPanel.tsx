import React, { useEffect, useState } from 'react';
import type { Locale } from '../../types';
import { formatBDT } from '../../i18n';
import { PLANS, type PlanId } from '../../domain/billing';
import type { AdminShopView, BillingClient } from '../../services/billingApi';
import { billingDate } from './BillingPanel';

const METHODS = ['bkash', 'nagad', 'bank', 'cash', 'card', 'other'] as const;

const COPY = {
  en: {
    title: 'Operator: record a shop’s payment',
    intro: 'Only you see this. Look up the shop by the owner’s sign-in email, check the payment arrived and the reference matches, then record it. The shop can write again within a minute.',
    email: 'Owner’s email',
    find: 'Find shop',
    notFound: 'No Shonchoy account uses that email.',
    failed: 'That did not work. Check the details and your connection, then try again.',
    shop: 'Shop',
    status: 'Status',
    until: 'Paid until',
    trialUntil: 'Trial until',
    plan: 'Plan',
    periods: (plan: PlanId) => (plan === 'monthly' ? 'Months' : 'Years'),
    amount: 'Amount received (৳)',
    method: 'Paid by',
    reference: 'Transaction ID or note',
    record: 'Record payment',
    recording: 'Recording…',
    confirm: (shop: string, plan: string, periods: number, amount: string) =>
      `Record ${amount} from ${shop} for ${periods} × ${plan}? This extends their subscription and cannot be undone here.`,
    recorded: (date: string) => `Recorded. Paid until ${date}.`,
    already: 'This payment was already recorded.',
    mismatch: (expected: string) => `The amount must be exactly ${expected} for this plan and length. Settle a partial or extra payment with the shop before recording it.`,
  },
  bn: {
    title: 'অপারেটর: দোকানের পরিশোধ লিখুন',
    intro: 'এটি শুধু আপনি দেখেন। মালিকের সাইন-ইন ইমেইল দিয়ে দোকান খুঁজুন, টাকা এসেছে ও রেফারেন্স মিলেছে কি না দেখুন, তারপর লিখুন। এক মিনিটের মধ্যে দোকান আবার হিসাব লিখতে পারবে।',
    email: 'মালিকের ইমেইল',
    find: 'দোকান খুঁজুন',
    notFound: 'এই ইমেইলে কোনো Shonchoy অ্যাকাউন্ট নেই।',
    failed: 'কাজটি হয়নি। তথ্য ও সংযোগ দেখে আবার চেষ্টা করুন।',
    shop: 'দোকান',
    status: 'অবস্থা',
    until: 'পরিশোধ করা আছে',
    trialUntil: 'ট্রায়াল আছে',
    plan: 'প্ল্যান',
    periods: (plan: PlanId) => (plan === 'monthly' ? 'কত মাস' : 'কত বছর'),
    amount: 'পাওয়া টাকা (৳)',
    method: 'মাধ্যম',
    reference: 'ট্রানজ্যাকশন আইডি বা নোট',
    record: 'পরিশোধ লিখুন',
    recording: 'লেখা হচ্ছে…',
    confirm: (shop: string, plan: string, periods: number, amount: string) =>
      `${shop} থেকে ${periods} × ${plan} সাবস্ক্রিপশনের জন্য ${amount} লিখবেন? এতে তাদের মেয়াদ বাড়বে এবং এখান থেকে ফেরানো যাবে না।`,
    recorded: (date: string) => `লেখা হয়েছে। ${date} পর্যন্ত পরিশোধ করা।`,
    already: 'এই পরিশোধ আগেই লেখা হয়েছে।',
    mismatch: (expected: string) => `এই প্ল্যান ও মেয়াদের জন্য টাকা ঠিক ${expected} হতে হবে। কম বা বেশি টাকা আগে দোকানের সাথে মিটিয়ে নিন, তারপর লিখুন।`,
  },
} as const;

const input = 'mt-1 block w-full min-h-11 rounded-lg border border-slate-300 px-3 text-sm';

export const AdminBillingPanel: React.FC<{ locale: Locale; billing: BillingClient }> = ({ locale, billing }) => {
  const ui = COPY[locale];
  const [email, setEmail] = useState('');
  const [shop, setShop] = useState<AdminShopView | null>(null);
  const [plan, setPlan] = useState<PlanId>('monthly');
  const [periods, setPeriods] = useState(1);
  const [amount, setAmount] = useState('');
  const [method, setMethod] = useState<(typeof METHODS)[number]>('bkash');
  const [reference, setReference] = useState('');
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  // A payment covers whole periods at the plan's price, so the amount is known.
  const expected = PLANS[plan].priceBdt * periods;
  useEffect(() => {
    setAmount(String(expected));
  }, [expected]);

  const find = async () => {
    setBusy(true);
    setMessage('');
    setShop(null);
    try {
      const found = await billing.lookup({ email: email.trim() });
      setShop(found);
      setPlan(found.plan ?? 'monthly');
      setAmount(String(PLANS[found.plan ?? 'monthly'].priceBdt * periods));
      setRequestId(crypto.randomUUID());
    } catch (error) {
      setMessage((error as { code?: string }).code === 'shonchoy/shop-not-found' ? ui.notFound : ui.failed);
    } finally {
      setBusy(false);
    }
  };

  const record = async () => {
    if (!shop) return;
    const value = Number(amount);
    if (!Number.isFinite(value) || value < 0) return;
    if (value !== expected) {
      setMessage(ui.mismatch(formatBDT(expected)));
      return;
    }
    if (!window.confirm(ui.confirm(shop.businessName, PLANS[plan].name[locale], periods, formatBDT(value)))) return;
    setBusy(true);
    setMessage('');
    try {
      const result = await billing.recordPayment({
        ownerId: shop.ownerId,
        requestId,
        plan,
        periods,
        amount: value,
        method,
        reference: reference.trim(),
      });
      setShop(result);
      setMessage(result.replayed ? ui.already : ui.recorded(billingDate(result.paidUntil, locale)));
      setRequestId(crypto.randomUUID());
      setAmount(String(expected));
      setReference('');
    } catch (error) {
      setMessage(
        (error as { code?: string }).code === 'shonchoy/billing-amount-mismatch'
          ? ui.mismatch(formatBDT(expected))
          : ui.failed
      );
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="rounded-xl border border-dashed border-slate-300 p-4 space-y-4">
      <div>
        <h3 className="text-sm font-semibold text-slate-900">{ui.title}</h3>
        <p className="mt-1 text-xs text-slate-600">{ui.intro}</p>
      </div>
      <form
        className="flex flex-col gap-2 sm:flex-row sm:items-end"
        onSubmit={(e) => {
          e.preventDefault();
          if (email.trim()) void find();
        }}
      >
        <label className="flex-1 text-xs font-medium text-slate-700">
          {ui.email}
          <input type="email" required value={email} onChange={(e) => setEmail(e.target.value)} className={input} />
        </label>
        <button type="submit" disabled={busy} className="min-h-11 rounded-lg border border-slate-300 px-4 text-sm font-semibold disabled:opacity-50">
          {ui.find}
        </button>
      </form>

      {shop && (
        <>
          <dl className="grid grid-cols-1 gap-2 text-sm sm:grid-cols-3">
            <div>
              <dt className="text-xs text-slate-500">{ui.shop}</dt>
              <dd className="font-semibold">{shop.businessName}</dd>
              <dd className="text-xs text-slate-600 break-all">{shop.email} · {shop.reference}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">{ui.status}</dt>
              <dd className="font-semibold">{shop.plan ? `${PLANS[shop.plan].name[locale]} · ` : ''}{shop.status}</dd>
            </div>
            <div>
              <dt className="text-xs text-slate-500">{shop.paidUntil ? ui.until : ui.trialUntil}</dt>
              <dd className="font-semibold">{billingDate(shop.paidUntil ?? shop.trialEndsAt, locale)}</dd>
            </div>
          </dl>
          <form
            className="grid grid-cols-1 gap-3 sm:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              void record();
            }}
          >
            <label className="text-xs font-medium text-slate-700">
              {ui.plan}
              <select value={plan} onChange={(e) => setPlan(e.target.value as PlanId)} className={input}>
                {(Object.keys(PLANS) as PlanId[]).map((id) => (
                  <option key={id} value={id}>{PLANS[id].name[locale]} · {formatBDT(PLANS[id].priceBdt)}</option>
                ))}
              </select>
            </label>
            <label className="text-xs font-medium text-slate-700">
              {ui.periods(plan)}
              <input type="number" min={1} max={12} step={1} required value={periods}
                onChange={(e) => setPeriods(Math.max(1, Math.min(12, Math.trunc(Number(e.target.value) || 1))))} className={input} />
            </label>
            <label className="text-xs font-medium text-slate-700">
              {ui.amount}
              <input type="number" min={0} step="0.01" required inputMode="decimal" value={amount}
                onChange={(e) => setAmount(e.target.value)} className={input} />
            </label>
            <label className="text-xs font-medium text-slate-700">
              {ui.method}
              <select value={method} onChange={(e) => setMethod(e.target.value as (typeof METHODS)[number])} className={input}>
                {METHODS.map((m) => (
                  <option key={m} value={m}>{m}</option>
                ))}
              </select>
            </label>
            <label className="text-xs font-medium text-slate-700 sm:col-span-2">
              {ui.reference}
              <input type="text" maxLength={80} value={reference} onChange={(e) => setReference(e.target.value)} className={input} />
            </label>
            <button type="submit" disabled={busy || amount === ''}
              className="min-h-11 rounded-lg bg-emerald-800 px-4 text-sm font-semibold text-white disabled:opacity-50 sm:col-span-2">
              {busy ? ui.recording : ui.record}
            </button>
          </form>
        </>
      )}
      {message && <p role="status" className="text-sm text-slate-800">{message}</p>}
    </div>
  );
};
