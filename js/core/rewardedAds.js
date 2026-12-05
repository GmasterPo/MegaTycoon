/**
 * Rewarded-ad rewards: the daily cap, the temporary 2× income boost and the
 * Cash crate quote. The ad itself lives in `js/services/ads.js`; this module
 * owns the game state, so it stays usable in the simulation tests.
 *
 * The daily cap and the Gem payout come from the live `game_config.economy`
 * row (`rewarded_ad_daily_limit`, `rewarded_ad_gem_payout`), read through
 * `GAME`, so a dashboard edit lands on the next refresh.
 */

import { GAME } from '../data/config.js';

/** The calendar day (UTC) the ad cap resets on. */
export function rewardedAdDay(now = Date.now()) {
  return new Date(now).toISOString().slice(0, 10);
}

/** How many rewarded ads a player may watch per day (0 disables them). */
export function dailyAdLimit() {
  const limit = Math.floor(Number(GAME.rewardedAdDailyLimit));
  return Number.isFinite(limit) && limit >= 0 ? limit : 0;
}

/** A fresh counter: no ads watched today. */
export function createRewardedAdsState(now = Date.now()) {
  return { day: rewardedAdDay(now), count: 0 };
}

/** Repair a saved counter: a new day resets it, a bad count is clamped. */
export function normalizeRewardedAds(raw, now = Date.now()) {
  const day = rewardedAdDay(now);
  if (!raw || typeof raw !== 'object' || raw.day !== day) return { day, count: 0 };
  const count = Math.floor(Number(raw.count) || 0);
  return { day, count: Math.max(0, Math.min(count, dailyAdLimit())) };
}

/** Ads left today, read from the current live cap. */
export function adsRemaining(state, now = Date.now()) {
  return Math.max(0, dailyAdLimit() - normalizeRewardedAds(state?.rewardedAds, now).count);
}

export function canWatchRewardedAd(state, now = Date.now()) {
  return adsRemaining(state, now) > 0;
}

/**
 * Count one completed ad. A cancelled ad never calls this, so it does not
 * consume a view; the fifth claim leaves `adsRemaining` at 0.
 */
export function recordRewardedAd(state, now = Date.now()) {
  if (!state) return { ok: false, reason: 'no-state', remaining: 0 };
  const data = normalizeRewardedAds(state.rewardedAds, now);
  if (data.count >= dailyAdLimit()) {
    state.rewardedAds = data;
    return { ok: false, reason: 'daily-limit', remaining: 0, count: data.count };
  }
  data.count += 1;
  state.rewardedAds = data;
  return { ok: true, remaining: Math.max(0, dailyAdLimit() - data.count), count: data.count };
}

/** The active temporary income boost, or null when absent/expired. */
export function activeRewardedBoost(state, now = Date.now()) {
  const boost = state?.rewardedBoost;
  if (!boost || !Number.isFinite(boost.expiresAt) || boost.expiresAt <= now) return null;
  return { ...boost, remainingMs: boost.expiresAt - now };
}

/** The income factor (1 without a boost, 2 with the default 2× boost). */
export function rewardedIncomeMultiplier(state, now = Date.now()) {
  const boost = activeRewardedBoost(state, now);
  return boost ? boost.multiplier : 1;
}

/** A clean saved boost, or null when it is damaged or already expired. */
export function normalizeRewardedBoost(raw, now = Date.now()) {
  if (!raw || typeof raw !== 'object') return null;
  const multiplier = Number(raw.multiplier);
  const expiresAt = Number(raw.expiresAt);
  if (!Number.isFinite(multiplier) || !Number.isFinite(expiresAt)) return null;
  if (expiresAt <= now) return null;
  return {
    multiplier: Math.max(1, Math.min(multiplier, 10)),
    startedAt: Number.isFinite(raw.startedAt) ? raw.startedAt : now,
    expiresAt,
  };
}

/**
 * Grant a code-defined timed income boost. An active boost is extended by the
 * granted seconds, and the stronger of the two multipliers is kept.
 */
export function grantTimedIncomeBoost(state, seconds, multiplier = 2, now = Date.now()) {
  if (!state) return { ok: false, reason: 'no-state' };
  const durationMs = Math.max(0, Number(seconds) || 0) * 1000;
  if (!durationMs) return { ok: false, reason: 'no-duration' };
  const active = activeRewardedBoost(state, now);
  const factor = Math.max(1, Math.min(Number(multiplier) || 2, 10));
  const expiresAt = (active?.expiresAt ?? now) + durationMs;
  state.rewardedBoost = {
    multiplier: Math.max(active?.multiplier ?? 1, factor),
    startedAt: now,
    expiresAt,
  };
  return {
    ok: true,
    multiplier: state.rewardedBoost.multiplier,
    durationMs,
    expiresAt,
    remainingMs: expiresAt - now,
    extended: Boolean(active),
  };
}

/**
 * Grant the temporary 2× income boost. An active boost is extended by the
 * configured duration instead of being replaced, so a second ad adds time.
 */
export function grantIncomeBoost(state, now = Date.now()) {
  if (!state) return { ok: false, reason: 'no-state' };
  const multiplier = Math.max(1, Math.min(Number(GAME.rewardedAdBoostMultiplier) || 2, 10));
  const minutes = Math.max(1, Number(GAME.rewardedAdBoostMinutes) || 30);
  const durationMs = minutes * 60_000;
  const active = activeRewardedBoost(state, now);
  const expiresAt = (active?.expiresAt ?? now) + durationMs;
  state.rewardedBoost = {
    multiplier,
    startedAt: now,
    expiresAt,
  };
  return {
    ok: true,
    multiplier,
    durationMs,
    expiresAt,
    remainingMs: expiresAt - now,
    extended: Boolean(active),
  };
}
