/**
 * Central default tuning for every toolkit module.
 *
 * Nothing in the toolkit hardcodes gameplay numbers: every function accepts an
 * optional config object, and games override the defaults here (or pass their
 * own objects) rather than editing module internals.
 *
 * Keep this file data-only. Behaviour belongs in the modules under src/.
 */

/** Progression labels used when a currency is printed in compact form. */
export const CURRENCY_UNITS = Object.freeze([
  { value: 1e18, label: 'Qi' },
  { value: 1e15, label: 'Qa' },
  { value: 1e12, label: 'T' },
  { value: 1e9, label: 'B' },
  { value: 1e6, label: 'M' },
  { value: 1e3, label: 'K' },
]);

/** Milliseconds in the time units the toolkit reasons about. */
export const TIME = Object.freeze({
  second: 1000,
  minute: 60 * 1000,
  hour: 60 * 60 * 1000,
  day: 24 * 60 * 60 * 1000,
  week: 7 * 24 * 60 * 60 * 1000,
});

/**
 * Default rarity ladder. `weight` is a relative draw weight (not a percentage),
 * `bonus` is the productivity multiplier added per rarity level, and the cost
 * fields drive worker level-ups.
 */
export const DEFAULT_RARITIES = Object.freeze([
  Object.freeze({ id: 'common', label: 'Common', weight: 55, bonus: 0.05, maxLevel: 10, upgradeCostBase: 200, upgradeCostGrowth: 1.45 }),
  Object.freeze({ id: 'uncommon', label: 'Uncommon', weight: 25, bonus: 0.1, maxLevel: 12, upgradeCostBase: 350, upgradeCostGrowth: 1.5 }),
  Object.freeze({ id: 'rare', label: 'Rare', weight: 12, bonus: 0.2, maxLevel: 15, upgradeCostBase: 700, upgradeCostGrowth: 1.55 }),
  Object.freeze({ id: 'epic', label: 'Epic', weight: 6, bonus: 0.35, maxLevel: 18, upgradeCostBase: 1500, upgradeCostGrowth: 1.6 }),
  Object.freeze({ id: 'legendary', label: 'Legendary', weight: 2, bonus: 0.6, maxLevel: 20, upgradeCostBase: 4000, upgradeCostGrowth: 1.7 }),
]);

/** Draw modes. `count` draws cost `count * costMultiplier` pool draw tokens. */
export const DEFAULT_DRAW_MODES = Object.freeze({
  single: Object.freeze({ id: 'single', label: 'Single draw', count: 1, costMultiplier: 1, pityWeight: 1, guarantee: null }),
  ten: Object.freeze({ id: 'ten', label: '10x draw', count: 10, costMultiplier: 0.9, pityWeight: 1, guarantee: { rarity: 'rare', minCount: 1 } }),
  premium: Object.freeze({ id: 'premium', label: 'Premium 5x draw', count: 5, costMultiplier: 1.6, pityWeight: 2, guarantee: { rarity: 'epic', minCount: 1 } }),
});

/** Default pity tuning: soft pity ramps the target rarity, hard pity forces it. */
export const DEFAULT_PITY = Object.freeze({
  targetRarity: 'legendary',
  softStart: 40,
  hardPity: 80,
  increment: 0.05,
  resetOn: Object.freeze(['legendary']),
});

export const DEFAULT_CONFIG = Object.freeze({
  economy: Object.freeze({
    currency: Object.freeze({
      code: 'CASH',
      symbol: '$',
      decimals: 0,
      units: CURRENCY_UNITS,
    }),
    startingBalance: 0,
    maxBalance: Number.MAX_SAFE_INTEGER,
    minTransaction: 1,
  }),

  business: Object.freeze({
    costGrowth: 1.12,
    rounding: 'ceil',
    minCost: 1,
    maxUnitsPerStation: 1000,
    upgradeBonusPerLevel: 0.15,
    upgradeCostGrowth: 1.6,
  }),

  lease: Object.freeze({
    periodMs: TIME.week,
    graceMs: 3 * TIME.day,
    penaltyRate: 0.05,
    maxPenaltyRate: 0.5,
    maxMissedPeriods: 12,
  }),

  ownership: Object.freeze({
    stationRatio: 0.75,
    priceMultiplier: 12,
    priceExponent: 1.35,
    useDistrictTier: true,
  }),

  workers: Object.freeze({
    rarities: DEFAULT_RARITIES,
    defaultSlots: 3,
    levelBonusStep: 0.1,
    duplicateRefundRatio: 0.25,
  }),

  draws: Object.freeze({
    modes: DEFAULT_DRAW_MODES,
    pity: DEFAULT_PITY,
    oddsTolerance: 1e-6,
  }),

  districts: Object.freeze({
    baseBusinesses: 2,
    businessStep: 2,
    businessGrowth: 1.35,
    unlockCostBase: 50000,
    unlockCostGrowth: 5.5,
    incomeMultiplier: 25,
  }),

  idle: Object.freeze({
    tickMs: TIME.second,
    maxCatchUpMs: TIME.hour,
  }),

  offline: Object.freeze({
    capMs: 8 * TIME.hour,
    efficiency: 0.5,
    minMs: TIME.minute,
  }),

  save: Object.freeze({
    version: 2,
    key: 'tycoon-toolkit-save',
    autoSaveMs: 30 * TIME.second,
  }),
});

/** True for plain objects (not arrays, dates or class instances). */
function isPlainObject(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

/** Recursively merge `override` onto `base` without mutating either. */
export function deepMerge(base, override) {
  if (!isPlainObject(base) || !isPlainObject(override)) {
    return override === undefined ? base : override;
  }
  const result = { ...base };
  for (const [key, value] of Object.entries(override)) {
    result[key] = isPlainObject(value) && isPlainObject(base[key]) ? deepMerge(base[key], value) : value;
  }
  return result;
}

/**
 * Build a full config from defaults plus game-specific overrides.
 *
 * @example
 * const config = createConfig({ economy: { startingBalance: 500 } });
 */
export function createConfig(overrides = {}) {
  return deepMerge(DEFAULT_CONFIG, overrides);
}

/** Read a rarity definition by id from a rarity list (falls back to defaults). */
export function findRarity(id, rarities = DEFAULT_RARITIES) {
  return rarities.find((rarity) => rarity.id === id) ?? null;
}
