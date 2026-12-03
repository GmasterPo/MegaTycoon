/**
 * Native awareness for the Capacitor Android wrapper.
 *
 * The game never imports Capacitor packages. This module only reads the globals
 * the Capacitor bridge injects at runtime, so the very same files keep working
 * in a plain browser: everything reports "not native" and every helper is a
 * quiet no-op. No bundler, no npm imports — plain ES module.
 */

function bridge() {
  try {
    return globalThis.Capacitor ?? null;
  } catch {
    return null;
  }
}

/** True only inside the Capacitor Android shell, false in every browser. */
export function isNativePlatform() {
  try {
    return Boolean(bridge()?.isNativePlatform?.());
  } catch {
    return false;
  }
}

/** 'android' in the shell, 'web' everywhere else. Handy for conditional UI. */
export function nativePlatform() {
  try {
    return isNativePlatform() ? String(bridge()?.getPlatform?.() ?? 'android') : 'web';
  } catch {
    return 'web';
  }
}

function plugins() {
  try {
    return bridge()?.Plugins ?? null;
  } catch {
    return null;
  }
}

function messageOf(error) {
  if (error instanceof Error) return error.message;
  return String(error ?? 'Unknown error');
}

function stackOf(error) {
  return error instanceof Error ? String(error.stack ?? '') : '';
}

/**
 * Placeholder crash reporting. Firebase Crashlytics is not installed yet, so
 * this returns false in the browser and in the native shell until the plugin is
 * added. Resolves to true only once a native plugin accepted the report.
 */
export async function logCrash(error, context = {}) {
  if (!isNativePlatform()) return false;
  const plugin = plugins()?.Crashlytics;
  const record = plugin?.recordException ?? plugin?.logCrash;
  if (typeof record !== 'function') return false;
  try {
    await record.call(plugin, {
      message: messageOf(error),
      stack: stackOf(error),
      ...context,
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Placeholder analytics event. Firebase Analytics is not installed yet, so this
 * is a no-op until the plugin registers itself. Never throws.
 */
export async function logEvent(name, params = {}) {
  if (!isNativePlatform() || typeof name !== 'string' || !name) return false;
  const analytics = plugins()?.FirebaseAnalytics ?? plugins()?.Analytics;
  if (typeof analytics?.logEvent !== 'function') return false;
  try {
    await analytics.logEvent({ name, params });
    return true;
  } catch {
    return false;
  }
}

/**
 * Placeholder in-app purchase. Google Play Billing is not installed yet, so
 * this resolves to null instead of pretending a purchase happened. Callers must
 * treat null as "not available on this platform".
 */
export async function purchaseProduct(productId) {
  if (!isNativePlatform() || typeof productId !== 'string' || !productId) return null;
  const billing = plugins()?.PlayBilling ?? plugins()?.Billing;
  if (typeof billing?.purchase !== 'function') return null;
  try {
    return (await billing.purchase({ productId })) ?? null;
  } catch {
    return null;
  }
}
