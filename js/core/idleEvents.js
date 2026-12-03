/**
 * Sporadic weather and Kaiju incidents.
 *
 * Scheduling lives in `state.crisis.idle`, so a reload cannot reroll an
 * approaching front or monster. Damage lives on each business, is included in
 * city snapshots, and only reduces output until it is repaired.
 */

import { BUSINESS_BY_ID, DISTRICT_BY_ID, DISTRICTS, GAME } from '../data/config.js';
import { CITY_BY_ID } from '../data/world.js';
import {
  KAIJU,
  WEATHER,
  createDamageState,
  cityIncidentScale,
  normalizeIdleEventState,
  randomBetween,
  shuffled,
  weightedPick,
} from '../data/idleEvents.js';
import { AUTO_REPAIR } from '../data/managers.js';
import { balanceOf, spendMoney } from './economy.js';
import { currencyOfBusiness, grossIncomeOf, isOperational } from './business.js';
import {
  clearReinforcements,
  consumeReinforcement,
  incomingIncident,
  insuranceCoverage,
} from './incidentSupport.js';
import { recordEvent } from './events.js';

export function ensureIdleEventState(state, now = Date.now()) {
  state.crisis = state.crisis ?? {};
  const idle = state.crisis.idle && typeof state.crisis.idle === 'object' ? state.crisis.idle : {};
  // Repair in place so an incident pass keeps its reference across triggers.
  Object.assign(idle, normalizeIdleEventState(idle, now, state.businesses));
  state.crisis.idle = idle;
  return idle;
}

/** Open businesses that can take on a new incident. */
function damageCandidates(state) {
  return Object.values(state.businesses ?? {}).filter((business) => (
    business?.unlocked
    && business.destruction?.status !== 'destroyed'
    && business.leaseCrisis?.status !== 'foreclosed'
    && business.damage?.status !== 'damaged'
    && isOperational(business)
  ));
}

/**
 * Repair bill in the district currency. Later cities pay more, and Voidmaw's
 * corrosive cleanup costs extra, so an attack keeps its weight all game long.
 */
function repairCostFor(state, business, type, kind) {
  const def = BUSINESS_BY_ID[business.id];
  const district = DISTRICT_BY_ID[business.districtId];
  const scale = Math.max(1, Number(district?.costScale) || 1);
  const base = Math.max(100 * scale, (Number(def?.leaseBase) || 0) * scale * 0.9);
  const cityScale = cityIncidentScale(CITY_BY_ID[state.world?.activeCityId]?.number ?? 1);
  const factor = kind === 'kaiju'
    ? randomBetween(KAIJU.minRepairFactor, KAIJU.maxRepairFactor) * (Number(type.repairScale) || 1)
    : randomBetween(type.minRepairFactor, type.maxRepairFactor);
  return Math.max(1, Math.round(base * factor * cityScale));
}

/** Busiest monsters notice the highest earners; the rest strike at random. */
function pickKaijuTargets(state, candidates, count, targeting, at) {
  if (targeting !== 'busiest') return shuffled(candidates).slice(0, count);
  const pool = [...candidates]
    .sort((a, b) => grossIncomeOf(state, b, at) - grossIncomeOf(state, a, at))
    .slice(0, Math.max(count, Math.ceil(candidates.length / 2)));
  return shuffled(pool).slice(0, count);
}

function applyDamage(state, business, {
  eventId,
  kind,
  type,
  label,
  icon,
  penalty,
  repairCost,
  at,
}) {
  const currency = currencyOfBusiness(business.id);
  const entry = {
    at,
    eventId,
    kind,
    typeId: type.id,
    label,
    icon,
    penalty,
    repairCost,
    currency,
  };
  const previous = business.damage ?? createDamageState();
  business.damage = {
    ...previous,
    status: 'damaged',
    // Persist the billing currency: city travel changes the global district
    // currency, and a repair bill must not silently change currency with it.
    currency,
    kind,
    eventId,
    typeId: type.id,
    label,
    icon,
    startedAt: at,
    repairedAt: null,
    penalty,
    repairCost,
    history: [...(previous.history ?? []), entry].slice(-10),
  };
  return entry;
}

function triggerWeather(state, at) {
  const idle = state.crisis?.idle ?? ensureIdleEventState(state, at);
  const candidates = damageCandidates(state);
  if (!candidates.length) return [];

  const byDistrict = new Map();
  for (const business of candidates) {
    if (!byDistrict.has(business.districtId)) byDistrict.set(business.districtId, []);
    byDistrict.get(business.districtId).push(business);
  }
  const districtGroups = [...byDistrict.entries()].map(([districtId, businesses]) => ({
    districtId,
    businesses,
    weight: businesses.length,
  }));
  const group = weightedPick(districtGroups);
  if (!group) return [];

  const type = weightedPick(WEATHER.types);
  if (!type) return [];

  const targetCount = 1 + Math.floor(Math.random() * Math.min(WEATHER.maxTargets, group.businesses.length));
  const targets = shuffled(group.businesses).slice(0, targetCount);
  idle.weatherSeq += 1;
  const eventId = `weather-${idle.weatherSeq}`;
  const duration = randomBetween(WEATHER.minDurationDays, WEATHER.maxDurationDays) * GAME.dayMs;
  const districtName = DISTRICT_BY_ID[group.districtId]?.name ?? group.districtId;
  const event = {
    id: eventId,
    status: 'active',
    typeId: type.id,
    label: type.name,
    icon: type.icon,
    districtId: group.districtId,
    startedAt: at,
    endsAt: at + duration,
    businessIds: [],
  };

  const events = [];
  for (const business of targets) {
    const def = BUSINESS_BY_ID[business.id];
    if (consumeReinforcement(state, business)) {
      events.push(recordEvent(state, {
        type: 'incident-sheltered',
        businessId: business.id,
        businessName: def?.name ?? business.id,
        districtId: business.districtId,
        at,
        message: `${type.name} hit ${def?.name ?? business.id}, but the reinforcement held.`,
        outcome: 'No damage · output unchanged',
        severity: 'good',
      }));
      continue;
    }
    const penalty = randomBetween(type.minPenalty, type.maxPenalty);
    const repairCost = repairCostFor(state, business, type, 'weather');
    const damage = applyDamage(state, business, {
      eventId,
      kind: 'weather',
      type,
      label: type.name,
      icon: type.icon,
      penalty,
      repairCost,
      at,
    });
    event.businessIds.push(business.id);
    events.push(recordEvent(state, {
      type: 'weather-damage',
      incidentId: eventId,
      businessId: business.id,
      businessName: def?.name ?? business.id,
      districtId: business.districtId,
      at,
      amount: repairCost,
      currency: damage.currency,
      message: `${type.name} damaged ${def?.name ?? business.id} in ${districtName}. Output is down ${Math.round(penalty * 100)}% until repaired.`,
      outcome: `${Math.round(penalty * 100)}% output loss · repair ${repairCost}`,
      severity: 'warn',
      notify: true,
    }));
  }
  idle.weather = event;
  idle.lastWeatherAt = at;
  if (events.length) state.stats.weatherDamages = (state.stats.weatherDamages ?? 0) + 1;
  return events;
}

function triggerKaiju(state, at) {
  const idle = state.crisis?.idle ?? ensureIdleEventState(state, at);
  const candidates = damageCandidates(state);
  if (!candidates.length) return [];

  const monster = weightedPick(KAIJU.monsters);
  if (!monster) return [];

  // Kaiju are citywide: when two or more businesses are exposed, they always
  // hit more than one. The exact count and targets remain randomized.
  const lowestHits = candidates.length > 1 ? 2 : 1;
  const targetCount = Math.min(
    KAIJU.maxTargets,
    candidates.length,
    lowestHits + Math.floor(Math.random() * Math.max(1, KAIJU.maxTargets - lowestHits + 1)),
  );
  const targets = pickKaijuTargets(state, candidates, targetCount, monster.targeting, at);
  idle.kaijuSeq += 1;
  const eventId = `kaiju-${idle.kaijuSeq}`;
  const cityName = CITY_BY_ID[state.world?.activeCityId]?.name ?? 'the city';
  const duration = randomBetween(KAIJU.minDurationDays, KAIJU.maxDurationDays) * GAME.dayMs;
  const event = {
    id: eventId,
    status: 'active',
    monsterId: monster.id,
    label: monster.name,
    icon: monster.icon,
    tagline: monster.tagline,
    startedAt: at,
    endsAt: at + duration,
    businessIds: [],
  };

  const events = [];
  for (const business of targets) {
    const def = BUSINESS_BY_ID[business.id];
    if (consumeReinforcement(state, business)) {
      events.push(recordEvent(state, {
        type: 'incident-sheltered',
        businessId: business.id,
        businessName: def?.name ?? business.id,
        districtId: business.districtId,
        at,
        message: `${monster.name} hit ${def?.name ?? business.id}, but the reinforcement held.`,
        outcome: 'No damage · output unchanged',
        severity: 'good',
      }));
      continue;
    }
    const penalty = Math.min(
      0.95,
      randomBetween(KAIJU.minPenalty, KAIJU.maxPenalty) * (Number(monster.penaltyScale) || 1),
    );
    const repairCost = repairCostFor(state, business, monster, 'kaiju');
    const damage = applyDamage(state, business, {
      eventId,
      kind: 'kaiju',
      type: monster,
      label: monster.name,
      icon: monster.icon,
      penalty,
      repairCost,
      at,
    });
    event.businessIds.push(business.id);
    events.push(recordEvent(state, {
      type: 'kaiju-attack',
      incidentId: eventId,
      businessId: business.id,
      businessName: def?.name ?? business.id,
      districtId: business.districtId,
      at,
      amount: repairCost,
      currency: damage.currency,
      message: `${monster.name} struck ${def?.name ?? business.id} in ${cityName}. Output is down ${Math.round(penalty * 100)}% until repaired.`,
      outcome: `${Math.round(penalty * 100)}% output loss · repair ${repairCost}`,
      severity: 'critical',
      notify: true,
    }));
  }
  idle.kaiju = event;
  idle.lastKaijuAt = at;
  if (events.length) state.stats.kaijuAttacks = (state.stats.kaijuAttacks ?? 0) + 1;
  return events;
}

/**
 * Advance the incident clock. At most one weather front and one Kaiju attack can
 * resolve in a single pass, even after a long absence, so returning players are
 * not buried by an avalanche of reports.
 */
export function processIdleEvents(state, now = Date.now()) {
  const idle = ensureIdleEventState(state, now);
  const at = Math.max(0, Number(now) || 0);
  const events = [];

  // A repaired incident should stop showing as an active citywide alert even if
  // its weather window has not elapsed yet.
  for (const key of ['weather', 'kaiju']) {
    const incident = idle[key];
    if (!incident || incident.status !== 'active') continue;
    const remaining = Object.values(state.businesses ?? {}).filter((business) => (
      business.damage?.status === 'damaged' && business.damage.eventId === incident.id
    )).length;
    if (remaining === 0) {
      incident.status = 'cleared';
      incident.clearedAt = at;
    }
  }

  // At most one front and one Kaiju per pass, so a returning player gets a
  // report instead of an avalanche. A pass with nothing to damage retries sooner.
  if (at >= idle.nextWeatherAt) {
    const triggered = triggerWeather(state, at);
    events.push(...triggered);
    const wait = triggered.length
      ? randomBetween(WEATHER.minDaysBetween, WEATHER.maxDaysBetween)
      : WEATHER.retryDays;
    idle.nextWeatherAt = Math.round(at + wait * GAME.dayMs);
  }

  if (at >= idle.nextKaijuAt) {
    const triggered = triggerKaiju(state, at);
    events.push(...triggered);
    const wait = triggered.length
      ? randomBetween(KAIJU.minDaysBetween, KAIJU.maxDaysBetween)
      : KAIJU.retryDays;
    idle.nextKaijuAt = Math.round(at + wait * GAME.dayMs);
  }

  // Reinforcements only last while their warning is live; unused ones expire
  // once there is no longer an incident to brace for.
  if (!incomingIncident(state, at)) clearReinforcements(state);
  idle.processedAt = at;
  return events;
}

/** Force the next weather front or Kaiju check; used by tests and debug tools. */
export function scheduleWeather(state, at = Date.now()) {
  const idle = ensureIdleEventState(state, at);
  idle.nextWeatherAt = Math.max(0, Number(at) || 0);
  return idle.nextWeatherAt;
}

export function scheduleKaiju(state, at = Date.now()) {
  const idle = ensureIdleEventState(state, at);
  idle.nextKaijuAt = Math.max(0, Number(at) || 0);
  return idle.nextKaijuAt;
}

/** Repair quote for a damaged business, in the currency it was billed in. */
export function damageQuote(state, businessId, now = Date.now()) {
  const business = state.businesses?.[businessId];
  const damage = business?.damage;
  if (!business || damage?.status !== 'damaged') return null;
  // The damage record owns its currency: switching cities cannot silently
  // re-price an existing bill into another district's currency.
  const currency = typeof damage.currency === 'string' ? damage.currency : currencyOfBusiness(businessId);
  const repairCost = Math.max(0, Number(damage.repairCost) || 0);
  const coverage = insuranceCoverage(state, state.world?.activeCityId, business.districtId, now);
  const payable = coverage > 0
    ? Math.min(repairCost, Math.max(1, Math.round(repairCost * (1 - coverage))))
    : repairCost;
  return {
    businessId,
    businessName: BUSINESS_BY_ID[businessId]?.name ?? businessId,
    districtId: business.districtId,
    currency,
    kind: damage.kind,
    typeId: damage.typeId,
    label: damage.label,
    icon: damage.icon,
    eventId: damage.eventId ?? null,
    penalty: Math.max(0, Math.min(0.95, Number(damage.penalty) || 0)),
    repairCost,
    payable,
    coverage,
    insured: coverage > 0,
    startedAt: damage.startedAt,
    repairedAt: damage.repairedAt,
    history: damage.history ?? [],
  };
}

/** Apply one paid repair, including the incident alert and the ledger entry. */
function payRepair(state, business, quote, { at, cost, auto = false }) {
  const paid = spendMoney(state, quote.currency, cost);
  if (!paid.ok) return { ok: false, reason: 'insufficient-funds', cost, currency: quote.currency };
  business.damage = {
    ...business.damage,
    status: 'none',
    repairedAt: at,
    history: [
      ...(business.damage.history ?? []),
      {
        at,
        eventId: quote.eventId ?? business.damage.eventId,
        kind: quote.kind,
        typeId: quote.typeId,
        label: quote.label,
        icon: quote.icon,
        penalty: quote.penalty,
        repairCost: quote.repairCost,
        currency: quote.currency,
        repaired: true,
      },
    ].slice(-10),
  };
  if (quote.kind === 'kaiju') {
    state.stats.kaijuRepairs = (state.stats.kaijuRepairs ?? 0) + 1;
  } else {
    state.stats.weatherRepairs = (state.stats.weatherRepairs ?? 0) + 1;
  }
  const eventKey = quote.kind === 'kaiju' ? 'kaiju' : 'weather';
  const incident = state.crisis?.idle?.[eventKey];
  if (incident && incident.id === quote.eventId) {
    const remaining = Object.values(state.businesses ?? {}).filter((entry) => (
      entry.damage?.status === 'damaged' && entry.damage.eventId === quote.eventId
    )).length;
    if (remaining === 0) {
      incident.status = 'cleared';
      incident.clearedAt = at;
    }
  }
  const event = recordEvent(state, {
    type: quote.kind === 'kaiju' ? 'kaiju-repaired' : 'weather-repaired',
    businessId: business.id,
    businessName: quote.businessName,
    districtId: quote.districtId,
    at,
    amount: cost,
    currency: quote.currency,
    message: auto
      ? `The City Director repaired ${quote.businessName} after ${quote.label}. Full output restored.`
      : `${quote.businessName} repaired after ${quote.label}. Full output restored.`,
    outcome: `${auto ? 'Director repair' : 'Production restored'}${quote.coverage > 0 ? ` · insurance covered ${Math.round(quote.coverage * 100)}%` : ''}`,
    severity: 'good',
  });
  return { ok: true, quote, cost, event };
}

export function repairDamage(state, businessId, now = Date.now()) {
  const business = state.businesses?.[businessId];
  const quote = damageQuote(state, businessId, now);
  if (!quote || !business) return { ok: false, reason: 'no-damage' };
  if (balanceOf(state, quote.currency) < quote.payable) {
    return {
      ok: false,
      reason: 'insufficient-funds',
      cost: quote.payable,
      currency: quote.currency,
      need: quote.payable - balanceOf(state, quote.currency),
    };
  }
  return payRepair(state, business, quote, { at: now, cost: quote.payable });
}

/**
 * A hired City Director repairs affordable damage while the player is away,
 * at a small markup so manual repairs stay the cheaper option.
 */
export function autoRepairDamage(state, now = Date.now(), {
  limit = AUTO_REPAIR.maxPerPass,
  markup = AUTO_REPAIR.markup,
} = {}) {
  const cap = Math.max(0, Math.floor(Number(limit) || 0));
  const premium = Math.max(0, Number(markup) || 0);
  const damaged = Object.values(state.businesses ?? {})
    .filter((business) => business.damage?.status === 'damaged');
  const events = [];
  for (const business of damaged.slice(0, cap)) {
    const quote = damageQuote(state, business.id, now);
    if (!quote) continue;
    const cost = Math.ceil(quote.payable * (1 + premium));
    if (balanceOf(state, quote.currency) < cost) continue;
    const result = payRepair(state, business, quote, { at: now, cost, auto: true });
    if (result.ok) events.push(result.event);
  }
  return events;
}
