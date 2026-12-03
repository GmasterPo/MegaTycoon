/**
 * Save/load: versioned, validated, checksummed local saves.
 *
 * A save is an envelope: `{version, savedAt, checksum, data, meta}`. The
 * checksum is a fast corruption check (not security), timestamps support
 * offline-income calculations, and migrations are plain functions so old saves
 * keep working as a game evolves.
 */

import { DEFAULT_CONFIG } from '../config.js';
import { hashString } from '../support/random.js';

export const SAVE_VERSION = DEFAULT_CONFIG.save.version;

/** JSON with sorted keys, so a checksum does not depend on property order. */
export function stableStringify(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(',')}]`;
  const entries = Object.keys(value)
    .sort()
    .map((key) => `${JSON.stringify(key)}:${stableStringify(value[key])}`);
  return `{${entries.join(',')}}`;
}

/** Checksum of save data. */
export function computeChecksum(data) {
  return hashString(stableStringify(data)).toString(16);
}

/**
 * Wrap a game state in a save envelope.
 *
 * @param {object} state serialisable game state
 * @param {object} [options]
 * @param {number} [options.version]
 * @param {number} [options.now]
 * @param {object} [options.meta] e.g. `{game: 'mega-city-tycoon'}`
 */
export function createSave(state = {}, { version = SAVE_VERSION, now = Date.now(), meta = {} } = {}) {
  const data = { ...state, lastSeenAt: Number(state.lastSeenAt ?? now) };
  return {
    version,
    savedAt: now,
    checksum: computeChecksum(data),
    data,
    meta: { ...meta },
  };
}

/** Serialise a save envelope to a string. */
export function serializeSave(save) {
  return JSON.stringify(save);
}

/** Parse a save string. Returns null for unreadable input. */
export function deserializeSave(text) {
  if (typeof text !== 'string' || text.trim() === '') return null;
  try {
    const parsed = JSON.parse(text);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * Validate a save envelope.
 *
 * @returns {{ok: boolean, errors: string[], warnings: string[], version: number|null}}
 */
export function validateSave(save, { verifyChecksum = true } = {}) {
  const errors = [];
  const warnings = [];

  if (!save || typeof save !== 'object') return { ok: false, errors: ['not-an-object'], warnings, version: null };
  if (!Number.isInteger(save.version) || save.version < 1) errors.push('invalid-version');
  if (!save.data || typeof save.data !== 'object') errors.push('missing-data');
  if (!Number.isFinite(save.savedAt) || save.savedAt <= 0) errors.push('invalid-timestamp');
  if (save.version > SAVE_VERSION) warnings.push('save-is-newer-than-this-build');
  if (verifyChecksum && save.data && save.checksum !== computeChecksum(save.data)) errors.push('checksum-mismatch');

  return { ok: errors.length === 0, errors, warnings, version: save.version ?? null };
}

/**
 * Migration functions, keyed by the version they upgrade FROM.
 * Each receives the old `data` object and returns the new one.
 *
 * @example MIGRATIONS[3] = (data) => ({...data, newField: 0})
 */
export const MIGRATIONS = {
  // v1 -> v2: cash moved into a wallet object and lastSave was renamed.
  1: (data) => {
    const { cash, lastSave, ...rest } = data;
    return {
      ...rest,
      wallet: data.wallet ?? { balance: Number(cash) || 0 },
      lastSeenAt: Number(data.lastSeenAt ?? lastSave ?? Date.now()),
    };
  },
};

/**
 * Migrate a save to `targetVersion`.
 * Returns `{ok, save, migrated, fromVersion, toVersion, reason?}`; a save that
 * is newer than the build is returned untouched with `reason: 'newer-save'`.
 */
export function migrateSave(save, { migrations = MIGRATIONS, targetVersion = SAVE_VERSION } = {}) {
  if (!save || typeof save !== 'object') return { ok: false, reason: 'not-an-object', save, migrated: false };
  if (save.version === targetVersion) return { ok: true, save, migrated: false, fromVersion: save.version, toVersion: targetVersion };
  if (save.version > targetVersion) return { ok: true, save, migrated: false, fromVersion: save.version, toVersion: save.version, reason: 'newer-save' };

  let data = { ...save.data };
  const fromVersion = save.version;
  for (let version = fromVersion; version < targetVersion; version += 1) {
    const migration = migrations[version];
    if (typeof migration !== 'function') return { ok: false, reason: `missing-migration-${version}`, save, migrated: false };
    data = migration(data);
  }

  const migrated = {
    ...save,
    version: targetVersion,
    data,
    checksum: computeChecksum(data),
    meta: { ...(save.meta ?? {}), migratedFrom: fromVersion },
  };
  return { ok: true, save: migrated, migrated: true, fromVersion, toVersion: targetVersion };
}

/** In-memory storage with the same interface as `localStorage`. */
export function createMemoryStorage(initial = {}) {
  const store = new Map(Object.entries(initial));
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
    get length() {
      return store.size;
    },
    key: (index) => [...store.keys()][index] ?? null,
  };
}

/**
 * Storage adapter. Any object with getItem/setItem/removeItem works
 * (`localStorage`, sessionStorage, a test double). Falls back to memory.
 */
export function createStorageAdapter(storage) {
  const backend = storage ?? createMemoryStorage();
  return {
    persistent: Boolean(storage),
    get(key) {
      try {
        return backend.getItem(key);
      } catch {
        return null;
      }
    },
    set(key, value) {
      try {
        backend.setItem(key, value);
        return true;
      } catch {
        return false; // quota exceeded / private mode
      }
    },
    remove(key) {
      try {
        backend.removeItem(key);
        return true;
      } catch {
        return false;
      }
    },
  };
}

/** Browser localStorage when available, otherwise memory. */
export function resolveDefaultStorage() {
  try {
    if (typeof globalThis !== 'undefined' && globalThis.localStorage) {
      return createStorageAdapter(globalThis.localStorage);
    }
  } catch {
    /* blocked storage (private mode, sandbox) */
  }
  return createStorageAdapter();
}

/**
 * Save a game state.
 *
 * @returns {{ok: boolean, save: object, bytes: number, reason?: string}}
 */
export function saveGame({ storage, key = DEFAULT_CONFIG.save.key, state, now = Date.now(), meta = {}, version = SAVE_VERSION }) {
  const adapter = storage ?? resolveDefaultStorage();
  const save = createSave(state, { version, now, meta });
  const text = serializeSave(save);
  const ok = adapter.set(key, text);
  return { ok, save, bytes: text.length, reason: ok ? undefined : 'storage-write-failed' };
}

/**
 * Load and validate a save, migrating it when needed.
 *
 * @returns {{ok: boolean, save: object|null, state: object|null, errors: string[],
 *            warnings: string[], migrated: boolean, offlineWindow: object|null, reason?: string}}
 */
export function loadGame({ storage, key = DEFAULT_CONFIG.save.key, now = Date.now(), migrations = MIGRATIONS, targetVersion = SAVE_VERSION } = {}) {
  const adapter = storage ?? resolveDefaultStorage();
  const text = adapter.get(key);
  if (!text) return { ok: false, reason: 'no-save', save: null, state: null, errors: ['no-save'], warnings: [], migrated: false, offlineWindow: null };

  const parsed = deserializeSave(text);
  if (!parsed) return { ok: false, reason: 'unreadable-save', save: null, state: null, errors: ['unreadable-save'], warnings: [], migrated: false, offlineWindow: null };

  const validation = validateSave(parsed);
  if (!validation.ok && !validation.errors.includes('checksum-mismatch')) {
    return { ok: false, save: parsed, state: null, errors: validation.errors, warnings: validation.warnings, migrated: false, offlineWindow: null };
  }

  const migration = migrateSave(parsed, { migrations, targetVersion });
  if (!migration.ok) {
    return { ok: false, save: parsed, state: null, errors: [migration.reason], warnings: validation.warnings, migrated: false, offlineWindow: null };
  }

  const state = migration.save.data;
  return {
    ok: true,
    save: migration.save,
    state,
    errors: validation.errors,
    warnings: [...validation.warnings, ...validation.errors],
    migrated: migration.migrated,
    offlineWindow: {
      from: migration.save.savedAt,
      to: now,
      elapsedMs: Math.max(0, now - migration.save.savedAt),
    },
    reason: migration.reason,
  };
}

/** Save only when the state actually changed (prevents duplicate autosaves). */
export function saveIfChanged({ storage, key = DEFAULT_CONFIG.save.key, state, now = Date.now(), meta = {}, version = SAVE_VERSION } = {}) {
  const adapter = storage ?? resolveDefaultStorage();
  const save = createSave(state, { version, now, meta });
  const existing = adapter.get(key);
  if (existing) {
    const parsed = deserializeSave(existing);
    if (parsed && parsed.checksum === save.checksum) {
      return { ok: true, skipped: true, save: parsed, bytes: existing.length };
    }
  }
  const text = serializeSave(save);
  const ok = adapter.set(key, text);
  return { ok, skipped: false, save, bytes: text.length, reason: ok ? undefined : 'storage-write-failed' };
}

/** Delete a save. */
export function clearSave({ storage, key = DEFAULT_CONFIG.save.key } = {}) {
  const adapter = storage ?? resolveDefaultStorage();
  return adapter.remove(key);
}

/** True when a save exists under the key. */
export function hasSave({ storage, key = DEFAULT_CONFIG.save.key } = {}) {
  const adapter = storage ?? resolveDefaultStorage();
  return Boolean(adapter.get(key));
}

/**
 * Mark the session as active. Call on unload / visibility change with the
 * current timestamp so the next load can compute offline income.
 */
export function touchSession(state, now = Date.now()) {
  return { ...state, lastSeenAt: now };
}

/** Metadata for a save list UI ("Continue — 2m ago"). */
export function saveSummary(save) {
  if (!save) return null;
  return {
    version: save.version,
    savedAt: save.savedAt,
    checksum: save.checksum,
    meta: save.meta ?? {},
  };
}
