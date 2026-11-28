const toggle = document.getElementById('toggle-enabled');
const hint = document.getElementById('switch-hint');
const connStatus = document.getElementById('conn-status');
const tokenInput = document.getElementById('input-token');
const lastContent = document.getElementById('last-content');

function renderToggle(isOn) {
  toggle.checked = isOn;
  hint.textContent = isOn
    ? 'Activée — capture automatique des annonces'
    : 'Désactivée (aucune lecture)';
}

function renderLastCapture(lc) {
  if (!lc) return;
  const walk = lc.walkMinutes != null ? `${Math.round(lc.walkMinutes)} min (${lc.station})` : 'Adresse à confirmer';
  lastContent.innerHTML = `<strong>${lc.title}</strong><br>Score <strong>${lc.score}/100</strong> · ${walk}`;
}

chrome.storage.local.get(['enabled', 'localToken', 'lastCapture'], (res) => {
  renderToggle(Boolean(res.enabled));
  if (res.localToken) tokenInput.value = res.localToken;
  renderLastCapture(res.lastCapture);
});

chrome.runtime.sendMessage({ type: 'CHECK_HEALTH' }, (resp) => {
  if (resp?.ok) {
    connStatus.textContent = `Connecté à Maxence-Immo (${resp.data.listings_count} biens)`;
    connStatus.className = 'sub ok';
  } else {
    connStatus.textContent = 'App Windows Maxence-Immo fermée';
    connStatus.className = 'sub err';
  }
});

toggle.addEventListener('change', async () => {
  await chrome.storage.local.set({ enabled: toggle.checked });
  renderToggle(toggle.checked);
});

document.getElementById('btn-save-token').addEventListener('click', async () => {
  await chrome.storage.local.set({ localToken: tokenInput.value.trim() });
  const btn = document.getElementById('btn-save-token');
  btn.textContent = 'Jeton enregistré ✓';
  setTimeout(() => (btn.textContent = 'Enregistrer le jeton'), 1800);
});

document.getElementById('btn-capture-now').addEventListener('click', async () => {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id) {
    chrome.tabs.sendMessage(tab.id, { type: 'FORCE_CAPTURE' });
    window.close();
  }
});
