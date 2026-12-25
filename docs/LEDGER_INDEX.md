# Ledger lookup index: rollout and safety

Sales and new items used to read every customer or item a shop had inside the write. The lookup index (`server/ledger/ledgerIndex.ts`) replaces most of those reads with a few equality reads. This page answers Fahad's review (FR-09): migration, older apps, duplicates, races, rollback and cost.

## How it works

- Each customer carries `nameKey`, `phoneKey` and `emailKey`, computed from its fields (`domain/customerKeys.ts`). Firestore rules recompute any key a client sends, so a key can never disagree with its field.
- Each SKU is reserved by `users/{uid}/skuKeys/{sha256(SKU)}`.
- The first ledger write for a shop backfills its older customers and SKUs, then writes the marker `users/{uid}/counters/ledgerIndex` (`version: 1`). Until the marker exists, writes use the old full reads.

## Staged rollout (expand, then contract)

**Stage 1, this release.**
- New apps send the keys.
- Rules accept a customer with all three keys, correct, or with none (an older app still open somewhere). A partial or wrong set is refused.
- The server never trusts that every row is indexed:
  - If the indexed reads find no customer for a sale, it reads the whole customer list, as before. A customer saved without keys is still found, never duplicated.
  - If a SKU has no key, two equality reads (as typed and in upper case) look for an item with that SKU before a new item is allowed.

**Stage 2, a later release, at least a week after stage 1 is live everywhere.** Change the customer create rule from `customerKeysOk` to `hasCustomerKeys`, so keys are required. Remove the fallbacks only after measuring that keyless rows no longer appear.

## Older apps and reloads

A browser still running the app from before the index keeps working: its customer writes have no keys and are accepted, and the server's fallback finds them. On its next reload it gets the new app, which sends keys. Nothing needs the user to act.

## Rollback

If the app or server is rolled back to a version before the index:
- The old server ignores the keys and the marker, and uses full reads.
- Customers and items written meanwhile have no keys or SKU reservations.

After rolling forward again, the fallbacks above find those rows, so no customer is duplicated and no SKU is reused. The marker stays; there is no need to delete it.

## Duplicate SKUs in older shops

A shop may already have two items with one SKU (for example `OIL-1L` and `oil-1l`). The backfill keeps the first and records the rest on the marker:
- `duplicateSkuCount`: the exact number.
- `duplicateSkus`: up to 50 of them.

It also logs `ledger-index-duplicate-skus`. Sales are unaffected, because they use item ids. A new item with that SKU is refused until the owner renames one of the duplicates.

Known limit: a legacy SKU in mixed case (for example `Oil-1L`) is found by the fallback only when typed the same way or in upper case.

## Races

Two server instances may backfill the same shop at once:
- Customer keys are written with an update-time precondition and retried.
- SKU reservations use create-if-absent.
- The marker is merged.

`tests/ledger-index.integration.mjs` runs two Admin clients at once and checks that no customer is duplicated, every customer is indexed, there is one key per SKU, and the duplicate is recorded.

## Cost

Reads per sale, for a shop with C customers:

| Case | Reads |
| --- | --- |
| Customer chosen by id | 1 read (the customer document) |
| Existing customer by phone, email or name | 1 to 3 equality queries, each returning only matches |
| New customer, or no match (stage 1 fallback) | C reads, the same as before the index |

New item: 1 read for the SKU key, plus at most 2 empty equality queries when the key is missing.

The invoice number read (since the 22 December sync) reads the shop's invoice numbers on every sale, so a sale's cost still grows with the number of invoices. That trade was taken for correctness: the ledger wins over a stale counter. A cheaper safe form is future work.
