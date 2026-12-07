/**
 * World map + city switching + global prestige reset.
 *
 * The root state is always the city currently being played. Leaving a city
 * captures its businesses, workers, leases, crises, wallets and local financial
 * records into `state.world.cities[id].snapshot`; entering another restores that
 * snapshot or creates a fresh template. Permanent meta (city unlocks, prestige,
 * bunkers, Gems) lives only on `state.world` / `state.bunkers`.
 */

import { CITIES, CITY_BY_ID, FIRST_CITY_ID, PRESTIGE, activeCity, cityById, prestigeRequirement } from '../data/world.js';
import {
  applyActiveCityCurrency,
  citiesAtPrestige,
  cityUnlocked,
  nextCity,
  prestigeIncomeFactor,
  prestigeInfo,
  syncCityUnlocks,
} from './meta.js';
import {
  captureCitySnapshot,
  createCitySnapshot,
  restoreCitySnapshot,
} from './state.js';
import { activeCitySummary, districtSummary, incomeByCurrency, isOperational, incomeOf } from './business.js';
import { BUSINESS_BY_ID, DISTRICT_BY_ID } from '../data/config.js';
import { repairDamage } from './idleEvents.js';
import { insuranceCoverage } from './incidentSupport.js';
import { syncBunkerUnlocks } from './bunkers.js';
import { accrueInactiveCities } from './progression.js';

export { activeCitySummary };

/** Snapshot + compact map summary for the city being left. */
export function captureActiveCity(state, now = Date.now()) {
  const id = state.world?.activeCityId;
  const record = state.world?.cities?.[id];
  if (!record) return null;
  record.snapshot = captureCitySnapshot(state);
  record.summary = activeCitySummary(state, now);
  record.lastPlayedAt = now;
  // A new absence starts from zero; away totals belong to inactive cities only.
  record.away = null;
  return record;
}

/** Ensure every city record and active currency are present after load. */
export function ensureWorld(state, now = Date.now()) {
  if (!state.world) return null;
  for (const city of CITIES) {
    if (!state.world.cities[city.id]) {
      state.world.cities[city.id] = {
        id: city.id,
        unlocked: city.number === 1,
        unlockedAt: city.number === 1 ? now : null,
        snapshot: null,
        lastPlayedAt: null,
        summary: null,
        away: null,
        manager: { tier: 0, hiredAt: null, updatedAt: null },
      };
    }
    if (state.world.cities[city.id].away === undefined) state.world.cities[city.id].away = null;
    if (!state.world.cities[city.id].manager) state.world.cities[city.id].manager = { tier: 0, hiredAt: null, updatedAt: null };
  }
  if (!state.world.trade || typeof state.world.trade !== 'object') state.world.trade = { routes: [] };
  if (!Array.isArray(state.world.trade.routes)) state.world.trade.routes = [];
  const activeRecord = state.world.cities[state.world.activeCityId];
  if (activeRecord) activeRecord.away = null;
  syncCityUnlocks(state, now);
  syncBunkerUnlocks(state, now);
  applyActiveCityCurrency(state);
  return state.world;
}

/** Compact operational status used by map cards, filters and the attention queue. */
export function cityAttention(state, cityId, now = Date.now()) {
  const city = CITY_BY_ID[cityId];
  if (!city) return null;
  const record = state.world?.cities?.[cityId];
  const active = state.world?.activeCityId === cityId;
  const businesses = active ? state.businesses : record?.snapshot?.businesses;
  const list = Object.values(businesses ?? {});
  const strikes = list.filter((business) => business.strike?.status === 'active').length;
  const foreclosures = list.filter((business) => business.leaseCrisis?.status === 'active').length;
  const destroyed = list.filter((business) => business.destruction?.status === 'destroyed').length;
  const damaged = list.filter((business) => business.damage?.status === 'damaged').length;
  const idle = active ? state.crisis?.idle : record?.snapshot?.crisis?.idle;
  const isLive = (event) => event?.status === 'active' && Number(event.endsAt) > now;
  const weather = isLive(idle?.weather) ? idle.weather : null;
  const kaiju = isLive(idle?.kaiju) ? idle.kaiju : null;
  const away = Math.max(0, Math.floor(Number(record?.away?.amount) || 0));
  const managerTier = Math.max(0, Math.min(2, Math.floor(Number(record?.manager?.tier) || 0)));
  // Live incidents are attention too. Counting them here keeps the world
  // summary, the filter and each city's badge on the same rows.
  const incidents = (weather ? 1 : 0) + (kaiju ? 1 : 0);
  const needsAttention = strikes + foreclosures + destroyed + damaged + incidents;
  const label = strikes ? 'Strike' : kaiju ? 'Kaiju' : foreclosures ? 'Foreclosure' : weather ? 'Weather' : destroyed ? 'Rebuild' : damaged ? 'Damage' : away > 0 ? 'Away' : managerTier ? 'Managed' : null;
  return {
    cityId,
    active,
    enabled: Boolean(record?.unlocked),
    strikes,
    foreclosures,
    destroyed,
    damaged,
    weather,
    kaiju,
    incidents,
    needsAttention,
    away,
    awayCurrency: record?.away?.currency ?? city.currency,
    managerTier,
    label,
  };
}

export function worldAttention(state, now = Date.now()) {
  const rows = CITIES.map((city) => cityAttention(state, city.id, now)).filter((entry) => entry?.enabled);
  return {
    cities: rows.length,
    awayCities: rows.filter((entry) => entry.away > 0).length,
    awayPrimary: rows.reduce((sum, entry) => sum + (entry.awayCurrency === (CITY_BY_ID[state.world?.activeCityId]?.currency ?? 'cash') ? entry.away : 0), 0),
    needsAttention: rows.reduce((sum, entry) => sum + entry.needsAttention, 0),
    damaged: rows.reduce((sum, entry) => sum + entry.damaged, 0),
    incidents: rows.reduce((sum, entry) => sum + entry.incidents, 0),
    managed: rows.filter((entry) => entry.managerTier > 0).length,
    rows,
  };
}

/** City metadata and progress toward its prestige gate. */
export function cityOverview(state, cityId, now = Date.now()) {
  const city = cityById(cityId);
  if (!city) return null;
  const record = state.world?.cities?.[city.id];
  const active = state.world?.activeCityId === city.id;
  const summary = active ? activeCitySummary(state, now) : record?.summary ?? null;
  return {
    city,
    record,
    unlocked: Boolean(record?.unlocked),
    active,
    requirement: city.prestigeRequirement,
    summary,
    cooldown: 0,
  };
}

/**
 * Travel to an unlocked city. The current city is captured first, so nothing
 * local to it can leak into the destination.
 */
export function switchCity(state, cityId, now = Date.now()) {
  const target = cityById(cityId);
  if (!target) return { ok: false, reason: 'unknown-city' };
  if (!cityUnlocked(state, cityId)) return { ok: false, reason: 'city-locked', requirement: target.prestigeRequirement };
  if (state.world.activeCityId === cityId) return { ok: true, unchanged: true, city: target };

  // The city being entered has been idle while the player was elsewhere. Pay
  // its bounded catch-up before restoring, so its wallet and summary are current.
  accrueInactiveCities(state, now, { force: true, cityId });
  captureActiveCity(state, now);
  state.world.gemBalance = Math.max(0, Number(state.wallets?.gems?.balance) || 0);
  const record = state.world.cities[cityId];
  if (!record.snapshot) record.snapshot = createCitySnapshot(cityId, now);
  // Entering consumes the away indicator; the wallet itself already has the money.
  record.away = null;
  state.world.activeCityId = cityId;
  restoreCitySnapshot(state, record.snapshot);
  state.cityCurrency = target.currency;
  applyActiveCityCurrency(state);
  state.districts.area1.currency = target.currency;
  state.currentDistrictId = state.districts[state.currentDistrictId]?.unlocked ? state.currentDistrictId : 'area1';
  record.lastPlayedAt = now;
  return { ok: true, city: target, record };
}

/**
 * Damaged businesses in any unlocked city, with the repair price in the
 * currency each bill was recorded in. The inactive city's own wallet pays,
 * so repairing from the World Map never reaches into the active city's cash.
 */
export function cityDamageReport(state, cityId = state.world?.activeCityId, now = Date.now()) {
  const city = CITY_BY_ID[cityId];
  const record = state.world?.cities?.[cityId];
  if (!city || !record?.unlocked) return null;
  const active = state.world.activeCityId === cityId;
  const businesses = active ? state.businesses : record.snapshot?.businesses;
  const wallets = active ? state.wallets : record.snapshot?.wallets;
  const rows = Object.values(businesses ?? {})
    .filter((business) => business.damage?.status === 'damaged')
    .map((business) => {
      const damage = business.damage;
      const currency = typeof damage.currency === 'string' ? damage.currency : city.currency;
      const coverage = insuranceCoverage(state, cityId, business.districtId, now);
      const repairCost = Math.max(0, Number(damage.repairCost) || 0);
      const payable = coverage > 0
        ? Math.min(repairCost, Math.max(1, Math.round(repairCost * (1 - coverage))))
        : repairCost;
      const balance = Math.max(0, Number(wallets?.[currency]?.balance) || 0);
      return {
        businessId: business.id,
        name: BUSINESS_BY_ID[business.id]?.name ?? business.id,
        districtId: business.districtId,
        districtName: DISTRICT_BY_ID[business.districtId]?.name ?? business.districtId,
        kind: damage.kind,
        label: damage.label,
        icon: damage.icon,
        penalty: Math.max(0, Math.min(0.95, Number(damage.penalty) || 0)),
        repairCost,
        payable,
        coverage,
        currency,
        balance,
        affordable: balance >= payable,
      };
    });
  return {
    city,
    cityId,
    record,
    active,
    /** Number of damaged businesses whose district policy absorbs part of the bill. */
    covered: rows.filter((row) => row.coverage > 0).length,
    currency: city.currency,
    rows,
    totalPayable: rows.reduce((sum, row) => sum + row.payable, 0),
  };
}

/**
 * Repair one damaged business in any unlocked city. The active city delegates
 * to the normal repair path; an inactive city is repaired inside its snapshot
 * with its own wallet, then the snapshot and summary are written back.
 */
export function repairCityDamage(state, cityId, businessId, now = Date.now()) {
  const city = CITY_BY_ID[cityId];
  const record = state.world?.cities?.[cityId];
  if (!city || !record?.unlocked) return { ok: false, reason: 'unknown-city' };
  if (state.world.activeCityId === cityId) return repairDamage(state, businessId, now);
  const snapshot = record.snapshot;
  if (!snapshot?.businesses?.[businessId]) return { ok: false, reason: 'no-damage' };
  const working = {
    ...(typeof structuredClone === 'function' ? structuredClone(snapshot) : JSON.parse(JSON.stringify(snapshot))),
    cityId,
    cityCurrency: city.currency,
    bunkers: state.bunkers,
    vip: state.vip,
    settings: state.settings,
    world: { ...state.world, activeCityId: cityId, runEarned: 0, lifetimeEarned: 0 },
  };
  working.pendingIncome = { ...(snapshot.pendingIncome ?? {}) };
  working.stats = structuredClone(snapshot.stats ?? {});
  working.districts = { ...(snapshot.districts ?? {}) };
  working.districts.area1 = { ...(working.districts.area1 ?? {}), id: 'area1', currency: city.currency };
  // Saves from before bills recorded their currency fall back to the city's.
  const damaged = working.businesses?.[businessId];
  if (damaged?.damage && typeof damaged.damage.currency !== 'string') {
    damaged.damage = { ...damaged.damage, currency: city.currency };
  }
  const result = repairDamage(working, businessId, now);
  if (!result.ok) return result;
  record.snapshot = captureCitySnapshot(working);
  record.snapshot.cityId = cityId;
  record.summary = activeCitySummary(working, now);
  return { ...result, cityId, summary: record.summary };
}

export function canPrestige(state) {
  return prestigeInfo(state);
}

/**
 * Full prestige reset:
 * - increments the permanent level and unlocks new cities
 * - wipes every unlocked city's active gameplay (and the active root)
 * - preserves city unlocks, prestige, bunkers, shop upgrades, Gems, VIP and settings
 */
export function prestigeReset(state, now = Date.now()) {
  const info = prestigeInfo(state);
  if (info.maxed) return { ok: false, reason: 'max-prestige' };
  if (!info.eligible) return { ok: false, reason: 'requirements-not-met', info };

  const oldLevel = info.level;
  const newLevel = info.nextLevel;
  // Drawn Workers and their upgrades are permanent New Game+ assets: keep
  // every worker with its level, the draw order and the fragments used to
  // upgrade them across the reset.
  const keptWorkers = deepCloneWorkers(state.workers);
  const keptWorkerOrder = Array.isArray(state.workerOrder) ? [...state.workerOrder] : [];
  const keptFragments = Math.max(0, Math.floor(Number(state.fragments) || 0));
  state.world.prestigeHistory = [
    ...(state.world.prestigeHistory ?? []),
    {
      from: oldLevel,
      to: newLevel,
      at: now,
      earned: info.earned,
      multiplier: info.nextMultiplier,
      unlocked: citiesAtPrestige(newLevel).map((city) => city.id),
    },
  ].slice(-100);
  state.world.prestigeLevel = newLevel;
  state.world.runEarned = 0;
  // Explicitly wipe the current run's district totals for all seven districts
  // of all 25 cities — including districts that are still locked this run —
  // before anything else is rebuilt. No cached progress can carry into the
  // next check, and eligibility only ever reads this map, never lifetime or
  // total earnings.
  state.world.runEarnedByDistrict = {};

  // New Game+: every city record goes back to a locked, fresh map with no
  // gameplay snapshot. City 1 is the only city available, and its districts
  // are re-locked to Downtown.
  for (const city of CITIES) {
    const record = state.world.cities?.[city.id];
    if (!record) continue;
    // An older snapshot may hold cached run totals of its own; clear those too.
    if (record.snapshot && 'runEarnedByDistrict' in record.snapshot) {
      record.snapshot.runEarnedByDistrict = {};
    }
    record.snapshot = null;
    record.summary = null;
    record.away = null;
    record.unlocked = false;
    record.unlockedAt = null;
    // Prestige wipes the currency the policy was paid with, so the term goes
    // with it. Sirens are account-wide and survive separately.
    record.insurance = { tierId: null, districtId: null, expiresAt: 0, purchases: 0 };
  }
  state.world.activeCityId = FIRST_CITY_ID;
  if (state.world.cities[FIRST_CITY_ID]) {
    state.world.cities[FIRST_CITY_ID].unlocked = true;
    state.world.cities[FIRST_CITY_ID].unlockedAt = now;
  }

  // Fresh City 1 root: District 1 only, the city seed in Cash and zero in
  // every other district currency, with every business, station and upgrade at
  // 0. Gems are account-wide and restored by `restoreCitySnapshot`.
  const fresh = createCitySnapshot(FIRST_CITY_ID, now);
  restoreCitySnapshot(state, fresh);
  state.currentDistrictId = 'area1';
  state.cityCurrency = CITY_BY_ID[FIRST_CITY_ID].currency;
  applyActiveCityCurrency(state);
  state.districts.area1.currency = state.cityCurrency;
  // Workers and their upgrades survive, but a re-locked station cannot hold
  // one: every assignment is cleared until City 1 District 1 is staffed
  // again. Levels, duplicates, the draw order and the fragments are kept.
  state.workers = keptWorkers;
  state.workerOrder = keptWorkerOrder;
  state.fragments = keptFragments;
  for (const worker of Object.values(state.workers)) {
    if (!worker || typeof worker !== 'object') continue;
    worker.assignedTo = null;
    worker.slot = null;
  }
  state.stats.prestiges = (state.stats.prestiges ?? 0) + 1;

  const newlyUnlocked = syncCityUnlocks(state, now);
  syncBunkerUnlocks(state, now);
  state.world.gemBalance = Math.max(0, Number(state.wallets?.gems?.balance) || 0);

  return {
    ok: true,
    from: oldLevel,
    level: newLevel,
    // The toast and history record the effective multiplier, including every
    // completed scavenger set's permanent prestige bonus.
    multiplier: prestigeIncomeFactor(state),
    newlyUnlocked,
    info: prestigeInfo(state),
  };
}

/** Deep copy of the drawn workers, independent of the reset. */
function deepCloneWorkers(workers) {
  if (!workers || typeof workers !== 'object') return {};
  return typeof structuredClone === 'function'
    ? structuredClone(workers)
    : JSON.parse(JSON.stringify(workers));
}

export { CITIES, CITY_BY_ID, PRESTIGE, activeCity, nextCity, prestigeInfo, prestigeRequirement };
