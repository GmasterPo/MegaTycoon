/**
 * Worker strikes, escalating settlements, rebellion and rebuilding.
 *
 * Scheduling is stored in `state.crisis.nextStrike` (including the chosen
 * business), so a reload cannot reroll the event. All escalation is derived
 * from the saved strike start and completed calendar days.
 */

import { createLease } from '../../game-dev/tycoon-toolkit/src/business/leases.js';
import { BUSINESS_BY_ID, DISTRICT_BY_ID, GAME, RARITY_BY_ID } from '../data/config.js';
import { STRIKE, createBusinessCrisis } from '../data/crisis.js';
import { recordEvent } from './events.js';
import { balanceOf, spendMoney } from './economy.js';
import {
  currencyOfBusiness,
  incomeOf,
  isOperational,
  leaseStateOf,
} from './business.js';

export function ensureStrikeState(business) {
  const defaults = createBusinessCrisis();
  if (!business.strike) business.strike = {};
  if (!business.destruction) business.destruction = {};
  for (const [key, value] of Object.entries(defaults.strike)) {
    if (business.strike[key] === undefined) business.strike[key] = value;
  }
  for (const [key, value] of Object.entries(defaults.destruction)) {
    if (business.destruction[key] === undefined) business.destruction[key] = value;
  }
  return business.strike;
}

export function assignedWorkers(state, business) {
  return (business.assignments ?? []).map((id) => (id ? state.workers[id] : null)).filter(Boolean);
}

/** A strike only targets an open, operational, non-delinquent business with staff. */
export function strikeEligible(state, business, now = Date.now()) {
  if (!business?.unlocked) return false;
  if (business.leaseCrisis?.status === 'foreclosed') return false;
  if (business.destruction?.status === 'destroyed') return false;
  if (business.strike?.status === 'active') return false;
  if (!isOperational(business)) return false;
  if (leaseStateOf(business, now).status === 'delinquent') return false;
  return assignedWorkers(state, business).length > 0;
}

function eligibleBusinesses(state, now) {
  return Object.values(state.businesses).filter((business) => strikeEligible(state, business, now));
}

function randomBetween(min, max) {
  return min + Math.random() * Math.max(0, max - min);
}

export function activeStrikeBusiness(state) {
  return Object.values(state.businesses).find((business) => business.strike?.status === 'active') ?? null;
}

export function scheduleNextStrike(state, now = Date.now(), { first = false } = {}) {
  state.crisis = state.crisis ?? {};
  const eligible = eligibleBusinesses(state, now);
  const days = first
    ? randomBetween(STRIKE.firstMinDays, STRIKE.firstMaxDays)
    : randomBetween(STRIKE.minDaysBetween, STRIKE.maxDaysBetween);
  const chosen = eligible.length ? eligible[Math.floor(Math.random() * eligible.length)] : null;
  state.crisis.nextStrike = {
    at: Math.round(now + Math.max(STRIKE.retryDays, days) * GAME.dayMs),
    businessId: chosen?.id ?? null,
  };
  return state.crisis.nextStrike;
}

/** Base settlement in the district's own currency. */
export function baseSettlementFor(state, business, now = Date.now()) {
  const def = BUSINESS_BY_ID[business.id];
  const district = DISTRICT_BY_ID[def.districtId];
  const workers = assignedWorkers(state, business);
  const workerPower = workers.reduce((sum, worker) => {
    const rarity = RARITY_BY_ID[worker.rarity];
    const rarityFactor = 1 + (rarity?.bonus ?? 0) * 10;
    const levelFactor = 1 + Math.max(0, worker.level - 1) * 0.08;
    return sum + rarityFactor * levelFactor;
  }, 0);
  const income = incomeOf(state, business, now);
  const vp = Math.max(0, business.vp?.level ?? 0);
  const raw = def.leaseBase * district.costScale * STRIKE.baseLeaseFactor
    + income * STRIKE.incomeSeconds
    + workerPower * STRIKE.workerFactor * Math.sqrt(district.costScale)
    + vp * def.leaseBase * district.costScale * STRIKE.vpFactor;
  return Math.max(1, Math.round(raw));
}

export function strikeQuote(state, businessId, now = Date.now()) {
  const business = state.businesses[businessId];
  if (!business?.strike || business.strike.status !== 'active') return null;
  now = Math.max(Number(now) || 0, Number(state.crisis?.processedAt) || 0);
  const strike = business.strike;
  const elapsedMs = Math.max(0, now - strike.startAt);
  const days = Math.floor(elapsedMs / GAME.dayMs);
  const stage = Math.min(STRIKE.settlementMultipliers.length - 1, days);
  const multiplier = STRIKE.settlementMultipliers[stage];
  const rebellionAt = strike.rebellionAt ?? strike.startAt + STRIKE.rebellionDays * GAME.dayMs;
  const currentCost = Math.round(strike.baseCost * multiplier);
  return {
    businessId,
    businessName: BUSINESS_BY_ID[businessId]?.name ?? businessId,
    districtId: business.districtId,
    currency: currencyOfBusiness(businessId),
    startAt: strike.startAt,
    days,
    stage,
    multiplier,
    baseCost: strike.baseCost,
    currentCost,
    rebellionAt,
    rebellionInMs: Math.max(0, rebellionAt - now),
    rebellionDaysLeft: Math.max(0, Math.ceil((rebellionAt - now) / GAME.dayMs)),
    workers: assignedWorkers(state, business).length,
    status: strike.status,
  };
}

function startStrike(state, business, at, now) {
  const crisis = state.crisis;
  crisis.strikeSeq = (crisis.strikeSeq ?? 0) + 1;
  const strike = ensureStrikeState(business);
  const baseCost = baseSettlementFor(state, business, now);
  strike.status = 'active';
  strike.eventId = `strike-${crisis.strikeSeq}-${business.id}`;
  strike.startAt = at;
  strike.baseCost = baseCost;
  strike.stage = 0;
  strike.currentCost = baseCost;
  strike.rebellionAt = at + STRIKE.rebellionDays * GAME.dayMs;
  strike.resolvedAt = null;
  crisis.lastStrikeAt = at;
  crisis.nextStrike = null;
  return recordEvent(state, {
    type: 'strike-start',
    businessId: business.id,
    businessName: BUSINESS_BY_ID[business.id]?.name,
    districtId: business.districtId,
    at,
    amount: baseCost,
    currency: currencyOfBusiness(business.id),
    message: `Workers at ${BUSINESS_BY_ID[business.id]?.name ?? business.id} are on strike. Production has stopped.`,
    outcome: 'Strike active',
    severity: 'critical',
    notify: true,
  });
}

function advanceStrike(state, business, now) {
  const events = [];
  const quote = strikeQuote(state, business.id, now);
  if (!quote) return events;
  const strike = business.strike;
  if (now >= quote.rebellionAt) {
    events.push(...rebelBusiness(state, business.id, now));
    return events;
  }
  if (quote.stage > strike.stage) {
    strike.stage = quote.stage;
    strike.currentCost = quote.currentCost;
    events.push(recordEvent(state, {
      type: 'strike-escalation',
      businessId: business.id,
      businessName: quote.businessName,
      districtId: business.districtId,
      at: now,
      amount: quote.currentCost,
      currency: quote.currency,
      message: `Strike settlement escalated to ${Math.round(quote.multiplier * 100)}% after ${quote.days} day(s).`,
      outcome: 'Settlement increased',
      severity: quote.stage >= 5 ? 'critical' : 'warn',
      notify: quote.stage === 1 || quote.stage === 3 || quote.stage === 6,
    }));
  } else {
    strike.currentCost = quote.currentCost;
  }
  return events;
}

export function strikeQuoteForActive(state, now = Date.now()) {
  const business = activeStrikeBusiness(state);
  return business ? strikeQuote(state, business.id, now) : null;
}

export function processStrikes(state, now = Date.now()) {
  const events = [];
  state.crisis = state.crisis ?? {};
  let active = activeStrikeBusiness(state);
  if (active) {
    events.push(...advanceStrike(state, active, now));
    return events;
  }

  if (!state.crisis.nextStrike) scheduleNextStrike(state, now, { first: true });
  const scheduled = state.crisis.nextStrike;
  if (!scheduled || now < scheduled.at) return events;

  let business = scheduled.businessId ? state.businesses[scheduled.businessId] : null;
  if (!business || !strikeEligible(state, business, now)) {
    const eligible = eligibleBusinesses(state, now);
    business = eligible.length ? eligible[Math.floor(Math.random() * eligible.length)] : null;
  }
  if (!business) {
    state.crisis.nextStrike = {
      at: now + STRIKE.retryDays * GAME.dayMs,
      businessId: null,
    };
    return events;
  }

  const startAt = scheduled.at;
  events.push(startStrike(state, business, startAt, now));
  if (now - startAt >= STRIKE.rebellionDays * GAME.dayMs) {
    events.push(...rebelBusiness(state, business.id, now));
  } else {
    events.push(...advanceStrike(state, business, now));
  }
  return events;
}

export function settleStrike(state, businessId, now = Date.now()) {
  const business = state.businesses[businessId];
  now = Math.max(Number(now) || 0, Number(state.crisis?.processedAt) || 0);
  const quote = strikeQuote(state, businessId, now);
  if (!business || !quote) return { ok: false, reason: 'no-active-strike' };
  if (now >= quote.rebellionAt) return { ok: false, reason: 'rebellion-started' };
  if (balanceOf(state, quote.currency) < quote.currentCost) {
    return {
      ok: false,
      reason: 'insufficient-funds',
      cost: quote.currentCost,
      currency: quote.currency,
      need: quote.currentCost - balanceOf(state, quote.currency),
    };
  }
  const paid = spendMoney(state, quote.currency, quote.currentCost);
  if (!paid.ok) return { ok: false, reason: 'insufficient-funds', cost: quote.currentCost, currency: quote.currency };
  const strike = business.strike;
  strike.status = 'settled';
  strike.stage = quote.stage;
  strike.currentCost = quote.currentCost;
  strike.resolvedAt = now;
  state.stats.strikesSettled = (state.stats.strikesSettled ?? 0) + 1;
  const event = recordEvent(state, {
    type: 'strike-settled',
    businessId,
    businessName: quote.businessName,
    districtId: business.districtId,
    at: now,
    amount: quote.currentCost,
    currency: quote.currency,
    message: `Strike settled at ${Math.round(quote.multiplier * 100)}% of base cost.`,
    outcome: 'Production restored',
    severity: 'good',
  });
  scheduleNextStrike(state, now);
  return { ok: true, quote, event };
}

export function rebuildCostFor(state, business, now = Date.now(), stationsLostOverride = null) {
  const def = BUSINESS_BY_ID[business.id];
  const district = DISTRICT_BY_ID[def.districtId];
  const base = Math.max(def.unlockCost ?? 0, def.leaseBase * 10, 500 * district.costScale);
  const stationsLost = Math.max(0, stationsLostOverride ?? business.destruction?.stationsLost ?? 0);
  const vp = Math.max(0, Math.min(60, business.vp?.level ?? 0));
  const surcharge = base * (STRIKE.rebuildStationSurcharge * stationsLost + STRIKE.rebuildVpSurcharge * vp);
  return Math.max(1, Math.round(base * STRIKE.rebuildBaseRatio + surcharge));
}

export function rebuildQuote(state, businessId) {
  const business = state.businesses[businessId];
  if (!business || business.destruction?.status !== 'destroyed') return null;
  const currency = currencyOfBusiness(businessId);
  const cost = business.destruction.rebuildCost || rebuildCostFor(state, business);
  return {
    businessId,
    businessName: BUSINESS_BY_ID[businessId]?.name ?? businessId,
    districtId: business.districtId,
    currency,
    cost,
    balance: balanceOf(state, currency),
    shortage: Math.max(0, cost - balanceOf(state, currency)),
    destroyedAt: business.destruction.at,
    reason: business.destruction.reason,
    stationsLost: business.destruction.stationsLost,
    workersLost: business.destruction.workersLost?.length ?? 0,
  };
}

/** Ignored strike reaches day seven: workers destroy the business. */
export function rebelBusiness(state, businessId, now = Date.now()) {
  const business = state.businesses[businessId];
  const strike = business?.strike;
  if (!business || strike?.status === 'rebellion' || business.destruction?.status === 'destroyed') {
    return [];
  }
  const quote = strikeQuote(state, businessId, now);
  const workers = assignedWorkers(state, business);
  const stationCount = business.stations.reduce((sum, station) => sum + (station.units > 0 ? station.units : 0), 0);
  const rebuildCost = rebuildCostFor(state, business, now, stationCount);
  strike.status = 'rebellion';
  strike.resolvedAt = now;
  strike.currentCost = quote?.currentCost ?? strike.currentCost;
  business.destruction = {
    ...createBusinessCrisis().destruction,
    status: 'destroyed',
    at: now,
    reason: 'Worker rebellion after seven unresolved strike days',
    rebuildCost,
    stationsLost: stationCount,
    workersLost: workers.map((worker) => worker.id),
  };
  business.stations = business.stations.map((station) => ({ ...station, units: 0, upgrades: 0 }));
  business.assignments = business.assignments.map(() => null);
  for (const worker of workers) {
    delete state.workers[worker.id];
  }
  state.workerOrder = state.workerOrder.filter((id) => state.workers[id]);
  business.lease = business.lease
    ? { ...business.lease, active: false, terminatedAt: now, terminationReason: 'rebellion' }
    : null;
  business.leaseCrisis = business.leaseCrisis
    ? { ...business.leaseCrisis, status: 'none', startAt: null, days: 0, interest: 0 }
    : business.leaseCrisis;
  state.stats.rebellions = (state.stats.rebellions ?? 0) + 1;
  const name = BUSINESS_BY_ID[businessId]?.name ?? businessId;
  scheduleNextStrike(state, now);
  return [
    recordEvent(state, {
      type: 'worker-rebellion',
      businessId,
      businessName: name,
      districtId: business.districtId,
      at: now,
      message: `After seven ignored days, the workforce at ${name} rebelled and wrecked the business.`,
      outcome: 'Workers lost',
      severity: 'critical',
      notify: true,
    }),
    recordEvent(state, {
      type: 'business-destroyed',
      businessId,
      businessName: name,
      districtId: business.districtId,
      at: now,
      amount: rebuildCost,
      currency: currencyOfBusiness(businessId),
      message: 'The business is ruined. Rebuild it to restore access.',
      outcome: `Rebuild cost ${rebuildCost}`,
      severity: 'critical',
      notify: true,
    }),
  ];
}

export function rebuildBusiness(state, businessId, now = Date.now()) {
  const quote = rebuildQuote(state, businessId);
  const business = state.businesses[businessId];
  if (!quote || !business) return { ok: false, reason: 'not-destroyed' };
  if (balanceOf(state, quote.currency) < quote.cost) {
    return { ok: false, reason: 'insufficient-funds', cost: quote.cost, currency: quote.currency, need: quote.shortage };
  }
  const paid = spendMoney(state, quote.currency, quote.cost);
  if (!paid.ok) return { ok: false, reason: 'insufficient-funds', cost: quote.cost, currency: quote.currency };
  const rebuildHistory = [
    ...(business.destruction.rebuildHistory ?? []),
    {
      at: now,
      cost: quote.cost,
      currency: quote.currency,
      stationsLost: business.destruction.stationsLost ?? 0,
      workersLost: business.destruction.workersLost?.length ?? 0,
    },
  ].slice(-20);
  business.destruction = {
    ...business.destruction,
    status: 'none',
    rebuiltAt: now,
    rebuildHistory,
  };
  business.strike = {
    ...createBusinessCrisis().strike,
    status: 'none',
    resolvedAt: now,
  };
  if (business.owned) {
    business.lease = null;
  } else {
    const amount = Math.max(1, BUSINESS_BY_ID[businessId].leaseBase);
    business.lease = createLease({
      id: `${business.id}-lease`,
      buildingId: business.id,
      amount,
      startAt: now,
      periodMs: GAME.weekMs,
      graceMs: GAME.weekMs * GAME.graceWeeks,
    });
    business.lease.originalAmount = amount;
  }
  business.leaseCrisis = createBusinessCrisis().lease;
  business.unlocked = true;
  state.stats.rebuilds = (state.stats.rebuilds ?? 0) + 1;
  const event = recordEvent(state, {
    type: 'business-rebuilt',
    businessId,
    businessName: quote.businessName,
    districtId: business.districtId,
    at: now,
    amount: quote.cost,
    currency: quote.currency,
    message: 'Business rebuilt. Stations and workers must be replaced.',
    outcome: 'Operations available',
    severity: 'good',
  });
  return { ok: true, quote, event };
}

/** Central scheduler entry used by the world crisis processor. */
export function processStrikeSystem(state, now = Date.now()) {
  return processStrikes(state, now);
}
