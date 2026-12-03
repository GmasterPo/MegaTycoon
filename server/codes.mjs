/**
 * Server-only developer codes.
 *
 * This file is never part of the static PWA package: the browser only receives
 * a typed field, never a code or its purpose. Codes are hashed with a local
 * per-installation pepper so a copied data file reveals no usable code.
 *
 * A grant sets exactly the wallet balances it names. Admin1 is the rapid testing
 * code: 10 billion cash and 10 billion rubies, nothing else.
 */

import { createHmac, timingSafeEqual } from 'node:crypto';

export const CODE_ENTRIES = Object.freeze([
  Object.freeze({
    code: 'Admin1',
    grants: Object.freeze({ cash: 10_000_000_000, rubies: 10_000_000_000 }),
  }),
]);

/** Stable keyed digest of what the player typed. */
export function hashCode(pepper, input) {
  const code = String(input ?? '').trim().toLowerCase();
  if (!code) return '';
  return createHmac('sha256', String(pepper)).update(code).digest('hex');
}

/** Hash table built once at startup; only the server holds the pepper. */
export function buildCodeIndex(pepper) {
  return CODE_ENTRIES.map((entry) => ({
    hash: hashCode(pepper, entry.code),
    grants: { ...entry.grants },
  }));
}

/** Constant-time code lookup; returns the grant entry or null. */
export function grantFor(index, pepper, input) {
  const candidate = hashCode(pepper, input);
  if (!candidate) return null;
  let match = null;
  for (const entry of index) {
    if (entry.hash.length !== candidate.length) continue;
    try {
      if (timingSafeEqual(Buffer.from(entry.hash, 'hex'), Buffer.from(candidate, 'hex'))) match = entry;
    } catch {
      /* a malformed digest simply cannot match */
    }
  }
  return match;
}
