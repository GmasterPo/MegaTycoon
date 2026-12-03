/**
 * Sporadic city incidents: weather fronts and Kaiju attacks.
 *
 * Every incident damages businesses rather than deleting progress. Damage slows
 * output until the player pays the district-cost repair bill, so an idle period
 * can change the plan without erasing a city.
 */

import { DISTRICT_BY_ID, GAME } from './config.js';

export const WEATHER = Object.freeze({
  /** First front arrives after the opening build-up, then at a random cadence. */
  firstMinDays: 4,
  firstMaxDays: 8,
  minDaysBetween: 3,
  maxDaysBetween: 6,
  retryDays: 0.75,
  maxTargets: 2,
  minDurationDays: 1,
  maxDurationDays: 2,
  types: Object.freeze([
    {
      id: 'thunderstorm',
      name: 'Thunderstorm',
      icon: '⛈',
      weight: 4,
      minPenalty: 0.16,
      maxPenalty: 0.3,
      minRepairFactor: 0.55,
      maxRepairFactor: 0.85,
    },
    {
      id: 'flash-flood',
      name: 'Flash Flood',
      icon: '🌊',
      weight: 3,
      minPenalty: 0.28,
      maxPenalty: 0.45,
      minRepairFactor: 0.8,
      maxRepairFactor: 1.2,
    },
    {
      id: 'heatwave',
      name: 'Heatwave',
      icon: '☀️',
      weight: 4,
      minPenalty: 0.12,
      maxPenalty: 0.25,
      minRepairFactor: 0.45,
      maxRepairFactor: 0.7,
    },
    {
      id: 'blizzard',
      name: 'Blizzard',
      icon: '❄️',
      weight: 3,
      minPenalty: 0.24,
      maxPenalty: 0.42,
      minRepairFactor: 0.7,
      maxRepairFactor: 1.1,
    },
    {
      id: 'hailstorm',
      name: 'Hailstorm',
      icon: '🌨',
      weight: 2,
      minPenalty: 0.2,
      maxPenalty: 0.38,
      minRepairFactor: 0.65,
      maxRepairFactor: 1,
    },
    {
      id: 'sandstorm',
      name: 'Sandstorm',
      icon: '🌪',
      weight: 2,
      minPenalty: 0.22,
      maxPenalty: 0.4,
      minRepairFactor: 0.6,
      maxRepairFactor: 0.95,
    },
  ]),
});

export const KAIJU = Object.freeze({
  /** Kaiju are rarer than weather but hit several businesses at once. */
  firstMinDays: 9,
  firstMaxDays: 15,
  minDaysBetween: 7,
  maxDaysBetween: 13,
  retryDays: 2,
  maxTargets: 3,
  minDurationDays: 1,
  maxDurationDays: 1.5,
  minPenalty: 0.4,
  maxPenalty: 0.68,
  minRepairFactor: 1.25,
  maxRepairFactor: 2.2,
  /**
   * Each monster has a personality in its numbers: `targeting` chooses which
   * businesses it notices, and the two scales make each attack feel different.
   */
  monsters: Object.freeze([
    { id: 'titanoth', name: 'Titanoth', icon: '🦖', weight: 4, tagline: 'A mountain with teeth.', targeting: 'busiest', penaltyScale: 1.15, repairScale: 1.1 },
    { id: 'voidmaw', name: 'Voidmaw', icon: '🦑', weight: 3, tagline: 'It came up through the harbor.', targeting: 'random', penaltyScale: 0.9, repairScale: 1.6 },
    { id: 'razorwing', name: 'Razorwing', icon: '🦅', weight: 3, tagline: 'The sky turned into talons.', targeting: 'busiest', penaltyScale: 1, repairScale: 0.9 },
    { id: 'ironhide', name: 'Ironhide', icon: '🦏', weight: 2, tagline: 'It walked through the toll gates.', targeting: 'random', penaltyScale: 0.85, repairScale: 1.05 },
    { id: 'gloamhusk', name: 'Gloamhusk', icon: '🦂', weight: 2, tagline: 'A shadow with a carapace.', targeting: 'random', penaltyScale: 1.25, repairScale: 0.85 },
  ]),
});

/**
 * Incident balance: repair bills grow with the city number so an attack in
 * Empire's Edge costs more than the same attack in Founder's Row. Output
 * penalties stay percentage-based, so the loss already scales with income.
 */
export const INCIDENT = Object.freeze({
  perCityRepairGrowth: 0.12,
  maxRepairScale: 4,
  /** One reinforcement per district, and it protects against one hit. */
  maxShieldsPerDistrict: 1,
  shieldCost: 600,
});

/**
 * Sirens: a prestige-gated, recurring Gem subscription. While active it warns
 * of the next scheduled incident and allows reinforcements to be bought.
 */
export const SIRENS = Object.freeze({
  prestigeRequirement: 4,
  gems: 120,
  durationDays: 30,
  weatherLeadDays: 2,
  kaijuLeadDays: 2,
});

/**
 * Incident insurance: a city-local, prepaid policy paid in that city's
 * currency. It covers a share of every repair bill until it expires, so it is
 * bought again when the term runs out rather than billing in the background.
 */
export const INSURANCE = Object.freeze({
  tiers: Object.freeze([
    { id: 'short', name: 'Short policy', days: 9, coverage: 0.5, premiumFactor: 1.2 },
    { id: 'season', name: 'Season policy', days: 30, coverage: 0.65, premiumFactor: 2.8 },
  ]),
  premiumBase: 900,
});

/** Repair-bill multiplier for a city number (1-based). */
export function cityIncidentScale(cityNumber = 1) {
  const number = Math.max(1, Math.floor(Number(cityNumber) || 1));
  return Math.min(INCIDENT.maxRepairScale, 1 + INCIDENT.perCityRepairGrowth * (number - 1));
}

export function createDamageState() {
  return {
    status: 'none',
    kind: null,
    eventId: null,
    typeId: null,
    label: null,
    icon: null,
    startedAt: null,
    repairedAt: null,
    penalty: 0,
    repairCost: 0,
    history: [],
  };
}

function finiteTime(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : fallback;
}

/** A scheduled time beyond any valid window came from a skewed clock. */
function clampSchedule(value, fallback, horizon) {
  const time = finiteTime(value, fallback);
  return time > horizon ? horizon : time;
}

/** Keep a saved incident usable, dropping ids that no longer exist. */
export function normalizeIncident(raw, businesses = {}) {
  if (!raw || typeof raw !== 'object' || typeof raw.id !== 'string') return null;
  return {
    ...raw,
    id: raw.id,
    status: raw.status === 'active' ? 'active' : 'cleared',
    startedAt: finiteTime(raw.startedAt, null),
    endsAt: finiteTime(raw.endsAt, null),
    clearedAt: finiteTime(raw.clearedAt, null),
    businessIds: Array.isArray(raw.businessIds)
      ? raw.businessIds.filter((id) => typeof id === 'string' && businesses?.[id])
      : [],
  };
}

/**
 * Repair a loaded incident clock. Missing fields fall back to fresh windows;
 * timestamps from the future are clamped to a normal window so a skewed save
 * cannot stall weather and Kaiju until the calendar catches up.
 */
export function normalizeIdleEventState(saved, now = Date.now(), businesses = {}) {
  const at = Math.max(0, Number(now) || 0);
  const defaults = createIdleEventState(at);
  const raw = saved && typeof saved === 'object' ? saved : {};
  return {
    ...defaults,
    ...raw,
    processedAt: Math.min(at, finiteTime(raw.processedAt, defaults.processedAt)),
    weatherSeq: Math.max(0, Math.floor(finiteTime(raw.weatherSeq, 0))),
    kaijuSeq: Math.max(0, Math.floor(finiteTime(raw.kaijuSeq, 0))),
    nextWeatherAt: clampSchedule(raw.nextWeatherAt, defaults.nextWeatherAt, at + Math.max(WEATHER.firstMaxDays, WEATHER.maxDaysBetween) * GAME.dayMs),
    nextKaijuAt: clampSchedule(raw.nextKaijuAt, defaults.nextKaijuAt, at + Math.max(KAIJU.firstMaxDays, KAIJU.maxDaysBetween) * GAME.dayMs),
    lastWeatherAt: finiteTime(raw.lastWeatherAt, null),
    lastKaijuAt: finiteTime(raw.lastKaijuAt, null),
    weather: normalizeIncident(raw.weather, businesses),
    kaiju: normalizeIncident(raw.kaiju, businesses),
    shields: normalizeShields(raw.shields),
  };
}

export function createIdleEventState(now = Date.now()) {
  const at = Number(now) || 0;
  return {
    version: 1,
    processedAt: at,
    weatherSeq: 0,
    kaijuSeq: 0,
    nextWeatherAt: Math.round(at + randomBetween(WEATHER.firstMinDays, WEATHER.firstMaxDays) * GAME.dayMs),
    nextKaijuAt: Math.round(at + randomBetween(KAIJU.firstMinDays, KAIJU.firstMaxDays) * GAME.dayMs),
    lastWeatherAt: null,
    lastKaijuAt: null,
    weather: null,
    kaiju: null,
    /** Reinforcements bought for the incoming incident, by district. */
    shields: {},
  };
}

function normalizeShields(raw) {
  const shields = {};
  if (!raw || typeof raw !== 'object') return shields;
  for (const [districtId, count] of Object.entries(raw)) {
    if (!DISTRICT_BY_ID[districtId]) continue;
    const value = Math.min(INCIDENT.maxShieldsPerDistrict, Math.max(0, Math.floor(Number(count) || 0)));
    if (value > 0) shields[districtId] = value;
  }
  return shields;
}

export function randomBetween(min, max) {
  const low = Number(min) || 0;
  const high = Math.max(low, Number(max) || low);
  return low + Math.random() * (high - low);
}

export function weightedPick(entries) {
  const total = entries.reduce((sum, entry) => sum + Math.max(0, Number(entry.weight) || 0), 0);
  if (total <= 0) return entries[0] ?? null;
  let roll = Math.random() * total;
  for (const entry of entries) {
    roll -= Math.max(0, Number(entry.weight) || 0);
    if (roll <= 0) return entry;
  }
  return entries[entries.length - 1] ?? null;
}

export function shuffled(list) {
  const result = [...list];
  for (let index = result.length - 1; index > 0; index -= 1) {
    const swap = Math.floor(Math.random() * (index + 1));
    [result[index], result[swap]] = [result[swap], result[index]];
  }
  return result;
}
