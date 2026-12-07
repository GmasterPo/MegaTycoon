/**
 * The 25-city blueprint manifest.
 *
 * `data/cities_25.json` is the authoritative layout manifest: each city names
 * its spatial archetype, biome palette, landmark, district footprints and
 * territory expansion zones. This module loads it, validates it and merges the
 * live `game_config.city_map_overrides` row over it. When the file cannot be
 * fetched (first launch offline), the same blueprint is derived from the
 * built-in biome table, so the map is never blank.
 */

import { CITY_BIOMES, BIOME_BY_ID, citySeed } from '../data/cityGen.js';
import { CITIES } from '../data/world.js';
import { CITY_MAP_ARCHETYPES, CITY_MAP_ARCHETYPE_BY_ID } from './archetypes.js';
import { DISTRICT_SHAPES } from './geometry.js';

export const CITY_MAP_MANIFEST_VERSION = 1;
export const CITY_MAP_MANIFEST_URL = new URL('../../data/cities_25.json', import.meta.url);

const DISTRICT_IDS = ['area1', 'area2', 'area3', 'area4', 'area5', 'area6', 'area7'];
const ZONE_FOR_ORDER = [0, 0, 1, 1, 1, 2, 2];

/**
 * One archetype per city, chosen for its fiction: harbors are archipelagos,
 * canyons are canyon ridges, the orbital cities are ring arcologies.
 */
export const DEFAULT_ARCHETYPES = Object.freeze([
  'spiral_metropolis',
  'archipelago',
  'canyon_ridge',
  'canyon_ridge',
  'arcology_ring',
  'grand_delta',
  'canyon_ridge',
  'archipelago',
  'archipelago',
  'canyon_ridge',
  'grand_delta',
  'grand_delta',
  'spiral_metropolis',
  'canyon_ridge',
  'grand_delta',
  'archipelago',
  'archipelago',
  'spiral_metropolis',
  'canyon_ridge',
  'archipelago',
  'canyon_ridge',
  'arcology_ring',
  'grand_delta',
  'arcology_ring',
  'spiral_metropolis',
]);

const SHAPES_BY_DISTRICT = Object.freeze({
  area1: ['strip', 'plaza', 'lshape'],
  area2: ['plaza', 'strip', 'lshape'],
  area3: ['lshape', 'plaza', 'strip'],
  area4: ['block', 'strip', 'lshape'],
  area5: ['plaza', 'lshape', 'block'],
  area6: ['block', 'plaza', 'lshape'],
  area7: ['block', 'block', 'plaza'],
});

const ZONE_LABELS = ['Starter Territory', 'Inner Territory', 'Outer Territory'];

function clampCity(value) {
  return Math.max(1, Math.min(25, Math.floor(Number(value) || 1)));
}

function clampCost(value) {
  const number = Number(value);
  if (!Number.isFinite(number) || number < 0) return 0;
  return Math.min(1e30, Math.floor(number));
}

function cleanText(value, max) {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max);
}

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

function paletteFromBiome(biome) {
  return {
    id: biome.id,
    name: biome.name,
    flavor: biome.flavor,
    perk: biome.perk,
    ground: [...biome.ground],
    grass: biome.grass,
    road: biome.road,
    roadLine: biome.roadLine,
    water: biome.water,
    waterDeep: biome.waterDeep,
    foliage: { ...biome.foliage },
    roof: biome.roof,
    accent: biome.accent,
    cars: [...biome.cars],
  };
}

function defaultDistrictPlan(cityNumber) {
  const city = clampCity(cityNumber);
  const plan = {};
  DISTRICT_IDS.forEach((id, order) => {
    const options = SHAPES_BY_DISTRICT[id];
    const shape = options[(city - 1 + order) % options.length];
    plan[id] = {
      shape: DISTRICT_SHAPES.includes(shape) ? shape : 'block',
      zone: `zone${ZONE_FOR_ORDER[order] + 1}`,
    };
  });
  return plan;
}

function defaultExpansionCosts(cityNumber) {
  const scale = Math.pow(1.34, clampCity(cityNumber) - 1);
  return [
    0,
    Math.round(25_000 * scale),
    Math.round(750_000 * scale),
  ];
}

/** The built-in blueprint for one city; identical to the shipped JSON. */
export function defaultCityBlueprint(cityNumber) {
  const city = clampCity(cityNumber);
  const biome = CITY_BIOMES[city - 1];
  const meta = CITIES[city - 1];
  const costs = defaultExpansionCosts(city);
  return {
    id: `city_${city}`,
    number: city,
    name: meta?.name ?? biome.name,
    archetype: DEFAULT_ARCHETYPES[city - 1] ?? 'spiral_metropolis',
    biome: paletteFromBiome(biome),
    landmark: {
      key: biome.landmark.key,
      name: biome.landmark.name,
      perk: biome.landmark.perk,
    },
    districtPlan: defaultDistrictPlan(city),
    expansionZones: [0, 1, 2].map((index) => ({
      id: `zone${index + 1}`,
      label: ZONE_LABELS[index],
      unlockCost: costs[index],
    })),
  };
}

function normalizePalette(value, fallback) {
  const source = objectValue(value);
  if (!source) return { ...fallback };
  const theme = BIOME_BY_ID.get(String(source.id ?? '').trim().toLowerCase());
  const palette = theme ? paletteFromBiome(theme) : { ...fallback };
  const name = cleanText(source.name, 40);
  if (name) palette.name = name;
  const accent = cleanText(source.accent, 12);
  if (/^#[0-9a-f]{6}$/i.test(accent)) palette.accent = accent;
  return palette;
}

function normalizeDistrictPlan(value, fallback) {
  const source = objectValue(value) ?? {};
  const plan = {};
  for (const id of DISTRICT_IDS) {
    const entry = objectValue(source[id]) ?? {};
    const shape = typeof entry.shape === 'string' ? entry.shape.trim().toLowerCase() : '';
    const zone = Number(String(entry.zone ?? '').replace(/[^0-9]/g, ''));
    plan[id] = {
      shape: DISTRICT_SHAPES.includes(shape) ? shape : fallback[id].shape,
      zone: `zone${Number.isFinite(zone) ? Math.max(1, Math.min(3, zone)) : Number(fallback[id].zone.replace('zone', ''))}`,
    };
  }
  return plan;
}

function normalizeExpansionZones(value, fallback) {
  const source = Array.isArray(value) ? value : [];
  return [0, 1, 2].map((index) => {
    const entry = objectValue(source[index]) ?? {};
    return {
      id: `zone${index + 1}`,
      label: cleanText(entry.label, 32) || fallback[index].label,
      unlockCost: entry.unlockCost === undefined && entry.unlock_cost === undefined
        ? fallback[index].unlockCost
        : clampCost(entry.unlockCost ?? entry.unlock_cost),
    };
  });
}

/** Validate one city entry against the built-in blueprint for that number. */
export function normalizeCityBlueprint(value, cityNumber) {
  const city = clampCity(cityNumber);
  const fallback = defaultCityBlueprint(city);
  const source = objectValue(value);
  if (!source) return fallback;
  const archetype = String(source.archetype ?? '').trim().toLowerCase();
  const landmarkSource = objectValue(source.landmark) ?? {};
  const biomeSource = objectValue(source.biome) ?? source.theme;
  return {
    id: `city_${city}`,
    number: city,
    name: cleanText(source.name, 40) || fallback.name,
    archetype: CITY_MAP_ARCHETYPE_BY_ID.has(archetype) ? archetype : fallback.archetype,
    biome: normalizePalette(biomeSource, fallback.biome),
    landmark: {
      key: fallback.landmark.key,
      name: cleanText(landmarkSource.name ?? source.landmarkName, 48) || fallback.landmark.name,
      perk: cleanText(landmarkSource.perk, 96) || fallback.landmark.perk,
    },
    districtPlan: normalizeDistrictPlan(source.districtPlan ?? source.district_plan, fallback.districtPlan),
    expansionZones: normalizeExpansionZones(source.expansionZones ?? source.expansion_zones, fallback.expansionZones),
  };
}

/** Validate the whole manifest; missing or broken cities take their default. */
export function normalizeCityMapManifest(value) {
  const source = objectValue(value);
  const rawCities = Array.isArray(source?.cities)
    ? source.cities
    : Array.isArray(source)
      ? source
      : [];
  const cities = [];
  for (let number = 1; number <= 25; number += 1) {
    const raw = rawCities.find((entry) => Number(entry?.number) === number) ?? rawCities[number - 1];
    cities.push(normalizeCityBlueprint(raw, number));
  }
  return {
    version: Math.max(1, Math.floor(Number(source?.version) || CITY_MAP_MANIFEST_VERSION)),
    cities,
  };
}

/** The shipped manifest source used to generate `data/cities_25.json`. */
export function cityMapManifestSeed() {
  return {
    version: CITY_MAP_MANIFEST_VERSION,
    generatedFrom: 'js/map/cities.js',
    cities: Array.from({ length: 25 }, (_, index) => defaultCityBlueprint(index + 1)),
  };
}

/* ------------------------------------------------------- live overrides */

const LIVE = {
  manifest: null,
  overrides: {},
  version: 0,
};

function overrideNumber(value) {
  const text = String(value ?? '').trim().toLowerCase();
  if (!text) return null;
  const digits = text.startsWith('city_') ? text.slice(5) : text;
  const number = Math.floor(Number(digits));
  return Number.isInteger(number) && number >= 1 && number <= 25 ? number : null;
}

function normalizeCostList(value) {
  const source = Array.isArray(value) ? value : objectValue(value);
  if (!source) return undefined;
  const costs = [0, 1, 2].map((index) => clampCost(source[index] ?? source[`zone${index + 1}`]));
  return costs;
}

function normalizeOverrideEntry(value) {
  const source = objectValue(value);
  if (!source) return null;
  const override = {};
  const archetype = String(source.archetype ?? '').trim().toLowerCase();
  if (CITY_MAP_ARCHETYPE_BY_ID.has(archetype)) override.archetype = archetype;
  const theme = String(source.theme ?? source.biome ?? '').trim().toLowerCase();
  if (BIOME_BY_ID.has(theme)) override.theme = theme;
  const name = cleanText(source.name, 40);
  if (name) override.name = name;
  const landmarkName = cleanText(source.landmarkName ?? source.landmark_name, 48);
  if (landmarkName) override.landmarkName = landmarkName;
  const costs = normalizeCostList(source.expansionCosts ?? source.expansion_costs);
  if (costs) override.expansionCosts = costs;
  const singleCost = source.expansionCost ?? source.expansion_cost;
  if (singleCost !== undefined) {
    const cost = clampCost(singleCost);
    override.expansionCosts = [0, cost, cost * 2];
  }
  return Object.keys(override).length ? override : null;
}

/** Validate the live `game_config.city_map_overrides` row. */
export function normalizeCityMapOverrides(value) {
  const source = objectValue(value);
  if (!source) return {};
  const overrides = {};
  for (const [key, entry] of Object.entries(source)) {
    const number = overrideNumber(key);
    if (!number) continue;
    const override = normalizeOverrideEntry(entry);
    if (override) overrides[number] = override;
  }
  return overrides;
}

/**
 * Merge `game_config` rows: the whole `city_map_overrides` object, plus
 * per-setting rows such as `city_map_overrides.city_4.archetype`, which arrive
 * as their own `key`/`value` pair from the dashboard.
 */
export function cityMapOverridesFromRows(rows) {
  const merged = {};
  for (const row of Array.isArray(rows) ? rows : []) {
    if (!row || typeof row !== 'object' || !row.key) continue;
    const key = String(row.key).trim();
    if (key === 'city_map_overrides' || key === 'city_map_override') {
      Object.assign(merged, normalizeCityMapOverrides(row.value));
      continue;
    }
    const match = key.match(/^city_map_overrides?[.:](city_\d+|\d+)(?:[.:](\w+))?$/i);
    if (!match) continue;
    const number = overrideNumber(match[1]);
    if (!number) continue;
    const field = (match[2] ?? '').toLowerCase();
    const value = objectValue(row.value) ?? row.value;
    const entry = { ...(merged[number] ?? {}) };
    if (!field) Object.assign(entry, normalizeOverrideEntry(value) ?? {});
    else if (field === 'archetype') entry.archetype = normalizeOverrideEntry({ archetype: value })?.archetype;
    else if (field === 'theme' || field === 'biome') entry.theme = normalizeOverrideEntry({ theme: value })?.theme;
    else if (field === 'name') entry.name = cleanText(value, 40) || undefined;
    else if (field === 'landmarkname' || field === 'landmark_name') entry.landmarkName = cleanText(value, 48) || undefined;
    else if (field === 'expansioncosts' || field === 'expansion_costs') entry.expansionCosts = normalizeCostList(value);
    for (const [name, item] of Object.entries(entry)) if (item === undefined) delete entry[name];
    if (Object.keys(entry).length) merged[number] = entry;
  }
  return merged;
}

export function applyCityMapOverrides(value) {
  LIVE.overrides = normalizeCityMapOverrides(value ?? {});
  LIVE.version += 1;
  return cityMapOverrides();
}

export function cityMapOverrides() {
  return JSON.parse(JSON.stringify(LIVE.overrides));
}

export function setCityMapManifest(value) {
  LIVE.manifest = value ? normalizeCityMapManifest(value) : null;
  LIVE.version += 1;
  return LIVE.manifest;
}

export function cityMapManifest() {
  return LIVE.manifest;
}

export function cityMapVersion() {
  return LIVE.version;
}

/**
 * One city's blueprint with live overrides applied. This is the only function
 * the layout generator reads, so a dashboard edit re-themes or re-routes a city
 * without touching the manifest file.
 */
export function cityMapEntry(cityNumber) {
  const city = clampCity(cityNumber);
  const base = LIVE.manifest?.cities?.[city - 1] ?? defaultCityBlueprint(city);
  const override = LIVE.overrides[city] ?? {};
  const palette = override.theme && BIOME_BY_ID.has(override.theme)
    ? { ...paletteFromBiome(BIOME_BY_ID.get(override.theme)), id: override.theme }
    : base.biome;
  const expansionZones = base.expansionZones.map((zone, index) => ({
    ...zone,
    unlockCost: override.expansionCosts ? clampCost(override.expansionCosts[index]) : zone.unlockCost,
  }));
  return {
    id: base.id,
    number: city,
    name: override.name || base.name,
    archetype: override.archetype || base.archetype,
    biome: { ...palette, foliage: { ...palette.foliage }, ground: [...palette.ground], cars: [...palette.cars] },
    landmark: {
      ...base.landmark,
      name: override.landmarkName || base.landmark.name,
    },
    districtPlan: { ...base.districtPlan },
    expansionZones,
    manifest: Boolean(LIVE.manifest),
  };
}

/** A stable seed for this city and prestige run, used by every variation. */
export function cityMapSeed(cityNumber, prestigeCount = 0) {
  return citySeed(cityNumber, prestigeCount);
}

/** Archetype metadata for the UI (city dossier, tests). */
export function cityMapArchetype(cityNumber) {
  const entry = cityMapEntry(cityNumber);
  return CITY_MAP_ARCHETYPE_BY_ID.get(entry.archetype) ?? CITY_MAP_ARCHETYPES[0];
}

/* -------------------------------------------------------------- loading */

const STORAGE_KEY = 'mega-city-tycoon.city-manifest.v1';

function storage() {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null;
  } catch {
    return null;
  }
}

function readCachedManifest() {
  try {
    const raw = storage()?.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeCachedManifest(manifest) {
  try {
    storage()?.setItem(STORAGE_KEY, JSON.stringify(manifest));
  } catch {
    /* a blocked storage only costs a fetch next launch */
  }
}

/**
 * Fetch `data/cities_25.json` once. The built-in blueprint stays in force if
 * the file cannot be read, and the last good copy is reused next launch.
 */
export async function loadCityMapManifest({ url = CITY_MAP_MANIFEST_URL, timeoutMs = 3500, force = false } = {}) {
  if (LIVE.manifest && !force) return LIVE.manifest;
  const cached = readCachedManifest();
  if (cached && !force) setCityMapManifest(cached);
  if (typeof fetch !== 'function') return LIVE.manifest;
  let timer = null;
  try {
    const controller = typeof AbortController === 'function' ? new AbortController() : null;
    if (controller && timeoutMs > 0) timer = setTimeout(() => controller.abort(), timeoutMs);
    const response = await fetch(url, controller ? { signal: controller.signal, cache: 'no-cache' } : undefined);
    if (!response?.ok) throw new Error(`city manifest HTTP ${response?.status ?? 'error'}`);
    const parsed = await response.json();
    const manifest = setCityMapManifest(parsed);
    writeCachedManifest(manifest);
    return manifest;
  } catch {
    return LIVE.manifest;
  } finally {
    if (timer) clearTimeout(timer);
  }
}
