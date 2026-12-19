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

import {
  BETA_DEFAULTS,
  CITY_GENERATION_DEFAULTS,
  CURRENCY_EXCHANGE_DEFAULTS,
  GAME_CONFIG_DEFAULTS,
  SUPPLY_CHAIN_DEFAULTS,
  betaFromRows,
  cityGenerationFromRows,
  cityMapOverridesFromRows,
  currencyExchangeFromRows,
  economyFromRows,
  normalizeBetaConfig,
  normalizeCityGenerationConfig,
  normalizeCityMapOverrides,
  normalizeCurrencyExchangeConfig,
  normalizeEconomyConfig,
  normalizePrestigeConfig,
  normalizeSupplyChainConfig,
  prestigeFromRows,
  supplyChainFromRows,
  PRESTIGE_TUNING_DEFAULTS,
} from '../data/config.js';
import { mapMechanicsFromRows, normalizeMapMechanicsConfig } from '../map/mechanics.js';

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
    return { online: true, json: body !== null, status: response.status, body };
  } catch {
    return { online: false, status: 0, body: null };
  } finally {
    window.clearTimeout(timeout);
  }
}

/**
 * Only the real game API answers with JSON. The Capacitor WebView answers its
 * own paths itself (index.html or 404), so a resolved fetch alone must never
 * be mistaken for a game server: with `serverOnline` true, main.js skips
 * Supabase entirely and the cloud save is never written.
 */
function isApiResponse(result) {
  return result.online && result.json && Boolean(result.body) && typeof result.body === 'object';
}

export async function loadSave() {
  const result = await request('/api/save');
  if (!isApiResponse(result)) return { online: false, save: null, revision: 0 };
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
  // A 404/405/501 (or any non-JSON reply) is the WebView answering its own
  // asset path, not the game server: report offline so main.js uses Supabase.
  if (!result.json || result.status === 404 || result.status === 405 || result.status === 501) {
    return { online: false };
  }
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

export function normalizePromoCode(code) {
  return String(code ?? '').trim().toUpperCase();
}

/**
 * Redeem a promo code through the server-side `redeem_promo_code` RPC.
 *
 * The local save is checked before any network work, and a definitive answer
 * from the RPC (`{ok:false,error}`) is returned as-is. A missing session or
 * a network/service failure returns `online:false` so the caller can fall back
 * to the existing server or on-device code table.
 */
export async function redeemPromoCode(rawCode, state = null) {
  const normalizedCode = normalizePromoCode(rawCode);
  if (!normalizedCode) {
    return { online: false, ok: false, reason: 'empty-code', error: 'Enter a promo code' };
  }
  const redeemed = Array.isArray(state?.redeemedCodes)
    ? state.redeemedCodes.map(normalizePromoCode)
    : [];
  if (redeemed.includes(normalizedCode)) {
    return { online: true, ok: false, reason: 'already-redeemed', error: 'Code already redeemed' };
  }

  if (reportsOffline()) console.info('Cloud: the platform reports offline, trying the promo RPC anyway');
  const { response, body, error, auth } = await restCall(
    'redeem_promo_code',
    `${REST_URL}/rpc/redeem_promo_code`,
    {
      method: 'POST',
      body: () => ({ input_code: normalizedCode }),
    },
  );

  if (auth || error) {
    return {
      online: false,
      ok: false,
      code: normalizedCode,
      reason: reasonOf(error),
    };
  }

  const payload = Array.isArray(body) ? body[0] : body;
  const errorText = typeof payload?.error === 'string'
    ? payload.error
    : typeof payload?.error?.message === 'string'
      ? payload.error.message
      : typeof payload?.message === 'string'
        ? payload.message
        : '';
  const specificError = errorText.trim();

  // A 5xx/404 is the RPC being unavailable, not a rejected code: fall back.
  if (!response.ok) {
    if (response.status === 429) {
      return { online: true, ok: false, reason: 'rate-limited', error: 'Too many codes — try again in a minute' };
    }
    if (response.status >= 500 || response.status === 404 || response.status === 401) {
      return {
        online: false,
        ok: false,
        code: normalizedCode,
        reason: specificError || `redeem_promo_code-${response.status}`,
      };
    }
    return {
      online: true,
      ok: false,
      code: normalizedCode,
      reason: 'rpc-rejected',
      error: specificError || 'Promo code service unavailable',
    };
  }

  if (!payload || typeof payload !== 'object') {
    return {
      online: false,
      ok: false,
      code: normalizedCode,
      reason: 'empty-rpc-response',
    };
  }
  if (payload.ok !== true) {
    return {
      online: true,
      ok: false,
      code: normalizedCode,
      reason: 'rejected',
      error: specificError || 'Invalid or inactive code',
    };
  }
  return {
    online: true,
    ok: true,
    code: normalizedCode,
    rewards: payload.rewards && typeof payload.rewards === 'object' ? payload.rewards : {},
    description: typeof payload.description === 'string' ? payload.description : '',
  };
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
/** Refresh well before expiry: a save must never carry an almost-dead JWT. */
const SESSION_SKEW_MS = 5 * 60 * 1000;

let sessionPromise = null;

/**
 * A hint for the log only, never a gate. Android's WebView reports
 * `navigator.onLine === false` when the manifest lacks ACCESS_NETWORK_STATE,
 * which used to make every cloud call return before any request was sent.
 */
const reportsOffline = () => {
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

/**
 * Persistent auth/session storage. In the Capacitor iOS WKWebView this is the
 * app's local storage, so the Supabase session survives app restarts.
 */
function storage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/* ------------------------------------------------------ live game config */

/** The last merged config, cached so a launch with no network keeps it. */
const CONFIG_CACHE_KEY = 'mct-game-config';

function readConfigCache() {
  try {
    const raw = storage()?.getItem(CONFIG_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

function writeConfigCache(config) {
  try {
    storage()?.setItem(CONFIG_CACHE_KEY, JSON.stringify(config));
  } catch {
    /* a blocked storage only costs the offline fallback */
  }
}

/** Merge a cached or remote beta config over the safe defaults (rewards too). */
function withBetaDefaults(config) {
  return {
    ...BETA_DEFAULTS,
    ...(config ?? {}),
    rewards: { ...BETA_DEFAULTS.rewards, ...(config?.rewards ?? {}) },
  };
}

/**
 * The cached tuning merged over the safe defaults, synchronously: boot applies
 * this before the first offline payout, then `fetchGameConfig` refreshes it.
 */
export function cachedGameConfig() {
  const cached = normalizeEconomyConfig(readConfigCache()?.economy);
  const cachedExchange = normalizeCurrencyExchangeConfig(readConfigCache()?.currencyExchange);
  const cachedSupply = normalizeSupplyChainConfig(readConfigCache()?.supplyChain);
  const cachedCity = normalizeCityGenerationConfig(readConfigCache()?.cityGeneration);
  const cachedCityMap = normalizeCityMapOverrides(readConfigCache()?.cityMapOverrides);
  const cachedMapMechanics = normalizeMapMechanicsConfig(readConfigCache()?.mapMechanics);
  const cachedPrestige = normalizePrestigeConfig(readConfigCache()?.prestige);
  const cachedBeta = normalizeBetaConfig(readConfigCache()?.beta);
  return {
    economy: { ...GAME_CONFIG_DEFAULTS.economy, ...cached },
    currencyExchange: { ...CURRENCY_EXCHANGE_DEFAULTS, ...cachedExchange },
    supplyChain: { ...SUPPLY_CHAIN_DEFAULTS, ...cachedSupply },
    cityGeneration: { ...CITY_GENERATION_DEFAULTS, ...cachedCity },
    cityMapOverrides: cachedCityMap,
    mapMechanics: cachedMapMechanics,
    prestige: { ...PRESTIGE_TUNING_DEFAULTS, ...cachedPrestige },
    beta: withBetaDefaults(cachedBeta),
  };
}

/** A real Supabase access token: three base64url parts, not a project key. */
function isJwt(token) {
  return typeof token === 'string' && token.split('.').length === 3 && token.length > 20;
}

function readSession() {
  try {
    const raw = storage()?.getItem(SESSION_KEY);
    if (!raw) return null;
    const session = JSON.parse(raw);
    // Only a real JWT is ever sent. A legacy or corrupt token would arrive at
    // the gateway as the `anon` role, which is exactly the 401 (42501) logged
    // against `player_saves`, so it is dropped here and replaced instead.
    if (!session || !isJwt(session.accessToken) || !session.userId) {
      writeSession(null);
      return null;
    }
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

/** The auth endpoints take the project key as their only credential. */
const authHeaders = () => ({
  apikey: SUPABASE_PUBLISHABLE_KEY,
  'Content-Type': 'application/json',
});

/**
 * REST takes both: the project key in `apikey` and the player's own JWT in
 * `Authorization`. Never the publishable key as a bearer, which the gateway
 * treats as the `anon` role and refuses on `player_saves` with 401 (42501).
 */
const restHeaders = (session) => ({
  apikey: SUPABASE_PUBLISHABLE_KEY,
  Authorization: `Bearer ${session.accessToken}`,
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
    headers: authHeaders(),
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
    headers: authHeaders(),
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
 * The earlier of the stored expiry and the token's own server-issued `exp`
 * claim, so a token that is already expired is refreshed instead of sent.
 */
function sessionExpiry(session) {
  const stored = Number(session?.expiresAt) || 0;
  let claim = 0;
  try {
    const payload = String(session?.accessToken ?? '').split('.')[1] ?? '';
    const json = atob(payload.replace(/-/g, '+').replace(/_/g, '/'));
    const exp = Number(JSON.parse(json)?.exp) || 0;
    claim = exp > 0 ? exp * 1000 : 0;
  } catch {
    claim = 0;
  }
  return stored && claim ? Math.min(stored, claim) : stored || claim;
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
  if (stored && sessionExpiry(stored) - SESSION_SKEW_MS > Date.now()) return Promise.resolve(stored);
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
    sessionExpiry(stored) - SESSION_SKEW_MS > Date.now()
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
async function restCall(label, path, { method = 'GET', prefer = null, body = null, session: ready = null } = {}) {
  const send = (session) => {
    const headers = restHeaders(session);
    if (prefer) headers.Prefer = prefer;
    return cloudFetch(typeof path === 'function' ? path(session) : path, {
      method,
      headers,
      body: typeof body === 'function' ? JSON.stringify(body(session)) : undefined,
    });
  };

  let session = ready;
  if (!session) {
    try {
      session = await authReady();
    } catch (error) {
      return { auth: true, error };
    }
  }
  // A request without a real JWT can only come back 401 (the gateway's `anon`
  // role), so it is never sent: the caller authenticates again instead.
  if (!isJwt(session?.accessToken) || !session.userId) {
    return { auth: true, error: new Error('no-session') };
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
      } else {
        console.info(`Supabase ${label}: recovered after signing in again`);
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
  if (reportsOffline()) console.info('Cloud: the platform reports offline, trying anyway');

  // The session is awaited and checked before the upsert, exactly as
  // `recordPurchase` does: both call `restCall`, so both send the same
  // `apikey` and `Authorization: Bearer <session.access_token>` headers.
  let session;
  try {
    session = await authReady();
  } catch (error) {
    return authFailure(error);
  }
  if (!isJwt(session?.accessToken) || !session.userId) {
    return authFailure(new Error('no-session'));
  }

  const updatedAt = new Date().toISOString();
  const { response, body, session: active, error, auth } = await restCall(
    'player_saves',
    `${REST_URL}/player_saves?on_conflict=user_id`,
    {
      method: 'POST',
      prefer: 'resolution=merge-duplicates,return=minimal',
      session,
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
  return { online: true, ok: true, updatedAt, userId: active.userId };
}

/**
 * Fetch this player's latest cloud save and compare it with the local one.
 *
 * Returns `newer: true` only when the cloud copy is strictly newer, so the
 * caller replaces a stale local save without ever discarding fresher progress.
 */
export async function loadFromCloud({ localSave = null, localUpdatedAt = 0 } = {}) {
  if (reportsOffline()) console.info('Cloud: the platform reports offline, trying anyway');

  // The session is awaited and checked before this query is built, so the read
  // always carries this player's authenticated JWT and `user_id`.
  let session;
  try {
    session = await authReady();
  } catch (error) {
    return { ...authFailure(error), save: null, newer: false };
  }
  if (!isJwt(session?.accessToken) || !session.userId) {
    return { ...authFailure(new Error('no-session')), save: null, newer: false };
  }

  const { response, body, session: active, error, auth } = await restCall(
    'player_saves',
    (session) => `${REST_URL}/player_saves?select=save_data,updated_at`
      + `&user_id=eq.${encodeURIComponent(session.userId)}`
      + '&order=updated_at.desc&limit=1',
    { session },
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
    return { online: true, ok: true, save: null, newer: false, updatedAt: 0, userId: active.userId };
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
    userId: active.userId,
    newer: updatedAt > localAt,
  };
}

/**
 * Fetch the live `game_config` table and merge it over the safe defaults.
 *
 * Same call as `supabase.from('game_config').select('*')`, over PostgREST: the
 * table is `key` / `value` / `updated_at`, and this build reads the
 * `economy` row (`{ offlineCapHours, incomeMultiplier }`). The merged config
 * is cached in localStorage, so a launch with no network keeps the last known
 * tuning instead of reverting to the built-in numbers.
 */
export async function fetchGameConfig() {
  const defaults = GAME_CONFIG_DEFAULTS.economy;
  const exchangeDefaults = CURRENCY_EXCHANGE_DEFAULTS;
  const supplyDefaults = SUPPLY_CHAIN_DEFAULTS;
  const cached = normalizeEconomyConfig(readConfigCache()?.economy);
  const cachedExchange = normalizeCurrencyExchangeConfig(readConfigCache()?.currencyExchange);
  const cachedSupply = normalizeSupplyChainConfig(readConfigCache()?.supplyChain);
  const cachedCity = normalizeCityGenerationConfig(readConfigCache()?.cityGeneration);
  const cachedCityMap = normalizeCityMapOverrides(readConfigCache()?.cityMapOverrides);
  const cachedMapMechanics = normalizeMapMechanicsConfig(readConfigCache()?.mapMechanics);
  const cachedPrestige = normalizePrestigeConfig(readConfigCache()?.prestige);
  const cachedBeta = normalizeBetaConfig(readConfigCache()?.beta);
  const fallback = () => ({
    economy: { ...defaults, ...cached },
    currencyExchange: { ...exchangeDefaults, ...cachedExchange },
    supplyChain: { ...supplyDefaults, ...cachedSupply },
    cityGeneration: { ...CITY_GENERATION_DEFAULTS, ...cachedCity },
    cityMapOverrides: cachedCityMap,
    mapMechanics: cachedMapMechanics,
    prestige: { ...PRESTIGE_TUNING_DEFAULTS, ...cachedPrestige },
    beta: withBetaDefaults(cachedBeta),
    source: Object.keys(cached).length || Object.keys(cachedExchange).length || Object.keys(cachedSupply).length || Object.keys(cachedCity).length || Object.keys(cachedCityMap).length || Object.keys(cachedMapMechanics).length || Object.keys(cachedPrestige).length ? 'cache' : 'defaults',
  });
  if (reportsOffline()) console.info('Cloud: the platform reports offline, trying anyway');

  // Authenticated first, like every other cloud call.
  const { response, body, error, auth } = await restCall(
    'game_config',
    `${REST_URL}/game_config?select=*`,
  );
  if (auth || error) {
    console.error('Supabase game_config error:', error);
    return fallback();
  }
  if (!response.ok) {
    console.error('Supabase game_config error:', errorFrom('game_config', response.status, body));
    return fallback();
  }

  const rows = Array.isArray(body) ? body : [];
  // The table is key/value: `economy` holds an object, while settings like
  // `lifetime_offline_cap_hours` are their own rows with a bare number. Every
  // row is merged, so the separate lifetime row is no longer ignored.
  console.log(
    '[game_config] rows:',
    rows.map((entry) => entry?.key).filter(Boolean).join(', ') || '(none)',
  );
  const remote = economyFromRows(rows);
  const remoteExchange = currencyExchangeFromRows(rows);
  const remoteSupply = supplyChainFromRows(rows);
  const remoteCity = cityGenerationFromRows(rows);
  const remoteCityMap = cityMapOverridesFromRows(rows);
  const remoteMapMechanics = mapMechanicsFromRows(rows);
  const remotePrestige = prestigeFromRows(rows);
  const remoteBeta = betaFromRows(rows);
  // No tuning values yet: the built-in defaults ARE the live values, and a
  // stale cache must not be applied over a table that was just read.
  if (!Object.keys(remote).length && !Object.keys(remoteExchange).length && !Object.keys(remoteSupply).length && !Object.keys(remoteCity).length && !Object.keys(remoteCityMap).length && !Object.keys(remoteMapMechanics).length && !Object.keys(remotePrestige).length && !Object.keys(remoteBeta).length) {
    return {
      economy: { ...defaults },
      currencyExchange: { ...exchangeDefaults },
      supplyChain: { ...supplyDefaults },
      cityGeneration: { ...CITY_GENERATION_DEFAULTS },
      cityMapOverrides: {},
      mapMechanics: normalizeMapMechanicsConfig({}),
      prestige: { ...PRESTIGE_TUNING_DEFAULTS },
      beta: withBetaDefaults({}),
      source: 'defaults',
    };
  }
  console.log('[game_config] parsed economy:', JSON.stringify(remote));
  console.log('[game_config] parsed currency_exchange:', JSON.stringify(remoteExchange));
  console.log('[game_config] parsed supply_chain_routes:', JSON.stringify(remoteSupply));
  console.log('[game_config] parsed city_generation_config:', JSON.stringify(remoteCity));
  console.log('[game_config] parsed city_map_overrides:', JSON.stringify(remoteCityMap));
  console.log('[game_config] parsed map_mechanics_config:', JSON.stringify(remoteMapMechanics));
  console.log('[game_config] parsed prestige:', JSON.stringify(remotePrestige));
  console.log('[game_config] parsed beta:', JSON.stringify(remoteBeta));
  const config = {
    economy: { ...defaults, ...remote },
    currencyExchange: { ...exchangeDefaults, ...remoteExchange },
    supplyChain: { ...supplyDefaults, ...remoteSupply },
    cityGeneration: { ...CITY_GENERATION_DEFAULTS, ...remoteCity },
    cityMapOverrides: remoteCityMap,
    mapMechanics: Object.keys(remoteMapMechanics).length ? normalizeMapMechanicsConfig(remoteMapMechanics) : normalizeMapMechanicsConfig({}),
    prestige: { ...PRESTIGE_TUNING_DEFAULTS, ...remotePrestige },
    beta: withBetaDefaults(remoteBeta),
    source: 'remote',
  };
  writeConfigCache(config);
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
  if (reportsOffline()) console.info('Cloud: the platform reports offline, trying anyway');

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

/* ------------------------------------------------------ Google accounts */

/**
 * Native Google Sign-In, linked to the anonymous Supabase player.
 *
 * New players keep the silent anonymous sign-in above: no dialog, no account.
 * Linking is opt-in, and Supabase links the Google identity to the *existing*
 * anonymous user, so `user_id` never changes and the rows in `player_saves`
 * and `purchases` stay attached to this player.
 *
 * The ID token comes from the Capacitor plugin through the injected global,
 * never from an imported module: `js/` stays dependency-free and a browser
 * reports `not-native` instead of failing to load.
 */
/**
 * Web/server Google OAuth client ID, used by Android and as the server client
 * ID on iOS.
 */
export const GOOGLE_WEB_CLIENT_ID = '806547347284-btsaa3a6atf95dkuvg0qr7mu9svgsprd.apps.googleusercontent.com';

/**
 * iOS Google OAuth client ID.
 * TODO: Replace with the production iOS OAuth client ID. Its prefix must match
 * the reversed client ID URL scheme in mobile-wrapper/ios/App/App/Info.plist
 * (com.googleusercontent.apps.<prefix>).
 */
export const GOOGLE_IOS_CLIENT_ID = 'REPLACE_WITH_IOS_CLIENT_ID.apps.googleusercontent.com';

let accountCache = { isAnonymous: true, email: null, userId: null };
let accountPromise = null;
let googleInit = null;

/** The last known account state for rendering: never waits on the network. */
export function accountStatus() {
  const session = readSession();
  return {
    isAnonymous: accountCache.isAnonymous,
    email: accountCache.email,
    userId: accountCache.userId ?? session?.userId ?? null,
  };
}

function socialLogin() {
  try {
    const plugins = globalThis.Capacitor?.Plugins ?? null;
    return plugins?.SocialLogin ?? plugins?.SocialLoginPlugin ?? null;
  } catch {
    return null;
  }
}

/** Native platform reported by Capacitor ('android', 'ios' or 'web'). */
function nativePlatform() {
  try {
    const bridge = globalThis.Capacitor ?? globalThis.window?.Capacitor;
    if (!bridge?.isNativePlatform?.()) return 'web';
    return bridge.getPlatform?.() === 'ios' ? 'ios' : 'android';
  } catch {
    return 'web';
  }
}

/**
 * `SocialLogin.login({ provider: 'google' })` resolves to
 * `{ result: { idToken, accessToken: { token } | null, profile } }` on Android
 * (Credential Manager) and iOS (Google Sign-In). The plugin is initialized
 * once, lazily with the client IDs for the current platform; a failed
 * initialization is retried on the next attempt instead of being cached.
 */
async function googleTokens() {
  const plugin = socialLogin();
  if (!plugin || typeof plugin.login !== 'function') throw new Error('google-not-native');
  if (!googleInit) {
    // iOS needs its own OAuth client ID and the web client ID as the server
    // client. Android uses only webClientId. TODO: Replace the iOS placeholder
    // with the production iOS client ID before shipping iOS sign-in.
    const google = nativePlatform() === 'ios'
      ? { iOSClientId: GOOGLE_IOS_CLIENT_ID, iOSServerClientId: GOOGLE_WEB_CLIENT_ID }
      : { webClientId: GOOGLE_WEB_CLIENT_ID };
    googleInit = Promise.resolve(
      plugin.initialize({ google }),
    ).catch((error) => {
      googleInit = null;
      throw error;
    });
  }
  await googleInit;
  const response = await plugin.login({ provider: 'google' });
  const result = response?.result ?? response ?? {};
  const idToken = typeof result.idToken === 'string' ? result.idToken : null;
  if (!idToken) throw new Error('google-no-id-token');
  const accessToken = typeof result.accessToken === 'string'
    ? result.accessToken
    : typeof result.accessToken?.token === 'string' ? result.accessToken.token : null;
  return { idToken, accessToken };
}

/** A native failure, classified so the UI can explain it plainly. */
function googleFailure(error) {
  const message = String(error?.message ?? error ?? '').toLowerCase();
  console.error('Google sign-in error:', error);
  if (message.includes('cancel')) return { ok: false, reason: 'cancelled', error };
  if (message.includes('not-native') || message.includes('unimplemented') || message.includes('not implemented')) {
    return { ok: false, reason: 'not-native', error };
  }
  if (message.includes('no-id-token') || message.includes('idtoken')) {
    return { ok: false, reason: 'google-no-id-token', error };
  }
  return { ok: false, reason: 'google-failed', error };
}

async function fetchAccount() {
  let session;
  try {
    session = await authReady();
  } catch (error) {
    return { ...authFailure(error), isAnonymous: true, email: null, userId: null };
  }
  const { response, body } = await cloudFetch(`${AUTH_URL}/user`, { headers: restHeaders(session) });
  if (!response.ok) {
    console.error('Supabase account error:', errorFrom('account', response.status, body));
    return { ...accountStatus(), ok: false, reason: `account-${response.status}` };
  }
  accountCache = {
    isAnonymous: body?.is_anonymous === true || !body?.email,
    email: typeof body?.email === 'string' && body.email ? body.email : null,
    userId: body?.id ?? session.userId,
  };
  return { ...accountCache, online: true, ok: true };
}

/**
 * Refresh the cached account state (`{ isAnonymous, email, userId }`). Shared
 * by concurrent callers, and never fatal to the game.
 */
export async function refreshAccountStatus() {
  if (accountPromise) return accountPromise;
  accountPromise = fetchAccount().finally(() => {
    accountPromise = null;
  });
  return accountPromise;
}

/**
 * Link Google to the active anonymous player: the same `user_id`, so the
 * existing `player_saves` row and purchases stay this player's. Both tokens go
 * to the same `/token?grant_type=id_token` endpoint `linkIdentity({ token })`
 * uses, with `link_identity: true`, so no browser redirect is needed.
 * Requires "Manual Linking" in the Supabase Auth settings.
 */
export async function linkGoogleAccount() {
  let session;
  try {
    session = await authReady();
  } catch (error) {
    return authFailure(error);
  }
  if (!isJwt(session?.accessToken) || !session.userId) {
    return authFailure(new Error('no-session'));
  }

  let tokens;
  try {
    tokens = await googleTokens();
  } catch (error) {
    return googleFailure(error);
  }

  let response;
  let body;
  try {
    ({ response, body } = await cloudFetch(`${AUTH_URL}/token?grant_type=id_token`, {
      method: 'POST',
      headers: { ...restHeaders(session) },
      body: JSON.stringify({
        provider: 'google',
        id_token: tokens.idToken,
        access_token: tokens.accessToken ?? undefined,
        link_identity: true,
      }),
    }));
  } catch (error) {
    return { ok: false, reason: reasonOf(cloudError('link', error)) };
  }

  if (!response.ok) {
    const message = String(body?.msg ?? body?.message ?? body?.error_description ?? '').toLowerCase();
    console.error('Supabase link error:', errorFrom('link', response.status, body));
    if (String(body?.code ?? '') === 'identity_already_exists' || message.includes('already')) {
      return { ok: false, reason: 'already-linked', body };
    }
    if (message.includes('manual linking') || message.includes('manual_linking')) {
      return { ok: false, reason: 'linking-disabled', body };
    }
    return { ok: false, reason: reasonOf(errorFrom('link', response.status, body)), body };
  }

  // Supabase links the identity to the signed-in user: the player id must not
  // move, or the cloud save and purchases would be left behind.
  const linked = keepSession(body, session.userId);
  if (linked.userId !== session.userId) {
    console.error('Supabase link changed the player id:', {
      before: session.userId,
      after: linked.userId,
    });
  }
  await refreshAccountStatus();
  return { ok: true, userId: linked.userId, status: accountStatus() };
}

/**
 * Recover on a reinstall or a new device: sign in with Google, then pull that
 * account's `player_saves` row so the caller can replace a stale local save.
 * A Google identity that was never linked signs in as a new, empty player.
 */
export async function recoverGoogleAccount() {
  let tokens;
  try {
    tokens = await googleTokens();
  } catch (error) {
    return googleFailure(error);
  }

  let response;
  let body;
  try {
    ({ response, body } = await cloudFetch(`${AUTH_URL}/token?grant_type=id_token`, {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({
        provider: 'google',
        id_token: tokens.idToken,
        access_token: tokens.accessToken ?? undefined,
      }),
    }));
  } catch (error) {
    return { ok: false, reason: reasonOf(cloudError('recover', error)) };
  }

  if (!response.ok) {
    const message = String(body?.msg ?? body?.message ?? body?.error_description ?? '').toLowerCase();
    console.error('Supabase recover error:', errorFrom('recover', response.status, body));
    if (message.includes('provider is not enabled') || message.includes('disabled')) {
      return { ok: false, reason: 'sign-in-disabled', body };
    }
    return { ok: false, reason: reasonOf(errorFrom('recover', response.status, body)), body };
  }

  let session;
  try {
    session = keepSession(body);
  } catch (error) {
    return authFailure(error);
  }
  await refreshAccountStatus();

  const cloud = await loadFromCloud({ localSave: null, localUpdatedAt: 0 });
  if (cloud.save) {
    return { ok: true, save: cloud.save, updatedAt: cloud.updatedAt ?? 0, userId: session.userId, status: accountStatus() };
  }
  // No row yet (never linked, or a new Google player): the local save is
  // uploaded on the next save, so nothing is silently lost.
  return { ok: true, save: null, updatedAt: 0, userId: session.userId, status: accountStatus() };
}

/**
 * Forget the linked Google session on this device. Local progress stays put;
 * the next cloud call creates a fresh anonymous player unless the player
 * signs back in with Google.
 */
export function signOutAccount() {
  writeSession(null);
  accountCache = { isAnonymous: true, email: null, userId: null };
  googleInit = null;
  return { ok: true, status: accountStatus() };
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
