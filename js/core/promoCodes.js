/**
 * Promo-code rewards.
 *
 * A code can grant flat currencies, or time-warp amounts calculated from the
 * player's GROSS income before weekly lease deductions. The plan is pure so the
 * Settings feedback can report exactly what was credited after wallet caps.
 */

import { CURRENCIES, DISTRICT_BY_ID, DISTRICTS, formatNumber } from '../data/config.js';
import { addMoney, balanceOf } from './economy.js';
import { grossIncomeOf } from './business.js';
import { grantTimedIncomeBoost } from './rewardedAds.js';

const DIRECT_CURRENCIES = Object.freeze({
  cash: 'cash',
  gold: 'gold',
  rubies: 'rubies',
  tokens: 'tokens',
  platinum: 'platinum',
  diamonds: 'diamonds',
  sovereign: 'credits',
  credits: 'credits',
});

const numberOrZero = (value) => {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? number : 0;
};

/** The highest district the player has unlocked, or null. */
export function highestUnlockedDistrict(state) {
  return DISTRICTS.reduce((best, district) => {
    if (!state?.districts?.[district.id]?.unlocked) return best;
    return !best || district.order > best.order ? district : best;
  }, null);
}

/** Gross income per second from every business in one district. */
export function grossDistrictIncomePerSec(state, districtId, now = Date.now()) {
  return Object.values(state?.businesses ?? {}).reduce(
    (sum, business) => (
      business?.districtId === districtId ? sum + grossIncomeOf(state, business, now) : sum
    ),
    0,
  );
}

/** Gross Founder's Cash income per second, before weekly lease deductions. */
export function grossCashIncomePerSec(state, now = Date.now()) {
  return Object.values(state?.businesses ?? {}).reduce((sum, business) => {
    const currency = DISTRICT_BY_ID[business?.districtId]?.currency;
    return currency === 'cash' ? sum + grossIncomeOf(state, business, now) : sum;
  }, 0);
}

function addGrant(totals, currency, rawAmount) {
  const amount = Math.floor(numberOrZero(rawAmount));
  if (!CURRENCIES[currency] || amount <= 0) return;
  totals.set(currency, (totals.get(currency) ?? 0) + amount);
}

/**
 * Compute the requested grants without touching state.
 *
 * `cash_minutes` and `highest_district_minutes` use gross income at `now`;
 * their `min_*` floors apply even when the player currently earns nothing.
 */
export function planPromoRewards(state, rewards = {}, now = Date.now()) {
  const plan = { grants: [], boostSeconds: 0, boostMultiplier: 2 };
  if (!state || !rewards || typeof rewards !== 'object') return plan;

  const totals = new Map();
  addGrant(totals, 'gems', rewards.gems);

  if (rewards.cash_minutes !== undefined && rewards.cash_minutes !== null) {
    const minutes = numberOrZero(rewards.cash_minutes);
    const rate = grossCashIncomePerSec(state, now);
    addGrant(totals, 'cash', Math.max(rate * 60 * minutes, numberOrZero(rewards.min_cash)));
  }

  if (rewards.highest_district_minutes !== undefined && rewards.highest_district_minutes !== null) {
    const district = highestUnlockedDistrict(state);
    if (district) {
      const minutes = numberOrZero(rewards.highest_district_minutes);
      const rate = grossDistrictIncomePerSec(state, district.id, now);
      addGrant(
        totals,
        district.currency,
        Math.max(rate * 60 * minutes, numberOrZero(rewards.min_district_amount)),
      );
    }
  }

  for (const [key, currency] of Object.entries(DIRECT_CURRENCIES)) {
    addGrant(totals, currency, rewards[key]);
  }

  plan.grants = [...totals].map(([currency, amount]) => ({ currency, amount }));
  plan.boostSeconds = Math.floor(
    numberOrZero(rewards.boost_minutes) * 60 + numberOrZero(rewards.boost_seconds),
  );
  if (plan.boostSeconds > 0) plan.boostMultiplier = 2;
  return plan;
}

function durationLabel(seconds) {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const remainder = seconds % 60;
  return remainder ? `${minutes}m ${remainder}s` : `${minutes} min`;
}

/**
 * Apply a reward payload and return the exact credited grants, boost result
 * and a human summary. A wallet at its cap reports only the amount added.
 */
export function applyPromoRewards(state, rewards = {}, now = Date.now()) {
  const plan = planPromoRewards(state, rewards, now);
  const applied = [];
  if (!state) return { ...plan, grants: applied, summary: '', boosted: false };

  for (const { currency, amount } of plan.grants) {
    const before = balanceOf(state, currency);
    if (!addMoney(state, currency, amount)) continue;
    const credited = Math.max(0, balanceOf(state, currency) - before);
    if (credited > 0) applied.push({ currency, amount: credited });
  }

  let boosted = false;
  if (plan.boostSeconds > 0) {
    boosted = grantTimedIncomeBoost(
      state,
      plan.boostSeconds,
      plan.boostMultiplier,
      now,
    ).ok;
  }

  const labels = applied.map(
    ({ currency, amount }) => `+${formatNumber(amount)} ${CURRENCIES[currency].name}`,
  );
  if (boosted) {
    labels.push(`+${durationLabel(plan.boostSeconds)} ${plan.boostMultiplier}× all-district income boost`);
  }
  return {
    ...plan,
    grants: applied,
    boosted,
    summary: labels.join(' · '),
  };
}
