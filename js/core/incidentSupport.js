/**
 * Incident support: the Sirens subscription, district reinforcements and
 * city-local incident insurance.
 *
 * These are the paid layers around the free weather/Kaiju events:
 * - Sirens (Gems, prestige-gated) warn of the next scheduled incident.
 * - Reinforcements (district currency) shield one district from that incident.
 * - Insurance (city currency) covers part of every repair bill for a term.
 *
 * Nothing here changes the incident schedule itself.
 */

import { DISTRICT_BY_ID, GAME } from '../data/config.js';
import { CITY_BY_ID, PRESTIGE } from '../data/world.js';
import { INCIDENT, INSURANCE, SIRENS, cityIncidentScale } from '../data/idleEvents.js';
import { balanceOf, spendMoney } from './economy.js';
import { recordEvent } from './events.js';

const clampInt = (value, max = Infinity) => (
  Math.max(0, Math.min(max, Math.floor(Number(value) || 0)))
);

/* --------------------------------------------------------------- sirens */

export function sirensQuote(state, now = Date.now()) {
  const world = state?.world ?? {};
  const saved = world.sirens && typeof world.sirens === 'object' ? world.sirens : {};
  const expiresAt = Math.max(0, Number(saved.expiresAt) || 0);
  const active = expiresAt > now;
  const level = clampInt(world.prestigeLevel, PRESTIGE.maxLevel);
  const unlocked = level >= SIRENS.prestigeRequirement;
  return {
    unlocked,
    active,
    expiresAt: active ? expiresAt : null,
    remainingMs: Math.max(0, expiresAt - now),
    prestigeLevel: level,
    prestigeRequirement: SIRENS.prestigeRequirement,
    gems: SIRENS.gems,
    durationMs: SIRENS.durationDays * GAME.dayMs,
    durationDays: SIRENS.durationDays,
    purchases: clampInt(saved.purchases),
    lastPurchaseAt: Number.isFinite(Number(saved.lastPurchaseAt)) ? Number(saved.lastPurchaseAt) : null,
    canBuy: unlocked && balanceOf(state, 'gems') >= SIRENS.gems,
  };
}

/** Buy or extend the Sirens subscription. It lapses and is bought again. */
export function buySirens(state, now = Date.now()) {
  const quote = sirensQuote(state, now);
  if (!quote.unlocked) return { ok: false, reason: 'sirens-locked', requirement: SIRENS.prestigeRequirement };
  if (balanceOf(state, 'gems') < SIRENS.gems) {
    return { ok: false, reason: 'insufficient-gems', cost: SIRENS.gems, currency: 'gems' };
  }
  const paid = spendMoney(state, 'gems', SIRENS.gems);
  if (!paid.ok) return { ok: false, reason: 'insufficient-gems', cost: SIRENS.gems, currency: 'gems' };
  const base = Math.max(now, quote.expiresAt ?? 0);
  const expiresAt = Math.round(base + SIRENS.durationDays * GAME.dayMs);
  state.world.sirens = {
    expiresAt,
    purchases: quote.purchases + 1,
    lastPurchaseAt: now,
  };
  state.stats.incidentSirens = clampInt(state.stats.incidentSirens) + 1;
  const event = recordEvent(state, {
    type: 'sirens-purchased',
    at: now,
    amount: SIRENS.gems,
    currency: 'gems',
    message: `Sirens subscription active for ${SIRENS.durationDays} in-game days.`,
    outcome: 'Warnings and reinforcements unlocked',
    severity: 'good',
  });
  return { ok: true, expiresAt, event, quote: sirensQuote(state, now) };
}

/** The earliest scheduled incident inside the Sirens warning window. */
export function incomingIncident(state, now = Date.now()) {
  const quote = sirensQuote(state, now);
  if (!quote.active) return null;
  const idle = state.crisis?.idle;
  if (!idle) return null;
  const options = [];
  const weatherAt = Number(idle.nextWeatherAt);
  if (Number.isFinite(weatherAt) && weatherAt > now && weatherAt - now <= SIRENS.weatherLeadDays * GAME.dayMs) {
    options.push({
      kind: 'weather',
      at: weatherAt,
      inMs: weatherAt - now,
      icon: '⛈',
      label: 'Storm front',
      detail: 'A weather front is forming. The district is not confirmed.',
    });
  }
  const kaijuAt = Number(idle.nextKaijuAt);
  if (Number.isFinite(kaijuAt) && kaijuAt > now && kaijuAt - now <= SIRENS.kaijuLeadDays * GAME.dayMs) {
    options.push({
      kind: 'kaiju',
      at: kaijuAt,
      inMs: kaijuAt - now,
      icon: '🦖',
      label: 'Kaiju signature',
      detail: 'Something huge is moving. The monster is unknown.',
    });
  }
  options.sort((a, b) => a.at - b.at);
  return options[0] ?? null;
}

/* ------------------------------------------------------- reinforcements */

function shieldCount(state, districtId) {
  return clampInt(state.crisis?.idle?.shields?.[districtId], INCIDENT.maxShieldsPerDistrict);
}

export function reinforcementQuote(state, districtId, now = Date.now()) {
  const district = DISTRICT_BY_ID[districtId];
  if (!district) return null;
  const warning = incomingIncident(state, now);
  const city = CITY_BY_ID[state.world?.activeCityId];
  const count = shieldCount(state, districtId);
  const cost = Math.round(INCIDENT.shieldCost * district.costScale * cityIncidentScale(city?.number ?? 1));
  const balance = balanceOf(state, district.currency);
  const unlocked = Boolean(state.districts?.[districtId]?.unlocked);
  return {
    districtId,
    district,
    warning,
    city,
    currency: district.currency,
    cost,
    count,
    max: INCIDENT.maxShieldsPerDistrict,
    balance,
    unlocked,
    canBuy: Boolean(warning) && unlocked && count < INCIDENT.maxShieldsPerDistrict && balance >= cost,
  };
}

/** Buy one reinforcement for a district while a warning is up. */
export function buyReinforcement(state, districtId, now = Date.now()) {
  const quote = reinforcementQuote(state, districtId, now);
  if (!quote) return { ok: false, reason: 'unknown-district' };
  if (!quote.warning) return { ok: false, reason: 'no-warning' };
  if (!quote.unlocked) return { ok: false, reason: 'district-locked' };
  if (quote.count >= quote.max) return { ok: false, reason: 'already-reinforced' };
  if (quote.balance < quote.cost) {
    return { ok: false, reason: 'insufficient-funds', cost: quote.cost, currency: quote.currency };
  }
  const paid = spendMoney(state, quote.currency, quote.cost);
  if (!paid.ok) return { ok: false, reason: 'insufficient-funds', cost: quote.cost, currency: quote.currency };
  state.crisis = state.crisis ?? {};
  state.crisis.idle = state.crisis.idle ?? {};
  state.crisis.idle.shields = state.crisis.idle.shields ?? {};
  state.crisis.idle.shields[districtId] = quote.count + 1;
  recordEvent(state, {
    type: 'reinforcement',
    at: now,
    amount: quote.cost,
    currency: quote.currency,
    districtId,
    message: `${quote.district.name} reinforced against the incoming ${quote.warning.kind === 'kaiju' ? 'Kaiju' : 'storm'}.`,
    outcome: 'One business protected',
    severity: 'good',
  });
  return {
    ok: true,
    cost: quote.cost,
    currency: quote.currency,
    quote: reinforcementQuote(state, districtId, now),
  };
}

/** Consume a reinforcement for a business that an incident tried to damage. */
export function consumeReinforcement(state, business) {
  const shields = state.crisis?.idle?.shields;
  if (!shields || !business?.districtId) return false;
  if (!(shields[business.districtId] > 0)) return false;
  shields[business.districtId] -= 1;
  if (shields[business.districtId] <= 0) delete shields[business.districtId];
  return true;
}

/** Reinforcements are bought for one incident; the rest expire with it. */
export function clearReinforcements(state) {
  if (state.crisis?.idle) state.crisis.idle.shields = {};
}

/* ------------------------------------------------------------ insurance */

export function insuranceTier(tierId) {
  return INSURANCE.tiers.find((tier) => tier.id === tierId) ?? null;
}

/**
 * Premium in the covered district's currency. It scales with that district's
 * cost scale (Uptown repairs cost far more than Downtown's) and with the
 * city's repair growth, so cover always tracks what it actually protects.
 */
export function insurancePremium(state, cityId, districtId, tierId) {
  const city = CITY_BY_ID[cityId];
  const district = DISTRICT_BY_ID[districtId];
  const tier = insuranceTier(tierId);
  if (!city || !district || !tier) return 0;
  return Math.round(
    INSURANCE.premiumBase
      * Math.max(1, Number(district.costScale) || 1)
      * cityIncidentScale(city.number)
      * tier.premiumFactor,
  );
}

export function insuranceQuote(state, cityId = state.world?.activeCityId, districtId = 'area1', now = Date.now()) {
  const city = CITY_BY_ID[cityId];
  const district = DISTRICT_BY_ID[districtId];
  if (!city || !district) return null;
  const record = state.world?.cities?.[cityId];
  const saved = record?.insurance && typeof record.insurance === 'object' ? record.insurance : {};
  const tier = insuranceTier(saved.tierId);
  const coveredDistrict = DISTRICT_BY_ID[saved.districtId] ?? null;
  const expiresAt = Math.max(0, Number(saved.expiresAt) || 0);
  const active = Boolean(tier && coveredDistrict && saved.districtId === districtId) && expiresAt > now;
  const currency = district.currency;
  const balance = balanceOf(state, currency);
  return {
    cityId,
    city,
    districtId,
    district,
    currency,
    tier,
    active,
    /** A policy on another district does not cover this one. */
    otherDistrict: !active && coveredDistrict ? coveredDistrict : null,
    coverage: active ? tier.coverage : 0,
    expiresAt: active ? expiresAt : null,
    remainingMs: active ? Math.max(0, expiresAt - now) : 0,
    purchases: clampInt(saved.purchases),
    balance,
    canBuy: state.world?.activeCityId === cityId
      && Boolean(record?.unlocked)
      && Boolean(state.districts?.[districtId]?.unlocked),
    options: INSURANCE.tiers.map((option) => {
      const premium = insurancePremium(state, cityId, districtId, option.id);
      return {
        tier: option,
        premium,
        coverage: option.coverage,
        days: option.days,
        affordable: balance >= premium,
      };
    }),
  };
}

/** Coverage share (0–0.65) protecting repairs in that district. */
export function insuranceCoverage(state, cityId = state.world?.activeCityId, districtId = 'area1', now = Date.now()) {
  const quote = insuranceQuote(state, cityId, districtId, now);
  return quote?.active ? quote.coverage : 0;
}

/** Buy or renew a policy for one district. Only the city being played. */
export function buyInsurance(state, cityId, districtId, tierId, now = Date.now()) {
  const quote = insuranceQuote(state, cityId, districtId, now);
  const tier = insuranceTier(tierId);
  if (!quote) return { ok: false, reason: 'unknown-city' };
  if (!tier) return { ok: false, reason: 'unknown-policy' };
  if (!quote.canBuy) return { ok: false, reason: 'must-be-in-city' };
  const premium = insurancePremium(state, cityId, districtId, tierId);
  if (balanceOf(state, quote.currency) < premium) {
    return { ok: false, reason: 'insufficient-funds', cost: premium, currency: quote.currency };
  }
  const paid = spendMoney(state, quote.currency, premium);
  if (!paid.ok) return { ok: false, reason: 'insufficient-funds', cost: premium, currency: quote.currency };
  const record = state.world.cities[cityId];
  const previous = record.insurance && record.insurance.districtId === districtId ? record.insurance : null;
  const base = previous ? Math.max(now, Math.max(0, Number(previous.expiresAt) || 0)) : now;
  const expiresAt = Math.round(base + tier.days * GAME.dayMs);
  record.insurance = {
    tierId: tier.id,
    districtId,
    expiresAt,
    purchases: (previous ? clampInt(previous.purchases) : 0) + 1,
  };
  state.stats.insurancePurchases = clampInt(state.stats.insurancePurchases) + 1;
  recordEvent(state, {
    type: 'insurance-purchased',
    at: now,
    amount: premium,
    currency: quote.currency,
    message: `${tier.name} bought for ${quote.district.name} — ${Math.round(tier.coverage * 100)}% of its repairs covered.`,
    outcome: `Active for ${tier.days} in-game days`,
    severity: 'good',
  });
  return {
    ok: true,
    premium,
    currency: quote.currency,
    expiresAt,
    quote: insuranceQuote(state, cityId, districtId, now),
  };
}
