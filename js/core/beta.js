/**
 * Beta testers' one-tap currency top-up.
 *
 * `applyBetaCurrencyGrant` is the single shared grant: it reads the
 * `beta_redeem_rewards` amounts from `game_config`, credits each currency
 * through `addMoney` (which clamps every balance at `max_currency_cap`) and
 * reports what was actually gained. `main.js` saves and queues the cloud sync
 * after a successful tap, and the Settings button is only rendered while both
 * `beta_redeem_code_enabled` and `beta_redeem_code_reusable` are true.
 */

import { BETA_DEFAULTS, betaToolsConfig, formatNumber } from '../data/config.js';
import { addMoney, balanceOf, maxCurrencyCap } from './economy.js';

const BETA_REWARD_ORDER = Object.freeze([
  'gems',
  'cash',
  'gold',
  'rubies',
  'tokens',
  'platinum',
  'diamonds',
  'credits',
]);

/** The button (and therefore the grant) is live only when both switches are on. */
export function betaTopUpAvailable(config = betaToolsConfig()) {
  return Boolean(config?.enabled && config?.reusable);
}

/** The amounts a tap credits, one per configured reward currency. */
export function betaRewardList(config = betaToolsConfig()) {
  const rewards = config?.rewards ?? BETA_DEFAULTS.rewards;
  const cap = maxCurrencyCap();
  return BETA_REWARD_ORDER
    .filter((currency) => Number(rewards?.[currency]) > 0)
    .map((currency) => ({
      currency,
      amount: Math.min(Math.floor(Number(rewards[currency])), cap),
    }));
}

/**
 * Credit every beta reward once. A tap near the cap only adds what fits, and a
 * wallet already at the cap is skipped instead of wrapping around.
 */
export function applyBetaCurrencyGrant(state, config = betaToolsConfig()) {
  if (!betaTopUpAvailable(config)) return { ok: false, reason: 'beta-disabled', applied: {} };
  const cap = maxCurrencyCap();
  const applied = {};
  for (const reward of betaRewardList(config)) {
    const before = balanceOf(state, reward.currency);
    if (before >= cap) continue;
    if (!addMoney(state, reward.currency, reward.amount)) continue;
    const gained = balanceOf(state, reward.currency) - before;
    if (gained > 0) applied[reward.currency] = gained;
  }
  return {
    ok: Object.keys(applied).length > 0,
    reason: Object.keys(applied).length ? null : 'at-cap',
    applied,
    cap,
  };
}

/** Short compact amount, without trailing zeros (`1.00Qa` -> `1Qa`). */
function compact(value) {
  return formatNumber(value).replace(/\.0+(?=[A-Za-z]*$)/, '');
}

/** The confirmation toast text for a successful tap. */
export function betaTopUpMessage(result) {
  const applied = result?.applied ?? {};
  const gems = Number(applied.gems) || 0;
  const others = Object.entries(applied).filter(([currency]) => currency !== 'gems');
  if (!others.length) {
    return gems > 0 ? `Beta Top-Up Applied (+${compact(gems)} Gems)` : 'Beta Top-Up at the cap';
  }
  const top = others.reduce((max, entry) => (entry[1] > max[1] ? entry : max), others[0]);
  return `Beta Top-Up Applied (+${compact(gems)} Gems & +${compact(top[1])} Currencies)`;
}
