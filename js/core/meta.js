/**
 * Account-level meta-progression: world map unlocks, prestige values and the two
 * permanent Crisis Bunker records. This module is deliberately free of gameplay
 * imports so the active city economy can depend on prestige multipliers without
 * creating a cycle.
 */

import { DISTRICTS, DISTRICT_BY_ID } from '../data/config.js';
import {
  CITIES,
  CITY_BY_ID,
  FIRST_CITY_ID,
  PRESTIGE,
  activeCity,
  cityById,
  createWorldMeta,
  districtRequirement,
  prestigeMultiplier,
  prestigeRequirement,
} from '../data/world.js';
import { BUNKERS, BUNKER_COOLDOWN_MS, createBunkerMeta, createBunkerState } from '../data/bunkers.js';
import { MAX_MANAGER_TIER } from '../data/managers.js';
import { TRADE } from '../data/trade.js';

export { activeCity, cityById, createWorldMeta, prestigeMultiplier, prestigeRequirement };

const CITY_IDS = new Set(CITIES.map((city) => city.id));
const clampLevel = (value) => Math.max(0, Math.min(PRESTIGE.maxLevel, Math.floor(Number(value) || 0)));

/** Make the active city currency the currency of the first district. */
export function applyActiveCityCurrency(state) {
  const city = activeCity(state);
  const first = DISTRICTS[0];
  first.currency = city.currency;
  DISTRICT_BY_ID.area1.currency = city.currency;
  if (state) state.cityCurrency = city.currency;
  return city;
}

export function unlockedCities(state) {
  return CITIES.filter((city) => state.world?.cities?.[city.id]?.unlocked);
}

export function cityUnlocked(state, cityId) {
  return Boolean(state.world?.cities?.[cityId]?.unlocked);
}

/**
 * Permanently unlock every city whose prestige requirement has been reached.
 * @returns {Array<object>} newly unlocked city definitions
 */
export function syncCityUnlocks(state, now = Date.now()) {
  const level = clampLevel(state.world?.prestigeLevel);
  const unlocked = [];
  for (const city of CITIES) {
    const record = state.world?.cities?.[city.id];
    if (!record || record.unlocked || level < city.prestigeRequirement) continue;
    record.unlocked = true;
    record.unlockedAt = now;
    unlocked.push(city);
  }
  return unlocked;
}

export function nextCity(state) {
  const level = clampLevel(state.world?.prestigeLevel);
  return CITIES.find((city) => level < city.prestigeRequirement || !state.world?.cities?.[city.id]?.unlocked) ?? null;
}

/** Cities the next prestige level would unlock. */
export function citiesAtPrestige(level) {
  return CITIES.filter((city) => city.prestigeRequirement === level);
}

/**
 * Current-run totals are keyed by city *and* district: district ids repeat in
 * every one of the 25 cities, so `area1` alone would merge all of them.
 */
export function districtRunKey(cityId, districtId) {
  return `${cityId}:${districtId}`;
}

/** The districts a city has unlocked right now (active root or snapshot). */
function cityDistrictsOf(state, cityId) {
  if (cityId === state.world?.activeCityId) return state.districts ?? {};
  return state.world?.cities?.[cityId]?.snapshot?.districts ?? {};
}

/**
 * Add money credited in the current run to one city district's running total.
 * The city defaults to the city this state belongs to, so a snapshot catch-up
 * credits its own city and never the active one. Every prestige clears the map,
 * so the totals never carry a run across.
 */
export function addDistrictRunEarnings(state, districtId, amount, cityId = null) {
  if (!state?.world || !(amount > 0) || !DISTRICT_BY_ID[districtId]) return 0;
  const city = CITY_BY_ID[cityId ?? state.cityId ?? state.world.activeCityId];
  if (!city) return 0;
  const map = state.world.runEarnedByDistrict ?? (state.world.runEarnedByDistrict = {});
  const key = districtRunKey(city.id, districtId);
  const current = Math.max(0, Number(map[key]) || 0);
  map[key] = current + amount;
  return amount;
}

/**
 * Current-run earnings one district still needs before prestiging.
 * `pending.districts` is the checklist shown in the prestige modal.
 */
export function prestigeInfo(state) {
  const level = clampLevel(state.world?.prestigeLevel);
  const nextLevel = Math.min(PRESTIGE.maxLevel, level + 1);
  const maxed = level >= PRESTIGE.maxLevel;
  // Prestige never reads lifetime or total earnings: only this run's
  // per-district totals count. All seven districts of every unlocked city must
  // reach their own target — not just the districts unlocked right now, which
  // shrink back to one per city after a reset.
  const runEarnedByDistrict = state.world?.runEarnedByDistrict ?? {};
  const cities = unlockedCities(state);
  const districts = [];
  for (const city of cities) {
    const cityIndex = Math.max(0, city.number - 1);
    const openDistricts = cityDistrictsOf(state, city.id);
    for (const district of DISTRICTS) {
      const key = districtRunKey(city.id, district.id);
      const earned = Math.max(0, Number(runEarnedByDistrict[key]) || 0);
      const target = maxed ? 0 : districtRequirement(district, level, cityIndex);
      const open = district.order === 0 || Boolean(openDistricts[district.id]?.unlocked);
      districts.push({
        id: district.id,
        key,
        cityId: city.id,
        cityName: city.name,
        cityNumber: city.number,
        cityIndex,
        order: district.order,
        name: `${city.name} · ${district.name}`,
        districtName: district.name,
        currency: district.currency,
        accent: district.theme?.accent ?? '#f5c451',
        unlocked: open,
        earned,
        target,
        remaining: Math.max(0, target - earned),
        met: maxed || earned >= target,
        progress: target > 0 ? Math.min(1, earned / target) : 1,
      });
    }
  }
  // The same rows grouped per city: the prestige modal lists a section per
  // unlocked city so the checklist stays readable with all 25 unlocked.
  const cityGroups = cities.map((city) => {
    const rows = districts.filter((district) => district.cityId === city.id);
    const metCount = rows.filter((district) => district.met).length;
    return {
      cityId: city.id,
      cityName: city.name,
      cityNumber: city.number,
      cityIndex: Math.max(0, city.number - 1),
      districts: rows,
      metCount,
      met: rows.length > 0 && metCount === rows.length,
      earned: rows.reduce((sum, district) => sum + district.earned, 0),
      target: rows.reduce((sum, district) => sum + district.target, 0),
    };
  });
  const unlockedAreas = Math.max(0, DISTRICTS.filter((district) => (
    district.order === 0 || Boolean(state.districts?.[district.id]?.unlocked)
  )).length - 1);
  const requirement = districts.reduce((sum, district) => sum + district.target, 0);
  const earned = districts.reduce((sum, district) => sum + district.earned, 0);
  const districtsMet = districts.filter((district) => district.met).length;
  // One progress target for both the stat grid and the bar. It is the real
  // requirement until that is met, then the 100% point, so the displayed
  // fraction can never exceed its denominator.
  const progressTarget = Math.max(1, requirement, earned);
  return {
    level,
    nextLevel,
    maxed,
    requirement,
    earned,
    progressTarget,
    progress: maxed ? 1 : Math.min(1, earned / progressTarget),
    remaining: Math.max(0, requirement - earned),
    eligible: !maxed && districtsMet === districts.length,
    multiplier: prestigeMultiplier(level),
    nextMultiplier: maxed ? prestigeMultiplier(level) : prestigeMultiplier(nextLevel),
    unlockCities: citiesAtPrestige(nextLevel).filter((city) => !state.world?.cities?.[city.id]?.unlocked),
    nextLockedCity: CITIES.find((city) => !state.world?.cities?.[city.id]?.unlocked) ?? null,
    unlockedCount: unlockedCities(state).length,
    totalCities: CITIES.length,
    offlineBonus: 1 + level * PRESTIGE.offlinePerLevel,
    /** Per-district checklist (flat) and the same rows grouped per city. */
    districts,
    cityGroups,
    districtsMet,
    districtsRequired: districts.length,
    unlockedAreas,
    /** 0–100, the weighted sum of district earnings over the requirement. */
    pendingPoints: maxed || requirement <= 0 ? 0 : Math.min(100, (earned / requirement) * 100),
  };
}

/** Prestige income multiplier used by every production pipeline exactly once. */
export function prestigeIncomeFactor(state) {
  return prestigeMultiplier(state?.world?.prestigeLevel ?? 0);
}

/** Keep only known `cityId:districtId` pairs with a positive run total. */
function normalizeDistrictRunEarnings(raw, activeCityId = FIRST_CITY_ID) {
  const map = {};
  const saved = raw && typeof raw === 'object' ? raw : {};
  for (const [key, value] of Object.entries(saved)) {
    // Older saves keyed the map by district id alone: those totals belong to
    // whichever city was active when the save was written.
    const colon = key.indexOf(':');
    const cityId = colon > 0 ? key.slice(0, colon) : activeCityId;
    const districtId = colon > 0 ? key.slice(colon + 1) : key;
    if (!CITY_BY_ID[cityId] || !DISTRICT_BY_ID[districtId]) continue;
    const amount = Number(value);
    if (!Number.isFinite(amount) || amount <= 0) continue;
    const composite = districtRunKey(cityId, districtId);
    map[composite] = (map[composite] ?? 0) + amount;
  }
  return map;
}

/** Normalize the permanent world meta after load/migration. */
/** Only city numbers 1–25 with a positive timestamp survive a save. */
function normalizeLandmarkTaps(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const taps = {};
  for (const [key, value] of Object.entries(raw)) {
    const city = Math.floor(Number(key));
    if (!Number.isInteger(city) || city < 1 || city > 25) continue;
    const at = Number(value);
    if (Number.isFinite(at) && at > 0) taps[city] = at;
  }
  return taps;
}

export function normalizeWorld(raw, now = Date.now()) {
  const base = createWorldMeta(now);
  const saved = raw && typeof raw === 'object' ? raw : {};
  const world = {
    ...base,
    ...saved,
    version: 1,
    prestigeLevel: clampLevel(saved.prestigeLevel),
    runEarned: Math.max(0, Number(saved.runEarned) || 0),
    runEarnedByDistrict: normalizeDistrictRunEarnings(
      saved.runEarnedByDistrict,
      CITY_IDS.has(saved.activeCityId) ? saved.activeCityId : FIRST_CITY_ID,
    ),
    lifetimeEarned: Math.max(0, Number(saved.lifetimeEarned) || 0),
    inactiveTickAt: Math.max(0, Number(saved.inactiveTickAt) || 0),
    gemBalance: Math.max(0, Number(saved.gemBalance) || 0),
    sirens: {
      expiresAt: Math.max(0, Number(saved.sirens?.expiresAt) || 0),
      purchases: Math.max(0, Math.floor(Number(saved.sirens?.purchases) || 0)),
      lastPurchaseAt: safeTime(saved.sirens?.lastPurchaseAt),
    },
    prestigeHistory: Array.isArray(saved.prestigeHistory) ? saved.prestigeHistory.slice(-100) : [],
    landmarkTapAt: normalizeLandmarkTaps(saved.landmarkTapAt),
    trade: {
      routes: Array.isArray(saved.trade?.routes)
        ? saved.trade.routes
          .filter((route) => route && CITY_IDS.has(route.from) && CITY_IDS.has(route.to) && route.from !== route.to)
          .slice(0, TRADE.maxRoutes)
          .map((route, index) => {
            const savedSupply = route.supply && typeof route.supply === 'object'
              && typeof route.supply.supplierBusinessId === 'string'
              && typeof route.supply.consumerBusinessId === 'string'
              ? route.supply
              : null;
            return {
              id: typeof route.id === 'string' ? route.id : `route-${index + 1}`,
              from: route.from,
              to: route.to,
              createdAt: Number.isFinite(Number(route.createdAt)) ? Number(route.createdAt) : now,
              ...(savedSupply ? {
                supply: {
                  supplierBusinessId: savedSupply.supplierBusinessId,
                  consumerBusinessId: savedSupply.consumerBusinessId,
                  supplierDistrictId: typeof savedSupply.supplierDistrictId === 'string' ? savedSupply.supplierDistrictId : undefined,
                  consumerDistrictId: typeof savedSupply.consumerDistrictId === 'string' ? savedSupply.consumerDistrictId : undefined,
                  cargo: typeof savedSupply.cargo === 'string' ? savedSupply.cargo : 'Raw Materials',
                  tier: Math.max(1, Math.min(5, Math.floor(Number(savedSupply.tier) || 1))),
                  contracts: Math.max(0, Math.floor(Number(savedSupply.contracts) || 0)),
                  contractStartedAt: Number.isFinite(Number(savedSupply.contractStartedAt))
                    ? Number(savedSupply.contractStartedAt)
                    : Number(route.createdAt) || now,
                  lastContractAt: Number.isFinite(Number(savedSupply.lastContractAt))
                    ? Number(savedSupply.lastContractAt)
                    : null,
                },
                supplierBusinessId: savedSupply.supplierBusinessId,
                consumerBusinessId: savedSupply.consumerBusinessId,
                supplyTier: Math.max(1, Math.min(5, Math.floor(Number(savedSupply.tier) || 1))),
                cargo: typeof savedSupply.cargo === 'string' ? savedSupply.cargo : 'Raw Materials',
                supplyBonusPct: Number.isFinite(Number(route.supplyBonusPct))
                  ? Number(route.supplyBonusPct)
                  : undefined,
              } : {}),
            };
          })
          .filter((route, index, routes) => routes.findIndex((other) => (
            other.from === route.from && other.to === route.to
          ) || (
            other.from === route.to && other.to === route.from
          )) === index)
        : [],
    },
    cities: {},
    createdAt: Math.max(0, Number(saved.createdAt) || now),
  };

  for (const city of CITIES) {
    const record = saved.cities?.[city.id];
    const away = record?.away && typeof record.away === 'object' ? record.away : null;
    const awayAmounts = away?.amounts && typeof away.amounts === 'object'
      ? Object.fromEntries(Object.entries(away.amounts)
        .filter(([currency, amount]) => typeof currency === 'string' && Number.isFinite(Number(amount)) && Number(amount) > 0)
        .map(([currency, amount]) => [currency, Math.floor(Number(amount))]))
      : {};
    const savedManager = record?.manager && typeof record.manager === 'object' ? record.manager : {};
    world.cities[city.id] = {
      id: city.id,
      unlocked: Boolean(record?.unlocked) || city.number === 1,
      unlockedAt: Number.isFinite(Number(record?.unlockedAt)) ? Number(record.unlockedAt) : (city.number === 1 ? now : null),
      snapshot: record?.snapshot && typeof record.snapshot === 'object' ? record.snapshot : null,
      lastPlayedAt: Number.isFinite(Number(record?.lastPlayedAt)) ? Number(record.lastPlayedAt) : null,
      summary: record?.summary && typeof record.summary === 'object' ? record.summary : null,
      manager: {
        tier: Math.max(0, Math.min(MAX_MANAGER_TIER, Math.floor(Number(savedManager.tier) || 0))),
        hiredAt: safeTime(savedManager.hiredAt),
        updatedAt: safeTime(savedManager.updatedAt),
      },
      insurance: {
        tierId: ['short', 'season'].includes(record?.insurance?.tierId) ? record.insurance.tierId : null,
        districtId: DISTRICT_BY_ID[record?.insurance?.districtId] ? record.insurance.districtId : null,
        expiresAt: Math.max(0, Number(record?.insurance?.expiresAt) || 0),
        purchases: Math.max(0, Math.floor(Number(record?.insurance?.purchases) || 0)),
      },
      away: away && Number(away.amount) > 0
        ? {
            currency: typeof away.currency === 'string' ? away.currency : city.currency,
            amount: Math.max(0, Math.floor(Number(away.amount) || 0)),
            amounts: awayAmounts,
            total: Math.max(0, Math.floor(Number(away.total) || 0)),
            since: safeTime(away.since),
            updatedAt: safeTime(away.updatedAt),
            ledger: Array.isArray(away.ledger)
              ? away.ledger
                .filter((entry) => entry && Number.isFinite(Number(entry.at)))
                .slice(-12)
                .map((entry) => ({
                  at: safeTime(entry.at),
                  elapsedMs: Math.max(0, Number(entry.elapsedMs) || 0),
                  capped: Boolean(entry.capped),
                  total: Math.max(0, Math.floor(Number(entry.total) || 0)),
                  gross: Math.max(0, Math.floor(Number(entry.gross) || 0)),
                  upkeep: Math.max(0, Math.floor(Number(entry.upkeep) || 0)),
                  amounts: entry.amounts && typeof entry.amounts === 'object' ? entry.amounts : {},
                  managerTier: Math.max(0, Math.min(MAX_MANAGER_TIER, Math.floor(Number(entry.managerTier) || 0))),
                  managerActions: Array.isArray(entry.managerActions) ? entry.managerActions.slice(-8) : [],
                }))
              : [],
          }
        : null,
    };
  }

  syncCityUnlocks({ world }, now);
  if (!CITY_IDS.has(world.activeCityId) || !world.cities[world.activeCityId]?.unlocked) {
    world.activeCityId = CITIES.find((city) => world.cities[city.id]?.unlocked)?.id ?? FIRST_CITY_ID;
  }
  return world;
}

function safeTime(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : null;
}

export function normalizeBunkers(raw, now = Date.now(), prestigeLevel = 0) {
  const base = createBunkerMeta(now);
  const saved = raw && typeof raw === 'object' ? raw : {};
  const meta = {
    version: 1,
    processedAt: Math.max(0, Number(saved.processedAt) || now),
    lastRealAt: Math.max(0, Number(saved.lastRealAt) || now),
    alpha: null,
    omega: null,
  };
  for (const id of ['alpha', 'omega']) {
    const def = BUNKERS[id];
    const fresh = createBunkerState(id, now);
    const entry = saved[id] && typeof saved[id] === 'object' ? saved[id] : {};
    const buildings = fresh.buildings.map((building, index) => {
      const stored = entry.buildings?.[index];
      return {
        ...building,
        owned: Boolean(stored?.owned),
        level: Math.max(0, Math.min(def.buildings[index].maxLevel, Math.floor(Number(stored?.level) || 0))),
        purchasedAt: Number.isFinite(Number(stored?.purchasedAt)) ? Number(stored.purchasedAt) : null,
        totalEarned: Math.max(0, Number(stored?.totalEarned) || 0),
      };
    });
    const unlocked = prestigeLevel >= def.prestigeRequirement;
    const completed = Boolean(entry.completedAt) && unlocked;
    let status = ['locked', 'ready', 'active', 'failed', 'completed'].includes(entry.status) ? entry.status : 'ready';
    if (!unlocked) status = 'locked';
    else if (completed) status = 'completed';
    else if (status === 'locked') status = 'ready';
    else if (status === 'completed' && !completed) status = 'ready';
    const shop = { ...fresh.shop };
    for (const upgrade of def.shop) {
      shop[upgrade.id] = Math.max(0, Math.min(upgrade.maxLevel, Math.floor(Number(entry.shop?.[upgrade.id]) || 0)));
    }
    const reward = entry.reward && typeof entry.reward === 'object' ? entry.reward : {};
    meta[id] = {
      ...fresh,
      ...entry,
      id,
      unlocked,
      unlockedAt: unlocked
        ? (Number.isFinite(Number(entry.unlockedAt)) ? Number(entry.unlockedAt) : now)
        : null,
      status,
      challengeStartedAt: safeTime(entry.challengeStartedAt),
      challengeEndsAt: safeTime(entry.challengeEndsAt),
      completedAt: completed ? safeTime(entry.completedAt) : null,
      failedAt: safeTime(entry.failedAt),
      cooldownEndsAt: safeTime(entry.cooldownEndsAt),
      lastAttemptAt: safeTime(entry.lastAttemptAt),
      buildings,
      balance: Math.max(0, Number(entry.balance) || 0),
      lifetimeEarned: Math.max(0, Number(entry.lifetimeEarned) || 0),
      attempts: Math.max(0, Math.floor(Number(entry.attempts) || 0)),
      failures: Array.isArray(entry.failures) ? entry.failures.slice(-20) : [],
      successes: Array.isArray(entry.successes) ? entry.successes.slice(-20) : [],
      shop,
      bannerSeen: Boolean(entry.bannerSeen),
      reward: {
        gems: def.rewardGems,
        entitlement: completed,
        lastClaimAt: safeTime(reward.lastClaimAt),
        nextClaimAt: safeTime(reward.nextClaimAt),
        claims: Array.isArray(reward.claims) ? reward.claims.slice(-50) : [],
      },
    };
    if (status === 'active' && meta[id].challengeEndsAt === null) {
      // A damaged active record cannot keep an endless challenge alive.
      meta[id].status = 'ready';
      meta[id].buildings = fresh.buildings.map((building) => ({ ...building }));
    }
    if (meta[id].status === 'active' && meta[id].challengeEndsAt !== null && now >= meta[id].challengeEndsAt) {
      // The challenge expiry is settled by core/bunkers on the next tick so the
      // history entry is written exactly once; leave status active until then.
      meta[id].expired = true;
    }
  }
  return meta;
}

/** Cooldown timestamp helper; never trusts a timestamp earlier than the watermark. */
export function effectiveRealNow(state, now = Date.now()) {
  const saved = Number(state?.world?.bunkers?.lastRealAt) || 0;
  return Math.max(Number(now) || 0, saved);
}

export function bunkerCooldownRemaining(bunker, now = Date.now()) {
  return Math.max(0, (Number(bunker?.cooldownEndsAt) || 0) - now);
}

export { BUNKERS, BUNKER_COOLDOWN_MS };
