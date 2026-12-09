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

/* ------------------------------------------------------------------ v0.7 : changer de banque, textes détaillés */

import { readFileSync } from 'node:fs';

function bankComparison(decision, over = {}) {
  const titles = {
    incomplete: 'Comparaison à compléter',
    stay: 'Rester chez La Banque Postale',
    negotiate: 'Négocier avec La Banque Postale grâce à l’offre Caisse d’Épargne',
    switch: 'Changer pour Caisse d’Épargne : 3 100 € d’économie sur 10 ans',
  };
  return {
    book: { offers: [] },
    comparison: {
      horizon_years: 10,
      reference_id: 'ref',
      best_id: decision === 'stay' || decision === 'incomplete' ? 'ref' : 'ce',
      break_even_reference_rate_pct: decision === 'negotiate' || decision === 'switch' ? '3.05' : null,
      switch_threshold_eur: '1000.00',
      recommendation: { decision, title: titles[decision], details: ['Premier détail.', 'Deuxième détail.'] },
      results: [
        { id: 'ref', bank_name: 'La Banque Postale', is_reference: true, complete: true, gain_vs_reference: '0', gain_vs_reference_at_horizon: '0' },
        { id: 'ce', bank_name: 'Caisse d’Épargne', is_reference: false, complete: true, gain_vs_reference: '5200.00', gain_vs_reference_at_horizon: '3100.00' },
      ],
      ...over,
    },
  };
}

const SWITCH_ONLY = ['banque-accord-nouvelle', 'banque-notaire', 'banque-aides', 'banque-assurance', 'banque-offre', 'banque-compte'];
const step = (m, id) => allSteps(m).find((s) => s.id === id);

test('résumé du comparateur : absent, incomplet ou chiffré', () => {
  const none = R.summariseBank(null);
  assert.equal(none.available, false);
  assert.equal(none.decision, 'unknown');
  const weird = R.summariseBank({ comparison: { recommendation: { decision: 'autre', title: 'x', details: 'pas un tableau' }, results: null } });
  assert.equal(weird.decision, 'unknown');
  assert.deepEqual(weird.details, []);
  const s = R.summariseBank(bankComparison('switch'));
  assert.equal(s.decision, 'switch');
  assert.equal(s.referenceName, 'La Banque Postale');
  assert.equal(s.bestName, 'Caisse d’Épargne');
  assert.equal(s.gainHorizon, 3100);
  assert.equal(s.breakEven, 3.05);
  assert.equal(s.threshold, 1000);
  assert.equal(s.offers, 1);
  // La clé « comparison » seule est aussi acceptée
  assert.equal(R.summariseBank(bankComparison('stay').comparison).decision, 'stay');
  // La meilleure offre ne peut pas être la référence elle-même
  assert.equal(R.summariseBank(bankComparison('stay')).bestName, null);
});

test('chapitre « Changer de banque ? » : facultatif tant que le verdict n’est pas « Changer »', () => {
  for (const decision of [undefined, 'incomplete', 'stay', 'negotiate']) {
    const m = R.buildRoadmap(baseInput(decision ? { bankComparison: bankComparison(decision) } : {}));
    const phase = m.phases.find((p) => p.id === 'p6-banque');
    assert.ok(phase, `chapitre présent (${decision})`);
    assert.ok(step(m, 'banque-decision') && !step(m, 'banque-decision').optional);
    assert.ok(step(m, 'banque-negocier') && !step(m, 'banque-negocier').optional);
    for (const id of SWITCH_ONLY) {
      const s = step(m, id);
      assert.ok(s, `${id} présent (${decision})`);
      assert.equal(s.optional, true, `${id} facultatif (${decision})`);
      assert.equal(s.kind, 'option');
      assert.equal(s.overdue, false);
    }
    // Les étapes facultatives ne comptent ni dans le total ni dans la prochaine action
    const required = allSteps(m).filter((s) => !s.optional).length;
    assert.equal(m.stats.total, required);
    assert.ok(!SWITCH_ONLY.includes(m.stats.next.id));
  }
  const sw = R.buildRoadmap(baseInput({ bankComparison: bankComparison('switch') }));
  for (const id of SWITCH_ONLY) {
    const s = step(sw, id);
    assert.equal(s.optional, false, `${id} obligatoire si le verdict est « Changer »`);
    assert.equal(s.kind, 'must');
  }
  assert.equal(sw.stats.total, allSteps(sw).length);
  assert.ok(sw.boldMoves.some((b) => b.id === 'bold-switch'));
  assert.match(step(sw, 'banque-accord-nouvelle').title, /Caisse d’Épargne/);
  // Une étape facultative cochée compte comme faite
  const ticked = R.buildRoadmap(baseInput({ bankComparison: bankComparison('stay'), progress: { steps: { 'banque-compte': { done: true } } } }));
  assert.equal(ticked.stats.done, 1);
  assert.equal(ticked.stats.total, allSteps(ticked).filter((s) => !s.optional).length + 1);
});

test('chapitre banque : verdict, taux d’équilibre et dates clés repris du comparateur', () => {
  const m = R.buildRoadmap(baseInput({ bankComparison: bankComparison('negotiate') }));
  const intro = m.phases.find((p) => p.id === 'p6-banque').intro.join(' ');
  assert.match(intro, /Négocier avec La Banque Postale/);
  assert.match(intro, /facultatives/);
  assert.match(step(m, 'banque-negocier').why, /3,05 %/);
  assert.ok(step(m, 'banque-decision').actions.some((a) => a === 'Comparateur : Premier détail.'));
  assert.ok(m.keyDates.some((d) => /Présenter l’offre Caisse d’Épargne à La Banque Postale/.test(d.label) && /3,05/.test(d.detail)));
  assert.ok(!m.keyDates.some((d) => /Accord écrit de/.test(d.label)), 'pas de date de changement si le verdict est « Négocier »');
  const sw = R.buildRoadmap(baseInput({ bankComparison: bankComparison('switch') }));
  assert.ok(sw.keyDates.some((d) => d.label === 'Accord écrit de Caisse d’Épargne'));
  assert.match(sw.phases.find((p) => p.id === 'p6-banque').intro.join(' '), /datées/);
  const unknown = R.buildRoadmap(baseInput());
  assert.match(unknown.phases.find((p) => p.id === 'p6-banque').intro.join(' '), /pas encore été ouvert/);
});

test('aides reprises par la nouvelle banque seulement si le plan en contient', () => {
  const brs = R.buildRoadmap(baseInput({ bankComparison: bankComparison('switch') }));
  const aides = step(brs, 'banque-aides');
  assert.ok(aides.actions.some((a) => /PTZ/.test(a)) && aides.actions.some((a) => /Action Logement/.test(a)));
  const ancienOnly = R.buildRoadmap(baseInput({
    bankComparison: bankComparison('switch'),
    profile: { ...baseInput().profile, private_sector_action_logement: false },
    envelopes: baseInput().envelopes.map((e) => (e.kind === 'ancien_primo' ? e : { ...e, eligible: false })),
  }));
  assert.equal(step(ancienOnly, 'banque-aides'), undefined, 'ni PTZ ni Action Logement : étape inutile');
  assert.ok(!step(ancienOnly, 'banque-accord-nouvelle').actions.some((a) => /PTZ/.test(a)));
});

test('prêts jeunes à 0 % proposés seulement aux moins de 36 ans avec PTZ', () => {
  const young = step(R.buildRoadmap(baseInput()), 'concurrence-banques');
  assert.ok(young.actions.some((a) => /Primo Jeunes/.test(a) && /PTZ\+X/.test(a)));
  const older = step(R.buildRoadmap(baseInput({ profile: { ...baseInput().profile, age_bracket: 'over36' } })), 'concurrence-banques');
  assert.ok(!older.actions.some((a) => /Primo Jeunes/.test(a)));
  const ancien = step(R.buildRoadmap(baseInput({ envelopes: baseInput().envelopes.map((e) => (e.kind === 'ancien_primo' ? e : { ...e, eligible: false })) })), 'concurrence-banques');
  assert.ok(!ancien.actions.some((a) => /Primo Jeunes/.test(a)), 'pas de PTZ dans l’ancien en zone A');
});

test('chaque chapitre a une introduction et chaque étape une explication', () => {
  for (const route of ['ancien', 'neuf', 'brs']) {
    for (const decision of ['stay', 'switch']) {
      const m = R.buildRoadmap(baseInput({ progress: { route, steps: {} }, bankComparison: bankComparison(decision) }));
      for (const ph of m.phases) {
        assert.ok(Array.isArray(ph.intro) && ph.intro.length >= 1, `intro ${ph.id}`);
        for (const p of ph.intro) assert.ok(typeof p === 'string' && p.length > 60, `intro ${ph.id}`);
        for (const s of ph.steps) {
          assert.ok(Array.isArray(s.details) && s.details.length >= 1, `détails ${s.id}`);
          for (const p of s.details) assert.ok(typeof p === 'string' && p.length > 60, `détails ${s.id}`);
        }
      }
    }
  }
});

test('règles corrigées : aucune ancienne formulation inexacte', () => {
  const texts = [];
  for (const route of ['ancien', 'neuf', 'brs']) {
    const m = R.buildRoadmap(baseInput({ progress: { route, steps: {} }, bankComparison: bankComparison('switch') }));
    texts.push(JSON.stringify(m));
    texts.push(R.renderRoadmapHtml(m));
  }
  const all = texts.join('\n');
  assert.ok(!/livraison est prévue dans l’année/.test(all), 'dépôt VEFA : c’est la signature de l’acte qui compte');
  assert.ok(/si l’acte de vente est signé dans l’année/.test(all));
  assert.ok(!/complet sous 10 jours/.test(all) && !/Souvent exigé sous 10 jours/.test(all), 'le dépôt sous 10 jours n’est pas une obligation');
  assert.ok(/12 février 2014/.test(all));
  assert.ok(!/Banque Populaire[^.]*31\/12\/2026/.test(all), 'PTZ+X : aucune date de fin publiée');
  assert.ok(/sans date de fin publiée/.test(all));
  assert.ok(/22 jours ouvrés/.test(all) && /livrets et comptes à terme/i.test(all));
  assert.ok(/10 ans/.test(all) && /domiciliation/.test(all));
  assert.ok(/1589-1/.test(all), 'offre d’achat avec versement nulle');
  assert.ok(/L519-6/.test(all), 'courtier payé seulement après obtention du prêt');
  assert.ok(!/\bundefined\b|NaN/.test(all));
});

test('liens officiels : uniquement des domaines autorisés par le serveur', () => {
  const src = readFileSync(new URL('../../crates/server/src/lib.rs', import.meta.url), 'utf8');
  const block = src.slice(src.indexOf('const OFFICIAL_INFO_HOSTS'), src.indexOf('];', src.indexOf('const OFFICIAL_INFO_HOSTS')));
  const hosts = new Set([...block.matchAll(/"([a-z0-9.-]+)"/g)].map((x) => x[1]));
  assert.ok(hosts.size > 10);
  for (const [route, useBroker] of ['ancien', 'neuf', 'brs'].flatMap((r) => [[r, false], [r, true]])) {
    const m = R.buildRoadmap(baseInput({ progress: { route, steps: {} }, bankComparison: bankComparison('switch'), profile: { ...baseInput().profile, use_broker: useBroker } }));
    for (const s of allSteps(m)) {
      for (const l of s.links || []) {
        const u = new URL(l.url);
        assert.equal(u.protocol, 'https:', l.url);
        assert.ok(hosts.has(u.hostname), `${u.hostname} doit être autorisé (${s.id})`);
      }
      if (s.tab) assert.ok(R.constants.STEP_TABS[s.tab], `onglet ${s.tab}`);
    }
  }
});

test('rendu : introductions, explications, étapes facultatives et boutons d’onglet', () => {
  const m = R.buildRoadmap(baseInput({ bankComparison: bankComparison('stay') }));
  const html = R.renderRoadmapHtml(m, { openIds: new Set(['banque-compte', 'concurrence-banques']) });
  assert.ok(html.includes('class="rm-phase-intro"'));
  assert.ok(html.includes('Pour comprendre'));
  assert.ok(html.includes('data-rm-phase="p6-banque"'));
  assert.match(html, /data-rm-step="banque-compte"[^>]*|is-optional/);
  assert.ok(html.includes('rm-chip-optional'));
  assert.ok(html.includes('Si vous changez'));
  assert.match(html, /\+ \d+ facultatives?/);
  assert.ok(html.includes('data-rm-view="banks"'));
  for (const [, tab] of html.matchAll(/data-rm-view="([^"]+)"/g)) assert.ok(R.constants.STEP_TABS[tab], tab);
  assert.ok(!/undefined|NaN|\[object Object\]/.test(html));
  // Les textes venant du comparateur (saisis par l'utilisateur) sont échappés
  const evil = bankComparison('switch');
  evil.comparison.results[1].bank_name = '<img src=x onerror=alert(1)>';
  evil.comparison.recommendation.title = '<b>titre</b>';
  const html2 = R.renderRoadmapHtml(R.buildRoadmap(baseInput({ bankComparison: evil })));
  assert.ok(!html2.includes('<img src=x') && !html2.includes('<b>titre</b>'));
  assert.ok(html2.includes('&lt;img src=x onerror=alert(1)&gt;'));
});

test('typographie : espaces insécables dans les montants et les unités, jamais dans les notes', () => {
  assert.equal(R.nbsp('entre 600 et 2 500 €'), 'entre 600 et 2 500 €');
  assert.equal(R.nbsp('22 jours ouvrés, 10 ans, 1 %, dans 45 j'), '22 jours ouvrés, 10 ans, 1 %, dans 45 j');
  assert.equal(R.nbsp('en 2026 et 2027, 3 derniers relevés, 5 janvier'), 'en 2026 et 2027, 3 derniers relevés, 5 janvier');
  // Guillemets et ponctuation haute : jamais seuls en début ou en fin de ligne
  assert.equal(R.nbsp('les « frais de notaire » : oui ; non ? si !'), 'les «\u00a0frais de notaire\u00a0»\u00a0: oui\u00a0; non\u00a0? si\u00a0!');
  assert.equal(R.nbsp('https://www.orias.fr et 8 h 15'), 'https://www.orias.fr et 8 h 15');
  const m = R.buildRoadmap(baseInput({ progress: { steps: { 'rdv-banque': { note: 'taux 3 % sur 25 ans' } } } }));
  const html = R.renderRoadmapHtml(m, { openIds: new Set(['rdv-banque']) });
  assert.ok(html.includes('>\ntaux 3 % sur 25 ans</textarea>'), 'la note est restituée telle quelle (saut de ligne après <textarea> ignoré par le navigateur)');
  assert.ok(!/\d \d{3} €/.test(html), 'aucun montant coupé en deux');
});

/* ------------------------------------------------------------------ v0.8.8 : chronologie réelle d'un achat */

const PHASE_ORDER = ['p1', 'p2', 'p3', 'p4', 'p5', 'p6', 'p6-banque', 'p7', 'p8'];
/** Étapes qui supposent l'avant-contrat signé : jamais avant lui dans la feuille de route. */
const NEEDS_PRE_CONTRACT = ['dossier-pret', 'action-logement', 'concurrence-banques', 'assurance-delegation', 'banque-decision', 'banque-negocier', ...SWITCH_ONLY, 'offre-pret'];

function scenarios() {
  const out = [];
  for (const route of ['ancien', 'neuf', 'brs']) {
    for (const decision of ['stay', 'switch']) {
      for (const lead of [150, 210, 365, 730]) {
        for (const al of [true, false]) {
          const input = baseInput({
            progress: { route, start_date: TODAY, target_date: addDays(TODAY, lead), steps: {} },
            bankComparison: bankComparison(decision),
            profile: { ...baseInput().profile, private_sector_action_logement: al },
          });
          out.push({ name: `${route}/${decision}/${lead} j/AL ${al}`, m: R.buildRoadmap(input), lead });
        }
      }
    }
  }
  return out;
}

const phaseOf = (m, id) => m.phases.findIndex((p) => p.steps.some((s) => s.id === id));
const dueOf = (m, id) => (step(m, id) || {}).due;

test('chronologie : budget, recherche, offre acceptée, avant-contrat, PUIS financement', () => {
  for (const { name, m } of scenarios()) {
    assert.deepEqual(m.phases.map((p) => p.id), PHASE_ORDER, name);
    // Fenêtres des phases dans l'ordre d'affichage
    const starts = m.phases.map((p) => p.window.start);
    assert.deepEqual(starts, [...starts].sort(), `${name} : fenêtres dans l’ordre`);
    for (const ph of m.phases) {
      assert.ok(ph.window.start <= ph.window.end, `${name} : fenêtre ${ph.id}`);
      // Dans chaque phase, les étapes s'affichent dans l'ordre de leurs échéances
      const dues = ph.steps.filter((s) => s.due).map((s) => s.due);
      assert.deepEqual(dues, [...dues].sort(), `${name} : échéances de ${ph.id} dans l’ordre`);
    }
    // L'avant-contrat (phase p5) précède toute étape qui en a besoin
    const preContract = m.phases.findIndex((p) => p.id === 'p5');
    const offerStep = step(m, 'offre-ecrite') ? 'offre-ecrite' : 'reservation-choix';
    const contractStep = step(m, 'conditions-suspensives') ? 'conditions-suspensives' : 'contrat-reservation';
    assert.ok(phaseOf(m, offerStep) < preContract, `${name} : offre d’achat avant l’avant-contrat`);
    assert.equal(phaseOf(m, contractStep), preContract);
    for (const id of NEEDS_PRE_CONTRACT) {
      if (!step(m, id)) continue;
      assert.ok(phaseOf(m, id) > preContract, `${name} : ${id} après l’avant-contrat`);
      assert.ok(dueOf(m, id) > dueOf(m, contractStep), `${name} : ${id} daté après l’avant-contrat`);
    }
    // Avant la recherche : uniquement des démarches sans engagement
    const p2 = m.phases.find((p) => p.id === 'p2').steps.map((s) => s.id);
    assert.deepEqual(p2, ['action-logement-droits', 'rdv-banque', 'attestation-financement'], name);
    assert.ok(dueOf(m, 'attestation-financement') < dueOf(m, offerStep), `${name} : attestation avant la première offre`);
    if (step(m, 'prix-plafond')) assert.ok(dueOf(m, 'attestation-financement') < dueOf(m, 'prix-plafond'), name);
    // Le financement suit l'ordre réel : dépôt, propositions, décision, assurance, offre, acte
    const chain = ['dossier-pret', 'concurrence-banques', 'banque-decision', 'banque-negocier', 'assurance-delegation', 'offre-pret', 'preparer-signature', 'signature'];
    for (let i = 1; i < chain.length; i += 1) {
      assert.ok(dueOf(m, chain[i - 1]) < dueOf(m, chain[i]), `${name} : ${chain[i - 1]} avant ${chain[i]}`);
    }
    assert.equal(dueOf(m, 'signature'), m.target);
    if (step(m, 'action-logement')) assert.ok(dueOf(m, 'action-logement') <= dueOf(m, 'concurrence-banques'), `${name} : Action Logement déposé dès l’avant-contrat`);
  }
});

test('chronologie : dates clés cohérentes avec la loi (condition de prêt, délai de réflexion)', () => {
  const S = R.constants.SCHEDULE;
  for (const { name, m } of scenarios()) {
    const at = (re) => {
      const d = m.keyDates.find((k) => re.test(k.label));
      assert.ok(d, `${name} : date « ${re} »`);
      return d.date;
    };
    const chain = [
      at(/^Accord de principe et attestation de financement$/),
      at(/^Offre d’achat acceptée$/),
      at(/^Avant-contrat signé$/),
      at(/^Demandes de prêt déposées/),
      at(/^Émission de l’offre de prêt$/),
      at(/^Fin du délai de la condition de prêt/),
      at(/^Acceptation de l’offre de prêt$/),
      at(/^Signature de l’acte authentique$/),
    ];
    for (let i = 1; i < chain.length; i += 1) assert.ok(chain[i - 1] < chain[i], `${name} : dates clés ${i - 1} < ${i}`);
    const [, , contract, , issued, conditionEnd, accepted] = chain;
    // Condition suspensive de 60 jours conseillée (au moins 1 mois légalement) : l'offre doit être émise avant son terme
    assert.equal(daysBetween(contract, conditionEnd), S.loanConditionDays);
    assert.ok(daysBetween(contract, conditionEnd) >= 30);
    // Délai de réflexion : acceptation au plus tôt le 11e jour après la réception de l'offre
    assert.ok(daysBetween(issued, accepted) >= 11, name);
    assert.equal(dueOf(m, 'offre-pret'), accepted);
    // Les étapes reprennent exactement le calendrier des dates clés
    assert.equal(dueOf(m, 'dossier-pret'), at(/^Demandes de prêt déposées/));
    assert.equal(dueOf(m, 'attestation-financement'), chain[0]);
  }
  assert.ok(R.constants.MIN_LEAD_DAYS >= 150, 'en dessous, budget + recherche + 100 jours d’achat ne tiennent pas');
});

test('chronologie : les textes ne demandent plus de financer avant d’avoir le bien', () => {
  for (const { name, m } of scenarios().filter((s) => s.lead === 210)) {
    const before = m.phases.slice(0, m.phases.findIndex((p) => p.id === 'p5'));
    const early = JSON.stringify(before);
    assert.ok(!/Financement verrouillé/.test(JSON.stringify(m)), name);
    assert.ok(!/Déposer la demande AVANT/.test(early), `${name} : pas de demande Action Logement avant l’avant-contrat`);
    assert.ok(!/attestation de financement à son nom pour vos offres d’achat/.test(JSON.stringify(m)), `${name} : le changement de banque vient après les offres`);
    const p2 = m.phases.find((p) => p.id === 'p2');
    assert.match(p2.intro.join(' '), /avant-contrat/);
    assert.match(step(m, 'rdv-banque').details.join(' '), /n’engage pas/);
    if (step(m, 'conditions-suspensives')) assert.match(step(m, 'conditions-suspensives').actions.join(' '), /60 jours/);
    else assert.match(step(m, 'contrat-reservation').actions.join(' '), /prêts prévus/);
    assert.match(m.phases.find((p) => p.id === 'p5').intro.join(' '), /60 jours/);
    assert.match(m.phases.find((p) => p.id === 'p6').intro.join(' '), /condition suspensive/);
    assert.match(m.phases.find((p) => p.id === 'p6-banque').intro.join(' '), /après l’avant-contrat/);
    if (step(m, 'action-logement')) assert.match(step(m, 'action-logement').actions.join(' '), /avant-contrat/);
    assert.match(step(m, 'offre-pret').actions.join(' '), /notaire/);
  }
});

test('Action Logement : droits vérifiés avant de chercher, demande déposée avec l’avant-contrat', () => {
  const yes = R.buildRoadmap(baseInput());
  assert.equal(phaseOf(yes, 'action-logement-droits'), 1);
  assert.equal(yes.phases[phaseOf(yes, 'action-logement')].id, 'p6');
  assert.match(step(yes, 'action-logement-droits').why, /30 000 €|30 000 €/);
  const no = R.buildRoadmap(baseInput({ profile: { ...baseInput().profile, private_sector_action_logement: false } }));
  assert.ok(step(no, 'action-logement-droits'));
  assert.equal(step(no, 'action-logement'), undefined, 'pas de demande sans droit au prêt');
});

test('13e mois : expliqué avec la formule et un exemple chiffré', () => {
  const m = R.buildRoadmap(baseInput());
  const s = step(m, 'profil-officiel');
  const all = [...s.details, ...s.actions].join(' ');
  assert.ok(!/lissé/.test(all), 'plus de jargon « lissé »');
  assert.match(all, /13e mois/);
  assert.match(all, /divisé par 12|÷ 12/);
  assert.match(all, /2 600 €|2 600 €/);
  const html = readFileSync(new URL('../../ui/index.html', import.meta.url), 'utf8');
  const field = html.slice(html.indexOf('name="monthly_net_before_tax"'), html.indexOf('name="monthly_income_tax"'));
  assert.ok(!/lissé/.test(field), 'formulaire : plus de « 13e mois lissé »');
  assert.match(field, /13e mois/);
  assert.match(field, /2 600 €/);
});

test('13e mois versé en deux fois : la feuille de route compte le total de l’année', () => {
  const m = R.buildRoadmap(baseInput());
  const s = step(m, 'profil-officiel');
  const all = [...s.details, ...s.actions].join(' ');
  assert.ok(!/versé qu.une fois par an/.test(all), 'un 13e mois peut être versé en deux fois');
  assert.match(all, /deux fois/);
  // Le calcul de l'aide (deux versements, rien d'enregistré en plus) est vérifié dans l'interface réelle :
  // scripts/tests/ui.browser.test.mjs
});

test('feuille de route : la barre de progression porte un nom accessible (axe : aria-progressbar-name)', () => {
  const html = R.renderRoadmapHtml(R.buildRoadmap(baseInput()));
  const bar = html.match(/<div class="rm-progress-track"[^>]*>/);
  assert.ok(bar, 'barre de progression présente');
  assert.match(bar[0], /role="progressbar"/);
  assert.match(bar[0], /aria-label="[^"]*[Aa]vancement[^"]*"/, bar[0]);
});

test('PTZ après 2027 : prolongation votée par le Sénat présentée comme non définitive, la règle en vigueur reste 2027', () => {
  // Budget 2027 : prolongation jusqu’au 31/12/2030 votée par le Sénat le 24/11/2026, loi pas encore promulguée
  assert.equal(R.constants.PTZ_OFFER_DEADLINE, '2027-12-31');
  const m = R.buildRoadmap(baseInput());
  const end = m.keyDates.find((d) => d.date === R.constants.PTZ_OFFER_DEADLINE && /Fin du PTZ/.test(d.label));
  assert.ok(end, 'fin du PTZ dans les dates clés');
  assert.match(end.detail, /31\/12\/2030/);
  assert.match(end.detail, /Sénat/);
  assert.match(end.detail, /pas encore définitive/);
  assert.ok(!/pas votée à ce jour/.test(end.detail), 'formulation dépassée depuis le vote du Sénat');

  const late = R.buildRoadmap(baseInput({ progress: { target_date: '2028-03-15', steps: {} } }));
  const w = late.warnings.find((x) => /fin du PTZ/.test(x));
  assert.ok(w);
  assert.match(w, /2030/, 'l’alerte signale la prolongation possible sans la présenter comme acquise');
  assert.match(w, /pas encore définitive/);
});

test('prime de vacances : la feuille de route explique le 1 % et l’aide qui le calcule', () => {
  const m = R.buildRoadmap(baseInput());
  const s = step(m, 'profil-officiel');
  const all = [...s.details, ...s.actions].join(' ');
  assert.match(all, /prime de vacances/);
  assert.match(all, /1 % du salaire de l’année, 13e mois compris/);
  assert.match(all, /2 626 €/, 'exemple chiffré : 2 400 € par mois, 13e mois de 2 400 €');
});

/* ------------------------------------------------------------------ v0.9.0 : demandes écrites et mode courtier */

const brokerInput = (over = {}) => {
  const base = baseInput(over);
  return {
    ...base,
    profile: { ...base.profile, display_name: 'Camille Test', use_broker: true, ...(over.profile || {}) },
    envelopes: base.envelopes.map((e) => ({ ...e, broker_fees: e.kind === 'neuf_brs' ? 1900 : e.kind === 'neuf_vefa' ? 2050 : 1600 })),
  };
};

/** Étapes dont l'action principale est une demande écrite : chacune doit proposer son courrier. */
const WRITTEN_STEPS = [
  'rdv-banque', 'attestation-financement', 'docs-copro', 'negocier-faits', 'offre-ecrite', 'reservation-choix', 'notaire',
  'conditions-suspensives', 'contrat-reservation', 'dossier-pret', 'action-logement', 'concurrence-banques', 'assurance-delegation',
  'banque-negocier', 'banque-accord-nouvelle', 'banque-notaire', 'banque-aides', 'banque-assurance', 'banque-offre', 'offre-pret',
  'preparer-signature', 'livraison-reserves', 'revue-annuelle',
];
const BROKER_WRITTEN_STEPS = ['courtier-comparer', 'courtier-mandat', 'courtier-etude', 'courtier-honoraires'];

test('demandes écrites : chaque étape qui demande un écrit propose un courrier type complet', () => {
  for (const route of ['ancien', 'neuf', 'brs']) {
    for (const useBroker of [false, true]) {
      const input = (useBroker ? brokerInput : baseInput)({ progress: { route, steps: {} }, bankComparison: bankComparison('switch') });
      const m = R.buildRoadmap(input);
      const present = new Set(stepIds(m));
      const expected = [...WRITTEN_STEPS, ...(useBroker ? BROKER_WRITTEN_STEPS : [])].filter((id) => present.has(id));
      assert.ok(expected.length >= 18, `${route}/${useBroker} : ${expected.length} étapes`);
      for (const id of expected) {
        const s = step(m, id);
        assert.ok(s.letters.length >= 1, `${route}/${useBroker} : ${id} sans courrier`);
      }
      const ids = new Set();
      for (const s of allSteps(m)) {
        assert.ok(s.letters.length <= 8, 'au plus 8 courriers par étape (limite du serveur)');
        for (const l of s.letters) {
          const ctx = `${route}/${useBroker} ${s.id}/${l.id}`;
          assert.match(l.id, /^[a-z0-9-]{1,48}$/, ctx);
          assert.ok(!ids.has(`${s.id}/${l.id}`), `doublon ${ctx}`);
          ids.add(`${s.id}/${l.id}`);
          for (const k of ['title', 'to', 'channel', 'body', 'example']) assert.ok(String(l[k]).trim().length > 3, `${ctx} : ${k}`);
          assert.equal(l.body, l.example, `${ctx} : sans saisie, le texte est l’exemple`);
          assert.equal(l.edited, false, ctx);
          assert.ok(l.body.length < 8000, `${ctx} : ${l.body.length} caractères (limite 8 000)`);
          assert.ok(!/\bundefined\b|NaN|\bnull\b|\[object /.test(`${l.title} ${l.to} ${l.body}`), ctx);
          assert.ok(!/[‪-‮⁦-⁩\u0000-\u0008]/.test(l.body), `${ctx} : caractère refusé par le serveur`);
          assert.match(l.body, /Objet :|LETTRE RECOMMANDÉE|Offre d’achat/, `${ctx} : objet du courrier`);
          assert.ok(l.body.includes('Camille Test') || !useBroker, `${ctx} : signé avec le nom du profil`);
        }
      }
    }
  }
});

test('demandes écrites : personnalisées avec vos chiffres, sans révéler votre plafond au vendeur', () => {
  const m = R.buildRoadmap(brokerInput({ progress: { route: 'ancien', steps: {} }, bankComparison: bankComparison('switch') }));
  const letter = (sid, lid) => step(m, sid).letters.find((l) => l.id === lid);
  const offer = letter('offre-ecrite', 'offre-achat');
  assert.match(offer.body, /Aucune somme n’est versée avec cette offre/);
  assert.match(offer.body, /taux nominal maximal de 3,60/, 'taux du profil + 0,30 point');
  for (const leak of ['172', '160']) assert.ok(!offer.body.includes(leak), `ni le budget ni le prêt maximal dans l’offre au vendeur (${leak})`);
  const promoter = letter('dossier-pret', 'demande-pret');
  assert.match(promoter.body, /25 ans/);
  assert.match(letter('dossier-pret', 'courtier-depot').body, /accuser réception de ce dossier par écrit, avec sa date de dépôt/);
  assert.match(letter('courtier-honoraires', 'courtier-rappel-l519-6').body, /L519-6/);
  assert.match(letter('revue-annuelle', 'substitution-assurance').body, /L313-30 et L313-31/);
  assert.match(letter('revue-annuelle', 'substitution-assurance').body, /10 jours ouvrés/);
  assert.match(letter('revue-annuelle', 'substitution-assurance').channel, /^Lettre recommandée avec avis de réception \(conseillée/, 'conseillée, pas imposée par les articles L313-30 à L313-32');
  const q = letter('courtier-comparer', 'courtier-questions').body;
  for (const must of [/ORIAS/, /honoraires/, /rémunération des banques/, /exclusivité/]) assert.match(q, must);
  // Sans PTZ ni Action Logement dans le plan ancien, aucun prêt aidé n'est cité dans la demande à la concurrence
  const comp = letter('concurrence-banques', 'demande-concurrence').body;
  assert.ok(!/PTZ de/.test(comp), comp);
});

test('demandes écrites : la version modifiée est restituée, l’exemple reste disponible', () => {
  const edited = 'Objet : ma version\n\nBonjour,\nTexte modifié 1 500 € sur 25 ans.';
  const input = baseInput({ progress: { steps: { 'rdv-banque': { done: false, note: '', letters: { 'accord-principe': edited, inconnu: 'x' } } } } });
  const m = R.buildRoadmap(input);
  const l = step(m, 'rdv-banque').letters.find((x) => x.id === 'accord-principe');
  assert.equal(l.body, edited);
  assert.equal(l.edited, true);
  assert.notEqual(l.example, edited);
  assert.match(l.example, /accord de principe/i);
  assert.equal(step(m, 'rdv-banque').letters.length, 1, 'une clé inconnue n’ajoute pas de courrier');
  const html = R.renderRoadmapHtml(m, { openIds: new Set(['rdv-banque']) });
  assert.ok(html.includes('>\nObjet : ma version\n\nBonjour,\nTexte modifié 1 500 € sur 25 ans.</textarea>'), 'texte restitué tel quel (le saut de ligne qui suit <textarea> est ignoré par le navigateur), sans espace insécable ajoutée');
  assert.match(html, /data-rm-letter-reset="rdv-banque" data-rm-letter-id="accord-principe" >/, 'réinitialisation possible');
  assert.match(html, /Modifié par vous/);
  // Version identique à l'exemple : considérée comme non modifiée
  const same = R.buildRoadmap(baseInput({ progress: { steps: { 'rdv-banque': { letters: { 'accord-principe': l.example } } } } }));
  assert.equal(step(same, 'rdv-banque').letters[0].edited, false);
});

test('demandes écrites : rendu accessible (zone étiquetée, boutons copier et revenir à l’exemple)', () => {
  const m = R.buildRoadmap(baseInput());
  const html = R.renderRoadmapHtml(m, { openIds: new Set(['offre-ecrite']) });
  const block = html.slice(html.indexOf('data-rm-step="offre-ecrite"'));
  assert.match(block, /<label class="rm-visually-hidden" for="rm-letter-offre-ecrite-offre-achat">/);
  assert.match(block, /<textarea id="rm-letter-offre-ecrite-offre-achat" class="rm-letter-text" data-rm-letter="offre-ecrite" data-rm-letter-id="offre-achat"[^>]*maxlength="8000"/);
  assert.match(block, /data-rm-letter-copy="offre-ecrite" data-rm-letter-id="offre-achat">Copier le texte</);
  assert.match(block, /data-rm-letter-reset="offre-ecrite" data-rm-letter-id="offre-achat" disabled>/, 'rien à réinitialiser tant que l’exemple est intact');
  assert.match(block, /passages? entre \[crochets\] à compléter/);
  assert.ok(!/<[^>]+\son[a-z]+=/i.test(html), 'aucun gestionnaire en ligne (CSP)');
  assert.equal(R.placeholderCount('[date] et [montant] €, pas [ici\nlà]'), 2);
});

test('mode courtier : chapitre dédié, étapes adaptées et dates clés', () => {
  const off = R.buildRoadmap(baseInput());
  assert.ok(!off.phases.some((p) => p.id === 'p2-courtier'), 'pas de chapitre courtier par défaut');
  assert.ok(!stepIds(off).some((id) => id.startsWith('courtier-')));

  const m = R.buildRoadmap(brokerInput({ progress: { route: 'brs', steps: {} } }));
  assert.equal(m.useBroker, true);
  const ph = m.phases.find((p) => p.id === 'p2-courtier');
  assert.ok(ph, 'chapitre courtier');
  assert.ok(ph.intro.length >= 4);
  assert.ok(m.phases.findIndex((p) => p.id === 'p2-courtier') < m.phases.findIndex((p) => p.id === 'p3'), 'avant la recherche');
  for (const id of ['courtier-comparer', 'courtier-orias', 'courtier-mandat', 'courtier-etude', 'courtier-honoraires']) assert.ok(step(m, id), id);
  // Honoraires payables après le versement des fonds : vérification juste avant la signature
  assert.ok(phaseOf(m, 'courtier-honoraires') === phaseOf(m, 'signature'));
  assert.ok(m.money.brokerFee === 1900, 'honoraires de la piste BRS repris du moteur');
  assert.ok(m.money.brokerBreakEven > 0 && m.money.brokerBreakEven < 1);
  assert.ok(m.keyDates.some((d) => /Mandat de courtage/.test(d.label)));
  assert.ok(m.guardrails.some((g) => /courtier/i.test(g) && /L519-6/.test(g)));
  const html = R.renderRoadmapHtml(m, {});
  assert.match(html, /class="rm-broker-line"/);
  assert.match(html, /1\u00a0900\u00a0€ d’honoraires/, 'montant insécable');
  assert.match(step(m, 'dossier-pret').actions.join(' '), /courtier/);
});

test('audit courtier v0.9.1 : règle d’estimation reprise des barèmes, accord écrit avant tout travail, exception exacte', () => {
  const base = {
    today: '2026-12-01',
    profile: { lbp_nominal_rate_pct: 3.3, target_duration_years: 25, total_savings: 45000, safety_cushion: 6000, use_broker: true, broker_fees_eur: 0, broker_fees_negotiated: false },
    envelopes: [{ kind: 'ancien_primo', title: 'Ancien', eligible: true, total_borrowed: 300000, ptz_amount: 0, action_logement_amount: 0, broker_fees: 4500, max_purchase_price: 280000 }],
    opportunities: [],
    progress: { route: 'ancien', steps: {} },
    baremes: { broker_fee_pct: 1.5, broker_fee_min_eur: 1000, broker_fee_max_eur: 6000 },
  };
  const m = R.buildRoadmap(base);
  const phase = m.phases.find((p) => p.id === 'p2-courtier');
  const text = JSON.stringify(phase);
  assert.match(text, /1,50 % du montant total emprunté, minimum 1 000 €, maximum 6 000 €/, 'règle des barèmes affichés, pas la règle par défaut');
  assert.match(text, /R519-26/);
  assert.ok(!/distinct du courtage/.test(text));
  assert.ok(!/Avant le contrat de crédit, vous devez convenir/.test(text));
  assert.match(text, /L519-6-1/);
  // Mandat saisi à 0 € avec un prêt : jamais « aucun honoraire tant que votre plan ne comporte pas de prêt »
  const zero = R.buildRoadmap({ ...base, profile: { ...base.profile, broker_fees_negotiated: true }, envelopes: [{ ...base.envelopes[0], broker_fees: 0 }] });
  const zeroText = JSON.stringify(zero.phases.find((p) => p.id === 'p2-courtier'));
  assert.ok(!/tant que votre plan ne comporte pas de prêt/.test(zeroText), 'un prêt existe');
  const all = JSON.stringify(m);
  assert.ok(!/obtention effective du prêt/.test(all), 'formulation exacte : versement effectif des fonds');
});

/* ------------------------------------------------------------------ v0.9.2 : audit des demandes écrites */

const letterOf = (m, sid, lid) => {
  const s = step(m, sid);
  return s && s.letters.find((l) => l.id === lid);
};
const routeInput = (route, over = {}) => baseInput({ progress: { route, steps: {} }, bankComparison: bankComparison('switch'), ...over });

test('audit demandes écrites : délégation d’assurance, pas de délai légal inventé avant l’émission de l’offre', () => {
  for (const route of ['ancien', 'neuf', 'brs']) {
    const m = R.buildRoadmap(routeInput(route));
    for (const [sid, lid] of [['assurance-delegation', 'delegation-assurance'], ['banque-assurance', 'delegation-nouvelle-banque']]) {
      const body = letterOf(m, sid, lid).body;
      assert.ok(!/avant l’émission de l’offre de prêt, dans le délai de 10 jours ouvrés/.test(body), `${route} ${lid} : le délai de 10 jours ouvrés ne court qu’une fois l’offre émise (L313-31)`);
      assert.match(body, /L313-30/, 'refus explicite et motivé jusqu’à la signature de l’offre');
      assert.match(body, /L313-32/, 'ni taux, ni conditions, ni frais en contrepartie');
      assert.match(body, /déjà été émise[^.]*10 jours ouvrés[^.]*L313-31/, 'les 10 jours ouvrés, cités dans leur cas : offre déjà émise');
      const actions = step(m, sid).actions.join(' ');
      assert.ok(!/avant l’émission de l’offre\s*[:;] (elle|la banque) doit répondre sous 10 jours ouvrés/.test(actions), `${route} ${sid} : ${actions}`);
    }
    const sub = letterOf(m, 'revue-annuelle', 'substitution-assurance').body;
    assert.match(sub, /L313-32/, 'taux et conditions inchangés, sans frais : article L313-32');
    assert.match(sub, /10 jours ouvrés/);
  }
});

test('audit demandes écrites : grammaire, ponctuation et chiffres justes dans chaque courrier', () => {
  const runs = (body) => {
    const out = [];
    let cur = [];
    for (const line of body.split('\n')) {
      if (line.startsWith('- ')) cur.push(line);
      else if (cur.length) {
        out.push(cur);
        cur = [];
      }
    }
    if (cur.length) out.push(cur);
    return out;
  };
  for (const route of ['ancien', 'neuf', 'brs']) {
    for (const make of [baseInput, brokerInput]) {
      const m = R.buildRoadmap(make({ progress: { route, steps: {} }, bankComparison: bankComparison('switch') }));
      for (const s of allSteps(m)) {
        for (const l of s.letters) {
          const ctx = `${route} ${s.id}/${l.id}`;
          for (const run of runs(l.body)) {
            run.slice(0, -1).forEach((line) => assert.match(line, /;$/, `${ctx} : élément de liste non final « ${line} »`));
            assert.match(run[run.length - 1], /[.?]$/, `${ctx} : dernier élément de liste « ${run[run.length - 1]} »`);
          }
          assert.ok(!/\b(de|à) le (contrat|compromis|prêt|dossier|bien|vendeur|notaire)\b|financé par prêt|montage avec prêt|foyer de 1 personne\b|Revenus : 0\s€/.test(l.body), `${ctx} : ${l.body.match(/.*((de|à) le (contrat|compromis|prêt|dossier|bien|vendeur|notaire)|financé par prêt|montage avec prêt|foyer de 1 personne|Revenus : 0\s€).*/)?.[0]}`);
        }
      }
    }
  }
  // Notaire, achat sur plan : « relecture du contrat de réservation »
  const neuf = R.buildRoadmap(routeInput('neuf'));
  assert.match(letterOf(neuf, 'notaire', 'notaire-designation').body, /relecture du contrat de réservation/);
  // Attestation : « financé par un prêt principal de …, un PTZ de … et un prêt Action Logement de … »
  assert.match(letterOf(neuf, 'attestation-financement', 'attestation').body, /financé par un prêt principal de 115 000 €, un PTZ de 60 000 € et un prêt Action Logement de 30 000 €/);
  // Foyer d'une personne
  assert.match(letterOf(neuf, 'neuf-programmes', 'promoteur-tva').body, /foyer d’une personne/);
  // Revenus : montant du profil, ou passage à compléter s'il manque
  assert.match(letterOf(neuf, 'concurrence-banques', 'demande-concurrence').body, /Revenus : \[revenus nets mensuels\] € nets par mois avant impôt/);
  const paid = R.buildRoadmap(routeInput('neuf', { profile: { ...baseInput().profile, monthly_net_before_tax: 2600 } }));
  assert.match(letterOf(paid, 'concurrence-banques', 'demande-concurrence').body, /Revenus : 2 600 € nets par mois avant impôt/);
});

test('audit demandes écrites : seuls les prêts du plan suivi sont cités, et le type d’avant-contrat reste ouvert entre deux pistes', () => {
  // Piste ancien (plan sans PTZ), piste BRS en parallèle : la nouvelle banque n'a pas de PTZ à distribuer
  const ancien = R.buildRoadmap(routeInput('ancien'));
  assert.equal(ancien.parallel, 'brs');
  const acc = letterOf(ancien, 'banque-accord-nouvelle', 'accord-nouvelle-banque').body;
  assert.ok(!/PTZ/.test(acc), acc);
  const neuf = R.buildRoadmap(routeInput('neuf'));
  assert.match(letterOf(neuf, 'banque-accord-nouvelle', 'accord-nouvelle-banque').body, /- distribution du PTZ de 60 000 € prévu au plan, que je vous remercie de me confirmer\./);
  // Demande de prêt : compromis ou contrat de réservation selon la piste finalement suivie
  assert.match(letterOf(ancien, 'dossier-pret', 'demande-pret').body, /J’ai signé le \[date\] \[un compromis de vente \/ un contrat de réservation\]/);
  assert.match(letterOf(neuf, 'dossier-pret', 'demande-pret').body, /J’ai signé le \[date\] un contrat de réservation/);
});

test('audit demandes écrites : règles exactes (copropriété, réservation, Action Logement, garantie)', () => {
  const ancien = R.buildRoadmap(routeInput('ancien'));
  const copro = letterOf(ancien, 'docs-copro', 'documents-copro').body;
  assert.match(copro, /assemblées générales des 3 dernières années/);
  assert.match(copro, /règlement de copropriété et l’état descriptif de division/);
  assert.match(copro, /au plus tard à la signature de l’avant-contrat \(article L721-2 du Code de la construction et de l’habitation\)/);
  assert.ok(!/seront de toute façon annexés/.test(copro));

  const neuf = R.buildRoadmap(routeInput('neuf'));
  const resa = letterOf(neuf, 'contrat-reservation', 'clauses-reservation').body;
  assert.match(resa, /taux nominal maximal 3,60\s% hors assurance/);
  assert.match(resa, /restitué sans retenue si les prêts ne sont pas obtenus ou si leur montant est inférieur de 10 %/);
  assert.match(resa, /R261-28 à R261-31/);

  // Action Logement : aucune « attestation employeur » présentée comme une pièce certaine (le site ne la liste pas)
  const al = step(neuf, 'action-logement');
  const alLetter = letterOf(neuf, 'action-logement', 'attestation-employeur');
  assert.ok(!/l’attestation employeur demandée pour ce dossier/.test(alLetter.body));
  assert.match(alLetter.title, /si votre dossier/i);
  assert.match(alLetter.body, /\[intitulé exact de la pièce demandée\]/);
  assert.ok(!/avec l’avant-contrat, l’attestation employeur et le plan de financement/.test(al.actions.join(' ')));
  assert.match(al.actions.join(' '), /30 jours ouvrés/);
  const change = letterOf(neuf, 'banque-aides', 'action-logement-changement');
  assert.ok(!/messagerie/.test(change.to), 'aucune messagerie confirmée sur le site d’Action Logement');
  assert.match(change.to, /Suivre mon dossier/);

  // Garantie : pas seulement Crédit Logement
  assert.match(letterOf(neuf, 'rdv-banque', 'accord-principe').body, /caution d’un organisme \(Crédit Logement ou autre\) ou hypothèque/);
});

test('audit demandes écrites : saisie nettoyée avant l’envoi au serveur, saut de ligne initial conservé', () => {
  // Caractères refusés par le serveur (marques de sens d'écriture, contrôles) : retirés, le reste intact
  assert.equal(R.cleanUserText('Rendez-vous du ‎12/03‏\u000b ok\r\nligne\tsuivante‮', 8000), 'Rendez-vous du 12/03 ok\nligne\tsuivante');
  assert.equal(R.cleanUserText('\nObjet', 8000), '\nObjet');
  // Limite comptée en caractères, comme le serveur, sans couper un emoji en deux
  assert.equal(R.cleanUserText('😀'.repeat(5), 3), '😀😀😀');
  assert.equal(R.cleanUserText(null, 10), '');
  // Le navigateur ignore un saut de ligne placé juste après <textarea> : le rendu en ajoute toujours un
  const edited = '\nObjet : texte qui commence par une ligne vide';
  const m = R.buildRoadmap(baseInput({ progress: { steps: { 'rdv-banque': { letters: { 'accord-principe': edited } } } } }));
  const html = R.renderRoadmapHtml(m, { openIds: new Set(['rdv-banque']) });
  assert.ok(html.includes(`data-rm-letter-id="accord-principe" rows="8" maxlength="8000" spellcheck="true">\n${edited}</textarea>`), 'saut de ligne initial conservé');
});

/* ------------------------------------------------------------------ v0.9.3 : audit de la feuille de route */

test('audit feuille de route : en mode courtier, accord de principe de votre banque, puis mandat, puis étude du courtier', () => {
  const m = R.buildRoadmap(brokerInput({ progress: { route: 'ancien', steps: {} } }));
  const due = (id) => step(m, id).due;
  // Les questions écrites et la vérification ORIAS peuvent se faire pendant que la banque étudie le dossier…
  assert.ok(due('courtier-comparer') < due('courtier-mandat'));
  assert.ok(due('courtier-orias') < due('courtier-mandat'));
  // … mais le mandat se signe une fois l'accord de principe en main : on négocie les honoraires en connaissant la cible
  assert.ok(due('rdv-banque') < due('courtier-mandat'), `accord de principe (${due('rdv-banque')}) avant le mandat (${due('courtier-mandat')})`);
  assert.ok(due('courtier-mandat') < due('courtier-etude'), 'frais convenus par écrit avant tout travail (R519-26)');
  assert.equal(due('courtier-mandat'), addDays(TODAY, R.constants.BROKER_DUE.mandate));
  // Le chapitre banque explique, en mode courtier, pourquoi il vient d'abord
  const p2 = m.phases.find((p) => p.id === 'p2');
  assert.match(p2.intro.join(' '), /Mode courtier/);
  assert.match(p2.intro.join(' '), /avant de signer le mandat/);
  assert.match(step(m, 'rdv-banque').actions.join(' '), /avant de signer le mandat/);
  // Le chapitre courtier donne l'ordre conseillé et la répartition des banques
  const ph = m.phases.find((p) => p.id === 'p2-courtier');
  assert.match(ph.intro.join(' '), /Ordre conseillé/);
  assert.match(step(m, 'courtier-mandat').why + step(m, 'courtier-mandat').actions.join(' '), /accord de principe/);
  // Hors mode courtier : rien ne change
  const off = R.buildRoadmap(baseInput({ progress: { route: 'ancien', steps: {} } }));
  assert.ok(!/Mode courtier/.test(off.phases.find((p) => p.id === 'p2').intro.join(' ')));
  // Date clé du mandat alignée sur l'étape
  const kd = m.keyDates.find((d) => /Mandat de courtage/.test(d.label));
  assert.equal(kd.date, due('courtier-mandat'));
  assert.match(kd.detail, /accord de principe/);
});

test('audit feuille de route : la durée du mandat couvre le calendrier jusqu’à l’acceptation de l’offre de prêt', () => {
  const m = R.buildRoadmap(brokerInput({ progress: { route: 'ancien', steps: {} } }));
  const end = addDays(m.target, -R.constants.SCHEDULE.loanOfferAccepted);
  assert.equal(end, '2027-06-05');
  const clauses = letterOf(m, 'courtier-mandat', 'courtier-mandat-clauses').body;
  assert.ok(!/\[3\] mois/.test(clauses), 'une durée de 3 mois signée avant la recherche expire avant l’avant-contrat');
  assert.match(clauses, /jusqu’au 5 juin 2027 au moins/);
  assert.match(clauses, /sans reconduction tacite/);
  const mandat = step(m, 'courtier-mandat');
  assert.match(mandat.actions.join(' '), /5 juin 2027/);
  assert.match(mandat.details.join(' '), /prolong/);
  // Au dépôt du dossier : vérifier que le mandat court encore
  assert.match(step(m, 'dossier-pret').actions.join(' '), /mandat court encore/);
  // Le guide ne conseille plus une durée courte sans dire qu'elle doit couvrir le calendrier
  const B = require('../../ui/broker.js');
  const g = JSON.stringify(B.buildBrokerGuide({ profile: { use_broker: true, lbp_nominal_rate_pct: 3.3, target_duration_years: 25 }, envelope: { total_borrowed: 200000, broker_fees: 2000 }, baremes: {} }));
  assert.ok(!/préférez une durée courte \(quelques mois\)/.test(g));
  assert.match(g, /jusqu’à l’offre de prêt/);
  assert.match(g, /accord de principe de votre banque/);
  assert.ok(!/Demandez-lui une attestation au montant de chaque offre/.test(g), 'une seule attestation par offre, celle de la banque d’abord');
});

test('audit feuille de route : une seule attestation par offre, aucune banque sollicitée deux fois', () => {
  const m = R.buildRoadmap(brokerInput({ progress: { route: 'ancien', steps: {} }, bankComparison: bankComparison('switch') }));
  // L'attestation de la banque reste celle jointe aux offres ; celle du courtier ne sert qu'en recours
  assert.match(step(m, 'attestation-financement').actions.join(' '), /Mode courtier/);
  assert.match(step(m, 'courtier-etude').actions.join(' '), /seulement si La Banque Postale ne réédite pas/);
  assert.match(letterOf(m, 'courtier-etude', 'courtier-attestation').body, /\[Si ma banque ne peut pas rééditer/);
  // Pas de double dépôt : vous gardez votre banque, le courtier les autres
  assert.match(step(m, 'concurrence-banques').actions.join(' '), /absente de la liste du courtier/);
  assert.match(letterOf(m, 'dossier-pret', 'courtier-depot').body, /merci de ne pas les solliciter/);
  assert.ok(!/Relancer chaque banque une semaine/.test(step(m, 'concurrence-banques').actions.join(' ')), 'en mode courtier, c’est le courtier qui relance ses banques');
  assert.match(step(m, 'banque-accord-nouvelle').actions.join(' '), /courtier/);
  const kd = m.keyDates.find((d) => /remis au courtier/.test(d.label));
  assert.ok(!/si le mandat n’est pas exclusif/.test(kd.detail));
  assert.match(kd.detail, /La Banque Postale/);
  // Hors mode courtier : relance des banques inchangée
  const off = R.buildRoadmap(baseInput({ progress: { route: 'ancien', steps: {} } }));
  assert.match(step(off, 'concurrence-banques').actions.join(' '), /Relancer chaque banque une semaine/);
});

test('audit feuille de route : lien d’usure du trimestre, réservation et livraison au plus près des textes', () => {
  const m = R.buildRoadmap(baseInput());
  const usure = step(m, 'rdv-banque').links.find((l) => /usure/i.test(l.label));
  assert.equal(usure.url, 'https://www.banque-france.fr/fr/statistiques/taux-et-cours/taux-dusure-2026-q4', 'page du trimestre, pas la page d’accueil');
  const q1 = R.buildRoadmap(baseInput({ today: '2027-02-10' }));
  assert.match(step(q1, 'rdv-banque').links.find((l) => /usure/i.test(l.label)).url, /taux-dusure-2027-q1$/);
  // Contrat de réservation : rétractation comptée comme dans la loi, cas de restitution complet (R261-31)
  const neuf = R.buildRoadmap(baseInput({ progress: { route: 'neuf', steps: {} } }));
  const resa = step(neuf, 'contrat-reservation').details.join(' ');
  assert.match(resa, /lendemain de la première présentation/);
  assert.match(resa, /inférieur de 10 %/);
  // Livraison : la consignation du solde est réservée aux réserves de conformité (R261-14)
  const liv = step(neuf, 'livraison-reserves').actions.join(' ');
  assert.ok(!/consigner le solde de 5 % en cas de réserves\./.test(liv));
  assert.match(liv, /réserves sur la conformité/);
});

test('audit feuille de route : l’avertissement sur un mandat de 3 mois ne s’affiche que s’il est vrai', () => {
  const long = R.buildRoadmap(brokerInput({ progress: { route: 'ancien', steps: {} } }));
  assert.match(step(long, 'courtier-mandat').details.join(' '), /mandat de 3 mois signé à la date prévue ici aurait expiré avant/);
  // Date cible proche : avant-contrat moins de 3 mois après le mandat, la phrase serait fausse
  const short = R.buildRoadmap(brokerInput({ progress: { route: 'ancien', steps: {}, target_date: '2027-05-10' } }));
  assert.ok(addDays(step(short, "courtier-mandat").due, 89) > addDays("2027-05-10", -R.constants.SCHEDULE.preContract), "moins de 3 mois entre le mandat et l’avant-contrat");
  assert.ok(!/aurait expiré avant/.test(step(short, 'courtier-mandat').details.join(' ')));
  assert.match(step(short, 'courtier-mandat').details.join(' '), /jusqu’à l’acceptation de l’offre de prêt \(vers le 16 avril 2027\)/);
});

test('audit feuille de route : 240 profils, étapes dans leur chapitre et enchaînements respectés', () => {
  const ORDER = [
    ['rdv-banque', 'attestation-financement'], ['rdv-banque', 'courtier-mandat'], ['courtier-comparer', 'courtier-mandat'],
    ['courtier-orias', 'courtier-mandat'], ['courtier-mandat', 'courtier-etude'], ['attestation-financement', 'offre-ecrite'],
    ['conditions-suspensives', 'dossier-pret'], ['dossier-pret', 'concurrence-banques'], ['banque-decision', 'banque-negocier'],
    ['offre-pret', 'signature'],
  ];
  let profiles = 0;
  for (const route of ['auto', 'ancien', 'neuf', 'brs']) {
    for (const decision of [null, 'incomplete', 'stay', 'negotiate', 'switch']) {
      for (const broker of [false, true]) {
        for (const al of [true, false]) {
          for (const target of [null, '2027-04-15', '2028-03-01']) {
            const input = (broker ? brokerInput : baseInput)({ progress: { route, steps: {}, ...(target ? { target_date: target } : {}) }, bankComparison: decision ? bankComparison(decision) : null });
            input.profile.private_sector_action_logement = al;
            const m = R.buildRoadmap(input);
            profiles += 1;
            const tag = `${route}/${decision}/${broker}/${al}/${target}`;
            const ids = stepIds(m);
            assert.equal(new Set(ids).size, ids.length, `identifiants uniques (${tag})`);
            for (const p of m.phases) {
              assert.ok(p.window.start <= p.window.end, `fenêtre ${p.id} (${tag})`);
              // Date cible par défaut : chaque étape obligatoire tombe dans la fenêtre de son chapitre
              if (!target) for (const s of p.steps) if (!s.optional && s.due) assert.ok(s.due >= p.window.start && s.due <= p.window.end, `${s.id} hors de ${p.id} (${tag})`);
            }
            for (const [a, b] of ORDER) {
              const x = step(m, a)?.due;
              const y = step(m, b)?.due;
              if (x && y) assert.ok(x < y, `${a} (${x}) avant ${b} (${y}) (${tag})`);
            }
          }
        }
      }
    }
  }
  assert.equal(profiles, 240);
});

test('coordonnées : nom, téléphone et e-mail du profil signent chaque courrier type', () => {
  const contact = { display_name: 'Prénom Nom', contact_phone: '06 39 98 06 25', contact_email: 'prenom.nom@example.com' };
  const m = R.buildRoadmap(baseInput({ profile: { ...baseInput().profile, ...contact } }));
  let count = 0;
  for (const s of allSteps(m)) {
    for (const l of s.letters || []) {
      count += 1;
      assert.ok(!/\[Téléphone\]|\[Adresse e-mail\]|\[Vos prénom et nom\]/.test(l.body), `${s.id}/${l.id} : coordonnées à compléter`);
      assert.ok(l.body.endsWith('Prénom Nom\n06 39 98 06 25\nprenom.nom@example.com'), `${s.id}/${l.id} : signature complète`);
    }
  }
  assert.ok(count >= 20, `${count} courriers vérifiés`);
  // Coordonnées absentes : la place reste marquée, à compléter à la main
  const empty = R.buildRoadmap(baseInput());
  const l = step(empty, 'rdv-banque').letters[0];
  assert.match(l.body, /\n\[Vos prénom et nom\]\n\[Téléphone\]\n\[Adresse e-mail\]$/);
  // Un seul des deux : l'autre reste à compléter
  const phoneOnly = R.buildRoadmap(baseInput({ profile: { ...baseInput().profile, contact_phone: '01 99 00 10 34' } }));
  assert.match(step(phoneOnly, 'rdv-banque').letters[0].body, /\n01 99 00 10 34\n\[Adresse e-mail\]$/);
});

test('coordonnées : une version modifiée qui a gardé les crochets de signature est complétée, sans autre changement', () => {
  const contact = { display_name: 'Prénom Nom', contact_phone: '06 39 98 06 25', contact_email: 'prenom.nom@example.com' };
  const before = R.buildRoadmap(baseInput());
  const example = step(before, 'rdv-banque').letters[0].body;
  const edited = example.replace('Madame, Monsieur,', 'Bonjour Madame Martin,');
  const after = R.buildRoadmap(baseInput({ profile: { ...baseInput().profile, ...contact }, progress: { steps: { 'rdv-banque': { letters: { 'accord-principe': edited } } } } }));
  const l = step(after, 'rdv-banque').letters[0];
  assert.equal(l.edited, true);
  assert.match(l.body, /^Objet : .*\n\nBonjour Madame Martin,/);
  assert.ok(l.body.endsWith('Prénom Nom\n06 39 98 06 25\nprenom.nom@example.com'));
  // L'ancien exemple enregistré tel quel (crochets compris) redevient l'exemple : pas « modifié »
  const kept = R.buildRoadmap(baseInput({ profile: { ...baseInput().profile, ...contact }, progress: { steps: { 'rdv-banque': { letters: { 'accord-principe': example } } } } }));
  assert.equal(step(kept, 'rdv-banque').letters[0].edited, false);
  // Rien d'autre n'est remplacé : un crochet écrit par vous reste
  const own = R.buildRoadmap(baseInput({ profile: { ...baseInput().profile, ...contact }, progress: { steps: { 'rdv-banque': { letters: { 'accord-principe': 'Texte [à compléter]\n[Téléphone]' } } } } }));
  assert.equal(step(own, 'rdv-banque').letters[0].body, 'Texte [à compléter]\n06 39 98 06 25');
});

test('coordonnées : un courrier modifié à la main garde une signature qui suit le profil', () => {
  const contact = { display_name: 'Prénom Nom', contact_phone: '06 39 98 06 25', contact_email: 'prenom.nom@example.com' };
  const profile = { ...baseInput().profile, ...contact };
  const shown = step(R.buildRoadmap(baseInput({ profile })), 'rdv-banque').letters[0].body;
  // Ce que vous tapez dans la zone : une formule changée, un post-scriptum après la signature
  const typed = `${shown.replace('Madame, Monsieur,', 'Bonjour Madame Martin,')}\nP.-S. : merci.`;
  const stored = R.keepSignatureLive(typed, profile);
  assert.ok(!stored.includes('06 39 98 06 25') && !stored.includes('prenom.nom@example.com') && !/\nPrénom Nom\n/.test(stored));
  assert.match(stored, /\n\[Vos prénom et nom\]\n\[Téléphone\]\n\[Adresse e-mail\]\nP\.-S\. : merci\.$/);
  assert.match(stored, /Bonjour Madame Martin,/);
  const withLetter = (p) => step(R.buildRoadmap(baseInput({ profile: p, progress: { steps: { 'rdv-banque': { letters: { 'accord-principe': stored } } } } })), 'rdv-banque').letters[0];
  // Même profil : exactement ce que vous avez tapé, toujours « modifié par vous »
  const same = withLetter(profile);
  assert.equal(same.body, typed);
  assert.equal(same.edited, true);
  // Téléphone et e-mail changés ensuite dans l'onglet Crédit : la signature suit, votre texte reste
  const moved = withLetter({ ...profile, contact_phone: '07 00 00 00 01', contact_email: 'autre@example.com' });
  assert.ok(moved.body.endsWith('\nPrénom Nom\n07 00 00 00 01\nautre@example.com\nP.-S. : merci.'), moved.body.slice(-80));
  assert.match(moved.body, /Bonjour Madame Martin,/);
  // Seule une ligne qui est exactement une de vos coordonnées change : une phrase ou un autre numéro restent
  assert.equal(
    R.keepSignatureLive('Je suis Prénom Nom, joignable au 01 99 00 10 34.\n  06 39 98 06 25  \nPrénom Nom', profile),
    'Je suis Prénom Nom, joignable au 01 99 00 10 34.\n  [Téléphone]  \n[Vos prénom et nom]'
  );
  // Sans coordonnées dans le profil : rien ne change
  assert.equal(R.keepSignatureLive(typed, {}), typed);
  // Jamais au-delà de la limite du serveur (8 000 caractères) : la version tapée est alors gardée telle quelle
  const long = `${'a'.repeat(7985)}\nPrénom Nom`;
  assert.equal(R.keepSignatureLive(long, profile), long);
});

test('plafonds de ressources du foyer : repris des barèmes dans le profil officiel et l’étape Action Logement', () => {
  const caps = { household_size: 2, psla_category: 3, intermediate_category: 2, ptz_cap: 73500, brs_cap: 76105, tva55_cap: 76105, action_logement_cap: 66276 };
  // Sans revenu fiscal de référence : à vérifier ; sous et au-dessus du plafond : marge ou dépassement chiffrés
  const unknown = R.resourceCapRows(caps, {});
  assert.deepEqual(unknown.map((r) => r.status), ['unknown', 'unknown', 'unknown', 'unknown']);
  const rows = R.resourceCapRows(caps, { rfr_n_minus_2: 70000 });
  assert.deepEqual(rows.map((r) => `${r.id}:${r.status}`), ['ptz:under', 'brs:under', 'tva55:under', 'al:over']);
  assert.match(rows[0].verdict, /marge de 3 500 €/);
  assert.match(rows[3].verdict, /le dépasse de 3 724 €/);
  // PTZ : prix maximal pour rester sous le plafond (prix ÷ 9)
  assert.match(rows[0].note, /ne doit donc pas dépasser 661 500 €/);
  // Jeune couple : catégorie au-dessus de son nombre de personnes, expliquée
  assert.match(rows[1].note, /catégorie 3/);
  assert.match(rows[1].note, /passe dans la catégorie au-dessus/);
  assert.doesNotMatch(rows[3].note, /passe dans la catégorie au-dessus/);
  // Saisie en cours : le revenu tapé remplace celui enregistré
  assert.equal(R.resourceCapRows(caps, { rfr_n_minus_2: 70000 }, '50000')[3].status, 'under');
  assert.deepEqual(R.resourceCapRows(null, {}), []);

  const m = R.buildRoadmap({ ...baseInput({ profile: { ...baseInput().profile, rfr_n_minus_2: 70000, household_size: 2 } }), resourceCaps: caps });
  const official = step(m, 'profil-officiel').details.join('\n');
  assert.match(official, /Plafonds de ressources pour votre foyer, lus dans l’onglet Barèmes/);
  assert.match(official, /Prêt à taux zéro \(PTZ\) : 73 500 €/);
  assert.match(official, /Prêt Accession Action Logement — Au-dessus du plafond/);
  const al = step(m, 'action-logement-droits');
  assert.ok(al, 'étape Action Logement affichée');
  const alText = al.details.join('\n');
  assert.match(alText, /Prêt Accession Action Logement : 66 276 €/);
  assert.doesNotMatch(alText, /PTZ/);
  const neuf = step(m, 'neuf-programmes');
  if (neuf) {
    const t = neuf.details.join('\n');
    assert.match(t, /Bail réel solidaire \(BRS\) et location-accession \(PSLA\) : 76\u00a0105\u00a0€/);
    assert.match(t, /TVA à 5,5 % dans ou près d’un quartier prioritaire — Sous le plafond/);
  }
  // Sans plafonds transmis : aucune ligne, aucune valeur indéfinie
  const bare = R.buildRoadmap(baseInput());
  assert.doesNotMatch(step(bare, 'profil-officiel').details.join('\n'), /Plafonds de ressources|undefined|NaN/);
});

/* ------------------------------------------------------------------ pédagogie (v0.11.0) */

const PEDAGOGY_REQUIRED_TERMS = [
  'Accord de principe', 'Acte authentique', 'Apport', 'Appels de fonds', 'Assurance emprunteur', 'Attestation de financement',
  'Avant-contrat', 'Bail réel solidaire (BRS)', 'Capital restant dû', 'Compromis de vente', 'Condition suspensive',
  'Contrat de réservation', 'Courtier', 'Délai de réflexion', 'Délai de rétractation', 'Délégation d’assurance',
  'Dépôt de garantie', 'DPE', 'DVF', 'Frais de dossier', 'Frais de notaire', 'Garantie du prêt', 'HCSF', 'Hypothèque',
  'Indemnités de remboursement anticipé', 'Intérêts intercalaires', 'Loi Lemoine', 'Mensualité', 'Notaire', 'Offre d’achat',
  'Offre de prêt', 'ORIAS', 'Plan de financement', 'Prêt Action Logement', 'PTZ', 'Quotité', 'Reste à vivre',
  'Revenu fiscal de référence (RFR)', 'TAEG', 'Taux d’endettement', 'Taux d’usure', 'Taux nominal', 'VEFA',
];

const plainText = (paras) => (Array.isArray(paras) ? paras.join(' ') : '');

test('pédagogie : chaque étape et chaque chapitre ont une explication « En clair » détaillée, sans trou ni valeur indéfinie', () => {
  const seenSteps = new Set();
  const seenPhases = new Set();
  for (const route of ['auto', 'ancien', 'neuf', 'brs']) {
    for (const decision of [null, 'negotiate', 'switch']) {
      for (const broker of [false, true]) {
        for (const al of [true, false]) {
          const input = (broker ? brokerInput : baseInput)({ progress: { route, steps: {} }, bankComparison: decision ? bankComparison(decision) : null });
          input.profile.private_sector_action_logement = al;
          const m = R.buildRoadmap(input);
          const tag = `${route}/${decision}/${broker}/${al}`;
          for (const p of m.phases) {
            assert.ok(Array.isArray(p.plain) && p.plain.length >= 2, `chapitre ${p.id} : au moins deux paragraphes en clair (${tag})`);
            assert.ok(plainText(p.plain).length >= 450, `chapitre ${p.id} : explication trop courte (${plainText(p.plain).length}) (${tag})`);
            seenPhases.add(p.id);
            for (const s of p.steps) {
              assert.ok(Array.isArray(s.plain) && s.plain.length >= 3, `étape ${s.id} : au moins trois paragraphes en clair (${tag})`);
              const t = plainText(s.plain);
              assert.ok(t.length >= 750, `étape ${s.id} : explication trop courte (${t.length}) (${tag})`);
              for (const para of s.plain) {
                assert.ok(para.length >= 120, `étape ${s.id} : paragraphe trop court « ${para} »`);
                assert.match(para, /[.!?…»)]$/, `étape ${s.id} : paragraphe sans ponctuation finale « ${para} »`);
              }
              assert.doesNotMatch(t, /undefined|NaN|\bnull\b|\[object /, `étape ${s.id} (${tag})`);
              seenSteps.add(s.id);
            }
            assert.doesNotMatch(plainText(p.plain), /undefined|NaN|\bnull\b|\[object /, `chapitre ${p.id} (${tag})`);
          }
        }
      }
    }
  }
  assert.equal(seenPhases.size, 10, 'les 10 chapitres possibles sont couverts');
  assert.equal(seenSteps.size, 44, 'les 44 étapes possibles sont couvertes');
});

test('pédagogie : les explications nomment votre banque de référence, et pas une banque écrite en dur', () => {
  const cmp = bankComparison('switch');
  cmp.comparison.results[0].bank_name = 'Crédit Mutuel';
  for (const broker of [false, true]) {
    const m = R.buildRoadmap((broker ? brokerInput : baseInput)({ progress: { route: 'brs', steps: {} }, bankComparison: cmp }));
    assert.equal(m.bank.referenceName, 'Crédit Mutuel');
    // Le nom de l'onglet « Crédit & Dossier LBP » est un libellé de l'application, pas une banque conseillée
    const all = m.phases.flatMap((p) => [...p.plain, ...p.steps.flatMap((s) => s.plain)]).join('\n').replace(/Crédit & Dossier LBP/g, '');
    assert.doesNotMatch(all, /Banque Postale|LBP/, `aucune explication ne cite La Banque Postale (courtier : ${broker})`);
    assert.match(plainText(step(m, 'rdv-banque').plain), /Crédit Mutuel/);
  }
});

test('pédagogie : un lexique d’au moins 45 mots, avec des définitions complètes, rangé par ordre alphabétique', () => {
  const g = R.glossary;
  assert.ok(Array.isArray(g) && g.length >= 45, `au moins 45 mots (${g && g.length})`);
  const terms = g.map((e) => e.term);
  assert.equal(new Set(terms.map((t) => t.toLowerCase())).size, terms.length, 'aucun mot en double');
  for (const e of g) {
    assert.ok(typeof e.term === 'string' && e.term.length >= 2, 'mot présent');
    assert.ok(typeof e.def === 'string' && e.def.length >= 110, `définition détaillée pour « ${e.term} » (${e.def && e.def.length})`);
    assert.match(e.def, /[.»)]$/, `définition de « ${e.term} » terminée par un point`);
    assert.doesNotMatch(e.def, /undefined|NaN/);
  }
  const sorted = [...terms].sort((a, b) => a.localeCompare(b, 'fr', { sensitivity: 'base' }));
  assert.deepEqual(terms, sorted, 'ordre alphabétique');
  for (const t of PEDAGOGY_REQUIRED_TERMS) assert.ok(terms.includes(t), `mot attendu dans le lexique : ${t}`);
  // Les règles chiffrées du lexique sont celles appliquées ailleurs dans l'application
  const def = (t) => g.find((e) => e.term === t).def;
  assert.match(def('Taux d’endettement'), /35 %/);
  assert.match(def('Délai de réflexion'), /11e jour/);
  assert.match(def('Délai de rétractation'), /10 jours/);
  assert.match(def('Indemnités de remboursement anticipé'), /6 mois d’intérêts/);
  assert.match(def('Indemnités de remboursement anticipé'), /3 %/);
  assert.match(def('Loi Lemoine'), /200 000 €/);
  assert.match(def('Revenu fiscal de référence (RFR)'), /N-2/);
});

test('pédagogie : guide de lecture, explications en clair et lexique affichés, et leur ouverture conservée', () => {
  const m = R.buildRoadmap(baseInput());
  const html = R.renderRoadmapHtml(m, { openIds: new Set(['apport-matelas']) });
  assert.match(html, /<details class="rm-guide panel" data-rm-panel="guide">/);
  assert.match(html, /Comment lire cette feuille de route/);
  assert.match(html, /<details class="rm-glossary panel" data-rm-panel="glossary">/);
  const steps = m.phases.flatMap((p) => p.steps);
  assert.equal((html.match(/class="rm-plain"/g) || []).length, steps.length, 'une explication en clair par étape');
  assert.equal((html.match(/class="rm-phase-plain"/g) || []).length, m.phases.length, 'une explication en clair par chapitre');
  const glossaryHtml = html.slice(html.indexOf('data-rm-panel="glossary"'));
  assert.equal((glossaryHtml.match(/<dt /g) || []).length, R.glossary.length, 'tous les mots du lexique');
  // Dans l'étape ouverte : l'explication en clair vient avant le « pourquoi » et les règles détaillées
  const body = html.slice(html.indexOf('data-rm-step="apport-matelas"'));
  assert.ok(body.indexOf('class="rm-plain"') < body.indexOf('class="rm-why"'), 'En clair avant le pourquoi');
  assert.ok(body.indexOf('class="rm-why"') < body.indexOf('class="rm-details"'));
  assert.doesNotMatch(html, /undefined|NaN/);
  // Fermés par défaut, ouverts si la personne les a ouverts (conservé d'un rendu à l'autre)
  assert.doesNotMatch(html, /data-rm-panel="guide" open/);
  const open = R.renderRoadmapHtml(m, { openPanels: new Set(['guide', 'glossary']) });
  assert.match(open, /data-rm-panel="guide" open/);
  assert.match(open, /data-rm-panel="glossary" open/);
  // Prochaine action : sa première explication en clair est reprise
  assert.ok(m.stats.next && m.stats.next.plain.length);
  assert.match(html, /<p class="rm-next-plain">/, 'prochaine action expliquée');
});

test('pédagogie : chaque texte long s’écrit en lignes complètes, sur toute la largeur, un paragraphe après l’autre', () => {
  const m = R.buildRoadmap(baseInput());
  const html = R.renderRoadmapHtml(m, { openIds: new Set(['apport-matelas']) });
  const steps = m.phases.flatMap((p) => p.steps);
  const count = (re) => (html.match(re) || []).length;
  // Le titre reste au-dessus ; chaque paragraphe est un <p> distinct : on revient à la ligne entre deux idées
  assert.equal(count(/<div class="rm-plain"><strong class="rm-plain-title">En clair<\/strong><div class="rm-prose"><p>/g), steps.length);
  assert.equal(count(/<div class="rm-phase-plain"><strong class="rm-plain-title">Ce chapitre en clair<\/strong><div class="rm-prose"><p>/g), m.phases.length);
  assert.equal(count(/<div class="rm-phase-intro"><div class="rm-prose"><p>/g), m.phases.filter((p) => p.intro && p.intro.length).length);
  assert.equal(count(/<div class="rm-details"><strong>Pour comprendre<\/strong><div class="rm-prose"><p>/g), steps.filter((s) => s.details && s.details.length).length);
  assert.match(html, /<div class="rm-guide-body rm-prose rm-prose-items"><p><strong>/);
  assert.match(html, /<div class="rm-next-text rm-prose rm-prose-2"><p class="rm-next-plain">/);
  // Ni colonnes (difficiles à suivre : l'œil doit remonter en haut de la colonne suivante), ni largeur maximale
  // (elle laissait un grand vide à droite sur grand écran) : le texte va d'un bord à l'autre de son encadré
  const css = readFileSync(new URL('../../ui/styles.css', import.meta.url), 'utf8');
  assert.doesNotMatch(css, /(^|[\s{;])columns\s*:/m, 'aucune mise en colonnes');
  assert.doesNotMatch(css, /(^|[\s{;])column-(count|width|rule|gap|span|fill)\s*:/m, 'aucune propriété de colonnes');
  for (const sel of ['.rm-plain p', '.rm-phase-plain p', '.rm-guide-body p', '.rm-phase-intro p', '.rm-details p', '.rm-next p']) {
    const rule = css.match(new RegExp(`^${sel.replace(/[.]/g, '\\.')} \\{([^}]*)\\}`, 'm'));
    assert.ok(rule, `règle ${sel}`);
    assert.doesNotMatch(rule[1], /max-width/, `${sel} sans largeur maximale`);
    assert.match(rule[1], /margin: 0 0 \d+px/, `${sel} : un espace sépare deux paragraphes`);
  }
});

test('DPE : interdiction de louer décrite exactement (nouveau bail, renouvellement), calendrier susceptible de changer, calcul revu en 2026 et 2027 ; Éco-PTZ précis', () => {
  const m = R.buildRoadmap(baseInput());
  const passoire = m.boldMoves.find((b) => b.id === 'bold-passoire');
  assert.ok(passoire, 'piste « passoire thermique »');
  const all = `${passoire.pitch} ${passoire.risk}`;
  // Service-public (A17975) : l'interdiction vise les baux signés, renouvelés ou reconduits tacitement depuis le
  // 1er janvier 2025 ; un bail en cours n'est pas rompu. « Il ne peut plus être loué » était trop absolu.
  assert.doesNotMatch(all, /ne peut plus être loué/);
  assert.match(all, /nouveau bail/);
  assert.match(all, /renouvel/);
  assert.match(all, /1er janvier 2025/);
  assert.match(all, /1er janvier 2028/);
  // Vous pouvez y habiter : l'interdiction ne vise que la location
  assert.match(all, /habiter/);
  // Projet de loi « relance du logement » en discussion fin 2026 : le calendrier peut changer
  assert.match(all, /projet de loi/);
  // Calcul du DPE revu au 1er janvier 2026 puis au 1er janvier 2027, en faveur du chauffage électrique (A18446)
  assert.match(all, /1er janvier 2026/);
  assert.match(all, /1er janvier 2027/);
  assert.match(all, /Observatoire DPE/);
  // Éco-PTZ (F19905) : montants par nombre de travaux, 50 000 € seulement pour une rénovation globale ; demandé avec
  // le prêt d'achat, les devis détaillés peuvent être remis jusqu'au versement : pas « obligatoires avant l'offre »
  assert.match(all, /7 000/);
  assert.match(all, /30 000/);
  assert.match(all, /50 000 € pour une rénovation globale/);
  assert.doesNotMatch(all, /obligatoires avant l’offre/);
  assert.match(all, /au plus tard au versement/);
  assert.match(all, /3 ans/);
  // Plus de « forte décote » chiffrée sans source
  assert.doesNotMatch(all, /forte décote/);
  // Protocole de visite : même règle exacte
  const visit = m.phases.flatMap((p) => p.steps).find((s) => s.details && s.details.some((d) => /^DPE :/.test(d)));
  assert.ok(visit, 'étape de visite avec la règle DPE');
  const dpe = visit.details.find((d) => /^DPE :/.test(d));
  assert.match(dpe, /nouveau bail/);
  assert.match(dpe, /1er janvier 2028/);
  assert.match(dpe, /projet de loi/);
  assert.match(dpe, /habiter/);
  assert.ok(visit.actions.some((a) => /^DPE :.*Observatoire DPE/.test(a)), 'action de visite : DPE recalculé');
});

test('pédagogie : dépôt de garantie, acte authentique et courtier décrits sans approximation', () => {
  const g = Object.fromEntries(R.glossary.map((e) => [e.term, e.def]));
  // Dépôt de garantie : confié à un tiers (notaire le plus souvent, agence avec garantie financière, compte spécial en
  // VEFA : articles L271-2 et R261-29 du CCH), rendu en cas de rétractation ou de condition suspensive non réalisée
  assert.match(g['Dépôt de garantie'], /le plus souvent le notaire/);
  assert.match(g['Dépôt de garantie'], /garantie financière/);
  assert.match(g['Dépôt de garantie'], /achat sur plan/);
  assert.match(g['Dépôt de garantie'], /rétract/);
  // Acte authentique : sa force vient du notaire, officier public ; la publicité foncière le rend opposable à tous
  assert.match(g['Acte authentique'], /officier public/);
  assert.match(g['Acte authentique'], /publicité foncière/);
  assert.doesNotMatch(g['Acte authentique'], /Le notaire le conserve, ce qui lui donne/);
  const texts = (m) => allSteps(m).flatMap((s) => [...(s.plain || []), ...(s.details || [])]).concat(m.phases.flatMap((ph) => ph.plain || [])).join('\n');
  for (const route of ['ancien', 'neuf', 'brs']) {
    const all = texts(R.buildRoadmap(brokerInput({ progress: { route, steps: {} }, bankComparison: bankComparison('switch') })));
    assert.doesNotMatch(all, /bloquée? chez le notaire/, `${route} : le dépôt n'est pas toujours chez le notaire`);
    assert.doesNotMatch(all, /vous lui dites par écrit/, `${route} : « lui » ambigu (le courtier ou la banque ?)`);
  }
  const broker = R.buildRoadmap(brokerInput({ progress: { route: 'ancien', steps: {} }, bankComparison: bankComparison('switch') }));
  assert.match(step(broker, 'concurrence-banques').plain.join(' '), /vous dites au courtier, par écrit, quelles banques/);
});

test('pédagogie : chaque règle d’or est expliquée, sans changer la règle', () => {
  const m = R.buildRoadmap(brokerInput());
  assert.ok(m.guardrails.length >= 10);
  for (const g of m.guardrails) assert.ok(g.length >= 140, `règle d’or expliquée : « ${g} »`);
  assert.ok(m.guardrails.some((g) => /condition suspensive/.test(g) && /dépôt de garantie/.test(g)));
  assert.ok(m.guardrails.some((g) => /courtier/i.test(g) && /L519-6/.test(g)));
});
