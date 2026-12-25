# Staff logins

Shonchoy has two roles in a shop: the **owner** (the account that created the shop) and **cashiers** the owner invites. This page describes what each can do, how invites work, and where the records live.

## What each role can do

| | Owner | Cashier |
| --- | --- | --- |
| Quick sale and new invoice | Yes | Yes |
| Record a payment | Yes | Yes |
| Day-end report on screen | Yes | Yes |
| Day-end and invoice CSV export | Yes | No |
| All-time collections, analytics | Yes | No |
| Cancel an invoice | Yes | No |
| Add, edit or archive items; change stock | Yes | No |
| Add, edit or archive customers | Yes | No (a sale can still add a new customer) |
| Business settings, backup and restore | Yes | No |
| Invite or remove staff | Yes | No |

The server enforces this split on every call; the app only hides the buttons. Cashiers read the owner's records through the Firestore rules and never write to them directly.

## Inviting a cashier

1. The owner opens **Account**, enters the cashier's email address under **Staff** and presses **Invite**. Shonchoy sends no email; the owner tells the cashier to sign in.
2. The cashier signs in to Shonchoy with a verified account for that exact address (Google sign-in or a verified email). After the terms screen they see the invite and choose **Join as cashier** or **No, use my own shop**.
3. Once they join, the app opens the owner's shop. Every sale and payment they make records who made it, and the invoice shows "Sold by <name> (cashier)".

Limits: at most 10 cashiers and open invites per shop. An email address can hold one open invite at a time. A person works in one shop at a time; to switch shops they choose **Leave this shop** in Account and accept a new invite. Someone working as a cashier cannot invite staff into a shop of their own until they leave.

## Removing a cashier

The owner presses **Remove** next to the cashier. The server marks the staff record inactive and ends the membership. The cashier's next read is refused by the Firestore rules, and their next ledger call is refused by the server on every server instance, because the server reads the staff record on each cashier request and keeps no cache (Fahad's review, FR-07). Their past sales stay in the books with their name on them.

## Offline

The app remembers on the device which shop the signed-in person works in, so a cashier can open the till without a connection. The server checks the membership again on every sale and payment once the connection is back.

## Where the records live

| Path | Written by | Readable by clients |
| --- | --- | --- |
| `users/{ownerId}/staff/{uid}` (`uid`, `name`, `email`, `role`, `active`, `addedAt`, `removedAt`) | Server | No |
| `staffMemberships/{uid}` (`ownerId`, `role`, `active`) | Server | No |
| `staffInvites/{email}` (`ownerId`, `email`, `role`, `businessName`, `invitedAt`) | Server | No |
| `createdBy`, `createdByRole`, `createdByName` on invoices, payments and audit events | Server, only for cashier and owner calls made through the API | With the record |

A backup keeps the `createdBy*` fields, and restore accepts them.

## API

| Route | Who | Purpose |
| --- | --- | --- |
| `GET /api/v1/staff/me` | Any verified account | Which shop and role, plus any open invite |
| `POST /api/v1/staff/accept` `{ ownerId }` | Invited account | Join the shop that invited this email |
| `POST /api/v1/staff/decline` | Invited account | Drop the open invite |
| `POST /api/v1/staff/leave` | Cashier | Stop working at the current shop |
| `GET /api/v1/staff` | Owner | Members and open invites |
| `POST /api/v1/staff/invites` `{ email }` | Owner | Invite a cashier |
| `POST /api/v1/staff/invites/revoke` `{ email }` | Owner | Withdraw an invite |
| `POST /api/v1/staff/members/:uid/remove` | Owner | Remove a cashier |

Ledger routes take the optional `X-Shonchoy-Shop` header. Errors use `shonchoy/not-staff` (403, not an active cashier of that shop), `shonchoy/owner-only` (403), `shonchoy/staff-limit` (409), `shonchoy/staff-invite-taken` (409) and `shonchoy/staff-invite-missing` (404).

## Tests

- `tests/staff.test.mjs`: the API end to end over HTTP with an in-memory store, the role split on every ledger route, removal refused at once across two server instances, the client and the gate.
- `tests/staff.integration.mjs` (emulator): the Firestore store, the staff limit, a cashier sale recording `createdBy*`, and the rules (an invited cashier reads nothing, an active cashier reads the shop and writes nothing, a removed cashier reads nothing).

Not yet covered: a browser test of the invite screen, which needs the Auth emulator in CI.
