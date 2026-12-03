/**
 * Authoritative save client.
 *
 * The server owns the save and the code table; the browser only asks. Every
 * response carrying a state replaces the in-memory game (see main.js), so a
 * rejected local edit cannot keep playing.
 *
 * When no game server answers (the Android build and a static host), Supabase
 * carries the cloud save, the live game config and the purchase audit. Every
 * cloud call is lazy and fails soft, so an offline player keeps playing from
 * localStorage exactly as before.
 */

const HEADERS = { 'Content-Type': 'application/json' };
const TIMEOUT_MS = 8000;

async function request(path, options = {}) {
  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const response = await fetch(path, {
      credentials: 'same-origin',
      cache: 'no-store',
      signal: controller.signal,
      ...options,
      headers: { ...HEADERS, ...(options.headers ?? {}) },
    });
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { online: true, status: response.status, body };
  } catch {
    return { online: false, status: 0, body: null };
  } finally {
    window.clearTimeout(timeout);
  }
}

export async function loadSave() {
  const result = await request('/api/save');
  if (!result.online) return { online: false, save: null, revision: 0 };
  return {
    online: true,
    save: result.body?.save ?? null,
    revision: Number(result.body?.revision) || 0,
  };
}

export async function pushSave(save, revision) {
  const result = await request('/api/save', {
    method: 'PUT',
    headers: { 'If-Match': String(revision) },
    body: JSON.stringify(save),
  });
  if (!result.online) return { online: false };
  if (result.status === 409) {
    return {
      online: true,
      ok: false,
      conflict: true,
      save: result.body?.save ?? null,
      revision: Number(result.body?.revision) || 0,
      errors: Array.isArray(result.body?.errors) ? result.body.errors : [],
    };
  }
  if (result.status !== 200) {
    return { online: true, ok: false, reason: result.body?.reason ?? 'save-failed' };
  }
  return { online: true, ok: true, revision: Number(result.body?.revision) || 0 };
}

export async function redeemCode(code, save, revision) {
  const result = await request('/api/codes', {
    method: 'POST',
    headers: { 'If-Match': String(revision) },
    body: JSON.stringify({ code, save }),
  });
  if (!result.online) return { online: false };
  if (result.status === 409) {
    return {
      online: true,
      ok: false,
      conflict: true,
      save: result.body?.save ?? null,
      revision: Number(result.body?.revision) || 0,
    };
  }
  if (result.status === 404) return { online: true, ok: false, reason: 'unknown-code' };
  if (result.status === 429) return { online: true, ok: false, reason: 'rate-limited' };
  if (result.status !== 200) return { online: true, ok: false, reason: 'code-failed' };
  return {
    online: true,
    ok: true,
    save: result.body?.save ?? null,
    revision: Number(result.body?.revision) || 0,
  };
}

/**
 * A prestige reset is only accepted after this authorization: the server
 * validates the current save, checks the real prestige requirement, and pins
 * the Gems that the reset must keep.
 */
export async function authorizePrestige(save, revision) {
  const result = await request('/api/prestige', {
    method: 'POST',
    headers: { 'If-Match': String(revision) },
    body: JSON.stringify({ save }),
  });
  if (!result.online) return { online: false };
  if (result.status === 409) {
    const body = result.body ?? {};
    if (body.reason === 'not-eligible') {
      return { online: true, ok: false, reason: 'not-eligible', info: body.info ?? null };
    }
    return {
      online: true,
      ok: false,
      conflict: true,
      save: body.save ?? null,
      revision: Number(body.revision) || 0,
    };
  }
  if (result.status !== 200) return { online: true, ok: false, reason: 'prestige-failed' };
  return {
    online: true,
    ok: true,
    save: result.body?.save ?? null,
    toLevel: Number(result.body?.toLevel) || 0,
    revision: Number(result.body?.revision) || 0,
  };
}

/* --------------------------------------------------------------- Supabase */

/**
 * The client comes from esm.sh, so this file stays a plain ES module that
 * needs no bundler and is copied verbatim by mobile-wrapper/prepare-web.mjs.
 *
 * The import is dynamic and cached: a missing network, a blocked esm.sh
 * request or an unreachable project resolves to `null` and every caller falls
 * back to its offline answer instead of throwing into the game loop.
 */
const SUPABASE_URL = 'https://upnxowqygnyshxfmibli.supabase.co';
/** Publishable key: designed to ship in the client, protected by row-level security. */
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_w80Z2ILqhgNt3o0JJHT60Q_S1JFvklk';
const SUPABASE_MODULE = 'https://esm.sh/@supabase/supabase-js@2';
const CLOUD_TIMEOUT_MS = 8000;
const CLOUD_RETRY_MS = 60000;

let cloudPromise = null;
let cloudRetryAt = 0;

const isOffline = () => {
  try {
    return typeof navigator !== 'undefined' && navigator.onLine === false;
  } catch {
    return false;
  }
};

const reasonOf = (error) => {
  if (!error) return 'cloud-unavailable';
  return String(error.message ?? error);
};

/**
 * Report a cloud failure where a developer can actually see it: a silent RLS
 * refusal or a schema mismatch would otherwise look exactly like a save that
 * synced while nothing reached the table.
 */
function cloudFailure(context, error, extra = {}) {
  console.error(`Cloud: ${context} failed`, reasonOf(error), {
    code: error?.code ?? null,
    details: error?.details ?? null,
    hint: error?.hint ?? null,
  });
  return { online: true, ok: false, reason: reasonOf(error), ...extra };
}

function noSession(context, extra = {}) {
  console.error(`Cloud: ${context} skipped — no player session (enable anonymous sign-ins)`);
  return { online: true, ok: false, reason: 'no-session', ...extra };
}

/** Parse a save timestamp (ms number or ISO string) into milliseconds. */
function timestampOf(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const timer = globalThis.setTimeout(() => reject(new Error('cloud-timeout')), ms);
    const settle = (fn) => (value) => {
      globalThis.clearTimeout(timer);
      fn(value);
    };
    promise.then(settle(resolve), settle(reject));
  });
}

/** Reuse the persisted session, else sign in anonymously (no email, no form). */
async function openSession(client) {
  const existing = await client.auth.getSession();
  if (existing?.data?.session) return existing.data.session;
  if (existing?.error) throw existing.error;
  const anonymous = await client.auth.signInAnonymously();
  if (anonymous?.error) throw anonymous.error;
  return anonymous?.data?.session ?? null;
}

async function connectSupabase() {
  const module = await withTimeout(import(SUPABASE_MODULE), CLOUD_TIMEOUT_MS);
  const createClient = module?.createClient;
  if (typeof createClient !== 'function') throw new Error('supabase-module-unavailable');
  const client = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false },
  });
  let userId = null;
  try {
    const session = await openSession(client);
    userId = session?.user?.id ?? null;
  } catch (error) {
    // Anonymous sign-in can be disabled per project; config reads may still be
    // public, and the save path simply reports "no session" until one exists.
    console.info('Cloud: no player session yet', reasonOf(error));
  }
  return { client, userId };
}

/** Shared client, or null when the cloud is unreachable (retried after a pause). */
async function cloud() {
  if (isOffline()) return null;
  if (Date.now() < cloudRetryAt) return null;
  if (!cloudPromise) {
    cloudPromise = connectSupabase()
      .then((value) => {
        cloudRetryAt = 0;
        return value;
      })
      .catch((error) => {
        cloudPromise = null;
        cloudRetryAt = Date.now() + CLOUD_RETRY_MS;
        console.info('Cloud: continuing with local saves only', reasonOf(error));
        return null;
      });
  }
  return cloudPromise;
}

/**
 * Upsert this player's save. One row per player: `player_saves.user_id` must be
 * unique (primary key or unique index) for the conflict target to resolve.
 */
export async function saveToCloud(saveData) {
  if (!saveData || typeof saveData !== 'object') return { online: false, ok: false, reason: 'no-save' };
  const connected = await cloud();
  if (!connected) return { online: false, ok: false, reason: 'offline' };
  if (!connected.userId) return noSession('save');

  const updatedAt = new Date().toISOString();
  try {
    const { error } = await connected.client.from('player_saves').upsert(
      { user_id: connected.userId, save_data: saveData, updated_at: updatedAt },
      { onConflict: 'user_id' },
    );
    if (error) return cloudFailure('save', error);
    return { online: true, ok: true, updatedAt };
  } catch (error) {
    return cloudFailure('save', error);
  }
}

/**
 * Fetch this player's latest cloud save and compare it with the local one.
 *
 * Returns `newer: true` only when the cloud copy is strictly newer, so the
 * caller replaces a stale local save without ever discarding fresher progress.
 */
export async function loadFromCloud({ localSave = null, localUpdatedAt = 0 } = {}) {
  const connected = await cloud();
  if (!connected) return { online: false, ok: false, save: null, newer: false, reason: 'offline' };
  if (!connected.userId) return noSession('load', { save: null, newer: false, updatedAt: 0 });

  try {
    const { data, error } = await connected.client
      .from('player_saves')
      .select('save_data, updated_at')
      .eq('user_id', connected.userId)
      .order('updated_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) return cloudFailure('load', error, { save: null, newer: false, updatedAt: 0 });
    if (!data?.save_data) return { online: true, ok: true, save: null, newer: false, updatedAt: 0 };

    const updatedAt = timestampOf(data.updated_at);
    const localAt = Math.max(
      timestampOf(localUpdatedAt),
      timestampOf(localSave?.lastSeenAt ?? localSave?.lastTickAt),
    );
    return { online: true, ok: true, save: data.save_data, updatedAt, localUpdatedAt: localAt, newer: updatedAt > localAt };
  } catch (error) {
    return cloudFailure('load', error, { save: null, newer: false, updatedAt: 0 });
  }
}

/**
 * Read every `game_config` row into a flat key-value map (`config.economy`).
 * Returns the supplied defaults whenever the table cannot be read.
 */
export async function fetchGameConfig(fallback = {}) {
  const config = fallback && typeof fallback === 'object' ? { ...fallback } : {};
  const connected = await cloud();
  if (!connected) return config;

  try {
    const { data, error } = await connected.client.from('game_config').select('key, value');
    if (error) {
      console.info('Cloud: game config unavailable, using local defaults', reasonOf(error));
      return config;
    }
    for (const row of Array.isArray(data) ? data : []) {
      if (!row || typeof row.key !== 'string' || !row.key) continue;
      config[row.key] = row.value;
    }
  } catch (error) {
    console.info('Cloud: game config unavailable, using local defaults', reasonOf(error));
  }
  return config;
}

/**
 * Audit one successful purchase. The unique `transaction_id` makes the write
 * idempotent: replays, restores and retries never log the same sale twice.
 */
export async function recordPurchase(transactionId, productId) {
  const id = String(transactionId ?? '').trim();
  const product = String(productId ?? '').trim();
  if (!id || !product) return { online: false, ok: false, reason: 'invalid-purchase' };

  const connected = await cloud();
  if (!connected) return { online: false, ok: false, reason: 'offline' };
  if (!connected.userId) return noSession('purchase audit');

  try {
    const { error } = await connected.client.from('purchases').upsert(
      { user_id: connected.userId, transaction_id: id, product_id: product },
      { onConflict: 'transaction_id', ignoreDuplicates: true },
    );
    if (error) return cloudFailure('purchase audit', error);
    return { online: true, ok: true };
  } catch (error) {
    return cloudFailure('purchase audit', error);
  }
}

/** Last-chance save when the page is being hidden or closed. */
export function beaconSave(save, revision) {
  if (!navigator.sendBeacon) return false;
  try {
    const blob = new Blob([JSON.stringify(save)], { type: 'application/json' });
    return navigator.sendBeacon(`/api/save/beacon?revision=${encodeURIComponent(String(revision))}`, blob);
  } catch {
    return false;
  }
}
