/**
 * VIP income time skips.
 *
 * A skip is a purchased simulation of the *current* live production rates. It
 * reuses incomeOf()/weeklyRent() from the normal business pipeline (stations,
 * workers, VP, boosts, district scaling, lease suspension) and only adds a
 * simulated rent reserve. Real time is never advanced, so no earnings are
 * duplicated with the online tick or offline claims.
 */

import { GAME } from '../data/config.js';
import { TIME_SKIPS, TIME_SKIP_LEASE_CAP } from '../data/vip.js';
import { currencyOfBusiness, incomeOf, weeklyRent } from './business.js';
import { spendMoney, balanceOf } from './economy.js';
import { activeBoost, isVipUnlocked } from './vip.js';
import { creditWithCarry } from './progression.js';

export function timeSkipOption(durationMs) {
  return TIME_SKIPS.find((option) => option.durationMs === Number(durationMs)) ?? null;
}

/** Read-only estimate for the store and the confirmation dialog. */
export function timeSkipQuote(state, durationMs, now = Date.now()) {
  const option = timeSkipOption(durationMs);
  if (!option) return { ok: false, reason: 'unknown-duration' };

  const seconds = option.durationMs / 1000;
  const weeks = option.durationMs / GAME.weekMs;
  const rows = new Map();
  let totalGross = 0;
  let totalRent = 0;
  let businesses = 0;

  for (const business of Object.values(state.businesses ?? {})) {
    if (!business.unlocked) continue;
    const rate = incomeOf(state, business, now);
    if (!(rate > 0)) continue;
    // A boost only applies for the part of the simulated period it still covers.
    const boost = activeBoost(state, business.id, now);
    const boostMultiplier = boost ? 1 + boost.bonus : 1;
    const boostedMs = boost ? Math.min(option.durationMs, boost.remainingMs) : 0;
    const boostWeight = boostMultiplier > 1
      ? (option.durationMs - boostedMs + boostedMs * boostMultiplier) / (option.durationMs * boostMultiplier)
      : 1;
    const gross = rate * seconds * boostWeight;
    const proRataRent = business.owned ? 0 : Math.min(gross, weeklyRent(state, business, now) * weeks * boostWeight);
    const rent = Math.min(proRataRent, gross * TIME_SKIP_LEASE_CAP);
    const net = Math.max(0, gross - rent);
    const currency = currencyOfBusiness(business.id);
    const row = rows.get(currency) ?? { currency, gross: 0, rent: 0, net: 0, businesses: 0 };
    row.gross += gross;
    row.rent += rent;
    row.net += net;
    row.businesses += 1;
    rows.set(currency, row);
    totalGross += gross;
    totalRent += rent;
    businesses += 1;
  }

  const list = [...rows.values()];
  return {
    ok: true,
    option,
    durationMs: option.durationMs,
    gems: option.gems,
    rows: list,
    totalGross,
    totalRent,
    totalNet: list.reduce((sum, row) => sum + row.net, 0),
    businesses,
    vip: isVipUnlocked(state),
  };
}

/**
 * Execute a purchased skip exactly once per request id.
 * Gems are charged before any income is credited; the rent reserve is kept by
 * the simulation rather than moved on the real lease clock.
 */
export function applyTimeSkip(state, { durationMs, requestId, now = Date.now() } = {}) {
  const quote = timeSkipQuote(state, durationMs, now);
  if (!quote.ok) return quote;
  if (!isVipUnlocked(state)) return { ok: false, reason: 'vip-locked' };
  if (!requestId || typeof requestId !== 'string') return { ok: false, reason: 'invalid-request' };

  state.vip = state.vip ?? {};
  state.vip.timeSkipHistory = Array.isArray(state.vip.timeSkipHistory) ? state.vip.timeSkipHistory : [];
  if (state.vip.timeSkipHistory.some((entry) => entry.id === requestId)) {
    return { ok: false, reason: 'duplicate-skip' };
  }
  if (quote.totalNet < 1 || quote.businesses === 0) return { ok: false, reason: 'no-income' };
  if (balanceOf(state, 'gems') < quote.gems) {
    return { ok: false, reason: 'insufficient-gems', cost: quote.gems, need: quote.gems - balanceOf(state, 'gems') };
  }

  const paid = spendMoney(state, 'gems', quote.gems);
  if (!paid.ok) return { ok: false, reason: 'insufficient-gems', cost: quote.gems };

  const earned = {};
  for (const row of quote.rows) {
    const credited = creditWithCarry(state, row.currency, row.net);
    if (credited > 0) earned[row.currency] = credited;
  }

  state.vip.timeSkipHistory = [
    ...state.vip.timeSkipHistory,
    {
      id: requestId,
      durationMs: quote.durationMs,
      gems: quote.gems,
      at: now,
      gross: quote.totalGross,
      rent: quote.totalRent,
      earned,
    },
  ].slice(-40);
  state.stats.timeSkips = (state.stats.timeSkips ?? 0) + 1;

  return {
    ok: true,
    option: quote.option,
    durationMs: quote.durationMs,
    gems: quote.gems,
    rows: quote.rows,
    totalGross: quote.totalGross,
    totalRent: quote.totalRent,
    totalNet: quote.totalNet,
    earned,
  };
}
