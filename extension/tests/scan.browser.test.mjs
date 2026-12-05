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

// Fiche programme SeLoger Neuf (structure __NEXT_DATA__ observée : detailsAnnonce.annonce, lots par typologie).
const TRIANON_URL = 'https://www.selogerneuf.com/annonces/neuf/programme/villiers-sur-marne-94/244391225/';
const TRIANON_NEXT_DATA = {
  props: {
    initialReduxState: {
      detailsAnnonce: {
        annonce: {
          name: 'LE TRIANON',
          availability: '2027-10-01',
          ssotGeoData: {
            postalCode: '94350',
            cityName: 'Villiers-sur-Marne',
            address: '12 rue de la Gare',
            coordinates: { lat: 48.8261, lon: 2.5447 },
            isRandomised: false,
          },
          propertyTypes: [
            {
              rooms: 2,
              propertiesByType: [
                { id: 'B12', rooms: 2, price: 214000, livingArea: 44.1 },
                { id: 'A03', rooms: 2, price: 199000, livingArea: 41.2 },
              ],
            },
            { rooms: 3, propertiesByType: [{ id: 'C01', rooms: 3, price: 265000, livingArea: 62 }] },
          ],
        },
      },
    },
  },
};
const TRIANON_HTML = `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<title>LE TRIANON - Programme neuf Villiers-sur-Marne - SeLoger Neuf</title>
<script id="__NEXT_DATA__" type="application/json">${JSON.stringify(TRIANON_NEXT_DATA)}</script></head>
<body><main><h1>LE TRIANON</h1>
<p>Programme neuf de 32 logements du studio au 4 pièces, livraison au 4e trimestre 2027. Éligible PTZ.</p>
<p>Appartement 2 pièces de 41,2 m² à partir de 199 000 €.</p></main></body></html>`;

test('SeLoger Neuf : la fiche programme envoie le nom du programme et ses lots T2', { skip: !chromium }, async () => {
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.route('**/*', (route) =>
      route.request().url() === TRIANON_URL
        ? route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: TRIANON_HTML })
        : route.fulfill({ status: 204, body: '' })
    );
    await page.goto(TRIANON_URL);
    await page.evaluate(() => {
      window.__MAXENCE_TEST_EXPORT__ = {};
    });
    await page.addScriptTag({ content: SOURCE });
    const p = await page.evaluate(() => window.__MAXENCE_TEST_EXPORT__.extractListingFromPage(true));
    assert.ok(p, 'fiche extraite');
    assert.equal(p.program_name, 'LE TRIANON');
    assert.match(p.title, /^LE TRIANON — T2 41\.2 m² · Villiers-sur-Marne$/);
    assert.equal(String(p.price), '199000', 'le prix (décimal en texte) est celui du lot le moins cher');
    assert.equal(p.postal_code, '94350');
    assert.deepEqual(
      p.lots.map((l) => [l.reference, Number(l.price), l.surface_m2]),
      [
        ['A03', 199000, 41.2],
        ['B12', 214000, 44.1],
      ]
    );
  } finally {
    await browser.close();
  }
});

/* ---------- v0.8.6 : Logic-Immo Neuf ---------- */

const LOGIC_SEARCH_URL =
  'https://neuf.logic-immo.com/recherche?localites=5251_2,33052_2&tdb=appartement-maison&budget=0-190000&nbRooms=2&order=selection';
const logicHref = (slug, cp, id) => `https://neuf.logic-immo.com/programme-immobilier-${slug}-${cp}-${id}`;

// Carte de résultats telle que relevée : nom, commune (CP), « Du 2 pièces au 4 pièces », « À partir de … », promoteur.
const logicCard = (slug, cp, id, name, commune, rooms, price, banner = '') => `
  <li class="result">
    <div class="card">
      ${banner}
      <a href="${logicHref(slug, cp, id)}"><img alt="" /></a>
      <span class="badge">Travaux en cours</span>
      <a href="${logicHref(slug, cp, id)}"><h3>${name}</h3></a>
      <p>${commune}</p>
      <p>${rooms}</p>
      <p><span>À partir de</span> <strong class="price">${price}</strong></p>
      <p>Proposé par</p><p>IMMOBLEU PROMOTION ILE DE FRANCE</p>
    </div>
  </li>`;

// Résultats : « 7 programmes », 2 cartes sponsorisées (bandeau DANS la carte, en deux nœuds ; bandeau AVANT la carte,
// en un seul nœud), un programme sans T2 et 2 programmes de la recherche.
const LOGIC_RESULTS = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Programmes neufs</title></head><body>
  <header><nav><a href="https://neuf.logic-immo.com/">Logic-Immo Neuf</a></nav>
    <form><input placeholder="Ville" /><ul class="autocomplete" style="display:none"><li>Aucun résultat</li></ul></form></header>
  <main>
    <div class="results-head">
      <h1><span>7 programmes</span></h1>
      <p>Programme immobilier</p>
      <div>Trier par <button>Préférences</button></div>
    </div>
    <div class="empty-template" style="display:none"><h2>Aucun résultat</h2></div>
    <ul class="results">
      ${logicCard('roissy-en-brie', '77680', 900001, 'VILLA HARMONIA', 'ROISSY EN BRIE (77680)', 'Du 2 pièces au 4 pièces', '183 000 €',
        '<div class="sponsor"><span>ⓘ</span> <strong>Sponsorisé</strong> - Proche de BUSSY SAINT GEORGES</div>')}
      ${logicCard('bussy-saint-georges', '77600', 100001, 'Sylva', 'BUSSY SAINT GEORGES (77600)', 'Du studio au 4 pièces', '157 000 €')}
      <li class="result sponsor-banner"><div>ⓘ Sponsorisé - Proche de TORCY</div></li>
      ${logicCard('noisiel', '77186', 900002, 'LES BERGES', 'NOISIEL (77186)', 'Du 2 pièces au 3 pièces', '179 000 €')}
      ${logicCard('torcy', '77200', 100002, 'Cœur de Torcy', 'TORCY (77200)', 'Du 3 pièces au 5 pièces', '262 000 €')}
      ${logicCard('torcy', '77200', 100003, 'Les Terrasses', 'TORCY (77200)', '2 pièces', '189 000 €')}
    </ul>
  </main>
</body></html>`;

test('Logic-Immo Neuf : cartes sponsorisées ignorées, « 7 programmes » relevé, filtre 2 pièces', { skip: !chromium }, async () => {
  const browser = await chromium.launch();
  try {
    const res = await scanPage(browser, LOGIC_SEARCH_URL, LOGIC_RESULTS);
    assert.deepEqual(
      res.cards.map((c) => c.url),
      [logicHref('bussy-saint-georges', '77600', 100001), logicHref('torcy', '77200', 100003)]
    );
    // Bandeau dans la carte (Roissy-en-Brie) et bandeau posé avant la carte (Noisiel)
    assert.equal(res.filteredOutSponsored, 2);
    // « Du 3 pièces au 5 pièces » : aucun T2
    assert.equal(res.filteredOutRooms, 1);
    // « Aucun résultat » masqué (menu de saisie, modèle de page vide) : pas une limite des résultats
    assert.equal(res.filteredOutNearby, 0);
    assert.equal(res.outOfSearchHeading, null);
    assert.equal(res.announcedResults, 7);
    assert.equal(res.expectedResults, 7);
    // Pas de paramètre de page deviné pour Logic-Immo
    assert.equal(res.nextPageHref, null);
  } finally {
    await browser.close();
  }
});

for (const [label, heading] of [
  ['titre en une ligne', '<h1>Aucun résultat, découvrez les programmes proches de votre recherche</h1>'],
  ['titre coupé par <br>', '<h1>Aucun résultat<br>découvrez les programmes proches de votre recherche</h1>'],
  ['titre et sous-titre séparés', '<h1>Aucun résultat</h1><p>Découvrez les programmes proches de votre recherche</p>'],
]) {
  test(`Logic-Immo Neuf : page « Aucun résultat » (${label}), programmes proches jamais collectés`, { skip: !chromium }, async () => {
    const html = `<!doctype html><html lang="fr"><head><meta charset="utf-8"></head><body><main>
      <div class="results-head">${heading}</div>
      <ul>
        ${logicCard('ormesson-sur-marne', '94490', 200001, 'Les Jardins d’Olga', 'ORMESSON SUR MARNE (94490)', '2 pièces', '185 000 €')}
        ${logicCard('chennevieres-sur-marne', '94430', 200002, 'Le Clos', 'CHENNEVIERES SUR MARNE (94430)', 'Du 2 pièces au 4 pièces', '199 000 €')}
      </ul>
    </main></body></html>`;
    const browser = await chromium.launch();
    try {
      const res = await scanPage(browser, LOGIC_SEARCH_URL, html);
      assert.deepEqual(res.cards, []);
      assert.equal(res.filteredOutNearby, 2);
      assert.match(res.outOfSearchHeading, /^Aucun résultat/);
    } finally {
      await browser.close();
    }
  });
}

// Fiche programme Logic-Immo Neuf : prix d'appel d'un studio, lots par typologie, bloc du promoteur (siège à
// Neuilly-sur-Seine), données structurées du promoteur, carte d'un autre programme.
const SYLVA_URL = 'https://neuf.logic-immo.com/programme-immobilier-bussy-saint-georges-77600-244391225';
const sylvaHtml = (lotsBlock) => `<!doctype html><html lang="fr"><head><meta charset="utf-8">
<title>Programme Sylva à Bussy-Saint-Georges - Logic-Immo Neuf</title>
<meta property="og:title" content="Programme Sylva" />
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'Organization',
  name: 'ESPACE 2 PROMOTION',
  address: { '@type': 'PostalAddress', streetAddress: '5 Rue Beffroyx', postalCode: '92200', addressLocality: 'Neuilly-Sur-Seine' },
})}</script>
<script type="application/ld+json">${JSON.stringify({
  '@context': 'https://schema.org',
  '@type': 'Residence',
  name: 'Sylva',
  address: { '@type': 'PostalAddress', postalCode: '35136', addressLocality: 'Saint-Jacques-de-la-Lande' },
  geo: { '@type': 'GeoCoordinates', latitude: 48.06, longitude: -1.72 },
})}</script></head>
<body><main>
  <h1>Programme Sylva</h1>
  <p>Bussy-Saint-Georges (77600)</p>
  <p>Neuf · VEFA · Livraison 4e trimestre 2028</p>
  <p>Du studio au 4 pièces</p><p>À partir de 157 000 €</p>
  ${lotsBlock}
  <section><h2>À propos de ce programme</h2><p>Résidence de 40 logements au cœur de Bussy-Saint-Georges, à 8 minutes du RER A.</p></section>
  <section class="promoter">
    <p>ESPACE 2 PROMOTION</p><p>Découvrir ce promoteur</p>
    <button>Numéro de téléphone</button><button>Contacter par mail</button>
  </section>
  <section>
    <h2>A propos de Espace 2 promotion</h2>
    <p>ESPACE 2 PROMOTION</p>
    <p>5 Rue Beffroyx 92200 Neuilly-Sur-Seine</p>
    <p>92200 NEUILLY-SUR-SEINE</p>
    <a href="https://neuf.logic-immo.com/promoteur-espace-2-promotion">Voir la fiche du promoteur</a>
  </section>
  <section>
    <p>Vous avez une question à propos de ce programme ?</p>
    <p>Poser ma question au promoteur</p>
    <p>Planning de livraison, rendez-vous en point de vente…</p>
  </section>
  <section class="nearby">
    <h2>Ces programmes peuvent vous intéresser</h2>
    <div class="card">
      <a href="${logicHref('torcy', '77200', 555555)}"><h3>Les Hauts de Torcy</h3></a>
      <p>2 pièces · 36 m² · 149 000 €</p>
      <p>Proposé par</p><p>AUTRE PROMOTEUR</p>
    </div>
  </section>
</main></body></html>`;

const SYLVA_LOTS_VISIBLE = `<section class="lots"><h2>Lots disponibles</h2>
  <table>
    <tr><td>Studio</td><td>29 m²</td><td>RDC</td><td>157 000 €</td></tr>
    <tr><td>2 pièces</td><td>38,85 m²</td><td>1er étage</td><td>188 700 €</td></tr>
    <tr><td>2 pièces</td><td>43,2 m²</td><td>3e étage</td><td>204 500 €</td></tr>
    <tr><td>3 pièces</td><td>61 m²</td><td>2e étage</td><td>259 000 €</td></tr>
  </table></section>`;

// Même fiche, lots dans un accordéon replié : seul le résumé de typologie est affiché
const SYLVA_LOTS_COLLAPSED = `<section class="lots"><h2>Lots disponibles</h2>
  <details><summary>Studio · 1 lot</summary><div><span>Studio</span> <span>29 m²</span> <span>157 000 €</span></div></details>
  <details><summary>2 pièces · 2 lots</summary><div class="rows">
    <div><span>2 pièces</span> <span>38,85 m²</span> <span>1er étage</span> <span>188 700 €</span></div>
    <div><span>2 pièces</span> <span>43,2 m²</span> <span>3e étage</span> <span>204 500 €</span></div>
  </div></details>
  <details><summary>3 pièces · 1 lot</summary><div><span>3 pièces</span> <span>61 m²</span> <span>259 000 €</span></div></details>
</section>`;

async function extractProgrammePage(browser, url, html) {
  const page = await browser.newPage();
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
  const p = await page.evaluate(() => window.__MAXENCE_TEST_EXPORT__.extractListingFromPage(true));
  await page.close();
  return p;
}

for (const [label, lotsBlock] of [
  ['lots affichés', SYLVA_LOTS_VISIBLE],
  ['lots repliés', SYLVA_LOTS_COLLAPSED],
]) {
  test(`Logic-Immo Neuf : fiche Sylva (${label}) — lieu du programme, lot T2 le moins cher, promoteur ignoré`, { skip: !chromium }, async () => {
    const browser = await chromium.launch();
    try {
      const p = await extractProgrammePage(browser, SYLVA_URL, sylvaHtml(lotsBlock));
      assert.ok(p, 'fiche extraite');
      assert.equal(p.source_portal, 'Logic-Immo Neuf');
      // Lieu lu dans l'URL : ni le siège du promoteur (92200), ni le code postal des données structurées (35136)
      assert.equal(p.postal_code, '77600');
      assert.equal(p.commune, 'Bussy-Saint-Georges');
      assert.ok(!p.raw_address, 'aucune adresse : celle de la page est celle du promoteur');
      assert.equal(p.coord, null);
      assert.equal(p.program_name, 'Sylva');
      assert.equal(p.property_type === 'ancien', false);
      // Lot T2 le moins cher, jamais le studio « à partir de 157 000 € » ni la carte de Torcy (149 000 €)
      assert.equal(String(p.price), '188700');
      assert.equal(p.surface_m2, 38.85);
      assert.equal(p.rooms, 2);
      assert.match(p.title, /^Sylva — T2 38\.85 m² · Bussy-Saint-Georges$/);
      assert.deepEqual(
        p.lots.map((l) => [Number(l.price), l.surface_m2]),
        [
          [188700, 38.85],
          [204500, 43.2],
        ]
      );
      assert.doesNotMatch(String(p.description || ''), /Neuilly|92200|AUTRE PROMOTEUR|Hauts de Torcy/i);
    } finally {
      await browser.close();
    }
  });
}

test('Logic-Immo Neuf : fiche sans lot T2 lisible → aucune capture', { skip: !chromium }, async () => {
  const browser = await chromium.launch();
  try {
    const p = await extractProgrammePage(browser, SYLVA_URL, sylvaHtml('<p>Du studio au 4 pièces · 12 lots disponibles</p>'));
    assert.equal(p, null);
  } finally {
    await browser.close();
  }
});
