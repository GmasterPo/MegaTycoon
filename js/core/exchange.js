/**
 * Cross-district currency exchange.
 *
 * The only legal direction is up the fixed tier ladder:
 *   Cash → Gold → Rubies → Tokens → Platinum → Diamonds → Sovereign Credits.
 *
 * Prices are time-warp based: the cost is the previous tier's gross 120 minutes
 * of production (with a starter floor), and the payout is the target tier's
 * gross 30 minutes. A newly unlocked district that has no production yet pays
 * its Starter Seed Floor instead, enough to open its first business and station.
 *
 * Tuning comes from `game_config.currency_exchange`; a missing row keeps the
 * built-in defaults in `data/config.js`.
 */

import {
  BUSINESS_BY_ID,
  DISTRICT_BY_ID,
  EXCHANGE_DISTRICTS,
  EXCHANGE_TIERS,
  currencyExchangeConfig,
  stationSpec,
} from '../data/config.js';
import { grossIncomeOf } from './business.js';
import { addMoney, balanceOf, spendMoney } from './economy.js';

/** Upward targets, excluding the base Cash tier. */
export const EXCHANGE_TARGETS = Object.freeze(EXCHANGE_TIERS.slice(1));
export const EXCHANGE_ENABLED = true;

/** Previous tier for an upward target (Cash for Gold). */
export function exchangeSource(target) {
  const index = EXCHANGE_TIERS.indexOf(target);
  return index > 0 ? EXCHANGE_TIERS[index - 1] : null;
}

export function exchangeTargets() {
  return [...EXCHANGE_TARGETS];
}

export function exchangeDistrict(target) {
  return EXCHANGE_DISTRICTS[target] ?? null;
}

/** The UTC day key used by the per-target daily trade ledger. */
export function utcDateKey(now = Date.now()) {
  const date = new Date(now);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

/**
 * Base cost of the district's first business and first station. This is both
 * the minimum source cost and the Starter Seed Floor for an idle target.
 */
export function starterBuildCost(districtId) {
  const firstBusiness = Object.values(BUSINESS_BY_ID)
    .find((business) => business.districtId === districtId && business.index === 0);
  const district = DISTRICT_BY_ID[districtId];
  if (!firstBusiness || !district) return 1;
  return Math.max(1, Math.round((Number(firstBusiness.unlockCost) || 0) + stationSpec(district, 0).baseCost));
}

/** The Starter Seed Floor for a newly unlocked target tier. */
export function starterSeedFloor(target) {
  const districtId = exchangeDistrict(target);
  return districtId ? starterBuildCost(districtId) : 1;
}

/** Gross production per second across an unlocked district. */
export function grossDistrictIncome(state, districtId, now = Date.now()) {
  let total = 0;
  for (const business of Object.values(state?.businesses ?? {})) {
    if (!business?.unlocked || business.districtId !== districtId) continue;
    total += grossIncomeOf(state, business, now);
  }
  return total;
}

/** Trades already used for this target on the current UTC day. */
export function tradesUsedToday(state, target, now = Date.now()) {
  const saved = state?.currencyExchangeTrades?.[target];
  if (!saved || typeof saved !== 'object') return 0;
  const today = utcDateKey(now);
  if (saved.date !== today) {
    if (state?.currencyExchangeTrades) state.currencyExchangeTrades[target] = { date: today, count: 0 };
    return 0;
  }
  const count = Number(saved.count);
  return Number.isFinite(count) && count > 0 ? Math.floor(count) : 0;
}

/**
 * Quote one upward exchange, including affordability, payout kind and the daily
 * cap. Reading a stale ledger treats it as zero; execution writes the reset.
 */
export function exchangeQuote(state, request, now = Date.now()) {
  const target = typeof request === 'string' ? request : request?.target;
  const index = EXCHANGE_TIERS.indexOf(target);
  if (index < 0) return { ok: false, reason: 'unsupported-currency' };
  if (index === 0) return { ok: false, reason: 'base-currency' };
  const targetDistrictId = exchangeDistrict(target);
  if (!targetDistrictId) return { ok: false, reason: 'unsupported-currency' };
  if (!state?.districts?.[targetDistrictId]?.unlocked) {
    return { ok: false, reason: 'district-locked', districtId: targetDistrictId };
  }
  const config = currencyExchangeConfig();
  if (!config.enabled) return { ok: false, reason: 'exchange-disabled', config };

  const source = EXCHANGE_TIERS[index - 1];
  const sourceDistrictId = exchangeDistrict(source);
  if (!sourceDistrictId) return { ok: false, reason: 'unsupported-currency' };

  const sourceRate = grossDistrictIncome(state, sourceDistrictId, now);
  const targetRate = grossDistrictIncome(state, targetDistrictId, now);
  const baseSourceCost = Math.max(
    sourceRate * 60 * config.sourceMinutes,
    starterBuildCost(sourceDistrictId),
  );
  const tradesUsed = tradesUsedToday(state, target, now);
  const atCap = tradesUsed >= config.dailyCap;
  const cost = Math.max(1, Math.ceil(baseSourceCost * Math.pow(config.costEscalation, tradesUsed)));
  const payout = targetRate > 0
    ? Math.max(1, Math.floor(targetRate * 60 * config.targetMinutes))
    : starterSeedFloor(target);
  const sourceBalance = balanceOf(state, source);
  const targetBalance = balanceOf(state, target);

  return {
    ok: true,
    target,
    source,
    targetDistrictId,
    sourceDistrictId,
    districtId: targetDistrictId,
    sourceBalance,
    targetBalance,
    sourceRate,
    targetRate,
    baseSourceCost,
    cost,
    payout,
    kind: targetRate > 0 ? 'production' : 'seed',
    targetMinutes: config.targetMinutes,
    tradesUsed,
    dailyCap: config.dailyCap,
    atCap,
    canAfford: sourceBalance >= cost,
    date: utcDateKey(now),
    config,
  };
}

/**
 * Execute a quoted exchange: debit the source, credit the target, and increment
 * the target's daily count. Nothing changes unless every step succeeds.
 */
export function executeExchange(state, request, now = Date.now()) {
  const target = typeof request === 'string' ? request : request?.target;
  const quote = exchangeQuote(state, target, now);
  if (!quote.ok) return quote;
  if (quote.atCap) return { ok: false, reason: 'daily-cap', quote };
  if (!quote.canAfford) return { ok: false, reason: 'insufficient-funds', quote };

  const paid = spendMoney(state, quote.source, quote.cost);
  if (!paid.ok) return { ok: false, reason: paid.reason ?? 'insufficient-funds', quote };
  if (!addMoney(state, quote.target, quote.payout)) {
    // This should be unreachable for a valid target wallet; restoring the
    // source keeps the exchange atomic if it ever happens.
    addMoney(state, quote.source, quote.cost);
    return { ok: false, reason: 'unknown-currency', quote };
  }

  state.currencyExchangeTrades = state.currencyExchangeTrades ?? {};
  state.currencyExchangeTrades[target] = {
    date: quote.date,
    count: Math.min(100, quote.tradesUsed + 1),
  };

  return {
    ok: true,
    quote: {
      ...quote,
      tradesUsed: quote.tradesUsed + 1,
      canAfford: balanceOf(state, quote.source) >= quote.cost,
    },
    spent: quote.cost,
    received: quote.payout,
  };
}
