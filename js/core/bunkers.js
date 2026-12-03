/**
 * Crisis Bunker challenge engine.
 *
 * Two fixed 15-building bunkers are endgame challenges gated at prestige 15 and
 * 25. Challenge progress is global (persists across city switches, prestige and
 * reloads) and uses the in-game calendar for the two-month deadline. Failure
 * resets the challenge buildings, but permanent shop upgrades survive.
 */

import { BUNKERS, BUNKER_CHALLENGE_MS, BUNKER_COOLDOWN_MS } from '../data/bunkers.js';
import { addMoney, balanceOf } from './economy.js';
import { prestigeIncomeFactor } from './meta.js';

const BUNKER_IDS = ['alpha', 'omega'];
const COMPLETE = 'completed';

function freshBuildings(def) {
  return def.buildings.map((building) => ({
    id: building.id,
    owned: false,
    level: 0,
    purchasedAt: null,
    totalEarned: 0,
  }));
}

function shopLevel(bunker, upgradeId) {
  return Math.max(0, Number(bunker?.shop?.[upgradeId]) || 0);
}

/** Permanent shop multiplier for one currency (or the active city currency). */
export function bunkerCurrencyMultiplier(state, currency) {
  if (!state?.bunkers) return 1;
  let bonus = 0;
  for (const id of BUNKER_IDS) {
    const bunker = state.bunkers[id];
    const def = BUNKERS[id];
    if (!bunker) continue;
    for (const upgrade of def.shop) {
      if (upgrade.target === 'offline' || upgrade.target === 'bunker') continue;
      if (upgrade.target !== 'all' && upgrade.target !== 'city' && upgrade.target !== currency) continue;
      bonus += shopLevel(bunker, upgrade.id) * upgrade.bonusPerLevel;
    }
  }
  return 1 + Math.min(1.5, bonus);
}

export function bunkerOfflineMultiplier(state) {
  if (!state?.bunkers) return 1;
  let bonus = 0;
  for (const id of BUNKER_IDS) {
    const bunker = state.bunkers[id];
    if (!bunker) continue;
    for (const upgrade of BUNKERS[id].shop) {
      if (upgrade.target === 'offline') bonus += shopLevel(bunker, upgrade.id) * upgrade.bonusPerLevel;
    }
  }
  return 1 + Math.min(0.75, bonus);
}

function bunkerProductionMultiplier(state) {
  if (!state?.bunkers) return 1;
  let bonus = 0;
  for (const id of BUNKER_IDS) {
    const bunker = state.bunkers[id];
    if (!bunker) continue;
    for (const upgrade of BUNKERS[id].shop) {
      if (upgrade.target === 'bunker') bonus += shopLevel(bunker, upgrade.id) * upgrade.bonusPerLevel;
    }
  }
  return 1 + Math.min(1, bonus);
}

export function buildingIncome(building, def) {
  if (!building?.owned || building.level <= 0) return 0;
  const growth = 1 + 0.22 * (building.level - 1);
  return def.baseIncome * growth;
}

export function bunkerRate(state, id) {
  const def = BUNKERS[id];
  const bunker = state.bunkers?.[id];
  if (!bunker) return 0;
  const base = bunker.buildings.reduce((sum, building, index) => sum + buildingIncome(building, def.buildings[index]), 0);
  return base * prestigeIncomeFactor(state) * bunkerProductionMultiplier(state);
}

export function buildingCost(bunker, def, index) {
  const building = bunker.buildings[index];
  const level = Math.max(0, building?.level ?? 0);
  return Math.max(1, Math.round(def.baseCost * Math.pow(def.costGrowth, level)));
}

export function bunkerProgress(state, id) {
  const def = BUNKERS[id];
  const bunker = state.bunkers?.[id];
  if (!bunker) return { done: 0, total: def.buildings.length, percent: 0, allComplete: false };
  const done = bunker.buildings.filter((building, index) => building.owned && building.level >= def.buildings[index].maxLevel).length;
  return {
    done,
    total: def.buildings.length,
    percent: done / def.buildings.length,
    allComplete: done === def.buildings.length,
  };
}

export function bunkerInfo(state, id, now = Date.now()) {
  const def = BUNKERS[id];
  const bunker = state.bunkers?.[id];
  if (!def || !bunker) return null;
  const progress = bunkerProgress(state, id);
  const prestigeLevel = state.world?.prestigeLevel ?? 0;
  const unlocked = prestigeLevel >= def.prestigeRequirement;
  const cooldownMs = Math.max(0, (Number(bunker.cooldownEndsAt) || 0) - now);
  const remainingMs = bunker.status === 'active' ? Math.max(0, (Number(bunker.challengeEndsAt) || 0) - now) : 0;
  const nextClaimAt = Number(bunker.reward?.nextClaimAt) || 0;
  return {
    def,
    bunker,
    unlocked,
    hidden: !unlocked,
    status: unlocked ? bunker.status : 'locked',
    progress,
    remainingMs,
    cooldownMs,
    canEnter: unlocked && bunker.status !== COMPLETE && cooldownMs <= 0,
    canClaim: Boolean(bunker.reward?.entitlement) && nextClaimAt <= now && bunker.status === COMPLETE,
    claimCooldownMs: Math.max(0, nextClaimAt - now),
    rate: bunkerRate(state, id),
    balance: bunker.balance,
    shopCurrency: def.shopCurrency,
    shopVisible: unlocked,
  };
}

/** Unlock bunkers when the prestige gate is reached. */
export function syncBunkerUnlocks(state, now = Date.now()) {
  const level = state.world?.prestigeLevel ?? 0;
  const unlocked = [];
  for (const id of BUNKER_IDS) {
    const def = BUNKERS[id];
    const bunker = state.bunkers?.[id];
    if (!bunker || bunker.unlocked || level < def.prestigeRequirement) continue;
    bunker.unlocked = true;
    bunker.unlockedAt = now;
    if (bunker.status === 'locked' || !bunker.status) bunker.status = 'ready';
    unlocked.push(def);
  }
  return unlocked;
}

function resetChallenge(bunker) {
  const def = BUNKERS[bunker.id];
  bunker.buildings = freshBuildings(def);
  bunker.balance = 0;
  bunker.lastTickAt = null;
  bunker.challengeStartedAt = null;
  bunker.challengeEndsAt = null;
}

export function startBunker(state, id, now = Date.now()) {
  const info = bunkerInfo(state, id, now);
  if (!info) return { ok: false, reason: 'unknown-bunker' };
  if (!info.unlocked) return { ok: false, reason: 'bunker-locked', requirement: info.def.prestigeRequirement };
  if (info.status === COMPLETE) return { ok: true, completed: true, info };
  if (info.cooldownMs > 0) return { ok: false, reason: 'cooldown', until: info.bunker.cooldownEndsAt, info };
  if (info.status === 'active') return { ok: true, active: true, info };

  const bunker = info.bunker;
  resetChallenge(bunker);
  bunker.status = 'active';
  bunker.challengeStartedAt = now;
  bunker.challengeEndsAt = now + BUNKER_CHALLENGE_MS;
  bunker.lastTickAt = now;
  bunker.attempts += 1;
  bunker.lastAttemptAt = now;
  bunker.balance = Math.round(1200 * (1 + (state.world?.prestigeLevel ?? 0) * 0.08));
  bunker.bannerSeen = false;
  return { ok: true, started: true, info: bunkerInfo(state, id, now) };
}

/** Settle an expired challenge exactly once. */
function expireBunker(state, id, now) {
  const bunker = state.bunkers[id];
  if (!bunker || bunker.status !== 'active') return null;
  if (!bunker.challengeEndsAt || now < bunker.challengeEndsAt) return null;
  bunker.status = 'failed';
  bunker.failedAt = now;
  bunker.cooldownEndsAt = now + BUNKER_COOLDOWN_MS;
  bunker.failures = [
    ...(bunker.failures ?? []),
    {
      at: now,
      startedAt: bunker.challengeStartedAt,
      endedAt: bunker.challengeEndsAt,
      completed: bunkerProgress(state, id).done,
      total: BUNKERS[id].buildings.length,
    },
  ].slice(-20);
  resetChallenge(bunker);
  return { type: 'bunker-failed', bunkerId: id, at: now, cooldownEndsAt: bunker.cooldownEndsAt };
}

function completeBunker(state, id, now) {
  const bunker = state.bunkers[id];
  const def = BUNKERS[id];
  if (!bunker || bunker.status !== 'active' || !bunkerProgress(state, id).allComplete) return null;
  bunker.status = COMPLETE;
  bunker.completedAt = now;
  bunker.challengeEndsAt = bunker.challengeEndsAt ?? now;
  bunker.successes = [
    ...(bunker.successes ?? []),
    {
      at: now,
      startedAt: bunker.challengeStartedAt,
      durationMs: Math.max(0, now - (bunker.challengeStartedAt ?? now)),
      balance: bunker.balance,
    },
  ].slice(-20);
  bunker.bannerSeen = false;
  bunker.reward = {
    ...(bunker.reward ?? {}),
    gems: def.rewardGems,
    entitlement: true,
    lastClaimAt: now,
    nextClaimAt: now + 24 * 60 * 60 * 1000,
    claims: [
      ...(bunker.reward?.claims ?? []),
      { type: 'completion', amount: def.rewardGems, at: now },
    ].slice(-50),
  };
  // One-time completion reward plus shop working capital so the permanent shop
  // can be used immediately. Recurring claims start after 24 real hours.
  addMoney(state, 'gems', def.rewardGems);
  bunker.balance += Math.round(1500 * (1 + (state.world?.prestigeLevel ?? 0) * 0.1));
  return { type: 'bunker-completed', bunkerId: id, at: now, gems: def.rewardGems };
}

/** Credit production and advance challenge timers. Safe to call repeatedly. */
export function processBunkers(state, now = Date.now()) {
  if (!state?.bunkers) return { events: [], earned: {} };
  const events = [];
  const effectiveNow = Math.max(Number(now) || 0, Number(state.bunkers.processedAt) || 0);
  for (const id of BUNKER_IDS) {
    const bunker = state.bunkers[id];
    if (!bunker || !bunker.unlocked) continue;
    if (bunker.status === 'active') {
      const last = Math.max(0, Number(bunker.lastTickAt) || effectiveNow);
      const delta = Math.max(0, Math.min(effectiveNow - last, 7 * 24 * 60 * 60 * 1000)) / 1000;
      if (delta > 0) {
        const earned = bunkerRate(state, id) * delta;
        if (earned > 0) {
          bunker.balance += earned;
          bunker.lifetimeEarned += earned;
          bunker.lastTickAt = effectiveNow;
        }
      }
      const failure = expireBunker(state, id, effectiveNow);
      if (failure) {
        events.push(failure);
        continue;
      }
      const completion = completeBunker(state, id, effectiveNow);
      if (completion) events.push(completion);
      else if (bunker.lastTickAt === null) bunker.lastTickAt = effectiveNow;
    } else if (bunker.status === COMPLETE) {
      // Completed bunkers keep a trickle of shop credits for permanent upgrades.
      const last = Math.max(0, Number(bunker.lastTickAt) || effectiveNow);
      const delta = Math.max(0, Math.min(effectiveNow - last, 24 * 60 * 60 * 1000)) / 1000;
      if (delta > 0) {
        bunker.balance += bunkerRate(state, id) * 0.25 * delta;
        bunker.lastTickAt = effectiveNow;
      }
    }
  }
  syncBunkerUnlocks(state, effectiveNow);
  state.bunkers.processedAt = effectiveNow;
  state.bunkers.lastRealAt = Math.max(Number(state.bunkers.lastRealAt) || 0, effectiveNow);
  return { events };
}

export function buyBunkerBuilding(state, id, buildingId, now = Date.now()) {
  const def = BUNKERS[id];
  const bunker = state.bunkers?.[id];
  if (!def || !bunker) return { ok: false, reason: 'unknown-bunker' };
  if (!bunker.unlocked) return { ok: false, reason: 'bunker-locked' };
  if (bunker.status !== 'active') return { ok: false, reason: 'challenge-not-active' };
  const index = def.buildings.findIndex((building) => building.id === buildingId);
  if (index < 0) return { ok: false, reason: 'unknown-building' };
  const building = bunker.buildings[index];
  const meta = def.buildings[index];
  if (building.owned && building.level >= meta.maxLevel) return { ok: false, reason: 'max-level' };
  const cost = buildingCost(bunker, meta, index);
  if (bunker.balance < cost) return { ok: false, reason: 'insufficient-funds', cost, currency: def.shopCurrency.id, balance: bunker.balance };
  bunker.balance -= cost;
  if (!building.owned) {
    building.owned = true;
    building.level = 1;
    building.purchasedAt = now;
  } else {
    building.level = Math.min(meta.maxLevel, building.level + 1);
  }
  building.totalEarned = building.totalEarned ?? 0;
  const completion = completeBunker(state, id, now);
  return {
    ok: true,
    cost,
    level: building.level,
    maxLevel: meta.maxLevel,
    completed: Boolean(completion),
    event: completion,
    info: bunkerInfo(state, id, now),
  };
}

export function claimBunkerGems(state, id, now = Date.now()) {
  const bunker = state.bunkers?.[id];
  const def = BUNKERS[id];
  if (!bunker || !def) return { ok: false, reason: 'unknown-bunker' };
  if (bunker.status !== COMPLETE || !bunker.reward?.entitlement) return { ok: false, reason: 'not-completed' };
  const effectiveNow = Math.max(Number(now) || 0, Number(state.bunkers.lastRealAt) || 0);
  if ((Number(bunker.reward.nextClaimAt) || 0) > effectiveNow) {
    return { ok: false, reason: 'cooldown', remainingMs: Number(bunker.reward.nextClaimAt) - effectiveNow };
  }
  addMoney(state, 'gems', def.rewardGems);
  bunker.reward.lastClaimAt = effectiveNow;
  bunker.reward.nextClaimAt = effectiveNow + 24 * 60 * 60 * 1000;
  bunker.reward.claims = [
    ...(bunker.reward.claims ?? []),
    { type: 'recurring', amount: def.rewardGems, at: effectiveNow },
  ].slice(-50);
  state.bunkers.lastRealAt = effectiveNow;
  return { ok: true, gems: def.rewardGems, nextClaimAt: bunker.reward.nextClaimAt };
}

export function buyBunkerUpgrade(state, id, upgradeId, now = Date.now()) {
  const def = BUNKERS[id];
  const bunker = state.bunkers?.[id];
  if (!def || !bunker) return { ok: false, reason: 'unknown-bunker' };
  if (!bunker.unlocked) return { ok: false, reason: 'bunker-locked' };
  const upgrade = def.shop.find((entry) => entry.id === upgradeId);
  if (!upgrade) return { ok: false, reason: 'unknown-upgrade' };
  const level = shopLevel(bunker, upgradeId);
  if (level >= upgrade.maxLevel) return { ok: false, reason: 'max-level' };
  const cost = Math.round(upgrade.costBase * Math.pow(upgrade.costGrowth, level));
  if (bunker.balance < cost) return { ok: false, reason: 'insufficient-funds', cost, currency: def.shopCurrency.id };
  bunker.balance -= cost;
  bunker.shop[upgradeId] = level + 1;
  return { ok: true, level: level + 1, maxLevel: upgrade.maxLevel, cost, currency: def.shopCurrency.id };
}

/** Shop is only callable from an unlocked bunker. */
export function bunkerShop(state, id) {
  const def = BUNKERS[id];
  const bunker = state.bunkers?.[id];
  if (!def || !bunker || !bunker.unlocked) return [];
  return def.shop.map((upgrade) => {
    const level = shopLevel(bunker, upgrade.id);
    return {
      ...upgrade,
      level,
      maxLevel: upgrade.maxLevel,
      currentBonus: level * upgrade.bonusPerLevel,
      nextBonus: Math.min(upgrade.maxLevel, level + 1) * upgrade.bonusPerLevel,
      cost: Math.round(upgrade.costBase * Math.pow(upgrade.costGrowth, level)),
      currency: def.shopCurrency,
      canBuy: level < upgrade.maxLevel && bunker.balance >= Math.round(upgrade.costBase * Math.pow(upgrade.costGrowth, level)),
    };
  });
}

export { BUNKERS, BUNKER_CHALLENGE_MS, BUNKER_COOLDOWN_MS };
