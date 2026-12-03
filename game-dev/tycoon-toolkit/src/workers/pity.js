/**
 * Pity counters for worker draws.
 *
 * Pity is stateful but transparent: `adjustOdds` returns the odds actually used
 * for the next draw, so the UI can show the same numbers the RNG uses.
 *
 * Default behaviour (config.draws.pity):
 * - after `softStart` draws without the target rarity, the target's weight is
 *   multiplied by 1 + increment * (draws past soft start)
 * - on draw `hardPity` the target rarity is guaranteed
 * - drawing the target rarity resets the counter
 */

import { DEFAULT_CONFIG, findRarity } from '../config.js';

/**
 * Create pity state for a pool.
 *
 * @param {string} poolId
 * @param {object} [options]
 * @param {object} [options.pityConfig] see config.draws.pity
 */
export function createPityState(poolId = 'default', options = {}) {
  return {
    poolId: String(poolId),
    drawsSinceTarget: 0,
    totalDraws: 0,
    lastTargetAt: null,
    pityConfig: { ...DEFAULT_CONFIG.draws.pity, ...options.pityConfig },
  };
}

/** Normalise pity state loaded from a save. */
export function normalizePityState(state = {}, poolId = 'default') {
  return {
    poolId: String(state.poolId ?? poolId),
    drawsSinceTarget: Math.max(0, Math.floor(Number(state.drawsSinceTarget ?? 0) || 0)),
    totalDraws: Math.max(0, Math.floor(Number(state.totalDraws ?? 0) || 0)),
    lastTargetAt: state.lastTargetAt ?? null,
    pityConfig: { ...DEFAULT_CONFIG.draws.pity, ...state.pityConfig },
  };
}

/**
 * Progress for a progress bar.
 * `ratio` reaches 1 at hard pity.
 */
export function pityProgress(state, pityConfig = state.pityConfig ?? DEFAULT_CONFIG.draws.pity) {
  const draws = Math.max(0, state.drawsSinceTarget);
  return {
    draws,
    softStart: pityConfig.softStart,
    hardPity: pityConfig.hardPity,
    untilSoft: Math.max(0, pityConfig.softStart - draws),
    untilHard: Math.max(0, pityConfig.hardPity - draws),
    inSoftPity: draws >= pityConfig.softStart,
    ratio: Math.min(1, draws / Math.max(1, pityConfig.hardPity)),
    targetRarity: pityConfig.targetRarity,
  };
}

/**
 * Apply pity to an odds table.
 *
 * @param {Array<{id: string, weight: number}>} odds base odds
 * @param {object} state pity state
 * @param {object} [options]
 * @param {object} [options.rarities] rarity ladder (for the target lookup)
 * @returns {{odds: Array<{id: string, weight: number}>, forced: boolean, progress: object, multiplier: number}}
 */
export function adjustOdds(odds, state = createPityState(), options = {}) {
  const pityConfig = { ...(state.pityConfig ?? DEFAULT_CONFIG.draws.pity), ...(options.pityConfig ?? {}) };
  const progress = pityProgress(state, pityConfig);
  const target = pityConfig.targetRarity;
  const hasTarget = odds.some((entry) => entry.id === target);

  if (!hasTarget) return { odds, forced: false, progress, multiplier: 1 };

  if (state.drawsSinceTarget + 1 >= pityConfig.hardPity) {
    return {
      odds: odds.map((entry) => ({ ...entry, weight: entry.id === target ? 1 : 0 })),
      forced: true,
      progress,
      multiplier: Infinity,
    };
  }

  if (state.drawsSinceTarget < pityConfig.softStart) {
    return { odds, forced: false, progress, multiplier: 1 };
  }

  const steps = state.drawsSinceTarget - pityConfig.softStart + 1;
  const multiplier = 1 + pityConfig.increment * steps;
  const boosted = odds.map((entry) => ({ ...entry, weight: entry.id === target ? entry.weight * multiplier : entry.weight }));
  return { odds: boosted, forced: false, progress, multiplier };
}

/**
 * Record the outcome of one draw.
 * Resets the counter when the rarity is in `resetOn` (default: the target).
 */
export function recordOutcome(state, rarityId, options = {}) {
  const pityConfig = { ...(state.pityConfig ?? DEFAULT_CONFIG.draws.pity), ...(options.pityConfig ?? {}) };
  const resetOn = pityConfig.resetOn ?? [pityConfig.targetRarity];
  const reset = resetOn.includes(rarityId);
  return {
    ...state,
    drawsSinceTarget: reset ? 0 : state.drawsSinceTarget + (options.weight ?? 1),
    totalDraws: state.totalDraws + 1,
    lastTargetAt: reset ? (options.now ?? Date.now()) : state.lastTargetAt,
    pityConfig,
  };
}

/** Reset a counter deliberately (new pool, new event, prestige). */
export function resetPity(state) {
  return { ...state, drawsSinceTarget: 0, lastTargetAt: null };
}

/**
 * Human-readable odds table with pity applied, as percentages that add to 100.
 * This is the function the UI should call for its "draw rates" panel.
 */
export function probabilityTable(odds, state = createPityState(), options = {}) {
  const adjusted = adjustOdds(odds, state, options);
  const total = adjusted.odds.reduce((sum, entry) => sum + Math.max(0, entry.weight), 0) || 1;
  return {
    forced: adjusted.forced,
    multiplier: adjusted.multiplier,
    progress: adjusted.progress,
    entries: adjusted.odds.map((entry) => ({
      id: entry.id,
      weight: entry.weight,
      probability: Math.max(0, entry.weight) / total,
      percent: (Math.max(0, entry.weight) / total) * 100,
      label: (options.rarities ?? DEFAULT_CONFIG.workers.rarities).find((rarity) => rarity.id === entry.id)?.label ?? entry.id,
    })),
  };
}

/** Convenience: is the next draw guaranteed to be the target rarity? */
export function isGuaranteed(state) {
  const pityConfig = state.pityConfig ?? DEFAULT_CONFIG.draws.pity;
  return state.drawsSinceTarget + 1 >= pityConfig.hardPity;
}

/** Stable id used when persisting pity state next to a pool. */
export function pityKey(poolId) {
  return `pity:${poolId}`;
}

/** Rarity rank within the ladder (0 = most common). */
export function rarityRank(rarityId, rarities = DEFAULT_CONFIG.workers.rarities) {
  const index = rarities.findIndex((rarity) => rarity.id === rarityId);
  return index === -1 ? 0 : index;
}

/** True when `a` is at least as rare as `b`. */
export function isAtLeastAsRare(a, b, rarities = DEFAULT_CONFIG.workers.rarities) {
  return rarityRank(a, rarities) >= rarityRank(b, rarities);
}

/** Rarity definition helper re-exported for draw pools. */
export function rarityDefinition(rarityId, rarities = DEFAULT_CONFIG.workers.rarities) {
  return findRarity(rarityId, rarities);
}
