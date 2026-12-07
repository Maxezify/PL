// Politique de sécurité du contenu (CSP) de l'interface : `script-src 'self'` n'autorise que les fichiers de
// l'application. La page ne doit donc contenir aucun script en ligne ni attribut d'événement (`onclick=`…),
// et chaque fond de carte doit figurer dans `img-src`, sinon la carte resterait vide.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../../${p}`, import.meta.url), 'utf8');

/** Politique envoyée par le serveur (constante `UI_CONTENT_SECURITY_POLICY`). */
function serverPolicy() {
  const src = read('crates/server/src/lib.rs');
  const m = src.match(/const UI_CONTENT_SECURITY_POLICY: &str = concat!\(([\s\S]*?)\);/);
  assert.ok(m, 'constante UI_CONTENT_SECURITY_POLICY introuvable');
  return [...m[1].matchAll(/"([^"]*)"/g)].map((x) => x[1]).join('');
}

test('index.html : aucun script en ligne ni gestionnaire d’événement en attribut', () => {
  const html = read('ui/index.html');
  const scripts = [...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)];
  assert.ok(scripts.length > 0);
  for (const [, attrs, body] of scripts) {
    assert.match(attrs, /\bsrc="\/[^"]+\.js"/, `script sans fichier : ${attrs}`);
    assert.equal(body.trim(), '', 'un script chargé par fichier ne doit pas avoir de contenu');
  }
  assert.doesNotMatch(html, /\son[a-z]+\s*=\s*["']/i, 'attribut on…= interdit par la CSP');
});

test('scripts de l’interface : aucun gestionnaire d’événement injecté en attribut', () => {
  for (const f of readdirSync(new URL('../../ui/', import.meta.url)).filter((n) => n.endsWith('.js'))) {
    assert.doesNotMatch(read(`ui/${f}`), /\son(click|error|load|change|input|submit|mouse\w+|key\w+)\s*=\s*["'\\]/i, f);
  }
});

test('la CSP autorise chaque fond de carte utilisé par l’interface', () => {
  const policy = serverPolicy();
  const imgSrc = policy.split(';').map((d) => d.trim()).find((d) => d.startsWith('img-src '));
  assert.ok(imgSrc, policy);
  const hosts = [...read('ui/app.js').matchAll(/L\.tileLayer\(\s*'https:\/\/([^/']+)\//g)].map((m) => m[1]);
  assert.ok(hosts.length >= 2, 'fonds de carte trouvés');
  for (const h of new Set(hosts)) {
    assert.ok(imgSrc.split(/\s+/).includes(`https://${h}`), `${h} absent de ${imgSrc}`);
  }
});
