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
