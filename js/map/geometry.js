/**
 * Shared geometry for the world canvas: district footprints, business slot
 * arrangements, collision checks and bounds math.
 *
 * Everything here is plain data in, plain data out: the archetype builders and
 * the renderer share these helpers, and `tests/sim.mjs` exercises them without
 * a canvas.
 */

export const DISTRICT_SHAPES = Object.freeze(['strip', 'plaza', 'lshape', 'block']);

export const SHAPE_BY_ID = new Map(DISTRICT_SHAPES.map((shape) => [shape, shape]));

/** Business slots are drawn on this cell grid, then arranged per footprint. */
const CELL_W = 92;
const CELL_H = 78;
const GAP = 10;
const PAD = 18;
const HEADER = 50;

function aspectOf(shape) {
  if (shape === 'strip') return 2.6;
  if (shape === 'lshape') return 1.25;
  if (shape === 'plaza') return 1;
  return 1.45;
}

/** Column/row count for a district footprint of `count` businesses. */
export function slotGrid(count, shape = 'block') {
  const n = Math.max(1, Math.floor(Number(count) || 1));
  const aspect = aspectOf(SHAPE_BY_ID.get(shape) ? shape : 'block');
  const cols = Math.max(1, Math.min(n, Math.round(Math.sqrt(n * aspect))));
  return { cols, rows: Math.ceil(n / cols) };
}

/** The outer rectangle a district needs for `count` businesses in `shape`. */
export function districtMetrics(count, shape = 'block') {
  const { cols, rows } = slotGrid(count, shape);
  const minHeight = 226;
  return {
    cols,
    rows,
    w: Math.max(300, cols * CELL_W - GAP + PAD * 2),
    h: Math.max(minHeight, rows * CELL_H - GAP + PAD * 2 + HEADER),
    header: HEADER,
  };
}

/**
 * Top-left rectangles for every business, inside a district rectangle. The
 * arrangement follows the footprint: a strip fills its rows, a plaza is square,
 * and an L leaves a corner open by walking the border first.
 */
export function arrangeSlots(rect, count, shape = 'block') {
  const n = Math.max(1, Math.floor(Number(count) || 1));
  const { cols: defaultCols, rows: defaultRows } = slotGrid(n, shape);
  // Five plots use a six-cell city block: three shops on top and two below,
  // leaving the bottom-left cell for the interactive district hub.
  const fiveBlock = n === 5;
  const cols = fiveBlock ? 3 : defaultCols;
  const rows = fiveBlock ? 2 : defaultRows;
  const usableW = Math.max(1, rect.w - PAD * 2);
  const usableH = Math.max(1, rect.h - HEADER - PAD * 2);
  const cellW = usableW / cols;
  const cellH = usableH / rows;
  const gap = Math.min(12, Math.max(6, Math.min(cellW, cellH) * 0.12));

  const order = [];
  for (let row = 0; row < rows; row += 1) {
    for (let col = 0; col < cols; col += 1) order.push({ row, col });
  }
  if (fiveBlock) {
    order.splice(0, order.length,
      { row: 0, col: 0 }, { row: 0, col: 1 }, { row: 0, col: 2 },
      { row: 1, col: 1 }, { row: 1, col: 2 });
  } else if (shape === 'lshape' && cols > 1 && rows > 1) {
    // Walk the top row, then the right column, then the bottom row backwards:
    // the first `n` cells form an L and the missing corner stays open.
    const ordered = [];
    const seen = new Set();
    const push = (row, col) => {
      const key = `${row}:${col}`;
      if (seen.has(key) || row < 0 || col < 0 || row >= rows || col >= cols) return;
      seen.add(key);
      ordered.push({ row, col });
    };
    for (let col = 0; col < cols; col += 1) push(0, col);
    for (let row = 1; row < rows; row += 1) push(row, cols - 1);
    for (let col = cols - 2; col >= 0; col -= 1) push(rows - 1, col);
    for (let row = rows - 2; row >= 1; row -= 1) {
      for (let col = 1; col < cols - 1; col += 1) push(row, col);
    }
    // Any cell the border walk skipped (a tall L's left column) fills last.
    for (let row = 0; row < rows; row += 1) {
      for (let col = 0; col < cols; col += 1) push(row, col);
    }
    order.splice(0, order.length, ...ordered);
  } else if (shape === 'strip') {
    // Serpentine so a strip reads as a street of shops, not a spreadsheet.
    order.sort((a, b) => (a.row - b.row) || (a.row % 2 === 0 ? a.col - b.col : b.col - a.col));
  }

  return order.slice(0, n).map(({ row, col }) => ({
    x: rect.x + PAD + col * cellW + gap / 2,
    y: rect.y + HEADER + PAD + row * cellH + gap / 2,
    w: cellW - gap,
    h: cellH - gap,
  }));
}

export function rect(x, y, w, h) {
  return { x, y, w, h };
}

/** The bottom-left hub cell that completes a five-business district block. */
export function districtHubSlot(slots, count) {
  if (count !== 5 || !Array.isArray(slots) || slots.length < 5) return null;
  const step = slots[1].x - slots[0].x;
  if (!(step > 0)) return null;
  return { x: slots[3].x - step, y: slots[3].y, w: slots[3].w, h: slots[3].h };
}

export function centerOf(rectLike) {
  return { x: rectLike.x + rectLike.w / 2, y: rectLike.y + rectLike.h / 2 };
}

export function rectsOverlap(a, b, pad = 0) {
  return a.x < b.x + b.w + pad
    && a.x + a.w > b.x - pad
    && a.y < b.y + b.h + pad
    && a.y + a.h > b.y - pad;
}

export function pointInRect(x, y, area, pad = 0) {
  return x > area.x - pad && x < area.x + area.w + pad
    && y > area.y - pad && y < area.y + area.h + pad;
}

export function distance(x1, y1, x2, y2) {
  return Math.hypot(x2 - x1, y2 - y1);
}

export function unionBounds(areas) {
  const valid = (Array.isArray(areas) ? areas : []).filter((area) => area && area.w > 0 && area.h > 0);
  if (!valid.length) return { x: 0, y: 0, w: 1, h: 1 };
  let x0 = Infinity;
  let y0 = Infinity;
  let x1 = -Infinity;
  let y1 = -Infinity;
  for (const area of valid) {
    x0 = Math.min(x0, area.x);
    y0 = Math.min(y0, area.y);
    x1 = Math.max(x1, area.x + area.w);
    y1 = Math.max(y1, area.y + area.h);
  }
  return { x: x0, y: y0, w: Math.max(1, x1 - x0), h: Math.max(1, y1 - y0) };
}

export function padBounds(bounds, pad) {
  return { x: bounds.x - pad, y: bounds.y - pad, w: bounds.w + pad * 2, h: bounds.h + pad * 2 };
}

export function clamp(value, min, max) {
  return Math.max(min, Math.min(max, value));
}

/** Direction between two points in radians and the distance. */
export function angleBetween(from, to) {
  return Math.atan2(to.y - from.y, to.x - from.x);
}

/** An arc polyline, used for ring roads, ferry routes and transit. */
export function arcPoints(cx, cy, rx, ry, from, to, steps = 48) {
  const points = [];
  const count = Math.max(2, Math.floor(steps));
  for (let index = 0; index <= count; index += 1) {
    const angle = from + ((to - from) * index) / count;
    points.push({ x: cx + Math.cos(angle) * rx, y: cy + Math.sin(angle) * ry });
  }
  return points;
}

/** Total length of a polyline, in world units. */
export function polylineLength(points) {
  let total = 0;
  for (let index = 1; index < points.length; index += 1) {
    total += distance(points[index - 1].x, points[index - 1].y, points[index].x, points[index].y);
  }
  return total;
}

/** The point at `t` (0..1) along a polyline. */
export function pointAlong(points, t) {
  if (!points.length) return { x: 0, y: 0 };
  if (points.length === 1) return { ...points[0] };
  const clamped = Math.max(0, Math.min(1, t));
  const target = polylineLength(points) * clamped;
  let travelled = 0;
  for (let index = 1; index < points.length; index += 1) {
    const segment = distance(points[index - 1].x, points[index - 1].y, points[index].x, points[index].y);
    if (travelled + segment >= target) {
      const local = segment ? (target - travelled) / segment : 0;
      return {
        x: points[index - 1].x + (points[index].x - points[index - 1].x) * local,
        y: points[index - 1].y + (points[index].y - points[index - 1].y) * local,
      };
    }
    travelled += segment;
  }
  return { ...points[points.length - 1] };
}

/** Rotate a point around a pivot (used by the prestige orientation variants). */
export function rotatePoint(point, pivot, angle) {
  const cos = Math.cos(angle);
  const sin = Math.sin(angle);
  const dx = point.x - pivot.x;
  const dy = point.y - pivot.y;
  return {
    x: pivot.x + dx * cos - dy * sin,
    y: pivot.y + dx * sin + dy * cos,
  };
}
