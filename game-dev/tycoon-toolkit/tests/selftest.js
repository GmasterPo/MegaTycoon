/**
 * Toolkit self-test. Run with `node tests/selftest.js` (no dependencies).
 *
 * Each block exercises one system end to end: costs, guards, idempotency and
 * the documented edge cases. A failure prints the system and assertion.
 */

import assert from 'node:assert/strict';

import { createConfig, DEFAULT_CONFIG } from '../src/config.js';
import { createRng } from '../src/support/random.js';
import {
  createWallet,
  credit,
  debit,
  transfer,
  canAfford,
  normalizeWallet,
  formatCurrency,
  parseCurrency,
} from '../src/economy/currency.js';
import { exponentialCost, totalCost, maxAffordable, linearCost, softCap, applyMultipliers } from '../src/economy/scaling.js';
import {
  defineStationType,
  createStations,
  unlockState,
  buyUnits,
  buyUnitsWithWallet,
  stationProductivity,
  businessProductivity,
  stationUpgradeCost,
  upgradeStation,
  recordProduction,
} from '../src/business/stations.js';
import {
  createLease,
  payLease,
  settleLease,
  leaseStatus,
  periodsDue,
  overduePeriods,
  nextDueDate,
  terminateLease,
  leaseSchedule,
} from '../src/business/leases.js';
import { stationProgress, buyoutPrice, evaluateBuyout, purchaseBuilding, projectedLeaseSavings } from '../src/business/ownership.js';
import {
  createRoster,
  addWorkerToRoster,
  assignWorker,
  unassignSlot,
  workerBonus,
  levelUpWorker,
  upgradeCostFor,
  mergeDuplicates,
  createWorkerInstance,
  assignedBonus,
  duplicateReward,
} from '../src/workers/worker-progression.js';
import { createPityState, adjustOdds, recordOutcome, probabilityTable, pityProgress } from '../src/workers/pity.js';
import { defineDrawPool, normalizeOdds, draw, tenDraw, premiumDraw, drawCost, baseProbabilityTable, simulateDraws } from '../src/workers/draws.js';
import { generateLadder, defaultRequirements, unlockCostFor, evaluateRequirements, unlockDistrict, districtProgress, nextDistrict } from '../src/progression/districts.js';
import { computeIncomePerSecond, accrueIncome, createIdleState, incomeForDuration, timeToAfford } from '../src/idle/income.js';
import { computeOfflineIncome, applyOfflineIncome, formatRange } from '../src/idle/offline-income.js';
import {
  createSave,
  computeChecksum,
  validateSave,
  serializeSave,
  deserializeSave,
  migrateSave,
  saveGame,
  loadGame,
  createStorageAdapter,
  createMemoryStorage,
  saveIfChanged,
  clearSave,
  hasSave,
  SAVE_VERSION,
  MIGRATIONS,
} from '../src/save/save.js';

let checks = 0;
let currentSystem = '';

function check(system, fn) {
  currentSystem = system;
  fn();
  checks += 1;
  console.log(`  ok  ${system}`);
}

const near = (actual, expected, tolerance = 1e-6) =>
  assert.ok(Math.abs(actual - expected) <= tolerance, `expected ${expected} ± ${tolerance}, got ${actual}`);

// ---------------------------------------------------------------- economy --
check('economy/currency: credits, debits and negative-balance guard', () => {
  let wallet = createWallet({ balance: 100 });
  assert.equal(wallet.balance, 100);
  wallet = credit(wallet, 50).wallet;
  assert.equal(wallet.balance, 150);
  const spent = debit(wallet, 30);
  assert.equal(spent.ok, true);
  assert.equal(spent.wallet.balance, 120);
  const overdraft = debit(spent.wallet, 1000);
  assert.equal(overdraft.ok, false);
  assert.equal(overdraft.reason, 'insufficient-funds');
  assert.equal(overdraft.wallet.balance, 120, 'failed debit must not mutate the wallet');
  assert.equal(credit(wallet, -5).ok, false);
  assert.equal(credit(wallet, Number.NaN).ok, false);
  assert.equal(credit(wallet, Number.POSITIVE_INFINITY).ok, false);
  assert.equal(canAfford(wallet, 150), true);
  assert.equal(canAfford(wallet, 151), false);
});

check('economy/currency: transfer is atomic', () => {
  const from = createWallet({ balance: 10 });
  const to = createWallet({ balance: 0 });
  assert.equal(transfer(from, to, 20).ok, false);
  const moved = transfer(from, to, 10);
  assert.equal(moved.ok, true);
  assert.equal(moved.from.balance, 0);
  assert.equal(moved.to.balance, 10);
});

check('economy/currency: formatting and parsing', () => {
  assert.equal(formatCurrency(1234567), '$1.2M');
  assert.equal(formatCurrency(999), '$999');
  assert.equal(formatCurrency(42.5, { decimals: 2, compact: false }), '$42.50');
  assert.equal(parseCurrency('$1.2M'), 1200000);
  assert.equal(parseCurrency('2,500'), 2500);
  assert.equal(formatCurrency(Number.NaN), '$0');
});

check('economy/currency: corrupt saves normalise to zero', () => {
  assert.equal(normalizeWallet({ balance: -500 }).balance, 0);
  assert.equal(normalizeWallet({ balance: Number.NaN }).balance, 0);
  assert.equal(normalizeWallet({ balance: 'abc' }).balance, 0);
});

check('economy/scaling: exponential, totals and affordable counts', () => {
  assert.equal(exponentialCost({ base: 100, growth: 1.5, owned: 0 }), 100);
  assert.equal(exponentialCost({ base: 100, growth: 1.5, owned: 2 }), 225);
  assert.equal(totalCost({ base: 100, growth: 1.5, from: 0, count: 3 }), 475);
  assert.equal(maxAffordable({ base: 100, growth: 1.5, owned: 0, budget: 475 }), 3);
  assert.equal(maxAffordable({ base: 100, growth: 1.5, owned: 0, budget: 474 }), 2);
  assert.equal(maxAffordable({ base: 100, growth: 1, owned: 0, budget: 1000 }), 10);
  assert.equal(linearCost({ base: 10, step: 5, owned: 2 }), 20);
  near(softCap(500, 1000), 333.333333, 1e-3);
  near(softCap(500, 1000, 10), 833.333333, 1e-3);
  assert.equal(applyMultipliers(100, [2, 1.5]), 300);
});

// --------------------------------------------------------------- business --
const stationTypes = [
  defineStationType({ id: 'counter', name: 'Counter', baseCost: 100, costGrowth: 1.2, baseProductivity: 1 }),
  defineStationType({ id: 'grill', name: 'Grill', baseCost: 500, costGrowth: 1.25, baseProductivity: 5 }),
  defineStationType({ id: 'drive-thru', name: 'Drive-thru', baseCost: 4000, costGrowth: 1.3, baseProductivity: 20 }),
  defineStationType({ id: 'kitchen', name: 'Kitchen', baseCost: 20000, costGrowth: 1.35, baseProductivity: 80 }),
];

check('business/stations: unlock gating', () => {
  const stations = createStations(stationTypes);
  assert.equal(unlockState(stations, stationTypes, 'counter').unlocked, true);
  assert.equal(unlockState(stations, stationTypes, 'grill').unlocked, false);
  const bought = buyUnits({ stations, types: stationTypes, typeId: 'counter', count: 1 });
  assert.equal(bought.ok, true);
  assert.equal(unlockState(bought.stations, stationTypes, 'grill').unlocked, true);
  assert.equal(unlockState(bought.stations, stationTypes, 'drive-thru').unlocked, false);
});

check('business/stations: purchasing, wallet and upgrades', () => {
  const wallet = createWallet({ balance: 1000 });
  const stations = createStations(stationTypes);
  const purchase = buyUnitsWithWallet({ stations, types: stationTypes, typeId: 'counter', wallet, count: 3 });
  assert.equal(purchase.ok, true);
  assert.equal(purchase.count, 3);
  assert.equal(purchase.wallet.balance, 1000 - purchase.cost);
  assert.equal(buyUnits({ stations: purchase.stations, types: stationTypes, typeId: 'counter', count: 1 }).cost, exponentialCost({ base: 100, growth: 1.2, owned: 3 }));

  const before = stationProductivity(purchase.stations[0], stationTypes[0]);
  near(before, 3, 1e-9);
  const upgradeCost = stationUpgradeCost(purchase.stations, stationTypes, 'counter');
  const upgraded = upgradeStation({ stations: purchase.stations, types: stationTypes, typeId: 'counter', wallet: purchase.wallet });
  assert.equal(upgraded.ok, true);
  assert.equal(upgraded.cost, upgradeCost);
  near(stationProductivity(upgraded.stations[0], stationTypes[0], { workerBonus: 0.2 }), 3 * 1.15 * 1.2, 1e-9);
  const tracked = recordProduction(upgraded.stations[0], 10, 1000);
  assert.equal(tracked.totalProduced, 10);
});

check('business/stations: productivity breakdown', () => {
  const stations = createStations(stationTypes).map((station, index) => ({ ...station, units: index + 1 }));
  const result = businessProductivity(stations, stationTypes, { multipliers: [2] });
  assert.equal(result.byStation.length, 4);
  near(result.total, (1 * 1 + 5 * 2 + 20 * 3 + 80 * 4) * 2, 1e-9);
});

// ------------------------------------------------------------------ lease --
check('business/leases: due dates, double-billing guard and grace', () => {
  const start = 1_000_000;
  const lease = createLease({ id: 'lease-1', amount: 100, startAt: start, periodMs: 1000, graceMs: 500 });
  assert.equal(nextDueDate(lease, start), start + 1000);
  assert.equal(payLease(lease, { now: start }).reason, 'not-due');
  assert.equal(periodsDue(lease, start + 2500), 2);
  assert.deepEqual(overduePeriods(lease, start + 2500), [1, 2]);

  const first = payLease(lease, { now: start + 1000 });
  assert.equal(first.ok, true);
  assert.equal(first.amount, 100);
  assert.equal(payLease(first.lease, { now: start + 1000, period: 1 }).reason, 'already-paid');
  assert.equal(leaseStatus(first.lease, start + 1000).status, 'current');

  const late = leaseStatus(lease, start + 1000 + 500 + 1);
  assert.equal(late.status, 'delinquent');
  assert.equal(late.overdue.length, 1);

  const inGrace = leaseStatus(lease, start + 1200);
  assert.equal(inGrace.status, 'grace');

  const noDue = payLease(lease, { now: start + 500, period: 5 });
  assert.equal(noDue.reason, 'not-due');
});

check('business/leases: settling multiple periods and terminating', () => {
  const start = 0;
  const lease = createLease({ id: 'lease-2', amount: 50, startAt: start, periodMs: 1000, graceMs: 0, penaltyRate: 0 });
  const wallet = createWallet({ balance: 120 });
  const settled = settleLease(lease, { now: 3000, wallet });
  assert.equal(settled.paid.length, 2);
  assert.equal(settled.spent, 100);
  assert.equal(settled.wallet.balance, 20);
  assert.equal(settled.blockedBy, 50);
  assert.equal(settled.lease.paidPeriods.length, 2);

  const schedule = leaseSchedule(settled.lease, { now: 3000, count: 2 });
  assert.equal(schedule[0].period, 3);
  assert.equal(schedule[0].status, 'due');

  const ended = terminateLease(settled.lease, { now: 4000 });
  assert.equal(ended.active, false);
  assert.equal(payLease(ended, { now: 9000 }).reason, 'lease-inactive');
});

// --------------------------------------------------------------- ownership --
check('business/ownership: 75% threshold, price and purchase', () => {
  const stations = createStations(stationTypes);
  const partial = stations.map((station, index) => ({ ...station, units: index < 2 ? 1 : 0 }));
  assert.equal(stationProgress(partial).ratio, 0.5);
  assert.equal(stationProgress(partial).eligible, false);

  const eligible = stations.map((station, index) => ({ ...station, units: index < 3 ? 1 : 0 }));
  const progress = stationProgress(eligible);
  assert.equal(progress.ratio, 0.75);
  assert.equal(progress.eligible, true);

  const lease = createLease({ id: 'lease-3', amount: 100, startAt: 0, periodMs: 1000 });
  const price = buyoutPrice({ lease, stations: eligible, districtTier: 1 });
  assert.ok(price > 0);
  assert.equal(price, Math.round(100 * 12 * 1.75 * (1 + 1 ** 1.35 / 10)));

  const building = { id: 'b1', name: 'Burger Bar', lease, stations: eligible, owned: false, districtTier: 1 };
  const wallet = createWallet({ balance: price });
  const bought = purchaseBuilding(building, { wallet, now: 10_000 });
  assert.equal(bought.ok, true);
  assert.equal(bought.building.owned, true);
  assert.equal(bought.building.lease.active, false);
  assert.equal(bought.wallet.balance, 0);
  assert.equal(purchaseBuilding(bought.building, { wallet: bought.wallet, now: 20_000 }).reason, 'already-owned');
  assert.equal(projectedLeaseSavings(bought.building, { periods: 52 }), 0);
  assert.equal(projectedLeaseSavings(building, { periods: 52 }), 5200);
});

check('business/ownership: buyout blocked below the threshold', () => {
  const stations = createStations(stationTypes).map((station, index) => ({ ...station, units: index < 1 ? 1 : 0 }));
  const lease = createLease({ id: 'lease-4', amount: 100, startAt: 0 });
  const evaluation = evaluateBuyout({ id: 'b2', stations, lease, districtTier: 2 });
  assert.equal(evaluation.eligible, false);
  assert.equal(evaluation.reason, 'station-threshold-not-met');
  assert.ok(evaluation.price > 0);
});

// ---------------------------------------------------------------- workers --
check('workers: bonuses, duplicates, levelling and assignment', () => {
  let roster = createRoster({ slots: 2 });
  const worker = { id: 'w1', name: 'Line Cook', rarity: 'rare' };
  const first = addWorkerToRoster(roster, worker);
  roster = first.roster;
  assert.equal(first.duplicate, false);
  assert.equal(roster.workers.w1.level, 1);

  const second = addWorkerToRoster(roster, worker);
  assert.equal(second.duplicate, true);
  assert.equal(second.worker.copies, 2);
  assert.ok(second.reward.amount > 0);

  near(workerBonus(roster.workers.w1, { levelBonusStep: 0.1 }), 0.2, 1e-9);
  const assigned = assignWorker(roster, 'w1', 0);
  assert.equal(assigned.ok, true);
  assert.equal(assignWorker(assigned.roster, 'w1', 0).ok, true, 'reassigning to the same slot is a no-op success');
  assert.equal(assignWorker(assigned.roster, 'w1', 5).reason, 'invalid-slot');
  near(assignedBonus(assigned.roster).total, 0.2, 1e-9);
  const cleared = unassignSlot(assigned.roster, 0);
  assert.equal(cleared.ok, true);
  assert.equal(cleared.roster.slots[0], null);

  const wallet = createWallet({ balance: 10_000 });
  const levelled = levelUpWorker(roster.workers.w1, { wallet });
  assert.equal(levelled.ok, true);
  assert.equal(levelled.worker.level, 2);
  assert.equal(levelled.wallet.balance, 10_000 - levelled.cost);

  const maxed = { ...roster.workers.w1, level: 15 };
  assert.equal(levelUpWorker(maxed, { wallet }).reason, 'max-level');
  assert.equal(upgradeCostFor(maxed), Infinity);
  assert.ok(duplicateReward('legendary').amount > duplicateReward('common').amount);
});

check('workers: duplicate merging and bonus scaling', () => {
  const worker = createWorkerInstance({ id: 'w2', rarity: 'epic' }, { copies: 7, level: 1 });
  const merged = mergeDuplicates(worker, { copiesPerLevel: 3 });
  assert.equal(merged.levelsGained, 2);
  assert.equal(merged.worker.copies, 1);
  assert.equal(merged.worker.level, 3);
  near(workerBonus(merged.worker), 0.35 * 1.2, 1e-9);
});

// ------------------------------------------------------------------ draws --
check('workers/draws: odds validation and probability table', () => {
  assert.throws(() => normalizeOdds([]), /empty/);
  assert.throws(() => normalizeOdds([{ id: 'a', weight: 1 }, { id: 'a', weight: 2 }]), /duplicate/);
  assert.throws(() => normalizeOdds([{ id: 'a', weight: 0 }]), /positive weight/);
  const odds = normalizeOdds(DEFAULT_CONFIG.workers.rarities.map((rarity) => ({ id: rarity.id, weight: rarity.weight })));
  const table = baseProbabilityTable(odds);
  near(table.reduce((sum, entry) => sum + entry.probability, 0), 1, 1e-9);
  near(table.find((entry) => entry.id === 'common').percent, 55, 1e-9);
  assert.equal(table.find((entry) => entry.id === 'legendary').oneIn, 50);
});

const pool = defineDrawPool({
  id: 'staff',
  cost: 100,
  entries: [
    { id: 'barista', name: 'Barista', rarity: 'common' },
    { id: 'cook', name: 'Cook', rarity: 'common' },
    { id: 'supervisor', name: 'Supervisor', rarity: 'uncommon' },
    { id: 'manager', name: 'Manager', rarity: 'rare' },
    { id: 'chef', name: 'Chef', rarity: 'epic' },
    { id: 'legend', name: 'Legend', rarity: 'legendary' },
  ],
});

check('workers/draws: single, 10x and premium modes with guarantees', () => {
  const rng = createRng(42);
  const single = draw({ pool, mode: 'single', roster: createRoster({ slots: 0 }), rng });
  assert.equal(single.results.length, 1);
  assert.equal(single.cost, 100);
  assert.ok(single.results[0].rarity);

  const ten = tenDraw({ pool, roster: createRoster({ slots: 0 }), rng });
  assert.equal(ten.results.length, 10);
  assert.equal(ten.cost, 900);
  const ranks = DEFAULT_CONFIG.workers.rarities.map((rarity) => rarity.id);
  assert.ok(ten.results.some((result) => ranks.indexOf(result.rarity) >= 2), '10x guarantees at least one rare+');

  const premium = premiumDraw({ pool, roster: createRoster({ slots: 0 }), rng });
  assert.equal(premium.results.length, 5);
  assert.equal(premium.cost, 800);
  assert.ok(premium.results.some((result) => ranks.indexOf(result.rarity) >= 3), 'premium guarantees at least one epic+');
  assert.equal(drawCost(pool, 'ten'), 900);
  assert.equal(drawCost(pool, 'premium'), 800);
});

check('workers/draws: pity ramps, forces and resets', () => {
  const pityState = createPityState('staff', { pityConfig: { ...DEFAULT_CONFIG.draws.pity, softStart: 2, hardPity: 4, increment: 0.5 } });
  const base = pool.odds;
  const fresh = adjustOdds(base, pityState);
  assert.equal(fresh.multiplier, 1);

  const softState = { ...pityState, drawsSinceTarget: 2 };
  const soft = adjustOdds(base, softState);
  assert.ok(soft.multiplier > 1);
  assert.ok(soft.odds.find((entry) => entry.id === 'legendary').weight > base.find((entry) => entry.id === 'legendary').weight);

  const hardState = { ...pityState, drawsSinceTarget: 3 };
  const hard = adjustOdds(base, hardState);
  assert.equal(hard.forced, true);
  assert.equal(hard.odds.find((entry) => entry.id === 'legendary').weight, 1);

  const reset = recordOutcome(hardState, 'legendary');
  assert.equal(reset.drawsSinceTarget, 0);
  const advanced = recordOutcome(hardState, 'common');
  assert.equal(advanced.drawsSinceTarget, 4);
  assert.equal(pityProgress(advanced, { ...DEFAULT_CONFIG.draws.pity, hardPity: 4 }).untilHard, 0);

  const table = probabilityTable(base, softState);
  near(table.entries.reduce((sum, entry) => sum + entry.probability, 0), 1, 1e-9);
});

check('workers/draws: duplicates convert to rewards and roster grows', () => {
  const rng = createRng(7);
  const first = draw({ pool, mode: 'ten', roster: createRoster({ slots: 0 }), rng });
  const second = draw({ pool, mode: 'ten', roster: first.roster, rng });
  assert.ok(second.results.some((result) => result.duplicate), 'a repeated worker is flagged as a duplicate');
  assert.ok(second.rewards.length > 0);
  assert.ok(Object.keys(second.roster.workers).length <= 6);

  const simulation = simulateDraws({ pool, mode: 'single', iterations: 200 });
  assert.equal(simulation.draws, 200);
  near(Object.values(simulation.rarityRates).reduce((sum, rate) => sum + rate, 0), 1, 1e-9);
});

// -------------------------------------------------------------- districts --
check('progression/districts: 7-district ladder and escalating costs', () => {
  const ladder = generateLadder({ count: 7 });
  assert.equal(ladder.length, 7);
  assert.ok(ladder[0].unlockCost < ladder[6].unlockCost);
  assert.ok(ladder[0].requirements.businesses < ladder[6].requirements.businesses);
  assert.equal(ladder[0].requirements.businesses, 2);
  assert.equal(unlockCostFor(0), DEFAULT_CONFIG.districts.unlockCostBase);
  assert.equal(defaultRequirements(0).ownedBuildings, 0);

  const early = evaluateRequirements(ladder[0], { businesses: 2, incomePerSecond: 0, stations: 2, ownedBuildings: 0 });
  assert.equal(early.met, false);
  assert.deepEqual(early.missing, ['incomePerSecond']);

  const wallet = createWallet({ balance: ladder[0].unlockCost });
  const unlocked = unlockDistrict(ladder[0], { businesses: 5, incomePerSecond: 5000, stations: 10, ownedBuildings: 0 }, { wallet, now: 1 });
  assert.equal(unlocked.ok, true);
  assert.equal(unlocked.state.unlockedDistricts[0], ladder[0].id);
  assert.equal(unlocked.wallet.balance, 0);
  assert.equal(unlockDistrict(ladder[0], unlocked.state, {}).reason, 'already-unlocked');

  const progress = districtProgress(ladder, unlocked.state);
  assert.equal(progress.unlocked, 1);
  assert.equal(progress.next.id, ladder[1].id);

  const poor = unlockDistrict(ladder[1], { businesses: 999, incomePerSecond: 1e9, stations: 999, ownedBuildings: 9 }, { wallet: createWallet({ balance: 0 }) });
  assert.equal(poor.reason, 'insufficient-funds');
});

// ------------------------------------------------------------------- idle --
check('idle/income: per-second computation and duplicate-safe accrual', () => {
  const building = {
    id: 'b1',
    name: 'Burger Bar',
    stations: createStations(stationTypes).map((station, index) => ({ ...station, units: index < 2 ? 2 : 0 })),
    types: stationTypes,
    ratePerProductivity: 1,
  };
  const income = computeIncomePerSecond([building], { workerBonus: 0.5 });
  near(income.total, (1 * 2 + 5 * 2) * 1.5, 1e-9);
  assert.equal(incomeForDuration(10, 1500), 15);

  const state = createIdleState({ lastAccruedAt: 0 });
  const wallet = createWallet({ balance: 0 });
  const accrued = accrueIncome({ state, wallet, perSecond: 10, now: 5_000, config: createConfig({ idle: { maxCatchUpMs: 100_000 } }) });
  assert.equal(accrued.ok, true);
  assert.equal(accrued.earned, 50);
  assert.equal(accrued.wallet.balance, 50);
  const replay = accrueIncome({ state: accrued.state, wallet: accrued.wallet, perSecond: 10, now: 5_000 });
  assert.equal(replay.ok, false);
  assert.equal(replay.reason, 'no-elapsed-time');
  assert.equal(replay.wallet.balance, 50);

  assert.equal(timeToAfford(100, 10).seconds, 10);
  assert.equal(timeToAfford(100, 0).affordable, false);
});

// --------------------------------------------------------------- offline --
check('idle/offline-income: cap, efficiency and one-claim guard', () => {
  const hour = 60 * 60 * 1000;
  const config = createConfig();
  const report = computeOfflineIncome({ perSecond: 10, lastSeenAt: 0, now: 20 * hour, config });
  assert.equal(report.elapsedMs, 20 * hour);
  assert.equal(report.capped, true);
  assert.equal(report.creditedMs, 8 * hour);
  assert.equal(report.gross, 10 * 8 * 3600);
  assert.equal(report.amount, Math.floor(10 * 8 * 3600 * 0.5));
  assert.equal(computeOfflineIncome({ perSecond: 10, lastSeenAt: 0, now: 30_000, config }).willPay, false);

  const state = { lastAccruedAt: 0, lastSeenAt: 0 };
  const wallet = createWallet({ balance: 0 });
  const claimed = applyOfflineIncome({ state, wallet, perSecond: 10, now: 4 * hour, config });
  assert.equal(claimed.ok, true);
  assert.equal(claimed.state.lastAccruedAt, 4 * hour);
  assert.equal(claimed.wallet.balance, Math.floor(10 * 4 * 3600 * 0.5));

  const replay = applyOfflineIncome({ state: claimed.state, wallet: claimed.wallet, perSecond: 10, now: 4 * hour, config });
  assert.equal(replay.ok, false, 'claiming twice at the same instant must pay nothing');
  assert.equal(replay.wallet.balance, claimed.wallet.balance);
  assert.equal(formatRange(3 * 60 * 60 * 1000 + 12 * 60 * 1000), '3h 12m');
});

check('idle/offline-income: online time is never counted twice', () => {
  const config = createConfig();
  const state = { lastAccruedAt: 5000, lastSeenAt: 1000 };
  const report = computeOfflineIncome({ perSecond: 1, lastAccruedAt: state.lastAccruedAt, lastSeenAt: state.lastSeenAt, now: 10_000, config });
  assert.equal(report.elapsedMs, 5000, 'window starts at the later timestamp');
});

// ------------------------------------------------------------------- save --
check('save/save: envelope, checksum and validation', () => {
  const save = createSave({ wallet: { balance: 10 }, lastSeenAt: 1000 }, { now: 2000 });
  assert.equal(save.version, SAVE_VERSION);
  assert.equal(save.savedAt, 2000);
  assert.equal(validateSave(save).ok, true);

  const tampered = { ...save, data: { ...save.data, wallet: { balance: 999 } } };
  const invalid = validateSave(tampered);
  assert.equal(invalid.ok, false);
  assert.ok(invalid.errors.includes('checksum-mismatch'));

  assert.equal(validateSave({}).ok, false);
  const parsed = deserializeSave(serializeSave(save));
  assert.equal(parsed.checksum, save.checksum);
  assert.equal(deserializeSave('not json'), null);
});

check('save/save: v1 migration', () => {
  const legacy = { version: 1, savedAt: 1000, data: { cash: 500, lastSave: 900 } };
  legacy.checksum = computeChecksum(legacy.data);
  const migrated = migrateSave(legacy);
  assert.equal(migrated.ok, true);
  assert.equal(migrated.migrated, true);
  assert.equal(migrated.save.version, SAVE_VERSION);
  assert.equal(migrated.save.data.wallet.balance, 500);
  assert.equal(migrated.save.data.lastSeenAt, 900);
  assert.equal(migrated.save.meta.migratedFrom, 1);
  assert.equal(validateSave(migrated.save).ok, true);

  const future = migrateSave({ ...legacy, version: SAVE_VERSION + 5 });
  assert.equal(future.reason, 'newer-save');
  assert.equal(typeof MIGRATIONS[1], 'function');
});

check('save/save: storage round trip and duplicate-save guard', () => {
  const storage = createStorageAdapter(createMemoryStorage());
  const state = { wallet: { balance: 42 }, lastSeenAt: 1000 };
  const written = saveGame({ storage, key: 'test-save', state, now: 2000 });
  assert.equal(written.ok, true);
  assert.equal(hasSave({ storage, key: 'test-save' }), true);

  const loaded = loadGame({ storage, key: 'test-save', now: 5000 });
  assert.equal(loaded.ok, true);
  assert.equal(loaded.state.wallet.balance, 42);
  assert.equal(loaded.offlineWindow.elapsedMs, 3000);

  const skipped = saveIfChanged({ storage, key: 'test-save', state: loaded.state, now: 6000 });
  assert.equal(skipped.skipped, true);
  const changed = saveIfChanged({ storage, key: 'test-save', state: { ...loaded.state, lastSeenAt: 7000 }, now: 8000 });
  assert.equal(changed.skipped, false);

  assert.equal(clearSave({ storage, key: 'test-save' }), true);
  assert.equal(loadGame({ storage, key: 'test-save' }).reason, 'no-save');
});

console.log(`\n${checks} systems passed (${checks} checks). Toolkit validated.`);
