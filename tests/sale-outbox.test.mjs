import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createSaleOutbox,
  heldQuantities,
  isRetryableSendError,
  OUTBOX_LIMIT,
  OUTBOX_MAX_AGE_DAYS,
  OutboxFullError,
  outboxKey,
  outboxSaleFrom,
  shouldQueueOffline,
} from '../services/saleOutbox.ts';
import { bindLedgerAuth, bindLedgerShop, ledgerApi, SHOP_HEADER, shopHeadersFor } from '../services/ledgerApi.ts';

function memoryStorage() {
  const map = new Map();
  return {
    map,
    getItem: (k) => (map.has(k) ? map.get(k) : null),
    setItem: (k, v) => map.set(k, String(v)),
    removeItem: (k) => map.delete(k),
  };
}

const err = (code, status) => Object.assign(new Error(code), { code, status });

function sale(requestId, overrides = {}) {
  return outboxSaleFrom('owner-1', {
    requestId,
    customerName: 'Walk-in cash sale (Quick Sale)',
    items: [
      { itemId: 'rice', name: 'Rice 1kg', quantity: 2, price: 85.5 },
      { itemId: 'oil', name: 'Oil', quantity: 1, price: 190 },
    ],
    paid: true,
    paymentMethod: 'cash',
    ...overrides,
  });
}

test('a queued sale keeps its requestId, its lines and the total agreed at the till', () => {
  const queued = sale('req-1');
  assert.equal(queued.body.requestId, 'req-1');
  assert.deepEqual(queued.body.items, [
    { itemId: 'rice', quantity: 2 },
    { itemId: 'oil', quantity: 1 },
  ]);
  assert.equal(queued.body.expectedTotal, 361);
  assert.equal(queued.summary.total, 361);
  assert.equal(queued.body.paymentMethod, 'cash');
  assert.equal('customerPhone' in queued.body, false, 'empty fields are left out');
  // A total the till already confirmed wins over the line sum.
  assert.equal(sale('req-2', { expectedTotal: 400 }).body.expectedTotal, 400);
  // Paisa are summed exactly, not as floats.
  const paisa = outboxSaleFrom('s', {
    requestId: 'p', customerName: 'x', paid: true,
    items: [{ itemId: 'a', name: 'a', quantity: 3, price: 0.1 }],
  });
  assert.equal(paisa.body.expectedTotal, 0.3);
});

test('only "could not reach the server" failures are queued; refusals are shown at once', () => {
  assert.equal(shouldQueueOffline(err('shonchoy/server-unavailable', 503)), true);
  assert.equal(shouldQueueOffline(err('shonchoy/quick-sale-stock-changed', 409)), false);
  assert.equal(shouldQueueOffline(err('shonchoy/not-staff', 403)), false);
  assert.equal(shouldQueueOffline(new Error('boom')), false);
  assert.equal(shouldQueueOffline(null), false);

  assert.equal(isRetryableSendError(err('shonchoy/server-unavailable', 503)), true);
  assert.equal(isRetryableSendError(err('shonchoy/unauthorized', 401)), true);
  assert.equal(isRetryableSendError(err('shonchoy/rate-limited', 429)), true);
  assert.equal(isRetryableSendError(err('shonchoy/quick-sale-total-changed', 409)), false);
  assert.equal(isRetryableSendError(err('shonchoy/not-staff', 403)), false);
});

test('adding the same sale twice keeps one entry, and the queue is per account', () => {
  const storage = memoryStorage();
  const outbox = createSaleOutbox({ uid: 'cashier-1', storage, now: () => new Date('2026-12-20T05:00:00Z') });
  const first = outbox.add(sale('req-1'));
  const again = outbox.add(sale('req-1'));
  assert.equal(first.id, 'req-1');
  assert.equal(again.savedAt, first.savedAt);
  assert.equal(outbox.count(), 1);
  assert.ok(storage.map.has(outboxKey('cashier-1')));
  const other = createSaleOutbox({ uid: 'someone-else', storage });
  assert.equal(other.count(), 0, 'another account on the same device sees none of it');
});

test('the queue refuses new sales once it is full instead of dropping old ones', () => {
  const outbox = createSaleOutbox({ uid: 'u', storage: memoryStorage() });
  for (let i = 0; i < OUTBOX_LIMIT; i += 1) outbox.add(sale(`req-${i}`));
  assert.throws(() => outbox.add(sale('one-too-many')), OutboxFullError);
  assert.equal(outbox.count(), OUTBOX_LIMIT);
});

test('a damaged or tampered store is ignored, not trusted', () => {
  const storage = memoryStorage();
  storage.setItem(outboxKey('u'), '{not json');
  assert.deepEqual(createSaleOutbox({ uid: 'u', storage }).list(), []);
  storage.setItem(
    outboxKey('u'),
    JSON.stringify([
      { id: 'a', shopId: 's', savedAt: 'x', status: 'waiting', body: { requestId: 'b', items: [] } },
      { id: 'c', shopId: 's', savedAt: 'x', status: 'sent', body: { requestId: 'c', items: [] } },
    ])
  );
  assert.deepEqual(createSaleOutbox({ uid: 'u', storage }).list(), []);
});

test('sending goes oldest first and each sale to the shop it was made in', async () => {
  const outbox = createSaleOutbox({ uid: 'cashier-1', storage: memoryStorage() });
  outbox.add(sale('req-1'));
  outbox.add({ ...sale('req-2'), shopId: 'cashier-1' });
  const calls = [];
  const report = await outbox.flush(async (body, shopId) => {
    calls.push([body.requestId, shopId]);
    return { invoiceId: `inv-${body.requestId}`, invoiceNumber: 'INV-1' };
  });
  assert.deepEqual(calls, [['req-1', 'owner-1'], ['req-2', 'cashier-1']]);
  assert.equal(report.sent.length, 2);
  assert.equal(outbox.count(), 0);
});

test('a lost connection stops the run and keeps every unsent sale', async () => {
  const outbox = createSaleOutbox({ uid: 'u', storage: memoryStorage() });
  outbox.add(sale('req-1'));
  outbox.add(sale('req-2'));
  let sent = 0;
  const report = await outbox.flush(async () => {
    sent += 1;
    throw err('shonchoy/server-unavailable', 503);
  });
  assert.equal(sent, 1, 'does not keep hammering a server it cannot reach');
  assert.equal(report.stoppedEarly, true);
  assert.deepEqual(outbox.list().map((e) => [e.id, e.status, e.attempts]), [
    ['req-1', 'waiting', 1],
    ['req-2', 'waiting', 0],
  ]);
});

test('a refused sale is kept for the person to decide, and the rest still go', async () => {
  const outbox = createSaleOutbox({ uid: 'u', storage: memoryStorage() });
  outbox.add(sale('req-1'));
  outbox.add(sale('req-2'));
  const report = await outbox.flush(async (body) => {
    if (body.requestId === 'req-1') throw err('shonchoy/quick-sale-total-changed', 409);
    return { invoiceId: 'inv-2', invoiceNumber: 'INV-2' };
  });
  assert.equal(report.sent.length, 1);
  assert.equal(report.refused.length, 1);
  const [left] = outbox.list();
  assert.equal(left.id, 'req-1');
  assert.equal(left.status, 'needs-attention');
  assert.equal(left.lastError.code, 'shonchoy/quick-sale-total-changed');

  // A refused sale is not sent again on its own.
  let called = false;
  await outbox.flush(async () => { called = true; return { invoiceId: 'x', invoiceNumber: 'x' }; });
  assert.equal(called, false);

  // Only the person's choice drops the agreed total.
  outbox.retry('req-1');
  assert.equal(outbox.list()[0].body.expectedTotal, 361);
  assert.equal(outbox.list()[0].status, 'waiting');
  await outbox.flush(async () => { throw err('shonchoy/quick-sale-total-changed', 409); });
  outbox.retry('req-1', { dropExpectedTotal: true });
  assert.equal('expectedTotal' in outbox.list()[0].body, false);
  assert.equal(outbox.list()[0].body.requestId, 'req-1', 'same sale, same requestId');

  outbox.discard('req-1');
  assert.equal(outbox.count(), 0);
});

test('two sends started together run once', async () => {
  const outbox = createSaleOutbox({ uid: 'u', storage: memoryStorage() });
  outbox.add(sale('req-1'));
  let calls = 0;
  const send = async () => {
    calls += 1;
    await new Promise((r) => setTimeout(r, 5));
    return { invoiceId: 'i', invoiceNumber: 'n' };
  };
  const [a, b] = await Promise.all([outbox.flush(send), outbox.flush(send)]);
  assert.equal(calls, 1);
  assert.equal(a, b);
});

test('listeners hear every change', () => {
  const outbox = createSaleOutbox({ uid: 'u', storage: memoryStorage() });
  const seen = [];
  const stop = outbox.subscribe((entries) => seen.push(entries.length));
  outbox.add(sale('req-1'));
  outbox.discard('req-1');
  stop();
  outbox.add(sale('req-2'));
  assert.deepEqual(seen, [1, 0]);
});

test('units in unsent sales are held back from the till for that shop only', () => {
  const outbox = createSaleOutbox({ uid: 'u', storage: memoryStorage() });
  outbox.add(sale('req-1'));
  outbox.add(sale('req-2'));
  outbox.add({ ...sale('req-3'), shopId: 'other-shop' });
  const held = heldQuantities(outbox.list(), 'owner-1');
  assert.equal(held.get('rice'), 4);
  assert.equal(held.get('oil'), 2);
  assert.equal(heldQuantities(outbox.list(), 'nobody').size, 0);
});

test('a queued sale is sent with the shop header of the shop it was made in', async () => {
  assert.deepEqual(shopHeadersFor('owner-1', 'cashier-1'), { [SHOP_HEADER]: 'owner-1' });
  assert.deepEqual(shopHeadersFor('cashier-1', 'cashier-1'), {});

  const realFetch = globalThis.fetch;
  const seen = [];
  globalThis.fetch = async (url, init) => {
    seen.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ invoiceId: 'i1', invoiceNumber: 'INV-1', replayed: false, total: 361, paid: true }), {
      status: 201,
      headers: { 'Content-Type': 'application/json' },
    });
  };
  try {
    bindLedgerAuth(async () => 'token');
    // The session has since moved on (e.g. the cashier left): the queued sale
    // still names the shop it was rung up in.
    bindLedgerShop(null);
    const result = await ledgerApi.createSaleInShop(sale('req-1').body, 'owner-1', 'cashier-1');
    assert.equal(result.invoiceId, 'i1');
    assert.equal(seen[0].url, '/api/v1/ledger/sales');
    assert.equal(seen[0].headers[SHOP_HEADER], 'owner-1');
    assert.equal(seen[0].body.requestId, 'req-1');
  } finally {
    globalThis.fetch = realFetch;
    bindLedgerShop(null);
  }
});


test('FR-08: only what the server needs is kept on the device; email and address never are', () => {
  const store = memoryStorage();
  const outbox = createSaleOutbox({ uid: 'cashier-1', storage: store });
  const newCustomer = sale('req-new', {
    customerName: 'Rahim', customerPhone: '01700000001', customerEmail: 'rahim@example.test', customerAddress: 'House 1, Dhaka',
  });
  assert.equal(newCustomer.body.customerPhone, '01700000001', 'phone is kept to match the customer');
  assert.equal('customerEmail' in newCustomer.body, false);
  assert.equal('customerAddress' in newCustomer.body, false);
  const known = sale('req-known', { customerId: 'cust-1', customerName: 'Rahim', customerPhone: '01700000001' });
  assert.equal(known.body.customerId, 'cust-1');
  assert.equal('customerPhone' in known.body, false, 'a known customer needs only the id');
  outbox.add(newCustomer);
  outbox.add(known);
  const raw = store.getItem(outboxKey('cashier-1'));
  assert.equal(raw.includes('rahim@example.test'), false);
  assert.equal(raw.includes('House 1'), false);
});

test('FR-08: a sale older than the limit is held for review, sent only on an explicit retry, never dropped', async () => {
  const store = memoryStorage();
  let clock = new Date('2026-12-01T05:00:00Z');
  const outbox = createSaleOutbox({ uid: 'cashier-1', storage: store, now: () => clock });
  outbox.add(sale('old-1'));
  clock = new Date(clock.getTime() + (OUTBOX_MAX_AGE_DAYS + 1) * 86_400_000);
  outbox.add(sale('new-1'));
  const sent = [];
  const send = async (body) => { sent.push(body.requestId); return { invoiceId: `inv-${body.requestId}`, invoiceNumber: 'INV-1' }; };
  const report = await outbox.flush(send);
  assert.deepEqual(sent, ['new-1'], 'the fresh sale goes; the old one waits');
  assert.equal(report.refused[0].lastError.code, 'shonchoy/offline-sale-stale');
  assert.deepEqual(outbox.list().map((e) => [e.id, e.status]), [['old-1', 'needs-attention']]);
  outbox.retry('old-1');
  await outbox.flush(send);
  assert.deepEqual(sent, ['new-1', 'old-1'], 'sent once the owner chose to');
  assert.equal(outbox.count(), 0);
});

test('FR-08: deleting all unsent sales on sign-out clears this account only', () => {
  const store = memoryStorage();
  const mine = createSaleOutbox({ uid: 'cashier-1', storage: store });
  const theirs = createSaleOutbox({ uid: 'cashier-2', storage: store });
  mine.add(sale('a'));
  theirs.add(sale('b'));
  mine.discardAll();
  assert.equal(mine.count(), 0);
  assert.equal(store.getItem(outboxKey('cashier-1')), null);
  assert.equal(theirs.count(), 1);
});
