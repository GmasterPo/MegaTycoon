/**
 * Business stations: the production units a player buys inside a business.
 *
 * A station type describes what can be bought; a station state records what the
 * player owns. Purchases use the shared scaling module, so the same curve and
 * rounding rules price every station in every game.
 */

import { DEFAULT_CONFIG } from '../config.js';
import { exponentialCost, maxAffordable, totalCost, upgradeCost } from '../economy/scaling.js';

/**
 * Normalise a station type definition.
 *
 * @param {object} def
 * @param {string} def.id unique id, e.g. 'grill'
 * @param {string} def.name display name
 * @param {number} def.baseCost cost of the first unit
 * @param {number} [def.costGrowth] per-unit cost multiplier
 * @param {number} def.baseProductivity productivity per purchased unit
 * @param {string} [def.unit] label for the productivity unit ('burgers/sec')
 * @param {number} [def.requiresPreviousUnits=1] units of the previous station needed to unlock
 * @param {number} [def.unlockCost=0] one-off cost to unlock this station
 * @param {number} [def.maxUnits]
 * @returns {Readonly<object>}
 */
export function defineStationType(def = {}) {
  if (!def.id) throw new Error('station type requires an id');
  const baseCost = Math.max(0, Number(def.baseCost ?? 10) || 0);
  return Object.freeze({
    id: String(def.id),
    name: def.name ?? String(def.id),
    description: def.description ?? '',
    baseCost,
    costGrowth: Math.max(1, Number(def.costGrowth ?? DEFAULT_CONFIG.business.costGrowth) || 1),
    baseProductivity: Math.max(0, Number(def.baseProductivity ?? 1) || 0),
    productivityUnit: def.productivityUnit ?? 'units/sec',
    unlockCost: Math.max(0, Number(def.unlockCost ?? 0) || 0),
    requiresPreviousUnits: Math.max(0, Number(def.requiresPreviousUnits ?? 1) || 0),
    maxUnits: def.maxUnits ?? DEFAULT_CONFIG.business.maxUnitsPerStation,
    tags: [...(def.tags ?? [])],
  });
}

/** Create a station state for a station type. */
export function createStation(type, overrides = {}) {
  const stationType = type.id ? type : defineStationType(type);
  return {
    typeId: stationType.id,
    units: Math.max(0, Math.floor(Number(overrides.units ?? 0) || 0)),
    upgrades: Math.max(0, Math.floor(Number(overrides.upgrades ?? 0) || 0)),
    totalProduced: Math.max(0, Number(overrides.totalProduced ?? 0) || 0),
    unlockedAt: overrides.unlockedAt ?? null,
  };
}

/** Build one station state per type, in the order the types are declared. */
export function createStations(types = []) {
  return types.map((type) => createStation(type));
}

/** Index of a station type inside a type list, or -1. */
export function stationIndex(types, typeId) {
  return types.findIndex((type) => type.id === typeId);
}

/** Find the state and definition for a station id. */
export function resolveStation(stations, types, typeId) {
  const index = stationIndex(types, typeId);
  if (index === -1) return { index: -1, type: null, station: null };
  return { index, type: types[index], station: stations[index] };
}

/**
 * Unlock state for a station, driven by the previous station in the list.
 *
 * @returns {{unlocked: boolean, reason?: string, requires?: number, previousUnits?: number, unlockCost?: number}}
 */
export function unlockState(stations, types, typeId) {
  const { index, type, station } = resolveStation(stations, types, typeId);
  if (!type || !station) return { unlocked: false, reason: 'unknown-station' };
  if (index === 0) return { unlocked: true, requires: 0, previousUnits: 0, unlockCost: type.unlockCost };
  if (station.unlockedAt) return { unlocked: true, requires: type.requiresPreviousUnits, previousUnits: stations[index - 1].units, unlockCost: type.unlockCost };

  const previousUnits = stations[index - 1]?.units ?? 0;
  const unlocked = previousUnits >= type.requiresPreviousUnits;
  return {
    unlocked,
    reason: unlocked ? undefined : 'requires-previous-station',
    requires: type.requiresPreviousUnits,
    previousUnits,
    unlockCost: type.unlockCost,
    previousTypeId: types[index - 1]?.id,
  };
}

/** Convenience boolean wrapper around `unlockState`. */
export function isStationUnlocked(stations, types, typeId) {
  return unlockState(stations, types, typeId).unlocked;
}

/**
 * Pay the optional one-off unlock cost for a station.
 * Stations with `unlockCost === 0` unlock for free once their requirement is met.
 */
export function unlockStation({ stations, types, typeId, wallet, now = Date.now(), config = DEFAULT_CONFIG }) {
  const { index, type } = resolveStation(stations, types, typeId);
  if (!type) return { ok: false, reason: 'unknown-station', stations, wallet };
  const state = unlockState(stations, types, typeId);
  if (!state.unlocked) return { ok: false, reason: state.reason, stations, wallet };
  if (stations[index].unlockedAt) return { ok: false, reason: 'already-unlocked', stations, wallet };

  let nextWallet = wallet;
  let spent = 0;
  if (type.unlockCost > 0 && wallet) {
    if (wallet.balance < type.unlockCost) return { ok: false, reason: 'insufficient-funds', stations, wallet, cost: type.unlockCost };
    nextWallet = { ...wallet, balance: wallet.balance - type.unlockCost };
    spent = type.unlockCost;
  }

  const nextStations = stations.map((station, position) =>
    position === index ? { ...station, unlockedAt: now, units: Math.max(1, station.units) } : station,
  );
  return { ok: true, stations: nextStations, wallet: nextWallet, spent, cost: type.unlockCost };
}

/** Cost of the next unit of a station. */
export function nextUnitCost(stations, types, typeId, config = DEFAULT_CONFIG) {
  const { type, station } = resolveStation(stations, types, typeId);
  if (!type) return Infinity;
  return exponentialCost({
    base: type.baseCost,
    growth: type.costGrowth,
    owned: station.units,
    rounding: config.business.rounding,
    minCost: config.business.minCost,
  });
}

/** What `count` units of a station cost right now. */
export function unitsCost(stations, types, typeId, count = 1, config = DEFAULT_CONFIG) {
  const { type, station } = resolveStation(stations, types, typeId);
  if (!type) return Infinity;
  return totalCost({
    base: type.baseCost,
    growth: type.costGrowth,
    from: station.units,
    count,
    rounding: config.business.rounding,
    minCost: config.business.minCost,
  });
}

/**
 * Buy `count` units of a station. Returns new station state and the exact
 * amount owed so the caller can debit a wallet (see `buyUnitsWithWallet`).
 */
export function buyUnits({ stations, types, typeId, count = 1, config = DEFAULT_CONFIG }) {
  const { index, type, station } = resolveStation(stations, types, typeId);
  if (!type) return { ok: false, reason: 'unknown-station', stations };
  const unlocked = unlockState(stations, types, typeId);
  if (!unlocked.unlocked) return { ok: false, reason: unlocked.reason ?? 'locked', stations };

  const requested = Math.max(0, Math.floor(Number(count) || 0));
  if (requested === 0) return { ok: false, reason: 'count-not-positive', stations };

  const room = Math.max(0, type.maxUnits - station.units);
  if (room === 0) return { ok: false, reason: 'station-at-max-units', stations, maxUnits: type.maxUnits };
  const purchased = Math.min(requested, room);

  const cost = unitsCost(stations, types, typeId, purchased, config);
  const nextStations = stations.map((current, position) =>
    position === index ? { ...current, units: current.units + purchased, unlockedAt: current.unlockedAt ?? Date.now() } : current,
  );
  return { ok: true, stations: nextStations, count: purchased, cost, capped: purchased < requested };
}

/** Buy as many units as the wallet can afford. */
export function buyUnitsWithWallet({ stations, types, typeId, wallet, count, now = Date.now(), config = DEFAULT_CONFIG }) {
  let affordable = maxAffordable({
    base: resolveStation(stations, types, typeId).type?.baseCost ?? Infinity,
    growth: resolveStation(stations, types, typeId).type?.costGrowth ?? 1,
    owned: resolveStation(stations, types, typeId).station?.units ?? 0,
    budget: wallet?.balance ?? 0,
    rounding: config.business.rounding,
    minCost: config.business.minCost,
  });
  if (Number.isFinite(count)) affordable = Math.min(affordable, Math.max(0, Math.floor(count)));
  if (affordable === 0) return { ok: false, reason: 'insufficient-funds', stations, wallet, cost: nextUnitCost(stations, types, typeId, config) };

  const purchase = buyUnits({ stations, types, typeId, count: affordable, config });
  if (!purchase.ok) return { ...purchase, wallet };

  const balance = wallet.balance - purchase.cost;
  if (balance < 0) return { ok: false, reason: 'insufficient-funds', stations, wallet };
  return {
    ok: true,
    stations: purchase.stations.map((station, index) =>
      station.units > stations[index].units && !station.unlockedAt ? { ...station, unlockedAt: now } : station,
    ),
    wallet: { ...wallet, balance },
    count: purchase.count,
    cost: purchase.cost,
  };
}

/** Cost of the next productivity upgrade for a station. */
export function stationUpgradeCost(stations, types, typeId, config = DEFAULT_CONFIG) {
  const { type, station } = resolveStation(stations, types, typeId);
  if (!type || station.units === 0) return Infinity;
  return upgradeCost({
    base: type.baseCost * 2,
    growth: config.business.upgradeCostGrowth,
    level: station.upgrades,
    rounding: config.business.rounding,
    minCost: config.business.minCost,
  });
}

/** Buy one productivity upgrade, which multiplies the station's output. */
export function upgradeStation({ stations, types, typeId, wallet, now = Date.now(), config = DEFAULT_CONFIG }) {
  const { index, type, station } = resolveStation(stations, types, typeId);
  if (!type || station.units === 0) return { ok: false, reason: 'station-not-built', stations, wallet };
  const cost = stationUpgradeCost(stations, types, typeId, config);
  if (wallet && wallet.balance < cost) return { ok: false, reason: 'insufficient-funds', stations, wallet, cost };

  const nextStations = stations.map((current, position) =>
    position === index ? { ...current, upgrades: current.upgrades + 1 } : current,
  );
  return {
    ok: true,
    stations: nextStations,
    wallet: wallet ? { ...wallet, balance: wallet.balance - cost } : wallet,
    cost,
    level: station.upgrades + 1,
  };
}

/**
 * Productivity of one station.
 *
 * productivity = baseProductivity
 *              * units
 *              * (1 + upgrades * upgradeBonusPerLevel)
 *              * (1 + workerBonus)
 *              * product(multipliers)
 */
export function stationProductivity(station, type, options = {}) {
  const config = options.config ?? DEFAULT_CONFIG;
  const workerBonus = Number(options.workerBonus ?? 0) || 0;
  const multipliers = options.multipliers ?? [];
  if (!station || !type || station.units === 0) return 0;

  const upgradeMultiplier = 1 + station.upgrades * config.business.upgradeBonusPerLevel;
  const multiplierProduct = multipliers.reduce((product, value) => product * (Number(value) || 1), 1);
  return type.baseProductivity * station.units * upgradeMultiplier * (1 + workerBonus) * multiplierProduct;
}

/**
 * Total productivity for a business, with a per-station breakdown for the UI.
 *
 * @returns {{total: number, byStation: Array<{typeId: string, units: number, productivity: number}>}}
 */
export function businessProductivity(stations, types, options = {}) {
  const byStation = stations.map((station) => {
    const type = types.find((candidate) => candidate.id === station.typeId);
    return {
      typeId: station.typeId,
      name: type?.name ?? station.typeId,
      units: station.units,
      productivity: stationProductivity(station, type, options),
    };
  });
  return { total: byStation.reduce((sum, entry) => sum + entry.productivity, 0), byStation };
}

/**
 * Advance productivity tracking for a station (used for stats screens and for
 * milestone checks such as "produced 10k units").
 */
export function recordProduction(station, productivityPerSecond, elapsedMs) {
  const produced = Math.max(0, Number(productivityPerSecond) || 0) * Math.max(0, Number(elapsedMs) || 0) / 1000;
  return { ...station, totalProduced: station.totalProduced + produced };
}

/** Count station types that have at least one unit — the ownership progress metric. */
export function purchasedStationCount(stations) {
  return stations.filter((station) => station.units > 0).length;
}
