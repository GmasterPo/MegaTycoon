/**
 * Server-side integrity tests.
 *
 * Unit tests run the real validator and code table. The HTTP test starts the
 * real server in a temporary data directory and drives it with a cookie, proving:
 * saves are server-owned, a balance edit is refused, a stale revision is refused,
 * and Admin1 still sets 10 billion cash and rubies server-side.
 *
 *   node tests/server.mjs
 */

import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { createInitialState } from '../js/core/state.js';
import { addMoney, balanceOf } from '../js/core/economy.js';
import * as World from '../js/core/world.js';
import * as Validate from '../server/validate.mjs';
import * as Codes from '../server/codes.mjs';

let passed = 0;
const failures = [];

function check(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      passed += 1;
      console.log(`  ok  ${name}`);
    })
    .catch((error) => {
      failures.push({ name, message: error.message });
      console.error(`FAIL  ${name}\n        ${error.message}`);
    });
}

function assert(condition, message) {
  if (!condition) throw new Error(message);
}

const T0 = 1_700_000_000_000;
const TEN_BILLION = 10_000_000_000;

function gameState(cash = 1_500) {
  const state = createInitialState(T0);
  if (cash > 0) addMoney(state, 'cash', cash);
  return state;
}

/** A legitimate prestige: fresh city gameplay, account Gems kept. */
function prestigeState(gems, level = 1) {
  const state = createInitialState(T0);
  state.world.prestigeLevel = level;
  state.wallets.gems.balance = gems;
  state.pendingIncome = { cash: 0.5 };
  return state;
}

/* ----------------------------------------------------------- unit: saves */

await check('integrity: a bootstrap save validates, a balance edit does not', () => {
  const state = gameState(2_000_000);
  const offsets = Validate.bootstrapOffsets(state);
  const cityId = state.world.activeCityId;
  assert(offsets.legacy[cityId].cash === 0, 'a legitimate balance needs no legacy offset');
  const result = Validate.validateSave(state, offsets);
  assert(result.ok, `bootstrap save rejected: ${result.errors.join('; ')}`);
  assert(state.wallets.cash.balance === 2_000_000, `cash ${state.wallets.cash.balance}`);

  const tampered = JSON.parse(JSON.stringify(state));
  tampered.wallets.cash.balance += 1;
  const rejected = Validate.validateSave(tampered, offsets);
  assert(!rejected.ok, 'edited balance must be refused');
  assert(rejected.errors.some((error) => error.includes(`${cityId}/cash`)), `errors: ${rejected.errors}`);
});

await check('integrity: every currency ledger and the Gems account are checked', () => {
  const state = gameState(2_000_000);
  addMoney(state, 'rubies', 25);
  addMoney(state, 'gems', 880);
  const offsets = Validate.bootstrapOffsets(state);
  assert(Validate.validateSave(state, offsets).ok, 'legitimate save accepted');

  const gemsEdit = JSON.parse(JSON.stringify(state));
  gemsEdit.wallets.gems.balance += 25;
  const gemsFailure = Validate.validateSave(gemsEdit, offsets);
  assert(!gemsFailure.ok && gemsFailure.errors.some((error) => error.startsWith('gems:')), `errors: ${gemsFailure.errors}`);

  state.wallets.gems.balance = 0;
  assert(!Validate.validateSave(state, offsets).ok, 'removing Gems without a spend must fail');
});

await check('integrity: a pending carry is fractional and bounded', () => {
  const state = gameState(2_000_000);
  const offsets = Validate.bootstrapOffsets(state);
  state.pendingIncome = { cash: 0.75 };
  assert(Validate.validateSave(state, offsets).ok, 'a fractional carry is fine');
  state.pendingIncome = { cash: 1 };
  assert(!Validate.validateSave(state, offsets).ok, 'a whole unit must not wait as carry');
  state.pendingIncome = { cash: -0.5 };
  assert(!Validate.validateSave(state, offsets).ok, 'negative carry must fail');
});

await check('integrity: a prestige reset needs a server authorization', () => {
  const state = gameState(2_000_000);
  addMoney(state, 'gems', 300);
  const offsets = Validate.bootstrapOffsets(state);
  const gems = state.wallets.gems.balance;

  const reset = prestigeState(gems, 1);
  assert(!Validate.validateSave(reset, offsets).ok, 'an unauthorized reset is refused, never carried');
  const authorized = { toLevel: 1, gems };
  const resetOffsets = Validate.authorizedResetOffsets(reset, authorized);
  assert(resetOffsets, 'an authorized reset produces fresh offsets');
  const check = Validate.validateSave(reset, resetOffsets);
  assert(check.ok, `authorized reset rejected: ${check.errors.join('; ')}`);
  assert(balanceOf(reset, 'gems') === gems, 'Gems preserved by prestige');

  const inflated = prestigeState(gems + 1, 1);
  assert(Validate.authorizedResetOffsets(inflated, authorized) === null, 'extra Gems cannot be authorized');
  const wrongLevel = prestigeState(gems, 2);
  assert(Validate.authorizedResetOffsets(wrongLevel, authorized) === null, 'a different level cannot be authorized');
});

/* ------------------------------------------------------------ unit: codes */

await check('codes: Admin1 hashes case-insensitively and grants only its wallets', () => {
  const index = Codes.buildCodeIndex('test-pepper');
  const entry = Codes.grantFor(index, 'test-pepper', '  admin1 ');
  assert(entry && entry.grants.cash === TEN_BILLION && entry.grants.rubies === TEN_BILLION, 'Admin1 grant');
  assert(!Codes.grantFor(index, 'different-pepper', 'Admin1'), 'another pepper cannot match');
  assert(!Codes.grantFor(index, 'test-pepper', 'Admin2'), 'unknown code');

  const state = gameState(2_000_000);
  addMoney(state, 'rubies', 25);
  addMoney(state, 'gems', 880);
  const offsets = Validate.bootstrapOffsets(state);
  const applied = Validate.applyCodeGrants(state, offsets, entry.grants);
  assert(applied.cash === TEN_BILLION && applied.rubies === TEN_BILLION, 'both currencies set');
  assert(state.wallets.cash.balance === TEN_BILLION, 'cash set exactly');
  assert(state.wallets.rubies.balance === TEN_BILLION, 'rubies set exactly');
  assert(balanceOf(state, 'gems') === 880, 'Gems untouched');
  assert(balanceOf(state, 'gold') === 0, 'other wallets untouched');
  assert(Validate.validateSave(state, offsets).ok, 'the grant validates');
  assert(!Validate.validateSave(state, offsets).errors.length, 'no errors after the grant');
});

await check('codes: a second grant and unknown grants are harmless', () => {
  const state = gameState();
  const offsets = Validate.bootstrapOffsets(state);
  Validate.applyCodeGrants(state, offsets, { cash: TEN_BILLION, rubies: TEN_BILLION });
  Validate.applyCodeGrants(state, offsets, { cash: TEN_BILLION, rubies: TEN_BILLION });
  assert(state.wallets.cash.balance === TEN_BILLION, 'repeated code stays at the same balance');
  assert(Validate.validateSave(state, offsets).ok, 'repeated grant validates');
  const before = JSON.parse(JSON.stringify(state.wallets));
  const applied = Validate.applyCodeGrants(state, offsets, { nonsense: 500 });
  assert(Object.keys(applied).length === 0, 'unknown grants ignored');
  assert(JSON.stringify(state.wallets) === JSON.stringify(before), 'wallets unchanged');
});

/* ------------------------------------------------------------- HTTP: API */

await check('api: server-owned save, refused edits and a working Admin1 code', async () => {
  const dataDir = await mkdtemp(path.join(os.tmpdir(), 'mct-server-'));
  const child = spawn(process.execPath, [path.join(process.cwd(), 'server/index.mjs')], {
    env: {
      ...process.env,
      PORT: '0',
      MCT_DATA_DIR: dataDir,
      CODE_PEPPER: 'test-pepper',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  try {
    const port = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('server did not start')), 10_000);
      let buffer = '';
      child.stdout.on('data', (chunk) => {
        buffer += chunk.toString();
        const match = buffer.match(/MCT listening on http:\/\/127\.0\.0\.1:(\d+)/);
        if (!match) return;
        clearTimeout(timer);
        resolve(Number(match[1]));
      });
      child.on('exit', (code) => {
        clearTimeout(timer);
        reject(new Error(`server exited early (${code})`));
      });
    });
    const base = `http://127.0.0.1:${port}`;
    let cookie = '';

    const call = async (pathname, options = {}) => {
      const headers = { 'Content-Type': 'application/json', ...(options.headers ?? {}) };
      if (cookie) headers.Cookie = cookie;
      const response = await fetch(`${base}${pathname}`, { ...options, headers });
      const set = response.headers.get('set-cookie');
      if (set) cookie = set.split(';')[0];
      let body = null;
      try {
        body = await response.json();
      } catch {
        body = null;
      }
      return { status: response.status, body };
    };

    const first = await call('/api/save');
    assert(first.status === 200, `session status ${first.status}`);
    assert(first.body.save === null && first.body.revision === 0, 'a new player has no save');
    assert(cookie.startsWith('mct_player='), 'the session cookie is HttpOnly-set');

    const state = gameState(2_000_000);
    addMoney(state, 'gems', 880);
    const saved = await call('/api/save', { method: 'PUT', headers: { 'If-Match': '0' }, body: JSON.stringify(state) });
    assert(saved.status === 200 && saved.body.revision === 1, `save status ${saved.status}`);

    const loaded = await call('/api/save');
    assert(loaded.body.revision === 1, `revision ${loaded.body.revision}`);
    assert(loaded.body.save.wallets.cash.balance === 2_000_000, 'server returned the saved balance');
    assert(loaded.body.save.wallets.gems.balance === 880, 'server returned Gems');

    const tampered = JSON.parse(JSON.stringify(state));
    tampered.wallets.cash.balance += 1;
    const rejected = await call('/api/save', { method: 'PUT', headers: { 'If-Match': '1' }, body: JSON.stringify(tampered) });
    assert(rejected.status === 409, `tampered status ${rejected.status}`);
    assert(rejected.body.save.wallets.cash.balance === 2_000_000, 'the canonical save was returned');
    assert(rejected.body.errors.some((error) => error.includes('cash')), `errors: ${rejected.body.errors}`);

    const stale = await call('/api/save', { method: 'PUT', headers: { 'If-Match': '0' }, body: JSON.stringify(state) });
    assert(stale.status === 409, `stale revision status ${stale.status}`);

    const unknown = await call('/api/codes', { method: 'POST', headers: { 'If-Match': '1' }, body: JSON.stringify({ code: 'Admin2', save: state }) });
    assert(unknown.status === 404, `unknown code status ${unknown.status}`);

    const redeemed = await call('/api/codes', { method: 'POST', headers: { 'If-Match': '1' }, body: JSON.stringify({ code: 'admin1', save: state }) });
    assert(redeemed.status === 200, `redeem status ${redeemed.status}`);
    assert(redeemed.body.revision === 2, `redeem revision ${redeemed.body.revision}`);
    assert(redeemed.body.save.wallets.cash.balance === TEN_BILLION, 'cash is 10 billion');
    assert(redeemed.body.save.wallets.rubies.balance === TEN_BILLION, 'rubies are 10 billion');
    assert(redeemed.body.save.wallets.gems.balance === 880, 'Gems unchanged by the code');

    const after = await call('/api/save');
    assert(after.body.save.wallets.cash.balance === TEN_BILLION, 'the grant is stored');
    assert(after.body.revision === 2, 'the grant advanced the revision');

    // Prestige: the reset is refused until authorized, and an inflated Gem
    // balance is never accepted into the reset.
    const granted = redeemed.body.save;
    granted.world.runEarned = 25_000;
    // Every one of the seven districts of the only unlocked city must be funded.
    granted.world.runEarnedByDistrict = Object.fromEntries(
      ['area1', 'area2', 'area3', 'area4', 'area5', 'area6', 'area7']
        .map((districtId) => [`founders-row:${districtId}`, 25_000]),
    );
    const prep = await call('/api/save', { method: 'PUT', headers: { 'If-Match': '2' }, body: JSON.stringify(granted) });
    assert(prep.status === 200 && prep.body.revision === 3, `prestige prep status ${prep.status}`);

    const resetState = structuredClone(granted);
    const reset = World.prestigeReset(resetState, T0);
    assert(reset.ok, `local prestige failed: ${reset.reason}`);
    assert(resetState.wallets.gems.balance === 880, 'local prestige keeps Gems');

    const unauthorized = await call('/api/save', { method: 'PUT', headers: { 'If-Match': '3' }, body: JSON.stringify(resetState) });
    assert(unauthorized.status === 409, `unauthorized reset status ${unauthorized.status}`);
    assert(unauthorized.body.errors.includes('prestige-not-authorized'), `errors: ${unauthorized.body.errors}`);

    const authorized = await call('/api/prestige', { method: 'POST', headers: { 'If-Match': '3' }, body: JSON.stringify({ save: granted }) });
    assert(authorized.status === 200 && authorized.body.toLevel === 1, `authorization status ${authorized.status}`);
    assert(authorized.body.revision === 4, `authorization revision ${authorized.body.revision}`);

    const inflated = structuredClone(resetState);
    inflated.wallets.gems.balance += 1;
    const inflatedReset = await call('/api/save', { method: 'PUT', headers: { 'If-Match': '4' }, body: JSON.stringify(inflated) });
    assert(inflatedReset.status === 409, `inflated reset status ${inflatedReset.status}`);

    const acceptedReset = await call('/api/save', { method: 'PUT', headers: { 'If-Match': '4' }, body: JSON.stringify(resetState) });
    assert(acceptedReset.status === 200 && acceptedReset.body.revision === 5, `reset status ${acceptedReset.status}`);

    const afterPrestige = await call('/api/save');
    assert(afterPrestige.body.save.world.prestigeLevel === 1, 'level 1 stored');
    assert(afterPrestige.body.save.wallets.gems.balance === 880, 'Gems survived the authorized reset');
    assert(afterPrestige.body.revision === 5, 'reset advanced the revision');
  } finally {
    child.kill();
    await rm(dataDir, { recursive: true, force: true });
  }
});

console.log(`\n${passed} checks passed, ${failures.length} failed.`);
if (failures.length) {
  for (const failure of failures) console.error(`- ${failure.name}: ${failure.message}`);
  process.exitCode = 1;
}
