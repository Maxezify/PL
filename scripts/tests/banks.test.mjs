// Tests du comparateur de banques (interface) : node --test scripts/tests/banks.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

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

test('modèles : partent de la référence, appliquent les grilles publiées, restent conformes au serveur', () => {
  const reference = { id: 'lbp', bank_name: 'La Banque Postale', is_reference: true, nominal_rate_pct: 3.3, duration_years: 25, insurance_rate_pct: 0.34, dossier_fees_eur: 1500, guarantee_kind: 'credit_logement_initio', guarantee_upfront_eur: 1900, guarantee_refund_eur: 600, modulation: 'yes', transferable: 'yes' };
  const cmp = { principal: 150000, ptz_amount: 60000, action_logement_amount: 30000 };
  const tpls = B.offerTemplates(reference, cmp);
  assert.deepEqual(tpls.map((t) => t.key), ['blank', 'lbp-counter', 'ce-primo', 'bp-ptzx', 'lcl', 'cic', 'sg', 'ca-idf', 'online', 'broker']);
  const byKey = Object.fromEntries(tpls.map((t) => [t.key, t.offer]));
  for (const t of tpls) {
    const o = t.offer;
    assert.equal(o.is_reference, false, t.key);
    assert.equal(o.nominal_rate_pct, 0, 'le taux de la concurrente est à saisir, jamais recopié');
    assert.equal(o.duration_years, 25);
    assert.equal(o.insurance_rate_pct, 0.34, 'même assurance que la référence : comparaison à assurance égale');
    assert.ok(o.bank_name.length > 0 && o.bank_name.length <= 80);
    assert.ok(o.notes.length > 0 && o.notes.length <= 1000, `${t.key} : notes ${o.notes.length} caractères`);
    assert.ok(['unknown', 'yes', 'no'].includes(o.modulation) && ['unknown', 'yes', 'no'].includes(o.payment_deferral) && ['unknown', 'yes', 'no'].includes(o.transferable));
    assert.ok(B.GUARANTEE_KINDS.some(([k]) => k === o.guarantee_kind), `${t.key} : garantie ${o.guarantee_kind}`);
  }
  // Contre-offre LBP : mêmes frais, même garantie, mêmes clauses que la référence
  assert.equal(byKey['lbp-counter'].dossier_fees_eur, 1500);
  assert.equal(byKey['lbp-counter'].guarantee_kind, 'credit_logement_initio');
  assert.equal(byKey['lbp-counter'].modulation, 'yes');
  // Caisse d'Épargne IDF : 10 % de 240 000 € = 24 000 → plafonné à 20 000 € ; frais 1 % du prêt principal restant ;
  // caution CEGC 1,25 % du capital, sans restitution (exemple officiel)
  const ce = byKey['ce-primo'];
  assert.equal(ce.extra_loan_amount_eur, 20000);
  assert.equal(ce.extra_loan_rate_pct, 0);
  assert.equal(ce.extra_loan_months, 240);
  assert.equal(ce.dossier_fees_eur, 1300);
  assert.equal(ce.guarantee_kind, 'cegc');
  assert.equal(ce.guarantee_upfront_eur, 1875);
  assert.equal(ce.guarantee_refund_eur, 0);
  assert.equal(ce.modulation, 'yes', 'Primo+ : échéances ajustables chaque année');
  assert.equal(ce.domiciliation_years, 0, 'aucune hypothèse de domiciliation non publiée');
  assert.equal(B.offerTemplates(reference, { principal: 150000, ptz_amount: 0 })[2].offer.extra_loan_amount_eur, 0, 'Primo Jeunes réservé aux éligibles au PTZ');
  assert.equal(B.offerTemplates(reference, { principal: 100000, ptz_amount: 30000 })[2].offer.extra_loan_amount_eur, 13000, '10 % des financements totaux');
  // Banque Populaire : PTZ+X = le PTZ, 25 000 € au plus ; aucune restitution de garantie supposée
  const bp = byKey['bp-ptzx'];
  assert.equal(bp.extra_loan_amount_eur, 25000);
  assert.equal(bp.extra_loan_months, 300);
  assert.equal(bp.guarantee_refund_eur, 0);
  assert.equal(B.offerTemplates(reference, { principal: 150000, ptz_amount: 18000 })[3].offer.extra_loan_amount_eur, 18000);
  assert.equal(B.offerTemplates(reference, { principal: 150000, ptz_amount: 0 })[3].offer.extra_loan_amount_eur, 0);
  // Grilles officielles : LCL 1 % min 850 €, CIC 1 % min 400 €
  assert.equal(byKey.lcl.dossier_fees_eur, 1500);
  assert.equal(byKey.lcl.account_fees_annual_eur, 40);
  assert.equal(byKey.cic.dossier_fees_eur, 1500);
  assert.equal(byKey.cic.account_fees_annual_eur, 27);
  const small = Object.fromEntries(B.offerTemplates(reference, { principal: 30000 }).map((t) => [t.key, t.offer]));
  assert.equal(small.lcl.dossier_fees_eur, 850);
  assert.equal(small.cic.dossier_fees_eur, 400);
  // Caution Crédit Logement : même tarif dans toutes les banques partenaires
  for (const k of ['lcl', 'cic', 'sg', 'online']) {
    assert.equal(byKey[k].guarantee_kind, 'credit_logement_initio', k);
    assert.equal(byKey[k].guarantee_upfront_eur, 1900, k);
    assert.equal(byKey[k].guarantee_refund_eur, 600, k);
  }
  assert.equal(byKey.sg.modulation, 'yes');
  assert.equal(byKey.sg.transferable, 'yes');
  // Sans mode courtier : même estimation que le moteur, 1 % du montant total emprunté (150 000 + 60 000 + 30 000 €)
  assert.equal(byKey.broker.broker_fees_eur, 2400);
  assert.match(byKey.broker.notes, /estimés/);
  // Bornes de l'estimation : 1 500 € au moins, 5 000 € au plus
  const feeFor = (principal) => B.offerTemplates(reference, { principal }).find((t) => t.key === 'broker').offer.broker_fees_eur;
  assert.equal(feeFor(60000), 1500);
  assert.equal(feeFor(900000), 5000);
  // Mode courtier : le montant du mandat (ou l'estimation du moteur) est repris tel quel
  const viaMandate = B.offerTemplates(reference, cmp, { brokerFee: 1990, brokerFeeSource: 'mandat' }).find((t) => t.key === 'broker').offer;
  assert.equal(viaMandate.broker_fees_eur, 1990);
  assert.match(viaMandate.notes, /montant de votre mandat/);
  const ids = new Set(Array.from({ length: 200 }, () => B.newOfferId()));
  assert.equal(ids.size, 200);
  for (const id of ids) assert.match(id, /^[a-z0-9-]{1,40}$/);
});

test('modèles : bornes du serveur respectées quel que soit le capital', () => {
  const reference = { duration_years: 30, insurance_rate_pct: 0.3, dossier_fees_eur: 25000, guarantee_upfront_eur: 60000, guarantee_refund_eur: 70000 };
  for (const principal of [0, 1000, 5000000]) {
    for (const t of B.offerTemplates(reference, { principal, ptz_amount: principal ? 100000 : 0, action_logement_amount: 30000 })) {
      const o = t.offer;
      const ctx = `${t.key} @ ${principal}`;
      assert.ok(o.dossier_fees_eur >= 0 && o.dossier_fees_eur <= 20000, ctx);
      assert.ok(o.guarantee_upfront_eur >= 0 && o.guarantee_upfront_eur <= 50000, ctx);
      assert.ok(o.guarantee_refund_eur >= 0 && o.guarantee_refund_eur <= o.guarantee_upfront_eur, ctx);
      assert.ok(o.broker_fees_eur >= 0 && o.broker_fees_eur <= 20000, ctx);
      assert.ok(o.account_fees_annual_eur >= 0 && o.account_fees_annual_eur <= 2000, ctx);
      assert.ok(o.domiciliation_years >= 0 && o.domiciliation_years <= 10, ctx);
      assert.ok(o.extra_loan_amount_eur >= 0 && o.extra_loan_amount_eur <= 200000, ctx);
      assert.ok(o.extra_loan_amount_eur <= Math.max(principal, 0), `${ctx} : le prêt complémentaire ne dépasse pas le besoin`);
      if (o.extra_loan_amount_eur > 0) assert.ok(o.extra_loan_months >= 12 && o.extra_loan_months <= 360, ctx);
      assert.ok(o.duration_years >= 5 && o.duration_years <= 30, ctx);
    }
  }
});

test('lecture des listes : garantie et clauses limitées aux valeurs du moteur', () => {
  const previous = { id: 'x', guarantee_kind: 'unknown', modulation: 'unknown' };
  const ok = B.readOfferForm((n) => ({ guarantee_kind: 'cegc', modulation: 'yes', payment_deferral: 'no', transferable: 'unknown' }[n]), previous);
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.offer.guarantee_kind, 'cegc');
  assert.equal(ok.offer.modulation, 'yes');
  assert.equal(ok.offer.payment_deferral, 'no');
  const bad = B.readOfferForm((n) => ({ guarantee_kind: 'caution_maison', modulation: 'peut-être' }[n]), previous);
  assert.deepEqual(bad.errors, ['guarantee_kind', 'modulation']);
  assert.equal(bad.offer.guarantee_kind, 'unknown', 'valeur précédente conservée');
});

test('annuaire : chaque fiche est sourcée, datée, ouvrable et reliée à un modèle', () => {
  const server = readFileSync(new URL('../../crates/server/src/lib.rs', import.meta.url), 'utf8');
  const block = server.slice(server.indexOf('const OFFICIAL_INFO_HOSTS'), server.indexOf('];', server.indexOf('const OFFICIAL_INFO_HOSTS')));
  const allowed = new Set([...block.matchAll(/"([a-z0-9.-]+)"/g)].map((m) => m[1]));
  const templateKeys = new Set(B.offerTemplates({}, {}).map((t) => t.key));
  const allSources = [...B.DIRECTORY.flatMap((d) => d.sources), ...B.KNOWLEDGE.flatMap((k) => k.sources)];
  assert.ok(allSources.length > 20);
  for (const s of allSources) {
    assert.ok(s && s.label && s.label.length > 5, 'libellé de source');
    if (s.url) {
      const u = new URL(s.url);
      assert.equal(u.protocol, 'https:', s.url);
      assert.ok(allowed.has(u.hostname), `${u.hostname} doit être autorisé par /api/open-external`);
    }
  }
  assert.ok(!allowed.has('www.credit-logement.fr'), 'sosie de Crédit Logement exclu');
  for (const d of B.DIRECTORY) {
    assert.ok(d.facts.length >= 2 && d.ask.length >= 2 && d.sources.length >= 1, d.key);
    assert.ok(['official', 'partial'].includes(d.confidence), d.key);
    assert.ok(templateKeys.has(d.template), `${d.key} → modèle ${d.template}`);
  }
  assert.equal(B.ASK_EVERY_BANK.length, 8);
  for (const k of B.KNOWLEDGE) assert.ok(k.sources.length >= 1, k.title);
});

test('annuaire et repères : les erreurs corrigées ne reviennent pas', () => {
  const text = [
    ...B.KNOWLEDGE.map((k) => `${k.title} ${k.text}`),
    ...B.DIRECTORY.flatMap((d) => [d.name, d.role, ...d.facts.flat(), ...d.ask]),
    ...B.offerTemplates({}, { principal: 150000, ptz_amount: 40000 }).map((t) => t.offer.notes),
  ].join('\n');
  // Domiciliation : jamais « exigée » ni imposée (loi PACTE, service-public F16123)
  assert.ok(!/peut exiger que vous domiciliiez|Conseil d’État n° 413226/.test(text));
  // Banque Populaire : aucune date de fin publiée pour le PTZ+X
  const bp = B.DIRECTORY.find((d) => d.key === 'bp');
  assert.ok(bp.facts.flat().join(' ').includes('Aucune date de fin publiée'));
  assert.ok(!/(Banque Populaire|CASDEN|PTZ\+X)[^.]*31\/12\/2026/.test(text), 'pas de date de fin inventée pour le PTZ+X');
  // Indemnités : exonérations légales complètes (service-public F1669)
  assert.match(text, /changement de lieu de travail, d’une cessation forcée d’activité \(licenciement notamment\) ou d’un décès, de vous ou de votre conjoint/);
  // Mobilité bancaire : 22 jours ouvrés, livrets exclus (service-public F33881)
  assert.match(text, /22 jours ouvrés/);
  assert.match(text, /livrets et comptes à terme sont exclus/);
  // Frais : grilles officielles, plus de moyenne de comparateur
  assert.ok(!/Meilleurtaux|Selectra|Pretto|Magnolia|FrenchWeb|110 %|33 %/.test(text));
  assert.match(text, /1 % du prêt, minimum 500 €/);
  assert.match(text, /70,38 %/);
});

function sampleData(decision = 'switch') {
  const offers = [
    { id: 'lbp', bank_name: 'La Banque Postale', is_reference: true, nominal_rate_pct: 3.6, duration_years: 25, insurance_rate_pct: 0.3, insurance_basis: 'initial_capital', guarantee_kind: 'credit_logement_initio', modulation: 'yes', transferable: 'yes', notes: '<img src=x onerror=alert(1)>' },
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
    flexibility_yes: 2,
    flexibility_unknown: 1,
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
      market: { market_rate_pct: 3.72, market_duration_years: 25, source: 'Observatoire Crédit Logement/CSA, novembre 2026', reference_rate_pct: 3.6, reference_gap_pts: 0.03 },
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
  const plain = html.replace(/\u00a0/g, ' ');
  for (const k of B.KNOWLEDGE) assert.ok(plain.includes(k.title.replace(/"/g, '&quot;')), k.title);
  assert.match(html, /à 0\u00a0%/, 'pas de coupure entre un nombre et son unité');
  // Annuaire : une fiche par banque, liens vers les sources officielles, ajout direct au comparatif
  for (const d of B.DIRECTORY) assert.ok(html.includes(`data-bk-bank="${d.key}"`), d.key);
  assert.ok(html.includes('data-bk-add-template="ce-primo"'));
  assert.ok(html.includes('data-bk-link="https://www.service-public.gouv.fr/particuliers/vosdroits/F33881"'));
  assert.ok(html.includes('Les 8 questions à poser à chaque banque'));
  // Souplesse : colonne du tableau et fiche de l'offre
  assert.ok(html.includes('<th scope="col">Souplesse</th>'));
  assert.ok(html.includes('2/4 · 1 à vérifier'));
  assert.ok(html.includes('Crédit Logement Initio'));
  assert.match(html, /<select id="bk-lbp-modulation"[^>]*>[\s\S]*?<option value="yes" selected>Oui<\/option>/);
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

test('audit courtier v0.9.1 : note du modèle « courtier » fidèle aux barèmes affichés', () => {
  const t = B.offerTemplates({ duration_years: 25 }, { principal: 300000 }, { brokerFee: 4500, brokerFeeSource: 'estimation', brokerFeeRule: '1,50 % du montant total emprunté, minimum 1 000 €, maximum 6 000 €' });
  const broker = t.find((x) => x.key === 'broker');
  assert.equal(broker.offer.broker_fees_eur, 4500);
  assert.match(broker.offer.notes, /1,50 % du montant total emprunté/);
  assert.ok(!/1 % du montant total emprunté, entre 1 500 et 5 000/.test(broker.offer.notes));
  const dir = B.DIRECTORY.find((d) => d.key === 'broker');
  const facts = JSON.stringify(dir.facts);
  assert.match(facts, /R519-26|avant tout travail/);
  for (const s of dir.sources) if (/Code monétaire/.test(s.label)) assert.match(s.url || '', /^https:\/\/www\.legifrance\.gouv\.fr\//);
});

test('repères : les taux du marché viennent des barèmes, jamais d’une valeur écrite en dur (passe totale v0.11.3)', () => {
  const card = B.KNOWLEDGE.find((k) => k.title === 'Les taux du marché');
  assert.ok(card, 'carte des taux du marché');
  assert.ok(!/\d,\d{2}\s?%|octobre|novembre/.test(`${card.text || ''} ${card.sources.map((s) => s.label).join(' ')}`), 'aucun taux ni mois figé dans le code');
  const baremes = {
    market_rate_20y_pct: '3.69',
    market_rate_25y_pct: '3.72',
    market_rate_source: 'Observatoire Crédit Logement/CSA, novembre 2026 (prêts signés, hors assurance)',
  };
  const html = B.renderBanksHtml(sampleData(), { baremes }).replace(/ /g, ' ');
  assert.match(html, /3,69 % sur 20 ans, 3,72 % sur 25 ans/);
  assert.ok(html.includes('Observatoire Crédit Logement/CSA, novembre 2026'));
  assert.ok(!html.includes('octobre 2026'), 'plus de taux d’octobre');
  // Sans barèmes chargés : aucun chiffre inventé, renvoi vers l’onglet Barèmes
  const bare = B.renderBanksHtml(sampleData()).replace(/ /g, ' ');
  assert.ok(!/3,5[47] %/.test(bare));
  assert.match(bare, /onglet Barèmes/);
});

test('repères et annuaire : formulations exactes (passe totale v0.11.3)', () => {
  const text = [
    ...B.KNOWLEDGE.map((k) => `${k.title} ${k.text}`),
    ...B.DIRECTORY.flatMap((d) => [d.name, d.role, ...d.facts.flat(), ...d.ask]),
  ].join('\n');
  // Crédit Logement : Initio « pour les moins de 37 ans », sans borne basse inventée
  assert.ok(!text.includes('18 à 36 ans'));
  assert.match(text, /Initio \(moins de 37 ans\)/);
  // Prêts liés : on est dégagé des autres prêts (ANIL), ils ne « tombent » pas d’eux-mêmes
  assert.ok(!text.includes('les autres tombent aussi'));
  assert.match(text, /vous êtes dégagé des autres prêts/);
  // PTZ+X : seulement dans les Banques Populaires qui participent à l’offre
  for (const m of text.match(/PTZ\+X[^.]*\./g) || []) {
    if (/double/.test(m)) assert.match(m, /Banques Populaires qui participent à l’offre/, m);
  }
  // Courtier : la Caisse d’Épargne publie un repère, ce n’est pas son tarif
  assert.ok(!text.includes('forfait chez certains (Caisse d’Épargne)'));
  assert.equal(B.CHECKED_ON, '09/12/2026');
});
