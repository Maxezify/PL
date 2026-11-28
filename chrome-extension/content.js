(() => {
  if (window.location.hostname === '127.0.0.1' || window.location.hostname === 'localhost') {
    return;
  }

  let enabled = false;
  let lastCapturedKey = null;
  let timer = null;

  const KNOWN_PORTALS = [
    { host: 'seloger.com', name: 'SeLoger' },
    { host: 'selogerneuf.com', name: 'SeLoger Neuf' },
    { host: 'bienici.com', name: "Bien'ici" },
    { host: 'leboncoin.fr', name: 'Leboncoin' },
    { host: 'pap.fr', name: 'PAP' },
    { host: 'orpi.com', name: 'Orpi' },
    { host: 'laforet.com', name: 'Laforêt' },
    { host: 'century21.fr', name: 'Century 21' },
    { host: 'guy-hoquet.com', name: 'Guy Hoquet' },
    { host: 'foncia.com', name: 'Foncia' },
    { host: 'nexity.fr', name: 'Nexity' },
    { host: 'logic-immo.com', name: 'Logic-Immo' },
    { host: 'immobilier.notaires.fr', name: 'Notaires de France' },
    { host: 'moteurimmo.fr', name: 'MoteurImmo' },
    { host: 'bouygues-immobilier.com', name: 'Bouygues Immobilier' },
    { host: 'kaufmanbroad.fr', name: 'Kaufman & Broad' },
    { host: 'cogedim.com', name: 'Cogedim' },
    { host: 'coopfonciere.com', name: 'Coop Foncière (BRS)' },
  ];

  function detectPortalName() {
    const h = window.location.hostname.toLowerCase();
    const match = KNOWN_PORTALS.find((p) => h.includes(p.host));
    return match ? match.name : h.replace(/^www\./, '');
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

  function parseFrenchPrice(text) {
    // Ex: "235 000 €", "235.000€", "235000 €"
    const matches = [...text.matchAll(/\b([1-9]\d{1,2}(?:[\s\u00A0\u202F.]\d{3})+|\d{5,7})\s*€/g)];
    for (const m of matches) {
      const n = parseInt(m[1].replace(/[^\d]/g, ''), 10);
      if (n >= 55000 && n <= 1200000) return n;
    }
    return null;
  }

  function parseSurface(text) {
    const m = text.match(/\b(\d{2,3}(?:[.,]\d{1,2})?)\s*m²/i);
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

  function parsePostalAndCommune(text, ldObjects) {
    for (const obj of ldObjects) {
      const addr = obj?.address || obj?.itemOffered?.address;
      if (addr?.postalCode && /^\d{5}$/.test(String(addr.postalCode))) {
        return {
          postal_code: String(addr.postalCode),
          commune: addr.addressLocality || '',
          raw_address: addr.streetAddress || null,
        };
      }
    }
    // Recherche motif "Commune (94120)" ou "94120 Fontenay-sous-Bois"
    const m1 = text.match(/([A-ZÉÈÊÀÂÇÎÏÔÙÛ][A-Za-zéèêàâçîïôùû'’\- ]{2,36})\s*\(?(750\d{2}|93\d{3}|94\d{3}|77\d{3}|\d{5})\)?/);
    if (m1) {
      return { postal_code: m1[2], commune: m1[1].trim(), raw_address: null };
    }
    const m2 = text.match(/\b(750\d{2}|93\d{3}|94\d{3}|77\d{3})\s+([A-ZÉÈÊÀÂÇÎÏÔÙÛ][A-Za-zéèêàâçîïôùû'’\-]{2,30})/);
    if (m2) {
      return { postal_code: m2[1], commune: m2[2].trim(), raw_address: null };
    }
    return { postal_code: '', commune: '', raw_address: null };
  }

  function parseDpeInfo(text) {
    const kwhMatch = text.match(/\b(\d{2,3})\s*kWh(?:\s*ep)?\s*\/\s*m²/i);
    const gesMatch = text.match(/\b(\d{1,3})\s*kg\s*(?:éq\.?\s*)?CO[2₂]\s*\/\s*m²/i);
    const dpeNumMatch = text.match(/\b(\d{4}[A-Z]\d{7}[A-Z])\b/);
    let letter = null;
    const dpeLetMatch = text.match(/(?:DPE|Classe\s+[ée]nergie|[ÉE]nergie)\s*[:\-]?\s*([A-G])\b/i);
    if (dpeLetMatch) letter = dpeLetMatch[1].toUpperCase();
    else if (kwhMatch) {
      const k = parseInt(kwhMatch[1], 10);
      letter = k <= 70 ? 'A' : k <= 110 ? 'B' : k <= 180 ? 'C' : k <= 250 ? 'D' : k <= 330 ? 'E' : k <= 420 ? 'F' : 'G';
    }
    return {
      dpe_letter: letter,
      dpe_kwh: kwhMatch ? parseFloat(kwhMatch[1]) : null,
      ges_kg: gesMatch ? parseFloat(gesMatch[1]) : null,
      dpe_number: dpeNumMatch ? dpeNumMatch[1] : null,
    };
  }

  function detectPropertyType(text, url) {
    const combined = `${text} ${url}`.toLowerCase();
    if (combined.includes('bail réel solidaire') || /\bbrs\b/.test(combined)) return 'neuf_brs';
    if (combined.includes('tva 5,5') || combined.includes('tva 5.5') || combined.includes('tva réduite')) return 'neuf_tva55';
    if (combined.includes('vefa') || combined.includes('programme neuf') || combined.includes('selogerneuf') || combined.includes('livraison 202')) return 'neuf_vefa';
    return 'ancien';
  }

  function extractListingFromPage() {
    const url = window.location.href;
    const h1 = document.querySelector('h1')?.innerText?.trim() || '';
    const ogTitle = document.querySelector('meta[property="og:title"]')?.content?.trim() || '';
    const title = (h1 || ogTitle || document.title || '').slice(0, 160);
    const bodyText = (document.body?.innerText || '').slice(0, 28000);
    const ldObjects = parseJsonLd();

    // Éviter de déclencher sur des pages de résultats de recherche (multi-annonces)
    const lowerUrl = url.toLowerCase();
    const looksLikeSearchPage =
      (/\/(recherche|list|annonces\/?(\?|$))/i.test(lowerUrl) && !/\/\d{6,}/.test(lowerUrl)) &&
      !ldObjects.some((o) => /RealEstateListing|Apartment|Residence|SingleFamilyResidence|Product/i.test(String(o?.['@type'] || '')));
    if (looksLikeSearchPage) return null;

    let price = null;
    for (const obj of ldObjects) {
      const p = obj?.offers?.price || obj?.price;
      if (p && Number(p) >= 55000 && Number(p) <= 1200000) {
        price = Math.round(Number(p));
        break;
      }
    }
    if (!price) price = parseFrenchPrice(`${title}\n${bodyText.slice(0, 5000)}`);

    const surface_m2 = parseSurface(`${title}\n${bodyText.slice(0, 6000)}`);
    const { postal_code, commune, raw_address } = parsePostalAndCommune(`${title}\n${bodyText.slice(0, 6000)}`, ldObjects);

    // Condition stricte pour considérer la page comme une annonce immobilière exploitable
    if (!price || !surface_m2 || !postal_code) return null;
    const hasImmoSignal =
      /appartement|maison|pi[èe]ce|chambre|dpe|copropri[ée]t[ée]|achat|vente|programme neuf|brs/i.test(
        `${title} ${bodyText.slice(0, 4000)}`
      );
    if (!hasImmoSignal) return null;

    const rooms = parseRooms(`${title} ${bodyText.slice(0, 4000)}`);
    const bedrooms = parseBedrooms(`${title} ${bodyText.slice(0, 6000)}`);
    const dpe = parseDpeInfo(bodyText);
    const property_type = detectPropertyType(`${title} ${bodyText.slice(0, 5000)}`, url);

    let coord = null;
    for (const obj of ldObjects) {
      const geo = obj?.geo || obj?.itemOffered?.geo;
      if (geo?.latitude && geo?.longitude) {
        coord = { lat: Number(geo.latitude), lon: Number(geo.longitude) };
        break;
      }
    }

    const coproMatch = bodyText.match(/charges[^€\n]{0,30}?(\d{2,4})\s*€\s*\/\s*(mois|an)/i);
    let monthly_copro_charges = null;
    if (coproMatch) {
      const raw = parseInt(coproMatch[1], 10);
      monthly_copro_charges = String(coproMatch[2].toLowerCase() === 'an' ? Math.round(raw / 12) : raw);
    }

    const taxMatch = bodyText.match(/taxe\s+fonci[èe]re[^€\n]{0,25}?(\d{3,4})\s*€/i);
    const annual_property_tax = taxMatch ? taxMatch[1] : null;

    return {
      title: title || `Bien ${surface_m2} m² — ${commune || postal_code}`,
      url,
      source_portal: detectPortalName(),
      property_type,
      price: String(price),
      surface_m2,
      rooms,
      bedrooms,
      commune: commune || postal_code,
      postal_code,
      raw_address,
      coord,
      dpe_letter: dpe.dpe_letter,
      dpe_kwh: dpe.dpe_kwh,
      ges_letter: null,
      ges_kg: dpe.ges_kg,
      dpe_number: dpe.dpe_number,
      dpe_date: null,
      floor: null,
      construction_year: null,
      has_balcony_or_terrace: /\b(balcon|terrasse|loggia|jardin)\b/i.test(bodyText.slice(0, 6000)),
      has_elevator: /\bascenseur\b/i.test(bodyText.slice(0, 6000)) ? true : null,
      has_parking: /\b(parking|box|garage)\b/i.test(bodyText.slice(0, 6000)),
      monthly_copro_charges,
      annual_property_tax,
      monthly_brs_fee: null,
      description: bodyText.slice(0, 1200),
      image_url: document.querySelector('meta[property="og:image"]')?.content || null,
    };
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
          <div>${errorMsg}</div>
        </div>
      `;
    } else {
      const l = result.listing;
      const score = l.score.total;
      const color = score >= 76 ? '#2EC27E' : score >= 55 ? '#E5A50A' : '#E05252';
      const walk =
        l.geo.walk_minutes != null
          ? `${l.geo.walk_minutes.toFixed(0)} min → ${l.geo.nearest_station_name}`
          : l.geo.confidence === 'multiple_candidates'
            ? `${l.geo.ademe_candidates.length} candidats ADEME`
            : 'Adresse à confirmer';
      const monthly = l.financing ? `${Math.round(Number(l.financing.monthly_credit_with_insurance))} €/m` : '—';
      shadow.innerHTML = `
        <style>
          .box{font-family:-apple-system,Segoe UI,sans-serif;background:#101E30;color:#F4F3EF;padding:12px 14px;border-radius:10px;border-left:4px solid ${color};box-shadow:0 12px 30px rgba(0,0,0,0.3);width:320px;font-size:12.5px;line-height:1.4;}
          .top{display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;}
          .brand{font-weight:700;color:#DFB675;font-size:12px;letter-spacing:0.03em;}
          .score{background:${color};color:#101E30;font-weight:800;padding:2px 8px;border-radius:99px;font-size:12px;}
          .meta{color:#CBD5E1;font-size:12px;margin-top:4px;}
          button{background:none;border:none;color:#98A9BE;cursor:pointer;font-size:14px;margin-left:6px;}
        </style>
        <div class="box">
          <div class="top">
            <span class="brand">MAXENCE-IMMO · CAPTURÉ</span>
            <div><span class="score">${score}/100</span><button id="x">✕</button></div>
          </div>
          <div style="font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${l.title}</div>
          <div class="meta">${walk} · LBP ${monthly}</div>
        </div>
      `;
    }

    document.documentElement.appendChild(host);
    shadow.getElementById('x')?.addEventListener('click', () => host.remove());
    setTimeout(() => host.remove(), 7500);
  }

  function scanAndCapture(force = false) {
    if (!enabled && !force) return;
    const payload = extractListingFromPage();
    if (!payload) {
      if (force) showFloatingBadge(null, 'Aucune annonce immobilière détectée sur cette page.');
      return;
    }
    const key = `${payload.url}|${payload.price}|${payload.surface_m2}`;
    if (!force && key === lastCapturedKey) return;
    lastCapturedKey = key;

    chrome.runtime.sendMessage({ type: 'INGEST_LISTING', payload }, (resp) => {
      if (chrome.runtime.lastError) return;
      if (resp?.ok) {
        showFloatingBadge(resp.data);
      } else {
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
    timer = setTimeout(() => scanAndCapture(false), 900);
  }

  // Écoute des changements d'état ON/OFF et des déclenchements manuels depuis le popup
  chrome.storage.local.get(['enabled'], (res) => {
    enabled = Boolean(res.enabled);
    if (enabled) scheduleScan();
  });

  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === 'local' && changes.enabled) {
      enabled = Boolean(changes.enabled.newValue);
      if (enabled) scheduleScan();
    }
  });

  chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
    if (msg?.type === 'FORCE_CAPTURE') {
      scanAndCapture(true);
      sendResponse({ ok: true });
    }
  });

  // Support SPA (Leboncoin, Bien'ici, SeLoger)
  const origPush = history.pushState;
  history.pushState = function (...args) {
    const ret = origPush.apply(this, args);
    scheduleScan();
    return ret;
  };
  window.addEventListener('popstate', scheduleScan);
})();
