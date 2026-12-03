# 03 — QA and Polish Prompt

Use this prompt after a game is built on the Tycoon Toolkit. It tests the
economy, draws, saves, progression, billing, offline income, UI and general
functionality — and fixes what it finds rather than only listing problems.

---

## Prompt

QA and polish **{{GAME_NAME}}**, built on the Tycoon Toolkit
(`game-dev/tycoon-toolkit/`). Test the real game, find real defects, fix them,
and re-run the affected check. Do not weaken assertions or skip a failing case to
make a report green.

### Ground rules

- Read `docs/ECONOMY_RULES.md` first; expected behaviour is documented there.
- Test through the game's public surface (UI and exported state), not by calling
  internals out of order.
- Record exact reproductions: action, expected, actual.
- Fix causes, not symptoms. If a toolkit module is wrong, fix it **and** add a
  regression check in `tests/selftest.js`.
- Report what you could not test and why. Never claim a check you did not run.

### 1. Economy

- [ ] Starting balance matches config; no negative balance is reachable by any
      purchase sequence, including rapid double-clicks.
- [ ] `credit`/`debit` reject NaN, Infinity, negative and sub-minimum amounts.
- [ ] Costs match `exponentialCost(base, growth, owned)`; bulk buy price equals
      the sum of single buys (`totalCost`).
- [ ] "Buy max" buys exactly what the balance allows and never overdraws.
- [ ] Large numbers format compactly (`$1.2M`) and parsing them round-trips.
- [ ] Balance cap and overflow behave as documented.

### 2. Business progression

- [ ] Station 1 is buildable at start; later stations stay locked until the
      previous station's unit requirement is met.
- [ ] Locked stations show why (`requires-previous-station`) and cannot be bought.
- [ ] Upgrades multiply productivity as documented; productivity figures update
      immediately after a purchase.
- [ ] `maxUnits` is respected; the buy button disables at the cap.
- [ ] Worker bonuses apply to the correct building/station only.

### 3. Worker draws

- [ ] Displayed odds sum to 100% and match `probabilityTable` after pity changes.
- [ ] Single (1), 10x (10) and premium (5) draw counts and prices match config.
- [ ] 10x always yields at least one rare+; premium always yields epic+.
- [ ] Duplicates convert to the configured reward and never duplicate a roster
      entry or consume a slot.
- [ ] Pity increments per draw, resets on the target rarity, forces the target at
      hard pity, and is **not** exploitable by reloading (persisted in the save).
- [ ] Draws are blocked without enough currency, with a clear message.
- [ ] Assignment respects slot capacity and occupancy; unassigning frees the slot.

### 4. Lease billing

- [ ] Rent is charged once per period; paying the same period twice is impossible
      (including via double-click and reload).
- [ ] Status transitions `current → grace → delinquent` at the correct times.
- [ ] Late fees match `penalty` and stop at `maxPenaltyRate`.
- [ ] `settleLease` pays oldest-first and stops when funds run out.
- [ ] Buying a building terminates the lease and stops all future billing.
- [ ] Offline time does not skip billing silently: overdue periods are payable.

### 5. Offline income

- [ ] Returning after a short absence (< minimum) pays nothing and says so.
- [ ] A long absence is capped at the configured hours and reduced by efficiency.
- [ ] The welcome-back amount equals the documented formula.
- [ ] Claiming twice (reload + reopen) pays once; the second attempt reports zero.
- [ ] Time already accrued online is not paid again offline.
- [ ] Clock changes backwards do not mint money (`no-elapsed-time`).

### 6. Save/load

- [ ] Save → reload restores wallet, buildings, stations, roster, pity, districts
      and lease payment history exactly.
- [ ] Corrupt JSON is rejected without crashing; bad balances normalise to 0.
- [ ] A tampered checksum is reported and handled (load continues or is blocked,
      consistently with the game's policy).
- [ ] Old-version saves migrate and stay playable.
- [ ] Autosave does not write when nothing changed (`saveIfChanged`).
- [ ] Export/import produces an identical state.

### 7. Districts

- [ ] Requirements are evaluated with `>=` and every unmet requirement is listed.
- [ ] Unlock debits exactly the unlock cost once; a second unlock is refused.
- [ ] Later districts require more businesses, income, stations and owned
      buildings than earlier ones.
- [ ] Income multipliers from the current district are actually applied.

### 8. User interface

- [ ] Every button has an action; no dead controls, no placeholder panels.
- [ ] Refusals are readable (insufficient funds, locked, already paid).
- [ ] Numbers do not overflow, wrap or jitter at large values.
- [ ] Disabled states are visually obvious; focus states visible.
- [ ] Layout holds at the target viewport sizes ({{VIEWPORTS}}).
- [ ] No console errors or failed network requests on load or during a loop.
- [ ] Reload during an action never duplicates a purchase or a claim.

### 9. Game functionality

- [ ] Complete the intended loop end to end: earn → buy → rent → draw → buyout →
      district unlock → save → reload.
- [ ] Progress is achievable without waiting in real time (use offline income or
      a documented debug tool; do not add cheats to production code).
- [ ] The end state / prestige behaviour matches the design.

### 10. Polish

- [ ] Copy is consistent and free of placeholder text.
- [ ] Transient feedback exists for every purchase, refusal and reward.
- [ ] First-run experience explains the loop in one short pass.
- [ ] Sound/animation can be muted or disabled.
- [ ] Toolkit self-test still passes: `node game-dev/tycoon-toolkit/tests/selftest.js`.

### Report format

For every defect: **where**, **steps**, **expected**, **actual**, **fix**,
**re-check result**. Then a summary table:

| Area | Checks run | Passed | Failed | Fixed | Not tested |
| --- | --- | --- | --- | --- | --- |

End with: what remains broken, what was not verified (for example visual
inspection on a device you do not have), and the exact commands run.
