/**
 * Offline income: what the player earns while the game is closed.
 *
 * Safeguards:
 * - the window starts at the later of `lastAccruedAt` and `lastSeenAt`, so time
 *   already paid by the online tick is never paid twice
 * - the window is capped (default 8 hours) and reduced by `efficiency`
 *   (default 50%)
 * - claiming advances both timestamps, so re-opening the dialog at the same
 *   instant reports zero and cannot be farmed by reloading
 */

import { DEFAULT_CONFIG } from '../config.js';
import { formatCurrency } from '../economy/currency.js';
import { incomeForDuration } from './income.js';

/**
 * Compute offline income without changing state.
 *
 * @param {object} options
 * @param {number} options.perSecond current income rate
 * @param {number} options.lastSeenAt epoch ms the player was last active
 * @param {number} [options.now=Date.now()]
 * @param {object} [options.config]
 * @returns {object} report with raw and credited amounts
 */
export function computeOfflineIncome({ perSecond = 0, lastSeenAt, now = Date.now(), lastAccruedAt, config = DEFAULT_CONFIG }) {
  const start = Math.max(Number(lastSeenAt ?? 0) || 0, Number(lastAccruedAt ?? 0) || 0);
  const elapsedMs = Math.max(0, now - start);
  const capMs = config.offline.capMs;
  const efficiency = Math.max(0, Math.min(1, Number(config.offline.efficiency) || 0));
  const creditedMs = Math.min(elapsedMs, capMs);
  const gross = Math.max(0, incomeForDuration(perSecond, creditedMs));
  const amount = Math.floor(gross * efficiency);
  const range = formatRange(elapsedMs);

  return {
    elapsedMs,
    creditedMs,
    capped: elapsedMs > capMs,
    capMs,
    efficiency,
    ratePerSecond: Number(perSecond) || 0,
    gross,
    amount,
    formatted: formatCurrency(amount, config.economy.currency),
    duration: range,
    belowMinimum: elapsedMs < config.offline.minMs,
    from: start,
    to: now,
    willPay: elapsedMs >= config.offline.minMs && amount > 0,
  };
}

/** Preview offline income from a game state without modifying it. */
export function previewOfflineIncome(state = {}, perSecond = 0, { now = Date.now(), config = DEFAULT_CONFIG } = {}) {
  return computeOfflineIncome({
    perSecond,
    lastSeenAt: state.lastSeenAt ?? state.lastAccruedAt,
    lastAccruedAt: state.lastAccruedAt,
    now,
    config,
  });
}

/**
 * Claim offline income.
 *
 * @returns {{ok: boolean, wallet: object, state: object, report: object, reason?: string}}
 */
export function applyOfflineIncome({ state = {}, wallet, perSecond = 0, now = Date.now(), config = DEFAULT_CONFIG }) {
  const report = previewOfflineIncome(state, perSecond, { now, config });

  if (report.elapsedMs <= 0) return { ok: false, reason: 'no-elapsed-time', wallet, state, report };
  if (report.belowMinimum) return { ok: false, reason: 'below-minimum-elapsed', wallet, state, report };
  if (report.amount <= 0) return { ok: false, reason: 'nothing-to-claim', wallet, state, report };

  const maxBalance = wallet?.limits?.maxBalance ?? DEFAULT_CONFIG.economy.maxBalance;
  const balance = Math.min(maxBalance, (Number(wallet?.balance) || 0) + report.amount);

  return {
    ok: true,
    wallet: wallet
      ? {
          ...wallet,
          balance,
          stats: {
            ...wallet.stats,
            credits: (wallet.stats?.credits ?? 0) + report.amount,
            transactions: (wallet.stats?.transactions ?? 0) + 1,
          },
        }
      : wallet,
    state: {
      ...state,
      lastAccruedAt: now,
      lastSeenAt: now,
      lastOfflineClaimAt: now,
      totalOfflineEarned: (state.totalOfflineEarned ?? 0) + report.amount,
      totalOfflineClaims: (state.totalOfflineClaims ?? 0) + 1,
    },
    report,
    claimed: report.amount,
  };
}

/** Elapsed-time guard used by the UI before showing the welcome-back dialog. */
export function isOfflineWindowSignificant(state = {}, { now = Date.now(), config = DEFAULT_CONFIG } = {}) {
  const last = Math.max(Number(state.lastSeenAt ?? 0) || 0, Number(state.lastAccruedAt ?? 0) || 0);
  return now - last >= config.offline.minMs;
}

/** Compact duration text: "3h 12m", "4d 6h", "45s". */
export function formatRange(ms) {
  const seconds = Math.max(0, Math.floor((Number(ms) || 0) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ${minutes % 60}m`;
  const days = Math.floor(hours / 24);
  return `${days}d ${hours % 24}h`;
}
