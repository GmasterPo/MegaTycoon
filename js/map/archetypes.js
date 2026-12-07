/**
 * The five spatial archetypes of the world canvas.
 *
 * Each builder receives the world size, the seven district definitions with
 * their pre-measured footprints and the seeded RNG, and returns plain geometry:
 * land, water, transit paths, unlockable connectors, animated routes, the
 * signature landmark plot and the three territory expansion zones.
 *
 * The builders never read game state: `js/map/layout.js` composes their output
 * into one deterministic layout for a city and prestige run.
 */

import { arcPoints, districtMetrics, rect } from './geometry.js';

export const CITY_MAP_ARCHETYPES = Object.freeze([
  { id: 'archipelago', label: 'Archipelago', blurb: 'Islands, ocean crossings and ferry lines.' },
  { id: 'spiral_metropolis', label: 'Spiral Metropolis', blurb: 'Concentric rings around a central monument.' },
  { id: 'canyon_ridge', label: 'Canyon Ridge', blurb: 'Tiered mesas, switchbacks and rail tunnels.' },
  { id: 'grand_delta', label: 'Grand Delta', blurb: 'Branching rivers, locks and waterfront districts.' },
  { id: 'arcology_ring', label: 'Arcology Ring', blurb: 'Orbital platforms docking outward in rings.' },
]);

export const CITY_MAP_ARCHETYPE_BY_ID = new Map(CITY_MAP_ARCHETYPES.map((entry) => [entry.id, entry]));

const TAU = Math.PI * 2;

function jitter(rand, amount = 1) {
  return (rand() * 2 - 1) * amount;
}

function districtSizes(districts) {
  const sizes = {};
  for (const district of districts) {
    sizes[district.id] = districtMetrics(district.businessCount, district.shape ?? 'block');
  }
  return sizes;
}

function memberIds(districts, zoneIndex) {
  return districts.filter((district) => district.zoneIndex === zoneIndex).map((district) => district.id);
}

function zone(id, index, label, regions, districts, unlockCost, ring = null) {
  return { id, index, label, regions, districts: memberIds(districts, index), unlockCost, ...(ring ? { ring } : {}) };
}

function lineRectBetween(from, to, width) {
  const horizontal = Math.abs(to.x - from.x) >= Math.abs(to.y - from.y);
  const cx = (from.x + to.x) / 2;
  const cy = (from.y + to.y) / 2;
  if (horizontal) {
    return rect(cx - Math.abs(to.x - from.x) / 2, cy - width / 2, Math.abs(to.x - from.x), width);
  }
  return rect(cx - width / 2, cy - Math.abs(to.y - from.y) / 2, width, Math.abs(to.y - from.y));
}

function quadratic(p0, control, p1, steps = 26) {
  const points = [];
  for (let index = 0; index <= steps; index += 1) {
    const t = index / steps;
    const one = 1 - t;
    points.push({
      x: one * one * p0.x + 2 * one * t * control.x + t * t * p1.x,
      y: one * one * p0.y + 2 * one * t * control.y + t * t * p1.y,
    });
  }
  return points;
}

function rotateAround(point, pivot, angle) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const dx = point.x - pivot.x;
  const dy = point.y - pivot.y;
  return { x: pivot.x + dx * cos - dy * sin, y: pivot.y + dx * sin + dy * cos };
}

/* --------------------------------------------------------- archipelago */

function buildArchipelago({ world, districts, sizes, rand, orientation }) {
  const anchors = {};
  const land = [];
  const placed = [];
  const positions = [
    { x: 640, y: 820 },
    { x: 1620, y: 780 },
    { x: 2660, y: 700 },
    { x: 3300, y: 1420 },
    { x: 760, y: 1960 },
    { x: 1750, y: 1980 },
    { x: 2860, y: 2060 },
  ];
  districts.forEach((district, index) => {
    const base = positions[index] ?? { x: 700 + index * 420, y: 1000 };
    let point = {
      x: base.x + jitter(rand, 110),
      y: base.y + jitter(rand, 90),
    };
    if (orientation.flipX) point.x = world.w - point.x;
    if (orientation.flipY) point.y = world.h - point.y;
    const size = sizes[district.id];
    // Keep every island fully inside the ocean and apart from its neighbours.
    const pad = Math.max(size.w, size.h) / 2 + 170;
    point.x = Math.max(pad, Math.min(world.w - pad, point.x));
    point.y = Math.max(pad, Math.min(world.h - pad, point.y));
    let attempts = 0;
    while (placed.some((other) => Math.hypot(other.x - point.x, other.y - point.y) < (other.pad + pad) * 0.82) && attempts < 24) {
      point = rotateAround(point, { x: world.w / 2, y: world.h / 2 }, 0.16);
      point.x = Math.max(pad, Math.min(world.w - pad, point.x));
      point.y = Math.max(pad, Math.min(world.h - pad, point.y));
      attempts += 1;
    }
    placed.push({ ...point, pad });
    anchors[district.id] = point;
    land.push({
      ...rect(point.x - size.w / 2 - 100, point.y - size.h / 2 - 100, size.w + 200, size.h + 200),
      shape: 'island',
      rx: 120,
      sand: 18,
    });
  });

  const order = districts.map((district) => district.id);
  const bridges = [];
  for (let index = 1; index < order.length; index += 1) {
    const from = anchors[order[index - 1]];
    const to = anchors[order[index]];
    const span = lineRectBetween(from, to, 44);
    bridges.push({
      ...span,
      axis: span.w > span.h ? 'h' : 'v',
      kind: 'bridge',
      zone: districts[index].zoneIndex,
      gates: [order[index - 1], order[index]],
    });
  }

  const ferries = [
    { from: anchors[order[1]], to: anchors[order[4]], color: '#6fd8f5' },
    { from: anchors[order[3]], to: anchors[order[6]], color: '#f5c451' },
  ].map((ferry, index) => ({
    id: `ferry-${index}`,
    from: ferry.from,
    to: ferry.to,
    color: ferry.color,
    points: quadratic(
      ferry.from,
      {
        x: (ferry.from.x + ferry.to.x) / 2 + (index === 0 ? 220 : -260),
        y: (ferry.from.y + ferry.to.y) / 2 + (index === 0 ? -90 : 120),
      },
      ferry.to,
    ),
    speed: 0.014 + index * 0.004,
    zone: districts[index === 0 ? 1 : 3]?.zoneIndex ?? 1,
  }));

  const zones = [0, 1, 2].map((zoneIndex) => {
    const ids = memberIds(districts, zoneIndex);
    const regions = ids.map((id) => rect(
      anchors[id].x - sizes[id].w / 2 - 130,
      anchors[id].y - sizes[id].h / 2 - 130,
      sizes[id].w + 260,
      sizes[id].h + 260,
    ));
    return zone(`zone${zoneIndex + 1}`, zoneIndex, ['Harbor Isles', 'Trade Straits', 'Outer Atolls'][zoneIndex], regions, districts, 0);
  });

  const mainIsland = anchors[order[0]];
  return {
    ocean: true,
    anchors,
    land,
    water: [],
    roads: [],
    trafficPaths: [],
    bridges,
    ferries,
    // Island traffic crosses the bridge chain one district at a time.
    trafficPaths: order.slice(1).map((id, index) => [anchors[order[index]], anchors[id]]),
    barges: [],
    locks: [],
    rings: [],
    spokes: [],
    zones,
    monument: { x: mainIsland.x - sizes[order[0]].w / 2 - 40, y: mainIsland.y - sizes[order[0]].h / 2 - 40 },
    landmarkSpot: { x: 1120, y: 1360 },
    landmarkZone: 0,
  };
}

/* ---------------------------------------------------- spiral metropolis */

function buildSpiral({ world, districts, sizes, rand, orientation }) {
  const center = { x: world.w / 2, y: world.h / 2 };
  const rotation = orientation.rotation;
  const rings = [340, 700, 1050, 1380].map((r, index) => ({
    x: center.x,
    y: center.y,
    rx: r,
    ry: r,
    width: index === 0 ? 34 : 26,
    kind: index === 0 ? 'plaza' : 'road',
  }));
  const spokes = [];
  for (let spoke = 0; spoke < 8; spoke += 1) {
    const angle = rotation + (spoke / 8) * TAU;
    spokes.push({
      x1: center.x + Math.cos(angle) * 250,
      y1: center.y + Math.sin(angle) * 250,
      x2: center.x + Math.cos(angle) * 1420,
      y2: center.y + Math.sin(angle) * 1420,
    });
  }

  const plan = [
    { radius: 560, angle: -2.55 },
    { radius: 560, angle: -0.55 },
    { radius: 930, angle: 0.75 },
    { radius: 930, angle: 2.45 },
    { radius: 930, angle: 4.15 },
    { radius: 1240, angle: 1.65 },
    { radius: 1240, angle: 3.95 },
  ];
  const anchors = {};
  districts.forEach((district, index) => {
    const slot = plan[index] ?? { radius: 900, angle: index };
    const angle = slot.angle + rotation + jitter(rand, 0.09);
    const radius = slot.radius + jitter(rand, 34);
    anchors[district.id] = {
      x: center.x + Math.cos(angle) * radius,
      y: center.y + Math.sin(angle) * radius,
    };
  });

  const trafficPaths = rings.slice(1).map((ring) => arcPoints(ring.x, ring.y, ring.rx - 10, ring.ry - 10, 0, TAU, 72));
  for (const spoke of spokes) trafficPaths.push([{ x: spoke.x1, y: spoke.y1 }, { x: spoke.x2, y: spoke.y2 }]);

  const zones = [0, 1, 2].map((zoneIndex) => {
    const inner = [0, 760, 1130][zoneIndex];
    const outer = [760, 1130, 1520][zoneIndex];
    const half = outer + 90;
    return zone(
      `zone${zoneIndex + 1}`,
      zoneIndex,
      ['Inner Ring', 'Middle Ring', 'Outer Ring'][zoneIndex],
      [rect(center.x - half, center.y - half, half * 2, half * 2)],
      districts,
      0,
      { x: center.x, y: center.y, r0: inner, r1: outer },
    );
  });

  return {
    ocean: false,
    center,
    anchors,
    land: [{ ...rect(center.x - 250, center.y - 250, 500, 500), shape: 'disc', rx: 250 }],
    water: [],
    waterRings: [{ x: center.x, y: center.y, rx: 470, ry: 470, width: 34 }],
    roads: [],
    trafficPaths,
    rings,
    spokes,
    bridges: [],
    ferries: [],
    barges: [],
    locks: [],
    zones,
    monument: center,
    landmarkSpot: {
      x: center.x + Math.cos(rotation + 1.2) * 190,
      y: center.y + Math.sin(rotation + 1.2) * 190,
    },
    landmarkZone: 0,
  };
}

/* -------------------------------------------------------- canyon ridge */

function buildCanyon({ world, districts, sizes, rand, orientation }) {
  const tiers = [
    { y: 430, h: 540 },
    { y: 1170, h: 500 },
    { y: 1890, h: 540 },
  ];
  const land = tiers.map((tier, index) => ({
    ...rect(120 + (index % 2) * 40, tier.y, world.w - 300 - (index % 2) * 40, tier.h),
    shape: 'mesa',
    tier: index,
    rx: 70,
  }));
  const anchors = {};
  const plan = [
    { x: 780, tier: 0 },
    { x: 1980, tier: 0 },
    { x: 3020, tier: 0 },
    { x: 1120, tier: 1 },
    { x: 2520, tier: 1 },
    { x: 1500, tier: 2 },
    { x: 2880, tier: 2 },
  ];
  districts.forEach((district, index) => {
    const slot = plan[index] ?? { x: 900 + index * 380, tier: 0 };
    const tier = tiers[slot.tier];
    let x = slot.x + jitter(rand, 110);
    let y = tier.y + tier.h / 2 + jitter(rand, 46);
    if (orientation.flipX) x = world.w - x;
    if (orientation.flipY) y = world.h - y;
    const size = sizes[district.id];
    x = Math.max(140 + size.w / 2, Math.min(world.w - 140 - size.w / 2, x));
    y = Math.max(tier.y + size.h / 2 + 24, Math.min(tier.y + tier.h - size.h / 2 - 24, y));
    anchors[district.id] = { x, y };
  });

  // A switchback climbs between the tiers; a prestige run can mirror it, so
  // the same city re-opens with the highway climbing the other wall.
  const mirrorPath = (points) => points.map((point) => ({ x: orientation.flipX ? world.w - point.x : point.x, y: point.y }));
  const highway = mirrorPath([
    { x: 240, y: 2380 },
    { x: world.w - 240, y: 2300 },
    { x: world.w - 260, y: 1790 },
    { x: 250, y: 1730 },
    { x: 250, y: 1120 },
    { x: world.w - 250, y: 1060 },
    { x: world.w - 280, y: 560 },
    { x: 260, y: 640 },
  ]);
  const rail = mirrorPath([
    { x: 1850, y: 2520 },
    { x: 1520, y: 1820 },
    { x: 2050, y: 1460 },
    { x: 1720, y: 930 },
    { x: 1950, y: 380 },
  ]);

  const zones = [0, 1, 2].map((zoneIndex) => {
    const tier = tiers[zoneIndex];
    return zone(
      `zone${zoneIndex + 1}`,
      zoneIndex,
      ['Lower Ridge', 'Middle Mesa', 'High Plateau'][zoneIndex],
      [rect(60, tier.y - 90, world.w - 120, tier.h + 180)],
      districts,
      0,
    );
  });

  return {
    ocean: false,
    anchors,
    land,
    water: [{ ...rect(world.w - 760, world.h - 190, 560, 150), shape: 'lake' }],
    roads: [],
    trafficPaths: [highway],
    paths: [{ points: highway, width: 46, kind: 'highway' }],
    railPaths: [{ points: rail, width: 22, kind: 'rail' }],
    bridges: [],
    ferries: [],
    barges: [],
    locks: [],
    rings: [],
    spokes: [],
    zones,
    monument: { x: 3240, y: 350 },
    landmarkSpot: { x: 1820, y: 320 },
    landmarkZone: 0,
  };
}

/* ---------------------------------------------------------- grand delta */

function buildDelta({ world, districts, sizes, rand, orientation }) {
  const flip = orientation.flipX;
  const mirror = (point) => ({ x: flip ? world.w - point.x : point.x, y: point.y });
  const river = [
    { x: 1750, y: -60 },
    { x: 1880, y: 620 },
    { x: 2140, y: 1140 },
    { x: 2360, y: 1720 },
    { x: 2470, y: 2200 },
    { x: 2620, y: world.h + 60 },
  ].map(mirror);
  const branchA = [river[1], { x: 1150, y: 860 }, { x: 340, y: 1070 }].map((point) => ({ ...point }));
  const branchB = [river[2], { x: 2950, y: 1240 }, { x: world.w - 140, y: 1430 }];
  const waterPaths = [
    { points: river, width: 300, kind: 'river' },
    { points: branchA, width: 118, kind: 'river' },
    { points: branchB, width: 104, kind: 'river' },
  ];

  const plan = [
    { x: 1100, y: 700 },
    { x: 2820, y: 680 },
    { x: 900, y: 1460 },
    { x: 3080, y: 1420 },
    { x: 1280, y: 2060 },
    { x: 2680, y: 2100 },
    { x: 3260, y: 2140 },
  ];
  const anchors = {};
  districts.forEach((district, index) => {
    const slot = plan[index] ?? { x: 900 + index * 380, y: 1300 };
    let point = { x: slot.x + jitter(rand, 100), y: slot.y + jitter(rand, 80) };
    point = mirror(point);
    const size = sizes[district.id];
    point.x = Math.max(150 + size.w / 2, Math.min(world.w - 150 - size.w / 2, point.x));
    point.y = Math.max(320 + size.h / 2, Math.min(world.h - 170 - size.h / 2, point.y));
    anchors[district.id] = point;
  });

  const canalFor = (id) => {
    const point = anchors[id];
    const nearest = river.reduce((best, node) => (
      Math.hypot(node.x - point.x, node.y - point.y) < Math.hypot(best.x - point.x, best.y - point.y) ? node : best
    ), river[0]);
    const control = {
      x: (point.x + nearest.x) / 2 + jitter(rand, 60),
      y: (point.y + nearest.y) / 2 + jitter(rand, 60),
    };
    const points = quadratic(point, control, nearest, 18);
    return { id: `canal-${id}`, points, to: point };
  };
  const canals = districts.map((district) => canalFor(district.id));
  const locks = canals.slice(0, 4).map((canal, index) => {
    const at = canal.points[Math.floor(canal.points.length / 2)];
    return { id: `lock-${index}`, x: at.x - 22, y: at.y - 26, w: 44, h: 52 };
  });
  const barges = [
    { id: 'barge-0', points: river, speed: 0.012, color: '#d9a06b' },
    { id: 'barge-1', points: river.slice().reverse(), speed: 0.009, color: '#62c98a' },
    { id: 'barge-2', points: branchA, speed: 0.016, color: '#6fd8f5' },
  ];

  const bridges = [
    { ...rect(river[1].x - 150, 900, 300, 62), axis: 'h', kind: 'bridge', zone: 0, gates: ['area1', 'area2'] },
    { ...rect(river[3].x - 160, 1880, 320, 62), axis: 'h', kind: 'bridge', zone: 2, gates: ['area5', 'area6'] },
  ].map((bridge) => (flip ? { ...bridge, x: world.w - bridge.x - bridge.w } : bridge));

  const zones = [0, 1, 2].map((zoneIndex) => zone(
    `zone${zoneIndex + 1}`,
    zoneIndex,
    ['Upper Delta', 'Canal Belt', 'Harbor Mouth'][zoneIndex],
    [rect(70, [300, 1080, 1780][zoneIndex], world.w - 140, [740, 660, 720][zoneIndex])],
    districts,
    0,
  ));

  return {
    ocean: false,
    anchors,
    land: [],
    water: [],
    waterPaths,
    canals,
    roads: [],
    trafficPaths: canals.map((canal) => canal.points),
    bridges,
    ferries: [],
    barges,
    locks,
    rings: [],
    spokes: [],
    zones,
    monument: { x: flip ? world.w - 1540 : 1540, y: 420 },
    landmarkSpot: { x: river[1].x + 70, y: river[1].y + 120 },
    landmarkZone: 0,
  };
}

/* ------------------------------------------------------- arcology ring */

function buildArcology({ world, districts, sizes, rand, orientation }) {
  const center = { x: world.w / 2, y: world.h / 2 };
  const rotation = orientation.rotation;
  const rings = [320, 720, 1080, 1400].map((r, index) => ({
    x: center.x,
    y: center.y,
    rx: r,
    ry: r,
    width: index === 0 ? 44 : 30,
    kind: index === 0 ? 'core' : 'truss',
  }));
  const spokes = [];
  for (let spoke = 0; spoke < 6; spoke += 1) {
    const angle = rotation + (spoke / 6) * TAU;
    spokes.push({
      x1: center.x + Math.cos(angle) * 280,
      y1: center.y + Math.sin(angle) * 280,
      x2: center.x + Math.cos(angle) * 1420,
      y2: center.y + Math.sin(angle) * 1420,
    });
  }

  const plan = [
    { radius: 610, angle: -2.7 },
    { radius: 610, angle: -0.4 },
    { radius: 930, angle: 1.1 },
    { radius: 930, angle: 2.7 },
    { radius: 930, angle: 4.3 },
    { radius: 1250, angle: 0.2 },
    { radius: 1250, angle: 3.3 },
  ];
  const anchors = {};
  const land = [];
  const connectors = [];
  districts.forEach((district, index) => {
    const slot = plan[index] ?? { radius: 900, angle: index };
    const angle = slot.angle + rotation + jitter(rand, 0.08);
    const radius = slot.radius + jitter(rand, 30);
    const point = { x: center.x + Math.cos(angle) * radius, y: center.y + Math.sin(angle) * radius };
    anchors[district.id] = point;
    const size = sizes[district.id];
    land.push({
      ...rect(point.x - size.w / 2 - 56, point.y - size.h / 2 - 56, size.w + 112, size.h + 112),
      shape: 'platform',
      rx: 46,
    });
    connectors.push({
      id: `dock-${district.id}`,
      points: [
        { x: center.x + Math.cos(angle) * (radius - 180), y: center.y + Math.sin(angle) * (radius - 180) },
        { x: point.x, y: point.y },
      ],
      width: 30,
    });
  });

  const trafficPaths = rings.slice(1).map((ring) => arcPoints(ring.x, ring.y, ring.rx - 14, ring.ry - 14, 0, TAU, 64));
  const zones = [0, 1, 2].map((zoneIndex) => {
    const inner = [0, 790, 1140][zoneIndex];
    const outer = [790, 1140, 1500][zoneIndex];
    const half = outer + 80;
    return zone(
      `zone${zoneIndex + 1}`,
      zoneIndex,
      ['Hab Core', 'Mid Truss', 'Outer Orbit'][zoneIndex],
      [rect(center.x - half, center.y - half, half * 2, half * 2)],
      districts,
      0,
      { x: center.x, y: center.y, r0: inner, r1: outer },
    );
  });

  return {
    ocean: false,
    space: true,
    center,
    anchors,
    land,
    water: [],
    roads: [],
    trafficPaths,
    rings,
    spokes,
    connectors,
    bridges: [],
    ferries: [],
    barges: [],
    locks: [],
    zones,
    monument: center,
    landmarkSpot: {
      x: center.x + Math.cos(rotation + 3.6) * 520,
      y: center.y + Math.sin(rotation + 3.6) * 520,
    },
    landmarkZone: 0,
  };
}

const BUILDERS = {
  archipelago: buildArchipelago,
  spiral_metropolis: buildSpiral,
  canyon_ridge: buildCanyon,
  grand_delta: buildDelta,
  arcology_ring: buildArcology,
};

/** World canvas size for one archetype; larger worlds pan in every direction. */
export const ARCHETYPE_WORLD = Object.freeze({
  archipelago: { w: 3800, h: 2600 },
  spiral_metropolis: { w: 3400, h: 3400 },
  canyon_ridge: { w: 3600, h: 2700 },
  grand_delta: { w: 3800, h: 2700 },
  arcology_ring: { w: 3400, h: 3200 },
});

export function buildArchetype(archetypeId, input) {
  const builder = BUILDERS[archetypeId] ?? buildSpiral;
  const sizes = input.sizes ?? districtSizes(input.districts ?? []);
  return builder({ ...input, sizes });
}

export { districtSizes };
