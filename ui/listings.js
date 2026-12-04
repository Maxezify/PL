/*
 * Onglet « Annonces » : classement des annonces capturées par formule d'achat (BRS ou non, puis chaque formule)
 * et disponibilité sous le plafond de chaque formule.
 *
 * Le plafond d'une formule est celui de l'onglet Rechercher (`MaxenceSearch.computeSearchBudget`) : l'enveloppe La
 * Banque Postale de la formule, et l'enveloppe + la marge de négociation choisie. Une annonce est toujours comparée
 * au plafond de SA formule (un BRS au plafond BRS, jamais au plafond VEFA). Un programme neuf dont les lots T2 ont été
 * capturés compte chaque lot : il est « sous le plafond » dès qu'un de ses lots l'est.
 *
 * « Finançable » reprend le verdict du moteur Rust pour l'annonce ou l'un de ses lots (plan complet : taux
 * d'endettement, reste à vivre, usure, plafonds de ressources), plus strict que la seule comparaison de prix.
 *
 * Testé par scripts/tests/listings.test.mjs.
 */
(function (root) {
  'use strict';

  const KIND_BY_PROPERTY_TYPE = {
    ancien: 'ancien_primo',
    neuf_vefa: 'neuf_vefa',
    neuf_tva55: 'neuf_tva55',
    neuf_brs: 'neuf_brs',
  };
  const ALL_KINDS = ['ancien_primo', 'neuf_vefa', 'neuf_tva55', 'neuf_brs'];

  /** Filtres de formule de l'onglet Annonces (clé = `data-formula` des pastilles). */
  const LISTING_FORMULA_FILTERS = {
    all: { label: 'Toutes formules', kinds: ALL_KINDS },
    brs: { label: 'BRS', kinds: ['neuf_brs'] },
    hors_brs: { label: 'Hors BRS', kinds: ['ancien_primo', 'neuf_vefa', 'neuf_tva55'] },
    neuf_vefa: { label: 'Neuf VEFA', kinds: ['neuf_vefa'] },
    neuf_tva55: { label: 'Neuf TVA 5,5 %', kinds: ['neuf_tva55'] },
    ancien: { label: 'Ancien', kinds: ['ancien_primo'] },
  };

  /** Ordre des cartes de synthèse : le BRS d'abord, puis les autres formules neuves, puis l'ancien. */
  const SUMMARY_ORDER = ['neuf_brs', 'neuf_vefa', 'neuf_tva55', 'ancien_primo'];

  /** Statuts exclus des comptes de disponibilité (biens écartés par l'utilisateur). */
  const UNAVAILABLE_STATUSES = ['ecarte'];

  function kindForPropertyType(propertyType) {
    return KIND_BY_PROPERTY_TYPE[propertyType] || 'ancien_primo';
  }

  function positive(v) {
    const n = Number(v);
    return Number.isFinite(n) && n > 0 ? n : null;
  }

  /** Lots valides d'une annonce (prix > 0). */
  function listingLots(listing) {
    const lots = Array.isArray(listing && listing.lots) ? listing.lots : [];
    return lots.filter((l) => l && positive(l.price) != null);
  }

  /** Prix proposés par une annonce : chaque lot T2 capturé, sinon le prix de l'annonce. */
  function offerPrices(listing) {
    const lots = listingLots(listing);
    if (lots.length) return lots.map((l) => positive(l.price));
    const p = positive(listing && listing.price);
    return p != null ? [p] : [];
  }

  /**
   * Position d'une annonce face au plafond de sa formule.
   * level :
   *  - 'ineligible'     : formule non éligible avec le profil (plafond 0) ;
   *  - 'under_envelope' : au moins une offre ≤ l'enveloppe LBP de la formule ;
   *  - 'nego'           : au-delà de l'enveloppe mais ≤ l'enveloppe + la marge de négociation ;
   *  - 'over'           : toutes les offres au-delà ;
   *  - 'unknown'        : prix inconnu.
   */
  function assessListing(listing, budget) {
    const kind = kindForPropertyType(listing && listing.property_type);
    const formula = (budget && budget.formulas && budget.formulas[kind]) || null;
    const eligible = Boolean(formula && formula.eligible);
    const base = eligible ? Number(formula.base) || 0 : 0;
    const ceiling = eligible ? Number(formula.ceiling) || 0 : 0;
    const prices = offerPrices(listing);
    const lots = listingLots(listing);
    const minPrice = prices.length ? Math.min(...prices) : null;
    const offersUnderEnvelope = base > 0 ? prices.filter((p) => p <= base).length : 0;
    const offersUnderCeiling = ceiling > 0 ? prices.filter((p) => p <= ceiling).length : 0;
    let level;
    if (!eligible) level = 'ineligible';
    else if (minPrice == null) level = 'unknown';
    else if (offersUnderEnvelope > 0) level = 'under_envelope';
    else if (offersUnderCeiling > 0) level = 'nego';
    else level = 'over';
    const financeableLots = lots.filter((l) => l.financing && l.financing.financeable).length;
    const listingFinanceable = Boolean(listing && listing.financing && listing.financing.financeable);
    return {
      kind,
      label: formula ? formula.label : kind,
      short: formula ? formula.short : kind,
      eligible,
      reason: formula ? formula.reason : null,
      base,
      ceiling,
      level,
      minPrice,
      offers: prices.length,
      offersUnderEnvelope,
      offersUnderCeiling,
      hasLots: lots.length > 0,
      financeableLots,
      financeable: listingFinanceable || financeableLots > 0,
    };
  }

  function isUnderCeiling(assessment) {
    return assessment.level === 'under_envelope' || assessment.level === 'nego';
  }

  function matchesFormulaFilter(listing, filterKey) {
    const def = LISTING_FORMULA_FILTERS[filterKey] || LISTING_FORMULA_FILTERS.all;
    return def.kinds.includes(kindForPropertyType(listing && listing.property_type));
  }

  /**
   * Synthèse par formule (annonces non écartées) : nombre d'annonces, sous l'enveloppe, sous le plafond (avec la
   * marge de négociation), finançables d'après le moteur, et l'offre la moins chère sous le plafond.
   */
  function summarizeByFormula(listings, budget) {
    const list = (Array.isArray(listings) ? listings : []).filter(
      (l) => l && !UNAVAILABLE_STATUSES.includes(l.status)
    );
    const out = {};
    for (const kind of SUMMARY_ORDER) {
      const f = (budget && budget.formulas && budget.formulas[kind]) || null;
      out[kind] = {
        kind,
        label: f ? f.label : kind,
        short: f ? f.short : kind,
        eligible: Boolean(f && f.eligible),
        reason: f ? f.reason : null,
        caveat: f ? f.caveat : null,
        base: f && f.eligible ? Number(f.base) || 0 : 0,
        ceiling: f && f.eligible ? Number(f.ceiling) || 0 : 0,
        total: 0,
        underEnvelope: 0,
        underCeiling: 0,
        financeable: 0,
        lotsUnderCeiling: 0,
        cheapestUnderCeiling: null,
      };
    }
    for (const l of list) {
      const a = assessListing(l, budget);
      const s = out[a.kind];
      s.total += 1;
      if (a.level === 'under_envelope') s.underEnvelope += 1;
      if (isUnderCeiling(a)) {
        s.underCeiling += 1;
        if (a.hasLots) s.lotsUnderCeiling += a.offersUnderCeiling;
        const cheapest = Math.min(...offerPrices(l));
        if (!s.cheapestUnderCeiling || cheapest < s.cheapestUnderCeiling.price) {
          s.cheapestUnderCeiling = { id: l.id, price: cheapest, title: l.title || '' };
        }
      }
      if (a.financeable) s.financeable += 1;
    }
    const pick = (kinds) =>
      kinds.reduce(
        (acc, k) => ({
          total: acc.total + out[k].total,
          underCeiling: acc.underCeiling + out[k].underCeiling,
          financeable: acc.financeable + out[k].financeable,
        }),
        { total: 0, underCeiling: 0, financeable: 0 }
      );
    return {
      formulas: out,
      order: SUMMARY_ORDER.slice(),
      brs: pick(['neuf_brs']),
      horsBrs: pick(['ancien_primo', 'neuf_vefa', 'neuf_tva55']),
      excludedStatuses: UNAVAILABLE_STATUSES.slice(),
    };
  }

  /**
   * Baisse de prix réelle : un même portail affiche un prix plus bas qu'à sa première observation. Une fiche réunie
   * depuis deux portails (autre agence, autre lot moins cher du même programme) n'est pas une baisse.
   */
  function hasPriceDrop(listing) {
    const history = Array.isArray(listing && listing.price_history) ? listing.price_history : [];
    const bySource = new Map();
    for (const entry of history) {
      const price = positive(entry && entry.price);
      if (price == null) continue;
      const key = String((entry && entry.source) || '').trim().toLowerCase();
      if (!bySource.has(key)) bySource.set(key, []);
      bySource.get(key).push(price);
    }
    for (const prices of bySource.values()) {
      if (prices.length > 1 && prices[prices.length - 1] < prices[0]) return true;
    }
    return false;
  }

  /** Lot par lot : prix au m² et position face au plafond de la formule de l'annonce. */
  function describeLots(listing, budget) {
    const a = assessListing(listing, budget);
    return listingLots(listing).map((lot) => {
      const price = positive(lot.price);
      const surface = positive(lot.surface_m2);
      let level = 'over';
      if (!a.eligible) level = 'ineligible';
      else if (a.base > 0 && price <= a.base) level = 'under_envelope';
      else if (a.ceiling > 0 && price <= a.ceiling) level = 'nego';
      return {
        reference: lot.reference || null,
        rooms: lot.rooms == null ? null : lot.rooms,
        floor: lot.floor || null,
        price,
        surface_m2: surface,
        price_per_m2: price != null && surface != null ? Math.round(price / surface) : null,
        level,
        financing: lot.financing || null,
        // Portail où le lot a été vu (fiches réunies depuis plusieurs portails) ; null pour les lots d'avant la v0.8.4.
        source_portal: lot.source_portal || null,
      };
    });
  }

  const api = {
    LISTING_FORMULA_FILTERS,
    SUMMARY_ORDER,
    UNAVAILABLE_STATUSES,
    kindForPropertyType,
    offerPrices,
    assessListing,
    isUnderCeiling,
    matchesFormulaFilter,
    summarizeByFormula,
    describeLots,
    hasPriceDrop,
  };
  root.MaxenceListings = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
