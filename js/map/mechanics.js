/**
 * Spatial gameplay mechanics for the world canvas.
 *
 * Five systems read the same layout the renderer draws:
 *
 *  - transit connectors: bridges, ferry docks and monorail links that must be
 *    built to join separated districts, then lift every linked district's income
 *  - landmark mega-projects: three upgrade stages, each with a city-wide perk
 *  - terrain traits: the zone a district sits in tints its economy, with a badge
 *    on the district header
 *  - frontier discoveries and map events: tappable nodes in unlocked expansion
 *    territory, and storms/bottlenecks/power surges that pay Gems and overdrive
 *  - live tuning: every multiplier above comes from `game_config.map_mechanics_config`
 *
 * Progress lives in `state.mapMechanics`, keyed by city id, so a prestige run
 * keeps what each city has built while the map re-seeds around it.
 */

import { DISTRICT_BY_ID, DISTRICTS } from '../data/config.js';
import { CITIES, CITY_BY_ID } from '../data/world.js';
import { addMoney, balanceOf, spendMoney } from '../core/economy.js';
import { cityMapEntry, cityMapVersion } from './cities.js';
import { pointInRect } from './geometry.js';
import { cityZoneState } from './layout.js';

/* --------------------------------------------------------------- defaults */

const ZONE_FOR_ORDER = [0, 0, 1, 1, 1, 2, 2];

/**
 * Terrain traits by the zone a district occupies in its archetype. The three
 * headline traits (Waterfront, High Mesa, Industrial Canyon) appear in the
 * cities whose fiction names them; the rest keep every zone distinct.
 */
const DEFAULT_TRAITS = {
  waterfront: { label: 'Waterfront', icon: '🌊', blurb: 'Harbor trade lifts cash income +25%.', incomePct: 0.25, currency: 'cash', prestigePct: 0, upgradePct: 0 },
  harbor_mouth: { label: 'Harbor Mouth', icon: '⚓', blurb: 'Deep-water berths add +18% cash income.', incomePct: 0.18, currency: 'cash', prestigePct: 0, upgradePct: 0 },
  tidal_flats: { label: 'Tidal Flats', icon: '🐚', blurb: 'Cheap reclaimed land: +12% income.', incomePct: 0.12, currency: null, prestigePct: 0, upgradePct: 0 },
  civic_core: { label: 'Civic Core', icon: '🏛️', blurb: 'Permits move fast: +10% income.', incomePct: 0.1, currency: null, prestigePct: 0, upgradePct: 0 },
  commercial_belt: { label: 'Commercial Belt', icon: '🏬', blurb: 'Foot traffic everywhere: +15% income.', incomePct: 0.15, currency: null, prestigePct: 0, upgradePct: 0 },
  outer_ring: { label: 'Outer Ring', icon: '🛣️', blurb: 'Sprawl keeps costs down: −10% upgrades.', incomePct: 0, currency: null, prestigePct: 0, upgradePct: 0.1 },
  industrial_canyon: { label: 'Industrial Canyon', icon: '🏭', blurb: 'Heavy industry discounts every upgrade by 15%.', incomePct: 0, currency: null, prestigePct: 0, upgradePct: 0.15 },
  high_mesa: { label: 'High Mesa', icon: '⛰️', blurb: 'Altitude prestige: +30% prestige value.', incomePct: 0, currency: null, prestigePct: 0.3, upgradePct: 0 },
  ridge_quarry: { label: 'Ridge Quarry', icon: '⛏️', blurb: 'On-site stone: −8% upgrade costs.', incomePct: 0, currency: null, prestigePct: 0, upgradePct: 0.08 },
  canal_basin: { label: 'Canal Basin', icon: '🚤', blurb: 'Barge logistics: +12% income.', incomePct: 0.12, currency: null, prestigePct: 0, upgradePct: 0 },
  orbital_core: { label: 'Orbital Core', icon: '🛰️', blurb: 'Zero-g prestige: +20% prestige value.', incomePct: 0, currency: null, prestigePct: 0.2, upgradePct: 0 },
  hydroponic_truss: { label: 'Hydroponic Truss', icon: '🌱', blurb: 'Closed-loop farms: +10% income.', incomePct: 0.1, currency: null, prestigePct: 0, upgradePct: 0 },
  outer_orbit: { label: 'Outer Orbit', icon: '🌌', blurb: 'Vacuum construction: −12% upgrades.', incomePct: 0, currency: null, prestigePct: 0, upgradePct: 0.12 },
};

/** Which terrain each archetype zone uses (zone 1 → zone 3). */
const TERRAIN_BY_ARCHETYPE = {
  archipelago: ['waterfront', 'harbor_mouth', 'tidal_flats'],
  spiral_metropolis: ['civic_core', 'commercial_belt', 'outer_ring'],
  canyon_ridge: ['industrial_canyon', 'high_mesa', 'ridge_quarry'],
  grand_delta: ['waterfront', 'canal_basin', 'harbor_mouth'],
  arcology_ring: ['orbital_core', 'hydroponic_truss', 'outer_orbit'],
};

const DEFAULT_LANDMARK_STAGES = [
  {
    step: 1,
    name: 'Signal Beacon',
    icon: '📡',
    cost: 30_000,
    perk: { kind: 'income', value: 0.08, label: '+8% city income' },
  },
  {
    step: 2,
    name: 'Observation Deck',
    icon: '🔭',
    cost: 450_000,
    perk: { kind: 'offline', value: 0.2, label: '+20% offline income' },
  },
  {
    step: 3,
    name: 'Skyline Crown',
    icon: '👑',
    cost: 7_500_000,
    perk: { kind: 'upgrade', value: 0.1, label: '−10% upgrade costs' },
  },
];

const EVENT_KINDS = Object.freeze([
  { id: 'storm', label: 'Storm Front', icon: '⛈️', blurb: 'Clear the storm before it floods the district.' },
  { id: 'bottleneck', label: 'Traffic Bottleneck', icon: '🚧', blurb: 'Untangle the junction for a Gem burst.' },
  { id: 'power', label: 'Power Surge', icon: '⚡', blurb: 'Stabilise the grid before the lights go out.' },
]);

export const MAP_MECHANICS_DEFAULTS = Object.freeze({
  transit: { connectedDistrictBonus: 0.18, linkCostScale: 1 },
  traits: DEFAULT_TRAITS,
  landmark: { costGrowth: 2.1, stages: DEFAULT_LANDMARK_STAGES },
  events: {
    intervalMs: 180_000,
    durationMs: 90_000,
    maxActive: 2,
    gemReward: 10,
    overdriveMultiplier: 2,
    overdriveMs: 120_000,
    kindMultipliers: { storm: 1, bottleneck: 1.2, power: 1.5 },
  },
  discoveries: { nodesPerZone: 2, gems: 8, cash: 4_000, cashGrowth: 0.45 },
  scavenger: { perCityCount: 5, gems: 4, prestigeBonus: 0.02 },
});

export const MAP_TERRAIN_IDS = Object.freeze(Object.keys(DEFAULT_TRAITS));
export const MAP_EVENT_KINDS = EVENT_KINDS;

/* ------------------------------------------------------------------ utils */

function objectValue(value) {
  let current = value;
  for (let depth = 0; depth < 2 && typeof current === 'string'; depth += 1) {
    try {
      current = JSON.parse(current);
    } catch {
      return null;
    }
  }
  return current && typeof current === 'object' && !Array.isArray(current) ? current : null;
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function clampNumber(value, min, max, fallback) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(min, Math.min(max, number));
}

function clampCityNumber(value) {
  return Math.max(1, Math.min(25, Math.floor(Number(value) || 1)));
}

function hashSeed(...parts) {
  let hash = 2166136261;
  const text = parts.join(':');
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

function seededRandom(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/* -------------------------------------------------------------- live config */

let LIVE = normalizeMapMechanicsConfig(MAP_MECHANICS_DEFAULTS);
let LIVE_VERSION = 0;

function normalizeTrait(id, value, fallback) {
  const source = objectValue(value) ?? {};
  const trait = { ...fallback };
  if (typeof source.label === 'string' && source.label.trim()) trait.label = source.label.trim().slice(0, 32);
  if (typeof source.icon === 'string' && source.icon.trim()) trait.icon = source.icon.trim().slice(0, 4);
  if (typeof source.blurb === 'string' && source.blurb.trim()) trait.blurb = source.blurb.trim().slice(0, 120);
  trait.incomePct = clampNumber(source.incomePct ?? source.income_pct, -0.9, 3, trait.incomePct);
  trait.prestigePct = clampNumber(source.prestigePct ?? source.prestige_pct, -0.9, 3, trait.prestigePct);
  trait.upgradePct = clampNumber(source.upgradePct ?? source.upgrade_pct, 0, 0.9, trait.upgradePct);
  const currency = source.currency ?? fallback.currency;
  trait.currency = typeof currency === 'string' && /^[a-z]+$/.test(currency) ? currency : null;
  return { id, ...trait };
}

function normalizeStage(value, fallback, index) {
  const source = objectValue(value) ?? {};
  const perk = objectValue(source.perk) ?? {};
  const kind = ['income', 'offline', 'upgrade'].includes(perk.kind) ? perk.kind : fallback.perk.kind;
  const value_ = clampNumber(perk.value, 0, 2, fallback.perk.value);
  return {
    step: index + 1,
    name: typeof source.name === 'string' && source.name.trim() ? source.name.trim().slice(0, 32) : fallback.name,
    icon: typeof source.icon === 'string' && source.icon.trim() ? source.icon.trim().slice(0, 4) : fallback.icon,
    cost: clampNumber(source.cost, 1, 1e24, fallback.cost),
    perk: {
      kind,
      value: value_,
      label: typeof perk.label === 'string' && perk.label.trim() ? perk.label.trim().slice(0, 48) : fallback.perk.label,
    },
  };
}

/** Validate `game_config.map_mechanics_config` into the full live config. */
export function normalizeMapMechanicsConfig(value) {
  const source = objectValue(value) ?? {};
  const transitSource = objectValue(source.transit) ?? {};
  const eventsSource = objectValue(source.events) ?? objectValue(source.mapEvents) ?? objectValue(source.map_events) ?? {};
  const discoverySource = objectValue(source.discoveries) ?? objectValue(source.frontierDiscoveries) ?? objectValue(source.frontier_discoveries) ?? objectValue(source.frontier) ?? {};
  const scavengerSource = objectValue(source.scavenger) ?? objectValue(source.scavengerCollectibles) ?? objectValue(source.scavenger_collectibles) ?? {};
  const landmarkSource = objectValue(source.landmark) ?? {};

  const traitsSource = objectValue(source.traits) ?? objectValue(source.biomeTraits) ?? objectValue(source.biome_traits) ?? {};
  const traits = {};
  for (const [id, fallback] of Object.entries(DEFAULT_TRAITS)) {
    traits[id] = normalizeTrait(id, traitsSource[id], fallback);
  }

  const stageSource = Array.isArray(landmarkSource.stages) ? landmarkSource.stages : [];
  const stages = DEFAULT_LANDMARK_STAGES.map((fallback, index) => normalizeStage(stageSource[index], fallback, index));

  const kindMultipliersSource = objectValue(eventsSource.kindMultipliers) ?? objectValue(eventsSource.kind_multipliers) ?? {};
  const kindMultipliers = {};
  for (const kind of EVENT_KINDS) {
    kindMultipliers[kind.id] = clampNumber(
      kindMultipliersSource[kind.id] ?? eventsSource[kind.id],
      0.1,
      10,
      MAP_MECHANICS_DEFAULTS.events.kindMultipliers[kind.id],
    );
  }

  return {
    transit: {
      connectedDistrictBonus: clampNumber(
        transitSource.connectedDistrictBonus ?? transitSource.connected_district_bonus ?? transitSource.bonus,
        0,
        5,
        MAP_MECHANICS_DEFAULTS.transit.connectedDistrictBonus,
      ),
      linkCostScale: clampNumber(
        transitSource.linkCostScale ?? transitSource.link_cost_scale,
        0.1,
        20,
        MAP_MECHANICS_DEFAULTS.transit.linkCostScale,
      ),
    },
    traits,
    landmark: {
      costGrowth: clampNumber(
        landmarkSource.costGrowth ?? landmarkSource.cost_growth,
        1,
        10,
        MAP_MECHANICS_DEFAULTS.landmark.costGrowth,
      ),
      stages,
    },
    events: {
      intervalMs: clampNumber(
        eventsSource.intervalMs ?? eventsSource.interval_ms,
        10_000,
        24 * 60 * 60 * 1000,
        MAP_MECHANICS_DEFAULTS.events.intervalMs,
      ),
      durationMs: clampNumber(
        eventsSource.durationMs ?? eventsSource.duration_ms,
        10_000,
        60 * 60 * 1000,
        MAP_MECHANICS_DEFAULTS.events.durationMs,
      ),
      maxActive: Math.floor(clampNumber(eventsSource.maxActive ?? eventsSource.max_active, 1, 6, MAP_MECHANICS_DEFAULTS.events.maxActive)),
      gemReward: clampNumber(eventsSource.gemReward ?? eventsSource.gem_reward, 0, 1e6, MAP_MECHANICS_DEFAULTS.events.gemReward),
      overdriveMultiplier: clampNumber(
        eventsSource.overdriveMultiplier
          ?? eventsSource.overdrive_multiplier
          ?? source.overdriveMultiplier
          ?? source.overdrive_multiplier,
        1,
        10,
        MAP_MECHANICS_DEFAULTS.events.overdriveMultiplier,
      ),
      overdriveMs: clampNumber(
        eventsSource.overdriveMs ?? eventsSource.overdrive_ms,
        5_000,
        24 * 60 * 60 * 1000,
        MAP_MECHANICS_DEFAULTS.events.overdriveMs,
      ),
      kindMultipliers,
    },
    discoveries: {
      nodesPerZone: Math.floor(clampNumber(
        discoverySource.nodesPerZone ?? discoverySource.nodes_per_zone,
        0,
        5,
        MAP_MECHANICS_DEFAULTS.discoveries.nodesPerZone,
      )),
      gems: clampNumber(discoverySource.gems ?? discoverySource.gemReward, 0, 1e6, MAP_MECHANICS_DEFAULTS.discoveries.gems),
      cash: clampNumber(discoverySource.cash, 0, 1e18, MAP_MECHANICS_DEFAULTS.discoveries.cash),
      cashGrowth: clampNumber(
        discoverySource.cashGrowth ?? discoverySource.cash_growth,
        0,
        5,
        MAP_MECHANICS_DEFAULTS.discoveries.cashGrowth,
      ),
    },
    scavenger: {
      perCityCount: Math.floor(clampNumber(
        scavengerSource.perCityCount ?? scavengerSource.per_city_count ?? scavengerSource.count,
        1,
        7,
        MAP_MECHANICS_DEFAULTS.scavenger.perCityCount,
      )),
      gems: clampNumber(
        scavengerSource.gems ?? scavengerSource.gemReward ?? scavengerSource.gem_reward,
        0,
        1e6,
        MAP_MECHANICS_DEFAULTS.scavenger.gems,
      ),
      prestigeBonus: clampNumber(
        scavengerSource.prestigeBonus ?? scavengerSource.prestige_bonus,
        0,
        0.5,
        MAP_MECHANICS_DEFAULTS.scavenger.prestigeBonus,
      ),
    },
  };
}

function assignPath(target, path, value) {
  let node = target;
  for (let index = 0; index < path.length - 1; index += 1) {
    const key = path[index];
    if (!node[key] || typeof node[key] !== 'object' || Array.isArray(node[key])) node[key] = {};
    node = node[key];
  }
  node[path[path.length - 1]] = value;
}

/**
 * `game_config` rows. The whole `map_mechanics_config` object is accepted, and
 * so are per-setting rows such as
 * `map_mechanics_config.transit.connected_district_bonus`.
 */
export function mapMechanicsFromRows(rows) {
  const merged = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object' || !row.key) continue;
    const key = String(row.key).trim();
    if (key === 'map_mechanics_config' || key === 'map_mechanics') {
      Object.assign(merged, objectValue(row.value) ?? {});
      continue;
    }
    // The dashboard may also publish these as their own top-level rows, e.g.
    // `scavenger_collectibles.per_city_count`.
    const alias = key.match(/^(frontier_discoveries|map_events|overdrive_multiplier|scavenger_collectibles)(?:[.:]([\w.]+))?$/i);
    if (alias) {
      const section = alias[1].toLowerCase();
      const value = objectValue(row.value) ?? row.value;
      if (alias[2]) assignPath(merged, [section, ...alias[2].split('.').filter(Boolean)], value);
      else merged[section] = value;
      continue;
    }
    const match = key.match(/^map_mechanics(?:_config)?[.:]([\w.]+)$/i);
    if (!match) continue;
    const path = match[1].split('.').filter(Boolean);
    if (!path.length) continue;
    assignPath(merged, path, objectValue(row.value) ?? row.value);
  }
  return merged;
}

export function applyMapMechanicsConfig(value) {
  LIVE = normalizeMapMechanicsConfig(value);
  LIVE_VERSION += 1;
  return mapMechanics();
}

/** The live tuning, as a copy safe for the UI. */
export function mapMechanics() {
  return clone(LIVE);
}

export function mapTerrainTraits() {
  return Object.values(LIVE.traits).map((trait) => ({ ...trait }));
}

/* --------------------------------------------------------------- state */

export function createMapMechanicsState() {
  return { version: 1, overdrive: null, cities: {} };
}

function normalizeCityRecord(raw) {
  const source = objectValue(raw) ?? {};
  const record = {
    transit: {},
    landmark: { stage: 0, upgradedAt: null },
    discoveries: {},
    scavengers: {},
    scavengerSetAt: null,
    events: {},
    spawnCount: 0,
    nextEventAt: 0,
  };
  const transit = objectValue(source.transit) ?? {};
  for (const [id, entry] of Object.entries(transit)) {
    const value = objectValue(entry);
    if (!value || !Array.isArray(value.gates) || !value.gates.length) continue;
    const gates = value.gates.filter((gate) => typeof gate === 'string' && DISTRICT_BY_ID[gate]).slice(0, 3);
    if (!gates.length) continue;
    record.transit[id.slice(0, 64)] = {
      builtAt: Math.max(0, Number(value.builtAt) || 0),
      gates,
      kind: typeof value.kind === 'string' ? value.kind.slice(0, 16) : 'bridge',
    };
  }
  const stage = Math.floor(Number(source.landmark?.stage));
  if (Number.isInteger(stage) && stage > 0) {
    record.landmark.stage = Math.min(3, stage);
    record.landmark.upgradedAt = Math.max(0, Number(source.landmark?.upgradedAt) || 0) || null;
  }
  const discoveries = objectValue(source.discoveries) ?? {};
  for (const [id, entry] of Object.entries(discoveries)) {
    const value = objectValue(entry);
    if (!value) continue;
    record.discoveries[id.slice(0, 64)] = { collectedAt: Math.max(0, Number(value.collectedAt) || 0) };
  }
  const scavengers = objectValue(source.scavengers) ?? {};
  for (const [id, entry] of Object.entries(scavengers)) {
    const value = objectValue(entry);
    if (!value) continue;
    record.scavengers[id.slice(0, 64)] = { collectedAt: Math.max(0, Number(value.collectedAt) || 0) };
  }
  const setAt = Math.max(0, Number(source.scavengerSetAt) || 0);
  if (setAt > 0) record.scavengerSetAt = setAt;
  const events = objectValue(source.events) ?? {};
  for (const [id, entry] of Object.entries(events)) {
    const value = objectValue(entry);
    if (!value) continue;
    const status = ['active', 'resolved', 'expired'].includes(value.status) ? value.status : 'expired';
    record.events[id.slice(0, 80)] = {
      id: id.slice(0, 80),
      kind: EVENT_KINDS.some((kind) => kind.id === value.kind) ? value.kind : 'storm',
      districtId: DISTRICT_BY_ID[value.districtId] ? value.districtId : 'area1',
      x: Math.max(0, Number(value.x) || 0),
      y: Math.max(0, Number(value.y) || 0),
      spawnedAt: Math.max(0, Number(value.spawnedAt) || 0),
      expiresAt: Math.max(0, Number(value.expiresAt) || 0),
      status,
      resolvedAt: Math.max(0, Number(value.resolvedAt) || 0) || null,
    };
  }
  // Keep the event log bounded: active first, then the newest finished rows.
  const rows = Object.values(record.events);
  if (rows.length > 16) {
    const keep = rows
      .sort((a, b) => (a.status === 'active' ? -1 : 0) - (b.status === 'active' ? -1 : 0) || b.spawnedAt - a.spawnedAt)
      .slice(0, 16);
    record.events = Object.fromEntries(keep.map((event) => [event.id, event]));
  }
  record.spawnCount = Math.max(0, Math.floor(Number(source.spawnCount) || 0));
  record.nextEventAt = Math.max(0, Number(source.nextEventAt) || 0);
  return record;
}

export function normalizeMapMechanicsState(raw) {
  const source = objectValue(raw) ?? {};
  const state = createMapMechanicsState();
  const cities = objectValue(source.cities) ?? {};
  for (const [cityId, record] of Object.entries(cities)) {
    if (!CITY_BY_ID[cityId]) continue;
    state.cities[cityId] = normalizeCityRecord(record);
  }
  const overdrive = objectValue(source.overdrive);
  if (overdrive && Number.isFinite(Number(overdrive.expiresAt))) {
    state.overdrive = {
      multiplier: clampNumber(overdrive.multiplier, 1, 10, 2),
      startedAt: Math.max(0, Number(overdrive.startedAt) || 0),
      expiresAt: Math.max(0, Number(overdrive.expiresAt) || 0),
      kind: typeof overdrive.kind === 'string' ? overdrive.kind.slice(0, 16) : 'event',
    };
  }
  return state;
}

/** Ensure `state.mapMechanics` exists (older saves and test fixtures). */
export function ensureMapMechanicsState(state) {
  if (!state.mapMechanics || typeof state.mapMechanics !== 'object' || !state.mapMechanics.cities) {
    state.mapMechanics = normalizeMapMechanicsState(state.mapMechanics);
  }
  return state.mapMechanics;
}

export function activeCityId(state) {
  return state?.world?.activeCityId ?? 'founders-row';
}

function cityRecord(state, cityId = activeCityId(state), create = false) {
  const map = ensureMapMechanicsState(state);
  if (!map.cities[cityId] && create) {
    map.cities[cityId] = normalizeCityRecord({ nextEventAt: Date.now() + LIVE.events.intervalMs });
  }
  return map.cities[cityId] ?? null;
}

/* --------------------------------------------------------------- terrain */

const TERRAIN_CACHE = new Map();

/** The terrain trait of one district in one city (cached per map version). */
export function districtTerrain(cityNumber, districtId) {
  const city = clampCityNumber(cityNumber);
  const key = `${LIVE_VERSION}:${cityMapVersion()}:${city}:${districtId}`;
  const cached = TERRAIN_CACHE.get(key);
  if (cached) return { ...cached };
  const district = DISTRICT_BY_ID[districtId] ?? DISTRICTS[0];
  const zoneIndex = ZONE_FOR_ORDER[district?.order ?? 0] ?? 0;
  const archetype = cityMapEntry(city).archetype;
  const id = TERRAIN_BY_ARCHETYPE[archetype]?.[zoneIndex] ?? 'civic_core';
  const trait = { ...LIVE.traits[id], id, zoneIndex, archetype };
  TERRAIN_CACHE.set(key, trait);
  if (TERRAIN_CACHE.size > 200) TERRAIN_CACHE.delete(TERRAIN_CACHE.keys().next().value);
  return { ...trait };
}

export function districtTerrainForCityId(cityId, districtId) {
  return districtTerrain(CITY_BY_ID[cityId]?.number ?? 1, districtId);
}

/** The clean text shown in a district header badge. */
export function terrainBadge(trait) {
  if (!trait) return '';
  const parts = [];
  if (trait.incomePct) parts.push(`${trait.incomePct > 0 ? '+' : ''}${Math.round(trait.incomePct * 100)}% ${trait.currency ? 'cash' : 'income'}`);
  if (trait.prestigePct) parts.push(`+${Math.round(trait.prestigePct * 100)}% prestige`);
  if (trait.upgradePct) parts.push(`−${Math.round(trait.upgradePct * 100)}% upgrades`);
  return `${trait.icon} ${trait.label}${parts.length ? ` · ${parts.join(' · ')}` : ''}`;
}

/* -------------------------------------------------------------- landmark */

export function landmarkStages() {
  return LIVE.landmark.stages.map((stage) => clone(stage));
}

export function landmarkStage(state, cityId = activeCityId(state)) {
  return cityRecord(state, cityId)?.landmark?.stage ?? 0;
}

/** Combined perks from every stage reached so far. */
export function landmarkPerks(state, cityId = activeCityId(state)) {
  const stage = landmarkStage(state, cityId);
  const perks = { stage, incomePct: 0, offlinePct: 0, upgradePct: 0, labels: [] };
  for (const entry of LIVE.landmark.stages.slice(0, stage)) {
    if (entry.perk.kind === 'income') perks.incomePct += entry.perk.value;
    else if (entry.perk.kind === 'offline') perks.offlinePct += entry.perk.value;
    else if (entry.perk.kind === 'upgrade') perks.upgradePct += entry.perk.value;
    perks.labels.push(entry.perk.label);
  }
  return perks;
}

/** Cost of the next landmark stage in this city, and the one after. */
export function landmarkUpgradeQuote(state, cityId = activeCityId(state)) {
  const city = CITY_BY_ID[cityId] ?? CITY_BY_ID['founders-row'];
  const stage = landmarkStage(state, cityId);
  const next = LIVE.landmark.stages[stage] ?? null;
  if (!next) return { stage, maxed: true, next: null, cost: 0, currency: city?.currency ?? 'cash', affordable: false };
  const cityScale = Math.pow(LIVE.landmark.costGrowth, clampCityNumber(city?.number) - 1);
  const cost = Math.max(1, Math.round(next.cost * cityScale));
  const currency = city?.currency ?? 'cash';
  return {
    stage,
    maxed: false,
    next,
    cost,
    currency,
    affordable: balanceOf(state, currency) >= cost,
    remaining: LIVE.landmark.stages.length - stage,
  };
}

/** Buy the next landmark stage. One validated debit, one city-wide perk. */
export function upgradeLandmark(state, cityId = activeCityId(state), now = Date.now()) {
  const quote = landmarkUpgradeQuote(state, cityId);
  if (quote.maxed) return { ok: false, reason: 'max-stage' };
  const paid = spendMoney(state, quote.currency, quote.cost);
  if (!paid.ok) return { ok: false, reason: 'insufficient-funds', cost: quote.cost, currency: quote.currency };
  const record = cityRecord(state, cityId, true);
  record.landmark.stage = quote.stage + 1;
  record.landmark.upgradedAt = now;
  return {
    ok: true,
    stage: record.landmark.stage,
    stageInfo: LIVE.landmark.stages[record.landmark.stage - 1],
    cost: quote.cost,
    currency: quote.currency,
  };
}

/* --------------------------------------------------------------- transit */

/** Has this specific connector been built in this city? */
export function transitBuilt(state, cityId, linkId) {
  return Boolean(cityRecord(state, cityId)?.transit?.[linkId]);
}

/** True when any built connector joins this district to another one. */
export function districtConnected(state, cityId, districtId) {
  const record = cityRecord(state, cityId);
  if (!record) return false;
  return Object.values(record.transit).some((link) => link.gates.includes(districtId));
}

/** Live cost of one connector (its base cost scaled by config). */
export function transitCost(link, cityNumber = 1) {
  const base = Math.max(1, Number(link?.baseCost) || Number(link?.cost) || 0);
  const cityScale = Math.pow(1.22, clampCityNumber(cityNumber) - 1);
  return Math.max(1, Math.round(base * cityScale * LIVE.transit.linkCostScale));
}

export function transitQuote(state, cityId, link) {
  const city = CITY_BY_ID[cityId] ?? CITY_BY_ID['founders-row'];
  const fromDistrict = DISTRICT_BY_ID[link?.fromId] ?? DISTRICTS[0];
  const currency = fromDistrict.currency ?? city?.currency ?? 'cash';
  const cost = transitCost(link, city?.number ?? 1);
  const locked = !link?.gates?.some((gate) => state?.districts?.[gate]?.unlocked);
  return {
    link,
    cost,
    currency,
    gates: link?.gates ?? [],
    built: Boolean(link?.id && transitBuilt(state, cityId, link.id)),
    locked,
    affordable: balanceOf(state, currency) >= cost,
    bonusPct: LIVE.transit.connectedDistrictBonus,
  };
}

/** Build one connector. At least one of its districts must be open. */
export function buildTransitLink(state, cityId, link, now = Date.now()) {
  if (!link?.id) return { ok: false, reason: 'unknown-link' };
  const quote = transitQuote(state, cityId, link);
  if (quote.built) return { ok: false, reason: 'already-built' };
  if (quote.locked) return { ok: false, reason: 'link-locked' };
  const paid = spendMoney(state, quote.currency, quote.cost);
  if (!paid.ok) return { ok: false, reason: 'insufficient-funds', cost: quote.cost, currency: quote.currency };
  const record = cityRecord(state, cityId, true);
  record.transit[link.id] = {
    builtAt: now,
    gates: [...quote.gates],
    kind: link.kind ?? 'bridge',
  };
  return { ok: true, linkId: link.id, cost: quote.cost, currency: quote.currency, bonusPct: quote.bonusPct, gates: quote.gates };
}

/* ------------------------------------------------------------- multipliers */

function traitIncomePct(trait, currency) {
  if (!trait?.incomePct) return 0;
  if (trait.currency && trait.currency !== currency) return 0;
  return trait.incomePct;
}

export function activeOverdrive(state, now = Date.now()) {
  const overdrive = state?.mapMechanics?.overdrive;
  if (!overdrive || !Number.isFinite(overdrive.expiresAt) || overdrive.expiresAt <= now) return null;
  return overdrive;
}

/**
 * The per-business spatial multiplier: terrain trait, connected-district bonus,
 * landmark city perk and event overdrive. Read once in `grossIncomeOf`.
 */
export function mapBusinessFactor(state, business, now = Date.now()) {
  if (!business?.unlocked) return 1;
  const cityId = activeCityId(state);
  const city = CITY_BY_ID[cityId];
  if (!city) return 1;
  const currency = DISTRICT_BY_ID[business.districtId]?.currency ?? city.currency;
  let factor = 1;
  factor += traitIncomePct(districtTerrain(city.number, business.districtId), currency);
  if (districtConnected(state, cityId, business.districtId)) {
    factor += LIVE.transit.connectedDistrictBonus;
  }
  factor += landmarkPerks(state, cityId).incomePct;
  const overdrive = activeOverdrive(state, now);
  if (overdrive) factor *= overdrive.multiplier;
  return Math.max(0.05, factor);
}

/** Discount applied to business-level, worker-slot and station upgrades. */
export function mapUpgradeMultiplier(state, cityId, districtId) {
  const city = CITY_BY_ID[cityId] ?? CITY_BY_ID['founders-row'];
  const trait = districtTerrain(city?.number ?? 1, districtId);
  const landmark = landmarkPerks(state, cityId);
  return Math.max(0.4, 1 - trait.upgradePct - landmark.upgradePct);
}

export function mapOfflineMultiplier(state, cityId = activeCityId(state)) {
  return 1 + landmarkPerks(state, cityId).offlinePct;
}

/**
 * Prestige value added by a district's terrain. High Mesa and Orbital Core
 * count more toward the run target without paying extra cash.
 */
export function mapPrestigeBonus(state, cityId, districtId, amount) {
  if (!(amount > 0)) return 0;
  const city = CITY_BY_ID[cityId] ?? CITY_BY_ID['founders-row'];
  const trait = districtTerrain(city?.number ?? 1, districtId);
  return trait.prestigePct > 0 ? amount * trait.prestigePct : 0;
}

/* ------------------------------------------------------------ discoveries */

/**
 * Deterministic frontier nodes inside the two outer expansion zones. They are
 * placed once per city run, kept away from districts and the landmark, and
 * returned with their zone so the renderer can hide the fogged ones.
 */
const FRONTIER_CACHE = new WeakMap();

export function frontierNodes(layout, state) {
  if (!layout) return [];
  const zones = cityZoneState(layout, state);
  const signature = zones.map((zone) => (zone.unlocked ? '1' : '0')).join('');
  const cached = FRONTIER_CACHE.get(layout);
  // The node positions are deterministic per layout; only the revealed flags
  // change as districts unlock, so one cache per layout is enough.
  if (cached && cached.signature === signature) return cached.nodes.map((node) => ({ ...node }));
  const rand = seededRandom(hashSeed('frontier', layout.cityNumber, layout.seed));
  const count = LIVE.discoveries.nodesPerZone;
  const nodes = [];
  for (let index = 1; index < (layout.zones?.length ?? 0); index += 1) {
    const zone = layout.zones[index];
    if (!zone || count <= 0) continue;
    const zoneState = zones[index];
    for (let nodeIndex = 0; nodeIndex < count; nodeIndex += 1) {
      let point = null;
      for (let attempt = 0; attempt < 60 && !point; attempt += 1) {
        let candidate;
        if (zone.ring) {
          const angle = rand() * Math.PI * 2;
          const radius = zone.ring.r0 + (zone.ring.r1 - zone.ring.r0) * (0.25 + rand() * 0.5);
          candidate = { x: zone.ring.x + Math.cos(angle) * radius, y: zone.ring.y + Math.sin(angle) * radius };
        } else {
          const region = (zone.regions ?? [])[Math.floor(rand() * Math.max(1, zone.regions.length))];
          if (!region) break;
          candidate = {
            x: region.x + 90 + rand() * Math.max(1, region.w - 180),
            y: region.y + 90 + rand() * Math.max(1, region.h - 180),
          };
        }
        if (!candidate) continue;
        if ((layout.districtList ?? []).some((district) => pointInRect(candidate.x, candidate.y, district.rect, 40))) continue;
        const landmark = layout.landmark;
        if (landmark && Math.hypot(candidate.x - landmark.x, candidate.y - landmark.y) < landmark.r + 70) continue;
        if (nodes.some((node) => Math.hypot(node.x - candidate.x, node.y - candidate.y) < 190)) continue;
        point = candidate;
      }
      if (!point) continue;
      const kind = nodeIndex % 3 === 2 ? 'expedition' : 'treasure';
      nodes.push({
        id: `${layout.cityNumber}:z${index + 1}:n${nodeIndex + 1}`,
        cityNumber: layout.cityNumber,
        zoneIndex: index,
        zoneId: zone.id,
        unlocked: Boolean(zoneState?.unlocked),
        x: point.x,
        y: point.y,
        kind,
        label: kind === 'expedition' ? 'Expedition Cache' : 'Hidden Treasure',
        icon: kind === 'expedition' ? '🧭' : '💎',
      });
    }
  }
  FRONTIER_CACHE.set(layout, { signature, nodes });
  return nodes.map((node) => ({ ...node }));
}

export function discoveryCollected(state, cityId, nodeId) {
  return Boolean(cityRecord(state, cityId)?.discoveries?.[nodeId]);
}

/** Reward preview and claimed state for a frontier card. */
export function discoveryQuote(state, cityId, node) {
  if (!node?.id) return { ok: false };
  const city = CITY_BY_ID[cityId] ?? CITY_BY_ID['founders-row'];
  const cityScale = 1 + (clampCityNumber(city?.number) - 1) * LIVE.discoveries.cashGrowth;
  const expedition = node.kind === 'expedition';
  return {
    ok: true,
    claimed: Boolean(cityRecord(state, cityId)?.discoveries?.[node.id]),
    unlocked: node.unlocked !== false,
    kind: node.kind,
    label: node.label ?? (expedition ? 'Expedition Cache' : 'Hidden Treasure'),
    icon: node.icon ?? (expedition ? '🧭' : '💎'),
    gems: Math.max(0, Math.round(LIVE.discoveries.gems * (expedition ? 2 : 1))),
    cash: Math.max(0, Math.round(LIVE.discoveries.cash * cityScale)),
    cityName: city?.name ?? 'this city',
  };
}

/** Collect one frontier node: Gems plus a city-scaled cash find. */
export function collectDiscovery(state, cityId, node, now = Date.now()) {
  if (!node?.id) return { ok: false, reason: 'unknown-node' };
  const record = cityRecord(state, cityId, true);
  if (record.discoveries[node.id]) return { ok: false, reason: 'already-collected' };
  if (node.unlocked === false) return { ok: false, reason: 'zone-locked' };
  const city = CITY_BY_ID[cityId] ?? CITY_BY_ID['founders-row'];
  const cityScale = 1 + (clampCityNumber(city?.number) - 1) * LIVE.discoveries.cashGrowth;
  const gems = Math.max(0, Math.round(LIVE.discoveries.gems * (node.kind === 'expedition' ? 2 : 1)));
  const cash = Math.max(0, Math.round(LIVE.discoveries.cash * cityScale));
  record.discoveries[node.id] = { collectedAt: now };
  if (gems > 0) addMoney(state, 'gems', gems);
  if (cash > 0) addMoney(state, 'cash', cash);
  return { ok: true, gems, cash, node };
}

/* ------------------------------------------------------------- scavengers */

const SCAVENGER_ICONS = ['🔧', '🔑', '🪙', '📼', '🧭', '🗝️', '⚙️'];
const SCAVENGER_CACHE = new WeakMap();

/** One subtle spot per district, kept clear of the business plots. */
function scavengerSpots(layout) {
  const cached = SCAVENGER_CACHE.get(layout);
  if (cached) return cached;
  const rand = seededRandom(hashSeed('scavenger', layout.cityNumber, layout.seed));
  const spots = [];
  for (const district of layout.districtList ?? []) {
    const hub = layout.districts?.[district.id]?.hub ?? district.hub;
    const clearOfPlots = (x, y, pad = 12) => {
      if ((district.slots ?? []).some((slot) => (
        x > slot.x - pad && x < slot.x + slot.w + pad && y > slot.y - pad && y < slot.y + slot.h + pad
      ))) return false;
      if (hub && x > hub.x - pad && x < hub.x + hub.w + pad && y > hub.y - pad && y < hub.y + hub.h + pad) return false;
      return true;
    };
    let spot = null;
    for (let attempt = 0; attempt < 60 && !spot; attempt += 1) {
      const x = district.rect.x + 26 + rand() * Math.max(1, district.rect.w - 52);
      const y = district.rect.y + 72 + rand() * Math.max(1, district.rect.h - 96);
      if (!clearOfPlots(x, y)) continue;
      const landmark = layout.landmark;
      if (landmark && Math.hypot(x - landmark.x, y - landmark.y) < landmark.r + 40) continue;
      spot = { x, y };
    }
    if (!spot) {
      // A full city block leaves no room between tiles. Use the thin civic
      // strip below the two bottom plots, then the header band as a last resort.
      const candidates = [
        { x: district.rect.x + district.rect.w / 2, y: district.rect.y + district.rect.h - 8 },
        { x: district.rect.x + 26, y: district.rect.y + district.rect.h - 8 },
        { x: district.rect.x + district.rect.w - 26, y: district.rect.y + district.rect.h - 8 },
        { x: district.rect.x + district.rect.w / 2, y: district.rect.y + 44 },
      ];
      spot = candidates.find((candidate) => clearOfPlots(candidate.x, candidate.y, 7)) ?? candidates[0];
    }
    spots.push({
      districtId: district.id,
      x: spot.x,
      y: spot.y,
    });
  }
  SCAVENGER_CACHE.set(layout, spots);
  return spots;
}

/** `scavenger_collectibles.per_city_count`, clamped to the seven districts. */
export function scavengerSetSize() {
  return Math.max(1, Math.min(7, Math.floor(LIVE.scavenger.perCityCount)));
}

/** The uncollected/collected set for one city, with its revealed flag. */
export function scavengerCollectibles(layout, state) {
  if (!layout) return [];
  const cityId = activeCityId(state);
  const record = cityRecord(state, cityId);
  return scavengerSpots(layout).slice(0, scavengerSetSize()).map((spot, index) => {
    const id = `${layout.cityNumber}:scav:${index + 1}`;
    return {
      ...spot,
      id,
      cityNumber: layout.cityNumber,
      icon: SCAVENGER_ICONS[index % SCAVENGER_ICONS.length],
      collected: Boolean(record?.scavengers?.[id]),
      unlocked: Boolean(state?.districts?.[spot.districtId]?.unlocked),
    };
  });
}

export function scavengerBook(state) {
  const rows = [];
  for (const city of CITIES) {
    const record = cityRecord(state, city.id);
    const required = scavengerSetSize();
    const found = Math.min(required, Object.keys(record?.scavengers ?? {}).length);
    rows.push({
      id: city.id,
      name: city.name,
      number: city.number,
      found,
      required,
      completed: Boolean(record?.scavengerSetAt),
      bonusPct: LIVE.scavenger.prestigeBonus,
    });
  }
  return rows;
}

export function scavengerProgress(state, cityId = activeCityId(state)) {
  const record = cityRecord(state, cityId);
  const required = scavengerSetSize();
  const found = Math.min(required, Object.keys(record?.scavengers ?? {}).length);
  return { found, required, completed: Boolean(record?.scavengerSetAt), bonusPct: LIVE.scavenger.prestigeBonus };
}

/** How many cities have completed their scavenger set. */
export function scavengerSetCount(state) {
  const cities = state?.mapMechanics?.cities ?? {};
  let completed = 0;
  for (const record of Object.values(cities)) {
    if (record && Number(record.scavengerSetAt) > 0) completed += 1;
  }
  return completed;
}

/** Permanent prestige bonus from every completed city set. */
export function scavengerPrestigeBonus(state) {
  return scavengerSetCount(state) * LIVE.scavenger.prestigeBonus;
}

/** Pick one collectible: Gems now, plus the set bonus on the final piece. */
export function collectScavenger(state, cityId, item, now = Date.now()) {
  if (!item?.id) return { ok: false, reason: 'unknown-item' };
  if (!state?.districts?.[item.districtId]?.unlocked) return { ok: false, reason: 'district-locked' };
  const record = cityRecord(state, cityId, true);
  record.scavengers = record.scavengers ?? {};
  if (record.scavengers[item.id]) return { ok: false, reason: 'already-collected' };
  record.scavengers[item.id] = { collectedAt: now };
  const gems = Math.max(0, Math.round(LIVE.scavenger.gems));
  if (gems > 0) addMoney(state, 'gems', gems);
  const progress = scavengerProgress(state, cityId);
  let completed = false;
  let bonusPct = 0;
  if (!record.scavengerSetAt && progress.found >= progress.required) {
    record.scavengerSetAt = now;
    completed = true;
    bonusPct = LIVE.scavenger.prestigeBonus;
  }
  return {
    ok: true,
    gems,
    found: progress.found,
    required: progress.required,
    completed,
    bonusPct,
    item,
  };
}

/* ----------------------------------------------------------------- events */

function eventConfigFor(kind) {
  return EVENT_KINDS.find((entry) => entry.id === kind) ?? EVENT_KINDS[0];
}

/**
 * Spawn and expire this city's local events. Called from the map render pass and
 * from the online tick; it only writes when a timer actually crosses.
 */
export function syncMapEvents(state, layout, now = Date.now()) {
  if (!state || !layout) return [];
  const cityId = activeCityId(state);
  const record = cityRecord(state, cityId, true);
  if (!record) return [];
  const config = LIVE.events;
  let changed = false;
  for (const event of Object.values(record.events)) {
    if (event.status === 'active' && event.expiresAt <= now) {
      event.status = 'expired';
      changed = true;
    }
  }
  const active = () => Object.values(record.events).filter((event) => event.status === 'active' && event.expiresAt > now);
  const unlocked = DISTRICTS.filter((district) => state.districts?.[district.id]?.unlocked);
  if (active().length < config.maxActive && unlocked.length >= 2 && now >= (record.nextEventAt || 0)) {
    const counter = record.spawnCount;
    const rand = seededRandom(hashSeed('event', layout.cityNumber, layout.seed, counter));
    const district = unlocked[Math.floor(rand() * unlocked.length)];
    const area = layout.districts?.[district.id]?.rect ?? district.rect;
    const kind = EVENT_KINDS[counter % EVENT_KINDS.length];
    const id = `${cityId}:evt:${counter + 1}`;
    record.events[id] = {
      id,
      kind: kind.id,
      districtId: district.id,
      x: area.x + area.w * (0.3 + rand() * 0.4),
      y: area.y + area.h * (0.45 + rand() * 0.3),
      spawnedAt: now,
      expiresAt: now + config.durationMs,
      status: 'active',
      resolvedAt: null,
    };
    record.spawnCount = counter + 1;
    record.nextEventAt = now + config.intervalMs;
    changed = true;
  }
  if (changed) {
    // Keep the log from growing without bound across long sessions.
    const rows = Object.values(record.events);
    if (rows.length > 16) {
      const keep = rows
        .sort((a, b) => (a.status === 'active' ? 0 : 1) - (b.status === 'active' ? 0 : 1) || b.spawnedAt - a.spawnedAt)
        .slice(0, 16);
      record.events = Object.fromEntries(keep.map((event) => [event.id, event]));
    }
  }
  return active().map((event) => {
    const kind = eventConfigFor(event.kind);
    return { ...event, label: kind.label, icon: kind.icon, blurb: kind.blurb };
  });
}

/** Resolve a visible event: burst Gems and a temporary 2× overdrive. */
export function resolveMapEvent(state, cityId, eventId, now = Date.now()) {
  const record = cityRecord(state, cityId, true);
  const event = record?.events?.[eventId];
  if (!event) return { ok: false, reason: 'unknown-event' };
  if (event.status !== 'active' || event.expiresAt <= now) return { ok: false, reason: 'expired' };
  const config = LIVE.events;
  const multiplier = config.kindMultipliers[event.kind] ?? 1;
  const gems = Math.max(0, Math.round(config.gemReward * multiplier));
  event.status = 'resolved';
  event.resolvedAt = now;
  const overdrive = {
    multiplier: config.overdriveMultiplier,
    startedAt: now,
    expiresAt: now + config.overdriveMs,
    kind: event.kind,
  };
  ensureMapMechanicsState(state).overdrive = overdrive;
  if (gems > 0) addMoney(state, 'gems', gems);
  return { ok: true, gems, overdrive, kind: event.kind, event: eventConfigFor(event.kind) };
}

/** The live countdown, reward and overdrive preview for an event card. */
export function mapEventQuote(state, cityId, eventId, now = Date.now()) {
  const record = cityRecord(state, cityId);
  const event = record?.events?.[eventId];
  if (!event) return { ok: false, reason: 'unknown-event' };
  const config = LIVE.events;
  const kind = eventConfigFor(event.kind);
  const active = event.status === 'active' && event.expiresAt > now;
  const multiplier = config.kindMultipliers[event.kind] ?? 1;
  return {
    ok: true,
    active,
    expired: !active,
    event,
    kind: event.kind,
    label: kind.label,
    icon: kind.icon,
    blurb: kind.blurb,
    districtId: event.districtId,
    expiresAt: event.expiresAt,
    remainingMs: Math.max(0, event.expiresAt - now),
    gems: Math.max(0, Math.round(config.gemReward * multiplier)),
    overdriveMultiplier: config.overdriveMultiplier,
    overdriveMs: config.overdriveMs,
  };
}

/** Overdrive left on the clock, for the HUD. */
export function overdriveRemainingMs(state, now = Date.now()) {
  const overdrive = activeOverdrive(state, now);
  return overdrive ? Math.max(0, overdrive.expiresAt - now) : 0;
}
