/**
 * Business interior renderer.
 *
 * A top-down facility floor: six themed stations connected by glowing
 * conduits to the Dispatch Vault. Station art evolves at Lv 25/50/100, locked
 * stations stay as blueprints, assigned workers sit beside their station,
 * matching adjacent workers draw a gold synergy link, and live damage or a
 * district incident lights amber beacons and sparks.
 */

import {
  BUSINESS_BY_ID,
  CURRENCIES,
  DISTRICT_BY_ID,
  SYNERGY_BY_BUSINESS,
  SYNERGY_BY_ROLE,
  formatNumber,
} from '../data/config.js';
import { facilityRoles } from '../data/facilities.js';
import { stationRows, tapOverdriveOf } from '../core/business.js';
import { workerBonusValue } from '../core/workers.js';

const RARITY_COLORS = {
  common: '#9fb0c9',
  uncommon: '#62c98a',
  rare: '#4f9cff',
  epic: '#b085f5',
  legendary: '#f5c451',
  mythic: '#f2685f',
};

const STAGE_NAMES = ['Basic rig', 'Upgraded machinery', 'Reinforced chassis', 'Gold-trimmed core'];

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

function stationStage(level) {
  if (level >= 100) return 3;
  if (level >= 50) return 2;
  if (level >= 25) return 1;
  return 0;
}

function pathPoint(points, t) {
  if (!points.length) return { x: 0, y: 0, angle: 0 };
  const lengths = [];
  let total = 0;
  for (let index = 1; index < points.length; index += 1) {
    const length = Math.hypot(points[index].x - points[index - 1].x, points[index].y - points[index - 1].y);
    lengths.push(length);
    total += length;
  }
  if (!total) return { ...points[0], angle: 0 };
  let remaining = Math.max(0, Math.min(1, t)) * total;
  for (let index = 0; index < lengths.length; index += 1) {
    const length = lengths[index];
    if (remaining <= length) {
      const a = points[index];
      const b = points[index + 1];
      const ratio = length ? remaining / length : 0;
      return {
        x: a.x + (b.x - a.x) * ratio,
        y: a.y + (b.y - a.y) * ratio,
        angle: Math.atan2(b.y - a.y, b.x - a.x),
      };
    }
    remaining -= length;
  }
  return { ...points[points.length - 1], angle: 0 };
}

export class InteriorView {
  constructor(canvas, { onStation } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onStation = onStation ?? (() => {});
    this.state = null;
    this.businessId = null;
    this.time = 0;
    this.selected = 0;
    this.pulses = {};
    this.particles = [];
    this.popups = [];
    this.sparks = [];
    this.cycleTimer = 0.8;
    this.sparkTimer = 0;
    this.hover = -1;
    this.resize();
    this.bind();
  }

  setBusiness(state, businessId) {
    if (this.businessId !== businessId) {
      this.particles = [];
      this.popups = [];
      this.sparks = [];
      this.time = 0;
      this.cycleTimer = 0.8;
    }
    this.state = state;
    this.businessId = businessId;
  }

  select(index) {
    const next = Math.floor(Number(index));
    if (Number.isInteger(next) && next >= 0 && next < 6) this.selected = next;
  }

  pulse(index) {
    this.pulses[index] = Date.now();
  }

  overdrive(index) {
    this.selected = index;
    this.pulse(index);
  }

  resize() {
    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    const width = this.canvas.clientWidth || window.innerWidth;
    const height = this.canvas.clientHeight || window.innerHeight * 0.6;
    this.canvas.width = Math.round(width * dpr);
    this.canvas.height = Math.round(height * dpr);
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    this.width = width;
    this.height = height;
  }

  bind() {
    window.addEventListener('resize', () => this.resize());
    this.canvas.addEventListener('pointermove', (event) => {
      const rect = this.canvas.getBoundingClientRect();
      this.hover = this.stationAt(event.clientX - rect.left, event.clientY - rect.top);
      this.canvas.style.cursor = this.hover >= 0 ? 'pointer' : 'default';
    });
    this.canvas.addEventListener('pointerdown', (event) => {
      const rect = this.canvas.getBoundingClientRect();
      const index = this.stationAt(event.clientX - rect.left, event.clientY - rect.top);
      if (index >= 0) this.onStation(index);
    });
  }

  layout() {
    const margin = Math.max(12, Math.min(40, this.width * 0.035));
    const top = 42;
    const bottom = 20;
    return {
      x: margin,
      y: top,
      w: this.width - margin * 2,
      h: Math.max(180, this.height - top - bottom),
    };
  }

  stationRects() {
    const room = this.layout();
    const size = Math.max(48, Math.min(112, room.w * 0.13, room.h * 0.23));
    const nodes = [
      { x: 0.12, y: 0.72 },
      { x: 0.29, y: 0.33 },
      { x: 0.46, y: 0.68 },
      { x: 0.62, y: 0.31 },
      { x: 0.77, y: 0.64 },
      { x: 0.89, y: 0.35 },
    ];
    return nodes.map((node) => {
      const w = size;
      const h = size * 0.68;
      return {
        x: room.x + room.w * node.x - w / 2,
        y: room.y + room.h * node.y - h / 2,
        w,
        h,
      };
    });
  }

  stationAt(x, y) {
    const rects = this.stationRects();
    for (let index = 0; index < rects.length; index += 1) {
      const rect = rects[index];
      if (x >= rect.x - 12 && x <= rect.x + rect.w + 12 && y >= rect.y - 16 && y <= rect.y + rect.h + 24) {
        return index;
      }
    }
    return -1;
  }

  hazardInfo(business, definition) {
    const now = Date.now();
    const idle = this.state?.crisis?.idle ?? {};
    const weather = idle.weather;
    const kaiju = idle.kaiju;
    const weatherLive = weather?.status === 'active'
      && Number(weather.endsAt) > now
      && weather.districtId === definition.districtId;
    const kaijuLive = kaiju?.status === 'active' && Number(kaiju.endsAt) > now;
    const damaged = business.damage?.status === 'damaged';
    return {
      active: damaged || weatherLive || kaijuLive,
      damaged,
      label: damaged
        ? business.damage?.label ?? 'Facility damage'
        : kaijuLive ? kaiju.label ?? 'Kaiju attack' : weatherLive ? weather.label ?? 'Severe weather' : '',
    };
  }

  render(_now, dtMs) {
    const ctx = this.ctx;
    if (!ctx || !this.state || !this.businessId) return;
    const business = this.state.businesses[this.businessId];
    const definition = BUSINESS_BY_ID[this.businessId];
    if (!business || !definition) return;
    const district = DISTRICT_BY_ID[definition.districtId];
    const dt = Math.min(0.1, dtMs / 1000);
    const now = Date.now();
    this.time += dt;

    const rows = stationRows(this.state, this.businessId, now);
    const roles = facilityRoles(definition);
    const rects = this.stationRects();
    const centers = rects.map((rect) => ({ x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 }));
    const currency = CURRENCIES[district.currency] ?? CURRENCIES.cash;
    const hazard = this.hazardInfo(business, definition);
    const overdrive = tapOverdriveOf(business, now);

    this.cycleTimer -= dt;
    if (this.cycleTimer <= 0) {
      this.cycleTimer = 2.2;
      for (const row of rows) {
        if (!row.built || row.income <= 0) continue;
        const rect = rects[row.index];
        this.popups.push({
          x: rect.x + rect.w * (0.36 + Math.random() * 0.28),
          y: rect.y - 3,
          age: 0,
          text: `+${currency.symbol}${formatNumber(row.income * 2.2, row.income * 2.2 < 10 ? 1 : 0)}`,
        });
        if (row.index < 5 && row.income > 0) {
          this.particles.push({ from: row.index, t: 0, speed: 0.42 + Math.random() * 0.12 });
        }
      }
    }

    if (hazard.active) {
      this.sparkTimer -= dt;
      if (this.sparkTimer <= 0) {
        this.sparkTimer = 0.15 + Math.random() * 0.15;
        const built = rows.filter((row) => row.built);
        const target = built.length ? built[Math.floor(Math.random() * built.length)].index : 0;
        const rect = rects[target];
        this.sparks.push({
          x: rect.x + Math.random() * rect.w,
          y: rect.y + rect.h * (0.25 + Math.random() * 0.55),
          vx: (Math.random() - 0.5) * 18,
          vy: -18 - Math.random() * 22,
          age: 0,
          life: 0.35 + Math.random() * 0.3,
        });
      }
    }

    this.particles = this.particles.filter((particle) => {
      particle.t += dt * particle.speed;
      return particle.t < 1.05;
    });
    this.popups = this.popups.filter((popup) => {
      popup.age += dt;
      popup.y -= dt * 18;
      return popup.age < 1.15;
    });
    this.sparks = this.sparks.filter((spark) => {
      spark.age += dt;
      spark.x += spark.vx * dt;
      spark.y += spark.vy * dt;
      spark.vy += 42 * dt;
      return spark.age < spark.life;
    });

    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const room = this.layout();

    const sky = ctx.createLinearGradient(0, 0, 0, this.height);
    sky.addColorStop(0, '#0e151f');
    sky.addColorStop(1, '#070a0f');
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, this.width, this.height);

    // Floor slab, tile grid and back wall.
    ctx.fillStyle = '#0d121a';
    roundRect(ctx, room.x - 12, room.y - 12, room.w + 24, room.h + 24, 22);
    ctx.fill();
    ctx.save();
    roundRect(ctx, room.x, room.y, room.w, room.h, 16);
    ctx.clip();
    const floor = ctx.createLinearGradient(room.x, room.y, room.x, room.y + room.h);
    floor.addColorStop(0, '#1b2531');
    floor.addColorStop(1, '#151d27');
    ctx.fillStyle = floor;
    ctx.fillRect(room.x, room.y, room.w, room.h);
    const tile = Math.max(28, Math.min(48, room.w / 22));
    for (let x = room.x; x < room.x + room.w; x += tile) {
      for (let y = room.y; y < room.y + room.h; y += tile) {
        ctx.fillStyle = (Math.round((x - room.x) / tile) + Math.round((y - room.y) / tile)) % 2 === 0
          ? 'rgba(255,255,255,0.022)'
          : 'rgba(0,0,0,0.06)';
        ctx.fillRect(x, y, tile, tile);
      }
    }
    ctx.fillStyle = 'rgba(0,0,0,0.26)';
    ctx.fillRect(room.x, room.y, room.w, 22);
    ctx.restore();

    ctx.strokeStyle = 'rgba(245,196,81,0.24)';
    ctx.lineWidth = 1.5;
    roundRect(ctx, room.x, room.y, room.w, room.h, 16);
    ctx.stroke();

    // Header sign.
    ctx.fillStyle = definition.color;
    ctx.font = '800 13px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${definition.icon}  ${definition.name.toUpperCase()}`, room.x + 16, room.y + 11);
    ctx.fillStyle = 'rgba(255,255,255,0.42)';
    ctx.font = '600 10px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`${district.name} · ${roles.length}-stage floor`, room.x + room.w - 16, room.y + 11);
    ctx.textAlign = 'start';

    // Floor conduits from station 1 to the Dispatch Vault.
    ctx.save();
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.strokeStyle = 'rgba(245,196,81,0.13)';
    ctx.lineWidth = 12;
    ctx.shadowColor = 'rgba(245,196,81,0.22)';
    ctx.shadowBlur = 16;
    ctx.beginPath();
    centers.forEach((point, index) => (index === 0 ? ctx.moveTo(point.x, point.y) : ctx.lineTo(point.x, point.y)));
    ctx.stroke();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(245,196,81,0.55)';
    ctx.lineWidth = 2;
    ctx.stroke();
    ctx.restore();

    // Locked/active station count and hazard beacons.
    const activeStations = rows.filter((row) => row.built).length;
    ctx.fillStyle = 'rgba(255,255,255,0.3)';
    ctx.font = '600 9.5px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`${activeStations}/6 stations online`, room.x + room.w - 16, room.y + room.h - 11);
    ctx.textAlign = 'start';

    if (hazard.active) {
      const pulse = 0.55 + Math.sin(this.time * 5.5) * 0.25;
      for (const corner of [
        { x: room.x + 16, y: room.y + 31 },
        { x: room.x + room.w - 16, y: room.y + room.h - 16 },
      ]) {
        ctx.save();
        ctx.globalAlpha = pulse;
        ctx.fillStyle = '#f0a34a';
        ctx.shadowColor = '#f0a34a';
        ctx.shadowBlur = 18;
        ctx.beginPath();
        ctx.arc(corner.x, corner.y, 5, 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
      ctx.fillStyle = `rgba(240,163,74,${0.55 + pulse * 0.3})`;
      ctx.font = '700 9px system-ui, sans-serif';
      ctx.fillText(`⚠ ${hazard.label.toUpperCase()}`, room.x + 28, room.y + room.h - 11);
    }

    // Adjacent matching workers draw a gold synergy link.
    const businessSynergy = SYNERGY_BY_BUSINESS[definition.templateId];
    for (let index = 0; index < 5; index += 1) {
      const a = business.assignments[index] ? this.state.workers[business.assignments[index]] : null;
      const b = business.assignments[index + 1] ? this.state.workers[business.assignments[index + 1]] : null;
      if (!a || !b || !businessSynergy) continue;
      const roleA = SYNERGY_BY_ROLE[a.role];
      const roleB = SYNERGY_BY_ROLE[b.role];
      if (roleA?.id !== businessSynergy.id || roleB?.id !== businessSynergy.id) continue;
      const midX = (centers[index].x + centers[index + 1].x) / 2;
      const midY = (centers[index].y + centers[index + 1].y) / 2;
      ctx.save();
      ctx.strokeStyle = 'rgba(245,196,81,0.72)';
      ctx.lineWidth = 2;
      ctx.shadowColor = '#f5c451';
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.moveTo(centers[index].x, centers[index].y);
      ctx.lineTo(centers[index + 1].x, centers[index + 1].y);
      ctx.stroke();
      ctx.restore();
      const bonus = Math.round((workerBonusValue(a) + workerBonusValue(b)) * 100);
      ctx.save();
      ctx.font = '800 9px system-ui, sans-serif';
      const label = `+${bonus}%`;
      const width = ctx.measureText(label).width + 10;
      ctx.fillStyle = '#17130b';
      roundRect(ctx, midX - width / 2, midY - 8, width, 16, 8);
      ctx.fill();
      ctx.strokeStyle = 'rgba(245,196,81,0.8)';
      ctx.lineWidth = 1;
      ctx.stroke();
      ctx.fillStyle = '#f5c451';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(label, midX, midY + 0.5);
      ctx.restore();
    }

    // Station nodes.
    rows.forEach((row) => {
      const rect = rects[row.index];
      const role = roles[row.index];
      const level = row.built ? row.level + 1 : 0;
      const selected = row.index === this.selected;
      const pulseAge = this.pulses[row.index] ? now - this.pulses[row.index] : Infinity;
      this.drawStation(ctx, rect, row, role, level, selected, this.hover === row.index, pulseAge, business, hazard);
    });

    // Traveling energy/currency particles toward the Dispatch Vault.
    for (const particle of this.particles) {
      const point = pathPoint(centers.slice(particle.from), particle.t);
      ctx.save();
      ctx.fillStyle = currency.color;
      ctx.shadowColor = currency.color;
      ctx.shadowBlur = 10;
      ctx.globalAlpha = Math.max(0, 1 - particle.t * 0.35);
      ctx.beginPath();
      ctx.arc(point.x, point.y, 3.2, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    // Worker badges sit beside their station.
    business.assignments.slice(0, 6).forEach((workerId, index) => {
      const worker = workerId ? this.state.workers[workerId] : null;
      if (!worker) return;
      const rect = rects[index];
      const x = rect.x + rect.w + 3;
      const y = rect.y + rect.h * 0.36;
      const color = RARITY_COLORS[worker.rarity] ?? '#9fb0c9';
      ctx.save();
      ctx.shadowColor = color;
      ctx.shadowBlur = 8;
      ctx.fillStyle = '#0d1219';
      ctx.beginPath();
      ctx.arc(x, y, 12, 0, Math.PI * 2);
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.stroke();
      ctx.shadowBlur = 0;
      ctx.font = '12px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(worker.portrait, x, y + 0.5);
      ctx.restore();
    });

    // Overdrive ring around the selected station.
    if (overdrive?.index === this.selected) {
      const remaining = Math.max(0, overdrive.expiresAt - now);
      const duration = Math.max(1, overdrive.expiresAt - overdrive.startedAt);
      const fraction = Math.max(0, Math.min(1, remaining / duration));
      const rect = rects[this.selected];
      const cx = rect.x + rect.w / 2;
      const cy = rect.y + rect.h / 2;
      const radius = Math.max(rect.w, rect.h) * 0.64;
      ctx.save();
      ctx.strokeStyle = 'rgba(245,196,81,0.2)';
      ctx.lineWidth = 3;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = '#f5c451';
      ctx.shadowColor = '#f5c451';
      ctx.shadowBlur = 10;
      ctx.beginPath();
      ctx.arc(cx, cy, radius, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * fraction);
      ctx.stroke();
      ctx.restore();
    }

    // Floating earnings when a production cycle completes.
    for (const popup of this.popups) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - popup.age / 1.15);
      ctx.fillStyle = '#ffe8a8';
      ctx.shadowColor = '#f5c451';
      ctx.shadowBlur = 8;
      ctx.font = '800 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(popup.text, popup.x, popup.y);
      ctx.restore();
    }

    // Amber sparks on hazard-affected stations.
    for (const spark of this.sparks) {
      ctx.save();
      ctx.globalAlpha = Math.max(0, 1 - spark.age / spark.life);
      ctx.fillStyle = '#ffb35c';
      ctx.shadowColor = '#f0a34a';
      ctx.shadowBlur = 7;
      ctx.beginPath();
      ctx.arc(spark.x, spark.y, 1.5, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }
  }

  drawStation(ctx, rect, row, role, level, selected, hovered, pulseAge, business, hazard) {
    const stage = stationStage(level);
    const cx = rect.x + rect.w / 2;
    const cy = rect.y + rect.h / 2;
    const built = row.built;

    if (selected) {
      ctx.save();
      ctx.strokeStyle = 'rgba(245,196,81,0.9)';
      ctx.lineWidth = 2;
      ctx.shadowColor = '#f5c451';
      ctx.shadowBlur = 14;
      roundRect(ctx, rect.x - 7, rect.y - 7, rect.w + 14, rect.h + 14, 14);
      ctx.stroke();
      ctx.restore();
    }

    if (!built) {
      ctx.save();
      ctx.setLineDash([5, 5]);
      ctx.strokeStyle = row.unlocked ? 'rgba(120,177,255,0.48)' : 'rgba(130,145,165,0.25)';
      ctx.fillStyle = row.unlocked ? 'rgba(43,70,103,0.17)' : 'rgba(35,45,60,0.15)';
      ctx.lineWidth = 1.4;
      roundRect(ctx, rect.x, rect.y, rect.w, rect.h, 10);
      ctx.fill();
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.strokeStyle = row.unlocked ? 'rgba(120,177,255,0.18)' : 'rgba(130,145,165,0.09)';
      ctx.lineWidth = 1;
      for (let x = rect.x + 8; x < rect.x + rect.w - 4; x += 11) {
        ctx.beginPath();
        ctx.moveTo(x, rect.y + rect.h - 7);
        ctx.lineTo(Math.min(x + 8, rect.x + rect.w - 7), rect.y + 7);
        ctx.stroke();
      }
      ctx.fillStyle = row.unlocked ? 'rgba(160,200,255,0.62)' : 'rgba(160,170,185,0.4)';
      ctx.font = '700 9px system-ui, sans-serif';
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.fillText(role.code, rect.x + 6, rect.y + 5);
      ctx.textAlign = 'center';
      ctx.font = '14px system-ui, sans-serif';
      ctx.fillStyle = row.unlocked ? 'rgba(190,220,255,0.7)' : 'rgba(170,180,195,0.45)';
      ctx.fillText(row.unlocked ? '＋' : '🔒', cx, rect.y + rect.h * 0.29);
      ctx.restore();
      this.drawStationLabel(ctx, rect, role, null);
      return;
    }

    const body = ['#2c3746', '#24484d', '#443b34', '#5c481d'][stage];
    const edge = ['#6c829b', '#6fd8f5', '#f0a34a', '#ffe29a'][stage];
    const shadow = ctx.createRadialGradient(cx, cy + rect.h * 0.35, 3, cx, cy + rect.h * 0.35, rect.w * 0.7);
    shadow.addColorStop(0, 'rgba(0,0,0,0.5)');
    shadow.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = shadow;
    ctx.beginPath();
    ctx.ellipse(cx, rect.y + rect.h + 4, rect.w * 0.6, 7, 0, 0, Math.PI * 2);
    ctx.fill();

    ctx.fillStyle = body;
    roundRect(ctx, rect.x, rect.y, rect.w, rect.h, 10);
    ctx.fill();
    ctx.strokeStyle = stage === 3 ? 'rgba(255,226,154,0.9)' : `${edge}99`;
    ctx.lineWidth = stage === 3 ? 2 : 1.2;
    ctx.stroke();

    // Stage evolution details.
    ctx.save();
    roundRect(ctx, rect.x + 1, rect.y + 1, rect.w - 2, rect.h - 2, 9);
    ctx.clip();
    ctx.fillStyle = 'rgba(255,255,255,0.08)';
    ctx.fillRect(rect.x + 4, rect.y + 4, rect.w - 8, 5);
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    if (stage === 0) {
      ctx.fillRect(rect.x + rect.w * 0.22, rect.y + rect.h * 0.34, rect.w * 0.56, rect.h * 0.34);
      ctx.fillStyle = row.index % 2 ? '#6fd8f5' : '#f5c451';
      ctx.fillRect(rect.x + rect.w * 0.42, rect.y + rect.h * 0.26, rect.w * 0.16, 4);
    } else if (stage === 1) {
      ctx.fillRect(rect.x + rect.w * 0.15, rect.y + rect.h * 0.42, rect.w * 0.7, rect.h * 0.25);
      for (let vent = 0; vent < 3; vent += 1) {
        ctx.fillStyle = 'rgba(111,216,245,0.6)';
        ctx.fillRect(rect.x + rect.w * (0.22 + vent * 0.2), rect.y + rect.h * 0.28, rect.w * 0.09, 3);
      }
    } else if (stage === 2) {
      ctx.fillRect(rect.x + rect.w * 0.12, rect.y + rect.h * 0.4, rect.w * 0.76, rect.h * 0.28);
      ctx.strokeStyle = 'rgba(240,163,74,0.78)';
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.moveTo(rect.x + 6, rect.y + rect.h * 0.18);
      ctx.lineTo(rect.x + 6, rect.y + rect.h * 0.9);
      ctx.moveTo(rect.x + rect.w - 6, rect.y + rect.h * 0.18);
      ctx.lineTo(rect.x + rect.w - 6, rect.y + rect.h * 0.9);
      ctx.stroke();
      ctx.fillStyle = 'rgba(240,163,74,0.4)';
      ctx.fillRect(rect.x + rect.w * 0.36, rect.y + rect.h * 0.48, rect.w * 0.28, 3);
    } else {
      ctx.fillRect(rect.x + rect.w * 0.1, rect.y + rect.h * 0.35, rect.w * 0.8, rect.h * 0.34);
      ctx.strokeStyle = 'rgba(255,226,154,0.8)';
      ctx.lineWidth = 1.5;
      ctx.strokeRect(rect.x + 4, rect.y + 4, rect.w - 8, rect.h - 8);
      ctx.fillStyle = 'rgba(245,196,81,0.22)';
      ctx.beginPath();
      ctx.arc(cx, cy, rect.w * 0.16, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = '#ffe29a';
      ctx.shadowColor = '#f5c451';
      ctx.shadowBlur = 12;
      ctx.beginPath();
      ctx.arc(cx, cy, rect.w * 0.075, 0, Math.PI * 2);
      ctx.fill();
      ctx.shadowBlur = 0;
    }

    // Short production pipe toward the next stage.
    ctx.strokeStyle = 'rgba(255,255,255,0.24)';
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(rect.x + rect.w * 0.65, rect.y + rect.h * 0.84);
    ctx.lineTo(rect.x + rect.w * 0.88, rect.y + rect.h * 0.84);
    ctx.lineTo(rect.x + rect.w * 0.92, rect.y + rect.h * 0.72);
    ctx.stroke();
    ctx.restore();

    // Station code + role label.
    ctx.fillStyle = '#f5c451';
    ctx.font = '800 9px system-ui, sans-serif';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText(role.code, rect.x + 6, rect.y + 7);
    ctx.textAlign = 'right';
    ctx.fillStyle = 'rgba(255,255,255,0.46)';
    ctx.font = '700 8px system-ui, sans-serif';
    ctx.fillText(`Lv ${level}`, rect.x + rect.w - 6, rect.y + 7);

    if (hazard.active) {
      ctx.save();
      ctx.globalAlpha = 0.35 + Math.sin(this.time * 6 + row.index) * 0.2;
      ctx.fillStyle = '#f0a34a';
      ctx.beginPath();
      ctx.arc(rect.x + rect.w - 7, rect.y + rect.h - 7, 3, 0, Math.PI * 2);
      ctx.fill();
      ctx.restore();
    }

    if (hovered) {
      ctx.strokeStyle = 'rgba(255,255,255,0.45)';
      ctx.lineWidth = 1;
      roundRect(ctx, rect.x - 3, rect.y - 3, rect.w + 6, rect.h + 6, 12);
      ctx.stroke();
    }

    const pulseAgeNow = pulseAge < 700 ? 1 - pulseAge / 700 : 0;
    if (pulseAgeNow > 0) {
      ctx.save();
      ctx.globalAlpha = pulseAgeNow;
      ctx.fillStyle = '#fff6d8';
      roundRect(ctx, rect.x, rect.y, rect.w, rect.h, 10);
      ctx.fill();
      ctx.restore();
    }

    this.drawStationLabel(ctx, rect, role, level);
  }

  drawStationLabel(ctx, rect, role, level) {
    ctx.save();
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.font = '800 9px system-ui, sans-serif';
    ctx.fillStyle = 'rgba(255,255,255,0.15)';
    ctx.fillText(role.code, rect.x - 1, rect.y + rect.h + 14);
    ctx.fillStyle = 'rgba(255,255,255,0.7)';
    ctx.font = '700 8.5px system-ui, sans-serif';
    ctx.fillText(this.fitText(ctx, role.name, rect.w - 13), rect.x + 14, rect.y + rect.h + 14);
    if (level !== null) {
      ctx.fillStyle = level >= 100 ? '#ffe29a' : level >= 50 ? '#f0a34a' : level >= 25 ? '#6fd8f5' : 'rgba(159,176,201,0.7)';
      ctx.font = '600 7.5px system-ui, sans-serif';
      ctx.textAlign = 'right';
      ctx.fillText(STAGE_NAMES[stationStage(level)], rect.x + rect.w, rect.y + rect.h + 26);
    }
    ctx.restore();
  }

  fitText(ctx, text, maxWidth) {
    let value = String(text ?? '');
    if (ctx.measureText(value).width <= maxWidth) return value;
    while (value.length > 2 && ctx.measureText(`${value}…`).width > maxWidth) value = value.slice(0, -1);
    return `${value}…`;
  }
}
