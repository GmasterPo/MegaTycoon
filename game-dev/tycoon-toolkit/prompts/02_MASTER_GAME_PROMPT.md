# 02 — Master Game Prompt

A reusable template for building a **working** idle tycoon game on top of the
Tycoon Toolkit. Replace every `{{PLACEHOLDER}}`, keep the structure.

> This prompt builds a game. The toolkit itself stays untouched; games override
> numbers through config and import modules read-only.

---

## Prompt

Build **{{GAME_NAME}}**, a playable {{GENRE}} game set in {{SETTING}}.

### Non-negotiable outcome

A functioning game, not a mockup: persistent progression, real purchases, real
income accrual, real rent, real draws, real save/load. No dead buttons, no
`TODO` logic, no fake numbers rendered in the UI.

### Reference library

Use the Tycoon Toolkit at `game-dev/tycoon-toolkit/` in the Catch-All repository
(`GmasterPo/Catch-all`, branch `main`). Read first:

- `README.md` — module map and reuse/customise table
- `docs/ARCHITECTURE.md` — state shape and update-loop order
- `docs/ECONOMY_RULES.md` — formulas and balancing targets
- `examples/district-business-counts.json` — ladder shape

Do **not** reimplement anything the toolkit already provides. Import the module
and call it. If a module is missing something you need, extend the toolkit with
tests and documentation as part of this task, and say so in the final report.

### Stack

- {{STACK — e.g. vanilla HTML + ES modules, or Vite + TypeScript}}
- No runtime dependencies unless already approved; no build step for plain ES
  modules.
- {{MOBILE_OR_DESKTOP}} layout, works offline after first load, installable if
  the stack supports it.

### Systems to integrate

| System | Toolkit module | Game-specific content |
| --- | --- | --- |
| Currency | `src/economy/currency.js` | {{CURRENCY_NAME}}, starting balance |
| Cost curves | `src/economy/scaling.js` | growth per purchase type |
| Stations | `src/business/stations.js` | {{STATION_TYPES_PER_BUSINESS}} |
| Leases | `src/business/leases.js` | weekly rent amounts, grace |
| Ownership | `src/business/ownership.js` | 75% rule, buyout prices |
| Workers | `src/workers/worker-progression.js` | {{WORKER_POOL}} |
| Draws | `src/workers/draws.js` + `pity.js` | odds, modes, duplicate rewards |
| Districts | `src/progression/districts.js` | {{DISTRICT_COUNT}} districts, requirements |
| Idle income | `src/idle/income.js` | rate per station |
| Offline income | `src/idle/offline-income.js` | cap and efficiency |
| Saves | `src/save/save.js` | state schema, migrations |

### Game design

- **Loop:** buy station → earn income → pay weekly rent → buy out building at 75%
  station coverage → unlock next district → repeat with better workers.
- **Districts:** {{DISTRICT_COUNT}}, each with more businesses, higher unlock
  cost and one new mechanic or multiplier.
- **Workers:** draws cost {{DRAW_CURRENCY}}; {{DRAW_MODES}} modes; duplicates
  convert to {{DUPLICATE_REWARD}}.
- **Prestige:** {{PRESTIGE_RULE_OR_NONE}}.
- **Win/end state:** {{END_STATE}}.

### Configuration

Create `src/game/config.js`:

```js
import { createConfig } from '../../game-dev/tycoon-toolkit/src/config.js';

export const config = createConfig({
  economy: { startingBalance: {{STARTING_BALANCE}}, currency: { symbol: '{{SYMBOL}}', code: '{{CODE}}' } },
  business: { costGrowth: {{BUSINESS_GROWTH}} },
  lease: { amount: undefined }, // set per building
  ownership: { stationRatio: 0.75 },
  draws: { /* mode pricing */ },
  districts: { /* ladder size and growth */ },
});
```

`undefined` placeholders must be replaced with real values, not left in.

### State and loop

Keep one plain state object as described in `docs/ARCHITECTURE.md`. Update loop
(one interval, {{TICK_MS}} ms) in this exact order:

1. `computeIncomePerSecond(buildings, {workerBonus})`
2. `accrueIncome({state: state.idle, wallet, perSecond, now})`
3. `settleLease` for every building with an active lease
4. recompute derived counters and `evaluateRequirements` for the next district
5. `saveIfChanged` every {{AUTOSAVE_MS}} ms and on `visibilitychange`

On boot: `loadGame` → migrate → `applyOfflineIncome` **once** → render.

### UI requirements

- HUD: balance, income/sec, current district, next district progress.
- Business panel: stations with next cost, buy 1 / buy max, upgrade, lease status
  (`current`/`grace`/`delinquent`), buyout eligibility and price.
- Worker panel: roster, assignment slots, level-up costs, draw buttons with the
  exact odds from `probabilityTable`.
- District map: unlocked vs locked, requirement checklist, unlock button.
- Save controls: save, load, export/import JSON, reset with confirmation.
- Every refusal from a module (`insufficient-funds`, `already-paid`,
  `station-threshold-not-met`, …) must surface as readable text, not a silent
  failure.

### Content and polish

- All copy in {{LANGUAGE}}; no lorem ipsum.
- Visual style: {{STYLE}}. Use {{ASSET_SOURCE}} for art; no external requests at
  runtime unless {{ALLOW_NETWORK}}.
- Numbers animate or update smoothly; no layout shift on large values.
- Accessibility: keyboard reachable buttons, visible focus, contrast ≥ 4.5:1.

### Verification before reporting

1. `node game-dev/tycoon-toolkit/tests/selftest.js` passes.
2. The game builds and starts with its documented command.
3. A full loop was exercised: earn, buy, pay rent, draw a worker, buy out a
   building, unlock district 2, reload and confirm state.
4. Offline income applies once and only once on reload.
5. No console errors on load or during the loop.

Report: what was built, which toolkit modules were reused unchanged, which were
extended, the commands run and their results, and anything not verified.

---

## Variant: minimal prototype

For a fast validation build, keep the same structure but limit scope to one
district, two businesses, three station types, one draw mode and a single save
slot. State clearly that it is a prototype and which systems are stubbed.

## Variant: expansion

When adding content to an existing game, do not change toolkit modules. Add
content data, new businesses/workers/districts, and new config sections; keep
existing saves valid through a new migration.
