# Economy Rules

Every formula the toolkit uses, the default values, and the balancing reasoning
behind them. Change numbers through `src/config.js` or per-call options — never
by editing module logic.

## 1. Currency

| Rule | Default | Code |
| --- | --- | --- |
| Starting balance | `0` | `config.economy.startingBalance` |
| Minimum transaction | `1` | `config.economy.minTransaction` |
| Maximum balance | `Number.MAX_SAFE_INTEGER` | `config.economy.maxBalance` |
| Decimals | `0` | `config.economy.currency.decimals` |
| Compact display | K, M, B, T, Qa, Qi | `config.economy.currency.units` |

Hard rules:

- A debit larger than the balance **fails** (`insufficient-funds`); balances never go negative.
- NaN, Infinity, zero and negative amounts are rejected with a reason.
- Credits clamp at `maxBalance` and report `overflow: true` when clamped.
- Loaded saves are normalised: anything non-finite or negative becomes `0`.
- Formatting is display-only; comparisons always use raw numbers.

Display rule: show compact values in HUDs ("$1.2M") and exact values with
separators in confirmation dialogs ("$1,234,567").

## 2. Cost curves

### Exponential (default for everything purchasable)

```
cost(n) = ceil(base * growth^n)        n = units already owned
total(from, count) = Σ cost(from + i)  i = 0..count-1
maxAffordable(budget) = largest count with total ≤ budget
```

| Growth | Doubling every | Feel |
| --- | --- | --- |
| `1.05` | ~14 purchases | very flat, long games |
| `1.07` | ~10 purchases | classic idle pacing |
| `1.12` | ~6 purchases | default: brisk, readable |
| `1.20` | ~4 purchases | aggressive, frequent milestones |
| `1.35`+ | ~2.3 purchases | hard wall, needs income multipliers |

Rules of thumb:

- Keep business growth in `1.07–1.15`; station growth `1.15–1.35`.
- A new purchase should cost roughly **10–60 seconds** of current income.
- If the next purchase costs more than ~5 minutes of income, add a multiplier
  source (worker, upgrade, district bonus) before raising income.
- `maxAffordable` is closed-form; bulk-buy buttons cannot drift from single-buy
  prices because both use the same rounded total.

### Linear and polynomial

Use linear (`base + step·n`) for flat costs such as additional worker slots, and
polynomial (`base·(1+n)^k`) when early upgrades should matter more than late ones.

### Diminishing returns

`softCap(value, cap, steepness)` approaches `cap` asymptotically; `steepness`
moves the half-cap point to `cap / steepness`. Use it on bonuses that would
otherwise run away (event multipliers, global prestige buffs).

## 3. Stations and productivity

```
productivity(station) = baseProductivity
                      × units
                      × (1 + upgrades × upgradeBonusPerLevel)
                      × (1 + workerBonus)
                      × Π(multipliers)
```

Defaults: `upgradeBonusPerLevel = 0.15`, upgrade cost `2 × baseCost` growing
`1.6×` per level.

Unlock rule: the first station type is free to build; each later type requires
`requiresPreviousUnits` (default `1`) units of the one before it. Optional
one-off `unlockCost` lets a game charge for the slot as well.

Balance targets:

- Fully upgraded station output ≈ **3–5×** the base station at max level.
- Never let one station type dominate: raise `baseProductivity` per tier
  (`1, 5, 20, 80…`) roughly in line with its `baseCost`.
- Cap `maxUnits` per station (default 1000) so bulk buys stay meaningful.

## 4. Leases

```
dueAt(period)      = startAt + period × periodMs
periodsDue(now)    = floor((now - startAt) / periodMs)
status             = current | grace | delinquent | inactive
lateFee(period)    = round(amount × penaltyRate)  after grace
penalty(now)       = min(maxPenaltyRate, penaltyRate × periodsPastGrace) × amount
```

Defaults: weekly period, 3-day grace, 5% late fee per period, capped at 50%.

Rules:

- Rent should be **10–25%** of the building's income at full staffing. Higher and
  the player cannot grow; lower and buying out feels pointless.
- Grace periods exist so a player returning from offline income is not instantly
  delinquent; 2–3 days matches an 8-hour offline cap comfortably.
- Never bill twice: periods are indexed and `paidPeriods` is the ledger.
  `payLease` returns `already-paid` on a repeat, `not-due` before the due date.
- `settleLease` stops at the first unaffordable period rather than draining the
  wallet unevenly.
- Delinquency should gate upgrades or reputation, not delete progress — this
  toolkit reports status and leaves the consequence to the game.

## 5. Building ownership

```
stationRatio  = stationTypesWithAtLeastOneUnit / totalStationTypes
eligible      = stationRatio ≥ config.ownership.stationRatio      (default 0.75)
price         = round(rentPerPeriod × priceMultiplier × (1 + stationRatio)
                      × (1 + districtTier^priceExponent / 10))
```

Defaults: `priceMultiplier = 12` weeks of rent, `priceExponent = 1.35`,
`useDistrictTier = true`.

Economics:

- Payback period = `price / rentPerPeriod` ≈ **21 weeks** at full coverage on
  tier 1, which is late enough to feel earned but well inside a long game.
- The 75% rule means a player must invest in the building before they can stop
  renting it; a 2-station building needs both, a 4-station building needs 3.
- Buying out **terminates the lease permanently** (`active: false`), which is the
  only correct way to stop billing. Never just set `owned` and leave rent ticking.
- Show `projectedLeaseSavings` and `paybackPeriods` in the buyout dialog: the
  decision should be legible, not a guess.

## 6. Workers

```
bonus(worker) = rarity.bonus × (1 + levelBonusStep × (level - 1))
upgradeCost   = ceil(rarity.upgradeCostBase × rarity.upgradeCostGrowth^(level-1))
duplicate     = round(rarity.upgradeCostBase × duplicateRefundRatio)   (default 0.25)
```

| Rarity | Weight | Bonus | Max level | First upgrade |
| --- | --- | --- | --- | --- |
| Common | 55 | 5% | 10 | 200 |
| Uncommon | 25 | 10% | 12 | 350 |
| Rare | 12 | 20% | 15 | 700 |
| Epic | 6 | 35% | 18 | 1,500 |
| Legendary | 2 | 60% | 20 | 4,000 |

Rules:

- A full roster of five legendaries at max level is roughly **+6.6×** global
  output — strong, but it costs far more than it returns in cash, which is the
  intended trade.
- Assigned bonuses are **additive across workers** and applied multiplicatively
  to station output (see the productivity formula). Do not multiply worker
  bonuses together or a lucky roster trivialises the economy.
- Duplicate rewards should fund upgrades rather than rival income: keep the
  refund at 20–30% of the rarity's first upgrade cost.
- Max levels exist so a single worker cannot scale forever; raise the cap with
  prestige systems instead.

## 7. Draws and pity

```
P(rarity) = weight / Σweights
soft pity:  weight(target) × (1 + increment × drawsPastSoftStart)
hard pity:  P(target) = 1 at draw number hardPity
```

Defaults: soft pity at 40, hard pity at 80, `increment = 0.05`, target
`legendary`. Expected legendary rate with 2% base weight is **1 in 50**; pity
lifts the unlucky tail so a player is guaranteed one within 80 draws.

Mode pricing:

| Mode | Draws | Cost multiplier | Guarantee | Pity weight |
| --- | --- | --- | --- | --- |
| Single | 1 | 1.0× | — | 1 |
| 10x | 10 | 0.9× | 1× rare+ | 1 |
| Premium 5x | 5 | 1.6× | 1× epic+ | 2 |

Design notes:

- Premium costs **more per draw** but guarantees a rarer floor and advances pity
  twice as fast; it must never be strictly better value or the single draw
  becomes pointless.
- The 10x discount (10% off) is the standard bulk incentive.
- Odds must be visible: call `probabilityTable(pool.odds, pity)` for the rates
  panel so the displayed numbers match the roll.
- Never hardcode odds in the roll path; pools carry the data.

## 8. Districts

```
businesses(i)      = ceil(baseBusinesses × businessGrowth^i)
unlockCost(i)      = ceil(unlockCostBase × unlockCostGrowth^i)
incomeRequired(i)  = round(unlockCost(i) / incomeMultiplier)
stationsRequired(i)= businesses(i) + i × businessStep
```

Defaults: base 2 businesses, growth 1.35, 7 districts, 50,000 base unlock cost,
5.5× growth, 25× income divisor. See
[`examples/district-business-counts.json`](../examples/district-business-counts.json)
for the full ladder.

Pacing expectations with defaults:

| District | Businesses | Unlock cost | Income/sec | Stations |
| --- | --- | --- | --- | --- |
| 1 | 2 | 50,000 | 2,000 | 2 |
| 2 | 3 | 275,000 | 11,000 | 5 |
| 3 | 4 | 1,512,500 | 60,500 | 8 |
| 4 | 5 | 8,318,750 | 332,750 | 11 |
| 5 | 7 | 45,753,125 | 1,830,125 | 15 |
| 6 | 9 | 251,642,188 | 10,065,688 | 19 |
| 7 | 13 | 1,384,032,032 | 55,361,281 | 25 |

Rules:

- Unlock cost should be **2–4 minutes** of income at the requirement threshold;
  the income gate is the real pacing lever.
- Each district should add one new mechanic or multiplier, or it is just a
  number bump.
- Requirements are evaluated with `>=`; the UI should show every check, not only
  the first failure.

## 9. Idle and offline income

```
income/sec      = Σ (building productivity × ratePerProductivity)
earned          = income/sec × elapsedMs / 1000
offlineCredit   = min(elapsed, cap) × income/sec × efficiency
```

Defaults: 8-hour cap, 50% efficiency, 1-minute minimum window.

Rules:

- Online accrual has no cap by default; the offline module is where caps belong.
- `lastAccruedAt` is the single source of truth for time. Setting it backwards
  mints money; never do it outside a migration.
- Offline starts at `max(lastAccruedAt, lastSeenAt)` so time already earned
  online is not paid twice.
- A claim advances both cursors; a second claim at the same instant returns
  `no-elapsed-time` and zero.
- 50% efficiency keeps offline progress valuable without making active play
  pointless; 8 hours matches a sleep cycle.
- Show the breakdown (duration, cap hit, efficiency, amount) — players accept
  offline caps they can see.

## 10. Save economy safety

- Saves are checksummed; a mismatch is reported and the load continues so the
  player can recover, but the game should log it.
- Migrations run in order and are idempotent; add a new migration rather than
  editing an existing one.
- Never persist derived values as authoritative (income per second, prestige
  multipliers) — recompute from owned state on load.
- Persist wallet balances, purchases, paid lease periods, pity counters and
  timestamps. Those are the facts that prevent duplicated transactions.

## 11. Balancing checklist

Before shipping a game built on this toolkit:

1. First purchase affordable in under 30 seconds of starting income.
2. Every cost curve has a growth rate between 1.05 and 1.4.
3. Rent is 10–25% of a building's income at its intended staffing.
4. Buyout payback is between 15 and 30 weeks of rent.
5. A worker roster at expected rarity is worth 2–4× output, not 10×.
6. Pity guarantees the target rarity before the economy stalls.
7. District unlock costs are 2–4 minutes of income at threshold.
8. Offline income for 8 hours is worth less than 1 hour of active play.
9. All currency displays use `formatCurrency`; all comparisons use raw numbers.
10. `npm test` in the toolkit still passes after any balance change.
