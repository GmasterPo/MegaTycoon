/**
 * Facility floorplan roles.
 *
 * The six station types keep their business names for upgrades, but the interior
 * presents them as a themed production pipeline with clear station numbers.
 */

const ROLE_SETS = Object.freeze({
  cafe: [
    ['Bean Intake', '🌱'],
    ['Roast Deck', '🔥'],
    ['Grind Line', '⚙️'],
    ['Quality Bar', '🔎'],
    ['Service Hub', '☕'],
    ['Dispatch Vault', '🚚'],
  ],
  food: [
    ['Stock Intake', '📦'],
    ['Prep Kitchen', '🔪'],
    ['Cooking Line', '🍳'],
    ['Quality Pass', '🔎'],
    ['Service Hub', '🍽️'],
    ['Dispatch Vault', '🚚'],
  ],
  retail: [
    ['Delivery Dock', '🚛'],
    ['Sorting Bay', '📦'],
    ['Display Hall', '🏬'],
    ['Checkout Grid', '💳'],
    ['Fulfilment Hub', '🧾'],
    ['Dispatch Vault', '🚚'],
  ],
  barber: [
    ['Reception', '🛎️'],
    ['Wash Bay', '💧'],
    ['Cutting Floor', '✂️'],
    ['Styling Suite', '💈'],
    ['Grooming Lab', '🧴'],
    ['Dispatch Vault', '🚚'],
  ],
  entertainment: [
    ['Queue Gate', '🎟️'],
    ['Green Room', '🎭'],
    ['Main Stage', '🎤'],
    ['Effects Rig', '🎛️'],
    ['VIP Mezzanine', '🥂'],
    ['Dispatch Vault', '🚚'],
  ],
  industrial: [
    ['Intake Bay', '📥'],
    ['Refining Core', '🔥'],
    ['Assembly Rig', '🛠️'],
    ['Quality Scanner', '🔎'],
    ['Automation Hub', '🤖'],
    ['Dispatch Vault', '🚚'],
  ],
  finance: [
    ['Records Intake', '📥'],
    ['Ledger Core', '📒'],
    ['Trading Desk', '📈'],
    ['Risk Scanner', '🔎'],
    ['Treasury Hub', '🏦'],
    ['Dispatch Vault', '🚚'],
  ],
  luxury: [
    ['Arrival Lounge', '🛋️'],
    ['Atelier', '🧵'],
    ['Fitting Suite', '👗'],
    ['Concierge Desk', '🛎️'],
    ['Private Salon', '🥂'],
    ['Dispatch Vault', '🚚'],
  ],
});

/** Map a business definition to the floorplan's visual category. */
export function facilityCategory(definition) {
  const name = String(definition?.name ?? '').toLowerCase();
  if (name.includes('cafe') || name.includes('bakery') || name.includes('coffee')) return 'cafe';
  if (name.includes('barber') || name.includes('salon')) return 'barber';
  if (name.includes('store') || name.includes('retail') || name.includes('mall') || name.includes('shop') || name.includes('jewelry')) return 'retail';
  if (name.includes('restaurant') || name.includes('hotel') || name.includes('lounge') || name.includes('club')) return 'food';
  if (name.includes('arcade') || name.includes('cinema') || name.includes('theater') || name.includes('concert') || name.includes('studio')) return 'entertainment';
  if (name.includes('factory') || name.includes('warehouse') || name.includes('plant') || name.includes('mill') || name.includes('logistics') || name.includes('industrial')) return 'industrial';
  if (name.includes('bank') || name.includes('investment') || name.includes('corporate') || name.includes('trading') || name.includes('insurance') || name.includes('finance')) return 'finance';
  if (name.includes('luxury') || name.includes('yacht') || name.includes('resort') || name.includes('penthouse')) return 'luxury';
  return 'retail';
}

/** The six themed roles, always ending in the Dispatch Vault. */
export function facilityRoles(definition) {
  const set = ROLE_SETS[facilityCategory(definition)] ?? ROLE_SETS.retail;
  return set.map(([name, icon], index) => ({
    index,
    name,
    icon,
    code: String(index + 1).padStart(2, '0'),
  }));
}

export function facilityRole(definition, index) {
  return facilityRoles(definition)[index] ?? null;
}
