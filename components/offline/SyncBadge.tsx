import React, { useEffect, useId, useRef, useState } from 'react';
import { CloudOff, RefreshCw, X } from 'lucide-react';
import type { Locale } from '../../types';
import { formatBDT } from '../../i18n';
import type { OutboxEntry } from '../../services/saleOutbox';

const COPY = {
  en: {
    offline: 'Offline',
    waiting: (n: number) => (n === 1 ? '1 sale waiting to send' : `${n} sales waiting to send`),
    attention: (n: number) => (n === 1 ? '1 sale needs a look' : `${n} sales need a look`),
    title: 'Sales saved on this device',
    intro:
      'These sales were made without a connection. They are sent to your books automatically when the internet is back. Until then they do not show in reports or stock.',
    sendNow: 'Send now',
    sending: 'Sending…',
    retry: 'Try again',
    sendCurrent: 'Send at today’s price',
    discard: 'Remove',
    confirmDiscard: 'Remove this sale from the device? It was never recorded, so it will be lost.',
    waitingStatus: 'Waiting',
    refused: 'Not accepted',
    close: 'Close',
    savedAt: 'Saved',
    totalChanged: 'The price or stock changed since this sale was made.',
    stale: 'Saved more than a week ago, so it was not sent by itself. Check the items and price, then send or remove it.',
  },
  bn: {
    offline: 'অফলাইন',
    waiting: (n: number) => `${n}টি বিক্রি পাঠানোর অপেক্ষায়`,
    attention: (n: number) => `${n}টি বিক্রি দেখা দরকার`,
    title: 'এই ডিভাইসে রাখা বিক্রি',
    intro:
      'এই বিক্রিগুলো সংযোগ ছাড়া করা হয়েছে। ইন্টারনেট ফিরলে নিজে থেকেই আপনার খাতায় পাঠানো হবে। ততক্ষণ এগুলো রিপোর্ট বা স্টকে দেখাবে না।',
    sendNow: 'এখন পাঠান',
    sending: 'পাঠানো হচ্ছে…',
    retry: 'আবার চেষ্টা করুন',
    sendCurrent: 'আজকের দামে পাঠান',
    discard: 'সরিয়ে দিন',
    confirmDiscard: 'এই বিক্রিটি ডিভাইস থেকে সরাবেন? এটি কখনো খাতায় ওঠেনি, তাই হারিয়ে যাবে।',
    waitingStatus: 'অপেক্ষায়',
    refused: 'গ্রহণ হয়নি',
    close: 'বন্ধ করুন',
    savedAt: 'রাখা হয়েছে',
    totalChanged: 'বিক্রির পর দাম বা স্টক বদলেছে।',
    stale: 'এক সপ্তাহের বেশি আগে রাখা, তাই নিজে থেকে পাঠানো হয়নি। পণ্য ও দাম দেখে পাঠান বা সরিয়ে দিন।',
  },
} as const;

const PRICE_CODES = new Set(['shonchoy/quick-sale-total-changed', 'shonchoy/quick-sale-stock-changed']);

export const SyncBadge: React.FC<{
  locale: Locale;
  online: boolean;
  entries: OutboxEntry[];
  busy: boolean;
  onSendNow: () => void;
  onRetry: (id: string, dropExpectedTotal: boolean) => void;
  onDiscard: (id: string) => void;
}> = ({ locale, online, entries, busy, onSendNow, onRetry, onDiscard }) => {
  const copy = COPY[locale];
  const [open, setOpen] = useState(false);
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const waiting = entries.filter((e) => e.status === 'waiting').length;
  const attention = entries.length - waiting;

  useEffect(() => {
    if (open) closeRef.current?.focus();
  }, [open]);
  useEffect(() => {
    if (open && entries.length === 0) setOpen(false);
  }, [open, entries.length]);

  if (online && entries.length === 0) return null;

  const label = attention
    ? copy.attention(attention)
    : waiting
      ? copy.waiting(waiting)
      : copy.offline;
  const tone = attention
    ? 'border-red-300 bg-red-50 text-red-800'
    : 'border-amber-300 bg-amber-50 text-amber-900';

  return (
    <>
      <button
        type="button"
        onClick={() => entries.length && setOpen(true)}
        aria-haspopup={entries.length ? 'dialog' : undefined}
        className={`inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-2.5 text-xs font-semibold ${tone}`}
      >
        {!online && <CloudOff size={14} aria-hidden="true" />}
        <span>{!online && entries.length ? `${copy.offline} · ${label}` : label}</span>
      </button>

      {open && (
        <div className="fixed inset-0 z-50 flex items-end justify-center bg-slate-900/40 p-0 sm:items-center sm:p-4">
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby={titleId}
            onKeyDown={(e) => e.key === 'Escape' && setOpen(false)}
            className="max-h-[90vh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-white p-5 shadow-xl sm:rounded-2xl"
          >
            <div className="flex items-start justify-between gap-3">
              <h2 id={titleId} className="text-lg font-semibold text-slate-900">{copy.title}</h2>
              <button
                ref={closeRef}
                type="button"
                onClick={() => setOpen(false)}
                aria-label={copy.close}
                className="inline-grid size-11 place-items-center rounded-lg text-slate-600 hover:bg-slate-100"
              >
                <X size={18} />
              </button>
            </div>
            <p className="mt-2 text-sm text-slate-700">{copy.intro}</p>

            <ul className="mt-4 space-y-3">
              {entries.map((entry) => (
                <li key={entry.id} className="rounded-xl border border-slate-200 p-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <p className="truncate font-medium text-slate-900">{entry.summary.customerName}</p>
                      <p className="text-xs text-slate-600">
                        {copy.savedAt}{' '}
                        {new Date(entry.savedAt).toLocaleString(locale === 'bn' ? 'bn-BD' : 'en-GB')}
                      </p>
                    </div>
                    <p className="shrink-0 font-semibold tabular-nums text-slate-900">{formatBDT(entry.summary.total)}</p>
                  </div>
                  <p className="mt-1 text-xs text-slate-600">
                    {entry.summary.lines.map((l) => `${l.name} × ${l.quantity}`).join(', ')}
                  </p>
                  {entry.status === 'needs-attention' ? (
                    <div className="mt-2">
                      <p className="text-sm font-medium text-red-700">
                        {copy.refused}:{' '}
                        {PRICE_CODES.has(entry.lastError?.code ?? '')
                          ? copy.totalChanged
                          : entry.lastError?.code === 'shonchoy/offline-sale-stale'
                            ? copy.stale
                            : entry.lastError?.message}
                      </p>
                      <div className="mt-2 flex flex-wrap gap-2">
                        {entry.lastError?.code === 'shonchoy/quick-sale-total-changed' ? (
                          <button
                            type="button"
                            disabled={busy || !online}
                            onClick={() => onRetry(entry.id, true)}
                            className="min-h-11 rounded-lg bg-emerald-800 px-3 text-sm font-semibold text-white disabled:opacity-50"
                          >
                            {copy.sendCurrent}
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={busy || !online}
                            onClick={() => onRetry(entry.id, false)}
                            className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-800 disabled:opacity-50"
                          >
                            {copy.retry}
                          </button>
                        )}
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => window.confirm(copy.confirmDiscard) && onDiscard(entry.id)}
                          className="min-h-11 rounded-lg border border-red-300 px-3 text-sm font-semibold text-red-700 disabled:opacity-50"
                        >
                          {copy.discard}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <p className="mt-2 text-xs font-medium text-amber-800">{copy.waitingStatus}</p>
                  )}
                </li>
              ))}
            </ul>

            {waiting > 0 && (
              <button
                type="button"
                disabled={busy || !online}
                onClick={onSendNow}
                className="mt-4 inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-lg bg-emerald-800 px-4 text-sm font-semibold text-white disabled:opacity-50"
              >
                <RefreshCw size={16} aria-hidden="true" className={busy ? 'animate-spin' : undefined} />
                {busy ? copy.sending : copy.sendNow}
              </button>
            )}
          </div>
        </div>
      )}
    </>
  );
};
