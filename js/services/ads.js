/**
 * Rewarded advertising.
 *
 * Zero dependencies, plain ES module: the game never imports Capacitor. Inside
 * the native Android or iOS shell every placement loads a real AdMob rewarded
 * ad (`USE_TEST_ADS` picks Google's official test unit for that platform), and
 * a reward is only granted after the SDK reports it. A browser, or a native ad
 * that fails to load/show, falls back to the 5-second on-screen debug overlay.
 *
 * VIP players never watch an ad: `showRewardedAd` resolves immediately with
 * `skippedViaVip`, which is what the "Instant Claim (VIP)" buttons rely on.
 *
 * The caller supplies the VIP check through `initAds`, so this module never
 * imports state, the UI or `main.js` and stays a leaf module.
 */

/** Stable placement keys. One ad unit id maps onto each of them. */
export const AD_PLACEMENTS = Object.freeze({
  /** Double the offline earnings shown in the Welcome Back dialog. */
  OFFLINE_DOUBLE: 'offline_double',
  /** A free, temporary city-wide 2× income boost. */
  TEMP_INCOME_BOOST: 'temp_income_boost',
  /** A scaled Cash crate. */
  FREE_CASH_CRATE: 'free_cash_crate',
  /** A small Gem payout (`game_config.rewarded_ad_gem_payout`). */
  FREE_GEMS: 'free_gems',
});

const KNOWN_PLACEMENTS = new Set(Object.values(AD_PLACEMENTS));

/**
 * Test-mode switch.
 *
 * True serves Google's official test unit for the current platform on every
 * placement: the real AdMob rewarded modal, no revenue and no policy risk.
 * Flip it to false once the live ids in `LIVE_ANDROID_AD_UNITS` and
 * `LIVE_IOS_AD_UNITS` are real, and `AdMob.initialize` stops marking the build
 * as a test client.
 */
export const USE_TEST_ADS = true;

/** Google's official rewarded test units. Android and iOS use different ids. */
const TEST_REWARDED_AD_UNIT = Object.freeze({
  android: 'ca-app-pub-3940256099942544/5224354917',
  ios: 'ca-app-pub-3940256099942544/1712485313',
});

/**
 * Live Android rewarded unit ids, one per placement. Placeholders until the
 * units are created in the AdMob console; replace each one and set
 * `USE_TEST_ADS` false.
 */
const LIVE_ANDROID_AD_UNITS = Object.freeze({
  [AD_PLACEMENTS.OFFLINE_DOUBLE]: 'ca-app-pub-XXXXXXXXXXXXXXXX/ZZZZZZZZZZ',
  [AD_PLACEMENTS.TEMP_INCOME_BOOST]: 'ca-app-pub-XXXXXXXXXXXXXXXX/ZZZZZZZZZZ',
  [AD_PLACEMENTS.FREE_CASH_CRATE]: 'ca-app-pub-XXXXXXXXXXXXXXXX/ZZZZZZZZZZ',
  [AD_PLACEMENTS.FREE_GEMS]: 'ca-app-pub-XXXXXXXXXXXXXXXX/ZZZZZZZZZZ',
});

/**
 * Live iOS rewarded unit ids, one per placement.
 * TODO: Replace each placeholder with the production iOS ad unit ids from the
 * AdMob console before shipping, and set `USE_TEST_ADS` false.
 */
const LIVE_IOS_AD_UNITS = Object.freeze({
  [AD_PLACEMENTS.OFFLINE_DOUBLE]: 'ca-app-pub-XXXXXXXXXXXXXXXX/ZZZZZZZZZZ',
  [AD_PLACEMENTS.TEMP_INCOME_BOOST]: 'ca-app-pub-XXXXXXXXXXXXXXXX/ZZZZZZZZZZ',
  [AD_PLACEMENTS.FREE_CASH_CRATE]: 'ca-app-pub-XXXXXXXXXXXXXXXX/ZZZZZZZZZZ',
  [AD_PLACEMENTS.FREE_GEMS]: 'ca-app-pub-XXXXXXXXXXXXXXXX/ZZZZZZZZZZ',
});

/** `RewardAdPluginEvents` values, copied so `js/` needs no Capacitor import. */
const REWARD_EVENTS = Object.freeze({
  REWARDED: 'onRewardedVideoAdReward',
  DISMISSED: 'onRewardedVideoAdDismissed',
  FAILED_TO_SHOW: 'onRewardedVideoAdFailedToShow',
});

/** How long a native impression may stay unresolved before it is abandoned. */
const NATIVE_EVENT_TIMEOUT_MS = 120_000;

/** Grace period for a reward event queued right behind the dismissed event. */
const DISMISS_GRACE_MS = 150;

/** Short, human labels for the mock dialog. */
const PLACEMENT_LABELS = Object.freeze({
  [AD_PLACEMENTS.OFFLINE_DOUBLE]: 'Double offline earnings',
  [AD_PLACEMENTS.TEMP_INCOME_BOOST]: 'Free temporary 2× income boost',
  [AD_PLACEMENTS.FREE_CASH_CRATE]: 'Free Cash crate',
  [AD_PLACEMENTS.FREE_GEMS]: 'Free Gems',
});

/** The test ad counts down this long before the reward can be claimed. */
const MOCK_COUNTDOWN_SECONDS = 5;

/** True when the native AdMob bridge is present (never in the browser). */
function nativePlugin() {
  const bridge = globalThis.Capacitor ?? globalThis.window?.Capacitor;
  const plugin = bridge?.Plugins?.AdMob;
  return plugin && typeof plugin === 'object' ? plugin : null;
}

/** Native platform reported by Capacitor ('android', 'ios' or 'web'). */
function capacitorPlatform() {
  const bridge = globalThis.Capacitor ?? globalThis.window?.Capacitor;
  try {
    if (!bridge?.isNativePlatform?.()) return 'web';
    return bridge.getPlatform?.() === 'ios' ? 'ios' : 'android';
  } catch {
    return 'web';
  }
}

/**
 * The rewarded unit for a placement on this platform, or '' on the web.
 *
 * TODO: Replace the iOS live placeholders in LIVE_IOS_AD_UNITS with production
 * iOS ad unit ids before shipping. Never pass an Android unit id to iOS (or
 * the reverse): each platform has its own AdMob ad units.
 */
function adUnitFor(placement) {
  const platform = capacitorPlatform();
  if (platform === 'ios') {
    return USE_TEST_ADS ? TEST_REWARDED_AD_UNIT.ios : LIVE_IOS_AD_UNITS[placement] ?? '';
  }
  if (platform === 'android') {
    return USE_TEST_ADS ? TEST_REWARDED_AD_UNIT.android : LIVE_ANDROID_AD_UNITS[placement] ?? '';
  }
  return '';
}

let vipCheck = () => false;
let advertisedMode = 'mock';
/** Resolves once the native SDK has initialized, so no ad request can race it. */
let initPromise = null;

/** True for a 30-day pass, a Lifetime unlock or the local test VIP. */
function isVipActive() {
  try {
    return Boolean(vipCheck());
  } catch {
    return false;
  }
}

/**
 * Start the ads SDK once. Deliberately not awaited by boot: a slow SDK must
 * never delay the first frame, and Mock Mode has none to start.
 */
function initializeAdMob(plugin) {
  initPromise = Promise.resolve()
    .then(() => plugin.initialize?.({ initializeForTesting: USE_TEST_ADS }))
    .then(() => console.info(`[ads] AdMob initialized (test mode: ${USE_TEST_ADS})`))
    .catch((error) => console.warn('[ads] AdMob initialize failed:', error?.message ?? error));
  return initPromise;
}

/**
 * Prepare rewarded ads. `isVip` returns the player's active VIP status; it is
 * read lazily on every ad so a purchase is picked up without a relaunch.
 */
export function initAds({ isVip } = {}) {
  if (typeof isVip === 'function') vipCheck = isVip;
  const plugin = nativePlugin();
  advertisedMode = plugin ? 'native' : 'mock';
  // AdMob must be initialized before the first request; a no-op on the web.
  if (plugin) initializeAdMob(plugin);
  console.info(`[ads] rewarded ads ready in ${advertisedMode} mode`);
  return { mode: advertisedMode };
}

/**
 * True when an ad can be shown for `placement`. VIP always can (it skips the
 * ad), Mock Mode always can, and an unknown placement never can.
 */
export function isRewardedAdReady(placement = AD_PLACEMENTS.OFFLINE_DOUBLE) {
  if (!KNOWN_PLACEMENTS.has(placement)) return false;
  if (isVipActive()) return true;
  return Boolean(nativePlugin()) || advertisedMode === 'mock';
}

/**
 * Prepare and show one native rewarded ad, resolving only once the SDK reports
 * the reward (`Rewarded`), an early dismissal, or a show failure.
 */
async function showNativeRewardedAd(plugin, adId) {
  if (initPromise) await initPromise;

  const handles = [];
  let settled = false;
  let finish;
  const impression = new Promise((resolve) => { finish = resolve; });
  const settle = (result) => {
    if (settled) return;
    settled = true;
    finish(result);
  };
  const listen = async (event, handler) => {
    try {
      const handle = await plugin.addListener?.(event, handler);
      if (handle) handles.push(handle);
    } catch {
      // An older plugin without events: the show() value is still checked.
    }
  };
  const release = () => {
    for (const handle of handles) {
      try {
        Promise.resolve(handle?.remove?.()).catch(() => {});
      } catch {
        /* listener cleanup is best-effort */
      }
    }
    handles.length = 0;
  };

  // Listen before showing: the reward event can fire the moment the ad ends.
  await listen(REWARD_EVENTS.REWARDED, (reward) => settle({ rewarded: true, reward, native: true }));
  await listen(REWARD_EVENTS.FAILED_TO_SHOW, (error) => settle({ rewarded: false, reason: 'failed-to-show', error }));
  await listen(REWARD_EVENTS.DISMISSED, () => {
    // A reward event can land right behind the dismissed one: give it a moment
    // before calling this an early close.
    setTimeout(() => settle({ rewarded: false, cancelled: true }), DISMISS_GRACE_MS);
  });

  // `showRewardVideoAd` only settles when the reward is earned, and never on
  // an early dismissal or a failed show: the promise is watched, not awaited,
  // and the events above decide the outcome.
  Promise.resolve()
    .then(() => plugin.prepareRewardVideoAd?.({ adId }))
    .then(() => plugin.showRewardVideoAd?.())
    .then((shown) => {
      // The event is authoritative; the resolved item is a safety net for
      // plugin versions that resolve before RewardAdPluginEvents.Rewarded.
      if (shown && (shown.amount !== undefined || shown.type !== undefined)) {
        settle({ rewarded: true, reward: shown, native: true });
      }
    })
    .catch((error) => settle({ rewarded: false, reason: 'failed', error }));

  // Never hang on a device that emits no event at all.
  let timer = null;
  const timeout = new Promise((resolve) => {
    timer = setTimeout(() => resolve({ rewarded: false, reason: 'event-timeout' }), NATIVE_EVENT_TIMEOUT_MS);
  });
  const result = await Promise.race([impression, timeout]);
  if (timer !== null) clearTimeout(timer);
  settled = true;
  release();
  return result;
}

/**
 * Show the rewarded ad for `placement` and resolve its outcome:
 * `{ rewarded: true, skippedViaVip: true }` for VIP, `{ rewarded: true,
 * native: true }` for a completed AdMob impression, `{ rewarded: true,
 * mock: true }` for the debug overlay, or `{ rewarded: false }` when the
 * player cancels or the ad cannot be shown.
 */
export async function showRewardedAd(placement = AD_PLACEMENTS.OFFLINE_DOUBLE) {
  if (!KNOWN_PLACEMENTS.has(placement)) {
    return { rewarded: false, reason: 'unknown-placement', placement };
  }
  // VIP Ad-Skip: no ad is shown, the reward is granted at once.
  if (isVipActive()) {
    return { rewarded: true, skippedViaVip: true, placement };
  }

  const plugin = nativePlugin();
  const adId = adUnitFor(placement);
  if (plugin && adId) {
    try {
      const result = await showNativeRewardedAd(plugin, adId);
      if (result?.rewarded) return { ...result, placement };
      // The player closed the ad before earning it: never hand out the reward.
      if (result?.cancelled) return { rewarded: false, cancelled: true, placement };
      console.warn('[ads] native rewarded ad did not complete, using the test ad:', result?.reason ?? 'unknown');
    } catch (error) {
      // A missing unit, no fill or a plugin failure must never block the
      // reward in the debug build: fall back to the test ad instead.
      console.warn('[ads] native rewarded ad failed, using the test ad:', error?.message ?? error);
    }
  }
  return showMockAd(placement);
}

/**
 * The Mock Mode overlay: "Test Rewarded Ad (Debug Mode)", a five second
 * countdown, a Claim button that unlocks at zero and a Cancel button.
 */
function showMockAd(placement) {
  return new Promise((resolve) => {
    // Node (the simulation tests) has no DOM: cancel honestly instead of
    // pretending an ad was shown.
    if (typeof document === 'undefined' || !document.body) {
      resolve({ rewarded: false, mock: true, placement, reason: 'no-dom' });
      return;
    }

    let remaining = MOCK_COUNTDOWN_SECONDS;
    let finished = false;
    let timer = null;
    let onEscape = null;

    const overlay = document.createElement('div');
    overlay.className = 'ad-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Test rewarded ad');
    overlay.innerHTML = `
      <div class="ad-card">
        <span class="ad-kicker">Rewarded ad · Mock Mode</span>
        <h3>Test Rewarded Ad (Debug Mode)</h3>
        <p class="ad-copy">${PLACEMENT_LABELS[placement] ?? 'Reward'} — the native Google test ad is not available here, so this is the debug overlay.</p>
        <div class="ad-countdown"><strong class="ad-count" data-ad="count">${remaining}</strong><span>seconds</span></div>
        <p class="ad-status" data-ad="status" aria-live="polite">The claim unlocks when the countdown ends.</p>
        <div class="ad-actions">
          <button type="button" class="btn ghost" data-ad="cancel">Cancel Ad</button>
          <button type="button" class="btn primary" data-ad="claim" disabled>Claim Reward (${remaining}s)</button>
        </div>
      </div>`;

    const count = overlay.querySelector('[data-ad="count"]');
    const status = overlay.querySelector('[data-ad="status"]');
    const claim = overlay.querySelector('[data-ad="claim"]');
    const cancel = overlay.querySelector('[data-ad="cancel"]');
    // Set the starting state in script as well as in markup, so the claim can
    // never be tapped before the countdown even if the attribute is ignored.
    count.textContent = String(remaining);
    claim.disabled = true;
    claim.textContent = `Claim Reward (${remaining}s)`;

    const finish = (outcome) => {
      if (finished) return;
      finished = true;
      if (timer !== null) clearInterval(timer);
      // The Escape handler outlives the overlay unless it is removed here.
      if (onEscape) document.removeEventListener('keydown', onEscape);
      onEscape = null;
      overlay.remove();
      resolve({ ...outcome, mock: true, placement });
    };

    cancel.addEventListener('click', () => finish({ rewarded: false, reason: 'cancelled' }));
    onEscape = (event) => {
      if (event.key !== 'Escape') return;
      finish({ rewarded: false, reason: 'cancelled' });
    };
    document.addEventListener('keydown', onEscape);
    claim.addEventListener('click', () => {
      if (remaining > 0) return;
      finish({ rewarded: true });
    });

    timer = setInterval(() => {
      remaining -= 1;
      if (remaining > 0) {
        count.textContent = String(remaining);
        claim.textContent = `Claim Reward (${remaining}s)`;
        return;
      }
      clearInterval(timer);
      timer = null;
      count.textContent = '0';
      status.textContent = 'Reward ready — claim it now.';
      claim.textContent = 'Claim Reward';
      claim.disabled = false;
      claim.focus?.();
    }, 1000);

    document.body.appendChild(overlay);
  });
}
