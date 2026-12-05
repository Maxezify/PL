// Tests des plafonds de prix de l'onglet Recherche : node --test scripts/tests/search.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const S = require('../../ui/search.js');
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/search-envelopes.json', import.meta.url), 'utf8'));
const ENVS = FIXTURE.envelopes;
const byKind = (envs, kind) => envs.find((e) => e.kind === kind);
const withEnv = (kind, over) => ENVS.map((e) => (e.kind === kind ? { ...e, ...over } : e));

const RFR_KO = 'RFR N-2 (90 000 €) au-dessus du plafond Zone A 2026 (58 057 €).';
const noTvaNoBrs = () =>
  ENVS.map((e) =>
    e.kind === 'neuf_tva55' || e.kind === 'neuf_brs' ? { ...e, eligible: false, ineligibility_reason: RFR_KO } : e
  );

test('chaque formule a son propre plafond : enveloppe × (1 + négo), arrondi à l’euro', () => {
  for (const nego of [0, 5, 8]) {
    const b = S.computeSearchBudget(ENVS, 'all', nego);
    for (const kind of ['ancien_primo', 'neuf_vefa', 'neuf_tva55', 'neuf_brs']) {
      const env = byKind(ENVS, kind);
      assert.equal(b.formulas[kind].base, env.max_purchase_price, kind);
      assert.equal(b.formulas[kind].ceiling, Math.round(env.max_purchase_price * (1 + nego / 100)), `${kind} ${nego} %`);
    }
  }
  const b = S.computeSearchBudget(ENVS, 'all', 5);
  // Profil de référence : le BRS (redevance foncière dans l'effort mensuel) a un plafond plus bas que la VEFA
  assert.ok(b.formulas.neuf_brs.ceiling < b.formulas.neuf_vefa.ceiling);
  assert.notEqual(b.formulas.neuf_tva55.ceiling, b.formulas.neuf_vefa.ceiling);
  // 0 % = strict : le plafond est l'enveloppe elle-même
  assert.equal(S.computeSearchBudget(ENVS, 'neuf_vefa', 0).maxPrice, 215982);
});

test('BRS, TVA 5,5 % et VEFA : la recherche prend le plafond de la formule choisie (régression v0.8.1)', () => {
  const brs = S.computeSearchBudget(ENVS, 'neuf_brs', 5);
  assert.equal(brs.maxPrice, Math.round(201683.63 * 1.05));
  assert.equal(brs.neufMaxPrice, brs.maxPrice);
  assert.equal(brs.envelopeLabel, S.SEARCH_FORMULAS.neuf_brs.label);
  assert.equal(brs.buyType, 'neuf_brs');
  assert.deepEqual(brs.priceCaps, { neuf_brs: brs.maxPrice });

  const tva = S.computeSearchBudget(ENVS, 'neuf_tva55', 5);
  assert.equal(tva.maxPrice, Math.round(215807.85 * 1.05));
  assert.equal(tva.buyType, 'neuf_tva55');

  const vefa = S.computeSearchBudget(ENVS, 'neuf_vefa', 5);
  assert.equal(vefa.maxPrice, Math.round(215981.71 * 1.05));
  assert.equal(vefa.buyType, 'neuf_vefa');

  // v0.8.1 : « TVA 5,5 % / BRS » affichait max(TVA, BRS) = plafond TVA, identique au VEFA arrondi
  assert.notEqual(brs.maxPrice, tva.maxPrice);
  assert.notEqual(brs.maxPrice, vefa.maxPrice);
});

test('formule non éligible : recherche bloquée, jamais de repli sur le plafond VEFA', () => {
  const envs = noTvaNoBrs();
  for (const mode of ['neuf_tva55', 'neuf_brs']) {
    const b = S.computeSearchBudget(envs, mode, 5);
    assert.equal(b.blocked, true, mode);
    assert.equal(b.maxPrice, 0, mode);
    assert.equal(b.neufMaxPrice, 0, mode);
    assert.match(b.blockedReason, /RFR N-2/);
    assert.deepEqual(Object.values(b.priceCaps), [0]);
  }
  // Tout le neuf : seule la VEFA reste, TVA 5,5 % et BRS exclus (plafond 0 envoyé à la collecte)
  const neuf = S.computeSearchBudget(envs, 'neuf', 5);
  assert.equal(neuf.blocked, false);
  assert.deepEqual(neuf.included.map((f) => f.kind), ['neuf_vefa']);
  assert.deepEqual(neuf.excluded.map((f) => f.kind), ['neuf_tva55', 'neuf_brs']);
  assert.equal(neuf.maxPrice, Math.round(215981.71 * 1.05));
  assert.deepEqual(neuf.priceCaps, { neuf_vefa: neuf.maxPrice, neuf_tva55: 0, neuf_brs: 0 });
});

test('prêt au-delà de l’usure ou capacité nulle : formule exclue avec son motif', () => {
  const usure = withEnv('neuf_vefa', { eligible: false, ineligibility_reason: 'Prêt non accordable : TAEG au-delà du taux d’usure.' });
  const b = S.computeSearchBudget(usure, 'neuf_vefa', 5);
  assert.equal(b.blocked, true);
  assert.match(b.blockedReason, /usure/);
  // Le groupe « Tout le neuf » se rabat sur les formules finançables, pas sur la VEFA
  const g = S.computeSearchBudget(usure, 'neuf', 5);
  assert.equal(g.maxPrice, Math.round(215807.85 * 1.05));
  assert.equal(g.envelopeLabel, S.SEARCH_FORMULAS.neuf_tva55.label);

  const zero = S.computeSearchBudget(withEnv('neuf_brs', { max_purchase_price: 0 }), 'neuf_brs', 5);
  assert.equal(zero.blocked, true);
  assert.match(zero.blockedReason, /Capacité d'achat nulle/);
  const missing = S.computeSearchBudget(ENVS.filter((e) => e.kind !== 'neuf_brs'), 'neuf_brs', 5);
  assert.equal(missing.blocked, true);
  assert.equal(S.computeSearchBudget([], 'all', 5).blocked, true);
  assert.equal(S.computeSearchBudget(null, 'all', 5).maxPrice, 0);
});

test('RFR non renseigné : formule gardée mais signalée « à confirmer »', () => {
  const reason = "RFR N-2 non renseigné : vérifiez votre avis d'imposition pour confirmer l'éligibilité.";
  const b = S.computeSearchBudget(withEnv('neuf_brs', { ineligibility_reason: reason }), 'neuf_brs', 5);
  assert.equal(b.blocked, false);
  assert.equal(b.formulas.neuf_brs.eligible, true);
  assert.equal(b.formulas.neuf_brs.caveat, reason);
  assert.equal(b.maxPrice, Math.round(201683.63 * 1.05));
});

test('« Tous » et « Tout le neuf » : lien au plus haut plafond éligible, ancien et neuf séparés', () => {
  const all = S.computeSearchBudget(ENVS, 'all', 5);
  assert.equal(all.maxPrice, Math.round(215981.71 * 1.05));
  assert.equal(all.ancienMaxPrice, Math.round(171685.75 * 1.05));
  assert.equal(all.neufMaxPrice, Math.round(215981.71 * 1.05));
  assert.equal(all.buyType, 'all');
  assert.deepEqual(Object.keys(all.priceCaps), ['ancien_primo', 'neuf_vefa', 'neuf_tva55', 'neuf_brs']);

  const neuf = S.computeSearchBudget(ENVS, 'neuf', 5);
  assert.equal(neuf.buyType, 'neuf');
  assert.equal(neuf.ancienMaxPrice, all.ancienMaxPrice, 'le plafond Ancien reste disponible pour les liens ancien');
  assert.deepEqual(Object.keys(neuf.priceCaps), ['neuf_vefa', 'neuf_tva55', 'neuf_brs']);
  assert.equal(neuf.priceCaps.neuf_brs, Math.round(201683.63 * 1.05));

  const ancien = S.computeSearchBudget(ENVS, 'ancien', 5);
  assert.equal(ancien.maxPrice, ancien.ancienMaxPrice);
  assert.equal(ancien.neufMaxPrice, 0);
});

test('entrées invalides : mode inconnu → Tous, négo négative ou non numérique → 0 %', () => {
  assert.equal(S.computeSearchBudget(ENVS, 'brs_tva', 5).mode, 'all');
  assert.equal(S.computeSearchBudget(ENVS, '__proto__', 5).mode, 'all');
  assert.equal(S.computeSearchBudget(ENVS, 'neuf_vefa', -10).maxPrice, 215982);
  assert.equal(S.computeSearchBudget(ENVS, 'neuf_vefa', 'abc').maxPrice, 215982);
  assert.equal(S.computeSearchBudget(ENVS, 'neuf_vefa', undefined).negoPct, 0);
});

test('plafonds de collecte par type : une entrée par formule couverte', () => {
  const b = S.computeSearchBudget(noTvaNoBrs(), 'neuf_vefa', 5);
  assert.deepEqual(S.crawlPriceCaps(b, 'ancien'), { ancien_primo: Math.round(171685.75 * 1.05) });
  assert.deepEqual(S.crawlPriceCaps(b, 'neuf_vefa'), { neuf_vefa: Math.round(215981.71 * 1.05) });
  assert.deepEqual(S.crawlPriceCaps(b, 'neuf'), { neuf_vefa: Math.round(215981.71 * 1.05), neuf_tva55: 0, neuf_brs: 0 });
  assert.deepEqual(Object.keys(S.crawlPriceCaps(b, 'all')), ['ancien_primo', 'neuf_vefa', 'neuf_tva55', 'neuf_brs']);
  assert.deepEqual(S.kindsForBuyType('neuf_brs'), ['neuf_brs']);
  assert.equal(S.isNeufSearchMode('neuf'), true);
  assert.equal(S.isNeufSearchMode('neuf_tva55'), true);
  assert.equal(S.isNeufSearchMode('ancien'), false);
  assert.equal(S.isNeufSearchMode('all'), false);
});

test('contrat interface / serveur / extension : chaque mode a sa pastille et son type de collecte', () => {
  const html = readFileSync(new URL('../../ui/index.html', import.meta.url), 'utf8');
  const pillBlock = html.slice(html.indexOf('id="search-mode-pills"'), html.indexOf('</div>', html.indexOf('id="search-mode-pills"')));
  const pills = [...pillBlock.matchAll(/data-mode="([a-z_0-9]+)"/g)].map((m) => m[1]);
  assert.deepEqual(pills.sort(), Object.keys(S.SEARCH_MODES).sort());
  assert.ok(html.indexOf('/search.js') > 0 && html.indexOf('/search.js') < html.indexOf('/app.js'), 'search.js chargé avant app.js');

  // Le serveur reconnaît chaque type tel quel (un type inconnu y est refusé)
  const server = readFileSync(new URL('../../crates/server/src/lib.rs', import.meta.url), 'utf8');
  const normStart = server.indexOf('fn normalize_crawl_buy_type(');
  const normalizer = server.slice(normStart, server.indexOf('\n}\n', normStart));
  for (const { buyType } of Object.values(S.SEARCH_MODES)) {
    assert.ok(
      new RegExp(`(^|[|\\s])"${buyType}"\\s*(=>|\\|)`, 'm').test(normalizer) &&
        normalizer.includes(`=> "${buyType}"`),
      buyType
    );
  }
  // Les clés de plafonds sont exactement celles de CrawlPriceCaps (deny_unknown_fields côté serveur)
  const capsStruct = server.slice(server.indexOf('pub struct CrawlPriceCaps {'), server.indexOf('}', server.indexOf('pub struct CrawlPriceCaps {')));
  const serverKeys = [...capsStruct.matchAll(/pub ([a-z_0-9]+): Option<f64>/g)].map((m) => m[1]);
  assert.deepEqual(serverKeys, Object.keys(S.SEARCH_FORMULAS));

  // L'extension filtre chaque type de collecte proposé par l'interface
  const content = readFileSync(new URL('../../extension/content.js', import.meta.url), 'utf8');
  const box = { __MAXENCE_TEST_EXPORT__: {}, URL, URLSearchParams, console, setTimeout, clearTimeout,
    location: { href: 'https://example.org/', hostname: 'example.org', pathname: '/', search: '' },
    document: { getElementById: () => null, querySelector: () => null, querySelectorAll: () => [], addEventListener: () => {}, documentElement: { scrollHeight: 0 }, body: { innerText: '' }, title: '' },
    addEventListener: () => {} };
  box.window = box;
  box.globalThis = box;
  vm.createContext(box);
  vm.runInContext(content, box);
  const X = box.__MAXENCE_TEST_EXPORT__;
  const types = ['ancien', 'neuf_vefa', 'neuf_tva55', 'neuf_brs'];
  for (const [mode, def] of Object.entries(S.SEARCH_MODES)) {
    const kept = types.filter((t) => X.matchesBuyTypeFilter(t, def.buyType)).map((t) => (t === 'ancien' ? 'ancien_primo' : t));
    assert.deepEqual(kept, def.kinds, mode);
  }
});

test('chaque préréglage de gares de l’onglet Rechercher a sa sélection (dont M14, RER C / D, M15 Est)', () => {
  const html = readFileSync(new URL('../../ui/index.html', import.meta.url), 'utf8');
  const app = readFileSync(new URL('../../ui/app.js', import.meta.url), 'utf8');
  const presets = [...html.matchAll(/data-preset="([a-z_0-9]+)"/g)].map((m) => m[1]);
  for (const key of ['m14', 'rer_cd', 'm15_est']) assert.ok(presets.includes(key), `préréglage ${key} absent`);
  // 'top_budget' est la sélection par défaut ; tous les autres doivent être traités explicitement
  for (const key of presets.filter((k) => k !== 'top_budget')) {
    assert.ok(app.includes(`state.searchPreset === '${key}'`), `préréglage ${key} sans sélection de gares`);
  }
});

test('Logic-Immo Neuf : lien au format exact du site (10 localités au plus, 2 pièces), identifiants vérifiés', () => {
  // Exemple relevé sur le site : 10 localités séparées par des virgules, filtre 2 pièces (nbRooms=2)
  const ten = ['33052_2', '22653_2', '14203_2', '17982_2', '16866_2', '17058_2', '19093_2', '22616_2', '28901_2', '32342_2'];
  assert.equal(
    S.buildLogicImmoNeufUrl(ten, 190000),
    'https://neuf.logic-immo.com/recherche?localites=33052_2,22653_2,14203_2,17982_2,16866_2,17058_2,19093_2,22616_2,28901_2,32342_2&tdb=appartement-maison&budget=0-190000&nbRooms=2&order=selection'
  );
  assert.equal(S.LOGIC_IMMO_MAX_LOCALITIES, 10);
  // Une seule commune (chaîne ou tableau), plafond arrondi à l'euro
  assert.equal(
    S.buildLogicImmoNeufUrl('35401_2', 211767.4),
    'https://neuf.logic-immo.com/recherche?localites=35401_2&tdb=appartement-maison&budget=0-211767&nbRooms=2&order=selection'
  );
  assert.equal(S.buildLogicImmoNeufUrl(['35401_2'], 211767.4), S.buildLogicImmoNeufUrl('35401_2', 211767.4));
  // Saint-Maur-des-Fossés a le niveau 99 ; un doublon n'est compté qu'une fois
  assert.match(S.buildLogicImmoNeufUrl([' 348_99 ', '6493_2', '348_99'], 200000), /localites=348_99,6493_2&/);
  // Sans plafond (formule non éligible) : pas de budget « 0-0 »
  assert.equal(
    S.buildLogicImmoNeufUrl('35401_2', 0),
    'https://neuf.logic-immo.com/recherche?localites=35401_2&tdb=appartement-maison&nbRooms=2&order=selection'
  );
  // 11 localités : aucun lien (le site n'en prend que 10, la 11e serait perdue sans le dire)
  assert.equal(S.buildLogicImmoNeufUrl([...ten, '35401_2'], 190000), null);
  // Identifiant absent ou malformé : aucun lien (jamais une recherche sur toute la France ni un paramètre injecté)
  for (const bad of ['', null, undefined, [], '35401', '35401_2&budget=0-999999', 'abc_2', '35401_2,436_2', ['35401_2', 'x']]) {
    assert.equal(S.buildLogicImmoNeufUrl(bad, 190000), null, JSON.stringify(bad));
  }
});

test('Logic-Immo Neuf : 39 communes → 4 recherches (10, 10, 10, 9), ordre gardé', () => {
  const locs = Array.from({ length: 39 }, (_, i) => ({ id: `${i + 1}_2`, commune: `C${i + 1}` }));
  const groups = S.chunkLogicImmoLocalities(locs);
  assert.deepEqual(groups.map((g) => g.length), [10, 10, 10, 9]);
  assert.deepEqual(groups.flat(), locs);
  for (const g of groups) assert.ok(S.buildLogicImmoNeufUrl(g.map((l) => l.id), 190000));
  assert.deepEqual(S.chunkLogicImmoLocalities([]), []);
  assert.deepEqual(S.chunkLogicImmoLocalities(locs.slice(0, 10)).map((g) => g.length), [10]);
  // Une taille demandée au-delà de 10 est ramenée à 10
  assert.deepEqual(S.chunkLogicImmoLocalities(locs, 50).map((g) => g.length), [10, 10, 10, 9]);
});

test('Logic-Immo Neuf : communes des gares choisies, sans doublon, dans l’ordre des gares', () => {
  const stations = [
    { id: 'a', logic_immo_localities: [{ id: '35401_2', commune: 'Villiers-sur-Marne' }, { id: '6493_2', commune: 'Champigny-sur-Marne' }] },
    { id: 'b', logic_immo_localities: [{ id: '6493_2', commune: 'Champigny-sur-Marne' }, { id: '348_99', commune: 'Saint-Maur-des-Fossés' }] },
    { id: 'c' },
    { id: 'd', logic_immo_localities: [{ id: 'oops', commune: 'Invalide' }, null] },
  ];
  assert.deepEqual(
    S.logicImmoLocalitiesOf(stations).map((l) => `${l.id} ${l.commune}`),
    ['35401_2 Villiers-sur-Marne', '6493_2 Champigny-sur-Marne', '348_99 Saint-Maur-des-Fossés']
  );
  assert.deepEqual(S.logicImmoLocalitiesOf([]), []);
  assert.deepEqual(S.logicImmoLocalitiesOf(null), []);
});

test('onglet Rechercher : plus de lien Leboncoin, Logic-Immo Neuf à la place', () => {
  const app = readFileSync(new URL('../../ui/app.js', import.meta.url), 'utf8');
  const html = readFileSync(new URL('../../ui/index.html', import.meta.url), 'utf8');
  assert.doesNotMatch(app, /buildLeboncoinUrl|resolveLeboncoinCity|btn-open-lbc-hero|data-card-portal="leboncoin"/);
  assert.match(app, /data-card-portal="logicimmo"/);
  assert.match(app, /data-inspector-logic=/);
  assert.match(app, /data-logic-immo-ids=/);
  // Préréglage « Tout » : toutes les gares
  assert.match(html, /data-preset="all_stations"/);
  assert.match(app, /state\.searchPreset === 'all_stations'\) \{\s*return allOps\.slice\(\);/);
  assert.match(html, /Logic-Immo Neuf/);
  // v0.8.6 : boutons Logic-Immo et lien collé passent par la collecte (selon le mode choisi), plus d'ouverture forcée
  assert.doesNotMatch(app, /openPortalUrl\(url, `Logic-Immo Neuf/);
  assert.match(app, /launchSearchUrl\(url, `Logic-Immo Neuf \(\$\{st\.name\}\)`, ictx\.neufBuyType\)/);
  assert.match(app, /launchSearchUrl\(url, `Logic-Immo Neuf \(\$\{btn\.dataset\.logicImmoLabel \|\| ''\}\)`, neufBuyType\)/);
  assert.match(app, /launchSearchUrl\(url, `Logic-Immo Neuf \(\$\{st\.name\}\)`, neufBuyType\)/);
  assert.doesNotMatch(app, /Collecte assistée (?:pas encore|non) disponible/);
});

/**
 * Exécute `normalizeT2SearchUrl` (ui/app.js) isolée dans un bac à sable : la fonction est extraite du fichier, sans
 * charger toute l'application.
 */
function loadNormalizeT2SearchUrl(searchMode = 'neuf_brs') {
  const app = readFileSync(new URL('../../ui/app.js', import.meta.url), 'utf8');
  const start = app.indexOf('  function normalizeT2SearchUrl(rawUrl) {');
  const end = app.indexOf('\n  function launchSearchUrl(', start);
  assert.ok(start > 0 && end > start, 'normalizeT2SearchUrl introuvable');
  const sandbox = {
    URL,
    state: { searchMode },
    SEARCH_MODES: { neuf_brs: { buyType: 'neuf_brs' }, neuf: { buyType: 'neuf' }, ancien: { buyType: 'ancien' } },
    isNeufSearchMode: (m) => String(m).startsWith('neuf'),
    window: { MaxenceSearch: { LOGIC_IMMO_MAX_LOCALITIES: 10 } },
  };
  vm.createContext(sandbox);
  vm.runInContext(`${app.slice(start, end)}\nthis.normalizeT2SearchUrl = normalizeT2SearchUrl;`, sandbox);
  return sandbox.normalizeT2SearchUrl;
}

test('lien Logic-Immo Neuf collé : collecte lancée sur une recherche valide, ramenée aux 2 pièces', () => {
  const normalize = loadNormalizeT2SearchUrl('neuf_brs');
  const ok = normalize(
    'https://neuf.logic-immo.com/recherche?localites=33052_2,5251_2&tdb=appartement-maison&budget=0-190000&order=selection#top'
  );
  assert.equal(ok.error, null);
  assert.equal(ok.portal, 'Logic-Immo Neuf');
  assert.equal(ok.buyType, 'neuf_brs');
  assert.equal(
    ok.url,
    'https://neuf.logic-immo.com/recherche?localites=33052_2,5251_2&tdb=appartement-maison&budget=0-190000&order=selection&nbRooms=2'
  );
  assert.deepEqual([...ok.changes], ['nbRooms=2']);
  // Hors mode neuf : tout le neuf
  assert.equal(loadNormalizeT2SearchUrl('all')('https://neuf.logic-immo.com/recherche?localites=33052_2&nbRooms=2').buyType, 'neuf');
  // Refus : fiche programme, page sans communes, plus de 10 communes, identifiant malformé
  const tooMany = Array.from({ length: 11 }, (_, i) => `${1000 + i}_2`).join(',');
  for (const bad of [
    'https://neuf.logic-immo.com/programme-immobilier-bussy-saint-georges-77600-244391225',
    'https://neuf.logic-immo.com/recherche?tdb=appartement-maison&nbRooms=2',
    `https://neuf.logic-immo.com/recherche?localites=${tooMany}&nbRooms=2`,
    'https://neuf.logic-immo.com/recherche?localites=bussy&nbRooms=2',
  ]) {
    const r = normalize(bad);
    assert.equal(r.url, null, bad);
    assert.match(r.error, /Logic-Immo Neuf/, bad);
  }
});
