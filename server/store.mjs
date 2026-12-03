/**
 * Per-player authoritative save files.
 *
 * A player is identified by an HttpOnly random token; only its SHA-256 digest is
 * used as the file name. Writes are atomic (temporary file + rename) so a crash
 * cannot leave a half-written save.
 */

import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

export function newToken() {
  return randomBytes(32).toString('base64url');
}

function playerFile(root, token) {
  const digest = createHash('sha256').update(String(token)).digest('hex');
  return path.join(root, 'players', `${digest}.json`);
}

export async function openStore(root) {
  await mkdir(path.join(root, 'players'), { recursive: true });
  return {
    root,
    async read(token) {
      try {
        return JSON.parse(await readFile(playerFile(root, token), 'utf8'));
      } catch {
        return null;
      }
    },
    async write(token, player) {
      const file = playerFile(root, token);
      const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
      await writeFile(temporary, JSON.stringify(player), { mode: 0o600 });
      await rename(temporary, file);
      return player;
    },
  };
}
