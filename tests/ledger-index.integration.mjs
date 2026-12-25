// Lookup index for sales and item creation (server/ledger/ledgerIndex.ts).
// Synthetic owners on a disposable loopback emulator only.
process.env.TZ = 'Asia/Dhaka';
import assert from 'node:assert/strict';
import test from 'node:test';
import { initializeApp as initAdmin, deleteApp as deleteAdmin } from 'firebase-admin/app';
import { getFirestore as adminFirestore } from 'firebase-admin/firestore';
import { initializeApp, deleteApp } from 'firebase/app';
import {
  getFirestore,
  connectFirestoreEmulator,
  doc,
  setDoc,
  updateDoc,
  serverTimestamp,
  terminate,
} from 'firebase/firestore';
import { createAdminLedgerStore } from '../server/ledger/adminStore.ts';
import { resetLedgerIndexCache } from '../server/ledger/ledgerIndex.ts';
import { isLedgerError } from '../server/ledger/errors.ts';
import { customerKeys } from '../domain/customerKeys.ts';

const host = process.env.FIRESTORE_EMULATOR_HOST;
assert.match(host ?? '', /^127\.0\.0\.1:\d+$/, 'A disposable loopback emulator is required.');
const projectId = 'demo-shonchoy';
const denied = (error) => error?.code === 'permission-denied';
const code = (expected) => (error) => isLedgerError(error) && error.code === expected;

const adminApps = [];
function adminStore() {
  const app = initAdmin({ projectId }, `ledger-index-${crypto.randomUUID()}`);
  adminApps.push(app);
  const db = adminFirestore(app);
  return { db, store: createAdminLedgerStore(db) };
}

test.after(async () => {
  await Promise.all(adminApps.map((app) => deleteAdmin(app).catch(() => undefined)));
});

async function seedItem(db, ownerId, fields) {
  const ref = db.collection('items').doc();
  await ref.set({
    ownerId,
    name: fields.name,
    sku: fields.sku,
    category: 'Synthetic',
    quantity: fields.quantity,
    price: fields.price,
    lowStockThreshold: 1,
    archived: false,
  });
  return ref.id;
}

/** A customer written before lookup keys existed. */
async function seedLegacyCustomer(db, ownerId, fields) {
  const ref = db.collection('customers').doc(`cust-${crypto.randomUUID()}`);
  await ref.set({
    ownerId,
    name: fields.name,
    phone: fields.phone || '',
    email: fields.email || '',
    currentAddress: '',
    addressHistory: [],
    ...(fields.archived ? { archived: true } : {}),
  });
  return ref.id;
}

test('legacy shop is backfilled once, then sales match customers through keys', async () => {
  resetLedgerIndexCache();
  const { db, store } = adminStore();
  const owner = `owner-${crypto.randomUUID()}`;
  await db.doc(`users/${owner}`).set({ invoicePrefix: 'INV-2026' });
  const itemId = await seedItem(db, owner, { name: 'Rice', sku: 'rice-5kg', quantity: 50, price: 400 });
  const rahimId = await seedLegacyCustomer(db, owner, { name: 'Rahim Uddin', phone: '+880 1711-000111' });
  const karimId = await seedLegacyCustomer(db, owner, { name: '  Karim Mia ', email: 'Karim@Example.com ' });
  await seedLegacyCustomer(db, owner, { name: 'Jamal', phone: '' });
  await seedLegacyCustomer(db, owner, { name: 'Archived Ali', phone: '01722000222', archived: true });

  // First sale backfills the index and still matches by normalised phone.
  const first = await store.createSale(owner, {
    requestId: 'idx-1',
    customerName: 'rahim uddin',
    customerPhone: '01711000111',
    items: [{ itemId, quantity: 1 }],
    paid: false,
  });
  const firstInvoice = (await db.collection('invoices').doc(first.invoiceId).get()).data();
  assert.equal(firstInvoice.customerId, rahimId);

  const marker = await db.doc(`users/${owner}/counters/ledgerIndex`).get();
  assert.equal(marker.data()?.version, 1);
  const rahim = (await db.collection('customers').doc(rahimId).get()).data();
  assert.deepEqual(
    { nameKey: rahim.nameKey, phoneKey: rahim.phoneKey, emailKey: rahim.emailKey },
    { nameKey: 'rahim uddin', phoneKey: '01711000111', emailKey: '' }
  );

  // Email match is trimmed and case-insensitive.
  const byEmail = await store.createSale(owner, {
    requestId: 'idx-2',
    customerName: 'Karim Mia',
    customerEmail: 'karim@example.com',
    items: [{ itemId, quantity: 1 }],
    paid: false,
  });
  assert.equal(
    (await db.collection('invoices').doc(byEmail.invoiceId).get()).data().customerId,
    karimId
  );

  // Conflicts and ambiguity are still caught without the full customer list.
  await assert.rejects(
    store.createSale(owner, {
      requestId: 'idx-3',
      customerName: 'Somebody Else',
      customerPhone: '8801711000111',
      items: [{ itemId, quantity: 1 }],
      paid: false,
    }),
    code('shonchoy/customer-phone-conflict')
  );
  await assert.rejects(
    store.createSale(owner, {
      requestId: 'idx-4',
      customerName: 'JAMAL',
      items: [{ itemId, quantity: 1 }],
      paid: false,
    }),
    code('shonchoy/customer-name-ambiguous')
  );

  // An archived customer's phone is free again, as before.
  const reuse = await store.createSale(owner, {
    requestId: 'idx-5',
    customerName: 'New Person',
    customerPhone: '01722000222',
    items: [{ itemId, quantity: 1 }],
    paid: false,
  });
  const created = (await db.collection('invoices').doc(reuse.invoiceId).get()).data();
  const newCustomer = (await db.collection('customers').doc(created.customerId).get()).data();
  assert.deepEqual(
    { nameKey: newCustomer.nameKey, phoneKey: newCustomer.phoneKey, emailKey: newCustomer.emailKey },
    customerKeys({ name: 'New Person', phone: '01722000222', email: '' })
  );

  // A later sale finds the customer the previous sale created.
  const again = await store.createSale(owner, {
    requestId: 'idx-6',
    customerName: 'New Person',
    customerPhone: '017-2200-0222',
    items: [{ itemId, quantity: 1 }],
    paid: false,
  });
  assert.equal(
    (await db.collection('invoices').doc(again.invoiceId).get()).data().customerId,
    created.customerId
  );

  // Legacy lower-case SKU still blocks a duplicate after backfill.
  await assert.rejects(
    store.createItem(owner, { requestId: 'sku-1', name: 'Rice again', sku: 'RICE-5KG', quantity: 1, price: 1 }),
    code('shonchoy/sku-conflict')
  );
  const made = await store.createItem(owner, {
    requestId: 'sku-2', name: 'Lentils', sku: 'dal-1kg', quantity: 3, price: 120,
  });
  assert.equal(made.replayed, false);
  await assert.rejects(
    store.createItem(owner, { requestId: 'sku-3', name: 'Lentils 2', sku: 'DAL-1KG', quantity: 1, price: 1 }),
    code('shonchoy/sku-conflict')
  );
});

test('invoice numbers skip numbers already used when the counter is behind', async () => {
  resetLedgerIndexCache();
  const { db, store } = adminStore();
  const owner = `owner-${crypto.randomUUID()}`;
  await db.doc(`users/${owner}`).set({ invoicePrefix: 'INV-2026' });
  const itemId = await seedItem(db, owner, { name: 'Soap', sku: 'SOAP', quantity: 20, price: 50 });

  const one = await store.createSale(owner, {
    requestId: 'num-1', customerName: 'Walk A', items: [{ itemId, quantity: 1 }], paid: false,
  });
  assert.equal(one.invoiceNumber, 'INV-2026-1001');

  // Simulate a counter that fell behind three invoices written elsewhere.
  for (const n of [1002, 1003, 1004]) {
    await db.collection('invoices').doc(`inv-legacy-${n}`).set({
      ownerId: owner, invoiceNumber: `INV-2026-${n}`, total: 1, paid: false, cancelled: false,
    });
  }
  const next = await store.createSale(owner, {
    requestId: 'num-2', customerName: 'Walk B', items: [{ itemId, quantity: 1 }], paid: false,
  });
  assert.equal(next.invoiceNumber, 'INV-2026-1005');
  const after = await store.createSale(owner, {
    requestId: 'num-3', customerName: 'Walk C', items: [{ itemId, quantity: 1 }], paid: false,
  });
  assert.equal(after.invoiceNumber, 'INV-2026-1006');
});

test('rules keep client-written customer keys equal to their fields', async () => {
  const uid = 'idx' + crypto.randomUUID().replace(/-/g, '');
  const app = initializeApp({ projectId, apiKey: 'demo', appId: 'demo' }, uid);
  const client = getFirestore(app);
  connectFirestoreEmulator(client, '127.0.0.1', Number(host.split(':')[1]), {
    mockUserToken: { sub: uid, email_verified: true },
  });
  const { db: admin } = adminStore();
  const base = (fields) => ({
    ownerId: uid,
    name: fields.name,
    phone: fields.phone,
    email: fields.email,
    currentAddress: '',
    addressHistory: [],
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });
  try {
    const good = { name: 'Nadia Islam', phone: '+880 1811-222333', email: 'Nadia@Shop.com' };
    await setDoc(doc(client, 'customers', `cust-good-${uid}`), { ...base(good), ...customerKeys(good) });

    // FR-09 stage 1: an older app may create a customer with no keys at all,
    // but a partial or wrong set of keys is still refused.
    await setDoc(doc(client, 'customers', `cust-nokeys-${uid}`), base(good));
    await assert.rejects(
      setDoc(doc(client, 'customers', `cust-partial-${uid}`), { ...base(good), nameKey: 'nadia islam' }),
      denied
    );
    await assert.rejects(
      setDoc(doc(client, 'customers', `cust-badphone-${uid}`), {
        ...base(good),
        ...customerKeys(good),
        phoneKey: '+8801811222333',
      }),
      denied
    );
    await assert.rejects(
      setDoc(doc(client, 'customers', `cust-badname-${uid}`), {
        ...base(good),
        ...customerKeys(good),
        nameKey: 'someone else',
      }),
      denied
    );

    // Changing a field without its key is refused; with the key it is allowed.
    await assert.rejects(
      updateDoc(doc(client, 'customers', `cust-good-${uid}`), {
        phone: '01911000000',
        updatedAt: serverTimestamp(),
      }),
      denied
    );
    const moved = { ...good, phone: '01911000000' };
    await updateDoc(doc(client, 'customers', `cust-good-${uid}`), {
      phone: moved.phone,
      ...customerKeys(moved),
      updatedAt: serverTimestamp(),
    });

    // A row written before keys existed can still be edited by an older app.
    await admin.collection('customers').doc(`cust-legacy-${uid}`).set({
      ownerId: uid,
      name: 'Old Row',
      phone: '',
      email: '',
      currentAddress: '',
      addressHistory: [],
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    await updateDoc(doc(client, 'customers', `cust-legacy-${uid}`), {
      currentAddress: 'Mirpur 10',
      updatedAt: serverTimestamp(),
    });
  } finally {
    await terminate(client).catch(() => undefined);
    await deleteApp(app).catch(() => undefined);
  }
});


test('FR-09: a customer saved without keys after the backfill is still matched, not duplicated', async () => {
  resetLedgerIndexCache();
  const { db, store } = adminStore();
  const owner = `owner-${crypto.randomUUID()}`;
  await db.doc(`users/${owner}`).set({ invoicePrefix: 'INV-2026' });
  const itemId = await seedItem(db, owner, { name: 'Tea', sku: 'TEA-1', quantity: 20, price: 50 });
  await store.createSale(owner, {
    requestId: 'compat-1', customerName: 'Walk-in', items: [{ itemId, quantity: 1 }], paid: false,
  });
  assert.equal((await db.doc(`users/${owner}/counters/ledgerIndex`).get()).data()?.version, 1);
  // An older app (or a rolled-back server) writes a customer with no keys.
  const sumiId = await seedLegacyCustomer(db, owner, { name: 'Sumi Akter', phone: '01755000777' });
  const sale = await store.createSale(owner, {
    requestId: 'compat-2', customerName: 'Sumi Akter', customerPhone: '+880 1755-000777',
    items: [{ itemId, quantity: 1 }], paid: false,
  });
  const invoice = (await db.collection('invoices').doc(sale.invoiceId).get()).data();
  assert.equal(invoice.customerId, sumiId, 'the existing customer is found by the full read');
  const sumis = await db.collection('customers').where('ownerId', '==', owner).where('phone', '==', '01755000777').get();
  assert.equal(sumis.size, 1, 'no duplicate customer');
});

test('FR-09: an item saved without a SKU key after the backfill still blocks the same SKU', async () => {
  resetLedgerIndexCache();
  const { db, store } = adminStore();
  const owner = `owner-${crypto.randomUUID()}`;
  await store.createItem(owner, { requestId: 'sku-a', name: 'Salt', sku: 'SALT-1', quantity: 1, price: 30 });
  // A rolled-back server saved this item without reserving its SKU key.
  await seedItem(db, owner, { name: 'Sugar', sku: 'SUGAR-1', quantity: 5, price: 120 });
  await seedItem(db, owner, { name: 'Flour', sku: 'flour-2kg', quantity: 5, price: 140 });
  await assert.rejects(
    store.createItem(owner, { requestId: 'sku-b', name: 'Sugar again', sku: 'sugar-1', quantity: 1, price: 1 }),
    code('shonchoy/sku-conflict')
  );
  await assert.rejects(
    store.createItem(owner, { requestId: 'sku-c', name: 'Flour again', sku: 'flour-2kg', quantity: 1, price: 1 }),
    code('shonchoy/sku-conflict')
  );
});

test('FR-09: two servers backfilling at once agree, and legacy duplicate SKUs are recorded', async () => {
  resetLedgerIndexCache();
  const first = adminStore();
  const second = adminStore();
  const owner = `owner-${crypto.randomUUID()}`;
  await first.db.doc(`users/${owner}`).set({ invoicePrefix: 'INV-2026' });
  const a = await seedItem(first.db, owner, { name: 'Oil A', sku: 'OIL-1L', quantity: 5, price: 190 });
  const b = await seedItem(first.db, owner, { name: 'Oil B', sku: 'oil-1l', quantity: 5, price: 190 });
  await seedItem(first.db, owner, { name: 'Soap', sku: 'SOAP-1', quantity: 5, price: 40 });
  for (let i = 0; i < 6; i += 1) {
    await seedLegacyCustomer(first.db, owner, { name: `Buyer ${i}`, phone: `0171100000${i}` });
  }
  // Both instances start a sale for the same un-indexed owner at the same moment.
  const results = await Promise.allSettled([
    first.store.createSale(owner, { requestId: 'race-1', customerName: 'Buyer 1', customerPhone: '01711000001', items: [{ itemId: a, quantity: 1 }], paid: false }),
    second.store.createSale(owner, { requestId: 'race-2', customerName: 'Buyer 2', customerPhone: '01711000002', items: [{ itemId: b, quantity: 1 }], paid: false }),
  ]);
  for (const r of results) assert.equal(r.status, 'fulfilled', String(r.reason));
  const marker = (await first.db.doc(`users/${owner}/counters/ledgerIndex`).get()).data();
  assert.equal(marker.version, 1);
  assert.equal(marker.duplicateSkuCount, 1);
  assert.deepEqual(marker.duplicateSkus, ['OIL-1L']);
  const customers = await first.db.collection('customers').where('ownerId', '==', owner).get();
  assert.equal(customers.size, 6, 'no customer was duplicated by the race');
  for (const c of customers.docs) assert.equal(typeof c.data().phoneKey, 'string', `${c.id} indexed`);
  const keys = await first.db.collection(`users/${owner}/skuKeys`).get();
  assert.equal(keys.size, 2, 'one key per distinct SKU');
});
