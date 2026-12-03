/**
 * Idle income: per-second production and duplicate-safe accrual.
 *
 * The core rule: income is never "added by a timer". It is derived from a
 * timestamp cursor (`lastAccruedAt`) and a rate, so calling `accrueIncome`
 * twice for the same instant pays nothing the second time and reloading a save
 * cannot mint money.
 */

import { DEFAULT_CONFIG } from '../config.js';
import { businessProductivity } from '../business/stations.js';

/** Create the idle tracking state. */
export function createIdleState({ lastAccruedAt = Date.now(), totalEarned = 0 } = {}) {
  return {
    lastAccruedAt,
    totalEarned: Math.max(0, Number(totalEarned) || 0),
    lastRate: 0,
  };
}

/**
 * Income per second for a set of buildings.
 *
 * Each building is expected to carry its own `stations` and matching `types`
 * array, plus an optional `ratePerProductivity` (money per productivity unit).
 * Leased buildings still produce — they simply also owe rent.
 *
 * @returns {{total: number, perBuilding: Array<object>}}
 */
export function computeIncomePerSecond(buildings = [], options = {}) {
  const config = options.config ?? DEFAULT_CONFIG;
  const workerBonus = Number(options.workerBonus ?? 0) || 0;
  const multipliers = options.multipliers ?? [];
  const perBuilding = [];
  let total = 0;

  for (const building of buildings) {
    if (building.active === false) continue;
    const productivity = businessProductivity(building.stations ?? [], building.types ?? [], { workerBonus, multipliers, config });
    const rate = Number(building.ratePerProductivity ?? 1) || 0;
    const incomePerSecond = productivity.total * rate;
    total += incomePerSecond;
    perBuilding.push({
      id: building.id,
      name: building.name ?? building.id,
      owned: Boolean(building.owned),
      productivity: productivity.total,
      incomePerSecond,
      byStation: productivity.byStation,
    });
  }

  return { total, perBuilding };
}

/** Number of currency units produced by a rate over a duration. */
export function incomeForDuration(perSecond, elapsedMs) {
  const rate = Number(perSecond) || 0;
  const ms = Math.max(0, Number(elapsedMs) || 0);
  return (rate * ms) / 1000;
}

/**
 * Advance income to `now`.
 *
 * @returns {{ok: boolean, wallet: object, state: object, earned: number, elapsedMs: number, capped: boolean, reason?: string}}
 */
export function accrueIncome({ state, wallet, perSecond, now = Date.now(), config = DEFAULT_CONFIG, capMs = null }) {
  const last = Number(state?.lastAccruedAt ?? now);
  const elapsedMs = now - last;
  if (!Number.isFinite(elapsedMs) || elapsedMs <= 0) {
    return { ok: false, reason: 'no-elapsed-time', wallet, state: { ...state, lastRate: perSecond }, earned: 0, elapsedMs: 0, capped: false };
  }

  const cap = Number.isFinite(capMs) && capMs > 0 ? capMs : config.idle.maxCatchUpMs;
  const useCap = optionsCap(capMs);
  const creditedMs = useCap ? Math.min(elapsedMs, cap) : elapsedMs;
  const earned = Math.max(0, incomeForDuration(perSecond, creditedMs));

  const maxBalance = wallet?.limits?.maxBalance ?? DEFAULT_CONFIG.economy.maxBalance;
  const balance = Number.isFinite(wallet?.balance) ? Math.min(maxBalance, wallet.balance + earned) : earned;

  const nextWallet = wallet
    ? {
        ...wallet,
        balance,
        stats: {
          ...wallet.stats,
          credits: (wallet.stats?.credits ?? 0) + earned,
          transactions: (wallet.stats?.transactions ?? 0) + (earned > 0 ? 1 : 0),
        },
      }
    : wallet;

  return {
    ok: true,
    wallet: nextWallet,
    state: {
      ...state,
      lastAccruedAt: now,
      totalEarned: (state.totalEarned ?? 0) + earned,
      lastRate: Number(perSecond) || 0,
    },
    earned,
    elapsedMs,
    creditedMs,
    capped: creditedMs < elapsedMs,
  };
}

function optionsCap(capMs) {
  return Number.isFinite(capMs) && capMs > 0;
}

/**
 * Convenience tick: recomputes the rate from buildings and accrues in one call.
 */
export function tick({ state, wallet, buildings, now = Date.now(), workerBonus = 0, multipliers = [], config = DEFAULT_CONFIG }) {
  const income = computeIncomePerSecond(buildings, { workerBonus, multipliers, config });
  const accrued = accrueIncome({ state, wallet, perSecond: income.total, now, config });
  return { ...accrued, income };
}

/** Human-readable rate, e.g. "$1.2K/s". */
export function formatIncomePerSecond(perSecond, formatter) {
  const value = Number(perSecond) || 0;
  const text = typeof formatter === 'function' ? formatter(value) : String(Math.round(value));
  return `${text}/s`;
}

/**
 * Projected earnings over a duration, used by "next upgrade" previews.
 * Returns the raw amount and the time needed to afford a target cost.
 */
export function timeToAfford(targetCost, perSecond) {
  const rate = Number(perSecond) || 0;
  if (rate <= 0) return { seconds: Infinity, ms: Infinity, affordable: false };
  const seconds = Math.max(0, Number(targetCost) || 0) / rate;
  return { seconds, ms: seconds * 1000, affordable: true };
}
