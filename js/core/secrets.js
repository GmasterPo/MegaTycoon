/**
 * Secrets & surprises: the Golden Mystery Van, the hidden forest prop in every
 * area and the Founder's Monolith tap fireworks.
 *
 * Rewards are plain state changes here; the city renderer draws the van and the
 * props, and `main.js` routes a tap into these functions. Every tuning value
 * comes from `GAME` (the live `game_config.economy` row) with a safe fallback,
 * and the per-area forest pickup is saved so it can be collected only once.
 */

import { GAME } from '../data/config.js';
import { addMoney } from './economy.js';
import { incomeForCurrency } from './business.js';

export const EASTER_EGG_TAPS = 3;
export const MONOLITH_TAPS = 10;
export const MONOLITH_WINDOW_MS = 5_000;

/** The 25 areas rotate through three subtle props, deterministically. */
export const FOREST_PROPS = Object.freeze([
  { kind: 'campsite', label: 'A forgotten campsite' },
  { kind: 'ufo', label: 'Something in the trees' },
  { kind: 'statue', label: 'A mossy old statue' },
]);

function clampArea(value) {
  return Math.max(1, Math.min(25, Math.floor(Number(value) || 1)));
}

/** The hidden prop for one area: the same input always gives the same prop. */
export function forestPropFor(areaIndex) {
  const area = clampArea(areaIndex);
  return FOREST_PROPS[(area - 1) % FOREST_PROPS.length];
}

export function createSecretsState() {
  return { forest: {} };
}

/** Keep only real collected rows, one per area 1–25, so a bad save cannot grow. */
export function normalizeSecrets(raw) {
  const base = createSecretsState();
  if (!raw || typeof raw !== 'object' || !raw.forest || typeof raw.forest !== 'object') return base;
  for (const [key, entry] of Object.entries(raw.forest)) {
    const area = Math.floor(Number(key));
    if (!Number.isInteger(area) || area < 1 || area > 25) continue;
    if (!entry || typeof entry !== 'object' || entry.collected !== true) continue;
    const collectedAt = Number(entry.collectedAt);
    base.forest[area] = { collectedAt: Number.isFinite(collectedAt) && collectedAt > 0 ? collectedAt : 0 };
  }
  return base;
}

export function forestCollected(state, areaIndex) {
  return Boolean(state?.secrets?.forest?.[clampArea(areaIndex)]);
}

/** Collect one area's forest prop; the area is then marked and never pays again. */
export function collectForestEgg(state, areaIndex, now = Date.now()) {
  if (!state) return { ok: false, reason: 'unknown-state' };
  const area = clampArea(areaIndex);
  if (!state.secrets || typeof state.secrets !== 'object') state.secrets = createSecretsState();
  if (!state.secrets.forest || typeof state.secrets.forest !== 'object') state.secrets.forest = {};
  if (state.secrets.forest[area]) return { ok: false, reason: 'already-collected' };
  const gems = Math.max(0, Math.floor(Number(GAME.easterEggGemReward) || 0));
  state.secrets.forest[area] = { collected: true, collectedAt: now };
  if (gems > 0) addMoney(state, 'gems', gems);
  return { ok: true, gems, areaIndex: area };
}

/** The van spawn interval in ms, from `mystery_van_interval_sec`. */
export function mysteryVanIntervalMs() {
  const seconds = Number(GAME.mysteryVanIntervalSec);
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 180;
  return Math.max(10_000, Math.min(3_600_000, safe * 1000));
}

/**
 * The van's instant reward: `mystery_van_cash_mult` seconds of the active
 * city's current income. Before a business produces anything it is 0, so the tap
 * still bursts but credits nothing.
 */
export function mysteryVanCashValue(state, now = Date.now()) {
  const currency = state?.cityCurrency ?? 'cash';
  const rate = incomeForCurrency(state, currency, now);
  const seconds = Number(GAME.mysteryVanCashMult);
  const safe = Number.isFinite(seconds) && seconds > 0 ? seconds : 15;
  return { currency, amount: Math.max(0, Math.round(rate * safe)) };
}

export function claimMysteryVan(state, now = Date.now()) {
  const { currency, amount } = mysteryVanCashValue(state, now);
  if (amount > 0) addMoney(state, currency, amount);
  return { ok: true, currency, amount };
}

/**
 * Record a monolith tap. The tenth tap inside `MONOLITH_WINDOW_MS` fires the
 * fireworks; older taps fall out of the window, so slow tapping never fires.
 */
export function monolithTap(taps, now = Date.now()) {
  const recent = Array.isArray(taps)
    ? taps.filter((at) => Number.isFinite(at) && now - at < MONOLITH_WINDOW_MS)
    : [];
  recent.push(now);
  return { taps: recent, fired: recent.length >= MONOLITH_TAPS };
}
