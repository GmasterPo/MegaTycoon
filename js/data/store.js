/**
 * Currency store catalog.
 *
 * Pure data: no UI, no payment provider, no network. Prices are display-only
 * placeholders. Add or edit packages here and the storefront updates itself.
 *
 * Every package has a stable id, the currency it sells (`category`), base and
 * bonus quantities (the total is derived, never stored twice), a placeholder
 * price, a visual tier, an optional featured flag, a district association and
 * an availability flag.
 */

export const STORE_TIER_LABELS = Object.freeze({
  starter: 'Starter',
  popular: 'Popular',
  value: 'Best value',
  premium: 'Premium',
  mega: 'High value',
  elite: 'Elite',
});

function pkg(id, category, name, base, bonus, price, tier, districtId = null, featured = false) {
  return Object.freeze({
    id,
    category,
    name,
    base,
    bonus,
    price,
    tier,
    districtId,
    featured,
    available: true,
  });
}

export const STORE_CATEGORIES = Object.freeze([
  {
    id: 'gems',
    name: 'Gems',
    short: 'Gems',
    currency: 'gems',
    districtId: null,
    tagline: 'Premium currency',
  },
  {
    id: 'cash',
    name: 'Cash',
    short: 'Cash',
    currency: 'cash',
    districtId: 'area1',
    tagline: 'Downtown starter capital',
  },
  {
    id: 'gold',
    name: 'Gold',
    short: 'Gold',
    currency: 'gold',
    districtId: 'area2',
    tagline: 'Commercial District progression',
  },
  {
    id: 'rubies',
    name: 'Rubies',
    short: 'Rubies',
    currency: 'rubies',
    districtId: 'area3',
    tagline: 'Entertainment District and premium recruitment',
  },
  {
    id: 'tokens',
    name: 'Tokens',
    short: 'Tokens',
    currency: 'tokens',
    districtId: 'area4',
    tagline: 'Industrial District progression',
  },
  {
    id: 'platinum',
    name: 'Platinum',
    short: 'Platinum',
    currency: 'platinum',
    districtId: 'area5',
    tagline: 'Financial District progression',
  },
  {
    id: 'diamonds',
    name: 'Diamonds',
    short: 'Diamonds',
    currency: 'diamonds',
    districtId: 'area6',
    tagline: 'Luxury District progression',
  },
  {
    id: 'credits',
    name: 'Sovereign Credits',
    short: 'Credits',
    currency: 'credits',
    districtId: 'area7',
    tagline: 'Metropolitan District progression',
  },
]);

export const STORE_PACKAGES = Object.freeze([
  /* --------------------------------------------------------------- gems */
  pkg('gems-starter', 'gems', 'Starter Pack', 100, 0, '$0.99', 'starter'),
  pkg('gems-small', 'gems', 'Small Pack', 550, 50, '$4.99', 'popular'),
  pkg('gems-medium', 'gems', 'Medium Pack', 1200, 200, '$9.99', 'value', null, true),
  pkg('gems-large', 'gems', 'Large Pack', 2500, 500, '$19.99', 'premium'),
  pkg('gems-mega', 'gems', 'Mega Pack', 6500, 1500, '$49.99', 'mega'),
  pkg('gems-ultimate', 'gems', 'Ultimate Pack', 15000, 5000, '$99.99', 'elite'),

  /* --------------------------------------------------------------- cash */
  pkg('cash-starter', 'cash', 'Starter Cash', 2_500, 0, '$0.99', 'starter', 'area1'),
  pkg('cash-small', 'cash', 'Small Cash', 12_500, 1_250, '$4.99', 'popular', 'area1'),
  pkg('cash-medium', 'cash', 'Medium Cash', 50_000, 7_500, '$9.99', 'value', 'area1', true),
  pkg('cash-large', 'cash', 'Large Cash', 250_000, 50_000, '$19.99', 'premium', 'area1'),
  pkg('cash-mega', 'cash', 'Mega Cash', 1_000_000, 250_000, '$49.99', 'elite', 'area1'),

  /* --------------------------------------------------------------- gold */
  pkg('gold-starter', 'gold', 'Starter Gold', 25_000, 0, '$0.99', 'starter', 'area2'),
  pkg('gold-small', 'gold', 'Small Gold', 100_000, 10_000, '$4.99', 'popular', 'area2'),
  pkg('gold-medium', 'gold', 'Medium Gold', 400_000, 60_000, '$9.99', 'value', 'area2', true),
  pkg('gold-large', 'gold', 'Large Gold', 1_500_000, 300_000, '$19.99', 'premium', 'area2'),
  pkg('gold-mega', 'gold', 'Mega Gold', 6_000_000, 1_500_000, '$49.99', 'elite', 'area2'),

  /* ------------------------------------------------------------- rubies */
  pkg('rubies-starter', 'rubies', 'Starter Rubies', 150, 0, '$0.99', 'starter', 'area3'),
  pkg('rubies-small', 'rubies', 'Small Rubies', 600, 60, '$4.99', 'popular', 'area3'),
  pkg('rubies-medium', 'rubies', 'Medium Rubies', 2_400, 360, '$9.99', 'value', 'area3', true),
  pkg('rubies-large', 'rubies', 'Large Rubies', 9_000, 1_800, '$19.99', 'premium', 'area3'),
  pkg('rubies-mega', 'rubies', 'Mega Rubies', 30_000, 7_500, '$49.99', 'elite', 'area3'),

  /* ------------------------------------------------------------- tokens */
  pkg('tokens-starter', 'tokens', 'Starter Tokens', 50_000, 0, '$0.99', 'starter', 'area4'),
  pkg('tokens-small', 'tokens', 'Small Tokens', 250_000, 25_000, '$4.99', 'popular', 'area4'),
  pkg('tokens-medium', 'tokens', 'Medium Tokens', 1_000_000, 150_000, '$9.99', 'value', 'area4', true),
  pkg('tokens-large', 'tokens', 'Large Tokens', 5_000_000, 1_000_000, '$19.99', 'premium', 'area4'),
  pkg('tokens-mega', 'tokens', 'Mega Tokens', 25_000_000, 6_250_000, '$49.99', 'elite', 'area4'),

  /* ----------------------------------------------------------- platinum */
  pkg('platinum-starter', 'platinum', 'Starter Platinum', 500_000, 0, '$0.99', 'starter', 'area5'),
  pkg('platinum-small', 'platinum', 'Small Platinum', 2_500_000, 250_000, '$4.99', 'popular', 'area5'),
  pkg('platinum-medium', 'platinum', 'Medium Platinum', 10_000_000, 1_500_000, '$9.99', 'value', 'area5', true),
  pkg('platinum-large', 'platinum', 'Large Platinum', 50_000_000, 10_000_000, '$19.99', 'premium', 'area5'),
  pkg('platinum-mega', 'platinum', 'Mega Platinum', 250_000_000, 62_500_000, '$49.99', 'elite', 'area5'),

  /* ----------------------------------------------------------- diamonds */
  pkg('diamonds-starter', 'diamonds', 'Starter Diamonds', 5_000_000, 0, '$0.99', 'starter', 'area6'),
  pkg('diamonds-small', 'diamonds', 'Small Diamonds', 25_000_000, 2_500_000, '$4.99', 'popular', 'area6'),
  pkg('diamonds-medium', 'diamonds', 'Medium Diamonds', 100_000_000, 15_000_000, '$9.99', 'value', 'area6', true),
  pkg('diamonds-large', 'diamonds', 'Large Diamonds', 500_000_000, 100_000_000, '$19.99', 'premium', 'area6'),
  pkg('diamonds-mega', 'diamonds', 'Mega Diamonds', 2_000_000_000, 500_000_000, '$49.99', 'elite', 'area6'),

  /* ------------------------------------------------------------ credits */
  pkg('credits-starter', 'credits', 'Starter Credits', 50_000_000, 0, '$0.99', 'starter', 'area7'),
  pkg('credits-small', 'credits', 'Small Credits', 250_000_000, 25_000_000, '$4.99', 'popular', 'area7'),
  pkg('credits-medium', 'credits', 'Medium Credits', 1_000_000_000, 150_000_000, '$9.99', 'value', 'area7', true),
  pkg('credits-large', 'credits', 'Large Credits', 5_000_000_000, 1_000_000_000, '$19.99', 'premium', 'area7'),
  pkg('credits-mega', 'credits', 'Mega Credits', 20_000_000_000, 5_000_000_000, '$49.99', 'elite', 'area7'),
]);
