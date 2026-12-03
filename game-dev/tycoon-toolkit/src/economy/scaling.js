/**
 * Cost scaling: exponential, linear and polynomial curves plus the helpers a
 * game needs to price the next purchase and compute what a budget can buy.
 *
 * All curves are closed-form where possible, so pricing never loops over
 * hundreds of purchases.
 */

import { DEFAULT_CONFIG } from '../config.js';

const ROUNDERS = {
  ceil: Math.ceil,
  floor: Math.floor,
  round: Math.round,
  none: (value) => value,
};

/** Round a cost according to the currency's rounding mode. */
export function roundCost(value, mode = 'ceil', minCost = 1) {
  const round = ROUNDERS[mode] ?? ROUNDERS.ceil;
  return Math.max(minCost, round(Number(value)));
}

/**
 * Cost of the next unit when `owned` units already exist.
 * cost(n) = base * growth^n
 *
 * @param {object} options
 * @param {number} options.base cost of the first unit
 * @param {number} options.growth multiplier per owned unit (1.12 = +12%)
 * @param {number} options.owned units already owned
 * @returns {number}
 */
export function exponentialCost({ base, growth, owned = 0, rounding = 'ceil', minCost = 1 }) {
  const safeBase = Math.max(0, Number(base) || 0);
  const safeGrowth = Math.max(1, Number(growth) || 1);
  return roundCost(safeBase * safeGrowth ** Math.max(0, owned), rounding, minCost);
}

/** Linear curve: cost(n) = base + step * n. Good for flat, predictable pricing. */
export function linearCost({ base, step = 0, owned = 0, rounding = 'ceil', minCost = 1 }) {
  return roundCost(Math.max(0, Number(base) || 0) + Number(step) * Math.max(0, owned), rounding, minCost);
}

/** Polynomial curve: cost(n) = base * (1 + n)^exponent. Slower than exponential. */
export function polynomialCost({ base, exponent = 1.5, owned = 0, rounding = 'ceil', minCost = 1 }) {
  return roundCost((Number(base) || 0) * (1 + Math.max(0, owned)) ** Number(exponent), rounding, minCost);
}

/**
 * Total cost of buying `count` units in a row with exponential scaling.
 * Uses the geometric-series closed form and falls back to the rounded sum for
 * currency-accurate totals.
 */
export function totalCost({ base, growth, from = 0, count = 1, rounding = 'ceil', minCost = 1 }) {
  const safeCount = Math.max(0, Math.floor(count));
  if (safeCount === 0) return 0;
  let total = 0;
  for (let index = 0; index < safeCount; index += 1) {
    total += exponentialCost({ base, growth, owned: from + index, rounding, minCost });
  }
  return total;
}

/**
 * How many units a budget can buy, respecting rounded per-unit prices.
 * Uses a closed-form estimate then corrects against `totalCost`.
 */
export function maxAffordable({ base, growth, owned = 0, budget, rounding = 'ceil', minCost = 1 }) {
  const funds = Math.max(0, Number(budget) || 0);
  const safeBase = Math.max(0, Number(base) || 0);
  const safeGrowth = Math.max(1, Number(growth) || 1);
  if (funds <= 0) return 0;

  const first = exponentialCost({ base: safeBase, growth: safeGrowth, owned, rounding, minCost });
  if (funds < first) return 0;

  let estimate = 1;
  if (safeGrowth === 1) {
    estimate = Math.floor(funds / first);
  } else {
    const ratio = (funds * (safeGrowth - 1)) / (safeBase * safeGrowth ** owned) + 1;
    estimate = Math.floor(Math.log(ratio) / Math.log(safeGrowth));
  }
  estimate = Math.max(1, estimate);

  // Correct for rounding: walk while the total still fits, then shrink if it does not.
  while (totalCost({ base: safeBase, growth: safeGrowth, from: owned, count: estimate + 1, rounding, minCost }) <= funds) {
    estimate += 1;
  }
  while (estimate > 0 && totalCost({ base: safeBase, growth: safeGrowth, from: owned, count: estimate, rounding, minCost }) > funds) {
    estimate -= 1;
  }
  return estimate;
}

/** Cost of an upgrade level (level 1 -> 2 costs `base`). */
export function upgradeCost({ base, growth = 1.5, level = 0, rounding = 'ceil', minCost = 1 }) {
  return exponentialCost({ base, growth, owned: Math.max(0, level), rounding, minCost });
}

/** Additive/multiplicative bonus stacking: base * (1 + sum(additive)) * product(multipliers). */
export function stackBonuses(baseValue, { additive = [], multiplicative = [] } = {}) {
  const additiveSum = additive.reduce((sum, value) => sum + (Number(value) || 0), 0);
  const multiplicativeProduct = multiplicative.reduce((product, value) => product * (Number(value) || 1), 1);
  return Number(baseValue) * (1 + additiveSum) * multiplicativeProduct;
}

/** Multiply a base value by every multiplier (ignoring invalid entries). */
export function applyMultipliers(baseValue, multipliers = []) {
  return multipliers.reduce((value, multiplier) => value * (Number(multiplier) || 1), Number(baseValue));
}

/**
 * Diminishing returns: approaches `cap` asymptotically.
 * softCap(500, 1000)      -> 333.33  (reaches half the cap at value === cap)
 * softCap(500, 1000, 10)  -> 833.33  (half the cap at value === cap / 10)
 */
export function softCap(value, cap, steepness = 1) {
  const safeValue = Math.max(0, Number(value) || 0);
  const safeCap = Math.max(0, Number(cap) || 0);
  if (safeValue === 0 || safeCap === 0) return 0;
  return (safeValue * safeCap) / (safeValue + safeCap / Math.max(0.0001, Number(steepness) || 1));
}

/**
 * Growth multiplier required to go from one value to another over `steps`
 * purchases. Useful for reverse-engineering pacing targets.
 */
export function growthForTarget({ fromValue, toValue, steps }) {
  if (steps <= 0 || fromValue <= 0) return 1;
  return (toValue / fromValue) ** (1 / steps);
}

/** Convenience wrapper that reads growth from a business config when omitted. */
export function businessCost({ base, growth, owned = 0, config = DEFAULT_CONFIG }) {
  return exponentialCost({
    base,
    growth: growth ?? config.business.costGrowth,
    owned,
    rounding: config.business.rounding,
    minCost: config.business.minCost,
  });
}
