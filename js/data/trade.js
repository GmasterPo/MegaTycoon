/** Permanent trade routes between unlocked cities. */

export const TRADE = Object.freeze({
  maxRoutes: 3,
  bonusPerRoute: 0.08,
  maxBonus: 0.24,
});

export function createTradeState() {
  return { routes: [] };
}
