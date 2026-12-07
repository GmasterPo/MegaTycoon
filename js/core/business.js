/**
 * Businesses: stations, income, leases and building ownership.
 *
 * Business data comes from `config.js`; the maths and the guards come from the
 * Tycoon Toolkit (station scaling, lease billing, buyout eligibility). This
 * module is the glue that adapts those reference systems to this game's
 * multi-currency, per-business state.
 */

import {
  stationProductivity as toolkitStationProductivity,
  businessProductivity as toolkitBusinessProductivity,
  buyUnitsWithWallet,
  upgradeStation as toolkitUpgradeStation,
  stationUpgradeCost,
  nextUnitCost,
  defineStationType,
} from '../../game-dev/tycoon-toolkit/src/business/stations.js';
import {
  createLease,
  payLease,
  leaseStatus as toolkitLeaseStatus,
  periodsDue,
  terminateLease,
  nextDueDate as toolkitNextDueDate,
} from '../../game-dev/tycoon-toolkit/src/business/leases.js';
import { evaluateBuyout, purchaseBuilding, stationProgress } from '../../game-dev/tycoon-toolkit/src/business/ownership.js';
import { activeBoost, boostMultiplier, vpCostFor, vpMultiplierForBusiness, vpSummary } from './vip.js';
import { rewardedIncomeMultiplier } from './rewardedAds.js';
import { exponentialCost } from '../../game-dev/tycoon-toolkit/src/economy/scaling.js';
import { workerBonus } from '../../game-dev/tycoon-toolkit/src/workers/worker-progression.js';
import {
  GAME,
  BUSINESS_BY_ID,
  DISTRICT_BY_ID,
  TOOLKIT_CONFIG,
  stationSpec,
} from '../data/config.js';
import { cityById } from '../data/world.js';
import { balanceOf, spendMoney } from './economy.js';
import { founderMonumentMultiplier } from './perks.js';
import { prestigeIncomeFactor } from './meta.js';
import { bunkerCurrencyMultiplier } from './bunkers.js';
import { supplyBonusForBusiness, tradeMultiplier } from './trade.js';
import { activeCityId, mapBusinessFactor, mapUpgradeMultiplier } from '../map/mechanics.js';

const typeCache = new Map();

/** Toolkit station definitions for a business (built once per business). */
export function stationTypes(businessId) {
  if (!typeCache.has(businessId)) {
    const def = BUSINESS_BY_ID[businessId];
    const district = DISTRICT_BY_ID[def.districtId];
    typeCache.set(
      businessId,
      def.stationNames.map((name, index) => {
        const spec = stationSpec(district, index);
        return defineStationType({
          id: spec.id,
          name,
          baseCost: spec.baseCost,
          costGrowth: TOOLKIT_CONFIG.business.costGrowth,
          baseProductivity: spec.baseProductivity,
          requiresPreviousUnits: index === 0 ? 0 : 1,
          maxUnits: 1,
        });
      }),
    );
  }
  return typeCache.get(businessId);
}

export function businessDef(id) {
  return BUSINESS_BY_ID[id];
}

export function districtOf(businessId) {
  return DISTRICT_BY_ID[BUSINESS_BY_ID[businessId].districtId];
}

export function currencyOfBusiness(businessId) {
  return districtOf(businessId).currency;
}

/** Sum of assigned workers' rarity bonuses for one business. */
export function teamBonus(state, business) {
  let total = 0;
  for (const workerId of business.assignments) {
    const worker = workerId ? state.workers[workerId] : null;
    if (worker) {
      total += workerBonus(worker, {
        rarities: TOOLKIT_CONFIG.workers.rarities,
        levelBonusStep: TOOLKIT_CONFIG.workers.levelBonusStep,
      });
    }
  }
  return total;
}

/** Active crisis status used by income, UI and map rendering. */
export function crisisStatusOf(business) {
  if (business?.destruction?.status === 'destroyed') return 'destroyed';
  if (business?.leaseCrisis?.status === 'foreclosed') return 'foreclosed';
  if (business?.strike?.status === 'active') return 'strike';
  if (business?.leaseCrisis?.status === 'active') return 'delinquent';
  return 'normal';
}

/** Unmodified productivity (uses the toolkit station maths + all multipliers). */
export function productivityOf(state, business, now = Date.now()) {
  if (!business?.unlocked) return 0;
  const crisis = crisisStatusOf(business);
  if (crisis === 'destroyed' || crisis === 'foreclosed' || crisis === 'strike') return 0;
  const district = districtOf(business.id);
  const levelMultiplier = GAME.businessLevelMultiplier ** (business.level - 1);
  const ownershipMultiplier = business.owned ? 1 + GAME.ownershipBonus : 1;
  const { total, byStation } = toolkitBusinessProductivity(business.stations, stationTypes(business.id), {
    workerBonus: teamBonus(state, business),
    multipliers: [levelMultiplier, ownershipMultiplier, district.costScale],
    config: TOOLKIT_CONFIG,
  });
  const tap = tapOverdriveOf(business, now);
  const station = tap ? byStation[tap.index] : null;
  return station ? total + station.productivity * (tap.multiplier - 1) : total;
}

/** A short station-local tap overdrive, or null when expired. */
export function tapOverdriveOf(business, now = Date.now()) {
  const boost = business?.tapOverdrive;
  if (!boost || !Number.isFinite(boost.expiresAt) || boost.expiresAt <= now) return null;
  if (!(business.stations?.[boost.index]?.units > 0)) return null;
  return boost;
}

/**
 * A tap on a built station gives that station a brief 2x surge. Tapping again
 * renews the same local timer instead of stacking another multiplier.
 */
export function activateTapOverdrive(state, businessId, stationIndex, now = Date.now()) {
  const business = state?.businesses?.[businessId];
  const index = Math.floor(Number(stationIndex));
  if (!business?.unlocked) return { ok: false, reason: 'business-locked' };
  if (!business.stations?.[index]?.units) return { ok: false, reason: 'station-locked' };
  const multiplier = 2;
  const expiresAt = now + 3000;
  business.tapOverdrive = { index, multiplier, startedAt: now, expiresAt };
  return { ok: true, businessId, index, multiplier, expiresAt };
}

/** Lease status for a business ('current' | 'grace' | 'delinquent' | 'owned'). */
export function leaseStateOf(business, now = Date.now()) {
  if (business.owned) return { status: 'owned', overdue: [], overdueAmount: 0, graceEndsAt: null };
  if (!business.lease?.active) return { status: 'current', overdue: [], overdueAmount: 0, graceEndsAt: null };
  return toolkitLeaseStatus(business.lease, now);
}

/** Income multiplier from lease state: grace halves output, delinquency stops it. */
export function incomeFactor(business, now = Date.now()) {
  const crisis = crisisStatusOf(business);
  if (crisis === 'destroyed' || crisis === 'foreclosed' || crisis === 'strike') return 0;
  const status = leaseStateOf(business, now).status;
  if (status === 'delinquent') return 0;
  if (status === 'grace') return 0.5;
  return 1;
}

/** City specialization and trade-route income factor, applied once. */
export function cityIncomeFactor(state, business) {
  if (!business) return 1;
  const city = cityById(state?.world?.activeCityId);
  const specialization = city?.specialization?.district === business.districtId
    ? 1 + (Number(city.specialization.incomeBonus) || 0)
    : 1;
  return specialization * tradeMultiplier(state, city?.id);
}

/** Output penalty left by unrepaired weather or Kaiju damage. */
export function damageFactor(business) {
  if (business?.damage?.status !== 'damaged') return 1;
  return Math.max(0.05, 1 - Math.max(0, Math.min(0.95, Number(business.damage.penalty) || 0)));
}

/** Gross income per second, before lease suspension; includes VP and boosts. */
export function grossIncomeOf(state, business, now = Date.now(), options = {}) {
  if (!business?.unlocked) return 0;
  const vp = vpMultiplierForBusiness(business);
  const boost = boostMultiplier(state, business.id, now);
  const prestige = prestigeIncomeFactor(state);
  const currency = currencyOfBusiness(business.id);
  const bunkerShop = bunkerCurrencyMultiplier(state, currency);
  // Supply-chain bonuses are additive to the normal route bonus and never
  // replace production: an idle or damaged upstream simply contributes 0%.
  const supply = options.supply === false
    ? { bonusPct: 0 }
    : supplyBonusForBusiness(state, business.id, now);
  const supplyMultiplier = 1 + (Number(supply?.bonusPct) || 0) / 100;
  // Terrain traits, built transit links, the city's landmark perk and an event
  // overdrive all fold into one spatial multiplier, applied exactly once.
  const spatial = mapBusinessFactor(state, business, now);
  return productivityOf(state, business, now) * GAME.ratePerProductivity * vp * boost * prestige * rewardedIncomeMultiplier(state, now) * bunkerShop * cityIncomeFactor(state, business) * damageFactor(business) * founderMonumentMultiplier(state) * supplyMultiplier * spatial;
}

/**
 * A rewarded Cash crate: five minutes of the city's current Cash income,
 * rounded down to the nearest 100 and never below 500. The rate already
 * scales with districts, tiers, prestige and boosts, so the crate does too.
 */
export function cashCrateValue(state, now = Date.now()) {
  const rate = Object.values(state.businesses ?? {})
    .filter((business) => business.unlocked && currencyOfBusiness(business.id) === 'cash')
    .reduce((sum, business) => sum + grossIncomeOf(state, business, now), 0);
  return Math.max(500, Math.round((rate * 300) / 100) * 100);
}

/** Effective income per second in the district's currency. */
export function incomeOf(state, business, now = Date.now()) {
  if (!business?.unlocked) return 0;
  return grossIncomeOf(state, business, now) * incomeFactor(business, now);
}

/**
 * Weekly lease amount: a share of one week's GROSS income, never below the
 * base. Rent never changes because a business is suspended — otherwise falling
 * behind would make rent cheaper and delinquency would be rewarded.
 */
export function weeklyRent(state, business, now = Date.now()) {
  if (business.owned) return 0;
  const def = BUSINESS_BY_ID[business.id];
  const share = grossIncomeOf(state, business, now) * (GAME.weekMs / 1000) * GAME.leaseIncomeShare;
  return Math.max(def.leaseBase, Math.round(share));
}

/** Record a toolkit-debited purchase in the currency history. */
function recordSpend(state, currency, amount) {
  if (!(amount > 0)) return;
  state.stats.spent[currency] = (state.stats.spent[currency] ?? 0) + amount;
}

/** Next lease date for a business (null when owned). */
export function nextLeaseAt(business) {
  if (business.owned || !business.lease) return null;
  return toolkitNextDueDate(business.lease);
}

/** True once 60% of station types are built. */
export function isOperational(business) {
  if (!business.unlocked) return false;
  const crisis = crisisStatusOf(business);
  if (crisis !== 'normal') return false;
  const progress = stationProgress(business.stations, TOOLKIT_CONFIG);
  return progress.purchased >= Math.ceil(progress.total * 0.6);
}

/** Aggregate stats for a district. */
export function districtSummary(state, districtId, now = Date.now()) {
  let unlocked = 0;
  let operational = 0;
  let owned = 0;
  let income = 0;
  let rent = 0;
  let businesses = 0;
  for (const business of Object.values(state.businesses)) {
    if (business.districtId !== districtId) continue;
    businesses += 1;
    if (business.unlocked) {
      unlocked += 1;
      income += incomeOf(state, business, now);
      if (!business.owned) rent += weeklyRent(state, business, now);
      if (business.owned) owned += 1;
      if (isOperational(business)) operational += 1;
    }
  }
  return { businesses, unlocked, operational, owned, income, rent };
}

/** Total income per second of one currency across the whole empire. */
export function incomeForCurrency(state, currency, now = Date.now()) {
  let total = 0;
  for (const business of Object.values(state.businesses)) {
    if (!business.unlocked) continue;
    const district = districtOf(business.id);
    if (district.currency !== currency) continue;
    total += incomeOf(state, business, now);
  }
  return total;
}

/** Income per second of every currency. */
export function incomeByCurrency(state, now = Date.now()) {
  const totals = {};
  for (const business of Object.values(state.businesses)) {
    if (!business.unlocked) continue;
    const district = districtOf(business.id);
    totals[district.currency] = (totals[district.currency] ?? 0) + incomeOf(state, business, now);
  }
  return totals;
}

/** First business opened in a district sets the tone; this returns true once done. */
export function districtFounded(state, districtId) {
  return Boolean(state.districtFounded?.[districtId]);
}

/**
 * Open a business.
 * The first business in a district is free (the player's founding choice);
 * every later business costs its listed unlock price.
 */
export function openBusiness(state, businessId, now = Date.now()) {
  const business = state.businesses[businessId];
  const def = BUSINESS_BY_ID[businessId];
  if (!business) return { ok: false, reason: 'unknown-business' };
  const district = DISTRICT_BY_ID[def.districtId];
  if (!state.districts[def.districtId]?.unlocked) return { ok: false, reason: 'district-locked' };
  if (business.unlocked) return { ok: false, reason: 'already-open' };

  const founded = districtFounded(state, def.districtId);
  const cost = founded ? def.unlockCost : 0;
  if (cost > 0) {
    const paid = spendMoney(state, district.currency, cost);
    if (!paid.ok) return { ok: false, reason: 'insufficient-funds', cost, currency: district.currency };
  }

  business.unlocked = true;
  business.unlockedAt = now;
  const leaseAmount = Math.max(def.leaseBase, 1);
  business.lease = createLease({
    id: `${business.id}-lease`,
    buildingId: business.id,
    amount: leaseAmount,
    startAt: now,
    periodMs: GAME.weekMs,
    graceMs: GAME.weekMs * GAME.graceWeeks,
    penaltyRate: TOOLKIT_CONFIG.lease.penaltyRate,
    maxPenaltyRate: TOOLKIT_CONFIG.lease.maxPenaltyRate,
  });
  business.lease.originalAmount = leaseAmount;
  business.history.invested += cost;
  state.districtFounded = { ...(state.districtFounded ?? {}), [def.districtId]: true };
  if (def.districtId === 'area1') state.initialChoiceMade = true;
  return { ok: true, cost, currency: district.currency };
}

/** Cost to build the next unit of a station. */
export function stationCost(state, businessId, stationIndex) {
  const business = state.businesses[businessId];
  return nextUnitCost(business.stations, stationTypes(businessId), `s${stationIndex + 1}`, TOOLKIT_CONFIG);
}

/** Buy a station (once) — subsequent investment is upgrades. */
export function buyStation(state, businessId, stationIndex, now = Date.now()) {
  const business = state.businesses[businessId];
  if (['destroyed', 'foreclosed'].includes(crisisStatusOf(business))) return { ok: false, reason: 'business-closed' };
  const currency = currencyOfBusiness(businessId);
  const result = buyUnitsWithWallet({
    stations: business.stations,
    types: stationTypes(businessId),
    typeId: `s${stationIndex + 1}`,
    wallet: state.wallets[currency],
    count: 1,
    now,
    config: TOOLKIT_CONFIG,
  });
  if (!result.ok) return { ok: false, reason: result.reason, cost: result.cost, currency };
  business.stations = result.stations;
  state.wallets[currency] = result.wallet;
  business.history.invested += result.cost;
  recordSpend(state, currency, result.cost);
  return { ok: true, cost: result.cost, currency };
}

/** Next upgrade cost for a built station. */
export function stationUpgradeCostFor(state, businessId, stationIndex) {
  const business = state.businesses[businessId];
  return stationUpgradeCost(business.stations, stationTypes(businessId), `s${stationIndex + 1}`, TOOLKIT_CONFIG);
}

/** Upgrade a built station by one level. */
export function upgradeStationAt(state, businessId, stationIndex, now = Date.now()) {
  const business = state.businesses[businessId];
  if (['destroyed', 'foreclosed'].includes(crisisStatusOf(business))) return { ok: false, reason: 'business-closed' };
  const currency = currencyOfBusiness(businessId);
  const result = toolkitUpgradeStation({
    stations: business.stations,
    types: stationTypes(businessId),
    typeId: `s${stationIndex + 1}`,
    wallet: state.wallets[currency],
    now,
    config: TOOLKIT_CONFIG,
  });
  if (!result.ok) return { ok: false, reason: result.reason, cost: result.cost, currency };
  business.stations = result.stations;
  state.wallets[currency] = result.wallet;
  business.history.invested += result.cost;
  recordSpend(state, currency, result.cost);
  return { ok: true, cost: result.cost, currency, level: result.level };
}

/** Per-station rows for the interior and management UI. */
export function stationRows(state, businessId, now = Date.now()) {
  const business = state.businesses[businessId];
  const types = stationTypes(businessId);
  const district = districtOf(businessId);
  const levelMultiplier = GAME.businessLevelMultiplier ** (business.level - 1);
  const ownershipMultiplier = business.owned ? 1 + GAME.ownershipBonus : 1;
  const bonus = teamBonus(state, business);
  const tap = tapOverdriveOf(business, now);

  return types.map((type, index) => {
    const station = business.stations[index];
    const built = station.units > 0;
    const previousBuilt = index === 0 || business.stations[index - 1].units > 0;
    const suspended = ['destroyed', 'foreclosed', 'strike'].includes(crisisStatusOf(business));
  const productivity = built && !suspended
      ? toolkitStationProductivity(station, type, {
          workerBonus: bonus,
          multipliers: [levelMultiplier, ownershipMultiplier, district.costScale],
          config: TOOLKIT_CONFIG,
        }) * (tap?.index === index ? Math.max(1, Number(tap.multiplier) || 2) : 1)
      : 0;
    return {
      index,
      typeId: type.id,
      name: type.name,
      built,
      unlocked: built || previousBuilt,
      level: station.upgrades,
      units: station.units,
      productivity,
      income: productivity * GAME.ratePerProductivity,
      cost: built
        ? stationUpgradeCost(business.stations, types, type.id, TOOLKIT_CONFIG)
        : nextUnitCost(business.stations, types, type.id, TOOLKIT_CONFIG),
    };
  });
}

/** Cost of the next business-level upgrade. */
export function businessUpgradeCost(state, businessId) {
  const business = state.businesses[businessId];
  const district = districtOf(businessId);
  const base = exponentialCost({
    base: 1500 * district.costScale * (1 + 0.25 * business.index),
    growth: 1.9,
    owned: business.level - 1,
    rounding: 'ceil',
    minCost: 1,
  });
  return Math.max(1, Math.ceil(base * mapUpgradeMultiplier(state, activeCityId(state), district.id)));
}

/** Buy one business level (+15% output each). */
export function upgradeBusinessLevel(state, businessId, now = Date.now()) {
  const business = state.businesses[businessId];
  if (['destroyed', 'foreclosed'].includes(crisisStatusOf(business))) return { ok: false, reason: 'business-closed' };
  const currency = currencyOfBusiness(businessId);
  const cost = businessUpgradeCost(state, businessId);
  const paid = spendMoney(state, currency, cost);
  if (!paid.ok) return { ok: false, reason: 'insufficient-funds', cost, currency };
  business.level += 1;
  business.history.invested += cost;
  business.lastUpgradeAt = now;
  return { ok: true, cost, currency, level: business.level };
}

/**
 * "MAX ALL": buy the cheapest affordable upgrade (a built station or a
 * business level) across every open business, and repeat until the wallet can
 * no longer cover the cheapest one. Nothing renders and nothing saves inside
 * the loop, so the caller applies the whole batch with one save and one
 * re-render. Only Lifetime VIPs reach this from the UI.
 */
export function maxAllUpgrades(state, now = Date.now()) {
  const spent = {};
  let purchases = 0;
  for (let guard = 0; guard < 500; guard += 1) {
    let best = null;
    for (const business of Object.values(state.businesses)) {
      if (!business.unlocked) continue;
      if (['destroyed', 'foreclosed', 'strike', 'delinquent'].includes(crisisStatusOf(business))) continue;
      const currency = currencyOfBusiness(business.id);
      const available = balanceOf(state, currency);
      const types = stationTypes(business.id);
      for (let index = 0; index < business.stations.length; index += 1) {
        // Upgrades only: building the next station is a separate decision.
        if (!(business.stations[index].units > 0)) continue;
        const cost = stationUpgradeCost(business.stations, types, types[index].id, TOOLKIT_CONFIG);
        if (!(cost > 0) || cost > available) continue;
        if (!best || cost < best.cost) best = { kind: 'station', businessId: business.id, index, cost };
      }
      const levelCost = businessUpgradeCost(state, business.id);
      if (levelCost > 0 && levelCost <= available && (!best || levelCost < best.cost)) {
        best = { kind: 'level', businessId: business.id, cost: levelCost };
      }
    }
    if (!best) break;
    const result = best.kind === 'level'
      ? upgradeBusinessLevel(state, best.businessId, now)
      : upgradeStationAt(state, best.businessId, best.index, now);
    if (!result.ok) break;
    spent[result.currency] = (spent[result.currency] ?? 0) + result.cost;
    purchases += 1;
  }
  return { ok: true, purchases, spent };
}

/** Cost of the next worker slot. */
export function slotUpgradeCost(state, businessId) {
  const business = state.businesses[businessId];
  const district = districtOf(businessId);
  const base = exponentialCost({
    base: 9000 * district.costScale,
    growth: 3,
    owned: business.slots - GAME.baseWorkerSlots,
    rounding: 'ceil',
    minCost: 1,
  });
  return Math.max(1, Math.ceil(base * mapUpgradeMultiplier(state, activeCityId(state), district.id)));
}

/** Add a worker slot (max 5). */
export function addWorkerSlot(state, businessId) {
  const business = state.businesses[businessId];
  if (['destroyed', 'foreclosed'].includes(crisisStatusOf(business))) return { ok: false, reason: 'business-closed' };
  if (business.slots >= GAME.maxWorkerSlots) return { ok: false, reason: 'max-slots' };
  const currency = currencyOfBusiness(businessId);
  const cost = slotUpgradeCost(state, businessId);
  const paid = spendMoney(state, currency, cost);
  if (!paid.ok) return { ok: false, reason: 'insufficient-funds', cost, currency };
  business.slots += 1;
  business.assignments.push(null);
  business.history.invested += cost;
  return { ok: true, cost, currency, slots: business.slots };
}

/** Buyout price for a business (toolkit formula, current rent). */
export function buyoutPriceFor(state, businessId) {
  const business = state.businesses[businessId];
  const district = districtOf(businessId);
  const rent = weeklyRent(state, business);
  return evaluateBuyout(
    { id: business.id, stations: business.stations, lease: { amount: rent }, owned: business.owned, districtTier: district.order + 1 },
    { config: TOOLKIT_CONFIG },
  );
}

/** Purchase the building outright: ends the lease permanently. */
export function buyBuilding(state, businessId, now = Date.now()) {
  const business = state.businesses[businessId];
  if (['destroyed', 'foreclosed'].includes(crisisStatusOf(business))) return { ok: false, reason: 'business-closed' };
  const district = districtOf(businessId);
  const currency = district.currency;
  if (!business.owned && leaseStateOf(business, now).status !== 'current') {
    return { ok: false, reason: 'lease-in-arrears', price: buyoutPriceFor(state, businessId).price, currency };
  }

  const rent = weeklyRent(state, business);
  const lease = business.lease?.active
    ? { ...business.lease, amount: rent }
    : createLease({
        id: `${business.id}-lease`,
        buildingId: business.id,
        amount: Math.max(1, rent),
        startAt: now,
        periodMs: GAME.weekMs,
        graceMs: GAME.weekMs * GAME.graceWeeks,
      });
  lease.originalAmount = lease.originalAmount ?? lease.amount;
  const proxy = { id: business.id, stations: business.stations, owned: business.owned, districtTier: district.order + 1, lease };
  const result = purchaseBuilding(proxy, { wallet: state.wallets[currency], now, config: TOOLKIT_CONFIG });
  if (!result.ok) return { ok: false, reason: result.reason, price: result.price, currency };
  state.wallets[currency] = result.wallet;
  business.owned = true;
  business.purchasedAt = now;
  business.purchasePrice = result.price;
  business.history.invested += result.price;
  recordSpend(state, currency, result.price);
  business.lease = result.building.lease;
  state.stats.businessesOwned = Object.values(state.businesses).filter((entry) => entry.owned).length;
  return { ok: true, price: result.price, currency };
}

/**
 * Settle due leases.
 * Only `maxPeriods` periods are charged per call so a long offline gap cannot
 * trigger a rent avalanche; the rest stay visible as overdue and payable.
 */
export function settleLeases(state, now = Date.now(), { maxPeriods = 1 } = {}) {
  const events = [];
  for (const business of Object.values(state.businesses)) {
    if (!business.unlocked || business.owned || !business.lease?.active) continue;
    // Delinquent/foreclosed leases are settled through crisis recovery so the
    // bank's interest is never bypassed by ordinary autopay.
    if (['active', 'foreclosed'].includes(business.leaseCrisis?.status)) continue;
    const due = periodsDue(business.lease, now) - business.lease.paidPeriods.length;
    if (due <= 0) continue;

    const currency = currencyOfBusiness(business.id);
    business.lease.amount = Math.max(1, weeklyRent(state, business, now));

    let paid = 0;
    for (let index = 0; index < Math.min(due, maxPeriods); index += 1) {
      const result = payLease(business.lease, { now, wallet: state.wallets[currency] });
      if (!result.ok) {
        events.push({ businessId: business.id, ok: false, reason: result.reason, currency });
        break;
      }
      business.lease = result.lease;
      state.wallets[currency] = result.wallet;
      business.history.leases += result.amount;
      state.stats.spent[currency] = (state.stats.spent[currency] ?? 0) + result.amount;
      paid += 1;
    }
    if (paid > 0) events.push({ businessId: business.id, ok: true, paid, currency });
  }
  return events;
}

/** Pay every overdue period for one business. */
export function payOverdue(state, businessId, now = Date.now()) {
  const business = state.businesses[businessId];
  if (business.leaseCrisis?.status === 'active') {
    return { ok: false, reason: 'crisis-recovery-required', currency: currencyOfBusiness(businessId) };
  }
  if (!business?.lease?.active) return { ok: false, reason: 'no-lease' };
  const currency = currencyOfBusiness(businessId);
  business.lease.amount = Math.max(1, weeklyRent(state, business, now));
  let paid = 0;
  let spent = 0;
  for (let index = 0; index < 24; index += 1) {
    const result = payLease(business.lease, { now, wallet: state.wallets[currency] });
    if (!result.ok) {
      return paid > 0
        ? { ok: true, paid, spent, currency }
        : { ok: false, reason: result.reason, cost: result.cost, currency };
    }
    business.lease = result.lease;
    state.wallets[currency] = result.wallet;
    business.history.leases += result.amount;
    state.stats.spent[currency] = (state.stats.spent[currency] ?? 0) + result.amount;
    paid += 1;
    spent += result.amount;
  }
  return { ok: paid > 0, paid, spent, currency };
}

/** Current active-city statistics used by the world map and saved summaries. */
export function activeCitySummary(state, now = Date.now()) {
  const open = Object.values(state.businesses).filter((business) => business.unlocked);
  let owned = 0;
  let operational = 0;
  for (const business of open) {
    if (business.owned) owned += 1;
    if (isOperational(business)) operational += 1;
  }
  const byCurrency = incomeByCurrency(state, now);
  return {
    income: Object.values(byCurrency).reduce((sum, value) => sum + value, 0),
    byCurrency,
    open: open.length,
    owned,
    operational,
    businesses: Object.keys(state.businesses).length,
    currency: state.cityCurrency,
    prestiges: state.world?.prestigeLevel ?? 0,
  };
}

/** Full financial snapshot used by the business and finance screens. */
export function businessSnapshot(state, businessId, now = Date.now()) {
  const business = state.businesses[businessId];
  const def = BUSINESS_BY_ID[businessId];
  const district = districtOf(businessId);
  const income = incomeOf(state, business, now);
  const grossIncome = grossIncomeOf(state, business, now);
  const rent = weeklyRent(state, business, now);
  const progress = stationProgress(business.stations, TOOLKIT_CONFIG);
  const lease = leaseStateOf(business, now);
  const weeklyIncome = income * (GAME.weekMs / 1000);
  const vp = vpSummary(business);
  const boost = activeBoost(state, businessId, now);
  const baseProductivity = productivityOf(state, business, now);
  return {
    id: businessId,
    def,
    district,
    business,
    currency: district.currency,
    unlocked: business.unlocked,
    owned: business.owned,
    income,
    grossIncome,
    incomePerMinute: income * 60,
    weeklyIncome,
    rent,
    netWeekly: weeklyIncome - rent,
    level: business.level,
    productivity: baseProductivity,
    effectiveProductivity: baseProductivity * vp.current.multiplier * (boost ? 1 + boost.bonus : 1),
    vp,
    vpCost: vpCostFor(state, businessId),
    boost,
    workerBonus: teamBonus(state, business),
    stationsBuilt: progress.purchased,
    stationsTotal: progress.total,
    stationRatio: progress.ratio,
    eligibleForBuyout: progress.eligible,
    buyout: buyoutPriceFor(state, businessId),
    leaseStatus: lease.status,
    crisisStatus: crisisStatusOf(business),
    leaseCrisis: business.leaseCrisis ?? null,
    strike: business.strike ?? null,
    destruction: business.destruction ?? null,
    damage: business.damage ?? null,
    damageFactor: damageFactor(business),
    nextLeaseAt: nextLeaseAt(business),
    investment: business.history.invested,
    history: business.history,
    operational: isOperational(business),
    assignments: business.assignments,
    slots: business.slots,
  };
}
