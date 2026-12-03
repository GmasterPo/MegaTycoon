/**
 * Crisis Bunker content and permanent meta defaults.
 *
 * Bunkers are fixed 15-building challenge rosters, separate from city
 * businesses. Their shop currency is earned only inside the challenge, and all
 * shop upgrades are permanent account meta-progression.
 */

import { GAME } from './config.js';

export const BUNKER_CURRENCIES = Object.freeze({
  stabilization: { id: 'stabilization', name: 'Stabilization Credits', symbol: '⊛', color: '#62c98a' },
  containment: { id: 'containment', name: 'Containment Credits', symbol: '⊘', color: '#b58cff' },
});

const ALPHA_NAMES = [
  ['Intake Lock', '🚪', '#d9a06b'], ['Decon Hall', '🧪', '#6fd8f5'], ['Ration Depot', '🥫', '#62c98a'],
  ['Water Reclaimer', '💧', '#7f9cf5'], ['Med Bay', '⛑️', '#f2685f'], ['Generator Room', '🔋', '#f5c451'],
  ['Radio Room', '📻', '#9fb0c9'], ['Armory', '🛡️', '#b7855c'], ['Hydroponics', '🌱', '#79c98a'],
  ['Workshop', '🔧', '#c7a17a'], ['Command Post', '🎖️', '#e8a45c'], ['Cryo Storage', '❄️', '#9fe7f5'],
  ['Reactor Core', '☢️', '#d16bf0'], ['Stabilization Lab', '🧬', '#ff9a62'], ['Surface Airlock', '🛗', '#cfe0f2'],
];

const OMEGA_NAMES = [
  ['Black Vault', '🔐', '#8f9aa8'], ['Containment Ring', '⭕', '#b58cff'], ['Quantum Relay', '⚛️', '#6fd8f5'],
  ['Sentinel Bay', '🤖', '#9fb0c9'], ['Neural Vault', '🧠', '#d16bf0'], ['Fusion Spire', '🌐', '#f5c451'],
  ['Anomaly Lab', '🌀', '#62c98a'], ['Deep Foundry', '🏭', '#c98a5a'], ['Signal Array', '📡', '#7f9cf5'],
  ['Zero-G Dock', '🛰️', '#cfe0f2'], ['Archive Core', '🗄️', '#e8a45c'], ['Shield Nexus', '🛡️', '#f2685f'],
  ['Omega Reactor', '☢️', '#ff9a62'], ['Command Nexus', '🎛️', '#ffd66e'], ['Ascension Gate', '🌌', '#b58cff'],
];

export const BUNKER_BUILDING_LEVELS = 10;
export const BUNKER_CHALLENGE_DAYS = 60;
export const BUNKER_CHALLENGE_MS = BUNKER_CHALLENGE_DAYS * GAME.dayMs;
export const BUNKER_COOLDOWN_MS = 24 * 60 * 60 * 1000;

function buildings(prefix, names, tier) {
  return names.map(([name, icon, color], index) => ({
    id: `${prefix}-b${index + 1}`,
    name,
    icon,
    color,
    order: index,
    baseCost: Math.round((220 + index * 65) * tier),
    costGrowth: 1.34,
    baseIncome: Math.round((18 + index * 7) * tier),
    incomeGrowth: 1.22,
    maxLevel: BUNKER_BUILDING_LEVELS,
  }));
}

function shopUpgrades(prefix, targets) {
  return targets.map(([id, name, description, target, bonus, costBase], index) => ({
    id: `${prefix}-${id}`,
    name,
    description,
    target,
    bonusPerLevel: bonus,
    maxLevel: 8,
    costBase,
    costGrowth: 1.55,
    order: index,
  }));
}

export const BUNKERS = Object.freeze({
  alpha: {
    id: 'alpha',
    name: 'Crisis Bunker Alpha',
    shortName: 'Alpha',
    prestigeRequirement: 15,
    icon: '🛡️',
    tagline: 'Underground Emergency Shelter',
    description: 'Reinforced structures, industrial containment and emergency lighting. Secure the shelter before the surface fails.',
    color: '#62c98a',
    accent: '#f5c451',
    rewardGems: 250,
    shopCurrency: BUNKER_CURRENCIES.stabilization,
    challengeDays: BUNKER_CHALLENGE_DAYS,
    buildings: buildings('alpha', ALPHA_NAMES, 1),
    shop: shopUpgrades('alpha', [
      ['cash-flow', "Founder's Cash Flow", 'Increase Founder’s Row cash generation.', 'cash', 0.08, 120],
      ['gold-flow', 'Gold Flow', 'Increase Gold generation in every city.', 'gold', 0.07, 150],
      ['ruby-flow', 'Ruby Flow', 'Increase Rubies generation.', 'rubies', 0.07, 180],
      ['diamond-flow', 'Diamond Flow', 'Increase Diamonds generation.', 'diamonds', 0.05, 260],
      ['all-city', 'City Currency Grid', 'Increase all city currency generation.', 'all', 0.04, 320],
      ['local-city', 'Local Treasury', 'Increase the active city’s primary currency.', 'city', 0.06, 210],
      ['offline', 'Offline Reserves', 'Increase offline income efficiency.', 'offline', 0.05, 240],
      ['bunker', 'Bunker Throughput', 'Increase Bunker challenge production.', 'bunker', 0.10, 300],
    ]),
  },
  omega: {
    id: 'omega',
    name: 'Crisis Bunker Omega',
    shortName: 'Omega',
    prestigeRequirement: 25,
    icon: '🌌',
    tagline: 'Advanced Containment Command',
    description: 'A high-tech command complex built around containment systems and the last stable reactor on the continent.',
    color: '#b58cff',
    accent: '#6fd8f5',
    rewardGems: 400,
    shopCurrency: BUNKER_CURRENCIES.containment,
    challengeDays: BUNKER_CHALLENGE_DAYS,
    buildings: buildings('omega', OMEGA_NAMES, 1.55),
    shop: shopUpgrades('omega', [
      ['token-flow', 'Token Flow', 'Increase Industrial Tokens generation.', 'tokens', 0.07, 220],
      ['platinum-flow', 'Platinum Flow', 'Increase Platinum generation.', 'platinum', 0.06, 260],
      ['diamond-flow', 'Diamond Flow', 'Increase Diamonds generation.', 'diamonds', 0.06, 280],
      ['credit-flow', 'Sovereign Flow', 'Increase Sovereign Credits generation.', 'credits', 0.05, 340],
      ['all-city', 'Empire Currency Grid', 'Increase all city currency generation.', 'all', 0.05, 400],
      ['local-city', 'Imperial Treasury', 'Increase the active city’s primary currency.', 'city', 0.08, 300],
      ['offline', 'Deep Reserve', 'Increase offline income efficiency.', 'offline', 0.07, 320],
      ['bunker', 'Omega Throughput', 'Increase Bunker challenge production.', 'bunker', 0.12, 420],
    ]),
  },
});

export const BUNKER_LIST = Object.freeze([BUNKERS.alpha, BUNKERS.omega]);

function freshBuildings(def) {
  return def.buildings.map((building) => ({
    id: building.id,
    owned: false,
    level: 0,
    purchasedAt: null,
    totalEarned: 0,
  }));
}

function freshShop(def) {
  return Object.fromEntries(def.shop.map((upgrade) => [upgrade.id, 0]));
}

export function createBunkerState(id, now = Date.now()) {
  const def = BUNKERS[id];
  return {
    id,
    unlocked: false,
    unlockedAt: null,
    status: 'locked',
    challengeStartedAt: null,
    challengeEndsAt: null,
    completedAt: null,
    failedAt: null,
    cooldownEndsAt: null,
    lastAttemptAt: null,
    buildings: freshBuildings(def),
    balance: 0,
    lastTickAt: now,
    lifetimeEarned: 0,
    attempts: 0,
    failures: [],
    successes: [],
    shop: freshShop(def),
    reward: {
      gems: def.rewardGems,
      entitlement: false,
      lastClaimAt: null,
      nextClaimAt: null,
      claims: [],
    },
    bannerSeen: false,
  };
}

export function createBunkerMeta(now = Date.now()) {
  return {
    version: 1,
    processedAt: now,
    lastRealAt: now,
    alpha: createBunkerState('alpha', now),
    omega: createBunkerState('omega', now),
  };
}
