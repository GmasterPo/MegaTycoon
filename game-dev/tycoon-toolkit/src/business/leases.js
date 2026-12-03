/**
 * Leases: recurring (default weekly) rent on a leased building.
 *
 * Guarantees:
 * - Billing is period-indexed. Period N exists once its due date has passed and
 *   is recorded in `paidPeriods`, so paying the same period twice is impossible.
 * - Grace periods are explicit: a lease is `current`, `grace` or `delinquent`.
 * - Every function is pure and returns a new lease object.
 */

import { DEFAULT_CONFIG, TIME } from '../config.js';

/**
 * Create a lease.
 *
 * @param {object} options
 * @param {string} options.id lease id (also used as the billing idempotency key)
 * @param {number} options.amount rent per period
 * @param {number} [options.startAt] epoch ms when the lease starts
 * @param {number} [options.periodMs] billing period (default: one week)
 * @param {number} [options.graceMs] grace period after a due date
 * @param {string} [options.buildingId] optional link to a building
 */
export function createLease(options = {}) {
  if (!options.id) throw new Error('lease requires an id');
  const config = options.config ?? DEFAULT_CONFIG;
  const periodMs = Math.max(TIME.second, Number(options.periodMs ?? config.lease.periodMs) || config.lease.periodMs);
  const startAt = Number(options.startAt ?? Date.now());
  return {
    id: String(options.id),
    buildingId: options.buildingId ?? null,
    amount: Math.max(0, Number(options.amount ?? 0) || 0),
    periodMs,
    graceMs: Math.max(0, Number(options.graceMs ?? config.lease.graceMs) || 0),
    penaltyRate: Number(options.penaltyRate ?? config.lease.penaltyRate) || 0,
    maxPenaltyRate: Number(options.maxPenaltyRate ?? config.lease.maxPenaltyRate) || 0,
    startAt,
    active: options.active !== false,
    paidPeriods: [...(options.paidPeriods ?? [])].sort((a, b) => a - b),
    totalPaid: Math.max(0, Number(options.totalPaid ?? 0) || 0),
    lastPaidAt: options.lastPaidAt ?? null,
    terminatedAt: options.terminatedAt ?? null,
  };
}

/** Due timestamp of period `period` (1-based; period 1 is one period after start). */
export function periodDueAt(lease, period) {
  return lease.startAt + Math.max(1, Math.floor(period)) * lease.periodMs;
}

/** How many periods have come due by `now` (never negative). */
export function periodsDue(lease, now = Date.now()) {
  if (now < lease.startAt) return 0;
  return Math.max(0, Math.floor((now - lease.startAt) / lease.periodMs));
}

/** Period index that `now` falls inside (0 = before the first payment). */
export function currentPeriod(lease, now = Date.now()) {
  return periodsDue(lease, now);
}

/** True when a specific period has been paid. */
export function isPeriodPaid(lease, period) {
  return lease.paidPeriods.includes(period);
}

/** Unpaid periods that are already due, oldest first. */
export function overduePeriods(lease, now = Date.now(), limit = DEFAULT_CONFIG.lease.maxMissedPeriods) {
  const due = periodsDue(lease, now);
  const missed = [];
  for (let period = 1; period <= due && missed.length < limit; period += 1) {
    if (!isPeriodPaid(lease, period)) missed.push(period);
  }
  return missed;
}

/** Next date the player will be charged (or null when the lease is inactive). */
export function nextDueDate(lease, now = Date.now()) {
  if (!lease.active) return null;
  const overdue = overduePeriods(lease, now);
  return overdue.length > 0 ? periodDueAt(lease, overdue[0]) : periodDueAt(lease, periodsDue(lease, now) + 1);
}

/**
 * Lease status.
 *
 * - `current`     nothing unpaid is due
 * - `grace`       a payment is late but still inside the grace window
 * - `delinquent`  the newest unpaid period is past its grace window
 * - `inactive`    the lease was terminated (e.g. the building was bought out)
 */
export function leaseStatus(lease, now = Date.now()) {
  if (!lease.active) return { status: 'inactive', overdue: [], overdueAmount: 0, graceEndsAt: null };
  const overdue = overduePeriods(lease, now);
  if (overdue.length === 0) return { status: 'current', overdue: [], overdueAmount: 0, graceEndsAt: null };

  const oldest = overdue[0];
  const graceEndsAt = periodDueAt(lease, oldest) + lease.graceMs;
  const status = now <= graceEndsAt ? 'grace' : 'delinquent';
  return {
    status,
    overdue,
    overdueAmount: overdue.length * lease.amount + penalty(lease, now).amount,
    graceEndsAt,
    periodsLate: overdue.length,
  };
}

/**
 * Late penalty, capped by `maxPenaltyRate` of the base rent.
 * Applied per missed period beyond the grace window.
 */
export function penalty(lease, now = Date.now()) {
  if (!lease.active) return { amount: 0, periods: 0, rate: 0 };
  const overdue = overduePeriods(lease, now);
  const pastGrace = overdue.filter((period) => now > periodDueAt(lease, period) + lease.graceMs);
  if (pastGrace.length === 0) return { amount: 0, periods: 0, rate: 0 };

  const rate = Math.min(lease.maxPenaltyRate, lease.penaltyRate * pastGrace.length);
  return { amount: Math.round(lease.amount * rate), periods: pastGrace.length, rate };
}

/**
 * Pay one period. Idempotent: repeating the same call returns
 * `{ok: false, reason: 'already-paid'}` and never charges twice.
 *
 * @param {object} lease
 * @param {object} [options]
 * @param {number} [options.now]
 * @param {number} [options.period] specific period to pay (default: oldest unpaid due period)
 * @param {object} [options.wallet] optional wallet to debit (balance is only mirrored, not validated twice)
 */
export function payLease(lease, options = {}) {
  const now = Number(options.now ?? Date.now());
  if (!lease.active) return { ok: false, reason: 'lease-inactive', lease };

  const due = periodsDue(lease, now);
  if (due === 0) return { ok: false, reason: 'not-due', lease, nextDueAt: periodDueAt(lease, 1) };

  const period = Number.isFinite(options.period) ? Math.floor(options.period) : overduePeriods(lease, now)[0];
  if (!Number.isFinite(period) || period < 1) return { ok: false, reason: 'nothing-due', lease };
  if (period > due) return { ok: false, reason: 'period-not-due', lease, dueAt: periodDueAt(lease, period), nextDueAt: periodDueAt(lease, due + 1) };
  if (isPeriodPaid(lease, period)) return { ok: false, reason: 'already-paid', lease, period };

  const lateFee = now > periodDueAt(lease, period) + lease.graceMs ? Math.round(lease.amount * lease.penaltyRate) : 0;
  const amount = lease.amount + lateFee;
  if (options.wallet && options.wallet.balance < amount) {
    return { ok: false, reason: 'insufficient-funds', lease, cost: amount, period };
  }

  const nextLease = {
    ...lease,
    paidPeriods: [...lease.paidPeriods, period].sort((a, b) => a - b),
    totalPaid: lease.totalPaid + amount,
    lastPaidAt: now,
  };

  return {
    ok: true,
    lease: nextLease,
    period,
    amount,
    lateFee,
    wallet: options.wallet && options.wallet.balance >= amount ? { ...options.wallet, balance: options.wallet.balance - amount } : options.wallet,
    nextDueAt: periodDueAt(nextLease, nextUnpaidPeriod(nextLease, now) ?? due + 1, now),
  };
}

/** First unpaid due period (or null when everything is settled). */
export function nextUnpaidPeriod(lease, now = Date.now()) {
  const overdue = overduePeriods(lease, now);
  return overdue.length > 0 ? overdue[0] : null;
}

/**
 * Pay every due unpaid period the wallet can cover, oldest first.
 * Stops at the first period the wallet cannot afford.
 */
export function settleLease(lease, { now = Date.now(), wallet } = {}) {
  let current = lease;
  let currentWallet = wallet;
  const paid = [];
  let spent = 0;

  for (;;) {
    const result = payLease(current, { now, wallet: currentWallet });
    if (!result.ok) {
      return {
        ok: paid.length > 0,
        reason: result.reason,
        lease: current,
        wallet: currentWallet,
        paid,
        spent,
        blockedBy: result.reason === 'insufficient-funds' ? result.cost : undefined,
      };
    }
    current = result.lease;
    currentWallet = result.wallet;
    paid.push({ period: result.period, amount: result.amount, lateFee: result.lateFee });
    spent += result.amount;
  }
}

/**
 * Build the billing calendar for the UI: the next `count` periods with their
 * due dates, paid flags and statuses.
 */
export function leaseSchedule(lease, { now = Date.now(), count = 4, includeHistory = false } = {}) {
  const due = periodsDue(lease, now);
  // Start at the oldest unpaid due period so overdue rent is visible first.
  const start = includeHistory ? Math.max(1, due - count + 1) : nextUnpaidPeriod(lease, now) ?? due + 1;
  const schedule = [];
  for (let period = start; period < start + count; period += 1) {
    const dueAt = periodDueAt(lease, period);
    schedule.push({
      period,
      dueAt,
      paid: isPeriodPaid(lease, period),
      status: isPeriodPaid(lease, period) ? 'paid' : dueAt <= now ? 'due' : 'scheduled',
    });
  }
  return schedule;
}

/** True when the lease has been unpaid past its grace window. */
export function isDelinquent(lease, now = Date.now()) {
  return leaseStatus(lease, now).status === 'delinquent';
}

/** End a lease (used when a building is bought out or demolished). */
export function terminateLease(lease, { now = Date.now(), reason = 'terminated' } = {}) {
  if (!lease.active) return lease;
  return { ...lease, active: false, terminatedAt: now, terminationReason: reason };
}

/** Restore a terminated lease without losing its payment history. */
export function reactivateLease(lease) {
  return { ...lease, active: true, terminatedAt: null, terminationReason: null };
}

/**
 * Rent still owed for the current period, for HUD display.
 * `dueAt` is null when the lease is inactive.
 */
export function outstanding(lease, now = Date.now()) {
  if (!lease.active) return { amount: 0, periods: 0, dueAt: null };
  const overdue = overduePeriods(lease, now);
  return {
    amount: overdue.length * lease.amount + penalty(lease, now).amount,
    periods: overdue.length,
    dueAt: nextDueDate(lease, now),
  };
}
