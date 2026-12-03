/**
 * Currency: wallets, validated transactions, balances and formatting.
 *
 * Design rules:
 * - Transactions are pure: `credit`/`debit` return a NEW wallet and never
 *   mutate the input, so a game can validate before committing.
 * - Every amount is validated for NaN, Infinity, negatives and overflow, so a
 *   bad number can never corrupt a balance.
 * - Balances are clamped to [0, maxBalance]; a debit larger than the balance
 *   fails instead of going negative.
 */

import { DEFAULT_CONFIG } from '../config.js';

/**
 * Create a wallet.
 *
 * @param {object} [options]
 * @param {number} [options.balance=0] starting balance
 * @param {object} [options.currency] currency display config override
 * @param {number} [options.maxBalance] hard balance cap
 * @param {number} [options.minTransaction] smallest allowed transaction
 * @returns {{balance: number, currency: object, limits: object, stats: object}}
 */
export function createWallet(options = {}) {
  const economy = { ...DEFAULT_CONFIG.economy, ...options };
  const initialBalance = Number(options.balance ?? economy.startingBalance);
  const wallet = {
    balance: Number.isFinite(initialBalance) ? initialBalance : 0,
    currency: { ...economy.currency },
    limits: {
      maxBalance: economy.maxBalance,
      minTransaction: economy.minTransaction,
    },
    stats: { credits: 0, debits: 0, transactions: 0 },
  };
  return normalizeWallet(wallet);
}

/**
 * Repair a wallet loaded from a save: unknown/negative/NaN balances become 0
 * and the cap is re-applied.
 */
export function normalizeWallet(wallet = {}, fallbackBalance = 0) {
  const limits = { ...DEFAULT_CONFIG.economy, ...wallet.limits };
  const raw = Number(wallet.balance);
  const balance = Number.isFinite(raw) ? clamp(raw, 0, limits.maxBalance) : Number(fallbackBalance) || 0;
  return {
    balance: roundCurrency(balance, (wallet.currency ?? DEFAULT_CONFIG.economy.currency).decimals),
    currency: { ...DEFAULT_CONFIG.economy.currency, ...wallet.currency },
    limits: {
      maxBalance: limits.maxBalance,
      minTransaction: limits.minTransaction,
    },
    stats: { credits: 0, debits: 0, transactions: 0, ...wallet.stats },
  };
}

/** Clamp a number between a minimum and maximum. */
export function clamp(value, min, max) {
  return Math.min(Math.max(value, min), max);
}

/**
 * Round to a number of decimals without float artefacts.
 * `roundCurrency(1.005, 2)` -> 1.01
 */
export function roundCurrency(value, decimals = 0) {
  const factor = 10 ** Math.max(0, Math.min(12, decimals));
  return Math.round((Number(value) + Number.EPSILON) * factor) / factor;
}

/**
 * Validate a transaction amount.
 *
 * @returns {{ok: boolean, reason?: string, amount?: number}}
 */
export function validateAmount(amount, limits = DEFAULT_CONFIG.economy) {
  const value = Number(amount);
  if (!Number.isFinite(value)) return { ok: false, reason: 'amount-not-finite' };
  if (value <= 0) return { ok: false, reason: 'amount-not-positive' };
  if (value < limits.minTransaction) return { ok: false, reason: 'amount-below-minimum' };
  if (value > limits.maxBalance) return { ok: false, reason: 'amount-above-cap' };
  return { ok: true, amount: value };
}

/** True when the wallet can pay `amount`. */
export function canAfford(wallet, amount) {
  const check = validateAmount(amount, wallet.limits);
  if (!check.ok) return false;
  return wallet.balance >= check.amount;
}

/**
 * Add money to a wallet. Pure.
 *
 * @returns {{ok: boolean, wallet: object, reason?: string, amount?: number}}
 */
export function credit(wallet, amount) {
  const check = validateAmount(amount, wallet.limits);
  if (!check.ok) return { ok: false, reason: check.reason, wallet };

  const next = check.amount + wallet.balance;
  const overflow = next > wallet.limits.maxBalance;
  const balance = roundCurrency(clamp(next, 0, wallet.limits.maxBalance), wallet.currency.decimals);

  return {
    ok: true,
    amount: balance - wallet.balance,
    overflow,
    wallet: {
      ...wallet,
      balance,
      stats: {
        ...wallet.stats,
        credits: wallet.stats.credits + check.amount,
        transactions: wallet.stats.transactions + 1,
      },
    },
  };
}

/**
 * Remove money from a wallet. Pure, and refuses to go negative.
 *
 * @returns {{ok: boolean, wallet: object, reason?: string, amount?: number}}
 */
export function debit(wallet, amount) {
  const check = validateAmount(amount, wallet.limits);
  if (!check.ok) return { ok: false, reason: check.reason, wallet };
  if (wallet.balance < check.amount) return { ok: false, reason: 'insufficient-funds', wallet };

  const balance = roundCurrency(clamp(wallet.balance - check.amount, 0, wallet.limits.maxBalance), wallet.currency.decimals);

  return {
    ok: true,
    amount: wallet.balance - balance,
    wallet: {
      ...wallet,
      balance,
      stats: {
        ...wallet.stats,
        debits: wallet.stats.debits + check.amount,
        transactions: wallet.stats.transactions + 1,
      },
    },
  };
}

/**
 * Move money between two wallets atomically (both sides or neither).
 *
 * @returns {{ok: boolean, from: object, to: object, reason?: string, amount?: number}}
 */
export function transfer(from, to, amount) {
  const taken = debit(from, amount);
  if (!taken.ok) return { ok: false, reason: taken.reason, from, to };
  const given = credit(to, taken.amount);
  if (!given.ok) return { ok: false, reason: given.reason, from, to };
  return { ok: true, from: taken.wallet, to: given.wallet, amount: taken.amount };
}

/** Apply a list of `{type: 'credit'|'debit', amount}` entries in order. */
export function applyTransactions(wallet, transactions = []) {
  let current = wallet;
  const applied = [];
  const rejected = [];
  for (const transaction of transactions) {
    const result = transaction.type === 'debit' ? debit(current, transaction.amount) : credit(current, transaction.amount);
    if (result.ok) {
      current = result.wallet;
      applied.push({ ...transaction, amount: result.amount });
    } else {
      rejected.push({ ...transaction, reason: result.reason });
    }
  }
  return { wallet: current, applied, rejected };
}

/**
 * Format an amount for the UI.
 *
 * @example formatCurrency(1234567)        // "$1.2M"
 * @example formatCurrency(42.5, {decimals: 2}) // "$42.50"
 */
export function formatCurrency(amount, options = {}) {
  const currency = { ...DEFAULT_CONFIG.economy.currency, ...options };
  const value = Number(amount);
  if (!Number.isFinite(value)) return `${currency.symbol}0`;

  const negative = value < 0;
  const absolute = Math.abs(value);
  const units = currency.units ?? DEFAULT_CONFIG.economy.currency.units;
  const unit = units.find((candidate) => absolute >= candidate.value);

  let text;
  if (currency.compact !== false && unit) {
    const scaled = absolute / unit.value;
    text = `${trimZeros(scaled.toFixed(scaled < 10 ? 1 : 0))}${unit.label}`;
  } else {
    text = absolute.toLocaleString('en-US', {
      minimumFractionDigits: currency.decimals,
      maximumFractionDigits: currency.decimals,
    });
  }
  return `${negative ? '-' : ''}${currency.symbol}${text}`;
}

function trimZeros(text) {
  return text.includes('.') ? text.replace(/\.0+$/, '').replace(/(\.\d*?)0+$/, '$1') : text;
}

/**
 * Parse text produced by `formatCurrency` (or a plain number) back to a value.
 * Symbols, separators and the K/M/B/T/Qa/Qi suffixes are supported.
 */
export function parseCurrency(input, units = DEFAULT_CONFIG.economy.currency.units) {
  if (typeof input === 'number') return input;
  const text = String(input ?? '')
    .trim()
    .replace(/[,\s]/g, '')
    .replace(/^[^\d-]+/, '');
  const match = text.match(/^(-?)(\d*\.?\d+)([a-zA-Z]*)$/);
  if (!match) return 0;
  const [, sign, digits, suffix] = match;
  const unit = suffix ? units.find((candidate) => candidate.label.toLowerCase() === suffix.toLowerCase()) : null;
  const value = Number(digits) * (unit ? unit.value : 1);
  return Number.isFinite(value) ? Number(sign + value) : 0;
}

/** Compact serialisable wallet snapshot (safe to write into a save file). */
export function walletSnapshot(wallet) {
  return {
    balance: wallet.balance,
    stats: { ...wallet.stats },
  };
}
