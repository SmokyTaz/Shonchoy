# Handover to Fahad: the steps that are yours

The engineering for the 1 January 2027 launch is done on the SmokyTaz fork and merged into its `main`. Everything left needs your accounts, your secrets or a deploy, so it is yours. This page lists it in order. The details for each step are in the [launch runbook](LAUNCH_RUNBOOK.md).

You gave your written OK to sell on fork PR #10 on 11 December 2026, and agreed that changes reach your repository by pull request and that you merge them.

## What is ready for you

- **Fork PR #11** (`SmokyTaz/Shonchoy`, branch `launch-2027`) holds all the launch work: error tracking and uptime, security hardening, terms and privacy with the consent screen, cashier logins, offline sales, billing with the 7-day trial, roll-printer and A4 receipts with WhatsApp sharing, faster sales on large shops, final terms, and the launch docs.
- Every part passed `npm run verify`, the full Firestore emulator suite and fork CI before it was merged.
- Not yet checked: a hosted staging run, a physical thermal printer, and a lawyer's reading of the terms.

## Your steps

| When | Step | Where to look |
| --- | --- | --- |
| Now | Bring PR #11 into your `main`. It is compared with your `main` as it was when the fork started (commit `2d57ec1`). If your `main` has moved since, merge your `main` into `launch-2027` first and let CI run, or ask engineering to do it. | Fork PR #11 |
| By 18 Dec | Choose the production domain, the operators who record payments, and confirm you own release and rollback. | Runbook section 1 |
| 21 Dec | Create or check the isolated staging Firebase project, set the Preview environment variables in Vercel, and deploy the Firestore rules and indexes to staging. Put secrets only into Vercel and Firebase, never into chat, issues or the repository. | Runbook sections 3 and 4, [STAGING_FIREBASE.md](STAGING_FIREBASE.md) |
| 22 to 24 Dec | Run the staging rehearsal with synthetic shops only and mark each row. Send every failed or blocked row to engineering with the SHA and what you saw. | Runbook section 5, [GATE5_FAHAD_CHECKLIST.md](GATE5_FAHAD_CHECKLIST.md) |
| 26 to 28 Dec | Engineering fixes what the rehearsal found. Re-run the rows that failed. | |
| 29 Dec | Set the Production variables, deploy rules and indexes to production, deploy the app from the rehearsed SHA, run the production smoke, and switch the CSP to enforced only if sign-in shows no violations. Set `SHONCHOY_UPTIME_BASE_URL` in GitHub and a Sentry alert. | Runbook section 6, [PRODUCTION_FIREBASE.md](PRODUCTION_FIREBASE.md) |
| 30 Dec | Freeze: no merges or deploys unless something is broken. | |
| 1 Jan | Launch. Send each new shop the [Bangla owner guide](OWNER_GUIDE_BN.md), record each bKash or Nagad payment the same day, and watch Sentry and uptime. | Runbook section 7, [BILLING.md](BILLING.md) |
| Any time | If a release goes wrong, promote the previous Vercel deployment. | Runbook section 8 |
| On request | When an owner asks to close their account, delete the shop's documents in Firebase within 30 days, as the Privacy Policy promises. Keep the consent and payment records. | [LEGAL.md](LEGAL.md) |

## Settings you will need

These are names only. You set the values yourself.

- Vercel Production: `SHONCHOY_PROD_ADMIN_CREDENTIALS_JSON`, `SHONCHOY_ADMIN_UIDS`, `SENTRY_DSN`, and `SHONCHOY_CSP_ENFORCE` only on 29 December after the sign-in check.
- Vercel Preview (staging): `SHONCHOY_FIREBASE_TARGET=staging`, `SHONCHOY_STAGING_PROJECT_ID`, `SHONCHOY_STAGING_DATABASE_ID`, `SHONCHOY_STAGING_CLIENT_CONFIG`, `SHONCHOY_STAGING_ADMIN_CREDENTIALS_JSON`, `SHONCHOY_ADMIN_UIDS`, `SENTRY_DSN`.
- GitHub Actions variable: `SHONCHOY_UPTIME_BASE_URL`.
- Leave `GEMINI_API_KEY` and `SHONCHOY_ENABLE_ADVISOR` unset.

## Working with engineering

Report a problem with the SHA, the page, what you did and what you saw, with no real shop data or secrets in screenshots. Fixes come as pull requests on the fork and then to your repository through the same route as PR #11.
