/**
 * Lifetime-founder perks: environment control, city themes, custom building
 * names and landmark plaques.
 *
 * Every write is gated by `hasLifetimeVip()`, which checks the lifetime
 * entitlement and accepts the local testing VIP as the dev/mock fallback. The
 * picks are plain state fields (`state.perks`, `business.customName` and
 * `business.plaque`), so they already persist in localStorage and the Supabase
 * `player_saves` payload without any extra plumbing.
 */

import { GAME } from '../data/config.js';
import { hasLifetimeVip } from './vip.js';

/** Locked sky presets for the Mayor's Environment Control drawer. */
export const ENVIRONMENTS = Object.freeze([
  { id: 'auto', label: 'Auto (Dynamic)', icon: '🌗', tint: null, particles: null },
  { id: 'golden', label: 'Golden Hour', icon: '🌇', tint: [255, 170, 64, 0.16], particles: null },
  { id: 'cyber', label: 'Cyberpunk Night', icon: '🌃', tint: [62, 18, 118, 0.34], particles: null },
  { id: 'rain', label: 'Neon Rain', icon: '🌧', tint: [28, 46, 84, 0.24], particles: 'rain' },
  { id: 'snow', label: 'Snowfall', icon: '❄', tint: [208, 226, 255, 0.16], particles: 'snow' },
]);

export const ENVIRONMENT_BY_ID = new Map(ENVIRONMENTS.map((option) => [option.id, option]));

/** Standard concrete versus the Lifetime-only Founder's gold trim. */
export const CITY_THEMES = Object.freeze([
  { id: 'standard', label: 'Standard' },
  { id: 'founder', label: "Founder's Gold Trim" },
]);

const THEME_IDS = new Set(CITY_THEMES.map((theme) => theme.id));

/**
 * The monument stands alone on the wide northern lawn: no district, building,
 * road or park touches it, so the sky-spire is never hidden by traffic.
 */
export const FOUNDER_MONUMENT = Object.freeze({ x: 1200, y: 330 });

export const NAME_MAX = 24;
export const PLAQUE_MAX = 60;

export function createPerksState() {
  return { environment: 'auto', theme: 'standard' };
}

/** Repair a loaded state: unknown environments/themes fall back to the defaults. */
export function normalizePerks(raw) {
  const base = createPerksState();
  if (!raw || typeof raw !== 'object') return base;
  return {
    environment: ENVIRONMENT_BY_ID.has(raw.environment) ? raw.environment : base.environment,
    theme: THEME_IDS.has(raw.theme) ? raw.theme : base.theme,
  };
}

/** The active environment preset (never null, so the renderer stays simple). */
export function environmentOf(state) {
  return ENVIRONMENT_BY_ID.get(state?.perks?.environment) ?? ENVIRONMENT_BY_ID.get('auto');
}

/** Your building name, made safe: one line, no control characters, 24 max. */
export function sanitizeName(value) {
  return clean(value).slice(0, NAME_MAX);
}

/** Your landmark plaque: same rules, 60 characters. */
export function sanitizePlaque(value) {
  return clean(value).slice(0, PLAQUE_MAX);
}

function clean(value) {
  if (typeof value !== 'string') return '';
  // Control characters would corrupt the canvas nameplate and the save payload.
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
}

/** Lock the sky to one environment preset. Lifetime VIP only. */
export function setEnvironment(state, environmentId) {
  if (!hasLifetimeVip(state)) return { ok: false, reason: 'lifetime-required' };
  if (!ENVIRONMENT_BY_ID.has(environmentId)) return { ok: false, reason: 'unknown-environment' };
  state.perks = { ...createPerksState(), ...(state.perks ?? {}), environment: environmentId };
  return { ok: true, environment: environmentId };
}

/** Switch the city between Standard and the Founder's gold trim. */
export function setCityTheme(state, themeId) {
  if (!hasLifetimeVip(state)) return { ok: false, reason: 'lifetime-required' };
  if (!THEME_IDS.has(themeId)) return { ok: false, reason: 'unknown-theme' };
  state.perks = { ...createPerksState(), ...(state.perks ?? {}), theme: themeId };
  return { ok: true, theme: themeId };
}

/**
 * Founder's Monolith: +50% (configurable) total city income for Lifetime
 * VIPs. It multiplies after VP, boosts and prestige, so it stacks cleanly
 * with every existing bonus instead of replacing one.
 */
export function founderMonumentMultiplier(state) {
  if (!hasLifetimeVip(state)) return 1;
  const multiplier = Number(GAME.founderMonumentMultiplier);
  return Number.isFinite(multiplier) && multiplier >= 1 ? multiplier : 1;
}

/** Offline/tap efficiency bonus, applied on top of the bunker offline bonus. */
export function founderOfflineBonus(state) {
  if (!hasLifetimeVip(state)) return 0;
  const bonus = Number(GAME.founderMonumentOfflineBonus);
  return Number.isFinite(bonus) && bonus > 0 ? bonus : 0;
}

/** Save a building's custom name and plaque (Lifetime VIP only). */
export function setBuildingLabel(state, businessId, { name = '', plaque = '' } = {}) {
  if (!hasLifetimeVip(state)) return { ok: false, reason: 'lifetime-required' };
  const business = state?.businesses?.[businessId];
  if (!business) return { ok: false, reason: 'unknown-business' };
  business.customName = sanitizeName(name);
  business.plaque = sanitizePlaque(plaque);
  return { ok: true, customName: business.customName, plaque: business.plaque };
}
