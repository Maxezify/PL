// Cohérence des numéros de version : un oubli bloque la compilation Windows (`cargo metadata --locked`
// sur src-tauri/Cargo.lock) ou publie une release dont l'application, l'installeur et l'extension
// n'annoncent pas la même version.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

/** Versions des paquets `name` dans un Cargo.lock. */
function lockVersions(lockText, name) {
  const re = new RegExp(`name = "${name.replace(/[-]/g, '\\-')}"\\nversion = "([^"]+)"`, 'g');
  return [...lockText.matchAll(re)].map((m) => m[1]);
}

/** Toutes les entrées `maxence-immo-*` d'un Cargo.lock : [nom, version]. */
function appCrates(lockText) {
  return [...lockText.matchAll(/name = "(maxence-immo-[a-z-]+)"\nversion = "([^"]+)"/g)].map((m) => [m[1], m[2]]);
}

test('la même version partout : workspace, Tauri, extension et les deux Cargo.lock', () => {
  const workspace = read('Cargo.toml').match(/\[workspace\.package\][^[]*?version = "([^"]+)"/)[1];
  const tauriToml = read('src-tauri/Cargo.toml').match(/^version = "([^"]+)"/m)[1];
  const tauriConf = JSON.parse(read('src-tauri/tauri.conf.json')).version;
  const manifest = JSON.parse(read('extension/manifest.json')).version;
  assert.equal(tauriToml, workspace, 'src-tauri/Cargo.toml');
  assert.equal(tauriConf, workspace, 'src-tauri/tauri.conf.json');
  assert.equal(manifest, workspace, 'extension/manifest.json');

  const rootLock = appCrates(read('Cargo.lock'));
  const tauriLock = appCrates(read('src-tauri/Cargo.lock'));
  // 6 crates dans le workspace ; src-tauri ajoute maxence-immo-desktop.
  assert.equal(rootLock.length, 6, 'Cargo.lock : les 6 crates du workspace');
  assert.equal(tauriLock.length, 7, 'src-tauri/Cargo.lock : les 6 crates + maxence-immo-desktop');
  for (const [name, version] of [...rootLock, ...tauriLock]) {
    assert.equal(version, workspace, `${name} dans un Cargo.lock (après un changement de version : cargo update -w, à la racine et dans src-tauri)`);
  }
});

test('tauri-cli épinglé dans la CI = bibliothèque tauri verrouillée dans src-tauri/Cargo.lock', () => {
  const ci = read('.github/workflows/build-windows.yml');
  const pinned = ci.match(/cargo install tauri-cli --version "=([0-9.]+)" --locked/);
  assert.ok(pinned, 'tauri-cli doit être installé à une version exacte (=x.y.z) avec --locked');
  const [lib] = lockVersions(read('src-tauri/Cargo.lock'), 'tauri');
  assert.ok(lib, 'tauri présent dans src-tauri/Cargo.lock');
  const minor = (v) => v.split('.').slice(0, 2).join('.');
  assert.equal(minor(pinned[1]), minor(lib), `tauri-cli ${pinned[1]} et tauri ${lib} : même version mineure attendue`);
});
