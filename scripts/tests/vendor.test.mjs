// Bibliothèques embarquées : node --test scripts/tests/vendor.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = (p) => fileURLToPath(new URL(`../../${p}`, import.meta.url));
const sha256b64 = (p) => createHash('sha256').update(readFileSync(root(p))).digest('base64');

// Empreintes publiées par Leaflet (leafletjs.com/download.html) pour la version 1.9.4
const OFFICIAL = {
  'ui/vendor/leaflet-1.9.4/leaflet.js': '20nQCchB9co0qIjJZRGuk2/Z9VM+kNiyxNV1lvTlZBo=',
  'ui/vendor/leaflet-1.9.4/leaflet.css': 'p4NxAoJBhIIN+hmNHrzRCf9tD/miZyoHS5obTRR9BMY=',
};

test('Leaflet embarqué : octets identiques à la version officielle 1.9.4', () => {
  for (const [path, expected] of Object.entries(OFFICIAL)) {
    assert.equal(sha256b64(path), expected, `${path} diffère de la version officielle`);
  }
});

test('les fichiers embarqués échappent à la conversion des fins de ligne', () => {
  const attrs = readFileSync(root('.gitattributes'), 'utf8');
  assert.match(attrs, /^ui\/vendor\/\*\* -text$/m);
});

test('la page charge Leaflet depuis l’application, sans CDN ni attribut integrity fragile', () => {
  const html = readFileSync(root('ui/index.html'), 'utf8');
  assert.match(html, /<script src="\/vendor\/leaflet-1\.9\.4\/leaflet\.js"><\/script>/);
  assert.match(html, /<link rel="stylesheet" href="\/vendor\/leaflet-1\.9\.4\/leaflet\.css" \/>/);
  assert.ok(!/unpkg\.com|cdn\.jsdelivr|cdnjs/.test(html), 'aucune bibliothèque chargée depuis un CDN');
  assert.ok(!/integrity=/.test(html), 'pas d’attribut integrity sur les fichiers embarqués');
  // Le build Windows vérifie les mêmes empreintes
  const ci = readFileSync(root('.github/workflows/build-windows.yml'), 'utf8');
  for (const hash of Object.values(OFFICIAL)) assert.ok(ci.includes(hash), `empreinte ${hash} absente du contrôle CI`);
});

test('polices embarquées : aucune requête Google Fonts, fichiers présents, licences jointes', () => {
  const html = readFileSync(root('ui/index.html'), 'utf8');
  assert.ok(!/fonts\.googleapis|fonts\.gstatic/.test(html), 'aucune police chargée depuis Google');
  assert.match(html, /<link rel="stylesheet" href="\/vendor\/fonts\/fonts\.css" \/>/);
  const css = readFileSync(root('ui/vendor/fonts/fonts.css'), 'utf8');
  const urls = [...css.matchAll(/url\('\.\/([^']+)'\)/g)].map((m) => m[1]);
  assert.equal(urls.length, 8, '5 graisses Plus Jakarta Sans + 3 graisses JetBrains Mono');
  for (const u of urls) assert.ok(existsSync(root(`ui/vendor/fonts/${u}`)), u);
  for (const fam of ['plus-jakarta-sans', 'jetbrains-mono']) assert.ok(existsSync(root(`ui/vendor/fonts/${fam}/LICENSE`)), fam);
  // Le sous-ensemble couvre le français : œ (U+0153), € (U+20AC), espaces fines et guillemets (U+2000-206F)
  assert.match(css, /U\+0152-0153/);
  assert.match(css, /U\+20AC/);
  assert.match(css, /U\+2000-206F/);
  // Les familles déclarées sont celles utilisées par la feuille de style
  const styles = readFileSync(root('ui/styles.css'), 'utf8');
  assert.match(styles, /'Plus Jakarta Sans'/);
  assert.match(styles, /'JetBrains Mono'/);
});
