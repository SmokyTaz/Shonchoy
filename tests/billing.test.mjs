import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
  addMonths,
  billingState,
  extendPaidUntil,
  GRACE_DAYS,
  newBillingRecord,
  PLANS,
  REMINDER_DAYS,
  shopPaymentReference,
  TRIAL_DAYS,
} from '../domain/billing.ts';
import {
  SHONCHOY_SUBSCRIPTION_MONTHLY_BDT,
  SHONCHOY_SUBSCRIPTION_YEARLY_BDT,
} from '../services/subscriptionBilling.ts';
import {
  billingConfigFromEnv,
  createBillingGuard,
  createMemoryBillingStore,
  mountBillingRoutes,
} from '../server/billing.ts';
import { createMemoryStaffStore, createShopResolver, mountStaffRoutes } from '../server/staff.ts';
import { mountLedgerRoutes } from '../server/ledger/routes.ts';
import { createErrorReporter, resolveObservabilityConfig, setErrorReporter } from '../server/observability.ts';
import { billingNotice, createBillingClient } from '../services/billingApi.ts';
import { bindLedgerShop, SHOP_HEADER } from '../services/ledgerApi.ts';

const reported = [];
setErrorReporter(
  createErrorReporter({
    config: resolveObservabilityConfig({}),
    write: (line) => reported.push(line),
    fetch: async () => new Response(''),
  })
);

const DAY = 86_400_000;
const START = new Date('2026-12-20T06:00:00Z');
const at = (days) => new Date(START.getTime() + days * DAY);

test('a new shop gets the free trial the terms promise', () => {
  assert.equal(TRIAL_DAYS, 7, 'the Terms say 7 days; change both together');
  assert.equal(GRACE_DAYS, 7, 'the Terms say 7 more days after a late payment');
  const record = newBillingRecord(START);
  assert.equal(record.plan, null);
  assert.equal(record.paidUntil, null);
  assert.equal(Date.parse(record.trialEndsAt) - START.getTime(), TRIAL_DAYS * DAY);
  const state = billingState(record, START);
  assert.equal(state.status, 'trial');
  assert.equal(state.daysLeft, TRIAL_DAYS);
  assert.equal(state.writable, true);
});

test('an unpaid trial becomes read-only at its end, with no grace days', () => {
  const record = newBillingRecord(START);
  const trialEnd = Date.parse(record.trialEndsAt);
  assert.equal(billingState(record, new Date(trialEnd - 1)).status, 'trial');
  const ended = billingState(record, new Date(trialEnd));
  assert.equal(ended.status, 'read-only');
  assert.equal(ended.writable, false);
  assert.equal(ended.readOnlyAt, record.trialEndsAt);
  assert.equal(ended.daysLeft, 0);
});

test('a lapsed paid period keeps working for the grace days, then becomes read-only', () => {
  const paidUntil = at(40).toISOString();
  const record = { ...newBillingRecord(START), plan: 'monthly', paidUntil };
  assert.equal(billingState(record, at(30)).status, 'active');
  assert.equal(billingState(record, at(30)).daysLeft, 10);
  const grace = billingState(record, at(40));
  assert.equal(grace.status, 'grace');
  assert.equal(grace.writable, true);
  assert.equal(grace.daysLeft, GRACE_DAYS);
  assert.equal(grace.readOnlyAt, at(40 + GRACE_DAYS).toISOString());
  assert.equal(billingState(record, new Date(at(40 + GRACE_DAYS).getTime() - 1)).status, 'grace');
  assert.equal(billingState(record, at(40 + GRACE_DAYS)).status, 'read-only');
});

test('paying adds whole months to the later of now, the trial end and the paid date', () => {
  const record = newBillingRecord(START);
  // Paid during the trial: the month starts when the trial ends, and the shop shows as paid.
  const early = extendPaidUntil(record, 1, at(3));
  assert.equal(early, addMonths(new Date(record.trialEndsAt), 1).toISOString());
  assert.equal(billingState({ ...record, plan: 'monthly', paidUntil: early }, at(3)).status, 'active');
  // Paid long after everything ended: starts now.
  assert.equal(extendPaidUntil(record, 12, at(60)), addMonths(at(60), 12).toISOString());
  // Paid early on a paid period: adds to the end.
  const paid = { ...record, paidUntil: at(40).toISOString() };
  assert.equal(extendPaidUntil(paid, 1, at(30)), addMonths(at(40), 1).toISOString());
  // Month ends are kept sensible.
  assert.equal(addMonths(new Date('2027-01-31T10:00:00Z'), 1).toISOString(), '2027-02-28T10:00:00.000Z');
  assert.equal(addMonths(new Date('2027-12-15T00:00:00Z'), 1).toISOString(), '2028-01-15T00:00:00.000Z');
  assert.equal(addMonths(new Date('2028-02-29T00:00:00Z'), 12).toISOString(), '2029-02-28T00:00:00.000Z');
});

test('prices match the published ones, and the payment reference is stable', () => {
  assert.equal(PLANS.monthly.priceBdt, SHONCHOY_SUBSCRIPTION_MONTHLY_BDT);
  assert.equal(PLANS.yearly.priceBdt, SHONCHOY_SUBSCRIPTION_YEARLY_BDT);
  assert.equal(PLANS.monthly.months, 1);
  assert.equal(PLANS.yearly.months, 12);
  assert.equal(shopPaymentReference('aB3_dE-fGhIjK'), 'SH-AB3DEFGH');
  const config = billingConfigFromEnv({ SHONCHOY_ADMIN_UIDS: 'op1, bad uid!,op2,' });
  assert.deepEqual([...config.adminUids], ['op1', 'op2']);
  assert.equal(billingConfigFromEnv({}).adminUids.size, 0, 'nobody is an operator by default');
});

test('the notice is quiet until the last week, then reminds, warns and blocks', () => {
  const base = { periodEndsAt: '2027-01-03T00:00:00Z', readOnlyAt: '2027-01-10T00:00:00Z' };
  assert.equal(billingNotice(null), null);
  assert.equal(billingNotice({ ...base, status: 'active', daysLeft: REMINDER_DAYS + 1 }), null);
  assert.deepEqual(billingNotice({ ...base, status: 'trial', daysLeft: REMINDER_DAYS }), { tone: 'info', days: REMINDER_DAYS, date: base.periodEndsAt });
  assert.deepEqual(billingNotice({ ...base, status: 'active', daysLeft: 0 }), { tone: 'info', days: 0, date: base.periodEndsAt });
  assert.deepEqual(billingNotice({ ...base, status: 'grace', daysLeft: 5 }), { tone: 'warning', days: 5, date: base.readOnlyAt });
  assert.deepEqual(billingNotice({ ...base, status: 'read-only', daysLeft: 0 }), { tone: 'blocked', days: 0, date: base.readOnlyAt });
});

// ---- HTTP ----------------------------------------------------------------

async function listen(app) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  return { base: `http://127.0.0.1:${port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

// Synthetic auth: the bearer token is "<uid>".
const requireAuth = (req, res, next) => {
  const uid = (req.headers.authorization ?? '').replace(/^Bearer /, '');
  if (!uid) return res.status(401).json({ error: 'Unauthorized' });
  req.user = { uid, email: `${uid}@example.test`, email_verified: true, name: uid };
  return next();
};
const pass = (_req, _res, next) => next();

function setup({ billingStore = createMemoryBillingStore(), guardOptions = {} } = {}) {
  let now = START;
  const clock = () => now;
  const staffStore = createMemoryStaffStore();
  const resolver = createShopResolver({ store: staffStore });
  const guard = createBillingGuard({ store: billingStore, now: clock, cacheMs: 0, ...guardOptions });
  const calls = [];
  const app = express();
  app.use(express.json());
  mountBillingRoutes({
    app,
    requireAuth,
    resolveShop: resolver.middleware,
    limiter: pass,
    store: billingStore,
    guard,
    config: billingConfigFromEnv({ SHONCHOY_ADMIN_UIDS: 'operator' }),
    findOwner: async ({ email, ownerId }) => {
      const uid = email ? email.split('@')[0] : ownerId;
      return ['karim', 'salma'].includes(uid) ? { uid, email: `${uid}@example.test` } : null;
    },
    businessNameOf: async (ownerId) => `Shop of ${ownerId}`,
    now: clock,
  });
  mountStaffRoutes({
    app,
    requireAuth,
    limiter: pass,
    store: staffStore,
    resolver,
    businessNameOf: async (ownerId) => `Shop of ${ownerId}`,
    now: clock,
  });
  const record = (name) => async (ownerId) => {
    calls.push({ name, ownerId });
    return { ok: true, replayed: false };
  };
  mountLedgerRoutes({
    app,
    requireAuth,
    log: () => {},
    resolveShop: resolver.middleware,
    writeGate: guard.requireWritable,
    store: {
      createSale: record('sale'),
      recordPayment: record('payment'),
      cancelInvoice: record('cancel'),
      adjustStock: record('stock'),
      createItem: record('item'),
      archiveItem: record('archive-item'),
      archiveCustomer: record('archive-customer'),
      dayEnd: async () => ({ invoices: [], payments: [], creditNotes: [] }),
      collections: async () => ({}),
    },
    limiters: { sale: pass, payment: pass, correction: pass, itemCreate: pass, report: pass },
  });
  return { app, calls, setNow: (d) => { now = d; }, billingStore };
}

function caller(base) {
  return async (method, path, token, body, headers = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/json', ...headers },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => ({})), headers: res.headers };
  };
}

const saleBody = (requestId) => ({
  requestId,
  customerName: 'Walk-in',
  items: [{ itemId: 'rice', quantity: 1 }],
  paid: true,
  paymentMethod: 'cash',
});

test('once the trial ends unpaid, the books are read-only for owner and cashier; reports still work', async () => {
  const env = setup();
  const srv = await listen(env.app);
  const call = caller(srv.base);
  try {
    assert.equal((await call('POST', '/api/v1/staff/invites', 'karim', { email: 'rina@example.test' })).status, 200);
    assert.equal((await call('POST', '/api/v1/staff/accept', 'rina', { ownerId: 'karim' })).status, 200);
    const asCashier = { [SHOP_HEADER]: 'karim' };

    assert.equal((await call('POST', '/api/v1/ledger/sales', 'karim', saleBody('sale-0001'))).status, 200);
    assert.equal((await call('POST', '/api/v1/ledger/sales', 'rina', saleBody('sale-0002'), asCashier)).status, 200);

    env.setNow(at(TRIAL_DAYS - 1));
    assert.equal((await call('GET', '/api/v1/billing', 'karim')).body.daysLeft, 1);

    env.setNow(at(TRIAL_DAYS));
    const blocked = await call('POST', '/api/v1/ledger/sales', 'karim', saleBody('sale-0003'));
    assert.equal(blocked.status, 402);
    assert.equal(blocked.body.code, 'shonchoy/billing-expired');
    assert.equal(blocked.body.details.readOnlyAt, at(TRIAL_DAYS).toISOString());
    assert.equal((await call('POST', '/api/v1/ledger/sales', 'rina', saleBody('sale-0004'), asCashier)).status, 402,
      'a cashier is checked against the owner subscription');
    const writes = [
      ['/api/v1/ledger/payments', { invoiceId: 'inv-1', amount: 10, method: 'cash', transactionId: 'cash-1' }],
      ['/api/v1/ledger/invoices/inv-1/cancel', { requestId: 'cancel-0001', reason: 'test' }],
      ['/api/v1/ledger/stock-adjustments', { requestId: 'adj-00001', itemId: 'rice', delta: 1, reason: 'count' }],
      ['/api/v1/ledger/items', { requestId: 'item-0001', name: 'Dal', price: 100, quantity: 1 }],
      ['/api/v1/ledger/items/rice/archive', {}],
      ['/api/v1/ledger/customers/c1/archive', {}],
    ];
    for (const [path, body] of writes) {
      assert.equal((await call('POST', path, 'karim', body)).status, 402, `${path} is read-only`);
    }

    // Seeing and downloading the books keeps working.
    assert.equal((await call('GET', '/api/v1/ledger/reports/day-end?day=2027-01-10', 'karim')).status, 200);
    assert.equal((await call('GET', '/api/v1/ledger/reports/collections', 'karim')).status, 200);
    assert.equal((await call('GET', '/api/v1/ledger/reports/day-end?day=2027-01-10', 'rina', undefined, asCashier)).status, 200);

    assert.deepEqual(env.calls.map((c) => c.name), ['sale', 'sale'], 'nothing was written after the trial');
  } finally {
    await srv.close();
  }
});

test('the owner sees prices, a reference and history; a cashier sees only the status', async () => {
  const env = setup();
  const srv = await listen(env.app);
  const call = caller(srv.base);
  try {
    const owner = await call('GET', '/api/v1/billing', 'karim');
    assert.equal(owner.status, 200);
    assert.equal(owner.headers.get('cache-control'), 'no-store');
    assert.equal(owner.body.role, 'owner');
    assert.equal(owner.body.admin, false);
    assert.equal(owner.body.status, 'trial');
    assert.equal(owner.body.writable, true);
    assert.equal(owner.body.reference, 'SH-KARIM');
    assert.deepEqual(owner.body.plans, [
      { id: 'monthly', months: 1, priceBdt: SHONCHOY_SUBSCRIPTION_MONTHLY_BDT },
      { id: 'yearly', months: 12, priceBdt: SHONCHOY_SUBSCRIPTION_YEARLY_BDT },
    ]);
    assert.deepEqual(owner.body.history, []);

    await call('POST', '/api/v1/staff/invites', 'karim', { email: 'rina@example.test' });
    await call('POST', '/api/v1/staff/accept', 'rina', { ownerId: 'karim' });
    const cashier = await call('GET', '/api/v1/billing', 'rina', undefined, { [SHOP_HEADER]: 'karim' });
    assert.equal(cashier.status, 200);
    assert.equal(cashier.body.role, 'cashier');
    assert.equal(cashier.body.status, 'trial');
    for (const field of ['reference', 'plans', 'history']) {
      assert.equal(field in cashier.body, false, `cashier does not see ${field}`);
    }
    assert.equal((await call('GET', '/api/v1/billing', 'stranger', undefined, { [SHOP_HEADER]: 'karim' })).status, 403);
    assert.equal((await call('GET', '/api/v1/billing')).status, 401);
  } finally {
    await srv.close();
  }
});

test('only the operator records payments; recording is idempotent and reopens the books at once', async () => {
  const env = setup();
  const srv = await listen(env.app);
  const call = caller(srv.base);
  try {
    // The shop starts its trial on first use.
    assert.equal((await call('GET', '/api/v1/billing', 'karim')).body.status, 'trial');
    env.setNow(at(TRIAL_DAYS + 2));
    assert.equal((await call('POST', '/api/v1/ledger/sales', 'karim', saleBody('sale-0001'))).status, 402);

    const payment = {
      ownerId: 'karim', requestId: 'pay-000001', plan: 'monthly', periods: 1, amount: 500, method: 'bkash', reference: 'TX9ABC',
    };
    assert.equal((await call('POST', '/api/v1/billing/admin/payments', 'karim', payment)).status, 403, 'owners cannot pay themselves');
    assert.equal((await call('POST', '/api/v1/billing/admin/lookup', 'karim', { email: 'salma@example.test' })).status, 403);

    assert.equal((await call('GET', '/api/v1/billing', 'operator')).body.admin, true);

    const found = await call('POST', '/api/v1/billing/admin/lookup', 'operator', { email: 'Karim@Example.test' });
    assert.equal(found.status, 200);
    assert.equal(found.body.ownerId, 'karim');
    assert.equal(found.body.businessName, 'Shop of karim');
    assert.equal(found.body.status, 'read-only');
    assert.equal(found.body.reference, 'SH-KARIM');
    assert.equal((await call('POST', '/api/v1/billing/admin/lookup', 'operator', { email: 'nobody@example.test' })).status, 404);
    assert.equal((await call('POST', '/api/v1/billing/admin/lookup', 'operator', { email: 'x', ownerId: 'y' })).status, 400);

    for (const bad of [
      { periods: 0 }, { periods: 13 }, { plan: 'pro' }, { extra: 1 }, { requestId: 'short' }, { amount: -1 },
      { amount: 0 }, { amount: 500.5 },
    ]) {
      assert.equal((await call('POST', '/api/v1/billing/admin/payments', 'operator', { ...payment, ...bad })).status, 400, JSON.stringify(bad));
    }
    // FR-05: only the exact price for the plan and length opens the books; zero,
    // partial and extra payments are refused and change nothing.
    for (const [bad, expected] of [
      [{ amount: 250 }, 500],
      [{ amount: 600 }, 500],
      [{ periods: 2, amount: 500 }, 1000],
      [{ plan: 'yearly', amount: 500 }, 5000],
    ]) {
      const refused = await call('POST', '/api/v1/billing/admin/payments', 'operator', { ...payment, ...bad });
      assert.equal(refused.status, 400, JSON.stringify(bad));
      assert.equal(refused.body.code, 'shonchoy/billing-amount-mismatch');
      assert.equal(refused.body.details.expected, expected);
    }
    assert.equal((await call('POST', '/api/v1/billing/admin/lookup', 'operator', { email: 'karim@example.test' })).body.status, 'read-only', 'refused payments change nothing');
    assert.equal((await call('POST', '/api/v1/billing/admin/payments', 'operator', { ...payment, ownerId: 'ghost' })).status, 404);

    const recorded = await call('POST', '/api/v1/billing/admin/payments', 'operator', payment);
    assert.equal(recorded.status, 200);
    assert.equal(recorded.body.replayed, false);
    assert.equal(recorded.body.status, 'active');
    assert.equal(recorded.body.plan, 'monthly');
    assert.equal(recorded.body.paidUntil, addMonths(at(TRIAL_DAYS + 2), 1).toISOString());
    assert.equal(recorded.body.event.recordedBy, 'operator@example.test');

    const again = await call('POST', '/api/v1/billing/admin/payments', 'operator', payment);
    assert.equal(again.body.replayed, true);
    assert.equal(again.body.paidUntil, recorded.body.paidUntil, 'a double press does not add a second month');
    const reused = await call('POST', '/api/v1/billing/admin/payments', 'operator', {
      ...payment, plan: 'yearly', amount: 5000,
    });
    assert.equal(reused.status, 409, 'a payment id cannot be reused for a different payment');
    assert.equal(reused.body.code, 'shonchoy/billing-request-reused');

    assert.equal((await call('POST', '/api/v1/ledger/sales', 'karim', saleBody('sale-0002'))).status, 200);

    const yearly = await call('POST', '/api/v1/billing/admin/payments', 'operator', {
      ...payment, requestId: 'pay-000002', plan: 'yearly', periods: 1, amount: 5000,
    });
    assert.equal(yearly.body.paidUntil, addMonths(new Date(recorded.body.paidUntil), 12).toISOString());

    const history = (await call('GET', '/api/v1/billing', 'karim')).body.history;
    assert.deepEqual(history.map((e) => [e.plan, e.months, e.amount]), [['yearly', 12, 5000], ['monthly', 1, 500]]);
    assert.equal(history[1].reference, 'TX9ABC');
  } finally {
    await srv.close();
  }
});

test('FR-06: if billing has never been read, money writes stop with 503; reads keep working', async () => {
  const broken = {
    ensure: async () => { throw new Error('firestore down'); },
    recordPayment: async () => { throw new Error('firestore down'); },
    history: async () => [],
  };
  const env = setup({ billingStore: broken });
  const srv = await listen(env.app);
  const call = caller(srv.base);
  try {
    reported.length = 0;
    const sale = await call('POST', '/api/v1/ledger/sales', 'karim', saleBody('sale-0001'));
    assert.equal(sale.status, 503);
    assert.equal(sale.body.code, 'shonchoy/billing-unavailable');
    assert.equal(sale.headers.get('retry-after'), '30');
    assert.equal((await call('POST', '/api/v1/ledger/payments', 'karim', {
      invoiceId: 'inv-1', amount: 10, method: 'cash', transactionId: 'cash-1',
    })).status, 503);
    assert.deepEqual(env.calls, [], 'nothing reached the ledger');
    assert.ok(reported.some((line) => String(line).includes('billing-guard')));
    assert.equal((await call('GET', '/api/v1/ledger/reports/day-end?day=2026-12-20', 'karim')).status, 200, 'reports still work');
    const view = await call('GET', '/api/v1/billing', 'karim');
    assert.equal(view.status, 503);
    assert.equal(view.body.code, 'shonchoy/unavailable');
  } finally {
    await srv.close();
  }
});

test('FR-06: a recent good read covers a short outage, a stale one does not, and recovery is automatic', async () => {
  const memory = createMemoryBillingStore();
  let down = false;
  const flaky = {
    ensure: async (...args) => { if (down) throw new Error('firestore down'); return memory.ensure(...args); },
    recordPayment: (...args) => memory.recordPayment(...args),
    history: (...args) => memory.history(...args),
  };
  const env = setup({ billingStore: flaky });
  const srv = await listen(env.app);
  const call = caller(srv.base);
  try {
    assert.equal((await call('POST', '/api/v1/ledger/sales', 'karim', saleBody('sale-0001'))).status, 200);
    down = true;
    env.setNow(new Date(START.getTime() + 9 * 60_000));
    assert.equal((await call('POST', '/api/v1/ledger/sales', 'karim', saleBody('sale-0002'))).status, 200, 'within 10 minutes of a good read');
    env.setNow(new Date(START.getTime() + 11 * 60_000));
    assert.equal((await call('POST', '/api/v1/ledger/sales', 'karim', saleBody('sale-0003'))).status, 503, 'the last good read is too old');
    down = false;
    assert.equal((await call('POST', '/api/v1/ledger/sales', 'karim', saleBody('sale-0004'))).status, 200, 'recovers on the next read');
    // A stale record still blocks an expired shop: the outage never unlocks it.
    env.setNow(at(TRIAL_DAYS + 1));
    assert.equal((await call('POST', '/api/v1/ledger/sales', 'karim', saleBody('sale-0005'))).status, 402);
    down = true;
    env.setNow(new Date(at(TRIAL_DAYS + 1).getTime() + 60_000));
    assert.equal((await call('POST', '/api/v1/ledger/sales', 'karim', saleBody('sale-0006'))).status, 402);
  } finally {
    await srv.close();
  }
});

test('FR-06: a billing read that hangs is treated as failed after the timeout', { timeout: 10_000 }, async () => {
  const hanging = {
    ensure: () => new Promise(() => {}),
    recordPayment: async () => { throw new Error('unused'); },
    history: async () => [],
  };
  const env = setup({ billingStore: hanging, guardOptions: { readTimeoutMs: 200 } });
  const srv = await listen(env.app);
  const call = caller(srv.base);
  try {
    const started = Date.now();
    const sale = await call('POST', '/api/v1/ledger/sales', 'karim', saleBody('sale-0001'));
    assert.equal(sale.status, 503);
    assert.ok(Date.now() - started < 3_000, 'does not hang the till');
    assert.deepEqual(env.calls, []);
  } finally {
    await srv.close();
  }
});

test('the browser client names the current shop and keeps server error codes', async () => {
  const seen = [];
  const client = createBillingClient({
    getIdToken: async () => 'tok',
    fetch: async (url, init) => {
      seen.push({ url, init });
      if (url.endsWith('/payments')) {
        return new Response(JSON.stringify({ error: 'no', code: 'shonchoy/admin-only' }), { status: 403 });
      }
      return new Response(JSON.stringify({ status: 'trial' }), { status: 200 });
    },
  });
  bindLedgerShop('karim');
  try {
    assert.equal((await client.get()).status, 'trial');
    assert.equal(seen[0].init.headers[SHOP_HEADER], 'karim');
    assert.equal(seen[0].init.headers.Authorization, 'Bearer tok');
    await assert.rejects(
      client.recordPayment({ ownerId: 'k', requestId: 'r', plan: 'monthly', periods: 1, amount: 1, method: 'cash', reference: '' }),
      (error) => error.code === 'shonchoy/admin-only' && error.status === 403
    );
    const offline = createBillingClient({ getIdToken: async () => 'tok', fetch: async () => { throw new TypeError('offline'); } });
    await assert.rejects(offline.get(), (error) => error.code === 'shonchoy/unavailable');
  } finally {
    bindLedgerShop(null);
  }
});
