import { AsyncLocalStorage } from 'node:async_hooks';

export type StaffRole = 'owner' | 'cashier';

/** Who is making a ledger change: the signed-in person, not the shop. */
export type Actor = { uid: string; role: StaffRole; name: string };

const storage = new AsyncLocalStorage<Actor>();

/** Run a ledger call with its actor, so every record it writes says who made it. */
export function withActor<T>(actor: Actor, fn: () => Promise<T>): Promise<T> {
  return storage.run(actor, fn);
}

export function currentActor(): Actor | undefined {
  return storage.getStore();
}

/** Fields added to invoices, payments and audit events. Empty outside a request (scripts, restore). */
export function actorFields(): Record<string, string> {
  const actor = currentActor();
  if (!actor) return {};
  return { createdBy: actor.uid, createdByRole: actor.role, createdByName: actor.name };
}
