// Test navigateur de l'interface réelle, servie par le vrai moteur local (binaire `maxence-immo-server`) :
// - politique de sécurité du contenu (CSP) appliquée sans rien bloquer de légitime dans les neuf onglets ;
// - une annonce capturée dont chaque texte contient du code (`<img onerror>`, `<script>`) s'affiche en texte ;
// - les lignes cliquables (annonces) se pilotent au clavier ;
// - accessibilité WCAG 2.2 AA (axe-core) dans les deux thèmes, si axe-core est disponible (AXE_CORE_PATH).
// - courriers de la feuille de route : copie, modification enregistrée, restitution et retour à l'exemple ;
// - mode courtier : profil, budgets, feuille de route, banques, crédit et VEFA mis à jour ensemble.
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

test('feuille de route : chaque demande écrite a sa zone de texte, modifiable, enregistrée et réinitialisable', { skip: SKIP, timeout: 90000 }, async () => {
  const { ctx, page, errors } = await openUi();
  await ctx.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  await page.click('#nav-roadmap');
  await page.locator('[data-rm-expand="rdv-banque"]').click();
  const area = page.locator('[data-rm-letter="rdv-banque"][data-rm-letter-id="accord-principe"]');
  await area.waitFor();
  const example = await area.inputValue();
  assert.match(example, /^Objet : Demande d’accord de principe écrit/);
  assert.ok(await page.isDisabled('[data-rm-letter-reset="rdv-banque"]'), 'rien à réinitialiser au départ');
  // Nom accessible de la zone de texte
  assert.match(await area.evaluate((el) => el.labels[0].textContent), /Demande d’accord de principe écrit/);

  // Copier : le texte part dans le presse-papiers, le message compte les passages à compléter
  await page.click('[data-rm-letter-copy="rdv-banque"]');
  await page.locator('#toast-stack', { hasText: 'Texte copié' }).waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), example);
  assert.match(await page.textContent('#toast-stack'), /passages? entre \[crochets\]/);

  // Modifier : enregistré (seule la version modifiée part), le curseur reste dans la zone
  let saved = null;
  await page.route('**/api/roadmap', async (route) => {
    if (route.request().method() === 'PUT') saved = route.request().postDataJSON();
    await route.continue();
  });
  const mine = 'Objet : ma demande\n\nBonjour,\nVoici mon texte, 2 500 € d’apport.';
  const put1 = page.waitForResponse((r) => r.url().endsWith('/api/roadmap') && r.request().method() === 'PUT');
  await area.fill(mine);
  await put1;
  assert.equal(saved.steps['rdv-banque'].letters['accord-principe'], mine);
  assert.equal(Object.keys(saved.steps['rdv-banque'].letters).length, 1);
  assert.ok(await area.evaluate((el) => document.activeElement === el), 'le focus reste dans la zone');
  assert.ok(!(await page.isDisabled('[data-rm-letter-reset="rdv-banque"]')));
  assert.match(await page.textContent('[data-rm-step="rdv-banque"] .rm-letter-status'), /Modifié par vous/);

  // Rechargement : la version modifiée est restituée telle quelle
  await page.reload();
  await page.click('#nav-roadmap');
  await page.locator('[data-rm-expand="rdv-banque"]').click();
  assert.equal(await area.inputValue(), mine);

  // Revenir à l'exemple : la version modifiée est effacée côté serveur
  saved = null;
  await page.route('**/api/roadmap', async (route) => {
    if (route.request().method() === 'PUT') saved = route.request().postDataJSON();
    await route.continue();
  });
  const put2 = page.waitForResponse((r) => r.url().endsWith('/api/roadmap') && r.request().method() === 'PUT');
  await page.click('[data-rm-letter-reset="rdv-banque"]');
  await put2;
  assert.equal(await area.inputValue(), example);
  assert.ok(!saved.steps['rdv-banque'].letters, 'plus aucun courrier stocké pour cette étape');
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('demandes écrites : un caractère invisible collé ne bloque plus l’enregistrement, la ligne vide initiale est gardée', { skip: SKIP, timeout: 90000 }, async () => {
  const { ctx, page, errors } = await openUi();
  await page.click('#nav-roadmap');
  await page.locator('[data-rm-expand="rdv-banque"]').click();
  const area = page.locator('[data-rm-letter="rdv-banque"][data-rm-letter-id="accord-principe"]');
  await area.waitFor();
  const example = await area.inputValue();
  const putOk = () => page.waitForResponse((r) => r.url().endsWith('/api/roadmap') && r.request().method() === 'PUT');

  // Date copiée depuis Windows : marques de sens d'écriture (U+200E) autour des chiffres
  let put = putOk();
  await area.fill('Objet : rendez-vous du ‎12/03/2027‎\nBonjour');
  let res = await put;
  assert.equal(res.status(), 200, await res.text());
  let stored = await (await fetch(`${base}/api/roadmap`)).json();
  assert.equal(stored.steps['rdv-banque'].letters['accord-principe'], 'Objet : rendez-vous du 12/03/2027\nBonjour');
  // Les autres changements restent enregistrés
  put = putOk();
  await page.locator('[data-rm-toggle="rdv-banque"]').check();
  assert.equal((await put).status(), 200, 'case cochée enregistrée');
  // Note de l'étape : même nettoyage
  put = putOk();
  await page.locator('[data-rm-note="rdv-banque"]').fill('RDV le ‎12/03');
  assert.equal((await put).status(), 200);

  // Texte commençant par une ligne vide : restitué tel quel après rechargement
  put = putOk();
  await area.fill('\nObjet : ligne vide au début');
  await put;
  await page.reload();
  await page.click('#nav-roadmap');
  await page.locator('[data-rm-expand="rdv-banque"]').click();
  assert.equal(await area.inputValue(), '\nObjet : ligne vide au début');
  assert.equal(await page.inputValue('[data-rm-note="rdv-banque"]'), 'RDV le 12/03');

  // Remise en état pour les tests suivants
  put = putOk();
  await page.click('[data-rm-letter-reset="rdv-banque"]');
  await put;
  assert.equal(await area.inputValue(), example);
  put = putOk();
  await page.locator('[data-rm-note="rdv-banque"]').fill('');
  await put;
  put = putOk();
  await page.locator('[data-rm-toggle="rdv-banque"]').uncheck();
  await put;
  assert.deepEqual(errors, []);
  await ctx.close();
});

test('mode courtier : profil, budgets, feuille de route, banques, crédit et VEFA mis à jour ensemble',{ skip: SKIP, timeout: 120000 }, async () => {
  const { ctx, page, errors } = await openUi();
  await page.click('#nav-finance');
  await page.locator('#finance-broker-root details.br-guide').waitFor({ state: 'attached' });
  assert.equal(await page.locator('#finance-broker-root details.br-guide').count(), 1, 'guide présent hors mode courtier');
  assert.ok(!(await page.locator('#finance-broker-root details.br-guide').evaluate((d) => d.open)), 'replié hors mode courtier');

  let saved = null;
  await page.route('**/api/profile', async (route) => {
    if (route.request().method() === 'PUT') saved = route.request().postDataJSON();
    await route.continue();
  });
  await page.check('#profile-form [name="use_broker"]');
  const resP = page.waitForResponse((r) => r.url().endsWith('/api/profile') && r.request().method() === 'PUT');
  await page.click('#btn-save-profile');
  const res = await resP;
  assert.equal(res.status(), 200);
  assert.equal(saved.use_broker, true);
  assert.equal(Number(saved.broker_fees_eur), 0);
  assert.equal(saved.broker_fees_negotiated, false);
  const data = await res.json();
  const eligible = data.envelopes.filter((e) => Number(e.total_borrowed) > 0);
  assert.ok(eligible.length >= 1);
  for (const e of eligible) {
    const fee = Number(e.broker_fees);
    const expected = Math.min(5000, Math.max(1500, Math.round(Number(e.total_borrowed)) / 100));
    assert.ok(Math.abs(fee - expected) < 0.02, `${e.kind} : ${fee} ≠ ${expected}`);
  }
  // Onglet Crédit : guide déplié, chiffré
  await page.waitForTimeout(300);
  const guide = page.locator('#finance-broker-root details.br-guide');
  assert.ok(await guide.evaluate((d) => d.open), 'déplié en mode courtier');
  assert.match(await guide.textContent(), /Mode courtier activé/);
  // VEFA : honoraires dans la ligne de financement
  await page.locator('#vefa-root .vf-financing').waitFor();
  assert.match(await page.textContent('#vefa-root .vf-financing'), /honoraires de courtier/);

  // Vue d'ensemble : chaque budget dit qu'il inclut les honoraires
  await page.click('#nav-overview');
  assert.ok((await page.locator('.env-broker-note').count()) >= 1);
  assert.match(await page.locator('.env-broker-note').first().textContent(), /Mode courtier : .* d’honoraires \(estimation\) inclus/);

  // Feuille de route : chapitre courtier et ses courriers
  await page.click('#nav-roadmap');
  await page.locator('[data-rm-expand="courtier-comparer"]').click();
  assert.match(await page.inputValue('[data-rm-letter="courtier-comparer"][data-rm-letter-id="courtier-questions"]'), /ORIAS/);
  assert.equal(await page.locator('.rm-broker-line').count(), 1);

  // Banques : guide déplié, modèle « courtier » au montant du moteur
  await page.click('#nav-banks');
  const bankGuide = page.locator('#banks-root details.br-guide');
  await bankGuide.waitFor();
  assert.ok(await bankGuide.evaluate((d) => d.open));
  for (const id of ['quoi', 'deroulement', 'choisir', 'services', 'valeur', 'regles', 'utile']) {
    assert.equal(await page.locator(`#banks-root [data-broker-section="${id}"]`).count(), 1, id);
  }
  // Un lien de source passe par l'ouverture externe contrôlée par le serveur
  const opened = page.waitForRequest((r) => r.url().includes('/api/open-external'));
  await page.locator('#banks-root [data-broker-link]').first().click();
  await opened;
  // Règles citées au plus près des textes (audit v0.9.1) : R519-26, L519-6-1, liens Légifrance ouverts par le serveur
  const rules = page.locator('#banks-root [data-broker-section="regles"]');
  assert.match(await rules.textContent(), /R519-26/);
  assert.match(await rules.textContent(), /L519-6-1/);
  const legal = rules.locator('[data-broker-link^="https://www.legifrance.gouv.fr/"]');
  assert.ok((await legal.count()) >= 4, 'liens Légifrance');
  const openedLegal = page.waitForRequest((r) => r.url().includes('/api/open-external'));
  await legal.first().click();
  assert.match((await openedLegal).postData() || '', /legifrance\.gouv\.fr/);

  // Accessibilité des nouveaux blocs (guide déplié, courriers ouverts)
  if (AXE) {
    // Injecté par le protocole du navigateur : la CSP de la page reste active pendant le test
    await page.evaluate(AXE);
    const axe = () =>
      page.evaluate(async () =>
        (
          await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }, resultTypes: ['violations'] })
        ).violations.map((x) => `${x.id} : ${x.nodes[0]?.target.join(' ')}`)
      );
    assert.deepEqual(await axe(), [], 'onglet Banques');
    await page.click('#nav-roadmap');
    await page.waitForTimeout(300);
    assert.deepEqual(await axe(), [], 'feuille de route, courriers ouverts');
  }

  // Montant du mandat : repris partout à la place de l'estimation
  await page.click('#nav-finance');
  await page.fill('#profile-form [name="broker_fees_eur"]', '2490');
  await page.check('#profile-form [name="broker_fees_negotiated"]');
  const res2P = page.waitForResponse((r) => r.url().endsWith('/api/profile') && r.request().method() === 'PUT');
  await page.click('#btn-save-profile');
  const res2 = await res2P;
  for (const e of (await res2.json()).envelopes.filter((x) => Number(x.total_borrowed) > 0)) assert.equal(Number(e.broker_fees), 2490, e.kind);

  // Retour à l'état initial pour les autres tests
  await page.uncheck('#profile-form [name="use_broker"]');
  await page.uncheck('#profile-form [name="broker_fees_negotiated"]');
  await page.fill('#profile-form [name="broker_fees_eur"]', '0');
  const res3P = page.waitForResponse((r) => r.url().endsWith('/api/profile') && r.request().method() === 'PUT');
  await page.click('#btn-save-profile');
  const res3 = await res3P;
  for (const e of (await res3.json()).envelopes) assert.equal(Number(e.broker_fees || 0), 0, e.kind);
  assert.deepEqual(errors, []);
  await ctx.close();
});

/* ------------------------------------------------------------------ v0.10.0 : informations recueillies */

test('informations recueillies : saisies dans la feuille de route, reprises en lecture seule dans l’onglet Crédit', { skip: SKIP, timeout: 150000 }, async () => {
  const { ctx, page, errors } = await openUi();
  const puts = [];
  await page.route('**/api/roadmap', async (route) => {
    if (route.request().method() === 'PUT') puts.push(route.request().postDataJSON());
    await route.continue();
  });
  const factPut = () => page.waitForResponse((r) => r.url().endsWith('/api/roadmap') && r.request().method() === 'PUT');
  const bootstrap = () => page.waitForResponse((r) => r.url().endsWith('/api/bootstrap'));

  // Bloc « Informations reçues » : après le courrier type, avant les notes
  await page.click('#nav-roadmap');
  await page.locator('[data-rm-expand="rdv-banque"]').click();
  const step = page.locator('[data-rm-step="rdv-banque"]');
  await step.locator('.rm-facts').waitFor();
  const order = await step.evaluate((el) => {
    const pos = (sel) => [...el.querySelectorAll('*')].indexOf(el.querySelector(sel));
    return [pos('.rm-letters'), pos('.rm-facts'), pos('[data-rm-note]')];
  });
  assert.ok(order[0] >= 0 && order[0] < order[1] && order[1] < order[2], `ordre courriers / informations / notes : ${order}`);

  // Saisie à la française, Tab : enregistrée sous forme canonique, le focus passe au champ suivant et y reste
  const rate = step.locator('[data-rm-fact="bank-accord-rate"]');
  await rate.fill('3,45 %');
  const p1 = factPut();
  const b1 = bootstrap();
  await rate.press('Tab');
  await p1;
  await b1;
  await page.waitForTimeout(300);
  assert.equal(puts.at(-1).facts['bank-accord-rate'], '3.45');
  assert.equal(await step.locator('[data-rm-fact="bank-accord-rate"]').inputValue(), '3,45');
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.rmFact), 'bank-accord-taeg', 'focus conservé sur le champ suivant');
  assert.match(await step.locator('.rm-facts').textContent(), /Remplace votre hypothèse, désormais en lecture seule\s: Taux nominal LBP/);

  // Saisie illisible : message sous le champ, rien n'est envoyé
  const before = puts.length;
  const amount = step.locator('[data-rm-fact="bank-accord-amount"]');
  await amount.fill('environ 200 000');
  await amount.press('Tab');
  await page.waitForTimeout(400);
  assert.equal(puts.length, before, 'aucun enregistrement');
  assert.equal(await amount.getAttribute('aria-invalid'), 'true');
  assert.match(await step.locator('[data-rm-fact-error="bank-accord-amount"]').textContent(), /Montant attendu/);
  await amount.fill('');
  await amount.press('Tab');
  await page.waitForTimeout(200);

  // Garantie reçue : liste
  const p2 = factPut();
  const b2 = bootstrap();
  await step.locator('[data-rm-fact="bank-accord-guarantee"]').selectOption('hypotheque_ppd');
  await p2;
  await b2;

  // Onglet Crédit : panneau en lecture seule, champs verrouillés avec la valeur reçue
  await page.click('#nav-finance');
  const panel = page.locator('#finance-collected-root');
  await panel.locator('[data-cf-group="banque"]').waitFor();
  assert.equal(await panel.locator('input, select, textarea').count(), 0, 'aucune saisie dans le panneau');
  assert.match(await panel.textContent(), /3,45\s%/);
  assert.match(await panel.textContent(), /Hypothèque ou privilège de prêteur de deniers/);
  const rateField = page.locator('#profile-form [name="lbp_nominal_rate_pct"]');
  assert.equal(Number(await rateField.inputValue()), 3.45);
  assert.ok(await rateField.evaluate((el) => el.readOnly), 'taux en lecture seule');
  assert.ok(await page.isDisabled('#profile-form [name="guarantee_type"]'), 'garantie verrouillée');
  assert.equal(await page.inputValue('#profile-form [name="guarantee_type"]'), 'hypotheque_ppd');
  assert.match(await page.textContent('#profile-lock-lbp_nominal_rate_pct'), /Reçu.*Taux nominal indicatif, hors assurance : 3,45\s%/);
  assert.match(await rateField.evaluate((el) => el.labels[0].textContent), /Taux nominal LBP.*Reçu/s, 'mention lue avec le nom du champ');
  // Les autres champs restent modifiables
  assert.ok(!(await page.locator('#profile-form [name="insurance_rate_pct"]').evaluate((el) => el.readOnly)));

  // Enregistrer le profil : les informations de base passent, les valeurs reçues restent
  let profileSent = null;
  await page.route('**/api/profile', async (route) => {
    if (route.request().method() === 'PUT') profileSent = route.request().postDataJSON();
    await route.continue();
  });
  const resP = page.waitForResponse((r) => r.url().endsWith('/api/profile') && r.request().method() === 'PUT');
  await page.click('#btn-save-profile');
  const prof = await (await resP).json();
  assert.equal(profileSent.guarantee_type, 'hypotheque_ppd', 'liste désactivée envoyée quand même');
  assert.equal(Number(prof.profile.lbp_nominal_rate_pct), 3.45);
  assert.equal(prof.profile.guarantee_type, 'hypotheque_ppd');

  // « Modifier dans la feuille de route » : ouvre l'étape et place le curseur dans le champ
  await panel.locator('[data-rm-goto-fact="bank-accord-rate"]').click();
  await page.locator('#view-roadmap.active').waitFor();
  await page.waitForTimeout(300);
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.rmFact), 'bank-accord-rate');

  // Achat sur plan : le lot noté verrouille le simulateur ; une date incohérente est refusée par le serveur
  await page.selectOption('#rm-route', 'neuf');
  await page.locator('[data-rm-expand="reservation-choix"]').click();
  const lot = page.locator('[data-rm-step="reservation-choix"]');
  for (const [id, value] of [['lot-price', '238 000'], ['lot-acte-month', '2027-06']]) {
    const p = factPut();
    const b = bootstrap();
    await lot.locator(`[data-rm-fact="${id}"]`).fill(value);
    await lot.locator(`[data-rm-fact="${id}"]`).press('Tab');
    await p;
    await b;
  }
  const bad = factPut();
  await lot.locator('[data-rm-fact="lot-delivery-month"]').fill('2027-03');
  await lot.locator('[data-rm-fact="lot-delivery-month"]').press('Tab');
  assert.equal((await bad).status(), 400);
  await page.locator('[data-rm-fact-error="lot-delivery-month"]:not([hidden])').waitFor();
  assert.match(await page.textContent('[data-rm-fact-error="lot-delivery-month"]'), /Non enregistré : .*Simulateur Achat sur plan/);
  await page.locator('#toast-stack', { hasText: 'Information non enregistrée' }).waitFor();
  const stored = await (await fetch(`${base}/api/roadmap`, { headers: { 'sec-fetch-site': 'same-origin' } })).json();
  assert.equal(stored.facts['lot-delivery-month'], undefined, 'valeur refusée non enregistrée');
  assert.equal(stored.facts['lot-price'], '238000');

  await page.click('#nav-finance');
  // Le simulateur est relu à l'ouverture de l'onglet : attendre la version verrouillée
  await page.locator('#vefa-root #vf-price[readonly]').waitFor({ timeout: 10000 });
  const price = page.locator('#vefa-root #vf-price');
  assert.ok(await price.evaluate((el) => el.readOnly), 'prix du simulateur verrouillé');
  assert.match(await price.inputValue(), /238\s000/);
  assert.ok(await page.locator('#vefa-root #vf-acte').evaluate((el) => el.readOnly));
  assert.ok(!(await page.locator('#vefa-root #vf-delivery').evaluate((el) => el.readOnly)), 'livraison refusée : toujours modifiable');
  assert.match(await page.textContent('#vf-lock-price'), /Prix TTC du lot, parking compris/);

  // Accessibilité des nouveaux blocs, thème clair puis sombre
  if (AXE) {
    await page.evaluate(AXE);
    const axe = () =>
      page.evaluate(async () =>
        (
          await window.axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa'] }, resultTypes: ['violations'] })
        ).violations.map((x) => `${x.id} : ${x.nodes[0]?.target.join(' ')}`)
      );
    for (const theme of ['light', 'dark']) {
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      await page.click('#nav-finance');
      await page.waitForTimeout(300);
      assert.deepEqual(await axe(), [], `onglet Crédit (${theme})`);
      await page.click('#nav-roadmap');
      await page.waitForTimeout(300);
      assert.deepEqual(await axe(), [], `feuille de route, informations ouvertes (${theme})`);
    }
  }

  // Effacer les informations : les champs redeviennent modifiables, la dernière valeur reste
  await page.click('#nav-roadmap');
  for (const [sid, id] of [['rdv-banque', 'bank-accord-rate'], ['rdv-banque', 'bank-accord-guarantee'], ['reservation-choix', 'lot-price'], ['reservation-choix', 'lot-acte-month']]) {
    const el = page.locator(`[data-rm-fact="${id}"][data-rm-fact-step="${sid}"]`);
    if (!(await el.isVisible())) await page.locator(`[data-rm-expand="${sid}"]`).click();
    const p = factPut();
    const b = bootstrap();
    if (id === 'bank-accord-guarantee') await el.selectOption('');
    else {
      await el.fill('');
      await el.press('Tab');
    }
    await p;
    await b;
  }
  await page.selectOption('#rm-route', 'auto');
  await page.click('#nav-finance');
  await page.waitForTimeout(400);
  assert.ok(!(await rateField.evaluate((el) => el.readOnly)), 'taux de nouveau modifiable');
  assert.equal(Number(await rateField.inputValue()), 3.45, 'dernière valeur reçue conservée');
  assert.ok(!(await page.isDisabled('#profile-form [name="guarantee_type"]')));
  assert.equal(await page.locator('#profile-lock-lbp_nominal_rate_pct').count(), 0);
  assert.deepEqual(errors, []);
  await ctx.close();
});
