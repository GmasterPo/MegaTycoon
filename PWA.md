# Mega City Tycoon — PWA / WebAPK

## Run locally

Chrome only enables service workers and installation on a secure origin. `localhost` counts as secure; opening `index.html` with `file://` does not.

```bash
node server/index.mjs
# open http://127.0.0.1:3000/
```

The server is a plain Node process with no dependencies. It serves the app and
owns the save; `PORT` and `MCT_DATA_DIR` are optional. Do not use a plain static
file server for normal play: the client then cannot reach `/api/*` and keeps only
the offline cache.

## Install with Chrome

1. Open the game over **HTTPS** (or `http://localhost`).
2. On Android Chrome, use **⋮ → Install app** (or **Add to Home screen**). Chrome mints a **WebAPK** with the launcher icon from `manifest.webmanifest`.
3. On desktop Chrome, use the install icon in the address bar or **⋮ → Cast, save, and share → Install page as app**.
4. The in-game **Settings → Install app** button uses Chrome's `beforeinstallprompt` event when available, otherwise it shows the browser path.

The app runs offline after the first load; the service worker precaches the game shell and toolkit, and the last save stays in local storage as an offline copy.

## Authoritative saves and anti-tamper

- **The server owns the save.** `GET /api/save` returns the stored state and revision; `PUT /api/save` stores it. The browser keeps a local copy only for offline play and recovery. On the next online boot the server copy wins.
- **A player is an anonymous account** identified by an HttpOnly random cookie. Only the cookie's hash names the server file; there is no account name, email or password.
- **Every save is validated before it is stored.** Wallet balances must equal that city's earned minus spent, plus the server's recorded code grants and a one-time legacy offset for saves that existed before this update. A balance edited in devtools or in local storage is refused; the browser then restores the last accepted save.
- **Revisions prevent replay.** Each accepted save advances a revision; a stale revision is refused, so an older copy cannot replace newer progress.
- **Prestige runs locally first.** The reset is checked against the real gameplay requirement and applied on the device immediately, then saved to local storage. While a game server is reachable, `POST /api/prestige` still validates the current save, checks the prestige requirement and pins Gems before the server copy is replaced; a missing connection, a signed-out cloud session or a failed request no longer refuses the reset. In that case the local save is marked `pendingCloudSync`, the next successful Supabase push replaces the cloud row instead of adopting older data, and the player sees “Prestiged! Cloud sync queued.” A reset still cannot mint Gems locally.
- **Codes are server-only.** The code table never ships to the browser. `POST /api/codes` hashes the typed code with a local per-installation pepper, sets only the wallets the code names (Admin1: 10 billion cash and 10 billion rubies), stores the result server-side and returns the accepted save. Codes need a connection and are rate-limited (30 per minute per player).
- **Limits.** The game still simulates on the client, so a determined player can invent a whole consistent save. An authorized prestige keeps exactly the Gems that existed when the server authorized it, so a reset cannot mint Gems; closing the rest needs the economy to run on the server too. The server side here catches the common edit (change a balance or a reset, reload, keep playing) and keeps codes out of the shipped files.

## Incident services

- **Sirens** are a recurring Gem subscription: unlock at Prestige 4, then buy or extend it in **Store → Services**. While active, the World Map warns of the next storm or Kaiju and the Incident desk sells district reinforcements (one per district, paid in that district's currency).
- **Incident insurance** is sold per district in a city's **Incident desk**, paid in that district's currency. The premium scales with the district's repair cost scale and with the city's repair growth; it covers part of that district's repair bills until the term ends. One policy per city at a time.
- Repairs for any unlocked city (including one you are not currently in) are available from its Incident desk; an inactive city pays from its own wallet.
- OS notifications are local only: they need the notification toggle on and browser permission (enable it with **Settings → OS alerts**), and can only appear while the app is running in a background tab. There is one alert per incident, so a storm and the director repairs it triggers notify once. The app icon badge counts unrepaired damage plus a pending warning.

## Package

- `index.html`, `manifest.webmanifest`, `sw.js`, `css/`, `icons/`, `js/`, `game-dev/` — shipped to the browser.
- `server/` — runs on the host only (state files live in `server/data/`, which is not shipped). Never copy `server/data/` into a public folder.

Serve the folder at the domain root (or a subpath; the manifest uses relative URLs).

## Updating a deployed install

If the app shell or module graph changes, bump `CACHE_VERSION` in `sw.js`. The new worker precaches the new shell and deletes the old app cache during activation.

## Release notes

Human-written highlights of what shipped, newest first. The git history is the
source of truth: `BUILD` in `index.html` and `CACHE_VERSION` in `sw.js` name the
shell version packaged into each `tycoon-debug-apk` artifact, and `artifacts/` is
git-ignored, so APKs live outside git.

### 2026-12-06 - Builds 65-70

**Build 70 - prestige balance.** District targets now use the same curve as
income, `base x (1 + Prestige x per level)`, so a requirement can never outgrow
the multiplier that pays for it; a test sweeps Prestige 0-25 level by level.
`multiplierPerLevel` (default 0.5) is the single live knob in
`game_config.prestige`; the earlier `districtPrestigeGrowth` (2.2^Prestige) is
gone.

**Build 69 - workers are permanent.** Prestige keeps every drawn Worker with
its level, duplicates, draw order and the fragments used to upgrade them; only
assignments clear, because the stations re-lock.

**Build 68 - prestige modal and immediate sync.** The modal lists all seven
City 1 districts as Current Run Earned / Required with progress bars and
MET / SHORT / LOCKED tags, plus a reset-vs-carry summary. A completed prestige
writes the local save synchronously (level, Gems, reset run state), then queues
the Supabase `player_saves` upsert: offline it flushes at once, and
`pendingCloudSync` retries on the next launch and stops an older cloud row from
replacing the reset.

**Build 67 - New Game+ prestige.** Prestige resets to City 1, District 1:
Districts 2-7 re-lock, every city record is cleared and rebuilt from the City 1
seed, and wallets, businesses, stations and run totals reset. Gems, VIP,
Founder Monolith perks and workers survive; income becomes `1 + Prestige x per
level`. The requirement is always City 1's seven districts, never the
unlocked-district count, and run earnings are keyed per city and district so the
same district id in different cities cannot merge.

**Build 66 - every district counts** (superseded by 67). Prestige briefly
required every district of every unlocked city, keyed per city so district ids
would not collide.

**Build 65 - boot fix, confirmed on device.** The splash froze on Waking the
city because `js/main.js` imported `applyCityGenerationConfig` from
`js/data/config.js`, which only re-exported the defaults and parsers. The
re-export restores the module graph; the fix was later confirmed booting past
the splash on the device build.

**City map.** 25 prestige-seeded maps (Mulberry32) with unique biomes, palettes
and one procedural Canvas landmark each, live `game_config` overrides, City 1
locked to the classic layout at Prestige 0, and collision-safe roads, water and
parks against district rects. City 1 kept its original park lawns and tree dots;
static trees, shrubs and ground patches replaced the old map grid.

### 2026-12-05 - 25-city empire, economy depth, cloud

- World: 25 cities with their own currencies, city switching that snapshots
gameplay, and bounded inactive-city income while you play elsewhere.
- Seven districts (Cash, Gold, Rubies, Tokens, Platinum, Diamonds, Sovereign
Credits), 106 businesses, six stations each, leases with delinquency and
foreclosure, ownership buyouts at 75% stations, district unlock gates.
- Worker draws with six rarities, pity, duplicates into fragments, assignment,
roster filters and auto-assign.
- Managers (tiered idle director), trade routes that grow into tiered supply
chains, and a one-way cross-district currency exchange.
- Crisis and incident layer: weather and Kaiju damage, strikes and rebellion,
rebuild, Sirens (Prestige 4), per-district insurance, and a city incident desk
that also repairs cities you are not in.
- VIP (30-day pass and founder lifetime), VP upgrades, Gem boosts, time skips,
rewarded ads with a daily cap and an honest mock mode, plus a 100-Gem starter.
- Secrets: golden van, forest props, monolith fireworks. Crisis Bunkers at
Prestige 15 and 25 with permanent shop upgrades.
- Supabase: cloud save in `player_saves`, live `game_config` rows (economy,
currency exchange, supply chains, city generation, prestige), purchase audit,
anonymous and Google sign-in, promo codes with server-side hashing and a local
fallback, and prestige authorized server-side before it reaches the cloud.
- Android: Capacitor wrapper, immersive fullscreen with safe-area insets, a
committed debug key, RevenueCat and AdMob plugins behind the billing and ads
seam, and a CI pipeline that builds `tycoon-debug-apk` on every push to `main`.

### 2026-12-03 - foundation

- PWA shell with precache and cache versioning, install flow and manifest.
- Interactive business floorplan, objective card collapse, HUD currencies, city
rendering, and storefront/dialog polish.
- Batched git push policy, Android SDK CI fix.

### Verification

- `node tests/sim.mjs` runs 189 gameplay checks; `node tests/server.mjs` runs 7
save and authorization checks. Run both before cutting a build.
- Each push to `main` builds the APK. Verify a downloaded one with
`unzip -p <apk> assets/public/index.html | grep BUILD` and by checking the
packaged JS you changed.
- Known limit: there is no automated UI or browser-interaction suite and no
device test automation. Device boot was verified by hand on build 70, and the
city maps were checked with headless renders rather than by eye.
