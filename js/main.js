/**
 * Mega City Tycoon — bootstrap, routing and the game loop.
 *
 * Responsibilities kept deliberately narrow: start the state, own the clock,
 * route `data-action` clicks into the core modules, and paint the screens.
 * Every number comes from `js/core/*`; nothing is faked in the UI.
 */

import {
  BUSINESS_BY_ID,
  CURRENCIES,
  DISTRICT_BY_ID,
  DISTRICTS,
  GAME,
  applyBetaConfig,
  applyCityGenerationConfig,
  applyCurrencyExchangeConfig,
  applyEconomyConfig,
  applyPrestigeConfig,
  applySupplyChainConfig,
  formatNumber,
} from './data/config.js';
import { addMoney, balanceOf, money, unlockedCurrencies } from './core/economy.js';
import {
  createInitialState,
  eraseSave,
  exportSave,
  importSave,
  loadState,
  normalizeState,
  saveState,
  STORAGE,
} from './core/state.js';
import { applyOfflineIncome, accrueInactiveCities, tick, unlockDistrict as unlockDistrictNow } from './core/progression.js';
import * as Biz from './core/business.js';
import * as Workers from './core/workers.js';
import * as Store from './core/store.js';
import * as Exchange from './core/exchange.js';
import { applyBetaCurrencyGrant, betaTopUpAvailable, betaTopUpMessage } from './core/beta.js';
import { billing, isVipSku, vipSkuForKind } from './services/billing.js';
import { AD_PLACEMENTS, initAds, showRewardedAd } from './services/ads.js';
import * as Reward from './core/rewardedAds.js';
import { applyPromoRewards } from './core/promoCodes.js';
import * as Vip from './core/vip.js';
import { applyTimeSkip } from './core/timeSkip.js';
import * as Perks from './core/perks.js';
import * as Secrets from './core/secrets.js';
import * as Crisis from './core/crisis.js';
import * as World from './core/world.js';
import * as Managers from './core/managers.js';
import * as Trade from './core/trade.js';
import * as Bunkers from './core/bunkers.js';
import { incidentAlerts } from './core/events.js';
import * as Net from './net/server.js';
import { isNativePlatform } from './net/nativeBridge.js';
import * as Support from './core/incidentSupport.js';
import { playSound } from './core/audio.js';
import { CityMap } from './render/city.js';
import { applyCityMapOverrides, loadCityMapManifest } from './map/cities.js';
import * as MapMech from './map/mechanics.js';
import { InteriorView } from './render/interior.js';
import * as UI from './ui/screens.js';
import * as WorldUI from './ui/worldScreens.js';

// The 25-city manifest loads in the background: the built-in blueprint paints
// the first frame, then any updated file re-lays the active city.
const cityManifestReady = loadCityMapManifest().catch(() => null);

const game = {
  state: null,
  screen: 'city',
  selection: null,
  businessId: null,
  speed: 1,
  panelOpen: window.innerWidth > 820,
  objectiveOpen: false,
  currencyDrawerOpen: false,
  lastFrame: performance.now(),
  lastTick: Date.now(),
  lastRefresh: 0,
  lastPointerAt: 0,
  storeSection: 'gems',
  /** The Welcome Back payout, kept so a rewarded ad can double it. */
  offlineReport: null,
  offlineDoubled: false,
  storeCategory: 'gems',
  storeReturn: 'city',
  storePending: null,
  storePurchasing: false,
  vipPurchasing: false,
  actionLock: {},
  leaseWarnedAt: {},
  cityMap: null,
  interior: null,
  interiorStation: 0,
  bunkerId: null,
  worldFilter: 'all',
  businessFilter: 'all',
  businessCollapsed: {},
  workerFilter: 'all',
  workerSort: 'rarity',
  financeCurrency: null,
  financeSignature: null,
  manageCityId: null,
  // Authoritative save: the server owns the accepted state and revision.
  revision: 0,
  serverOnline: false,
  serverInFlight: false,
  serverPending: false,
  pushTimer: null,
  // Supabase backup used when no game server answers (APK, static host).
  cloudInFlight: false,
  cloudPending: false,
  cloudTimer: null,
  cloudConfig: null,
  accountBusy: false,
};

const $ = (id) => document.getElementById(id);

const REASONS = {
  'insufficient-funds': 'Not enough funds',
  'unknown-business': 'Unknown business',
  'unknown-worker': 'Unknown worker',
  'district-locked': 'District is locked',
  'already-open': 'Business already open',
  'station-at-max-units': 'Station already built',
  'station-not-built': 'Build the station first',
  'requires-previous-station': 'Build the previous station first',
  'max-level': 'Already at maximum level',
  'max-slots': 'All worker slots unlocked',
  'slot-occupied': 'That slot is taken',
  'invalid-slot': 'Invalid slot',
  'not-assigned': 'Worker is not assigned',
  'already-unlocked': 'District already unlocked',
  'requirements-not-met': 'District requirements not met',
  'premium-locked': 'Gems are required for premium draws',
  'max-tier': 'Already at the highest manager tier',
  'city-not-visited': 'Visit this city before hiring a manager',
  'route-limit': 'All trade route slots are in use',
  'route-exists': 'These cities are already connected',
  'same-city': 'Choose a different city',
  'already-owned': 'Building already owned',
  'station-threshold-not-met': 'Build 75% of stations first',
  'lease-inactive': 'Lease is inactive',
  'nothing-due': 'Nothing is due',
  'vip-locked': 'A Velocity Pass is required to upgrade VP',
  'lifetime-required': 'The Lifetime Founder unlock is required for that perk',
  'unknown-environment': 'Unknown environment preset',
  'unknown-theme': 'Unknown city theme',
  'unknown-business': 'That business no longer exists',
  'insufficient-gems': 'Not enough Gems',
  'duplicate-skip': 'That time skip was already processed',
  'no-income': 'No eligible business income right now',
  'invalid-request': 'Invalid time skip request',
  'vp-max': 'VP is already at maximum level',
  'permanent-unlock': 'VIP is permanently unlocked',
  'testing-disabled': 'Local VIP testing is not active',
  'unknown-boost': 'Unknown boost tier',
  'no-lease': 'No active lease',
  'sirens-locked': 'Sirens unlock at a higher prestige level',
  'no-warning': 'No incident warning is active',
  'already-reinforced': 'That district is already reinforced',
  'district-locked': 'That district is not unlocked',
  'must-be-in-city': 'Travel to this city to buy its policy',
  'unknown-policy': 'Unknown insurance policy',
  'unknown-city': 'Unknown city',
  'unknown-district': 'Unknown district',
  'exchange-disabled': 'Currency exchange is paused',
  'unsupported-currency': 'That currency is not in the upward exchange ladder',
  'base-currency': 'Start the exchange from Gold or higher',
  'daily-cap': 'Daily exchange cap reached — resets at 00:00 UTC',
  'route-missing': 'That supply route no longer exists',
  'supplier-missing': 'This route has no upstream supplier yet',
  'tier-maxed': 'This supply route is already at Tier 5',
  'supply-disabled': 'Supply-chain routes are paused',
};

function explain(result, fallbackCurrency) {
  const base = REASONS[result.reason] ?? 'Action not possible';
  if (result.reason === 'insufficient-funds' && result.cost) {
    return `${base} — need ${money(result.currency ?? fallbackCurrency ?? 'cash', result.cost)}`;
  }
  return base;
}

function toast(message, tone = '', force = false) {
  if (!force && !game.state?.settings.notifications) return;
  const host = $('toasts');
  if (!host) return;
  const node = document.createElement('div');
  node.className = `toast ${tone}`;
  node.textContent = message;
  host.append(node);
  window.setTimeout(() => node.classList.add('out'), 2600);
  window.setTimeout(() => node.remove(), 3200);
}

function announceCrisisEvents(events = [], limit = 3) {
  let shown = 0;
  for (const event of events) {
    if (!event?.notify || shown >= limit) continue;
    toast(event.message, event.severity === 'critical' || event.severity === 'bad' ? 'bad' : 'warn');
    shown += 1;
  }
  // One OS alert per incident: a storm that hits several businesses, and the
  // director repairs it then causes, never fan out into one alert per row.
  for (const alert of incidentAlerts(events).slice(0, limit)) notifyIncident(alert);
}

/**
 * OS notification for incidents while the game is only in a background tab.
 * This cannot wake a closed app (the static PWA has no push server), but it
 * covers the realistic idle case and follows the notifications setting.
 */
function notifyIncident(alert) {
  if (!game.state?.settings.notifications || !document.hidden) return;
  if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
  if (!navigator.serviceWorker?.ready) return;
  navigator.serviceWorker.ready.then((registration) => registration.showNotification('Mega City Tycoon', {
    body: alert.message ?? 'A new incident was reported.',
    tag: alert.id ?? `incident-${Date.now()}`,
    icon: './icons/icon-192.png',
    badge: './icons/icon-192.png',
  })).catch(() => {
    /* notifications are optional */
  });
}

/** App badge: unrepaired incident damage plus a pending warning. */
function updateAppBadge() {
  if (!navigator.setAppBadge) return;
  const state = game.state;
  if (!state) return;
  const damaged = Object.values(state.businesses ?? {})
    .filter((business) => business.damage?.status === 'damaged').length;
  const count = Math.min(99, damaged + (Support.incomingIncident(state) ? 1 : 0));
  if (game.badged === count) return;
  game.badged = count;
  if (count > 0) navigator.setAppBadge(count)?.catch?.(() => {});
  else navigator.clearAppBadge?.()?.catch?.(() => {});
}

function handleBunkerEvents(events = []) {
  for (const event of events) {
    if (!event) continue;
    if (event.type === 'bunker-completed') {
      game.bunkerId = event.bunkerId;
      safeSave();
      toast(`${event.bunkerId.toUpperCase()} stabilized — +${formatNumber(event.gems)} Gems`, 'gold');
      if (!game.state.bunkers[event.bunkerId]?.bannerSeen) {
        openModal(WorldUI.modalBunkerSuccess(game.state, event.bunkerId));
      }
    } else if (event.type === 'bunker-failed') {
      toast(`${event.bunkerId.toUpperCase()} challenge failed — 24h cooldown`, 'bad');
      safeSave();
      refresh(true);
    }
  }
}

function maybeShowBunkerBanner() {
  for (const id of ['alpha', 'omega']) {
    const bunker = game.state.bunkers?.[id];
    if (bunker?.status === 'completed' && !bunker.bannerSeen) {
      game.bunkerId = id;
      window.setTimeout(() => {
        if ($('modal')?.hidden !== false) return;
        openModal(WorldUI.modalBunkerSuccess(game.state, id));
      }, 500);
      return;
    }
  }
}

function sound(kind) {
  playSound(kind, game.state?.settings.sound !== false);
}

function safeSave() {
  try {
    saveState(game.state);
  } catch {
    /* storage can be blocked; the game keeps running in memory */
  }
  queueServerSave();
}

function copyText(text) {
  const value = String(text ?? '');
  if (navigator.clipboard?.writeText) return navigator.clipboard.writeText(value);
  const field = document.createElement('textarea');
  field.value = value;
  field.setAttribute('readonly', '');
  field.style.position = 'fixed';
  field.style.opacity = '0';
  document.body.appendChild(field);
  field.focus();
  field.select();
  const copied = document.execCommand('copy');
  field.remove();
  return copied ? Promise.resolve() : Promise.reject(new Error('copy-failed'));
}

/** Replace the live game with a state the server accepted. */
function adoptSave(save, message, revision) {
  game.state = normalizeState(save);
  World.ensureWorld(game.state);
  if (Number.isFinite(Number(revision))) game.revision = Number(revision);
  game.cityMap?.setState(game.state);
  game.lastTick = Date.now();
  try {
    saveState(game.state);
  } catch {
    /* the cache is optional; the server still holds the save */
  }
  if (message) toast(message, 'good');
  refresh(true);
}

/**
 * Redeem a code without a server, which is how the Android build works.
 *
 * The APK has no backend, so prepare-web gives it its own beta code table
 * (`js/net/nativeCodes.js`, never part of the web package). The browser fails
 * the native check and keeps the server-only codes. Returns the credited
 * message when a code was accepted, or null.
 */
async function redeemOnDevice(code) {
  if (!isNativePlatform()) return null;
  let table = null;
  try {
    table = await import('./net/nativeCodes.js');
  } catch {
    table = null;
  }
  if (typeof table?.redeemBetaCode !== 'function') return null;
  let result = null;
  try {
    result = await table.redeemBetaCode(code, game.state);
  } catch {
    result = null;
  }
  if (!result?.ok) return null;

  const credited = Object.entries(result.applied ?? {});
  if (credited.length === 0) {
    return { ok: true, text: 'Code accepted — wallets are already at the granted balance' };
  }
  const granted = credited
    .map(([currency, amount]) => `+${formatNumber(amount)} ${CURRENCIES[currency]?.name ?? currency}`)
    .join(' · ');
  return { ok: true, text: `Code accepted · ${granted}` };
}

/** Record the code, save immediately and show the reward summary. */
function finishPromoRedemption(code, text) {
  if (game.state) {
    const codes = Array.isArray(game.state.redeemedCodes) ? game.state.redeemedCodes : [];
    if (!codes.includes(code)) game.state.redeemedCodes = [...codes, code].slice(-200);
    safeSave();
    flushCloudSave().catch(() => {});
  }
  game.codeDraft = '';
  game.codeStatus = { kind: 'good', text };
  toast(text, 'good', true);
  sound('gold');
  refresh(true);
}

/** Existing server and on-device code tables, for an offline fallback. */
async function redeemWithExistingTables(code) {
  if (game.serverOnline) {
    let result = null;
    try {
      result = await Net.redeemCode(code, game.state, game.revision);
    } catch {
      result = null;
    }
    if (result?.conflict) {
      restoreFromServer(result);
      return { ok: false, text: 'Save changed — try the code again' };
    }
    if (result?.online && result.ok && result.save) {
      adoptSave(result.save, null, result.revision);
      return { ok: true, text: 'Code accepted · local code table' };
    }
    if (result?.online && result.reason === 'rate-limited') {
      return { ok: false, text: 'Too many codes — try again in a minute' };
    }
    if (result && !result.online) game.serverOnline = false;
  }
  const device = await redeemOnDevice(code);
  return device?.ok ? device : { ok: false, text: '' };
}

/** A rejected save is replaced by the server's last trusted one. */
function restoreFromServer(canonical) {
  if (!canonical?.save) {
    // Without a trusted server save there is nothing to restore; stop pushing
    // so the player is not met with the same refusal every autosave.
    game.serverOnline = false;
    toast('Save rejected — reload the page to reseed', 'bad');
    return;
  }
  adoptSave(canonical.save, 'Progress restored from the server', canonical.revision);
}

/** Debounced sync: a burst of actions becomes one validated save. */
function queueServerSave() {
  if (!game.state) return;
  if (!game.serverOnline) {
    // No game server here, so the cloud keeps the backup instead.
    queueCloudSave();
    return;
  }
  if (game.serverInFlight) {
    game.serverPending = true;
    return;
  }
  if (game.pushTimer) return;
  game.pushTimer = window.setTimeout(() => {
    game.pushTimer = null;
    pushServerSave();
  }, 2000);
}

async function pushServerSave() {
  if (!game.serverOnline || !game.state) return;
  if (game.serverInFlight) {
    game.serverPending = true;
    return;
  }
  game.serverInFlight = true;
  let result;
  try {
    result = await Net.pushSave(game.state, game.revision);
  } catch {
    result = { online: false };
  } finally {
    game.serverInFlight = false;
  }
  if (!result.online) {
    game.serverOnline = false;
    return false;
  }
  if (result.conflict) {
    restoreFromServer(result);
    return false;
  }
  if (!result.ok) return false;
  game.revision = result.revision;
  if (game.serverPending) {
    game.serverPending = false;
    queueServerSave();
  }
  return true;
}

/**
 * Cloud backup, used only while no game server answers. Debounced so a burst
 * of actions becomes one upsert, and skipped entirely when Supabase is
 * unreachable: localStorage is always the save of record offline.
 */
function queueCloudSave() {
  if (!game.state || game.cloudTimer) return;
  game.cloudTimer = globalThis.setTimeout(() => {
    game.cloudTimer = null;
    pushCloudSave();
  }, 3000);
}

/**
 * Push the cloud backup now instead of on the 3s debounce: a purchase and a
 * pause/background are the moments where a frozen app would drop the timer.
 */
function flushCloudSave() {
  if (!game.state || game.serverOnline) return Promise.resolve(false);
  if (game.cloudTimer) {
    globalThis.clearTimeout(game.cloudTimer);
    game.cloudTimer = null;
  }
  return pushCloudSave();
}

/**
 * Persist a completed prestige immediately. The local save is written first
 * and synchronously, so the new Prestige level, Gems and the reset run state
 * survive a crash even with no network. The Supabase `player_saves` upsert is
 * then queued: with no game server it is flushed at once, and a failure keeps
 * `pendingCloudSync` set so the next launch retries the queued upsert.
 */
function persistPrestigeSave() {
  if (!game.state) return Promise.resolve(false);
  try {
    saveState(game.state);
  } catch {
    /* blocked storage still leaves the in-memory reset playable */
  }
  markCloudSyncPending();
  if (game.serverOnline) return Promise.resolve(false);
  return flushCloudSave().catch(() => false);
}

/** Mark the local save as waiting for the next successful cloud push. */
function markCloudSyncPending() {
  if (!game.state) return false;
  if (!game.state.pendingCloudSync) {
    game.state.pendingCloudSync = true;
    try {
      saveState(game.state);
    } catch {
      /* the flag stays in memory and the next safeSave persists it */
    }
  }
  return true;
}

async function pushCloudSave() {
  if (!game.state || game.serverOnline) return;
  if (game.cloudInFlight) {
    game.cloudPending = true;
    return;
  }
  game.cloudInFlight = true;
  let result = null;
  try {
    result = await Net.saveToCloud(game.state);
  } catch {
    result = null;
  } finally {
    game.cloudInFlight = false;
  }
  if (!result?.ok) return false;
  if (game.state.pendingCloudSync) {
    game.state.pendingCloudSync = false;
    try {
      saveState(game.state);
    } catch {
      /* the flag clears again on the next push if storage is blocked */
    }
  }
  if (game.cloudPending) {
    game.cloudPending = false;
    queueCloudSave();
  }
  return true;
}

function setHTML(element, html) {
  if (!element) return;
  if (element.innerHTML === html) return;
  const scroll = element.scrollTop;
  const scrollLeft = element.scrollLeft;
  const nested = [...element.querySelectorAll('[data-scroll-key]')].map((node) => ({
    key: node.dataset.scrollKey,
    top: node.scrollTop,
    left: node.scrollLeft,
  }));
  element.innerHTML = html;
  element.scrollTop = scroll;
  element.scrollLeft = scrollLeft;
  for (const saved of nested) {
    const node = [...element.querySelectorAll('[data-scroll-key]')]
      .find((candidate) => candidate.dataset.scrollKey === saved.key);
    if (!node) continue;
    node.scrollTop = saved.top;
    node.scrollLeft = saved.left;
  }
}

/* ------------------------------------------------------------- rendering */

function renderHud() {
  const state = game.state;
  setHTML($('hud-currencies'), UI.hudCurrencies(state, game.currencyDrawerOpen));
  setHTML($('hud-rate'), UI.hudRate(state));
  setHTML($('hud-explorer'), UI.hudExplorer(state));
  const drawer = $('hud-currency-drawer');
  if (drawer) {
    // Balances refresh every tick; keep the player's scroll position while the
    // ledger is open instead of snapping back to the premium row.
    const drawerScroll = drawer.scrollTop;
    setHTML(drawer, UI.hudCurrencyDrawer(state));
    drawer.scrollTop = drawerScroll;
    drawer.hidden = !game.currencyDrawerOpen;
  }
  setHTML($('map-alert'), UI.mapAlert(state, game.cityMap));
}

function refresh(force = false) {
  const now = Date.now();
  // Never rebuild a sheet while a click is in flight: the button under the
  // pointer would be replaced between pointerdown and pointerup and the click
  // would be lost (notably when players tap purchases rapidly).
  if (!force && (now - game.lastRefresh < 800 || now - game.lastPointerAt < 400)) return;
  game.lastRefresh = now;
  const state = game.state;
  if (!state) return;

  renderHud();

  const modal = $('modal');
  if (modal && !modal.hidden) {
    // Actions re-render the sheet themselves; the idle tick keeps its live
    // countdowns and reinforcement rows current in the meantime.
    if (!force) {
      updateOpenDesk(now);
      updateOpenMapCard(now);
    }
    return;
  }

  if (game.screen === 'world') {
    setHTML($('world-sub'), `${World.prestigeInfo(state).unlockedCount}/25 cities · Prestige ${World.prestigeInfo(state).level}`);
    setHTML($('world-body'), WorldUI.worldScreen(state, now, { filter: game.worldFilter }));
    return;
  }
  if (game.screen === 'bunker') {
    const bunkerInfo = game.bunkerId ? Bunkers.bunkerInfo(state, game.bunkerId, now) : null;
    setHTML($('bunker-sub'), bunkerInfo ? `${bunkerInfo.def.shortName.toUpperCase()} · ${String(bunkerInfo.status).toUpperCase()}` : '');
    setHTML($('bunker-body'), bunkerInfo ? WorldUI.bunkerScreen(state, game.bunkerId, now) : '');
    return;
  }
  if (game.screen === 'managers') {
    setHTML($('managers-sub'), WorldUI.managersSubtitle(state));
    setHTML($('managers-body'), WorldUI.managersScreen(state, now));
    return;
  }

  setHTML($('district-chips'), UI.districtChips(state));
  setHTML($('objective-banner'), UI.objectiveHtml(state, game.objectiveOpen));

  const panel = $('city-panel');
  if (panel) {
    setHTML(panel, `${WorldUI.managerPlacementCard(state)}${UI.cityPanel(state, game.selection)}`);
    panel.hidden = !game.panelOpen;
    $('screen-city')?.classList.toggle('has-panel', Boolean(game.panelOpen));
  }

  switch (game.screen) {
    case 'interior': {
      if (!game.businessId) break;
      const snapshot = Biz.businessSnapshot(state, game.businessId);
      if (snapshot) {
        const boostLabel = snapshot.boost ? ` · ⚡ +${Math.round(snapshot.boost.bonus * 100)}%` : '';
        setHTML($('interior-title'), `<strong>${snapshot.def.icon} ${snapshot.def.name}</strong><small>${snapshot.district.name} · Level ${snapshot.level} · VP ${snapshot.vp.level}${boostLabel} · ${money(snapshot.currency, snapshot.income)}/s</small>`);
        const manage = document.querySelector('#screen-interior [data-action="openBusiness"]');
        if (manage) manage.dataset.id = game.businessId;
        $('screen-interior')?.classList.toggle('is-vip-boosted', Boolean(snapshot.boost));
      }
      setHTML($('interior-panel'), UI.interiorPanel(state, game.businessId, game.interiorStation));
      break;
    }
    case 'businesses':
      setHTML($('businesses-sub'), `${Object.values(state.businesses).filter((business) => business.unlocked).length} open · ${DISTRICTS.filter((district) => state.districts[district.id]?.unlocked).length}/7 districts`);
      setHTML($('businesses-body'), UI.businessesScreen(state, { filter: game.businessFilter, collapsed: game.businessCollapsed }));
      break;
    case 'business': {
      if (!game.businessId) break;
      const def = BUSINESS_BY_ID[game.businessId];
      setHTML($('business-title'), def ? `${def.icon} ${def.name}` : 'Business');
      const interiorButton = document.querySelector('#screen-business [data-action="enterInterior"]');
      if (interiorButton) interiorButton.dataset.id = game.businessId;
      setHTML($('business-body'), UI.businessScreen(state, game.businessId));
      break;
    }
    case 'workers':
      setHTML($('workers-fragments'), `${formatNumber(state.fragments)} fragments · ${Object.keys(state.workers).length} workers`);
      setHTML($('workers-body'), UI.workersScreen(state, { filter: game.workerFilter, sort: game.workerSort }));
      break;
    case 'city-management':
      setHTML($('city-management-body'), UI.cityManagementScreen(state));
      break;
    case 'finance': {
      const signature = UI.financeStructure(state, game.financeCurrency);
      if (!force && signature === game.financeSignature && UI.updateFinance(state, game.financeCurrency)) {
        const sub = $('finance-sub');
        const next = UI.financeSubtitle(state, game.financeCurrency);
        if (sub && sub.textContent !== next) sub.textContent = next;
        break;
      }
      game.financeSignature = signature;
      const sub = $('finance-sub');
      if (sub) sub.textContent = UI.financeSubtitle(state, game.financeCurrency);
      setHTML($('finance-body'), UI.financeScreen(state, { currency: game.financeCurrency }));
      break;
    }
    case 'store':
      setHTML($('store-sub'), 'Preview · no payments');
      setHTML($('store-body'), UI.storeScreen(state, game.storeSection, game.storeCategory, game.storePending));
      break;
    case 'settings': {
      // Never rebuild the sheet while a code is being typed: replacing the
      // input would drop its focus and text on the next tick.
      const codeInput = $('code-input');
      if (!force && codeInput && (codeInput.value || document.activeElement === codeInput)) break;
      const howto = $('settings-body')?.querySelector('.howto-card');
      const howtoOpen = howto ? howto.open : null;
      setHTML($('settings-body'), UI.settingsScreen(state, Net.accountStatus(), game.codeStatus, Boolean(game.codeBusy), game.codeDraft ?? ''));
      if (howtoOpen !== null) {
        const nextHowto = $('settings-body')?.querySelector('.howto-card');
        if (nextHowto) nextHowto.open = howtoOpen;
      }
      break;
    }
    default:
      break;
  }
}

function showScreen(name) {
  game.screen = name;
  game.currencyDrawerOpen = false;
  document.querySelectorAll('.screen').forEach((section) => section.classList.toggle('is-active', section.dataset.screen === name));
  document.querySelectorAll('.nav-btn').forEach((button) => button.classList.toggle('is-active', button.dataset.screen === name));
  if (name === 'city') {
    game.cityMap?.resize();
    game.cityMap?.setSelection(game.selection);
  }
  if (name === 'interior' && game.businessId) {
    game.interior?.resize();
    game.interior?.setBusiness(game.state, game.businessId);
    game.interior?.pulse(-1);
  }
  if (name === 'world') game.cityMap?.setSelection(null);
  refresh(true);
  if (name === 'world' || name === 'bunker' || name === 'managers') {
    const body = name === 'world' ? $('world-body') : name === 'bunker' ? $('bunker-body') : $('managers-body');
    if (body) body.scrollTop = 0;
  }
}

/* --------------------------------------------------------------- routing */

function focusDistrict(districtId, openPanel = true) {
  const district = DISTRICT_BY_ID[districtId];
  if (!district) return;
  game.currencyDrawerOpen = false;
  if (game.state.districts[districtId]?.unlocked) game.state.currentDistrictId = districtId;
  game.selection = { type: 'district', id: districtId };
  game.panelOpen = openPanel;
  game.cityMap?.setSelection(game.selection);
  game.cityMap?.focusDistrict(districtId);
  refresh(true);
}

function enterBusiness(businessId) {
  const business = game.state.businesses[businessId];
  if (!business?.unlocked) {
    toast('Open this business first', 'bad');
    return;
  }
  const crisis = Biz.crisisStatusOf(business);
  if (crisis === 'destroyed' || crisis === 'foreclosed') {
    toast(crisis === 'destroyed' ? 'This building is ruined — rebuild it first' : 'The bank has seized this business — recover it first', 'bad');
    openDetail(businessId);
    return;
  }
  game.businessId = businessId;
  const rows = Biz.stationRows(game.state, businessId);
  game.interiorStation = rows.find((row) => row.built)?.index ?? 0;
  game.interior?.setBusiness(game.state, businessId);
  game.interior?.select(game.interiorStation);
  showScreen('interior');
}

function openDetail(businessId) {
  game.businessId = businessId;
  showScreen('business');
}

function openStore() {
  if (game.screen !== 'store') game.storeReturn = game.screen;
  if (!['gems', 'currencies', 'services', 'vip'].includes(game.storeSection)) game.storeSection = 'gems';
  if (!Store.storeCategory(game.storeCategory)) game.storeCategory = 'gems';
  showScreen('store');
  refreshStorePrices();
}

function requestId() {
  return window.crypto?.randomUUID?.() ?? `skip-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

function brieflyLock(key, ms = 450) {
  const now = Date.now();
  if (now - (game.actionLock[key] ?? 0) < ms) return false;
  game.actionLock[key] = now;
  return true;
}

/** A golden van tap: the renderer removes it, then the reward is credited. */
function claimGoldenVan() {
  if (!game.cityMap?.claimVan()) return;
  const result = Secrets.claimMysteryVan(game.state);
  safeSave();
  if (result.amount > 0) {
    sound('gold');
    toast(`Golden Mystery Van — +${money(result.currency, result.amount)}`, 'gold');
  } else {
    sound('click');
    toast('Golden Mystery Van found — no income to collect yet', 'warn');
  }
  refresh(true);
}

/** The third tap on an area's hidden prop completes it and pays Gems. */
function discoverForestSecret(areaIndex) {
  const result = Secrets.collectForestEgg(game.state, areaIndex);
  if (!result.ok) return;
  sound('gold');
  toast(`Hidden forest secret — +${result.gems} Gems`, 'gold');
  safeSave();
  refresh(true);
}

/** A landmark tap: the banner, then a small coin burst on its cooldown. */
function exploreLandmark(pick) {
  const cityNumber = Number(pick.cityNumber) || 1;
  const banner = Secrets.landmarkBanner(cityNumber);
  const result = Secrets.claimLandmarkTap(game.state, cityNumber);
  if (result.ok) {
    safeSave();
    sound('gold');
    toast(
      `${banner.name} · ${banner.perk}${result.coins > 0 ? ` — +${money(result.currency, result.coins)}` : ''}`,
      'gold',
    );
  } else if (result.reason === 'cooldown') {
    sound('click');
    toast(`${banner.name} · ${banner.cityName} — ${Math.ceil((result.remainingMs ?? 0) / 1000)}s until the next tip`, '');
  }
  // The same tap opens the mega-project: three stages, each a city-wide perk.
  openLandmarkPanel(cityNumber);
  refresh(true);
}

/** The landmark stage panel for a city. */
function openLandmarkPanel(cityNumber) {
  const cityId = game.state.world?.activeCityId;
  openModal(UI.modalLandmark(game.state, cityId, cityNumber));
}

/** Resolve a storm, bottleneck or power surge for Gems and overdrive. */
function resolveMapEventNow(eventId) {
  const result = MapMech.resolveMapEvent(game.state, game.state.world.activeCityId, eventId);
  if (!result.ok) {
    toast('That event has already passed', 'warn');
    refresh(true);
    return false;
  }
  sound('gold');
  toast(`${result.event.label} resolved — +${formatNumber(result.gems)} Gems · ×${result.overdrive.multiplier} overdrive for ${durationLabel(result.overdrive.expiresAt - Date.now())}`, 'gold');
  safeSave();
  refresh(true);
  return true;
}

function openMapEventPanel(eventId) {
  if (!eventId) return;
  game.pendingMapEventId = eventId;
  openModal(UI.modalMapEvent(game.state, eventId, Date.now()));
}

function openDiscoveryPanel(node) {
  if (!node) return;
  game.pendingMapNode = node;
  openModal(UI.modalDiscovery(game.state, node));
}

/** Collect a frontier treasure or expedition cache. */
function collectFrontier(node) {
  const result = MapMech.collectDiscovery(game.state, game.state.world.activeCityId, node);
  if (!result.ok) {
    toast(result.reason === 'already-collected' ? 'This cache is already claimed' : 'Nothing to collect here', 'warn');
    refresh(true);
    return;
  }
  sound('gold');
  toast(`${node.label} — +${formatNumber(result.gems)} Gems & ${money('cash', result.cash)}`, 'gold');
  safeSave();
  refresh(true);
}

/** Pick one scavenger trinket; the last one in the city completes the set. */
function collectScavengerPick(item) {
  const result = MapMech.collectScavenger(game.state, game.state.world.activeCityId, item);
  if (!result.ok) {
    toast(result.reason === 'already-collected' ? 'Already picked up' : 'Collect this after opening the district', 'warn');
    refresh(true);
    return;
  }
  sound('gold');
  if (result.completed) {
    toast(`Scavenger set complete — +${formatNumber(result.gems)} Gems & +${Math.round(result.bonusPct * 100)}% permanent prestige bonus`, 'gold');
  } else {
    toast(`${result.item.icon} Scavenger find — +${formatNumber(result.gems)} Gems (${result.found}/${result.required})`, 'gold');
  }
  safeSave();
  refresh(true);
}

/** A connector marker opens its own build panel. */
function openTransitPanel(linkId) {
  const link = game.cityMap?.transitLink(linkId);
  if (!link) return;
  openModal(UI.modalTransitLink(game.state, game.state.world.activeCityId, link));
}

function handlePick(pick) {
  if (!pick) return;
  if (pick.type === 'mystery-van') {
    claimGoldenVan();
    return;
  }
  if (pick.type === 'landmark') {
    exploreLandmark(pick);
    return;
  }
  if (pick.type === 'map-event') {
    openMapEventPanel(pick.eventId);
    return;
  }
  if (pick.type === 'discovery') {
    openDiscoveryPanel(pick.node);
    return;
  }
  if (pick.type === 'scavenger') {
    const item = pick.item;
    if (item?.icon === '🔑' || item?.icon === '🗝️') {
      openModal(UI.modalBlueprintPlot(game.state, item));
      return;
    }
    collectScavengerPick(item);
    return;
  }
  if (pick.type === 'district-hub') {
    const trait = MapMech.districtTerrainForCityId(game.state.world.activeCityId, pick.id);
    focusDistrict(pick.id);
    toast(`${trait.icon} ${trait.label} — ${trait.blurb}`);
    return;
  }
  if (pick.type === 'district' && (pick.locked || !game.state.districts[pick.id]?.unlocked)) {
    openModal(UI.modalUnlockDistrict(game.state, pick.id));
    return;
  }
  if (pick.type === 'transit') {
    openTransitPanel(pick.linkId);
    return;
  }
  if (pick.type === 'forest-secret') {
    discoverForestSecret(pick.areaIndex);
    return;
  }
  if (pick.type === 'business') {
    const business = game.state.businesses[pick.id];
    game.selection = { type: 'business', id: pick.id };
    game.panelOpen = true;
    game.cityMap?.setSelection(game.selection);
    if (business?.unlocked) {
      game.state.currentDistrictId = business.districtId;
      openDetail(pick.id);
      return;
    }
    refresh(true);
    return;
  }
  focusDistrict(pick.id);
}

function flashUnlock() {
  const screen = $('screen-city');
  if (!screen) return;
  screen.classList.add('flash');
  window.setTimeout(() => screen.classList.remove('flash'), 1400);
}

/* --------------------------------------------------------------- modals */

function openModal(html) {
  const modal = $('modal');
  if (!modal) return;
  modal.innerHTML = html;
  modal.hidden = false;
  requestAnimationFrame(() => modal.classList.add('is-open'));
}

/** Re-render the Incident desk in place after one of its actions. */
function reopenDesk() {
  const modal = $('modal');
  if (!modal || modal.hidden || !modal.querySelector('.incident-desk')) return;
  openModal(WorldUI.modalIncidentDesk(game.state, game.deskCityId ?? game.state.world.activeCityId));
}

/**
 * Keep an open Incident desk current without disturbing its controls: countdown
 * and status slots are patched in place, so every action button keeps its
 * element, focus and pressed state. A block is rebuilt only when its rows
 * changed (a new storm, a consumed shield, a district unlock), and never while
 * a pointer is down.
 */
function updateOpenDesk(now) {
  const modal = $('modal');
  const desk = modal && !modal.hidden ? modal.querySelector('.incident-desk') : null;
  if (!desk) return;
  const cityId = game.deskCityId ?? game.state.world.activeCityId;
  const fresh = document.createElement('template');
  fresh.innerHTML = WorldUI.modalIncidentDesk(game.state, cityId, now);
  const pressed = Boolean(desk.querySelector(':active'));
  const rowKeys = (root) => [...root.querySelectorAll('[data-desk-row]')]
    .map((row) => row.dataset.deskRow)
    .join('|');
  for (const name of ['summary', 'damage', 'sirens', 'reinforce', 'insurance']) {
    const next = fresh.content.querySelector(`[data-desk-block="${name}"]`);
    const live = desk.querySelector(`[data-desk-block="${name}"]`);
    if (!next || !live) continue;
    if (rowKeys(next) !== rowKeys(live)) {
      if (pressed || now - game.lastPointerAt < 500) continue;
      live.innerHTML = next.innerHTML;
      continue;
    }
    for (const slot of next.querySelectorAll('[data-desk-text]')) {
      const id = slot.dataset.deskId ? `[data-desk-id="${slot.dataset.deskId}"]` : '';
      const target = live.querySelector(`[data-desk-text="${slot.dataset.deskText}"]${id}`);
      if (!target) continue;
      if (target.textContent !== slot.textContent) target.textContent = slot.textContent;
      if (slot.tagName === 'BUTTON' && !pressed && target.disabled !== slot.disabled) {
        target.disabled = slot.disabled;
      }
    }
  }
}

function updateOpenMapCard(now) {
  const modal = $('modal');
  if (!modal || modal.hidden) return;
  for (const slot of modal.querySelectorAll('[data-map-countdown]')) {
    const until = Number(slot.dataset.until) || 0;
    const left = until - now;
    const next = left > 0 ? UI.fmtTime(left) : 'Expired';
    if (slot.textContent !== next) slot.textContent = next;
    const button = slot.closest('.map-sheet')?.querySelector('[data-action="resolveMappedEvent"]');
    if (button && button.disabled !== (left <= 0)) button.disabled = left <= 0;
  }
}

function closeModal() {
  game.storePending = null;
  const modal = $('modal');
  if (!modal) return;
  // Escaping or otherwise dismissing a success banner counts as dismissal; it
  // must not reappear on every reload.
  if (game.bunkerId && modal.querySelector('.bunker-success-modal')) {
    const bunker = game.state?.bunkers?.[game.bunkerId];
    if (bunker && !bunker.bannerSeen) {
      bunker.bannerSeen = true;
      safeSave();
    }
  }
  modal.classList.remove('is-open');
  window.setTimeout(() => {
    modal.hidden = true;
    modal.innerHTML = '';
    // Repaint now that the dialog no longer blocks refresh (this clears
    // transient states such as "awaiting confirmation").
    refresh(true);
  }, 180);
}

/** A short duration such as `45 min`, `1h 30m`, for reward toasts. */
function durationLabel(ms) {
  const totalMinutes = Math.max(1, Math.round(Number(ms) / 60_000));
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  return minutes ? `${hours}h ${minutes}m` : `${hours}h`;
}

/** "Daily Limit Reached (5/5)", read from the live daily cap. */
function dailyLimitLabel() {
  const limit = Reward.dailyAdLimit();
  return `Daily Limit Reached (${limit}/${limit})`;
}

/**
 * One rewarded-ad flow shared by every reward button: check the daily cap,
 * show the ad (VIP skips it), then count only a completed view. A cancelled
 * ad changes nothing and uses no view.
 */
async function claimRewardedAd(placement, cancelledMessage) {
  if (!Reward.canWatchRewardedAd(game.state)) {
    toast(dailyLimitLabel(), 'warn');
    return null;
  }
  let result;
  try {
    result = await showRewardedAd(placement);
  } catch (error) {
    console.warn('Rewarded ad failed:', error?.message ?? error);
    toast('The ad could not be shown', 'bad');
    return null;
  }
  if (!result?.rewarded) {
    toast(cancelledMessage, 'warn');
    return null;
  }
  const recorded = Reward.recordRewardedAd(game.state);
  if (!recorded.ok) {
    toast(dailyLimitLabel(), 'warn');
    return null;
  }
  return result;
}

function showOffline(report) {
  const container = $('offline');
  if (!container) return;
  // Keep the payout so the rewarded-ad button can grant the same amounts
  // once more; a fresh report always resets the doubled flag.
  game.offlineReport = report;
  game.offlineDoubled = Boolean(report.doubled);
  container.innerHTML = UI.modalOffline(report, {
    vip: Vip.isVipUnlocked(game.state),
    remaining: Reward.adsRemaining(game.state),
  });
  container.hidden = false;
  requestAnimationFrame(() => container.classList.add('is-open'));
}

/* --------------------------------------------------------------- actions */

/** Plain explanations for every native Google Sign-In failure. */
const GOOGLE_ERRORS = {
  'not-native': 'Google Sign-In only works in the Android or iOS app',
  'google-no-id-token': 'Google did not return an ID token',
  'google-failed': 'Google Sign-In failed — nothing was changed',
  'cancelled': '',
  'already-linked': 'That Google account is already linked to another player',
  'linking-disabled': 'Enable manual linking in the Supabase Auth settings first',
  'sign-in-disabled': 'The Google provider is disabled in Supabase Auth',
  'no-session': 'The cloud session could not be created',
};

const googleMessage = (result) => GOOGLE_ERRORS[result?.reason] ?? 'Cloud sign-in failed — nothing was changed';

const actions = {
  toggleObjective() {
    game.objectiveOpen = !game.objectiveOpen;
    refresh(true);
  },
  toggleCurrencyDrawer() {
    game.currencyDrawerOpen = !game.currencyDrawerOpen;
    refresh(true);
  },
  async linkGoogle() {
    if (game.accountBusy) return;
    game.accountBusy = true;
    refresh(true);
    let result;
    try {
      result = await Net.linkGoogleAccount();
    } catch {
      result = { ok: false, reason: 'google-failed' };
    } finally {
      game.accountBusy = false;
    }
    if (!result.ok) {
      const message = googleMessage(result);
      if (message) toast(message, 'bad');
      refresh(true);
      return;
    }
    await Net.refreshAccountStatus();
    // Same player, so the current progress is pushed to the linked account.
    const synced = await flushCloudSave();
    toast(
      synced
        ? `Google linked — progress backed up as ${result.status?.email ?? 'your Google account'}`
        : 'Google linked — this account now owns the cloud save',
      'good',
    );
    refresh(true);
  },
  async recoverGoogle() {
    if (game.accountBusy) return;
    game.accountBusy = true;
    refresh(true);
    let result;
    try {
      result = await Net.recoverGoogleAccount();
    } catch {
      result = { ok: false, reason: 'google-failed' };
    } finally {
      game.accountBusy = false;
    }
    if (!result.ok) {
      const message = googleMessage(result);
      if (message) toast(message, 'bad');
      refresh(true);
      return;
    }
    await Net.refreshAccountStatus();
    if (result.save) {
      // The account's save wins over a stale local one after a reinstall.
      adoptSave(result.save, `Progress recovered from ${result.status?.email ?? 'Google'}`, game.revision);
      game.lastTick = Date.now();
      await flushCloudSave();
    } else {
      toast(`Signed in as ${result.status?.email ?? 'Google'} — no cloud save is stored yet`, 'warn');
    }
    refresh(true);
  },
  nav(el) {
    if (el.dataset.screen === 'store') {
      openStore();
      return;
    }
    showScreen(el.dataset.screen);
  },
  storeBack() {
    const target = game.storeReturn && game.storeReturn !== 'store' ? game.storeReturn : 'city';
    showScreen(target);
  },
  storeSection(el) {
    game.storeSection = ['gems', 'currencies', 'services', 'vip'].includes(el.dataset.id) ? el.dataset.id : 'gems';
    if (game.storeSection === 'gems') game.storeCategory = 'gems';
    if (game.storeSection === 'currencies' && game.storeCategory === 'gems') game.storeCategory = 'cash';
    game.storePending = null;
    refresh(true);
  },
  storeCategory(el) {
    const category = Store.storeCategory(el.dataset.id);
    if (!category) return;
    game.storeSection = 'currencies';
    game.storeCategory = category.id;
    game.storePending = null;
    refresh(true);
  },
  openCurrencyExchange(el) {
    const target = el.dataset.currency;
    if (!Exchange.exchangeSource(target)) return;
    if (game.screen !== 'store') game.storeReturn = game.screen;
    game.storeSection = 'currencies';
    game.storeCategory = target;
    game.storePending = null;
    showScreen('store');
    refreshStorePrices();
  },
  exchangeCurrency(el) {
    const target = el.dataset.target;
    const key = `exchange:${target}`;
    if (!brieflyLock(key, 800)) return;
    const result = Exchange.executeExchange(game.state, target);
    if (!result.ok) {
      toast(REASONS[result.reason] ?? 'Exchange failed', 'bad');
      refresh(true);
      return;
    }
    safeSave();
    sound('gold');
    toast(`Exchanged ${money(result.quote.source, result.spent)} → ${money(target, result.received)}`, 'gold');
    refresh(true);
  },
  buyVip() {
    if (Vip.vipEntitlement(game.state).lifetime) {
      toast('Lifetime founder VIP is already active', 'good');
      return;
    }
    openModal(UI.modalVipUnlock('pass'));
  },
  buyVipLifetime() {
    if (Vip.vipEntitlement(game.state).lifetime) {
      toast('Lifetime founder VIP is already active', 'good');
      return;
    }
    openModal(UI.modalVipUnlock('lifetime'));
  },
  async confirmVipPurchase(el) {
    if (game.vipPurchasing) {
      toast('A purchase is already in progress', 'warn');
      return;
    }
    const kind = el?.dataset?.id === 'lifetime' ? 'lifetime' : 'pass';
    if (Vip.vipEntitlement(game.state).lifetime) {
      toast('Lifetime founder VIP is already active', 'good');
      closeModal();
      return;
    }
    const sku = vipSkuForKind(kind);
    game.vipPurchasing = true;
    let result;
    try {
      result = await billing.purchase(sku);
    } catch {
      result = { success: false, sku };
    } finally {
      game.vipPurchasing = false;
    }
    if (!result?.success) {
      toast(
        result?.cancelled ? 'Purchase cancelled — nothing was charged.' : 'Purchase failed — nothing was charged.',
        result?.cancelled ? '' : 'bad',
      );
      refresh(true);
      return;
    }
    // The provider reported a completed purchase: grant the tier it buys.
    const granted = kind === 'lifetime'
      ? Vip.grantVipLifetime(game.state, { source: 'billing' })
      : Vip.grantVipPass(game.state, { source: 'billing' });
    safeSave();
    flushCloudSave();
    closeModal();
    if (!granted?.ok) {
      toast(`Purchase completed, but VIP did not change (${granted?.reason ?? 'already active'}).`, 'warn');
      refresh(true);
      return;
    }
    toast(
      kind === 'lifetime'
        ? 'Lifetime Founder unlocked — every founder perk is permanent.'
        : `Velocity Pass active for ${granted.days} days.`,
      'gold',
    );
    refresh(true);
  },
  toggleVipTesting() {
    if (!brieflyLock('vip-testing')) return;
    const result = Vip.toggleVipTesting(game.state);
    if (!result.ok) {
      toast(REASONS[result.reason] ?? 'Could not change VIP testing', 'bad');
      return;
    }
    safeSave();
    toast(result.unlocked ? 'Founder test activated — every Lifetime perk is on' : 'Founder test deactivated', result.unlocked ? 'gold' : '');
    refresh(true);
  },
  addTestGems() {
    if (!brieflyLock('test-gems')) return;
    const result = Vip.grantTestGems(game.state, 1000);
    if (!result.ok) {
      toast(REASONS[result.reason] ?? 'Test Gems are only available in testing mode', 'bad');
      return;
    }
    safeSave();
    toast(`+${formatNumber(result.amount)} test Gems`, 'good');
    refresh(true);
  },
  openTimeSkip(el) {
    openModal(UI.modalTimeSkip(game.state, Number(el.dataset.ms), requestId()));
  },
  confirmTimeSkip(el) {
    const key = `skip:${el.dataset.request}`;
    if (!brieflyLock(key, 1500)) return;
    const result = applyTimeSkip(game.state, { durationMs: Number(el.dataset.ms), requestId: el.dataset.request });
    if (!result.ok) {
      toast(REASONS[result.reason] ?? 'Time skip failed', 'bad');
      if (result.reason === 'duplicate-skip' || result.reason === 'insufficient-gems' || result.reason === 'no-income') {
        openModal(UI.modalTimeSkip(game.state, Number(el.dataset.ms), requestId()));
        refresh(true);
      }
      return;
    }
    safeSave();
    openModal(UI.modalTimeSkipResult(result));
    toast(`Time skip complete — ${Object.entries(result.earned ?? {}).map(([currency, amount]) => money(currency, amount)).join(' · ') || 'carried forward'}`, 'good');
    refresh(true);
  },
  openBoostPanel(el) {
    openModal(UI.modalBoost(game.state, el.dataset.id));
  },
  activateBoost(el) {
    const key = `boost:${el.dataset.id}`;
    if (!brieflyLock(key)) return;
    const result = Vip.activateBoost(game.state, el.dataset.id, el.dataset.tier);
    if (!result.ok) {
      toast(REASONS[result.reason] ?? 'Boost failed', 'bad');
      return;
    }
    safeSave();
    openModal(UI.modalBoost(game.state, el.dataset.id));
    toast(`${result.tier.name} active for ${BUSINESS_BY_ID[el.dataset.id].name}`, 'good');
    refresh(true);
  },
  openVpPanel(el) {
    openModal(UI.modalVp(game.state, el.dataset.id));
  },
  upgradeVp(el) {
    const key = `vp:${el.dataset.id}`;
    if (!brieflyLock(key)) return;
    const result = Vip.upgradeVp(game.state, el.dataset.id);
    if (!result.ok) {
      toast(REASONS[result.reason] ?? 'VP upgrade failed', 'bad');
      return;
    }
    safeSave();
    openModal(UI.modalVp(game.state, el.dataset.id));
    const earned = result.milestones.map((milestone) => milestone.label).join(', ');
    toast(`VP ${result.level} reached${earned ? ` — ${earned}` : ''}`, 'good');
    refresh(true);
  },
  async buyStorePackage(el) {
    if (game.storePurchasing) {
      toast('A purchase is already in progress', 'warn');
      return;
    }
    const check = Store.validateStoreRequest(game.state, el.dataset.id);
    if (!check.ok) {
      toast(check.reason === 'package-unavailable' ? 'This pack is not available' : 'Unknown pack', 'bad');
      return;
    }
    const packageId = check.package.id;
    el.disabled = true;
    game.storePurchasing = true;
    // Mark this card "Purchasing…" and disable it for the whole await.
    game.storePending = packageId;
    refresh(true);
    let result;
    try {
      result = await billing.purchase(packageId);
    } catch {
      result = { success: false, sku: packageId };
    } finally {
      game.storePurchasing = false;
    }
    game.storePending = null;
    if (!result?.success) {
      toast(
        result?.cancelled ? 'Purchase cancelled — nothing was charged.' : 'Purchase failed — nothing was charged.',
        result?.cancelled ? '' : 'bad',
      );
    }
    if (game.screen === 'store') refresh(true);
  },
  async restorePurchases(el) {
    if (el) el.disabled = true;
    try {
      const result = await billing.restorePurchases();
      if (!result?.success) {
        toast('Restore failed — nothing was changed.', 'bad');
        return;
      }
      const count = Array.isArray(result.activeEntitlements) ? result.activeEntitlements.length : 0;
      // A restored VIP tier lives in the save, so persist the grant at once.
      if (Array.isArray(result.granted) && result.granted.length > 0) {
        safeSave();
        flushCloudSave();
      }
      toast(
        count ? `${count} purchase${count === 1 ? '' : 's'} restored.` : 'No purchases to restore on this device.',
        count ? 'good' : '',
      );
    } finally {
      if (el?.isConnected) el.disabled = false;
      refresh(true);
    }
  },
  cancelStorePurchase() {
    game.storePending = null;
    closeModal();
    toast('Purchase cancelled — nothing was charged.', '');
    refresh(true);
  },
  closeStoreNotice() {
    closeModal();
    showScreen('store');
  },
  zoom(el) {
    game.cityMap?.zoom(el.dataset.dir);
  },
  focusDistrict(el) {
    focusDistrict(el.dataset.id);
  },
  setBusinessFilter(el) {
    game.businessFilter = el.dataset.filter === 'attention' ? 'attention' : 'all';
    const body = $('businesses-body');
    if (body) body.scrollTop = 0;
    refresh(true);
  },
  toggleBusinessDistrict(el) {
    const id = el.dataset.id;
    if (!id) return;
    game.businessCollapsed[id] = !game.businessCollapsed[id];
    refresh(true);
  },
  jumpBusinessDistrict(el) {
    const id = el.dataset.id;
    if (!game.state?.districts?.[id]?.unlocked) return;
    const scroll = () => document.getElementById(`business-district-${id}`)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    if (game.businessFilter === 'attention' || game.businessCollapsed[id]) {
      game.businessFilter = 'all';
      game.businessCollapsed[id] = false;
      refresh(true);
      requestAnimationFrame(scroll);
      return;
    }
    scroll();
  },
  selectBusiness(el) {
    game.selection = { type: 'business', id: el.dataset.id };
    game.panelOpen = true;
    game.cityMap?.setSelection(game.selection);
    refresh(true);
  },
  closePanel() {
    game.panelOpen = false;
    game.selection = null;
    game.cityMap?.setSelection(null);
    refresh(true);
  },
  enterInterior(el) {
    enterBusiness(el.dataset.id);
  },
  openBusiness(el) {
    if (!el.dataset.id) return;
    openDetail(el.dataset.id);
  },
  openBusinessNow(el) {
    const id = el.dataset.id;
    const def = BUSINESS_BY_ID[id];
    const result = Biz.openBusiness(game.state, id);
    if (!result.ok) {
      sound('bad');
      toast(explain(result, DISTRICT_BY_ID[def.districtId].currency), 'bad');
      return;
    }
    sound('gold');
    toast(result.cost === 0 ? `${def.name} opened — your empire begins!` : `${def.name} opened for ${money(result.currency, result.cost)}`, 'good');
    safeSave();
    game.selection = { type: 'business', id };
    enterBusiness(id);
  },
  buyStation(el) {
    const index = Number(el.dataset.index);
    const result = Biz.buyStation(game.state, el.dataset.id, index);
    if (!result.ok) {
      toast(explain(result, Biz.currencyOfBusiness(el.dataset.id)), 'bad');
      return;
    }
    game.interiorStation = index;
    game.interior?.select(index);
    game.interior?.pulse(index);
    sound('good');
    toast(`Station built · ${money(result.currency, result.cost)}`, 'good');
    safeSave();
    refresh(true);
  },
  upgradeStation(el) {
    const businessId = el.dataset.id;
    const index = Number(el.dataset.index);
    const mode = el.dataset.count ?? '1';
    const limit = mode === 'max' ? 500 : Math.max(1, Math.min(100, Number(mode) || 1));
    let purchased = 0;
    let totalCost = 0;
    let level = 0;
    for (let step = 0; step < limit; step += 1) {
      const result = Biz.upgradeStationAt(game.state, businessId, index);
      if (!result.ok) {
        if (purchased === 0) {
          toast(explain(result, Biz.currencyOfBusiness(businessId)), 'bad');
          return;
        }
        break;
      }
      purchased += 1;
      totalCost += result.cost;
      level = result.level;
    }
    if (!purchased) return;
    game.interiorStation = index;
    game.interior?.select(index);
    game.interior?.pulse(index);
    sound('good');
    toast(`Station ${index + 1} upgraded ${purchased}× to level ${level} · ${money(Biz.currencyOfBusiness(businessId), totalCost)}`, 'good');
    safeSave();
    refresh(true);
  },
  levelBusiness(el) {
    if (!brieflyLock(`level:${el.dataset.id}`, 300)) return;
    const result = Biz.upgradeBusinessLevel(game.state, el.dataset.id);
    if (!result.ok) {
      toast(explain(result, Biz.currencyOfBusiness(el.dataset.id)), 'bad');
      return;
    }
    toast(`Business level ${result.level} · ${money(result.currency, result.cost)}`, 'good');
    safeSave();
    refresh(true);
  },
  addSlot(el) {
    const result = Biz.addWorkerSlot(game.state, el.dataset.id);
    if (!result.ok) {
      toast(explain(result, Biz.currencyOfBusiness(el.dataset.id)), 'bad');
      return;
    }
    toast(`Worker slot ${result.slots} unlocked`, 'good');
    safeSave();
    refresh(true);
  },
  maxAll() {
    if (!Vip.hasLifetimeVip(game.state)) {
      toast('MAX ALL is a Lifetime VIP perk', 'bad');
      return;
    }
    // Core buys the whole batch without rendering; one save, one repaint and
    // one confirmation chime for the lot.
    const result = Biz.maxAllUpgrades(game.state);
    if (!result.purchases) {
      toast('No affordable upgrades — earn a little more first', 'warn');
      return;
    }
    sound('gold');
    const spent = Object.entries(result.spent).map(([currency, amount]) => money(currency, amount)).join(' · ');
    toast(`+${result.purchases} Upgrades Purchased!${spent ? ` · ${spent}` : ''}`, 'gold');
    safeSave();
    refresh(true);
  },
  setEnvironment(el) {
    const result = Perks.setEnvironment(game.state, el.dataset.mode);
    if (!result.ok) {
      toast(explain(result, 'gems'), 'bad');
      return;
    }
    const label = Perks.ENVIRONMENT_BY_ID.get(result.environment)?.label ?? result.environment;
    sound('click');
    toast(`Environment locked: ${label}`, 'good');
    safeSave();
    refresh(true);
  },
  setCityTheme(el) {
    const result = Perks.setCityTheme(game.state, el.dataset.theme);
    if (!result.ok) {
      toast(explain(result, 'gems'), 'bad');
      return;
    }
    sound('gold');
    toast(result.theme === 'founder' ? "Founder's gold trim applied" : 'Standard city theme restored', 'good');
    safeSave();
    refresh(true);
  },
  editBuildingName(el) {
    openModal(UI.modalBuildingLabel(game.state, el.dataset.id));
  },
  saveBuildingName(el) {
    const result = Perks.setBuildingLabel(game.state, el.dataset.id, {
      name: $('building-name')?.value ?? '',
      plaque: $('building-plaque')?.value ?? '',
    });
    if (!result.ok) {
      toast(explain(result, 'gems'), 'bad');
      return;
    }
    closeModal();
    sound('gold');
    toast(result.customName ? `Building renamed to ${result.customName}` : 'Building name cleared', 'good');
    safeSave();
    refresh(true);
  },
  buyBuilding(el) {
    openModal(UI.modalBuyBuilding(game.state, el.dataset.id));
  },
  confirmBuyBuilding(el) {
    const id = el.dataset.id;
    const def = BUSINESS_BY_ID[id];
    const result = Biz.buyBuilding(game.state, id);
    if (!result.ok) {
      toast(explain(result, Biz.currencyOfBusiness(id)), 'bad');
      return;
    }
    closeModal();
    game.cityMap?.pulseBuilding(id);
    sound('gold');
    toast(`${def.name} is now yours — ${money(result.currency, result.price)} · rent removed`, 'gold');
    safeSave();
    refresh(true);
  },
  payOverdue(el) {
    const quote = Crisis.delinquencyQuote(game.state, el.dataset.id);
    if (quote?.active) {
      openModal(UI.modalDelinquency(game.state, el.dataset.id));
      return;
    }
    const result = Biz.payOverdue(game.state, el.dataset.id);
    if (!result.ok) {
      toast(explain(result, Biz.currencyOfBusiness(el.dataset.id)), 'bad');
      return;
    }
    toast(`Lease settled · ${money(result.currency, result.spent)}`, 'good');
    safeSave();
    refresh(true);
  },
  openDelinquency(el) {
    openModal(UI.modalDelinquency(game.state, el.dataset.id));
  },
  recoverLease(el) {
    if (!brieflyLock(`crisis-${el.dataset.id}`)) return;
    const result = Crisis.recoverDelinquent(game.state, el.dataset.id);
    if (!result.ok) {
      toast(result.reason === 'insufficient-funds' ? `Need ${money(result.currency ?? 'cash', result.need ?? result.cost ?? 0)} more` : 'This lease is no longer delinquent', 'bad');
      return;
    }
    safeSave();
    closeModal();
    toast(`Lease recovered · paid ${money(result.quote.currency, result.quote.balance)}`, 'good');
    sound('cash');
    refresh(true);
  },
  openForeclosure(el) {
    openModal(UI.modalForeclosure(game.state, el.dataset.id));
  },
  recoverForeclosure(el) {
    if (!brieflyLock(`crisis-${el.dataset.id}`)) return;
    const result = Crisis.recoverForeclosed(game.state, el.dataset.id);
    if (!result.ok) {
      toast(result.reason === 'insufficient-funds' ? `Need ${money(result.currency ?? 'cash', result.need ?? result.cost ?? 0)} more` : 'This business is not foreclosed', 'bad');
      return;
    }
    safeSave();
    closeModal();
    toast(`Business recovered · paid ${money(result.quote.currency, result.quote.balance)}`, 'good');
    sound('cash');
    refresh(true);
  },
  openStrike(el) {
    openModal(UI.modalStrike(game.state, el.dataset.id));
  },
  settleStrike(el) {
    if (!brieflyLock(`crisis-${el.dataset.id}`)) return;
    const result = Crisis.settleStrike(game.state, el.dataset.id);
    if (!result.ok) {
      toast(result.reason === 'insufficient-funds' ? `Need ${money(result.currency ?? 'cash', result.need ?? result.cost ?? 0)} more` : 'This strike is no longer active', 'bad');
      return;
    }
    safeSave();
    closeModal();
    toast(`Strike settled · paid ${money(result.quote.currency, result.quote.currentCost)}`, 'good');
    sound('cash');
    refresh(true);
  },
  openIncidentDesk(el) {
    const cityId = el?.dataset?.id ?? game.state.world.activeCityId;
    game.deskCityId = cityId;
    openModal(WorldUI.modalIncidentDesk(game.state, cityId));
  },
  buySirens() {
    if (!brieflyLock('sirens', 600)) return;
    const result = Support.buySirens(game.state);
    if (!result.ok) {
      toast(REASONS[result.reason] ?? 'Sirens purchase failed', 'bad');
      return;
    }
    safeSave();
    toast(`Sirens active for ${result.quote.durationDays} in-game days`, 'good');
    refresh(true);
    reopenDesk();
  },
  buyReinforcement(el) {
    if (!brieflyLock(`reinforce:${el.dataset.id}`, 600)) return;
    const result = Support.buyReinforcement(game.state, el.dataset.id);
    if (!result.ok) {
      toast(REASONS[result.reason] ?? 'Reinforcement failed', 'bad');
      return;
    }
    safeSave();
    toast(`${result.quote.district.name} reinforced`, 'good');
    refresh(true);
    reopenDesk();
  },
  buyInsurance(el) {
    const districtId = el.dataset.district;
    if (!brieflyLock(`insurance:${el.dataset.id}:${districtId}:${el.dataset.tier}`, 600)) return;
    const result = Support.buyInsurance(game.state, el.dataset.id, districtId, el.dataset.tier);
    if (!result.ok) {
      toast(REASONS[result.reason] ?? 'Insurance purchase failed', 'bad');
      return;
    }
    safeSave();
    toast(`${result.quote.tier.name} active for ${result.quote.district.name}`, 'good');
    refresh(true);
    reopenDesk();
  },
  repairCityDamage(el) {
    const key = `repair:${el.dataset.city}:${el.dataset.id}`;
    if (!brieflyLock(key)) return;
    const result = World.repairCityDamage(game.state, el.dataset.city, el.dataset.id);
    if (!result.ok) {
      toast(result.reason === 'insufficient-funds'
        ? `Need ${money(result.currency ?? 'cash', result.need ?? result.cost ?? 0)} more`
        : 'That damage is already repaired', 'bad');
      return;
    }
    safeSave();
    toast(`Repairs complete · paid ${money(result.quote.currency, result.cost)}`, 'good');
    sound('upgrade');
    refresh(true);
    reopenDesk();
  },
  openDamage(el) {
    openModal(UI.modalDamage(game.state, el.dataset.id));
  },
  repairDamage(el) {
    if (!brieflyLock(`crisis-${el.dataset.id}`)) return;
    const result = Crisis.repairDamage(game.state, el.dataset.id);
    if (!result.ok) {
      toast(result.reason === 'insufficient-funds' ? `Need ${money(result.currency ?? 'cash', result.need ?? result.cost ?? 0)} more` : 'This damage is already repaired', 'bad');
      return;
    }
    safeSave();
    closeModal();
    toast(`Repairs complete · paid ${money(result.quote.currency, result.cost)}`, 'good');
    sound('upgrade');
    refresh(true);
  },
  openRebuild(el) {
    openModal(UI.modalRebuild(game.state, el.dataset.id));
  },
  rebuildBusiness(el) {
    if (!brieflyLock(`crisis-${el.dataset.id}`)) return;
    const result = Crisis.rebuildBusiness(game.state, el.dataset.id);
    if (!result.ok) {
      toast(result.reason === 'insufficient-funds' ? `Need ${money(result.currency ?? 'cash', result.need ?? result.cost ?? 0)} more` : 'This business does not need rebuilding', 'bad');
      return;
    }
    safeSave();
    closeModal();
    toast(`Business rebuilt · paid ${money(result.quote.currency, result.quote.cost)}`, 'good');
    sound('upgrade');
    refresh(true);
  },
  openEventLog(el) {
    openModal(UI.modalEventLog(game.state, el?.dataset?.id ?? null));
  },
  assignMenu(el) {
    openModal(UI.modalAssign(game.state, el.dataset.id, Number(el.dataset.slot)));
  },
  financeCurrency(el) {
    const currency = el.dataset.currency;
    if (!currency || !unlockedCurrencies(game.state).includes(currency)) return;
    if (game.financeCurrency === currency) return;
    game.financeCurrency = currency;
    refresh(true);
  },
  workerAssignMenu(el) {
    openModal(UI.modalWorkerAssign(game.state, el.dataset.worker));
  },
  setWorkerFilter(el) {
    const filter = ['all', 'unassigned', 'assigned'].includes(el.dataset.filter) ? el.dataset.filter : 'all';
    if (game.workerFilter === filter) return;
    game.workerFilter = filter;
    refresh(true);
  },
  setWorkerSort(el) {
    const sort = ['rarity', 'level', 'output'].includes(el.dataset.sort) ? el.dataset.sort : 'rarity';
    if (game.workerSort === sort) return;
    game.workerSort = sort;
    refresh(true);
  },
  autoAssignBest() {
    const result = Workers.autoAssignBest(game.state);
    if (!result.assigned.length) {
      toast(result.reason === 'no-slots' ? 'No open worker slots — open a business or add a slot first' : 'No unassigned workers to place', 'bad');
      return;
    }
    safeSave();
    sound('upgrade');
    toast(`Auto-assigned ${result.assigned.length} worker${result.assigned.length === 1 ? '' : 's'} to the best open slots`, 'good');
    refresh(true);
  },
  assignWorker(el) {
    const result = Workers.assignWorker(game.state, el.dataset.worker, el.dataset.id, Number(el.dataset.slot));
    if (!result.ok) {
      toast(explain(result), 'bad');
      return;
    }
    const worker = game.state.workers[el.dataset.worker];
    toast(`${worker.name} assigned`, 'good');
    closeModal();
    safeSave();
    refresh(true);
  },
  unassignWorker(el) {
    const result = Workers.unassignWorker(game.state, el.dataset.worker);
    if (!result.ok) {
      toast(explain(result), 'bad');
      return;
    }
    toast('Worker unassigned');
    safeSave();
    refresh(true);
  },
  levelWorker(el) {
    const result = Workers.levelWorker(game.state, el.dataset.worker);
    if (!result.ok) {
      toast(explain(result), 'bad');
      return;
    }
    toast(`Worker reached level ${result.level} · ${result.cost} fragments`, 'good');
    safeSave();
    refresh(true);
  },
  drawConfirm(el) {
    openModal(UI.modalDrawConfirm(game.state, el.dataset.mode ?? 'premium'));
  },
  confirmDraw(el) {
    if (!brieflyLock('draw-confirm', 700)) return;
    const result = Workers.drawWorkers(game.state, el.dataset.mode ?? 'premium');
    if (!result.ok) {
      toast(explain(result), 'bad');
      return;
    }
    safeSave();
    sound('draw');
    openModal(UI.modalDraw(result));
    refresh(true);
  },
  draw(el) {
    if (!brieflyLock('draw', 450)) return;
    const result = Workers.drawWorkers(game.state, el.dataset.mode);
    if (!result.ok) {
      toast(explain(result), 'bad');
      return;
    }
    safeSave();
    sound('draw');
    openModal(UI.modalDraw(result));
    refresh(true);
  },
  currencyInfo(el) {
    game.currencyDrawerOpen = false;
    refresh(true);
    openModal(UI.modalCurrency(game.state, el.dataset.currency));
  },
  travelCity(el) {
    const result = World.switchCity(game.state, el.dataset.id);
    if (!result.ok) {
      toast(REASONS[result.reason] ?? `Requires Prestige ${result.requirement ?? '?'}`, 'bad');
      return;
    }
    World.ensureWorld(game.state);
    game.selection = null;
    game.businessId = null;
    game.bunkerId = null;
    game.financeCurrency = null;
    game.financeSignature = null;
    game.panelOpen = false;
    game.cityMap?.setState(game.state);
    game.cityMap?.overview();
    safeSave();
    showScreen('city');
    toast(`Arrived in ${result.city.name}`, 'good');
  },
  worldLockedCity(el) {
    const city = World.CITY_BY_ID[el.dataset.id];
    if (city) toast(`${city.name} unlocks at Prestige ${city.prestigeRequirement}`, 'bad');
  },
  setWorldFilter(el) {
    if (!['all', 'away', 'attention', 'managed'].includes(el.dataset.id)) return;
    game.worldFilter = el.dataset.id;
    refresh(true);
  },
  dismissIdleHint() {
    game.state.settings.idleHintSeen = true;
    safeSave();
    refresh(true);
  },
  openIdleReport() {
    openModal(WorldUI.modalIdleReport(game.state));
  },
  manageCity(el) {
    const city = World.CITY_BY_ID[el.dataset.id];
    if (!city) return;
    game.manageCityId = city.id;
    openModal(WorldUI.modalCityManage(game.state, city.id));
  },
  hireManager(el) {
    if (!brieflyLock(`manager:${el.dataset.id}`, 400)) return;
    const result = Managers.hireManager(game.state, el.dataset.id);
    if (!result.ok) {
      toast(REASONS[result.reason] ?? 'Could not hire a manager', 'bad');
      return;
    }
    safeSave();
    toast(`${result.tier === 1 ? 'Manager hired' : 'Manager upgraded'} · ${formatNumber(result.cost)} ${result.currency}`, 'good');
    openModal(WorldUI.modalCityManage(game.state, el.dataset.id));
    refresh(true);
  },
  openTradeRoutes(el) {
    game.tradeFocus = el?.dataset?.route ?? null;
    openModal(WorldUI.modalTradeRoutes(game.state, game.tradeFocus));
  },
  createTradeRoute(el) {
    if (!brieflyLock(`trade:${el.dataset.id}`, 500)) return;
    const result = Trade.createTradeRoute(game.state, el.dataset.id);
    if (!result.ok) {
      toast(REASONS[result.reason] ?? 'Could not create that trade route', 'bad');
      return;
    }
    safeSave();
    const supply = result.route?.supply;
    toast(`Trade route connected · ${formatNumber(result.cost)} ${result.currency}${supply ? ` · ${supply.cargo} auto-paired` : ''}`, 'good');
    game.tradeFocus = result.route.id;
    openModal(WorldUI.modalTradeRoutes(game.state, result.route.id));
    refresh(true);
  },
  fulfillSupplyContract(el) {
    if (!brieflyLock(`supply:${el.dataset.id}`, 700)) return;
    const result = Trade.fulfillSupplyContract(game.state, el.dataset.id);
    if (!result.ok) {
      toast(REASONS[result.reason] ?? 'Could not fulfill that supply contract', 'bad');
      return;
    }
    safeSave();
    toast(`Supply Tier ${result.tier} · +${Math.round(result.bonusPct)}% · +${formatNumber(result.gems)} Gems`, 'good');
    game.tradeFocus = result.route.id;
    openModal(WorldUI.modalTradeRoutes(game.state, result.route.id));
    refresh(true);
  },
  openPrestige() {
    openModal(WorldUI.modalPrestige(game.state));
  },
  async confirmPrestige() {
    if (!brieflyLock('prestige', 4000)) return;
    // The reset runs locally first: only the real gameplay requirement can
    // refuse it, never a missing connection or a failed cloud request.
    const info = World.prestigeInfo(game.state);
    if (!info.eligible) {
      toast(`Need ${formatNumber(info.remaining)} more earnings`, 'bad');
      return;
    }
    // Server authorization still validates the cloud copy when it can: a
    // missing connection or a failed request defers the sync, not the reset.
    let syncDeferred = !game.serverOnline;
    if (!syncDeferred) {
      let auth;
      try {
        auth = await Net.authorizePrestige(game.state, game.revision);
      } catch {
        auth = { online: false };
      }
      if (auth?.conflict && !game.state.pendingCloudSync) {
        restoreFromServer(auth);
        return;
      }
      if (!auth?.online) game.serverOnline = false;
      if (!auth?.online || !auth?.ok) {
        syncDeferred = true;
      } else if (auth.save) {
        adoptSave(auth.save, null, auth.revision);
      }
    }
    const result = World.prestigeReset(game.state);
    if (!result.ok) {
      toast(result.reason === 'requirements-not-met' ? `Need ${formatNumber(result.info?.remaining ?? 0)} more earnings` : 'Prestige is not available', 'bad');
      return;
    }
    game.businessId = null;
    game.bunkerId = null;
    game.selection = null;
    game.lastTick = Date.now();
    game.cityMap?.setState(game.state);
    game.cityMap?.overview();
    safeSave();
    if (game.pushTimer) {
      window.clearTimeout(game.pushTimer);
      game.pushTimer = null;
    }
    if (syncDeferred) {
      // The reset is already saved on this device: the queued Supabase upsert
      // is flushed now and stays queued until it succeeds.
      game.serverOnline = false;
      persistPrestigeSave();
    } else {
      // Non-blocking: a failed background push falls back to the cloud upsert.
      pushServerSave()
        .then((committed) => {
          if (committed) return;
          game.serverOnline = false;
          persistPrestigeSave();
        })
        .catch(() => {
          game.serverOnline = false;
          persistPrestigeSave();
        });
    }
    openModal(WorldUI.modalPrestigeResult(result));
    toast(`Prestige ${result.level} — permanent ×${result.multiplier.toFixed(2)} income`, 'gold');
    if (syncDeferred) toast('Prestiged! Cloud sync queued.', 'warn');
  },
  enterBunker(el) {
    const id = el.dataset.id === 'alpha' || el.dataset.id === 'omega' ? el.dataset.id : null;
    if (!id) return;
    const info = Bunkers.bunkerInfo(game.state, id);
    if (!info?.unlocked) {
      toast(`This bunker unlocks at Prestige ${info?.def.prestigeRequirement ?? '?'}`, 'bad');
      return;
    }
    if (info.status === 'completed' || info.status === 'active') {
      game.bunkerId = id;
      if (info.status === 'active') Bunkers.processBunkers(game.state);
      showScreen('bunker');
      return;
    }
    const result = Bunkers.startBunker(game.state, id);
    if (!result.ok) {
      toast(result.reason === 'cooldown' ? `Bunker cooldown — ${Math.ceil((result.until - Date.now()) / 3600000)}h remaining` : 'Bunker is not available', 'bad');
      return;
    }
    game.bunkerId = id;
    safeSave();
    showScreen('bunker');
    toast(result.completed ? 'Bunker already stabilized' : `${info.def.name} challenge started`, 'gold');
  },
  buyBunkerBuilding(el) {
    const id = el.dataset.id;
    const buildingId = el.dataset.building;
    if (!id || !buildingId || !brieflyLock(`bunker:${id}:${buildingId}`, 220)) return;
    const result = Bunkers.buyBunkerBuilding(game.state, id, buildingId);
    if (!result.ok) {
      toast(result.reason === 'insufficient-funds' ? `Need ${result.currency === 'stabilization' ? '⊛' : '⊘'}${formatNumber(result.cost - (result.balance ?? 0))} more` : 'Cannot buy that building', 'bad');
      return;
    }
    safeSave();
    if (result.event) {
      handleBunkerEvents([result.event]);
    } else {
      toast(result.level > 1 ? `Building upgraded to level ${result.level}` : 'Building purchased', 'good');
    }
    refresh(true);
  },
  buyBunkerUpgrade(el) {
    const id = el.dataset.id;
    const upgradeId = el.dataset.upgrade;
    if (!id || !upgradeId || !brieflyLock(`bunkershop:${id}:${upgradeId}`, 220)) return;
    const result = Bunkers.buyBunkerUpgrade(game.state, id, upgradeId);
    if (!result.ok) {
      toast(result.reason === 'insufficient-funds' ? 'Not enough bunker credits' : 'Cannot upgrade that shop item', 'bad');
      return;
    }
    safeSave();
    toast(`Permanent bunker boost upgraded to level ${result.level}`, 'good');
    refresh(true);
  },
  claimBunkerGems(el) {
    const id = el.dataset.id;
    const result = Bunkers.claimBunkerGems(game.state, id);
    if (!result.ok) {
      toast(result.reason === 'cooldown' ? `Next claim in ${Math.ceil(result.remainingMs / 3600000)}h` : 'This reward is not available', 'bad');
      return;
    }
    safeSave();
    toast(`+${formatNumber(result.gems)} Gems claimed`, 'gold');
    sound('gold');
    refresh(true);
  },
  closeBunkerBanner() {
    if (game.bunkerId && game.state.bunkers[game.bunkerId]) game.state.bunkers[game.bunkerId].bannerSeen = true;
    safeSave();
    closeModal();
    const body = $('bunker-body');
    if (body) body.scrollTop = 0;
  },
  unlockDistrict(el) {
    openModal(UI.modalUnlockDistrict(game.state, el.dataset.id));
  },
  focusMapEvent(el) {
    if (!game.cityMap?.focusEvent(el.dataset.id)) return;
    openMapEventPanel(el.dataset.id);
    refresh(true);
  },
  resolveMappedEvent(el) {
    const id = el.dataset.id || game.pendingMapEventId;
    if (!id) return;
    if (resolveMapEventNow(id)) closeModal();
  },
  deployDiscovery() {
    const node = game.pendingMapNode;
    if (!node) return;
    closeModal();
    collectFrontier(node);
  },
  claimBlueprintKey(el) {
    const id = el.dataset.id;
    const districtId = el.dataset.district;
    if (!id || !districtId) return;
    closeModal();
    collectScavengerPick({ id, districtId, icon: '🔑' });
  },
  openStampBook() {
    openModal(UI.modalStampBook(game.state));
  },
  confirmUnlockDistrict(el) {
    const id = el.dataset.id;
    const result = unlockDistrictNow(game.state, id);
    if (!result.ok) {
      toast(explain(result, DISTRICT_BY_ID[id].unlockCurrency), 'bad');
      return;
    }
    closeModal();
    const district = DISTRICT_BY_ID[id];
    sound('gold');
    toast(`${district.name} unlocked — ${money(district.seed.currency, district.seed.amount)} seed capital granted`, 'gold');
    flashUnlock();
    safeSave();
    focusDistrict(id);
  },
  buildTransit(el) {
    const link = game.cityMap?.transitLink(el.dataset.id);
    if (!link) return;
    const result = MapMech.buildTransitLink(game.state, game.state.world.activeCityId, link);
    if (!result.ok) {
      toast(REASONS[result.reason] ?? 'The connector could not be built', 'bad');
      return;
    }
    sound('gold');
    toast(`${link.label} built — linked districts now earn +${Math.round(result.bonusPct * 100)}%`, 'gold');
    safeSave();
    // Repaint the map so the new bridge/ferry/monorail starts animating now.
    game.cityMap?.setState(game.state);
    openModal(UI.modalTransitLink(game.state, game.state.world.activeCityId, link));
    refresh(true);
  },
  upgradeLandmark() {
    const cityId = game.state.world.activeCityId;
    const cityNumber = World.CITY_BY_ID[cityId]?.number ?? 1;
    const result = MapMech.upgradeLandmark(game.state, cityId);
    if (!result.ok) {
      toast(REASONS[result.reason] ?? 'The landmark could not be upgraded', 'bad');
      return;
    }
    sound('gold');
    toast(`${result.stageInfo.icon} ${result.stageInfo.name} — ${result.stageInfo.perk.label}`, 'gold');
    safeSave();
    game.cityMap?.setState(game.state);
    openModal(UI.modalLandmark(game.state, cityId, cityNumber));
    refresh(true);
  },
  toggleSound() {
    game.state.settings.sound = !game.state.settings.sound;
    safeSave();
    if (game.state.settings.sound) sound('good');
    refresh(true);
  },
  requestNotifications() {
    if (typeof Notification === 'undefined') {
      toast('This browser does not support OS alerts', 'bad');
      refresh(true);
      return;
    }
    const done = (permission) => {
      toast(
        permission === 'granted' ? 'OS alerts enabled' : permission === 'denied' ? 'Alerts blocked in browser settings' : 'Alert permission not granted',
        permission === 'granted' ? 'good' : 'bad',
      );
      refresh(true);
    };
    toast('Allow notifications in the browser prompt');
    try {
      const asked = Notification.requestPermission();
      if (asked?.then) asked.then(done).catch(() => refresh(true));
      else done(asked ?? Notification.permission);
    } catch {
      done(Notification.permission);
    }
  },
  betaTopUp() {
    if (!betaTopUpAvailable()) {
      toast('Beta top-up is disabled', 'bad');
      refresh(true);
      return;
    }
    const result = applyBetaCurrencyGrant(game.state);
    if (!result.ok) {
      toast(
        result.reason === 'at-cap' ? 'Every beta currency is already at the cap' : 'Beta top-up is disabled',
        'bad',
      );
      refresh(true);
      return;
    }
    toast(betaTopUpMessage(result), 'gold');
    safeSave();
    flushCloudSave().catch(() => {});
    refresh(true);
  },
  async redeemCode() {
    if (game.codeBusy) return;
    const input = $('code-input');
    const code = Net.normalizePromoCode(input?.value);
    if (!code) {
      game.codeDraft = '';
      game.codeStatus = { kind: 'info', text: 'Enter a code first' };
      refresh(true);
      return;
    }
    game.codeDraft = code;
    const redeemed = (Array.isArray(game.state?.redeemedCodes) ? game.state.redeemedCodes : [])
      .map(Net.normalizePromoCode);
    if (redeemed.includes(code)) {
      game.codeStatus = { kind: 'info', text: 'Code already redeemed' };
      refresh(true);
      return;
    }

    game.codeBusy = true;
    game.codeStatus = { kind: 'info', text: 'Checking code…' };
    refresh(true);

    let result = null;
    try {
      result = await Net.redeemPromoCode(code, game.state);
    } catch {
      result = { online: false, ok: false };
    }

    if (result?.ok) {
      const applied = applyPromoRewards(game.state, result.rewards);
      if (input) input.value = '';
      const description = String(result.description ?? '').trim();
      const text = `${description ? `${description} ` : ''}${applied.summary || 'Code accepted'}`.trim();
      game.codeBusy = false;
      finishPromoRedemption(code, text);
      return;
    }

    if (result?.online) {
      const error = String(result.error ?? 'Code not redeemed');
      game.codeBusy = false;
      game.codeStatus = {
        kind: /already redeemed/i.test(error) ? 'info' : 'bad',
        text: error,
      };
      refresh(true);
      input?.focus();
      return;
    }

    // Supabase did not answer (offline or a network error): the existing
    // server and on-device tables remain the fallback authority.
    const local = await redeemWithExistingTables(code);
    game.codeBusy = false;
    if (local.ok) {
      if (input) input.value = '';
      finishPromoRedemption(code, local.text || 'Code accepted');
      return;
    }
    game.codeStatus = {
      kind: 'bad',
      text: local.text || 'Connect to internet to redeem promo codes',
    };
    refresh(true);
    input?.focus();
  },
  toggleNotifications() {
    game.state.settings.notifications = !game.state.settings.notifications;
    if (game.state.settings.notifications && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      try {
        const asked = Notification.requestPermission();
        if (asked?.catch) asked.catch(() => {});
      } catch {
        /* notifications are optional */
      }
    }
    safeSave();
    refresh(true);
  },
  setSpeed(el) {
    const speed = Number(el.dataset.speed) || 1;
    game.state.settings.speed = speed;
    game.speed = speed;
    safeSave();
    refresh(true);
  },
  async saveNow() {
    safeSave();
    // The button saves locally and then writes to Supabase itself, awaited, so
    // a tap is a real cloud request and the result is reported honestly.
    const synced = await flushCloudSave();
    if (synced) toast('Game saved · cloud backup synced', 'good');
    else if (game.serverOnline) toast('Game saved', 'good');
    else if (game.state) toast('Saved on this device — the cloud write failed', 'warn');
    refresh(true);
  },
  async syncCloudSave() {
    if (game.accountBusy) return;
    game.accountBusy = true;
    refresh(true);
    safeSave();
    const synced = await flushCloudSave();
    game.accountBusy = false;
    if (synced) toast('Cloud save synced', 'good');
    else if (game.serverOnline) toast('Cloud save update queued', 'warn');
    else toast('Cloud save failed — progress is saved on this device', 'bad');
    refresh(true);
  },
  async signOut() {
    if (game.accountBusy) return;
    game.accountBusy = true;
    refresh(true);
    safeSave();
    if (!game.serverOnline) await flushCloudSave();
    Net.signOutAccount();
    game.accountBusy = false;
    toast('Signed out — progress stays on this device', 'good');
    refresh(true);
  },
  copyPlayerId(el) {
    const id = String(el?.dataset?.id ?? '');
    if (!id) return;
    copyText(id)
      .then(() => toast('Player ID copied', 'good'))
      .catch(() => toast('Player ID copy failed', 'bad'));
  },
  exportSave() {
    openModal(UI.modalExport(exportSave(game.state)));
  },
  copySave() {
    const text = exportSave(game.state);
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).then(() => toast('Save copied to clipboard', 'good')).catch(() => toast('Copy failed — select the text instead', 'bad'));
    }
  },
  importSave() {
    openModal(UI.modalImport());
  },
  confirmImport() {
    const field = $('import-text');
    if (!field) return;
    const result = importSave(field.value);
    if (!result.ok) {
      toast(result.reason ?? 'Invalid save', 'bad');
      return;
    }
    game.state = result.state;
    World.ensureWorld(game.state);
    game.speed = game.state.settings.speed ?? 1;
    game.selection = null;
    game.businessId = null;
    game.storePending = null;
    game.financeCurrency = null;
    game.financeSignature = null;
    game.cityMap?.setState(game.state);
    closeModal();
    showScreen('city');
    toast('Save imported', 'good');
  },
  resetSave() {
    openModal(UI.modalReset());
  },
  confirmReset() {
    eraseSave();
    game.storeSection = 'gems';
    game.storeCategory = 'gems';
    game.storeReturn = 'city';
    game.storePending = null;
    game.actionLock = {};
    game.financeCurrency = null;
    game.financeSignature = null;
    game.state = createInitialState();
    addMoney(game.state, 'cash', 1500);
    addMoney(game.state, 'gems', GAME.starterGems);
    game.speed = 1;
    game.selection = null;
    game.businessId = null;
    game.lastTick = Date.now();
    safeSave();
    closeModal();
    game.cityMap?.setState(game.state);
    showScreen('city');
    focusDistrict('area1');
    toast('New empire started', 'good');
  },
  closeModal() {
    closeModal();
  },
  collectOffline() {
    const container = $('offline');
    if (container) {
      container.classList.remove('is-open');
      window.setTimeout(() => {
        container.hidden = true;
        container.innerHTML = '';
      }, 180);
    }
    game.offlineReport = null;
    game.offlineDoubled = false;
    safeSave();
    refresh(true);
  },
  async doubleOffline() {
    const report = game.offlineReport;
    const amounts = Object.entries(report?.amounts ?? {});
    if (!report || !amounts.length) return;
    if (game.offlineDoubled) {
      toast('This payout was already doubled', 'gold');
      return;
    }
    const result = await claimRewardedAd(
      AD_PLACEMENTS.OFFLINE_DOUBLE,
      'Ad cancelled — offline earnings were not doubled',
    );
    if (!result) return;
    game.offlineDoubled = true;
    // The payout was already credited once; this grants the same amounts a
    // second time, never a different or a computed number.
    for (const [currency, amount] of amounts) {
      if (Number(amount) > 0) addMoney(game.state, currency, amount);
    }
    safeSave();
    showOffline({ ...report, doubled: true });
    refresh(true);
    toast(
      result.skippedViaVip ? 'Instant claim (VIP) — offline earnings doubled' : 'Offline earnings doubled',
      'good',
    );
  },
  async rewardBoost() {
    const result = await claimRewardedAd(
      AD_PLACEMENTS.TEMP_INCOME_BOOST,
      'Ad cancelled — no income boost applied',
    );
    if (!result) return;
    const granted = Reward.grantIncomeBoost(game.state);
    if (!granted.ok) {
      toast('The income boost could not be applied', 'bad');
      return;
    }
    safeSave();
    refresh(true);
    toast(
      granted.extended
        ? `2× income boost extended — ${durationLabel(granted.remainingMs)} left`
        : `2× income boost active — ${durationLabel(granted.remainingMs)}`,
      'good',
    );
  },
  async rewardCashCrate() {
    const result = await claimRewardedAd(
      AD_PLACEMENTS.FREE_CASH_CRATE,
      'Ad cancelled — no Cash crate granted',
    );
    if (!result) return;
    const amount = Biz.cashCrateValue(game.state);
    addMoney(game.state, 'cash', amount);
    safeSave();
    refresh(true);
    toast(`Cash crate: +${money('cash', amount)}`, 'good');
  },
  async rewardGems() {
    const result = await claimRewardedAd(AD_PLACEMENTS.FREE_GEMS, 'Ad cancelled — no Gems granted');
    if (!result) return;
    const amount = Math.max(1, Math.floor(Number(GAME.rewardedAdGemPayout) || 0));
    addMoney(game.state, 'gems', amount);
    safeSave();
    refresh(true);
    toast(`Free Gems: +${amount}`, 'good');
  },
};

/* ----------------------------------------------------------- game clock */

function gameTick() {
  if (!game.state) return;
  const now = Date.now();
  const raw = Math.min(10_000, Math.max(0, now - game.lastTick));
  game.lastTick = now;
  if (raw <= 0) return;
  const result = tick(game.state, raw * game.speed, now);

  announceCrisisEvents(result.events);
  handleBunkerEvents((result.events ?? []).filter((event) => event?.type?.startsWith('bunker-')));

  for (const event of result.leases) {
    if (event.ok) continue;
    const last = game.leaseWarnedAt[event.businessId] ?? 0;
    if (now - last < 45_000) continue;
    game.leaseWarnedAt[event.businessId] = now;
    const def = BUSINESS_BY_ID[event.businessId];
    toast(`Lease due on ${def.name} — not enough ${CURRENCIES[event.currency].name}`, 'bad');
  }

  renderHud();
  updateAppBadge();
}

async function autosave() {
  if (!game.state) return;
  safeSave();
  // Awaited: the periodic auto-save is a real Supabase write, not just the 3s
  // debounce that a frozen Android page can drop before it ever fires.
  await flushCloudSave();
}

function loop(frameTime) {
  const dt = Math.min(120, Math.max(0, frameTime - game.lastFrame));
  game.lastFrame = frameTime;
  if (game.screen === 'city') game.cityMap?.render(frameTime, dt);
  else if (game.screen === 'interior') game.interior?.render(frameTime, dt);
  requestAnimationFrame(loop);
}

/* ---------------------------------------------------------------- startup */

function bindEvents() {
  window.addEventListener('pointerdown', () => { game.lastPointerAt = Date.now(); }, { passive: true });
  // The wallet drawer is an overlay, so any tap outside its header or panel
  // closes it before the tap reaches the map or a navigation button.
  document.addEventListener('pointerdown', (event) => {
    if (!game.currencyDrawerOpen) return;
    if (event.target.closest('#hud-currencies, #hud-currency-drawer')) return;
    game.currencyDrawerOpen = false;
    refresh(true);
  }, true);
  window.addEventListener('online', () => {
    game.serverOnline = true;
    queueServerSave();
  });
  window.addEventListener('offline', () => { game.serverOnline = false; });
  // The last save of a closing page must reach the server too, so a hidden tab
  // cannot be reopened from an older server revision.
  window.addEventListener('pagehide', () => {
    if (!game.state) return;
    try {
      saveState(game.state);
    } catch {
      /* storage can be blocked */
    }
    if (game.serverOnline) Net.beaconSave(game.state, game.revision);
    else flushCloudSave();
  });
  document.addEventListener('click', (event) => {
    const target = event.target.closest('[data-action]');
    if (!target) return;
    const handler = actions[target.dataset.action];
    if (!handler) return;
    event.preventDefault();
    handler(target);
  });

  document.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' && event.target?.id === 'code-input') {
      event.preventDefault();
      actions.redeemCode();
      return;
    }
    if (event.key === 'Escape') {
      if (game.currencyDrawerOpen) {
        game.currencyDrawerOpen = false;
        refresh(true);
        return;
      }
      const modal = $('modal');
      if (modal && !modal.hidden) closeModal();
      return;
    }
    if (event.key === '1' && game.screen === 'city') focusDistrict('area1');
    if (event.key === ' ' && event.target === document.body) {
      event.preventDefault();
      showScreen(game.screen === 'city' ? 'businesses' : 'city');
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      safeSave();
      // Android may freeze the page right after this event, so the pending
      // debounced cloud write is flushed now instead of being lost.
      flushCloudSave();
      return;
    }
    const now = Date.now();
    const gap = now - game.lastTick;
    if (gap > 60_000) {
      const report = applyOfflineIncome(game.state, gap, now);
      safeSave();
      if (report.paid) showOffline(report);
      announceCrisisEvents(report.crisisEvents, 2);
      handleBunkerEvents(report.bunkerEvents);
    } else if (gap > 0) {
      // Short tab switch: credit the missed seconds instead of dropping them.
      tick(game.state, gap, now);
    }
    game.lastTick = now;
    // Resume: re-read the live tuning so an edit lands without a relaunch.
    refreshGameConfig();
    refresh(true);
  });

  window.addEventListener('beforeunload', () => safeSave());
  window.addEventListener('resize', () => {
    game.cityMap?.resize();
    game.interior?.resize();
  });
}

/* ------------------------------------------------------------ billing */

function billingUserId() {
  // RevenueCat only needs a stable per-install app user id, never a name.
  try {
    const existing = STORAGE.get('billing-user');
    if (existing && typeof existing === 'string') return existing;
    const id = `player-${globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`}`;
    STORAGE.set('billing-user', id);
    return id;
  } catch {
    return null;
  }
}

async function initBilling() {
  try {
    const result = await billing.init({
      userId: billingUserId(),
      onPurchaseSuccess: handlePurchaseSuccess,
      getState: () => game.state,
    });
    if (result?.mode === 'mock') console.info('Billing: Mock Mode — purchases are simulated and never charge.');
  } catch (error) {
    console.warn('Billing: init failed, the storefront stays in Mock Mode', error);
  }
}

/** Provider success -> beta reward grant + save state. */
function handlePurchaseSuccess({ sku, transactionId } = {}) {
  game.storePending = null;
  game.storePurchasing = false;
  // VIP tiers are granted by the flow that buys them (`confirmVipPurchase`) or
  // by `restorePurchases`, never as store currency.
  if (isVipSku(sku)) return;
  if (!Store.BETA_GRANT_STORE_PURCHASES) {
    const refused = Store.completeStorePurchase(game.state, sku);
    safeSave();
    if (refused?.package) openModal(UI.modalStoreUnavailable(refused.package.id));
    refresh(true);
    return;
  }
  const result = Store.grantStorePackage(game.state, sku);
  if (!result.ok) {
    toast('Purchase completed, but that pack could not be credited.', 'bad');
    refresh(true);
    return;
  }
  const meta = CURRENCIES[result.currency] ?? CURRENCIES.gems;
  safeSave();
  // A purchase is a milestone: sync it now rather than wait for the debounce.
  flushCloudSave();
  toast(`+${result.total.toLocaleString('en-US')} ${meta.name} added · ${transactionId ?? sku}`, 'gold');
  refresh(true);
}

/** Ask the provider for live price strings; placeholders stay when blank. */
async function refreshStorePrices() {
  try {
    const products = await billing.getProducts(Store.storePackageSkus());
    Store.rememberStorePrices(products);
  } catch (error) {
    console.warn('Billing: price refresh failed, keeping placeholder prices', error);
  }
  refresh(true);
}

function registerPwa() {
  // The Capacitor shell already ships these assets inside the APK; a Service
  // Worker there would only risk serving a stale cache over the bundled files.
  if (isNativePlatform()) return;
  if (!('serviceWorker' in navigator)) return;
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {
      // Installability is optional: the game still runs normally if the
      // browser blocks service workers (private mode, insecure origin, etc.).
    });
  });
}

registerPwa();

/**
 * Load the live `game_config` row, log it, and apply its economy values.
 * Boot calls it without waiting, and the page calls it again on resume, so a
 * dashboard edit lands without a rebuild or a relaunch.
 */
function refreshGameConfig() {
  return Net.fetchGameConfig()
    .then((config) => {
      game.cloudConfig = config;
      const economy = applyEconomyConfig(config?.economy);
      const currencyExchange = applyCurrencyExchangeConfig(config?.currencyExchange);
      const supplyChain = applySupplyChainConfig(config?.supplyChain);
      const prestige = applyPrestigeConfig(config?.prestige);
      const beta = applyBetaConfig(config?.beta);
      const cityGeneration = applyCityGenerationConfig(config?.cityGeneration);
      const cityMapOverrides = applyCityMapOverrides(config?.cityMapOverrides);
      const mapMechanics = MapMech.applyMapMechanicsConfig(config?.mapMechanics);
      // The active city repaints from the new map overrides; an archetype,
      // palette, expansion-cost or mechanics edit lands without a relaunch.
      game.cityMap?.setState(game.state);
      console.log(
        `[game_config] ${config?.source ?? 'defaults'} → lifetime_offline_cap_hours=${economy.lifetimeOfflineCapMs / 3_600_000} · exchange_enabled=${currencyExchange.enabled} · supply_chain_enabled=${supplyChain.enabled} · beta_top_up=${beta.enabled && beta.reusable}`,
        { economy: config?.economy ?? null, applied: economy, currencyExchange, appliedExchange: currencyExchange, supplyChain, prestige, beta, cityGeneration, cityMapOverrides, mapMechanics },
      );
      return config;
    })
    .catch((error) => {
      const cached = Net.cachedGameConfig();
      game.cloudConfig = cached;
      applyEconomyConfig(cached.economy);
      applyCurrencyExchangeConfig(cached.currencyExchange);
      applySupplyChainConfig(cached.supplyChain);
      applyPrestigeConfig(cached.prestige);
      applyBetaConfig(cached.beta);
      applyCityGenerationConfig(cached.cityGeneration);
      applyCityMapOverrides(cached.cityMapOverrides);
      MapMech.applyMapMechanicsConfig(cached.mapMechanics);
      game.cityMap?.setState(game.state);
      console.warn('Remote game_config unavailable, using the cached tuning:', error?.message ?? error);
      return null;
    });
}

async function start() {
  // The cached tuning applies before the first offline payout, so a returning
  // player is paid on the cap from the last fetch; the live fetch follows.
  const cachedConfig = Net.cachedGameConfig();
  applyEconomyConfig(cachedConfig.economy);
  applyCurrencyExchangeConfig(cachedConfig.currencyExchange);
  applySupplyChainConfig(cachedConfig.supplyChain);
  applyPrestigeConfig(cachedConfig.prestige);
  applyBetaConfig(cachedConfig.beta);
  applyCityGenerationConfig(cachedConfig.cityGeneration);
  applyCityMapOverrides(cachedConfig.cityMapOverrides);
  MapMech.applyMapMechanicsConfig(cachedConfig.mapMechanics);
  // The server is authoritative when reachable: its save wins over the local
  // cache, which only exists for offline play and recovery.
  let server = null;
  let loaded = null;
  let localAt = 0;
  try {
    loaded = loadState();
    localAt = Number(loaded?.state?.lastSeenAt) || 0;
  } catch {
    loaded = null;
  }
  // Supabase is the fallback authority. Its save is fetched alongside the game
  // server so a slow or missing network never costs a second wait.
  const cloudLoad = Net.loadFromCloud({ localUpdatedAt: localAt }).catch(() => null);
  try {
    server = await Net.loadSave();
  } catch {
    server = null;
  }
  const localPending = loaded?.state?.pendingCloudSync === true;
  game.serverOnline = Boolean(server?.online);
  // An unsynced local prestige wins over the stale server save; this session
  // syncs to Supabase instead of letting the old save overwrite the reset.
  if (game.serverOnline && localPending) game.serverOnline = false;
  if (game.serverOnline && server?.save) {
    game.revision = Number(server.revision) || 0;
    try {
      loaded = { state: normalizeState(server.save), offlineMs: 0, migrated: false, warnings: [] };
    } catch {
      /* an unreadable server save leaves the local one in place */
    }
  }

  // Never silently overwrite an unreadable save: keep a copy for recovery.
  let recoveredBackup = false;
  if (!loaded) {
    try {
      const raw = STORAGE.get(GAME.saveKey);
      if (raw) {
        STORAGE.set(`${GAME.saveKey}.unreadable`, raw);
        recoveredBackup = true;
      }
    } catch {
      /* storage unavailable */
    }
  }

  // A newer cloud save wins over the local one. A missing, failed or older
  // cloud row changes nothing, so offline play is untouched.
  let cloudAdopted = false;
  const cloud = await cloudLoad;
  // A queued local prestige must never be replaced by the older cloud row.
  if (!game.serverOnline && !localPending && cloud?.newer && cloud.save) {
    try {
      loaded = { state: normalizeState(cloud.save), offlineMs: 0, migrated: false, warnings: [] };
      recoveredBackup = false;
      cloudAdopted = true;
    } catch {
      /* an unreadable cloud save never replaces a readable local one */
    }
  }

  if (loaded) {
    game.state = loaded.state;
    World.ensureWorld(game.state);
    const elapsed = Math.max(0, loaded.offlineMs, Date.now() - (loaded.state.lastSeenAt ?? Date.now()));
    if (elapsed > 60_000) {
      const report = applyOfflineIncome(game.state, elapsed, Date.now());
      // Save at once: otherwise a quick reload could claim the same offline
      // window again before the first autosave.
      safeSave();
      if (report.paid) window.setTimeout(() => showOffline(report), 400);
      announceCrisisEvents(report.crisisEvents, 2);
      handleBunkerEvents(report.bunkerEvents);
    }
    // Other cities earned at the same bounded idle rate while this one was open.
    const inactive = accrueInactiveCities(game.state, Date.now(), { force: true });
    if (inactive.processed > 0) safeSave();
    maybeShowBunkerBanner();
    // This launch's first write: the anonymous sign-in is already done by
    // `loadFromCloud` above, so an existing local save seeds (or refreshes)
    // this player's `player_saves` row immediately, not only at the first
    // autosave 15s in.
    flushCloudSave();
    game.lastTick = Date.now();
  } else {
    game.state = createInitialState();
    addMoney(game.state, 'cash', 1500);
    addMoney(game.state, 'gems', GAME.starterGems);
    safeSave();
  }

  game.speed = game.state.settings.speed ?? 1;
  // Match the map to the loaded city before the first paint.
  game.businessId = null;
  game.bunkerId = null;

  game.cityMap = new CityMap($('city-canvas'), { onPick: handlePick });
  game.cityMap.setState(game.state);
  cityManifestReady.then(() => game.cityMap?.setState(game.state));
  game.interior = new InteriorView($('interior-canvas'), {
    onStation: (index) => {
      if (!game.businessId) return;
      const rows = Biz.stationRows(game.state, game.businessId);
      const row = rows[index];
      if (!row) return;
      game.interiorStation = index;
      game.interior?.select(index);
      if (row.built) {
        const result = Biz.activateTapOverdrive(game.state, game.businessId, index);
        if (result.ok) {
          game.interior?.overdrive(index);
          sound('good');
        }
      }
      refresh(true);
    },
  });

  await initBilling();
  // Rewarded ads: the VIP check skips every ad once a pass or Lifetime VIP
  // is active, and the debug APK stays on the Mock Mode test ad.
  initAds({ isVip: () => Vip.isVipUnlocked(game.state) });
  // Live tuning data from Supabase; the built-in defaults stay in force when
  // the table cannot be read, and boot never waits on it.
  refreshGameConfig();
  // Refresh the cached account state for the Account card. It reuses the
  // session the cloud save already signed in, and never blocks the boot.
  Net.refreshAccountStatus().catch(() => null);
  bindEvents();
  if (window.innerWidth < 720) game.cityMap.focusDistrict(game.state.currentDistrictId);
  else game.cityMap.overview();
  showScreen('city');
  if (recoveredBackup) toast('The old save could not be read. A copy was kept and a new empire started.', 'bad');
  if (cloudAdopted) toast('Progress restored from the cloud', 'good');

  const boot = $('boot');
  if (boot) {
    boot.classList.add('is-hidden');
    window.setTimeout(() => boot.remove(), 500);
  }

  updateAppBadge();
  window.setInterval(gameTick, GAME.tickMs);
  window.setInterval(autosave, GAME.autosaveMs);
  window.setInterval(() => refresh(), 1000);
  requestAnimationFrame(loop);
  queueServerSave();
}

start().catch((error) => {
  console.error('Boot failed', error);
  const boot = $('boot');
  if (boot) boot.classList.remove('is-hidden');
});

// Exposed for debugging in the console (and for the simulation test harness).
window.megaCity = { game, actions, refresh };
