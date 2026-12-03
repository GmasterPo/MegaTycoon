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
 * Supabase over plain HTTPS: the same zero-dependency rule as the rest of the
 * game. Nothing is imported at runtime, so no module load can fail on a device
 * and the only network calls are the ones below.
 *
 * The player signs in anonymously (no email, no form; `is_anonymous` users) and
 * the save, the live config and the purchase audit go straight to PostgREST:
 *
 *   player_saves   user_id (PK), save_data (jsonb), updated_at
 *   purchases      user_id, transaction_id (unique), product_id
 *   game_config    key, value
 *
 * `console.error` is deliberate: a silent row-level-security refusal or a
 * schema mismatch would otherwise look exactly like a save that synced while
 * `player_saves` stayed empty.
 */
const SUPABASE_URL = 'https://upnxowqygnyshxfmibli.supabase.co';
/** Publishable key: designed to ship in the client, protected by row-level security. */
const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_w80Z2ILqhgNt3o0JJHT60Q_S1JFvklk';
const AUTH_URL = `${SUPABASE_URL}/auth/v1`;
const REST_URL = `${SUPABASE_URL}/rest/v1`;
/** The anonymous player, kept across launches so one player owns one row. */
const SESSION_KEY = 'mct-cloud-session';
const CLOUD_TIMEOUT_MS = 8000;
/** Refresh a little early so a request never carries an expiring token. */
const SESSION_SKEW_MS = 60000;

let sessionPromise = null;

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

/** A failed anonymous sign-in: reported, never fatal to the game. */
const authFailure = (error) => {
  console.error('Supabase auth error:', error);
  return { online: false, ok: false, reason: reasonOf(error) };
};

/** A failed cloud request, logged where a developer can see the real cause. */
const cloudError = (label, error, status = 0, body = null) => {
  console.error(`Supabase ${label} error:`, error, { status, body });
  return error;
};

function errorFrom(label, status, body) {
  const error = new Error(body?.message ?? body?.msg ?? `${label}-${status}`);
  error.code = body?.code ?? `HTTP ${status}`;
  error.details = body?.details ?? null;
  error.hint = body?.hint ?? null;
  return cloudError(label, error, status, body);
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

function storage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

function readSession() {
  try {
    const raw = storage()?.getItem(SESSION_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw);
    if (!session || typeof session.accessToken !== 'string' || !session.userId) return null;
    return session;
  } catch {
    return null;
  }
}

function writeSession(session) {
  try {
    if (session) storage()?.setItem(SESSION_KEY, JSON.stringify(session));
    else storage()?.removeItem(SESSION_KEY);
  } catch {
    /* a blocked storage only costs a fresh anonymous player next launch */
  }
}

async function cloudFetch(path, options = {}) {
  const controller = new AbortController();
  const timer = globalThis.setTimeout(() => controller.abort(), CLOUD_TIMEOUT_MS);
  try {
    const response = await fetch(path, { ...options, signal: controller.signal });
    let body = null;
    try {
      body = await response.json();
    } catch {
      body = null;
    }
    return { response, body };
  } finally {
    globalThis.clearTimeout(timer);
  }
}

const authHeaders = (token) => ({
  apikey: SUPABASE_PUBLISHABLE_KEY,
  Authorization: `Bearer ${token ?? SUPABASE_PUBLISHABLE_KEY}`,
  'Content-Type': 'application/json',
});

/** Keep exactly what the next launch needs to reuse the same player. */
function keepSession(body, fallbackUserId = null) {
  const accessToken = body?.access_token;
  const userId = body?.user?.id ?? fallbackUserId;
  if (!accessToken || !userId) throw new Error('supabase-auth-empty');
  const expiresIn = Number(body?.expires_in) || 3600;
  const session = {
    accessToken,
    refreshToken: body?.refresh_token ?? null,
    userId,
    expiresAt: Date.parse(body?.expires_at ?? '') || Date.now() + expiresIn * 1000,
  };
  writeSession(session);
  return session;
}

/** Anonymous sign-in: `POST /auth/v1/signup` with no email creates an anon user. */
async function signInAnonymously() {
  const { response, body } = await cloudFetch(`${AUTH_URL}/signup`, {
    method: 'POST',
    headers: authHeaders(null),
    body: '{}',
  });
  if (!response.ok) {
    throw new Error(body?.msg ?? body?.message ?? body?.error_description ?? `signup-${response.status}`);
  }
  const session = keepSession(body);
  console.info('Cloud: signed in anonymously', session.userId);
  return session;
}

async function refreshSession(session) {
  if (!session.refreshToken) return signInAnonymously();
  const { response, body } = await cloudFetch(`${AUTH_URL}/token?grant_type=refresh_token`, {
    method: 'POST',
    headers: authHeaders(null),
    body: JSON.stringify({ refresh_token: session.refreshToken }),
  });
  if (!response.ok) {
    console.info('Cloud: session refresh failed, signing in again', body?.msg ?? body?.error_description ?? response.status);
    writeSession(null);
    return signInAnonymously();
  }
  return keepSession(body, session.userId);
}

/**
 * The one authentication promise every cloud call awaits.
 *
 * A stored session is reused until it is about to expire; otherwise the single
 * in-flight sign-in/refresh is shared, so two saves can never start two
 * sign-ins and no request is ever built before a JWT exists.
 */
function authReady() {
  const stored = readSession();
  if (stored && stored.expiresAt - SESSION_SKEW_MS > Date.now()) return Promise.resolve(stored);
  return startAuth(stored);
}

/** Start (or join) the sign-in/refresh, and never cache a failed one. */
function startAuth(stored) {
  if (sessionPromise) return sessionPromise;
  sessionPromise = (stored ? refreshSession(stored) : signInAnonymously())
    .then((session) => {
      sessionPromise = null;
      return session;
    })
    .catch((error) => {
      sessionPromise = null;
      throw error;
    });
  return sessionPromise;
}

/**
 * Replace a JWT that Supabase rejected, shared by every caller that hit the
 * same 401: the first recovery signs in again, the others reuse the token it
 * stored instead of creating another anonymous player.
 */
function reauthorize(rejectedToken) {
  const stored = readSession();
  if (
    stored &&
    stored.accessToken !== rejectedToken &&
    stored.expiresAt - SESSION_SKEW_MS > Date.now()
  ) {
    return Promise.resolve(stored);
  }
  if (stored && stored.accessToken === rejectedToken) writeSession(null);
  return startAuth(stored?.refreshToken ? stored : null);
}

/**
 * One REST call that is always authenticated: `authReady()` is awaited before
 * the URL or body is built, so no request can carry a missing JWT. A 401 (an
 * expired, revoked or clock-skewed token) signs in again once and replays the
 * same call, which closes the race between a refresh and a save.
 */
async function restCall(label, path, { method = 'GET', prefer = null, body = null } = {}) {
  const send = (session) => {
    const headers = authHeaders(session.accessToken);
    if (prefer) headers.Prefer = prefer;
    return cloudFetch(typeof path === 'function' ? path(session) : path, {
      method,
      headers,
      body: typeof body === 'function' ? JSON.stringify(body(session)) : undefined,
    });
  };

  let session;
  try {
    session = await authReady();
  } catch (error) {
    return { auth: true, error };
  }

  try {
    let result = await send(session);
    if (result.response.status === 401) {
      console.error(`Supabase ${label} rejected the token:`, {
        status: result.response.status,
        body: result.body,
      });
      try {
        session = await reauthorize(session.accessToken);
      } catch (error) {
        return { auth: true, error };
      }
      result = await send(session);
      if (result.response.status === 401) {
        console.error(`Supabase ${label} is still unauthorized after signing in again:`, {
          status: result.response.status,
          body: result.body,
        });
      }
    }
    return { ...result, session };
  } catch (error) {
    return { error };
  }
}

/**
 * Upsert this player's save into `player_saves`: the payload keys are exactly
 * the table columns, and `on_conflict=user_id` targets the primary key, so a
 * second save updates the same row instead of adding another.
 */
export async function saveToCloud(saveData) {
  if (!saveData || typeof saveData !== 'object') return { online: false, ok: false, reason: 'no-save' };
  if (isOffline()) return { online: false, ok: false, reason: 'offline' };

  const updatedAt = new Date().toISOString();
  // `restCall` awaits the anonymous session first, so the upsert below always
  // runs with an authenticated JWT and the payload carries that player's id.
  const { response, body, session, error, auth } = await restCall(
    'player_saves',
    `${REST_URL}/player_saves?on_conflict=user_id`,
    {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=minimal',
      body: (session) => ({
        user_id: session.userId,
        save_data: saveData,
        updated_at: updatedAt,
      }),
    },
  );

  if (auth) return authFailure(error);
  if (error) {
    console.error('Supabase player_saves error:', error);
    return { online: false, ok: false, reason: reasonOf(error) };
  }
  if (!response.ok) {
    const failure = new Error(body?.message ?? body?.msg ?? `player_saves-${response.status}`);
    failure.code = body?.code ?? `HTTP ${response.status}`;
    failure.details = body?.details ?? null;
    failure.hint = body?.hint ?? null;
    console.error('Supabase player_saves error:', failure, { status: response.status, body });
    return { online: true, ok: false, reason: reasonOf(failure) };
  }
  return { online: true, ok: true, updatedAt, userId: session.userId };
}

/**
 * Fetch this player's latest cloud save and compare it with the local one.
 *
 * Returns `newer: true` only when the cloud copy is strictly newer, so the
 * caller replaces a stale local save without ever discarding fresher progress.
 */
export async function loadFromCloud({ localSave = null, localUpdatedAt = 0 } = {}) {
  if (isOffline()) {
    return { online: false, ok: false, save: null, newer: false, reason: 'offline' };
  }

  // `restCall` awaits the anonymous session before this query is built, so the
  // read always carries a valid JWT and this player's `user_id`.
  const { response, body, session, error, auth } = await restCall(
    'player_saves',
    (session) => `${REST_URL}/player_saves?select=save_data,updated_at`
      + `&user_id=eq.${encodeURIComponent(session.userId)}`
      + '&order=updated_at.desc&limit=1',
  );

  if (auth) return { ...authFailure(error), save: null, newer: false };
  if (error) {
    return { online: false, ok: false, save: null, newer: false, reason: reasonOf(error) };
  }
  if (!response.ok) {
    return {
      online: true,
      ok: false,
      save: null,
      newer: false,
      reason: reasonOf(errorFrom('player_saves', response.status, body)),
    };
  }

  const row = Array.isArray(body) ? body[0] : null;
  if (!row?.save_data) {
    return { online: true, ok: true, save: null, newer: false, updatedAt: 0, userId: session.userId };
  }

  const updatedAt = timestampOf(row.updated_at);
  const localAt = Math.max(
    timestampOf(localUpdatedAt),
    timestampOf(localSave?.lastSeenAt ?? localSave?.lastTickAt),
  );
  return {
    online: true,
    ok: true,
    save: row.save_data,
    updatedAt,
    localUpdatedAt: localAt,
    userId: session.userId,
    newer: updatedAt > localAt,
  };
}

/**
 * Read every `game_config` row into a flat key-value map (`config.economy`).
 * Returns the supplied defaults whenever the table cannot be read.
 */
export async function fetchGameConfig(fallback = {}) {
  const config = fallback && typeof fallback === 'object' ? { ...fallback } : {};
  if (isOffline()) return config;

  // Authenticated first, like every other cloud call.
  const { response, body, error, auth } = await restCall(
    'game_config',
    `${REST_URL}/game_config?select=key,value`,
  );
  if (auth || error) {
    console.error('Supabase game_config error:', error);
    return config;
  }
  if (!response.ok) {
    console.error('Supabase game_config error:', errorFrom('game_config', response.status, body));
    return config;
  }
  for (const row of Array.isArray(body) ? body : []) {
    if (!row || typeof row.key !== 'string' || !row.key) continue;
    config[row.key] = row.value;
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
  if (isOffline()) return { online: false, ok: false, reason: 'offline' };

  // Authenticated first, keyed to that player: the unique `transaction_id`
  // keeps replays, restores and retries from logging the same sale twice.
  const { response, body, error, auth } = await restCall(
    'purchases',
    `${REST_URL}/purchases?on_conflict=transaction_id`,
    {
      method: 'POST',
      prefer: 'resolution=ignore-duplicates,return=minimal',
      body: (session) => ({
        user_id: session.userId,
        transaction_id: id,
        product_id: product,
      }),
    },
  );

  if (auth) return authFailure(error);
  if (error) return { online: false, ok: false, reason: reasonOf(error) };
  if (!response.ok) {
    return { online: true, ok: false, reason: reasonOf(errorFrom('purchases', response.status, body)) };
  }
  return { online: true, ok: true };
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
