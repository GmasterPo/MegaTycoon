/**
 * Authoritative save client.
 *
 * The server owns the save and the code table; the browser only asks. Every
 * response carrying a state replaces the in-memory game (see main.js), so a
 * rejected local edit cannot keep playing.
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
