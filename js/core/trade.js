/**
 * Trade routes are a small permanent network layer between unlocked cities.
 * Each route still improves gross income in both endpoints; the network is stored
 * on world meta so it survives city snapshots and prestige resets.
 *
 * On top of that, every route is a supply chain: an upstream business ships
 * themed cargo to a downstream business. The downstream output bonus follows the
 * route's Supply Tier, but it only applies while the upstream business has an
 * active station. Idle or damaged upstream businesses pause the bonus instead of
 * halting downstream production.
 */

import {
  BUSINESS_BY_ID,
  DISTRICT_BY_ID,
  supplyChainConfig,
} from '../data/config.js';
import { CITY_BY_ID } from '../data/world.js';
import { TRADE, createTradeState } from '../data/trade.js';
import { addMoney, balanceOf, spendMoney } from './economy.js';
import { crisisStatusOf, grossIncomeOf } from './business.js';

const CARGO_BY_CONSUMER = Object.freeze({
  area1: 'Fresh Produce',
  area2: 'Prepared Goods',
  area3: 'Luxury Goods',
  area4: 'Refined Alloys',
  area5: 'Capital Notes',
  area6: 'Luxury Goods',
  area7: 'Microchips',
});

export function tradeRoutes(state, now = Date.now()) {
  const routes = Array.isArray(state?.world?.trade?.routes) ? state.world.trade.routes : [];
  // Pairings are lazy so a route restored from an older save also gets its
  // supplier, consumer and cargo without waiting for the panel to open.
  for (const route of routes) {
    if (!route.supply || route.supplyTier === undefined || route.supplyBonusPct === undefined) {
      ensureSupplyRoute(state, route, now);
    }
  }
  return routes;
}

export function ensureTrade(state, now = Date.now()) {
  if (!state?.world) return null;
  if (!state.world.trade || typeof state.world.trade !== 'object') state.world.trade = createTradeState();
  if (!Array.isArray(state.world.trade.routes)) state.world.trade.routes = [];
  state.world.trade.routes = state.world.trade.routes
    .filter((route) => route && CITY_BY_ID[route.from] && CITY_BY_ID[route.to] && route.from !== route.to)
    .slice(0, TRADE.maxRoutes);
  ensureSupplyChains(state, now);
  return state.world.trade;
}

export function tradeMultiplier(state, cityId) {
  const routes = tradeRoutes(state).filter((route) => route.from === cityId || route.to === cityId);
  return 1 + Math.min(TRADE.maxBonus, routes.length * TRADE.bonusPerRoute);
}

export function tradeRouteCost(state, targetId) {
  const active = CITY_BY_ID[state?.world?.activeCityId];
  const existing = tradeRoutes(state).length;
  return Math.round((active?.seed ?? 1500) * 3 * (1 + existing * 0.5));
}

export function canCreateTradeRoute(state, targetId) {
  const activeId = state?.world?.activeCityId;
  const target = CITY_BY_ID[targetId];
  if (!activeId || !target || !state?.world?.cities?.[targetId]?.unlocked) return { ok: false, reason: 'city-locked' };
  if (activeId === targetId) return { ok: false, reason: 'same-city' };
  if (tradeRoutes(state).length >= TRADE.maxRoutes) return { ok: false, reason: 'route-limit' };
  if (tradeRoutes(state).some((route) => (route.from === activeId && route.to === targetId) || (route.from === targetId && route.to === activeId))) {
    return { ok: false, reason: 'route-exists' };
  }
  return { ok: true };
}

export function createTradeRoute(state, targetId, now = Date.now()) {
  ensureTrade(state, now);
  const allowed = canCreateTradeRoute(state, targetId);
  if (!allowed.ok) return allowed;
  const active = CITY_BY_ID[state.world.activeCityId];
  const cost = tradeRouteCost(state, targetId);
  const paid = spendMoney(state, active.currency, cost);
  if (!paid.ok) return { ok: false, reason: paid.reason ?? 'insufficient-funds', cost, currency: active.currency };
  const route = {
    id: `route-${now}-${targetId}`,
    from: active.id,
    to: targetId,
    createdAt: now,
  };
  state.world.trade.routes.push(route);
  ensureSupplyRoute(state, route, now);
  return { ok: true, route, cost, currency: active.currency };
}

/* ---------------------------------------------------------- supply chains */

function clampTier(tier, config) {
  const max = Math.max(1, Math.min(5, Math.floor(Number(config?.maxTier) || 5)));
  return Math.max(1, Math.min(max, Math.floor(Number(tier) || 1)));
}

function districtOfBusiness(businessId) {
  const def = BUSINESS_BY_ID[businessId];
  return def ? DISTRICT_BY_ID[def.districtId] ?? null : null;
}

function businessesForCity(state, cityId) {
  const city = CITY_BY_ID[cityId];
  if (!city) return [];
  if (state.world?.activeCityId === cityId) return Object.values(state.businesses ?? {});
  const snapshot = state.world?.cities?.[cityId]?.snapshot;
  return snapshot?.businesses ? Object.values(snapshot.businesses) : [];
}

function staticBusinessesForCity(cityId) {
  const city = CITY_BY_ID[cityId];
  if (!city) return [];
  // The first district's currency changes with the active city, so the static
  // fallback keys off the district order instead of that mutable currency.
  return Object.values(BUSINESS_BY_ID)
    .filter((def) => DISTRICT_BY_ID[def.districtId]?.order === 0)
    .sort((a, b) => (a.index - b.index) || a.districtId.localeCompare(b.districtId));
}

function districtUnlocked(state, cityId, districtId) {
  if (state.world?.activeCityId === cityId) return Boolean(state.districts?.[districtId]?.unlocked);
  const snapshot = state.world?.cities?.[cityId]?.snapshot;
  if (snapshot?.districts) return Boolean(snapshot.districts[districtId]?.unlocked);
  // A route can reach an unlocked city before it is visited; its first district
  // is the only one the static defaults can safely assume.
  return DISTRICT_BY_ID[districtId]?.order === 0;
}

function candidatesForCity(state, cityId) {
  const city = CITY_BY_ID[cityId];
  if (!city) return [];
  const actual = businessesForCity(state, cityId);
  const rank = (a, b) => {
    const da = BUSINESS_BY_ID[a.id];
    const db = BUSINESS_BY_ID[b.id];
    return (DISTRICT_BY_ID[da.districtId].order - DISTRICT_BY_ID[db.districtId].order)
      || (da.index - db.index);
  };
  const eligible = actual
    .filter((business) => {
      const def = BUSINESS_BY_ID[business.id];
      const district = def ? DISTRICT_BY_ID[def.districtId] : null;
      return district && business.unlocked && districtUnlocked(state, cityId, district.id);
    })
    .sort(rank);
  if (eligible.length) return eligible;
  // An unvisited city has no snapshot yet, and a visited city can have no
  // unlocked business in its first district. Keep the contract visible with
  // the static first-district business; the bonus waits for it to open.
  return staticBusinessesForCity(cityId)
    .filter((business) => {
      const district = BUSINESS_BY_ID[business.id] ? DISTRICT_BY_ID[BUSINESS_BY_ID[business.id].districtId] : null;
      return district && districtUnlocked(state, cityId, district.id);
    })
    .sort(rank);
}

function businessByIdInCity(state, cityId, businessId) {
  if (!businessId) return null;
  const actual = businessesForCity(state, cityId).find((business) => business.id === businessId);
  return actual ?? null;
}

function stationActive(business) {
  if (!business?.unlocked) return false;
  if (business.damage?.status === 'damaged') return false;
  if (crisisStatusOf(business) !== 'normal') return false;
  return Array.isArray(business.stations) && business.stations.some((station) => station?.units > 0);
}

function chooseSupplier(state, cityId) {
  const candidates = candidatesForCity(state, cityId);
  if (!candidates.length) return null;
  return candidates.find((business) => stationActive(business)) ?? candidates[0];
}

function chooseConsumer(state, cityId) {
  return candidatesForCity(state, cityId)[0] ?? null;
}

/** A deterministic thematic cargo name from the two districts and tier. */
export function supplyCargoFor(supplierDistrictId, consumerDistrictId, tier = 1) {
  const supplier = DISTRICT_BY_ID[supplierDistrictId];
  const consumer = DISTRICT_BY_ID[consumerDistrictId];
  const important = (district) => district?.id;
  const industrial = important(supplier) === 'area4'
    || important(supplier) === 'area7'
    || important(consumer) === 'area4'
    || important(consumer) === 'area7';
  if (industrial) {
    if (tier >= 4 || important(consumer) === 'area7') return 'Microchips';
    if (tier >= 2) return 'Refined Alloys';
    return 'Raw Materials';
  }
  if (important(consumer) === 'area5') return 'Capital Notes';
  return CARGO_BY_CONSUMER[important(consumer)] ?? 'Luxury Goods';
}

function cargoForBusinesses(state, supplierId, consumerId, tier) {
  const supplier = districtOfBusiness(supplierId);
  const consumer = districtOfBusiness(consumerId);
  return supplyCargoFor(supplier?.id, consumer?.id, tier);
}

function newSupply(state, route, now) {
  const supplier = chooseSupplier(state, route.from);
  const consumer = chooseConsumer(state, route.to);
  if (!supplier || !consumer) return null;
  const supplierDistrict = districtOfBusiness(supplier.id);
  const consumerDistrict = districtOfBusiness(consumer.id);
  if (!supplierDistrict || !consumerDistrict) return null;
  return {
    supplierBusinessId: supplier.id,
    consumerBusinessId: consumer.id,
    supplierDistrictId: supplierDistrict.id,
    consumerDistrictId: consumerDistrict.id,
    cargo: supplyCargoFor(supplierDistrict.id, consumerDistrict.id, 1),
    tier: 1,
    contracts: 0,
    contractStartedAt: now,
    lastContractAt: null,
  };
}

function supplyStillValid(state, route, supply) {
  if (!supply || typeof supply !== 'object') return false;
  if (!BUSINESS_BY_ID[supply.supplierBusinessId] || !BUSINESS_BY_ID[supply.consumerBusinessId]) return false;
  // District currencies are live: the first district adopts the active city's
  // currency, so validating against a snapshot would repair the pairing on
  // every city switch and reset its tier.
  return Boolean(districtOfBusiness(supply.supplierBusinessId) && districtOfBusiness(supply.consumerBusinessId));
}

/** Pair or repair one route's upstream supplier and downstream consumer. */
export function ensureSupplyRoute(state, route, now = Date.now()) {
  if (!route) return null;
  const config = supplyChainConfig();
  if (!supplyStillValid(state, route, route.supply)) route.supply = newSupply(state, route, now);
  if (!route.supply) return null;
  const supply = route.supply;
  supply.tier = clampTier(supply.tier, config);
  if (!Number.isFinite(Number(supply.contractStartedAt))) supply.contractStartedAt = now;
  if (!Number.isFinite(Number(supply.contracts))) supply.contracts = 0;
  const consumerDistrict = districtOfBusiness(supply.consumerBusinessId);
  supply.consumerDistrictId = consumerDistrict?.id ?? supply.consumerDistrictId;
  supply.cargo = supplyCargoFor(supply.supplierDistrictId, supply.consumerDistrictId, supply.tier);
  // Keep the route's friendly aliases in sync for the panel and map.
  route.supplierBusinessId = supply.supplierBusinessId;
  route.consumerBusinessId = supply.consumerBusinessId;
  route.cargo = supply.cargo;
  route.supplyTier = supply.tier;
  route.supplyBonusPct = supplyBonusPct(supply.tier, config);
  return supply;
}

export function ensureSupplyChains(state, now = Date.now()) {
  for (const route of tradeRoutes(state)) ensureSupplyRoute(state, route, now);
  return tradeRoutes(state);
}

export function supplyTierOf(route, config = supplyChainConfig()) {
  return clampTier(route?.supply?.tier, config);
}

/** Permanent route bonus before the upstream-active check. */
export function supplyBonusPct(tier, config = supplyChainConfig()) {
  const t = clampTier(tier, config);
  return Math.round((config.baseBonusPct + (t - 1) * config.bonusPerTierPct) * 100) / 100;
}

export function supplyRouteForBusiness(state, businessId, now = Date.now()) {
  ensureSupplyChains(state, now);
  const activeCityId = state?.world?.activeCityId;
  const routes = tradeRoutes(state);
  // Business templates share the same ids in every city, so the active
  // endpoint (not the id) decides whether this business is the supplier or the
  // consumer. Prefer the downstream role when the active city is route.to.
  return routes.find((route) => route.to === activeCityId && route.supply?.consumerBusinessId === businessId)
    ?? routes.find((route) => route.from === activeCityId && route.supply?.supplierBusinessId === businessId)
    ?? null;
}

/**
 * Live status for one route: supplier/consumer names, cargo, tier, bonus and
 * whether the upstream is currently able to grant the bonus.
 */
export function supplyRouteInfo(state, route, now = Date.now()) {
  if (!route) return null;
  ensureSupplyRoute(state, route, now);
  const supply = route.supply;
  if (!supply) return null;
  const config = supplyChainConfig();
  const supplier = businessByIdInCity(state, route.from, supply.supplierBusinessId)
    ?? staticBusinessesForCity(route.from).find((business) => business.id === supply.supplierBusinessId);
  const consumer = businessByIdInCity(state, route.to, supply.consumerBusinessId)
    ?? staticBusinessesForCity(route.to).find((business) => business.id === supply.consumerBusinessId);
  const tier = supplyTierOf(route, config);
  const active = config.enabled && stationActive(supplier);
  const bonusPct = supplyBonusPct(tier, config);
  const requiredMs = Math.max(1, config.contractMinutesRequired) * 60_000;
  const startedAt = Number(supply.contractStartedAt) || Number(route.createdAt) || now;
  const elapsedMs = Math.max(0, now - startedAt);
  const shipmentComplete = elapsedMs >= requiredMs;
  return {
    route,
    supply,
    supplier,
    consumer,
    supplierBusinessId: supply.supplierBusinessId,
    consumerBusinessId: supply.consumerBusinessId,
    supplierDistrictId: supply.supplierDistrictId,
    consumerDistrictId: supply.consumerDistrictId,
    cargo: supply.cargo,
    tier,
    maxTier: config.maxTier,
    bonusPct,
    active,
    supplierActive: active,
    enabled: config.enabled,
    contracts: Number(supply.contracts) || 0,
    contractStartedAt: startedAt,
    contractRequiredMs: requiredMs,
    contractElapsedMs: elapsedMs,
    shipmentComplete,
    contractGemReward: config.contractGemReward,
    config,
  };
}

/** The multiplier applied to the downstream consumer's production. */
export function supplyBonusForBusiness(state, businessId, now = Date.now()) {
  const config = supplyChainConfig();
  if (!config.enabled) return { bonusPct: 0, active: false, role: null, route: null, info: null };
  const route = supplyRouteForBusiness(state, businessId, now);
  if (!route) return { bonusPct: 0, active: false, role: null, route: null, info: null };
  const info = supplyRouteInfo(state, route, now);
  if (!info) return { bonusPct: 0, active: false, role: null, route, info: null };
  const activeCityId = state?.world?.activeCityId;
  const role = info.route.to === activeCityId
    ? 'consumer'
    : info.route.from === activeCityId
      ? 'supplier'
      : info.consumerBusinessId === businessId ? 'consumer' : 'supplier';
  const active = role === 'consumer' && info.active;
  return {
    bonusPct: active ? info.bonusPct : 0,
    fullBonusPct: info.bonusPct,
    active,
    role,
    route,
    info,
  };
}

/** Contract price and completion state for one route. */
export function supplyContractQuote(state, routeId, now = Date.now()) {
  const route = tradeRoutes(state).find((entry) => entry.id === routeId) ?? null;
  if (!route) return { ok: false, reason: 'route-missing' };
  const info = supplyRouteInfo(state, route, now);
  if (!info || !info.supplier) return { ok: false, reason: 'supplier-missing', route };
  const config = info.config;
  if (!config.enabled) return { ok: false, reason: 'supply-disabled', route, info };
  const maxed = info.tier >= info.maxTier;
  // The contract is priced on the supplier's own output; never price it on
  // the downstream consumer bonus (their template ids can be the same).
  const grossIncome = grossIncomeOf(state, info.supplier, now, { supply: false });
  const currency = districtOfBusiness(info.supplierBusinessId)?.currency ?? 'cash';
  const waitingCost = info.shipmentComplete
    ? 0
    : Math.max(1, Math.ceil(grossIncome * 60 * Math.max(1, config.contractMinutesRequired)));
  const canAfford = balanceOf(state, currency) >= waitingCost;
  return {
    ok: true,
    route,
    info,
    maxed,
    tier: info.tier,
    maxTier: info.maxTier,
    bonusPct: info.bonusPct,
    nextBonusPct: maxed ? info.bonusPct : supplyBonusPct(info.tier + 1, config),
    cargo: info.cargo,
    currency,
    cost: waitingCost,
    baseCost: Math.max(1, Math.ceil(grossIncome * 60 * Math.max(1, config.contractMinutesRequired))),
    waiting: !info.shipmentComplete,
    shipmentComplete: info.shipmentComplete,
    elapsedMs: info.contractElapsedMs,
    requiredMs: info.contractRequiredMs,
    gems: config.contractGemReward,
    canFulfill: !maxed && canAfford,
  };
}

/** Complete one contract: raise the tier, reset the shipment timer and pay Gems. */
export function fulfillSupplyContract(state, routeId, now = Date.now()) {
  const quote = supplyContractQuote(state, routeId, now);
  if (!quote.ok) return quote;
  if (quote.maxed) return { ok: false, reason: 'tier-maxed', quote };
  if (!quote.canFulfill) return { ok: false, reason: quote.waiting ? 'insufficient-funds' : 'insufficient-funds', quote };
  if (quote.cost > 0) {
    const paid = spendMoney(state, quote.currency, quote.cost);
    if (!paid.ok) return { ok: false, reason: paid.reason ?? 'insufficient-funds', quote };
  }
  const supply = quote.route.supply;
  const config = quote.info.config;
  const nextTier = clampTier(quote.tier + 1, config);
  supply.tier = nextTier;
  supply.contracts = Math.max(0, Math.floor(Number(supply.contracts) || 0)) + 1;
  supply.contractStartedAt = now;
  supply.lastContractAt = now;
  supply.cargo = supplyCargoFor(supply.supplierDistrictId, quote.info.consumerDistrictId, nextTier);
  quote.route.supplyTier = nextTier;
  quote.route.cargo = supply.cargo;
  quote.route.supplyBonusPct = supplyBonusPct(nextTier, config);
  if (config.contractGemReward > 0) addMoney(state, 'gems', config.contractGemReward);
  return {
    ok: true,
    route: quote.route,
    tier: nextTier,
    bonusPct: supplyBonusPct(nextTier, config),
    gems: config.contractGemReward,
    cost: quote.cost,
    currency: quote.currency,
    cargo: supply.cargo,
  };
}

/** Active routes involving one city, with live supply-chain status. */
export function supplyRoutesForCity(state, cityId, now = Date.now()) {
  ensureSupplyChains(state, now);
  return tradeRoutes(state)
    .filter((route) => route.from === cityId || route.to === cityId)
    .map((route) => supplyRouteInfo(state, route, now))
    .filter(Boolean);
}

export { TRADE };
