/**
 * Workers: definitions, rarity bonuses, assignment, levelling and duplicates.
 *
 * A worker *definition* is static content (`{id, name, rarity}`). A worker
 * *instance* is what the player owns: level, copies and an assignment slot.
 * Rarity tuning (bonus per level, max level, upgrade cost) comes from config,
 * so a game can rebalance without touching this module.
 */

import { DEFAULT_CONFIG, findRarity } from '../config.js';
import { exponentialCost } from '../economy/scaling.js';

/** Validate and normalise a worker definition. */
export function defineWorker(def = {}) {
  if (!def.id) throw new Error('worker requires an id');
  return Object.freeze({
    id: String(def.id),
    name: def.name ?? String(def.id),
    rarity: def.rarity ?? 'common',
    description: def.description ?? '',
    tags: [...(def.tags ?? [])],
  });
}

/** Rarity definition for a worker, falling back to the first configured rarity. */
export function rarityOf(worker, rarities = DEFAULT_CONFIG.workers.rarities) {
  return findRarity(worker?.rarity, rarities) ?? rarities[0];
}

/** Maximum level for a worker's rarity. */
export function maxLevel(worker, rarities = DEFAULT_CONFIG.workers.rarities) {
  return rarityOf(worker, rarities).maxLevel;
}

/**
 * Productivity bonus a worker contributes.
 * Compounding per level: bonus * (1 + levelBonusStep * (level - 1)).
 */
export function workerBonus(worker, options = {}) {
  const rarities = options.rarities ?? DEFAULT_CONFIG.workers.rarities;
  const levelBonusStep = options.levelBonusStep ?? DEFAULT_CONFIG.workers.levelBonusStep;
  const rarity = rarityOf(worker, rarities);
  const level = Math.max(1, Math.min(worker.level ?? 1, rarity.maxLevel));
  return rarity.bonus * (1 + levelBonusStep * (level - 1));
}

/** Total bonus from every worker assigned to a business. */
export function assignedBonus(roster, options = {}) {
  const rarities = options.rarities ?? DEFAULT_CONFIG.workers.rarities;
  const assigned = (roster.slots ?? []).filter(Boolean);
  const total = assigned.reduce((sum, workerId) => {
    const worker = roster.workers?.[workerId];
    return worker ? sum + workerBonus(worker, { ...options, rarities }) : sum;
  }, 0);
  return {
    total,
    workers: assigned.map((workerId) => ({
      id: workerId,
      bonus: workerBonus(roster.workers[workerId], { ...options, rarities }),
      level: roster.workers[workerId].level,
    })),
  };
}

/** Create an empty roster. `slots` is the number of assignment slots available. */
export function createRoster({ slots = DEFAULT_CONFIG.workers.defaultSlots, workers = {} } = {}) {
  return {
    workers: { ...workers },
    slots: Array.from({ length: Math.max(0, slots) }, () => null),
  };
}

/** Create a worker instance for a definition. */
export function createWorkerInstance(worker, overrides = {}) {
  return {
    id: worker.id,
    rarity: worker.rarity,
    level: Math.max(1, Math.floor(Number(overrides.level ?? 1) || 1)),
    copies: Math.max(1, Math.floor(Number(overrides.copies ?? 1) || 1)),
    assignedTo: overrides.assignedTo ?? null,
    acquiredAt: overrides.acquiredAt ?? Date.now(),
  };
}

/** Upgrade cost for the next level of a worker. */
export function upgradeCostFor(worker, options = {}) {
  const rarities = options.rarities ?? DEFAULT_CONFIG.workers.rarities;
  const config = options.config ?? DEFAULT_CONFIG;
  const rarity = rarityOf(worker, rarities);
  if (worker.level >= rarity.maxLevel) return Infinity;
  return exponentialCost({
    base: rarity.upgradeCostBase,
    growth: rarity.upgradeCostGrowth,
    owned: Math.max(0, worker.level - 1),
    rounding: config.business.rounding,
    minCost: config.business.minCost,
  });
}

/**
 * Level a worker up by one, paying from an optional wallet.
 * Returns a new worker instance; duplicate copies are not consumed.
 */
export function levelUpWorker(worker, { wallet, rarities = DEFAULT_CONFIG.workers.rarities, config = DEFAULT_CONFIG } = {}) {
  const rarity = rarityOf(worker, rarities);
  if (worker.level >= rarity.maxLevel) return { ok: false, reason: 'max-level', worker, wallet };

  const cost = upgradeCostFor(worker, { rarities, config });
  if (wallet && wallet.balance < cost) return { ok: false, reason: 'insufficient-funds', worker, wallet, cost };

  return {
    ok: true,
    worker: { ...worker, level: worker.level + 1 },
    wallet: wallet ? { ...wallet, balance: wallet.balance - cost } : wallet,
    cost,
    level: worker.level + 1,
  };
}

/**
 * Cash value of a duplicate draw. Defaults to a fraction of the rarity's first
 * upgrade cost, so duplicates stay useful without out-earning new workers.
 */
export function duplicateReward(rarityId, options = {}) {
  const rarities = options.rarities ?? DEFAULT_CONFIG.workers.rarities;
  const config = options.config ?? DEFAULT_CONFIG;
  const rarity = findRarity(rarityId, rarities) ?? rarities[0];
  return {
    rarity: rarity.id,
    currency: options.currency ?? config.economy.currency.code,
    amount: Math.max(1, Math.round(rarity.upgradeCostBase * config.workers.duplicateRefundRatio)),
    shards: 1,
  };
}

/**
 * Add a drawn worker to the roster.
 * - new worker: stored at level 1 with one copy
 * - duplicate: copies increment, a duplicate reward is returned and (by
 *   default) nothing else changes
 */
export function addWorkerToRoster(roster, worker, options = {}) {
  const existing = roster.workers?.[worker.id];
  if (existing) {
    const nextWorker = { ...existing, copies: existing.copies + 1 };
    return {
      roster: { ...roster, workers: { ...roster.workers, [worker.id]: nextWorker } },
      duplicate: true,
      worker: nextWorker,
      reward: duplicateReward(worker.rarity, options),
    };
  }

  const instance = createWorkerInstance(worker, options.instance);
  return {
    roster: { ...roster, workers: { ...roster.workers, [worker.id]: instance } },
    duplicate: false,
    worker: instance,
    reward: null,
  };
}

/** Merge duplicate copies into levels: `copiesPerLevel` copies buys one level. */
export function mergeDuplicates(worker, { copiesPerLevel = 3, rarities = DEFAULT_CONFIG.workers.rarities } = {}) {
  const rarity = rarityOf(worker, rarities);
  const usable = Math.max(0, worker.copies - 1);
  const levelsGained = Math.min(rarity.maxLevel - worker.level, Math.floor(usable / copiesPerLevel));
  const copiesSpent = levelsGained * copiesPerLevel;
  return {
    worker: { ...worker, level: worker.level + levelsGained, copies: worker.copies - copiesSpent },
    levelsGained,
    copiesSpent,
  };
}

/**
 * Assign a worker to a slot.
 *
 * Rules: the worker must exist, the slot must be inside capacity and empty,
 * and a worker already assigned elsewhere is moved (it keeps one slot only).
 */
export function assignWorker(roster, workerId, slotIndex) {
  const worker = roster.workers?.[workerId];
  if (!worker) return { ok: false, reason: 'unknown-worker', roster };
  const slot = Math.floor(Number(slotIndex));
  if (!Number.isInteger(slot) || slot < 0 || slot >= roster.slots.length) return { ok: false, reason: 'invalid-slot', roster };

  const occupant = roster.slots[slot];
  if (occupant && occupant !== workerId) return { ok: false, reason: 'slot-occupied', roster, occupant };

  const slots = roster.slots.map((current, index) => {
    if (index === slot) return workerId;
    return current === workerId ? null : current;
  });

  return {
    ok: true,
    roster: {
      ...roster,
      slots,
      workers: { ...roster.workers, [workerId]: { ...worker, assignedTo: slot } },
    },
  };
}

/** Remove whatever is in a slot and clear the worker's assignment. */
export function unassignSlot(roster, slotIndex) {
  const slot = Math.floor(Number(slotIndex));
  const workerId = roster.slots?.[slot];
  if (!workerId) return { ok: false, reason: 'slot-empty', roster };
  return {
    ok: true,
    workerId,
    roster: {
      ...roster,
      slots: roster.slots.map((current, index) => (index === slot ? null : current)),
      workers: { ...roster.workers, [workerId]: { ...roster.workers[workerId], assignedTo: null } },
    },
  };
}

/** Add an assignment slot (e.g. after buying a business upgrade). */
export function addSlot(roster) {
  return { ...roster, slots: [...roster.slots, null] };
}

/** Unassigned workers, for the roster UI. */
export function unassignedWorkers(roster) {
  return Object.values(roster.workers ?? {}).filter((worker) => worker.assignedTo === null);
}

/** Reset a roster (new game / prestige). */
export function resetRoster({ slots = DEFAULT_CONFIG.workers.defaultSlots } = {}) {
  return createRoster({ slots });
}
