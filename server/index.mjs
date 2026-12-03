/**
 * Mega City Tycoon server.
 *
 * The PWA shell is static, but the save is server-owned:
 * - an HttpOnly random session cookie identifies the player,
 * - GET  /api/save returns the stored state and revision,
 * - PUT  /api/save stores a validated state (stale revisions are refused),
 * - POST /api/save/beacon accepts a keepalive save from sendBeacon,
 * - POST /api/codes redeems a server-only code into the stored state.
 *
 * The server never ships a code and never trusts a client balance: the
 * accounting in server/validate.mjs rejects edits that the game did not perform.
 */

import http from 'node:http';
import path from 'node:path';
import { randomBytes } from 'node:crypto';
import { readFile, stat, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

import { buildCodeIndex, grantFor } from './codes.mjs';
import { prestigeInfo } from '../js/core/meta.js';
import {
  applyCodeGrants,
  authorizedResetOffsets,
  bootstrapOffsets,
  validateSave,
} from './validate.mjs';
import { newToken, openStore } from './store.mjs';

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)));
const DATA_DIR = process.env.MCT_DATA_DIR || path.join(ROOT, 'server', 'data');
const PORT = Number(process.env.PORT ?? 3000);
const MAX_BODY = 5 * 1024 * 1024;
const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT = 30;
const COOKIE = 'mct_player';
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

async function readPepper() {
  if (process.env.CODE_PEPPER) return process.env.CODE_PEPPER;
  const file = path.join(DATA_DIR, 'pepper');
  try {
    return (await readFile(file, 'utf8')).trim();
  } catch {
    const pepper = randomBytes(32).toString('hex');
    await writeFile(file, pepper, { mode: 0o600 });
    return pepper;
  }
}

const store = await openStore(DATA_DIR);
const pepper = await readPepper();
const codeIndex = buildCodeIndex(pepper);
const rates = new Map();

function json(res, status, body) {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'Content-Length': Buffer.byteLength(text),
  });
  res.end(text);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('body-too-large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function parseCookies(header) {
  const cookies = {};
  for (const part of String(header ?? '').split(';')) {
    const index = part.indexOf('=');
    if (index < 0) continue;
    const name = part.slice(0, index).trim();
    if (!name) continue;
    cookies[name] = decodeURIComponent(part.slice(index + 1).trim());
  }
  return cookies;
}

function cookiesHeader(token, secure) {
  const flags = `Path=/; HttpOnly; SameSite=Lax; Max-Age=31536000${secure ? '; Secure' : ''}`;
  return `${COOKIE}=${encodeURIComponent(token)}; ${flags}`;
}

function revisionOf(req) {
  const match = String(req.headers['if-match'] ?? '').replace(/^W\//, '').replace(/"/g, '').trim();
  const value = Number(match);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function rateLimited(token) {
  const now = Date.now();
  const list = (rates.get(token) ?? []).filter((at) => now - at < RATE_WINDOW_MS);
  if (list.length >= RATE_LIMIT) {
    rates.set(token, list);
    return true;
  }
  list.push(now);
  rates.set(token, list);
  return false;
}

/**
 * Same-origin check for mutations. A TLS-terminating preview proxy forwards
 * its own Host, so the browser's fetch metadata and the forwarded host are also
 * accepted. A missing Origin is a same-origin or non-browser request.
 */
function sameOrigin(req) {
  const origin = req.headers.origin;
  if (!origin) return true;
  if (req.headers['sec-fetch-site'] === 'same-origin') return true;
  let originHost;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }
  const hosts = String(req.headers['x-forwarded-host'] ?? req.headers.host ?? '')
    .split(',')
    .map((part) => part.trim());
  if (hosts.includes(originHost)) return true;
  return originHost === 'localhost' || originHost.startsWith('127.0.0.1');
}

async function playerFor(req, res) {
  const cookie = parseCookies(req.headers.cookie);
  let token = cookie[COOKIE];
  let player = token ? await store.read(token) : null;
  if (!player) {
    token = newToken();
    player = {
      revision: 0,
      save: null,
      offsets: null,
      prestigeLevel: 0,
      createdAt: Date.now(),
      updatedAt: Date.now(),
    };
    await store.write(token, player);
    const secure = Boolean(req.socket.encrypted) || req.headers['x-forwarded-proto'] === 'https';
    res.setHeader('Set-Cookie', cookiesHeader(token, secure));
  }
  return { token, player };
}

function canonical(player) {
  return {
    ok: false,
    revision: player.revision,
    save: player.save,
    errors: ['stale-revision'],
  };
}

/**
 * Validate and store a candidate save. Returns null on success, or the 409 body
 * with the last trusted save when the candidate is rejected.
 */
async function acceptSave(req, token, player, save, revision) {
  if (revision === null || revision !== player.revision) {
    return { status: 409, body: canonical(player) };
  }
  if (!player.offsets) {
    player.offsets = bootstrapOffsets(save);
  }
  // A prestige level only moves through a server authorization issued from the
  // last trusted save. Any other level change is refused, never carried.
  const incomingLevel = Number(save?.world?.prestigeLevel) || 0;
  let offsets = player.offsets;
  let consumesAuthorization = false;
  if (incomingLevel !== player.prestigeLevel) {
    offsets = authorizedResetOffsets(save, player.pendingPrestige);
    if (!offsets) {
      return {
        status: 409,
        body: {
          ok: false,
          revision: player.revision,
          save: player.save,
          errors: [player.pendingPrestige ? 'prestige-unauthorized-gems' : 'prestige-not-authorized'],
        },
      };
    }
    consumesAuthorization = true;
  }
  const check = validateSave(save, offsets);
  if (!check.ok) {
    return { status: 409, body: { ok: false, revision: player.revision, save: player.save, errors: check.errors.slice(0, 8) } };
  }
  player.offsets = offsets;
  player.pendingPrestige = consumesAuthorization ? null : player.pendingPrestige;
  player.save = save;
  player.revision += 1;
  player.prestigeLevel = incomingLevel;
  player.updatedAt = Date.now();
  await store.write(token, player);
  return null;
}

async function handleApi(req, res, url) {
  if (!sameOrigin(req) && req.method !== 'GET') {
    json(res, 403, { ok: false, reason: 'cross-origin' });
    return;
  }
  const { token, player } = await playerFor(req, res);

  if (req.method === 'GET' && url.pathname === '/api/save') {
    json(res, 200, { ok: true, revision: player.revision, save: player.save });
    return;
  }

  if (req.method === 'PUT' && url.pathname === '/api/save') {
    let save;
    try {
      save = JSON.parse(await readBody(req));
    } catch {
      json(res, 400, { ok: false, reason: 'invalid-json' });
      return;
    }
    const rejected = await acceptSave(req, token, player, save, revisionOf(req));
    if (rejected) {
      json(res, rejected.status, rejected.body);
      return;
    }
    json(res, 200, { ok: true, revision: player.revision });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/save/beacon') {
    const revision = Number(url.searchParams.get('revision'));
    let save;
    try {
      save = JSON.parse(await readBody(req));
    } catch {
      json(res, 400, { ok: false, reason: 'invalid-json' });
      return;
    }
    const rejected = await acceptSave(req, token, player, save, Number.isSafeInteger(revision) ? revision : null);
    json(res, rejected ? rejected.status : 200, rejected ? rejected.body : { ok: true, revision: player.revision });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/prestige') {
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      json(res, 400, { ok: false, reason: 'invalid-json' });
      return;
    }
    // Accept the current save first: the authorization is based on a trusted,
    // validated state, never on numbers the client only claims.
    const rejected = await acceptSave(req, token, player, body?.save, revisionOf(req));
    if (rejected) {
      json(res, rejected.status, rejected.body);
      return;
    }
    const info = prestigeInfo(player.save);
    if (!info.eligible) {
      json(res, 409, {
        ok: false,
        reason: 'not-eligible',
        revision: player.revision,
        info: { remaining: info.remaining, requirement: info.requirement },
      });
      return;
    }
    player.pendingPrestige = {
      toLevel: info.nextLevel,
      gems: Number(player.save?.wallets?.gems?.balance) || 0,
    };
    player.updatedAt = Date.now();
    await store.write(token, player);
    json(res, 200, {
      ok: true,
      revision: player.revision,
      toLevel: info.nextLevel,
      save: player.save,
    });
    return;
  }

  if (req.method === 'POST' && url.pathname === '/api/codes') {
    if (rateLimited(token)) {
      json(res, 429, { ok: false, reason: 'rate-limited' });
      return;
    }
    let body;
    try {
      body = JSON.parse(await readBody(req));
    } catch {
      json(res, 400, { ok: false, reason: 'invalid-json' });
      return;
    }
    const entry = grantFor(codeIndex, pepper, body?.code);
    if (!entry) {
      json(res, 404, { ok: false, reason: 'unknown-code' });
      return;
    }
    if (revisionOf(req) !== player.revision) {
      json(res, 409, canonical(player));
      return;
    }
    const saved = body?.save ?? player.save;
    if (!saved) {
      json(res, 400, { ok: false, reason: 'no-save' });
      return;
    }
    if (!player.offsets) player.offsets = bootstrapOffsets(saved);
    if ((Number(saved?.world?.prestigeLevel) || 0) !== player.prestigeLevel) {
      json(res, 409, {
        ok: false,
        revision: player.revision,
        save: player.save,
        errors: ['prestige-not-authorized'],
      });
      return;
    }
    const check = validateSave(saved, player.offsets);
    if (!check.ok) {
      json(res, 409, { ok: false, revision: player.revision, save: player.save, errors: check.errors.slice(0, 8) });
      return;
    }
    applyCodeGrants(saved, player.offsets, entry.grants);
    player.offsets.prestigeLevel = Number(saved?.world?.prestigeLevel) || 0;
    player.save = saved;
    player.revision += 1;
    player.prestigeLevel = player.offsets.prestigeLevel;
    player.updatedAt = Date.now();
    await store.write(token, player);
    json(res, 200, { ok: true, revision: player.revision, save: plannedCopy(player) });
    return;
  }

  json(res, 404, { ok: false, reason: 'not-found' });
}

function plannedCopy(player) {
  return player.save;
}

async function serveStatic(req, res, url) {
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400);
    res.end('Bad request');
    return;
  }
  if (pathname === '/') pathname = '/index.html';
  const file = path.resolve(ROOT, `.${pathname}`);
  if (!file.startsWith(`${ROOT}${path.sep}`)) {
    res.writeHead(404);
    res.end('Not found');
    return;
  }
  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error('not a file');
    const data = await readFile(file);
    const type = MIME[path.extname(file).toLowerCase()] ?? 'application/octet-stream';
    res.writeHead(200, {
      'Content-Type': type,
      'Cache-Control': 'no-cache',
      'Content-Length': data.length,
    });
    res.end(data);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('Not found');
  }
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url ?? '/', `http://${req.headers.host ?? 'localhost'}`);
  if (url.pathname === '/api' || url.pathname.startsWith('/api/')) {
    handleApi(req, res, url).catch((error) => {
      if (error?.message === 'body-too-large') {
        json(res, 413, { ok: false, reason: 'body-too-large' });
        return;
      }
      json(res, 500, { ok: false, reason: 'server-error' });
    });
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    res.writeHead(405);
    res.end('Method not allowed');
    return;
  }
  serveStatic(req, res, url);
});

server.listen(PORT, '0.0.0.0', () => {
  console.log(`MCT listening on http://127.0.0.1:${server.address().port}`);
});
