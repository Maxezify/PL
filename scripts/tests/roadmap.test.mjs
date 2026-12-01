// Tests de la feuille de route : node --test scripts/tests/roadmap.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const R = require('../../ui/roadmap.js');
const { addDays, daysBetween, parseIso, totalInterest, nextQuarterStart } = R.utils;

const TODAY = '2026-12-01';

function envelope(kind, over = {}) {
  return {
    kind,
    eligible: true,
    ineligibility_reason: null,
    max_purchase_price: 180000,
    notary_fees: 13000,
    guarantee_upfront: 1800,
    dossier_fees: 500,
    down_payment_used: 39000,
    total_borrowed: 160000,
    ptz_amount: 0,
    action_logement_amount: 0,
    monthly_loan_payment: 780,
    estimated_brs_fee: 0,
    estimated_owner_charges_monthly: 150,
    ...over,
  };
}

function station(id, score, over = {}) {
  const { station: stationOver = {}, ...rest } = over;
  return {
    score,
    station: {
      id,
      name: id,
      lines: ['M14'],
      minutes_to_paris_center: 18,
      median_t2_price_per_m2: 4500,
      dvf_t2_q1_price_per_m2: 4000,
      dvf_t2_q3_price_per_m2: 5000,
      has_existing_rail_today: true,
      ...stationOver,
    },
    buyable_m2_ancien: 38,
    buyable_m2_neuf: 36,
    buyable_m2_brs: 55,
    accessible_ancien: true,
    accessible_neuf: true,
    accessible_brs: true,
    ...rest,
  };
}

function baseInput(over = {}) {
  return {
    today: TODAY,
    profile: {
      total_savings: 45000,
      safety_cushion: 6000,
      current_rent: 950,
      current_tenant_insurance_monthly: 12,
      lbp_nominal_rate_pct: 3.3,
      target_duration_years: 25,
      insurance_rate_pct: 0.34,
      delegation_insurance_rate_pct: 0.12,
      min_surface_m2: 34,
      private_sector_action_logement: true,
    },
    envelopes: [
      envelope('ancien_primo', { max_purchase_price: 172000 }),
      envelope('neuf_vefa', { max_purchase_price: 216000, ptz_amount: 60000, action_logement_amount: 30000, total_borrowed: 205000, notary_fees: 5000 }),
      envelope('neuf_tva55', { max_purchase_price: 230000, ptz_amount: 60000, action_logement_amount: 30000 }),
      envelope('neuf_brs', { max_purchase_price: 201000, ptz_amount: 60000, action_logement_amount: 30000, estimated_brs_fee: 80, total_borrowed: 190000 }),
    ],
    opportunities: [
      station('villejuif-gustave-roussy', 96, { station: { lines: ['M14', 'M15 Sud'] } }),
      station('lhay-les-roses', 95),
      station('hopital-bicetre', 91),
      station('chevilly-larue', 91),
      station('maison-blanche', 83, { accessible_ancien: false, accessible_neuf: false, buyable_m2_ancien: 22, buyable_m2_neuf: 20, buyable_m2_brs: 31, accessible_brs: false }),
      station('thiais-orly', 79),
    ],
    listings: [{ status: 'visite' }, { status: 'favori' }, { status: 'nouveau' }],
    checklist: [
      { id: 'payslips', stage: 'Avant RDV LBP', completed: true },
      { id: 'tax-notices', stage: 'Avant RDV LBP', completed: false },
      { id: 'compromis', stage: 'Dès compromis', completed: false },
    ],
    progress: { steps: {} },
    ...over,
  };
}

const allSteps = (model) => model.phases.flatMap((p) => p.steps);
const stepIds = (model) => allSteps(model).map((s) => s.id);

test('dates : analyse stricte, ajouts de jours et trimestre suivant', () => {
  assert.equal(parseIso('2027-02-30'), null);
  assert.equal(parseIso('15/07/2027'), null);
  assert.equal(addDays('2026-12-01', 31), '2027-01-01');
  assert.equal(addDays('2027-03-27', 7), '2027-04-03'); // passage à l'heure d'été sans décalage
  assert.equal(daysBetween('2026-12-01', '2027-06-29'), 210);
  assert.equal(nextQuarterStart('2026-12-01'), '2027-01-01');
  assert.equal(nextQuarterStart('2027-03-31'), '2027-04-01');
  assert.equal(nextQuarterStart('2027-04-01'), '2027-07-01');
});

test('intérêts d’un prêt amortissable : valeur de référence', () => {
  // 100 000 € à 3 % sur 20 ans : mensualité 554,60 €, intérêts 33 103,90 €
  assert.ok(Math.abs(totalInterest(100000, 3, 20) - 33103.9) < 1);
  assert.equal(totalInterest(0, 3, 20), 0);
  assert.equal(totalInterest(100000, 0, 20), 0);
});

test('les échéances restent ancrées sur la date de départ enregistrée', () => {
  const day0 = R.buildRoadmap(baseInput({ progress: { start_date: TODAY, steps: {} } }));
  const day30 = R.buildRoadmap(baseInput({ today: addDays(TODAY, 30), progress: { start_date: TODAY, steps: {} } }));
  const due = (m, id) => allSteps(m).find((s) => s.id === id).due;
  assert.equal(due(day0, 'rdv-banque'), due(day30, 'rdv-banque'));
  assert.equal(day0.target, day30.target, 'la date cible par défaut ne glisse pas');
  // Une date de départ dans le futur (horloge modifiée) est ignorée
  const future = R.buildRoadmap(baseInput({ progress: { start_date: '2030-01-01', steps: {} } }));
  assert.equal(future.start, TODAY);
});

test('date cible par défaut à 7 mois, dates clés triées et futures', () => {
  const m = R.buildRoadmap(baseInput());
  assert.equal(m.target, addDays(TODAY, R.constants.DEFAULT_LEAD_DAYS));
  assert.equal(m.targetIsDefault, true);
  const dates = m.keyDates.map((d) => d.date);
  assert.deepEqual(dates, [...dates].sort());
  assert.ok(dates.every((d) => d >= TODAY));
  assert.ok(m.keyDates.some((d) => d.date === R.constants.PTZ_OFFER_DEADLINE), 'fin du PTZ affichée');
  // PTZ : offre émise ~35 j avant l'acte (juin 2027) → revenu fiscal 2025
  assert.ok(m.keyDates.find((d) => /offre de prêt/.test(d.label) && /RFR|revenu fiscal de référence 2025/.test(d.detail)));
});

test('piste automatique : la plus grande surface, avec une piste parallèle', () => {
  const m = R.buildRoadmap(baseInput());
  assert.equal(m.route, 'brs', 'le BRS achète le plus de m² ici');
  assert.equal(m.parallel, 'ancien', 'l’ancien est préféré en parallèle à surface proche');
  assert.match(m.routeReason, /surface/);

  const chosen = R.buildRoadmap(baseInput({ progress: { route: 'ancien', steps: {} } }));
  assert.equal(chosen.route, 'ancien');
  assert.equal(chosen.routeChoice, 'ancien');
});

test('les étapes suivent la piste : neuf/BRS d’un côté, copropriété ancienne de l’autre', () => {
  const ancien = R.buildRoadmap(baseInput({
    envelopes: baseInput().envelopes.map((e) => (e.kind === 'ancien_primo' ? e : { ...e, eligible: false, ineligibility_reason: 'Plafonds dépassés' })),
  }));
  assert.equal(ancien.route, 'ancien');
  assert.equal(ancien.parallel, null);
  const ids = stepIds(ancien);
  assert.ok(ids.includes('docs-copro') && ids.includes('conditions-suspensives'));
  assert.ok(!ids.includes('contrat-reservation') && !ids.includes('livraison-reserves') && !ids.includes('taxe-fonciere-h1'));

  const brs = R.buildRoadmap(baseInput());
  const bIds = stepIds(brs);
  assert.ok(bIds.includes('contrat-reservation') && bIds.includes('neuf-programmes') && bIds.includes('obligations-aides'));
  // Piste parallèle « ancien » : ses étapes de négociation et de copropriété restent présentes
  assert.ok(bIds.includes('docs-copro') && bIds.includes('conditions-suspensives'));
});

test('identifiants d’étape uniques et conformes à la validation du serveur', () => {
  for (const route of ['ancien', 'neuf', 'brs']) {
    const m = R.buildRoadmap(baseInput({ progress: { route, steps: {} } }));
    const ids = stepIds(m);
    assert.equal(new Set(ids).size, ids.length, `doublon en piste ${route}`);
    assert.ok(ids.length <= 200);
    for (const id of ids) assert.match(id, /^[a-z0-9-]{1,48}$/);
  }
});

test('avancement : étapes faites, en retard et prochaine action', () => {
  const m0 = R.buildRoadmap(baseInput());
  const first = allSteps(m0).find((s) => s.id === 'apport-matelas');
  assert.equal(m0.stats.done, 0);
  assert.equal(m0.stats.next.id, first.id, 'la prochaine action est l’échéance la plus proche');

  const later = addDays(TODAY, 20);
  const m = R.buildRoadmap(baseInput({
    today: later,
    progress: { start_date: TODAY, steps: { 'apport-matelas': { done: true, done_at: TODAY, note: 'ok' } } },
  }));
  assert.equal(m.stats.done, 1);
  assert.ok(m.stats.overdue >= 3, 'les étapes de la phase Fondations sont en retard');
  const done = allSteps(m).find((s) => s.id === 'apport-matelas');
  assert.equal(done.done, true);
  assert.equal(done.overdue, false);
  assert.equal(m.stats.pct, Math.round((1 / m.stats.total) * 100));
});

test('alertes : délai trop court, PTZ hors délai, apport insuffisant', () => {
  const short = R.buildRoadmap(baseInput({ progress: { target_date: addDays(TODAY, 60), steps: {} } }));
  assert.ok(short.warnings.some((w) => /trop court/.test(w)));

  const late = R.buildRoadmap(baseInput({ progress: { target_date: '2028-03-15', steps: {} } }));
  assert.ok(late.warnings.some((w) => /fin du PTZ/.test(w)));

  const poor = R.buildRoadmap(baseInput({ profile: { ...baseInput().profile, total_savings: 10000, safety_cushion: 6000 } }));
  assert.ok(poor.warnings.some((w) => /ne couvre pas les frais/.test(w)));
});

test('chiffres personnels : apport, gain d’un dixième de point, assurance', () => {
  const m = R.buildRoadmap(baseInput({ progress: { route: 'ancien', steps: {} } }));
  assert.equal(m.money.apport, 39000);
  const main = 160000;
  const expected = totalInterest(main, 3.3, 25) - totalInterest(main, 3.2, 25);
  assert.ok(Math.abs(m.money.saving10bp - expected) < 0.01);
  assert.ok(m.money.saving10bp > 2000 && m.money.saving10bp < 4000);
  assert.ok(Math.abs(m.money.insuranceSaving - (160000 * 0.22 * 25) / 100) < 0.01);
});

test('rendu HTML : complet, échappé, sans valeur indéfinie', () => {
  const input = baseInput({
    progress: { steps: { 'rdv-banque': { done: false, note: '<script>alert(1)</script> & « taux »' } } },
  });
  const m = R.buildRoadmap(input);
  const html = R.renderRoadmapHtml(m, { openIds: new Set(['rdv-banque']) });
  assert.ok(!html.includes('<script>alert(1)</script>'));
  assert.ok(html.includes('&lt;script&gt;alert(1)&lt;/script&gt; &amp; « taux »'));
  assert.ok(!/undefined|NaN|\[object Object\]/.test(html), 'aucune valeur indéfinie dans le rendu');
  for (const id of stepIds(m)) assert.ok(html.includes(`data-rm-step="${id}"`), id);
  // L'étape ouverte n'est pas masquée, les autres le sont
  assert.match(html, /data-rm-step="rdv-banque"[\s\S]*?<div class="rm-step-body" >/);
  assert.ok(html.includes('Coups audacieux') && html.includes('Règles d’or') && html.includes('Dates clés'));
});

test('profil vide ou gares absentes : pas d’exception', () => {
  const m = R.buildRoadmap({ today: TODAY, profile: {}, envelopes: [], opportunities: [], listings: [], checklist: [], progress: {} });
  assert.ok(m.phases.length >= 5);
  assert.ok(m.warnings.length >= 1);
  const html = R.renderRoadmapHtml(m);
  assert.ok(!/undefined|NaN/.test(html));
});
