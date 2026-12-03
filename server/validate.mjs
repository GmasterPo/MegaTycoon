/**
 * Server-side save integrity.
 *
 * The economy is accounting-based: every wallet balance is the sum of what that
 * city earned minus what it spent, plus server-recorded offsets. Offsets are:
 * - `legacy`: differences grandfathered once when a player first connects,
 * - `grants`: code grants applied by the server.
 * Gems are account-wide, so their balance is checked against every city's Gem
 * ledger plus the server Gem offset.
 *
 * A modified client can still invent a whole consistent save (the game runs on
 * the client), but a player who edits only a balance in devtools or the local
 * cache is caught before the save is stored.
 */

const MAX_BALANCE = 9_000_000_000_000_000;

const isObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);

function amount(value) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 0 ? number : 0;
}

function isBalance(value) {
  return Number.isSafeInteger(value) && value >= 0 && value <= MAX_BALANCE;
}

/** Every wallet surface: the active city's root plus inactive snapshots. */
export function ledgerSurfaces(save) {
  const activeCityId = save?.world?.activeCityId ?? 'founders-row';
  const surfaces = [{
    cityId: activeCityId,
    wallets: save?.wallets,
    stats: save?.stats,
    pendingIncome: save?.pendingIncome,
    gems: true,
  }];
  for (const [cityId, record] of Object.entries(save?.world?.cities ?? {})) {
    if (cityId === activeCityId) continue;
    const snapshot = record?.snapshot;
    if (!isObject(snapshot)) continue;
    surfaces.push({
      cityId,
      wallets: snapshot.wallets,
      stats: snapshot.stats,
      pendingIncome: snapshot.pendingIncome,
      gems: false,
    });
  }
  return surfaces;
}

/** The currency and Gem accounting visible in this save. */
export function ledgerOf(save) {
  const surfaces = ledgerSurfaces(save);
  const currencies = [];
  let gemsEarned = 0;
  let gemsSpent = 0;
  for (const surface of surfaces) {
    for (const currency of Object.keys(surface.wallets ?? {})) {
      if (currency === 'gems') continue;
      currencies.push({ cityId: surface.cityId, currency, surface });
    }
    gemsEarned += amount(surface.stats?.earned?.gems);
    gemsSpent += amount(surface.stats?.spent?.gems);
  }
  return { surfaces, currencies, gemsEarned, gemsSpent };
}

function recordedGrant(offsets, cityId, currency) {
  return amount(offsets?.grants?.[cityId]?.[currency]) + amount(offsets?.legacy?.[cityId]?.[currency]);
}

/**
 * First trusted save of a player: existing balances become the baseline instead
 * of being rejected (there is no earlier trusted state to compare against).
 */
export function bootstrapOffsets(save) {
  const offsets = { grants: {}, legacy: {}, gems: 0, prestigeLevel: Number(save?.world?.prestigeLevel) || 0 };
  const ledger = ledgerOf(save);
  for (const { cityId, currency, surface } of ledger.currencies) {
    const balance = Number(surface.wallets[currency]?.balance) || 0;
    const expected = amount(surface.stats?.earned?.[currency]) - amount(surface.stats?.spent?.[currency]);
    offsets.legacy[cityId] = { ...(offsets.legacy[cityId] ?? {}), [currency]: balance - expected };
  }
  offsets.legacy.surfaceGems = {};
  offsets.gems = (Number(save?.wallets?.gems?.balance) || 0) - (ledger.gemsEarned - ledger.gemsSpent);
  return offsets;
}

/** Validate a save against its accounting, with precise error strings. */
export function validateSave(save, offsets = {}) {
  const errors = [];
  if (!isObject(save)) return { ok: false, errors: ['save is not an object'] };
  if (!isObject(save.wallets)) errors.push('missing wallets');
  if (!isObject(save.world)) errors.push('missing world');
  if (!isObject(save.businesses) || Object.keys(save.businesses).length === 0) errors.push('missing businesses');
  if (errors.length) return { ok: false, errors };

  for (const surface of ledgerSurfaces(save)) {
    const pending = Number(surface.pendingIncome?.[surface.currency] ?? 0);
    if (surface.pendingIncome !== undefined) {
      for (const carry of Object.values(surface.pendingIncome ?? {})) {
        if (!Number.isFinite(Number(carry)) || Number(carry) < 0 || Number(carry) >= 1) {
          errors.push(`${surface.cityId}: invalid pending income`);
          break;
        }
      }
    }
    for (const [currency, wallet] of Object.entries(surface.wallets ?? {})) {
      if (currency === 'gems') continue;
      if (!isBalance(wallet?.balance)) {
        errors.push(`${surface.cityId}/${currency}: invalid balance`);
        continue;
      }
      const expected = amount(surface.stats?.earned?.[currency])
        - amount(surface.stats?.spent?.[currency])
        + recordedGrant(offsets, surface.cityId, currency);
      if (wallet.balance !== expected) {
        errors.push(`${surface.cityId}/${currency}: ${wallet.balance} != ${expected}`);
      }
    }
    if (pending < 0) errors.push(`${surface.cityId}: invalid pending carry`);
  }

  const gems = save.wallets?.gems?.balance;
  if (!isBalance(gems)) {
    errors.push('gems: invalid balance');
  } else {
    const ledger = ledgerOf(save);
    const expected = ledger.gemsEarned - ledger.gemsSpent + amount(offsets.gems);
    if (gems !== expected) errors.push(`gems: ${gems} != ${expected}`);
  }
  return { ok: errors.length === 0, errors };
}

/**
 * A prestige reset clears every city ledger while keeping the account's Gems.
 * It is only accepted after the server authorized it from a trusted save: the
 * reset must land on the authorized level and carry exactly the Gems that
 * existed when the authorization was issued. The old per-city offsets are then
 * dropped (the cities were reset), and the Gem offset is pinned to the
 * authorized balance so the reset validates. Returns null when the reset does
 * not match the authorization.
 */
export function authorizedResetOffsets(save, authorized) {
  if (!authorized) return null;
  const level = Number(save?.world?.prestigeLevel) || 0;
  if (level !== Number(authorized.toLevel)) return null;
  const gems = Number(save?.wallets?.gems?.balance) || 0;
  if (gems !== Number(authorized.gems)) return null;
  const ledger = ledgerOf(save);
  return {
    grants: {},
    legacy: {},
    gems: gems - (ledger.gemsEarned - ledger.gemsSpent),
    prestigeLevel: level,
  };
}

/** Set one wallet exactly to `target` and record the grant that explains it. */
export function setWalletWithGrant(save, offsets, currency, target) {
  const wallet = save?.wallets?.[currency];
  if (!wallet || currency === 'gems' || !isBalance(target)) return false;
  const cityId = save.world?.activeCityId ?? 'founders-row';
  const earned = amount(save.stats?.earned?.[currency]);
  const spent = amount(save.stats?.spent?.[currency]);
  const legacy = amount(offsets?.legacy?.[cityId]?.[currency]);
  offsets.grants[cityId] = { ...(offsets.grants[cityId] ?? {}), [currency]: target - (earned - spent + legacy) };
  wallet.balance = target;
  return true;
}

/** Apply a code's named grants; anything else in the state is untouched. */
export function applyCodeGrants(save, offsets, grants) {
  const applied = {};
  for (const [currency, target] of Object.entries(grants ?? {})) {
    if (setWalletWithGrant(save, offsets, currency, Number(target))) applied[currency] = Number(target);
  }
  offsets.prestigeLevel = Number(save?.world?.prestigeLevel) || 0;
  return applied;
}
