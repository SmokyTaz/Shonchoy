import { normalizePhone } from './phone.ts';

// Lookup keys stored on every customer document so the server can find a
// customer by phone, email or name with an equality query instead of reading
// the shop's whole customer list on every sale. Each key must equal what
// services/customerMatch.ts compares, and firestore.rules recomputes them on
// every client write, so a key can never drift from the field it indexes.

export type CustomerKeys = {
  nameKey: string;
  phoneKey: string;
  emailKey: string;
};

export function customerNameKey(name: string | undefined): string {
  return String(name || '').trim().toLowerCase();
}

export function customerEmailKey(email: string | undefined): string {
  return String(email || '').trim().toLowerCase();
}

export function customerKeys(fields: {
  name: string;
  phone?: string;
  email?: string;
}): CustomerKeys {
  return {
    nameKey: customerNameKey(fields.name),
    phoneKey: normalizePhone(fields.phone),
    emailKey: customerEmailKey(fields.email),
  };
}
