/**
 * VIP entitlement, business boosts and VP progression.
 *
 * This is the single place that knows whether VIP is active and what a
 * business's VP or boost is worth. Income itself stays in business.js; this
 * module only supplies multipliers and handles purchases that spend Gems or
 * the district currency.
 */

import { BUSINESS_BY_ID, DISTRICT_BY_ID } from '../data/config.js';
import { BOOST_TIERS, VIP, VP } from '../data/vip.js';
import { addMoney, balanceOf, spendMoney } from './economy.js';

const BOOST_BY_ID = new Map(BOOST_TIERS.map((tier) => [tier.id, tier]));

const DAY_MS = 24 * 60 * 60 * 1000;

export function createVipState() {
  return {
    unlocked: false,
    unlockedAt: null,
    /** End of the current pass term; null for lifetime and testing grants. */
    expiresAt: null,
    lifetime: false,
    source: null,
    testing: false,
    history: [],
    timeSkipHistory: [],
  };
}

export function createVpState() {
  return { level: 0, invested: 0, history: [], milestones: [] };
}

/**
 * Current VIP entitlement. A Velocity Pass lapses when its term ends; the
 * founder lifetime unlock and the local testing grant never do.
 */
export function vipEntitlement(state, now = Date.now()) {
  const vip = state?.vip ?? {};
  const lifetime = Boolean(vip.lifetime) || vip.source === 'lifetime';
  const rawExpiry = Number(vip.expiresAt);
  const expiresAt = Number.isFinite(rawExpiry) && rawExpiry > 0 ? rawExpiry : null;
  const pass = Boolean(expiresAt && expiresAt > now);
  const testing = Boolean(vip.testing);
  // A plain grant without a term (older saves, testing) counts as permanent.
  const permanent = Boolean(vip.unlocked) && !expiresAt && !lifetime;
  return {
    active: lifetime || pass || testing || permanent,
    lifetime,
    pass,
    testing,
    permanent,
    expiresAt,
    remainingMs: pass ? expiresAt - now : 0,
  };
}

export function isVipUnlocked(state, now = Date.now()) {
  return vipEntitlement(state, now).active;
}

/**
 * Central entitlement status: 'locked' | 'unlock-available' | 'unlocked' | 'active'.
 * `unlock-available` is only reachable if a future build enables a real unlock
 * path; this prototype intentionally reports locked while purchases are off.
 */
export function vipStatus(state, now = Date.now()) {
  if (!isVipUnlocked(state, now)) return VIP.unlockEnabled ? 'unlock-available' : 'locked';
  return isVipTesting(state) ? 'active' : 'unlocked';
}

/**
 * Start or renew the paid pass. A renewal adds its term to the remaining one
 * so buying early never throws days away.
 */
export function grantVipPass(state, { days = VIP.passDays, source = 'pass', now = Date.now() } = {}) {
  const term = Math.max(1, Math.floor(Number(days) || VIP.passDays));
  state.vip = { ...createVipState(), ...(state.vip ?? {}) };
  const current = vipEntitlement(state, now);
  if (current.lifetime) return { ok: false, reason: 'lifetime-active' };
  const from = current.pass ? current.expiresAt : now;
  const expiresAt = from + term * DAY_MS;
  state.vip.unlocked = true;
  state.vip.unlockedAt = now;
  state.vip.expiresAt = expiresAt;
  state.vip.source = source;
  state.vip.testing = false;
  state.vip.history = [...(state.vip.history ?? []), { at: now, action: 'pass', days: term, expiresAt }].slice(-20);
  return { ok: true, expiresAt, days: term, source, renewed: current.pass };
}

/** One-time founder unlock: never lapses, so the pass is no longer needed. */
export function grantVipLifetime(state, { source = 'lifetime', now = Date.now() } = {}) {
  state.vip = { ...createVipState(), ...(state.vip ?? {}) };
  if (vipEntitlement(state, now).lifetime) return { ok: false, reason: 'already-lifetime' };
  state.vip.lifetime = true;
  state.vip.unlocked = true;
  state.vip.unlockedAt = now;
  state.vip.expiresAt = null;
  state.vip.source = source;
  state.vip.testing = false;
  state.vip.history = [...(state.vip.history ?? []), { at: now, action: 'lifetime' }].slice(-20);
  return { ok: true, lifetime: true };
}

export function isVipTesting(state) {
  return Boolean(state?.vip?.testing);
}

/**
 * The Lifetime Founder entitlement, and the only gate for the founder perks.
 *
 * The local testing VIP is the dev/mock fallback: QA activates it from the VIP
 * tab, and every perk behaves as if the lifetime SKU had been bought. A real
 * purchase writes `vip.lifetime`, so production never falls back to anything.
 */
export function hasLifetimeVip(state, now = Date.now()) {
  return vipEntitlement(state, now).lifetime || isVipTesting(state);
}

/**
 * Local development toggle, kept away from the production unlock button.
 * Testing activation is reversible; a future permanent grant is not.
 */
export function toggleVipTesting(state, now = Date.now()) {
  state.vip = { ...createVipState(), ...(state.vip ?? {}) };
  if (isVipUnlocked(state, now) && state.vip.source !== 'testing') {
    return { ok: false, reason: 'permanent-unlock' };
  }
  const wasTesting = state.vip.unlocked && state.vip.source === 'testing';
  if (wasTesting) {
    state.vip.unlocked = false;
    state.vip.unlockedAt = null;
    state.vip.expiresAt = null;
    state.vip.source = null;
    state.vip.testing = false;
  } else {
    state.vip.unlocked = true;
    state.vip.unlockedAt = now;
    state.vip.expiresAt = null;
    state.vip.source = 'testing';
    state.vip.testing = true;
  }
  state.vip.history = [...(state.vip.history ?? []), { at: now, action: wasTesting ? 'testing-off' : 'testing-on' }].slice(-20);
  return { ok: true, unlocked: state.vip.unlocked, testing: state.vip.testing };
}

/** Testing-only Gem grant so local QA can exercise skips and boosts. */
export function grantTestGems(state, amount = 1000) {
  if (!isVipTesting(state)) return { ok: false, reason: 'testing-disabled' };
  const value = Math.max(1, Math.floor(Number(amount) || 0));
  return addMoney(state, 'gems', value) ? { ok: true, amount: value } : { ok: false, reason: 'grant-failed' };
}

/* -------------------------------------------------------------------- VP */

function segmentSum(level, segments) {
  let total = 0;
  const safeLevel = Math.max(0, Math.min(VP.maxLevel, Math.floor(level)));
  for (let index = 1; index <= safeLevel; index += 1) {
    let rate = 0;
    for (const segment of segments) {
      if (index >= segment.from) rate = segment.perLevel;
    }
    total += rate;
  }
  return total;
}

export function vpMilestoneList(level) {
  const safeLevel = Math.max(0, Math.floor(level));
  return VP.milestones
    .filter((milestone) => milestone.level <= safeLevel)
    .map((milestone) => ({ ...milestone }));
}

export function nextVpMilestone(level) {
  const safeLevel = Math.max(0, Math.floor(level));
  return VP.milestones.find((milestone) => milestone.level > safeLevel) ?? null;
}

/** Bonuses for a VP level. Level 0 is "not started" and grants nothing. */
export function vpBonusAtLevel(level) {
  const safeLevel = Math.max(0, Math.min(VP.maxLevel, Math.floor(level)));
  const speed = segmentSum(safeLevel, VP.speedSegments);
  const income = segmentSum(safeLevel, VP.incomeSegments);
  const milestones = vpMilestoneList(safeLevel).length;
  const milestoneBonus = milestones * VP.milestoneBonus;
  return {
    level: safeLevel,
    speed,
    income,
    milestones,
    milestoneBonus,
    multiplier: 1 + speed + income + milestoneBonus,
  };
}

export function vpSummary(business) {
  const level = Math.max(0, Math.min(VP.maxLevel, Math.floor(business?.vp?.level ?? 0)));
  const current = vpBonusAtLevel(level);
  const next = vpBonusAtLevel(level + 1);
  return {
    level,
    maxLevel: VP.maxLevel,
    current,
    next,
    milestones: vpMilestoneList(level),
    nextMilestone: nextVpMilestone(level),
    atMax: level >= VP.maxLevel,
  };
}

export function vpMultiplierForBusiness(business) {
  return vpBonusAtLevel(business?.vp?.level ?? 0).multiplier;
}

export function vpCostFor(state, businessId) {
  const business = state?.businesses?.[businessId];
  const def = BUSINESS_BY_ID[businessId];
  if (!business || !def) return null;
  const district = DISTRICT_BY_ID[def.districtId];
  const level = Math.max(0, Math.floor(business.vp?.level ?? 0));
  return {
    currency: district.currency,
    amount: Math.max(1, Math.round(VP.baseCost * district.costScale * VP.costGrowth ** level)),
  };
}

export function upgradeVp(state, businessId, now = Date.now()) {
  if (!isVipUnlocked(state)) return { ok: false, reason: 'vip-locked' };
  const business = state.businesses?.[businessId];
  if (!business?.unlocked) return { ok: false, reason: 'unknown-business' };
  const level = Math.max(0, Math.floor(business.vp?.level ?? 0));
  if (level >= VP.maxLevel) return { ok: false, reason: 'vp-max' };
  const cost = vpCostFor(state, businessId);
  const paid = spendMoney(state, cost.currency, cost.amount);
  if (!paid.ok) return { ok: false, reason: 'insufficient-funds', cost: cost.amount, currency: cost.currency };

  const nextLevel = level + 1;
  const before = new Set(vpMilestoneList(level).map((milestone) => milestone.level));
  const milestones = vpMilestoneList(nextLevel);
  business.vp = {
    ...business.vp,
    level: nextLevel,
    invested: (business.vp?.invested ?? 0) + cost.amount,
    milestones: milestones.map((milestone) => milestone.level),
    history: [...(business.vp?.history ?? []), { at: now, level: nextLevel, cost: cost.amount }].slice(-30),
  };
  state.stats.vpUpgrades = (state.stats.vpUpgrades ?? 0) + 1;
  return {
    ok: true,
    level: nextLevel,
    cost: cost.amount,
    currency: cost.currency,
    milestones: milestones.filter((milestone) => !before.has(milestone.level)),
  };
}

/* ---------------------------------------------------------------- boosts */

export function boostTier(tierId) {
  return BOOST_BY_ID.get(tierId) ?? null;
}

/** Active boost for a business at `now`, or null when absent/expired. */
export function activeBoost(state, businessId, now = Date.now()) {
  const boost = state?.boosts?.[businessId];
  if (!boost || !Number.isFinite(boost.expiresAt) || boost.expiresAt <= now) return null;
  const tier = boostTier(boost.tierId);
  if (!tier) return null;
  return { ...boost, tier, remainingMs: boost.expiresAt - now };
}

export function boostMultiplier(state, businessId, now = Date.now()) {
  const boost = activeBoost(state, businessId, now);
  return boost ? 1 + boost.bonus : 1;
}

/** Apply one timed boost; one boost per business replaces the remainder. */
function applyBoost(state, businessId, tier, now) {
  state.boosts = state.boosts ?? {};
  state.boosts[businessId] = {
    tierId: tier.id,
    bonus: tier.bonus,
    startedAt: now,
    expiresAt: now + tier.durationMs,
  };
  state.stats.boosts = (state.stats.boosts ?? 0) + 1;
  return state.boosts[businessId];
}

export function activateBoost(state, businessId, tierId, now = Date.now()) {
  const business = state.businesses?.[businessId];
  if (!business?.unlocked) return { ok: false, reason: 'unknown-business' };
  const tier = boostTier(tierId);
  if (!tier) return { ok: false, reason: 'unknown-boost' };
  if (balanceOf(state, 'gems') < tier.gems) {
    return { ok: false, reason: 'insufficient-gems', cost: tier.gems, currency: 'gems' };
  }
  const paid = spendMoney(state, 'gems', tier.gems);
  if (!paid.ok) return { ok: false, reason: 'insufficient-gems', cost: tier.gems, currency: 'gems' };
  return { ok: true, boost: applyBoost(state, businessId, tier, now), tier, cost: tier.gems };
}

/**
 * A rewarded-ad boost: the same timed boost without spending Gems. The ad
 * itself is gated by `js/services/ads.js`, not here, so this function stays
 * a plain state change that a test can call.
 */
export function grantAdBoost(state, businessId, tierId, now = Date.now()) {
  const business = state.businesses?.[businessId];
  if (!business?.unlocked) return { ok: false, reason: 'unknown-business' };
  const tier = boostTier(tierId);
  if (!tier) return { ok: false, reason: 'unknown-boost' };
  return { ok: true, boost: applyBoost(state, businessId, tier, now), tier, cost: 0 };
}

export function pruneBoosts(state, now = Date.now()) {
  if (!state?.boosts) return 0;
  let removed = 0;
  for (const [businessId, boost] of Object.entries(state.boosts)) {
    if (!boost || !Number.isFinite(boost.expiresAt) || boost.expiresAt <= now) {
      delete state.boosts[businessId];
      removed += 1;
    }
  }
  return removed;
}
