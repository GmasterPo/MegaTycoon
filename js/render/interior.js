/**
 * Business interior renderer.
 *
 * A top-down room with six station positions. Built stations are drawn as
 * business-specific furniture, upgrades add height, glow and level pips, and
 * assigned workers stand at their stations. Customers walk in from the door,
 * queue at a station and leave — all driven by the real station/worker state.
 */

import { BUSINESS_BY_ID, DISTRICT_BY_ID, INTERIOR } from '../data/config.js';
import { stationTypes } from '../core/business.js';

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

const FLOOR_TINTS = {
  cafe: '#4a3a2c',
  retail: '#2f3d4a',
  barber: '#432f36',
  food: '#46362c',
  entertainment: '#332f47',
  industrial: '#33363a',
  finance: '#2c3746',
  luxury: '#3b3344',
};

export class InteriorView {
  constructor(canvas, { onStation } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onStation = onStation ?? (() => {});
    this.state = null;
    this.businessId = null;
    this.time = 0;
    this.customers = [];
    this.pulses = {};
    this.spawnTimer = 0;
    this.hover = -1;
    this.resize();
    this.bind();
  }

  setBusiness(state, businessId) {
    if (this.businessId !== businessId) {
      this.customers = [];
      this.time = 0;
      this.spawnTimer = 0;
    }
    this.state = state;
    this.businessId = businessId;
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

  bind() {
    window.addEventListener('resize', () => this.resize());
    this.canvas.addEventListener('pointermove', (event) => {
      const rect = this.canvas.getBoundingClientRect();
      this.hover = this.stationAt(event.clientX - rect.left, event.clientY - rect.top);
      this.canvas.style.cursor = this.hover >= 0 ? 'pointer' : 'default';
    });
    this.canvas.addEventListener('pointerup', (event) => {
      const rect = this.canvas.getBoundingClientRect();
      const index = this.stationAt(event.clientX - rect.left, event.clientY - rect.top);
      if (index >= 0) this.onStation(index);
    });
  }

  pulse(index) {
    this.pulses[index] = performance.now();
  }

  layout() {
    const margin = Math.max(18, Math.min(48, this.width * 0.04));
    const top = 64;
    const bottom = 52;
    const roomW = this.width - margin * 2;
    const roomH = this.height - top - bottom;
    return { x: margin, y: top, w: roomW, h: roomH };
  }

  stationRects() {
    const room = this.layout();
    const cols = room.w > 720 ? 3 : 2;
    const rows = Math.ceil(6 / cols);
    const cellW = room.w / cols;
    const cellH = room.h / rows;
    return Array.from({ length: 6 }, (_, index) => {
      const col = index % cols;
      const row = Math.floor(index / cols);
      const size = Math.min(cellW, cellH) * 0.62;
      return {
        x: room.x + col * cellW + cellW / 2 - size / 2,
        y: room.y + row * cellH + cellH / 2 - size / 2 + 8,
        w: size,
        h: size * 0.82,
      };
    });
  }

  stationAt(x, y) {
    const rects = this.stationRects();
    for (let index = 0; index < rects.length; index += 1) {
      const rect = rects[index];
      if (x >= rect.x - 10 && x <= rect.x + rect.w + 10 && y >= rect.y - 20 && y <= rect.y + rect.h + 20) return index;
    }
    return -1;
  }

  render(_now, dtMs) {
    const ctx = this.ctx;
    if (!ctx || !this.state || !this.businessId) return;
    const business = this.state.businesses[this.businessId];
    const definition = BUSINESS_BY_ID[this.businessId];
    if (!business || !definition) return;
    const district = DISTRICT_BY_ID[definition.districtId];
    const dt = Math.min(0.1, dtMs / 1000);
    this.time += dt;

    const dpr = Math.min(2.5, window.devicePixelRatio || 1);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0a0d13';
    ctx.fillRect(0, 0, this.width, this.height);

    const room = this.layout();
    const tint = FLOOR_TINTS[this.category(definition)] ?? '#333a46';

    // Room shell
    ctx.fillStyle = '#171d27';
    roundRect(ctx, room.x - 10, room.y - 10, room.w + 20, room.h + 20, 20);
    ctx.fill();

    // Floor tiles
    ctx.save();
    roundRect(ctx, room.x, room.y, room.w, room.h, 14);
    ctx.clip();
    ctx.fillStyle = tint;
    ctx.fillRect(room.x, room.y, room.w, room.h);
    const tile = 46;
    for (let x = room.x; x < room.x + room.w; x += tile) {
      for (let y = room.y; y < room.y + room.h; y += tile) {
        ctx.fillStyle = (Math.round((x - room.x) / tile) + Math.round((y - room.y) / tile)) % 2 === 0
          ? 'rgba(255,255,255,0.035)'
          : 'rgba(0,0,0,0.06)';
        ctx.fillRect(x, y, tile, tile);
      }
    }
    // Back wall
    ctx.fillStyle = 'rgba(0,0,0,0.28)';
    ctx.fillRect(room.x, room.y, room.w, 26);
    ctx.restore();

    // Wall trim + sign
    ctx.strokeStyle = `${definition.color}66`;
    ctx.lineWidth = 3;
    roundRect(ctx, room.x, room.y, room.w, room.h, 14);
    ctx.stroke();

    ctx.fillStyle = definition.color;
    ctx.font = '700 14px system-ui, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillText(`${definition.icon}  ${definition.name.toUpperCase()}`, room.x + 16, room.y + 13);
    ctx.fillStyle = 'rgba(255,255,255,0.5)';
    ctx.font = '600 11px system-ui, sans-serif';
    ctx.textAlign = 'right';
    ctx.fillText(`${district.name} · Level ${business.level}${business.owned ? ' · OWNED' : ''}`, room.x + room.w - 16, room.y + 13);
    ctx.textAlign = 'start';

    // Entrance
    const doorX = room.x + room.w / 2;
    const doorY = room.y + room.h;
    ctx.fillStyle = '#0d1117';
    roundRect(ctx, doorX - 34, doorY - 8, 68, 18, 6);
    ctx.fill();
    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.fillRect(doorX - 30, doorY - 4, 60, 3);

    // Stations
    const rects = this.stationRects();
    const types = stationTypes(this.businessId);
    rects.forEach((rect, index) => {
      const station = business.stations[index];
      const type = types[index];
      const built = station.units > 0;
      const pulseAge = this.pulses[index] ? performance.now() - this.pulses[index] : Infinity;

      if (!built) {
        ctx.setLineDash([6, 6]);
        ctx.strokeStyle = this.hover === index ? 'rgba(245,196,81,0.8)' : 'rgba(255,255,255,0.18)';
        ctx.lineWidth = 2;
        roundRect(ctx, rect.x, rect.y, rect.w, rect.h, 10);
        ctx.stroke();
        ctx.setLineDash([]);
        ctx.fillStyle = 'rgba(255,255,255,0.35)';
        ctx.font = `${Math.round(rect.h * 0.4)}px system-ui`;
        ctx.textAlign = 'center';
        ctx.fillText('🔒', rect.x + rect.w / 2, rect.y + rect.h / 2);
        ctx.font = '600 10px system-ui, sans-serif';
        ctx.fillStyle = 'rgba(255,255,255,0.4)';
        ctx.fillText(`Station ${index + 1}`, rect.x + rect.w / 2, rect.y + rect.h + 12);
        ctx.textAlign = 'start';
        return;
      }

      this.drawFurniture(ctx, rect, index, station.upgrades, definition.color, pulseAge, this.hover === index);

      // Level pips
      const pips = Math.min(8, station.upgrades + 1);
      for (let pip = 0; pip < pips; pip += 1) {
        ctx.fillStyle = pip === 0 ? '#f5c451' : 'rgba(245,196,81,0.55)';
        ctx.fillRect(rect.x + rect.w / 2 - pips * 3 + pip * 6, rect.y + rect.h + 12, 4, 4);
      }

      ctx.fillStyle = 'rgba(255,255,255,0.55)';
      ctx.font = '600 10px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(type.name.length > 18 ? `${type.name.slice(0, 17)}…` : type.name, rect.x + rect.w / 2, rect.y + rect.h + 25);
      ctx.textAlign = 'start';

      if (pulseAge < 900) {
        const t = pulseAge / 900;
        ctx.strokeStyle = `rgba(245,196,81,${1 - t})`;
        ctx.lineWidth = 3;
        ctx.beginPath();
        ctx.arc(rect.x + rect.w / 2, rect.y + rect.h / 2, rect.w * (0.5 + t * 0.5), 0, Math.PI * 2);
        ctx.stroke();
      }
    });

    this.drawStaff(ctx, business, rects, definition.color);
    this.updateCustomers(ctx, business, rects, definition, room, dt);
  }

  category(definition) {
    const name = definition.name.toLowerCase();
    if (name.includes('cafe') || name.includes('bar')) return 'cafe';
    if (name.includes('store') || name.includes('retail') || name.includes('mall') || name.includes('jewelry')) return 'retail';
    if (name.includes('barber')) return 'barber';
    if (name.includes('restaurant') || name.includes('hotel') || name.includes('lounge') || name.includes('club')) return 'food';
    if (name.includes('arcade') || name.includes('cinema') || name.includes('theater') || name.includes('concert') || name.includes('studio')) return 'entertainment';
    if (name.includes('factory') || name.includes('warehouse') || name.includes('plant') || name.includes('mill') || name.includes('logistics')) return 'industrial';
    if (name.includes('bank') || name.includes('investment') || name.includes('corporate') || name.includes('trading') || name.includes('insurance')) return 'finance';
    if (name.includes('luxury') || name.includes('yacht')) return 'luxury';
    return 'retail';
  }

  drawFurniture(ctx, rect, index, upgrades, color, pulseAge, hovered) {
    const cx = rect.x + rect.w / 2;
    const baseY = rect.y + rect.h;
    const growth = Math.min(1.18, 1 + upgrades * 0.045);
    const w = rect.w * 0.92;
    const h = rect.h * growth * 0.9;
    const x = cx - w / 2;
    const y = baseY - h;

    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    roundRect(ctx, x + 4, y + 8, w, h, 10);
    ctx.fill();

    ctx.fillStyle = color;
    roundRect(ctx, x, y, w, h, 10);
    ctx.fill();

    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    roundRect(ctx, x + 5, y + 5, w - 10, Math.max(6, h * 0.18), 5);
    ctx.fill();

    // Station-specific detail
    ctx.save();
    roundRect(ctx, x, y, w, h, 10);
    ctx.clip();
    ctx.fillStyle = 'rgba(0,0,0,0.35)';
    if (index % 3 === 0) {
      // counter with register
      ctx.fillRect(x + w * 0.1, y + h * 0.5, w * 0.38, h * 0.3);
      ctx.fillStyle = '#0e131a';
      ctx.fillRect(x + w * 0.52, y + h * 0.42, w * 0.3, h * 0.16);
    } else if (index % 3 === 1) {
      // shelves / seating rows
      for (let row = 0; row < 3; row += 1) {
        ctx.fillRect(x + w * 0.12, y + h * (0.35 + row * 0.18), w * 0.76, h * 0.08);
      }
    } else {
      // machine / booth
      ctx.beginPath();
      ctx.arc(cx, y + h * 0.55, Math.min(w, h) * 0.22, 0, Math.PI * 2);
      ctx.fill();
      ctx.fillStyle = 'rgba(255,255,255,0.25)';
      ctx.fillRect(x + w * 0.2, y + h * 0.2, w * 0.6, h * 0.1);
    }
    ctx.restore();

    if (pulseAge < 900) {
      ctx.globalAlpha = 1 - pulseAge / 900;
      ctx.fillStyle = '#fff7dd';
      roundRect(ctx, x, y, w, h, 10);
      ctx.fill();
      ctx.globalAlpha = 1;
    }

    if (hovered) {
      ctx.strokeStyle = '#f5c451';
      ctx.lineWidth = 2;
      roundRect(ctx, x - 2, y - 2, w + 4, h + 4, 11);
      ctx.stroke();
    }
  }

  drawStaff(ctx, business, rects, color) {
    const slots = business.assignments.filter(Boolean);
    if (!slots.length) return;
    slots.forEach((workerId, order) => {
      const worker = this.state.workers[workerId];
      if (!worker) return;
      const rect = rects[(order + 1) % rects.length];
      const bob = Math.sin(this.time * 2 + order) * 2;
      const x = rect.x + rect.w / 2 + (order % 2 === 0 ? 18 : -18);
      const y = rect.y + rect.h + 6 + bob;
      const rarityColor = { common: '#9fb0c9', uncommon: '#62c98a', rare: '#4f9cff', epic: '#b085f5', legendary: '#f5c451', mythic: '#f2685f' }[worker.rarity] ?? color;

      ctx.fillStyle = 'rgba(0,0,0,0.45)';
      ctx.beginPath();
      ctx.ellipse(x, y + 12, 9, 4, 0, 0, Math.PI * 2);
      ctx.fill();

      ctx.beginPath();
      ctx.arc(x, y, 11, 0, Math.PI * 2);
      ctx.fillStyle = '#151b24';
      ctx.fill();
      ctx.strokeStyle = rarityColor;
      ctx.lineWidth = 2;
      ctx.stroke();

      ctx.font = '13px system-ui';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(worker.portrait, x, y + 1);
      ctx.textAlign = 'start';
    });
  }

  updateCustomers(ctx, business, rects, definition, room, dt) {
    const built = business.stations.filter((station) => station.units > 0).length;
    const desired = Math.min(INTERIOR.maxCustomers, Math.round(built * INTERIOR.customersPerStation));
    this.spawnTimer -= dt;
    if (this.spawnTimer <= 0 && built > 0 && this.customers.length < desired) {
      const target = Math.floor(Math.random() * built);
      this.customers.push({
        t: 0,
        speed: 0.28 + Math.random() * 0.2,
        target,
        color: ['#e2e8f0', '#f5c451', '#62c98a', '#6fd8f5', '#d16bf0'][Math.floor(Math.random() * 5)],
      });
      this.spawnTimer = 0.7 + Math.random();
    }

    const doorX = room.x + room.w / 2;
    const doorY = room.y + room.h - 10;

    this.customers = this.customers.filter((customer) => {
      customer.t += dt * customer.speed;
      const rect = rects[Math.min(customer.target, rects.length - 1)];
      const spot = { x: rect.x + rect.w * 0.5, y: rect.y + rect.h + 30 };
      const t = Math.min(1, customer.t * 2);
      const back = Math.max(0, customer.t * 2 - 1);
      const x = t < 1 ? doorX + (spot.x - doorX) * t + Math.sin(t * Math.PI) * 26 : spot.x + (doorX - spot.x) * back;
      const y = t < 1 ? doorY + (spot.y - doorY) * t : spot.y + (doorY - spot.y) * back;

      ctx.globalAlpha = customer.t > 1.7 ? Math.max(0, 1 - (customer.t - 1.7) * 3) : 1;
      // soft ground shadow
      ctx.fillStyle = 'rgba(0,0,0,0.35)';
      ctx.beginPath();
      ctx.ellipse(x, y + 7, 6, 2.5, 0, 0, Math.PI * 2);
      ctx.fill();
      // body + head so people read at a glance
      ctx.fillStyle = customer.color;
      roundRect(ctx, x - 4, y - 3, 8, 9, 3);
      ctx.fill();
      ctx.fillStyle = '#f0d7bd';
      ctx.beginPath();
      ctx.arc(x, y - 7, 3.4, 0, Math.PI * 2);
      ctx.fill();
      ctx.globalAlpha = 1;

      return customer.t < 2.1;
    });

    // Ambience: soft glow at the counter and a door mat label
    ctx.fillStyle = `${definition.color}22`;
    ctx.fillRect(room.x + 8, room.y + room.h - 4, room.w - 16, 3);
  }
}
