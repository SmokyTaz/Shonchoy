# Launch runbook: 1 January 2027

This is the plan for taking Shonchoy from the draft pull requests to a live app on 1 January 2027 (Asia/Dhaka). It is a checklist, not proof that anything was deployed. Engineering prepares; the release owner merges, sets secrets, deploys and signs off. Nothing in this file authorizes a deployment, a change to hosted Firebase, or real shop data.

It builds on the existing runbooks instead of repeating them:

- [HOSTED_RELEASE.md](HOSTED_RELEASE.md): how a candidate is prepared, rehearsed, released and rolled back.
- [GATE5_FAHAD_CHECKLIST.md](GATE5_FAHAD_CHECKLIST.md): the copy-paste staging rehearsal.
- [PRODUCTION_FIREBASE.md](PRODUCTION_FIREBASE.md) and [STAGING_FIREBASE.md](STAGING_FIREBASE.md): which Firebase project each environment uses and how the server refuses the wrong one.

## Timeline

| By (Asia/Dhaka) | Step | Who |
| --- | --- | --- |
| 18 Dec | Decide the open questions below. Review the draft PRs. | Release owner |
| 20 Dec | Merge the PRs in order (or ask for fixes). | Release owner |
| 21 Dec | Set the new environment variables in the Vercel **Preview** environment. Deploy rules to **staging**. | Release owner |
| 22 to 24 Dec | Staging rehearsal: Gate 5 steps plus the new-feature checks in section 5. | Release owner, with engineering on call |
| 26 to 28 Dec | Fix anything the rehearsal found. Rerun only the affected checks. | Engineering |
| 29 Dec | Set Production variables. Deploy rules and the app to production. Run the production smoke. Turn on CSP enforcement if sign-in passed on staging with it. | Release owner |
| 30 Dec | Final check with one synthetic owner on production, then a freeze: no merges until after launch. | Release owner |
| 1 Jan | Launch. Watch Sentry and the uptime check through the day. | Release owner |

If a date slips, keep the order. The staging rehearsal is the step that must not be skipped.

## 1. Launch decisions

Decided on 11 December 2026:

| # | Decision | Answer |
| --- | --- | --- |
| 1 | Trial length | **7 days**, as the Terms say and the code enforces (`TRIAL_DAYS` in `domain/billing.ts`). |
| 2 | Legal text | **Approved** on 11 December. Refunds, data after an account closes, limits of liability, and law and disputes were added, and the draft notice removed (`LEGAL_VERSION` `2026-12-11`). No lawyer has reviewed it; see [LEGAL.md](LEGAL.md). |
| 3 | Which repository deploys | **Fahad's repository**, `FahadIbrahim93/Shonchoy`. The fork's launch work reaches it through fork PR #11. Fahad merges. |
| 4 | Domain | **Fahad chooses.** Needed for Firebase authorized domains, the uptime check and Sentry. |
| 5 | Operators | **Fahad chooses** who records subscription payments; their Firebase uids go in `SHONCHOY_ADMIN_UIDS`. |
| 6 | Release and rollback owner | **Fahad.** |

Every step that needs an account, a secret, a hosted setting or a deploy is Fahad's. [FAHAD_HANDOVER.md](FAHAD_HANDOVER.md) lists them in order.

## 2. Merge order

The fork PRs are stacked; each builds on the one before. Merge them in this order, each only after its checks are green:

| Order | Fork PR | Branch | What it adds |
| --- | --- | --- | --- |
| 1 | #3 | `feat/observability` | Error tracking, request ids, readiness check, uptime workflow |
| 2 | #4 | `feat/security-hardening` | Rate limits, CSP reports, API region |
| 3 | #5 | `feat/legal-consent` | Terms, privacy, consent screen |
| 4 | #6 | `feat/staff-roles` | Owner and cashier logins |
| 5 | #7 | `feat/offline-sales` | Offline sales queue |
| 6 | #8 | `feat/billing` | Trial and subscription enforcement |
| 7 | #9 | `feat/receipts` | 58 mm, 80 mm, A4 and WhatsApp receipts |
| 8 | #10 | `feat/launch-runbook` | This runbook |
| 9 | #1 | `perf/indexed-ledger-lookups` | Faster sales and item creation |
| 10 | #12 | `feat/final-terms` | Final terms and privacy, launch decisions, Fahad's handover |

All of these are merged into the fork's `main`. Fork PR #11 carries the whole set, compared with the upstream `main` the fork started from, for Fahad to bring into his repository.

Merging is a separate decision from deploying. After the last merge, record the commit SHA you will rehearse; the same SHA goes to production.

## 3. Environment variables

Set these yourself in the Vercel project settings (Settings, then Environment Variables). Never paste a value into chat, a pull request, an issue or the repository. None of them may start with `VITE_`, because Vite would put it in the browser bundle.

| Name | Environment | Needed for launch | What it is |
| --- | --- | --- | --- |
| `SHONCHOY_PROD_ADMIN_CREDENTIALS_JSON` | Production | Yes (secret) | Service-account JSON for the production Firebase project. See [PRODUCTION_FIREBASE.md](PRODUCTION_FIREBASE.md). |
| `SHONCHOY_FIREBASE_TARGET` | Preview | Yes | `staging` on the staging deployment only. |
| `SHONCHOY_STAGING_PROJECT_ID` | Preview | Yes | The isolated staging Firebase project id. |
| `SHONCHOY_STAGING_DATABASE_ID` | Preview | Yes | Usually `(default)`. |
| `SHONCHOY_STAGING_CLIENT_CONFIG` | Preview | Yes | The staging web app config as JSON. |
| `SHONCHOY_STAGING_ADMIN_CREDENTIALS_JSON` | Preview | Yes (secret) | Service-account JSON for the staging project. |
| `SHONCHOY_ADMIN_UIDS` | Production and Preview | Yes | Comma-separated Firebase uids allowed to record subscription payments. Use different uids on staging and production. See [BILLING.md](BILLING.md). |
| `SENTRY_DSN` | Production and Preview | Strongly recommended (secret) | Sentry project DSN. Without it, errors only go to the Vercel function logs. See [OBSERVABILITY.md](OBSERVABILITY.md). |
| `SHONCHOY_CLIENT_ERROR_SAMPLE_RATE` | Production | No | 0 to 1; defaults to 1. |
| `SHONCHOY_CSP_ENFORCE` | Production | Only on 29 Dec, after the check in section 6 | `1` turns the Content-Security-Policy from report-only to enforced. |
| `SHONCHOY_RELEASE`, `SHONCHOY_ENVIRONMENT` | Either | No | Labels for Sentry. Vercel's own commit and environment values are used when unset. |
| `GEMINI_API_KEY`, `SHONCHOY_ENABLE_ADVISOR` | None | No | Leave unset. The business advisor sends shop data to an outside model and is not part of the launch. |

In GitHub (repository Settings, then Secrets and variables, then Actions, then Variables), set `SHONCHOY_UPTIME_BASE_URL` to the production address. The uptime workflow only runs from the default branch.

### Finding a Firebase uid for `SHONCHOY_ADMIN_UIDS`

The operator signs in to the app once with their Google account. Then, in the Firebase console for that project, open Authentication, then Users, and copy the User UID next to their email.

## 4. Firebase setup

Do each step on staging first, then repeat on production on 29 December.

1. **Rules.** This release changes `firestore.rules` (staff, legal acceptances, billing). Deploy rules and indexes from the exact SHA you rehearse:

   ```sh
   firebase deploy --only firestore:rules,firestore:indexes --project <PROJECT_ID>
   ```

   Check that the CLI summary names only the project you meant.
2. **TTL.** If not already done, add the TTL policy on collection group `rateLimits`, field `expiresAt`.
3. **Google sign-in.** Authentication, Sign-in method, Google: enabled.
4. **Authorized domains.** Add the staging preview host on staging, and the production domain on production.
5. **Rules before app.** Deploy rules before the app that needs them. The new app reads staff and billing documents through the server, so older rules do not break it, but the client-side denial of those collections only exists in the new rules.

## 5. Staging rehearsal

Run [GATE5_FAHAD_CHECKLIST.md](GATE5_FAHAD_CHECKLIST.md) sections A to D on the staging deployment of the merged SHA, with synthetic shops only. Then add these checks for the features in this release. Mark each row pass, fail or blocked; a skipped row counts as blocked.

| # | Check | Pass? |
| --- | --- | --- |
| 1 | A new owner sees the consent screen in Bangla, can switch to English, accepts once, and is not asked again after signing out and in. `/terms` and `/privacy` open without signing in. | ☐ |
| 2 | Owner A invites a second Google account as cashier from Account. The cashier signs in, accepts, and sees Owner A's shop. The cashier can sell and take a payment but cannot cancel an invoice, change stock or prices, export, or open settings. The invoice shows "Sold by" with the cashier. | ☐ |
| 3 | The owner removes the cashier. On the cashier's next action, the shop is closed to them. | ☐ |
| 4 | With the network turned off in the browser after one online visit, the app still opens. Make two Quick Sales offline. The header shows 2 waiting. Turn the network back on: both are sent once, stock goes down once each, and the counter returns to 0. | ☐ |
| 5 | Account shows the subscription panel: trial status, trial end date 7 days from the first visit, both prices, the bKash and Nagad number, and the shop reference. | ☐ |
| 6 | An operator uid from `SHONCHOY_ADMIN_UIDS` opens the operator section in Account, looks up Owner A by email, and records one monthly payment with a test transaction id. Owner A's panel shows the new paid-until date and the payment in history. Recording the same transaction id again does not add a second entry. | ☐ |
| 7 | A shop whose trial has ended (use a fresh synthetic owner and ask engineering for the emulator-tested path, or wait 7 days on a spare account) shows the view-only banner. New sales are refused with the view-only message. Reports and exports still work. | ☐ |
| 8 | From an invoice, print on 58 mm and 80 mm (to a real thermal printer if you have one, otherwise "Save as PDF"): only the receipt prints, at roll width. A4 prints the full invoice. The WhatsApp button opens WhatsApp with the receipt text, and the customer's chat when the invoice has their number. | ☐ |
| 9 | Open an address that does not exist under `/api/v1/` and confirm the response shows no stack trace or internal detail. If `SENTRY_DSN` is set, run `Promise.reject(new Error('launch test 01712345678'))` in the browser console on the app, and confirm Sentry shows the error with the phone number scrubbed. | ☐ |
| 10 | `STAGING_BASE_URL=<preview URL> npm run smoke:staging` passes. | ☐ |

Record the SHA, URL, date and the result of each row in [PILOT_READINESS.md](PILOT_READINESS.md). Screenshots must not show real data or secrets.

## 6. Production deploy (29 December)

1. Confirm the staging rehearsal passed on the same SHA.
2. Set the Production variables in section 3. Do not set `SHONCHOY_CSP_ENFORCE` yet.
3. Deploy rules and indexes to production (section 4).
4. Deploy the app to Production from that SHA. Keep the previous production deployment available for rollback.
5. Run the unauthenticated smoke against production:

   ```sh
   STAGING_BASE_URL=https://<production domain> npm run smoke:staging
   ```

   It must show `/api/health` 200, the readiness check 200, the app shell, and 401 for ledger, restore and billing without sign-in.
6. Sign in with one synthetic owner account, accept consent, make one sale, then cancel it. Do not use a real shop yet.
7. **CSP.** Open the browser console while signing in. If there are no Content-Security-Policy violations on the sign-in pop-up and the app, set `SHONCHOY_CSP_ENFORCE=1`, redeploy, and sign in once more. If sign-in breaks, remove the variable and redeploy; report-only is safe to launch with.
8. Set `SHONCHOY_UPTIME_BASE_URL` in GitHub and add an external monitor on `/api/health/ready` every 5 minutes.
9. In Sentry, add an alert for new issues to email and phone.

## 7. Launch day (1 January)

- Send each new shop the [Bangla owner guide](OWNER_GUIDE_BN.md).
- Keep the release owner reachable all day.
- Check Sentry and the uptime issues every few hours.
- Record each subscription payment the same day it arrives ([BILLING.md](BILLING.md)); a shop that paid should never hit view-only.
- If shops report sales failing, tell them to note sales on paper ([OPERATOR_GUIDE.md](OPERATOR_GUIDE.md) section 2) and follow section 8.

## 8. Rollback

Follow [HOSTED_RELEASE.md](HOSTED_RELEASE.md) section C and [OPERATOR_GUIDE.md](OPERATOR_GUIDE.md) section 6. In short:

- Promote the previous Vercel deployment. This rolls back the app only.
- The new Firestore rules stay safe for the previous app, so leave them in place unless they are the cause.
- An app rollback does not undo data. Offline sales queued on phones are sent when the app is back; each carries its own request id, so they are recorded once.
- Never restore a backup into a live shop to undo a release.

## 9. Known limits at launch

- The Terms and Privacy Policy were approved by the team, not reviewed by a lawyer.

- Thermal receipts have been checked in the browser's print preview and the end-to-end tests, not on a physical printer. Check one on staging if you can.
- When a shop is view-only, the server blocks new sales, payments and stock changes. Some edits that the app writes directly (customer contact details, shop profile, item names) are not blocked. See [BILLING.md](BILLING.md).
- Existing test shops start their 7-day trial the first time they open the app after the billing release.
- Subscription payments are recorded by an operator after a bKash or Nagad transfer. There is no in-app payment gateway yet.
