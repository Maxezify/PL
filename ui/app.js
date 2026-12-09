(() => {
  const DEFAULT_MAP_POINT_TYPES = {
    interchange: true,
    rera: true,
    rerc: true,
    rerd: true,
    m14: true,
    m1: true,
    m7: true,
    m8: true,
    m9: true,
    m11: true,
    gpe: true,
    listings: true,
    isochrones: true,
  };

  function loadSavedPointTypes() {
    try {
      const raw = localStorage.getItem('maxence_map_point_types');
      if (!raw) return { ...DEFAULT_MAP_POINT_TYPES };
      const parsed = JSON.parse(raw);
      const merged = { ...DEFAULT_MAP_POINT_TYPES };
      for (const k of Object.keys(DEFAULT_MAP_POINT_TYPES)) {
        if (typeof parsed[k] === 'boolean') merged[k] = parsed[k];
      }
      return merged;
    } catch (_) {
      return { ...DEFAULT_MAP_POINT_TYPES };
    }
  }

  function savePointTypes(pt) {
    try {
      localStorage.setItem('maxence_map_point_types', JSON.stringify(pt));
    } catch (_) {}
  }

  // Lignes de métro en service prises en compte (le Grand Paris Express est traité à part)
  const METRO_LINES_IN_SERVICE = ['M1', 'M7', 'M8', 'M9', 'M11', 'M14'];

  const state = {
    data: null,
    theme: document.documentElement.dataset.theme === 'dark' ? 'dark' : 'light',
    activeView: 'overview',
    dirtyViews: new Set(['overview', 'roadmap', 'banks', 'map', 'search', 'listings', 'finance', 'backup']),
    banks: null,
    banksSaving: Promise.resolve(),
    banksDetails: new Map(),
    /** Guide « courtier » déplié ou replié par vous, par onglet (sinon : déplié si le mode courtier est actif). */
    brokerGuideOpen: new Map(),
    vefa: null,
    vefaSaving: Promise.resolve(),
    vefaDetails: new Map(),
    roadmapOpen: new Set(),
    /** Encadrés repliables de la feuille de route (guide de lecture, lexique) ouverts par vous. */
    roadmapPanels: new Set(),
    /** Dernier modèle affiché : sert à comparer un courrier modifié à son exemple pendant la frappe. */
    roadmapModel: null,
    roadmapSaveTimer: null,
    roadmapSaving: Promise.resolve(),
    roadmapFactErrors: new Map(),
    collectedOpen: new Map(),
    mapFilter: 'all',
    mapPointTypes: loadSavedPointTypes(),
    mapIsoSelectedOnly: false,
    mapShowLabels: null,
    mapStationSearch: '',
    selectedStationId: null,
    listingsFilter: 'all',
    listingsSearch: '',
    // Onglet Annonces : formule (all | brs | hors_brs | neuf_vefa | neuf_tva55 | ancien) et « sous mon plafond »
    listingsFormula: 'all',
    listingsUnderCap: false,
    selectedListingId: null,
    lastDetailRenderKey: null,
    selectedEnvelopeKind: 'neuf_vefa',
    searchMode: 'all',
    searchNegoPct: 5,
    searchPreset: 'top_budget',
    searchLaunchMode: 'auto',
    searchCustomStationIds: [],
    activeCrawl: null,
    activeDossierPath: null,
    lastUpdateInfo: null,
    extStatus: null,
    map: null,
    mapTileLayers: null,
    mapActiveBase: null,
    mapLayers: { isochrones: null, stations: null, selectionRing: null, labels: null, listings: null, route: null },
    stationMarkersById: new Map(),
    isoLayersById: new Map(),
    pendingBackup: null,
    taxCache: {},
    taxInFlight: {},
    bootstrapSeq: 0,
    bootstrapTimer: null,
    pendingBootstrapOpts: null,
    sseSource: null,
    sseReconnectTimer: null,
    sseReconnectDelay: 1200,
    listingsSearchTimer: null,
  };

  const $ = (sel) => document.querySelector(sel);
  const $$ = (sel) => Array.from(document.querySelectorAll(sel));

  function fmtEur(val) {
    const n = Number(val ?? 0);
    if (!Number.isFinite(n)) return '—';
    // Espace insécable classique : l'espace fine (U+202F) d'Intl manque dans certaines polices
    return new Intl.NumberFormat('fr-FR', { maximumFractionDigits: 0 }).format(Math.round(n)).replace(/\u202f/g, '\u00a0') + '\u00a0€';
  }

  /** Nombre à la française : virgule décimale, espace insécable pour les milliers, au plus `dp` décimales. */
  function fmtNum(val, dp = 1) {
    const n = Number(val);
    if (!Number.isFinite(n)) return '—';
    return n.toLocaleString('fr-FR', { maximumFractionDigits: dp }).replace(/\u202f/g, '\u00a0');
  }

  function fmtM2(val) {
    return `${fmtNum(val, 1)}\u00a0m²`;
  }

  function fmtPct(val, dp = 1) {
    const n = Number(val ?? 0);
    if (!Number.isFinite(n)) return '—';
    return n.toFixed(dp).replace('.', ',') + ' %';
  }

  function esc(str) {
    // Les montants formatés par le moteur Rust utilisent l'espace fine U+202F, absente de certaines polices
    return String(str ?? '')
      .replaceAll('\u202f', '\u00a0')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&#39;');
  }

  function scoreClass(score) {
    if (score >= 76) return 'score-high';
    if (score >= 55) return 'score-mid';
    return 'score-low';
  }

  function toast(msg, kind = 'info') {
    const stack = $('#toast-stack');
    const el = document.createElement('div');
    el.className = `toast ${kind}`;
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => el.remove(), 4200);
  }

  async function api(path, options = {}) {
    const res = await fetch(path, {
      headers: { 'Content-Type': 'application/json', ...(options.headers || {}) },
      ...options,
    });
    if (!res.ok) {
      const txt = await res.text();
      throw new Error(txt || `Erreur HTTP ${res.status}`);
    }
    if (res.status === 204) return null;
    return res.json();
  }

  async function fetchMunicipalTax(postalCode, commune, surfaceM2, propertyType = '') {
    const cp = String(postalCode || '').trim();
    const m2 = Math.max(15, Math.round(Number(surfaceM2 || 40) * 10) / 10);
    const pt = String(propertyType || '').trim().toLowerCase();
    const key = `${cp}|${String(commune || '').trim().toLowerCase()}|${m2}|${pt}`;
    if (state.taxCache[key]) return state.taxCache[key];
    if (state.taxInFlight[key]) return state.taxInFlight[key];
    const params = new URLSearchParams();
    if (cp) params.set('postal_code', cp);
    if (commune) params.set('commune', commune);
    params.set('surface_m2', String(m2));
    if (pt) params.set('property_type', pt);
    const req = api(`/api/taxe-fonciere?${params.toString()}`)
      .then((data) => {
        state.taxCache[key] = data;
        delete state.taxInFlight[key];
        return data;
      })
      .catch((err) => {
        delete state.taxInFlight[key];
        throw err;
      });
    state.taxInFlight[key] = req;
    return req;
  }

  function renderTaxInfoHtml(info, { compact = false } = {}) {
    const badgeCls = info.live_dgfip ? 'tax-info-source live' : 'tax-info-source';
    const m2Str = Number(info.surface_m2 || 40).toFixed(0);
    return `
      <div class="tax-info-head">
        <span class="tax-info-title">Taxe foncière — ${esc(info.commune)} (${esc(info.postal_code || info.insee_code)})</span>
        <span class="${badgeCls}">${esc(info.source_label)}</span>
      </div>
      <div class="tax-info-metrics">
        <span>Taux TFB : <strong>${fmtPct(info.taux_global_tfb_pct, 2)}</strong></span>
        <span>TEOM : <strong>${fmtPct(info.taux_teom_pct, 2)}</strong></span>
        <span>Est. ${m2Str} m² : <strong>~${fmtEur(info.estimated_annual_eur)}/an</strong> (~${fmtEur(info.estimated_monthly_eur)}/mois)</span>
      </div>
      ${
        !compact && info.neuf_exemption_note
          ? `<div class="tax-info-note">✓ ${esc(info.neuf_exemption_note)}</div>`
          : ''
      }
    `;
  }

  async function openPortalUrl(url, label = 'le portail') {
    if (!/^https?:\/\//i.test(String(url || ''))) {
      toast("URL externe non autorisée.", 'error');
      return;
    }
    try {
      const res = await api('/api/open-external', {
        method: 'POST',
        body: JSON.stringify({ url }),
      });
      if (res && res.opened) {
        toast(`Ouverture de ${label} dans votre navigateur…`, 'ok');
        return;
      }
    } catch (_) {
      // Fallback navigateur classique si appel natif indisponible
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  }

  async function copyToClipboard(text, msg = 'Copié dans le presse-papiers !') {
    try {
      await navigator.clipboard.writeText(text);
      toast(msg, 'ok');
    } catch {
      toast('Copie automatique bloquée — sélectionnez le texte manuellement.', 'info');
    }
  }

  function openDossierModal(apiPath, title = 'Dossier Faisabilité — La Banque Postale') {
    state.activeDossierPath = apiPath;
    $('#dossier-modal-title').textContent = title;
    const frame = $('#dossier-preview-frame');
    frame.src = `${apiPath}${apiPath.includes('?') ? '&' : '?'}_t=${Date.now()}`;
    $('#dossier-modal').classList.remove('hidden');
  }

  function closeDossierModal() {
    $('#dossier-modal').classList.add('hidden');
    const frame = $('#dossier-preview-frame');
    if (frame) frame.src = 'about:blank';
  }

  function applyTheme(nextTheme, { persist = false } = {}) {
    const t = nextTheme === 'dark' ? 'dark' : 'light';
    state.theme = t;
    document.documentElement.dataset.theme = t;
    if (persist) {
      try {
        localStorage.setItem('maxence_theme', t);
      } catch (_) {}
    }
    const icon = $('#theme-icon');
    const lbl = $('#theme-label');
    const pill = $('#theme-pill-indicator');
    if (icon) icon.textContent = t === 'dark' ? '☀' : '☾';
    if (lbl) lbl.textContent = t === 'dark' ? 'Mode clair' : 'Mode sombre';
    if (pill) pill.textContent = t === 'dark' ? 'ON' : 'OFF';
    syncMapThemeLayer();
  }

  function toggleTheme() {
    applyTheme(state.theme === 'dark' ? 'light' : 'dark', { persist: true });
  }

  function syncMapThemeLayer() {
    if (!state.map || !state.mapTileLayers) return;
    const { orthoIgn } = state.mapTileLayers;
    const canvas = $('#map-canvas');
    if (!canvas) return;
    // En mode sombre, on thématise directement Plan IGN / OSM sans clé API (jamais la photo aérienne Satellite IGN)
    const shouldInvertTiles = state.theme === 'dark' && !state.map.hasLayer(orthoIgn);
    canvas.classList.toggle('dark-tile-invert', shouldInvertTiles);
  }

  async function downloadActiveDossierHtml() {
    if (!state.activeDossierPath) return;
    try {
      const res = await fetch(state.activeDossierPath);
      if (!res.ok) throw new Error(`Erreur HTTP ${res.status}`);
      const html = await res.text();
      const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `maxence-immo-dossier-lbp-${new Date().toISOString().slice(0, 10)}.html`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast('Dossier LBP téléchargé (.html imprimable en PDF) !', 'ok');
    } catch (err) {
      toast(`Téléchargement impossible : ${err.message}`, 'error');
    }
  }

  function renderUpdateModal(info) {
    const body = $('#update-modal-body');
    const actions = $('#update-modal-actions');
    const shaSuffix = info.current_commit && info.current_commit !== 'local' ? ` (${info.current_commit})` : '';
    const latestShaSuffix = info.latest_commit ? ` (${info.latest_commit})` : '';

    const statusClass = info.update_available ? 'available' : info.status === 'up_to_date' ? 'ok' : '';
    const badgeHtml = info.update_available
      ? `<span class="tag tag-warn">Mise à jour disponible</span>`
      : info.status === 'up_to_date'
        ? `<span class="tag tag-ok">À jour</span>`
        : `<span class="tag tag-neutral">${esc(info.status)}</span>`;

    const notesHtml = info.notes && info.notes.trim()
      ? `<div>
           <div class="search-control-label" style="margin-bottom:6px;">Notes de version</div>
           <div class="update-notes-box">${esc(info.notes.trim())}</div>
         </div>`
      : '';

    body.innerHTML = `
      <div class="update-status-card ${statusClass}">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <strong>${esc(info.message)}</strong>
          ${badgeHtml}
        </div>
        <div class="update-version-row">
          <span>Version installée :</span>
          <strong class="mono">v${esc(info.current_version)}${esc(shaSuffix)}</strong>
        </div>
        <div class="update-version-row">
          <span>Vérification des mises à jour :</span>
          <strong>${info.signature_enforced ? 'empreinte SHA-256 + signature Ed25519' : 'empreinte SHA-256 (signature non configurée)'}</strong>
        </div>
        ${
          info.latest_version
            ? `<div class="update-version-row">
                 <span>Dernière version GitHub :</span>
                 <strong class="mono">v${esc(info.latest_version)}${esc(latestShaSuffix)}</strong>
               </div>`
            : ''
        }
        ${
          info.published_at
            ? `<div class="update-version-row">
                 <span>Publiée le :</span>
                 <span class="mono" style="font-size:12px;color:var(--ink-secondary);">${new Date(info.published_at).toLocaleString('fr-FR')}</span>
               </div>`
            : ''
        }
      </div>
      ${notesHtml}
      <p style="margin:0;font-size:12px;color:var(--ink-secondary);line-height:1.45;">
        La mise à jour sauvegarde automatiquement vos données locales dans un fichier JSON de sécurité avant de lancer l'installeur Windows : votre profil LBP, vos annonces et vos isochrones IGN sont conservés à 100 %.
      </p>
    `;

    actions.innerHTML = `
      ${
        info.installer_url
          ? `<button type="button" class="btn btn-primary" id="btn-install-update">${
              info.update_available ? 'Télécharger &amp; Installer la mise à jour' : 'Réinstaller la dernière version'
            }</button>`
          : ''
      }
      <button type="button" class="btn btn-secondary btn-sm" id="btn-open-ext-zip">Extension Chrome (.zip)</button>
      <button type="button" class="btn btn-secondary btn-sm" id="btn-open-release-gh">Voir sur GitHub ↗</button>
      <button type="button" class="btn btn-secondary btn-sm" id="btn-recheck-update">Revérifier</button>
      <button type="button" class="btn btn-secondary btn-sm" id="btn-close-update-modal-2">Fermer</button>
    `;

    const installBtn = $('#btn-install-update');
    if (installBtn) {
      installBtn.addEventListener('click', async () => {
        installBtn.disabled = true;
        installBtn.textContent = 'Sauvegarde & téléchargement…';
        try {
          const res = await api('/api/update/install', { method: 'POST' });
          toast(res.message || 'Installeur lancé !', 'ok');
          installBtn.textContent = 'Installeur lancé ✓';
        } catch (err) {
          toast(`Mise à jour : ${err.message}`, 'error');
          installBtn.disabled = false;
          installBtn.textContent = 'Réessayer le téléchargement';
        }
      });
    }

    const extBtn = $('#btn-open-ext-zip');
    if (extBtn) {
      extBtn.addEventListener('click', () => downloadExtensionZip());
    }

    $('#btn-open-release-gh').addEventListener('click', () =>
      openPortalUrl(info.release_url || 'https://github.com/Maxezify/PL/releases', 'GitHub Releases')
    );
    $('#btn-recheck-update').addEventListener('click', () => checkForUpdates(false));
    $('#btn-close-update-modal-2').addEventListener('click', () => $('#update-modal').classList.add('hidden'));
  }

  async function checkForUpdates(silent = false) {
    if (!silent) {
      $('#update-modal-body').innerHTML = `<p style="color:var(--ink-secondary);font-size:13px;">Vérification de la dernière version sur GitHub…</p>`;
    }
    try {
      const info = await api('/api/update/check');
      state.lastUpdateInfo = info;
      const badge = $('#sidebar-update-badge');
      const sideBtn = $('#btn-open-update-modal');
      if (info.update_available) {
        badge.classList.remove('hidden');
        badge.textContent = `v${info.latest_version || 'MAJ'}`;
        sideBtn.classList.add('has-update');
        if (silent) {
          toast(`Mise à jour Maxence-Immo v${info.latest_version} disponible !`, 'info');
        }
      } else {
        badge.classList.add('hidden');
        sideBtn.classList.remove('has-update');
      }
      if (!silent) {
        renderUpdateModal(info);
      }
    } catch (err) {
      if (!silent) {
        $('#update-modal-body').innerHTML = `<div class="update-status-card"><strong>Impossible de vérifier les mises à jour</strong><p style="margin:6px 0 0;font-size:12px;color:var(--ink-secondary);">${esc(err.message)}</p></div>`;
        $('#update-modal-actions').innerHTML = `
          <button type="button" class="btn btn-secondary" id="btn-recheck-update">Revérifier</button>
          <button type="button" class="btn btn-secondary" id="btn-close-update-modal-2">Fermer</button>
        `;
        $('#btn-recheck-update')?.addEventListener('click', () => checkForUpdates(false));
        $('#btn-close-update-modal-2')?.addEventListener('click', () => $('#update-modal').classList.add('hidden'));
      }
    }
  }

  function openUpdateModal() {
    $('#update-modal').classList.remove('hidden');
    checkForUpdates(false);
  }

  async function loadBootstrap(opts = {}) {
    if (state.bootstrapTimer) {
      clearTimeout(state.bootstrapTimer);
      state.bootstrapTimer = null;
      state.pendingBootstrapOpts = null;
    }
    const seq = ++state.bootstrapSeq;
    const data = await api('/api/bootstrap');
    if (seq !== state.bootstrapSeq) return;
    // Après l'enregistrement d'une information recueillie : la feuille de route locale (notes en cours de frappe)
    // reste celle de l'écran ; tout le reste (profil effectif, budgets, verrous) vient du serveur.
    if (opts.keepRoadmap && state.data && state.data.roadmap) data.roadmap = state.data.roadmap;
    state.data = data;
    renderAll(opts);
  }

  function scheduleBootstrapRefresh(opts = { preserveForms: true }, delayMs = 450) {
    state.pendingBootstrapOpts = opts;
    if (state.bootstrapTimer) clearTimeout(state.bootstrapTimer);
    state.bootstrapTimer = setTimeout(() => {
      state.bootstrapTimer = null;
      const nextOpts = state.pendingBootstrapOpts || { preserveForms: true };
      state.pendingBootstrapOpts = null;
      loadBootstrap(nextOpts).catch(() => {});
    }, delayMs);
  }

  function flushViewIfDirty(viewName, opts = {}) {
    if (!state.data) return;
    const isDirty = state.dirtyViews.has(viewName);
    if (!isDirty && viewName !== 'map') return;
    state.dirtyViews.delete(viewName);
    if (viewName === 'overview') {
      renderOverview();
    } else if (viewName === 'roadmap') {
      renderRoadmap();
      refreshBankComparisonForRoadmap();
    } else if (viewName === 'banks') {
      loadBanks();
    } else if (viewName === 'search') {
      renderSearchView();
    } else if (viewName === 'listings') {
      renderListings(opts);
    } else if (viewName === 'finance') {
      renderFinance(opts);
      loadVefa();
    } else if (viewName === 'backup') {
      renderBaremesForm(opts);
    } else if (viewName === 'map' && state.map) {
      renderMap();
    }
  }

  /* ==================== FEUILLE DE ROUTE ==================== */

  function localIsoToday() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function roadmapProgress() {
    if (!state.data) return { steps: {} };
    if (!state.data.roadmap) state.data.roadmap = { steps: {} };
    if (!state.data.roadmap.steps) state.data.roadmap.steps = {};
    return state.data.roadmap;
  }

  function buildRoadmapModel() {
    if (!state.data || !window.MaxenceRoadmap) return null;
    const d = state.data;
    return window.MaxenceRoadmap.buildRoadmap({
      today: localIsoToday(),
      profile: d.profile,
      envelopes: d.envelopes,
      opportunities: d.station_opportunities,
      listings: d.listings,
      checklist: d.checklist,
      progress: roadmapProgress(),
      bankComparison: state.banks ? state.banks.comparison : null,
      baremes: d.baremes,
      resourceCaps: d.resource_caps,
    });
  }

  /** Recharge le verdict de l'onglet Banques (profil ou barèmes ont pu changer) et redessine la feuille de route s'il a bougé. */
  function refreshBankComparisonForRoadmap() {
    // Chaîné derrière les enregistrements d'offres : une lecture ne doit jamais écraser une saisie plus récente
    state.banksSaving = state.banksSaving.then(async () => {
      const before = state.banks && state.banks.comparison ? JSON.stringify(state.banks.comparison.recommendation) : null;
      try {
        state.banks = await api('/api/bank-comparison');
      } catch (_) {
        return; // la feuille de route reste affichée sans verdict bancaire
      }
      const after = state.banks && state.banks.comparison ? JSON.stringify(state.banks.comparison.recommendation) : null;
      if (before !== after) {
        if (state.activeView === 'roadmap') renderRoadmap();
        else updateRoadmapBadge();
      }
    });
    return state.banksSaving;
  }

  function updateRoadmapBadge(model = null) {
    const badge = $('#nav-badge-roadmap');
    if (!badge) return;
    const m = model || buildRoadmapModel();
    if (!m) return;
    badge.textContent = `${m.stats.pct} %`;
    badge.classList.toggle('badge-alert', m.stats.overdue > 0);
    badge.title = m.stats.overdue ? `${m.stats.overdue} étape(s) en retard` : `${m.stats.done}/${m.stats.total} étapes faites`;
  }

  function renderRoadmap() {
    const rootEl = $('#roadmap-root');
    if (!rootEl) return;
    if (!window.MaxenceRoadmap) {
      rootEl.innerHTML = '<p class="rm-muted">Module de feuille de route indisponible : rechargez la page.</p>';
      return;
    }
    const progress = roadmapProgress();
    if (!progress.start_date) {
      // Premier affichage : la date du jour devient l'ancre fixe des premières échéances
      progress.start_date = localIsoToday();
      saveRoadmapNow();
    }
    const model = buildRoadmapModel();
    if (!model) return;
    state.roadmapModel = model;
    // Conserver la saisie en cours d'une note ou d'un courrier pendant un re-rendu
    const active = document.activeElement;
    const ds = active && rootEl.contains(active) && active.dataset ? active.dataset : {};
    const selector = ds.rmNote
      ? `[data-rm-note="${CSS.escape(ds.rmNote)}"]`
      : ds.rmLetter && ds.rmLetterId
        ? `[data-rm-letter="${CSS.escape(ds.rmLetter)}"][data-rm-letter-id="${CSS.escape(ds.rmLetterId)}"]`
        : ds.rmFact && ds.rmFactStep
          ? `[data-rm-fact="${CSS.escape(ds.rmFact)}"][data-rm-fact-step="${CSS.escape(ds.rmFactStep)}"]`
          : null;
    // Champ texte : curseur et défilement ; champ d'information : aussi la saisie pas encore validée
    const typing = selector && typeof active.selectionStart === 'number';
    const caret = typing ? [active.selectionStart, active.selectionEnd, active.scrollTop] : null;
    const pendingValue = ds.rmFact ? active.value : null;
    const pendingError = ds.rmFact ? active.getAttribute('aria-invalid') === 'true' : false;
    rootEl.innerHTML = window.MaxenceRoadmap.renderRoadmapHtml(model, { openIds: state.roadmapOpen, openPanels: state.roadmapPanels });
    if (selector) {
      const again = rootEl.querySelector(selector);
      if (again) {
        if (pendingValue != null && again.value !== pendingValue) again.value = pendingValue;
        if (pendingError) again.setAttribute('aria-invalid', 'true');
        again.focus();
        if (caret && typeof again.selectionStart === 'number') {
          try {
            again.setSelectionRange(caret[0], caret[1]);
          } catch (_) {
            // type sans sélection (date, mois) : rien à restaurer
          }
          again.scrollTop = caret[2];
        }
      }
    }
    // Saisies refusées : le texte tapé et le message restent affichés jusqu'à correction
    for (const [key, entry] of state.roadmapFactErrors) {
      const [factId, stepId] = key.split('|');
      const el = rootEl.querySelector(`[data-rm-fact="${CSS.escape(factId)}"][data-rm-fact-step="${CSS.escape(stepId)}"]`);
      if (!el) continue;
      if (el !== document.activeElement && entry.value != null) el.value = entry.value;
      showFactError(el, entry.error);
    }
    updateRoadmapBadge(model);
  }

  function scheduleRoadmapSave() {
    clearTimeout(state.roadmapSaveTimer);
    state.roadmapSaveTimer = setTimeout(saveRoadmapNow, 600);
  }

  /** Enregistrements de la feuille de route, sérialisés : le dernier état local l'emporte toujours. */
  function saveRoadmapNow() {
    clearTimeout(state.roadmapSaveTimer);
    state.roadmapSaving = state.roadmapSaving.then(async () => {
      try {
        const saved = await api('/api/roadmap', { method: 'PUT', body: JSON.stringify(roadmapProgress()) });
        if (state.data && saved) state.data.roadmap.updated_at = saved.updated_at;
      } catch (err) {
        toast(`Feuille de route non enregistrée : ${err.message}`, 'error');
      }
    });
    return state.roadmapSaving;
  }

  function showFactError(el, message) {
    const box = el.closest('.rm-fact')?.querySelector('[data-rm-fact-error]');
    el.setAttribute('aria-invalid', message ? 'true' : 'false');
    if (!box) return;
    box.textContent = message || '';
    box.hidden = !message;
  }

  /**
   * Information recueillie saisie dans une étape : lue à la française, vérifiée comme le serveur, puis enregistrée
   * tout de suite. Le serveur la reporte dans le profil et le simulateur d'achat sur plan (champs verrouillés de
   * l'onglet Crédit) et recalcule les budgets ; s'il la refuse (incohérence avec une autre date du simulateur par
   * exemple), la valeur précédente est rétablie et le message s'affiche sous le champ.
   */
  function commitRoadmapFact(el) {
    const M = window.MaxenceRoadmap;
    const id = el.dataset.rmFact;
    const key = `${id}|${el.dataset.rmFactStep}`;
    // Date ou mois à moitié saisi : le navigateur rend une valeur vide, qui ne doit pas effacer l'information enregistrée
    if ((el.type === 'date' || el.type === 'month') && el.value === '' && el.validity && el.validity.badInput) {
      const error = el.type === 'date'
        ? 'Date incomplète : terminez la saisie (jour, mois, année), ou videz entièrement le champ pour effacer l’information.'
        : 'Mois incomplet : terminez la saisie (mois, année), ou videz entièrement le champ pour effacer l’information.';
      state.roadmapFactErrors.set(key, { value: '', error, server: false });
      showFactError(el, error);
      return;
    }
    const parsed = M.facts.parseFact(id, el.value);
    if (!parsed.ok) {
      state.roadmapFactErrors.set(key, { value: el.value, error: parsed.error, server: false });
      showFactError(el, parsed.error);
      return;
    }
    state.roadmapFactErrors.delete(key);
    showFactError(el, '');
    const progress = roadmapProgress();
    const facts = { ...(progress.facts || {}) };
    const prev = Object.prototype.hasOwnProperty.call(facts, id) ? facts[id] : null;
    if (prev === parsed.value) {
      // Même valeur écrite autrement (« 245 000 » pour 245000) : réafficher la forme lisible
      setTimeout(renderRoadmap, 0);
      return;
    }
    if (parsed.value == null) delete facts[id];
    else facts[id] = parsed.value;
    progress.facts = facts;
    const typed = el.value;
    // Re-rendu différé : le focus a le temps de passer au champ suivant (Tab), qui est alors conservé
    setTimeout(renderRoadmap, 0);
    clearTimeout(state.roadmapSaveTimer);
    state.roadmapSaving = state.roadmapSaving.then(async () => {
      try {
        const saved = await api('/api/roadmap', { method: 'PUT', body: JSON.stringify(roadmapProgress()) });
        if (state.data && saved) state.data.roadmap.updated_at = saved.updated_at;
      } catch (err) {
        const back = { ...(roadmapProgress().facts || {}) };
        if (prev == null) delete back[id];
        else back[id] = prev;
        roadmapProgress().facts = back;
        state.roadmapFactErrors.set(key, { value: typed, error: `Non enregistré : ${err.message}`, server: true });
        renderRoadmap();
        toast(`Information non enregistrée : ${err.message}`, 'error');
        return;
      }
      // Un refus du serveur portait sur la cohérence avec d'autres valeurs : il ne vaut plus après un enregistrement réussi
      for (const [k, entry] of state.roadmapFactErrors) if (entry.server) state.roadmapFactErrors.delete(k);
      // Profil effectif, budgets, verrous et simulateur recalculés par le serveur
      await loadBootstrap({ preserveForms: true, keepRoadmap: true }).catch(() => {});
    });
  }

  /** Ouvre l'étape de la feuille de route où saisir une information, et place le curseur dans son champ. */
  function goToRoadmapStep(stepId, factId) {
    state.roadmapOpen.add(stepId);
    switchView('roadmap');
    const rootEl = $('#roadmap-root');
    if (!rootEl) return;
    if (state.dirtyViews.has('roadmap') || !rootEl.querySelector(`[data-rm-step="${CSS.escape(stepId)}"] .rm-step-body:not([hidden])`)) renderRoadmap();
    const article = rootEl.querySelector(`[data-rm-step="${CSS.escape(stepId)}"]`);
    if (!article) return;
    const field = factId ? article.querySelector(`[data-rm-fact="${CSS.escape(factId)}"]`) : article.querySelector('.rm-facts');
    const target = field || article;
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    if (field && typeof field.focus === 'function') field.focus({ preventScroll: true });
  }

  /** Étape (affichée) où se saisit une information : la première de la piste en cours. */
  function stepOfFact(factId) {
    // Modèle recalculé : après un import ou un rechargement, celui de la feuille de route affichée peut être ancien
    const model = buildRoadmapModel();
    if (!model) return null;
    for (const ph of model.phases) {
      for (const st of ph.steps) if ((st.facts || []).some((f) => f.id === factId)) return st.id;
    }
    return null;
  }

  /** Courrier type de la feuille de route tel que le moteur le propose (exemple personnalisé). */
  function roadmapLetter(stepId, letterId) {
    const model = state.roadmapModel || buildRoadmapModel();
    if (!model) return null;
    for (const ph of model.phases) {
      const step = ph.steps.find((s) => s.id === stepId);
      if (step) return (step.letters || []).find((l) => l.id === letterId) || null;
    }
    return null;
  }

  /**
   * Enregistre la version modifiée d'un courrier, ou l'efface (`text` nul, ou identique à l'exemple) :
   * seules les versions modifiées sont stockées, l'exemple suit donc vos chiffres tant que vous n'y touchez pas.
   */
  function setRoadmapLetter(stepId, letterId, text) {
    const steps = roadmapProgress().steps;
    const cur = steps[stepId] || { done: false, done_at: null, note: '' };
    const letters = { ...(cur.letters || {}) };
    const example = roadmapLetter(stepId, letterId);
    // Nettoyée comme le serveur l'exige : un caractère invisible collé ne bloque plus l'enregistrement
    const value = text == null ? null : window.MaxenceRoadmap.cleanUserText(text, 8000);
    if (value == null || (example && value === example.example)) delete letters[letterId];
    // Signature enregistrée sous forme de repères : elle suivra un changement de téléphone ou d'e-mail
    else letters[letterId] = window.MaxenceRoadmap.keepSignatureLive(value, state.data && state.data.profile, 8000);
    steps[stepId] = { ...cur, letters };
    if (!Object.keys(letters).length) delete steps[stepId].letters;
  }

  function letterTextarea(rootEl, stepId, letterId) {
    return rootEl.querySelector(`[data-rm-letter="${CSS.escape(stepId)}"][data-rm-letter-id="${CSS.escape(letterId)}"]`);
  }

  /** Met à jour l'état affiché d'un courrier pendant la frappe, sans re-rendu (le curseur reste en place). */
  function refreshLetterControls(area) {
    const box = area.closest('.rm-letter');
    if (!box) return;
    const example = roadmapLetter(area.dataset.rmLetter, area.dataset.rmLetterId);
    const edited = !example || area.value !== example.example;
    box.classList.toggle('is-edited', edited);
    const status = box.querySelector('.rm-letter-status');
    if (status) status.textContent = edited ? 'Modifié par vous' : 'Exemple à adapter';
    const resetBtn = box.querySelector('[data-rm-letter-reset]');
    if (resetBtn) resetBtn.disabled = !edited;
    const left = window.MaxenceRoadmap.placeholderCount(area.value);
    const leftEl = box.querySelector('.rm-letter-left');
    if (leftEl) leftEl.textContent = left ? `${left} passage${left > 1 ? 's' : ''} entre [crochets] à compléter` : 'Aucun passage entre crochets à compléter';
  }

  function bindRoadmapEvents() {
    const rootEl = $('#roadmap-root');
    if (!rootEl || rootEl.dataset.bound) return;
    rootEl.dataset.bound = '1';
    // Guide de lecture et lexique : leur ouverture survit aux re-rendus (« toggle » ne remonte pas : écoute en capture)
    rootEl.addEventListener(
      'toggle',
      (ev) => {
        const d = ev.target;
        const name = d && d.dataset ? d.dataset.rmPanel : null;
        if (!name) return;
        if (d.open) state.roadmapPanels.add(name);
        else state.roadmapPanels.delete(name);
      },
      true
    );

    rootEl.addEventListener('change', (ev) => {
      const t = ev.target;
      if (t.dataset.rmToggle) {
        const steps = roadmapProgress().steps;
        const cur = steps[t.dataset.rmToggle] || { done: false, note: '' };
        steps[t.dataset.rmToggle] = { ...cur, done: t.checked, done_at: t.checked ? localIsoToday() : null };
        renderRoadmap();
        saveRoadmapNow();
      } else if (t.id === 'rm-target-date') {
        const v = String(t.value || '');
        if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
          roadmapProgress().target_date = v;
          renderRoadmap();
          saveRoadmapNow();
        }
      } else if (t.id === 'rm-route') {
        roadmapProgress().route = t.value;
        renderRoadmap();
        saveRoadmapNow();
      } else if (t.dataset.rmFact) {
        commitRoadmapFact(t);
      }
    });

    rootEl.addEventListener('input', (ev) => {
      const t = ev.target;
      if (t.dataset.rmLetter && t.dataset.rmLetterId) {
        setRoadmapLetter(t.dataset.rmLetter, t.dataset.rmLetterId, t.value);
        refreshLetterControls(t);
        scheduleRoadmapSave();
        return;
      }
      if (!t.dataset.rmNote) return;
      const steps = roadmapProgress().steps;
      const cur = steps[t.dataset.rmNote] || { done: false, done_at: null };
      steps[t.dataset.rmNote] = { ...cur, note: window.MaxenceRoadmap.cleanUserText(t.value, 4000) };
      scheduleRoadmapSave();
    });

    rootEl.addEventListener('click', (ev) => {
      const copy = ev.target.closest('[data-rm-letter-copy]');
      if (copy) {
        const area = letterTextarea(rootEl, copy.dataset.rmLetterCopy, copy.dataset.rmLetterId);
        if (!area) return;
        const left = window.MaxenceRoadmap.placeholderCount(area.value);
        copyToClipboard(
          area.value,
          left
            ? `Texte copié. Il reste ${left} passage${left > 1 ? 's' : ''} entre [crochets] à compléter avant l’envoi.`
            : 'Texte copié : relisez-le une dernière fois avant l’envoi.'
        );
        return;
      }
      const reset = ev.target.closest('[data-rm-letter-reset]');
      if (reset) {
        const stepId = reset.dataset.rmLetterReset;
        const letterId = reset.dataset.rmLetterId;
        setRoadmapLetter(stepId, letterId, null);
        renderRoadmap();
        saveRoadmapNow();
        letterTextarea(rootEl, stepId, letterId)?.focus();
        toast('Exemple rétabli : votre version modifiée est effacée.', 'info');
        return;
      }
      const expand = ev.target.closest('[data-rm-expand]');
      if (expand) {
        const id = expand.dataset.rmExpand;
        const body = expand.closest('.rm-step')?.querySelector('.rm-step-body');
        const willOpen = !state.roadmapOpen.has(id);
        if (willOpen) state.roadmapOpen.add(id);
        else state.roadmapOpen.delete(id);
        if (body) body.hidden = !willOpen;
        expand.setAttribute('aria-expanded', willOpen ? 'true' : 'false');
        return;
      }
      const useTarget = ev.target.closest('[data-rm-use-target]');
      if (useTarget) {
        const v = useTarget.dataset.rmUseTarget;
        if (/^\d{4}-\d{2}-\d{2}$/.test(v)) {
          roadmapProgress().target_date = v;
          renderRoadmap();
          saveRoadmapNow();
          toast('Signature visée recalée sur la date fixée par le notaire : toutes les échéances suivent.', 'ok');
        }
        return;
      }
      const jump = ev.target.closest('[data-rm-jump]');
      if (jump) {
        const id = jump.dataset.rmJump;
        state.roadmapOpen.add(id);
        renderRoadmap();
        const el = rootEl.querySelector(`[data-rm-step="${CSS.escape(id)}"]`);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
      const view = ev.target.closest('[data-rm-view]');
      if (view) {
        const target = view.dataset.rmView;
        if (target === 'vefa') {
          goToVefaSimulator();
        } else if (['banks', 'finance', 'listings', 'search'].includes(target)) {
          switchView(target);
          window.scrollTo(0, 0);
        }
        return;
      }
      const link = ev.target.closest('[data-rm-link]');
      if (link) openPortalUrl(link.dataset.rmLink, 'la source officielle');
    });

    $('#btn-roadmap-expand')?.addEventListener('click', () => {
      const model = buildRoadmapModel();
      if (!model) return;
      const allIds = model.phases.flatMap((ph) => ph.steps.map((s) => s.id));
      const allOpen = allIds.every((id) => state.roadmapOpen.has(id));
      state.roadmapOpen = allOpen ? new Set() : new Set(allIds);
      $('#btn-roadmap-expand').textContent = allOpen ? 'Tout déplier' : 'Tout replier';
      renderRoadmap();
    });
    $('#btn-roadmap-print')?.addEventListener('click', () => {
      const model = buildRoadmapModel();
      if (model) state.roadmapOpen = new Set(model.phases.flatMap((ph) => ph.steps.map((s) => s.id)));
      // Sur papier, le lexique accompagne les étapes (le guide de lecture, propre à l'écran, reste masqué)
      state.roadmapPanels.add('glossary');
      renderRoadmap();
      setTimeout(() => window.print(), 50);
    });
    window.addEventListener('beforeunload', () => {
      if (state.roadmapSaveTimer) saveRoadmapNow();
    });
  }

  /* ==================== COMPARER LES BANQUES ==================== */

  async function loadBanks() {
    try {
      state.banks = await api('/api/bank-comparison');
      renderBanks();
    } catch (err) {
      const rootEl = $('#banks-root');
      if (rootEl) rootEl.innerHTML = `<p class="rm-muted">Comparaison indisponible : ${esc(err.message)}</p>`;
    }
  }

  /** Enveloppe de référence du mode courtier : celle du comparateur, sinon la première finançable. */
  function brokerEnvelope() {
    const envs = (state.data && state.data.envelopes) || [];
    const kind = state.banks && state.banks.comparison ? state.banks.comparison.envelope_kind : null;
    return envs.find((e) => e.kind === kind) || envs.find((e) => e.eligible) || envs[0] || null;
  }

  function brokerReferenceName() {
    const offers = (state.banks && state.banks.book && state.banks.book.offers) || [];
    const ref = offers.find((o) => o.is_reference);
    return (ref && String(ref.bank_name || '').trim()) || 'La Banque Postale';
  }

  /** Honoraires du mode courtier repris dans le modèle d'offre « courtier » du comparateur. */
  function brokerTemplateOpts() {
    if (!window.MaxenceBroker || !state.data) return {};
    const f = window.MaxenceBroker.brokerFigures({ profile: state.data.profile, envelope: brokerEnvelope(), baremes: state.data.baremes });
    return f.fee > 0 ? { brokerFee: f.fee, brokerFeeSource: f.feeSource, brokerFeeRule: f.feeRule } : {};
  }

  /** Guide complet du mode courtier (onglets Banques et Crédit), chiffré sur l'enveloppe du comparateur. */
  function brokerGuideHtml(prefix) {
    if (!window.MaxenceBroker || !state.data) return '';
    const B = window.MaxenceBroker;
    const guide = B.buildBrokerGuide({ profile: state.data.profile, envelope: brokerEnvelope(), baremes: state.data.baremes, bankName: brokerReferenceName() });
    const open = state.brokerGuideOpen.has(prefix) ? state.brokerGuideOpen.get(prefix) : Boolean(state.data.profile.use_broker);
    return B.renderBrokerGuideHtml(guide, { open, idPrefix: prefix });
  }

  /** Mémorise l'ouverture du guide courtier (l'évènement « toggle » ne remonte pas : écoute en capture). */
  function bindBrokerGuide(rootEl) {
    rootEl.addEventListener(
      'toggle',
      (ev) => {
        const d = ev.target;
        if (d.dataset && d.dataset.brokerGuide) state.brokerGuideOpen.set(d.dataset.brokerGuide, d.open);
      },
      true
    );
    rootEl.addEventListener('click', (ev) => {
      const link = ev.target.closest('[data-broker-link]');
      if (link) openPortalUrl(link.dataset.brokerLink, 'la source officielle');
    });
  }

  function renderFinanceBroker() {
    const rootEl = $('#finance-broker-root');
    if (!rootEl) return;
    if (!rootEl.dataset.bound) {
      rootEl.dataset.bound = '1';
      bindBrokerGuide(rootEl);
    }
    rootEl.innerHTML = brokerGuideHtml('finance');
  }

  function renderBanks() {
    const rootEl = $('#banks-root');
    if (!rootEl || !state.banks || !window.MaxenceBanks) return;
    const active = document.activeElement;
    const activeId = active && rootEl.contains(active) ? active.id : null;
    const scrollY = window.scrollY;
    rootEl.innerHTML = window.MaxenceBanks.renderBanksHtml(state.banks, {
      envelopes: state.data ? state.data.envelopes : [],
      baremes: state.data ? state.data.baremes : null,
      detailsState: state.banksDetails,
      brokerGuideHtml: brokerGuideHtml('banks'),
      ...brokerTemplateOpts(),
    });
    if (activeId) {
      const again = document.getElementById(activeId);
      if (again) again.focus();
    }
    window.scrollTo(0, scrollY);
  }

  function saveBanks(book) {
    // Enregistrements sérialisés : la dernière saisie l'emporte toujours
    state.banksSaving = state.banksSaving.then(async () => {
      try {
        state.banks = await api('/api/bank-comparison', { method: 'PUT', body: JSON.stringify(book) });
        renderBanks();
        // Le verdict alimente le chapitre « Changer de banque ? » de la feuille de route
        state.dirtyViews.add('roadmap');
        updateRoadmapBadge();
      } catch (err) {
        toast(err.message.replace(/^Offres refusées : /, 'Offre non enregistrée : '), 'error');
        await loadBanks();
      }
    });
    return state.banksSaving;
  }

  function currentBankBook() {
    const book = (state.banks && state.banks.book) || { offers: [] };
    return JSON.parse(JSON.stringify(book));
  }

  function bindBanksEvents() {
    const rootEl = $('#banks-root');
    if (!rootEl || rootEl.dataset.bound) return;
    rootEl.dataset.bound = '1';
    const B = () => window.MaxenceBanks;
    bindBrokerGuide(rootEl);

    // Mémorise l'ouverture des fiches (l'évènement « toggle » ne remonte pas : écoute en capture)
    rootEl.addEventListener(
      'toggle',
      (ev) => {
        const d = ev.target;
        if (d.dataset && d.dataset.bkDetails) state.banksDetails.set(d.dataset.bkDetails, d.open);
      },
      true
    );

    rootEl.addEventListener('change', (ev) => {
      const t = ev.target;
      const book = currentBankBook();
      if (t.dataset.bkOffer) {
        const id = t.dataset.bkOffer;
        const idx = book.offers.findIndex((o) => o.id === id);
        if (idx < 0) return;
        const card = rootEl.querySelector(`[data-bk-card="${CSS.escape(id)}"]`);
        const get = (name) => {
          const el = card && card.querySelector(`[data-bk-field="${name}"]`);
          if (!el) return undefined;
          return el.type === 'checkbox' ? el.checked : el.value;
        };
        const { offer, errors } = B().readOfferForm(get, book.offers[idx]);
        card?.querySelectorAll('[data-bk-field]').forEach((el) => el.classList.toggle('bk-invalid', errors.includes(el.dataset.bkField)));
        if (errors.length) {
          toast('Valeur non reconnue : saisissez un nombre (ex. 3,15).', 'error');
          return;
        }
        book.offers[idx] = offer;
        saveBanks(book);
      } else if (t.id === 'bk-envelope') {
        book.envelope_kind = t.value;
        book.principal_override_eur = null;
        saveBanks(book);
      } else if (t.id === 'bk-principal') {
        const v = B().parseDecimalInput(t.value);
        if (String(t.value).trim() !== '' && (v === null || v < 1000)) {
          t.classList.add('bk-invalid');
          toast('Besoin financé : saisissez un montant d’au moins 1 000 €, ou laissez vide.', 'error');
          return;
        }
        book.principal_override_eur = v;
        saveBanks(book);
      } else if (t.id === 'bk-horizon') {
        const v = B().parseDecimalInput(t.value);
        if (v === null || v < 1 || v > 30) {
          t.classList.add('bk-invalid');
          toast('Durée de détention : entre 1 et 30 ans.', 'error');
          return;
        }
        book.horizon_years = Math.round(v);
        saveBanks(book);
      }
    });

    rootEl.addEventListener('click', (ev) => {
      const link = ev.target.closest('[data-bk-link]');
      if (link) {
        openPortalUrl(link.dataset.bkLink, 'la source officielle');
        return;
      }
      const addBtn = ev.target.closest('#bk-add-offer');
      const fromDirectory = ev.target.closest('[data-bk-add-template]');
      const add = addBtn || fromDirectory;
      const del = ev.target.closest('[data-bk-delete]');
      const mk = ev.target.closest('[data-bk-make-ref]');
      if (!add && !del && !mk) return;
      const book = currentBankBook();
      if (add) {
        if (book.offers.length >= 12) {
          toast('12 offres au plus : supprimez-en une avant d’en ajouter.', 'error');
          return;
        }
        const key = fromDirectory ? fromDirectory.dataset.bkAddTemplate : ($('#bk-template') || {}).value || 'blank';
        const reference = book.offers.find((o) => o.is_reference) || book.offers[0];
        const tpl = B().offerTemplates(reference, state.banks && state.banks.comparison, brokerTemplateOpts()).find((x) => x.key === key);
        if (!tpl) return;
        if (!book.offers.some((o) => o.is_reference) && book.offers.length) book.offers[0].is_reference = true;
        const newId = B().newOfferId();
        book.offers.push({ ...tpl.offer, id: newId });
        state.banksDetails.set(newId, true);
        saveBanks(book).then(() => {
          const card = rootEl.querySelector(`[data-bk-card="${CSS.escape(newId)}"]`);
          if (card) card.scrollIntoView({ behavior: 'smooth', block: 'start' });
          const rate = document.getElementById(`bk-${newId}-nominal_rate_pct`);
          if (rate) rate.focus({ preventScroll: true });
        });
      } else if (del) {
        const id = del.dataset.bkDelete;
        const offer = book.offers.find((o) => o.id === id);
        if (!offer || !window.confirm(`Supprimer l'offre « ${offer.bank_name} » ?`)) return;
        book.offers = book.offers.filter((o) => o.id !== id);
        if (book.offers.length && !book.offers.some((o) => o.is_reference)) book.offers[0].is_reference = true;
        saveBanks(book);
      } else if (mk) {
        const id = mk.dataset.bkMakeRef;
        book.offers.forEach((o) => {
          o.is_reference = o.id === id;
        });
        saveBanks(book);
      }
    });
  }

  /* ==================== ACHAT SUR PLAN (VEFA) ==================== */

  async function loadVefa() {
    // Chaîné derrière les enregistrements : une relecture ne doit jamais écraser une saisie plus récente
    state.vefaSaving = state.vefaSaving.then(async () => {
      try {
        state.vefa = await api('/api/vefa');
        renderVefa();
      } catch (err) {
        const rootEl = $('#vefa-root');
        if (rootEl) rootEl.innerHTML = `<p class="rm-muted">Simulateur indisponible : ${esc(err.message)}</p>`;
      }
    });
    return state.vefaSaving;
  }

  function renderVefa() {
    const rootEl = $('#vefa-root');
    if (!rootEl || !state.vefa || !window.MaxenceVefa) return;
    const active = document.activeElement;
    const activeId = active && rootEl.contains(active) ? active.id : null;
    const scrollY = window.scrollY;
    rootEl.innerHTML = window.MaxenceVefa.renderVefaHtml(state.vefa, { detailsState: state.vefaDetails });
    window.MaxenceVefa.bindChart(rootEl, state.vefa.simulation || {}, (state.vefa.settings || {}).acte_month);
    if (activeId) {
      const again = document.getElementById(activeId);
      if (again) again.focus();
    }
    window.scrollTo(0, scrollY);
  }

  function showVefaError(message) {
    const box = $('#vf-error');
    if (!box) {
      toast(message, 'error');
      return;
    }
    box.textContent = message;
    box.hidden = false;
  }

  function saveVefa(settings) {
    // Enregistrements sérialisés : la dernière saisie l'emporte toujours
    state.vefaSaving = state.vefaSaving.then(async () => {
      try {
        state.vefa = await api('/api/vefa', { method: 'PUT', body: JSON.stringify(settings) });
        renderVefa();
      } catch (err) {
        // Saisie refusée : le formulaire garde ce que vous avez tapé, le message dit quoi corriger
        showVefaError(String(err.message || err).replace(/^Réglages refusés : /, 'Non enregistré : '));
      }
    });
    return state.vefaSaving;
  }

  function goToVefaSimulator() {
    switchView('finance');
    const scroll = () => {
      const el = document.getElementById('vefa-section');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    };
    setTimeout(scroll, 80);
  }

  function bindVefaEvents() {
    const rootEl = $('#vefa-root');
    if (!rootEl || rootEl.dataset.bound) return;
    rootEl.dataset.bound = '1';
    const V = () => window.MaxenceVefa;

    // Mémorise l'ouverture des chapitres et du tableau (« toggle » ne remonte pas : écoute en capture)
    rootEl.addEventListener(
      'toggle',
      (ev) => {
        const d = ev.target;
        if (d.dataset && d.dataset.vfDetails) state.vefaDetails.set(d.dataset.vfDetails, d.open);
      },
      true
    );

    const submit = (mutate) => {
      if (!state.vefa || !V()) return;
      let settings;
      try {
        settings = V().readVefaForm(rootEl, state.vefa.settings);
      } catch (err) {
        showVefaError(err.message);
        return;
      }
      if (mutate) mutate(settings);
      saveVefa(settings);
    };

    rootEl.addEventListener('submit', (ev) => ev.preventDefault());
    rootEl.addEventListener('change', (ev) => {
      const t = ev.target;
      if (!t.closest('#vf-form')) return;
      if (t.dataset.vfField === 'custom_schedule' && t.checked) {
        // Premier passage en échéancier personnalisé : partir de l'échéancier type affiché
        submit((s) => {
          if (!s.calls || !s.calls.length) s.calls = V().startingCalls(state.vefa);
        });
        return;
      }
      submit();
    });
    rootEl.addEventListener('click', (ev) => {
      const link = ev.target.closest('[data-vf-link]');
      if (link) {
        openPortalUrl(link.dataset.vfLink, 'la source officielle');
        return;
      }
      if (ev.target.closest('[data-vf-add-call]')) {
        submit((s) => {
          const calls = s.calls || [];
          const before = calls.length >= 2 ? calls[calls.length - 2] : null;
          const fresh = before
            ? { label: 'Appel de fonds', month: before.month, cumulative_pct: before.cumulative_pct }
            : { label: 'Achèvement des fondations', month: s.acte_month, cumulative_pct: 35 };
          calls.splice(Math.max(0, calls.length - 1), 0, fresh);
          s.calls = calls;
        });
        return;
      }
      const remove = ev.target.closest('[data-vf-remove-call]');
      if (remove) {
        const idx = Number(remove.dataset.vfRemoveCall);
        submit((s) => {
          s.calls = (s.calls || []).filter((_, i) => i !== idx);
        });
      }
    });
  }

  function switchView(viewName) {
    state.activeView = viewName;
    $$('.view').forEach((v) => v.classList.toggle('active', v.id === `view-${viewName}`));
    $$('.nav-item').forEach((b) => b.classList.toggle('active', b.dataset.view === viewName));
    if (viewName === 'map') {
      ensureMapInitialized();
      setTimeout(() => {
        if (state.map) state.map.invalidateSize();
        state.dirtyViews.delete('map');
        renderMap();
      }, 60);
    } else if (viewName === 'extension') {
      loadExtensionStatus(true);
    } else {
      flushViewIfDirty(viewName, { preserveForms: true });
    }
  }

  function renderAll(opts = {}) {
    const d = state.data;
    if (!d) return;

    $('#nav-badge-stations').textContent = d.station_opportunities.length;
    $$('[data-station-count]').forEach((el) => {
      el.textContent = d.station_opportunities.length;
    });
    $('#nav-badge-listings').textContent = d.listings.length;
    updateRoadmapBadge();
    $('#engine-meta').textContent = `127.0.0.1:${d.port}`;
    const verEl = $('#app-version-tag');
    if (verEl && d.version) verEl.textContent = `v${d.version}`;
    $('#ov-walk-limit').textContent = d.profile.max_walk_minutes;
    $('#local-token-display').textContent = d.local_token;
    $('#local-endpoint-display').textContent = `http://127.0.0.1:${d.port}`;
    $('#iso-status-text').textContent = `${d.ign_isochrones_cached_count}/${d.station_opportunities.length} isochrones IGN en cache`;

    // Marquer toutes les vues comme à rafraîchir et ne rendre immédiatement que la vue active (0 gaspillage DOM)
    for (const v of ['overview', 'roadmap', 'banks', 'map', 'search', 'listings', 'finance', 'backup']) {
      state.dirtyViews.add(v);
    }
    flushViewIfDirty(state.activeView, opts);
  }

  /* ==================== VUE 1 : OVERVIEW ==================== */
  function renderOverview() {
    const d = state.data;
    const envGrid = $('#overview-envelopes');
    envGrid.innerHTML = d.envelopes
      .map((env) => {
        // Motif réel (plafond de ressources, usure, RFR manquant) : le badge ne devine plus « Plafond RFR ».
        const reason = env.ineligibility_reason ? String(env.ineligibility_reason) : '';
        const badge = env.eligible
          ? `<span class="tag tag-ok">Éligible</span>`
          : `<span class="tag tag-warn">${/^RFR N-2/.test(reason) ? 'Plafond RFR' : 'Non finançable'}</span>`;
        const reasonLine = reason ? `<div class="env-bank-note env-reason">${esc(reason)}</div>` : '';
        const ptzTxt = Number(env.ptz_amount) > 0
          ? `${fmtEur(env.ptz_amount)} (T${env.ptz_tranche})`
          : fmtEur(0);
        // Une valeur ne se coupe jamais en deux : la ligne ne peut passer qu'entre deux valeurs
        const mv = (html) => `<span class="metric-value">${html}</span>`;
        const creditMonthly = Number(env.monthly_loan_payment) + Number(env.estimated_brs_fee || 0);
        const ownerCharges = Number(env.estimated_owner_charges_monthly || 0);
        const totalMonthly = Number(env.total_monthly_owner_cost || (creditMonthly + ownerCharges));
        const saut = Number(env.saut_de_charge || 0);
        const sautStr = `${saut >= 0 ? '+' : ''}${fmtEur(saut)}/mois par rapport à votre loyer`;
        const bankMax = Number(env.bank_max_purchase_price || env.max_purchase_price);
        const bankNote = bankMax > Number(env.max_purchase_price) + 1000
          ? `<div class="env-bank-note">Plafond banque HCSF brut : ${fmtEur(bankMax)} · ajusté après ${fmtEur(ownerCharges)}/mois de charges de propriétaire</div>`
          : `<div class="env-bank-note">Dont ${fmtEur(ownerCharges)}/mois de charges de propriétaire · ${esc(sautStr)}</div>`;
        const brokerNote = Number(env.broker_fees) > 0
          ? `<div class="env-bank-note env-broker-note">Mode courtier : ${fmtEur(env.broker_fees)} d’honoraires${d.profile.broker_fees_negotiated ? ' (mandat)' : ' (estimation)'} inclus dans le budget et le TAEG</div>`
          : '';
        return `
          <article class="envelope-card ${env.eligible ? '' : 'disabled'}">
            <div class="env-top">
              <div>
                <div class="env-title">${esc(env.title)}</div>
                <div class="env-sub">${esc(env.subtitle)}</div>
              </div>
              ${badge}
            </div>
            <div class="env-price">${fmtEur(env.max_purchase_price)}</div>
            ${reasonLine}
            ${bankNote}
            ${brokerNote}
            <div class="env-metrics">
              <div class="env-metric"><span>Crédit / Total proprio</span><strong>${mv(fmtEur(creditMonthly))} · ${mv(`${fmtEur(totalMonthly)}/mois`)}</strong></div>
              <div class="env-metric"><span>HCSF / Effort réel</span><strong>${mv(fmtPct(env.debt_ratio_pct))} · ${mv(fmtPct(env.total_effort_ratio_pct))}</strong></div>
              <div class="env-metric"><span>Reste à vivre réel</span><strong>${mv(`${fmtEur(env.reste_a_vivre)}/mois`)}</strong></div>
              <div class="env-metric"><span>Notaire / PTZ</span><strong>${mv(fmtEur(env.notary_fees))} · ${mv(ptzTxt)}</strong></div>
            </div>
          </article>
        `;
      })
      .join('');

    const topStations = d.station_opportunities.slice(0, 6);
    $('#overview-top-stations').innerHTML = topStations
      .map((op) => {
        const st = op.station;
        const lines = st.lines.join(' · ');
        const m2Summary = op.buyable_m2_brs
          ? `${fmtM2(op.buyable_m2_ancien)} ancien · ${fmtM2(op.buyable_m2_brs)} BRS`
          : `${fmtM2(op.buyable_m2_ancien)} ancien · ${fmtM2(op.buyable_m2_neuf)} neuf`;
        return `
          <div class="ranked-row" data-open-station="${esc(st.id)}" role="button" tabindex="0">
            <div class="score-chip ${scoreClass(op.score)}">${op.score}</div>
            <div class="row-main">
              <div class="row-title">${esc(st.name)} <span style="font-weight:400;color:var(--ink-muted)">(${esc(st.department)})</span></div>
              <div class="row-meta">
                <span class="tag ${st.is_interchange_rer_a_gpe ? 'tag-warn' : st.has_rer_a ? 'tag-danger' : 'tag-info'}">${esc(lines)}</span>
                <span>${esc(m2Summary)}</span>
              </div>
            </div>
            <div class="row-right">
              <div class="row-figure">${fmtEur(st.median_t2_price_per_m2)}/m²</div>
              <div class="row-subfig">${st.minutes_to_paris_center} min Paris</div>
            </div>
          </div>
        `;
      })
      .join('');

    $$('[data-open-station]').forEach((el) => {
      el.addEventListener('click', () => {
        const targetId = el.dataset.openStation;
        state.selectedStationId = targetId;
        if (state.data && !filterStations(state.data.station_opportunities).some((o) => o.station.id === targetId)) {
          state.mapFilter = 'all';
          $$('#map-filter-pills .pill').forEach((p) => p.classList.toggle('active', p.dataset.filter === 'all'));
        }
        switchView('map');
        focusStation(state.selectedStationId);
      });
    });

    const topListings = d.listings.filter((l) => l.status !== 'ecarte').slice(0, 6);
    if (!topListings.length) {
      $('#overview-top-listings').innerHTML = `
        <div class="empty-state" style="padding:28px 12px;">
          <h3>Aucune annonce capturée pour le moment</h3>
          <p>Activez votre <strong>extension Web Chrome (ON)</strong> en naviguant ou cliquez sur <strong>« Ajouter une annonce »</strong>.</p>
        </div>
      `;
    } else {
      $('#overview-top-listings').innerHTML = topListings
        .map((l) => {
          const walk = l.geo.walk_minutes != null
            ? `${l.geo.walk_minutes.toFixed(0)} min → ${l.geo.nearest_station_name || 'Gare'}`
            : 'Adresse à confirmer';
          const monthly = l.financing
            ? `${fmtEur(Number(l.financing.monthly_credit_with_insurance) + Number(l.financing.monthly_brs_fee || 0))}/mois`
            : '—';
          return `
            <div class="ranked-row" data-open-listing="${esc(l.id)}" role="button" tabindex="0">
              <div class="score-chip ${scoreClass(l.score.total)}">${l.score.total}</div>
              <div class="row-main">
                <div class="row-title">${esc(l.title)}</div>
                <div class="row-meta">
                  <span>${esc(l.commune)}</span> · <span>${fmtM2(l.surface_m2)}</span> · <span>${esc(walk)}</span>
                </div>
              </div>
              <div class="row-right">
                <div class="row-figure">${fmtEur(l.price)}</div>
                <div class="row-subfig">LBP ${monthly}</div>
              </div>
            </div>
          `;
        })
        .join('');

      $$('[data-open-listing]').forEach((el) => {
        el.addEventListener('click', () => {
          state.selectedListingId = el.dataset.openListing;
          switchView('listings');
          renderListings();
        });
      });
    }
  }

  /* ==================== VUE 2 : CARTE DES GARES ==================== */
  function ensureMapInitialized() {
    if (state.map) return;
    const container = $('#leaflet-map');
    if (typeof L === 'undefined') {
      if (container && !container.querySelector('.map-offline-fallback')) {
        container.innerHTML = `
          <div class="map-offline-fallback">
            <strong>Carte interactive indisponible hors-ligne</strong>
            <p style="margin:0;max-width:360px;font-size:12.5px;">La bibliothèque cartographique Leaflet (embarquée dans l'application) n'a pas pu être chargée : rechargez la page. Vous pouvez tout de même parcourir les gares dans le panneau de droite.</p>
          </div>
        `;
      }
      return;
    }

    state.map = L.map('leaflet-map', { zoomControl: true }).setView([48.815, 2.48], 11);
    // Vue initiale : toutes les gares du référentiel (Est et Sud), quel que soit leur nombre
    if (state.data && state.data.station_opportunities.length > 1) {
      const all = state.data.station_opportunities.map((o) => [o.station.coord.lat, o.station.coord.lon]);
      state.map.fitBounds(L.latLngBounds(all), { padding: [30, 30], maxZoom: 13, animate: false });
    }

    // Panes dédiés à z-index strict : les isochrones ne peuvent JAMAIS bloquer un clic sur une gare
    const isoPane = state.map.createPane('isochronePane');
    isoPane.style.zIndex = '350';
    isoPane.style.pointerEvents = 'none';

    const labelPane = state.map.createPane('labelPane');
    labelPane.style.zIndex = '580';
    labelPane.style.pointerEvents = 'none';

    const stationPane = state.map.createPane('stationPane');
    stationPane.style.zIndex = '620';

    const selectedStationPane = state.map.createPane('selectedStationPane');
    selectedStationPane.style.zIndex = '650';

    const listingPane = state.map.createPane('listingPane');
    listingPane.style.zIndex = '660';

    const planIgn = L.tileLayer(
      'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=GEOGRAPHICALGRIDSYSTEMS.PLANIGNV2&STYLE=normal&FORMAT=image/png&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}',
      {
        attribution: '&copy; IGN Géoplateforme — Plan IGN v2 · Isochrones BD TOPO®',
        maxZoom: 18,
      }
    );

    const orthoIgn = L.tileLayer(
      'https://data.geopf.fr/wmts?SERVICE=WMTS&REQUEST=GetTile&VERSION=1.0.0&LAYER=ORTHOIMAGERY.ORTHOPHOTOS&STYLE=normal&FORMAT=image/jpeg&TILEMATRIXSET=PM&TILEMATRIX={z}&TILEROW={y}&TILECOL={x}',
      {
        attribution: '&copy; IGN Géoplateforme — Photographies aériennes',
        maxZoom: 18,
      }
    );

    const osm = L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
      attribution: '&copy; OpenStreetMap contributors',
      maxZoom: 19,
    });

    state.mapTileLayers = { planIgn, orthoIgn, osm };
    planIgn.addTo(state.map);
    syncMapThemeLayer();
    state.map.on('baselayerchange', () => syncMapThemeLayer());

    L.control
      .layers(
        {
          'Plan IGN (Officiel FR)': planIgn,
          'Satellite IGN': orthoIgn,
          OpenStreetMap: osm,
        },
        null,
        { position: 'topright' }
      )
      .addTo(state.map);

    state.mapLayers.isochrones = L.layerGroup().addTo(state.map);
    state.mapLayers.labels = L.layerGroup().addTo(state.map);
    state.mapLayers.stations = L.layerGroup().addTo(state.map);
    state.mapLayers.selectionRing = L.layerGroup().addTo(state.map);
    state.mapLayers.listings = L.layerGroup().addTo(state.map);
    state.mapLayers.route = L.layerGroup().addTo(state.map);

    // Aide au clic chirurgicale : si on clique près d'une gare rapprochée (ex. M11),
    // sélectionne la gare mathématiquement la plus proche en pixels écran (rayon 20 px)
    state.map.on('click', (ev) => {
      if (!state.data || !state.map) return;
      const ops = getVisibleStations(state.data.station_opportunities);
      if (!ops.length) return;
      const clickPt = state.map.latLngToContainerPoint(ev.latlng);
      let bestOp = null;
      let bestDist = 20;
      for (const op of ops) {
        const pt = state.map.latLngToContainerPoint([op.station.coord.lat, op.station.coord.lon]);
        const d = clickPt.distanceTo(pt);
        if (d < bestDist) {
          bestDist = d;
          bestOp = op;
        }
      }
      if (bestOp) {
        selectStationOnMap(bestOp.station.id);
      }
    });

    // Affiche automatiquement les noms des gares dès qu'on zoome (zoom >= 13)
    state.map.on('zoomend', () => {
      if (state.data && state.mapShowLabels === null) {
        renderMapLabels(getVisibleStations(state.data.station_opportunities));
        syncMapToggleButtons();
      }
    });
  }

  function stationPointType(st) {
    if (st.is_interchange_rer_a_gpe) return 'interchange';
    if (st.has_rer_a) return 'rera';
    if (st.lines.includes('RER C')) return 'rerc';
    if (st.lines.includes('RER D')) return 'rerd';
    if (st.lines.includes('M14')) return 'm14';
    if (st.lines.includes('M11')) return 'm11';
    if (st.lines.includes('M1')) return 'm1';
    if (st.lines.includes('M7')) return 'm7';
    if (st.lines.includes('M8')) return 'm8';
    if (st.lines.includes('M9')) return 'm9';
    return 'gpe';
  }

  function filterStations(list) {
    switch (state.mapFilter) {
      case 'interchange':
        return list.filter((o) => o.station.is_interchange_rer_a_gpe);
      case 'rer_a':
        return list.filter((o) => o.station.has_rer_a);
      case 'rer_cd':
        return list.filter((o) => o.station.lines.some((l) => l === 'RER C' || l === 'RER D'));
      case 'metro_est':
        return list.filter((o) => o.station.lines.some((l) => METRO_LINES_IN_SERVICE.includes(l)));
      case 'm14':
        return list.filter((o) => o.station.lines.includes('M14'));
      case 'm7':
        return list.filter((o) => o.station.lines.includes('M7'));
      case 'm1':
        return list.filter((o) => o.station.lines.includes('M1'));
      case 'm8':
        return list.filter((o) => o.station.lines.includes('M8'));
      case 'm9':
        return list.filter((o) => o.station.lines.includes('M9'));
      case 'm11':
        return list.filter((o) => o.station.lines.includes('M11'));
      case 'm15_sud':
        return list.filter((o) => o.station.lines.includes('M15 Sud'));
      case 'm15_est':
        return list.filter((o) => o.station.lines.includes('M15 Est'));
      case 'affordable':
        return list.filter((o) => o.accessible_ancien || o.accessible_neuf || o.accessible_brs);
      default:
        return list;
    }
  }

  function getVisibleStations(list) {
    return filterStations(list).filter((o) => Boolean(state.mapPointTypes[stationPointType(o.station)]));
  }

  function syncMapPointFilterUI() {
    const baseOps = state.data ? filterStations(state.data.station_opportunities) : [];
    const counts = { interchange: 0, rera: 0, rerc: 0, rerd: 0, m14: 0, m1: 0, m7: 0, m8: 0, m9: 0, m11: 0, gpe: 0, listings: 0 };
    for (const op of baseOps) {
      const k = stationPointType(op.station);
      if (counts[k] !== undefined) counts[k] += 1;
    }
    if (state.data) {
      counts.listings = state.data.listings.filter((l) => Boolean(l.geo?.coord)).length;
    }

    $$('#map-point-filters input[data-point-type]').forEach((cb) => {
      const key = cb.dataset.pointType;
      const checked = Boolean(state.mapPointTypes[key]);
      cb.checked = checked;
      cb.closest('.point-type-check')?.classList.toggle('checked', checked);
    });
    $$('#map-point-filters [data-pt-count]').forEach((el) => {
      const key = el.dataset.ptCount;
      if (counts[key] !== undefined) {
        el.textContent = `(${counts[key]})`;
      }
    });
  }

  function stationAccentColor(st) {
    if (st.is_interchange_rer_a_gpe) return '#c45d3a';
    if (st.has_rer_a) return '#c8323b';
    // RER D : couleur officielle IDFM #00643C ; RER C : jaune IDFM #FFBE00 assombri pour rester lisible sur le fond clair (comme M1)
    if (st.lines.includes('RER C')) return '#d9a100';
    if (st.lines.includes('RER D')) return '#00643c';
    if (st.lines.includes('M14')) return '#62259d';
    if (st.lines.includes('M11')) return '#8d5e2a';
    if (st.lines.includes('M1')) return '#e6b800';
    if (st.lines.includes('M8')) return '#b47ad1';
    if (st.lines.includes('M9')) return '#9da800';
    if (st.lines.includes('M7')) return '#e0739b';
    return '#1b6ca8';
  }

  function lineBadgeClass(line) {
    if (line === 'RER A') return 'rera';
    if (line === 'RER C') return 'rerc';
    if (line === 'RER D') return 'rerd';
    if (line === 'M1') return 'm1';
    if (line === 'M8') return 'm8';
    if (line === 'M9') return 'm9';
    if (line === 'M11') return 'm11';
    if (line === 'M7') return 'm7';
    if (line === 'M14') return 'm14';
    return 'gpe';
  }

  function shouldShowMapLabels() {
    if (state.mapShowLabels !== null) return Boolean(state.mapShowLabels);
    const focusedFilters = ['m11', 'm1', 'm7', 'm8', 'm9', 'm14', 'rer_cd', 'interchange', 'm15_est'];
    if (focusedFilters.includes(state.mapFilter)) return true;
    return state.map ? state.map.getZoom() >= 13 : false;
  }

  function syncMapToggleButtons() {
    const isoBtn = $('#btn-toggle-iso-mode');
    if (isoBtn) {
      isoBtn.classList.toggle('active', Boolean(state.mapIsoSelectedOnly));
    }
    const lblBtn = $('#btn-toggle-map-labels');
    if (lblBtn) {
      lblBtn.classList.toggle('active', shouldShowMapLabels());
    }
  }

  function renderMapLabels(ops) {
    if (!state.map || !state.mapLayers.labels) return;
    state.mapLayers.labels.clearLayers();
    const showAll = shouldShowMapLabels();

    ops.forEach((op) => {
      const st = op.station;
      const isSelected = state.selectedStationId === st.id;
      if (!showAll && !isSelected) return;
      const label = L.marker([st.coord.lat, st.coord.lon], {
        pane: 'labelPane',
        interactive: false,
        keyboard: false,
        icon: L.divIcon({
          className: 'station-map-label-wrap',
          html: `<span class="station-map-label ${isSelected ? 'selected' : ''}">${esc(st.name)}</span>`,
          iconSize: [0, 0],
          iconAnchor: [0, 0],
        }),
      });
      label.addTo(state.mapLayers.labels);
    });
  }

  function fitMapToFilteredStations() {
    if (!state.map || !state.data) return;
    const ops = getVisibleStations(state.data.station_opportunities);
    if (!ops.length) return;
    if (ops.length === 1) {
      state.map.setView([ops[0].station.coord.lat, ops[0].station.coord.lon], 14);
      return;
    }
    const bounds = L.latLngBounds(ops.map((o) => [o.station.coord.lat, o.station.coord.lon]));
    state.map.fitBounds(bounds, { padding: [46, 46], maxZoom: 14 });
  }

  function updateMapSelectionInPlace() {
    if (!state.data) return;
    const ops = getVisibleStations(state.data.station_opportunities);
    if (state.map && state.mapLayers.selectionRing) {
      state.mapLayers.selectionRing.clearLayers();
      const selColor = state.theme === 'dark' ? '#dfb675' : '#101e30';

      for (const [id, entry] of state.stationMarkersById.entries()) {
        const isSel = id === state.selectedStationId;
        const baseR = isSel ? 10 : entry.isInterchange ? 8.5 : 7.5;
        entry.baseRadius = baseR;
        entry.marker.setRadius(baseR);
        entry.marker.setStyle({
          color: isSel ? selColor : '#ffffff',
          weight: isSel ? 3 : 2.2,
        });
        if (isSel) {
          entry.marker.bringToFront();
          L.circleMarker([entry.lat, entry.lon], {
            pane: 'selectedStationPane',
            interactive: false,
            radius: 17,
            color: '#dfb675',
            weight: 2.4,
            dashArray: '4 3',
            fillColor: entry.color,
            fillOpacity: 0.14,
          }).addTo(state.mapLayers.selectionRing);
        }
      }

      const showIso = Boolean(state.mapPointTypes.isochrones);
      for (const [id, entry] of state.isoLayersById.entries()) {
        const isSel = id === state.selectedStationId;
        const hiddenByMode = !showIso || (state.mapIsoSelectedOnly && state.selectedStationId && !isSel);
        entry.layer.setStyle({
          color: entry.color,
          weight: isSel ? 2.5 : 1,
          opacity: hiddenByMode ? 0 : isSel ? 0.92 : state.mapIsoSelectedOnly ? 0.25 : 0.36,
          fillColor: entry.color,
          fillOpacity: hiddenByMode ? 0 : isSel ? 0.2 : state.mapIsoSelectedOnly ? 0.04 : 0.06,
        });
      }

      renderMapLabels(ops);
    }

    if (state.selectedStationId) {
      const found = state.data.station_opportunities.find((o) => o.station.id === state.selectedStationId);
      if (found) renderStationInspector(found);
      else renderStationInspectorEmpty(ops);
    } else {
      renderStationInspectorEmpty(ops);
    }
  }

  function selectStationOnMap(stationId) {
    state.selectedStationId = stationId;
    if (state.stationMarkersById.size > 0) {
      updateMapSelectionInPlace();
    } else {
      renderMap();
    }
  }

  function renderMap() {
    if (!state.data) return;
    syncMapPointFilterUI();
    const ops = getVisibleStations(state.data.station_opportunities);

    if (!state.map) {
      if (state.selectedStationId) {
        const found = state.data.station_opportunities.find((o) => o.station.id === state.selectedStationId);
        if (found) renderStationInspector(found);
      } else {
        renderStationInspectorEmpty(ops);
      }
      return;
    }

    state.mapLayers.isochrones.clearLayers();
    state.mapLayers.stations.clearLayers();
    state.mapLayers.selectionRing.clearLayers();
    state.mapLayers.listings.clearLayers();
    state.stationMarkersById.clear();
    state.isoLayersById.clear();
    syncMapToggleButtons();

    const showIso = Boolean(state.mapPointTypes.isochrones);
    const selColor = state.theme === 'dark' ? '#dfb675' : '#101e30';

    // 1. Isochrones dans le pane dédié (non interactifs : ne bloquent JAMAIS un clic)
    if (showIso) {
      ops.forEach((op) => {
        const st = op.station;
        const isSelected = state.selectedStationId === st.id;
        if (!st.isochrone_10m_geojson) return;
        const hiddenByMode = state.mapIsoSelectedOnly && state.selectedStationId && !isSelected;
        const color = stationAccentColor(st);
        const layer = L.geoJSON(st.isochrone_10m_geojson, {
          pane: 'isochronePane',
          interactive: false,
          style: {
            color,
            weight: isSelected ? 2.5 : 1,
            opacity: hiddenByMode ? 0 : isSelected ? 0.92 : state.mapIsoSelectedOnly ? 0.25 : 0.36,
            fillColor: color,
            fillOpacity: hiddenByMode ? 0 : isSelected ? 0.2 : state.mapIsoSelectedOnly ? 0.04 : 0.06,
          },
        }).addTo(state.mapLayers.isochrones);
        state.isoLayersById.set(st.id, { layer, color });
      });
    }

    // 2. Points de gares au-dessus de tous les isochrones (zIndex 620 / 650)
    ops.forEach((op) => {
      const st = op.station;
      const isSelected = state.selectedStationId === st.id;
      const color = stationAccentColor(st);
      const baseRadius = isSelected ? 10 : st.is_interchange_rer_a_gpe ? 8.5 : 7.5;

      if (isSelected) {
        L.circleMarker([st.coord.lat, st.coord.lon], {
          pane: 'selectedStationPane',
          interactive: false,
          radius: 17,
          color: '#dfb675',
          weight: 2.4,
          dashArray: '4 3',
          fillColor: color,
          fillOpacity: 0.14,
        }).addTo(state.mapLayers.selectionRing);
      }

      const marker = L.circleMarker([st.coord.lat, st.coord.lon], {
        pane: isSelected ? 'selectedStationPane' : 'stationPane',
        radius: baseRadius,
        color: isSelected ? selColor : '#ffffff',
        weight: isSelected ? 3 : 2.2,
        fillColor: color,
        fillOpacity: 0.98,
      });
      const entry = {
        marker,
        baseRadius,
        isInterchange: Boolean(st.is_interchange_rer_a_gpe),
        color,
        lat: st.coord.lat,
        lon: st.coord.lon,
      };
      state.stationMarkersById.set(st.id, entry);

      marker.bindTooltip(
        `<strong>${esc(st.name)}</strong><br>${esc(st.lines.join(' · '))} · Score ${op.score}/100<br>${fmtEur(st.median_t2_price_per_m2)}/m²`,
        { direction: 'top', offset: [0, -8] }
      );
      marker.on('mouseover', () => {
        marker.setRadius(entry.baseRadius + 2.5);
        marker.bringToFront();
      });
      marker.on('mouseout', () => {
        marker.setRadius(entry.baseRadius);
      });
      marker.on('click', (ev) => {
        L.DomEvent.stopPropagation(ev);
        selectStationOnMap(st.id);
      });
      marker.addTo(state.mapLayers.stations);
    });

    // 3. Étiquettes lisibles non bloquantes
    renderMapLabels(ops);

    // 4. Annonces localisées sur la carte (si la case Annonces est cochée)
    if (state.mapPointTypes.listings) {
      state.data.listings.forEach((l) => {
        if (!l.geo?.coord) return;
        const m = L.circleMarker([l.geo.coord.lat, l.geo.coord.lon], {
          pane: 'listingPane',
          radius: 6.5,
          color: '#ffffff',
          weight: 2,
          fillColor: '#18794e',
          fillOpacity: 0.96,
        });
        m.bindTooltip(
          `<strong>${esc(l.title)}</strong><br>${fmtEur(l.price)} · ${fmtM2(l.surface_m2)} · Score ${l.score.total}/100`
        );
        m.on('click', (ev) => {
          L.DomEvent.stopPropagation(ev);
          state.selectedListingId = l.id;
          switchView('listings');
          renderListings();
        });
        m.addTo(state.mapLayers.listings);
      });
    }

    if (state.selectedStationId) {
      const found = state.data.station_opportunities.find((o) => o.station.id === state.selectedStationId);
      if (found) renderStationInspector(found);
      else renderStationInspectorEmpty(ops);
    } else {
      renderStationInspectorEmpty(ops);
    }
  }

  function focusStation(stationId, zoomLevel = 14) {
    if (!state.data) return;
    const op = state.data.station_opportunities.find((o) => o.station.id === stationId);
    if (!op) return;
    state.selectedStationId = stationId;
    if (state.map) {
      state.map.invalidateSize();
      state.map.setView([op.station.coord.lat, op.station.coord.lon], Math.max(state.map.getZoom(), zoomLevel));
      if (state.stationMarkersById.has(stationId)) {
        updateMapSelectionInPlace();
      } else {
        renderMap();
      }
    } else {
      renderStationInspector(op);
    }
  }

  function renderStationInspectorListRows(ops) {
    const q = (state.mapStationSearch || '').trim().toLowerCase();
    const visibleOps = q
      ? ops.filter((op) =>
          `${op.station.name} ${op.station.commune} ${op.station.lines.join(' ')} ${op.station.postal_code}`
            .toLowerCase()
            .includes(q)
        )
      : ops;

    const countEl = $('#map-station-count');
    if (countEl) countEl.textContent = `Gares affichées (${visibleOps.length}/${ops.length})`;

    const listEl = $('#map-station-results');
    if (!listEl) return;
    listEl.innerHTML = visibleOps.length
      ? visibleOps
          .map(
            (op) => `
            <div class="ranked-row" data-pick-station="${esc(op.station.id)}" role="button" tabindex="0">
              <div class="score-chip ${scoreClass(op.score)}" style="width:34px;height:34px;font-size:13px;">${op.score}</div>
              <div class="row-main">
                <div class="row-title">${esc(op.station.name)}</div>
                <div class="row-meta">${esc(op.station.lines.join(' · '))} · ${fmtM2(op.buyable_m2_ancien)} anc.</div>
              </div>
              <div class="row-right"><div class="row-figure" style="font-size:12px;">${fmtEur(op.station.median_t2_price_per_m2)}/m²</div></div>
            </div>`
          )
          .join('')
      : `<p style="font-size:12px;color:var(--ink-muted);margin:8px 0;">Aucune gare ne correspond aux filtres actifs.</p>`;

    listEl.querySelectorAll('[data-pick-station]').forEach((el) =>
      el.addEventListener('click', () => {
        state.selectedStationId = el.dataset.pickStation;
        focusStation(state.selectedStationId, 14);
      })
    );
  }

  function renderStationInspectorEmpty(ops) {
    const box = $('#station-inspector');
    let searchInput = $('#map-station-search');
    if (!searchInput) {
      box.innerHTML = `
        <div class="inspector-empty">
          <h3 id="map-station-count">Gares affichées (${ops.length}/${ops.length})</h3>
          <p>Cliquez directement sur n'importe quel point de la carte, cochez/décochez les types de points ci-dessus, ou choisissez une gare ci-dessous.</p>
          <input type="search" id="map-station-search" class="inspector-search-input" placeholder="Filtrer par nom de gare, ville, ligne (ex : M11, Lilas)…" value="${esc(state.mapStationSearch)}" />
          <div class="mini-station-list" id="map-station-results"></div>
        </div>
      `;
      searchInput = $('#map-station-search');
      if (searchInput) {
        searchInput.addEventListener('input', (e) => {
          state.mapStationSearch = e.target.value;
          const latestOps = state.data ? getVisibleStations(state.data.station_opportunities) : [];
          renderStationInspectorListRows(latestOps);
        });
      }
    }
    renderStationInspectorListRows(ops);
  }

  function renderStationInspector(op) {
    const st = op.station;
    const filteredOps = state.data ? getVisibleStations(state.data.station_opportunities) : [op];
    const currentIdx = filteredOps.findIndex((o) => o.station.id === st.id);
    const prevOp = currentIdx > 0 ? filteredOps[currentIdx - 1] : null;
    const nextOp = currentIdx >= 0 && currentIdx < filteredOps.length - 1 ? filteredOps[currentIdx + 1] : null;

    const badges = st.lines
      .map((l) => `<span class="line-badge ${lineBadgeClass(l)}">${esc(l)}</span>`)
      .join('');
    const floodTag =
      st.flood_risk === 'eleve_marne_seine'
        ? `<span class="tag tag-danger">Vigilance PPRI Marne/Seine</span>`
        : st.flood_risk === 'modere'
          ? `<span class="tag tag-warn">PPRI modéré</span>`
          : `<span class="tag tag-ok">Risque inondation faible</span>`;

    // La note de vigilance est déjà affichée en encadré : pas de doublon dans la liste des points de vigilance
    const stationCautions = op.cautions.filter((c) => c !== st.vigilance_note);
    $('#station-inspector').innerHTML = `
      <div class="inspector-nav-row">
        <button type="button" class="btn btn-secondary btn-sm" id="btn-prev-station" ${prevOp ? '' : 'disabled'}>← Précédente</button>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-zoom-station">Centrer</button>
        <button type="button" class="btn btn-secondary btn-sm" id="btn-next-station" ${nextOp ? '' : 'disabled'}>Suivante →</button>
      </div>

      <div class="station-detail-head">
        <div>
          <h3>${esc(st.name)}</h3>
          <div class="station-detail-commune">${esc(st.commune)} (${esc(st.postal_code)})</div>
          <div class="line-badges">${badges}</div>
        </div>
        <div class="score-chip ${scoreClass(op.score)}">${op.score}</div>
      </div>

      <div style="margin-bottom:12px;display:flex;flex-wrap:wrap;gap:6px;">
        <span class="tag tag-neutral">${esc(st.horizon_label)}</span>
        ${floodTag}
      </div>

      ${st.vigilance_note ? `<div class="station-vigilance" role="note"><strong>Vigilance</strong>${esc(st.vigilance_note)}</div>` : ''}

      <div class="stat-grid-2">
        <div class="stat-box"><span>DVF médian T2 (ancien)</span><strong>${fmtEur(st.median_t2_price_per_m2)} / m²</strong></div>
        <div class="stat-box"><span>Fourchette Q1 – Q3</span><strong>${fmtEur(st.dvf_t2_q1_price_per_m2)} – ${fmtEur(st.dvf_t2_q3_price_per_m2)}</strong></div>
        <div class="stat-box"><span>Ventes T2 2024-2025</span><strong>${st.dvf_t2_sample_count} à ${(Number(st.dvf_radius_m || 1000) / 1000).toLocaleString('fr-FR')} km</strong></div>
        <div class="stat-box"><span>Trajet Paris centre</span><strong>~${st.minutes_to_paris_center} min</strong></div>
        <div class="stat-box"><span>Achetable (Ancien)</span><strong>${fmtM2(op.buyable_m2_ancien)}</strong></div>
        <div class="stat-box"><span>Achetable (Neuf VEFA + PTZ)</span><strong>${fmtM2(op.buyable_m2_vefa)}</strong></div>
        ${
          op.buyable_m2_tva55 != null
            ? `<div class="stat-box"><span>Achetable (Neuf TVA 5,5 %)</span><strong>${fmtM2(op.buyable_m2_tva55)}</strong></div>`
            : `<div class="stat-box"><span>Neuf TVA 5,5 %</span><strong>${st.has_anru_tva55_or_brs ? 'Non éligible' : 'Secteur non repéré'}</strong></div>`
        }
        ${
          op.buyable_m2_brs
            ? `<div class="stat-box"><span>Achetable (BRS)</span><strong>${fmtM2(op.buyable_m2_brs)}</strong></div>`
            : `<div class="stat-box"><span>BRS</span><strong>${st.has_anru_tva55_or_brs ? 'Non éligible' : "Pas d'offre repérée"}</strong></div>`
        }
        <div class="stat-box"><span>Isochrone 10 min</span><strong>${st.isochrone_source.startsWith('ign_') ? 'IGN BD TOPO' : 'Estimation'}</strong></div>
      </div>

      <div id="station-tax-box" class="tax-info-box loading">Chargement du taux officiel de taxe foncière (DGFiP)…</div>

      <div class="section-label">Points forts</div>
      <ul class="info-bullets">
        ${op.highlights.map((h) => `<li>${esc(h)}</li>`).join('') || '<li>Secteur desservi par votre axe cible.</li>'}
      </ul>

      ${
        stationCautions.length
          ? `<div class="section-label">Points de vigilance</div>
             <ul class="info-bullets">${stationCautions.map((c) => `<li>${esc(c)}</li>`).join('')}</ul>`
          : ''
      }

      <div class="section-label">Note PPRI / Inondation</div>
      <p style="font-size:12.5px;color:var(--ink-secondary);margin:0 0 12px;">${esc(st.flood_note)}</p>

      ${renderInspectorSearchBox(st)}

      <button class="btn btn-secondary btn-sm" id="btn-back-stations">← Retour à la liste des gares</button>
    `;

    const inspMinM2 = Math.max(20, Math.round(state.data.profile.min_surface_m2 || 35));
    const currentStationId = st.id;
    fetchMunicipalTax(st.postal_code, st.commune, Math.max(35, inspMinM2))
      .then((taxInfo) => {
        if (state.selectedStationId !== currentStationId) return;
        const box = $('#station-tax-box');
        if (!box) return;
        box.classList.remove('loading');
        box.innerHTML = renderTaxInfoHtml(taxInfo, { compact: true });
      })
      .catch(() => {
        if (state.selectedStationId !== currentStationId) return;
        const box = $('#station-tax-box');
        if (box) {
          box.classList.remove('loading');
          box.textContent = 'Taux de taxe foncière indisponible pour cette commune.';
        }
      });
    const ictx = inspectorSearchContext();
    const inspUrls = {
      seloger: [buildSelogerUrl([op], ictx.ancienPrice, inspMinM2), `SeLoger Ancien (${st.name})`, 'ancien'],
      bienici: [buildBieniciUrl(st, ictx.mixedPrice, inspMinM2, ictx.mode), `Bien'ici (${st.name})`, ictx.budget.buyType],
      selogerneuf: [
        buildSelogerNeufUrl([op], ictx.neufPrice, inspMinM2),
        `SeLoger Neuf (${st.name}) · ${ictx.neufShort}`,
        ictx.neufBuyType,
      ],
    };
    $$('[data-inspector-portal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const entry = inspUrls[btn.dataset.inspectorPortal];
        if (entry) launchSearchUrl(entry[0], entry[1], entry[2]);
      });
    });
    // Logic-Immo Neuf : une recherche sur toutes les communes de la gare (ouverture ou collecte, selon le mode choisi)
    $$('[data-inspector-logic]').forEach((btn) =>
      btn.addEventListener('click', () => {
        const url = buildLogicImmoNeufUrl(String(btn.dataset.inspectorLogic || '').split(','), ictx.neufPrice);
        if (url) launchSearchUrl(url, `Logic-Immo Neuf (${st.name})`, ictx.neufBuyType);
      })
    );

    if (prevOp) {
      $('#btn-prev-station').addEventListener('click', () => {
        state.selectedStationId = prevOp.station.id;
        focusStation(prevOp.station.id, 14);
      });
    }
    if (nextOp) {
      $('#btn-next-station').addEventListener('click', () => {
        state.selectedStationId = nextOp.station.id;
        focusStation(nextOp.station.id, 14);
      });
    }
    $('#btn-zoom-station').addEventListener('click', () => {
      if (state.map) state.map.setView([st.coord.lat, st.coord.lon], 15);
    });

    $('#btn-back-stations').addEventListener('click', () => {
      state.selectedStationId = null;
      renderMap();
    });
  }

  /* ==================== VUE 2B : RECHERCHES PORTAILS (SELOGER, SELOGER NEUF, LOGIC-IMMO NEUF, BIEN'ICI) ==================== */
  /** Plafonds des liens de l'inspecteur de gare, d'après la formule choisie dans l'onglet Recherche. */
  function inspectorSearchContext() {
    const budget = computeSearchBudget(state.searchMode, state.searchNegoPct);
    const mode = budget.mode;
    const isNeuf = isNeufSearchMode(mode);
    // Hors recherche neuve, le bouton SeLoger Neuf de l'inspecteur cherche « tout le neuf » finançable
    const neufBudget = isNeuf || mode === 'all' ? budget : computeSearchBudget('neuf', state.searchNegoPct);
    return {
      budget,
      mode,
      isNeuf,
      ancienPrice: budget.ancienMaxPrice,
      mixedPrice: budget.maxPrice,
      neufPrice: neufBudget.neufMaxPrice,
      neufBuyType: isNeuf ? budget.buyType : 'neuf',
      neufShort: neufFormulaShort(isNeuf ? mode : 'neuf'),
    };
  }

  function renderInspectorSearchBox(st) {
    const c = inspectorSearchContext();
    const icon = state.searchLaunchMode === 'auto' ? ' ⚡' : ' ↗';
    const minM2 = Math.round(state.data.profile.min_surface_m2);
    const dis = (price) => (price > 0 ? '' : ' disabled');
    const logicLocs = st ? stationLogicImmoLocalities({ station: st }) : [];
    const typeBienici = c.mode === 'ancien' ? 'Ancien' : c.isNeuf ? 'Neuf' : 'T2';
    return `
      <div class="inspector-search-box">
        <div class="search-control-label" style="margin-bottom:8px;">Rechercher autour de cette gare · ${esc(c.budget.modeLabel)} (≥ ${minM2} m²${state.searchLaunchMode === 'auto' ? ' · collecte auto' : ''})</div>
        ${c.budget.blocked ? `<p class="formula-strip-note warn" style="margin:0 0 8px;">${esc(c.budget.blockedReason)}</p>` : ''}
        <div class="portal-btn-grid">
          <button class="btn-portal primary" data-inspector-portal="seloger"${dis(c.ancienPrice)}><span>SeLoger (Ancien)</span><small>${searchCeilingTag(c.ancienPrice)}${icon}</small></button>
          ${
            logicLocs.length
              ? `<button class="btn-portal" data-inspector-logic="${esc(logicLocs.map((l) => l.id).join(','))}"${dis(c.neufPrice)} title="${esc(`Logic-Immo Neuf, 2 pièces : ${logicLocs.map((l) => l.commune).join(', ')}`)}"><span>Logic-Immo Neuf</span><small>${esc(logicLocs.map((l) => l.commune).join(', '))} · ${searchCeilingTag(c.neufPrice)}${icon}</small></button>`
              : ''
          }
          <button class="btn-portal" data-inspector-portal="bienici"${dis(c.mixedPrice)}><span>Bien'ici</span><small>${typeBienici} · ${searchCeilingTag(c.mixedPrice)}${icon}</small></button>
          <button class="btn-portal" data-inspector-portal="selogerneuf"${dis(c.neufPrice)}><span>SeLoger Neuf</span><small>T2 · ${esc(c.neufShort)} · ${searchCeilingTag(c.neufPrice)}${icon}</small></button>
        </div>
      </div>
    `;
  }

  /* Plafonds de prix par formule : logique pure dans ui/search.js (testée par scripts/tests/search.test.mjs). */
  const { SEARCH_FORMULAS, SEARCH_MODES, NEUF_KINDS, isNeufSearchMode } = window.MaxenceSearch;
  const {
    LISTING_FORMULA_FILTERS,
    assessListing,
    isUnderCeiling,
    matchesFormulaFilter,
    summarizeByFormula,
    describeLots,
    hasPriceDrop,
  } =
    window.MaxenceListings;

  function computeSearchBudget(mode, negoPct) {
    return window.MaxenceSearch.computeSearchBudget(state.data ? state.data.envelopes : [], mode, negoPct);
  }

  /** Plafonds envoyés à la collecte, calculés au lancement avec la formule et la marge choisies. */
  function crawlPriceCapsFor(buyType) {
    return window.MaxenceSearch.crawlPriceCaps(computeSearchBudget(state.searchMode, state.searchNegoPct), buyType);
  }

  function getSelectedSearchOpportunities() {
    const allOps = state.data ? state.data.station_opportunities || [] : [];
    if (!allOps.length) return [];

    if (state.searchPreset === 'all_stations') {
      return allOps.slice();
    }
    if (state.searchPreset === 'interchange') {
      return allOps.filter((o) => o.station.is_interchange_rer_a_gpe);
    }
    if (state.searchPreset === 'rer_a') {
      return allOps.filter((o) => o.station.has_rer_a).slice(0, 8);
    }
    if (state.searchPreset === 'm11') {
      return allOps.filter((o) => o.station.lines.includes('M11'));
    }
    if (state.searchPreset === 'm8') {
      return allOps.filter((o) => o.station.lines.includes('M8'));
    }
    if (state.searchPreset === 'm9') {
      return allOps.filter((o) => o.station.lines.includes('M9'));
    }
    if (state.searchPreset === 'm1') {
      return allOps.filter((o) => o.station.lines.includes('M1'));
    }
    if (state.searchPreset === 'm15_sud') {
      return allOps.filter((o) => o.station.lines.includes('M15 Sud')).slice(0, 8);
    }
    if (state.searchPreset === 'm15_est') {
      return allOps.filter((o) => o.station.lines.includes('M15 Est'));
    }
    if (state.searchPreset === 'm14') {
      return allOps.filter((o) => o.station.lines.includes('M14'));
    }
    if (state.searchPreset === 'rer_cd') {
      return allOps.filter((o) => o.station.lines.some((l) => l === 'RER C' || l === 'RER D'));
    }
    if (state.searchPreset === 'custom') {
      if (!state.searchCustomStationIds.length) {
        state.searchCustomStationIds = allOps.slice(0, 4).map((o) => o.station.id);
      }
      const picked = allOps.filter((o) => state.searchCustomStationIds.includes(o.station.id));
      return picked.length ? picked : allOps.slice(0, 4);
    }

    // Défaut : 'top_budget' — Top 6 gares où la (ou les) formule(s) choisie(s) permet(tent) la surface minimale
    const matchesMode = (o) => {
      switch (state.searchMode) {
        case 'ancien':
          return o.accessible_ancien;
        case 'neuf_vefa':
          return o.accessible_vefa;
        case 'neuf_tva55':
          return o.accessible_tva55;
        case 'neuf_brs':
          return o.accessible_brs;
        case 'neuf':
          return o.accessible_neuf || o.accessible_brs;
        default:
          return o.accessible_ancien || o.accessible_neuf || o.accessible_brs;
      }
    };
    const affordable = allOps.filter(matchesMode);
    if (affordable.length >= 6) return affordable.slice(0, 6);
    const seen = new Set(affordable.map((o) => o.station.id));
    const rest = allOps.filter((o) => !seen.has(o.station.id));
    // TVA 5,5 % et BRS : compléter d’abord avec les gares où ces programmes sont repérés (quartiers prioritaires)
    if (state.searchMode === 'neuf_tva55' || state.searchMode === 'neuf_brs') {
      rest.sort((a, b) => Number(b.station.has_anru_tva55_or_brs) - Number(a.station.has_anru_tva55_or_brs));
    }
    return [...affordable, ...rest].slice(0, 6);
  }

  /**
   * Construit l'URL SeLoger strictement dédiée aux biens ANCIENS (`projectTypes=Resale`),
   * séparée de SeLoger Neuf (`selogerneuf.com`) qui gère exclusivement les programmes neufs.
   */
  function buildSelogerUrl(ops, maxPrice, minM2) {
    const ids = [...new Set(ops.flatMap((o) => o.station.seloger_location_ids || []))].filter(Boolean);
    const params = [
      'distributionTypes=Buy',
      'estateTypes=Apartment',
      'projectTypes=Resale',
      `locations=${ids.join(',')}`,
      `priceMax=${Math.round(maxPrice)}`,
      `spaceMin=${Math.round(minM2)}`,
      'numberOfRoomsMin=2',
      'numberOfBedroomsMin=1',
      'order=DateDesc',
    ];
    return `https://www.seloger.com/classified-search?${params.join('&')}`;
  }

  function slugifyFrench(raw) {
    return String(raw || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '');
  }

  // Liens Logic-Immo Neuf : construits par ui/search.js (testé par scripts/tests/search.test.mjs)
  const { buildLogicImmoNeufUrl } = window.MaxenceSearch;
  const logicImmoLocalitiesOf = (ops) => window.MaxenceSearch.logicImmoLocalitiesOf(ops.map((o) => o.station));
  /** Communes Logic-Immo d'une gare, pour un seul lien (10 au plus). */
  const stationLogicImmoLocalities = (op) => window.MaxenceSearch.chunkLogicImmoLocalities(logicImmoLocalitiesOf([op]))[0] || [];

  function buildBieniciUrl(st, maxPrice, minM2, mode) {
    let url = `https://www.bienici.com/recherche/achat/${st.commune_slug}-${st.postal_code}/appartement/2-pieces-et-plus?prix-max=${Math.round(maxPrice)}&surface-min=${Math.round(minM2)}&tri=publication-desc`;
    if (isNeufSearchMode(mode)) {
      url += '&neuf=oui';
    } else if (mode === 'ancien') {
      url += '&neuf=non';
    }
    return url;
  }

  /**
   * SeLoger Neuf (recherche 2026) : T2 uniquement à la source (nb_pieces=2), communes des gares (placeIds = mêmes
   * identifiants AVIV que SeLoger, AD08 commune / AD09 arrondissement), budget (pxmax) et surface minimale (surfacemin).
   * Les anciennes URL « /immobilier/achat/immo-… » ne listent plus aucun programme.
   * Les formules (VEFA, TVA 5,5 %, BRS) n'ont pas de filtre dédié sur le portail : elles sont appliquées fiche par
   * fiche pendant la collecte (buy_type + plafond de prix de la formule du bien).
   */
  function buildSelogerNeufUrl(ops, maxPrice, minM2) {
    const ids = [...new Set(ops.flatMap((o) => o.station.seloger_location_ids || []))].filter(Boolean);
    const params = [
      'idtypebien=1,2',
      'nb_pieces=2',
      'idtt=9',
      'tri=selection',
      `placeIds=${ids.length ? ids.join(',') : 'AD04FR5'}`,
    ];
    if (Number(maxPrice) > 0) params.push(`pxmax=${Math.round(maxPrice)}`);
    if (Number(minM2) > 0) params.push(`surfacemin=${Math.round(minM2)}`);
    return `https://www.selogerneuf.com/recherche/?${params.join('&')}`;
  }

  function buildSelogerAlertSummary(ops, budget, minM2, url) {
    const communes = [...new Set(ops.map((o) => `${o.station.commune} (${o.station.postal_code})`))];
    const gares = ops.map((o) => o.station.name);
    const ancien = budget.formulas.ancien_primo;
    return [
      '=== ALERTE SELOGER ANCIEN OPTIMISÉE (MAXENCE-IMMO) ===',
      `Enveloppe LBP : ${ancien.label} (${fmtEur(ancien.base)} net)`,
      `Prix max affiché (+${budget.negoPct} % marge négo) : ${fmtEur(ancien.ceiling)}`,
      `Type : Appartement ANCIEN à acheter (hors neuf / viager)`,
      `Critères : 2 pièces min · 1 chambre min · ${minM2} m² min · Tri : Plus récentes`,
      `Gares ciblées (${gares.length}) : ${gares.join(', ')}`,
      `Communes (${communes.length}) : ${communes.join(', ')}`,
      `Lien direct SeLoger (Ancien) : ${url}`,
      `Conseil : ouvrez le lien avec votre Extension Web Chrome sur ON, puis cliquez sur "Créer une alerte" dans SeLoger.`,
    ].join('\n');
  }

  /** Ce qui fait varier le plafond d'une formule (texte simple, échappé à l'affichage). */
  function searchFormulaDetail(f) {
    const env = f.env;
    if (!env) return '';
    const baremes = state.data ? state.data.baremes || {} : {};
    const capA = Number(baremes.brs_price_cap_ht_m2_zone_a || 0);
    const capAbis = Number(baremes.brs_price_cap_ht_m2_zone_abis || 0);
    const ptz = Number(env.ptz_amount || 0);
    const ptzText = ptz > 0 ? `PTZ ${fmtEur(ptz)}${env.ptz_tranche ? ` (tranche ${env.ptz_tranche})` : ''}` : 'sans PTZ';
    const priceCap =
      capA > 0
        ? ` Prix de vente plafonné à ${fmtEur(capA)} HT/m² de surface utile (zone A)${capAbis > 0 ? `, ${fmtEur(capAbis)} en zone A bis` : ''}.`
        : '';
    switch (f.kind) {
      case 'ancien_primo':
        return `Frais de notaire ≈ ${fmtEur(env.notary_fees)} · ${ptzText}.`;
      case 'neuf_vefa':
        return `${ptzText} · frais de notaire réduits ≈ ${fmtEur(env.notary_fees)}.`;
      case 'neuf_tva55':
        return `${ptzText} · sous plafond de ressources (RFR N-2).${priceCap}`;
      case 'neuf_brs':
        return `Redevance foncière ≈ ${fmtEur(env.estimated_brs_fee)}/mois comptée dans l'effort mensuel · ${ptzText}.${priceCap}`;
      default:
        return '';
    }
  }

  /** Libellé court d'un plafond pour un bouton (« ≤ 226 780 € » ou « non éligible »). */
  function searchCeilingTag(price) {
    return price > 0 ? `≤ ${fmtEur(price)}` : 'non éligible';
  }

  /** Libellé du bouton SeLoger Neuf selon la formule recherchée. */
  function neufFormulaShort(mode) {
    if (NEUF_KINDS.includes(mode)) return SEARCH_FORMULAS[mode].short;
    return 'tout le neuf';
  }

  function selectSearchMode(mode) {
    if (!SEARCH_MODES[mode]) return;
    state.searchMode = mode;
    renderSearchView();
  }

  function renderSearchView() {
    if (!state.data) return;
    const d = state.data;
    const minM2 = Math.max(20, Math.round(d.profile.min_surface_m2 || 35));
    const walkLimit = d.profile.max_walk_minutes || 10;
    const budget = computeSearchBudget(state.searchMode, state.searchNegoPct);
    const mode = budget.mode;
    const ops = getSelectedSearchOpportunities();
    const isNeufMode = isNeufSearchMode(mode);
    const isAncienMode = mode === 'ancien';
    const isGroupNeuf = mode === 'neuf';
    const blocked = budget.blocked;
    const nego = budget.negoPct;
    const ancienF = budget.formulas.ancien_primo;
    // Prix maximum de chaque lien : un portail ancien prend le plafond Ancien, un portail neuf le plafond neuf de la
    // recherche, un portail mixte (Bien'ici) le plus haut plafond éligible de la recherche.
    const ancienPrice = budget.ancienMaxPrice;
    const neufPrice = budget.neufMaxPrice;
    const mixedPrice = budget.maxPrice;
    const neufBuyType = isNeufMode ? budget.buyType : 'neuf';
    const showAncien = (mode === 'all' || isAncienMode) && ancienF.eligible;
    const showNeuf = !isAncienMode && neufPrice > 0;

    // Pastilles de mode : formule non éligible signalée, plafond en infobulle
    $$('#search-mode-pills .pill').forEach((p) => {
      const m = p.dataset.mode;
      const b = m === mode ? budget : computeSearchBudget(m, state.searchNegoPct);
      p.classList.toggle('active', m === mode);
      p.classList.toggle('pill-ineligible', b.blocked);
      p.title = b.blocked ? b.blockedReason : `${b.modeLabel} : prix maximum ${fmtEur(b.maxPrice)} (enveloppe + ${nego} % de négociation)`;
    });

    const uniqueCommunes = [...new Set(ops.map((o) => `${o.station.commune} (${o.station.department})`))];
    const uniqueSelogerIds = [...new Set(ops.flatMap((o) => o.station.seloger_location_ids || []))];
    const uniqueNeufOps = [];
    const seenNeufSlug = new Set();
    for (const o of ops) {
      const slugKey = (o.station.seloger_location_ids || []).join(',') || `${o.station.commune_slug}-${o.station.department}`;
      if (!seenNeufSlug.has(slugKey)) {
        seenNeufSlug.add(slugKey);
        uniqueNeufOps.push(o);
      }
    }
    const primaryNeufOp = uniqueNeufOps[0] || ops[0] || null;
    // Communes (et arrondissements) distinctes du lien SeLoger Neuf : plusieurs gares d'une même commune n'en font qu'une
    const neufCommuneCount = uniqueSelogerIds.length || uniqueNeufOps.length;
    const allNeufUrl = buildSelogerNeufUrl(ops, neufPrice, minM2);

    const selogerAncienUrl = buildSelogerUrl(ops, ancienPrice, minM2);
    const logicLocalities = logicImmoLocalitiesOf(ops);
    const alertRecipe = buildSelogerAlertSummary(ops, budget, minM2, selogerAncienUrl);

    // 1. Bandeau KPI : plafond de la recherche choisie (jamais celui d'une autre formule)
    const isGroup = budget.targeted.length > 1;
    $('#search-kpi-strip').innerHTML = `
      <div class="stat-box ${blocked ? 'stat-box-blocked' : ''}">
        <span>${isGroup ? `Prix max du lien (+${nego} % négo)` : `Plafond prix affiché (+${nego} % négo)`}</span>
        <strong>${blocked ? 'Recherche impossible' : fmtEur(budget.maxPrice)}</strong>
        ${isGroup && !blocked ? '<span class="stat-sub">Plus haut plafond des formules incluses</span>' : ''}
      </div>
      <div class="stat-box">
        <span>Enveloppe LBP de référence</span>
        <strong>${blocked ? '—' : fmtEur(budget.basePrice)}</strong>
        <span class="stat-sub">${esc(blocked ? budget.modeLabel : budget.envelopeLabel)}</span>
      </div>
      <div class="stat-box">
        <span>Surface &amp; typologie</span>
        <strong>≥ ${minM2} m² · T2 (1 ch. min)</strong>
      </div>
      <div class="stat-box">
        <span>Périmètre actif</span>
        <strong>${ops.length} gare${ops.length > 1 ? 's' : ''} · ${uniqueCommunes.length} commune${uniqueCommunes.length > 1 ? 's' : ''}</strong>
      </div>
    `;

    // 1 bis. Plafond de chaque formule, côte à côte (clic = rechercher avec cette seule formule)
    const excludedText = budget.excluded.length && isGroup
      ? `<p class="formula-strip-note warn">Exclu${budget.excluded.length > 1 ? 'es' : ''} de cette recherche : ${budget.excluded
          .map((f) => `<strong>${esc(f.short)}</strong> (${esc(String(f.reason).replace(/\.$/, ''))})`)
          .join(' · ')}</p>`
      : '';
    const groupNote = isGroup && !blocked
      ? `<p class="formula-strip-note">Un lien de portail ne porte qu'un seul prix maximum : il prend le plus haut plafond éligible (${fmtEur(budget.maxPrice)}, ${esc(budget.envelopeLabel)}). En collecte assistée, chaque bien est ensuite comparé au plafond de <strong>sa</strong> formule et écarté s'il le dépasse ; en ouverture manuelle, vérifiez la formule de chaque annonce.</p>`
      : '';
    $('#search-formula-strip').innerHTML = `
      <div class="search-control-label">Plafond de prix par formule (enveloppe LBP + ${nego} % de négociation) — cliquez pour chercher avec une seule formule</div>
      <div class="formula-grid">
        ${Object.values(budget.formulas)
          .map((f) => {
            const inMode = budget.targeted.includes(f);
            const [tagCls, tagTxt] = !f.eligible ? ['tag-danger', 'Non éligible'] : f.caveat ? ['tag-warn', 'À confirmer'] : ['tag-ok', 'Éligible'];
            const note = !f.eligible ? f.reason : f.caveat || searchFormulaDetail(f);
            return `
              <button type="button" class="formula-card ${inMode ? 'in-mode' : ''} ${f.eligible ? '' : 'is-ineligible'}" data-formula-mode="${esc(f.mode)}" aria-pressed="${mode === f.mode ? 'true' : 'false'}">
                <span class="formula-card-head"><strong>${esc(f.label)}</strong><span class="tag ${tagCls}">${tagTxt}</span></span>
                <span class="formula-card-row"><span>Enveloppe LBP</span><b>${f.eligible ? fmtEur(f.base) : '—'}</b></span>
                <span class="formula-card-row"><span>Plafond de recherche</span><b>${f.eligible ? fmtEur(f.ceiling) : '—'}</b></span>
                <span class="formula-card-note">${esc(note)}</span>
                ${inMode ? `<span class="formula-card-flag">${isGroup ? 'Incluse dans cette recherche' : 'Recherche en cours'}</span>` : ''}
              </button>
            `;
          })
          .join('')}
      </div>
      ${excludedText}
      ${groupNote}
    `;
    $$('[data-formula-mode]').forEach((btn) => btn.addEventListener('click', () => selectSearchMode(btn.dataset.formulaMode)));

    const allStationsPill = $('#search-preset-pills [data-preset="all_stations"]');
    if (allStationsPill) {
      const n = (d.station_opportunities || []).length;
      allStationsPill.textContent = `Tout (${n} gare${n > 1 ? 's' : ''})`;
      allStationsPill.title = `Toutes les gares du référentiel (${n}), quel que soit le budget`;
    }

    // 2. Sélecteur personnalisé de gares
    const customBox = $('#search-custom-picker');
    if (state.searchPreset === 'custom') {
      customBox.classList.remove('hidden');
      const selectedSet = new Set(state.searchCustomStationIds);
      $('#search-station-chips').innerHTML = d.station_opportunities
        .map((o) => {
          const isSel = selectedSet.has(o.station.id);
          return `
            <button type="button" class="station-chip ${isSel ? 'selected' : ''}" data-toggle-station="${esc(o.station.id)}">
              <span>${esc(o.station.name)}</span>
              <span class="chip-score">${o.score}</span>
            </button>
          `;
        })
        .join('');

      $$('[data-toggle-station]').forEach((chip) => {
        chip.addEventListener('click', () => {
          const id = chip.dataset.toggleStation;
          const idx = state.searchCustomStationIds.indexOf(id);
          if (idx >= 0) {
            if (state.searchCustomStationIds.length <= 1) {
              toast('Conservez au moins une gare sélectionnée.', 'info');
              return;
            }
            state.searchCustomStationIds.splice(idx, 1);
          } else {
            if (state.searchCustomStationIds.length >= 10) {
              toast('Maximum 10 gares simultanées pour garder des résultats lisibles sur SeLoger.', 'info');
              return;
            }
            state.searchCustomStationIds.push(id);
          }
          renderSearchView();
        });
      });
    } else {
      customBox.classList.add('hidden');
    }

    const isAutoCrawl = state.searchLaunchMode === 'auto';
    const topSelogerBtn = $('#btn-hero-open-seloger-top');
    if (topSelogerBtn) {
      topSelogerBtn.disabled = blocked || (isNeufMode ? !(neufPrice > 0) : !(ancienPrice > 0));
      if (isNeufMode) {
        topSelogerBtn.textContent = isAutoCrawl
          ? `Rechercher sur SeLoger Neuf (${neufFormulaShort(mode)})`
          : 'Rechercher sur SeLoger Neuf ↗';
      } else {
        topSelogerBtn.textContent = isAutoCrawl
          ? 'Rechercher sur SeLoger (Ancien · auto)'
          : 'Rechercher sur SeLoger (Ancien) ↗';
      }
    }
    const crawlOptsBox = $('#crawl-config-options');
    if (crawlOptsBox) {
      crawlOptsBox.style.opacity = isAutoCrawl ? '1' : '0.45';
    }

    // 3. Cartes Hero : SeLoger (Ancien) ou SeLoger Neuf (formule choisie) + Logic-Immo Neuf (communes des gares)
    if (blocked) {
      const alternatives = Object.values(budget.formulas).filter((f) => f.eligible);
      $('#search-hero-grid').innerHTML = `
        <article class="search-hero-card search-blocked-card">
          <div class="search-hero-top">
            <div>
              <span class="portal-kicker blocked">Recherche impossible avec cette formule</span>
              <h2>${esc(budget.modeLabel)}</h2>
            </div>
            <span class="tag tag-danger">Non éligible</span>
          </div>
          <p style="margin:0;font-size:12.5px;color:var(--ink-secondary);line-height:1.5;">${esc(budget.blockedReason)}</p>
          <p style="margin:0;font-size:12.5px;color:var(--ink-secondary);line-height:1.5;">Aucun lien n'est proposé : le plafond d'une autre formule ne s'applique pas à celle-ci. ${
            alternatives.length ? 'Formules finançables avec votre profil :' : 'Ajustez votre profil dans « Ajuster mon budget LBP ».'
          }</p>
          ${
            alternatives.length
              ? `<div class="search-actions-row" style="flex-wrap:wrap;">${alternatives
                  .map((f) => `<button type="button" class="btn btn-secondary btn-sm" data-formula-mode="${esc(f.mode)}">${esc(f.short)} · ${searchCeilingTag(f.ceiling)}</button>`)
                  .join('')}</div>`
              : ''
          }
        </article>
      `;
      $$('#search-hero-grid [data-formula-mode]').forEach((btn) =>
        btn.addEventListener('click', () => selectSearchMode(btn.dataset.formulaMode))
      );
    } else {
      // Carte SeLoger Neuf en tête pour les recherches neuves (et pour « Tous » si l'ancien n'est pas finançable)
      const heroNeuf = isNeufMode || (mode === 'all' && !ancienF.eligible);
      const neufGroupLike = !NEUF_KINDS.includes(mode);
      const neufTitle = neufGroupLike ? 'Tout le neuf' : SEARCH_FORMULAS[mode].label;
      const neufCeilingTags = budget.targeted
        .filter((f) => f.kind !== 'ancien_primo')
        .map((f) =>
          f.eligible
            ? `<span class="tag tag-neutral">${esc(f.short)} ≤ ${fmtEur(f.ceiling)}</span>`
            : `<span class="tag tag-danger">${esc(f.short)} exclu</span>`
        )
        .join('');
      const neufFilterTag = neufGroupLike
        ? `Collecte : ${budget.included.filter((f) => f.kind !== 'ancien_primo').map((f) => f.short).join(', ')}`
        : `Collecte : ${SEARCH_FORMULAS[mode]?.short || 'neuf'} uniquement`;
      const neufExplain = neufGroupLike
        ? `Un seul lien couvre toutes les formules neuves finançables. Le prix maximum du lien est le plus haut plafond éligible ; pendant la collecte, chaque programme est comparé au plafond de sa formule (VEFA, TVA 5,5 % ou BRS).`
        : `Le lien est plafonné à l'enveloppe <strong>${esc(SEARCH_FORMULAS[mode].label)}</strong> (+${nego} % de négociation). SeLoger Neuf n'a pas de filtre par formule : la collecte ne garde que les programmes ${esc(SEARCH_FORMULAS[mode].short)} et écarte ceux au-delà de ce plafond.`;

      const firstHeroCardHtml = heroNeuf
        ? `
          <article class="search-hero-card">
            <div class="search-hero-top">
              <div>
                <span class="portal-kicker seloger">Programmes Neufs · SeLoger Neuf (T2 ciblé)</span>
                <h2>SeLoger Neuf — ${esc(neufTitle)} (${neufCommuneCount} commune${neufCommuneCount > 1 ? 's' : ''})</h2>
              </div>
              <span class="tag tag-ok">Extraction T2 + Livraison</span>
            </div>

            <p style="margin:0;font-size:12.5px;color:var(--ink-secondary);line-height:1.45;">
              ${neufExplain} Extraction automatique du <strong>lot T2</strong> (prix &amp; surface T2, jamais le studio d'appel), de la <strong>date de livraison</strong>, des badges d'<strong>éligibilité</strong> (TVA 5,5 %, BRS, PTZ…) et de l'<strong>adresse exacte</strong>.
            </p>

            <div class="search-criteria-tags">
              <span class="tag tag-ok">${esc(neufFilterTag)}</span>
              <span class="tag tag-neutral">Lot ciblé : T2 (2 pièces)</span>
              ${neufCeilingTags}
            </div>

            <div class="search-actions-row" style="flex-wrap:wrap;">
              ${
                uniqueNeufOps.length > 1
                  ? `<button type="button" class="btn btn-primary btn-sm" data-hero-neuf-station="__all__">Toutes les communes (${neufCommuneCount})${isAutoCrawl ? ' ⚡' : ' ↗'}</button>`
                  : ''
              }
              ${uniqueNeufOps
                .slice(0, 6)
                .map((o) => {
                  const st = o.station;
                  const flagged = (mode === 'neuf_tva55' || mode === 'neuf_brs') && st.has_anru_tva55_or_brs;
                  const isPrimary = uniqueNeufOps.length === 1 && o === primaryNeufOp;
                  return `<button type="button" class="btn ${isPrimary ? 'btn-primary' : 'btn-secondary'} btn-sm" data-hero-neuf-station="${esc(st.id)}">${esc(st.commune)}${flagged ? ' · secteur repéré' : ''}${isAutoCrawl ? ' ⚡' : ' ↗'}</button>`;
                })
                .join('')}
            </div>
          </article>
        `
        : `
          <article class="search-hero-card">
            <div class="search-hero-top">
              <div>
                <span class="portal-kicker seloger">Biens Anciens · Multi-communes SeLoger</span>
                <h2>SeLoger Ancien (${uniqueSelogerIds.length} commune${uniqueSelogerIds.length > 1 ? 's' : ''} · hors neuf)</h2>
              </div>
              <span class="tag tag-ok">Ancien strict · Plus récentes</span>
            </div>

            <p style="margin:0;font-size:12.5px;color:var(--ink-secondary);line-height:1.45;">
              Cible strictement les <strong>biens anciens</strong> (<code>projectTypes=Resale</code> + filtrage extension des programmes neufs) sur vos <strong>${ops.length} gares</strong>, au plafond de l'enveloppe <strong>Ancien primo-accédant</strong>. Pour les programmes neufs, choisissez <strong>Tout le neuf</strong> ou une formule neuve.
            </p>

            <div class="search-criteria-tags">
              <span class="tag tag-ok">Ancien uniquement</span>
              <span class="tag tag-neutral">≤ ${fmtEur(ancienPrice)}</span>
              <span class="tag tag-neutral">≥ ${minM2} m² · 2 pièces+ (1 ch. min)</span>
              ${ops
                .slice(0, 12)
                .map((o) => `<span class="tag tag-info">${esc(o.station.name)}</span>`)
                .join('')}
              ${
                ops.length > 12
                  ? `<span class="tag tag-neutral" title="${esc(ops.slice(12).map((o) => o.station.name).join(', '))}">+ ${ops.length - 12} gares</span>`
                  : ''
              }
            </div>

            <div class="url-preview-box" title="${esc(selogerAncienUrl)}">${esc(selogerAncienUrl)}</div>

            <div class="search-actions-row">
              <button type="button" class="btn btn-primary" id="btn-open-seloger-hero">${isAutoCrawl ? 'Collecter sur SeLoger Ancien ⚡' : 'Ouvrir SeLoger Ancien ↗'}</button>
              <button type="button" class="btn btn-secondary btn-sm" id="btn-copy-seloger-url">Copier l'URL</button>
              <button type="button" class="btn btn-secondary btn-sm" id="btn-copy-seloger-recipe">Copier fiche alerte</button>
            </div>
          </article>
        `;

      const logicGroups = window.MaxenceSearch.chunkLogicImmoLocalities(logicLocalities);
      const logicButton = (locs, label, primary) => {
        const ids = locs.map((l) => l.id);
        const url = buildLogicImmoNeufUrl(ids, neufPrice) || '';
        const names = locs.map((l) => l.commune).join(', ');
        return `<button type="button" class="btn ${primary ? 'btn-primary' : 'btn-secondary'} btn-sm" data-logic-immo-ids="${esc(ids.join(','))}" data-logic-immo-label="${esc(label)}" title="${esc(`${names}\n${url}`)}">${esc(label)}${isAutoCrawl ? ' ⚡' : ' ↗'}</button>`;
      };
      const logicGroupButtons = logicGroups
        .map((g, i) => {
          if (logicGroups.length === 1) {
            return logicButton(g, g.length > 1 ? `Toutes les communes (${g.length})` : g[0].commune, true);
          }
          return logicButton(g, `Lien ${i + 1} · ${g.length} commune${g.length > 1 ? 's' : ''}`, true);
        })
        .join('');
      // Plusieurs liens : la liste des communes de chacun (gares les mieux classées dans le premier)
      const logicGroupsLegend =
        logicGroups.length > 1
          ? `<ul class="logic-immo-groups">${logicGroups
              .map((g, i) => `<li><strong>Lien ${i + 1}</strong> : ${esc(g.map((l) => l.commune).join(', '))}</li>`)
              .join('')}</ul>`
          : '';
      const logicSingleButtons = logicLocalities.map((loc) => logicButton([loc], loc.commune, false)).join('');
      // Arrondissements de Paris des gares choisies : pas d'identifiant Logic-Immo relevé, seules les communes voisines
      // de ces gares sont cherchées
      const parisArr = [
        ...new Set(
          ops
            .filter((o) => (o.station.seloger_location_ids || []).some((id) => String(id).startsWith('AD09')))
            .flatMap((o) => String(o.station.commune || '').match(/\d+e/g) || [])
        ),
      ].sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
      const logicImmoCardHtml = `
          <article class="search-hero-card">
            <div class="search-hero-top">
              <div>
                <span class="portal-kicker logicimmo">Programmes Neufs · Logic-Immo Neuf</span>
                <h2>Logic-Immo Neuf — ${esc(neufTitle)} (${logicLocalities.length} commune${logicLocalities.length > 1 ? 's' : ''})</h2>
              </div>
              <span class="tag tag-info">10 communes max. par lien</span>
            </div>

            <p style="margin:0;font-size:12.5px;color:var(--ink-secondary);line-height:1.45;">
              Programmes neufs en <strong>2 pièces</strong> (appartements et maisons, tri « sélection ») des communes de vos gares, au prix maximum de la recherche (<strong>${fmtEur(neufPrice)}</strong>). Logic-Immo accepte 10 communes par recherche${logicGroups.length > 1 ? ` : vos ${logicLocalities.length} communes sont réparties sur <strong>${logicGroups.length} liens</strong>` : ''}. Le portail n'a pas de filtre par formule : l'application garde les lots T2 de chaque programme, applique le plafond de <strong>leur</strong> formule et réunit un programme déjà vu sur SeLoger Neuf avec sa fiche.
            </p>

            <div class="search-criteria-tags">
              <span class="tag tag-ok">${esc(neufFilterTag)}</span>
              <span class="tag tag-neutral">≤ ${fmtEur(neufPrice)}</span>
              <span class="tag tag-neutral">2 pièces (nbRooms=2)</span>
              ${
                parisArr.length
                  ? `<span class="tag tag-warn" title="Les arrondissements de Paris n'ont pas d'identifiant Logic-Immo dans l'application : seules les communes voisines de ces gares sont cherchées.">Paris ${esc(parisArr.join(', '))} non inclus</span>`
                  : ''
              }
              ${(() => {
                const uncovered = ops.filter((o) => !logicImmoLocalitiesOf([o]).length).length;
                return uncovered
                  ? `<span class="tag tag-warn">${uncovered} gare${uncovered > 1 ? 's' : ''} sans commune Logic-Immo</span>`
                  : '';
              })()}
            </div>

            <div class="search-actions-row" style="flex-wrap:wrap;">
              ${logicGroups.length ? logicGroupButtons : '<span style="font-size:12px;color:var(--ink-muted);">Aucune commune Logic-Immo dans les gares choisies.</span>'}
            </div>
            ${logicGroupsLegend}
            ${
              logicLocalities.length > window.MaxenceSearch.LOGIC_IMMO_MAX_LOCALITIES
                ? `<details class="logic-immo-singles"><summary>Une commune à la fois (${logicLocalities.length})</summary><div class="search-actions-row" style="flex-wrap:wrap;">${logicSingleButtons}</div></details>`
                : logicLocalities.length > 1
                  ? `<div class="search-actions-row" style="flex-wrap:wrap;">${logicSingleButtons}</div>`
                  : ''
            }
            <p style="margin:0;font-size:11.5px;color:var(--ink-muted);">${
              isAutoCrawl
                ? 'Collecte : cartes « Sponsorisé » et programmes « proches de votre recherche » ignorés, jamais plus de fiches que le nombre de programmes annoncé, et seuls les programmes des communes du lien sont gardés.'
                : 'Les liens s\'ouvrent dans votre navigateur ; passez en mode collecte pour capturer les programmes automatiquement.'
            }</p>
          </article>
        `;

      $('#search-hero-grid').innerHTML = `
        ${showAncien || heroNeuf ? firstHeroCardHtml : ''}

        ${showNeuf ? logicImmoCardHtml : ''}
      `;

      if (heroNeuf) {
        $$('[data-hero-neuf-station]').forEach((btn) => {
          btn.addEventListener('click', () => {
            if (btn.dataset.heroNeufStation === '__all__') {
              launchSearchUrl(allNeufUrl, `SeLoger Neuf (${neufCommuneCount} communes)`, neufBuyType);
              return;
            }
            const op = ops.find((o) => o.station.id === btn.dataset.heroNeufStation);
            if (!op) return;
            launchSearchUrl(buildSelogerNeufUrl([op], neufPrice, minM2), `SeLoger Neuf (${op.station.commune})`, neufBuyType);
          });
        });
      } else {
        $('#btn-open-seloger-hero')?.addEventListener('click', () =>
          launchSearchUrl(selogerAncienUrl, 'SeLoger Ancien (multi-communes)', 'ancien')
        );
        $('#btn-copy-seloger-url')?.addEventListener('click', () =>
          copyToClipboard(selogerAncienUrl, 'Lien SeLoger Ancien copié !')
        );
        $('#btn-copy-seloger-recipe')?.addEventListener('click', () =>
          copyToClipboard(alertRecipe, 'Fiche alerte SeLoger Ancien copiée !')
        );
      }
      $$('[data-logic-immo-ids]').forEach((btn) =>
        btn.addEventListener('click', () => {
          const url = buildLogicImmoNeufUrl(String(btn.dataset.logicImmoIds || '').split(','), neufPrice);
          if (url) launchSearchUrl(url, `Logic-Immo Neuf (${btn.dataset.logicImmoLabel || ''})`, neufBuyType);
        })
      );
    }

    // 4. Cartes chirurgicales par gare sélectionnée (SeLoger Ancien vs SeLoger Neuf bien séparés)
    const actionIcon = isAutoCrawl ? ' ⚡' : ' ↗';
    const buyableFor = (op) => {
      const tva = op.buyable_m2_tva55 != null ? `${fmtM2(op.buyable_m2_tva55)} TVA 5,5 %` : 'TVA 5,5 % : secteur non repéré';
      const brs = op.buyable_m2_brs != null ? `${fmtM2(op.buyable_m2_brs)} BRS` : 'BRS : pas d\'offre repérée';
      switch (mode) {
        case 'ancien':
          return `${fmtM2(op.buyable_m2_ancien)} ancien`;
        case 'neuf_vefa':
          return `${fmtM2(op.buyable_m2_vefa)} VEFA`;
        case 'neuf_tva55':
          return tva;
        case 'neuf_brs':
          return brs;
        case 'neuf':
          return `${fmtM2(op.buyable_m2_vefa)} VEFA · ${tva} · ${brs}`;
        default:
          return op.buyable_m2_brs
            ? `${fmtM2(op.buyable_m2_ancien)} ancien · ${fmtM2(op.buyable_m2_neuf)} neuf · ${fmtM2(op.buyable_m2_brs)} BRS`
            : `${fmtM2(op.buyable_m2_ancien)} ancien · ${fmtM2(op.buyable_m2_neuf)} neuf`;
      }
    };
    const dis = blocked ? ' disabled' : '';
    $('#search-station-cards').innerHTML = ops
      .map((op) => {
        const st = op.station;
        const hasTva55 = Boolean(st.has_anru_tva55_or_brs);
        return `
          <article class="station-search-card">
            <div class="station-search-head">
              <div>
                <h3>${esc(st.name)} <span style="font-weight:400;color:var(--ink-muted)">(${esc(st.postal_code)})</span></h3>
                <div style="font-size:12px;color:var(--ink-secondary);margin-top:2px;">
                  ${esc(st.commune)} · ${esc(st.lines.join(' · '))} · ~${st.minutes_to_paris_center} min Paris
                </div>
              </div>
              <div class="score-chip ${scoreClass(op.score)}" style="width:36px;height:36px;font-size:13px;">${op.score}</div>
            </div>

            <div style="display:flex;flex-wrap:wrap;gap:6px;font-size:11.5px;">
              <span class="tag tag-neutral">${fmtEur(st.median_t2_price_per_m2)}/m² DVF</span>
              <span class="tag tag-ok">${esc(buyableFor(op))}</span>
              ${hasTva55 ? `<span class="tag tag-warn">Zone TVA 5,5 % / BRS</span>` : ''}
            </div>

            <div class="portal-btn-grid">
              ${
                showAncien
                  ? `<button type="button" class="btn-portal primary" data-card-station="${esc(st.id)}" data-card-portal="seloger"${dis}>
                       <span>SeLoger (Ancien)</span><small>${searchCeilingTag(ancienPrice)}${actionIcon}</small>
                     </button>`
                  : ''
              }
              ${
                showNeuf
                  ? `<button type="button" class="btn-portal ${isNeufMode ? 'primary' : ''}" data-card-station="${esc(st.id)}" data-card-portal="selogerneuf"${dis}>
                       <span>SeLoger Neuf</span><small>T2 · ${esc(neufFormulaShort(isNeufMode ? mode : 'neuf'))} · ${searchCeilingTag(neufPrice)}${actionIcon}</small>
                     </button>`
                  : ''
              }
              ${(() => {
                const locs = showNeuf ? stationLogicImmoLocalities(op) : [];
                if (!locs.length) return '';
                const names = locs.map((loc) => loc.commune).join(', ');
                return `<button type="button" class="btn-portal" data-card-station="${esc(st.id)}" data-card-portal="logicimmo"${dis} title="${esc(`Logic-Immo Neuf, 2 pièces : ${names}`)}">
                       <span>Logic-Immo Neuf</span><small>${esc(names)} · ${searchCeilingTag(neufPrice)}${actionIcon}</small>
                     </button>`;
              })()}
              <button type="button" class="btn-portal" data-card-station="${esc(st.id)}" data-card-portal="bienici"${dis}>
                <span>Bien'ici</span><small>${isNeufMode ? 'Neuf' : isAncienMode ? 'Ancien' : 'T2'} · ${searchCeilingTag(mixedPrice)}${actionIcon}</small>
              </button>
            </div>
          </article>
        `;
      })
      .join('');

    $$('[data-card-portal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const op = ops.find((o) => o.station.id === btn.dataset.cardStation);
        if (!op) return;
        const st = op.station;
        const portal = btn.dataset.cardPortal;
        if (portal === 'seloger') {
          launchSearchUrl(buildSelogerUrl([op], ancienPrice, minM2), `SeLoger Ancien (${st.name})`, 'ancien');
        } else if (portal === 'logicimmo') {
          const locs = stationLogicImmoLocalities(op);
          const url = locs.length ? buildLogicImmoNeufUrl(locs.map((l) => l.id), neufPrice) : null;
          if (url) launchSearchUrl(url, `Logic-Immo Neuf (${st.name})`, neufBuyType);
        } else if (portal === 'bienici') {
          launchSearchUrl(buildBieniciUrl(st, mixedPrice, minM2, mode), `Bien'ici (${st.name})`, budget.buyType);
        } else if (portal === 'selogerneuf') {
          launchSearchUrl(buildSelogerNeufUrl([op], neufPrice, minM2), `SeLoger Neuf (${st.name})`, neufBuyType);
        }
      });
    });
  }

  /* ==================== VUE 3 : ANNONCES ==================== */
  function confidenceBadge(conf) {
    switch (conf) {
      case 'exact':
        return `<span class="tag tag-ok">Adresse exacte</span>`;
      case 'ademe_resolved':
        return `<span class="tag tag-info">Résolue via DPE ADEME</span>`;
      case 'multiple_candidates':
        return `<span class="tag tag-warn">Candidats ADEME multiples</span>`;
      default:
        return `<span class="tag tag-neutral">Zone approximative</span>`;
    }
  }

  function propertyTypeLabel(t) {
    return (
      {
        ancien: 'Ancien',
        neuf_vefa: 'Neuf VEFA',
        neuf_tva55: 'Neuf TVA 5,5 %',
        neuf_brs: 'BRS',
      }[t] || t
    );
  }

  function conditionPenaltyLevel(raw) {
    const low = String(raw || '')
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    if (!low) return 0;
    if (
      /renovation\s+(?:necessaire|complete|totale|integrale|a\s+prevoir|lourde)|a\s+renover|travaux\s+a\s+prevoir|gros\s+travaux|mauvais\s+etat|vetuste|a\s+refaire/.test(
        low
      )
    ) {
      return 2;
    }
    if (/a\s+rafraichir|rafraichissement|etat\s+moyen|petits\s+travaux|travaux\s+legers/.test(low)) {
      return 1;
    }
    return 0;
  }

  function conditionBadge(cond, { compact = false } = {}) {
    const txt = String(cond || '').trim();
    if (!txt) return '';
    const lvl = conditionPenaltyLevel(txt);
    if (lvl === 2) {
      return `<span class="tag tag-danger" title="Malus rénovation appliqué au score Qualité (-24 pts) et Risques (-10 pts)">⚠ ${compact ? esc(txt) : `État : ${esc(txt)} (malus)`}</span>`;
    }
    if (lvl === 1) {
      return `<span class="tag tag-warn" title="Malus rafraîchissement appliqué au score Qualité (-10 pts)">${compact ? esc(txt) : `État : ${esc(txt)}`}</span>`;
    }
    const low = txt
      .toLowerCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
    if (/refait|tres\s+bon|excellent|renove|neuf/.test(low)) {
      return `<span class="tag tag-ok">${compact ? esc(txt) : `État : ${esc(txt)}`}</span>`;
    }
    return `<span class="tag tag-neutral">${compact ? esc(txt) : `État : ${esc(txt)}`}</span>`;
  }

  /* ---------- Onglet Annonces : formule de chaque bien et plafond de cette formule (ui/listings.js) ---------- */
  const LISTING_FILTER_FOR_KIND = { neuf_brs: 'brs', neuf_vefa: 'neuf_vefa', neuf_tva55: 'neuf_tva55', ancien_primo: 'ancien' };
  const LISTING_LEVEL_META = {
    under_envelope: { cls: 'tag-ok', label: 'Sous l’enveloppe', lot: 'Sous l’enveloppe' },
    nego: { cls: 'tag-warn', label: 'Après négociation', lot: 'Après négo.' },
    over: { cls: 'tag-danger', label: 'Au-delà du plafond', lot: 'Au-delà' },
    ineligible: { cls: 'tag-danger', label: 'Formule non éligible', lot: 'Non éligible' },
    unknown: { cls: 'tag-neutral', label: 'Prix inconnu', lot: '—' },
  };

  /** Plafonds de chaque formule : ceux de l'onglet Rechercher (enveloppe LBP + marge de négociation). */
  function listingsBudget() {
    return computeSearchBudget('all', state.searchNegoPct);
  }

  function listingCapTitle(a, budget) {
    if (!a.eligible) return `${a.label} : ${a.reason || 'non éligible avec votre profil'}`;
    return `Plafond ${a.short} : ${fmtEur(a.ceiling)} (enveloppe LBP ${fmtEur(a.base)} + ${budget.negoPct} % de négociation)`;
  }

  function listingCapTag(a, budget) {
    const meta = LISTING_LEVEL_META[a.level] || LISTING_LEVEL_META.unknown;
    return `<span class="tag ${meta.cls}" title="${esc(listingCapTitle(a, budget))}">${esc(meta.label)}</span>`;
  }

  function setListingsFormula(key) {
    state.listingsFormula = LISTING_FORMULA_FILTERS[key] ? key : 'all';
    $$('#listings-formula-filters .pill').forEach((x) =>
      x.classList.toggle('active', x.dataset.formula === state.listingsFormula)
    );
    renderListings();
  }

  /** Bandeau « par formule » : BRS d'abord, puis VEFA, TVA 5,5 %, ancien. Biens écartés exclus des comptes. */
  function renderListingsFormulaSummary(budget) {
    const box = $('#listings-formula-summary');
    if (!box) return;
    const sum = summarizeByFormula(state.data.listings, budget);
    const cards = sum.order
      .map((kind) => {
        const f = sum.formulas[kind];
        const filterKey = LISTING_FILTER_FOR_KIND[kind];
        const active = state.listingsFormula === filterKey;
        if (!f.eligible) {
          return `
            <button type="button" class="formula-card lf-card is-ineligible ${active ? 'in-mode' : ''}" data-formula-card="${filterKey}" aria-pressed="${active}">
              <div class="formula-card-head"><strong>${esc(f.short)}</strong><span class="tag tag-danger">Non éligible</span></div>
              <div class="lf-count"><b>${f.total}</b> annonce${f.total > 1 ? 's' : ''}</div>
              <div class="lf-sub">${esc(f.reason || 'Formule non finançable avec votre profil.')}</div>
            </button>`;
        }
        const cheapest = f.cheapestUnderCeiling
          ? `Dès <b>${fmtEur(f.cheapestUnderCeiling.price)}</b>`
          : f.total
            ? 'Aucune offre sous le plafond'
            : 'Aucune annonce capturée';
        return `
          <button type="button" class="formula-card lf-card ${active ? 'in-mode' : ''}" data-formula-card="${filterKey}" aria-pressed="${active}">
            <div class="formula-card-head"><strong>${esc(f.short)}</strong><span class="lf-cap" title="Enveloppe LBP ${esc(fmtEur(f.base))} + ${budget.negoPct} % de négociation">Plafond ${fmtEur(f.ceiling)}</span></div>
            <div class="lf-count"><b>${f.underCeiling}</b> / ${f.total} sous le plafond</div>
            <div class="lf-sub">${f.underEnvelope} sous l’enveloppe (${fmtEur(f.base)}) · ${f.financeable} finançable${f.financeable > 1 ? 's' : ''} (plan LBP)${
              f.lotsUnderCeiling ? ` · ${f.lotsUnderCeiling} lot${f.lotsUnderCeiling > 1 ? 's' : ''} T2 sous le plafond` : ''
            }</div>
            <div class="lf-sub">${cheapest}${f.caveat ? ` · <span class="lf-warn">À confirmer : ${esc(f.caveat)}</span>` : ''}</div>
          </button>`;
      })
      .join('');
    const excludedN = state.data.listings.filter((l) => sum.excludedStatuses.includes(l.status)).length;
    box.innerHTML = `
      <div class="formula-grid">${cards}</div>
      <p class="formula-strip-note">
        <b>BRS</b> : ${sum.brs.underCeiling} / ${sum.brs.total} sous le plafond · <b>Hors BRS</b> : ${sum.horsBrs.underCeiling} / ${sum.horsBrs.total}.
        Chaque bien est comparé au plafond de sa formule : enveloppe La Banque Postale + ${budget.negoPct} % de négociation (réglage de l’onglet « Rechercher »). Un programme compte dès qu’un de ses lots T2 passe sous le plafond.${
          excludedN ? ` ${excludedN} annonce${excludedN > 1 ? 's' : ''} écartée${excludedN > 1 ? 's' : ''} non comptée${excludedN > 1 ? 's' : ''}.` : ''
        }
      </p>`;
    box.querySelectorAll('[data-formula-card]').forEach((el) =>
      el.addEventListener('click', () => {
        const key = el.dataset.formulaCard;
        setListingsFormula(state.listingsFormula === key ? 'all' : key);
      })
    );
  }

  /** Nom du portail d'une URL d'annonce (« Logic-Immo Neuf », « SeLoger »…), à défaut le domaine. */
  function portalNameFromUrl(url) {
    let host = '';
    try {
      host = new URL(String(url || '')).hostname.toLowerCase();
    } catch (_) {
      return '';
    }
    if (host.endsWith('selogerneuf.com')) return 'SeLoger Neuf';
    if (host.endsWith('seloger.com')) return 'SeLoger';
    if (host === 'neuf.logic-immo.com') return 'Logic-Immo Neuf';
    if (host.endsWith('logic-immo.com')) return 'Logic-Immo';
    if (host.endsWith('leboncoin.fr')) return 'Leboncoin';
    if (host.endsWith('bienici.com')) return 'Bien’ici';
    return host.replace(/^www\./, '');
  }

  /**
   * Toutes les sources d'une fiche : l'annonce d'origine puis celles réunies par fusion (même bien vu sur un autre
   * portail ou republié). Chaque source garde son lien.
   */
  function listingSources(l) {
    const out = [];
    const seen = new Set();
    const push = (url, label) => {
      const u = String(url || '').trim();
      if (!u || seen.has(u)) return;
      seen.add(u);
      out.push({ url: u, label: label || portalNameFromUrl(u) || 'Annonce' });
    };
    if (l.url) push(l.url, l.source_portal);
    for (const u of Array.isArray(l.alternate_urls) ? l.alternate_urls : []) push(u, portalNameFromUrl(u));
    if (!out.length && l.source_portal) out.push({ url: '', label: l.source_portal });
    return out;
  }

  function renderListingSources(l) {
    const sources = listingSources(l);
    if (!sources.length) return 'Source : —';
    const links = sources
      .map((src) =>
        src.url
          ? `<button type="button" class="btn-link-xs" data-open-source="${esc(src.url)}" data-source-label="${esc(src.label)}" title="${esc(src.url)}">${esc(src.label)} ↗</button>`
          : esc(src.label)
      )
      .join(' · ');
    const portals = new Set(sources.map((src) => src.label));
    const merged =
      sources.length > 1
        ? ` <span class="tag tag-info" title="Fiches du même bien réunies : informations, lots et historique de prix complétés">${portals.size > 1 ? `${portals.size} portails` : `${sources.length} annonces`} réunis</span>`
        : '';
    return `Source${sources.length > 1 ? 's' : ''} : ${links}${merged}`;
  }

  /** Lots T2 d'un programme : prix, surface, €/m², position face au plafond et plan de financement de chaque lot. */
  function renderListingLotsSection(l, budget) {
    const a = assessListing(l, budget);
    const capLine = a.eligible
      ? `Plafond ${esc(a.label)} : <strong>${fmtEur(a.ceiling)}</strong> (enveloppe LBP ${fmtEur(a.base)} + ${budget.negoPct} % de négociation)`
      : `<strong>${esc(a.label)}</strong> : ${esc(a.reason || 'formule non éligible avec votre profil.')}`;
    const lots = describeLots(l, budget);
    if (!lots.length) {
      return `<div class="formula-cap-line">${capLine} → ${listingCapTag(a, budget)}</div>`;
    }
    const listingPrice = Number(l.price);
    const prorated = lots.some((x) => x.financing && x.financing.charges_prorated);
    // Lots réunis depuis plusieurs portails : chaque ligne dit où le lot a été vu.
    const multiPortalLots = new Set(lots.map((x) => x.source_portal || l.source_portal || '')).size > 1;
    const rows = lots
      .map((x, i) => {
        const meta = LISTING_LEVEL_META[x.level] || LISTING_LEVEL_META.unknown;
        const fin = x.financing;
        const finCell = !fin
          ? '—'
          : `${
              fin.financeable
                ? '<span class="tag tag-ok">Finançable</span>'
                : `<span class="tag tag-danger" title="${esc(fin.budget_ok ? 'Taux d’endettement, reste à vivre ou usure hors normes' : 'Coût total au-delà de votre capacité d’achat')}">Non finançable</span>`
            }<div class="lots-fin">${fmtEur(fin.monthly_credit_with_insurance)}/mois · ${fmtPct(fin.debt_ratio_pct)}</div>`;
        const isListingLot = x.price === listingPrice;
        const sub = [x.surface_m2 != null ? fmtM2(x.surface_m2) : null, x.floor ? `ét. ${esc(x.floor)}` : null]
          .filter(Boolean)
          .join(' · ');
        const portalLine = multiPortalLots
          ? `<div class="lots-sub lots-portal">${esc(x.source_portal || l.source_portal || '')}</div>`
          : '';
        return `
          <tr class="${isListingLot ? 'is-listing-lot' : ''}">
            <td><b>${x.reference ? `Lot ${esc(x.reference)}` : `Lot ${i + 1}`}</b>${
              isListingLot ? ' <span class="lots-pin" title="Prix et surface affichés pour l’annonce">annonce</span>' : ''
            }${sub ? `<div class="lots-sub">${sub}</div>` : ''}${portalLine}</td>
            <td class="num"><strong>${fmtEur(x.price)}</strong>${
              x.price_per_m2 != null ? `<div class="lots-sub">${fmtEur(x.price_per_m2)}/m²</div>` : ''
            }</td>
            <td><span class="tag ${meta.cls}">${esc(meta.lot)}</span></td>
            <td>${finCell}</td>
          </tr>`;
      })
      .join('');
    return `
      <div class="detail-section lots-section">
        <h3>Lots T2 du programme (${lots.length})</h3>
        <p class="lots-cap">${capLine} · <b>${a.offersUnderCeiling}</b> lot${a.offersUnderCeiling > 1 ? 's' : ''} sous le plafond, <b>${a.financeableLots}</b> finançable${a.financeableLots > 1 ? 's' : ''} d’après le plan LBP complet.</p>
        <div class="lots-table-wrap" role="region" aria-label="Lots T2 du programme">
          <table class="lots-table">
            <thead><tr><th>Lot · surface · étage</th><th class="num">Prix · €/m²</th><th>Plafond</th><th title="Crédit + assurance par mois · taux d’endettement HCSF">Plan LBP</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
        <p class="lots-note">Chaque lot est évalué avec la formule et le profil de l’annonce, à son propre prix.${
          prorated ? ' Charges, taxe foncière et redevance BRS de l’annonce rapportées à la surface de chaque lot.' : ''
        } L’annonce affiche le lot le moins cher${multiPortalLots ? ', tous portails confondus (un lot publié sur deux portails n’est compté qu’une fois)' : ''}.</p>
      </div>`;
  }

  function renderListings({ preserveForms = false } = {}) {
    if (!state.data) return;
    const budget = listingsBudget();
    renderListingsFormulaSummary(budget);
    let items = state.data.listings;
    if (state.listingsFilter !== 'all') {
      items = items.filter((l) => l.status === state.listingsFilter);
    }
    if (state.listingsFormula !== 'all') {
      items = items.filter((l) => matchesFormulaFilter(l, state.listingsFormula));
    }
    if (state.listingsUnderCap) {
      items = items.filter((l) => isUnderCeiling(assessListing(l, budget)));
    }
    if (state.listingsSearch.trim()) {
      const q = state.listingsSearch.trim().toLowerCase();
      items = items.filter((l) =>
        `${l.title} ${l.commune} ${l.postal_code} ${l.geo.nearest_station_name || ''}`.toLowerCase().includes(q)
      );
    }

    const listEl = $('#listings-list');
    if (!items.length) {
      state.lastDetailRenderKey = null;
      const filtered =
        state.data.listings.length > 0 &&
        (state.listingsFormula !== 'all' || state.listingsUnderCap || state.listingsFilter !== 'all' || state.listingsSearch.trim());
      listEl.innerHTML = filtered
        ? `
        <div class="panel empty-state">
          <h3>Aucune annonce pour ces filtres</h3>
          <p>${esc(
            [
              state.listingsFormula !== 'all' ? `Formule : ${LISTING_FORMULA_FILTERS[state.listingsFormula]?.label || state.listingsFormula}` : '',
              state.listingsUnderCap ? 'sous votre plafond uniquement' : '',
              state.listingsFilter !== 'all' ? `statut : ${state.listingsFilter}` : '',
            ]
              .filter(Boolean)
              .join(' · ')
          )}. Élargissez les filtres ou lancez une recherche depuis l'onglet « Rechercher ».</p>
        </div>
      `
        : `
        <div class="panel empty-state">
          <h3>Aucune annonce dans cette vue</h3>
          <p>Capturez des biens via l'extension Web Chrome ou cliquez sur <strong>« Importer un exemple »</strong>.</p>
        </div>
      `;
      $('#listing-detail').innerHTML = `
        <div class="empty-state">
          <h3>Prêt à analyser vos futures annonces</h3>
          <p>Chaque annonce est vérifiée sur 5 axes : 1 chambre, ≤ 10 min à pied IGN, DVF local, PPRI Géorisques et mensualité La Banque Postale.</p>
        </div>
      `;
      return;
    }

    if (!state.selectedListingId || !items.some((l) => l.id === state.selectedListingId)) {
      state.selectedListingId = items[0].id;
    }

    // Un nouveau rendu (sélection, données rechargées) ne doit pas faire perdre le focus clavier à l'annonce
    const focusedListingId = listEl.contains(document.activeElement)
      ? document.activeElement.getAttribute('data-select-listing')
      : null;
    listEl.innerHTML = items
      .map((l) => {
        const selected = l.id === state.selectedListingId;
        const walk =
          l.geo?.walk_minutes != null
            ? `${l.geo.walk_minutes.toFixed(0)} min · ${l.geo.nearest_station_name || ''}`
            : 'Distance à confirmer';
        const priceDrop = hasPriceDrop(l);
        const condMalusTag =
          l.property_condition && conditionPenaltyLevel(l.property_condition) > 0
            ? conditionBadge(l.property_condition, { compact: true })
            : '';
        const capInfo = assessListing(l, budget);
        const lotsTag = capInfo.hasLots
          ? `<span class="tag tag-info" title="Lots T2 capturés sur la fiche du programme">${capInfo.offers} lot${capInfo.offers > 1 ? 's' : ''} T2 · ${capInfo.offersUnderCeiling} sous plafond</span>`
          : '';
        return `
          <div class="listing-item ${selected ? 'selected' : ''}" data-select-listing="${esc(l.id)}" role="button" tabindex="0" aria-pressed="${selected ? 'true' : 'false'}">
            <div style="display:flex;gap:11px;align-items:center;">
              <div class="score-chip ${scoreClass(l.score.total)}">${l.score.total}</div>
              <div class="row-main">
                <div class="row-title">${esc(l.title)}</div>
                <div class="row-meta">
                  <strong>${fmtEur(l.price)}</strong>
                  <span>· ${fmtM2(l.surface_m2)}</span>
                  <span>· ${esc(l.commune)}</span>
                </div>
                <div class="row-meta" style="margin-top:4px;">
                  ${confidenceBadge(l.geo.confidence)}
                  <span class="tag tag-neutral">${esc(propertyTypeLabel(l.property_type))}</span>
                  ${listingCapTag(capInfo, budget)}
                  ${lotsTag}
                  ${l.delivery_date ? `<span class="tag tag-info">Liv. ${esc(l.delivery_date)}</span>` : ''}
                  ${condMalusTag}
                  ${priceDrop ? `<span class="tag tag-ok">Baisse de prix</span>` : ''}
                </div>
                <div style="font-size:11.5px;color:var(--ink-muted);margin-top:4px;">${esc(walk)}</div>
              </div>
            </div>
          </div>
        `;
      })
      .join('');

    $$('[data-select-listing]').forEach((el) =>
      el.addEventListener('click', () => {
        state.selectedListingId = el.dataset.selectListing;
        renderListings();
      })
    );
    if (focusedListingId) {
      const again = Array.from(listEl.querySelectorAll('[data-select-listing]')).find(
        (el) => el.dataset.selectListing === focusedListingId
      );
      if (again) again.focus();
    }

    const active = items.find((l) => l.id === state.selectedListingId);
    if (active) {
      const detailKey = `${active.id}|${active.updated_at || ''}|${active.price}|${active.status}|${active.property_condition || ''}|${active.delivery_date || ''}|${(active.eligibility_tags || []).join(',')}|${(active.lots || []).length}|${budget.negoPct}|${budget.formulas[assessListing(active, budget).kind].ceiling}`;
      if (preserveForms && (isEditingForm('#patch-listing-form') || isEditingForm('#resolve-address-form'))) {
        return;
      }
      if (state.lastDetailRenderKey === detailKey && $('#patch-listing-form')) {
        return;
      }
      state.lastDetailRenderKey = detailKey;
      renderListingDetail(active);
    }
  }

  function renderListingDetail(l) {
    const plan = l.financing;
    const walkText =
      l.geo.walk_minutes != null
        ? `${fmtNum(l.geo.walk_minutes, 1)} min à pied (${l.geo.walk_distance_m ? fmtNum(l.geo.walk_distance_m, 0) : '?'} m réels) → ${l.geo.nearest_station_name || 'Gare'}`
        : l.geo.walk_minutes_min != null
          ? `Entre ${l.geo.walk_minutes_min.toFixed(0)} et ${l.geo.walk_minutes_max.toFixed(0)} min (candidats ADEME)`
          : 'Non confirmé — saisissez la rue ou le n° DPE après appel';

    const dvfText =
      l.dvf_diff_pct != null
        ? `${l.dvf_diff_pct > 0 ? '+' : ''}${fmtNum(l.dvf_diff_pct, 1)}\u00a0% vs DVF (${fmtEur(l.dvf_local_median_m2)}/m²)`
        : 'Non calculé';

    const needsAddressConfirm = l.geo.confidence !== 'exact';
    const ademeHtml = l.geo.ademe_candidates.length
      ? `<div style="margin-top:8px;font-size:12px;">
           <strong>Candidats ADEME DPE détectés :</strong>
           <ul class="info-bullets" style="margin-top:4px;">
             ${l.geo.ademe_candidates
               .slice(0, 5)
               .map((c) => {
                 const yearPart = c.construction_year
                   ? `Année ${c.construction_year}`
                   : c.construction_period
                     ? `Période ${esc(c.construction_period)}`
                     : '';
                 const heatPart = [c.heating_mode, c.heating_energy].filter(Boolean).map(esc).join(' · ');
                 const gesPart = c.ges_letter ? `GES ${esc(c.ges_letter)}` : '';
                 const extraMeta = [yearPart, heatPart, gesPart].filter(Boolean).join(' · ');
                 const reasonsPart =
                   Array.isArray(c.match_reasons) && c.match_reasons.length
                     ? `<div style="font-size:11px;color:var(--ink-secondary);margin-top:2px;">Critères : ${c.match_reasons.map(esc).join(' · ')}</div>`
                     : '';
                 return `<li><span class="mono">${esc(c.address_ban)}</span> — ${fmtM2(c.surface_m2)} · DPE ${esc(c.dpe_letter)} (${c.conso_kwh ?? '?'} kWh)${
                   extraMeta ? ` · ${extraMeta}` : ''
                 } · concordance <strong>${c.match_score_pct} %</strong> ${
                   c.walk_minutes_nearest != null ? `· ~${c.walk_minutes_nearest.toFixed(0)} min de ${esc(c.nearest_station_name)}` : ''
                 }${reasonsPart}</li>`;
               })
               .join('')}
           </ul>
         </div>`
      : '';

    const eligibilityBadges = Array.isArray(l.eligibility_tags) && l.eligibility_tags.length
      ? l.eligibility_tags
          .map((t) => {
            const cls = /tva\s*5|brs|ptz/i.test(t) ? 'tag-ok' : 'tag-info';
            return `<span class="tag ${cls}">${esc(t)}</span>`;
          })
          .join('')
      : '';

    $('#listing-detail').innerHTML = `
      <div class="detail-header">
        <div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;margin-bottom:6px;">
            ${confidenceBadge(l.geo.confidence)}
            <span class="tag tag-neutral">${esc(propertyTypeLabel(l.property_type))}</span>
            <span class="tag ${l.is_valid_one_bedroom ? 'tag-ok' : 'tag-danger'}">${
              l.is_valid_one_bedroom
                ? l.bedrooms != null && l.bedrooms >= 2
                  ? `${l.bedrooms} chambres validé`
                  : '≥ 1 chambre validé'
                : 'Vérifier ≥ 1 chambre'
            }</span>
            ${l.dpe_letter ? `<span class="tag tag-neutral">DPE ${esc(l.dpe_letter)}${l.dpe_kwh ? ` (${l.dpe_kwh} kWh)` : ''}</span>` : ''}
            ${l.ges_letter ? `<span class="tag tag-neutral">GES ${esc(l.ges_letter)}</span>` : ''}
            ${l.delivery_date ? `<span class="tag tag-info">Livraison : ${esc(l.delivery_date)}</span>` : ''}
            ${l.construction_stage ? `<span class="tag tag-neutral">${esc(l.construction_stage)}</span>` : ''}
            ${eligibilityBadges}
            ${l.construction_year && !l.delivery_date ? `<span class="tag tag-neutral">Construit en ${esc(l.construction_year)}</span>` : ''}
            ${l.heating_type ? `<span class="tag tag-neutral">Chauffage : ${esc(l.heating_type)}</span>` : ''}
            ${l.property_condition ? conditionBadge(l.property_condition) : ''}
          </div>
          <h2>${esc(l.title)}</h2>
          <div style="font-size:13px;color:var(--ink-secondary);">
            ${esc(l.commune)} (${esc(l.postal_code)}) · <strong>${fmtEur(l.price)}</strong> (${fmtEur(Number(l.price) / Math.max(1, l.surface_m2))}/m²) · ${fmtM2(l.surface_m2)} · ${renderListingSources(l)}
          </div>
          <div style="font-size:12.5px;margin-top:4px;color:var(--ink-primary);font-weight:600;">${esc(l.score.verdict)}</div>
        </div>
        <div class="detail-actions">
          <div class="score-chip ${scoreClass(l.score.total)}" style="width:50px;height:50px;font-size:18px;">${l.score.total}</div>
          <button type="button" class="btn btn-primary btn-sm" id="btn-listing-dossier-pdf">Dossier LBP (PDF)</button>
          ${l.url ? `<button type="button" class="btn btn-secondary btn-sm" id="btn-listing-open-url">Ouvrir annonce ↗</button>` : ''}
          <button class="btn btn-danger btn-sm" id="btn-del-listing">Supprimer</button>
        </div>
      </div>

      ${renderListingLotsSection(l, listingsBudget())}

      ${
        needsAddressConfirm
          ? `<div class="resolve-box">
               <h4>Affiner la localisation (${esc(l.geo.confidence_label)})</h4>
               <div style="font-size:12px;color:var(--ink-secondary);">Dès que vous obtenez la rue exacte ou le numéro DPE (13 caractères) par téléphone, saisissez-le ici pour calculer le trajet piéton exact IGN et le risque PPRI :</div>
               <form class="resolve-form" id="resolve-address-form">
                 <input type="text" name="raw_address" placeholder="Rue exacte (ex : 14 rue Pasteur)" value="${esc(l.raw_address || '')}" />
                 <input type="text" name="dpe_number" placeholder="Ou n° DPE ADEME (13 car.)" value="${esc(l.dpe_number || '')}" />
                 <button type="submit" class="btn btn-primary btn-sm">Recalculer IGN + ADEME</button>
               </form>
               ${ademeHtml}
             </div>`
          : `<div style="margin-bottom:14px;font-size:12.5px;color:var(--accent-emerald);font-weight:600;">✓ ${esc(l.geo.resolved_address || '')} (${esc(l.geo.confidence_label)})</div>`
      }

      <div class="stat-grid-4">
        <div class="stat-box"><span>Accès transport</span><strong>${esc(walkText)}</strong></div>
        <div class="stat-box"><span>Positionnement DVF</span><strong>${esc(dvfText)}</strong></div>
        <div class="stat-box"><span>Mensualité crédit LBP${Number(plan?.monthly_brs_fee) > 0 ? ' + BRS' : ''}</span><strong>${plan ? fmtEur(Number(plan.monthly_credit_with_insurance) + Number(plan.monthly_brs_fee || 0)) + '/mois' : '—'}</strong></div>
        <div class="stat-box"><span>Coût mensuel global</span><strong>${plan ? fmtEur(plan.total_monthly_housing_cost) + '/mois' : '—'}</strong></div>
      </div>

      <div class="score-bars">
        ${[
          ['Transport', l.score.transit_score],
          ['Finance LBP', l.score.finance_score],
          ['Prix / DVF', l.score.dvf_score],
          ['Qualité', l.score.quality_score],
          ['Risques', l.score.risk_score],
        ]
          .map(
            ([label, val]) => `
            <div class="score-bar-card">
              <div class="score-bar-top"><span>${label}</span><strong>${val}</strong></div>
              <div class="mini-bar"><div style="width:${val}%"></div></div>
            </div>`
          )
          .join('')}
      </div>

      ${
        plan
          ? `<div class="detail-section">
               <h3>Plan de financement La Banque Postale &amp; Budget propriétaire réel</h3>
               <div class="stat-grid-4">
                 <div class="stat-box"><span>Crédit + assurance${Number(plan.monthly_brs_fee) > 0 ? ' + BRS' : ''}</span><strong>${fmtEur(Number(plan.monthly_credit_with_insurance) + Number(plan.monthly_brs_fee || 0))}/mois</strong></div>
                 <div class="stat-box"><span>Charges propriétaire</span><strong>${fmtEur(plan.total_owner_charges_monthly)}/mois</strong></div>
                 <div class="stat-box"><span>Total logement réel</span><strong>${fmtEur(plan.total_monthly_housing_cost)}/mois</strong></div>
                 <div class="stat-box"><span>HCSF / Effort réel</span><strong>${fmtPct(plan.debt_ratio_pct)} / ${fmtPct(plan.total_effort_ratio_pct)} ${plan.financeable ? '✓' : '⚠'}</strong></div>
                 <div class="stat-box"><span>Frais notaire</span><strong>${fmtEur(plan.notary_fees)}</strong></div>
                 <div class="stat-box"><span>Total emprunté</span><strong>${fmtEur(plan.total_borrowed)}</strong></div>
                 <div class="stat-box"><span>Reste à vivre réel</span><strong>${fmtEur(plan.reste_a_vivre)}/mois</strong></div>
                 <div class="stat-box"><span>Saut réel vs locataire</span><strong>${Number(plan.saut_de_charge) >= 0 ? '+' : ''}${fmtEur(plan.saut_de_charge)}/mois</strong></div>
               </div>
               <p style="font-size:12px;color:var(--ink-secondary);margin:6px 0 0;">
                 Détail charges proprio/mois : ${
                   Number(plan.monthly_brs_fee) > 0
                     ? `Redevance BRS <strong>${fmtEur(plan.monthly_brs_fee)}</strong>${plan.brs_fee_is_estimated ? ' (est. ~2 €/m²)' : ' (annonce)'} · `
                     : ''
                 }Copro <strong>${fmtEur(plan.monthly_copro_charges)}</strong>${plan.copro_is_estimated ? ' (est.)' : ' (annonce)'} · Taxe foncière <strong>${fmtEur(plan.monthly_property_tax)}</strong>${plan.tax_is_estimated ? ' (est.)' : ''} · MRH <strong>${fmtEur(plan.monthly_home_insurance)}</strong> · Entretien <strong>${fmtEur(plan.monthly_maintenance)}</strong>.
               </p>
               ${
                 plan.monthly_energy_cost != null
                   ? `<p style="font-size:12px;color:var(--ink-primary);margin:4px 0 0;">
                        ⚡ Facture énergétique DPE : <strong>~${fmtEur(plan.monthly_energy_cost)}/mois</strong>
                        ${
                          l.annual_energy_cost_min != null && l.annual_energy_cost_max != null
                            ? `(${fmtEur(l.annual_energy_cost_min)}–${fmtEur(l.annual_energy_cost_max)}/an)`
                            : ''
                        }
                        → Coût mensuel global <strong>énergie incluse : ${fmtEur(plan.total_monthly_with_energy)}/mois</strong>.
                      </p>`
                   : ''
               }
               <p style="font-size:12px;color:var(--ink-secondary);margin:4px 0 0;">
                 Garantie : <strong>${esc(plan.guarantee_label)}</strong> (${fmtEur(plan.guarantee_upfront)})${
                   Number(plan.broker_fees) > 0 ? ` · Honoraires courtier : <strong>${fmtEur(plan.broker_fees)}</strong> (inclus dans le TAEG)` : ''
                 } · TAEG estimé : <strong>${fmtPct(plan.taeg_pct, 2)}</strong>${
                   Number(plan.principal_taeg_pct) > 0 && Math.abs(Number(plan.principal_taeg_pct) - Number(plan.taeg_pct)) >= 0.05
                     ? ` (Prêt LBP seul : <strong>${fmtPct(plan.principal_taeg_pct, 2)}</strong>)`
                     : ''
                 } · Économie en délégation d’assurance : <strong>${fmtEur(plan.delegation_total_savings)}</strong> (${fmtEur(plan.delegation_monthly_savings)}/mois).
               </p>
               ${
                 plan.warnings && plan.warnings.length
                   ? `<ul class="plan-warnings-list">${plan.warnings.map((w) => `<li>${esc(w)}</li>`).join('')}</ul>`
                   : ''
               }
               <div id="listing-tax-box" class="tax-info-box loading">Chargement du taux officiel de taxe foncière (DGFiP)…</div>
             </div>`
          : `<div id="listing-tax-box" class="tax-info-box loading">Chargement du taux officiel de taxe foncière (DGFiP)…</div>`
      }

      <div class="detail-section">
        <div class="split-2col">
          <div>
            <h3>Points forts &amp; Vigilance</h3>
            <ul class="info-bullets">
              ${l.score.strengths.map((s) => `<li style="color:var(--accent-emerald)">✓ ${esc(s)}</li>`).join('')}
              ${l.score.warnings.map((w) => `<li style="color:var(--accent-amber)">⚠ ${esc(w)}</li>`).join('')}
            </ul>
            ${l.geo.georisques_summary ? `<p style="font-size:12px;color:var(--ink-secondary);"><strong>Géorisques :</strong> ${esc(l.geo.georisques_summary)}</p>` : ''}
          </div>
          <div>
            <h3>Questions à poser à l'agence / vendeur</h3>
            <ul class="info-bullets">
              ${l.score.phone_questions.map((q) => `<li>${esc(q)}</li>`).join('')}
            </ul>
          </div>
        </div>
      </div>

      <form class="detail-section" id="patch-listing-form">
        <h3>Suivi personnel, Type d'opération &amp; Charges réelles</h3>
        <div class="form-grid-3">
          <label class="field">
            <span>Type d'opération (frais notaire / PTZ)</span>
            <select name="property_type">
              <option value="ancien" ${l.property_type === 'ancien' ? 'selected' : ''}>Ancien (DMTO primo 5,81 %)</option>
              <option value="neuf_vefa" ${l.property_type === 'neuf_vefa' ? 'selected' : ''}>Neuf VEFA (+ PTZ 0 %)</option>
              <option value="neuf_tva55" ${l.property_type === 'neuf_tva55' ? 'selected' : ''}>Neuf TVA 5,5 % (quartier prioritaire)</option>
              <option value="neuf_brs" ${l.property_type === 'neuf_brs' ? 'selected' : ''}>Bail Réel Solidaire (BRS)</option>
            </select>
          </label>
          <label class="field">
            <span>Statut</span>
            <select name="status">
              <option value="nouveau" ${l.status === 'nouveau' ? 'selected' : ''}>Nouvelle</option>
              <option value="a_appeler" ${l.status === 'a_appeler' ? 'selected' : ''}>À appeler</option>
              <option value="visite" ${l.status === 'visite' ? 'selected' : ''}>Visitée</option>
              <option value="favori" ${l.status === 'favori' ? 'selected' : ''}>Favorite</option>
              <option value="ecarte" ${l.status === 'ecarte' ? 'selected' : ''}>Écartée</option>
            </select>
          </label>
          <label class="field">
            <span>Charges copro (€ / mois)</span>
            <input type="number" step="0.01" min="0" name="monthly_copro_charges" value="${esc(l.monthly_copro_charges ?? '')}" placeholder="Ex : 150.50" />
          </label>
          <label class="field">
            <span>Taxe foncière (€ / an)</span>
            <div class="tax-input-row">
              <input type="number" step="0.01" min="0" name="annual_property_tax" value="${esc(l.annual_property_tax ?? '')}" placeholder="Ex : 950.00" />
              <button type="button" class="btn btn-secondary btn-sm" id="btn-estimate-listing-tax" title="Estimer automatiquement via les taux officiels DGFiP de la commune">Estimer (DGFiP)</button>
            </div>
          </label>
          <label class="field">
            <span>Facture énergie DPE (€ / an min–max)</span>
            <div style="display:flex;gap:6px;">
              <input type="number" step="0.01" min="0" name="annual_energy_cost_min" value="${esc(l.annual_energy_cost_min ?? '')}" placeholder="Min (ex: 590)" style="flex:1;min-width:0;" />
              <input type="number" step="0.01" min="0" name="annual_energy_cost_max" value="${esc(l.annual_energy_cost_max ?? '')}" placeholder="Max (ex: 810)" style="flex:1;min-width:0;" />
            </div>
          </label>
          <label class="field">
            <span>Redevance BRS (€ / mois)</span>
            <input type="number" step="0.01" min="0" name="monthly_brs_fee" value="${esc(l.monthly_brs_fee ?? '')}" placeholder="Si BRS (ex : 65.00)" />
          </label>
          <label class="field">
            <span>État du bien (Performance énergétique)</span>
            <select name="property_condition">
              ${(() => {
                const cur = String(l.property_condition || '').trim();
                const presets = [
                  ['', 'Non renseigné'],
                  ['Rénovation nécessaire', '⚠ Rénovation nécessaire (malus)'],
                  ['Travaux à prévoir', '⚠ Travaux à prévoir (malus)'],
                  ['Mauvais état', '⚠ Mauvais état (malus)'],
                  ['À rafraîchir', 'À rafraîchir (malus léger)'],
                  ['État moyen', 'État moyen (malus léger)'],
                  ['Bon état', 'Bon état'],
                  ['Très bon état', 'Très bon état'],
                  ['Refait à neuf', 'Refait à neuf'],
                  ['Neuf', 'Neuf'],
                ];
                const hasCustom = cur && !presets.some(([val]) => val === cur);
                if (hasCustom) presets.splice(1, 0, [cur, cur]);
                return presets
                  .map(([val, lbl]) => `<option value="${esc(val)}" ${cur === val ? 'selected' : ''}>${esc(lbl)}</option>`)
                  .join('');
              })()}
            </select>
          </label>
          <label class="field">
            <span>Commune / Code postal</span>
            <div style="display:flex;gap:6px;">
              <input type="text" name="commune" value="${esc(l.commune)}" placeholder="Commune" style="flex:1;min-width:0;" />
              <input type="text" name="postal_code" value="${esc(l.postal_code)}" placeholder="93100" maxlength="5" style="width:74px;" />
            </div>
          </label>
        </div>
        <label class="field" style="margin-top:10px;">
          <span>Notes de visite / appel</span>
          <textarea name="user_notes" rows="3" placeholder="Exposition, calme, état chaudière, marge de négociation…">${esc(l.user_notes)}</textarea>
        </label>
        <div style="margin-top:10px;">
          <button type="submit" class="btn btn-primary btn-sm">Enregistrer &amp; Recalculer LBP</button>
        </div>
      </form>
    `;

    const currentListingId = l.id;
    fetchMunicipalTax(l.postal_code, l.commune, l.surface_m2, l.property_type)
      .then((taxInfo) => {
        if (state.selectedListingId !== currentListingId) return;
        const box = $('#listing-tax-box');
        if (!box) return;
        box.classList.remove('loading');
        box.innerHTML = renderTaxInfoHtml(taxInfo, { compact: false });
      })
      .catch(() => {
        if (state.selectedListingId !== currentListingId) return;
        const box = $('#listing-tax-box');
        if (box) {
          box.classList.remove('loading');
          box.textContent = 'Taux de taxe foncière indisponible pour cette commune.';
        }
      });

    const estTaxBtn = $('#btn-estimate-listing-tax');
    if (estTaxBtn) {
      estTaxBtn.addEventListener('click', async () => {
        const form = $('#patch-listing-form');
        const cp = form?.postal_code?.value?.trim() || l.postal_code;
        const com = form?.commune?.value?.trim() || l.commune;
        const pt = form?.property_type?.value || l.property_type;
        estTaxBtn.disabled = true;
        estTaxBtn.textContent = 'Calcul…';
        try {
          const taxInfo = await fetchMunicipalTax(cp, com, l.surface_m2, pt);
          if (form?.annual_property_tax) {
            form.annual_property_tax.value = String(taxInfo.estimated_annual_eur);
          }
          const box = $('#listing-tax-box');
          if (box) {
            box.classList.remove('loading');
            box.innerHTML = renderTaxInfoHtml(taxInfo, { compact: false });
          }
          toast(
            `Estimation DGFiP (${taxInfo.commune}, TFB ${fmtPct(taxInfo.taux_global_tfb_pct, 2)}) : ~${fmtEur(taxInfo.estimated_annual_eur)}/an. Cliquez sur « Enregistrer » pour valider.`,
            'ok'
          );
        } catch (err) {
          toast(`Impossible d'estimer la taxe foncière : ${err.message}`, 'error');
        } finally {
          estTaxBtn.disabled = false;
          estTaxBtn.textContent = 'Estimer (DGFiP)';
        }
      });
    }

    $('#btn-listing-dossier-pdf').addEventListener('click', () => {
      openDossierModal(
        `/api/listings/${encodeURIComponent(l.id)}/lbp-dossier`,
        `Dossier LBP — ${l.title}`
      );
    });

    const openListingBtn = $('#btn-listing-open-url');
    if (openListingBtn && l.url) {
      openListingBtn.addEventListener('click', () => openPortalUrl(l.url, "l'annonce"));
    }
    document.querySelectorAll('[data-open-source]').forEach((btn) =>
      btn.addEventListener('click', () =>
        openPortalUrl(btn.dataset.openSource, `l’annonce ${btn.dataset.sourceLabel || ''}`.trim())
      )
    );

    $('#btn-del-listing').addEventListener('click', async () => {
      if (!confirm('Supprimer définitivement cette annonce ?')) return;
      try {
        await api(`/api/listings/${encodeURIComponent(l.id)}`, { method: 'DELETE' });
        toast('Annonce supprimée', 'ok');
        state.selectedListingId = null;
        await loadBootstrap();
      } catch (err) {
        toast(`Suppression impossible : ${err.message}`, 'error');
      }
    });

    const resolveForm = $('#resolve-address-form');
    if (resolveForm) {
      resolveForm.addEventListener('submit', async (e) => {
        e.preventDefault();
        const fd = new FormData(resolveForm);
        const btn = resolveForm.querySelector('button');
        btn.disabled = true;
        btn.textContent = 'Résolution…';
        try {
          await api(`/api/listings/${encodeURIComponent(l.id)}/resolve-address`, {
            method: 'POST',
            body: JSON.stringify({
              raw_address: fd.get('raw_address') || null,
              dpe_number: fd.get('dpe_number') || null,
            }),
          });
          toast('Localisation & trajet IGN mis à jour !', 'ok');
          await loadBootstrap();
        } catch (err) {
          toast(err.message, 'error');
        } finally {
          if (btn) {
            btn.disabled = false;
            btn.textContent = 'Recalculer IGN + ADEME';
          }
        }
      });
    }

    $('#patch-listing-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const copro = String(fd.get('monthly_copro_charges') || '').trim();
      const tax = String(fd.get('annual_property_tax') || '').trim();
      const brsFee = String(fd.get('monthly_brs_fee') || '').trim();
      const enMin = String(fd.get('annual_energy_cost_min') || '').trim();
      const enMax = String(fd.get('annual_energy_cost_max') || '').trim();
      const propCond = String(fd.get('property_condition') || '').trim();
      try {
        await api(`/api/listings/${encodeURIComponent(l.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            property_type: fd.get('property_type'),
            property_condition: propCond || null,
            status: fd.get('status'),
            user_notes: fd.get('user_notes'),
            monthly_copro_charges: copro ? decStr(copro) : null,
            annual_property_tax: tax ? decStr(tax) : null,
            monthly_brs_fee: brsFee ? decStr(brsFee) : null,
            annual_energy_cost_min: enMin ? decStr(enMin) : null,
            annual_energy_cost_max: enMax ? decStr(enMax) : null,
            commune: fd.get('commune') || null,
            postal_code: fd.get('postal_code') || null,
          }),
        });
        toast('Annonce mise à jour et plan LBP recalculé !', 'ok');
        await loadBootstrap();
      } catch (err) {
        toast(`Enregistrement impossible : ${err.message}`, 'error');
      }
    });
  }

  /* ==================== VUE 4 : CRÉDIT LBP ==================== */
  function updateOwnerChargesPreview() {
    const box = $('#owner-charges-summary');
    const form = $('#profile-form');
    if (!box || !form) return;
    const income = Number(form.monthly_net_before_tax?.value || 0);
    const incomeTax = Math.max(0, Number(form.monthly_income_tax?.value || 0));
    const existingDebt = Number(form.existing_monthly_debt?.value || 0);
    const rent = Number(form.current_rent?.value || 0);
    const tenantIns = Number(form.current_tenant_insurance_monthly?.value || 0);
    const tf = Number(form.owner_property_tax_monthly?.value || 0);
    const copro = Number(form.owner_copro_charges_monthly?.value || 0);
    const mrh = Number(form.owner_home_insurance_monthly?.value || 0);
    const maint = Number(form.owner_maintenance_monthly?.value || 0);
    const includeCap = Boolean(form.include_owner_charges_in_capacity?.checked);
    const customBudget = Number(form.max_total_housing_budget_monthly?.value || 0);

    const ancienCharges = tf + copro + mrh + maint;
    const neufCharges = tf + copro * 0.75 + mrh + maint * 0.5;
    const tenantTotal = rent + tenantIns;
    const hcsfRatio = Number(state.data?.baremes?.hcsf_max_debt_ratio ?? 0.35);
    const household = Math.max(1, Number(form.household_size?.value || 1));
    const minRav =
      Number(state.data?.baremes?.min_reste_a_vivre_1p ?? 950) +
      Number(state.data?.baremes?.min_reste_a_vivre_extra_person ?? 400) * Math.max(0, household - 1);
    const hcsfNet = Math.max(0, income * hcsfRatio - existingDebt);
    const ravLimit = Math.max(0, income - incomeTax - existingDebt - ancienCharges - minRav);
    const bankCap = Math.min(hcsfNet, ravLimit);
    const targetTotal = customBudget > 0 ? customBudget : (includeCap ? hcsfNet : bankCap + ancienCharges);
    const maxCreditAncien = Math.max(0, Math.min(bankCap, targetTotal - ancienCharges));

    box.innerHTML = `
      <div>
        <strong>Charges propriétaire anticipées :</strong>
        <strong>${fmtEur(ancienCharges)}/mois</strong> en Ancien
        (<strong>${fmtEur(neufCharges)}/mois</strong> en Neuf RE2020) ·
        Coût locataire actuel : <strong>${fmtEur(tenantTotal)}/mois</strong>.
      </div>
      <div style="margin-top:3px;color:var(--ink-secondary);">
        Plafond bancaire HCSF (${fmtPct(hcsfRatio * 100, 0)}${existingDebt > 0 ? ` hors ${fmtEur(existingDebt)}/mois de crédits` : ''}) : <strong>${fmtEur(hcsfNet)}/mois</strong> →
        ${
          customBudget > 0
            ? `Avec votre plafond tout compris de <strong>${fmtEur(customBudget)}/mois</strong>, votre mensualité crédit max en Ancien est calibrée à <strong>${fmtEur(maxCreditAncien)}/mois</strong>.`
            : includeCap
              ? `En mode prudent (${fmtPct(hcsfRatio * 100, 0)} tout compris), votre mensualité crédit max en Ancien est calibrée à <strong>${fmtEur(maxCreditAncien)}/mois</strong> afin d'absorber vos ${fmtEur(ancienCharges)}/mois de charges propriétaire.`
              : `Mode bancaire HCSF pur : crédit jusqu'à <strong>${fmtEur(hcsfNet)}/mois</strong>, soit <strong>${fmtEur(hcsfNet + ancienCharges)}/mois</strong> tout compris en Ancien.`
        }
      </div>
    `;
  }

  function isEditingForm(formSelector) {
    const form = $(formSelector);
    if (!form) return false;
    return Boolean(document.activeElement && form.contains(document.activeElement));
  }

  /**
   * Champs du profil qu'une information recueillie dans la feuille de route peut remplacer, et comment y afficher
   * la valeur reçue. Mêmes champs que `apply_to_profile` côté serveur, qui les impose de toute façon.
   */
  const LOCKABLE_PROFILE_FIELDS = {
    lbp_nominal_rate_pct: (el, p) => { el.value = Number(p.lbp_nominal_rate_pct); },
    insurance_rate_pct: (el, p) => { el.value = Number(p.insurance_rate_pct); },
    delegation_insurance_rate_pct: (el, p) => { el.value = Number(p.delegation_insurance_rate_pct); },
    lbp_dossier_fees: (el, p) => { el.value = Number(p.lbp_dossier_fees); },
    lbp_dossier_fees_negotiated: (el, p) => { el.checked = Boolean(p.lbp_dossier_fees_negotiated); },
    guarantee_type: (el, p) => { el.value = p.guarantee_type; },
    guarantee_fees_eur: (el, p) => { el.value = Number(p.guarantee_fees_eur || 0); },
    guarantee_fees_negotiated: (el, p) => { el.checked = Boolean(p.guarantee_fees_negotiated); },
    private_sector_action_logement: (el, p) => { el.checked = Boolean(p.private_sector_action_logement); },
    broker_fees_eur: (el, p) => { el.value = Number(p.broker_fees_eur || 0); },
    broker_fees_negotiated: (el, p) => { el.checked = Boolean(p.broker_fees_negotiated); },
  };

  /**
   * Verrouille les champs du profil remplacés par une réponse notée dans la feuille de route : valeur reçue, lecture
   * seule (case et liste désactivées), mention « Reçu » avec l'information et l'étape d'origine. Les autres champs
   * restent vos hypothèses, modifiables.
   */
  function applyProfileLocks(form, locks, profile) {
    if (!form) return;
    const byField = new Map(locks.map((l) => [l.field, l.fact]));
    // Modèle recalculé sur les données à jour (après un import, celui de la feuille de route affichée est ancien)
    const model = window.MaxenceRoadmap ? buildRoadmapModel() : null;
    const items = model && model.collected ? model.collected.groups.flatMap((g) => g.items) : [];
    for (const [name, setValue] of Object.entries(LOCKABLE_PROFILE_FIELDS)) {
      const el = form.elements[name];
      if (!el) continue;
      const label = el.closest('label');
      const noteId = `profile-lock-${name}`;
      let note = document.getElementById(noteId);
      const fact = byField.get(name);
      const toggle = el.type === 'checkbox' || el.tagName === 'SELECT';
      if (!fact) {
        if (toggle) el.disabled = false;
        else el.readOnly = false;
        el.removeAttribute('data-collected');
        if (note) note.remove();
        label?.classList.remove('is-collected');
        continue;
      }
      setValue(el, profile);
      if (toggle) el.disabled = true;
      else el.readOnly = true;
      el.setAttribute('data-collected', fact);
      label?.classList.add('is-collected');
      const item = items.find((it) => it.id === fact);
      const step = item && item.steps[0];
      const relay = name === 'insurance_rate_pct' && fact === 'delegation-rate' ? 'Délégation acceptée par écrit, elle remplace l’assurance groupe. ' : '';
      const text = item
        ? `${relay}${item.label} : ${item.display}, noté dans la feuille de route${step ? ` (étape « ${step.title} »)` : ''}. Modifiable seulement là-bas.`
        : 'Repris de la feuille de route : modifiable seulement là-bas.';
      if (!note) {
        note = document.createElement('small');
        note.id = noteId;
        note.className = 'collected-lock-note';
        // Case à cocher : la mention va dans le texte de la case ; sinon, sous le champ
        const host = el.type === 'checkbox' ? label?.querySelector('span') || label : label;
        (host || el.parentElement).appendChild(note);
      }
      // Dans l'étiquette du champ : lue avec son nom, comme les autres précisions du formulaire
      note.innerHTML = `<span class="collected-badge">Reçu</span> ${esc(text)}`;
    }
  }

  /** Panneau « Informations recueillies dans la feuille de route » de l'onglet Crédit (lecture seule). */
  function renderCollectedPanel() {
    const box = $('#finance-collected-root');
    if (!box) return;
    if (!window.MaxenceRoadmap) {
      box.innerHTML = '';
      return;
    }
    const model = buildRoadmapModel();
    if (!model) return;
    state.roadmapModel = model;
    box.innerHTML = window.MaxenceRoadmap.renderCollectedPanelHtml(model, { openGroups: state.collectedOpen });
  }

  function bindCollectedEvents() {
    const box = $('#finance-collected-root');
    if (box && !box.dataset.bound) {
      box.dataset.bound = '1';
      box.addEventListener(
        'toggle',
        (ev) => {
          const d = ev.target;
          if (d.dataset && d.dataset.cfGroup) state.collectedOpen.set(d.dataset.cfGroup, d.open);
        },
        true
      );
      box.addEventListener('click', (ev) => {
        const go = ev.target.closest('[data-rm-goto]');
        if (go) goToRoadmapStep(go.dataset.rmGoto, go.dataset.rmGotoFact || null);
      });
    }
    const vefaRoot = $('#vefa-root');
    if (vefaRoot && !vefaRoot.dataset.collectedBound) {
      vefaRoot.dataset.collectedBound = '1';
      vefaRoot.addEventListener('click', (ev) => {
        const go = ev.target.closest('[data-rm-goto-fact]');
        if (!go) return;
        const factId = go.dataset.rmGotoFact;
        const stepId = stepOfFact(factId);
        if (stepId) goToRoadmapStep(stepId, factId);
        else toast('L’étape de cette information est masquée avec vos réglages actuels (piste de la feuille de route).', 'info');
      });
    }
  }

  function renderFinance({ preserveForms = false } = {}) {
    const d = state.data;
    if (!d) return;
    const p = d.profile;
    renderFinanceBroker();
    const form = $('#profile-form');
    if (!preserveForms || !isEditingForm('#profile-form')) {
      form.display_name.value = p.display_name;
      form.contact_phone.value = p.contact_phone || '';
      form.contact_email.value = p.contact_email || '';
      form.monthly_net_before_tax.value = Number(p.monthly_net_before_tax);
      form.monthly_income_tax.value = Number(p.monthly_income_tax ?? 0);
      form.total_savings.value = Number(p.total_savings);
      form.safety_cushion.value = Number(p.safety_cushion);
      form.existing_monthly_debt.value = Number(p.existing_monthly_debt);
      form.current_rent.value = Number(p.current_rent);
      form.current_tenant_insurance_monthly.value = Number(p.current_tenant_insurance_monthly ?? 18);
      form.owner_property_tax_monthly.value = Number(p.owner_property_tax_monthly ?? 90);
      form.owner_copro_charges_monthly.value = Number(p.owner_copro_charges_monthly ?? 150);
      form.owner_home_insurance_monthly.value = Number(p.owner_home_insurance_monthly ?? 32);
      form.owner_maintenance_monthly.value = Number(p.owner_maintenance_monthly ?? 75);
      form.max_total_housing_budget_monthly.value =
        p.max_total_housing_budget_monthly != null ? Number(p.max_total_housing_budget_monthly) : '';
      form.include_owner_charges_in_capacity.checked = Boolean(p.include_owner_charges_in_capacity ?? true);
      form.age_bracket.value = p.age_bracket;
      form.household_size.value = String(p.household_size);
      form.household_composition.value = p.household_composition || 'standard';
      form.rfr_n_minus_2.value = p.rfr_n_minus_2 != null ? Number(p.rfr_n_minus_2) : '';
      renderResourceCaps();
      form.private_sector_action_logement.checked = Boolean(p.private_sector_action_logement);
      form.is_first_time_buyer.checked = Boolean(p.is_first_time_buyer);
      form.target_duration_years.value = String(p.target_duration_years);
      form.lbp_nominal_rate_pct.value = Number(p.lbp_nominal_rate_pct);
      form.insurance_rate_pct.value = Number(p.insurance_rate_pct);
      form.delegation_insurance_rate_pct.value = Number(p.delegation_insurance_rate_pct);
      form.lbp_dossier_fees.value = Number(p.lbp_dossier_fees);
      form.lbp_dossier_fees_negotiated.checked = Boolean(p.lbp_dossier_fees_negotiated);
      form.use_broker.checked = Boolean(p.use_broker);
      form.broker_fees_eur.value = Number(p.broker_fees_eur || 0);
      form.broker_fees_negotiated.checked = Boolean(p.broker_fees_negotiated);
      form.guarantee_type.value = p.guarantee_type;
      form.guarantee_fees_eur.value = Number(p.guarantee_fees_eur || 0);
      form.guarantee_fees_negotiated.checked = Boolean(p.guarantee_fees_negotiated);
      form.max_walk_minutes.value = p.max_walk_minutes;
      form.walking_speed_kmh.value = p.walking_speed_kmh;
      form.min_surface_m2.value = p.min_surface_m2;
      updateOwnerChargesPreview();
    }

    applyProfileLocks(form, d.profile_locks || [], p);
    renderCollectedPanel();

    const sel = $('#amort-envelope-select');
    sel.innerHTML = d.envelopes
      .map((e) => `<option value="${esc(e.kind)}" ${e.kind === state.selectedEnvelopeKind ? 'selected' : ''}>${esc(e.title)}</option>`)
      .join('');
    renderAmortizationChart();
    renderChecklist();
  }

  function renderAmortizationChart() {
    if (!state.data) return;
    const env =
      state.data.envelopes.find((e) => e.kind === state.selectedEnvelopeKind) ||
      state.data.envelopes[0];
    if (!env) return;

    const pts = env.yearly_amortization || [];
    if (pts.length > 1) {
      const w = 480;
      const h = 170;
      const padL = 48;
      const padR = 14;
      const padT = 14;
      const padB = 26;
      const maxVal = Math.max(
        1,
        ...pts.map((p) => Number(p.remaining_principal)),
        ...pts.map((p) => Number(p.cumulative_principal_paid)),
        ...pts.map((p) => Number(p.cumulative_interest))
      );
      const x = (i) => padL + (i / (pts.length - 1)) * (w - padL - padR);
      const y = (v) => padT + (1 - v / maxVal) * (h - padT - padB);

      const crdPath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${x(i).toFixed(1)} ${y(Number(p.remaining_principal)).toFixed(1)}`).join(' ');
      const intPath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'} ${x(i).toFixed(1)} ${y(Number(p.cumulative_interest)).toFixed(1)}`).join(' ');

      $('#amort-chart-box').innerHTML = `
        <svg viewBox="0 0 ${w} ${h}" style="width:100%;height:auto;display:block;">
          <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${h - padB}" stroke="var(--chart-axis)" />
          <line x1="${padL}" y1="${h - padB}" x2="${w - padR}" y2="${h - padB}" stroke="var(--chart-axis)" />
          <path d="${crdPath}" fill="none" stroke="var(--chart-crd)" stroke-width="2.4" />
          <path d="${intPath}" fill="none" stroke="var(--chart-int)" stroke-width="2" stroke-dasharray="4 3" />
          <text x="${padL}" y="${h - 8}" font-size="10" fill="var(--chart-label)">An 1</text>
          <text x="${w - padR - 28}" y="${h - 8}" font-size="10" fill="var(--chart-label)">An ${pts[pts.length - 1].year}</text>
          <text x="4" y="${padT + 8}" font-size="9.5" fill="var(--chart-label)" font-family="JetBrains Mono">${Math.round(maxVal / 1000)} k€</text>
        </svg>
        <div style="display:flex;gap:14px;font-size:11.5px;color:var(--ink-secondary);margin-top:4px;">
          <span><strong style="color:var(--chart-crd)">━━</strong> Capital restant dû</span>
          <span><strong style="color:var(--chart-int)">┄┄</strong> Intérêts cumulés (${fmtEur(env.total_credit_cost)} coût total)</span>
        </div>
      `;
    } else {
      $('#amort-chart-box').innerHTML = `<div style="font-size:12px;color:var(--ink-muted);padding:12px 0;">Aucun tableau d'amortissement disponible pour cette enveloppe (montant empruntable nul ou inéligible).</div>`;
    }

    $('#amort-steps-table').innerHTML = `
      <table class="compact-table">
        <thead><tr><th>Paliers (mois)</th><th class="num">Prêt LBP</th><th class="num">PTZ 0 %</th><th class="num">Act. Log.</th><th class="num">Total/mois</th></tr></thead>
        <tbody>
          ${env.steps
            .map(
              (s) => `
              <tr>
                <td class="mono">M${s.from_month}–M${s.to_month}</td>
                <td class="num">${fmtEur(s.principal_loan_payment)}</td>
                <td class="num">${fmtEur(s.ptz_payment)}</td>
                <td class="num">${fmtEur(s.action_logement_payment)}</td>
                <td class="num"><strong>${fmtEur(s.total_monthly_outflow)}</strong></td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>
    `;

    $('#amort-advisor-notes').innerHTML = env.advisor_notes
      .map((n) => `<div class="advisor-note">${esc(n)}</div>`)
      .join('');
  }

  function renderChecklist() {
    const items = state.data.checklist || [];
    const done = items.filter((i) => i.completed).length;
    $('#checklist-progress-text').textContent = `${done} / ${items.length} pièces prêtes`;
    $('#checklist-progress-fill').style.width = `${items.length ? (done / items.length) * 100 : 0}%`;

    $('#checklist-container').innerHTML = items
      .map(
        (item) => `
        <div class="check-row ${item.completed ? 'done' : ''}">
          <input type="checkbox" data-check-id="${esc(item.id)}" aria-label="${esc(item.label)}" ${item.completed ? 'checked' : ''} />
          <div class="check-body">
            <div style="display:flex;justify-content:space-between;gap:8px;">
              <span class="check-label">${esc(item.label)}</span>
              <span class="tag tag-neutral">${esc(item.stage)}</span>
            </div>
            <div class="check-details">${esc(item.details)}</div>
          </div>
        </div>`
      )
      .join('');

    $$('[data-check-id]').forEach((cb) => {
      cb.addEventListener('change', async () => {
        const id = cb.dataset.checkId;
        const item = items.find((i) => i.id === id);
        const nextChecked = cb.checked;
        try {
          await api(`/api/checklist/${encodeURIComponent(id)}`, {
            method: 'PATCH',
            body: JSON.stringify({ completed: nextChecked, note: item ? item.note : '' }),
          });
          await loadBootstrap({ preserveForms: true });
        } catch (err) {
          cb.checked = !nextChecked;
          toast(`Checklist : ${err.message}`, 'error');
        }
      });
    });
  }

  /* ==================== VUE 6 : BARÈMES & BACKUP ==================== */
  function renderBaremesForm({ preserveForms = false } = {}) {
    if (!state.data || (preserveForms && isEditingForm('#baremes-form'))) return;
    const b = state.data.baremes;
    const f = $('#baremes-form');
    f.dmto_ancien_primo_pct.value = Number(b.dmto_ancien_primo_pct);
    f.dmto_ancien_standard_pct.value = Number(b.dmto_ancien_standard_pct);
    f.usury_20y_plus_pct.value = Number(b.usury_20y_plus_pct);
    f.usury_10_to_20y_pct.value = Number(b.usury_10_to_20y_pct);
    f.brs_rfr_cap_1p.value = Number(b.brs_rfr_cap_1p);
    f.brs_rfr_cap_2p.value = Number(b.brs_rfr_cap_2p);
    f.action_logement_max_eur.value = Number(b.action_logement_max_eur);
    f.min_reste_a_vivre_1p.value = Number(b.min_reste_a_vivre_1p);
    if (b.credit_logement_fmg_rate_pct != null) f.credit_logement_fmg_rate_pct.value = Number(b.credit_logement_fmg_rate_pct);
    if (b.credit_logement_fmg_fixed_eur != null) f.credit_logement_fmg_fixed_eur.value = Number(b.credit_logement_fmg_fixed_eur);
    if (b.credit_logement_refund_rate_pct != null) f.credit_logement_refund_rate_pct.value = Number(b.credit_logement_refund_rate_pct);
    if (b.credit_logement_classic_commission_cap_eur != null) f.credit_logement_classic_commission_cap_eur.value = Number(b.credit_logement_classic_commission_cap_eur);
    if (b.credit_logement_classic_commission_fixed_eur != null) f.credit_logement_classic_commission_fixed_eur.value = Number(b.credit_logement_classic_commission_fixed_eur);
    if (b.credit_logement_classic_commission_rate_pct != null) f.credit_logement_classic_commission_rate_pct.value = Number(b.credit_logement_classic_commission_rate_pct);
    if (b.credit_logement_initio_commission_fixed_eur != null) f.credit_logement_initio_commission_fixed_eur.value = Number(b.credit_logement_initio_commission_fixed_eur);
    if (b.credit_logement_initio_commission_rate_pct != null) f.credit_logement_initio_commission_rate_pct.value = Number(b.credit_logement_initio_commission_rate_pct);
    if (b.lbp_dossier_fee_pct != null) f.lbp_dossier_fee_pct.value = Number(b.lbp_dossier_fee_pct);
    if (b.lbp_dossier_fee_min_eur != null) f.lbp_dossier_fee_min_eur.value = Number(b.lbp_dossier_fee_min_eur);
    if (b.broker_fee_pct != null) f.broker_fee_pct.value = Number(b.broker_fee_pct);
    if (b.broker_fee_min_eur != null) f.broker_fee_min_eur.value = Number(b.broker_fee_min_eur);
    if (b.broker_fee_max_eur != null) f.broker_fee_max_eur.value = Number(b.broker_fee_max_eur);
    const hint = $('#broker-fee-rule-hint');
    if (hint && b.broker_fee_pct != null) {
      hint.textContent = `Sinon, estimation des barèmes : ${fmtNum(b.broker_fee_pct, 2)} % du montant total emprunté, minimum ${fmtNum(b.broker_fee_min_eur, 0)} €, maximum ${fmtNum(b.broker_fee_max_eur, 0)} €`;
    }
  }

  /**
   * Plafonds de ressources des aides pour votre foyer (lus dans les barèmes par le serveur), face au revenu fiscal de
   * référence : celui enregistré, ou celui en cours de saisie (`rfrTyped`).
   */
  function renderResourceCaps(rfrTyped) {
    const box = $('#resource-caps');
    const body = $('#resource-caps-body');
    const live = $('#resource-caps-status');
    if (!box || !body || !live || !state.data || !window.MaxenceRoadmap) return;
    const d = state.data;
    const caps = d.resource_caps;
    const rows = window.MaxenceRoadmap.resourceCapRows(caps, d.profile, rfrTyped);
    if (!rows.length) {
      box.classList.add('hidden');
      return;
    }
    box.classList.remove('hidden');
    const n = Number(caps.household_size) || 1;
    const status = { under: 'Sous le plafond', over: 'Au-dessus', unknown: 'À vérifier' };
    // Vous êtes déjà dans l'onglet Crédit, rubrique 3 : le revenu à renseigner est juste au-dessus du tableau
    const situation = (r) =>
      r.status === 'unknown'
        ? 'Renseignez le revenu fiscal de référence ci-dessus pour le comparer à ce plafond.'
        : capitalize(r.verdict.replace(/^[^:]+ : /, ''));
    body.innerHTML = `
      <h3 class="resource-caps-title" id="resource-caps-title">Vos plafonds de ressources (foyer de ${n} personne${n > 1 ? 's' : ''}, zone A)</h3>
      <p>Chaque aide ci-dessous n'est accessible que si le revenu fiscal de référence de votre foyer ne dépasse pas un plafond. Ce plafond dépend du nombre de personnes qui vivront dans le logement (rubrique 1) ; l'application le lit dans l'onglet Barèmes, mis à jour à chaque nouvelle année. La comparaison suit le revenu que vous tapez ci-dessus, avant même d'enregistrer.</p>
      <table class="compact-table">
        <thead><tr><th scope="col">Aide</th><th scope="col" class="num">Plafond pour votre foyer</th><th scope="col">Votre situation</th></tr></thead>
        <tbody>
          ${rows
            .map(
              (r) => `<tr>
                <th scope="row">${esc(r.label)}</th>
                <td class="num">${fmtEur(r.cap)}</td>
                <td class="resource-caps-status"><strong>${esc(status[r.status])}</strong><small>${esc(situation(r))} ${esc(r.note)}</small></td>
              </tr>`
            )
            .join('')}
        </tbody>
      </table>`;
    // Lecteur d'écran : un résumé court, annoncé pendant la frappe seulement quand une situation change
    const short = { ptz: 'PTZ', brs: 'BRS', tva55: 'TVA à 5,5 %', al: 'Action Logement' };
    const summary = rows.every((r) => r.status === 'unknown')
      ? ''
      : `Vos plafonds de ressources. ${rows.map((r) => `${short[r.id] || r.label} : ${status[r.status].toLocaleLowerCase('fr-FR')}`).join(' ; ')}.`;
    if (rfrTyped === undefined) {
      live.textContent = '';
      live.dataset.summary = summary;
    } else if (live.dataset.summary !== summary) {
      live.dataset.summary = summary;
      live.textContent = summary;
    }
    // Aides réglées dans les barèmes, rappelées à côté des cases qui les ouvrent
    const b = d.baremes || {};
    const alHint = $('#al-loan-hint');
    if (alHint && b.action_logement_max_eur != null) {
      alHint.textContent = `Ouvre le droit au Prêt Accession Action Logement : jusqu'à ${fmtEur(b.action_logement_max_eur)} à ${fmtNum(b.action_logement_rate_pct, 2)}\u00a0% (hors assurance) pour le neuf, un PSLA, un BRS ou une vente HLM, sous plafond de ressources (tableau ci-dessous)`;
    }
    const primoHint = $('#primo-hint');
    if (primoHint && b.dmto_ancien_primo_pct != null && b.dmto_ancien_standard_pct != null) {
      primoHint.textContent = `Dans l'ancien, droits de mutation à ${fmtPct(b.dmto_ancien_primo_pct, 2)} au lieu de ${fmtPct(b.dmto_ancien_standard_pct, 2)} ; ouvre aussi l'accès au PTZ dans le neuf. Action Logement demande plus : un premier achat de résidence principale, ou aucune propriété au cours des 10 dernières années`;
    }
  }

  function capitalize(text) {
    const t = String(text || '');
    return t.charAt(0).toLocaleUpperCase('fr-FR') + t.slice(1);
  }

  function triggerBackupDownload() {
    const a = document.createElement('a');
    a.href = '/api/backup/export';
    a.download = `maxence-immo-backup-${new Date().toISOString().slice(0, 10)}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    toast('Sauvegarde JSON exportée ! Conservez ce fichier en lieu sûr.', 'ok');
  }

  async function seedDemoListing() {
    try {
      const res = await api('/api/listings/ingest', {
        method: 'POST',
        body: JSON.stringify({
          title: 'T2 lumineux 42 m² avec balcon — Secteur Val de Fontenay',
          url: 'https://exemple.maxence-immo.local/val-de-fontenay-t2',
          source_portal: 'Démo Est Parisien',
          property_type: 'ancien',
          price: '218000',
          surface_m2: 42.0,
          rooms: 2,
          bedrooms: 1,
          commune: 'Fontenay-sous-Bois',
          postal_code: '94120',
          raw_address: '12 Avenue du Val de Fontenay',
          dpe_letter: 'D',
          dpe_kwh: 205,
          ges_letter: 'C',
          ges_kg: 18,
          has_balcony_or_terrace: true,
          monthly_copro_charges: '155',
          annual_property_tax: '980',
          description: 'Appartement 2 pièces avec 1 chambre séparée, séjour lumineux et balcon, proche RER A Val de Fontenay.',
        }),
      });
      state.selectedListingId = res.listing.id;
      toast(`Exemple analysé : score ${res.listing.score.total}/100 !`, 'ok');
      await loadBootstrap();
      switchView('listings');
    } catch (err) {
      toast(err.message, 'error');
    }
  }

  /* ==================== EXTENSION WEB CHROME (TÉLÉCHARGEMENT & MAJ FACILE) ==================== */
  function renderExtensionStatus(st) {
    if (!st) return;
    state.extStatus = st;
    const dirEl = $('#ext-install-dir');
    if (dirEl) dirEl.textContent = st.installed_dir || '—';

    const badge = $('#ext-status-badge');
    const sub = $('#ext-status-sub');
    if (badge) {
      if (st.remote_update_available && st.latest_remote_version) {
        badge.className = 'tag tag-warn';
        badge.textContent = `MAJ v${st.latest_remote_version} disponible (locale : v${st.installed_version})`;
      } else if (st.installed_exists) {
        badge.className = 'tag tag-ok';
        badge.textContent = `Synchronisée · v${st.installed_version}`;
      } else {
        badge.className = 'tag tag-info';
        badge.textContent = `Prête à installer · v${st.embedded_version}`;
      }
    }
    if (sub && st.latest_remote_version && st.remote_update_available) {
      sub.textContent = `Une version plus récente (v${st.latest_remote_version}) est disponible sur GitHub. Cliquez sur « Mettre à jour / Synchroniser le dossier » pour l'installer sur place sans changer de dossier.`;
    }
  }

  async function loadExtensionStatus(checkRemote = false) {
    try {
      const st = await api(`/api/extension/status${checkRemote ? '?check_remote=true' : ''}`);
      renderExtensionStatus(st);
    } catch (_) {}
  }

  async function syncExtensionFolder(source = 'auto') {
    const btns = [$('#btn-sync-extension'), $('#btn-sync-extension-top')].filter(Boolean);
    btns.forEach((b) => {
      b.disabled = true;
      b.dataset.prevText = b.textContent;
      b.textContent = 'Synchronisation…';
    });
    try {
      const res = await api('/api/extension/sync', {
        method: 'POST',
        body: JSON.stringify({ source }),
      });
      if (res && res.status) renderExtensionStatus(res.status);
      const fb = $('#ext-sync-feedback');
      if (fb) {
        fb.classList.remove('hidden');
        fb.innerHTML = `<strong>✓ ${esc(res.message)}</strong>`;
      }
      toast(res.message || 'Extension synchronisée !', 'ok');
    } catch (err) {
      toast(`Synchronisation extension : ${err.message}`, 'error');
    } finally {
      btns.forEach((b) => {
        b.disabled = false;
        b.textContent = b.dataset.prevText || 'Mettre à jour / Synchroniser le dossier';
      });
    }
  }

  async function openExtensionFolder() {
    try {
      const res = await api('/api/extension/open-folder', { method: 'POST' });
      if (res && res.opened) {
        toast('Dossier Extension Web Chrome ouvert dans l’Explorateur !', 'ok');
      } else if (res && res.path) {
        await copyToClipboard(res.path, 'Chemin du dossier extension copié !');
      }
    } catch (err) {
      toast(`Ouverture du dossier impossible : ${err.message}`, 'error');
    }
  }

  async function downloadExtensionZip() {
    try {
      const resp = await fetch('/api/extension/download.zip');
      if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
      const blob = await resp.blob();
      const ver =
        (state.extStatus && state.extStatus.installed_version) ||
        (state.data && state.data.version) ||
        'latest';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `maxence-immo-chrome-extension-v${ver}.zip`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1200);
      toast(`Archive Extension Web Chrome (v${ver}) téléchargée !`, 'ok');
    } catch (err) {
      toast(`Téléchargement impossible : ${err.message}`, 'error');
    }
  }

  /* ==================== COLLECTE ASSISTÉE (CONTRÔLEUR UI) ==================== */
  function renderCrawlBanner(job) {
    const banner = $('#crawl-live-banner');
    if (!banner || !job) return;
    state.activeCrawl = job;
    banner.classList.remove('hidden', 'captcha', 'done');

    const statusTag = $('#crawl-status-tag');
    const titleEl = $('#crawl-live-title');
    const countsEl = $('#crawl-live-counts');
    const actionEl = $('#crawl-live-action');
    const fillEl = $('#crawl-progress-fill');
    const btnResume = $('#btn-crawl-resume');
    const btnPause = $('#btn-crawl-pause');
    const btnStop = $('#btn-crawl-stop');
    const btnView = $('#btn-crawl-view-listings');

    const isCaptcha = job.status === 'paused_captcha';
    const isPaused = job.status === 'paused' || isCaptcha;
    const isDone = job.status === 'completed' || job.status === 'stopped' || job.status === 'error';

    if (isCaptcha) {
      banner.classList.add('captcha');
      statusTag.className = 'tag tag-warn';
      statusTag.textContent = 'CAPTCHA / Vérification humaine';
    } else if (job.status === 'completed') {
      banner.classList.add('done');
      statusTag.className = 'tag tag-ok';
      statusTag.textContent = 'Terminée';
    } else if (job.status === 'stopped' || job.status === 'error') {
      statusTag.className = 'tag tag-neutral';
      statusTag.textContent = job.status === 'error' ? 'Erreur' : 'Arrêtée';
    } else if (job.status === 'paused') {
      statusTag.className = 'tag tag-warn';
      statusTag.textContent = 'En pause';
    } else {
      statusTag.className = 'tag tag-info';
      statusTag.textContent = 'En cours';
    }

    titleEl.textContent = `Collecte ${job.portal || 'portail'}`;
    const capCount = job.captured_count || 0;
    const mergedCount = job.merged_count || 0;
    const skipCount = job.skipped_count || 0;
    const maxL = job.max_listings || 0;
    const curPage = job.current_page || 1;
    const maxP = job.max_pages || 0;
    const capTxt = maxL > 0 ? `${capCount}/${maxL} nouvelles` : `${capCount} nouvelle${capCount > 1 ? 's' : ''}`;
    const mergedTxt = mergedCount > 0 ? ` · ${mergedCount} doublon${mergedCount > 1 ? 's' : ''}` : '';
    const pageTxt = maxP > 0 ? `Page ${curPage}/${maxP}` : `Page ${curPage}`;
    countsEl.textContent = `${capTxt}${mergedTxt} · ${skipCount} ignorée${skipCount > 1 ? 's' : ''} · ${pageTxt}`;
    actionEl.textContent = job.current_action || '';

    let pct = 12;
    if (job.status === 'completed') {
      pct = 100;
    } else if (maxL > 0) {
      pct = Math.min(98, Math.round((capCount / maxL) * 100));
    } else if (maxP > 0) {
      pct = Math.min(95, Math.round(((curPage - 0.5) / maxP) * 100));
    } else {
      pct = Math.min(92, 18 + (capCount + mergedCount + skipCount) * 3);
    }
    fillEl.style.width = `${pct}%`;

    btnResume.classList.toggle('hidden', !isPaused);
    btnPause.classList.toggle('hidden', isPaused || isDone);
    btnStop.classList.toggle('hidden', isDone);
    btnView.classList.toggle('hidden', !isDone && capCount === 0);
    const btnDismiss = $('#btn-crawl-dismiss');
    if (btnDismiss) btnDismiss.classList.toggle('hidden', !isDone);
  }

  /**
   * @param priceCaps plafond de prix par formule ({ neuf_vefa: 226780, neuf_brs: 0, … } ; 0 = formule exclue) ou null
   *   pour un lien collé par l'utilisateur, qui garde son propre prix maximum.
   */
  async function startAssistedCrawl(url, portalLabel = 'Portail', buyType = null, priceCaps = null) {
    const maxPagesRaw = $('#crawl-max-pages')?.value;
    const maxPages = maxPagesRaw !== undefined ? Number(maxPagesRaw) : 0;
    const closeWhenDone = Boolean($('#crawl-close-when-done')?.checked ?? true);
    const skipKnown = Boolean($('#crawl-skip-known')?.checked ?? true);
    const effectiveBuyType = buyType || state.searchMode || 'all';

    try {
      const res = await api('/api/crawl/start', {
        method: 'POST',
        body: JSON.stringify({
          url,
          portal: portalLabel,
          buy_type: effectiveBuyType,
          max_listings: 0,
          max_pages: maxPages,
          close_when_done: closeWhenDone,
          skip_known: skipKnown,
          ...(priceCaps ? { price_caps: priceCaps } : {}),
        }),
      });
      if (res?.job) {
        renderCrawlBanner(res.job);
      }
      if (res && res.browser_launched === false && res.launch_url && /^https?:\/\//i.test(res.launch_url)) {
        window.open(res.launch_url, '_blank', 'noopener');
      }
      toast(`Collecte assistée lancée sur ${portalLabel} (nouvelle fenêtre Chrome)…`, 'ok');
    } catch (err) {
      toast(`Impossible de lancer la collecte : ${err.message}`, 'error');
    }
  }

  /**
   * Ramène un lien de recherche collé par l'utilisateur aux T2 et à la page 1 :
   * - SeLoger Neuf (/recherche/) : nb_pieces=2 (filtre exact à la source) ;
   * - SeLoger (classified-search) : 2 pièces min et 1 chambre min si absents (les cartes 3 pièces et + sont ensuite
   *   écartées pendant la collecte sans ouvrir leur fiche).
   */
  function normalizeT2SearchUrl(rawUrl) {
    const changes = [];
    let u;
    try {
      u = new URL(String(rawUrl || '').trim());
    } catch (_) {
      return { url: null, changes, error: 'Lien invalide.' };
    }
    if (u.protocol !== 'https:') return { url: null, changes, error: 'Seuls les liens https:// sont acceptés.' };
    const host = u.hostname.toLowerCase();
    u.hash = '';
    if (u.searchParams.has('page')) {
      u.searchParams.delete('page');
      changes.push('retour à la page 1');
    }
    let portal = host.replace(/^www\./, '');
    let buyType = 'all';
    if (host === 'selogerneuf.com' || host.endsWith('.selogerneuf.com')) {
      portal = 'SeLoger Neuf';
      buyType = isNeufSearchMode(state.searchMode) ? SEARCH_MODES[state.searchMode].buyType : 'neuf';
      if (!u.pathname.toLowerCase().startsWith('/recherche')) {
        return { url: null, changes, error: 'Pour SeLoger Neuf, collez un lien de recherche « selogerneuf.com/recherche/?… ».' };
      }
      if (u.searchParams.get('nb_pieces') !== '2') {
        u.searchParams.set('nb_pieces', '2');
        changes.push('nb_pieces=2');
      }
    } else if (host === 'seloger.com' || host.endsWith('.seloger.com')) {
      portal = 'SeLoger';
      if (u.searchParams.get('projectTypes') === 'Resale') buyType = 'ancien';
      if (u.pathname.toLowerCase().includes('classified-search')) {
        if (!u.searchParams.has('numberOfRoomsMin')) {
          u.searchParams.set('numberOfRoomsMin', '2');
          changes.push('2 pièces min');
        }
        if (!u.searchParams.has('numberOfBedroomsMin')) {
          u.searchParams.set('numberOfBedroomsMin', '1');
          changes.push('1 chambre min');
        }
      }
    } else if (host === 'neuf.logic-immo.com') {
      // Logic-Immo Neuf : une page de recherche avec ses communes (10 au plus), filtre 2 pièces. Le serveur vérifie
      // que chaque commune est connue et ne garde que les programmes de ces communes.
      portal = 'Logic-Immo Neuf';
      buyType = isNeufSearchMode(state.searchMode) ? SEARCH_MODES[state.searchMode].buyType : 'neuf';
      if (!u.pathname.toLowerCase().startsWith('/recherche')) {
        return { url: null, changes, error: 'Pour Logic-Immo Neuf, collez un lien de recherche « neuf.logic-immo.com/recherche?localites=… ».' };
      }
      const ids = String(u.searchParams.get('localites') || '')
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
      if (!ids.length) {
        return { url: null, changes, error: 'Lien Logic-Immo Neuf sans communes (paramètre « localites ») : rien à collecter.' };
      }
      if (ids.length > window.MaxenceSearch.LOGIC_IMMO_MAX_LOCALITIES || ids.some((id) => !/^\d+_\d+$/.test(id))) {
        return { url: null, changes, error: 'Lien Logic-Immo Neuf invalide : 1 à 10 communes au format « 33052_2 ».' };
      }
      if (u.searchParams.get('nbRooms') !== '2') {
        u.searchParams.set('nbRooms', '2');
        changes.push('nbRooms=2');
      }
    } else if (host.endsWith('leboncoin.fr')) {
      portal = 'Leboncoin';
    } else if (host.endsWith('bienici.com')) {
      portal = "Bien'ici";
    }
    // URLSearchParams encode les virgules : on les rétablit pour garder un lien identique à celui du portail
    return { url: u.toString().replace(/%2C/gi, ','), portal, buyType, changes, error: null };
  }

  function launchSearchUrl(url, portalLabel, buyType = null) {
    const effectiveBuyType = buyType || computeSearchBudget(state.searchMode, state.searchNegoPct).buyType;
    const priceCaps = crawlPriceCapsFor(effectiveBuyType);
    if (!Object.values(priceCaps).some((v) => v > 0)) {
      toast('Aucune formule finançable pour cette recherche : rien à lancer.', 'error');
      return;
    }
    if (state.searchLaunchMode === 'auto') {
      startAssistedCrawl(url, portalLabel, effectiveBuyType, priceCaps);
    } else {
      openPortalUrl(url, portalLabel);
    }
  }

  async function controlActiveCrawl(action) {
    if (!state.activeCrawl?.id) return;
    try {
      const updated = await api(`/api/crawl/${encodeURIComponent(state.activeCrawl.id)}/control`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
      renderCrawlBanner(updated);
    } catch (err) {
      toast(`Contrôle collecte : ${err.message}`, 'error');
    }
  }

  /* ==================== SSE TEMPS RÉEL (EXTENSION WEB CHROME → APP WINDOWS) ==================== */
  function connectSse() {
    if (state.sseSource) {
      try {
        state.sseSource.close();
      } catch (_) {}
      state.sseSource = null;
    }
    if (state.sseReconnectTimer) {
      clearTimeout(state.sseReconnectTimer);
      state.sseReconnectTimer = null;
    }

    const es = new EventSource('/api/events');
    state.sseSource = es;

    es.onopen = () => {
      state.sseReconnectDelay = 1200;
      $('#sse-dot').className = 'status-dot ok';
    };
    es.onerror = () => {
      $('#sse-dot').className = 'status-dot warn';
      if (es.readyState === EventSource.CLOSED && !state.sseReconnectTimer) {
        const delay = state.sseReconnectDelay;
        state.sseReconnectDelay = Math.min(15000, Math.round(state.sseReconnectDelay * 1.6));
        state.sseReconnectTimer = setTimeout(() => {
          state.sseReconnectTimer = null;
          connectSse();
        }, delay);
      }
    };
    es.onmessage = (ev) => {
      try {
        const msg = JSON.parse(ev.data);
        if (msg.kind === 'listing_ingested') {
          const p = msg.payload;
          toast(
            p.price_dropped
              ? `Baisse de prix détectée : ${p.title}`
              : `Nouvelle annonce capturée (${p.score}/100) : ${p.title}`,
            'ok'
          );
          scheduleBootstrapRefresh({ preserveForms: true }, 450);
        } else if (msg.kind === 'resync_required') {
          scheduleBootstrapRefresh({ preserveForms: true }, 250);
        } else if (msg.kind === 'crawl_status') {
          const incoming = msg.payload;
          if (
            state.activeCrawl?.id &&
            incoming?.id &&
            incoming.id !== state.activeCrawl.id &&
            incoming.status === 'stopped'
          ) {
            return;
          }
          const prevStatus = state.activeCrawl?.status;
          renderCrawlBanner(incoming);
          if (incoming.status === 'paused_captcha' && prevStatus !== 'paused_captcha') {
            toast('Vérification humaine détectée : complétez-la dans Chrome puis cliquez sur « Reprendre ».', 'info');
          } else if (incoming.status === 'completed' && prevStatus !== 'completed') {
            toast(incoming.current_action || 'Collecte assistée terminée !', 'ok');
            scheduleBootstrapRefresh({ preserveForms: true }, 200);
          }
        } else if (msg.kind === 'isochrone_progress') {
          const p = msg.payload;
          $('#iso-progress-wrap').classList.remove('hidden');
          $('#iso-progress-label').textContent = `IGN BD TOPO : ${p.current}/${p.total} — ${p.station} (${p.ign_ok} réels)`;
          $('#iso-progress-fill').style.width = `${(p.current / p.total) * 100}%`;
        } else if (msg.kind === 'isochrone_done') {
          $('#iso-progress-wrap').classList.add('hidden');
          $('#iso-progress-fill').style.width = '0%';
          const syncBtn = $('#btn-sync-isochrones');
          if (syncBtn) {
            syncBtn.disabled = false;
            syncBtn.textContent = 'Synchroniser isochrones IGN';
          }
          toast(`Synchronisation terminée : ${msg.payload.ign_ok}/${msg.payload.total} isochrones réels IGN en cache !`, 'ok');
          scheduleBootstrapRefresh({ preserveForms: true }, 200);
        } else if (msg.kind === 'backup_restored') {
          scheduleBootstrapRefresh({}, 150);
        }
      } catch (_) {}
    };
  }

  function decStr(v) {
    return String(v ?? '0').trim().replace(',', '.');
  }

  /* ==================== EVENTS & INIT ==================== */
  function bindEvents() {
    $('#btn-crawl-custom-url')?.addEventListener('click', () => {
      const input = $('#crawl-custom-url');
      const res = normalizeT2SearchUrl(input?.value);
      if (!res.url) {
        toast(res.error || 'Lien invalide.', 'error');
        return;
      }
      if (input) input.value = res.url;
      if (res.changes.length) toast(`Lien ajusté : ${res.changes.join(', ')}.`, 'info');
      startAssistedCrawl(res.url, res.portal, res.buyType);
    });

    // Le thème ne suit plus celui de Windows : clair par défaut, sombre seulement via ce bouton.
    $('#btn-toggle-theme')?.addEventListener('click', toggleTheme);
    bindRoadmapEvents();
    bindCollectedEvents();
    bindBanksEvents();
    bindVefaEvents();
    $('#btn-goto-vefa')?.addEventListener('click', () => {
      const el = document.getElementById('vefa-section');
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });

    $$('.nav-item').forEach((btn) =>
      btn.addEventListener('click', () => switchView(btn.dataset.view))
    );
    $$('[data-jump]').forEach((btn) =>
      btn.addEventListener('click', () => switchView(btn.dataset.jump))
    );

    $$('#map-filter-pills .pill').forEach((p) =>
      p.addEventListener('click', () => {
        $$('#map-filter-pills .pill').forEach((x) => x.classList.remove('active'));
        p.classList.add('active');
        state.mapFilter = p.dataset.filter;
        state.selectedStationId = null;
        renderMap();
        if (state.mapFilter !== 'all') {
          fitMapToFilteredStations();
        }
      })
    );

    // Cases à cocher / décocher par type de point sur la carte
    $$('#map-point-filters input[data-point-type]').forEach((cb) => {
      cb.addEventListener('change', () => {
        const key = cb.dataset.pointType;
        state.mapPointTypes[key] = Boolean(cb.checked);
        savePointTypes(state.mapPointTypes);
        // Si la gare sélectionnée vient d'être masquée, on revient à la liste des gares visibles
        if (state.selectedStationId && state.data) {
          const stillVisible = getVisibleStations(state.data.station_opportunities).some(
            (o) => o.station.id === state.selectedStationId
          );
          if (!stillVisible) state.selectedStationId = null;
        }
        renderMap();
      });
    });

    $('#btn-map-points-all')?.addEventListener('click', () => {
      for (const k of Object.keys(DEFAULT_MAP_POINT_TYPES)) state.mapPointTypes[k] = true;
      savePointTypes(state.mapPointTypes);
      renderMap();
    });

    $('#btn-map-points-none')?.addEventListener('click', () => {
      for (const k of Object.keys(DEFAULT_MAP_POINT_TYPES)) state.mapPointTypes[k] = false;
      savePointTypes(state.mapPointTypes);
      state.selectedStationId = null;
      renderMap();
    });

    $('#btn-toggle-iso-mode')?.addEventListener('click', () => {
      state.mapIsoSelectedOnly = !state.mapIsoSelectedOnly;
      syncMapToggleButtons();
      if (state.stationMarkersById.size > 0) {
        updateMapSelectionInPlace();
      } else {
        renderMap();
      }
    });

    $('#btn-toggle-map-labels')?.addEventListener('click', () => {
      state.mapShowLabels = !shouldShowMapLabels();
      syncMapToggleButtons();
      if (state.data && state.map) {
        renderMapLabels(getVisibleStations(state.data.station_opportunities));
      }
    });

    $('#btn-sync-isochrones').addEventListener('click', async () => {
      const btn = $('#btn-sync-isochrones');
      btn.disabled = true;
      btn.textContent = 'Synchronisation IGN…';
      try {
        const res = await api('/api/stations/sync-isochrones', { method: 'POST' });
        const total = (res && res.total_stations) || (state.data ? state.data.station_opportunities.length : 63);
        if (res && res.started === false) {
          btn.disabled = false;
          btn.textContent = 'Synchroniser isochrones IGN';
          toast('Une synchronisation IGN est déjà en cours…', 'info');
          return;
        }
        $('#iso-progress-fill').style.width = '0%';
        $('#iso-progress-wrap').classList.remove('hidden');
        toast(`Téléchargement des ${total} isochrones piétons réels IGN lancé (~15 sec)…`);
      } catch (err) {
        btn.disabled = false;
        btn.textContent = 'Synchroniser isochrones IGN';
        toast(err.message, 'error');
      }
    });

    $$('[data-open-dossier]').forEach((btn) =>
      btn.addEventListener('click', () => {
        openDossierModal(
          btn.dataset.openDossier,
          btn.dataset.dossierTitle || 'Dossier Faisabilité — La Banque Postale'
        );
      })
    );

    $('#btn-close-dossier-modal').addEventListener('click', closeDossierModal);
    $('#btn-print-dossier').addEventListener('click', () => {
      const frame = $('#dossier-preview-frame');
      try {
        if (frame && frame.contentWindow) {
          frame.contentWindow.focus();
          frame.contentWindow.print();
          return;
        }
      } catch (_) {}
      window.print();
    });
    $('#btn-open-dossier-browser').addEventListener('click', () => {
      if (!state.data || !state.activeDossierPath) return;
      openPortalUrl(`http://127.0.0.1:${state.data.port}${state.activeDossierPath}`, 'le dossier LBP (PDF)');
    });
    $('#btn-download-dossier-html').addEventListener('click', downloadActiveDossierHtml);

    const closeUpdateModal = () => $('#update-modal').classList.add('hidden');
    $('#btn-open-update-modal').addEventListener('click', openUpdateModal);
    $('#btn-open-update-modal-2').addEventListener('click', openUpdateModal);
    $('#btn-close-update-modal').addEventListener('click', closeUpdateModal);
    $('#btn-close-update-modal-2').addEventListener('click', closeUpdateModal);
    $('#btn-recheck-update').addEventListener('click', () => checkForUpdates(false));

    $$('#search-mode-pills .pill').forEach((p) => p.addEventListener('click', () => selectSearchMode(p.dataset.mode)));

    $$('#search-nego-pills .pill').forEach((p) =>
      p.addEventListener('click', () => {
        $$('#search-nego-pills .pill').forEach((x) => x.classList.remove('active'));
        p.classList.add('active');
        state.searchNegoPct = Number(p.dataset.nego || 0);
        renderSearchView();
      })
    );

    $$('#search-preset-pills .pill').forEach((p) =>
      p.addEventListener('click', () => {
        $$('#search-preset-pills .pill').forEach((x) => x.classList.remove('active'));
        p.classList.add('active');
        state.searchPreset = p.dataset.preset;
        renderSearchView();
      })
    );

    $$('#search-launch-mode-pills .pill').forEach((p) =>
      p.addEventListener('click', () => {
        $$('#search-launch-mode-pills .pill').forEach((x) => x.classList.remove('active'));
        p.classList.add('active');
        state.searchLaunchMode = p.dataset.launchMode;
        renderSearchView();
      })
    );

    $('#btn-crawl-pause')?.addEventListener('click', () => controlActiveCrawl('pause'));
    $('#btn-crawl-resume')?.addEventListener('click', () => controlActiveCrawl('resume'));
    $('#btn-crawl-stop')?.addEventListener('click', () => controlActiveCrawl('stop'));
    $('#btn-crawl-dismiss')?.addEventListener('click', () => {
      $('#crawl-live-banner')?.classList.add('hidden');
    });

    $('#btn-hero-open-seloger-top').addEventListener('click', () => {
      if (!state.data) return;
      const minM2 = Math.max(20, Math.round(state.data.profile.min_surface_m2 || 35));
      const budget = computeSearchBudget(state.searchMode, state.searchNegoPct);
      const ops = getSelectedSearchOpportunities();
      if (!ops.length) return;
      if (isNeufSearchMode(budget.mode)) {
        launchSearchUrl(buildSelogerNeufUrl(ops, budget.neufMaxPrice, minM2), `SeLoger Neuf (${ops.length} gare${ops.length > 1 ? 's' : ''})`, budget.buyType);
      } else {
        launchSearchUrl(buildSelogerUrl(ops, budget.ancienMaxPrice, minM2), 'SeLoger Ancien (multi-communes)', 'ancien');
      }
    });

    $$('#listings-status-filters .pill').forEach((p) =>
      p.addEventListener('click', () => {
        $$('#listings-status-filters .pill').forEach((x) => x.classList.remove('active'));
        p.classList.add('active');
        state.listingsFilter = p.dataset.status;
        renderListings();
      })
    );
    $$('#listings-formula-filters .pill').forEach((p) =>
      p.addEventListener('click', () => setListingsFormula(p.dataset.formula))
    );
    $('#listings-under-cap').addEventListener('change', (e) => {
      state.listingsUnderCap = Boolean(e.target.checked);
      renderListings();
    });
    $('#listings-search').addEventListener('input', (e) => {
      state.listingsSearch = e.target.value;
      clearTimeout(state.listingsSearchTimer);
      state.listingsSearchTimer = setTimeout(() => renderListings(), 180);
    });

    $('#amort-envelope-select').addEventListener('change', (e) => {
      state.selectedEnvelopeKind = e.target.value;
      renderAmortizationChart();
    });

    const profileFormEl = $('#profile-form');
    profileFormEl.addEventListener('input', updateOwnerChargesPreview);
    // Plafonds de ressources : comparés au revenu fiscal de référence pendant la saisie
    profileFormEl.rfr_n_minus_2.addEventListener('input', (ev) => renderResourceCaps(ev.target.value));
    profileFormEl.addEventListener('change', updateOwnerChargesPreview);

    // Aide au calcul du revenu mensuel : (net habituel × 12 + 13e mois + prime de vacances + autres primes) ÷ 12.
    // Les champs de l'aide n'ont pas d'attribut name : ils ne sont jamais envoyés avec le profil.
    // Prime de vacances versée en mai : 1 % du salaire global de la période du 1er juin au 31 mai (salaire de base
    // + 13e mois). Elle supporte les mêmes cotisations que le salaire : calculée sur les montants nets, elle reste
    // à quelques euros du bulletin de mai.
    const VACATION_BONUS_RATE = 0.01;
    const incomeHelper = () => {
      const val = (id) => {
        const raw = $(id).value;
        const n = Number(raw);
        return raw === '' || !Number.isFinite(n) || n < 0 ? null : n;
      };
      const monthly = val('#income-helper-monthly');
      // 13e mois versé en une fois ou en deux (par exemple juin et janvier) : on additionne les versements.
      const parts = [val('#income-helper-13th') ?? 0, val('#income-helper-13th-2') ?? 0];
      const thirteenth = parts[0] + parts[1];
      const bonus = val('#income-helper-bonus') ?? 0;
      if (monthly == null || monthly <= 0) return null;
      const base = monthly * 12 + thirteenth;
      const vacation = $('#income-helper-vacation').checked ? Math.round(base * VACATION_BONUS_RATE * 100) / 100 : 0;
      const result = Math.round(((base + vacation + bonus) / 12) * 100) / 100;
      return { monthly, parts, thirteenth, base, vacation, bonus, result };
    };
    const renderIncomeHelper = () => {
      const r = incomeHelper();
      $('#income-helper-apply').disabled = !r;
      const both = Boolean(r && r.parts[0] > 0 && r.parts[1] > 0);
      const thirteenthTxt = !r || !r.thirteenth ? '' : both ? ` + (${fmtNum(r.parts[0], 2)} + ${fmtNum(r.parts[1], 2)})` : ` + ${fmtNum(r.thirteenth, 2)}`;
      const vacationTxt = r && r.vacation ? ` + ${fmtNum(r.vacation, 2)} de prime de vacances (1 % de ${fmtNum(r.base, 2)})` : '';
      const bonusTxt = r && r.bonus ? ` + ${fmtNum(r.bonus, 2)} d’autres primes` : '';
      $('#income-helper-result').textContent = r
        ? `${fmtNum(r.monthly, 2)} × 12${thirteenthTxt}${vacationTxt}${bonusTxt}, divisé par 12 = ${fmtNum(r.result, 2)} € par mois`
        : 'Saisissez au moins votre net avant impôt d’un mois habituel.';
    };
    for (const id of ['#income-helper-monthly', '#income-helper-13th', '#income-helper-13th-2', '#income-helper-bonus']) $(id).addEventListener('input', renderIncomeHelper);
    $('#income-helper-vacation').addEventListener('change', renderIncomeHelper);
    $('#income-helper').addEventListener('toggle', renderIncomeHelper);
    $('#income-helper-apply').addEventListener('click', () => {
      const r = incomeHelper();
      if (!r) return;
      const field = profileFormEl.monthly_net_before_tax;
      field.value = r.result.toFixed(2);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      toast(`Revenu mensuel reporté : ${fmtNum(r.result, 2)} €. Enregistrez le profil pour recalculer.`, 'ok');
    });

    profileFormEl.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.data) return;
      const fd = new FormData(e.target);
      const rfrRaw = fd.get('rfr_n_minus_2');
      const maxHousingRaw = fd.get('max_total_housing_budget_monthly');
      const payload = {
        ...state.data.profile,
        display_name: fd.get('display_name'),
        // Coordonnées facultatives : elles signent les courriers types de la feuille de route
        contact_phone: String(fd.get('contact_phone') || '').trim(),
        contact_email: String(fd.get('contact_email') || '').trim(),
        monthly_net_before_tax: decStr(fd.get('monthly_net_before_tax')),
        monthly_income_tax: decStr(fd.get('monthly_income_tax') || '0'),
        total_savings: decStr(fd.get('total_savings')),
        safety_cushion: decStr(fd.get('safety_cushion')),
        existing_monthly_debt: decStr(fd.get('existing_monthly_debt')),
        current_rent: decStr(fd.get('current_rent')),
        current_tenant_insurance_monthly: decStr(fd.get('current_tenant_insurance_monthly')),
        owner_property_tax_monthly: decStr(fd.get('owner_property_tax_monthly')),
        owner_copro_charges_monthly: decStr(fd.get('owner_copro_charges_monthly')),
        owner_home_insurance_monthly: decStr(fd.get('owner_home_insurance_monthly')),
        owner_maintenance_monthly: decStr(fd.get('owner_maintenance_monthly')),
        max_total_housing_budget_monthly: maxHousingRaw ? decStr(maxHousingRaw) : null,
        include_owner_charges_in_capacity: e.target.include_owner_charges_in_capacity.checked,
        age_bracket: fd.get('age_bracket'),
        household_size: Number(fd.get('household_size')),
        household_composition: fd.get('household_composition') || 'standard',
        rfr_n_minus_2: rfrRaw ? decStr(rfrRaw) : null,
        private_sector_action_logement: e.target.private_sector_action_logement.checked,
        is_first_time_buyer: e.target.is_first_time_buyer.checked,
        target_duration_years: Number(fd.get('target_duration_years')),
        lbp_nominal_rate_pct: decStr(fd.get('lbp_nominal_rate_pct')),
        insurance_rate_pct: decStr(fd.get('insurance_rate_pct')),
        delegation_insurance_rate_pct: decStr(fd.get('delegation_insurance_rate_pct')),
        lbp_dossier_fees: decStr(fd.get('lbp_dossier_fees')),
        lbp_dossier_fees_negotiated: e.target.lbp_dossier_fees_negotiated.checked,
        use_broker: e.target.use_broker.checked,
        broker_fees_eur: decStr(fd.get('broker_fees_eur') || '0'),
        broker_fees_negotiated: e.target.broker_fees_negotiated.checked,
        // Lue sur le champ : verrouillée par une réponse recueillie, la liste est désactivée et absente de FormData
        guarantee_type: e.target.guarantee_type.value,
        guarantee_fees_eur: decStr(fd.get('guarantee_fees_eur') || '0'),
        guarantee_fees_negotiated: e.target.guarantee_fees_negotiated.checked,
        max_walk_minutes: Number(fd.get('max_walk_minutes')),
        walking_speed_kmh: Number(decStr(fd.get('walking_speed_kmh'))),
        min_surface_m2: Number(decStr(fd.get('min_surface_m2'))),
      };
      try {
        state.data = await api('/api/profile', { method: 'PUT', body: JSON.stringify(payload) });
        renderAll();
        const stCount = state.data.station_opportunities.length;
        toast(`Profil enregistré — enveloppes LBP, ${stCount} gares et annonces recalculés !`, 'ok');
      } catch (err) {
        toast(err.message, 'error');
      }
    });

    $('#btn-sync-baremes').addEventListener('click', async () => {
      const btn = $('#btn-sync-baremes');
      const statusBox = $('#baremes-sync-status');
      btn.disabled = true;
      btn.textContent = 'Synchronisation officielle…';
      try {
        const res = await api('/api/baremes/sync', { method: 'POST' });
        state.data = res.bootstrap;
        renderAll();
        const sync = res.sync || {};
        const sourcesList = (sync.sources || []).map((s) => `<li>${esc(s)}</li>`).join('');
        statusBox.classList.remove('hidden');
        statusBox.innerHTML = `
          <strong>✓ Barèmes synchronisés : ${esc(sync.period_label || 'Officiel 2026')}</strong>
          <ul class="info-bullets" style="margin:6px 0 0;">${sourcesList}</ul>
        `;
        toast(
          sync.live_bdf_ok
            ? 'Barèmes mis à jour en direct (Banque de France + référentiel officiel) !'
            : 'Barèmes officiels 2026 synchronisés et calculs recalculés !',
          'ok'
        );
      } catch (err) {
        toast(`Synchronisation impossible : ${err.message}`, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Mettre à jour (auto)';
      }
    });

    $('#baremes-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.data) return;
      const fd = new FormData(e.target);
      const payload = {
        ...state.data.baremes,
        dmto_ancien_primo_pct: decStr(fd.get('dmto_ancien_primo_pct')),
        dmto_ancien_standard_pct: decStr(fd.get('dmto_ancien_standard_pct')),
        usury_20y_plus_pct: decStr(fd.get('usury_20y_plus_pct')),
        usury_10_to_20y_pct: decStr(fd.get('usury_10_to_20y_pct')),
        brs_rfr_cap_1p: decStr(fd.get('brs_rfr_cap_1p')),
        brs_rfr_cap_2p: decStr(fd.get('brs_rfr_cap_2p')),
        tva55_rfr_cap_1p: decStr(fd.get('brs_rfr_cap_1p')),
        tva55_rfr_cap_2p: decStr(fd.get('brs_rfr_cap_2p')),
        action_logement_max_eur: decStr(fd.get('action_logement_max_eur')),
        min_reste_a_vivre_1p: decStr(fd.get('min_reste_a_vivre_1p')),
        credit_logement_fmg_rate_pct: decStr(fd.get('credit_logement_fmg_rate_pct')),
        credit_logement_fmg_fixed_eur: decStr(fd.get('credit_logement_fmg_fixed_eur')),
        credit_logement_refund_rate_pct: decStr(fd.get('credit_logement_refund_rate_pct')),
        credit_logement_classic_commission_cap_eur: decStr(fd.get('credit_logement_classic_commission_cap_eur')),
        credit_logement_classic_commission_fixed_eur: decStr(fd.get('credit_logement_classic_commission_fixed_eur')),
        credit_logement_classic_commission_rate_pct: decStr(fd.get('credit_logement_classic_commission_rate_pct')),
        credit_logement_initio_commission_fixed_eur: decStr(fd.get('credit_logement_initio_commission_fixed_eur')),
        credit_logement_initio_commission_rate_pct: decStr(fd.get('credit_logement_initio_commission_rate_pct')),
        lbp_dossier_fee_pct: decStr(fd.get('lbp_dossier_fee_pct')),
        lbp_dossier_fee_min_eur: decStr(fd.get('lbp_dossier_fee_min_eur')),
        broker_fee_pct: decStr(fd.get('broker_fee_pct')),
        broker_fee_min_eur: decStr(fd.get('broker_fee_min_eur')),
        broker_fee_max_eur: decStr(fd.get('broker_fee_max_eur')),
      };
      try {
        state.data = await api('/api/baremes', { method: 'PUT', body: JSON.stringify(payload) });
        renderAll();
        toast('Barèmes enregistrés et calculs actualisés', 'ok');
      } catch (err) {
        toast(`Impossible d'enregistrer les barèmes : ${err.message}`, 'error');
      }
    });

    $('#btn-copy-token').addEventListener('click', async () => {
      if (!state.data?.local_token) return;
      try {
        await navigator.clipboard.writeText(state.data.local_token);
        toast('Jeton local copié dans le presse-papiers !', 'ok');
      } catch {
        toast('Copiez manuellement le jeton affiché.', 'info');
      }
    });

    $('#btn-copy-ext-path')?.addEventListener('click', () => {
      const path = state.extStatus && state.extStatus.installed_dir;
      if (path) {
        copyToClipboard(path, 'Chemin du dossier extension copié ! Collez-le dans chrome://extensions.');
      }
    });
    $('#btn-sync-extension')?.addEventListener('click', () => syncExtensionFolder('auto'));
    $('#btn-sync-extension-top')?.addEventListener('click', () => syncExtensionFolder('auto'));
    $('#btn-open-ext-folder')?.addEventListener('click', () => openExtensionFolder());
    $('#btn-download-ext-zip')?.addEventListener('click', () => downloadExtensionZip());
    $('#btn-download-ext-zip-top')?.addEventListener('click', () => downloadExtensionZip());

    $('#quick-export-btn').addEventListener('click', triggerBackupDownload);
    $('#btn-export-backup').addEventListener('click', triggerBackupDownload);

    $('#input-import-backup').addEventListener('change', async (e) => {
      const file = e.target.files[0];
      if (!file) return;
      try {
        const text = await file.text();
        const bundle = JSON.parse(text);
        if (!bundle.schema_version || !bundle.profile) {
          throw new Error('Fichier JSON invalide pour Maxence-Immo.');
        }
        state.pendingBackup = bundle;
        const preview = $('#import-preview');
        preview.classList.remove('hidden');
        preview.innerHTML = `
          <strong>Sauvegarde prête à restaurer (${esc(file.name)})</strong><br>
          Exportée le : ${new Date(bundle.exported_at).toLocaleString('fr-FR')}<br>
          Profil : <strong>${esc(bundle.profile.display_name)}</strong> · Annonces : <strong>${(bundle.listings || []).length}</strong> · Isochrones IGN : <strong>${(bundle.cached_isochrones || []).length}</strong>
          <div style="margin-top:10px;display:flex;gap:8px;">
            <button class="btn btn-primary btn-sm" id="btn-confirm-import">Confirmer la restauration</button>
            <button class="btn btn-secondary btn-sm" id="btn-cancel-import">Annuler</button>
          </div>
        `;
        const confirmBtn = $('#btn-confirm-import');
        confirmBtn.addEventListener('click', async () => {
          confirmBtn.disabled = true;
          confirmBtn.textContent = 'Restauration…';
          try {
            state.data = await api('/api/backup/import', {
              method: 'POST',
              body: JSON.stringify(state.pendingBackup),
            });
            state.pendingBackup = null;
            preview.classList.add('hidden');
            renderAll();
            toast('Sauvegarde restaurée avec succès !', 'ok');
          } catch (err) {
            toast(`Restauration impossible : ${err.message}`, 'error');
            confirmBtn.disabled = false;
            confirmBtn.textContent = 'Confirmer la restauration';
          }
        });
        $('#btn-cancel-import').addEventListener('click', () => {
          state.pendingBackup = null;
          preview.classList.add('hidden');
        });
      } catch (err) {
        toast(err.message, 'error');
      }
      e.target.value = '';
    });

    const openManual = () => $('#manual-modal').classList.remove('hidden');
    const closeManual = () => $('#manual-modal').classList.add('hidden');
    $('#btn-open-manual-modal').addEventListener('click', openManual);
    $('#btn-open-manual-modal-2').addEventListener('click', openManual);
    $('#btn-close-manual-modal').addEventListener('click', closeManual);
    $('#btn-cancel-manual-modal').addEventListener('click', closeManual);

    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        closeManual();
        closeDossierModal();
        closeUpdateModal();
      }
    });

    // Lignes cliquables (gares, annonces) : activables au clavier comme un bouton (Entrée ou Espace).
    // Le rendu qui suit le clic recrée la ligne : le focus revient sur la nouvelle, sinon il retomberait en haut de page.
    const KEYBOARD_ROWS = ['data-open-station', 'data-open-listing', 'data-pick-station', 'data-select-listing'];
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      const row = e.target.closest?.(KEYBOARD_ROWS.map((a) => `[${a}]`).join(','));
      if (!row || row !== e.target) return;
      e.preventDefault();
      const attr = KEYBOARD_ROWS.find((a) => row.hasAttribute(a));
      const value = row.getAttribute(attr);
      row.click();
      // Le nouveau rendu peut arriver un peu plus tard (données rechargées) : on attend que la ligne d'origine
      // soit remplacée, sans jamais reprendre le focus si l'utilisateur l'a déjà déplacé ailleurs.
      let tries = 0;
      const restore = () => {
        const active = document.activeElement;
        if (active === row && row.isConnected) {
          if (++tries < 10) setTimeout(restore, 50);
          return;
        }
        if (active && active !== document.body && active.isConnected) return;
        const again = [...document.querySelectorAll(`[${attr}]`)].find((el) => el.getAttribute(attr) === value && el.offsetParent);
        again?.focus();
      };
      setTimeout(restore, 0);
    });

    $('#btn-reclassify-listings')?.addEventListener('click', async () => {
      const btn = $('#btn-reclassify-listings');
      btn.disabled = true;
      btn.textContent = 'Nettoyage…';
      try {
        const res = await api('/api/listings/reclassify-all', { method: 'POST' });
        state.data = res.bootstrap;
        renderAll();
        toast(res.message || 'Annonces nettoyées et reclassifiées !', 'ok');
      } catch (err) {
        toast(`Reclassification impossible : ${err.message}`, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Nettoyer / Reclassifier';
      }
    });

    $('#btn-seed-demo').addEventListener('click', seedDemoListing);
    $('#btn-seed-demo-2').addEventListener('click', seedDemoListing);

    $('#manual-listing-form').addEventListener('submit', async (e) => {
      e.preventDefault();
      const fd = new FormData(e.target);
      const btn = $('#btn-submit-manual');
      btn.disabled = true;
      btn.textContent = 'Analyse IGN + ADEME…';
      try {
        const res = await api('/api/listings/ingest', {
          method: 'POST',
          body: JSON.stringify({
            title: fd.get('title'),
            url: fd.get('url') || null,
            source_portal: fd.get('source_portal') || 'Saisie manuelle',
            property_type: fd.get('property_type'),
            price: decStr(fd.get('price')),
            surface_m2: Number(decStr(fd.get('surface_m2'))),
            rooms: fd.get('rooms') ? Number(fd.get('rooms')) : null,
            bedrooms: fd.get('bedrooms') ? Number(fd.get('bedrooms')) : null,
            commune: fd.get('commune'),
            postal_code: fd.get('postal_code'),
            raw_address: fd.get('raw_address') || null,
            dpe_letter: fd.get('dpe_letter') || null,
            dpe_kwh: fd.get('dpe_kwh') ? Number(decStr(fd.get('dpe_kwh'))) : null,
            ges_kg: fd.get('ges_kg') ? Number(decStr(fd.get('ges_kg'))) : null,
            dpe_number: fd.get('dpe_number') || null,
            monthly_copro_charges: fd.get('monthly_copro_charges') ? decStr(fd.get('monthly_copro_charges')) : null,
            annual_property_tax: fd.get('annual_property_tax') ? decStr(fd.get('annual_property_tax')) : null,
          }),
        });
        state.selectedListingId = res.listing.id;
        closeManual();
        e.target.reset();
        toast(`Annonce analysée — Score ${res.listing.score.total}/100`, 'ok');
        await loadBootstrap();
        switchView('listings');
      } catch (err) {
        toast(err.message, 'error');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Analyser & Enregistrer';
      }
    });
  }

  /**
   * Zones qui défilent (tableaux larges, liste et fiche d'annonces). Sur petit écran, une zone qui déborde sans rien de
   * focalisable à l'intérieur reçoit le focus clavier, pour la faire défiler aux flèches (WCAG 2.1.1). Elle le perd
   * dès qu'elle ne déborde plus, pour ne pas ajouter d'arrêt clavier inutile sur grand écran.
   */
  const SCROLL_REGIONS = '.rm-table-wrap, .lots-table-wrap, #listings-list, #listing-detail';
  const FOCUSABLE_INSIDE =
    'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), summary, [tabindex]:not([tabindex="-1"])';

  function syncScrollableRegions() {
    for (const el of document.querySelectorAll(SCROLL_REGIONS)) {
      const scrolls = el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1;
      if (scrolls && !el.querySelector(FOCUSABLE_INSIDE)) {
        if (!el.hasAttribute('tabindex')) {
          el.setAttribute('tabindex', '0');
          el.dataset.scrollFocus = '1';
        }
      } else if (el.dataset.scrollFocus) {
        el.removeAttribute('tabindex');
        delete el.dataset.scrollFocus;
      }
    }
  }

  function watchScrollableRegions() {
    let queued = false;
    const schedule = () => {
      if (queued) return;
      queued = true;
      requestAnimationFrame(() => {
        queued = false;
        syncScrollableRegions();
      });
    };
    // Rendus, changement d'onglet (classes) et volets dépliés ; le tabindex posé ici n'est pas observé (pas de boucle)
    new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'open'] });
    window.addEventListener('resize', schedule);
    schedule();
  }

  applyTheme(state.theme, { persist: false });
  syncMapPointFilterUI();
  bindEvents();
  watchScrollableRegions();
  loadBootstrap()
    .then(() => {
      syncMapPointFilterUI();
      connectSse();
      loadExtensionStatus(false);
      api('/api/crawl/active')
        .then((job) => {
          if (job && (job.status === 'running' || job.status === 'pending' || job.status === 'paused' || job.status === 'paused_captcha')) {
            renderCrawlBanner(job);
          }
        })
        .catch(() => {});
      setTimeout(() => checkForUpdates(true), 1800);
    })
    .catch((err) => toast(`Erreur de démarrage : ${err.message}`, 'error'));
})();
