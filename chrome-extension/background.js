const DEFAULT_ENDPOINT = 'http://127.0.0.1:8787';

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

chrome.runtime.onMessage.addListener((msg, _sender, sendResponse) => {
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
