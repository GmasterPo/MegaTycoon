/**
 * Worker draws: rarity odds, single/10x/premium draws, duplicates and pity.
 *
 * Odds live in the pool definition (or in config), never in the roll function,
 * and every draw returns the exact odds that were used. That makes the system
 * transparent: the UI can render the same probability table the RNG consumes.
 */

import { DEFAULT_CONFIG } from '../config.js';
import { pickWeighted } from '../support/random.js';
import { addWorkerToRoster } from './worker-progression.js';
import { adjustOdds, createPityState, recordOutcome, isAtLeastAsRare, rarityRank } from './pity.js';

/**
 * Normalise a pool definition.
 *
 * @param {object} def
 * @param {string} def.id
 * @param {number} [def.cost] cost per single draw, in `def.currency`
 * @param {Array<{id: string, weight: number}>} def.odds rarity weights
 * @param {Array<{id: string, name: string, rarity: string}>} def.entries worker pool
 * @param {object} [def.pity] pity override for this pool
 */
export function defineDrawPool(def = {}) {
  if (!def.id) throw new Error('draw pool requires an id');
  if (!Array.isArray(def.entries) || def.entries.length === 0) throw new Error('draw pool requires entries');
  const odds = def.odds ?? DEFAULT_CONFIG.workers.rarities.map((rarity) => ({ id: rarity.id, weight: rarity.weight }));
  return {
    id: String(def.id),
    name: def.name ?? String(def.id),
    cost: Math.max(0, Number(def.cost ?? 100) || 0),
    currency: def.currency ?? DEFAULT_CONFIG.economy.currency.code,
    odds: normalizeOdds(odds),
    entries: def.entries.map((entry) => ({ ...entry })),
    pity: { ...DEFAULT_CONFIG.draws.pity, ...(def.pity ?? {}) },
  };
}

/**
 * Validate and normalise a rarity odds table. Weights are relative, so they do
 * not need to sum to 1; invalid and duplicate entries are rejected.
 */
export function normalizeOdds(odds = []) {
  if (!Array.isArray(odds) || odds.length === 0) throw new Error('odds table cannot be empty');
  const seen = new Set();
  const normalized = odds.map((entry) => {
    if (!entry?.id) throw new Error('odds entry requires an id');
    if (seen.has(entry.id)) throw new Error(`duplicate odds entry: ${entry.id}`);
    seen.add(entry.id);
    const weight = Number(entry.weight);
    if (!Number.isFinite(weight) || weight < 0) throw new Error(`invalid weight for ${entry.id}`);
    return { id: entry.id, weight };
  });
  if (normalized.every((entry) => entry.weight === 0)) throw new Error('odds table must have at least one positive weight');
  return normalized;
}

/** Rarity odds rendered as a percentage table (no pity applied). */
export function baseProbabilityTable(odds, rarities = DEFAULT_CONFIG.workers.rarities) {
  const total = odds.reduce((sum, entry) => sum + entry.weight, 0);
  return odds.map((entry) => ({
    id: entry.id,
    label: rarities.find((rarity) => rarity.id === entry.id)?.label ?? entry.id,
    weight: entry.weight,
    probability: entry.weight / total,
    percent: (entry.weight / total) * 100,
    oneIn: entry.weight > 0 ? total / entry.weight : Infinity,
  }));
}

/**
 * Resolve a draw mode by id or object.
 * Built-in modes: `single`, `ten`, `premium` (config.draws.modes).
 */
export function resolveDrawMode(mode = 'single', config = DEFAULT_CONFIG) {
  if (typeof mode === 'object' && mode !== null) return { ...mode };
  const resolved = config.draws.modes[mode];
  if (!resolved) throw new Error(`unknown draw mode: ${mode}`);
  return resolved;
}

/** Cost of a draw mode. */
export function drawCost(pool, mode = 'single', config = DEFAULT_CONFIG) {
  const resolved = resolveDrawMode(mode, config);
  return Math.round(pool.cost * resolved.count * resolved.costMultiplier);
}

/**
 * Roll a single rarity from a weighted table.
 * Exposed separately so games can implement custom pools (gacha banners etc.).
 */
export function rollRarity(odds, rng = { next: Math.random }) {
  const picked = pickWeighted(odds, rng);
  return { rarityId: picked.id, roll: picked.roll, total: picked.total };
}

/** Pick a worker entry uniformly from the pool entries of a rarity. */
function pickEntry(pool, rarityId, rng) {
  const candidates = pool.entries.filter((entry) => entry.rarity === rarityId);
  if (candidates.length === 0) return null;
  return candidates[rng.int(candidates.length) % candidates.length];
}

/**
 * Execute a draw.
 *
 * @param {object} options
 * @param {object} options.pool draw pool (see `defineDrawPool`)
 * @param {string|object} [options.mode='single'] mode id or mode object
 * @param {object} [options.roster] current roster; a new one is returned
 * @param {object} [options.pity] pity state for this pool (optional)
 * @param {{next: () => number, int: (n: number) => number}} [options.rng]
 * @param {object} [options.config]
 * @returns {object} results, updated roster/pity, cost, probability tables
 */
export function draw({ pool, mode = 'single', roster, pity, rng = { next: Math.random, int: (n) => Math.floor(Math.random() * n) }, config = DEFAULT_CONFIG }) {
  const resolvedMode = resolveDrawMode(mode, config);
  const rarities = config.workers.rarities;
  let currentRoster = roster ?? { workers: {}, slots: [] };
  let pityState = pity ? { ...pity } : createPityState(pool.id, { pityConfig: pool.pity });

  const results = [];
  const usedOdds = [];

  for (let index = 0; index < resolvedMode.count; index += 1) {
    const adjusted = adjustOdds(pool.odds, pityState, { pityConfig: pool.pity, rarities });
    usedOdds.push({ forced: adjusted.forced, multiplier: adjusted.multiplier, odds: adjusted.odds });

    const { rarityId } = rollRarity(adjusted.odds, rng);
    const entry = pickEntry(pool, rarityId, rng);
    if (!entry) {
      // A rarity with no pool entries falls back to the most common populated tier.
      const fallback = pool.entries[0];
      results.push({ ...fallback, requestedRarity: rarityId, fallback: true });
      pityState = recordOutcome(pityState, fallback.rarity, { pityConfig: pool.pity });
      continue;
    }

    results.push({ ...entry });
    pityState = recordOutcome(pityState, entry.rarity, { pityConfig: pool.pity, weight: resolvedMode.pityWeight ?? 1 });
  }

  applyGuarantee(results, pool, resolvedMode, rarities, rng);

  // Fold results into the roster, collecting duplicate rewards.
  const rewards = [];
  for (const result of results) {
    const added = addWorkerToRoster(currentRoster, result, { rarities, config });
    currentRoster = added.roster;
    result.duplicate = added.duplicate;
    result.reward = added.reward;
    if (added.reward) rewards.push(added.reward);
  }

  return {
    mode: resolvedMode.id ?? mode,
    results,
    roster: currentRoster,
    pity: pityState,
    cost: drawCost(pool, resolvedMode, config),
    currency: pool.currency,
    rewards,
    oddsUsed: usedOdds,
    probability: baseProbabilityTable(pool.odds, rarities),
  };
}

/**
 * Apply a mode guarantee (e.g. "at least one rare in a 10x draw").
 * The lowest-rarity result is replaced, which is the standard gacha rule and
 * keeps the draw count and cost unchanged.
 */
function applyGuarantee(results, pool, mode, rarities, rng) {
  if (!mode.guarantee || results.length === 0) return;
  const { rarity, minCount = 1 } = mode.guarantee;
  const matches = results.filter((result) => isAtLeastAsRare(result.rarity, rarity, rarities)).length;
  if (matches >= minCount) return;

  const needed = minCount - matches;
  const ranked = [...results]
    .map((result, index) => ({ result, index, rank: rarityRank(result.rarity, rarities) }))
    .sort((a, b) => a.rank - b.rank)
    .slice(0, needed);

  for (const { index } of ranked) {
    const entry = pickEntry(pool, rarity, rng) ?? pool.entries.find((candidate) => candidate.rarity === rarity);
    if (!entry) continue;
    results[index] = { ...entry, guaranteed: true };
  }
}

/** Convenience wrapper for a single draw. */
export function singleDraw(options) {
  return draw({ ...options, mode: 'single' });
}

/** Convenience wrapper for a 10x draw. */
export function tenDraw(options) {
  return draw({ ...options, mode: 'ten' });
}

/** Convenience wrapper for the premium 5x draw (better odds, higher price). */
export function premiumDraw(options) {
  return draw({ ...options, mode: 'premium' });
}

/**
 * Sample a pool without touching a roster: useful for balancing and for tests.
 * Returns rarity counts and an estimated average value.
 */
export function simulateDraws({ pool, mode = 'single', iterations = 1000, rng, config = DEFAULT_CONFIG }) {
  const resolvedMode = resolveDrawMode(mode, config);
  const rarityCounts = Object.fromEntries(config.workers.rarities.map((rarity) => [rarity.id, 0]));
  const simulator = rng ?? { next: Math.random, int: (n) => Math.floor(Math.random() * n) };

  for (let round = 0; round < iterations; round += 1) {
    const result = draw({ pool, mode: resolvedMode, roster: { workers: {}, slots: [] }, rng: simulator, config });
    for (const entry of result.results) rarityCounts[entry.rarity] = (rarityCounts[entry.rarity] ?? 0) + 1;
  }

  const total = iterations * resolvedMode.count;
  return {
    iterations,
    draws: total,
    cost: iterations * drawCost(pool, resolvedMode, config),
    rarityCounts,
    rarityRates: Object.fromEntries(Object.entries(rarityCounts).map(([id, count]) => [id, count / Math.max(1, total)])),
  };
}
