// Billing records against a disposable loopback emulator. Synthetic owners only;
// no hosted project and no real payments.
process.env.TZ = 'Asia/Dhaka';
import assert from 'node:assert/strict';
import test from 'node:test';
import { initializeApp as initClient, deleteApp as deleteClient } from 'firebase/app';
import {
  collection,
  connectFirestoreEmulator,
  doc,
  getDoc,
  getDocs,
  getFirestore as getClientDb,
  setDoc,
  terminate,
  updateDoc,
} from 'firebase/firestore';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createFirestoreBillingStore } from '../server/billing.ts';
import { addMonths, billingState, TRIAL_DAYS } from '../domain/billing.ts';

const host = process.env.FIRESTORE_EMULATOR_HOST;
assert.match(host ?? '', /^127\.0\.0\.1:\d+$/, 'A disposable loopback emulator is required.');
const projectId = 'demo-shonchoy';
const denied = (error) => error?.code === 'permission-denied';
const synthId = (prefix) => prefix + crypto.randomUUID().replace(/-/g, '');
const DAY = 86_400_000;

function admin() {
  const app = initializeApp({ projectId }, `billing-${crypto.randomUUID()}`);
  return { app, db: getFirestore(app) };
}

function client(uid) {
  const app = initClient({ projectId, apiKey: 'demo', appId: 'demo' }, `${uid}-${crypto.randomUUID()}`);
  const db = getClientDb(app);
  connectFirestoreEmulator(db, '127.0.0.1', Number(host.split(':')[1]), {
    mockUserToken: { sub: uid, email_verified: true, email: `${uid}@example.test` },
  });
  return {
    db,
    close: async () => {
      await terminate(db).catch(() => undefined);
      await deleteClient(app).catch(() => undefined);
    },
  };
}

test('the trial starts once, even when two servers ask at the same moment', async () => {
  const { app, db } = admin();
  const store = createFirestoreBillingStore(db);
  const owner = synthId('owner');
  const first = new Date('2026-12-20T06:00:00Z');
  try {
    const [a, b] = await Promise.all([store.ensure(owner, first), store.ensure(owner, first)]);
    assert.deepEqual(a, b);
    assert.equal(a.plan, null, 'nothing paid yet');
    assert.equal(Date.parse(a.trialEndsAt) - first.getTime(), TRIAL_DAYS * DAY);
    const later = await store.ensure(owner, new Date('2027-02-01T00:00:00Z'));
    assert.equal(later.trialEndsAt, a.trialEndsAt, 'a later visit does not restart the trial');
  } finally {
    await deleteApp(app);
  }
});

test('a payment extends the shop once, however often it is sent, and shows in history', async () => {
  const { app, db } = admin();
  const store = createFirestoreBillingStore(db);
  const owner = synthId('owner');
  const start = new Date('2026-12-20T06:00:00Z');
  const late = new Date(start.getTime() + 30 * DAY);
  try {
    await store.ensure(owner, start);
    assert.equal(billingState(await store.ensure(owner, late), late).status, 'read-only');

    const input = { requestId: 'pay-0000001', plan: 'monthly', months: 1, amount: 500, method: 'bkash', reference: 'TX1', recordedBy: 'op@example.test' };
    const results = await Promise.all([
      store.recordPayment(owner, input, late),
      store.recordPayment(owner, input, late),
    ]);
    assert.equal(results.filter((r) => r.replayed).length, 1, 'one write, one replay');
    const expected = addMonths(late, 1).toISOString();
    for (const r of results) assert.equal(r.record.paidUntil, expected);

    const next = new Date(late.getTime() + DAY);
    const second = await store.recordPayment(owner, { ...input, requestId: 'pay-0000002', plan: 'yearly', months: 12, amount: 5000 }, next);
    assert.equal(second.record.paidUntil, addMonths(new Date(expected), 12).toISOString(), 'paying early adds to the end');
    assert.equal(second.record.plan, 'yearly');

    const record = await store.ensure(owner, next);
    assert.equal(billingState(record, next).status, 'active');

    const history = await store.history(owner, 24);
    assert.deepEqual(history.map((e) => e.id), ['pay-0000002', 'pay-0000001'], 'newest first');
    assert.equal(history[1].amount, 500);
    assert.equal(history[1].method, 'bkash');
    assert.equal(history[1].recordedBy, 'op@example.test');
    assert.equal(history[1].paidUntil, expected);

    // A reused payment id with other details is refused and changes nothing.
    await assert.rejects(
      store.recordPayment(owner, { ...input, plan: 'yearly', months: 12, amount: 5000 }, next),
      (error) => error.code === 'shonchoy/billing-request-reused' && error.status === 409
    );
    assert.equal((await store.ensure(owner, next)).paidUntil, second.record.paidUntil);
  } finally {
    await deleteApp(app);
  }
});

test('a shop owner can neither read nor change billing from the browser', async () => {
  const { app, db } = admin();
  const store = createFirestoreBillingStore(db);
  const owner = synthId('owner');
  const now = new Date('2026-12-20T06:00:00Z');
  const browser = client(owner);
  try {
    await store.ensure(owner, now);
    await store.recordPayment(owner, {
      requestId: 'pay-0000001', plan: 'monthly', months: 1, amount: 500, method: 'cash', reference: '', recordedBy: 'op',
    }, now);
    const record = doc(browser.db, 'users', owner, 'billing', 'current');
    await assert.rejects(getDoc(record), denied);
    await assert.rejects(updateDoc(record, { paidUntil: new Date('2099-01-01') }), denied);
    await assert.rejects(setDoc(doc(browser.db, 'users', owner, 'billing', 'other'), { plan: 'yearly' }), denied);
    await assert.rejects(getDocs(collection(browser.db, 'users', owner, 'billingEvents')), denied);
    await assert.rejects(
      setDoc(doc(browser.db, 'users', owner, 'billingEvents', 'pay-fake'), { months: 120 }),
      denied
    );
  } finally {
    await browser.close();
    await deleteApp(app);
  }
});
