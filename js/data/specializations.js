/**
 * City specializations give each local economy a reason to exist beyond its
 * colour and currency. The bonus applies to one district's gross income in that
 * city; it is intentionally simple so it composes with prestige, trade and
 * bunker multipliers without becoming another opaque layer.
 */

export const SPECIALIZATIONS = Object.freeze([
  {
    id: 'civic',
    name: 'Civic Core',
    description: '+12% Downtown income',
    district: 'area1',
    incomeBonus: 0.12,
  },
  {
    id: 'industrial',
    name: 'Commercial Guild',
    description: '+14% Commercial income',
    district: 'area2',
    incomeBonus: 0.14,
  },
  {
    id: 'trade',
    name: 'Trade Crossroads',
    description: '+15% Entertainment income',
    district: 'area3',
    incomeBonus: 0.15,
  },
  {
    id: 'finance',
    name: 'Industrial Trust',
    description: '+16% Industrial income',
    district: 'area4',
    incomeBonus: 0.16,
  },
  {
    id: 'luxury',
    name: 'Financial Quarter',
    description: '+17% Financial income',
    district: 'area5',
    incomeBonus: 0.17,
  },
  {
    id: 'metro',
    name: 'Luxury Mile',
    description: '+18% Luxury income',
    district: 'area6',
    incomeBonus: 0.18,
  },
  {
    id: 'frontier',
    name: 'Metropolitan Gateway',
    description: '+20% Metropolitan income',
    district: 'area7',
    incomeBonus: 0.2,
  },
  {
    id: 'logistics',
    name: 'Logistics Hub',
    description: '+15% Industrial income',
    district: 'area4',
    incomeBonus: 0.15,
  },
  {
    id: 'hospitality',
    name: 'Hospitality Belt',
    description: '+13% Commercial income',
    district: 'area2',
    incomeBonus: 0.13,
  },
  {
    id: 'innovation',
    name: 'Innovation District',
    description: '+17% Luxury income',
    district: 'area6',
    incomeBonus: 0.17,
  },
]);

export function specializationForIndex(index) {
  return SPECIALIZATIONS[Math.abs(Math.floor(Number(index) || 0)) % SPECIALIZATIONS.length];
}
