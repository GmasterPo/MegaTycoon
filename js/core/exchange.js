/**
 * Internal currency exchange — future mechanic, not active.
 *
 * This is intentionally NOT wired to the storefront. The store sells notional
 * packages for placeholder prices; this module would let Gems be exchanged for
 * district currencies *inside the game* once it is explicitly enabled. Until
 * then every quote and execution refuses and no balance can change.
 */

import { CURRENCIES } from '../data/config.js';

export const EXCHANGE_ENABLED = false;

/** Units of each currency one Gem would buy when the mechanic is enabled. */
export const GEM_EXCHANGE_RATES = Object.freeze({
  cash: 1500,
  gold: 200,
  rubies: 25,
  tokens: 4,
  platinum: 0.5,
  diamonds: 0.05,
  credits: 0.005,
});

export const EXCHANGE_TARGETS = Object.freeze(Object.keys(GEM_EXCHANGE_RATES));

export function exchangeTargets() {
  return EXCHANGE_TARGETS.filter((id) => Boolean(CURRENCIES[id]));
}

/** Read-only preview. Refuses while the mechanic is disabled. */
export function exchangeQuote({ target, gems = 0 } = {}) {
  if (!EXCHANGE_ENABLED) return { ok: false, reason: 'exchange-disabled' };
  const rate = GEM_EXCHANGE_RATES[target];
  if (!rate) return { ok: false, reason: 'unsupported-currency' };
  const amount = Math.floor(Math.max(0, Number(gems) || 0) * rate);
  if (amount <= 0) return { ok: false, reason: 'invalid-amount' };
  return { ok: true, target, gems, amount, currency: CURRENCIES[target] };
}

/** Execute an exchange. Disabled: never touches the state. */
export function executeExchange(state, request) {
  if (!EXCHANGE_ENABLED) return { ok: false, reason: 'exchange-disabled' };
  return exchangeQuote(request);
}
