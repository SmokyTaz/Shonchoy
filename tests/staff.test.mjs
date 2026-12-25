import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import {
  createMemoryStaffStore,
  createShopResolver,
  mountStaffRoutes,
  MAX_STAFF_PER_SHOP,
} from '../server/staff.ts';
import { mountLedgerRoutes } from '../server/ledger/routes.ts';
import { currentActor } from '../server/ledger/actor.ts';
import { createErrorReporter, resolveObservabilityConfig, setErrorReporter } from '../server/observability.ts';
import { createStaffClient, staffPermissions, staffSessionCacheKey } from '../services/staffApi.ts';
import { bindLedgerShop, ledgerShopHeaders } from '../services/ledgerApi.ts';

setErrorReporter(createErrorReporter({ config: resolveObservabilityConfig({}), write: () => {}, fetch: async () => new Response('') }));

async function listen(app) {
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  const { port } = server.address();
  return { base: `http://127.0.0.1:${port}`, close: () => new Promise((resolve) => server.close(resolve)) };
}

// Synthetic auth: the bearer token is "<uid>" or "<uid>:unverified".
const requireAuth = (req, res, next) => {
  const token = (req.headers.authorization ?? '').replace(/^Bearer /, '');
  if (!token) return res.status(401).json({ error: 'Unauthorized' });
  const [uid, flag] = token.split(':');
  req.user = { uid, email: `${uid}@example.test`, email_verified: flag !== 'unverified', name: uid.toUpperCase() };
  return next();
};
const pass = (_req, _res, next) => next();

function fakeLedger(calls) {
  const record = (name) => async (ownerId, body) => {
    calls.push({ name, ownerId, actor: currentActor(), body });
    return { ok: true, replayed: false };
  };
  return {
    createSale: record('sale'),
    recordPayment: record('payment'),
    cancelInvoice: record('cancel'),
    adjustStock: record('stock'),
    createItem: record('item'),
    archiveItem: record('archive-item'),
    archiveCustomer: record('archive-customer'),
    dayEnd: async (ownerId) => {
      calls.push({ name: 'day-end', ownerId, actor: currentActor() });
      return { invoices: [], payments: [], creditNotes: [] };
    },
    collections: async (ownerId) => {
      calls.push({ name: 'collections', ownerId, actor: currentActor() });
      return {};
    },
  };
}

function appWith(store, calls = [], resolverOptions = {}) {
  const app = express();
  app.use(express.json());
  const resolver = createShopResolver({ store, ...resolverOptions });
  mountStaffRoutes({
    app,
    requireAuth,
    limiter: pass,
    store,
    resolver,
    businessNameOf: async (ownerId) => `Shop of ${ownerId}`,
    now: () => new Date('2026-12-12T04:00:00Z'),
  });
  mountLedgerRoutes({
    app,
    requireAuth,
    store: fakeLedger(calls),
    log: () => {},
    resolveShop: resolver.middleware,
    limiters: { sale: pass, payment: pass, correction: pass, itemCreate: pass, report: pass },
  });
  return app;
}

function caller(base) {
  return async (method, path, token, body, headers = {}) => {
    const res = await fetch(`${base}${path}`, {
      method,
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        'content-type': 'application/json',
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { status: res.status, body: await res.json().catch(() => ({})), headers: res.headers };
  };
}

test('an owner invites a cashier, who accepts and then sells into the owner shop', async () => {
  const store = createMemoryStaffStore();
  const calls = [];
  const srv = await listen(appWith(store, calls));
  const call = caller(srv.base);
  try {
    assert.equal((await call('GET', '/api/v1/staff/me')).status, 401);
    assert.equal((await call('GET', '/api/v1/staff/me', 'rina:unverified')).status, 403);

    const fresh = await call('GET', '/api/v1/staff/me', 'rina');
    assert.equal(fresh.headers.get('cache-control'), 'no-store');
    assert.deepEqual(fresh.body.session, { ownerId: 'rina', role: 'owner' });
    assert.equal(fresh.body.pendingInvite, null);

    assert.equal((await call('POST', '/api/v1/staff/invites', 'karim', { email: 'not-an-email' })).status, 400);
    assert.equal((await call('POST', '/api/v1/staff/invites', 'karim', { email: 'KARIM@example.test' })).status, 400, 'no self-invite');
    const invited = await call('POST', '/api/v1/staff/invites', 'karim', { email: ' Rina@Example.test ' });
    assert.equal(invited.status, 200);
    assert.equal(invited.body.invite.email, 'rina@example.test');
    assert.equal(invited.body.invite.businessName, 'Shop of karim');

    const taken = await call('POST', '/api/v1/staff/invites', 'salma', { email: 'rina@example.test' });
    assert.equal(taken.status, 409);
    assert.equal(taken.body.code, 'shonchoy/staff-invite-taken');

    const pending = await call('GET', '/api/v1/staff/me', 'rina');
    assert.deepEqual(pending.body.pendingInvite, { ownerId: 'karim', businessName: 'Shop of karim', role: 'cashier' });

    // An invite names one shop; accepting another shop's id does nothing.
    assert.equal((await call('POST', '/api/v1/staff/accept', 'rina', { ownerId: 'salma' })).status, 404);
    assert.equal((await call('POST', '/api/v1/staff/accept', 'rina', { ownerId: 'rina' })).status, 400);
    const accepted = await call('POST', '/api/v1/staff/accept', 'rina', { ownerId: 'karim' });
    assert.equal(accepted.status, 200);
    assert.deepEqual(accepted.body.session, { ownerId: 'karim', role: 'cashier' });

    const me = await call('GET', '/api/v1/staff/me', 'rina');
    assert.deepEqual(me.body.session, { ownerId: 'karim', role: 'cashier' });
    assert.equal(me.body.businessName, 'Shop of karim');

    const shop = { 'x-shonchoy-shop': 'karim' };
    const sale = await call('POST', '/api/v1/ledger/sales', 'rina', {
      requestId: 'req-staff-1', customerName: 'Walk-in', items: [{ itemId: 'item1', quantity: 1 }], paid: false,
    }, shop);
    assert.equal(sale.status, 200);
    assert.equal(calls.at(-1).ownerId, 'karim');
    assert.deepEqual(calls.at(-1).actor, { uid: 'rina', role: 'cashier', name: 'RINA' });

    const pay = await call('POST', '/api/v1/ledger/payments', 'rina', {
      invoiceId: 'inv1', method: 'cash', transactionId: 'cash-1', amount: 10,
    }, shop);
    assert.equal(pay.status, 200);
    assert.equal(calls.at(-1).ownerId, 'karim');

    assert.equal((await call('GET', '/api/v1/ledger/reports/day-end?day=2026-12-12', 'rina', undefined, shop)).status, 200);

    // Owner-only ledger work is refused for a cashier, and never reaches the store.
    const before = calls.length;
    for (const [method, path, body] of [
      ['POST', '/api/v1/ledger/invoices/inv1/cancel', { requestId: 'req-cancel-1', reason: 'x' }],
      ['POST', '/api/v1/ledger/stock-adjustments', { requestId: 'req-stock-1', itemId: 'item1', quantity: 3, reason: 'count' }],
      ['POST', '/api/v1/ledger/items', { requestId: 'req-item-1', name: 'Rice', sku: 'R1', category: 'Food', quantity: 1, price: 10, lowStockThreshold: 1 }],
      ['POST', '/api/v1/ledger/items/item1/archive', { requestId: 'req-arch-1' }],
      ['POST', '/api/v1/ledger/customers/c1/archive', { requestId: 'req-arch-2' }],
      ['GET', '/api/v1/ledger/reports/collections', undefined],
    ]) {
      const res = await call(method, path, 'rina', body, shop);
      assert.equal(res.status, 403, path);
      assert.equal(res.body.code, 'shonchoy/owner-only', path);
    }
    assert.equal(calls.length, before);

    // A stranger cannot name the shop.
    const stranger = await call('POST', '/api/v1/ledger/sales', 'mallory', {
      requestId: 'req-staff-2', customerName: 'Walk-in', items: [{ itemId: 'item1', quantity: 1 }], paid: false,
    }, shop);
    assert.equal(stranger.status, 403);
    assert.equal(stranger.body.code, 'shonchoy/not-staff');
    assert.equal((await call('POST', '/api/v1/ledger/sales', 'mallory', {}, { 'x-shonchoy-shop': '../x' })).status, 400);

    // The owner sees the member and can still do owner work with no header.
    const list = await call('GET', '/api/v1/staff', 'karim');
    assert.deepEqual(list.body.members.map((m) => m.uid), ['rina']);
    const cancel = await call('POST', '/api/v1/ledger/invoices/inv1/cancel', 'karim', { requestId: 'req-cancel-2', reason: 'x' });
    assert.equal(cancel.status, 200, JSON.stringify(cancel.body));
    assert.deepEqual(calls.at(-1).actor, { uid: 'karim', role: 'owner', name: 'KARIM' });

    // A cashier cannot manage staff anywhere while they work for a shop.
    assert.equal((await call('GET', '/api/v1/staff', 'rina')).status, 403);
    assert.equal((await call('POST', '/api/v1/staff/invites', 'rina', { email: 'x@example.test' })).status, 403);

    // Removal takes effect at once on this instance.
    assert.equal((await call('POST', '/api/v1/staff/members/rina/remove', 'karim', {})).status, 200);
    const after = await call('POST', '/api/v1/ledger/sales', 'rina', {
      requestId: 'req-staff-3', customerName: 'Walk-in', items: [{ itemId: 'item1', quantity: 1 }], paid: false,
    }, shop);
    assert.equal(after.status, 403);
    assert.deepEqual((await call('GET', '/api/v1/staff/me', 'rina')).body.session, { ownerId: 'rina', role: 'owner' });
  } finally {
    await srv.close();
  }
});

test('invites can be revoked or declined, and a shop has a staff limit', async () => {
  const store = createMemoryStaffStore();
  const srv = await listen(appWith(store));
  const call = caller(srv.base);
  try {
    await call('POST', '/api/v1/staff/invites', 'karim', { email: 'a@example.test' });
    assert.deepEqual((await call('GET', '/api/v1/staff', 'karim')).body.invites.map((i) => i.email), ['a@example.test']);
    assert.equal((await call('POST', '/api/v1/staff/invites/revoke', 'karim', { email: 'a@example.test' })).status, 200);
    assert.deepEqual((await call('GET', '/api/v1/staff', 'karim')).body.invites, []);

    await call('POST', '/api/v1/staff/invites', 'karim', { email: 'rina@example.test' });
    assert.equal((await call('POST', '/api/v1/staff/decline', 'rina', {})).status, 200);
    assert.equal((await call('GET', '/api/v1/staff/me', 'rina')).body.pendingInvite, null);

    for (let i = 0; i < MAX_STAFF_PER_SHOP; i += 1) {
      assert.equal((await call('POST', '/api/v1/staff/invites', 'karim', { email: `s${i}@example.test` })).status, 200);
    }
    const full = await call('POST', '/api/v1/staff/invites', 'karim', { email: 'extra@example.test' });
    assert.equal(full.status, 409);
    assert.equal(full.body.code, 'shonchoy/staff-limit');
  } finally {
    await srv.close();
  }
});

test('a cashier can leave, and a membership check that fails answers 503', async () => {
  const store = createMemoryStaffStore();
  const srv = await listen(appWith(store));
  const call = caller(srv.base);
  try {
    await call('POST', '/api/v1/staff/invites', 'karim', { email: 'rina@example.test' });
    await call('POST', '/api/v1/staff/accept', 'rina', { ownerId: 'karim' });
    const left = await call('POST', '/api/v1/staff/leave', 'rina', {});
    assert.deepEqual(left.body.session, { ownerId: 'rina', role: 'owner' });
    assert.deepEqual((await call('GET', '/api/v1/staff', 'karim')).body.members, []);
  } finally {
    await srv.close();
  }

  const broken = { ...createMemoryStaffStore(), getMember: async () => { throw new Error('store down'); } };
  const srv2 = await listen(appWith(broken));
  try {
    const res = await caller(srv2.base)('POST', '/api/v1/ledger/sales', 'rina', {}, { 'x-shonchoy-shop': 'karim' });
    assert.equal(res.status, 503);
    assert.equal(res.body.code, 'shonchoy/unavailable');
  } finally {
    await srv2.close();
  }
});

test('the shop resolver trusts a positive check briefly and then asks again', async () => {
  let clock = 0;
  let lookups = 0;
  let active = true;
  const store = {
    ...createMemoryStaffStore(),
    getMember: async () => {
      lookups += 1;
      return { uid: 'rina', name: 'Rina', email: 'rina@example.test', role: 'cashier', active, addedAt: '' };
    },
  };
  const srv = await listen(appWith(store, [], { now: () => clock, cacheMs: 1_000 }));
  const call = caller(srv.base);
  const shop = { 'x-shonchoy-shop': 'karim' };
  try {
    assert.equal((await call('GET', '/api/v1/ledger/reports/day-end?day=2026-12-12', 'rina', undefined, shop)).status, 200);
    assert.equal((await call('GET', '/api/v1/ledger/reports/day-end?day=2026-12-12', 'rina', undefined, shop)).status, 200);
    assert.equal(lookups, 1);
    active = false;
    clock = 2_000;
    assert.equal((await call('GET', '/api/v1/ledger/reports/day-end?day=2026-12-12', 'rina', undefined, shop)).status, 403);
    assert.equal(lookups, 2);
  } finally {
    await srv.close();
  }
});

test('the staff client remembers the session per account for offline use', async () => {
  const saved = new Map();
  const storage = {
    getItem: (k) => saved.get(k) ?? null,
    setItem: (k, v) => saved.set(k, v),
    removeItem: (k) => saved.delete(k),
  };
  const sent = [];
  const replies = {
    '/api/v1/staff/me': { uid: 'rina', session: { ownerId: 'karim', role: 'cashier' }, businessName: 'Karim Store', pendingInvite: null },
    '/api/v1/staff/invites': { status: 409, body: { code: 'shonchoy/staff-limit', error: 'full' } },
  };
  const client = createStaffClient({
    getIdToken: async () => 'tok',
    storage,
    fetch: async (path, init) => {
      sent.push({ path, init });
      const reply = replies[path] ?? { ok: true };
      if (reply.status) return new Response(JSON.stringify(reply.body), { status: reply.status });
      return new Response(JSON.stringify(reply), { status: 200 });
    },
  });
  assert.equal(client.cachedSession('rina'), null);
  const me = await client.me('rina');
  assert.deepEqual(me.session, { ownerId: 'karim', role: 'cashier', businessName: 'Karim Store' });
  assert.deepEqual(client.cachedSession('rina'), { ownerId: 'karim', role: 'cashier', businessName: 'Karim Store' });
  assert.equal(client.cachedSession('someone-else'), null, 'cached per account');
  assert.equal(sent[0].init.headers.Authorization, 'Bearer tok');

  // A tampered cache that claims another person's shop as "owner" is ignored.
  saved.set(staffSessionCacheKey('rina'), JSON.stringify({ ownerId: 'karim', role: 'owner' }));
  assert.equal(client.cachedSession('rina'), null);

  await assert.rejects(client.invite('x@example.test'), { code: 'shonchoy/staff-limit', status: 409 });
  await client.remove('a/b');
  assert.equal(sent.at(-1).path, '/api/v1/staff/members/a%2Fb/remove');
  const left = await client.leave('rina');
  assert.deepEqual(left, { ownerId: 'rina', role: 'owner' });
  assert.deepEqual(client.cachedSession('rina'), { ownerId: 'rina', role: 'owner' });

  const offline = createStaffClient({ getIdToken: async () => 'tok', fetch: async () => { throw new TypeError('offline'); } });
  await assert.rejects(offline.me('rina'), { code: 'shonchoy/unavailable' });
});

test('roles map to what the app shows, and ledger calls carry the shop header', () => {
  assert.equal(staffPermissions('owner').cancelInvoices, true);
  const cashier = staffPermissions('cashier');
  assert.equal(cashier.sell, true);
  assert.equal(cashier.takePayments, true);
  for (const key of ['exportData', 'cancelInvoices', 'editInventory', 'editCustomers', 'manageStaff', 'editSettings', 'viewCollections']) {
    assert.equal(cashier[key], false, key);
  }
  bindLedgerShop('karim');
  assert.deepEqual(ledgerShopHeaders(), { 'X-Shonchoy-Shop': 'karim' });
  bindLedgerShop(null);
  assert.deepEqual(ledgerShopHeaders(), {});
});

test('the staff gate prefers the server, falls back to this device, and offers an open invite', async () => {
  const { staffGateAfterCheck } = await import('../services/staffApi.ts');
  const owner = { ownerId: 'rina', role: 'owner' };
  const cashier = { ownerId: 'karim', role: 'cashier', businessName: 'Karim Store' };
  const invite = { ownerId: 'karim', businessName: 'Karim Store', role: 'cashier' };
  assert.deepEqual(staffGateAfterCheck({ me: { uid: 'rina', session: owner, businessName: null, pendingInvite: null } }, null), { kind: 'ready', session: owner });
  assert.deepEqual(staffGateAfterCheck({ me: { uid: 'rina', session: owner, businessName: null, pendingInvite: invite } }, null), { kind: 'invite', invite });
  assert.deepEqual(staffGateAfterCheck({ me: { uid: 'rina', session: cashier, businessName: 'Karim Store', pendingInvite: null } }, owner), { kind: 'ready', session: cashier });
  assert.deepEqual(staffGateAfterCheck({ error: new Error('offline') }, cashier), { kind: 'ready', session: cashier });
  assert.deepEqual(staffGateAfterCheck({ error: new Error('offline') }, null), { kind: 'unavailable' });
});


test('FR-07: removing a cashier on one server is refused on every other server at the next call', async () => {
  const store = createMemoryStaffStore();
  // Two server instances sharing one database, each with its own resolver.
  const first = await listen(appWith(store));
  const second = await listen(appWith(store));
  const callFirst = caller(first.base);
  const callSecond = caller(second.base);
  const shop = { 'x-shonchoy-shop': 'karim' };
  const report = '/api/v1/ledger/reports/day-end?day=2026-12-12';
  try {
    assert.equal((await callFirst('POST', '/api/v1/staff/invites', 'karim', { email: 'rina@example.test' })).status, 200);
    assert.equal((await callSecond('POST', '/api/v1/staff/accept', 'rina', { ownerId: 'karim' })).status, 200);
    assert.equal((await callSecond('GET', report, 'rina', undefined, shop)).status, 200, 'the cashier works on server two');
    assert.equal((await callFirst('POST', '/api/v1/staff/members/rina/remove', 'karim', {})).status, 200);
    const refused = await callSecond('GET', report, 'rina', undefined, shop);
    assert.equal(refused.status, 403, 'server two refuses at once, with no cache window');
    assert.equal(refused.body.code, 'shonchoy/not-staff');
    assert.equal((await callSecond('POST', '/api/v1/ledger/sales', 'rina', {
      requestId: 'sale-after-removal', customerName: 'Walk-in', items: [{ itemId: 'rice', quantity: 1 }], paid: false,
    }, shop)).status, 403);
  } finally {
    await first.close();
    await second.close();
  }
});
