// Tests du classement des annonces par formule (onglet Annonces) : node --test scripts/tests/listings.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const S = require('../../ui/search.js');
const L = require('../../ui/listings.js');
const FIXTURE = JSON.parse(readFileSync(new URL('./fixtures/search-envelopes.json', import.meta.url), 'utf8'));
const ENVS = FIXTURE.envelopes;
const RFR_KO = 'RFR N-2 (90 000 €) au-dessus du plafond Zone A 2026 (58 057 €).';
const noTvaNoBrs = () =>
  ENVS.map((e) =>
    e.kind === 'neuf_tva55' || e.kind === 'neuf_brs' ? { ...e, eligible: false, ineligibility_reason: RFR_KO } : e
  );

// Profil de démonstration, +5 % : BRS 201 683,63 € → 211 768 € ; VEFA 215 981,71 € → 226 781 € ;
// TVA 5,5 % 215 807,85 € → 226 598 € ; ancien 171 685,75 € → 180 270 €.
const budget5 = S.computeSearchBudget(ENVS, 'all', 5);

const listing = (id, property_type, price, extra = {}) => ({
  id,
  title: `Annonce ${id}`,
  property_type,
  price: String(price),
  status: 'nouveau',
  financing: { financeable: false },
  ...extra,
});

test('chaque annonce est comparée au plafond de SA formule (jamais celui d’une autre)', () => {
  // 205 000 € : au-delà de l'enveloppe BRS (201 684 €) mais sous son plafond +5 % (211 768 €) → négociation
  const brs = L.assessListing(listing('b', 'neuf_brs', 205000), budget5);
  assert.equal(brs.kind, 'neuf_brs');
  assert.equal(brs.level, 'nego');
  assert.equal(brs.ceiling, 211768);
  // Le même prix en VEFA est sous l'enveloppe VEFA
  assert.equal(L.assessListing(listing('v', 'neuf_vefa', 205000), budget5).level, 'under_envelope');
  // 215 000 € en BRS : au-delà du plafond BRS, même si la VEFA l'accepterait
  assert.equal(L.assessListing(listing('b2', 'neuf_brs', 215000), budget5).level, 'over');
  // Bornes exactes
  assert.equal(L.assessListing(listing('b3', 'neuf_brs', 201683.63), budget5).level, 'under_envelope');
  assert.equal(L.assessListing(listing('b4', 'neuf_brs', 211768), budget5).level, 'nego');
  assert.equal(L.assessListing(listing('b5', 'neuf_brs', 211769), budget5).level, 'over');
  // Ancien : clé ancien_primo
  assert.equal(L.assessListing(listing('a', 'ancien', 175000), budget5).level, 'nego');
  // Prix inconnu ou type inconnu (traité comme ancien)
  assert.equal(L.assessListing(listing('u', 'neuf_brs', 0), budget5).level, 'unknown');
  assert.equal(L.assessListing(listing('x', 'autre', 170000), budget5).kind, 'ancien_primo');
});

test('formule non éligible : aucune annonce de cette formule n’est « sous le plafond »', () => {
  const b = S.computeSearchBudget(noTvaNoBrs(), 'all', 5);
  const a = L.assessListing(listing('b', 'neuf_brs', 150000), b);
  assert.equal(a.level, 'ineligible');
  assert.equal(a.reason, RFR_KO);
  const sum = L.summarizeByFormula([listing('b', 'neuf_brs', 150000), listing('v', 'neuf_vefa', 150000)], b);
  assert.equal(sum.formulas.neuf_brs.eligible, false);
  assert.equal(sum.formulas.neuf_brs.underCeiling, 0);
  assert.equal(sum.formulas.neuf_vefa.underCeiling, 1);
});

test('programme à plusieurs lots : sous le plafond dès qu’un lot l’est, chaque lot compté', () => {
  const prog = listing('p', 'neuf_brs', 198000, {
    lots: [
      { reference: 'A03', price: '198000', surface_m2: 43.9, financing: { financeable: true } },
      { reference: 'B12', price: '209000', surface_m2: 47.2, financing: { financeable: false } },
      { reference: 'C01', price: '236000', surface_m2: 52.7, financing: { financeable: false }, source_portal: 'Logic-Immo Neuf' },
    ],
  });
  const a = L.assessListing(prog, budget5);
  assert.equal(a.level, 'under_envelope');
  assert.equal(a.offers, 3);
  assert.equal(a.offersUnderEnvelope, 1);
  assert.equal(a.offersUnderCeiling, 2);
  assert.equal(a.financeableLots, 1);
  assert.equal(a.financeable, true);
  const lots = L.describeLots(prog, budget5);
  assert.deepEqual(
    lots.map((l) => [l.reference, l.level, l.price_per_m2, l.source_portal]),
    [
      ['A03', 'under_envelope', 4510, null],
      ['B12', 'nego', 4428, null],
      ['C01', 'over', 4478, 'Logic-Immo Neuf'],
    ]
  );
});

test('synthèse BRS / hors BRS : biens écartés exclus, moins cher sous le plafond', () => {
  const items = [
    listing('b1', 'neuf_brs', 168000, { financing: { financeable: true } }),
    listing('b2', 'neuf_brs', 155900),
    listing('b3', 'neuf_brs', 230000),
    listing('b4', 'neuf_brs', 140000, { status: 'ecarte' }),
    listing('t1', 'neuf_tva55', 179900),
    listing('v1', 'neuf_vefa', 179000, { financing: { financeable: true } }),
    listing('a1', 'ancien', 190000),
  ];
  const sum = L.summarizeByFormula(items, budget5);
  assert.deepEqual(sum.order, ['neuf_brs', 'neuf_vefa', 'neuf_tva55', 'ancien_primo']);
  const brs = sum.formulas.neuf_brs;
  assert.equal(brs.total, 3);
  assert.equal(brs.underEnvelope, 2);
  assert.equal(brs.underCeiling, 2);
  assert.equal(brs.financeable, 1);
  assert.deepEqual(brs.cheapestUnderCeiling, { id: 'b2', price: 155900, title: 'Annonce b2' });
  assert.deepEqual(sum.brs, { total: 3, underCeiling: 2, financeable: 1 });
  assert.deepEqual(sum.horsBrs, { total: 3, underCeiling: 2, financeable: 1 });
  assert.equal(sum.formulas.ancien_primo.underCeiling, 0);
});

test('filtres de formule : BRS, hors BRS et chaque formule', () => {
  const types = ['ancien', 'neuf_vefa', 'neuf_tva55', 'neuf_brs'];
  const kept = (f) => types.filter((t) => L.matchesFormulaFilter({ property_type: t }, f));
  assert.deepEqual(kept('all'), types);
  assert.deepEqual(kept('brs'), ['neuf_brs']);
  assert.deepEqual(kept('hors_brs'), ['ancien', 'neuf_vefa', 'neuf_tva55']);
  assert.deepEqual(kept('neuf_vefa'), ['neuf_vefa']);
  assert.deepEqual(kept('neuf_tva55'), ['neuf_tva55']);
  assert.deepEqual(kept('ancien'), ['ancien']);
  assert.deepEqual(kept('inconnu'), types);
});

test('pastilles HTML de l’onglet Annonces = filtres du module', () => {
  const html = readFileSync(new URL('../../ui/index.html', import.meta.url), 'utf8');
  const block = html.match(/id="listings-formula-filters"[\s\S]*?<\/div>/);
  assert.ok(block, 'pastilles de formule absentes');
  const keys = [...block[0].matchAll(/data-formula="([a-z_0-9]+)"/g)].map((m) => m[1]);
  assert.deepEqual(keys, Object.keys(L.LISTING_FORMULA_FILTERS));
  // listings.js chargé avant app.js
  const order = [...html.matchAll(/<script src="\/?([^"]+)"/g)].map((m) => m[1]);
  assert.ok(order.indexOf('search.js') < order.indexOf('listings.js'));
  assert.ok(order.indexOf('listings.js') < order.indexOf('app.js'));
});

test('baisse de prix : seulement quand un même portail baisse son prix', () => {
  const h = (source, price) => ({ source, price: String(price), observed_at: '2026-12-01T00:00:00Z' });
  // Un seul portail : 205 000 → 199 000 = baisse
  assert.equal(L.hasPriceDrop({ price_history: [h('SeLoger Neuf', 205000), h('SeLoger Neuf', 199000)] }), true);
  // Même programme vu sur Logic-Immo avec un lot moins cher : pas une baisse
  assert.equal(L.hasPriceDrop({ price_history: [h('SeLoger Neuf', 168000), h('Logic-Immo Neuf', 162000)] }), false);
  // Prix en hausse puis retour : pas une baisse sous le premier prix
  assert.equal(L.hasPriceDrop({ price_history: [h('SeLoger', 199000), h('SeLoger', 205000), h('SeLoger', 199000)] }), false);
  assert.equal(L.hasPriceDrop({ price_history: [] }), false);
  assert.equal(L.hasPriceDrop({}), false);
});
