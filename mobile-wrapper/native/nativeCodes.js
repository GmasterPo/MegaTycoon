/**
 * Beta codes for the offline Android build.
 *
 * The APK ships no backend, so `/api/codes` cannot exist inside it. This module
 * is that missing authority: the same code, the same grant (Admin1 sets 10
 * billion cash and 10 billion rubies) and the same "only the named wallets
 * change" rule the server applies.
 *
 * It is deliberately NOT part of the web package: it lives outside the static
 * app and prepare-web.mjs copies it into `www/js/net/` only, so the browser
 * keeps its server-only code table. Codes are stored as keyed digests, never as
 * plain text, so the asset bundle does not spell them out.
 */

import { addMoney } from '../core/economy.js';

const PEPPER = 'mct-beta-android-2026';

const GRANTS = Object.freeze([
  Object.freeze({
    // Admin1
    hash: 'b02a291c206da6ca101e6d893701c0bda7eba8b5827961b6873a9f3ad13e1f49',
    grants: Object.freeze({ cash: 10_000_000_000, rubies: 10_000_000_000 }),
  }),
]);

const encoder = new TextEncoder();

/** Keyed digest of what the player typed, matching the server's algorithm. */
async function digest(input) {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle) return '';
  try {
    const key = await subtle.importKey(
      'raw',
      encoder.encode(PEPPER),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const signature = await subtle.sign('HMAC', key, encoder.encode(input));
    return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  } catch {
    return '';
  }
}

/**
 * Redeem one code against the live save.
 *
 * A grant tops the named wallets up to their target, so balances that are
 * already at or above it are left alone instead of being lowered. Only the
 * wallets the code names are touched and `stats.earned` moves with them, which
 * keeps the client's accounting intact.
 *
 * @returns {{ok: boolean, reason?: string, applied?: Record<string, number>}}
 */
export async function redeemBetaCode(code, state) {
  const entered = String(code ?? '').trim().toLowerCase();
  if (!entered) return { ok: false, reason: 'empty-code' };
  if (!state?.wallets) return { ok: false, reason: 'no-save' };
  const hash = await digest(entered);
  const entry = hash ? GRANTS.find((item) => item.hash === hash) : null;
  if (!entry) return { ok: false, reason: 'unknown-code' };

  const applied = {};
  for (const [currency, target] of Object.entries(entry.grants)) {
    const current = Number(state.wallets?.[currency]?.balance) || 0;
    const delta = Math.floor(target) - current;
    if (delta <= 0) continue;
    if (!addMoney(state, currency, delta)) continue;
    applied[currency] = delta;
  }
  return { ok: true, applied };
}
