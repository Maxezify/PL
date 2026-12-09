/*
 * Plafonds de prix de l'onglet Recherche, formule par formule.
 *
 * Chaque formule d'achat a sa propre enveloppe La Banque Postale (frais de notaire, PTZ, TVA, redevance BRS,
 * plafonds de ressources), donc son propre prix maximum. Ce module, sans dépendance, transforme les enveloppes
 * calculées par le serveur (`/api/bootstrap` → `envelopes`) en plafonds de recherche :
 *  - plafond d'une formule = son enveloppe (`max_purchase_price`) × (1 + marge de négociation), arrondi à l'euro
 *    comme l'affichage : avec 0 %, le plafond est exactement l'enveloppe ;
 *  - formule non éligible (plafond de ressources dépassé, prêt au-delà du taux d'usure, capacité nulle) : plafond 0
 *    et formule exclue. Jamais de repli sur le plafond d'une autre formule (la v0.8.1 reprenait le plafond VEFA
 *    quand ni la TVA 5,5 % ni le BRS n'étaient éligibles, et mélangeait TVA 5,5 % et BRS dans un même plafond) ;
 *  - un groupe (« Tout le neuf », « Tous ») ne garde que ses formules éligibles. Un lien de portail ne portant qu'un
 *    prix maximum, il prend le plus haut d'entre eux ; la collecte assistée compare ensuite chaque bien au plafond
 *    de SA formule (`price_caps`, contrôlé par l'extension).
 *
 * Testé par scripts/tests/search.test.mjs.
 */
(function (root) {
  'use strict';

  const SEARCH_FORMULAS = {
    ancien_primo: { label: 'Ancien primo-accédant', short: 'Ancien', mode: 'ancien' },
    neuf_vefa: { label: 'Neuf VEFA + PTZ (TVA 20 %)', short: 'VEFA + PTZ', mode: 'neuf_vefa' },
    neuf_tva55: { label: 'Neuf TVA 5,5 % (quartier prioritaire)', short: 'TVA 5,5 %', mode: 'neuf_tva55' },
    neuf_brs: { label: 'Bail réel solidaire (BRS)', short: 'BRS', mode: 'neuf_brs' },
  };
  const FORMULA_KINDS = Object.keys(SEARCH_FORMULAS);
  const NEUF_KINDS = ['neuf_vefa', 'neuf_tva55', 'neuf_brs'];
  const SEARCH_MODES = {
    all: { kinds: ['ancien_primo', ...NEUF_KINDS], buyType: 'all', label: 'Tous (Ancien + Neuf)' },
    ancien: { kinds: ['ancien_primo'], buyType: 'ancien', label: 'Ancien primo-accédant' },
    neuf: { kinds: NEUF_KINDS, buyType: 'neuf', label: 'Tout le neuf (VEFA, TVA 5,5 %, BRS)' },
    neuf_vefa: { kinds: ['neuf_vefa'], buyType: 'neuf_vefa', label: SEARCH_FORMULAS.neuf_vefa.label },
    neuf_tva55: { kinds: ['neuf_tva55'], buyType: 'neuf_tva55', label: SEARCH_FORMULAS.neuf_tva55.label },
    neuf_brs: { kinds: ['neuf_brs'], buyType: 'neuf_brs', label: SEARCH_FORMULAS.neuf_brs.label },
  };

  /** Mode de recherche portant sur des biens neufs (une formule ou tout le neuf). */
  function isNeufSearchMode(mode) {
    return mode === 'neuf' || NEUF_KINDS.includes(mode);
  }

  /** Formules couvertes par un type de collecte (`buy_type` envoyé au serveur). */
  function kindsForBuyType(buyType) {
    if (buyType === 'ancien') return ['ancien_primo'];
    if (buyType === 'neuf') return [...NEUF_KINDS];
    if (NEUF_KINDS.includes(buyType)) return [buyType];
    return [...FORMULA_KINDS];
  }

  function bestByCeiling(list) {
    return list.reduce((best, f) => (!best || f.ceiling > best.ceiling ? f : best), null);
  }

  /**
   * @param envelopes enveloppes LBP du serveur (kind, eligible, ineligibility_reason, max_purchase_price, …)
   * @param mode      all | ancien | neuf | neuf_vefa | neuf_tva55 | neuf_brs (inconnu → all)
   * @param negoPct   marge de négociation en % (négative ou invalide → 0)
   */
  function computeSearchBudget(envelopes, mode, negoPct) {
    const modeKey = Object.prototype.hasOwnProperty.call(SEARCH_MODES, mode) ? mode : 'all';
    const def = SEARCH_MODES[modeKey];
    const envs = Array.isArray(envelopes) ? envelopes : [];
    const rawNego = Number(negoPct);
    const nego = Number.isFinite(rawNego) && rawNego > 0 ? rawNego : 0;
    const factor = 1 + nego / 100;

    const formulas = {};
    for (const kind of FORMULA_KINDS) {
      const env = envs.find((e) => e && e.kind === kind) || null;
      const theoretical = env ? Number(env.max_purchase_price || 0) : 0;
      let reason = null;
      if (!env) reason = 'Enveloppe indisponible : profil non calculé.';
      else if (!env.eligible) reason = env.ineligibility_reason || 'Formule non éligible avec votre profil.';
      else if (!(Number.isFinite(theoretical) && theoretical > 0)) reason = "Capacité d'achat nulle avec votre profil actuel.";
      const eligible = reason === null;
      formulas[kind] = {
        kind,
        ...SEARCH_FORMULAS[kind],
        env,
        eligible,
        reason,
        // Éligible mais à confirmer (ex. RFR N-2 non renseigné pour la TVA 5,5 % ou le BRS)
        caveat: eligible && env.ineligibility_reason ? env.ineligibility_reason : null,
        base: eligible ? theoretical : 0,
        ceiling: eligible ? Math.round(theoretical * factor) : 0,
      };
    }

    const targeted = def.kinds.map((k) => formulas[k]);
    const included = targeted.filter((f) => f.eligible);
    const excluded = targeted.filter((f) => !f.eligible);
    const top = bestByCeiling(included);
    const topNeuf = bestByCeiling(included.filter((f) => f.kind !== 'ancien_primo'));
    const priceCaps = {};
    for (const f of targeted) priceCaps[f.kind] = f.ceiling;

    let blockedReason = null;
    if (!included.length) {
      blockedReason =
        targeted.length === 1
          ? `${targeted[0].label} : ${targeted[0].reason}`
          : `Aucune formule de « ${def.label} » n'est finançable avec votre profil — ${targeted
              .map((f) => `${f.short} : ${f.reason}`)
              .join(' · ')}`;
    }

    return {
      mode: modeKey,
      modeLabel: def.label,
      buyType: def.buyType,
      negoPct: nego,
      formulas,
      targeted,
      included,
      excluded,
      priceCaps,
      blocked: included.length === 0,
      blockedReason,
      // Lien de portail mixte : plus haut plafond éligible de la recherche
      basePrice: top ? top.base : 0,
      maxPrice: top ? top.ceiling : 0,
      envelopeLabel: top ? top.label : def.label,
      // Lien de portail ancien : toujours le plafond Ancien (0 s'il n'est pas finançable)
      ancienMaxPrice: formulas.ancien_primo.ceiling,
      // Lien de portail neuf : plus haut plafond neuf éligible de la recherche
      neufMaxPrice: topNeuf ? topNeuf.ceiling : 0,
      neufBasePrice: topNeuf ? topNeuf.base : 0,
      neufLabel: topNeuf ? topNeuf.label : '',
    };
  }

  /**
   * Plafonds envoyés à la collecte pour un type de collecte : une entrée par formule couverte (0 = formule non
   * éligible, ses biens sont écartés), quelle que soit la recherche affichée.
   */
  function crawlPriceCaps(budget, buyType) {
    const caps = {};
    for (const kind of kindsForBuyType(buyType)) caps[kind] = budget.formulas[kind].ceiling;
    return caps;
  }

  /** Identifiant de localité Logic-Immo : « <nombre>_<niveau> » (35401_2 = Villiers-sur-Marne, 348_99 = Saint-Maur). */
  const LOGIC_IMMO_LOCALITY = /^\d+_\d+$/;

  /** Nombre maximum de localités dans une recherche Logic-Immo Neuf (limite du site). */
  const LOGIC_IMMO_MAX_LOCALITIES = 10;

  /**
   * Recherche Logic-Immo Neuf au format relevé sur le site :
   * neuf.logic-immo.com/recherche?localites=<id>,<id>…&tdb=appartement-maison&budget=0-<prix max>&nbRooms=2
   * &order=selection. Jusqu'à 10 localités séparées par des virgules ; nbRooms=2 = filtre « 2 pièces » (T2).
   * Le portail n'a pas de filtre par formule : la formule et son plafond sont vérifiés programme par programme.
   * Aucun lien (null) si un identifiant est malformé, s'il n'y en a aucun ou s'il y en a plus de 10 : jamais une
   * recherche sur toute la France, un paramètre injecté ni une localité ignorée en silence par le site.
   */
  function buildLogicImmoNeufUrl(localityIds, maxPrice) {
    const raw = Array.isArray(localityIds) ? localityIds : [localityIds];
    const ids = [];
    for (const value of raw) {
      const id = String(value == null ? '' : value).trim();
      if (!LOGIC_IMMO_LOCALITY.test(id)) return null;
      if (!ids.includes(id)) ids.push(id);
    }
    if (!ids.length || ids.length > LOGIC_IMMO_MAX_LOCALITIES) return null;
    const params = [`localites=${ids.join(',')}`, 'tdb=appartement-maison'];
    const max = Math.round(Number(maxPrice));
    if (Number.isFinite(max) && max > 0) params.push(`budget=0-${max}`);
    params.push('nbRooms=2', 'order=selection');
    return `https://neuf.logic-immo.com/recherche?${params.join('&')}`;
  }

  /** Localités découpées en recherches de 10 au plus, dans l'ordre (10, 10, …, reste). */
  function chunkLogicImmoLocalities(localities, size = LOGIC_IMMO_MAX_LOCALITIES) {
    const step = Math.max(1, Math.min(LOGIC_IMMO_MAX_LOCALITIES, Math.floor(Number(size)) || LOGIC_IMMO_MAX_LOCALITIES));
    const list = Array.isArray(localities) ? localities : [];
    const out = [];
    for (let i = 0; i < list.length; i += step) out.push(list.slice(i, i + step));
    return out;
  }

  /** Localités Logic-Immo Neuf de gares, sans doublon ni identifiant invalide, dans l'ordre des gares. */
  function logicImmoLocalitiesOf(stations) {
    const out = [];
    const seen = new Set();
    for (const st of stations || []) {
      for (const loc of (st && st.logic_immo_localities) || []) {
        const id = String((loc && loc.id) || '').trim();
        if (!LOGIC_IMMO_LOCALITY.test(id) || seen.has(id)) continue;
        seen.add(id);
        out.push({ id, commune: String(loc.commune || '') });
      }
    }
    return out;
  }

  const api = {
    SEARCH_FORMULAS,
    SEARCH_MODES,
    NEUF_KINDS,
    isNeufSearchMode,
    kindsForBuyType,
    computeSearchBudget,
    crawlPriceCaps,
    LOGIC_IMMO_MAX_LOCALITIES,
    buildLogicImmoNeufUrl,
    chunkLogicImmoLocalities,
    logicImmoLocalitiesOf,
  };
  root.MaxenceSearch = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
