/**
 * Game state: shape, defaults, repair on load, and persistence.
 *
 * The save format is a plain object wrapped by the toolkit save module
 * (versioned envelope + checksum). `normalizeState` makes old or damaged saves
 * safe to keep playing: missing businesses, stations and workers are rebuilt
 * from the current content config instead of crashing the game.
 */

import {
  saveGame,
  loadGame,
  clearSave,
  resolveDefaultStorage,
  createSave,
  validateSave,
  migrateSave,
} from '../../game-dev/tycoon-toolkit/src/save/save.js';
import { createPityState } from '../../game-dev/tycoon-toolkit/src/workers/pity.js';
import { GAME, DISTRICTS, RARITY_BY_ID, allBusinesses, CURRENCIES, EXCHANGE_TIERS } from '../data/config.js';
import { addMoney, createWalletSet, normalizeWallets } from './economy.js';
import { boostTier, createVipState, createVpState, vpMilestoneList } from './vip.js';
import { createPerksState, normalizePerks, sanitizeName, sanitizePlaque } from './perks.js';
import { createSecretsState, normalizeSecrets } from './secrets.js';
import {
  createRewardedAdsState,
  normalizeRewardedAds,
  normalizeRewardedBoost,
} from './rewardedAds.js';
import { VP } from '../data/vip.js';
import { createBusinessCrisis, createCrisisState } from '../data/crisis.js';
import { createDamageState, normalizeIdleEventState } from '../data/idleEvents.js';
import { createWorldMeta, normalizeWorld, normalizeBunkers, applyActiveCityCurrency } from './meta.js';
import { createBunkerMeta } from '../data/bunkers.js';
import { CITY_BY_ID, FIRST_CITY_ID } from '../data/world.js';
import { createMapMechanicsState, normalizeMapMechanicsState } from '../map/mechanics.js';

export const STORAGE = resolveDefaultStorage();

export const STATION_COUNT = 6;

/** Fresh business state for a content definition. */
export function createBusinessState(def) {
  return {
    id: def.id,
    districtId: def.districtId,
    index: def.index,
    /** Lifetime VIP: custom name (max 24) and landmark plaque (max 60). */
    customName: '',
    plaque: '',
    unlocked: false,
    owned: false,
    purchasedAt: null,
    level: 1,
    stations: Array.from({ length: STATION_COUNT }, (_, index) => ({
      typeId: `s${index + 1}`,
      units: 0,
      upgrades: 0,
      totalProduced: 0,
      unlockedAt: null,
    })),
    slots: GAME.baseWorkerSlots,
    assignments: Array.from({ length: GAME.baseWorkerSlots }, () => null),
    lease: null,
    leaseCrisis: createBusinessCrisis().lease,
    strike: createBusinessCrisis().strike,
    destruction: createBusinessCrisis().destruction,
    damage: createDamageState(),
    tapOverdrive: null,
    vp: createVpState(),
    history: { earned: 0, leases: 0, invested: 0, purchases: 0 },
  };
}

/** Brand-new game. */
export function createInitialState(now = Date.now()) {
  const world = createWorldMeta(now);
  const activeCurrency = CITY_BY_ID[world.activeCityId]?.currency ?? 'cash';
  const districts = {};
  for (const district of DISTRICTS) {
    districts[district.id] = {
      id: district.id,
      currency: district.order === 0 ? activeCurrency : district.currency,
      unlocked: district.order === 0,
      unlockedAt: district.order === 0 ? now : null,
    };
  }

  const businesses = {};
  for (const def of allBusinesses()) businesses[def.id] = createBusinessState(def);

  const state = {
    version: GAME.saveVersion,
    createdAt: now,
    lastSeenAt: now,
    lastTickAt: now,
    // Set when a local prestige reset still needs its cloud backup.
    pendingCloudSync: false,
    world,
    cityCurrency: CITY_BY_ID[world.activeCityId]?.currency ?? 'cash',
    bunkers: createBunkerMeta(now),
    currentDistrictId: 'area1',
    districts,
    businesses,
    workers: {},
    workerOrder: [],
    fragments: 0,
    redeemedCodes: [],
    wallets: createWalletSet(),
    vip: createVipState(),
    perks: createPerksState(),
    // Hidden forest props: collected per area (city), saved with the city.
    secrets: createSecretsState(),
    // Spatial gameplay per city (transit links, landmark stages, frontier
    // discoveries, local events) plus the account-wide event overdrive.
    mapMechanics: createMapMechanicsState(),
    // Rewarded ads: today's counter and the temporary 2× income boost.
    rewardedAds: createRewardedAdsState(now),
    rewardedBoost: null,
    boosts: {},
    crisis: createCrisisState(now),
    pity: {
      standard: createPityState('standard'),
      premium: createPityState('premium'),
    },
    drawCounters: { standard: { sinceEpic: 0 }, premium: { sinceEpic: 0 } },
    drawHistory: [],
    initialChoiceMade: false,
    districtFounded: {},
    pendingIncome: {},
    // One UTC-day trade ledger per upward target tier.
    currencyExchangeTrades: {},
    stats: {
      earned: {},
      spent: {},
      offlineClaims: 0,
      totalOffline: 0,
      draws: 0,
      businessesOwned: 0,
      timeSkips: 0,
      boosts: 0,
      vpUpgrades: 0,
      foreclosures: 0,
      foreclosedStations: 0,
      leaseRecoveries: 0,
      foreclosureRecoveries: 0,
      strikesSettled: 0,
      rebellions: 0,
      rebuilds: 0,
      weatherDamages: 0,
      kaijuAttacks: 0,
      weatherRepairs: 0,
      kaijuRepairs: 0,
    },
    settings: { sound: true, speed: 1, notifications: true, showGrid: true, idleHintSeen: false },
    tutorialSeen: false,
    notifications: [],
    lastOfflineReport: null,
  };

  applyActiveCityCurrency(state);
  return state;
}

function numberOr(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

function utcDateKey(now) {
  const date = new Date(now);
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

function normalizeCurrencyExchangeTrades(raw, now = Date.now()) {
  const trades = {};
  if (!raw || typeof raw !== 'object') return trades;
  const today = utcDateKey(now);
  for (const target of EXCHANGE_TIERS) {
    if (target === 'cash') continue;
    const saved = raw[target];
    if (!saved || typeof saved !== 'object') continue;
    const date = /^\d{4}-\d{2}-\d{2}$/.test(saved.date) ? saved.date : today;
    const count = Math.max(0, Math.floor(numberOr(saved.count, 0)));
    trades[target] = { date: today, count: date === today ? Math.min(count, 100) : 0 };
  }
  return trades;
}

function normalizeTapOverdrive(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const index = Math.floor(Number(raw.index));
  const expiresAt = Number(raw.expiresAt);
  if (!Number.isInteger(index) || index < 0 || index >= STATION_COUNT) return null;
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
  return {
    index,
    multiplier: Math.max(1, Math.min(2, numberOr(raw.multiplier, 2))),
    startedAt: Math.max(0, numberOr(raw.startedAt, Date.now())),
    expiresAt,
  };
}

function normalizeDamage(raw) {
  const base = createDamageState();
  if (!raw || typeof raw !== 'object') return base;
  const status = raw.status === 'damaged' ? 'damaged' : 'none';
  return {
    ...base,
    ...raw,
    status,
    kind: raw.kind === 'kaiju' ? 'kaiju' : raw.kind === 'weather' ? 'weather' : null,
    currency: typeof raw.currency === 'string' ? raw.currency : null,
    eventId: typeof raw.eventId === 'string' ? raw.eventId : null,
    typeId: typeof raw.typeId === 'string' ? raw.typeId : null,
    label: typeof raw.label === 'string' ? raw.label : null,
    icon: typeof raw.icon === 'string' ? raw.icon : null,
    startedAt: Number.isFinite(Number(raw.startedAt)) ? Math.max(0, Number(raw.startedAt)) : null,
    repairedAt: Number.isFinite(Number(raw.repairedAt)) ? Math.max(0, Number(raw.repairedAt)) : null,
    penalty: Math.max(0, Math.min(0.95, numberOr(raw.penalty, 0))),
    repairCost: Math.max(0, numberOr(raw.repairCost, 0)),
    history: Array.isArray(raw.history)
      ? raw.history.filter((entry) => entry && Number.isFinite(Number(entry.at))).slice(-10)
      : [],
  };
}

/**
 * Repair a loaded state:
 * - keep only known currency wallets, rebuild the rest
 * - rebuild missing businesses and station rows from content
 * - drop assignments that point at missing businesses/workers
 */
export function normalizeState(raw = {}) {
  if (!raw || typeof raw !== 'object') return createInitialState();

  const base = createInitialState(numberOr(raw.createdAt, Date.now()));
  const state = { ...base, ...raw };
  const now = Date.now();

  state.version = GAME.saveVersion;
  state.world = normalizeWorld(raw.world, now);
  state.cityCurrency = CITY_BY_ID[state.world.activeCityId]?.currency ?? 'cash';
  applyActiveCityCurrency(state);
  state.bunkers = normalizeBunkers(raw.bunkers, now, state.world.prestigeLevel);
  state.mapMechanics = normalizeMapMechanicsState(raw.mapMechanics);
  state.wallets = normalizeWallets(raw.wallets);
  state.settings = { ...base.settings, ...(raw.settings ?? {}) };
  state.stats = { ...base.stats, ...(raw.stats ?? {}) };
  state.stats.earned = { ...(raw.stats?.earned ?? {}) };
  state.currencyExchangeTrades = normalizeCurrencyExchangeTrades(raw.currencyExchangeTrades, now);
  state.stats.spent = { ...(raw.stats?.spent ?? {}) };
  state.drawCounters = {
    standard: { sinceEpic: Math.max(0, numberOr(raw.drawCounters?.standard?.sinceEpic, 0)) },
    premium: { sinceEpic: Math.max(0, numberOr(raw.drawCounters?.premium?.sinceEpic, 0)) },
  };
  state.drawHistory = Array.isArray(raw.drawHistory) ? raw.drawHistory.slice(-40) : [];
  state.pendingIncome = {};
  for (const [id, value] of Object.entries(raw.pendingIncome ?? {})) {
    const carry = Number(value);
    if (Number.isFinite(carry) && carry > 0 && carry < 1) state.pendingIncome[id] = carry;
  }
  if (!GAME.speeds.includes(state.settings.speed)) state.settings.speed = 1;

  // Districts: keep unlock flags from the save, restore missing ones from content.
  state.districts = {};
  for (const district of DISTRICTS) {
    const saved = raw.districts?.[district.id];
    state.districts[district.id] = {
      id: district.id,
      currency: district.order === 0 ? state.cityCurrency : district.currency,
      unlocked: district.order === 0 ? true : Boolean(saved?.unlocked),
      unlockedAt: saved?.unlockedAt ?? (district.order === 0 ? state.createdAt : null),
    };
  }

  // Businesses: content is authoritative for ids, saves keep progress.
  state.businesses = {};
  for (const def of allBusinesses()) {
    const saved = raw.businesses?.[def.id];
    const fresh = createBusinessState(def);
    if (!saved) {
      state.businesses[def.id] = fresh;
      continue;
    }
    const stations = fresh.stations.map((station, index) => {
      const stored = saved.stations?.[index];
      return {
        ...station,
        units: Math.max(0, Math.min(1, numberOr(stored?.units, 0))),
        upgrades: Math.max(0, Math.floor(numberOr(stored?.upgrades, 0))),
        totalProduced: Math.max(0, numberOr(stored?.totalProduced, 0)),
        unlockedAt: stored?.unlockedAt ?? null,
      };
    });
    const slots = Math.max(GAME.baseWorkerSlots, Math.min(GAME.maxWorkerSlots, numberOr(saved.slots, GAME.baseWorkerSlots)));
    const vpLevel = Math.max(0, Math.min(VP.maxLevel, Math.floor(numberOr(saved.vp?.level, 0))));
    const savedLease = saved.lease;
    const lease = savedLease
      ? {
          ...savedLease,
          amount: Math.max(0, numberOr(savedLease.amount, 0)),
          originalAmount: Math.max(0, numberOr(savedLease.originalAmount, savedLease.amount)),
          startAt: Math.max(0, numberOr(savedLease.startAt, 0)),
          periodMs: Math.max(1, numberOr(savedLease.periodMs, GAME.weekMs)),
          graceMs: Math.max(0, numberOr(savedLease.graceMs, GAME.weekMs * GAME.graceWeeks)),
          paidPeriods: Array.isArray(savedLease.paidPeriods)
            ? [...new Set(savedLease.paidPeriods.map((period) => Math.max(1, Math.floor(numberOr(period, 1)))))].sort((a, b) => a - b)
            : [],
          active: savedLease.active !== false,
        }
      : null;
    const defaultCrisis = createBusinessCrisis();
    const savedLeaseCrisis = saved.leaseCrisis ?? {};
    const savedStrike = saved.strike ?? {};
    const savedDestruction = saved.destruction ?? {};
    state.businesses[def.id] = {
      ...fresh,
      ...saved,
      id: def.id,
      districtId: def.districtId,
      index: def.index,
      level: Math.max(1, Math.floor(numberOr(saved.level, 1))),
      stations,
      slots,
      assignments: Array.from({ length: slots }, (_, index) => saved.assignments?.[index] ?? null),
      history: { ...fresh.history, ...(saved.history ?? {}) },
      customName: sanitizeName(saved.customName),
      plaque: sanitizePlaque(saved.plaque),
      lease,
      leaseCrisis: {
        ...defaultCrisis.lease,
        ...savedLeaseCrisis,
        status: ['none', 'active', 'foreclosed'].includes(savedLeaseCrisis.status) ? savedLeaseCrisis.status : 'none',
        startAt: Number.isFinite(Number(savedLeaseCrisis.startAt)) ? Math.max(0, Number(savedLeaseCrisis.startAt)) : null,
        days: Math.max(0, Math.floor(numberOr(savedLeaseCrisis.days, 0))),
        interest: Math.max(0, numberOr(savedLeaseCrisis.interest, 0)),
        lastInterestDay: Math.max(0, Math.floor(numberOr(savedLeaseCrisis.lastInterestDay, 0))),
        notifiedDay: Math.max(0, Math.floor(numberOr(savedLeaseCrisis.notifiedDay, 0))),
        foreclosedAt: Number.isFinite(Number(savedLeaseCrisis.foreclosedAt)) ? Number(savedLeaseCrisis.foreclosedAt) : null,
        recovery: savedLeaseCrisis.recovery && typeof savedLeaseCrisis.recovery === 'object' ? { ...savedLeaseCrisis.recovery } : null,
        liquidation: savedLeaseCrisis.liquidation && typeof savedLeaseCrisis.liquidation === 'object' ? { ...savedLeaseCrisis.liquidation } : null,
      },
      strike: {
        ...defaultCrisis.strike,
        ...savedStrike,
        status: ['none', 'active', 'settled', 'rebellion', 'cancelled'].includes(savedStrike.status) ? savedStrike.status : 'none',
        startAt: Number.isFinite(Number(savedStrike.startAt)) ? Number(savedStrike.startAt) : null,
        baseCost: Math.max(0, numberOr(savedStrike.baseCost, 0)),
        currentCost: Math.max(0, numberOr(savedStrike.currentCost, 0)),
        stage: Math.max(0, Math.min(6, Math.floor(numberOr(savedStrike.stage, 0)))),
        rebellionAt: Number.isFinite(Number(savedStrike.rebellionAt)) ? Number(savedStrike.rebellionAt) : null,
      },
      destruction: {
        ...defaultCrisis.destruction,
        ...savedDestruction,
        status: ['none', 'destroyed'].includes(savedDestruction.status) ? savedDestruction.status : 'none',
        at: Number.isFinite(Number(savedDestruction.at)) ? Number(savedDestruction.at) : null,
        rebuildCost: Math.max(0, numberOr(savedDestruction.rebuildCost, 0)),
        stationsLost: Math.max(0, Math.floor(numberOr(savedDestruction.stationsLost, 0))),
        workersLost: Array.isArray(savedDestruction.workersLost) ? savedDestruction.workersLost.filter((id) => typeof id === 'string') : [],
        rebuildHistory: Array.isArray(savedDestruction.rebuildHistory)
          ? savedDestruction.rebuildHistory.filter((entry) => entry && Number.isFinite(Number(entry.at))).slice(-20)
          : [],
      },
      damage: normalizeDamage(saved.damage),
      tapOverdrive: normalizeTapOverdrive(saved.tapOverdrive),
      vp: {
        level: vpLevel,
        invested: Math.max(0, numberOr(saved.vp?.invested, 0)),
        history: Array.isArray(saved.vp?.history) ? saved.vp.history.slice(-30) : [],
        milestones: vpMilestoneList(vpLevel).map((milestone) => milestone.level),
      },
      owned: Boolean(saved.owned),
    };
  }

  // Workers: validate rarity and clamp levels to the current ladder.
  state.workers = {};
  state.workerOrder = [];
  const workerEntries = Object.entries(raw.workers ?? {});
  for (const [id, worker] of workerEntries) {
    if (!worker || !id) continue;
    const rarityId = RARITY_BY_ID[worker.rarity] ? worker.rarity : 'common';
    const rarity = RARITY_BY_ID[rarityId];
    state.workers[id] = {
      ...worker,
      id,
      rarity: rarityId,
      level: Math.max(1, Math.min(rarity.maxLevel, Math.floor(numberOr(worker.level, 1)))),
      duplicates: Math.max(0, Math.floor(numberOr(worker.duplicates, 0))),
      assignedTo: null,
      slot: null,
    };
    state.workerOrder.push(id);
  }

  for (const business of Object.values(state.businesses)) {
    business.assignments = business.assignments.map((workerId) => {
      const worker = state.workers[workerId];
      return worker ? workerId : null;
    });
    business.assignments.forEach((workerId, slot) => {
      if (!workerId) return;
      const worker = state.workers[workerId];
      if (worker.assignedTo && worker.assignedTo !== business.id) {
        business.assignments[slot] = null;
        return;
      }
      worker.assignedTo = business.id;
      worker.slot = slot;
    });
  }

  // VIP entitlement and per-business boosts (expired boosts are dropped).
  const savedVip = raw.vip && typeof raw.vip === 'object' ? raw.vip : {};
  state.vip = {
    ...createVipState(),
    unlocked: Boolean(savedVip.unlocked),
    unlockedAt: Number.isFinite(Number(savedVip.unlockedAt)) ? Number(savedVip.unlockedAt) : null,
    expiresAt: Number.isFinite(Number(savedVip.expiresAt)) && Number(savedVip.expiresAt) > 0 ? Number(savedVip.expiresAt) : null,
    lifetime: Boolean(savedVip.lifetime) || savedVip.source === 'lifetime',
    source: ['testing', 'purchase', 'pass', 'lifetime'].includes(savedVip.source) ? savedVip.source : null,
    testing: Boolean(savedVip.unlocked && savedVip.testing && savedVip.source === 'testing'),
    history: Array.isArray(savedVip.history) ? savedVip.history.slice(-20) : [],
    timeSkipHistory: Array.isArray(savedVip.timeSkipHistory)
      ? savedVip.timeSkipHistory
        .filter((entry) => entry && typeof entry.id === 'string' && entry.id)
        .slice(-40)
        .map((entry) => ({
          id: entry.id,
          durationMs: Math.max(0, numberOr(entry.durationMs, 0)),
          gems: Math.max(0, numberOr(entry.gems, 0)),
          at: Math.max(0, numberOr(entry.at, 0)),
          gross: Math.max(0, numberOr(entry.gross, 0)),
          rent: Math.max(0, numberOr(entry.rent, 0)),
          earned: entry.earned && typeof entry.earned === 'object' ? { ...entry.earned } : {},
        }))
      : [],
  };
  state.perks = normalizePerks(raw.perks);
  state.secrets = normalizeSecrets(raw.secrets);
  state.rewardedAds = normalizeRewardedAds(raw.rewardedAds);
  state.rewardedBoost = normalizeRewardedBoost(raw.rewardedBoost);
  const savedCrisis = raw.crisis && typeof raw.crisis === 'object' ? raw.crisis : {};
  state.crisis = {
    ...createCrisisState(now),
    ...savedCrisis,
    processedAt: Math.max(0, numberOr(savedCrisis.processedAt, now)),
    eventSeq: Math.max(0, Math.floor(numberOr(savedCrisis.eventSeq, 0))),
    strikeSeq: Math.max(0, Math.floor(numberOr(savedCrisis.strikeSeq, 0))),
    lastStrikeAt: Number.isFinite(Number(savedCrisis.lastStrikeAt)) ? Number(savedCrisis.lastStrikeAt) : null,
    history: Array.isArray(savedCrisis.history)
      ? savedCrisis.history
        .filter((event) => event && typeof event.id === 'string')
        .slice(-120)
        .map((event) => ({
          ...event,
          at: Math.max(0, numberOr(event.at, now)),
          amount: numberOr(event.amount, 0),
          notify: false,
        }))
      : [],
    nextStrike: savedCrisis.nextStrike && Number.isFinite(Number(savedCrisis.nextStrike.at))
      ? {
          at: Number(savedCrisis.nextStrike.at),
          businessId: state.businesses[savedCrisis.nextStrike.businessId] ? savedCrisis.nextStrike.businessId : null,
        }
      : null,
  };
  state.crisis.idle = normalizeIdleEventState(savedCrisis.idle, now, state.businesses);

  state.boosts = {};
  for (const [businessId, savedBoost] of Object.entries(raw.boosts ?? {})) {
    if (!state.businesses[businessId]?.unlocked) continue;
    const tier = boostTier(savedBoost?.tierId);
    const expiresAt = Number(savedBoost?.expiresAt);
    if (!tier || !Number.isFinite(expiresAt) || expiresAt <= now) continue;
    state.boosts[businessId] = {
      tierId: tier.id,
      bonus: tier.bonus,
      startedAt: Math.max(0, numberOr(savedBoost.startedAt, now)),
      expiresAt,
    };
  }

  state.pity = {
    standard: createPityState('standard', { pityConfig: raw.pity?.standard?.pityConfig }),
    premium: createPityState('premium', { pityConfig: raw.pity?.premium?.pityConfig }),
  };
  for (const pool of ['standard', 'premium']) {
    const saved = raw.pity?.[pool];
    if (saved) {
      state.pity[pool].drawsSinceTarget = Math.max(0, numberOr(saved.drawsSinceTarget, 0));
      state.pity[pool].totalDraws = Math.max(0, numberOr(saved.totalDraws, 0));
      state.pity[pool].lastTargetAt = saved.lastTargetAt ?? null;
    }
  }

  if (!state.districts[state.currentDistrictId]?.unlocked) {
    state.currentDistrictId = DISTRICTS.find((district) => state.districts[district.id]?.unlocked)?.id ?? 'area1';
  }
  state.fragments = Math.max(0, Math.floor(numberOr(raw.fragments, 0)));
  state.redeemedCodes = Array.isArray(raw.redeemedCodes)
    ? [...new Set(raw.redeemedCodes
      .map((code) => String(code ?? '').trim().toUpperCase())
      .filter(Boolean))].slice(-200)
    : [];
  state.districtFounded = {};
  for (const district of DISTRICTS) {
    const saved = raw.districtFounded?.[district.id];
    const foundedFromSave = saved ?? Object.values(state.businesses).some(
      (business) => business.districtId === district.id && business.unlocked,
    );
    if (foundedFromSave) state.districtFounded[district.id] = true;
  }
  // Timestamps from the future (clock changes, corrupted saves) are clamped so
  // they cannot block offline income or bill rent for time not played.
  state.lastTickAt = Math.min(now, Math.max(0, numberOr(raw.lastTickAt, now)));
  state.lastSeenAt = Math.min(now, Math.max(0, numberOr(raw.lastSeenAt, now)));
  // A local prestige that has not reached the cloud yet must survive a reload.
  state.pendingCloudSync = raw.pendingCloudSync === true;
  // Gems are account-wide; every other wallet is city-local and is captured in
  // that city's snapshot when the player travels.
  state.world.gemBalance = Math.max(0, Number(state.wallets.gems?.balance) || 0);
  return state;
}

const CITY_SNAPSHOT_FIELDS = [
  'currentDistrictId', 'districts', 'businesses', 'workers', 'workerOrder',
  'fragments', 'wallets', 'boosts', 'crisis', 'pity', 'drawCounters',
  'drawHistory', 'initialChoiceMade', 'districtFounded', 'pendingIncome',
  'secrets', 'stats', 'lastTickAt', 'lastSeenAt',
];

function deepCopy(value) {
  if (typeof structuredClone === 'function') return structuredClone(value);
  return JSON.parse(JSON.stringify(value));
}

/** Capture the active city's gameplay without account-wide meta. */
export function captureCitySnapshot(state) {
  const snapshot = { cityId: state.world?.activeCityId ?? FIRST_CITY_ID };
  for (const field of CITY_SNAPSHOT_FIELDS) {
    snapshot[field] = deepCopy(state[field]);
  }
  if (snapshot.wallets) delete snapshot.wallets.gems;
  return snapshot;
}

/** Validate a city snapshot through the same repair path as a full save. */
export function normalizeCitySnapshot(state, snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return null;
  try {
    const repaired = normalizeState({
      ...snapshot,
      world: undefined,
      bunkers: undefined,
      createdAt: snapshot.createdAt ?? state.createdAt,
    });
    const clean = captureCitySnapshot(repaired);
    clean.cityId = snapshot.cityId ?? clean.cityId;
    return clean;
  } catch {
    return snapshot;
  }
}

/** Restore a city snapshot into the live root state, keeping account meta. */
export function restoreCitySnapshot(state, snapshot) {
  if (!snapshot || typeof snapshot !== 'object') return false;
  snapshot = normalizeCitySnapshot(state, snapshot);
  if (!snapshot) return false;
  const gems = state.wallets?.gems;
  for (const field of CITY_SNAPSHOT_FIELDS) {
    if (snapshot[field] !== undefined) state[field] = deepCopy(snapshot[field]);
  }
  state.wallets = normalizeWallets({ ...(state.wallets ?? {}), gems });
  const city = CITY_BY_ID[state.world?.activeCityId] ?? CITY_BY_ID[FIRST_CITY_ID];
  state.cityCurrency = city?.currency ?? 'cash';
  applyActiveCityCurrency(state);
  state.districts.area1 = {
    ...(state.districts.area1 ?? {}),
    id: 'area1',
    currency: state.cityCurrency,
  };
  return true;
}

/** Build fresh gameplay for a city that has never been visited. */
export function createCitySnapshot(cityId, now = Date.now()) {
  const city = CITY_BY_ID[cityId] ?? CITY_BY_ID[FIRST_CITY_ID];
  const fresh = createInitialState(now);
  fresh.world.activeCityId = city.id;
  fresh.world.cities[city.id] = {
    ...(fresh.world.cities[city.id] ?? {}),
    id: city.id,
    unlocked: true,
    unlockedAt: now,
  };
  fresh.cityCurrency = city.currency;
  applyActiveCityCurrency(fresh);
  fresh.districts.area1.currency = city.currency;
  fresh.wallets = normalizeWallets(fresh.wallets);
  if (city.seed > 0) addMoney(fresh, city.currency, city.seed);
  return captureCitySnapshot(fresh);
}

/** Save the game. `lastSeenAt` is stamped so offline income is exact. */
export function saveState(state, now = Date.now()) {
  state.lastSeenAt = now;
  state.lastTickAt = now;
  if (state.world) state.world.gemBalance = Math.max(0, Number(state.wallets?.gems?.balance) || 0);
  const result = saveGame({
    storage: STORAGE,
    key: GAME.saveKey,
    state,
    now,
    meta: { game: 'mega-city-tycoon', version: GAME.saveVersion },
  });
  return result;
}

/**
 * Load the game.
 * @returns {{state: object, offlineMs: number, migrated: boolean, warnings: string[]}|null}
 */
export function loadState() {
  const result = loadGame({ storage: STORAGE, key: GAME.saveKey });
  if (!result.ok || !result.state) return null;
  return {
    state: normalizeState(result.state),
    offlineMs: result.offlineWindow?.elapsedMs ?? 0,
    migrated: Boolean(result.migrated),
    warnings: result.warnings ?? [],
  };
}

/** Delete the save. */
export function eraseSave() {
  return clearSave({ storage: STORAGE, key: GAME.saveKey });
}

/** Export the save as a formatted JSON string. */
export function exportSave(state) {
  const envelope = createSave(state, { now: Date.now(), meta: { game: 'mega-city-tycoon' } });
  return JSON.stringify(envelope, null, 2);
}

/** Import a save string. Validates and migrates before accepting. */
export function importSave(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, reason: 'Not valid JSON' };
  }
  const validation = validateSave(parsed);
  if (!validation.ok) return { ok: false, reason: `Invalid save: ${validation.errors.join(', ')}` };
  const migration = migrateSave(parsed);
  if (!migration.ok) return { ok: false, reason: `Cannot migrate: ${migration.reason}` };
  const state = normalizeState(migration.save.data);
  saveState(state);
  return { ok: true, state };
}

/** True when a save exists. */
export function hasSave() {
  return Boolean(STORAGE.get(GAME.saveKey));
}
