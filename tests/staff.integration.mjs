// Staff logins against a disposable loopback emulator. Synthetic owners and
// cashiers only; no hosted project.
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
  query,
  setDoc,
  terminate,
  updateDoc,
  where,
} from 'firebase/firestore';
import { initializeApp, deleteApp } from 'firebase-admin/app';
import { getFirestore } from 'firebase-admin/firestore';
import { createFirestoreStaffStore, MAX_STAFF_PER_SHOP } from '../server/staff.ts';
import { createAdminLedgerStore } from '../server/ledger/adminStore.ts';
import { withActor } from '../server/ledger/actor.ts';

const host = process.env.FIRESTORE_EMULATOR_HOST;
assert.match(host ?? '', /^127\.0\.0\.1:\d+$/, 'A disposable loopback emulator is required.');
const projectId = 'demo-shonchoy';
const denied = (error) => error?.code === 'permission-denied';
const synthId = (prefix) => prefix + crypto.randomUUID().replace(/-/g, '');

function admin() {
  const app = initializeApp({ projectId }, `staff-${crypto.randomUUID()}`);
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

test('invite, accept, list and remove keep members, memberships and invites in step', async () => {
  const { app, db } = admin();
  const store = createFirestoreStaffStore(db);
  const owner = synthId('owner');
  const otherOwner = synthId('other');
  const cashier = synthId('cash');
  const email = `${cashier}@example.test`;
  const now = new Date('2026-12-12T04:00:00Z');
  try {
    const invite = await store.invite(owner, email, 'Synthetic Store', now);
    assert.equal(invite.ownerId, owner);
    // Asking twice is harmless; another shop cannot take the same address.
    assert.deepEqual((await store.invite(owner, email, 'Synthetic Store', now)).ownerId, owner);
    await assert.rejects(store.invite(otherOwner, email, 'Other', now), { code: 'shonchoy/staff-invite-taken' });

    await assert.rejects(store.accept(cashier, email, 'Rina', otherOwner, now), { code: 'shonchoy/staff-invite-missing' });
    const member = await store.accept(cashier, email, 'Rina', owner, now);
    assert.equal(member.active, true);
    assert.deepEqual(await store.membershipOf(cashier), { ownerId: owner, role: 'cashier' });
    assert.equal(await store.inviteFor(email), null);

    const listed = await store.list(owner);
    assert.deepEqual(listed.members.map((m) => m.uid), [cashier]);
    assert.deepEqual(listed.invites, []);

    await store.remove(owner, cashier, now);
    assert.equal(await store.membershipOf(cashier), null);
    assert.equal((await store.getMember(owner, cashier)).active, false);
    assert.deepEqual((await store.list(owner)).members, []);
  } finally {
    await deleteApp(app).catch(() => undefined);
  }
});

test('a shop cannot go past the staff limit', async () => {
  const { app, db } = admin();
  const store = createFirestoreStaffStore(db);
  const owner = synthId('owner');
  const now = new Date('2026-12-12T04:00:00Z');
  try {
    for (let i = 0; i < MAX_STAFF_PER_SHOP; i += 1) {
      await store.invite(owner, `${owner}-${i}@example.test`, 'Synthetic Store', now);
    }
    await assert.rejects(store.invite(owner, `${owner}-extra@example.test`, 'Synthetic Store', now), {
      code: 'shonchoy/staff-limit',
    });
    await store.revokeInvite(owner, `${owner}-0@example.test`);
    await store.invite(owner, `${owner}-extra@example.test`, 'Synthetic Store', now);
  } finally {
    await deleteApp(app).catch(() => undefined);
  }
});

test('a cashier sale records who made it and stays in the owner shop', async () => {
  const { app, db } = admin();
  const ledger = createAdminLedgerStore(db);
  const owner = synthId('owner');
  const cashier = synthId('cash');
  try {
    await db.doc(`users/${owner}`).set({ invoicePrefix: 'INV-2026' });
    const itemRef = db.collection('items').doc();
    await itemRef.set({
      ownerId: owner, name: 'Synthetic rice', sku: 'SR-1', category: 'Synthetic',
      quantity: 5, price: 100, lowStockThreshold: 1, archived: false,
    });
    const sale = await withActor({ uid: cashier, role: 'cashier', name: 'Rina' }, () =>
      ledger.createSale(owner, {
        requestId: 'staff-sale-1',
        customerName: 'Walk-in',
        items: [{ itemId: itemRef.id, quantity: 1 }],
        paid: true,
        paymentMethod: 'cash',
      })
    );
    const invoice = (await db.doc(`invoices/${sale.invoiceId}`).get()).data();
    assert.equal(invoice.ownerId, owner);
    assert.equal(invoice.createdBy, cashier);
    assert.equal(invoice.createdByRole, 'cashier');
    assert.equal(invoice.createdByName, 'Rina');
    const payments = await db.collection('payments').where('invoiceId', '==', sale.invoiceId).get();
    assert.equal(payments.size, 1);
    assert.equal(payments.docs[0].data().createdBy, cashier);
    const audit = await db.collection('auditEvents').where('ownerId', '==', owner).get();
    assert.ok(audit.docs.some((d) => d.data().createdBy === cashier));

    // Without an actor (owner path, older callers) nothing extra is written.
    const ownerSale = await ledger.createSale(owner, {
      requestId: 'owner-sale-1',
      customerName: 'Second buyer',
      items: [{ itemId: itemRef.id, quantity: 1 }],
      paid: false,
    });
    const ownerInvoice = (await db.doc(`invoices/${ownerSale.invoiceId}`).get()).data();
    assert.equal('createdBy' in ownerInvoice, false);
  } finally {
    await deleteApp(app).catch(() => undefined);
  }
});

test('rules: an active cashier reads the shop, writes nothing, and loses access on removal', async () => {
  const { app, db } = admin();
  const store = createFirestoreStaffStore(db);
  const owner = synthId('owner');
  const cashier = synthId('cash');
  const stranger = synthId('stranger');
  const now = new Date('2026-12-12T04:00:00Z');
  await db.doc(`users/${owner}`).set({ uid: owner, businessName: 'Synthetic Store' });
  await db.doc(`invoices/inv-${owner}`).set({ ownerId: owner, invoiceNumber: 'INV-1', total: 100 });
  await db.doc(`items/item-${owner}`).set({ ownerId: owner, name: 'Synthetic rice', price: 100, quantity: 2 });
  await store.invite(owner, `${cashier}@example.test`, 'Synthetic Store', now);

  const cash = client(cashier);
  const other = client(stranger);
  try {
    const invoicesQuery = (fs) => query(collection(fs, 'invoices'), where('ownerId', '==', owner));
    // Invited is not enough.
    await assert.rejects(getDocs(invoicesQuery(cash.db)), denied);
    await store.accept(cashier, `${cashier}@example.test`, 'Rina', owner, now);

    assert.equal((await getDocs(invoicesQuery(cash.db))).size, 1);
    assert.equal((await getDoc(doc(cash.db, 'users', owner))).data().businessName, 'Synthetic Store');
    assert.equal((await getDoc(doc(cash.db, 'items', `item-${owner}`))).data().name, 'Synthetic rice');
    await assert.rejects(updateDoc(doc(cash.db, 'items', `item-${owner}`), { price: 1 }), denied);
    await assert.rejects(setDoc(doc(cash.db, 'users', owner, 'staff', cashier), { active: true }), denied);
    await assert.rejects(getDoc(doc(cash.db, 'users', owner, 'staff', cashier)), denied);
    await assert.rejects(getDoc(doc(cash.db, 'staffMemberships', cashier)), denied);
    await assert.rejects(getDocs(invoicesQuery(other.db)), denied);

    await store.remove(owner, cashier, now);
    await assert.rejects(getDocs(invoicesQuery(cash.db)), denied);
    await assert.rejects(getDoc(doc(cash.db, 'users', owner)), denied);
  } finally {
    await cash.close();
    await other.close();
    await deleteApp(app).catch(() => undefined);
  }
});
