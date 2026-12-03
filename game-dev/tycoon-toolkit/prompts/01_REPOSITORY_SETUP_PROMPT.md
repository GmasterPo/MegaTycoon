# 01 — Repository Setup Prompt

Paste this prompt into Freebuff when you want the Tycoon Toolkit established,
audited, extended or referenced inside the **Catch-All** GitHub repository.

---

## Prompt

You are establishing or maintaining a reusable game-development reference
library called the **Tycoon Toolkit**. It is a reference library, **not a game**.

### Repository

- GitHub: `GmasterPo/Catch-all` (public, default branch `main`)
- Toolkit folder: `game-dev/tycoon-toolkit/`
- Everything outside that folder belongs to other projects and must not be
  modified, moved or deleted.

### First: inspect before writing

1. List the repository root and confirm the existing folders
   (`freebuff-assets/`, `ogre-and-orc-siege/`, `css/`, `js/`, `icons/`, the
   Arcane Ascension game files).
2. Confirm `game-dev/tycoon-toolkit/` either does not exist (create it) or
   already exists (read it and extend it — never overwrite it wholesale).
3. Check every path you intend to write. If a file already exists with content
   you did not author in this session, stop and report it instead of replacing it.
4. Never edit the repository root `README.md`, `index.html`, `manifest.json`,
   `sw.js`, `.gitignore` or any file outside `game-dev/tycoon-toolkit/` unless the
   user explicitly asks for it.

### Required structure

```
game-dev/tycoon-toolkit/
  README.md
  package.json
  docs/
    ARCHITECTURE.md
    ECONOMY_RULES.md
  examples/
    district-business-counts.json
  prompts/
    01_REPOSITORY_SETUP_PROMPT.md
    02_MASTER_GAME_PROMPT.md
    03_QA_AND_POLISH_PROMPT.md
  src/
    config.js
    index.js
    support/random.js
    economy/currency.js
    economy/scaling.js
    business/stations.js
    business/leases.js
    business/ownership.js
    workers/worker-progression.js
    workers/pity.js
    workers/draws.js
    progression/districts.js
    idle/income.js
    idle/offline-income.js
    save/save.js
  tests/selftest.js
```

### Quality rules for every module

- ES modules, named exports, JSDoc comments, no dependencies, no DOM access.
- Every gameplay number is a parameter with a default in `src/config.js`.
- Functions are pure and return a new state plus `{ok, reason}` on failure.
- Guards are mandatory: negative balances, duplicate rent billing, duplicate
  offline claims, repeated pity handling, corrupt saves.
- No empty placeholder files. Every module must contain working code.
- No game-specific content (no "Mega City Tycoon" businesses, art or copy) in
  the modules; content belongs in `examples/` or in the game repository.

### Validate before reporting

Run, from the toolkit folder:

```bash
node tests/selftest.js        # must print "Toolkit validated." with exit 0
```

Fix failures by correcting the code, never by weakening assertions. If a check
cannot run, say so explicitly.

### Commit rules

- If GitHub write access is available, commit only files under
  `game-dev/tycoon-toolkit/`.
- Verify the commit: read the branch tip and confirm every intended path exists
  with the expected size/content. Do not claim success from an unverified tool
  response.
- If write access is unavailable, produce the complete files as text with their
  exact paths so they can be added manually, and say clearly that nothing was
  uploaded.

### Report

State: exact folder path, every file created or changed, a one-line summary per
system, the validation result, whether the commit was verified, and any
remaining limitations.

---

## Maintenance mode

Use the same prompt with this addition when the toolkit already exists:

> Audit `game-dev/tycoon-toolkit/` against the required structure. Report missing
> files, modules without guards, numbers hardcoded outside `src/config.js`, and
> documentation that no longer matches code. Fix only what is broken; do not
> refactor working modules or rename exports without being asked. Re-run
> `node tests/selftest.js` and report the result before and after your changes.

## Extension mode

When adding a system (prestige, research, marketing, inventory):

1. Place it in the matching `src/<domain>/` folder.
2. Read `docs/ARCHITECTURE.md` and respect the layering rule — import only from
   `config`, `support`, `economy` and modules below yours.
3. Add config defaults, exports in `src/index.js`, and tests in
   `tests/selftest.js`.
4. Document it in `README.md` (module table) and `docs/ARCHITECTURE.md`
   (dependency graph + extension points).
5. If the change alters a formula, update `docs/ECONOMY_RULES.md` too.

## How games should reference the toolkit

- Name exact paths in prompts: *"use
  `game-dev/tycoon-toolkit/src/business/leases.js` for rent"*.
- For a separate repository, copy the folder in unchanged (e.g.
  `vendor/tycoon-toolkit/`) and keep its internal relative imports.
- Override numbers with `createConfig({...})`; never fork module internals.
- Re-read `docs/ECONOMY_RULES.md` before changing balance values.
