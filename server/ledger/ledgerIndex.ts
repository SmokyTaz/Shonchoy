import {
  FieldPath,
  FieldValue,
  type DocumentReference,
  type DocumentSnapshot,
  type Firestore,
  type Transaction,
} from 'firebase-admin/firestore';
import { customerKeys, customerNameKey, customerEmailKey } from '../../domain/customerKeys.ts';
import { normalizePhone } from '../../domain/phone.ts';
import { sha256Hex } from '../../domain/ledgerKeys.ts';
import type { Customer } from '../../types.ts';
import { customerFromSnap } from './recordHelpers.ts';

// Sales and item creation used to read every customer, invoice or item an
// owner had inside the write transaction, so each sale cost one read per row
// the shop had ever recorded. The lookup index replaces those scans with a few
// equality reads:
//   - customers carry nameKey, phoneKey and emailKey (domain/customerKeys.ts);
//   - users/{uid}/skuKeys/{sha256(SKU)} reserves each SKU;
//   - users/{uid}/counters/ledgerIndex records that an owner's older rows were
//     backfilled, so the indexed reads see every row.
// Until the marker exists the ledger keeps the old full reads, so a shop that
// has not been backfilled yet still gets correct results.

export const LEDGER_INDEX_VERSION = 1;
const BACKFILL_PAGE = 300;

export function ledgerIndexRef(db: Firestore, uid: string): DocumentReference {
  return db.doc(`users/${uid}/counters/ledgerIndex`);
}

export function skuKeyRef(db: Firestore, uid: string, cleanSku: string): DocumentReference {
  return db.doc(`users/${uid}/skuKeys/${sha256Hex(cleanSku.toUpperCase())}`);
}

export function isIndexed(snap: DocumentSnapshot): boolean {
  return Number(snap.data()?.version || 0) >= LEDGER_INDEX_VERSION;
}

function keysMatch(data: Record<string, unknown>): boolean {
  const want = customerKeys({
    name: String(data.name || ''),
    phone: String(data.phone || ''),
    email: typeof data.email === 'string' ? data.email : '',
  });
  return (
    data.nameKey === want.nameKey &&
    data.phoneKey === want.phoneKey &&
    data.emailKey === want.emailKey
  );
}

async function* ownerPages(
  db: Firestore,
  collectionName: 'customers' | 'items',
  uid: string
): AsyncGenerator<DocumentSnapshot[]> {
  let after: DocumentSnapshot | undefined;
  for (;;) {
    let query = db
      .collection(collectionName)
      .where('ownerId', '==', uid)
      .orderBy(FieldPath.documentId())
      .limit(BACKFILL_PAGE);
    if (after) query = query.startAfter(after);
    const page = await query.get();
    if (page.empty) return;
    yield page.docs;
    if (page.size < BACKFILL_PAGE) return;
    after = page.docs[page.size - 1];
  }
}

/** Set lookup keys on one customer, retrying if a client edits it meanwhile. */
async function backfillCustomer(db: Firestore, snap: DocumentSnapshot): Promise<void> {
  let current = snap;
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const data = current.data();
    if (!data || keysMatch(data)) return;
    const keys = customerKeys({
      name: String(data.name || ''),
      phone: String(data.phone || ''),
      email: typeof data.email === 'string' ? data.email : '',
    });
    try {
      await current.ref.update(keys, { lastUpdateTime: current.updateTime! });
      return;
    } catch (error) {
      if ((error as { code?: number }).code !== 9) throw error; // FAILED_PRECONDITION
      current = await current.ref.get();
    }
  }
  throw new Error(`Could not index customer ${snap.id}.`);
}

/**
 * Reserve the SKU of one existing item. The first item to claim a SKU keeps it.
 * Returns the SKU when another live item already holds it (a legacy duplicate).
 */
async function backfillSku(db: Firestore, uid: string, snap: DocumentSnapshot): Promise<string | null> {
  const sku = String(snap.data()?.sku || '').trim();
  if (!sku) return null;
  const ref = skuKeyRef(db, uid, sku);
  try {
    await ref.create({ itemId: snap.id });
    return null;
  } catch (error) {
    if ((error as { code?: number }).code !== 6) throw error; // ALREADY_EXISTS
    const holder = String((await ref.get()).data()?.itemId || '');
    return holder && holder !== snap.id ? sku.toUpperCase() : null;
  }
}

/** Most duplicate SKUs listed on the marker; the count is always exact. */
const DUPLICATE_LIST_LIMIT = 50;

const indexedOwners = new Set<string>();

/**
 * Make sure an owner's older customers and items are in the lookup index.
 * Runs once per owner; later calls cost one read, or none on a warm instance.
 */
export async function ensureLedgerIndex(db: Firestore, uid: string): Promise<void> {
  if (indexedOwners.has(uid)) return;
  const markerRef = ledgerIndexRef(db, uid);
  if (isIndexed(await markerRef.get())) {
    indexedOwners.add(uid);
    return;
  }
  for await (const page of ownerPages(db, 'customers', uid)) {
    await Promise.all(page.map((snap) => backfillCustomer(db, snap)));
  }
  const duplicates = new Set<string>();
  for await (const page of ownerPages(db, 'items', uid)) {
    for (const sku of await Promise.all(page.map((snap) => backfillSku(db, uid, snap)))) {
      if (sku) duplicates.add(sku);
    }
  }
  // FR-09: legacy shops may hold two items with one SKU. Sales are unaffected
  // (they use item ids), but new items with that SKU are refused, so record
  // them for the owner and engineering instead of hiding them.
  if (duplicates.size) {
    console.warn(JSON.stringify({ type: 'ledger-index-duplicate-skus', uid, count: duplicates.size }));
  }
  await markerRef.set(
    {
      version: LEDGER_INDEX_VERSION,
      updatedAt: FieldValue.serverTimestamp(),
      duplicateSkuCount: duplicates.size,
      duplicateSkus: [...duplicates].sort().slice(0, DUPLICATE_LIST_LIMIT),
    },
    { merge: true }
  );
  indexedOwners.add(uid);
}

/** Test hook: forget which owners this process has already indexed. */
export function resetLedgerIndexCache(): void {
  indexedOwners.clear();
}

/**
 * The customers that services/customerMatch.ts could pick for this sale, read
 * with equality queries. The result keeps document-id order, which is the
 * order a full owner query returns, so the matcher picks the same customer.
 */
export async function candidateCustomers(
  tx: Transaction,
  db: Firestore,
  uid: string,
  input: { customerId?: string; name: string; phone: string; email: string }
): Promise<Customer[]> {
  const found = new Map<string, DocumentSnapshot>();
  const owned = db.collection('customers').where('ownerId', '==', uid);

  if (input.customerId) {
    // An explicit choice is all the matcher looks at.
    const snap = await tx.get(db.collection('customers').doc(input.customerId));
    if (snap.exists && snap.data()?.ownerId === uid && snap.data()?.archived !== true) {
      return [customerFromSnap(snap.id, snap.data()!)];
    }
    return [];
  }
  const lookups: Array<[string, string]> = [];
  const phone = normalizePhone(input.phone);
  if (phone) lookups.push(['phoneKey', phone]);
  const email = customerEmailKey(input.email);
  if (email) lookups.push(['emailKey', email]);
  const name = customerNameKey(input.name);
  if (name) lookups.push(['nameKey', name]);
  for (const [field, value] of lookups) {
    const page = await tx.get(owned.where(field, '==', value));
    for (const snap of page.docs) found.set(snap.id, snap);
  }

  return [...found.values()]
    .filter((snap) => snap.data()?.archived !== true)
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((snap) => customerFromSnap(snap.id, snap.data()!));
}
