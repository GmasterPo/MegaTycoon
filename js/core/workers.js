/**
 * Workers: draws, inventory, assignment and levelling.
 *
 * The roll itself is the toolkit's engine (`pity.adjustOdds` → `draws.rollRarity`
 * → `pity.recordOutcome`) with this game's six-rarity odds. Toolkit pity covers
 * Legendary; an extra guaranteed-Epic counter (30 draws) is layered on top.
 * Duplicate characters convert into fragments instead of new workers.
 */

import {
  defineDrawPool,
  draw as toolkitDraw,
  normalizeOdds,
  baseProbabilityTable,
} from '../../game-dev/tycoon-toolkit/src/workers/draws.js';
import { pityProgress, rarityRank } from '../../game-dev/tycoon-toolkit/src/workers/pity.js';
import { workerBonus } from '../../game-dev/tycoon-toolkit/src/workers/worker-progression.js';
import {
  CHARACTER_GROUPS,
  CHARACTER_BY_ID,
  DISTRICT_BY_ID,
  GAME,
  PITY,
  RARITIES,
  RARITY_BY_ID,
  STANDARD_ODDS,
  PREMIUM_ODDS,
  TOOLKIT_CONFIG,
  workerName,
} from '../data/config.js';
import { canPay, spendMoney } from './economy.js';
import { incomeOf } from './business.js';

const POOL_CACHE = new Map();

/** Build a draw pool for a currency/cost/odds triple (cached by identity). */
function poolFor(currency, cost, odds, key) {
  if (!POOL_CACHE.has(key)) {
    POOL_CACHE.set(
      key,
      defineDrawPool({
        id: `workers-${key}`,
        name: 'Worker Recruitment',
        cost,
        currency,
        odds: normalizeOdds(odds),
        entries: RARITIES.map((rarity) => ({ id: rarity.id, name: rarity.label, rarity: rarity.id })),
        pity: TOOLKIT_CONFIG.draws.pity,
      }),
    );
  }
  return POOL_CACHE.get(key);
}

/**
 * Cost and currency of a draw mode in the current district. Standard draws
 * spend the district currency; the premium 5× draw spends Gems.
 */
export function drawOffer(state, mode) {
  const district = DISTRICT_BY_ID[state.currentDistrictId] ?? DISTRICT_BY_ID.area1;
  if (mode === 'premium') {
    return {
      mode,
      currency: 'gems',
      cost: GAME.premiumDrawCost,
      draws: 5,
      pool: poolFor('gems', GAME.premiumDrawCost / 5, PREMIUM_ODDS, `premium-${GAME.premiumDrawCost}`),
      available: true,
    };
  }
  const count = mode === 'ten' ? 10 : 1;
  const unit = Math.round(GAME.drawCostPerScale * district.costScale);
  return {
    mode,
    currency: district.currency,
    cost: unit * count,
    draws: count,
    pool: poolFor(district.currency, unit, STANDARD_ODDS, `standard-${district.id}-${unit}`),
    available: true,
  };
}

/** Odds table for display (pity applied). */
export function oddsTable(state, mode = 'single') {
  const offer = drawOffer(state, mode);
  const table = baseProbabilityTable(offer.pool.odds, TOOLKIT_CONFIG.workers.rarities);
  return table.map((row) => ({
    ...row,
    color: RARITY_BY_ID[row.id]?.color ?? '#9fb0c9',
    label: RARITY_BY_ID[row.id]?.label ?? row.id,
  }));
}

/** Pity progress for the Legendary counter (toolkit state). */
export function pityProgressFor(state, mode = 'single') {
  const key = mode === 'premium' ? 'premium' : 'standard';
  const progress = pityProgress(state.pity[key], TOOLKIT_CONFIG.draws.pity);
  return {
    ...progress,
    sinceEpic: state.drawCounters[key].sinceEpic,
    epicAfter: PITY.epicAfter,
  };
}

function pickCharacter(rarityId, random = Math.random) {
  const group = CHARACTER_GROUPS[rarityId] ?? CHARACTER_GROUPS.common;
  return group[Math.floor(random() * group.length) % group.length];
}

/** Create a worker, or convert a duplicate into fragments. */
export function grantWorker(state, rarityId, now = Date.now(), random = Math.random) {
  const character = pickCharacter(rarityId, random);
  const rarity = RARITY_BY_ID[rarityId];
  const existing = state.workers[character.id];

  if (existing) {
    state.fragments += rarity.fragments;
    existing.duplicates = (existing.duplicates ?? 0) + 1;
    return { duplicate: true, worker: existing, fragments: rarity.fragments };
  }

  const worker = {
    id: character.id,
    name: character.name,
    portrait: character.portrait,
    role: character.role,
    rarity: rarityId,
    level: 1,
    duplicates: 0,
    assignedTo: null,
    slot: null,
    acquiredAt: now,
  };
  state.workers[character.id] = worker;
  state.workerOrder.push(character.id);
  return { duplicate: false, worker, fragments: 0 };
}

/**
 * Execute a draw.
 * @returns {{ok: boolean, results?: Array, cost?: number, currency?: string, reason?: string}}
 */
export function drawWorkers(state, mode = 'single', now = Date.now(), random = Math.random) {
  const offer = drawOffer(state, mode);
  if (!offer.available) return { ok: false, reason: 'premium-locked', cost: offer.cost, currency: offer.currency };
  if (!canPay(state, offer.currency, offer.cost)) {
    return { ok: false, reason: 'insufficient-funds', cost: offer.cost, currency: offer.currency };
  }

  const key = mode === 'premium' ? 'premium' : 'standard';
  const toolkitMode = mode === 'premium' ? 'premium' : mode === 'ten' ? 'ten' : 'single';
  const result = toolkitDraw({
    pool: offer.pool,
    mode: toolkitMode,
    roster: { workers: {}, slots: [] },
    pity: state.pity[key],
    rng: { next: random, int: (n) => Math.floor(random() * n) },
    config: TOOLKIT_CONFIG,
  });

  // Guaranteed-Epic counter (in addition to toolkit Legendary pity).
  const results = result.results.map((entry) => ({ ...entry }));
  const epicRank = rarityRank('epic', TOOLKIT_CONFIG.workers.rarities);
  const hasEpic = results.some((entry) => rarityRank(entry.rarity, TOOLKIT_CONFIG.workers.rarities) >= epicRank);
  const counter = state.drawCounters[key];

  if (!hasEpic && counter.sinceEpic + results.length >= PITY.epicAfter) {
    let lowest = 0;
    for (let index = 1; index < results.length; index += 1) {
      if (rarityRank(results[index].rarity, TOOLKIT_CONFIG.workers.rarities) < rarityRank(results[lowest].rarity, TOOLKIT_CONFIG.workers.rarities)) lowest = index;
    }
    results[lowest] = { id: 'epic', name: 'Epic', rarity: 'epic', guaranteed: true };
  }
  const epicAfterDraw = results.some((entry) => rarityRank(entry.rarity, TOOLKIT_CONFIG.workers.rarities) >= epicRank);
  const nextSinceEpic = epicAfterDraw ? 0 : counter.sinceEpic + results.length;

  // Payment happens before any state mutation, so a refused draw cannot
  // advance pity or the guaranteed-Epic counter.
  const paid = spendMoney(state, offer.currency, offer.cost);
  if (!paid.ok) return { ok: false, reason: paid.reason, cost: offer.cost, currency: offer.currency };

  counter.sinceEpic = nextSinceEpic;
  state.pity[key] = result.pity;
  state.stats.draws += 1;

  const granted = results.map((entry) => {
    const outcome = grantWorker(state, entry.rarity, now, random);
    return {
      rarity: entry.rarity,
      color: RARITY_BY_ID[entry.rarity]?.color ?? '#9fb0c9',
      guaranteed: Boolean(entry.guaranteed),
      duplicate: outcome.duplicate,
      fragments: outcome.fragments,
      worker: outcome.worker,
    };
  });

  state.drawHistory.push({
    at: now,
    mode,
    cost: offer.cost,
    currency: offer.currency,
    results: granted.map((entry) => ({ id: entry.worker.id, rarity: entry.rarity, duplicate: entry.duplicate })),
  });
  if (state.drawHistory.length > 20) state.drawHistory.shift();

  return { ok: true, results: granted, cost: offer.cost, currency: offer.currency };
}

/** Flat list of owned workers, strongest first. */
export function roster(state) {
  return state.workerOrder
    .map((id) => state.workers[id])
    .filter(Boolean)
    .sort((a, b) => rarityRank(b.rarity, TOOLKIT_CONFIG.workers.rarities) - rarityRank(a.rarity, TOOLKIT_CONFIG.workers.rarities) || b.level - a.level);
}

/** Workers not assigned to any business. */
export function availableWorkers(state) {
  return roster(state).filter((worker) => !worker.assignedTo);
}

/** Rarity definition of a worker. */
export function workerRarity(worker) {
  return RARITY_BY_ID[worker?.rarity] ?? RARITIES[0];
}

/** Bonus a worker contributes, including level scaling. */
export function workerBonusValue(worker) {
  return workerBonus(worker, {
    rarities: TOOLKIT_CONFIG.workers.rarities,
    levelBonusStep: TOOLKIT_CONFIG.workers.levelBonusStep,
  });
}

/**
 * Fragment cost to raise a worker one level.
 * The exponential is capped so rarity max levels (20 to 75) stay reachable
 * instead of ballooning into millions of fragments at high levels.
 */
export function workerLevelCost(worker) {
  const rank = Math.max(1, RARITIES.findIndex((rarity) => rarity.id === worker.rarity) + 1);
  const growth = Math.min(GAME.workerLevelMultiplierCap, Math.pow(GAME.workerLevelGrowth, worker.level - 1));
  return Math.ceil(GAME.workerLevelBase * growth * (1 + rank * 0.5));
}

/** Level a worker up using fragments. */
export function levelWorker(state, workerId) {
  const worker = state.workers[workerId];
  if (!worker) return { ok: false, reason: 'unknown-worker' };
  const rarity = workerRarity(worker);
  if (worker.level >= rarity.maxLevel) return { ok: false, reason: 'max-level', maxLevel: rarity.maxLevel };
  const cost = workerLevelCost(worker);
  if (state.fragments < cost) return { ok: false, reason: 'insufficient-fragments', cost };
  state.fragments -= cost;
  worker.level += 1;
  return { ok: true, cost, level: worker.level };
}

/** Assign a worker to a business slot (moves it from any previous business). */
export function assignWorker(state, workerId, businessId, slot) {
  const worker = state.workers[workerId];
  const business = state.businesses[businessId];
  if (!worker) return { ok: false, reason: 'unknown-worker' };
  if (!business?.unlocked) return { ok: false, reason: 'business-locked' };
  if (!Number.isInteger(slot) || slot < 0 || slot >= business.slots) return { ok: false, reason: 'invalid-slot' };
  if (business.assignments[slot] && business.assignments[slot] !== workerId) return { ok: false, reason: 'slot-occupied' };

  if (worker.assignedTo && worker.assignedTo !== businessId) {
    const previous = state.businesses[worker.assignedTo];
    if (previous) {
      const index = previous.assignments.indexOf(workerId);
      if (index !== -1) previous.assignments[index] = null;
    }
  }
  if (worker.assignedTo === businessId && worker.slot !== slot) {
    const index = business.assignments.indexOf(workerId);
    if (index !== -1) business.assignments[index] = null;
  }

  business.assignments[slot] = workerId;
  worker.assignedTo = businessId;
  worker.slot = slot;
  return { ok: true };
}

/**
 * Fill the highest-earning open business slots with the strongest free
 * workers. Destroyed or foreclosed buildings are skipped because assigning
 * there would not produce anything.
 */
export function autoAssignBest(state, now = Date.now()) {
  const free = availableWorkers(state).sort((a, b) => workerBonusValue(b) - workerBonusValue(a) || b.level - a.level);
  if (!free.length) return { ok: false, reason: 'no-workers', assigned: [], count: 0 };

  const slots = [];
  for (const business of Object.values(state.businesses)) {
    if (!business.unlocked) continue;
    if (business.destruction?.status === 'destroyed') continue;
    if (business.leaseCrisis?.status === 'foreclosed') continue;
    const open = business.assignments.map((id, index) => (id ? -1 : index)).filter((index) => index >= 0);
    if (!open.length) continue;
    slots.push({ businessId: business.id, open, income: incomeOf(state, business, now) });
  }
  slots.sort((a, b) => b.income - a.income);
  if (!slots.length) return { ok: false, reason: 'no-slots', assigned: [], count: 0 };

  const assigned = [];
  for (const worker of free) {
    const slot = slots.find((entry) => entry.open.length);
    if (!slot) break;
    const index = slot.open.shift();
    const result = assignWorker(state, worker.id, slot.businessId, index);
    if (result.ok) assigned.push({ workerId: worker.id, businessId: slot.businessId, slot: index });
  }
  return { ok: assigned.length > 0, assigned, count: assigned.length, remaining: free.length - assigned.length };
}

/** Remove a worker from its business. */
export function unassignWorker(state, workerId) {
  const worker = state.workers[workerId];
  if (!worker?.assignedTo) return { ok: false, reason: 'not-assigned' };
  const business = state.businesses[worker.assignedTo];
  if (business) {
    const index = business.assignments.indexOf(workerId);
    if (index !== -1) business.assignments[index] = null;
  }
  worker.assignedTo = null;
  worker.slot = null;
  return { ok: true };
}

/** Workers assigned to a business, in slot order. */
export function businessWorkers(state, businessId) {
  const business = state.businesses[businessId];
  if (!business) return [];
  return business.assignments.map((id) => (id ? state.workers[id] : null));
}

/** Total bonus of a business's team, for display. */
export function businessTeamBonus(state, businessId) {
  return businessWorkers(state, businessId).reduce((sum, worker) => (worker ? sum + workerBonusValue(worker) : sum), 0);
}

/** Character catalogue entry (name/portrait/role) for a worker id. */
export function characterOf(worker) {
  return CHARACTER_BY_ID[worker.id] ?? { name: worker.name, portrait: worker.portrait, role: worker.role };
}

export { workerName };
