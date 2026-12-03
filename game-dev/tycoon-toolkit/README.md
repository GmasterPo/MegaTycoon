# Tycoon Toolkit

A dependency-free, JavaScript reference library of the systems every idle
tycoon, business simulator and progression game needs: currency and cost
curves, production stations, weekly leases, building buyouts, worker rosters,
rarity draws with pity, district progression, idle/offline income and versioned
saves.

It is deliberately **not a game**. There is no HTML entry point, no canvas, no
UI and no Mega City Tycoon content. It is a toolkit you (or Freebuff) copy from,
import into, and extend when a new game starts.

| | |
| --- | --- |
| Location | `game-dev/tycoon-toolkit/` in the Catch-All repository |
| Language | modern JavaScript, ES modules, JSDoc types, zero dependencies |
| Runtime | browser, Web Worker, Node 18+, Deno/Bun |
| Validation | `npm test` → 25 system checks, all passing |
| Status | reference library, stable API for reuse |

## Read this first

1. [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — how the modules fit together and the canonical game-state shape.
2. [`docs/ECONOMY_RULES.md`](docs/ECONOMY_RULES.md) — every formula, default and balancing rule.
3. [`examples/district-business-counts.json`](examples/district-business-counts.json) — a same-numbers seven-district ladder.
4. [`prompts/`](prompts/) — reusable Freebuff prompts for setup, building a game and QA.

## Quick start

```js
import {
  createWallet, credit, debit, formatCurrency,
  defineStationType, createStations, buyUnitsWithWallet,
  computeIncomePerSecond, accrueIncome, createIdleState,
  createSave, saveGame, loadGame, resolveDefaultStorage,
} from './game-dev/tycoon-toolkit/src/index.js';

// 1. Economy
let wallet = createWallet({ balance: 250 });
wallet = credit(wallet, 1000).wallet;
console.log(formatCurrency(wallet.balance)); // "$1.2K"

// 2. Business
const types = [
  defineStationType({ id: 'counter', baseCost: 100, baseProductivity: 1 }),
  defineStationType({ id: 'grill', baseCost: 500, baseProductivity: 5 }),
];
const stations = createStations(types);

// 3. Idle income
const building = { id: 'b1', stations, types, ratePerProductivity: 1 };
const rate = computeIncomePerSecond([building]).total;
const state = createIdleState({ lastAccruedAt: Date.now() - 60_000 });
const tick = accrueIncome({ state, wallet, perSecond: rate, now: Date.now() });

// 4. Save
const storage = resolveDefaultStorage();
saveGame({ storage, state: tick.state, meta: { game: 'my-tycoon' } });
```

## Modules

Each module is standalone: import one file, or use `src/index.js` for all of them.
Every function is pure unless its name says otherwise (`saveGame`,
`applyOfflineIncome`), and every gameplay number is a parameter with a default
in [`src/config.js`](src/config.js).

### `src/economy/currency.js` — money
Wallets with hard caps, validated credits/debits, atomic transfers, batch
transactions, balance normalisation for corrupt saves, and UI formatting/parsing
(`$1.2M` ⇄ `1200000`). A debit larger than the balance **fails** rather than
going negative; a failed transaction returns the original wallet untouched.

### `src/economy/scaling.js` — curves
Exponential, linear and polynomial cost curves, geometric totals for buying in
bulk, closed-form *"how many can I afford?"*, upgrade costs, multiplier stacking
and a soft cap for diminishing returns.

### `src/business/stations.js` — production units
Station type definitions, per-business station state, unlock gating by previous
station, exact bulk pricing, wallet-backed purchases, productivity upgrades,
productivity maths (units × upgrade × worker bonus × multipliers) and production
tracking.

### `src/business/leases.js` — rent
Weekly (configurable) leases with period-indexed billing, due dates, grace
periods, late penalties, delinquency status, multi-period settlement, a billing
calendar for the UI and `terminateLease`. Paying the same period twice is
impossible: paid period indexes are recorded and replayed calls return
`already-paid`.

### `src/business/ownership.js` — buyouts
Station-coverage progress (default **75%** of station types built), eligibility,
tier-scaled buyout pricing, the purchase transaction (wallet debit + permanent
lease termination), projected rent savings and multi-building buyouts.

### `src/workers/worker-progression.js` — staff
Worker definitions and instances, rarity bonuses, level scaling with a per-rarity
maximum, upgrade costs, duplicate conversion and merging, assignment slots with
occupancy rules, roster bonuses and unassignment.

### `src/workers/pity.js` — pity counters
Soft pity, hard pity, target-rarity resets and the exact adjusted odds that a
draw will use. `probabilityTable` returns percentages that always sum to 100 for
the UI.

### `src/workers/draws.js` — draws
Configurable pools and odds, single / 10x / premium 5x modes, rarity guarantees,
duplicate rewards, roster integration, transparent probability tables and a
`simulateDraws` balancer. Odds live in data, never in the roll function.

### `src/progression/districts.js` — map progression
District definitions with generated or explicit requirements, escalating unlock
costs, requirement evaluation with a per-field checklist, unlock transactions,
current/next district helpers and a HUD progress snapshot.

### `src/idle/income.js` — idle production
Per-second income from buildings, accrual from a timestamp cursor (calling it
twice for the same instant pays nothing), optional catch-up caps and
time-to-afford projections.

### `src/idle/offline-income.js` — away earnings
Offline window computation from the later of `lastAccruedAt`/`lastSeenAt`
(no double counting), 8-hour cap, 50% efficiency, minimum-window guard and a
single-claim guard so reopening the dialog cannot farm money.

### `src/save/save.js` — persistence
Versioned save envelopes with checksums, validation, migrations (v1 → v2
included), stable serialisation, `localStorage`/memory adapters, save-on-change,
session timestamps and offline-window metadata on load.

## Reuse vs customise

| Reuse as-is | Customise per game |
| --- | --- |
| `currency.js` transaction rules and formatting | currency symbol, decimals, starting balance |
| `scaling.js` curve maths | growth rates, rounding mode |
| `leases.js` billing and duplicate protection | period length, grace, penalty rate |
| `ownership.js` eligibility and purchase flow | coverage threshold, price multiplier, tier scaling |
| `pity.js` soft/hard pity mechanics | thresholds, increment, target rarity |
| `draws.js` roll engine and guarantees | pools, entries, weights, mode pricing |
| `save.js` envelope, validation, migrations | state schema and migration functions |
| `income.js` / `offline-income.js` accrual guards | cap, efficiency, tick length |
| `stations.js` / `districts.js` structure | station types, district names, costs, requirements |
| worker assignment and levelling rules | rarity ladder, bonuses, max levels |

Rules of thumb: **structure and guards are reusable; numbers and content are
game-specific.** Never edit a module to change a balance value — change
`src/config.js` or pass a config.

## How Freebuff should reference this toolkit

- Repository: `GmasterPo/Catch-all`, folder `game-dev/tycoon-toolkit/`.
- Raw file: `https://raw.githubusercontent.com/GmasterPo/Catch-all/main/game-dev/tycoon-toolkit/src/economy/currency.js`
- In a prompt, name the exact module paths, e.g. *"use
  `game-dev/tycoon-toolkit/src/business/leases.js` for rent, do not reimplement
  weekly billing."*
- When a game repository is separate, copy this folder in unchanged under
  `vendor/tycoon-toolkit/` (or a git submodule) and import from there; keep the
  folder's internal relative imports intact.
- Before building a game, read this README, `docs/ARCHITECTURE.md` and
  `docs/ECONOMY_RULES.md`, then run `npm test` in the toolkit to confirm the
  baseline still passes.

## Extending the toolkit

1. Add a module under the matching `src/<domain>/` folder.
2. Put every number in `src/config.js` (or accept it as a parameter) — no magic
   values in logic.
3. Export named functions, pure where possible, returning `{ok, reason}` on
   failure so the UI can explain refusals.
4. Re-export from `src/index.js`.
5. Add a `check('domain/module: behaviour', ...)` block to
   `tests/selftest.js` covering the success path and at least one guard.
6. Run `npm test`; all checks must pass before the module is referenced by a
   game.

Ideas that fit the existing design: prestige/prestige currency, research trees,
marketing campaigns, staff training queues, event calendars and stock/inventory.

## Integrating into a new game

1. Copy or reference the toolkit (see above).
2. Create `src/game/config.js` with `createConfig({...})` overrides for your
   numbers; never fork module internals.
3. Define content: station types, business templates, district ladder, worker
   pool, draw pool, rarity ladder.
4. Compose a single `state` object (see ARCHITECTURE.md) holding wallet, roster,
   buildings, districts and idle cursors.
5. Run one update loop: accrue idle income → settle leases → evaluate district
   requirements; persist with `saveGame` on an interval and on visibility change.
6. On boot: `loadGame` → migrate → apply offline income once → render.
7. Keep the UI out of the modules: they return plain data, the view layer renders
   it.

## Design rules the toolkit follows

- **No dependencies, no DOM, no globals.** Everything is an ES module.
- **Pure by default.** State in, new state out; the caller commits.
- **Guards over trust.** Negative money, duplicate rent, double offline claims,
  corrupt saves and repeated draw pity are all handled explicitly.
- **Data over code.** Odds, costs, rarity tables and requirements are values.
- **Explainable failures.** Every refusal has a `reason` string.

## Repository context

This folder lives inside the Catch-All repository alongside unrelated projects
(`freebuff-assets/`, `ogre-and-orc-siege/`, the Arcane Ascension game at the
repository root). It is self-contained: it imports nothing outside
`game-dev/tycoon-toolkit/` and nothing outside imports it.

## Licence

MIT, matching the rest of the Catch-All repository's reusable assets.
