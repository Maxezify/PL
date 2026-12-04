// Tests navigateur (Chromium via Playwright) de la lecture d'une page de résultats pendant la collecte :
// bloc « N programmes à proximité », cartes « Sponsorisé », nombre de programmes annoncé.
// Les pages sont servies localement (page.route) : aucun accès au vrai portail.
// Sans Playwright (ex. CI), ces tests sont ignorés ; les fonctions pures sont couvertes par crawl.test.mjs.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';

const SOURCE = readFileSync(new URL('../content.js', import.meta.url), 'utf8');

let chromium = null;
try {
  const require = createRequire(import.meta.url);
  ({ chromium } = require('playwright'));
} catch (_) {
  chromium = null;
}

const card = (id, name, price, extra = '') => `
  <li class="list-item">
    <article class="ProgramCard">
      <a href="https://www.selogerneuf.com/program/${id}/"><img alt="" /></a>
      <div><a href="https://www.selogerneuf.com/program/${id}/"><h3>${name}</h3></a></div>
      <div>Appartement 2 pièces</div>
      <span class="price">${price}</span>
      ${extra}
    </article>
  </li>`;

const sponsoredCard = (id, name, price) => `
  <li class="list-item">
    <div class="banner"><svg width="10" height="10"></svg><span>Sponsorisé</span></div>
    <article class="ProgramCard">
      <span class="badge">OFFRE SPÉCIALE</span><span class="badge">Déjà vu</span>
      <a href="https://www.selogerneuf.com/program/${id}/"><h3>${name}</h3></a>
      <div>Appartement 2 pièces</div>
      <span class="price">${price}</span>
      <div>Proposé par : IMMOBILIERE 3F</div>
    </article>
  </li>`;

// Reprend la structure observée : en-tête « 4 programmes · 10 lots », une carte sponsorisée en tête, 4 programmes,
// puis « 20 programmes à proximité » (dont une carte sponsorisée et un programme déjà présent dans les résultats).
const SELOGER_NEUF_RESULTS = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Programmes neufs</title></head>
<body>
  <header><nav>
    <a href="https://www.selogerneuf.com/recherche?localities=1">Rechercher</a>
    <label><input type="checkbox" /> Programmes à proximité</label>
  </nav></header>
  <main>
    <div class="results-head">
      <h1><span>4 programmes</span> <span class="lots">10 lots</span></h1>
      <span>Tri par Sélection</span>
      <p>Programme neuf : achat immobilier neuf 2 pièces à Villiers-sur-Marne</p>
    </div>
    <ul class="results">
      ${sponsoredCard(900001, 'VARIATIONS', '140 000 €')}
      ${card(100001, 'LE TRIANON', '168 000 €', '<p>Logements à proximité de la gare</p>')}
      ${card(100002, 'Cote Parc', '155 900 €')}
      ${card(100003, 'Les Jardins d’Ormesson', '176 900 €')}
      ${card(100004, 'CENTRE-VILLE', '179 000 €', '<p>Annonces similaires</p>')}
    </ul>
    <section class="nearby">
      <div class="nearby-head">
        <h2>20 programmes à proximité</h2>
        <p>Ces programmes se trouvent à proximité de votre recherche</p>
      </div>
      <ul>
        ${sponsoredCard(900002, 'VARIATIONS 2', '150 000 €')}
        ${card(200001, 'Les Jardins de la Chatellenie', '175 300 €')}
        ${card(200002, 'TENDANCE', '179 900 €')}
        ${card(100002, 'Cote Parc', '155 900 €')}
      </ul>
    </section>
  </main>
</body></html>`;

const SELOGER_NEUF_NO_NEARBY = `<!doctype html><html lang="fr"><head><meta charset="utf-8"></head><body>
  <main>
    <h1>2 programmes <span>3 lots</span></h1>
    <ul>
      ${card(300001, 'Résidence Alpha', '190 000 €', '<p>Logements à proximité des commerces</p>')}
      ${card(300002, 'Résidence Beta', '199 000 €')}
    </ul>
  </main>
</body></html>`;

async function scanPage(browser, url, html) {
  const page = await browser.newPage();
  // Toute requête est servie localement : jamais d'accès au portail réel
  await page.route('**/*', (route) =>
    route.request().url() === url
      ? route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: html })
      : route.fulfill({ status: 204, body: '' })
  );
  await page.goto(url);
  await page.evaluate(() => {
    window.__MAXENCE_TEST_EXPORT__ = {};
  });
  await page.addScriptTag({ content: SOURCE });
  const res = await page.evaluate(() => {
    const X = window.__MAXENCE_TEST_EXPORT__;
    const scan = X.extractSearchResultCards(1, 'neuf_brs', 2);
    return { ...scan, cards: scan.cards.map((c) => ({ url: c.url, priceText: c.priceText })) };
  });
  await page.close();
  return res;
}

test('SeLoger Neuf : ni le bloc « à proximité » ni les cartes sponsorisées ne sont collectés', { skip: !chromium }, async () => {
  const browser = await chromium.launch();
  try {
    const res = await scanPage(
      browser,
      'https://www.selogerneuf.com/recherche?localities=1&nb_pieces=2',
      SELOGER_NEUF_RESULTS
    );
    assert.deepEqual(
      res.cards.map((c) => c.url),
      [
        'https://www.selogerneuf.com/program/100001/',
        'https://www.selogerneuf.com/program/100002/',
        'https://www.selogerneuf.com/program/100003/',
        'https://www.selogerneuf.com/program/100004/',
      ]
    );
    assert.deepEqual(
      res.cards.map((c) => c.priceText),
      ['168 000 €', '155 900 €', '176 900 €', '179 000 €']
    );
    // 2 programmes à proximité distincts (200001, 200002) + la carte sponsorisée du bloc ; 100002 reste un résultat
    assert.equal(res.filteredOutNearby, 3);
    // La carte sponsorisée en tête (900001) ; celle du bloc « à proximité » est déjà comptée avec le bloc
    assert.equal(res.filteredOutSponsored, 1);
    assert.equal(res.outOfSearchHeading, '20 programmes à proximité');
    assert.equal(res.announcedResults, 4);
    assert.equal(res.expectedResults, 4);
    // Signature de page inchangée : première fiche AVANT filtrage (ici la carte sponsorisée)
    assert.equal(res.firstCardUrl, 'https://www.selogerneuf.com/program/900001/');
  } finally {
    await browser.close();
  }
});

test('une carte qui parle de « logements à proximité » n’est pas un titre de bloc', { skip: !chromium }, async () => {
  const browser = await chromium.launch();
  try {
    const res = await scanPage(browser, 'https://www.selogerneuf.com/recherche?localities=2', SELOGER_NEUF_NO_NEARBY);
    assert.equal(res.cards.length, 2);
    assert.equal(res.filteredOutNearby, 0);
    assert.equal(res.filteredOutSponsored, 0);
    assert.equal(res.outOfSearchHeading, null);
    assert.equal(res.announcedResults, 2);
  } finally {
    await browser.close();
  }
});

test('hors SeLoger Neuf : bloc « Annonces similaires » écarté, pas de borne de résultats', { skip: !chromium }, async () => {
  const lbcCard = (id, price) => `<li><a href="https://www.leboncoin.fr/ad/ventes_immobilieres/${id}"><p>Appartement 2 pièces 41 m²</p><span>${price}</span></a></li>`;
  const html = `<!doctype html><html><body><main>
    <h1>12 programmes</h1>
    <ul>${lbcCard(2900000001, '199 000 €')}${lbcCard(2900000002, '205 000 €')}</ul>
    <div><span>Annonce sponsorisée</span><ul>${lbcCard(2900000003, '150 000 €')}</ul></div>
    <h2>Annonces similaires</h2>
    <ul>${lbcCard(2900000004, '210 000 €')}</ul>
  </main></body></html>`;
  const browser = await chromium.launch();
  try {
    const res = await scanPage(browser, 'https://www.leboncoin.fr/recherche?category=9', html);
    assert.deepEqual(
      res.cards.map((c) => c.url),
      ['https://www.leboncoin.fr/ad/ventes_immobilieres/2900000001', 'https://www.leboncoin.fr/ad/ventes_immobilieres/2900000002']
    );
    assert.equal(res.filteredOutSponsored, 1);
    assert.equal(res.filteredOutNearby, 1);
    assert.equal(res.expectedResults, null);
  } finally {
    await browser.close();
  }
});
