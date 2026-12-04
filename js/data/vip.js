/**
 * VIP storefront, time skips, business boosts and the VP progression.
 *
 * All numbers are configurable here. Prices are placeholders and no payment
 * provider is involved. VP bonuses scale from level 0 with segmented per-level
 * curves so milestone values stay close to the design targets without
 * hard-coding 60 levels.
 */

export const VIP = Object.freeze({
  id: 'vip',
  title: 'Mega City VIP',
  subtitle: 'Velocity Pass',
  /** The pass: bought again when it lapses. */
  price: '$9.99',
  passDays: 30,
  /** One-time founder unlock: never lapses. */
  lifetimePrice: '$25',
  /** No payment provider is wired, so the storefront advertises a locked status. */
  unlockEnabled: false,
  pitch: 'The Velocity Pass adds VP — Velocity Program to every business for 30 days. A one-time Founder unlock keeps it forever.',
  benefits: Object.freeze([
    'VP — Velocity Program on every business',
    'Speed and income levels up to VP 60',
    'Milestone plaques with permanent output',
    '30-day pass $9.99 · Founder lifetime $25',
  ]),
  features: Object.freeze([
    {
      id: 'skips',
      icon: '⏩',
      title: 'Income Time Skips',
      text: 'Simulate current production instantly with Gems. Rent reserve is deducted and every payout uses the live income pipeline.',
      core: true,
    },
    {
      id: 'boosts',
      icon: '⚡',
      title: 'Business Boosts',
      text: 'Target one business at a time with Bronze to Platinum boosts, from +50% to +300%, paid in Gems.',
      core: true,
    },
    {
      id: 'vp',
      icon: '🏁',
      title: 'VP — Velocity Program',
      text: 'Permanent per-business levels that raise speed and income, with milestone badges and rewards.',
    },
  ]),
});

/**
 * A time skip simulates rent from a reserve capped at this share of gross
 * output, so a purchased skip always pays something even on a low-output
 * leased business. The cap is not added to arrears.
 */
export const TIME_SKIP_LEASE_CAP = 0.4;

export const TIME_SKIPS = Object.freeze([
  { id: '5m', label: '5 Minutes', durationMs: 5 * 60 * 1000, gems: 10 },
  { id: '15m', label: '15 Minutes', durationMs: 15 * 60 * 1000, gems: 25 },
  { id: '30m', label: '30 Minutes', durationMs: 30 * 60 * 1000, gems: 45 },
  { id: '1h', label: '1 Hour', durationMs: 60 * 60 * 1000, gems: 75 },
  { id: '4h', label: '4 Hours', durationMs: 4 * 60 * 60 * 1000, gems: 200 },
  { id: '8h', label: '8 Hours', durationMs: 8 * 60 * 60 * 1000, gems: 350 },
  { id: '24h', label: '24 Hours', durationMs: 24 * 60 * 60 * 1000, gems: 750 },
]);

export const BOOST_TIERS = Object.freeze([
  { id: 'bronze', name: 'Bronze Boost', durationMs: 5 * 60 * 1000, bonus: 0.5, gems: 25, color: '#c98a5a' },
  { id: 'silver', name: 'Silver Boost', durationMs: 15 * 60 * 1000, bonus: 1, gems: 75, color: '#c9d3df' },
  { id: 'gold', name: 'Gold Boost', durationMs: 30 * 60 * 1000, bonus: 2, gems: 150, color: '#f5c451' },
  { id: 'platinum', name: 'Platinum Boost', durationMs: 60 * 60 * 1000, bonus: 3, gems: 300, color: '#9fe7f5' },
]);

export const VP = Object.freeze({
  maxLevel: 60,
  /** Cost = baseCost × district.costScale × growth^level, in the district currency. */
  baseCost: 600,
  costGrowth: 1.38,
  /** Additive per-level segments; cumulative from the previous segment. */
  speedSegments: Object.freeze([
    { from: 1, perLevel: 0.05 },
    { from: 6, perLevel: 0.05 },
    { from: 11, perLevel: 0.1 },
    { from: 16, perLevel: 0.2 },
    { from: 21, perLevel: 0.3 },
    { from: 26, perLevel: 0.4 },
    { from: 31, perLevel: 0.5 },
  ]),
  incomeSegments: Object.freeze([
    { from: 1, perLevel: 0.05 },
    { from: 6, perLevel: 0.03 },
    { from: 11, perLevel: 0.07 },
    { from: 16, perLevel: 0.15 },
    { from: 21, perLevel: 0.2 },
    { from: 26, perLevel: 0.3 },
    { from: 31, perLevel: 0.4 },
  ]),
  /** Each achieved milestone grants this much extra permanent output, additively. */
  milestoneBonus: 0.05,
  milestones: Object.freeze([
    { level: 5, label: 'Copper plaque', reward: '+5% permanent VP output' },
    { level: 10, label: 'Silver plaque', reward: '+5% permanent VP output' },
    { level: 15, label: 'Gold plaque', reward: '+5% permanent VP output' },
    { level: 20, label: 'Platinum plaque', reward: '+5% permanent VP output' },
    { level: 25, label: 'Diamond plaque', reward: '+5% permanent VP output' },
    { level: 30, label: 'VIP landmark', reward: '+5% permanent VP output' },
    { level: 40, label: 'Skyline icon', reward: '+5% permanent VP output' },
    { level: 50, label: 'City legend', reward: '+5% permanent VP output' },
    { level: 60, label: 'Velocity monument', reward: '+5% permanent VP output' },
  ]),
});

/** Stacking note used in the UI: VP is additive, boosts multiply once. */
export const STACKING_NOTE =
  'VP speed and income bonuses stack additively with each other and with milestone rewards. One boost multiplies the result; boosts never stack with each other.';
