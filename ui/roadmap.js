/*
 * Feuille de route Maxence-Immo — de la préparation du dossier à la remise des clés.
 *
 * Module sans dépendance : `buildRoadmap()` construit un modèle personnalisé (profil, enveloppes LBP, gares,
 * annonces, avancement) et `renderRoadmapHtml()` le transforme en HTML. Testé par scripts/tests/roadmap.test.mjs.
 *
 * Repères réglementaires (vérifiés le 01/12/2026) :
 *  - PTZ : offres de prêt émises jusqu'au 31/12/2027 ; en zone A / A bis, neuf (VEFA) et BRS/PSLA uniquement
 *    (l'ancien avec travaux est réservé aux zones B2/C) ; revenu fiscal de référence de l'année N-2 de l'offre ;
 *    résidence principale pendant 6 ans à compter du déblocage.
 *  - Éco-PTZ : jusqu'à 50 000 €, offres émises jusqu'au 31/12/2027, cumulable avec le prêt principal.
 *  - Prêt Action Logement : 1 % (hors assurance), jusqu'à 30 000 € en zone A, salariés du privé, sous conditions.
 *  - Délai de réflexion sur l'offre de prêt : 10 jours ; rétractation après avant-contrat : 10 jours ;
 *    condition suspensive de prêt : au moins 1 mois.
 *  - VEFA : dépôt de garantie ≤ 5 % (livraison < 1 an), ≤ 2 % (1 à 2 ans), 0 au-delà ; appels de fonds plafonnés
 *    à 35 % (fondations), 70 % (hors d'eau), 95 % (achèvement), solde à la livraison.
 *  - Loi Lemoine : changement d'assurance emprunteur à tout moment ; pas de questionnaire de santé si la part
 *    assurée ≤ 200 000 € par personne et fin du prêt avant 60 ans.
 *  - M15 Sud : mise en service visée à l'automne 2027 (Société des grands projets).
 */
(function (root) {
  'use strict';

  const PTZ_OFFER_DEADLINE = '2027-12-31';
  const ECO_PTZ_OFFER_DEADLINE = '2027-12-31';
  const M15_SUD_OPENING = '2027-10-01';
  const DEFAULT_LEAD_DAYS = 210;
  const MIN_LEAD_DAYS = 120;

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

  /* ------------------------------------------------------------------ modèle */

  function buildRoadmap(input) {
    const today = input.today || isoDate(new Date());
    const profile = input.profile || {};
    const progress = input.progress || {};
    const opportunities = input.opportunities || [];
    const listings = input.listings || [];
    const checklist = input.checklist || [];
    const warnings = [];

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
      backupStations, m15Stations, visited, favourites, bankDocs, bankDocsDone, listings,
    };

    const phases = buildPhases(ctx).map((ph) => ({
      ...ph,
      steps: ph.steps.filter((s) => !s.routes || s.routes.includes(picked.primary) || (P && s.parallelToo && s.routes.includes(P.key))),
    }));

    // Avancement
    const states = progress.steps || {};
    let total = 0;
    let done = 0;
    let overdue = 0;
    let next = null;
    for (const ph of phases) {
      for (const s of ph.steps) {
        total += 1;
        const st = states[s.id] || {};
        s.done = Boolean(st.done);
        s.doneAt = st.done_at || null;
        s.note = st.note || '';
        s.overdue = !s.done && Boolean(s.due) && s.due < today;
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
      { date: addDays(T, -90), label: 'Avant-contrat signé', kind: 'milestone', detail: 'Compromis (ancien) ou contrat de réservation (neuf, BRS).' },
      { date: addDays(T, -80), label: 'Dossier de prêt complet déposé', kind: 'milestone', detail: 'Souvent exigé sous 10 jours par l’avant-contrat.' },
      { date: addDays(T, -35), label: 'Émission de l’offre de prêt', kind: 'milestone', detail: `Le PTZ retiendra votre revenu fiscal de référence ${c.offerYear - 2} (avis d’imposition ${c.offerYear - 1}).` },
      { date: addDays(T, -24), label: 'Acceptation de l’offre de prêt', kind: 'milestone', detail: 'Pas avant le 11e jour suivant la réception (délai de réflexion légal de 10 jours).' },
      { date: T, label: 'Signature de l’acte authentique', kind: 'target', detail: 'Date cible, modifiable ci-dessus.' },
      { date: nextQuarterStart(c.today), label: 'Nouveau taux d’usure', kind: 'info', detail: 'Publié chaque trimestre par la Banque de France : votre TAEG doit rester en dessous.' },
      { date: M15_SUD_OPENING, label: 'Mise en service visée de la M15 Sud', kind: 'info', detail: 'Automne 2027, calendrier déjà repoussé plusieurs fois.' },
    ];
    if (c.picked.primary !== 'ancien' || (c.P && c.P.key !== 'ancien')) {
      list.push({ date: addDays(PTZ_OFFER_DEADLINE, -92), label: 'Dernier moment confortable pour l’avant-contrat avec PTZ', kind: 'deadline', detail: 'Il faut environ 3 mois entre l’avant-contrat et l’émission de l’offre de prêt.' });
      list.push({ date: PTZ_OFFER_DEADLINE, label: 'Fin du PTZ (offres émises)', kind: 'deadline', detail: 'Prolongation au-delà de 2027 annoncée mais pas votée à ce jour.' });
    }
    list.push({ date: ECO_PTZ_OFFER_DEADLINE, label: 'Fin de l’Éco-PTZ (offres émises)', kind: 'deadline', detail: 'Utile pour l’ancien à rénover.' });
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
      'Ne versez jamais d’argent au vendeur ni à l’agence avant l’acte : le dépôt de garantie va chez le notaire (séquestre).',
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
        pitch: `En bail réel solidaire vous n’achetez que les murs, le terrain reste à un organisme de foncier solidaire contre une redevance mensuelle. Budget ${fmtEur(b.maxPrice)} avec ${fmtEur(b.ptz)} de PTZ, soit ${b.medianM2Top10 ? fmtM2(b.medianM2Top10) : '—'} en médiane sur vos 10 meilleures gares, contre ${a.medianM2Top10 ? fmtM2(a.medianM2Top10) : '—'} dans l’ancien.`,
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
      pitch: `Un T2 classé F ou G se négocie avec une forte décote : il ne peut plus être loué depuis 2025 (G) ou 2028 (F). Achetez-le moins cher, puis financez l’isolation, les fenêtres ou le chauffage avec un Éco-PTZ (jusqu’à 50 000 € à 0 %, offres jusqu’au ${fmtDate(ECO_PTZ_OFFER_DEADLINE)}) et MaPrimeRénov’. En zone A, le PTZ ne finance pas l’ancien du marché libre : l’Éco-PTZ est alors le seul prêt à 0 % possible.`,
      risk: 'Devis d’artisans RGE obligatoires avant l’offre ; travaux de façade ou de toiture soumis au vote de la copropriété ; bien compter le reste à charge.',
    });
    moves.push({
      id: 'bold-dossier',
      title: 'Le dossier d’acheteur prioritaire',
      pitch: 'Arrivez à chaque visite avec l’attestation de financement et le dossier complet. À prix égal, le vendeur choisit l’acheteur qui ne fera pas capoter la vente : c’est votre meilleur argument pour négocier.',
      risk: 'L’attestation doit être récente (moins de 3 mois) et cohérente avec le prix proposé.',
    });
    if (c.saving10bp > 0) {
      moves.push({
        id: 'bold-banque',
        title: 'Négocier la banque au dixième de point',
        pitch: `Sur votre prêt principal (${fmtEur(c.mainLoan)} sur ${c.years} ans à ${fmtPct(c.rate)}), chaque 0,10 point gagné vaut ${fmtEur(c.saving10bp)} d’intérêts. Une offre concurrente écrite est le seul argument qui fait bouger un taux.${c.insuranceSaving > 0 ? ` L’assurance déléguée vous fait gagner au moins ${fmtEur(c.insuranceSaving)} de plus.` : ''}`,
        risk: 'Comparer les TAEG (assurance et garantie comprises), pas les taux nominaux.',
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

  function buildPhases(c) {
    const T = c.target;
    const R = c.R;
    const P = c.P;
    const fmtRoute = (r) => (r ? r.long : '—');
    const docsInfo = c.bankDocs.length ? ` (${c.bankDocsDone}/${c.bankDocs.length} cochées dans l’onglet Crédit)` : '';
    const alEligible = Boolean(c.profile.private_sector_action_logement);
    const ptzRfrYear = c.offerYear - 2;

    return [
      {
        id: 'p1',
        title: 'Fondations',
        window: { start: c.start, end: addDays(c.start, 7) },
        goal: 'Connaître votre vrai budget et rendre votre profil bancaire irréprochable.',
        steps: [
          {
            id: 'apport-matelas',
            title: 'Figer votre apport réel et votre matelas de sécurité',
            kind: 'must',
            due: addDays(c.start, 3),
            why: 'La banque finance le bien, pas les frais : notaire, garantie et dossier se paient avec l’apport. Le matelas, lui, vous protège la première année (chaudière, charges imprévues, perte d’emploi).',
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
            actions: [
              'Revenu net avant impôt : moyenne des 12 derniers mois (primes régulières comprises, 13e mois lissé).',
              'Impôt prélevé à la source, crédits en cours, loyer actuel : chiffres exacts des relevés.',
              `Revenu fiscal de référence : votre offre de prêt sera émise vers ${fmtMonth(c.loanOfferIssued)}, le PTZ retiendra donc le RFR ${ptzRfrYear} (avis d’imposition ${ptzRfrYear + 1}).`,
              'Contrôler dans l’onglet Crédit l’éligibilité de chaque piste et la raison de chaque refus.',
            ],
            proof: 'Avis d’imposition et 3 derniers bulletins de salaire face au profil enregistré.',
            pitfalls: ['Prendre le net après impôt : le taux d’endettement de 35 % se calcule sur le revenu avant impôt.'],
          },
          {
            id: 'releves-impeccables',
            title: 'Rendre vos 3 derniers relevés bancaires irréprochables',
            kind: 'bold',
            due: addDays(c.start, 7),
            why: 'Le conseiller lit vos 3 derniers mois de relevés ligne par ligne avant de défendre votre dossier en comité.',
            actions: [
              'Zéro découvert, zéro rejet de prélèvement, zéro jeu d’argent ou crypto, zéro paiement fractionné.',
              `Mettre en place dès ce mois un virement automatique vers l’épargne d’au moins ${fmtEur(Math.max(0, c.housingAfter - c.housingNow))} : l’écart entre votre loyer actuel et votre coût logement futur. C’est la preuve que vous tiendrez la mensualité.`,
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
            actions: [
              `Cocher les pièces au fur et à mesure dans l’onglet Crédit${docsInfo}.`,
              'Scanner en PDF lisible, une pièce par fichier, nommée clairement (« 2026-11 bulletin.pdf »).',
              'Préparer aussi le justificatif de primo-accession (pas propriétaire de sa résidence principale depuis 2 ans).',
            ],
            proof: 'Dossier PDF complet dans un seul dossier, prêt à envoyer.',
            pitfalls: [],
          },
        ],
      },
      {
        id: 'p2',
        title: 'Financement verrouillé',
        window: { start: addDays(c.start, 7), end: addDays(c.start, 45) },
        goal: 'Un accord de principe écrit, au meilleur taux, avec toutes les aides intégrées.',
        steps: [
          {
            id: 'rdv-banque',
            title: 'Rendez-vous La Banque Postale : accord de principe écrit',
            kind: 'must',
            due: addDays(c.start, 30),
            why: 'Sans accord de principe écrit, vos offres d’achat ne pèsent rien et vous ne connaissez pas votre vrai plafond.',
            actions: [
              'Apporter le Dossier Faisabilité LBP généré par l’application (onglet Crédit).',
              `Montage à faire chiffrer : ${fmtRoute(R)}${P ? `, et en parallèle ${fmtRoute(P)}` : ''} ; prêt principal + PTZ + Action Logement le cas échéant, sur ${c.years} ans.`,
              'Demander par écrit : taux nominal, TAEG, assurance (taux, quotité), garantie (Crédit Logement ou hypothèque), frais de dossier, mensualité, coût total.',
              'Négocier : frais de dossier à 0 €, indemnités de remboursement anticipé supprimées en cas de vente (mobilité), modulation des échéances, transférabilité du prêt.',
              'Faire confirmer le respect de la règle HCSF : 35 % maximum, assurance comprise.',
            ],
            proof: 'Accord de principe ou simulation signée par le conseiller.',
            pitfalls: ['Se contenter d’une simulation orale.', 'Comparer des offres sur le taux nominal au lieu du TAEG.'],
            links: [{ label: 'Taux d’usure (Banque de France)', url: 'https://www.banque-france.fr/' }],
          },
          {
            id: 'concurrence-banques',
            title: 'Mettre La Banque Postale en concurrence : 2 banques + 1 courtier',
            kind: 'bold',
            due: addDays(c.start, 40),
            why: c.saving10bp > 0 ? `Chaque 0,10 point vaut ${fmtEur(c.saving10bp)} d’intérêts sur votre prêt principal.` : 'Une offre concurrente écrite est le seul levier qui fait baisser un taux.',
            actions: [
              'Envoyer le même dossier PDF à deux autres banques et à un courtier, la même semaine. Moins de 36 ans : demander en priorité les prêts « jeunes » à 0 % (Caisse d’Épargne Île-de-France, Banque Populaire / CASDEN), annoncés jusqu’au 31/12/2026.',
              'Saisir chaque proposition écrite dans l’onglet « Comparer les banques » : il calcule le coût réel (frais de changement compris), le verdict et le taux exact à obtenir de La Banque Postale pour égaler la meilleure offre.',
              'Présenter ce taux à votre conseiller LBP avec l’offre écrite ; ne changer de banque que si elle refuse de s’aligner et que le gain dépasse le seuil affiché.',
            ],
            proof: 'Tableau comparatif de 3 propositions écrites (TAEG, coût total, conditions).',
            pitfalls: ['Accepter une domiciliation des revenus ou des produits annexes sans les chiffrer.'],
          },
          {
            id: 'action-logement',
            title: alEligible ? 'Demander le prêt Action Logement (30 000 € à 1 %)' : 'Vérifier l’accès au prêt Action Logement',
            kind: alEligible ? 'must' : 'check',
            due: addDays(c.start, 45),
            why: alEligible
              ? `Jusqu’à 30 000 € à 1 % en zone A, cumulable avec le PTZ : il remplace la partie la plus chère du prêt principal. Votre plan en intègre ${fmtEur(R.actionLogement)}.`
              : 'Le prêt est réservé aux salariés du secteur privé (entreprise de 10 salariés ou plus) : vérifiez si votre situation a changé.',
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
        id: 'p3',
        title: 'Ciblage et chasse',
        window: { start: addDays(c.start, 14), end: addDays(T, -100) },
        goal: 'Devenir l’acheteur qui connaît le mieux 3 quartiers et qui répond le plus vite.',
        steps: [
          {
            id: 'gares-prioritaires',
            title: 'Choisir 3 gares prioritaires et 2 de repli',
            kind: 'must',
            due: addDays(c.start, 14),
            why: 'Concentrer vos visites sur 3 secteurs vous apprend les prix rue par rue en quelques semaines : vous reconnaîtrez une bonne affaire en 10 minutes.',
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
            actions: [
              `Onglet Rechercher : ouvrir les recherches préréglées (T2, budget ${fmtEur(R.maxPrice)}, au moins ${fmtM2(c.profile.min_surface_m2)}) sur SeLoger, SeLoger Neuf, Bien’ici et Leboncoin, et créer une alerte e-mail sur chacune.`,
              'Laisser l’extension Chrome sur ON : chaque annonce consultée est scorée automatiquement.',
              'Routine : 10 minutes chaque matin, et appel dans l’heure pour toute annonce sous le 1er quartile DVF de la gare.',
            ],
            proof: '4 alertes actives.',
            pitfalls: [],
          },
          {
            id: 'neuf-programmes',
            title: 'Se positionner sur les programmes neufs, TVA 5,5 % et BRS',
            kind: 'must',
            routes: ['neuf', 'brs'],
            parallelToo: true,
            due: addDays(c.start, 30),
            why: 'Les meilleurs lots partent avant même la publication en ligne, auprès des inscrits.',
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
          },
          {
            id: 'docs-copro',
            title: 'Exiger les documents de copropriété AVANT l’offre',
            kind: 'bold',
            routes: ['ancien'],
            parallelToo: true,
            due: addDays(T, -100),
            why: 'Les gros travaux votés ou à venir changent le vrai prix du bien de plusieurs milliers d’euros.',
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
            actions: [
              `Statut de chaque annonce à jour dans l’onglet Annonces (${c.visited} visitée${c.visited > 1 ? 's' : ''}, ${c.favourites} favori${c.favourites > 1 ? 's' : ''} à ce jour).`,
              'Noter après chaque visite : points forts, défauts, travaux estimés, prix maximal que vous paieriez.',
            ],
            proof: 'Au moins 10 biens visités et notés avant la première offre.',
            pitfalls: [],
          },
        ],
      },
      {
        id: 'p4',
        title: 'Offre et négociation',
        window: { start: addDays(T, -120), end: addDays(T, -100) },
        goal: 'Acheter au bon prix, avec des faits, sans dépasser votre plafond.',
        steps: [
          {
            id: 'prix-plafond',
            title: 'Calculer votre prix plafond avant la contre-visite',
            kind: 'must',
            due: addDays(T, -105),
            why: 'Le prix maximal se décide au calme, pas devant le vendeur.',
            actions: [
              'Onglet Annonces : ouvrir le plan de financement du bien (taux d’endettement, reste à vivre, mensualité tout compris).',
              'Comparer le prix au m² aux ventes DVF de la gare : médiane, 1er et 3e quartiles.',
              'Fixer trois prix : offre d’ouverture, prix cible, prix plafond au-delà duquel vous partez.',
            ],
            proof: 'Les trois prix notés dans l’annonce.',
            pitfalls: ['Oublier les travaux et la hausse de charges dans le prix plafond.'],
          },
          {
            id: 'negocier-faits',
            title: 'Négocier avec des faits écrits',
            kind: 'bold',
            routes: ['ancien'],
            parallelToo: true,
            due: addDays(T, -102),
            why: 'Une baisse demandée avec des preuves s’obtient ; une baisse demandée « parce que » se refuse.',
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
            due: addDays(T, -100),
            why: 'Dans le neuf, la négociation porte sur le lot, les frais et les options plus que sur le prix affiché.',
            actions: [
              'Comparer 3 lots : étage, orientation, vis-à-vis, nuisances du chantier voisin.',
              'Négocier les frais de notaire offerts, une place de parking, des options (cuisine, revêtements) ou un différé des intérêts intercalaires.',
              'Vérifier que le prix entre dans votre enveloppe, frais et intérêts intercalaires compris.',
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
        steps: [
          {
            id: 'notaire',
            title: 'Choisir votre propre notaire',
            kind: 'bold',
            due: addDays(T, -98),
            why: 'Sans surcoût : les deux notaires se partagent les émoluments. Le vôtre défend vos intérêts et relit l’avant-contrat.',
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
            actions: [
              `Condition de prêt : montant maximal ${fmtEur(c.routes.ancien.borrowed || R.borrowed)}, taux maximal égal au taux de l’accord de principe + 0,30 point, durée ${c.years} ans, délai d’obtention de 45 à 60 jours (minimum légal : 1 mois).`,
              'Citer explicitement le PTZ et le prêt Action Logement si votre plan en dépend.',
              'Dépôt de garantie : aucun plafond légal dans l’ancien (usage : 5 à 10 %) ; négocier 5 % au plus, versé au séquestre du notaire, jamais au vendeur.',
              'Délai de rétractation : 10 jours à compter du lendemain de la remise de l’acte signé.',
            ],
            proof: 'Avant-contrat relu par votre notaire.',
            pitfalls: ['Un taux maximal trop bas : la banque peut refuser et le vendeur garder le dépôt si vous n’avez pas demandé un prêt conforme à la clause.'],
          },
          {
            id: 'contrat-reservation',
            title: 'Contrat de réservation : les contrôles du neuf et du BRS',
            kind: 'must',
            routes: ['neuf', 'brs'],
            due: addDays(T, -90),
            why: 'Le contrat de réservation fixe le prix, la date de livraison et ce que vous recevrez.',
            actions: [
              'Dépôt de garantie légal : au plus 5 % si la livraison est prévue dans l’année, 2 % entre 1 et 2 ans, rien au-delà.',
              'Notice descriptive et plan du lot annexés ; surface habitable ; parking inclus ou non.',
              'Date de livraison ferme, pénalités de retard, liste des causes légitimes de report.',
              'Garantie financière d’achèvement mentionnée.',
              'Appels de fonds plafonnés : 35 % aux fondations, 70 % hors d’eau, 95 % à l’achèvement, solde à la livraison.',
              'Budgéter les intérêts intercalaires pendant la construction, ou négocier un différé total.',
              'BRS : agrément de l’organisme de foncier solidaire, plafonds de ressources, montant de la redevance et formule de revente.',
            ],
            proof: 'Contrat de réservation relu par votre notaire.',
            pitfalls: ['Signer sans notice descriptive détaillée.'],
          },
          {
            id: 'dossier-pret',
            title: 'Déposer le dossier de prêt complet sous 10 jours',
            kind: 'must',
            due: addDays(T, -80),
            why: 'L’avant-contrat impose souvent de prouver le dépôt de la demande de prêt dans un délai court.',
            actions: [
              'Envoyer l’avant-contrat signé à la banque retenue et à Action Logement le jour même.',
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
        steps: [
          {
            id: 'offre-pret',
            title: 'Contrôler l’offre de prêt ligne par ligne',
            kind: 'must',
            due: addDays(T, -24),
            why: 'Une fois acceptée, l’offre fixe vos conditions pour 20 ou 25 ans.',
            actions: [
              'TAEG inférieur au taux d’usure du trimestre en cours.',
              'Assurance : celle que vous avez choisie (délégation), à la quotité prévue.',
              'Garantie, frais de dossier, indemnités de remboursement anticipé, modulation : conformes à l’accord.',
              'Délai de réflexion : acceptation par écrit au plus tôt le 11e jour après réception.',
            ],
            proof: 'Offre acceptée et retournée.',
            pitfalls: ['Accepter une assurance groupe ajoutée « par défaut » après avoir obtenu la délégation.'],
          },
          {
            id: 'preparer-signature',
            title: 'Préparer la signature',
            kind: 'must',
            due: addDays(T, -5),
            why: 'Les fonds, l’assurance habitation et la visite de contrôle doivent être prêts avant le rendez-vous.',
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
        steps: [
          {
            id: 'livraison-reserves',
            title: 'Livraison : noter toutes les réserves',
            kind: 'must',
            routes: ['neuf', 'brs'],
            due: null,
            dueLabel: 'À la livraison',
            why: 'Ce qui n’est pas noté à la livraison est beaucoup plus difficile à faire reprendre ensuite.',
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
            actions: ['Déclarer le bien sur impots.gouv.fr (« Gérer mes biens immobiliers ») dans les 90 jours qui suivent l’achèvement.'],
            proof: 'Accusé de dépôt de la déclaration.',
            pitfalls: ['Laisser passer les 90 jours : l’exonération est perdue.'],
            links: [{ label: 'impots.gouv.fr', url: 'https://www.impots.gouv.fr/' }],
          },
          {
            id: 'obligations-aides',
            title: 'Respecter les obligations du PTZ et du BRS',
            kind: 'check',
            routes: ['neuf', 'brs'],
            due: null,
            dueLabel: 'Pendant toute la durée',
            why: 'Un manquement peut rendre le PTZ immédiatement exigible.',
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

  const KIND_LABEL = { must: 'Indispensable', bold: 'Audacieux', check: 'À vérifier' };

  function dueChip(step, today) {
    if (step.done) return `<span class="rm-chip rm-chip-done">Fait${step.doneAt ? ` le ${esc(fmtDate(step.doneAt, { short: true }))}` : ''}</span>`;
    if (!step.due) return step.dueLabel ? `<span class="rm-chip">${esc(step.dueLabel)}</span>` : '';
    const d = daysBetween(today, step.due);
    const cls = d < 0 ? 'rm-chip-late' : d <= 7 ? 'rm-chip-soon' : '';
    const rel = d < 0 ? `en retard de ${-d} j` : d === 0 ? 'aujourd’hui' : `dans ${d} j`;
    return `<span class="rm-chip ${cls}">${esc(fmtDate(step.due, { short: true }))} · ${esc(rel)}</span>`;
  }

  function renderStep(step, today, openIds) {
    const open = openIds && openIds.has(step.id);
    const list = (items, cls = '') => (items && items.length ? `<ul class="rm-list ${cls}">${items.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : '');
    const links = (step.links || [])
      .map((l) => `<button type="button" class="btn-link-xs" data-rm-link="${esc(l.url)}">${esc(l.label)} ↗</button>`)
      .join(' ');
    return `
      <article class="rm-step ${step.done ? 'is-done' : ''} ${step.overdue ? 'is-late' : ''}" data-rm-step="${esc(step.id)}">
        <div class="rm-step-head">
          <label class="rm-check" title="Marquer comme fait">
            <input type="checkbox" data-rm-toggle="${esc(step.id)}" ${step.done ? 'checked' : ''} aria-label="Étape faite : ${esc(step.title)}" />
          </label>
          <button type="button" class="rm-step-title" data-rm-expand="${esc(step.id)}" aria-expanded="${open ? 'true' : 'false'}">
            <span>${esc(step.title)}</span>
            <span class="rm-kind rm-kind-${esc(step.kind)}">${esc(KIND_LABEL[step.kind] || '')}</span>
          </button>
          ${dueChip(step, today)}
        </div>
        <div class="rm-step-body" ${open ? '' : 'hidden'}>
          <p class="rm-why">${esc(step.why)}</p>
          ${step.actions && step.actions.length ? `<ol class="rm-list rm-actions">${step.actions.map((a) => `<li>${esc(a)}</li>`).join('')}</ol>` : ''}
          ${step.proof ? `<p class="rm-proof"><strong>Preuve que c’est fait :</strong> ${esc(step.proof)}</p>` : ''}
          ${step.pitfalls && step.pitfalls.length ? `<div class="rm-pitfalls"><strong>Piège à éviter</strong>${list(step.pitfalls)}</div>` : ''}
          ${links ? `<div class="rm-links">${links}</div>` : ''}
          <label class="rm-note-label">Vos notes
            <textarea class="rm-note" data-rm-note="${esc(step.id)}" rows="2" maxlength="4000" placeholder="Taux obtenu, contact, date de rendez-vous…">${esc(step.note)}</textarea>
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
          <th scope="row">${esc(r.long)} ${role}</th>
          <td>${r.eligible ? esc(fmtEur(r.maxPrice)) + (r.maxPriceTva55 && r.maxPriceTva55 > r.maxPrice ? `<br><small>${esc(fmtEur(r.maxPriceTva55))} à TVA 5,5 %</small>` : '') : `<span class="rm-muted">Non finançable</span>${r.reason ? `<br><small>${esc(r.reason)}</small>` : ''}`}</td>
          <td>${r.eligible ? esc(fmtEur(r.ptz)) : '—'}</td>
          <td>${r.eligible ? esc(fmtEur(r.actionLogement)) : '—'}</td>
          <td>${r.eligible ? esc(fmtEur(r.monthly)) + (r.brsFee ? `<br><small>+ ${esc(fmtEur(r.brsFee))} de redevance</small>` : '') : '—'}</td>
          <td>${r.medianM2Top10 != null ? esc(fmtM2(r.medianM2Top10)) : '—'}</td>
          <td>${esc(String(r.accessibleCount))}</td>
        </tr>`;
      })
      .join('');

    const keyDates = model.keyDates
      .map(
        (d) => `<li class="rm-date rm-date-${esc(d.kind)}">
          <span class="rm-date-when">${esc(fmtDate(d.date, { short: true }))}</span>
          <span class="rm-date-what"><strong>${esc(d.label)}</strong><small>${esc(d.detail)}</small></span>
        </li>`
      )
      .join('');

    const phases = model.phases
      .map((ph) => {
        const done = ph.steps.filter((s) => s.done).length;
        return `<section class="rm-phase" data-rm-phase="${esc(ph.id)}">
          <header class="rm-phase-head">
            <div>
              <h3>${esc(ph.title)}</h3>
              <p>${esc(ph.goal)}</p>
            </div>
            <div class="rm-phase-meta">
              <span class="rm-phase-window">${esc(fmtDate(ph.window.start, { short: true }))} → ${esc(fmtDate(ph.window.end, { short: true }))}</span>
              <span class="rm-phase-count">${done}/${ph.steps.length}</span>
            </div>
          </header>
          ${ph.steps.map((s) => renderStep(s, model.today, openIds)).join('')}
        </section>`;
      })
      .join('');

    const bold = model.boldMoves
      .map(
        (b) => `<article class="rm-bold">
          <h4>${esc(b.title)}</h4>
          <p>${esc(b.pitch)}</p>
          <p class="rm-bold-risk"><strong>Risque :</strong> ${esc(b.risk)}</p>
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
              <input type="date" id="rm-target-date" value="${esc(model.target)}" min="${esc(model.today)}" max="2035-12-31" />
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
              ? `<h3>${esc(next.title)}</h3>
                 <p class="rm-muted">${esc(next.phaseTitle)} · ${next.due ? `à faire avant le ${esc(fmtDate(next.due))}` : esc(next.dueLabel || '')}</p>
                 <p>${esc(next.why)}</p>
                 <button type="button" class="btn btn-primary btn-sm" data-rm-jump="${esc(next.id)}">Ouvrir l’étape</button>`
              : '<h3>Tout est fait.</h3><p>Félicitations, et bienvenue chez vous.</p>'
          }
        </div>
      </div>

      ${model.warnings.length ? `<div class="rm-warnings" role="alert">${model.warnings.map((w) => `<p>${esc(w)}</p>`).join('')}</div>` : ''}

      <section class="panel rm-strategy">
        <div class="panel-head">
          <div>
            <h2>Votre stratégie : ${esc(R.long)}${P ? ` + en parallèle ${esc(P.label)}` : ''}</h2>
            <p class="panel-sub">${esc(model.routeReason)}</p>
          </div>
        </div>
        <div class="rm-money">
          <div class="stat-box"><span>Apport mobilisable</span><strong>${esc(fmtEur(m.apport))}</strong></div>
          <div class="stat-box"><span>Matelas conservé</span><strong>${esc(fmtEur(m.cushion))}</strong></div>
          <div class="stat-box"><span>Logement aujourd’hui</span><strong>${esc(fmtEur(m.housingNow))}/mois</strong></div>
          <div class="stat-box"><span>Logement après achat</span><strong>${esc(fmtEur(m.housingAfter))}/mois</strong></div>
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
            <ul class="rm-list rm-guardrails">${model.guardrails.map((g) => `<li>${esc(g)}</li>`).join('')}</ul>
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
    constants: { PTZ_OFFER_DEADLINE, ECO_PTZ_OFFER_DEADLINE, M15_SUD_OPENING, DEFAULT_LEAD_DAYS },
    utils: { addDays, daysBetween, parseIso, isoDate, totalInterest, nextQuarterStart, median, fmtEur, minIso },
  };
  root.MaxenceRoadmap = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
