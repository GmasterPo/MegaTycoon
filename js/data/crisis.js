/**
 * Crisis mechanics configuration and state factories.
 *
 * All deadlines are expressed in in-game calendar days. Interest is based on
 * completed days only, so partial days never double-charge. A 3-minute day keeps
 * the prototype playable while still making the weekly lease clock independent.
 */

import { createIdleEventState } from './idleEvents.js';

export const LEASE_CRISIS = Object.freeze({
  /** Fixed interest per calendar day, as a share of the original weekly rent. */
  interestRate: 0.062,
  /** Delinquency starts after the toolkit grace window and forecloses on day 7. */
  foreclosureDays: 7,
  /** Warning days used for notifications; day 7 is the foreclosure itself. */
  warningDays: Object.freeze([1, 3, 5, 6]),
  /** Bank pays this share of each station's original purchase price. */
  liquidationRate: 0.25,
});

export const STRIKE = Object.freeze({
  /** Random interval between resolved strikes, in calendar days. */
  minDaysBetween: 2,
  maxDaysBetween: 5,
  /** First strike is scheduled within this window after a fresh game. */
  firstMinDays: 1.5,
  firstMaxDays: 3.5,
  /** Retry delay when the scheduled business is no longer eligible. */
  retryDays: 1,
  /** Unresolved strikes rebel after seven full calendar days. */
  rebellionDays: 7,
  /** Settlement escalation by completed strike day (0..6). */
  settlementMultipliers: Object.freeze([1, 1.25, 1.75, 2.5, 3.5, 5, 7]),
  /** Base settlement = lease factor + income seconds + worker factor + VP factor. */
  baseLeaseFactor: 0.9,
  incomeSeconds: 45,
  workerFactor: 90,
  vpFactor: 0.03,
  /** Rebuild = establishment × 0.5 + surcharge for lost stations / VP progress. */
  rebuildBaseRatio: 0.5,
  rebuildStationSurcharge: 0.05,
  rebuildVpSurcharge: 0.01,
});

export function createBusinessCrisis() {
  return {
    lease: {
      status: 'none',
      startAt: null,
      days: 0,
      interest: 0,
      lastInterestDay: 0,
      notifiedDay: 0,
      foreclosedAt: null,
      recovery: null,
      liquidation: null,
    },
    strike: {
      status: 'none',
      eventId: null,
      startAt: null,
      baseCost: 0,
      stage: 0,
      currentCost: 0,
      rebellionAt: null,
      resolvedAt: null,
    },
    destruction: {
      status: 'none',
      at: null,
      reason: null,
      rebuildCost: 0,
      rebuiltAt: null,
      stationsLost: 0,
      workersLost: [],
      rebuildHistory: [],
    },
  };
}

export function createCrisisState(now = Date.now()) {
  return {
    processedAt: now,
    eventSeq: 0,
    history: [],
    nextStrike: null,
    lastStrikeAt: null,
    strikeSeq: 0,
    idle: createIdleEventState(now),
  };
}
