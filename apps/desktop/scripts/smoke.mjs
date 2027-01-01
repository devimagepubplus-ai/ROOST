#!/usr/bin/env node
/* Test fumée ROOST Desktop.
 *
 * Lance l'application réelle (Electron) en mode headless, pilote son
 * interface via le protocole de débogage Chrome (CDP), puis vérifie
 * qu'une vraie page se charge dans une vue d'onglet :
 *   1. création d'un onglet normal + chargement (page locale) ;
 *   2. navigation dans l'onglet existant ;
 *   3. onglet privé (session éphémère) ;
 *   4. vraie page HTTPS distante (https://example.com, certificat réel).
 *
 * Utilisation :
 *   node apps/desktop/scripts/smoke.mjs                      (app non packagée)
 *   ROOST_SMOKE_PACKAGED=1 ROOST_SMOKE_BIN=/chemin/binaire \
 *     node apps/desktop/scripts/smoke.mjs                    (app packagée)
 *
 * Sur Linux, lancer sous xvfb-run. Code de sortie 0 = succès.
 */
import http from 'node:http';
import { spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import WebSocket from 'ws';

const requireModern = createRequire(import.meta.url);
const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const desktopDir = path.resolve(scriptDir, '..');
const DEBUG_PORT = 9222;
// Délai packagé plus large : extraction AppImage + premier lancement
// peuvent être lents sur les runners partagés.
const DEADLINE_MS = process.env.ROOST_SMOKE_PACKAGED === '1' ? 240000 : 150000;
let appLogTail = '';
let childExitCode = null;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function fail(message) {
  throw new Error(message);
}

/* Journal de résultat (écrit dans $ROOST_SMOKE_RESULT pour la CI). */
const resultLines = [];
function annotate(level, text) {
  const clean = String(text).replace(/[\r\n]+/g, ' ').slice(0, 2000);
  console.log(`::${level}::${clean}`);
}
function note(line) {
  resultLines.push(line);
  console.log(`[smoke] ${line}`);
  annotate('notice', line);
}
function writeResult(verdict) {
  const content = [...resultLines, `VERDICT: ${verdict}`].join('\n') + '\n';
  const outPath = process.env.ROOST_SMOKE_RESULT || '';
  if (outPath) {
    try {
      fs.writeFileSync(outPath, content);
    } catch {
      /* ignore */
    }
  }
  try {
    fs.appendFileSync(path.join(os.tmpdir(), 'roost-smoke-result.txt'), content);
  } catch {
    /* ignore */
  }
}

/* ---------- Serveur de test local ---------- */
let server = null;
let baseUrl = '';
function startTestServer() {
  return new Promise((resolve) => {
    server = http.createServer((req, res) => {
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
      if (req.url === '/two') {
        res.end(
          '<!doctype html><title>ROOSTSMOKE2</title><body><h1>SMOKE_OK_2</h1></body>'
        );
      } else {
        res.end(
          '<!doctype html><title>ROOSTSMOKEOK</title><body><h1>SMOKE_OK_1</h1><p>page de test roost</p></body>'
        );
      }
    });
    server.listen(0, '127.0.0.1', () => {
      baseUrl = `http://127.0.0.1:${server.address().port}`;
      resolve();
    });
  });
}

/* ---------- Client CDP minimal ---------- */
async function listTargets() {
  const res = await fetch(`http://127.0.0.1:${DEBUG_PORT}/json/list`);
  if (!res.ok) fail(`CDP /json/list HTTP ${res.status}`);
  return res.json();
}

class Cdp {
  constructor(wsUrl) {
    this.wsUrl = wsUrl;
    this.id = 0;
    this.pending = new Map();
    this.ws = null;
  }
  async connect() {
    this.ws = new WebSocket(this.wsUrl);
    await new Promise((resolve, reject) => {
      this.ws.on('open', resolve);
      this.ws.on('error', reject);
    });
    this.ws.on('message', (data) => {
      const msg = JSON.parse(data.toString());
      if (msg.id && this.pending.has(msg.id)) {
        const { resolve, reject } = this.pending.get(msg.id);
        this.pending.delete(msg.id);
        if (msg.error) reject(new Error(JSON.stringify(msg.error)));
        else resolve(msg.result);
      }
    });
  }
  send(method, params = {}) {
    const id = ++this.id;
    this.ws.send(JSON.stringify({ id, method, params }));
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }
  async evaluate(expression) {
    const res = await this.send('Runtime.evaluate', {
      expression,
      awaitPromise: true,
      returnByValue: true
    });
    if (res.exceptionDetails) {
      fail(
        `évaluation échouée [${expression.slice(0, 80)}…] -> ${JSON.stringify(
          res.exceptionDetails
        ).slice(0, 400)}`
      );
    }
    return res.result ? res.result.value : undefined;
  }
  close() {
    try {
      this.ws?.close();
    } catch {
      /* ignore */
    }
  }
}

async function waitFor(label, deadline, fn) {
  let lastErr = '';
  while (Date.now() < deadline) {
    try {
      const v = await fn();
      if (v) return v;
    } catch (e) {
      lastErr = e.message;
    }
    if (childExitCode !== null) {
      fail(
        `processus app terminé (code ${childExitCode}) avant « ${label} » ⇢ ${appLogTail.trim().slice(-350)}`
      );
    }
    await sleep(500);
  }
  fail(
    `délai dépassé : ${label}${lastErr ? ` (${lastErr})` : ''} ⇢ ${appLogTail.trim().slice(-350)}`
  );
  return null;
}

function electronBinary() {
  const env = process.env.ROOST_SMOKE_BIN;
  if (env) return env;
  const p = requireModern('electron');
  if (typeof p !== 'string') {
    fail('binaire Electron introuvable (lancer node_modules/electron/install.js)');
  }
  return p;
}

/* ---------- Scénario ---------- */
async function main() {
  const deadline = Date.now() + DEADLINE_MS;
  await startTestServer();
  const url1 = `${baseUrl}/`;
  const url2 = `${baseUrl}/two`;
  console.log(`[smoke] serveur de test : ${baseUrl}`);

  const packaged = process.env.ROOST_SMOKE_PACKAGED === '1';
  const bin = electronBinary();
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), 'roost-smoke-'));
  const args = [];
  if (!packaged) args.push(desktopDir);
  args.push(
    `--remote-debugging-port=${DEBUG_PORT}`,
    '--no-sandbox',
    '--disable-gpu',
    '--disable-dev-shm-usage',
    `--user-data-dir=${userData}`
  );
  // Packagé : pas de zygote. Sur les runners Ubuntu 24.04 récents, la
  // création de namespaces du zygote est refusée (AppArmor) et le binaire
  // packagé reste muet avant l'ouverture du port DevTools (--single-process
  // contourne aussi les sous-processus sandboxés). Test uniquement.
  if (packaged) args.push('--no-zygote', '--single-process');
  if (process.platform !== 'linux') args.push('--ozone-platform=headless');
  console.log(`[smoke] lancement : ${bin} ${args.join(' ')}`);

  const child = spawn(bin, args, { stdio: ['ignore', 'pipe', 'pipe'] });
  appLogTail = '';
  childExitCode = null;
  const onData = (d) => {
    const s = d.toString();
    appLogTail = (appLogTail + s).slice(-4000);
    process.stdout.write(`[app] ${s}`);
  };
  child.stdout.on('data', onData);
  child.stderr.on('data', onData);
  child.on('error', (e) => console.error(`[smoke] erreur spawn : ${e.message}`));
  child.on('exit', (code) => {
    childExitCode = code;
  });

  try {
    const shellTarget = await waitFor('fenêtre principale', deadline, async () => {
      const targets = await listTargets();
      return targets.find(
        (t) => t.type === 'page' && (t.url || '').includes('index.html')
      );
    });
    console.log(`[smoke] interface détectée : ${shellTarget.url}`);

    const shell = new Cdp(shellTarget.webSocketDebuggerUrl);
    await shell.connect();
    await shell.send('Runtime.enable');

    const bridgeType = await shell.evaluate('typeof window.roost?.createTab');
    if (bridgeType !== 'function') {
      fail(
        `pont Electron absent (window.roost.createTab = ${bridgeType}) — preload en cause ?`
      );
    }
    console.log('[smoke] pont Electron OK');

    const findView = async (url, excludeIds) => {
      const targets = await listTargets();
      return targets.find(
        (t) =>
          t.id !== shellTarget.id && !excludeIds.has(t.id) && (t.url || '') === url
      );
    };

    const assertViewContent = async (label, target, title, marker, subDeadline) => {
      const cdp = new Cdp(target.webSocketDebuggerUrl);
      await cdp.connect();
      try {
        await cdp.send('Runtime.enable');
        await waitFor(label, subDeadline ?? deadline, async () => {
          const v = await cdp.evaluate(
            `document.title === ${JSON.stringify(title)} && ` +
              `(document.body?.innerText || '').includes(${JSON.stringify(marker)})`
          );
          return v === true;
        });
      } finally {
        cdp.close();
      }
    };

    // 1) Onglet normal : création + chargement réel
    await shell.evaluate(
      `(async () => { await window.roost.createTab('smoke1', ${JSON.stringify(url1)}); ` +
        `await window.roost.activateTab('smoke1', ${JSON.stringify(url1)}, {x:0,y:0,width:1200,height:700}); })()`
    );
    const view1 = await waitFor('vue onglet normal', deadline, () =>
      findView(url1, new Set())
    );
    console.log(`[smoke] vue créée (onglet normal) : ${view1.url}`);
    await assertViewContent('contenu page 1', view1, 'ROOSTSMOKEOK', 'SMOKE_OK_1');
    note('PASS 1/4 : page chargée dans un onglet normal');

    // 2) Navigation dans l'onglet existant
    await shell.evaluate(`window.roost.navigate('smoke1', ${JSON.stringify(url2)})`);
    const view2 = await waitFor('vue après navigation', deadline, () =>
      findView(url2, new Set())
    );
    await assertViewContent('contenu page 2', view2, 'ROOSTSMOKE2', 'SMOKE_OK_2');
    note('PASS 2/4 : navigation dans l’onglet existant');

    // 3) Onglet privé (session éphémère)
    await shell.evaluate(
      `(async () => { await window.roost.createTab('smokepriv', ${JSON.stringify(url1)}, true); ` +
        `await window.roost.activateTab('smokepriv', ${JSON.stringify(url1)}, {x:0,y:0,width:1200,height:700}); })()`
    );
    const viewPriv = await waitFor('vue onglet privé', deadline, () =>
      findView(url1, new Set([view1.id, view2.id]))
    );
    await assertViewContent(
      'contenu page privée',
      viewPriv,
      'ROOSTSMOKEOK',
      'SMOKE_OK_1'
    );
    note('PASS 3/4 : onglet privé (session éphémère)');

    // 4) Vraie page HTTPS distante (certificat réel) : attrape les erreurs
    //    de vérification de certificat et les blocages réseau profonds.
    const httpsUrl = 'https://example.com/';
    await shell.evaluate(
      `(async () => { await window.roost.createTab('smokehttps', ${JSON.stringify(httpsUrl)}); ` +
        `await window.roost.activateTab('smokehttps', ${JSON.stringify(httpsUrl)}, {x:0,y:0,width:1200,height:700}); })()`
    );
    const httpsDeadline = Math.min(deadline, Date.now() + 60000);
    const viewHttps = await waitFor('vue HTTPS', httpsDeadline, () =>
      findView(httpsUrl, new Set())
    );
    try {
      // Marqueur de corps vide : seul le titre fait foi (example.com a
      // changé le texte de sa page ; « Example Domain » n'y figure plus).
      await assertViewContent(
        'contenu HTTPS (example.com)',
        viewHttps,
        'Example Domain',
        '',
        httpsDeadline
      );
    } catch (httpsErr) {
      // État réel de la page en échec (page d'erreur Chromium éventuelle).
      const cdp2 = new Cdp(viewHttps.webSocketDebuggerUrl);
      try {
        await cdp2.connect();
        await cdp2.send('Runtime.enable');
        const state = await cdp2.evaluate(
          'JSON.stringify({href: location.href, title: document.title, ' +
            "text: (document.body?.innerText || '').slice(0, 400), " +
            "html: document.documentElement.outerHTML.slice(0, 300)})"
        );
        annotate('error', `HTTPS page state: ${state}`);
      } catch (e2) {
        annotate('error', `HTTPS page state unreadable: ${e2.message}`);
      } finally {
        cdp2.close();
      }
      throw httpsErr;
    }
    note('PASS 4/4 : page HTTPS réelle chargée (certificat accepté)');

    shell.close();
    writeResult('PASS');
    console.log('[smoke] SMOKE PASS — toutes les vérifications ont réussi');
  } catch (e) {
    console.error(`[smoke] SMOKE FAIL : ${e.message}`);
    writeResult(`FAIL: ${e.message}`);
    annotate('error', `SMOKE FAIL: ${e.message}`);
    const allLines = appLog.split('\n').filter((l) => l.trim());
    const interesting = allLines
      .filter((l) => /smokehttps|loadURL|échec|ERR_|chargement terminé/.test(l))
      .slice(-25);
    const toShow = interesting.length ? interesting : allLines.slice(-18);
    for (const line of toShow) annotate('warning', `app: ${line}`);
    try {
      const targets = await listTargets();
      console.error(
        `[smoke] cibles CDP restantes : ${JSON.stringify(
          targets.map((t) => ({ type: t.type, url: t.url }))
        )}`
      );
    } catch {
      /* ignore */
    }
    console.error('[smoke] dernières lignes du journal de l’app :');
    console.error(appLog.split('\n').slice(-40).join('\n'));
    process.exitCode = 1;
  } finally {
    try {
      child.kill('SIGKILL');
    } catch {
      /* ignore */
    }
    server?.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
}

main();
