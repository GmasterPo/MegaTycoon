/**
 * Billing: one small seam between the storefront and in-app purchases.
 *
 * Zero dependencies, plain ES module. The game never imports Capacitor
 * packages: this module only reads the globals the native bridge injects, so
 * the very same storefront keeps working in a plain browser.
 *
 * `USE_LIVE_PLUGIN` stays false until RevenueCat
 * (`@revenuecat/purchases-capacitor`) is installed in the mobile wrapper;
 * until then every call runs in Mock Mode and nothing is charged.
 *
 * Every successful purchase and restore is also written to the Supabase
 * `purchases` audit table. That write is fire-and-forget: a missing network
 * never fails a purchase the player already completed.
 */

import { recordPurchase } from '../net/server.js';

export const CONFIG = {
  /** Flip to true once @revenuecat/purchases-capacitor is in the native shell. */
  USE_LIVE_PLUGIN: false,
  /** RevenueCat public SDK key for the Android app (safe to ship, not a secret). */
  REVENUECAT_ANDROID_KEY: 'goog_YOUR_PUBLIC_SDK_KEY_HERE',
  /** How long a mocked purchase takes, so the loading state is visible. */
  MOCK_DELAY_MS: 800,
};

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
    this._purchases = null;
    this._fulfilled = new Set();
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
  async init({ userId = null, onPurchaseSuccess = null } = {}) {
    this._onPurchaseSuccess = typeof onPurchaseSuccess === 'function' ? onPurchaseSuccess : null;
    this._isMock = true;
    this._purchases = null;

    if (!CONFIG.USE_LIVE_PLUGIN) return { mode: 'mock' };
    const purchases = nativePlugin();
    if (!purchases || typeof purchases.configure !== 'function') return { mode: 'mock' };

    try {
      await purchases.configure({
        apiKey: CONFIG.REVENUECAT_ANDROID_KEY,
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
      products[sku] = { sku, priceString: null, title: null, isMock: true };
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

  /** Restore previous purchases. Mock Mode has nothing to restore. */
  async restorePurchases() {
    if (this._isMock) return { success: true, activeEntitlements: [], mock: true };
    if (!this._purchases) return { success: false, activeEntitlements: [] };

    try {
      const info = await this._purchases.restorePurchases();
      const active = info?.entitlements?.active ?? {};
      const restored = Object.keys(active);
      // Idempotent rows: one stable transaction id per restored entitlement.
      for (const entitlement of restored) this._audit(`restore_${entitlement}`, entitlement);
      return { success: true, activeEntitlements: restored };
    } catch (error) {
      console.warn('Billing: restorePurchases failed', errorMessage(error));
      return { success: false, activeEntitlements: [] };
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
