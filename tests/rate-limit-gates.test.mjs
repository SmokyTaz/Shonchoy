import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createApp } from '../server/app.ts';
import { createMemoryConsentStore } from '../server/legal.ts';
import { createMemoryStaffStore } from '../server/staff.ts';
import { createMemoryBillingStore } from '../server/billing.ts';

test('the shop-opening gates answer even when the shared rate-limit store hangs', { timeout: 20_000 }, async (t) => {
  const hanging = { consume: () => new Promise(() => {}) };
  const app = await createApp({
    env: { NODE_ENV: 'test' },
    adminApp: {},
    database: {},
    rateLimitStore: hanging,
    consentStore: createMemoryConsentStore(),
    staffStore: createMemoryStaffStore(),
    billingStore: createMemoryBillingStore(),
    businessNameOf: async () => 'Synthetic shop',
    findOwner: async () => null,
    serveSpa: false,
    adminAuth: { verifyIdToken: async () => ({ uid: 'owner-gate', email: 'owner@shonchoy.test', email_verified: true }) },
  });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const base = `http://127.0.0.1:${server.address().port}`;
  const res = await fetch(`${base}/api/v1/legal/consent`, { headers: { authorization: 'Bearer synthetic' } });
  assert.equal(res.status, 200, 'consent status still loads after the store times out');
  assert.equal((await res.json()).accepted, false);
});
