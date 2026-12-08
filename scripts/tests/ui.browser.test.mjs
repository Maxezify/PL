// Test navigateur de l'interface réelle, servie par le vrai moteur local (binaire `maxence-immo-server`) :
// - politique de sécurité du contenu (CSP) appliquée sans rien bloquer de légitime dans les neuf onglets ;
// - une annonce capturée dont chaque texte contient du code (`<img onerror>`, `<script>`) s'affiche en texte ;
// - les lignes cliquables (annonces) se pilotent au clavier ;
// - accessibilité WCAG 2.2 AA (axe-core) dans les deux thèmes, si axe-core est disponible (AXE_CORE_PATH).
// Isolation réseau : Chromium ne joint que 127.0.0.1. Base de données temporaire, jamais celle de l'utilisateur.
// Ignoré sans Playwright ou sans binaire du serveur (`cargo build -p maxence-immo-server` avant de lancer).
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
let chromium = null;
try {
  ({ chromium } = require('playwright'));
} catch (_) {
  chromium = null;
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const BIN = ['debug', 'release']
  .map((p) => path.join(ROOT, 'target', p, process.platform === 'win32' ? 'maxence-immo-server.exe' : 'maxence-immo-server'))
  .find((p) => existsSync(p));
const AXE = (() => {
  try {
    return readFileSync(process.env.AXE_CORE_PATH || require.resolve('axe-core/axe.min.js'), 'utf8');
  } catch (_) {
    return null;
  }
})();
const SKIP = !chromium || !BIN ? 'Playwright ou binaire du serveur absent' : false;
const VIEWS = ['overview', 'roadmap', 'map', 'search', 'listings', 'finance', 'banks', 'extension', 'backup'];
const TRAP = '"><img src=x onerror="window.__xss=(window.__xss||0)+1"><script>window.__xss=(window.__xss||0)+1</script>\'';

let server = null;
let dataDir = null;
let base = '';
let browser = null;

const freePort = () =>
  new Promise((resolve) => {
    const s = createServer();
    s.listen(0, '127.0.0.1', () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

before(async () => {
  if (SKIP) return;
  dataDir = mkdtempSync(path.join(tmpdir(), 'maxence-ui-'));
  const port = await freePort();
  base = `http://127.0.0.1:${port}`;
  server = spawn(BIN, [], {
    env: { ...process.env, MAXENCE_IMMO_PORT: String(port), MAXENCE_IMMO_DB: path.join(dataDir, 'db.sqlite'), MAXENCE_IMMO_SKIP_AUTO_SYNC: '1' },
    stdio: 'ignore',
  });
  for (let i = 0; i < 100; i++) {
    try {
      if ((await fetch(`${base}/api/health`)).ok) break;
    } catch (_) {}
    await new Promise((r) => setTimeout(r, 100));
  }
  const res = await fetch(`${base}/api/listings/ingest`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      title: `Appartement T2 ${TRAP}`,
      url: 'https://www.seloger.com/annonces/achat/appartement/creteil-94/123456789.htm',
      source_portal: `SeLoger ${TRAP}`,
      property_type: 'ancien',
      price: '210000',
      surface_m2: 44,
      rooms: 2,
      bedrooms: 1,
      commune: 'Créteil',
      postal_code: '94000',
      raw_address: `12 rue de Paris ${TRAP}`,
      dpe_letter: 'D',
      floor: `2e ${TRAP}`,
      heating_type: `Collectif ${TRAP}`,
      property_condition: `Bon état ${TRAP}`,
      delivery_date: `T4 2027 ${TRAP}`,
      construction_stage: `Travaux ${TRAP}`,
      eligibility_tags: [`PTZ ${TRAP}`],
      description: `Description ${TRAP}`,
      program_name: `Résidence ${TRAP}`,
      lots: [{ reference: `A12 ${TRAP}`, rooms: 2, surface_m2: 44, price: '210000' }],
    }),
  });
  assert.equal(res.status, 200, await res.text());
  browser = await chromium.launch();
});

after(async () => {
  await browser?.close();
  server?.kill();
  if (dataDir) rmSync(dataDir, { recursive: true, force: true });
});

async function openUi({ theme = 'light', bypassCSP = false } = {}) {
  const ctx = await browser.newContext({ viewport: { width: 1360, height: 900 }, bypassCSP });
  await ctx.route('**/*', (r) => (new URL(r.request().url()).hostname === '127.0.0.1' ? r.continue() : r.abort()));
  await ctx.route('**/api/open-external**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{"opened":false,"url":""}' }));
  await ctx.route('**/api/crawl/start**', (r) => r.fulfill({ status: 200, contentType: 'application/json', body: '{}' }));
  await ctx.addInitScript((t) => {
    window.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) => window.__csp.push(`${e.effectiveDirective} ${e.blockedURI}`));
    try {
      localStorage.setItem('maxence_theme_default', 'light-v0.5');
      localStorage.setItem('maxence_theme', t);
    } catch (_) {}
  }, theme);
  const page = await ctx.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(String(e)));
  page.on('dialog', (d) => {
    errors.push(`boîte de dialogue : ${d.message()}`);
    d.dismiss();
  });
  await page.goto(`${base}/`);
  await page.locator('#nav-overview').waitFor();
  return { ctx, page, errors };
}

async function openListing(page) {
  await page.click('#nav-listings');
  const row = page.locator('#listings-list [data-select-listing]').first();
  await row.waitFor();
  return row;
}

test('CSP : en-tête présent, aucun blocage dans les neuf onglets ni dans la fiche', { skip: SKIP, timeout: 60000 }, async () => {
  const head = await fetch(`${base}/`);
  assert.match(head.headers.get('content-security-policy') || '', /script-src 'self';/);
  const { ctx, page, errors } = await openUi();
  for (const view of VIEWS) {
    await page.click(`#nav-${view}`);
    await page.waitForTimeout(400);
    assert.ok(await page.locator(`#view-${view}`).isVisible(), view);
  }
  await (await openListing(page)).click();
  await page.waitForTimeout(400);
  assert.deepEqual(await page.evaluate(() => window.__csp), []);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('annonce piégée : chaque texte s’affiche tel quel, aucun code ne s’exécute', { skip: SKIP, timeout: 60000 }, async () => {
  const { ctx, page, errors } = await openUi();
  await page.click('#nav-overview');
  await page.waitForTimeout(400);
  await (await openListing(page)).click();
  await page.waitForTimeout(600);
  assert.ok((await page.locator('#view-listings').innerText()).includes('<img src=x onerror='), 'texte affiché littéralement');
  assert.equal(await page.evaluate(() => window.__xss || 0), 0);
  assert.equal(await page.locator('img[src="x"]').count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('clavier : une annonce de la liste se sélectionne avec Entrée et garde le focus', { skip: SKIP, timeout: 60000 }, async () => {
  const { ctx, page } = await openUi();
  const row = await openListing(page);
  const id = await row.getAttribute('data-select-listing');
  await page.evaluate(() => {
    // Partir d'une liste sans sélection : le premier rendu sélectionne parfois l'annonce d'office
    document.querySelectorAll('#listings-list [aria-pressed="true"]').forEach((el) => el.setAttribute('aria-pressed', 'false'));
  });
  await row.focus();
  await page.keyboard.press('Enter');
  const selected = page.locator(`#listings-list [data-select-listing="${id}"]`);
  await assert.doesNotReject(selected.and(page.locator('[aria-pressed="true"]')).waitFor({ timeout: 3000 }));
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('data-select-listing')), id);
  await ctx.close();
});

test('accessibilité WCAG 2.2 AA (axe-core) : aucun défaut dans les neuf onglets, thèmes clair et sombre', { skip: SKIP || (!AXE && 'axe-core absent (AXE_CORE_PATH)'), timeout: 120000 }, async () => {
  const found = [];
  for (const theme of ['light', 'dark']) {
    const { ctx, page } = await openUi({ theme, bypassCSP: true });
    await page.addScriptTag({ content: AXE });
    for (const view of VIEWS) {
      await page.click(`#nav-${view}`);
      await page.waitForTimeout(500);
      if (view === 'listings') {
        await (await openListing(page)).click();
        await page.waitForTimeout(400);
      }
      const v = await page.evaluate(async () =>
        (
          await window.axe.run(document, {
            runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] },
            resultTypes: ['violations'],
          })
        ).violations.map((x) => `${x.id} (${x.nodes.length}) : ${x.nodes[0]?.target.join(' ')}`)
      );
      found.push(...v.map((x) => `${theme}/${view} ${x}`));
    }
    await ctx.close();
  }
  assert.deepEqual(found, []);
});

test('profil : 13e mois versé en deux fois, l’aide additionne les deux versements et n’enregistre que le revenu mensuel', { skip: SKIP, timeout: 60000 }, async () => {
  const { ctx, page, errors } = await openUi();
  await page.click('#nav-finance');
  await page.click('#income-helper summary');
  assert.ok(await page.isDisabled('#income-helper-apply'), 'rien à appliquer tant que le salaire est vide');
  // Ce test porte sur le 13e mois seul : la prime de vacances, comptée d'office, est testée à part
  await page.uncheck('#income-helper-vacation');
  await page.fill('#income-helper-monthly', '2400');
  await page.fill('#income-helper-13th', '1200');
  await page.fill('#income-helper-13th-2', '1200');
  const result = (await page.textContent('#income-helper-result')).replace(/\s+/g, ' ');
  assert.match(result, /2 400 × 12 \+ \(1 200 \+ 1 200\)/, result);
  assert.match(result, /= 2 600 €/, result);
  await page.click('#income-helper-apply');
  assert.equal(Number(await page.inputValue('#profile-form [name="monthly_net_before_tax"]')), 2600);
  // Un seul versement renseigné : 2 400 × 12 + 2 400 = 2 600 aussi ; le second champ vide compte pour 0
  await page.fill('#income-helper-13th', '2400');
  await page.fill('#income-helper-13th-2', '');
  assert.match((await page.textContent('#income-helper-result')).replace(/\s+/g, ' '), /= 2 600 €/);

  let saved = null;
  await page.route('**/api/profile', async (route) => {
    if (route.request().method() === 'PUT') saved = route.request().postDataJSON();
    await route.continue();
  });
  await page.click('#btn-save-profile');
  await page.waitForResponse((r) => r.url().endsWith('/api/profile') && r.request().method() === 'PUT');
  assert.equal(Number(saved.monthly_net_before_tax), 2600);
  assert.deepEqual(Object.keys(saved).filter((k) => /helper|13th/i.test(k)), [], 'les champs de l’aide ne partent jamais');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('profil : jeune ménage et parent isolé passent au plafond BRS de la catégorie au-dessus ; foyers jusqu’à 8 personnes et plus', { skip: SKIP, timeout: 90000 }, async () => {
  const original = (await (await fetch(`${base}/api/bootstrap`)).json()).profile;
  const { ctx, page, errors } = await openUi();
  try {
    await page.click('#nav-finance');
    const sizes = await page.$$eval('#profile-form [name="household_size"] option', (os) => os.map((o) => o.value));
    assert.deepEqual(sizes, ['1', '2', '3', '4', '5', '6', '7', '8']);
    assert.equal(await page.inputValue('#profile-form [name="household_composition"]'), 'standard');

    let saved = null;
    await page.route('**/api/profile', async (route) => {
      if (route.request().method() === 'PUT') saved = route.request().postDataJSON();
      await route.continue();
    });
    const save = async () => {
      const [res] = await Promise.all([
        page.waitForResponse((r) => r.url().endsWith('/api/profile') && r.request().method() === 'PUT'),
        page.click('#btn-save-profile'),
      ]);
      return res;
    };
    const brsCard = async () => {
      await page.click('#nav-overview');
      const card = page.locator('#overview-envelopes .envelope-card', { hasText: 'Bail Réel Solidaire' });
      const txt = (await card.textContent()).replace(/\s+/g, ' ');
      await page.click('#nav-finance');
      return txt;
    };

    // Couple de 2 personnes, RFR 70 000 € : au-dessus du plafond BRS de 2 personnes (58 057 €)…
    await page.selectOption('#profile-form [name="household_size"]', '2');
    await page.fill('#profile-form [name="rfr_n_minus_2"]', '70000');
    await page.fill('#profile-form [name="monthly_net_before_tax"]', '6000');
    let res = await save();
    assert.equal(res.status(), 200);
    assert.equal(saved.household_composition, 'standard');
    let card = await brsCard();
    assert.match(card, /Plafond RFR/, card);
    assert.match(card, /RFR N-2 \(70 000 €\) au-dessus du plafond Zone A 2026 \(58 057 €\)/, card);

    // … mais un jeune ménage relève de la catégorie 3 (76 105 €) : le BRS redevient éligible.
    await page.selectOption('#profile-form [name="household_composition"]', 'young_couple');
    res = await save();
    assert.equal(res.status(), 200);
    assert.equal(saved.household_composition, 'young_couple');
    const env = (await res.json()).envelopes.find((e) => e.kind === 'neuf_brs');
    assert.equal(env.eligible, true);
    card = await brsCard();
    assert.match(card, /Éligible/, card);
    assert.doesNotMatch(card, /au-dessus du plafond/, card);
    assert.equal(await page.inputValue('#profile-form [name="household_composition"]'), 'young_couple');

    // Incohérence refusée par le serveur avec un message clair : un parent isolé seul dans le logement.
    await page.selectOption('#profile-form [name="household_size"]', '1');
    await page.selectOption('#profile-form [name="household_composition"]', 'single_parent');
    res = await save();
    assert.equal(res.status(), 400);
    await page.waitForSelector('#toast-stack .toast.error');
    assert.match(await page.textContent('#toast-stack'), /parent isolé/);
    assert.deepEqual(errors, []);
  } finally {
    await ctx.close();
    const put = await fetch(`${base}/api/profile`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin' },
      body: JSON.stringify(original),
    });
    assert.equal(put.status, 200, 'profil d’origine restauré');
  }
});

test('profil : la prime de vacances (1 % du salaire de l’année, 13e mois compris) est comptée d’office', { skip: SKIP, timeout: 60000 }, async () => {
  const { ctx, page, errors } = await openUi();
  await page.click('#nav-finance');
  await page.click('#income-helper summary');
  assert.ok(await page.isChecked('#income-helper-vacation'), 'case cochée par défaut');
  await page.fill('#income-helper-monthly', '2400');
  await page.fill('#income-helper-13th', '1200');
  await page.fill('#income-helper-13th-2', '1200');
  const text = async () => (await page.textContent('#income-helper-result')).replace(/\s+/g, ' ');
  // (2 400 × 12 + 2 400) × 1 % = 312 € ; (28 800 + 2 400 + 312) ÷ 12 = 2 626 €
  let result = await text();
  assert.match(result, /2 400 × 12 \+ \(1 200 \+ 1 200\) \+ 312 de prime de vacances \(1 % de 31 200\)/, result);
  assert.match(result, /= 2 626 €/, result);
  // Autres primes : ajoutées en plus, sans entrer dans la base de la prime de vacances
  await page.fill('#income-helper-bonus', '600');
  result = await text();
  assert.match(result, /\+ 312 de prime de vacances \(1 % de 31 200\) \+ 600 d’autres primes/, result);
  assert.match(result, /= 2 676 €/, result);
  await page.fill('#income-helper-bonus', '');
  // Sans 13e mois : 1 % de 12 mois de salaire
  await page.fill('#income-helper-13th', '');
  await page.fill('#income-helper-13th-2', '');
  assert.match(await text(), /2 400 × 12 \+ 288 de prime de vacances \(1 % de 28 800\), divisé par 12 = 2 424 €/);
  // Case décochée : plus de prime
  await page.uncheck('#income-helper-vacation');
  assert.match(await text(), /2 400 × 12, divisé par 12 = 2 400 €/);
  await page.check('#income-helper-vacation');
  await page.fill('#income-helper-13th', '2400');

  let saved = null;
  await page.route('**/api/profile', async (route) => {
    if (route.request().method() === 'PUT') saved = route.request().postDataJSON();
    await route.continue();
  });
  await page.click('#income-helper-apply');
  assert.equal(Number(await page.inputValue('#profile-form [name="monthly_net_before_tax"]')), 2626);
  await page.click('#btn-save-profile');
  await page.waitForResponse((r) => r.url().endsWith('/api/profile') && r.request().method() === 'PUT');
  assert.equal(Number(saved.monthly_net_before_tax), 2626);
  assert.deepEqual(Object.keys(saved).filter((k) => /helper|13th|vacation|vacances/i.test(k)), [], 'seul le revenu mensuel est enregistré');
  assert.deepEqual(errors, []);
  await ctx.close();
});
