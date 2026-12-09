/**
 * Deterministic world-canvas layout composition.
 *
 * One call to `cityLayout(city, prestige)` produces everything the renderer
 * and the hit tests need: the archetype geometry, seven district footprints
 * with their business slots, the signature landmark, three fogged expansion
 * zones whose union is the camera's current pan boundary, and the props.
 *
 * The result is plain, cached data. District ids and business ids are stable,
 * so every existing save keeps working while the geometry moves.
 */

import { cityBiome, cityGenerationConfig, citySeed, mulberry32 } from '../data/cityGen.js';
import { ARCHETYPE_WORLD, CITY_MAP_ARCHETYPE_BY_ID, buildArchetype } from './archetypes.js';
import { cityMapEntry, cityMapVersion } from './cities.js';
import {
  arrangeSlots,
  districtHubSlot,
  districtMetrics,
  padBounds,
  pointInRect,
  polylineLength,
  rect,
  rectsOverlap,
  unionBounds,
} from './geometry.js';

const LAYOUT_LIMIT = 36;
const LAYOUT_CACHE = new Map();

function clampCity(value) {
  return Math.max(1, Math.min(25, Math.floor(Number(value) || 1)));
}

function clampPrestige(value) {
  return Math.max(0, Math.min(1e6, Math.floor(Number(value) || 0)));
}

const ZONE_FOR_ORDER = [0, 0, 1, 1, 1, 2, 2];

function configMode(config) {
  const mode = config?.prestigeShuffleMode ?? 'subtle';
  return ['none', 'subtle', 'full'].includes(mode) ? mode : 'subtle';
}

function districtDefs(entry, districts, prestige, mode) {
  return districts.map((district, order) => {
    const plan = entry.districtPlan?.[district.id] ?? {};
    const zoneIndex = Math.max(0, Math.min(2, ZONE_FOR_ORDER[order] ?? 0));
    return {
      ...district,
      shape: plan.shape ?? 'block',
      zoneIndex,
      zone: plan.zone ?? `zone${zoneIndex + 1}`,
    };
  });
}

/** Nudge an anchor until its footprint clears every other placed district. */
function resolveAnchor(point, size, placed, world, rand) {
  const margin = 80;
  const candidate = { ...point };
  const fits = (test) => {
    const area = rect(test.x - size.w / 2, test.y - size.h / 2, size.w, size.h);
    if (area.x < 24 || area.y < 24 || area.x + area.w > world.w - 24 || area.y + area.h > world.h - 24) return false;
    return !placed.some((entry) => rectsOverlap(area, entry.area, 64));
  };
  if (fits(candidate)) return candidate;
  for (let step = 1; step <= 26; step += 1) {
    const angle = (step * 2.399963) % (Math.PI * 2);
    const distance = step * 62;
    const test = {
      x: Math.max(margin + size.w / 2, Math.min(world.w - margin - size.w / 2, candidate.x + Math.cos(angle) * distance)),
      y: Math.max(margin + size.h / 2, Math.min(world.h - margin - size.h / 2, candidate.y + Math.sin(angle) * distance)),
    };
    if (fits(test)) return test;
  }
  return {
    x: Math.max(margin + size.w / 2, Math.min(world.w - margin - size.w / 2, candidate.x + (rand() - 0.5) * 40)),
    y: Math.max(margin + size.h / 2, Math.min(world.h - margin - size.h / 2, candidate.y + (rand() - 0.5) * 40)),
  };
}

/** Keep the landmark and monument clear of every district and of each other. */
function openSpot(preferred, radius, occupied, world, rand) {
  const probe = (point) => point.x - radius > 60
    && point.y - radius > 60
    && point.x + radius < world.w - 60
    && point.y + radius < world.h - 60
    && !occupied.some((area) => rectsOverlap(
      rect(point.x - radius, point.y - radius, radius * 2, radius * 2),
      area,
      24,
    ));
  if (probe(preferred)) return preferred;
  for (let ring = 1; ring <= 16; ring += 1) {
    for (let slot = 0; slot < 10; slot += 1) {
      const angle = (slot / 10) * Math.PI * 2 + ring * 0.4;
      const point = {
        x: preferred.x + Math.cos(angle) * ring * 90,
        y: preferred.y + Math.sin(angle) * ring * 90,
      };
      if (probe(point)) return point;
    }
  }
  return {
    x: world.w * (0.2 + rand() * 0.6),
    y: world.h * (0.2 + rand() * 0.6),
  };
}

function makeScenery({ world, geometry, districtsById, monument, landmark, rand, ocean, space }) {
  const dense = 220;
  const scenery = [];
  const landAreas = geometry.land ?? [];
  const waterPaths = geometry.waterPaths ?? [];
  const onLand = (x, y) => {
    if (space) return true;
    if (!ocean) return true;
    return landAreas.some((area) => pointInRect(x, y, area, -30));
  };
  for (let guard = 0; scenery.length < dense && guard < dense * 22; guard += 1) {
    const x = 30 + rand() * (world.w - 60);
    const y = 30 + rand() * (world.h - 60);
    if (!onLand(x, y)) continue;
    if (districtsById.some((district) => pointInRect(x, y, district.rect, 36))) continue;
    if (Math.hypot(x - monument.x, y - monument.y) < 96) continue;
    if (Math.hypot(x - landmark.x, y - landmark.y) < landmark.r + 60) continue;
    if (waterPaths.some((path) => pointNearPolyline(x, y, path.points, path.width / 2 + 24))) continue;
    const tree = !space && rand() < 0.62;
    const radius = tree ? 9 + rand() * 7 : 4 + rand() * 5;
    scenery.push({
      x,
      y,
      r: radius,
      kind: tree ? 'tree' : (space ? 'shard' : 'shrub'),
      tone: Math.floor(rand() * 3),
      lean: rand() - 0.5,
    });
  }
  return scenery;
}

function pointNearPolyline(x, y, points, distance) {
  if (!Array.isArray(points) || points.length < 2) return false;
  const limit = distance * distance;
  for (let index = 1; index < points.length; index += 1) {
    const a = points[index - 1];
    const b = points[index];
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const lengthSq = dx * dx + dy * dy || 1;
    const t = Math.max(0, Math.min(1, ((x - a.x) * dx + (y - a.y) * dy) / lengthSq));
    const px = a.x + dx * t;
    const py = a.y + dy * t;
    if ((x - px) ** 2 + (y - py) ** 2 < limit) return true;
  }
  return false;
}

function makeParks({ world, geometry, districtsById, occupied, rand }) {
  const parks = [];
  const landAreas = geometry.land ?? [];
  for (let attempt = 0; attempt < 12 && parks.length < 3; attempt += 1) {
    const w = 280 + rand() * 260;
    const h = 200 + rand() * 200;
    const area = rect(80 + rand() * Math.max(1, world.w - w - 160), 80 + rand() * Math.max(1, world.h - h - 160), w, h);
    if (districtsById.some((district) => rectsOverlap(area, district.rect, 44))) continue;
    if (occupied.some((item) => rectsOverlap(area, item, 30))) continue;
    if (landAreas.length && !landAreas.some((land) => (
      area.x >= land.x - 40 && area.y >= land.y - 40
      && area.x + area.w <= land.x + land.w + 40
      && area.y + area.h <= land.y + land.h + 40
    ))) continue;
    parks.push({
      ...area,
      rx: 16,
      shape: 'lawn',
      trees: Array.from({ length: 4 + Math.floor(rand() * 4) }, () => ({
        x: area.x + 20 + rand() * (area.w - 40),
        y: area.y + 18 + rand() * (area.h - 36),
        r: 9 + rand() * 6,
      })),
    });
  }
  return parks;
}

/**
 * One curved connector between two district anchors. The bend is seeded, so a
 * prestige run re-routes the bridge, ferry lane or monorail just as it moves
 * the districts themselves.
 */
function transitPath(from, to, kind, rand) {
  const dx = to.x - from.x;
  const dy = to.y - from.y;
  const length = Math.max(1, Math.hypot(dx, dy));
  const nx = -dy / length;
  const ny = dx / length;
  const bend = (kind === 'ferry' ? 120 : 70) * (rand() < 0.5 ? -1 : 1);
  const control = {
    x: (from.x + to.x) / 2 + nx * bend,
    y: (from.y + to.y) / 2 + ny * bend,
  };
  const points = [];
  for (let step = 0; step <= 24; step += 1) {
    const t = step / 24;
    const one = 1 - t;
    points.push({
      x: one * one * from.x + 2 * one * t * control.x + t * t * to.x,
      y: one * one * from.y + 2 * one * t * control.y + t * t * to.y,
    });
  }
  return points;
}

/**
 * The connectors a player can build in this city: a bridge, a ferry dock and a
 * monorail link, each joining districts in different zones (or opposite ends of
 * the same zone) so the geography gates the network.
 */
function makeTransitLinks(archetypeId, districtList, cityNumber, rand) {
  const byZone = [0, 1, 2].map((index) => districtList.filter((district) => district.zoneIndex === index));
  const pick = (zone, index = 0) => {
    const members = byZone[zone] ?? [];
    return members.length ? members[index % members.length] : null;
  };
  const specs = [];
  const add = (kind, zone, from, to) => {
    if (!from || !to || from.id === to.id) return;
    specs.push({ kind, zone, from, to });
  };
  if (archetypeId === 'archipelago') {
    add('bridge', 1, pick(0, 0), pick(1, 0));
    add('ferry', 2, pick(1, 0), pick(2, 0));
    add('bridge', 1, pick(0, 1), pick(1, 1));
  } else if (archetypeId === 'grand_delta') {
    add('bridge', 1, pick(0, 0), pick(1, 0));
    add('ferry', 2, pick(1, 1), pick(2, 0));
    add('bridge', 2, pick(1, 0), pick(2, 1));
  } else if (archetypeId === 'canyon_ridge') {
    add('monorail', 1, pick(0, 0), pick(1, 0));
    add('monorail', 2, pick(1, 1), pick(2, 0));
    add('bridge', 1, pick(0, 2), pick(1, 1));
  } else if (archetypeId === 'arcology_ring') {
    add('monorail', 1, pick(0, 0), pick(1, 0));
    add('monorail', 2, pick(1, 1), pick(2, 0));
    add('ferry', 2, pick(1, 0), pick(2, 1));
  } else {
    add('monorail', 1, pick(0, 0), pick(1, 0));
    add('monorail', 2, pick(1, 1), pick(2, 0));
    add('ferry', 2, pick(0, 1), pick(2, 1));
  }
  const labels = { bridge: 'Bridge', ferry: 'Ferry Dock', monorail: 'Monorail Link' };
  return specs.map((spec, index) => ({
    id: `${spec.kind}:${spec.from.id}:${spec.to.id}`,
    kind: spec.kind,
    label: labels[spec.kind] ?? 'Connector',
    fromId: spec.from.id,
    toId: spec.to.id,
    gates: [spec.from.id, spec.to.id],
    zone: spec.zone,
    cityNumber,
    path: transitPath(spec.from.anchor, spec.to.anchor, spec.kind, rand),
    baseCost: Math.round(18_000 * Math.pow(1.7, spec.zone) * (1 + index * 0.18)),
  }));
}

/**
 * The full deterministic map for one city at one prestige level.
 *
 * `options` is kept for tests and tooling: `districts` injects the live district
 * ladder, `config` injects a tuning object instead of the live one.
 */
export function cityLayout(cityNumber, prestigeCount = 0, options = {}) {
  const city = clampCity(cityNumber);
  const prestige = clampPrestige(prestigeCount);
  const config = { ...cityGenerationConfig(), ...(options.config ?? {}) };
  const mode = configMode(config);
  const variant = mode === 'none' ? 0 : prestige;
  const districts = Array.isArray(options.districts) && options.districts.length ? options.districts : [];
  const entry = cityMapEntry(city);
  // The older `city_generation_config.city_overrides` row keeps working: a
  // name, palette or archetype there is merged over the manifest blueprint.
  const legacy = config.cityOverrides?.[city];
  if (legacy) {
    if (legacy.archetype) entry.archetype = legacy.archetype;
    if (legacy.theme || legacy.name) {
      const biome = cityBiome(city, config);
      entry.biome = {
        id: biome.theme,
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
    if (legacy.name) entry.name = legacy.name;
    if (legacy.landmarkName) entry.landmark.name = legacy.landmarkName;
  }
  const archetype = CITY_MAP_ARCHETYPE_BY_ID.get(entry.archetype) ?? CITY_MAP_ARCHETYPE_BY_ID.get('spiral_metropolis');
  const world = ARCHETYPE_WORLD[archetype.id] ?? { w: 3400, h: 3400 };
  const defs = districtDefs(entry, districts, prestige, mode);
  const key = [
    city, prestige, archetype.id, mode, cityMapVersion(), world.w, world.h,
    JSON.stringify(legacy ?? {}),
    JSON.stringify(entry.districtPlan), JSON.stringify(entry.expansionZones),
    defs.map((district) => `${district.id}:${district.businessCount}:${district.shape}`).join(';'),
  ].join('|');
  const cached = LAYOUT_CACHE.get(key);
  if (cached) return cached;

  const seed = citySeed(city, mode === 'none' ? 0 : prestige);
  const rand = mulberry32(seed);
  const ordered = mode === 'full' ? [...defs.slice(prestige % 7), ...defs.slice(0, prestige % 7)] : defs;
  const sizes = Object.fromEntries(ordered.map((district) => [
    district.id,
    districtMetrics(district.businessCount, district.shape),
  ]));
  const orientation = {
    rotation: ((seed % 16) / 16) * Math.PI * 2 + variant * 0.37,
    flipX: variant % 2 === 1 && archetype.id !== 'spiral_metropolis' && archetype.id !== 'arcology_ring',
    flipY: Math.floor(variant / 2) % 2 === 1 && archetype.id !== 'canyon_ridge',
  };

  const geometry = buildArchetype(archetype.id, {
    world,
    districts: ordered,
    sizes,
    rand,
    orientation,
  });

  const placed = [];
  const districtsById = [];
  const districtMap = {};
  ordered.forEach((district) => {
    const size = sizes[district.id];
    const preferred = geometry.anchors[district.id] ?? { x: world.w / 2, y: world.h / 2 };
    const anchor = resolveAnchor(preferred, size, placed, world, rand);
    const area = rect(anchor.x - size.w / 2, anchor.y - size.h / 2, size.w, size.h);
    placed.push({ area, districtId: district.id });
    const slots = arrangeSlots(area, district.businessCount, district.shape);
    const record = {
      id: district.id,
      order: district.order,
      zone: district.zone,
      zoneIndex: district.zoneIndex,
      shape: district.shape,
      rect: area,
      anchor,
      slots,
      hub: districtHubSlot(slots, district.businessCount),
      businessCount: district.businessCount,
    };
    districtMap[district.id] = record;
    districtsById.push(record);
  });

  const occupied = districtsById.map((district) => district.rect);
  const monument = openSpot(
    geometry.monument ?? { x: world.w / 2, y: world.h / 2 },
    64,
    occupied,
    world,
    rand,
  );
  occupied.push(rect(monument.x - 70, monument.y - 70, 140, 140));
  // The signature landmark moves with the prestige seed, so a fresh run has a
  // new skyline rather than the same plot repainted.
  const preferredLandmark = geometry.landmarkSpot ?? { x: world.w / 2, y: world.h / 3 };
  const landmarkSpot = openSpot(
    {
      x: preferredLandmark.x + (rand() - 0.5) * 260,
      y: preferredLandmark.y + (rand() - 0.5) * 200,
    },
    archetype.id === 'archipelago' ? 64 : 86,
    occupied,
    world,
    rand,
  );
  const landmark = {
    key: entry.landmark.key,
    name: entry.landmark.name,
    perk: entry.landmark.perk ?? entry.biome.perk,
    x: landmarkSpot.x,
    y: landmarkSpot.y,
    r: 78,
    cityNumber: city,
    cityName: entry.name,
    flavor: entry.biome.flavor,
    accent: entry.biome.accent,
    zone: geometry.landmarkZone ?? 0,
  };

  const scenery = makeScenery({
    world,
    geometry,
    districtsById,
    monument,
    landmark,
    rand,
    ocean: Boolean(geometry.ocean),
    space: Boolean(geometry.space),
  });
  const parks = makeParks({ world, geometry, districtsById, occupied, rand });

  const zones = (geometry.zones ?? []).map((zone, index) => {
    const definition = entry.expansionZones?.[index] ?? {};
    const memberIds = districtsById.filter((district) => district.zoneIndex === index).map((district) => district.id);
    return {
      ...zone,
      id: zone.id ?? `zone${index + 1}`,
      index,
      label: definition.label || zone.label,
      unlockCost: Math.max(0, Number(definition.unlockCost) || 0),
      districts: memberIds.length ? memberIds : zone.districts,
      regions: (zone.regions ?? []).map((region) => ({ ...region })),
    };
  });

  const rings = (geometry.rings ?? []).map((ring) => ({ ...ring }));
  const spokes = (geometry.spokes ?? []).map((spoke) => ({ ...spoke }));
  const bridges = (geometry.bridges ?? []).map((bridge) => ({ ...bridge }));
  const transitLinks = makeTransitLinks(archetype.id, districtsById, city, rand);
  const trafficPaths = (geometry.trafficPaths ?? []).map((points) => points.map((point) => ({ ...point })));
  const vanPath = trafficPaths.reduce((best, points) => (
    polylineLength(points) > polylineLength(best) ? points : best
  ), trafficPaths[0] ?? [
    { x: world.w / 2, y: 40 },
    { x: world.w / 2, y: world.h - 40 },
  ]);

  const layout = {
    cityNumber: city,
    prestigeCount: prestige,
    cityName: entry.name,
    locked: false,
    mode,
    seed,
    archetype: { id: archetype.id, label: archetype.label, blurb: archetype.blurb },
    biome: entry.biome,
    name: entry.name,
    world,
    bounds: { x: 0, y: 0, w: world.w, h: world.h },
    zones,
    districts: districtMap,
    districtList: districtsById,
    land: geometry.land ?? [],
    water: geometry.water ?? [],
    waterPaths: geometry.waterPaths ?? [],
    waterRings: geometry.waterRings ?? [],
    canals: geometry.canals ?? [],
    locks: geometry.locks ?? [],
    barges: geometry.barges ?? [],
    ferries: geometry.ferries ?? [],
    ocean: Boolean(geometry.ocean),
    space: Boolean(geometry.space),
    roads: geometry.roads ?? [],
    paths: geometry.paths ?? [],
    railPaths: geometry.railPaths ?? [],
    connectors: geometry.connectors ?? [],
    rings,
    spokes,
    roundabouts: [],
    diagonals: [],
    ringRoads: rings,
    bridges,
    transitLinks,
    trafficPaths,
    traffic: {
      horizontal: (geometry.roads ?? []).filter((road) => road.axis === 'h').map((road) => road.y + road.h / 2),
      vertical: (geometry.roads ?? []).filter((road) => road.axis === 'v').map((road) => road.x + road.w / 2),
      paths: trafficPaths,
    },
    parks,
    scenery,
    groundPatches: Array.from({ length: 20 }, () => ({
      x: rand() * world.w,
      y: rand() * world.h,
      rx: 260 + rand() * 460,
      ry: 160 + rand() * 280,
      light: rand() < 0.6,
      alpha: 0.04 + rand() * 0.05,
    })),
    landmark,
    monument,
    vanPath,
    vanX: vanPath[0]?.x ?? world.w / 2,
    plots: Object.fromEntries(districtsById.map((district) => [district.id, {
      flow: district.shape === 'strip' ? 'serpentine' : district.shape === 'lshape' ? 'reverse' : 'row',
      insetX: 0,
      insetY: 0,
      shape: district.shape,
    }])),
  };

  LAYOUT_CACHE.set(key, layout);
  if (LAYOUT_CACHE.size > LAYOUT_LIMIT) {
    const oldest = LAYOUT_CACHE.keys().next().value;
    LAYOUT_CACHE.delete(oldest);
  }
  return layout;
}

/** Districts whose `unlocked` flag is set, in ladder order. */
export function unlockedDistrictIds(state) {
  const ids = [];
  for (const [id, district] of Object.entries(state?.districts ?? {})) {
    if (district?.unlocked) ids.push(id);
  }
  return ids;
}

/** Zone state for the current save: unlocked zones reveal their fog and land. */
export function cityZoneState(layout, state) {
  const unlocked = new Set(unlockedDistrictIds(state));
  return (layout?.zones ?? []).map((zone) => ({
    ...zone,
    unlocked: zone.districts.some((id) => unlocked.has(id)),
    fullyUnlocked: zone.districts.every((id) => unlocked.has(id)),
    revealedDistricts: zone.districts.filter((id) => unlocked.has(id)),
  }));
}

/**
 * The camera's pan boundary: only the territory the player has reached. It
 * grows the moment a district in a new zone unlocks.
 */
export function cityPanBounds(layout, state) {
  if (!layout) return { x: 0, y: 0, w: 1, h: 1 };
  const zones = cityZoneState(layout, state).filter((zone) => zone.unlocked);
  const chosen = zones.length ? zones : [cityZoneState(layout, state)[0]].filter(Boolean);
  const regions = chosen.flatMap((zone) => zone.regions ?? []);
  return padBounds(unionBounds(regions.length ? regions : [layout.bounds]), 220);
}

/** Is this point inside a locked expansion zone? */
export function lockedZoneAt(layout, state, x, y) {
  if (!layout) return null;
  for (const zone of cityZoneState(layout, state)) {
    if (zone.unlocked) continue;
    if (zone.ring) {
      const distance = Math.hypot(x - zone.ring.x, y - zone.ring.y);
      if (distance >= zone.ring.r0 && distance <= zone.ring.r1) return zone;
      continue;
    }
    if ((zone.regions ?? []).some((region) => pointInRect(x, y, region))) return zone;
  }
  return null;
}

/** The district a tap on a locked territory should open in the unlock panel. */
export function lockedZoneDistrict(layout, state, zoneId) {
  const zone = (layout?.zones ?? []).find((item) => item.id === zoneId);
  const unlocked = new Set(unlockedDistrictIds(state));
  const id = (zone?.districts ?? []).find((districtId) => !unlocked.has(districtId));
  return id ?? zone?.districts?.[0] ?? null;
}

export const CITY_LAYOUT_SPACING = Object.freeze({ minDistrictGap: 64 });
