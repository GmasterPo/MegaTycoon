/**
 * Trade routes are a small permanent network layer between unlocked cities.
 * Each route improves gross income in both endpoints; the network is stored on
 * world meta so it survives city snapshots and prestige resets.
 */

import { CITY_BY_ID } from '../data/world.js';
import { TRADE, createTradeState } from '../data/trade.js';
import { spendMoney } from './economy.js';

export function tradeRoutes(state) {
  return Array.isArray(state?.world?.trade?.routes) ? state.world.trade.routes : [];
}

export function ensureTrade(state) {
  if (!state?.world) return null;
  if (!state.world.trade || typeof state.world.trade !== 'object') state.world.trade = createTradeState();
  if (!Array.isArray(state.world.trade.routes)) state.world.trade.routes = [];
  state.world.trade.routes = state.world.trade.routes
    .filter((route) => route && CITY_BY_ID[route.from] && CITY_BY_ID[route.to] && route.from !== route.to)
    .slice(0, TRADE.maxRoutes);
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
  ensureTrade(state);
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
  return { ok: true, route, cost, currency: active.currency };
}

export { TRADE };
