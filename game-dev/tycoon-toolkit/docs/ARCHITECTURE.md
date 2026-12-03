# Architecture

How the Tycoon Toolkit is put together, how the modules depend on each other,
and the shape of the game state a game built on it should keep.

## Layers

```
┌──────────────────────────────────────────────────────────────────────┐
│  GAME (built later — UI, scenes, art, content, balance overrides)     │
└──────────────────────────────────────────────────────────────────────┘
                     │ reads/writes plain state objects
┌────────────────────┴─────────────────────────────────────────────────┐
│  DOMAIN SYSTEMS                                                      │
│  business/stations.js   business/leases.js   business/ownership.js   │
│  workers/worker-progression.js   workers/draws.js                    │
│  progression/districts.js        idle/income.js   idle/offline.js    │
└────────────────────┬─────────────────────────────────────────────────┘
                     │ uses
┌────────────────────┴─────────────────────────────────────────────────┐
│  FOUNDATION                                                          │
│  economy/currency.js    economy/scaling.js    config.js              │
│  support/random.js      save/save.js          workers/pity.js        │
└──────────────────────────────────────────────────────────────────────┘
```

Bottom layers never import from top layers. `save.js` only touches plain data;
`config.js` has no imports at all. This keeps every module testable in isolation
and safe to reuse in a different game with different content.

## Dependency graph

```
config.js ──────────────┬──────────────┬──────────────┬───────────────┐
support/random.js       │              │              │               │
                        ▼              ▼              ▼               ▼
                economy/currency  economy/scaling  workers/pity  save/save
                        │              │              │               ▲
                        │              ▼              ▼               │
                        │        business/stations  workers/draws ────┘
                        │              │              │   ▲
                        │              ▼              │   │
                        │        business/ownership   │   │
                        │              ▲              │   │
                        │        business/leases      │   │
                        │                             │   │
                        └──────────────► idle/income ─┘   │
                                             ▲           │
                                       idle/offline ─────┘
                                             ▲
                                  progression/districts
```

Notes:

- `ownership.js` calls `stations.purchasedStationCount` (coverage) and
  `leases.terminateLease` (buyout ends rent).
- `draws.js` calls `pity.adjustOdds`, `pity.recordOutcome` and
  `worker-progression.addWorkerToRoster`.
- `income.js` calls `stations.businessProductivity`; `offline-income.js` calls
  `income.incomeForDuration` and `currency.formatCurrency`.
- `save.js` is independent: give it any serialisable object.

## Canonical game state

The toolkit functions accept exactly the slices they need. A game that uses all of
them should keep one plain object like this:

```js
const state = {
  // currency.js
  wallet: { balance: 1250, currency: {...}, limits: {...}, stats: {...} },

  // workers/draws.js + workers/worker-progression.js
  roster: {
    workers: {
      barista: { id: 'barista', rarity: 'common', level: 3, copies: 2, assignedTo: 0, acquiredAt: 0 },
    },
    slots: ['barista', null, null],
  },
  pity: {
    staff: { poolId: 'staff', drawsSinceTarget: 12, totalDraws: 40, lastTargetAt: null, pityConfig: {...} },
  },

  // business/stations.js + business/leases.js + business/ownership.js
  buildings: [
    {
      id: 'burger-bar',
      name: 'Burger Bar',
      owned: false,
      districtTier: 1,
      ratePerProductivity: 1,
      lease: { id: 'burger-bar-lease', amount: 500, periodMs: 604800000, startAt: 0, paidPeriods: [1, 2], ... },
      stations: [{ typeId: 'counter', units: 4, upgrades: 1, totalProduced: 321, unlockedAt: 0 }],
      types: [{ id: 'counter', baseCost: 100, baseProductivity: 1, ... }],
    },
  ],

  // progression/districts.js
  unlockedDistricts: ['district-1'],
  currentDistrictId: 'district-1',
  districtUnlockedAt: { 'district-1': 0 },
  businesses: 3,
  incomePerSecond: 4200,
  stations: 9,
  ownedBuildings: 1,

  // idle/income.js + idle/offline-income.js
  idle: {
    lastAccruedAt: 0,
    lastSeenAt: 0,
    totalEarned: 0,
    totalOfflineEarned: 0,
    lastOfflineClaimAt: null,
  },

  // misc
  createdAt: 0,
};
```

Static content (station types, worker pool, rarity ladder, district ladder,
draw pool) can live in config or a content module and does **not** need to be
saved — only ids and counts do. If you do save types, load them through
`defineStationType`/`defineWorker` so old saves get normalised.

## Update loop

One loop, in this order, with `now = Date.now()`:

```
1. income   = computeIncomePerSecond(buildings, { workerBonus, multipliers })
2. accrue   = accrueIncome({ state: idle, wallet, perSecond: income.total, now })
3. leases   = buildings.map(b => settleLease(b.lease, { now, wallet }))
4. gates    = evaluateRequirements(nextDistrict, derivedCounters)
5. autosave = saveIfChanged({ storage, state, now })
```

Why this order:

- Income is computed from the current state before anything mutates it.
- `accrueIncome` advances `lastAccruedAt`; nothing else may also credit time.
- Rent settles after income so the player can pay from this tick's earnings.
- District gates read derived counters (`businesses`, `incomePerSecond`) which are
  computed from buildings, not stored separately.
- Saving last captures the settled state and the new cursor.

Render after step 5, never inside the domain functions.

## Action flows

### Buy a station

```
nextUnitCost → buyUnitsWithWallet({ stations, types, typeId, wallet })
  → { ok, stations, wallet, count, cost }
  → game replaces buildings[i].stations and state.wallet
```

Failure paths return `{ok: false, reason}`: `unknown-station`, `locked`,
`count-not-positive`, `station-at-max-units`, `insufficient-funds`.

### Draw a worker

```
draw({ pool, mode: 'ten', roster, pity, rng })
  → pity.adjustOdds   (soft/hard pity applied to the table)
  → rollRarity        (weighted pick from the adjusted table)
  → pickEntry         (uniform within the rarity)
  → applyGuarantee    (mode minimum, e.g. rare+ in 10x)
  → addWorkerToRoster (new instance or duplicate + reward)
  → { results, roster, pity, cost, rewards, oddsUsed, probability }
```

The caller checks the wallet against `cost` and stores `roster`/`pity`.

### Pay rent and buy a building

```
settleLease(lease, { now, wallet })      // pays every due unpaid period it can
evaluateBuyout(building, { now })        // eligible? price? savings?
purchaseBuilding(building, { wallet })   // debits, sets owned, terminates lease
```

`purchaseBuilding` refuses below the coverage threshold (`station-threshold-not-met`)
and when the lease is already terminated the building is simply `owned`.

### Boot, offline income, save

```
loadGame({ storage })                    // validates + migrates
  → state = result.state
  → applyOfflineIncome({ state: state.idle, wallet, perSecond, now })
  → saveGame / saveIfChanged
```

Offline income starts from `max(lastAccruedAt, lastSeenAt)`, so time already
credited by the online loop is excluded. Claiming advances both timestamps.

## Invariants

1. **No function mutates its input state.** New objects are returned; the game
   decides when to commit. The only mutable-by-design helpers are storage
   adapters.
2. **Money never goes negative.** `debit` validates before subtracting and
   normalises loaded wallets.
3. **Time is only credited once.** Idle and offline income both move a cursor
   (`lastAccruedAt`) forward; a repeated call for the same instant returns
   `no-elapsed-time`.
4. **Rent is only billed once per period.** Paid period indexes are stored;
   repeats return `already-paid`.
5. **Draws use data-driven odds.** Weights come from the pool; pity returns the
   adjusted table it used.
6. **Config in, numbers out.** No gameplay constant is embedded in logic.
7. **Reasons are strings.** Every failure has one so UI copy can be generated.

## Extension points

| Want to add | Do this |
| --- | --- |
| A new station type | `defineStationType(...)` and push into a building's `types` |
| A different cost curve | Pass `growth`, or use `linearCost`/`polynomialCost` for one system |
| A second draw pool | `defineDrawPool({ id, entries, odds })` and a pity state per pool |
| Prestige | New `src/progression/prestige.js` using `scaling` + `save` patterns |
| Events / seasons | Multipliers passed into `computeIncomePerSecond` and `stationProductivity` |
| Cloud saves | Replace the storage adapter passed to `saveGame`/`loadGame` |
| Multiple save slots | Use different `key` values with the same adapter |
| Deterministic replays | Pass `createRng(seed)` into `draw` |

When adding a module, keep the layering rule: it may only import from the
foundation layer or from modules below it in the graph above.
