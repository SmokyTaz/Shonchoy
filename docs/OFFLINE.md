# Offline sales

Shops lose their connection often. Shonchoy keeps selling when that happens and
sends the sales to the books once the connection is back.

## What works offline

| | Offline | Notes |
| --- | --- | --- |
| Open the app | Yes, after one online visit | The service worker keeps the app on the device. |
| See stock, customers, invoices | Yes | Firestore's offline copy, last synced state. |
| Quick sale and detailed invoice | Yes | Saved on the device and sent later. |
| Take a payment on an existing invoice | No | Needs the server; shows the usual error. |
| Cancel, stock changes, settings, staff | No | Owner actions stay online-only. |
| Day-end and reports | Last synced data | Unsent sales are not in the totals until they are sent. |

## How a sale is saved and sent

1. The till sends the sale to `POST /api/v1/ledger/sales` as usual, with a
   `requestId` that is fixed before the first attempt.
2. If the server cannot be reached or does not confirm
   (`shonchoy/server-unavailable`: no connection, a 10 s timeout or a 5xx),
   the sale goes into the **outbox** (`services/saleOutbox.ts`) instead of
   showing an error. The dialog closes and a notice says the sale is saved on
   this device. A refusal (stock, price, access) is shown at once as before.
3. The header shows **“N sales waiting to send”**, and **Offline** while the
   browser reports no connection. Tapping it lists each waiting sale.
4. The app sends waiting sales when it starts, when the browser comes back
   online, and every 30 s while any are waiting. They go oldest first.
   - Accepted (or already recorded, since the `requestId` replays): removed.
   - No connection or a server error: the run stops and everything is kept.
   - Refused: marked **Not accepted** with the reason, and the rest carry on.
     The person can **Try again**, **Send at today’s price** (only for a price
     change; this drops the agreed total), or **Remove** the sale after a
     confirmation. Nothing is dropped automatically.

Because the server records a `requestId` once, a sale that did land before the
connection dropped is not recorded twice when it is sent again.

### The agreed total

Each queued sale carries `expectedTotal`, the total the person saw at the till
(the server charges no VAT at launch, so this is the sum of the lines). If a
price changed before the sale is sent, the server refuses it
(`shonchoy/quick-sale-total-changed`) rather than charging a different amount.

### Stock while offline

Units in waiting sales are subtracted from the stock the sale dialogs offer on
this device, so one till cannot oversell its own queue. Two devices selling the
same last unit offline can both queue it; the server accepts the first and
refuses the second (`shonchoy/quick-sale-stock-changed`), which then shows as
**Not accepted**.

### Cashiers

A queued sale keeps the shop it was rung up in and is sent with that shop's
`X-Shonchoy-Shop` header, even if the session changed since. If the cashier was
removed in the meantime, the server refuses it (`shonchoy/not-staff`) and the
sale waits for a decision on the device.

## Where things are kept on the device

| What | Where | Cleared |
| --- | --- | --- |
| App files | Cache Storage `shonchoy-shell-v1` | Replaced on each online visit after a deploy. |
| Shop data copy | IndexedDB (Firestore persistence, hosted builds only) | On sign-out (the page reloads). |
| Waiting sales | localStorage `shonchoy_outbox_v1_<uid>` | When sent, or removed by the person. On sign-out the app first tries to send them, then asks: keep them for this account on this device, or delete them from the device. |

At most 200 sales wait per account on one device; past that the till asks for a
connection instead of saving more.

## Privacy and safety of waiting sales (Fahad's review, FR-08)

**Threat model.** The risk is a phone or computer that more than one person uses, or that is lost. Waiting sales sit in the browser's localStorage, which anyone who can open that browser profile can read with developer tools. Shonchoy does not encrypt them, because the key would have to live in the same browser; the protection is the device's own lock and keeping as little as possible.

**What is kept.** For each waiting sale: the request id, the shop, the item ids and quantities, whether it was paid and how, the transaction id, the agreed total, and the customer's id. A sale to a customer not yet saved keeps the name and phone (the server needs them to find or create the customer). Email and address are never kept on the device; add them from the Customers screen later.

**Shared devices.** Each account has its own queue, so the next person signing in with a different account does not see or send someone else's sales. On sign-out with unsent sales the app tries to send them, then asks whether to keep them for this account or delete them. On a shared phone, delete them, or send them first.

**Retention.** A waiting sale is sent as soon as the connection is back. A sale older than 7 days is not sent by itself, because stock and prices may have changed: it shows as needing a look, and the owner sends it anyway or removes it. Nothing is deleted without someone choosing to.

**Duplicates and losses.** Each sale keeps its request id, so sending it again after a lost reply returns the same invoice instead of a second sale. A network or server failure (including the server not being able to check billing) keeps the sale for later; a refusal (stock, price, access, consent) shows it for the person to fix. A full queue (200 sales) refuses new offline sales rather than dropping old ones.

**Not yet tested.** Replay has been tested in unit tests and the browser tests' simulated offline mode, not on a real phone losing and regaining signal. Do that in the staging rehearsal (runbook section 5, row 4).

## Service worker

`public/sw.js`, registered from `index.tsx` in production builds only.

- Answers only same-origin `GET` navigations and `/assets/*`, the manifest
  and the icon. It never answers `/api/*`, `/__/auth/*` or other sites, so
  sign-in, Firebase and every ledger call always go to the network.
- Page loads are network first; the stored page is used only when the network
  fails. A non-HTML answer never replaces the stored page.
- On each online page load it re-reads the page and its scripts (one level, to
  find screens loaded on demand), stores any new files and deletes files the
  deployed version no longer uses.
- `vercel.json` serves `/sw.js` with `Cache-Control: no-cache`, so browsers
  check for a new worker on each visit. The CSP already allows
  `worker-src 'self'` and `manifest-src 'self'`.

Bump `SHELL_CACHE` in `public/sw.js` only if the stored format changes; a normal
deploy does not need it.

## Tests

- `tests/sale-outbox.test.mjs`: queueing rules, order, stop on network error,
  refusals, retry choices, per-account storage, size limit, damaged storage,
  held stock, and the shop header on a queued sale.
- `tests/service-worker.test.mjs`: runs `public/sw.js` in a sandbox with fake
  caches: what it handles, install, offline page and script loads, replacing
  the copy after a deploy, ignoring error pages, and cleaning old caches.
- `scripts/smoke-production.mjs`: the production server serves `/sw.js` as
  JavaScript and a valid manifest.

Not covered by automated tests yet: a real browser going offline and back
online. Check it by hand on staging: load the app, turn on airplane mode, make
a quick sale, reload, turn the connection back on and confirm the sale appears
once in Invoices.
