const DEFAULT_ENDPOINT = 'http://127.0.0.1:8787';

let activeCrawl = null;

async function updateBadge(enabled) {
  await chrome.action.setBadgeText({ text: enabled ? 'ON' : 'OFF' });
  await chrome.action.setBadgeBackgroundColor({
    color: enabled ? '#18794E' : '#64748B',
  });
}

chrome.runtime.onInstalled.addListener(async () => {
  const stored = await chrome.storage.local.get(['enabled', 'endpoint']);
  const enabled = Boolean(stored.enabled);
  if (!stored.endpoint) {
    await chrome.storage.local.set({ endpoint: DEFAULT_ENDPOINT, enabled: false });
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
  if (msg?.type === 'INGEST_LISTING') {
    handleIngest(msg.payload)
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
  if (msg?.type === 'START_CRAWL_JOB' && msg.jobId) {
    startCrawlJob(msg.jobId, msg.endpoint || DEFAULT_ENDPOINT, sender?.tab?.id)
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

async function handleHealth() {
  const { endpoint } = await chrome.storage.local.get(['endpoint']);
  const base = (endpoint || DEFAULT_ENDPOINT).replace(/\/+$/, '');
  const resp = await fetch(`${base}/api/health`);
  if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
  return resp.json();
}

async function handleIngest(payload) {
  const { endpoint, localToken } = await chrome.storage.local.get(['endpoint', 'localToken']);
  const base = (endpoint || DEFAULT_ENDPOINT).replace(/\/+$/, '');
  const headers = { 'Content-Type': 'application/json' };
  if (localToken && localToken.trim()) {
    headers['X-Local-Token'] = localToken.trim();
  }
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
    const resp = await fetch(`${ctx.base}/api/crawl/${encodeURIComponent(ctx.job.id)}/status`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
    const resp = await fetch(`${ctx.base}/api/crawl/${encodeURIComponent(ctx.job.id)}`);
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
    await fetch(`${ctx.base}/api/crawl/${encodeURIComponent(ctx.job.id)}/control`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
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
      clearTimeout(to);
      resolve(ok);
    };
    const onUpdated = (id, info) => {
      if (id === tabId && info.status === 'complete') {
        finish(true);
      }
    };
    const to = setTimeout(() => finish(true), timeoutMs);
    chrome.tabs.onUpdated.addListener(onUpdated);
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

async function startCrawlJob(jobId, endpoint, launchTabId) {
  const base = (endpoint || DEFAULT_ENDPOINT).replace(/\/+$/, '');
  const resp = await fetch(`${base}/api/crawl/${encodeURIComponent(jobId)}`);
  if (!resp.ok) throw new Error(`Collecte introuvable (HTTP ${resp.status})`);
  const detail = await resp.json();

  // Auto-appairage du jeton local si non encore configuré dans l'extension
  if (detail.local_token) {
    const stored = await chrome.storage.local.get(['localToken']);
    if (!stored.localToken || !stored.localToken.trim()) {
      await chrome.storage.local.set({ localToken: detail.local_token, endpoint: base });
    }
  }

  // Arrêter toute collecte précédente proprement
  if (activeCrawl && activeCrawl.job.id !== jobId) {
    activeCrawl.stopRequested = true;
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
    windowId: win.id,
    searchTabId,
    activeTabId: searchTabId,
    job: detail.job,
    knownUrls: new Set(detail.known_urls || []),
    visitedUrls: new Set(),
    stopRequested: false,
    windowClosed: false,
    finished: false,
  };
  activeCrawl = ctx;

  runCrawlLoop(ctx).catch(async (err) => {
    await reportCrawlStatus(ctx, {
      status: 'error',
      current_action: `Erreur collecte : ${err.message || String(err)}`,
    });
  });
}

async function runCrawlLoop(ctx) {
  const unlimitedListings = !ctx.job.max_listings || ctx.job.max_listings <= 0;
  const unlimitedPages = !ctx.job.max_pages || ctx.job.max_pages <= 0;
  const pageCap = unlimitedPages ? 50 : ctx.job.max_pages;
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

    const cards = scanRes.cards || [];
    if (!cards.length) {
      await reportCrawlStatus(ctx, {
        current_action: `Aucune annonce individuelle détectée sur la page ${page}.`,
      });
      break;
    }

    // Garde-fou anti-boucle : si aucune carte inédite sur une page suivante, on a atteint la fin
    const unseenOnPage = cards.filter((c) => !ctx.visitedUrls.has(c.url));
    if (page > 1 && unseenOnPage.length === 0) {
      await reportCrawlStatus(ctx, {
        current_action: `Fin des résultats atteinte (toutes les annonces de la page ${page} ont déjà été parcourues).`,
      });
      break;
    }

    let cardPos = 0;
    for (const card of cards) {
      cardPos += 1;
      if (ctx.stopRequested || ctx.windowClosed) break;
      if (!unlimitedListings && ctx.job.captured_count >= ctx.job.max_listings) break;
      if (!(await waitWhilePaused(ctx, ctx.searchTabId))) break;

      if (ctx.visitedUrls.has(card.url)) continue;
      ctx.visitedUrls.add(card.url);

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
        // Onglet fermé ou page inaccessible — on continue proprement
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

    // 3. Passage à la page suivante
    await reportCrawlStatus(ctx, {
      current_action: `Passage à la ${fmtPage(page + 1)}…`,
    });
    let prevUrl = '';
    try {
      const tabInfo = await chrome.tabs.get(ctx.searchTabId);
      prevUrl = tabInfo.url || '';
      await chrome.tabs.update(ctx.searchTabId, { active: true });
      const nextRes = await sendTabMessageWithRetry(ctx.searchTabId, {
        type: 'CRAWL_GO_NEXT_PAGE',
      });
      await sleep(1800);
      const afterTab = await chrome.tabs.get(ctx.searchTabId);
      if (nextRes?.href && afterTab.url === prevUrl) {
        await chrome.tabs.update(ctx.searchTabId, { url: nextRes.href });
      }
      await waitForTabComplete(ctx.searchTabId);
      await sleep(1500);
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
      current_action: `Collecte terminée : ${newN} nouvelle${newN > 1 ? 's' : ''}${mergedSuffix} (${ctx.job.pages_done} page${ctx.job.pages_done > 1 ? 's' : ''}).`,
    });
    await pushHud(ctx, ctx.searchTabId);
    if (ctx.job.close_when_done && !ctx.windowClosed) {
      await sleep(1600);
      chrome.windows.remove(ctx.windowId).catch(() => {});
    }
  }
}
