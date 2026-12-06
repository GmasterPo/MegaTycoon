/**
 * The 25-city world: names, visual identities, local currencies, specializations
 * and prestige gates. Cities are configuration, never code copies.
 * `core/world.js` clones the existing city gameplay template into a lazy
 * per-city snapshot when a city is first entered.
 */

import { specializationForIndex } from './specializations.js';

export const CITY_CURRENCIES = Object.freeze({
  copper: { id: 'copper', name: 'Copper Coins', symbol: '¢', color: '#c98a5a', worth: 1 },
  river: { id: 'river', name: 'River Tokens', symbol: '≈', color: '#5cc8d8', worth: 1 },
  iron: { id: 'iron', name: 'Iron Credits', symbol: '⚙', color: '#9fb0c9', worth: 1 },
  silver: { id: 'silver', name: 'Silver Marks', symbol: '◈', color: '#d8e2ee', worth: 1 },
  junction: { id: 'junction', name: 'Junction Bonds', symbol: '⌘', color: '#e8a45c', worth: 1 },
  bridge: { id: 'bridge', name: 'Bridge Notes', symbol: '⌁', color: '#6fa8dc', worth: 1 },
  oak: { id: 'oak', name: 'Oak Leaves', symbol: '❧', color: '#79c98a', worth: 1 },
  crown: { id: 'crown', name: 'Crown Coins', symbol: '♛', color: '#f5c451', worth: 1 },
  meridian: { id: 'meridian', name: 'Meridian Credits', symbol: '◐', color: '#7f9cf5', worth: 1 },
  ash: { id: 'ash', name: 'Ash Tokens', symbol: '✹', color: '#b9a6a0', worth: 1 },
  sterling: { id: 'sterling', name: 'Sterling Bills', symbol: '£', color: '#9ad5c8', worth: 1 },
  shards: { id: 'shards', name: 'Crown Shards', symbol: '❖', color: '#d16bf0', worth: 1 },
  gate: { id: 'gate', name: 'Gate Credits', symbol: '⛩', color: '#b7855c', worth: 1 },
  ember: { id: 'ember', name: 'Ember Coins', symbol: '✺', color: '#f2685f', worth: 1 },
  stone: { id: 'stone', name: 'Stone Marks', symbol: '⬢', color: '#aeb8c4', worth: 1 },
  goldcert: { id: 'goldcert', name: 'Gold Certificates', symbol: '▣', color: '#f0b73e', worth: 1 },
  summit: { id: 'summit', name: 'Summit Credits', symbol: '▲', color: '#cfe0f2', worth: 1 },
  royal: { id: 'royal', name: 'Royal Tokens', symbol: '♜', color: '#c58bf0', worth: 1 },
  evergreen: { id: 'evergreen', name: 'Evergreen Notes', symbol: '✦', color: '#54c59a', worth: 1 },
  avalon: { id: 'avalon', name: 'Avalon Crowns', symbol: '⚜', color: '#e7c873', worth: 1 },
  blackridge: { id: 'blackridge', name: 'Blackridge Credits', symbol: '⛰', color: '#8f9aa8', worth: 1 },
  celestial: { id: 'celestial', name: 'Celestial Tokens', symbol: '☄', color: '#6fd8f5', worth: 1 },
  nova: { id: 'nova', name: 'Nova Credits', symbol: '✷', color: '#ff9a62', worth: 1 },
  imperial: { id: 'imperial', name: 'Imperial Sovereigns', symbol: '♔', color: '#ffd66e', worth: 1 },
});

/** The first city keeps the original `cash` wallet for save compatibility. */
const CITY_SEEDS = [
  ['founders-row', "Founder's Row", 'cash', '🏛️', '#62c98a', 1, 'Where every empire begins.'],
  ['copperfield', 'Copperfield', 'copper', '🟤', '#c98a5a', 2, 'Copper works and merchant lanes.'],
  ['riverton', 'Riverton', 'river', '🌊', '#5cc8d8', 3, 'A river city built on trade.'],
  ['ironhaven', 'Ironhaven', 'iron', '⚙️', '#9fb0c9', 4, 'Foundries and heavy industry.'],
  ['silvercrest', 'Silvercrest', 'silver', '◈', '#d8e2ee', 5, 'Silver mines above the clouds.'],
  ['grand-junction', 'Grand Junction', 'junction', '🛤️', '#e8a45c', 6, 'Where every rail line meets.'],
  ['westbridge', 'Westbridge', 'bridge', '🌉', '#6fa8dc', 7, 'A gateway across the western span.'],
  ['oakmont', 'Oakmont', 'oak', '🌳', '#79c98a', 8, 'Old money under ancient oaks.'],
  ['kingsport', 'Kingsport', 'crown', '👑', '#f5c451', 9, 'The crown’s busiest harbor.'],
  ['meridian', 'Meridian', 'meridian', '◐', '#7f9cf5', 10, 'The line between old and new.'],
  ['ashford', 'Ashford', 'ash', '✹', '#b9a6a0', 11, 'Rebuilt from ember and ash.'],
  ['sterling-bay', 'Sterling Bay', 'sterling', '💷', '#9ad5c8', 12, 'Sterling banks and bright water.'],
  ['crownsville', 'Crownsville', 'shards', '💠', '#d16bf0', 13, 'A city of royal splinters.'],
  ['northgate', 'Northgate', 'gate', '⛩️', '#b7855c', 14, 'The northern trade gate.'],
  ['emberfall', 'Emberfall', 'ember', '🔥', '#f2685f', 15, 'Industry forged in fire.'],
  ['stonehaven', 'Stonehaven', 'stone', '⬢', '#aeb8c4', 16, 'Granite towers and deep vaults.'],
  ['goldhaven', 'Goldhaven', 'goldcert', '▣', '#f0b73e', 17, 'Certificates backed by the city itself.'],
  ['summit-city', 'Summit City', 'summit', '🏔️', '#cfe0f2', 18, 'The highest market in the world.'],
  ['kingsley', 'Kingsley', 'royal', '♜', '#c58bf0', 19, 'Royal charters and old estates.'],
  ['evercrest', 'Evercrest', 'evergreen', '🌲', '#54c59a', 20, 'A green city that never sleeps.'],
  ['avalon', 'Avalon', 'avalon', '⚜️', '#e7c873', 21, 'Legendary halls of commerce.'],
  ['blackridge', 'Blackridge', 'blackridge', '⛰️', '#8f9aa8', 22, 'A fortress of industry.'],
  ['celestia', 'Celestia', 'celestial', '☄️', '#6fd8f5', 23, 'Orbital money and sky ports.'],
  ['nova-prime', 'Nova Prime', 'nova', '✷', '#ff9a62', 24, 'The bright capital of the frontier.'],
  ["empires-edge", "Empire's Edge", 'imperial', '♔', '#ffd66e', 25, 'The last city. The first empire.'],
];

const REGIONS = ['Heartland', 'Copper Belt', 'Riverlands', 'Industry', 'Highlands', 'Crossroads', 'Westreach'];

export const CITIES = Object.freeze(CITY_SEEDS.map(([id, name, currency, icon, color, prestigeRequirement, tagline], index) => ({
  id,
  number: index + 1,
  name,
  currency,
  icon,
  color,
  prestigeRequirement,
  tagline,
  specialization: specializationForIndex(index),
  region: REGIONS[Math.min(REGIONS.length - 1, Math.floor(index / 4))],
  seed: Math.round(1500 * Math.pow(1.32, index)),
  theme: {
    accent: color,
    deep: `hsl(${(index * 47) % 360} 24% 14%)`,
    glow: `hsl(${(index * 47) % 360} 60% 58%)`,
  },
})));

export const CITY_BY_ID = Object.freeze(Object.fromEntries(CITIES.map((city) => [city.id, city])));
export const FIRST_CITY_ID = CITIES[0].id;

/**
 * Prestige balance. The district numbers are also live `game_config.prestige`
 * values: the getters below read the live tuning, so a dashboard edit lands on
 * the very next prestige check without a rebuild.
 */
const BASE_PRESTIGE = {
  maxLevel: 25,
  baseRequirement: 25_000,
  requirementGrowth: 1.55,
  multiplierBase: 1.5,
  /** Every level also grants a small additive quality-of-life bonus. */
  offlinePerLevel: 0.02,
  maxMultiplier: 1e9,
  /** Base current-run earnings every district of City 1 must reach. */
  districtBaseThreshold: 25_000,
  /** Every prestige level multiplies each district target by 1.75. */
  districtPrestigeGrowth: 1.75,
  /** Every city index multiplies that city's district targets by 2.5. */
  districtCityGrowth: 2.5,
};

/** Live prestige tuning, replaced field by field from `game_config.prestige`. */
const LIVE_PRESTIGE = {
  districtBaseThreshold: BASE_PRESTIGE.districtBaseThreshold,
  districtPrestigeGrowth: BASE_PRESTIGE.districtPrestigeGrowth,
  districtCityGrowth: BASE_PRESTIGE.districtCityGrowth,
};

export const PRESTIGE = Object.freeze(
  Object.defineProperties({ ...BASE_PRESTIGE }, {
    districtBaseThreshold: {
      enumerable: true,
      get: () => LIVE_PRESTIGE.districtBaseThreshold,
    },
    districtPrestigeGrowth: {
      enumerable: true,
      get: () => LIVE_PRESTIGE.districtPrestigeGrowth,
    },
    districtCityGrowth: {
      enumerable: true,
      get: () => LIVE_PRESTIGE.districtCityGrowth,
    },
  }),
);

/** Safe `game_config.prestige` defaults: exactly the numbers this build ships. */
export const PRESTIGE_TUNING_DEFAULTS = Object.freeze({
  districtBaseThreshold: BASE_PRESTIGE.districtBaseThreshold,
  districtPrestigeGrowth: BASE_PRESTIGE.districtPrestigeGrowth,
  districtCityGrowth: BASE_PRESTIGE.districtCityGrowth,
});

export function prestigeTuning() {
  return { ...LIVE_PRESTIGE };
}

/**
 * Apply the live `game_config.prestige` tuning. Every value is clamped so a
 * typo can never make prestige free or permanently impossible.
 */
export function applyPrestigeTuning(values) {
  if (!values || typeof values !== 'object') return prestigeTuning();
  const base = Number(values.districtBaseThreshold);
  if (Number.isFinite(base) && base >= 1) {
    LIVE_PRESTIGE.districtBaseThreshold = Math.min(Math.round(base), 1e12);
  }
  const prestige = Number(values.districtPrestigeGrowth);
  if (Number.isFinite(prestige) && prestige >= 1) {
    LIVE_PRESTIGE.districtPrestigeGrowth = Math.min(prestige, 100);
  }
  const city = Number(values.districtCityGrowth);
  if (Number.isFinite(city) && city >= 1) {
    LIVE_PRESTIGE.districtCityGrowth = Math.min(city, 100);
  }
  return prestigeTuning();
}

/**
 * Legacy single-target requirement, kept for save compatibility and other
 * callers that only know a prestige level. Prestiging itself now uses
 * `districtRequirement` for every unlocked district.
 */
export function prestigeRequirement(nextLevel = 1) {
  const level = Math.max(1, Math.min(PRESTIGE.maxLevel, Math.floor(nextLevel)));
  return Math.round(PRESTIGE.baseRequirement * Math.pow(PRESTIGE.requirementGrowth, level - 1));
}

/**
 * Current-run earnings one district must reach this run to prestige:
 * `districtBaseThreshold × 1.75^prestigeCount × 2.5^cityIndex`, with a city
 * index of 0 for City 1. Targets stay finite safe integers, so a very high
 * city at a very high prestige level cannot produce an unusable number.
 */
export function districtRequirement(district, prestigeCount = 0, cityIndex = 0) {
  const level = Math.max(0, Math.min(PRESTIGE.maxLevel, Math.floor(Number(prestigeCount) || 0)));
  const index = Math.max(0, Math.min(PRESTIGE.maxLevel, Math.floor(Number(cityIndex) || 0)));
  const target = PRESTIGE.districtBaseThreshold
    * Math.pow(PRESTIGE.districtPrestigeGrowth, level)
    * Math.pow(PRESTIGE.districtCityGrowth, index);
  return Math.min(Number.MAX_SAFE_INTEGER, Math.round(target));
}

export function prestigeMultiplier(level = 0) {
  const safe = Math.max(0, Math.min(PRESTIGE.maxLevel, Math.floor(Number(level) || 0)));
  return Math.min(PRESTIGE.maxMultiplier, Math.pow(PRESTIGE.multiplierBase, safe));
}

export function cityUnlockLevel(cityId) {
  return CITY_BY_ID[cityId]?.prestigeRequirement ?? Infinity;
}

export function createWorldMeta(now = Date.now()) {
  return {
    version: 1,
    activeCityId: FIRST_CITY_ID,
    prestigeLevel: 0,
    runEarned: 0,
    /** Current-run earnings per district id; reset by every prestige. */
    runEarnedByDistrict: {},
    lifetimeEarned: 0,
    inactiveTickAt: 0,
    prestigeHistory: [],
    /** Last landmark tap time per city id, from `city_generation_config`. */
    landmarkTapAt: {},
    gemBalance: 0,
    /** Account-wide Sirens subscription; bought again when it lapses. */
    sirens: { expiresAt: 0, purchases: 0, lastPurchaseAt: null },
    trade: { routes: [] },
    cities: Object.fromEntries(CITIES.map((city) => [city.id, {
      id: city.id,
      unlocked: city.number === 1,
      unlockedAt: city.number === 1 ? now : null,
      snapshot: null,
      lastPlayedAt: null,
      summary: null,
      away: null,
      manager: { tier: 0, hiredAt: null, updatedAt: null },
    }])),
    createdAt: now,
  };
}

export function cityById(id) {
  return CITY_BY_ID[id] ?? null;
}

export function activeCity(state) {
  return CITY_BY_ID[state?.world?.activeCityId] ?? CITIES[0];
}
