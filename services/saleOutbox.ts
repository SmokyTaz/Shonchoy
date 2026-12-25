/**
 * Sales recorded while the shop is offline wait here, on this device, until
 * the server accepts them. Each entry keeps its requestId, so sending it again
 * after a lost response returns the same invoice instead of a second sale.
 *
 * Entries are kept per signed-in account in localStorage. Nothing here is the
 * book of record: a sale counts only once the server has accepted it.
 *
 * Privacy and safety (Fahad's review, FR-08; threat model in docs/OFFLINE.md):
 * - Only what the server needs to record the sale is kept: the customer's id,
 *   or name and phone for matching. Email and address are never queued.
 * - A sale older than OUTBOX_MAX_AGE_DAYS is not sent by itself; it waits for
 *   the owner to send or remove it, because stock and prices may have moved.
 * - Signing out asks what to do with unsent sales: keep them for this account,
 *   or delete them from the device. Nothing is dropped without that choice.
 * - Each entry keeps its requestId, so a resend never records a second sale.
 */

export type OutboxSaleBody = {
  requestId: string;
  customerId?: string;
  customerName: string;
  customerPhone?: string;
  customerEmail?: string;
  customerAddress?: string;
  items: { itemId: string; quantity: number }[];
  paid: boolean;
  paymentMethod?: 'cash' | 'bkash' | 'nagad';
  transactionId?: string;
  expectedTotal?: number;
};

/** A queued sale this old is held for the owner's review instead of being sent. */
export const OUTBOX_MAX_AGE_DAYS = 7;
const DAY_MS = 86_400_000;

export type OutboxEntry = {
  id: string; // the sale's requestId
  shopId: string;
  savedAt: string;
  body: OutboxSaleBody;
  /** What the person saw when they saved it, for the waiting list. */
  summary: { customerName: string; total: number; lines: { name: string; quantity: number; price: number }[] };
  status: 'waiting' | 'needs-attention';
  attempts: number;
  lastError?: { code: string; message: string };
  invoiceNumber?: string;
  /** Set when the owner chose to send a sale past OUTBOX_MAX_AGE_DAYS anyway. */
  reviewed?: boolean;
};

export type SendResult = { invoiceId: string; invoiceNumber: string };
export type SendFn = (body: OutboxSaleBody, shopId: string) => Promise<SendResult>;

type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** Most sales one device may hold unsent. Past this, sales are refused offline. */
export const OUTBOX_LIMIT = 200;

export class OutboxFullError extends Error {
  readonly code = 'shonchoy/offline-queue-full';
  constructor() {
    super(`This device already holds ${OUTBOX_LIMIT} unsent sales. Connect to the internet to send them first.`);
  }
}

/** Errors that mean "try again later" rather than "this sale was refused". */
export function isRetryableSendError(error: unknown): boolean {
  const code = (error as { code?: unknown } | null)?.code;
  const status = (error as { status?: unknown } | null)?.status;
  if (code === 'shonchoy/server-unavailable' || code === 'shonchoy/unavailable') return true;
  if (code === 'shonchoy/unauthorized') return true; // token refresh on next attempt
  if (code === 'shonchoy/rate-limited') return true;
  return typeof status === 'number' && (status >= 500 || status === 429 || status === 401);
}

export function outboxKey(uid: string): string {
  return `shonchoy_outbox_v1_${uid}`;
}

function isEntry(value: unknown): value is OutboxEntry {
  if (!value || typeof value !== 'object') return false;
  const e = value as Record<string, unknown>;
  const body = e.body as Record<string, unknown> | undefined;
  return (
    typeof e.id === 'string' &&
    typeof e.shopId === 'string' &&
    typeof e.savedAt === 'string' &&
    !!body &&
    body.requestId === e.id &&
    Array.isArray(body.items) &&
    (e.status === 'waiting' || e.status === 'needs-attention')
  );
}

export function createSaleOutbox(deps: { uid: string; storage: StorageLike | null; now?: () => Date }) {
  const key = outboxKey(deps.uid);
  const now = deps.now ?? (() => new Date());
  const listeners = new Set<(entries: OutboxEntry[]) => void>();
  let flushing: Promise<FlushReport> | null = null;

  const read = (): OutboxEntry[] => {
    try {
      const raw = deps.storage?.getItem(key);
      const parsed = raw ? (JSON.parse(raw) as unknown) : [];
      return Array.isArray(parsed) ? parsed.filter(isEntry) : [];
    } catch {
      return [];
    }
  };

  const write = (entries: OutboxEntry[]) => {
    if (entries.length) deps.storage?.setItem(key, JSON.stringify(entries));
    else deps.storage?.removeItem(key);
    for (const listener of listeners) listener(entries);
  };

  type FlushReport = { sent: SendResult[]; refused: OutboxEntry[]; stoppedEarly: boolean };

  return {
    list: read,
    count: () => read().length,
    subscribe(listener: (entries: OutboxEntry[]) => void): () => void {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    /** Save a sale to send later. Saving the same requestId twice keeps one entry. */
    add(entry: Pick<OutboxEntry, 'shopId' | 'body' | 'summary'>): OutboxEntry {
      const entries = read();
      const existing = entries.find((e) => e.id === entry.body.requestId);
      if (existing) return existing;
      if (entries.length >= OUTBOX_LIMIT) throw new OutboxFullError();
      const saved: OutboxEntry = {
        id: entry.body.requestId,
        shopId: entry.shopId,
        savedAt: now().toISOString(),
        body: entry.body,
        summary: entry.summary,
        status: 'waiting',
        attempts: 0,
      };
      // localStorage can refuse (quota, private mode); let the caller know the
      // sale was NOT kept rather than show a false "saved".
      write([...entries, saved]);
      return saved;
    },
    discard(id: string) {
      write(read().filter((e) => e.id !== id));
    },
    /** Delete every unsent sale of this account from the device (sign-out on a shared device). */
    discardAll() {
      write([]);
    },
    /** Put a refused sale back in line, e.g. after the owner fixed the stock. */
    retry(id: string, options: { dropExpectedTotal?: boolean } = {}) {
      write(
        read().map((e) => {
          if (e.id !== id) return e;
          const body = { ...e.body };
          // Sending without the agreed total lets the server charge today's
          // price. Only on the person's explicit choice in the waiting list.
          if (options.dropExpectedTotal) delete body.expectedTotal;
          return { ...e, body, status: 'waiting' as const, lastError: undefined, reviewed: true };
        })
      );
    },
    /**
     * Send waiting sales oldest first. A network or server failure stops the
     * run and keeps everything for later; a refusal (stock, price, customer,
     * access) marks that sale for attention and moves on to the next.
     */
    flush(send: SendFn): Promise<FlushReport> {
      if (flushing) return flushing;
      flushing = (async () => {
        const report: FlushReport = { sent: [], refused: [], stoppedEarly: false };
        for (const entry of read()) {
          if (entry.status !== 'waiting') continue;
          const ageMs = now().getTime() - Date.parse(entry.savedAt);
          if (!entry.reviewed && Number.isFinite(ageMs) && ageMs > OUTBOX_MAX_AGE_DAYS * DAY_MS) {
            const held = {
              ...entry,
              status: 'needs-attention' as const,
              lastError: {
                code: 'shonchoy/offline-sale-stale',
                message: `Saved more than ${OUTBOX_MAX_AGE_DAYS} days ago. Check it, then send or remove it.`,
              },
            };
            write(read().map((e) => (e.id === entry.id ? held : e)));
            report.refused.push(held);
            continue;
          }
          try {
            const result = await send(entry.body, entry.shopId);
            report.sent.push(result);
            write(read().filter((e) => e.id !== entry.id));
          } catch (error) {
            const attempts = entry.attempts + 1;
            if (isRetryableSendError(error)) {
              write(read().map((e) => (e.id === entry.id ? { ...e, attempts } : e)));
              report.stoppedEarly = true;
              break;
            }
            const lastError = {
              code: String((error as { code?: unknown }).code ?? 'shonchoy/invalid-request'),
              message: String((error as { message?: unknown }).message ?? 'Refused'),
            };
            const refused = { ...entry, attempts, status: 'needs-attention' as const, lastError };
            write(read().map((e) => (e.id === entry.id ? refused : e)));
            report.refused.push(refused);
          }
        }
        return report;
      })().finally(() => {
        flushing = null;
      });
      return flushing;
    },
  };
}

export type SaleOutbox = ReturnType<typeof createSaleOutbox>;

/**
 * Whether a failed sale should be kept on this device instead of shown as an
 * error. Only "couldn't reach or confirm" failures qualify: the sale may or may
 * not have landed, and its requestId makes sending it again safe. Refusals
 * (stock, price, access) are shown at once so the cashier can fix them.
 */
export function shouldQueueOffline(error: unknown): boolean {
  return (error as { code?: unknown } | null)?.code === 'shonchoy/server-unavailable';
}

type SaleLine = { itemId: string; name: string; quantity: number; price: number };

function toPoisha(amount: number): number {
  return Math.round(Number(amount) * 100);
}

/**
 * Builds the queued form of a sale. The server owns VAT and charges none at
 * launch, so the agreed total is the sum of the lines. Keeping it means a sale
 * is refused, not silently repriced, if a price changed before it was sent.
 */
export function outboxSaleFrom(
  shopId: string,
  sale: {
    requestId: string;
    customerId?: string;
    customerName: string;
    customerPhone?: string;
    customerEmail?: string;
    customerAddress?: string;
    items: SaleLine[];
    paid: boolean;
    paymentMethod?: 'cash' | 'bkash' | 'nagad';
    transactionId?: string;
    expectedTotal?: number;
  }
): Pick<OutboxEntry, 'shopId' | 'body' | 'summary'> {
  const lines = sale.items.map((line) => ({
    itemId: line.itemId,
    name: line.name,
    quantity: Math.trunc(Number(line.quantity)),
    price: Number(line.price),
  }));
  const total = lines.reduce((sum, l) => sum + toPoisha(l.price) * l.quantity, 0) / 100;
  const body: OutboxSaleBody = {
    requestId: sale.requestId,
    customerName: sale.customerName,
    items: lines.map(({ itemId, quantity }) => ({ itemId, quantity })),
    paid: sale.paid,
    expectedTotal: sale.expectedTotal ?? total,
  };
  if (sale.customerId) body.customerId = sale.customerId;
  // Phone is kept only when there is no customer id, to match the right
  // customer on the server. Email and address never go on the device (FR-08).
  else if (sale.customerPhone) body.customerPhone = sale.customerPhone;
  if (sale.paymentMethod) body.paymentMethod = sale.paymentMethod;
  if (sale.transactionId) body.transactionId = sale.transactionId;
  return {
    shopId,
    body,
    summary: {
      customerName: sale.customerName,
      total: body.expectedTotal ?? total,
      lines: lines.map(({ name, quantity, price }) => ({ name, quantity, price })),
    },
  };
}

/** Units of each item held by unsent sales, so the till does not oversell them. */
export function heldQuantities(entries: OutboxEntry[], shopId: string): Map<string, number> {
  const held = new Map<string, number>();
  for (const entry of entries) {
    if (entry.shopId !== shopId) continue;
    for (const line of entry.body.items) {
      held.set(line.itemId, (held.get(line.itemId) ?? 0) + line.quantity);
    }
  }
  return held;
}
