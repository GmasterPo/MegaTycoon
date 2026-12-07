/**
 * Progression: district unlocks, the online tick and returning-player income.
 *
 * District gating uses three checks (toolkit-style transparency): operational
 * businesses in the previous district, minimum income in that district's
 * currency, and the unlock price. Nothing is charged twice: the unlock is a
 * single validated transaction, and offline income is computed from the saved
 * timestamp then applied once.
 */

import { computeOfflineIncome } from '../../game-dev/tycoon-toolkit/src/idle/offline-income.js';
import {
  GAME,
  DISTRICT_BY_ID,
  DISTRICTS,
  TOOLKIT_CONFIG,
} from '../data/config.js';
import { addMoney, balanceOf, money, normalizeWallets, spendMoney } from './economy.js';
import { hasLifetimeVip, pruneBoosts } from './vip.js';
import { founderOfflineBonus } from './perks.js';
import { processCrises, processIdleEvents, settleStrike } from './crisis.js';
import { AUTO_REPAIR, managerProfile } from '../data/managers.js';
import { autoRepairDamage } from './idleEvents.js';
import { processBunkers, bunkerOfflineMultiplier } from './bunkers.js';
import {
  activeCitySummary,
  districtSummary,
  grossIncomeOf,
  incomeForCurrency,
  incomeOf,
  settleLeases,
} from './business.js';
import { captureCitySnapshot } from './state.js';
import { CITIES, CITY_BY_ID } from '../data/world.js';
import { addDistrictRunEarnings } from './meta.js';
import { mapOfflineMultiplier, mapPrestigeBonus } from '../map/mechanics.js';

/** District whose local currency is `currency` (the first mirrors the city). */
export function districtIdForCurrency(state, currency) {
  const unlocked = DISTRICTS.find((district) => (
    state?.districts?.[district.id]?.unlocked && district.currency === currency
  ));
  return unlocked?.id ?? DISTRICTS.find((district) => district.currency === currency)?.id ?? null;
}

/** District that must be unlocked before `districtId` (null for Area 1). */
export function previousDistrict(districtId) {
  const district = DISTRICT_BY_ID[districtId];
  return district?.requirement ? DISTRICT_BY_ID[district.requirement.district] : null;
}

/**
 * Requirement checklist for a district.
 * @returns {{district: object, unlocked: boolean, checks: Array, canUnlock: boolean, cost: number, currency: string}}
 */
export function districtUnlockInfo(state, districtId, now = Date.now()) {
  const district = DISTRICT_BY_ID[districtId];
  const unlocked = Boolean(state.districts[districtId]?.unlocked);
  const previous = previousDistrict(districtId);

  if (!previous) {
    return { district, unlocked: true, checks: [], canUnlock: false, cost: 0, currency: district.currency, summary: districtSummary(state, districtId, now) };
  }

  const summary = districtSummary(state, previous.id, now);
  const income = incomeForCurrency(state, previous.currency, now);
  const balance = balanceOf(state, district.unlockCurrency);
  const checks = [
    {
      key: 'businesses',
      label: `Operational businesses in ${previous.name}`,
      actual: summary.operational,
      required: district.requirement.businesses,
      format: (value) => `${value}`,
    },
    {
      key: 'income',
      label: `${previous.name} income per second`,
      actual: income,
      required: district.requirement.income,
      format: (value) => `${money(previous.currency, value)}/s`,
    },
    {
      key: 'cost',
      label: `Unlock price`,
      actual: balance,
      required: district.unlockCost,
      format: (value) => money(district.unlockCurrency, value),
      isCost: true,
    },
  ];

  return {
    district,
    unlocked,
    checks: checks.map((check) => ({ ...check, met: check.actual >= check.required })),
    canUnlock: !unlocked && checks.every((check) => check.actual >= check.required),
    cost: district.unlockCost,
    currency: district.unlockCurrency,
    summary,
  };
}

/** Unlock a district and grant its seed capital. */
export function unlockDistrict(state, districtId, now = Date.now()) {
  const info = districtUnlockInfo(state, districtId, now);
  if (info.unlocked) return { ok: false, reason: 'already-unlocked' };
  if (!info.canUnlock) return { ok: false, reason: 'requirements-not-met', checks: info.checks };

  const paid = spendMoney(state, info.currency, info.cost);
  if (!paid.ok) return { ok: false, reason: 'insufficient-funds', cost: info.cost, currency: info.currency };

  state.districts[districtId] = { id: districtId, currency: info.district.currency, unlocked: true, unlockedAt: now };
  state.currentDistrictId = districtId;

  if (info.district.seed) addMoney(state, info.district.seed.currency, info.district.seed.amount);

  return { ok: true, district: info.district.id, cost: info.cost, currency: info.currency, seed: info.district.seed };
}

/** Next locked district in order (or null). */
export function nextDistrictId(state) {
  return DISTRICTS.find((district) => !state.districts[district.id]?.unlocked)?.id ?? null;
}

/** Progress snapshot for the HUD/objective banner. */
export function objectiveFor(state, now = Date.now()) {
  const nextId = nextDistrictId(state);
  if (nextId) {
    const info = districtUnlockInfo(state, nextId, now);
    const pending = info.checks.filter((check) => !check.met);
    return {
      kind: 'district',
      title: `Expand to ${info.district.name}`,
      detail: pending.length
        ? `${pending.length} requirement${pending.length > 1 ? 's' : ''} remaining`
        : 'Ready to unlock',
      info,
    };
  }

  // Everything unlocked: nudge the player towards the next business or buyout.
  const districtId = state.currentDistrictId;
  const businesses = Object.values(state.businesses).filter((business) => business.districtId === districtId);
  const locked = businesses.find((business) => !business.unlocked);
  if (locked) {
    const def = DISTRICT_BY_ID[districtId];
    return { kind: 'business', title: 'Open another business', detail: `${businesses.filter((b) => b.unlocked).length}/${def.businessCount} open in this district` };
  }
  const rentable = businesses.find((business) => business.unlocked && !business.owned);
  if (rentable) return { kind: 'ownership', title: 'Buy a building outright', detail: 'Reach 75% stations, then end the rent' };
  return { kind: 'idle', title: 'Empire complete', detail: 'Keep upgrading and recruiting' };
}

/**
 * Online economy tick.
 * Income accrues per currency once, then due leases settle from each wallet.
 */
export function tick(state, dtMs, now = Date.now()) {
  const seconds = Math.max(0, dtMs) / 1000;
  if (seconds <= 0) return { earned: {}, leases: [], events: [] };

  // Income is grouped per district, not only per currency, so the prestige
  // check can require progress in every unlocked district of this run.
  const totals = {};
  for (const business of Object.values(state.businesses)) {
    if (!business.unlocked) continue;
    const income = incomeOf(state, business, now);
    if (income <= 0) continue;
    const districtId = business.districtId;
    const amount = income * seconds;
    const currency = DISTRICT_BY_ID[districtId].currency;
    const row = totals[districtId] ?? { currency, amount: 0 };
    row.amount += amount;
    totals[districtId] = row;
    business.history.earned += amount;
  }

  const earned = {};
  for (const [districtId, row] of Object.entries(totals)) {
    const credited = creditWithCarry(state, row.currency, row.amount, districtId);
    if (credited > 0) earned[row.currency] = (earned[row.currency] ?? 0) + credited;
  }

  pruneBoosts(state, now);
  const leases = settleLeases(state, now, { maxPeriods: 2 });
  const crisis = processCrises(state, now);
  const idle = processIdleEvents(state, now);
  const bunker = processBunkers(state, now);
  const inactive = accrueInactiveCities(state, now);
  return { earned, leases, events: [...crisis.events, ...idle, ...bunker.events], inactive };
}

/**
 * Credit income whole units at a time.
 * Wallets reject sub-unit transactions, so fractions are carried in
 * `state.pendingIncome` instead of being lost on very small income rates.
 */
export function creditWithCarry(state, currency, amount, districtId = null) {
  if (!(amount > 0)) return 0;
  state.pendingIncome = state.pendingIncome ?? {};
  const total = (state.pendingIncome[currency] ?? 0) + amount;
  const whole = Math.floor(total);
  state.pendingIncome[currency] = total - whole;
  if (whole <= 0) return 0;
  const credited = addMoney(state, currency, whole) ? whole : 0;
  if (credited > 0 && state.world) {
    state.world.runEarned = (state.world.runEarned ?? 0) + credited;
    state.world.lifetimeEarned = (state.world.lifetimeEarned ?? 0) + credited;
    // Which district earned this run is tracked too: every unlocked district
    // must hit its own target before prestige unlocks.
    // The city is part of the key: district ids repeat in all 25 cities.
    if (districtId) {
      addDistrictRunEarnings(state, districtId, credited, state.cityId ?? null);
      // High Mesa and Orbital Core count extra prestige value without paying
      // extra cash, so the bonus is added to the run ledger only.
      const bonus = mapPrestigeBonus(state, state.cityId ?? state.world?.activeCityId, districtId, credited);
      if (bonus > 0) addDistrictRunEarnings(state, districtId, bonus, state.cityId ?? null);
    }
  }
  return credited;
}

/** Gross income per second for every currency (offline uses this). */
export function grossIncomeForAllCurrencies(state) {
  const rates = {};
  for (const business of Object.values(state.businesses)) {
    if (!business.unlocked) continue;
    const currency = DISTRICT_BY_ID[business.districtId].currency;
    rates[currency] = (rates[currency] ?? 0) + grossIncomeOf(state, business);
  }
  return rates;
}

/**
 * Apply returning-player income exactly once.
 * Uses the toolkit offline calculation (cap + efficiency + minimum window), then
 * settles a limited number of leases so a long absence cannot bankrupt a player.
 */
export function applyOfflineIncome(state, offlineMs, now = Date.now()) {
  const rawElapsed = Number(offlineMs);
  const elapsed = Number.isFinite(rawElapsed) ? Math.max(0, rawElapsed) : 0;
  if (elapsed < TOOLKIT_CONFIG.offline.minMs) {
    const shortCrisis = processCrises(state, now, { leaseAsOf: now - elapsed });
    const shortIdle = processIdleEvents(state, now);
    const shortBunker = processBunkers(state, now);
    state.lastTickAt = now;
    state.lastSeenAt = now;
    return { elapsedMs: elapsed, paid: false, reason: 'below-minimum', amounts: {}, leasesPaused: 0, crisisEvents: [...shortCrisis.events, ...shortIdle], bunkerEvents: shortBunker.events };
  }

  // Crisis timers advance across the absence before leases are paused. Strikes
  // and existing delinquencies must keep their real elapsed calendar days.
  const crisisReport = processCrises(state, now, { leaseAsOf: now - elapsed });
  const bunkerReport = processBunkers(state, now);

  // Rent is paused while the player is away. Lease start times move forward by
  // exactly the absence, so paid periods stay paid and nothing accrues — a
  // returning player is never greeted with an unpayable rent avalanche.
  // Delinquent/foreclosed leases are excluded: their saved crisis timer already
  // owns the arrears and must remain payable.
  let leasesPaused = 0;
  for (const business of Object.values(state.businesses)) {
    if (business.owned || !business.lease?.active) continue;
    if (['active', 'foreclosed'].includes(business.leaseCrisis?.status)) continue;
    if (business.destruction?.status === 'destroyed') continue;
    business.lease = { ...business.lease, startAt: business.lease.startAt + elapsed };
    leasesPaused += 1;
  }

  // Lifetime founders get the extended 24h bank from `game_config`; everyone
  // else keeps the standard cap. The founder's monument adds +25% offline on
  // top of the bunker multiplier, so both stack cleanly.
  const lifetimeBank = hasLifetimeVip(state);
  const capMs = lifetimeBank ? GAME.lifetimeOfflineCapMs : GAME.offlineCapMs;
  const founderBonus = 1 + founderOfflineBonus(state);
  const landmarkBonus = mapOfflineMultiplier(state);
  const rates = grossIncomeForAllCurrencies(state);
  const amounts = {};
  let total = 0;
  const offlineBonus = bunkerOfflineMultiplier(state);
  for (const [currency, rate] of Object.entries(rates)) {
    if (rate <= 0) continue;
    const report = computeOfflineIncome({
      perSecond: rate,
      lastSeenAt: now - elapsed,
      now,
      config: { ...TOOLKIT_CONFIG, offline: { ...TOOLKIT_CONFIG.offline, capMs } },
    });
    if (report.amount <= 0) continue;
    const credited = creditWithCarry(
      state,
      currency,
      report.amount * offlineBonus * founderBonus * landmarkBonus,
      districtIdForCurrency(state, currency),
    );
    if (credited > 0) {
      amounts[currency] = credited;
      total += credited;
    }
  }

  // Only arrears that existed before the absence can still be due.
  const leases = settleLeases(state, now, { maxPeriods: GAME.leaseCatchUpPeriods });
  // Idle incidents resolve after the welcome-back payout, so this report shows
  // the period's earnings before any fresh repair bill or output penalty.
  const idleEvents = processIdleEvents(state, now);
  // The active city's own director cleans up affordable damage after the
  // welcome-back payout, so a return cannot land on a half-dead city.
  const cityManager = managerProfile(state.world?.cities?.[state.world?.activeCityId]?.manager?.tier);
  if (cityManager.autoRepairs) {
    idleEvents.push(...autoRepairDamage(state, now, {
      limit: AUTO_REPAIR.maxPerPass,
      markup: AUTO_REPAIR.markup,
    }));
  }
  state.stats.offlineClaims += 1;
  state.stats.totalOffline += total;
  state.lastTickAt = now;
  state.lastSeenAt = now;
  state.lastOfflineReport = { at: now, elapsedMs: elapsed, cappedMs: Math.min(elapsed, capMs), capMs, lifetimeBank, amounts, total };

  return {
    elapsedMs: elapsed,
    cappedMs: Math.min(elapsed, capMs),
    capMs,
    lifetimeBank,
    efficiency: GAME.offlineEfficiency,
    amounts,
    total,
    paid: total > 0,
    leases,
    leasesPaused,
    crisisEvents: [...crisisReport.events, ...idleEvents],
    bunkerEvents: bunkerReport.events,
  };
}

/**
 * Accrue one inactive city from its saved snapshot, using the same bounded
 * offline window and efficiency as the welcome-back payout. The city's currency
 * is temporarily installed as the Downtown currency so a snapshot never bills the
 * active city's currency. The caller persists the returned snapshot.
 */
export function accrueInactiveCity(state, city, record, now = Date.now()) {
  const snapshot = record?.snapshot;
  if (!snapshot || !city) return null;
  const last = Math.max(
    0,
    Number(snapshot.lastTickAt) || 0,
    Number(snapshot.lastSeenAt) || 0,
    Number(record.lastPlayedAt) || 0,
  );
  const manager = managerProfile(record?.manager?.tier);
  // Lifetime founders bank inactive cities for the same extended window.
  const capMs = hasLifetimeVip(state) ? GAME.lifetimeOfflineCapMs : GAME.inactiveCapMs + manager.capBonusMs;
  const efficiency = Math.min(0.75, GAME.inactiveEfficiency + manager.efficiencyBonus);
  const rawElapsed = Math.max(0, now - last);
  const elapsed = Math.min(rawElapsed, capMs);
  if (elapsed < GAME.inactiveMinMs) {
    return { cityId: city.id, elapsedMs: elapsed, total: 0, amounts: {}, snapshot, changed: false };
  }

  // Work on a city-local copy. Account-wide bunker/VIP multipliers are read
  // from the live root, but every wallet and crisis record stays in the copy.
  const working = {
    ...structuredClone(snapshot),
    cityId: city.id,
    cityCurrency: city.currency,
    wallets: normalizeWallets({ ...(snapshot.wallets ?? {}) }),
    bunkers: state.bunkers,
    vip: state.vip,
    settings: state.settings,
    world: { ...state.world, activeCityId: city.id, runEarned: 0, runEarnedByDistrict: {}, lifetimeEarned: 0 },
  };
  working.pendingIncome = { ...(snapshot.pendingIncome ?? {}) };
  working.stats = structuredClone(snapshot.stats ?? {});
  working.districts = { ...(snapshot.districts ?? {}) };
  working.districts.area1 = { ...(working.districts.area1 ?? {}), id: 'area1', currency: city.currency };

  const previousFirst = DISTRICTS[0].currency;
  const activeCity = CITY_BY_ID[state.world?.activeCityId] ?? CITY_BY_ID['founders-row'];
  DISTRICTS[0].currency = city.currency;
  DISTRICT_BY_ID.area1.currency = city.currency;
  const amounts = {};
  let total = 0;
  let grossTotal = 0;
  let upkeepTotal = 0;
  let summary = null;
  let crisis = { events: [] };
  let idleEvents = [];
  let leases = [];
  const managerActions = [];
  try {
    // Existing strikes, delinquencies and lease interest advance over the
    // absence, exactly as they do for the active city's welcome-back report.
    crisis = processCrises(working, now, { leaseAsOf: last });

    // A director handles routine strikes while the player is elsewhere, but
    // only when the city can actually afford the settlement.
    if (manager.autoStrikes) {
      for (const business of Object.values(working.businesses ?? {})) {
        if (business.strike?.status !== 'active') continue;
        const settled = settleStrike(working, business.id, now);
        if (settled.ok) managerActions.push({ type: 'strike-settled', businessId: business.id, cost: settled.quote?.currentCost ?? 0, currency: settled.quote?.currency ?? city.currency });
      }
    }

    // Pause ordinary rent for the whole absence, not just the paid window; this
    // is the same no-rent-avalanche rule used by returning-player income. Existing
    // arrears stay payable, and the timestamp moves so a reload cannot bill again.
    for (const business of Object.values(working.businesses ?? {})) {
      if (business.owned || !business.lease?.active) continue;
      if (['active', 'foreclosed'].includes(business.leaseCrisis?.status)) continue;
      if (business.destruction?.status === 'destroyed') continue;
      business.lease = { ...business.lease, startAt: business.lease.startAt + rawElapsed };
    }
    leases = settleLeases(working, now, { maxPeriods: GAME.leaseCatchUpPeriods });

    const rates = grossIncomeForAllCurrencies(working);
    const offlineBonus = bunkerOfflineMultiplier(working) * (1 + founderOfflineBonus(state)) * mapOfflineMultiplier(state, city.id);
    for (const [currency, rate] of Object.entries(rates)) {
      if (!(rate > 0)) continue;
      const report = computeOfflineIncome({
        perSecond: rate,
        lastSeenAt: now - elapsed,
        now,
        config: {
          ...TOOLKIT_CONFIG,
          offline: {
            ...TOOLKIT_CONFIG.offline,
            capMs: elapsed,
            efficiency,
            minMs: 0,
          },
        },
      });
      const gross = report.amount * offlineBonus;
      const upkeep = gross * manager.upkeepShare;
      const credited = creditWithCarry(working, currency, gross - upkeep, districtIdForCurrency(working, currency));
      grossTotal += gross;
      upkeepTotal += upkeep;
      if (credited > 0) {
        amounts[currency] = credited;
        total += credited;
      }
    }
    // Events resolve after the idle payout, so the credited snapshot is not
    // rewritten by a storm that arrives as the player checks back in.
    idleEvents = processIdleEvents(working, now);
    if (manager.autoRepairs) {
      const repaired = autoRepairDamage(working, now, {
        limit: AUTO_REPAIR.maxPerPass,
        markup: AUTO_REPAIR.markup,
      });
      for (const event of repaired) {
        idleEvents.push(event);
        managerActions.push({
          type: 'damage-repaired',
          businessId: event.businessId,
          cost: event.amount,
          currency: event.currency,
        });
      }
    }
    summary = activeCitySummary(working, now);
  } finally {
    DISTRICTS[0].currency = activeCity?.currency ?? previousFirst;
    DISTRICT_BY_ID.area1.currency = activeCity?.currency ?? previousFirst;
  }

  working.lastTickAt = now;
  working.lastSeenAt = now;
  working.stats.offlineClaims = (working.stats.offlineClaims ?? 0) + 1;
  working.stats.totalOffline = (working.stats.totalOffline ?? 0) + total;
  const clean = captureCitySnapshot(working);
  clean.cityId = city.id;
  record.snapshot = clean;
  record.summary = summary ?? activeCitySummary(working, now);

  if (total > 0) {
    const previous = record.away && typeof record.away === 'object' ? record.away : null;
    const previousAmounts = previous?.amounts && typeof previous.amounts === 'object' ? previous.amounts : {};
    const combined = { ...previousAmounts };
    for (const [currency, amount] of Object.entries(amounts)) {
      combined[currency] = Math.max(0, Math.floor(Number(combined[currency]) || 0)) + amount;
    }
    const picked = combined[city.currency] > 0
      ? [city.currency, combined[city.currency]]
      : Object.entries(combined).sort((a, b) => b[1] - a[1])[0] ?? [city.currency, 0];
    const ledger = Array.isArray(previous?.ledger) ? previous.ledger.slice(-11) : [];
    ledger.push({
      at: now,
      elapsedMs: elapsed,
      capped: rawElapsed > elapsed,
      total,
      gross: Math.floor(grossTotal),
      upkeep: Math.floor(upkeepTotal),
      amounts,
      managerTier: manager.tier,
      managerActions,
    });
    record.away = {
      currency: picked[0],
      amount: Math.floor(picked[1]),
      amounts: combined,
      total: Math.max(0, Math.floor(Number(previous?.total) || 0)) + total,
      since: Number.isFinite(Number(previous?.since)) ? Number(previous.since) : last,
      updatedAt: now,
      ledger: ledger.slice(-12),
    };
  }

  return {
    cityId: city.id,
    elapsedMs: elapsed,
    capped: rawElapsed > elapsed,
    total,
    amounts,
    // Per-district run earnings from this city's absence, merged by the caller.
    districts: { ...(working.world?.runEarnedByDistrict ?? {}) },
    changed: true,
    leases,
    crisisEvents: [...crisis.events, ...idleEvents],
    snapshot: clean,
  };
}

/**
 * Catch up every inactive city. Online ticks call this periodically (bounded by
 * `GAME.inactiveTickMs`); load and city switches force an immediate pass.
 * The global watermark prevents 24 snapshots from being recalculated 4×/second.
 */
export function accrueInactiveCities(state, now = Date.now(), { force = false, cityId = null } = {}) {
  const world = state?.world;
  if (!world?.cities) return { cities: [], total: 0, skipped: true };
  const lastPass = Math.max(0, Number(world.inactiveTickAt) || 0);
  if (!force && now - lastPass < GAME.inactiveTickMs) {
    return { cities: [], total: 0, skipped: true };
  }
  world.inactiveTickAt = now;

  const activeId = world.activeCityId;
  const cities = [];
  let total = 0;
  let processed = 0;
  for (const city of CITIES) {
    if (city.id === activeId) continue;
    if (cityId && city.id !== cityId) continue;
    const record = world.cities[city.id];
    if (!record?.unlocked || !record.snapshot) continue;
    const result = accrueInactiveCity(state, city, record, now);
    if (!result) continue;
    if (result.changed) processed += 1;
    if (result.total <= 0) continue;
    cities.push(result);
    total += result.total;
  }

  if (total > 0) {
    world.runEarned = Math.max(0, Number(world.runEarned) || 0) + total;
    world.lifetimeEarned = Math.max(0, Number(world.lifetimeEarned) || 0) + total;
    // Idle earnings in another city still count toward that district's run
    // target, exactly like live income in the active city. The keys are already
    // `cityId:districtId`, so they merge into the same map prestige reads.
    for (const entry of cities) {
      for (const [key, amount] of Object.entries(entry.districts ?? {})) {
        if (!(amount > 0)) continue;
        const composite = key.includes(':') ? key : `${entry.cityId}:${key}`;
        world.runEarnedByDistrict = world.runEarnedByDistrict ?? {};
        world.runEarnedByDistrict[composite] = (Number(world.runEarnedByDistrict[composite]) || 0) + amount;
      }
    }
  }
  return { cities, total, processed, skipped: false };
}

/** Number of weeks (game time) until a lease date, for countdowns. */
export function weeksUntil(timestamp, now = Date.now()) {
  if (!timestamp) return null;
  return Math.max(0, (timestamp - now) / GAME.weekMs);
}
