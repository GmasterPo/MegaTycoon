/**
 * City map renderer: a large top-down city with seven districts, roads,
 * traffic, parks and clickable buildings. Drawn on a single canvas with a
 * pan/zoom camera so it works with mouse, touch and trackpad.
 */

import { DISTRICTS, DISTRICT_BY_ID, BUSINESS_BY_ID } from '../data/config.js';
import { CITY_BY_ID } from '../data/world.js';
import { cityGenerationConfig } from '../data/cityGen.js';
import { cityLayout, cityPanBounds, cityZoneState, lockedZoneAt, lockedZoneDistrict } from '../map/layout.js';
import { WorldCamera } from '../map/camera.js';
import * as MapMechanics from '../map/mechanics.js';
import { districtHubSlot, pointAlong, polylineLength } from '../map/geometry.js';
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

/** Short storefront names keep narrow tiles readable without ellipses. */
const SHORT_BUSINESS_NAMES = Object.freeze({
  'Clothing Store': 'Clothing',
  'Convenience Store': 'Market',
  'Barber Shop': 'Barber',
  'High-End Restaurant': 'Fine Dining',
  'Entertainment Complex': 'Complex',
  'Corporate Office': 'Office',
  'Investment Firm': 'Investments',
  'Logistics Center': 'Logistics',
  'Jewelry Store': 'Jewelry',
  'Premium Retail': 'Premium',
  'Luxury Lounge': 'Lounge',
  'Trading Center': 'Trading',
  'Insurance House': 'Insurance',
  'Media Studio': 'Media',
  'Global HQ': 'Global HQ',
  'Landmark Enterprise': 'Landmark',
  'World Expo': 'Expo',
  'Auto Plant': 'Auto Plant',
});

function shortBusinessName(definition) {
  const name = definition?.name ?? 'Business';
  return SHORT_BUSINESS_NAMES[name] ?? name;
}

function buildingStyleFor(definition) {
  const name = definition?.name ?? '';
  if (/Cinema|Theater|Concert|Media/i.test(name)) return 'cinema';
  if (/Hotel|Yacht/i.test(name)) return 'hotel';
  if (/Office|Skyscraper|HQ|Tower|Landmark/i.test(name)) return 'tower';
  if (/Factory|Warehouse|Plant|Logistics|Steel|Mill/i.test(name)) return 'industrial';
  if (/Bank|Investment|Trading|Insurance/i.test(name)) return 'bank';
  if (/Restaurant|Cafe|Diner/i.test(name)) return 'restaurant';
  if (/Store|Shop|Retail|Mall|Jewelry|Market/i.test(name)) return 'retail';
  if (/Gym|Recovery|Studio/i.test(name)) return 'gym';
  if (/Arcade|Club|Lounge|Complex|Expo|Hall/i.test(name)) return 'entertainment';
  return 'default';
}

const LEVEL_TIERS = ['#7f9cf5', '#62c98a', '#f5c451', '#d16bf0', '#f2685f'];

function levelTierOf(level) {
  return Math.min(LEVEL_TIERS.length - 1, Math.floor(Math.max(1, level) / 5));
}

/** Set the largest font that fits the tile, falling back to a clean ellipsis. */
function fitCanvasText(ctx, text, maxWidth, start = 9, min = 6.2, weight = '700') {
  let label = String(text ?? '');
  let size = start;
  const apply = () => { ctx.font = `${weight} ${size}px system-ui, sans-serif`; };
  apply();
  while (size > min && ctx.measureText(label).width > maxWidth) {
    size -= 0.5;
    apply();
  }
  if (ctx.measureText(label).width > maxWidth) {
    while (label.length > 4 && ctx.measureText(`${label}…`).width > maxWidth) label = label.slice(0, -1).trim();
    label = `${label}…`;
    apply();
  }
  return { label, size };
}

/** A compact level tag and the thin milestone progress rail at the tile base. */
function drawLevelProgress(ctx, buildingRect, business, detail) {
  if (detail < 0.18) return;
  const level = Math.max(1, Number(business?.level) || 1);
  const tier = levelTierOf(level);
  const accent = LEVEL_TIERS[tier];
  const progress = level % 5 === 0 ? 1 : (level % 5) / 5;
  ctx.save();
  ctx.globalAlpha = Math.min(1, 0.25 + detail * 0.75);

  // A thin border and base rail make the tier readable without a floating chip.
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.2;
  roundRect(ctx, buildingRect.x + 1, buildingRect.y + 1, buildingRect.w - 2, buildingRect.h - 2, 9);
  ctx.stroke();

  const tag = `L${level}`;
  ctx.font = '800 8px system-ui, sans-serif';
  const tagW = Math.max(18, ctx.measureText(tag).width + 9);
  ctx.fillStyle = 'rgba(6, 10, 16, 0.9)';
  roundRect(ctx, buildingRect.x + 6, buildingRect.y + 6, tagW, 13, 6);
  ctx.fill();
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1;
  ctx.stroke();
  ctx.fillStyle = accent;
  ctx.textAlign = 'center';
  ctx.fillText(tag, buildingRect.x + 6 + tagW / 2, buildingRect.y + 14.5);
  ctx.textAlign = 'start';

  const railX = buildingRect.x + 6;
  const railY = buildingRect.y + buildingRect.h - 4;
  const railW = buildingRect.w - 12;
  ctx.fillStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.fillRect(railX, railY, railW, 2.2);
  ctx.fillStyle = accent;
  ctx.fillRect(railX, railY, railW * progress, 2.2);
  ctx.restore();
}

/**
 * A tiny building illustration per template: awning shops, cinema marquees,
 * stepped hotels, sawtooth factories and neoclassical banks. The silhouette is
 * always drawn; windows, signs and animated lights fade in with semantic zoom.
 */
function drawMiniBuildingArt(ctx, buildingRect, definition, options) {
  const { bodyY, bodyH, color, detail, active, time, index, crisis, roofColor, goldTrim } = options;
  const x = buildingRect.x;
  const y = bodyY;
  const w = buildingRect.w;
  const h = bodyH;
  const style = buildingStyleFor(definition);
  const detailed = detail > 0.3;
  ctx.save();

  ctx.fillStyle = 'rgba(0, 0, 0, 0.34)';
  roundRect(ctx, x + 6, y + 7, w - 12, h, 8);
  ctx.fill();
  ctx.fillStyle = color;
  roundRect(ctx, x + 4, y, w - 8, h, 7);
  ctx.fill();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.08)';
  ctx.fillRect(x + 10, y + 4, w - 20, 2);

  // Door and base windows: the silhouette still reads when zoomed out.
  const doorW = Math.min(22, w * 0.2);
  ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
  ctx.fillRect(x + w / 2 - doorW / 2, y + h - 13, doorW, 13);

  const pulse = 0.5 + Math.sin(time * 2.3 + index * 1.7) * 0.3;
  const glow = active ? pulse : 0.16;
  if (detailed) {
    const cols = Math.max(2, Math.floor((w - 18) / 15));
    const rows = Math.max(1, Math.floor((h - 18) / 14));
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) {
        const lit = active && ((row * 3 + col * 5 + index) % 4 !== 0);
        ctx.fillStyle = lit ? `rgba(255, 239, 190, ${0.35 + glow * 0.35})` : 'rgba(9, 14, 21, 0.34)';
        ctx.fillRect(x + 11 + col * 15, y + 12 + row * 14, 8, 6);
      }
    }
  }

  if (style === 'restaurant') {
    const awningY = y + h * 0.46;
    ctx.fillStyle = 'rgba(142, 52, 42, 0.95)';
    roundRect(ctx, x + 5, awningY, w - 10, 7, 2);
    ctx.fill();
    if (detailed) {
      for (let stripe = 0; stripe < 5; stripe += 1) {
        ctx.fillStyle = stripe % 2 === 0 ? 'rgba(255, 244, 220, 0.82)' : 'rgba(142, 52, 42, 0.9)';
        ctx.fillRect(x + 8 + stripe * ((w - 16) / 5), awningY + 1, (w - 16) / 5, 5);
      }
      ctx.fillStyle = 'rgba(255, 232, 190, 0.7)';
      ctx.beginPath();
      ctx.arc(x + 16, y + h - 18, 3, 0, Math.PI * 2);
      ctx.arc(x + w - 16, y + h - 18, 3, 0, Math.PI * 2);
      ctx.fill();
    }
  } else if (style === 'cinema') {
    const marqueeY = y + 4;
    ctx.fillStyle = 'rgba(24, 13, 20, 0.96)';
    roundRect(ctx, x + 3, marqueeY, w - 6, 11, 3);
    ctx.fill();
    ctx.strokeStyle = 'rgba(245, 196, 81, 0.85)';
    ctx.lineWidth = 1;
    ctx.stroke();
    if (detailed) {
      for (let bulb = 0; bulb < 6; bulb += 1) {
        const on = active && Math.sin(time * 4 + bulb * 1.2 + index) > -0.1;
        ctx.fillStyle = on ? '#ffe6a3' : 'rgba(245, 196, 81, 0.25)';
        ctx.beginPath();
        ctx.arc(x + 8 + bulb * ((w - 16) / 5), marqueeY + 10, 1.4, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (style === 'hotel') {
    const towerW = w * 0.58;
    const towerX = x + (w - towerW) / 2;
    const towerY = y - 6;
    const towerH = h * 0.9;
    ctx.fillStyle = color;
    roundRect(ctx, towerX, towerY, towerW, towerH, 4);
    ctx.fill();
    ctx.fillStyle = roofColor;
    roundRect(ctx, towerX, towerY, towerW, 5, 2);
    ctx.fill();
    if (detailed) {
      for (let row = 0; row < 3; row += 1) {
        for (let col = 0; col < 2; col += 1) {
          const lit = active && Math.sin(time * 1.5 + row + col + index) > -0.2;
          ctx.fillStyle = lit ? 'rgba(255, 238, 182, 0.6)' : 'rgba(8, 13, 20, 0.35)';
          ctx.fillRect(towerX + 6 + col * 13, towerY + 10 + row * 13, 8, 6);
        }
      }
      ctx.fillStyle = '#ffe6a3';
      ctx.font = '800 6px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('HOTEL', x + w / 2, towerY + 9);
      ctx.textAlign = 'start';
    }
  } else if (style === 'industrial') {
    ctx.fillStyle = roofColor;
    ctx.beginPath();
    for (let tooth = 0; tooth < 3; tooth += 1) {
      const tx = x + 6 + tooth * ((w - 12) / 3);
      ctx.moveTo(tx, y);
      ctx.lineTo(tx + (w - 12) / 6, y - 7);
      ctx.lineTo(tx + (w - 12) / 3, y);
      ctx.closePath();
    }
    ctx.fill();
    ctx.fillStyle = 'rgba(42, 48, 56, 0.95)';
    ctx.fillRect(x + w - 15, y - 12, 7, 16);
    if (detailed && active) {
      for (let smoke = 0; smoke < 3; smoke += 1) {
        const sy = y - 12 - ((time * 8 + smoke * 8) % 20);
        ctx.fillStyle = `rgba(190, 200, 210, ${Math.max(0, 0.28 - smoke * 0.07)})`;
        ctx.beginPath();
        ctx.arc(x + w - 11, sy, 3 + smoke, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  } else if (style === 'bank') {
    ctx.fillStyle = roofColor;
    ctx.beginPath();
    ctx.moveTo(x + 10, y + 2);
    ctx.lineTo(x + w / 2, y - 9);
    ctx.lineTo(x + w - 10, y + 2);
    ctx.closePath();
    ctx.fill();
    if (detailed) {
      ctx.strokeStyle = 'rgba(255, 244, 214, 0.38)';
      ctx.lineWidth = 1;
      for (let col = 0; col < 4; col += 1) {
        const cx = x + 14 + col * ((w - 28) / 3);
        ctx.beginPath();
        ctx.moveTo(cx, y + 5);
        ctx.lineTo(cx, y + h - 14);
        ctx.stroke();
      }
    }
  } else if (style === 'retail') {
    const awningY = y + h * 0.56;
    ctx.fillStyle = 'rgba(38, 70, 104, 0.95)';
    roundRect(ctx, x + 5, awningY, w - 10, 6, 2);
    ctx.fill();
    if (detailed) {
      ctx.fillStyle = 'rgba(210, 237, 255, 0.35)';
      ctx.fillRect(x + 10, y + 13, w - 20, Math.max(8, h * 0.3));
      ctx.fillStyle = 'rgba(255, 255, 255, 0.5)';
      ctx.fillRect(x + 14, y + 18, 2, 8);
    }
  } else if (style === 'gym') {
    ctx.fillStyle = roofColor;
    ctx.fillRect(x + 9, y + 2, w - 18, 5);
    ctx.fillStyle = 'rgba(8, 14, 20, 0.45)';
    ctx.fillRect(x + w - 24, y + 3, 9, 4);
    if (detailed) {
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.28)';
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      ctx.moveTo(x + 12, y + 12);
      ctx.lineTo(x + w - 12, y + 12);
      ctx.stroke();
    }
  } else if (style === 'tower') {
    ctx.fillStyle = color;
    roundRect(ctx, x + w * 0.25, y - 9, w * 0.5, h * 0.96, 3);
    ctx.fill();
    ctx.fillStyle = roofColor;
    ctx.fillRect(x + w * 0.25, y - 9, w * 0.5, 4);
    if (detailed) {
      ctx.fillStyle = active ? `rgba(180, 230, 255, ${0.26 + glow * 0.25})` : 'rgba(150, 180, 210, 0.12)';
      for (let row = 0; row < 3; row += 1) {
        ctx.fillRect(x + w * 0.3, y - 2 + row * 12, w * 0.4, 2);
      }
    }
  } else if (style === 'entertainment') {
    ctx.fillStyle = 'rgba(20, 12, 26, 0.9)';
    roundRect(ctx, x + 6, y + 4, w - 12, 8, 3);
    ctx.fill();
    if (detailed) {
      ctx.strokeStyle = active
        ? `rgba(209, 107, 240, ${0.45 + pulse * 0.4})`
        : 'rgba(209, 107, 240, 0.22)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(x + 9, y + 8);
      ctx.lineTo(x + w - 9, y + 8);
      ctx.stroke();
    }
  }

  if (detailed) {
    ctx.fillStyle = 'rgba(6, 10, 16, 0.78)';
    roundRect(ctx, x + w / 2 - 9, y + 3, 18, 12, 4);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
    ctx.lineWidth = 0.8;
    ctx.stroke();
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(definition?.icon ?? '🏢', x + w / 2, y + 13);
    ctx.textAlign = 'start';
  }

  if (goldTrim) {
    ctx.strokeStyle = 'rgba(245, 196, 81, 0.6)';
    ctx.lineWidth = 1.4;
    roundRect(ctx, x + 4, y, w - 8, h, 7);
    ctx.stroke();
  }
  ctx.restore();
}

/** The layout the active city is drawn with, shared with `buildingRects`. */
let ACTIVE_LAYOUT = null;

/** Where a plot sits in the district's plot flow, so each city differs. */
function plotOrder(index, cols, rows, flow) {
  if (flow === 'reverse') return cols * rows - 1 - index;
  if (flow === 'serpentine') {
    const row = Math.floor(index / cols);
    const col = index % cols;
    return row * cols + (row % 2 === 0 ? col : cols - 1 - col);
  }
  return index;
}

/** Deterministic building rectangles for a district in one city layout. */
const RECT_CACHE = new Map();

export function buildingRects(district, layout = ACTIVE_LAYOUT) {
  const placed = layout?.districts?.[district.id]?.slots;
  if (Array.isArray(placed) && placed.length === district.businessCount) return placed;
  const city = layout?.cityNumber ?? 1;
  const prestige = layout?.prestigeCount ?? 0;
  const plot = layout?.plots?.[district.id];
  const key = `${district.id}:${city}:${prestige}:${plot?.flow ?? 'row'}:${plot?.insetX ?? 0}:${plot?.insetY ?? 0}`;
  const cached = RECT_CACHE.get(key);
  if (cached) return cached;
  const rects = computeBuildingRects(district, layout?.plots?.[district.id]);
  RECT_CACHE.set(key, rects);
  if (RECT_CACHE.size > 64) RECT_CACHE.delete(RECT_CACHE.keys().next().value);
  return rects;
}

/** The interactive hub cell that completes a five-business district block. */
export function districtHubRect(district, layout = ACTIVE_LAYOUT) {
  const record = layout?.districts?.[district.id];
  if (record?.hub) return record.hub;
  return districtHubSlot(buildingRects(district, layout), district.businessCount);
}

function computeBuildingRects(district, plot = null) {
  const n = district.businessCount;
  const pad = 26;
  const header = 54;
  const insetX = Math.max(0, Math.min(10, Math.floor(Number(plot?.insetX) || 0)));
  const insetY = Math.max(0, Math.min(10, Math.floor(Number(plot?.insetY) || 0)));
  const usableW = district.rect.w - pad * 2 - insetX * 2;
  const usableH = district.rect.h - header - pad * 2 - insetY * 2;
  const cols = n === 5 ? 3 : Math.ceil(Math.sqrt(n));
  const rows = n === 5 ? 2 : Math.ceil(n / cols);
  const cellW = usableW / cols;
  const cellH = usableH / rows;
  const gap = Math.min(18, Math.max(8, cellW * 0.14));
  const fiveSlotPositions = [[0, 0], [1, 0], [2, 0], [1, 1], [2, 1]];
  return Array.from({ length: n }, (_, index) => {
    let col;
    let row;
    if (n === 5) {
      [col, row] = fiveSlotPositions[index];
    } else {
      const slot = plotOrder(index, cols, rows, plot?.flow);
      col = slot % cols;
      row = Math.floor(slot / cols);
    }
    return {
      x: district.rect.x + pad + insetX + col * cellW + gap / 2,
      y: district.rect.y + header + pad + insetY + row * cellH + gap / 2,
      w: cellW - gap,
      h: cellH - gap,
    };
  });
}

/* The gates of the classic onboarding map open the generated layouts, so one
   seeded planner owns every road, lake, park, tree and the landmark. */
function layoutFor(state) {
  const city = CITY_BY_ID[state?.world?.activeCityId] ?? CITY_BY_ID['founders-row'];
  return cityLayout(city?.number ?? 1, state?.world?.prestigeLevel ?? 0, {
    districts: DISTRICTS,
    config: cityGenerationConfig(),
  });
}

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
    this.layout = null;
    this.landmarkTip = null;
    this.camera = new WorldCamera({ x: 600, y: 900, scale: 0.85 });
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
    this.mapEvents = [];
    this.layout = layoutFor(null);
    ACTIVE_LAYOUT = this.layout;
    this.world = this.layout.world;
    this.updatePanBounds();
    this.resize();
    this.bind();
  }

  /** Recompute the seeded map when the city or the prestige run changes. */
  applyLayout() {
    const layout = layoutFor(this.state);
    const previous = this.layout;
    const changed = !previous
      || layout !== previous
      || layout.cityNumber !== previous.cityNumber
      || layout.prestigeCount !== previous.prestigeCount
      || layout.seed !== previous.seed;
    this.layout = layout;
    this.world = layout.world;
    ACTIVE_LAYOUT = layout;
    this.updatePanBounds();
    if (!changed) return false;
    // A new map resets everything tied to the old coordinates.
    this.secretSpot = null;
    this.secretTaps = 0;
    this.van = null;
    this.vanWaitMs = Math.min(15_000, mysteryVanIntervalMs());
    this.landmarkTip = null;
    this.mapEvents = [];
    this.cars = this.makeCars();
    return true;
  }

  /** Pan boundary = the territory zones the save has unlocked. */
  updatePanBounds() {
    const bounds = cityPanBounds(this.layout, this.state);
    this.panBounds = bounds;
    this.camera?.setBounds(bounds);
    if (this.width && this.height) this.clampCamera();
    return bounds;
  }

  /** The laid-out rectangle of a district in the active city. */
  districtArea(district) {
    return this.layout?.districts?.[district.id]?.rect ?? district.rect;
  }

  /** The city's zones with their live locked/unlocked state. */
  zoneState() {
    return cityZoneState(this.layout, this.state);
  }

  makeCars() {
    return Array.from({ length: 26 }, (_, index) => ({
      axis: index % 3 === 0 ? 'v' : 'h',
      lane: [0, 1, 2, 3, 4][index % 5],
      offset: (index * 197) % 1200,
      speed: 26 + ((index * 37) % 40),
      direction: index % 2 === 0 ? 1 : -1,
      index,
    }));
  }

  makePeople() {
    return Array.from({ length: 70 }, (_, index) => ({
      x: 120 + ((index * 311) % 2600),
      y: 140 + ((index * 173) % 1500),
      vx: ((index % 5) - 2) * 5,
      vy: ((index % 7) - 3) * 4,
      colorIndex: index,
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

  /** 0 when zoomed out, 1 at reading zoom: labels fade in between. */
  detailAlpha() {
    const scale = Number(this.camera?.scale) || 0;
    const t = Math.max(0, Math.min(1, (scale - 0.6) / 0.18));
    return t * t * (3 - 2 * t);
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

  /**
   * Ambient particles: rain streaks or drifting snowflakes. The particles are
   * seeded in screen space, then painted in world space before the district
   * cards so weather stays behind the map UI and the buildings it crosses.
   */
  drawWeather(ctx, dtMs) {
    const kind = this.environment()?.particles;
    if (!kind) return;
    const dt = Math.max(0, Math.min(80, dtMs)) / 1000;
    const scale = Math.max(0.01, this.camera.scale);
    const inv = 1 / scale;
    const worldX = (screenX) => this.camera.x + (screenX - this.width / 2) * inv;
    const worldY = (screenY) => this.camera.y + (screenY - this.height / 2) * inv;
    ctx.save();
    if (kind === 'rain') {
      ctx.strokeStyle = 'rgba(150, 200, 255, 0.5)';
      ctx.lineWidth = 1.2 * inv;
      ctx.beginPath();
      for (const drop of this.weather) {
        drop.y += drop.speed * dt * 0.95;
        drop.x += drop.drift * dt * 0.1;
        if (drop.y > 1.05) {
          drop.y = -0.05;
          drop.x = (drop.x + 0.37) % 1;
        }
        const x = worldX(drop.x * this.width);
        const y = worldY(drop.y * this.height);
        ctx.moveTo(x, y);
        ctx.lineTo(x - 4 * inv, y + (16 + drop.speed * 6) * inv);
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
        const x = worldX(flake.x * this.width + Math.sin(this.time * 0.5 + flake.size * 6) * 8);
        ctx.beginPath();
        ctx.arc(x, worldY(flake.y * this.height), flake.size * inv, 0, Math.PI * 2);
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
    const { x, y } = this.monument();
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
    const trees = (this.layout?.scenery ?? []).filter((item) => item.kind === 'tree');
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
    const world = this.world ?? this.layout?.world ?? WORLD;
    if (!van || van.y < -100 || van.y > world.h + 100 || van.x < -100 || van.x > world.w + 100) return;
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

  /** The Founder's Monolith plot for the active archetype. */
  monument() {
    return this.layout?.monument ?? FOUNDER_MONUMENT;
  }

  /** Golden fireworks above the Founder's Monolith after ten taps. */
  launchFireworks() {
    const { x, y } = this.monument();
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
      const path = this.layout?.vanPath ?? [];
      const length = Math.max(1, polylineLength(path));
      this.van.distance += this.van.speed * dt * (this.van.direction ?? 1);
      const at = pointAlong(path, Math.max(0, Math.min(1, this.van.distance / length)));
      this.van.x = at.x;
      this.van.y = at.y;
      if (this.van.distance < -90 || this.van.distance > length + 90) {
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
    // The van drives the generated focal highway of the active city.
    const path = this.layout?.vanPath ?? [];
    const length = Math.max(1, polylineLength(path));
    const start = direction > 0 ? 0 : length;
    const at = pointAlong(path, direction > 0 ? 0 : 1);
    this.van = {
      x: at.x,
      y: at.y,
      distance: start,
      direction,
      speed: length / 20,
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
    this.state = state;
    this.city = nextCity;
    // A changed city or prestige run recomputes the seeded map; a simple
    // refresh keeps it, so the map never shimmers as it redraws.
    const rebuilt = this.applyLayout();
    if (!rebuilt) return;
    this.monolithTaps = [];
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
        } else if (pick?.type === 'landmark') {
          if (this.tapLandmark()) this.onPick(pick);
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
    if (this.camera?.bounds) this.clampCamera();
  }

  clampCamera() {
    this.camera.clampTo(this.panBounds ?? this.layout?.bounds, { w: this.width, h: this.height });
  }

  zoomAt(factor, screenX, screenY) {
    this.camera.zoomAt(factor, screenX, screenY, { w: this.width, h: this.height });
  }

  zoom(direction) {
    if (direction === 'reset') {
      this.overview();
      return;
    }
    this.zoomAt(direction === 'in' ? 1.2 : 0.82, this.width / 2, this.height / 2);
  }

  /** Whole-territory view: every unlocked zone fits at once. */
  overview() {
    const bounds = this.panBounds ?? cityPanBounds(this.layout, this.state);
    this.camera.fit(bounds, { w: this.width, h: this.height }, 1.06);
  }

  focusDistrict(districtId) {
    const district = DISTRICT_BY_ID[districtId];
    if (!district) return;
    const area = this.districtArea(district);
    const scale = Math.min(this.width / (area.w * 1.35), this.height / (area.h * 1.35), 1.4);
    this.camera.centerOn(
      { x: area.x + area.w / 2, y: area.y + area.h / 2 },
      { w: this.width, h: this.height },
      Math.max(0.3, scale),
    );
  }

  /** HUD arrow toward an event the camera cannot currently see. */
  edgeDirection(event) {
    const viewport = { w: this.width, h: this.height };
    const point = this.camera.worldToScreen({ x: event.x, y: event.y }, viewport);
    const margin = 30;
    if (point.x >= margin && point.x <= viewport.w - margin && point.y >= margin && point.y <= viewport.h - margin) {
      return { onScreen: true, arrow: '✦' };
    }
    const angle = Math.atan2(point.y - viewport.h / 2, point.x - viewport.w / 2);
    const arrows = ['➡', '↘', '⬇', '↙', '⬅', '↖', '⬆', '↗'];
    const index = ((Math.round(angle / (Math.PI / 4)) % 8) + 8) % 8;
    return { onScreen: false, arrow: arrows[index] };
  }

  /** Center the camera on one active event, for the HUD alert chip. */
  focusEvent(eventId) {
    const event = (this.mapEvents ?? []).find((row) => row.id === eventId);
    if (!event) return false;
    this.camera.centerOn({ x: event.x, y: event.y }, { w: this.width, h: this.height }, Math.max(0.45, this.camera.scale));
    return true;
  }

  /** Visible world rectangle, used to skip off-screen districts. */
  viewBounds() {
    const width = this.width / this.camera.scale;
    const height = this.height / this.camera.scale;
    return { x: this.camera.x - width / 2, y: this.camera.y - height / 2, w: width, h: height };
  }

  screenToWorld(x, y) {
    return this.camera.screenToWorld(x, y, { w: this.width, h: this.height });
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

  /** The active city's slug: spatial progress is stored per city. */
  cityId() {
    return this.state?.world?.activeCityId ?? 'founders-row';
  }

  /** One connector by id, for the build panel. */
  transitLink(linkId) {
    return (this.layout?.transitLinks ?? []).find((link) => link.id === linkId) ?? null;
  }

  hitTest(x, y) {
    if (!this.state) return null;
    if (this.van) {
      if (Math.abs(x - this.van.x) <= 27 && Math.abs(y - this.van.y) <= 42) return { type: 'mystery-van' };
    }
    const monument = this.monument();
    if (x >= monument.x - 54 && x <= monument.x + 54 && y >= monument.y - 104 && y <= monument.y + 50) {
      return { type: 'monolith' };
    }
    const spot = this.forestSpot();
    if (!forestCollected(this.state, spot.areaIndex) && Math.hypot(x - spot.x, y - spot.y) <= 24) {
      return { type: 'forest-secret', areaIndex: spot.areaIndex };
    }
    const landmark = this.layout?.landmark;
    const landmarkZone = this.layout?.zones?.[landmark?.zone ?? 0];
    const landmarkVisible = !landmarkZone || this.zoneState().find((zone) => zone.id === landmarkZone.id)?.unlocked !== false;
    if (landmark && landmarkVisible && Math.hypot(x - landmark.x, y - landmark.y) <= landmark.r + 12) {
      return { type: 'landmark', cityNumber: landmark.cityNumber };
    }
    // A live map event is the most urgent tap on the map.
    for (const event of this.mapEvents ?? []) {
      if (Math.hypot(x - event.x, y - event.y) <= 30) return { type: 'map-event', eventId: event.id, event };
    }
    // Frontier discoveries only exist inside territory the player has opened.
    for (const node of MapMechanics.frontierNodes(this.layout, this.state)) {
      if (!node.unlocked) continue;
      if (MapMechanics.discoveryCollected(this.state, this.cityId(), node.id)) continue;
      if (Math.hypot(x - node.x, y - node.y) <= 28) return { type: 'discovery', node };
    }
    // Subtle scavenger collectibles sit inside their district, above the plots.
    for (const item of MapMechanics.scavengerCollectibles(this.layout, this.state)) {
      if (!item.unlocked || item.collected) continue;
      if (Math.hypot(x - item.x, y - item.y) <= 24) return { type: 'scavenger', item };
    }
    // A connector marker opens its build panel; built links stay tappable too.
    for (const link of this.layout?.transitLinks ?? []) {
      const quote = MapMechanics.transitQuote(this.state, this.cityId(), link);
      if (quote.locked && !quote.built) continue;
      const mid = pointAlong(link.path, 0.5);
      if (Math.hypot(x - mid.x, y - mid.y) <= 34) return { type: 'transit', linkId: link.id, built: quote.built };
    }
    for (const district of DISTRICTS) {
      if (!this.state.districts[district.id]?.unlocked) continue;
      const hub = districtHubRect(district, this.layout);
      if (hub && x >= hub.x && x <= hub.x + hub.w && y >= hub.y && y <= hub.y + hub.h) {
        return { type: 'district-hub', id: district.id };
      }
    }
    for (const district of DISTRICTS) {
      if (!this.state.districts[district.id]?.unlocked) continue;
      const rects = buildingRects(district, this.layout);
      for (let index = rects.length - 1; index >= 0; index -= 1) {
        const rect = rects[index];
        if (x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h) {
          return { type: 'business', id: `${district.id}-b${index + 1}`, districtId: district.id };
        }
      }
    }
    for (const district of DISTRICTS) {
      const rect = this.districtArea(district);
      if (x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h) {
        return { type: 'district', id: district.id };
      }
    }
    // A tap anywhere on the fog opens the next district inside that territory.
    const fog = lockedZoneAt(this.layout, this.state, x, y);
    if (fog) {
      const id = lockedZoneDistrict(this.layout, this.state, fog.id);
      if (id) return { type: 'district', id, locked: true };
    }
    return null;
  }

  /** The landmark tap: a banner here, and `main.js` credits the coin burst. */
  tapLandmark() {
    const tip = this.layout?.landmark;
    if (!tip) return null;
    this.landmarkTip = { at: performance.now(), ...tip };
    this.burst(tip.x, tip.y - 74, { color: tip.accent ?? '#f5c451', count: 46, speed: 210 });
    return { type: 'landmark', cityNumber: tip.cityNumber };
  }

  render(_now, dtMs) {
    const ctx = this.ctx;
    const state = this.state;
    this.time += dtMs / 1000;
    if (!ctx || !state) return;
    this.updateSecrets(dtMs);
    const layout = this.layout ?? (this.layout = layoutFor(state));

    ctx.setTransform(Math.min(2.5, window.devicePixelRatio || 1), 0, 0, Math.min(2.5, window.devicePixelRatio || 1), 0, 0);
    ctx.fillStyle = '#080b11';
    ctx.fillRect(0, 0, this.width, this.height);

    ctx.save();
    ctx.translate(this.width / 2, this.height / 2);
    ctx.scale(this.camera.scale, this.camera.scale);
    ctx.translate(-this.camera.x, -this.camera.y);

    this.drawGround(ctx, layout);
    this.drawLand(ctx, layout);
    this.drawWater(ctx, layout);
    // Parks first: a park can span a road, and the asphalt has to stay on top
    // so the dark green blocks never cover the lanes.
    this.drawParks(ctx, layout);
    this.drawRoads(ctx, layout);
    this.drawLocks(ctx, layout);
    // Traffic runs before the districts: a car in a road under a plaza is
    // hidden there, and no vehicle ever paints over a plot.
    this.drawTraffic(ctx, dtMs, layout);
    this.drawBarges(ctx, layout);
    this.drawFerries(ctx, layout);
    this.drawTransit(ctx, layout);
    this.drawScenery(ctx, layout);
    // Weather belongs to the map, not the interface: paint it before the
    // district cards and buildings so rain never covers their labels or taps.
    this.drawWeather(ctx, dtMs);

    const view = this.viewBounds();
    const visible = (district) => {
      const rect = this.districtArea(district);
      return rect.x + rect.w > view.x && rect.x < view.x + view.w && rect.y + rect.h > view.y && rect.y < view.y + view.h;
    };

    for (const district of DISTRICTS) {
      if (this.state.districts[district.id]?.unlocked && visible(district)) this.drawDistrict(ctx, district, true);
    }
    this.drawSupplyRoutes(ctx);
    for (const district of DISTRICTS) {
      if (!this.state.districts[district.id]?.unlocked && visible(district)) this.drawDistrict(ctx, district, false);
    }
    this.drawPeople(ctx, dtMs);
    this.drawZoneFog(ctx, layout);
    this.drawDiscoveries(ctx, layout);
    this.drawScavengers(ctx, layout);
    this.drawMapEvents(ctx, layout);
    this.drawMonument(ctx);
    this.drawSecret(ctx);
    this.drawVan(ctx);
    this.drawLandmark(ctx, layout);
    this.drawLandmarkTip(ctx, layout);
    this.drawParticles(ctx);

    ctx.restore();
    // The locked environment tint stays in screen space so it covers the city
    // without changing the camera or a single gameplay timer.
    this.drawEnvironmentOverlay(ctx);
  }

  drawGround(ctx, layout) {
    const biome = layout?.biome;
    const world = layout?.world ?? this.world ?? WORLD;
    const base = layout?.ocean
      ? biome?.waterDeep ?? '#0d3a4a'
      : layout?.space
        ? '#05060d'
        : biome?.ground?.[0] ?? '#11161f';
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, world.w, world.h);
    if (layout?.space) {
      // Orbital void: deterministic star field, no animation cost.
      ctx.save();
      for (let index = 0; index < 190; index += 1) {
        const x = (index * 7919) % world.w;
        const y = (index * 104729) % world.h;
        ctx.globalAlpha = 0.18 + ((index * 37) % 50) / 160;
        ctx.fillStyle = index % 7 === 0 ? '#9fd8ff' : '#e8f2ff';
        ctx.fillRect(x, y, index % 5 === 0 ? 2 : 1.4, index % 5 === 0 ? 2 : 1.4);
      }
      ctx.restore();
    }
    // The city's own accent washes the ground, then its grass greens it.
    ctx.save();
    ctx.globalAlpha = 0.06;
    ctx.fillStyle = biome?.accent ?? '#62c98a';
    ctx.fillRect(0, 0, world.w, world.h);
    if (!layout?.ocean && !layout?.space) {
      ctx.globalAlpha = 0.1;
      ctx.fillStyle = biome?.grass ?? '#2f6b45';
      ctx.fillRect(0, 0, world.w, world.h);
    }
    ctx.restore();
    for (const patch of layout?.groundPatches ?? []) {
      ctx.save();
      ctx.globalAlpha = patch.alpha;
      ctx.fillStyle = patch.light ? biome?.ground?.[1] ?? '#3a6f4a' : '#0d1a13';
      ctx.beginPath();
      ctx.ellipse(patch.x, patch.y, patch.rx, patch.ry, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  /**
   * Islands, mesas, orbital platforms and the central plaza. Land is drawn
   * before water so a canal can cut into it and an ocean can surround it.
   */
  drawLand(ctx, layout) {
    const biome = layout?.biome;
    const world = layout?.world ?? this.world ?? WORLD;
    for (const land of layout?.land ?? []) {
      if (land.shape === 'mesa') {
        const cliff = Math.max(16, land.h * 0.08);
        ctx.fillStyle = 'rgba(4, 6, 9, 0.42)';
        roundRect(ctx, land.x + 10, land.y + cliff + 16, land.w, land.h, land.rx ?? 60);
        ctx.fill();
        const face = ctx.createLinearGradient(0, land.y, 0, land.y + land.h);
        face.addColorStop(0, biome?.ground?.[1] ?? '#3a3630');
        face.addColorStop(0.09, biome?.grass ?? '#6b4a2c');
        face.addColorStop(1, biome?.ground?.[0] ?? '#1d120c');
        ctx.fillStyle = face;
        roundRect(ctx, land.x, land.y, land.w, land.h, land.rx ?? 60);
        ctx.fill();
        // Strata bands make the elevation legible at any zoom.
        ctx.save();
        ctx.globalAlpha = 0.2;
        ctx.strokeStyle = biome?.roadLine ?? 'rgba(255, 210, 150, 0.4)';
        ctx.lineWidth = 3;
        for (let band = 1; band < 5; band += 1) {
          const y = land.y + (land.h * band) / 5;
          ctx.beginPath();
          ctx.moveTo(land.x + 26, y);
          ctx.lineTo(land.x + land.w - 26, y);
          ctx.stroke();
        }
        ctx.restore();
        ctx.strokeStyle = `${biome?.accent ?? '#e08a4f'}55`;
        ctx.lineWidth = 2;
        roundRect(ctx, land.x + 2, land.y + 2, land.w - 4, land.h - 4, land.rx ?? 60);
        ctx.stroke();
        continue;
      }
      if (land.shape === 'platform') {
        ctx.fillStyle = 'rgba(4, 7, 12, 0.5)';
        roundRect(ctx, land.x + 8, land.y + 10, land.w, land.h, land.rx ?? 46);
        ctx.fill();
        const deck = ctx.createLinearGradient(land.x, land.y, land.x + land.w, land.y + land.h);
        deck.addColorStop(0, '#1b2434');
        deck.addColorStop(1, '#0c111c');
        ctx.fillStyle = deck;
        roundRect(ctx, land.x, land.y, land.w, land.h, land.rx ?? 46);
        ctx.fill();
        ctx.strokeStyle = `${biome?.accent ?? '#8fb8ff'}cc`;
        ctx.lineWidth = 2.5;
        roundRect(ctx, land.x + 3, land.y + 3, land.w - 6, land.h - 6, land.rx ?? 46);
        ctx.stroke();
        ctx.fillStyle = 'rgba(140, 200, 255, 0.14)';
        for (let plate = 0; plate < 4; plate += 1) {
          ctx.fillRect(land.x + 18, land.y + 18 + plate * 22, land.w - 36, 2);
        }
        ctx.fillStyle = biome?.accent ?? '#8fb8ff';
        for (const corner of [[land.x + 12, land.y + 12], [land.x + land.w - 12, land.y + 12], [land.x + 12, land.y + land.h - 12], [land.x + land.w - 12, land.y + land.h - 12]]) {
          ctx.beginPath();
          ctx.arc(corner[0], corner[1], 3.4, 0, Math.PI * 2);
          ctx.fill();
        }
        continue;
      }
      if (land.shape === 'disc') {
        ctx.fillStyle = biome?.ground?.[1] ?? '#1b242f';
        ctx.beginPath();
        ctx.ellipse(land.x + land.w / 2, land.y + land.h / 2, land.w / 2, land.h / 2, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = `${biome?.accent ?? '#f4b942'}88`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.ellipse(land.x + land.w / 2, land.y + land.h / 2, land.w / 2 - 6, land.h / 2 - 6, 0, 0, Math.PI * 2);
        ctx.stroke();
        continue;
      }
      // Island: a sand shelf, then the city's own green or rock plateau.
      const rx = land.rx ?? 100;
      ctx.fillStyle = 'rgba(4, 8, 10, 0.42)';
      roundRect(ctx, land.x + 8, land.y + 16, land.w, land.h, rx);
      ctx.fill();
      ctx.fillStyle = biome?.roadLine ?? 'rgba(240, 226, 180, 0.4)';
      roundRect(ctx, land.x, land.y, land.w, land.h, rx);
      ctx.fill();
      ctx.fillStyle = biome?.ground?.[1] ?? '#1b242f';
      roundRect(ctx, land.x + 18, land.y + 18, land.w - 36, land.h - 36, Math.max(20, rx - 14));
      ctx.fill();
      ctx.save();
      ctx.globalAlpha = 0.22;
      ctx.strokeStyle = biome?.grass ?? '#2a7a4a';
      ctx.lineWidth = 10;
      roundRect(ctx, land.x + 20, land.y + 20, land.w - 40, land.h - 40, Math.max(20, rx - 16));
      ctx.stroke();
      ctx.restore();
    }
    if (layout?.space) {
      ctx.save();
      ctx.globalAlpha = 0.3;
      ctx.strokeStyle = biome?.accent ?? '#8fb8ff';
      ctx.lineWidth = 1;
      ctx.setLineDash([8, 22]);
      ctx.strokeRect(20, 20, world.w - 40, world.h - 40);
      ctx.setLineDash([]);
      ctx.restore();
    }
  }

  /** Rivers, harbors, canals and lakes: each city's own animated water. */
  drawWater(ctx, layout) {
    const biome = layout?.biome;
    const features = layout?.water ?? [];
    const tracePath = (points, width) => {
      if (!points?.length) return;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let index = 1; index < points.length; index += 1) ctx.lineTo(points[index].x, points[index].y);
      ctx.strokeStyle = biome?.waterDeep ?? '#0d3a4a';
      ctx.lineWidth = width;
      ctx.stroke();
      ctx.strokeStyle = biome?.water ?? '#1d5f78';
      ctx.lineWidth = Math.max(6, width - 14);
      ctx.stroke();
      ctx.strokeStyle = `rgba(240, 250, 255, ${0.16 + Math.sin(this.time * 0.8) * 0.05})`;
      ctx.lineWidth = 2.4;
      ctx.setLineDash([18, 34]);
      ctx.lineDashOffset = -(this.time * 26) % 52;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    };
    for (const path of layout?.waterPaths ?? []) tracePath(path.points, path.width ?? 120);
    for (const canal of layout?.canals ?? []) tracePath(canal.points, 36);
    for (const [index, ring] of (layout?.waterRings ?? []).entries()) {
      ctx.save();
      ctx.strokeStyle = biome?.waterDeep ?? '#0d3a4a';
      ctx.lineWidth = ring.width ?? 30;
      ctx.beginPath();
      ctx.ellipse(ring.x, ring.y, ring.rx, ring.ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = biome?.water ?? '#1d5f78';
      ctx.lineWidth = Math.max(8, (ring.width ?? 30) - 10);
      ctx.stroke();
      ctx.strokeStyle = `rgba(255,255,255,${0.2 + Math.sin(this.time + index) * 0.06})`;
      ctx.lineWidth = 1.6;
      ctx.setLineDash([12, 26]);
      ctx.lineDashOffset = -(this.time * 20) % 38;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }
    if (!features.length) return;
    for (const [index, feature] of features.entries()) {
      if (feature.shape === 'lake') {
        const rx = feature.w / 2;
        const ry = feature.h / 2;
        const cx = feature.x + rx;
        const cy = feature.y + ry;
        ctx.fillStyle = biome?.waterDeep ?? '#0d3a4a';
        ctx.beginPath();
        ctx.ellipse(cx, cy + 2, rx, ry, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = biome?.water ?? '#1d5f78';
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx - 5, ry - 5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = `rgba(240, 250, 255, ${0.16 + Math.sin(this.time * 0.9 + index) * 0.06})`;
        ctx.lineWidth = 2;
        ctx.beginPath();
        ctx.ellipse(cx, cy, rx * 0.6, ry * 0.6, 0, 0, Math.PI * 2);
        ctx.stroke();
        continue;
      }
      ctx.fillStyle = biome?.waterDeep ?? '#0d3a4a';
      roundRect(ctx, feature.x, feature.y, feature.w, feature.h, 18);
      ctx.fill();
      ctx.fillStyle = biome?.water ?? '#1d5f78';
      roundRect(ctx, feature.x + 3, feature.y + 3, feature.w - 6, feature.h - 6, 16);
      ctx.fill();
      if (feature.shape === 'river') {
        ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
        ctx.lineWidth = 2;
        for (let flow = 0; flow < 6; flow += 1) {
          const phase = this.time * 0.4 + flow;
          const horizontal = feature.w > feature.h;
          ctx.beginPath();
          if (horizontal) {
            const x = feature.x + ((phase * 60) % feature.w);
            ctx.moveTo(x, feature.y + 6);
            ctx.lineTo(x + 16, feature.y + feature.h - 6);
          } else {
            const y = feature.y + ((phase * 60) % feature.h);
            ctx.moveTo(feature.x + 6, y);
            ctx.lineTo(feature.x + feature.w - 6, y + 14);
          }
          ctx.stroke();
        }
      } else if (feature.shape === 'harbor') {
        ctx.strokeStyle = 'rgba(240, 250, 255, 0.24)';
        ctx.lineWidth = 3;
        let x = feature.x + 14;
        for (let dock = 0; dock < 6 && x < feature.x + feature.w - 14; dock += 1) {
          ctx.beginPath();
          ctx.moveTo(x, feature.y + feature.h - 8);
          ctx.lineTo(x, feature.y + feature.h - 26);
          ctx.stroke();
          x += 24;
        }
      }
    }
  }

  /** The bridges over a river: a lit deck at every crossing road. */
  drawBridges(ctx, layout) {
    const bridges = layout?.bridges ?? [];
    if (!bridges.length) return;
    for (const bridge of bridges) {
      // A bridge unlocks with the far shore: until then it is a dashed plan.
      const open = !bridge.gates || bridge.gates.every((id) => this.state?.districts?.[id]?.unlocked);
      ctx.save();
      ctx.globalAlpha = open ? 1 : 0.44;
      ctx.fillStyle = 'rgba(22, 28, 36, 0.96)';
      roundRect(ctx, bridge.x, bridge.y, bridge.w, bridge.h, 6);
      ctx.fill();
      if (!open) {
        ctx.strokeStyle = layout?.biome?.accent ?? '#f5c451';
        ctx.lineWidth = 2;
        ctx.setLineDash([10, 10]);
        roundRect(ctx, bridge.x + 2, bridge.y + 2, bridge.w - 4, bridge.h - 4, 5);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.restore();
        continue;
      }
      ctx.fillStyle = layout?.biome?.roadLine ?? 'rgba(244, 185, 66, 0.35)';
      const horizontal = bridge.w > bridge.h;
      for (let step = 10; step < (horizontal ? bridge.w : bridge.h) - 8; step += 16) {
        if (horizontal) ctx.fillRect(bridge.x + step, bridge.y + bridge.h / 2 - 2, 8, 4);
        else ctx.fillRect(bridge.x + bridge.w / 2 - 2, bridge.y + step, 4, 8);
      }
      ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
      ctx.lineWidth = 2;
      ctx.strokeRect(bridge.x + 1, bridge.y + 1, bridge.w - 2, bridge.h - 2);
      ctx.restore();
    }
  }

  /** Animated ferries on an island city's sea lanes. */
  drawFerries(ctx, layout) {
    const zones = this.zoneState();
    for (const [index, ferry] of (layout?.ferries ?? []).entries()) {
      if (ferry.zone !== undefined && zones[ferry.zone] && !zones[ferry.zone].unlocked) continue;
      const points = ferry.points ?? [ferry.from, ferry.to];
      ctx.save();
      ctx.strokeStyle = `${ferry.color ?? '#6fd8f5'}55`;
      ctx.lineWidth = 2;
      ctx.setLineDash([12, 16]);
      ctx.lineDashOffset = -(this.time * 14) % 28;
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let step = 1; step < points.length; step += 1) ctx.lineTo(points[step].x, points[step].y);
      ctx.stroke();
      ctx.setLineDash([]);
      const t = (this.time * (ferry.speed ?? 0.014) + index * 0.37) % 1;
      const at = pointAlong(points, t);
      const ahead = pointAlong(points, Math.min(1, t + 0.01));
      ctx.translate(at.x, at.y);
      ctx.rotate(Math.atan2(ahead.y - at.y, ahead.x - at.x));
      ctx.fillStyle = 'rgba(4, 8, 12, 0.42)';
      ctx.beginPath();
      ctx.ellipse(0, 7, 20, 6, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#f2f6fb';
      ctx.beginPath();
      ctx.moveTo(17, 0);
      ctx.lineTo(-10, -9);
      ctx.lineTo(-10, 9);
      ctx.closePath();
      ctx.fill();
      ctx.fillStyle = ferry.color ?? '#6fd8f5';
      ctx.fillRect(-7, -5, 10, 10);
      ctx.restore();
    }
  }

  /** Cargo barges sliding along the delta's river and canals. */
  drawBarges(ctx, layout) {
    for (const [index, barge] of (layout?.barges ?? []).entries()) {
      const points = barge.points ?? [];
      if (points.length < 2) continue;
      const t = (this.time * (barge.speed ?? 0.012) + index * 0.31) % 1;
      const at = pointAlong(points, t);
      const ahead = pointAlong(points, Math.min(1, t + 0.01));
      ctx.save();
      ctx.translate(at.x, at.y);
      ctx.rotate(Math.atan2(ahead.y - at.y, ahead.x - at.x));
      ctx.fillStyle = 'rgba(4, 8, 10, 0.4)';
      ctx.beginPath();
      ctx.ellipse(0, 8, 27, 8, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = barge.color ?? '#d9a06b';
      roundRect(ctx, -22, -10, 44, 20, 5);
      ctx.fill();
      ctx.fillStyle = 'rgba(20, 26, 32, 0.8)';
      roundRect(ctx, -14, -6, 20, 12, 3);
      ctx.fill();
      ctx.fillStyle = '#f2e6c8';
      ctx.fillRect(12, -4, 7, 8);
      ctx.restore();
    }
  }

  /**
   * Transit connectors: dashed plans with a build marker, or the built line
   * carrying an animated truck, ferry or monorail between its districts.
   */
  drawTransit(ctx, layout) {
    const links = layout?.transitLinks ?? [];
    if (!links.length || !this.state) return;
    const cityId = this.cityId();
    const trace = (points) => {
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let step = 1; step < points.length; step += 1) ctx.lineTo(points[step].x, points[step].y);
    };
    for (const [index, link] of links.entries()) {
      const points = link.path ?? [];
      if (points.length < 2) continue;
      const quote = MapMechanics.transitQuote(this.state, cityId, link);
      if (quote.locked && !quote.built) continue;
      const color = link.kind === 'ferry' ? '#6fd8f5' : link.kind === 'monorail' ? '#c48bff' : '#f5c451';
      const mid = pointAlong(points, 0.5);
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      if (!quote.built) {
        ctx.globalAlpha = 0.62;
        ctx.strokeStyle = `${color}88`;
        ctx.lineWidth = 3;
        ctx.setLineDash([12, 12]);
        ctx.lineDashOffset = -(this.time * 12) % 24;
        trace(points);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.globalAlpha = 1;
        ctx.fillStyle = 'rgba(8, 12, 18, 0.94)';
        ctx.beginPath();
        ctx.arc(mid.x, mid.y, 25, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = color;
        ctx.lineWidth = 2;
        ctx.stroke();
        ctx.textAlign = 'center';
        ctx.font = '15px system-ui, sans-serif';
        ctx.fillText(link.kind === 'ferry' ? '⛴️' : link.kind === 'monorail' ? '🚝' : '🌉', mid.x, mid.y + 5);
        ctx.fillStyle = color;
        ctx.font = '700 9px system-ui, sans-serif';
        ctx.fillText(link.label.toUpperCase(), mid.x, mid.y + 40);
        ctx.fillStyle = 'rgba(255,255,255,0.78)';
        ctx.font = '600 9px system-ui, sans-serif';
        ctx.fillText(`Build ${this.money(quote.currency, quote.cost)}`, mid.x, mid.y + 54);
        ctx.textAlign = 'start';
        ctx.restore();
        continue;
      }
      // Built: a dark deck with a lit line, then the moving vehicle.
      ctx.strokeStyle = 'rgba(6, 10, 15, 0.82)';
      ctx.lineWidth = link.kind === 'monorail' ? 11 : 9;
      trace(points);
      ctx.stroke();
      ctx.strokeStyle = color;
      ctx.lineWidth = 3;
      trace(points);
      ctx.stroke();
      if (link.kind === 'monorail') {
        ctx.strokeStyle = 'rgba(255,255,255,0.6)';
        ctx.lineWidth = 1.2;
        ctx.setLineDash([4, 10]);
        ctx.lineDashOffset = -(this.time * 30) % 14;
        trace(points);
        ctx.stroke();
        ctx.setLineDash([]);
      }
      const t = (this.time * 0.055 + index * 0.31) % 1;
      const at = pointAlong(points, t);
      const ahead = pointAlong(points, Math.min(1, t + 0.01));
      ctx.translate(at.x, at.y);
      ctx.rotate(Math.atan2(ahead.y - at.y, ahead.x - at.x));
      if (link.kind === 'ferry') {
        ctx.fillStyle = 'rgba(220, 248, 255, 0.18)';
        ctx.beginPath();
        ctx.ellipse(-24, 2, 20, 5, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#f2f6fb';
        ctx.beginPath();
        ctx.moveTo(16, 0);
        ctx.lineTo(-10, -8);
        ctx.lineTo(-10, 8);
        ctx.closePath();
        ctx.fill();
        ctx.fillStyle = color;
        ctx.fillRect(-6, -4, 9, 8);
      } else if (link.kind === 'monorail') {
        ctx.fillStyle = 'rgba(196, 139, 255, 0.2)';
        ctx.beginPath();
        ctx.ellipse(0, 0, 26, 8, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = '#e8f2ff';
        roundRect(ctx, -18, -6, 20, 12, 5);
        ctx.fill();
        roundRect(ctx, 4, -6, 15, 12, 5);
        ctx.fill();
        ctx.fillStyle = color;
        ctx.fillRect(-14, -3, 8, 6);
        ctx.fillRect(7, -3, 8, 6);
      } else {
        ctx.fillStyle = 'rgba(4, 8, 12, 0.4)';
        ctx.beginPath();
        ctx.ellipse(0, 7, 15, 4, 0, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = color;
        roundRect(ctx, -13, -6, 26, 12, 3);
        ctx.fill();
        ctx.fillStyle = '#f2e6c8';
        ctx.fillRect(8, -4, 6, 5);
      }
      ctx.restore();
    }
  }

  /** Tappable treasures and expedition caches in opened territory. */
  drawDiscoveries(ctx, layout) {
    if (!this.state) return;
    const cityId = this.cityId();
    for (const node of MapMechanics.frontierNodes(layout, this.state)) {
      if (!node.unlocked) continue;
      if (MapMechanics.discoveryCollected(this.state, cityId, node.id)) continue;
      const pulse = 0.5 + Math.sin(this.time * 2.2 + node.x * 0.01) * 0.5;
      ctx.save();
      ctx.translate(node.x, node.y);
      const glow = ctx.createRadialGradient(0, 0, 4, 0, 0, 56);
      glow.addColorStop(0, node.kind === 'expedition' ? 'rgba(120, 220, 255, 0.34)' : 'rgba(245, 196, 81, 0.34)');
      glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, 56, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = node.kind === 'expedition' ? 'rgba(120, 220, 255, 0.7)' : 'rgba(245, 196, 81, 0.7)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(0, 0, 18 + pulse * 4, 0, Math.PI * 2);
      ctx.stroke();
      ctx.fillStyle = 'rgba(8, 12, 18, 0.9)';
      ctx.beginPath();
      ctx.arc(0, 0, 14, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = '14px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(node.icon, 0, 5);
      ctx.fillStyle = 'rgba(255,255,255,0.8)';
      ctx.font = '600 9px system-ui, sans-serif';
      ctx.fillText(node.kind === 'expedition' ? 'EXPEDITION' : 'TREASURE', 0, 30);
      ctx.textAlign = 'start';
      ctx.restore();
    }
  }

  /** One subtle scavenger trinket per district, only while uncollected. */
  drawScavengers(ctx, layout) {
    if (!this.state) return;
    for (const item of MapMechanics.scavengerCollectibles(layout, this.state)) {
      if (!item.unlocked || item.collected) continue;
      const pulse = 0.5 + Math.sin(this.time * 1.8 + item.x * 0.02) * 0.5;
      const isKey = item.icon === '🔑' || item.icon === '🗝️';
      ctx.save();
      ctx.translate(item.x, item.y);
      ctx.globalAlpha = 0.58 + pulse * 0.22;
      const glow = ctx.createRadialGradient(0, 0, 2, 0, 0, 32);
      glow.addColorStop(0, isKey ? 'rgba(120, 210, 255, 0.22)' : 'rgba(255, 236, 180, 0.32)');
      glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, 32, 0, Math.PI * 2);
      ctx.fill();

      if (isKey) {
        // A fenced blueprint plot: the key is an expansion lead, not loose loot.
        ctx.fillStyle = 'rgba(8, 18, 26, 0.9)';
        roundRect(ctx, -21, -10, 42, 20, 3);
        ctx.fill();
        ctx.save();
        roundRect(ctx, -21, -10, 42, 20, 3);
        ctx.clip();
        ctx.strokeStyle = 'rgba(122, 178, 220, 0.24)';
        ctx.lineWidth = 0.6;
        for (let gx = -18; gx < 20; gx += 7) {
          ctx.beginPath();
          ctx.moveTo(gx, -10);
          ctx.lineTo(gx, 10);
          ctx.stroke();
        }
        for (let gy = -8; gy < 10; gy += 7) {
          ctx.beginPath();
          ctx.moveTo(-21, gy);
          ctx.lineTo(21, gy);
          ctx.stroke();
        }
        ctx.restore();
        ctx.strokeStyle = 'rgba(245, 196, 81, 0.9)';
        ctx.lineWidth = 1.1;
        ctx.setLineDash([3, 2]);
        roundRect(ctx, -21, -10, 42, 20, 3);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(245, 196, 81, 0.95)';
        for (const [px, py] of [[-21, -10], [18.5, -10], [-21, 7.5], [18.5, 7.5]]) ctx.fillRect(px, py, 2.5, 2.5);
        ctx.font = '12px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(item.icon, 0, 4);
        ctx.textAlign = 'start';
        ctx.restore();
        continue;
      }

      ctx.fillStyle = 'rgba(10, 14, 20, 0.88)';
      ctx.beginPath();
      ctx.arc(0, 0, 11, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 226, 150, 0.7)';
      ctx.lineWidth = 1.2;
      ctx.stroke();
      ctx.font = '12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillStyle = '#ffefc9';
      ctx.fillText(item.icon, 0, 4);
      ctx.textAlign = 'start';
      ctx.restore();
    }
  }

  /** Local events spawn, expire and pulse here; a tap resolves them. */
  drawMapEvents(ctx, layout) {
    if (!this.state) return;
    const now = performance.now();
    this.mapEvents = MapMechanics.syncMapEvents(this.state, layout, Date.now());
    for (const [index, event] of this.mapEvents.entries()) {
      const total = Math.max(1, event.expiresAt - event.spawnedAt);
      const left = Math.max(0, Math.min(1, (event.expiresAt - Date.now()) / total));
      const pulse = 0.5 + Math.sin(this.time * 3 + index) * 0.5;
      ctx.save();
      ctx.translate(event.x, event.y);
      const glow = ctx.createRadialGradient(0, 0, 6, 0, 0, 64);
      glow.addColorStop(0, 'rgba(255, 120, 90, 0.32)');
      glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
      ctx.fillStyle = glow;
      ctx.beginPath();
      ctx.arc(0, 0, 64, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = 'rgba(255, 168, 120, 0.85)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, 24 + pulse * 5, 0, Math.PI * 2);
      ctx.stroke();
      // Countdown arc so an expiring event is obvious.
      ctx.strokeStyle = 'rgba(255, 236, 180, 0.9)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(0, 0, 31, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * left);
      ctx.stroke();
      ctx.fillStyle = 'rgba(10, 14, 20, 0.92)';
      ctx.beginPath();
      ctx.arc(0, 0, 17, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = '17px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(event.icon, 0, 6);
      ctx.fillStyle = '#ffd9a8';
      ctx.font = '700 9px system-ui, sans-serif';
      ctx.fillText(event.label.toUpperCase(), 0, 45);
      ctx.textAlign = 'start';
      ctx.restore();
    }
  }

  /** Shipping locks on the delta canals. */
  drawLocks(ctx, layout) {
    for (const [index, lock] of (layout?.locks ?? []).entries()) {
      ctx.save();
      ctx.fillStyle = 'rgba(24, 32, 38, 0.95)';
      roundRect(ctx, lock.x, lock.y, lock.w, lock.h, 4);
      ctx.fill();
      ctx.strokeStyle = `${layout?.biome?.accent ?? '#5cc8d8'}bb`;
      ctx.lineWidth = 2;
      for (let gate = 0; gate < 2; gate += 1) {
        const y = lock.y + 8 + gate * (lock.h - 16);
        ctx.beginPath();
        ctx.moveTo(lock.x + 3, y);
        ctx.lineTo(lock.x + lock.w - 3, y);
        ctx.stroke();
      }
      ctx.fillStyle = `rgba(140, 240, 255, ${0.25 + Math.sin(this.time * 2 + index) * 0.18})`;
      ctx.fillRect(lock.x + lock.w / 2 - 2, lock.y + 6, 4, lock.h - 12);
      ctx.restore();
    }
  }

  /**
   * Fog of war over expansion zones that are still locked. The cloud bank
   * covers the whole territory (ring or island regions) and names the next
   * district that opens it.
   */
  drawZoneFog(ctx, layout) {
    const zones = this.zoneState();
    const currency = this.city?.currency ?? 'cash';
    for (const zone of zones) {
      if (zone.unlocked) continue;
      const lockedInZone = (zone.districts ?? []).filter((id) => !this.state?.districts?.[id]?.unlocked);
      const districtName = DISTRICT_BY_ID[lockedInZone[0]]?.name ?? zone.label;
      ctx.save();
      ctx.fillStyle = 'rgba(72, 84, 102, 0.52)';
      if (zone.ring) {
        ctx.beginPath();
        ctx.arc(zone.ring.x, zone.ring.y, zone.ring.r1, 0, Math.PI * 2);
        ctx.arc(zone.ring.x, zone.ring.y, zone.ring.r0, 0, Math.PI * 2, true);
        ctx.fill();
      } else {
        for (const region of zone.regions ?? []) {
          roundRect(ctx, region.x, region.y, region.w, region.h, 90);
          ctx.fill();
        }
      }
      // Drifting cloud puffs give the fog depth without hiding its edge.
      ctx.save();
      ctx.beginPath();
      if (zone.ring) {
        ctx.arc(zone.ring.x, zone.ring.y, zone.ring.r1, 0, Math.PI * 2);
        ctx.arc(zone.ring.x, zone.ring.y, zone.ring.r0, 0, Math.PI * 2, true);
      } else {
        for (const region of zone.regions ?? []) roundRect(ctx, region.x, region.y, region.w, region.h, 90);
      }
      ctx.clip();
      for (let puff = 0; puff < 18; puff += 1) {
        const phase = this.time * 0.05 + puff * 1.7;
        const px = (zone.regions?.[0]?.x ?? zone.ring.x - zone.ring.r1) + ((phase * 90) % (zone.regions?.[0]?.w ?? zone.ring.r1 * 2));
        const py = (zone.regions?.[0]?.y ?? zone.ring.y - zone.ring.r1) + ((puff * 167) % (zone.regions?.[0]?.h ?? zone.ring.r1 * 2));
        ctx.fillStyle = `rgba(190, 204, 220, ${0.05 + (puff % 3) * 0.02})`;
        ctx.beginPath();
        ctx.ellipse(px, py, 130 + (puff % 4) * 34, 54 + (puff % 3) * 22, 0, 0, Math.PI * 2);
        ctx.fill();
      }
      ctx.restore();
      const label = zone.ring
        ? { x: zone.ring.x, y: zone.ring.y + (zone.ring.r0 + zone.ring.r1) / 2 }
        : zone.regions?.[0]
          ? { x: zone.regions[0].x + zone.regions[0].w / 2, y: zone.regions[0].y + zone.regions[0].h / 2 }
          : { x: 0, y: 0 };
      ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(9, 13, 20, 0.86)';
      roundRect(ctx, label.x - 150, label.y - 46, 300, 92, 14);
      ctx.fill();
      ctx.strokeStyle = `${layout?.biome?.accent ?? '#f5c451'}aa`;
      ctx.lineWidth = 2;
      roundRect(ctx, label.x - 150, label.y - 46, 300, 92, 14);
      ctx.stroke();
      ctx.fillStyle = layout?.biome?.accent ?? '#f5c451';
      ctx.font = '700 14px system-ui, sans-serif';
      ctx.fillText(`🔒 ${zone.label}`.toUpperCase(), label.x, label.y - 18);
      ctx.fillStyle = 'rgba(255,255,255,0.82)';
      ctx.font = '600 12px system-ui, sans-serif';
      ctx.fillText(`Unlock ${districtName}`, label.x, label.y + 5);
      ctx.fillStyle = 'rgba(255,255,255,0.5)';
      ctx.font = '500 10px system-ui, sans-serif';
      ctx.fillText(zone.unlockCost > 0 ? `Survey estimate ${this.money(currency, zone.unlockCost)}` : 'Surveyed territory', label.x, label.y + 26);
      ctx.textAlign = 'start';
      ctx.restore();
    }
  }

  /** Each city's own foliage grows in its open blocks between roads. */
  drawScenery(ctx, layout) {
    const palette = layout?.biome?.foliage ?? { trunk: '#3b2d21', dark: '#1d3728', mid: '#264734', light: '#315840' };
    for (const item of layout?.scenery ?? []) {
      if (item.kind === 'shard') {
        ctx.save();
        ctx.translate(item.x, item.y);
        ctx.fillStyle = `${layout?.biome?.accent ?? '#8fb8ff'}33`;
        ctx.beginPath();
        ctx.moveTo(0, -item.r * 2.4);
        ctx.lineTo(item.r, item.r);
        ctx.lineTo(-item.r, item.r);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = `${layout?.biome?.accent ?? '#8fb8ff'}99`;
        ctx.lineWidth = 1;
        ctx.stroke();
        ctx.restore();
        continue;
      }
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

  /** Roads, roundabouts, diagonals and ring arcs of the generated network. */
  drawRoads(ctx, layout) {
    const biome = layout?.biome;
    const surface = biome?.road ?? '#1c222c';
    const line = biome?.roadLine ?? 'rgba(244, 185, 66, 0.35)';
    for (const road of layout?.roads ?? []) {
      ctx.fillStyle = surface;
      ctx.fillRect(road.x, road.y, road.w, road.h);
      ctx.fillStyle = line;
      if (road.w > road.h) {
        for (let x = road.x; x < road.x + road.w; x += 46) ctx.fillRect(x, road.y + road.h / 2 - 2, 24, 4);
      } else {
        for (let y = road.y; y < road.y + road.h; y += 46) ctx.fillRect(road.x + road.w / 2 - 2, y, 4, 24);
      }
      ctx.strokeStyle = 'rgba(255,255,255,0.08)';
      ctx.lineWidth = 2;
      ctx.strokeRect(road.x + 1, road.y + 1, road.w - 2, road.h - 2);
    }
    for (const ring of layout?.ringRoads ?? []) {
      ctx.save();
      ctx.strokeStyle = surface;
      ctx.lineWidth = 26;
      ctx.beginPath();
      ctx.ellipse(ring.x, ring.y, ring.rx, ring.ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = line;
      ctx.lineWidth = 2;
      ctx.setLineDash([18, 16]);
      ctx.lineDashOffset = -(this.time * 18) % 34;
      ctx.beginPath();
      ctx.ellipse(ring.x, ring.y, ring.rx, ring.ry, 0, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }
    for (const diagonal of layout?.diagonals ?? []) {
      const dx = diagonal.x2 - diagonal.x;
      const dy = diagonal.y2 - diagonal.y;
      const length = Math.max(1, Math.hypot(dx, dy));
      ctx.save();
      ctx.translate(diagonal.x, diagonal.y);
      ctx.rotate(Math.atan2(dy, dx));
      ctx.fillStyle = surface;
      roundRect(ctx, 0, -diagonal.w / 2, length, diagonal.w, 10);
      ctx.fill();
      ctx.fillStyle = line;
      for (let x = 20; x < length - 14; x += 44) ctx.fillRect(x, -2, 24, 4);
      ctx.restore();
    }
    for (const ring of layout?.roundabouts ?? []) {
      ctx.fillStyle = surface;
      ctx.beginPath();
      ctx.arc(ring.x, ring.y, ring.r, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = biome?.grass ?? '#25452f';
      ctx.beginPath();
      ctx.arc(ring.x, ring.y, ring.island ?? ring.r * 0.45, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = line;
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(ring.x, ring.y, (ring.r + (ring.island ?? ring.r * 0.45)) / 2, 0, Math.PI * 2);
      ctx.stroke();
    }
    // Highway switchbacks, radial transit spokes, docking arms and rail lines.
    const trace = (points, width, dash = null) => {
      if (!points?.length) return;
      ctx.save();
      ctx.lineCap = 'round';
      ctx.lineJoin = 'round';
      ctx.beginPath();
      ctx.moveTo(points[0].x, points[0].y);
      for (let index = 1; index < points.length; index += 1) ctx.lineTo(points[index].x, points[index].y);
      ctx.strokeStyle = 'rgba(3, 5, 8, 0.55)';
      ctx.lineWidth = width + 8;
      ctx.stroke();
      ctx.strokeStyle = surface;
      ctx.lineWidth = width;
      ctx.stroke();
      ctx.strokeStyle = line;
      ctx.lineWidth = 2;
      ctx.setLineDash(dash ?? [26, 22]);
      ctx.lineDashOffset = -(this.time * 22) % 48;
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    };
    for (const path of layout?.paths ?? []) trace(path.points, path.width ?? 42);
    for (const connector of layout?.connectors ?? []) trace(connector.points, connector.width ?? 24, [10, 12]);
    for (const rail of layout?.railPaths ?? []) {
      ctx.save();
      ctx.lineCap = 'round';
      ctx.strokeStyle = 'rgba(10, 14, 20, 0.85)';
      ctx.lineWidth = rail.width ?? 20;
      ctx.beginPath();
      ctx.moveTo(rail.points[0].x, rail.points[0].y);
      for (let index = 1; index < rail.points.length; index += 1) ctx.lineTo(rail.points[index].x, rail.points[index].y);
      ctx.stroke();
      ctx.strokeStyle = line;
      ctx.lineWidth = 3;
      ctx.setLineDash([14, 16]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.restore();
    }
    for (const spoke of layout?.spokes ?? []) trace([{ x: spoke.x1, y: spoke.y1 }, { x: spoke.x2, y: spoke.y2 }], 16, [8, 18]);
    this.drawBridges(ctx, layout);
  }

  drawParks(ctx, layout) {
    const foliage = layout?.biome?.foliage;
    for (const park of layout?.parks ?? []) {
      ctx.fillStyle = foliage?.dark ?? '#1d3527';
      roundRect(ctx, park.x, park.y, park.w, park.h, park.rx ?? 16);
      ctx.fill();
      ctx.fillStyle = foliage?.mid ?? '#25452f';
      for (const [index, tree] of (park.trees ?? []).entries()) {
        ctx.beginPath();
        ctx.arc(tree.x, tree.y, tree.r, 0, Math.PI * 2);
        ctx.fill();
        if (index % 2 === 0) {
          ctx.fillStyle = foliage?.light ?? '#315840';
          ctx.beginPath();
          ctx.arc(tree.x - tree.r * 0.4, tree.y - tree.r * 0.4, tree.r * 0.5, 0, Math.PI * 2);
          ctx.fill();
          ctx.fillStyle = foliage?.mid ?? '#25452f';
        }
      }
    }
  }

  /** Bottom-left civic hub: a fenced blueprint tile with the terrain bonus. */
  drawDistrictHub(ctx, district, hub, detail) {
    const trait = MapMechanics.districtTerrainForCityId(this.cityId(), district.id);
    const theme = district.theme;
    const connected = MapMechanics.districtConnected(this.state, this.cityId(), district.id);
    const managerTier = Math.max(0, Number(this.state?.world?.cities?.[this.cityId()]?.manager?.tier) || 0);
    ctx.save();

    ctx.fillStyle = 'rgba(7, 12, 19, 0.94)';
    roundRect(ctx, hub.x, hub.y, hub.w, hub.h, 8);
    ctx.fill();

    // Blueprint grid inside the fenced plot.
    ctx.save();
    roundRect(ctx, hub.x + 2, hub.y + 2, hub.w - 4, hub.h - 4, 7);
    ctx.clip();
    ctx.strokeStyle = 'rgba(122, 178, 220, 0.16)';
    ctx.lineWidth = 0.7;
    for (let gx = hub.x + 8; gx < hub.x + hub.w - 4; gx += 10) {
      ctx.beginPath();
      ctx.moveTo(gx, hub.y + 4);
      ctx.lineTo(gx, hub.y + hub.h - 4);
      ctx.stroke();
    }
    for (let gy = hub.y + 8; gy < hub.y + hub.h - 4; gy += 10) {
      ctx.beginPath();
      ctx.moveTo(hub.x + 4, gy);
      ctx.lineTo(hub.x + hub.w - 4, gy);
      ctx.stroke();
    }
    ctx.restore();

    // Fence posts and dashed rails make this read as a surveyed plot.
    ctx.strokeStyle = 'rgba(245, 196, 81, 0.7)';
    ctx.lineWidth = 1.2;
    ctx.setLineDash([4, 3]);
    roundRect(ctx, hub.x + 2, hub.y + 2, hub.w - 4, hub.h - 4, 7);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(245, 196, 81, 0.9)';
    for (const [px, py] of [[hub.x + 3, hub.y + 3], [hub.x + hub.w - 5, hub.y + 3], [hub.x + 3, hub.y + hub.h - 5], [hub.x + hub.w - 5, hub.y + hub.h - 5]]) {
      ctx.fillRect(px, py, 2.5, 2.5);
    }

    ctx.font = '19px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(trait.icon, hub.x + hub.w / 2, hub.y + hub.h * 0.36);

    if (detail > 0.06) {
      ctx.save();
      ctx.globalAlpha = Math.min(1, detail);
      const label = fitCanvasText(ctx, trait.label.toUpperCase(), hub.w - 12, 8.5, 5.8, '800');
      ctx.fillStyle = theme.accent;
      ctx.fillText(label.label, hub.x + hub.w / 2, hub.y + hub.h - 8);
      ctx.textAlign = 'start';
      ctx.textBaseline = 'alphabetic';
      if (connected) {
        ctx.font = '9px system-ui, sans-serif';
        ctx.fillStyle = '#ffe2a1';
        ctx.fillText('🔗', hub.x + hub.w - 15, hub.y + 13);
      }
      ctx.restore();
    }
    if (detail > 0.28) {
      ctx.save();
      ctx.globalAlpha = Math.min(1, detail);
      ctx.font = '700 6px system-ui, sans-serif';
      ctx.fillStyle = 'rgba(255, 255, 255, 0.48)';
      ctx.textAlign = 'center';
      ctx.fillText('DISTRICT HUB', hub.x + hub.w / 2, hub.y + 11);
      if (managerTier > 0) {
        ctx.fillStyle = '#f5c451';
        ctx.fillText(`👔 T${managerTier}`, hub.x + hub.w / 2, hub.y + hub.h - 19);
      }
      ctx.textAlign = 'start';
      ctx.restore();
    }
    ctx.restore();
  }

  drawDistrict(ctx, district, unlocked) {
    const { theme } = district;
    const rect = this.districtArea(district);
    const detail = this.detailAlpha();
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
    ctx.save();
    ctx.globalAlpha = Math.min(1, 0.25 + detail * 0.75);
    ctx.font = '600 12px system-ui, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.55)';
    const label = unlocked ? `${unlockedCount}/${count} open` : `${count} businesses`;
    const width = ctx.measureText(label).width;
    ctx.fillText(label, rect.x + rect.w - width - 26, rect.y + 30);
    ctx.restore();

    if (!unlocked) {
      this.drawLockedDistrict(ctx, district);
      ctx.restore();
      return;
    }

    const hub = districtHubRect(district, this.layout);
    if (hub) this.drawDistrictHub(ctx, district, hub, detail);

    const rects = buildingRects(district, this.layout);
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

        if (detail > 0.06) {
          ctx.save();
          ctx.globalAlpha = Math.min(1, detail * 1.15);
          const closedLabel = fitCanvasText(ctx, shortBusinessName(closedDef), buildingRect.w - 16, 10, 6.4, '700');
          ctx.fillStyle = 'rgba(255,255,255,0.82)';
          ctx.fillText(closedLabel.label, buildingRect.x + buildingRect.w / 2, buildingRect.y + buildingRect.h / 2 + 22);
          ctx.fillStyle = founded ? '#f5c451' : '#8ef0b6';
          ctx.font = '700 9px system-ui, sans-serif';
          ctx.fillText(founded ? this.money(district.currency, closedDef?.unlockCost ?? 0) : 'FOUNDING CHOICE', buildingRect.x + buildingRect.w / 2, buildingRect.y + buildingRect.h / 2 + 36);
          ctx.textAlign = 'start';
          ctx.restore();
        }

        if (selected || hovered) {
          ctx.strokeStyle = selected ? '#f5c451' : 'rgba(245,196,81,0.6)';
          ctx.lineWidth = selected ? 3 : 2;
          roundRect(ctx, buildingRect.x - 2, buildingRect.y - 2, buildingRect.w + 4, buildingRect.h + 4, 12);
          ctx.stroke();
        }
        return;
      }

      const definition = BUSINESS_BY_ID[id];
      const crisis = crisisOf(business);
      const active = crisis === 'normal' && Number(business?.level) > 0;

      // Mini-building illustration: each template gets its own silhouette.
      const bodyH = buildingRect.h * 0.72;
      const bodyY = buildingRect.y + buildingRect.h - bodyH;
      const color = crisis === 'destroyed' ? '#2b2522' : crisis === 'foreclosed' ? '#4b4336' : definition?.color ?? '#7f8ea3';
      drawMiniBuildingArt(ctx, buildingRect, definition, {
        bodyY,
        bodyH,
        color,
        detail,
        active,
        time: this.time,
        index,
        crisis,
        roofColor: this.layout?.biome?.roof ?? 'rgba(255,255,255,0.18)',
        goldTrim: this.goldTrim(),
      });
      drawLevelProgress(ctx, buildingRect, business, detail);

      // VP badge (permanent, business-specific progression)
      const vpLevel = business?.vp?.level ?? 0;
      if (vpLevel > 0 && detail > 0.18) {
        ctx.save();
        ctx.globalAlpha = Math.min(1, detail);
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
        ctx.restore();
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

      // Nameplate: short titles fit narrow tiles; semantic zoom fades the text
      // and its backing plate until only the building silhouette remains.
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
      if (detail > 0.06) {
        ctx.save();
        ctx.globalAlpha = Math.min(1, detail * 1.15);
        ctx.fillStyle = landmark ? 'rgba(36, 27, 8, 0.92)' : 'rgba(0,0,0,0.55)';
        roundRect(ctx, buildingRect.x + 6, bodyY + bodyH - 19, buildingRect.w - 12, 15, 4);
        ctx.fill();
        if (landmark) {
          ctx.strokeStyle = 'rgba(245, 196, 81, 0.85)';
          ctx.lineWidth = 1;
          roundRect(ctx, buildingRect.x + 6, bodyY + bodyH - 19, buildingRect.w - 12, 15, 4);
          ctx.stroke();
        }
        const plate = customName || shortBusinessName(BUSINESS_BY_ID[id]);
        const label = fitCanvasText(ctx, landmark ? `★ ${plate}` : plate, buildingRect.w - 18, 9, 6.2, '700');
        ctx.fillStyle = landmark ? '#f5c451' : 'rgba(255,255,255,0.9)';
        ctx.textAlign = 'center';
        ctx.fillText(label.label, plateCenter, bodyY + bodyH - 11.5);
        ctx.textAlign = 'start';
        ctx.restore();
      }

      // Owned badge (crisis badges take this corner when the building is in trouble)
      if (business?.owned && crisis === 'normal' && detail > 0.18) {
        ctx.save();
        ctx.globalAlpha = Math.min(1, detail);
        ctx.fillStyle = 'rgba(6, 9, 14, 0.72)';
        roundRect(ctx, buildingRect.x + buildingRect.w - 26, buildingRect.y + 6, 20, 18, 9);
        ctx.fill();
        ctx.fillStyle = '#f5c451';
        ctx.font = '700 12px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText('★', buildingRect.x + buildingRect.w - 16, buildingRect.y + 16);
        ctx.textAlign = 'start';
        ctx.restore();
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
    const rect = this.districtArea(district);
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
    const world = this.layout?.world ?? this.world ?? WORLD;
    const infos = supplyRoutesForCity(this.state, this.city.id);
    for (const info of infos) {
      const outgoing = info.route.from === this.city.id;
      const endpoint = businessPoint(outgoing ? info.supplierBusinessId : info.consumerBusinessId);
      if (!endpoint) continue;
      const hash = routeHash(`${info.route.id}:${this.city.id}`);
      const edge = hash % 4;
      const margin = 34;
      const gate = edge === 0
        ? { x: margin, y: Math.max(margin, Math.min(world.h - margin, endpoint.y)) }
        : edge === 1
          ? { x: world.w - margin, y: Math.max(margin, Math.min(world.h - margin, endpoint.y)) }
          : edge === 2
            ? { x: Math.max(margin, Math.min(world.w - margin, endpoint.x)), y: margin }
            : { x: Math.max(margin, Math.min(world.w - margin, endpoint.x)), y: world.h - margin };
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

  drawTraffic(ctx, dtMs, layout) {
    const speedFactor = (dtMs / 1000) * 40;
    const colors = layout?.biome?.cars ?? ['#e0574f', '#f5c451', '#6fd8f5', '#9fb0c9', '#62c98a', '#c58bf0'];
    // Ring roads, spokes and switchbacks are polylines: cars follow those.
    const paths = layout?.trafficPaths ?? [];
    if (paths.length) {
      for (const car of this.cars) {
        car.offset = (car.offset + car.speed * speedFactor * 0.1 * car.direction + 2000) % 2000;
        const path = paths[car.index % paths.length];
        if (!path || path.length < 2) continue;
        const t = ((car.offset / 2000) + car.index * 0.117) % 1;
        const at = pointAlong(path, t);
        const ahead = pointAlong(path, (t + 0.006) % 1);
        ctx.save();
        ctx.translate(at.x, at.y);
        ctx.rotate(Math.atan2(ahead.y - at.y, ahead.x - at.x));
        ctx.fillStyle = colors[car.index % colors.length];
        roundRect(ctx, -11, -5, 22, 10, 4);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.7)';
        ctx.fillRect(4, -3, 5, 6);
        ctx.restore();
      }
      return;
    }
    // Every lane is one of the active city's generated road centers, so the
    // cars always follow the roads that city actually has.
    const roadsY = layout?.traffic?.horizontal ?? [];
    const roadsX = layout?.traffic?.vertical ?? [];
    if (!roadsY.length || !roadsX.length) return;
    const world = layout?.world ?? this.world ?? WORLD;

    for (const car of this.cars) {
      car.offset = (car.offset + car.speed * speedFactor * 0.1 * car.direction + 2000) % 2000;
      const along = car.offset;
      let x;
      let y;
      if (car.axis === 'h') {
        x = (along * 1.6) % world.w;
        y = roadsY[car.lane % roadsY.length] + (car.direction > 0 ? 12 : -12);
        ctx.save();
        ctx.translate(x, y);
        ctx.scale(car.direction, 1);
        ctx.fillStyle = colors[car.index % colors.length];
        roundRect(ctx, -11, -5, 22, 10, 4);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.7)';
        ctx.fillRect(4, -3, 5, 6);
        ctx.restore();
      } else {
        const laneIndex = car.lane % roadsX.length;
        x = roadsX[laneIndex] + (car.direction > 0 ? 12 : -12);
        y = (along * 1.2) % world.h;
        ctx.save();
        ctx.translate(x, y);
        ctx.rotate(Math.PI / 2);
        ctx.scale(car.direction, 1);
        ctx.fillStyle = colors[car.index % colors.length];
        roundRect(ctx, -11, -5, 22, 10, 4);
        ctx.fill();
        ctx.fillStyle = 'rgba(255,255,255,0.7)';
        ctx.fillRect(4, -3, 5, 6);
        ctx.restore();
      }
    }
  }

  /** One signature procedural landmark on the city's focal plaza. */
  drawLandmark(ctx, layout) {
    const landmark = layout?.landmark;
    if (!landmark) return;
    const zone = layout.zones?.[landmark.zone ?? 0];
    if (zone && this.zoneState().find((item) => item.id === zone.id)?.unlocked === false) return;
    const { x, y, r } = landmark;
    const biome = layout.biome;
    const t = this.time;
    ctx.save();
    const glow = ctx.createRadialGradient(x, y, 8, x, y, r * 1.9);
    glow.addColorStop(0, `${biome.accent}59`);
    glow.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = glow;
    ctx.beginPath();
    ctx.arc(x, y, r * 1.9, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = 'rgba(6, 10, 15, 0.42)';
    ctx.beginPath();
    ctx.ellipse(x, y + 8, r, r * 0.32, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = biome.ground?.[1] ?? '#181f2a';
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = `${biome.accent}99`;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.stroke();
    const stage = MapMechanics.landmarkStage(this.state, this.cityId());
    const drawer = LANDMARK_DRAWERS[landmark.key];
    ctx.save();
    ctx.translate(x, y);
    // Every stage physically grows the monument, so the skyline reads progress.
    const grow = 1 + stage * 0.16;
    ctx.scale(grow, grow);
    if (drawer) drawer(ctx, t, biome);
    else LANDMARK_DRAWERS.clocktower(ctx, t, biome);
    ctx.restore();
    // Stage beacons ring the plaza and stage pips sit under the name.
    for (let pylon = 0; pylon < stage; pylon += 1) {
      const angle = t * 0.6 + (pylon / Math.max(1, stage)) * Math.PI * 2;
      const px = x + Math.cos(angle) * (r * 0.72);
      const py = y + Math.sin(angle) * (r * 0.36) + 6;
      ctx.fillStyle = `${biome.accent}cc`;
      ctx.beginPath();
      ctx.arc(px, py, 3.4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = biome.accent;
    ctx.font = '700 10px system-ui, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(landmark.name, x, y + r + 20);
    if (stage > 0) {
      ctx.font = '700 9px system-ui, sans-serif';
      ctx.fillStyle = 'rgba(255,255,255,0.7)';
      ctx.fillText('◆'.repeat(stage) + '◇'.repeat(Math.max(0, 3 - stage)), x, y + r + 33);
    }
    ctx.textAlign = 'start';
    ctx.restore();
  }

  /** The clean landmark banner: name, city flavor and local perk. */
  drawLandmarkTip(ctx, layout) {
    const tip = this.landmarkTip;
    if (!tip || !layout?.landmark) return;
    const age = performance.now() - tip.at;
    if (age > 4600) {
      this.landmarkTip = null;
      return;
    }
    const fade = age < 320 ? age / 320 : age > 4200 ? 1 - (age - 4200) / 400 : 1;
    const { x, y, r } = layout.landmark;
    const width = 310;
    const world = layout?.world ?? this.world ?? WORLD;
    const bx = Math.max(8, Math.min(world.w - width - 8, x - width / 2));
    const by = Math.max(8, y - r - 128);
    ctx.save();
    ctx.globalAlpha = Math.max(0, Math.min(1, fade));
    ctx.fillStyle = 'rgba(7, 11, 17, 0.94)';
    roundRect(ctx, bx, by, width, 104, 14);
    ctx.fill();
    ctx.strokeStyle = `${layout.biome.accent}cc`;
    ctx.lineWidth = 2;
    roundRect(ctx, bx, by, width, 104, 14);
    ctx.stroke();
    ctx.textAlign = 'center';
    const center = bx + width / 2;
    ctx.fillStyle = layout.biome.accent;
    ctx.font = '700 13px system-ui, sans-serif';
    ctx.fillText(tip.name, center, by + 24);
    ctx.fillStyle = 'rgba(255,255,255,0.75)';
    ctx.font = 'italic 500 10px system-ui, sans-serif';
    ctx.fillText(`${tip.cityName} — ${tip.flavor}`, center, by + 45);
    ctx.fillStyle = '#f5e6b8';
    ctx.font = '600 10px system-ui, sans-serif';
    ctx.fillText(tip.perk, center, by + 66);
    ctx.fillStyle = 'rgba(255,255,255,0.42)';
    ctx.font = '500 9px system-ui, sans-serif';
    const stage = MapMechanics.landmarkStage(this.state, this.cityId());
    ctx.fillText(`Stage ${stage}/3 · tap to upgrade`, center, by + 87);
    ctx.restore();
    ctx.textAlign = 'start';
  }

  drawPeople(ctx, dtMs) {
    const colors = this.layout?.biome?.cars ?? ['#cbd5e1', '#f5c451', '#62c98a', '#e0574f'];
    for (const person of this.people) {
      person.x += person.vx * (dtMs / 1000);
      person.y += person.vy * (dtMs / 1000);
      const world = this.layout?.world ?? this.world ?? WORLD;
      if (person.x < 40 || person.x > world.w - 40) person.vx *= -1;
      if (person.y < 40 || person.y > world.h - 40) person.vy *= -1;
      ctx.fillStyle = colors[person.colorIndex % colors.length];
      ctx.globalAlpha = 0.75;
      ctx.beginPath();
      ctx.arc(person.x, person.y, 2.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }
}

/* ------------------------------------------------------- landmark drawers */

function landmarkSlab(ctx, x, y, w, h, color, radius = 3) {
  ctx.fillStyle = color;
  roundRect(ctx, x, y, w, h, radius);
  ctx.fill();
}

function landmarkDot(ctx, x, y, r, color) {
  ctx.fillStyle = color;
  ctx.beginPath();
  ctx.arc(x, y, r, 0, Math.PI * 2);
  ctx.fill();
}

/**
 * One unique procedural sculpture per city, keyed by the landmark id. Each
 * drawer is centered on the plaza; the base sits at y = 0 and the silhouette
 * reaches up to about y = -120. The palette is the active city's own biome.
 */
const LANDMARK_DRAWERS = {
  clocktower(ctx, t, b) {
    landmarkSlab(ctx, -22, -96, 44, 96, '#3a4351', 4);
    landmarkSlab(ctx, -29, -106, 58, 12, '#525e6f', 4);
    landmarkDot(ctx, 0, -70, 15, '#0d1118');
    ctx.strokeStyle = b.accent;
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, -70, 15, 0, Math.PI * 2);
    ctx.stroke();
    ctx.save();
    ctx.translate(0, -70);
    ctx.rotate(Math.sin(t * 0.4) * 0.6);
    ctx.strokeStyle = '#f5e6b8';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -9);
    ctx.moveTo(0, 0);
    ctx.lineTo(7, 3);
    ctx.stroke();
    ctx.restore();
    landmarkSlab(ctx, -10, -8, 20, 8, '#2b3240', 2);
    landmarkDot(ctx, 0, -126, 3.4 + Math.sin(t * 2) * 1.2, b.accent);
  },
  lighthouse(ctx, t, b) {
    ctx.fillStyle = '#e8e2d2';
    ctx.beginPath();
    ctx.moveTo(-17, 0);
    ctx.lineTo(-10, -86);
    ctx.lineTo(10, -86);
    ctx.lineTo(17, 0);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = b.accent;
    for (let stripe = 0; stripe < 3; stripe += 1) ctx.fillRect(-13 + stripe * 0.2, -24 - stripe * 22, 26 - stripe * 0.4, 8);
    landmarkSlab(ctx, -14, -104, 28, 18, '#22303a', 4);
    landmarkDot(ctx, 0, -95, 6, `rgba(255, 236, 180, ${0.7 + Math.sin(t * 3) * 0.25})`);
    ctx.strokeStyle = 'rgba(255, 236, 180, 0.5)';
    ctx.beginPath();
    ctx.moveTo(-6, -95);
    ctx.lineTo(-58, -104);
    ctx.moveTo(6, -95);
    ctx.lineTo(58, -86);
    ctx.stroke();
    landmarkSlab(ctx, 20, -18, 34, 8, '#6b4a2c', 2);
    ctx.strokeStyle = 'rgba(232, 226, 210, 0.9)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(34, -14);
    ctx.lineTo(34, -34);
    ctx.arc(34, -38, 4, Math.PI * 0.5, Math.PI * 1.5);
    ctx.stroke();
  },
  'sun-obelisk'(ctx, t, b) {
    ctx.fillStyle = '#b06b3c';
    ctx.beginPath();
    ctx.moveTo(-14, 0);
    ctx.lineTo(-8, -108);
    ctx.lineTo(8, -108);
    ctx.lineTo(14, 0);
    ctx.closePath();
    ctx.fill();
    landmarkSlab(ctx, -5, -104, 10, 16, b.accent, 2);
    landmarkDot(ctx, 0, -128, 12, `rgba(255, 190, 90, ${0.75 + Math.sin(t * 2) * 0.2})`);
    landmarkDot(ctx, 0, -128, 5, '#fff3c4');
    ctx.strokeStyle = 'rgba(255, 214, 150, 0.4)';
    ctx.lineWidth = 1.5;
    ctx.save();
    ctx.translate(0, -128);
    ctx.rotate(t * 0.35);
    for (let ray = 0; ray < 8; ray += 1) {
      ctx.beginPath();
      ctx.moveTo(16, 0);
      ctx.lineTo(26, 0);
      ctx.stroke();
      ctx.rotate(Math.PI / 4);
    }
    ctx.restore();
    landmarkSlab(ctx, -18, -6, 36, 6, '#8a5230', 2);
  },
  'timber-lodge'(ctx, t, b) {
    landmarkSlab(ctx, -34, -50, 68, 50, '#7a5230', 4);
    ctx.fillStyle = 'rgba(40, 26, 16, 0.4)';
    for (let log = 0; log < 5; log += 1) ctx.fillRect(-34, -46 + log * 10, 68, 2);
    ctx.fillStyle = '#8a5f38';
    ctx.beginPath();
    ctx.moveTo(-44, -50);
    ctx.lineTo(0, -82);
    ctx.lineTo(44, -50);
    ctx.closePath();
    ctx.fill();
    landmarkDot(ctx, 0, -30, 6, '#f5e6b8');
    ctx.fillStyle = 'rgba(150, 220, 255, 0.75)';
    const drop = (t * 90) % 46;
    ctx.fillRect(48, -32 + drop, 9, 10);
    ctx.fillRect(48, -32, 9, 46 + drop);
    ctx.fillStyle = 'rgba(120, 200, 240, 0.35)';
    ctx.beginPath();
    ctx.ellipse(52, 20, 17, 7, 0, 0, Math.PI * 2);
    ctx.fill();
    landmarkDot(ctx, 0, -92, 3 + Math.sin(t * 2) * 1, b.accent);
  },
  'data-spire'(ctx, t, b) {
    ctx.strokeStyle = b.accent;
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(0, -4);
    ctx.lineTo(0, -118);
    ctx.stroke();
    for (let ring = 0; ring < 3; ring += 1) {
      const wobble = Math.sin(t * 1.4 + ring * 1.2);
      ctx.strokeStyle = `rgba(140, 235, 255, ${0.55 - ring * 0.12})`;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.ellipse(0, -30 - ring * 28, 20 + wobble * 8, 8 + wobble * 3, 0, 0, Math.PI * 2);
      ctx.stroke();
    }
    landmarkDot(ctx, 0, -118, 7 + Math.sin(t * 3) * 2, '#e8fdff');
    const beam = ctx.createLinearGradient(0, -118, 0, -150);
    beam.addColorStop(0, 'rgba(120, 235, 255, 0.45)');
    beam.addColorStop(1, 'rgba(120, 235, 255, 0)');
    ctx.fillStyle = beam;
    ctx.fillRect(-24, -150, 48, 34);
    landmarkSlab(ctx, -16, -8, 32, 8, '#1b2330', 2);
  },
  'harvest-wheel'(ctx, t, b) {
    ctx.strokeStyle = '#8a5a2c';
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(0, -60, 52, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(255, 210, 150, 0.8)';
    ctx.lineWidth = 1.6;
    ctx.save();
    ctx.translate(0, -60);
    ctx.rotate(t * 0.5);
    for (let spoke = 0; spoke < 8; spoke += 1) {
      ctx.beginPath();
      ctx.moveTo(0, 0);
      ctx.lineTo(0, -52);
      ctx.stroke();
      landmarkDot(ctx, 0, -52, 5, b.accent);
      ctx.rotate(Math.PI / 4);
    }
    ctx.restore();
    landmarkDot(ctx, 0, -60, 6, '#f5e6b8');
    landmarkSlab(ctx, -3, -60, 6, 60, '#6b452a', 2);
    landmarkSlab(ctx, -20, -8, 40, 8, '#6b452a', 3);
  },
  'geothermal-core'(ctx, t, b) {
    ctx.fillStyle = '#2b2320';
    ctx.beginPath();
    ctx.moveTo(-46, 0);
    ctx.lineTo(-14, -84);
    ctx.lineTo(14, -84);
    ctx.lineTo(46, 0);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = `rgba(255, 120, 60, ${0.7 + Math.sin(t * 2.6) * 0.25})`;
    ctx.beginPath();
    ctx.moveTo(-16, -66);
    ctx.lineTo(0, -18);
    ctx.lineTo(16, -66);
    ctx.closePath();
    ctx.fill();
    landmarkSlab(ctx, -6, -84, 12, 24, '#4a3a34', 3);
    for (let puff = 0; puff < 4; puff += 1) {
      const life = (t * 0.35 + puff * 0.25) % 1;
      landmarkDot(ctx, Math.sin(t + puff) * 10, -96 - life * 40, 6 + life * 12, `rgba(120, 116, 110, ${0.32 * (1 - life)})`);
    }
    landmarkDot(ctx, 0, -86, 4 + Math.sin(t * 3) * 1.2, '#ffcf7a');
  },
  'ice-citadel'(ctx, t, b) {
    const spires = [[-30, 54], [0, 96], [30, 54]];
    spires.forEach(([x, h], index) => {
      ctx.fillStyle = index === 1 ? 'rgba(224, 246, 255, 0.95)' : 'rgba(184, 224, 240, 0.92)';
      ctx.beginPath();
      ctx.moveTo(x - 14, 0);
      ctx.lineTo(x - 5, -h);
      ctx.lineTo(x + 5, -h);
      ctx.lineTo(x + 14, 0);
      ctx.closePath();
      ctx.fill();
      landmarkDot(ctx, x, -h - 3, 3, '#ffffff');
    });
    ctx.strokeStyle = 'rgba(120, 190, 230, 0.7)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-30, -30);
    ctx.lineTo(0, -54);
    ctx.lineTo(30, -30);
    ctx.stroke();
    landmarkSlab(ctx, -44, -8, 88, 8, 'rgba(206, 236, 248, 0.9)', 3);
    landmarkDot(ctx, 0, -110, 2.6 + Math.sin(t * 2) * 1, b.accent);
  },
  'island-bridge'(ctx, t, b) {
    landmarkSlab(ctx, -70, -56, 12, 56, '#5f5044', 3);
    landmarkSlab(ctx, 58, -56, 12, 56, '#5f5044', 3);
    ctx.strokeStyle = 'rgba(240, 236, 220, 0.85)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-70, -48);
    ctx.quadraticCurveTo(0, 2, 70, -48);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(240, 236, 220, 0.5)';
    ctx.lineWidth = 1.4;
    for (let cable = 1; cable < 8; cable += 1) {
      const x = -70 + cable * 17.5;
      const y = -48 + Math.sin((cable / 8) * Math.PI) * 26;
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x, -48);
      ctx.stroke();
    }
    landmarkSlab(ctx, -78, -50, 156, 8, '#7a6a58', 4);
    landmarkDot(ctx, -70, -60, 3, '#ffd66e');
    landmarkDot(ctx, 70, -60, 3 + Math.sin(t * 3) * 1.2, '#ffd66e');
  },
  smokestack(ctx, t, b) {
    landmarkSlab(ctx, -40, -44, 80, 44, '#5a4a3a', 4);
    ctx.fillStyle = '#8a5a44';
    ctx.beginPath();
    ctx.moveTo(-14, -44);
    ctx.lineTo(-9, -104);
    ctx.lineTo(9, -104);
    ctx.lineTo(14, -44);
    ctx.closePath();
    ctx.fill();
    landmarkSlab(ctx, -12, -110, 24, 8, '#3a2e26', 3);
    for (let puff = 0; puff < 3; puff += 1) {
      const life = (t * 0.4 + puff * 0.33) % 1;
      landmarkDot(ctx, Math.sin(t * 1.4 + puff * 2) * 8, -116 - life * 34, 5 + life * 9, `rgba(130, 128, 124, ${0.35 * (1 - life)})`);
    }
    ctx.fillStyle = 'rgba(255, 214, 140, 0.8)';
    for (let window = 0; window < 4; window += 1) ctx.fillRect(-28 + window * 16, -32, 8, 7);
    landmarkDot(ctx, 0, -112, 3 + Math.sin(t * 2.2) * 1, b.accent);
  },
  'savanna-gate'(ctx, t, b) {
    ctx.strokeStyle = '#b8945a';
    ctx.lineWidth = 12;
    ctx.beginPath();
    ctx.arc(0, -24, 46, Math.PI, 0);
    ctx.stroke();
    landmarkSlab(ctx, -52, -24, 14, 24, '#b8945a', 3);
    landmarkSlab(ctx, 38, -24, 14, 24, '#b8945a', 3);
    landmarkDot(ctx, 0, -84, 13, `rgba(255, 220, 130, ${0.7 + Math.sin(t * 1.6) * 0.25})`);
    ctx.strokeStyle = 'rgba(255, 220, 130, 0.4)';
    ctx.lineWidth = 1.6;
    ctx.save();
    ctx.translate(0, -84);
    ctx.rotate(t * 0.4);
    for (let ray = 0; ray < 6; ray += 1) {
      ctx.beginPath();
      ctx.moveTo(18, 0);
      ctx.lineTo(30, 0);
      ctx.stroke();
      ctx.rotate(Math.PI / 3);
    }
    ctx.restore();
    landmarkSlab(ctx, -56, -6, 112, 6, '#8a6a3a', 3);
  },
  'lantern-bridge'(ctx, t, b) {
    ctx.fillStyle = '#3a4a3a';
    ctx.beginPath();
    ctx.moveTo(-64, 0);
    ctx.quadraticCurveTo(0, -58, 64, 0);
    ctx.closePath();
    ctx.fill();
    ctx.strokeStyle = 'rgba(240, 250, 230, 0.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-64, -2);
    ctx.quadraticCurveTo(0, -66, 64, -2);
    ctx.stroke();
    for (let lantern = 0; lantern < 5; lantern += 1) {
      const t0 = (lantern + 0.5) / 5;
      const x = -64 + t0 * 128;
      const y = -2 - Math.sin(t0 * Math.PI) * 58;
      const glow = 0.55 + Math.sin(t * 2 + lantern) * 0.25;
      landmarkDot(ctx, x, y, 6, `rgba(255, 220, 130, ${glow})`);
      landmarkDot(ctx, x, y - 4, 3, '#fff6d2');
      ctx.strokeStyle = 'rgba(240, 250, 230, 0.5)';
      ctx.beginPath();
      ctx.moveTo(x, y);
      ctx.lineTo(x, y - 12);
      ctx.stroke();
    }
  },
  'torii-temple'(ctx, t, b) {
    ctx.strokeStyle = '#d05a6a';
    ctx.lineWidth = 9;
    ctx.beginPath();
    ctx.moveTo(-40, 0);
    ctx.lineTo(-40, -84);
    ctx.moveTo(40, 0);
    ctx.lineTo(40, -84);
    ctx.stroke();
    ctx.strokeStyle = '#e87a88';
    ctx.lineWidth = 8;
    ctx.beginPath();
    ctx.moveTo(-52, -84);
    ctx.quadraticCurveTo(0, -96, 52, -84);
    ctx.moveTo(-46, -62);
    ctx.lineTo(46, -62);
    ctx.stroke();
    landmarkSlab(ctx, -26, -46, 52, 46, '#6b4a3a', 3);
    ctx.fillStyle = '#8a5a44';
    ctx.beginPath();
    ctx.moveTo(-36, -46);
    ctx.lineTo(0, -66);
    ctx.lineTo(36, -46);
    ctx.closePath();
    ctx.fill();
    for (let petal = 0; petal < 7; petal += 1) {
      const life = (t * 0.22 + petal * 0.14) % 1;
      landmarkDot(ctx, Math.sin(t * 0.7 + petal * 2) * 46, -100 + life * 100, 2.4, 'rgba(255, 190, 210, 0.65)');
    }
    landmarkDot(ctx, 0, -104, 3 + Math.sin(t * 2) * 1, b.accent);
  },
  'solar-array'(ctx, t, b) {
    ctx.strokeStyle = '#8a7a5a';
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(0, -66);
    ctx.stroke();
    for (const [x, y, scale] of [[-34, -30, 0.7], [0, -66, 1], [34, -30, 0.7]]) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(-0.5);
      ctx.fillStyle = 'rgba(220, 236, 255, 0.92)';
      ctx.beginPath();
      ctx.ellipse(0, 0, 24 * scale, 10 * scale, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = b.accent;
      ctx.lineWidth = 1.6;
      ctx.stroke();
      ctx.fillStyle = 'rgba(255, 230, 150, 0.5)';
      ctx.beginPath();
      ctx.ellipse(0, 0, 8 * scale, 3 * scale, 0, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
    landmarkDot(ctx, 0, -74, 5 + Math.sin(t * 2) * 1.6, '#ffe9a8');
    ctx.strokeStyle = 'rgba(255, 230, 150, 0.35)';
    ctx.lineWidth = 2;
    for (let ray = 0; ray < 6; ray += 1) {
      const angle = (ray / 6) * Math.PI + Math.PI;
      ctx.beginPath();
      ctx.moveTo(Math.cos(angle) * 14, -74 + Math.sin(angle) * 14);
      ctx.lineTo(Math.cos(angle) * 30, -74 + Math.sin(angle) * 30);
      ctx.stroke();
    }
    landmarkSlab(ctx, -20, -8, 40, 8, '#6a5a44', 3);
  },
  'canal-lock'(ctx, t, b) {
    landmarkSlab(ctx, -52, -10, 104, 10, '#4a5f66', 3);
    landmarkSlab(ctx, -48, -58, 10, 48, '#6b5a4a', 2);
    landmarkSlab(ctx, 38, -58, 10, 48, '#6b5a4a', 2);
    ctx.fillStyle = 'rgba(120, 190, 210, 0.6)';
    ctx.fillRect(-38, -52, 76, 42);
    const open = (Math.sin(t * 0.8) + 1) / 2;
    landmarkSlab(ctx, -38, -52, 32, 42, '#8a7a62', 2);
    landmarkSlab(ctx, 6, -52 + open * 6, 32, 42 - open * 6, '#8a7a62', 2);
    for (let flow = 0; flow < 4; flow += 1) {
      const y = -46 + flow * 10;
      ctx.fillStyle = 'rgba(230, 250, 255, 0.35)';
      ctx.fillRect(-38, y, 76, 2);
    }
    landmarkDot(ctx, 0, -66, 3 + Math.sin(t * 2) * 1, b.accent);
  },
  'crystal-cavern'(ctx, t, b) {
    ctx.fillStyle = 'rgba(20, 60, 60, 0.85)';
    ctx.beginPath();
    ctx.arc(0, -6, 56, Math.PI, 0);
    ctx.fill();
    ctx.strokeStyle = 'rgba(110, 240, 220, 0.6)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, -6, 56, Math.PI, 0);
    ctx.stroke();
    const shards = [[-34, 34], [-16, 50], [6, 42], [24, 54], [38, 30]];
    shards.forEach(([x, h], index) => {
      const pulse = 0.55 + Math.sin(t * 2 + index) * 0.3;
      ctx.fillStyle = `rgba(100, 240, 220, ${0.55 * pulse + 0.25})`;
      ctx.beginPath();
      ctx.moveTo(x - 7, -6);
      ctx.lineTo(x, -6 - h);
      ctx.lineTo(x + 7, -6);
      ctx.closePath();
      ctx.fill();
    });
    landmarkDot(ctx, 0, -52, 8 + Math.sin(t * 1.5) * 2, 'rgba(170, 255, 240, 0.75)');
    landmarkSlab(ctx, -56, -8, 112, 6, 'rgba(50, 100, 96, 0.9)', 3);
  },
  'cliff-villa'(ctx, t, b) {
    ctx.fillStyle = '#8a7a64';
    ctx.beginPath();
    ctx.moveTo(-58, 0);
    ctx.lineTo(-38, -46);
    ctx.lineTo(50, -46);
    ctx.lineTo(62, 0);
    ctx.closePath();
    ctx.fill();
    landmarkSlab(ctx, -30, -80, 62, 34, '#ece2ce', 4);
    landmarkSlab(ctx, -36, -88, 74, 8, '#b06a52', 3);
    ctx.fillStyle = 'rgba(60, 120, 160, 0.8)';
    ctx.fillRect(-20, -72, 12, 12);
    ctx.fillRect(0, -72, 12, 12);
    ctx.fillStyle = 'rgba(255, 244, 220, 0.85)';
    ctx.fillRect(-14, -40, 12, 22);
    ctx.fillStyle = 'rgba(40, 120, 160, 0.45)';
    ctx.fillRect(52, -4, 46, 10);
    landmarkDot(ctx, 76, -6, 2.4, '#ffffff');
    landmarkDot(ctx, 0, -96, 3 + Math.sin(t * 2) * 1, b.accent);
  },
  'gear-tower'(ctx, t, b) {
    landmarkSlab(ctx, -16, -106, 32, 106, '#6b5640', 4);
    for (const [x, y, r, speed] of [[-30, -54, 22, 0.5], [30, -74, 26, -0.4], [0, -110, 16, 0.7]]) {
      ctx.save();
      ctx.translate(x, y);
      ctx.rotate(t * speed);
      ctx.strokeStyle = 'rgba(224, 190, 130, 0.9)';
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(0, 0, r * 0.62, 0, Math.PI * 2);
      ctx.stroke();
      for (let tooth = 0; tooth < 8; tooth += 1) {
        const angle = (tooth / 8) * Math.PI * 2;
        ctx.beginPath();
        ctx.moveTo(Math.cos(angle) * r * 0.7, Math.sin(angle) * r * 0.7);
        ctx.lineTo(Math.cos(angle) * r, Math.sin(angle) * r);
        ctx.stroke();
      }
      ctx.restore();
    }
    for (let puff = 0; puff < 3; puff += 1) {
      const life = (t * 0.35 + puff * 0.3) % 1;
      landmarkDot(ctx, Math.sin(t + puff) * 8, -116 - life * 30, 5 + life * 8, `rgba(210, 205, 195, ${0.3 * (1 - life)})`);
    }
    landmarkDot(ctx, 0, -112, 3 + Math.sin(t * 2) * 1, b.accent);
  },
  'bamboo-pagoda'(ctx, t, b) {
    const tiers = [[44, 34], [34, 30], [24, 26]];
    let base = 0;
    tiers.forEach(([w, h], tier) => {
      ctx.fillStyle = tier % 2 === 0 ? '#5f8a4a' : '#4a6f3a';
      ctx.beginPath();
      ctx.moveTo(-w / 2, base - 22);
      ctx.lineTo(0, base - 22 - h);
      ctx.lineTo(w / 2, base - 22);
      ctx.closePath();
      ctx.fill();
      landmarkSlab(ctx, -w / 2, base - 4, w, 6, '#3a5a2e', 2);
      base -= h + 6;
    });
    landmarkDot(ctx, 0, base - 18, 3 + Math.sin(t * 2) * 1, b.accent);
    for (let stalk = 0; stalk < 4; stalk += 1) {
      const x = -52 + stalk * 32;
      ctx.strokeStyle = 'rgba(120, 176, 90, 0.85)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.quadraticCurveTo(x + Math.sin(t + stalk) * 8, -34, x + Math.sin(t + stalk) * 12, -58);
      ctx.stroke();
    }
  },
  'prism-spire'(ctx, t, b) {
    ctx.save();
    ctx.rotate(Math.sin(t * 0.3) * 0.18);
    const faces = [[-26, 0, '#7fd8f0'], [0, -14, '#b8f0ff'], [26, 0, '#5fa8d0']];
    for (const [x, y, color] of faces) {
      ctx.fillStyle = color;
      ctx.beginPath();
      ctx.moveTo(x - 14, y + 4);
      ctx.lineTo(x, -104 + y);
      ctx.lineTo(x + 14, y + 4);
      ctx.closePath();
      ctx.fill();
    }
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.6)';
    ctx.lineWidth = 1.4;
    ctx.stroke();
    ctx.restore();
    ctx.strokeStyle = 'rgba(150, 230, 255, 0.35)';
    ctx.lineWidth = 2;
    for (let beam = 0; beam < 4; beam += 1) {
      const angle = t * 0.4 + (beam / 4) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(0, -70);
      ctx.lineTo(Math.cos(angle) * 70, -70 + Math.sin(angle) * 46);
      ctx.stroke();
    }
    landmarkSlab(ctx, -30, -8, 60, 8, 'rgba(120, 170, 200, 0.85)', 3);
  },
  'canyon-arch'(ctx, t, b) {
    ctx.lineWidth = 14;
    ctx.strokeStyle = '#a5524a';
    ctx.beginPath();
    ctx.moveTo(-58, 0);
    ctx.bezierCurveTo(-58, -100, 58, -100, 58, 0);
    ctx.stroke();
    ctx.lineWidth = 6;
    ctx.strokeStyle = 'rgba(230, 170, 140, 0.7)';
    ctx.beginPath();
    ctx.moveTo(-58, -8);
    ctx.bezierCurveTo(-58, -108, 58, -108, 58, -8);
    ctx.stroke();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.18)';
    ctx.beginPath();
    ctx.moveTo(-58, 0);
    ctx.bezierCurveTo(-58, -100, 58, -100, 58, 0);
    ctx.lineTo(58, -8);
    ctx.bezierCurveTo(58, -108, -58, -108, -58, -8);
    ctx.closePath();
    ctx.fill();
    landmarkDot(ctx, 0, -82, 4 + Math.sin(t * 1.6) * 1.2, b.accent);
  },
  'sky-dock'(ctx, t, b) {
    landmarkSlab(ctx, -56, -10, 112, 10, '#5f5a52', 3);
    landmarkSlab(ctx, -34, -74, 68, 64, '#3a3f48', 4);
    landmarkSlab(ctx, -42, -82, 84, 10, '#8a9aa8', 3);
    const lift = Math.sin(t * 0.4) * 10;
    ctx.strokeStyle = 'rgba(240, 248, 255, 0.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(0, -82);
    ctx.lineTo(0, -128 + lift);
    ctx.stroke();
    ctx.fillStyle = 'rgba(240, 248, 255, 0.18)';
    ctx.beginPath();
    ctx.ellipse(0, -118 + lift, 68, 14, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = b.accent;
    ctx.beginPath();
    ctx.ellipse(0, -122 + lift, 30, 7, 0, 0, Math.PI * 2);
    ctx.fill();
    for (let moor = 0; moor < 3; moor += 1) {
      landmarkDot(ctx, -64 + moor * 64, -6 - (moor === 1 ? 6 : 0), 5, 'rgba(255, 200, 120, 0.85)');
    }
  },
  ziggurat(ctx, t, b) {
    const steps = [92, 72, 52, 32];
    for (let step = 0; step < steps.length; step += 1) {
      const w = steps[step];
      const h = 20;
      landmarkSlab(ctx, -w / 2, -h * (step + 1), w, h, step % 2 === 0 ? '#a68a5a' : '#8a6a44', 2);
    }
    landmarkSlab(ctx, -10, -98, 20, 26, '#6a5030', 3);
    ctx.fillStyle = b.accent;
    ctx.beginPath();
    ctx.moveTo(-18, -22);
    ctx.lineTo(0, -38);
    ctx.lineTo(18, -22);
    ctx.lineTo(0, -18);
    ctx.closePath();
    ctx.fill();
    landmarkDot(ctx, 0, -96, 4 + Math.sin(t * 3) * 1.4, '#ffcf7a');
    ctx.strokeStyle = 'rgba(90, 70, 40, 0.85)';
    ctx.lineWidth = 1.5;
    for (let stair = 0; stair < 5; stair += 1) {
      ctx.beginPath();
      ctx.moveTo(-12, -16 - stair * 16);
      ctx.lineTo(12, -16 - stair * 16);
      ctx.stroke();
    }
  },
  launchpad(ctx, t, b) {
    landmarkSlab(ctx, -52, -8, 104, 8, '#4a4f5a', 3);
    landmarkSlab(ctx, -34, -16, 68, 8, '#6a6f7a', 3);
    ctx.fillStyle = 'rgba(140, 200, 255, 0.25)';
    ctx.beginPath();
    ctx.ellipse(0, -18, 32, 10, 0, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#e8eef8';
    ctx.beginPath();
    ctx.moveTo(-10, -22);
    ctx.lineTo(-6, -100);
    ctx.lineTo(0, -120);
    ctx.lineTo(0, -22);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#b8c8dc';
    ctx.beginPath();
    ctx.moveTo(0, -22);
    ctx.lineTo(0, -120);
    ctx.lineTo(6, -100);
    ctx.lineTo(10, -22);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = b.accent;
    ctx.beginPath();
    ctx.moveTo(-6, -46);
    ctx.lineTo(0, -58);
    ctx.lineTo(6, -46);
    ctx.closePath();
    ctx.fill();
    ctx.save();
    ctx.translate(-22, -40);
    ctx.fillStyle = '#6a6f7a';
    ctx.fillRect(0, 0, 6, 40);
    ctx.restore();
    if (t % 6 < 0.6) {
      ctx.fillStyle = `rgba(255, 220, 140, ${0.75 - (t % 6) * 0.4})`;
      ctx.beginPath();
      ctx.moveTo(-8, -22);
      ctx.lineTo(0, 12);
      ctx.lineTo(8, -22);
      ctx.closePath();
      ctx.fill();
    }
    landmarkDot(ctx, 0, -126, 3 + Math.sin(t * 4) * 1.5, '#ffd66e');
  },
  'halo-dome'(ctx, t, b) {
    const glow = ctx.createRadialGradient(0, -46, 6, 0, -46, 92);
    glow.addColorStop(0, 'rgba(255, 226, 140, 0.5)');
    glow.addColorStop(1, 'rgba(255, 226, 140, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(-92, -138, 184, 184);
    ctx.fillStyle = '#f0c65a';
    ctx.beginPath();
    ctx.arc(0, -46, 48, Math.PI, 0);
    ctx.fill();
    ctx.strokeStyle = 'rgba(255, 244, 200, 0.9)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.arc(0, -46, 48, Math.PI, 0);
    ctx.stroke();
    ctx.save();
    ctx.translate(0, -58);
    ctx.rotate(t * 0.3);
    ctx.strokeStyle = 'rgba(255, 236, 170, 0.55)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.ellipse(0, 0, 62, 16, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
    landmarkSlab(ctx, -48, -10, 96, 10, '#c9a44a', 3);
    landmarkSlab(ctx, -16, -64, 32, 18, '#8a6a2a', 3);
    landmarkDot(ctx, 0, -48, 9, '#fff6d2');
    landmarkDot(ctx, 0, -96, 4 + Math.sin(t * 2) * 1.2, b.accent);
  },
};

