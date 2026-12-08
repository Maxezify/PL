// Tests du mode courtier (guide et chiffres partagés) : node --test scripts/tests/broker.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const B = require('../../ui/broker.js');
const R = require('../../ui/roadmap.js');

const BAREMES = { broker_fee_pct: 1, broker_fee_min_eur: 1500, broker_fee_max_eur: 5000 };
const env = (over = {}) => ({
  kind: 'ancien_primo',
  title: 'Ancien primo',
  eligible: true,
  total_borrowed: 200000,
  ptz_amount: 0,
  action_logement_amount: 0,
  broker_fees: 0,
  ...over,
});
const profile = (over = {}) => ({ lbp_nominal_rate_pct: 3.3, target_duration_years: 25, use_broker: false, broker_fees_eur: 0, broker_fees_negotiated: false, ...over });

test('estimation : même règle et mêmes valeurs par défaut que le moteur Rust', () => {
  const domain = readFileSync(new URL('../../crates/domain/src/lib.rs', import.meta.url), 'utf8');
  const def = (name) => Number((domain.match(new RegExp(`${name}: dec!\\(([0-9.]+)\\)`)) || [])[1]);
  assert.equal(def('broker_fee_pct'), 1);
  assert.equal(def('broker_fee_min_eur'), 1500);
  assert.equal(def('broker_fee_max_eur'), 5000);
  const finance = readFileSync(new URL('../../crates/finance/src/lib.rs', import.meta.url), 'utf8');
  assert.match(finance, /pub fn broker_fees\(/, 'règle du moteur présente');
  assert.match(finance, /\.clamp\(min, max\)/, 'estimation bornée par le minimum et le maximum');

  assert.equal(B.estimateFee(200000, BAREMES), 2000);
  assert.equal(B.estimateFee(100000, BAREMES), 1500, 'minimum');
  assert.equal(B.estimateFee(900000, BAREMES), 5000, 'maximum');
  assert.equal(B.estimateFee(0, BAREMES), 0, 'aucun prêt, aucun honoraire');
  assert.equal(B.estimateFee(123456, {}), 1500, 'valeurs par défaut sans barèmes');
  assert.equal(B.estimateFee(345678, {}), 3456.78, 'arrondi au centime');
  assert.equal(B.estimateFee(300000, { broker_fee_pct: 1.5, broker_fee_min_eur: 0, broker_fee_max_eur: 20000 }), 4500);
  assert.equal(B.estimateFee(300000, { broker_fee_pct: 1, broker_fee_min_eur: 6000, broker_fee_max_eur: 5000 }), 6000, 'maximum inférieur au minimum : le minimum l’emporte, comme dans le moteur');
});

test('chiffres : honoraires du moteur, du mandat ou de l’estimation, et seuil de rentabilité exact', () => {
  // Mode courtier actif : montant calculé par le moteur (déjà dans l'enveloppe)
  const active = B.brokerFigures({ profile: profile({ use_broker: true }), envelope: env({ broker_fees: 2000 }), baremes: BAREMES });
  assert.equal(active.active, true);
  assert.equal(active.fee, 2000);
  assert.equal(active.feeSource, 'estimation');
  // Montant du mandat saisi, mode inactif : repris pour chiffrer ce que coûterait le courtier
  const mandate = B.brokerFigures({ profile: profile({ broker_fees_negotiated: true, broker_fees_eur: 2490 }), envelope: env(), baremes: BAREMES });
  assert.equal(mandate.fee, 2490);
  assert.equal(mandate.feeSource, 'mandat');
  // Ni l'un ni l'autre : estimation des barèmes sur le montant total emprunté (PTZ et Action Logement compris)
  const est = B.brokerFigures({ profile: profile(), envelope: env({ total_borrowed: 250000, ptz_amount: 60000, action_logement_amount: 30000 }), baremes: BAREMES });
  assert.equal(est.fee, 2500);
  assert.equal(est.mainLoan, 160000, 'le gain de taux ne porte que sur le prêt principal');

  // Seuil : le plus petit gain (au centième de point) dont l'économie couvre les honoraires
  const interest = (p, r, y) => {
    const n = y * 12;
    const i = r / 100 / 12;
    return (p * i) / (1 - Math.pow(1 + i, -n)) * n - p;
  };
  for (const [fee, rate, years] of [[2000, 3.3, 25], [1500, 3.1, 20], [5000, 4, 25], [3200, 2.9, 15]]) {
    const f = B.brokerFigures({ profile: profile({ use_broker: true, lbp_nominal_rate_pct: rate, target_duration_years: years }), envelope: env({ broker_fees: fee }), baremes: BAREMES });
    const gain = (pts) => interest(f.mainLoan, rate, years) - interest(f.mainLoan, rate - pts, years);
    assert.ok(f.breakEvenPts > 0, `${fee}/${rate}/${years}`);
    // Approximation linéaire du simulateur (0,10 point × n), prudente : jamais en dessous du seuil exact arrondi
    assert.ok(gain(f.breakEvenPts) >= fee * 0.995, `${fee} € couverts par ${f.breakEvenPts} point`);
    assert.ok(gain(f.breakEvenPts - 0.02) < fee, `${fee} € non couverts juste en dessous`);
  }
  // Sans taux : pas de seuil chiffré, pas d'erreur
  const noRate = B.brokerFigures({ profile: profile({ lbp_nominal_rate_pct: 0 }), envelope: env(), baremes: BAREMES });
  assert.equal(noRate.breakEvenPts, null);
  // Même formule que la feuille de route
  const rm = R.buildRoadmap({
    today: '2026-12-01',
    profile: { ...profile({ use_broker: true }), total_savings: 45000, safety_cushion: 6000 },
    envelopes: [env({ broker_fees: 2000, max_purchase_price: 200000 })],
    opportunities: [],
    progress: { route: 'ancien', steps: {} },
  });
  const f = B.brokerFigures({ profile: profile({ use_broker: true }), envelope: env({ broker_fees: 2000 }), baremes: BAREMES });
  assert.equal(rm.money.brokerFee, f.fee);
  assert.equal(rm.money.brokerBreakEven, f.breakEvenPts, 'même seuil dans la feuille de route et le guide');
});

test('guide : déroulement, choix, services, valeur et règles, sourcés', () => {
  const g = B.buildBrokerGuide({ profile: profile({ use_broker: true }), envelope: env({ broker_fees: 2000 }), baremes: BAREMES, bankName: 'La Banque Postale' });
  assert.deepEqual(g.sections.map((s) => s.id), ['quoi', 'deroulement', 'choisir', 'services', 'valeur', 'regles', 'utile']);
  const section = (id) => g.sections.find((s) => s.id === id);
  assert.ok(section('deroulement').steps.length >= 8, 'déroulement détaillé');
  assert.ok(section('choisir').checklist.length >= 8, 'grille de choix');
  assert.ok(section('services').table.length >= 7, 'services possibles');
  for (const row of section('services').table) assert.equal(row.length, 3);
  const all = JSON.stringify(g);
  for (const must of [/ORIAS/, /ACPR/, /mandat/, /L519-6/, /versement effectif des fonds/, /TAEG/, /12 février 2014/, /11e jour/, /Action Logement/, /0,10 point/]) {
    assert.match(all, must);
  }
  assert.ok(!/\bundefined\b|NaN|\[object /.test(all));
  for (const s of g.sections) assert.ok(s.sources && s.sources.length >= 1, `${s.id} sans source`);
  assert.equal(g.checkedOn, B.CHECKED_ON);
  assert.match(B.CHECKED_ON, /^\d{2}\/\d{2}\/\d{4}$/);
});

test('guide : chaque lien ouvre un domaine autorisé par le serveur', () => {
  const server = readFileSync(new URL('../../crates/server/src/lib.rs', import.meta.url), 'utf8');
  const block = server.slice(server.indexOf('const OFFICIAL_INFO_HOSTS'), server.indexOf('];', server.indexOf('const OFFICIAL_INFO_HOSTS')));
  const allowed = new Set([...block.matchAll(/"([a-z0-9.-]+)"/g)].map((m) => m[1]));
  for (const s of Object.values(B.SOURCES)) {
    assert.ok(s.label.length > 5);
    if (!s.url) continue;
    const u = new URL(s.url);
    assert.equal(u.protocol, 'https:', s.url);
    assert.ok(allowed.has(u.hostname), `${u.hostname} doit être autorisé par /api/open-external`);
  }
});

test('rendu : état du mode, chiffres, liens et échappement', () => {
  const on = B.renderBrokerGuideHtml(
    B.buildBrokerGuide({ profile: profile({ use_broker: true }), envelope: env({ broker_fees: 2000 }), baremes: BAREMES, bankName: '<img src=x onerror=alert(1)>' }),
    { open: true, idPrefix: 'banks' }
  );
  assert.match(on, /<details class="panel br-guide" data-broker-guide="banks" open>/);
  assert.match(on, /Mode courtier activé/);
  assert.match(on, /2 000 € d’honoraires/);
  assert.ok(!on.includes('<img'), 'nom de banque échappé');
  assert.ok(!/<[^>]+\son[a-z]+=/i.test(on), 'aucun gestionnaire en ligne (CSP)');
  assert.match(on, /data-broker-link="https:\/\/www\.service-public\.gouv\.fr\/particuliers\/vosdroits\/F2456"/);
  assert.match(on, /<th scope="col">Service<\/th>/);
  const off = B.renderBrokerGuideHtml(B.buildBrokerGuide({ profile: profile(), envelope: env(), baremes: BAREMES }), {});
  assert.match(off, /Mode courtier désactivé/);
  assert.match(off, /Coût estimé pour votre plan : 2 000 €/);
  assert.ok(!/ open>/.test(off.split('\n')[0]), 'replié par défaut hors mode courtier');
  const none = B.buildBrokerGuide({ profile: profile({ use_broker: true }), envelope: null, baremes: BAREMES });
  assert.equal(none.figures.fee, 0);
  assert.match(none.feeLine, /Aucun prêt/);
});

test('audit v0.9.1 : règles citées au plus près des textes (R519-26, L519-6-1, L313-14 et L313-15), liens Légifrance', () => {
  const g = B.buildBrokerGuide({ profile: profile({ use_broker: true }), envelope: env({ broker_fees: 2000 }), baremes: BAREMES });
  const all = JSON.stringify(g);
  // Accord écrit sur les frais AVANT tout travail sur le dossier (R519-26), pas « avant le contrat de crédit »
  assert.match(all, /R519-26/);
  assert.match(all, /avant (?:qu’il ne commence|de commencer) à travailler sur votre dossier/);
  assert.ok(!/Avant la signature du contrat de crédit, vous convenez/.test(all), 'moment de l’accord écrit inexact');
  // Exception du conseil indépendant : L519-6-1, définie par L313-14 et L313-15 (payé par l'emprunteur seul)
  assert.match(all, /L519-6-1/);
  assert.match(all, /L313-14/);
  assert.ok(!/distinct du courtage/.test(all), 'condition inventée retirée');
  assert.ok(!/écrit obligatoire : sans lui, pas de courtier/.test(all), 'affirmation non sourcée retirée');
  // Réforme du 20/11/2026 : interdiction maintenue, dite telle quelle
  assert.match(all, /20 novembre 2026/);
  // Chaque texte de loi cité a son lien Légifrance
  const legal = Object.values(B.SOURCES).filter((s) => /Code (?:monétaire|de la consommation)/.test(s.label));
  assert.ok(legal.length >= 4, 'L519-6, L519-6-1, R519-26, Code de la consommation');
  for (const s of legal) assert.match(s.url || '', /^https:\/\/www\.legifrance\.gouv\.fr\//, s.label);
  const regles = g.sections.find((s) => s.id === 'regles');
  for (const key of ['cmf', 'cmfConseil', 'cmfFrais', 'consoCredit']) assert.ok(regles.sources.includes(B.SOURCES[key]), key);
});

test('audit v0.9.1 : honoraires à 0 € avec un prêt, jamais présentés comme « aucun prêt »', () => {
  const zeroMandate = B.buildBrokerGuide({ profile: profile({ use_broker: true, broker_fees_negotiated: true, broker_fees_eur: 0 }), envelope: env(), baremes: BAREMES });
  assert.equal(zeroMandate.figures.fee, 0);
  assert.ok(!/Aucun prêt/.test(zeroMandate.feeLine), zeroMandate.feeLine);
  assert.match(zeroMandate.feeLine, /0 €/);
  const zeroGrid = B.buildBrokerGuide({ profile: profile({ use_broker: true }), envelope: env(), baremes: { broker_fee_pct: 0, broker_fee_min_eur: 0, broker_fee_max_eur: 0 } });
  assert.ok(!/Aucun prêt/.test(zeroGrid.feeLine), zeroGrid.feeLine);
  const noLoan = B.buildBrokerGuide({ profile: profile({ use_broker: true }), envelope: env({ total_borrowed: 0 }), baremes: BAREMES });
  assert.match(noLoan.feeLine, /Aucun prêt/);
});
