/**
 * City manager purchases. Managers live on the city's permanent map record so
 * they survive city switches and prestige resets; their idle benefits are used
 * only by the inactive-city catch-up path.
 */

import { CITY_BY_ID } from '../data/world.js';
import { MAX_MANAGER_TIER, managerCostFor, managerProfile, managerTierDef } from '../data/managers.js';
import { spendMoney } from './economy.js';

function cityHolder(state, cityId) {
  const city = CITY_BY_ID[cityId];
  const record = state?.world?.cities?.[cityId];
  if (!city || !record) return null;
  if (state.world.activeCityId === cityId) return { holder: state, currency: city.currency, active: true };
  if (!record.snapshot) return null;
  return { holder: record.snapshot, currency: city.currency, active: false };
}

export function managerOf(state, cityId) {
  const record = state?.world?.cities?.[cityId];
  const tier = Math.max(0, Math.min(MAX_MANAGER_TIER, Math.floor(Number(record?.manager?.tier) || 0)));
  return { ...managerProfile(tier), hiredAt: record?.manager?.hiredAt ?? null, updatedAt: record?.manager?.updatedAt ?? null };
}

export function managerSummary(state, cityId) {
  const city = CITY_BY_ID[cityId];
  if (!city) return null;
  const record = state?.world?.cities?.[cityId];
  const current = managerOf(state, cityId);
  const nextTier = Math.min(MAX_MANAGER_TIER, current.tier + 1);
  const available = current.tier < MAX_MANAGER_TIER;
  const holder = cityHolder(state, cityId);
  return {
    city,
    record,
    current,
    nextTier: available ? nextTier : null,
    next: available ? managerTierDef(nextTier) : null,
    cost: available ? managerCostFor(city, nextTier) : 0,
    currency: city.currency,
    balance: holder ? Number(holder.holder.wallets?.[city.currency]?.balance) || 0 : 0,
    canHire: Boolean(available && holder && (Number(holder.holder.wallets?.[city.currency]?.balance) || 0) >= (available ? managerCostFor(city, nextTier) : 0)),
  };
}

export function hireManager(state, cityId, now = Date.now()) {
  const summary = managerSummary(state, cityId);
  if (!summary) return { ok: false, reason: 'unknown-city' };
  if (!summary.nextTier) return { ok: false, reason: 'max-tier' };
  const holder = cityHolder(state, cityId);
  if (!holder) return { ok: false, reason: 'city-not-visited' };
  const paid = spendMoney(holder.holder, holder.currency, summary.cost);
  if (!paid.ok) return { ok: false, reason: paid.reason ?? 'insufficient-funds', cost: summary.cost, currency: holder.currency };
  summary.record.manager = {
    tier: summary.nextTier,
    hiredAt: summary.record.manager?.hiredAt ?? now,
    updatedAt: now,
  };
  return { ok: true, tier: summary.nextTier, cost: summary.cost, currency: holder.currency, active: holder.active };
}

export { MAX_MANAGER_TIER, managerCostFor };
