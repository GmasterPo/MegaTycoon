/**
 * Rewarded advertising.
 *
 * Zero dependencies, plain ES module: `@capacitor-community/admob` ships in
 * the debug APK, but no rewarded unit id is configured yet, so this build
 * stays in Mock Mode (a short on-screen test ad) and switches to real AdMob
 * automatically once the ad unit ids below exist.
 *
 * VIP players never watch an ad: `showRewardedAd` resolves immediately with
 * `skippedViaVip`, which is what the "Instant Claim (VIP)" buttons rely on.
 *
 * The caller supplies the VIP check through `initAds`, so this module never
 * imports state, the UI or `main.js` and stays a leaf module.
 */

/** Stable placement keys. Real AdMob ad unit ids map onto these later. */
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

/**
 * Ad unit ids per placement. Empty until the native plugin and the units are
 * created in the AdMob console: an empty id keeps the placement on Mock Mode.
 */
const AD_UNITS = Object.freeze({
  [AD_PLACEMENTS.OFFLINE_DOUBLE]: '',
  [AD_PLACEMENTS.TEMP_INCOME_BOOST]: '',
  [AD_PLACEMENTS.FREE_CASH_CRATE]: '',
  [AD_PLACEMENTS.FREE_GEMS]: '',
});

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

let vipCheck = () => false;
let advertisedMode = 'mock';

/** True for a 30-day pass, a Lifetime unlock or the local test VIP. */
function isVipActive() {
  try {
    return Boolean(vipCheck());
  } catch {
    return false;
  }
}

/**
 * Prepare rewarded ads. `isVip` returns the player's active VIP status; it is
 * read lazily on every ad so a purchase is picked up without a relaunch.
 */
export function initAds({ isVip } = {}) {
  if (typeof isVip === 'function') vipCheck = isVip;
  advertisedMode = nativePlugin() ? 'native' : 'mock';
  console.info(`[ads] rewarded ads ready in ${advertisedMode} mode`);
  return { mode: advertisedMode };
}

/**
 * True when an ad can be shown for `placement`. VIP always can (it skips the
 * ad), Mock Mode always can, and an unknown placement never can.
 */
export function isRewardedAdReady(placement = AD_PLACEMENTS.OFFLINE_DOUBLE) {
  if (!(placement in AD_UNITS)) return false;
  if (isVipActive()) return true;
  return Boolean(nativePlugin()) || advertisedMode === 'mock';
}

/**
 * Show the rewarded ad for `placement` and resolve its outcome:
 * `{ rewarded: true, skippedViaVip: true }` for VIP, `{ rewarded: true,
 * native: true }` for AdMob, `{ rewarded: true, mock: true }` for the debug
 * test ad, or `{ rewarded: false }` when the player cancels.
 */
export async function showRewardedAd(placement = AD_PLACEMENTS.OFFLINE_DOUBLE) {
  if (!(placement in AD_UNITS)) {
    return { rewarded: false, reason: 'unknown-placement', placement };
  }
  // VIP Ad-Skip: no ad is shown, the reward is granted at once.
  if (isVipActive()) {
    return { rewarded: true, skippedViaVip: true, placement };
  }

  const plugin = nativePlugin();
  const adId = AD_UNITS[placement];
  if (plugin && adId) {
    try {
      await plugin.prepareRewardVideoAd?.({ adId });
      await plugin.showRewardVideoAd?.();
      return { rewarded: true, native: true, placement };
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

    const overlay = document.createElement('div');
    overlay.className = 'ad-overlay';
    overlay.setAttribute('role', 'dialog');
    overlay.setAttribute('aria-modal', 'true');
    overlay.setAttribute('aria-label', 'Test rewarded ad');
    overlay.innerHTML = `
      <div class="ad-card">
        <span class="ad-kicker">Rewarded ad · Mock Mode</span>
        <h3>Test Rewarded Ad (Debug Mode)</h3>
        <p class="ad-copy">${PLACEMENT_LABELS[placement] ?? 'Reward'} — no AdMob unit id is configured for this build yet.</p>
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
      overlay.remove();
      resolve({ ...outcome, mock: true, placement });
    };

    cancel.addEventListener('click', () => finish({ rewarded: false, reason: 'cancelled' }));
    document.addEventListener('keydown', function onEscape(event) {
      if (event.key !== 'Escape') return;
      document.removeEventListener('keydown', onEscape);
      finish({ rewarded: false, reason: 'cancelled' });
    });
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
