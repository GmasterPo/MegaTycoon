/**
 * Small, dependency-free random helpers.
 *
 * `createRng` is a seeded PRNG (mulberry32) so draws and economy tests can be
 * replayed deterministically. Production code can keep the default
 * `Math.random`-backed RNG by not passing one.
 */

/**
 * Create a deterministic RNG.
 *
 * @param {number|string} seed - numeric seed, or a string hashed to one.
 * @returns {{ next: () => number, int: (maxExclusive: number) => number, seed: number }}
 */
export function createRng(seed = Date.now()) {
  let state = typeof seed === 'number' ? seed >>> 0 : hashString(seed);

  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };

  return {
    next,
    int: (maxExclusive) => Math.floor(next() * maxExclusive),
    get seed() {
      return state;
    },
  };
}

/** FNV-1a 32-bit string hash, also used by the save checksum. */
export function hashString(input) {
  const text = String(input);
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/**
 * Pick a key from a list of `{ id, weight }` entries by relative weight.
 * Entries with weight <= 0 can never be picked.
 *
 * @param {Array<{id: string, weight: number}>} entries
 * @param {{ next: () => number }} rng
 * @returns {{ id: string|null, roll: number, total: number }}
 */
export function pickWeighted(entries, rng = { next: Math.random }) {
  const usable = entries.filter((entry) => Number(entry.weight) > 0);
  const total = usable.reduce((sum, entry) => sum + Number(entry.weight), 0);
  if (total <= 0) return { id: null, roll: 0, total: 0 };

  const roll = rng.next() * total;
  let cursor = 0;
  for (const entry of usable) {
    cursor += Number(entry.weight);
    if (roll < cursor) return { id: entry.id, roll, total };
  }
  return { id: usable[usable.length - 1].id, roll, total };
}
