// Garde-fou : la clé privée de signature des mises à jour ne doit jamais pouvoir être commitée par mégarde.
// Seule la clé publique (keys/update-signing-public.pem) est versionnée (docs/SIGNATURE-MISES-A-JOUR.md).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const ROOT = fileURLToPath(new URL('../../', import.meta.url));
const ignored = (p) => spawnSync('git', ['check-ignore', '-q', '--no-index', p], { cwd: ROOT }).status === 0;
const hasGit = spawnSync('git', ['rev-parse', '--git-dir'], { cwd: ROOT }).status === 0;

test('clés privées ignorées par git, clé publique versionnée', { skip: !hasGit && 'dépôt git absent' }, () => {
  for (const p of ['update-signing-private.pem', 'keys/update-signing-private.pem', 'src-tauri/cle.key', 'secrets/signing.pem']) {
    assert.ok(ignored(p), `${p} doit être ignoré`);
  }
  assert.ok(!ignored('keys/update-signing-public.pem'), 'la clé publique reste versionnée');
});
