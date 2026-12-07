// Tests du simulateur « Achat sur plan » (interface) : node --test scripts/tests/vefa.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';

const require = createRequire(import.meta.url);
const V = require('../../ui/vefa.js');
// Réponse réelle de GET /api/vefa (profil par défaut, réservation 01/2027, acte 04/2027, livraison 10/2028)
const RESP = JSON.parse(readFileSync(new URL('./fixtures/vefa-response.json', import.meta.url), 'utf8'));
const clone = (o) => JSON.parse(JSON.stringify(o));

/** Formulaire factice : `fields` donne la valeur (ou l'état coché) de chaque champ data-vf-field. */
function fakeForm(fields, calls = []) {
  const el = (v) => (typeof v === 'boolean' ? { checked: v, value: '' } : { value: v, checked: false });
  return {
    querySelector(sel) {
      const m = /data-vf-field="([^"]+)"/.exec(sel);
      return m && m[1] in fields ? el(fields[m[1]]) : null;
    },
    querySelectorAll(sel) {
      if (sel !== '[data-vf-call]') return [];
      return calls.map((c) => ({
        querySelector(s) {
          const m = /data-vf-call-field="([^"]+)"/.exec(s);
          return m && m[1] in c ? { value: c[m[1]] } : null;
        },
      }));
    },
  };
}

const BASE_FIELDS = {
  price: '',
  reduced_vat: false,
  reservation_month: '2027-01',
  acte_month: '2027-04',
  delivery_month: '2028-10',
  stage_at_signing: 'not_started',
  delay_months: '0',
  deposit_pct: '5',
  custom_schedule: false,
  disbursement_order: 'apport_then_prorata',
  deferral: 'partial',
  insurance_base: 'total_borrowed',
  max_prefinancing_months: '24',
  rent_overlap_months: '1',
  rent_override: '',
};

test('saisie à la française : virgule, espaces, symboles ; refus du texte', () => {
  assert.equal(V.parseDecimalInput('240 000'), 240000);
  assert.equal(V.parseDecimalInput('2,5 %'), 2.5);
  assert.equal(V.parseDecimalInput('1 050,50 €'), 1050.5);
  assert.equal(V.parseDecimalInput(''), null);
  assert.equal(V.parseDecimalInput('cinq'), null);
  assert.equal(V.parseDecimalInput('1e5'), null);
});

test('mois affichés en français', () => {
  assert.equal(V.monthLabel('2027-04'), 'avril 2027');
  assert.equal(V.monthLabel('2028-09', true), 'sept. 28');
  assert.equal(V.monthLabel('2028-13'), '2028-13');
});

test('lecture du formulaire : prix vide = enveloppe, loyer vide = profil, nombres à la française', () => {
  const s = V.readVefaForm(fakeForm({ ...BASE_FIELDS, price: '230 000', rent_override: '1 050,50', deposit_pct: '2,5' }), RESP.settings);
  assert.equal(s.price, 230000);
  assert.equal(s.rent_override, 1050.5);
  assert.equal(s.deposit_pct, 2.5);
  assert.equal(s.delay_months, 0);
  assert.equal(s.rent_overlap_months, 1);
  assert.equal('updated_at' in s, false, 'la date d’enregistrement est fixée par le serveur');

  const empty = V.readVefaForm(fakeForm(BASE_FIELDS), RESP.settings);
  assert.equal(empty.price, 0);
  assert.equal(empty.rent_override, null);

  assert.throws(() => V.readVefaForm(fakeForm({ ...BASE_FIELDS, deposit_pct: 'cinq' }), RESP.settings), /Dépôt de garantie/);
  assert.throws(() => V.readVefaForm(fakeForm({ ...BASE_FIELDS, delay_months: '1,5' }), RESP.settings), /Retard simulé/);
  // Hors limites : message en français avant tout envoi (le serveur refuserait un entier hors de 0 à 255 en anglais)
  assert.throws(() => V.readVefaForm(fakeForm({ ...BASE_FIELDS, delay_months: '300' }), RESP.settings), /Retard simulé : entre 0 et 24 mois/);
  assert.throws(() => V.readVefaForm(fakeForm({ ...BASE_FIELDS, delay_months: '-1' }), RESP.settings), /entre 0 et 24/);
  assert.throws(() => V.readVefaForm(fakeForm({ ...BASE_FIELDS, max_prefinancing_months: '5' }), RESP.settings), /entre 6 et 60/);
  assert.throws(() => V.readVefaForm(fakeForm({ ...BASE_FIELDS, rent_overlap_months: '4' }), RESP.settings), /entre 0 et 3/);
});

test('lecture de l’échéancier saisi ; un pourcentage illisible est refusé', () => {
  const calls = [
    { label: ' Fondations ', month: '2027-08', cumulative_pct: '35' },
    { label: 'Livraison', month: '2028-10', cumulative_pct: '100' },
  ];
  const s = V.readVefaForm(fakeForm({ ...BASE_FIELDS, custom_schedule: true }, calls), RESP.settings);
  assert.equal(s.custom_schedule, true);
  assert.deepEqual(s.calls, [
    { label: 'Fondations', month: '2027-08', cumulative_pct: 35 },
    { label: 'Livraison', month: '2028-10', cumulative_pct: 100 },
  ]);
  calls[0].cumulative_pct = 'trente';
  assert.throws(() => V.readVefaForm(fakeForm(BASE_FIELDS, calls), RESP.settings), /Appel n° 1/);
});

test('échéancier de départ : celui de la simulation, sans le retard simulé', () => {
  const resp = clone(RESP);
  resp.settings.delay_months = 2;
  const last = resp.simulation.calls.length - 1;
  resp.simulation.calls[last].month = '2028-12';
  resp.simulation.calls[last - 1].month = '2028-11';
  const calls = V.startingCalls(resp);
  assert.equal(calls[last].month, '2028-10');
  assert.equal(calls[last - 1].month, '2028-09');
  assert.equal(calls[0].month, RESP.simulation.calls[0].month, 'les appels avant l’achèvement ne bougent pas');
});

test('rendu complet : chiffres clés, leviers, graphique, tableau, explications, sans valeur manquante', () => {
  const html = V.renderVefaHtml(RESP, { detailsState: new Map() });
  for (const needle of [
    'Coût de l’attente jusqu’aux clés',
    'Mois le plus lourd',
    'Chaque mois après les clés',
    'Préfinancement',
    'Chaque mois de retard',
    'Payer les appels avec l’apport d’abord',
    'Différé total au lieu de partiel',
    'data-vf-chart',
    'Tableau mois par mois',
    'Comprendre l’achat sur plan',
  ]) {
    assert.ok(html.includes(needle), needle);
  }
  assert.ok(!/undefined|NaN|\[object /.test(html), 'aucune valeur manquante affichée');
  const cost = Math.round(RESP.simulation.construction_cost).toLocaleString('fr-FR').replace(/[  ]/g, ' ');
  assert.ok(html.includes(`${cost} €`), `coût de l’attente affiché : ${cost} €`);
  // Le mois le plus lourd est daté par le serveur et détaillé (ici le mois du préavis : loyer + crédit + charges)
  const peak = RESP.simulation.rows.find((r) => r.month === RESP.simulation.peak_month);
  assert.ok(peak, 'mois du pic présent dans le tableau');
  assert.equal(Math.round(peak.monthly_outflow * 100), Math.round(RESP.simulation.peak_monthly_with_rent * 100));
  assert.ok(html.includes(`${V.monthLabel(peak.month).replace(/^./, (c) => c.toUpperCase())} : loyer `), 'mois du pic affiché');
  assert.ok(html.includes(' + crédit ') && html.includes(' + charges '), 'composition du pic affichée');
  // Une ligne de tableau par mois simulé
  assert.equal((html.match(/class="vf-row /g) || []).length, RESP.simulation.rows.length);
  // Une colonne de survol par mois affiché dans le graphique (de l'acte à la fin)
  const fromActe = RESP.simulation.rows.filter((r) => r.month >= RESP.settings.acte_month).length;
  assert.equal((html.match(/class="vf-hit"/g) || []).length, fromActe);
});

test('explications : neuf chapitres, sources officielles uniquement, chiffres de la simulation', () => {
  const chapters = V.explanationChapters(RESP.simulation, RESP.settings);
  assert.equal(chapters.length, 9);
  for (const c of chapters.filter((x) => x.id !== 'limites')) {
    assert.ok(c.sources.length > 0, `sources du chapitre ${c.id}`);
    for (const k of c.sources) assert.ok(V.SRC[k], `source connue : ${k}`);
  }
  const hosts = new Set(Object.values(V.SRC).filter((s) => s.url).map((s) => new URL(s.url).host));
  assert.deepEqual([...hosts].sort(), ['bofip.impots.gouv.fr', 'www.anil.org', 'www.economie.gouv.fr', 'www.labanquepostale.fr', 'www.service-public.gouv.fr']);
  const server = readFileSync(new URL('../../crates/server/src/lib.rs', import.meta.url), 'utf8');
  const block = server.slice(server.indexOf('const OFFICIAL_INFO_HOSTS'), server.indexOf('];', server.indexOf('const OFFICIAL_INFO_HOSTS')));
  const allowed = new Set([...block.matchAll(/"([a-z0-9.-]+)"/g)].map((m) => m[1]));
  for (const h of hosts) assert.ok(allowed.has(h), `${h} doit être autorisé par /api/open-external`);

  const all = JSON.stringify(chapters);
  const eur = (v) => `${Math.round(v).toLocaleString('fr-FR').replace(/[  ]/g, ' ')} €`;
  const sim = RESP.simulation;
  assert.ok(all.includes(eur(sim.deposit_amount)), 'dépôt de garantie chiffré');
  assert.ok(all.includes(eur(sim.savings_from_apport_first)), 'économie de l’apport chiffrée');
  assert.ok(all.includes(eur(sim.extra_cost_of_total_deferral)), 'surcoût du différé total chiffré');
  assert.ok(all.includes(eur(sim.cost_per_month_of_delay)), 'coût d’un mois de retard chiffré');
  assert.ok(all.includes('3e trimestre 2028'), 'répond à la question posée (acte 2027, livraison fin 2028)');
  // Règles clés, telles que publiées par service-public.fr et l'ANIL
  for (const rule of ['35 % du prix', '70 %', '95 %', '5 % du prix si l’acte est signé dans l’année', 'clause pénale', '13 mois après la prise de possession', 'préavis d’un logement loué vide est d’un mois']) {
    assert.ok(all.includes(rule), rule);
  }
});

test('explications sans simulation : texte générique, aucun chiffre inventé', () => {
  const chapters = V.explanationChapters({ available: false }, {});
  const all = JSON.stringify(chapters);
  assert.ok(!all.includes('Dans votre simulation'));
  assert.ok(!/undefined|NaN/.test(all));
});

test('simulation impossible : le motif est affiché, pas de graphique', () => {
  const html = V.renderVefaHtml({
    settings: RESP.settings,
    default_price: 0,
    simulation: { available: false, warnings: ['Renseignez les mois de réservation, d’acte et de livraison.'] },
  });
  assert.ok(html.includes('Simulation impossible'));
  assert.ok(html.includes('Renseignez les mois'));
  assert.ok(!html.includes('data-vf-chart'));
  assert.ok(!/undefined|NaN/.test(html));
});

test('échéancier personnalisé : libellés échappés, limite de 15 appels', () => {
  const resp = clone(RESP);
  resp.settings.custom_schedule = true;
  resp.settings.calls = [{ label: '<img src=x onerror=alert(1)>', month: '2027-08', cumulative_pct: 35 }];
  const html = V.renderVefaHtml(resp);
  assert.ok(!html.includes('<img src=x'));
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
  resp.settings.calls = Array.from({ length: 15 }, (_, i) => ({ label: `A${i}`, month: '2028-10', cumulative_pct: 100 }));
  assert.match(V.renderVefaHtml(resp), /data-vf-add-call disabled/);
});

test('graphique : 5 séries dans l’ordre fixe de la palette', () => {
  assert.deepEqual(V.SERIES.map((s) => s.key), ['rent', 'interest_paid', 'insurance', 'loan_payment', 'owner_charges']);
  assert.deepEqual(V.SERIES.map((s) => s.color), ['var(--vf-s1)', 'var(--vf-s2)', 'var(--vf-s3)', 'var(--vf-s4)', 'var(--vf-s5)']);
  const css = readFileSync(new URL('../../ui/styles.css', import.meta.url), 'utf8');
  for (let i = 1; i <= 5; i += 1) {
    assert.equal((css.match(new RegExp(`--vf-s${i}:`, 'g')) || []).length, 2, `--vf-s${i} défini en clair et en sombre`);
  }
});

test('mois le plus lourd : celui que date le serveur, même après les clés', () => {
  const resp = clone(RESP);
  const last = resp.simulation.rows[resp.simulation.rows.length - 1];
  resp.simulation.peak_month = last.month;
  resp.simulation.peak_monthly_with_rent = last.monthly_outflow;
  const html = V.renderVefaHtml(resp, { detailsState: new Map() });
  assert.ok(html.includes(`${V.monthLabel(last.month).replace(/^./, (c) => c.toUpperCase())} : crédit `));
  assert.ok(!html.includes(`${V.monthLabel(last.month).replace(/^./, (c) => c.toUpperCase())} : loyer `));
  // Sans mois daté (ancienne réponse) : repli sur le maximum d’intérêts et d’assurance, sans valeur manquante
  delete resp.simulation.peak_month;
  const html2 = V.renderVefaHtml(resp, { detailsState: new Map() });
  assert.ok(html2.includes('Intérêts et assurance payés au plus haut'));
  assert.ok(!/undefined|NaN/.test(html2));
});

test('explications conformes aux sources relues lors de l’audit', () => {
  const chapters = V.explanationChapters(RESP.simulation, RESP.settings);
  const by = (id) => chapters.find((c) => c.id === id);
  const depot = by('depot');
  assert.equal(depot.bullets.length, 5, 'les 5 cas de restitution du dépôt (service-public.fr F2963)');
  assert.ok(JSON.stringify(depot).includes('à compter du lendemain de la première présentation de la lettre recommandée'));
  assert.ok(JSON.stringify(by('intercalaires')).includes('ne sont pas pris en compte dans le calcul du TAEG'));
  // Norme HCSF : 25 ans de remboursement + 2 ans de différé au plus en achat sur plan
  assert.ok(JSON.stringify(by('intercalaires')).includes('27 ans au total'), 'durée HCSF avec préfinancement');
  assert.ok(by('intercalaires').sources.includes('hcsf'));
  const livraison = JSON.stringify(by('livraison'));
  for (const rule of ['modèle H2', '90 jours après l’achèvement', '1 an après la réception des travaux', 'à partir de la réception des travaux', 'après le 31 décembre de l’année qui suit la déclaration']) {
    assert.ok(livraison.includes(rule), rule);
  }
  assert.ok(by('livraison').sources.includes('bofipTaxeFonciere'), 'déclaration H2 tardive : BOFiP');
  const apport = by('apport');
  assert.ok(JSON.stringify(apport).includes('« débloquer votre apport personnel en priorité »'), 'conseil La Banque Postale');
  assert.ok(apport.sources.includes('lbpEtapes'));
  const retard = JSON.stringify(by('retard'));
  assert.ok(retard.includes('frais de relogement') && retard.includes('garde-meubles'));
  assert.ok(retard.includes('exception d’inexécution') && retard.includes('clause résolutoire'), 'solde retenu avec prudence (F2956)');
  assert.ok(by('loyer').sources.includes('spZonesTendues'));
  // Aucune généralité non sourcée sur la fréquence des pratiques
  const all = JSON.stringify(chapters);
  for (const claim of ['souvent', 'la plus courante', 'est fréquent', 'toute la petite couronne']) {
    assert.ok(!all.includes(claim), claim);
  }
});

test('graphique VEFA : chaque colonne focalisable a un rôle d’image, son libellé est donc lu (axe : aria-prohibited-attr)', () => {
  const html = V.renderVefaHtml(RESP, { detailsState: new Map() });
  const hits = [...html.matchAll(/<rect\b[^>]*class="vf-hit"[^>]*>/g)].map((m) => m[0]);
  assert.ok(hits.length > 0, 'zones de survol présentes');
  for (const rect of hits) {
    assert.match(rect, /\brole="img"/, rect);
    assert.match(rect, /\baria-label="[^"]+"/, rect);
  }
});
