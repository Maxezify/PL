/*
 * Feuille de route Maxence-Immo — de la préparation du dossier à la remise des clés.
 *
 * Module sans dépendance : `buildRoadmap()` construit un modèle personnalisé (profil, enveloppes LBP, gares,
 * annonces, avancement) et `renderRoadmapHtml()` le transforme en HTML. Testé par scripts/tests/roadmap.test.mjs.
 *
 * Repères réglementaires (vérifiés le 02/12/2026 sur service-public.fr, anil.org et les grilles des banques) :
 *  - PTZ : offres de prêt émises jusqu'au 31/12/2027 ; en zone A / A bis, neuf (VEFA) et BRS/PSLA uniquement
 *    (l'ancien avec travaux est réservé aux zones B2/C) ; ressources = max(RFR N-2, coût total / 9) ;
 *    résidence principale (8 mois par an) pendant 6 ans à compter du déblocage ; seuls les établissements
 *    ayant signé une convention avec l'État le distribuent, et aucun n'est obligé de l'accorder.
 *  - Éco-PTZ : jusqu'à 50 000 €, offres émises jusqu'au 31/12/2027, cumulable avec le prêt principal.
 *  - Prêt Action Logement : 1 % (hors assurance), jusqu'à 30 000 € en zone A, salariés du privé, sous conditions.
 *  - Offre de prêt : maintenue 30 jours au moins, acceptée au plus tôt le 11e jour (réflexion de 10 jours),
 *    caduque si la vente n'est pas conclue dans les 4 mois de l'acceptation ; refuser une offre ne coûte aucun
 *    frais d'étude ; refus d'un prêt d'au moins 10 % du capital = dégagement des autres prêts.
 *  - Avant-contrat : rétractation 10 jours ; condition suspensive de prêt d'au moins 1 mois ; une clause imposant
 *    le dépôt de la demande sous 10 jours ajoute aux exigences légales (Cass. 3e civ. 12/02/2014).
 *  - VEFA : dépôt de garantie ≤ 5 % si l'acte de vente est signé dans l'année, ≤ 2 % entre 1 et 2 ans, 0 au-delà,
 *    sur un compte spécial au nom de l'acheteur ; restitué notamment si le prêt est refusé, si le prix dépasse
 *    de plus de 5 % le prix prévisionnel révisé ou si la valeur baisse de plus de 10 % (sous 3 mois) ; appels de
 *    fonds plafonnés à 35 % (fondations), 70 % (hors d'eau), 95 % (achèvement), solde à la livraison.
 *  - Banque : domiciliation des revenus non imposable sans avantage individualisé écrit, 10 ans au plus ;
 *    mobilité bancaire gratuite en 22 jours ouvrés (livrets exclus) ; indemnités de remboursement anticipé
 *    ≤ 6 mois d'intérêts et ≤ 3 % du capital restant dû, non dues après une vente liée à un changement de lieu
 *    de travail, une cessation forcée d'activité ou un décès (de l'emprunteur ou de son conjoint).
 *  - Loi Lemoine : changement d'assurance emprunteur à tout moment ; pas de questionnaire de santé si la part
 *    assurée ≤ 200 000 € par personne et fin du prêt avant 60 ans ; réponse de la banque sous 10 jours ouvrés.
 *  - VEFA (vérifié le 03/12/2026, service-public.fr F39743, F2956, F1168, F59 ; ANIL « Acheter sur plan » et
 *    « Contrat de crédit immobilier ») : intérêts intercalaires dus dès le premier déblocage, jusqu'au début du
 *    remboursement ; solde de 5 % consignable en cas de réserves de conformité ; défauts apparents à notifier par
 *    LRAR dans le mois de la livraison, action contre le vendeur dans les 13 mois de la prise de possession ;
 *    pénalités de retard seulement avec une clause pénale ; préavis du locataire d'un mois en zone tendue si la
 *    lettre de congé le précise ; taxe foncière du neuf exonérée 2 ans (réduction possible par la commune).
 *  - Audit du 03/12/2026 (v0.8.1) : intérêts intercalaires hors TAEG (F16123) ; déclaration H2 du propriétaire sous
 *    90 jours en VEFA (F59, R1253) ; action pour vices apparents : 13 mois après la prise de possession ou 1 an après
 *    la réception si elle est plus tardive (F2956) ; déclaration hors délai : exonération limitée à la période restant
 *    à courir après le 31 décembre de l'année qui suit la déclaration (CGI art. 1406 II, BOFiP BOI-IF-TFB-10-60-20).
 *  - M15 Sud : mise en service visée à l'automne 2027 (Société des grands projets).
 */
(function (root) {
  'use strict';

  const PTZ_OFFER_DEADLINE = '2027-12-31';
  const ECO_PTZ_OFFER_DEADLINE = '2027-12-31';
  const M15_SUD_OPENING = '2027-10-01';
  const DEFAULT_LEAD_DAYS = 210;
  const MIN_LEAD_DAYS = 120;
  /** Fin annoncée des offres « premier achat » de la Caisse d'Épargne et du Crédit Agricole d'Île-de-France. */
  const IDF_FIRST_BUYER_OFFERS_END = '2026-12-31';
  /** Entrée en vigueur des grilles tarifaires 2027 (La Banque Postale, LCL). */
  const TARIFFS_2027 = '2027-01-01';
  const BANK_DECISIONS = ['incomplete', 'stay', 'negotiate', 'switch'];
  /** Onglets que les étapes peuvent ouvrir directement. */
  const STEP_TABS = {
    banks: 'Ouvrir l’onglet Banques',
    finance: 'Ouvrir l’onglet Crédit',
    vefa: 'Simuler l’achat sur plan (onglet Crédit)',
    listings: 'Ouvrir l’onglet Annonces',
    search: 'Ouvrir l’onglet Rechercher',
  };

  const ROUTES = {
    ancien: {
      label: 'Ancien',
      long: 'Ancien (marché libre)',
      envelope: 'ancien_primo',
      access: 'accessible_ancien',
      m2: 'buyable_m2_ancien',
    },
    neuf: {
      label: 'Neuf + PTZ',
      long: 'Neuf VEFA + PTZ (TVA 5,5 % près d’un QPV)',
      envelope: 'neuf_vefa',
      access: 'accessible_neuf',
      m2: 'buyable_m2_neuf',
    },
    brs: {
      label: 'BRS + PTZ',
      long: 'Bail réel solidaire + PTZ',
      envelope: 'neuf_brs',
      access: 'accessible_brs',
      m2: 'buyable_m2_brs',
    },
  };

  /* ------------------------------------------------------------------ utilitaires */

  function num(v) {
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }

  function isoDate(d) {
    const y = d.getFullYear();
    const m = String(d.getMonth() + 1).padStart(2, '0');
    const day = String(d.getDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  /** Date locale à midi (évite tout décalage d'un jour lié aux fuseaux et au changement d'heure). */
  function parseIso(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
    if (!m) return null;
    const d = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 12, 0, 0);
    return Number.isNaN(d.getTime()) || isoDate(d) !== s ? null : d;
  }

  function addDays(iso, days) {
    const d = parseIso(iso);
    d.setDate(d.getDate() + days);
    return isoDate(d);
  }

  function daysBetween(fromIso, toIso) {
    return Math.round((parseIso(toIso) - parseIso(fromIso)) / 86400000);
  }

  function minIso(a, b) {
    return a <= b ? a : b;
  }

  function fmtDate(iso, opts = {}) {
    const d = parseIso(iso);
    if (!d) return '—';
    return d.toLocaleDateString('fr-FR', opts.short ? { day: 'numeric', month: 'short', year: 'numeric' } : { day: 'numeric', month: 'long', year: 'numeric' });
  }

  function fmtMonth(iso) {
    const d = parseIso(iso);
    return d ? d.toLocaleDateString('fr-FR', { month: 'long', year: 'numeric' }) : '—';
  }

  /** Format français avec une espace insécable classique (l'espace fine U+202F manque dans certaines polices). */
  function frNum(v, opts) {
    return num(v).toLocaleString('fr-FR', opts).replace(/\u202f/g, '\u00a0');
  }

  function fmtEur(v) {
    return `${frNum(Math.round(num(v)))}\u00a0€`;
  }

  function fmtPct(v, digits = 2) {
    return `${frNum(v, { minimumFractionDigits: digits, maximumFractionDigits: digits })}\u00a0%`;
  }

  function fmtM2(v) {
    return `${frNum(v, { maximumFractionDigits: 0 })}\u00a0m²`;
  }

  function median(values) {
    const xs = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
    if (!xs.length) return null;
    const mid = Math.floor(xs.length / 2);
    return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
  }

  /** Intérêts totaux d'un prêt amortissable à mensualités constantes. */
  function totalInterest(principal, annualRatePct, years) {
    const p = num(principal);
    const n = Math.round(num(years) * 12);
    const r = num(annualRatePct) / 100 / 12;
    if (p <= 0 || n <= 0) return 0;
    if (r <= 0) return 0;
    const payment = (p * r) / (1 - Math.pow(1 + r, -n));
    return payment * n - p;
  }

  /** Premier jour du trimestre civil suivant (publication du nouveau taux d'usure). */
  function nextQuarterStart(iso) {
    const d = parseIso(iso);
    const q = Math.floor(d.getMonth() / 3);
    const next = new Date(d.getFullYear(), (q + 1) * 3, 1, 12);
    return isoDate(next);
  }

  function esc(raw) {
    return String(raw ?? '')
      .replace(/\u202f/g, '\u00a0')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /* ------------------------------------------------------------------ analyse des pistes */

  function envelopeFor(envelopes, kind) {
    return (envelopes || []).find((e) => e.kind === kind) || null;
  }

  function analyseRoutes(envelopes, opportunities) {
    const byScore = [...(opportunities || [])].sort((a, b) => num(b.score) - num(a.score));
    const top10 = byScore.slice(0, 10);
    const out = {};
    for (const [key, def] of Object.entries(ROUTES)) {
      const env = envelopeFor(envelopes, def.envelope);
      const tva = key === 'neuf' ? envelopeFor(envelopes, 'neuf_tva55') : null;
      const m2s = top10.map((o) => (o[def.m2] == null ? NaN : num(o[def.m2])));
      out[key] = {
        key,
        label: def.label,
        long: def.long,
        eligible: Boolean(env && env.eligible),
        reason: env ? env.ineligibility_reason || '' : 'Enveloppe non calculée',
        maxPrice: env ? num(env.max_purchase_price) : 0,
        maxPriceTva55: tva && tva.eligible ? num(tva.max_purchase_price) : null,
        ptz: env ? num(env.ptz_amount) : 0,
        actionLogement: env ? num(env.action_logement_amount) : 0,
        monthly: env ? num(env.monthly_loan_payment) : 0,
        brsFee: env ? num(env.estimated_brs_fee) : 0,
        ownerCharges: env ? num(env.estimated_owner_charges_monthly) : 0,
        notary: env ? num(env.notary_fees) : 0,
        upfrontFees: env ? num(env.notary_fees) + num(env.guarantee_upfront) + num(env.dossier_fees) : 0,
        borrowed: env ? num(env.total_borrowed) : 0,
        downPayment: env ? num(env.down_payment_used) : 0,
        medianM2Top10: median(m2s),
        accessibleCount: byScore.filter((o) => Boolean(o[def.access])).length,
        stations: byScore.filter((o) => Boolean(o[def.access])),
      };
    }
    return out;
  }

  /** Piste principale + piste parallèle. En « auto », la surface achetable sur les meilleures gares décide. */
  function chooseRoutes(routes, choice) {
    const eligible = Object.values(routes).filter((r) => r.eligible);
    if (!eligible.length) {
      return { primary: 'ancien', parallel: null, reason: 'Aucune enveloppe n’est finançable avec le profil actuel : commencez par l’étape « Profil » et le rendez-vous bancaire.' };
    }
    const bySurface = [...eligible].sort((a, b) => num(b.medianM2Top10) - num(a.medianM2Top10) || (a.key === 'ancien' ? -1 : 1));
    let primary;
    let reason;
    if (choice && choice !== 'auto' && routes[choice]) {
      primary = routes[choice];
      reason = primary.eligible ? 'Piste choisie par vous.' : `Piste choisie par vous, mais non finançable aujourd’hui : ${primary.reason || 'voir l’onglet Crédit'}.`;
    } else {
      primary = bySurface[0];
      const second = bySurface[1];
      const gain = second && num(second.medianM2Top10) > 0 ? (num(primary.medianM2Top10) / num(second.medianM2Top10) - 1) * 100 : null;
      reason = `C’est la piste qui achète le plus de surface sur vos 10 meilleures gares (médiane ${fmtM2(primary.medianM2Top10)}${gain != null ? `, soit ${Math.round(gain)} % de plus que la piste ${second.label}` : ''}).`;
    }
    // Piste parallèle : jamais une seule piste. L'ancien est préféré à surface proche (marché le plus liquide).
    const others = bySurface.filter((r) => r.key !== primary.key);
    let parallel = others[0] || null;
    const ancien = others.find((r) => r.key === 'ancien');
    if (parallel && ancien && parallel.key !== 'ancien' && num(ancien.medianM2Top10) >= 0.9 * num(parallel.medianM2Top10)) {
      parallel = ancien;
    }
    return { primary: primary.key, parallel: parallel ? parallel.key : null, reason };
  }

  /**
   * Résumé du comparateur de banques (réponse de /api/bank-comparison, ou sa clé `comparison`).
   * Sans comparaison chargée, `decision` vaut `unknown` : les étapes de changement restent facultatives.
   */
  function summariseBank(raw) {
    const cmp = raw && raw.comparison ? raw.comparison : raw;
    const rec = cmp && cmp.recommendation;
    if (!rec) {
      return { available: false, decision: 'unknown', title: '', details: [], referenceName: 'La Banque Postale', bestName: null, gainHorizon: 0, gainTotal: 0, breakEven: null, threshold: 0, horizon: 0, offers: 0, completeOffers: 0 };
    }
    const results = Array.isArray(cmp.results) ? cmp.results : [];
    const ref = results.find((r) => r && r.is_reference) || null;
    const bestRaw = cmp.best_id ? results.find((r) => r && r.id === cmp.best_id) : null;
    const best = bestRaw && !bestRaw.is_reference ? bestRaw : null;
    const competitors = results.filter((r) => r && !r.is_reference);
    const decision = BANK_DECISIONS.includes(rec.decision) ? rec.decision : 'unknown';
    const breakEvenRaw = cmp.break_even_reference_rate_pct;
    return {
      available: true,
      decision,
      title: String(rec.title || ''),
      details: Array.isArray(rec.details) ? rec.details.map((d) => String(d)) : [],
      referenceName: (ref && String(ref.bank_name || '').trim()) || 'La Banque Postale',
      bestName: best ? String(best.bank_name || '').trim() || 'la meilleure offre' : null,
      gainHorizon: best ? num(best.gain_vs_reference_at_horizon) : 0,
      gainTotal: best ? num(best.gain_vs_reference) : 0,
      breakEven: breakEvenRaw == null || breakEvenRaw === '' ? null : num(breakEvenRaw),
      threshold: num(cmp.switch_threshold_eur),
      horizon: num(cmp.horizon_years),
      offers: competitors.length,
      completeOffers: competitors.filter((r) => r.complete).length,
    };
  }

  /* ------------------------------------------------------------------ modèle */

  function buildRoadmap(input) {
    const today = input.today || isoDate(new Date());
    const profile = input.profile || {};
    const progress = input.progress || {};
    const opportunities = input.opportunities || [];
    const listings = input.listings || [];
    const checklist = input.checklist || [];
    const warnings = [];

    const bank = summariseBank(input.bankComparison);
    const routes = analyseRoutes(input.envelopes, opportunities);
    const routeChoice = progress.route && (progress.route === 'auto' || ROUTES[progress.route]) ? progress.route : 'auto';
    const picked = chooseRoutes(routes, routeChoice);
    const R = routes[picked.primary];
    const P = picked.parallel ? routes[picked.parallel] : null;
    const usesPtz = picked.primary !== 'ancien' || (P && P.key !== 'ancien');

    // Date de départ enregistrée : ancre fixe des premières échéances (sinon elles glisseraient chaque jour)
    const start = parseIso(progress.start_date) && progress.start_date <= today ? progress.start_date : today;
    // Date cible de signature de l'acte
    const target = parseIso(progress.target_date) ? progress.target_date : addDays(start, DEFAULT_LEAD_DAYS);
    const targetIsDefault = !parseIso(progress.target_date);
    const lead = daysBetween(today, target);
    if (lead < MIN_LEAD_DAYS) {
      warnings.push(`Date cible dans ${lead} jours : c’est trop court. Comptez au moins 3 mois entre l’offre acceptée et l’acte, plus le temps de recherche. Repoussez la date ou attendez-vous à courir.`);
    }
    const loanOfferIssued = addDays(target, -35);
    if (usesPtz && loanOfferIssued > PTZ_OFFER_DEADLINE) {
      warnings.push(`Avec une signature le ${fmtDate(target)}, l’offre de prêt serait émise vers le ${fmtDate(loanOfferIssued)}, après la fin du PTZ (offres émises jusqu’au ${fmtDate(PTZ_OFFER_DEADLINE)}). Avancez la date cible ou sortez le PTZ du plan.`);
    }
    const offerYear = Number(loanOfferIssued.slice(0, 4));

    // Argent
    const savings = num(profile.total_savings);
    const cushion = num(profile.safety_cushion);
    const apport = Math.max(0, savings - cushion);
    const rent = num(profile.current_rent);
    const rate = num(profile.lbp_nominal_rate_pct);
    const years = num(profile.target_duration_years) || 25;
    const mainLoan = Math.max(0, R.borrowed - R.ptz - R.actionLogement);
    const saving10bp = rate > 0.1 ? totalInterest(mainLoan, rate, years) - totalInterest(mainLoan, rate - 0.1, years) : 0;
    const insGap = num(profile.insurance_rate_pct) - num(profile.delegation_insurance_rate_pct);
    const insuranceSaving = insGap > 0 ? (R.borrowed * insGap * years) / 100 : 0;
    const housingNow = rent + num(profile.current_tenant_insurance_monthly);
    const housingAfter = R.monthly + R.brsFee + R.ownerCharges;
    if (apport < R.upfrontFees && R.eligible) {
      warnings.push(`Votre apport mobilisable (${fmtEur(apport)}) ne couvre pas les frais de la piste ${R.label} (${fmtEur(R.upfrontFees)} : notaire, garantie, dossier). La banque demandera presque toujours que ces frais soient payés par l’apport.`);
    }
    if (savings > 0 && cushion < 3 * Math.max(housingAfter, rent)) {
      warnings.push(`Matelas de sécurité de ${fmtEur(cushion)} : moins de 3 mois de dépenses logement après achat (${fmtEur(housingAfter)}/mois). Visez au moins ${fmtEur(3 * Math.max(housingAfter, rent))}.`);
    }

    // Gares
    let stationPool = R.stations;
    if (!stationPool.length) {
      warnings.push(`Aucune gare n’est accessible en piste ${R.label} avec votre surface minimale (${fmtM2(profile.min_surface_m2)}) : classement par surface achetable à la place.`);
      const key = ROUTES[R.key].m2;
      stationPool = [...opportunities].sort((a, b) => num(b[key]) - num(a[key]));
    }
    const primaryStations = stationPool.slice(0, 3);
    const backupStations = stationPool.slice(3, 5);
    const m15Stations = [...opportunities]
      .filter((o) => (o.station.lines || []).includes('M15 Sud') && o.station.has_existing_rail_today)
      .sort((a, b) => num(b.score) - num(a.score))
      .slice(0, 4);

    // Annonces et checklist
    const statusCount = (s) => listings.filter((l) => l.status === s).length;
    const visited = statusCount('visite');
    const favourites = statusCount('favori');
    const bankDocs = checklist.filter((c) => /avant rdv/i.test(c.stage || ''));
    const bankDocsDone = bankDocs.filter((c) => c.completed).length;

    const ctx = {
      today, start, target, routes, R, P, picked, profile, apport, cushion, savings, rent, rate, years, mainLoan,
      saving10bp, insuranceSaving, housingNow, housingAfter, offerYear, loanOfferIssued, primaryStations,
      backupStations, m15Stations, visited, favourites, bankDocs, bankDocsDone, listings, bank, usesPtz,
    };

    const phases = buildPhases(ctx).map((ph) => ({
      ...ph,
      steps: ph.steps.filter((s) => !s.routes || s.routes.includes(picked.primary) || (P && s.parallelToo && s.routes.includes(P.key))),
    }));

    // Avancement : les étapes facultatives (changement de banque non décidé) ne comptent ni dans le total, ni
    // dans les retards, ni dans la prochaine action — sauf si vous les cochez.
    const states = progress.steps || {};
    let total = 0;
    let done = 0;
    let overdue = 0;
    let next = null;
    for (const ph of phases) {
      for (const s of ph.steps) {
        const st = states[s.id] || {};
        s.optional = Boolean(s.optional);
        s.done = Boolean(st.done);
        s.doneAt = st.done_at || null;
        s.note = st.note || '';
        s.overdue = !s.optional && !s.done && Boolean(s.due) && s.due < today;
        if (s.optional && !s.done) continue;
        total += 1;
        if (s.done) done += 1;
        if (s.overdue) overdue += 1;
        if (!s.done && (!next || (s.due && (!next.due || s.due < next.due)))) next = { ...s, phaseTitle: ph.title };
      }
    }

    return {
      today,
      start,
      target,
      targetIsDefault,
      routeChoice,
      route: picked.primary,
      parallel: picked.parallel,
      routeReason: picked.reason,
      routes,
      bank,
      money: { savings, cushion, apport, rent, housingNow, housingAfter, rate, years, mainLoan, saving10bp, insuranceSaving },
      stations: { primary: primaryStations, backup: backupStations, m15: m15Stations },
      keyDates: buildKeyDates(ctx),
      warnings,
      phases,
      guardrails: buildGuardrails(ctx),
      boldMoves: buildBoldMoves(ctx),
      stats: { total, done, pct: total ? Math.round((done / total) * 100) : 0, overdue, next },
    };
  }

  /* ------------------------------------------------------------------ dates clés */

  function buildKeyDates(c) {
    const T = c.target;
    const list = [
      { date: c.today, label: 'Aujourd’hui', kind: 'info', detail: 'Point de départ de la feuille de route.' },
      { date: addDays(c.start, 45), label: 'Accord de principe bancaire écrit', kind: 'milestone', detail: 'Sans lui, aucune offre d’achat crédible.' },
      { date: addDays(T, -100), label: 'Offre d’achat acceptée', kind: 'milestone', detail: 'Au plus tard, pour tenir la date cible.' },
      { date: addDays(T, -90), label: 'Avant-contrat signé', kind: 'milestone', detail: 'Compromis (ancien) ou contrat de réservation (neuf, BRS). Puis 10 jours de rétractation.' },
      { date: addDays(T, -80), label: 'Dossier de prêt complet déposé', kind: 'milestone', detail: 'Déposez vite et gardez la preuve datée : c’est elle qui vous protège si le prêt est refusé.' },
      { date: addDays(T, -35), label: 'Émission de l’offre de prêt', kind: 'milestone', detail: `Maintenue 30 jours au moins. Le PTZ retiendra votre revenu fiscal de référence ${c.offerYear - 2} (avis d’imposition ${c.offerYear - 1}).` },
      { date: addDays(T, -24), label: 'Acceptation de l’offre de prêt', kind: 'milestone', detail: 'Pas avant le 11e jour suivant la réception (délai de réflexion légal de 10 jours).' },
      {
        date: IDF_FIRST_BUYER_OFFERS_END,
        label: 'Fin annoncée des offres « premier achat » en Île-de-France',
        kind: 'deadline',
        detail: 'Caisse d’Épargne Île-de-France : prêt Primo Jeunes à 0 % (moins de 36 ans éligibles au PTZ). Crédit Agricole d’Île-de-France : taux réduit premier achat jusqu’au 31/12/2026 inclus. Faites préciser par écrit si la date vaut pour la demande ou pour l’offre.',
      },
      {
        date: TARIFFS_2027,
        label: 'Nouvelles grilles tarifaires 2027',
        kind: 'info',
        detail: 'La Banque Postale : tenue de compte 2,15 €/mois (2,10 € en 2026), frais de dossier inchangés (1 % du prêt, minimum 500 €). Comparez chaque offre aux tarifs en vigueur à sa date d’émission.',
      },
      { date: T, label: 'Signature de l’acte authentique', kind: 'target', detail: 'Date cible, modifiable ci-dessus.' },
      { date: nextQuarterStart(c.today), label: 'Nouveau taux d’usure', kind: 'info', detail: 'Publié chaque trimestre par la Banque de France : votre TAEG doit rester en dessous.' },
      { date: M15_SUD_OPENING, label: 'Mise en service visée de la M15 Sud', kind: 'info', detail: 'Automne 2027, calendrier déjà repoussé plusieurs fois.' },
    ];
    if (c.picked.primary !== 'ancien' || (c.P && c.P.key !== 'ancien')) {
      list.push({ date: addDays(PTZ_OFFER_DEADLINE, -92), label: 'Dernier moment confortable pour l’avant-contrat avec PTZ', kind: 'deadline', detail: 'Il faut environ 3 mois entre l’avant-contrat et l’émission de l’offre de prêt.' });
      list.push({ date: PTZ_OFFER_DEADLINE, label: 'Fin du PTZ (offres émises)', kind: 'deadline', detail: 'Prolongation au-delà de 2027 annoncée mais pas votée à ce jour.' });
    }
    list.push({ date: ECO_PTZ_OFFER_DEADLINE, label: 'Fin de l’Éco-PTZ (offres émises)', kind: 'deadline', detail: 'Utile pour l’ancien à rénover.' });
    const b = c.bank;
    if (b.decision === 'negotiate' || b.decision === 'switch') {
      list.push({
        date: addDays(c.start, 50),
        label: `Présenter l’offre ${b.bestName} à ${b.referenceName}`,
        kind: 'milestone',
        detail: b.breakEven != null ? `Objectif : ${fmtPct(b.breakEven)} au plus, à conditions identiques.` : 'Objectif : égaler le coût de l’offre concurrente (frais, garantie, assurance).',
      });
    }
    if (b.decision === 'switch') {
      list.push({ date: addDays(c.start, 60), label: `Accord écrit de ${b.bestName}`, kind: 'milestone', detail: 'Seulement si votre banque refuse de s’aligner. Gardez son accord comme solution de repli jusqu’à l’offre de prêt.' });
    }
    return list.filter((d) => d.date >= c.today).sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0));
  }

  /* ------------------------------------------------------------------ garde-fous et coups audacieux */

  function buildGuardrails(c) {
    return [
      'Jamais d’avant-contrat sans condition suspensive d’obtention de prêt chiffrée (montant, taux maximal, durée).',
      'Aucun nouveau crédit, même un paiement en 4 fois, jusqu’au déblocage des fonds : la banque revérifie avant l’offre.',
      'Pas de changement d’emploi, de démission ni de période d’essai avant la signature de l’acte.',
      `Le matelas de sécurité (${fmtEur(c.cushion)}) ne sert pas à l’achat. Jamais.`,
      'Aucune offre au-dessus de votre prix plafond, même après un coup de cœur : vous l’avez calculé à froid.',
      'Ne versez jamais d’argent au vendeur ni à l’agence : le dépôt de garantie va chez le notaire (séquestre) ou, dans le neuf, sur un compte spécial à votre nom. Une offre d’achat accompagnée d’un versement est nulle.',
      'Rien à payer à un courtier avant l’obtention effective du prêt : c’est la loi (article L519-6 du Code monétaire et financier).',
      'Ne fermez pas votre compte actuel avant le dernier prélèvement : un rejet le mois de l’achat coûte des frais et fait mauvais effet.',
      `Avec PTZ : offre de prêt émise au plus tard le ${fmtDate(PTZ_OFFER_DEADLINE)}.`,
    ];
  }

  function buildBoldMoves(c) {
    const moves = [];
    const n = c.routes.neuf;
    const b = c.routes.brs;
    const a = c.routes.ancien;
    if (b.eligible) {
      moves.push({
        id: 'bold-brs',
        title: 'Le BRS : plus de surface pour la même mensualité',
        pitch: `En bail réel solidaire vous n’achetez que les murs, le terrain reste à un organisme de foncier solidaire contre une redevance mensuelle. Budget ${fmtEur(b.maxPrice)} avec ${fmtEur(b.ptz)} de PTZ${b.medianM2Top10 && a.medianM2Top10 ? `, soit ${fmtM2(b.medianM2Top10)} en médiane sur vos 10 meilleures gares, contre ${fmtM2(a.medianM2Top10)} dans l’ancien` : b.medianM2Top10 ? `, soit ${fmtM2(b.medianM2Top10)} en médiane sur vos 10 meilleures gares` : ''}.`,
        risk: 'Revente à prix encadré, à un ménage sous plafonds de ressources ; résidence principale obligatoire ; offre rare : il faut s’inscrire tôt.',
      });
    }
    if (n.eligible) {
      moves.push({
        id: 'bold-tva',
        title: 'Le combo neuf : TVA 5,5 % + PTZ + Action Logement',
        pitch: `Près d’un quartier prioritaire, la TVA tombe de 20 % à 5,5 %, soit environ 12 % de moins sur le prix. Votre enveloppe neuf : ${fmtEur(n.maxPriceTva55 || n.maxPrice)} dont ${fmtEur(n.ptz)} de PTZ${n.actionLogement ? ` et ${fmtEur(n.actionLogement)} d’Action Logement à 1 %` : ''}. Le neuf coûte aussi moins cher en notaire (environ 2 à 3 % au lieu de 7 à 8 %).`,
        risk: 'Éligibilité TVA 5,5 % vérifiée à l’adresse exacte et sous plafonds de ressources ; délai de livraison ; intérêts intercalaires pendant la construction.',
      });
    }
    if (c.m15Stations.length) {
      moves.push({
        id: 'bold-m15',
        title: 'Acheter la double desserte avant l’ouverture de la M15 Sud',
        pitch: `Ces gares ont déjà un métro ou un RER aujourd’hui et gagneront la M15 Sud à l’automne 2027 : ${c.m15Stations.map((o) => `${o.station.name} (${fmtEur(o.station.median_t2_price_per_m2)}/m²)`).join(', ')}. Vous achetez au prix d’aujourd’hui un quartier qui sera mieux relié demain, sans dépendre du chantier pour vos trajets.`,
        risk: 'Une partie de la hausse est souvent anticipée avant l’ouverture, et la date a déjà glissé plusieurs fois : n’achetez pas sur la seule promesse de la M15.',
      });
    }
    moves.push({
      id: 'bold-passoire',
      title: 'La passoire thermique décotée + Éco-PTZ',
      pitch: `Un T2 classé F ou G se négocie avec une forte décote : classé G, il ne peut plus être loué depuis le 1er janvier 2025 ; classé F, il ne le pourra plus à partir de 2028. Achetez-le moins cher, puis financez l’isolation, les fenêtres ou le chauffage avec un Éco-PTZ (jusqu’à 50 000 € à 0 %, offres jusqu’au ${fmtDate(ECO_PTZ_OFFER_DEADLINE)}) et MaPrimeRénov’. En zone A, le PTZ ne finance pas l’ancien du marché libre : l’Éco-PTZ est alors le seul prêt à 0 % possible.`,
      risk: 'Devis d’artisans RGE obligatoires avant l’offre ; travaux de façade ou de toiture soumis au vote de la copropriété ; bien compter le reste à charge.',
    });
    moves.push({
      id: 'bold-dossier',
      title: 'Le dossier d’acheteur prioritaire',
      pitch: 'Arrivez à chaque visite avec l’attestation de financement et le dossier complet. À prix égal, le vendeur choisit l’acheteur qui ne fera pas capoter la vente : c’est votre meilleur argument pour négocier.',
      risk: 'L’attestation doit être récente (moins de 3 mois) et cohérente avec le prix proposé.',
    });
    if (c.saving10bp > 0) {
      const b = c.bank;
      const target = (b.decision === 'negotiate' || b.decision === 'switch') && b.breakEven != null
        ? ` Votre comparateur donne la cible exacte : ${fmtPct(b.breakEven)} au plus chez ${b.referenceName} pour égaler ${b.bestName}.`
        : '';
      moves.push({
        id: 'bold-banque',
        title: 'Négocier la banque au dixième de point',
        pitch: `Sur votre prêt principal (${fmtEur(c.mainLoan)} sur ${c.years} ans à ${fmtPct(c.rate)}), chaque 0,10 point gagné vaut ${fmtEur(c.saving10bp)} d’intérêts. Une offre concurrente écrite est le seul argument qui fait bouger un taux.${target}${c.insuranceSaving > 0 ? ` L’assurance déléguée vous fait gagner au moins ${fmtEur(c.insuranceSaving)} de plus.` : ''}`,
        risk: 'Comparer le coût réel sur votre durée de détention (onglet Banques : intérêts, assurance, garantie nette, frais, indemnités à la revente), pas le seul taux nominal. Une offre moins chère mais sans modulation ni transfert peut coûter plus cher si votre vie change.',
      });
    }
    if (c.bank.decision === 'switch') {
      moves.push({
        id: 'bold-switch',
        title: `Changer de banque pour ${c.bank.bestName}`,
        pitch: `${c.bank.title}. La mise en concurrence a payé : si ${c.bank.referenceName} refuse de s’aligner, suivez le chapitre « Changer de banque ? » de la feuille de route, étape par étape, sans lâcher votre accord actuel avant l’offre de prêt de la nouvelle banque.`,
        risk: 'Nouvelle garantie, nouvelle validation de l’assurance, nouveau compte : chaque étape prend quelques jours. Lancez-les tôt pour ne pas dépasser le délai de la condition suspensive.',
      });
    }
    return moves;
  }

  /* ------------------------------------------------------------------ phases et étapes */

  function stationLine(o) {
    const st = o.station || {};
    const q = st.dvf_t2_q1_price_per_m2 && st.dvf_t2_q3_price_per_m2 ? ` (Q1–Q3 ${fmtEur(st.dvf_t2_q1_price_per_m2)}–${fmtEur(st.dvf_t2_q3_price_per_m2)})` : '';
    const minutes = Number.isFinite(Number(st.minutes_to_paris_center)) ? ` · ${st.minutes_to_paris_center} min de Paris` : '';
    return `${st.name || st.id || 'Gare'} — ${(st.lines || []).join(' · ')}${minutes} · DVF ${fmtEur(st.median_t2_price_per_m2)}/m²${q} · score ${num(o.score)}`;
  }

  /** Paragraphe d'introduction du chapitre « Changer de banque ? », selon le verdict de l'onglet Banques. */
  function bankVerdictIntro(b) {
    const ref = b.referenceName;
    switch (b.decision) {
      case 'switch':
        return `Verdict actuel de l’onglet Banques : ${b.title}. Le gain dépasse le seuil retenu (${fmtEur(b.threshold)}) : présentez d’abord l’offre à ${ref} ; si elle refuse de s’aligner, les étapes de changement ci-dessous deviennent votre chemin. Elles sont datées et comptent dans votre avancement.`;
      case 'negotiate':
        return `Verdict actuel de l’onglet Banques : ${b.title}. Le gain existe mais reste sous le seuil retenu (${fmtEur(b.threshold)}) : servez-vous de l’offre pour faire baisser ${ref}. Les étapes de changement restent facultatives et ne comptent pas dans votre avancement.`;
      case 'stay':
        return `Verdict actuel de l’onglet Banques : ${b.title}. Aucune offre saisie ne fait mieux sur votre durée de détention : les étapes de changement restent facultatives. Gardez les offres concurrentes, elles servent encore à négocier les frais.`;
      case 'incomplete':
        return `Comparaison à compléter dans l’onglet Banques${b.details.length ? ` : ${b.details[0]}` : '.'} Tant qu’aucune offre écrite ne justifie un changement, les étapes de changement restent facultatives.`;
      default:
        return 'L’onglet Banques n’a pas encore été ouvert : saisissez-y les offres écrites reçues pour obtenir un verdict chiffré. D’ici là, les étapes de changement restent facultatives.';
    }
  }

  function buildPhases(c) {
    const T = c.target;
    const R = c.R;
    const P = c.P;
    const B = c.bank;
    const ref = B.referenceName;
    const best = B.bestName || 'la nouvelle banque';
    const switching = B.decision === 'switch';
    const fmtRoute = (r) => (r ? r.long : '—');
    const docsInfo = c.bankDocs.length ? ` (${c.bankDocsDone}/${c.bankDocs.length} cochées dans l’onglet Crédit)` : '';
    const alEligible = Boolean(c.profile.private_sector_action_logement);
    const ptzRfrYear = c.offerYear - 2;
    const under36 = (c.profile.age_bracket || 'under36') === 'under36';
    const planPtz = Math.max(R.ptz, P ? P.ptz : 0);
    const planAl = Math.max(R.actionLogement, P ? P.actionLogement : 0);
    const usesAl = alEligible && planAl > 0;
    const negotiable = (B.decision === 'negotiate' || B.decision === 'switch') && B.breakEven != null;
    const montage = (r) => {
      const main = Math.max(0, r.borrowed - r.ptz - r.actionLogement);
      return `${fmtEur(main)} de prêt principal${r.ptz > 0 ? `, PTZ de ${fmtEur(r.ptz)}` : ''}${alEligible && r.actionLogement > 0 ? `, prêt Action Logement de ${fmtEur(r.actionLogement)}` : ''}`;
    };
    // Étapes propres au changement de banque : facultatives tant que le comparateur ne conclut pas « Changer ».
    const sw = (step) => ({ ...step, kind: switching ? step.kind : 'option', optional: !switching });
    const aidsTitle = c.usesPtz && usesAl
      ? 'Faire reprendre le PTZ et le prêt Action Logement par la nouvelle banque'
      : c.usesPtz
        ? 'Faire reprendre le PTZ par la nouvelle banque'
        : 'Intégrer le prêt Action Logement au plan de la nouvelle banque';

    const decisionWhy = {
      switch: `Votre comparateur conclut : ${B.title}. Reste à vérifier que ce verdict repose sur des offres écrites complètes, puis à laisser à ${ref} une chance de s’aligner.`,
      negotiate: `Votre comparateur conclut : ${B.title}. Le gain ne justifie pas à lui seul un changement, mais c’est un argument chiffré pour négocier.`,
      stay: `Votre comparateur conclut : ${B.title}. Votre banque actuelle est compétitive sur les offres saisies : vérifiez seulement qu’elles sont complètes.`,
    }[B.decision] || `Sans au moins une offre concurrente écrite, impossible de savoir si ${ref} est compétitive. Après le prix du bien, le crédit est la plus grosse dépense de votre achat.`;

    return [
      {
        id: 'p1',
        title: 'Fondations',
        window: { start: c.start, end: addDays(c.start, 7) },
        goal: 'Connaître votre vrai budget et rendre votre profil bancaire irréprochable.',
        intro: [
          'Avant de visiter quoi que ce soit, il faut savoir combien vous pouvez réellement mettre sur la table et rendre votre dossier difficile à refuser. C’est la phase la plus courte, mais tout le reste en dépend : un apport mal compté ou un relevé avec un découvert se paient ensuite en taux, en durée ou en refus.',
          'Une banque regarde trois choses : votre taux d’endettement (35 % au plus de vos revenus avant impôt, assurance comprise, règle du Haut Conseil de stabilité financière), ce qui vous reste pour vivre une fois la mensualité payée, et la tenue de vos comptes. Cette phase traite les trois.',
        ],
        steps: [
          {
            id: 'apport-matelas',
            title: 'Figer votre apport réel et votre matelas de sécurité',
            kind: 'must',
            due: addDays(c.start, 3),
            why: 'La banque finance le bien, pas les frais : notaire, garantie et dossier se paient avec l’apport. Le matelas, lui, vous protège la première année (chaudière, charges imprévues, perte d’emploi).',
            details: [
              'Les frais de notaire (environ 7 à 8 % du prix dans l’ancien, 2 à 3 % dans le neuf), la garantie et les frais de dossier sont presque toujours payés avec l’apport. Ce qui reste de l’apport réduit ensuite le montant emprunté, donc les intérêts.',
              'Le matelas n’est pas de l’argent qui dort : c’est ce qui vous évite un découvert ou un crédit à la consommation la première année, au moment où les dépenses imprévues (déménagement, équipement, petits travaux) sont les plus fréquentes.',
            ],
            actions: [
              `Apport mobilisable = épargne ${fmtEur(c.savings)} − matelas ${fmtEur(c.cushion)} = ${fmtEur(c.apport)}.`,
              `Frais à couvrir en piste ${R.label} : ${fmtEur(R.upfrontFees)} (notaire ${fmtEur(R.notary)}, garantie et dossier compris).`,
              'Placer le matelas sur un livret séparé, au nom de l’emprunteur, que vous ne toucherez pas.',
              'Ne rien bloquer d’ici l’acte : pas de nouveau PEL, pas de placement à échéance.',
            ],
            proof: 'Relevés de livrets à jour + profil Maxence-Immo enregistré.',
            pitfalls: ['Vider son épargne pour gonfler l’apport : la banque préfère un matelas intact à 5 000 € d’apport en plus.'],
          },
          {
            id: 'profil-officiel',
            title: 'Mettre le profil à jour avec vos chiffres officiels',
            kind: 'must',
            due: addDays(c.start, 5),
            why: 'Toutes les enveloppes, gares et alertes de l’application en dépendent. Un chiffre approximatif fausse tout le reste.',
            details: [
              'Les banques retiennent le revenu net avant impôt sur le revenu. Les primes ne comptent que si elles reviennent chaque année et sont prouvées ; une prime exceptionnelle est en général écartée.',
              'Pour le PTZ, les ressources retenues sont le plus élevé de deux montants : votre revenu fiscal de référence de l’année N-2 et le coût total de l’opération divisé par 9. L’application fait déjà ce calcul : c’est pourquoi un bien plus cher peut réduire ou supprimer votre PTZ même si vos revenus n’ont pas changé.',
            ],
            actions: [
              'Revenu net avant impôt : moyenne des 12 derniers mois (primes régulières comprises, 13e mois lissé).',
              'Impôt prélevé à la source, crédits en cours, loyer actuel : chiffres exacts des relevés.',
              `Revenu fiscal de référence : votre offre de prêt sera émise vers ${fmtMonth(c.loanOfferIssued)}, le PTZ retiendra donc le RFR ${ptzRfrYear} (avis d’imposition ${ptzRfrYear + 1}).`,
              'Contrôler dans l’onglet Crédit l’éligibilité de chaque piste et la raison de chaque refus.',
            ],
            proof: 'Avis d’imposition et 3 derniers bulletins de salaire face au profil enregistré.',
            pitfalls: ['Prendre le net après impôt : le taux d’endettement de 35 % se calcule sur le revenu avant impôt.'],
            tab: 'finance',
          },
          {
            id: 'releves-impeccables',
            title: 'Rendre vos 3 derniers relevés bancaires irréprochables',
            kind: 'bold',
            due: addDays(c.start, 7),
            why: 'Le conseiller lit vos 3 derniers mois de relevés ligne par ligne avant de défendre votre dossier en comité.',
            details: [
              'Votre dossier est souvent validé par un service d’analyse qui ne vous a jamais rencontré : il ne voit que des chiffres et des relevés. Plusieurs mois sans incident sont la preuve la plus simple que vous saurez absorber la mensualité.',
              'L’épargne mise de côté chaque mois a un double effet : elle augmente l’apport et montre que le passage du loyer à la mensualité ne vous mettra pas en difficulté.',
            ],
            actions: [
              'Zéro découvert, zéro rejet de prélèvement, zéro jeu d’argent ou crypto, zéro paiement fractionné.',
              c.housingAfter > c.housingNow
                ? `Mettre en place dès ce mois un virement automatique vers l’épargne d’au moins ${fmtEur(c.housingAfter - c.housingNow)} : l’écart entre votre loyer actuel (${fmtEur(c.housingNow)}) et votre coût logement futur (${fmtEur(c.housingAfter)}). C’est la preuve que vous tiendrez la mensualité.`
                : `Mettre en place dès ce mois un virement automatique et régulier vers l’épargne : votre coût logement futur (${fmtEur(c.housingAfter)}) ne dépasse pas votre loyer actuel (${fmtEur(c.housingNow)}), mais une épargne mensuelle reste la meilleure preuve de votre capacité à rembourser.`,
              'Résilier les abonnements inutiles et solder tout petit crédit en cours.',
            ],
            proof: '3 relevés consécutifs sans incident.',
            pitfalls: ['Un seul découvert le mois du rendez-vous suffit à faire baisser le taux proposé ou la durée.'],
          },
          {
            id: 'pieces-dossier',
            title: 'Rassembler les pièces du dossier bancaire',
            kind: 'must',
            due: addDays(c.start, 7),
            why: 'Un dossier complet le jour du rendez-vous fait gagner 2 à 3 semaines.',
            details: [
              'Pièces habituelles : pièce d’identité, justificatif de domicile, 2 derniers avis d’imposition, 3 derniers bulletins de salaire (et celui de décembre pour le cumul annuel), contrat de travail ou attestation employeur, 3 derniers relevés de tous vos comptes, relevés d’épargne, tableaux d’amortissement des crédits en cours, puis l’avant-contrat une fois le bien trouvé.',
              'Préparez un seul jeu de pièces : il servira à La Banque Postale, aux banques concurrentes, au courtier et à Action Logement. Envoyer le même dossier la même semaine à tous permet de comparer des propositions faites au même moment, sur les mêmes chiffres.',
            ],
            actions: [
              `Cocher les pièces au fur et à mesure dans l’onglet Crédit${docsInfo}.`,
              'Scanner en PDF lisible, une pièce par fichier, nommée clairement (« 2026-11 bulletin.pdf »).',
              'Préparer aussi le justificatif de primo-accession (pas propriétaire de sa résidence principale depuis 2 ans).',
            ],
            proof: 'Dossier PDF complet dans un seul dossier, prêt à envoyer.',
            pitfalls: [],
            tab: 'finance',
          },
        ],
      },
      {
        id: 'p2',
        title: 'Financement verrouillé',
        window: { start: addDays(c.start, 7), end: addDays(c.start, 45) },
        goal: 'Un accord de principe écrit, au meilleur taux, avec toutes les aides intégrées.',
        intro: [
          'Vous allez transformer une estimation en engagement écrit. L’accord de principe n’oblige pas encore la banque à prêter (seule l’offre de prêt l’engage), mais il fixe le montant, la durée et le montage qu’elle est prête à défendre, et il rend vos offres d’achat crédibles.',
          'C’est aussi maintenant que les aides se jouent : PTZ, prêt Action Logement et assurance déléguée doivent figurer dans le plan de financement dès le départ. Les ajouter après l’offre de prêt oblige à refaire tout le montage.',
        ],
        steps: [
          {
            id: 'rdv-banque',
            title: 'Rendez-vous La Banque Postale : accord de principe écrit',
            kind: 'must',
            due: addDays(c.start, 30),
            why: 'Sans accord de principe écrit, vos offres d’achat ne pèsent rien et vous ne connaissez pas votre vrai plafond.',
            details: [
              'Ce que publie La Banque Postale : prêt habitat à taux fixe de 24 à 300 mois ; modulation des échéances sans frais, avec au moins 12 mois entre deux modulations ; frais de dossier de la grille 2026-2027 : 1 % du prêt, minimum 500 €, PTZ sans frais de dossier. Si le conseiller réduit ces frais, notez le montant écrit dans le profil (case « frais de dossier négociés ») : l’application cessera d’appliquer la grille.',
              'Le taux d’usure est le TAEG maximal autorisé, fixé chaque trimestre par la Banque de France. Si votre TAEG, assurance et garantie comprises, le dépasse, la banque ne peut pas légalement prêter : c’est pourquoi l’application le contrôle pour chaque piste.',
            ],
            actions: [
              'Apporter le Dossier Faisabilité LBP généré par l’application (onglet Crédit).',
              `Montage à faire chiffrer : ${fmtRoute(R)}${P ? `, et en parallèle ${fmtRoute(P)}` : ''} ; prêt principal + PTZ + Action Logement le cas échéant, sur ${c.years} ans.`,
              'Demander par écrit : taux nominal, TAEG, assurance (taux, quotité), garantie (Crédit Logement ou hypothèque), frais de dossier, mensualité, coût total.',
              'Négocier : frais de dossier à 0 €, indemnités de remboursement anticipé supprimées en cas de vente (mobilité), modulation des échéances, transférabilité du prêt.',
              'Faire confirmer le respect de la règle HCSF : 35 % maximum, assurance comprise.',
            ],
            proof: 'Accord de principe ou simulation signée par le conseiller.',
            pitfalls: ['Se contenter d’une simulation orale.', 'Comparer des offres sur le taux nominal au lieu du coût total.'],
            links: [
              { label: 'Prêt habitat à taux fixe (La Banque Postale)', url: 'https://www.labanquepostale.fr/particulier/emprunter/financement-logement-et-travaux/pret-habitat-taux-fixe.html' },
              { label: 'Taux d’usure (Banque de France)', url: 'https://www.banque-france.fr/' },
            ],
            tab: 'finance',
          },
          {
            id: 'concurrence-banques',
            title: 'Mettre La Banque Postale en concurrence : 2 banques + 1 courtier',
            kind: 'bold',
            due: addDays(c.start, 40),
            why: c.saving10bp > 0 ? `Chaque 0,10 point vaut ${fmtEur(c.saving10bp)} d’intérêts sur votre prêt principal.` : 'Une offre concurrente écrite est le seul levier qui fait baisser un taux.',
            details: [
              'Les conditions publiques diffèrent nettement d’un réseau à l’autre : frais de dossier de 1 % du prêt avec un minimum de 400 € au CIC, 500 € à La Banque Postale et 850 € chez LCL ; prêts jeunes à taux zéro à la Caisse d’Épargne Île-de-France et à la Banque Populaire ; garantie Crédit Logement (en partie restituée en fin de prêt) ou caution propre au réseau. L’onglet Banques résume ces différences, sources officielles à l’appui.',
              'Courtier : il doit être immatriculé à l’ORIAS et ne peut rien vous faire payer avant l’obtention effective du prêt (article L519-6 du Code monétaire et financier). Ses honoraires s’ajoutent au coût du crédit : saisissez-les dans son offre pour comparer honnêtement.',
              'Faire jouer la concurrence ne vous engage à rien : une demande de prêt n’est pas un contrat, et refuser une offre de prêt ne coûte rien (ni la banque ni un intermédiaire ne peut alors vous demander de frais d’étude).',
            ],
            actions: [
              'Envoyer le même dossier PDF à deux autres banques et à un courtier, la même semaine.',
              'Partir de l’annuaire de l’onglet Banques : pour chaque réseau, ce que disent ses grilles officielles, les questions à poser et une offre type à pré-remplir.',
              ...(c.usesPtz && under36
                ? ['Moins de 36 ans avec PTZ : demander les prêts jeunes à taux zéro — Primo Jeunes de la Caisse d’Épargne Île-de-France (jusqu’à 20 000 €, annoncé jusqu’au 31/12/2026) et PTZ+X de la Banque Populaire (jusqu’à 25 000 €, sans date de fin publiée).']
                : []),
              'Saisir chaque proposition écrite dans l’onglet Banques : il calcule le coût réel (frais de changement compris), le verdict et le taux exact à obtenir de La Banque Postale pour égaler la meilleure offre.',
              'Suivre ensuite le chapitre « Changer de banque ? » : décision, négociation, puis changement seulement s’il vaut l’effort.',
            ],
            proof: 'Au moins 2 propositions écrites saisies dans l’onglet Banques.',
            pitfalls: ['Accepter une domiciliation des revenus ou des produits annexes sans les chiffrer.'],
            tab: 'banks',
          },
          {
            id: 'action-logement',
            title: alEligible ? 'Demander le prêt Action Logement (30 000 € à 1 %)' : 'Vérifier l’accès au prêt Action Logement',
            kind: alEligible ? 'must' : 'check',
            due: addDays(c.start, 45),
            why: alEligible
              ? `Jusqu’à 30 000 € à 1 % en zone A, cumulable avec le PTZ : il remplace la partie la plus chère du prêt principal. ${R.actionLogement > 0 ? `Votre plan en piste ${R.label} en intègre ${fmtEur(R.actionLogement)}.` : P && P.actionLogement > 0 ? `Votre piste parallèle ${P.label} en intègre ${fmtEur(P.actionLogement)} ; votre piste ${R.label} n’en intègre pas.` : 'Votre plan actuel n’en intègre pas : vérifiez si votre projet y ouvre droit.'}`
              : 'Le prêt est réservé aux salariés du secteur privé (entreprise de 10 salariés ou plus) : vérifiez si votre situation a changé.',
            details: [
              'Le prêt Action Logement est accordé par Action Logement, pas par la banque, mais il entre dans le plan de financement et dans le calcul d’endettement de la banque principale. D’où l’importance de le demander avant que la banque n’émette son offre.',
              'Ses conditions (montant, taux, entreprises éligibles, plafonds de ressources) sont fixées par Action Logement et peuvent évoluer : vérifiez-les sur votre espace le jour de la demande.',
            ],
            actions: [
              'Créer votre espace sur actionlogement.fr et vérifier l’éligibilité de votre projet : neuf, PSLA et BRS sont couverts, l’ancien a des conditions propres.',
              'Obtenir l’attestation employeur et vérifier les plafonds de ressources.',
              'Déposer la demande AVANT l’émission de l’offre de prêt : la banque doit l’intégrer au plan de financement.',
            ],
            proof: 'Accord écrit d’Action Logement.',
            pitfalls: ['Le déposer après l’offre bancaire : il faudrait refaire tout le plan de financement.'],
            links: [{ label: 'Prêt accession — Action Logement', url: 'https://www.actionlogement.fr/le-pret-accession' }],
          },
          {
            id: 'assurance-delegation',
            title: 'Faire chiffrer une délégation d’assurance emprunteur',
            kind: 'bold',
            due: addDays(c.start, 45),
            why: c.insuranceSaving > 0 ? `Écart de taux dans votre profil : au moins ${fmtEur(c.insuranceSaving)} d’économie sur la durée du prêt.` : 'L’assurance représente souvent le deuxième coût du crédit après les intérêts.',
            details: [
              'La banque peut exiger une assurance emprunteur, mais pas vous imposer la sienne : un contrat d’un autre assureur doit être accepté s’il offre des garanties équivalentes à ses critères, listés dans sa fiche standardisée d’information. Un refus doit être motivé par écrit.',
              'Comparez le coût total sur la durée, à quotité égale, et regardez comment la cotisation est calculée : sur le capital initial (montant fixe) ou sur le capital restant dû (montant qui baisse avec le temps).',
            ],
            actions: [
              'Demander deux devis d’assurance individuelle, à garanties équivalentes à celles exigées par la banque (fiche standardisée d’information).',
              'Loi Lemoine : pas de questionnaire de santé si votre part assurée est inférieure ou égale à 200 000 € et que le prêt se termine avant vos 60 ans.',
              'La banque doit répondre sous 10 jours ouvrés et ne peut pas modifier le taux du prêt en échange.',
            ],
            proof: 'Attestation d’équivalence de garanties acceptée par la banque.',
            pitfalls: ['Comparer des quotités différentes : à deux emprunteurs, comparez à quotité identique.'],
          },
          {
            id: 'attestation-financement',
            title: 'Obtenir une attestation de financement',
            kind: 'bold',
            due: addDays(c.start, 45),
            why: 'C’est la pièce qui transforme une offre d’achat en offre crédible.',
            details: [
              'Une attestation de financement n’est pas une offre de prêt : elle indique que la banque a étudié votre situation et qu’elle est disposée à financer un achat jusqu’à un certain montant, sous réserve du bien. Elle rassure le vendeur et vous place devant un acheteur qui n’a encore vu aucune banque.',
              'Quand c’est possible, faites-la établir au montant de chaque offre plutôt qu’à votre plafond : vous ne révélez pas jusqu’où vous pouvez monter.',
            ],
            actions: [
              `Montant à faire attester : ${fmtEur(R.maxPrice)} (piste ${R.label})${P ? ` et ${fmtEur(P.maxPrice)} (piste ${P.label})` : ''}.`,
              'La renouveler tous les 3 mois tant que vous cherchez.',
            ],
            proof: 'Attestation datée de moins de 3 mois.',
            pitfalls: [],
          },
        ],
      },
      {
        id: 'p2-banque',
        title: 'Changer de banque ?',
        window: { start: addDays(c.start, 30), end: switching ? addDays(T, -10) : addDays(c.start, 50) },
        goal: 'Décider avec des chiffres, négocier d’abord, et changer sans perdre ni temps ni aide si cela vaut l’effort.',
        intro: [
          `Rester à ${ref} n’est pas une obligation : n’importe quelle banque peut financer votre achat, et aucune ne peut vous imposer d’y transférer vos revenus sans contrepartie écrite. Ce chapitre vous aide à trancher, puis, si le changement vaut l’effort, à le mener en parallèle des autres phases, au rythme de votre achat.`,
          'Le bon critère n’est pas le taux affiché mais le coût réel sur la durée pendant laquelle vous garderez le bien : intérêts, assurance, garantie (nette de ce qui est restitué), frais de dossier, frais de compte et indemnités de remboursement anticipé à la revente. L’onglet Banques fait ce calcul au centime pour chaque offre écrite.',
          bankVerdictIntro(B),
        ],
        steps: [
          {
            id: 'banque-decision',
            title: 'Trancher : rester, négocier ou changer de banque',
            kind: 'must',
            due: addDays(c.start, 45),
            why: decisionWhy,
            details: [
              'Le seuil retenu par l’application est de 0,5 % du capital emprunté, avec un minimum de 1 000 € : en dessous, le temps passé, la nouvelle garantie, l’ouverture d’un compte et le risque de retarder la vente pèsent plus lourd que le gain. Ce n’est pas une règle légale mais une marge de prudence : un gain plus faible peut valoir le changement si l’offre est aussi plus souple.',
              'La souplesse compte autant que le prix : modulation des mensualités, report d’échéances, transfert du prêt sur un futur achat, indemnités supprimées en cas de revente. L’onglet Banques compte ces clauses pour chaque offre (colonne « Souplesse ») et signale celles que vous perdriez en changeant.',
            ],
            actions: [
              'Ouvrir l’onglet Banques et vérifier que chaque offre saisie reprend une proposition écrite (offre, simulation signée ou fiche d’information standardisée européenne) : taux, assurance, garantie, frais de dossier, frais de compte, clauses.',
              'Régler la durée de détention prévue : si vous revendez avant la fin du prêt, les indemnités de remboursement anticipé et la garantie comptent autant que le taux.',
              ...(B.available ? B.details.slice(0, 4).map((d) => `Comparateur : ${d}`) : []),
              `Règle de décision : négocier d’abord avec ${ref} ; changer seulement si elle refuse de s’aligner et que le gain dépasse le seuil${B.threshold > 0 ? ` (${fmtEur(B.threshold)})` : ''}.`,
            ],
            proof: 'Verdict de l’onglet Banques fondé sur au moins deux offres écrites complètes.',
            pitfalls: [
              'Changer de banque pour quelques centièmes de point : les démarches et le risque de retard coûtent plus que le gain.',
              'Comparer une offre écrite à une simulation en ligne ou à un taux moyen : seules des offres écrites, au même montant et à la même durée, sont comparables.',
            ],
            tab: 'banks',
          },
          {
            id: 'banque-negocier',
            title: `Faire s’aligner ${ref} avec l’offre écrite`,
            kind: 'bold',
            due: addDays(c.start, 50),
            why: negotiable
              ? `Le comparateur calcule le taux exact à obtenir : ${fmtPct(B.breakEven)} au plus chez ${ref}, à conditions identiques, pour égaler ${best}.`
              : 'Une offre concurrente écrite est l’argument le plus efficace pour obtenir un meilleur taux ou des frais réduits, même si vous ne comptez pas changer.',
            details: [
              'Une banque n’aligne pas toujours son taux, mais elle bouge souvent sur ce qui lui coûte peu : frais de dossier, tenue de compte, indemnités en cas de revente, acceptation de la délégation d’assurance. L’onglet Banques convertit chacun de ces gestes en euros sur votre durée de détention.',
              'Si la banque propose un meilleur taux en échange de la domiciliation de vos revenus, c’est légal à condition que l’avantage individualisé soit écrit dans l’offre et que l’engagement ne dépasse pas 10 ans ; les frais du compte entrent alors dans le TAEG. Sans contrepartie, elle ne peut ni vous l’imposer ni vous pénaliser si vous refusez.',
            ],
            actions: [
              'Demander un rendez-vous consacré à votre proposition de prêt, avec l’offre concurrente écrite (ou sa fiche d’information standardisée européenne) en main.',
              negotiable
                ? `Annoncer un objectif précis : ${fmtPct(B.breakEven)} de taux nominal, ou un ensemble qui coûte autant (frais de dossier supprimés, délégation d’assurance acceptée).`
                : 'Annoncer un objectif précis : le taux et les frais de la meilleure offre concurrente.',
              'Demander aussi, par écrit : frais de dossier réduits ou supprimés, pas d’indemnités de remboursement anticipé en cas de revente, modulation et transfert du prêt prévus au contrat.',
              'Saisir la réponse dans l’onglet Banques avec le modèle « La Banque Postale — contre-offre après négociation » : le verdict se met à jour.',
              'Fixer un délai de réponse d’une semaine : au-delà, la meilleure offre devient votre plan A.',
            ],
            proof: `Contre-proposition écrite de ${ref}, saisie dans l’onglet Banques.`,
            pitfalls: [
              'Attendre la signature de l’offre pour négocier : ensuite, tout changement passe par un avenant ou une renégociation payants (La Banque Postale, tarifs 2027 : renégociation 1,5 % du capital restant dû, entre 600 et 2 500 € ; avenant 1 %, entre 250 et 500 €).',
              'Accepter un taux plus bas contre une assurance groupe plus chère ou des produits annexes non chiffrés.',
            ],
            tab: 'banks',
          },
          sw({
            id: 'banque-accord-nouvelle',
            title: `Obtenir l’accord écrit de ${best}`,
            kind: 'must',
            due: addDays(c.start, 60),
            why: 'On ne change de banque qu’avec un accord écrit en main, jamais sur une simulation : c’est lui qui servira de base à vos offres d’achat et à l’avant-contrat.',
            details: [
              `Un accord de principe n’engage pas la banque : seule l’offre de prêt le fait. Tant que vous ne l’avez pas, l’accord de ${ref} reste votre solution de repli.`,
              'La garantie change souvent avec la banque. Crédit Logement intervient pour ses banques partenaires (dont La Banque Postale, BNP Paribas, Société Générale, LCL, CIC, Crédit Agricole et Crédit Mutuel) et restitue une partie de sa participation en fin de prêt ; les Caisses d’Épargne et les Banques Populaires n’en font pas partie et s’appuient sur d’autres cautions (CEGC dans l’exemple officiel de la Caisse d’Épargne Île-de-France, CASDEN pour les agents publics). Coût et part restituée diffèrent : vérifiez la garantie de chaque offre.',
            ],
            actions: [
              `Envoyer à ${best} le dossier complet et demander un accord de principe écrit sur le même montage, sur ${c.years} ans : piste ${R.label}, ${montage(R)}${P && P.eligible ? ` ; piste ${P.label}, ${montage(P)}` : ''}.`,
              ...(c.usesPtz ? ['Faire confirmer par écrit qu’elle distribue le PTZ : seuls les établissements ayant signé une convention avec l’État le peuvent, et aucun n’est obligé de l’accorder.'] : []),
              'Demander quelle garantie elle prendra (Crédit Logement, caution de son réseau, hypothèque) et son coût exact, puis corriger l’offre dans l’onglet Banques si besoin.',
              'Demander une attestation de financement à son nom pour vos offres d’achat.',
            ],
            proof: 'Accord de principe et attestation de financement de la nouvelle banque.',
            pitfalls: [`Annoncer votre départ à ${ref} avant d’avoir l’offre de prêt de la nouvelle banque : gardez deux solutions jusqu’au bout.`],
            tab: 'banks',
          }),
          sw({
            id: 'banque-notaire',
            title: 'Prévenir le notaire et garder une condition de prêt ouverte à toute banque',
            kind: 'must',
            due: addDays(T, -90),
            why: 'L’avant-contrat doit vous laisser libre de choisir le prêteur jusqu’à l’offre : une condition suspensive qui ne vise qu’une banque complique le changement et la preuve de vos démarches.',
            details: [
              'La loi impose une condition suspensive de prêt d’au moins un mois ; prévoyez 45 à 60 jours pour absorber l’instruction par une nouvelle banque. Si l’offre tarde, demandez au notaire un avenant de prolongation, signé par le vendeur, avant l’expiration du délai.',
            ],
            actions: [
              'Demander au notaire une condition suspensive portant sur un ou plusieurs prêts « auprès de tout établissement de crédit », avec montant maximal, durée et taux maximal réalistes.',
              'Lister tous les prêts du plan de financement (prêt principal, PTZ, Action Logement) avec leurs montants.',
              `Donner au notaire les coordonnées de ${best} : c’est elle qui lui versera les fonds le jour de l’acte.`,
              'Conserver chaque demande et chaque réponse écrite des banques sollicitées.',
            ],
            proof: 'Avant-contrat relu par votre notaire, sans banque imposée dans la condition de prêt.',
            pitfalls: ['Demander un prêt différent de celui décrit dans la clause (montant plus élevé, durée plus courte) : un refus ne vous protégerait pas.'],
          }),
          ...(c.usesPtz || usesAl
            ? [
                sw({
                  id: 'banque-aides',
                  title: aidsTitle,
                  kind: 'must',
                  due: addDays(T, -80),
                  why: 'Ces prêts aidés entrent dans le plan de financement et dans le calcul d’endettement de la banque principale : un changement de banque doit les reprendre à l’identique.',
                  details: [
                    'Le PTZ est accordé par la banque, dans la limite fixée par la réglementation (coût de l’opération, zone, revenus) : son montant ne dépend pas de la banque, mais sa distribution, si. Le prêt Action Logement est accordé par Action Logement lui-même ; la banque principale l’intègre à son calcul d’endettement (35 % au plus, assurance comprise).',
                  ],
                  actions: [
                    ...(c.usesPtz ? [`PTZ : vérifier que la nouvelle banque reprend le même montant (${fmtEur(planPtz)} en piste ${R.ptz > 0 ? R.label : P.label}).`] : []),
                    ...(usesAl ? ['Action Logement : prévenir votre conseiller du changement de banque, lui transmettre le nouveau plan de financement et demander quelles pièces refaire.'] : []),
                    'Contrôler que le total des prêts et votre apport correspondent exactement au plan de financement de l’avant-contrat.',
                  ],
                  proof: 'Plan de financement de la nouvelle banque, aides comprises.',
                  pitfalls: ['Découvrir à l’offre qu’une aide a disparu du plan : l’endettement remonte et l’offre doit être refaite.'],
                }),
              ]
            : []),
          sw({
            id: 'banque-assurance',
            title: 'Faire valider l’assurance déléguée par la nouvelle banque',
            kind: 'must',
            due: addDays(T, -45),
            why: `L’équivalence de garanties s’apprécie au regard des critères de chaque banque : l’accord obtenu chez ${ref} ne vaut pas pour ${best}.`,
            details: [
              'La règle est la même partout : la banque peut exiger une assurance emprunteur, pas vous imposer son contrat. Chacune choisit ses critères d’équivalence dans une liste commune établie par le Comité consultatif du secteur financier (CCSF) et les rend publics.',
            ],
            actions: [
              'Demander à la nouvelle banque sa fiche standardisée d’information, qui liste ses critères d’équivalence.',
              'Faire établir par votre assureur une proposition à ces critères, au nouveau montant et à la nouvelle durée.',
              'Déposer la demande avant l’émission de l’offre ; la banque doit répondre sous 10 jours ouvrés et motiver un refus.',
            ],
            proof: 'Accord écrit de la nouvelle banque sur la délégation.',
            pitfalls: ['Faire valider la délégation après l’émission de l’offre : l’offre devra être modifiée, ce qui peut retarder la signature.'],
          }),
          sw({
            id: 'banque-offre',
            title: `Contrôler et accepter l’offre de prêt de ${best}`,
            kind: 'must',
            due: addDays(T, -24),
            why: 'L’offre de prêt est le seul document qui engage la banque : c’est elle, et non la simulation, qu’il faut comparer une dernière fois.',
            details: [
              'Si l’offre arrive plus tard que prévu, demandez tout de suite au notaire un avenant prolongeant la condition suspensive, avant qu’elle n’expire. Une fois acceptée, l’offre tombe si la vente n’est pas signée dans les 4 mois ; seuls des frais d’étude limités peuvent alors vous être réclamés.',
            ],
            actions: [
              'Comparer l’offre à la fiche d’information standardisée européenne et à l’accord de principe : taux, TAEG, assurance, garantie, frais, indemnités de remboursement anticipé, clauses de souplesse.',
              'Saisir les chiffres définitifs dans l’onglet Banques : le verdict doit rester « Changer ».',
              'Respecter les délais : offre maintenue 30 jours au moins, acceptation au plus tôt le 11e jour après réception.',
              `Si ${ref} vous a aussi envoyé une offre, la laisser expirer ou la refuser par écrit : aucun frais d’étude ne peut vous être demandé.`,
            ],
            proof: 'Offre de la nouvelle banque acceptée et retournée.',
            pitfalls: ['Accepter deux offres de prêt pour le même achat : chaque offre acceptée est un contrat.'],
            tab: 'banks',
          }),
          sw({
            id: 'banque-compte',
            title: 'Organiser vos comptes : nouveau compte, mobilité, clôture',
            kind: 'must',
            due: addDays(T, -10),
            why: 'La nouvelle banque vous demandera en général un compte chez elle pour prélever les mensualités ; y transférer vos revenus est une autre question, qui se négocie.',
            details: [
              'La mobilité bancaire est gratuite. Avec votre accord écrit, la nouvelle banque obtient de l’ancienne la liste de vos prélèvements et virements récurrents, puis prévient elle-même les organismes concernés. Les livrets et comptes à terme ne sont pas concernés : ils peuvent rester où ils sont.',
              'Si vous demandez la clôture, l’ancien compte ne peut être fermé que s’il n’est pas à découvert ; pendant 13 mois, l’ancienne banque doit ensuite vous signaler gratuitement toute opération présentée sur le compte clos.',
            ],
            actions: [
              'Ouvrir le compte demandé et vérifier que ses frais de tenue de compte sont ceux saisis dans l’onglet Banques.',
              'Domiciliation des salaires : refusez-la si aucun avantage écrit n’y est attaché ; si vous l’acceptez, vérifiez que l’avantage figure dans l’offre et que l’engagement ne dépasse pas 10 ans.',
              'Si vous transférez tout : signer le mandat de mobilité bancaire auprès de la nouvelle banque ; les deux banques ont alors 22 jours ouvrés pour faire les démarches.',
              `Garder votre compte chez ${ref} ouvert et approvisionné jusqu’au dernier prélèvement ou chèque en cours, puis décider de le clôturer ou non.`,
            ],
            proof: 'Compte ouvert, coordonnées transmises au notaire, mandat de mobilité signé si vous transférez.',
            pitfalls: ['Clôturer l’ancien compte trop tôt : un prélèvement rejeté le mois de l’achat coûte des frais et fait mauvais effet.'],
            links: [{ label: 'Mobilité bancaire (service-public.fr)', url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F33881' }],
          }),
        ],
      },
      {
        id: 'p3',
        title: 'Ciblage et chasse',
        window: { start: addDays(c.start, 14), end: addDays(T, -100) },
        goal: 'Devenir l’acheteur qui connaît le mieux 3 quartiers et qui répond le plus vite.',
        intro: [
          'Le marché du T2 autour des gares se gagne à la connaissance du terrain et à la vitesse. Un acheteur qui a visité 15 biens dans le même quartier sait en 10 minutes si un prix est bon ; celui qui disperse ses recherches sur 10 communes ne le sait jamais.',
          'Cette phase dure jusqu’à l’offre acceptée et repose sur trois routines : des alertes lues chaque matin, des visites menées avec la même méthode, et un registre où chaque bien est noté à froid.',
        ],
        steps: [
          {
            id: 'gares-prioritaires',
            title: 'Choisir 3 gares prioritaires et 2 de repli',
            kind: 'must',
            due: addDays(c.start, 14),
            why: 'Concentrer vos visites sur 3 secteurs vous apprend les prix rue par rue en quelques semaines : vous reconnaîtrez une bonne affaire en 10 minutes.',
            details: [
              'Le score des gares sert à trier, pas à décider : seul le trajet réel, fait à l’heure où vous le ferez tous les jours, dit si une gare vous convient.',
              'Les fourchettes Q1–Q3 encadrent la moitié centrale des ventes DVF de T2 autour de la gare. Un bien sous le premier quartile mérite un appel immédiat, mais aussi une explication (travaux, étage, DPE, copropriété).',
            ],
            actions: [
              ...c.primaryStations.map((o, i) => `Priorité ${i + 1} : ${stationLine(o)}.`),
              ...c.backupStations.map((o) => `Repli : ${stationLine(o)}.`),
              'Faire le trajet porte-à-porte jusqu’au travail un jour de semaine à 8 h 15 depuis chaque gare.',
              'Lire la note de vigilance de chaque gare sur la carte (bruit aérien, inondation, marché étroit).',
            ],
            proof: 'Les 3 gares marquées dans vos favoris de recherche.',
            pitfalls: ['Disperser les visites sur 10 communes : vous ne saurez jamais si un prix est bon.'],
          },
          {
            id: 'alertes',
            title: 'Alertes quotidiennes sur tous les portails',
            kind: 'must',
            due: addDays(c.start, 10),
            why: 'Les annonces au juste prix partent en 48 heures. Être le premier à appeler vaut une négociation.',
            details: [
              'Une alerte ne sert que si elle est lue : fixez une heure chaque matin, traitez les nouvelles annonces avant toute autre chose et appelez pour celles qui passent vos critères. Un agent rappelle d’abord l’acheteur qui a déjà son financement.',
            ],
            actions: [
              `Onglet Rechercher : ouvrir les recherches préréglées (T2, budget ${fmtEur(R.maxPrice)}, au moins ${fmtM2(c.profile.min_surface_m2)}) sur SeLoger, SeLoger Neuf, Bien’ici et Leboncoin, et créer une alerte e-mail sur chacune.`,
              'Laisser l’extension Chrome sur ON : chaque annonce consultée est scorée automatiquement.',
              'Routine : 10 minutes chaque matin, et appel dans l’heure pour toute annonce sous le 1er quartile DVF de la gare.',
            ],
            proof: '4 alertes actives.',
            pitfalls: [],
            tab: 'search',
          },
          {
            id: 'neuf-programmes',
            title: 'Se positionner sur les programmes neufs, TVA 5,5 % et BRS',
            kind: 'must',
            routes: ['neuf', 'brs'],
            parallelToo: true,
            due: addDays(c.start, 30),
            why: 'Les meilleurs lots partent avant même la publication en ligne, auprès des inscrits.',
            details: [
              'TVA à 5,5 % : réservée à la résidence principale d’un ménage sous plafonds de ressources, pour un logement situé dans un quartier prioritaire de la politique de la ville ou dans le périmètre prévu autour, ou vendu en BRS. Le promoteur connaît la situation de son programme : exigez qu’il l’écrive.',
              'BRS : vous achetez les droits sur le logement à un prix encadré, l’organisme de foncier solidaire garde le terrain et vous facture une redevance mensuelle. Les ressources sont plafonnées et la revente se fait à un prix encadré, à un ménage lui aussi sous plafonds.',
            ],
            actions: [
              'Lister les programmes à moins de 10 minutes à pied de vos gares cibles (SeLoger Neuf, sites des promoteurs).',
              'TVA 5,5 % : exiger du promoteur la confirmation écrite que l’adresse est éligible (quartier prioritaire ou proximité) et vos plafonds de ressources.',
              'BRS : s’inscrire auprès des organismes de foncier solidaire d’Île-de-France et des services habitat des mairies ciblées ; demander les prochaines commercialisations.',
              'Pour chaque programme : prix par lot, date de livraison contractuelle, garantie financière d’achèvement, frais de notaire réduits, place de parking incluse ou non.',
            ],
            proof: 'Inscriptions confirmées par écrit.',
            pitfalls: ['Croire la plaquette : seuls la notice descriptive et le plan du lot engagent le promoteur.'],
          },
          {
            id: 'protocole-visite',
            title: 'Appliquer le protocole de visite',
            kind: 'must',
            due: addDays(c.start, 21),
            why: 'Une visite de 20 minutes sans méthode rate les défauts qui coûtent cher.',
            details: [
              'Dans l’ancien en copropriété (loi Carrez) : si la surface réelle est inférieure de plus de 5 % à celle indiquée dans l’acte, vous pouvez demander une baisse de prix proportionnelle dans l’année qui suit la signature. Mesurer dès la visite évite la surprise et donne un argument de négociation.',
              'DPE : depuis le 1er janvier 2025, un logement classé G ne peut plus être proposé à la location comme logement décent, et les logements F suivront en 2028. Cela ne vous empêche pas d’y habiter, mais pèse sur le prix et sur la revente.',
            ],
            actions: [
              'Mesurer vous-même la surface au télémètre laser et la comparer à la surface Carrez annoncée.',
              'Bruit : visiter en semaine en fin de journée, fenêtres fermées puis ouvertes.',
              'Humidité : traces au plafond, odeurs, moisissures derrière les meubles, ventilation présente et fonctionnelle.',
              'Électricité (tableau, différentiel 30 mA), eau chaude (âge du ballon ou de la chaudière), fenêtres (double vitrage).',
              'DPE : lettre, date et cohérence avec le chauffage réel ; montant des charges et de la taxe foncière.',
              'Parties communes : état de la cage d’escalier, de la toiture visible, de la façade.',
            ],
            proof: 'Fiche de visite remplie dans les notes de l’annonce.',
            pitfalls: ['Visiter un samedi ensoleillé seulement.'],
            tab: 'listings',
          },
          {
            id: 'docs-copro',
            title: 'Exiger les documents de copropriété AVANT l’offre',
            kind: 'bold',
            routes: ['ancien'],
            parallelToo: true,
            due: addDays(T, -100),
            why: 'Les gros travaux votés ou à venir changent le vrai prix du bien de plusieurs milliers d’euros.',
            details: [
              'Ces documents devront de toute façon être annexés à la promesse de vente (procès-verbaux des assemblées des 3 dernières années, charges, fiche synthétique, fonds de travaux, plan pluriannuel s’il existe) : les obtenir avant l’offre vous permet d’en tenir compte dans le prix, au lieu de les découvrir à la signature.',
              'Un fonds de travaux faible face à un plan pluriannuel chargé annonce des appels de fonds : chiffrez votre quote-part (en tantièmes) et retirez-la de votre prix plafond.',
            ],
            actions: [
              'Demander les 3 derniers procès-verbaux d’assemblée générale, le budget et les charges annuelles, le carnet d’entretien.',
              'Demander le projet de plan pluriannuel de travaux (ou le diagnostic technique global) et le montant du fonds de travaux.',
              'Vérifier l’immatriculation au registre national des copropriétés.',
              'Signaux d’alarme : ravalement ou toiture à voter, impayés importants, procédure contre la copropriété, syndic qui change souvent.',
            ],
            proof: 'Documents reçus et lus pour chaque bien sur lequel vous faites une offre.',
            pitfalls: ['Découvrir un ravalement de 8 000 € dans le PV d’AG remis le jour du compromis.'],
            links: [{ label: 'Registre des copropriétés', url: 'https://www.registre-coproprietes.gouv.fr/' }],
          },
          {
            id: 'registre-visites',
            title: 'Tenir le registre des biens vus',
            kind: 'must',
            due: addDays(T, -100),
            why: 'Comparer à froid évite les achats sur un coup de cœur.',
            details: [
              'Le registre devient votre référence de prix personnelle : après une dizaine de visites, vous savez ce que valent une cuisine refaite, un 4e sans ascenseur ou un DPE E dans vos quartiers. C’est aussi ce qui permet de justifier une offre basse auprès d’un agent.',
            ],
            actions: [
              `Statut de chaque annonce à jour dans l’onglet Annonces (${c.visited} visitée${c.visited > 1 ? 's' : ''}, ${c.favourites} favori${c.favourites > 1 ? 's' : ''} à ce jour).`,
              'Noter après chaque visite : points forts, défauts, travaux estimés, prix maximal que vous paieriez.',
            ],
            proof: 'Au moins 10 biens visités et notés avant la première offre.',
            pitfalls: [],
            tab: 'listings',
          },
        ],
      },
      {
        id: 'p4',
        title: 'Offre et négociation',
        window: { start: addDays(T, -120), end: addDays(T, -100) },
        goal: 'Acheter au bon prix, avec des faits, sans dépasser votre plafond.',
        intro: [
          'Une offre d’achat écrite et acceptée vous engage, vous et le vendeur, sur le prix. Vous gardez le délai de rétractation de 10 jours qui suivra l’avant-contrat, mais revenir sur une offre acceptée crée des conflits : n’en faites que pour un bien que vous achèteriez vraiment à ce prix.',
          'Dans le neuf et en BRS, la négociation porte moins sur le prix affiché que sur le lot, les frais et les options. Dans tous les cas, votre prix plafond se fixe avant la visite décisive, au calme, avec le plan de financement sous les yeux.',
        ],
        steps: [
          {
            id: 'prix-plafond',
            title: 'Calculer votre prix plafond avant la contre-visite',
            kind: 'must',
            due: addDays(T, -105),
            why: 'Le prix maximal se décide au calme, pas devant le vendeur.',
            details: [
              'Le prix plafond n’est pas le budget maximal de la banque : c’est le prix au-delà duquel ce bien précis cesse d’être une bonne affaire pour vous, travaux, charges et taxe foncière compris. Il peut être bien inférieur à votre budget.',
            ],
            actions: [
              'Onglet Annonces : ouvrir le plan de financement du bien (taux d’endettement, reste à vivre, mensualité tout compris).',
              'Comparer le prix au m² aux ventes DVF de la gare : médiane, 1er et 3e quartiles.',
              'Fixer trois prix : offre d’ouverture, prix cible, prix plafond au-delà duquel vous partez.',
            ],
            proof: 'Les trois prix notés dans l’annonce.',
            pitfalls: ['Oublier les travaux et la hausse de charges dans le prix plafond.'],
            tab: 'listings',
          },
          {
            id: 'negocier-faits',
            title: 'Négocier avec des faits écrits',
            kind: 'bold',
            routes: ['ancien'],
            parallelToo: true,
            due: addDays(T, -102),
            why: 'Une baisse demandée avec des preuves s’obtient ; une baisse demandée « parce que » se refuse.',
            details: [
              'Les ventes DVF publiées par l’État sont des prix réellement payés, pas des prix affichés. Comparez-vous à des ventes récentes de la même rue ou de la même résidence, à surface et étage proches.',
            ],
            actions: [
              'Joindre les ventes DVF comparables (même rue ou même résidence) depuis app.dvf.etalab.gouv.fr.',
              'DPE F ou G : joindre un devis de travaux pour gagner une classe et le déduire du prix.',
              'Signaler les travaux votés ou annoncés, la durée de mise en vente, les défauts relevés.',
              'Joindre l’attestation de financement : vous êtes l’acheteur sans risque.',
            ],
            proof: 'Offre écrite argumentée.',
            pitfalls: ['Annoncer son budget maximal à l’agent immobilier.'],
            links: [{ label: 'Ventes DVF (Etalab)', url: 'https://app.dvf.etalab.gouv.fr/' }],
          },
          {
            id: 'offre-ecrite',
            title: 'Faire une offre d’achat écrite et encadrée',
            kind: 'must',
            routes: ['ancien'],
            parallelToo: true,
            due: addDays(T, -100),
            why: 'Une offre acceptée engage les deux parties sur le prix : elle se prépare.',
            details: [
              'Aucune somme ne peut vous être demandée avec une offre d’achat : un engagement d’acheter accompagné d’un versement est nul (article 1589-1 du Code civil). Le dépôt de garantie ne se verse qu’à l’avant-contrat, au séquestre du notaire.',
            ],
            actions: [
              'Indiquer le prix, une validité courte (5 à 7 jours), la condition d’obtention du prêt et la date souhaitée de signature.',
              'N’envoyer une offre que pour un bien que vous achèteriez vraiment à ce prix.',
            ],
            proof: 'Offre signée par le vendeur.',
            pitfalls: [],
          },
          {
            id: 'reservation-choix',
            title: 'Choisir le lot et négocier avec le promoteur',
            kind: 'must',
            routes: ['neuf', 'brs'],
            tab: 'vefa',
            due: addDays(T, -100),
            why: 'Dans le neuf, la négociation porte sur le lot, les frais et les options plus que sur le prix affiché.',
            details: [
              'Un promoteur accepte plus facilement des frais de notaire offerts, une remise sur la place de parking ou des options qu’une baisse du prix affiché, qui servirait de référence aux autres acheteurs du programme. En fin de commercialisation, les derniers lots se négocient davantage.',
            ],
            actions: [
              'Comparer 3 lots : étage, orientation, vis-à-vis, nuisances du chantier voisin.',
              'Négocier les frais de notaire offerts, une place de parking, des options (cuisine, revêtements) ou la prise en charge des intérêts intercalaires par le promoteur, à demander comme geste commercial.',
              'Vérifier que le prix entre dans votre enveloppe, frais et intérêts intercalaires compris : saisissez le prix et la date de livraison du lot dans le simulateur « Achat sur plan ».',
            ],
            proof: 'Proposition écrite du promoteur.',
            pitfalls: ['Choisir un lot au rez-de-chaussée sur rue sans l’avoir vu à l’échelle du quartier.'],
          },
        ],
      },
      {
        id: 'p5',
        title: 'Avant-contrat',
        window: { start: addDays(T, -100), end: addDays(T, -80) },
        goal: 'Un avant-contrat qui vous protège si le prêt ou le bien pose problème.',
        intro: [
          'L’avant-contrat (compromis ou promesse dans l’ancien, contrat de réservation dans le neuf et en BRS) est le document qui vous protège. Ce qui n’y est pas écrit ne vous protège pas : condition de prêt chiffrée, montant et sort du dépôt de garantie, date de signature.',
          'Vous disposez ensuite de 10 jours pour vous rétracter sans motif ni frais, à compter du lendemain de la première présentation de la lettre recommandée qui vous le notifie (ou de sa remise en main propre). Puis l’horloge du prêt démarre : la condition suspensive vous laisse au moins un mois, le minimum légal (prévoyez plutôt 45 à 60 jours), pour obtenir l’offre de prêt.',
        ],
        steps: [
          {
            id: 'notaire',
            title: 'Choisir votre propre notaire',
            kind: 'bold',
            due: addDays(T, -98),
            why: 'Sans surcoût : les deux notaires se partagent les émoluments. Le vôtre défend vos intérêts et relit l’avant-contrat.',
            details: [
              'Les émoluments des notaires sont fixés par un tarif réglementé : en avoir deux ne coûte pas plus cher à l’acheteur. Le vôtre vérifie l’avant-contrat avant que vous le signiez, suit les pièces d’urbanisme et de copropriété, et coordonne la date de signature avec votre banque.',
            ],
            actions: ['Désigner votre notaire dès l’offre acceptée et lui transmettre l’offre et les documents reçus.'],
            proof: 'Coordonnées du notaire transmises au vendeur ou au promoteur.',
            pitfalls: [],
          },
          {
            id: 'conditions-suspensives',
            title: 'Verrouiller les conditions suspensives',
            kind: 'must',
            routes: ['ancien'],
            parallelToo: true,
            due: addDays(T, -90),
            why: 'C’est votre assurance de récupérer le dépôt de garantie si la banque refuse.',
            details: [
              'Le Code de la consommation impose qu’un achat financé par un prêt soit conclu sous la condition suspensive de son obtention, pour au moins un mois. Si le prêt est refusé alors que vous avez demandé un prêt conforme à la clause, l’avant-contrat tombe et le dépôt de garantie vous est rendu.',
              'Si plusieurs prêts financent l’achat, le refus de l’un d’eux, s’il représente au moins 10 % du capital emprunté, vous dégage aussi des autres prêts déjà accordés.',
            ],
            actions: [
              `Condition de prêt : montant maximal ${fmtEur(c.routes.ancien.borrowed || R.borrowed)}, taux maximal égal au taux de l’accord de principe + 0,30 point, durée ${c.years} ans, délai d’obtention de 45 à 60 jours (minimum légal : 1 mois).`,
              'Viser des prêts « auprès de tout établissement de crédit » sans nommer une banque : vous restez libre d’en changer jusqu’à l’offre.',
              'Citer explicitement le PTZ et le prêt Action Logement si votre plan en dépend.',
              'Dépôt de garantie : aucun plafond légal dans l’ancien (usage : 5 à 10 %) ; négocier 5 % au plus, versé au séquestre du notaire, jamais au vendeur.',
              'Délai de rétractation : 10 jours à compter du lendemain de la première présentation de la lettre recommandée qui vous notifie l’avant-contrat (ou de sa remise en main propre).',
            ],
            proof: 'Avant-contrat relu par votre notaire.',
            pitfalls: ['Demander un prêt différent de celui décrit dans la clause (montant plus élevé, durée plus courte) : un refus ne vous protégerait pas et le vendeur pourrait garder le dépôt.'],
          },
          {
            id: 'contrat-reservation',
            title: 'Contrat de réservation : les contrôles du neuf et du BRS',
            kind: 'must',
            routes: ['neuf', 'brs'],
            tab: 'vefa',
            due: addDays(T, -90),
            why: 'Le contrat de réservation fixe le prix, la date de livraison et ce que vous recevrez.',
            details: [
              'Le dépôt de garantie est versé sur un compte spécial ouvert à votre nom (à la banque ou chez le notaire), jamais au promoteur. Vous disposez de 10 jours pour vous rétracter après la remise du contrat, sans motif ni pénalité.',
              'Le dépôt vous est rendu sans retenue notamment si le prêt prévu au contrat est refusé, si le prix de vente dépasse de plus de 5 % le prix prévisionnel révisé, ou si le logement perd plus de 10 % de sa valeur par rapport à ce qui était prévu. La restitution doit intervenir dans les 3 mois de votre demande.',
              'Pendant le chantier, vous ne remboursez pas encore le crédit : la banque verse les fonds au promoteur à chaque appel, et vous payez seulement des intérêts intercalaires sur les sommes déjà versées, plus l’assurance emprunteur. Ils sont dus dès le premier déblocage et s’arrêtent quand le remboursement commence, après la livraison. Tant que vous êtes locataire, ils s’ajoutent à votre loyer. Ils ne sont pas compris dans le TAEG de l’offre (service-public.fr) : chiffrez-les à part avec le simulateur.',
            ],
            actions: [
              'Dépôt de garantie légal : au plus 5 % du prix si l’acte de vente est signé dans l’année, 2 % s’il l’est entre 1 et 2 ans, rien au-delà.',
              'Notice descriptive et plan du lot annexés ; surface habitable ; parking inclus ou non.',
              'Date de livraison ferme ; clause pénale fixant les pénalités de retard (sans elle, aucune pénalité n’est due d’office) ; liste des causes légitimes de report.',
              'Garantie financière d’achèvement mentionnée.',
              'Appels de fonds plafonnés : 35 % aux fondations, 70 % hors d’eau, 95 % à l’achèvement, solde à la livraison.',
              'Chiffrer avec le simulateur « Achat sur plan » ce que vous paierez jusqu’aux clés : intérêts intercalaires, assurance et loyer, mois par mois.',
              'Demander à la banque que l’apport paie les premiers appels de fonds, puis le PTZ avant le prêt principal, et le faire écrire dans l’offre.',
              'Différé total (intérêts ajoutés au capital) seulement si le loyer et les intérêts cumulés dépassent votre budget : il coûte plus cher au total.',
              'Vérifier que la durée maximale de préfinancement de l’offre couvre la date de livraison, avec une marge pour un retard.',
              'BRS : agrément de l’organisme de foncier solidaire, plafonds de ressources, montant de la redevance et formule de revente.',
            ],
            proof: 'Contrat de réservation relu par votre notaire.',
            pitfalls: ['Signer sans notice descriptive détaillée.'],
            links: [
              { label: 'Contrat de réservation en VEFA (service-public.fr)', url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F2963' },
              { label: 'Acheter sur plan (ANIL)', url: 'https://www.anil.org/votre-besoin/acheter/types-dachat/achat-sur-plan/' },
            ],
          },
          {
            id: 'dossier-pret',
            title: 'Déposer le dossier de prêt complet, vite et avec preuve',
            kind: 'must',
            due: addDays(T, -80),
            why: 'En cas de refus, c’est la preuve d’une demande rapide et conforme à la clause qui vous permet de récupérer le dépôt de garantie.',
            details: [
              'La Cour de cassation a jugé (3e chambre civile, 12 février 2014) qu’une clause imposant de déposer la demande de prêt dans les 10 jours de l’avant-contrat ajoute aux exigences légales, et qu’une demande adressée à un courtier vaut demande de prêt. Ne jouez pas pour autant avec les délais : un dépôt rapide et prouvé reste votre meilleure protection.',
              'Si vous comparez encore plusieurs banques, déposez le dossier chez chacune : chaque refus écrit est une preuve utile, et chaque accord un argument.',
            ],
            actions: [
              'Envoyer l’avant-contrat signé à la ou aux banques retenues et à Action Logement le jour même.',
              'Garder la preuve de dépôt (e-mail ou courrier daté).',
            ],
            proof: 'Accusé de réception de la banque.',
            pitfalls: [],
          },
        ],
      },
      {
        id: 'p6',
        title: 'Offre de prêt et acte',
        window: { start: addDays(T, -45), end: T },
        goal: 'Signer sans mauvaise surprise.',
        intro: [
          'L’offre de prêt est le vrai contrat de crédit. La banque doit la maintenir au moins 30 jours après sa réception, et vous ne pouvez l’accepter qu’à partir du 11e jour (délai de réflexion de 10 jours, sans dérogation possible). Elle est accompagnée ou précédée de la fiche d’information standardisée européenne (FISE), qui présente le coût du crédit sous le même format dans toutes les banques.',
          'Si la vente n’est pas signée dans les 4 mois qui suivent votre acceptation, l’offre peut tomber ; seuls des frais d’étude limités peuvent alors vous être réclamés. Le jour de l’acte, le notaire reçoit les fonds de la banque et votre apport, paie le vendeur et vous remet les clés.',
        ],
        steps: [
          {
            id: 'offre-pret',
            title: 'Contrôler l’offre de prêt ligne par ligne',
            kind: 'must',
            due: addDays(T, -24),
            why: 'Une fois acceptée, l’offre fixe vos conditions pour 20 ou 25 ans.',
            details: [
              'Toute différence avec l’accord de principe se signale avant l’acceptation : après, il faudra un avenant, souvent payant (La Banque Postale, tarifs 2027 : 1 % du capital restant dû, entre 250 et 500 €).',
              'Indemnités de remboursement anticipé : la loi les plafonne à 6 mois d’intérêts et à 3 % du capital restant dû (le plus faible des deux s’applique). Elles ne sont pas dues si vous vendez à la suite d’un changement de lieu de travail, d’une cessation forcée d’activité ou d’un décès, de vous ou de votre conjoint. Le contrat peut refuser un remboursement partiel inférieur à 10 % du montant initial, sauf s’il solde le prêt.',
            ],
            actions: [
              'TAEG inférieur au taux d’usure du trimestre en cours.',
              'Assurance : celle que vous avez choisie (délégation), à la quotité prévue.',
              'Garantie, frais de dossier, indemnités de remboursement anticipé, modulation : conformes à l’accord.',
              'Délai de réflexion : acceptation par écrit au plus tôt le 11e jour après réception.',
            ],
            proof: 'Offre acceptée et retournée.',
            pitfalls: ['Accepter une assurance groupe ajoutée « par défaut » après avoir obtenu la délégation.'],
            links: [{ label: 'Remboursement anticipé (service-public.fr)', url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F1669' }],
          },
          {
            id: 'preparer-signature',
            title: 'Préparer la signature',
            kind: 'must',
            due: addDays(T, -5),
            why: 'Les fonds, l’assurance habitation et la visite de contrôle doivent être prêts avant le rendez-vous.',
            details: [
              'Le notaire ne signe qu’une fois tous les fonds reçus sur son compte. Les sommes de plus de 3 000 € qui lui sont versées doivent l’être par virement : prévoyez-le quelques jours avant, pas un chèque de dernière minute. La banque, elle, verse les fonds du prêt directement au notaire.',
            ],
            actions: [
              'Demander le projet d’acte au notaire 5 jours avant et le relire.',
              'Virer l’apport et les frais au notaire par virement, 2 à 3 jours ouvrés avant.',
              'Souscrire l’assurance habitation effective le jour de la signature.',
              'Visite de contrôle la veille ou le matin même (ancien) : état, équipements prévus, compteurs.',
            ],
            proof: 'Attestation d’assurance habitation et confirmation de réception des fonds par le notaire.',
            pitfalls: [],
          },
          {
            id: 'signature',
            title: 'Signer l’acte et récupérer les clés',
            kind: 'must',
            due: T,
            why: 'Le jour J.',
            details: [
              'L’acte authentique vous rend propriétaire. Le notaire vous remet une attestation de propriété le jour même ; le titre définitif arrive après sa publication au service de la publicité foncière, plusieurs semaines ou mois plus tard, avec le décompte définitif des frais.',
            ],
            actions: ['Relever les compteurs, récupérer tous les jeux de clés et badges, noter les numéros de compteurs pour les abonnements.'],
            proof: 'Attestation de propriété remise par le notaire.',
            pitfalls: [],
          },
        ],
      },
      {
        id: 'p7',
        title: 'La première année',
        window: { start: T, end: addDays(T, 365) },
        goal: 'Protéger votre achat et vos aides.',
        intro: [
          'Une fois propriétaire, trois sujets restent ouverts : les réserves et garanties de construction si vous achetez neuf, les obligations attachées aux aides (PTZ, BRS), et le coût de votre crédit, que vous pouvez encore réduire en changeant d’assurance à tout moment.',
        ],
        steps: [
          {
            id: 'livraison-reserves',
            title: 'Livraison : noter toutes les réserves',
            kind: 'must',
            routes: ['neuf', 'brs'],
            due: null,
            dueLabel: 'À la livraison',
            why: 'Ce qui n’est pas noté à la livraison est beaucoup plus difficile à faire reprendre ensuite.',
            details: [
              'Vous disposez encore d’un mois après la livraison pour signaler par lettre recommandée avec avis de réception les défauts apparents non relevés le jour de la visite. Le promoteur doit ensuite les reprendre ; à défaut, vous devez agir en justice contre le vendeur dans l’année qui suit l’expiration de ce mois, soit 13 mois après la prise de possession (ou 1 an après la réception des travaux, si elle est plus tardive).',
              'Si vos réserves portent sur la conformité du logement, vous pouvez consigner le solde de 5 % du prix au lieu de le verser au promoteur, jusqu’à leur levée.',
            ],
            actions: [
              'Venir avec un expert ou un commissaire de justice, une lampe et un niveau.',
              'Noter chaque défaut sur le procès-verbal de livraison ; consigner le solde de 5 % en cas de réserves.',
              'Garanties : parfait achèvement 1 an, bon fonctionnement des équipements 2 ans, décennale 10 ans.',
            ],
            proof: 'PV de livraison signé avec la liste des réserves.',
            pitfalls: [],
          },
          {
            id: 'taxe-fonciere-h1',
            title: 'Déclarer l’achèvement pour l’exonération de taxe foncière',
            kind: 'must',
            routes: ['neuf', 'brs'],
            due: null,
            dueLabel: 'Dans les 90 jours suivant l’achèvement',
            why: 'Les logements neufs peuvent être exonérés 2 ans (taux fixé par la commune), à condition de déclarer à temps.',
            details: [
              'L’exonération de deux ans des constructions neuves dépend de la décision de la commune, qui peut la limiter : renseignez-vous en mairie pour connaître le taux appliqué et budgéter la taxe foncière des années suivantes.',
            ],
            actions: ['Déclarer le logement (modèle H2 pour un appartement) sur votre espace Finances publiques, rubrique « Biens immobiliers », au plus tard 90 jours après l’achèvement. En achat sur plan, c’est à vous, propriétaire, de le faire.'],
            proof: 'Accusé de dépôt de la déclaration.',
            pitfalls: ['Laisser passer les 90 jours : le logement n’est alors exonéré que pour la période restant à courir après le 31 décembre de l’année qui suit la déclaration, ce qui fait perdre une année d’exonération, voire les deux.'],
            links: [
              { label: 'Déclaration d’un appartement neuf ou acheté sur plan (service-public.fr)', url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/R1253' },
              { label: 'Taxe foncière (service-public.fr)', url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F59' },
              { label: 'Déclaration hors délai : durée et portée de l’exonération (BOFiP)', url: 'https://bofip.impots.gouv.fr/bofip/5137-PGP.html/identifiant=BOI-IF-TFB-10-60-20-20211220' },
              { label: 'impots.gouv.fr', url: 'https://www.impots.gouv.fr/' },
            ],
          },
          {
            id: 'obligations-aides',
            title: 'Respecter les obligations du PTZ et du BRS',
            kind: 'check',
            routes: ['neuf', 'brs'],
            due: null,
            dueLabel: 'Pendant toute la durée',
            why: 'Un manquement peut rendre le PTZ immédiatement exigible.',
            details: [
              'Une résidence principale est un logement occupé au moins 8 mois par an. Si vous revendez pour racheter, vous pouvez demander le transfert du PTZ sur le nouveau logement.',
            ],
            actions: [
              'PTZ : le logement reste votre résidence principale pendant 6 ans à compter du déblocage ; location possible seulement dans les cas prévus par les textes, banque informée.',
              'BRS : résidence principale pendant toute la durée du bail ; revente encadrée par l’organisme de foncier solidaire.',
            ],
            proof: '',
            pitfalls: [],
            links: [{ label: 'PTZ — service-public.fr', url: 'https://www.service-public.gouv.fr/particuliers/vosdroits/F10871' }],
          },
          {
            id: 'revue-annuelle',
            title: 'Revoir l’assurance et le taux chaque année',
            kind: 'bold',
            due: addDays(T, 365),
            why: 'La loi Lemoine permet de changer d’assurance emprunteur à tout moment, et les taux bougent.',
            details: [
              'La banque doit accepter une nouvelle assurance dont les garanties sont équivalentes, répondre sous 10 jours ouvrés et ne peut pas modifier le taux du prêt en échange.',
              'Un rachat de crédit ou une renégociation ne vaut que si l’économie dépasse les frais : indemnités de remboursement anticipé, nouvelle garantie, frais de dossier. À La Banque Postale, la renégociation est facturée 1,5 % du capital restant dû, entre 600 et 2 500 € (tarifs 2027).',
            ],
            actions: [
              'Faire chiffrer chaque année une assurance concurrente à garanties équivalentes.',
              'Si les taux baissent nettement, faire chiffrer un rachat de crédit tous frais compris (remboursement anticipé, garantie, dossier).',
            ],
            proof: 'Comparatif annuel noté ici.',
            pitfalls: [],
          },
        ],
      },
    ];
  }

  /* ------------------------------------------------------------------ rendu HTML */

  /**
   * Texte affiché : échappé, avec une espace insécable dans les milliers (« 2 500 ») et entre un nombre et son
   * unité (« 3 % », « 22 jours »), pour qu'une ligne ne se coupe jamais au milieu d'un montant.
   */
  function nbsp(raw) {
    return String(raw ?? '')
      .replace(/\u202f/g, '\u00a0')
      .replace(/(\d) (?=\d{3}(?!\d))/g, '$1\u00a0')
      .replace(/(\d) (?=(?:€|%|m²|mois|ans|jours|j)(?![\p{L}\d]))/gu, '$1\u00a0');
  }

  function txt(raw) {
    return esc(nbsp(raw));
  }

  const KIND_LABEL = { must: 'Indispensable', bold: 'Audacieux', check: 'À vérifier', option: 'Si vous changez' };

  function dueChip(step, today) {
    if (step.done) return `<span class="rm-chip rm-chip-done">Fait${step.doneAt ? ` le ${txt(fmtDate(step.doneAt, { short: true }))}` : ''}</span>`;
    if (!step.due) return step.dueLabel ? `<span class="rm-chip">${txt(step.dueLabel)}</span>` : '';
    if (step.optional) return `<span class="rm-chip rm-chip-optional" title="Facultative : ne compte ni dans l’avancement ni dans les retards">Facultative · vers le ${txt(fmtDate(step.due, { short: true }))}</span>`;
    const d = daysBetween(today, step.due);
    const cls = d < 0 ? 'rm-chip-late' : d <= 7 ? 'rm-chip-soon' : '';
    const rel = d < 0 ? `en retard de ${-d} j` : d === 0 ? 'aujourd’hui' : `dans ${d} j`;
    return `<span class="rm-chip ${cls}">${txt(fmtDate(step.due, { short: true }))} · ${txt(rel)}</span>`;
  }

  function renderStep(step, today, openIds) {
    const open = openIds && openIds.has(step.id);
    const list = (items, cls = '') => (items && items.length ? `<ul class="rm-list ${cls}">${items.map((x) => `<li>${txt(x)}</li>`).join('')}</ul>` : '');
    const tabButton = step.tab && STEP_TABS[step.tab]
      ? `<button type="button" class="btn-link-xs" data-rm-view="${txt(step.tab)}">${txt(STEP_TABS[step.tab])} →</button>`
      : '';
    const links = [
      tabButton,
      ...(step.links || []).map((l) => `<button type="button" class="btn-link-xs" data-rm-link="${txt(l.url)}">${txt(l.label)} ↗</button>`),
    ]
      .filter(Boolean)
      .join(' ');
    const details = step.details && step.details.length
      ? `<div class="rm-details"><strong>Pour comprendre</strong>${step.details.map((p) => `<p>${txt(p)}</p>`).join('')}</div>`
      : '';
    return `
      <article class="rm-step ${step.done ? 'is-done' : ''} ${step.overdue ? 'is-late' : ''} ${step.optional ? 'is-optional' : ''}" data-rm-step="${txt(step.id)}">
        <div class="rm-step-head">
          <label class="rm-check" title="Marquer comme fait">
            <input type="checkbox" data-rm-toggle="${txt(step.id)}" ${step.done ? 'checked' : ''} aria-label="Étape faite : ${txt(step.title)}" />
          </label>
          <button type="button" class="rm-step-title" data-rm-expand="${txt(step.id)}" aria-expanded="${open ? 'true' : 'false'}">
            <span>${txt(step.title)}</span>
            <span class="rm-kind rm-kind-${txt(step.kind)}">${txt(KIND_LABEL[step.kind] || '')}</span>
          </button>
          ${dueChip(step, today)}
        </div>
        <div class="rm-step-body" ${open ? '' : 'hidden'}>
          <p class="rm-why">${txt(step.why)}</p>
          ${details}
          ${step.actions && step.actions.length ? `<ol class="rm-list rm-actions">${step.actions.map((a) => `<li>${txt(a)}</li>`).join('')}</ol>` : ''}
          ${step.proof ? `<p class="rm-proof"><strong>Preuve que c’est fait :</strong> ${txt(step.proof)}</p>` : ''}
          ${step.pitfalls && step.pitfalls.length ? `<div class="rm-pitfalls"><strong>Piège à éviter</strong>${list(step.pitfalls)}</div>` : ''}
          ${links ? `<div class="rm-links">${links}</div>` : ''}
          <label class="rm-note-label">Vos notes
            <textarea class="rm-note" data-rm-note="${txt(step.id)}" rows="2" maxlength="4000" placeholder="Taux obtenu, contact, date de rendez-vous…">${esc(step.note)}</textarea>
          </label>
        </div>
      </article>`;
  }

  function renderRoadmapHtml(model, opts = {}) {
    const openIds = opts.openIds || new Set();
    const m = model.money;
    const R = model.routes[model.route];
    const P = model.parallel ? model.routes[model.parallel] : null;
    const next = model.stats.next;

    const routeRows = Object.values(model.routes)
      .map((r) => {
        const isPrimary = r.key === model.route;
        const isParallel = r.key === model.parallel;
        const role = isPrimary ? '<span class="rm-role rm-role-primary">Principale</span>' : isParallel ? '<span class="rm-role">Parallèle</span>' : '';
        return `<tr class="${isPrimary ? 'is-primary' : ''}">
          <th scope="row">${txt(r.long)} ${role}</th>
          <td>${r.eligible ? txt(fmtEur(r.maxPrice)) + (r.maxPriceTva55 && r.maxPriceTva55 > r.maxPrice ? `<br><small>${txt(fmtEur(r.maxPriceTva55))} à TVA 5,5 %</small>` : '') : `<span class="rm-muted">Non finançable</span>${r.reason ? `<br><small>${txt(r.reason)}</small>` : ''}`}</td>
          <td>${r.eligible ? txt(fmtEur(r.ptz)) : '—'}</td>
          <td>${r.eligible ? txt(fmtEur(r.actionLogement)) : '—'}</td>
          <td>${r.eligible ? txt(fmtEur(r.monthly)) + (r.brsFee ? `<br><small>+ ${txt(fmtEur(r.brsFee))} de redevance</small>` : '') : '—'}</td>
          <td>${r.medianM2Top10 != null ? txt(fmtM2(r.medianM2Top10)) : '—'}</td>
          <td>${txt(String(r.accessibleCount))}</td>
        </tr>`;
      })
      .join('');

    const keyDates = model.keyDates
      .map(
        (d) => `<li class="rm-date rm-date-${txt(d.kind)}">
          <span class="rm-date-when">${txt(fmtDate(d.date, { short: true }))}</span>
          <span class="rm-date-what"><strong>${txt(d.label)}</strong><small>${txt(d.detail)}</small></span>
        </li>`
      )
      .join('');

    const phases = model.phases
      .map((ph) => {
        const counted = ph.steps.filter((s) => !s.optional || s.done);
        const done = counted.filter((s) => s.done).length;
        const optionalLeft = ph.steps.length - counted.length;
        const intro = ph.intro && ph.intro.length ? `<div class="rm-phase-intro">${ph.intro.map((p) => `<p>${txt(p)}</p>`).join('')}</div>` : '';
        return `<section class="rm-phase" data-rm-phase="${txt(ph.id)}">
          <header class="rm-phase-head">
            <div>
              <h3>${txt(ph.title)}</h3>
              <p>${txt(ph.goal)}</p>
            </div>
            <div class="rm-phase-meta">
              <span class="rm-phase-window">${txt(fmtDate(ph.window.start, { short: true }))} → ${txt(fmtDate(ph.window.end, { short: true }))}</span>
              <span class="rm-phase-count">${done}/${counted.length}${optionalLeft ? ` <small>+ ${optionalLeft} facultative${optionalLeft > 1 ? 's' : ''}</small>` : ''}</span>
            </div>
          </header>
          ${intro}
          ${ph.steps.map((s) => renderStep(s, model.today, openIds)).join('')}
        </section>`;
      })
      .join('');

    const bold = model.boldMoves
      .map(
        (b) => `<article class="rm-bold">
          <h4>${txt(b.title)}</h4>
          <p>${txt(b.pitch)}</p>
          <p class="rm-bold-risk"><strong>Risque :</strong> ${txt(b.risk)}</p>
        </article>`
      )
      .join('');

    return `
      <div class="rm-top">
        <div class="rm-progress panel">
          <div class="rm-progress-figure">
            <strong>${model.stats.pct} %</strong>
            <span>${model.stats.done}/${model.stats.total} étapes</span>
          </div>
          <div class="rm-progress-track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${model.stats.pct}"><div style="width:${model.stats.pct}%"></div></div>
          ${model.stats.overdue ? `<p class="rm-late-note">${model.stats.overdue} étape${model.stats.overdue > 1 ? 's' : ''} en retard.</p>` : ''}
          <div class="rm-settings">
            <label>Signature visée
              <input type="date" id="rm-target-date" value="${txt(model.target)}" min="${txt(model.today)}" max="2035-12-31" />
            </label>
            <label>Piste
              <select id="rm-route">
                <option value="auto" ${model.routeChoice === 'auto' ? 'selected' : ''}>Automatique (recommandée)</option>
                <option value="ancien" ${model.routeChoice === 'ancien' ? 'selected' : ''}>Ancien</option>
                <option value="neuf" ${model.routeChoice === 'neuf' ? 'selected' : ''}>Neuf + PTZ</option>
                <option value="brs" ${model.routeChoice === 'brs' ? 'selected' : ''}>BRS + PTZ</option>
              </select>
            </label>
          </div>
          ${model.targetIsDefault ? '<p class="rm-muted rm-small">Date calculée à 7 mois : ajustez-la à votre projet.</p>' : ''}
        </div>
        <div class="rm-next panel">
          <div class="section-label">Prochaine action</div>
          ${
            next
              ? `<h3>${txt(next.title)}</h3>
                 <p class="rm-muted">${txt(next.phaseTitle)} · ${next.due ? `à faire avant le ${txt(fmtDate(next.due))}` : txt(next.dueLabel || '')}</p>
                 <p>${txt(next.why)}</p>
                 <button type="button" class="btn btn-primary btn-sm" data-rm-jump="${txt(next.id)}">Ouvrir l’étape</button>`
              : '<h3>Tout est fait.</h3><p>Félicitations, et bienvenue chez vous.</p>'
          }
        </div>
      </div>

      ${model.warnings.length ? `<div class="rm-warnings" role="alert">${model.warnings.map((w) => `<p>${txt(w)}</p>`).join('')}</div>` : ''}

      <section class="panel rm-strategy">
        <div class="panel-head">
          <div>
            <h2>Votre stratégie : ${txt(R.long)}${P ? ` + en parallèle ${txt(P.label)}` : ''}</h2>
            <p class="panel-sub">${txt(model.routeReason)}</p>
          </div>
        </div>
        <div class="rm-money">
          <div class="stat-box"><span>Apport mobilisable</span><strong>${txt(fmtEur(m.apport))}</strong></div>
          <div class="stat-box"><span>Matelas conservé</span><strong>${txt(fmtEur(m.cushion))}</strong></div>
          <div class="stat-box"><span>Logement aujourd’hui</span><strong>${txt(fmtEur(m.housingNow))}/mois</strong></div>
          <div class="stat-box"><span>Logement après achat</span><strong>${txt(fmtEur(m.housingAfter))}/mois</strong></div>
        </div>
        <div class="rm-table-wrap">
          <table class="rm-table">
            <thead><tr><th scope="col">Piste</th><th scope="col">Budget max</th><th scope="col">PTZ</th><th scope="col">Action Logement</th><th scope="col">Mensualité</th><th scope="col">Surface médiane*</th><th scope="col">Gares accessibles</th></tr></thead>
            <tbody>${routeRows}</tbody>
          </table>
          <p class="rm-muted rm-small">* Surface achetable médiane sur vos 10 gares les mieux notées, d’après les ventes DVF 2024-2025.</p>
        </div>
      </section>

      <div class="rm-grid">
        <section class="rm-phases">${phases}</section>
        <aside class="rm-side">
          <section class="panel">
            <div class="section-label">Dates clés</div>
            <ol class="rm-dates">${keyDates}</ol>
          </section>
          <section class="panel">
            <div class="section-label">Règles d’or</div>
            <ul class="rm-list rm-guardrails">${model.guardrails.map((g) => `<li>${txt(g)}</li>`).join('')}</ul>
          </section>
        </aside>
      </div>

      <section class="rm-bold-wrap">
        <h2>Coups audacieux</h2>
        <p class="panel-sub">Des leviers que peu d’acheteurs utilisent. Chacun a un risque, écrit noir sur blanc.</p>
        <div class="rm-bold-grid">${bold}</div>
      </section>`;
  }

  const api = {
    buildRoadmap,
    renderRoadmapHtml,
    summariseBank,
    nbsp,
    constants: { PTZ_OFFER_DEADLINE, ECO_PTZ_OFFER_DEADLINE, M15_SUD_OPENING, DEFAULT_LEAD_DAYS, IDF_FIRST_BUYER_OFFERS_END, TARIFFS_2027, STEP_TABS },
    utils: { addDays, daysBetween, parseIso, isoDate, totalInterest, nextQuarterStart, median, fmtEur, minIso },
  };
  root.MaxenceRoadmap = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
