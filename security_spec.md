# Shonchoy data and release safeguards

This is a repository behavior summary, not a hosted security attestation. The [rules](firestore.rules), service implementation, and tests are authoritative. See [pilot readiness](docs/PILOT_READINESS.md) for exact evidence.

## Shop isolation and ledger writes

- The owner’s verified Firebase account owns the profile and ledger. Ledger reads are scoped by owner; direct profile reads are owner-only and profile listing is disabled. Unknown paths are denied. Writes to the shop collections are limited by ownership, verification and allowed-field checks as defined in the rules.
- Invoice numbering and request IDs are scoped to the owner. Normal checkout uses one transaction for the invoice, related stock changes, and any immediate receipt. Repeating a request must return the same invoice rather than consume another number or decrement stock again.
- A receipt can never take an invoice past its total: the rules and the store cap each payment at the remaining due, and a receipt taken at sale time must equal the invoice total. Receipts cannot be deleted, so an invoice with any money recorded against it cannot be deleted either.
- A sale links an existing customer only by an explicit choice, a matching phone number (Bangladeshi formats normalised) or email, checked against the shop's stored customers. A matching name alone asks the owner to choose instead of merging two customers.
- Partial payments are supported. A legitimate installment can add a receipt while the invoice remains unpaid; a completed receipt is not by itself proof the invoice is settled. The app only includes verified completed receipts with a recognized payment method in collected totals. Pending, failed, or unclassified receipts are not collections.
- Verify owner separation, payment retry, duplicate-safe stock changes, and counter recovery against a disposable emulator. Use the [development guide](docs/DEVELOPMENT.md) for the pinned CI launcher. This does not prove the currently deployed rules.

## Backup and server protections

- The Express full-restore endpoint validates a Firebase ID token, requires a verified owner and limits JSON to 4 MB. The backup must belong to that owner. A valid first restore writes into an empty ledger; a replay of the same restore is a no-op. Conflicts and review-flagged payments are rejected. Do not use inventory-only import as full ledger recovery.
- The downloadable backup can contain private records. Keep exports, tokens and customer details out of logs, public issues and CI fixtures. Use synthetic records to demonstrate the workflow.
- Google is used only for sign-in. The app asks for no Google Drive, Sheets, Docs, Gmail or Calendar access, and holds no Google OAuth token.
- No shop data is sent to an outside AI model. The earlier optional advisor endpoint has been removed.
- The server sends security headers on every response. In production it adds HSTS and a Content-Security-Policy in report-only mode; set `SHONCHOY_CSP_ENFORCE=1` only after Google sign-in has been checked against the policy on staging. Restore uses per-owner Firestore fixed-window rate limits (`rateLimits/{uid}_{scope}_{bucket}`), so counts are shared across instances and cold starts. Keys are the verified Firebase uid, never the client IP. Configure a TTL on `expiresAt` in the Firebase console when the project supports it so old buckets expire.

Use the [hosted release runbook](docs/HOSTED_RELEASE.md) to verify staging identities, database targeting, enabled scopes, exact release artifacts and rollback. Report suspected exposures privately; do not publish data or reproduction material in an open issue.
