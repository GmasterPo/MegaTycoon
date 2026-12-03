/**
 * World crisis processor: one call advances lease delinquency, strikes,
 * escalation and rebellion against the same effective timestamp. Returning the
 * newly recorded events lets the UI notify without re-reading the whole log.
 */

import { createCrisisState } from '../data/crisis.js';
import { processLeaseCrises } from './leaseCrisis.js';
import { processStrikeSystem } from './strike.js';

export function ensureCrisisState(state, now = Date.now()) {
  state.crisis = { ...createCrisisState(now), ...(state.crisis ?? {}) };
  state.crisis.history = (Array.isArray(state.crisis.history) ? state.crisis.history.slice(-120) : [])
    .map((event) => ({
      ...event,
      incidentId: typeof event.incidentId === 'string' ? event.incidentId : null,
      notify: event.notify !== false,
    }));
  return state.crisis;
}

/**
 * Clock rollback is ignored: the effective time is never earlier than the last
 * processed time. This prevents interest/foreclosure bypass by moving the clock
 * backwards; history remains derived from saved timestamps.
 */
export function processCrises(state, now = Date.now(), { leaseAsOf = now } = {}) {
  const crisis = ensureCrisisState(state, now);
  const effectiveNow = Math.max(Number(now) || 0, Number(crisis.processedAt) || 0);
  const events = [
    ...processLeaseCrises(state, effectiveNow, { leaseAsOf: Math.min(leaseAsOf, effectiveNow) }),
    ...processStrikeSystem(state, effectiveNow),
  ];
  crisis.processedAt = Math.max(Number(crisis.processedAt) || 0, effectiveNow, Number(now) || 0);
  return { events, now: effectiveNow };
}

export {
  delinquencyQuote,
  foreclosureQuote,
  liquidationReport,
  recoverDelinquent,
  recoverForeclosed,
  dailyInterestAmount,
  originalLeaseAmount,
  forecloseBusiness,
} from './leaseCrisis.js';

export {
  activeStrikeBusiness,
  assignedWorkers,
  baseSettlementFor,
  processStrikeSystem,
  rebuildBusiness,
  rebuildCostFor,
  rebuildQuote,
  settleStrike,
  strikeEligible,
  strikeQuote,
  strikeQuoteForActive,
  scheduleNextStrike,
} from './strike.js';

export {
  autoRepairDamage,
  damageQuote,
  ensureIdleEventState,
  processIdleEvents,
  repairDamage,
  scheduleKaiju,
  scheduleWeather,
} from './idleEvents.js';

export {
  buyInsurance,
  buyReinforcement,
  buySirens,
  incomingIncident,
  insuranceCoverage,
  insuranceQuote,
  reinforcementQuote,
  sirensQuote,
} from './incidentSupport.js';
