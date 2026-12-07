// Tests unitaires de la collecte (node --test extension/tests) : chargent content.js dans un bac à sable
// minimal en mode test (__MAXENCE_TEST_EXPORT__) et vérifient les fonctions pures de collecte.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const SOURCE = readFileSync(new URL('../content.js', import.meta.url), 'utf8');

function loadExports(pageUrl = 'https://www.example.org/') {
  const u = new URL(pageUrl);
  const sandbox = {
    URL,
    URLSearchParams,
    console,
    setTimeout,
    clearTimeout,
    __MAXENCE_TEST_EXPORT__: {},
    location: { href: u.href, hostname: u.hostname, pathname: u.pathname, search: u.search },
    document: {
      getElementById: () => null,
      querySelector: () => null,
      querySelectorAll: () => [],
      addEventListener: () => {},
      documentElement: { scrollHeight: 0 },
      body: { innerText: '' },
      title: '',
    },
    addEventListener: () => {},
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(SOURCE, sandbox);
  return sandbox.__MAXENCE_TEST_EXPORT__;
}

const X = loadExports();

test('liens de fiches reconnus (SeLoger Neuf 2026, SeLoger, Leboncoin, Bien\'ici)', () => {
  const ok = [
    'https://www.selogerneuf.com/program/229215497/',
    'https://www.selogerneuf.com/program/229215497/#m=classified_search_results_classified_detail_top_position&rooms=1',
    'https://www.selogerneuf.com/annonces/neuf/programme/montreuil-93100/123456/',
    'https://www.seloger.com/annonces/achat/appartement/montreuil-93/250123456.htm',
    'https://www.seloger.com/annonce/achat/ile-de-france/seine-saint-denis-93/noisy-le-sec-93130/26X2U84VAQT3',
    'https://www.leboncoin.fr/ad/ventes_immobilieres/2899999999',
    'https://www.bienici.com/annonce/vente/montreuil/appartement/2pieces/abc',
  ];
  const ko = [
    'https://www.selogerneuf.com/recherche/?idtypebien=1,2&nb_pieces=2',
    'https://www.selogerneuf.com/program/abc/',
    'https://www.selogerneuf.com/immobilier/achat/immo-montreuil-93/bien-appartement/',
    'https://www.selogerneuf.com/annuaire/promoteur-immobilier/paris-8eme-75/agence/123/',
    'https://www.seloger.com/classified-search?distributionTypes=Buy',
  ];
  for (const href of ok) assert.equal(X.isIndividualListingHref(href), true, href);
  for (const href of ko) assert.equal(X.isIndividualListingHref(href), false, href);
});

test('Logic-Immo Neuf : fiches programme reconnues, liens canoniques et nom du portail', () => {
  // Les deux formes d'identifiant relevées sur le site : numérique et UUID
  const ok = [
    'https://neuf.logic-immo.com/programme-immobilier-villiers-sur-marne-94350-244391225',
    'https://neuf.logic-immo.com/programme-immobilier-villiers-sur-marne-94350-244391225/',
    'https://neuf.logic-immo.com/programme-immobilier-villiers-sur-marne-94350-e21ad50f-97dc-972c-57fd-e1a47c1e437b',
    'https://neuf.logic-immo.com/programme-immobilier-noisy-le-grand-93160-244391225?utm_source=x#lots',
  ];
  const ko = [
    'https://neuf.logic-immo.com/recherche?localites=35401_2&tdb=appartement-maison&budget=0-190000&order=selection',
    'https://neuf.logic-immo.com/habiter/programmes-immobiliers-neuf-villiers-sur-marne-35401_2',
    'https://neuf.logic-immo.com/programme-immobilier-villiers-sur-marne-244391225',
    'https://neuf.logic-immo.com/programme-immobilier-villiers-sur-marne-94350-',
    'https://www.logic-immo.com/programme-immobilier-villiers-sur-marne-94350-244391225',
  ];
  for (const href of ok) assert.equal(X.isIndividualListingHref(href), true, href);
  for (const href of ko) assert.equal(X.isIndividualListingHref(href), false, href);

  assert.equal(
    X.canonicalizeListingUrl('https://neuf.logic-immo.com/programme-immobilier-villiers-sur-marne-94350-244391225?utm_source=x&xtor=y#lots'),
    'https://neuf.logic-immo.com/programme-immobilier-villiers-sur-marne-94350-244391225'
  );
  // Une page de recherche garde ses paramètres (communes, budget)
  assert.match(
    X.canonicalizeListingUrl('https://neuf.logic-immo.com/recherche?localites=35401_2&budget=0-190000'),
    /localites=35401_2/
  );
  assert.equal(X.isKnownPortalHost('neuf.logic-immo.com'), true);

  // Le nom du portail suit le domaine de la page : « Logic-Immo Neuf », pas « Logic-Immo »
  const onLogicNeuf = loadExports('https://neuf.logic-immo.com/programme-immobilier-villiers-sur-marne-94350-244391225');
  assert.equal(onLogicNeuf.detectPortalName(), 'Logic-Immo Neuf');
  const onLogic = loadExports('https://www.logic-immo.com/detail-vente-123.htm');
  assert.equal(onLogic.detectPortalName(), 'Logic-Immo');
});

test('page suivante : paramètre « page » sur les recherches SeLoger Neuf et SeLoger', () => {
  const neuf = 'https://www.selogerneuf.com/recherche/?idtypebien=1,2&nb_pieces=2&idtt=9&tri=selection&placeIds=AD04FR5#m=hp-shortcut';
  const n2 = new URL(X.buildNextPageUrl(neuf, 2));
  assert.equal(n2.searchParams.get('page'), '2');
  assert.equal(n2.searchParams.get('nb_pieces'), '2');
  assert.equal(n2.searchParams.get('idtypebien'), '1,2');
  assert.equal(n2.hash, '');
  assert.equal(n2.searchParams.has('LISTING-LISTpg'), false);
  assert.equal(new URL(X.buildNextPageUrl(n2.toString(), 3)).searchParams.get('page'), '3');

  const seloger =
    'https://www.seloger.com/classified-search?distributionTypes=Buy&estateTypes=Apartment&locations=AD08FR36657,AD08FR31926&numberOfBedroomsMin=1&numberOfRoomsMin=2&priceMax=202000&spaceMin=34&order=DateDesc';
  const s2 = new URL(X.buildNextPageUrl(seloger, 2));
  assert.equal(s2.searchParams.get('page'), '2');
  assert.equal(s2.searchParams.get('numberOfRoomsMin'), '2');
  assert.equal(s2.searchParams.get('locations'), 'AD08FR36657,AD08FR31926');
});

test('pré-filtre T2 sur les cartes de résultats (texte concaténé des cartes)', () => {
  const cases = [
    ['Appartement 2 pièces206 700 €Balcon', 2],
    ['Appartement3 pièces2 chambres65 m²249 000 €', 3],
    ['Studio1 pièce25 m²', 1],
    ['Programme du studio au 5 pièces', 2],
    ['Du 3 au 5 pièces', 3],
    ['Livraison T2 2027 · 45 m² · 230 000 €', null],
    ['Appartement2 pièces1 chambre43 m²', 2],
    ['', null],
  ];
  for (const [text, expected] of cases) assert.equal(X.cardRoomsHint(text), expected, text);
});

// Extrait réduit de `props.initialReduxState.detailsAnnonce.annonce` tel qu'observé sur une fiche /program/{id}/
// (programme sans adresse de rue, bureau de vente du promoteur à Lyon).
const PROGRAM_STATE = {
  props: {
    initialReduxState: {
      detailsAnnonce: {
        annonce: {
          name: 'So Rueil-Malmaison',
          availability: '2026-12-31T00:00:00',
          propertiesAvailability: 'Du 2 pièces au 4 pièces',
          propertyTypes: [
            {
              rooms: 2,
              propertiesByType: [
                { id: 1, rooms: 2, price: 369000, livingArea: 44, usableLivingArea: 45.15 },
                { id: 2, rooms: 2, price: 328000, livingArea: 39 },
              ],
            },
            { rooms: 3, propertiesByType: [{ id: 3, rooms: 3, price: 455000, livingArea: 62 }] },
          ],
          salesOffice: { firstAddress: '1 RUE ABBE BOISARD 69007 LYON FR' },
          nearbyPrograms: [{ name: 'Autre', zipcode: '92500', priceMin: 199000 }],
          ssotGeoData: {
            cityName: 'Rueil-Malmaison',
            address: null,
            postalCode: '92500',
            departmentCode: '92',
            coordinates: { lat: 48.8693, lon: 2.1777 },
            isRandomised: true,
          },
        },
      },
    },
  },
};

test('fiche programme SeLoger Neuf : localisation du programme, lot T2 le moins cher, bureau de vente ignoré', () => {
  const p = X.extractSelogerNeufProgram(PROGRAM_STATE);
  assert.equal(p.postal_code, '92500');
  assert.equal(p.commune, 'Rueil-Malmaison');
  assert.equal(p.street, null);
  assert.equal(p.coord_is_exact, false, 'coordonnées randomisées sans adresse : approximatives');
  assert.equal(p.t2Lots.length, 2);
  assert.deepEqual({ price: p.t2Lots[0].price, surface: p.t2Lots[0].surface_m2 }, { price: 328000, surface: 39 });
  assert.equal(p.delivery, '4e trimestre 2026');
  assert.ok(!JSON.stringify(p).includes('LYON'), 'adresse du bureau de vente jamais reprise');
  assert.match(X.summarizeNeufT2Lots(p.t2Lots), /^2 lots T2 disponibles de 328 000 € à 369 000 € \(39 à 44 m²\)/);
});

test('fiche programme avec adresse et coordonnées réelles : position exacte', () => {
  const state = structuredClone(PROGRAM_STATE);
  state.props.initialReduxState.detailsAnnonce.annonce.ssotGeoData.address = '87 Boulevard de Bellechasse';
  state.props.initialReduxState.detailsAnnonce.annonce.ssotGeoData.isRandomised = false;
  const p = X.extractSelogerNeufProgram(state);
  assert.equal(p.street, '87 Boulevard de Bellechasse');
  assert.equal(p.coord_is_exact, true);
});

test('programme sans lot T2 : aucun lot retenu', () => {
  const state = structuredClone(PROGRAM_STATE);
  state.props.initialReduxState.detailsAnnonce.annonce.propertyTypes =
    state.props.initialReduxState.detailsAnnonce.annonce.propertyTypes.filter((t) => t.rooms !== 2);
  assert.equal(X.extractSelogerNeufProgram(state).t2Lots.length, 0);
  assert.equal(X.extractSelogerNeufProgram({ props: {} }), null);
});

test('collecte par formule neuve : VEFA, TVA 5,5 % et BRS restent séparés, « neuf » les réunit', () => {
  const types = ['ancien', 'neuf_vefa', 'neuf_tva55', 'neuf_brs'];
  const kept = (mode) => types.filter((t) => X.matchesBuyTypeFilter(t, mode));
  assert.deepEqual(kept('neuf_vefa'), ['neuf_vefa']);
  assert.deepEqual(kept('neuf_tva55'), ['neuf_tva55']);
  assert.deepEqual(kept('neuf_brs'), ['neuf_brs']);
  assert.deepEqual(kept('neuf'), ['neuf_vefa', 'neuf_tva55', 'neuf_brs']);
  assert.deepEqual(kept('ancien'), ['ancien']);
  assert.deepEqual(kept('all'), types);
  // Mode combiné de l'application v0.8.1 encore compris
  assert.deepEqual(kept('brs_tva'), ['neuf_tva55', 'neuf_brs']);
  for (const m of ['neuf', 'neuf_vefa', 'neuf_tva55', 'neuf_brs', 'brs_tva']) assert.equal(X.isNeufBuyType(m), true, m);
  for (const m of ['ancien', 'all', '', null]) assert.equal(X.isNeufBuyType(m), false, String(m));
});

test('plafond de prix : chaque bien est comparé au plafond de SA formule', () => {
  const caps = { neuf_vefa: 226780, neuf_tva55: 226598, neuf_brs: 211768 };
  // Lien « tout le neuf » plafonné à 226 780 € : un BRS à 220 000 € dépasse le plafond BRS
  assert.match(X.crawlPriceCapReason('neuf_brs', '220000', caps), /au-delà du plafond BRS/);
  assert.equal(X.crawlPriceCapReason('neuf_brs', '211768', caps), null);
  assert.equal(X.crawlPriceCapReason('neuf_vefa', '220000', caps), null);
  assert.match(X.crawlPriceCapReason('neuf_vefa', '226781', caps), /Neuf VEFA/);
  // Formule non éligible : plafond 0, bien écarté quel que soit son prix
  assert.match(X.crawlPriceCapReason('neuf_tva55', '150000', { neuf_tva55: 0 }), /non éligible/);
  // Ancien : clé ancien_primo
  assert.match(X.crawlPriceCapReason('ancien', '190000', { ancien_primo: 180270 }), /plafond Ancien/);
  // Pas de plafond transmis, formule absente ou prix inconnu : bien gardé (l'application l'évaluera)
  assert.equal(X.crawlPriceCapReason('neuf_brs', '999999', null), null);
  assert.equal(X.crawlPriceCapReason('neuf_brs', '999999', { neuf_vefa: 200000 }), null);
  assert.equal(X.crawlPriceCapReason('neuf_brs', '', caps), null);
  assert.equal(X.crawlPriceCapReason('neuf_brs', 'null', caps), null);
});

test('titres de blocs hors recherche : SeLoger Neuf « 20 programmes à proximité » et variantes', () => {
  for (const t of [
    '20 programmes à proximité',
    '20 programmes à proximité',
    '1 programme à proximité',
    'Programmes à proximité',
    'Ces programmes se trouvent à proximité de votre recherche',
    'Annonces similaires',
    'Programmes similaires',
    'Autres programmes neufs à proximité',
    'Annonces en dehors de votre zone de recherche',
    'Ces annonces pourraient vous intéresser',
    'Vous aimerez aussi',
  ]) {
    assert.equal(X.isOutOfSearchHeadingText(t), true, t);
  }
  for (const t of [
    'Logements à proximité de la gare',
    'Commerces à proximité',
    'Résidence à proximité immédiate du RER A',
    '4 programmes',
    'Inclure les programmes à proximité',
    '',
    `20 programmes à proximité ${'x'.repeat(200)}`,
  ]) {
    assert.equal(X.isOutOfSearchHeadingText(t), false, t);
  }
});

test('libellés sponsorisés et nombre de programmes annoncé', () => {
  for (const t of ['Sponsorisé', ' Sponsorisée ', 'Annonce sponsorisée', 'Programmes sponsorisés', 'Publicité', 'ⓘ Sponsorisé']) {
    assert.equal(X.isSponsorLabelText(t), true, t);
  }
  for (const t of ['OFFRE SPÉCIALE', 'Déjà vu', 'Programme sponsorisé par la ville de Bondy, livraison 2028', 'Partenaire', '']) {
    assert.equal(X.isSponsorLabelText(t), false, t);
  }
  assert.equal(X.parseAnnouncedProgramsText('4 programmes'), 4);
  assert.equal(X.parseAnnouncedProgramsText('4 programmes 10 lots'), 4);
  assert.equal(X.parseAnnouncedProgramsText('4 programmes10 lots'), 4);
  assert.equal(X.parseAnnouncedProgramsText('1 programme neuf'), 1);
  assert.equal(X.parseAnnouncedProgramsText('20 programmes à proximité'), null);
  assert.equal(X.parseAnnouncedProgramsText('Programme neuf : achat immobilier neuf 2 pièces'), null);
});

test('capture automatique coupée dans la fenêtre de collecte (sauf capture forcée)', () => {
  // Fenêtre de collecte : la fiche n'est enregistrée que par la collecte, après ses contrôles
  assert.equal(X.shouldRunPassiveScan(false, true, true), false);
  // Rôle de l'onglet encore inconnu : on n'enregistre pas sans filtre
  assert.equal(X.shouldRunPassiveScan(false, true, null), false);
  assert.equal(X.shouldRunPassiveScan(false, true, false), true);
  assert.equal(X.shouldRunPassiveScan(false, false, false), false);
  // Capture forcée par l'utilisateur depuis le popup
  assert.equal(X.shouldRunPassiveScan(true, false, true), true);
});

test('lots T2 envoyés à l’application : tous, valides, sans doublon, du moins cher au plus cher', () => {
  const lots = X.buildNeufLotsPayload([
    { id: 'B12', rooms: 2, price: 198000, surface_m2: 44.1, floor: '2' },
    { id: 'A03', rooms: 2, price: 176900, surface_m2: 43.9 },
    { id: 'A03', rooms: 2, price: 176900, surface_m2: 43.9 },
    { id: null, rooms: 2, price: 182500.4, surface_m2: 42.555 },
    { id: 'X', rooms: 2, price: 12000, surface_m2: 40 },
    { id: 'Y', rooms: 2, price: 190000, surface_m2: null },
  ]);
  // Tableaux du bac à sable vm : comparés après copie dans ce contexte
  assert.deepEqual(
    JSON.parse(JSON.stringify(lots.map((l) => [l.reference, l.price, l.surface_m2, l.floor]))),
    [
      ['A03', '176900', 43.9, null],
      [null, '182500', 42.56, null],
      ['B12', '198000', 44.1, '2'],
    ]
  );
  assert.equal(X.buildNeufLotsPayload(null).length, 0);
});

test('fiche SeLoger Neuf : le texte des programmes « à proximité » n’entre pas dans la classification', () => {
  const page = [
    'Résidence Les Tilleuls',
    'Appartement 2 pièces 43 m² à partir de 205 000 €',
    'Description du programme : 24 logements neufs, TVA 20 %.',
    'x'.repeat(120),
    '20 programmes à proximité',
    'Cote Parc · BRS · Bail réel solidaire · 155 900 €',
  ].join('\n');
  const kept = X.stripSimilarAdsSections(page);
  assert.ok(kept.includes('Description du programme'));
  assert.ok(!/bail réel solidaire|\bBRS\b/i.test(kept));
  assert.equal(X.detectPropertyType(kept, 'Résidence Les Tilleuls', 'https://www.selogerneuf.com/program/1/', {}, null), 'neuf_vefa');
});

/* ---------- v0.8.6 : Logic-Immo Neuf (fiche programme et page de résultats) ---------- */

const plain = (v) => JSON.parse(JSON.stringify(v));
const lotsOf = (text) => plain(X.parseNeufT2LotsFromText(text)).map((l) => [l.price, l.surface_m2, l.approx]);

test('Logic-Immo Neuf : lots T2 lus sur la fiche, jamais le prix « à partir de » du programme', () => {
  // En-tête du programme (le prix d'appel est celui d'un studio) : aucun lot T2
  assert.deepEqual(lotsOf('Programme Sylva\nDu studio au 4 pièces\nÀ partir de 157 000 €\nLivraison 4e trimestre 2028'), []);
  // Carte sponsorisée « Du 2 pièces au 4 pièces · À partir de 183 000 € » : fourchette, pas un lot
  assert.deepEqual(lotsOf('Du 2 pièces au 4 pièces\nÀ partir de 183 000 €'), []);
  // Lignes de lots : seuls les 2 pièces, du moins cher au plus cher
  assert.deepEqual(
    lotsOf(
      [
        'Lot A12 · 2 pièces · 41,5 m² · 2e étage · 199 000 €',
        'Lot A03 · Studio · 29 m² · RDC · 157 000 €',
        'Lot B21 · 3 pièces · 62 m² · 3e étage · 265 000 €',
        'Lot B04 · 2 pièces · 38,85 m² · 1er étage · 188 700 €',
      ].join('\n')
    ),
    [
      [188700, 38.85, false],
      [199000, 41.5, false],
    ]
  );
  // Vignettes « T2 - 45 m² » puis le prix sur la ligne suivante ; le T3 entre les deux n'est jamais lu
  assert.deepEqual(lotsOf('T2 - 45 m²\n235 700 €\nT3 - 64 m²\n289 000 €\nT2 - 41 m²\n219 000 €'), [
    [219000, 41, false],
    [235700, 45, false],
  ]);
  // Typologie dépliée « de 38 à 45 m² à partir de 188 700 € » : lot approximatif (plus petite surface)
  assert.deepEqual(
    lotsOf('Studio\n1 lot à partir de 157 000 €\n2 pièces\n3 lots de 38 à 45 m² à partir de 188 700 €\n3 pièces\n2 lots à partir de 245 000 €'),
    [[188700, 38, true]]
  );
  // Surface du jardin et frais de notaire ignorés
  assert.deepEqual(lotsOf('2 pièces avec jardin de 60 m² · 42 m² · 205 000 €'), [[205000, 42, false]]);
  assert.deepEqual(lotsOf('2 pièces 40 m² · Frais de notaire réduits : 4 500 € · 210 000 €'), [[210000, 40, false]]);
  // Paragraphe descriptif : pas une ligne de lot
  assert.deepEqual(
    lotsOf(
      'Les 2 pièces offrent un séjour lumineux de 25 m² ouvert sur une terrasse, avec des prestations de qualité et des matériaux durables pensés pour votre confort au quotidien, à partir de 190 000 € dans une résidence intimiste.'
    ),
    []
  );
});

test('Logic-Immo Neuf : le lieu vient de l’URL du programme, jamais de l’adresse du promoteur', () => {
  assert.deepEqual(plain(X.logicImmoLocationFromUrl('https://neuf.logic-immo.com/programme-immobilier-bussy-saint-georges-77600-244391225')), {
    postal_code: '77600',
    commune: 'Bussy-Saint-Georges',
    slug: 'bussy-saint-georges',
  });
  assert.deepEqual(
    plain(X.logicImmoLocationFromUrl('https://neuf.logic-immo.com/programme-immobilier-le-perreux-sur-marne-94170-e21ad50f-97dc-972c-57fd-e1a47c1e437b')),
    { postal_code: '94170', commune: 'Le Perreux-sur-Marne', slug: 'le-perreux-sur-marne' }
  );
  assert.equal(
    X.logicImmoLocationFromUrl('https://neuf.logic-immo.com/programme-immobilier-noisy-le-grand-93160-244391225?utm_source=x#lots').commune,
    'Noisy-le-Grand'
  );
  for (const url of [
    'https://www.selogerneuf.com/program/1/',
    'https://neuf.logic-immo.com/recherche?localites=5251_2',
    'https://neuf.logic-immo.com/programme-immobilier-bussy-saint-georges-244391225',
    'https://www.logic-immo.com/programme-immobilier-bussy-saint-georges-77600-244391225',
  ]) {
    assert.equal(X.logicImmoLocationFromUrl(url), null, url);
  }
});

test('Logic-Immo Neuf : blocs du promoteur retirés (textes relevés sur une fiche)', () => {
  const page = [
    'Programme Sylva',
    'Bussy-Saint-Georges (77600)',
    'ESPACE 2 PROMOTION',
    'Découvrir ce promoteur',
    'Numéro de téléphone',
    'Contacter par mail',
    'À propos de ce programme',
    'Résidence de 40 logements au cœur de Bussy-Saint-Georges.',
    'A propos de Espace 2 promotion',
    'ESPACE 2 PROMOTION',
    '5 Rue Beffroyx 92200 Neuilly-Sur-Seine',
    '92200 NEUILLY-SUR-SEINE',
    'Voir la fiche du promoteur',
    'Vous avez une question à propos de ce programme ?',
    'Poser ma question au promoteur',
    'Planning de livraison, rendez-vous en point de vente…',
    'Proposé par',
    'IMMOBLEU PROMOTION ILE DE FRANCE',
    'Fin',
  ].join('\n');
  const kept = X.stripLogicImmoPromoterBlocks(page);
  assert.doesNotMatch(kept, /92200|Neuilly|ESPACE 2|IMMOBLEU|Beffroyx|Planning de livraison/i);
  // La description du programme et sa commune restent
  assert.match(kept, /À propos de ce programme\nRésidence de 40 logements au cœur de Bussy-Saint-Georges\./);
  assert.match(kept, /Bussy-Saint-Georges \(77600\)/);
  assert.match(kept, /Vous avez une question à propos de ce programme \?/);
});

test('Logic-Immo Neuf : nom du programme lu dans « Programme Sylva »', () => {
  assert.equal(X.cleanProgrammeName('Programme Sylva'), 'Sylva');
  assert.equal(X.cleanProgrammeName('Programme immobilier neuf Villas Sohana à Noisy-le-Grand'), 'Villas Sohana');
  assert.equal(X.cleanProgrammeName('Sylva - Logic-Immo Neuf'), 'Sylva');
  assert.equal(X.cleanProgrammeName('Villas Sohana'), 'Villas Sohana');
  for (const t of ['Programme neuf à Villiers-sur-Marne', 'Programme immobilier', 'Appartement 2 pièces', '']) {
    assert.equal(X.cleanProgrammeName(t), null, t);
  }
});

test('Logic-Immo Neuf : bandeau « Sponsorisé - Proche de … », page « Aucun résultat » et « 7 programmes »', () => {
  for (const t of [
    'Sponsorisé - Proche de BUSSY SAINT GEORGES',
    'ⓘ Sponsorisé - Proche de BUSSY SAINT GEORGES',
    'Sponsorisé – À proximité de Torcy',
    'Sponsorisée · Près de Noisiel',
  ]) {
    assert.equal(X.isSponsorNearText(t), true, t);
  }
  for (const t of ['Proche de BUSSY SAINT GEORGES', 'Résidence proche de la gare', 'Sponsorisé', '']) {
    assert.equal(X.isSponsorNearText(t), false, t);
  }
  for (const t of [
    'Aucun résultat, découvrez les programmes proches de votre recherche',
    // <br> entre les deux parties : textContent sans espace
    'Aucun résultatdécouvrez les programmes proches de votre recherche',
    'Aucun résultat. Découvrez les programmes neufs proches de votre recherche',
    'Découvrez les programmes proches de votre recherche',
    'Programmes proches de votre recherche',
  ]) {
    assert.equal(X.isOutOfSearchHeadingText(t), true, t);
  }
  for (const t of ['Résidence proche de votre recherche de calme', 'Proche de BUSSY SAINT GEORGES', '7 programmes', 'Programme immobilier']) {
    assert.equal(X.isOutOfSearchHeadingText(t), false, t);
  }
  // « Aucun résultat » seul : titre de page vide (pris en compte seulement s'il est affiché)
  for (const t of ['Aucun résultat', 'Aucun programme ne correspond à votre recherche', 'Aucun résultat trouvé']) {
    assert.equal(X.isNoResultHeadingText(t), true, t);
  }
  for (const t of ['Aucun résultat pour ce filtre de prix, mais 3 programmes à 5 km', 'Aucun frais de notaire', '']) {
    assert.equal(X.isNoResultHeadingText(t), false, t);
  }
  assert.equal(X.parseAnnouncedProgramsText('7 programmes'), 7);
  assert.equal(X.parseAnnouncedProgramsText('0 programme'), 0);
  assert.equal(X.parseAnnouncedProgramsText('7 programmesProgramme immobilier'), null);
});

// background.js : chargé dans un bac à sable avec une API chrome inerte (seules ses fonctions pures sont testées)
function loadBackground() {
  const inert = new Proxy(function () {}, {
    get: (_t, prop) => (prop === 'then' ? undefined : inert),
    apply: () => Promise.resolve({}),
  });
  const sandbox = { URL, URLSearchParams, console, setTimeout, clearTimeout, chrome: inert, fetch: async () => ({ ok: false }) };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(new URL('../background.js', import.meta.url), 'utf8'), sandbox);
  return sandbox;
}

test('collecte : le nombre annoncé limite les cartes, son absence ne les vide jamais', () => {
  const B = loadBackground();
  const cards = [{ url: 'a' }, { url: 'b' }, { url: 'c' }];
  // Sans nombre annoncé (SeLoger Ancien, Bien'ici…) : toutes les cartes restent (Number(null) vaut 0)
  for (const none of [null, undefined, '', 'abc', -1, 2.5]) {
    const r = B.capCardsToAnnouncedCount(cards, none, new Set());
    assert.equal(r.cards.length, 3, String(none));
    assert.equal(r.expected, null, String(none));
    assert.equal(r.extra, 0);
  }
  // « 7 programmes » sur deux pages : 5 déjà vus, 3 nouveaux → 2 gardés, 1 en trop
  const seen = new Set(['p1', 'p2', 'p3', 'p4', 'p5']);
  const r = B.capCardsToAnnouncedCount([{ url: 'p5' }, { url: 'p6' }, { url: 'p7' }, { url: 'p8' }], 7, seen);
  assert.deepEqual(r.cards.map((c) => c.url), ['p5', 'p6', 'p7']);
  assert.equal(r.extra, 1);
  assert.equal(r.expected, 7);
  // « 0 programme » : aucune carte de la recherche
  assert.equal(B.capCardsToAnnouncedCount(cards, 0, new Set()).cards.length, 0);
  // Programmes annoncés mais jamais atteints : signalé en fin de collecte
  assert.equal(B.describeAnnouncedShortfall({ announcedResults: null, searchCardUrls: new Set(['a']) }), '');
  assert.equal(B.describeAnnouncedShortfall({ announcedResults: 2, searchCardUrls: new Set(['a', 'b']) }), '');
  assert.equal(
    B.describeAnnouncedShortfall({ announcedResults: 7, searchCardUrls: new Set(['a', 'b', 'c', 'd', 'e']) }),
    ' · le portail annonçait 7 programmes, 2 non atteints (pages suivantes non parcourues)'
  );
});

/* ---------- Collecte interrompue (service worker MV3 arrêté en pleine collecte) ---------- */

/** background.js avec un stockage local réel (en mémoire), un fetch et des onglets simulés. */
function loadBackgroundWith({
  fetchImpl,
  tabsQuery = async () => [],
  sendMessage = async () => ({ ok: true }),
  windowsCreate = null,
  manifest = { version: '0.0.0-test' },
}) {
  const store = {};
  const inert = new Proxy(function () {}, {
    get: (_t, prop) => (prop === 'then' ? undefined : inert),
    apply: () => Promise.resolve({}),
  });
  const local = {
    get: async (keys) => {
      if (keys === null || keys === undefined) return { ...store };
      const list = Array.isArray(keys) ? keys : [keys];
      return Object.fromEntries(list.filter((k) => k in store).map((k) => [k, store[k]]));
    },
    set: async (items) => {
      Object.assign(store, items);
    },
    remove: async (keys) => {
      for (const k of [].concat(keys)) delete store[k];
    },
  };
  const area = (overrides) => new Proxy({}, { get: (_t, p) => (p in overrides ? overrides[p] : inert) });
  const chrome = area({
    storage: area({ local }),
    runtime: area({ getManifest: () => manifest }),
    tabs: area({ query: tabsQuery, sendMessage }),
    ...(windowsCreate ? { windows: area({ create: windowsCreate }) } : {}),
  });
  const sandbox = { URL, URLSearchParams, console, setTimeout, clearTimeout, chrome, fetch: fetchImpl };
  sandbox.globalThis = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(readFileSync(new URL('../background.js', import.meta.url), 'utf8'), sandbox);
  return { B: sandbox, store, run: (code) => vm.runInContext(code, sandbox) };
}

const jsonResponse = (status, body) => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test('collecte interrompue : une trace sans collecte vivante est close dans l’application, le bandeau prévenu', async () => {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method || 'GET', body: init.body });
    if (init.method === 'POST') return jsonResponse(200, { id: 'j1', status: 'error', captured_count: 3 });
    return jsonResponse(200, { job: { id: 'j1', status: 'running', captured_count: 3 } });
  };
  const huds = [];
  const { B, store } = loadBackgroundWith({
    fetchImpl,
    tabsQuery: async ({ windowId }) =>
      windowId === 7
        ? [
            { id: 70, url: 'https://www.selogerneuf.com/recherche?localities=1' },
            { id: 71, url: 'chrome://newtab/' },
          ]
        : [],
    sendMessage: async (tabId, msg) => {
      huds.push({ tabId, msg });
      return { ok: true };
    },
  });
  await B.recoverInterruptedCrawls(); // démarrage : aucune trace
  assert.equal(calls.length, 0);

  store['crawlRecord:j1'] = { base: 'http://127.0.0.1:8787/', windowId: 7, startedAt: Date.now() - 60_000 };
  await B.recoverInterruptedCrawls();
  assert.deepEqual(
    calls.map((c) => `${c.method} ${c.url}`),
    ['GET http://127.0.0.1:8787/api/crawl/j1', 'POST http://127.0.0.1:8787/api/crawl/j1/status']
  );
  const body = JSON.parse(calls[1].body);
  assert.equal(body.status, 'error');
  assert.match(body.current_action, /^Collecte interrompue/);
  assert.equal('crawlRecord:j1' in store, false, 'trace effacée');
  // Seuls les onglets de portail de la fenêtre de collecte reçoivent le bandeau
  assert.deepEqual(huds.map((h) => h.tabId), [70]);
  assert.equal(huds[0].msg.type, 'CRAWL_HUD_UPDATE');
  assert.equal(huds[0].msg.hud.status, 'error');
  assert.equal(huds[0].msg.hud.captured_count, 3);
});

test('collecte interrompue : chaque réponse de l’application décide si la trace est gardée', async () => {
  const fresh = () => ({ base: 'http://127.0.0.1:8787', windowId: 7, startedAt: Date.now() - 5_000 });
  const cases = [
    // [cas, réponse du GET, trace gardée ?, POST attendu ?, bandeau ?]
    ['déjà arrêtée depuis l’application', () => jsonResponse(200, { job: { status: 'stopped' } }), false, false, false],
    ['déjà terminée', () => jsonResponse(200, { job: { status: 'completed' } }), false, false, false],
    ['en pause (captcha) au moment de l’arrêt', () => jsonResponse(200, { job: { status: 'paused_captcha' } }), false, true, true],
    ['application redémarrée (404)', () => jsonResponse(404, null), false, false, true],
    ['extension refusée par l’application (426)', () => jsonResponse(426, null), false, false, true],
    ['erreur de l’application (500) : nouvel essai', () => jsonResponse(500, null), true, false, true],
    [
      'application fermée : nouvel essai au prochain réveil',
      () => {
        throw new TypeError('Failed to fetch');
      },
      true,
      false,
      true,
    ],
  ];
  for (const [label, getResponse, kept, expectPost, expectHud] of cases) {
    const methods = [];
    let hudCount = 0;
    const { B, store } = loadBackgroundWith({
      fetchImpl: async (_url, init = {}) => {
        methods.push(init.method || 'GET');
        if (init.method === 'POST') return jsonResponse(200, { status: 'error' });
        return getResponse();
      },
      tabsQuery: async () => [{ id: 1, url: 'https://www.seloger.com/list.htm' }],
      sendMessage: async () => {
        hudCount += 1;
        return { ok: true };
      },
    });
    store['crawlRecord:j2'] = fresh();
    await B.recoverInterruptedCrawls();
    assert.equal('crawlRecord:j2' in store, kept, `${label} : trace`);
    assert.equal(methods.includes('POST'), expectPost, `${label} : clôture`);
    assert.equal(hudCount > 0, expectHud, `${label} : bandeau`);
  }
});

test('collecte interrompue : trace trop ancienne oubliée, collecte vivante jamais touchée', async () => {
  let fetches = 0;
  const { B, store, run } = loadBackgroundWith({
    fetchImpl: async () => {
      fetches += 1;
      return jsonResponse(200, { job: { status: 'running' } });
    },
  });
  // Plus de 24 h : l'application a redémarré depuis (collectes en mémoire), rien à clore
  store['crawlRecord:old'] = { base: 'http://127.0.0.1:8787', windowId: 3, startedAt: Date.now() - 25 * 3600_000 };
  store['crawlRecord:garbage'] = 'pas un objet';
  // Collecte démarrée par ce service worker (message de lancement reçu au réveil) : bien vivante
  store['crawlRecord:live'] = { base: 'http://127.0.0.1:8787', windowId: 4, startedAt: Date.now() };
  run("activeCrawl = { job: { id: 'live' } };");
  store.enabled = true; // clé ordinaire, ignorée
  await B.recoverInterruptedCrawls();
  assert.equal(fetches, 0);
  assert.deepEqual(Object.keys(store).sort(), ['crawlRecord:live', 'enabled']);
});

/* ---------- Démarrage d'une collecte : ce que l'extension accepte d'ouvrir ---------- */

test('démarrage de collecte : seul un portail reconnu en HTTPS est ouvert, le moteur local seul est appairé', async () => {
  const manifest = JSON.parse(readFileSync(new URL('../manifest.json', import.meta.url), 'utf8'));
  const essai = async ({ endpoint = 'http://127.0.0.1:8787', jobUrl, token = 'jeton-page' }) => {
    const fetched = [];
    const windows = [];
    const { B, store } = loadBackgroundWith({
      manifest,
      fetchImpl: async (url) => {
        fetched.push(url);
        return jsonResponse(200, { job: { id: 'j1', url: jobUrl, status: 'running' }, local_token: token, known_urls: [] });
      },
      windowsCreate: async (opts) => {
        windows.push(opts.url);
        return { id: 9, tabs: [] }; // pas d'onglet : la collecte s'arrête juste après l'ouverture
      },
    });
    const erreur = await B.startCrawlJob('j1', endpoint, null, token).then(() => null, (e) => e.message);
    return { fetched, windows, store, erreur };
  };

  // Portail reconnu (manifest) en HTTPS : la fenêtre de collecte s'ouvre
  const ok = await essai({ jobUrl: 'https://www.selogerneuf.com/recherche?localities=1&nb_pieces=2' });
  assert.deepEqual(ok.windows, ['https://www.selogerneuf.com/recherche?localities=1&nb_pieces=2']);
  assert.equal(ok.store.endpoint, 'http://127.0.0.1:8787');
  assert.equal(ok.store.localToken, 'jeton-page');

  // Adresse renvoyée hors portail reconnu : rien n'est ouvert, l'appairage existant n'est pas modifié
  for (const jobUrl of [
    'https://exemple-hameconnage.test/connexion',
    'http://www.seloger.com/annonces/achat/appartement/1.htm',
    'https://www.seloger.com.exemple.test/annonces/',
    'https://user:mdp@www.seloger.com/annonces/',
    'javascript:alert(1)',
    'file:///C:/Users/',
    'chrome://settings/',
    '',
    undefined,
  ]) {
    const r = await essai({ jobUrl });
    assert.deepEqual(r.windows, [], String(jobUrl));
    assert.ok(r.erreur, `refus attendu pour ${jobUrl}`);
    assert.equal('endpoint' in r.store, false, `appairage inchangé pour ${jobUrl}`);
    assert.equal('localToken' in r.store, false, `jeton inchangé pour ${jobUrl}`);
  }

  // Moteur qui n'est pas l'application locale : aucune requête, aucun appairage
  for (const endpoint of ['https://exemple.test', 'http://192.168.1.10:8787', 'http://127.0.0.1.exemple.test:8787', 'file:///tmp']) {
    const r = await essai({ endpoint, jobUrl: 'https://www.selogerneuf.com/recherche?localities=1' });
    assert.deepEqual(r.fetched, [], endpoint);
    assert.deepEqual(r.windows, [], endpoint);
    assert.ok(r.erreur, `refus attendu pour ${endpoint}`);
    assert.equal('endpoint' in r.store, false, endpoint);
  }
});
