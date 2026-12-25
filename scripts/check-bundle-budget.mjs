import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const BUDGET_BYTES = 550_000;
// The Firestore SDK ships as one module. Its offline copy of the shop's data
// (IndexedDB persistence, see services/firebase.ts) adds about 100 kB raw /
// 25 kB gzip, which is what lets the till open without a connection.
const CHUNK_BUDGETS = [{ prefix: 'firebase-firestore-', bytes: 640_000 }];

function budgetFor(name) {
  return CHUNK_BUDGETS.find((rule) => name.startsWith(rule.prefix))?.bytes ?? BUDGET_BYTES;
}

const assetsDir = resolve(import.meta.dirname, '..', 'dist', 'assets');
let files;
try {
  files = readdirSync(assetsDir).filter((name) => name.endsWith('.js'));
} catch (error) {
  console.error(`✖ bundle budget: cannot read ${assetsDir} (${error.message}). Run the Vite build first.`);
  process.exit(1);
}

const rows = files
  .map((name) => ({ name, bytes: readFileSync(join(assetsDir, name)).length }))
  .sort((a, b) => b.bytes - a.bytes);

if (rows.length === 0) {
  console.error(`✖ bundle budget: no JS chunks found in ${assetsDir}.`);
  process.exit(1);
}

for (const { name, bytes } of rows) {
  console.log(`  ${(bytes / 1000).toFixed(2)} kB  ${name}`);
}

const over = rows.filter((row) => row.bytes > budgetFor(row.name));
if (over.length > 0) {
  for (const { name, bytes } of over) {
    console.error(
      `✖ bundle budget: ${name} is ${(bytes / 1000).toFixed(2)} kB, over its ${(budgetFor(name) / 1000).toFixed(0)} kB limit.`
    );
  }
  process.exit(1);
}

const app = rows.filter((row) => budgetFor(row.name) === BUDGET_BYTES);
console.log(
  `✔ bundle budget: ${rows.length} JS chunks; app chunks ≤ 550 kB (largest ${((app[0]?.bytes ?? 0) / 1000).toFixed(2)} kB), Firestore SDK ≤ 640 kB`
);
