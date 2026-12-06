/**
 * Multi-currency economy.
 *
 * Each of the seven currencies is its own toolkit wallet, so every credit and
 * debit is validated (no negative balances, NaN-safe) and every district's money
 * stays separate. The only conversion is the explicit upward exchange in
 * `core/exchange.js`, which debits one wallet and credits the next tier; no
 * implicit or downward conversion exists. Every balance is capped at the live
 * `max_currency_cap` (1 Nonillion by default), so a beta grant or a very long
 * save can never reach Infinity or NaN.
 */

import {
  createWallet,
  credit as walletCredit,
  debit as walletDebit,
  normalizeWallet,
} from '../../game-dev/tycoon-toolkit/src/economy/currency.js';
import { CURRENCIES, CURRENCY_ORDER, GAME, TOOLKIT_CONFIG, formatNumber } from '../data/config.js';

const CURRENCY_CONFIG = TOOLKIT_CONFIG.economy.currency;

/** Create a fresh wallet per currency. */
export function createWalletSet() {
  const wallets = {};
  for (const id of CURRENCY_ORDER) {
    const meta = CURRENCIES[id];
    wallets[id] = createWallet({
      balance: 0,
      maxBalance: maxCurrencyCap(),
      currency: { ...CURRENCY_CONFIG, code: id.toUpperCase(), symbol: meta.symbol, decimals: 0 },
    });
  }
  return wallets;
}

/** Repair wallets loaded from a save (missing, corrupted or old shape). */
export function normalizeWallets(wallets = {}) {
  const repaired = createWalletSet();
  const cap = maxCurrencyCap();
  for (const id of CURRENCY_ORDER) {
    if (wallets[id]) {
      // The cap is set before the toolkit normalizes, so a saved 1e30 balance
      // is not first clamped down to the toolkit's default Number.MAX_SAFE_INTEGER.
      const normalized = normalizeWallet({
        ...repaired[id],
        ...wallets[id],
        limits: { ...repaired[id].limits, ...wallets[id].limits, maxBalance: cap },
      });
      const balance = Math.min(cap, Math.max(0, Number(normalized.balance) || 0));
      repaired[id] = {
        ...normalized,
        balance,
        limits: { ...normalized.limits, maxBalance: cap },
        currency: { ...normalized.currency, symbol: CURRENCIES[id].symbol },
      };
    }
  }
  return repaired;
}

/** The one balance ceiling (live `max_currency_cap`, 1 Nonillion by default). */
export function maxCurrencyCap() {
  const cap = Number(GAME.maxCurrencyCap);
  return Number.isFinite(cap) && cap > 0 ? cap : 1e30;
}

/** Current balance of one currency. */
export function balanceOf(state, currency) {
  return state.wallets?.[currency]?.balance ?? 0;
}

/** Add money (validated). Returns true when the amount was accepted. */
/**
 * Add money (validated) and clamp at `GAME.maxCurrencyCap`. Every credit goes
 * through here — beta grants, business income, store packages, codes and the
 * exchange — so no balance can pass the cap or become Infinity/NaN.
 */
export function addMoney(state, currency, amount) {
  const wallet = state.wallets?.[currency];
  if (!wallet) return false;
  const cap = maxCurrencyCap();
  const current = Math.max(0, Number(wallet.balance) || 0);
  const added = Number(amount);
  if (!Number.isFinite(added) || added <= 0 || current >= cap) return false;
  const capped = Math.min(cap, current + added);
  if (!(capped > current)) return false;
  const source = { ...wallet, limits: { ...wallet.limits, maxBalance: cap } };
  const result = walletCredit(source, capped - current);
  if (!result.ok) return false;
  state.wallets[currency] = {
    ...result.wallet,
    limits: { ...result.wallet.limits, maxBalance: cap },
  };
  if (state.stats?.earned) state.stats.earned[currency] = (state.stats.earned[currency] ?? 0) + result.amount;
  return true;
}

/** Remove money (validated, never below zero). */
export function spendMoney(state, currency, amount) {
  const wallet = state.wallets?.[currency];
  if (!wallet) return { ok: false, reason: 'unknown-currency' };
  const cap = maxCurrencyCap();
  const source = {
    ...wallet,
    balance: Math.min(cap, Math.max(0, Number(wallet.balance) || 0)),
    limits: { ...wallet.limits, maxBalance: cap },
  };
  const result = walletDebit(source, amount);
  if (!result.ok) return { ok: false, reason: result.reason };
  state.wallets[currency] = {
    ...result.wallet,
    limits: { ...result.wallet.limits, maxBalance: cap },
  };
  if (state.stats?.spent) state.stats.spent[currency] = (state.stats.spent[currency] ?? 0) + result.amount;
  return { ok: true, amount: result.amount };
}

/** True when the wallet can pay the amount. */
export function canPay(state, currency, amount) {
  return balanceOf(state, currency) >= amount;
}

/** Money text, e.g. `$1.2M` or `♦850`. */
export function money(currency, value) {
  const meta = CURRENCIES[currency] ?? CURRENCIES.cash;
  return `${meta.symbol}${formatNumber(value)}`;
}

/** Full currency label for tables. */
export function moneyLong(currency, value) {
  const meta = CURRENCIES[currency] ?? CURRENCIES.cash;
  return `${formatNumber(value)} ${meta.name}`;
}

/** Currencies the player has ever unlocked (district visited or balance > 0). */
export function unlockedCurrencies(state) {
  const ids = new Set();
  for (const district of Object.values(state.districts ?? {})) {
    if (district.unlocked) ids.add(district.currency);
  }
  for (const id of CURRENCY_ORDER) {
    // Keep a currency visible once the player has ever earned or spent it, even
    // if the current balance is back to zero (e.g. after a premium draw).
    if (balanceOf(state, id) > 0 || (state.stats?.earned?.[id] ?? 0) > 0 || (state.stats?.spent?.[id] ?? 0) > 0) ids.add(id);
  }
  return CURRENCY_ORDER.filter((id) => ids.has(id));
}

/** Currency that a district uses. */
export function districtCurrency(district) {
  return district.currency;
}
