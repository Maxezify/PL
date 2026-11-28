const toggle = document.getElementById('toggle-enabled');
const switchCard = document.querySelector('.switch-card');
const hint = document.getElementById('switch-hint');
const connStatus = document.getElementById('conn-status');
const tokenInput = document.getElementById('input-token');
const lastContent = document.getElementById('last-content');
const extVersionEl = document.getElementById('ext-version');
const updateBanner = document.getElementById('update-banner');
const updateBannerText = document.getElementById('update-banner-text');

const runningVersion = chrome.runtime.getManifest().version || '0.0.0';
if (extVersionEl) extVersionEl.textContent = `v${runningVersion}`;

function escHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function isNewerVersion(candidate, current) {
  if (!candidate || !current) return false;
  const a = String(candidate).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  const b = String(current).replace(/^v/i, '').split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < 3; i += 1) {
    if ((a[i] || 0) > (b[i] || 0)) return true;
    if ((a[i] || 0) < (b[i] || 0)) return false;
  }
  return false;
}

function renderToggle(isOn, tokenVal = tokenInput.value) {
  toggle.checked = Boolean(isOn);
  if (isOn) {
    if (!String(tokenVal || '').trim()) {
      hint.textContent = 'Activée — enregistrez votre jeton local ci-dessous !';
      hint.style.color = '#B45309';
    } else {
      hint.textContent = 'Activée — capture automatique des annonces';
      hint.style.color = '#18794E';
    }
  } else {
    hint.textContent = 'Désactivée (aucune lecture)';
    hint.style.color = '';
  }
}

function renderLastCapture(lc) {
  if (!lc) return;
  const walk =
    lc.walkMinutes != null
      ? `${Math.round(lc.walkMinutes)} min (${escHtml(lc.station)})`
      : 'Adresse à confirmer';
  lastContent.innerHTML = `<strong>${escHtml(lc.title)}</strong><br>Score <strong>${escHtml(lc.score)}/100</strong> · ${walk}`;
}

chrome.storage.local.get(['enabled', 'localToken', 'lastCapture'], (res) => {
  if (res.localToken) tokenInput.value = res.localToken;
  renderToggle(Boolean(res.enabled), res.localToken || '');
  renderLastCapture(res.lastCapture);
});

chrome.runtime.sendMessage({ type: 'CHECK_HEALTH' }, (resp) => {
  if (chrome.runtime.lastError) {
    connStatus.textContent = 'Service extension indisponible';
    connStatus.className = 'sub err';
    return;
  }
  if (resp?.ok) {
    connStatus.textContent = `Connecté à Maxence-Immo (${resp.data.listings_count} biens)`;
    connStatus.className = 'sub ok';
    const diskVer = resp.data.extension_version || resp.data.version;
    if (isNewerVersion(diskVer, runningVersion) && updateBanner) {
      updateBannerText.textContent = `Mise à jour v${diskVer} prête (actuelle : v${runningVersion})`;
      updateBanner.classList.remove('hidden');
    }
  } else {
    connStatus.textContent = 'App Windows Maxence-Immo fermée';
    connStatus.className = 'sub err';
  }
});

async function applyEnabledState(nextState) {
  renderToggle(nextState);
  await chrome.storage.local.set({ enabled: Boolean(nextState) });
  chrome.runtime.sendMessage({ type: 'SET_ENABLED', enabled: Boolean(nextState) }, () => {
    void chrome.runtime.lastError;
  });
}

toggle.addEventListener('change', () => {
  applyEnabledState(toggle.checked);
});

// Permet aussi de cliquer sur le texte de la carte ON/OFF pour basculer confortablement
switchCard?.addEventListener('click', (ev) => {
  if (ev.target.closest('label.toggle')) return;
  toggle.checked = !toggle.checked;
  applyEnabledState(toggle.checked);
});

document.getElementById('btn-save-token').addEventListener('click', async () => {
  const cleanToken = tokenInput.value.trim();
  await chrome.storage.local.set({ localToken: cleanToken });
  renderToggle(toggle.checked, cleanToken);
  const btn = document.getElementById('btn-save-token');
  btn.textContent = 'Jeton enregistré ✓';
  setTimeout(() => (btn.textContent = 'Enregistrer le jeton'), 1800);
});

document.getElementById('btn-capture-now').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'FORCE_CAPTURE_ACTIVE_TAB' }, () => {
    void chrome.runtime.lastError;
    window.close();
  });
});

const reloadHandler = () => {
  chrome.runtime.reload();
};
document.getElementById('btn-reload-update')?.addEventListener('click', reloadHandler);
document.getElementById('btn-reload-ext')?.addEventListener('click', reloadHandler);
