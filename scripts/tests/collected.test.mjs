// Informations recueillies dans la feuille de route : node --test scripts/tests/collected.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const R = require('../../ui/roadmap.js');
const { FACTS, FACT_GROUPS, LOCKED_FIELD_LABELS, parseFact, formatFact, collectedLocks } = R.facts;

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

function station(id, score) {
  return {
    score,
    station: { id, name: id, lines: ['M14'], minutes_to_paris_center: 18, median_t2_price_per_m2: 4500, has_existing_rail_today: true },
    buyable_m2_ancien: 38,
    buyable_m2_neuf: 36,
    buyable_m2_brs: 55,
    accessible_ancien: true,
    accessible_neuf: true,
    accessible_brs: true,
  };
}

function input(progress = {}, profile = {}) {
  return {
    today: TODAY,
    profile: {
      total_savings: 45000,
      safety_cushion: 6000,
      current_rent: 950,
      lbp_nominal_rate_pct: 3.3,
      target_duration_years: 25,
      insurance_rate_pct: 0.34,
      delegation_insurance_rate_pct: 0.12,
      min_surface_m2: 34,
      private_sector_action_logement: true,
      ...profile,
    },
    envelopes: [
      envelope('ancien_primo', { max_purchase_price: 172000 }),
      envelope('neuf_vefa', { max_purchase_price: 216000, ptz_amount: 60000, action_logement_amount: 30000, total_borrowed: 205000 }),
      envelope('neuf_tva55', { max_purchase_price: 230000, ptz_amount: 60000, action_logement_amount: 30000 }),
      envelope('neuf_brs', { max_purchase_price: 201000, ptz_amount: 60000, action_logement_amount: 30000, total_borrowed: 190000 }),
    ],
    opportunities: [station('a', 96), station('b', 95), station('c', 91), station('d', 90)],
    listings: [],
    checklist: [],
    progress: { steps: {}, target_date: '2027-07-01', ...progress },
  };
}

const steps = (m) => m.phases.flatMap((p) => p.steps);
const stepOf = (m, id) => steps(m).find((s) => s.id === id);
const factOf = (m, sid, fid) => (stepOf(m, sid).facts || []).find((f) => f.id === fid);
const notesText = (m, sid, fid) => factOf(m, sid, fid).notes.map((n) => `${n.tone}: ${n.text}`).join('\n');

/* ------------------------------------------------------------------ catalogue identique au serveur */

/** Lit `COLLECTED_FACTS` dans crates/domain/src/lib.rs : (identifiant, libellé, nature). */
function rustCatalog() {
  const src = readFileSync(fileURLToPath(new URL('../../crates/domain/src/lib.rs', import.meta.url)), 'utf8');
  const block = src.slice(src.indexOf('pub const COLLECTED_FACTS'));
  const body = block.slice(0, block.indexOf('\n];'));
  const consts = {
    FACT_AMOUNT: { kind: 'Amount', min: 0, max: 5000000 },
    FACT_FEES: { kind: 'Amount', min: 0, max: 20000 },
    FACT_RATE: { kind: 'Rate', positive: true, max: 20 },
    FACT_TAEG: { kind: 'Rate', positive: true, max: 25 },
    FACT_INSURANCE: { kind: 'Rate', positive: false, max: 3 },
  };
  // Les constantes elles-mêmes sont relues, pour qu'un changement côté serveur fasse échouer ce test
  for (const [name, want] of Object.entries(consts)) {
    const m = new RegExp(`const ${name}: FactKind = FactKind::(\\w+) \\{([^}]*)\\}`).exec(src);
    assert.ok(m, `constante ${name} introuvable`);
    const got = { kind: m[1] };
    for (const [, k, v] of m[2].matchAll(/(\w+):\s*([^,\n]+)/g)) {
      got[k] = v.trim() === 'Decimal::ZERO' ? 0 : v.trim() === 'true' ? true : v.trim() === 'false' ? false : Number(v.replace(/dec!\(|\)|_/g, ''));
    }
    assert.deepEqual(got, want, `constante ${name}`);
  }
  const guarantees = [.../pub const FACT_GUARANTEES: &\[&str\] = &\[([^\]]*)\]/.exec(src)[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
  const out = [];
  for (const m of body.matchAll(/\(\s*"([a-z0-9-]+)",\s*"([^"]+)",\s*([\s\S]*?)\),?\s*(?=\s*(?:\n\s*(?:\(|\/\/)|$))/g)) {
    const kindSrc = m[3].trim().replace(/,$/, '');
    let kind;
    if (consts[kindSrc]) kind = consts[kindSrc];
    else if (kindSrc === 'FactKind::Date') kind = { kind: 'Date' };
    else if (kindSrc === 'FactKind::Month') kind = { kind: 'Month' };
    else if (kindSrc === 'FactKind::Orias') kind = { kind: 'Orias' };
    else if (/^FactKind::Years/.test(kindSrc)) {
      const [, min, max] = /min:\s*(\d+),\s*max:\s*(\d+)/.exec(kindSrc);
      kind = { kind: 'Years', min: Number(min), max: Number(max) };
    } else if (/^FactKind::Text/.test(kindSrc)) kind = { kind: 'Text', maxChars: Number(/max_chars:\s*(\d+)/.exec(kindSrc)[1]) };
    else if (/^FactKind::Amount/.test(kindSrc)) {
      const [, min, max] = /min:\s*dec!\(([\d_]+)\),\s*max:\s*dec!\(([\d_]+)\)/.exec(kindSrc);
      kind = { kind: 'Amount', min: Number(min.replace(/_/g, '')), max: Number(max.replace(/_/g, '')) };
    } else if (kindSrc === 'FactKind::Choice(FACT_GUARANTEES)') kind = { kind: 'Choice', choices: guarantees };
    else if (/^FactKind::Choice\(&\[/.test(kindSrc)) kind = { kind: 'Choice', choices: [...kindSrc.matchAll(/"([^"]+)"/g)].map((x) => x[1]) };
    else assert.fail(`nature non reconnue : ${kindSrc}`);
    out.push({ id: m[1], label: m[2], ...kind });
  }
  return out;
}

function jsKind(f) {
  switch (f.kind) {
    case 'Amount':
      return { kind: 'Amount', min: f.min, max: f.max };
    case 'Rate':
      return { kind: 'Rate', positive: f.positive, max: f.max };
    case 'Years':
      return { kind: 'Years', min: f.min, max: f.max };
    case 'Text':
      return { kind: 'Text', maxChars: f.maxChars };
    case 'Choice':
      return { kind: 'Choice', choices: f.choices.map((c) => c.value) };
    default:
      return { kind: f.kind };
  }
}

test('catalogue : mêmes identifiants, libellés et natures que le serveur (COLLECTED_FACTS)', () => {
  const rust = rustCatalog();
  assert.equal(rust.length, 52, 'toutes les entrées Rust lues');
  assert.deepEqual(
    FACTS.map((f) => ({ id: f.id, label: f.label, ...jsKind(f) })),
    rust,
  );
});

test('catalogue : chaque information a un groupe, une étape existante et des champs verrouillés connus', () => {
  const groupIds = new Set(FACT_GROUPS.map((g) => g.id));
  // Toutes les étapes de toutes les configurations (pistes, courtier, Action Logement)
  const all = new Set();
  for (const route of ['ancien', 'neuf', 'brs']) {
    for (const broker of [false, true]) {
      const m = R.buildRoadmap(input({ route }, { use_broker: broker, private_sector_action_logement: true }));
      steps(m).forEach((s) => all.add(s.id));
    }
  }
  for (const f of FACTS) {
    assert.ok(groupIds.has(f.group), `${f.id} : groupe ${f.group}`);
    assert.ok(f.steps.length >= 1, `${f.id} : au moins une étape`);
    for (const s of f.steps) assert.ok(all.has(s), `${f.id} : étape inconnue ${s}`);
    for (const field of f.locks || []) assert.ok(LOCKED_FIELD_LABELS[field], `${f.id} : libellé du champ ${field}`);
  }
  for (const g of FACT_GROUPS) assert.ok(FACTS.some((f) => f.group === g.id), `groupe ${g.id} non vide`);
});

/* ------------------------------------------------------------------ saisie à la française */

test('saisie : formes françaises ramenées à la valeur canonique du serveur', () => {
  const ok = (id, raw, value) => assert.deepEqual(parseFact(id, raw), { ok: true, value }, `${id} « ${raw} »`);
  ok('bank-accord-amount', '245 000', '245000');
  ok('bank-accord-amount', '245 000,50 €', '245000.5');
  ok('bank-accord-amount', '0', '0');
  ok('bank-accord-rate', '3,15 %', '3.15');
  ok('bank-accord-rate', '3.150', '3.15');
  ok('bank-accord-rate', '03,1', '3.1');
  ok('bank-accord-insurance', '0', '0');
  ok('bank-accord-duration', '25 ans', '25');
  ok('bank-accord-date', '05/01/2027', '2027-01-05');
  ok('bank-accord-date', '2027-01-05', '2027-01-05');
  ok('lot-acte-month', '06/2027', '2027-06');
  ok('lot-acte-month', '2027-06', '2027-06');
  ok('broker-orias', '12 345 678', '12345678');
  ok('notary-name', '  Maître   Durand,\nVillejuif  ', 'Maître Durand, Villejuif');
  ok('bank-accord-guarantee', 'hypotheque_ppd', 'hypotheque_ppd');
  ok('bank-accord-amount', '   ', null);
  ok('bank-accord-guarantee', '', null);
});

test('saisie : valeurs refusées comme le serveur les refuserait, avec un message clair', () => {
  const bad = (id, raw) => {
    const r = parseFact(id, raw);
    assert.equal(r.ok, false, `${id} « ${raw} » refusé`);
    assert.ok(r.error && r.error.length > 10, `${id} : message`);
  };
  bad('bank-accord-amount', '-5');
  bad('bank-accord-amount', '12,345');
  bad('bank-accord-amount', '5000001');
  bad('bank-accord-amount', 'environ 200 000');
  bad('bank-accord-dossier-fees', '25000');
  bad('bank-accord-rate', '0');
  bad('bank-accord-rate', '3,1234');
  bad('bank-accord-rate', '21');
  bad('bank-accord-taeg', '26');
  bad('bank-accord-insurance', '3,5');
  bad('bank-accord-duration', '4');
  bad('bank-accord-duration', '25,5');
  bad('bank-accord-date', '31/02/2027');
  bad('bank-accord-date', '2041-01-01');
  bad('bank-accord-date', '2023-12-31');
  bad('lot-acte-month', '13/2027');
  bad('lot-price', '19999');
  bad('broker-orias', '1234567');
  bad('bank-accord-guarantee', 'caution_mutuelle');
  bad('broker-name', 'x'.repeat(121));
  bad('inconnue', '1');
});

test('affichage : montants, taux, dates et choix lisibles', () => {
  assert.equal(formatFact('bank-accord-amount', '245000'), '245 000 €');
  assert.equal(formatFact('bank-accord-amount', '350.5'), '350,50 €');
  assert.equal(formatFact('bank-accord-rate', '3.15'), '3,15 %');
  assert.equal(formatFact('bank-accord-rate', '3.125'), '3,125 %');
  assert.equal(formatFact('bank-accord-duration', '25'), '25 ans');
  assert.equal(formatFact('bank-accord-date', '2027-01-05'), '5 janvier 2027');
  assert.equal(formatFact('lot-acte-month', '2027-06'), 'juin 2027');
  assert.equal(formatFact('broker-orias', '12345678'), '12 345 678');
  assert.equal(formatFact('lot-vat', 'reduced'), 'TVA à 5,5 %');
  assert.equal(formatFact('loan-offer-bank', 'reference', 'Ma Banque'), 'Ma Banque');
});

/* ------------------------------------------------------------------ verrous : mêmes règles que le serveur */

test('verrous : mêmes champs et même priorité que apply_to_profile / apply_to_vefa', () => {
  assert.deepEqual(collectedLocks({}), { profile: [], vefa: [] });
  const all = collectedLocks({
    'bank-accord-rate': '3.05',
    'bank-accord-insurance': '0.3',
    'bank-accord-dossier-fees': '400',
    'bank-accord-guarantee': 'hypotheque_ppd',
    'al-test-result': 'not_eligible',
    'broker-mandate-fees': '1800',
    'delegation-rate': '0.1',
    'lot-price': '238000',
    'lot-vat': 'reduced',
    'reservation-date': '2027-02-10',
    'lot-acte-month': '2027-06',
    'lot-delivery-month': '2028-12',
    'notary-name': 'Maître Test',
  });
  assert.deepEqual(all.profile.map((l) => `${l.field}<-${l.fact}`), [
    'lbp_nominal_rate_pct<-bank-accord-rate',
    'insurance_rate_pct<-bank-accord-insurance',
    'lbp_dossier_fees<-bank-accord-dossier-fees',
    'lbp_dossier_fees_negotiated<-bank-accord-dossier-fees',
    'guarantee_type<-bank-accord-guarantee',
    'private_sector_action_logement<-al-test-result',
    'broker_fees_eur<-broker-mandate-fees',
    'broker_fees_negotiated<-broker-mandate-fees',
    'delegation_insurance_rate_pct<-delegation-rate',
  ]);
  assert.deepEqual(all.vefa.map((l) => `${l.field}<-${l.fact}`), [
    'price<-lot-price',
    'reduced_vat<-lot-vat',
    'reservation_month<-reservation-date',
    'acte_month<-lot-acte-month',
    'delivery_month<-lot-delivery-month',
  ]);
  // L'offre de prêt de la banque de référence prime sur l'accord de principe ; celle d'une autre banque, jamais
  const ref = collectedLocks({ 'bank-accord-rate': '3.05', 'loan-offer-bank': 'reference', 'loan-offer-rate': '2.95' });
  assert.deepEqual(ref.profile, [{ field: 'lbp_nominal_rate_pct', fact: 'loan-offer-rate' }]);
  const other = collectedLocks({ 'bank-accord-rate': '3.05', 'loan-offer-bank': 'other', 'loan-offer-rate': '2.95' });
  assert.deepEqual(other.profile, [{ field: 'lbp_nominal_rate_pct', fact: 'bank-accord-rate' }]);
  const noBank = collectedLocks({ 'loan-offer-rate': '2.95' });
  assert.deepEqual(noBank.profile, []);
  // Identifiants inconnus (sauvegarde plus récente) ignorés
  assert.deepEqual(collectedLocks({ 'future-fact': 'x' }), { profile: [], vefa: [] });
});

/* ------------------------------------------------------------------ intégration dans les étapes */

test('étapes : le bloc « Informations reçues » suit les courriers et précède les notes', () => {
  const m = R.buildRoadmap(input({ facts: { 'bank-accord-rate': '3.05' } }));
  const rdv = stepOf(m, 'rdv-banque');
  assert.deepEqual(rdv.facts.map((f) => f.id), FACTS.filter((f) => f.steps.includes('rdv-banque')).map((f) => f.id));
  const rate = rdv.facts.find((f) => f.id === 'bank-accord-rate');
  assert.equal(rate.value, '3.05');
  assert.equal(rate.display, '3,05 %');
  assert.equal(rate.input, '3,05');
  assert.match(rate.notes.map((n) => n.text).join(' '), /Remplace votre hypothèse, désormais en lecture seule : Taux nominal LBP/);
  const html = R.renderRoadmapHtml(m, { openIds: new Set(['rdv-banque']) });
  const article = html.slice(html.indexOf('data-rm-step="rdv-banque"'));
  const iLetter = article.indexOf('class="rm-letters"');
  const iFacts = article.indexOf('class="rm-facts"');
  const iNote = article.indexOf('data-rm-note="rdv-banque"');
  assert.ok(iLetter > 0 && iFacts > iLetter && iNote > iFacts, 'courriers, puis informations reçues, puis notes');
  assert.match(article, /data-rm-fact="bank-accord-rate" data-rm-fact-step="rdv-banque"/);
  assert.match(article, /<label class="rm-fact-label" for="rm-fact-rdv-banque-bank-accord-rate">Taux nominal indicatif, hors assurance<\/label>/);
  // Champ vide : aide (ce qu'il remplacera) et message d'erreur ; champ rempli et verrouillant : la note suffit
  assert.match(article, /aria-describedby="rm-fact-rdv-banque-bank-accord-insurance-hint rm-fact-rdv-banque-bank-accord-insurance-error"/);
  assert.match(article, /id="rm-fact-rdv-banque-bank-accord-insurance-hint">Remplacera dans l’onglet Crédit : Assurance groupe CNP\.</);
  assert.match(article, /aria-describedby="rm-fact-rdv-banque-bank-accord-rate-error"/);
  assert.doesNotMatch(article, /id="rm-fact-rdv-banque-bank-accord-rate-hint"/);
  assert.doesNotMatch(html, /undefined|NaN|\[object Object\]/);
});

test('étapes : chaque information apparaît dans une étape affichée pour sa piste', () => {
  const ancien = R.buildRoadmap(input({ route: 'ancien' }, { use_broker: true }));
  const neuf = R.buildRoadmap(input({ route: 'neuf' }, { use_broker: true }));
  const shown = (m) => new Set(steps(m).flatMap((s) => (s.facts || []).map((f) => f.id)));
  const a = shown(ancien);
  const n = shown(neuf);
  for (const f of FACTS) {
    assert.ok(a.has(f.id) || n.has(f.id), `${f.id} saisissable dans au moins une piste`);
  }
  for (const id of ['purchase-price', 'offer-accepted-date', 'precontract-date']) assert.ok(a.has(id), `${id} dans l’ancien`);
  for (const id of ['lot-price', 'lot-vat', 'reservation-date', 'delivery-date', 'completion-date']) assert.ok(n.has(id), `${id} dans le neuf`);
});

/* ------------------------------------------------------------------ notes déduites */

test('notes : délais légaux de l’offre de prêt (11e jour, 30 jours, 4 mois)', () => {
  const m = R.buildRoadmap(input({
    facts: { 'loan-offer-received-date': '2027-04-01', 'loan-offer-accepted-date': '2027-04-08', 'act-date': '2027-08-20' },
  }));
  assert.match(notesText(m, 'offre-pret', 'loan-offer-received-date'), /à partir du 12 avril 2027 .*L313-34.*jusqu’au 1 mai 2027/);
  const acc = notesText(m, 'offre-pret', 'loan-offer-accepted-date');
  assert.match(acc, /warn: Avant le 11e jour .* à partir du 12 avril 2027/);
  assert.match(acc, /warn: L’acte \(20 août 2027\) .* caduque le 8 août 2027 \(article L313-36/);
  const ok = R.buildRoadmap(input({ facts: { 'loan-offer-received-date': '2027-04-01', 'loan-offer-accepted-date': '2027-04-12' } }));
  const okTxt = notesText(ok, 'offre-pret', 'loan-offer-accepted-date');
  assert.doesNotMatch(okTxt, /warn/);
  assert.match(okTxt, /au plus tard le 12 août 2027/);
});

test('notes : condition de prêt d’au moins un mois et compte à rebours', () => {
  const short = R.buildRoadmap(input({ route: 'ancien', facts: { 'precontract-date': '2027-03-31', 'loan-condition-deadline': '2027-04-29' } }));
  assert.match(notesText(short, 'conditions-suspensives', 'loan-condition-deadline'), /warn: Moins d’un mois .*L313-41/);
  const fine = R.buildRoadmap(input({ route: 'ancien', facts: { 'precontract-date': '2027-03-31', 'loan-condition-deadline': '2027-04-30' } }));
  const t = notesText(fine, 'conditions-suspensives', 'loan-condition-deadline');
  assert.doesNotMatch(t, /L313-41/, '31 mars + 1 mois = 30 avril (fin de mois)');
  assert.match(t, /Échéance dans 150 jours/);
  const received = R.buildRoadmap(input({ route: 'ancien', facts: { 'loan-condition-deadline': '2027-04-30', 'loan-offer-received-date': '2027-04-10' } }));
  assert.equal(notesText(received, 'conditions-suspensives', 'loan-condition-deadline'), '', 'plus de compte à rebours une fois l’offre reçue');
});

test('notes : écarts avec le plan (accord, attestation, prix, Action Logement, durée)', () => {
  const m = R.buildRoadmap(input({
    route: 'ancien',
    facts: {
      'bank-accord-amount': '150000',
      'bank-accord-duration': '20',
      'bank-attestation-date': '2026-08-15',
      'bank-attestation-amount': '165000',
      'purchase-price': '175000',
    },
  }));
  assert.match(notesText(m, 'rdv-banque', 'bank-accord-amount'), /warn: Inférieur de 10 000 € au total .*160 000 €/);
  assert.match(notesText(m, 'rdv-banque', 'bank-accord-duration'), /Votre profil simule 25 ans/);
  assert.match(notesText(m, 'attestation-financement', 'bank-attestation-date'), /warn: Plus de 3 mois : périmée depuis le 15 novembre 2026/);
  const price = notesText(m, 'offre-ecrite', 'purchase-price');
  assert.match(price, /warn: Au-dessus de votre budget maximal dans l’ancien \(172 000 €/);
  assert.match(price, /warn: Au-dessus du prix attesté par votre banque \(165 000 €\)/);
  const al = R.buildRoadmap(input({ route: 'neuf', facts: { 'al-granted-amount': '25000' } }));
  assert.match(notesText(al, 'action-logement', 'al-granted-amount'), /warn: Inférieur aux 30 000 € que votre plan prévoit/);
});

test('notes : dépôt de garantie de la réservation plafonné (R261-28 CCH), au mois près', () => {
  const dep = (acte, amount) => notesText(
    R.buildRoadmap(input({ route: 'neuf', facts: { 'lot-price': '200000', 'reservation-date': '2027-02-10', 'lot-acte-month': acte, 'deposit-amount': amount } })),
    'contrat-reservation',
    'deposit-amount',
  );
  assert.equal(dep('2027-12', '10000'), '', '5 % dans l’année : 10 000 € permis');
  assert.match(dep('2027-12', '10001'), /warn: Au-dessus du plafond légal de 5 %/);
  assert.match(dep('2028-02', '10000'), /info: Si l’acte est signé plus d’un an .* 2 % du prix \(4 000 €\)/, '12 mois : selon le jour exact');
  assert.match(dep('2028-03', '4001'), /warn: Au-dessus du plafond légal de 2 %/);
  assert.equal(dep('2028-03', '4000'), '');
  assert.match(dep('2029-03', '1'), /warn: Aucun dépôt ne peut être exigé/);
});

test('notes : courtier (fin de mandat, facture avant les fonds, montant facturé)', () => {
  const m = R.buildRoadmap(input({
    facts: { 'broker-mandate-end': '2027-03-01', 'broker-mandate-fees': '1800', 'broker-invoice-amount': '2000', 'broker-invoice-date': '2027-06-20', 'act-date': '2027-07-01' },
  }, { use_broker: true }));
  assert.match(notesText(m, 'courtier-mandat', 'broker-mandate-end'), /warn: Le mandat s’arrête avant l’acceptation prévue de l’offre de prêt \(vers le 7 juin 2027\)/);
  assert.match(notesText(m, 'courtier-honoraires', 'broker-invoice-amount'), /warn: Supérieur de 200\u00a0€ aux honoraires écrits au mandat/);
  assert.match(notesText(m, 'courtier-honoraires', 'broker-invoice-date'), /warn: .*L519-6/);
});

test('notes : livraison (1 et 13 mois, fin de mois) et déclaration H2 (90 jours)', () => {
  const m = R.buildRoadmap(input({ route: 'neuf', facts: { 'delivery-date': '2028-01-31', 'completion-date': '2028-01-15' } }));
  assert.match(notesText(m, 'livraison-reserves', 'delivery-date'), /au plus tard le 29 février 2028 .*1642-1.*jusqu’au 28 février 2029 \(article 1648\)/);
  assert.match(notesText(m, 'taxe-fonciere-h1', 'completion-date'), /au plus tard le 14 avril 2028 \(90 jours, article 1406/);
});

test('notes : date d’acte différente de la date visée, avec bouton pour la reprendre', () => {
  const m = R.buildRoadmap(input({ facts: { 'act-date': '2027-07-09' } }));
  const n = factOf(m, 'preparer-signature', 'act-date').notes;
  assert.equal(n[0].action.kind, 'target');
  assert.equal(n[0].action.value, '2027-07-09');
  const html = R.renderRoadmapHtml(m, { openIds: new Set(['preparer-signature']) });
  assert.match(html, /data-rm-use-target="2027-07-09"/);
  const same = R.buildRoadmap(input({ facts: { 'act-date': '2027-07-01' } }));
  assert.equal(factOf(same, 'preparer-signature', 'act-date').notes.length, 0);
});

test('notes : offre de prêt hors de la condition suspensive, banque de l’offre', () => {
  const m = R.buildRoadmap(input({
    route: 'ancien',
    facts: { 'loan-condition-rate': '3.5', 'loan-condition-amount': '160000', 'loan-offer-rate': '3.6', 'loan-offer-amount': '150000', 'loan-offer-bank': 'other' },
  }));
  const rate = notesText(m, 'offre-pret', 'loan-offer-rate');
  assert.match(rate, /warn: Supérieur au taux maximal écrit dans la condition de prêt \(3,50 %\)/);
  assert.match(rate, /Offre d’une autre banque/);
  assert.doesNotMatch(rate, /lock:/, 'une autre banque ne remplace pas le taux de l’onglet Crédit');
  assert.match(notesText(m, 'offre-pret', 'loan-offer-amount'), /warn: Inférieur au montant écrit dans la condition de prêt/);
  const refOffer = R.buildRoadmap(input({ facts: { 'bank-accord-rate': '3.4', 'loan-offer-bank': 'reference', 'loan-offer-rate': '3.2' } }));
  assert.match(notesText(refOffer, 'offre-pret', 'loan-offer-rate'), /lock: Remplace votre hypothèse, désormais en lecture seule : Taux nominal LBP/);
  assert.match(notesText(refOffer, 'rdv-banque', 'bank-accord-rate'), /pris le relais/);
});

/* ------------------------------------------------------------------ onglet Crédit : lecture seule */

test('onglet Crédit : panneau en lecture seule, reçues et attendues, sans aucun champ modifiable', () => {
  const m = R.buildRoadmap(input({ route: 'ancien', facts: { 'bank-accord-rate': '3.05', 'notary-name': 'Maître <b>Test</b>', 'bank-accord-amount': '150000' } }));
  const col = m.collected;
  assert.equal(col.received, 3);
  assert.ok(col.expected > col.received);
  const html = R.renderCollectedPanelHtml(m);
  assert.doesNotMatch(html, /<input|<select|<textarea|contenteditable/, 'aucune saisie possible dans l’onglet Crédit');
  assert.match(html, /Maître &lt;b&gt;Test&lt;\/b&gt;/, 'texte saisi échappé');
  assert.match(html, /3,05 %/);
  assert.match(html, /Remplace dans cet onglet : Taux nominal LBP/);
  assert.match(html, /data-rm-goto="rdv-banque"/);
  assert.match(html, /En attente/);
  assert.match(html, /Inférieur de 10 000 €/, 'les alertes suivent la valeur dans l’onglet Crédit');
  assert.doesNotMatch(html, /undefined|NaN|\[object Object\]/);
  // Les groupes avec une valeur reçue sont ouverts, les autres repliés
  assert.match(html, /data-cf-group="banque" open/);
  assert.match(html, /data-cf-group="courtier"|data-cf-group="offre"/);
});

test('onglet Crédit : une valeur reçue reste visible quand son étape est masquée', () => {
  // Courtier désactivé : son chapitre disparaît, mais les honoraires notés s'appliquent toujours
  const m = R.buildRoadmap(input({ facts: { 'broker-mandate-fees': '1800' } }, { use_broker: false }));
  const item = m.collected.groups.flatMap((g) => g.items).find((it) => it.id === 'broker-mandate-fees');
  assert.equal(item.steps.length, 0);
  const html = R.renderCollectedPanelHtml(m);
  assert.match(html, /1 800 €/);
  assert.match(html, /Étape masquée avec vos réglages actuels/);
  // Les informations attendues d'une étape masquée ne sont pas listées comme « en attente »
  assert.ok(!m.collected.groups.flatMap((g) => g.items).some((it) => it.id === 'broker-orias'));
});
