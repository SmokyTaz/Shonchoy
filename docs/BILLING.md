# Billing

Shonchoy is one product, paid monthly or yearly. At launch payments are taken by hand over bKash or Nagad and recorded by an operator in the app. No payment gateway is built in, and no payment details pass through Shonchoy's servers.

The rules follow the Terms ("Trial, prices and payment") and the roadmap's F2 plan-state rules. If one changes, change the other.

## Prices and dates

- **Prices:** ৳500 a month or ৳5,000 a year (`services/subscriptionBilling.ts`, also used by the Terms).
- **Trial:** 7 days free with everything, starting the first time the shop is opened after billing goes live. Shops that existed before then also start their 7 days then.
- **Paying:** a payment adds whole months (12 for yearly), starting from the latest of today, the end of the trial and the current paid date, so paying early never loses days. A month that starts on the 31st ends on the last day of a shorter month.
- **Unpaid trial:** the books become view-only as soon as the trial ends. There are no grace days after a trial (Terms).
- **Late renewal:** when a paid period ends, everything keeps working for 7 more days, with a warning, then the books become view-only.
- **View-only:** the server refuses new sales, payments, cancellations, stock changes, new items and archiving (`402 shonchoy/billing-expired`), for the owner and every cashier. Seeing the books, day-end and all-time reports, CSV exports and backups keep working, and nothing is deleted. Recording a payment makes the shop writable again within seconds. Customer contact edits and shop settings are not blocked.
- **Reminders:** from 7 days before the end of the trial or paid period, the owner and cashiers see a banner with the date. Owners also see a button to the Subscription card.
- If the billing record cannot be read (for example a database hiccup), writes go ahead and the error is reported. A billing outage must never stop a shop from trading.

The thresholds live in `domain/billing.ts` (`TRIAL_DAYS`, `GRACE_DAYS`, `REMINDER_DAYS`, `PLANS`).

## The one setting

Set this in the hosting project's environment settings (for Vercel: Project Settings → Environment Variables). It is not a secret, but it belongs to the deployment, not the code. Never send it, or any key, in chat.

| Variable | Example | What it does |
| --- | --- | --- |
| `SHONCHOY_ADMIN_UIDS` | `uidA,uidB` | Firebase user ids of the people allowed to look up shops and record payments. Comma-separated. Empty means nobody can. |

To find your own user id: Firebase console → Authentication → Users, the "User UID" column next to your email.

A future payment gateway (bKash PGW, SSLCOMMERZ) would add its own server-only secrets, set the same way by whoever owns the hosting account. They are not used by this version.

## What the owner sees

Account → **Shonchoy subscription** shows the status (trial, paid, ended), the date that matters, both prices, how to pay (the bKash/Nagad number, a shop reference such as `SH-AB12CD34`, and where to send the TrxID), and their last 24 payments. If the card cannot load, the older static "how to pay" text is shown instead.

## Recording a payment (operator)

1. The owner pays to the number on their card and sends the TrxID and shop name (ideally with their reference) to the support email or phone.
2. Check the money arrived in the bKash or Nagad account.
3. Sign in with an account listed in `SHONCHOY_ADMIN_UIDS`, open **Account → Shonchoy subscription**, and use **Operator: record a shop's payment** at the bottom.
4. Look up the shop by the owner's sign-in email. Check the reference matches.
5. Pick monthly or yearly and how many, enter the amount and the TrxID, and confirm. A double press records it once. The new paid-until date is shown.

Each payment is kept in `users/{ownerId}/billingEvents/{requestId}` with who recorded it and when. A mistaken payment cannot be edited from the app; an engineer corrects it in the database and adds a note.

## API

All routes need a signed-in, verified account.

- `GET /api/v1/billing`: the caller's shop (or the shop in `X-Shonchoy-Shop` for a cashier). Owners get status, dates, prices, reference and history; cashiers get status and dates only. `admin: true` marks an operator.
- `POST /api/v1/billing/admin/lookup`: `{email}` or `{ownerId}`. Operators only.
- `POST /api/v1/billing/admin/payments`: `{ownerId, requestId, plan: "monthly"|"yearly", periods (1-12), amount, method, reference}`. Operators only. Idempotent by `requestId`.

Firestore rules deny all browser reads and writes of `billing` and `billingEvents`; only the server changes them.
