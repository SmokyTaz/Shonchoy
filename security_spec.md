# Shonchoy data and release safeguards

This is a repository behavior summary, not a hosted security attestation. The [rules](firestore.rules), service implementation, and tests are authoritative. See [pilot readiness](docs/PILOT_READINESS.md) for exact evidence.

## Shop isolation and ledger writes

- The owner’s verified Firebase account owns the profile and ledger. Ledger reads are scoped by owner; direct profile reads are owner-only and profile listing is disabled. Unknown paths are denied. Writes to the shop collections are limited by ownership, verification and allowed-field checks as defined in the rules.
- Invoice numbering and request IDs are scoped to the owner. Normal checkout uses one transaction for the invoice, related stock changes, and any immediate receipt. Repeating a request must return the same invoice rather than consume another number or decrement stock again.
- A receipt can never take an invoice past its total: the rules and the store cap each payment at the remaining due, and a receipt taken at sale time must equal the invoice total. Receipts cannot be deleted, so an invoice with any money recorded against it cannot be deleted either.
- A sale links an existing customer only by an explicit choice, a matching phone number (Bangladeshi formats normalised) or email, checked against the shop's stored customers. A matching name alone asks the owner to choose instead of merging two customers.
- Partial payments are supported. A legitimate installment can add a receipt while the invoice remains unpaid; a completed receipt is not by itself proof the invoice is settled. The app only includes verified completed receipts with a recognized payment method in collected totals. Pending, failed, or unclassified receipts are not collections.
- Verify owner separation, payment retry, duplicate-safe stock changes, and counter recovery against a disposable emulator. Use the [development guide](docs/DEVELOPMENT.md) for the pinned CI launcher. This does not prove the currently deployed rules.

## Backup and Google Workspace

- The Express full-restore endpoint validates a Firebase ID token, requires a verified owner and limits JSON to 4 MB. The backup must belong to that owner. A valid first restore writes into an empty ledger; a replay of the same restore is a no-op. Conflicts and review-flagged payments are rejected. Do not use inventory-only import as full ledger recovery.
- The downloadable backup can contain private records. Keep exports, tokens and customer details out of logs, public issues and CI fixtures. Use synthetic records to demonstrate the workflow.
- Basic Google sign-in is separate from optional Workspace consent. The optional path on current `main` still requests six scopes; narrower per-file access in [draft #15](https://github.com/FahadIbrahim93/Shonchoy/pull/15) is not merged. The OAuth token is held in memory. Do not infer real Google file ownership, consent revocation, or hosted recovery from emulator-only tests.
- The optional advisor is a separate authenticated server endpoint. It answers 503 unless `SHONCHOY_ENABLE_ADVISOR=1` is set, needs a verified account, and allows 20 questions per owner per hour. When enabled with a server key it sends user questions and ledger context to its model provider, so keep it off for the pilot until data handling has been independently reviewed.
- The server sends security headers on every response. In production it adds HSTS and a Content-Security-Policy in report-only mode; set `SHONCHOY_CSP_ENFORCE=1` only after Google sign-in has been checked against the policy on staging. Restore and the advisor use per-owner Firestore fixed-window rate limits (`rateLimits/{uid}_{scope}_{bucket}`), so counts are shared across instances and cold starts. Keys are the verified Firebase uid, never the client IP. Configure a TTL on `expiresAt` in the Firebase console when the project supports it so old buckets expire.

## Abuse limits, content policy and region

- Each per-owner limiter is backed by two counters: an in-memory counter on the instance, checked first, and the shared Firestore counter. The in-memory counter turns a flood away without a database write. When the shared store is down, routes that must keep the till working (sale, payment, correction, item create) fail open but stay limited by the in-memory counter, and the outage is reported to error tracking at most once a minute per scope. Other limited routes answer 503.
- Per-IP limits on the unauthenticated report endpoints (`/api/v1/client-errors`, `/api/v1/csp-reports`) key on the address that Vercel sets (`x-vercel-forwarded-for`, then `x-real-ip`), not on a caller-supplied `x-forwarded-for`.
- The Content-Security-Policy is identical in `server/httpGuards.ts` and `vercel.json` (a test checks this) and reports violations to `/api/v1/csp-reports`, which logs only the directive, the blocked origin and the page path. It stays report-only until the hosted release step: check the `shonchoy.csp` log lines on staging, confirm Google sign-in works, then switch the `vercel.json` header name to `Content-Security-Policy` and set `SHONCHOY_CSP_ENFORCE=1`.
- API functions run in Vercel's `bom1` (Mumbai) region to sit next to a Firestore database in `asia-south1`. If the production database is created elsewhere, change `regions` in `vercel.json` to match.
- Dependabot opens grouped weekly update pull requests for npm packages and GitHub Actions (`.github/dependabot.yml`); each still has to pass the full CI before it is merged.

## Terms acceptance

- Owners must accept the current terms and privacy policy before the shop opens. The server records each acceptance once in `users/{uid}/legalConsents/{version}` with server time; clients can neither read nor write these records. See [legal](docs/LEGAL.md).

## Staff logins

- An owner can add up to 10 cashiers (members plus open invites). A cashier signs in with their own verified account and joins only by accepting an invite sent to that exact email address; the server keeps members in `users/{ownerId}/staff/{uid}`, memberships in `staffMemberships/{uid}` and invites in `staffInvites/{email}`, and clients can neither read nor write any of them.
- Ledger calls name the shop in the `X-Shonchoy-Shop` header. The server accepts another owner's shop only when the caller has an active staff record there (cached for at most 30 seconds per instance; a removal on the same instance takes effect at once). Cashiers may record sales and payments and read the day-end report; cancelling, stock changes, item and customer changes, all-time collections and restore stay with the owner. Every sale, payment and audit event a cashier makes records `createdBy`, `createdByRole` and `createdByName`.
- Firestore rules let an active cashier read the owner's profile, items, customers, invoices, payments and credit notes, and nothing else. Removing a cashier turns this off on the next read. See [staff](docs/STAFF.md).

Use the [hosted release runbook](docs/HOSTED_RELEASE.md) to verify staging identities, database targeting, enabled scopes, exact release artifacts and rollback. Report suspected exposures privately; do not publish data or reproduction material in an open issue.

## Offline sales

- The service worker (`public/sw.js`) never answers `/api/*`, `/__/auth/*` or other origins, so authentication and every ledger write go to the network. It stores only the app's own files.
- Sales made offline are kept in localStorage per account (`shonchoy_outbox_v1_<uid>`) and sent through the normal authenticated `POST /api/v1/ledger/sales`, so every server check (staff membership, stock, price via `expectedTotal`, rate limits) applies when they arrive. The `requestId` makes a resend idempotent.
- Stored entries are validated on read; a damaged or altered entry is ignored, not sent. The queue is capped at 200 per account.
- Firestore's IndexedDB copy is enabled only in hosted builds and cleared on sign-out. Unsent sales stay on the device after sign-out (so they are not lost) and the person is warned first; they are readable by anyone with access to that browser profile, the same as the open app.

## Billing

- Trial and paid dates live in `users/{ownerId}/billing/current`, and recorded payments in `users/{ownerId}/billingEvents/{requestId}`. Firestore rules deny all browser access to both; only the server writes them.
- Only accounts listed in `SHONCHOY_ADMIN_UIDS` can look up a shop or record a payment. A shop owner cannot extend their own subscription. Payment recording is idempotent by `requestId` and runs in a transaction.
- Once an unpaid trial ends, or a paid period and 7 grace days end, the server refuses every ledger write (`402`) for the owner and every cashier. Reports, exports and backups stay open, so no shop loses access to its books. If billing cannot be read, writes are allowed and the error is reported. See [billing](docs/BILLING.md).
