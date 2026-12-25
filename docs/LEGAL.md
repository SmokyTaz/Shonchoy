# Terms, privacy and owner consent

## What is in place

- **Public pages** `/privacy` and `/terms`, in Bangla and English. The language comes from `?lang=bn|en`, then the language the owner chose in the app, then Bangla. The text lives in `components/legal/legalContent.ts`; both languages must keep the same sections (a unit test checks this).
- **Consent screen.** After Google sign-in and before the shop opens, an owner who has not accepted the current version sees a short summary, links to both documents, an "I have read and agree" box and an Agree button. Nothing about the shop loads until they agree.
- **Server record.** Agreeing calls `POST /api/v1/legal/consent`, which writes `users/{uid}/legalConsents/{LEGAL_VERSION}` with the version, language and server time. The record is written once and never changed; repeating the request returns the first record. Clients cannot read or write these documents (Firestore rules, tested on the emulator). The request must name the current version, so a browser showing old text cannot record acceptance of new text.
- **Server enforcement (Fahad's review, FR-10).** Every ledger write (sales, payments, cancellations, stock, items, archiving) and every restore checks on the server that the signed-in person, owner or cashier, has accepted the current `LEGAL_VERSION`; otherwise it answers `403 shonchoy/consent-required` and saves nothing. An acceptance of an older version does not count. A server instance remembers an acceptance for 10 minutes; a missing one is read again on every write. If acceptances cannot be read, the write is refused with `503` rather than saved without proof of consent. Reading the books never needs this check.
- **Offline.** An acceptance is also remembered on the device, so an owner who already agreed can open the till when the network is down. Someone who has not agreed sees a retry screen.

## Status

The text is final as of 11 December 2026 (`LEGAL_VERSION` `2026-12-11`, `LEGAL_TEXT_IS_DRAFT` `false`). The team approved it; no lawyer has reviewed it. It now covers:

- **Refunds:** no refund once a month or year has started, with access to the end of the paid period; a duplicate, excess or wrong-shop payment reported within 7 days with its TrxID goes back to the same bKash or Nagad number; unused full months of a yearly payment are refunded if Shonchoy stops.
- **Data after an account closes:** shop data deleted within 30 days of the request, backup copies within a further 30 days; consent and subscription payment records kept as long as the law requires; view-only accounts are not deleted.
- **Limits of liability:** provided as it is; no liability for indirect losses as far as the law allows; total liability capped at the fees paid in the 12 months before a claim.
- **Law and disputes:** laws of Bangladesh; support first, 30 days to settle, then the courts of Dhaka.

The deletion promise is a manual step: when an owner asks to close an account, the release owner deletes the shop's documents in Firebase within 30 days and keeps the consent and payment records.

## Changing the text

1. Change both languages in `components/legal/legalContent.ts`; a unit test checks that they keep the same sections and paragraphs.
2. Change `LEGAL_VERSION` (for example `2027-02-01`). Every owner is then asked to accept the new text the next time they open the app.
3. To show the text as a draft again, set `LEGAL_TEXT_IS_DRAFT = true`; the pages and the consent screen then say it awaits approval.
4. Run `npm run verify` and the emulator suite, then merge and deploy as usual.

Change `LEGAL_VERSION` again for any later change in substance. Fixing a typo does not need a new version.

## Finding an owner's acceptance

In the Firebase console, open `users/{uid}/legalConsents`. Each document id is a version; `acceptedAt` is the server time and `locale` is the language the owner read.
