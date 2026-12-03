/**
 * Store domain logic.
 *
 * Deliberately separate from payments and from the internal exchange system:
 * this module only resolves catalog data, reads balances and reports that a
 * purchase is unavailable. It never credits, debits or writes game state.
 */

import { DISTRICT_BY_ID } from '../data/config.js';
import { addMoney } from './economy.js';
import {
  STORE_CATEGORIES,
  STORE_PACKAGES,
  STORE_TIER_LABELS,
} from '../data/store.js';

const PACKAGE_BY_ID = new Map(STORE_PACKAGES.map((entry) => [entry.id, entry]));

/** Live price strings from the billing provider; empty until the store opens. */
const LIVE_PRICES = new Map();

export const STORE_NOTICE =
  'Purchases are currently unavailable. This store is a preview and no transactions are being processed.';

export function storeCategories() {
  return STORE_CATEGORIES;
}

export function storeCategory(categoryId) {
  return STORE_CATEGORIES.find((entry) => entry.id === categoryId) ?? STORE_CATEGORIES[0];
}

export function storePackages(categoryId) {
  return STORE_PACKAGES.filter((entry) => entry.category === categoryId);
}

export function storePackage(packageId) {
  return PACKAGE_BY_ID.get(packageId) ?? null;
}

/** Every catalog package id, which doubles as its store SKU. */
export function storePackageSkus() {
  return STORE_PACKAGES.map((entry) => entry.id);
}

/** Remember provider price strings; blank or unknown SKUs keep placeholders. */
export function rememberStorePrices(products) {
  const entries = products && typeof products === 'object' ? Object.entries(products) : [];
  for (const [sku, product] of entries) {
    if (!PACKAGE_BY_ID.has(sku)) continue;
    const price = typeof product?.priceString === 'string' ? product.priceString.trim() : '';
    if (price) LIVE_PRICES.set(sku, price);
  }
}

/** Price to display: the live store price when known, else the placeholder. */
export function storePriceLabel(entry) {
  const price = entry?.id ? LIVE_PRICES.get(entry.id) : '';
  return price || entry?.price || '';
}

/** Drop remembered prices (tests and a provider reset). */
export function forgetStorePrices() {
  LIVE_PRICES.clear();
}

/** Base + bonus. The total is always derived so it cannot drift from the data. */
export function packageTotal(entry) {
  const base = Number.isFinite(entry?.base) ? Math.max(0, Math.floor(entry.base)) : 0;
  const bonus = Number.isFinite(entry?.bonus) ? Math.max(0, Math.floor(entry.bonus)) : 0;
  return base + bonus;
}

export function storeTierLabel(entry) {
  return STORE_TIER_LABELS[entry?.tier] ?? 'Pack';
}

export function packageDistrict(entry) {
  return entry?.districtId ? DISTRICT_BY_ID[entry.districtId] ?? null : null;
}

export function storeDistrictLocked(state, entry) {
  const district = packageDistrict(entry);
  if (!district) return false;
  return !state?.districts?.[district.id]?.unlocked;
}

export function storeBalance(state, currency) {
  return state?.wallets?.[currency]?.balance ?? 0;
}

/**
 * Beta-only switch: simulated purchases credit the package total so the reward
 * path can be tested. Set to false (and use completeStorePurchase) before the
 * store takes real money.
 */
export const BETA_GRANT_STORE_PURCHASES = true;

/**
 * Credit one package's base + bonus to the wallet that pays for its category.
 * Only the wallet changes: the catalog, prices and package totals stay as
 * authored. Callers save and repaint; this function never renders or persists.
 */
export function grantStorePackage(state, packageId) {
  const entry = storePackage(packageId);
  if (!entry) return { ok: false, reason: 'unknown-package' };
  const total = packageTotal(entry);
  if (total <= 0) return { ok: false, reason: 'empty-package', package: entry };
  addMoney(state, entry.category, total);
  return { ok: true, package: entry, currency: entry.category, total };
}

/** Pre-flight for the confirmation dialog. Read-only. */
export function validateStoreRequest(state, packageId) {
  const entry = storePackage(packageId);
  if (!entry) return { ok: false, reason: 'unknown-package' };
  if (!entry.available) return { ok: false, reason: 'package-unavailable', package: entry };
  return {
    ok: true,
    package: entry,
    locked: storeDistrictLocked(state, entry),
    total: packageTotal(entry),
  };
}

/**
 * Complete a purchase attempt. Always refuses: this is a prototype storefront.
 * The state parameter is accepted only so callers can pass the live game; the
 * function never reads or writes wallets, stats or saves.
 */
export function completeStorePurchase(state, packageId) {
  const check = validateStoreRequest(state, packageId);
  if (!check.ok) return check;
  return {
    ok: false,
    reason: 'store-preview',
    message: STORE_NOTICE,
    package: check.package,
    total: check.total,
  };
}
