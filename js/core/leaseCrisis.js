/**
 * Delinquency, daily interest, bank foreclosure, liquidation and recovery.
 *
 * Interest is derived from completed calendar days since the delinquency start,
 * never accumulated per frame. That makes reloads, long offline gaps and clock
 * changes idempotent. The recovery payment settles the lease periods directly,
 * so the player is never charged twice for the same week.
 */

import { createLease, penalty } from '../../game-dev/tycoon-toolkit/src/business/leases.js';
import { BUSINESS_BY_ID, GAME } from '../data/config.js';
import { LEASE_CRISIS, createBusinessCrisis } from '../data/crisis.js';
import { recordEvent } from './events.js';
import { addMoney, balanceOf, spendMoney } from './economy.js';
import {
  currencyOfBusiness,
  districtOf,
  leaseStateOf,
  stationTypes,
  weeklyRent,
} from './business.js';

export function ensureBusinessCrisis(business) {
  const defaults = createBusinessCrisis();
  if (!business.leaseCrisis) business.leaseCrisis = {};
  if (!business.strike) business.strike = {};
  if (!business.destruction) business.destruction = {};
  for (const [key, value] of Object.entries(defaults.lease)) {
    if (business.leaseCrisis[key] === undefined) business.leaseCrisis[key] = value;
  }
  for (const [key, value] of Object.entries(defaults.strike)) {
    if (business.strike[key] === undefined) business.strike[key] = value;
  }
  for (const [key, value] of Object.entries(defaults.destruction)) {
    if (business.destruction[key] === undefined) business.destruction[key] = value;
  }
  return business.leaseCrisis;
}

export function originalLeaseAmount(business) {
  return Math.max(0, Number(business.lease?.originalAmount ?? business.lease?.amount ?? 0));
}

export function dailyInterestAmount(business) {
  return originalLeaseAmount(business) * LEASE_CRISIS.interestRate;
}

/**
 * Read-only delinquency quote used by panels and recovery dialogs.
 * `startAt` is initialised lazily from the lease grace end when needed.
 */
export function delinquencyQuote(state, businessId, now = Date.now()) {
  const business = state.businesses[businessId];
  if (!business?.unlocked || business.owned || !business.lease?.active) return null;
  if (business.destruction?.status === 'destroyed') return null;
  now = Math.max(Number(now) || 0, Number(state.crisis?.processedAt) || 0);
  const crisis = ensureBusinessCrisis(business);
  const leaseState = leaseStateOf(business, now);
  let startAt = crisis.startAt;
  if (!startAt && leaseState.status === 'delinquent') {
    startAt = leaseState.graceEndsAt ?? now;
  }
  if (!startAt) return null;
  const days = Math.max(0, Math.floor(Math.max(0, now - startAt) / GAME.dayMs));
  const originalAmount = originalLeaseAmount(business);
  const daily = dailyInterestAmount(business);
  const interest = daily * days;
  const additionalObligations = Math.max(
    0,
    Math.max(0, (leaseState.overdue?.length ?? 0) - 1) * Math.max(0, business.lease.amount) + penalty(business.lease, now).amount,
  );
  const balance = Math.round(originalAmount + interest + additionalObligations);
  const foreclosureAt = startAt + LEASE_CRISIS.foreclosureDays * GAME.dayMs;
  return {
    active: crisis.status === 'active' || (crisis.status === 'none' && leaseState.status === 'delinquent'),
    status: crisis.status === 'active' ? 'active' : leaseState.status,
    startAt,
    days,
    originalAmount,
    dailyRate: LEASE_CRISIS.interestRate,
    dailyInterest: daily,
    interest,
    additionalObligations,
    balance,
    foreclosureAt,
    foreclosureInMs: Math.max(0, foreclosureAt - now),
    foreclosureDaysLeft: Math.max(0, LEASE_CRISIS.foreclosureDays - days),
    currency: currencyOfBusiness(businessId),
    leaseState,
    foreclosed: crisis.status === 'foreclosed',
  };
}

export function foreclosureQuote(state, businessId) {
  const business = state.businesses[businessId];
  const crisis = business?.leaseCrisis;
  if (!business || crisis?.status !== 'foreclosed' || !crisis.recovery) return null;
  return {
    ...crisis.recovery,
    currency: currencyOfBusiness(businessId),
    balance: crisis.recovery.balance,
    liquidation: crisis.liquidation,
    foreclosedAt: crisis.foreclosedAt,
  };
}

export function liquidationReport(business) {
  if (business.leaseCrisis?.liquidation) return business.leaseCrisis.liquidation;
  return null;
}

/** Apply completed-day interest/warnings and foreclose at seven full days. */
export function processLeaseCrises(state, now = Date.now(), { leaseAsOf = now } = {}) {
  const events = [];
  for (const business of Object.values(state.businesses)) {
    if (!business.unlocked || business.owned || !business.lease?.active) continue;
    if (business.destruction?.status === 'destroyed') continue;
    const crisis = ensureBusinessCrisis(business);
    if (crisis.status === 'foreclosed') continue;

    const leaseState = leaseStateOf(business, leaseAsOf);
    if (crisis.status !== 'active') {
      if (leaseState.status !== 'delinquent') continue;
      crisis.status = 'active';
      crisis.startAt = leaseState.graceEndsAt ?? now;
      crisis.days = 0;
      crisis.interest = 0;
      crisis.lastInterestDay = 0;
      crisis.notifiedDay = 0;
      events.push(recordEvent(state, {
        type: 'lease-delinquent',
        businessId: business.id,
        businessName: BUSINESS_BY_ID[business.id]?.name,
        districtId: business.districtId,
        at: now,
        message: 'Lease payment failed — delinquency has started.',
        outcome: 'Delinquency opened',
        severity: 'warn',
      }));
    }

    const quote = delinquencyQuote(state, business.id, now);
    if (!quote) continue;
    const summary = BUSINESS_BY_ID[business.id];
    if (quote.days > crisis.lastInterestDay) {
      const first = crisis.lastInterestDay + 1;
      const last = Math.min(quote.days, LEASE_CRISIS.foreclosureDays);
      for (let day = first; day <= last; day += 1) {
        const notify = LEASE_CRISIS.warningDays.includes(day) || day === LEASE_CRISIS.foreclosureDays;
        events.push(recordEvent(state, {
          type: 'lease-interest',
          businessId: business.id,
          businessName: summary?.name,
          districtId: business.districtId,
          at: quote.startAt + day * GAME.dayMs,
          amount: quote.dailyInterest,
          currency: quote.currency,
          message: day >= LEASE_CRISIS.foreclosureDays
            ? 'Foreclosure day reached.'
            : `Delinquency day ${day}: ${quote.dailyInterest} interest accrued.`,
          outcome: day >= LEASE_CRISIS.foreclosureDays ? 'Foreclosure pending' : 'Interest accrued',
          severity: day >= 6 ? 'critical' : day >= 3 ? 'bad' : 'warn',
          notify,
        }));
      }
      crisis.lastInterestDay = quote.days;
      crisis.notifiedDay = Math.max(crisis.notifiedDay, quote.days);
    }
    crisis.days = Math.max(crisis.days, quote.days);
    crisis.interest = Math.max(crisis.interest, quote.interest);
    if (now >= quote.foreclosureAt) {
      const result = forecloseBusiness(state, business.id, now);
      events.push(...result.events);
    }
  }
  return events;
}

export function forecloseBusiness(state, businessId, now = Date.now()) {
  const business = state.businesses[businessId];
  const crisis = business?.leaseCrisis;
  if (!business || crisis?.status === 'foreclosed') return { ok: false, reason: 'already-foreclosed', events: [] };
  const quote = crisis?.recovery ? {
    originalAmount: crisis.recovery.originalAmount,
    interest: crisis.recovery.interest,
    additionalObligations: crisis.recovery.additionalObligations,
    balance: crisis.recovery.balance,
    days: crisis.recovery.days,
    startAt: crisis.recovery.startAt,
    dailyInterest: crisis.recovery.dailyInterest,
  } : delinquencyQuote(state, businessId, now);
  if (!quote) return { ok: false, reason: 'no-delinquency', events: [] };

  const currency = currencyOfBusiness(businessId);
  const types = stationTypes(businessId);
  const rows = business.stations
    .map((station, index) => {
      if (!station.units) return null;
      const originalPrice = types[index]?.baseCost ?? 0;
      const payout = Math.round(originalPrice * LEASE_CRISIS.liquidationRate) * station.units;
      return { index, name: types[index]?.name ?? `Station ${index + 1}`, units: station.units, originalPrice, payout };
    })
    .filter(Boolean);
  const proceeds = rows.reduce((sum, row) => sum + row.payout, 0);
  if (proceeds > 0) addMoney(state, currency, proceeds);
  business.stations = business.stations.map((station) => ({ ...station, units: 0, upgrades: 0 }));
  business.lease = {
    ...business.lease,
    active: false,
    terminatedAt: now,
    terminationReason: 'foreclosure',
  };
  // A bank seizure ends any labor dispute at the same property; the strike
  // guard prevents a foreclosed shell from later "rebelling" again.
  if (business.strike?.status === 'active') {
    business.strike.status = 'cancelled';
    business.strike.resolvedAt = now;
  }
  crisis.status = 'foreclosed';
  crisis.foreclosedAt = now;
  crisis.recovery = {
    ...quote,
    balance: quote.balance,
    currency,
    paid: false,
  };
  crisis.liquidation = {
    at: now,
    currency,
    proceeds,
    rows,
    stationCount: rows.reduce((sum, row) => sum + row.units, 0),
    paid: true,
  };
  state.stats.foreclosures = (state.stats.foreclosures ?? 0) + 1;
  state.stats.foreclosedStations = (state.stats.foreclosedStations ?? 0) + crisis.liquidation.stationCount;
  const businessName = BUSINESS_BY_ID[businessId]?.name ?? businessId;
  const events = [
    recordEvent(state, {
      type: 'bank-foreclosure',
      businessId,
      businessName,
      districtId: business.districtId,
      at: now,
      message: `The bank foreclosed ${businessName} after 7 delinquent days.`,
      outcome: 'Business foreclosed',
      severity: 'critical',
      notify: true,
    }),
    recordEvent(state, {
      type: 'station-liquidation',
      businessId,
      businessName,
      districtId: business.districtId,
      at: now,
      amount: proceeds,
      currency,
      message: `${crisis.liquidation.stationCount} station(s) liquidated for 25% of original price.`,
      outcome: `Liquidation proceeds ${proceeds} ${currency}`,
      severity: 'bad',
      notify: proceeds > 0,
    }),
    recordEvent(state, {
      type: 'foreclosure-recovery-available',
      businessId,
      businessName,
      districtId: business.districtId,
      at: now,
      amount: quote.balance,
      currency,
      message: 'The business can be recovered by paying the recovery balance.',
      outcome: 'Recovery available',
      severity: 'warn',
      notify: true,
    }),
  ];
  return { ok: true, quote, liquidation: crisis.liquidation, events };
}

/** Pay the delinquent balance, settle every due period and reset the timer. */
export function recoverDelinquent(state, businessId, now = Date.now()) {
  const business = state.businesses[businessId];
  now = Math.max(Number(now) || 0, Number(state.crisis?.processedAt) || 0);
  const quote = delinquencyQuote(state, businessId, now);
  if (!business || !quote || business.leaseCrisis?.status === 'foreclosed') {
    return { ok: false, reason: 'not-delinquent' };
  }
  if (balanceOf(state, quote.currency) < quote.balance) {
    return { ok: false, reason: 'insufficient-funds', cost: quote.balance, currency: quote.currency, need: quote.balance - balanceOf(state, quote.currency) };
  }
  const paid = spendMoney(state, quote.currency, quote.balance);
  if (!paid.ok) return { ok: false, reason: 'insufficient-funds', cost: quote.balance, currency: quote.currency };

  const due = Math.max(0, Math.floor((now - business.lease.startAt) / business.lease.periodMs));
  const periods = new Set(business.lease.paidPeriods ?? []);
  for (let period = 1; period <= due; period += 1) periods.add(period);
  business.lease = {
    ...business.lease,
    paidPeriods: [...periods].sort((a, b) => a - b),
    totalPaid: (business.lease.totalPaid ?? 0) + quote.balance,
    lastPaidAt: now,
    active: true,
  };
  business.leaseCrisis = {
    ...ensureBusinessCrisis(business),
    status: 'none',
    startAt: null,
    days: 0,
    interest: 0,
    lastInterestDay: 0,
    notifiedDay: 0,
    recoveredAt: now,
  };
  state.stats.leaseRecoveries = (state.stats.leaseRecoveries ?? 0) + 1;
  const event = recordEvent(state, {
    type: 'lease-recovered',
    businessId,
    businessName: BUSINESS_BY_ID[businessId]?.name ?? businessId,
    districtId: business.districtId,
    at: now,
    amount: quote.balance,
    currency: quote.currency,
    message: 'Delinquency cleared and the lease schedule reset.',
    outcome: 'Business recovered',
    severity: 'good',
  });
  return { ok: true, quote, event };
}

/** Pay the foreclosure recovery balance. Stations and workers are not restored. */
export function recoverForeclosed(state, businessId, now = Date.now()) {
  const business = state.businesses[businessId];
  const quote = foreclosureQuote(state, businessId);
  if (!business || !quote || business.leaseCrisis?.status !== 'foreclosed') {
    return { ok: false, reason: 'not-foreclosed' };
  }
  if (balanceOf(state, quote.currency) < quote.balance) {
    return { ok: false, reason: 'insufficient-funds', cost: quote.balance, currency: quote.currency, need: quote.balance - balanceOf(state, quote.currency) };
  }
  const paid = spendMoney(state, quote.currency, quote.balance);
  if (!paid.ok) return { ok: false, reason: 'insufficient-funds', cost: quote.balance, currency: quote.currency };
  const original = Math.max(1, quote.originalAmount);
  business.lease = createLease({
    id: `${business.id}-lease`,
    buildingId: business.id,
    amount: original,
    startAt: now,
    periodMs: GAME.weekMs,
    graceMs: GAME.weekMs * GAME.graceWeeks,
    penaltyRate: business.lease?.penaltyRate ?? 0,
    maxPenaltyRate: business.lease?.maxPenaltyRate ?? 0,
  });
  business.lease.originalAmount = original;
  const recoveryRecord = business.leaseCrisis.recovery
    ? { ...business.leaseCrisis.recovery, paid: true, paidAt: now }
    : null;
  business.leaseCrisis = {
    ...ensureBusinessCrisis(business),
    status: 'none',
    startAt: null,
    days: 0,
    interest: 0,
    lastInterestDay: 0,
    notifiedDay: 0,
    recoveredAt: now,
    recoveryPaid: quote.balance,
    recovery: recoveryRecord,
  };
  business.leaseCrisis.liquidation = quote.liquidation;
  business.unlocked = true;
  state.stats.foreclosureRecoveries = (state.stats.foreclosureRecoveries ?? 0) + 1;
  const event = recordEvent(state, {
    type: 'foreclosure-recovered',
    businessId,
    businessName: BUSINESS_BY_ID[businessId]?.name ?? businessId,
    districtId: business.districtId,
    at: now,
    amount: quote.balance,
    currency: quote.currency,
    message: 'Foreclosed business recovered. Liquidated stations must be repurchased.',
    outcome: 'Business recovered',
    severity: 'good',
  });
  return { ok: true, quote, event };
}
