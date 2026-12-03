/**
 * Assemble the static web bundle that Capacitor ships inside the APK.
 *
 * Copies ONLY the runtime game files into mobile-wrapper/www so the app bundle
 * stays tiny: server code, tests, tooling and the wrapper itself are never
 * packaged. Run with `npm run prepare-web` inside mobile-wrapper.
 */

import { cp, mkdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const wrapperDir = path.resolve(here, '..');
const repoRoot = path.resolve(wrapperDir, '..');
const target = path.join(wrapperDir, 'www');

const ENTRIES = ['index.html', 'css', 'js', 'icons', 'manifest.webmanifest', 'game-dev'];
const EXCLUDED = new Set(['server', 'tests', 'freebuff-sites-build', 'mobile-wrapper', '.git', '.github']);

// Native-only modules: never part of the web package, always part of the APK.
// The offline beta codes live here so the browser keeps the server-only table.
const NATIVE_MODULES = [{ from: 'native/nativeCodes.js', to: 'js/net/nativeCodes.js' }];

await rm(target, { recursive: true, force: true });
await mkdir(target, { recursive: true });

for (const entry of ENTRIES) {
  if (EXCLUDED.has(entry)) continue;
  const from = path.join(repoRoot, entry);
  const to = path.join(target, entry);
  try {
    await cp(from, to, {
      recursive: true,
      filter: (source) => !EXCLUDED.has(path.basename(source)),
    });
  } catch (error) {
    if (error.code === 'ENOENT') {
      console.warn(`prepare-web: no ${entry} at the repo root, skipped`);
      continue;
    }
    throw error;
  }
  console.log(`prepare-web: copied ${entry}`);
}

for (const module of NATIVE_MODULES) {
  const from = path.join(wrapperDir, module.from);
  const to = path.join(target, module.to);
  try {
    await mkdir(path.dirname(to), { recursive: true });
    await cp(from, to);
  } catch (error) {
    throw new Error(
      `prepare-web: cannot package ${module.from} (${error.code ?? error.message}); the APK would ship without its offline codes`,
    );
  }
  console.log(`prepare-web: copied ${module.from} -> ${module.to}`);
}

// Fail loudly rather than silently shipping server or test code in the APK.
for (const entry of EXCLUDED) {
  if (entry === 'mobile-wrapper' || entry === '.github') continue;
  try {
    await stat(path.join(target, entry));
  } catch {
    continue;
  }
  throw new Error(`prepare-web: ${entry}/ must never be packaged into www/`);
}

console.log(`prepare-web: www ready at ${path.relative(repoRoot, target)}`);
