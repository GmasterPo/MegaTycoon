import { readFileSync } from 'node:fs';
import { applyCityGenerationConfig as applyCityFromConfig } from '../js/data/config.js';

/**
 * Node simulation of the game systems.
 *
 * Runs the real core modules (no DOM, no canvas) against a fake clock and
 * asserts economy, stations, leases, ownership, draws, pity, assignment,
 * leveling, district gating, offline income and save/load behaviour.
 *
 *   node tests/sim.mjs
 */

import {
  captureCitySnapshot,
  createInitialState,
  normalizeState,
  saveState,
  loadState,
  exportSave,
  importSave,
} from '../js/core/state.js';
import {
  addMoney,
  balanceOf,
  maxCurrencyCap,
  normalizeWallets,
  spendMoney,
  unlockedCurrencies,
} from '../js/core/economy.js';
import * as Biz from '../js/core/business.js';
import * as Workers from '../js/core/workers.js';
import * as Store from '../js/core/store.js';
import * as Exchange from '../js/core/exchange.js';
import * as Vip from '../js/core/vip.js';
import * as Perks from '../js/core/perks.js';
import * as Secrets from '../js/core/secrets.js';
import { applyTimeSkip, timeSkipQuote } from '../js/core/timeSkip.js';
import { BOOST_TIERS, TIME_SKIPS, VIP, VP } from '../js/data/vip.js';
import * as Crisis from '../js/core/crisis.js';
import { LEASE_CRISIS, STRIKE } from '../js/data/crisis.js';
import { INSURANCE, KAIJU, SIRENS, WEATHER } from '../js/data/idleEvents.js';
import * as Support from '../js/core/incidentSupport.js';
import { gameDayOf } from '../js/core/events.js';
import * as UI from '../js/ui/screens.js';
import { AD_PLACEMENTS, initAds, isRewardedAdReady, showRewardedAd } from '../js/services/ads.js';
import * as Reward from '../js/core/rewardedAds.js';
import * as Promo from '../js/core/promoCodes.js';
import * as Beta from '../js/core/beta.js';
import * as UIWorld from '../js/ui/worldScreens.js';
import { STORE_CATEGORIES, STORE_PACKAGES } from '../js/data/store.js';
import {
  applyOfflineIncome,
  accrueInactiveCities,
  districtUnlockInfo,
  tick,
  unlockDistrict,
} from '../js/core/progression.js';
import {
  BETA_DEFAULTS,
  BUSINESS_BY_ID,
  CHARACTER_BY_ID,
  CURRENCIES,
  DISTRICT_BY_ID,
  DISTRICTS,
  CURRENCY_EXCHANGE_DEFAULTS,
  EXCHANGE_TIERS,
  GAME,
  STANDARD_ODDS,
  betaToolsConfig,
  formatNumber,
  SUPPLY_CHAIN_DEFAULTS,
  applySupplyChainConfig,
  normalizeSupplyChainConfig,
  supplyChainFromRows,
  SYNERGY_BY_BUSINESS,
  SYNERGY_BY_ROLE,
  TOOLKIT_CONFIG,
  applyCurrencyExchangeConfig,
  applyBetaConfig,
  applyEconomyConfig,
  currencyExchangeFromRows,
  betaFromRows,
  economyFromRows,
  normalizeCurrencyExchangeConfig,
  normalizeBetaConfig,
  normalizeEconomyConfig,
} from '../js/data/config.js';
import * as World from '../js/core/world.js';
import * as Managers from '../js/core/managers.js';
import { managerProfile } from '../js/data/managers.js';
import { incidentAlerts } from '../js/core/events.js';
import * as Trade from '../js/core/trade.js';
import * as Bunkers from '../js/core/bunkers.js';
import * as Net from '../js/net/server.js';
import { CITIES, CITY_BY_ID, PRESTIGE, prestigeMultiplier } from '../js/data/world.js';
import {
  CITY_BIOMES,
  CITY_GENERATION_DEFAULTS,
  applyCityGenerationConfig,
  cityBiome,
  cityGenerationConfig,
  cityGenerationFromRows,
  citySeed,
  mulberry32,
  normalizeCityGenerationConfig,
} from '../js/data/cityGen.js';
import {
  ARCHETYPE_WORLD,
  CITY_MAP_ARCHETYPES,
  CITY_MAP_ARCHETYPE_BY_ID,
} from '../js/map/archetypes.js';
import {
  applyCityMapOverrides,
  cityMapEntry,
  cityMapManifestSeed,
  cityMapOverridesFromRows,
  defaultCityBlueprint,
  loadCityMapManifest,
  normalizeCityMapManifest,
  normalizeCityMapOverrides,
  setCityMapManifest,
} from '../js/map/cities.js';
import {
  cityLayout,
  cityPanBounds,
  cityZoneState,
  lockedZoneAt,
} from '../js/map/layout.js';
import { arrangeSlots, districtMetrics } from '../js/map/geometry.js';
import { WorldCamera } from '../js/map/camera.js';
import * as MapMech from '../js/map/mechanics.js';
import { BUNKERS, BUNKER_CHALLENGE_MS, BUNKER_COOLDOWN_MS } from '../js/data/bunkers.js';
import { prestigeInfo } from '../js/core/meta.js';

let passed = 0;
const failures = [];

function check(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (error) {
    failures.push({ name, message: error.message });
    console.error(`FAIL  ${name}\n        ${error.message}`);
  }
}

async function checkAsync(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (error) {
    failures.push({ name, message: error.message });
    console.error(`FAIL  ${name}\n        ${error.message}`);
  }
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

function near(actual, expected, tolerance = 1e-6) {
  return Math.abs(actual - expected) <= Math.max(1, Math.abs(expected)) * tolerance;
}

const T0 = 1_700_000_000_000;
const WEEK = GAME.weekMs;

function freshGame() {
  const state = createInitialState(T0);
  addMoney(state, 'cash', 2_000_000);
  addMoney(state, 'rubies', 5_000);
  addMoney(state, 'gold', 500_000);
  return state;
}

function seedWorker(state, id, overrides = {}) {
  const worker = {
    id,
    name: id,
    portrait: '🧑',
    role: 'Cook',
    rarity: 'common',
    level: 1,
    duplicates: 0,
    assignedTo: null,
    slot: null,
    acquiredAt: T0,
    ...overrides,
  };
  state.workers[worker.id] = worker;
  state.workerOrder.push(worker.id);
  return worker;
}

/** A test-VIP game with one open, productive business. */
function vipGame(now = T0) {
  const state = createInitialState(now);
  addMoney(state, 'cash', 2_000_000);
  addMoney(state, 'gems', 10_000);
  Biz.openBusiness(state, 'area1-b1', now);
  Biz.buyStation(state, 'area1-b1', 0, now);
  assert(Vip.toggleVipTesting(state, now).ok, 'test VIP should activate');
  return state;
}

/* ---------------------------------------------------------------- content */

check('content: 7 districts and 106 businesses', () => {
  const state = createInitialState(T0);
  assert(Object.keys(state.districts).length === 7, 'district count');
  assert(Object.keys(state.businesses).length === 106, `business count was ${Object.keys(state.businesses).length}`);
  assert(BUSINESS_BY_ID['area7-b35'], 'last business exists');
  assert(BUSINESS_BY_ID['area1-b1'].stationNames.length === 6, 'six stations');
});

check('content: only Area 1 starts unlocked and no foreign currency is earned', () => {
  const state = freshGame();
  assert(state.districts.area1.unlocked, 'area1 unlocked');
  assert(!state.districts.area2.unlocked, 'area2 locked');
  const before = balanceOf(state, 'gold');
  tick(state, 10_000, T0);
  assert(balanceOf(state, 'gold') === before, 'gold must not accrue while area2 is locked');
});

/* -------------------------------------------------------------- founding */

check('business: first business in a district is free, later ones cost', () => {
  const state = freshGame();
  const store = Biz.openBusiness(state, 'area1-b2', T0);
  assert(store.ok, `founding open failed: ${store.reason}`);
  assert(store.cost === 0, 'founding business must be free');
  assert(state.districts.area1 && state.businesses['area1-b2'].unlocked, 'store unlocked');
  assert(!state.businesses['area1-b1'].unlocked, 'others stay locked');

  const cafe = Biz.openBusiness(state, 'area1-b1', T0);
  assert(cafe.ok, `second open failed: ${cafe.reason}`);
  assert(cafe.cost === BUSINESS_BY_ID['area1-b1'].unlockCost, 'second costs its listed price');
});

check('business: cannot open a business in a locked district', () => {
  const state = freshGame();
  const result = Biz.openBusiness(state, 'area2-b1', T0);
  assert(!result.ok && result.reason === 'district-locked', `unexpected: ${result.reason}`);
});

/* -------------------------------------------------------------- stations */

check('stations: sequential purchases, income and upgrades', () => {
  const state = freshGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  const business = state.businesses['area1-b1'];

  const blocked = Biz.buyStation(state, 'area1-b1', 1, T0);
  assert(!blocked.ok && blocked.reason === 'requires-previous-station', `expected lock, got ${blocked.reason}`);

  const first = Biz.buyStation(state, 'area1-b1', 0, T0);
  assert(first.ok, `first station failed: ${first.reason}`);
  assert(business.stations[0].units === 1, 'station built');
  assert(first.cost === 60, `first station cost ${first.cost}`);

  const second = Biz.buyStation(state, 'area1-b1', 1, T0);
  assert(second.ok, `second station failed: ${second.reason}`);
  assert(second.cost > first.cost, 'station costs increase');

  const incomeBefore = Biz.incomeOf(state, business, T0);
  assert(incomeBefore > 0, 'income after building');

  const upgrade = Biz.upgradeStationAt(state, 'area1-b1', 1, T0);
  assert(upgrade.ok, `upgrade failed: ${upgrade.reason}`);
  assert(upgrade.level === 1, `level ${upgrade.level}`);
  assert(Biz.incomeOf(state, business, T0) > incomeBefore, 'upgrade raises income');

  const duplicateBuild = Biz.buyStation(state, 'area1-b1', 0, T0);
  assert(!duplicateBuild.ok, 'a station cannot be built twice');
});

check('stations: unaffordable purchase is refused without spending', () => {
  const state = createInitialState(T0);
  Biz.openBusiness(state, 'area1-b1', T0);
  const balance = balanceOf(state, 'cash');
  const result = Biz.buyStation(state, 'area1-b1', 0, T0);
  assert(!result.ok && result.reason === 'insufficient-funds', `unexpected: ${result.reason}`);
  assert(balanceOf(state, 'cash') === balance, 'balance unchanged');
});

/* ---------------------------------------------------------------- income */

check('income: tick credits the district currency once and matches snapshots', () => {
  const state = freshGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  for (let index = 0; index < 6; index += 1) Biz.buyStation(state, 'area1-b1', index, T0);

  const before = balanceOf(state, 'cash');
  const expected = Biz.incomeOf(state, state.businesses['area1-b1'], T0) * 60;
  tick(state, 60_000, T0);
  const gained = balanceOf(state, 'cash') - before;
  assert(gained > 0, 'income was credited');
  assert(near(gained, expected, 0.02), `tick credited ${gained}, expected ${expected}`);

  const snapshot = Biz.businessSnapshot(state, 'area1-b1', T0);
  assert(near(snapshot.income, Biz.incomeOf(state, state.businesses['area1-b1'], T0)), 'snapshot income consistent');
  assert(near(Biz.districtSummary(state, 'area1', T0).income, snapshot.income), 'district income consistent');
  assert(near(snapshot.incomePerMinute, snapshot.income * 60), 'per-minute math');
});

/* ---------------------------------------------------------------- leases */

check('lease: charged once per period and never twice', () => {
  const state = freshGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  Biz.buyStation(state, 'area1-b1', 0, T0);
  const business = state.businesses['area1-b1'];
  business.lease.startAt = T0 - WEEK - 1000;

  const before = balanceOf(state, 'cash');
  const events = Biz.settleLeases(state, T0, { maxPeriods: 3 });
  assert(events.length === 1 && events[0].ok, `settle failed: ${JSON.stringify(events)}`);
  assert(balanceOf(state, 'cash') < before, 'rent debited');
  assert(business.lease.paidPeriods.length === 1, 'one period paid');

  const again = Biz.settleLeases(state, T0, { maxPeriods: 3 });
  assert(again.length === 0, 'no second charge for the same period');
  assert(business.lease.paidPeriods.length === 1, 'still one period');
});

check('lease: delinquency stops income, grace halves it, payment restores it', () => {
  const state = freshGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  for (let index = 0; index < 4; index += 1) Biz.buyStation(state, 'area1-b1', index, T0);
  const business = state.businesses['area1-b1'];
  business.lease.startAt = T0 - 1000;

  const current = Biz.incomeOf(state, business, T0);
  assert(Biz.leaseStateOf(business, T0).status === 'current', 'lease should start current');
  business.lease.startAt = T0 - WEEK * 1.5;
  const grace = Biz.incomeOf(state, business, T0);
  assert(near(grace, current * 0.5, 0.001), `grace should halve output (${grace} vs ${current})`);

  business.lease.startAt = T0 - WEEK * 6;
  state.wallets.cash.balance = 0;
  assert(Biz.leaseStateOf(business, T0).status === 'delinquent', 'should be delinquent');
  assert(Biz.incomeOf(state, business, T0) === 0, 'delinquent income is suspended');

  addMoney(state, 'cash', 1_000_000);
  const paid = Biz.payOverdue(state, 'area1-b1', T0);
  assert(paid.ok, `payOverdue failed: ${paid.reason}`);
  assert(Biz.leaseStateOf(business, T0).status === 'current', `status ${Biz.leaseStateOf(business, T0).status}`);
  assert(Biz.incomeOf(state, business, T0) > 0, 'income restored');
});

/* ------------------------------------------------------------- ownership */

check('ownership: 75% stations, buyout ends rent and persists', () => {
  const state = freshGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  const business = state.businesses['area1-b1'];

  for (let index = 0; index < 3; index += 1) Biz.buyStation(state, 'area1-b1', index, T0);
  assert(!Biz.buyoutPriceFor(state, 'area1-b1').eligible, '3/6 is below the threshold');
  const refused = Biz.buyBuilding(state, 'area1-b1', T0);
  assert(!refused.ok && refused.reason === 'station-threshold-not-met', `unexpected: ${refused.reason}`);

  for (let index = 3; index < 5; index += 1) Biz.buyStation(state, 'area1-b1', index, T0);
  const quote = Biz.buyoutPriceFor(state, 'area1-b1');
  assert(quote.eligible, '5/6 qualifies');
  const rent = Biz.weeklyRent(state, business, T0);
  assert(rent > 0, 'rent before buyout');

  const purchase = Biz.buyBuilding(state, 'area1-b1', T0);
  assert(purchase.ok, `buyout failed: ${purchase.reason}`);
  assert(business.owned, 'owned flag');
  assert(Biz.weeklyRent(state, business, T0) === 0, 'no rent after buyout');
  assert(business.lease.active === false, 'lease terminated');

  const before = balanceOf(state, 'cash');
  business.lease.startAt = T0 - WEEK * 4;
  const events = Biz.settleLeases(state, T0 + WEEK * 4, { maxPeriods: 3 });
  assert(events.length === 0, 'owned building is never charged');
  assert(balanceOf(state, 'cash') === before, 'no rent debited after ownership');

  assert(Biz.incomeOf(state, business, T0) > 0, 'still earning');
  const ownedSnapshot = Biz.businessSnapshot(state, 'area1-b1', T0);
  assert(ownedSnapshot.owned && ownedSnapshot.rent === 0, 'snapshot reflects ownership');
});

/* ----------------------------------------------------------------- draws */

check('draws: premium 5x spends gems and returns 5 real results', () => {
  const state = freshGame();
  addMoney(state, 'gems', GAME.premiumDrawCost);
  const before = balanceOf(state, 'gems');
  const result = Workers.drawWorkers(state, 'premium', T0);
  assert(result.ok, `draw failed: ${result.reason}`);
  assert(result.results.length === 5, `got ${result.results.length} results`);
  assert(balanceOf(state, 'gems') === before - GAME.premiumDrawCost, 'gems spent once');
  for (const entry of result.results) {
    assert(['common', 'uncommon', 'rare', 'epic', 'legendary', 'mythic'].includes(entry.rarity), `bad rarity ${entry.rarity}`);
    assert(state.workers[entry.worker.id], 'worker stored');
  }
  assert(Object.keys(state.workers).length > 0, 'roster grew');
});

check('draws: standard 10x costs 10 units and guarantees a rare', () => {
  const state = freshGame();
  const offer = Workers.drawOffer(state, 'ten');
  const before = balanceOf(state, offer.currency);
  const result = Workers.drawWorkers(state, 'ten', T0);
  assert(result.ok, `draw failed: ${result.reason}`);
  assert(result.results.length === 10, `got ${result.results.length}`);
  assert(balanceOf(state, offer.currency) === before - offer.cost, `cost mismatch ${offer.cost}`);
  const ranks = { common: 0, uncommon: 1, rare: 2, epic: 3, legendary: 4, mythic: 5 };
  assert(result.results.some((entry) => ranks[entry.rarity] >= 2), 'guaranteed rare missing');
});

check('draws: duplicates convert into fragments', () => {
  const state = freshGame();
  const first = Workers.drawWorkers(state, 'single', T0, () => 0);
  assert(first.ok, 'first draw');
  const workerId = first.results[0].worker.id;
  const fragments = state.fragments;
  const second = Workers.drawWorkers(state, 'single', T0, () => 0);
  assert(second.ok, 'second draw');
  assert(second.results[0].duplicate, 'same character should be a duplicate');
  assert(state.fragments > fragments, 'fragments granted');
  assert(state.workers[workerId].duplicates >= 1, 'duplicate counter');
  assert(Object.keys(state.workers).length === 1, 'no duplicate worker instance');
});

check('draws: odds tables are real percentages', () => {
  const state = freshGame();
  const odds = Workers.oddsTable(state, 'premium');
  const total = odds.reduce((sum, row) => sum + row.percent, 0);
  assert(near(total, 100, 0.001), `odds sum to ${total}`);
  assert(odds.length === 6, 'six rarities');
  const standard = STANDARD_ODDS.reduce((sum, entry) => sum + entry.weight, 0);
  assert(near(standard, 100, 0.001), `standard weights ${standard}`);
});

check('pity: hard pity forces a legendary and persists', () => {
  const state = freshGame();
  state.pity.standard.drawsSinceTarget = TOOLKIT_CONFIG.draws.pity.hardPity - 1;
  const result = Workers.drawWorkers(state, 'single', T0, () => 0.5);
  assert(result.ok, 'draw ok');
  assert(result.results.some((entry) => entry.rarity === 'legendary' || entry.rarity === 'mythic'), `pity failed: ${result.results.map((r) => r.rarity)}`);
  assert(state.pity.standard.drawsSinceTarget === 0, 'pity reset after legendary');
  assert(state.pity.standard.totalDraws === 1, 'pity draw counted');
});

check('pity: guaranteed epic after 30 draws without one', () => {
  const state = freshGame();
  state.drawCounters.standard.sinceEpic = 29;
  const result = Workers.drawWorkers(state, 'single', T0, () => 0.999);
  assert(result.ok, 'draw ok');
  assert(result.results.some((entry) => ['epic', 'legendary', 'mythic'].includes(entry.rarity)), `no epic: ${result.results.map((r) => r.rarity)}`);
  assert(state.drawCounters.standard.sinceEpic === 0, 'epic counter reset');
});

/* ------------------------------------------------------- worker handling */

check('workers: assignment changes income and moves between businesses', () => {
  const state = freshGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  Biz.openBusiness(state, 'area1-b2', T0);
  for (let index = 0; index < 2; index += 1) Biz.buyStation(state, 'area1-b1', index, T0);
  Biz.buyStation(state, 'area1-b2', 0, T0);

  addMoney(state, 'gems', GAME.premiumDrawCost);
  const draw = Workers.drawWorkers(state, 'premium', T0);
  const worker = draw.results[0].worker;
  const first = state.businesses['area1-b1'];
  const second = state.businesses['area1-b2'];
  const before = Biz.incomeOf(state, first, T0);

  const assigned = Workers.assignWorker(state, worker.id, 'area1-b1', 0);
  assert(assigned.ok, `assign failed: ${assigned.reason}`);
  assert(Biz.incomeOf(state, first, T0) > before, 'assignment raises income');
  assert(state.workers[worker.id].assignedTo === 'area1-b1', 'worker assignment stored');

  const moved = Workers.assignWorker(state, worker.id, 'area1-b2', 0);
  assert(moved.ok, `move failed: ${moved.reason}`);
  assert(first.assignments[0] === null, 'old slot cleared');
  assert(second.assignments[0] === worker.id, 'new slot filled');
  assert(near(Biz.incomeOf(state, first, T0), before), 'old business lost the bonus');

  const removed = Workers.unassignWorker(state, worker.id);
  assert(removed.ok, 'unassign ok');
  assert(state.workers[worker.id].assignedTo === null, 'unassigned');
});

check('workers: levelling spends fragments and respects max level', () => {
  const state = freshGame();
  addMoney(state, 'gems', GAME.premiumDrawCost);
  const draw = Workers.drawWorkers(state, 'premium', T0);
  const worker = draw.results[0].worker;
  state.fragments = 100_000;
  const bonusBefore = Workers.workerBonusValue(worker);
  const level = Workers.levelWorker(state, worker.id);
  assert(level.ok, `level failed: ${level.reason}`);
  assert(worker.level === 2, `level ${worker.level}`);
  assert(Workers.workerBonusValue(worker) > bonusBefore, 'bonus grows');

  worker.level = Workers.workerRarity(worker).maxLevel;
  const maxed = Workers.levelWorker(state, worker.id);
  assert(!maxed.ok && maxed.reason === 'max-level', `expected max-level, got ${maxed.reason}`);
});

check('workers: slots can be expanded to the cap', () => {
  const state = freshGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  const business = state.businesses['area1-b1'];
  while (business.slots < GAME.maxWorkerSlots) {
    const result = Biz.addWorkerSlot(state, 'area1-b1');
    assert(result.ok, `slot failed: ${result.reason}`);
  }
  assert(business.slots === GAME.maxWorkerSlots, 'max slots');
  assert(business.assignments.length === GAME.maxWorkerSlots, 'assignment array resized');
  const extra = Biz.addWorkerSlot(state, 'area1-b1');
  assert(!extra.ok && extra.reason === 'max-slots', 'cap enforced');
});

check('workers: every role and business category has a specialty', () => {
  const roles = [...new Set(Object.values(CHARACTER_BY_ID).map((character) => character.role))];
  const missingRoles = roles.filter((role) => !SYNERGY_BY_ROLE[role]);
  assert(missingRoles.length === 0, `missing role synergy: ${missingRoles.join(', ')}`);
  const templates = [...new Set(Object.values(BUSINESS_BY_ID).map((def) => def.templateId))];
  const missingBusinesses = templates.filter((template) => !SYNERGY_BY_BUSINESS[template]);
  assert(missingBusinesses.length === 0, `missing business synergy: ${missingBusinesses.join(', ')}`);
});

check('workers: auto-assign fills the highest-earning slots with the strongest free workers', () => {
  const state = freshGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  Biz.openBusiness(state, 'area1-b2', T0);
  Biz.buyStation(state, 'area1-b1', 0, T0);
  Biz.buyStation(state, 'area1-b2', 0, T0);
  Biz.buyStation(state, 'area1-b2', 1, T0);
  seedWorker(state, 'test-seat', { rarity: 'common', level: 1, role: 'Stocker', assignedTo: 'area1-b2', slot: 0 });
  state.businesses['area1-b2'].assignments[0] = 'test-seat';
  seedWorker(state, 'test-weak', { rarity: 'common', level: 1, role: 'Cook' });
  seedWorker(state, 'test-strong', { rarity: 'legendary', level: 50, role: 'Master Chef' });

  const result = Workers.autoAssignBest(state, T0);
  assert(result.ok && result.count === 2, `assigned ${result.count}: ${result.reason}`);
  assert(state.businesses['area1-b2'].assignments[1] === 'test-strong', 'strongest goes to the top earner');
  assert(state.businesses['area1-b1'].assignments[0] === 'test-weak', 'weaker worker takes the lower slot');
});

check('workers: auto-assign refuses cleanly with no workers or no open slots', () => {
  const noSlots = freshGame();
  seedWorker(noSlots, 'test-waiting');
  const refused = Workers.autoAssignBest(noSlots, T0);
  assert(!refused.ok && refused.reason === 'no-slots' && refused.count === 0, `expected no-slots, got ${refused.reason}`);

  const nobody = freshGame();
  Biz.openBusiness(nobody, 'area1-b1', T0);
  const empty = Workers.autoAssignBest(nobody, T0);
  assert(!empty.ok && empty.reason === 'no-workers' && empty.count === 0, `expected no-workers, got ${empty.reason}`);
});

check('workers: UI exposes direct assign, auto-assign, filters, sorting and the gem draw', () => {
  const state = freshGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  Biz.openBusiness(state, 'area1-b2', T0);
  Biz.buyStation(state, 'area1-b1', 0, T0);
  Biz.buyStation(state, 'area1-b2', 0, T0);
  seedWorker(state, 'ui-cook', { role: 'Cook', rarity: 'rare', level: 4 });
  seedWorker(state, 'ui-manager', { role: 'Manager', rarity: 'uncommon', level: 2, assignedTo: 'area1-b1', slot: 0 });
  state.businesses['area1-b1'].assignments[0] = 'ui-manager';

  const html = UI.workersScreen(state, { filter: 'all', sort: 'output' });
  assert(html.includes('Auto-Assign Best') && html.includes('data-action="autoAssignBest"'), 'auto-assign header action');
  assert(html.includes('data-action="workerAssignMenu"'), 'direct assign button');
  assert(!html.includes('assign inside a business'), 'passive assign copy removed');
  assert(html.includes('data-action="setWorkerFilter"') && html.includes('data-filter="unassigned"'), 'filter pills');
  assert(html.includes('data-action="setWorkerSort"') && html.includes('data-sort="output"') && html.includes('>Output %<'), 'sort pills');
  assert(html.includes('Synergy: Food &amp; Dining'), 'role synergy tag');
  assert(html.includes('class="btn gem"') && html.includes('data-action="drawConfirm"'), 'purple gem draw button');

  const unassigned = UI.workersScreen(state, { filter: 'unassigned' });
  assert(unassigned.includes('ui-cook') && !unassigned.includes('ui-manager'), 'unassigned filter');
  const assigned = UI.workersScreen(state, { filter: 'assigned' });
  assert(assigned.includes('ui-manager') && !assigned.includes('ui-cook'), 'assigned filter');

  const quick = UI.modalWorkerAssign(state, 'ui-cook', T0);
  assert(quick.includes('Assign ui-cook') && quick.includes('data-action="assignWorker"'), 'quick assign modal');
  assert(quick.includes('is-synergy') && quick.includes('Food &amp; Dining match'), 'matching business highlighted');

  const confirm = UI.modalDrawConfirm(state, 'premium');
  assert(confirm.includes('Spend 250 Gems for Premium 5× Draw?'), 'gem spend confirmation copy');
  assert(confirm.includes('>Cancel<') && confirm.includes('>Confirm<'), 'confirm and cancel actions');
  assert(confirm.includes('data-action="confirmDraw"'), 'confirm draw action');
});

/* -------------------------------------------------------------- districts */

check('districts: gating needs operational businesses and income', () => {
  const state = freshGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  Biz.openBusiness(state, 'area1-b2', T0);
  for (const id of ['area1-b1', 'area1-b2']) {
    for (let index = 0; index < 4; index += 1) Biz.buyStation(state, id, index, T0);
  }
  const info = districtUnlockInfo(state, 'area2', T0);
  assert(info.checks.length === 3, 'three checks');
  assert(info.checks.every((entry) => entry.met), `checks: ${info.checks.map((entry) => `${entry.key}:${entry.met}`)}`);
  assert(info.canUnlock, 'can unlock');

  const before = balanceOf(state, 'cash');
  const goldBefore = balanceOf(state, 'gold');
  const result = unlockDistrict(state, 'area2', T0);
  assert(result.ok, `unlock failed: ${result.reason}`);
  assert(state.districts.area2.unlocked, 'area2 unlocked');
  assert(balanceOf(state, 'cash') === before - DISTRICT_BY_ID.area2.unlockCost, 'price charged once');
  assert(balanceOf(state, 'gold') === goldBefore + DISTRICT_BY_ID.area2.seed.amount, 'seed gold granted');

  const again = unlockDistrict(state, 'area2', T0);
  assert(!again.ok && again.reason === 'already-unlocked', 'cannot pay twice');
});

check('districts: Area 3 stays locked until Area 2 produces gold', () => {
  const state = freshGame();
  const info = districtUnlockInfo(state, 'area3', T0);
  assert(!info.canUnlock, 'area3 must not be unlockable at the start');
  const result = unlockDistrict(state, 'area3', T0);
  assert(!result.ok, 'unlock refused');
});

/* ---------------------------------------------------------------- offline */

check('offline: paid once, capped, and never duplicated', () => {
  const state = freshGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  for (let index = 0; index < 4; index += 1) Biz.buyStation(state, 'area1-b1', index, T0);

  const before = balanceOf(state, 'cash');
  const report = applyOfflineIncome(state, 3 * 60 * 60 * 1000, T0);
  assert(report.paid, 'offline paid');
  assert(report.amounts.cash > 0, 'cash credited');
  assert(report.cappedMs <= GAME.offlineCapMs, 'cap respected');
  assert(balanceOf(state, 'cash') > before, 'balance increased');

  const snapshot = balanceOf(state, 'cash');
  const second = applyOfflineIncome(state, 0, T0);
  assert(!second.paid, 'no second payout for zero elapsed time');
  assert(balanceOf(state, 'cash') === snapshot, 'balance unchanged');
});

/* ------------------------------------------------------------- save/load */

check('save: round-trips progress without duplicating income or rent', () => {
  const state = freshGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  for (let index = 0; index < 5; index += 1) Biz.buyStation(state, 'area1-b1', index, T0);
  Biz.buyStation(state, 'area1-b1', 5, T0);
  Biz.buyBuilding(state, 'area1-b1', T0);
  addMoney(state, 'gems', GAME.premiumDrawCost);
  const draw = Workers.drawWorkers(state, 'premium', T0);
  Workers.assignWorker(state, draw.results[0].worker.id, 'area1-b1', 0);
  tick(state, 30_000, T0);
  state.businesses['area1-b1'].lease.startAt = T0 - WEEK - 1000;

  const balance = balanceOf(state, 'cash');
  const paidPeriods = state.businesses['area1-b1'].lease.paidPeriods.length;
  const workerCount = Object.keys(state.workers).length;

  const saved = saveState(state, T0 + 1000);
  assert(saved.ok, 'save ok');
  const loaded = loadState();
  assert(loaded && loaded.state, 'load ok');
  const restored = loaded.state;

  assert(balanceOf(restored, 'cash') === balance, 'balance preserved');
  assert(Object.keys(restored.workers).length === workerCount, 'workers preserved');
  assert(restored.businesses['area1-b1'].owned === true, 'ownership preserved');
  assert(restored.businesses['area1-b1'].lease.paidPeriods.length === paidPeriods, 'lease history preserved');
  assert(restored.workers[draw.results[0].worker.id].assignedTo === 'area1-b1', 'assignment preserved');

  const before = balanceOf(restored, 'cash');
  Biz.settleLeases(restored, T0 + 1000, { maxPeriods: 2 });
  assert(balanceOf(restored, 'cash') === before, 'owned building charged nothing after reload');
});

check('save: corrupt or empty data is repaired, not fatal', () => {
  const repaired = normalizeState({ businesses: {}, wallets: { cash: { balance: 'NaN' } }, districts: {} });
  assert(repaired.businesses['area1-b1'], 'businesses rebuilt');
  assert(repaired.districts.area1.unlocked, 'area1 available');
  assert(balanceOf(repaired, 'cash') === 0, 'invalid balance repaired');
  assert(Array.isArray(repaired.workerOrder), 'worker order array');
  const claimed = normalizeState({ redeemedCodes: [' admin1 ', 'ADMIN1', '', '  beta2 '] });
  assert(claimed.redeemedCodes.length === 2 && claimed.redeemedCodes[0] === 'ADMIN1' && claimed.redeemedCodes[1] === 'BETA2', 'promo claims normalized and deduplicated');
  assert(createInitialState(T0).pendingCloudSync === false, 'a fresh save starts cloud-synced');
  const queued = normalizeState({ pendingCloudSync: true });
  assert(queued.pendingCloudSync === true, 'a queued cloud sync survives load');
  assert(normalizeState({ pendingCloudSync: 'yes' }).pendingCloudSync === false, 'a non-boolean flag stays off');
});

check('save: export and import keep the empire intact', () => {
  const state = freshGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  Biz.buyStation(state, 'area1-b1', 0, T0);
  const text = exportSave(state);
  assert(typeof text === 'string' && text.length > 100, 'export produced JSON');
  const imported = importSave(text);
  assert(imported.ok, `import failed: ${imported.reason}`);
  assert(imported.state.businesses['area1-b1'].unlocked, 'business unlocked after import');
  assert(imported.state.businesses['area1-b1'].stations[0].units === 1, 'stations preserved');
});

check('economy: spending is validated and cannot go negative', () => {
  const state = freshGame();
  const balance = balanceOf(state, 'cash');
  const failed = spendMoney(state, 'cash', balance + 1);
  assert(!failed.ok, 'overspend refused');
  assert(balanceOf(state, 'cash') === balance, 'balance unchanged');
  assert(!addMoney(state, 'cash', -100), 'negative credit refused');
  assert(!addMoney(state, 'nonsense', 10), 'unknown currency refused');
});

/* ---------------------------------------------------- regression: audit */

check('business: a non-founding index-0 business still costs money', () => {
  const state = freshGame();
  const barber = Biz.openBusiness(state, 'area1-b3', T0);
  assert(barber.ok && barber.cost === 0, 'founding choice must be free');
  const cafe = Biz.openBusiness(state, 'area1-b1', T0);
  assert(cafe.ok, `cafe open failed: ${cafe.reason}`);
  assert(cafe.cost === BUSINESS_BY_ID['area1-b1'].unlockCost && cafe.cost > 0, `unchosen starter cost ${cafe.cost}`);
});

check('lease: rent uses gross income and never drops when suspended', () => {
  const state = freshGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  for (let index = 0; index < 4; index += 1) Biz.buyStation(state, 'area1-b1', index, T0);
  const business = state.businesses['area1-b1'];

  business.lease.startAt = T0 - 1000;
  const current = Biz.weeklyRent(state, business);
  assert(current > BUSINESS_BY_ID['area1-b1'].leaseBase, `rent ${current} should exceed the base`);

  business.lease.startAt = T0 - WEEK * 6;
  state.wallets.cash.balance = 0;
  assert(Biz.leaseStateOf(business, T0).status === 'delinquent', 'should be delinquent');
  assert(Biz.weeklyRent(state, business) === current, 'delinquency must not discount rent');
});

check('ownership: buyout is refused while rent is in arrears', () => {
  const state = freshGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  for (let index = 0; index < 5; index += 1) Biz.buyStation(state, 'area1-b1', index, T0);
  const business = state.businesses['area1-b1'];
  business.lease.startAt = T0 - WEEK * 6;
  state.wallets.cash.balance = 0;

  const result = Biz.buyBuilding(state, 'area1-b1', T0);
  assert(!result.ok && result.reason === 'lease-in-arrears', `expected arrears block, got ${result.reason}`);
  assert(!business.owned, 'building must stay leased');
});

check('economy: station, upgrade and buyout spending is recorded', () => {
  const state = freshGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  const spent0 = state.stats.spent.cash ?? 0;

  const station = Biz.buyStation(state, 'area1-b1', 0, T0);
  assert(station.ok, 'station bought');
  assert(state.stats.spent.cash === spent0 + station.cost, `station spend ${state.stats.spent.cash - spent0}`);

  const upgrade = Biz.upgradeStationAt(state, 'area1-b1', 0, T0);
  assert(upgrade.ok, 'station upgraded');
  assert(state.stats.spent.cash === spent0 + station.cost + upgrade.cost, 'upgrade spend recorded');

  for (let index = 1; index < 5; index += 1) Biz.buyStation(state, 'area1-b1', index, T0);
  const beforeBuyout = state.stats.spent.cash;
  const purchase = Biz.buyBuilding(state, 'area1-b1', T0);
  assert(purchase.ok, `buyout failed: ${purchase.reason}`);
  assert(state.stats.spent.cash === beforeBuyout + purchase.price, 'buyout spend recorded');
});

check('offline: capped at 15 minutes, leases pause, timestamp is stamped', () => {
  const state = freshGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  for (let index = 0; index < 4; index += 1) Biz.buyStation(state, 'area1-b1', index, T0);
  const business = state.businesses['area1-b1'];
  const startAt = business.lease.startAt;
  const now = T0 + 30 * 60 * 1000;
  // Idle incidents resolve after the payout, so snapshot the rate the report
  // was calculated from before any weather front can reduce it.
  const expectedRate = Biz.grossIncomeOf(state, business);

  const report = applyOfflineIncome(state, 30 * 60 * 1000, now);
  assert(report.paid, 'offline income paid');
  assert(report.leasesPaused === 1, `paused ${report.leasesPaused} leases`);
  assert(business.lease.startAt === startAt + 30 * 60 * 1000, 'lease start moved by the absence');
  assert(report.cappedMs === GAME.offlineCapMs, `cap ${report.cappedMs}`);
  assert(state.lastSeenAt === now, 'lastSeen stamped so a reload cannot re-claim');

  const expected = Math.floor(expectedRate * (GAME.offlineCapMs / 1000) * GAME.offlineEfficiency);
  assert(Math.abs(report.amounts.cash - expected) <= 1, `paid ${report.amounts.cash}, expected ${expected}`);

  const again = applyOfflineIncome(state, 1000, now + 1000);
  assert(!again.paid, 'a short gap pays nothing');
});

check('offline: a grace-period business still earns its gross offline', () => {
  const state = freshGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  for (let index = 0; index < 4; index += 1) Biz.buyStation(state, 'area1-b1', index, T0);
  const business = state.businesses['area1-b1'];
  business.lease.startAt = T0 - WEEK * 2.5;
  state.wallets.cash.balance = 0;
  assert(Biz.leaseStateOf(business, T0).status === 'grace', 'setup grace');

  const report = applyOfflineIncome(state, 30 * 60 * 1000, T0 + 30 * 60 * 1000);
  assert(report.paid && report.amounts.cash > 0, 'gross offline income paid');
});

check('draws: a refused draw cannot advance pity or the epic counter', () => {
  const state = createInitialState(T0);
  addMoney(state, 'gems', 1);
  const epicBefore = state.drawCounters.premium.sinceEpic;
  const pityBefore = state.pity.premium.totalDraws;

  const result = Workers.drawWorkers(state, 'premium', T0);
  assert(!result.ok && result.reason === 'insufficient-funds', `got ${result.reason}`);
  assert(state.drawCounters.premium.sinceEpic === epicBefore, 'epic counter unchanged');
  assert(state.pity.premium.totalDraws === pityBefore, 'pity unchanged');
});

check('save: normalisation clamps speeds, levels and future timestamps', () => {
  const future = Date.now() + 86_400_000;
  const repaired = normalizeState({
    settings: { speed: 99 },
    lastSeenAt: future,
    lastTickAt: -50,
    pendingIncome: { cash: 'NaN', gold: 0.5 },
    workers: { test: { id: 'test', rarity: 'common', level: 999 } },
  });
  assert(repaired.settings.speed === 1, `speed ${repaired.settings.speed}`);
  assert(repaired.lastSeenAt <= Date.now(), 'future timestamp clamped');
  assert(repaired.lastTickAt >= 0, 'negative timestamp clamped');
  assert(repaired.workers.test.level === 20, `level ${repaired.workers.test.level}`);
  assert(repaired.pendingIncome.gold === 0.5 && repaired.pendingIncome.cash === undefined, 'pending carry sanitised');
});

check('balance: district unlock prices track the previous district income', () => {
  for (let index = 1; index < DISTRICTS.length; index += 1) {
    const previous = DISTRICTS[index - 1];
    const district = DISTRICTS[index];
    const fullWeekly = previous.businessCount * 93.5 * GAME.ratePerProductivity * previous.costScale * (GAME.weekMs / 1000);
    const weeks = district.unlockCost / fullWeekly;
    assert(weeks >= 0.7 && weeks <= 2.5, `${district.id} costs ${weeks.toFixed(2)} weeks of income`);
  }
});

check('balance: worker level costs stay bounded at max level', () => {
  const mythic = Workers.workerLevelCost({ rarity: 'mythic', level: 74 });
  assert(mythic <= GAME.workerLevelBase * GAME.workerLevelMultiplierCap * 4, `mythic cost ${mythic}`);
  const common = Workers.workerLevelCost({ rarity: 'common', level: 1 });
  assert(common === 6, `common level-1 cost ${common}`);
});

check('currencies: a spent-out premium currency stays visible', () => {
  const state = freshGame();
  state.wallets.rubies.balance = 0;
  assert(unlockedCurrencies(state).includes('rubies'), 'rubies should stay in the HUD');
});

/* --------------------------------------------------------------- store */

const stateSnapshot = (state) => JSON.stringify({
  wallets: state.wallets,
  stats: state.stats,
  businesses: state.businesses,
  districts: state.districts,
  workers: state.workers,
  pity: state.pity,
  fragments: state.fragments,
});

check('store: eight categories cover Gems and all seven currencies', () => {
  assert(STORE_CATEGORIES.length === 8, `categories ${STORE_CATEGORIES.length}`);
  const ids = STORE_CATEGORIES.map((entry) => entry.id);
  for (const id of ['gems', 'cash', 'gold', 'rubies', 'tokens', 'platinum', 'diamonds', 'credits']) {
    assert(ids.includes(id), `missing category ${id}`);
  }
  assert(STORE_PACKAGES.length === 41, `packages ${STORE_PACKAGES.length}`);
});

check('store: gem packages match the prototype tiers', () => {
  const expected = [
    ['gems-starter', 100, 0, '$0.99'],
    ['gems-small', 550, 50, '$4.99'],
    ['gems-medium', 1200, 200, '$9.99'],
    ['gems-large', 2500, 500, '$19.99'],
    ['gems-mega', 6500, 1500, '$49.99'],
    ['gems-ultimate', 15000, 5000, '$99.99'],
  ];
  const gems = Store.storePackages('gems');
  assert(gems.length === expected.length, `gem packs ${gems.length}`);
  for (const [id, base, bonus, price] of expected) {
    const entry = Store.storePackage(id);
    assert(entry, `missing ${id}`);
    assert(entry.base === base && entry.bonus === bonus, `${id} quantities`);
    assert(entry.price === price, `${id} price ${entry.price}`);
    assert(Store.packageTotal(entry) === base + bonus, `${id} total`);
  }
  assert(gems.filter((entry) => entry.featured).length === 1, 'one featured gem pack');
});

check('store: every category has five or more valid packages', () => {
  const ids = new Set();
  for (const category of STORE_CATEGORIES) {
    const packages = Store.storePackages(category.id);
    assert(packages.length >= 5, `${category.id} has ${packages.length}`);
    for (const entry of packages) {
      assert(!ids.has(entry.id), `duplicate id ${entry.id}`);
      ids.add(entry.id);
      assert(entry.category === category.id, `${entry.id} category`);
      assert(entry.base > 0 && entry.bonus >= 0, `${entry.id} quantities`);
      assert(Store.packageTotal(entry) === entry.base + entry.bonus, `${entry.id} total`);
      assert(/^\$\d+\.\d{2}$/.test(entry.price), `${entry.id} price ${entry.price}`);
      assert(typeof entry.available === 'boolean', `${entry.id} availability`);
      assert(entry.districtId === category.districtId, `${entry.id} district`);
    }
  }
  assert(ids.size === STORE_PACKAGES.length, 'package ids unique');
});

check('store: locked districts are detected but stay browsable', () => {
  const state = freshGame();
  assert(Store.storeDistrictLocked(state, Store.storePackage('cash-starter')) === false, 'Downtown is open');
  assert(Store.storeDistrictLocked(state, Store.storePackage('credits-starter')) === true, 'Metropolitan is locked');
  const credits = Store.storePackages('credits');
  assert(credits.every((entry) => entry.available), 'locked packs remain listed');
});

check('store: purchase attempt awards nothing and reports the preview notice', () => {
  const state = freshGame();
  const before = stateSnapshot(state);
  const result = Store.completeStorePurchase(state, 'gems-small');
  assert(!result.ok && result.reason === 'store-preview', `got ${result.reason}`);
  assert(result.message === Store.STORE_NOTICE, 'notice text');
  assert(stateSnapshot(state) === before, 'state must not change');
  assert(balanceOf(state, 'gems') === 0, 'no gems awarded');
});

check('store: rendering the storefront and dialogs mutates nothing', () => {
  const state = freshGame();
  const before = stateSnapshot(state);
  const html = UI.storeScreen(state, 'gems') + UI.storeScreen(state, 'credits') +
    UI.modalStorePurchase('gems-small') + UI.modalStoreUnavailable('gems-small');
  assert(html.includes('Purchases are currently unavailable'), 'notice copied into the dialog');
  assert(html.includes('Sovereign Credits'), 'all categories are offered');
  assert(html.includes('data-action="buyStorePackage"'), 'purchase buttons exist');
  assert(html.includes('placeholder'), 'prices labelled as placeholders');
  assert(!html.includes('Gem uses') && !html.includes('store-uses'), 'no inert Gem sinks card');
  assert(!html.includes('http://') && !html.includes('https://'), 'no external endpoints in store markup');
  assert(stateSnapshot(state) === before, 'render is read-only');
});

check('ui: settings disables unsupported alerts, copies IDs and collapses help', () => {
  const state = freshGame();
  const guest = UI.settingsScreen(state);
  assert(guest.includes('>Unavailable</button>'), 'unsupported alerts label');
  assert(guest.includes('is-unavailable') && /data-action="requestNotifications"[^>]*disabled/.test(guest), 'unsupported alerts disabled');
  assert(guest.includes('id="code-status"') && guest.includes('Enter a code to apply it.'), 'neutral code status');
  assert(Net.normalizePromoCode(' admin1 ') === 'ADMIN1', 'promo codes normalize');
  const rejected = UI.settingsScreen(state, { isAnonymous: true, userId: null }, { kind: 'bad', text: 'This code has expired' }, true);
  assert(rejected.includes('class="code-status bad"') && rejected.includes('This code has expired'), 'inline code error');
  assert(/data-action="redeemCode"[^>]*disabled/.test(rejected) && rejected.includes('>Checking…</button>'), 'redeem disabled in flight');
  assert(guest.includes('<details class="card howto-card" open>'), 'help expanded by default');
  assert(guest.includes('<summary class="card-head">') && guest.includes('collapse-chevron'), 'help header is tappable');
  assert(guest.includes('Link Google Account'), 'guest can link Google');

  const linked = UI.settingsScreen(state, { isAnonymous: false, email: 'founder@example.com', userId: '12345678-aaaa-bbbb-cccc-1234567890ab' });
  assert(linked.includes('Linked to Google'), 'linked status');
  assert(linked.includes('data-action="copyPlayerId" data-id="12345678-aaaa-bbbb-cccc-1234567890ab"'), 'full player id is copyable');
  assert(linked.includes('copy-glyph'), 'copy icon');
  assert(linked.includes('data-action="syncCloudSave"') && linked.includes('Sync Cloud Save'), 'sync cloud save action');
  assert(linked.includes('data-action="signOut"') && linked.includes('Sign Out'), 'sign out action');
  assert(!linked.includes('recoverGoogle'), 'recover is hidden when linked');
  const signedOut = Net.signOutAccount();
  assert(signedOut.ok && signedOut.status.isAnonymous && signedOut.status.userId === null, 'sign out clears the account session');

  const reset = UI.modalReset();
  assert(reset.includes('Are you sure? This will erase your current save data.'), 'reset warning');
  assert(reset.includes('>Cancel<') && reset.includes('>Confirm Reset<'), 'cancel and confirm');
  assert(reset.includes('class="btn danger" data-action="confirmReset"'), 'red confirm button');
});

await checkAsync('codes: the promo RPC normalizes, authenticates and returns the reward payload', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const reply = (body, status = 200) => ({ ok: status < 400, status, json: async () => body });
  globalThis.fetch = async (url, options = {}) => {
    const path = String(url);
    calls.push({ path, options });
    if (path.includes('/auth/v1/signup')) {
      return reply({
        access_token: 'header.payload.signature',
        refresh_token: 'refresh-token',
        expires_in: 3600,
        user: { id: 'promo-player' },
      });
    }
    if (path.endsWith('/rest/v1/rpc/redeem_promo_code')) {
      const sent = JSON.parse(options.body ?? '{}');
      if (sent.input_code === 'EXPIRED') return reply({ ok: false, error: 'This code has expired' });
      return reply({ ok: true, rewards: { gems: 75 }, description: 'Reticulating splines...' });
    }
    return reply({ message: 'unexpected request' }, 404);
  };
  try {
    const state = freshGame();
    state.redeemedCodes = ['ADMIN1'];
    const duplicate = await Net.redeemPromoCode(' admin1 ', state);
    assert(duplicate.reason === 'already-redeemed', 'claimed code is rejected locally');
    assert(calls.length === 0, 'local claim check makes no network call');

    const result = await Net.redeemPromoCode(' promo1 ', state);
    assert(result.ok && result.code === 'PROMO1' && result.rewards.gems === 75, 'RPC payload returned');
    assert(result.description === 'Reticulating splines...', 'RPC description returned');
    assert(calls[0].path.includes('/auth/v1/signup'), 'anonymous auth precedes the RPC');
    const rpc = calls.find((call) => call.path.endsWith('/rest/v1/rpc/redeem_promo_code'));
    assert(rpc && rpc.options.method === 'POST', 'promo RPC is a POST');
    assert(JSON.parse(rpc.options.body).input_code === 'PROMO1', 'RPC input_code is normalized');
    assert(String(rpc.options.headers.Authorization).startsWith('Bearer '), 'RPC carries the player JWT');

    const expired = await Net.redeemPromoCode('EXPIRED', state);
    assert(expired.online && !expired.ok && expired.error === 'This code has expired', 'specific RPC error is preserved');
  } finally {
    globalThis.fetch = originalFetch;
    Net.signOutAccount();
  }
});

check('ui: store balances compact, tabs stay balanced and insurance opens the desk', () => {
  const state = freshGame();
  addMoney(state, 'gems', 2_776_680_673);
  const html = UI.storeScreen(state, 'currencies', 'cash');
  assert(html.includes('>2.78B</strong>'), 'large Gem balance is compact');
  assert(html.includes('title="2,776,680,673 Gems"'), 'exact Gem balance remains available');
  assert(html.includes('>2.00M</strong>'), 'large cash balance is compact');
  assert(html.includes('title="2,000,000 Founder'), 'exact cash balance remains available');
  assert((html.match(/class="store-primary-tab/g) ?? []).length === 4, 'four primary store tabs');
  assert(html.includes('>Gems</button>') && html.includes('>Currencies</button>') && html.includes('>Services</button>') && html.includes('>VIP</button>'), 'compact tab labels');
  assert(html.includes('class="store-tab is-active"') && html.includes('data-action="storeCategory"'), 'active currency pill');
  assert(html.includes('style="--c:') && html.includes('store-tabs'), 'currency pills carry accents');

  const services = UI.storeScreen(state, 'services');
  assert(services.includes('Open Incident Desk'), 'direct incident desk label');
  assert(services.includes('class="btn primary store-buy" data-action="openIncidentDesk"'), 'full-width desk action');
});

check('store: the Gem wallet exists, persists and starts empty', () => {
  const state = freshGame();
  assert(state.wallets.gems, 'gems wallet');
  assert(balanceOf(state, 'gems') === 0, 'fresh gems balance');
  addMoney(state, 'gems', 250);
  saveState(state, T0);
  const loaded = loadState();
  assert(loaded && balanceOf(loaded.state, 'gems') === 250, 'gems survive a save round-trip');
  assert(loaded.state.wallets.rubies.balance === state.wallets.rubies.balance, 'other wallets intact');
});

check('exchange: the one-way ladder is strict and remote tuning falls back safely', () => {
  assert(EXCHANGE_TIERS.join('>') === 'cash>gold>rubies>tokens>platinum>diamonds>credits', 'strict order');
  assert(Exchange.exchangeSource('cash') === null, 'cash has no source');
  assert(Exchange.exchangeSource('gold') === 'cash', 'gold comes from cash');
  assert(Exchange.exchangeSource('credits') === 'diamonds', 'credits comes from diamonds');
  assert(Exchange.exchangeTargets().join(',') === 'gold,rubies,tokens,platinum,diamonds,credits', 'six upward targets');
  const parsed = normalizeCurrencyExchangeConfig({
    enabled: 'false',
    source_minutes: '60',
    target_minutes: '15',
    cost_escalation: '1.8',
    daily_cap: '3',
  });
  assert(parsed.enabled === false, 'boolean parsed');
  assert(parsed.sourceMinutes === 60 && parsed.targetMinutes === 15, 'minutes parsed');
  assert(parsed.costEscalation === 1.8 && parsed.dailyCap === 3, 'escalation and cap parsed');
  assert(normalizeCurrencyExchangeConfig({ source_minutes: 0 }).sourceMinutes === undefined, 'zero minutes ignored');
  const rows = currencyExchangeFromRows([
    { key: 'currency_exchange', value: { enabled: true, source_minutes: 90, target_minutes: 30 } },
    { key: 'currency_exchange_daily_cap', value: 2 },
    { key: 'currency_exchange_cost_escalation', value: 2 },
  ]);
  assert(rows.sourceMinutes === 90 && rows.dailyCap === 2 && rows.costEscalation === 2, 'row merge');
  applyCurrencyExchangeConfig({ source_minutes: 60, daily_cap: 2 });
  assert(GAME && Exchange.exchangeQuote(freshGame(), 'gold').reason === 'district-locked', 'live defaults still gate districts');
  applyCurrencyExchangeConfig(CURRENCY_EXCHANGE_DEFAULTS);
});

function exchangeGame({ targetProduction = true, targetBuilt = true } = {}) {
  const state = freshGame();
  addMoney(state, 'cash', 5_000_000);
  addMoney(state, 'gold', 5_000_000);
  state.districts.area2.unlocked = true;
  Biz.openBusiness(state, 'area1-b1', T0);
  for (let index = 0; index < 6; index += 1) Biz.buyStation(state, 'area1-b1', index, T0);
  if (!targetBuilt) return state;
  Biz.openBusiness(state, 'area2-b1', T0);
  if (targetProduction) {
    for (let index = 0; index < 6; index += 1) Biz.buyStation(state, 'area2-b1', index, T0);
  }
  return state;
}

check('exchange: cost is prior-tier 120m, payout is target-tier 30m and seed floors cover new districts', () => {
  const state = exchangeGame({ targetProduction: false });
  const sourceRate = Exchange.grossDistrictIncome(state, 'area1', T0);
  const quote = Exchange.exchangeQuote(state, 'gold', T0);
  assert(quote.ok, quote.reason);
  assert(quote.source === 'cash' && quote.target === 'gold', 'cash to gold');
  assert(quote.kind === 'seed', 'no target production gives a seed');
  assert(quote.payout === Exchange.starterSeedFloor('gold'), 'starter seed floor equals the first business and station');
  assert(quote.payout >= 540, `seed ${quote.payout}`);
  assert(near(quote.baseSourceCost, Math.max(sourceRate * 60 * 120, 1260), 1e-9), `base ${quote.baseSourceCost}`);
  assert(quote.cost >= quote.baseSourceCost, 'rounded cost');
  assert(quote.tradesUsed === 0 && quote.dailyCap === 5, 'fresh daily ledger');

  const built = exchangeGame();
  const targetRate = Exchange.grossDistrictIncome(built, 'area2', T0);
  const paid = Exchange.exchangeQuote(built, 'gold', T0);
  assert(paid.kind === 'production', 'production payout');
  assert(paid.payout === Math.max(1, Math.floor(targetRate * 60 * 30)), '30m target production');
});

check('exchange: live tuning changes the time-warp windows, escalation and cap', () => {
  const state = exchangeGame();
  const sourceRate = Exchange.grossDistrictIncome(state, 'area1', T0);
  const targetRate = Exchange.grossDistrictIncome(state, 'area2', T0);
  applyCurrencyExchangeConfig({ source_minutes: 60, target_minutes: 15, cost_escalation: 2, daily_cap: 2 });
  const quote = Exchange.exchangeQuote(state, 'gold', T0);
  assert(quote.ok, quote.reason);
  assert(near(quote.baseSourceCost, Math.max(sourceRate * 60 * 60, 1260), 1e-9), '60m source window');
  assert(quote.payout === Math.max(1, Math.floor(targetRate * 60 * 15)), '15m target window');
  assert(quote.dailyCap === 2, 'live daily cap');
  state.currencyExchangeTrades.gold = { date: Exchange.utcDateKey(T0), count: 1 };
  const escalated = Exchange.exchangeQuote(state, 'gold', T0);
  assert(near(escalated.cost, Math.ceil(escalated.baseSourceCost * 2), 1e-9), 'live 2x escalation');
  applyCurrencyExchangeConfig({ enabled: false });
  assert(Exchange.exchangeQuote(state, 'gold', T0).reason === 'exchange-disabled', 'live pause');
  applyCurrencyExchangeConfig(CURRENCY_EXCHANGE_DEFAULTS);
});

check('supply chains: live game_config defaults parse, merge and clamp', () => {
  const defaults = normalizeSupplyChainConfig(SUPPLY_CHAIN_DEFAULTS);
  assert(defaults.enabled === true && defaults.baseBonusPct === 15, 'safe defaults');
  assert(defaults.bonusPerTierPct === 10 && defaults.maxTier === 5, 'tier defaults');
  assert(defaults.contractMinutesRequired === 15 && defaults.contractGemReward === 10, 'contract defaults');
  const row = normalizeSupplyChainConfig({
    enabled: 'false',
    base_bonus_pct: '20',
    bonus_per_tier_pct: 6,
    max_tier: 3,
    contract_minutes_required: '20',
    contract_gem_reward: 12,
  });
  assert(row.enabled === false && row.baseBonusPct === 20 && row.bonusPerTierPct === 6, 'snake_case object');
  assert(row.maxTier === 3 && row.contractMinutesRequired === 20 && row.contractGemReward === 12, 'live contract tuning');
  const rows = supplyChainFromRows([
    { key: 'supply_chain_routes', value: { base_bonus_pct: 18, max_tier: 4 } },
    { key: 'supply_chain_bonus_per_tier_pct', value: 7 },
    { key: 'supply_chain_contract_gem_reward', value: 14 },
  ]);
  assert(rows.baseBonusPct === 18 && rows.bonusPerTierPct === 7, 'mixed rows merge');
  assert(rows.maxTier === 4 && rows.contractGemReward === 14, 'specific rows win');
  const applied = applySupplyChainConfig({ ...row, maxTier: 2, contractGemReward: 8 });
  assert(applied.baseBonusPct === 20 && applied.maxTier === 2 && applied.contractGemReward === 8, 'live tuning');
  applySupplyChainConfig(SUPPLY_CHAIN_DEFAULTS);
  assert(normalizeSupplyChainConfig({ max_tier: 9 }).maxTier === 5, 'tier cap clamps');
  assert(normalizeSupplyChainConfig({ contract_minutes_required: 0 }).contractMinutesRequired === undefined, 'invalid duration');
});

check('exchange: buying escalates that target cost, increments today and stops at the daily cap', () => {
  const state = exchangeGame();
  const first = Exchange.exchangeQuote(state, 'gold', T0);
  const beforeSource = balanceOf(state, 'cash');
  const beforeTarget = balanceOf(state, 'gold');
  const result = Exchange.executeExchange(state, 'gold', T0);
  assert(result.ok, result.reason);
  assert(balanceOf(state, 'cash') === beforeSource - first.cost, 'source debited');
  assert(balanceOf(state, 'gold') === beforeTarget + first.payout, 'target credited');
  assert(state.currencyExchangeTrades.gold.count === 1, 'daily count incremented');
  const second = Exchange.exchangeQuote(state, 'gold', T0);
  assert(second.tradesUsed === 1, 'second sees one trade');
  assert(near(second.cost, Math.ceil(second.baseSourceCost * 1.5), 1e-9), `escalated ${second.cost}`);
  state.currencyExchangeTrades.gold.count = 5;
  const capped = Exchange.exchangeQuote(state, 'gold', T0);
  assert(capped.atCap, 'cap reached');
  assert(Exchange.executeExchange(state, 'gold', T0).reason === 'daily-cap', 'execution refused at cap');
  state.currencyExchangeTrades.gold = { date: '2000-01-01', count: 5 };
  const reset = Exchange.exchangeQuote(state, 'gold', T0);
  assert(reset.tradesUsed === 0, 'stale UTC ledger resets');
});

check('exchange: the per-target daily ledger survives save/load and stale UTC rows reset', () => {
  const state = freshGame();
  const today = Exchange.utcDateKey();
  state.currencyExchangeTrades.gold = { date: today, count: 3 };
  saveState(state);
  const loaded = loadState();
  assert(loaded.state.currencyExchangeTrades.gold.count === 3, 'today count persisted');
  assert(loaded.state.currencyExchangeTrades.gold.date === today, 'date persisted');
  const old = normalizeState({
    ...state,
    currencyExchangeTrades: { gold: { date: '2000-01-01', count: 5 } },
  });
  assert(old.currencyExchangeTrades.gold.count === 0, 'stale day reset on load');
  assert(old.currencyExchangeTrades.gold.date === today, 'stale day replaced with today');
});

check('exchange: the store shows the cash banner, the live quote and the disabled states', () => {
  const state = exchangeGame({ targetProduction: false });
  const cash = UI.storeScreen(state, 'currencies', 'cash');
  assert(cash.includes("Founder's Cash is the base currency — select Gold or higher to convert upward."), 'cash info banner');
  assert(cash.includes('INTER-DISTRICT EXCHANGE'), 'exchange card exists');
  const gold = UI.storeScreen(state, 'currencies', 'gold');
  assert(gold.includes('YOU PAY') && gold.includes('YOU RECEIVE'), 'quote labels');
  assert(gold.includes('Starter Seed'), 'seed payout tag');
  assert(gold.includes('Trade 0/5 today • Resets at 00:00 UTC'), 'daily status');
  assert(gold.includes("Convert Founder's Cash → Gold"), 'full width conversion');
  assert(!gold.includes('data-action="exchangeCurrency" data-target="gold" disabled'), 'funded conversion enabled');
  state.wallets.cash.balance = 0;
  const broke = UI.storeScreen(state, 'currencies', 'gold');
  assert(broke.includes('data-action="exchangeCurrency" data-target="gold" disabled'), 'unfunded conversion disabled');
});

check('exchange: insufficient district purchases expose the source-tier shortcut', () => {
  const state = createInitialState(T0);
  state.districts.area2.unlocked = true;
  state.districtFounded.area2 = true;
  const panel = UI.cityPanel(state, { type: 'business', id: 'area2-b1' });
  assert(panel.includes('data-action="openCurrencyExchange"'), 'business has exchange shortcut');
  assert(panel.includes('data-currency="gold"') && panel.includes('Exchange Founder&#39;s Cash'), 'target and source labelled');

  addMoney(state, 'gold', 20_000);
  assert(Biz.openBusiness(state, 'area2-b1', T0).ok, 'target business opens');
  spendMoney(state, 'gold', balanceOf(state, 'gold'));
  const drawer = UI.interiorPanel(state, 'area2-b1', 0);
  assert(drawer.includes('data-action="openCurrencyExchange"'), 'station has exchange shortcut');
  assert(drawer.includes('data-currency="gold"'), 'station target pre-selected');

  const cashState = createInitialState(T0);
  cashState.districtFounded.area1 = true;
  const cashPanel = UI.cityPanel(cashState, { type: 'business', id: 'area1-b2' });
  assert(!cashPanel.includes('data-action="openCurrencyExchange"'), 'cash never offers an upward shortcut');
});

/* --------------------------------------------------------------- VIP core */

check('vip: locked by default and the storefront preview cannot grant it', () => {
  const state = freshGame();
  assert(Vip.vipStatus(state) === 'locked', 'starts locked');
  assert(!Vip.isVipUnlocked(state), 'entitlement is false');
  const before = stateSnapshot(state);
  const vipHtml = UI.storeScreen(state, 'vip');
  assert(vipHtml.includes('LOCKED'), 'locked badge shown');
  assert(vipHtml.includes('data-action="toggleVipTesting"'), 'separate testing control exists');
  assert(vipHtml.includes('data-action="buyVip"'), 'placeholder purchase button exists');
  assert(vipHtml.includes('OPEN TO ALL') && !vipHtml.includes('VIP required'), 'Gem sinks are open to everyone');
  assert(UI.modalVipUnavailable().includes('VIP purchases are currently unavailable. This feature is a storefront preview.'), 'exact unavailable notice');
  assert(UI.modalVipUnlock().includes('Mock Mode'), 'mock-mode warning');
  assert(UI.modalVipUnlock('lifetime').includes('data-id="lifetime"'), 'lifetime dialog targets its own product');
  assert(!vipHtml.includes('http://') && !vipHtml.includes('https://'), 'no external payment links');
  assert(stateSnapshot(state) === before, 'rendering never grants VIP');
});

check('vip: local testing toggle is reversible, saved and grants test Gems', () => {
  const state = freshGame();
  const before = balanceOf(state, 'gems');
  const on = Vip.toggleVipTesting(state, T0);
  assert(on.ok && on.testing && on.unlocked, 'testing active');
  assert(Vip.vipStatus(state) === 'active', 'status active');
  const grant = Vip.grantTestGems(state, 1000);
  assert(grant.ok && balanceOf(state, 'gems') === before + 1000, 'test Gems granted');
  const loaded = normalizeState(JSON.parse(JSON.stringify(state)));
  assert(loaded.vip.unlocked && loaded.vip.testing, 'testing state normalizes');
  const off = Vip.toggleVipTesting(loaded, T0 + 1);
  assert(off.ok && !Vip.isVipUnlocked(loaded), 'testing can be turned off');
  assert(!Vip.grantTestGems(loaded, 1000).ok, 'test Gems require testing mode');
});

check('vip: the 30-day pass lapses and renews while the founder lifetime unlock never does', () => {
  const day = 24 * 60 * 60 * 1000;
  const state = freshGame();
  const pass = Vip.grantVipPass(state, { now: T0 });
  assert(pass.ok && pass.days === 30 && !pass.renewed, 'pass granted');
  assert(Vip.isVipUnlocked(state, T0 + 29 * day), 'active inside the term');
  assert(!Vip.isVipUnlocked(state, T0 + 31 * day), 'lapses after the term');
  assert(Vip.vipStatus(state, T0 + 31 * day) === 'locked', 'locked after expiry');
  const restarted = Vip.grantVipPass(state, { now: T0 + 31 * day });
  assert(restarted.ok && restarted.renewed === false, 'a lapsed pass starts a fresh term');
  const early = Vip.grantVipPass(state, { now: T0 + 32 * day });
  assert(early.ok && early.renewed === true, 'an active pass is renewed, not restarted');
  const lifetime = Vip.grantVipLifetime(state, { now: T0 });
  assert(lifetime.ok && Vip.isVipUnlocked(state, T0 + 3650 * day), 'lifetime never lapses');
  const saved = normalizeState(JSON.parse(JSON.stringify(state)));
  assert(saved.vip.lifetime === true && Vip.isVipUnlocked(saved, T0 + 3650 * day), 'lifetime survives a save');
  const html = UI.storeScreen(state, 'vip');
  assert(html.includes('FOUNDER LIFETIME') && html.includes(VIP.lifetimePrice), 'lifetime price shown');
  assert(html.includes('data-action="buyVipLifetime"'), 'lifetime purchase entry');
});

check('time skips: no VIP pass needed, Gems are the only gate', () => {
  const state = createInitialState(T0);
  addMoney(state, 'cash', 100_000);
  addMoney(state, 'gems', 1000);
  Biz.openBusiness(state, 'area1-b1', T0);
  Biz.buyStation(state, 'area1-b1', 0, T0);
  assert(!Vip.isVipUnlocked(state), 'no VIP entitlement');
  const before = balanceOf(state, 'gems');
  const result = applyTimeSkip(state, { durationMs: 300_000, requestId: 'open-skip', now: T0 });
  assert(result.ok, `got ${result.reason}`);
  assert(balanceOf(state, 'gems') === before - 10, 'only the skip price is charged');
  assert(state.stats.timeSkips === 1, 'skip counted');
});

check('time skips: every configured duration charges Gems and awards the live net once', () => {
  const state = vipGame();
  for (const option of TIME_SKIPS) {
    const quote = timeSkipQuote(state, option.durationMs, T0);
    assert(quote.ok && quote.totalNet > 0, `${option.id} should quote income`);
    const cashBefore = balanceOf(state, 'cash');
    const gemsBefore = balanceOf(state, 'gems');
    const result = applyTimeSkip(state, { durationMs: option.durationMs, requestId: `skip-${option.id}`, now: T0 });
    assert(result.ok, `${option.id} failed: ${result.reason}`);
    assert(balanceOf(state, 'gems') === gemsBefore - option.gems, `${option.id} Gem deduction`);
    assert(near(balanceOf(state, 'cash') - cashBefore, quote.totalNet, 0.01), `${option.id} net award`);
    assert(result.rows.length > 0 && result.totalRent >= quote.totalRent - 1e-9, 'breakdown returned');
  }
  assert(state.stats.timeSkips === TIME_SKIPS.length, 'skip counter');
  assert(state.vip.timeSkipHistory.length === TIME_SKIPS.length, 'history saved in state');
});

check('time skips: insufficient Gems and duplicate requests are refused without a payout', () => {
  const state = vipGame();
  const ok = applyTimeSkip(state, { durationMs: 300_000, requestId: 'once-only', now: T0 });
  assert(ok.ok, 'first request succeeds');
  const cash = balanceOf(state, 'cash');
  const gems = balanceOf(state, 'gems');
  const duplicate = applyTimeSkip(state, { durationMs: 300_000, requestId: 'once-only', now: T0 });
  assert(!duplicate.ok && duplicate.reason === 'duplicate-skip', `got ${duplicate.reason}`);
  assert(balanceOf(state, 'cash') === cash && balanceOf(state, 'gems') === gems, 'duplicate changes nothing');

  state.wallets.gems.balance = 0;
  const broke = applyTimeSkip(state, { durationMs: 900_000, requestId: 'no-gems', now: T0 });
  assert(!broke.ok && broke.reason === 'insufficient-gems', `got ${broke.reason}`);
  assert(balanceOf(state, 'cash') === cash, 'no income without payment');
});

check('time skips: lease reserve reduces the payout and leaves lease periods untouched', () => {
  const state = vipGame();
  Biz.openBusiness(state, 'area1-b2', T0);
  Biz.buyStation(state, 'area1-b2', 0, T0);
  const lease = state.businesses['area1-b2'].lease;
  const paid = lease ? lease.paidPeriods.length : 0;
  const quote = timeSkipQuote(state, 3_600_000, T0);
  assert(quote.totalRent > 0, 'leased business produces a reserve');
  const cashBefore = balanceOf(state, 'cash');
  const result = applyTimeSkip(state, { durationMs: 3_600_000, requestId: 'lease-reserve', now: T0 });
  assert(result.ok, result.reason);
  assert(near(balanceOf(state, 'cash') - cashBefore, quote.totalNet, 0.01), 'net after reserve');
  assert(near(quote.totalGross - quote.totalNet, quote.totalRent, 0.01), 'gross minus reserve = net');
  assert((state.businesses['area1-b2'].lease?.paidPeriods.length ?? 0) === paid, 'lease clock not advanced');
});

check('time skips: a short boost only applies to the remaining part of a long skip', () => {
  const state = vipGame();
  const baseGross = Biz.grossIncomeOf(state, state.businesses['area1-b1'], T0);
  assert(Vip.activateBoost(state, 'area1-b1', 'gold', T0).ok, 'gold boost');
  const boostedGross = Biz.grossIncomeOf(state, state.businesses['area1-b1'], T0);
  assert(near(boostedGross, baseGross * 3), 'boost triples the current rate');
  const quote = timeSkipQuote(state, 4 * 60 * 60 * 1000, T0);
  const expected = baseGross * (4 * 60 * 60) * 1.25; // 30m at 3x, 3.5h at 1x
  assert(near(quote.totalGross, expected, 0.001), `weighted gross ${quote.totalGross} vs ${expected}`);
  assert(quote.totalGross < boostedGross * 4 * 60 * 60, 'does not apply the boost to the whole skip');
});

check('time skips: VIP with no productive businesses is refused before charging', () => {
  const state = createInitialState(T0);
  addMoney(state, 'gems', 1000);
  Vip.toggleVipTesting(state, T0);
  const result = applyTimeSkip(state, { durationMs: 300_000, requestId: 'empty-skip', now: T0 });
  assert(!result.ok && result.reason === 'no-income', `got ${result.reason}`);
  assert(balanceOf(state, 'gems') === 1000, 'no charge');
});

/* ----------------------------------------------------------------- boosts */

check('boosts: one business only, Gem cost, real income multiplier and expiry', () => {
  const state = vipGame();
  Biz.openBusiness(state, 'area1-b2', T0);
  Biz.buyStation(state, 'area1-b2', 0, T0);
  const baseOne = Biz.grossIncomeOf(state, state.businesses['area1-b1'], T0);
  const baseTwo = Biz.grossIncomeOf(state, state.businesses['area1-b2'], T0);
  const gems = balanceOf(state, 'gems');
  const result = Vip.activateBoost(state, 'area1-b1', 'bronze', T0);
  assert(result.ok && result.cost === 25, 'bronze activation');
  assert(balanceOf(state, 'gems') === gems - 25, 'Gem deduction');
  assert(near(Biz.grossIncomeOf(state, state.businesses['area1-b1'], T0), baseOne * 1.5), 'boosted income');
  assert(near(Biz.grossIncomeOf(state, state.businesses['area1-b2'], T0), baseTwo), 'other business unchanged');
  assert(Vip.activeBoost(state, 'area1-b1', T0).remainingMs === 300_000, 'timer');
  assert(!Vip.activeBoost(state, 'area1-b1', T0 + 300_000), 'expires exactly on time');
  assert(near(Biz.grossIncomeOf(state, state.businesses['area1-b1'], T0 + 300_000), baseOne), 'income returns to base');
});

check('boosts: activation replaces rather than stacks, and no VIP pass is needed', () => {
  const state = vipGame();
  assert(Vip.activateBoost(state, 'area1-b1', 'bronze', T0).ok, 'first');
  const gems = balanceOf(state, 'gems');
  assert(Vip.activateBoost(state, 'area1-b1', 'platinum', T0 + 1000).ok, 'replacement');
  const boost = Vip.activeBoost(state, 'area1-b1', T0 + 1000);
  assert(boost.tierId === 'platinum' && boost.bonus === 3, 'new tier wins');
  assert(balanceOf(state, 'gems') === gems - 300, 'replacement is charged');
  assert(Object.keys(state.boosts).length === 1, 'only one boost entry');
  assert(Vip.boostMultiplier(state, 'area1-b1', T0 + 1000) === 4, 'single 4x multiplier');

  const open = freshGame();
  Biz.openBusiness(open, 'area1-b1', T0);
  addMoney(open, 'gems', 1000);
  const allowed = Vip.activateBoost(open, 'area1-b1', 'bronze', T0);
  assert(allowed.ok, 'boosts work without a VIP pass');
  assert(balanceOf(open, 'gems') === 975, 'bronze charged');
});

check('boosts: survive save/load while active and are pruned after offline expiry', () => {
  const now = Date.now();
  const state = vipGame(now);
  assert(Vip.activateBoost(state, 'area1-b1', 'gold', now).ok, 'activate');
  saveState(state, now);
  const loaded = loadState();
  assert(loaded && loaded.state.boosts['area1-b1']?.tierId === 'gold', 'boost saved');
  const expiredRaw = JSON.parse(JSON.stringify(state));
  expiredRaw.boosts['area1-b1'].expiresAt = now - 1;
  const normalized = normalizeState(expiredRaw);
  assert(!normalized.boosts['area1-b1'], 'expired boost dropped on load');
});

/* --------------------------------------------------------------------- VP */

check('vp: costs scale in the district currency and upgrades are business-specific', () => {
  const state = vipGame();
  Biz.openBusiness(state, 'area1-b2', T0);
  Biz.buyStation(state, 'area1-b2', 0, T0);
  const cost1 = Vip.vpCostFor(state, 'area1-b1');
  assert(cost1.currency === 'cash' && cost1.amount === VP.baseCost, 'level 0 base cost');
  const cash = balanceOf(state, 'cash');
  const first = Vip.upgradeVp(state, 'area1-b1', T0);
  assert(first.ok && first.level === 1, 'upgrade to VP 1');
  assert(balanceOf(state, 'cash') === cash - cost1.amount, 'cash deducted');
  const cost2 = Vip.vpCostFor(state, 'area1-b1');
  assert(cost2.amount > cost1.amount, 'cost scales up');
  assert(state.businesses['area1-b2'].vp.level === 0, 'other business untouched');
  assert(Vip.upgradeVp(state, 'area1-b2', T0).ok, 'second business upgrades independently');
  assert(state.businesses['area1-b1'].vp.level === 1 && state.businesses['area1-b2'].vp.level === 1, 'independent levels');
});

check('vp: district currency mapping covers all seven currencies', () => {
  const state = createInitialState(T0);
  const seen = new Set();
  for (const district of DISTRICTS) {
    const businessId = Object.keys(BUSINESS_BY_ID).find((id) => BUSINESS_BY_ID[id].districtId === district.id);
    state.businesses[businessId].unlocked = true;
    const cost = Vip.vpCostFor(state, businessId);
    assert(cost.currency === district.currency, `${district.id} uses ${district.currency}`);
    seen.add(cost.currency);
  }
  assert(seen.size === 7, 'seven distinct currencies');
});

check('vp: real output rises with levels and milestones fire at VP 5', () => {
  const state = vipGame();
  const business = state.businesses['area1-b1'];
  const base = Biz.grossIncomeOf(state, business, T0);
  assert(Vip.upgradeVp(state, 'area1-b1', T0).ok, 'VP 1');
  assert(near(Biz.grossIncomeOf(state, business, T0), base * 1.1), 'level 1 = +10% output');
  let milestone = null;
  for (let level = 2; level <= 5; level += 1) {
    const result = Vip.upgradeVp(state, 'area1-b1', T0);
    assert(result.ok, `VP ${level}: ${result.reason}`);
    if (result.milestones.length) milestone = result;
  }
  const summary = Vip.vpSummary(business);
  assert(summary.level === 5, 'VP 5');
  assert(milestone && milestone.milestones.some((entry) => entry.level === 5), 'VP 5 milestone returned');
  assert(summary.milestones.length === 1 && summary.current.milestoneBonus > 0, 'milestone bonus active');
  assert(near(summary.current.multiplier, 1.55), `multiplier ${summary.current.multiplier}`);
  assert(near(Biz.grossIncomeOf(state, business, T0), base * 1.55), 'income uses multiplier');
  assert((state.stats.vpUpgrades ?? 0) === 5, 'upgrade counter');
});

check('vp: VIP gate blocks upgrades and existing levels still normalize', () => {
  const state = createInitialState(T0);
  addMoney(state, 'cash', 100_000);
  Biz.openBusiness(state, 'area1-b1', T0);
  const cash = balanceOf(state, 'cash');
  const denied = Vip.upgradeVp(state, 'area1-b1', T0);
  assert(!denied.ok && denied.reason === 'vip-locked', 'locked rejection');
  assert(balanceOf(state, 'cash') === cash, 'no charge');
  state.businesses['area1-b1'].vp = { level: 7, invested: 1234, history: [], milestones: [] };
  const normalized = normalizeState(JSON.parse(JSON.stringify(state)));
  assert(normalized.businesses['area1-b1'].vp.level === 7, 'level retained');
  assert(normalized.businesses['area1-b1'].vp.milestones.includes(5), 'milestones rebuilt');
});

/* ------------------------------------------------------------ VIP saving */

check('vip: entitlement, VP, boosts and skip history survive save/load', () => {
  const now = Date.now();
  const state = vipGame(now);
  Vip.activateBoost(state, 'area1-b1', 'silver', now);
  Vip.upgradeVp(state, 'area1-b1', now);
  const skip = applyTimeSkip(state, { durationMs: 300_000, requestId: 'persist-skip', now });
  assert(skip.ok, skip.reason);
  saveState(state, now);
  const loaded = loadState();
  assert(loaded && Vip.isVipUnlocked(loaded.state) && Vip.isVipTesting(loaded.state), 'VIP saved');
  assert(loaded.state.businesses['area1-b1'].vp.level === 1, 'VP saved');
  assert(loaded.state.boosts['area1-b1']?.tierId === 'silver', 'boost saved');
  assert(loaded.state.vip.timeSkipHistory.some((entry) => entry.id === 'persist-skip'), 'skip history saved');
  assert(loaded.state.stats.timeSkips === 1, 'stats saved');
});

check('vip: legacy saves without VIP fields normalize without losing progress', () => {
  const legacy = freshGame();
  Biz.openBusiness(legacy, 'area1-b1', T0);
  legacy.businesses['area1-b1'].level = 4;
  delete legacy.vip;
  delete legacy.boosts;
  delete legacy.businesses['area1-b1'].vp;
  const normalized = normalizeState(JSON.parse(JSON.stringify(legacy)));
  assert(Vip.vipStatus(normalized) === 'locked', 'VIP defaults locked');
  assert(normalized.businesses['area1-b1'].level === 4, 'business progress preserved');
  assert(normalized.businesses['area1-b1'].vp.level === 0, 'VP defaults to 0');
  assert(Object.keys(normalized.boosts).length === 0, 'boosts default empty');
  assert(Array.isArray(normalized.vip.timeSkipHistory), 'skip history array');
});

/* ------------------------------------------------------------- VIP panels */

check('ui: business management filters, collapses, flags stalls and upgrades in place', () => {
  const state = createInitialState(T0);
  addMoney(state, 'cash', 5_000_000);
  Biz.openBusiness(state, 'area1-b1', T0);
  const all = UI.businessesScreen(state, { now: T0 });
  assert(all.includes('data-action="setBusinessFilter" data-filter="attention"'), 'attention filter');
  assert(all.includes('data-action="setBusinessFilter" data-filter="all"'), 'all filter');
  assert(all.includes('data-action="jumpBusinessDistrict" data-id="area1"'), 'district jump');
  assert(all.includes('data-action="toggleBusinessDistrict" data-id="area1" aria-expanded="true"'), 'district toggle');
  assert(all.includes('Station Capacity') && all.includes('data-action="levelBusiness" data-id="area1-b1"'), 'progress label and quick upgrade');
  assert(all.includes('0 Stations') && all.includes('is-stalled'), 'stalled warning');
  const collapsed = UI.businessesScreen(state, { now: T0, collapsed: { area1: true } });
  assert(collapsed.includes('aria-expanded="false"') && collapsed.includes('id="business-grid-area1" hidden'), 'collapsed section');
  const attention = UI.businessesScreen(state, { now: T0, filter: 'attention' });
  assert(attention.includes('is-active') && attention.includes('Needs Attention <strong>1</strong>'), 'attention selected and counted');
  assert(attention.includes('0 Stations'), 'stalled business kept by attention');
  assert(!attention.includes('Locked districts'), 'locked districts hidden by attention');

  const healthy = createInitialState(T0);
  addMoney(healthy, 'cash', 5_000_000);
  Biz.openBusiness(healthy, 'area1-b1', T0);
  for (let index = 0; index < 6; index += 1) Biz.buyStation(healthy, 'area1-b1', index, T0);
  const none = UI.businessesScreen(healthy, { now: T0, filter: 'attention' });
  assert(!none.includes('is-stalled') && none.includes('No businesses need attention'), 'empty attention state');
});

check('ui: finance snapshot selector, currency order and log-scale district bars', () => {
  const now = Date.now();
  const state = createInitialState(now);
  addMoney(state, 'cash', 5_000_000);
  addMoney(state, 'gold', 5_000_000);
  addMoney(state, 'gems', 1_000);
  Biz.openBusiness(state, 'area1-b1', now);
  for (let index = 0; index < 6; index += 1) Biz.buyStation(state, 'area1-b1', index, now);
  state.districts.area2.unlocked = true;
  Biz.openBusiness(state, 'area2-b1', now);
  for (let index = 0; index < 6; index += 1) Biz.buyStation(state, 'area2-b1', index, now);

  const gold = UI.financeScreen(state, { currency: 'gold' });
  assert(gold.includes('data-finance-screen'), 'stable finance shell');
  assert(gold.includes('Commercial District Snapshot'), 'selected district snapshot heading');
  assert(gold.includes('data-finance-value="summary-income"'), 'keyed live KPI value');
  assert(gold.includes('data-action="financeCurrency" data-currency="gold"') && gold.includes('aria-pressed="true"'), 'selected currency row');
  assert(gold.includes('data-scroll-key="finance-ledger"'), 'scroll key for the ledger');
  assert(gold.includes('Premium Currency') && gold.includes('data-currency="gems"'), 'premium currency tag');
  assert(gold.includes('class="dbar-lease"'), 'lease merged into district row');
  assert(!gold.includes('style="flex:1;color:var(--muted)"'), 'separate lease table removed');
  assert(UI.financeSubtitle(state, 'gold').includes('Gold/s in Commercial District'), 'subtitle follows the snapshot');

  const bar = gold.match(/data-finance-bar="district:area1" style="width:([0-9.]+)%/);
  assert(bar && Number(bar[1]) >= 5, `area 1 bar is visible: ${bar?.[1]}`);
  assert(UI.financeBarRatio(1_000_000_000, 1_000_000_000) === 1, 'top district fills the bar');
  assert(UI.financeBarRatio(2.8, 1_000_000_000) >= 0.05, 'low district stays visible on a log scale');

  const cash = UI.financeScreen(state, { currency: 'cash' });
  assert(cash.includes('Downtown Snapshot'), 'cash snapshot heading');
  assert(cash.indexOf('data-currency="gems"') > cash.indexOf('data-currency="cash"'), 'Gems moved to the bottom');
  assert(UI.financeStructure(state, 'cash') !== UI.financeStructure(state, 'gold'), 'selection changes structure');
  const signature = UI.financeStructure(state, 'cash');
  addMoney(state, 'cash', 5_000);
  assert(UI.financeStructure(state, 'cash') === signature, 'live money does not rebuild the sheet');
});

check('ui: VIP store, time skip, boost and VP panels expose the required controls', () => {
  const state = vipGame();
  const store = UI.storeScreen(state, 'vip');
  assert(store.includes('Gems') && store.includes('Currencies') && store.includes('VIP'), 'primary tabs');
  assert(store.includes('Income Time Skips'), 'skip section');
  assert(TIME_SKIPS.every((option) => store.includes(`data-ms="${option.durationMs}"`)), 'all skip durations');
  assert(store.includes('data-action="addTestGems"'), 'testing Gem control');
  assert(store.includes('data-action="toggleVipTesting"'), 'testing VIP control');
  assert(UI.modalTimeSkip(state, 300_000, 'request-1').includes('data-action="confirmTimeSkip"'), 'skip confirmation');
  assert(UI.modalBoost(state, 'area1-b1').includes('data-tier="platinum"'), 'all boost tiers');
  assert(UI.modalVp(state, 'area1-b1').includes('data-action="upgradeVp"'), 'VP upgrade control');
  assert(UI.businessScreen(state, 'area1-b1').includes('data-action="openVpPanel"'), 'business VP entry');
  assert(UI.interiorPanel(state, 'area1-b1').includes('data-action="openBoostPanel"'), 'interior boost entry');
  assert(!store.includes('http://') && !store.includes('https://'), 'no payment endpoints');
  assert(stateSnapshot(state).includes('"unlocked":true'), 'rendering does not change VIP state');
});

/* ------------------------------------------------------- crisis systems */

const DAY = GAME.dayMs;

function crisisGame(now = T0) {
  const state = createInitialState(now);
  addMoney(state, 'cash', 5_000_000);
  Biz.openBusiness(state, 'area1-b1', now);
  for (let index = 0; index < 5; index += 1) Biz.buyStation(state, 'area1-b1', index, now);
  const business = state.businesses['area1-b1'];
  state.workers.w1 = { id: 'w1', name: 'Ava', rarity: 'common', role: 'Barista', level: 1, portrait: 'A', assignedTo: 'area1-b1', slot: 0 };
  state.workerOrder = ['w1'];
  business.assignments[0] = 'w1';
  return state;
}

function incidentGame(now = T0) {
  const state = createInitialState(now);
  addMoney(state, 'cash', 5_000_000);
  Biz.openBusiness(state, 'area1-b1', now);
  for (let index = 0; index < 5; index += 1) Biz.buyStation(state, 'area1-b1', index, now);
  return state;
}

function makeDelinquent(state, days, now = T0) {
  const business = state.businesses['area1-b1'];
  // Grace is three toolkit weeks = 1.5 in-game days. Start exactly `days`
  // completed days before `now` at the grace boundary.
  business.lease.startAt = now - (days + 1.5) * DAY;
  return business;
}

function scheduleStrike(state, businessId = 'area1-b1') {
  state.crisis.nextStrike = { at: T0, businessId };
  state.crisis.processedAt = T0;
}

check('events: weather damage cuts output and repairs restore it', () => {
  const state = incidentGame();
  const business = state.businesses['area1-b1'];
  const before = Biz.grossIncomeOf(state, business, T0);

  Crisis.scheduleWeather(state, T0);
  const events = Crisis.processIdleEvents(state, T0);
  assert(events.some((event) => event.type === 'weather-damage'), 'weather event recorded');
  assert(state.crisis.idle.nextWeatherAt > T0, 'next weather front scheduled');
  assert(business.damage.status === 'damaged', 'business damaged');
  assert(business.damage.kind === 'weather', 'weather kind');
  assert(business.damage.penalty > 0 && business.damage.repairCost > 0, 'damage terms recorded');
  const damagedIncome = Biz.grossIncomeOf(state, business, T0);
  assert(damagedIncome < before, `damaged income ${damagedIncome} vs ${before}`);

  const quote = Crisis.damageQuote(state, 'area1-b1');
  assert(quote && quote.repairCost === business.damage.repairCost, 'repair quote matches damage');
  const cash = balanceOf(state, 'cash');
  const repaired = Crisis.repairDamage(state, 'area1-b1', T0);
  assert(repaired.ok, repaired.reason);
  assert(business.damage.status === 'none', 'damage cleared');
  assert(near(Biz.grossIncomeOf(state, business, T0), before), 'income fully restored');
  assert(near(cash - balanceOf(state, 'cash'), quote.repairCost), 'repair charged once');
  assert(state.crisis.idle.weather?.status === 'cleared', 'repaired weather alert clears');
  assert(!Crisis.repairDamage(state, 'area1-b1', T0).ok, 'no duplicate repair charge');
  assert(state.stats.weatherRepairs === 1, 'repair counted');
});

check('events: Kaiju attacks damage multiple businesses and are persisted', () => {
  const state = incidentGame();
  Biz.openBusiness(state, 'area1-b2', T0);
  for (let index = 0; index < 4; index += 1) Biz.buyStation(state, 'area1-b2', index, T0);
  Crisis.scheduleKaiju(state, T0);
  const events = Crisis.processIdleEvents(state, T0);
  assert(events.some((event) => event.type === 'kaiju-attack'), 'Kaiju event recorded');
  const damaged = Object.values(state.businesses).filter((business) => business.damage?.status === 'damaged');
  assert(damaged.length >= 2, 'at least two businesses damaged');
  assert(damaged.every((business) => business.damage.kind === 'kaiju'), 'all damage tagged Kaiju');
  assert(state.crisis.idle.kaiju?.status === 'active', 'Kaiju aftermath active');
  assert(state.stats.kaijuAttacks === 1, 'attack counted');

  const next = state.crisis.idle.nextKaijuAt;
  saveState(state, T0);
  const loaded = loadState().state;
  assert(loaded.crisis.idle.nextKaijuAt === next, 'schedule survives reload');
  assert(Object.values(loaded.businesses).some((business) => business.damage?.kind === 'kaiju'), 'damage survives reload');
  const beforeHistory = loaded.crisis.history.length;
  Crisis.processIdleEvents(loaded, T0);
  assert(loaded.crisis.history.length === beforeHistory, 'no duplicate attack at same timestamp');
});

check('events: weather and Kaiju schedules start inside their configured windows', () => {
  const state = incidentGame();
  const idle = state.crisis.idle;
  assert(idle.nextWeatherAt >= T0 + WEATHER.firstMinDays * DAY - 1, 'weather first window start');
  assert(idle.nextWeatherAt <= T0 + WEATHER.firstMaxDays * DAY + 1, 'weather first window end');
  assert(idle.nextKaijuAt >= T0 + KAIJU.firstMinDays * DAY - 1, 'Kaiju first window start');
  assert(idle.nextKaijuAt <= T0 + KAIJU.firstMaxDays * DAY + 1, 'Kaiju first window end');
});

check('events: a future watermark cannot stall incidents', () => {
  const state = incidentGame();
  state.crisis.idle.processedAt = T0 + 30 * DAY;
  Crisis.scheduleWeather(state, T0);
  const events = Crisis.processIdleEvents(state, T0);
  assert(events.some((event) => event.type === 'weather-damage'), 'weather still fires');
  assert(state.crisis.idle.processedAt === T0, 'watermark clamped to now');
  assert(state.crisis.idle.nextWeatherAt > T0, 'next front scheduled');
});

check('events: a save from a future clock is brought back into its window', () => {
  const state = incidentGame();
  const ahead = Date.now() + 400 * DAY;
  state.crisis.idle.processedAt = ahead;
  state.crisis.idle.nextWeatherAt = ahead;
  state.crisis.idle.nextKaijuAt = ahead + 30 * DAY;
  saveState(state, T0);
  const idle = loadState().state.crisis.idle;
  assert(idle.processedAt <= Date.now(), 'watermark clamped to now');
  assert(idle.nextWeatherAt <= Date.now() + WEATHER.firstMaxDays * DAY, 'weather back in its window');
  assert(idle.nextKaijuAt <= Date.now() + KAIJU.firstMaxDays * DAY, 'Kaiju back in its window');
});

check('events: overdue schedules stay overdue across reload', () => {
  const state = incidentGame();
  state.crisis.idle.nextWeatherAt = T0 + WEATHER.firstMaxDays * DAY;
  state.crisis.idle.nextKaijuAt = T0 + KAIJU.firstMaxDays * DAY;
  saveState(state, T0);
  const idle = loadState().state.crisis.idle;
  assert(idle.nextWeatherAt === T0 + WEATHER.firstMaxDays * DAY, 'weather stays due');
  assert(idle.nextKaijuAt === T0 + KAIJU.firstMaxDays * DAY, 'Kaiju stays due');
});

check('events: malformed saved incident data is repaired on load', () => {
  const state = incidentGame();
  state.crisis.idle.nextWeatherAt = 'soon';
  state.crisis.idle.processedAt = Number.NaN;
  state.crisis.idle.weather = { id: 'weather-bad', status: 'active', endsAt: 'later', businessIds: ['area1-b1', 7, 'gone'] };
  saveState(state, T0);
  const idle = loadState().state.crisis.idle;
  assert(Number.isFinite(idle.nextWeatherAt), 'next front is a number');
  assert(Number.isFinite(idle.processedAt), 'watermark is a number');
  assert(idle.weather?.id === 'weather-bad' && idle.weather.status === 'active', 'incident kept');
  assert(idle.weather.endsAt === null, 'bad timestamp dropped');
  assert(idle.weather.businessIds.length === 1, 'unknown business ids dropped');
});

check('crisis: daily interest is exactly 6.2% of the original lease per completed day', () => {
  const state = crisisGame();
  const business = makeDelinquent(state, 3);
  const quote = Crisis.delinquencyQuote(state, 'area1-b1', T0);
  assert(quote.active && quote.days === 3, `days ${quote.days}`);
  assert(quote.originalAmount === 400, `original ${quote.originalAmount}`);
  assert(near(quote.dailyInterest, 400 * LEASE_CRISIS.interestRate), `daily ${quote.dailyInterest}`);
  assert(near(quote.interest, 3 * 400 * 0.062), `interest ${quote.interest}`);
  assert(near(quote.balance, Math.round(quote.originalAmount + quote.interest + quote.additionalObligations)), 'balance components');
  assert(quote.foreclosureDaysLeft === 4, `countdown ${quote.foreclosureDaysLeft}`);
  assert(business.lease.originalAmount === 400, 'original lease saved');
});

check('crisis: partial days, same-time reloads and a rolled-back clock add no interest', () => {
  const state = crisisGame();
  makeDelinquent(state, 2);
  const first = Crisis.processCrises(state, T0);
  assert(first.events.some((event) => event.type === 'lease-interest'), 'daily interest event');
  const before = Crisis.delinquencyQuote(state, 'area1-b1', T0).interest;
  Crisis.processCrises(state, T0 + DAY * 0.75);
  assert(near(Crisis.delinquencyQuote(state, 'area1-b1', T0 + DAY * 0.75).interest, before), 'partial day adds nothing');
  Crisis.processCrises(state, T0 + DAY);
  const after = Crisis.delinquencyQuote(state, 'area1-b1', T0 + DAY).interest;
  assert(near(after - before, 400 * 0.062), `one day delta ${after - before}`);
  Crisis.processCrises(state, T0 - DAY);
  assert(near(Crisis.delinquencyQuote(state, 'area1-b1', T0 - DAY).interest, after), 'clock rollback does not rewind or duplicate');
});

check('crisis: seven full days foreclose, liquidate every purchased station at 25% and pay once', () => {
  const state = crisisGame();
  Biz.openBusiness(state, 'area1-b2', T0);
  Biz.buyStation(state, 'area1-b2', 0, T0);
  const business = makeDelinquent(state, 7);
  const other = state.businesses['area1-b2'];
  const types = Biz.stationTypes('area1-b1');
  const expected = business.stations.reduce((sum, station, index) => sum + (station.units ? Math.round(types[index].baseCost * LEASE_CRISIS.liquidationRate) * station.units : 0), 0);
  const cashBefore = balanceOf(state, 'cash');
  const events = Crisis.processCrises(state, T0).events;
  assert(business.leaseCrisis.status === 'foreclosed', 'foreclosed');
  assert(!business.lease.active, 'lease ended');
  assert(business.stations.every((station) => station.units === 0), 'all stations liquidated');
  assert(business.leaseCrisis.liquidation.rows.length === 5, `rows ${business.leaseCrisis.liquidation.rows.length}`);
  assert(business.leaseCrisis.liquidation.rows.every((row) => row.payout === Math.round(row.originalPrice * 0.25) * row.units), 'each row 25%');
  assert(near(balanceOf(state, 'cash') - cashBefore, expected), 'one liquidation payout');
  assert(other.stations[0].units === 1, 'other business untouched');
  assert(events.some((event) => event.type === 'bank-foreclosure'), 'foreclosure event');
  assert(events.some((event) => event.type === 'station-liquidation'), 'liquidation event');
  const after = balanceOf(state, 'cash');
  Crisis.processCrises(state, T0 + DAY);
  assert(near(balanceOf(state, 'cash'), after), 'no duplicate payout');
  assert(state.stats.foreclosures === 1, 'one foreclosure');
});

check('crisis: foreclosure recovery pays the saved balance, restores lease/VP/workers, never stations', () => {
  const state = crisisGame();
  const business = makeDelinquent(state, 8);
  business.vp.level = 2;
  Crisis.processCrises(state, T0);
  const quote = Crisis.foreclosureQuote(state, 'area1-b1');
  assert(quote && quote.balance > 0, 'recovery quote');
  const cashBefore = balanceOf(state, 'cash');
  const recovered = Crisis.recoverForeclosed(state, 'area1-b1', T0);
  assert(recovered.ok, recovered.reason);
  assert(near(cashBefore - balanceOf(state, 'cash'), quote.balance), 'charged saved balance once');
  assert(business.leaseCrisis.status === 'none' && business.lease.active, 'lease restored');
  assert(business.stations.every((station) => station.units === 0), 'liquidated stations stay sold');
  assert(business.assignments[0] === 'w1', 'workers preserved');
  assert(business.vp.level === 2, 'VP preserved');
  assert(business.leaseCrisis.liquidation?.proceeds > 0, 'liquidation history preserved');
  assert(business.leaseCrisis.recovery?.paid === true, 'recovery payment recorded');
  const cashAfter = balanceOf(state, 'cash');
  const again = Crisis.recoverForeclosed(state, 'area1-b1', T0);
  assert(!again.ok && near(balanceOf(state, 'cash'), cashAfter), 'no duplicate recovery charge');
  assert(Biz.buyStation(state, 'area1-b1', 0, T0).ok, 'station repurchase after recovery');
  assert(business.stations[0].units === 1, 'repurchased station active');
});

check('crisis: autopay cannot bypass delinquency interest or restore income', () => {
  const state = crisisGame();
  makeDelinquent(state, 3);
  Crisis.processCrises(state, T0);
  const business = state.businesses['area1-b1'];
  const cash = balanceOf(state, 'cash');
  Biz.settleLeases(state, T0, { maxPeriods: 20 });
  assert(business.leaseCrisis.status === 'active', 'crisis remains');
  assert(near(balanceOf(state, 'cash'), cash), 'autopay charged nothing');
  assert(Biz.incomeOf(state, business, T0) === 0, 'income stays stopped');
  assert(!Biz.payOverdue(state, 'area1-b1', T0).ok, 'ordinary overdue payment blocked');
});

check('crisis: delinquency recovery settles interest and due periods once, then clears the timer', () => {
  const state = crisisGame();
  makeDelinquent(state, 3);
  Crisis.processCrises(state, T0);
  const quote = Crisis.delinquencyQuote(state, 'area1-b1', T0);
  const cashBefore = balanceOf(state, 'cash');
  const result = Crisis.recoverDelinquent(state, 'area1-b1', T0);
  assert(result.ok, result.reason);
  assert(near(cashBefore - balanceOf(state, 'cash'), quote.balance), 'charged full balance');
  const business = state.businesses['area1-b1'];
  assert(business.leaseCrisis.status === 'none' && business.leaseCrisis.days === 0 && business.leaseCrisis.interest === 0, 'timer reset');
  assert(business.lease.paidPeriods.length >= 2, 'due periods marked paid');
  const cashAfter = balanceOf(state, 'cash');
  assert(!Crisis.recoverDelinquent(state, 'area1-b1', T0).ok, 'second recovery refused');
  assert(near(balanceOf(state, 'cash'), cashAfter), 'no double charge');
  assert(Crisis.delinquencyQuote(state, 'area1-b1', T0) === null, 'no longer delinquent');
});

check('crisis: delinquency and foreclosure survive save/load without duplicate interest or liquidation', () => {
  const state = crisisGame();
  makeDelinquent(state, 8);
  Crisis.processCrises(state, T0);
  const beforeCash = balanceOf(state, 'cash');
  const beforeQuote = Crisis.foreclosureQuote(state, 'area1-b1');
  saveState(state, T0);
  const loaded = loadState().state;
  const business = loaded.businesses['area1-b1'];
  assert(business.leaseCrisis.status === 'foreclosed', 'foreclosure restored');
  assert(near(business.leaseCrisis.recovery.balance, beforeQuote.balance), 'recovery balance restored');
  assert(near(loaded.wallets.cash.balance, beforeCash), 'wallet restored');
  Crisis.processCrises(loaded, T0 + DAY);
  assert(near(loaded.wallets.cash.balance, beforeCash), 'no liquidation re-payout after load');
  assert(loaded.stats.foreclosures === 1, 'single foreclosure count');
});

check('crisis: offline elapsed days accrue once and can trigger foreclosure', () => {
  const state = crisisGame();
  makeDelinquent(state, 2);
  const cashBefore = balanceOf(state, 'cash');
  const report = applyOfflineIncome(state, 6 * DAY, T0 + 6 * DAY);
  const business = state.businesses['area1-b1'];
  assert(business.leaseCrisis.status === 'foreclosed', 'offline foreclosure');
  assert(report.crisisEvents.some((event) => event.type === 'bank-foreclosure'), 'offline crisis event');
  const cashAfter = balanceOf(state, 'cash');
  assert(cashAfter >= cashBefore, 'liquidation paid once');
  applyOfflineIncome(state, 0, T0 + 6 * DAY);
  assert(near(balanceOf(state, 'cash'), cashAfter), 'no duplicate offline payout');
});

check('crisis: strike eligibility needs operational, non-crisis, staffed businesses', () => {
  const state = crisisGame();
  const business = state.businesses['area1-b1'];
  assert(Crisis.strikeEligible(state, business, T0), 'staffed cafe eligible');
  business.assignments[0] = null;
  assert(!Crisis.strikeEligible(state, business, T0), 'no workers rejected');
  business.assignments[0] = 'w1';
  business.leaseCrisis.status = 'foreclosed';
  assert(!Crisis.strikeEligible(state, business, T0), 'foreclosed rejected');
  business.leaseCrisis.status = 'none';
  business.destruction.status = 'destroyed';
  assert(!Crisis.strikeEligible(state, business, T0), 'destroyed rejected');
  business.destruction.status = 'none';
  business.strike.status = 'active';
  assert(!Crisis.strikeEligible(state, business, T0), 'already striking rejected');
});

check('crisis: a strike stops only its business and escalation is calendar-driven', () => {
  const state = crisisGame();
  Biz.openBusiness(state, 'area1-b2', T0);
  for (let index = 0; index < 5; index += 1) Biz.buyStation(state, 'area1-b2', index, T0);
  const other = state.businesses['area1-b2'];
  scheduleStrike(state);
  Crisis.processCrises(state, T0);
  const business = state.businesses['area1-b1'];
  assert(business.strike.status === 'active', 'strike active');
  assert(Biz.incomeOf(state, business, T0) === 0, 'struck income stopped');
  assert(Biz.incomeOf(state, other, T0) > 0, 'other business keeps earning');
  const base = business.strike.baseCost;
  const startEvents = state.crisis.history.filter((event) => event.type === 'strike-start').length;
  Crisis.processCrises(state, T0);
  assert(state.crisis.history.filter((event) => event.type === 'strike-start').length === startEvents, 'no duplicate strike');
  const quote = Crisis.strikeQuote(state, 'area1-b1', T0 + 3 * DAY);
  assert(quote.days === 3 && quote.stage === 3, `stage ${quote.stage}`);
  assert(quote.multiplier === 2.5 && quote.currentCost === Math.round(base * 2.5), '250% at day three');
  assert(quote.currentCost > base, 'cost escalates');
  assert(quote.rebellionDaysLeft === 4, `rebellion countdown ${quote.rebellionDaysLeft}`);
});

check('crisis: strike settlement charges once, restores production, and handles insufficient funds', () => {
  const state = crisisGame();
  scheduleStrike(state);
  Crisis.processCrises(state, T0);
  const business = state.businesses['area1-b1'];
  const quote = Crisis.strikeQuote(state, 'area1-b1', T0 + 2 * DAY);
  // Keep the lease itself current so this check isolates strike production.
  business.lease.startAt = T0 + 10 * DAY;
  const cashBefore = balanceOf(state, 'cash');
  const result = Crisis.settleStrike(state, 'area1-b1', T0 + 2 * DAY);
  assert(result.ok, result.reason);
  assert(near(cashBefore - balanceOf(state, 'cash'), quote.currentCost), 'charged exact settlement');
  assert(business.strike.status === 'settled', 'strike ended');
  assert(Biz.incomeOf(state, business, T0 + 2 * DAY) > 0, 'production restored');
  const cashAfter = balanceOf(state, 'cash');
  assert(!Crisis.settleStrike(state, 'area1-b1', T0 + 2 * DAY).ok, 'duplicate settlement refused');
  assert(near(balanceOf(state, 'cash'), cashAfter), 'no duplicate charge');

  const poor = crisisGame();
  scheduleStrike(poor);
  Crisis.processCrises(poor, T0);
  poor.wallets.cash.balance = 0;
  const blocked = Crisis.settleStrike(poor, 'area1-b1', T0);
  assert(!blocked.ok && blocked.reason === 'insufficient-funds', blocked.reason);
  assert(poor.businesses['area1-b1'].strike.status === 'active', 'strike remains active');
  assert(poor.wallets.cash.balance === 0, 'nothing charged');
});

check('crisis: seven strike days rebel, destroy the business, remove workers and preserve progress', () => {
  const state = crisisGame();
  const business = state.businesses['area1-b1'];
  business.vp.level = 3;
  scheduleStrike(state);
  Crisis.processCrises(state, T0);
  Crisis.processCrises(state, T0 + 7 * DAY);
  assert(business.strike.status === 'rebellion', business.strike.status);
  assert(business.destruction.status === 'destroyed', 'destroyed');
  assert(business.destruction.stationsLost === 5, 'stations recorded lost');
  assert(business.destruction.workersLost.length === 1 && !state.workers.w1, 'workers removed');
  assert(business.assignments.every((worker) => worker === null), 'assignments cleared');
  assert(business.vp.level === 3, 'VP preserved');
  assert(business.owned === false, 'ownership record preserved');
  assert(Biz.incomeOf(state, business, T0 + 7 * DAY) === 0, 'income stopped');
  assert(state.stats.rebellions === 1, 'one rebellion');
  const historyBefore = state.crisis.history.length;
  Crisis.processCrises(state, T0 + 8 * DAY);
  assert(state.stats.rebellions === 1, 'no duplicate rebellion');
  assert(state.crisis.history.length === historyBefore, 'no duplicate events');
});

check('crisis: rebuild restores access, lease and VP but not workers or stations', () => {
  const state = crisisGame();
  const business = state.businesses['area1-b1'];
  business.vp.level = 2;
  scheduleStrike(state);
  Crisis.processCrises(state, T0);
  Crisis.processCrises(state, T0 + 7 * DAY);
  const quote = Crisis.rebuildQuote(state, 'area1-b1');
  assert(quote && quote.cost > Math.round(BUSINESS_BY_ID['area1-b1'].unlockCost * 0.5), 'rebuild cost includes surcharge');
  const cashBefore = balanceOf(state, 'cash');
  const result = Crisis.rebuildBusiness(state, 'area1-b1', T0 + 7 * DAY);
  assert(result.ok, result.reason);
  assert(near(cashBefore - balanceOf(state, 'cash'), quote.cost), 'rebuild charged once');
  assert(business.destruction.status === 'none' && business.strike.status === 'none', 'status cleared');
  assert(business.lease.active, 'lease restored');
  assert(business.stations.every((station) => station.units === 0), 'stations stay gone');
  assert(!state.workers.w1 && business.assignments.every((worker) => worker === null), 'workers stay gone');
  assert(business.vp.level === 2, 'VP preserved');
  assert(business.destruction.rebuildHistory.length === 1, 'rebuild history saved');
  assert(business.destruction.rebuildHistory[0].cost === quote.cost, 'rebuild cost history');
  const cashAfter = balanceOf(state, 'cash');
  assert(!Crisis.rebuildBusiness(state, 'area1-b1', T0 + 7 * DAY).ok, 'repeat rebuild refused');
  assert(near(balanceOf(state, 'cash'), cashAfter), 'no second rebuild charge');
});

check('crisis: active strike and event IDs survive save/load without rerolls or duplicate starts', () => {
  const state = crisisGame();
  scheduleStrike(state);
  Crisis.processCrises(state, T0);
  saveState(state, T0);
  const loaded = loadState().state;
  const business = loaded.businesses['area1-b1'];
  assert(business.strike.status === 'active', 'strike restored');
  assert(business.strike.eventId, 'event id saved');
  const quote = Crisis.strikeQuote(loaded, 'area1-b1', T0 + 2 * DAY);
  assert(quote && quote.stage === 2, `stage ${quote?.stage}`);
  const starts = loaded.crisis.history.filter((event) => event.type === 'strike-start').length;
  Crisis.processCrises(loaded, T0 + 2 * DAY);
  assert(loaded.crisis.history.filter((event) => event.type === 'strike-start').length === starts, 'no start reroll');
  const ids = loaded.crisis.history.map((event) => event.id);
  assert(new Set(ids).size === ids.length, 'unique event ids');
});

check('crisis: scheduled strike survives reload and does not reroll', () => {
  const state = crisisGame();
  Crisis.processCrises(state, T0);
  const scheduled = { ...state.crisis.nextStrike };
  saveState(state, T0);
  const loaded = loadState().state;
  assert(loaded.crisis.nextStrike.at === scheduled.at, 'schedule time kept');
  assert(loaded.crisis.nextStrike.businessId === scheduled.businessId, 'business kept');
  Crisis.processCrises(loaded, T0);
  assert(loaded.crisis.nextStrike.at === scheduled.at && loaded.crisis.nextStrike.businessId === scheduled.businessId, 'no reroll');
});

check('crisis: event history records dates, business, district, amount and outcome once', () => {
  const state = crisisGame();
  makeDelinquent(state, 7);
  Crisis.processCrises(state, T0);
  const events = state.crisis.history;
  assert(events.some((event) => event.type === 'lease-delinquent'), 'delinquency event');
  assert(events.some((event) => event.type === 'lease-interest' && event.amount > 0), 'interest event');
  assert(events.some((event) => event.type === 'station-liquidation' && event.currency === 'cash'), 'liquidation event');
  assert(events.every((event) => Number.isFinite(event.at) && event.businessId && event.districtId), 'event fields');
  assert(events.every((event) => event.outcome), 'event outcome');
  const html = UI.eventHistoryCard(state, { businessId: 'area1-b1', limit: 40 });
  assert(html.includes('Bank foreclosure') && html.includes('Station liquidation'), 'event log UI');
  assert(gameDayOf(state, T0) >= 1, 'game day helper');
});

check('crisis: UI exposes delinquency, foreclosure, strike, rebuild and event controls', () => {
  const delinquent = crisisGame();
  makeDelinquent(delinquent, 3);
  Crisis.processCrises(delinquent, T0);
  const screen = UI.businessScreen(delinquent, 'area1-b1');
  assert(screen.includes('Recover delinquent lease') && screen.includes('Daily interest'), 'delinquency panel');
  const modal = UI.modalDelinquency(delinquent, 'area1-b1');
  assert(modal.includes('data-action="recoverLease"') && modal.includes('Foreclosure countdown'), 'delinquency modal');
  assert(UI.cityPanel(delinquent, { type: 'district', id: 'area1' }).includes('LATE'), 'district list crisis tag');

  const foreclosed = crisisGame();
  makeDelinquent(foreclosed, 8);
  Crisis.processCrises(foreclosed, T0);
  const bank = UI.modalForeclosure(foreclosed, 'area1-b1');
  assert(bank.includes('Recover from bank') || bank.includes('data-action="recoverForeclosure"'), 'foreclosure modal');
  assert(bank.includes('Bank liquidation report'), 'liquidation report');
  assert(UI.businessScreen(foreclosed, 'area1-b1').includes('Foreclosed by the bank'), 'foreclosure screen');

  const strike = crisisGame();
  scheduleStrike(strike);
  Crisis.processCrises(strike, T0);
  const strikeModal = UI.modalStrike(strike, 'area1-b1');
  assert(strikeModal.includes('data-action="settleStrike"') && strikeModal.includes('Escalation'), 'strike modal');
  assert(UI.businessScreen(strike, 'area1-b1').includes('Workers on strike'), 'strike card');

  const destroyed = crisisGame();
  scheduleStrike(destroyed);
  Crisis.processCrises(destroyed, T0);
  Crisis.processCrises(destroyed, T0 + 7 * DAY);
  const rebuild = UI.modalRebuild(destroyed, 'area1-b1');
  assert(rebuild.includes('data-action="rebuildBusiness"') && rebuild.includes('Shortage'), 'rebuild modal');
  assert(UI.businessScreen(destroyed, 'area1-b1').includes('Ruined building'), 'destroyed screen');
});

check('crisis: offline strike days escalate and rebel once', () => {
  const state = crisisGame();
  const business = state.businesses['area1-b1'];
  business.owned = true;
  business.lease = null;
  scheduleStrike(state);
  Crisis.processCrises(state, T0);
  const report = applyOfflineIncome(state, 7 * DAY, T0 + 7 * DAY);
  assert(business.destruction.status === 'destroyed', 'offline rebellion');
  assert(business.strike.status === 'rebellion', 'strike rebellion state');
  assert(report.crisisEvents.some((event) => event.type === 'worker-rebellion'), 'offline rebellion event');
  const history = state.crisis.history.length;
  Crisis.processCrises(state, T0 + 8 * DAY);
  assert(state.stats.rebellions === 1 && state.crisis.history.length === history, 'no duplicate offline rebellion');
});

check('crisis: a scheduled strike missed during offline time rebels when overdue', () => {
  const state = crisisGame();
  state.crisis.nextStrike = { at: T0 - 10 * DAY, businessId: 'area1-b1' };
  state.crisis.processedAt = T0 - 10 * DAY;
  Crisis.processCrises(state, T0);
  const business = state.businesses['area1-b1'];
  assert(business.strike.status === 'rebellion', business.strike.status);
  assert(business.destruction.status === 'destroyed', 'destroyed after overdue strike');
});

check('crisis: strike scheduling respects configured frequency bounds', () => {
  const state = crisisGame();
  Crisis.processCrises(state, T0);
  const first = state.crisis.nextStrike;
  assert(first && first.at >= T0 + STRIKE.firstMinDays * DAY && first.at <= T0 + STRIKE.firstMaxDays * DAY + 1, 'first strike window');
  scheduleStrike(state);
  Crisis.processCrises(state, T0);
  Crisis.settleStrike(state, 'area1-b1', T0);
  const next = state.crisis.nextStrike;
  assert(next && next.at >= T0 + STRIKE.minDaysBetween * DAY && next.at <= T0 + STRIKE.maxDaysBetween * DAY + 1, 'resolved strike window');
});

check('crisis: legacy saves migrate crisis fields and original lease amounts', () => {
  const legacy = freshGame();
  Biz.openBusiness(legacy, 'area1-b1', T0);
  delete legacy.crisis;
  delete legacy.businesses['area1-b1'].leaseCrisis;
  delete legacy.businesses['area1-b1'].strike;
  delete legacy.businesses['area1-b1'].destruction;
  delete legacy.businesses['area1-b1'].lease.originalAmount;
  const normalized = normalizeState(JSON.parse(JSON.stringify(legacy)));
  assert(normalized.crisis && normalized.crisis.history.length === 0, 'global crisis defaults');
  const business = normalized.businesses['area1-b1'];
  assert(business.leaseCrisis.status === 'none' && business.strike.status === 'none' && business.destruction.status === 'none', 'business crisis defaults');
  assert(business.lease.originalAmount === business.lease.amount, 'original lease fallback');
  assert(normalized.businesses['area1-b2'].unlocked === false, 'unrelated progress preserved');
});

check('crisis: a struck business leaves district income and other operations intact', () => {
  const state = crisisGame();
  Biz.openBusiness(state, 'area1-b2', T0);
  for (let index = 0; index < 5; index += 1) Biz.buyStation(state, 'area1-b2', index, T0);
  scheduleStrike(state);
  Crisis.processCrises(state, T0);
  const struck = state.businesses['area1-b1'];
  const other = state.businesses['area1-b2'];
  assert(Biz.businessSnapshot(state, 'area1-b1').operational === false, 'struck not operational');
  assert(Biz.businessSnapshot(state, 'area1-b2').operational === true, 'other operational');
  assert(near(Biz.incomeForCurrency(state, 'cash', T0), Biz.incomeOf(state, other, T0)), 'district income excludes strike');
  Crisis.settleStrike(state, 'area1-b1', T0);
  assert(Biz.businessSnapshot(state, 'area1-b1').operational === true, 'operations restored after settlement');
});

/* ----------------------------------------------------- world / prestige */

function worldGame(now = T0) {
  const state = createInitialState(now);
  World.ensureWorld(state, now);
  addMoney(state, 'cash', 1_000_000);
  addMoney(state, 'gems', 1_000);
  return state;
}

function setPrestige(state, level, now = T0) {
  state.world.prestigeLevel = level;
  World.ensureWorld(state, now);
  Bunkers.syncBunkerUnlocks(state, now);
}

/** Fill every required district's current-run earnings to its target. */
function fundRun(state, scale = 1) {
  const info = prestigeInfo(state);
  state.world.runEarnedByDistrict = state.world.runEarnedByDistrict ?? {};
  for (const district of info.districts) {
    state.world.runEarnedByDistrict[district.key] = district.target * scale;
  }
  return info;
}

check('world: exactly 25 configured cities and 25 distinct local currencies', () => {
  assert(CITIES.length === 25, `cities ${CITIES.length}`);
  const currencies = new Set(CITIES.map((city) => city.currency));
  assert(currencies.size === 25, `currencies ${currencies.size}`);
  for (const city of CITIES) assert(CURRENCIES[city.currency], `missing currency ${city.currency}`);
  assert(CITIES[0].name === "Founder's Row" && CITIES[24].name === "Empire's Edge", 'ordered city names');
});

check('world: only the first city is available before prestige', () => {
  const state = worldGame();
  assert(state.world.cities['founders-row'].unlocked, 'start city unlocked');
  assert(!state.world.cities.copperfield.unlocked, 'second city locked');
  assert(World.cityOverview(state, 'copperfield').requirement === 2, 'city 2 requires prestige 2');
  const failed = World.switchCity(state, 'copperfield');
  assert(!failed.ok && failed.reason === 'city-locked', 'locked city cannot be entered');
});

check('world: city switching preserves independent businesses, workers and wallets', () => {
  const state = worldGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  Biz.buyStation(state, 'area1-b1', 0, T0);
  const cash = balanceOf(state, 'cash');
  setPrestige(state, 2);
  assert(World.switchCity(state, 'copperfield', T0).ok, 'unlocked city enters');
  assert(state.cityCurrency === 'copper', 'local currency active');
  assert(!state.businesses['area1-b1'].unlocked, 'new city is fresh');
  addMoney(state, 'copper', 50_000);
  Biz.openBusiness(state, 'area1-b1', T0);
  const copper = balanceOf(state, 'copper');
  assert(World.switchCity(state, 'founders-row', T0).ok, 'return to first city');
  assert(state.cityCurrency === 'cash', 'cash active again');
  assert(Biz.businessSnapshot(state, 'area1-b1').stationsBuilt === 1, 'first city stations preserved');
  assert(balanceOf(state, 'cash') === cash, 'first city wallet preserved');
  assert(World.switchCity(state, 'copperfield', T0).ok, 'second city still available');
  assert(Biz.businessSnapshot(state, 'area1-b1').unlocked, 'second city business preserved');
  assert(balanceOf(state, 'copper') === copper, 'second city wallet preserved');
});

function inactiveCityGame() {
  const state = worldGame();
  setPrestige(state, 2);
  assert(World.switchCity(state, 'copperfield', T0).ok, 'enter second city');
  Biz.openBusiness(state, 'area1-b1', T0);
  addMoney(state, 'copper', 20_000);
  for (let index = 0; index < 4; index += 1) {
    assert(Biz.buyStation(state, 'area1-b1', index, T0).ok, `station ${index + 1}`);
  }
  const rate = Biz.incomeForCurrency(state, 'copper', T0);
  assert(rate > 0, 'second city has local income');
  assert(World.switchCity(state, 'founders-row', T0 + 1000).ok, 'leave second city');
  const before = state.world.cities.copperfield.snapshot.wallets.copper.balance;
  return { state, rate, before };
}

check('world: inactive cities earn bounded offline income while elsewhere', () => {
  const { state, rate, before } = inactiveCityGame();
  const activeCash = balanceOf(state, 'cash');
  const now = T0 + 1000 + GAME.inactiveCapMs * 4;
  const report = accrueInactiveCities(state, now, { force: true });
  assert(balanceOf(state, 'cash') === activeCash, 'active city wallet is not touched');
  assert(report.total > 0, 'inactive catch-up paid');
  const after = state.world.cities.copperfield.snapshot.wallets.copper.balance;
  assert(after > before, `copper went ${before} -> ${after}`);
  const expected = Math.floor(rate * (GAME.inactiveCapMs / 1000) * GAME.inactiveEfficiency);
  assert(after - before <= expected + 1, `bounded by ${expected}, got ${after - before}`);
  assert(state.world.cities.copperfield.summary?.byCurrency?.copper > 0, 'world summary updated');
  const away = state.world.cities.copperfield.away;
  assert(away && away.currency === 'copper' && away.amount === after - before, `away indicator ${away?.amount}`);
  assert(away.total >= away.amount && away.since === T0 + 1000, 'away totals and start time');
  const cardHtml = UIWorld.worldScreen(state, now);
  assert(cardHtml.includes('world-city-away') && cardHtml.includes('away'), 'city card exposes away earnings');

  const again = accrueInactiveCities(state, now, { force: true });
  assert(again.total === 0, 'same timestamp cannot pay twice');
  assert(state.world.cities.copperfield.snapshot.wallets.copper.balance === after, 'wallet unchanged on repeat');
});

check('world: the online tick advances inactive cities', () => {
  const { state } = inactiveCityGame();
  const before = state.world.cities.copperfield.snapshot.wallets.copper.balance;
  state.world.inactiveTickAt = 0;
  const report = tick(state, 10_000, T0 + 1000 + 10_000);
  assert(report.inactive && report.inactive.total > 0, 'tick reports inactive earnings');
  assert(state.world.cities.copperfield.snapshot.wallets.copper.balance > before, 'inactive wallet advanced');
});

check('world: switching into an inactive city pays its idle catch-up', () => {
  const { state, before } = inactiveCityGame();
  const now = T0 + 1000 + GAME.inactiveCapMs * 2;
  const result = World.switchCity(state, 'copperfield', now);
  assert(result.ok, 'city entered');
  assert(balanceOf(state, 'copper') > before, 'arriving wallet includes idle income');
  assert(state.world.cities.copperfield.summary?.byCurrency?.copper > 0, 'arriving summary current');
  assert(state.world.cities.copperfield.away === null, 'entering clears the away indicator');
});

check('world: inactive idle catch-up is persisted without double payment', () => {
  const { state } = inactiveCityGame();
  const now = T0 + 1000 + GAME.inactiveCapMs;
  accrueInactiveCities(state, now, { force: true });
  const before = state.world.cities.copperfield.snapshot.wallets.copper.balance;
  const awayBefore = state.world.cities.copperfield.away?.amount;
  saveState(state, now);
  const loaded = loadState().state;
  assert(loaded.world.cities.copperfield.snapshot.wallets.copper.balance === before, 'snapshot wallet persisted');
  assert(loaded.world.cities.copperfield.away?.amount === awayBefore, 'away indicator persisted');
  const again = accrueInactiveCities(loaded, now, { force: true });
  assert(again.total === 0, 'reload cannot reclaim the same window');
});

check('world: every city has a specialization that boosts its own district only', () => {
  const state = worldGame();
  assert(CITIES.every((city) => city.specialization?.name && city.specialization.incomeBonus > 0), 'all 25 cities specialized');
  const matching = state.businesses['area1-b1'];
  const other = state.businesses['area2-b1'];
  assert(Biz.cityIncomeFactor(state, matching) > 1, 'matching district gets a bonus');
  assert(Biz.cityIncomeFactor(state, other) === 1, 'other districts do not');
});

check('world: trade routes connect cities, cost once and boost both ends', () => {
  const state = worldGame();
  addMoney(state, 'cash', 100_000);
  Biz.openBusiness(state, 'area1-b1', T0);
  const business = state.businesses['area1-b1'];
  const before = Trade.tradeMultiplier(state, 'copperfield');
  setPrestige(state, 2);
  assert(World.switchCity(state, 'copperfield', T0).ok, 'enter route city');
  addMoney(state, 'copper', 100_000);
  assert(Trade.canCreateTradeRoute(state, 'founders-row').ok, 'route is available');
  const cost = Trade.tradeRouteCost(state, 'founders-row');
  const cash = balanceOf(state, 'copper');
  const route = Trade.createTradeRoute(state, 'founders-row', T0 + 500);
  assert(route.ok && route.cost === cost, `route ${route.reason ?? ''}`);
  assert(balanceOf(state, 'copper') === cash - cost, 'route costs are paid exactly once');
  assert(Trade.tradeRoutes(state).length === 1, 'route is stored on world meta');
  assert(Trade.tradeMultiplier(state, 'copperfield') > before, 'origin endpoint is boosted');
  assert(World.switchCity(state, 'founders-row', T0 + 600).ok, 'return to origin');
  assert(Trade.tradeMultiplier(state, 'founders-row') > 1, 'other endpoint is boosted');
  assert(!Trade.createTradeRoute(state, 'copperfield', T0 + 700).ok, 'duplicate route is refused');
});

check('supply chains: routes auto-pair businesses, ship cargo and upgrade tiers', () => {
  const state = worldGame();
  addMoney(state, 'cash', 100_000_000);
  Biz.openBusiness(state, 'area1-b1', T0);
  Biz.buyStation(state, 'area1-b1', 0, T0);
  setPrestige(state, 2);
  assert(World.switchCity(state, 'copperfield', T0 + 100).ok, 'enter supplier city');
  addMoney(state, 'copper', 100_000_000);
  Biz.openBusiness(state, 'area1-b1', T0 + 200);
  Biz.buyStation(state, 'area1-b1', 0, T0 + 200);
  const created = Trade.createTradeRoute(state, 'founders-row', T0 + 1000);
  assert(created.ok, created.reason);
  const route = created.route;
  assert(route.supply && route.supply.supplierBusinessId && route.supply.consumerBusinessId, 'auto-paired businesses');
  assert(route.supply.supplierBusinessId === 'area1-b1', 'upstream supplier');
  assert(route.supply.consumerBusinessId === 'area1-b1', 'downstream consumer');
  assert(route.supply.tier === 1 && route.supplyBonusPct === 15, 'starts at tier 1 and 15%');
  assert(route.supply.cargo === 'Fresh Produce', `cargo ${route.supply.cargo}`);
  assert(Trade.supplyCargoFor('area4', 'area5', 1) === 'Raw Materials', 'industrial tier 1');
  assert(Trade.supplyCargoFor('area4', 'area5', 2) === 'Refined Alloys', 'industrial tier 2');
  assert(Trade.supplyCargoFor('area4', 'area7', 4) === 'Microchips', 'industrial tier 4');
  assert(Trade.supplyCargoFor('area6', 'area3', 1) === 'Luxury Goods', 'luxury cargo');

  const quote = Trade.supplyContractQuote(state, route.id, T0 + 2000);
  assert(quote.ok && quote.tier === 1 && quote.cost > 0, 'contract quote');
  assert(quote.waiting && quote.canFulfill, 'can pay before the shipment completes');
  const done = Trade.supplyContractQuote(state, route.id, T0 + 2000 + 16 * 60_000);
  assert(done.shipmentComplete && done.cost === 0, 'waiting completes the shipment');
  const gems = balanceOf(state, 'gems');
  const fulfilled = Trade.fulfillSupplyContract(state, route.id, T0 + 2000);
  assert(fulfilled.ok && fulfilled.tier === 2 && fulfilled.bonusPct === 25, 'tier 2 and +25%');
  assert(fulfilled.gems === 10 && balanceOf(state, 'gems') === gems + 10, 'contract Gems paid');
  assert(route.supply.contractStartedAt === T0 + 2000, 'shipment timer resets');
  for (let tier = 2; tier < 5; tier += 1) {
    assert(Trade.fulfillSupplyContract(state, route.id, T0 + 3000).ok, `tier ${tier + 1}`);
  }
  assert(route.supply.tier === 5 && route.supplyBonusPct === 55, 'caps at tier 5 and +55%');
  assert(!Trade.fulfillSupplyContract(state, route.id, T0 + 4000).ok, 'max tier refuses');

  assert(World.switchCity(state, 'founders-row', T0 + 5000).ok, 'return to consumer city');
  const supplierSnapshot = state.world.cities.copperfield.snapshot.businesses['area1-b1'];
  const active = Trade.supplyBonusForBusiness(state, 'area1-b1', T0 + 5000);
  assert(active.role === 'consumer' && active.active, 'consumer bonus active');
  const boosted = Biz.grossIncomeOf(state, state.businesses['area1-b1'], T0 + 5000);
  supplierSnapshot.damage = { status: 'damaged', penalty: 0.2 };
  const paused = Trade.supplyBonusForBusiness(state, 'area1-b1', T0 + 5000);
  assert(!paused.active && paused.bonusPct === 0, 'damaged upstream pauses the bonus');
  const base = Biz.grossIncomeOf(state, state.businesses['area1-b1'], T0 + 5000);
  assert(base > 0 && near(boosted / base, 1.55), `downstream multiplier ${boosted / base}`);
  const badge = UI.interiorPanel(state, 'area1-b1', 0);
  assert(badge.includes('Receiving') && badge.includes('BONUS PAUSED'), 'interior route badge');
});

check('supply chains: pairings, tiers, cargo and contract timers survive save/load', () => {
  const state = worldGame();
  addMoney(state, 'cash', 100_000_000);
  Biz.openBusiness(state, 'area1-b1', T0);
  Biz.buyStation(state, 'area1-b1', 0, T0);
  setPrestige(state, 2);
  World.switchCity(state, 'copperfield', T0 + 100);
  addMoney(state, 'copper', 100_000_000);
  Biz.openBusiness(state, 'area1-b1', T0 + 200);
  Biz.buyStation(state, 'area1-b1', 0, T0 + 200);
  const route = Trade.createTradeRoute(state, 'founders-row', T0 + 1000).route;
  assert(Trade.fulfillSupplyContract(state, route.id, T0 + 1000).ok, 'tier before save');
  saveState(state, T0 + 1500);
  const loaded = loadState();
  const saved = Trade.tradeRoutes(loaded.state)[0];
  assert(saved.supply.supplierBusinessId === 'area1-b1' && saved.supply.tier === 2, 'pairing and tier survive');
  assert(saved.supply.cargo === 'Fresh Produce' && saved.supply.contractGemReward === undefined, 'cargo survives');
  assert(saved.supply.contractStartedAt === T0 + 1000, 'contract timer survives');
  assert(saved.supplyTier === 2 && saved.supplyBonusPct === 25, 'route aliases survive');
  const modal = UIWorld.modalTradeRoutes(loaded.state, saved.id);
  assert(modal.includes('Supply Contracts') && modal.includes('TIER 2/5'), 'supply contract panel');
  assert(modal.includes('data-action="fulfillSupplyContract"') || modal.includes('Maxed'), 'contract action');
});

check('world: managers are city-local, improve idle policy and take upkeep', () => {
  const state = worldGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  assert(Biz.buyStation(state, 'area1-b1', 0, T0).ok, 'station built');
  const summary = Managers.managerSummary(state, 'founders-row');
  assert(summary && summary.canHire && summary.nextTier === 1, 'caretaker is available');
  const beforeCash = balanceOf(state, 'cash');
  const hired = Managers.hireManager(state, 'founders-row', T0);
  assert(hired.ok && hired.tier === 1, `hire ${hired.reason ?? ''}`);
  assert(balanceOf(state, 'cash') === beforeCash - summary.cost, 'manager is paid for once');
  assert(Managers.managerOf(state, 'founders-row').efficiencyBonus > 0, 'manager has idle bonus');
  addMoney(state, 'cash', 100_000);
  assert(Managers.hireManager(state, 'founders-row', T0 + 1).ok, 'upgrade to director');
  assert(Managers.managerOf(state, 'founders-row').tier === 2, 'director on the map record');
  assert(!Managers.hireManager(state, 'founders-row', T0 + 2).ok, 'max tier refuses another upgrade');

  setPrestige(state, 2);
  assert(World.switchCity(state, 'copperfield', T0 + 1000).ok, 'enter unmanaged city');
  Biz.openBusiness(state, 'area1-b1', T0 + 1000);
  addMoney(state, 'copper', 50_000);
  for (let index = 0; index < 4; index += 1) assert(Biz.buyStation(state, 'area1-b1', index, T0 + 1000).ok, `station ${index + 1}`);
  assert(World.switchCity(state, 'founders-row', T0 + 2000).ok, 'leave city');
  const snapshotBefore = state.world.cities.copperfield.snapshot.wallets.copper.balance;
  const now = T0 + 2000 + GAME.inactiveCapMs + 5 * 60 * 1000;
  const report = accrueInactiveCities(state, now, { force: true });
  const snapshotAfter = state.world.cities.copperfield.snapshot.wallets.copper.balance;
  assert(report.total > 0 && snapshotAfter > snapshotBefore, 'managed idle city still earns');
  const away = state.world.cities.copperfield.away;
  assert(away.ledger.length === 1 && away.ledger[0].managerTier === 0, 'unmanaged ledger entry');
  assert(away.ledger[0].upkeep === 0, 'no manager means no upkeep');

  const foundersBefore = state.world.cities['founders-row'].snapshot.wallets.cash.balance;
  const foundersNow = now + 5 * 60 * 1000;
  assert(World.switchCity(state, 'copperfield', now).ok, 'back to copperfield');
  const foundersReport = accrueInactiveCities(state, foundersNow, { force: true, cityId: 'founders-row' });
  const foundersAfter = state.world.cities['founders-row'].snapshot.wallets.cash.balance;
  assert(foundersReport.total > 0 && foundersAfter > foundersBefore, 'manager city earns while away');
  const foundersAway = state.world.cities['founders-row'].away;
  assert(foundersAway.ledger.at(-1).managerTier === 2, 'director is recorded');
  assert(foundersAway.ledger.at(-1).upkeep > 0, 'manager upkeep is withheld');
  assert(foundersAway.ledger.at(-1).gross > foundersAway.ledger.at(-1).total, 'net is below gross');
});

check('world: a director resolves affordable strikes while the city is inactive', () => {
  const state = worldGame();
  setPrestige(state, 2);
  assert(World.switchCity(state, 'copperfield', T0).ok, 'enter city');
  addMoney(state, 'copper', 100_000);
  Biz.openBusiness(state, 'area1-b1', T0);
  for (let index = 0; index < 5; index += 1) assert(Biz.buyStation(state, 'area1-b1', index, T0).ok, `station ${index + 1}`);
  state.workers.w1 = { id: 'w1', name: 'Ava', rarity: 'common', role: 'Barista', level: 1, portrait: 'A', assignedTo: 'area1-b1', slot: 0 };
  state.workerOrder = ['w1'];
  state.businesses['area1-b1'].assignments[0] = 'w1';
  assert(Managers.hireManager(state, 'copperfield', T0).ok, 'caretaker');
  assert(Managers.hireManager(state, 'copperfield', T0 + 1).ok, 'director');
  state.crisis.nextStrike = { at: T0 + 1000, businessId: 'area1-b1' };
  state.crisis.processedAt = T0 + 1000;
  Crisis.processCrises(state, T0 + 1000);
  assert(state.businesses['area1-b1'].strike.status === 'active', 'strike starts before leaving');
  assert(World.switchCity(state, 'founders-row', T0 + 2000).ok, 'leave struck city');
  const report = accrueInactiveCities(state, T0 + 2000 + 2 * 60 * 1000, { force: true, cityId: 'copperfield' });
  const away = state.world.cities.copperfield.away;
  assert(report.total > 0, 'director restores idle production');
  assert(away.ledger.at(-1).managerActions.some((action) => action.type === 'strike-settled'), 'manager action recorded');
  assert(state.world.cities.copperfield.snapshot.businesses['area1-b1'].strike.status === 'settled', 'strike settled');
});

check('world: attention, filters and onboarding summarize inactive activity', () => {
  const state = worldGame();
  setPrestige(state, 2);
  addMoney(state, 'cash', 100_000);
  Biz.openBusiness(state, 'area1-b1', T0);
  Biz.buyStation(state, 'area1-b1', 0, T0);
  assert(Managers.hireManager(state, 'founders-row', T0).ok, 'hire a manager');
  assert(Managers.hireManager(state, 'founders-row', T0 + 1).ok, 'upgrade to director');
  assert(World.switchCity(state, 'copperfield', T0 + 1000).ok, 'leave an earning city');
  Biz.openBusiness(state, 'area1-b1', T0 + 1000);
  Biz.buyStation(state, 'area1-b1', 0, T0 + 1000);
  World.switchCity(state, 'founders-row', T0 + 2000);
  const now = T0 + 2000 + 5 * 60 * 1000;
  accrueInactiveCities(state, now, { force: true });
  const attention = World.cityAttention(state, 'copperfield');
  assert(attention.away > 0 && attention.label === 'Away', 'away attention row');
  const summary = World.worldAttention(state);
  assert(summary.awayCities >= 1 && summary.managed >= 1, 'summary aggregates attention');
  const awayOnly = UIWorld.worldScreen(state, now, { filter: 'away' });
  assert(awayOnly.includes('world-filter-chip') && awayOnly.includes('Copperfield') && !awayOnly.includes(">Founder's Row"), 'filter shows only away cities');
  const managedOnly = UIWorld.worldScreen(state, now, { filter: 'managed' });
  assert(managedOnly.includes('Founder') && managedOnly.includes('City Director'), 'manager filter and chip');
  assert(UIWorld.worldScreen(state, now).includes('data-action="dismissIdleHint"'), 'one-time onboarding hint');
  state.settings.idleHintSeen = true;
  assert(!UIWorld.worldScreen(state, now).includes('dismissIdleHint'), 'dismissed hint stays quiet');
  const report = UIWorld.modalIdleReport(state);
  assert(report.includes('Empire Idle Report') && report.includes('Uncollected') && report.includes('upkeep'), 'idle report ledger');
  const managerModal = UIWorld.modalCityManage(state, 'founders-row');
  assert(managerModal.includes('City Director') && (managerModal.includes('data-action="hireManager"') || managerModal.includes('highest manager tier')), 'manager modal');
  const tradeModal = UIWorld.modalTradeRoutes(state);
  assert(tradeModal.includes('Trade Network') && tradeModal.includes('data-action="createTradeRoute"'), 'trade modal');
});

check('world: attention totals include live incidents and match city badges', () => {
  const state = incidentGame();
  assert(World.worldAttention(state, T0).needsAttention === 0, 'quiet empire');
  Crisis.scheduleWeather(state, T0);
  Crisis.processIdleEvents(state, T0);
  const damaged = Object.values(state.businesses).filter((business) => business.damage?.status === 'damaged').length;
  assert(damaged > 0, 'weather damages a business');
  const city = World.cityAttention(state, state.world.activeCityId, T0);
  assert(city.weather && city.incidents === 1, 'weather is a live incident');
  assert(city.needsAttention === damaged + 1, `city total ${city.needsAttention}, damaged ${damaged}`);
  const summary = World.worldAttention(state, T0);
  assert(summary.incidents === 1 && summary.needsAttention === damaged + 1, 'world total matches');
  const html = UIWorld.worldScreen(state, T0);
  assert(html.includes(`Global incident desk · <span class="world-desk-badge">${damaged + 1}</span>`), 'global desk badge');
  assert(html.includes(`⚠ ${damaged + 1} attention`), 'city attention badge');
  assert(html.includes(`Incident desk · ${damaged + 1}`), 'city desk count');
  const filtered = UIWorld.worldScreen(state, T0, { filter: 'attention' });
  const grid = filtered.slice(filtered.indexOf('world-map-grid'));
  assert(grid.includes('Founder') && !grid.includes('Copperfield'), 'attention filter contains the incident city');
});

check('world: managers and trade routes survive save/load', () => {
  const state = worldGame();
  addMoney(state, 'cash', 100_000);
  Biz.openBusiness(state, 'area1-b1', T0);
  assert(Managers.hireManager(state, 'founders-row', T0).ok, 'hire before save');
  setPrestige(state, 2);
  assert(World.switchCity(state, 'copperfield', T0 + 1000).ok, 'enter route city');
  addMoney(state, 'copper', 100_000);
  assert(Trade.createTradeRoute(state, 'founders-row', T0 + 2000).ok, 'route before save');
  saveState(state, T0 + 3000);
  const loaded = loadState();
  assert(loaded, 'save loads');
  assert(loaded.state.world.cities['founders-row'].manager.tier === 1, 'manager survives');
  assert(Trade.tradeRoutes(loaded.state).length === 1, 'trade route survives');
  assert(loaded.state.world.trade.routes[0].from === 'copperfield', 'route endpoints survive');
});

check('world: prestige is a New Game+ reset to City 1, District 1', () => {
  const state = worldGame();
  setPrestige(state, 2);
  assert(World.switchCity(state, 'copperfield', T0).ok, 'travel to City 2');
  addMoney(state, 'copper', 50_000);
  Biz.openBusiness(state, 'area1-b2', T0);
  addMoney(state, 'copper', 5_000);
  state.workers['worker-keep'] = {
    id: 'worker-keep', rarity: 'common', level: 3, duplicates: 0, assignedTo: 'area1-b2', slot: 0,
  };
  state.workerOrder.push('worker-keep');
  state.fragments = 42;
  fundRun(state);
  const gems = balanceOf(state, 'gems');
  const result = World.prestigeReset(state, T0);
  assert(result.ok && result.level === 3, 'prestige succeeded');
  assert(state.world.activeCityId === 'founders-row', 'back in City 1');
  assert(state.currentDistrictId === 'area1', 'back in District 1');
  assert(state.districts.area1.unlocked && !state.districts.area2.unlocked && !state.districts.area7.unlocked, 'Districts 2–7 re-locked');
  assert(balanceOf(state, 'cash') === CITY_BY_ID['founders-row'].seed, 'City 1 seed cash only');
  for (const currency of ['gold', 'rubies', 'tokens', 'platinum', 'diamonds', 'credits', 'copper']) {
    assert(balanceOf(state, currency) === 0, `${currency} reset to 0`);
  }
  assert(!state.businesses['area1-b2'].unlocked, 'business progress reset');
  assert(state.workers['worker-keep'] && state.workers['worker-keep'].assignedTo === null, 'drawn worker kept and unassigned');
  assert(state.workers['worker-keep'].level === 3, 'worker level kept');
  assert(state.fragments === 42, 'worker upgrade fragments kept');
  assert(balanceOf(state, 'gems') === gems, 'Gems preserved');
  assert(!state.world.cities.ironhaven.unlocked, 'cities above the new level stay locked');
});

check('prestige: eligibility requires every unlocked district and is blocked otherwise', () => {
  const state = worldGame();
  fundRun(state, 0.99);
  assert(!prestigeInfo(state).eligible, 'not eligible below requirement');
  assert(!World.prestigeReset(state, T0).ok, 'reset refused');
  assert(state.world.prestigeLevel === 0, 'level unchanged');
  fundRun(state, 1);
  assert(prestigeInfo(state).eligible, 'eligible at requirement');
  const met = prestigeInfo(state);
  assert(met.progressTarget === met.requirement, 'target is the requirement at the threshold');
  assert(met.progress === 1, 'bar is full at the threshold');
  assert(met.districtsMet === met.districtsRequired, 'every district is met');
  fundRun(state, 2);
  const over = prestigeInfo(state);
  assert(over.progressTarget === over.earned, 'target matches the bar once met');
  assert(over.progress === 1, 'bar never exceeds full');
});

check('prestige: all seven districts of the city must be funded this run', () => {
  const state = worldGame();
  const info = prestigeInfo(state);
  assert(info.districtsRequired === 7, `seven districts at the start, got ${info.districtsRequired}`);
  assert(info.districts.every((district) => district.cityId === 'founders-row'), 'all rows are City 1');
  state.world.runEarnedByDistrict = { [info.districts[0].key]: info.districts[0].target };
  assert(!prestigeInfo(state).eligible, 'a single funded district is not enough');
  for (const district of info.districts.slice(1)) {
    state.world.runEarnedByDistrict[district.key] = district.target;
  }
  const funded = prestigeInfo(state);
  assert(funded.eligible && funded.districtsMet === 7, 'all seven districts funded');
});

check('prestige: higher cities never add to the requirement', () => {
  const state = worldGame();
  setPrestige(state, 10);
  const info = prestigeInfo(state);
  assert(info.districtsRequired === 7, `still seven City 1 districts, got ${info.districtsRequired}`);
  assert(info.districts.every((district) => district.cityId === 'founders-row'), 'only City 1 rows');
  assert(info.cityGroups.length === 1 && info.cityGroups[0].cityId === 'founders-row', 'one City 1 group');
  assert(state.world.cities.riverton.unlocked, 'higher cities stay reachable');
  fundRun(state);
  assert(prestigeInfo(state).eligible, 'City 1 alone unlocks prestige');
});

check('prestige: live income is credited to its own district this run', () => {
  const state = worldGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  for (let index = 0; index < 5; index += 1) Biz.buyStation(state, 'area1-b1', index, T0);
  tick(state, 60_000, T0);
  assert((state.world.runEarnedByDistrict['founders-row:area1'] ?? 0) > 0, 'Downtown credited');
  assert(!state.world.runEarnedByDistrict['founders-row:area2'], 'no other district credited');
  assert(!state.world.runEarnedByDistrict['copperfield:area1'], 'no other city credited');
});

check('prestige: district targets follow the global income multiplier', () => {
  const state = worldGame();
  const base = prestigeInfo(state).districts[0].target;
  assert(base === Math.round(PRESTIGE.districtBaseThreshold), 'base threshold for City 1');
  setPrestige(state, 1);
  const levelled = prestigeInfo(state).districts[0].target;
  assert(levelled === Math.round(base * prestigeMultiplier(1)), 'target follows the multiplier');
  assert(levelled > base, 'a prestige level demands more');
  setPrestige(state, 2);
  const twice = prestigeInfo(state).districts[0].target;
  assert(twice === Math.round(base * prestigeMultiplier(2)), 'and keeps pace at prestige 2');
  assert(twice > levelled, 'each level demands more');
});

check('prestige: targets never outgrow the income multiplier', () => {
  const state = worldGame();
  for (let level = 0; level <= PRESTIGE.maxLevel; level += 1) {
    setPrestige(state, level);
    const info = prestigeInfo(state);
    const ratio = info.districts[0].target / PRESTIGE.districtBaseThreshold;
    assert(ratio <= prestigeMultiplier(level) + 1e-9, `level ${level}: ratio ${ratio}`);
    const expectedNext = prestigeMultiplier(Math.min(PRESTIGE.maxLevel, level + 1));
    assert(near(info.nextMultiplier, expectedNext, 1e-9), `level ${level}: next ${info.nextMultiplier}`);
  }
});

check('prestige: reset wipes city gameplay but preserves meta, Gems and settings', () => {
  const state = worldGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  Biz.buyStation(state, 'area1-b1', 0, T0);
  state.settings.sound = false;
  const gems = balanceOf(state, 'gems');
  fundRun(state);
  assert(Object.keys(state.world.runEarnedByDistrict).length === 7, 'seven district totals funded');
  const result = World.prestigeReset(state, T0);
  assert(result.ok && result.level === 1, 'prestige applied');
  assert(state.businesses['area1-b1'].unlocked === false, 'business progress reset');
  assert(state.businesses['area1-b1'].stations[0].units === 0, 'stations reset');
  assert(balanceOf(state, 'cash') === CITY_BY_ID['founders-row'].seed, 'city wallet reset to seed');
  assert(balanceOf(state, 'gems') === gems, 'Gems preserved');
  assert(state.settings.sound === false, 'settings preserved');
  assert(state.world.prestigeHistory.length === 1, 'prestige history recorded');
  assert(state.world.cities['founders-row'].unlocked, 'city unlock preserved');
  assert(Object.keys(state.world.runEarnedByDistrict).length === 0, 'district run earnings reset');
});

check('prestige: a reset save keeps level, Gems and the queued cloud upsert', () => {
  const state = worldGame();
  fundRun(state);
  const gems = balanceOf(state, 'gems');
  assert(World.prestigeReset(state, T0).ok, 'prestige applied');
  state.pendingCloudSync = true;
  saveState(state, T0 + 1000);
  const loaded = loadState();
  assert(loaded, 'save loads');
  assert(loaded.state.world.prestigeLevel === 1, 'prestige level persisted');
  assert(balanceOf(loaded.state, 'gems') === gems, 'Gems persisted');
  assert(loaded.state.pendingCloudSync === true, 'queued cloud upsert persisted');
  assert(Object.keys(loaded.state.world.runEarnedByDistrict).length === 0, 'reset run state persisted');
});

check('prestige: global income multiplier is 1 + count × per level', () => {
  const state = worldGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  Biz.buyStation(state, 'area1-b1', 0, T0);
  const base = Biz.grossIncomeOf(state, state.businesses['area1-b1'], T0);
  setPrestige(state, 5);
  const boosted = Biz.grossIncomeOf(state, state.businesses['area1-b1'], T0);
  assert(near(boosted / base, 1 + 5 * PRESTIGE.multiplierPerLevel, 1e-9), `multiplier ${boosted / base}`);
  assert(near(boosted, base * prestigeMultiplier(5), 1e-9), 'single prestige factor');
  assert(prestigeMultiplier(0) === 1, 'no prestige means no bonus');
  assert(prestigeMultiplier(25) === 1 + 25 * PRESTIGE.multiplierPerLevel, 'linear at max level');
});

check('prestige: high levels stay finite and formatted', () => {
  const state = worldGame();
  setPrestige(state, 25);
  const info = prestigeInfo(state);
  assert(Number.isFinite(info.multiplier) && info.multiplier > 1, 'finite multiplier');
  assert(info.maxed && info.level === 25, 'max level');
  assert(Number.isFinite(Biz.grossIncomeOf(state, state.businesses['area1-b1'], T0)), 'finite income');
});

check('prestige: all 25 cities unlock at prestige 25 and stay unlocked', () => {
  const state = worldGame();
  setPrestige(state, 24);
  fundRun(state);
  const result = World.prestigeReset(state, T0);
  assert(result.ok && result.level === 25, 'max prestige');
  assert(World.CITIES.every((city) => state.world.cities[city.id].unlocked), 'all cities unlocked');
  assert(state.bunkers.alpha.unlocked && state.bunkers.omega.unlocked, 'both bunkers revealed');
});

/* ----------------------------------------------------------- bunkers */

function bunkerGame(level = 15, now = T0) {
  const state = worldGame(now);
  setPrestige(state, level, now);
  return state;
}

check('bunkers: hidden before prestige gates and revealed permanently', () => {
  const hidden = bunkerGame(14);
  assert(Bunkers.bunkerInfo(hidden, 'alpha', T0).hidden, 'alpha hidden below 15');
  assert(Bunkers.bunkerInfo(hidden, 'omega', T0).hidden, 'omega hidden below 25');
  const alpha = bunkerGame(15);
  assert(!Bunkers.bunkerInfo(alpha, 'alpha', T0).hidden, 'alpha revealed at 15');
  assert(Bunkers.bunkerInfo(alpha, 'omega', T0).hidden, 'omega still hidden');
  state: {
    const state = bunkerGame(25);
    assert(!Bunkers.bunkerInfo(state, 'omega', T0).hidden, 'omega revealed at 25');
    assert(Bunkers.bunkerInfo(state, 'alpha', T0).unlocked, 'alpha remains unlocked');
  }
});

check('bunkers: entry starts a 15-building two-month challenge', () => {
  const state = bunkerGame(15);
  const result = Bunkers.startBunker(state, 'alpha', T0);
  const info = Bunkers.bunkerInfo(state, 'alpha', T0);
  assert(result.ok && result.started, 'challenge started');
  assert(info.bunker.buildings.length === 15, '15 fixed buildings');
  assert(info.remainingMs === BUNKER_CHALLENGE_MS, 'two-month timer');
  assert(info.status === 'active', 'active status');
  assert(info.balance > 0, 'starting challenge credits');
});

check('bunkers: purchases and max upgrades complete all 15 buildings and grant rewards', () => {
  const state = bunkerGame(15);
  Bunkers.startBunker(state, 'alpha', T0);
  state.bunkers.alpha.balance = 1e12;
  for (const building of BUNKERS.alpha.buildings) {
    for (let level = 0; level < building.maxLevel; level += 1) {
      const result = Bunkers.buyBunkerBuilding(state, 'alpha', building.id, T0);
      assert(result.ok, `${building.id} level ${level + 1}`);
    }
  }
  const info = Bunkers.bunkerInfo(state, 'alpha', T0);
  assert(info.status === 'completed', 'completed after all max levels');
  assert(info.progress.done === 15 && info.progress.allComplete, '15/15 complete');
  assert(state.bunkers.alpha.reward.entitlement, 'recurring entitlement unlocked');
  assert(balanceOf(state, 'gems') >= 1_250, 'completion Gems granted');
  assert(state.bunkers.alpha.bannerSeen === false, 'success banner pending');
});

check('bunkers: Omega is a second fully playable 15-building challenge', () => {
  const state = bunkerGame(25);
  assert(BUNKERS.omega.buildings.length === 15, 'omega has exactly 15 fixed buildings');
  assert(Bunkers.startBunker(state, 'omega', T0).ok, 'omega challenge starts');
  state.bunkers.omega.balance = 1e12;
  for (const building of BUNKERS.omega.buildings) {
    for (let level = 0; level < building.maxLevel; level += 1) {
      const result = Bunkers.buyBunkerBuilding(state, 'omega', building.id, T0);
      assert(result.ok, `${building.id} level ${level + 1}`);
    }
  }
  const info = Bunkers.bunkerInfo(state, 'omega', T0);
  assert(info.status === 'completed', 'omega completes at 15/15');
  assert(info.progress.done === 15, 'omega counts all 15 buildings');
  assert(state.bunkers.omega.reward.gems === 400, 'omega grants its 400 Gem reward');
});

check('bunkers: recurring Gem claim has a single 24-hour cooldown', () => {
  const state = bunkerGame(15);
  Bunkers.startBunker(state, 'alpha', T0);
  state.bunkers.alpha.balance = 1e12;
  for (const building of BUNKERS.alpha.buildings) {
    for (let level = 0; level < building.maxLevel; level += 1) Bunkers.buyBunkerBuilding(state, 'alpha', building.id, T0);
  }
  const before = balanceOf(state, 'gems');
  assert(!Bunkers.claimBunkerGems(state, 'alpha', T0).ok, 'cannot claim twice immediately');
  const claimed = Bunkers.claimBunkerGems(state, 'alpha', T0 + 24 * 60 * 60 * 1000);
  assert(claimed.ok && claimed.gems === BUNKERS.alpha.rewardGems, 'day-later claim');
  assert(balanceOf(state, 'gems') === before + BUNKERS.alpha.rewardGems, 'one Gem payout');
  assert(!Bunkers.claimBunkerGems(state, 'alpha', T0 + 24 * 60 * 60 * 1000).ok, 'duplicate claim refused');
});

check('bunkers: failure at the deadline resets the challenge and starts a 24h cooldown', () => {
  const state = bunkerGame(15);
  Bunkers.startBunker(state, 'alpha', T0);
  Bunkers.buyBunkerBuilding(state, 'alpha', 'alpha-b1', T0);
  Bunkers.buyBunkerUpgrade(state, 'alpha', 'alpha-cash-flow', T0);
  const shopLevel = state.bunkers.alpha.shop['alpha-cash-flow'];
  const end = T0 + BUNKER_CHALLENGE_MS + 1;
  const report = Bunkers.processBunkers(state, end);
  assert(report.events.some((event) => event.type === 'bunker-failed'), 'failure event');
  assert(state.bunkers.alpha.status === 'failed', 'failed status');
  assert(state.bunkers.alpha.cooldownEndsAt - end === BUNKER_COOLDOWN_MS, '24h cooldown');
  assert(state.bunkers.alpha.buildings.every((building) => !building.owned), 'buildings reset');
  assert(state.bunkers.alpha.shop['alpha-cash-flow'] === shopLevel, 'shop upgrade preserved');
  assert(state.bunkers.omega.status !== 'failed', 'other bunker unaffected');
  assert(!Bunkers.startBunker(state, 'alpha', end).ok, 'retry blocked during cooldown');
  assert(Bunkers.startBunker(state, 'alpha', end + BUNKER_COOLDOWN_MS + 1).ok, 'retry after cooldown');
});

check('bunkers: hidden shop upgrades are permanent and increase currency generation', () => {
  const state = bunkerGame(15);
  Bunkers.startBunker(state, 'alpha', T0);
  state.bunkers.alpha.balance = 100_000;
  const before = Bunkers.bunkerCurrencyMultiplier(state, 'cash');
  const result = Bunkers.buyBunkerUpgrade(state, 'alpha', 'alpha-cash-flow', T0);
  assert(result.ok, 'shop purchase');
  assert(Bunkers.bunkerCurrencyMultiplier(state, 'cash') > before, 'cash boost applied');
  const saved = state.bunkers.alpha.shop['alpha-cash-flow'];
  fundRun(state);
  assert(World.prestigeReset(state, T0).ok, 'prestige after shop purchase');
  assert(state.bunkers.alpha.shop['alpha-cash-flow'] === saved, 'shop survives prestige');
});

check('bunkers: challenge timer persists city changes and save/load', () => {
  const state = bunkerGame(15);
  Bunkers.startBunker(state, 'alpha', T0);
  const end = state.bunkers.alpha.challengeEndsAt;
  setPrestige(state, 15);
  state.world.cities.copperfield.unlocked = true;
  World.switchCity(state, 'copperfield', T0 + 1000);
  assert(state.bunkers.alpha.challengeEndsAt === end, 'timer survives city switch');
  saveState(state, T0 + 2000);
  const loaded = loadState();
  assert(loaded && loaded.state.bunkers.alpha.challengeEndsAt === end, 'timer survives save/load');
  assert(loaded.state.world.activeCityId === 'copperfield', 'active city survives save/load');
  assert(loaded.state.world.cities['founders-row'].snapshot, 'other city snapshot survives');
});

check('world: prestige and bunker UI expose the required controls', () => {
  const state = bunkerGame(25);
  Bunkers.startBunker(state, 'alpha', T0);
  const worldHtml = UIWorld.worldScreen(state, T0);
  assert(worldHtml.includes('Empire Cities') && worldHtml.includes('Emberfall') && worldHtml.includes('Crisis Bunkers'), 'world map content');
  assert(!worldHtml.includes('<h3>World Map</h3>') && worldHtml.includes('Global incident desk · <span class="world-desk-badge">0</span>'), 'one World Map header and a global desk');
  assert(worldHtml.includes('data-action="openPrestige"'), 'prestige control');
  const bunkerHtml = UIWorld.bunkerScreen(state, 'alpha', T0);
  assert(bunkerHtml.includes('15-Building') && bunkerHtml.includes('Stabilization Credits'), 'bunker challenge UI');
  assert(bunkerHtml.includes('data-action="buyBunkerBuilding"') && bunkerHtml.includes('data-action="buyBunkerUpgrade"'), 'bunker shop controls');
  assert(worldHtml.includes('prestige-district-chips'), 'district chips on the prestige panel');
  const prestigeModal = UIWorld.modalPrestige(state);
  assert(prestigeModal.includes('Confirm Prestige Reset') && prestigeModal.includes('This cannot be undone'), 'prestige confirmation');
  assert(prestigeModal.includes('District run targets') && prestigeModal.includes('prestige-district'), 'per-district progress checklist');
  assert(prestigeModal.includes('Current Run Earned') && prestigeModal.includes('Required'), 'earned / required target labels');
  assert(prestigeModal.includes('Cities, Districts and Currencies reset'), 'reset summary');
  assert(prestigeModal.includes('Workers (with their levels and upgrades), Gems and the Prestige Multiplier carry over'), 'carry-over summary');
  const resetMultiplier = prestigeInfo(state).nextMultiplier.toFixed(2);
  assert(prestigeModal.includes(`Reset empire progress for permanent ×${resetMultiplier} income multiplier?`), 'prestige question');
  assert(prestigeModal.includes('data-action="confirmPrestige"') && prestigeModal.includes('>Cancel</button>'), 'confirm and cancel buttons');
});

/* ------------------------------------------------ incident support */

check('events: repair bills scale with the city number', () => {
  const original = Math.random;
  Math.random = () => 0.5;
  let early;
  let late;
  try {
    const earlyState = incidentGame();
    Crisis.scheduleWeather(earlyState, T0);
    Crisis.processIdleEvents(earlyState, T0);
    early = earlyState.businesses['area1-b1'].damage;

    const lateState = incidentGame();
    lateState.world.activeCityId = 'silvercrest';
    Crisis.scheduleWeather(lateState, T0);
    Crisis.processIdleEvents(lateState, T0);
    late = lateState.businesses['area1-b1'].damage;
  } finally {
    Math.random = original;
  }
  assert(early.repairCost > 0 && late.repairCost > early.repairCost, `late ${late.repairCost} vs early ${early.repairCost}`);
  assert(late.penalty > 0 && late.penalty <= 1, 'penalty stays a ratio');
});

check('events: busiest Kaiju target the top earners', () => {
  const state = incidentGame();
  const ids = ['area1-b1', 'area1-b2', 'area1-b3'];
  for (const id of ids) {
    Biz.openBusiness(state, id, T0);
    for (let index = 0; index < 5; index += 1) Biz.buyStation(state, id, index, T0);
  }
  const income = Object.fromEntries(ids.map((id) => [id, Biz.grossIncomeOf(state, state.businesses[id], T0)]));
  const ranked = [...ids].sort((a, b) => income[b] - income[a]);
  const original = Math.random;
  Math.random = () => 0.1;
  try {
    Crisis.scheduleKaiju(state, T0);
    Crisis.processIdleEvents(state, T0);
  } finally {
    Math.random = original;
  }
  assert(state.crisis.idle.kaiju?.monsterId === 'titanoth', 'Titanoth led the attack');
  const damaged = Object.values(state.businesses).filter((business) => business.damage?.status === 'damaged');
  assert(damaged.length === 2, `two businesses hit, got ${damaged.length}`);
  const topTwo = new Set(ranked.slice(0, 2));
  assert(damaged.every((business) => topTwo.has(business.id)), 'only the busiest are hit');
  const attack = state.crisis.history.find((event) => event.type === 'kaiju-attack');
  assert(attack?.incidentId === state.crisis.idle.kaiju?.id, 'attack rows carry their incident id');
  assert(!state.businesses[ranked[ranked.length - 1]].damage || state.businesses[ranked[ranked.length - 1]].damage.status === 'none', 'the weakest is spared');
});

check('sirens: subscription is gated, warns and shields a district', () => {
  const state = incidentGame();
  assert(!Support.buySirens(state, T0).ok, 'locked before prestige');
  state.world.prestigeLevel = SIRENS.prestigeRequirement;
  addMoney(state, 'gems', SIRENS.gems);
  const gems = balanceOf(state, 'gems');
  const bought = Support.buySirens(state, T0);
  assert(bought.ok, bought.reason);
  assert(balanceOf(state, 'gems') === gems - SIRENS.gems, 'charged once in Gems');
  assert(Support.sirensQuote(state, T0).active, 'subscription active');

  state.crisis.idle.nextWeatherAt = T0 + 0.5 * DAY;
  const warning = Support.incomingIncident(state, T0);
  assert(warning?.kind === 'weather', 'weather warning inside the lead window');

  const quote = Support.reinforcementQuote(state, 'area1', T0);
  assert(quote.canBuy, 'reinforcement affordable');
  const cash = balanceOf(state, 'cash');
  const shield = Support.buyReinforcement(state, 'area1', T0);
  assert(shield.ok, shield.reason);
  assert(balanceOf(state, 'cash') === cash - quote.cost, 'paid in the district currency');
  assert(state.crisis.idle.shields.area1 === 1, 'shield stored');

  Crisis.scheduleWeather(state, T0 + 0.5 * DAY);
  const events = Crisis.processIdleEvents(state, T0 + 0.5 * DAY);
  const business = state.businesses['area1-b1'];
  assert(business.damage.status === 'none', 'the reinforcement absorbed the hit');
  assert(events.some((event) => event.type === 'incident-sheltered'), 'shelter recorded');
  assert(!state.crisis.idle.shields.area1, 'shield consumed');
});

check('insurance: a city policy lowers repair bills and expires', () => {
  const state = incidentGame();
  addMoney(state, 'cash', 100_000);
  Crisis.scheduleWeather(state, T0);
  Crisis.processIdleEvents(state, T0);
  const business = state.businesses['area1-b1'];
  const raw = business.damage.repairCost;

  const cityId = state.world.activeCityId;
  assert(
    Support.insurancePremium(state, cityId, 'area2', 'short') === Support.insurancePremium(state, cityId, 'area1', 'short') * 9,
    'premium scales with the district cost scale',
  );
  const quote = Support.insuranceQuote(state, cityId, 'area1', T0);
  const option = quote.options.find((entry) => entry.tier.id === 'short');
  assert(option.affordable, 'policy affordable');
  const cash = balanceOf(state, 'cash');
  const bought = Support.buyInsurance(state, cityId, 'area1', 'short', T0);
  assert(bought.ok, bought.reason);
  assert(balanceOf(state, 'cash') === cash - option.premium, 'premium paid once');
  assert(Support.insuranceCoverage(state, cityId, 'area2', T0) === 0, 'a policy only covers its own district');
  const other = Support.insuranceQuote(state, cityId, 'area2', T0);
  assert(!other.active && other.otherDistrict?.id === 'area1', 'the covered district is named elsewhere');

  const damageQuote = Crisis.damageQuote(state, 'area1-b1', T0);
  assert(damageQuote.coverage === INSURANCE.tiers[0].coverage, 'coverage applied');
  assert(damageQuote.payable < raw, 'bill reduced');
  const before = balanceOf(state, 'cash');
  const repaired = Crisis.repairDamage(state, 'area1-b1', T0);
  assert(repaired.ok, repaired.reason);
  assert(balanceOf(state, 'cash') === before - damageQuote.payable, 'only the covered price is charged');
  assert(Support.insuranceCoverage(state, cityId, 'area1', T0 + 10 * DAY) === 0, 'policy expires');
});

check('events: one OS alert per incident, never per ledger row', () => {
  const stormA = { type: 'weather-damage', incidentId: 'weather-9', id: 'evt-1', message: 'Storm damaged A.', notify: true };
  const stormB = { type: 'weather-damage', incidentId: 'weather-9', id: 'evt-2', message: 'Storm damaged B.', notify: true };
  const repair = { type: 'weather-repaired', incidentId: 'weather-9', id: 'evt-3', message: 'Director repaired A.', notify: true };
  const alerts = incidentAlerts([stormA, stormB, repair]);
  assert(alerts.length === 1, `one alert per storm, got ${alerts.length}`);
  assert(alerts[0].events === 2, 'both damaged businesses in one alert');
  assert(alerts[0].message.includes('2 businesses affected'), alerts[0].message);
  assert(alerts[0].id === 'weather-9', 'the alert keeps the incident tag');
  assert(incidentAlerts([repair]).length === 0, 'director repairs are not alerts');
  assert(incidentAlerts([
    { ...stormA, incidentId: null, id: 'evt-6' },
    { ...stormA, incidentId: null, id: 'evt-7' },
  ]).length === 2, 'old rows without an incident id stay separate');
  const kaiju = { type: 'kaiju-attack', incidentId: 'kaiju-3', id: 'evt-5', message: 'Kaiju hit B.', notify: true };
  assert(incidentAlerts([stormA, kaiju]).length === 2, 'two incidents alert separately');
});

check('events: the City Director repairs affordable damage', () => {
  assert(managerProfile(2).autoRepairs === true, 'directors repair');
  assert(managerProfile(1).autoRepairs === false, 'caretakers do not');
  assert(Managers.managerSummary, 'manager core still loaded');
  const state = incidentGame();
  addMoney(state, 'cash', 100_000);
  Crisis.scheduleWeather(state, T0);
  Crisis.processIdleEvents(state, T0);
  const business = state.businesses['area1-b1'];
  const quote = Crisis.damageQuote(state, 'area1-b1', T0);
  const cash = balanceOf(state, 'cash');
  const events = Crisis.autoRepairDamage(state, T0, { limit: 1, markup: 0.15 });
  assert(events.length === 1 && events[0].type === 'weather-repaired', 'director repair recorded');
  assert(business.damage.status === 'none', 'business repaired');
  assert(balanceOf(state, 'cash') === cash - Math.ceil(quote.payable * 1.15), 'markup paid');
});

check('world: inactive city damage can be repaired from the map', () => {
  const state = incidentGame();
  addMoney(state, 'cash', 50_000);
  Crisis.scheduleWeather(state, T0);
  Crisis.processIdleEvents(state, T0);
  assert(state.businesses['area1-b1'].damage.status === 'damaged', 'damaged before leaving');

  setPrestige(state, 2);
  const switched = World.switchCity(state, 'copperfield', T0);
  assert(switched.ok, switched.reason);
  const report = World.cityDamageReport(state, 'founders-row', T0);
  assert(report && report.rows.length === 1, 'the map lists the damage');
  assert(report.rows[0].currency === 'cash', 'billed in its original currency');

  const activeCash = balanceOf(state, 'cash');
  const result = World.repairCityDamage(state, 'founders-row', 'area1-b1', T0);
  assert(result.ok, result.reason);
  assert(result.quote.currency === 'cash', 'quote keeps the stored currency');
  const record = state.world.cities['founders-row'];
  assert(record.snapshot.businesses['area1-b1'].damage.status === 'none', 'inactive snapshot repaired');
  assert(balanceOf(state, 'cash') === activeCash, 'active city wallet untouched');
  assert(World.cityDamageReport(state, 'founders-row', T0).rows.length === 0, 'report cleared');
});

check('save: Sirens, insurance and reinforcements survive save/load', () => {
  const state = incidentGame();
  state.world.prestigeLevel = SIRENS.prestigeRequirement;
  addMoney(state, 'gems', SIRENS.gems);
  assert(Support.buySirens(state, T0).ok, 'sirens bought');
  addMoney(state, 'cash', 100_000);
  assert(Support.buyInsurance(state, state.world.activeCityId, 'area1', 'short', T0).ok, 'insurance bought');
  state.crisis.idle.nextWeatherAt = T0 + 0.5 * DAY;
  assert(Support.buyReinforcement(state, 'area1', T0).ok, 'reinforcement bought');

  saveState(state, T0);
  const loaded = loadState().state;
  assert(Support.sirensQuote(loaded, T0).active, 'Sirens persist');
  assert(Support.insuranceQuote(loaded, loaded.world.activeCityId, 'area1', T0).active, 'insurance persists');
  assert(loaded.world.cities[loaded.world.activeCityId].insurance.districtId === 'area1', 'insured district persists');
  assert(loaded.crisis.idle.shields.area1 === 1, 'reinforcement persists');
});

check('ui: incident desk and storefront expose warnings, cover and repairs', () => {
  const state = incidentGame();
  addMoney(state, 'cash', 50_000);
  Crisis.scheduleWeather(state, T0);
  Crisis.processIdleEvents(state, T0);
  const desk = UIWorld.modalIncidentDesk(state, state.world.activeCityId, T0 + 60_000);
  assert(desk.includes('incident desk'), 'desk title');
  assert(desk.includes('data-action="repairCityDamage"'), 'repair action');
  assert(desk.includes('Incident insurance') && desk.includes('Sirens'), 'support sections');
  assert(desk.includes('% output'), 'damage penalty shown');
  assert(desk.includes('data-district="area1"') && desk.includes('Downtown'), 'policies are sold per district');
  assert(['summary', 'damage', 'sirens', 'reinforce', 'insurance'].every((name) => desk.includes(`data-desk-block="${name}"`)), 'the open desk exposes its live blocks');
  assert(desk.includes('data-desk-row="area1-b1"') && desk.includes('data-desk-id="area1-b1"'), 'damage rows are keyed');
  assert(desk.includes('data-desk-row="area1"') && desk.includes('data-desk-text="insurance-state"'), 'insurance rows are keyed');
  assert(UI.settingsScreen(state).includes('OS alerts') && UI.settingsScreen(state).includes('data-action="requestNotifications"'), 'OS alert opt-in is in Settings');
  const settingsHtml = UI.settingsScreen(state);
  assert(settingsHtml.includes('id="code-input"') && settingsHtml.includes('data-action="redeemCode"'), 'Codes field is in Settings');
  assert(!/admin1/i.test(settingsHtml), 'codes are never rendered');

  state.world.prestigeLevel = SIRENS.prestigeRequirement;
  addMoney(state, 'gems', SIRENS.gems);
  assert(Support.buySirens(state, T0 + 60_000).ok, 'sirens active');
  // The Live UI prices against the wall clock; keep the policy in its future.
  state.world.sirens.expiresAt = Date.now() + 5 * DAY;
  addMoney(state, 'gems', SIRENS.gems);
  const renewStore = UI.storeScreen(state, 'services');
  assert(renewStore.includes('ACTIVE') && renewStore.includes('Extend subscription'), 'store re-renders an active subscription');
  state.crisis.idle.nextWeatherAt = T0 + 60_000 + 0.5 * DAY;
  const map = UIWorld.worldScreen(state, T0 + 60_000, {});
  assert(map.includes('Storm front') && map.includes('data-action="openIncidentDesk"'), 'map shows the warning');
  const armed = UIWorld.modalIncidentDesk(state, state.world.activeCityId, T0 + 60_000);
  assert(armed.includes('data-action="buyReinforcement"'), 'reinforcement controls appear with a warning');
  assert(armed.includes('data-desk-text="sirens-warning"') && armed.includes('data-desk-text="sirens-action"'), 'countdown and action are slot-addressable');
  assert(armed.includes('data-desk-text="reinforce-state"') && armed.includes('data-desk-text="reinforce-action"'), 'reinforcement rows are keyed');

  const fresh = createInitialState(T0);
  const locked = UI.storeScreen(fresh, 'services');
  assert(locked.includes('Sirens') && locked.includes(`Prestige ${SIRENS.prestigeRequirement}`), 'sirens gated in the store');
  fresh.world.prestigeLevel = SIRENS.prestigeRequirement;
  addMoney(fresh, 'gems', SIRENS.gems);
  const unlocked = UI.storeScreen(fresh, 'services');
  assert(unlocked.includes('data-action="buySirens"'), 'sirens purchasable');
  assert(unlocked.includes('Incident insurance'), 'insurance pointer shown');
});

/* --------------------------------------------------- lifetime VIP perks */

check('lifetime vip: the offline bank extends to 24h and the monument boosts it', () => {
  const standard = freshGame();
  Biz.openBusiness(standard, 'area1-b1', T0);
  Biz.buyStation(standard, 'area1-b1', 0, T0);
  const standardReport = applyOfflineIncome(standard, 2 * 60 * 60 * 1000, T0 + 2 * 60 * 60 * 1000);
  assert(standardReport.capMs === GAME.offlineCapMs, `standard cap ${standardReport.capMs}`);
  assert(!standardReport.lifetimeBank, 'standard is not a lifetime bank');

  const founder = freshGame();
  Biz.openBusiness(founder, 'area1-b1', T0);
  Biz.buyStation(founder, 'area1-b1', 0, T0);
  assert(Vip.grantVipLifetime(founder, { now: T0 }).ok, 'lifetime grant');
  assert(Vip.hasLifetimeVip(founder), 'lifetime entitlement');
  const founderReport = applyOfflineIncome(founder, 2 * 60 * 60 * 1000, T0 + 2 * 60 * 60 * 1000);
  assert(founderReport.lifetimeBank, 'lifetime bank flag');
  assert(founderReport.capMs === GAME.lifetimeOfflineCapMs, `lifetime cap ${founderReport.capMs}`);
  assert(founderReport.total > standardReport.total, 'the longer window pays more');
  assert(UI.modalOffline(founderReport).includes('24h Lifetime Bank Active'), 'welcome-back badge');
});

check("lifetime vip: the founder's monument adds its multiplier to city income", () => {
  const state = freshGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  Biz.buyStation(state, 'area1-b1', 0, T0);
  const business = state.businesses['area1-b1'];
  const before = Biz.grossIncomeOf(state, business, T0);
  assert(Vip.grantVipLifetime(state, { now: T0 }).ok, 'lifetime grant');
  const after = Biz.grossIncomeOf(state, business, T0);
  assert(Math.abs(after - before * GAME.founderMonumentMultiplier) < 1e-9, `expected ×${GAME.founderMonumentMultiplier}, got ${after} from ${before}`);
  assert(GAME.founderMonumentMultiplier > 1, 'monument multiplier configured');
});

check('lifetime vip: max-all buys upgrades until the wallet runs dry', () => {
  const state = freshGame();
  Biz.openBusiness(state, 'area1-b1', T0);
  Biz.buyStation(state, 'area1-b1', 0, T0);
  const before = balanceOf(state, 'cash');
  const result = Biz.maxAllUpgrades(state, T0);
  assert(result.purchases > 0, 'bought at least one upgrade');
  assert(balanceOf(state, 'cash') < before, 'the wallet paid');
  assert(balanceOf(state, 'cash') >= 0, 'the wallet never goes negative');
  assert(Biz.maxAllUpgrades(state, T0).purchases === 0, 'a second press stops when nothing is affordable');
});

check('lifetime vip: environment, theme and custom names stay gated and persist', () => {
  const state = freshGame();
  assert(Perks.setEnvironment(state, 'snow').reason === 'lifetime-required', 'environment gated');
  assert(Perks.setCityTheme(state, 'founder').reason === 'lifetime-required', 'theme gated');
  assert(Perks.setBuildingLabel(state, 'area1-b1', { name: 'Nope' }).reason === 'lifetime-required', 'name gated');
  assert(Vip.toggleVipTesting(state).ok, 'the dev test toggle still works as the fallback');

  assert(Perks.setEnvironment(state, 'snow').ok, 'environment unlock');
  assert(Perks.setCityTheme(state, 'founder').ok, 'theme unlock');
  const named = Perks.setBuildingLabel(state, 'area1-b1', {
    name: '  The \u0007Big   One  ',
    plaque: 'x'.repeat(90),
  });
  assert(named.ok, 'label saved');
  assert(state.businesses['area1-b1'].customName === 'The Big One', 'name sanitized');
  assert(state.businesses['area1-b1'].plaque.length === Perks.PLAQUE_MAX, 'plaque clamped');

  const saved = normalizeState(JSON.parse(JSON.stringify(state)));
  assert(saved.perks.environment === 'snow' && saved.perks.theme === 'founder', 'perks persisted');
  assert(saved.businesses['area1-b1'].customName === 'The Big One', 'name persisted');
  const repaired = normalizeState({ perks: { environment: 'hack', theme: 'hack' } });
  assert(repaired.perks.environment === 'auto' && repaired.perks.theme === 'standard', 'invalid perks repaired');
  const panel = UI.storeVipScreen(saved);
  assert(panel.includes("Mayor's Environment Control") && panel.includes("Founder's Monolith"), 'perk controls render');
  assert(UI.modalBuildingLabel(saved, 'area1-b1').includes('The Big One'), 'rename modal prefilled');
});

check('lifetime vip: the Founder test toggle unlocks every perk and the store advertises the bank', () => {
  const state = freshGame();
  const locked = UI.storeVipScreen(state);
  assert(locked.includes(`${Math.round(GAME.lifetimeOfflineCapMs / 3_600_000)}h offline bank`), 'locked store advertises the founder bank');
  assert(/data-action="setEnvironment"[^>]*disabled/.test(locked), 'environment locked before the test toggle');
  assert(Vip.toggleVipTesting(state).ok, 'Founder test activates');
  assert(Vip.hasLifetimeVip(state), 'the test toggle grants lifetime access');
  const active = UI.storeVipScreen(state);
  assert(active.includes('FOUNDER TEST MODE'), 'test badge shown');
  assert(!/data-action="setEnvironment"[^>]*disabled/.test(active), 'environment unlocked in test mode');
  assert(!/data-action="setCityTheme"[^>]*disabled/.test(active), 'theme unlocked in test mode');
  assert(Perks.setEnvironment(state, 'golden').ok, 'environment can be set in test mode');
  assert(Perks.setCityTheme(state, 'founder').ok, 'theme can be set in test mode');
  assert(Perks.setBuildingLabel(state, 'area1-b1', { name: 'Test Tower' }).ok, 'names can be set in test mode');
  const settings = UI.settingsScreen(state);
  assert(settings.includes(`${Math.round(GAME.lifetimeOfflineCapMs / 3_600_000)} hours`), 'settings advertises the lifetime bank');
});

check('lifetime vip: game_config parses numbers, numeric strings and JSON text', () => {
  assert(normalizeEconomyConfig({ lifetime_offline_cap_hours: 99 }).lifetimeOfflineCapHours === 99, 'raw number');
  assert(normalizeEconomyConfig({ lifetime_offline_cap_hours: '99' }).lifetimeOfflineCapHours === 99, 'numeric string');
  assert(normalizeEconomyConfig({ lifetimeOfflineCapHours: '48' }).lifetimeOfflineCapHours === 48, 'camelCase string');
  assert(normalizeEconomyConfig('{"lifetime_offline_cap_hours":"99"}').lifetimeOfflineCapHours === 99, 'JSON text');
  assert(normalizeEconomyConfig({ lifetime_offline_cap_hours: '99h' }).lifetimeOfflineCapHours === 99, 'units string');
  assert(normalizeEconomyConfig({ lifetime_offline_cap_hours: '' }).lifetimeOfflineCapHours === undefined, 'blank is absent');
  assert(normalizeEconomyConfig({ lifetime_offline_cap_hours: 'soon' }).lifetimeOfflineCapHours === undefined, 'garbage is absent');
  applyEconomyConfig({ lifetime_offline_cap_hours: '' });
  assert(GAME.lifetimeOfflineCapMs === 24 * 3_600_000, 'blank row keeps the default bank');
});

check('lifetime vip: the live key/value game_config rows merge and apply', () => {
  const economy = economyFromRows([
    { key: 'economy', value: { offlineCapHours: 8, incomeMultiplier: 1.0 } },
    { key: 'founder_monument_multiplier', value: 1.5 },
    { key: 'founder_monument_offline_bonus', value: 0.25 },
    { key: 'lifetime_offline_cap_hours', value: 36 },
  ]);
  assert(economy.offlineCapHours === 8, `standard ${economy.offlineCapHours}`);
  assert(economy.lifetimeOfflineCapHours === 36, `lifetime ${economy.lifetimeOfflineCapHours}`);
  assert(economy.founderMonumentMultiplier === 1.5, 'monument multiplier');
  assert(economy.founderMonumentOfflineBonus === 0.25, 'monument offline bonus');
  applyEconomyConfig(economy);
  assert(GAME.offlineCapMs === 8 * 3_600_000, `applied standard ${GAME.offlineCapMs}`);
  assert(GAME.lifetimeOfflineCapMs === 36 * 3_600_000, `applied lifetime ${GAME.lifetimeOfflineCapMs}`);
  const store = UI.storeVipScreen(freshGame());
  assert(store.includes('36h offline bank'), 'store advertises 36h');
  assert(store.includes('standard cap is 8h'), 'store shows the live standard cap');
  const settings = UI.settingsScreen(freshGame());
  assert(settings.includes('Lifetime Founders bank 36 hours instead'), 'settings shows 36h');
  assert(settings.includes('capped at 8h at'), 'settings shows the live standard cap');
  applyEconomyConfig({ offlineCapHours: 15, lifetimeOfflineCapHours: 24, founderMonumentMultiplier: 1.5, founderMonumentOfflineBonus: 0.25 });
});

check('secrets: the new game_config keys default, parse and clamp', () => {
  assert(GAME.mysteryVanIntervalSec === 180, `van interval ${GAME.mysteryVanIntervalSec}`);
  assert(GAME.mysteryVanCashMult === 15, `van seconds ${GAME.mysteryVanCashMult}`);
  assert(GAME.easterEggGemReward === 5, `gem reward ${GAME.easterEggGemReward}`);
  const parsed = normalizeEconomyConfig({
    mystery_van_interval_sec: '300',
    mystery_van_cash_mult: '20',
    easter_egg_gem_reward: '9',
  });
  assert(parsed.mysteryVanIntervalSec === 300, `parsed interval ${parsed.mysteryVanIntervalSec}`);
  assert(parsed.mysteryVanCashMult === 20, `parsed seconds ${parsed.mysteryVanCashMult}`);
  assert(parsed.easterEggGemReward === 9, `parsed gems ${parsed.easterEggGemReward}`);
  assert(normalizeEconomyConfig({ mystery_van_interval_sec: 1 }).mysteryVanIntervalSec === 10, 'interval clamped');
  assert(normalizeEconomyConfig({ mystery_van_cash_mult: -5 }).mysteryVanCashMult === undefined, 'negative seconds absent');
  assert(normalizeEconomyConfig({ easter_egg_gem_reward: '' }).easterEggGemReward === undefined, 'blank absent');
  const rows = economyFromRows([
    { key: 'mystery_van_interval_sec', value: 45 },
    { key: 'mystery_van_cash_mult', value: 30 },
    { key: 'easter_egg_gem_reward', value: 7 },
  ]);
  assert(rows.mysteryVanIntervalSec === 45, 'row interval');
  assert(rows.mysteryVanCashMult === 30, 'row seconds');
  assert(rows.easterEggGemReward === 7, 'row gems');
  applyEconomyConfig({ mystery_van_interval_sec: 180, mystery_van_cash_mult: 15, easter_egg_gem_reward: 5 });
});

check('lifetime vip: the offline bank and monument follow the live game_config row', () => {
  applyEconomyConfig({ lifetime_offline_cap_hours: 36, founder_monument_multiplier: 2 });
  assert(GAME.lifetimeOfflineCapMs === 36 * 3_600_000, `live cap ${GAME.lifetimeOfflineCapMs}`);
  assert(GAME.founderMonumentMultiplier === 2, `live multiplier ${GAME.founderMonumentMultiplier}`);
  assert(UI.storeVipScreen(freshGame()).includes('36h offline bank'), 'store shows the live cap');
  applyEconomyConfig({ lifetime_offline_cap_hours: 24, founder_monument_multiplier: 1.5 });
  assert(GAME.lifetimeOfflineCapMs === 24 * 3_600_000, 'cap restored');
  assert(GAME.founderMonumentMultiplier === 1.5, 'multiplier restored');
});

check('ads: the 2× income boost doubles income, caps at 2× and extends on a second claim', () => {
  const state = vipGame();
  state.boosts = {};
  state.rewardedBoost = null;
  const business = state.businesses['area1-b1'];
  const before = Biz.grossIncomeOf(state, business, T0);
  const granted = Reward.grantIncomeBoost(state, T0);
  assert(granted.ok && granted.multiplier === 2, '2× granted');
  assert(Math.abs(Biz.grossIncomeOf(state, business, T0) - before * 2) < 1e-9, 'income doubled');
  assert(Math.round(Reward.activeRewardedBoost(state, T0).remainingMs / 60_000) === 30, '30 minutes');
  const extended = Reward.grantIncomeBoost(state, T0);
  assert(extended.extended === true, 'second claim extends');
  assert(Math.abs(Biz.grossIncomeOf(state, business, T0) - before * 2) < 1e-9, 'still 2×, never 4×');
  assert(Math.round(Reward.activeRewardedBoost(state, T0).remainingMs / 60_000) === 60, 'extended to 60 minutes');
  assert(Reward.rewardedIncomeMultiplier(state, T0 + 61 * 60_000) === 1, 'boost expires');
  state.rewardedBoost = null;
});

check('interior: a station tap triggers a 3-second local 2x overdrive only on that station', () => {
  const state = freshGame();
  addMoney(state, 'cash', 2_000_000);
  Biz.openBusiness(state, 'area1-b1', T0);
  for (let index = 0; index < 6; index += 1) Biz.buyStation(state, 'area1-b1', index, T0);
  const before = Biz.stationRows(state, 'area1-b1', T0);
  const result = Biz.activateTapOverdrive(state, 'area1-b1', 1, T0);
  assert(result.ok && result.multiplier === 2, 'overdrive activated');
  const during = Biz.stationRows(state, 'area1-b1', T0 + 1000);
  assert(Math.abs(during[1].income - before[1].income * 2) < 1e-9, 'selected station doubles');
  assert(Math.abs(during[0].income - before[0].income) < 1e-9, 'other stations unchanged');
  assert(Biz.tapOverdriveOf(state.businesses['area1-b1'], T0 + 3001) === null, 'overdrive expires');
  const expired = Biz.stationRows(state, 'area1-b1', T0 + 3001);
  assert(Math.abs(expired[1].income - before[1].income) < 1e-9, 'income returns after the surge');
});

check('interior: drawer names the selected station and exposes 1x/10x/Max upgrades', () => {
  const state = freshGame();
  addMoney(state, 'cash', 2_000_000);
  Biz.openBusiness(state, 'area1-b1', T0);
  for (let index = 0; index < 6; index += 1) Biz.buyStation(state, 'area1-b1', index, T0);
  const html = UI.interiorPanel(state, 'area1-b1', 1);
  assert(html.includes('STATION 02') && html.includes('Roast Deck'), 'themed selected station');
  assert(html.includes('data-action="upgradeStation"') && html.includes('data-count="1"'), '1x upgrade');
  assert(html.includes('data-count="10"') && html.includes('data-count="max"'), '10x and Max upgrades');
  assert(html.includes('ASSIGNED WORKER') && html.includes('data-action="assignMenu"'), 'worker slot action');
  assert(html.includes('Milestone 25'), 'milestone progress');
  const locked = UI.interiorPanel(state, 'area1-b1', 5);
  assert(locked.includes('Dispatch Vault'), 'dispatch vault role');
});

check('promo rewards: gross time-warp cash and the highest district scale dynamically', () => {
  const state = freshGame();
  addMoney(state, 'cash', 20_000_000);
  addMoney(state, 'gold', 20_000_000);
  state.districts.area2.unlocked = true;
  Biz.openBusiness(state, 'area1-b1', T0);
  Biz.openBusiness(state, 'area2-b1', T0);
  for (let index = 0; index < 6; index += 1) {
    Biz.buyStation(state, 'area1-b1', index, T0);
    Biz.buyStation(state, 'area2-b1', index, T0);
  }

  const cashRate = Promo.grossCashIncomePerSec(state, T0);
  const goldRate = Promo.grossDistrictIncomePerSec(state, 'area2', T0);
  assert(cashRate > 0 && goldRate > 0, 'gross rates are positive');
  assert(Promo.highestUnlockedDistrict(state).id === 'area2', 'highest district picked');

  const rewards = {
    gems: 75,
    cash_minutes: 10,
    min_cash: 1,
    highest_district_minutes: 10,
    min_district_amount: 1,
    cash: 100,
    sovereign: 500,
    boost_minutes: 30,
    boost_multiplier: 2,
  };
  const plan = Promo.planPromoRewards(state, rewards, T0);
  const expectedCash = Math.floor(cashRate * 600) + 100;
  const expectedGold = Math.floor(goldRate * 600);
  assert(plan.boostSeconds === 1800 && plan.boostMultiplier === 2, '30 minute 2× boost planned');

  const before = {
    gems: balanceOf(state, 'gems'),
    cash: balanceOf(state, 'cash'),
    gold: balanceOf(state, 'gold'),
    credits: balanceOf(state, 'credits'),
  };
  const applied = Promo.applyPromoRewards(state, rewards, T0);
  assert(balanceOf(state, 'gems') - before.gems === 75, 'Gems granted');
  assert(balanceOf(state, 'cash') - before.cash === expectedCash, 'cash time-warp plus flat cash');
  assert(balanceOf(state, 'gold') - before.gold === expectedGold, 'highest district time-warp');
  assert(balanceOf(state, 'credits') - before.credits === 500, 'sovereign key maps to credits');
  assert(applied.summary.includes('+75 Gems') && applied.summary.includes("+500 Sovereign Credits"), 'exact reward summary');
  assert(applied.summary.includes('+30 min 2× all-district income boost'), 'boost summary');
  assert(Reward.rewardedIncomeMultiplier(state, T0) === 2, '2× boost active');
  assert(Math.round(Reward.activeRewardedBoost(state, T0).remainingMs / 60_000) === 30, '30 minute boost');

  const extended = Promo.applyPromoRewards(state, { boost_minutes: 15 }, T0);
  assert(extended.boosted, 'second promo boost applied');
  assert(Reward.rewardedIncomeMultiplier(state, T0) === 2, 'multiplier does not stack');
  assert(Math.round(Reward.activeRewardedBoost(state, T0).remainingMs / 60_000) === 45, 'duration stacks');
});

check('promo rewards: minutes floors apply when a district has no income yet', () => {
  const state = freshGame();
  state.districts.area2.unlocked = true;
  const plan = Promo.planPromoRewards(state, { highest_district_minutes: 10, min_district_amount: 1234 }, T0);
  const gold = plan.grants.find((grant) => grant.currency === 'gold');
  assert(gold && gold.amount === 1234, 'minimum district amount used at zero income');
  const cashPlan = Promo.planPromoRewards(state, { cash_minutes: 5, min_cash: 4321 }, T0);
  const cash = cashPlan.grants.find((grant) => grant.currency === 'cash');
  assert(cash && cash.amount === 4321, 'minimum cash amount used at zero income');
});

check('ads: five rewarded ads a day, blocked on the sixth, fresh the next day', () => {
  const state = freshGame();
  const dayMs = 24 * 60 * 60 * 1000;
  for (let index = 0; index < 5; index += 1) {
    assert(Reward.canWatchRewardedAd(state, T0), `ad ${index + 1} allowed`);
    const recorded = Reward.recordRewardedAd(state, T0);
    assert(recorded.ok, recorded.reason);
    assert(recorded.remaining === 4 - index, `remaining ${recorded.remaining}`);
  }
  assert(Reward.adsRemaining(state, T0) === 0, 'none left');
  assert(!Reward.canWatchRewardedAd(state, T0), 'limit reached');
  const blocked = Reward.recordRewardedAd(state, T0);
  assert(blocked.ok === false && blocked.reason === 'daily-limit', 'sixth ad blocked');
  assert(Reward.adsRemaining(state, T0 + dayMs) === 5, 'counter resets the next day');
  const stale = Reward.normalizeRewardedAds({ day: '2000-01-01', count: 4 }, T0);
  assert(stale.count === 0 && stale.day === Reward.rewardedAdDay(T0), 'a new day resets a saved count');
});

check('ads: the Cash crate is at least 500 and scales with city income', () => {
  assert(Biz.cashCrateValue(freshGame(), T0) === 500, 'minimum crate');
  assert(Biz.cashCrateValue(vipGame(), T0) > 500, 'scales with income');
});

check('ads: the reward buttons show the daily count, the VIP shortcut and the limit', () => {
  const free = freshGame();
  const shop = UI.storeVipScreen(free);
  assert(shop.includes('Daily Rewards'), 'daily rewards card');
  assert(shop.includes('2× Income Boost · Watch Ad (5/5 left)'), 'boost label');
  assert(shop.includes('Free Cash Crate +$500 · Watch Ad (5/5 left)'), 'cash crate label');
  assert(shop.includes('Free Gems +5 · Watch Ad (5/5 left)'), 'gems label');
  const vip = vipGame();
  assert(UI.storeVipScreen(vip).includes('2× Income Boost · Instant Claim (5/5 left)'), 'vip label');
  const offline = UI.modalOffline({ amounts: { cash: 100 } }, { remaining: 3, limit: 5 });
  assert(offline.includes('2× Earnings · Watch Ad (3/5 left)'), 'offline counter');
  const vipOffline = UI.modalOffline({ amounts: { cash: 100 } }, { vip: true, remaining: 3, limit: 5 });
  assert(vipOffline.includes('2× Earnings · Instant Claim (3/5 left)'), 'vip offline counter');
  const reached = UI.modalOffline({ amounts: { cash: 100 } }, { remaining: 0, limit: 5 });
  assert(reached.includes('Daily Limit Reached (5/5)'), 'offline limit label');
  assert(/data-action="doubleOffline"[^>]*disabled/.test(reached), 'offline limit disables the button');
  const doubled = UI.modalOffline({ amounts: { cash: 100 }, doubled: true });
  assert(doubled.includes('Doubled ✓'), 'doubled label');
  const exhausted = freshGame();
  for (let index = 0; index < 5; index += 1) Reward.recordRewardedAd(exhausted);
  const limited = UI.storeVipScreen(exhausted);
  assert(limited.includes('Daily Limit Reached (5/5)'), 'shop limit label');
  assert(/data-action="rewardBoost"[^>]*disabled/.test(limited), 'shop ad button disabled');
});

await checkAsync('ads: VIP skips the ad and the mock cancels honestly without a DOM', async () => {
  assert(AD_PLACEMENTS.OFFLINE_DOUBLE === 'offline_double', 'offline placement key');
  assert(AD_PLACEMENTS.TEMP_INCOME_BOOST === 'temp_income_boost', 'boost placement key');
  assert(AD_PLACEMENTS.FREE_CASH_CRATE === 'free_cash_crate', 'cash crate placement key');
  assert(AD_PLACEMENTS.FREE_GEMS === 'free_gems', 'gems placement key');
  initAds({ isVip: () => true });
  assert(isRewardedAdReady(AD_PLACEMENTS.OFFLINE_DOUBLE), 'VIP is always ready');
  const skipped = await showRewardedAd(AD_PLACEMENTS.OFFLINE_DOUBLE);
  assert(skipped.rewarded === true && skipped.skippedViaVip === true, JSON.stringify(skipped));
  initAds({ isVip: () => false });
  assert(isRewardedAdReady(AD_PLACEMENTS.TEMP_INCOME_BOOST), 'mock mode is ready');
  assert(!isRewardedAdReady('unknown-placement'), 'unknown placement is never ready');
  const headless = await showRewardedAd(AD_PLACEMENTS.TEMP_INCOME_BOOST);
  assert(headless.rewarded === false && headless.mock === true, JSON.stringify(headless));
  const unknown = await showRewardedAd('unknown-placement');
  assert(unknown.rewarded === false && unknown.reason === 'unknown-placement', 'unknown placement rejected');
});

check('secrets: the golden van pays the live multiplier and spawns on the configured interval', () => {
  const state = vipGame();
  const rate = Biz.incomeForCurrency(state, 'cash', T0);
  assert(rate > 0, 'income must be positive');
  const quote = Secrets.mysteryVanCashValue(state, T0);
  assert(quote.currency === 'cash' && quote.amount === Math.round(rate * 15), `${quote.currency} ${quote.amount}`);
  const before = balanceOf(state, 'cash');
  const claimed = Secrets.claimMysteryVan(state, T0);
  assert(claimed.ok && claimed.amount > 0, 'van paid');
  assert(balanceOf(state, 'cash') === before + claimed.amount, 'wallet credited once');
  assert(Secrets.mysteryVanIntervalMs() === 180_000, `interval ${Secrets.mysteryVanIntervalMs()}`);
  applyEconomyConfig({ mystery_van_interval_sec: 45, mystery_van_cash_mult: 20 });
  assert(Secrets.mysteryVanIntervalMs() === 45_000, 'live interval');
  const live = Secrets.mysteryVanCashValue(state, T0);
  assert(live.amount === Math.round(rate * 20), 'live reward size');
  applyEconomyConfig({ mystery_van_interval_sec: 180, mystery_van_cash_mult: 15 });
});

check('secrets: each area hides one prop, collected once for its Gems', () => {
  const state = freshGame();
  const kinds = new Set();
  for (let area = 1; area <= 25; area += 1) {
    const prop = Secrets.forestPropFor(area);
    assert(prop && prop.kind && prop.label, `prop ${area}`);
    kinds.add(prop.kind);
    assert(!Secrets.forestCollected(state, area), `area ${area} open`);
  }
  assert(kinds.size === 3, 'three prop kinds');
  assert(Secrets.forestPropFor(1).kind === Secrets.forestPropFor(4).kind, 'deterministic by area');
  const before = balanceOf(state, 'gems');
  const first = Secrets.collectForestEgg(state, 3, T0);
  assert(first.ok && first.gems === GAME.easterEggGemReward, `gems ${first.gems}`);
  assert(balanceOf(state, 'gems') === before + first.gems, 'gems credited');
  assert(Secrets.forestCollected(state, 3), 'area marked');
  assert(!Secrets.collectForestEgg(state, 3, T0).ok, 'second pickup refused');
  assert(balanceOf(state, 'gems') === before + first.gems, 'no double credit');
  assert(Secrets.collectForestEgg(state, 4, T0).ok, 'another area still pays');
  assert(balanceOf(state, 'gems') === before + first.gems * 2, 'once per area');
  const saved = normalizeState(JSON.parse(JSON.stringify(state)));
  assert(Secrets.forestCollected(saved, 3) && Secrets.forestCollected(saved, 4), 'pickups persisted');
  assert(!Secrets.forestCollected(saved, 5), 'other areas untouched');
  const repaired = normalizeState({
    secrets: { forest: { 3: { collected: true, collectedAt: 5 }, 99: { collected: true }, 4: { collected: false } } },
  });
  assert(Secrets.forestCollected(repaired, 3), 'valid row kept');
  assert(!Secrets.forestCollected(repaired, 4), 'uncollected row dropped');
  assert(!Secrets.forestCollected(repaired, 99), 'out-of-range row dropped');
});

check('secrets: ten monolith taps inside five seconds fire the fireworks', () => {
  let taps = [];
  for (let index = 0; index < 9; index += 1) {
    const result = Secrets.monolithTap(taps, 10_000 + index * 200);
    taps = result.taps;
    assert(!result.fired, `tap ${index + 1} does not fire`);
  }
  const fired = Secrets.monolithTap(taps, 11_800);
  assert(fired.fired, 'the tenth tap fires');
  const slow = Secrets.monolithTap(
    [10_000, 10_800, 11_600, 12_400, 13_200, 14_000, 14_800, 15_600, 16_400],
    17_000,
  );
  assert(!slow.fired && slow.taps.length < 10, 'older taps fall out of the window');
});

/* ------------------------------------------------ city map generation */

const CITY_MAP_OPTS = { districts: DISTRICTS };

check('city map: config.js re-exports the live city generation tuner for main.js', () => {
  assert(typeof applyCityFromConfig === 'function', 'main.js can apply the live city generation config');
  const before = cityGenerationConfig().prestigeShuffleMode;
  const applied = applyCityFromConfig({ prestigeShuffleMode: 'full' });
  assert(applied.prestigeShuffleMode === 'full', 'the re-export applies the tuning');
  applyCityFromConfig({ prestigeShuffleMode: before, cityOverrides: {} });
});

check('city map: mulberry32 is deterministic per seed and differs across seeds', () => {
  const a = mulberry32(1234);
  const b = mulberry32(1234);
  const c = mulberry32(1235);
  const first = [a(), a(), a()];
  const second = [b(), b(), b()];
  assert(first.every((value, index) => value === second[index]), 'same seed, same stream');
  const other = [c(), c(), c()];
  assert(other.some((value, index) => value !== first[index]), 'different seed, different stream');
  assert(citySeed(3, 2) === citySeed(3, 2) && citySeed(3, 2) !== citySeed(3, 3), 'seed mixes city and prestige');
});

check('city map: 25 distinct biomes, palettes and landmarks, no two neighbours alike', () => {
  assert(CITY_BIOMES.length === 25, 'one biome per city');
  assert(new Set(CITY_BIOMES.map((biome) => biome.id)).size === 25, 'unique theme ids');
  assert(new Set(CITY_BIOMES.map((biome) => biome.landmark.key)).size === 25, 'unique landmarks');
  assert(new Set(CITY_BIOMES.map((biome) => biome.ground[0])).size === 25, 'unique ground tints');
  assert(new Set(CITY_BIOMES.map((biome) => biome.road)).size === 25, 'unique road surfaces');
  assert(new Set(CITY_BIOMES.map((biome) => biome.water)).size === 25, 'unique water tints');
  CITY_BIOMES.forEach((biome, index) => {
    const next = CITY_BIOMES[(index + 1) % 25];
    assert(biome.id !== next.id, `city ${index + 1} differs from its neighbour`);
    assert(biome.landmark.key !== next.landmark.key, `city ${index + 1} landmark differs`);
  });
  assert(cityBiome(2).theme === 'coastal-harbor', 'city 2 is the coastal harbor');
  assert(cityBiome(25).theme === 'golden-elysium', 'city 25 is golden elysium');
});

check('city map: the manifest defines all 25 cities, five archetypes and three zones each', () => {
  const manifest = cityMapManifestSeed();
  assert(manifest.cities.length === 25, '25 city blueprints');
  assert(manifest.cities.every((city, index) => city.id === `city_${index + 1}` && city.number === index + 1), 'city_1 … city_25');
  const archetypes = new Set(manifest.cities.map((city) => city.archetype));
  assert(archetypes.size === 5, 'all five spatial archetypes are used');
  for (const archetype of CITY_MAP_ARCHETYPES) {
    assert(manifest.cities.some((city) => city.archetype === archetype.id), `${archetype.id} appears`);
  }
  const landmarkKeys = new Set(manifest.cities.map((city) => city.landmark.key));
  assert(landmarkKeys.size === 25, 'every city has its own landmark');
  for (const city of manifest.cities) {
    assert(Object.keys(city.districtPlan).length === 7, `${city.id} maps all seven district ids`);
    assert(city.expansionZones.length === 3, `${city.id} has three expansion zones`);
    assert(city.expansionZones.every((zone, index) => zone.id === `zone${index + 1}`), `${city.id} zone ids`);
    assert(city.expansionZones.every((zone) => Number.isFinite(zone.unlockCost) && zone.unlockCost >= 0), `${city.id} costs`);
    assert(city.biome.ground.length === 2 && city.biome.accent.startsWith('#'), `${city.id} palette`);
  }
  const onDisk = JSON.parse(readFileSync(new URL('../data/cities_25.json', import.meta.url), 'utf8'));
  assert(onDisk.cities.length === 25, 'the shipped JSON holds 25 cities');
  assert(onDisk.cities.every((city, index) => (
    city.archetype === manifest.cities[index].archetype
    && city.biome.id === manifest.cities[index].biome.id
    && city.landmark.key === manifest.cities[index].landmark.key
  )), 'the shipped JSON matches the built-in blueprint');
});

check('city map: manifest normalization fills missing cities and rejects unknown archetypes', () => {
  const normalized = normalizeCityMapManifest({ cities: [
    { number: 3, name: 'Custom Ridge', archetype: 'not-a-place' },
  ] });
  assert(normalized.cities.length === 25, 'missing cities take their defaults');
  assert(normalized.cities[2].name === 'Custom Ridge', 'a partial entry keeps its name');
  assert(normalized.cities[2].archetype === defaultCityBlueprint(3).archetype, 'an unknown archetype falls back');
  assert(normalized.cities[4].landmark.key === defaultCityBlueprint(5).landmark.key, 'untouched cities stay default');
  setCityMapManifest(null);
  assert(cityMapEntry(1).archetype === defaultCityBlueprint(1).archetype, 'clearing the manifest restores defaults');
});

check('city map: district footprints use strips, plazas and L-blocks with clean slots', () => {
  const shapes = new Set();
  const slots = arrangeSlots({ x: 0, y: 0, w: 640, h: 420 }, 8, 'lshape');
  assert(slots.length === 8, 'one slot per business');
  assert(slots.every((slot) => slot.x >= 0 && slot.y >= 50 && slot.x + slot.w <= 640 && slot.y + slot.h <= 420), 'slots stay inside the plot');
  for (let a = 0; a < slots.length; a += 1) {
    for (let b = a + 1; b < slots.length; b += 1) {
      const first = slots[a];
      const second = slots[b];
      assert(first.x + first.w <= second.x + 1 || second.x + second.w <= first.x + 1 || first.y + first.h <= second.y + 1 || second.y + second.h <= first.y + 1, 'slots do not overlap');
    }
  }
  const metrics = districtMetrics(35, 'block');
  assert(metrics.cols * metrics.rows >= 35 && metrics.w > 300 && metrics.h > 300, 'a 35-business district gets a wide block');
  for (let city = 1; city <= 25; city += 1) {
    const layout = cityLayout(city, 0, CITY_MAP_OPTS);
    for (const district of DISTRICTS) {
      const record = layout.districts[district.id];
      shapes.add(record.shape);
      assert(record.slots.length === district.businessCount, `city ${city}: ${district.id} has a slot per business`);
      for (const slot of record.slots) {
        assert(slot.x >= record.rect.x && slot.y >= record.rect.y
          && slot.x + slot.w <= record.rect.x + record.rect.w
          && slot.y + slot.h <= record.rect.y + record.rect.h, `city ${city}: ${district.id} slot stays in its footprint`);
      }
    }
  }
  assert(shapes.size >= 3, 'strips, plazas and L-blocks all appear');
});

check('city map: each archetype builds its signature geometry', () => {
  const cityFor = (id) => cityMapManifestSeed().cities.find((city) => city.archetype === id).number;
  const archipelago = cityLayout(cityFor('archipelago'), 0, CITY_MAP_OPTS);
  assert(archipelago.ocean && archipelago.land.length >= 7, 'islands in open ocean');
  assert(archipelago.ferries.length >= 2, 'ferry routes are animated');
  assert(archipelago.bridges.length >= 6, 'islands are bridged in unlock order');
  const spiral = cityLayout(cityFor('spiral_metropolis'), 0, CITY_MAP_OPTS);
  assert(spiral.rings.length >= 4 && spiral.spokes.length >= 8, 'concentric rings and radial spokes');
  assert(spiral.waterRings.length >= 1, 'a ring canal circles the monument');
  const canyon = cityLayout(cityFor('canyon_ridge'), 0, CITY_MAP_OPTS);
  assert(canyon.land.filter((land) => land.shape === 'mesa').length >= 3, 'multi-tier mesas');
  assert(canyon.paths.length >= 1 && canyon.railPaths.length >= 1, 'switchback highway and rail tunnel');
  const delta = cityLayout(cityFor('grand_delta'), 0, CITY_MAP_OPTS);
  assert(delta.waterPaths.length >= 3 && delta.canals.length === 7, 'branching river and canals');
  assert(delta.locks.length >= 3 && delta.barges.length >= 2, 'locks and cargo barges');
  const arcology = cityLayout(cityFor('arcology_ring'), 0, CITY_MAP_OPTS);
  assert(arcology.space && arcology.connectors.length === 7, 'docking arms on an orbital ring');
  assert(arcology.land.filter((land) => land.shape === 'platform').length === 7, 'seven docked platforms');
});

check('city map: all 25 cities lay out seven non-overlapping districts and three zones', () => {
  for (let city = 1; city <= 25; city += 1) {
    for (let prestige = 0; prestige <= 2; prestige += 1) {
      const layout = cityLayout(city, prestige, CITY_MAP_OPTS);
      assert(layout.districtList.length === 7, `city ${city}: seven districts`);
      assert(layout.world.w === ARCHETYPE_WORLD[layout.archetype.id].w, `city ${city}: archetype world width`);
      assert(layout.zones.length === 3, `city ${city}: three expansion zones`);
      assert(layout.zones.map((zone) => zone.districts.length).join(',') === '2,3,2', `city ${city}: zones follow the ladder`);
      assert(layout.zones.every((zone) => zone.regions.length > 0), `city ${city}: fog regions exist`);
      for (let a = 0; a < layout.districtList.length; a += 1) {
        for (let b = a + 1; b < layout.districtList.length; b += 1) {
          const first = layout.districtList[a].rect;
          const second = layout.districtList[b].rect;
          const overlap = first.x < second.x + second.w && first.x + first.w > second.x
            && first.y < second.y + second.h && first.y + first.h > second.y;
          assert(!overlap, `city ${city}: ${layout.districtList[a].id} and ${layout.districtList[b].id} never overlap`);
        }
      }
      const landmark = layout.landmark;
      const footprint = { x: landmark.x - landmark.r, y: landmark.y - landmark.r, w: landmark.r * 2, h: landmark.r * 2 };
      assert(footprint.x > 0 && footprint.y > 0 && footprint.x + footprint.w < layout.world.w && footprint.y + footprint.h < layout.world.h, `city ${city}: landmark stays in the world`);
      assert(layout.districtList.every((district) => (
        footprint.x >= district.rect.x + district.rect.w
        || footprint.x + footprint.w <= district.rect.x
        || footprint.y >= district.rect.y + district.rect.h
        || footprint.y + footprint.h <= district.rect.y
      )), `city ${city}: landmark clear of every district`);
      assert(layout.vanPath.length >= 2, `city ${city}: the van has a route`);
      assert(layout.trafficPaths.length >= 1, `city ${city}: traffic has a route`);
      assert(layout.scenery.every((item) => item.x > 0 && item.x < layout.world.w && item.y > 0 && item.y < layout.world.h), `city ${city}: props stay on the canvas`);
    }
  }
});

check('city map: prestige reseeds positions, roads and landmark placement', () => {
  const a = cityLayout(7, 1, CITY_MAP_OPTS);
  const b = cityLayout(7, 2, CITY_MAP_OPTS);
  assert(a.seed !== b.seed, 'each run has a fresh seed');
  assert(JSON.stringify(a.districts.area1.rect) !== JSON.stringify(b.districts.area1.rect), 'district footprints move');
  const geometryKey = (layout) => JSON.stringify([layout.rings, layout.land, layout.paths, layout.railPaths, layout.waterPaths]);
  assert(geometryKey(a) !== geometryKey(b), 'roads, rings and terrain rotate');
  assert(a.landmark.key === b.landmark.key && (a.landmark.x !== b.landmark.x || a.landmark.y !== b.landmark.y), 'the same landmark sits in a new spot');
  assert(cityLayout(7, 1, CITY_MAP_OPTS) === a, 'the same run is deterministic');
  const evolved = cityLayout(1, 1, CITY_MAP_OPTS);
  const evolvedAgain = cityLayout(1, 2, CITY_MAP_OPTS);
  assert(evolved.archetype.id === 'spiral_metropolis', 'City 1 keeps its spiral identity');
  assert(JSON.stringify(evolved.districts.area2.rect) !== JSON.stringify(evolvedAgain.districts.area2.rect), 'a new prestige shifts City 1');
  applyCityGenerationConfig({ prestigeShuffleMode: 'none' });
  try {
    const frozenA = cityLayout(4, 1, CITY_MAP_OPTS);
    const frozenB = cityLayout(4, 2, CITY_MAP_OPTS);
    assert(frozenA === frozenB || JSON.stringify(frozenA.districts) === JSON.stringify(frozenB.districts), 'the `none` mode can freeze layout variation');
  } finally {
    applyCityGenerationConfig({ prestigeShuffleMode: 'subtle', cityOverrides: {} });
  }
});

check('city map: expansion zones grow the pan boundary as districts unlock', () => {
  const state = createInitialState(T0);
  const layout = cityLayout(1, 0, CITY_MAP_OPTS);
  const before = cityPanBounds(layout, state);
  const zones = cityZoneState(layout, state);
  assert(zones[0].unlocked, 'the starter zone is revealed');
  assert(!zones[1].unlocked && !zones[2].unlocked, 'outer zones stay fogged');
  const fogZone = layout.zones[1];
  const fogPoint = fogZone.ring
    ? { x: fogZone.ring.x + (fogZone.ring.r0 + fogZone.ring.r1) / 2, y: fogZone.ring.y }
    : { x: fogZone.regions[0].x + fogZone.regions[0].w / 2, y: fogZone.regions[0].y + fogZone.regions[0].h / 2 };
  assert(lockedZoneAt(layout, state, fogPoint.x, fogPoint.y)?.id === 'zone2', 'the fog is tappable');
  state.districts.area3.unlocked = true;
  const after = cityPanBounds(layout, state);
  assert(after.w > before.w || after.h > before.h, 'unlocking a district expands the camera bounds');
  assert(cityZoneState(layout, state)[1].unlocked, 'the middle zone is revealed');
  // Outside the current territory is genuinely outside the pan boundary.
  const far = layout.zones[2].regions[0];
  assert(far.x + far.w > after.x + after.w || far.y + far.h > after.y + after.h, 'the outer zone is not pannable yet');
});

check('city map: the world camera pans, zooms and clamps to dynamic bounds', () => {
  const camera = new WorldCamera();
  const viewport = { w: 1200, h: 800 };
  camera.setBounds({ x: 100, y: 100, w: 800, h: 600 });
  camera.x = 4000;
  camera.y = -2000;
  camera.scale = 1;
  camera.clampTo(camera.bounds, viewport);
  assert(camera.x >= 100 && camera.x <= 900, 'the camera stays inside the x bounds');
  assert(camera.y >= 100 && camera.y <= 700, 'the camera stays inside the y bounds');
  const anchor = camera.screenToWorld(600, 400, viewport);
  camera.zoomAt(1.6, 600, 400, viewport);
  const anchored = camera.screenToWorld(600, 400, viewport);
  assert(Math.abs(anchor.x - anchored.x) < 1 && Math.abs(anchor.y - anchored.y) < 1, 'pinch zoom keeps the focal point');
  camera.fit({ x: 0, y: 0, w: 3400, h: 3400 }, viewport);
  assert(camera.scale >= camera.minScale && camera.scale <= camera.maxScale, 'overview respects the zoom limits');
});

check('city map: a layout is cached, so a redraw never regenerates it', () => {
  const first = cityLayout(12, 3, CITY_MAP_OPTS);
  const second = cityLayout(12, 3, CITY_MAP_OPTS);
  assert(first === second, 'the same inputs return the same layout');
  assert(first.seed === citySeed(12, 3), 'the layout records its seed');
});

check('city map: city_map_overrides retunes archetype, palette and expansion costs', () => {
  applyCityMapOverrides({
    2: { archetype: 'grand_delta', theme: 'neon-tech-hub', expansionCosts: [0, 1234, 5678], name: 'Tradewinds', landmarkName: 'Neon Beacon' },
  });
  try {
    const entry = cityMapEntry(2);
    assert(entry.archetype === 'grand_delta', 'the archetype is replaced');
    assert(entry.biome.id === 'neon-tech-hub', 'the biome palette is replaced');
    assert(entry.name === 'Tradewinds' && entry.landmark.name === 'Neon Beacon', 'names are replaced');
    assert(entry.expansionZones.map((zone) => zone.unlockCost).join(',') === '0,1234,5678', 'territory costs are replaced');
    const layout = cityLayout(2, 0, CITY_MAP_OPTS);
    assert(layout.archetype.id === 'grand_delta' && layout.waterPaths.length >= 3, 'the live archetype reaches the canvas');
    assert(layout.biome.accent === CITY_BIOMES[4].accent, 'the live palette reaches the canvas');
    assert(layout.zones[2].unlockCost === 5678, 'the live cost reaches the fog');
  } finally {
    applyCityMapOverrides({});
  }
  assert(cityMapEntry(2).archetype === defaultCityBlueprint(2).archetype, 'the override is cleared');
});

check('city map: city_map_overrides parse from game_config rows', () => {
  const overrides = cityMapOverridesFromRows([
    { key: 'city_map_overrides', value: { 4: { archetype: 'archipelago', theme: 'golden-elysium', expansion_costs: [0, 100, 200] } } },
    { key: 'city_map_overrides.city_5.archetype', value: 'spiral_metropolis' },
    { key: 'city_map_overrides.city_5.expansion_costs', value: [0, 9, 99] },
    { key: 'city_map_overrides.city_99.archetype', value: 'archipelago' },
    { key: 'unrelated', value: 'ignored' },
  ]);
  assert(overrides[4].archetype === 'archipelago' && overrides[4].theme === 'golden-elysium', 'an object row parses');
  assert(overrides[4].expansionCosts.join(',') === '0,100,200', 'costs parse from a snake_case array');
  assert(overrides[5].archetype === 'spiral_metropolis', 'a per-field row parses');
  assert(overrides[5].expansionCosts.join(',') === '0,9,99', 'per-field costs parse');
  assert(!overrides[99], 'out-of-range cities are dropped');
  const applied = applyCityMapOverrides(overrides);
  assert(applied[5].archetype === 'spiral_metropolis', 'the parsed overrides can be applied');
  applyCityMapOverrides({});
  assert(Object.keys(normalizeCityMapOverrides({ 6: { archetype: 'nope', theme: 'nope' } })).length === 0, 'unknown values are dropped');
});

check('city map: city_generation overrides still rename and retint a city', () => {
  const parsed = normalizeCityGenerationConfig(JSON.stringify({
    prestige_shuffle_mode: 'full',
    lock_city_1_on_prestige: 'false',
    landmark_tap_cooldown_sec: '45',
    landmark_tap_bonus_multiplier: '2.5',
    city_overrides: {
      2: { name: 'Tradewinds', theme: 'neon-tech-hub', archetype: 'canyon_ridge', landmark_name: 'Neon Beacon' },
      25: { name: 'Final Harbor' },
      99: { name: 'Ignored' },
      3: { theme: 'no-such-theme', archetype: 'no-such-road' },
    },
  }));
  assert(parsed.prestigeShuffleMode === 'full', 'shuffle mode parses');
  assert(parsed.lockCity1OnPrestige === false, 'the lock flag parses');
  assert(parsed.landmarkTapCooldownSec === 45, 'the cooldown parses');
  assert(parsed.landmarkTapBonusMultiplier === 2.5, 'the multiplier parses');
  assert(parsed.cityOverrides[2].name === 'Tradewinds', 'names parse');
  assert(parsed.cityOverrides[2].theme === 'neon-tech-hub', 'themes parse');
  assert(parsed.cityOverrides[2].archetype === 'canyon_ridge', 'archetypes parse');
  assert(parsed.cityOverrides[2].landmarkName === 'Neon Beacon', 'landmark names parse');
  assert(!parsed.cityOverrides[99], 'out-of-range cities are dropped');
  assert(!parsed.cityOverrides[3]?.theme && !parsed.cityOverrides[3]?.archetype, 'unknown themes and archetypes are dropped');
  const clamped = normalizeCityGenerationConfig({ landmarkTapCooldownSec: -5, landmarkTapBonusMultiplier: 999 });
  assert(clamped.landmarkTapCooldownSec === 0, 'a negative cooldown clamps to zero');
  assert(clamped.landmarkTapBonusMultiplier === 25, 'a huge multiplier clamps');
  applyCityGenerationConfig(parsed);
  try {
    const biome = cityBiome(2);
    assert(biome.name === 'Tradewinds', 'the legacy name applies');
    assert(biome.theme === 'neon-tech-hub', 'the legacy theme applies');
    const layout = cityLayout(2, 1, CITY_MAP_OPTS);
    assert(layout.archetype.id === 'canyon_ridge', 'the legacy archetype reaches the canvas');
    assert(layout.landmark.name === 'Neon Beacon', 'the legacy landmark name reaches the canvas');
  } finally {
    applyCityGenerationConfig({ prestigeShuffleMode: 'subtle', cityOverrides: {} });
  }
});

check('city map: city_generation_config rows merge over the built-in defaults', () => {
  const merged = cityGenerationFromRows([
    { key: 'city_generation_config', value: { prestige_shuffle_mode: 'full', city_overrides: { 4: { landmark_name: 'Timber Crown' } } } },
    { key: 'prestige_shuffle_mode', value: 'none' },
    { key: 'landmark_tap_bonus_multiplier', value: '3' },
  ]);
  assert(merged.prestigeShuffleMode === 'none', 'the specific row wins over the object');
  assert(merged.landmarkTapBonusMultiplier === 3, 'a numeric row parses');
  assert(merged.cityOverrides[4].landmarkName === 'Timber Crown', 'the object row keeps its overrides');
  const applied = applyCityGenerationConfig(merged);
  assert(applied.prestigeShuffleMode === 'none', 'the live tuning follows the rows');
  assert(CITY_GENERATION_DEFAULTS.prestigeShuffleMode === 'subtle', 'the safe defaults are untouched');
  const layout = cityLayout(4, 1, CITY_MAP_OPTS);
  assert(layout.landmark.name === 'Timber Crown', 'the landmark name override reaches the map');
  applyCityGenerationConfig(CITY_GENERATION_DEFAULTS);
});

check('city map: a landmark tap pays its coin burst on the configured cooldown', () => {
  const state = createInitialState(T0);
  const currency = state.cityCurrency;
  const before = balanceOf(state, currency);
  const first = Secrets.claimLandmarkTap(state, 1, T0);
  assert(first.ok && first.coins === 120, 'city 1 pays the base burst');
  assert(balanceOf(state, currency) === before + 120, 'the coins are credited');
  const blocked = Secrets.claimLandmarkTap(state, 1, T0 + 1_000);
  assert(!blocked.ok && blocked.reason === 'cooldown', 'a second tap waits');
  assert(blocked.remainingMs === CITY_GENERATION_DEFAULTS.landmarkTapCooldownSec * 1000 - 1_000, 'the wait is counted down');
  const later = Secrets.claimLandmarkTap(state, 1, T0 + CITY_GENERATION_DEFAULTS.landmarkTapCooldownSec * 1000 + 1);
  assert(later.ok, 'the tap pays again after the cooldown');
  const bigger = Secrets.claimLandmarkTap(state, 5, T0);
  assert(bigger.ok && bigger.coins === 600, 'the burst scales with the city');
  const banner = Secrets.landmarkBanner(5);
  assert(banner.name === CITY_BIOMES[4].landmark.name, 'the banner names the landmark');
  assert(banner.cityName === CITY_BIOMES[4].name, 'the banner names the city');
  assert(typeof banner.flavor === 'string' && typeof banner.perk === 'string', 'the banner carries the flavor and perk');
  const saved = normalizeState(JSON.parse(JSON.stringify(state)));
  assert(saved.world.landmarkTapAt['1'] === T0 + CITY_GENERATION_DEFAULTS.landmarkTapCooldownSec * 1000 + 1, 'the cooldown is saved');
  const repaired = normalizeState({ world: { landmarkTapAt: { 1: 5, 99: 9, bad: 7 } } });
  assert(repaired.world.landmarkTapAt['1'] === 5, 'a valid cooldown row is kept');
  assert(!repaired.world.landmarkTapAt['99'] && !repaired.world.landmarkTapAt.bad, 'invalid rows are dropped');
});

check('city map: the configured bonus multiplier scales every landmark burst', () => {
  applyCityGenerationConfig({ landmarkTapBonusMultiplier: 3, landmarkTapCooldownSec: 0 });
  try {
    const state = createInitialState(T0);
    const first = Secrets.claimLandmarkTap(state, 2, T0);
    assert(first.ok && first.coins === 720, '2 cities × 120 × 3');
    const again = Secrets.claimLandmarkTap(state, 2, T0 + 1);
    assert(again.ok, 'a zero cooldown pays on every tap');
  } finally {
    applyCityGenerationConfig(CITY_GENERATION_DEFAULTS);
  }
});

check('currency: compact formatting covers every suffix up to Nonillion', () => {
  assert(formatNumber(1e30) === '1.00No', `1e30 -> ${formatNumber(1e30)}`);
  const suffixes = [[1e27, 'Oc'], [1e24, 'Sp'], [1e21, 'Sx'], [1e18, 'Qi'], [1e15, 'Qa'], [1e12, 'T'], [1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
  for (const [value, suffix] of suffixes) {
    assert(formatNumber(value).endsWith(suffix), `${value} ends in ${suffix}: ${formatNumber(value)}`);
  }
  assert(formatNumber(1e30 * 12).endsWith('No'), 'past the cap still uses Nonillion');
});

check('economy: every credit and debit stops at max_currency_cap', () => {
  assert(maxCurrencyCap() === 1e30, `default cap ${maxCurrencyCap()}`);
  const state = createInitialState();
  addMoney(state, 'cash', 5e29);
  addMoney(state, 'cash', 5e29);
  assert(balanceOf(state, 'cash') === 1e30, `capped balance ${balanceOf(state, 'cash')}`);
  assert(addMoney(state, 'cash', 1e30) === false, 'a full wallet refuses more');
  assert(addMoney(state, 'cash', Infinity) === false, 'Infinity is refused');
  assert(addMoney(state, 'cash', NaN) === false, 'NaN is refused');
  assert(addMoney(state, 'cash', -5) === false, 'a negative grant is refused');
  const broken = normalizeWallets({ cash: { balance: Infinity }, gems: { balance: 1e30 } });
  assert(Number.isFinite(broken.cash.balance) && broken.cash.balance <= 1e30, `broken save ${broken.cash.balance}`);
  assert(broken.gems.balance === 1e30, `a save at the cap loads unchanged: ${broken.gems.balance}`);
  assert(broken.cash.limits.maxBalance === 1e30, 'every repaired wallet carries the cap');
  assert(spendMoney(state, 'cash', 1e30).ok, 'spending a huge but valid balance works');
});

check('economy: max_currency_cap parses from game_config and clamps', () => {
  const parsed = economyFromRows([{ key: 'max_currency_cap', value: 5e29 }]);
  assert(parsed.maxCurrencyCap === 5e29, `parsed ${parsed.maxCurrencyCap}`);
  const applied = applyEconomyConfig({ max_currency_cap: 4e29 });
  assert(applied.maxCurrencyCap === 4e29 && maxCurrencyCap() === 4e29, 'the live cap follows the row');
  applyEconomyConfig({ max_currency_cap: 1e40 });
  assert(maxCurrencyCap() === 1e30, 'a bigger cap is clamped to 1 Nonillion');
  applyEconomyConfig({ max_currency_cap: '' });
  assert(maxCurrencyCap() === 1e30, 'a blank row changes nothing');
  applyEconomyConfig({ max_currency_cap: 1e30 });
});

check('beta: game_config rows parse snake_case and clamp rewards', () => {
  const config = betaFromRows([
    { key: 'beta_redeem_code_enabled', value: 'true' },
    { key: 'beta_redeem_code_reusable', value: true },
    { key: 'beta_redeem_rewards', value: { gems: 2_000_000, sovereign_credits: 1e15, bad: 5 } },
  ]);
  assert(config.enabled === true && config.reusable === true, 'switch rows parse');
  assert(config.rewards.gems === 2_000_000, `gems ${config.rewards.gems}`);
  assert(config.rewards.credits === 1e15, `credits ${config.rewards.credits}`);
  assert(config.rewards.bad === undefined, 'an unknown currency is dropped');
  assert(normalizeBetaConfig({ beta_redeem_code_enabled: 'false' }).enabled === false, 'off parses');
  assert(BETA_DEFAULTS.enabled === false && BETA_DEFAULTS.rewards.gems === 1e6, 'defaults stay safe');
});

check('beta: hidden by default and switched only by game_config', () => {
  applyBetaConfig({ beta_redeem_code_enabled: false, beta_redeem_code_reusable: false });
  assert(betaToolsConfig().enabled === false && betaToolsConfig().reusable === false, 'defaults are off');
  assert(!UI.settingsScreen(createInitialState()).includes('data-action="betaTopUp"'), 'no beta button in a public build');
  applyBetaConfig({ beta_redeem_code_enabled: true, beta_redeem_code_reusable: true });
  const shown = UI.settingsScreen(createInitialState());
  assert(shown.includes('data-action="betaTopUp"'), 'the one-tap beta button is in Settings');
  assert(shown.includes('Beta Top-Up (All Currencies)'), 'the button is labelled');
  applyBetaConfig({ beta_redeem_code_enabled: true, beta_redeem_code_reusable: false });
  assert(!UI.settingsScreen(createInitialState()).includes('betaTopUp'), 'one switch off hides it');
});

check('beta: one tap credits every currency once, clamped at the cap', () => {
  applyBetaConfig({ beta_redeem_code_enabled: true, beta_redeem_code_reusable: true });
  const disabled = Beta.applyBetaCurrencyGrant(createInitialState(), { enabled: false, reusable: true });
  assert(disabled.ok === false && disabled.reason === 'beta-disabled', 'a closed beta grants nothing');
  const state = createInitialState();
  const before = { gems: balanceOf(state, 'gems'), cash: balanceOf(state, 'cash') };
  const result = Beta.applyBetaCurrencyGrant(state);
  assert(result.ok, `grant applied: ${result.reason}`);
  assert(balanceOf(state, 'gems') - before.gems === 1_000_000, '1M Gems');
  assert(balanceOf(state, 'cash') - before.cash === 1e15, '1Qa Cash');
  assert(
    ['gold', 'rubies', 'tokens', 'platinum', 'diamonds', 'credits'].every((id) => balanceOf(state, id) === 1e15),
    'every district currency credited',
  );
  assert(
    Beta.betaTopUpMessage(result) === 'Beta Top-Up Applied (+1M Gems & +1Qa Currencies)',
    Beta.betaTopUpMessage(result),
  );
  const capped = createInitialState();
  addMoney(capped, 'gems', 1e30);
  addMoney(capped, 'cash', 1e30);
  const atCap = Beta.applyBetaCurrencyGrant(capped);
  assert(atCap.applied.gems === undefined && atCap.applied.cash === undefined, 'a full wallet is skipped');
  applyEconomyConfig({ maxCurrencyCap: 1e6 });
  const nearly = createInitialState();
  addMoney(nearly, 'gems', 750_000);
  const partial = Beta.applyBetaCurrencyGrant(nearly);
  assert(partial.applied.gems === 250_000, `only the room left is credited: ${partial.applied.gems}`);
  assert(balanceOf(nearly, 'gems') === 1e6, 'the cap is never passed');
  applyEconomyConfig({ maxCurrencyCap: 1e30 });
  applyBetaConfig({ beta_redeem_code_enabled: false, beta_redeem_code_reusable: false });
});

/* ------------------------------------------- spatial gameplay mechanics */

check('map mechanics: every district carries its archetype terrain trait', () => {
  const traitFor = (archetype) => {
    const city = cityMapManifestSeed().cities.find((entry) => entry.archetype === archetype).number;
    return [1, 2, 3].map((zone) => MapMech.districtTerrain(city, DISTRICTS[zone === 1 ? 0 : zone === 2 ? 2 : 5].id));
  };
  const waterfront = traitFor('archipelago');
  assert(waterfront[0].id === 'waterfront' && waterfront[0].incomePct === 0.25 && waterfront[0].currency === 'cash', 'Waterfront pays +25% cash');
  const canyon = traitFor('canyon_ridge');
  assert(canyon[0].id === 'industrial_canyon' && canyon[0].upgradePct === 0.15, 'Industrial Canyon discounts upgrades 15%');
  assert(canyon[1].id === 'high_mesa' && canyon[1].prestigePct === 0.3, 'High Mesa adds 30% prestige value');
  for (const archetype of CITY_MAP_ARCHETYPES) {
    const traits = traitFor(archetype.id).map((trait) => trait.id);
    assert(new Set(traits).size === 3, `${archetype.id}: three distinct terrain traits`);
    for (const trait of traitFor(archetype.id)) {
      assert(trait.label && trait.icon && typeof trait.blurb === 'string', `${archetype.id}: ${trait.id} has a badge`);
      assert(MapMech.terrainBadge(trait).includes(trait.label), `${archetype.id}: badge text names the trait`);
    }
  }
  const state = createInitialState(T0);
  const panel = UI.cityPanel(state, { type: 'district', id: 'area1' });
  assert(panel.includes('terrain-badge'), 'the district header renders a terrain badge');
});

check('map mechanics: lands the three connector kinds across the manifest', () => {
  const kinds = new Set();
  for (let city = 1; city <= 25; city += 1) {
    const layout = cityLayout(city, 0, CITY_MAP_OPTS);
    assert(layout.transitLinks.length === 3, `city ${city}: three connectors`);
    assert(new Set(layout.transitLinks.map((link) => link.id)).size === 3, `city ${city}: unique connector ids`);
    for (const link of layout.transitLinks) {
      kinds.add(link.kind);
      assert(link.path.length >= 2, `city ${city}: ${link.id} has a drawn path`);
      assert(link.gates.length === 2 && link.gates[0] !== link.gates[1], `city ${city}: ${link.id} joins two districts`);
      assert(link.baseCost > 0 && DISTRICT_BY_ID[link.fromId] && DISTRICT_BY_ID[link.toId], `city ${city}: ${link.id} is priced and mapped`);
      const zones = link.gates.map((id) => layout.districts[id].zoneIndex);
      assert(zones[0] !== zones[1] || link.kind === 'bridge', `city ${city}: ${link.id} separates zones or bridges a shore`);
    }
  }
  assert(kinds.has('bridge') && kinds.has('ferry') && kinds.has('monorail'), 'bridges, ferry docks and monorails all appear');
});

check('map mechanics: building a connector debits its price and lifts both districts', () => {
  const state = createInitialState(T0);
  addMoney(state, 'cash', 5_000_000);
  const layout = cityLayout(1, 0, CITY_MAP_OPTS);
  const link = layout.transitLinks[0];
  const cityId = state.world.activeCityId;
  const before = balanceOf(state, 'cash');
  const beforeFactor = MapMech.mapBusinessFactor(state, { unlocked: true, districtId: link.fromId }, T0);
  const quote = MapMech.transitQuote(state, cityId, link);
  assert(!quote.built && !quote.locked, 'the first connector can be built immediately');
  const built = MapMech.buildTransitLink(state, cityId, link, T0);
  assert(built.ok, `built: ${built.reason}`);
  assert(balanceOf(state, 'cash') === before - built.cost && built.cost === quote.cost, 'the build is a single debit at the quoted price');
  assert(MapMech.transitBuilt(state, cityId, link.id), 'the connector is saved');
  assert(MapMech.districtConnected(state, cityId, link.toId), 'the far district counts as connected');
  const afterFactor = MapMech.mapBusinessFactor(state, { unlocked: true, districtId: link.fromId }, T0);
  assert(afterFactor > beforeFactor, 'linked income beats unlinked income');
  assert(Math.abs(afterFactor - (beforeFactor + MapMech.mapMechanics().transit.connectedDistrictBonus)) < 1e-9, 'the bonus is the configured multiplier');
  assert(!MapMech.buildTransitLink(state, cityId, link, T0).ok, 'a connector is built once');
  const saved = normalizeState(JSON.parse(JSON.stringify(state)));
  assert(MapMech.transitBuilt(saved, cityId, link.id), 'built connectors survive a save round-trip');
});

check('map mechanics: landmark stages spend, grow the perk and stop at three', () => {
  MapMech.applyMapMechanicsConfig(MapMech.MAP_MECHANICS_DEFAULTS);
  const state = createInitialState(T0);
  addMoney(state, 'cash', 1e12);
  const cityId = state.world.activeCityId;
  assert(MapMech.landmarkStage(state, cityId) === 0, 'a new city starts at stage 0');
  assert(MapMech.landmarkUpgradeQuote(state, cityId).next?.step === 1, 'stage 1 is offered first');
  const first = MapMech.upgradeLandmark(state, cityId, T0);
  assert(first.ok && first.stage === 1, 'stage 1 buys');
  assert(MapMech.landmarkPerks(state, cityId).incomePct === 0.08, 'stage 1 grants +8% city income');
  const second = MapMech.upgradeLandmark(state, cityId, T0);
  assert(second.ok && second.stage === 2, 'stage 2 buys');
  assert(MapMech.mapOfflineMultiplier(state, cityId) === 1.2, 'stage 2 adds 20% offline income');
  const third = MapMech.upgradeLandmark(state, cityId, T0);
  assert(third.ok && third.stage === 3, 'stage 3 buys');
  assert(Math.abs(MapMech.landmarkPerks(state, cityId).upgradePct - 0.1) < 1e-9, 'stage 3 discounts upgrades 10%');
  assert(MapMech.upgradeLandmark(state, cityId, T0).reason === 'max-stage', 'the mega-project ends at stage 3');
  const stages = MapMech.landmarkStages();
  assert(stages.length === 3 && stages.every((stage, index) => stage.step === index + 1), 'three stages are configured');
  const modal = UI.modalLandmark(state, cityId, 1);
  assert(modal.includes('data-action="upgradeLandmark"') === false, 'a maxed landmark offers no upgrade button');
  const fresh = createInitialState(T0);
  assert(UI.modalLandmark(fresh, cityId, 1).includes('data-action="upgradeLandmark"'), 'the next stage is purchasable from the panel');
});

check('map mechanics: landmark and terrain maths reach real business income', () => {
  MapMech.applyMapMechanicsConfig(MapMech.MAP_MECHANICS_DEFAULTS);
  const state = createInitialState(T0);
  addMoney(state, 'cash', 1e12);
  const business = Object.values(state.businesses).find((item) => item.districtId === 'area1');
  Biz.openBusiness(state, business.id, T0);
  for (let index = 0; index < business.stations.length; index += 1) Biz.buyStation(state, business.id, index, T0);
  const base = Biz.grossIncomeOf(state, state.businesses[business.id], T0);
  MapMech.upgradeLandmark(state, state.world.activeCityId, T0);
  const lifted = Biz.grossIncomeOf(state, state.businesses[business.id], T0);
  assert(lifted > base, 'a landmark stage raises live gross income');
  // The prestige ledger receives the High Mesa bonus without extra cash.
  const canyonCity = cityMapManifestSeed().cities.find((city) => city.archetype === 'canyon_ridge').number;
  const mesaLayer = MapMech.districtTerrain(canyonCity, 'area5');
  assert(mesaLayer.id === 'high_mesa', 'area5 in a canyon city is High Mesa');
  const canyonId = CITIES.find((city) => city.number === canyonCity).id;
  assert(Math.abs(MapMech.mapPrestigeBonus(state, canyonId, 'area5', 100) - 30) < 1e-9, 'High Mesa adds 30 prestige value per 100 earned');
  assert(MapMech.mapPrestigeBonus(state, state.world.activeCityId, 'area1', 100) === 0, 'a civic-core district earns no prestige bonus');
});

check('map mechanics: frontier nodes sit inside unlocked expansion territory and pay once', () => {
  const state = createInitialState(T0);
  state.districts.area3.unlocked = true;
  state.districts.area4.unlocked = true;
  state.districts.area5.unlocked = true;
  const layout = cityLayout(1, 0, CITY_MAP_OPTS);
  const nodes = MapMech.frontierNodes(layout, state);
  assert(nodes.length === 4, `two nodes per outer zone: ${nodes.length}`);
  assert(new Set(nodes.map((node) => node.id)).size === nodes.length, 'node ids are unique');
  for (const node of nodes) {
    const zone = layout.zones[node.zoneIndex];
    assert(node.zoneId === zone.id, `${node.id} belongs to ${zone.id}`);
    assert(node.x > 0 && node.y > 0, 'the node has a world position');
    if (zone.ring) {
      const distance = Math.hypot(node.x - zone.ring.x, node.y - zone.ring.y);
      assert(distance >= zone.ring.r0 && distance <= zone.ring.r1, 'a ring node stays in its ring');
    } else {
      assert(zone.regions.some((region) => node.x >= region.x && node.x <= region.x + region.w && node.y >= region.y && node.y <= region.y + region.h), 'a region node stays in its zone');
    }
    assert(!layout.districtList.some((district) => node.x > district.rect.x && node.x < district.rect.x + district.rect.w && node.y > district.rect.y && node.y < district.rect.y + district.rect.h), 'a node never sits on a district');
  }
  const unlockedNodes = MapMech.frontierNodes(layout, state).filter((node) => node.unlocked);
  assert(unlockedNodes.length === 2, 'only the opened zone reveals its nodes');
  addMoney(state, 'gems', 0);
  const gemsBefore = balanceOf(state, 'gems');
  const collected = MapMech.collectDiscovery(state, state.world.activeCityId, unlockedNodes[0], T0);
  assert(collected.ok && collected.gems > 0 && balanceOf(state, 'gems') === gemsBefore + collected.gems, 'collecting pays Gems');
  assert(!MapMech.collectDiscovery(state, state.world.activeCityId, unlockedNodes[0], T0).ok, 'a cache pays once');
  const saved = normalizeState(JSON.parse(JSON.stringify(state)));
  assert(MapMech.discoveryCollected(saved, saved.world.activeCityId, unlockedNodes[0].id), 'collected nodes survive a save');
});

check('map mechanics: events spawn, pay Gems and switch on a real 2x overdrive', () => {
  MapMech.applyMapMechanicsConfig(MapMech.MAP_MECHANICS_DEFAULTS);
  const state = createInitialState(T0);
  addMoney(state, 'gems', 0);
  state.districts.area2.unlocked = true;
  const layout = cityLayout(1, 0, CITY_MAP_OPTS);
  const cityId = state.world.activeCityId;
  state.mapMechanics.cities[cityId] = { ...MapMech.createMapMechanicsState().cities[cityId], nextEventAt: 0, spawnCount: 0, transit: {}, landmark: { stage: 0 }, discoveries: {}, events: {} };
  const spawned = MapMech.syncMapEvents(state, layout, T0);
  assert(spawned.length === 1, `one event spawns: ${spawned.length}`);
  const event = spawned[0];
  assert(['storm', 'bottleneck', 'power'].includes(event.kind), `known event kind: ${event.kind}`);
  assert(event.expiresAt > T0 && event.label && event.icon, 'the event has a countdown and a label');
  const factorBefore = MapMech.mapBusinessFactor(state, { unlocked: true, districtId: 'area1' }, T0);
  const gemsBefore = balanceOf(state, 'gems');
  const resolved = MapMech.resolveMapEvent(state, cityId, event.id, T0);
  assert(resolved.ok && resolved.gems > 0 && balanceOf(state, 'gems') === gemsBefore + resolved.gems, 'resolving pays a Gem burst');
  assert(resolved.overdrive.multiplier === 2, 'the burst switches on a 2x overdrive');
  const factorAfter = MapMech.mapBusinessFactor(state, { unlocked: true, districtId: 'area1' }, T0);
  assert(Math.abs(factorAfter - factorBefore * 2) < 1e-9, 'overdrive doubles live income');
  assert(!MapMech.resolveMapEvent(state, cityId, event.id, T0).ok, 'an event resolves once');
  assert(MapMech.activeOverdrive(state, resolved.overdrive.expiresAt + 1) === null, 'the overdrive expires on time');
  const expired = MapMech.syncMapEvents(state, layout, T0 + 10 * 60_000);
  assert(expired.length <= 2, 'a long gap does not flood the map with events');
});

check('map mechanics: game_config tunes connectors, traits, perks and event rewards', () => {
  const rows = [
    { key: 'map_mechanics_config', value: { transit: { connected_district_bonus: 0.5 }, traits: { waterfront: { income_pct: 0.4 } } } },
    { key: 'map_mechanics_config.events.gem_reward', value: 25 },
    { key: 'map_mechanics_config.landmark.stages', value: [{ name: 'Custom Beacon', cost: 1000, perk: { kind: 'income', value: 0.5, label: '+50% income' } }] },
  ];
  const parsed = MapMech.mapMechanicsFromRows(rows);
  assert(parsed.transit.connected_district_bonus === 0.5 && parsed.events.gem_reward === 25, 'object and dotted rows merge');
  assert(parsed.landmark.stages[0].name === 'Custom Beacon', 'landmark stages parse');
  const applied = MapMech.applyMapMechanicsConfig(parsed);
  assert(applied.transit.connectedDistrictBonus === 0.5, 'the transit bonus follows the row');
  assert(applied.traits.waterfront.incomePct === 0.4, 'a terrain trait follows the row');
  assert(applied.landmark.stages[0].perk.value === 0.5 && applied.landmark.stages.length === 3, 'stage overrides keep three stages');
  assert(applied.events.gemReward === 25, 'event rewards follow the row');
  const clamped = MapMech.normalizeMapMechanicsConfig({ transit: { connectedDistrictBonus: 99 }, events: { overdriveMultiplier: 99 } });
  assert(clamped.transit.connectedDistrictBonus === 5 && clamped.events.overdriveMultiplier === 10, 'absurd tuning is clamped');
  MapMech.applyMapMechanicsConfig(MapMech.MAP_MECHANICS_DEFAULTS);
  assert(MapMech.mapMechanics().transit.connectedDistrictBonus === 0.18, 'defaults restore');
});

check('map mechanics: spatial progress is account-wide and excluded from city snapshots', () => {
  const state = createInitialState(T0);
  addMoney(state, 'cash', 1e9);
  const link = cityLayout(1, 0, CITY_MAP_OPTS).transitLinks[0];
  MapMech.buildTransitLink(state, state.world.activeCityId, link, T0);
  MapMech.upgradeLandmark(state, state.world.activeCityId, T0);
  const saved = normalizeState(JSON.parse(JSON.stringify(state)));
  assert(saved.mapMechanics.cities[state.world.activeCityId].landmark.stage === 1, 'landmark stages load');
  assert(MapMech.transitBuilt(saved, state.world.activeCityId, link.id), 'connectors load');
  const snapshot = captureCitySnapshot(saved);
  assert(snapshot.mapMechanics === undefined, 'a city snapshot never carries the account-wide map progress');
  const broken = normalizeState({ mapMechanics: { cities: { notacity: { landmark: { stage: 9 } }, gameCity: { landmark: { stage: 9 } } } } });
  assert(!broken.mapMechanics.cities.notacity, 'unknown cities are dropped');
});

check('map mechanics: scavenger sets pay Gems and a permanent prestige bonus', () => {
  MapMech.applyMapMechanicsConfig(MapMech.MAP_MECHANICS_DEFAULTS);
  const state = createInitialState(T0);
  for (const district of DISTRICTS) state.districts[district.id].unlocked = true;
  const layout = cityLayout(1, 0, CITY_MAP_OPTS);
  const cityId = state.world.activeCityId;
  const items = MapMech.scavengerCollectibles(layout, state);
  assert(items.length === MapMech.mapMechanics().scavenger.perCityCount, `five collectibles: ${items.length}`);
  assert(new Set(items.map((item) => item.id)).size === items.length, 'collectible ids are unique');
  for (const item of items) {
    const area = layout.districts[item.districtId].rect;
    assert(item.x >= area.x && item.x <= area.x + area.w && item.y >= area.y && item.y <= area.y + area.h, `${item.id} sits inside its district`);
    assert(item.unlocked && !item.collected, `${item.id} starts uncollected and revealed`);
    const slotHit = (layout.districts[item.districtId].slots ?? []).some((slot) => item.x > slot.x && item.x < slot.x + slot.w && item.y > slot.y && item.y < slot.y + slot.h);
    assert(!slotHit, `${item.id} does not sit on a business plot`);
  }
  const gemsBefore = balanceOf(state, 'gems');
  const first = MapMech.collectScavenger(state, cityId, items[0], T0);
  assert(first.ok && first.gems > 0 && balanceOf(state, 'gems') === gemsBefore + first.gems, 'a pickup pays Gems');
  assert(!MapMech.collectScavenger(state, cityId, items[0], T0).ok, 'a pickup pays once');
  let last = null;
  for (const item of items.slice(1)) last = MapMech.collectScavenger(state, cityId, item, T0);
  assert(last.ok && last.completed && last.bonusPct > 0, 'the final pickup completes the set');
  const progress = MapMech.scavengerProgress(state, cityId);
  assert(progress.completed && progress.found === progress.required, 'the set reads as complete');
  assert(Math.abs(MapMech.scavengerPrestigeBonus(state) - MapMech.mapMechanics().scavenger.prestigeBonus) < 1e-9, 'one completed city grants its bonus');
  const info = prestigeInfo(state);
  assert(info.scavengerSets === 1 && Math.abs(info.scavengerBonus - 0.02) < 1e-9, 'prestige info counts the completed set');
  assert(Math.abs(info.multiplier - 1.02) < 1e-9, 'the permanent bonus lifts the current multiplier');
  const panel = UI.cityPanel(state, { type: 'district', id: 'area1' });
  assert(panel.includes('Scavenger') || panel.includes('🔍'), 'the district header shows scavenger progress');
  assert(UI.cityManagementScreen(state).includes('Scavenger set'), 'city management shows the set progress');
  const saved = normalizeState(JSON.parse(JSON.stringify(state)));
  assert(MapMech.scavengerProgress(saved, cityId).completed, 'a completed set survives a save');
  assert(Math.abs(MapMech.scavengerPrestigeBonus(saved) - 0.02) < 1e-9, 'the bonus survives a save');
  MapMech.applyMapMechanicsConfig(MapMech.MAP_MECHANICS_DEFAULTS);
});

check('map mechanics: the city renderer uses its imported mechanics binding', () => {
  // A stale `MapMech.` alias here throws on the first render frame and kills
  // the shared animation loop, blanking the map after a tab switch.
  const renderer = readFileSync(new URL('../js/render/city.js', import.meta.url), 'utf8');
  assert(!/\bMapMech\./.test(renderer), 'no undefined MapMech alias in the city renderer');
});

check('map mechanics: event and frontier cards preview rewards, timers and stamps', () => {
  MapMech.applyMapMechanicsConfig(MapMech.MAP_MECHANICS_DEFAULTS);
  const state = createInitialState(T0);
  for (const district of DISTRICTS) state.districts[district.id].unlocked = true;
  const layout = cityLayout(1, 0, CITY_MAP_OPTS);
  const cityId = state.world.activeCityId;
  const spawnAt = Date.now();
  // The first pass creates the city record with its next-event timer in the
  // future; zero it so this test can spawn deterministically now.
  MapMech.syncMapEvents(state, layout, spawnAt);
  state.mapMechanics.cities[cityId].nextEventAt = 0;
  const events = MapMech.syncMapEvents(state, layout, spawnAt);
  assert(events.length >= 1, 'an event is spawned for the card');
  const event = events[0];
  const eventQuote = MapMech.mapEventQuote(state, cityId, event.id, spawnAt);
  assert(eventQuote.ok && eventQuote.active, 'the event card quote is active');
  assert(eventQuote.remainingMs > 0 && eventQuote.gems > 0 && eventQuote.overdriveMultiplier > 1, 'the event card previews Gems and overdrive');
  const eventCard = UI.modalMapEvent(state, event.id, spawnAt);
  assert(eventCard.includes('data-map-countdown') && eventCard.includes('Resolve event'), 'the event card has a live countdown and Resolve');
  assert(eventCard.includes('Overdrive') && eventCard.includes('Burst Gems'), 'the event card previews its rewards');
  const expired = UI.modalMapEvent(state, event.id, event.expiresAt + 1);
  assert(expired.includes('Expired') && expired.includes('disabled'), 'an expired event card disables Resolve');

  const node = MapMech.frontierNodes(layout, state).find((row) => row.unlocked);
  const nodeQuote = MapMech.discoveryQuote(state, cityId, node);
  assert(nodeQuote.ok && nodeQuote.gems > 0 && nodeQuote.cash > 0, 'the frontier card previews Gems and cash');
  const nodeCard = UI.modalDiscovery(state, node);
  assert(nodeCard.includes('Deploy expedition') || nodeCard.includes('Recover cache'), 'the frontier card has a Deploy/Recover action');

  const unlockCard = UI.modalUnlockDistrict(state, 'area2');
  assert(unlockCard.includes('Expand into') && unlockCard.includes('Expand district'), 'a fog sector opens an expand sheet');
  const landmarkCard = UI.modalLandmark(state, cityId, 1);
  assert(landmarkCard.includes('stage-bar') && landmarkCard.includes('Stage 0/3') && landmarkCard.includes('Construct'), 'the landmark sheet shows stage progress and a Construct action');
  const transitCard = UI.modalTransitLink(state, cityId, layout.transitLinks[0]);
  assert(transitCard.includes('map-route-preview') && (transitCard.includes('Build Monorail Link') || transitCard.includes('Build Bridge') || transitCard.includes('Build Ferry Dock')), 'the connector sheet previews the route and build');

  const stampCard = UI.modalStampBook(state);
  assert(stampCard.includes('City Explorer Stamp Book') && (stampCard.match(/stamp-row/g) ?? []).length === 25, 'the stamp book lists all 25 cities');
  assert(UI.hudExplorer(state).includes('0/5') && UI.hudExplorer(state).includes('Found'), 'the HUD shows the current city collectible counter');
  assert(UI.mapAlert(state, { mapEvents: events, edgeDirection: () => ({ arrow: '⬅' }) }).includes('⬅'), 'the HUD alert points toward an active event');
  MapMech.applyMapMechanicsConfig(MapMech.MAP_MECHANICS_DEFAULTS);
});

check('map mechanics: scavenger and event aliases parse from game_config rows', () => {
  const rows = [
    { key: 'map_events', value: { gem_reward: 7 } },
    { key: 'frontier_discoveries', value: { gems: 11 } },
    { key: 'scavenger_collectibles', value: { per_city_count: 3, prestige_bonus: 0.05 } },
    { key: 'overdrive_multiplier', value: 4 },
  ];
  const applied = MapMech.applyMapMechanicsConfig(MapMech.mapMechanicsFromRows(rows));
  assert(applied.events.gemReward === 7, 'map_events.gem_reward parses');
  assert(applied.events.overdriveMultiplier === 4, 'a top-level overdrive_multiplier parses');
  assert(MapMech.mapMechanicsFromRows([{ key: 'scavenger_collectibles.per_city_count', value: 4 }]).scavenger_collectibles.per_city_count === 4, 'a dotted scavenger row parses');
  assert(applied.discoveries.gems === 11, 'frontier_discoveries.gems parses');
  assert(applied.scavenger.perCityCount === 3, 'scavenger_collectibles.per_city_count parses');
  assert(applied.scavenger.prestigeBonus === 0.05, 'scavenger_collectibles.prestige_bonus parses');
  assert(MapMech.scavengerSetSize() === 3, 'the collectible set follows the live count');
  MapMech.applyMapMechanicsConfig(MapMech.MAP_MECHANICS_DEFAULTS);
  assert(MapMech.scavengerSetSize() === 5, 'defaults restore five collectibles');
});

/* ------------------------------------------------------------------ done */

console.log(`\n${passed} checks passed${failures.length ? `, ${failures.length} failed` : ''}.`);
if (failures.length) {
  for (const failure of failures) console.error(` - ${failure.name}: ${failure.message}`);
  process.exit(1);
}
