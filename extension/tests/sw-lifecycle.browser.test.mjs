// Test navigateur de bout en bout : l'extension réelle est chargée dans Chromium, une collecte assistée démarre
// contre une application simulée (serveur HTTP local), puis Chrome arrête le service worker en pleine collecte
// (ce qu'il fait après ~30 s d'inactivité, ou lors d'un rechargement / d'une mise à jour de l'extension).
// Attendu : au réveil suivant, la collecte est close (« error » + motif) dans l'application et le bandeau de la
// fenêtre de collecte le dit, au lieu de rester « en cours » indéfiniment.
// Isolation réseau : portail simulé par context.route, et Chromium ne peut joindre que 127.0.0.1.
// Sans Playwright ou sans Chromium complet (ex. CI), le test est ignoré.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import vm from 'node:vm';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

let chromium = null;
try {
  const require = createRequire(import.meta.url);
  ({ chromium } = require('playwright'));
} catch (_) {
  chromium = null;
}

const EXTENSION_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const JOB_ID = 'job-sw-lifecycle';
const SEARCH_URL = 'https://www.selogerneuf.com/recherche/?localities=AD08FR36705&nb_pieces=2';
const ACTIVE = new Set(['pending', 'running', 'paused', 'paused_captcha']);

const card = (id, name) => `
  <li class="list-item">
    <article class="ProgramCard">
      <a href="https://www.selogerneuf.com/program/${id}/"><img alt="" /></a>
      <div><a href="https://www.selogerneuf.com/program/${id}/"><h3>${name}</h3></a></div>
      <div>Appartement 2 pièces</div>
      <span class="price">165 000 €</span>
    </article>
  </li>`;
const RESULTS = `<!doctype html><html lang="fr"><head><meta charset="utf-8"><title>Programmes neufs</title></head>
<body><main>
  <div class="results-head"><h1><span>3 programmes</span> <span class="lots">5 lots</span></h1>
  <p>Programme neuf : achat immobilier neuf 2 pièces à Bussy-Saint-Georges</p></div>
  <ul class="results">${card(700001, 'Alpha')}${card(700002, 'Beta')}${card(700003, 'Gamma')}</ul>
</main></body></html>`;

/** Application simulée : juste les routes de collecte utilisées par l'extension. */
function startFakeApp({ knownUrls = [] } = {}) {
  const state = {
    job: {
      id: JOB_ID,
      portal: 'SeLoger Neuf',
      url: SEARCH_URL,
      buy_type: 'all',
      price_caps: null,
      max_listings: 0,
      max_pages: 1,
      close_when_done: false,
      skip_known: true,
      status: 'pending',
      captured_count: 0,
      merged_count: 0,
      skipped_count: 0,
      pages_done: 0,
      current_page: 1,
      current_action: 'Ouverture de la fenêtre dédiée SeLoger Neuf…',
    },
    statusPosts: [],
  };
  const server = createServer((req, res) => {
    const url = new URL(req.url, 'http://127.0.0.1');
    const send = (code, body, type = 'application/json') => {
      res.writeHead(code, { 'Content-Type': type });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      if (req.method === 'GET' && url.pathname === '/crawl-launch') {
        return send(200, '<!doctype html><meta charset="utf-8"><title>Lancement</title><p id="status-msg">…</p>', 'text/html; charset=utf-8');
      }
      if (req.method === 'GET' && url.pathname === `/api/crawl/${JOB_ID}`) {
        return send(200, { job: state.job, local_token: '', known_urls: knownUrls });
      }
      if (req.method === 'POST' && url.pathname === `/api/crawl/${JOB_ID}/status`) {
        const patch = JSON.parse(raw || '{}');
        state.statusPosts.push(patch);
        if (state.job.status !== 'stopped') Object.assign(state.job, patch);
        else Object.assign(state.job, { ...patch, status: 'stopped' });
        return send(200, state.job);
      }
      if (req.method === 'GET' && url.pathname === '/api/health') return send(200, { ok: true });
      return send(404, 'introuvable', 'text/plain');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve({ server, state, base: `http://127.0.0.1:${server.address().port}` }));
  });
}

async function waitFor(check, what, timeoutMs) {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const v = await check();
    if (v) return v;
    if (Date.now() > deadline) throw new Error(`Délai dépassé : ${what}`);
    await new Promise((r) => setTimeout(r, 200));
  }
}

async function launchWithExtension() {
  const userDataDir = mkdtempSync(path.join(tmpdir(), 'mi-ext-'));
  try {
    const context = await chromium.launchPersistentContext(userDataDir, {
      channel: 'chromium', // nouveau mode headless : le seul qui charge les extensions
      headless: true,
      args: [
        `--disable-extensions-except=${EXTENSION_DIR}`,
        `--load-extension=${EXTENSION_DIR}`,
        '--no-proxy-server',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      ],
    });
    return { context, userDataDir };
  } catch (err) {
    rmSync(userDataDir, { recursive: true, force: true });
    return { error: err };
  }
}

test(
  'collecte : un arrêt du service worker en pleine collecte la clôt (application + bandeau) au réveil suivant',
  { skip: !chromium, timeout: 90000 },
  async (t) => {
    const app = await startFakeApp();
    const launched = await launchWithExtension();
    if (launched.error) {
      app.server.close();
      t.skip(`Chromium avec extensions indisponible : ${launched.error.message.split('\n')[0]}`);
      return;
    }
    const { context, userDataDir } = launched;
    const held = [];
    const external = [];
    try {
      await context.route('**/*', async (route) => {
        const u = new URL(route.request().url());
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return route.continue();
        if (u.hostname === '127.0.0.1') return route.continue();
        if (u.href === SEARCH_URL) {
          return route.fulfill({ contentType: 'text/html; charset=utf-8', body: RESULTS });
        }
        if (u.hostname === 'www.selogerneuf.com' && u.pathname.startsWith('/program/')) {
          held.push(route); // fiche qui ne finit pas de charger : la collecte est en plein travail
          return undefined;
        }
        external.push(u.hostname);
        return route.abort();
      });

      const sw = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
      const extensionId = sw.url().split('/')[2];

      const launch = await context.newPage();
      await launch.goto(`${app.base}/crawl-launch?job=${JOB_ID}`);
      await waitFor(
        () => app.state.job.status === 'running' && /Ouverture annonce/.test(app.state.job.current_action),
        'la collecte ouvre une fiche',
        40000
      );
      await waitFor(() => held.length > 0, 'chargement de la fiche', 10000);

      // Chrome arrête le service worker (inactivité, mémoire…) : la boucle de collecte meurt avec lui
      await sw.evaluate(() => {
        self.__instance = 'avant';
      });
      const cdpPage = await context.newPage();
      const cdp = await context.newCDPSession(cdpPage);
      await cdp.send('ServiceWorker.enable').catch(() => {});
      await cdp.send('ServiceWorker.stopAllWorkers');
      const { targetInfos } = await cdp.send('Target.getTargets');
      const target = targetInfos.find((x) => x.type === 'service_worker' && x.url.includes(extensionId));
      if (target) await cdp.send('Target.closeTarget', { targetId: target.targetId }).catch(() => {});
      await cdpPage.close();

      // Prochaine interaction (ouverture du popup) : nouveau service worker, sans la collecte en mémoire
      const popup = await context.newPage();
      await popup.goto(`chrome-extension://${extensionId}/popup.html`);

      const job = await waitFor(
        () => (ACTIVE.has(app.state.job.status) ? null : app.state.job),
        'la collecte interrompue est close dans l’application',
        20000
      );
      assert.equal(job.status, 'error');
      assert.match(job.current_action, /Collecte interrompue/);

      const sw2 = context.serviceWorkers().at(-1);
      assert.equal(await sw2.evaluate(() => self.__instance || 'nouvelle instance'), 'nouvelle instance');
      // La trace est effacée après la clôture ET la mise à jour du bandeau : on attend la condition, sans délai fixe
      await waitFor(
        async () =>
          (
            await sw2.evaluate(async () =>
              Object.keys(await chrome.storage.local.get(null)).filter((k) => k.startsWith('crawlRecord:'))
            )
          ).length === 0,
        'trace de collecte effacée une fois close',
        10000
      );

      const searchPage = context.pages().find((p) => p.url() === SEARCH_URL);
      assert.ok(searchPage, 'onglet de recherche toujours ouvert');
      const hud = await waitFor(
        () =>
          searchPage.evaluate(() => {
            const text = document.getElementById('maxence-immo-crawl-hud')?.shadowRoot?.textContent || '';
            return /COLLECTE INTERROMPUE/.test(text) ? text.replace(/\s+/g, ' ') : null;
          }),
        'bandeau « COLLECTE INTERROMPUE »',
        10000
      );
      assert.doesNotMatch(hud, /Pause|Reprendre/, 'plus de bouton de pilotage sur une collecte close');
      assert.deepEqual(external, [], 'aucune requête vers un site non simulé');
    } finally {
      for (const r of held) await r.abort().catch(() => {});
      await context.close().catch(() => {});
      app.server.close();
      rmSync(userDataDir, { recursive: true, force: true });
    }
  }
);

test(
  'collecte : la trace persistante existe pendant la collecte et disparaît quand elle se termine normalement',
  { skip: !chromium, timeout: 90000 },
  async (t) => {
    // Fiches déjà connues de l'application : la collecte les ignore et se termine sans en ouvrir aucune
    const app = await startFakeApp({
      knownUrls: [700001, 700002, 700003].map((id) => `https://www.selogerneuf.com/program/${id}/`),
    });
    const launched = await launchWithExtension();
    if (launched.error) {
      app.server.close();
      t.skip(`Chromium avec extensions indisponible : ${launched.error.message.split('\n')[0]}`);
      return;
    }
    const { context, userDataDir } = launched;
    const external = [];
    try {
      await context.route('**/*', (route) => {
        const u = new URL(route.request().url());
        if (u.protocol !== 'http:' && u.protocol !== 'https:') return route.continue();
        if (u.hostname === '127.0.0.1') return route.continue();
        if (u.href === SEARCH_URL) return route.fulfill({ contentType: 'text/html; charset=utf-8', body: RESULTS });
        external.push(u.hostname);
        return route.abort();
      });
      const sw = context.serviceWorkers()[0] || (await context.waitForEvent('serviceworker'));
      const records = () =>
        sw.evaluate(async () =>
          Object.keys(await chrome.storage.local.get(null)).filter((k) => k.startsWith('crawlRecord:'))
        );

      const launch = await context.newPage();
      await launch.goto(`${app.base}/crawl-launch?job=${JOB_ID}`);
      await waitFor(() => app.state.job.status === 'running', 'collecte démarrée', 30000);
      assert.deepEqual(await records(), [`crawlRecord:${JOB_ID}`], 'trace écrite au démarrage');

      await waitFor(() => !ACTIVE.has(app.state.job.status), 'fin de collecte', 40000);
      assert.equal(app.state.job.status, 'completed');
      await waitFor(async () => (await records()).length === 0, 'trace effacée en fin de collecte', 10000);
      assert.ok(
        !app.state.statusPosts.some((p) => /interrompue/i.test(p.current_action || '')),
        'jamais signalée comme interrompue'
      );
      assert.deepEqual(external, [], 'aucune requête vers un site non simulé');
    } finally {
      await context.close().catch(() => {});
      app.server.close();
      rmSync(userDataDir, { recursive: true, force: true });
    }
  }
);

test(
  'collecte : après un rechargement de l’extension, le bandeau orphelin est remplacé (texte seul, plus de pilotage)',
  { skip: !chromium, timeout: 60000 },
  async () => {
    // Fonction exécutée dans la page par chrome.scripting.executeScript : on la sérialise de la même façon
    const inert = new Proxy(function () {}, {
      get: (_t, prop) => (prop === 'then' ? undefined : inert),
      apply: () => Promise.resolve({}),
    });
    const sandbox = { URL, URLSearchParams, console, setTimeout, clearTimeout, chrome: inert, fetch: async () => ({ ok: false }) };
    vm.createContext(sandbox);
    vm.runInContext(readFileSync(path.join(EXTENSION_DIR, 'background.js'), 'utf8'), sandbox);
    const replaceSrc = sandbox.replaceStaleCrawlHud.toString();

    const browser = await chromium.launch();
    try {
      const page = await browser.newPage();
      await page.setContent('<!doctype html><html><body><main>Page du portail</main></body></html>');
      const run = (message) => page.evaluate(([src, msg]) => (0, eval)(`(${src})`)(msg), [replaceSrc, message]);
      assert.equal(await run('x'), false, 'sans bandeau : rien à remplacer');

      await page.evaluate(() => {
        const host = document.createElement('div');
        host.id = 'maxence-immo-crawl-hud';
        host.attachShadow({ mode: 'open' }).innerHTML =
          '<div>COLLECTE ASSISTÉE EN COURS</div><button>Pause</button><button>Arrêter</button>';
        document.documentElement.appendChild(host);
      });
      assert.equal(await run('Collecte interrompue : <img src=x onerror="window.__pwned=1"> relancez-la.'), true);
      const after = await page.evaluate(() => {
        const root = document.getElementById('maxence-immo-crawl-hud').shadowRoot;
        return {
          text: root.textContent,
          buttons: [...root.querySelectorAll('button')].map((b) => b.textContent),
          imgs: root.querySelectorAll('img').length,
          pwned: Boolean(window.__pwned),
        };
      });
      assert.match(after.text, /COLLECTE INTERROMPUE/);
      assert.match(after.text, /<img src=x/, 'le motif est affiché comme du texte');
      assert.equal(after.imgs, 0);
      assert.equal(after.pwned, false);
      assert.deepEqual(after.buttons, ['Fermer']);
      await page.evaluate(() => document.getElementById('maxence-immo-crawl-hud').shadowRoot.querySelector('button').click());
      assert.equal(await page.evaluate(() => Boolean(document.getElementById('maxence-immo-crawl-hud'))), false);
    } finally {
      await browser.close();
    }
  }
);
