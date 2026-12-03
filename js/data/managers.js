/**
 * City managers: the automation layer for inactive cities.
 *
 * A manager is a city-local hire. Their upkeep is taken as a share of idle
 * gross income, so a manager can never create a negative city wallet. Higher
 * tiers trade more upkeep for a better idle window and routine crisis cover.
 */

export const MAX_MANAGER_TIER = 2;

/** Directors fix affordable incident damage while the player is elsewhere. */
export const AUTO_REPAIR = Object.freeze({
  markup: 0.15,
  maxPerPass: 2,
});

export const MANAGER_TIERS = Object.freeze([
  {
    tier: 1,
    name: 'Caretaker',
    tagline: 'Keeps the lights on',
    description: 'Improves idle efficiency and keeps routine lease work in order.',
    efficiencyBonus: 0.05,
    capBonusMs: 0,
    upkeepShare: 0.06,
    autoStrikes: false,
    autoRepairs: false,
  },
  {
    tier: 2,
    name: 'City Director',
    tagline: 'Runs the city while you are away',
    description: 'Extends the idle window, improves efficiency and settles strikes when the city can afford it.',
    efficiencyBonus: 0.12,
    capBonusMs: 15 * 60 * 1000,
    upkeepShare: 0.12,
    autoStrikes: true,
    autoRepairs: true,
  },
]);

export function createManagerState() {
  return { tier: 0, hiredAt: null, updatedAt: null };
}

export function managerTierDef(tier) {
  return MANAGER_TIERS.find((entry) => entry.tier === Math.max(0, Math.floor(Number(tier) || 0))) ?? null;
}

export function managerProfile(tier) {
  return managerTierDef(tier) ?? {
    tier: 0,
    name: 'No manager',
    tagline: 'Unmanaged',
    description: 'Hire a manager to improve this city while you are elsewhere.',
    efficiencyBonus: 0,
    capBonusMs: 0,
    upkeepShare: 0,
    autoStrikes: false,
    autoRepairs: false,
  };
}

/** Cost in the city's primary currency. Later managers cost more. */
export function managerCostFor(city, targetTier = 1) {
  const tier = Math.max(1, Math.min(MAX_MANAGER_TIER, Math.floor(Number(targetTier) || 1)));
  const base = Math.max(250, Number(city?.seed) || 1500);
  return Math.round(base * (tier === 1 ? 2.5 : 6));
}
