// Passe totale 0.11.3 : chaque texte corrigé dit exactement la règle officielle, sans formule trop absolue.
// node --test scripts/tests/passe-totale.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const R = require('../../ui/roadmap.js');
const read = (path) => readFileSync(new URL(`../../${path}`, import.meta.url), 'utf8');

const roadmapSrc = read('ui/roadmap.js');
const indexHtml = read('ui/index.html');
const appSrc = read('ui/app.js');
const searchSrc = read('ui/search.js');
const vefaSrc = read('ui/vefa.js');
const readme = read('README.md');

test('Action Logement : conditions officielles complètes (non agricole, 10 ans, 20 % des bénéficiaires, zone A bis)', () => {
  const caps = { household_size: 2, psla_category: 3, intermediate_category: 2, ptz_cap: 73500, brs_cap: 76105, tva55_cap: 76105, action_logement_cap: 66276 };
  const al = R.resourceCapRows(caps, { rfr_n_minus_2: 70000 }).find((r) => r.id === 'al');
  assert.match(al.note, /secteur privé non agricole/);
  assert.match(al.note, /10 dernières années/);
  assert.match(al.note, /20 % de ses bénéficiaires/);
  assert.doesNotMatch(al.note, /20 % d’entre eux/);
  // 1 ou 2 personnes : mêmes plafonds en zone A et A bis, rien à signaler
  assert.doesNotMatch(al.note, /A bis/);
  // À partir de 3 personnes, le plafond A bis est plus élevé : l'application le dit
  const big = R.resourceCapRows({ ...caps, household_size: 3, intermediate_category: 3, action_logement_cap: 79666 }, {}).find((r) => r.id === 'al');
  assert.match(big.note, /zone A bis/);
  assert.match(big.note, /plus élevé/);

  // Opérations financées : pas l'ancien acheté à un particulier
  assert.ok(!roadmapSrc.includes('neuf, PSLA et BRS sont couverts'));
  assert.ok(roadmapSrc.includes('l’ancien acheté à un particulier n’est pas financé'));
  assert.ok(indexHtml.includes('secteur privé non agricole'));
  assert.ok(indexHtml.includes('vente HLM'));
  assert.ok(appSrc.includes('vente HLM'));
  assert.ok(!appSrc.includes('(hors assurance) dans le neuf, sous plafond'));
});

test('TVA 5,5 % : quartier prioritaire, 300 m / 500 m, jamais « GPE »', () => {
  for (const [name, src] of [['index.html', indexHtml], ['app.js', appSrc], ['search.js', searchSrc], ['README.md', readme], ['roadmap.js', roadmapSrc]]) {
    assert.ok(!/ANRU ?\/ ?GPE/.test(src), `${name} : libellé « ANRU / GPE » trompeur`);
    assert.ok(!/ANRU ?\/ ?QPV/.test(src) || name === 'roadmap.js', `${name} : libellé « ANRU / QPV » à remplacer`);
  }
  const tva = R.resourceCapRows({ household_size: 1, psla_category: 1, intermediate_category: 1, ptz_cap: 1, brs_cap: 1, tva55_cap: 1, action_logement_cap: 1 }, {}).find((r) => r.id === 'tva55');
  assert.doesNotMatch(tva.label, /ANRU/);
  assert.match(tva.label, /quartier prioritaire/);
  assert.ok(!roadmapSrc.includes('dans le périmètre prévu autour'));
  assert.ok(roadmapSrc.includes('à moins de 300 m'));
  assert.ok(roadmapSrc.includes('500 m'));
});

test('DPE : projet de loi présenté de façon neutre et datée, rien n’est voté', () => {
  assert.ok(!roadmapSrc.includes('prévoit d’assouplir ou de supprimer ces interdictions de louer'));
  assert.ok(roadmapSrc.includes('15 décembre 2026'));
  assert.ok(roadmapSrc.includes('janvier 2027'));
  assert.ok(roadmapSrc.includes('rien n’est voté'));
});

test('affirmations non sourcées retirées (délais, « 48 heures »)', () => {
  assert.ok(!roadmapSrc.includes('fait gagner 2 à 3 semaines'));
  assert.ok(!roadmapSrc.includes('partent en 48 heures'));
});

test('crédit : remboursement partiel, indemnités et indemnité d’immobilisation exacts', () => {
  assert.ok(!roadmapSrc.includes('peut refuser un remboursement partiel inférieur à 10 %'));
  assert.ok(roadmapSrc.includes('dépasse 10 % du montant initial'));
  assert.ok(roadmapSrc.includes('6 mois d’intérêts sur la somme remboursée'));
  assert.ok(!roadmapSrc.includes('souvent fixée autour de 10 % du prix'));
  assert.ok(roadmapSrc.includes('entre 5 et 10 % du prix'));
  assert.ok(roadmapSrc.includes('plus de 18 mois'));
});

test('dépôt de garantie : chez un tiers, compte spécial à la banque ou chez le notaire en VEFA', () => {
  assert.ok(!roadmapSrc.includes('compte spécial à votre nom, jamais au promoteur'));
  assert.ok(!roadmapSrc.includes('le dépôt de garantie va chez le notaire (séquestre) ou, dans le neuf, sur un compte spécial à votre nom.'));
  const count = roadmapSrc.split('(à la banque ou chez le notaire)').length - 1;
  assert.ok(count >= 3, `« (à la banque ou chez le notaire) » attendu au moins 3 fois, trouvé ${count}`);
});

test('taxe foncière du neuf : 40 % de la base au minimum, part intercommunale supprimable', () => {
  assert.ok(!roadmapSrc.includes('taux fixé par la commune'));
  assert.ok(!vefaSrc.includes('la commune peut réduire cette exonération (renseignez-vous en mairie)'));
  for (const src of [roadmapSrc, vefaSrc]) {
    assert.ok(src.includes('40 %'));
    assert.ok(src.includes('intercommunalité'));
  }
});

test('onglet Crédit : exemples et hypothèses de l’application présentés comme tels', () => {
  assert.ok(!indexHtml.includes('€/an Est parisien'));
  assert.ok(!indexHtml.includes('28–38'));
  assert.ok(!indexHtml.includes('taux réel DGFiP'));
  assert.equal(indexHtml.split('hypothèse de l’application').length - 1, 2);
  assert.ok(!indexHtml.includes('exemple public le plus cité'));
  assert.ok(indexHtml.includes('simulateur de frais de garantie'));
});

test('case primo-accédant : définition exacte (2 ans) et règle Action Logement (10 ans) dite à part', () => {
  assert.ok(!indexHtml.includes('Primo-accédant (1er achat résidence principale)'));
  assert.ok(indexHtml.includes('pas propriétaire de votre résidence principale au cours des 2 dernières années'));
  for (const src of [indexHtml, appSrc]) assert.ok(src.includes('Action Logement demande plus'));
});

test('feuille de route : la piste Neuf (budget VEFA à TVA 20 %) ne se présente pas comme de la TVA à 5,5 %', () => {
  assert.ok(!roadmapSrc.includes('près d’un QPV'));
  assert.ok(roadmapSrc.includes('Neuf VEFA + PTZ (ou TVA 5,5 % près d’un quartier prioritaire)'));
});

test('taux de marché : l’Observatoire Crédit Logement/CSA mesure les prêts accordés, pas les prêts signés', () => {
  const banksSrc = read('ui/banks.js');
  const baremesJson = read('data/baremes-officiels.json');
  for (const src of [banksSrc, baremesJson]) {
    assert.ok(!src.includes('prêts signés'));
    assert.ok(src.includes('prêts accordés'));
  }
  const baremes = JSON.parse(baremesJson).baremes;
  assert.equal(baremes.market_rate_source, 'Observatoire Crédit Logement/CSA, novembre 2026 (prêts accordés, hors assurance)');
});

test('assurance : la délégation (choix d’un autre assureur, art. L313-30) n’est pas attribuée à la loi Lemoine', () => {
  // Le libre choix de l’assureur dès la demande de prêt date de la loi Lagarde (2010) ; la loi Lemoine (2022) permet
  // de changer d’assurance à tout moment et supprime le questionnaire de santé sous conditions.
  const sources = {
    'ui/index.html': indexHtml,
    'ui/app.js': appSrc,
    'ui/roadmap.js': roadmapSrc,
    'crates/finance/src/lib.rs': read('crates/finance/src/lib.rs'),
    'crates/finance/src/dossier.rs': read('crates/finance/src/dossier.rs'),
    // Liste des pièces livrée aujourd’hui (la table des anciens textes à remplacer garde l’ancien libellé, voulu)
    'crates/storage/src/lib.rs (liste des pièces)': (() => {
      const src = read('crates/storage/src/lib.rs');
      return src.slice(src.indexOf('pub fn default_lbp_checklist'), src.indexOf('#[cfg(test)]'));
    })(),
    'crates/domain/src/lib.rs': read('crates/domain/src/lib.rs'),
    'README.md': readme,
  };
  for (const [path, src] of Object.entries(sources)) {
    assert.doesNotMatch(src, /délégation[^.\n]{0,30}loi Lemoine/i, path);
    assert.doesNotMatch(src, /\(délégation, loi Lemoine\)/i, path);
    assert.doesNotMatch(src, /(Économie|économie) Loi Lemoine/, path);
  }
  assert.ok(indexHtml.includes('<span>Délégation d’assurance (%)</span>'));
  assert.ok(roadmapSrc.includes("delegation_insurance_rate_pct: 'Délégation d’assurance'"));
  // La loi Lemoine reste citée pour ce qu’elle permet : changer d’assurance à tout moment
  assert.match(roadmapSrc, /loi Lemoine, vous pouvez changer d’assurance emprunteur à tout moment/);
});
