/**
 * Multi-currency economy.
 *
 * Each of the seven currencies is its own toolkit wallet, so every credit and
 * debit is validated (no negative balances, NaN-safe) and every district's money
 * stays separate. The only conversion is the explicit upward exchange in
 * `core/exchange.js`, which debits one wallet and credits the next tier; no
 * implicit or downward conversion exists.
 */

import {
  createWallet,
  credit as walletCredit,
  debit as walletDebit,
  normalizeWallet,
} from '../../game-dev/tycoon-toolkit/src/economy/currency.js';
import { CURRENCIES, CURRENCY_ORDER, TOOLKIT_CONFIG, formatNumber } from '../data/config.js';

const CURRENCY_CONFIG = TOOLKIT_CONFIG.economy.currency;

/** Create a fresh wallet per currency. */
export function createWalletSet() {
  const wallets = {};
  for (const id of CURRENCY_ORDER) {
    const meta = CURRENCIES[id];
    wallets[id] = createWallet({
      balance: 0,
      currency: { ...CURRENCY_CONFIG, code: id.toUpperCase(), symbol: meta.symbol, decimals: 0 },
    });
  }
  return wallets;
}

/** Repair wallets loaded from a save (missing, corrupted or old shape). */
export function normalizeWallets(wallets = {}) {
  const repaired = createWalletSet();
  for (const id of CURRENCY_ORDER) {
    if (wallets[id]) {
      repaired[id] = normalizeWallet({ ...repaired[id], ...wallets[id] });
      repaired[id].currency = { ...repaired[id].currency, symbol: CURRENCIES[id].symbol };
    }
  }
  return repaired;
}

/** Current balance of one currency. */
export function balanceOf(state, currency) {
  return state.wallets?.[currency]?.balance ?? 0;
}

/** Add money (validated). Returns true when the amount was accepted. */
export function addMoney(state, currency, amount) {
  const wallet = state.wallets?.[currency];
  if (!wallet) return false;
  const result = walletCredit(wallet, amount);
  if (!result.ok) return false;
  state.wallets[currency] = result.wallet;
  if (state.stats?.earned) state.stats.earned[currency] = (state.stats.earned[currency] ?? 0) + result.amount;
  return true;
}

/** Remove money (validated, never below zero). */
export function spendMoney(state, currency, amount) {
  const wallet = state.wallets?.[currency];
  if (!wallet) return { ok: false, reason: 'unknown-currency' };
  const result = walletDebit(wallet, amount);
  if (!result.ok) return { ok: false, reason: result.reason };
  state.wallets[currency] = result.wallet;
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
