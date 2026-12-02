// Tests du comparateur de banques (interface) : node --test scripts/tests/banks.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const B = require('../../ui/banks.js');

test('saisie à la française : virgule, espaces, symboles ; refus du texte', () => {
  assert.equal(B.parseDecimalInput('3,15'), 3.15);
  assert.equal(B.parseDecimalInput(' 20 000 € '), 20000);
  assert.equal(B.parseDecimalInput('1 500,50'), 1500.5);
  assert.equal(B.parseDecimalInput('0,09 %'), 0.09);
  assert.equal(B.parseDecimalInput(''), null);
  assert.equal(B.parseDecimalInput('trois'), null);
  assert.equal(B.parseDecimalInput('3,1,5'), null);
  assert.equal(B.parseDecimalInput('1e5'), null);
});

test('lecture d’une offre : conversions exactes, erreurs signalées sans remplacement silencieux', () => {
  const previous = { id: 'x', bank_name: 'A', nominal_rate_pct: 3.3, duration_years: 25, ira_waived_on_sale: false };
  const values = {
    bank_name: 'Banque <B>',
    nominal_rate_pct: '3,149',
    duration_years: '20,4',
    insurance_basis: 'remaining_capital',
    dossier_fees_eur: '',
    ira_waived_on_sale: true,
    offer_date: '2026-12-02',
    extra_loan_amount_eur: '20 000',
  };
  const { offer, errors } = B.readOfferForm((n) => values[n], previous);
  assert.deepEqual(errors, []);
  assert.equal(offer.bank_name, 'Banque <B>');
  assert.equal(offer.nominal_rate_pct, 3.149);
  assert.equal(offer.duration_years, 20);
  assert.equal(offer.dossier_fees_eur, 0, 'champ vidé = 0');
  assert.equal(offer.extra_loan_amount_eur, 20000);
  assert.equal(offer.ira_waived_on_sale, true);
  assert.equal(offer.insurance_basis, 'remaining_capital');

  const bad = B.readOfferForm((n) => ({ nominal_rate_pct: '3.x' }[n]), previous);
  assert.deepEqual(bad.errors, ['nominal_rate_pct']);
  assert.equal(bad.offer.nominal_rate_pct, 3.3, 'la valeur précédente est conservée');

  const badDate = B.readOfferForm((n) => ({ offer_date: '02/12/2026' }[n]), previous);
  assert.equal(badDate.offer.offer_date, null);
});

test('modèles : partent de la référence, restent prudents et conformes à la validation serveur', () => {
  const reference = { id: 'lbp', bank_name: 'La Banque Postale', is_reference: true, nominal_rate_pct: 3.3, duration_years: 25, insurance_rate_pct: 0.34, dossier_fees_eur: 1200, guarantee_upfront_eur: 1900, guarantee_refund_eur: 600 };
  const tpls = B.offerTemplates(reference, { principal: 150000, ptz_amount: 60000 });
  assert.deepEqual(tpls.map((t) => t.key), ['blank', 'ce-primo', 'bp-ptzx', 'online', 'broker']);
  for (const t of tpls) {
    const o = t.offer;
    assert.equal(o.is_reference, false);
    assert.equal(o.nominal_rate_pct, 0, 'le taux de la concurrente est à saisir, jamais recopié');
    assert.equal(o.duration_years, 25);
    assert.equal(o.insurance_rate_pct, 0.34, 'même assurance que la référence : comparaison à assurance égale');
    assert.ok(o.bank_name.length > 0 && o.bank_name.length <= 80);
    assert.ok(o.domiciliation_years >= 0 && o.domiciliation_years <= 10);
    assert.ok(o.guarantee_refund_eur <= o.guarantee_upfront_eur);
    if (o.extra_loan_amount_eur > 0) assert.ok(o.extra_loan_months >= 12 && o.extra_loan_months <= 360);
    assert.ok(o.notes.length <= 1000);
  }
  const ce = tpls.find((t) => t.key === 'ce-primo').offer;
  assert.equal(ce.extra_loan_amount_eur, 15000, 'Primo Jeunes : 10 % du financement au plus');
  assert.equal(ce.extra_loan_rate_pct, 0);
  assert.ok(ce.account_fees_annual_eur > 0 && ce.domiciliation_years === 10, 'hypothèse prudente par défaut');
  const bp = tpls.find((t) => t.key === 'bp-ptzx').offer;
  assert.equal(bp.extra_loan_amount_eur, 25000, 'PTZ+X : 25 000 € au plus, dans la limite du PTZ');
  assert.equal(B.offerTemplates(reference, { principal: 150000, ptz_amount: 18000 })[2].offer.extra_loan_amount_eur, 18000);
  assert.equal(tpls.find((t) => t.key === 'broker').offer.broker_fees_eur, 1500);
  const ids = new Set(Array.from({ length: 200 }, () => B.newOfferId()));
  assert.equal(ids.size, 200);
  for (const id of ids) assert.match(id, /^[a-z0-9-]{1,40}$/);
});

function sampleData(decision = 'switch') {
  const offers = [
    { id: 'lbp', bank_name: 'La Banque Postale', is_reference: true, nominal_rate_pct: 3.6, duration_years: 25, insurance_rate_pct: 0.3, insurance_basis: 'initial_capital', notes: '<img src=x onerror=alert(1)>' },
    { id: 'rival', bank_name: 'Banque « B » & Cie', is_reference: false, nominal_rate_pct: 3.1, duration_years: 25, insurance_rate_pct: 0.3, insurance_basis: 'remaining_capital', extra_loan_amount_eur: 20000, extra_loan_months: 180 },
  ];
  const result = (id, over = {}) => ({
    complete: true,
    id,
    bank_name: offers.find((o) => o.id === id).bank_name,
    is_reference: id === 'lbp',
    main_principal: 150000,
    duration_months: 300,
    monthly_main: 759.01,
    monthly_insurance: 37.5,
    monthly_extra: 0,
    monthly_total: 796.51,
    total_interest: 77703.1,
    total_insurance: 11250,
    guarantee_net: 1000,
    upfront_fees: 2500,
    account_fees_total: 0,
    total_cost: 89953.1,
    horizon_months: 120,
    cost_at_horizon: 50000,
    ira_at_horizon: 2150,
    taeg_pct: 4.01,
    taeg_main_pct: 4.01,
    usury_cap_pct: 5.4,
    usury_ok: true,
    montage_monthly_estimate: 1100,
    hcsf_cap: 1120,
    hcsf_ok: true,
    gain_vs_reference: 0,
    gain_vs_reference_at_horizon: 0,
    monthly_delta_vs_reference: 0,
    borrowing_capacity_same_monthly: 150000,
    issues: [],
    ...over,
  });
  return {
    book: { horizon_years: 10, offers },
    comparison: {
      envelope_kind: 'neuf_vefa',
      envelope_title: 'Neuf VEFA + PTZ',
      principal: 150000,
      ptz_amount: 60000,
      action_logement_amount: 30000,
      horizon_years: 10,
      reference_id: 'lbp',
      best_id: decision === 'switch' ? 'rival' : 'lbp',
      break_even_reference_rate_pct: decision === 'switch' ? 3.1 : null,
      switch_threshold_eur: 1000,
      market: { market_rate_pct: 3.57, market_duration_years: 25, source: 'Observatoire Crédit Logement/CSA, octobre 2026', reference_rate_pct: 3.6, reference_gap_pts: 0.03 },
      recommendation: { decision, title: 'Changer pour Banque « B » & Cie : 4 200 € d’économie sur 10 ans', details: ['Détail <b>non interprété</b>'] },
      results: [result('lbp'), result('rival', { gain_vs_reference_at_horizon: 4200, gain_vs_reference: 9100, issues: ['Durée <script>'] })],
    },
  };
}

test('rendu : verdict, taux d’équilibre, tableau, fiches, connaissances ; tout est échappé', () => {
  const html = B.renderBanksHtml(sampleData(), { envelopes: [{ kind: 'ancien_primo', eligible: true }, { kind: 'neuf_vefa', eligible: true }, { kind: 'neuf_brs', eligible: false }] });
  assert.ok(html.includes('bk-verdict-switch'));
  assert.ok(html.includes('Taux à obtenir de La Banque Postale'));
  assert.ok(html.includes('3,10\u00a0%'));
  assert.ok(html.includes('data-bk-card="lbp"') && html.includes('data-bk-card="rival"'));
  assert.ok(html.includes('Meilleure offre'));
  assert.match(html, /\+4\u00a0200\u00a0€/, 'milliers séparés par une espace insécable visible dans toutes les polices');
  assert.ok(!html.includes('\u202f'), 'aucune espace fine U+202F');
  assert.ok(html.includes('BRS + PTZ (non finançable)'));
  assert.ok(!html.includes('Neuf TVA 5,5 %'), 'seules les enveloppes calculées sont proposées');
  assert.ok(!html.includes('<img src=x') && !html.includes('<script>') && !html.includes('<b>non'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  assert.ok(html.includes('Banque « B » &amp; Cie'));
  assert.ok(!/undefined|NaN|\[object Object\]/.test(html), 'aucune valeur indéfinie');
  for (const k of B.KNOWLEDGE) assert.ok(html.includes(k.title.replace(/’/g, '’')));
  // Chaque champ de saisie porte un identifiant unique (reprise du focus après enregistrement)
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(ids).size, ids.length, 'identifiants en double');
});

test('rendu : une offre incomplète n’affiche aucun chiffre et reste dépliée', () => {
  const data = sampleData('incomplete');
  data.comparison.best_id = null;
  data.comparison.break_even_reference_rate_pct = null;
  data.comparison.results[1] = { ...data.comparison.results[1], complete: false, gain_vs_reference_at_horizon: 99999 };
  const html = B.renderBanksHtml(data);
  const card = html.slice(html.indexOf('data-bk-card="rival"'));
  assert.ok(card.includes('À compléter : saisissez le taux nominal'));
  assert.ok(!html.includes('99'), 'aucun gain fictif affiché');
  assert.match(card, /<details class="bk-details" data-bk-details="rival" open>/);
  assert.ok(html.includes('Taux à saisir'));
});

test('rendu : verdicts « rester », « négocier », « à compléter » sans taux d’équilibre absurde', () => {
  for (const d of ['stay', 'negotiate', 'incomplete']) {
    const html = B.renderBanksHtml(sampleData(d));
    assert.ok(html.includes(`bk-verdict-${d === 'incomplete' ? 'neutral' : d}`), d);
    assert.ok(!html.includes('Taux à obtenir'), d);
    assert.ok(!/undefined|NaN/.test(html), d);
  }
  assert.match(B.renderBanksHtml(null), /Chargement/);
});
