/**
 * City map renderer: a large top-down city with seven districts, roads,
 * traffic, parks and clickable buildings. Drawn on a single canvas with a
 * pan/zoom camera so it works with mouse, touch and trackpad.
 */

import { DISTRICTS, DISTRICT_BY_ID, BUSINESS_BY_ID } from '../data/config.js';
import { CITY_BY_ID } from '../data/world.js';
import { supplyRoutesForCity } from '../core/trade.js';
import { hasLifetimeVip } from '../core/vip.js';
import { ENVIRONMENT_BY_ID, FOUNDER_MONUMENT } from '../core/perks.js';
import {
  EASTER_EGG_TAPS,
  forestCollected,
  forestPropFor,
  monolithTap,
  mysteryVanIntervalMs,
} from '../core/secrets.js';

export const WORLD = { w: 2900, h: 1800 };

function crisisOf(business) {
  if (business?.destruction?.status === 'destroyed') return 'destroyed';
  if (business?.leaseCrisis?.status === 'foreclosed') return 'foreclosed';
  if (business?.strike?.status === 'active') return 'strike';
  if (business?.leaseCrisis?.status === 'active') return 'delinquent';
  return 'normal';
}

function mapBadge(ctx, buildingRect, icon, text, color, background = 'rgba(6, 9, 14, 0.88)') {
  const width = text ? 58 : 22;
  const bodyY = buildingRect.y + buildingRect.h * 0.72;
  const y = bodyY + buildingRect.h * 0.28 - 37;
  ctx.fillStyle = background;
  roundRect(ctx, buildingRect.x + 6, y, width, 18, 9);
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = color;
  ctx.font = '700 10px system-ui, sans-serif';
  ctx.textAlign = 'center';
  ctx.fillText(`${icon}${text ? ` ${text}` : ''}`, buildingRect.x + 6 + width / 2, y + 12.5);
  ctx.textAlign = 'start';
}

/** Deterministic building rectangles for a district. */
const RECT_CACHE = new Map();

export function buildingRects(district) {
  const cached = RECT_CACHE.get(district.id);
  if (cached) return cached;
  const rects = computeBuildingRects(district);
  RECT_CACHE.set(district.id, rects);
  return rects;
}

function computeBuildingRects(district) {
  const n = district.businessCount;
  const pad = 26;
  const header = 54;
  const usableW = district.rect.w - pad * 2;
  const usableH = district.rect.h - header - pad * 2;
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  const cellW = usableW / cols;
  const cellH = usableH / rows;
  const gap = Math.min(18, Math.max(8, cellW * 0.14));
  return Array.from({ length: n }, (_, index) => {
    const col = index % cols;
    const row = Math.floor(index / cols);
    return {
      x: district.rect.x + pad + col * cellW + gap / 2,
      y: district.rect.y + header + pad + row * cellH + gap / 2,
      w: cellW - gap,
      h: cellH - gap,
    };
  });
}

const ROAD = 64;

const ROADS = [
  { x: 0, y: 560, w: WORLD.w, h: ROAD },
  { x: 0, y: 1160, w: WORLD.w, h: ROAD },
  { x: 780, y: 0, w: ROAD, h: WORLD.h },
  { x: 1560, y: 0, w: ROAD, h: WORLD.h },
  { x: 2340, y: 0, w: ROAD, h: WORLD.h },
];

const PARKS = [
  { x: 40, y: 40, w: 300, h: 200 },
  { x: 700, y: 1560, w: 1600, h: 180 },
  { x: 2320, y: 1300, w: 520, h: 340 },
  { x: 380, y: 420, w: 300, h: 120 },
];

/* Static scenery: built once from a fixed seed, so every reload shows the same
   trees and shrubs and the map never shimmers as it redraws. */
const TREE_TONES = [
  { trunk: '#3b2d21', dark: '#1d3728', mid: '#264734', light: '#315840' },
  { trunk: '#40301f', dark: '#22382a', mid: '#2c4a35', light: '#385b41' },
  { trunk: '#352a22', dark: '#1b3227', mid: '#244432', light: '#2e533c' },
];

function seededRandom(seed) {
  let value = seed >>> 0;
  return () => {
    value = (value + 0x6d2b79f5) >>> 0;
    let t = value;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const SCENERY = (() => {
  const rand = seededRandom(0x5eed1e);
  // Districts are drawn over the trees, so they only need a small margin.
  // Roads are drawn under them, so every canopy has to stay off the asphalt —
  // a canopy reaches about 2r above its trunk, and r is at most 17.
  const clear = (x, y) => {
    // Keep a wide lawn around the Founder's Monolith so no canopy covers the
    // sky-spire or the pedestal that makes it a landmark.
    if (Math.hypot(x - FOUNDER_MONUMENT.x, y - FOUNDER_MONUMENT.y) < 160) return false;
    for (const district of DISTRICTS) {
      const r = district.rect;
      if (x > r.x - 20 && x < r.x + r.w + 20 && y > r.y - 20 && y < r.y + r.h + 20) return false;
    }
    for (const road of ROADS) {
      if (x > road.x - 40 && x < road.x + road.w + 40 && y > road.y - 40 && y < road.y + road.h + 40) return false;
    }
    return true;
  };
  const items = [];
  for (let guard = 0; items.length < 300 && guard < 10000; guard += 1) {
    const x = 24 + rand() * (WORLD.w - 48);
    const y = 24 + rand() * (WORLD.h - 48);
    if (!clear(x, y)) continue;
    const tree = rand() < 0.64;
    items.push({
      x,
      y,
      kind: tree ? 'tree' : 'shrub',
      r: tree ? 10 + rand() * 7 : 5 + rand() * 4,
      tone: Math.floor(rand() * TREE_TONES.length),
      lean: rand() - 0.5,
    });
  }
  return items;
})();

/* Soft earth and grass patches that replace the old background grid lines. */
const GROUND_PATCHES = (() => {
  const rand = seededRandom(0x1a2b3c);
  return Array.from({ length: 22 }, () => ({
    x: rand() * WORLD.w,
    y: rand() * WORLD.h,
    rx: 260 + rand() * 460,
    ry: 170 + rand() * 300,
    light: rand() < 0.62,
    alpha: 0.05 + rand() * 0.06,
  }));
})();

const CAR_COLORS = ['#e0574f', '#f5c451', '#6fd8f5', '#9fb0c9', '#62c98a', '#c58bf0'];

function roundRect(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.lineTo(x + w - radius, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + radius);
  ctx.lineTo(x + w, y + h - radius);
  ctx.quadraticCurveTo(x + w, y + h, x + w - radius, y + h);
  ctx.lineTo(x + radius, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - radius);
  ctx.lineTo(x, y + radius);
  ctx.quadraticCurveTo(x, y, x + radius, y);
  ctx.closePath();
}

function truncate(text, max) {
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
}

function businessPoint(businessId) {
  const def = BUSINESS_BY_ID[businessId];
  const district = def ? DISTRICT_BY_ID[def.districtId] : null;
  if (!district) return null;
  const rect = buildingRects(district)[def.index];
  return rect ? { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 } : null;
}

function cargoTheme(cargo) {
  if (/microchip/i.test(cargo)) return { icon: '🛩️', color: '#6fd8f5' };
  if (/alloy/i.test(cargo)) return { icon: '🚚', color: '#cfd6e2' };
  if (/raw|material/i.test(cargo)) return { icon: '🚚', color: '#d9a06b' };
  if (/capital/i.test(cargo)) return { icon: '📦', color: '#f5c451' };
  if (/luxury/i.test(cargo)) return { icon: '📦', color: '#d16bf0' };
  if (/prepared/i.test(cargo)) return { icon: '🚚', color: '#62c98a' };
  return { icon: '📦', color: '#9ed36a' };
}

function routeHash(text) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

export class CityMap {
  constructor(canvas, { onPick } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onPick = onPick ?? (() => {});
    this.state = null;
    this.selection = null;
    this.camera = { x: 600, y: 900, scale: 0.85 };
    this.dragging = null;
    this.pointers = new Map();
    this.lastPinch = 0;
    this.hover = null;
    this.cars = this.makeCars();
    this.people = this.makePeople();
    this.weather = this.makeWeather();
    this.time = 0;
    this.van = null;
    this.vanCount = 0;
    // The first van arrives quickly, then every configured interval.
    this.vanWaitMs = Math.min(15_000, mysteryVanIntervalMs());
    this.particles = [];
    this.delayedBursts = [];
    this.secretSpot = null;
    this.secretTaps = 0;
    this.monolithTaps = [];
    this.resize();
    this.bind();
  }

  makeCars() {
    return Array.from({ length: 26 }, (_, index) => ({
      axis: index % 3 === 0 ? 'v' : 'h',
      lane: [0, 1, 2, 3, 4][index % 5],
      offset: (index * 197) % 1200,
      speed: 26 + ((index * 37) % 40),
      direction: index % 2 === 0 ? 1 : -1,
      color: CAR_COLORS[index % CAR_COLORS.length],
    }));
  }

  makePeople() {
    return Array.from({ length: 70 }, (_, index) => ({
      x: 120 + ((index * 311) % 2600),
      y: 140 + ((index * 173) % 1500),
      vx: ((index % 5) - 2) * 5,
      vy: ((index % 7) - 3) * 4,
      color: ['#cbd5e1', '#f5c451', '#62c98a', '#e0574f'][index % 4],
    }));
  }

  /** Deterministic screen-space particles for the locked rain/snow presets. */
  makeWeather() {
    let seed = 1337;
    const next = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    return Array.from({ length: 110 }, () => ({
      x: next(),
      y: next(),
      speed: 0.55 + next() * 0.9,
      drift: (next() - 0.5) * 0.3,
      size: 0.6 + next() * 1.4,
    }));
  }

  /** The locked Lifetime-VIP sky, or the natural cycle for everyone else. */
  environment() {
    return ENVIRONMENT_BY_ID.get(this.state?.perks?.environment) ?? ENVIRONMENT_BY_ID.get('auto');
  }

  /** Founder's gold trim is a Lifetime-VIP-only city visual theme. */
  goldTrim() {
    return this.state?.perks?.theme === 'founder' && hasLifetimeVip(this.state);
  }

  /** Warm/cool screen tint for a locked environment (Auto paints nothing). */
  drawEnvironmentOverlay(ctx) {
    const environment = this.environment();
    if (!environment?.tint) return;
    const [r, g, b, a] = environment.tint;
    ctx.save();
    ctx.fillStyle = `rgba(${r}, ${g}, ${b}, ${a})`;
    ctx.fillRect(0, 0, this.width, this.height);
    if (environment.id === 'golden') {
      const sun = ctx.createLinearGradient(0, this.height * 0.12, 0, this.height);
      sun.addColorStop(0, 'rgba(255, 205, 120, 0.2)');
      sun.addColorStop(1, 'rgba(255, 150, 60, 0.03)');
      ctx.fillStyle = sun;
      ctx.fillRect(0, 0, this.width, this.height);
    }
    if (environment.id === 'cyber' || environment.id === 'rain') {
      const neon = ctx.createLinearGradient(0, 0, this.width, this.height);
      neon.addColorStop(0, 'rgba(80, 40, 160, 0.14)');
      neon.addColorStop(1, 'rgba(20, 120, 160, 0.1)');
      ctx.fillStyle = neon;
      ctx.fillRect(0, 0, this.width, this.height);
    }
    ctx.restore();
  }

  /** Ambient particles: rain streaks or drifting snowflakes. */
  drawWeather(ctx, dtMs) {
    const kind = this.environment()?.particles;
    if (!kind) return;
    const dt = Math.max(0, Math.min(80, dtMs)) / 1000;
    ctx.save();
    if (kind === 'rain') {
      ctx.strokeStyle = 'rgba(150, 200, 255, 0.5)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (const drop of this.weather) {
        drop.y += drop.speed * dt * 0.95;
        drop.x += drop.drift * dt * 0.1;
        if (drop.y > 1.05) {
          drop.y = -0.05;
          drop.x = (drop.x + 0.37) % 1;
        }
        const x = drop.x * this.width;
        const y = drop.y * this.height;
        ctx.moveTo(x, y);
        ctx.lineTo(x - 4, y + 16 + drop.speed * 6);
      }
      ctx.stroke();
    } else if (kind === 'snow') {
      ctx.fillStyle = 'rgba(240, 248, 255, 0.72)';
      for (const flake of this.weather) {
        flake.y += flake.speed * dt * 0.12;
        if (flake.y > 1.02) {
          flake.y = -0.02;
          flake.x = (flake.x + 0.53) % 1;
        }
        const x = flake.x * this.width + Math.sin(this.time * 0.5 + flake.size * 6) * 8;
        ctx.beginPath();
        ctx.arc(x, flake.y * this.height, flake.size, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.restore();
  }

  /**
   * The Founder's Monolith: an animated golden sky-spire on the open northern
   * lawn, clear of roads and buildings. Lifetime VIPs see the tower; everyone
   * else sees its locked pedestal.
   */
  drawMonument(ctx) {
    const lifetime = hasLifetimeVip(this.state);
    const { x, y } = FOUNDER_MONUMENT;
    const t = this.time;
    ctx.save();
    ctx.fillStyle = 'rgba(8, 10, 16, 0.6)';
    ctx.beginPath();
    ctx.ellipse(x, y + 30, 62, 20, 0, 0, Math.PI * 2);
    ctx.fill();

    if (!lifetime) {
      ctx.fillStyle = 'rgba(120, 130, 148, 0.35)';
      ctx.fillRect(x - 22, y + 2, 44, 26);
      ctx.strokeStyle = 'rgba(255,255,255,0.18)';
      ctx.lineWidth = 2;
      ctx.strokeRect(x - 22, y + 2, 44, 26);
      ctx.fillStyle = 'rgba(230, 236, 246, 0.7)';
      ctx.font = '700 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('🔒 FOUNDER', x, y - 12);
      ctx.textAlign = 'start';
      ctx.restore();
      return;
    }

    const glow = ctx.createRadialGradient(x, y - 40, 4, x, y - 40, 78);
    glow.addColorStop(0, 'rgba(255, 214, 110, 0.42)');
    glow.addColorStop(1, 'rgba(255, 214, 110, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(x - 84, y - 124, 168, 168);

    ctx.fillStyle = '#f5c451';
    ctx.beginPath();
    ctx.moveTo(x - 12, y + 28);
    ctx.lineTo(x, y - 54);
    ctx.lineTo(x + 12, y + 28);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = 'rgba(255, 244, 208, 0.55)';
    ctx.beginPath();
    ctx.moveTo(x - 4, y + 28);
    ctx.lineTo(x, y - 50);
    ctx.lineTo(x + 3, y + 28);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = 'rgba(255, 226, 150, 0.9)';
    ctx.lineWidth = 2;
    ctx.save();
    ctx.translate(x, y - 10);
    ctx.rotate((t * 0.6) % (Math.PI * 2));
    ctx.beginPath();
    ctx.ellipse(0, 0, 34, 12, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.rotate(Math.PI / 2);
    ctx.beginPath();
    ctx.ellipse(0, 0, 26, 9, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();

    ctx.fillStyle = 'rgba(255, 240, 190, 0.95)';
    ctx.beginPath();
    ctx.arc(x, y - 56, 4 + Math.sin(t * 2) * 1.2, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#f5c451';
    ctx.font = '700 10px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText("FOUNDER'S MONOLITH", x, y + 48);
    ctx.textAlign = 'start';
    ctx.restore();
  }

  /**
   * The one subtle secret in each area's outer woods. The area index is the
   * city number (1–25), so the prop rotates deterministically per city and is
   * drawn beside a fixed tree outside every district and road.
   */
  forestSpot() {
    const areaIndex = Math.max(1, Math.min(25, Math.floor(Number(this.city?.number) || 1)));
    if (this.secretSpot?.areaIndex === areaIndex) return this.secretSpot;
    const prop = forestPropFor(areaIndex);
    const trees = SCENERY.filter((item) => item.kind === 'tree');
    const tree = trees[(areaIndex * 53) % Math.max(1, trees.length)] ?? trees[0];
    this.secretSpot = {
      areaIndex,
      kind: prop.kind,
      x: tree ? tree.x + 18 : 120,
      y: tree ? tree.y + 10 : 120,
    };
    return this.secretSpot;
  }

  /** The hidden forest prop: a campsite, a UFO or a mossy old statue. */
  drawSecret(ctx) {
    if (!this.state) return;
    const spot = this.forestSpot();
    if (forestCollected(this.state, spot.areaIndex)) return;
    const t = this.time;
    ctx.save();
    ctx.translate(spot.x, spot.y);
    ctx.fillStyle = 'rgba(3, 6, 9, 0.34)';
    ctx.beginPath();
    ctx.ellipse(0, 6, 16, 5, 0, 0, Math.PI * 2);
    ctx.fill();
    if (spot.kind === 'campsite') {
      ctx.fillStyle = '#7a5230';
      ctx.fillRect(-13, 2, 26, 3);
      ctx.fillStyle = '#b5713c';
      ctx.beginPath();
      ctx.moveTo(-10, 2);
      ctx.lineTo(0, -15);
      ctx.lineTo(10, 2);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#f2a45c';
      ctx.beginPath();
      ctx.arc(13, 4, 2 + Math.sin(t * 3) * 0.8, 0, Math.PI * 2);
      ctx.fill();
    } else if (spot.kind === 'ufo') {
      ctx.fillStyle = 'rgba(130, 220, 255, 0.18)';
      ctx.beginPath();
      ctx.moveTo(-13, -1);
      ctx.lineTo(13, -1);
      ctx.lineTo(7, 8);
      ctx.lineTo(-7, 8);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = '#9fb8c9';
      ctx.beginPath();
      ctx.ellipse(0, -5, 14, 5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#6fd8f5';
      ctx.beginPath();
      ctx.arc(0, -8, 4 + Math.sin(t * 2.4) * 0.7, 0, Math.PI * 2);
      ctx.fill();
    } else {
      ctx.fillStyle = '#4f5a4a';
      ctx.fillRect(-5, -16, 10, 20);
      ctx.fillStyle = '#6b7a5e';
      ctx.fillRect(-7, -19, 14, 5);
      ctx.fillStyle = 'rgba(98, 201, 138, 0.7)';
      ctx.fillRect(-5, -10, 3, 12);
    }
    // A faint glint marks it as more than scenery.
    ctx.fillStyle = `rgba(255, 244, 200, ${0.3 + Math.abs(Math.sin(t * 1.5)) * 0.4})`;
    ctx.beginPath();
    ctx.arc(10, -22, 1.8, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  /** The golden armored van driving the central vertical highway. */
  drawVan(ctx) {
    const van = this.van;
    if (!van || van.y < -100 || van.y > WORLD.h + 100) return;
    const t = this.time;
    ctx.save();
    ctx.translate(van.x, van.y);
    const glow = ctx.createRadialGradient(0, 0, 4, 0, 0, 66);
    glow.addColorStop(0, 'rgba(255, 214, 110, 0.38)');
    glow.addColorStop(1, 'rgba(255, 214, 110, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(0, 0, 66, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(3, 6, 9, 0.4)';
    ctx.beginPath();
    ctx.ellipse(0, 16, 24, 34, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#151922';
    for (const axle of [-24, 16]) {
      for (const side of [-1, 1]) ctx.fillRect(side * 16 - 4, axle, 8, 18);
    }
    const body = ctx.createLinearGradient(-18, 0, 18, 0);
    body.addColorStop(0, '#c9962f');
    body.addColorStop(0.5, '#f7d36b');
    body.addColorStop(1, '#c9962f');
    ctx.fillStyle = body;
    roundRect(ctx, -18, -34, 36, 68, 7);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 244, 208, 0.85)';
    ctx.lineWidth = 2;
    roundRect(ctx, -18, -34, 36, 68, 7);
    ctx.stroke();
    ctx.fillStyle = 'rgba(22, 32, 46, 0.82)';
    roundRect(ctx, -13, 16, 26, 12, 4);
    ctx.fill();
    ctx.fillStyle = '#2a2109';
    ctx.font = '700 14px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('?', 0, -8);
    ctx.fillStyle = `rgba(255, 255, 235, ${0.55 + Math.sin(t * 7) * 0.35})`;
    ctx.beginPath();
    ctx.arc(0, -38, 3, 0, Math.PI * 2);
    ctx.fill();
    ctx.textAlign = 'start';
    ctx.restore();
  }

  /** A small burst of sparks (van tap, secret taps, monolith taps). */
  burst(x, y, { color = '#f5c451', count = 26, speed = 170, gravity = 240, size = 2.4 } = {}) {
    if (this.particles.length > 260) return;
    for (let index = 0; index < count; index += 1) {
      const angle = Math.random() * Math.PI * 2;
      const velocity = speed * (0.35 + Math.random() * 0.65);
      this.particles.push({
        x,
        y,
        vx: Math.cos(angle) * velocity,
        vy: Math.sin(angle) * velocity - speed * 0.25,
        gravity,
        life: 0.55 + Math.random() * 0.6,
        ttl: 1.15,
        color,
        size: size * (0.6 + Math.random() * 0.8),
      });
    }
  }

  /** Golden fireworks above the Founder's Monolith after ten taps. */
  launchFireworks() {
    const { x, y } = FOUNDER_MONUMENT;
    const at = performance.now();
    this.delayedBursts.push(
      { at, x, y: y - 110, color: '#ffd66e', count: 70, speed: 320, gravity: 140 },
      { at: at + 320, x: x - 90, y: y - 140, color: '#fff1b8', count: 55, speed: 250, gravity: 130 },
      { at: at + 660, x: x + 90, y: y - 130, color: '#f5a623', count: 55, speed: 250, gravity: 130 },
    );
  }

  /** Move the van, spawn it on schedule and age the spark particles. */
  updateSecrets(dtMs) {
    const dt = Math.max(0, Math.min(120, dtMs)) / 1000;
    if (!this.van) {
      this.vanWaitMs -= dtMs;
      if (this.vanWaitMs <= 0) this.spawnVan();
    } else {
      this.van.y += this.van.speed * dt;
      if (this.van.y > WORLD.h + 70) {
        this.van = null;
        this.vanWaitMs = mysteryVanIntervalMs();
      }
    }
    const now = performance.now();
    for (let index = this.delayedBursts.length - 1; index >= 0; index -= 1) {
      if (this.delayedBursts[index].at > now) continue;
      const burst = this.delayedBursts[index];
      this.delayedBursts.splice(index, 1);
      this.burst(burst.x, burst.y, burst);
    }
    for (let index = this.particles.length - 1; index >= 0; index -= 1) {
      const particle = this.particles[index];
      particle.life -= dt;
      if (particle.life <= 0) {
        this.particles.splice(index, 1);
        continue;
      }
      particle.vy += particle.gravity * dt;
      particle.x += particle.vx * dt;
      particle.y += particle.vy * dt;
    }
  }

  /** Start one van at the top or bottom of the highway (alternating). */
  spawnVan() {
    const direction = this.vanCount % 2 === 0 ? 1 : -1;
    this.vanCount += 1;
    this.van = {
      x: 1592,
      y: direction > 0 ? -70 : WORLD.h + 70,
      direction,
      speed: (WORLD.h + 140) / 20,
    };
  }

  /** Claim a van tap: sparks, then wait the configured interval again. */
  claimVan() {
    if (!this.van) return false;
    const { x, y } = this.van;
    this.van = null;
    this.vanWaitMs = mysteryVanIntervalMs();
    this.burst(x, y, { color: '#f5c451', count: 46, speed: 220 });
    this.burst(x, y, { color: '#fff4c2', count: 18, speed: 140, size: 1.8 });
    return true;
  }

  /** Count a tap on the forest secret; the third one completes it. */
  tapSecret() {
    const spot = this.forestSpot();
    if (!this.state || forestCollected(this.state, spot.areaIndex)) return { awarded: false, remaining: 0 };
    this.secretTaps += 1;
    this.burst(spot.x, spot.y, { color: '#d8e8b8', count: 6, speed: 80, gravity: 120, size: 1.6 });
    if (this.secretTaps < EASTER_EGG_TAPS) {
      return { awarded: false, remaining: EASTER_EGG_TAPS - this.secretTaps };
    }
    this.secretTaps = 0;
    this.burst(spot.x, spot.y, { color: '#f5c451', count: 48, speed: 200 });
    this.burst(spot.x, spot.y, { color: '#62c98a', count: 22, speed: 130, size: 1.8 });
    return { awarded: true, remaining: 0 };
  }

  /** Spark particles in world space, above buildings and the monument. */
  drawParticles(ctx) {
    if (!this.particles.length) return;
    ctx.save();
    for (const particle of this.particles) {
      const alpha = Math.max(0, Math.min(1, particle.life / particle.ttl));
      ctx.globalAlpha = alpha;
      ctx.fillStyle = particle.color;
      ctx.beginPath();
      ctx.arc(particle.x, particle.y, particle.size, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
  }

  setState(state) {
    const nextCity = CITY_BY_ID[state?.world?.activeCityId] ?? null;
    const changed = (nextCity?.id ?? null) !== (this.city?.id ?? null);
    this.state = state;
    this.city = nextCity;
    if (!changed) return;
    // Every city has its own map, secret prop and van schedule.
    this.secretSpot = null;
    this.secretTaps = 0;
    this.monolithTaps = [];
    this.van = null;
    this.vanWaitMs = Math.min(15_000, mysteryVanIntervalMs());
    this.particles = [];
    this.delayedBursts = [];
  }

  setSelection(selection) {
    this.selection = selection;
  }

  /** Expanding gold ring on a building (used when it is bought outright). */
  pulseBuilding(businessId) {
    this.buildingPulse = { id: businessId, at: performance.now() };
  }

  bind() {
    const canvas = this.canvas;

    canvas.addEventListener('pointerdown', (event) => {
      canvas.setPointerCapture(event.pointerId);
      this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });
      if (this.pointers.size === 1) this.dragging = { x: event.clientX, y: event.clientY, moved: 0, cameraX: this.camera.x, cameraY: this.camera.y };
      if (this.pointers.size === 2) this.lastPinch = this.pinchDistance();
    });

    canvas.addEventListener('pointermove', (event) => {
      if (this.pointers.has(event.pointerId)) this.pointers.set(event.pointerId, { x: event.clientX, y: event.clientY });

      if (this.pointers.size === 2) {
        const distance = this.pinchDistance();
        if (this.lastPinch > 0) this.zoomAt(this.lastPinch / distance, this.canvas.clientWidth / 2, this.canvas.clientHeight / 2);
        this.lastPinch = distance;
        return;
      }

      if (this.dragging && this.pointers.has(event.pointerId)) {
        const dx = event.clientX - this.dragging.x;
        const dy = event.clientY - this.dragging.y;
        this.dragging.moved = Math.max(this.dragging.moved, Math.abs(dx) + Math.abs(dy));
        this.camera.x = this.dragging.cameraX - dx / this.camera.scale;
        this.camera.y = this.dragging.cameraY - dy / this.camera.scale;
        this.clampCamera();
      }
      this.updateHover(event);
    });

    const release = (event) => {
      this.pointers.delete(event.pointerId);
      if (this.pointers.size < 2) this.lastPinch = 0;
      if (this.dragging && this.dragging.moved < 8) {
        const point = this.worldFrom(event);
        const pick = this.hitTest(point.x, point.y);
        if (pick?.type === 'forest-secret') {
          const tapped = this.tapSecret();
          if (tapped.awarded) this.onPick({ type: 'forest-secret', areaIndex: this.forestSpot().areaIndex });
        } else if (pick?.type === 'monolith') {
          const result = monolithTap(this.monolithTaps, performance.now());
          this.monolithTaps = result.fired ? [] : result.taps;
          if (result.fired) {
            this.launchFireworks();
          } else {
            this.burst(FOUNDER_MONUMENT.x, FOUNDER_MONUMENT.y - 40, {
              color: '#ffe9a8', count: 6, speed: 90, gravity: 160, size: 1.6,
            });
          }
        } else if (pick) {
          this.onPick(pick);
        }
      }
      if (this.pointers.size === 0) this.dragging = null;
    };
    canvas.addEventListener('pointerup', release);
    canvas.addEventListener('pointercancel', release);

    canvas.addEventListener(
      'wheel',
      (event) => {
        event.preventDefault();
        this.zoomAt(event.deltaY > 0 ? 0.9 : 1.1, event.offsetX, event.offsetY);
      },
      { passive: false },
    );

    window.addEventListener('resize', () => this.resize());
  }

  pinchDistance() {
    const points = [...this.pointers.values()];
    if (points.length < 2) return 0;
    return Math.hypot(points[0].x - points[1].x, points[0].y - points[1].y);
  }

  resize() {
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const width = this.canvas.clientWidth || window.innerWidth;
    const height = this.canvas.clientHeight || window.innerHeight;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.width = width;
    this.height = height;
  }

  clampCamera() {
    const viewW = this.width / this.camera.scale;
    const viewH = this.height / this.camera.scale;
    this.camera.x = Math.max(Math.min(this.camera.x, WORLD.w - viewW / 2), viewW / 2);
    this.camera.y = Math.max(Math.min(this.camera.y, WORLD.h - viewH / 2), viewH / 2);
  }

  zoomAt(factor, screenX, screenY) {
    const before = this.screenToWorld(screenX, screenY);
    this.camera.scale = Math.max(0.35, Math.min(1.9, this.camera.scale * factor));
    const after = this.screenToWorld(screenX, screenY);
    this.camera.x += before.x - after.x;
    this.camera.y += before.y - after.y;
    this.clampCamera();
  }

  zoom(direction) {
    if (direction === 'reset') {
      this.overview();
      return;
    }
    this.zoomAt(direction === 'in' ? 1.2 : 0.82, this.width / 2, this.height / 2);
  }

  /** Whole-metropolis view: every district visible at once. */
  overview() {
    const scale = Math.min(this.width / (WORLD.w * 1.04), this.height / (WORLD.h * 1.04));
    this.camera.scale = Math.max(0.3, Math.min(1.4, scale));
    this.camera.x = WORLD.w / 2;
    this.camera.y = WORLD.h / 2;
    this.clampCamera();
  }

  focusDistrict(districtId) {
    const district = DISTRICT_BY_ID[districtId];
    if (!district) return;
    const scale = Math.min(this.width / (district.rect.w * 1.35), this.height / (district.rect.h * 1.35), 1.4);
    this.camera.scale = Math.max(0.4, scale);
    this.camera.x = district.rect.x + district.rect.w / 2;
    this.camera.y = district.rect.y + district.rect.h / 2;
    this.clampCamera();
  }

  /** Visible world rectangle, used to skip off-screen districts. */
  viewBounds() {
    const width = this.width / this.camera.scale;
    const height = this.height / this.camera.scale;
    return { x: this.camera.x - width / 2, y: this.camera.y - height / 2, w: width, h: height };
  }

  screenToWorld(x, y) {
    return {
      x: (x - this.width / 2) / this.camera.scale + this.camera.x,
      y: (y - this.height / 2) / this.camera.scale + this.camera.y,
    };
  }

  worldFrom(event) {
    const rect = this.canvas.getBoundingClientRect();
    return this.screenToWorld(event.clientX - rect.left, event.clientY - rect.top);
  }

  updateHover(event) {
    const point = this.worldFrom(event);
    const pick = this.hitTest(point.x, point.y);
    this.hover = pick;
    this.canvas.style.cursor = pick ? 'pointer' : this.dragging ? 'grabbing' : 'grab';
  }

  hitTest(x, y) {
    if (!this.state) return null;
    if (this.van) {
      if (Math.abs(x - this.van.x) <= 27 && Math.abs(y - this.van.y) <= 42) return { type: 'mystery-van' };
    }
    const monument = FOUNDER_MONUMENT;
    if (x >= monument.x - 54 && x <= monument.x + 54 && y >= monument.y - 104 && y <= monument.y + 50) {
      return { type: 'monolith' };
    }
    const spot = this.forestSpot();
    if (!forestCollected(this.state, spot.areaIndex) && Math.hypot(x - spot.x, y - spot.y) <= 24) {
      return { type: 'forest-secret', areaIndex: spot.areaIndex };
    }
    for (const district of DISTRICTS) {
      if (!this.state.districts[district.id]?.unlocked) continue;
      const rects = buildingRects(district);
      for (let index = rects.length - 1; index >= 0; index -= 1) {
        const rect = rects[index];
        if (x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h) {
          return { type: 'business', id: `${district.id}-b${index + 1}`, districtId: district.id };
        }
      }
    }
    for (const district of DISTRICTS) {
      const rect = district.rect;
      if (x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h) {
        return { type: 'district', id: district.id };
      }
    }
    return null;
  }

  render(_now, dtMs) {
    const ctx = this.ctx;
    const state = this.state;
    this.time += dtMs / 1000;
    if (!ctx || !state) return;
    this.updateSecrets(dtMs);

    ctx.setTransform(Math.min(2.5, window.devicePixelRatio || 1), 0, 0, Math.min(2.5, window.devicePixelRatio || 1), 0, 0);
    ctx.fillStyle = '#080b11';
    ctx.fillRect(0, 0, this.width, this.height);

    ctx.save();
    ctx.translate(this.width / 2, this.height / 2);
    ctx.scale(this.camera.scale, this.camera.scale);
    ctx.translate(-this.camera.x, -this.camera.y);

    this.drawGround(ctx);
    // Parks first: a park can span a road, and the asphalt has to stay on top
    // so the dark green blocks never cover the lanes.
    this.drawParks(ctx);
    this.drawRoads(ctx);
    this.drawScenery(ctx);

    const view = this.viewBounds();
    const visible = (district) => {
      const rect = district.rect;
      return rect.x + rect.w > view.x && rect.x < view.x + view.w && rect.y + rect.h > view.y && rect.y < view.y + view.h;
    };

    for (const district of DISTRICTS) {
      if (this.state.districts[district.id]?.unlocked && visible(district)) this.drawDistrict(ctx, district, true);
    }
    this.drawSupplyRoutes(ctx);
    this.drawTraffic(ctx, dtMs);
    for (const district of DISTRICTS) {
      if (!this.state.districts[district.id]?.unlocked && visible(district)) this.drawDistrict(ctx, district, false);
    }
    this.drawPeople(ctx, dtMs);
    this.drawMonument(ctx);
    this.drawSecret(ctx);
    this.drawVan(ctx);
    this.drawParticles(ctx);

    ctx.restore();
    // Locked environment tint and particles live in screen space so they cover
    // the city without changing the camera or a single gameplay timer.
    this.drawEnvironmentOverlay(ctx);
    this.drawWeather(ctx, dtMs);
  }

  drawGround(ctx) {
    ctx.fillStyle = this.city?.theme?.deep ?? '#11161f';
    ctx.fillRect(0, 0, WORLD.w, WORLD.h);
    if (this.city?.color) {
      ctx.save();
      ctx.globalAlpha = 0.055;
      ctx.fillStyle = this.city.color;
      ctx.fillRect(0, 0, WORLD.w, WORLD.h);
      ctx.restore();
    }
    // Green the open ground first, then add lighter and darker grass patches.
    ctx.save();
    ctx.globalAlpha = 0.08;
    ctx.fillStyle = '#2f6b45';
    ctx.fillRect(0, 0, WORLD.w, WORLD.h);
    ctx.restore();
    for (const patch of GROUND_PATCHES) {
      ctx.save();
      ctx.globalAlpha = patch.alpha;
      ctx.fillStyle = patch.light ? '#3a6f4a' : '#0d1a13';
      ctx.beginPath();
      ctx.ellipse(patch.x, patch.y, patch.rx, patch.ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  /** Static trees and shrubs in the open blocks between districts and roads. */
  drawScenery(ctx) {
    for (const item of SCENERY) {
      const palette = TREE_TONES[item.tone];
      if (item.kind === 'shrub') {
        ctx.fillStyle = palette.dark;
        ctx.beginPath();
        ctx.ellipse(item.x, item.y + item.r * 0.35, item.r * 1.5, item.r * 0.8, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = palette.mid;
        ctx.beginPath();
        ctx.arc(item.x - item.r * 0.45, item.y - item.r * 0.1, item.r * 0.9, 0, Math.PI * 2);
        ctx.arc(item.x + item.r * 0.4, item.y, item.r * 0.7, 0, Math.PI * 2);
        ctx.fill();
        continue;
      }
      const lean = item.lean * item.r * 0.4;
      ctx.fillStyle = 'rgba(3, 6, 9, 0.38)';
      ctx.beginPath();
      ctx.ellipse(item.x + item.r * 0.3, item.y + item.r * 0.55, item.r, item.r * 0.5, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = palette.trunk;
      ctx.fillRect(item.x - 1.6, item.y - item.r * 0.1, 3.2, item.r * 1.05);
      ctx.fillStyle = palette.dark;
      ctx.beginPath();
      ctx.arc(item.x + lean, item.y - item.r * 0.7, item.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = palette.mid;
      ctx.beginPath();
      ctx.arc(item.x - item.r * 0.4 + lean, item.y - item.r * 1.15, item.r * 0.72, 0, Math.PI * 2);
      ctx.arc(item.x + item.r * 0.45 + lean, item.y - item.r * 1.0, item.r * 0.62, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = palette.light;
      ctx.beginPath();
      ctx.arc(item.x + item.r * 0.1 + lean, item.y - item.r * 1.5, item.r * 0.4, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  drawRoads(ctx) {
    for (const road of ROADS) {
      ctx.fillStyle = '#1c222c';
      ctx.fillRect(road.x, road.y, road.w, road.h);
      ctx.fillStyle = 'rgba(244, 185, 66, 0.35)';
      if (road.w > road.h) {
        for (let x = road.x; x < road.x + road.w; x += 46) ctx.fillRect(x, road.y + road.h / 2 - 2, 24, 4);
      } else {
        for (let y = road.y; y < road.y + road.h; y += 46) ctx.fillRect(road.x + road.w / 2 - 2, y, 4, 24);
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 2;
      ctx.strokeRect(road.x + 1, road.y + 1, road.w - 2, road.h - 2);
    }
  }

  drawParks(ctx) {
    for (const park of PARKS) {
      ctx.fillStyle = '#1d3527';
      roundRect(ctx, park.x, park.y, park.w, park.h, 16);
      ctx.fill();
      ctx.fillStyle = '#25452f';
      for (let i = 0; i < 10; i += 1) {
        const x = park.x + 24 + ((i * 97) % (park.w - 48));
        const y = park.y + 24 + ((i * 53) % (park.h - 48));
        ctx.beginPath();
        ctx.arc(x, y, 10 + (i % 3) * 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }

  drawDistrict(ctx, district, unlocked) {
    const { rect, theme } = district;
    ctx.save();

    ctx.shadowColor = 'rgba(0,0,0,0.45)';
    ctx.shadowBlur = 24;
    ctx.fillStyle = theme.ground;
    roundRect(ctx, rect.x, rect.y, rect.w, rect.h, 22);
    ctx.fill();
    ctx.shadowBlur = 0;

    ctx.fillStyle = theme.plaza;
    roundRect(ctx, rect.x + 12, rect.y + 12, rect.w - 24, rect.h - 24, 18);
    ctx.fill();

    ctx.strokeStyle = unlocked ? `${theme.accent}88` : 'rgba(255,255,255,0.12)';
    ctx.lineWidth = 3;
    ctx.setLineDash([12, 8]);
    roundRect(ctx, rect.x + 4, rect.y + 4, rect.w - 8, rect.h - 8, 20);
    ctx.stroke();
    ctx.setLineDash([]);

    // Sidewalk edge
    ctx.fillStyle = 'rgba(255,255,255,0.05)';
    roundRect(ctx, rect.x + 12, rect.y + 12, rect.w - 24, 10, 6);
    ctx.fill();

    // Header band
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    roundRect(ctx, rect.x + 12, rect.y + 12, rect.w - 24, 34, 12);
    ctx.fill();
    ctx.fillStyle = unlocked ? theme.accent : '#7c8798';
    ctx.font = '700 17px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(unlocked ? `${district.name.toUpperCase()}` : `DISTRICT ${district.order + 1}`, rect.x + 26, rect.y + 30);

    const count = district.businessCount;
    const unlockedCount = this.state
      ? Object.values(this.state.businesses).filter((business) => business.districtId === district.id && business.unlocked).length
      : 0;
    ctx.font = '600 12px system-ui, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    const label = unlocked ? `${unlockedCount}/${count} open` : `${count} businesses`;
    const width = ctx.measureText(label).width;
    ctx.fillText(label, rect.x + rect.w - width - 26, rect.y + 30);

    if (!unlocked) {
      this.drawLockedDistrict(ctx, district);
      ctx.restore();
      return;
    }

    const rects = buildingRects(district);
    const state = this.state;

    rects.forEach((buildingRect, index) => {
      const id = `${district.id}-b${index + 1}`;
      const business = state.businesses[id];
      const selected = this.selection?.type === 'business' && this.selection.id === id;
      const hovered = this.hover?.type === 'business' && this.hover.id === id;

      // Plot
      ctx.fillStyle = 'rgba(0,0,0,0.18)';
      roundRect(ctx, buildingRect.x - 3, buildingRect.y - 3, buildingRect.w + 6, buildingRect.h + 6, 12);
      ctx.fill();

      if (!business?.unlocked) {
        const closedDef = BUSINESS_BY_ID[id];
        const closedBodyH = buildingRect.h * 0.62;
        const closedBodyY = buildingRect.y + buildingRect.h - closedBodyH;
        const founded = Boolean(this.state.districtFounded?.[district.id]);

        ctx.fillStyle = 'rgba(255,255,255,0.05)';
        roundRect(ctx, buildingRect.x, buildingRect.y, buildingRect.w, buildingRect.h, 10);
        ctx.fill();

        // Dimmed building silhouette: the plot is visible before it is bought.
        ctx.fillStyle = 'rgba(120, 134, 152, 0.22)';
        roundRect(ctx, buildingRect.x + 4, closedBodyY, buildingRect.w - 8, closedBodyH, 8);
        ctx.fill();
        ctx.fillStyle = 'rgba(255, 244, 200, 0.12)';
        for (let row = 0; row < Math.max(1, Math.floor((closedBodyH - 22) / 16)); row += 1) {
          for (let col = 0; col < Math.max(1, Math.floor((buildingRect.w - 20) / 16)); col += 1) {
            const wx = buildingRect.x + 12 + col * 16;
            const wy = closedBodyY + 14 + row * 16;
            if (wx + 8 > buildingRect.x + buildingRect.w - 12) continue;
            ctx.fillRect(wx, wy, 8, 6);
          }
        }

        ctx.font = `${Math.max(16, Math.min(28, buildingRect.w * 0.24))}px system-ui`;
        ctx.textAlign = 'center';
        ctx.globalAlpha = 0.55;
        ctx.fillText(closedDef?.icon ?? '🏢', buildingRect.x + buildingRect.w / 2, buildingRect.y + 26);
        ctx.globalAlpha = 1;

        // Lock badge + name + price
        ctx.fillStyle = 'rgba(6, 9, 14, 0.72)';
        roundRect(ctx, buildingRect.x + buildingRect.w / 2 - 15, buildingRect.y + buildingRect.h / 2 - 24, 30, 30, 15);
        ctx.fill();
        ctx.font = '15px system-ui';
        ctx.fillText('🔒', buildingRect.x + buildingRect.w / 2, buildingRect.y + buildingRect.h / 2 - 3);

        ctx.fillStyle = 'rgba(255,255,255,0.78)';
        ctx.font = '700 10px system-ui, sans-serif';
        ctx.fillText(truncate(closedDef?.name ?? 'Business', Math.max(8, Math.floor(buildingRect.w / 7))), buildingRect.x + buildingRect.w / 2, buildingRect.y + buildingRect.h / 2 + 22);
        ctx.fillStyle = founded ? '#f5c451' : '#8ef0b6';
        ctx.font = '700 10px system-ui, sans-serif';
        ctx.fillText(founded ? this.money(district.currency, closedDef?.unlockCost ?? 0) : 'FOUNDING CHOICE', buildingRect.x + buildingRect.w / 2, buildingRect.y + buildingRect.h / 2 + 38);
        ctx.textAlign = 'start';

        if (selected || hovered) {
          ctx.strokeStyle = selected ? '#f5c451' : 'rgba(245,196,81,0.6)';
          ctx.lineWidth = selected ? 3 : 2;
          roundRect(ctx, buildingRect.x - 2, buildingRect.y - 2, buildingRect.w + 4, buildingRect.h + 4, 12);
          ctx.stroke();
        }
        return;
      }

      const definition = BUSINESS_BY_ID[id];
      const icon = definition?.icon ?? '🏢';
      const crisis = crisisOf(business);

      // Building body
      const bodyH = buildingRect.h * 0.72;
      const bodyY = buildingRect.y + buildingRect.h - bodyH;
      const color = crisis === 'destroyed' ? '#2b2522' : crisis === 'foreclosed' ? '#4b4336' : definition?.color ?? '#7f8ea3';
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      roundRect(ctx, buildingRect.x + 6, bodyY + 8, buildingRect.w - 12, bodyH, 8);
      ctx.fill();
      ctx.fillStyle = color;
      roundRect(ctx, buildingRect.x + 4, bodyY, buildingRect.w - 8, bodyH, 8);
      ctx.fill();

      // Founder's Gold Trim: a subtle gold edge on every open building.
      if (this.goldTrim()) {
        ctx.strokeStyle = 'rgba(245, 196, 81, 0.6)';
        ctx.lineWidth = 1.5;
        roundRect(ctx, buildingRect.x + 4, bodyY, buildingRect.w - 8, bodyH, 8);
        ctx.stroke();
      }

      // Neon window/streetlight glow for the locked night presets.
      const environment = this.state?.perks?.environment;
      if (environment === 'cyber' || environment === 'rain') {
        const cx = buildingRect.x + buildingRect.w / 2;
        const halo = ctx.createRadialGradient(cx, bodyY + bodyH * 0.6, 2, cx, bodyY + bodyH * 0.6, buildingRect.w * 0.62);
        halo.addColorStop(0, 'rgba(140, 220, 255, 0.22)');
        halo.addColorStop(1, 'rgba(140, 220, 255, 0)');
        ctx.fillStyle = halo;
        ctx.beginPath();
        ctx.ellipse(cx, bodyY + bodyH * 0.6, buildingRect.w * 0.6, bodyH * 0.55, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = 'rgba(245, 196, 81, 0.2)';
        ctx.beginPath();
        ctx.ellipse(cx, bodyY + bodyH + 4, buildingRect.w * 0.55, 6, 0, 0, Math.PI * 2);
        ctx.fill();
      }

      // Roof highlight + windows
      ctx.fillStyle = 'rgba(255,255,255,0.18)';
      roundRect(ctx, buildingRect.x + 8, bodyY + 6, buildingRect.w - 16, Math.max(6, bodyH * 0.16), 4);
      ctx.fill();

      const cols = Math.max(2, Math.floor((buildingRect.w - 20) / 16));
      const rows = Math.max(1, Math.floor((bodyH - 22) / 16));
      for (let row = 0; row < rows; row += 1) {
        for (let col = 0; col < cols; col += 1) {
          const wx = buildingRect.x + 12 + col * 16;
          const wy = bodyY + 16 + row * 16;
          if (wx + 8 > buildingRect.x + buildingRect.w - 12) continue;
          const lit = crisis !== 'destroyed' && (row * 7 + col * 11 + index) % 5 !== 0;
          ctx.fillStyle = lit ? 'rgba(255, 238, 190, 0.5)' : 'rgba(15, 20, 28, 0.34)';
          ctx.fillRect(wx, wy, 9, 7);
        }
      }

      // Entry
      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      const doorW = Math.min(26, buildingRect.w * 0.22);
      ctx.fillRect(buildingRect.x + buildingRect.w / 2 - doorW / 2, bodyY + bodyH - 14, doorW, 14);

      // Icon sign
      ctx.font = `${Math.max(16, Math.min(30, buildingRect.w * 0.26))}px system-ui`;
      ctx.textAlign = 'center';
      ctx.fillText(icon, buildingRect.x + buildingRect.w / 2, buildingRect.y + 26);
      ctx.textAlign = 'start';

      // Level badge
      const level = business?.level ?? 1;
      ctx.fillStyle = 'rgba(0,0,0,0.6)';
      roundRect(ctx, buildingRect.x + 8, buildingRect.y + 8, 34, 18, 9);
      ctx.fill();
      ctx.fillStyle = '#e2e8f0';
      ctx.font = '700 11px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`L${level}`, buildingRect.x + 25, buildingRect.y + 17);
      ctx.textAlign = 'start';

      // VP badge (permanent, business-specific progression)
      const vpLevel = business?.vp?.level ?? 0;
      if (vpLevel > 0) {
        ctx.fillStyle = 'rgba(38, 28, 8, 0.88)';
        roundRect(ctx, buildingRect.x + 46, buildingRect.y + 8, 40, 18, 9);
        ctx.fill();
        ctx.strokeStyle = 'rgba(245, 196, 81, 0.7)';
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.fillStyle = '#f5c451';
        ctx.font = '700 10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(`VP${vpLevel}`, buildingRect.x + 66, buildingRect.y + 20.5);
        ctx.textAlign = 'start';
      }

      // Active VIP boost: gold aura and lightning pip.
      const boost = this.state?.boosts?.[id];
      const boosted = Boolean(boost && Number(boost.expiresAt) > Date.now());
      if (boosted) {
        ctx.save();
        ctx.strokeStyle = 'rgba(245, 196, 81, 0.85)';
        ctx.shadowColor = '#f5c451';
        ctx.shadowBlur = 16;
        ctx.lineWidth = 2;
        roundRect(ctx, buildingRect.x - 1, buildingRect.y - 1, buildingRect.w + 2, buildingRect.h + 2, 11);
        ctx.stroke();
        ctx.restore();
        ctx.fillStyle = 'rgba(9, 8, 4, 0.9)';
        ctx.beginPath();
        ctx.arc(buildingRect.x + 17, buildingRect.y + 38, 10, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#f5c451';
        ctx.lineWidth = 1.5;
        ctx.stroke();
        ctx.fillStyle = '#f5c451';
        ctx.font = '700 11px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('⚡', buildingRect.x + 17, buildingRect.y + 42);
        ctx.textAlign = 'start';
      }

      // Crisis damage overlay: charred shell, cracked walls and smoke for a
      // rebellion, muted bank seizure for foreclosure.
      if (crisis === 'destroyed') {
        ctx.fillStyle = 'rgba(8, 6, 5, 0.58)';
        roundRect(ctx, buildingRect.x + 4, bodyY, buildingRect.w - 8, bodyH, 8);
        ctx.fill();
        ctx.strokeStyle = 'rgba(255, 126, 74, 0.65)';
        ctx.lineWidth = 1.4;
        for (let crack = 0; crack < 4; crack += 1) {
          ctx.beginPath();
          ctx.moveTo(buildingRect.x + 10 + crack * (buildingRect.w - 20) / 4, bodyY + 12);
          ctx.lineTo(buildingRect.x + 18 + crack * (buildingRect.w - 20) / 4, bodyY + bodyH * 0.46);
          ctx.lineTo(buildingRect.x + 8 + crack * (buildingRect.w - 20) / 4, bodyY + bodyH * 0.82);
          ctx.stroke();
        }
        ctx.fillStyle = 'rgba(72, 68, 64, 0.55)';
        for (let smoke = 0; smoke < 3; smoke += 1) {
          ctx.beginPath();
          ctx.arc(buildingRect.x + buildingRect.w * (0.3 + smoke * 0.2), buildingRect.y + 8 - smoke * 4, 7 + smoke * 4, 0, Math.PI * 2);
          ctx.fill();
        }
        ctx.fillStyle = '#ff8a5c';
        ctx.font = '700 10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('🔥 RUINED', buildingRect.x + buildingRect.w / 2, bodyY + bodyH * 0.46);
        ctx.textAlign = 'start';
      }
      if (crisis === 'foreclosed') {
        ctx.fillStyle = 'rgba(10, 12, 18, 0.38)';
        roundRect(ctx, buildingRect.x + 4, bodyY, buildingRect.w - 8, bodyH, 8);
        ctx.fill();
      }

      // Nameplate: a custom Lifetime-VIP name is always shown; hovering or
      // selecting it draws the gold landmark plate, and a selected building
      // also shows its optional plaque note above it.
      const customName = typeof business?.customName === 'string' ? business.customName : '';
      const plaque = typeof business?.plaque === 'string' ? business.plaque : '';
      const landmark = Boolean(customName) && (selected || hovered);
      const plateCenter = buildingRect.x + buildingRect.w / 2;
      if (plaque && selected) {
        const note = truncate(plaque, Math.max(10, Math.floor((buildingRect.w - 20) / 4.6)));
        ctx.font = 'italic 600 8px system-ui, sans-serif';
        const noteW = Math.min(buildingRect.w - 8, ctx.measureText(note).width + 12);
        ctx.fillStyle = 'rgba(26, 20, 8, 0.92)';
        roundRect(ctx, plateCenter - noteW / 2, bodyY + bodyH - 34, noteW, 13, 4);
        ctx.fill();
        ctx.fillStyle = '#f5dc9c';
        ctx.textAlign = 'center';
        ctx.fillText(note, plateCenter, bodyY + bodyH - 24.5);
        ctx.textAlign = 'start';
      }
      ctx.fillStyle = landmark ? 'rgba(36, 27, 8, 0.92)' : 'rgba(0,0,0,0.55)';
      roundRect(ctx, buildingRect.x + 6, bodyY + bodyH - 19, buildingRect.w - 12, 15, 4);
      ctx.fill();
      if (landmark) {
        ctx.strokeStyle = 'rgba(245, 196, 81, 0.85)';
        ctx.lineWidth = 1;
        roundRect(ctx, buildingRect.x + 6, bodyY + bodyH - 19, buildingRect.w - 12, 15, 4);
        ctx.stroke();
      }
      const plate = customName || BUSINESS_BY_ID[id]?.name || '';
      ctx.fillStyle = landmark ? '#f5c451' : 'rgba(255,255,255,0.9)';
      ctx.font = '700 9px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(truncate(landmark ? `★ ${plate}` : plate, Math.max(6, Math.floor(buildingRect.w / 6.4))), plateCenter, bodyY + bodyH - 11.5);
      ctx.textAlign = 'start';

      // Owned badge (crisis badges take this corner when the building is in trouble)
      if (business?.owned && crisis === 'normal') {
        ctx.fillStyle = 'rgba(6, 9, 14, 0.72)';
        roundRect(ctx, buildingRect.x + buildingRect.w - 26, buildingRect.y + 6, 20, 18, 9);
        ctx.fill();
        ctx.fillStyle = '#f5c451';
        ctx.font = '700 12px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('★', buildingRect.x + buildingRect.w - 16, buildingRect.y + 16);
        ctx.textAlign = 'start';
      }

      // Crisis indicators: one compact badge per state, never a wall of icons.
      if (crisis === 'destroyed') {
        mapBadge(ctx, buildingRect, '🔥', 'RUIN', '#ff8a5c', 'rgba(28, 12, 8, 0.92)');
        ctx.strokeStyle = 'rgba(255, 126, 74, 0.8)';
        ctx.lineWidth = 2;
        roundRect(ctx, buildingRect.x - 1, buildingRect.y - 1, buildingRect.w + 2, buildingRect.h + 2, 11);
        ctx.stroke();
      } else if (crisis === 'foreclosed') {
        mapBadge(ctx, buildingRect, '🏦', 'BANK', '#f0c674');
        ctx.strokeStyle = 'rgba(240, 198, 116, 0.8)';
        ctx.lineWidth = 2;
        roundRect(ctx, buildingRect.x - 1, buildingRect.y - 1, buildingRect.w + 2, buildingRect.h + 2, 11);
        ctx.stroke();
      } else if (crisis === 'strike') {
        mapBadge(ctx, buildingRect, '✊', 'STRIKE', '#ff6b6b', 'rgba(30, 8, 8, 0.92)');
        ctx.strokeStyle = 'rgba(255, 107, 107, 0.85)';
        ctx.lineWidth = 2;
        roundRect(ctx, buildingRect.x - 1, buildingRect.y - 1, buildingRect.w + 2, buildingRect.h + 2, 11);
        ctx.stroke();
      } else if (crisis === 'delinquent') {
        const days = business.leaseCrisis?.days ?? 0;
        mapBadge(ctx, buildingRect, '⚠', `${days}d`, days >= 4 ? '#ff6b6b' : '#f0a35e');
      } else if (business?.lease && !business.owned) {
        const dueAt = business.lease.startAt + (business.lease.paidPeriods.length + 1) * business.lease.periodMs;
        if (dueAt < Date.now()) {
          ctx.fillStyle = '#e0574f';
          ctx.beginPath();
          ctx.arc(buildingRect.x + buildingRect.w - 14, buildingRect.y + 14, 6, 0, Math.PI * 2);
          ctx.fill();
        }
      }

      if (selected || hovered) {
        ctx.strokeStyle = selected ? '#f5c451' : 'rgba(245,196,81,0.6)';
        ctx.lineWidth = selected ? 3 : 2;
        roundRect(ctx, buildingRect.x - 2, buildingRect.y - 2, buildingRect.w + 4, buildingRect.h + 4, 12);
        ctx.stroke();
      }

      if (this.buildingPulse?.id === id) {
        const age = performance.now() - this.buildingPulse.at;
        if (age < 1600) {
          const progress = age / 1600;
          ctx.strokeStyle = `rgba(245, 196, 81, ${1 - progress})`;
          ctx.lineWidth = 4;
          const grow = progress * Math.max(buildingRect.w, buildingRect.h) * 0.5;
          roundRect(ctx, buildingRect.x - grow, buildingRect.y - grow, buildingRect.w + grow * 2, buildingRect.h + grow * 2, 16 + grow);
          ctx.stroke();
        } else {
          this.buildingPulse = null;
        }
      }
    });

    ctx.restore();
  }

  /** A locked district is fogged, gated and labelled — no per-building detail. */
  drawLockedDistrict(ctx, district) {
    const { rect } = district;
    ctx.save();
    ctx.fillStyle = 'rgba(5, 8, 13, 0.9)';
    roundRect(ctx, rect.x + 4, rect.y + 4, rect.w - 8, rect.h - 8, 20);
    ctx.fill();

    // Vague silhouettes under the fog: the city is there, just out of reach.
    const cols = 3;
    const rows = 3;
    const pad = 26;
    const cellW = (rect.w - pad * 2) / cols;
    const cellH = (rect.h - pad * 2 - 40) / rows;
    ctx.fillStyle = 'rgba(255, 255, 255, 0.035)';
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        roundRect(ctx, rect.x + pad + col * cellW + 6, rect.y + 44 + pad + row * cellH + 6, cellW - 12, cellH - 12, 8);
        ctx.fill();
      }
    }

    ctx.strokeStyle = 'rgba(245, 196, 81, 0.12)';
    ctx.lineWidth = 1;
    for (let offset = -rect.h; offset < rect.w; offset += 34) {
      ctx.beginPath();
      ctx.moveTo(rect.x + offset, rect.y + 4);
      ctx.lineTo(rect.x + offset + rect.h, rect.y + rect.h - 4);
      ctx.stroke();
    }

    const info = this.state ? this.districtLockInfo(district.id) : null;
    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    ctx.textAlign = 'center';
    ctx.fillStyle = 'rgba(255,255,255,0.9)';
    ctx.font = '30px system-ui';
    ctx.fillText('🔒', cx, cy - 34);
    ctx.fillStyle = '#f5c451';
    ctx.font = '700 19px system-ui, sans-serif';
    ctx.fillText(district.name, cx, cy + 4);
    if (info) {
      ctx.fillStyle = 'rgba(255,255,255,0.72)';
      ctx.font = '600 13px system-ui, sans-serif';
      ctx.fillText(info, cx, cy + 30);
    }
    ctx.fillStyle = 'rgba(255,255,255,0.4)';
    ctx.font = '500 11px system-ui, sans-serif';
    ctx.fillText('Tap to view requirements', cx, cy + 52);
    ctx.textAlign = 'start';
    ctx.restore();
  }

  districtLockInfo(districtId) {
    const district = DISTRICT_BY_ID[districtId];
    const unlockedPrev = district.requirement ? this.state.districts[district.requirement.district]?.unlocked : false;
    if (!unlockedPrev) return 'Unlock the previous district first';
    return `Unlock: ${this.money(district.unlockCurrency, district.unlockCost)}`;
  }

  money(currency, value) {
    const symbols = { cash: '$', gold: '◉', rubies: '♦', tokens: '⚙', platinum: '▰', diamonds: '◈', credits: '✦' };
    const abs = Math.abs(value);
    const units = [[1e9, 'B'], [1e6, 'M'], [1e3, 'K']];
    for (const [unit, suffix] of units) {
      if (abs >= unit) return `${symbols[currency] ?? ''}${(value / unit).toFixed(abs / unit >= 10 ? 0 : 1)}${suffix}`;
    }
    return `${symbols[currency] ?? ''}${Math.round(value)}`;
  }

  /**
   * Canvas cargo animation for the active city's supply-chain routes. The truck,
   * crate or drone leaves the upstream business toward the target-city gate, or
   * arrives through that gate at the downstream business.
   */
  drawSupplyRoutes(ctx) {
    if (!this.state || !this.city) return;
    const infos = supplyRoutesForCity(this.state, this.city.id);
    for (const info of infos) {
      const outgoing = info.route.from === this.city.id;
      const endpoint = businessPoint(outgoing ? info.supplierBusinessId : info.consumerBusinessId);
      if (!endpoint) continue;
      const hash = routeHash(`${info.route.id}:${this.city.id}`);
      const edge = hash % 4;
      const margin = 34;
      const gate = edge === 0
        ? { x: margin, y: Math.max(margin, Math.min(WORLD.h - margin, endpoint.y)) }
        : edge === 1
          ? { x: WORLD.w - margin, y: Math.max(margin, Math.min(WORLD.h - margin, endpoint.y)) }
          : edge === 2
            ? { x: Math.max(margin, Math.min(WORLD.w - margin, endpoint.x)), y: margin }
            : { x: Math.max(margin, Math.min(WORLD.w - margin, endpoint.x)), y: WORLD.h - margin };
      const start = outgoing ? endpoint : gate;
      const end = outgoing ? gate : endpoint;
      const dx = end.x - start.x;
      const dy = end.y - start.y;
      const length = Math.max(1, Math.hypot(dx, dy));
      const control = {
        x: (start.x + end.x) / 2 - dy / length * Math.min(170, length * 0.18) * (hash % 2 ? 1 : -1),
        y: (start.y + end.y) / 2 + dx / length * Math.min(170, length * 0.18) * (hash % 2 ? 1 : -1),
      };
      const cargo = cargoTheme(info.cargo);
      const alpha = info.active ? 0.9 : 0.36;

      ctx.save();
      ctx.globalAlpha = alpha;
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(4, 8, 12, 0.72)';
      ctx.lineWidth = 7;
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.quadraticCurveTo(control.x, control.y, end.x, end.y);
      ctx.stroke();
      ctx.strokeStyle = cargo.color;
      ctx.lineWidth = 2.2;
      ctx.setLineDash([10, 8]);
      ctx.lineDashOffset = -(this.time * 24) % 18;
      ctx.beginPath();
      ctx.moveTo(start.x, start.y);
      ctx.quadraticCurveTo(control.x, control.y, end.x, end.y);
      ctx.stroke();
      ctx.setLineDash([]);

      const phase = (this.time * 0.045 + (hash % 997) / 997) % 1;
      for (const tail of [0.08, 0]) {
        const t = Math.max(0, Math.min(1, phase - tail));
        const oneMinus = 1 - t;
        const x = oneMinus * oneMinus * start.x + 2 * oneMinus * t * control.x + t * t * end.x;
        const y = oneMinus * oneMinus * start.y + 2 * oneMinus * t * control.y + t * t * end.y;
        ctx.globalAlpha = tail ? alpha * 0.24 : alpha;
        ctx.fillStyle = 'rgba(7, 10, 16, 0.9)';
        ctx.beginPath();
        ctx.arc(x, y, tail ? 8 : 11, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = cargo.color;
        ctx.lineWidth = tail ? 1 : 1.5;
        ctx.stroke();
        ctx.font = `${tail ? 10 : 14}px system-ui, sans-serif`;
        ctx.textAlign = 'center';
        ctx.textBaseline = 'middle';
        ctx.fillText(cargo.icon, x, y + 0.5);
      }
      ctx.globalAlpha = alpha;
      ctx.fillStyle = cargo.color;
      ctx.font = '700 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(`${info.cargo} ${outgoing ? 'SHIPPING' : 'RECEIVING'}`, end.x + (outgoing ? -56 : 58), end.y + (outgoing ? -18 : 18));
      ctx.restore();
    }
  }

  drawTraffic(ctx, dtMs) {
    const speedFactor = (dtMs / 1000) * 40;
    const roadsY = [592, 1192];
    const roadsX = [812, 1592, 2372];

    for (const car of this.cars) {
      car.offset = (car.offset + car.speed * speedFactor * 0.1 * car.direction + 2000) % 2000;
      const along = car.offset;
      let x;
      let y;
      if (car.axis === 'h') {
        x = (along * 1.6) % WORLD.w;
        y = roadsY[car.lane % roadsY.length] + (car.direction > 0 ? 14 : -14);
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(car.direction, 1);
        ctx.fillStyle = car.color;
        roundRect(ctx, -11, -5, 22, 10, 4);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.7)';
        ctx.fillRect(4, -3, 5, 6);
        ctx.restore();
      } else {
        const laneIndex = car.lane % roadsX.length;
        x = roadsX[laneIndex] + (car.direction > 0 ? 14 : -14);
        y = (along * 1.2) % WORLD.h;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(Math.PI / 2);
        ctx.scale(car.direction, 1);
        ctx.fillStyle = car.color;
        roundRect(ctx, -11, -5, 22, 10, 4);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.7)';
        ctx.fillRect(4, -3, 5, 6);
        ctx.restore();
      }
    }
  }

  drawPeople(ctx, dtMs) {
    for (const person of this.people) {
      person.x += person.vx * (dtMs / 1000);
      person.y += person.vy * (dtMs / 1000);
      if (person.x < 40 || person.x > WORLD.w - 40) person.vx *= -1;
      if (person.y < 40 || person.y > WORLD.h - 40) person.vy *= -1;
      ctx.fillStyle = person.color;
      ctx.globalAlpha = 0.75;
      ctx.beginPath();
      ctx.arc(person.x, person.y, 2.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }
}

