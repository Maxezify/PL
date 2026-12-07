const DEFAULT_ENDPOINT = 'http://127.0.0.1:8787';

/** Domaines des portails où l'extension lit les pages : les `https://*.<domaine>/*` du manifest (une seule liste). */
function allowedPortalDomains() {
  const perms = chrome.runtime.getManifest()?.host_permissions || [];
  return perms
    .map((p) => /^https:\/\/\*\.([a-z0-9.-]+)\/\*$/i.exec(String(p))?.[1]?.toLowerCase())
    .filter(Boolean);
}

/** Adresse qu'une collecte peut ouvrir : HTTPS, sans identifiants, sur un portail du manifest ou l'un de ses sous-domaines. */
function isAllowedCrawlUrl(raw) {
  let u;
  try {
    u = new URL(String(raw ?? ''));
  } catch (_) {
    return false;
  }
  if (u.protocol !== 'https:' || u.username || u.password) return false;
  const host = u.hostname.toLowerCase();
  return allowedPortalDomains().some((d) => host === d || host.endsWith(`.${d}`));
}

/** Moteur local `http://127.0.0.1:<port>` ou `http://localhost:<port>` : son origine, sinon null. */
function localEngineBase(raw) {
  let u;
  try {
    u = new URL(String(raw ?? ''));
  } catch (_) {
    return null;
  }
  if (u.protocol !== 'http:' || u.username || u.password) return null;
  if (u.hostname !== '127.0.0.1' && u.hostname !== 'localhost') return null;
  return u.origin;
}

// Collecte en cours, en mémoire seulement : perdue à chaque arrêt du service worker (voir « COLLECTE INTERROMPUE »)
let activeCrawl = null;

async function updateBadge(enabled) {
  try {
    await chrome.action.setBadgeText({ text: enabled ? 'ON' : 'OFF' });
    await chrome.action.setBadgeBackgroundColor({
      color: enabled ? '#18794E' : '#64748B',
    });
  } catch (_) {}
}

// Synchroniser immédiatement le badge à chaque réveil du service worker MV3
chrome.storage.local.get(['enabled']).then(({ enabled }) => updateBadge(Boolean(enabled))).catch(() => {});

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await chrome.storage.local.get(['enabled', 'endpoint']);
  const enabled = Boolean(stored.enabled);
  if (!stored.endpoint) {
    await chrome.storage.local.set({ endpoint: DEFAULT_ENDPOINT, enabled });
  }
  await updateBadge(enabled);
});

chrome.runtime.onStartup.addListener(async () => {
  const { enabled } = await chrome.storage.local.get(['enabled']);
  await updateBadge(Boolean(enabled));
});

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes.enabled) {
    updateBadge(Boolean(changes.enabled.newValue));
  }
});

function isCapturableUrl(rawUrl) {
  if (!rawUrl || !/^https?:\/\//i.test(rawUrl)) return false;
  try {
    const u = new URL(rawUrl);
    if (u.hostname === '127.0.0.1' || u.hostname === 'localhost') return false;
    return true;
  } catch (_) {
    return false;
  }
}

async function sendOrReinjectMessage(tabId, message) {
  try {
    return await chrome.tabs.sendMessage(tabId, message);
  } catch (_) {
    // Le content script peut être orphelin après un rechargement de l'extension : on le réinjecte proprement
    try {
      await chrome.scripting.executeScript({
        target: { tabId },
        files: ['content.js'],
      });
      await sleep(280);
      return await chrome.tabs.sendMessage(tabId, message);
    } catch (_) {
      return null;
    }
  }
}

async function queryActiveCapturableTab() {
  for (const query of [
    { active: true, currentWindow: true },
    { active: true, lastFocusedWindow: true },
  ]) {
    try {
      const [tab] = await chrome.tabs.query(query);
      if (tab?.id && isCapturableUrl(tab.url)) {
        return tab;
      }
    } catch (_) {}
  }
  return null;
}

async function handleSetEnabled(nextEnabled) {
  const isOn = Boolean(nextEnabled);
  await chrome.storage.local.set({ enabled: isOn });
  await updateBadge(isOn);

  // Notifier tous les onglets web ouverts (et réinjecter l'onglet actif si orphelin en mode ON)
  const activeTab = await queryActiveCapturableTab();
  const activeTabId = activeTab?.id || null;
  let activeTabInjected = false;

  try {
    const tabs = await chrome.tabs.query({ url: ['http://*/*', 'https://*/*'] });
    for (const tab of tabs) {
      if (!tab.id || !isCapturableUrl(tab.url)) continue;
      if (isOn && tab.id === activeTabId) {
        const resp = await sendOrReinjectMessage(tab.id, { type: 'ENABLED_CHANGED', enabled: true });
        activeTabInjected = Boolean(resp);
      } else {
        chrome.tabs.sendMessage(tab.id, { type: 'ENABLED_CHANGED', enabled: isOn }).catch(() => {});
      }
    }
  } catch (_) {}

  return {
    ok: true,
    enabled: isOn,
    activeTabCapturable: Boolean(activeTabId),
    activeTabInjected,
  };
}

async function handleForceCaptureActiveTab() {
  const tab = await queryActiveCapturableTab();
  if (!tab?.id) {
    return { ok: false, reason: 'Ouvrez une fiche annonce (SeLoger, Leboncoin, Bien’ici…) avant de capturer.' };
  }
  const resp = await sendOrReinjectMessage(tab.id, { type: 'FORCE_CAPTURE' });
  if (!resp) {
    return { ok: false, reason: 'Impossible de contacter cette page — rechargez l’onglet (F5).' };
  }
  return { ok: true };
}

// Détection SPA fiable au niveau navigateur (contourne l'Isolated World sur Leboncoin / SeLoger / Bien'ici)
chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (!changeInfo.url && changeInfo.status !== 'complete') return;
  const targetUrl = changeInfo.url || tab?.url || '';
  if (!isCapturableUrl(targetUrl)) return;
  // Ne pas interférer avec les onglets de la fenêtre de collecte assistée
  if (activeCrawl && tab?.windowId === activeCrawl.windowId) return;

  chrome.storage.local.get(['enabled']).then(({ enabled }) => {
    if (!enabled) return;
    chrome.tabs
      .sendMessage(tabId, { type: 'TAB_URL_CHANGED', url: targetUrl })
      .catch(() => {});
  });
});

chrome.windows.onRemoved.addListener((winId) => {
  if (activeCrawl && activeCrawl.windowId === winId) {
    activeCrawl.windowClosed = true;
    activeCrawl.stopRequested = true;
    reportCrawlStatus(activeCrawl, {
      status: activeCrawl.finished ? 'completed' : 'stopped',
      current_action: activeCrawl.finished
        ? 'Collecte terminée et fenêtre fermée.'
        : 'Fenêtre de collecte fermée par l’utilisateur.',
    }).catch(() => {});
  }
});

chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg?.type === 'SET_ENABLED') {
    handleSetEnabled(msg.enabled)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }
  if (msg?.type === 'FORCE_CAPTURE_ACTIVE_TAB') {
    handleForceCaptureActiveTab()
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, reason: err.message || String(err) }));
    return true;
  }
  if (msg?.type === 'GET_TAB_CONTEXT') {
    sendResponse({ crawl: isCrawlWindowTab(sender?.tab) });
    return;
  }
  if (msg?.type === 'INGEST_LISTING') {
    const inCrawlWindow = isCrawlWindowTab(sender?.tab);
    // Fenêtre de collecte : la capture automatique (interrupteur ON) enregistrerait la fiche AVANT les contrôles de
    // la collecte (formule, plafond de prix). Seule la collecte, ou une capture forcée par l'utilisateur, y enregistre.
    if (inCrawlWindow && !msg.crawlCapture && !msg.manual) {
      sendResponse({
        ok: false,
        skipped: true,
        error: 'Capture automatique coupée dans la fenêtre de collecte : la collecte contrôle elle-même chaque fiche.',
      });
      return;
    }
    const payload = { ...(msg.payload || {}) };
    delete payload.crawl_job_id;
    if (msg.crawlCapture) {
      if (!inCrawlWindow) {
        sendResponse({ ok: false, error: 'Collecte terminée ou fenêtre fermée : fiche non enregistrée.' });
        return;
      }
      // L'application refait le contrôle formule + plafond avec SA classification finale du bien
      payload.crawl_job_id = activeCrawl.job.id;
    }
    handleIngest(payload)
      .then((res) => sendResponse({ ok: true, data: res }))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }
  if (msg?.type === 'CHECK_HEALTH') {
    handleHealth()
      .then((res) => sendResponse({ ok: true, data: res }))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }
  if (msg?.type === 'VERIFY_TOKEN') {
    handleVerifyToken(msg.token)
      .then((res) => sendResponse(res))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }
  if (msg?.type === 'START_CRAWL_JOB' && msg.jobId) {
    startCrawlJob(msg.jobId, msg.endpoint || DEFAULT_ENDPOINT, sender?.tab?.id, msg.localToken || '')
      .then(() => sendResponse({ ok: true }))
      .catch((err) => sendResponse({ ok: false, error: err.message || String(err) }));
    return true;
  }
  if (msg?.type === 'CRAWL_HUD_ACTION' && msg.action) {
    handleCrawlHudAction(msg.action)
      .then(() => sendResponse({ ok: true }))
      .catch(() => sendResponse({ ok: false }));
    return true;
  }
});

async function getAuthHeaders(extra = {}, explicitToken = null) {
  let token = '';
  if (explicitToken !== null && explicitToken !== undefined) {
    token = String(explicitToken).replace(/\s+/g, '');
  } else {
    const stored = await chrome.storage.local.get(['localToken']);
    token = String(stored.localToken || '').replace(/\s+/g, '');
  }
  const headers = {
    'X-Maxence-Client': 'chrome-extension',
    // Version réellement chargée dans Chrome (l'application refuse une collecte à une extension trop ancienne)
    'X-Maxence-Extension-Version': chrome.runtime.getManifest().version,
    ...extra,
  };
  if (token) {
    headers['X-Local-Token'] = token;
  }
  return headers;
}

async function handleHealth(explicitToken = null) {
  const { endpoint } = await chrome.storage.local.get(['endpoint']);
  const base = (endpoint || DEFAULT_ENDPOINT).replace(/\/+$/, '');
  const headers = await getAuthHeaders({}, explicitToken);
  const resp = await fetch(`${base}/api/health`, { headers });
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

async function handleVerifyToken(rawToken) {
  const cleanToken = String(rawToken ?? '').replace(/\s+/g, '');
  await chrome.storage.local.set({ localToken: cleanToken });
  const data = await handleHealth(cleanToken);
  return {
    ok: true,
    tokenChecked: Boolean(data.token_checked),
    tokenValid: Boolean(data.token_valid),
    data,
  };
}

async function handleIngest(payload) {
  const { endpoint, localToken } = await chrome.storage.local.get(['endpoint', 'localToken']);
  const base = (endpoint || DEFAULT_ENDPOINT).replace(/\/+$/, '');
  const headers = await getAuthHeaders({ 'Content-Type': 'application/json' }, localToken || '');
  const resp = await fetch(`${base}/api/listings/ingest`, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload),
  });
  if (!resp.ok) {
    const txt = await resp.text();
    throw new Error(txt || `HTTP ${resp.status}`);
  }
  const data = await resp.json();
  await chrome.storage.local.set({
    lastCapture: {
      title: data.listing.title,
      price: data.listing.price,
      score: data.listing.score.total,
      station: data.listing.geo.nearest_station_name,
      walkMinutes: data.listing.geo.walk_minutes,
      capturedAt: new Date().toISOString(),
    },
  });
  return data;
}

/* ==================== MOTEUR DE COLLECTE ASSISTÉE (FENÊTRE DÉDIÉE) ==================== */
/** Onglet de la fenêtre dédiée d'une collecte en cours. */
function isCrawlWindowTab(tab) {
  return Boolean(
    activeCrawl &&
      !activeCrawl.finished &&
      !activeCrawl.windowClosed &&
      tab &&
      typeof tab.windowId === 'number' &&
      tab.windowId === activeCrawl.windowId
  );
}

/* ---------- COLLECTE INTERROMPUE : le service worker MV3 peut être arrêté à tout moment ----------
 * Chrome arrête le service worker après ~30 s sans activité, et en démarre un neuf quand l'extension est rechargée ou
 * mise à jour, ou au redémarrage du navigateur. `activeCrawl` (mémoire) disparaît alors et la boucle de collecte
 * s'arrête sans prévenir : sans trace, l'application affichait « En cours » indéfiniment et le bandeau de la fenêtre
 * de collecte restait figé. Chaque collecte laisse donc une trace dans chrome.storage.local (qui survit à ces arrêts,
 * contrairement à chrome.storage.session, vidé au rechargement) ; au démarrage suivant du service worker, une trace
 * sans collecte vivante est close dans l'application (« error » + motif) et sur le bandeau. Une clé par collecte :
 * l'effacement d'une trace ne peut jamais toucher celle d'une collecte plus récente.
 */
const CRAWL_RECORD_PREFIX = 'crawlRecord:';
// Au-delà, l'application a forcément redémarré (collectes gardées en mémoire) : rien à clore
const CRAWL_RECORD_MAX_AGE_MS = 24 * 60 * 60 * 1000;
const INTERRUPTED_CRAWL_REASON =
  'Chrome a arrêté l’extension pendant la collecte (arrêt automatique après inactivité, rechargement ou mise à jour de l’extension, redémarrage du navigateur). Les fiches déjà enregistrées sont conservées ; relancez la collecte depuis l’application.';
// Motif enregistré dans l'application ; le bandeau, déjà titré « COLLECTE INTERROMPUE », n'affiche que la raison
const INTERRUPTED_CRAWL_MESSAGE = `Collecte interrompue : ${INTERRUPTED_CRAWL_REASON}`;

function isActiveCrawlStatus(status) {
  return status === 'pending' || status === 'running' || status === 'paused' || status === 'paused_captcha';
}

async function rememberCrawl(ctx) {
  try {
    await chrome.storage.local.set({
      [CRAWL_RECORD_PREFIX + ctx.job.id]: {
        base: ctx.base,
        windowId: ctx.windowId,
        startedAt: Date.now(),
      },
    });
  } catch (_) {}
}

async function forgetCrawl(jobId) {
  try {
    await chrome.storage.local.remove(CRAWL_RECORD_PREFIX + jobId);
  } catch (_) {}
}

/** Bandeau de la fenêtre de collecte restée ouverte : « COLLECTE INTERROMPUE » au lieu d'un « en cours » figé. */
async function showInterruptedHud(windowId, job) {
  if (typeof windowId !== 'number') return;
  let tabs = [];
  try {
    tabs = await chrome.tabs.query({ windowId });
  } catch (_) {
    return; // fenêtre déjà fermée
  }
  const hud = {
    status: 'error',
    captured_count: job?.captured_count || 0,
    merged_count: job?.merged_count || 0,
    max_listings: job?.max_listings || 0,
    current_page: job?.current_page || 1,
    max_pages: job?.max_pages || 0,
    current_action: INTERRUPTED_CRAWL_REASON,
  };
  for (const tab of tabs) {
    if (!isCapturableUrl(tab.url)) continue;
    try {
      await chrome.tabs.sendMessage(tab.id, { type: 'CRAWL_HUD_UPDATE', hud });
    } catch (_) {
      // Extension rechargée : le script de la page appartient à l'ancienne instance et ne répond plus. On remplace
      // seulement le texte de son bandeau, sans réinjecter tout le script (qui relancerait la capture automatique).
      try {
        await chrome.scripting.executeScript({
          target: { tabId: tab.id },
          func: replaceStaleCrawlHud,
          args: [INTERRUPTED_CRAWL_REASON],
        });
      } catch (_) {}
    }
  }
}

/** Exécutée dans la page : remplace le contenu d'un bandeau de collecte orphelin (sans HTML interprété). */
function replaceStaleCrawlHud(message) {
  const host = document.getElementById('maxence-immo-crawl-hud');
  const root = host && host.shadowRoot;
  if (!root) return false;
  root.replaceChildren();
  const box = document.createElement('div');
  box.style.cssText =
    'font-family:-apple-system,Segoe UI,sans-serif;background:#101E30;color:#F6F5F0;padding:12px 15px;border-radius:12px;border-left:4px solid #E5484D;box-shadow:0 14px 34px rgba(0,0,0,0.34);width:360px;font-size:12.5px;line-height:1.4;';
  const kicker = document.createElement('div');
  kicker.style.cssText = 'font-size:10.5px;font-weight:800;letter-spacing:0.06em;color:#E5484D;margin-bottom:5px;';
  kicker.textContent = 'COLLECTE INTERROMPUE';
  const msg = document.createElement('div');
  msg.style.cssText = 'color:#CBD5E1;font-size:12px;margin-bottom:9px;';
  msg.textContent = message;
  const close = document.createElement('button');
  close.textContent = 'Fermer';
  close.style.cssText =
    'border:none;border-radius:7px;padding:6px 11px;font-size:12px;font-weight:600;cursor:pointer;background:rgba(255,255,255,0.14);color:#fff;';
  close.addEventListener('click', () => host.remove());
  box.append(kicker, msg, close);
  root.append(box);
  return true;
}

/**
 * Clôt une collecte dont la boucle est morte avec un ancien service worker. Renvoie true quand la trace peut être
 * effacée (collecte close, déjà terminée ou inconnue de l'application) ; false si l'application est injoignable
 * (nouvel essai au prochain démarrage du service worker).
 */
async function closeInterruptedCrawl(jobId, record) {
  const base = String(record?.base || DEFAULT_ENDPOINT).replace(/\/+$/, '');
  const url = `${base}/api/crawl/${encodeURIComponent(jobId)}`;
  let job = null;
  let settled = false;
  try {
    const resp = await fetch(url, { headers: await getAuthHeaders() });
    if (resp.ok) {
      job = (await resp.json())?.job || null;
      // Déjà terminée, ou arrêtée depuis l'application avant le réveil : rien à clore
      if (!job || !isActiveCrawlStatus(job.status)) return true;
      const post = await fetch(`${url}/status`, {
        method: 'POST',
        headers: await getAuthHeaders({ 'Content-Type': 'application/json' }),
        body: JSON.stringify({ status: 'error', current_action: INTERRUPTED_CRAWL_MESSAGE }),
      });
      settled = post.ok;
      if (post.ok) job = await post.json().catch(() => job);
    } else {
      // 404 : application redémarrée, la collecte n'existe plus ; 426 : refusée et close par l'application
      settled = resp.status < 500;
    }
  } catch (_) {
    // Application fermée : la collecte est morte quand même, le bandeau le dit tout de suite
  }
  await showInterruptedHud(record?.windowId, job);
  return settled;
}

async function recoverInterruptedCrawls() {
  let stored = {};
  try {
    stored = (await chrome.storage.local.get(null)) || {};
  } catch (_) {
    return;
  }
  for (const [key, record] of Object.entries(stored)) {
    if (!key.startsWith(CRAWL_RECORD_PREFIX)) continue;
    const jobId = key.slice(CRAWL_RECORD_PREFIX.length);
    // Collecte démarrée par CE service worker (message de lancement reçu au réveil) : bien vivante
    if (activeCrawl && activeCrawl.job.id === jobId) continue;
    const age = Date.now() - Number(record?.startedAt);
    if (!jobId || !(age >= 0 && age < CRAWL_RECORD_MAX_AGE_MS)) {
      await forgetCrawl(jobId);
      continue;
    }
    if (await closeInterruptedCrawl(jobId, record)) await forgetCrawl(jobId);
  }
}

// Démarrage du service worker : aucune boucle de collecte ne peut survivre à l'instance précédente
recoverInterruptedCrawls().catch(() => {});

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms));
}

function humanDelay(minMs = 2100, maxMs = 3400) {
  return sleep(minMs + Math.floor(Math.random() * (maxMs - minMs)));
}

async function reportCrawlStatus(ctx, patch) {
  if (!ctx) return;
  Object.assign(ctx.job, patch);
  try {
    const headers = await getAuthHeaders({ 'Content-Type': 'application/json' }, ctx.localToken);
    const resp = await fetch(`${ctx.base}/api/crawl/${encodeURIComponent(ctx.job.id)}/status`, {
      method: 'POST',
      headers,
      body: JSON.stringify(patch),
    });
    if (resp.ok) {
      const serverJob = await resp.json();
      if (serverJob.status === 'stopped') {
        ctx.stopRequested = true;
      }
      ctx.job = serverJob;
    }
  } catch (_) {}
}

async function syncRemoteControl(ctx) {
  if (!ctx || ctx.windowClosed) return 'stopped';
  try {
    const headers = await getAuthHeaders({}, ctx.localToken);
    const resp = await fetch(`${ctx.base}/api/crawl/${encodeURIComponent(ctx.job.id)}`, {
      headers,
    });
    if (resp.ok) {
      const detail = await resp.json();
      const st = detail?.job?.status;
      if (st === 'stopped') {
        ctx.stopRequested = true;
        return 'stopped';
      }
      if (st === 'paused' || st === 'paused_captcha') {
        ctx.job.status = st;
        return st;
      }
      if (st === 'running') {
        ctx.job.status = 'running';
        return 'running';
      }
    }
  } catch (_) {}
  return ctx.stopRequested ? 'stopped' : ctx.job.status;
}

async function handleCrawlHudAction(action) {
  if (!activeCrawl) return;
  const ctx = activeCrawl;
  if (action === 'stop') {
    ctx.stopRequested = true;
  }
  try {
    const headers = await getAuthHeaders({ 'Content-Type': 'application/json' }, ctx.localToken);
    await fetch(`${ctx.base}/api/crawl/${encodeURIComponent(ctx.job.id)}/control`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ action }),
    });
  } catch (_) {}
  if (action === 'resume') {
    ctx.job.status = 'running';
  } else if (action === 'pause') {
    ctx.job.status = 'paused';
  } else if (action === 'stop') {
    ctx.job.status = 'stopped';
  }
  await pushHud(ctx, ctx.activeTabId || ctx.searchTabId);
}

async function pushHud(ctx, tabId) {
  if (!ctx || !tabId) return;
  try {
    await chrome.tabs.sendMessage(tabId, {
      type: 'CRAWL_HUD_UPDATE',
      hud: {
        status: ctx.job.status,
        captured_count: ctx.job.captured_count,
        merged_count: ctx.job.merged_count || 0,
        max_listings: ctx.job.max_listings,
        current_page: ctx.job.current_page,
        max_pages: ctx.job.max_pages,
        current_action: ctx.job.current_action,
      },
    });
  } catch (_) {}
}

async function waitForTabComplete(tabId, timeoutMs = 18000) {
  try {
    const existing = await chrome.tabs.get(tabId);
    if (existing.status === 'complete') return true;
  } catch (_) {
    return false;
  }

  return new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      chrome.tabs.onUpdated.removeListener(onUpdated);
      chrome.tabs.onRemoved.removeListener(onRemoved);
      clearTimeout(to);
      resolve(ok);
    };
    const onUpdated = (id, info) => {
      if (id === tabId && info.status === 'complete') {
        finish(true);
      }
    };
    const onRemoved = (id) => {
      if (id === tabId) {
        finish(false);
      }
    };
    const to = setTimeout(() => finish(true), timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
    chrome.tabs.onRemoved.addListener(onRemoved);
  });
}

async function sendTabMessageWithRetry(tabId, payload, retries = 6) {
  for (let i = 0; i < retries; i += 1) {
    try {
      return await chrome.tabs.sendMessage(tabId, payload);
    } catch (err) {
      if (i === retries - 1) throw err;
      await sleep(450);
    }
  }
  return null;
}

async function waitWhilePaused(ctx, tabId) {
  while (!ctx.stopRequested && !ctx.windowClosed) {
    const st = await syncRemoteControl(ctx);
    if (st === 'stopped') {
      ctx.stopRequested = true;
      return false;
    }
    if (st !== 'paused' && st !== 'paused_captcha') {
      return true;
    }
    await pushHud(ctx, tabId);
    await sleep(1200);
  }
  return false;
}

async function startCrawlJob(jobId, endpoint, launchTabId, passedToken = '') {
  // La page de lancement est servie par le moteur local : toute autre adresse est refusée d'emblée
  const base = localEngineBase(endpoint || DEFAULT_ENDPOINT);
  if (!base) {
    throw new Error("Adresse du moteur refusée : seule l'application Maxence-Immo de cet ordinateur lance une collecte.");
  }
  const cleanPassed = String(passedToken || '').trim();
  const headers = await getAuthHeaders({}, cleanPassed);
  const resp = await fetch(`${base}/api/crawl/${encodeURIComponent(jobId)}`, { headers });
  if (!resp.ok) {
    const txt = (await resp.text().catch(() => '')).trim();
    throw new Error(txt || `Collecte introuvable (HTTP ${resp.status})`);
  }
  const detail = await resp.json();
  // Seule une recherche sur un portail reconnu (HTTPS) est ouverte, quoi que contienne la réponse
  if (!isAllowedCrawlUrl(detail?.job?.url)) {
    throw new Error('Adresse de collecte refusée : seuls les portails immobiliers reconnus (HTTPS) sont ouverts.');
  }

  const resolvedToken = (detail.local_token || cleanPassed || '').trim();
  // Auto-appairage (jeton + adresse du moteur), une fois la collecte vérifiée
  if (resolvedToken) {
    await chrome.storage.local.set({ localToken: resolvedToken, endpoint: base });
  }

  // Arrêter toute collecte précédente proprement et fermer son ancienne fenêtre dédiée si encore ouverte
  if (activeCrawl && activeCrawl.job.id !== jobId) {
    const prevWinId = activeCrawl.windowId;
    activeCrawl.stopRequested = true;
    if (prevWinId && !activeCrawl.windowClosed) {
      chrome.windows.remove(prevWinId).catch(() => {});
    }
  }

  // Ouvrir une fenêtre dédiée pour ne pas perturber les onglets personnels de l'utilisateur
  const win = await chrome.windows.create({
    url: detail.job.url,
    focused: true,
    width: 1280,
    height: 920,
  });

  if (launchTabId) {
    chrome.tabs.remove(launchTabId).catch(() => {});
  }

  const searchTabId = win.tabs?.[0]?.id;
  if (!searchTabId) throw new Error("Impossible d'ouvrir l'onglet de recherche.");

  const ctx = {
    base,
    localToken: resolvedToken,
    windowId: win.id,
    searchTabId,
    activeTabId: searchTabId,
    job: detail.job,
    knownUrls: new Set(detail.known_urls || []),
    visitedUrls: new Set(),
    // Fiches de la recherche déjà retenues (toutes pages) : borne « N programmes » annoncée par le portail
    searchCardUrls: new Set(),
    // Plus grand nombre « N programmes » annoncé par le portail pendant la collecte (null si jamais affiché)
    announcedResults: null,
    stopRequested: false,
    windowClosed: false,
    finished: false,
  };
  activeCrawl = ctx;
  // Trace persistante (après `activeCrawl` : un réveil concurrent qui la lit voit la collecte vivante)
  await rememberCrawl(ctx);

  runCrawlLoop(ctx)
    .catch(async (err) => {
      await reportCrawlStatus(ctx, {
        status: 'error',
        current_action: `Erreur collecte : ${err.message || String(err)}`,
      });
    })
    .finally(() => forgetCrawl(jobId));
}

function buildFallbackNextPageUrl(rawUrl, nextPage) {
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

async function waitForPageCardsChange(tabId, prevFirstCardUrl, timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const sig = await chrome.tabs.sendMessage(tabId, { type: 'CRAWL_GET_PAGE_SIGNATURE' });
      if (sig?.captcha) return { changed: true, captcha: true };
      if (sig?.firstCardUrl && sig.firstCardUrl !== prevFirstCardUrl) {
        return { changed: true, captcha: false, url: sig.url };
      }
    } catch (_) {
      // Onglet en cours de rechargement complet (navigation non-SPA) -> attendre
    }
    await sleep(450);
  }
  return { changed: false, captcha: false };
}

/** Résumé des cartes écartées car hors recherche (bloc « à proximité », sponsorisées), ou '' s'il n'y en a pas. */
function describeOutOfSearch(scanRes) {
  const parts = [];
  const nearby = Number(scanRes?.filteredOutNearby) || 0;
  const sponsored = Number(scanRes?.filteredOutSponsored) || 0;
  if (nearby > 0) {
    const heading = String(scanRes?.outOfSearchHeading || '').trim();
    parts.push(
      `${nearby} hors de votre recherche ignorée${nearby > 1 ? 's' : ''}${heading ? ` (« ${heading.slice(0, 60)} »)` : ''}`
    );
  }
  if (sponsored > 0) parts.push(`${sponsored} sponsorisée${sponsored > 1 ? 's' : ''} ignorée${sponsored > 1 ? 's' : ''}`);
  return parts.join(' · ');
}

/**
 * Limite les cartes au nombre « N programmes » annoncé par le portail, toutes pages confondues. Sans nombre annoncé
 * (`null` ou absent : SeLoger Ancien, Bien'ici, en-tête introuvable), rien n'est limité. Attention : Number(null)
 * vaut 0 en JavaScript ; avant la v0.8.6, une page sans nombre annoncé perdait ainsi toutes ses cartes.
 */
function capCardsToAnnouncedCount(cards, expectedResults, alreadyCounted) {
  const list = Array.isArray(cards) ? cards : [];
  if (expectedResults == null || expectedResults === '') return { cards: list, extra: 0, expected: null };
  const expected = Number(expectedResults);
  if (!Number.isInteger(expected) || expected < 0) return { cards: list, extra: 0, expected: null };
  const counted = alreadyCounted && typeof alreadyCounted.has === 'function' ? alreadyCounted : new Set();
  let room = Math.max(0, expected - counted.size);
  let extra = 0;
  const kept = list.filter((c) => {
    if (counted.has(c.url)) return true; // déjà comptée (page rechargée) : ignorée plus loin
    if (room > 0) {
      room -= 1;
      return true;
    }
    extra += 1;
    return false;
  });
  return { cards: kept, extra, expected };
}

/**
 * Programmes annoncés par le portail (« 7 programmes ») mais jamais vus dans les pages parcourues (page suivante
 * introuvable, limite de pages) : on le dit au lieu de laisser croire que la recherche est complète.
 */
function describeAnnouncedShortfall(ctx) {
  const announced = Number(ctx?.announcedResults);
  const seen = ctx?.searchCardUrls?.size || 0;
  if (!Number.isInteger(announced) || announced <= seen) return '';
  const missing = announced - seen;
  return ` · le portail annonçait ${announced} programme${announced > 1 ? 's' : ''}, ${missing} non atteint${missing > 1 ? 's' : ''} (pages suivantes non parcourues)`;
}

async function runCrawlLoop(ctx) {
  const unlimitedListings = !ctx.job.max_listings || ctx.job.max_listings <= 0;
  const unlimitedPages = !ctx.job.max_pages || ctx.job.max_pages <= 0;
  // « Illimité » : jusqu'à 200 pages (la fin réelle est détectée par la pagination ou l'absence de nouvelles annonces)
  const pageCap = unlimitedPages ? 200 : ctx.job.max_pages;
  const buyType = ctx.job.buy_type || 'all';
  const fmtPage = (p) => (unlimitedPages ? `page ${p}` : `page ${p}/${pageCap}`);

  await reportCrawlStatus(ctx, {
    status: 'running',
    current_page: 1,
    current_action: `Chargement des résultats ${ctx.job.portal} (page 1)…`,
  });

  for (let page = 1; page <= pageCap; page += 1) {
    if (ctx.stopRequested || ctx.windowClosed) break;
    ctx.activeTabId = ctx.searchTabId;

    await waitForTabComplete(ctx.searchTabId);
    await sleep(1700);

    if (!(await waitWhilePaused(ctx, ctx.searchTabId))) break;

    let scanRes = null;
    while (!ctx.stopRequested && !ctx.windowClosed) {
      await reportCrawlStatus(ctx, {
        current_page: page,
        current_action: `Analyse des annonces sur la ${fmtPage(page)}…`,
      });
      scanRes = await sendTabMessageWithRetry(ctx.searchTabId, {
        type: 'CRAWL_SCAN_SEARCH_PAGE',
        currentPage: page,
        buyType,
        targetRooms: 2,
        hud: ctx.job,
      });

      if (scanRes?.captcha) {
        await reportCrawlStatus(ctx, {
          status: 'paused_captcha',
          current_action: 'Vérification humaine détectée — complétez-la dans cette fenêtre puis cliquez sur « Reprendre ».',
        });
        await pushHud(ctx, ctx.searchTabId);
        const resumed = await waitWhilePaused(ctx, ctx.searchTabId);
        if (!resumed) break;
        await sleep(1200);
        continue;
      }
      break;
    }

    if (ctx.stopRequested || ctx.windowClosed || !scanRes) break;

    let cards = scanRes.cards || [];
    const filteredOut = scanRes.filteredOutRooms || 0;
    const outOfSearchNote = describeOutOfSearch(scanRes);
    // « 4 programmes » annoncés par le portail : jamais plus de fiches de la recherche que ce nombre (toutes pages)
    const capped = capCardsToAnnouncedCount(cards, scanRes.expectedResults, ctx.searchCardUrls);
    if (capped.expected != null) {
      const expected = capped.expected;
      const extra = capped.extra;
      cards = capped.cards;
      ctx.announcedResults = Math.max(ctx.announcedResults ?? 0, expected);
      if (extra > 0) {
        await reportCrawlStatus(ctx, {
          current_action: `Page ${page} : le portail annonce ${expected} programme${expected > 1 ? 's' : ''} — ${extra} carte${extra > 1 ? 's' : ''} en trop ignorée${extra > 1 ? 's' : ''}.`,
        });
      }
    }
    for (const c of cards) ctx.searchCardUrls.add(c.url);
    if (outOfSearchNote) {
      await reportCrawlStatus(ctx, {
        current_action: `Page ${page} : ${cards.length} résultat${cards.length > 1 ? 's' : ''} de votre recherche · ${outOfSearchNote}.`,
      });
    }
    if (!cards.length && outOfSearchNote) {
      // Plus aucun résultat de la recherche : seuls restent des programmes « à proximité » ou sponsorisés
      await reportCrawlStatus(ctx, {
        current_action: `Fin des résultats de votre recherche (page ${page}) · ${outOfSearchNote}.`,
      });
      break;
    }
    if (!cards.length) {
      if (filteredOut > 0 && scanRes.hasNextPage && page < pageCap) {
        // Page sans aucun T2 (toutes les cartes sont d'autres typologies) : on passe directement à la suivante
        await reportCrawlStatus(ctx, {
          pages_done: page,
          current_action: `Page ${page} : ${filteredOut} annonce${filteredOut > 1 ? 's' : ''} hors T2 ignorée${filteredOut > 1 ? 's' : ''}.`,
        });
        const target = scanRes.nextPageHref;
        if (!target || !isAllowedCrawlUrl(target)) break;
        await chrome.tabs.update(ctx.searchTabId, { url: target });
        continue;
      }
      await reportCrawlStatus(ctx, {
        current_action: `Aucune annonce individuelle détectée sur la page ${page}.`,
      });
      break;
    }
    if (filteredOut > 0) {
      await reportCrawlStatus(ctx, {
        current_action: `Page ${page} : ${cards.length} annonce${cards.length > 1 ? 's' : ''} T2 à analyser, ${filteredOut} hors T2 ignorée${filteredOut > 1 ? 's' : ''}.`,
      });
    }

    // Garde-fou anti-boucle : si aucune carte inédite sur une page suivante, on a atteint la fin
    const unseenOnPage = cards.filter((c) => !ctx.visitedUrls.has(c.url));
    if (page > 1 && unseenOnPage.length === 0) {
      await reportCrawlStatus(ctx, {
        current_action: `Fin des résultats atteinte (toutes les annonces de la page ${page} ont déjà été parcourues).`,
      });
      break;
    }

    // Signature de page = première fiche AVANT filtrage (identique à CRAWL_GET_PAGE_SIGNATURE)
    const prevFirstCardUrl = scanRes.firstCardUrl || cards[0]?.url || '';

    let cardPos = 0;
    for (const card of cards) {
      cardPos += 1;
      if (ctx.stopRequested || ctx.windowClosed) break;
      if (!unlimitedListings && ctx.job.captured_count >= ctx.job.max_listings) break;
      if (!(await waitWhilePaused(ctx, ctx.searchTabId))) break;

      if (ctx.visitedUrls.has(card.url)) continue;
      ctx.visitedUrls.add(card.url);
      // Lien d'annonce hors portail reconnu (page piégée, redirection) : jamais ouvert
      if (!isAllowedCrawlUrl(card.url)) continue;

      if (ctx.job.skip_known && ctx.knownUrls.has(card.url)) {
        await reportCrawlStatus(ctx, {
          skipped_count: (ctx.job.skipped_count || 0) + 1,
          current_action: `Annonce déjà enregistrée ignorée (${card.priceText || 'doublon'}) — ${cardPos}/${cards.length}…`,
        });
        continue;
      }

      // 1. Surligner le prix de l'annonce sur la page de résultats
      const progressTxt = unlimitedListings
        ? `${cardPos}/${cards.length} (${fmtPage(page)})`
        : `${ctx.job.captured_count + 1}/${ctx.job.max_listings}`;
      await reportCrawlStatus(ctx, {
        current_action: `Ouverture annonce (${card.priceText || 'prix'}) — ${progressTxt}…`,
      });
      try {
        await chrome.tabs.update(ctx.searchTabId, { active: true });
        await sendTabMessageWithRetry(
          ctx.searchTabId,
          { type: 'CRAWL_HIGHLIGHT_CARD', idx: card.idx, hud: ctx.job },
          2
        );
      } catch (_) {}
      await sleep(500);

      if (ctx.stopRequested || ctx.windowClosed) break;

      // 2. Ouvrir l'annonce dans un onglet dédié de la même fenêtre
      let detailTab = null;
      try {
        detailTab = await chrome.tabs.create({
          windowId: ctx.windowId,
          url: card.url,
          active: true,
        });
        ctx.activeTabId = detailTab.id;
        await waitForTabComplete(detailTab.id);
        await sleep(1400);

        let capRes = null;
        while (!ctx.stopRequested && !ctx.windowClosed) {
          capRes = await sendTabMessageWithRetry(detailTab.id, {
            type: 'CRAWL_CAPTURE_DETAIL',
            buyType,
            priceCaps: ctx.job.price_caps || null,
            hud: ctx.job,
          });
          if (capRes?.captcha) {
            await reportCrawlStatus(ctx, {
              status: 'paused_captcha',
              current_action: 'Vérification humaine sur la fiche — complétez-la puis cliquez sur « Reprendre ».',
            });
            await pushHud(ctx, detailTab.id);
            const resumed = await waitWhilePaused(ctx, detailTab.id);
            if (!resumed) break;
            await sleep(1200);
            continue;
          }
          break;
        }

        if (capRes?.captured) {
          ctx.knownUrls.add(card.url);
          if (capRes.created) {
            await reportCrawlStatus(ctx, {
              captured_count: (ctx.job.captured_count || 0) + 1,
              current_action: `Ajoutée (${capRes.score ?? '?'}/100) : ${capRes.title || 'Annonce'}`,
            });
          } else {
            await reportCrawlStatus(ctx, {
              merged_count: (ctx.job.merged_count || 0) + 1,
              current_action: `Doublon fusionné / mis à jour : ${capRes.title || 'Annonce'}`,
            });
          }
        } else if (!ctx.stopRequested) {
          await reportCrawlStatus(ctx, {
            skipped_count: (ctx.job.skipped_count || 0) + 1,
            current_action: `Fiche ignorée (${capRes?.reason || 'incomplète'})`,
          });
        }
      } catch (_) {
        // Onglet fermé ou page inaccessible — on comptabilise proprement et on continue
        if (!ctx.stopRequested && !ctx.windowClosed) {
          await reportCrawlStatus(ctx, {
            skipped_count: (ctx.job.skipped_count || 0) + 1,
            current_action: 'Fiche inaccessible ou fermée — passage à la suivante…',
          });
        }
      } finally {
        if (detailTab?.id) {
          chrome.tabs.remove(detailTab.id).catch(() => {});
        }
        ctx.activeTabId = ctx.searchTabId;
      }

      if (ctx.stopRequested || ctx.windowClosed) break;
      if (!unlimitedListings && ctx.job.captured_count >= ctx.job.max_listings) break;

      // Rythme respectueux entre deux annonces
      await humanDelay(2100, 3400);
    }

    await reportCrawlStatus(ctx, { pages_done: page });

    if (ctx.stopRequested || ctx.windowClosed) break;
    if (!unlimitedListings && ctx.job.captured_count >= ctx.job.max_listings) break;
    if (page >= pageCap || !scanRes.hasNextPage) break;

    // 3. Passage fiable à la page suivante (gère les SPA Next.js SeLoger & Leboncoin + fallback URL explicite)
    await reportCrawlStatus(ctx, {
      current_action: `Passage à la ${fmtPage(page + 1)}…`,
    });
    try {
      const tabInfo = await chrome.tabs.get(ctx.searchTabId);
      const prevUrl = tabInfo.url || '';
      await chrome.tabs.update(ctx.searchTabId, { active: true });
      const nextRes = await sendTabMessageWithRetry(ctx.searchTabId, {
        type: 'CRAWL_GO_NEXT_PAGE',
        currentPage: page,
      });

      // Attend réellement le renouvellement des cartes dans le DOM (SPA SeLoger / Leboncoin) ou la navigation ;
      // sans clic (SeLoger Neuf, pagination introuvable), on navigue directement vers l'URL de la page suivante.
      let transition = nextRes?.clicked
        ? await waitForPageCardsChange(ctx.searchTabId, prevFirstCardUrl, 5500)
        : { changed: false, captcha: false };
      if (!transition.changed) {
        const targetUrl =
          nextRes?.href ||
          scanRes.nextPageHref ||
          buildFallbackNextPageUrl(prevUrl, page + 1);
        if (targetUrl && targetUrl !== prevUrl && isAllowedCrawlUrl(targetUrl)) {
          await chrome.tabs.update(ctx.searchTabId, { url: targetUrl });
          await waitForTabComplete(ctx.searchTabId);
          transition = await waitForPageCardsChange(ctx.searchTabId, prevFirstCardUrl, 6500);
        }
      } else {
        await waitForTabComplete(ctx.searchTabId);
      }
      await sleep(900);
    } catch (_) {
      break;
    }
  }

  ctx.finished = true;
  const newN = ctx.job.captured_count || 0;
  const mergedN = ctx.job.merged_count || 0;
  const mergedSuffix = mergedN > 0 ? `, ${mergedN} doublon${mergedN > 1 ? 's' : ''}` : '';
  if (ctx.stopRequested) {
    await reportCrawlStatus(ctx, {
      status: 'stopped',
      current_action: `Collecte arrêtée (${newN} nouvelle${newN > 1 ? 's' : ''}${mergedSuffix}).`,
    });
    await pushHud(ctx, ctx.searchTabId);
  } else {
    await reportCrawlStatus(ctx, {
      status: 'completed',
      current_action: `Collecte terminée : ${newN} nouvelle${newN > 1 ? 's' : ''}${mergedSuffix} (${ctx.job.pages_done} page${ctx.job.pages_done > 1 ? 's' : ''})${describeAnnouncedShortfall(ctx)}.`,
    });
    await pushHud(ctx, ctx.searchTabId);
    if (ctx.job.close_when_done && !ctx.windowClosed) {
      await sleep(1600);
      chrome.windows.remove(ctx.windowId).catch(() => {});
    }
  }
}
