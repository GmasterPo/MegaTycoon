/**
 * World map, prestige and Crisis Bunker screens. Kept separate from the city
 * screens so the normal tycoon UI stays focused and the 25-city map can evolve
 * without touching business panels.
 */

import { BUSINESS_BY_ID, CURRENCIES, DISTRICT_BY_ID, formatNumber } from '../data/config.js';
import { CITIES, PRESTIGE, cityById, prestigeMultiplier } from '../data/world.js';
import { cityDisplayName } from '../data/cityGen.js';
import { BUNKERS } from '../data/bunkers.js';
import { MANAGER_TIERS, managerTierDef } from '../data/managers.js';
import { TRADE } from '../data/trade.js';
import { prestigeInfo } from '../core/meta.js';
import { activeCitySummary, cityAttention, cityDamageReport, cityOverview, worldAttention } from '../core/world.js';
import {
  incomingIncident,
  insuranceQuote,
  reinforcementQuote,
  sirensQuote,
} from '../core/incidentSupport.js';
import { bunkerInfo, bunkerShop, buildingCost } from '../core/bunkers.js';
import { balanceOf, money } from '../core/economy.js';
import { managerSummary, managerOf } from '../core/managers.js';
import {
  supplyContractQuote,
  supplyRoutesForCity,
  tradeMultiplier,
  tradeRouteCost,
  canCreateTradeRoute,
  tradeRoutes,
} from '../core/trade.js';

const esc = (value) =>
  String(value ?? '').replace(/[&<>"']/g, (character) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[character]));

function fmtDuration(ms) {
  if (ms === null || ms === undefined) return '—';
  const total = Math.max(0, Math.ceil(Number(ms) / 1000));
  const days = Math.floor(total / 86400);
  const hours = Math.floor((total % 86400) / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${String(minutes).padStart(2, '0')}m`;
  if (minutes > 0) return `${minutes}m ${String(seconds).padStart(2, '0')}s`;
  return `${seconds}s`;
}

function pct(value) {
  return `${Math.round(Math.max(0, Math.min(1, Number(value) || 0)) * 100)}%`;
}

function bar(value, tone = '') {
  return `<div class="bar ${tone}"><i style="width:${Math.max(0, Math.min(1, Number(value) || 0)) * 100}%"></i></div>`;
}

function tag(text, tone = '') {
  return `<span class="tag ${tone}">${esc(text)}</span>`;
}

function cityMoney(cityId, amount) {
  const city = cityById(cityId);
  return money(city?.currency ?? 'cash', amount ?? 0);
}

function currencyMeta(id) {
  return CURRENCIES[id] ?? CURRENCIES.cash;
}

/* -------------------------------------------------------------- world map */

export function worldScreen(state, now = Date.now(), options = {}) {
  const info = prestigeInfo(state);
  const current = cityById(state.world?.activeCityId) ?? CITIES[0];
  const currentSummary = activeCitySummary(state, now);
  const bunkers = ['alpha', 'omega'].map((id) => bunkerInfo(state, id, now)).filter(Boolean);
  const filter = options.filter ?? 'all';
  const attention = worldAttention(state, now);
  // The top desk button covers every unlocked city, so it opens the first
  // city that actually needs attention (or the current city when quiet).
  const deskCityId = attention.rows.find((row) => row.needsAttention > 0)?.cityId ?? current.id;
  const routeCount = tradeRoutes(state).length;
  const idle = state.crisis?.idle;
  const liveWeather = idle?.weather?.status === 'active' && Number(idle.weather.endsAt) > now ? idle.weather : null;
  const liveKaiju = idle?.kaiju?.status === 'active' && Number(idle.kaiju.endsAt) > now ? idle.kaiju : null;
  const sirens = sirensQuote(state, now);
  const warning = incomingIncident(state, now);
  const sirenCard = !sirens.unlocked
    ? ''
    : warning
      ? `<div class="world-incident is-warning">
        <span class="world-incident-icon">${warning.icon}</span>
        <div class="world-incident-copy"><strong>${esc(warning.label)} in ${fmtDuration(warning.inMs)}</strong><small>${esc(warning.detail)}</small></div>
        <button type="button" class="btn tiny primary" data-action="openIncidentDesk" data-id="${current.id}">Reinforce</button>
      </div>`
      : `<div class="world-incident is-quiet">
        <span class="world-incident-icon">🛰</span>
        <div class="world-incident-copy"><strong>Sirens listening</strong><small>No incident inside the warning window</small></div>
        ${tag('SIRENS', 'good')}
      </div>`;
  const incidentCards = [
    liveKaiju ? `<div class="world-incident is-kaiju"><span class="world-incident-icon">${liveKaiju.icon ?? '🦖'}</span><div class="world-incident-copy"><strong>${esc(liveKaiju.label ?? 'Kaiju attack')} is attacking ${esc(current.name)}</strong><small>${liveKaiju.businessIds?.length ?? 0} ${liveKaiju.businessIds?.length === 1 ? 'business' : 'businesses'} hit · active for ${fmtDuration(Number(liveKaiju.endsAt) - now)} more</small></div>${tag('KAIJU', 'bad')}</div>` : '',
    liveWeather ? `<div class="world-incident is-weather"><span class="world-incident-icon">${liveWeather.icon ?? '⛈'}</span><div class="world-incident-copy"><strong>${esc(liveWeather.label ?? 'Severe weather')} over ${esc(DISTRICT_BY_ID[liveWeather.districtId]?.name ?? current.name)}</strong><small>${liveWeather.businessIds?.length ?? 0} ${liveWeather.businessIds?.length === 1 ? 'business' : 'businesses'} hit · active for ${fmtDuration(Number(liveWeather.endsAt) - now)} more</small></div>${tag('WEATHER', 'warn')}</div>` : '',
  ].filter(Boolean).join('');

  const cityCards = CITIES.map((city) => {
    const overview = cityOverview(state, city.id, now);
    const record = overview.record;
    const locked = !overview.unlocked;
    const summary = overview.summary;
    const isCurrent = overview.active;
    const attentionInfo = cityAttention(state, city.id, now);
    const away = record?.away;
    const managerTier = Number(record?.manager?.tier) || 0;
    const managerDef = managerTierDef(managerTier);
    const routeBonus = tradeMultiplier(state, city.id) - 1;
    const deskCount = (attentionInfo?.incidents ?? 0) + (attentionInfo?.damaged ?? 0);
    const attentionTitle = [
      attentionInfo?.strikes ? `${attentionInfo.strikes} active strike${attentionInfo.strikes === 1 ? '' : 's'}` : '',
      attentionInfo?.foreclosures ? `${attentionInfo.foreclosures} lease notice${attentionInfo.foreclosures === 1 ? '' : 's'}` : '',
      attentionInfo?.destroyed ? `${attentionInfo.destroyed} ruined building${attentionInfo.destroyed === 1 ? '' : 's'}` : '',
      attentionInfo?.kaiju ? 'Kaiju attack' : '',
      attentionInfo?.weather ? 'Severe weather' : '',
      attentionInfo?.damaged ? `${attentionInfo.damaged} damaged business${attentionInfo.damaged === 1 ? '' : 'es'}` : '',
    ].filter(Boolean).join(' · ');
    const visible = filter === 'all'
      || (filter === 'away' && (away?.amount ?? 0) > 0)
      || (filter === 'attention' && (attentionInfo?.needsAttention ?? 0) > 0)
      || (filter === 'managed' && managerTier > 0);
    if (!visible) return '';
    const awayLabel = away && away.amount > 0 ? `⏳ +${money(away.currency ?? city.currency, away.amount)} away` : '';
    const awayTitle = away && away.amount > 0
      ? `Earned while away: ${Object.entries(away.amounts ?? {}).map(([currency, amount]) => `${currencyMeta(currency).symbol}${formatNumber(amount)} ${currencyMeta(currency).name}`).join(' · ')}`
      : '';
    const attentionTag = attentionInfo?.strikes
      ? tag('⚠ STRIKE', 'bad')
      : attentionInfo?.kaiju
        ? tag('🦖 KAIJU', 'bad')
        : attentionInfo?.weather
          ? tag('☔ WEATHER', 'warn')
          : attentionInfo?.foreclosures
            ? tag('⚠ NOTICE', 'warn')
            : attentionInfo?.destroyed
              ? tag('🔥 REBUILD', 'bad')
              : attentionInfo?.damaged
                ? tag('🔧 DAMAGE', 'warn')
                : tag('OPEN', 'good');
    return `<article class="world-city ${isCurrent ? 'is-current' : ''} ${locked ? 'is-locked' : ''} ${attentionInfo?.needsAttention ? 'has-attention' : ''}" style="--c:${city.color}">
      <button type="button" class="world-city-open" data-action="${locked ? 'worldLockedCity' : 'travelCity'}" data-id="${city.id}" ${locked ? 'aria-disabled="true"' : ''}>
        <span class="world-city-top">
          <span class="world-city-icon">${city.icon}</span>
          <span class="world-city-copy">
            <strong>${esc(cityDisplayName(city.number, city.name))}</strong>
            <small>${esc(city.region)} · ${esc(currencyMeta(city.currency).name)}</small>
          </span>
          <span class="world-city-status">${isCurrent ? tag('HERE', 'good') : locked ? tag(`🔒 P${city.prestigeRequirement}`, 'warn') : attentionTag}</span>
        </span>
        <span class="world-city-spec" title="${esc(city.specialization?.description ?? '')}">${esc(city.specialization?.name ?? 'Local economy')} · ${esc(city.specialization?.description ?? '')}</span>
        ${summary
          ? `<span class="world-city-stats"><span>${cityMoney(city.id, summary.income)}/s</span><span>${summary.open} open</span><span>${summary.owned} owned</span></span>`
          : `<span class="world-city-stats">${locked ? `Reach Prestige ${city.prestigeRequirement}` : 'Unvisited · ready to found'}</span>`}
        <span class="world-city-badges">
          ${!isCurrent && !locked && awayLabel ? `<span class="world-city-away" title="${esc(awayTitle)}">${awayLabel}</span>` : ''}
          ${attentionInfo?.needsAttention ? `<span class="world-city-damage" title="${esc(attentionTitle)}">⚠ ${attentionInfo.needsAttention} attention</span>` : ''}
          ${routeBonus > 0 ? `<span class="world-city-route" title="Trade routes add income to both cities">⇄ +${Math.round(routeBonus * 100)}% trade</span>` : ''}
        </span>
        <span class="world-city-progress">${bar(summary ? Math.min(1, summary.operational / Math.max(1, summary.businesses)) : 0)}</span>
      </button>
      ${!locked ? `<div class="world-city-actions">
        <button type="button" class="world-city-manage ${managerTier ? 'is-managed' : ''}" data-action="manageCity" data-id="${city.id}">${managerTier ? `⚑ ${esc(managerDef?.name ?? 'Managed')}` : '⚑ Hire manager'}</button>
        ${deskCount > 0 ? `<button type="button" class="world-city-manage" data-action="openIncidentDesk" data-id="${city.id}">🛡 Incident desk · ${deskCount}</button>` : ''}
      </div>` : ''}
    </article>`;
  }).filter(Boolean).join('');

  const filters = [
    ['all', `All ${attention.cities}`],
    ['away', `Away ${attention.awayCities}`],
    ['attention', `Attention ${attention.needsAttention}`],
    ['managed', `Managed ${attention.managed}`],
  ];
  const filterRow = filters.map(([id, label]) => `<button type="button" class="world-filter-chip ${filter === id ? 'is-active' : ''}" data-action="setWorldFilter" data-id="${id}">${esc(label)}</button>`).join('');

  const visibleBunkers = bunkers.filter((bunker) => bunker.unlocked);
  const bunkerCards = visibleBunkers.map((bunker) => {
    const def = bunker.def;
    const status = bunker.status === 'completed'
      ? 'COMPLETED'
      : bunker.status === 'active'
        ? 'IN PROGRESS'
        : bunker.status === 'failed'
          ? 'COOLDOWN'
          : 'READY';
    return `<article class="world-bunker" style="--c:${def.color}">
      <div class="world-bunker-icon">${def.icon}</div>
      <div class="world-bunker-copy">
        <span class="eyebrow">HIDDEN CHALLENGE · PRESTIGE ${def.prestigeRequirement}</span>
        <strong>${esc(def.name)}</strong>
        <small>${esc(def.tagline)} · ${bunker.progress.done}/15 stabilized</small>
        ${bunker.status === 'active' ? `<span class="world-bunker-timer">⏳ ${fmtDuration(bunker.remainingMs)} left · ${pct(bunker.progress.percent)} complete</span>` : ''}
        ${bunker.status === 'failed' ? `<span class="world-bunker-timer bad">Cooldown ${fmtDuration(bunker.cooldownMs)}</span>` : ''}
        ${bunker.status === 'completed' ? `<span class="world-bunker-timer good">👍 ${formatNumber(def.rewardGems)} Gems ready every 24h</span>` : ''}
      </div>
      <div class="world-bunker-actions">
        ${tag(status, bunker.status === 'completed' ? 'gold' : bunker.status === 'failed' ? 'bad' : '')}
        <button type="button" class="btn small ${bunker.status === 'completed' ? 'ghost' : 'primary'}" data-action="enterBunker" data-id="${def.id}" ${bunker.cooldownMs > 0 ? 'disabled' : ''}>${bunker.status === 'completed' ? 'Open command' : bunker.cooldownMs > 0 ? 'Locked' : 'Enter'}</button>
      </div>
    </article>`;
  }).join('');

  return `
  <section class="world-hero">
    <div>
      <span class="eyebrow">GLOBAL TYCOON NETWORK</span>
      <h3>${esc(cityDisplayName(current.number, current.name))}</h3>
      <p>${esc(current.tagline)} · ${esc(currencyMeta(current.currency).name)}</p>
      <div class="world-hero-tags">
        ${tag(`PRESTIGE ${info.level}`, 'gold')}
        ${tag(`×${info.multiplier.toFixed(2)} INCOME`, '')}
        ${tag(`${info.unlockedCount}/25 CITIES`, '')}
      </div>
      <div class="world-hero-actions">
        <button type="button" class="btn tiny ghost" data-action="openIncidentDesk" data-id="${deskCityId}" aria-label="Global incident desk · ${attention.needsAttention} needing attention">🛡 Global incident desk · <span class="world-desk-badge">${attention.needsAttention}</span></button>
        ${sirens.active ? tag(`🛰 SIRENS ${fmtDuration(sirens.remainingMs)}`, 'good') : ''}
      </div>
    </div>
    <div class="world-hero-stats">
      <div><small>City income</small><strong>${cityMoney(current.id, currentSummary.income)}/s</strong></div>
      <div><small>Open businesses</small><strong>${currentSummary.open}</strong></div>
      <div><small>Owned</small><strong>${currentSummary.owned}</strong></div>
      <div><small>Prestige run</small><strong>${info.maxed ? 'MAXED' : `${formatNumber(info.earned)} / ${formatNumber(info.progressTarget)}`}</strong></div>
    </div>
  </section>

  <section class="prestige-panel ${info.eligible ? 'is-eligible' : ''}">
    <div class="prestige-copy">
      <span class="eyebrow">EMPIRE PRESTIGE</span>
      <h3>${info.maxed ? 'Maximum prestige reached' : `Reach Prestige ${info.nextLevel}`}</h3>
      <p>${info.maxed ? 'All 25 cities are unlocked and every prestige bonus is active.' : `Fund all ${info.districtsRequired} districts of City 1 this run to restart at City 1, District 1 with a permanent ×${info.nextMultiplier.toFixed(2)} income multiplier.`}</p>
      ${bar(info.maxed ? 1 : info.progress, info.eligible ? 'gold' : '')}
      <div class="prestige-district-chips">
        ${info.districts.map((district) => `<span class="prestige-district-chip ${district.met ? 'is-met' : ''}" style="--c:${district.accent}" title="${esc(district.name)} · ${formatNumber(district.earned)} / ${formatNumber(district.target)} ${esc(currencyMeta(district.currency).name)}">${district.met ? '✓' : district.unlocked ? '◔' : '🔒'} ${esc(district.districtName)}</span>`).join('')}
      </div>
      <div class="prestige-next">
        <span>${info.maxed ? 'All 25 cities unlocked' : `Districts funded ${info.districtsMet}/${info.districtsRequired}`}</span>
        <span>${info.maxed ? '' : info.unlockCities.length ? `Unlocks next: ${info.unlockCities.map((city) => city.name).join(', ')}` : info.nextLockedCity ? `Next city: ${info.nextLockedCity.name}` : 'All cities unlocked'}</span>
      </div>
    </div>
    <div class="prestige-action">
      <span class="prestige-multiplier">×${info.multiplier.toFixed(2)}</span>
      <small>current multiplier</small>
      <button type="button" class="btn gold" data-action="openPrestige" aria-haspopup="dialog" ${info.maxed || !info.eligible ? 'disabled' : ''}>${info.maxed ? 'Maxed' : info.eligible ? 'Prestige' : 'Locked'}</button>
    </div>
  </section>

  <div class="world-map-head">
    <div><span class="eyebrow">THE 25-CITY EMPIRE</span><h3>Empire Cities</h3></div>
    <div class="world-map-tools">
      <span class="muted">Unlocks are permanent · city progress resets on prestige</span>
      <button type="button" class="btn tiny ghost" data-action="openTradeRoutes">⇄ Trade routes</button>
    </div>
  </div>
  <section class="world-idle-summary">
    <div><small>Away earnings</small><strong>${attention.awayCities} ${attention.awayCities === 1 ? 'city' : 'cities'}</strong></div>
    <div><small>Needs attention</small><strong class="${attention.needsAttention ? 'bad' : ''}">${attention.needsAttention}</strong></div>
    <div><small>Managed cities</small><strong>${attention.managed}</strong></div>
    <div><small>Trade network</small><strong>${routeCount}/${TRADE.maxRoutes}</strong></div>
    <div class="world-idle-summary-actions">
      <button type="button" class="btn tiny primary" data-action="openIdleReport">Idle report</button>
      <button type="button" class="btn tiny ghost" data-action="openTradeRoutes">Network</button>
    </div>
  </section>
  ${sirenCard || incidentCards ? `<section class="world-incidents">${sirenCard}${incidentCards}</section>` : ''}
  ${state.settings?.idleHintSeen ? '' : `<div class="world-onboarding">
    <span><strong>New to the network?</strong> Cities keep working while you are elsewhere. Open a city's manager to hire cover, and use the idle report to collect the full story.</span>
    <button type="button" class="btn tiny ghost" data-action="dismissIdleHint">Got it</button>
  </div>`}
  <div class="world-filter-row">${filterRow}</div>
  <div class="world-map-grid">${cityCards || '<p class="notice">No cities match this filter.</p>'}</div>

  ${visibleBunkers.length ? `<div class="world-bunker-head"><span class="eyebrow">CLASSIFIED</span><h3>Crisis Bunkers</h3></div><div class="world-bunker-grid">${bunkerCards}</div>` : ''}
  `;
}

/* -------------------------------------------------------------- managers */

/** Where the city's manager stands right now: unplaced, on standby or working. */
function managerPlacement(state, summary) {
  const city = summary.city;
  const current = summary.current;
  if (!current.tier) {
    return { tone: 'none', label: 'No manager placed', detail: 'Hire a manager to keep this city earning while you play elsewhere.' };
  }
  if (state.world?.activeCityId === city.id) {
    return { tone: 'waiting', label: `${current.name} placed · on standby`, detail: 'A manager only works while you are in another city.' };
  }
  return { tone: 'working', label: `${current.name} on duty`, detail: `Managing ${city.name} while you play elsewhere.` };
}

function managerCard(state, city, summary) {
  const current = summary.current;
  const next = summary.next;
  const placement = managerPlacement(state, summary);
  const active = state.world?.activeCityId === city.id;
  const visited = active || Boolean(summary.record?.snapshot);
  const missing = Math.max(0, summary.cost - summary.balance);
  const note = !visited
    ? `Visit ${city.name} first — manager costs come from that city's wallet.`
    : missing > 0
      ? `Needs ${money(city.currency, missing)} more in ${city.name}.`
      : '';
  return `<article class="manager-card is-${placement.tone}" style="--c:${city.color}">
    <div class="mc-head">
      <span class="mc-icon">${city.icon}</span>
      <div class="mc-copy"><strong>${esc(city.name)}</strong><small>${esc(city.region)} · ${esc(currencyMeta(city.currency).name)}</small></div>
      ${active ? tag('HERE', 'good') : ''}
      ${current.tier ? tag(`T${current.tier} ${current.name}`, 'gold') : tag('UNPLACED', 'warn')}
    </div>
    <div class="mc-placement">
      <span class="mc-dot" aria-hidden="true"></span>
      <div><strong>${esc(placement.label)}</strong><small>${esc(placement.detail)}</small></div>
    </div>
    <div class="mc-stats">
      <div><small>Idle efficiency</small><strong>${current.tier ? `+${Math.round(current.efficiencyBonus * 100)}%` : '—'}</strong></div>
      <div><small>Idle window</small><strong>${current.capBonusMs ? `+${fmtDuration(current.capBonusMs)}` : 'Base'}</strong></div>
      <div><small>Upkeep</small><strong>${current.tier ? `${Math.round(current.upkeepShare * 100)}%` : '—'}</strong></div>
    </div>
    ${next
      ? `<div class="mc-buy">
        <div><span>${money(city.currency, summary.cost)}</span><small>${money(city.currency, summary.balance)} available${note && !summary.canHire ? ' · ' : ''}${summary.canHire ? '' : esc(note)}</small></div>
        <button type="button" class="btn tiny ${summary.canHire ? 'primary' : 'ghost'}" data-action="hireManager" data-id="${city.id}" ${summary.canHire ? '' : 'disabled'}>${current.tier ? 'Upgrade to' : 'Hire'} ${esc(next.name)}</button>
      </div>`
      : '<p class="muted small">This city has the highest manager tier.</p>'}
  </article>`;
}

export function managersSubtitle(state) {
  const unlocked = CITIES.filter((city) => state.world?.cities?.[city.id]?.unlocked);
  const placed = unlocked.filter((city) => Number(state.world?.cities?.[city.id]?.manager?.tier) > 0);
  return `${placed.length} placed · ${unlocked.length}/${CITIES.length} cities`;
}

/** Manager tab: every unlocked city with its manager placement and next tier. */
export function managersScreen(state, now = Date.now()) {
  const unlocked = CITIES.filter((city) => state.world?.cities?.[city.id]?.unlocked);
  const rows = unlocked.map((city) => ({ city, summary: managerSummary(state, city.id) })).filter((row) => row.summary);
  const placed = rows.filter((row) => row.summary.current.tier > 0);
  const lockedCities = CITIES.length - unlocked.length;
  const upkeep = placed.reduce((sum, row) => sum + row.summary.current.upkeepShare, 0);
  const efficiency = placed.reduce((sum, row) => sum + row.summary.current.efficiencyBonus, 0);
  const windowBonus = placed.reduce((best, row) => Math.max(best, row.summary.current.capBonusMs), 0);

  return `<section class="manager-hero">
    <div>
      <span class="eyebrow">AUTOMATION</span>
      <h3>${placed.length ? `${placed.length} of ${rows.length} cities placed` : 'No manager placed yet'}</h3>
      <p>A manager keeps a city earning while you are in another city. Upkeep is a share of idle gross, never a separate bill.</p>
    </div>
    <div class="manager-hero-stats">
      <div><small>Placed</small><strong>${placed.length}/${rows.length}</strong></div>
      <div><small>Combined upkeep</small><strong>${upkeep ? `${Math.round(upkeep * 100)}%` : '—'}</strong></div>
      <div><small>Idle efficiency</small><strong>${efficiency ? `+${Math.round(efficiency * 100)}%` : '—'}</strong></div>
      <div><small>Idle window</small><strong>${windowBonus ? `+${fmtDuration(windowBonus)}` : 'Base'}</strong></div>
    </div>
  </section>
  <div class="manager-placements">
    ${rows.map((row) => managerCard(state, row.city, row.summary)).join('') || '<p class="notice">No cities unlocked yet.</p>'}
  </div>
  <p class="muted small">${lockedCities ? `${lockedCities} more ${lockedCities === 1 ? 'city' : 'cities'} unlock through prestige, and each one can hold its own manager. ` : ''}Managers are per city, never shared.</p>`;
}

/** Compact placement card shown in the city panel on the map. */
export function managerPlacementCard(state) {
  const city = cityById(state.world?.activeCityId);
  if (!city) return '';
  const summary = managerSummary(state, city.id);
  if (!summary) return '';
  const placement = managerPlacement(state, summary);
  return `<div class="manager-panel-card is-${placement.tone}" style="--c:${city.color}">
    <span class="mpc-icon">🧑‍💼</span>
    <div class="mpc-copy"><small>CITY MANAGER · ${esc(city.name)}</small><strong>${esc(placement.label)}</strong><span>${esc(placement.detail)}</span></div>
    <button type="button" class="btn tiny ghost" data-action="nav" data-screen="managers">Open</button>
  </div>`;
}

/* ---------------------------------------------------------------- bunker */

function bunkerBuildingCard(state, info, def, index, now) {
  const building = info.bunker.buildings[index];
  const meta = def.buildings[index];
  const cost = buildingCost(info.bunker, meta, index);
  const complete = building.owned && building.level >= meta.maxLevel;
  const canBuy = info.status === 'active' && !complete && info.bunker.balance >= cost;
  const levelText = building.owned ? `Lv ${building.level}/${meta.maxLevel}` : 'Not purchased';
  return `<article class="bunker-building ${complete ? 'is-complete' : building.owned ? 'is-owned' : ''}" style="--c:${meta.color}">
    <div class="bb-head"><span class="bb-icon">${meta.icon}</span><span class="bb-index">${String(index + 1).padStart(2, '0')}</span></div>
    <strong>${esc(meta.name)}</strong>
    <small>${levelText} · ${building.owned ? `+${formatNumber(meta.baseIncome * (1 + 0.22 * (building.level - 1)))}/s` : 'income inactive'}</small>
    ${bar(building.owned ? building.level / meta.maxLevel : 0, complete ? 'good' : '')}
    <div class="bb-foot">
      ${complete ? tag('STABILIZED', 'good') : `<span class="bunker-cost">${def.shopCurrency.symbol}${formatNumber(cost)}</span>`}
      <button type="button" class="btn tiny ${complete ? 'ghost' : canBuy ? 'primary' : 'ghost'}" data-action="buyBunkerBuilding" data-id="${def.id}" data-building="${meta.id}" ${canBuy ? '' : 'disabled'}>
        ${complete ? 'Complete' : building.owned ? 'Upgrade' : 'Buy'}
      </button>
    </div>
  </article>`;
}

export function bunkerScreen(state, id, now = Date.now()) {
  const info = bunkerInfo(state, id, now);
  if (!info) return '<p class="notice">Unknown bunker.</p>';
  const def = info.def;
  const bunker = info.bunker;
  const progress = info.progress;
  const shop = bunkerShop(state, id);
  const claims = (bunker.reward?.claims ?? []).slice(-8).reverse();
  const canAct = info.status === 'active';
  const statusText = {
    ready: 'READY TO ENTER',
    active: 'CHALLENGE ACTIVE',
    failed: 'FAILED — COOLDOWN',
    completed: 'STABILIZED',
    locked: 'LOCKED',
  }[info.status] ?? info.status.toUpperCase();

  if (info.status === 'completed') {
    return `<section class="bunker-success-hero" style="--c:${def.color}">
      <span class="bunker-success-icon">${def.icon}</span>
      <span class="eyebrow">CRISIS BUNKER STABILIZED</span>
      <h3>${esc(def.name)}</h3>
      <p>You have secured, upgraded and stabilized all 15 buildings. The bunker is operational and provides recurring Gem rewards.</p>
      <div class="bunker-success-stats">
        <div><small>Completed</small><strong>${new Date(bunker.completedAt).toLocaleString()}</strong></div>
        <div><small>Buildings</small><strong>15/15</strong></div>
        <div><small>Recurring reward</small><strong>${formatNumber(def.rewardGems)} Gems / 24h</strong></div>
        <div><small>Shop balance</small><strong>${def.shopCurrency.symbol}${formatNumber(bunker.balance)}</strong></div>
      </div>
      <button type="button" class="btn gold" data-action="claimBunkerGems" data-id="${def.id}" ${info.canClaim ? '' : 'disabled'}>${info.canClaim ? `Claim ${formatNumber(def.rewardGems)} Gems` : `Next claim in ${fmtDuration(info.claimCooldownMs)}`}</button>
    </section>
    <section class="bunker-panel">
      <div class="bunker-panel-head"><div><h3>15-Building Stabilization Layout</h3><small>Every building purchased, owned and maxed</small></div><span class="bunker-balance">${def.shopCurrency.symbol}${formatNumber(bunker.balance)}</span></div>
      <div class="bunker-grid">${def.buildings.map((meta, index) => bunkerBuildingCard(state, info, def, index, now)).join('')}</div>
    </section>
    ${bunkerShopPanel(state, info, shop)}
    ${bunkerRewardPanel(info, claims)}
    ${bunkerHistoryPanel(info)}
    <div class="panel-actions"><button type="button" class="btn ghost" data-action="nav" data-screen="world">← World map</button></div>`;
  }

  return `
  <section class="bunker-hero" style="--c:${def.color}">
    <div class="bunker-hero-top">
      <button type="button" class="ghost" data-action="nav" data-screen="world">← World map</button>
      ${tag(statusText, info.status === 'failed' ? 'bad' : info.status === 'active' ? 'gold' : '')}
    </div>
    <div class="bunker-hero-main">
      <div class="bunker-emblem">${def.icon}</div>
      <div class="bunker-copy">
        <span class="eyebrow">HIDDEN CHALLENGE · PRESTIGE ${def.prestigeRequirement}</span>
        <h3>${esc(def.name)}</h3>
        <p>${esc(def.description)}</p>
        <div class="bunker-meta">
          <span>${esc(def.shopCurrency.symbol)} ${esc(def.shopCurrency.name)}</span>
          <span>⏳ ${def.challengeDays} in-game days</span>
          <span>${progress.done}/15 complete</span>
        </div>
      </div>
      <div class="bunker-timer">
        <small>${info.status === 'active' ? 'Time remaining' : info.status === 'failed' ? 'Cooldown' : 'Challenge'}</small>
        <strong>${info.status === 'active' ? fmtDuration(info.remainingMs) : info.status === 'failed' ? fmtDuration(info.cooldownMs) : info.status === 'ready' ? 'Not started' : '—'}</strong>
        <span>${info.status === 'active' ? `${pct(progress.percent)} stabilized` : info.status === 'failed' ? '24 real-world hours' : '2 in-game months'}</span>
      </div>
    </div>
    ${info.status === 'active' ? `<div class="bunker-progress"><div>${bar(progress.percent, progress.allComplete ? 'good' : '')}</div><span>${progress.done}/15 buildings fully stabilized</span></div>` : ''}
    ${info.status === 'ready' || info.status === 'failed' ? `<div class="bunker-entry">
      <div><strong>${info.status === 'failed' ? 'Attempt failed' : 'Challenge ready'}</strong><small>${info.status === 'failed' ? `Failed ${bunker.failedAt ? new Date(bunker.failedAt).toLocaleString() : 'recently'} · retry after cooldown.` : 'Purchase all 15 buildings, then upgrade every building to its maximum level before the deadline.'}</small></div>
      <button type="button" class="btn primary" data-action="enterBunker" data-id="${def.id}" ${info.cooldownMs > 0 ? 'disabled' : ''}>${info.cooldownMs > 0 ? `Retry in ${fmtDuration(info.cooldownMs)}` : 'Start challenge'}</button>
    </div>` : ''}
  </section>

  <section class="bunker-panel">
    <div class="bunker-panel-head"><div><h3>15-Building Stabilization Layout</h3><small>Fixed roster · purchase and max every building</small></div><span class="bunker-balance">${def.shopCurrency.symbol}${formatNumber(bunker.balance)}</span></div>
    <div class="bunker-grid">${def.buildings.map((meta, index) => bunkerBuildingCard(state, info, def, index, now)).join('')}</div>
    <p class="muted small">Challenge income: <strong>${def.shopCurrency.symbol}${formatNumber(info.rate)}/s</strong> · Prestige ×${formatNumber(prestigeMultiplier(state.world?.prestigeLevel ?? 0))} and permanent bunker shop boosts are applied. Challenge credits cannot be earned from normal city income.</p>
    ${!canAct ? '<p class="notice">Buildings can only be purchased while the challenge is active. Completed and failed challenges retain their permanent shop progression.</p>' : ''}
  </section>

  ${bunkerShopPanel(state, info, shop)}
  ${info.status === 'completed' ? bunkerRewardPanel(info, claims) : ''}
  ${bunkerHistoryPanel(info)}
  `;
}

function bunkerShopPanel(state, info, shop) {
  const def = info.def;
  const bunker = info.bunker;
  return `<section class="bunker-shop" style="--c:${def.color}">
    <div class="bunker-panel-head"><div><span class="eyebrow">HIDDEN SHOP</span><h3>${esc(def.shopCurrency.name)} Exchange</h3><small>Permanent boosts · survive failures and prestige</small></div><span class="bunker-balance">${def.shopCurrency.symbol}${formatNumber(bunker.balance)}</span></div>
    <div class="bunker-shop-grid">
      ${shop.map((upgrade) => `<article class="bunker-upgrade ${upgrade.level >= upgrade.maxLevel ? 'is-max' : ''}">
        <div class="bu-head"><strong>${esc(upgrade.name)}</strong><span>${upgrade.level}/${upgrade.maxLevel}</span></div>
        <p>${esc(upgrade.description)}</p>
        <div class="bu-bonus">+${Math.round(upgrade.currentBonus * 100)}% → +${Math.round(upgrade.nextBonus * 100)}%</div>
        ${bar(upgrade.level / upgrade.maxLevel)}
        <button type="button" class="btn tiny ${upgrade.canBuy ? 'primary' : 'ghost'}" data-action="buyBunkerUpgrade" data-id="${def.id}" data-upgrade="${upgrade.id}" ${upgrade.canBuy ? '' : 'disabled'}>${upgrade.level >= upgrade.maxLevel ? 'Maxed' : `${def.shopCurrency.symbol}${formatNumber(upgrade.cost)}`}</button>
      </article>`).join('')}
    </div>
  </section>`;
}

function bunkerRewardPanel(info, claims) {
  const def = info.def;
  const reward = info.bunker.reward;
  return `<section class="bunker-reward">
    <div class="bunker-panel-head"><div><span class="eyebrow">RECURRING REWARD</span><h3>Gem Entitlement</h3><small>${formatNumber(def.rewardGems)} Gems every 24 real hours</small></div>${tag(reward.entitlement ? 'UNLOCKED' : 'LOCKED', reward.entitlement ? 'gold' : 'warn')}</div>
    <div class="bunker-reward-grid">
      <div><small>Reward</small><strong>${CURRENCIES.gems.symbol}${formatNumber(def.rewardGems)}</strong></div>
      <div><small>Last claim</small><strong>${reward.lastClaimAt ? new Date(reward.lastClaimAt).toLocaleString() : '—'}</strong></div>
      <div><small>Next claim</small><strong>${info.canClaim ? 'Available now' : reward.nextClaimAt ? new Date(reward.nextClaimAt).toLocaleString() : '—'}</strong></div>
      <div><small>Claims</small><strong>${reward.claims?.length ?? 0}</strong></div>
    </div>
    <button type="button" class="btn gold" data-action="claimBunkerGems" data-id="${def.id}" ${info.canClaim ? '' : 'disabled'}>${info.canClaim ? `Claim ${formatNumber(def.rewardGems)} Gems` : `Cooldown ${fmtDuration(info.claimCooldownMs)}`}</button>
    <div class="reward-history">${claims.map((claim) => `<div><span>${claim.type === 'completion' ? 'Completion' : 'Recurring'}</span><strong>+${formatNumber(claim.amount)} Gems</strong><small>${new Date(claim.at).toLocaleString()}</small></div>`).join('') || '<p class="muted small">No claims yet.</p>'}</div>
  </section>`;
}

function bunkerHistoryPanel(info) {
  const failures = [...(info.bunker.failures ?? [])].reverse();
  const successes = [...(info.bunker.successes ?? [])].reverse();
  return `<section class="bunker-history">
    <div class="card-head"><h3>Challenge history</h3><span class="muted">${info.bunker.attempts} attempt(s)</span></div>
    ${successes.map((entry) => `<div class="history-row good"><span>Stabilized</span><strong>${new Date(entry.at).toLocaleString()}</strong><small>${fmtDuration(entry.durationMs)}</small></div>`).join('')}
    ${failures.map((entry) => `<div class="history-row bad"><span>Failed · ${entry.completed}/${entry.total} complete</span><strong>${new Date(entry.at).toLocaleString()}</strong><small>cooldown applied</small></div>`).join('')}
    ${!failures.length && !successes.length ? '<p class="muted small">No completed or failed attempts yet.</p>' : ''}
  </section>`;
}

/* --------------------------------------------------------------- modals */

export function modalIdleReport(state) {
  const attention = worldAttention(state);
  const rows = attention.rows.filter((row) => row.away > 0 || row.managerTier > 0 || row.needsAttention > 0);
  return `<div class="modal-card idle-report-modal">
    <div class="modal-head"><h2>Empire Idle Report</h2>${tag(`${attention.awayCities} AWAY · ${attention.needsAttention} ALERTS`, attention.needsAttention ? 'warn' : 'good')}</div>
    <p class="notice">Inactive cities earn at the idle policy rate. Managers improve the window and take a share of idle gross as upkeep. Income is paid into each city's own currency.</p>
    <div class="idle-report-summary">
      <div><small>Away cities</small><strong>${attention.awayCities}</strong></div>
      <div><small>Managed</small><strong>${attention.managed}</strong></div>
      <div><small>Alerts</small><strong>${attention.needsAttention}</strong></div>
      <div><small>Trade routes</small><strong>${tradeRoutes(state).length}/${TRADE.maxRoutes}</strong></div>
    </div>
    <div class="idle-report-list">
      ${rows.map((row) => {
        const city = cityById(row.cityId);
        const record = state.world?.cities?.[row.cityId];
        const ledger = [...(record?.away?.ledger ?? [])].reverse().slice(0, 3);
        return `<article class="idle-report-row" style="--c:${city.color}">
          <div class="idle-report-row-head">
            <span class="world-city-icon">${city.icon}</span>
            <strong>${esc(city.name)}</strong>
            ${row.needsAttention ? tag(`${row.needsAttention} ALERT`, 'bad') : row.away > 0 ? tag('AWAY', 'good') : tag('MANAGED', '')}
            <button type="button" class="btn tiny ghost" data-action="manageCity" data-id="${city.id}">Manage</button>
          </div>
          <div class="idle-report-meta">
            <span>${row.away > 0 ? `Uncollected ${money(row.awayCurrency, row.away)}` : 'No uncollected earnings'}</span>
            <span>${row.managerTier ? `T${row.managerTier} ${esc(managerOf(state, city.id).name)}` : 'No manager'}</span>
            ${row.damaged ? `<span class="text-bad">${row.kaiju ? '🦖 Kaiju' : row.weather ? '☔ Weather' : '🔧 Damage'} · ${row.damaged} damaged</span>` : ''}
            <span>${esc(city.specialization?.name ?? 'Local economy')}</span>
          </div>
          ${ledger.length ? `<div class="idle-ledger">${ledger.map((entry) => `<div><span>${new Date(entry.at).toLocaleString()}</span><strong>+${money(record?.away?.currency ?? city.currency, entry.total ?? 0)}</strong><small>${fmtDuration(entry.elapsedMs)}${entry.capped ? ' · capped' : ''}${entry.upkeep ? ` · upkeep ${formatNumber(entry.upkeep)}` : ''}${entry.managerActions?.length ? ` · ${entry.managerActions.length} manager action(s)` : ''}</small></div>`).join('')}</div>` : '<small class="muted">No away ledger entries yet.</small>'}
        </article>`;
      }).join('') || '<p class="muted">No inactive activity yet. Cities begin earning after your first visit.</p>'}
    </div>
    <div class="modal-actions"><button type="button" class="btn ghost" data-action="closeModal">Close</button></div>
  </div>`;
}

export function modalCityManage(state, cityId) {
  const summary = managerSummary(state, cityId);
  if (!summary) return `<div class="modal-card"><p class="notice">Unknown city.</p><div class="modal-actions"><button type="button" class="btn ghost" data-action="closeModal">Close</button></div></div>`;
  const city = summary.city;
  const current = summary.current;
  const next = summary.next;
  return `<div class="modal-card manager-modal" style="--c:${city.color}">
    <div class="modal-head"><h2>${esc(city.name)} Manager</h2>${tag(current.tier ? `TIER ${current.tier}` : 'UNMANAGED', current.tier ? 'gold' : 'warn')}</div>
    <p class="notice">A manager only works while this city is inactive. Upkeep is a share of idle gross, never a separate bill.</p>
    <div class="manager-current">
      <div><small>Current</small><strong>${current.tier ? esc(current.name) : 'No manager'}</strong><span>${current.tier ? `+${Math.round(current.efficiencyBonus * 100)}% idle efficiency · ${Math.round(current.upkeepShare * 100)}% upkeep` : 'Hire a caretaker to start idle progression.'}</span></div>
      <div><small>City balance</small><strong>${money(summary.currency, summary.balance)}</strong><span>Manager costs use this city's own currency.</span></div>
    </div>
    ${next ? `<div class="manager-next">
      <span class="eyebrow">NEXT UPGRADE</span>
      <h3>${esc(next.name)}</h3>
      <p>${esc(next.description)}</p>
      <div class="manager-effects">
        <span>+${Math.round(next.efficiencyBonus * 100)}% idle efficiency</span>
        <span>${next.capBonusMs ? `+${fmtDuration(next.capBonusMs)} idle window` : 'Base idle window'}</span>
        <span>${Math.round(next.upkeepShare * 100)}% upkeep share</span>
        ${next.autoStrikes ? '<span>Auto-settles affordable strikes</span>' : ''}
      </div>
      <div class="manager-buy"><span>${money(summary.currency, summary.cost)}</span><button type="button" class="btn primary" data-action="hireManager" data-id="${city.id}" ${summary.canHire ? '' : 'disabled'}>${current.tier ? 'Upgrade' : 'Hire'} ${esc(next.name)}</button></div>
      ${summary.canHire ? '' : `<small class="muted">${summary.record?.snapshot || city.id === state.world?.activeCityId ? 'Not enough of this city\'s currency.' : 'Visit this city before hiring a manager.'}</small>`}
    </div>` : '<p class="notice strong">This city has the highest manager tier.</p>'}
    <div class="manager-tier-list">
      ${MANAGER_TIERS.map((tier) => `<div class="${current.tier >= tier.tier ? 'is-owned' : ''}"><strong>T${tier.tier} ${esc(tier.name)}</strong><span>+${Math.round(tier.efficiencyBonus * 100)}% efficiency · ${Math.round(tier.upkeepShare * 100)}% upkeep${tier.autoStrikes ? ' · strike cover' : ''}</span></div>`).join('')}
    </div>
    <div class="modal-actions"><button type="button" class="btn ghost" data-action="closeModal">Close</button></div>
  </div>`;
}

function cargoVehicle(cargo) {
  if (/microchip|capital/i.test(cargo)) return { icon: '🛩️', label: 'drone' };
  if (/raw|alloy|material/i.test(cargo)) return { icon: '🚚', label: 'truck' };
  return { icon: '📦', label: 'crate' };
}

export function modalTradeRoutes(state, focusRouteId = null) {
  const active = cityById(state.world?.activeCityId) ?? CITIES[0];
  const routes = tradeRoutes(state);
  const supplyRoutes = supplyRoutesForCity(state, active.id);
  const targets = CITIES.filter((city) => city.id !== active.id && state.world?.cities?.[city.id]?.unlocked);
  const contractCards = supplyRoutes.map((info) => {
    const quote = supplyContractQuote(state, info.route.id);
    if (!quote.ok) return '';
    const supplier = BUSINESS_BY_ID[info.supplierBusinessId]?.name ?? info.supplierBusinessId;
    const consumer = BUSINESS_BY_ID[info.consumerBusinessId]?.name ?? info.consumerBusinessId;
    const vehicle = cargoVehicle(info.cargo);
    const progress = quote.maxed ? 1 : Math.min(1, quote.elapsedMs / Math.max(1, quote.requiredMs));
    const status = quote.maxed
      ? 'MAX TIER'
      : quote.shipmentComplete
        ? 'SHIPMENT READY'
        : `${fmtDuration(Math.max(0, quote.requiredMs - quote.elapsedMs))} TO SHIP`;
    const bonus = info.active ? `+${Math.round(quote.bonusPct)}%` : `+${Math.round(quote.bonusPct)}% (paused)`;
    const buttonLabel = quote.maxed
      ? 'Maxed'
      : quote.cost > 0
        ? `Fulfill · ${money(quote.currency, quote.cost)}`
        : 'Complete shipment';
    const focused = focusRouteId && info.route.id === focusRouteId ? ' is-focused' : '';
    return `<article class="supply-contract${focused} ${info.active ? '' : 'is-paused'}" style="--c:${active.color}">
      <div class="supply-contract-head">
        <span class="supply-cargo-icon" title="${esc(info.cargo)} ${vehicle.label}">${vehicle.icon}</span>
        <div><span class="eyebrow">SUPPLIER → CONSUMER</span><strong>${esc(supplier)} → ${esc(consumer)}</strong><small>${esc(cityById(info.route.from)?.name ?? info.route.from)} → ${esc(cityById(info.route.to)?.name ?? info.route.to)}</small></div>
        <span class="tag ${info.active ? 'good' : 'warn'}">TIER ${quote.tier}/${quote.maxTier}</span>
      </div>
      <div class="supply-contract-meta"><span>${vehicle.icon} ${esc(info.cargo)}</span><span class="tag ${info.active ? 'gold' : 'warn'}">${bonus}</span><span>${status}</span></div>
      ${bar(quote.maxed ? 1 : progress, quote.maxed ? 'gold' : info.active ? '' : 'warn')}
      <div class="supply-contract-action">
        <small>${quote.maxed ? 'This route has reached its permanent maximum.' : quote.shipmentComplete ? `Shipment arrived — complete for free. Next: Tier ${quote.tier + 1} +${Math.round(quote.nextBonusPct)}% permanent.` : `Pay ${money(quote.currency, quote.cost)} now, or wait for the shipment. Next: +${Math.round(quote.nextBonusPct)}% permanent.`}</small>
        <button type="button" class="btn small ${quote.canFulfill ? 'primary' : 'ghost'}" data-action="fulfillSupplyContract" data-id="${info.route.id}" ${quote.canFulfill ? '' : 'disabled'}>${buttonLabel}</button>
      </div>
    </article>`;
  }).filter(Boolean).join('');
  return `<div class="modal-card trade-modal" style="--c:${active.color}">
    <div class="modal-head"><div><span class="eyebrow">SUPPLY-CHAIN TRADE ROUTES</span><h2>Trade Network</h2></div>${tag(`${routes.length}/${TRADE.maxRoutes} ROUTES`, routes.length ? 'gold' : '')}</div>
    <p class="notice">Routes permanently connect two unlocked cities. Each endpoint gains +${Math.round(TRADE.bonusPerRoute * 100)}% gross income per route, up to +${Math.round(TRADE.maxBonus * 100)}%. Each route also auto-pairs an upstream supplier with a downstream consumer: the consumer gains +${Math.round(TRADE.bonusPerRoute * 100)}% only while upstream stations are active.</p>
    <div class="trade-active"><span class="world-city-icon">${active.icon}</span><div><small>ACTIVE HUB</small><strong>${esc(active.name)}</strong></div><span class="tag good">+${Math.round((tradeMultiplier(state, active.id) - 1) * 100)}% trade</span></div>
    <div class="supply-contracts-head"><div><span class="eyebrow">AUTO-PAIRED CARGO</span><h3>Supply Contracts</h3></div><span class="muted small">${supplyRoutes.length}/${routes.length} live</span></div>
    <div class="supply-contracts">${contractCards || '<p class="muted small">No supply contracts yet. Connect your first two cities below to auto-pair supplier and consumer businesses.</p>'}</div>
    <div class="trade-list">
      ${routes.length ? routes.map((route) => `<div class="trade-row"><span>${esc(cityById(route.from)?.name ?? route.from)}</span><strong>⇄</strong><span>${esc(cityById(route.to)?.name ?? route.to)}</span><small>+${Math.round(TRADE.bonusPerRoute * 100)}% both ends</small></div>`).join('') : '<p class="muted small">No routes yet. Connect your first two cities below.</p>'}
    </div>
    <div class="trade-targets">
      ${targets.map((city) => {
        const allowed = canCreateTradeRoute(state, city.id);
        const cost = tradeRouteCost(state, city.id);
        const existing = routes.some((route) => (route.from === active.id && route.to === city.id) || (route.from === city.id && route.to === active.id));
        return `<div class="trade-target" style="--c:${city.color}"><span>${city.icon}</span><div><strong>${esc(city.name)}</strong><small>${existing ? 'Already connected' : money(active.currency, cost)}</small></div><button type="button" class="btn tiny ${allowed.ok ? 'primary' : 'ghost'}" data-action="createTradeRoute" data-id="${city.id}" ${allowed.ok ? '' : 'disabled'}>${existing ? 'Linked' : 'Connect'}</button></div>`;
      }).join('') || '<p class="muted small">Unlock another city to start a route.</p>'}
    </div>
    <div class="modal-actions"><button type="button" class="btn ghost" data-action="closeModal">Close</button></div>
  </div>`;
}

export function modalPrestige(state) {
  const info = prestigeInfo(state);
  const current = cityById(state.world?.activeCityId);
  const short = info.districts.filter((district) => !district.met);
  const shortShown = short.slice(0, 6).map((district) => `${esc(district.name)} (${formatNumber(district.remaining)} ${esc(currencyMeta(district.currency).name)}${district.remaining === 1 ? '' : 's'})`);
  return `<div class="modal-card prestige-modal">
    <div class="modal-head"><h2>Confirm Prestige Reset</h2>${tag(info.maxed ? 'MAXED' : `PRESTIGE ${info.level} → ${info.nextLevel}`, 'gold')}</div>
    <p class="notice strong">Reset empire progress for permanent ×${info.nextMultiplier.toFixed(2)} income multiplier?</p>
    <p class="notice">This cannot be undone. Prestige is a New Game+ reset: you restart at City 1, District 1.</p>
    <p class="notice"><strong>Cities, Districts and Currencies reset</strong> — Districts 2–7 are re-locked and every city wallet, business and station returns to the City 1 seed. <strong>Workers (with their levels and upgrades), Gems and the Prestige Multiplier carry over</strong>, together with VIP and Founder's Monolith perks. Worker assignments clear because their stations are re-locked.</p>
    <div class="prestige-compare">
      <div><small>Current multiplier</small><strong>×${info.multiplier.toFixed(2)}</strong></div>
      <div><small>New multiplier</small><strong>×${info.nextMultiplier.toFixed(2)}</strong></div>
      <div><small>City 1 districts met</small><strong>${info.districtsMet}/${info.districtsRequired}</strong></div>
      <div><small>Prestige points</small><strong>${info.maxed ? 'MAXED' : pct(info.pendingPoints / 100)}</strong></div>
    </div>
    <p class="notice small">Scavenger sets completed <strong>${info.scavengerSets}/25</strong> — permanent prestige bonus <strong>+${Math.round(info.scavengerBonus * 100)}%</strong>.</p>
    <h4 class="prestige-districts-head">District run targets · City 1</h4>
    <p class="muted small">All seven districts of City 1 must reach their required target this run. Each target is base × your global income multiplier (1 + Prestige × per-level), so the requirement always grows with your income and never runs away from it. Districts 2–7 are re-locked by the reset, so they must be reopened and funded again before Prestige enables.</p>
    <div class="prestige-districts">
      ${info.cityGroups.map((group) => `<div class="prestige-city-group" data-city="${group.cityId}">
        <div class="prestige-city-head">
          <strong>${esc(group.cityName)} · City ${group.cityNumber}</strong>
          <span class="tag ${group.met ? 'good' : 'warn'}">${group.met ? '✓ ALL MET' : `${group.metCount}/${group.districts.length} MET`}</span>
        </div>
        <div class="prestige-districts">
          ${group.districts.map((district) => `<div class="prestige-district ${district.met ? 'is-met' : ''}" style="--c:${district.accent}" data-district="${district.id}" data-city-district="${district.key}">
            <div class="pd-head">
              <span class="pd-dot" aria-hidden="true"></span>
              <strong>${esc(district.districtName)}</strong>
              <small>${esc(currencyMeta(district.currency).name)}</small>
              <span class="tag ${district.met ? 'good' : 'warn'}">${district.met ? '✓ MET' : district.unlocked ? '✗ SHORT' : '🔒 LOCKED'}</span>
            </div>
            ${bar(district.progress, district.met ? 'gold' : '')}
            <div class="pd-stats"><span>Current Run Earned ${formatNumber(district.earned)} / Required ${formatNumber(district.target)}</span><span>${district.met ? 'Target met' : `${formatNumber(district.remaining)} to go`}</span></div>
          </div>`).join('')}
        </div>
      </div>`).join('')}
    </div>
    <div class="prestige-columns">
      <div><h4>Reset to City 1, District 1</h4><ul><li>All current-run district earnings</li><li>Districts 2–7 re-locked</li><li>City currencies and wallets</li><li>Businesses, stations and upgrades</li><li>Ownership and leases</li><li>Worker assignments</li><li>VP, boosts and rebuilds</li><li>Delinquency, strikes and local history</li></ul></div>
      <div><h4>Permanent</h4><ul><li>Prestige level and global income multiplier</li><li>Completed scavenger sets and their prestige bonus</li><li>Gems</li><li>VIP status and Founder's Monolith perks</li><li>Workers, their levels, upgrades and draw order</li><li>Crisis Bunker unlocks and completions</li><li>Bunker shop upgrades and currencies</li><li>Recurring Gem entitlement</li><li>Settings and save metadata</li></ul></div>
    </div>
    ${info.unlockCities.length ? `<p class="prestige-unlock">Unlocks next: <strong>${info.unlockCities.map((city) => esc(city.name)).join(', ')}</strong></p>` : ''}
    ${info.eligible ? '' : `<p class="notice">Still short in ${shortShown.join(', ')}${short.length > shortShown.length ? ` and ${short.length - shortShown.length} more district${short.length - shortShown.length === 1 ? '' : 's'}` : ''}.</p>`}
    <div class="modal-actions">
      <button type="button" class="btn ghost" data-action="closeModal">Cancel</button>
      <button type="button" class="btn gold" data-action="confirmPrestige" ${info.eligible ? '' : 'disabled'}>${info.maxed ? 'Maxed' : 'Confirm Prestige'}</button>
    </div>
  </div>`;
}

export function modalPrestigeResult(result) {
  if (!result?.ok) return '';
  return `<div class="modal-card prestige-result">
    <div class="modal-head"><h2>Prestige ${result.level}</h2>${tag(`×${result.multiplier.toFixed(2)}`, 'gold')}</div>
    <p class="notice strong">The empire has been reset to City 1, District 1. Gems and your permanent Prestige Multiplier carried over.</p>
    ${result.newlyUnlocked?.length ? `<h4>New cities unlocked</h4><div class="unlock-list">${result.newlyUnlocked.map((city) => `<div style="--c:${city.color}"><span>${city.icon}</span><strong>${esc(city.name)}</strong><small>${esc(CURRENCIES[city.currency]?.name ?? city.currency)}</small></div>`).join('')}</div>` : ''}
    <div class="modal-actions"><button type="button" class="btn primary" data-action="closeModal">Continue</button></div>
  </div>`;
}

export function modalBunkerSuccess(state, id) {
  const info = bunkerInfo(state, id);
  if (!info) return '';
  return `<div class="modal-card bunker-success-modal" style="--c:${info.def.color}">
    <div class="success-burst">${info.def.icon}</div>
    <span class="eyebrow">CRISIS BUNKER STABILIZED!</span>
    <h2>${esc(info.def.name)}</h2>
    <p>You have secured, upgraded and stabilized all 15 buildings. The bunker is now operational and will provide recurring Gem rewards.</p>
    <div class="success-reward">${CURRENCIES.gems.symbol}${formatNumber(info.def.rewardGems)} <small>completion + every 24 real hours</small></div>
    <div class="modal-actions"><button type="button" class="btn gold" data-action="closeBunkerBanner">Collect</button></div>
  </div>`;
}

/** Incident desk: warnings, reinforcements, insurance and repairs for a city. */
export function modalIncidentDesk(state, cityId = state.world?.activeCityId, now = Date.now()) {
  const report = cityDamageReport(state, cityId, now);
  const close = '<button type="button" class="btn ghost" data-action="closeModal">Close</button>';
  if (!report) {
    return `<div class="modal-card incident-desk">
      <div class="card-head"><h3>Incident desk</h3><button type="button" class="icon-btn" data-action="closeModal">✕</button></div>
      <p class="muted">This city is not unlocked.</p>
      <div class="modal-actions">${close}</div>
    </div>`;
  }
  const { city, active, rows, covered } = report;
  const sirens = sirensQuote(state, now);
  const warning = incomingIncident(state, now);
  const policyDistricts = Object.values(DISTRICT_BY_ID).filter((district) => (
    active
      ? state.districts?.[district.id]?.unlocked
      : report.record?.snapshot?.districts?.[district.id]?.unlocked
  ));
  const policies = policyDistricts.map((district) => ({
    district,
    quote: insuranceQuote(state, cityId, district.id, now),
  }));
  const districts = active
    ? Object.values(DISTRICT_BY_ID)
      .filter((district) => state.districts?.[district.id]?.unlocked)
      .map((district) => reinforcementQuote(state, district.id, now))
      .filter(Boolean)
    : [];

  const sirenBlock = !sirens.unlocked
    ? `<p class="notice" data-desk-text="sirens-locked">Sirens unlock at Prestige ${sirens.prestigeRequirement}. The warning and reinforcement layer stays hidden until then.</p>`
    : `<div class="kv" data-desk-row="sirens-subscription">
        <span>Subscription</span><strong data-desk-text="sirens-state">${sirens.active ? `Active · ${fmtDuration(sirens.remainingMs)} left` : 'Not active'}</strong>
        <span>Price</span><strong>${formatNumber(sirens.gems)} Gems · ${sirens.durationDays} in-game days</strong>
      </div>
      <p class="muted small" data-desk-text="sirens-warning">${warning ? `${esc(warning.label)} in ${fmtDuration(warning.inMs)}. ${esc(warning.detail)}` : 'Sirens are listening for the next scheduled incident.'}</p>
      <div class="modal-actions">
        <button type="button" class="btn tiny ${sirens.canBuy ? 'primary' : 'ghost'}" data-action="buySirens" data-desk-text="sirens-action" ${sirens.canBuy ? '' : 'disabled'}>${sirens.active ? 'Extend' : 'Buy'} Sirens · ${formatNumber(sirens.gems)} Gems</button>
      </div>`;

  const reinforceBlock = !active
    ? `<p class="muted small" data-desk-text="reinforce-empty">Travel to ${esc(city.name)} to reinforce its districts and buy its insurance.</p>`
    : warning
      ? `<div class="desk-reinforce">${districts.map((quote) => `<div class="desk-row" data-desk-row="${quote.districtId}">
          <span>${esc(quote.district.name)}</span>
          <strong data-desk-text="reinforce-state" data-desk-id="${quote.districtId}">${quote.count ? 'Reinforced' : money(quote.currency, quote.cost)}</strong>
          <button type="button" class="btn tiny ${quote.canBuy ? 'primary' : 'ghost'}" data-action="buyReinforcement" data-id="${quote.districtId}" data-desk-text="reinforce-action" data-desk-id="${quote.districtId}" ${quote.canBuy ? '' : 'disabled'}>${quote.count ? 'Ready' : 'Reinforce'}</button>
        </div>`).join('')}</div>`
      : '<p class="muted small" data-desk-text="reinforce-empty">Reinforcements can only be bought while a warning is up.</p>';

  const insuranceBlock = policies.length
    ? `${policies.map(({ district, quote }) => {
        const status = quote?.active
          ? `${esc(quote.tier.name)} · ${Math.round(quote.coverage * 100)}% · ${fmtDuration(quote.remainingMs)} left`
          : quote?.otherDistrict
            ? `No cover here · ${esc(quote.otherDistrict.name)} is insured`
            : 'No policy';
        const buttons = active && quote?.canBuy
          ? quote.options.map((option) => `<button type="button" class="btn tiny ${option.affordable ? 'primary' : 'ghost'}" data-action="buyInsurance" data-id="${cityId}" data-district="${district.id}" data-tier="${option.tier.id}" ${option.affordable ? '' : 'disabled'}>${esc(option.tier.name)} ${money(quote.currency, option.premium)}</button>`).join('')
          : '';
        return `<div class="desk-row" data-desk-row="${district.id}">
          <span>${esc(district.name)}</span>
          <strong data-desk-text="insurance-state" data-desk-id="${district.id}">${status}</strong>
          <div class="desk-policies">${buttons}</div>
        </div>`;
      }).join('')}
      <p class="muted small" data-desk-text="insurance-note">${active ? 'Each policy covers part of the repair bills in its own district until its term ends.' : 'Travel to this city to buy or renew a policy.'}</p>`
    : '<p class="muted small" data-desk-text="insurance-empty">Unlock a district to insure its repairs.</p>';

  const damageRows = rows.length
    ? rows.map((row) => `<div class="desk-damage" data-desk-row="${row.businessId}">
        <div><strong>${esc(row.name)}</strong><small>${row.icon ? `${row.icon} ` : ''}${esc(row.label ?? 'Damage')} · ${esc(row.districtName)} · −${Math.round(row.penalty * 100)}% output</small></div>
        <div class="desk-damage-cost"><strong data-desk-text="damage-cost" data-desk-id="${row.businessId}">${money(row.currency, row.payable)}</strong><small data-desk-text="damage-note" data-desk-id="${row.businessId}">${row.coverage > 0 ? `${Math.round(row.coverage * 100)}% insured · ` : ''}${money(row.currency, row.balance)} available</small></div>
        <button type="button" class="btn tiny ${row.affordable ? 'primary' : 'ghost'}" data-action="repairCityDamage" data-city="${cityId}" data-id="${row.businessId}" data-desk-text="damage-action" data-desk-id="${row.businessId}" ${row.affordable ? '' : 'disabled'}>Repair</button>
      </div>`).join('')
    : `<p class="muted small" data-desk-text="damage-empty">No unrepaired damage in ${esc(city.name)}.</p>`;

  return `<div class="modal-card incident-desk">
    <div class="card-head"><h3>🛡 ${esc(city.name)} incident desk</h3><button type="button" class="icon-btn" data-action="closeModal">✕</button></div>
    <p class="muted small" data-desk-block="summary"><span data-desk-text="summary">${active ? 'Playing in this city' : 'Inactive city · repairs are paid from its own wallet'} · ${rows.length} damaged · ${covered > 0 ? `${covered} insured` : 'no repair cover'}</span></p>
    <h4>Damage</h4>
    <div data-desk-block="damage">${damageRows}</div>
    <h4>Sirens</h4>
    <div data-desk-block="sirens">${sirenBlock}</div>
    <h4>Reinforcements</h4>
    <div data-desk-block="reinforce">${reinforceBlock}</div>
    <h4>Incident insurance</h4>
    <div data-desk-block="insurance">${insuranceBlock}</div>
    <div class="modal-actions">${close}</div>
  </div>`;
}
