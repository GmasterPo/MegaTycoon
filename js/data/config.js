/**
 * Mega City Tycoon — content and balance.
 *
 * Everything tunable lives here (no gameplay numbers inside systems):
 * currencies, districts, business templates, stations, rarities, draw odds,
 * lease/pity/offline settings. Systems import this; the UI renders it.
 *
 * The toolkit config in `TOOLKIT_CONFIG` is passed to every toolkit call so the
 * reference modules behave the way this game needs without being edited.
 */

import { createConfig } from '../../game-dev/tycoon-toolkit/src/config.js';
import { CITY_CURRENCIES, PRESTIGE_TUNING_DEFAULTS, applyPrestigeTuning } from './world.js';

export {
  CITY_GENERATION_DEFAULTS,
  applyCityGenerationConfig,
  cityGenerationFromRows,
  normalizeCityGenerationConfig,
} from './cityGen.js';

export {
  applyCityMapOverrides,
  cityMapEntry,
  cityMapOverridesFromRows,
  cityMapManifestSeed,
  loadCityMapManifest,
  normalizeCityMapManifest,
  normalizeCityMapOverrides,
  setCityMapManifest,
} from '../map/cities.js';

/**
 * The built-in balance. `GAME` below exposes two values through getters, so
 * the remote `game_config.economy` row can tune them without a rebuild.
 */
const BASE_GAME = {
  title: 'Mega City Tycoon',
  saveKey: 'mega-city-tycoon.save.v1',
  saveVersion: 1,
  /** One in-game week. Leases are billed on this clock. */
  weekMs: 90 * 1000,
  /** One calendar day for delinquency, strikes and rebellion. */
  dayMs: 3 * 60 * 1000,
  graceWeeks: 2,
  /** Online economy tick. */
  tickMs: 250,
  autosaveMs: 15 * 1000,
  /** Returning-player window: capped and taxed so it cannot skip the game. */
  offlineCapMs: 15 * 60 * 1000,
  offlineEfficiency: 0.25,
  /** Lifetime-founder perks: a 24h offline bank and the city monument. */
  lifetimeOfflineCapMs: 24 * 60 * 60 * 1000,
  founderMonumentMultiplier: 1.5,
  founderMonumentOfflineBonus: 0.25,
  /** Rewarded ads: a daily cap, a small Gem payout and a temporary 2× boost. */
  rewardedAdDailyLimit: 5,
  rewardedAdGemPayout: 5,
  rewardedAdBoostMultiplier: 2,
  rewardedAdBoostMinutes: 30,
  /** Secrets: the golden van, the forest prop and the monolith fireworks. */
  mysteryVanIntervalSec: 180,
  mysteryVanCashMult: 15,
  easterEggGemReward: 5,
  /** Inactive-city idle catch-up: periodic, taxed and capped per pass. */
  inactiveTickMs: 10 * 1000,
  inactiveMinMs: 1000,
  inactiveCapMs: 15 * 60 * 1000,
  inactiveEfficiency: 0.25,
  /** Rent catch-up on load is deliberately limited (no rent avalanche). */
  leaseCatchUpPeriods: 3,
  baseWorkerSlots: 2,
  maxWorkerSlots: 5,
  /** Income per productivity point per second, before district scaling. */
  ratePerProductivity: 2.5,
  /** Rent = max(base, share of one week of income). */
  leaseIncomeShare: 0.18,
  leaseBasePerScale: 400,
  businessLevelMultiplier: 1.15,
  ownershipBonus: 0.05,
  drawCostPerScale: 300,
  /**
   * Premium 5× draw price, paid in Gems. Gems are the premium currency, so
   * the draw sits between the 4h time skip (200) and the Platinum boost (300)
   * instead of reusing the old 25-Rubies number.
   */
  premiumDrawCost: 250,
  /** Gems a new empire (or a reset) starts with, independent of draw prices. */
  starterGems: 100,
  workerLevelBase: 4,
  workerLevelGrowth: 1.09,
  workerLevelMultiplierCap: 8,
  speeds: [1, 2, 4],
};

/** The one-way exchange ladder. Gems are premium-only and not in this ladder. */
export const EXCHANGE_TIERS = Object.freeze(['cash', 'gold', 'rubies', 'tokens', 'platinum', 'diamonds', 'credits']);
/** Fixed district for each tier, so the exchange never depends on the active city. */
export const EXCHANGE_DISTRICTS = Object.freeze({
  cash: 'area1',
  gold: 'area2',
  rubies: 'area3',
  tokens: 'area4',
  platinum: 'area5',
  diamonds: 'area6',
  credits: 'area7',
});

/** Safe `game_config.currency_exchange` defaults. */
export const CURRENCY_EXCHANGE_DEFAULTS = Object.freeze({
  enabled: true,
  sourceMinutes: 120,
  targetMinutes: 30,
  costEscalation: 1.5,
  dailyCap: 5,
});

/** Safe `game_config.supply_chain_routes` defaults. */
export const SUPPLY_CHAIN_DEFAULTS = Object.freeze({
  enabled: true,
  baseBonusPct: 15,
  bonusPerTierPct: 10,
  maxTier: 5,
  contractMinutesRequired: 15,
  contractGemReward: 10,
});

/** Live exchange tuning after `game_config.currency_exchange` is applied. */
const LIVE_CURRENCY_EXCHANGE = { ...CURRENCY_EXCHANGE_DEFAULTS };

export function currencyExchangeConfig() {
  return { ...LIVE_CURRENCY_EXCHANGE };
}

/**
 * Live economy tuning. It starts at the built-in numbers and
 * `applyEconomyConfig` replaces it from the `game_config.economy` row, so
 * every calculation that reads `GAME` sees the current tuning immediately.
 */
const LIVE_ECONOMY = {
  offlineCapMs: BASE_GAME.offlineCapMs,
  lifetimeOfflineCapMs: BASE_GAME.lifetimeOfflineCapMs,
  founderMonumentMultiplier: BASE_GAME.founderMonumentMultiplier,
  founderMonumentOfflineBonus: BASE_GAME.founderMonumentOfflineBonus,
  rewardedAdDailyLimit: BASE_GAME.rewardedAdDailyLimit,
  rewardedAdGemPayout: BASE_GAME.rewardedAdGemPayout,
  rewardedAdBoostMultiplier: BASE_GAME.rewardedAdBoostMultiplier,
  rewardedAdBoostMinutes: BASE_GAME.rewardedAdBoostMinutes,
  mysteryVanIntervalSec: BASE_GAME.mysteryVanIntervalSec,
  mysteryVanCashMult: BASE_GAME.mysteryVanCashMult,
  easterEggGemReward: BASE_GAME.easterEggGemReward,
  // One ceiling for every wallet: 1 Nonillion, the largest compact unit.
  maxCurrencyCap: 1e30,
  incomeMultiplier: 1,
};

/**
 * The frozen object the rest of the game reads. `offlineCapMs` and
 * `ratePerProductivity` are getters over `LIVE_ECONOMY`: the shape stays
 * frozen while a live edit still lands on the next calculation.
 */
export const GAME = Object.freeze(
  Object.defineProperties({ ...BASE_GAME }, {
    offlineCapMs: { enumerable: true, get: () => LIVE_ECONOMY.offlineCapMs },
    maxCurrencyCap: { enumerable: true, get: () => LIVE_ECONOMY.maxCurrencyCap },
    lifetimeOfflineCapMs: { enumerable: true, get: () => LIVE_ECONOMY.lifetimeOfflineCapMs },
    founderMonumentMultiplier: { enumerable: true, get: () => LIVE_ECONOMY.founderMonumentMultiplier },
    founderMonumentOfflineBonus: {
      enumerable: true,
      get: () => LIVE_ECONOMY.founderMonumentOfflineBonus,
    },
    rewardedAdDailyLimit: { enumerable: true, get: () => LIVE_ECONOMY.rewardedAdDailyLimit },
    rewardedAdGemPayout: { enumerable: true, get: () => LIVE_ECONOMY.rewardedAdGemPayout },
    rewardedAdBoostMultiplier: {
      enumerable: true,
      get: () => LIVE_ECONOMY.rewardedAdBoostMultiplier,
    },
    rewardedAdBoostMinutes: { enumerable: true, get: () => LIVE_ECONOMY.rewardedAdBoostMinutes },
    mysteryVanIntervalSec: { enumerable: true, get: () => LIVE_ECONOMY.mysteryVanIntervalSec },
    mysteryVanCashMult: { enumerable: true, get: () => LIVE_ECONOMY.mysteryVanCashMult },
    easterEggGemReward: { enumerable: true, get: () => LIVE_ECONOMY.easterEggGemReward },
    ratePerProductivity: {
      enumerable: true,
      get: () => BASE_GAME.ratePerProductivity * LIVE_ECONOMY.incomeMultiplier,
    },
  }),
);

/**
 * Beta testers' one-tap top-up.
 *
 * `game_config` switches the Settings button on: `beta_redeem_code_enabled`
 * plus `beta_redeem_code_reusable`, and `beta_redeem_rewards` sets the amount
 * credited per currency. Both switches default to off, so a public build renders
 * no beta controls, and flipping them off remotely hides the button on the next
 * config refresh without a rebuild.
 */
export const BETA_DEFAULTS = Object.freeze({
  enabled: false,
  reusable: false,
  rewards: Object.freeze({
    gems: 1_000_000,
    cash: 1e15,
    gold: 1e15,
    rubies: 1e15,
    tokens: 1e15,
    platinum: 1e15,
    diamonds: 1e15,
    credits: 1e15,
  }),
});

/** The currencies a beta grant may credit, and their `game_config` aliases. */
const BETA_REWARD_CURRENCIES = Object.freeze([
  'gems',
  'cash',
  'gold',
  'rubies',
  'tokens',
  'platinum',
  'diamonds',
  'credits',
]);
const BETA_REWARD_SET = new Set(BETA_REWARD_CURRENCIES);
const BETA_CURRENCY_ALIASES = Object.freeze({
  sovereign_credits: 'credits',
  sovereignCredits: 'credits',
});

const LIVE_BETA = {
  enabled: BETA_DEFAULTS.enabled,
  reusable: BETA_DEFAULTS.reusable,
  rewards: { ...BETA_DEFAULTS.rewards },
};

/** Read the beta tuning in force (a copy: callers cannot edit the live one). */
export function betaToolsConfig() {
  return {
    enabled: LIVE_BETA.enabled,
    reusable: LIVE_BETA.reusable,
    rewards: { ...LIVE_BETA.rewards },
  };
}

/** Keep only positive whole amounts, one per reward currency, under the cap. */
function normalizeBetaRewards(value) {
  const rewards = {};
  const source = configObject(value);
  if (!source) return rewards;
  const cap = GAME.maxCurrencyCap;
  for (const [key, raw] of Object.entries(source)) {
    const currency = BETA_CURRENCY_ALIASES[key] ?? key;
    if (!BETA_REWARD_SET.has(currency)) continue;
    const amount = configNumber(raw);
    if (amount === undefined || amount <= 0) continue;
    rewards[currency] = Math.min(Math.floor(amount), cap);
  }
  return rewards;
}

/**
 * Parse the beta switches. Snake_case rows (`beta_redeem_code_enabled`),
 * camelCase keys and a whole `beta` object all reach the same settings, and a
 * bad value is dropped so it cannot silently unlock the tools.
 */
export function normalizeBetaConfig(value) {
  const config = {};
  const source = configObject(value);
  if (!source) return config;
  const enabled = configBoolean(
    source.betaRedeemCodeEnabled
      ?? source.beta_redeem_code_enabled
      ?? source.codeEnabled
      ?? source.code_enabled
      ?? source.enabled,
  );
  if (enabled !== undefined) config.enabled = enabled;
  const reusable = configBoolean(
    source.betaRedeemCodeReusable
      ?? source.beta_redeem_code_reusable
      ?? source.codeReusable
      ?? source.code_reusable
      ?? source.reusable,
  );
  if (reusable !== undefined) config.reusable = reusable;
  const rewards = normalizeBetaRewards(
    source.betaRedeemRewards ?? source.beta_redeem_rewards ?? source.rewards,
  );
  if (Object.keys(rewards).length) config.rewards = rewards;
  return config;
}

/** Merge the `beta` row and its individual `beta_redeem_*` rows. */
export function betaFromRows(rows) {
  const config = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object' || !row.key) continue;
    const key = String(row.key);
    if (key === 'beta') {
      Object.assign(config, normalizeBetaConfig(row.value));
    } else if (key === 'beta_redeem_code_enabled') {
      Object.assign(config, normalizeBetaConfig({ betaRedeemCodeEnabled: row.value }));
    } else if (key === 'beta_redeem_code_reusable') {
      Object.assign(config, normalizeBetaConfig({ betaRedeemCodeReusable: row.value }));
    } else if (key === 'beta_redeem_rewards') {
      Object.assign(config, normalizeBetaConfig({ betaRedeemRewards: row.value }));
    }
  }
  return config;
}

/** Apply the live beta switches and grant, and return what is now in force. */
export function applyBetaConfig(value) {
  const values = normalizeBetaConfig(value);
  if (values.enabled !== undefined) LIVE_BETA.enabled = values.enabled;
  if (values.reusable !== undefined) LIVE_BETA.reusable = values.reusable;
  if (values.rewards) LIVE_BETA.rewards = { ...BETA_DEFAULTS.rewards, ...values.rewards };
  return betaToolsConfig();
}

/**
 * Safe defaults for the `game_config.economy` row: exactly the numbers this
 * build ships with, so a missing or unreadable row changes nothing.
 */
export const GAME_CONFIG_DEFAULTS = Object.freeze({
  economy: Object.freeze({
    offlineCapHours: BASE_GAME.offlineCapMs / 3_600_000,
    lifetimeOfflineCapHours: BASE_GAME.lifetimeOfflineCapMs / 3_600_000,
    founderMonumentMultiplier: BASE_GAME.founderMonumentMultiplier,
    founderMonumentOfflineBonus: BASE_GAME.founderMonumentOfflineBonus,
    rewardedAdDailyLimit: BASE_GAME.rewardedAdDailyLimit,
    rewardedAdGemPayout: BASE_GAME.rewardedAdGemPayout,
    rewardedAdBoostMultiplier: BASE_GAME.rewardedAdBoostMultiplier,
    rewardedAdBoostMinutes: BASE_GAME.rewardedAdBoostMinutes,
    mysteryVanIntervalSec: BASE_GAME.mysteryVanIntervalSec,
    mysteryVanCashMult: BASE_GAME.mysteryVanCashMult,
    easterEggGemReward: BASE_GAME.easterEggGemReward,
    incomeMultiplier: 1,
    maxCurrencyCap: 1e30,
  }),
  currencyExchange: CURRENCY_EXCHANGE_DEFAULTS,
  supplyChain: SUPPLY_CHAIN_DEFAULTS,
  prestige: PRESTIGE_TUNING_DEFAULTS,
  beta: BETA_DEFAULTS,
});

/**
 * Parse the live `prestige` tuning: the base district threshold plus the
 * linear income multiplier per level. District targets use that same
 * multiplier, so the two can never drift apart. Both snake_case and
 * camelCase keys are accepted, and a bad value is dropped instead of
 * overwriting the default with zero.
 */
export function normalizePrestigeConfig(value) {
  const config = {};
  const source = configObject(value);
  if (!source) return config;
  const base = configNumber(source.districtBaseThreshold ?? source.district_base_threshold);
  if (base !== undefined && base >= 1) config.districtBaseThreshold = Math.min(Math.round(base), 1e12);
  const perLevel = configNumber(
    source.prestigeMultiplierPerLevel
      ?? source.multiplierPerLevel
      ?? source.prestige_multiplier_per_level
      ?? source.multiplier_per_level,
  );
  if (perLevel !== undefined && perLevel >= 0) config.multiplierPerLevel = Math.min(perLevel, 100);
  return config;
}

/** Merge the `prestige` row and its individual tuning rows (`prestige_*`). */
export function prestigeFromRows(rows) {
  const config = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object' || !row.key) continue;
    if (row.key === 'prestige') {
      Object.assign(config, normalizePrestigeConfig(row.value));
      continue;
    }
    const key = String(row.key);
    if (!key.startsWith('prestige_')) continue;
    const field = key.slice('prestige_'.length);
    Object.assign(config, normalizePrestigeConfig({ [field]: row.value }));
  }
  return config;
}

/** Apply the live prestige tuning and return the numbers now in force. */
export function applyPrestigeConfig(value) {
  return applyPrestigeTuning(normalizePrestigeConfig(value));
}

export { PRESTIGE_TUNING_DEFAULTS };

/**
 * The `game_config.value` column is `jsonb` in the schema but can also be a
 * `text` column, a dashboard edit can arrive as a JSON text, and an older cache
 * copy may still hold that text. Parse it here (at most two encodings deep) so
 * every shape reaches the same object.
 */
function configObject(value) {
  let current = value;
  for (let depth = 0; depth < 2 && typeof current === 'string'; depth += 1) {
    try {
      current = JSON.parse(current);
    } catch {
      return null;
    }
  }
  return current && typeof current === 'object' && !Array.isArray(current) ? current : null;
}

/**
 * A raw JSON number (`99`), a numeric string (`'99'`) or a units string
 * (`'99h'`) is the same setting; a blank, null or non-numeric value is absent
 * so it cannot overwrite the default with zero.
 */
function configNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : undefined;
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  if (!text) return undefined;
  const number = Number(text);
  if (Number.isFinite(number)) return number;
  const parsed = Number.parseFloat(text);
  return Number.isFinite(parsed) ? parsed : undefined;
}

function configBoolean(value) {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'number') return value !== 0;
  if (typeof value !== 'string') return undefined;
  const text = value.trim().toLowerCase();
  if (['true', '1', 'yes', 'on', 'enabled'].includes(text)) return true;
  if (['false', '0', 'no', 'off', 'disabled'].includes(text)) return false;
  return undefined;
}

/** Keep only the `economy` fields this build applies, as usable numbers. */
export function normalizeEconomyConfig(value) {
  const economy = {};
  const source = configObject(value);
  if (!source) return economy;
  // A week is the sane ceiling for an offline cap; a negative, NaN or huge row
  // is clamped rather than silently paying nothing or everything.
  const hours = configNumber(source.offlineCapHours ?? source.offline_cap_hours);
  if (hours !== undefined && hours >= 0) economy.offlineCapHours = Math.min(hours, 168);
  // One safe ceiling for every wallet: 1 Nonillion, clamped to that same
  // maximum so a dashboard typo can never let a balance reach Infinity.
  const cap = configNumber(source.maxCurrencyCap ?? source.max_currency_cap);
  if (cap !== undefined && cap >= 1e6) economy.maxCurrencyCap = Math.min(cap, 1e30);
  // Lifetime founders get their own, longer bank: `lifetime_offline_cap_hours`
  // (or camelCase) tunes it, and it is clamped to a week like the standard one.
  const lifetimeHours = configNumber(source.lifetimeOfflineCapHours ?? source.lifetime_offline_cap_hours);
  if (lifetimeHours !== undefined && lifetimeHours >= 0) {
    economy.lifetimeOfflineCapHours = Math.min(lifetimeHours, 168);
  }
  // Founder's Monolith: total city income multiplier for Lifetime VIPs only.
  const monument = configNumber(source.founderMonumentMultiplier ?? source.founder_monument_multiplier);
  if (monument !== undefined && monument >= 1) {
    economy.founderMonumentMultiplier = Math.min(monument, 10);
  }
  // The monument's extra offline efficiency sits on top of the bunker
  // multiplier, so it is live-tunable as its own row too.
  const monumentOffline = configNumber(
    source.founderMonumentOfflineBonus ?? source.founder_monument_offline_bonus,
  );
  if (monumentOffline !== undefined && monumentOffline >= 0) {
    economy.founderMonumentOfflineBonus = Math.min(monumentOffline, 5);
  }
  // Rewarded ads: the daily cap, the Gem payout and the temporary boost
  // are all tunable from the same `game_config` row.
  const adLimit = configNumber(source.rewardedAdDailyLimit ?? source.rewarded_ad_daily_limit);
  if (adLimit !== undefined && adLimit >= 0) {
    economy.rewardedAdDailyLimit = Math.min(Math.floor(adLimit), 50);
  }
  const gemPayout = configNumber(source.rewardedAdGemPayout ?? source.rewarded_ad_gem_payout);
  if (gemPayout !== undefined && gemPayout >= 0) {
    economy.rewardedAdGemPayout = Math.min(Math.floor(gemPayout), 1000);
  }
  const boostMultiplier = configNumber(
    source.rewardedAdBoostMultiplier ?? source.rewarded_ad_boost_multiplier,
  );
  if (boostMultiplier !== undefined && boostMultiplier >= 1) {
    economy.rewardedAdBoostMultiplier = Math.min(boostMultiplier, 10);
  }
  const boostMinutes = configNumber(source.rewardedAdBoostMinutes ?? source.rewarded_ad_boost_minutes);
  if (boostMinutes !== undefined && boostMinutes >= 1) {
    economy.rewardedAdBoostMinutes = Math.min(boostMinutes, 1440);
  }
  // Secrets: the van frequency, its reward size and the forest Gem payout.
  const vanInterval = configNumber(source.mysteryVanIntervalSec ?? source.mystery_van_interval_sec);
  if (vanInterval !== undefined && vanInterval >= 0) {
    economy.mysteryVanIntervalSec = Math.min(Math.max(vanInterval, 10), 3600);
  }
  const vanCash = configNumber(source.mysteryVanCashMult ?? source.mystery_van_cash_mult);
  if (vanCash !== undefined && vanCash >= 0) {
    economy.mysteryVanCashMult = Math.min(vanCash, 600);
  }
  const eggGems = configNumber(source.easterEggGemReward ?? source.easter_egg_gem_reward);
  if (eggGems !== undefined && eggGems >= 0) {
    economy.easterEggGemReward = Math.min(Math.floor(eggGems), 1000);
  }
  const multiplier = configNumber(source.incomeMultiplier ?? source.income_multiplier);
  if (multiplier !== undefined && multiplier > 0) {
    economy.incomeMultiplier = Math.min(multiplier, 100);
  }
  return economy;
}

/**
 * Apply the live `game_config.economy` row (`offlineCapHours`,
 * `incomeMultiplier`). Called at boot from the cached copy, after every
 * fetch and when the app resumes; returns the tuning now in force.
 */
/**
 * Merge every `game_config` row into one economy object. The table is
 * key/value: the `economy` row holds an object (`{ offlineCapHours, ... }`),
 * while a setting such as `lifetime_offline_cap_hours` is its own row with a
 * bare number. Both shapes are accepted, and a per-setting row wins over the
 * object because it is the more specific edit.
 */
export function economyFromRows(rows) {
  const economy = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object' || !row.key) continue;
    Object.assign(economy, normalizeEconomyConfig(row.value));
    Object.assign(economy, normalizeEconomyConfig({ [row.key]: row.value }));
  }
  return economy;
}

/** Parse the live `currency_exchange` object (snake_case or camelCase). */
export function normalizeCurrencyExchangeConfig(value) {
  const config = {};
  const source = configObject(value);
  if (!source) return config;
  const enabled = configBoolean(source.enabled);
  if (enabled !== undefined) config.enabled = enabled;
  const sourceMinutes = configNumber(source.sourceMinutes ?? source.source_minutes);
  if (sourceMinutes !== undefined && sourceMinutes >= 1) {
    config.sourceMinutes = Math.min(sourceMinutes, 10_080);
  }
  const targetMinutes = configNumber(source.targetMinutes ?? source.target_minutes);
  if (targetMinutes !== undefined && targetMinutes >= 1) {
    config.targetMinutes = Math.min(targetMinutes, 10_080);
  }
  const escalation = configNumber(source.costEscalation ?? source.cost_escalation);
  if (escalation !== undefined && escalation >= 1) {
    config.costEscalation = Math.min(escalation, 10);
  }
  const dailyCap = configNumber(source.dailyCap ?? source.daily_cap);
  if (dailyCap !== undefined && dailyCap >= 0) {
    config.dailyCap = Math.min(Math.floor(dailyCap), 100);
  }
  return config;
}

/**
 * Merge the `currency_exchange` row and its individual tuning rows. Both the
 * object row (`{ source_minutes, ... }`) and rows such as
 * `currency_exchange_daily_cap` are accepted, the specific row winning.
 */
export function currencyExchangeFromRows(rows) {
  const config = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object' || !row.key) continue;
    if (row.key === 'currency_exchange') {
      Object.assign(config, normalizeCurrencyExchangeConfig(row.value));
      continue;
    }
    const key = String(row.key);
    if (!key.startsWith('currency_exchange_')) continue;
    const field = key.slice('currency_exchange_'.length);
    Object.assign(config, normalizeCurrencyExchangeConfig({ [field]: row.value }));
  }
  return config;
}

export function applyCurrencyExchangeConfig(value) {
  const values = normalizeCurrencyExchangeConfig(value);
  if (values.enabled !== undefined) LIVE_CURRENCY_EXCHANGE.enabled = values.enabled;
  if (values.sourceMinutes !== undefined) LIVE_CURRENCY_EXCHANGE.sourceMinutes = values.sourceMinutes;
  if (values.targetMinutes !== undefined) LIVE_CURRENCY_EXCHANGE.targetMinutes = values.targetMinutes;
  if (values.costEscalation !== undefined) LIVE_CURRENCY_EXCHANGE.costEscalation = values.costEscalation;
  if (values.dailyCap !== undefined) LIVE_CURRENCY_EXCHANGE.dailyCap = values.dailyCap;
  return currencyExchangeConfig();
}

export function applyEconomyConfig(economy) {
  const values = normalizeEconomyConfig(economy);
  if (values.offlineCapHours !== undefined) {
    LIVE_ECONOMY.offlineCapMs = Math.round(values.offlineCapHours * 3_600_000);
  }
  if (values.lifetimeOfflineCapHours !== undefined) {
    LIVE_ECONOMY.lifetimeOfflineCapMs = Math.round(values.lifetimeOfflineCapHours * 3_600_000);
  }
  if (values.founderMonumentMultiplier !== undefined) {
    LIVE_ECONOMY.founderMonumentMultiplier = values.founderMonumentMultiplier;
  }
  if (values.founderMonumentOfflineBonus !== undefined) {
    LIVE_ECONOMY.founderMonumentOfflineBonus = values.founderMonumentOfflineBonus;
  }
  if (values.rewardedAdDailyLimit !== undefined) {
    LIVE_ECONOMY.rewardedAdDailyLimit = values.rewardedAdDailyLimit;
  }
  if (values.rewardedAdGemPayout !== undefined) {
    LIVE_ECONOMY.rewardedAdGemPayout = values.rewardedAdGemPayout;
  }
  if (values.rewardedAdBoostMultiplier !== undefined) {
    LIVE_ECONOMY.rewardedAdBoostMultiplier = values.rewardedAdBoostMultiplier;
  }
  if (values.rewardedAdBoostMinutes !== undefined) {
    LIVE_ECONOMY.rewardedAdBoostMinutes = values.rewardedAdBoostMinutes;
  }
  if (values.mysteryVanIntervalSec !== undefined) {
    LIVE_ECONOMY.mysteryVanIntervalSec = values.mysteryVanIntervalSec;
  }
  if (values.mysteryVanCashMult !== undefined) {
    LIVE_ECONOMY.mysteryVanCashMult = values.mysteryVanCashMult;
  }
  if (values.easterEggGemReward !== undefined) {
    LIVE_ECONOMY.easterEggGemReward = values.easterEggGemReward;
  }
  if (values.incomeMultiplier !== undefined) {
    LIVE_ECONOMY.incomeMultiplier = values.incomeMultiplier;
  }
  if (values.maxCurrencyCap !== undefined) {
    LIVE_ECONOMY.maxCurrencyCap = values.maxCurrencyCap;
  }
  // The toolkit offline calculator caps at `TOOLKIT_CONFIG.offline.capMs`, so
  // it is rebuilt from the getters; importers read the live binding.
  TOOLKIT_CONFIG = buildToolkitConfig();
  return { ...LIVE_ECONOMY };
}

export const CURRENCIES = Object.freeze({
  /** Premium currency. Store-only for now: it is displayed but never awarded. */
  gems: { id: 'gems', name: 'Gems', symbol: '❖', color: '#b58cff', worth: 1000000, premium: true },
  cash: { id: 'cash', name: "Founder's Cash", symbol: '$', color: '#62c98a', worth: 1 },
  gold: { id: 'gold', name: 'Gold', symbol: '◉', color: '#f5c451', worth: 9 },
  rubies: { id: 'rubies', name: 'Rubies', symbol: '♦', color: '#f2685f', worth: 70 },
  tokens: { id: 'tokens', name: 'Ind. Tokens', symbol: '⚙', color: '#9fb0c9', worth: 520 },
  platinum: { id: 'platinum', name: 'Platinum', symbol: '▰', color: '#cfe0f2', worth: 4000 },
  diamonds: { id: 'diamonds', name: 'Diamonds', symbol: '◈', color: '#6fd8f5', worth: 30000 },
  credits: { id: 'credits', name: 'Sovereign Credits', symbol: '✦', color: '#c58bf0', worth: 230000 },
  ...CITY_CURRENCIES,
});

export const CURRENCY_ORDER = Object.freeze(Object.keys(CURRENCIES));
/** The seven original district currencies, kept for storefront compatibility. */
export const BASE_CURRENCY_ORDER = Object.freeze(['gems', 'cash', 'gold', 'rubies', 'tokens', 'platinum', 'diamonds', 'credits']);

/**
 * Seven districts. `costScale` scales station costs, income and lease base for
 * the district; `rect` is its footprint on the 2900×1800 city map.
 *
 * `requirement` gates the *next* district: N operational businesses in the
 * previous district plus a minimum income (in the previous district currency).
 */
export const DISTRICTS = Object.freeze([
  {
    id: 'area1',
    order: 0,
    name: 'Downtown',
    tagline: 'Main Street',
    currency: 'cash',
    businessCount: 3,
    unlockCost: 0,
    unlockCurrency: 'cash',
    seed: { currency: 'cash', amount: 250 },
    costScale: 1,
    requirement: null,
    rect: { x: 100, y: 620, w: 680, h: 540 },
    theme: { ground: '#3a4351', plaza: '#4a5464', accent: '#f4b942', glow: '#5a6577' },
    description: 'Where every empire starts: a cafe, a corner store and a barber shop.',
  },
  {
    id: 'area2',
    order: 1,
    name: 'Commercial District',
    tagline: 'Market Row',
    currency: 'gold',
    businessCount: 5,
    unlockCost: 100000,
    unlockCurrency: 'cash',
    seed: { currency: 'gold', amount: 20000 },
    costScale: 9,
    requirement: { district: 'area1', businesses: 2, income: 60 },
    rect: { x: 860, y: 620, w: 700, h: 540 },
    theme: { ground: '#3d4551', plaza: '#4d5765', accent: '#f5c451', glow: '#5f6a7a' },
    description: 'Restaurants, retail and a cinema — paid for in Gold.',
  },
  {
    id: 'area3',
    order: 2,
    name: 'Entertainment District',
    tagline: 'Neon Quarter',
    currency: 'rubies',
    businessCount: 8,
    unlockCost: 1000000,
    unlockCurrency: 'gold',
    seed: { currency: 'rubies', amount: 6000 },
    costScale: 70,
    requirement: { district: 'area2', businesses: 3, income: 800 },
    rect: { x: 860, y: 1230, w: 700, h: 520 },
    theme: { ground: '#3b3a52', plaza: '#4a4866', accent: '#f2685f', glow: '#655f86' },
    description: 'Arcades, clubs and stages. Rubies come from the nightlife.',
  },
  {
    id: 'area4',
    order: 3,
    name: 'Industrial District',
    tagline: 'The Yards',
    currency: 'tokens',
    businessCount: 12,
    unlockCost: 12000000,
    unlockCurrency: 'rubies',
    seed: { currency: 'tokens', amount: 40000 },
    costScale: 520,
    requirement: { district: 'area3', businesses: 4, income: 6000 },
    rect: { x: 100, y: 1230, w: 680, h: 520 },
    theme: { ground: '#41403c', plaza: '#514f48', accent: '#9fb0c9', glow: '#6e6a5f' },
    description: 'Factories and haulage. Industrial Tokens buy the heavy machinery.',
  },
  {
    id: 'area5',
    order: 4,
    name: 'Financial District',
    tagline: 'Capital Heights',
    currency: 'platinum',
    businessCount: 18,
    unlockCost: 150000000,
    unlockCurrency: 'tokens',
    seed: { currency: 'platinum', amount: 300000 },
    costScale: 4000,
    requirement: { district: 'area4', businesses: 5, income: 50000 },
    rect: { x: 1640, y: 180, w: 700, h: 600 },
    theme: { ground: '#37404d', plaza: '#46515f', accent: '#cfe0f2', glow: '#5b6879' },
    description: 'Banks and trading floors. Platinum rewards real capital.',
  },
  {
    id: 'area6',
    order: 5,
    name: 'Luxury District',
    tagline: 'Golden Mile',
    currency: 'diamonds',
    businessCount: 25,
    unlockCost: 1800000000,
    unlockCurrency: 'platinum',
    seed: { currency: 'diamonds', amount: 2000000 },
    costScale: 30000,
    requirement: { district: 'area5', businesses: 6, income: 400000 },
    rect: { x: 1640, y: 850, w: 700, h: 560 },
    theme: { ground: '#403a4a', plaza: '#4f4859', accent: '#6fd8f5', glow: '#6b5f7c' },
    description: 'Diamonds, designer retail and seven-star hospitality.',
  },
  {
    id: 'area7',
    order: 6,
    name: 'Metropolitan District',
    tagline: 'Skyline Core',
    currency: 'credits',
    businessCount: 35,
    unlockCost: 20000000000,
    unlockCurrency: 'diamonds',
    seed: { currency: 'credits', amount: 40000000 },
    costScale: 230000,
    requirement: { district: 'area6', businesses: 8, income: 3000000 },
    rect: { x: 2420, y: 520, w: 420, h: 760 },
    theme: { ground: '#343b52', plaza: '#424a63', accent: '#c58bf0', glow: '#5a6382' },
    description: 'The skyline itself: mega malls, towers and global headquarters.',
  },
]);

export const DISTRICT_BY_ID = Object.freeze(Object.fromEntries(DISTRICTS.map((d) => [d.id, d])));

/** Business templates per district. Each instance gets 6 stations. */
export const TEMPLATES = Object.freeze({
  area1: [
    { name: 'Cafe', icon: '☕', color: '#d9a06b', stations: ['Coffee Machine', 'Espresso Station', 'Bakery Counter', 'Seating Area', 'Drive-Through', 'Premium Coffee Bar'] },
    { name: 'Convenience Store', icon: '🏪', color: '#6fa8dc', stations: ['Checkout Counter', 'Shelving', 'Refrigerated Goods', 'Storage Room', 'Self-Checkout', 'Delivery Station'] },
    { name: 'Barber Shop', icon: '💈', color: '#e06666', stations: ['Barber Chair', 'Styling Station', 'Hair Washing Station', 'Premium Chair', 'Reception Desk', 'Extra Barber Station'] },
  ],
  area2: [
    { name: 'Restaurant', icon: '🍽️', color: '#e8a45c', stations: ['Kitchen Line', 'Wait Station', 'Bar', 'Private Booths', "Chef's Table", 'Terrace'] },
    { name: 'Clothing Store', icon: '👕', color: '#7f9cf5', stations: ['Fitting Rooms', 'Display Floor', 'Checkout', 'Stock Room', 'Tailoring Desk', 'Designer Corner'] },
    { name: 'Gym', icon: '🏋️', color: '#62c98a', stations: ['Weights Area', 'Cardio Row', 'Studio', 'Locker Rooms', 'Personal Training', 'Recovery Lounge'] },
    { name: 'Cinema', icon: '🎬', color: '#b085f5', stations: ['Ticket Desk', 'Screen 1', 'Screen 2', 'Concession Stand', 'VIP Lounge', 'IMAX Screen'] },
    { name: 'Hotel', icon: '🏨', color: '#f5c451', stations: ['Reception', 'Standard Rooms', 'Housekeeping', 'Hotel Restaurant', 'Suites', 'Penthouse'] },
  ],
  area3: [
    { name: 'Arcade', icon: '🕹️', color: '#6fd8f5', stations: ['Token Desk', 'Arcade Cabinets', 'Racing Simulators', 'Prize Counter', 'VR Bay', 'Tournament Stage'] },
    { name: 'Nightclub', icon: '🪩', color: '#d16bf0', stations: ['Entrance', 'Main Floor', 'DJ Booth', 'VIP Tables', 'Cocktail Bar', 'Rooftop Deck'] },
    { name: 'Concert Hall', icon: '🎤', color: '#f2685f', stations: ['Box Office', 'Standing Floor', 'Main Stage', 'Backstage', 'Balcony', 'Sound Booth'] },
    { name: 'Luxury Lounge', icon: '🥂', color: '#f5c451', stations: ['Host Stand', 'Lounge Seating', 'Private Salon', 'Champagne Bar', 'Sky Terrace', 'Members Room'] },
    { name: 'Theater', icon: '🎭', color: '#b085f5', stations: ['Ticket Booth', 'Orchestra Seats', 'Stage', 'Costume Shop', 'Mezzanine', 'Rehearsal Hall'] },
    { name: 'Entertainment Complex', icon: '🎡', color: '#62c98a', stations: ['Entrance Plaza', 'Ride Queue', 'Ferris Wheel', 'Food Court', 'Game Zone', 'Observation Deck'] },
  ],
  area4: [
    { name: 'Factory', icon: '🏭', color: '#9fb0c9', stations: ['Assembly Line', 'Machining Bay', 'Quality Control', 'Packaging', 'Warehouse Floor', 'Automation Rig'] },
    { name: 'Warehouse', icon: '📦', color: '#c7a17a', stations: ['Loading Bay', 'Racking', 'Forklift Bay', 'Cold Storage', 'Dispatch Dock', 'Inventory Office'] },
    { name: 'Auto Plant', icon: '🚗', color: '#e06666', stations: ['Body Shop', 'Paint Line', 'Engine Bay', 'Tire Station', 'Test Track', 'Robotics Cell'] },
    { name: 'Logistics Center', icon: '🚚', color: '#62c98a', stations: ['Sorting Hub', 'Fleet Yard', 'Route Office', 'Fuel Depot', 'Drone Pad', 'Control Tower'] },
    { name: 'Steel Mill', icon: '⚒️', color: '#f5c451', stations: ['Furnace', 'Rolling Mill', 'Casting Bay', 'Scrap Yard', 'Foundry', 'Output Yard'] },
  ],
  area5: [
    { name: 'Bank', icon: '🏦', color: '#7f9cf5', stations: ['Teller Counters', 'Vault', 'Loan Office', 'ATM Lobby', 'Advisory Desk', 'Corporate Vault'] },
    { name: 'Investment Firm', icon: '📈', color: '#62c98a', stations: ['Trading Desk', 'Research Room', 'Client Suite', 'Analyst Floor', 'Boardroom', 'Quant Lab'] },
    { name: 'Corporate Office', icon: '🏢', color: '#9fb0c9', stations: ['Reception', 'Open Office', 'Meeting Rooms', 'Executive Floor', 'Server Room', 'Innovation Lab'] },
    { name: 'Trading Center', icon: '💹', color: '#f5c451', stations: ['Order Desk', 'Market Floor', 'Clearing House', 'Data Wall', 'Broker Lounge', 'Risk Office'] },
    { name: 'Insurance House', icon: '📜', color: '#b085f5', stations: ['Claims Desk', 'Underwriting', 'Actuary Office', 'Client Lounge', 'Records Vault', 'Risk Lab'] },
  ],
  area6: [
    { name: 'Luxury Hotel', icon: '🌟', color: '#f5c451', stations: ['Grand Lobby', 'Deluxe Rooms', 'Spa', 'Fine Dining', 'Presidential Suite', 'Sky Pool'] },
    { name: 'Jewelry Store', icon: '💎', color: '#6fd8f5', stations: ['Display Cases', 'Appraisal Desk', 'Vault', 'Custom Workshop', 'Private Salon', 'Flagship Window'] },
    { name: 'Premium Retail', icon: '🛍️', color: '#d16bf0', stations: ['Showroom', 'Personal Styling', 'Checkout', 'VIP Lounge', 'Limited Collection', 'Concierge Desk'] },
    { name: 'High-End Restaurant', icon: '🥂', color: '#f2685f', stations: ["Chef's Kitchen", 'Tasting Room', 'Sommelier Bar', 'Private Dining', 'Rooftop Terrace', 'Pastry Atelier'] },
    { name: 'Yacht Club', icon: '⛵', color: '#62c98a', stations: ['Marina Dock', 'Clubhouse', 'Charter Desk', 'Crew Quarters', 'Deck Bar', 'Yacht Showroom'] },
  ],
  area7: [
    { name: 'Mega Mall', icon: '🏬', color: '#7f9cf5', stations: ['Atrium', 'Anchor Stores', 'Food Court', 'Cinema Wing', 'Luxury Wing', 'Rooftop Park'] },
    { name: 'Skyscraper', icon: '🏙️', color: '#9fb0c9', stations: ['Lobby', 'Office Floors', 'Observation Deck', 'Sky Lobby', 'Executive Suites', 'Helipad'] },
    { name: 'Global HQ', icon: '🌐', color: '#6fd8f5', stations: ['Command Center', 'Boardroom', 'Innovation Wing', 'Data Core', 'Ambassador Suite', 'World Stage'] },
    { name: 'Landmark Enterprise', icon: '🗼', color: '#f5c451', stations: ['Visitor Center', 'Main Hall', 'Exhibit Wing', 'Grand Terrace', "Founder's Office", 'Beacon Deck'] },
    { name: 'Media Studio', icon: '🎥', color: '#b085f5', stations: ['Sound Stage', 'Editing Suites', 'Newsroom', 'Broadcast Booth', 'Screening Room', 'Streaming Hub'] },
    { name: 'World Expo', icon: '🎡', color: '#62c98a', stations: ['Entry Pavilion', 'National Pavilions', 'Innovation Hall', 'Arena', 'Sky Ride', 'Closing Plaza'] },
  ],
});

const BRANCH_LABELS = ['', ' II', ' III', ' IV', ' V', ' VI'];

/**
 * Build the deterministic business instance list for a district.
 * Instance #0 is free (the starter choice in Area 1); later instances cost
 * progressively more, spreading ~60× from the first paid business to the last.
 */
export function buildBusinessList(district) {
  const templates = TEMPLATES[district.id] ?? [];
  const count = district.businessCount;
  const growth = Math.pow(60, 1 / Math.max(1, count - 1));
  return Array.from({ length: count }, (_, index) => {
    const template = templates[index % templates.length];
    const branch = Math.floor(index / templates.length);
    const id = `${district.id}-b${index + 1}`;
    return {
      id,
      districtId: district.id,
      index,
      templateId: template.name,
      name: template.name + (BRANCH_LABELS[branch] ?? ` #${branch + 1}`),
      icon: template.icon,
      color: template.color,
      stationNames: template.stations,
      // Index 0 is only free when it is the district's founding choice; opening
      // it later costs money like any other business.
      unlockCost: index === 0
        ? Math.round(1200 * district.costScale)
        : Math.round(4000 * district.costScale * Math.pow(growth, index - 1)),
      leaseBase: Math.round(GAME.leaseBasePerScale * district.costScale * (1 + 0.22 * index)),
    };
  });
}

/** Lazily-built cache of every business in the city (106 total). */
let allBusinessesCache = null;
export function allBusinesses() {
  if (!allBusinessesCache) {
    allBusinessesCache = DISTRICTS.flatMap((district) => buildBusinessList(district));
  }
  return allBusinessesCache;
}

export const BUSINESS_BY_ID = Object.freeze(
  Object.fromEntries(allBusinesses().map((business) => [business.id, business])),
);

/** Station numbers: cost and productivity grow steeply per slot. */
export function stationSpec(district, index) {
  return {
    id: `s${index + 1}`,
    baseCost: Math.round(60 * district.costScale * Math.pow(1.95, index)),
    baseProductivity: Number(Math.pow(2.2, index).toFixed(2)),
    unlockCost: 0,
    requiresPreviousUnits: index === 0 ? 0 : 1,
  };
}

export const RARITIES = Object.freeze([
  { id: 'common', label: 'Common', color: '#9fb0c9', bonus: 0.02, maxLevel: 20, weight: 65, premiumWeight: 35, fragments: 8 },
  { id: 'uncommon', label: 'Uncommon', color: '#62c98a', bonus: 0.05, maxLevel: 30, weight: 23, premiumWeight: 30, fragments: 15 },
  { id: 'rare', label: 'Rare', color: '#4f9cff', bonus: 0.1, maxLevel: 40, weight: 9, premiumWeight: 22, fragments: 30 },
  { id: 'epic', label: 'Epic', color: '#b085f5', bonus: 0.2, maxLevel: 50, weight: 2.5, premiumWeight: 10, fragments: 60 },
  { id: 'legendary', label: 'Legendary', color: '#f5c451', bonus: 0.35, maxLevel: 60, weight: 0.45, premiumWeight: 2.5, fragments: 120 },
  { id: 'mythic', label: 'Mythic', color: '#f2685f', bonus: 0.5, maxLevel: 75, weight: 0.05, premiumWeight: 0.5, fragments: 250 },
]);

export const RARITY_BY_ID = Object.freeze(Object.fromEntries(RARITIES.map((r) => [r.id, r])));

export const WORKER_ROLES = Object.freeze([
  'Manager', 'Cashier', 'Barista', 'Barber', 'Cook', 'Stocker', 'Mechanic', 'Technician',
  'Sales Associate', 'Security', 'Logistics Worker', 'Analyst', 'Concierge', 'Stylist',
  'Engineer', 'Broker', 'Curator', 'Supervisor',
]);

export const WORKER_PORTRAITS = Object.freeze([
  '🧑', '👩', '🧔', '👱', '👩‍🦰', '🧑‍🦱', '👨‍🦳', '👩‍🦳', '🧑‍🎤', '👷',
  '🧑‍🍳', '👨‍💼', '👩‍💼', '🧑‍🔧', '👩‍🎨', '🧑‍🚀',
]);

const FIRST_NAMES = ['Ava', 'Milo', 'Nora', 'Theo', 'Iris', 'Kai', 'Lena', 'Omar', 'Ruby', 'Finn', 'Zoe', 'Ezra', 'Maya', 'Leo', 'Nina', 'Hugo', 'Cleo', 'Arlo', 'Sasha', 'Dante', 'Priya', 'Mateo', 'Yuki', 'Amara', 'Jonas', 'Elif', 'Ravi', 'Tess', 'Noel', 'Ines'];
const LAST_NAMES = ['Vale', 'Okafor', 'Reyes', 'Kim', 'Novak', 'Silva', 'Haddad', 'Moreau', 'Park', 'Ivanov', 'Costa', 'Nakamura', 'Adeyemi', 'Bauer', 'Rossi', 'Lund', 'Fischer', 'Duarte', 'Khan', 'Mensah', 'Petrov', 'Chen', 'Alvarez', 'Nyberg', 'Bianchi'];

export function workerName(seed) {
  const a = FIRST_NAMES[Math.floor(seed * FIRST_NAMES.length) % FIRST_NAMES.length];
  const b = LAST_NAMES[Math.floor(seed * 997 * LAST_NAMES.length) % LAST_NAMES.length];
  return `${a} ${b}`;
}

/**
 * Named characters per rarity. Drawing the same character again is a duplicate
 * and converts to fragments, which is what makes levelling a long-term goal.
 */
export const CHARACTER_GROUPS = Object.freeze({
  common: [
    { id: 'ava-vale', name: 'Ava Vale', portrait: '👩', role: 'Cashier' },
    { id: 'milo-reyes', name: 'Milo Reyes', portrait: '🧑', role: 'Stocker' },
    { id: 'nora-kim', name: 'Nora Kim', portrait: '👱', role: 'Barista' },
    { id: 'theo-novak', name: 'Theo Novak', portrait: '🧑‍🍳', role: 'Cook' },
    { id: 'iris-park', name: 'Iris Park', portrait: '👩‍🦰', role: 'Sales Associate' },
    { id: 'kai-mensah', name: 'Kai Mensah', portrait: '🧑‍🦱', role: 'Security' },
    { id: 'lena-costa', name: 'Lena Costa', portrait: '👩‍🎨', role: 'Stylist' },
    { id: 'omar-haddad', name: 'Omar Haddad', portrait: '🧑‍🔧', role: 'Technician' },
  ],
  uncommon: [
    { id: 'priya-khan', name: 'Priya Khan', portrait: '👩‍💼', role: 'Manager' },
    { id: 'mateo-silva', name: 'Mateo Silva', portrait: '🧑‍🍳', role: 'Cook' },
    { id: 'yuki-nakamura', name: 'Yuki Nakamura', portrait: '🧔', role: 'Barista' },
    { id: 'amara-okafor', name: 'Amara Okafor', portrait: '👷', role: 'Logistics Worker' },
    { id: 'jonas-lund', name: 'Jonas Lund', portrait: '🧑‍🦳', role: 'Mechanic' },
    { id: 'elif-bauer', name: 'Elif Bauer', portrait: '👱', role: 'Analyst' },
  ],
  rare: [
    { id: 'ravi-chen', name: 'Ravi Chen', portrait: '👨‍💼', role: 'Supervisor' },
    { id: 'tess-moreau', name: 'Tess Moreau', portrait: '👩‍🎤', role: 'Concierge' },
    { id: 'dante-rossi', name: 'Dante Rossi', portrait: '🧔', role: 'Chef de Partie' },
    { id: 'sasha-ivanov', name: 'Sasha Ivanov', portrait: '🧑‍🚀', role: 'Engineer' },
    { id: 'cleo-duarte', name: 'Cleo Duarte', portrait: '👩‍🦱', role: 'Buyer' },
  ],
  epic: [
    { id: 'ezra-fischer', name: 'Ezra Fischer', portrait: '👨‍💼', role: 'Operations Lead' },
    { id: 'maya-alvarez', name: 'Maya Alvarez', portrait: '👩‍💼', role: 'Head of Sales' },
    { id: 'arlo-petrov', name: 'Arlo Petrov', portrait: '🧑‍🔧', role: 'Chief Mechanic' },
    { id: 'nina-bianchi', name: 'Nina Bianchi', portrait: '👩‍🎨', role: 'Creative Director' },
  ],
  legendary: [
    { id: 'hugo-nyberg', name: 'Hugo Nyberg', portrait: '🧑‍💼', role: 'District Director' },
    { id: 'zoe-adeyemi', name: 'Zoe Adeyemi', portrait: '👩‍💼', role: 'Star Manager' },
    { id: 'finn-moreau', name: 'Finn Moreau', portrait: '👨‍🍳', role: 'Master Chef' },
  ],
  mythic: [
    { id: 'victor-sol', name: 'Victor Sol', portrait: '🦸', role: 'City Legend' },
    { id: 'celeste-lune', name: 'Celeste Lune', portrait: '🧝', role: 'Empire Icon' },
  ],
});

export const CHARACTER_BY_ID = Object.freeze(
  Object.fromEntries(Object.values(CHARACTER_GROUPS).flat().map((character) => [character.id, character])),
);

/** Role specialties. Roles match business categories; they do not alter output. */
const SYNERGY_DEFS = [
  {
    id: 'food',
    label: 'Food & Dining',
    color: '#e8a45c',
    roles: ['Barista', 'Cook', 'Chef de Partie', 'Master Chef'],
    templates: ['Cafe', 'Restaurant', 'High-End Restaurant'],
  },
  {
    id: 'retail',
    label: 'Retail & Services',
    color: '#7f9cf5',
    roles: ['Cashier', 'Stocker', 'Sales Associate', 'Stylist', 'Buyer', 'Head of Sales'],
    templates: ['Convenience Store', 'Clothing Store', 'Barber Shop', 'Jewelry Store', 'Premium Retail', 'Mega Mall'],
  },
  {
    id: 'hospitality',
    label: 'Hospitality',
    color: '#f5c451',
    roles: ['Concierge', 'Manager', 'Supervisor'],
    templates: ['Hotel', 'Luxury Hotel', 'Yacht Club', 'Luxury Lounge'],
  },
  {
    id: 'industrial',
    label: 'Industrial',
    color: '#9fb0c9',
    roles: ['Mechanic', 'Technician', 'Logistics Worker', 'Engineer', 'Chief Mechanic', 'Operations Lead'],
    templates: ['Factory', 'Warehouse', 'Auto Plant', 'Logistics Center', 'Steel Mill'],
  },
  {
    id: 'finance',
    label: 'Finance',
    color: '#62c98a',
    roles: ['Analyst', 'Broker'],
    templates: ['Bank', 'Investment Firm', 'Corporate Office', 'Trading Center', 'Insurance House'],
  },
  {
    id: 'entertainment',
    label: 'Entertainment',
    color: '#d16bf0',
    roles: ['Security', 'Creative Director'],
    templates: ['Arcade', 'Nightclub', 'Concert Hall', 'Theater', 'Entertainment Complex', 'Cinema', 'Gym'],
  },
  {
    id: 'executive',
    label: 'Executive',
    color: '#b58cff',
    roles: ['District Director', 'Star Manager', 'City Legend', 'Empire Icon'],
    templates: ['Skyscraper', 'Global HQ', 'Landmark Enterprise', 'Media Studio', 'World Expo'],
  },
];

export const WORKER_SYNERGIES = Object.freeze(
  Object.fromEntries(SYNERGY_DEFS.map((definition) => [definition.id, Object.freeze(definition)])),
);
export const SYNERGY_BY_ROLE = Object.freeze(
  Object.fromEntries(SYNERGY_DEFS.flatMap((definition) => definition.roles.map((role) => [role, WORKER_SYNERGIES[definition.id]]))),
);
export const SYNERGY_BY_BUSINESS = Object.freeze(
  Object.fromEntries(SYNERGY_DEFS.flatMap((definition) => definition.templates.map((template) => [template, WORKER_SYNERGIES[definition.id]]))),
);

/** Draw pools: standard uses the district currency, premium uses Gems. */
export const STANDARD_ODDS = RARITIES.map((r) => ({ id: r.id, weight: r.weight }));
export const PREMIUM_ODDS = RARITIES.map((r) => ({ id: r.id, weight: r.premiumWeight }));

export const DRAW_MODES = Object.freeze({
  single: { id: 'single', label: 'Single', count: 1, costMultiplier: 1, pityWeight: 1, guarantee: null },
  ten: { id: 'ten', label: '10× Draw', count: 10, costMultiplier: 1, pityWeight: 1, guarantee: { rarity: 'rare', minCount: 1 } },
  premium: { id: 'premium', label: 'Premium 5×', count: 5, costMultiplier: 1, pityWeight: 1, guarantee: { rarity: 'epic', minCount: 1 } },
});

export const PITY = Object.freeze({
  legendaryAfter: 60,
  legendarySoft: 40,
  epicAfter: 30,
});

/**
 * Toolkit configuration. Every module call passes this, so the reference
 * modules stay untouched while the game gets its own tuning.
 */
const TOOLKIT_OVERRIDES = {
  economy: { startingBalance: 0, currency: { code: 'CASH', symbol: '$', decimals: 0 } },
  business: {
    costGrowth: 1.95,
    rounding: 'ceil',
    minCost: 1,
    maxUnitsPerStation: 1,
    upgradeBonusPerLevel: 0.18,
    upgradeCostGrowth: 1.55,
  },
  lease: {
    periodMs: GAME.weekMs,
    graceMs: GAME.weekMs * GAME.graceWeeks,
    penaltyRate: 0.05,
    maxPenaltyRate: 0.2,
    maxMissedPeriods: 12,
  },
  ownership: { stationRatio: 0.75, priceMultiplier: 8, priceExponent: 1.2, useDistrictTier: true },
  workers: {
    rarities: RARITIES.map((rarity) => ({
      id: rarity.id,
      label: rarity.label,
      weight: rarity.weight,
      bonus: rarity.bonus,
      maxLevel: rarity.maxLevel,
      upgradeCostBase: 200,
      upgradeCostGrowth: 1.4,
    })),
    defaultSlots: GAME.baseWorkerSlots,
    levelBonusStep: 0.04,
    duplicateRefundRatio: 0.25,
  },
  draws: {
    modes: DRAW_MODES,
    pity: {
      targetRarity: 'legendary',
      softStart: PITY.legendarySoft,
      hardPity: PITY.legendaryAfter,
      increment: 0.12,
      resetOn: ['legendary', 'mythic'],
    },
    oddsTolerance: 1e-6,
  },
  districts: {
    baseBusinesses: 3,
    businessGrowth: 1.35,
    businessStep: 2,
    unlockCostBase: 100000,
    unlockCostGrowth: 5.5,
    incomeMultiplier: 25,
  },
  idle: { tickMs: GAME.tickMs, maxCatchUpMs: GAME.offlineCapMs },
  offline: { capMs: GAME.offlineCapMs, efficiency: GAME.offlineEfficiency, minMs: 60 * 1000 },
  save: { version: GAME.saveVersion, key: GAME.saveKey, autoSaveMs: GAME.autosaveMs },
};

/**
 * Rebuilt after a remote tuning change so the toolkit's offline calculator
 * sees the new cap: those two fields are read again from the live `GAME`.
 */
function buildToolkitConfig() {
  return createConfig({
    ...TOOLKIT_OVERRIDES,
    idle: { ...TOOLKIT_OVERRIDES.idle, maxCatchUpMs: GAME.offlineCapMs },
    offline: { ...TOOLKIT_OVERRIDES.offline, capMs: GAME.offlineCapMs },
  });
}

/**
 * Read by every caller through this live binding, so `applyEconomyConfig`
 * replaces the object instead of editing a frozen copy.
 */
export let TOOLKIT_CONFIG = buildToolkitConfig();

/** Customer / staff ambience counts per interior. */
export const INTERIOR = Object.freeze({
  customersPerStation: 1.4,
  maxCustomers: 9,
  staffSpeed: 0.6,
});

export function formatNumber(value, decimals = 0) {
  const number = Number(value) || 0;
  const abs = Math.abs(number);
  if (abs < 1000) return decimals ? number.toFixed(decimals) : String(Math.floor(number));
  const units = [
    { v: 1e30, s: 'No' },
    { v: 1e27, s: 'Oc' },
    { v: 1e24, s: 'Sp' },
    { v: 1e21, s: 'Sx' },
    { v: 1e18, s: 'Qi' },
    { v: 1e15, s: 'Qa' },
    { v: 1e12, s: 'T' },
    { v: 1e9, s: 'B' },
    { v: 1e6, s: 'M' },
    { v: 1e3, s: 'K' },
  ];
  for (const unit of units) {
    if (abs >= unit.v) {
      const scaled = number / unit.v;
      return `${scaled >= 100 ? scaled.toFixed(0) : scaled.toFixed(scaled >= 10 ? 1 : 2)}${unit.s}`;
    }
  }
  return String(number);
}

export function currencyLabel(id) {
  return CURRENCIES[id] ?? CURRENCIES.cash;
}

/** Live supply-chain tuning after `game_config.supply_chain_routes`. */
const LIVE_SUPPLY_CHAIN = { ...SUPPLY_CHAIN_DEFAULTS };

export function supplyChainConfig() {
  return { ...LIVE_SUPPLY_CHAIN };
}

export function normalizeSupplyChainConfig(value) {
  const config = {};
  const source = configObject(value);
  if (!source) return config;
  const enabled = configBoolean(source.enabled);
  if (enabled !== undefined) config.enabled = enabled;
  const baseBonus = configNumber(source.baseBonusPct ?? source.base_bonus_pct);
  if (baseBonus !== undefined && baseBonus >= 0) config.baseBonusPct = Math.min(500, baseBonus);
  const tierBonus = configNumber(source.bonusPerTierPct ?? source.bonus_per_tier_pct);
  if (tierBonus !== undefined && tierBonus >= 0) config.bonusPerTierPct = Math.min(100, tierBonus);
  const maxTier = configNumber(source.maxTier ?? source.max_tier);
  if (maxTier !== undefined && maxTier >= 1) config.maxTier = Math.min(5, Math.floor(maxTier));
  const contractMinutes = configNumber(source.contractMinutesRequired ?? source.contract_minutes_required);
  if (contractMinutes !== undefined && contractMinutes >= 1) config.contractMinutesRequired = Math.min(10_080, contractMinutes);
  const gemReward = configNumber(source.contractGemReward ?? source.contract_gem_reward);
  if (gemReward !== undefined && gemReward >= 0) config.contractGemReward = Math.min(10_000, Math.floor(gemReward));
  return config;
}

/** Merge the `supply_chain_routes` row and its individual tuning rows. */
export function supplyChainFromRows(rows) {
  const config = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object' || !row.key) continue;
    if (row.key === 'supply_chain_routes') {
      Object.assign(config, normalizeSupplyChainConfig(row.value));
      continue;
    }
    const key = String(row.key);
    if (!key.startsWith('supply_chain_')) continue;
    const field = key.slice('supply_chain_'.length);
    Object.assign(config, normalizeSupplyChainConfig({ [field]: row.value }));
  }
  return config;
}

export function applySupplyChainConfig(value) {
  const values = normalizeSupplyChainConfig(value);
  for (const key of ['enabled', 'baseBonusPct', 'bonusPerTierPct', 'maxTier', 'contractMinutesRequired', 'contractGemReward']) {
    if (values[key] !== undefined) LIVE_SUPPLY_CHAIN[key] = values[key];
  }
  return supplyChainConfig();
}
