/**
 * Multi-directional world camera with dynamic boundaries.
 *
 * The camera owns the pan/zoom transform for one canvas. Its bounds are not the
 * whole world: they are the union of the territory zones the player has
 * unlocked, so the map grows as districts are claimed and the overview always
 * frames what can actually be played.
 */

import { clamp } from './geometry.js';

export class WorldCamera {
  constructor({ x = 0, y = 0, scale = 0.85, minScale = 0.24, maxScale = 2.2 } = {}) {
    this.x = x;
    this.y = y;
    this.scale = scale;
    this.minScale = minScale;
    this.maxScale = maxScale;
    this.bounds = { x: 0, y: 0, w: 1, h: 1 };
  }

  /** Replace the pan boundary (the unlocked territory rectangle). */
  setBounds(bounds) {
    if (!bounds || !(bounds.w > 0) || !(bounds.h > 0)) return this.bounds;
    this.bounds = { ...bounds };
    return this.bounds;
  }

  clampTo(bounds = this.bounds, viewport = { w: 1, h: 1 }) {
    const minScaleX = Math.min(this.maxScale, viewport.w / Math.max(1, bounds.w));
    const minScaleY = Math.min(this.maxScale, viewport.h / Math.max(1, bounds.h));
    const fitScale = Math.min(minScaleX, minScaleY, this.maxScale);
    this.minScale = Math.max(0.16, Math.min(0.6, fitScale));
    this.scale = clamp(this.scale, this.minScale, this.maxScale);
    const viewW = viewport.w / this.scale;
    const viewH = viewport.h / this.scale;
    this.x = clamp(this.x, bounds.x + Math.min(viewW / 2, bounds.w / 2), bounds.x + bounds.w - Math.min(viewW / 2, bounds.w / 2));
    this.y = clamp(this.y, bounds.y + Math.min(viewH / 2, bounds.h / 2), bounds.y + bounds.h - Math.min(viewH / 2, bounds.h / 2));
    return this;
  }

  panBy(dx, dy) {
    this.x += dx;
    this.y += dy;
    return this;
  }

  screenToWorld(screenX, screenY, viewport) {
    return {
      x: (screenX - viewport.w / 2) / this.scale + this.x,
      y: (screenY - viewport.h / 2) / this.scale + this.y,
    };
  }

  worldToScreen(world, viewport) {
    return {
      x: (world.x - this.x) * this.scale + viewport.w / 2,
      y: (world.y - this.y) * this.scale + viewport.h / 2,
    };
  }

  /** Zoom around a screen point, keeping that point anchored in the world. */
  zoomAt(factor, screenX, screenY, viewport) {
    const before = this.screenToWorld(screenX, screenY, viewport);
    this.scale = clamp(this.scale * factor, this.minScale, this.maxScale);
    const after = this.screenToWorld(screenX, screenY, viewport);
    this.x += before.x - after.x;
    this.y += before.y - after.y;
    this.clampTo(this.bounds, viewport);
    return this;
  }

  /** Fit a rectangle in the viewport, with a little breathing room. */
  fit(bounds, viewport, padding = 1.04) {
    const scale = Math.min(
      viewport.w / Math.max(1, bounds.w * padding),
      viewport.h / Math.max(1, bounds.h * padding),
    );
    this.scale = clamp(scale, this.minScale, this.maxScale);
    this.x = bounds.x + bounds.w / 2;
    this.y = bounds.y + bounds.h / 2;
    this.clampTo(bounds, viewport);
    return this;
  }

  centerOn(point, viewport, scale = this.scale) {
    this.scale = clamp(scale, this.minScale, this.maxScale);
    this.x = point.x;
    this.y = point.y;
    this.clampTo(this.bounds, viewport);
    return this;
  }
}
