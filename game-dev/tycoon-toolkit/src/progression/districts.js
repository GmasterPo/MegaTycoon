/**
 * Districts: staged map progression.
 *
 * A district is unlocked by meeting resource requirements (businesses built,
 * income per second, stations, owned buildings...) and paying an escalating
 * unlock cost. The ladder is generated from config, so a game can ship seven
 * districts or seventy without changing code.
 */

import { DEFAULT_CONFIG } from '../config.js';
import { exponentialCost } from '../economy/scaling.js';

/** Default requirement set for district `index` (0-based). */
export function defaultRequirements(index = 0, config = DEFAULT_CONFIG) {
  const step = Math.max(0, index);
  const businesses = Math.ceil(config.districts.baseBusinesses * config.districts.businessGrowth ** step);
  const unlockCost = unlockCostFor(index, config);
  return {
    businesses,
    incomePerSecond: Math.round(unlockCost / Math.max(1, config.districts.incomeMultiplier)),
    stations: businesses + step * config.districts.businessStep,
    ownedBuildings: step === 0 ? 0 : Math.max(1, Math.floor(step / 2)),
  };
}

/** Unlock cost for district `index`. */
export function unlockCostFor(index = 0, config = DEFAULT_CONFIG) {
  return exponentialCost({
    base: config.districts.unlockCostBase,
    growth: config.districts.unlockCostGrowth,
    owned: Math.max(0, index),
    rounding: 'ceil',
    minCost: 1,
  });
}

/**
 * Normalise a district definition.
 *
 * @param {object} def
 * @param {string} def.id
 * @param {string} def.name
 * @param {object} [def.requirements] overrides for the generated requirements
 * @param {number} [def.unlockCost]
 * @param {number} [def.incomeMultiplier] income bonus applied while in this district
 */
export function defineDistrict(def = {}, index = 0, config = DEFAULT_CONFIG) {
  if (!def.id) throw new Error('district requires an id');
  const generated = defaultRequirements(index, config);
  return Object.freeze({
    id: String(def.id),
    name: def.name ?? String(def.id),
    order: index,
    unlockCost: Math.max(0, Number(def.unlockCost ?? unlockCostFor(index, config)) || 0),
    requirements: { ...generated, ...(def.requirements ?? {}) },
    incomeMultiplier: Number(def.incomeMultiplier ?? 1) || 1,
    description: def.description ?? '',
    ...(def.metadata ? { metadata: def.metadata } : {}),
  });
}

/**
 * Build a full district ladder.
 *
 * @param {object} [options]
 * @param {number} [options.count=7] number of districts
 * @param {Array<object>} [options.districts] explicit district definitions (merged by index)
 * @param {object} [options.config]
 * @returns {Array<object>} districts ordered from first to last
 */
export function generateLadder({ count = 7, districts = [], config = DEFAULT_CONFIG } = {}) {
  const total = Math.max(districts.length, count);
  return Array.from({ length: total }, (_, index) => {
    const explicit = districts[index] ?? {};
    return defineDistrict({ id: `district-${index + 1}`, name: `District ${index + 1}`, ...explicit }, index, config);
  });
}

/**
 * Compare a game state against a district's requirements.
 *
 * @param {object} district
 * @param {object} state `{businesses, incomePerSecond, stations, ownedBuildings, ...}`
 * @returns {{met: boolean, checks: Array<{key, required, actual, met}>, missing: string[]}}
 */
export function evaluateRequirements(district, state = {}) {
  const checks = Object.entries(district.requirements).map(([key, required]) => {
    const actual = Number(state[key] ?? 0) || 0;
    return { key, required: Number(required) || 0, actual, met: actual >= (Number(required) || 0) };
  });
  const missing = checks.filter((check) => !check.met).map((check) => check.key);
  return { met: missing.length === 0, checks, missing };
}

/** True when the district's unlock requirements are met. */
export function requirementsMet(district, state) {
  return evaluateRequirements(district, state).met;
}

/**
 * Unlock a district: validates requirements and pays the unlock cost.
 *
 * @returns {{ok: boolean, state: object, wallet: object, spent: number, reason?: string}}
 */
export function unlockDistrict(district, state = {}, { wallet, now = Date.now(), config = DEFAULT_CONFIG } = {}) {
  const unlocked = state.unlockedDistricts ?? [];
  if (unlocked.includes(district.id)) return { ok: false, reason: 'already-unlocked', state, wallet, spent: 0 };

  const evaluation = evaluateRequirements(district, state);
  if (!evaluation.met) {
    return { ok: false, reason: 'requirements-not-met', state, wallet, spent: 0, evaluation };
  }
  if (wallet && wallet.balance < district.unlockCost) {
    return { ok: false, reason: 'insufficient-funds', state, wallet, spent: 0, cost: district.unlockCost };
  }

  return {
    ok: true,
    state: {
      ...state,
      unlockedDistricts: [...unlocked, district.id],
      currentDistrictId: district.id,
      districtUnlockedAt: { ...(state.districtUnlockedAt ?? {}), [district.id]: now },
    },
    wallet: wallet ? { ...wallet, balance: wallet.balance - district.unlockCost } : wallet,
    spent: district.unlockCost,
    config,
  };
}

/** The next locked district in the ladder, or null when everything is unlocked. */
export function nextDistrict(ladder = [], state = {}) {
  const unlocked = new Set(state.unlockedDistricts ?? []);
  return ladder.find((district) => !unlocked.has(district.id)) ?? null;
}

/** Currently active district object. */
export function currentDistrict(ladder = [], state = {}) {
  const id = state.currentDistrictId;
  return ladder.find((district) => district.id === id) ?? ladder[0] ?? null;
}

/**
 * Overall progression snapshot for a HUD or map screen.
 *
 * @returns {{unlocked: number, total: number, percent: number, next: object|null, requirements: object|null}}
 */
export function districtProgress(ladder = [], state = {}) {
  const unlocked = new Set(state.unlockedDistricts ?? []);
  const count = ladder.filter((district) => unlocked.has(district.id)).length;
  const next = nextDistrict(ladder, state);
  return {
    unlocked: count,
    total: ladder.length,
    percent: ladder.length === 0 ? 0 : (count / ladder.length) * 100,
    next,
    requirements: next ? evaluateRequirements(next, state) : null,
  };
}

/** Income multiplier contributed by the current district. */
export function districtIncomeMultiplier(ladder = [], state = {}) {
  const district = currentDistrict(ladder, state);
  return district?.incomeMultiplier ?? 1;
}

/**
 * Scale an arbitrary progression number (business count, station count, worker
 * slots...) by district order, so late districts ask for more of everything.
 */
export function scaleByDistrict(baseValue, order, growth = DEFAULT_CONFIG.districts.businessGrowth) {
  return Math.ceil(Number(baseValue) * growth ** Math.max(0, Number(order) || 0));
}
