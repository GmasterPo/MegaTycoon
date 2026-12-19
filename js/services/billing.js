/**
 * Billing: one small seam between the storefront and in-app purchases.
 *
 * Zero dependencies, plain ES module. The game never imports Capacitor
 * packages: this module only reads the globals the native bridge injects, so
 * the very same storefront keeps working in a plain browser.
 *
 * `USE_LIVE_PLUGIN` stays false until a live RevenueCat key is configured:
 * `@revenuecat/purchases-capacitor` is installed in the mobile wrapper, but
 * Mock Mode is the active path, so every simulated call completes untouched.
 *
 * Every successful purchase and restore is also written to the Supabase
 * `purchases` audit table. That write is fire-and-forget: a missing network
 * never fails a purchase the player already completed.
 */

import { recordPurchase } from '../net/server.js';
import { grantVipLifetime, grantVipPass, vipEntitlement } from '../core/vip.js';
import { VIP } from '../data/vip.js';

export const CONFIG = {
  /** Flip to true once @revenuecat/purchases-capacitor is in the native shell. */
  USE_LIVE_PLUGIN: false,
  /** RevenueCat public SDK key for the Android app (safe to ship, not a secret). */
  REVENUECAT_ANDROID_KEY: 'goog_YOUR_PUBLIC_SDK_KEY_HERE',
  /**
   * RevenueCat public SDK key for the iOS app (safe to ship, not a secret).
   * TODO: Replace with the production iOS public SDK key (appl_...) before
   * enabling live billing on iOS. Never reuse an Android goog_ key on iOS.
   */
  REVENUECAT_IOS_KEY: 'appl_YOUR_PUBLIC_SDK_KEY_HERE',
  /** How long a mocked purchase takes, so the loading state is visible. */
  MOCK_DELAY_MS: 800,
};

/**
 * VIP tiers sold through this same seam. Each key is the product id to create
 * in the Play Console (and the RevenueCat product id); Mock Mode uses it as the
 * SKU, so both tiers are testable before the store listing exists.
 */
export const VIP_PRODUCTS = Object.freeze({
  vip_velocity_pass: Object.freeze({
    sku: 'vip_velocity_pass',
    name: 'Velocity Pass',
    priceString: '$9.99',
    kind: 'pass',
    days: VIP.passDays,
    consumable: false,
  }),
  vip_lifetime_founder: Object.freeze({
    sku: 'vip_lifetime_founder',
    name: 'Lifetime Founder',
    priceString: '$25.00',
    kind: 'lifetime',
    consumable: false,
  }),
});

/** RevenueCat entitlement identifiers, mapped to the tier they unlock. */
const ENTITLEMENT_SKUS = Object.freeze({
  vip_velocity_pass: 'vip_velocity_pass',
  velocity_pass: 'vip_velocity_pass',
  vip_lifetime_founder: 'vip_lifetime_founder',
  lifetime_founder: 'vip_lifetime_founder',
});

/** One VIP product by SKU, or null for anything that is not a VIP tier. */
export function vipProduct(sku) {
  const id = String(sku ?? '');
  return Object.prototype.hasOwnProperty.call(VIP_PRODUCTS, id) ? VIP_PRODUCTS[id] : null;
}

/** True for the VIP tiers, false for the currency packs. */
export function isVipSku(sku) {
  return vipProduct(sku) !== null;
}

/** The product id behind the VIP dialog's kind: 'pass' or 'lifetime'. */
export function vipSkuForKind(kind) {
  return kind === 'lifetime' ? 'vip_lifetime_founder' : 'vip_velocity_pass';
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, Math.max(0, ms || 0)));

const errorMessage = (error) => {
  if (!error) return 'Unknown error';
  return error instanceof Error ? error.message : String(error.message ?? error);
};

function appWindow() {
  try {
    return typeof window === 'undefined' ? null : window;
  } catch {
    return null;
  }
}

function nativePlugin() {
  const bridge = appWindow()?.Capacitor;
  const native = typeof bridge?.isNativePlatform === 'function' && bridge.isNativePlatform();
  const purchases = bridge?.Plugins?.Purchases ?? null;
  return native && purchases ? purchases : null;
}

/** Native platform reported by Capacitor ('android', 'ios' or 'web'). */
function nativePlatform() {
  const bridge = appWindow()?.Capacitor;
  try {
    if (!bridge?.isNativePlatform?.()) return 'web';
    return bridge.getPlatform?.() === 'ios' ? 'ios' : 'android';
  } catch {
    return 'web';
  }
}

function liveTransactionId(result, sku) {
  return String(
    result?.transaction?.transactionIdentifier ??
      result?.transactionId ??
      `${sku}_${Date.now()}`,
  );
}

class BillingService {
  constructor() {
    this._onPurchaseSuccess = null;
    this._getState = null;
    this._purchases = null;
    this._fulfilled = new Set();
    /** VIP tiers bought in Mock Mode, replayed by `restorePurchases`. */
    this._mockOwned = new Set();
    this._isMock = true;
  }

  /** True while purchases are simulated locally and never charge money. */
  get isMock() {
    return this._isMock;
  }

  get initialized() {
    return this._isMock ? this._onPurchaseSuccess !== null : this._purchases !== null;
  }

  /**
   * Prepare the provider. Falls back to Mock Mode whenever the live plugin is
   * disabled, missing or not running inside the native shell.
   */
  async init({ userId = null, onPurchaseSuccess = null, getState = null } = {}) {
    this._onPurchaseSuccess = typeof onPurchaseSuccess === 'function' ? onPurchaseSuccess : null;
    // A lazy provider: boot runs before the save exists, and a restore must
    // land in the live state rather than a snapshot.
    if (typeof getState === 'function') this._getState = getState;
    this._isMock = true;
    this._purchases = null;

    if (!CONFIG.USE_LIVE_PLUGIN) return { mode: 'mock' };
    const purchases = nativePlugin();
    if (!purchases || typeof purchases.configure !== 'function') return { mode: 'mock' };

    // Keep each store on its own public SDK key: Apple gets appl_, Google Play
    // gets goog_. TODO: Replace the iOS key before enabling live billing on iOS.
    const ios = nativePlatform() === 'ios';
    const apiKey = ios ? CONFIG.REVENUECAT_IOS_KEY : CONFIG.REVENUECAT_ANDROID_KEY;
    const prefix = ios ? 'appl_' : 'goog_';
    if (!apiKey || apiKey.includes('YOUR_PUBLIC_SDK_KEY_HERE') || !apiKey.startsWith(prefix)) {
      console.warn(`Billing: RevenueCat ${ios ? 'iOS' : 'Android'} key is a placeholder or wrong for this platform, staying in Mock Mode`);
      return { mode: 'mock' };
    }

    try {
      await purchases.configure({
        apiKey,
        appUserID: userId ? String(userId) : null,
      });
    } catch (error) {
      console.warn('Billing: RevenueCat configure failed, staying in Mock Mode', errorMessage(error));
      return { mode: 'mock' };
    }

    this._purchases = purchases;
    this._isMock = false;
    return { mode: 'live' };
  }

  /**
   * Resolve catalog products by SKU. Mock Mode returns empty price strings so
   * the catalog's placeholder prices stay exactly as authored.
   */
  async getProducts(skus = []) {
    const identifiers = [...new Set((Array.isArray(skus) ? skus : []).filter((sku) => typeof sku === 'string' && sku))];
    const products = {};
    for (const sku of identifiers) {
      // VIP tiers keep their authored placeholder price, so the dialog never
      // shows a blank; currency packs keep the catalog's placeholder prices.
      const vip = vipProduct(sku);
      products[sku] = { sku, priceString: vip?.priceString ?? null, title: vip?.name ?? null, isMock: true };
    }
    if (this._isMock || !this._purchases || identifiers.length === 0) return products;

    try {
      const response = await this._purchases.getProducts({ productIdentifiers: identifiers });
      const list = Array.isArray(response?.products) ? response.products : Array.isArray(response) ? response : [];
      for (const product of list) {
        const sku = product?.identifier;
        if (!sku) continue;
        products[sku] = {
          sku,
          priceString: typeof product.priceString === 'string' ? product.priceString : null,
          title: typeof product.title === 'string' ? product.title : null,
          isMock: false,
        };
      }
    } catch (error) {
      console.warn('Billing: getProducts failed, keeping placeholder prices', errorMessage(error));
    }
    return products;
  }

  /**
   * Buy one SKU. Mock Mode waits MOCK_DELAY_MS and can simulate a cancel or
   * an error; Live Mode goes through RevenueCat. Success resolves with the
   * transaction id and calls `onPurchaseSuccess` once for that transaction.
   */
  async purchase(sku, mockOptions = {}) {
    if (typeof sku !== 'string' || !sku) throw new Error('billing.purchase requires a SKU');

    if (this._isMock) {
      await sleep(CONFIG.MOCK_DELAY_MS);
      if (mockOptions?.simulateCancel) {
        return { success: false, sku, cancelled: true, mock: true };
      }
      if (mockOptions?.simulateError) {
        const error = new Error('Simulated purchase failure');
        error.code = 'mock-error';
        throw error;
      }
      const transactionId = `mock_${sku}_${Date.now()}`;
      if (isVipSku(sku)) this._mockOwned.add(sku);
      this._fulfillOnce(transactionId, { sku, transactionId, mock: true });
      this._audit(transactionId, sku);
      return { success: true, sku, transactionId, mock: true };
    }

    if (!this._purchases) throw new Error('billing.purchase before billing.init');

    let result;
    try {
      result = await this._purchases.purchaseStoreProduct({ product: { identifier: sku } });
    } catch (error) {
      if (error?.code === 1 || error?.userCancelled === true) {
        return { success: false, sku, cancelled: true };
      }
      throw error;
    }

    const transactionId = liveTransactionId(result, sku);
    this._fulfillOnce(transactionId, { sku, transactionId, mock: false });
    this._audit(transactionId, sku);
    return { success: true, sku, transactionId };
  }

  /**
   * Restore previous purchases and grant the VIP tiers they unlock. Mock Mode
   * replays the VIP tiers bought earlier in this session, so the restore path
   * can be reviewed without a store.
   */
  async restorePurchases() {
    if (this._isMock) {
      const restored = [...this._mockOwned];
      return { success: true, activeEntitlements: restored, ...this.grantEntitlements(restored), mock: true };
    }
    if (!this._purchases) return { success: false, activeEntitlements: [], granted: [], skipped: [] };

    try {
      const info = await this._purchases.restorePurchases();
      const active = info?.entitlements?.active ?? {};
      const restored = Object.keys(active);
      // Idempotent rows: one stable transaction id per restored entitlement.
      for (const entitlement of restored) this._audit(`restore_${entitlement}`, entitlement);
      return { success: true, activeEntitlements: restored, ...this.grantEntitlements(restored) };
    } catch (error) {
      console.warn('Billing: restorePurchases failed', errorMessage(error));
      return { success: false, activeEntitlements: [], granted: [], skipped: [] };
    }
  }

  /**
   * Grant the VIP tiers named by RevenueCat entitlement identifiers. Unknown
   * identifiers are ignored, so a new entitlement never breaks a restore.
   */
  grantEntitlements(entitlements = []) {
    const granted = [];
    const skipped = [];
    const ids = [...new Set((Array.isArray(entitlements) ? entitlements : []).map((entry) => String(entry)))];
    for (const entitlement of ids) {
      const sku = ENTITLEMENT_SKUS[entitlement];
      if (!sku) continue;
      const result = this.grantVipProduct(sku);
      if (result.ok) granted.push(sku);
      else skipped.push({ sku, reason: result.reason ?? 'not-granted' });
    }
    return { granted, skipped };
  }

  /**
   * Grant one VIP tier into the live save. A restore never adds free days: a
   * pass that is still running counts as already held.
   */
  grantVipProduct(sku, { now = Date.now() } = {}) {
    const product = vipProduct(sku);
    if (!product) return { ok: false, reason: 'unknown-product', sku };
    const state = this._liveState();
    if (!state?.vip) return { ok: false, reason: 'no-state', sku, product };
    const current = vipEntitlement(state, now);
    if (product.kind === 'lifetime') {
      return { ...grantVipLifetime(state, { source: 'billing', now }), sku, product };
    }
    if (current.lifetime || current.pass) {
      return { ok: false, reason: current.lifetime ? 'lifetime-active' : 'already-active', sku, product };
    }
    return { ...grantVipPass(state, { days: product.days, source: 'billing', now }), sku, product };
  }

  /** The current save, read lazily so a restore lands in the live state. */
  _liveState() {
    try {
      return this._getState?.() ?? null;
    } catch {
      return null;
    }
  }

  /** True when this transaction id has already been fulfilled. */
  wasFulfilled(transactionId) {
    return this._fulfilled.has(String(transactionId ?? ''));
  }

  /** Write one audit row without ever blocking or failing the purchase. */
  _audit(transactionId, productId) {
    try {
      Promise.resolve(recordPurchase(transactionId, productId)).catch(() => {});
    } catch {
      /* offline: the purchase still counts locally */
    }
  }

  /**
   * Idempotency guard: a transaction is handed to the game at most once,
   * however often the provider reports it (restore, retries, replays).
   */
  _fulfillOnce(transactionId, detail = {}) {
    const id = String(transactionId ?? '');
    if (!id || this._fulfilled.has(id)) return false;
    this._fulfilled.add(id);
    try {
      this._onPurchaseSuccess?.({ ...detail, transactionId: id });
    } catch (error) {
      console.error('Billing: onPurchaseSuccess threw', error);
    }
    return true;
  }
}

/** The one billing seam the app talks to. */
export const billing = new BillingService();
