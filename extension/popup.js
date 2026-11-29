const toggle = document.getElementById('toggle-enabled');
const switchCard = document.querySelector('.switch-card');
const hint = document.getElementById('switch-hint');
const connStatus = document.getElementById('conn-status');
const tokenInput = document.getElementById('input-token');
const tokenStatus = document.getElementById('token-status');
const lastContent = document.getElementById('last-content');
const extVersionEl = document.getElementById('ext-version');
const updateBanner = document.getElementById('update-banner');
const updateBannerText = document.getElementById('update-banner-text');
const btnSaveToken = document.getElementById('btn-save-token');
const btnCaptureNow = document.getElementById('btn-capture-now');

const runningVersion = chrome.runtime.getManifest().version || '0.0.0';
if (extVersionEl) extVersionEl.textContent = `v${runningVersion}`;

let serverState = {
  connected: false,
  tokenChecked: false,
  tokenValid: false,
  listingsCount: 0,
};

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

function setHintState(text, tone = '') {
  hint.textContent = text;
  hint.className = tone ? `switch-hint ${tone}` : 'switch-hint';
}

function renderToggle(isOn, tokenVal = tokenInput.value) {
  toggle.checked = Boolean(isOn);
  const cleanTok = String(tokenVal || '').replace(/\s+/g, '');
  if (isOn) {
    if (!cleanTok) {
      setHintState('Activée — enregistrez votre jeton local ci-dessous !', 'warn');
    } else if (serverState.connected && !serverState.tokenValid) {
      setHintState('Activée — mais jeton refusé par Maxence-Immo !', 'err');
    } else {
      setHintState('Activée — capture automatique des annonces', 'ok');
    }
  } else {
    setHintState('Désactivée (aucune lecture)');
  }
}

function renderServerHealth(data, errText = null) {
  if (!data) {
    serverState = { connected: false, tokenChecked: false, tokenValid: false, listingsCount: 0 };
    connStatus.textContent = errText || 'App Windows Maxence-Immo fermée';
    connStatus.className = 'sub err';
    if (tokenStatus) {
      tokenStatus.textContent = 'App fermée — vérification du jeton impossible.';
      tokenStatus.className = 'token-status warn';
    }
    renderToggle(toggle.checked);
    return;
  }

  serverState = {
    connected: true,
    tokenChecked: Boolean(data.token_checked),
    tokenValid: Boolean(data.token_valid),
    listingsCount: Number(data.listings_count || 0),
  };

  if (serverState.tokenValid) {
    connStatus.textContent = `Connecté · Jeton vérifié ✓ (${serverState.listingsCount} biens)`;
    connStatus.className = 'sub ok';
    if (tokenStatus) {
      tokenStatus.textContent = 'Jeton vérifié et actif ✓';
      tokenStatus.className = 'token-status ok';
    }
  } else if (!serverState.tokenChecked) {
    connStatus.textContent = `Connecté (${serverState.listingsCount} biens) — jeton requis`;
    connStatus.className = 'sub warn';
    if (tokenStatus) {
      tokenStatus.textContent = 'Aucun jeton enregistré — copiez-le depuis Maxence-Immo.';
      tokenStatus.className = 'token-status warn';
    }
  } else {
    connStatus.textContent = 'Jeton local invalide ✗';
    connStatus.className = 'sub err';
    if (tokenStatus) {
      tokenStatus.textContent = 'Jeton refusé ✗ — recopiez le jeton affiché dans Maxence-Immo.';
      tokenStatus.className = 'token-status err';
    }
  }

  const diskVer = data.extension_version || data.version;
  if (isNewerVersion(diskVer, runningVersion) && updateBanner) {
    updateBannerText.textContent = `Mise à jour v${diskVer} prête (actuelle : v${runningVersion})`;
    updateBanner.classList.remove('hidden');
  }
  renderToggle(toggle.checked);
}

function renderLastCapture(lc) {
  if (!lc) return;
  const walk =
    lc.walkMinutes != null
      ? `${Math.round(lc.walkMinutes)} min (${escHtml(lc.station)})`
      : 'Adresse à confirmer';
  lastContent.innerHTML = `<strong>${escHtml(lc.title)}</strong><br>Score <strong>${escHtml(lc.score)}/100</strong> · ${walk}`;
}

function checkHealthNow() {
  chrome.runtime.sendMessage({ type: 'CHECK_HEALTH' }, (resp) => {
    if (chrome.runtime.lastError) {
      renderServerHealth(null, 'Service extension indisponible');
      return;
    }
    if (resp?.ok) {
      renderServerHealth(resp.data);
    } else {
      renderServerHealth(null, 'App Windows Maxence-Immo fermée');
    }
  });
}

// Charger le stockage AVANT CHECK_HEALTH pour éviter une condition de course sur tokenInput / toggle
chrome.storage.local.get(['enabled', 'localToken', 'lastCapture'], (res) => {
  if (res.localToken) tokenInput.value = res.localToken;
  renderToggle(Boolean(res.enabled), res.localToken || '');
  renderLastCapture(res.lastCapture);
  checkHealthNow();
});

let toggleBusy = false;
function applyEnabledState(nextState) {
  if (toggleBusy) return;
  toggleBusy = true;
  const previous = !Boolean(nextState);
  const desired = Boolean(nextState);
  renderToggle(desired);
  chrome.runtime.sendMessage({ type: 'SET_ENABLED', enabled: desired }, (resp) => {
    toggleBusy = false;
    if (chrome.runtime.lastError || !resp?.ok) {
      toggle.checked = previous;
      setHintState('Erreur activation — rechargez l’extension (↻)', 'err');
      return;
    }
    renderToggle(resp.enabled);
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

function saveAndVerifyToken() {
  const cleanToken = tokenInput.value.replace(/\s+/g, '');
  tokenInput.value = cleanToken;
  btnSaveToken.disabled = true;
  btnSaveToken.textContent = 'Vérification…';
  chrome.runtime.sendMessage({ type: 'VERIFY_TOKEN', token: cleanToken }, (resp) => {
    btnSaveToken.disabled = false;
    if (chrome.runtime.lastError || !resp?.ok) {
      renderServerHealth(null, 'App Windows Maxence-Immo fermée');
      btnSaveToken.textContent = 'App fermée (jeton sauvé)';
      setTimeout(() => (btnSaveToken.textContent = 'Enregistrer & vérifier'), 2000);
      return;
    }
    renderServerHealth(resp.data);
    btnSaveToken.textContent = resp.tokenValid ? 'Jeton vérifié ✓' : 'Jeton invalide ✗';
    setTimeout(() => (btnSaveToken.textContent = 'Enregistrer & vérifier'), 2200);
  });
}

btnSaveToken.addEventListener('click', saveAndVerifyToken);
tokenInput.addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') {
    ev.preventDefault();
    saveAndVerifyToken();
  }
});

btnCaptureNow.addEventListener('click', () => {
  btnCaptureNow.disabled = true;
  btnCaptureNow.textContent = 'Capture en cours…';
  chrome.runtime.sendMessage({ type: 'FORCE_CAPTURE_ACTIVE_TAB' }, (resp) => {
    btnCaptureNow.disabled = false;
    if (chrome.runtime.lastError || !resp?.ok) {
      btnCaptureNow.textContent = 'Capturer cette page maintenant';
      setHintState(resp?.reason || 'Page non capturable.', 'warn');
      return;
    }
    window.close();
  });
});

const reloadHandler = () => {
  chrome.runtime.reload();
};
document.getElementById('btn-reload-update')?.addEventListener('click', reloadHandler);
document.getElementById('btn-reload-ext')?.addEventListener('click', reloadHandler);
