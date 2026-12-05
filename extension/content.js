(() => {
  if (typeof window !== 'undefined') {
    if (window.__MAXENCE_IMMO_CONTENT_LOADED__) return;
    window.__MAXENCE_IMMO_CONTENT_LOADED__ = true;
  }

  if (typeof window !== 'undefined' && (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost')) {
    if (window.location.pathname === '/crawl-launch') {
      const jobId = new URLSearchParams(window.location.search).get('job');
      const tokenEl = document.querySelector('[data-maxence-local-token]');
      const localToken = tokenEl?.getAttribute('data-maxence-local-token') || '';
      if (jobId) {
        chrome.runtime.sendMessage(
          {
            type: 'START_CRAWL_JOB',
            jobId,
            endpoint: window.location.origin,
            localToken,
          },
          (resp) => {
            void chrome.runtime.lastError;
            // Refus de l'application (ex. extension à recharger) : le motif remplace le message d'attente
            if (resp && resp.ok === false && resp.error) {
              const msgEl = document.getElementById('status-msg');
              if (msgEl) msgEl.textContent = resp.error;
              const fb = document.getElementById('fallback-box');
              if (fb) fb.style.display = 'block';
            }
          }
        );
      }
    }
    return;
  }

  let enabled = false;
  let lastCapturedKey = null;
  let timer = null;
  let retryTimer = null;

  const KNOWN_PORTALS = [
    { host: 'selogerneuf.com', name: 'SeLoger Neuf' },
    { host: 'seloger.com', name: 'SeLoger' },
    { host: 'bienici.com', name: "Bien'ici" },
    { host: 'leboncoin.fr', name: 'Leboncoin' },
    { host: 'pap.fr', name: 'PAP' },
    { host: 'orpi.com', name: 'Orpi' },
    { host: 'laforet.com', name: 'Laforêt' },
    { host: 'century21.fr', name: 'Century 21' },
    { host: 'guy-hoquet.com', name: 'Guy Hoquet' },
    { host: 'foncia.com', name: 'Foncia' },
    { host: 'nexity.fr', name: 'Nexity' },
    { host: 'neuf.logic-immo.com', name: 'Logic-Immo Neuf' },
    { host: 'logic-immo.com', name: 'Logic-Immo' },
    { host: 'immobilier.notaires.fr', name: 'Notaires de France' },
    { host: 'moteurimmo.fr', name: 'MoteurImmo' },
    { host: 'bouygues-immobilier.com', name: 'Bouygues Immobilier' },
    { host: 'kaufmanbroad.fr', name: 'Kaufman & Broad' },
    { host: 'cogedim.com', name: 'Cogedim' },
    { host: 'vinci-immobilier.com', name: 'Vinci Immobilier' },
    { host: 'eiffage-immobilier.fr', name: 'Eiffage Immobilier' },
    { host: 'icade-immobilier.com', name: 'Icade Immobilier' },
    { host: 'coopfonciere.com', name: 'Coop Foncière (BRS)' },
    { host: 'immobilier.lefigaro.fr', name: 'Figaro Immobilier' },
  ];

  // Correspondance stricte : le domaine exact ou l'un de ses sous-domaines (« evilpap.fr » ou
  // « pap.fr.exemple.com » ne sont PAS le portail pap.fr).
  function hostMatches(hostname, portalHost) {
    const h = String(hostname || '').toLowerCase().replace(/\.$/, '');
    return h === portalHost || h.endsWith(`.${portalHost}`);
  }

  // Table de référence des communes cibles Est & Sud-Est parisien (nettoyage fiable)
  const POSTAL_TO_COMMUNE = {
    '75011': 'Paris 11e',
    '75012': 'Paris 12e',
    '75013': 'Paris 13e',
    '75019': 'Paris 19e',
    '75020': 'Paris 20e',
    '93100': 'Montreuil',
    '93110': 'Rosny-sous-Bois',
    '93130': 'Noisy-le-Sec',
    '93160': 'Noisy-le-Grand',
    '93170': 'Bagnolet',
    '93230': 'Romainville',
    '93260': 'Les Lilas',
    '93330': 'Neuilly-sur-Marne',
    '93360': 'Neuilly-Plaisance',
    '93460': 'Gournay-sur-Marne',
    '94000': 'Créteil',
    '94100': 'Saint-Maur-des-Fossés',
    '94120': 'Fontenay-sous-Bois',
    '94130': 'Nogent-sur-Marne',
    '94140': 'Alfortville',
    '94160': 'Saint-Mandé',
    '94170': 'Le Perreux-sur-Marne',
    '94210': 'Saint-Maur-des-Fossés',
    '94220': 'Charenton-le-Pont',
    '94300': 'Vincennes',
    '94340': 'Joinville-le-Pont',
    '94350': 'Villiers-sur-Marne',
    '94360': 'Bry-sur-Marne',
    '94370': 'Sucy-en-Brie',
    '94380': 'Bonneuil-sur-Marne',
    '94400': 'Vitry-sur-Seine',
    '94410': 'Saint-Maurice',
    '94420': 'Le Plessis-Trévise',
    '94430': 'Chennevières-sur-Marne',
    '94470': 'Boissy-Saint-Léger',
    '94490': 'Ormesson-sur-Marne',
    '94500': 'Champigny-sur-Marne',
    '94700': 'Maisons-Alfort',
    '94150': 'Rungis',
    '94200': 'Ivry-sur-Seine',
    '94240': "L'Haÿ-les-Roses",
    '94250': 'Gentilly',
    '94270': 'Le Kremlin-Bicêtre',
    '94310': 'Orly',
    '94320': 'Thiais',
    '94550': 'Chevilly-Larue',
    '94600': 'Choisy-le-Roi',
    '94800': 'Villejuif',
    '77184': 'Émerainville',
    '77185': 'Lognes',
    '77186': 'Noisiel',
    '77200': 'Torcy',
    '77420': 'Champs-sur-Marne',
    '77500': 'Chelles',
    '77600': 'Bussy-Saint-Georges',
    '77700': 'Serris',
  };

  function detectPortalName() {
    const h = window.location.hostname.toLowerCase();
    const match = KNOWN_PORTALS.find((p) => hostMatches(h, p.host));
    return match ? match.name : h.replace(/^www\./, '');
  }

  function isKnownPortalHost(hostname = typeof window !== 'undefined' ? window.location.hostname : '') {
    const h = String(hostname || '').toLowerCase();
    return KNOWN_PORTALS.some((p) => hostMatches(h, p.host));
  }

  function escHtml(raw) {
    return String(raw ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  /** Chemin d'une fiche programme Logic-Immo Neuf (identifiant numérique ou UUID en fin de chemin). */
  function isLogicImmoNeufProgramPath(path) {
    return /^\/programme-immobilier-[a-z0-9-]+-\d{5}-(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/.test(
      String(path || '').toLowerCase()
    );
  }

  function canonicalizeListingUrl(rawUrl) {
    try {
      const u = new URL(rawUrl);
      const host = u.hostname.toLowerCase();
      u.hash = '';
      if (
        (host.includes('seloger.com') && /\/annonces?\//i.test(u.pathname)) ||
        (host.includes('leboncoin.fr') && /\/ad\//i.test(u.pathname)) ||
        // Logic-Immo Neuf : l'identifiant du programme est dans le chemin
        (hostMatches(host, 'neuf.logic-immo.com') && isLogicImmoNeufProgramPath(u.pathname.toLowerCase()))
      ) {
        u.search = '';
        return u.toString();
      }
      if (host.includes('selogerneuf.com') || host.includes('bienici.com') || host.includes('leboncoin.fr')) {
        for (const k of [...u.searchParams.keys()]) {
          if (/^(utm_|fbclid|gclid|serp_view|search|ln|m|xtor|at_)/i.test(k)) {
            u.searchParams.delete(k);
          }
        }
        return u.toString();
      }
      return u.toString();
    } catch (_) {
      return rawUrl;
    }
  }

  function isValidFrenchPostalCode(code) {
    if (!/^\d{5}$/.test(String(code || ''))) return false;
    const n = parseInt(code, 10);
    return (n >= 1000 && n <= 95999) || (n >= 97100 && n <= 97699);
  }

  function isJunkCommune(name) {
    const s = String(name || '').trim();
    if (!s || s.length < 2 || s.length > 48) return true;
    if (/\d|€|m²|\//.test(s)) return true;
    const low = s.toLowerCase();
    const blocked = [
      'appartement',
      'maison',
      'studio',
      'vente',
      'achat',
      'à vendre',
      'a vendre',
      'première occupation',
      'premiere occupation',
      'île-de-france',
      'ile-de-france',
      'france',
      'neuf',
      'ancien',
      'programme',
      'résidence',
      'residence',
      'pièce',
      'piece',
      'chambre',
      'étage',
      'etage',
      'balcon',
      'terrasse',
      'parking',
      'seloger',
      'leboncoin',
      'bienici',
      'annonce',
      'nouveauté',
      'nouveaute',
      'exclusivité',
      'exclusivite',
      'coup de coeur',
      'à partir de',
      'a partir de',
    ];
    return blocked.some((b) => low === b || low.includes(b));
  }

  function prettifyCommuneSlug(slug) {
    const clean = String(slug || '')
      .trim()
      .toLowerCase()
      .replace(/^paris-(\d+)(?:er|e|eme|ème)?$/, (_, arr) => `paris ${arr}e`);
    const smallWords = new Set(['de', 'du', 'des', 'le', 'la', 'les', 'sur', 'sous', 'en', 'aux', 'et']);
    return clean
      .split(/[\s\-]+/)
      .filter(Boolean)
      .map((w, idx) => (idx > 0 && smallWords.has(w) ? w : w.charAt(0).toUpperCase() + w.slice(1)))
      .join('-')
      .replace(/^Paris-(\d+e)$/i, 'Paris $1')
      // « le-perreux-sur-marne » → « Le Perreux-sur-Marne », « l-hay-les-roses » → « L'Hay-les-Roses »
      .replace(/^(Le|La|Les)-(?=[A-Z])/, '$1 ')
      .replace(/^L-(?=[A-Z])/, "L'");
  }

  function extractLocationFromUrl(rawUrl) {
    try {
      const path = decodeURIComponent(new URL(rawUrl).pathname).toLowerCase();
      // Ex: /annonce/achat/ile-de-france/seine-saint-denis-93/noisy-le-sec-93130/26X2U84VAQT3
      // ou /recherche/achat/fontenay-sous-bois-94120/...
      const m = path.match(/\/([a-zà-ÿ0-9\-]+)-(750\d{2}|9[1-5]\d{3}|77\d{3}|78\d{3}|[0-8]\d{4})(?:\/|$|\.htm)/i);
      if (m && isValidFrenchPostalCode(m[2])) {
        const postal_code = m[2];
        const commune = POSTAL_TO_COMMUNE[postal_code] || prettifyCommuneSlug(m[1]);
        return { postal_code, commune };
      }
    } catch (_) {}
    return { postal_code: '', commune: '' };
  }

  function parseJsonLd() {
    const scripts = Array.from(document.querySelectorAll('script[type="application/ld+json"]'));
    const objects = [];
    for (const s of scripts) {
      try {
        const parsed = JSON.parse(s.textContent || '');
        if (Array.isArray(parsed)) objects.push(...parsed);
        else if (parsed && Array.isArray(parsed['@graph'])) objects.push(...parsed['@graph']);
        else if (parsed) objects.push(parsed);
      } catch (_) {}
    }
    return objects;
  }

  function emptyStructuredResult() {
    return {
      title: '',
      price: null,
      surface_m2: null,
      rooms: null,
      bedrooms: null,
      postal_code: '',
      commune: '',
      district: '',
      raw_address: null,
      coord: null,
      coord_is_exact: false,
      dpe_letter: null,
      dpe_kwh: null,
      ges_letter: null,
      ges_kg: null,
      dpe_number: null,
      is_new: false,
      is_brs: false,
      is_tva55: false,
      delivery_text: '',
      delivery_date: null,
      construction_stage: null,
      eligibility_tags: [],
      program_name: null,
      no_t2_available: false,
      floor: null,
      construction_year: null,
      heating_mode: null,
      heating_energy: null,
      heating_type: null,
      property_condition: null,
      monthly_copro_charges: null,
      annual_property_tax: null,
      energy_min: null,
      energy_max: null,
      has_balcony: null,
      has_elevator: null,
      has_parking: null,
      description: '',
      image_url: null,
      rejected_non_residential: false,
    };
  }

  function canonicalizePropertyCondition(raw) {
    const cleaned = String(raw || '')
      .trim()
      .replace(/^[:\-–•.\s]+|[:\-–•.,;\s]+$/g, '');
    if (!cleaned || cleaned.length > 64) return null;
    const low = cleaned
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');

    if (/risques|pollution|georisques|hypothec|descriptif|futur|parasit|lieux|civil/.test(low)) {
      return null;
    }
    if (/renovation\s+(?:necessaire|complete|totale|integrale)/.test(low)) {
      return 'Rénovation nécessaire';
    }
    if (/a\s+renover|travaux\s+a\s+prevoir|gros\s+travaux|a\s+refaire|renovation\s+(?:a\s+prevoir|lourde)|travaux\s+de\s+renovation/.test(low)) {
      return 'Travaux à prévoir';
    }
    if (/mauvais\s+etat|vetuste|delabre/.test(low)) {
      return 'Mauvais état';
    }
    if (/a\s+rafraichir|rafraichissement|petits\s+travaux|travaux\s+legers/.test(low)) {
      return 'À rafraîchir';
    }
    if (/etat\s+moyen|etat\s+correct|^moyen$/.test(low)) {
      return 'État moyen';
    }
    if (/refait\s+a\s+neuf|entierement\s+renove|renove\s+a\s+neuf|^renove$/.test(low)) {
      return 'Refait à neuf';
    }
    if (/tres\s+bon|excellent|comme\s+neuf/.test(low)) {
      return 'Très bon état';
    }
    if (/bon\s+etat|^bon$/.test(low)) {
      return 'Bon état';
    }
    if (/^(?:neuf|etat\s+neuf)$/.test(low)) {
      return 'Neuf';
    }
    return null;
  }

  function detectHeatingMode(raw) {
    const s = String(raw || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    if (!s) return null;
    if (/\bmixte\b/.test(s)) return 'Mixte';
    if (/\bcollectif\b|\bcollective\b|\bcentral\b/.test(s)) return 'Collectif';
    if (/\bindividuel(?:le)?\b|\bautonome\b/.test(s)) return 'Individuel';
    return null;
  }

  function detectHeatingEnergy(raw) {
    const s = String(raw || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    if (!s) return null;
    if (/urbain|reseau\s+de\s+chaleur|\bcpcu\b|geothermie/.test(s)) return 'Chauffage urbain';
    if (/pompe\s+a\s+chaleur|\bpac\b/.test(s)) return 'Pompe à chaleur';
    if (/\bfioul\b|\bfuel\b|mazout/.test(s)) return 'Fioul';
    if (/\bbois\b|granule|pellet|poele/.test(s)) return 'Bois';
    if (/\bgaz\b/.test(s)) return 'Gaz';
    if (/electri|convecteur|inertie|rayonnant/.test(s)) return 'Électricité';
    return null;
  }

  function formatHeatingType(mode, energy) {
    if (mode && energy) return `${mode} · ${energy}`;
    return mode || energy || null;
  }

  function mergeHeatingTextIntoStructured(out, rawText) {
    if (!rawText) return;
    const text = Array.isArray(rawText)
      ? rawText.map((x) => (typeof x === 'object' && x ? x.label || x.value || x.name || '' : String(x || ''))).join(' ')
      : typeof rawText === 'object'
        ? [rawText.mode, rawText.type, rawText.energy, rawText.label, rawText.value, rawText.name].filter(Boolean).join(' ')
        : String(rawText);
    if (!out.heating_mode) {
      const m = detectHeatingMode(text);
      if (m) out.heating_mode = m;
    }
    if (!out.heating_energy) {
      const e = detectHeatingEnergy(text);
      if (e) out.heating_energy = e;
    }
    out.heating_type = formatHeatingType(out.heating_mode, out.heating_energy);
  }

  function parseLeboncoinAttribute(out, rawKey, rawKeyLabel, rawVal, rawValLabel, rawValuesLabel) {
    const k = String(rawKey || '').trim().toLowerCase();
    const kl = String(rawKeyLabel || '').trim().toLowerCase();
    const v = String(rawVal ?? '').trim().toLowerCase();
    const vl = String(rawValLabel ?? '').trim();
    const vlLow = vl.toLowerCase();
    const allLabels = [vlLow, ...(Array.isArray(rawValuesLabel) ? rawValuesLabel.map((x) => String(x || '').toLowerCase()) : [])]
      .filter(Boolean)
      .join(' | ');

    // Rejet strict des biens non résidentiels (terrain=3, parking=4, autre=5) et viagers
    if (k === 'real_estate_type' || /type\s+de\s+bien/i.test(kl)) {
      if (['3', '4', '5'].includes(v) || /\b(terrain|parking|box|garage|immeuble|local|commerce|bureau|p[ée]niche)\b/i.test(allLabels)) {
        out.rejected_non_residential = true;
        return;
      }
    }
    if (k === 'immo_sell_type' || /type\s+de\s+vente/i.test(kl)) {
      if (v === 'viager' || allLabels.includes('viager')) {
        out.rejected_non_residential = true;
        return;
      }
      if (v === 'new' || allLabels.includes('neuf')) {
        out.is_new = true;
      }
    }

    if (k === 'square' || /surface\s+habitable|^surface$/i.test(kl)) {
      const n = parseFloat((v || vlLow).replace(/[^\d.,]/g, '').replace(',', '.'));
      if (Number.isFinite(n) && n >= 15 && n <= 180) out.surface_m2 = n;
      return;
    }
    if (k === 'rooms' || /nombre\s+de\s+pi[èe]ces|^pi[èe]ces$/i.test(kl)) {
      const n = parseInt((v || vlLow).replace(/[^\d]/g, ''), 10);
      if (Number.isFinite(n) && n >= 1 && n <= 8) out.rooms = n;
      return;
    }
    if (k === 'bedrooms' || /nombre\s+de\s+chambres|^chambres$/i.test(kl)) {
      const n = parseInt((v || vlLow).replace(/[^\d]/g, ''), 10);
      if (Number.isFinite(n) && n >= 0 && n <= 6) out.bedrooms = n;
      return;
    }
    if (k === 'floor_number' || k === 'floor' || /^[ée]tage(?:\s+de\s+votre\s+bien|\s+du\s+bien)?$/i.test(kl)) {
      if (v === '0' || /\b(rdc|rez[\-\s]de[\-\s]chauss[ée]e)\b/i.test(allLabels)) {
        out.floor = 'RDC';
      } else {
        const n = parseInt((v || vlLow).replace(/[^\d]/g, ''), 10);
        if (Number.isFinite(n) && n >= 1 && n <= 40) {
          out.floor = n === 1 ? '1er étage' : `${n}e étage`;
        }
      }
      return;
    }
    if (k === 'elevator' || k === 'has_elevator' || /^ascenseur$/i.test(kl)) {
      if (v === '1' || v === 'true' || /\boui\b/.test(allLabels)) {
        out.has_elevator = true;
      } else if (v === '2' || v === '0' || v === 'false' || /\bnon\b|aucun/.test(allLabels)) {
        out.has_elevator = false;
      }
      return;
    }
    if (
      k === 'outside_access' ||
      k === 'exterior' ||
      k === 'balcony' ||
      k === 'terrace' ||
      /ext[ée]rieur|balcon|terrasse/i.test(kl)
    ) {
      if (/\b(balcon|terrasse|loggia|jardin)\b/i.test(allLabels)) {
        out.has_balcony = true;
      } else if (/\b(aucun|non|sans)\b/i.test(allLabels) || v === '0' || v === '2') {
        out.has_balcony = false;
      }
      return;
    }
    if (
      k === 'nb_parkings' ||
      k === 'parking' ||
      k === 'has_parking' ||
      /parking|stationnement|places?\s+de\s+parking/i.test(kl)
    ) {
      if (v === '0' || /\b(non|aucun)\b/i.test(allLabels)) {
        out.has_parking = false;
      } else {
        const n = parseInt((v || vlLow).replace(/[^\d]/g, ''), 10);
        if ((Number.isFinite(n) && n >= 1) || /\b(oui|parking|garage|box|couvert|sous[\-\s]sol)\b/i.test(allLabels)) {
          out.has_parking = true;
        }
      }
      return;
    }
    if (
      k === 'building_year' ||
      k === 'construction_year' ||
      k === 'year_of_construction' ||
      /ann[ée]e\s+de\s+construction/i.test(kl)
    ) {
      const m = `${v} ${vlLow}`.match(/\b(18\d{2}|19\d{2}|20[0-3]\d)\b/);
      if (m) {
        const y = parseInt(m[1], 10);
        if (y >= 1800 && y <= 2035) {
          out.construction_year = y;
        }
      }
      return;
    }
    if (
      k === 'heating_type' ||
      k === 'heating_mode' ||
      k === 'heating_energy' ||
      k === 'energy_heating' ||
      k === 'heating' ||
      k === 'heating_system' ||
      k === 'type_de_chauffage' ||
      /(?:type|mode|syst[èe]me|[ée]nergie)\s+de\s+chauffage|^chauffage$/i.test(kl)
    ) {
      mergeHeatingTextIntoStructured(out, `${allLabels} ${v}`);
      return;
    }
    if (
      k === 'global_condition' ||
      k === 'condition' ||
      k === 'property_condition' ||
      /^[ée]tat(?:\s+(?:du\s+bien|g[ée]n[ée]ral|int[ée]rieur))?$/i.test(kl)
    ) {
      const lbcCondMap = {
        '1': 'Neuf',
        '2': 'Très bon état',
        '3': 'Bon état',
        '4': 'À rafraîchir',
        '5': 'Travaux à prévoir',
      };
      const canon =
        canonicalizePropertyCondition(vl || allLabels) ||
        canonicalizePropertyCondition(v) ||
        lbcCondMap[v] ||
        null;
      if (canon) out.property_condition = canon;
      return;
    }
    if (k === 'energy_rate' || /^classe\s+[ée]nergie$|^dpe$/i.test(kl)) {
      const cand = (v.length === 1 ? v : vlLow.trim().slice(0, 1)).toUpperCase();
      // Ignore 'V' (vierge) et 'N' (non soumis)
      if (/^[A-G]$/.test(cand)) out.dpe_letter = cand;
      return;
    }
    if (k === 'ges' || /^ges$|[ée]missions?\s+de\s+gaz/i.test(kl)) {
      const cand = (v.length === 1 ? v : vlLow.trim().slice(0, 1)).toUpperCase();
      if (/^[A-G]$/.test(cand)) out.ges_letter = cand;
      return;
    }
    if (k === 'dpe_value' || k === 'energy_consumption' || /consommation\s+[ée]nerg[ée]tique/i.test(kl)) {
      const n = parseFloat((v || vlLow).replace(/[^\d.,]/g, '').replace(',', '.'));
      if (Number.isFinite(n) && n >= 10 && n <= 900) out.dpe_kwh = n;
      return;
    }
    if (k === 'ges_value' || k === 'ghg_value') {
      const n = parseFloat((v || vlLow).replace(/[^\d.,]/g, '').replace(',', '.'));
      if (Number.isFinite(n) && n >= 1 && n <= 300) out.ges_kg = n;
      return;
    }
    if (k === 'dpe_number' || k === 'numero_dpe' || /num[ée]ro\s+dpe/i.test(kl)) {
      const m = `${rawVal || ''} ${vl}`.match(/\b(\d{4}[A-Z]\d{7}[A-Z])\b/i);
      if (m) out.dpe_number = m[1].toUpperCase();
      return;
    }
    if (
      k === 'annual_charges' ||
      k === 'condominium_annual_charges' ||
      k === 'co_ownership_annual_charges' ||
      /charges\s+annuelles\s+de\s+copropri[ée]t[ée]/i.test(kl)
    ) {
      const n = parseFloat((v || vlLow).replace(/[\s\u00A0\u202F€a-z/]/gi, '').replace(',', '.'));
      if (Number.isFinite(n) && n >= 240 && n <= 10800) {
        out.monthly_copro_charges = String(Math.round(n / 12));
      }
      return;
    }
    if (
      k === 'property_tax' ||
      k === 'land_tax' ||
      k === 'taxe_fonciere' ||
      /taxe\s+fonci[èe]re/i.test(kl)
    ) {
      const n = parseFloat((v || vlLow).replace(/[\s\u00A0\u202F€a-z/]/gi, '').replace(',', '.'));
      if (Number.isFinite(n) && n >= 200 && n <= 5500) {
        out.annual_property_tax = String(Math.round(n));
      }
      return;
    }
    if (
      k === 'energy_cost_min' ||
      k === 'estimated_energy_cost_min' ||
      k === 'dpe_min_amount' ||
      k === 'min_energy_cost'
    ) {
      const n = parseFloat((v || vlLow).replace(/[\s\u00A0\u202F€a-z/]/gi, '').replace(',', '.'));
      if (Number.isFinite(n) && n >= 150 && n <= 6000) out.energy_min = Math.round(n);
      return;
    }
    if (
      k === 'energy_cost_max' ||
      k === 'estimated_energy_cost_max' ||
      k === 'dpe_max_amount' ||
      k === 'max_energy_cost'
    ) {
      const n = parseFloat((v || vlLow).replace(/[\s\u00A0\u202F€a-z/]/gi, '').replace(',', '.'));
      if (Number.isFinite(n) && n >= 150 && n <= 6000) out.energy_max = Math.round(n);
      return;
    }
    if (/facture\s+[ée]nerg[ée]tique|d[ée]penses?\s+annuelles?\s+d['’][ée]nergie/i.test(kl) && vl) {
      const m = vl.match(/(\d{1,2}[\s\u00A0\u202F]\d{3}|\d{3,4})\s*(?:€\s*)?(?:et|[àa]|-|–)\s*(\d{1,2}[\s\u00A0\u202F]\d{3}|\d{3,4})/i);
      if (m) {
        const lo = parseFrenchAmount(m[1]);
        const hi = parseFrenchAmount(m[2]);
        if (lo >= 150 && hi >= lo && hi <= 6000) {
          out.energy_min = Math.round(lo);
          out.energy_max = Math.round(hi);
        }
      }
    }
  }

  /**
   * Extracteur strict et isolé pour Leboncoin `__NEXT_DATA__` :
   * - Lit UNIQUEMENT `root.props.pageProps.ad` (zéro mélange avec les annonces similaires)
   * - Vérifie `String(ad.list_id) === urlAdId` pour rejeter tout `__NEXT_DATA__` périmé après navigation SPA
   * - Parcourt TOUS les `ad.attributes` sans limite de 45 éléments
   * - Ne marque `coord_is_exact = true` que si Leboncoin fournit une vraie adresse (`loc.source === 'address'`)
   */
  function extractLeboncoinFromNextData(root, rawUrl) {
    const ad = root?.props?.pageProps?.ad;
    if (!ad || typeof ad !== 'object') return null;

    const idMatch = String(rawUrl || '').match(/\/ad\/ventes_immobilieres\/(\d+)/i);
    const urlAdId = idMatch ? idMatch[1] : null;
    if (urlAdId && ad.list_id != null && String(ad.list_id) !== urlAdId) {
      // __NEXT_DATA__ périmé issu d'une page précédente lors d'une navigation SPA Next.js !
      return null;
    }

    const out = emptyStructuredResult();
    if (typeof ad.subject === 'string' && ad.subject.trim()) {
      out.title = ad.subject.trim();
    }
    if (typeof ad.body === 'string' && ad.body.trim()) {
      out.description = ad.body.trim();
    }

    const rawPrice =
      (Array.isArray(ad.price) && typeof ad.price[0] === 'number' ? ad.price[0] : null) ??
      (typeof ad.price_cents === 'number' ? Math.round(ad.price_cents / 100) : null) ??
      (typeof ad.price === 'number' ? ad.price : null);
    if (rawPrice && rawPrice >= 55000 && rawPrice <= 1200000) {
      out.price = Math.round(rawPrice);
    }

    const imgs = ad.images || {};
    out.image_url =
      (Array.isArray(imgs.urls_large) && imgs.urls_large[0]) ||
      (Array.isArray(imgs.urls) && imgs.urls[0]) ||
      imgs.thumb_url ||
      null;

    const loc = ad.location || {};
    if (loc.zipcode && isValidFrenchPostalCode(String(loc.zipcode))) {
      out.postal_code = String(loc.zipcode);
    }
    if (typeof loc.city === 'string' && !isJunkCommune(loc.city)) {
      out.commune = loc.city.trim();
    }
    if (typeof loc.city_label === 'string' && out.postal_code) {
      const idx = loc.city_label.indexOf(out.postal_code);
      if (idx >= 0) {
        const afterCp = loc.city_label.slice(idx + out.postal_code.length).replace(/^[\s\-–,]+/, '').trim();
        if (afterCp && afterCp.length >= 2 && afterCp.length <= 45 && !isJunkCommune(afterCp)) {
          out.district = afterCp;
        }
      }
    }
    if (!out.district && typeof loc.district === 'string' && loc.district.trim().length >= 2) {
      out.district = loc.district.trim();
    }
    if (typeof loc.street === 'string' && loc.street.trim().length >= 4) {
      out.raw_address = loc.street.trim();
    }
    if (typeof loc.lat === 'number' && typeof loc.lng === 'number' && loc.lat > 41 && loc.lat < 51.5 && loc.lng > -5.5 && loc.lng < 10) {
      out.coord = { lat: loc.lat, lon: loc.lng };
      // Sur Leboncoin, la pastille carte est floutée (~500m) sauf si `source === 'address'` ou `is_shape === false` + rue
      out.coord_is_exact = Boolean(
        loc.source === 'address' || (loc.is_shape === false && typeof loc.street === 'string' && loc.street.trim().length >= 4)
      );
    }

    if (Array.isArray(ad.attributes)) {
      for (const attr of ad.attributes) {
        if (!attr || typeof attr !== 'object') continue;
        parseLeboncoinAttribute(
          out,
          attr.key,
          attr.key_label,
          attr.value ?? (Array.isArray(attr.values) ? attr.values[0] : null),
          attr.value_label,
          attr.values_label
        );
        if (out.rejected_non_residential) return out;
      }
    }

    if (out.energy_min && out.energy_max && out.energy_max < out.energy_min) {
      out.energy_min = null;
      out.energy_max = null;
    }
    return out;
  }

  /**
   * Fallback DOM Leboncoin en direct (utile quand `__NEXT_DATA__` est absent ou périmé en SPA) :
   * lit exclusivement les blocs officiels `[data-qa-id="adview_*"]` et `[data-qa-id^="criteria_item_"]`.
   */
  function extractLeboncoinFromDom() {
    const out = emptyStructuredResult();
    if (typeof document === 'undefined') return out;

    const titleNode = document.querySelector('[data-qa-id="adview_title"] h1, [data-qa-id="adview_title"], h1');
    if (titleNode) {
      out.title = (titleNode.innerText || titleNode.textContent || '').replace(/\s+/g, ' ').trim();
    }

    const priceNode = document.querySelector('[data-qa-id="adview_price"]');
    if (priceNode) {
      out.price = parseFrenchPrice(priceNode.innerText || priceNode.textContent || '');
    }

    const locNode = document.querySelector('[data-qa-id="adview_location_informations"]');
    if (locNode) {
      const locTxt = (locNode.innerText || locNode.textContent || '').replace(/\s+/g, ' ').trim();
      const m = locTxt.match(/([A-ZÉÈÊÀÂÇÎÏÔÙÛ][A-Za-zÀ-ÿ'’\- ]{1,38})\s+(750\d{2}|9[1-5]\d{3}|77\d{3}|78\d{3})(?:\s+([A-ZÉÈÊÀÂÇÎÏÔÙÛ][A-Za-zÀ-ÿ'’\- ]{2,35}))?/);
      if (m && isValidFrenchPostalCode(m[2])) {
        out.postal_code = m[2];
        if (!isJunkCommune(m[1])) out.commune = m[1].trim();
        if (m[3] && !isJunkCommune(m[3])) out.district = m[3].trim();
      }
    }

    const descNode = document.querySelector('[data-qa-id="adview_description_container"]');
    if (descNode) {
      out.description = (descNode.innerText || descNode.textContent || '').trim();
    }

    const criteriaNodes = document.querySelectorAll('[data-qa-id^="criteria_item_"]');
    for (const item of criteriaNodes) {
      const qaId = item.getAttribute('data-qa-id') || '';
      const key = qaId.replace(/^criteria_item_/i, '');
      const lines = (item.innerText || item.textContent || '')
        .split(/\r?\n/)
        .map((s) => s.trim())
        .filter(Boolean);
      const keyLabel = lines[0] || '';
      const valLabel = lines.slice(1).join(' ');
      parseLeboncoinAttribute(out, key, keyLabel, valLabel, valLabel, lines.slice(1));
      if (out.rejected_non_residential) return out;
    }

    return out;
  }

  /**
   * SeLoger Neuf (fiche /program/{id}/) : lecture STRICTE du programme dans
   * `props.initialReduxState.detailsAnnonce.annonce` (jamais `salesOffice`, `agencyPrograms` ni `nearbyPrograms`,
   * qui décrivent le bureau de vente du promoteur et d'autres programmes).
   */
  function extractSelogerNeufProgram(root) {
    const annonce = root?.props?.initialReduxState?.detailsAnnonce?.annonce;
    if (!annonce || typeof annonce !== 'object') return null;
    const geo = annonce.ssotGeoData && typeof annonce.ssotGeoData === 'object' ? annonce.ssotGeoData : {};
    const lots = [];
    for (const pt of Array.isArray(annonce.propertyTypes) ? annonce.propertyTypes : []) {
      for (const lot of Array.isArray(pt?.propertiesByType) ? pt.propertiesByType : []) {
        const rooms = Number(lot?.rooms ?? pt?.rooms);
        const price = Number(lot?.price);
        const living = Number(lot?.livingArea);
        const usable = Number(lot?.usableLivingArea);
        const surface = Number.isFinite(living) && living > 0 ? living : Number.isFinite(usable) && usable > 0 ? usable : null;
        if (!Number.isFinite(rooms) || !Number.isFinite(price) || price < 30000 || price > 5000000) continue;
        lots.push({ id: lot?.id ?? null, rooms, price: Math.round(price), surface_m2: surface != null ? Math.round(surface * 100) / 100 : null });
      }
    }
    const t2Lots = lots
      .filter((l) => l.rooms === 2 && l.surface_m2 != null && l.surface_m2 >= 20 && l.surface_m2 <= 120)
      .sort((a, b) => a.price - b.price || a.surface_m2 - b.surface_m2);
    const postal = String(geo.postalCode || '').trim();
    const city = String(geo.cityName || '').trim();
    const street = typeof geo.address === 'string' && geo.address.trim() ? geo.address.trim() : null;
    const lat = Number(geo.coordinates?.lat);
    const lon = Number(geo.coordinates?.lon);
    const hasCoord = Number.isFinite(lat) && Number.isFinite(lon) && Math.abs(lat) > 1 && Math.abs(lon) > 0.01;
    let delivery = null;
    const avail = typeof annonce.availability === 'string' ? annonce.availability.match(/^(\d{4})-(\d{2})/) : null;
    if (avail) {
      const q = Math.min(4, Math.max(1, Math.ceil(parseInt(avail[2], 10) / 3)));
      delivery = `${q === 1 ? '1er' : `${q}e`} trimestre ${avail[1]}`;
    }
    return {
      name: typeof annonce.name === 'string' ? annonce.name.trim() : null,
      postal_code: /^\d{5}$/.test(postal) ? postal : '',
      commune: city,
      street,
      coord: hasCoord ? { lat, lon } : null,
      coord_is_exact: Boolean(hasCoord && street && geo.isRandomised === false),
      lots,
      t2Lots,
      delivery,
      availability_label: typeof annonce.propertiesAvailability === 'string' ? annonce.propertiesAvailability : null,
    };
  }

  /** Résumé des lots T2 d'un programme (« 3 lots T2 de 290 000 € à 300 000 €, 43,38 à 43,72 m² »). */
  function summarizeNeufT2Lots(t2Lots) {
    if (!t2Lots || !t2Lots.length) return '';
    const fmt = (n) => Math.round(n).toLocaleString('fr-FR').replace(/ | /g, ' ');
    const fmtS = (n) => String(n).replace('.', ',');
    const prices = t2Lots.map((l) => l.price);
    const surfs = t2Lots.map((l) => l.surface_m2);
    const pMin = Math.min(...prices);
    const pMax = Math.max(...prices);
    const sMin = Math.min(...surfs);
    const sMax = Math.max(...surfs);
    const n = t2Lots.length;
    const priceTxt = pMin === pMax ? `${fmt(pMin)} €` : `de ${fmt(pMin)} € à ${fmt(pMax)} €`;
    const surfTxt = sMin === sMax ? `${fmtS(sMin)} m²` : `${fmtS(sMin)} à ${fmtS(sMax)} m²`;
    return `${n} lot${n > 1 ? 's' : ''} T2 disponible${n > 1 ? 's' : ''} ${priceTxt} (${surfTxt}) — lot retenu : le moins cher.`;
  }

  function extractFromNextData(rawUrl = window.location.href) {
    const host = (() => {
      try {
        return new URL(rawUrl).hostname.toLowerCase();
      } catch (_) {
        return '';
      }
    })();

    const nextScript = typeof document !== 'undefined' ? document.getElementById('__NEXT_DATA__') : null;
    let root = null;
    if (nextScript && nextScript.textContent) {
      try {
        root = JSON.parse(nextScript.textContent);
      } catch (_) {}
    }

    // Parcours dédié Leboncoin : isolé strictement sur `props.pageProps.ad` + enrichissement/fallback DOM
    if (host.includes('leboncoin.fr')) {
      const lbcNext = root ? extractLeboncoinFromNextData(root, rawUrl) : null;
      const lbcDom = extractLeboncoinFromDom();
      if (lbcNext) {
        if (lbcNext.rejected_non_residential) return lbcNext;
        for (const field of [
          'monthly_copro_charges',
          'annual_property_tax',
          'energy_min',
          'energy_max',
          'floor',
          'has_elevator',
          'has_balcony',
          'has_parking',
          'dpe_letter',
          'dpe_kwh',
          'ges_letter',
          'ges_kg',
          'dpe_number',
          'construction_year',
          'heating_mode',
          'heating_energy',
          'heating_type',
          'property_condition',
        ]) {
          if ((lbcNext[field] === null || lbcNext[field] === undefined || lbcNext[field] === '') && lbcDom[field] !== null && lbcDom[field] !== undefined && lbcDom[field] !== '') {
            lbcNext[field] = lbcDom[field];
          }
        }
        lbcNext.heating_type = formatHeatingType(lbcNext.heating_mode, lbcNext.heating_energy) || lbcNext.heating_type;
        return lbcNext;
      }
      return lbcDom;
    }

    const out = emptyStructuredResult();
    if (!root) return out;

    const SKIP_NEXT_DATA_KEYS =
      /similar|recommend|related|nearby|suggest|carousel|crosssell|otherlistings|adslist|searchresults|sponsored|promo(?:ted)?listings|alternatives|morelistings|neighbo|alsoseen|recentlyviewed|favorites|watchlist|breadcrumbs/i;

    function findPrimaryListingRoot(doc) {
      const pp = doc?.props?.pageProps;
      if (!pp || typeof pp !== 'object') return doc;
      const candidates = [
        pp.listingData?.listing,
        pp.listingData,
        pp.classifiedData?.classified,
        pp.classified,
        pp.listing,
        pp.ad,
        pp.programData?.program,
        pp.program,
        pp.programme,
        pp.initialState?.listing,
        pp.initialState?.classified,
        pp.initialState?.program,
        pp.data?.listing,
        pp.data?.classified,
        pp.data?.program,
      ];
      for (const c of candidates) {
        if (c && typeof c === 'object' && !Array.isArray(c)) {
          return c;
        }
      }
      return pp;
    }

    const isSelogerNeufHost = /selogerneuf\.com/i.test(String(rawUrl || ''));
    const primaryRoot = findPrimaryListingRoot(root);

    // Sur SeLoger Neuf, les lots du programme sont regroupés dans des tableaux (lots / units / typologies / availabilities).
    // On extrait explicitement le meilleur lot T2 (2 pièces) sans jamais capturer le prix d'un Studio "à partir de".
    const neufProgram = isSelogerNeufHost ? extractSelogerNeufProgram(root) : null;
    if (neufProgram) {
      out.neuf_program = neufProgram;
      out.location_locked = Boolean(neufProgram.postal_code);
      if (neufProgram.postal_code) out.postal_code = neufProgram.postal_code;
      if (neufProgram.commune) out.commune = neufProgram.commune;
      out.raw_address = neufProgram.street
        ? `${neufProgram.street}, ${neufProgram.postal_code} ${neufProgram.commune}`.trim()
        : null;
      if (neufProgram.coord) {
        out.coord = neufProgram.coord;
        out.coord_is_exact = neufProgram.coord_is_exact;
      }
      if (neufProgram.name && neufProgram.name.length >= 2 && neufProgram.name.length <= 70) {
        out.program_name = neufProgram.name;
      }
      if (neufProgram.delivery) out.delivery_date = neufProgram.delivery;
      out.is_new = true;
      const best = neufProgram.t2Lots[0];
      if (best) {
        out.price = best.price;
        out.surface_m2 = best.surface_m2;
        out.rooms = 2;
        out.bedrooms = 1;
      } else {
        // Données structurées complètes mais aucun lot T2 : programme non pertinent pour un T2
        out.no_t2_available = true;
      }
    }

    if (isSelogerNeufHost && !neufProgram) {
      const t2Lots = [];
      let totalLotsSeen = 0;
      let lotNodes = 0;

      function collectNeufLots(node, depth) {
        if (!node || typeof node !== 'object' || depth > 10 || lotNodes > 1200) return;
        lotNodes += 1;
        if (Array.isArray(node)) {
          if (node.length > 120) return;
          for (const item of node) collectNeufLots(item, depth + 1);
          return;
        }

        const rawRooms = node.numberOfRooms ?? node.nbRooms ?? node.roomsQuantity ?? node.rooms ?? node.pieces;
        const typoStr = String(node.typology ?? node.type ?? node.label ?? node.name ?? node.title ?? '').trim();
        const rawPrice =
          node.price?.value ??
          node.price?.amount ??
          node.minPrice ??
          node.priceMin ??
          (typeof node.price === 'number' ? node.price : null);
        const rawSurf =
          node.livingSpace ??
          node.surfaceArea ??
          node.surface ??
          node.minSurface ??
          node.surfaceMin ??
          node.area?.value;

        const numPrice = rawPrice != null ? Number(rawPrice) : NaN;
        const numSurf = rawSurf != null ? Number(rawSurf) : NaN;
        const looksLikeLot =
          Number.isFinite(numPrice) &&
          numPrice >= 80000 &&
          numPrice <= 1200000 &&
          (Number.isFinite(numSurf) || rawRooms != null || /\b(?:studio|t[1-6]|f[1-6]|[1-6]\s*pi[èe]ces?)\b/i.test(typoStr));

        if (looksLikeLot) {
          totalLotsSeen += 1;
          const isT2 =
            Number(rawRooms) === 2 ||
            /\b(?:t2|f2|2\s*pi[èe]ces?)\b/i.test(typoStr);
          if (isT2) {
            const surfOk = Number.isFinite(numSurf) && numSurf >= 25 && numSurf <= 95 ? numSurf : null;
            const featBlob = JSON.stringify({
              f: node.features || node.amenities || node.attributes || node.tags || node.outdoor || '',
              d: node.description || '',
              fl: node.floor ?? node.etage ?? '',
            }).toLowerCase();
            t2Lots.push({
              price: Math.round(numPrice),
              surface_m2: surfOk,
              bedrooms:
                typeof (node.numberOfBedrooms ?? node.bedrooms) === 'number'
                  ? node.numberOfBedrooms ?? node.bedrooms
                  : 1,
              floor:
                node.floor != null && String(node.floor).trim()
                  ? String(node.floor).trim()
                  : null,
              has_balcony: /jardin|terrasse|balcon|loggia/.test(featBlob) ? true : null,
              has_elevator: /ascenseur|elevator/.test(featBlob) ? true : null,
              has_parking: /parking|box|garage|stationnement/.test(featBlob) ? true : null,
            });
          }
        }

        for (const [k, v] of Object.entries(node)) {
          if (SKIP_NEXT_DATA_KEYS.test(k)) continue;
          if (v && typeof v === 'object') collectNeufLots(v, depth + 1);
        }
      }

      collectNeufLots(primaryRoot, 0);
      if (t2Lots.length > 0) {
        // Priorité aux lots T2 qui ont une surface valide, puis au prix T2 le plus bas
        t2Lots.sort((a, b) => {
          const aHasSurf = a.surface_m2 != null ? 0 : 1;
          const bHasSurf = b.surface_m2 != null ? 0 : 1;
          if (aHasSurf !== bHasSurf) return aHasSurf - bHasSurf;
          return a.price - b.price;
        });
        const best = t2Lots[0];
        out.neuf_t2_lots = t2Lots.filter((l) => l.surface_m2 != null);
        out.price = best.price;
        if (best.surface_m2 != null) out.surface_m2 = best.surface_m2;
        out.rooms = 2;
        out.bedrooms = best.bedrooms;
        if (best.floor) out.floor = best.floor;
        if (best.has_balcony !== null) out.has_balcony = best.has_balcony;
        if (best.has_elevator !== null) out.has_elevator = best.has_elevator;
        if (best.has_parking !== null) out.has_parking = best.has_parking;
      } else if (totalLotsSeen >= 2) {
        out.no_t2_available = true;
      }
    }

    let nodesVisited = 0;
    const MAX_NODES = 1600;

    function visit(node, depth) {
      if (!node || typeof node !== 'object' || depth > 10 || nodesVisited > MAX_NODES) return;
      nodesVisited += 1;

      if (Array.isArray(node)) {
        if (node.length > 80) return;
        for (const item of node) visit(item, depth + 1);
        return;
      }

      // Prix (sur SeLoger Neuf on ne capture PAS le prix générique "à partir de" d'un studio)
      if (!out.price && !isSelogerNeufHost) {
        const rawP =
          node.price?.value ??
          node.price?.amount ??
          (typeof node.price === 'number' ? node.price : null) ??
          (Array.isArray(node.price) && typeof node.price[0] === 'number' ? node.price[0] : null);
        if (rawP && Number(rawP) >= 55000 && Number(rawP) <= 1200000) {
          out.price = Math.round(Number(rawP));
        }
      }

      // Surface (sur SeLoger Neuf on évite la surface min du programme = studio)
      if (!out.surface_m2 && !isSelogerNeufHost) {
        const rawS = node.livingSpace ?? node.surfaceArea ?? node.surface ?? node.area?.value;
        if (rawS && Number(rawS) >= 15 && Number(rawS) <= 180) {
          out.surface_m2 = Number(rawS);
        }
      }

      // Pièces / Chambres
      if (!isSelogerNeufHost) {
        if (!out.rooms && typeof (node.numberOfRooms ?? node.roomsQuantity ?? node.rooms) === 'number') {
          const r = node.numberOfRooms ?? node.roomsQuantity ?? node.rooms;
          if (r >= 1 && r <= 8) out.rooms = r;
        }
        if (out.bedrooms == null && typeof (node.numberOfBedrooms ?? node.bedroomsQuantity ?? node.bedrooms) === 'number') {
          const b = node.numberOfBedrooms ?? node.bedroomsQuantity ?? node.bedrooms;
          if (b >= 0 && b <= 6) out.bedrooms = b;
        }
      }

      // Métadonnées programme neuf (Nom, Livraison, Avancement, Éligibilité)
      if (isSelogerNeufHost && !out.program_name) {
        const pn = node.programName ?? node.programmeName ?? node.residenceName;
        if (typeof pn === 'string' && pn.trim().length >= 2 && pn.trim().length <= 70) {
          out.program_name = pn.trim();
        }
      }
      if (!out.delivery_date) {
        const deliv = node.deliveryDate ?? node.dateLivraison ?? node.deliveryQuarter ?? node.trimesterDelivery;
        if (typeof deliv === 'string' && deliv.trim().length >= 3 && deliv.trim().length <= 45) {
          out.delivery_date = deliv.trim();
        }
      }
      if (!out.construction_stage) {
        const stg = node.constructionStage ?? node.commercialStage ?? node.avancement ?? node.progressStatus;
        if (typeof stg === 'string' && stg.trim().length >= 3 && stg.trim().length <= 45) {
          out.construction_stage = stg.trim();
        }
      }
      for (const eligArr of [node.eligibilities, node.taxSchemes, node.dispositifs, node.laws]) {
        if (Array.isArray(eligArr) && eligArr.length <= 15) {
          for (const item of eligArr) {
            const rawTag = typeof item === 'string' ? item : item?.label || item?.name || item?.code || '';
            const norm = normalizeEligibilityTag(rawTag);
            if (norm && !out.eligibility_tags.includes(norm)) {
              out.eligibility_tags.push(norm);
            }
          }
        }
      }

      // Localisation
      const zip = node.zipCode ?? node.postalCode ?? node.zipcode;
      if (!out.postal_code && zip && isValidFrenchPostalCode(String(zip))) {
        out.postal_code = String(zip);
      }
      const city = node.city ?? node.cityName ?? node.addressLocality;
      if (!out.commune && typeof city === 'string' && !isJunkCommune(city)) {
        out.commune = city.trim();
      }
      const district = node.district ?? node.districtName ?? node.quarter;
      if (!out.district && typeof district === 'string' && district.trim().length >= 2 && district.trim().length <= 45) {
        out.district = district.trim();
      }
      const rawStreet = node.street ?? node.streetAddress ?? (typeof node.address === 'string' ? node.address : null);
      if (!out.raw_address && typeof rawStreet === 'string' && rawStreet.trim().length >= 4 && !AGENCY_ADDRESS_NOISE.test(rawStreet)) {
        out.raw_address = rawStreet.trim();
      }

      // Coordonnées GPS (marquées exactes uniquement si rue ou précision explicite)
      const lat = node.latitude ?? node.lat;
      const lon = node.longitude ?? node.lng ?? node.lon;
      if (!out.coord && typeof lat === 'number' && typeof lon === 'number' && lat > 48.0 && lat < 49.5 && lon > 1.4 && lon < 3.6) {
        out.coord = { lat, lon };
        if (
          node.isExactLocation === true ||
          node.exactLocation === true ||
          (typeof rawStreet === 'string' && rawStreet.trim().length >= 4)
        ) {
          out.coord_is_exact = true;
        }
      }

      // Indicateurs Neuf explicites uniquement (NE PAS utiliser node.isNew qui signifie "Nouveauté / récent" sur les portails !)
      if (
        node.isNewConstruction === true ||
        node.isNewBuild === true ||
        node.isFirstOccupation === true ||
        node.firstOccupation === true ||
        /^(neuf|vefa|new_build)$/i.test(String(node.estateCondition || node.buildingType || node.projectType || ''))
      ) {
        out.is_new = true;
      }
      if (node.isBrs === true || /\bbrs\b|bail\s+r[ée]el\s+solidaire/i.test(String(node.ownershipType || node.legalStatus || ''))) {
        out.is_brs = true;
      }
      if (node.reducedVat === true || node.isReducedVat === true || /5[.,]5/.test(String(node.vatRate || ''))) {
        out.is_tva55 = true;
      }

      // DPE / GES
      if (!out.dpe_letter && typeof (node.energyClass ?? node.dpeClass ?? node.energyPerformanceClass) === 'string') {
        const l = String(node.energyClass ?? node.dpeClass ?? node.energyPerformanceClass).trim().toUpperCase();
        if (/^[A-G]$/.test(l)) out.dpe_letter = l;
      }
      if (!out.dpe_kwh && typeof (node.energyValue ?? node.dpeValue ?? node.energyPerformanceValue) === 'number') {
        const v = node.energyValue ?? node.dpeValue ?? node.energyPerformanceValue;
        if (v >= 10 && v <= 900) out.dpe_kwh = v;
      }
      if (!out.ges_letter && typeof (node.gesClass ?? node.greenhouseGasClass ?? node.ghgClass) === 'string') {
        const l = String(node.gesClass ?? node.greenhouseGasClass ?? node.ghgClass).trim().toUpperCase();
        if (/^[A-G]$/.test(l)) out.ges_letter = l;
      }
      if (!out.ges_kg && typeof (node.gesValue ?? node.greenhouseGasValue ?? node.ghgValue) === 'number') {
        const v = node.gesValue ?? node.greenhouseGasValue ?? node.ghgValue;
        if (v >= 1 && v <= 300) out.ges_kg = v;
      }

      // Charges de copropriété, Taxe foncière et Facture énergétique DPE structurées
      if (!out.monthly_copro_charges) {
        const annC = Number(node.annualCharges ?? node.yearlyCharges ?? node.coOwnershipAnnualCharges ?? node.condominiumAnnualFees ?? node.annualCoOwnershipFees);
        if (Number.isFinite(annC) && annC >= 240 && annC <= 10800) {
          out.monthly_copro_charges = String(Math.round(annC / 12));
        } else {
          const moC = Number(node.monthlyCharges ?? node.coOwnershipMonthlyCharges ?? node.monthlyCoOwnershipFees);
          if (Number.isFinite(moC) && moC >= 20 && moC <= 900) {
            out.monthly_copro_charges = String(Math.round(moC));
          }
        }
      }
      if (!out.annual_property_tax) {
        const pt = Number(node.propertyTax ?? node.landTax ?? node.annualPropertyTax);
        if (Number.isFinite(pt) && pt >= 200 && pt <= 5500) {
          out.annual_property_tax = String(Math.round(pt));
        }
      }
      if (!out.energy_min || !out.energy_max) {
        const eMin = Number(
          node.energyCostMin ??
            node.minEnergyConsumptionCost ??
            node.annualEnergyCostMin ??
            node.minEnergyBill ??
            node.energyBill?.min ??
            node.energyBill?.lowerBound
        );
        const eMax = Number(
          node.energyCostMax ??
            node.maxEnergyConsumptionCost ??
            node.annualEnergyCostMax ??
            node.maxEnergyBill ??
            node.energyBill?.max ??
            node.energyBill?.upperBound
        );
        if (Number.isFinite(eMin) && Number.isFinite(eMax) && eMin >= 150 && eMax >= eMin && eMax <= 6000) {
          out.energy_min = Math.round(eMin);
          out.energy_max = Math.round(eMax);
        }
      }

      // Année de construction / livraison (nombre ou chaîne "1968")
      const rawCy =
        node.constructionYear ??
        node.yearOfConstruction ??
        node.buildingYear ??
        node.buildYear ??
        node.deliveryYear;
      if (!out.construction_year && rawCy != null) {
        const yNum = typeof rawCy === 'number' ? rawCy : parseInt(String(rawCy).match(/\b(18\d{2}|19\d{2}|20[0-3]\d)\b/)?.[1] || '', 10);
        if (Number.isFinite(yNum) && yNum >= 1800 && yNum <= 2035) {
          out.construction_year = yNum;
        }
      }

      // Chauffage structuré (SeLoger / Bien'ici / AVIV)
      for (const hField of [
        node.heating,
        node.heatingType,
        node.heatingMode,
        node.heatingEnergy,
        node.heatingSystem,
        node.energyHeating,
        node.heatingFormat,
        node.energySources,
        node.energySource,
      ]) {
        if (hField != null) {
          mergeHeatingTextIntoStructured(out, hField);
        }
      }

      // Paires { label/name/title, value } utilisées dans les sections Caractéristiques / Facts SeLoger AVIV
      const factLabel = typeof (node.label ?? node.name ?? node.title) === 'string'
        ? String(node.label ?? node.name ?? node.title).trim()
        : '';
      const factVal = node.value ?? node.text ?? node.displayValue;
      if (factLabel && factVal != null && typeof factVal !== 'object') {
        const valStr = String(factVal).trim();
        if (!out.construction_year && /ann[ée]e\s+de\s+construction|construit\s+en/i.test(factLabel)) {
          const ym = valStr.match(/\b(18\d{2}|19\d{2}|20[0-3]\d)\b/);
          if (ym) {
            const y = parseInt(ym[1], 10);
            if (y >= 1800 && y <= 2035) {
              out.construction_year = y;
            }
          }
        }
        if ((/chauffage|sources?\s+d['’][ée]nergie/i.test(factLabel)) && !/eau\s+chaude/i.test(factLabel)) {
          mergeHeatingTextIntoStructured(out, valStr);
        }
        if (!out.property_condition && /^[ée]tat(?:\s+(?:du\s+bien|g[ée]n[ée]ral|int[ée]rieur))?$/i.test(factLabel)) {
          const canon = canonicalizePropertyCondition(valStr);
          if (canon) out.property_condition = canon;
        }
        if (!out.delivery_date && /^livraison$|^date\s+de\s+livraison$/i.test(factLabel) && valStr.length >= 3 && valStr.length <= 45) {
          out.delivery_date = valStr;
        }
        if (!out.construction_stage && /^avancement$/i.test(factLabel) && valStr.length >= 3 && valStr.length <= 45) {
          out.construction_stage = valStr;
        }
      }

      if (!out.property_condition) {
        for (const cField of [
          node.propertyCondition,
          node.buildingCondition,
          node.generalCondition,
          node.interiorCondition,
          node.stateOfRepair,
          node.condition,
          node.etat,
        ]) {
          if (cField != null) {
            const rawCond =
              typeof cField === 'object'
                ? cField.label || cField.value || cField.name || cField.text || ''
                : String(cField);
            const canon = canonicalizePropertyCondition(rawCond);
            if (canon) {
              out.property_condition = canon;
              break;
            }
          }
        }
      }

      for (const [k, val] of Object.entries(node)) {
        if (SKIP_NEXT_DATA_KEYS.test(k)) continue;
        if (val && typeof val === 'object') visit(val, depth + 1);
      }
    }

    visit(primaryRoot, 0);
    if (out.energy_min && out.energy_max && out.energy_max < out.energy_min) {
      out.energy_min = null;
      out.energy_max = null;
    }
    return out;
  }

  function isSearchOrIndexPage(url, title, ldObjects) {
    const lowUrl = String(url || '').toLowerCase();
    const lowTitle = String(title || '').toLowerCase();

    // 1. URLs explicites de pages de résultats de recherche (SeLoger AVIV, Leboncoin, Bien'ici, etc.)
    if (/\/classified-search\b/i.test(lowUrl)) return true;
    if (/\/(recherche|search|resultats)\b/i.test(lowUrl) && !/\/(annonce|ad|bien|detail)\b/i.test(lowUrl)) {
      return true;
    }
    if (/\/list\.htm/i.test(lowUrl)) return true;
    if (/selogerneuf\.com\/immobilier\/(achat|neuf)\//i.test(lowUrl) && !/\/annonces?\//i.test(lowUrl)) {
      return true;
    }

    // 2. Titre typique d'une page de résultats ("1 185 appartements à vendre...", "42 annonces...")
    if (/^\s*\d[\d\s\u00A0\u202F]*\s+(?:appartements|maisons|biens|annonces|programmes|logements|résultats|resultats)\b/i.test(lowTitle)) {
      return true;
    }
    if (/^(?:achat|vente)\s+appartements?\s+[àa]\s+/i.test(lowTitle) && !/\d+\s*m²/i.test(lowTitle)) {
      return true;
    }

    // 3. JSON-LD de type liste/recherche sans fiche individuelle
    const hasSearchLd = ldObjects.some((o) => /SearchResultsPage|ItemList/i.test(String(o?.['@type'] || '')));
    const hasSingleLd = ldObjects.some((o) =>
      /RealEstateListing|Apartment|Residence|SingleFamilyResidence|Product|Offer/i.test(String(o?.['@type'] || ''))
    );
    if (hasSearchLd && !hasSingleLd) return true;

    return false;
  }

  function parseFrenchPrice(text) {
    // Ex: "161 767 €", "235.000€", "235000 €" — ignore €/m², €/mois, €/an
    const matches = [...text.matchAll(/\b([1-9]\d{1,2}(?:[\s\u00A0\u202F.]\d{3})+|\d{5,7})\s*€(?!\s*\/\s*(?:m²|m2|mois|an))/gi)];
    for (const m of matches) {
      const n = parseInt(m[1].replace(/[^\d]/g, ''), 10);
      if (n >= 55000 && n <= 1200000) return n;
    }
    return null;
  }

  function parseSurface(text) {
    const m = text.match(/\b(\d{2,3}(?:[.,]\d{1,2})?)\s*m[²2](?!\w)/i);
    if (!m) return null;
    const v = parseFloat(m[1].replace(',', '.'));
    return v >= 15 && v <= 180 ? v : null;
  }

  function parseRooms(text) {
    const m = text.match(/\b([1-6])\s*pi[èe]ces?\b/i) || text.match(/\b[TF]([1-6])\b/);
    return m ? parseInt(m[1], 10) : null;
  }

  function parseBedrooms(text) {
    const m = text.match(/\b([0-5])\s*chambres?\b/i);
    if (m) return parseInt(m[1], 10);
    if (/\bune\s+chambre\b/i.test(text)) return 1;
    return null;
  }

  function parseFloor(text) {
    if (/\b(?:rez-de-chauss[ée]e|rdc)\b/i.test(text)) return 'RDC';
    const m = text.match(/\b(\d{1,2})\s*(?:er|e|[èe]me)?\s*[ée]tage\b/i);
    return m ? `${m[1]}e étage` : null;
  }

  function parseConstructionYear(text) {
    const s = String(text || '');
    const patterns = [
      /(?:ann[ée]e\s+de\s+construction|ann[ée]e\s+construction)\s*[:\-]?\s*\n?\s*(18\d{2}|19\d{2}|20[0-3]\d)\b/i,
      /(?:construit[e]?\s+en|construction\s*(?:en|:)|b[âa]ti[e]?\s+en)\s*(18\d{2}|19\d{2}|20[0-3]\d)\b/i,
      /(?:immeuble|r[ée]sidence|copropri[ée]t[ée])\s+(?:construit[e]?\s+en|datant\s+de|des\s+ann[ée]es|de)\s+(18\d{2}|19\d{2}|20[0-2]\d)\b/i,
      /\bdatant\s+de\s+(18\d{2}|19\d{2}|20[0-2]\d)\b/i,
      /livraison[^0-9\n€]{0,25}(202[5-9]|203\d)\b/i,
    ];
    for (const re of patterns) {
      const m = s.match(re);
      if (m) {
        const y = parseInt(m[1], 10);
        if (y >= 1800 && y <= 2035) return y;
      }
    }
    return null;
  }

  /**
   * Extrait rigoureusement le système de chauffage (mode individuel/collectif + énergie)
   * depuis les champs structurés, les libellés multi-lignes SeLoger/Leboncoin ou la description.
   */
  function parseHeatingFromText(text, structured = null) {
    let mode = structured?.heating_mode || detectHeatingMode(structured?.heating_type) || null;
    let energy = structured?.heating_energy || detectHeatingEnergy(structured?.heating_type) || null;
    if (mode && energy) return formatHeatingType(mode, energy);

    const s = String(text || '');
    // 1. Libellés structurés multi-lignes (SeLoger / Leboncoin Critères : "Type de chauffage\nChauffage central", "Sources d'énergie\nGaz", "Mode de chauffage\nGaz")
    const labeledRe = /(?:^|\n)\s*(?:type\s+de\s+chauffage|mode\s+de\s+chauffage|syst[èe]me\s+de\s+chauffage|[ée]nergie\s+de\s+chauffage|sources?\s+d['’][ée]nergie|chauffage)\s*[:\-]?\s*(?:\n\s*)?([^\n.;]{2,65})/gi;
    for (const m of s.matchAll(labeledRe)) {
      const val = (m[1] || '').split(/eau\s+chaude|\becs\b|dpe|diagnostic/i)[0];
      if (!mode) mode = detectHeatingMode(val);
      if (!energy) energy = detectHeatingEnergy(val);
      if (mode && energy) return formatHeatingType(mode, energy);
    }

    // 2. Clauses en texte libre ancrées strictement sur des termes de chauffage (sans jamais capter "plaques électriques" / "volets électriques")
    const clauseRe = /(?:chauffage|chaudi[èe]re|radiateurs?|convecteurs?|pompe\s+[àa]\s+chaleur|r[ée]seau\s+de\s+chaleur|\bcpcu\b|g[ée]othermie|plancher\s+chauffant|tout\s+[ée]lectrique)[^.;\n]{0,65}/gi;
    for (const m of s.matchAll(clauseRe)) {
      const clause = (m[0] || '').split(/eau\s+chaude|\becs\b|dpe|diagnostic|charges/i)[0];
      if (!mode) mode = detectHeatingMode(clause);
      if (!energy) energy = detectHeatingEnergy(clause);
      if (mode && energy) break;
    }

    return formatHeatingType(mode, energy);
  }

  /**
   * Extrait l'état du bien (ex: SeLoger « Performance énergétique → État\nRénovation nécessaire »,
   * Leboncoin « État général : Travaux à prévoir ») en rejetant les mentions légales
   * (« État des risques », « État futur d'achèvement », etc.).
   */
  function parsePropertyCondition(text, structured = null) {
    if (structured?.property_condition) {
      const canon = canonicalizePropertyCondition(structured.property_condition);
      if (canon) return canon;
    }
    const s = String(text || '');
    const lines = s
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i];
      const low = line
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');

      // Format multi-lignes SeLoger : "État" puis ligne suivante "Rénovation nécessaire"
      if (/^(?:etat|etat\s+du\s+bien|etat\s+general|etat\s+interieur)\s*:?$/.test(low)) {
        if (i + 1 < lines.length) {
          const canon = canonicalizePropertyCondition(lines[i + 1]);
          if (canon) return canon;
        }
        continue;
      }

      // Format inline : "État : Rénovation nécessaire", "État général : Travaux à prévoir"
      const m = line.match(/^[ée]tat(?:\s+(?:du\s+bien|g[ée]n[ée]ral|int[ée]rieur))?\s*[:\-–]\s*(.{2,64})$/i);
      if (m) {
        const canon = canonicalizePropertyCondition(m[1]);
        if (canon) return canon;
      }
    }

    // Repli prudent sur la description libre : uniquement mentions explicites de rénovation / travaux
    const norm = s
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    if (/renovation\s+(?:necessaire|complete\s+a\s+prevoir|totale\s+a\s+prevoir)/.test(norm)) {
      return 'Rénovation nécessaire';
    }
    if (
      !/\b(?:sans|aucun|pas\s+de)\s+travaux\b/.test(norm) &&
      /(?:travaux\s+de\s+renovation\s+a\s+prevoir|gros\s+travaux\s+a\s+prevoir|(?:appartement|bien|logement)\s+a\s+renover|a\s+renover\s+(?:entierement|completement))/.test(norm)
    ) {
      return 'Travaux à prévoir';
    }
    if (/\ba\s+rafraichir\b|rafraichissement\s+a\s+prevoir/.test(norm)) {
      return 'À rafraîchir';
    }
    return null;
  }

  const AGENCY_ADDRESS_NOISE =
    /si[èe]ge\s+social|agence|mandataire|rcs\b|siret|carte\s+pro|cpi\s*\d|m[ée]diateur|cnil|digital\s+classifieds|mentions\s+l[ée]gales|sas\s|sarl\s|eurl\s/i;

  const STREET_REGEX =
    /((?:\d{1,4}(?:\s*(?:bis|ter|quater|[a-z]|[-–]\s*\d{1,4}))?\s+)?(?:rue|avenue|av\.?|boulevard|bd\.?|all[ée]e|impasse|place|pl\.?|cours|quai|chemin|passage|square|sq\.?|villa|sentier|route|voie|esplanade|promenade|parvis|faubourg|cit[ée]|mail)\s+[A-Za-zÀ-ÿ0-9'’\-]+(?:\s+[A-Za-zÀ-ÿ0-9'’\-]+){0,6})\s*,?\s*((?:750\d{2}|9[1-5]\d{3}|77\d{3}|78\d{3}|(?:0[1-9]|[1-8]\d)\d{3}))(?:\s+([A-ZÉÈÊÀÂÇÎÏÔÙÛ][A-Za-zÀ-ÿ'’\-]+(?:[\-\s][A-Za-zÀ-ÿ'’]+){0,3}))?/i;

  function parseFrenchStreetAddress(bodyText, preferredPostal) {
    // 1. Priorité maximale : bloc "Quartier" / "Localisation" / "Adresse" (SeLoger, SeLoger Neuf, Bien'ici)
    const sectionMatch = bodyText.match(
      /(?:^|\n)\s*(?:Quartier|Localisation|Adresse(?:\s+du\s+programme|\s+du\s+bien)?|Situation)\s*\n+((?:[^\n]*\n?){1,3})/i
    );
    if (sectionMatch) {
      const block = sectionMatch[1]
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !AGENCY_ADDRESS_NOISE.test(l));
      for (const line of block) {
        const m = line.match(STREET_REGEX);
        if (m && isValidFrenchPostalCode(m[2])) {
          return {
            raw_address: m[1].trim(),
            postal_code: m[2],
            commune: m[3] && !isJunkCommune(m[3]) ? m[3].trim() : POSTAL_TO_COMMUNE[m[2]] || '',
          };
        }
      }
    }

    // 1b. En-tête de fiche programme neuf (ex: SeLoger Neuf "VILLA FLORA\n5 Rue du Rhin, 93110 Rosny-sous-Bois")
    const topLines = bodyText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean)
      .slice(0, 20);
    for (const line of topLines) {
      if (line.length < 10 || line.length > 140 || AGENCY_ADDRESS_NOISE.test(line)) continue;
      const m = line.match(STREET_REGEX);
      if (m && isValidFrenchPostalCode(m[2])) {
        if (preferredPostal && m[2].slice(0, 2) !== preferredPostal.slice(0, 2)) continue;
        return {
          raw_address: m[1].trim(),
          postal_code: m[2],
          commune: m[3] && !isJunkCommune(m[3]) ? m[3].trim() : POSTAL_TO_COMMUNE[m[2]] || '',
        };
      }
    }

    // 2. Sélecteurs DOM dédiés (microdata, testids SeLoger / Bien'ici / promoteurs)
    const domNodes = document.querySelectorAll(
      '[itemprop="streetAddress"], [data-testid*="address" i], [data-testid*="location" i], [class*="address" i]'
    );
    for (const node of domNodes) {
      const txt = (node.innerText || node.textContent || '').replace(/\s+/g, ' ').trim();
      if (!txt || txt.length > 150 || AGENCY_ADDRESS_NOISE.test(txt)) continue;
      const m = txt.match(STREET_REGEX);
      if (m && isValidFrenchPostalCode(m[2])) {
        if (preferredPostal && m[2].slice(0, 2) !== preferredPostal.slice(0, 2)) continue;
        return {
          raw_address: m[1].trim(),
          postal_code: m[2],
          commune: m[3] && !isJunkCommune(m[3]) ? m[3].trim() : POSTAL_TO_COMMUNE[m[2]] || '',
        };
      }
    }

    // 3. Parcours ligne par ligne du texte complet (en écartant les pieds de page / adresses d'agence)
    const lines = bodyText.split(/\r?\n/);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i].trim();
      if (line.length < 12 || line.length > 140) continue;
      const prevLine = i > 0 ? lines[i - 1] : '';
      if (AGENCY_ADDRESS_NOISE.test(line) || AGENCY_ADDRESS_NOISE.test(prevLine)) continue;
      const m = line.match(STREET_REGEX);
      if (m && isValidFrenchPostalCode(m[2])) {
        if (preferredPostal && m[2] !== preferredPostal) continue;
        return {
          raw_address: m[1].trim(),
          postal_code: m[2],
          commune: m[3] && !isJunkCommune(m[3]) ? m[3].trim() : POSTAL_TO_COMMUNE[m[2]] || '',
        };
      }
    }

    return null;
  }

  function parsePostalAndCommune(headerText, fullBodyText, rawUrl, ldObjects, structured) {
    // Localisation issue des données structurées du programme (SeLoger Neuf) : elle fait foi.
    // Le texte de la page contient l'adresse du bureau de vente du promoteur, à ne jamais utiliser.
    if (structured.location_locked && structured.postal_code) {
      return {
        postal_code: structured.postal_code,
        commune: structured.commune || POSTAL_TO_COMMUNE[structured.postal_code] || '',
        district: structured.district || '',
        raw_address: structured.raw_address || null,
      };
    }
    let postal_code = '';
    let commune = '';
    let district = structured.district || '';
    let raw_address = structured.raw_address || null;

    // 1. JSON-LD
    for (const obj of ldObjects) {
      const addr = obj?.address || obj?.itemOffered?.address;
      if (addr?.postalCode && isValidFrenchPostalCode(String(addr.postalCode))) {
        postal_code = String(addr.postalCode);
        if (addr.addressLocality && !isJunkCommune(addr.addressLocality)) {
          commune = String(addr.addressLocality).trim();
        }
        if (!raw_address && addr.streetAddress) {
          raw_address = String(addr.streetAddress).trim();
        }
        break;
      }
    }

    // 2. __NEXT_DATA__
    if (!postal_code && structured.postal_code) postal_code = structured.postal_code;
    if (!commune && structured.commune && !isJunkCommune(structured.commune)) commune = structured.commune;

    // 3. URL canonique (très fiable sur SeLoger : .../noisy-le-sec-93130/ID)
    const fromUrl = extractLocationFromUrl(rawUrl);
    if (!postal_code && fromUrl.postal_code) postal_code = fromUrl.postal_code;
    if ((!commune || isJunkCommune(commune)) && fromUrl.commune) commune = fromUrl.commune;

    // 4. Adresse exacte dans le bloc "Quartier" ou la fiche (ex : "36 rue Desgranges, 93100 Montreuil")
    const streetHit = parseFrenchStreetAddress(fullBodyText, postal_code);
    if (streetHit) {
      if (!raw_address && streetHit.raw_address) raw_address = streetHit.raw_address;
      if (!postal_code || (!POSTAL_TO_COMMUNE[postal_code] && POSTAL_TO_COMMUNE[streetHit.postal_code])) {
        postal_code = streetHit.postal_code;
      }
      if ((!commune || isJunkCommune(commune)) && streetHit.commune) {
        commune = streetHit.commune;
      }
    }

    // 5. Motif explicite "Quartier, Commune (93130)" ou "Commune (93130)"
    const parenMatch = headerText.match(
      /([A-ZÉÈÊÀÂÇÎÏÔÙÛ][A-Za-zÀ-ÿ'’\- ]{1,42})\s*\(\s*((?:0[1-9]|[1-8]\d|9[0-5])\d{3})\s*\)/
    );
    if (parenMatch && isValidFrenchPostalCode(parenMatch[2])) {
      if (!postal_code) postal_code = parenMatch[2];
      const beforeParen = parenMatch[1].trim();
      const commaParts = beforeParen.split(',').map((s) => s.trim()).filter(Boolean);
      const cityPart = commaParts[commaParts.length - 1];
      if (commaParts.length >= 2 && !district) {
        const qPart = commaParts[commaParts.length - 2].replace(/^.*(?:[ée]tage|m²|pi[èe]ces?|chambres?)\s*/i, '').trim();
        if (qPart && !isJunkCommune(qPart)) district = qPart;
      }
      if ((!commune || isJunkCommune(commune)) && cityPart && !isJunkCommune(cityPart)) {
        commune = cityPart;
      }
    }

    // 5b. Format Leboncoin "Commune 93160" ou "Commune 93160 Quartier" (sans parenthèses)
    if (!postal_code) {
      const lbcLoc = headerText.match(
        /([A-ZÉÈÊÀÂÇÎÏÔÙÛ][A-Za-zÀ-ÿ'’\-]{2,32}(?:[\-\s][A-Za-zÀ-ÿ'’]{2,20}){0,3})\s+(750\d{2}|9[1-5]\d{3}|77\d{3}|78\d{3})(?!\d)(?!\s*(?:€|eur|\/\s*m))(?:\s+([A-ZÉÈÊÀÂÇÎÏÔÙÛ][A-Za-zÀ-ÿ'’\- ]{2,30}))?/
      );
      if (lbcLoc && isValidFrenchPostalCode(lbcLoc[2])) {
        postal_code = lbcLoc[2];
        const candCity = lbcLoc[1].trim();
        if ((!commune || isJunkCommune(commune)) && !isJunkCommune(candCity)) {
          commune = candCity;
        }
        if (!district && lbcLoc[3] && !isJunkCommune(lbcLoc[3].trim())) {
          district = lbcLoc[3].trim();
        }
      }
    }

    // 6. Fallback strict "93130 Noisy-le-Sec" (sans jamais matcher un prix comme 165000 €)
    if (!postal_code) {
      const m2 = headerText.match(
        /(?<!\d)(750\d{2}|9[1-5]\d{3}|77\d{3}|78\d{3})(?!\d)(?!\s*(?:€|eur|\/\s*m))\s+([A-ZÉÈÊÀÂÇÎÏÔÙÛ][A-Za-zÀ-ÿ'’\-]{2,32}(?:[\-\s][A-Za-zÀ-ÿ'’]{2,20}){0,3})/
      );
      if (m2 && isValidFrenchPostalCode(m2[1])) {
        postal_code = m2[1];
        const cand = m2[2].trim();
        if ((!commune || isJunkCommune(commune)) && !isJunkCommune(cand)) {
          commune = cand;
        }
      }
    }

    // 7. Dernier recours sur code postal isolé (ex : 93130) + dictionnaire IDF
    if (!postal_code) {
      const m3 = headerText.match(/(?<!\d)(750\d{2}|9[1-5]\d{3}|77\d{3}|78\d{3})(?!\d)(?!\s*(?:€|eur|\/\s*m))/);
      if (m3 && isValidFrenchPostalCode(m3[1])) {
        postal_code = m3[1];
      }
    }

    // Nettoyage final garanti via POSTAL_TO_COMMUNE si commune absente ou polluée
    if (postal_code && POSTAL_TO_COMMUNE[postal_code]) {
      if (!commune || isJunkCommune(commune)) {
        commune = POSTAL_TO_COMMUNE[postal_code];
      }
    } else if (isJunkCommune(commune)) {
      commune = fromUrl.commune || '';
    }

    return { postal_code, commune, district, raw_address };
  }

  function normalizeEligibilityTag(raw) {
    const clean = String(raw || '').trim();
    if (!clean || clean.length > 40) return null;
    const low = clean
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    if (/tva\s*(?:a\s*)?5[.,]5|tva\s+reduite/.test(low)) return 'TVA 5,5%';
    if (/\bbrs\b|bail\s+reel\s+solidaire/.test(low)) return 'BRS';
    if (/\bptz\b|pret\s+a\s+taux\s+zero/.test(low)) return 'PTZ';
    if (/\blmnp\b/.test(low)) return 'LMNP';
    if (/\blli\b|logement\s+locatif\s+intermediaire/.test(low)) return 'LLI';
    if (/jeanbrun/.test(low)) return 'Jeanbrun';
    if (/pinel/.test(low)) return 'Pinel';
    if (/re\s*2020/.test(low)) return 'RE 2020';
    if (/nf\s+habitat/.test(low)) return 'NF Habitat';
    if (/denormandie/.test(low)) return 'Denormandie';
    if (/malraux/.test(low)) return 'Malraux';
    return null;
  }

  function parseDeliveryDate(text, structured = null) {
    if (structured?.delivery_date && String(structured.delivery_date).trim().length >= 3) {
      return String(structured.delivery_date).trim();
    }
    const s = String(text || '');
    const m = s.match(
      /(?:^|\n)\s*(?:date\s+de\s+)?livraison\s*[:\-–]?\s*(?:\r?\n\s*)?([^\n]{3,45})/i
    );
    if (m) {
      const val = m[1].trim();
      if (
        /(?:trimestre|semestre|imm[ée]diate|202[5-9]|203\d|\bT[1-4]\b|janvier|f[ée]vrier|mars|avril|mai|juin|juillet|ao[ûu]t|septembre|octobre|novembre|d[ée]cembre)/i.test(
          val
        )
      ) {
        return val;
      }
    }
    return null;
  }

  function parseConstructionStage(text, structured = null) {
    if (structured?.construction_stage && String(structured.construction_stage).trim().length >= 3) {
      return String(structured.construction_stage).trim();
    }
    const s = String(text || '');
    const m = s.match(/(?:^|\n)\s*avancement\s*[:\-–]?\s*(?:\r?\n\s*)?([^\n]{3,45})/i);
    if (m) {
      const val = m[1].trim();
      if (!/^([ée]ligibilit[ée]|livraison|prix|surface)/i.test(val)) {
        return val;
      }
    }
    return null;
  }

  function parseEligibilityTags(text, structured = null) {
    const tags = [];
    const pushTag = (raw) => {
      const norm = normalizeEligibilityTag(raw);
      if (norm && !tags.includes(norm)) tags.push(norm);
    };
    if (Array.isArray(structured?.eligibility_tags)) {
      for (const t of structured.eligibility_tags) pushTag(t);
    }

    const lines = String(text || '')
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);
    for (let i = 0; i < lines.length; i += 1) {
      const low = lines[i]
        .toLowerCase()
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '');
      let scope = '';
      if (/^(?:eligibilite|dispositifs?)\s*:?$/.test(low)) {
        // Collecte les badges qui suivent jusqu'au prochain libellé de section (max 6 lignes)
        const slice = [];
        for (let j = i + 1; j < Math.min(lines.length, i + 7); j += 1) {
          if (/^(?:description|les\s+biens|appartement|studio|lots|localisation|quartier|contacter|voir\s+le|brochure|plan)/i.test(lines[j])) {
            break;
          }
          slice.push(lines[j]);
        }
        scope = slice.join(' | ');
      } else if (/^(?:eligibilite|dispositifs?)\s*[:\-]/.test(low)) {
        scope = lines[i].split(/[:\-]/).slice(1).join(' ');
      }
      if (!scope) continue;
      for (const token of scope.split(/[|•·/]+|,\s+/)) {
        pushTag(token);
      }
      // Scan direct de motifs composites ("TVA 5,5%", "RE 2020", "Bail Réel Solidaire")
      const directPatterns = [
        /tva\s*(?:[àa]\s*)?5[.,]5\s*%?/i,
        /tva\s+r[ée]duite/i,
        /\bbrs\b|bail\s+r[ée]el\s+solidaire/i,
        /\bptz\b|pr[êe]t\s+[àa]\s+taux\s+z[ée]ro/i,
        /\blmnp\b/i,
        /\blli\b/i,
        /\bjeanbrun\b/i,
        /\bpinel\b/i,
        /\bre\s*2020\b/i,
        /\bnf\s+habitat\b/i,
        /\bdenormandie\b/i,
      ];
      for (const re of directPatterns) {
        const hit = scope.match(re);
        if (hit) pushTag(hit[0]);
      }
      if (tags.length > 0) break;
    }

    // Sécurité : si TVA 5,5% ou BRS est explicitement mentionné ailleurs sur un programme neuf
    const fullStr = String(text || '');
    if (!tags.includes('TVA 5,5%') && /tva\s*(?:[àa]\s*)?5[.,]5\s*%/i.test(fullStr)) {
      tags.push('TVA 5,5%');
    }
    if (!tags.includes('BRS') && /\bbrs\b|bail\s+r[ée]el\s+solidaire/i.test(fullStr)) {
      tags.push('BRS');
    }

    return tags;
  }

  /**
   * Extrait spécifiquement les informations du lot T2 (2 pièces) sur une fiche programme SeLoger Neuf
   * (ex: "APPARTEMENT 2 PIÈCES  À partir de 235 700 € ... Appartement 2 pièces | 235 700 € | 45 m² | Jardin 38m² • Ascenseur"
   * ou vignette synthèse "T2 - 45m²  235 700 €").
   * Ne tombe JAMAIS sur un Studio ("à partir de 198 900 €") si le programme n'a pas de T2.
   */
  function parseSelogerNeufT2FromText(bodyText) {
    const s = String(bodyText || '');
    const candidates = [];

    // 1. Ligne détaillée de lot déplié : "Appartement 2 pièces \n 235 700 € \n Soit 5 227 €/m² \n 45 m² \n Jardin 38m² • Ascenseur"
    const detailedRe =
      /appartement\s+2\s+pi[èe]ces[\s\S]{0,60}?([1-9]\d{1,2}[\s\u00A0\u202F]\d{3})\s*€(?!\s*\/\s*m)[\s\S]{0,80}?(\d{2}(?:[.,]\d{1,2})?)\s*m[²2]([^\n]{0,120}(?:\n[^\n]{0,80})?)/gi;
    for (const m of s.matchAll(detailedRe)) {
      const price = parseInt(m[1].replace(/[^\d]/g, ''), 10);
      const surf = parseFloat(m[2].replace(',', '.'));
      if (price >= 90000 && price <= 950000 && surf >= 25 && surf <= 95) {
        const tail = String(m[3] || '');
        const cutTail = tail.split(/appartement\s+[1-6]\s+pi[èe]ces|studio|t[1-6]\s*[-–]|voir\s+le\s+bien/i)[0];
        candidates.push({
          priority: 1,
          price,
          surface_m2: surf,
          has_balcony: /\b(jardin|terrasse|balcon|loggia)\b/i.test(cutTail) ? true : null,
          has_elevator: /\bascenseur\b/i.test(cutTail) ? true : null,
          has_parking: /\b(parking|box|garage)\b/i.test(cutTail) ? true : null,
          floor: parseFloor(cutTail),
        });
      }
    }

    // 2. Vignette typologie SeLoger Neuf : "T2 - 45m² \n 235 700 €" ou "T2 · 45 m² · à partir de 235 700 €"
    const cardRe1 =
      /\bT2\s*[-–·|]\s*(\d{2}(?:[.,]\d{1,2})?)\s*m[²2][\s\S]{0,45}?(?:[àa]\s+partir\s+de\s+)?([1-9]\d{1,2}[\s\u00A0\u202F]\d{3})\s*€(?!\s*\/\s*m)/gi;
    for (const m of s.matchAll(cardRe1)) {
      const surf = parseFloat(m[1].replace(',', '.'));
      const price = parseInt(m[2].replace(/[^\d]/g, ''), 10);
      if (price >= 90000 && price <= 950000 && surf >= 25 && surf <= 95) {
        candidates.push({
          priority: 2,
          price,
          surface_m2: surf,
          has_balcony: null,
          has_elevator: null,
          has_parking: null,
          floor: null,
        });
      }
    }

    // 2b. Variante ordre inverse : "2 pièces ... 45 m² ... 235 700 €"
    const cardRe2 =
      /\b(?:T2|2\s*pi[èe]ces?)\b[^\n€]{0,25}?([1-9]\d{1,2}[\s\u00A0\u202F]\d{3})\s*€(?!\s*\/\s*m)[^\n]{0,40}?(\d{2}(?:[.,]\d{1,2})?)\s*m[²2]/gi;
    for (const m of s.matchAll(cardRe2)) {
      const price = parseInt(m[1].replace(/[^\d]/g, ''), 10);
      const surf = parseFloat(m[2].replace(',', '.'));
      if (price >= 90000 && price <= 950000 && surf >= 25 && surf <= 95) {
        candidates.push({
          priority: 2,
          price,
          surface_m2: surf,
          has_balcony: null,
          has_elevator: null,
          has_parking: null,
          floor: null,
        });
      }
    }

    // 3. Accordéon replié : "APPARTEMENT 2 PIÈCES  À partir de 235 700 €" (prix seul si aucune surface T2 trouvée)
    let accordionPrice = null;
    const accMatch = s.match(
      /appartement\s+2\s+pi[èe]ces[^\n€]{0,45}?(?:[àa]\s+partir\s+de\s+)?([1-9]\d{1,2}[\s\u00A0\u202F]\d{3})\s*€(?!\s*\/\s*m)/i
    );
    if (accMatch) {
      const p = parseInt(accMatch[1].replace(/[^\d]/g, ''), 10);
      if (p >= 90000 && p <= 950000) accordionPrice = p;
    }

    if (candidates.length > 0) {
      candidates.sort((a, b) => a.priority - b.priority || a.price - b.price);
      return { found: true, no_t2_available: false, ...candidates[0] };
    }

    if (accordionPrice != null) {
      // Cherche une surface T2 associée ("T2 - 45m²")
      const surfHit = s.match(/\bT2\s*[-–·|]\s*(\d{2}(?:[.,]\d{1,2})?)\s*m[²2]/i);
      const surf = surfHit ? parseFloat(surfHit[1].replace(',', '.')) : null;
      return {
        found: true,
        no_t2_available: false,
        price: accordionPrice,
        surface_m2: surf && surf >= 25 && surf <= 95 ? surf : null,
        has_balcony: null,
        has_elevator: null,
        has_parking: null,
        floor: null,
      };
    }

    // Si le programme liste clairement d'autres typologies (Studio, T3, T4, T5) sans aucun T2 / 2 pièces -> pas de T2 dispo
    const hasOtherTypologies =
      /\b(?:studio|t1|t3|t4|t5|appartement\s+[1345]\s+pi[èe]ces)\b/i.test(s);
    const mentionsT2 = /\b(?:t2|2\s*pi[èe]ces?)\b/i.test(s);
    return {
      found: false,
      no_t2_available: hasOtherTypologies && !mentionsT2,
      price: null,
      surface_m2: null,
      has_balcony: null,
      has_elevator: null,
      has_parking: null,
      floor: null,
    };
  }

  /** Slug d'URL d'un nom de commune : minuscules sans accents, mots séparés par des tirets. */
  function communeSlug(name) {
    return String(name || '')
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .toLowerCase()
      .replace(/œ/g, 'oe')
      .replace(/æ/g, 'ae')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }

  /**
   * Lieu d'une fiche programme Logic-Immo Neuf, lu dans son URL (`/programme-immobilier-<commune>-<code postal>-<id>`).
   * C'est la seule localisation sûre de ces fiches : leur texte et leurs données structurées donnent aussi l'adresse du
   * promoteur (« A propos de … — 5 rue …, 92200 Neuilly-sur-Seine »). `null` hors fiche programme Logic-Immo Neuf.
   */
  function logicImmoLocationFromUrl(rawUrl) {
    try {
      const u = new URL(rawUrl);
      if (!hostMatches(u.hostname.toLowerCase(), 'neuf.logic-immo.com')) return null;
      const path = u.pathname.toLowerCase().replace(/\/+$/, '');
      if (!isLogicImmoNeufProgramPath(path)) return null;
      const m = path.match(
        /^\/programme-immobilier-([a-z0-9-]+?)-(\d{5})-(?:\d+|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/
      );
      if (!m || !isValidFrenchPostalCode(m[2])) return null;
      const known = POSTAL_TO_COMMUNE[m[2]];
      const commune = known && communeSlug(known) === m[1] ? known : prettifyCommuneSlug(m[1]);
      return { postal_code: m[2], commune, slug: m[1] };
    } catch (_) {
      return null;
    }
  }

  /**
   * Retire du texte d'une fiche Logic-Immo Neuf les blocs du promoteur : « ESPACE 2 PROMOTION / Découvrir ce
   * promoteur », « A propos de … » (nom, adresse du siège, « Voir la fiche du promoteur »), « Poser ma question au
   * promoteur », « Proposé par … ». Leur adresse n'est jamais celle du programme.
   */
  function stripLogicImmoPromoterBlocks(text) {
    const lines = String(text || '').split(/\r?\n/);
    const norm = (l) => String(l || '').replace(/\s+/g, ' ').trim();
    const out = [];
    for (let i = 0; i < lines.length; i += 1) {
      const l = norm(lines[i]);
      // « A propos de <promoteur> » … « Voir la fiche du promoteur » (8 lignes au plus) ; jamais « À propos de ce
      // programme » (description du programme)
      if (/^[àa]\s+propos\s+d(?:e|u|es|['’])\s*/i.test(l) && !/\b(?:ce|du|de\s+la|cette)\s+(?:programme|r[ée]sidence|projet|logement)\b/i.test(l)) {
        let end = -1;
        for (let j = i + 1; j < Math.min(lines.length, i + 9); j += 1) {
          if (/^voir\s+la\s+fiche\s+du\s+promoteur$/i.test(norm(lines[j]))) {
            end = j;
            break;
          }
        }
        if (end > 0) {
          i = end;
          continue;
        }
      }
      if (/^(?:d[ée]couvrir\s+ce\s+promoteur|voir\s+la\s+fiche\s+du\s+promoteur)$/i.test(l)) {
        // Nom du promoteur juste au-dessus (« ESPACE 2 PROMOTION »)
        if (out.length && norm(out[out.length - 1]).length <= 60) out.pop();
        continue;
      }
      if (/^poser\s+ma\s+question\s+au\s+promoteur$/i.test(l)) {
        i += 1; // « Planning de livraison, rendez-vous en point de vente… »
        continue;
      }
      if (/^propos[ée]\s+par$/i.test(l)) {
        i += 1; // nom du promoteur
        continue;
      }
      out.push(lines[i]);
    }
    return out.join('\n');
  }

  /**
   * Texte des cartes d'AUTRES programmes affichées sur une fiche (sponsorisées, « programmes proches », autres
   * programmes du promoteur) : chaque carte est le plus grand bloc autour d'un lien vers une autre fiche programme qui
   * ne contient aucun autre programme. Leur prix et leurs typologies ne sont jamais ceux du programme ouvert.
   */
  function foreignProgrammeCardTexts(currentUrl, textOf = (el) => String(el.innerText || el.textContent || '')) {
    if (typeof document === 'undefined' || !document.querySelectorAll) return [];
    const current = canonicalizeListingUrl(currentUrl);
    const out = [];
    const seenBlocks = new Set();
    // Titre de la fiche ouverte : une carte d'un autre programme ne le contient jamais. Sans ce garde-fou, une fiche
    // sans lien vers elle-même et une seule carte étrangère verrait tout son contenu (<main>) pris pour cette carte.
    const pageTitle = document.querySelector('h1');
    for (const a of document.querySelectorAll('a[href]')) {
      if (!isIndividualListingHref(a.href)) continue;
      const canon = canonicalizeListingUrl(a.href);
      if (canon === current) continue;
      let best = a;
      for (let el = a, up = 0; el.parentElement && el.parentElement !== document.body && up < 10; up += 1) {
        const parent = el.parentElement;
        if (/^(?:MAIN|HTML)$/i.test(parent.tagName || '')) break;
        if (pageTitle && typeof parent.contains === 'function' && parent.contains(pageTitle)) break;
        if (String(parent.textContent || '').length > 2500) break;
        const programmes = new Set(listingAnchorsWithin(parent).map((x) => canonicalizeListingUrl(x.href)));
        if (programmes.size > 1 || programmes.has(current)) break;
        best = parent;
        el = parent;
      }
      if (seenBlocks.has(best)) continue;
      seenBlocks.add(best);
      const t = String(textOf(best) || '').trim();
      if (t.length >= 3) out.push(t);
    }
    return out;
  }

  const LINE_BREAK_TAGS = new Set([
    'ADDRESS', 'ARTICLE', 'ASIDE', 'BLOCKQUOTE', 'BR', 'DD', 'DETAILS', 'DIV', 'DL', 'DT', 'FIELDSET', 'FIGCAPTION',
    'FIGURE', 'FOOTER', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'HEADER', 'HR', 'LI', 'MAIN', 'OL', 'P', 'SECTION',
    'SUMMARY', 'TABLE', 'TBODY', 'THEAD', 'TFOOT', 'TR', 'UL',
  ]);

  /**
   * Texte d'un élément AVEC son contenu masqué (accordéon de lots replié, onglet non affiché), découpé en lignes comme
   * `innerText` : un saut de ligne autour des blocs, « · » entre les cellules d'un tableau. Scripts et styles exclus.
   */
  function textWithLineBreaks(root, maxLen = 65000) {
    const parts = [];
    let len = 0;
    const walk = (node) => {
      if (len > maxLen || !node) return;
      if (node.nodeType === 3) {
        // Les espaces seuls comptent (« <span>2 pièces</span> <span>41 m²</span> ») : jamais de mots collés
        const t = String(node.data || '').replace(/\s+/g, ' ');
        if (t) {
          parts.push(t);
          len += t.length;
        }
        return;
      }
      if (node.nodeType !== 1) return;
      const tag = String(node.tagName || '').toUpperCase();
      if (/^(?:SCRIPT|STYLE|NOSCRIPT|TEMPLATE|SVG|IFRAME)$/.test(tag)) return;
      const block = LINE_BREAK_TAGS.has(tag);
      const cell = tag === 'TD' || tag === 'TH';
      if (block) parts.push('\n');
      for (const child of node.childNodes || []) walk(child);
      if (block) parts.push('\n');
      else if (cell) parts.push(' · ');
    };
    walk(root);
    return parts
      .join('')
      .replace(/[ \t]*\n\s*/g, '\n')
      .replace(/(?: · )+\n/g, '\n')
      .trim();
  }

  /**
   * Texte d'une fiche Logic-Immo Neuf prêt pour la lecture des lots : sans les cartes d'autres programmes ni les blocs
   * du promoteur. `withHidden` : contenu masqué compris (lots dans un accordéon replié).
   */
  function logicImmoProgrammeText(rawUrl, withHidden) {
    const textOf = withHidden
      ? (el) => textWithLineBreaks(el)
      : (el) => String(el.innerText || el.textContent || '');
    let text = String(textOf(document.body || {}) || '').slice(0, 65000);
    for (const cardText of foreignProgrammeCardTexts(rawUrl, textOf)) {
      text = text.split(cardText).join('\n');
    }
    return stripLogicImmoPromoterBlocks(text);
  }

  /**
   * Lots T2 (2 pièces) d'une fiche programme neuf lus dans le texte de la page, quelle que soit la mise en page :
   * ligne de lot (« Lot A12 · 2 pièces · 41,5 m² · 2e étage · 199 000 € »), vignette (« T2 - 45 m² » puis « 235 700 € »),
   * typologie dépliée (« 2 pièces · de 38 à 45 m² · à partir de 188 700 € », marquée `approx`).
   * Jamais une fourchette de typologies (« Du 2 pièces au 4 pièces »), un studio ni un 3 pièces : chaque segment lu
   * s'arrête à la typologie suivante. Renvoie les lots exacts s'il y en a, sinon les typologies, du moins cher au plus
   * cher.
   */
  function parseNeufT2LotsFromText(text) {
    const s = String(text || '').replace(/[   ]/g, ' ');
    const TYPO_RE =
      /\b(?:studios?|t[1-6]\b|f[1-6]\b|[1-6]\s?pi[èe]ces?\b|(?:une|deux|trois|quatre|cinq)\s+pi[èe]ces\b|appartement\s+[1-6]\s+pi[èe]ces?\b)/gi;
    const isT2 = (m) => /^(?:t2|f2|2\s?pi[èe]ces?|deux\s+pi[èe]ces|appartement\s+2\s+pi[èe]ces?)$/i.test(m.trim());
    const RANGE_RE = /\b(?:du|de)?\s*(?:studios?|t\d|f\d|\d\s?pi[èe]ces?)\s+(?:au|à|a)\s+(?:t\d|f\d|\d\s?pi[èe]ces?)\b/i;
    const markers = [];
    for (const m of s.matchAll(TYPO_RE)) markers.push({ start: m.index, end: m.index + m[0].length, t2: isT2(m[0]) });
    const exact = [];
    const approx = [];
    const seen = new Set();
    for (let k = 0; k < markers.length; k += 1) {
      const mk = markers[k];
      if (!mk.t2) continue;
      const lineStart = s.lastIndexOf('\n', mk.start) + 1;
      const lineEndRaw = s.indexOf('\n', mk.end);
      const lineEnd = lineEndRaw < 0 ? s.length : lineEndRaw;
      const line = s.slice(lineStart, lineEnd);
      // Paragraphe descriptif (« Les 2 pièces offrent un séjour de 25 m²… ») : pas une ligne de lot
      if (line.length > 180) continue;
      // « Du 2 pièces au 4 pièces » : fourchette de typologies du programme
      if (RANGE_RE.test(s.slice(Math.max(lineStart, mk.start - 12), Math.min(lineEnd, mk.end + 22)))) continue;
      const prev = markers[k - 1];
      const next = markers[k + 1];
      const segStart = Math.max(lineStart, prev && prev.end <= mk.start ? prev.end : lineStart);
      // Fin : typologie suivante, 5 lignes ou 260 caractères au plus
      let segEnd = Math.min(s.length, mk.end + 260);
      if (next) segEnd = Math.min(segEnd, next.start);
      let nl = mk.end;
      for (let n = 0; n < 5 && nl >= 0 && nl < segEnd; n += 1) nl = s.indexOf('\n', nl + 1);
      if (nl > 0 && nl < segEnd) segEnd = nl;
      const seg = s.slice(segStart, segEnd);

      let price = null;
      let fromPrice = false;
      for (const pm of seg.matchAll(/(?:([àa]\s+partir\s+de|d[èe]s)\s+)?\b([1-9]\d{1,2}(?:[ .]\d{3})+|[1-9]\d{4,5})\s?€(?!\s*\/\s*(?:m|mois|an))/gi)) {
        const before = seg.slice(Math.max(0, pm.index - 28), pm.index);
        if (/(?:frais|[ée]conomi|d[ée]p[ôo]t|r[ée]servation|mensualit|loyer|soit|remise|r[ée]duction|charges?)\s*[^\d€]{0,12}$/i.test(before)) continue;
        const n = parseInt(pm[2].replace(/[^\d]/g, ''), 10);
        if (n >= 90000 && n <= 950000) {
          price = n;
          fromPrice = Boolean(pm[1]);
          break;
        }
      }
      if (price == null) continue;

      let surface = null;
      let rangeSurface = false;
      const rangeM = seg.match(/(\d{2,3}(?:[.,]\d{1,2})?)\s?(?:m²|m2)?\s?(?:à|a|-|–)\s?(\d{2,3}(?:[.,]\d{1,2})?)\s?m[²2]/i);
      if (rangeM) {
        const lo = parseFloat(rangeM[1].replace(',', '.'));
        const hi = parseFloat(rangeM[2].replace(',', '.'));
        if (lo >= 25 && lo <= 95 && hi >= lo && hi <= 120) {
          surface = lo;
          rangeSurface = true;
        }
      }
      if (surface == null) {
        for (const sm of seg.matchAll(/(\d{2,3}(?:[.,]\d{1,2})?)\s?m[²2](?![\w])/gi)) {
          const before = seg.slice(Math.max(0, sm.index - 18), sm.index);
          // Surface d'un extérieur ou d'une annexe, jamais celle du logement
          if (/(?:jardin|terrasse|balcon|loggia|cave|parking|ext[ée]rieur|s[ée]jour|pi[èe]ce\s+de\s+vie)\s*(?:de|:)?\s*$/i.test(before)) continue;
          const v = parseFloat(sm[1].replace(',', '.'));
          if (v >= 25 && v <= 95) {
            surface = v;
            break;
          }
        }
      }
      if (surface == null) continue;
      const perM2 = price / surface;
      if (perM2 < 1500 || perM2 > 15000) continue;
      const key = `${price}|${surface}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const lot = {
        price,
        surface_m2: surface,
        rooms: 2,
        floor: parseFloor(seg),
        has_balcony: /\b(?:jardin|terrasse|balcon|loggia)\b/i.test(seg) ? true : null,
        has_parking: /\b(?:parking|box|garage)\b/i.test(seg) ? true : null,
        approx: fromPrice || rangeSurface,
      };
      (lot.approx ? approx : exact).push(lot);
    }
    const lots = (exact.length ? exact : approx).sort((a, b) => a.price - b.price || a.surface_m2 - b.surface_m2);
    return lots;
  }

  /**
   * Vérifie si une séquence de lettres isolées après un libellé DPE/GES est une échelle complète
   * ("A B C D E F G") plutôt que la classe active du logement.
   */
  function isEnergyScaleLegend(snippet) {
    const letters = String(snippet || '')
      .trim()
      .match(/\b[A-G]\b/g);
    if (!letters || letters.length < 3) return false;
    const joined = letters.slice(0, 7).join('');
    return 'ABCDEFG'.includes(joined);
  }

  /**
   * Extrait la lettre active (A..G) qui suit immédiatement un libellé DPE ou GES,
   * en gérant les parenthèses "(DPE)\nE" et en rejetant les échelles "A B C D E F G".
   */
  function extractLetterAfterEnergyAnchor(text, anchorRe) {
    const s = String(text || '');
    const globalRe = new RegExp(anchorRe.source, anchorRe.flags.includes('g') ? anchorRe.flags : `${anchorRe.flags}g`);
    for (const m of s.matchAll(globalRe)) {
      const after = s.slice(m.index + m[0].length, m.index + m[0].length + 64);
      // Nettoie les séparateurs initiaux (":", "-", espaces, sauts de ligne)
      const trimmed = after.replace(/^[\s:–\-]+/, '');
      if (!trimmed) continue;
      if (isEnergyScaleLegend(trimmed.slice(0, 42))) continue;
      // Lettre isolée A-G (pas suivie d'une lettre alphabétique comme "E" de "En cours" ou "C" de "Consommation")
      const hit = trimmed.match(/^([A-G])(?![A-Za-zÀ-ÿ])/);
      if (hit) {
        return hit[1].toUpperCase();
      }
    }
    return null;
  }

  /**
   * Lit le badge DPE / GES actif directement dans la section "Performance énergétique" du DOM
   * (SeLoger AVIV, Leboncoin, Bien'ici) en excluant les sections "Annonces similaires".
   */
  function extractDpeFromDom() {
    const res = { dpe_letter: null, ges_letter: null };
    if (typeof document === 'undefined' || !document.querySelectorAll) return res;

    const isInsideSimilar = (el) => {
      let cur = el;
      for (let d = 0; cur && d < 8; d += 1) {
        const cls = `${cur.className || ''} ${cur.id || ''} ${cur.getAttribute?.('data-testid') || ''}`;
        if (/similar|recommend|related|nearby|carousel|crosssell/i.test(cls)) return true;
        cur = cur.parentElement;
      }
      return false;
    };

    const pickActiveLetterFromContainer = (container) => {
      if (!container) return null;
      // 1. Nœud explicitement marqué actif / sélectionné / aria-current
      const activeNodes = container.querySelectorAll(
        '[aria-current="true"], [aria-selected="true"], [data-active="true"], [data-selected="true"], [class*="active" i], [class*="selected" i], [class*="current" i], [class*="highlight" i]'
      );
      for (const n of activeNodes) {
        const t = (n.textContent || '').trim();
        if (/^[A-G]$/.test(t)) return t;
      }
      // 2. Attribut explicite data-grade / data-class / aria-label ("Classe énergie E" / "DPE E")
      const labeledNodes = container.querySelectorAll('[aria-label], [title], [data-grade], [data-dpe]');
      for (const n of labeledNodes) {
        const attr = `${n.getAttribute('data-grade') || ''} ${n.getAttribute('data-dpe') || ''} ${n.getAttribute('aria-label') || ''} ${n.getAttribute('title') || ''}`;
        const lm = attr.match(/(?:dpe|classe\s+[ée]nergie|ges|climat|note)\s*[:\-]?\s*([A-G])(?![A-Za-zÀ-ÿ])/i);
        if (lm) return lm[1].toUpperCase();
      }
      // 3. Si le bloc n'affiche qu'UNE SEULE lettre isolée [A-G] (cas exact de SeLoger AVIV : un badge carré "E")
      const leafLetters = [];
      const descendants = container.querySelectorAll('span, div, p, strong, b');
      for (const n of descendants) {
        if (n.children && n.children.length > 0) continue;
        const t = (n.textContent || '').trim();
        if (/^[A-G]$/.test(t)) {
          leafLetters.push(t);
        }
      }
      const unique = [...new Set(leafLetters)];
      if (unique.length === 1) return unique[0];
      return null;
    };

    try {
      // Cherche les sous-blocs libellés "(DPE)" et "(GES)" dans la page (SeLoger AVIV : "Diagnostic de performance énergétique (DPE)")
      const allNodes = document.querySelectorAll('section, div, article, p, h2, h3, h4, span');
      for (const el of allNodes) {
        if (res.dpe_letter && res.ges_letter) break;
        const txt = (el.textContent || '').trim();
        if (!txt || txt.length > 260) continue;
        if (isInsideSimilar(el)) continue;

        if (
          !res.dpe_letter &&
          /diagnostic\s+de\s+performance\s+[ée]nerg[ée]tique\s*\(dpe\)|^classe\s+[ée]nergie\b/i.test(txt)
        ) {
          const scope = el.children && el.children.length > 0 ? el : el.parentElement;
          const letter = pickActiveLetterFromContainer(scope) ||
            extractLetterAfterEnergyAnchor(scope?.innerText || txt, /diagnostic\s+de\s+performance\s+[ée]nerg[ée]tique\s*\(dpe\)|classe\s+[ée]nergie/i);
          if (letter) res.dpe_letter = letter;
        }

        if (
          !res.ges_letter &&
          /indice\s+d['’][ée]mission\s+de\s+gaz[^(\n]{0,35}\(ges\)|^classe\s+climat\b|^gaz\s+[àa]\s+effet\s+de\s+serre\b/i.test(txt)
        ) {
          const scope = el.children && el.children.length > 0 ? el : el.parentElement;
          const letter = pickActiveLetterFromContainer(scope) ||
            extractLetterAfterEnergyAnchor(scope?.innerText || txt, /indice\s+d['’][ée]mission[^(\n]{0,40}\(ges\)|classe\s+climat|gaz\s+[àa]\s+effet\s+de\s+serre/i);
          if (letter) res.ges_letter = letter;
        }
      }
    } catch (_) {}

    return res;
  }

  function parseDpeInfo(text, structured, domDpe = null) {
    const s = String(text || '');
    const kwhMatch = s.match(/\b(\d{2,3})\s*kWh(?:\s*ep)?\s*\/\s*m[²2]/i);
    const gesMatch = s.match(/\b(\d{1,3})\s*kg\s*(?:éq\.?\s*)?CO[2₂]\s*\/\s*m[²2]/i);
    const dpeNumMatch = s.match(/\b(\d{4}[A-Z]\d{7}[A-Z])\b/);

    // Extraction texte stricte (gère "(DPE)\nE", "Classe énergie : E", rejette les échelles "A B C D E F G", ne matche JAMAIS "énergie" seul)
    const textDpe =
      extractLetterAfterEnergyAnchor(
        s,
        /diagnostic\s+de\s+performance\s+[ée]nerg[ée]tique\s*\(dpe\)/i
      ) ||
      extractLetterAfterEnergyAnchor(s, /classe\s+[ée]nergie/i) ||
      extractLetterAfterEnergyAnchor(s, /\bdpe\b\)?/i);

    const textGes =
      extractLetterAfterEnergyAnchor(
        s,
        /indice\s+d['’][ée]mission\s+de\s+gaz\s+[àa]\s+effet\s+de\s+serre\s*\(ges\)/i
      ) ||
      extractLetterAfterEnergyAnchor(s, /classe\s+climat/i) ||
      extractLetterAfterEnergyAnchor(s, /\bges\b\)?/i);

    // Priorité rigoureuse :
    // 1. Badge actif visible dans le bloc "Performance énergétique" du DOM (ce que voit réellement l'utilisateur)
    // 2. Libellé explicite "Diagnostic de performance énergétique (DPE)\nE" du texte principal
    // 3. Champ structuré __NEXT_DATA__ (déjà purgé des annonces similaires)
    // 4. Calcul légal depuis les kWh/m²/an en dernier recours
    let letter =
      domDpe?.dpe_letter ||
      textDpe ||
      structured?.dpe_letter ||
      null;
    const gesLetter =
      domDpe?.ges_letter ||
      textGes ||
      structured?.ges_letter ||
      null;

    const kwh = structured?.dpe_kwh ?? (kwhMatch ? parseFloat(kwhMatch[1]) : null);
    if (!letter && kwh != null) {
      letter = kwh <= 70 ? 'A' : kwh <= 110 ? 'B' : kwh <= 180 ? 'C' : kwh <= 250 ? 'D' : kwh <= 330 ? 'E' : kwh <= 420 ? 'F' : 'G';
    }
    return {
      dpe_letter: letter,
      dpe_kwh: kwh,
      ges_letter: gesLetter,
      ges_kg: structured?.ges_kg ?? (gesMatch ? parseFloat(gesMatch[1]) : null),
      dpe_number: structured?.dpe_number || (dpeNumMatch ? dpeNumMatch[1] : null),
    };
  }

  function stripRenovationFalsePositives(raw) {
    return String(raw || '')
      .toLowerCase()
      .replace(/(?:^|[^a-zà-ÿ])(?:refaite?s?|r[ée]nov[ée]e?s?|remise?s?|enti[èe]rement\s+r[ée]nov[ée]e?s?|comme|[ée]tat)\s+[àa]?\s*neuf\b/gi, ' ')
      .replace(/(?:^|[^a-zà-ÿ])[àa]\s+neuf\b/gi, ' ');
  }

  function detectPropertyType(fullText, title, url, structured, _constructionYear) {
    const cleanText = stripRenovationFalsePositives(`${title}\n${fullText}`);
    const lowUrl = String(url || '').toLowerCase();
    const combined = `${cleanText} ${lowUrl}`;

    // 1. BRS (priorité maximale)
    if (
      structured.is_brs ||
      combined.includes('bail réel solidaire') ||
      combined.includes('bail reel solidaire') ||
      combined.includes('organisme foncier solidaire') ||
      combined.includes('redevance foncière') ||
      combined.includes('redevance fonciere') ||
      combined.includes('redevance ofs') ||
      combined.includes('redevance brs') ||
      combined.includes('coopfonciere') ||
      /\bbrs\b/.test(combined)
    ) {
      return 'neuf_brs';
    }

    // 2. TVA 5,5 % réduite explicite
    if (
      structured.is_tva55 ||
      /tva\s*(?:[àa]\s*)?5[.,]5\s*%?/.test(combined) ||
      /tva\s+r[ée]duite/.test(combined)
    ) {
      return 'neuf_tva55';
    }

    // 3. Neuf / VEFA : uniquement si la mention « neuf » / « VEFA » / « première occupation » est explicite
    // sur la fiche (ou portail exclusivement neuf). Sinon -> strictement Ancien.
    const isNewUrl =
      lowUrl.includes('selogerneuf') ||
      /\/(neuf|programmes?-neufs?)\b/.test(lowUrl) ||
      /(nexity|bouygues-immobilier|kaufmanbroad|cogedim|vinci-immobilier|eiffage-immobilier|icade-immobilier|marignan|altarea|pichet|ogic)\./.test(lowUrl);

    const isNewText =
      /[•·|\-–]\s*neuf\b/.test(cleanText) ||
      /\b(?:appartement|logement|programme|immobilier|achat|bien|immeuble|r[ée]sidence|type\s+de\s+vente)\s*[:\-]?\s*neuf\b/.test(cleanText) ||
      /\b(?:construction|r[ée]sidence)\s+neuve\b/.test(cleanText) ||
      /\bpremi[èe]re\s+occupation\b/.test(cleanText) ||
      /\bvefa\b/.test(cleanText) ||
      /vente\s+en\s+l['’][ée]tat\s+futur/.test(cleanText);

    if (structured.is_new || isNewUrl || isNewText) {
      return 'neuf_vefa';
    }

    return 'ancien';
  }

  function buildCleanTitle(rawTitle, meta) {
    const cleaned = String(rawTitle || '')
      .replace(/\s+/g, ' ')
      .replace(/\s*[\-|•]\s*(?:SeLoger|SeLoger Neuf|Leboncoin|Bien'ici|PAP|Logic-Immo).*$/i, '')
      .trim();

    const looksConcatenated =
      !cleaned ||
      cleaned.length > 92 ||
      /€\s*\/\s*m[²2]|à\s+partir\s+de\s+\d+|(\d[\d\s\u00A0\u202F]{3,}\s*€.*\1)/i.test(cleaned) ||
      (cleaned.match(/•/g) || []).length >= 3;

    if (!looksConcatenated) {
      return cleaned;
    }

    const typeTag =
      {
        neuf_brs: 'BRS',
        neuf_tva55: 'Neuf TVA 5,5 %',
        neuf_vefa: 'Neuf',
        ancien: 'Ancien',
      }[meta.property_type] || '';

    const typo = meta.rooms ? `T${meta.rooms}` : 'Appartement';
    const surf = meta.surface_m2 ? `${meta.surface_m2} m²` : '';
    const ch = meta.bedrooms != null ? ` (${meta.bedrooms} ch.)` : '';
    const loc = meta.district && meta.commune && !meta.district.toLowerCase().includes(meta.commune.toLowerCase())
      ? `${meta.district}, ${meta.commune}`
      : meta.commune || meta.postal_code || '';

    return `${typo} ${typeTag} · ${surf}${ch}${loc ? ` — ${loc}` : ''}`.replace(/\s+/g, ' ').trim();
  }

  function parseFrenchAmount(raw) {
    if (raw == null) return null;
    const clean = String(raw)
      .replace(/[\s\u00A0\u202F]/g, '')
      .replace(',', '.');
    if (!/^\d+(?:\.\d{1,2})?$/.test(clean)) return null;
    const n = parseFloat(clean);
    return Number.isFinite(n) ? n : null;
  }

  const ENERGY_NUM_PAT = '(\\d{1,2}[\\s\\u00A0\\u202F]\\d{3}|\\d{3,4})';
  const ENERGY_BILL_PATTERNS = [
    new RegExp(
      `estimation\\s+de\\s+la\\s+facture\\s+[ée]nerg[ée]tique\\s*[:\\-]?\\s*entre\\s+${ENERGY_NUM_PAT}\\s*(?:€\\s*)?(?:et|[àa]|-|–)\\s*${ENERGY_NUM_PAT}\\s*€(?:\\s*\\/\\s*an|\\s*par\\s+an)?`,
      'i'
    ),
    new RegExp(
      `(?:d[ée]penses?\\s+(?:th[ée]oriques?\\s+)?annuelles?\\s+d['’][ée]nergie|montant\\s+estim[ée]\\s+des\\s+d[ée]penses?\\s+annuelles?\\s+d['’][ée]nergie|facture\\s+[ée]nerg[ée]tique|co[ûu]t\\s+annuel\\s+(?:estim[ée]\\s+)?(?:d['’])?[ée]nergie)[\\s\\S]{0,110}?\\bentre\\s+${ENERGY_NUM_PAT}\\s*(?:€\\s*)?(?:et|[àa]|-|–)\\s*${ENERGY_NUM_PAT}\\s*€`,
      'i'
    ),
    new RegExp(
      `(?:estimation\\s+de\\s+la\\s+facture\\s+[ée]nerg[ée]tique|facture\\s+[ée]nerg[ée]tique)[\\s\\S]{0,60}?\\bde\\s+${ENERGY_NUM_PAT}\\s*(?:€\\s*)?(?:[àa]|et|-|–)\\s*${ENERGY_NUM_PAT}\\s*€`,
      'i'
    ),
  ];

  const COPRO_AMT_PAT = '(\\d{1,2}[\\s\\u00A0\\u202F]\\d{3}(?:[.,]\\d{1,2})?|\\d{2,4}(?:[.,]\\d{1,2})?)';
  const COPRO_OPT_YEAR = '(?:\\s+(?:en\\s+|pour\\s+)?20[12]\\d)?';
  const COPRO_DUAL_RE = new RegExp(
    `charges(?:\\s+annuelles|\\s+courantes)?(?:\\s+de\\s+copropri[ée]t[ée])?${COPRO_OPT_YEAR}[^\\n€]{0,35}?${COPRO_AMT_PAT}\\s*€[^\\n]{0,30}?\\bsoit\\s+(?:env\\.?\\s*|environ\\s*)?${COPRO_AMT_PAT}\\s*€\\s*(?:\\/\\s*mois|par\\s+mois|mensuel)`,
    'i'
  );
  const COPRO_ANNUAL_PATTERNS = [
    new RegExp(
      `charges\\s+annuelles\\s+de\\s+copropri[ée]t[ée]${COPRO_OPT_YEAR}\\s*[:\\-]?\\s*(?:environ\\s*|env\\.?\\s*)?${COPRO_AMT_PAT}\\s*€(?:\\s*\\/\\s*an|\\s*par\\s+an)?`,
      'i'
    ),
    new RegExp(
      `(?:quote[\\s\\-]part\\s+(?:annuelle\\s+)?(?:moyenne\\s+)?(?:du\\s+budget\\s+pr[ée]visionnel|des\\s+charges(?:\\s+courantes)?)|montant\\s+moyen\\s+annuel\\s+de\\s+la\\s+quote[\\s\\-]part)[^€\\n]{0,65}?${COPRO_AMT_PAT}\\s*€`,
      'i'
    ),
    new RegExp(
      `charges(?:\\s+courantes)?\\s+de\\s+copropri[ée]t[ée]${COPRO_OPT_YEAR}\\s*[:\\-]?\\s*(?:environ\\s*|env\\.?\\s*|d['’]environ\\s*)?${COPRO_AMT_PAT}\\s*€\\s*(?:\\/\\s*an|par\\s+an|annuel(?:les?)?)`,
      'i'
    ),
    new RegExp(
      `charges(?:\\s+de\\s+copro(?:pri[ée]t[ée])?)?\\s*[:\\-]\\s*(?:environ\\s*|env\\.?\\s*)?${COPRO_AMT_PAT}\\s*€\\s*(?:\\/\\s*an|par\\s+an)`,
      'i'
    ),
  ];
  const COPRO_TRIM_RE = new RegExp(
    `charges(?:\\s+courantes)?(?:\\s+de\\s+copro(?:pri[ée]t[ée])?)?${COPRO_OPT_YEAR}\\s*[:\\-]?\\s*(?:environ\\s*|env\\.?\\s*)?${COPRO_AMT_PAT}\\s*€\\s*(?:\\/\\s*trim(?:estre)?|par\\s+trimestre)`,
    'i'
  );
  const COPRO_MONTHLY_PATTERNS = [
    new RegExp(
      `charges\\s+mensuelles(?:\\s+de\\s+copro(?:pri[ée]t[ée])?)?${COPRO_OPT_YEAR}\\s*[:\\-]?\\s*(?:environ\\s*|env\\.?\\s*)?${COPRO_AMT_PAT}\\s*€`,
      'i'
    ),
    new RegExp(
      `charges(?:\\s+courantes)?(?:\\s+de\\s+copro(?:pri[ée]t[ée])?)?${COPRO_OPT_YEAR}\\s*[:\\-]?\\s*(?:environ\\s*|env\\.?\\s*|d['’]environ\\s*)?${COPRO_AMT_PAT}\\s*€\\s*(?:\\/\\s*mois|par\\s+mois|mensuel(?:les?)?)`,
      'i'
    ),
  ];
  const COPRO_UNQUAL_RE = new RegExp(
    `charges(?:\\s+courantes)?\\s+de\\s+copropri[ée]t[ée]${COPRO_OPT_YEAR}\\s*[:\\-]\\s*(?:environ\\s*|env\\.?\\s*)?${COPRO_AMT_PAT}\\s*€`,
    'i'
  );
  const PROPERTY_TAX_RE = new RegExp(
    `taxe\\s+fonci[èe]re(?:\\s+(?:en\\s+|pour\\s+)?20[12]\\d)?\\s*[:\\-]?\\s*(?:environ\\s*|env\\.?\\s*|d['’]environ\\s*)?(\\d{1,2}[\\s\\u00A0\\u202F]\\d{3}(?:[.,]\\d{1,2})?|\\d{3,4}(?:[.,]\\d{1,2})?)\\s*€`,
    'i'
  );
  const BRS_FEE_RE = new RegExp(
    `(?:redevance(?:\\s+(?:fonci[èe]re|brs|ofs|mensuelle|annuelle|bail\\s+r[ée]el)){0,2}|loyer\\s+(?:foncier|du\\s+terrain))[^€\\n]{0,42}?(\\d{1,2}[\\s\\u00A0\\u202F]\\d{3}(?:[.,]\\d{1,2})?|\\d{1,4}(?:[.,]\\d{1,2})?)\\s*€(\\s*(?:\\/\\s*m[²2]|par\\s+m[²2]|au\\s+m[²2]|\\/\\s*an|par\\s+an|annuel(?:le)?|\\/\\s*mois|par\\s+mois|mensuel(?:le)?))?`,
    'gi'
  );
  const FAST_IMMO_SIGNAL_RE =
    /appartement|maison|studio|duplex|loft|immobilier|immo|pi[èe]ces?|chambres?|m[²2]|vente|achat|programme\s+neuf|vefa|brs|dpe|€|\bT[1-5]\b/i;

  /**
   * Extrait la fourchette annuelle estimée de facture énergétique DPE (en €/an) :
   * - SeLoger : "Estimation de la facture énergétique \n entre 590 et 810 \n €/an"
   * - Leboncoin : "Estimation de la facture énergétique \n entre 1 030 et 1 440 € / an"
   * - Description ALUR : "Montant estimé des dépenses annuelles d'énergie... entre 740 € et 1 060 € par an"
   */
  function parseEnergyBill(text, structured) {
    if (
      structured?.energy_min >= 150 &&
      structured?.energy_max >= structured.energy_min &&
      structured?.energy_max <= 6000
    ) {
      return {
        min: String(Math.round(structured.energy_min)),
        max: String(Math.round(structured.energy_max)),
      };
    }

    for (const re of ENERGY_BILL_PATTERNS) {
      const m = text.match(re);
      if (!m) continue;
      const lo = parseFrenchAmount(m[1]);
      const hi = parseFrenchAmount(m[2]);
      if (lo && hi && lo >= 150 && hi >= lo && hi <= 6000 && hi <= lo * 3.5) {
        return { min: String(Math.round(lo)), max: String(Math.round(hi)) };
      }
    }
    return { min: null, max: null };
  }

  /**
   * Extrait rigoureusement les charges de copropriété mensuelles (€ / mois) sans faux positifs :
   * - Gère les espaces milliers ("1 455 €", "3 000 € / an")
   * - Ignore les millésimes ("Charges de copropriété 2025 : 1 455 € soit 121 €/mois")
   * - Gère les libellés Leboncoin/SeLoger multi-lignes ("Charges annuelles de copropriété \n 3 000 € / an")
   * - Gère /an, /trimestre, /mois et la clause ALUR ("quote-part annuelle du budget prévisionnel")
   */
  function parseCoproCharges(text, structured) {
    if (structured?.monthly_copro_charges) {
      const v = parseFrenchAmount(structured.monthly_copro_charges);
      if (v && v >= 20 && v <= 900) return String(Math.round(v));
    }

    // 1. Format explicite double : "Charges de copropriété 2025 : 1 455 € soit 121 €/mois"
    const dualM = text.match(COPRO_DUAL_RE);
    if (dualM) {
      const mo = parseFrenchAmount(dualM[2]);
      if (mo && mo >= 20 && mo <= 900) return String(Math.round(mo));
    }

    // 2. Libellé explicitement annuel (ex. Leboncoin "Charges annuelles de copropriété \n 3 000 € / an")
    for (const re of COPRO_ANNUAL_PATTERNS) {
      const m = text.match(re);
      if (!m) continue;
      const ann = parseFrenchAmount(m[1]);
      if (ann && ann >= 240 && ann <= 10800) {
        return String(Math.round(ann / 12));
      }
    }

    // 3. Format trimestriel explicite
    const trimM = text.match(COPRO_TRIM_RE);
    if (trimM) {
      const tr = parseFrenchAmount(trimM[1]);
      if (tr && tr >= 60 && tr <= 2700) return String(Math.round(tr / 3));
    }

    // 4. Format mensuel explicite
    for (const re of COPRO_MONTHLY_PATTERNS) {
      const m = text.match(re);
      if (!m) continue;
      const mo = parseFrenchAmount(m[1]);
      if (mo && mo >= 20 && mo <= 900) return String(Math.round(mo));
    }

    // 5. "Charges de copropriété [2025] : 1 455 €" sans unité explicite -> désambiguïsation prudente
    const unqualM = text.match(COPRO_UNQUAL_RE);
    if (unqualM) {
      const v = parseFrenchAmount(unqualM[1]);
      if (v && v >= 650 && v <= 9000) return String(Math.round(v / 12));
      if (v && v >= 30 && v <= 450) return String(Math.round(v));
      // Zone ambiguë 451..649 sans unité -> on ne devine pas
    }

    return null;
  }

  /**
   * Extrait la taxe foncière annuelle réelle (€ / an) sans jamais confondre l'année ("2025")
   * avec le montant et en gérant les espaces milliers ("1 080 €").
   */
  function parsePropertyTax(text, structured) {
    if (structured?.annual_property_tax) {
      const v = parseFrenchAmount(structured.annual_property_tax);
      if (v && v >= 200 && v <= 5500) return String(Math.round(v));
    }

    const m = text.match(PROPERTY_TAX_RE);
    if (m) {
      const v = parseFrenchAmount(m[1]);
      if (v && v >= 200 && v <= 5500) return String(Math.round(v));
    }
    return null;
  }

  function stripSimilarAdsSections(raw) {
    const text = String(raw || '');
    const cutMarkers = [
      /\n\s*ces\s+annonces\s+peuvent\s+vous\s+int[ée]resser\b/i,
      /\n\s*annonces\s+similaires\b/i,
      /\n\s*ces\s+biens\s+pourraient\s+vous\s+int[ée]resser\b/i,
      /\n\s*ces\s+logements\s+pourraient\s+vous\s+plaire\b/i,
      /\n\s*biens\s+similaires\b/i,
      /\n\s*programmes?\s+similaires?\b/i,
      /\n\s*autres\s+programmes?\b/i,
      /\n\s*d['’]autres\s+annonces\b/i,
      /\n\s*nos\s+autres\s+biens\b/i,
      /\n\s*autres\s+annonces\s+(?:du\s+vendeur|de\s+l['’]agence|qui\s+pourraient)\b/i,
      /\n\s*vous\s+aimerez\s+aussi\b/i,
      /\n\s*voir\s+aussi\b/i,
      /\n\s*recherches\s+associ[ée]es\b/i,
      // SeLoger Neuf : « 20 programmes à proximité » (d'autres programmes, avec leurs propres badges BRS / TVA 5,5 %)
      /\n\s*(?:\d[\d   ]*\s*)?(?:autres\s+)?(?:programmes?|annonces?|biens?|logements?)(?:\s+neufs?)?\s+[àa]\s+proximit[ée]\s*\n/i,
      /\n\s*ces\s+(?:programmes|annonces|biens|logements)\s+se\s+(?:trouvent|situent)\s+[àa]\s+proximit[ée]\b/i,
      // Logic-Immo Neuf : « Aucun résultat, découvrez les programmes proches de votre recherche », « Programmes proches »
      /\n\s*aucun\s+r[ée]sultat\s*,?\s*d[ée]couvrez\b/i,
      /\n\s*(?:d[ée]couvrez\s+(?:aussi\s+|[ée]galement\s+)?)?(?:les\s+)?programmes?\s+(?:neufs?\s+)?proches\b/i,
      /\n\s*ces\s+programmes\s+(?:pourraient|peuvent)\s+vous\s+(?:int[ée]resser|plaire)\b/i,
    ];
    let cutAt = text.length;
    for (const re of cutMarkers) {
      const m = re.exec(text);
      if (m && m.index > 80 && m.index < cutAt) {
        cutAt = m.index;
      }
    }
    return text.slice(0, cutAt);
  }

  function detectFeatureInText(text, positiveRe, negativeRe) {
    const scope = String(text || '').slice(0, 9000);
    if (negativeRe && negativeRe.test(scope)) return false;
    if (positiveRe && positiveRe.test(scope)) return true;
    return null;
  }

  function extractListingFromPage(force = false) {
    const rawUrl = window.location.href;
    const h1 = document.querySelector('h1')?.textContent?.replace(/\s+/g, ' ').trim() || '';
    const ogTitle = document.querySelector('meta[property="og:title"]')?.content?.trim() || '';
    const rawTitleDom = h1 || ogTitle || document.title || '';

    // Sortie rapide (0 reflow) sur les sites non immobiliers afin d'éviter document.body.innerText
    if (!force && !isKnownPortalHost()) {
      const quickSignal = `${rawUrl} ${rawTitleDom} ${document.querySelector('meta[name="description"]')?.content || ''}`;
      if (!FAST_IMMO_SIGNAL_RE.test(quickSignal)) {
        return null;
      }
    }

    const url = canonicalizeListingUrl(rawUrl);
    const ldObjects = parseJsonLd();
    // Fiche programme Logic-Immo Neuf : lieu lu dans l'URL (jamais l'adresse du promoteur), lots T2 seulement
    const logicLocation = logicImmoLocationFromUrl(rawUrl);
    const isLogicImmoNeuf = Boolean(logicLocation);

    if (!isLogicImmoNeuf && isSearchOrIndexPage(rawUrl, rawTitleDom, ldObjects)) {
      return null;
    }

    // Logic-Immo Neuf : sans les cartes d'autres programmes (sponsorisées, « proches », du même promoteur) ni les
    // blocs du promoteur
    const pageText = isLogicImmoNeuf
      ? logicImmoProgrammeText(rawUrl, false)
      : (document.body?.innerText || '').slice(0, 65000);
    const bodyText = stripSimilarAdsSections(pageText);

    const structured = extractFromNextData(rawUrl);
    if (structured.rejected_non_residential) {
      return null;
    }
    if (isLogicImmoNeuf) {
      // Données structurées génériques de la page : prix « à partir de », adresse et coordonnées du promoteur possibles
      Object.assign(structured, {
        price: null,
        surface_m2: null,
        rooms: null,
        floor: null,
        postal_code: logicLocation.postal_code,
        commune: logicLocation.commune,
        district: '',
        raw_address: null,
        coord: null,
        coord_is_exact: false,
        location_locked: true,
        is_new: true,
      });
    }

    const isSelogerNeuf = /selogerneuf\.com/i.test(rawUrl);
    const rawTitle = structured.title || rawTitleDom;
    // Sur Leboncoin, la description pure (`ad.body` ou `[data-qa-id="adview_description_container"]`) évite le bruit de page
    const analysisText = structured.description
      ? `${structured.description}\n\n${bodyText}`
      : bodyText;

    // Extraction dédiée SeLoger Neuf : ciblage rigoureux du lot T2 (2 pièces) + Livraison / Avancement / Éligibilité
    let neufT2 = null;
    if (isSelogerNeuf) {
      neufT2 = parseSelogerNeufT2FromText(bodyText);
      if (structured.no_t2_available && !neufT2.found) {
        return null;
      }
      if (!structured.price && neufT2.no_t2_available) {
        return null;
      }
    }

    // Logic-Immo Neuf : lots T2 lus sur la fiche (le prix « à partir de » du programme, souvent un studio, jamais)
    let logicLots = isLogicImmoNeuf ? parseNeufT2LotsFromText(bodyText) : [];
    if (isLogicImmoNeuf && !logicLots.some((l) => !l.approx)) {
      // Lots repliés dans un accordéon (absents d'innerText) : seconde lecture avec le contenu masqué, gardée seulement
      // si elle donne des lots exacts
      const hiddenLots = parseNeufT2LotsFromText(stripSimilarAdsSections(logicImmoProgrammeText(rawUrl, true)));
      if (hiddenLots.some((l) => !l.approx)) logicLots = hiddenLots;
    }
    if (isLogicImmoNeuf && !logicLots.length) {
      return null;
    }
    const logicBest = logicLots[0] || null;

    let price = structured.price;
    if (isSelogerNeuf && !price && neufT2?.price) {
      price = neufT2.price;
    }
    if (isLogicImmoNeuf) {
      price = logicBest.price;
    }
    if (!price && !isSelogerNeuf) {
      for (const obj of ldObjects) {
        const p = obj?.offers?.price || obj?.price;
        if (p && Number(p) >= 55000 && Number(p) <= 1200000) {
          price = Math.round(Number(p));
          break;
        }
      }
    }
    if (!price) {
      if (isSelogerNeuf) {
        // Sur SeLoger Neuf, jamais de fallback sur le prix "à partir de" (souvent un Studio) si aucun T2 n'est détecté
        return null;
      }
      price = parseFrenchPrice(`${rawTitle}\n${bodyText.slice(0, 6000)}`);
    }

    let surface_m2 = structured.surface_m2;
    if (isSelogerNeuf && !surface_m2 && neufT2?.surface_m2) {
      surface_m2 = neufT2.surface_m2;
    }
    if (isLogicImmoNeuf) {
      surface_m2 = logicBest.surface_m2;
    }
    if (!surface_m2 && !isSelogerNeuf) {
      for (const obj of ldObjects) {
        const fs = obj?.floorSize?.value ?? obj?.floorSize;
        if (fs && Number(fs) >= 15 && Number(fs) <= 180) {
          surface_m2 = Number(fs);
          break;
        }
      }
    }
    if (!surface_m2) {
      if (isSelogerNeuf && neufT2?.found) {
        // Fallback prudent uniquement si le prix T2 a été confirmé mais la surface T2 est masquée
        surface_m2 = parseSurface(`${rawTitle}\n${bodyText.slice(0, 8000)}`);
      } else if (!isSelogerNeuf) {
        surface_m2 = parseSurface(`${rawTitle}\n${bodyText.slice(0, 8000)}`);
      }
    }

    const { postal_code, commune, district, raw_address } = parsePostalAndCommune(
      `${rawTitle}\n${bodyText.slice(0, 8000)}`,
      bodyText,
      rawUrl,
      ldObjects,
      structured
    );

    // Condition stricte pour considérer la page comme une annonce immobilière exploitable
    if (!price || !surface_m2 || !postal_code) return null;
    const hasImmoSignal =
      isSelogerNeuf ||
      isLogicImmoNeuf ||
      /appartement|maison|pi[èe]ce|chambre|dpe|copropri[ée]t[ée]|achat|vente|programme neuf|premi[èe]re occupation|brs|vefa/i.test(
        `${rawTitle} ${bodyText.slice(0, 5000)}`
      );
    if (!hasImmoSignal) return null;

    const delivery_date = parseDeliveryDate(bodyText, structured);
    const construction_stage = parseConstructionStage(bodyText, structured);
    const eligibility_tags = parseEligibilityTags(bodyText, structured);

    const rooms =
      isLogicImmoNeuf || (isSelogerNeuf && (structured.rooms || neufT2?.found))
        ? 2
        : structured.rooms ?? parseRooms(`${rawTitle} ${bodyText.slice(0, 6000)}`);
    const bedrooms =
      isLogicImmoNeuf || (isSelogerNeuf && (structured.rooms === 2 || neufT2?.found))
        ? (structured.bedrooms ?? 1)
        : structured.bedrooms ?? parseBedrooms(`${rawTitle} ${bodyText.slice(0, 8000)}`);
    const floor = isLogicImmoNeuf
      ? logicBest.floor
      : structured.floor ||
        neufT2?.floor ||
        parseFloor(`${rawTitle} ${bodyText.slice(0, 6000)}`);
    const deliveryYearMatch = delivery_date ? delivery_date.match(/\b(202[5-9]|203\d)\b/) : null;
    const construction_year =
      structured.construction_year ||
      (deliveryYearMatch ? parseInt(deliveryYearMatch[1], 10) : null) ||
      parseConstructionYear(`${rawTitle}\n${analysisText}`);
    const heating_type = parseHeatingFromText(`${rawTitle}\n${analysisText}`, structured);
    const property_condition = parsePropertyCondition(`${rawTitle}\n${analysisText}`, structured);
    const domDpe = extractDpeFromDom();
    const dpe = parseDpeInfo(analysisText, structured, domDpe);

    let coord = structured.coord;
    let coord_is_exact = Boolean(structured.coord_is_exact);
    if (!coord) {
      for (const obj of ldObjects) {
        // Logic-Immo Neuf : seulement les coordonnées d'un objet situé dans la commune du programme (pas le promoteur)
        if (isLogicImmoNeuf) {
          const objCp = String(obj?.address?.postalCode || obj?.itemOffered?.address?.postalCode || '');
          if (objCp !== postal_code || /organization|corporation|business|agent|person/i.test(String(obj?.['@type'] || ''))) {
            continue;
          }
        }
        const geo = obj?.geo || obj?.itemOffered?.geo;
        if (geo?.latitude && geo?.longitude) {
          coord = { lat: Number(geo.latitude), lon: Number(geo.longitude) };
          coord_is_exact = Boolean(obj?.address?.streetAddress || obj?.itemOffered?.address?.streetAddress);
          break;
        }
      }
    }

    const monthly_copro_charges = parseCoproCharges(analysisText, structured);
    const annual_property_tax = parsePropertyTax(analysisText, structured);
    const energyBill = parseEnergyBill(analysisText, structured);
    const monthly_brs_fee = parseBrsFee(analysisText, surface_m2);

    const structuredForType = {
      ...structured,
      is_brs: Boolean(structured.is_brs || eligibility_tags.includes('BRS')),
      is_tva55: Boolean(structured.is_tva55 || eligibility_tags.includes('TVA 5,5%')),
      is_new: Boolean(structured.is_new || isSelogerNeuf || isLogicImmoNeuf),
    };
    let property_type = detectPropertyType(analysisText, rawTitle, rawUrl, structuredForType, construction_year);
    if (monthly_brs_fee && property_type !== 'neuf_brs') {
      property_type = 'neuf_brs';
    }

    // Nom du programme neuf (« LE TRIANON ») : titre de la fiche, et clé qui permet à l'application de reconnaître le
    // même programme publié sur un autre portail pour réunir les deux fiches.
    const programName =
      isSelogerNeuf || isLogicImmoNeuf
        ? cleanProgrammeName((isSelogerNeuf && structured.program_name) || h1 || ogTitle || '')
        : null;
    let title;
    if (isSelogerNeuf || isLogicImmoNeuf) {
      const surfDisp = Math.abs(surface_m2 - Math.round(surface_m2)) < 0.05 ? `${Math.round(surface_m2)} m²` : `${surface_m2} m²`;
      const locName = commune || POSTAL_TO_COMMUNE[postal_code] || postal_code;
      if (programName) {
        title = `${programName} — T2 ${surfDisp} · ${locName}`;
      } else {
        title = buildCleanTitle(rawTitle, {
          property_type,
          rooms: rooms || 2,
          bedrooms: bedrooms ?? 1,
          surface_m2,
          commune: locName,
          district,
          postal_code,
        });
      }
    } else {
      title = buildCleanTitle(rawTitle, {
        property_type,
        rooms,
        bedrooms,
        surface_m2,
        commune,
        district,
        postal_code,
      });
    }

    const balconyFromText = detectFeatureInText(
      analysisText,
      /\b(balcon|terrasse|loggia|jardin\s+privatif|jardin)\b/i,
      /(?:ext[ée]rieur|balcon|terrasse)\s*[:\n]\s*(?:aucun|non)\b|\b(?:sans|pas\s+de|ni)\s+(?:balcon|terrasse|ext[ée]rieur)\b/i
    );
    const elevatorFromText = detectFeatureInText(
      analysisText,
      /\b(?:avec\s+ascenseur|ascenseur\s*[:\n]\s*oui|desservi\s+par\s+(?:un\s+)?ascenseur|immeuble\s+avec\s+ascenseur)\b/i,
      /ascenseur\s*[:\n]\s*(?:non|aucun|0)\b|\b(?:sans|pas\s+d['’]|ni)\s+ascenseur\b/i
    );
    const parkingFromText = detectFeatureInText(
      analysisText,
      /\b(?:place\s+de\s+parking|parking\s+(?:privatif|sous[\-\s]sol|couvert|inclus|[:\n]\s*(?:oui|[1-9]))|box\s+(?:ferm[ée]|inclus|en\s+sous[\-\s]sol)|garage\s+(?:ferm[ée]|privatif|inclus))\b/i,
      /(?:parking|stationnement|places?\s+de\s+parking)\s*[:\n]\s*(?:non|aucun|0)\b|\b(?:sans|pas\s+de)\s+(?:parking|stationnement|garage)\b/i
    );

    const has_balcony_or_terrace =
      structured.has_balcony !== null && structured.has_balcony !== undefined
        ? Boolean(structured.has_balcony)
        : neufT2?.has_balcony !== null && neufT2?.has_balcony !== undefined
          ? Boolean(neufT2.has_balcony)
          : logicBest?.has_balcony
            ? true
            : Boolean(balconyFromText === true);
    const has_elevator =
      structured.has_elevator !== null && structured.has_elevator !== undefined
        ? structured.has_elevator
        : neufT2?.has_elevator !== null && neufT2?.has_elevator !== undefined
          ? neufT2.has_elevator
          : elevatorFromText;
    const has_parking =
      structured.has_parking !== null && structured.has_parking !== undefined
        ? Boolean(structured.has_parking)
        : neufT2?.has_parking !== null && neufT2?.has_parking !== undefined
          ? Boolean(neufT2.has_parking)
          : Boolean(parkingFromText === true);

    let storedDescription = (structured.description || bodyText).slice(0, 6000);
    const lotsSummary = summarizeNeufT2Lots(structured.neuf_program?.t2Lots);
    if (lotsSummary) {
      storedDescription = `${lotsSummary}\n${storedDescription}`.slice(0, 6000);
    }
    // Préserve le critère structuré "Type de vente : Neuf" (ex: Leboncoin immo_sell_type=new) pour le serveur
    if (structuredForType.is_new && !/\bneuf\b|vefa|premi[èe]re\s+occupation/i.test(`${title} ${storedDescription}`)) {
      storedDescription = `Type de vente : Neuf.\n${storedDescription}`.slice(0, 6000);
    }

    return {
      title,
      url,
      source_portal: detectPortalName(),
      property_type,
      price: String(price),
      surface_m2,
      rooms,
      bedrooms,
      commune: commune || POSTAL_TO_COMMUNE[postal_code] || postal_code,
      postal_code,
      raw_address,
      coord,
      coord_is_exact,
      dpe_letter: dpe.dpe_letter,
      dpe_kwh: dpe.dpe_kwh,
      ges_letter: dpe.ges_letter,
      ges_kg: dpe.ges_kg,
      dpe_number: dpe.dpe_number,
      dpe_date: null,
      floor,
      construction_year,
      heating_type,
      property_condition,
      delivery_date,
      construction_stage,
      eligibility_tags,
      has_balcony_or_terrace,
      has_elevator,
      has_parking,
      monthly_copro_charges,
      annual_property_tax,
      monthly_brs_fee,
      annual_energy_cost_min: energyBill.min,
      annual_energy_cost_max: energyBill.max,
      description: storedDescription,
      image_url: structured.image_url || document.querySelector('meta[property="og:image"]')?.content || null,
      // Tous les lots T2 du programme (SeLoger Neuf) : prix, surface, étage ; l'annonce garde le moins cher
      lots: isSelogerNeuf
        ? buildNeufLotsPayload(structured.neuf_program?.t2Lots || structured.neuf_t2_lots)
        : isLogicImmoNeuf
          ? buildNeufLotsPayload(logicLots)
          : [],
      program_name: programName,
    };
  }

  /**
   * Nom de programme exploitable : sans le nom du portail ni « Programme neuf », 2 à 55 caractères, jamais une
   * description (« Appartement 2 pièces », un prix ou une surface). `null` sinon.
   */
  function cleanProgrammeName(raw) {
    let name = String(raw || '')
      .replace(/\s+/g, ' ')
      .replace(/\s*[\-|•]\s*SeLoger.*$/i, '')
      .replace(/\s*[\-|•]\s*Logic-?Immo.*$/i, '')
      .trim();
    // « Programme Sylva », « Programme immobilier neuf Villas Sohana à Noisy-le-Grand » (titre Logic-Immo Neuf)
    if (/^programme\s/i.test(name)) {
      name = name
        .replace(/^programme\s+(?:immobilier\s+)?(?:neuf\s+)?/i, '')
        .replace(/\s+[àa]\s+[A-ZÉÈÀÂÎÔ][^—·|]*$/, '')
        .trim();
      if (/^(?:neuf|immobilier)?$/i.test(name) || /^[àa]\s/i.test(name)) return null;
    }
    if (name.length < 2 || name.length > 55) return null;
    if (/appartement|pi[èe]ces|€|m²/i.test(name)) return null;
    return name;
  }

  /**
   * Lots T2 envoyés à l'application : chacun avec son prix, sa surface et son étage (60 au plus, du moins cher au plus
   * cher). L'application évalue le financement de chaque lot avec l'enveloppe de la formule du programme.
   */
  function buildNeufLotsPayload(lots) {
    if (!Array.isArray(lots)) return [];
    const out = [];
    const seen = new Set();
    for (const l of lots) {
      const price = Math.round(Number(l?.price));
      const surface = Number(l?.surface_m2);
      if (!Number.isFinite(price) || price < 30000 || price > 5000000) continue;
      if (!Number.isFinite(surface) || surface < 9 || surface > 250) continue;
      const reference = l?.id != null && String(l.id).trim() ? String(l.id).trim().slice(0, 64) : null;
      const key = reference || `${price}|${surface}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const rooms = Number(l?.rooms);
      out.push({
        reference,
        rooms: Number.isInteger(rooms) && rooms >= 1 && rooms <= 8 ? rooms : 2,
        price: String(price),
        surface_m2: Math.round(surface * 100) / 100,
        floor: l?.floor != null && String(l.floor).trim() ? String(l.floor).trim().slice(0, 40) : null,
      });
    }
    out.sort((a, b) => Number(a.price) - Number(b.price) || a.surface_m2 - b.surface_m2);
    return out.slice(0, 60);
  }

  /**
   * Extrait la redevance foncière mensuelle BRS (€/mois) :
   * - Directe mensuelle : "Redevance foncière : 85 €/mois", "Redevance mensuelle OFS : 72,50 €"
   * - Au m²/mois : "Redevance : 1,90 €/m²/mois" -> multipliée par surfaceM2
   * - Annuelle : "Redevance foncière annuelle : 1 080 €/an" -> divisée par 12
   */
  function parseBrsFee(text, surfaceM2) {
    const s = String(text || '');
    BRS_FEE_RE.lastIndex = 0;
    for (const m of s.matchAll(BRS_FEE_RE)) {
      const fullMatch = (m[0] || '').toLowerCase();
      const val = parseFrenchAmount(m[1]);
      if (!val || val <= 0) continue;
      const unit = (m[2] || '').toLowerCase();
      if (/m[²2]/.test(unit) && val >= 0.4 && val <= 6.5) {
        const surf = Number.isFinite(surfaceM2) && surfaceM2 >= 15 ? surfaceM2 : 42;
        const monthly = val * surf;
        if (monthly >= 15 && monthly <= 500) return monthly.toFixed(2);
      } else if ((/an|annuel/.test(unit) || fullMatch.includes('annuelle')) && val >= 200 && val <= 5400) {
        return (val / 12).toFixed(2);
      } else if (val >= 15 && val <= 450) {
        return val.toFixed(2);
      }
    }
    return null;
  }

  /**
   * Construit l'URL exacte de la page suivante (page `nextPage`) pour SeLoger, Leboncoin, Bien'ici et SeLoger Neuf.
   */
  function buildNextPageUrl(rawUrl, nextPage) {
    try {
      const u = new URL(rawUrl);
      const host = u.hostname.toLowerCase();
      const target = Math.max(2, parseInt(nextPage, 10) || 2);
      if (host.includes('leboncoin.fr')) {
        u.searchParams.set('page', String(target));
        return u.toString();
      }
      if (host.includes('seloger.com')) {
        if (u.pathname.toLowerCase().includes('/list.htm')) {
          u.searchParams.set('LISTING-LISTpg', String(target));
        } else {
          u.searchParams.set('page', String(target));
        }
        return u.toString();
      }
      if (host.includes('selogerneuf.com')) {
        // Recherche 2026 (/recherche/?…) : paramètre « page » ; LISTING-LISTpg uniquement pour l'ancien format
        if (u.searchParams.has('LISTING-LISTpg') && !u.pathname.toLowerCase().startsWith('/recherche')) {
          u.searchParams.set('LISTING-LISTpg', String(target));
        } else {
          u.searchParams.delete('LISTING-LISTpg');
          u.searchParams.set('page', String(target));
        }
        u.hash = '';
        return u.toString();
      }
      if (host.includes('bienici.com')) {
        u.searchParams.set('page', String(target));
        return u.toString();
      }
      return null;
    } catch (_) {
      return null;
    }
  }

  function buildCaptureKey(payload) {
    return [
      payload.url,
      payload.price,
      payload.surface_m2,
      payload.property_type,
      payload.postal_code,
      payload.raw_address || '',
      payload.construction_year || '',
      payload.heating_type || '',
      payload.property_condition || '',
      payload.delivery_date || '',
      payload.construction_stage || '',
      (payload.eligibility_tags || []).join(','),
      payload.dpe_letter || '',
      payload.dpe_kwh ?? '',
      payload.monthly_copro_charges || '',
      payload.annual_property_tax || '',
      payload.monthly_brs_fee || '',
      payload.annual_energy_cost_min || '',
      payload.annual_energy_cost_max || '',
    ].join('|');
  }

  function showFloatingBadge(result, errorMsg = null) {
    const existing = document.getElementById('maxence-immo-toast-host');
    if (existing) existing.remove();

    const host = document.createElement('div');
    host.id = 'maxence-immo-toast-host';
    host.style.cssText = 'position:fixed;bottom:18px;right:18px;z-index:2147483647;';
    const shadow = host.attachShadow({ mode: 'open' });

    if (errorMsg) {
      shadow.innerHTML = `
        <style>
          .box{font-family:-apple-system,Segoe UI,sans-serif;background:#101E30;color:#F4F3EF;padding:12px 14px;border-radius:10px;border-left:4px solid #C8323B;box-shadow:0 12px 28px rgba(0,0,0,0.28);max-width:320px;font-size:12.5px;line-height:1.4;}
          .top{display:flex;justify-content:space-between;align-items:center;font-weight:700;margin-bottom:4px;}
          button{background:none;border:none;color:#98A9BE;cursor:pointer;font-size:14px;}
        </style>
        <div class="box">
          <div class="top"><span>Maxence-Immo</span><button id="x">✕</button></div>
          <div>${escHtml(errorMsg)}</div>
        </div>
      `;
    } else {
      const l = result.listing;
      const score = Number(l.score?.total ?? 0);
      const color = score >= 76 ? '#2EC27E' : score >= 55 ? '#E5A50A' : '#E05252';
      const typeLabel =
        {
          ancien: 'Ancien',
          neuf_vefa: 'Neuf VEFA',
          neuf_tva55: 'Neuf TVA 5,5 %',
          neuf_brs: 'BRS',
        }[l.property_type] || String(l.property_type || '');
      const walk =
        l.geo?.walk_minutes != null
          ? `${l.geo.walk_minutes.toFixed(0)} min → ${l.geo.nearest_station_name || ''}`
          : l.geo?.confidence === 'multiple_candidates'
            ? `${(l.geo.ademe_candidates || []).length} candidats ADEME`
            : 'Adresse à confirmer';
      const monthly = l.financing
        ? `${Math.round(Number(l.financing.monthly_credit_with_insurance) + Number(l.financing.monthly_brs_fee || 0))} €/m`
        : '—';
      shadow.innerHTML = `
        <style>
          .box{font-family:-apple-system,Segoe UI,sans-serif;background:#101E30;color:#F4F3EF;padding:12px 14px;border-radius:10px;border-left:4px solid ${color};box-shadow:0 12px 30px rgba(0,0,0,0.3);width:335px;font-size:12.5px;line-height:1.4;}
          .top{display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;}
          .brand{font-weight:700;color:#DFB675;font-size:11.5px;letter-spacing:0.03em;}
          .score{background:${color};color:#101E30;font-weight:800;padding:2px 8px;border-radius:99px;font-size:12px;}
          .meta{color:#CBD5E1;font-size:12px;margin-top:4px;}
          button{background:none;border:none;color:#98A9BE;cursor:pointer;font-size:14px;margin-left:6px;}
        </style>
        <div class="box">
          <div class="top">
            <span class="brand">MAXENCE-IMMO · ${escHtml(typeLabel.toUpperCase())}</span>
            <div><span class="score">${escHtml(score)}/100</span><button id="x">✕</button></div>
          </div>
          <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${escHtml(l.title)}</div>
          <div class="meta">${escHtml(walk)} · LBP ${escHtml(monthly)}</div>
        </div>
      `;
    }

    document.documentElement.appendChild(host);
    shadow.getElementById('x')?.addEventListener('click', () => host.remove());
    setTimeout(() => host.remove(), 7500);
  }

  let lastCapturedHasAddress = false;
  let scrollTimer = null;
  let hrefPollInterval = null;
  let lastEnabledSyncTs = 0;

  // Onglet de la fenêtre dédiée d'une collecte assistée : la capture automatique y est coupée. Sinon elle enregistrerait
  // la fiche ~1 s après son ouverture, AVANT les contrôles de la collecte (formule, plafond de prix).
  // null = réponse du service worker en attente (on attend plutôt que de capturer sans filtre).
  let crawlTabState = null;
  let crawlTabStateReady = null;
  function refreshCrawlTabState() {
    crawlTabState = null;
    crawlTabStateReady = new Promise((resolve) => {
      try {
        chrome.runtime.sendMessage({ type: 'GET_TAB_CONTEXT' }, (resp) => {
          void chrome.runtime.lastError;
          crawlTabState = Boolean(resp && resp.crawl);
          resolve(crawlTabState);
        });
      } catch (_) {
        crawlTabState = false;
        resolve(false);
      }
    });
    return crawlTabStateReady;
  }

  /** Capture automatique permise ? Jamais dans la fenêtre de collecte ; une capture forcée par l'utilisateur passe. */
  function shouldRunPassiveScan(force, isEnabled, inCrawlTab) {
    if (force) return true;
    return Boolean(isEnabled) && inCrawlTab === false;
  }

  function scanAndCapture(force = false) {
    if (!enabled && !force) return;
    if (!force && crawlTabState === null) {
      (crawlTabStateReady || refreshCrawlTabState()).then(() => scanAndCapture(false));
      return;
    }
    if (!shouldRunPassiveScan(force, enabled, crawlTabState)) return;
    const payload = extractListingFromPage(force);
    if (!payload) {
      if (force) showFloatingBadge(null, 'Aucune annonce individuelle détectée sur cette page.');
      return;
    }
    const key = buildCaptureKey(payload);
    if (!force && key === lastCapturedKey) return;
    lastCapturedKey = key;
    lastCapturedHasAddress = Boolean(payload.raw_address);

    chrome.runtime.sendMessage({ type: 'INGEST_LISTING', payload, manual: Boolean(force) }, (resp) => {
      if (chrome.runtime.lastError) {
        lastCapturedKey = null;
        return;
      }
      if (resp?.skipped) {
        // Fenêtre de collecte : la collecte enregistre elle-même la fiche après ses contrôles
        lastCapturedKey = null;
        return;
      }
      if (resp?.ok) {
        showFloatingBadge(resp.data);
      } else {
        // Libère le verrou pour permettre une nouvelle capture immédiate dès que le jeton / l'app est corrigé
        lastCapturedKey = null;
        showFloatingBadge(
          null,
          `Impossible de joindre l'app Windows Maxence-Immo (${resp?.error || 'vérifiez qu’elle est ouverte et que le jeton correspond'}).`
        );
      }
    });
  }

  function scheduleScan() {
    if (!enabled) return;
    clearTimeout(timer);
    clearTimeout(retryTimer);
    lastCapturedHasAddress = false;
    timer = setTimeout(() => scanAndCapture(false), 950);
    // Deuxième passe légère après hydratation complète React/Next (SeLoger, Bien'ici, Leboncoin)
    retryTimer = setTimeout(() => scanAndCapture(false), 2600);
  }

  function syncPassiveWatchers() {
    if (enabled && isKnownPortalHost()) {
      if (!hrefPollInterval) {
        hrefPollInterval = setInterval(checkHrefChange, 900);
      }
    } else if (hrefPollInterval) {
      clearInterval(hrefPollInterval);
      hrefPollInterval = null;
    }
  }

  const CRAWL_FORMULA_LABELS = {
    ancien: 'Ancien',
    ancien_primo: 'Ancien',
    neuf_vefa: 'Neuf VEFA',
    neuf_tva55: 'Neuf TVA 5,5 %',
    neuf_brs: 'BRS',
  };

  // Constantes de lecture des pages de résultats (déclarées AVANT la sortie du mode test : sinon zone morte temporelle)
  // Titre (texte COMPLET d'un élément court) d'un bloc ajouté sous les vrais résultats et qui ne répond pas à la
  // recherche. SeLoger Neuf : « 20 programmes à proximité » puis « Ces programmes se trouvent à proximité de votre
  // recherche ». Motifs ancrés au début ET à la fin : « Logements à proximité de la gare » (texte d'une carte) ne compte pas.
  const OUT_OF_SEARCH_HEADING_RES = [
    /^(?:\d[\d   ]*\s*)?(?:autres\s+)?(?:programmes?|annonces?|biens?|logements?|r[ée]sidences?)(?:\s+neu(?:f|fs|ve|ves))?\s+(?:[àa]\s+proximit[ée]|aux\s+alentours|dans\s+les\s+environs|similaires?)\s*[.:!]?$/i,
    /^(?:ces\s+(?:programmes|annonces|biens|logements)\s+se\s+(?:trouvent|situent)\s+)?[àa]\s+proximit[ée]\s+de\s+votre\s+recherche\s*[.:!]?$/i,
    /^(?:(?:\d+\s+)?(?:autres\s+)?(?:annonces?|programmes?|biens?|logements?)\s+)?(?:situ[ée]e?s?\s+)?(?:en\s+dehors|hors)\s+de\s+(?:votre|la)\s+(?:zone(?:\s+de\s+recherche)?|recherche|p[ée]rim[èe]tre)\s*[.:!]?$/i,
    /^ces\s+(?:annonces|programmes|biens|logements)\s+(?:peuvent|pourraient)\s+vous\s+(?:int[ée]resser|plaire)\s*[.:!]?$/i,
    /^vous\s+(?:aimerez|aimeriez|pourriez\s+aimer)\s+aussi\s*[.:!]?$/i,
    // Logic-Immo Neuf, recherche sans résultat : « Aucun résultat, découvrez les programmes proches de votre recherche »
    /^aucun(?:e)?\s+(?:r[ée]sultats?|programmes?|annonces?|biens?|logements?)(?:\s+(?:trouv[ée]e?s?|pour\s+(?:votre|cette)\s+recherche))?\s*[,.:;!–—-]?\s*(?:d[ée]couvrez|voici|consultez)\s+(?:les\s+|des\s+|nos\s+|ces\s+|d['’]autres\s+)?(?:autres\s+)?(?:programmes?|annonces?|biens?|logements?)(?:\s+neu(?:f|fs|ve|ves))?\s+(?:proches?|similaires?|[àa]\s+proximit[ée]|aux\s+alentours)(?:\s+de\s+(?:votre|la|cette)\s+recherche)?\s*[.:!]?$/i,
    /^(?:d[ée]couvrez\s+)?(?:les\s+|des\s+|nos\s+|ces\s+|d['’]autres\s+)?(?:autres\s+)?(?:programmes?|annonces?|biens?|logements?)(?:\s+neu(?:f|fs|ve|ves))?\s+proches?\s+de\s+(?:votre|la|cette)\s+recherche\s*[.:!]?$/i,
  ];
  // « Aucun résultat » seul (titre au-dessus des programmes proches) : n'est une limite que s'il est affiché
  const NO_RESULT_HEADING_RE =
    /^aucun(?:e)?\s+(?:r[ée]sultats?|programmes?|annonces?)(?:\s+(?:trouv[ée]e?s?|pour\s+(?:votre|cette)\s+recherche|ne\s+correspond\S*\s+[àa]\s+(?:votre|vos)\s+(?:recherche|crit[èe]res)))?\s*[,.:!]?$/i;
  const OUT_OF_SEARCH_HINT_RE =
    /proximit|similaire|alentours|environs|dehors|hors\s+de|pourraient|peuvent\s+vous|aimer|proche|aucun(?:e)?\s+(?:r[ée]sultat|programme|annonce|bien|logement)/i;

  // Libellé d'une carte payante : « Sponsorisé », « Annonce sponsorisée », « Publicité » (texte complet, court)
  const SPONSOR_LABEL_RE =
    /^[^a-zà-ÿ0-9]{0,3}(?:sponsoris[ée]e?s?|(?:annonces?|programmes?|contenus?|offres?|biens?)\s+sponsoris[ée]e?s?|publicit[ée]s?|annonces?\s+publicitaires?)\s*$/i;
  const SPONSOR_SECTION_RE = /^[^a-zà-ÿ0-9]{0,3}(?:annonces|programmes|contenus|offres|biens)\s+sponsoris[ée]e?s\s*$/i;
  // Bandeau d'une carte payante Logic-Immo Neuf : « ⓘ Sponsorisé - Proche de BUSSY SAINT GEORGES » (texte complet)
  const SPONSOR_NEAR_RE =
    /^[^a-zà-ÿ0-9]{0,3}(?:sponsoris[ée]e?s?|publicit[ée]|annonce\s+sponsoris[ée]e)\s*[-–—:·•|,]?\s*(?:proches?\s+de|pr[èe]s\s+de|autour\s+de|[àa]\s+proximit[ée]\s+de|aux\s+alentours\s+de)\s+\S.{0,80}$/i;

  // « 4 programmes » (en-tête des résultats SeLoger Neuf, à côté de « 10 lots ») : nombre réel de résultats
  const ANNOUNCED_PROGRAMS_RE = /^(\d{1,5})\s+programmes?(?:\s+neufs?)?(?:\s*[·•,|-]?\s*\d{1,6}\s+lots?)?$/i;

  /** Type de collecte ciblant des biens neufs (tout le neuf ou une formule). */
  function isNeufBuyType(buyType) {
    const mode = String(buyType || '').toLowerCase();
    return mode === 'neuf' || mode === 'brs_tva' || mode === 'neuf_vefa' || mode === 'neuf_tva55' || mode === 'neuf_brs';
  }

  function matchesBuyTypeFilter(propertyType, buyType) {
    const mode = String(buyType || 'all').toLowerCase();
    const pt = String(propertyType || 'ancien').toLowerCase();
    if (!mode || mode === 'all') return true;
    if (mode === 'ancien') return pt === 'ancien';
    if (mode === 'neuf') return pt === 'neuf_vefa' || pt === 'neuf_tva55' || pt === 'neuf_brs';
    // Une formule précise : seuls ses programmes (chaque formule a son enveloppe et son plafond de prix)
    if (mode === 'neuf_vefa' || mode === 'neuf_tva55' || mode === 'neuf_brs') return pt === mode;
    // Ancien mode combiné (application v0.8.1 et avant)
    if (mode === 'brs_tva') return pt === 'neuf_tva55' || pt === 'neuf_brs';
    return true;
  }

  /**
   * Plafond de prix de la formule du bien (enveloppe LBP + marge de négociation, envoyé par l'application).
   * Un lien de portail ne porte qu'un prix maximum (le plus haut plafond éligible) : chaque bien est ici comparé
   * au plafond de SA formule. Renvoie le motif d'exclusion, ou null si le bien est gardé (pas de plafond pour sa
   * formule, ou prix inconnu : l'application l'évaluera).
   */
  function crawlPriceCapReason(propertyType, price, priceCaps) {
    if (!priceCaps || typeof priceCaps !== 'object') return null;
    const pt = String(propertyType || 'ancien').toLowerCase();
    const key = pt === 'ancien' ? 'ancien_primo' : pt;
    const cap = priceCaps[key];
    if (typeof cap !== 'number' || !Number.isFinite(cap) || cap < 0) return null;
    const label = CRAWL_FORMULA_LABELS[key] || key;
    if (cap === 0) return `${label} non éligible avec votre profil`;
    const value = Number(String(price ?? '').replace(/[^\d.]/g, ''));
    if (!Number.isFinite(value) || value <= 0) return null;
    if (value > cap) {
      const fmt = (n) => `${Math.round(n).toLocaleString('fr-FR').replace(/\u202f/g, '\u00a0')}\u00a0€`;
      return `${fmt(value)} au-delà du plafond ${label} (${fmt(cap)})`;
    }
    return null;
  }

  if (typeof globalThis !== 'undefined' && globalThis.__MAXENCE_TEST_EXPORT__) {
    globalThis.__MAXENCE_TEST_EXPORT__ = {
      escHtml,
      matchesBuyTypeFilter,
      crawlPriceCapReason,
      isNeufBuyType,
      isKnownPortalHost,
      canonicalizeListingUrl,
      detectPortalName,
      extractLeboncoinFromNextData,
      extractFromNextData,
      extractListingFromPage,
      parseLeboncoinAttribute,
      emptyStructuredResult,
      stripSimilarAdsSections,
      detectFeatureInText,
      parseCoproCharges,
      parsePropertyTax,
      parseEnergyBill,
      parseBrsFee,
      parsePostalAndCommune,
      parseDpeInfo,
      extractDpeFromDom,
      parseDeliveryDate,
      parseConstructionStage,
      parseEligibilityTags,
      parseSelogerNeufT2FromText,
      parseNeufT2LotsFromText,
      logicImmoLocationFromUrl,
      stripLogicImmoPromoterBlocks,
      foreignProgrammeCardTexts,
      textWithLineBreaks,
      cleanProgrammeName,
      detectPropertyType,
      matchesBuyTypeFilter,
      parseConstructionYear,
      parseHeatingFromText,
      formatHeatingType,
      buildNextPageUrl,
      buildCaptureKey,
      isIndividualListingHref,
      extractSearchResultCards,
      analyzeSearchPageScope,
      isOutOfSearchHeadingText,
      isSponsorLabelText,
      isSponsorNearText,
      isNoResultHeadingText,
      parseAnnouncedProgramsText,
      shouldRunPassiveScan,
      buildNeufLotsPayload,
      extractSelogerNeufProgram,
      readSelogerNeufSearchState,
      cardRoomsHint,
      summarizeNeufT2Lots,
      findNextPageControl,
      detectHigherPageInDom,
      detectCaptchaOnPage,
    };
    return;
  }

  // Si la section "Quartier" (adresse exacte) se charge paresseusement au scroll sur un portail immo, on enrichit automatiquement
  window.addEventListener(
    'scroll',
    () => {
      if (!enabled || lastCapturedHasAddress || !isKnownPortalHost()) return;
      clearTimeout(scrollTimer);
      scrollTimer = setTimeout(() => scanAndCapture(false), 700);
    },
    { passive: true }
  );

  // Rôle de l'onglet (fenêtre de collecte ou navigation libre), demandé avant toute capture automatique
  refreshCrawlTabState();

  // Écoute des changements d'état ON/OFF et des déclenchements manuels depuis le popup
  chrome.storage.local.get(['enabled'], (res) => {
    enabled = Boolean(res.enabled);
    syncPassiveWatchers();
    if (enabled) scheduleScan();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.enabled) {
      applyEnabledChange(Boolean(changes.enabled.newValue), false);
    }
  });

  /* ==================== COLLECTE ASSISTÉE MULTI-PAGES (CONTRÔLÉE PAR L'UTILISATEUR) ==================== */
  function detectCaptchaOnPage() {
    const title = String(document.title || '').toLowerCase();
    const text = String(document.body?.innerText || '').slice(0, 4000).toLowerCase();
    const iframes = Array.from(document.querySelectorAll('iframe')).map((f) =>
      String(f.src || f.title || '').toLowerCase()
    );
    const hasCaptchaIframe = iframes.some((s) =>
      /captcha-delivery|datadome|hcaptcha|recaptcha|challenges\.cloudflare|turnstile/.test(s)
    );
    if (hasCaptchaIframe) return true;

    const markers = [
      'vérifiez que vous êtes humain',
      'verifiez que vous etes humain',
      'verify you are human',
      'vous êtes bien un humain',
      'accès temporairement restreint',
      'acces temporairement restreint',
      'un comportement inhabituel',
      'datadome',
      'just a moment',
      'attention required',
      'je ne suis pas un robot',
      'prouvez que vous êtes humain',
    ];
    return markers.some((m) => title.includes(m) || text.includes(m));
  }

  function isIndividualListingHref(href) {
    try {
      const u = new URL(href, window.location.href);
      const host = u.hostname.toLowerCase();
      const path = u.pathname.toLowerCase();
      if (host.includes('seloger.com')) {
        return /\/annonces?\/(achat|neuf|vente|appartement)/.test(path) && !path.includes('classified-search');
      }
      if (host.includes('selogerneuf.com')) {
        if (/\/immobilier\/(achat|neuf)\//.test(path)) return false;
        // Nouveau format (2026) : /program/{id}/ ; ancien format : /annonces/neuf/... ou /programme(s)/...
        return /^\/program\/\d+\/?$/.test(path) || /\/(annonces\/(?:neuf|achat)|programmes?)\//.test(path);
      }
      if (host.includes('leboncoin.fr')) {
        return /\/ad\/ventes_immobilieres\/\d+/.test(path);
      }
      if (host.includes('bienici.com')) {
        return /\/annonce\/vente\//.test(path);
      }
      if (host.includes('pap.fr')) {
        return /\/annonces\/appartement-/.test(path);
      }
      // Logic-Immo Neuf : fiche programme « /programme-immobilier-<commune>-<code postal>-<identifiant> »
      if (hostMatches(host, 'neuf.logic-immo.com')) {
        return isLogicImmoNeufProgramPath(path);
      }
      return false;
    } catch (_) {
      return false;
    }
  }

  function isControlDisabled(el) {
    if (!el) return true;
    if (el.disabled) return true;
    if (el.getAttribute('aria-disabled') === 'true') return true;
    const cls = String(el.className || '');
    if (/\bdisabled\b/i.test(cls) && el.tagName === 'BUTTON') return true;
    return false;
  }

  function findNextPageControl(currentPage = 1) {
    const nextNum = Math.max(2, (parseInt(currentPage, 10) || 1) + 1);
    const selectors = [
      'a[rel="next"]',
      '[data-qa-id="pagination-next"]',
      '[data-qa-id*="pagination-next" i]',
      '[data-testid*="Paging.next" i]',
      '[data-testid*="nextButton" i]',
      '[data-testid*="pagination-next" i]',
      '[data-testid*="next-page" i]',
      'a[aria-label*="Page suivante" i]',
      'button[aria-label*="Page suivante" i]',
      'a[aria-label*="suivant" i]',
      'button[aria-label*="suivant" i]',
      'a[aria-label*="next" i]',
      'button[aria-label*="next" i]',
      'a[title*="Page suivante" i]',
      'button[title*="Page suivante" i]',
      'a[title*="Suivant" i]',
      'button[title*="Suivant" i]',
    ];
    for (const sel of selectors) {
      const nodes = Array.from(document.querySelectorAll(sel));
      for (const el of nodes) {
        if (!isControlDisabled(el)) {
          const anchor = el.tagName === 'A' ? el : el.closest('a');
          return { el, href: anchor?.href || null };
        }
      }
    }

    // Recherche du lien numéroté (page N+1) dans la barre de pagination SeLoger / Leboncoin
    const navs = Array.from(
      document.querySelectorAll(
        'nav, [aria-label*="pagination" i], [data-qa-id*="pagination" i], [data-testid*="pagination" i], [data-testid*="Paging" i], [class*="pagination" i], [class*="paging" i]'
      )
    );
    for (const nav of navs) {
      const items = Array.from(nav.querySelectorAll('a, button'));
      for (const el of items) {
        if (isControlDisabled(el)) continue;
        const txt = (el.textContent || '').trim();
        const href = el.tagName === 'A' ? el.href || '' : '';
        if (
          txt === String(nextNum) ||
          new RegExp(`[?&](?:page|LISTING-LISTpg)=${nextNum}(?:&|$)`, 'i').test(href)
        ) {
          return { el, href: href || null };
        }
      }
    }

    const candidates = Array.from(document.querySelectorAll('a, button'));
    for (const el of candidates) {
      if (isControlDisabled(el)) continue;
      const txt = (el.textContent || '').trim();
      if (/^(suivant|page\s+suivante|›|»|→|next)$/i.test(txt)) {
        const anchor = el.tagName === 'A' ? el : el.closest('a');
        return { el, href: anchor?.href || null };
      }
    }
    return null;
  }

  function detectHigherPageInDom(currentPage = 1) {
    const cur = parseInt(currentPage, 10) || 1;
    // Motif "Page 1 sur 4" / "Page 1 / 4"
    const bodyTail = (document.body?.innerText || '').slice(-4500);
    const m = bodyTail.match(/page\s+(\d{1,3})\s*(?:sur|\/)\s*(\d{1,3})/i);
    if (m) {
      const total = parseInt(m[2], 10);
      if (Number.isFinite(total) && total > cur) return true;
    }
    return false;
  }

  /**
   * Pagination exacte SeLoger Neuf : `initialReduxState.searchPrograms.<hash>` donne total, page courante et nombre de pages.
   * Fiable uniquement après un chargement complet (le JSON Next.js n'est pas rafraîchi lors d'une navigation interne) :
   * on ne l'utilise que si la page indiquée correspond à celle de l'URL.
   */
  function readSelogerNeufSearchState() {
    try {
      const raw = document.getElementById('__NEXT_DATA__')?.textContent;
      if (!raw) return null;
      const sp = JSON.parse(raw)?.props?.initialReduxState?.searchPrograms;
      if (!sp || typeof sp !== 'object') return null;
      const urlPage = parseInt(new URL(window.location.href).searchParams.get('page') || '1', 10) || 1;
      for (const v of Object.values(sp)) {
        const totalPages = Number(v?.totalPages);
        const cur = Number(v?.currentPage);
        if (Number.isFinite(totalPages) && Number.isFinite(cur) && cur === urlPage) {
          return { total: Number(v.total) || 0, currentPage: cur, totalPages };
        }
      }
    } catch (_) {}
    return null;
  }

  /**
   * Nombre de pièces affiché sur une carte de résultats (texte souvent concaténé : « Appartement 3 pièces2 chambres65 m² ») :
   * 2 si la carte mentionne « 2 pièces » (y compris « du studio au 5 pièces »), N si elle n'affiche QUE d'autres
   * typologies, null si rien d'explicite (dans le doute, la fiche est ouverte).
   */
  function cardRoomsHint(cardText) {
    const t = String(cardText || '').toLowerCase();
    const counts = new Set();
    for (const m of t.matchAll(/(?<!\d)(\d{1,2})\s*pi[èe]ces?(?![a-zà-ÿ])/g)) counts.add(parseInt(m[1], 10));
    for (const m of t.matchAll(/\bdu\s+(studio|\d{1,2})\s*(?:pi[èe]ces?)?\s+au\s+(\d{1,2})\s*pi[èe]ces?/g)) {
      const lo = m[1] === 'studio' ? 1 : parseInt(m[1], 10);
      for (let r = lo; r <= parseInt(m[2], 10); r += 1) counts.add(r);
    }
    if (!counts.size) return null;
    if (counts.has(2)) return 2;
    return Math.min(...counts);
  }

  /* ---------- Cartes hors recherche : bloc « N programmes à proximité », annonces similaires, cartes sponsorisées ---------- */

  function normalizeUiText(raw) {
    return String(raw || '')
      .replace(/[\s  ]+/g, ' ')
      .trim();
  }


  /** Vrai si ce texte (complet) est le titre d'un bloc de résultats hors recherche. */
  function isOutOfSearchHeadingText(raw) {
    const t = normalizeUiText(raw);
    if (!t || t.length > 140) return false;
    return OUT_OF_SEARCH_HEADING_RES.some((re) => re.test(t));
  }


  function isSponsorLabelText(raw) {
    const t = normalizeUiText(raw);
    return Boolean(t) && t.length <= 40 && SPONSOR_LABEL_RE.test(t);
  }

  /** « Sponsorisé - Proche de BUSSY SAINT GEORGES » : bandeau d'une carte payante (texte complet, court). */
  function isSponsorNearText(raw) {
    const t = normalizeUiText(raw);
    return Boolean(t) && t.length <= 120 && SPONSOR_NEAR_RE.test(t);
  }

  /** « Aucun résultat » seul : titre de page sans résultat (au-dessus des programmes proches). */
  function isNoResultHeadingText(raw) {
    const t = normalizeUiText(raw);
    return Boolean(t) && t.length <= 90 && NO_RESULT_HEADING_RE.test(t);
  }

  /** Élément réellement affiché (un modèle masqué « Aucun résultat » d'un menu de saisie ne compte pas). */
  function isRenderedElement(el) {
    if (!el || typeof el.getClientRects !== 'function') return true;
    return el.getClientRects().length > 0;
  }

  /**
   * Bandeau sponsorisé posé À CÔTÉ de sa carte (frère précédent dans la liste) : renvoie les ancres de la carte qui
   * le suit, si ce frère contient une seule fiche et que le bandeau lui-même n'en contient aucune.
   */
  function sponsoredSiblingCardAnchors(markerEl, stopEl) {
    for (let cur = markerEl, up = 0; cur && cur !== stopEl && up < 8; up += 1, cur = cur.parentElement) {
      if (listingAnchorsWithin(cur).length) return [];
      if (normalizeUiText(cur.textContent).length > 160) return [];
      const next = cur.nextElementSibling;
      if (!next) continue;
      const anchors = listingAnchorsWithin(next);
      // « - Proche de … » dans un <span> voisin de « Sponsorisé » : on remonte jusqu'au bandeau entier
      if (!anchors.length) continue;
      const distinct = new Set(anchors.map((a) => canonicalizeListingUrl(a.href))).size;
      return distinct === 1 ? anchors : [];
    }
    return [];
  }


  function parseAnnouncedProgramsText(raw) {
    const m = normalizeUiText(raw).match(ANNOUNCED_PROGRAMS_RE);
    return m ? parseInt(m[1], 10) : null;
  }

  /** `b` est placé après `a` dans le document (ou à l'intérieur de `a`). */
  function isAfterNode(a, b) {
    if (!a || !b || a === b || typeof a.compareDocumentPosition !== 'function') return false;
    return (a.compareDocumentPosition(b) & 4) !== 0; // Node.DOCUMENT_POSITION_FOLLOWING
  }

  function listingAnchorsWithin(el) {
    const out = [];
    if (!el) return out;
    if (typeof el.matches === 'function' && el.matches('a[href]') && isIndividualListingHref(el.href)) out.push(el);
    if (typeof el.querySelectorAll === 'function') {
      for (const a of el.querySelectorAll('a[href]')) {
        if (isIndividualListingHref(a.href)) out.push(a);
      }
    }
    return out;
  }

  /**
   * Plus petit bloc contenant `el` et au moins une fiche : renvoie ses ancres de fiches et le nombre de fiches
   * distinctes (1 = `el` appartient à une carte ; plus = `el` est dans une liste ou une section).
   */
  function nearestListingBlock(el, maxUp = 12) {
    let cur = el;
    for (let up = 0; cur && up < maxUp; up += 1, cur = cur.parentElement) {
      const anchors = listingAnchorsWithin(cur);
      if (anchors.length) {
        return { el: cur, anchors, distinct: new Set(anchors.map((a) => canonicalizeListingUrl(a.href))).size };
      }
    }
    return null;
  }

  /**
   * Analyse la page de résultats (une seule passe sur les textes) :
   * - `boundary` : premier titre de bloc hors recherche, dans l'ordre du document (hors navigation, formulaires et
   *   cartes) ; toutes les fiches qui le suivent sont écartées ;
   * - `sponsoredAnchors` : ancres des cartes portant un libellé « Sponsorisé » (ou un attribut sponsor) ; une carte
   *   = le plus petit bloc qui contient le libellé et UNE seule fiche. Un titre de section « Programmes sponsorisés »
   *   écarte sa section, jamais la page entière ;
   * - `announcedResults` : nombre affiché « N programmes » avant ce bloc (SeLoger Neuf, Logic-Immo Neuf).
   */
  function analyzeSearchPageScope() {
    const out = { boundary: null, boundaryText: '', sponsoredAnchors: new Set(), announcedResults: null };
    const body = document.body;
    if (!body || typeof document.createTreeWalker !== 'function') return out;
    const SKIP_SCOPE =
      'nav, form, button, select, option, label, [role="navigation"], [role="search"], [role="dialog"], [aria-modal="true"]';
    const markers = [];
    let announcedEl = null;
    let announcedText = '';
    const walker = document.createTreeWalker(body, 4 /* NodeFilter.SHOW_TEXT */);
    let visited = 0;
    for (let node = walker.nextNode(); node && visited < 60000; node = walker.nextNode()) {
      visited += 1;
      const data = node.data;
      if (!data || data.length > 200 || !/[a-zà-ÿ]/i.test(data)) continue;
      const parent = node.parentElement;
      if (!parent || parent.closest('script, style, noscript, template')) continue;
      if (isSponsorLabelText(data) || isSponsorNearText(data)) {
        // « Sponsorisé » seul dans un <strong>, suivi de « - Proche de … » : bandeau de carte (1 ou 2 niveaux)
        let near = isSponsorNearText(data);
        for (let el = parent, up = 0; !near && el && up < 2; up += 1, el = el.parentElement) {
          near = isSponsorNearText(el.textContent);
        }
        markers.push({ el: parent, section: SPONSOR_SECTION_RE.test(normalizeUiText(data)), near });
        continue;
      }
      if (!announcedEl && /programme/i.test(data) && !parent.closest(SKIP_SCOPE)) {
        // « 4 programmes » peut être découpé (« 4 » + « programmes » + « 10 lots ») : 2 niveaux au plus
        let found = null;
        let foundText = '';
        if (parseAnnouncedProgramsText(data) != null) {
          found = parent;
          foundText = data;
        } else {
          for (let el = parent, up = 0; el && up < 2; up += 1, el = el.parentElement) {
            const t = el.textContent || '';
            if (t.length <= 60 && parseAnnouncedProgramsText(t) != null) {
              found = el;
              foundText = t;
              break;
            }
          }
        }
        if (found) {
          const blk = nearestListingBlock(found, 6);
          if (!blk || blk.distinct > 1) {
            announcedEl = found;
            announcedText = foundText;
            continue;
          }
        }
      }
      if (out.boundary || !OUT_OF_SEARCH_HINT_RE.test(data) || parent.closest(SKIP_SCOPE)) continue;
      // Le titre peut être découpé en plusieurs nœuds (« 20 » + « programmes à proximité ») : 3 niveaux au plus
      let el = parent;
      for (let up = 0; el && up < 3; up += 1, el = el.parentElement) {
        const txt = normalizeUiText(el.textContent);
        if (txt.length > 140) break;
        if (isOutOfSearchHeadingText(txt) || (isNoResultHeadingText(txt) && isRenderedElement(el))) {
          // Un texte identique À L'INTÉRIEUR d'une carte n'est pas un titre de section
          const blk = nearestListingBlock(el, 6);
          if (!blk || blk.distinct > 1) {
            out.boundary = el;
            out.boundaryText = txt;
          }
          break;
        }
      }
    }
    for (const el of document.querySelectorAll(
      '[data-testid*="sponsor" i], [data-qa-id*="sponsor" i], [class*="sponsor" i], [aria-label*="sponsoris" i], [title*="sponsoris" i]'
    )) {
      markers.push({ el, section: false, near: false });
    }
    if (markers.length) {
      const pageListings = new Set(listingAnchorsWithin(body).map((a) => canonicalizeListingUrl(a.href))).size;
      for (const m of markers) {
        const blk = nearestListingBlock(m.el);
        if (!blk) continue;
        if (blk.distinct === 1 || (m.section && blk.distinct < pageListings)) {
          for (const a of blk.anchors) out.sponsoredAnchors.add(a);
        } else if (m.near) {
          // Bandeau « Sponsorisé - Proche de … » hors de la carte : la carte qui le suit immédiatement
          for (const a of sponsoredSiblingCardAnchors(m.el, blk.el)) out.sponsoredAnchors.add(a);
        }
      }
    }
    if (announcedEl && !(out.boundary && isAfterNode(out.boundary, announcedEl))) {
      out.announcedResults = parseAnnouncedProgramsText(announcedText || '');
    }
    return out;
  }

  function extractSearchResultCards(currentPage = 1, buyType = 'all', targetRooms = 2) {
    let filteredOutRooms = 0;
    const isSelogerNeufPage = /selogerneuf\.com$/i.test(window.location.hostname);
    // Logic-Immo Neuf : « 7 programmes » en tête des résultats (filtre 2 pièces de la recherche)
    const isLogicImmoNeufPage = /(?:^|\.)neuf\.logic-immo\.com$/i.test(window.location.hostname);
    const readsAnnouncedCount = isSelogerNeufPage || isLogicImmoNeufPage;
    // Nettoyer d'éventuels marqueurs précédents
    document.querySelectorAll('[data-maxence-card-idx]').forEach((el) => {
      el.removeAttribute('data-maxence-card-idx');
    });

    const anchors = Array.from(document.querySelectorAll('a[href]'));
    const seen = new Set();
    const cards = [];
    const filterMode = String(buyType || 'all').toLowerCase();
    // Bloc « N programmes à proximité » (hors de la recherche) et cartes « Sponsorisé »
    const scope = analyzeSearchPageScope();
    const outOfSearchUrls = new Set();
    const sponsoredUrls = new Set();

    let firstCardUrl = null;
    for (const a of anchors) {
      if (!isIndividualListingHref(a.href)) continue;
      const canon = canonicalizeListingUrl(a.href);
      // Première fiche AVANT tout filtrage : sert de signature de page (même calcul que CRAWL_GET_PAGE_SIGNATURE)
      if (!firstCardUrl) firstCardUrl = canon;
      if (seen.has(canon)) continue;
      // Tout ce qui suit le titre « N programmes à proximité » / « annonces similaires » ne répond pas à la recherche
      if (scope.boundary && isAfterNode(scope.boundary, a)) {
        outOfSearchUrls.add(canon);
        continue;
      }
      // Carte payante (« Sponsorisé ») : affichée quels que soient les critères de la recherche
      if (scope.sponsoredAnchors.has(a)) {
        sponsoredUrls.add(canon);
        continue;
      }
      seen.add(canon);

      const container =
        a.closest('article, [data-testid*="card" i], [data-qa-id="aditem_container"], [class*="ClassifiedCard" i], [class*="Card" i], li') || a;
      const cardText = (container.textContent || '').replace(/\s+/g, ' ').trim();
      const lowUrl = canon.toLowerCase();

      // Pré-filtrage rapide sur la page de résultats pour éviter d'ouvrir des fiches hors type d'achat
      if (filterMode === 'ancien') {
        if (
          lowUrl.includes('selogerneuf.com') ||
          /\/(annonces\/neuf|programmes?)\//.test(lowUrl) ||
          /\b(?:programme\s+neuf|lancement\s+commercial|vefa|livraison\s+(?:1er|2e|3e|4e|t[1-4]|202[6-9]|203\d)|du\s+studio\s+au)\b/i.test(cardText)
        ) {
          continue;
        }
      } else if (isNeufBuyType(filterMode)) {
        // Sur seloger.com standard, si une recherche est en mode neuf, on ignore les fiches explicitement anciennes
        if (lowUrl.includes('seloger.com') && !lowUrl.includes('selogerneuf.com') && /\/annonces\/achat\//.test(lowUrl)) {
          if (!/\b(?:neuf|vefa|programme|tva\s*5[.,]5|brs|livraison)\b/i.test(cardText)) {
            continue;
          }
        }
      }

      // Recherche T2 : on n'ouvre pas les fiches dont la carte n'affiche QUE d'autres typologies (studio, 3 pièces et +)
      // (sauf SeLoger Neuf : le filtre nb_pieces de la recherche garantit déjà des lots T2 dans chaque programme)
      const roomsHint = isSelogerNeufPage ? null : cardRoomsHint(cardText);
      if (targetRooms && roomsHint != null && roomsHint !== targetRooms) {
        filteredOutRooms += 1;
        continue;
      }

      // Repérer l'élément qui affiche le prix sur la carte (textContent évite les reflows sur chaque nœud)
      let priceEl = a;
      let priceText = '';
      const priceNodes = container.querySelectorAll('span, div, p, strong, a');
      for (const node of priceNodes) {
        if (node.children.length > 2) continue;
        const t = (node.textContent || '').trim();
        if (/^(?:[àa]\s+partir\s+de\s+)?[1-9]\d{1,2}(?:[\s\u00A0\u202F.]\d{3})+\s*€$/i.test(t)) {
          priceEl = node;
          priceText = t;
          break;
        }
      }

      const idx = cards.length;
      priceEl.setAttribute('data-maxence-card-idx', String(idx));
      cards.push({ idx, url: canon, priceText });
    }

    // Cartes écartées car hors recherche (comptées une seule fois, et jamais si la même fiche figure aussi parmi les résultats)
    const filteredOutNearby = [...outOfSearchUrls].filter((u) => !seen.has(u)).length;
    const filteredOutSponsored = [...sponsoredUrls].filter((u) => !seen.has(u) && !outOfSearchUrls.has(u)).length;
    const scopeSummary = {
      filteredOutNearby,
      filteredOutSponsored,
      outOfSearchHeading: scope.boundaryText || null,
      // « 4 programmes » affiché en tête des résultats SeLoger Neuf / Logic-Immo Neuf (null si absent)
      announcedResults: readsAnnouncedCount ? scope.announcedResults : null,
    };

    // SeLoger Neuf : pagination exacte issue de l'état de la page (pas de clic hasardeux)
    if (/selogerneuf\.com$/i.test(window.location.hostname)) {
      const st = readSelogerNeufSearchState();
      if (st) {
        const has = st.currentPage < st.totalPages;
        return {
          ...scopeSummary,
          captcha: false,
          cards,
          firstCardUrl,
          filteredOutRooms,
          hasNextPage: has,
          nextPageHref: has ? buildNextPageUrl(window.location.href, st.currentPage + 1) : null,
          totalPages: st.totalPages,
          totalResults: st.total,
          // Nombre de programmes de la recherche : titre « N programmes » de la page, sinon l'état de la page
          expectedResults: scopeSummary.announcedResults ?? (Number.isFinite(st.total) && st.total > 0 ? st.total : null),
        };
      }
    }

    const nextCtrl = findNextPageControl(currentPage);
    const hasHigherPage = Boolean(nextCtrl) || detectHigherPageInDom(currentPage);
    const nextPageHref =
      nextCtrl?.href ||
      (hasHigherPage ? buildNextPageUrl(window.location.href, (parseInt(currentPage, 10) || 1) + 1) : null);

    return {
      ...scopeSummary,
      captcha: false,
      cards,
      firstCardUrl,
      filteredOutRooms,
      hasNextPage: hasHigherPage,
      nextPageHref,
      expectedResults: readsAnnouncedCount ? scopeSummary.announcedResults : null,
    };
  }

  function renderCrawlHud(hud) {
    const existing = document.getElementById('maxence-immo-crawl-hud');
    if (!hud || hud.hide) {
      if (existing) existing.remove();
      return;
    }

    let host = existing;
    if (!host) {
      host = document.createElement('div');
      host.id = 'maxence-immo-crawl-hud';
      host.style.cssText = 'position:fixed;bottom:18px;left:18px;z-index:2147483647;';
      host.attachShadow({ mode: 'open' });
      document.documentElement.appendChild(host);
    }

    const isCaptcha = hud.status === 'paused_captcha';
    const isPaused = hud.status === 'paused' || isCaptcha;
    // Collecte close : plus de Pause/Arrêter (« Arrêter » changeait une collecte terminée en « arrêtée »)
    const isOver = hud.status === 'completed' || hud.status === 'stopped' || hud.status === 'error';
    const accent = isCaptcha
      ? '#E5A50A'
      : hud.status === 'completed'
        ? '#2EC27E'
        : hud.status === 'error'
          ? '#E5484D'
          : hud.status === 'stopped'
            ? '#94A3B8'
            : '#DFB675';
    const label = isCaptcha
      ? 'VÉRIFICATION HUMAINE REQUISE'
      : hud.status === 'paused'
        ? 'COLLECTE EN PAUSE'
        : hud.status === 'completed'
          ? 'COLLECTE TERMINÉE'
          : hud.status === 'error'
            ? 'COLLECTE INTERROMPUE'
            : hud.status === 'stopped'
              ? 'COLLECTE ARRÊTÉE'
              : 'COLLECTE ASSISTÉE EN COURS';

    const capStr = hud.max_listings > 0
      ? `${hud.captured_count || 0}/${hud.max_listings}`
      : `${hud.captured_count || 0} nouv.${hud.merged_count ? ` · ${hud.merged_count} dbl` : ''}`;
    const pageStr = hud.max_pages > 0
      ? `P.${hud.current_page || 1}/${hud.max_pages}`
      : `P.${hud.current_page || 1}`;

    host.shadowRoot.innerHTML = `
      <style>
        .hud{font-family:-apple-system,Segoe UI,sans-serif;background:#101E30;color:#F6F5F0;padding:12px 15px;border-radius:12px;border-left:4px solid ${accent};box-shadow:0 14px 34px rgba(0,0,0,0.34);width:360px;font-size:12.5px;line-height:1.4;}
        .top{display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:5px;}
        .kicker{font-size:10.5px;font-weight:800;letter-spacing:0.06em;color:${accent};}
        .count{font-family:ui-monospace,Consolas,monospace;font-size:11.5px;background:rgba(255,255,255,0.1);padding:2px 7px;border-radius:99px;}
        .msg{color:#CBD5E1;font-size:12px;margin-bottom:9px;}
        .btns{display:flex;gap:8px;}
        button{border:none;border-radius:7px;padding:6px 11px;font-size:12px;font-weight:600;cursor:pointer;}
        .btn-resume{background:#2EC27E;color:#101E30;}
        .btn-pause{background:rgba(255,255,255,0.14);color:#fff;}
        .btn-stop{background:#C8323B;color:#fff;margin-left:auto;}
      </style>
      <div class="hud">
        <div class="top">
          <span class="kicker">${escHtml(label)}</span>
          <span class="count">${escHtml(capStr)} · ${escHtml(pageStr)}</span>
        </div>
        <div class="msg">${escHtml(hud.current_action || '')}</div>
        <div class="btns">
          ${
            isOver
              ? `<button class="btn-pause" id="hud-close">Fermer</button>`
              : `${
                  isPaused
                    ? `<button class="btn-resume" id="hud-resume">Reprendre</button>`
                    : `<button class="btn-pause" id="hud-pause">Pause</button>`
                }
          <button class="btn-stop" id="hud-stop">Arrêter</button>`
          }
        </div>
      </div>
    `;

    host.shadowRoot.getElementById('hud-close')?.addEventListener('click', () => host.remove());
    host.shadowRoot.getElementById('hud-resume')?.addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'CRAWL_HUD_ACTION', action: 'resume' });
    });
    host.shadowRoot.getElementById('hud-pause')?.addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'CRAWL_HUD_ACTION', action: 'pause' });
    });
    host.shadowRoot.getElementById('hud-stop')?.addEventListener('click', () => {
      chrome.runtime.sendMessage({ type: 'CRAWL_HUD_ACTION', action: 'stop' });
    });
  }

  function expandDescriptionIfTruncated() {
    try {
      const buttons = Array.from(document.querySelectorAll('button, a[role="button"], span[role="button"], [role="button"]'));
      const isSelogerNeuf = /selogerneuf\.com/i.test(window.location.href);
      let clicked = 0;
      for (const btn of buttons) {
        if (clicked >= 5) break;
        const txt = (btn.innerText || btn.textContent || '').replace(/\s+/g, ' ').trim();
        const isGenericExpand =
          /^(voir\s+plus|voir\s+tous\s+les\s+crit[èe]res|afficher\s+tous\s+les\s+crit[èe]res|lire\s+la\s+suite|afficher\s+plus|afficher\s+la\s+suite|en\s+savoir\s+plus\s+sur\s+ce\s+bien|voir\s+toute\s+la\s+description)$/i.test(
            txt
          );
        // Sur SeLoger Neuf, déplier automatiquement l'accordéon "APPARTEMENT 2 PIÈCES" s'il est fermé
        const isNeufT2Accordion =
          isSelogerNeuf &&
          /appartement\s+2\s+pi[èe]ces/i.test(txt) &&
          txt.length <= 120 &&
          btn.getAttribute('aria-expanded') !== 'true';
        if (isGenericExpand || isNeufT2Accordion) {
          const rect = btn.getBoundingClientRect();
          if (rect.width > 0 && rect.height > 0) {
            btn.click();
            clicked += 1;
          }
        }
      }
      return clicked > 0;
    } catch (_) {
      return false;
    }
  }

  async function captureDetailForCrawl(buyType = 'all', priceCaps = null) {
    // Annuler tout scan passif automatique pour éviter un double envoi concurrent sur le même onglet
    clearTimeout(timer);
    clearTimeout(retryTimer);
    clearTimeout(scrollTimer);

    if (detectCaptchaOnPage()) {
      return { captcha: true, captured: false };
    }
    // Défilement doux pour déclencher le chargement paresseux de "Détails du prix", "Critères", "Charges futures", "Lots T2" et "Quartier"
    const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    if (maxScroll > 200) {
      window.scrollTo({ top: Math.round(maxScroll * 0.38), behavior: 'smooth' });
      await new Promise((r) => setTimeout(r, 600));
      if (expandDescriptionIfTruncated()) {
        await new Promise((r) => setTimeout(r, 450));
      }
      window.scrollTo({ top: Math.round(maxScroll * 0.72), behavior: 'smooth' });
      await new Promise((r) => setTimeout(r, 850));
      if (expandDescriptionIfTruncated()) {
        await new Promise((r) => setTimeout(r, 400));
      }
    } else {
      expandDescriptionIfTruncated();
      await new Promise((r) => setTimeout(r, 500));
    }

    if (detectCaptchaOnPage()) {
      return { captcha: true, captured: false };
    }

    let payload = extractListingFromPage(true);
    if (!payload) {
      // Seconde tentative après hydratation React/Next tardive (SeLoger / SeLoger Neuf / Bien'ici / Leboncoin)
      await new Promise((r) => setTimeout(r, 1500));
      if (detectCaptchaOnPage()) {
        return { captcha: true, captured: false };
      }
      payload = extractListingFromPage(true);
    }
    if (!payload) {
      const isNeuf = /selogerneuf\.com/i.test(window.location.href);
      const isLogic = Boolean(logicImmoLocationFromUrl(window.location.href));
      return {
        captcha: false,
        captured: false,
        reason: isLogic
          ? 'Aucun lot T2 (2 pièces) lisible sur la fiche Logic-Immo — le prix « à partir de » du programme n\'est jamais utilisé'
          : isNeuf
            ? 'Aucun lot T2 disponible dans ce programme'
            : 'Annonce incomplète ou non exploitable',
      };
    }

    if (!matchesBuyTypeFilter(payload.property_type, buyType)) {
      const modeLabel =
        {
          ancien: 'Ancien uniquement',
          neuf: 'Neuf uniquement',
          neuf_vefa: 'Neuf VEFA + PTZ uniquement',
          neuf_tva55: 'Neuf TVA 5,5 % uniquement',
          neuf_brs: 'BRS uniquement',
          brs_tva: 'TVA 5,5 % / BRS uniquement',
        }[String(buyType || '').toLowerCase()] || buyType;
      const ptLabel = CRAWL_FORMULA_LABELS[payload.property_type] || payload.property_type;
      return {
        captcha: false,
        captured: false,
        reason: `Filtré (${modeLabel} — bien ${ptLabel} ignoré)`,
      };
    }

    const capReason = crawlPriceCapReason(payload.property_type, payload.price, priceCaps);
    if (capReason) {
      return {
        captcha: false,
        captured: false,
        reason: `Filtré (${capReason})`,
      };
    }

    lastCapturedKey = buildCaptureKey(payload);
    lastCapturedHasAddress = Boolean(payload.raw_address);

    return new Promise((resolve) => {
      chrome.runtime.sendMessage({ type: 'INGEST_LISTING', payload, crawlCapture: true }, (resp) => {
        if (chrome.runtime.lastError || !resp?.ok) {
          lastCapturedKey = null;
          resolve({
            captcha: false,
            captured: false,
            reason: resp?.error || chrome.runtime.lastError?.message || 'Erreur ingestion',
          });
          return;
        }
        showFloatingBadge(resp.data);
        resolve({
          captcha: false,
          captured: true,
          created: Boolean(resp.data?.created),
          deduplicated: Boolean(resp.data?.deduplicated),
          title: resp.data?.listing?.title || payload.title,
          score: resp.data?.listing?.score?.total ?? null,
        });
      });
    });
  }

  function applyEnabledChange(nextEnabled, immediate = false) {
    const nextBool = Boolean(nextEnabled);
    const now = Date.now();
    // Déduplique le double déclenchement ENABLED_CHANGED + storage.onChanged (< 300ms)
    if (nextBool === enabled && now - lastEnabledSyncTs < 350) {
      return;
    }
    lastEnabledSyncTs = now;
    enabled = nextBool;
    clearTimeout(timer);
    clearTimeout(retryTimer);
    clearTimeout(scrollTimer);
    syncPassiveWatchers();
    if (!enabled) {
      document.getElementById('maxence-immo-toast-host')?.remove();
      return;
    }
    lastCapturedKey = null;
    if (immediate) {
      scanAndCapture(false);
      retryTimer = setTimeout(() => scanAndCapture(false), 1800);
    } else {
      scheduleScan();
    }
  }

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'ENABLED_CHANGED') {
      applyEnabledChange(Boolean(msg.enabled), true);
      sendResponse({ ok: true, enabled });
      return;
    }
    if (msg?.type === 'TAB_URL_CHANGED') {
      if (msg.url && msg.url !== lastObservedHref) {
        lastObservedHref = msg.url;
        lastCapturedKey = null;
        if (enabled) scheduleScan();
      }
      sendResponse({ ok: true });
      return;
    }
    if (msg?.type === 'FORCE_CAPTURE') {
      expandDescriptionIfTruncated();
      setTimeout(() => scanAndCapture(true), 220);
      sendResponse({ ok: true });
      return;
    }
    if (msg?.type === 'CRAWL_HUD_UPDATE') {
      renderCrawlHud(msg.hud);
      sendResponse({ ok: true });
      return;
    }
    if (msg?.type === 'CRAWL_GET_PAGE_SIGNATURE') {
      const captcha = detectCaptchaOnPage();
      let firstCardUrl = null;
      let cardCount = 0;
      const seen = new Set();
      for (const a of document.querySelectorAll('a[href]')) {
        if (!isIndividualListingHref(a.href)) continue;
        const c = canonicalizeListingUrl(a.href);
        if (seen.has(c)) continue;
        seen.add(c);
        if (!firstCardUrl) firstCardUrl = c;
        cardCount += 1;
      }
      sendResponse({ url: window.location.href, firstCardUrl, cardCount, captcha });
      return;
    }
    if (msg?.type === 'CRAWL_SCAN_SEARCH_PAGE') {
      (async () => {
        if (msg.hud) renderCrawlHud(msg.hud);
        if (detectCaptchaOnPage()) {
          sendResponse({ captcha: true, cards: [], hasNextPage: false });
          return;
        }
        // Défilement progressif jusqu'en bas pour charger TOUTES les cartes lazy-loaded ET la barre de pagination SeLoger/Leboncoin
        const totalH = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
        if (totalH > 300) {
          for (const frac of [0.35, 0.7, 1.0]) {
            window.scrollTo({ top: Math.round(totalH * frac), behavior: 'smooth' });
            await new Promise((r) => setTimeout(r, 480));
          }
          window.scrollTo({ top: 0, behavior: 'smooth' });
          await new Promise((r) => setTimeout(r, 380));
        } else {
          await new Promise((r) => setTimeout(r, 350));
        }
        sendResponse(
          extractSearchResultCards(
            msg.currentPage || 1,
            msg.buyType || 'all',
            msg.targetRooms === undefined ? 2 : msg.targetRooms
          )
        );
      })();
      return true;
    }
    if (msg?.type === 'CRAWL_HIGHLIGHT_CARD') {
      if (msg.hud) renderCrawlHud(msg.hud);
      const target = document.querySelector(`[data-maxence-card-idx="${msg.idx}"]`);
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        const prevOutline = target.style.outline;
        const prevRadius = target.style.borderRadius;
        target.style.outline = '3px solid #DFB675';
        target.style.borderRadius = '6px';
        setTimeout(() => {
          target.style.outline = prevOutline;
          target.style.borderRadius = prevRadius;
        }, 1600);
      }
      sendResponse({ ok: true });
      return;
    }
    if (msg?.type === 'CRAWL_GO_NEXT_PAGE') {
      (async () => {
        const curPage = msg.currentPage || 1;
        // SeLoger Neuf : navigation par URL exacte (page suivante calculée depuis l'état de la page)
        if (/selogerneuf\.com$/i.test(window.location.hostname)) {
          const st = readSelogerNeufSearchState();
          const nextNum = st ? st.currentPage + 1 : curPage + 1;
          sendResponse({
            clicked: false,
            href: !st || st.currentPage < st.totalPages ? buildNextPageUrl(window.location.href, nextNum) : null,
          });
          return;
        }
        let nextCtrl = findNextPageControl(curPage);
        if (!nextCtrl) {
          // Scroll en bas pour monter une pagination lazy-loaded
          window.scrollTo({ top: document.documentElement.scrollHeight, behavior: 'smooth' });
          await new Promise((r) => setTimeout(r, 650));
          nextCtrl = findNextPageControl(curPage);
        }
        const fallbackHref = buildNextPageUrl(window.location.href, curPage + 1);
        if (!nextCtrl) {
          sendResponse({ clicked: false, href: fallbackHref });
          return;
        }
        nextCtrl.el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        await new Promise((r) => setTimeout(r, 250));
        const href = nextCtrl.href || fallbackHref;
        try {
          nextCtrl.el.click();
        } catch (_) {}
        sendResponse({ clicked: true, href });
      })();
      return true;
    }
    if (msg?.type === 'CRAWL_CAPTURE_DETAIL') {
      if (msg.hud) renderCrawlHud(msg.hud);
      captureDetailForCrawl(msg.buyType || 'all', msg.priceCaps || null).then((res) => sendResponse(res));
      return true;
    }
  });

  // Détection SPA réelle (active uniquement quand la capture est ON sur un portail immo ; 0 CPU en veille)
  let lastObservedHref = window.location.href;
  function checkHrefChange() {
    if (window.location.href !== lastObservedHref) {
      lastObservedHref = window.location.href;
      lastCapturedKey = null;
      refreshCrawlTabState();
      if (enabled) scheduleScan();
    }
  }
  window.addEventListener('popstate', checkHrefChange);
  window.addEventListener('hashchange', checkHrefChange);
})();
