/**
 * Screen renderers: every panel is a pure function of game state, returned as
 * an HTML string. `main.js` swaps these into the fixed containers and routes
 * `data-action` clicks back into the core modules.
 */

import {
  BUSINESS_BY_ID,
  CURRENCIES,
  CURRENCY_ORDER,
  DISTRICT_BY_ID,
  DISTRICTS,
  EXCHANGE_DISTRICTS,
  EXCHANGE_TIERS,
  GAME,
  PITY,
  RARITIES,
  RARITY_BY_ID,
  SYNERGY_BY_BUSINESS,
  SYNERGY_BY_ROLE,
  betaToolsConfig,
  formatNumber,
} from '../data/config.js';
import { balanceOf, money, canPay, unlockedCurrencies } from '../core/economy.js';
import {
  businessSnapshot,
  businessUpgradeCost,
  buyoutPriceFor,
  currencyOfBusiness,
  districtSummary,
  incomeForCurrency,
  leaseStateOf,
  slotUpgradeCost,
  stationRows,
  tapOverdriveOf,
  cashCrateValue,
} from '../core/business.js';
import { districtUnlockInfo, objectiveFor } from '../core/progression.js';
import { exchangeQuote, exchangeSource, starterSeedFloor } from '../core/exchange.js';
import { supplyBonusForBusiness } from '../core/trade.js';
import * as Crisis from '../core/crisis.js';
import { LEASE_CRISIS, STRIKE } from '../data/crisis.js';
import { clockLabel, gameDayOf } from '../core/events.js';
import {
  drawOffer,
  oddsTable,
  pityProgressFor,
  roster,
  workerBonusValue,
  workerLevelCost,
  workerRarity,
} from '../core/workers.js';
import { STORAGE } from '../core/state.js';
import { accountStatus } from '../net/server.js';
import { CITY_BY_ID } from '../data/world.js';
import * as MapMech from '../map/mechanics.js';
import { cityMapEntry } from '../map/cities.js';
import { STORE_CATEGORIES } from '../data/store.js';
import { facilityRole, facilityRoles } from '../data/facilities.js';
import { BOOST_TIERS, STACKING_NOTE, TIME_SKIPS, VIP, VP } from '../data/vip.js';
import { boostTier, hasLifetimeVip, isVipTesting, isVipUnlocked, vipEntitlement } from '../core/vip.js';
import { CITY_THEMES, ENVIRONMENTS } from '../core/perks.js';
import { timeSkipQuote } from '../core/timeSkip.js';
import { adsRemaining, dailyAdLimit } from '../core/rewardedAds.js';
import { sirensQuote } from '../core/incidentSupport.js';
import {
  STORE_NOTICE,
  packageTotal,
  storeBalance,
  storeCategory,
  storeDistrictLocked,
  storePackage,
  storePackages,
  storePriceLabel,
  storeTierLabel,
} from '../core/store.js';

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));

const pct = (value) => `${(Math.max(0, Math.min(1, value)) * 100).toFixed(0)}%`;

function synergyForRole(role) {
  return SYNERGY_BY_ROLE[role] ?? null;
}

function synergyForBusiness(def) {
  return SYNERGY_BY_BUSINESS[def?.templateId] ?? null;
}

function businessTakesWorkers(business) {
  return Boolean(business?.unlocked)
    && business.destruction?.status !== 'destroyed'
    && business.leaseCrisis?.status !== 'foreclosed';
}

/** Secondary exchange control shown beside an insufficient-funds prompt. */
function exchangeShortcut(state, target) {
  if (!EXCHANGE_TIERS.includes(target) || target === 'cash') return '';
  const source = exchangeSource(target);
  const districtId = EXCHANGE_DISTRICTS[target];
  if (!source || !districtId || !state?.districts?.[districtId]?.unlocked) return '';
  return `<button type="button" class="btn ghost small exchange-shortcut" data-action="openCurrencyExchange" data-currency="${target}">Exchange ${esc(CURRENCIES[source].name)}</button>`;
}

function bar(ratio, tone = '') {
  return `<div class="bar ${tone}"><i style="width:${Math.max(0, Math.min(1, ratio)) * 100}%"></i></div>`;
}

function fmtTime(ms) {
  if (ms === null || ms === undefined) return '—';
  const total = Math.max(0, Math.ceil(ms / 1000));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  return `${seconds}s`;
}

function tag(text, tone = '') {
  return `<span class="tag ${tone}">${esc(text)}</span>`;
}

function currencyPill(currency, amount, extra = '') {
  const meta = CURRENCIES[currency] ?? CURRENCIES.cash;
  return `<span class="money" style="--c:${meta.color}"><i>${meta.symbol}</i>${formatNumber(amount)}${extra}</span>`;
}

function stat(label, value, hint = '') {
  return `<div class="stat"><span>${esc(label)}</span><strong>${value}</strong>${hint ? `<small>${hint}</small>` : ''}</div>`;
}

/** Bulk "MAX ALL" upgrade button, locked for non-Lifetime players. */
function maxAllButton(state) {
  const lifetime = hasLifetimeVip(state);
  return `<button type="button" class="btn ${lifetime ? 'gold' : 'ghost'} small" data-action="maxAll" ${lifetime ? '' : 'disabled title="Lifetime VIP"'}>
    ${lifetime ? '⏫ MAX ALL' : '🔒 MAX ALL — Lifetime VIP'}
  </button>`;
}

/* ------------------------------------------------------------------ HUD */

export function hudCurrencies(state, drawerOpen = false) {
  const activeDistrict = DISTRICT_BY_ID[state.currentDistrictId] ?? DISTRICTS[0];
  const ids = ['gems', activeDistrict.currency].filter((id, index, list) => list.indexOf(id) === index);
  const pills = ids.map((id) => {
    const meta = CURRENCIES[id];
    const exact = Math.round(balanceOf(state, id)).toLocaleString('en-US');
    return `<span class="hud-currency" style="--c:${meta.color}" title="${esc(meta.name)}: ${exact}">
      <i>${meta.symbol}</i><span>${formatNumber(balanceOf(state, id))}</span>
    </span>`;
  }).join('');
  return `<button type="button" class="hud-wallet" data-action="toggleCurrencyDrawer" aria-expanded="${drawerOpen ? 'true' : 'false'}" aria-controls="hud-currency-drawer" title="Premium and ${esc(activeDistrict.name)} balances — tap for all districts">
    <span class="hud-wallet-pills">${pills}</span>
    <span class="hud-wallet-chevron" aria-hidden="true">${drawerOpen ? '▴' : '▾'}</span>
  </button>`;
}

/** Expandable ledger of every district wallet plus the premium balance. */
export function hudCurrencyDrawer(state) {
  const activeDistrict = DISTRICT_BY_ID[state.currentDistrictId] ?? DISTRICTS[0];
  const ids = ['gems', ...DISTRICTS.map((district) => district.currency)]
    .filter((id, index, list) => list.indexOf(id) === index);
  return `<div class="hud-drawer-head"><strong>District balances</strong><small>${esc(activeDistrict.name)} active</small></div>
    <div class="hud-drawer-list">${ids.map((id) => {
      const meta = CURRENCIES[id] ?? CURRENCIES.cash;
      const district = DISTRICTS.find((entry) => entry.currency === id) ?? null;
      const unlocked = !district || Boolean(state.districts?.[district.id]?.unlocked);
      const isActive = district?.id === activeDistrict.id;
      const label = district ? district.name.replace(' District', '') : meta.name;
      const detail = district
        ? (unlocked ? `${district.name} · ${meta.name}` : `${district.name} · locked`)
        : 'Premium currency';
      return `<button type="button" class="hud-drawer-row ${isActive ? 'is-active' : ''} ${unlocked ? '' : 'is-locked'}" data-action="currencyInfo" data-currency="${id}" style="--c:${meta.color}" ${unlocked ? '' : 'disabled'}>
        <span class="hud-drawer-symbol">${meta.symbol}</span>
        <span class="hud-drawer-copy"><strong>${esc(label)}</strong><small>${esc(detail)}</small></span>
        <span class="hud-drawer-value"><b>${formatNumber(balanceOf(state, id))}</b>${isActive ? '<em>ACTIVE</em>' : unlocked ? '' : '<em>LOCKED</em>'}</span>
      </button>`;
    }).join('')}</div>`;
}

export function hudRate(state) {
  const district = DISTRICT_BY_ID[state.currentDistrictId] ?? DISTRICTS[0];
  const rate = incomeForCurrency(state, district.currency);
  const overdrive = MapMech.activeOverdrive(state);
  const boost = overdrive ? `<small class="overdrive-chip" title="Map event overdrive">⚡×${overdrive.multiplier}</small>` : '';
  return `${currencyPill(district.currency, rate)}<small>/s</small>${boost}`;
}

/** Compact current-city collectible counter that opens the stamp book. */
export function hudExplorer(state) {
  const progress = MapMech.scavengerProgress(state);
  const city = CITY_BY_ID[state.world?.activeCityId];
  return `<button type="button" class="hud-explorer" data-action="openStampBook" title="City Explorer Stamp Book · ${esc(city?.name ?? 'this city')}">
    <span aria-hidden="true">🔍</span><strong>${progress.found}/${progress.required}</strong><small>Found</small>
  </button>`;
}

/** Pulsing HUD chip pointing at the nearest active map event. */
export function mapAlert(state, cityMap) {
  const events = (cityMap?.mapEvents ?? []).filter((event) => event.expiresAt > Date.now());
  if (!events.length) return '';
  const event = events[0];
  const edge = cityMap?.edgeDirection?.(event) ?? { arrow: '➡' };
  const extra = events.length > 1 ? ` +${events.length - 1}` : '';
  return `<button type="button" class="map-alert-chip" data-action="focusMapEvent" data-id="${esc(event.id)}" title="Pan to ${esc(event.label)}">
    <span class="map-alert-arrow" aria-hidden="true">${edge.arrow}</span>
    <span class="map-alert-copy"><strong>${event.icon} ${esc(event.label)}</strong><small>${fmtTime(event.expiresAt - Date.now())} left${extra}</small></span>
  </button>`;
}

export function districtLabel(state) {
  const city = CITY_BY_ID[state.world?.activeCityId];
  const district = (DISTRICT_BY_ID[state.currentDistrictId] ?? DISTRICTS[0]).name;
  return city ? `${city.name} · ${district}` : district;
}

/* --------------------------------------------------------------- city UI */

export function objectiveHtml(state, open = false) {
  const objective = objectiveFor(state);
  if (!open) {
    // Collapsed: a slim tab hugging the left edge, flush under the HUD.
    return `<button type="button" class="objective-inner is-collapsed" data-action="toggleObjective" aria-expanded="false" aria-label="Show next objective — ${esc(objective.title)}" title="Next objective: ${esc(objective.title)}">
      <span class="objective-tab-icon" aria-hidden="true">🎯</span>
      <span class="objective-tab-label">NEXT</span>
    </button>`;
  }
  let progress = '';
  if (objective.kind === 'district' && objective.info?.checks) {
    const met = objective.info.checks.filter((check) => check.met).length;
    progress = bar(met / objective.info.checks.length);
  }
  return `<div class="objective-inner">
    <div class="objective-copy"><span class="eyebrow">NEXT OBJECTIVE</span><strong>${esc(objective.title)}</strong><small>${esc(objective.detail)}</small></div>
    ${progress}
    <button type="button" class="btn small ghost" data-action="nav" data-screen="city-management">View</button>
    <button type="button" class="objective-close" data-action="toggleObjective" aria-expanded="true" aria-label="Collapse next objective" title="Collapse">‹</button>
  </div>`;
}

export function districtChips(state) {
  return DISTRICTS.map((district) => {
    const unlocked = Boolean(state.districts[district.id]?.unlocked);
    const summary = districtSummary(state, district.id);
    const active = state.currentDistrictId === district.id;
    return `<button type="button" class="district-chip ${unlocked ? '' : 'locked'} ${active ? 'is-active' : ''}" data-action="focusDistrict" data-id="${district.id}" style="--c:${district.theme.accent}">
      <span class="chip-name">${unlocked ? esc(district.name.replace(' District', '')) : `🔒 ${esc(district.name.replace(' District', ''))}`}</span>
      <span class="chip-meta">${unlocked ? `${summary.unlocked}/${summary.businesses} open` : money(district.unlockCurrency, district.unlockCost)}</span>
    </button>`;
  }).join('');
}

export function cityPanel(state, selection) {
  if (selection?.type === 'business') return businessPanel(state, selection.id);
  if (selection?.type === 'district') return districtPanel(state, selection.id);
  return districtPanel(state, state.currentDistrictId);
}

function businessPanel(state, businessId) {
  const snapshot = businessSnapshot(state, businessId);
  if (!snapshot) return '';
  const { def, district, business } = snapshot;
  const districtUnlocked = Boolean(state.districts[district.id]?.unlocked);
  const founded = Boolean(state.districtFounded?.[district.id]);
  const nextLease = snapshot.nextLeaseAt;

  const customName = typeof business.customName === 'string' ? business.customName : '';
  const plaque = typeof business.plaque === 'string' ? business.plaque : '';
  const lifetime = hasLifetimeVip(state);
  const header = `<div class="panel-head">
    <div class="panel-title"><span class="panel-icon" style="--c:${def.color}">${def.icon}</span><div><strong>${esc(customName || def.name)}</strong><small>${esc(district.name)} · Level ${snapshot.level}${customName ? ' · Founder landmark' : ''}</small></div></div>
    <button type="button" class="icon-btn" data-action="closePanel" aria-label="Close">✕</button>
  </div>`;
  const labelCard = `<div class="panel-actions">
    ${plaque ? `<p class="muted small">🏷 ${esc(plaque)}</p>` : ''}
    <button type="button" class="btn ghost small" data-action="editBuildingName" data-id="${businessId}" ${lifetime ? '' : 'disabled title="Lifetime VIP"'}>
      ${lifetime ? '✎ Edit Name & Plaque' : '🔒 Edit Name & Plaque — Lifetime VIP'}
    </button>
  </div>`;

  if (!districtUnlocked) {
    return `<div class="panel">${header}
      <div class="panel-note">🔒 ${esc(district.name)} is still locked. Unlock the district to open this business.</div>
      <button type="button" class="btn" data-action="nav" data-screen="city-management">View district requirements</button>
    </div>`;
  }

  if (!business.unlocked) {
    const cost = founded ? def.unlockCost : 0;
    const affordable = canPay(state, district.currency, cost);
    return `<div class="panel">${header}
      ${!founded ? `<div class="panel-note founding">★ Founding business — your first pick in ${esc(district.name)} is free. The others must be bought.</div>` : ''}
      <div class="stat-row">
        ${stat('Opening cost', founded ? currencyPill(district.currency, cost) : 'FREE', founded ? '' : 'founding choice')}
        ${stat('Weekly lease once open', currencyPill(district.currency, def.leaseBase))}
        ${stat('Station types', '6')}
      </div>
      <button type="button" class="btn primary" data-action="openBusinessNow" data-id="${businessId}" ${founded && !affordable ? 'disabled' : ''}>
        ${founded ? `Open business — ${money(district.currency, cost)}` : 'Choose as founding business'}
      </button>
      ${founded && !affordable ? `<div class="funding-actions"><small class="muted">You need ${money(district.currency, cost - balanceOf(state, district.currency))} more.</small>${exchangeShortcut(state, district.currency)}</div>` : ''}
    </div>`;
  }

  const leaseTone = snapshot.leaseStatus === 'delinquent' ? 'bad' : snapshot.leaseStatus === 'grace' ? 'warn' : '';
  const crisis = snapshot.crisisStatus;
  return `<div class="panel">${header}
    <div class="tag-row">
      ${crisis === 'destroyed' ? tag('🔥 DESTROYED', 'bad') : crisis === 'foreclosed' ? tag('🏦 FORECLOSED', 'bad') : crisis === 'strike' ? tag('✊ ON STRIKE', 'bad') : crisis === 'delinquent' ? tag('⚠ DELINQUENT', 'bad') : tag('OPEN', 'good')}
      ${business.owned ? tag('★ OWNED', 'gold') : tag('LEASED', '')}
      ${snapshot.operational ? tag('OPERATIONAL', 'good') : tag('NOT OPERATIONAL', '')}
      ${leaseTone && crisis === 'normal' ? tag(snapshot.leaseStatus.toUpperCase(), leaseTone) : ''}
    </div>
    ${labelCard}
    <div class="stat-row">
      ${stat('Income', `${currencyPill(snapshot.currency, snapshot.income)}<small>/s</small>`)}
      ${stat('Weekly net', currencyPill(snapshot.currency, snapshot.netWeekly))}
      ${stat('Stations', `${snapshot.stationsBuilt}/6`, bar(snapshot.stationRatio))}
      ${stat('Team bonus', `+${(snapshot.workerBonus * 100).toFixed(0)}%`)}
    </div>
    <div class="kv">
      <span>Weekly lease</span><strong>${business.owned ? 'None — owned' : money(snapshot.currency, snapshot.rent)}</strong>
      <span>Next charge</span><strong>${business.owned ? '—' : fmtTime(nextLease ? nextLease - Date.now() : 0)}</strong>
      <span>Invested</span><strong>${money(snapshot.currency, snapshot.investment)}</strong>
    </div>
    <div class="panel-actions">
      ${maxAllButton(state)}
      ${crisis === 'destroyed'
        ? `<button type="button" class="btn danger" data-action="openRebuild" data-id="${businessId}">Rebuild — ${money(snapshot.currency, business.destruction?.rebuildCost ?? 0)}</button>`
        : crisis === 'foreclosed'
          ? `<button type="button" class="btn danger" data-action="openForeclosure" data-id="${businessId}">Recover from bank</button>`
          : crisis === 'strike'
            ? `<button type="button" class="btn warn" data-action="openStrike" data-id="${businessId}">Settle strike</button>`
            : crisis === 'delinquent'
              ? `<button type="button" class="btn warn" data-action="openDelinquency" data-id="${businessId}">Recover lease</button>`
              : `<button type="button" class="btn primary" data-action="enterInterior" data-id="${businessId}">Enter interior</button>`}
      <button type="button" class="btn ghost" data-action="openBusiness" data-id="${businessId}">Manage</button>
      ${crisis === 'normal' && snapshot.leaseStatus !== 'current' && !business.owned ? `<button type="button" class="btn warn" data-action="payOverdue" data-id="${businessId}">Pay overdue</button>` : ''}
      <button type="button" class="btn ghost" data-action="openEventLog" data-id="${businessId}">Event log</button>
    </div>
  </div>`;
}

function districtPanel(state, districtId) {
  const district = DISTRICT_BY_ID[districtId];
  const info = districtUnlockInfo(state, districtId);
  const summary = districtSummary(state, districtId);
  const unlocked = Boolean(state.districts[districtId]?.unlocked);
  const cityId = state.world?.activeCityId;
  const trait = MapMech.districtTerrainForCityId(cityId, districtId);
  const connected = MapMech.districtConnected(state, cityId, districtId);
  const scavenger = MapMech.scavengerProgress(state, cityId);
  const linkBonus = Math.round(MapMech.mapMechanics().transit.connectedDistrictBonus * 100);

  const header = `<div class="panel-head">
    <div class="panel-title"><span class="panel-icon" style="--c:${district.theme.accent}">${unlocked ? '🏙️' : '🔒'}</span>
      <div><strong>${esc(district.name)}</strong><small>${esc(district.tagline)} · ${esc(CURRENCIES[district.currency].name)}</small>
        ${unlocked ? `<span class="terrain-badge" title="${esc(trait.blurb)}">${esc(MapMech.terrainBadge(trait))}</span>` : ''}
        ${connected ? `<span class="terrain-badge is-linked" title="Transit synergy: +${linkBonus}% income"><span class="link-glow" aria-hidden="true">🔗</span> Linked +${linkBonus}%</span>` : ''}
        <span class="terrain-badge" title="Scavenger collectibles found in ${esc(CITY_BY_ID[cityId]?.name ?? 'this city')}">🔍 ${scavenger.found}/${scavenger.required}${scavenger.completed ? ' ✓' : ''}</span>
      </div>
    </div>
    <button type="button" class="icon-btn" data-action="closePanel" aria-label="Close">✕</button>
  </div>`;

  if (!unlocked) {
    return `<div class="panel">${header}
      <p class="muted">${esc(district.description)}</p>
      <div class="checks">
        ${info.checks
          .map(
            (check) => `<div class="check ${check.met ? 'met' : ''}">
              <span class="check-mark">${check.met ? '✓' : '•'}</span>
              <span>${esc(check.label)}</span>
              <strong>${check.format(check.actual)} / ${check.format(check.required)}</strong>
            </div>`,
          )
          .join('')}
      </div>
      <button type="button" class="btn primary" data-action="unlockDistrict" data-id="${district.id}" ${info.canUnlock ? '' : 'disabled'}>
        Unlock for ${money(district.unlockCurrency, district.unlockCost)}
      </button>
      ${info.checks.some((check) => !check.met) ? '<small class="muted">Meet every requirement to unlock.</small>' : ''}
    </div>`;
  }

  const businesses = Object.values(state.businesses).filter((business) => business.districtId === district.id);
  return `<div class="panel">${header}
    <p class="muted small">${esc(district.description)}</p>
    <div class="stat-row">
      ${stat('Open', `${summary.unlocked}/${summary.businesses}`, bar(summary.unlocked / summary.businesses))}
      ${stat('Operational', `${summary.operational}`)}
      ${stat('Income', `${currencyPill(district.currency, summary.income)}<small>/s</small>`)}
      ${stat('Rent / week', currencyPill(district.currency, summary.rent))}
    </div>
    <div class="panel-actions">${maxAllButton(state)}</div>
    <div class="list scroll">
      ${businesses
        .map((business) => {
          const def = BUSINESS_BY_ID[business.id];
          const snapshot = businessSnapshot(state, business.id);
          const crisis = snapshot?.crisisStatus ?? 'normal';
          const statusTag = !business.unlocked
            ? tag('LOCKED')
            : crisis === 'destroyed'
              ? tag('🔥 RUINED', 'bad')
              : crisis === 'foreclosed'
                ? tag('🏦 BANK', 'bad')
                : crisis === 'strike'
                  ? tag('✊ STRIKE', 'bad')
                  : crisis === 'delinquent'
                    ? tag('⚠ LATE', 'bad')
                    : tag(business.owned ? 'OWNED' : 'OPEN', business.owned ? 'gold' : 'good');
          const detail = !business.unlocked
            ? `Locked · ${money(district.currency, def.unlockCost)}`
            : crisis === 'destroyed'
              ? 'Ruined — rebuild required'
              : crisis === 'foreclosed'
                ? 'Seized — recovery required'
                : crisis === 'strike'
                  ? 'On strike — production stopped'
                  : crisis === 'delinquent'
                    ? `${snapshot.leaseCrisis?.days ?? 0} delinquent day(s) · interest ${money(district.currency, snapshot.leaseCrisis?.interest ?? 0)}`
                    : `Lv ${business.level} · ${business.owned ? 'Owned' : 'Leased'}`;
          return `<button type="button" class="list-row ${business.unlocked ? '' : 'dim'}" data-action="selectBusiness" data-id="${business.id}">
            <span class="row-icon" style="--c:${def.color}">${def.icon}</span>
            <span class="row-main"><strong>${esc(def.name)}</strong><small>${detail}</small></span>
            <span class="row-end">${statusTag}</span>
          </button>`;
        })
        .join('')}
    </div>
    <button type="button" class="btn ghost" data-action="nav" data-screen="city-management">District progress</button>
  </div>`;
}

/* --------------------------------------------------------- business list */

function businessStalled(snapshot) {
  if (!snapshot?.unlocked || snapshot.crisisStatus !== 'normal') return false;
  return snapshot.stationsBuilt === 0 || formatNumber(snapshot.income) === '0';
}

function businessNeedsAttention(snapshot) {
  if (!snapshot?.unlocked) return false;
  return businessStalled(snapshot)
    || snapshot.crisisStatus !== 'normal'
    || snapshot.damage?.status === 'damaged';
}

function districtShortName(district) {
  return district.name.replace(/ District$/, '');
}

export function businessesScreen(state, options = {}) {
  const filter = options.filter === 'attention' ? 'attention' : 'all';
  const collapsed = options.collapsed ?? {};
  const now = Number.isFinite(Number(options.now)) ? Number(options.now) : Date.now();
  const snapshots = new Map(Object.values(state.businesses).map((business) => [business.id, businessSnapshot(state, business.id, now)]));
  const open = Object.values(state.businesses).filter((business) => business.unlocked);
  const attentionCount = open.filter((business) => businessNeedsAttention(snapshots.get(business.id))).length;
  const unlockedDistricts = DISTRICTS.filter((district) => state.districts[district.id]?.unlocked);

  const toolbar = `<div class="business-toolbar">
    <div class="business-pills" role="group" aria-label="Business filters and district shortcuts">
      <button type="button" class="business-pill is-attention ${filter === 'attention' ? 'is-active' : ''}" data-action="setBusinessFilter" data-filter="attention" aria-pressed="${filter === 'attention'}">
        Needs Attention <strong>${attentionCount}</strong>
      </button>
      <button type="button" class="business-pill ${filter === 'all' ? 'is-active' : ''}" data-action="setBusinessFilter" data-filter="all" aria-pressed="${filter === 'all'}">All</button>
      <span class="business-pill-sep" aria-hidden="true"></span>
      ${DISTRICTS.map((district) => {
        const unlocked = Boolean(state.districts[district.id]?.unlocked);
        return `<button type="button" class="business-pill is-jump" data-action="jumpBusinessDistrict" data-id="${district.id}" style="--c:${district.theme.accent}" ${unlocked ? '' : 'disabled'} title="${unlocked ? `Jump to ${esc(district.name)}` : 'Unlock this district in City Management'}">
          ${unlocked ? esc(districtShortName(district)) : `🔒 ${esc(districtShortName(district))}`}
        </button>`;
      }).join('')}
    </div>
  </div>`;

  const sections = unlockedDistricts.map((district) => {
    const businesses = Object.values(state.businesses).filter((business) => business.districtId === district.id);
    const openBusinesses = businesses.filter((business) => business.unlocked);
    const cards = filter === 'attention'
      ? businesses.filter((business) => businessNeedsAttention(snapshots.get(business.id)))
      : businesses;
    if (filter === 'attention' && cards.length === 0) return '';
    const isCollapsed = Boolean(collapsed[district.id]);
    return `<section class="district-block" id="business-district-${district.id}">
      <button type="button" class="block-head" data-action="toggleBusinessDistrict" data-id="${district.id}" aria-expanded="${!isCollapsed}" aria-controls="business-grid-${district.id}">
        <h3 style="--c:${district.theme.accent}"><span class="block-chevron" aria-hidden="true">▾</span>${esc(district.name)}</h3>
        <span class="muted">${openBusinesses.length}/${businesses.length} open · ${currencyPill(district.currency, incomeForCurrency(state, district.currency, now))}/s</span>
      </button>
      <div class="business-grid" id="business-grid-${district.id}" ${isCollapsed ? 'hidden' : ''}>
        ${cards
          .map((business) => {
            const def = BUSINESS_BY_ID[business.id];
            const snapshot = snapshots.get(business.id);
            const stalled = businessStalled(snapshot);
            const stallLabel = stalled ? (snapshot.stationsBuilt === 0 ? '0 Stations' : '$0/s') : '';
            const upgradeCost = business.unlocked ? businessUpgradeCost(state, business.id) : 0;
            const canUpgrade = business.unlocked
              && !['destroyed', 'foreclosed'].includes(snapshot.crisisStatus)
              && canPay(state, snapshot.currency, upgradeCost);
            const status = !business.unlocked
              ? tag('LOCKED')
              : snapshot.crisisStatus === 'destroyed'
                ? tag('🔥 DESTROYED', 'bad')
                : snapshot.crisisStatus === 'foreclosed'
                  ? tag('🏦 FORECLOSED', 'bad')
                  : snapshot.crisisStatus === 'strike'
                    ? tag('✊ STRIKE', 'bad')
                    : snapshot.crisisStatus === 'delinquent'
                      ? tag('⚠ DELINQUENT', 'bad')
                      : business.owned
                        ? tag('★ OWNED', 'gold')
                        : snapshot.leaseStatus === 'grace'
                          ? tag('GRACE', 'warn')
                          : tag('OPEN', 'good');
            return `<article class="business-card ${business.unlocked ? '' : 'is-locked'} ${stalled ? 'is-stalled' : ''}" style="--c:${def.color}">
              <div class="bc-head">
                <span class="bc-icon">${def.icon}</span>
                <div class="bc-title"><strong>${esc(def.name)}</strong><small>${business.unlocked ? `Level ${business.level}${business.vp?.level ? ` · VP ${business.vp.level}` : ''}${snapshot.boost ? ' · ⚡ Boosted' : ''}` : 'Not opened'}</small></div>
                <div class="bc-status">${status}${stallLabel ? tag(stallLabel, 'warn') : ''}</div>
              </div>
              ${business.unlocked
                ? `<div class="bc-stats">
                    <span>${currencyPill(district.currency, snapshot.income)}<small>/s</small></span>
                    <span>Lease ${business.owned ? '—' : money(district.currency, snapshot.rent)}</span>
                  </div>
                  <div class="bc-progress-label"><span>Station Capacity</span><span>${snapshot.stationsBuilt}/${snapshot.stationsTotal}</span></div>
                  ${bar(snapshot.stationRatio, snapshot.stationRatio >= 0.75 ? 'gold' : '')}
                  <div class="bc-actions">
                    <button type="button" class="btn small primary" data-action="enterInterior" data-id="${business.id}">Interior</button>
                    <button type="button" class="btn small ghost" data-action="openBusiness" data-id="${business.id}">Details</button>
                    <button type="button" class="btn small" data-action="levelBusiness" data-id="${business.id}" ${canUpgrade ? '' : 'disabled'} title="Upgrade this business without opening Details" aria-label="Upgrade ${esc(def.name)} to level ${business.level + 1}">⏫ Upgrade · ${money(snapshot.currency, upgradeCost)}</button>
                  </div>`
                : `<div class="bc-stats"><span>${money(district.currency, def.unlockCost)} to open</span><span>${money(district.currency, def.leaseBase)}/week lease</span></div>
                  <button type="button" class="btn small" data-action="openBusinessNow" data-id="${business.id}" ${!state.districtFounded?.[district.id] ? '' : canPay(state, district.currency, def.unlockCost) ? '' : 'disabled'}>
                    ${state.districtFounded?.[district.id] ? `Open — ${money(district.currency, def.unlockCost)}` : 'Founding business — free'}
                  </button>
                  ${state.districtFounded?.[district.id] && !canPay(state, district.currency, def.unlockCost) ? `<div class="funding-actions">${exchangeShortcut(state, district.currency)}</div>` : ''}`}
            </article>`;
          })
          .join('')}
      </div>
    </section>`;
  });

  const noAttention = filter === 'attention' && sections.every((section) => !section);
  const locked = filter === 'all' && DISTRICTS.some((district) => !state.districts[district.id]?.unlocked)
    ? `<section class="district-block"><div class="block-head"><h3>Locked districts</h3><span class="muted">Unlock in City Management</span></div>
      <div class="locked-list">${DISTRICTS.filter((district) => !state.districts[district.id]?.unlocked)
        .map((district) => `<button type="button" class="list-row dim" data-action="focusDistrict" data-id="${district.id}"><span class="row-icon">🔒</span><span class="row-main"><strong>${esc(district.name)}</strong><small>${esc(district.description)}</small></span><span class="row-end">${money(district.unlockCurrency, district.unlockCost)}</span></button>`)
        .join('')}</div></section>`
    : '';

  return `${toolbar}${sections.join('')}${noAttention ? '<div class="card empty-state" role="status"><strong>No businesses need attention</strong><p class="muted small">Every open business has staffed stations and income.</p></div>' : ''}${locked}`;
}

/* ------------------------------------------------------ business detail */

const CRISIS_LABELS = {
  'lease-delinquent': 'Lease delinquency',
  'lease-interest': 'Interest accrued',
  'bank-foreclosure': 'Bank foreclosure',
  'station-liquidation': 'Station liquidation',
  'foreclosure-recovery-available': 'Recovery available',
  'lease-recovered': 'Lease recovered',
  'foreclosure-recovered': 'Business recovered',
  'strike-start': 'Strike started',
  'strike-escalation': 'Strike escalation',
  'strike-settled': 'Strike settled',
  'worker-rebellion': 'Worker rebellion',
  'business-destroyed': 'Business destroyed',
  'business-rebuilt': 'Business rebuilt',
  'weather-damage': 'Weather damage',
  'kaiju-attack': 'Kaiju attack',
  'weather-repaired': 'Weather repairs',
  'kaiju-repaired': 'Kaiju repairs',
  'incident-sheltered': 'Reinforcement held',
  reinforcement: 'District reinforced',
  'sirens-purchased': 'Sirens subscription',
  'insurance-purchased': 'Incident insurance',
};

function dayAt(state, at) {
  if (!Number.isFinite(Number(at))) return '—';
  return `Day ${gameDayOf(state, at)} · ${clockLabel(at)}`;
}

function warningClass(days) {
  if (days >= 7) return 'is-critical';
  if (days >= 6) return 'is-red';
  if (days >= 4) return 'is-red';
  if (days >= 2) return 'is-orange';
  return 'is-amber';
}

function warningLabel(days) {
  if (days >= 7) return 'FORECLOSURE PENDING';
  if (days >= 6) return 'FINAL WARNING';
  if (days >= 4) return 'SERIOUS WARNING';
  if (days >= 2) return 'DELINQUENT';
  return 'PAYMENT LATE';
}

/** Weather or Kaiju damage card; shown alongside any active crisis. */
function damageCard(state, businessId, snapshot) {
  const quote = Crisis.damageQuote(state, businessId);
  if (!quote) return '';
  const { currency } = snapshot;
  const affordable = canPay(state, quote.currency, quote.payable);
  const isKaiju = quote.kind === 'kaiju';
  return `<div class="card crisis-card ${isKaiju ? 'is-kaiju' : 'is-weather'}">
    <div class="card-head"><h3>${quote.icon ?? (isKaiju ? '🦖' : '⛈')} ${esc(quote.label ?? (isKaiju ? 'Kaiju attack' : 'Weather damage'))}</h3>${tag(isKaiju ? 'KAIJU DAMAGE' : 'WEATHER DAMAGE', 'bad')}</div>
    <p class="muted">${isKaiju ? 'The attack damaged this business.' : 'Severe weather damaged this business.'} Output is down ${Math.round(quote.penalty * 100)}% until repairs are paid.</p>
    <div class="kv">
      <span>Damage type</span><strong>${isKaiju ? 'Kaiju' : 'Weather'} · ${esc(quote.label ?? 'Incident')}</strong>
      <span>Output penalty</span><strong class="text-bad">−${Math.round(quote.penalty * 100)}%</strong>
      <span>Repair cost</span><strong>${money(quote.currency, quote.payable)}${quote.coverage > 0 ? ` <small>· ${Math.round(quote.coverage * 100)}% insured</small>` : ''}</strong>
      <span>Available</span><strong>${money(currency, balanceOf(state, quote.currency))}</strong>
    </div>
    <button type="button" class="btn ${affordable ? 'primary' : 'ghost'}" data-action="openDamage" data-id="${businessId}">${affordable ? 'Repair damage' : 'Inspect repair'}</button>
  </div>`;
}

/** Crisis card embedded in the business detail and interior screens. */
export function crisisCards(state, businessId) {
  const snapshot = businessSnapshot(state, businessId);
  if (!snapshot) return '';
  const damage = damageCard(state, businessId, snapshot);
  const crisis = crisisOnlyCard(state, businessId, snapshot);
  return `${damage}${crisis}`;
}

function crisisOnlyCard(state, businessId, snapshot) {
  if (!snapshot || !snapshot.crisisStatus || snapshot.crisisStatus === 'normal') return '';
  const { business, currency } = snapshot;

  if (snapshot.crisisStatus === 'destroyed') {
    const quote = Crisis.rebuildQuote(state, businessId);
    return `<div class="card crisis-card is-destroyed">
      <div class="card-head"><h3>🔥 Ruined building</h3>${tag('DESTROYED', 'bad')}</div>
      <p class="muted">${esc(business.destruction.reason ?? 'The workforce rebelled and destroyed this business.')}</p>
      <div class="kv">
        <span>Destroyed</span><strong>${dayAt(state, business.destruction.at)}</strong>
        <span>Stations lost</span><strong>${business.destruction.stationsLost ?? 0}</strong>
        <span>Workers lost</span><strong>${business.destruction.workersLost?.length ?? 0}</strong>
        <span>Rebuild cost</span><strong class="text-bad">${money(currency, quote?.cost ?? business.destruction.rebuildCost ?? 0)}</strong>
      </div>
      <button type="button" class="btn danger" data-action="openRebuild" data-id="${businessId}">Rebuild business</button>
    </div>`;
  }

  if (snapshot.crisisStatus === 'foreclosed') {
    const quote = Crisis.foreclosureQuote(state, businessId);
    return `<div class="card crisis-card is-critical">
      <div class="card-head"><h3>🏦 Foreclosed by the bank</h3>${tag('FORECLOSED', 'bad')}</div>
      <p class="muted">Operations are stopped and every purchased station was liquidated at 25% of its original price.</p>
      <div class="kv">
        <span>Foreclosed</span><strong>${dayAt(state, business.leaseCrisis.foreclosedAt)}</strong>
        <span>Recovery balance</span><strong class="text-bad">${money(currency, quote?.balance ?? business.leaseCrisis.recovery?.balance ?? 0)}</strong>
        <span>Liquidation paid</span><strong>${money(currency, business.leaseCrisis.liquidation?.proceeds ?? 0)}</strong>
        <span>Stations sold</span><strong>${business.leaseCrisis.liquidation?.stationCount ?? 0}</strong>
      </div>
      <button type="button" class="btn danger" data-action="openForeclosure" data-id="${businessId}">Recover business</button>
    </div>`;
  }

  if (snapshot.crisisStatus === 'strike') {
    const quote = Crisis.strikeQuote(state, businessId);
    return `<div class="card crisis-card is-strike">
      <div class="card-head"><h3>✊ Workers on strike</h3>${tag('ON STRIKE', 'bad')}</div>
      <p class="muted">Production and income are stopped at this business until the labor dispute is settled. Other businesses keep working.</p>
      <div class="kv">
        <span>Started</span><strong>${dayAt(state, quote?.startAt)}</strong>
        <span>Affected workers</span><strong>${quote?.workers ?? 0}</strong>
        <span>Settlement</span><strong class="text-bad">${money(currency, quote?.currentCost ?? 0)}</strong>
        <span>Rebellion in</span><strong>${quote?.rebellionDaysLeft ?? 0} day(s)</strong>
      </div>
      <button type="button" class="btn warn" data-action="openStrike" data-id="${businessId}">Manage strike</button>
    </div>`;
  }

  const quote = Crisis.delinquencyQuote(state, businessId);
  if (!quote) return '';
  return `<div class="card crisis-card ${warningClass(quote.days)}">
    <div class="card-head"><h3>⚠ Delinquent lease</h3>${tag(warningLabel(quote.days), 'bad')}</div>
    <p class="muted">Interest accrues once per completed calendar day at ${(quote.dailyRate * 100).toFixed(1)}% of the original weekly lease. Foreclosure follows after ${LEASE_CRISIS.foreclosureDays} full delinquent days.</p>
    <div class="crisis-meter"><span style="width:${Math.min(100, (quote.days / LEASE_CRISIS.foreclosureDays) * 100)}%"></span></div>
    <div class="kv">
      <span>Delinquent since</span><strong>${dayAt(state, quote.startAt)}</strong>
      <span>Days delinquent</span><strong>${quote.days} / ${LEASE_CRISIS.foreclosureDays}</strong>
      <span>Daily interest</span><strong>${money(currency, quote.dailyInterest)}</strong>
      <span>Total interest</span><strong>${money(currency, quote.interest)}</strong>
      <span>Recovery balance</span><strong class="text-bad">${money(currency, quote.balance)}</strong>
      <span>Foreclosure in</span><strong>${quote.foreclosureDaysLeft} day(s)</strong>
    </div>
    <button type="button" class="btn warn" data-action="openDelinquency" data-id="${businessId}">Recover lease</button>
  </div>`;
}

/** Event ledger, optionally scoped to one business. */
export function eventHistoryCard(state, { businessId = null, limit = 8 } = {}) {
  const events = (state.crisis?.history ?? [])
    .filter((event) => !businessId || event.businessId === businessId)
    .slice(-limit)
    .reverse();
  return `<div class="card event-log">
    <div class="card-head"><h3>Event history</h3><span class="muted">${events.length ? `Last ${events.length}` : 'No crisis events yet'}</span></div>
    ${events.length
      ? `<div class="event-list">${events.map((event) => `<div class="event-row tone-${event.severity ?? 'info'}">
          <span class="event-date">${dayAt(state, event.at)}</span>
          <span class="event-main"><strong>${esc(CRISIS_LABELS[event.type] ?? event.type)}</strong><small>${esc(event.businessName ?? 'Citywide')}${event.districtId ? ` · ${esc(DISTRICT_BY_ID[event.districtId]?.name ?? event.districtId)}` : ''} — ${esc(event.outcome ?? '')}</small></span>
          <span class="event-amount">${event.amount ? money(event.currency ?? 'cash', Math.abs(event.amount)) : '—'}</span>
        </div>`).join('')}</div>`
      : '<p class="muted small">Strikes, weather damage, Kaiju attacks, foreclosures and recoveries will be recorded here.</p>'}
  </div>`;
}

export function businessScreen(state, businessId) {
  const snapshot = businessSnapshot(state, businessId);
  if (!snapshot) return '<div class="empty">Business not found.</div>';
  const { def, business, district } = snapshot;
  if (!business.unlocked) return `<div class="card"><h3>${esc(def.name)}</h3><p class="muted">This business is not open yet.</p></div>`;
  if (['destroyed', 'foreclosed'].includes(snapshot.crisisStatus)) {
    return `<div class="detail-grid crisis-lock-grid">${crisisCards(state, businessId)}${eventHistoryCard(state, { businessId, limit: 10 })}</div>`;
  }

  const lease = leaseStateOf(business);
  const leaseTone = lease.status === 'delinquent' ? 'bad' : lease.status === 'grace' ? 'warn' : 'good';
  const buyout = buyoutPriceFor(state, businessId);
  const buyoutBlocked = !business.owned && lease.status !== 'current';
  const slotCost = slotUpgradeCost(state, businessId);
  const levelCost = businessUpgradeCost(state, businessId);
  const workers = business.assignments.map((workerId) => (workerId ? state.workers[workerId] : null));

  return `
  <div class="detail-grid">
    <div class="card">
      <div class="card-head"><h3>Performance</h3>${snapshot.crisisStatus === 'strike'
        ? tag('ON STRIKE', 'bad')
        : snapshot.crisisStatus === 'delinquent'
          ? tag('DELINQUENT', 'bad')
          : tag(snapshot.operational ? 'OPERATIONAL' : 'BUILDING UP', snapshot.operational ? 'good' : '')}</div>
      <div class="stat-row">
        ${stat('Per second', `${currencyPill(snapshot.currency, snapshot.income)}`)}
        ${stat('Per minute', currencyPill(snapshot.currency, snapshot.incomePerMinute))}
        ${stat('Weekly income', currencyPill(snapshot.currency, snapshot.weeklyIncome))}
        ${stat('Weekly lease', business.owned ? 'Owned' : money(snapshot.currency, snapshot.rent))}
        ${stat('Weekly net', currencyPill(snapshot.currency, snapshot.netWeekly))}
        ${stat('Effective productivity', formatNumber(snapshot.effectiveProductivity), snapshot.boost ? `Boost ×${(1 + snapshot.boost.bonus).toFixed(1)}` : '')}
      </div>
      <div class="kv">
        <span>Level</span><strong>${business.level} <button type="button" class="btn tiny" data-action="levelBusiness" data-id="${businessId}">Upgrade · ${money(snapshot.currency, levelCost)}</button></strong>
        <span>Worker team</span><strong>+${(snapshot.workerBonus * 100).toFixed(1)}%</strong>
        <span>Stations</span><strong>${snapshot.stationsBuilt}/${snapshot.stationsTotal}</strong>
        <span>Invested</span><strong>${money(snapshot.currency, snapshot.investment)}</strong>
        <span>Earned</span><strong>${money(snapshot.currency, snapshot.history.earned)}</strong>
        <span>Leases paid</span><strong>${money(snapshot.currency, snapshot.history.leases)}</strong>
      </div>
    </div>

    ${crisisCards(state, businessId)}

    <div class="card">
      <div class="card-head"><h3>Lease</h3>${tag(lease.status.toUpperCase(), leaseTone)}</div>
      ${business.owned
        ? `<p class="muted">The building is owned outright. No weekly lease is charged.</p>
           <div class="kv"><span>Purchased</span><strong>${business.purchasedAt ? new Date(business.purchasedAt).toLocaleDateString() : '—'}</strong><span>Price paid</span><strong>${money(snapshot.currency, business.purchasePrice ?? 0)}</strong></div>`
        : `<div class="stat-row">
            ${stat('Rent per week', money(snapshot.currency, snapshot.rent))}
            ${stat('Next charge', fmtTime(snapshot.nextLeaseAt ? snapshot.nextLeaseAt - Date.now() : 0))}
            ${stat('Overdue', money(snapshot.currency, lease.overdueAmount ?? 0))}
          </div>
          ${lease.status !== 'current' ? (snapshot.crisisStatus === 'delinquent'
            ? `<p class="muted small">Delinquency stops output and accrues daily interest. Recover the lease to restore access.</p><button type="button" class="btn warn" data-action="openDelinquency" data-id="${businessId}">Recover delinquent lease</button>`
            : `<p class="muted small">Grace halves output, delinquency stops it. Your upgrades are never lost.</p><button type="button" class="btn warn" data-action="payOverdue" data-id="${businessId}">Pay overdue lease</button>`)
          : ''}
          <p class="muted small">Late payments are charged automatically from this district's currency. Tap the lease button to clear arrears.</p>`}
    </div>

    <div class="card">
      <div class="card-head"><h3>Own this building</h3>${business.owned ? tag('OWNED', 'gold') : tag(snapshot.eligibleForBuyout ? 'AVAILABLE' : `${snapshot.stationsBuilt}/6 STATIONS`)}</div>
      <p class="muted small">Buying the building removes its weekly lease forever and adds +5% output.</p>
      ${bar(snapshot.stationRatio, snapshot.stationRatio >= 0.75 ? 'gold' : '')}
      <div class="kv"><span>Requirement</span><strong>5 of 6 stations</strong><span>Buyout price</span><strong>${money(snapshot.currency, buyout.price)}</strong><span>Weekly saving</span><strong>${money(snapshot.currency, snapshot.rent)}</strong></div>
      ${buyoutBlocked ? '<p class="muted small">Settle the overdue lease before buying — a buyout never clears arrears.</p>' : ''}
      <button type="button" class="btn gold" data-action="buyBuilding" data-id="${businessId}" ${business.owned || !snapshot.eligibleForBuyout || buyoutBlocked ? 'disabled' : ''}>${business.owned ? 'Already owned' : buyoutBlocked ? 'Lease in arrears' : `Buy building — ${money(snapshot.currency, buyout.price)}`}</button>
    </div>

    <div class="card">
      <div class="card-head"><h3>Worker slots</h3><span class="muted">${workers.filter(Boolean).length}/${business.slots}</span></div>
      <div class="slot-grid">
        ${workers
          .map((worker, index) => `<div class="slot ${worker ? 'filled' : ''}">
            ${worker
              ? `<span class="slot-portrait rarity-${worker.rarity}">${worker.portrait}</span><div class="slot-info"><strong>${esc(worker.name)}</strong><small>${esc(worker.role)} · Lv ${worker.level} · +${(workerBonusValue(worker) * 100).toFixed(0)}%</small></div><button type="button" class="btn tiny ghost" data-action="unassignWorker" data-worker="${worker.id}">Remove</button>`
              : `<span class="slot-portrait empty">＋</span><div class="slot-info"><strong>Empty slot</strong><small>Assign a recruited worker</small></div><button type="button" class="btn tiny" data-action="assignMenu" data-id="${businessId}" data-slot="${index}">Assign</button>`}
          </div>`)
          .join('')}
      </div>
      <button type="button" class="btn ghost" data-action="addSlot" data-id="${businessId}" ${business.slots >= GAME.maxWorkerSlots ? 'disabled' : ''}>
        ${business.slots >= GAME.maxWorkerSlots ? 'Maximum slots' : `Add slot — ${money(snapshot.currency, slotCost)}`}
      </button>
    </div>
    ${vipBusinessCard(state, businessId)}
  </div>

  <div class="card">
    <div class="card-head"><h3>Stations</h3><span class="muted">Buy, then upgrade forever</span></div>
    <div class="panel-actions">${maxAllButton(state)}</div>
    <div class="station-table">
      ${stationRows(state, businessId)
        .map((row) => {
          const affordable = row.unlocked && canPay(state, snapshot.currency, row.cost);
          return `<div class="station-line ${row.built ? '' : 'is-locked'}">
          <span class="station-index">${row.index + 1}</span>
          <span class="station-name"><strong>${esc(row.name)}</strong><small>${row.built ? `Level ${row.level} · ${money(snapshot.currency, row.income)}/s` : row.unlocked ? 'Ready to build' : 'Requires previous station'}</small></span>
          <span class="station-bar">${bar(row.built ? Math.min(1, (row.level + 1) / 12) : 0)}</span>
          <button type="button" class="btn small ${row.built ? 'ghost' : 'primary'}" data-action="${row.built ? 'upgradeStation' : 'buyStation'}" data-id="${businessId}" data-index="${row.index}" ${affordable ? '' : 'disabled'}>
            ${row.built ? `Upgrade · ${money(snapshot.currency, row.cost)}` : `Build · ${money(snapshot.currency, row.cost)}`}
          </button>
          ${row.unlocked && !affordable ? `<div class="station-exchange">${exchangeShortcut(state, snapshot.currency)}</div>` : ''}
        </div>`;
        })
        .join('')}
    </div>
  </div>`;
}

/* --------------------------------------------------------- interior panel */

function stationMilestone(level) {
  const next = level < 25 ? 25 : level < 50 ? 50 : level < 100 ? 100 : 100;
  const previous = level >= 100 ? 100 : level >= 50 ? 50 : level >= 25 ? 25 : 1;
  return { next, previous, progress: level >= 100 ? 1 : Math.max(0, Math.min(1, (level - previous) / (next - previous))) };
}

export function interiorPanel(state, businessId, selectedIndex = 0) {
  const snapshot = businessSnapshot(state, businessId);
  if (!snapshot) return '';
  const rows = stationRows(state, businessId);
  const business = snapshot.business;
  const index = Math.max(0, Math.min(rows.length - 1, Math.floor(Number(selectedIndex) || 0)));
  const row = rows[index];
  const role = facilityRole(snapshot.def, index);
  const roles = facilityRoles(snapshot.def);
  const level = row.built ? row.level + 1 : 0;
  const milestone = stationMilestone(level);
  const worker = index < business.slots && business.assignments[index]
    ? state.workers[business.assignments[index]]
    : null;
  const slotAvailable = index < business.slots;
  const canWork = businessTakesWorkers(business);
  const canUpgrade = row.built && canPay(state, snapshot.currency, row.cost);
  const canBuild = !row.built && row.unlocked && canPay(state, snapshot.currency, row.cost);
  const showExchange = row.unlocked && !canPay(state, snapshot.currency, row.cost);
  const quote = Crisis.damageQuote(state, businessId);
  const repairAffordable = quote ? canPay(state, quote.currency, quote.payable) : false;
  const supply = supplyBonusForBusiness(state, businessId);
  const supplyBadge = supply.route && supply.info
    ? `<button type="button" class="drawer-supply-badge ${supply.info.active ? '' : 'is-paused'}" data-action="openTradeRoutes" data-route="${supply.route.id}" title="Inspect this supply-chain route">
        <span>${supply.role === 'supplier' ? 'Shipping' : 'Receiving'} ${esc(supply.info.cargo)}${supply.role === 'consumer' ? ` (+${Math.round(supply.info.bonusPct)}%)` : ''}</span>
        <small>${supply.info.active ? 'SUPPLY ACTIVE' : 'BONUS PAUSED'}</small>
      </button>`
    : '';
  const overdrive = tapOverdriveOf(business);
  const workerButton = !canWork
    ? '<span class="drawer-slot-empty">Workers unavailable while this business is closed</span>'
    : worker
      ? `<div class="drawer-worker-chip"><span class="slot-portrait rarity-${worker.rarity}">${worker.portrait}</span><span><strong>${esc(worker.name)}</strong><small>${esc(worker.role)} · Lv ${worker.level}</small></span><button type="button" class="btn tiny ghost" data-action="unassignWorker" data-worker="${worker.id}">Remove</button></div>`
      : slotAvailable
        ? `<button type="button" class="btn ghost small" data-action="assignMenu" data-id="${businessId}" data-slot="${index}">Assign worker · slot ${index + 1}</button>`
        : `<button type="button" class="btn ghost small" data-action="addSlot" data-id="${businessId}" ${business.slots >= GAME.maxWorkerSlots ? 'disabled' : ''}>${business.slots >= GAME.maxWorkerSlots ? 'No worker slot here' : `Add worker slot · ${money(snapshot.currency, slotUpgradeCost(state, businessId))}`}</button>`;

  return `<div class="interior-drawer ${quote ? 'is-hazard' : ''}">
    <div class="drawer-pipeline" aria-label="Facility pipeline">
      ${roles.map((entry) => `<span class="drawer-pipe-node ${rows[entry.index]?.built ? 'is-built' : ''} ${entry.index === index ? 'is-selected' : ''}">${entry.code}<i>${entry.icon}</i></span>`).join('<b class="drawer-pipe-line"></b>')}
    </div>
    <div class="drawer-head">
      <div class="drawer-title"><span>STATION ${role.code} · ${esc(snapshot.def.name.toUpperCase())}</span><h3>${role.icon} ${esc(role.name)}</h3><small>${row.built ? `${esc(row.name)} · Lv ${level}` : row.unlocked ? 'Blueprint ready to build' : 'Locked behind the previous station'}</small>${supplyBadge}</div>
      <div class="drawer-level-wrap">
        ${overdrive?.index === index ? '<span class="drawer-overdrive">⚡ 2×</span>' : ''}
        <span class="drawer-level">${row.built ? `Lv ${level}` : 'LOCKED'}</span>
      </div>
    </div>
    <div class="drawer-kpis">
      <div><small>OUTPUT</small><strong>${row.built ? `${money(snapshot.currency, row.income)}/s` : '—'}</strong></div>
      <div><small>FACILITY</small><strong>${snapshot.stationsBuilt}/6 online</strong></div>
      <div><small>TEAM BONUS</small><strong>+${Math.round(snapshot.workerBonus * 100)}%</strong></div>
    </div>
    <div class="drawer-milestone">
      <div class="drawer-milestone-head"><span>${row.built ? `Milestone ${milestone.next}` : 'Blueprint'}</span><strong>${row.built ? `${Math.round(milestone.progress * 100)}%` : '—'}</strong></div>
      ${bar(row.built ? milestone.progress : 0, level >= 100 ? 'gold' : '')}
      <small>${row.built ? (level >= 100 ? 'Gold-trimmed core reached' : `Next visual tier at Lv ${milestone.next}`) : 'Build this station to begin production.'}</small>
    </div>
    <div class="drawer-worker">
      <div class="drawer-label">ASSIGNED WORKER</div>
      ${workerButton}
    </div>
    ${quote ? `<div class="drawer-hazard">
      <div class="drawer-hazard-head"><span>${quote.icon ?? '⚠️'} ${esc(quote.label ?? 'Facility hazard')}</span><strong>${quote.insured ? `${Math.round(quote.coverage * 100)}% INSURED` : 'UNINSURED'}</strong></div>
      <small>Output is down ${Math.round(quote.penalty * 100)}% until repairs are paid${quote.insured ? '' : ' · no policy covers this district'}.</small>
      <button type="button" class="btn warn small" data-action="repairDamage" data-id="${businessId}">Repair for ${money(quote.currency, quote.payable)}${repairAffordable ? '' : ` · need ${money(quote.currency, Math.max(0, quote.payable - balanceOf(state, quote.currency)))} more`}</button>
    </div>` : ''}
    <div class="drawer-upgrade-head"><span>UPGRADE ${role.code}</span><small>${row.built ? `Next · ${money(snapshot.currency, row.cost)}` : row.unlocked ? `Build · ${money(snapshot.currency, row.cost)}` : 'Unlock previous station first'}</small></div>
    <div class="drawer-upgrades">
      ${row.built
        ? `<button type="button" class="btn tiny primary" data-action="upgradeStation" data-id="${businessId}" data-index="${index}" data-count="1" ${canUpgrade ? '' : 'disabled'}>1×</button>
           <button type="button" class="btn tiny ghost" data-action="upgradeStation" data-id="${businessId}" data-index="${index}" data-count="10" ${canUpgrade ? '' : 'disabled'}>10×</button>
           <button type="button" class="btn tiny gold" data-action="upgradeStation" data-id="${businessId}" data-index="${index}" data-count="max" ${canUpgrade ? '' : 'disabled'}>Max</button>`
        : `<button type="button" class="btn small primary" data-action="buyStation" data-id="${businessId}" data-index="${index}" ${canBuild ? '' : 'disabled'}>Build station ${role.code}</button>`}
    </div>
    ${showExchange ? `<div class="drawer-exchange">${exchangeShortcut(state, snapshot.currency)}</div>` : ''}
  </div>${vipBusinessCard(state, businessId)}`;
}

/* ------------------------------------------------------------ workers UI */

export function workersScreen(state, options = {}) {
  const modes = ['single', 'ten', 'premium'].map((mode) => ({ mode, offer: drawOffer(state, mode) }));
  const legendary = pityProgressFor(state, 'single');
  const premiumLegendary = pityProgressFor(state, 'premium');
  const workers = roster(state);
  const odds = oddsTable(state, 'premium');
  const filter = ['unassigned', 'assigned'].includes(options.filter) ? options.filter : 'all';
  const sort = ['level', 'output'].includes(options.sort) ? options.sort : 'rarity';
  const rarityOrder = (worker) => RARITIES.findIndex((rarity) => rarity.id === worker.rarity);
  const filtered = workers.filter((worker) => filter === 'unassigned' ? !worker.assignedTo : filter === 'assigned' ? Boolean(worker.assignedTo) : true);
  const sorted = [...filtered].sort((a, b) => {
    if (sort === 'level') return b.level - a.level || rarityOrder(b) - rarityOrder(a);
    if (sort === 'output') return workerBonusValue(b) - workerBonusValue(a) || b.level - a.level;
    return rarityOrder(b) - rarityOrder(a) || b.level - a.level;
  });
  const freeWorkers = workers.filter((worker) => !worker.assignedTo).length;
  const assignedWorkers = workers.length - freeWorkers;
  const openSlots = Object.values(state.businesses).reduce((total, business) => total + (businessTakesWorkers(business) ? business.assignments.filter((id) => !id).length : 0), 0);
  const canAutoAssign = freeWorkers > 0 && openSlots > 0;
  const autoTitle = !freeWorkers
    ? 'Every worker is already assigned'
    : !openSlots
      ? 'No open worker slots — open a business or add a slot first'
      : 'Place the strongest free workers in the highest-earning open slots';

  const drawCards = modes
    .map(({ mode, offer }) => {
      const premium = mode === 'premium';
      const disabled = !canPay(state, offer.currency, offer.cost);
      const label = mode === 'single' ? 'Single Draw' : mode === 'ten' ? '10× Draw' : 'Premium 5× Draw';
      return `<article class="draw-card ${premium ? 'is-premium' : ''}">
        <div class="draw-head"><strong>${label}</strong>${premium ? tag('BEST ODDS', 'gold') : mode === 'ten' ? tag('RARE GUARANTEED', 'good') : ''}</div>
        <p class="muted small">${premium ? '5 workers · Epic guaranteed · Gems only' : `${offer.draws} worker${offer.draws > 1 ? 's' : ''}${mode === 'ten' ? ' · at least one Rare' : ''}`}</p>
        <div class="draw-cost">${currencyPill(offer.currency, offer.cost)}</div>
        <button type="button" class="btn ${premium ? 'gem' : 'primary'}" data-action="${premium ? 'drawConfirm' : 'draw'}" data-mode="${mode}" ${disabled ? 'disabled' : ''} ${premium ? 'aria-haspopup="dialog"' : ''}>Recruit</button>
      </article>`;
    })
    .join('');

  return `
  <div class="draw-rail">${drawCards}</div>

  <div class="card">
    <div class="card-head"><h3>Pity &amp; odds</h3><span class="muted">Transparent, saved across sessions</span></div>
    <div class="pity-grid">
      <div class="pity">
        <div class="pity-head"><strong>Legendary pity</strong><span>${legendary.draws}/${legendary.hardPity}</span></div>
        ${bar(legendary.ratio, 'gold')}
        <small class="muted">Guaranteed Legendary by draw ${legendary.hardPity}. Soft pity starts at ${legendary.softStart}.</small>
      </div>
      <div class="pity">
        <div class="pity-head"><strong>Epic guarantee</strong><span>${legendary.sinceEpic}/${PITY.epicAfter}</span></div>
        ${bar(legendary.sinceEpic / PITY.epicAfter)}
        <small class="muted">At least one Epic every ${PITY.epicAfter} standard draws.</small>
      </div>
      <div class="pity">
        <div class="pity-head"><strong>Premium legendary</strong><span>${premiumLegendary.draws}/${premiumLegendary.hardPity}</span></div>
        ${bar(premiumLegendary.ratio, 'gold')}
        <small class="muted">Premium draws keep their own counter.</small>
      </div>
    </div>
    <details class="odds">
      <summary>Show premium 5× odds</summary>
      <div class="odds-table">
        ${odds.map((row) => `<div class="odds-row"><span class="swatch" style="--c:${row.color}"></span><span>${esc(row.label)}</span><strong>${row.percent.toFixed(2)}%</strong><small>+${(RARITY_BY_ID[row.id]?.bonus * 100).toFixed(0)}% output</small></div>`).join('')}
      </div>
      <p class="muted small">Standard odds: ${RARITIES.map((rarity) => `${rarity.label} ${rarity.weight}%`).join(' · ')}. Guarantees replace the lowest result, so the draw count never changes.</p>
    </details>
  </div>

  <div class="card">
    <div class="card-head roster-head">
      <h3>Roster</h3>
      <button type="button" class="btn tiny gold" data-action="autoAssignBest" ${canAutoAssign ? '' : 'disabled'} title="${esc(autoTitle)}">Auto-Assign Best</button>
    </div>
    <div class="worker-filters" role="group" aria-label="Worker filters and sort">
      <button type="button" class="worker-pill ${filter === 'all' ? 'is-active' : ''}" data-action="setWorkerFilter" data-filter="all" aria-pressed="${filter === 'all'}">All <strong>${workers.length}</strong></button>
      <button type="button" class="worker-pill ${filter === 'unassigned' ? 'is-active' : ''}" data-action="setWorkerFilter" data-filter="unassigned" aria-pressed="${filter === 'unassigned'}">Unassigned <strong>${freeWorkers}</strong></button>
      <button type="button" class="worker-pill ${filter === 'assigned' ? 'is-active' : ''}" data-action="setWorkerFilter" data-filter="assigned" aria-pressed="${filter === 'assigned'}">Assigned <strong>${assignedWorkers}</strong></button>
      <span class="worker-pill-sep" aria-hidden="true"></span>
      <span class="worker-pill-label">Sort</span>
      <button type="button" class="worker-pill ${sort === 'rarity' ? 'is-active' : ''}" data-action="setWorkerSort" data-sort="rarity" aria-pressed="${sort === 'rarity'}">Rarity</button>
      <button type="button" class="worker-pill ${sort === 'level' ? 'is-active' : ''}" data-action="setWorkerSort" data-sort="level" aria-pressed="${sort === 'level'}">Level</button>
      <button type="button" class="worker-pill ${sort === 'output' ? 'is-active' : ''}" data-action="setWorkerSort" data-sort="output" aria-pressed="${sort === 'output'}">Output %</button>
    </div>
    ${workers.length === 0
      ? '<p class="muted">No workers yet. Recruit your first team above.</p>'
      : sorted.length === 0
        ? `<p class="muted">No ${filter} workers right now.</p>`
        : `<div class="worker-grid">
          ${sorted
            .map((worker) => {
              const rarity = workerRarity(worker);
              const cost = workerLevelCost(worker);
              const maxed = worker.level >= rarity.maxLevel;
              const assigned = worker.assignedTo ? BUSINESS_BY_ID[worker.assignedTo] : null;
              const synergy = synergyForRole(worker.role);
              return `<article class="worker-card rarity-${worker.rarity}">
                <div class="worker-top">
                  <span class="portrait">${worker.portrait}</span>
                  <div class="worker-meta"><strong>${esc(worker.name)}</strong><small>${esc(worker.role)}</small>${synergy ? `<span class="worker-synergy" style="--s:${synergy.color}">Synergy: ${esc(synergy.label)}</span>` : ''}</div>
                  <span class="rarity-badge">${esc(rarity.label)}</span>
                </div>
                <div class="worker-stats">
                  <span>Lv ${worker.level}/${rarity.maxLevel}</span>
                  <span>+${(workerBonusValue(worker) * 100).toFixed(1)}% output</span>
                </div>
                ${bar(worker.level / rarity.maxLevel, 'gold')}
                <div class="worker-foot">
                  <span class="muted small">${assigned ? `At ${esc(assigned.name)}` : 'Unassigned'}</span>
                  <div class="worker-buttons">
                    ${assigned
                      ? `<button type="button" class="btn tiny ghost" data-action="unassignWorker" data-worker="${worker.id}">Remove</button>`
                      : `<button type="button" class="btn tiny ghost" data-action="workerAssignMenu" data-worker="${worker.id}">Assign</button>`}
                    <button type="button" class="btn tiny ${maxed ? 'ghost' : 'primary'}" data-action="levelWorker" data-worker="${worker.id}" ${maxed || state.fragments < cost ? 'disabled' : ''}>
                      ${maxed ? 'Max' : `Level · ${cost}◆`}
                    </button>
                  </div>
                </div>
              </article>`;
            })
            .join('')}
        </div>`}
  </div>

  <div class="card">
    <div class="card-head"><h3>Recent draws</h3><span class="muted">Last ${state.drawHistory.length}</span></div>
    ${state.drawHistory.length === 0
      ? '<p class="muted small">Your draw history will appear here.</p>'
      : `<div class="history">${[...state.drawHistory].reverse().slice(0, 6).map((entry) => `<div class="history-row"><span>${new Date(entry.at).toLocaleTimeString()}</span><span>${esc(entry.mode)}</span><span>${entry.results.map((result) => `<i class="dot rarity-${result.rarity}" title="${esc(result.rarity)}"></i>`).join('')}</span><strong>${money(entry.currency, entry.cost)}</strong></div>`).join('')}</div>`}
  </div>`;
}

/* ------------------------------------------------------- city management */

export function cityManagementScreen(state) {
  const scavenger = MapMech.scavengerProgress(state);
  const scavengerNote = `<div class="panel-note">🔍 Scavenger set <strong>${scavenger.found}/${scavenger.required}</strong> — ${scavenger.completed
    ? `complete, granting <strong>+${Math.round(scavenger.bonusPct * 100)}% permanent prestige bonus</strong>.`
    : `finish it for a permanent +${Math.round(scavenger.bonusPct * 100)}% prestige bonus.`}</div>`;
  return `<div class="crisis-overview">${eventHistoryCard(state, { limit: 8 })}</div>
  ${scavengerNote}
  <div class="district-cards">
    ${DISTRICTS.map((district) => {
      const info = districtUnlockInfo(state, district.id);
      const unlocked = Boolean(state.districts[district.id]?.unlocked);
      const summary = districtSummary(state, district.id);
      return `<article class="district-card ${unlocked ? 'is-open' : 'is-locked'}" style="--c:${district.theme.accent}">
        <div class="dc-head">
          <div><strong>${esc(district.name)}</strong><small>${esc(district.tagline)}</small>
            ${unlocked ? `<span class="terrain-badge">${esc(MapMech.terrainBadge(MapMech.districtTerrainForCityId(state.world?.activeCityId, district.id)))}</span>` : ''}
            ${unlocked && MapMech.districtConnected(state, state.world?.activeCityId, district.id) ? `<span class="terrain-badge is-linked" title="Transit synergy active"><span class="link-glow" aria-hidden="true">🔗</span> Linked</span>` : ''}
          </div>
          ${unlocked ? tag('UNLOCKED', 'good') : tag('LOCKED')}
        </div>
        <p class="muted small">${esc(district.description)}</p>
        <div class="dc-meta">
          <span>${CURRENCIES[district.currency].symbol} ${esc(CURRENCIES[district.currency].name)}</span>
          <span>${district.businessCount} businesses</span>
          <span>${unlocked ? `${summary.operational} operational` : money(district.unlockCurrency, district.unlockCost)}</span>
        </div>
        ${unlocked
          ? `<div class="stat-row">${stat('Income', `${currencyPill(district.currency, summary.income)}/s`)}${stat('Open', `${summary.unlocked}/${summary.businesses}`)}${stat('Owned', `${summary.owned}`)}</div>
             <button type="button" class="btn ghost" data-action="focusDistrict" data-id="${district.id}">Open on map</button>`
          : `<div class="checks">
              ${info.checks.map((check) => `<div class="check ${check.met ? 'met' : ''}"><span class="check-mark">${check.met ? '✓' : '•'}</span><span>${esc(check.label)}</span><strong>${check.format(check.actual)} / ${check.format(check.required)}</strong></div>`).join('')}
            </div>
            <button type="button" class="btn primary" data-action="unlockDistrict" data-id="${district.id}" ${info.canUnlock ? '' : 'disabled'}>Unlock — ${money(district.unlockCurrency, district.unlockCost)}</button>`}
      </article>`;
    }).join('')}
  </div>`;
}

/* --------------------------------------------------------------- finance */

function financeCurrencyOrder(state) {
  const currencies = unlockedCurrencies(state);
  return [...currencies.filter((currency) => currency !== 'gems'), ...(currencies.includes('gems') ? ['gems'] : [])];
}

function financeContext(state, requestedCurrency) {
  const currencies = unlockedCurrencies(state);
  const active = DISTRICT_BY_ID[state.currentDistrictId] ?? DISTRICTS[0];
  const valid = requestedCurrency && currencies.includes(requestedCurrency) ? requestedCurrency : null;
  const district = valid ? DISTRICTS.find((entry) => entry.currency === valid) ?? null : active;
  return { district, currency: district ? district.currency : valid ?? active.currency };
}

export function financeBarRatio(income, maxIncome) {
  if (!(income > 0) || !(maxIncome > 0)) return 0;
  const maxLog = Math.log10(1 + maxIncome);
  if (!(maxLog > 0)) return 0;
  return Math.max(0.05, Math.min(1, Math.log10(1 + income) / maxLog));
}

function financeData(state, requestedCurrency) {
  const context = financeContext(state, requestedCurrency);
  const summary = context.district ? districtSummary(state, context.district.id) : { income: incomeForCurrency(state, context.currency), rent: 0 };
  const income = context.district ? summary.income : incomeForCurrency(state, context.currency);
  const rent = context.district ? summary.rent : 0;
  const totalWeekly = income * (GAME.weekMs / 1000);
  let ownedBusinesses = 0;
  let leasePaid = 0;
  let invested = 0;

  const districts = DISTRICTS.filter((district) => state.districts[district.id]?.unlocked).map((district) => ({
    district,
    summary: districtSummary(state, district.id),
  }));
  const maxIncome = Math.max(0, ...districts.map((entry) => entry.summary.income));

  const rows = Object.values(state.businesses)
    .filter((business) => business.unlocked)
    .map((business) => {
      const snapshot = businessSnapshot(state, business.id);
      leasePaid += business.history.leases;
      invested += business.history.invested;
      if (business.owned) ownedBusinesses += 1;
      return snapshot;
    })
    .sort((a, b) => b.income - a.income);

  const open = rows.length;
  const next = DISTRICTS.find((district) => !state.districts[district.id]?.unlocked);
  const nextInfo = next ? districtUnlockInfo(state, next.id) : null;
  const incomePerHour = income * 3600;
  const walletValue = CURRENCY_ORDER.reduce((sum, id) => sum + balanceOf(state, id) * (CURRENCIES[id]?.worth ?? 1), 0);
  const empireValue = invested + walletValue;
  const troubled = rows.filter((row) => row.leaseStatus === 'grace' || row.leaseStatus === 'delinquent');
  const perCurrency = financeCurrencyOrder(state).map((currency) => ({ currency, rate: incomeForCurrency(state, currency) }));
  const districtRows = districts.map((entry) => ({
    ...entry,
    ratio: financeBarRatio(entry.summary.income, maxIncome),
  }));

  return {
    context: context.district,
    currency: context.currency,
    meta: CURRENCIES[context.currency] ?? CURRENCIES.cash,
    title: context.district ? `${context.district.name} Snapshot` : 'Premium Currency Snapshot',
    contextName: context.district?.name ?? 'Premium Currency',
    income,
    rent,
    totalWeekly,
    perCurrency,
    districts: districtRows,
    rows,
    upcoming: rows.filter((row) => !row.owned).slice(0, 8),
    open,
    ownedBusinesses,
    leasePaid,
    invested,
    incomePerHour,
    empireValue,
    troubled,
    next,
    nextInfo,
  };
}

function financeMoney(currency, amount, key = '') {
  const meta = CURRENCIES[currency] ?? CURRENCIES.cash;
  return `<span class="money" style="--c:${meta.color}"><i>${meta.symbol}</i><span${key ? ` data-finance-value="${key}"` : ''}>${formatNumber(amount)}</span></span>`;
}

function financeNumber(amount, key) {
  return `<span data-finance-value="${key}">${formatNumber(amount)}</span>`;
}

function financeStat(label, value, hint = '') {
  return `<div class="stat"><span>${esc(label)}</span><strong>${value}</strong>${hint ? `<small>${esc(hint)}</small>` : ''}</div>`;
}

/** Structure that only changes on real roster/lease events, not live income. */
export function financeStructure(state, requestedCurrency) {
  const data = financeData(state, requestedCurrency);
  return [
    data.currency,
    data.perCurrency.map((entry) => entry.currency).join(','),
    data.districts.map((entry) => entry.district.id).join(','),
    data.rows.map((row) => `${row.id}:${row.owned ? 1 : 0}:${row.leaseStatus}:${row.stationsBuilt}`).join(','),
    data.upcoming.map((row) => `${row.id}:${row.nextLeaseAt ?? 0}`).join(','),
    data.troubled.map((row) => `${row.id}:${row.leaseStatus}`).join(','),
    data.next?.id ?? '',
  ].join('|');
}

export function financeSubtitle(state, requestedCurrency) {
  const data = financeData(state, requestedCurrency);
  return `${formatNumber(data.income)} ${data.meta.name}/s in ${data.context?.name ?? 'the empire'}`;
}

function financeValues(data, state) {
  const values = new Map([
    ['summary-income', formatNumber(data.income)],
    ['summary-weekly', formatNumber(data.totalWeekly)],
    ['summary-leases', formatNumber(data.rent)],
    ['summary-net', formatNumber(data.totalWeekly - data.rent)],
    ['summary-owned', `${data.ownedBusinesses}/${data.open}`],
    ['summary-invested', formatNumber(data.invested)],
    ['summary-paid', formatNumber(data.leasePaid)],
    ['summary-hour', formatNumber(data.incomePerHour)],
    ['summary-empire', formatNumber(data.empireValue)],
    ['summary-offline', formatNumber(state?.stats?.totalOffline ?? 0)],
    ['ownership-percent', `${data.open ? Math.round((data.ownedBusinesses / data.open) * 100) : 0}%`],
    ['ownership-count', `${data.ownedBusinesses} of ${data.open}`],
  ]);
  for (const { currency, rate } of data.perCurrency) values.set(`currency-rate:${currency}`, formatNumber(rate));
  for (const { district, summary } of data.districts) {
    values.set(`district-income:${district.id}`, formatNumber(summary.income));
    values.set(`district-lease:${district.id}`, formatNumber(summary.rent));
  }
  for (const row of data.rows) {
    values.set(`biz-income:${row.id}`, formatNumber(row.income));
    values.set(`biz-weekly:${row.id}`, formatNumber(row.weeklyIncome));
    values.set(`biz-lease:${row.id}`, formatNumber(row.rent));
    values.set(`biz-net:${row.id}`, formatNumber(row.netWeekly));
    values.set(`biz-stations:${row.id}`, `${row.stationsBuilt}/6`);
  }
  for (const row of data.upcoming) {
    values.set(`upcoming-rent:${row.id}`, formatNumber(row.rent));
    values.set(`upcoming-time:${row.id}`, fmtTime(row.nextLeaseAt ? row.nextLeaseAt - Date.now() : 0));
  }
  for (const row of data.troubled) values.set(`health-rent:${row.id}`, formatNumber(row.rent));
  return values;
}

/**
 * Patch the live Finance sheet in place. The shell is only rebuilt when
 * `financeStructure` changes, so tables and the currency strip keep their
 * horizontal and vertical scroll positions while the player reads them.
 */
export function updateFinance(state, requestedCurrency) {
  const root = document.getElementById('finance-body')?.querySelector('[data-finance-screen]');
  if (!root) return false;
  const data = financeData(state, requestedCurrency);
  const values = financeValues(data, state);

  for (const node of root.querySelectorAll('[data-finance-value]')) {
    const next = values.get(node.dataset.financeValue);
    if (next !== undefined && node.textContent !== next) node.textContent = next;
  }
  for (const bar of root.querySelectorAll('[data-finance-bar]')) {
    const [kind, id] = String(bar.dataset.financeBar).split(':');
    const entry = kind === 'district' ? data.districts.find((row) => row.district.id === id) : null;
    if (entry) bar.style.width = `${entry.ratio * 100}%`;
  }
  const ring = root.querySelector('[data-finance-ring]');
  if (ring) ring.style.setProperty('--value', data.open ? (data.ownedBusinesses / data.open) * 100 : 0);
  return true;
}

export function financeScreen(state, options = {}) {
  const data = financeData(state, options.currency);
  const currentRatio = data.open ? (data.ownedBusinesses / data.open) * 100 : 0;

  return `<div class="finance-screen" data-finance-screen>
  <div class="finance-snapshot-head">
    <div><span class="eyebrow">SNAPSHOT</span><h3>${esc(data.title)}</h3></div>
    <span class="finance-context-pill" style="--c:${data.meta.color}"><i>${data.meta.symbol}</i>${esc(data.meta.name)}</span>
  </div>

  <div class="kpi-grid">
    ${financeStat('Income / second', financeMoney(data.currency, data.income, 'summary-income'), data.contextName)}
    ${financeStat('Weekly income', financeMoney(data.currency, data.totalWeekly, 'summary-weekly'), 'gross')}
    ${financeStat('Weekly leases', financeMoney(data.currency, data.rent, 'summary-leases'))}
    ${financeStat('Net weekly', financeMoney(data.currency, data.totalWeekly - data.rent, 'summary-net'))}
    ${financeStat('Buildings owned', `<span data-finance-value="summary-owned">${data.ownedBusinesses}/${data.open}</span>`)}
    ${financeStat('Total invested', financeNumber(data.invested, 'summary-invested'))}
    ${financeStat('Leases paid', financeNumber(data.leasePaid, 'summary-paid'))}
    ${financeStat('Income / hour', financeMoney(data.currency, data.incomePerHour, 'summary-hour'))}
    ${financeStat('Empire value', financeNumber(data.empireValue, 'summary-empire'), 'invested + cash value')}
    ${financeStat('Offline earned', financeNumber(state.stats.totalOffline, 'summary-offline'))}
  </div>

  <div class="finance-grid">
    <div class="card">
      <div class="card-head"><h3>Income by currency</h3><span class="muted">Tap to switch snapshot</span></div>
      <div class="currency-table">
        ${data.perCurrency.map(({ currency, rate }) => `<button type="button" class="currency-row finance-currency-row ${currency === data.currency ? 'is-active' : ''}" data-action="financeCurrency" data-currency="${currency}" aria-pressed="${currency === data.currency}" style="--c:${CURRENCIES[currency].color}">
          <span class="money" style="--c:${CURRENCIES[currency].color}"><i>${CURRENCIES[currency].symbol}</i>${esc(CURRENCIES[currency].name)}</span>
          ${currency === 'gems' ? '<span class="premium-tag">Premium Currency</span>' : ''}
          <strong><span data-finance-value="currency-rate:${currency}">${formatNumber(rate)}</span><small>/s</small></strong>
        </button>`).join('') || '<p class="muted small">Open a business to start earning.</p>'}
      </div>
      <p class="muted small finance-note">Premium Gems sit below the passive district currencies. Tap a row to make its district the snapshot above.</p>
    </div>

    <div class="card">
      <div class="card-head"><h3>Income by district</h3><span class="muted">Tap to open</span></div>
      <div class="district-bars">
        ${data.districts.map(({ district, summary, ratio }) => `<button type="button" class="dbar ${district.currency === data.currency ? 'is-active' : ''}" data-action="focusDistrict" data-id="${district.id}" style="--c:${district.theme.accent}">
          <span class="dbar-main">
            <span class="dbar-label">${esc(district.name.replace(' District', ''))}</span>
            <span class="dbar-track"><i data-finance-bar="district:${district.id}" style="width:${ratio * 100}%;--c:${district.theme.accent}"></i></span>
            <strong>${financeMoney(district.currency, summary.income, `district-income:${district.id}`)}<small>/s</small></strong>
          </span>
          <span class="dbar-lease">Lease ${financeMoney(district.currency, summary.rent, `district-lease:${district.id}`)}<span>/week</span></span>
        </button>`).join('')}
      </div>
      ${data.nextInfo ? `<p class="muted small">Next: ${esc(data.next.name)} — ${data.nextInfo.checks.filter((check) => check.met).length}/${data.nextInfo.checks.length} requirements met.</p>` : ''}
      <p class="muted small finance-note">Bars use a log scale, so early districts stay readable next to the top earner.</p>
    </div>

    <div class="card wide">
      <div class="card-head"><h3>Business ledger</h3><span class="muted">${data.rows.length} open</span></div>
      <div class="table-wrap" data-scroll-key="finance-ledger">
        <table class="ledger">
          <thead><tr><th>Business</th><th>Income/s</th><th>Weekly</th><th>Lease</th><th>Net</th><th>Stations</th><th></th></tr></thead>
          <tbody>
            ${data.rows.map((row) => `<tr>
              <td><span class="row-icon small" style="--c:${row.def.color}">${row.def.icon}</span> ${esc(row.def.name)} ${row.owned ? '★' : ''}</td>
              <td>${financeMoney(row.currency, row.income, `biz-income:${row.id}`)}</td>
              <td>${financeMoney(row.currency, row.weeklyIncome, `biz-weekly:${row.id}`)}</td>
              <td>${row.owned ? '—' : financeMoney(row.currency, row.rent, `biz-lease:${row.id}`)}</td>
              <td class="${row.netWeekly >= 0 ? 'pos' : 'neg'}">${financeMoney(row.currency, row.netWeekly, `biz-net:${row.id}`)}</td>
              <td><span data-finance-value="biz-stations:${row.id}">${row.stationsBuilt}/6</span></td>
              <td><button type="button" class="btn tiny ghost" data-action="openBusiness" data-id="${row.id}">View</button></td>
            </tr>`).join('') || '<tr><td colspan="7" class="muted">No income yet.</td></tr>'}
          </tbody>
        </table>
      </div>
    </div>

    <div class="card">
      <div class="card-head"><h3>Upcoming charges</h3><span class="muted">Auto-paid weekly</span></div>
      <div class="upcoming">
        ${data.upcoming.map((row) => `<div class="upcoming-row"><span>${esc(row.def.name)}</span><strong>${financeMoney(row.currency, row.rent, `upcoming-rent:${row.id}`)}</strong><small data-finance-value="upcoming-time:${row.id}">${fmtTime(row.nextLeaseAt ? row.nextLeaseAt - Date.now() : 0)}</small></div>`).join('') || '<p class="muted small">No leased buildings.</p>'}
      </div>
    </div>

    <div class="card">
      <div class="card-head"><h3>Lease health</h3><span class="muted">${data.troubled.length ? `${data.troubled.length} need attention` : 'all current'}</span></div>
      ${data.troubled.length
        ? data.troubled.map((row) => `<div class="upcoming-row"><span>${esc(row.def.name)}</span>${tag(row.leaseStatus === 'delinquent' ? 'DELINQUENT' : 'GRACE', row.leaseStatus === 'delinquent' ? 'bad' : 'warn')}<button type="button" class="btn tiny warn" data-action="payOverdue" data-id="${row.id}">Pay ${financeMoney(row.currency, row.rent, `health-rent:${row.id}`)}</button></div>`).join('')
        : '<p class="muted small">No overdue rent. Grace halves output and delinquency suspends it, so this is where a struggling empire shows up.</p>'}
    </div>

    <div class="card">
      <div class="card-head"><h3>Ownership</h3><span class="muted">Rent-free buildings</span></div>
      <div class="ownership-ring" data-finance-ring style="--value:${currentRatio}">
        <div class="ring"><span data-finance-value="ownership-percent">${data.open ? Math.round(currentRatio) : 0}%</span></div>
        <div><strong data-finance-value="ownership-count">${data.ownedBusinesses} of ${data.open}</strong><small>owned outright</small><p class="muted small">Buying removes weekly rent and adds a 5% output bonus.</p></div>
      </div>
    </div>
  </div>
</div>`;
}

/* ----------------------------------------------------------------- store */

function storePrimaryTabs(section) {
  const tabs = [
    { id: 'gems', icon: '❖', label: 'Gems' },
    { id: 'currencies', icon: '▦', label: 'Currencies' },
    { id: 'services', icon: '🛰', label: 'Services' },
    { id: 'vip', icon: '👑', label: 'VIP' },
  ];
  return `<div class="store-primary" role="tablist" aria-label="Store sections">
    ${tabs.map((tab) => `<button type="button" role="tab" aria-selected="${tab.id === section}" class="store-primary-tab ${tab.id === section ? 'is-active' : ''} ${tab.id === 'vip' ? 'is-vip' : ''}" data-action="storeSection" data-id="${tab.id}"><span>${tab.icon}</span>${tab.label}</button>`).join('')}
  </div>`;
}

function currencyExchangeCard(state, category) {
  const target = category.currency;
  if (target === 'cash') {
    return `<article class="exchange-card exchange-base">
      <div class="exchange-head">
        <div><span>INTER-DISTRICT EXCHANGE</span><h3>Founder's Cash → Gold</h3></div>
        ${tag('BASE CURRENCY', 'gold')}
      </div>
      <p class="exchange-base-note">Founder's Cash is the base currency — select Gold or higher to convert upward.</p>
    </article>`;
  }

  const districtId = EXCHANGE_DISTRICTS[target];
  const district = districtId ? DISTRICT_BY_ID[districtId] : null;
  const targetMeta = CURRENCIES[target] ?? CURRENCIES.gold;
  const source = exchangeSource(target);
  const sourceMeta = source ? CURRENCIES[source] ?? CURRENCIES.cash : CURRENCIES.cash;
  const header = (title, body = '') => `<div class="exchange-head">
    <div><span>INTER-DISTRICT EXCHANGE</span><h3>${esc(title)}</h3></div>
    ${body}
  </div>`;

  if (!district) {
    return `<article class="exchange-card">${header('Currency exchange')}<p class="muted small">This currency is not part of the upward exchange ladder.</p></article>`;
  }
  if (!state.districts?.[district.id]?.unlocked) {
    return `<article class="exchange-card is-locked">${header(`${sourceMeta.name} → ${targetMeta.name}`, tag('LOCKED', 'warn'))}
      <p class="muted small">🔒 ${esc(district.name)} is not unlocked. Unlock it to exchange upward.</p>
    </article>`;
  }

  const quote = exchangeQuote(state, target);
  if (!quote.ok) {
    return `<article class="exchange-card is-disabled">${header(`${sourceMeta.name} → ${targetMeta.name}`, tag('PAUSED', 'warn'))}
      <p class="muted small">${quote.reason === 'exchange-disabled' ? 'The live game config has paused currency exchange.' : 'This exchange is unavailable right now.'}</p>
    </article>`;
  }

  const exact = (value) => Math.round(value).toLocaleString('en-US');
  const disabled = quote.atCap || !quote.canAfford;
  const payoutTag = quote.kind === 'seed' ? 'Starter Seed' : `+${formatNumber(quote.targetMinutes)}m Production`;
  const cap = quote.atCap ? 'DAILY CAP' : `${quote.tradesUsed}/${quote.dailyCap} TODAY`;

  return `<article class="exchange-card" style="--c:${targetMeta.color}">
    ${header(`${sourceMeta.name} → ${targetMeta.name}`, tag(cap, quote.atCap ? 'warn' : 'gold'))}
    <div class="exchange-route">
      <div class="exchange-side" style="--c:${sourceMeta.color}">
        <small>FROM</small>
        <strong>${sourceMeta.symbol} ${esc(sourceMeta.name)}</strong>
        <span>${formatNumber(quote.sourceBalance)} available</span>
      </div>
      <span class="exchange-arrow">→</span>
      <div class="exchange-side" style="--c:${targetMeta.color}">
        <small>TO</small>
        <strong>${targetMeta.symbol} ${esc(targetMeta.name)}</strong>
        <span>${formatNumber(quote.targetBalance)} available</span>
      </div>
    </div>
    <div class="exchange-quote">
      <div><small>YOU PAY</small><strong title="${exact(quote.cost)} ${esc(sourceMeta.name)}">${money(quote.source, quote.cost)}</strong></div>
      <div class="exchange-receive"><small>YOU RECEIVE</small><strong title="${exact(quote.payout)} ${esc(targetMeta.name)}">${money(quote.target, quote.payout)}</strong><span class="exchange-tag ${quote.kind === 'seed' ? 'is-seed' : ''}">${esc(payoutTag)}</span></div>
    </div>
    <div class="exchange-status">
      <span>Trade ${quote.tradesUsed}/${quote.dailyCap} today • Resets at 00:00 UTC</span>
      ${quote.atCap ? '<strong>Limit reached</strong>' : quote.canAfford ? '<strong>Ready</strong>' : `<strong>Need ${money(quote.source, Math.max(0, quote.cost - quote.sourceBalance))} more</strong>`}
    </div>
    <button type="button" class="btn gold exchange-convert" data-action="exchangeCurrency" data-target="${target}" ${disabled ? 'disabled' : ''}>
      Convert ${sourceMeta.name} → ${targetMeta.name}
    </button>
    <p class="exchange-note">${quote.kind === 'seed' ? `This district has no production yet, so the payout is the ${esc(formatNumber(starterSeedFloor(target)))} ${esc(targetMeta.name)} Starter Seed.` : `Cost is ${formatNumber(quote.config.sourceMinutes)} minutes of ${sourceMeta.name} gross income; payout is ${formatNumber(quote.config.targetMinutes)} minutes of ${targetMeta.name} production. Each trade today raises the price ${formatNumber(quote.config.costEscalation, 2)}×.`}</p>
  </article>`;
}

export function storeScreen(state, view = 'gems', categoryId = 'cash', pendingId = null) {
  const isSection = ['gems', 'currencies', 'services', 'vip'].includes(view);
  const section = isSection ? view : 'currencies';
  if (section === 'vip') return `${storePrimaryTabs('vip')}${storeVipScreen(state)}`;
  if (section === 'services') return `${storePrimaryTabs('services')}${storeServicesScreen(state)}`;
  // Backwards compatible with the old (state, categoryId, pendingId) call.
  const activeCategory = isSection ? (section === 'gems' ? 'gems' : categoryId || 'cash') : view || 'cash';
  const pending = isSection ? pendingId : categoryId;
  const category = storeCategory(activeCategory);
  const packages = storePackages(category.id);
  const meta = CURRENCIES[category.currency] ?? CURRENCIES.gems;
  const balance = storeBalance(state, category.currency);
  const gems = storeBalance(state, 'gems');
  const district = category.districtId ? DISTRICT_BY_ID[category.districtId] : null;
  const locked = Boolean(district && !state.districts[district.id]?.unlocked);
  const exact = (value) => Math.round(value).toLocaleString('en-US');
  const compact = (value) => formatNumber(value);

  return `
  ${storePrimaryTabs(section)}

  <div class="store-top">
    <div class="store-wallet is-gems">
      <span class="store-wallet-icon">${CURRENCIES.gems.symbol}</span>
      <div><small>Gems balance</small><strong class="store-wallet-value" title="${exact(gems)} Gems">${compact(gems)}</strong></div>
    </div>
    ${category.currency === 'gems' ? '' : `<div class="store-wallet" style="--c:${meta.color}">
      <span class="store-wallet-icon">${meta.symbol}</span>
      <div><small>${esc(meta.name)} balance</small><strong class="store-wallet-value" title="${exact(balance)} ${esc(meta.name)}">${compact(balance)}</strong></div>
    </div>`}
    <div class="store-preview-badge"><strong>PREVIEW ONLY</strong><small>No payment provider connected</small></div>
  </div>

  ${section === 'currencies' ? `<div class="store-tabs" role="tablist" aria-label="Game currencies">
    ${STORE_CATEGORIES.filter((entry) => entry.id !== 'gems').map((entry) => {
      const icon = CURRENCIES[entry.currency] ?? CURRENCIES.cash;
      const active = entry.id === category.id;
      return `<button type="button" role="tab" aria-selected="${active}" class="store-tab ${active ? 'is-active' : ''}" data-action="storeCategory" data-id="${entry.id}" style="--c:${icon.color}"><span>${icon.symbol}</span>${esc(entry.short)}</button>`;
    }).join('')}
  </div>
  ${currencyExchangeCard(state, category)}` : ''}

  <div class="store-context">
    <div>
      <strong>${esc(category.name)} packages</strong>
      <small>${district ? `${esc(district.name)} · paid in ${esc(meta.name)}` : 'Premium currency for the whole city'}</small>
    </div>
    ${locked ? `<span class="tag warn">🔒 ${esc(district.name)} locked</span>` : ''}
  </div>

  <div class="store-grid">
    ${packages.map((entry) => {
      const total = packageTotal(entry);
      const isPending = pending === entry.id;
      const unavailable = !entry.available;
      const cardLocked = storeDistrictLocked(state, entry);
      return `<article class="store-card tier-${entry.tier} ${entry.featured ? 'is-featured' : ''} ${cardLocked ? 'is-locked' : ''}" style="--c:${meta.color}">
        <div class="store-card-badges">
          ${entry.featured ? '<span class="store-ribbon">FEATURED</span>' : ''}
          <span class="store-tier">${esc(storeTierLabel(entry))}</span>
        </div>
        <div class="store-art">
          <span class="store-art-symbol">${meta.symbol}</span>
          ${entry.bonus > 0 ? `<span class="store-art-bonus">+${exact(entry.bonus)}</span>` : ''}
        </div>
        <div class="store-card-title"><h3>${esc(entry.name)}</h3><span>${esc(meta.name)}</span></div>
        <div class="store-amount"><strong>${exact(total)}</strong><small>${esc(meta.name)} total</small></div>
        <div class="store-breakdown">${entry.bonus > 0 ? `${exact(entry.base)} base + ${exact(entry.bonus)} bonus` : `${exact(entry.base)} base · no bonus`}</div>
        <div class="store-price"><strong>${esc(storePriceLabel(entry))}</strong><small>price</small></div>
        <button type="button" class="btn ${entry.featured ? 'gold' : 'primary'} store-buy ${isPending ? 'is-pending' : ''}" data-action="buyStorePackage" data-id="${entry.id}" ${unavailable || isPending ? 'disabled' : ''}>
          ${unavailable ? 'Unavailable' : isPending ? 'Purchasing…' : `Buy ${esc(storePriceLabel(entry))}`}
        </button>
        ${cardLocked ? `<p class="store-lock">🔒 ${esc(district.name)} is not unlocked — browsing only.</p>` : ''}
      </article>`;
    }).join('')}
  </div>

  <div class="panel-actions store-restore">
    <button type="button" class="btn ghost tiny" data-action="restorePurchases">Restore purchases</button>
  </div>

  <p class="store-legal">Beta storefront · prices are placeholders until the Play listing is live · purchases are simulated, never charge money, and credit their package total so the reward path can be tested. Currency exchange converts upward only, once per target tier per UTC day at the tuned cap, and never converts Gems.</p>`;
}

/* --------------------------------------------------------- services */

/** Recurring Gem service and the city-funded insurance pointer. */
export function storeServicesScreen(state) {
  const quote = sirensQuote(state);
  const exact = (value) => Math.round(value).toLocaleString('en-US');
  return `
  <div class="store-context">
    <div><strong>Incident services</strong><small>Warnings, repairs and city cover</small></div>
    <span class="tag gold">RECURRING</span>
  </div>
  <div class="store-grid">
    <article class="store-card tier-premium is-featured" style="--c:#7f9cf5">
      <div class="store-card-badges">
        <span class="store-ribbon">${quote.active ? 'ACTIVE' : 'SUBSCRIPTION'}</span>
        <span class="store-tier">${quote.unlocked ? 'Prestige unlocked' : `Prestige ${quote.prestigeRequirement} required`}</span>
      </div>
      <div class="store-art"><span class="store-art-symbol">🛰</span></div>
      <div class="store-card-title"><h3>Sirens</h3><span>Incident early warning</span></div>
      <div class="store-amount"><strong>${exact(quote.gems)}</strong><small>Gems · ${quote.durationDays} in-game days</small></div>
      <div class="store-breakdown">Warns of the next storm or Kaiju and allows district reinforcements. It lapses and must be renewed.</div>
      <button type="button" class="btn ${quote.canBuy ? 'primary' : 'ghost'} store-buy" data-action="buySirens" ${quote.canBuy ? '' : 'disabled'}>
        ${!quote.unlocked ? `Unlocks at Prestige ${quote.prestigeRequirement}` : quote.canBuy ? (quote.active ? 'Extend subscription' : 'Buy subscription') : 'Not enough Gems'}
      </button>
      ${quote.active ? `<p class="muted small">Active · ${fmtTime(quote.remainingMs)} left</p>` : ''}
    </article>
    <article class="store-card tier-popular">
      <div class="store-card-badges"><span class="store-tier">PER CITY</span></div>
      <div class="store-art"><span class="store-art-symbol">🛡</span></div>
      <div class="store-card-title"><h3>Incident insurance</h3><span>Repair cover</span></div>
      <div class="store-amount"><strong>50–65%</strong><small>of repair bills covered</small></div>
      <div class="store-breakdown">Bought per district with that district's own currency in the Incident desk. A policy scales with the district's repair costs and lasts 9 or 30 in-game days.</div>
      <button type="button" class="btn primary store-buy" data-action="openIncidentDesk" data-id="${state.world?.activeCityId ?? ''}">Open Incident Desk</button>
    </article>
  </div>
  <p class="store-legal">Sirens are a recurring Gem subscription gated behind Prestige ${quote.prestigeRequirement}. Insurance is paid per district in that district's own currency, so it scales with the district cost it covers.</p>`;
}

/* -------------------------------------------------------------- VIP */

export function storeVipScreen(state) {
  const entitlement = vipEntitlement(state);
  const unlocked = entitlement.active;
  const testing = entitlement.testing;
  const gems = balanceOf(state, 'gems');
  const exact = (value) => Math.round(value).toLocaleString('en-US');
  const environment = state?.perks?.environment ?? 'auto';
  const cityTheme = state?.perks?.theme ?? 'standard';
  // The founder perks use the same check as the rest of the game, so the
  // local test toggle previews every one of them.
  const founder = hasLifetimeVip(state);
  // Read live from GAME: a `game_config` edit lands here on the next refresh.
  const lifetimeHours = Math.max(1, Math.round(GAME.lifetimeOfflineCapMs / 3_600_000));
  const standardLabel = GAME.offlineCapMs >= 3_600_000
    ? `${Math.round(GAME.offlineCapMs / 3_600_000)}h`
    : `${Math.max(1, Math.round(GAME.offlineCapMs / 60_000))} min`;

  const hero = `<section class="vip-hero ${unlocked ? 'is-unlocked' : ''}">
    <div class="vip-emblem">👑</div>
    <div class="vip-copy">
      <span class="vip-kicker">MEGA CITY VIP</span>
      <h3>${esc(VIP.subtitle)}</h3>
      <p>${esc(VIP.pitch)}</p>
      <div class="vip-badges">
        ${unlocked ? tag('ACTIVE', 'gold') : tag('LOCKED', 'warn')}
        ${entitlement.lifetime ? tag('FOUNDER LIFETIME', '') : entitlement.pass ? tag(`${fmtTime(entitlement.remainingMs)} LEFT`, 'gold') : ''}
        ${testing ? tag('FOUNDER TEST MODE', 'warn') : ''}
      </div>
      <ul class="vip-benefits">${VIP.benefits.map((benefit) => `<li>${esc(benefit)}</li>`).join('')}</ul>
    </div>
    <div class="vip-buybox">
      <span class="vip-price">${esc(VIP.price)}</span>
      <small>${VIP.passDays}-day pass</small>
      <button type="button" class="btn ${entitlement.lifetime ? 'ghost' : 'gold'}" data-action="buyVip" ${entitlement.lifetime ? 'disabled' : ''}>${entitlement.lifetime ? 'Lifetime active' : entitlement.pass ? 'Renew pass' : 'Buy pass'}</button>
      <button type="button" class="btn ghost tiny" data-action="buyVipLifetime" ${entitlement.lifetime ? 'disabled' : ''}>Lifetime Founder · ${esc(VIP.lifetimePrice)}</button>
      <button type="button" class="btn ghost tiny" data-action="toggleVipTesting">${testing ? 'Deactivate Founder test' : 'Activate Founder test'}</button>
    </div>
  </section>`;

  // Advertising: the extended offline bank is the headline Lifetime perk, and
  // its hours come from the live `game_config` row, never a hard-coded copy.
  const offlineAd = `<div class="vip-offline-ad ${founder ? 'is-active' : ''}">
    <span class="vip-offline-icon">🌙</span>
    <div><strong>${lifetimeHours}h offline bank</strong><small>${founder ? 'Active — your city keeps earning while you are away.' : `Lifetime only. The standard cap is ${standardLabel}.`}</small></div>
    ${founder ? tag('ACTIVE', 'gold') : tag('LIFETIME', 'warn')}
  </div>`;

  const features = `<div class="vip-features">
    ${VIP.features.map((feature) => {
      const core = Boolean(feature.core);
      return `<article class="vip-feature ${core || unlocked ? 'is-active' : 'is-locked'}">
        <span class="vip-feature-icon">${feature.icon}</span>
        <div><strong>${esc(feature.title)}</strong><small>${esc(feature.text)}</small></div>
        ${core ? tag('OPEN TO ALL', 'good') : unlocked ? tag('PASS ACTIVE', 'gold') : tag('VIP REQUIRED', 'warn')}
      </article>`;
    }).join('')}
  </div>`;

  const rewardLimit = dailyAdLimit();
  const rewardLeft = adsRemaining(state);
  const dailyAdLabel = (text) => adRewardLabel({ vip: unlocked, remaining: rewardLeft, limit: rewardLimit }, text);
  const dailyRewards = `<section class="vip-section">
    <div class="vip-section-head">
      <div><h3>Daily Rewards</h3><small>${rewardLeft > 0 ? `${rewardLeft} of ${rewardLimit} rewarded ads left today` : 'Daily limit reached — resets tomorrow'}</small></div>
      ${tag(rewardLeft > 0 ? `${rewardLeft}/${rewardLimit}` : 'LIMIT', rewardLeft > 0 ? 'gold' : 'warn')}
    </div>
    <div class="reward-grid">
      <button type="button" class="btn ${rewardLeft > 0 ? 'gold' : 'ghost'} small" data-action="rewardBoost" ${rewardLeft > 0 ? '' : 'disabled'}>${dailyAdLabel('2× Income Boost')}</button>
      <button type="button" class="btn ${rewardLeft > 0 ? 'primary' : 'ghost'} small" data-action="rewardCashCrate" ${rewardLeft > 0 ? '' : 'disabled'}>${dailyAdLabel(`Free Cash Crate +${money('cash', cashCrateValue(state))}`)}</button>
      <button type="button" class="btn ${rewardLeft > 0 ? 'primary' : 'ghost'} small" data-action="rewardGems" ${rewardLeft > 0 ? '' : 'disabled'}>${dailyAdLabel(`Free Gems +${Math.max(1, Math.floor(Number(GAME.rewardedAdGemPayout) || 0))}`)}</button>
    </div>
    <p class="muted small">Rewards come from a short test ad in this debug build; an active VIP claims instantly and uses the same daily count.</p>
  </section>`;

  const skips = `<section class="vip-section">
    <div class="vip-section-head"><div><h3>Income Time Skips</h3><small>Simulate current production instantly. Rent reserve is deducted; leases are not advanced.</small></div><span class="vip-gem-pill">${CURRENCIES.gems.symbol} ${exact(gems)}</span></div>
    <div class="skip-grid">
      ${TIME_SKIPS.map((option) => {
        const quote = timeSkipQuote(state, option.durationMs);
        const lines = quote.ok ? quote.rows.slice(0, 2).map((row) => `+${money(row.currency, row.net)}`).join(' · ') : '';
        const extra = quote.ok && quote.rows.length > 2 ? ` +${quote.rows.length - 2} more` : '';
        const net = quote.ok ? quote.totalNet : 0;
        const canRun = net >= 1;
        return `<article class="skip-card">
          <div class="skip-head"><strong>${esc(option.label)}</strong><span class="skip-cost">${CURRENCIES.gems.symbol}${option.gems}</span></div>
          <div class="skip-estimate">${lines ? `${lines}${extra}` : 'No eligible income'}</div>
          <small class="muted">${quote.ok && quote.totalRent > 0 ? `Lease reserve ${quote.rows.map((row) => money(row.currency, row.rent)).join(' · ')}` : 'No lease reserve'}</small>
          <button type="button" class="btn small primary" data-action="openTimeSkip" data-ms="${option.durationMs}" ${canRun ? '' : 'disabled'}>
            Skip ${esc(option.label)}
          </button>
        </article>`;
      }).join('')}
    </div>
  </section>`;

  const lifetimePanel = `<section class="vip-section">
    <div class="vip-section-head">
      <div><h3>Founder's Lifetime Perks</h3><small>Only the ${esc(VIP.lifetimePrice)} Founder lifetime unlock includes these.</small></div>
      ${founder ? tag(entitlement.lifetime ? 'ACTIVE' : 'TEST ACTIVE', 'gold') : tag('LOCKED', 'warn')}
    </div>
    <div class="vip-environment">
      <strong>Mayor's Environment Control</strong>
      <small>Lock the sky over the city. Auto follows the natural day/night cycle.</small>
      <div class="skip-grid">
        ${ENVIRONMENTS.map((option) => `<button type="button" class="btn small ${environment === option.id ? 'gold' : 'ghost'}" data-action="setEnvironment" data-mode="${option.id}" ${founder ? '' : 'disabled'}>${option.icon} ${esc(option.label)}</button>`).join('')}
      </div>
      ${founder ? '' : '<p class="muted small">🔒 Lifetime VIP unlocks the manual weather and lighting locks.</p>'}
    </div>
    <div class="vip-environment">
      <strong>City visual theme</strong>
      <small>Standard concrete, or the Founder's gold trim on every building.</small>
      <div class="panel-actions">
        ${CITY_THEMES.map((theme) => `<button type="button" class="btn small ${cityTheme === theme.id ? 'gold' : 'ghost'}" data-action="setCityTheme" data-theme="${theme.id}" ${founder ? '' : 'disabled'}>${esc(theme.label)}</button>`).join('')}
      </div>
    </div>
    <div class="kv">
      <span>Founder's Monolith</span><strong>${founder ? `+${Math.round((GAME.founderMonumentMultiplier - 1) * 100)}% city income` : 'Locked'}</strong>
      <span>Offline bank</span><strong>${founder ? `${lifetimeHours}h · +${Math.round(GAME.founderMonumentOfflineBonus * 100)}% efficiency` : `${lifetimeHours}h with Founder lifetime · now ${standardLabel}`}</strong>
    </div>
  </section>`;

  const testingCard = `<section class="vip-testing">
    <div>
      <strong>Testing controls</strong>
      <small>Local development only. Unlocks every Lifetime Founder perk so the new controls can be tried; never charges money.</small>
    </div>
    <div class="vip-testing-actions">
      <button type="button" class="btn ghost small" data-action="toggleVipTesting">${testing ? 'Deactivate Founder test' : 'Activate Founder test'}</button>
      <button type="button" class="btn ghost small" data-action="addTestGems" ${testing ? '' : 'disabled'}>+1,000 test Gems</button>
    </div>
  </section>`;

  return `${hero}${offlineAd}${dailyRewards}${features}${lifetimePanel}${skips}${testingCard}
    <p class="store-legal">VIP purchases are a storefront preview: the unlock button never contacts a payment provider or grants VIP. Use the local testing controls to review the gameplay systems.</p>`;
}

/**
 * A rewarded-ad button label: the remaining daily ads and the VIP shortcut,
 * or "Daily Limit Reached (5/5)" once the day's ads are used up.
 */
function adRewardLabel({ vip = false, remaining = null, limit = dailyAdLimit() }, text) {
  if (Number.isFinite(remaining) && remaining <= 0) return `Daily Limit Reached (${limit}/${limit})`;
  const counter = Number.isFinite(remaining) ? ` (${remaining}/${limit} left)` : '';
  return `${text} · ${vip ? 'Instant Claim' : 'Watch Ad'}${counter}`;
}

function vipPct(value) {
  return `${(value * 100).toFixed(value * 100 % 1 === 0 ? 0 : 1)}%`;
}

/** Compact VIP entry point shown on a business screen and inside its interior. */
export function vipBusinessCard(state, businessId) {
  const snapshot = businessSnapshot(state, businessId);
  if (!snapshot) return '';
  const vip = isVipUnlocked(state);
  const vp = snapshot.vp;
  const boost = snapshot.boost;
  return `<div class="card vip-business-card ${vip ? '' : 'is-locked'}">
    <div class="card-head"><h3>VIP Velocity</h3>${vip ? tag('VIP ACTIVE', 'gold') : tag('VIP LOCKED', 'warn')}</div>
    <div class="vip-mini">
      <div><small>VP level</small><strong>${vp.level}</strong></div>
      <div><small>VP output</small><strong>+${vipPct(vp.current.speed + vp.current.income + vp.current.milestoneBonus)}</strong></div>
      <div><small>Boost</small><strong>${boost ? `+${Math.round(boost.bonus * 100)}% · ${fmtTime(boost.remainingMs)}` : 'None'}</strong></div>
    </div>
    ${boost ? `<p class="vip-boost-live">⚡ ${esc(boost.tier.name)} active — income ×${(1 + boost.bonus).toFixed(2)}</p>` : ''}
    <div class="panel-actions">
      <button type="button" class="btn ${vip ? 'primary' : 'ghost'} small" data-action="openVpPanel" data-id="${businessId}">VP — Velocity Program</button>
      <button type="button" class="btn ghost small" data-action="openBoostPanel" data-id="${businessId}">VIP Boost</button>
    </div>
  </div>`;
}

/* -------------------------------------------------------------- modals */

export function modalVipUnlock(kind = 'pass') {
  const lifetime = kind === 'lifetime';
  return `<div class="modal-card"><div class="modal-head"><h2>Unlock ${esc(VIP.title)}</h2><span class="vip-badge">VIP</span></div>
    <div class="vip-modal-hero">
      <span class="vip-emblem">👑</span>
      <div><strong>${esc(VIP.subtitle)}${lifetime ? ' · Founder' : ''}</strong><small>${lifetime ? 'One-time unlock. Never lapses.' : `${VIP.passDays} days. Renew when it lapses.`}</small></div>
      <span class="vip-price">${esc(lifetime ? VIP.lifetimePrice : VIP.price)}</span>
    </div>
    <ul class="vip-benefits">${VIP.benefits.map((benefit) => `<li>${esc(benefit)}</li>`).join('')}</ul>
    <p class="notice">Test build: this purchase runs in Mock Mode, so no store is contacted and nothing is charged. Live billing starts once a RevenueCat key is configured.</p>
    <div class="modal-actions"><button type="button" class="btn ghost" data-action="closeModal">Cancel</button><button type="button" class="btn gold" data-action="confirmVipPurchase" data-id="${lifetime ? 'lifetime' : 'pass'}">Continue</button></div></div>`;
}

export function modalBuildingLabel(state, businessId) {
  const business = state?.businesses?.[businessId];
  const def = BUSINESS_BY_ID[businessId];
  if (!business || !def) return '';
  const lifetime = hasLifetimeVip(state);
  if (!lifetime) {
    return `<div class="modal-card"><div class="modal-head"><h2>Edit name & plaque</h2><span class="vip-badge">VIP</span></div><p class="notice">Lifetime VIP unlocks custom building names and landmark plaques.</p><div class="modal-actions"><button type="button" class="btn ghost" data-action="closeModal">Close</button></div></div>`;
  }
  return `<div class="modal-card"><div class="modal-head"><h2>Edit name & plaque</h2><span class="vip-badge">FOUNDER</span></div>
    <p class="muted small">${esc(def.name)} · ${esc(DISTRICT_BY_ID[def.districtId].name)}</p>
    <label class="field"><span>Building name (24 characters)</span><input id="building-name" maxlength="24" value="${esc(business.customName ?? '')}" placeholder="${esc(def.name)}" /></label>
    <label class="field"><span>Landmark plaque (60 characters, optional)</span><input id="building-plaque" maxlength="60" value="${esc(business.plaque ?? '')}" placeholder="A short landmark note" /></label>
    <div class="modal-actions">
      <button type="button" class="btn ghost" data-action="closeModal">Cancel</button>
      <button type="button" class="btn gold" data-action="saveBuildingName" data-id="${businessId}">Save name & plaque</button>
    </div>
  </div>`;
}

export function modalVipUnavailable() {
  return `<div class="modal-card"><div class="modal-head"><h2>VIP purchases unavailable</h2></div>
    <p class="notice strong">VIP purchases are currently unavailable. This feature is a storefront preview.</p>
    <p class="muted small">VIP was not granted. Use the clearly labelled local testing controls in the VIP tab to review the Velocity Program.</p>
    <div class="modal-actions"><button type="button" class="btn primary" data-action="closeModal">Close</button></div></div>`;
}

export function modalTimeSkip(state, durationMs, requestId) {
  const quote = timeSkipQuote(state, durationMs);
  if (!quote.ok) return `<div class="modal-card"><div class="modal-head"><h2>Time skip</h2></div><p class="notice">That duration is not available.</p><div class="modal-actions"><button type="button" class="btn primary" data-action="closeModal">Close</button></div></div>`;
  const gems = balanceOf(state, 'gems');
  const short = Math.max(0, quote.gems - gems);
  const canConfirm = short === 0 && quote.totalNet >= 1;
  return `<div class="modal-card"><div class="modal-head"><h2>Skip ${esc(quote.option.label)}</h2>${tag(`${CURRENCIES.gems.symbol}${quote.gems}`, 'gold')}</div>
    <div class="kv">
      <span>Duration</span><strong>${esc(quote.option.label)}</strong>
      <span>Gem cost</span><strong>${CURRENCIES.gems.symbol}${quote.gems} · you have ${gems}</strong>
      <span>Eligible businesses</span><strong>${quote.businesses}</strong>
    </div>
    <div class="skip-lines">
      ${quote.rows.map((row) => {
        const meta = CURRENCIES[row.currency];
        return `<div><span>${esc(meta?.name ?? row.currency)}</span><strong>+${money(row.currency, row.net)}</strong><small>${money(row.currency, row.gross)} gross · ${money(row.currency, row.rent)} lease reserve</small></div>`;
      }).join('') || '<p class="muted small">No eligible business income right now.</p>'}
    </div>
    ${quote.totalRent > 0 ? `<p class="muted small">A simulated rent reserve of ${quote.rows.map((row) => money(row.currency, row.rent)).join(' · ')} is retained. Lease timers and paid periods are not advanced.</p>` : ''}
    ${short > 0 ? `<p class="notice">Not enough Gems — you need ${short} more.</p>` : ''}
    <p class="muted small">The payout uses the live income pipeline once per request. No real time is skipped and no earnings are double-awarded.</p>
    <div class="modal-actions">
      <button type="button" class="btn ghost" data-action="closeModal">Cancel</button>
      <button type="button" class="btn gold" data-action="confirmTimeSkip" data-ms="${quote.durationMs}" data-request="${esc(requestId ?? '')}" ${canConfirm ? '' : 'disabled'}>Confirm · ${CURRENCIES.gems.symbol}${quote.gems}</button>
    </div></div>`;
}

export function modalTimeSkipResult(result) {
  if (!result?.ok) return '';
  return `<div class="modal-card"><div class="modal-head"><h2>Time skip complete</h2>${tag('SKIP', 'gold')}</div>
    <p class="muted small">Simulated ${esc(result.option.label)} of production and charged ${CURRENCIES.gems.symbol}${result.gems}.</p>
    <div class="skip-lines">
      ${Object.entries(result.earned ?? {}).map(([currency, amount]) => `<div><span>${esc(CURRENCIES[currency]?.name ?? currency)}</span><strong>+${money(currency, amount)}</strong></div>`).join('') || '<p class="muted small">The simulated payout was below one unit and carried forward.</p>'}
    </div>
    <div class="kv"><span>Gross</span><strong>${result.rows.map((row) => money(row.currency, row.gross)).join(' · ')}</strong><span>Lease reserve</span><strong>${result.totalRent > 0 ? result.rows.map((row) => money(row.currency, row.rent)).join(' · ') : 'None'}</strong></div>
    <p class="muted small">Processed once. Replaying this request is rejected, and leases were not advanced.</p>
    <div class="modal-actions"><button type="button" class="btn primary" data-action="closeModal">Collect</button></div></div>`;
}

export function modalBoost(state, businessId) {
  const snapshot = businessSnapshot(state, businessId);
  if (!snapshot) return '';
  const gems = balanceOf(state, 'gems');
  const boost = snapshot.boost;
  return `<div class="modal-card"><div class="modal-head"><h2>${esc(snapshot.def.name)} boost</h2>${tag('GEMS', 'gold')}</div>
    <div class="kv">
      <span>Productivity</span><strong>${snapshot.productivity.toFixed(2)} → ${snapshot.effectiveProductivity.toFixed(2)}</strong>
      <span>Income</span><strong>${money(snapshot.currency, snapshot.income)}/s</strong>
      <span>Gems</span><strong>${CURRENCIES.gems.symbol}${gems}</strong>
      <span>Boost status</span><strong>${boost ? `${esc(boost.tier.name)} · ${fmtTime(boost.remainingMs)} left` : 'None active'}</strong>
    </div>
    ${boost ? `<p class="vip-boost-live">⚡ +${Math.round(boost.bonus * 100)}% output until ${new Date(boost.expiresAt).toLocaleTimeString()}</p>` : ''}
    <div class="boost-grid">
      ${BOOST_TIERS.map((tier) => `<article class="boost-card" style="--c:${tier.color}">
        <div class="boost-head"><strong>${esc(tier.name)}</strong><span>+${Math.round(tier.bonus * 100)}%</span></div>
        <small>${fmtTime(tier.durationMs)} · one business</small>
        <button type="button" class="btn small ${tier.id === 'gold' ? 'gold' : 'primary'}" data-action="activateBoost" data-id="${businessId}" data-tier="${tier.id}" ${gems >= tier.gems ? '' : 'disabled'}>
          Activate · ${CURRENCIES.gems.symbol}${tier.gems}
        </button>
      </article>`).join('')}
    </div>
    <p class="muted small">Only this business is affected. A new boost replaces any remaining boost; boosts never stack with each other. Expiry is enforced while online and offline.</p>
    <div class="modal-actions"><button type="button" class="btn ghost" data-action="closeModal">Close</button></div></div>`;
}

export function modalVp(state, businessId) {
  const snapshot = businessSnapshot(state, businessId);
  if (!snapshot) return '';
  const vip = isVipUnlocked(state);
  const vp = snapshot.vp;
  const cost = snapshot.vpCost;
  const canUpgrade = vip && !vp.atMax && cost && canPay(state, cost.currency, cost.amount);
  const achieved = new Set(vp.milestones.map((milestone) => milestone.level));
  const nextLevel = Math.min(VP.maxLevel, vp.level + 1);
  const progressToMilestone = vp.nextMilestone ? ((vp.level % 5) / 5) : 1;
  return `<div class="modal-card"><div class="modal-head"><h2>VP — Velocity Program</h2>${vip ? tag('VIP', 'gold') : tag('VIP LOCKED', 'warn')}</div>
    <div class="vp-modal-head">
      <div><strong>${esc(snapshot.def.name)}</strong><small>Permanent, business-specific progression</small></div>
      <span class="vp-level">VP ${vp.level}</span>
    </div>
    <div class="vp-bonus-row">
      <div><small>Current speed</small><strong>+${vipPct(vp.current.speed)}</strong></div>
      <div><small>Current income</small><strong>+${vipPct(vp.current.income)}</strong></div>
      <div><small>Milestone</small><strong>+${vipPct(vp.current.milestoneBonus)}</strong></div>
      <div><small>Output multiplier</small><strong>×${vp.current.multiplier.toFixed(2)}</strong></div>
    </div>
    <div class="vp-next">
      <div><strong>Next level VP ${nextLevel}</strong><small>Speed +${vipPct(vp.next.speed)} · income +${vipPct(vp.next.income)} cumulative</small></div>
      ${cost ? `<span class="vp-cost">${money(cost.currency, cost.amount)}</span>` : ''}
    </div>
    ${vp.nextMilestone ? `<div class="vp-milestone-next">Next milestone at VP ${vp.nextMilestone.level}: <strong>${esc(vp.nextMilestone.label)}</strong><small>${esc(vp.nextMilestone.reward)}</small></div>${bar(progressToMilestone, 'gold')}` : '<p class="muted small">All configured milestones achieved.</p>'}
    <div class="kv">
      <span>Productivity</span><strong>${snapshot.productivity.toFixed(2)} → ${snapshot.effectiveProductivity.toFixed(2)}</strong>
      <span>Income</span><strong>${money(snapshot.currency, snapshot.income)}/s</strong>
      <span>Invested</span><strong>${money(snapshot.currency, snapshot.business.vp?.invested ?? 0)}</strong>
    </div>
    <div class="vp-milestones">${VP.milestones.map((milestone) => `<span class="vp-milestone ${achieved.has(milestone.level) ? 'is-done' : ''}">VP ${milestone.level}<small>${esc(milestone.label)}</small></span>`).join('')}</div>
    ${!vip ? '<p class="notice">VIP is required to upgrade VP. Existing VP levels remain saved.</p>' : ''}
    ${cost && !canPay(state, cost.currency, cost.amount) ? `<p class="notice">Not enough ${esc(CURRENCIES[cost.currency]?.name ?? cost.currency)} for the next VP level.</p>` : ''}
    <p class="muted small">${esc(STACKING_NOTE)}</p>
    <div class="modal-actions">
      <button type="button" class="btn ghost" data-action="closeModal">Close</button>
      <button type="button" class="btn gold" data-action="upgradeVp" data-id="${businessId}" ${canUpgrade ? '' : 'disabled'}>${vp.atMax ? 'Maximum level' : cost ? `Upgrade · ${money(cost.currency, cost.amount)}` : 'Upgrade unavailable'}</button>
    </div></div>`;
}

/* -------------------------------------------------------------- settings */

export function settingsScreen(state, account = accountStatus(), codeFeedback = null, codeBusy = false, codeDraft = '') {
  // The beta top-up is a tester tool: both switches must be on, and flipping
  // either off in `game_config` hides the button on the next paint.
  const beta = betaToolsConfig();
  const betaReady = beta.enabled && beta.reusable;
  // The standard cap follows the `economy` row, so it may be hours, not minutes.
  const standardCapLabel = GAME.offlineCapMs >= 3_600_000
    ? `${Math.round(GAME.offlineCapMs / 3_600_000)}h`
    : `${Math.round(GAME.offlineCapMs / 60_000)} min`;
  const saved = STORAGE.get(GAME.saveKey);
  const savedAt = state.lastSeenAt ? new Date(state.lastSeenAt).toLocaleString() : '—';
  const alerts = typeof Notification === 'undefined' ? 'unsupported' : Notification.permission;
  return `
  <div class="settings-grid">
    <div class="card">
      <div class="card-head"><h3>Gameplay</h3></div>
      <div class="setting"><div><strong>Sound</strong><small>UI clicks and purchase feedback</small></div><button type="button" class="toggle ${state.settings.sound ? 'on' : ''}" data-action="toggleSound">${state.settings.sound ? 'On' : 'Off'}</button></div>
      <div class="setting"><div><strong>Notifications</strong><small>Lease, unlock and draw toasts</small></div><button type="button" class="toggle ${state.settings.notifications ? 'on' : ''}" data-action="toggleNotifications">${state.settings.notifications ? 'On' : 'Off'}</button></div>
      <div class="setting"><div><strong>OS alerts</strong><small>${alerts === 'granted' ? 'Browser alerts for incidents while the tab is hidden' : alerts === 'denied' ? 'Blocked — allow notifications in Chrome site settings' : alerts === 'unsupported' ? 'Not supported in this browser' : 'Allow the browser to show incident alerts'}</small></div><button type="button" class="btn tiny ${alerts === 'granted' || alerts === 'unsupported' ? 'ghost' : 'primary'} ${alerts === 'unsupported' ? 'is-unavailable' : ''}" data-action="requestNotifications" ${alerts === 'granted' || alerts === 'unsupported' ? 'disabled' : ''}>${alerts === 'granted' ? 'Enabled' : alerts === 'unsupported' ? 'Unavailable' : alerts === 'denied' ? 'Blocked' : 'Enable alerts'}</button></div>
      <div class="setting"><div><strong>Game speed</strong><small>Multiplies income and lease clocks</small></div>
        <div class="segmented">${GAME.speeds.map((speed) => `<button type="button" class="${state.settings.speed === speed ? 'is-active' : ''}" data-action="setSpeed" data-speed="${speed}">${speed}×</button>`).join('')}</div>
      </div>
    </div>

    <div class="card">
      <div class="card-head"><h3>Codes</h3><span class="muted">Typed input</span></div>
      <div class="code-entry">
        <input id="code-input" class="code-input" type="text" inputmode="text" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="64" placeholder="Enter code" aria-label="Code" value="${esc(codeDraft)}">
        <button type="button" class="btn primary" data-action="redeemCode" ${codeBusy ? 'disabled' : ''}>${codeBusy ? 'Checking…' : 'Redeem'}</button>
      </div>
      <p id="code-status" class="code-status ${['good', 'bad', 'info'].includes(codeFeedback?.kind) ? codeFeedback.kind : ''}" role="status" aria-live="polite">${esc(codeFeedback?.text ?? 'Enter a code to apply it.')}</p>
      ${betaReady ? `<div class="beta-tool">
        <div class="beta-tool-copy"><strong>Testing tools</strong><small>One tap credits every wallet once, then saves and queues a cloud sync.</small></div>
        <button type="button" class="btn gold beta-topup" data-action="betaTopUp">Beta Top-Up (All Currencies)</button>
      </div>` : ''}
    </div>

    <div class="card">
      <div class="card-head"><h3>Account</h3><span class="muted">${account.isAnonymous ? 'Guest' : 'Google'}</span></div>
      <div class="kv">
        <span>Status</span><strong>${account.isAnonymous ? 'Guest · anonymous player' : 'Linked to Google'}</strong>
        <span>Google</span><strong>${account.email ? esc(account.email) : '—'}</strong>
        <span>Player ID</span>
        ${account.userId
          ? `<button type="button" class="account-id-copy" data-action="copyPlayerId" data-id="${esc(account.userId)}" title="Copy full Player ID" aria-label="Copy Player ID"><strong>${esc(String(account.userId).slice(0, 8))}…</strong><span class="copy-glyph" aria-hidden="true">⧉</span></button>`
          : '<strong>not signed in</strong>'}
      </div>
      <div class="panel-actions account-actions">
        ${account.isAnonymous
          ? `<button type="button" class="btn primary" data-action="linkGoogle">Link Google Account (Back Up Progress)</button>
             <button type="button" class="btn ghost" data-action="recoverGoogle">Sign In / Recover Save</button>`
          : `<button type="button" class="btn primary" data-action="syncCloudSave">Sync Cloud Save</button>
             <button type="button" class="btn ghost" data-action="signOut">Sign Out</button>`}
      </div>
      <p class="muted small">${account.isAnonymous
        ? 'Link Google to keep this empire: the guest progress is backed up to that account and restored after a reinstall or a new phone.'
        : 'Signed in. Reinstalling or switching devices? Use Sign In / Recover Save to pull the cloud save stored on this account.'}</p>
    </div>

    <div class="card">
      <div class="card-head"><h3>Save data</h3><span class="muted">Local, versioned</span></div>
      <div class="kv">
        <span>Save version</span><strong>v${GAME.saveVersion}</strong>
        <span>Last save</span><strong>${esc(savedAt)}</strong>
        <span>Storage</span><strong>${saved ? `${(saved.length / 1024).toFixed(1)} KB` : 'empty'}</strong>
        <span>Autosave</span><strong>every ${GAME.autosaveMs / 1000}s</strong>
      </div>
      <div class="panel-actions">
        <button type="button" class="btn primary" data-action="saveNow">Save now</button>
        <button type="button" class="btn ghost" data-action="exportSave">Export</button>
        <button type="button" class="btn ghost" data-action="importSave">Import</button>
        <button type="button" class="btn danger" data-action="resetSave">Reset game</button>
      </div>
      <p class="muted small">Saving is automatic and checked for integrity. Loading never duplicates income, purchases, workers or lease charges: offline income is applied once from the saved timestamp, and each lease period can only be paid once.</p>
    </div>

    <details class="card howto-card" open>
      <summary class="card-head"><h3>How to play</h3><span class="collapse-chevron" aria-hidden="true">▾</span></summary>
      <ol class="howto">
        <li>Pick a founding business in Downtown, then build its stations.</li>
        <li>Recruit workers and assign them to a business for a permanent output bonus.</li>
        <li>Pay the weekly lease — stay current or output halves, then stops.</li>
        <li>Reach 75% of a building's stations to buy it outright and end its rent.</li>
        <li>Meet the operational-business and income targets to unlock the next district.</li>
      </ol>
      <p class="muted small">One game week is ${GAME.weekMs / 1000} seconds. Offline income is capped at ${standardCapLabel} at ${Math.round(GAME.offlineEfficiency * 100)}% efficiency, and weekly leases are paused while you are away. Lifetime Founders bank ${Math.round(GAME.lifetimeOfflineCapMs / 3_600_000)} hours instead${hasLifetimeVip(state) ? ' — active on this account' : ''}.</p>
    </details>

    <div class="card">
      <div class="card-head"><h3>About</h3></div>
      <p class="muted small">Mega City Tycoon — a seven-district idle business empire. Economy, station, lease, ownership, draw, pity, idle and save systems are adapted from the Tycoon Toolkit reference library.</p>
      <div class="kv"><span>Districts</span><strong>${DISTRICTS.length}</strong><span>Businesses</span><strong>${Object.keys(state.businesses).length}</strong><span>Characters</span><strong>28</strong></div>
    </div>
  </div>`;
}

/* --------------------------------------------------------------- modals */

export function modalWorkerAssign(state, workerId, now = Date.now()) {
  const worker = state.workers[workerId];
  if (!worker) return '<div class="modal-card"><p class="muted">That worker is no longer on the roster.</p><button type="button" class="btn ghost" data-action="closeModal">Close</button></div>';
  const rarity = workerRarity(worker);
  const synergy = synergyForRole(worker.role);
  const bonus = workerBonusValue(worker);
  const rows = Object.values(state.businesses)
    .filter((business) => businessTakesWorkers(business))
    .map((business) => {
      const slot = business.assignments.indexOf(null);
      if (slot === -1) return null;
      const def = BUSINESS_BY_ID[business.id];
      const snapshot = businessSnapshot(state, business.id, now);
      const businessSynergy = synergyForBusiness(def);
      const gain = (snapshot.income * bonus) / Math.max(0.01, 1 + snapshot.workerBonus);
      return { business, def, slot, snapshot, gain, businessSynergy, match: Boolean(synergy && businessSynergy?.id === synergy.id) };
    })
    .filter(Boolean)
    .sort((a, b) => b.gain - a.gain || b.snapshot.income - a.snapshot.income);

  const gainLabel = (row) => row.gain > 0 ? `+${money(row.snapshot.currency, row.gain)}/s` : `+${(bonus * 100).toFixed(0)}% potential`;

  return `<div class="modal-card worker-assign-modal">
    <div class="card-head"><h3>Assign ${esc(worker.name)}</h3><button type="button" class="icon-btn" data-action="closeModal">✕</button></div>
    <div class="assign-worker-head">
      <span class="portrait" style="--r:${rarity.color}">${worker.portrait}</span>
      <span class="assign-meta"><strong>${esc(worker.role)}</strong><small>${esc(rarity.label)} · Lv ${worker.level} · +${(bonus * 100).toFixed(1)}% output</small>${synergy ? `<span class="worker-synergy" style="--s:${synergy.color}">Synergy: ${esc(synergy.label)}</span>` : ''}</span>
    </div>
    <p class="muted small">Open slots are sorted by estimated output gain. A matching specialty is highlighted.</p>
    ${rows.length === 0
      ? '<p class="muted">No open worker slots. Open a business or add a slot in Business Management, then come back.</p>'
      : `<div class="assign-list">${rows.map((row) => `<button type="button" class="assign-row ${row.match ? 'is-synergy' : ''}" style="--r:${row.def.color};--s:${row.businessSynergy?.color ?? row.def.color}" data-action="assignWorker" data-worker="${worker.id}" data-id="${row.business.id}" data-slot="${row.slot}">
        <span class="slot-portrait" style="--r:${row.def.color}">${row.def.icon}</span>
        <span class="assign-meta"><strong>${esc(row.def.name)}</strong><small>${esc(row.snapshot.district.name)} · Slot ${row.slot + 1} · ${money(row.snapshot.currency, row.snapshot.income)}/s now</small></span>
        <span class="assign-side">${row.match ? `<span class="assign-synergy" style="--s:${row.businessSynergy.color}">${esc(row.businessSynergy.label)} match</span>` : ''}<small>${gainLabel(row)}</small></span>
      </button>`).join('')}</div>`}
    <div class="modal-actions"><button type="button" class="btn ghost" data-action="closeModal">Cancel</button></div>
  </div>`;
}

export function modalDrawConfirm(state, mode = 'premium') {
  const offer = drawOffer(state, mode);
  const balance = balanceOf(state, offer.currency);
  const chance = oddsTable(state, mode).find((row) => row.id === 'epic');
  return `<div class="modal-card draw-confirm">
    <div class="card-head"><h3>Confirm Gem Draw</h3><span class="gem-badge">◆ Premium 5×</span></div>
    <p class="notice strong">Spend ${formatNumber(offer.cost)} Gems for Premium 5× Draw?</p>
    <p class="muted small">Guarantees at least one Epic worker. Gems are spent only after you confirm.</p>
    <div class="kv"><span>Draws</span><strong>5 workers</strong><span>Epic or better</span><strong>${(100 - (chance?.percent ?? 0)).toFixed(2)}%</strong><span>Your Gems</span><strong>${currencyPill('gems', balance)}</strong></div>
    <div class="modal-actions">
      <button type="button" class="btn ghost" data-action="closeModal">Cancel</button>
      <button type="button" class="btn gem" data-action="confirmDraw" data-mode="${mode}" ${canPay(state, offer.currency, offer.cost) ? '' : 'disabled'}>Confirm</button>
    </div>
  </div>`;
}

export function modalAssign(state, businessId, slot) {
  const business = state.businesses[businessId];
  const def = BUSINESS_BY_ID[businessId];
  const workers = Object.values(state.workers);
  const free = workers.filter((worker) => !worker.assignedTo);
  const busy = workers.filter((worker) => worker.assignedTo);

  const card = (worker) => {
    const rarity = workerRarity(worker);
    const from = worker.assignedTo ? BUSINESS_BY_ID[worker.assignedTo] : null;
    const synergy = synergyForBusiness(def);
    const workerSynergy = synergyForRole(worker.role);
    const match = Boolean(synergy && workerSynergy?.id === synergy.id);
    return `<button type="button" class="assign-row rarity-${worker.rarity} ${match ? 'is-synergy' : ''}" style="--s:${synergy?.color ?? def.color}" data-action="assignWorker" data-worker="${worker.id}" data-id="${businessId}" data-slot="${slot}">
      <span class="slot-portrait rarity-${worker.rarity}">${worker.portrait}</span>
      <span class="assign-meta"><strong>${esc(worker.name)}</strong><small>${esc(rarity.label)} · Lv ${worker.level} · +${(workerBonusValue(worker) * 100).toFixed(0)}%${from ? ` · moves from ${esc(from.name)}` : ''}${match ? ` · <span class="assign-synergy" style="--s:${synergy.color}">${esc(synergy.label)} match</span>` : ''}</small></span>
      <span class="btn tiny ${from ? 'ghost' : 'primary'}">${from ? 'Move' : 'Assign'}</span>
    </button>`;
  };

  return `<div class="modal-card">
    <div class="card-head"><h3>Assign a worker</h3><button type="button" class="icon-btn" data-action="closeModal">✕</button></div>
    <p class="muted small">${esc(def.name)} · slot ${slot + 1}. A worker can only hold one position.</p>
    ${free.length ? `<h4>Available</h4>${free.map(card).join('')}` : '<p class="muted small">No free workers — move one below or recruit more.</p>'}
    ${busy.length ? `<h4>Already assigned</h4>${busy.map(card).join('')}` : ''}
    <button type="button" class="btn primary" data-action="nav" data-screen="workers">Recruit workers</button>
  </div>`;
}

export function modalDraw(result) {
  return `<div class="modal-card draw-reveal">
    <div class="card-head"><h3>Recruitment results</h3><button type="button" class="icon-btn" data-action="closeModal">✕</button></div>
    <p class="muted small">${money(result.currency, result.cost)} spent · ${result.results.length} workers</p>
    <div class="reveal-grid">
      ${result.results
        .map((entry) => `<div class="reveal-card rarity-${entry.rarity}">
          <span class="portrait big">${entry.worker.portrait}</span>
          <strong>${esc(entry.worker.name)}</strong>
          <small>${esc(RARITY_BY_ID[entry.rarity]?.label ?? entry.rarity)} · ${esc(entry.worker.role)}</small>
          ${entry.duplicate ? `<span class="dup">Duplicate · +${entry.fragments} fragments</span>` : '<span class="new">NEW</span>'}
          ${entry.guaranteed ? '<span class="guaranteed">GUARANTEED</span>' : ''}
        </div>`)
        .join('')}
    </div>
    <button type="button" class="btn primary" data-action="closeModal">Collect</button>
  </div>`;
}

export function modalOffline(report, { vip = false, remaining = null, limit = dailyAdLimit() } = {}) {
  const amounts = Object.entries(report.amounts ?? {});
  const doubled = Boolean(report.doubled);
  const adSpent = doubled || (Number.isFinite(remaining) && remaining <= 0);
  const crisisEvents = (report.crisisEvents ?? []).filter((event) => event.notify).slice(-5);
  const lifetimeBank = Boolean(report.lifetimeBank);
  const capMs = Number(report.capMs) > 0 ? Number(report.capMs) : GAME.offlineCapMs;
  const capLabel = capMs >= 3_600_000 ? `${Math.round(capMs / 3_600_000)}h` : `${Math.round(capMs / 60_000)} min`;
  const lifetimeLabel = `${Math.max(1, Math.round(GAME.lifetimeOfflineCapMs / 3_600_000))}h`;
  return `<div class="modal-card">
    <div class="card-head"><h3>Welcome back</h3>${lifetimeBank ? tag(`${lifetimeLabel} Lifetime Bank Active`, 'gold') : ''}</div>
    <p class="muted">Your businesses kept working while you were away.</p>
    ${crisisEvents.length ? `<div class="offline-crisis"><strong>While you were away</strong>${crisisEvents.map((event) => `<div class="offline-row"><span>${esc(CRISIS_LABELS[event.type] ?? event.type)} · ${esc(event.businessName ?? 'Citywide')}</span><strong>${event.amount ? money(event.currency ?? 'cash', Math.abs(event.amount)) : ''}</strong></div>`).join('')}</div>` : ''}
    <div class="offline-summary">
      <div class="offline-time"><strong>${fmtTime(report.elapsedMs)}</strong><small>away · ${fmtTime(report.cappedMs)} counted</small></div>
      ${amounts.length
        ? amounts.map(([currency, amount]) => `<div class="offline-row"><span>${CURRENCIES[currency].name}</span><strong>${currencyPill(currency, amount)}</strong></div>`).join('')
        : '<p class="muted small">No income was generated — open a business and build some stations.</p>'}
    </div>
    <p class="muted small">Offline earnings are capped at ${capLabel} and paid at ${Math.round(GAME.offlineEfficiency * 100)}% efficiency${lifetimeBank ? `, plus the Founder's Monolith's +${Math.round(GAME.founderMonumentOfflineBonus * 100)}%` : ''}. Leases are paused while you are away, so you never return to a rent avalanche.</p>
    ${lifetimeBank ? '' : `<p class="muted small">Lifetime Founders bank ${lifetimeLabel} offline — the current cap is ${capLabel}.</p>`}
    <div class="modal-actions">
      <button type="button" class="btn primary" data-action="collectOffline">Collect</button>
      ${amounts.length
        ? `<button type="button" class="btn gold" data-action="doubleOffline" ${adSpent ? 'disabled' : ''}>${doubled ? 'Doubled ✓' : adRewardLabel({ vip, remaining, limit }, '2× Earnings')}</button>`
        : ''}
    </div>
  </div>`;
}

export function modalDamage(state, businessId) {
  const snapshot = businessSnapshot(state, businessId);
  const quote = Crisis.damageQuote(state, businessId);
  if (!snapshot || !quote) return '<div class="modal-card"><p class="muted">This business has no unrepaired damage.</p><button type="button" class="btn ghost" data-action="closeModal">Close</button></div>';
  const affordable = canPay(state, quote.currency, quote.payable);
  const isKaiju = quote.kind === 'kaiju';
  return `<div class="modal-card crisis-modal ${isKaiju ? 'is-kaiju' : 'is-weather'}">
    <div class="card-head"><h3>${quote.icon ?? (isKaiju ? '🦖' : '⛈')} Repair ${isKaiju ? 'Kaiju' : 'weather'} damage</h3>${tag(isKaiju ? 'KAIJU' : 'WEATHER', 'bad')}</div>
    <div class="crisis-hero"><span>${esc(snapshot.def.name)}</span><strong>${money(quote.currency, quote.payable)}</strong><small>repair bill</small></div>
    <div class="kv">
      <span>Business</span><strong>${esc(snapshot.def.name)} · ${esc(snapshot.district.name)}</strong>
      <span>Incident</span><strong>${esc(quote.label ?? 'Damage')}${isKaiju ? ' (Kaiju)' : ' (weather)'}</strong>
      <span>Output penalty</span><strong class="text-bad">−${Math.round(quote.penalty * 100)}%</strong>
      ${quote.coverage > 0 ? `<span>Insurance cover</span><strong>${Math.round(quote.coverage * 100)}% · saved ${money(quote.currency, quote.repairCost - quote.payable)}</strong>` : ''}
      <span>Repair cost</span><strong>${money(quote.currency, quote.payable)}</strong>
      <span>Available</span><strong>${money(quote.currency, balanceOf(state, quote.currency))}</strong>
    </div>
    <p class="muted small">Repairs restore full output immediately. Stations, workers and upgrades are not lost.</p>
    ${!affordable ? `<p class="panel-note">Short by ${money(quote.currency, quote.payable - balanceOf(state, quote.currency))}.</p>` : ''}
    <div class="panel-actions">
      <button type="button" class="btn primary" data-action="repairDamage" data-id="${businessId}" ${affordable ? '' : 'disabled'}>Repair for ${money(quote.currency, quote.payable)}</button>
      <button type="button" class="btn ghost" data-action="closeModal">Cancel</button>
    </div>
  </div>`;
}

export function modalDelinquency(state, businessId) {
  const snapshot = businessSnapshot(state, businessId);
  const quote = Crisis.delinquencyQuote(state, businessId);
  if (!snapshot || !quote) return '<div class="modal-card"><p class="muted">This lease is no longer delinquent.</p><button type="button" class="btn ghost" data-action="closeModal">Close</button></div>';
  const affordable = canPay(state, quote.currency, quote.balance);
  return `<div class="modal-card crisis-modal ${warningClass(quote.days)}">
    <div class="card-head"><h3>Recover delinquent lease</h3>${tag(warningLabel(quote.days), 'bad')}</div>
    <div class="crisis-hero"><span>${esc(snapshot.def.name)}</span><strong>${money(quote.currency, quote.balance)}</strong><small>recovery balance</small></div>
    <div class="crisis-meter"><span style="width:${Math.min(100, (quote.days / LEASE_CRISIS.foreclosureDays) * 100)}%"></span></div>
    <div class="kv">
      <span>Business</span><strong>${esc(snapshot.def.name)} · ${esc(snapshot.district.name)}</strong>
      <span>Lease status</span><strong>Delinquent</strong>
      <span>Original weekly lease</span><strong>${money(quote.currency, quote.originalAmount)}</strong>
      <span>Delinquency start</span><strong>${dayAt(state, quote.startAt)}</strong>
      <span>Days delinquent</span><strong>${quote.days} / ${LEASE_CRISIS.foreclosureDays}</strong>
      <span>Daily rate</span><strong>${(quote.dailyRate * 100).toFixed(1)}% · ${money(quote.currency, quote.dailyInterest)}</strong>
      <span>Accrued interest</span><strong>${money(quote.currency, quote.interest)}</strong>
      <span>Unpaid lease obligations</span><strong>${money(quote.currency, quote.additionalObligations)}</strong>
      <span>Foreclosure countdown</span><strong class="text-bad">${quote.foreclosureDaysLeft} day(s)</strong>
      <span>Available</span><strong>${money(quote.currency, balanceOf(state, quote.currency))}</strong>
    </div>
    ${!affordable ? `<p class="panel-note">Short by ${money(quote.currency, quote.balance - balanceOf(state, quote.currency))}. The bank will foreclose at 7 full days.</p>` : ''}
    <p class="muted small">Paying settles every due lease period and all accrued interest, resets the delinquency timer, and restores normal operations. Stations are not affected.</p>
    <div class="panel-actions">
      <button type="button" class="btn warn" data-action="recoverLease" data-id="${businessId}" ${affordable ? '' : 'disabled'}>Pay ${money(quote.currency, quote.balance)} and recover</button>
      <button type="button" class="btn ghost" data-action="closeModal">Cancel</button>
    </div>
  </div>`;
}

export function modalForeclosure(state, businessId) {
  const snapshot = businessSnapshot(state, businessId);
  const quote = Crisis.foreclosureQuote(state, businessId);
  if (!snapshot || !quote || snapshot.crisisStatus !== 'foreclosed') return '<div class="modal-card"><p class="muted">This business is not foreclosed.</p><button type="button" class="btn ghost" data-action="closeModal">Close</button></div>';
  const liquidation = snapshot.business.leaseCrisis.liquidation;
  const affordable = canPay(state, quote.currency, quote.balance);
  return `<div class="modal-card crisis-modal is-critical">
    <div class="card-head"><h3>Foreclosed business recovery</h3>${tag('FORECLOSED', 'bad')}</div>
    <div class="crisis-hero"><span>${esc(snapshot.def.name)}</span><strong>${money(quote.currency, quote.balance)}</strong><small>total required to recover</small></div>
    <div class="kv">
      <span>Business</span><strong>${esc(snapshot.def.name)} · ${esc(snapshot.district.name)}</strong>
      <span>Foreclosure date</span><strong>${dayAt(state, snapshot.business.leaseCrisis.foreclosedAt)}</strong>
      <span>Original lease balance</span><strong>${money(quote.currency, quote.originalAmount)}</strong>
      <span>Accrued interest</span><strong>${money(quote.currency, quote.interest)}</strong>
      <span>Other overdue obligations</span><strong>${money(quote.currency, quote.additionalObligations)}</strong>
      <span>Liquidation paid</span><strong>${money(quote.currency, liquidation?.proceeds ?? 0)}</strong>
      <span>Available</span><strong>${money(quote.currency, balanceOf(state, quote.currency))}</strong>
    </div>
    <div class="liquidation-report">
      <strong>Bank liquidation report</strong>
      ${liquidation?.rows?.length
        ? liquidation.rows.map((row) => `<div class="event-row"><span>${esc(row.name)} ×${row.units}</span><span class="muted">${money(quote.currency, row.originalPrice)} original</span><strong>${money(quote.currency, row.payout)}</strong></div>`).join('')
        : '<p class="muted small">No purchased stations were held at foreclosure.</p>'}
    </div>
    ${!affordable ? `<p class="panel-note">Short by ${money(quote.currency, quote.balance - balanceOf(state, quote.currency))}.</p>` : ''}
    <p class="muted small">Recovery restores ownership, VP, boosts and worker assignments. Liquidated stations stay sold and must be repurchased — liquidation proceeds are not refunded.</p>
    <div class="panel-actions">
      <button type="button" class="btn danger" data-action="recoverForeclosure" data-id="${businessId}" ${affordable ? '' : 'disabled'}>Recover for ${money(quote.currency, quote.balance)}</button>
      <button type="button" class="btn ghost" data-action="closeModal">Cancel</button>
    </div>
  </div>`;
}

export function modalStrike(state, businessId) {
  const snapshot = businessSnapshot(state, businessId);
  const quote = Crisis.strikeQuote(state, businessId);
  if (!snapshot || !quote || quote.status !== 'active') return '<div class="modal-card"><p class="muted">No active strike at this business.</p><button type="button" class="btn ghost" data-action="closeModal">Close</button></div>';
  const affordable = canPay(state, quote.currency, quote.currentCost);
  return `<div class="modal-card crisis-modal is-strike">
    <div class="card-head"><h3>Workers on strike</h3>${tag('ON STRIKE', 'bad')}</div>
    <div class="crisis-hero"><span>${esc(snapshot.def.name)}</span><strong>${money(quote.currency, quote.currentCost)}</strong><small>current settlement</small></div>
    <div class="kv">
      <span>Business</span><strong>${esc(snapshot.def.name)} · ${esc(snapshot.district.name)}</strong>
      <span>Strike status</span><strong>Active — production stopped</strong>
      <span>Affected workers</span><strong>${quote.workers}</strong>
      <span>Strike started</span><strong>${dayAt(state, quote.startAt)}</strong>
      <span>Strike duration</span><strong>${quote.days} full day(s)</strong>
      <span>Base settlement</span><strong>${money(quote.currency, quote.baseCost)}</strong>
      <span>Escalation</span><strong>×${quote.multiplier.toFixed(2)} (stage ${quote.stage})</strong>
      <span>Current settlement</span><strong class="text-bad">${money(quote.currency, quote.currentCost)}</strong>
      <span>Rebellion in</span><strong class="text-bad">${quote.rebellionDaysLeft} day(s)</strong>
      <span>Available</span><strong>${money(quote.currency, balanceOf(state, quote.currency))}</strong>
    </div>
    <div class="escalation-track">${STRIKE.settlementMultipliers.map((multiplier, stage) => `<span class="${stage === quote.stage ? 'active' : stage < quote.stage ? 'passed' : ''}"><b>${multiplier * 100}%</b><small>${stage}d</small></span>`).join('')}<span class="${quote.days >= STRIKE.rebellionDays ? 'active' : ''}"><b>REBEL</b><small>${STRIKE.rebellionDays}d</small></span></div>
    <p class="muted small">Settling pays the displayed amount once, ends the strike immediately, restores workers and production, and records the event. Ignoring it for ${STRIKE.rebellionDays} full days destroys the business.</p>
    ${!affordable ? `<p class="panel-note">Short by ${money(quote.currency, quote.currentCost - balanceOf(state, quote.currency))}.</p>` : ''}
    <div class="panel-actions">
      <button type="button" class="btn warn" data-action="settleStrike" data-id="${businessId}" ${affordable ? '' : 'disabled'}>Settle for ${money(quote.currency, quote.currentCost)}</button>
      <button type="button" class="btn ghost" data-action="closeModal">Cancel</button>
    </div>
  </div>`;
}

export function modalRebuild(state, businessId) {
  const snapshot = businessSnapshot(state, businessId);
  const quote = Crisis.rebuildQuote(state, businessId);
  if (!snapshot || !quote) return '<div class="modal-card"><p class="muted">This business does not need rebuilding.</p><button type="button" class="btn ghost" data-action="closeModal">Close</button></div>';
  const affordable = quote.shortage === 0;
  return `<div class="modal-card crisis-modal is-destroyed">
    <div class="card-head"><h3>Rebuild business</h3>${tag('DESTROYED', 'bad')}</div>
    <div class="crisis-hero"><span>${esc(snapshot.def.name)}</span><strong>${money(quote.currency, quote.cost)}</strong><small>rebuild cost</small></div>
    <div class="kv">
      <span>Business</span><strong>${esc(snapshot.def.name)} · ${esc(snapshot.district.name)}</strong>
      <span>Destruction date</span><strong>${dayAt(state, quote.destroyedAt)}</strong>
      <span>Reason</span><strong>${esc(quote.reason)}</strong>
      <span>Stations lost</span><strong>${quote.stationsLost}</strong>
      <span>Workers lost</span><strong>${quote.workersLost}</strong>
      <span>Available</span><strong>${money(quote.currency, quote.balance)}</strong>
      <span>Shortage</span><strong class="${quote.shortage ? 'text-bad' : ''}">${quote.shortage ? money(quote.currency, quote.shortage) : 'None'}</strong>
    </div>
    <p class="muted small">Rebuilding restores ownership, VP, boosts and access. Lost stations and workers stay gone; repurchase stations and recruit replacements.</p>
    <div class="panel-actions">
      <button type="button" class="btn danger" data-action="rebuildBusiness" data-id="${businessId}" ${affordable ? '' : 'disabled'}>Rebuild for ${money(quote.currency, quote.cost)}</button>
      <button type="button" class="btn ghost" data-action="closeModal">Cancel</button>
    </div>
  </div>`;
}

export function modalEventLog(state, businessId = null) {
  return `<div class="modal-card wide-modal">
    <div class="card-head"><h3>Event history</h3><button type="button" class="icon-btn" data-action="closeModal">✕</button></div>
    ${eventHistoryCard(state, { businessId, limit: 40 })}
    <button type="button" class="btn ghost" data-action="closeModal">Close</button>
  </div>`;
}

export function modalReset() {
  return `<div class="modal-card">
    <div class="card-head"><h3>Reset game?</h3></div>
    <p class="notice strong">Are you sure? This will erase your current save data.</p>
    <p class="muted small">This deletes your districts, businesses, workers, leases and currencies. There is no undo.</p>
    <div class="panel-actions">
      <button type="button" class="btn ghost" data-action="closeModal">Cancel</button>
      <button type="button" class="btn danger" data-action="confirmReset">Confirm Reset</button>
    </div>
  </div>`;
}

export function modalExport(text) {
  return `<div class="modal-card">
    <div class="card-head"><h3>Export save</h3><button type="button" class="icon-btn" data-action="closeModal">✕</button></div>
    <p class="muted small">Copy this text somewhere safe. Import it on any device.</p>
    <textarea class="save-text" readonly>${esc(text)}</textarea>
    <button type="button" class="btn primary" data-action="copySave" data-text="save">Copy</button>
  </div>`;
}

export function modalImport() {
  return `<div class="modal-card">
    <div class="card-head"><h3>Import save</h3><button type="button" class="icon-btn" data-action="closeModal">✕</button></div>
    <p class="muted small">Paste an exported save. It is validated and migrated before it replaces this game.</p>
    <textarea class="save-text" id="import-text" placeholder="Paste save JSON here"></textarea>
    <div class="panel-actions">
      <button type="button" class="btn primary" data-action="confirmImport">Import</button>
      <button type="button" class="btn ghost" data-action="closeModal">Cancel</button>
    </div>
  </div>`;
}

export function modalCurrency(state, currencyId) {
  const meta = CURRENCIES[currencyId];
  const rate = incomeForCurrency(state, currencyId);
  const earned = state.stats.earned?.[currencyId] ?? 0;
  const spent = state.stats.spent?.[currencyId] ?? 0;
  const districts = DISTRICTS.filter((district) => district.currency === currencyId && state.districts[district.id]?.unlocked);
  return `<div class="modal-card">
    <div class="card-head"><h3>${esc(meta.name)}</h3><button type="button" class="icon-btn" data-action="closeModal">✕</button></div>
    <div class="currency-hero" style="--c:${meta.color}"><span>${meta.symbol}</span><strong>${Math.round(balanceOf(state, currencyId)).toLocaleString('en-US')}</strong><small>exact balance</small></div>
    <div class="kv">
      <span>Income</span><strong>${money(currencyId, rate)}/s</strong>
      <span>Lifetime earned</span><strong>${money(currencyId, earned)}</strong>
      <span>Lifetime spent</span><strong>${money(currencyId, spent)}</strong>
      <span>Districts</span><strong>${districts.map((district) => esc(district.name)).join(', ') || 'None'}</strong>
    </div>
    <p class="muted small">Each district pays in its own currency. Convert upward in Store → Currencies; progress still comes from opening and upgrading businesses.</p>
  </div>`;
}

export function modalStorePurchase(packageId) {
  const entry = storePackage(packageId);
  if (!entry) return '<div class="modal-card"><p>Unknown package.</p></div>';
  const meta = CURRENCIES[entry.category] ?? CURRENCIES.gems;
  const total = packageTotal(entry);
  const exact = (value) => Math.round(value).toLocaleString('en-US');
  return `<div class="modal-card store-confirm">
    <div class="card-head"><h3>Confirm ${esc(entry.name)}</h3><button type="button" class="icon-btn" data-action="cancelStorePurchase">✕</button></div>
    <div class="store-confirm-hero" style="--c:${meta.color}">
      <span>${meta.symbol}</span>
      <div><strong>${exact(total)} ${esc(meta.name)}</strong><small>${entry.bonus > 0 ? `${exact(entry.base)} base + ${exact(entry.bonus)} bonus` : 'Base pack, no bonus'}</small></div>
    </div>
    <div class="kv">
      <span>Package</span><strong>${esc(entry.name)}</strong>
      <span>Base quantity</span><strong>${exact(entry.base)} ${esc(meta.name)}</strong>
      <span>Bonus quantity</span><strong>${entry.bonus > 0 ? `+${exact(entry.bonus)}` : 'None'}</strong>
      <span>Total quantity</span><strong>${exact(total)} ${esc(meta.name)}</strong>
      <span>Price</span><strong>${esc(storePriceLabel(entry))}</strong>
    </div>
    <p class="store-warning">This is a prototype. No payment method is connected, so confirming will not charge money, contact a payment provider or add currency.</p>
    <div class="panel-actions">
      <button type="button" class="btn ghost" data-action="cancelStorePurchase">Cancel</button>
      <button type="button" class="btn primary" data-action="confirmStorePurchase" data-id="${entry.id}">Confirm — no charge</button>
    </div>
  </div>`;
}

export function modalStoreUnavailable(packageId) {
  const entry = storePackage(packageId);
  const meta = entry ? CURRENCIES[entry.category] ?? CURRENCIES.gems : null;
  return `<div class="modal-card store-confirm">
    <div class="card-head"><h3>Purchases unavailable</h3></div>
    <p class="store-notice">${STORE_NOTICE}</p>
    ${entry ? `<p class="muted small">${esc(entry.name)} · ${packageTotal(entry).toLocaleString('en-US')} ${esc(meta.name)} · ${esc(storePriceLabel(entry))} — nothing was charged and no currency was added.</p>` : ''}
    <button type="button" class="btn primary" data-action="closeStoreNotice">Back to store</button>
  </div>`;
}

export function modalBuyBuilding(state, businessId) {
  const snapshot = businessSnapshot(state, businessId);
  const price = snapshot.buyout.price;
  const weeks = price / Math.max(1, snapshot.rent);
  return `<div class="modal-card">
    <div class="card-head"><h3>Buy ${esc(snapshot.def.name)}</h3><button type="button" class="icon-btn" data-action="closeModal">✕</button></div>
    <p class="muted small">You become the landlord. The weekly lease ends immediately and the business gains a permanent +5% output.</p>
    <div class="kv">
      <span>Price</span><strong>${money(snapshot.currency, price)}</strong>
      <span>Weekly lease removed</span><strong>${money(snapshot.currency, snapshot.rent)}</strong>
      <span>Payback</span><strong>${weeks.toFixed(1)} weeks</strong>
      <span>Your balance</span><strong>${money(snapshot.currency, balanceOf(state, snapshot.currency))}</strong>
    </div>
    ${snapshot.stationsBuilt < 5 ? '<p class="muted small">Build at least 5 of 6 stations first (75%).</p>' : ''}
    ${snapshot.leaseStatus !== 'current' ? '<p class="muted small">The lease is in arrears. Pay it off first — buying the building does not cancel overdue rent.</p>' : ''}
    <div class="panel-actions">
      <button type="button" class="btn gold" data-action="confirmBuyBuilding" data-id="${businessId}" ${canPay(state, snapshot.currency, price) && snapshot.leaseStatus === 'current' ? '' : 'disabled'}>Buy for ${money(snapshot.currency, price)}</button>
      <button type="button" class="btn ghost" data-action="closeModal">Not yet</button>
    </div>
  </div>`;
}

export function modalUnlockDistrict(state, districtId) {
  const info = districtUnlockInfo(state, districtId);
  const cityId = state.world?.activeCityId;
  const trait = MapMech.districtTerrainForCityId(cityId, districtId);
  const seed = info.district.seed;
  return `<div class="modal-card map-sheet">
    <div class="card-head"><h3>Expand into ${esc(info.district.name)}</h3><button type="button" class="icon-btn" data-action="closeModal">✕</button></div>
    <p class="muted small">${esc(info.district.description)}</p>
    <div class="map-sheet-preview"><span aria-hidden="true">${trait.icon}</span><div><strong>${esc(trait.label)}</strong><small>${esc(trait.blurb)}</small></div></div>
    <div class="stat-row">
      ${stat('Terrain effect', esc(MapMech.terrainBadge(trait).replace(`${trait.icon} ${trait.label}`, '').replace(/^ · /, '')) || 'No bonus')}
      ${stat('Seed capital', money(seed.currency, seed.amount))}
      ${stat('New businesses', `${info.district.businessCount ?? 0} plots`)}
    </div>
    <div class="checks">${info.checks.map((check) => `<div class="check ${check.met ? 'met' : ''}"><span class="check-mark">${check.met ? '✓' : '•'}</span><span>${esc(check.label)}</span><strong>${check.format(check.actual)} / ${check.format(check.required)}</strong></div>`).join('')}</div>
    <div class="panel-actions">
      <button type="button" class="btn primary" data-action="confirmUnlockDistrict" data-id="${districtId}" ${info.canUnlock ? '' : 'disabled'}>${info.canUnlock ? `Expand district — ${money(info.currency, info.cost ?? 0)}` : 'Expand district'}</button>
      <button type="button" class="btn ghost" data-action="closeModal">Later</button>
    </div>
  </div>`;
}

/** Build a bridge, ferry dock or monorail link between two districts. */
export function modalTransitLink(state, cityId, link) {
  const quote = MapMech.transitQuote(state, cityId, link);
  const from = DISTRICT_BY_ID[link.fromId];
  const to = DISTRICT_BY_ID[link.toId];
  const fromTrait = MapMech.districtTerrainForCityId(cityId, link.fromId);
  const toTrait = MapMech.districtTerrainForCityId(cityId, link.toId);
  const bonus = Math.round(quote.bonusPct * 100);
  return `<div class="modal-card map-sheet">
    <div class="card-head"><h3>${esc(link.label)}</h3><button type="button" class="icon-btn" data-action="closeModal">✕</button></div>
    <p class="muted small">${quote.built
      ? `This ${esc(link.label.toLowerCase())} already joins ${esc(from?.name ?? '')} and ${esc(to?.name ?? '')}. Both districts earn +${bonus}% while it stands.`
      : `Build the ${esc(link.label.toLowerCase())} to join ${esc(from?.name ?? '')} (${esc(fromTrait.label)}) and ${esc(to?.name ?? '')} (${esc(toTrait.label)}). Linked districts earn +${bonus}% income.`}</p>
    <div class="map-route-preview"><span>${esc(from?.name ?? 'District')}<small>${esc(fromTrait.icon)} ${esc(fromTrait.label)}</small></span><b aria-hidden="true">→</b><span>${esc(to?.name ?? 'District')}<small>${esc(toTrait.icon)} ${esc(toTrait.label)}</small></span></div>
    <div class="stat-row">
      ${stat('Cost', quote.built ? 'Built' : money(quote.currency, quote.cost))}
      ${stat('Linked bonus', `+${bonus}%`)}
      ${stat('Terrain', `${esc(fromTrait.icon)} ${esc(fromTrait.label)}`)}
    </div>
    ${quote.locked && !quote.built ? '<div class="panel-note">Unlock one of these districts before the connector can be built.</div>' : ''}
    <div class="panel-actions">
      ${quote.built
        ? '<button type="button" class="btn primary" data-action="closeModal">Close</button>'
        : `<button type="button" class="btn primary" data-action="buildTransit" data-id="${esc(link.id)}" ${quote.affordable ? '' : 'disabled'}>Build ${esc(link.label)} — ${money(quote.currency, quote.cost)}</button>`}
      ${quote.built ? '' : `<span class="map-sheet-note">${quote.gates.length} linked district${quote.gates.length === 1 ? '' : 's'} · +${bonus}% each</span>`}
      <button type="button" class="btn ghost" data-action="closeModal">Later</button>
    </div>
  </div>`;
}

/** Landmark mega-project: the three stages, their perks and the next cost. */
export function modalLandmark(state, cityId, cityNumber) {
  const entry = cityMapEntry(cityNumber);
  const stage = MapMech.landmarkStage(state, cityId);
  const quote = MapMech.landmarkUpgradeQuote(state, cityId);
  const perks = MapMech.landmarkPerks(state, cityId);
  const stages = MapMech.landmarkStages();
  const active = [perks.incomePct ? `+${Math.round(perks.incomePct * 100)}% income` : '', perks.offlinePct ? `+${Math.round(perks.offlinePct * 100)}% offline` : '', perks.upgradePct ? `−${Math.round(perks.upgradePct * 100)}% upgrades` : ''].filter(Boolean);
  return `<div class="modal-card map-sheet landmark-sheet">
    <div class="card-head"><h3>${esc(entry.landmark.name)}</h3><button type="button" class="icon-btn" data-action="closeModal">✕</button></div>
    <p class="muted small">${esc(entry.landmark.name)} anchors ${esc(entry.name)}. Each stage changes the monument and unlocks a city-wide perk.</p>
    <div class="landmark-preview" aria-hidden="true">🏛️</div>
    <div class="stage-bar" aria-label="Landmark stage ${stage} of 3">
      ${stages.map((item) => `<i class="${stage >= item.step ? 'on' : ''}" title="Stage ${item.step}: ${esc(item.name)}"></i>`).join('')}
    </div>
    <p class="stage-caption"><strong>Stage ${stage}/3</strong><span>${stage === 3 ? 'Mega-project complete' : `Next: ${esc(quote.next.name)}`}</span></p>
    <div class="stat-row">
      ${stat('Current buffs', active.length ? active.join(' · ') : 'None yet')}
      ${stat('Next stage', quote.maxed ? 'MAX' : `${esc(quote.next.name)} · ${esc(quote.next.perk.label)}`)}
      ${stat('Next cost', quote.maxed ? 'MAX' : money(quote.currency, quote.cost))}
    </div>
    <div class="checks">
      ${stages.map((item) => {
        const reached = stage >= item.step;
        const next = stage + 1 === item.step;
        return `<div class="check ${reached ? 'met' : ''}">
          <span class="check-mark">${reached ? '✓' : next ? '•' : '○'}</span>
          <span>${esc(item.icon)} ${esc(item.name)}${next ? ` — ${money(quote.currency, quote.cost)}` : ''}<br><small class="muted">${esc(item.perk.label)}</small></span>
          <strong>${reached ? 'Built' : next ? 'Next' : 'Locked'}</strong>
        </div>`;
      }).join('')}
    </div>
    <div class="panel-actions">
      ${quote.maxed
        ? '<button type="button" class="btn primary" data-action="closeModal">Close</button>'
        : `<button type="button" class="btn primary" data-action="upgradeLandmark" ${quote.affordable ? '' : 'disabled'}>${stage === 0 ? 'Construct' : 'Upgrade stage'} — ${money(quote.currency, quote.cost)}</button>`}
      <button type="button" class="btn ghost" data-action="closeModal">Later</button>
    </div>
  </div>`;
}

/** Frontier node action card: reward preview, zone and a gold Deploy button. */
export function modalDiscovery(state, node) {
  const quote = MapMech.discoveryQuote(state, state.world?.activeCityId, node);
  if (!quote.ok) return '';
  return `<div class="modal-card map-sheet">
    <div class="card-head"><h3>${quote.icon} ${esc(quote.label)}</h3><button type="button" class="icon-btn" data-action="closeModal">✕</button></div>
    <p class="muted small">${quote.kind === 'expedition'
      ? `Send a survey team into the cleared sector around ${esc(quote.cityName)}. Expedition caches pay double Gems.`
      : `A sealed cache left inside the cleared fog around ${esc(quote.cityName)}.`}</p>
    <div class="map-sheet-preview"><span aria-hidden="true">${quote.icon}</span><div><strong>${quote.kind === 'expedition' ? 'Frontier expedition' : 'Hidden treasure'}</strong><small>No timer — the cache waits until claimed.</small></div></div>
    <div class="stat-row">
      ${stat('Gems', `❖ ${formatNumber(quote.gems)}`)}
      ${stat('Cash warp', money('cash', quote.cash))}
      ${stat('Status', quote.claimed ? 'Claimed' : 'Ready')}
    </div>
    <div class="panel-actions">
      ${quote.claimed
        ? '<button type="button" class="btn primary" data-action="closeModal">Close</button>'
        : `<button type="button" class="btn primary" data-action="deployDiscovery">${quote.kind === 'expedition' ? 'Deploy expedition' : 'Recover cache'}</button>`}
      <button type="button" class="btn ghost" data-action="closeModal">Later</button>
    </div>
  </div>`;
}

/** Map event action card: live countdown, reward preview and Resolve. */
export function modalMapEvent(state, eventId, now = Date.now()) {
  const quote = MapMech.mapEventQuote(state, state.world?.activeCityId, eventId, now);
  if (!quote.ok) return '';
  const district = DISTRICT_BY_ID[quote.districtId];
  return `<div class="modal-card map-sheet">
    <div class="card-head"><h3>${quote.icon} ${esc(quote.label)}</h3><button type="button" class="icon-btn" data-action="closeModal">✕</button></div>
    <p class="muted small">${esc(quote.blurb)} ${district ? `Reported in ${esc(district.name)}.` : ''}</p>
    <div class="map-sheet-preview"><span aria-hidden="true">${quote.icon}</span><div><strong data-map-countdown data-until="${quote.expiresAt}">${quote.active ? fmtTime(quote.remainingMs) : 'Expired'}</strong><small>${quote.active ? 'left to resolve' : 'this hazard has passed'}</small></div></div>
    <div class="stat-row">
      ${stat('Burst Gems', `❖ ${formatNumber(quote.gems)}`)}
      ${stat('Overdrive', `×${quote.overdriveMultiplier} for ${fmtTime(quote.overdriveMs)}`)}
      ${stat('Status', quote.active ? 'Active' : 'Expired')}
    </div>
    <div class="panel-actions">
      <button type="button" class="btn primary" data-action="resolveMappedEvent" data-id="${esc(eventId)}" ${quote.active ? '' : 'disabled'}>Resolve event</button>
      <button type="button" class="btn ghost" data-action="closeModal">Later</button>
    </div>
  </div>`;
}

/** A fenced blueprint plot: the golden key is an expansion lead, not loose loot. */
export function modalBlueprintPlot(state, item) {
  const district = DISTRICT_BY_ID[item?.districtId];
  const trait = MapMech.districtTerrainForCityId(state.world?.activeCityId, item?.districtId);
  const progress = MapMech.scavengerProgress(state, state.world?.activeCityId);
  return `<div class="modal-card map-sheet">
    <div class="card-head"><h3>🔑 Fenced blueprint plot</h3><button type="button" class="icon-btn" data-action="closeModal">✕</button></div>
    <div class="map-sheet-preview"><span aria-hidden="true">🔑</span><div><strong>Expansion survey</strong><small>Stakes and survey lines mark a possible expansion. The key is the claim token.</small></div></div>
    <div class="stat-row">
      ${stat('District', esc(district?.name ?? 'Unknown'))}
      ${stat('Terrain', `${trait.icon} ${trait.label}`)}
      ${stat('Set progress', `${progress.found}/${progress.required}`)}
    </div>
    <p class="muted small">${esc(trait.blurb)} Claim the key to add it to the city stamp set and earn Gems. The set completes when every collectible in this city is found.</p>
    <div class="panel-actions">
      <button type="button" class="btn gold" data-action="claimBlueprintKey" data-id="${esc(item?.id ?? '')}" data-district="${esc(item?.districtId ?? '')}">Claim key</button>
      <button type="button" class="btn ghost" data-action="closeModal">Not yet</button>
    </div>
  </div>`;
}

/** The 25-city collectible book, with every earned permanent bonus. */
export function modalStampBook(state) {
  const rows = MapMech.scavengerBook(state);
  const completed = rows.filter((row) => row.completed).length;
  const bonus = MapMech.scavengerPrestigeBonus(state);
  return `<div class="modal-card stamp-book">
    <div class="card-head"><h3>City Explorer Stamp Book</h3><button type="button" class="icon-btn" data-action="closeModal">✕</button></div>
    <p class="muted small">Find every subtle collectible in a city to stamp its page. Each completed city permanently raises your prestige multiplier.</p>
    <div class="stamp-total"><strong>${completed}/25</strong><span>cities stamped</span><strong>+${Math.round(bonus * 100)}%</strong><span>permanent prestige bonus</span></div>
    <div class="stamp-grid">
      ${rows.map((row) => `<div class="stamp-row ${row.completed ? 'is-stamped' : ''}">
        <span class="stamp-name"><b>${row.number}</b> ${esc(row.name)}</span>
        <span class="stamp-pips" aria-label="${row.found} of ${row.required} found">${'●'.repeat(row.found)}${'○'.repeat(Math.max(0, row.required - row.found))}</span>
        <strong>${row.found}/${row.required}</strong>
        ${row.completed ? `<span class="stamp-bonus">+${Math.round(row.bonusPct * 100)}%</span>` : '<span class="stamp-bonus muted">—</span>'}
      </div>`).join('')}
    </div>
    <div class="panel-actions"><button type="button" class="btn primary" data-action="closeModal">Close</button></div>
  </div>`;
}

export { fmtTime, bar, pct };
