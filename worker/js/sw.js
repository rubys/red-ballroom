// Runs Red Ballroom in the browser: every page and score is answered by the app's WebAssembly
// build, so the judge sees no difference between online and offline.
//
// IndexedDB keeps two things: the tables judging reads, as the server sent them
// (GET /offline/{judge}/data), and what the judge has changed since, as final values. A cold start
// (the browser stops an idle worker) loads the first and applies the second. Whenever the server
// can be reached, the changes are posted (POST /offline/{judge}/changes); then the copy is loaded
// afresh and anything the judge changed meanwhile is applied on top. There is no queue: posting
// the same changes twice is harmless.
import { RedBallroom } from './assets/offline/red-ballroom.js';

const scope = new URL(self.registration.scope);
const base = scope.pathname.replace(/\/$/, '');
const judge = Number(new URL(self.location).searchParams.get('judge') ?? 0);
const WASM = `${base}/assets/offline/red-ballroom.wasm`;
const ASSETS = 'red-ballroom-assets';
// Paths the server answers itself, even when the app could: starting a heat is the emcee's.
const NETWORK = [/^\/offline\//, /^\/cable$/, /^\/_broadcast$/, /^\/sw\.js$/, /^\/event\/start_heat$/];
const REFRESH_MS = 15000;
const NO_CHANGES = '';

// IndexedDB: one store of named values: 'config', 'data' (the server's JSON, as bytes) and
// 'changes' (the judge's, as JSON text).
const idb = new Promise((resolve, reject) => {
  const open = indexedDB.open('red-ballroom', 2);
  open.onupgradeneeded = () => {
    const db = open.result;
    if (!db.objectStoreNames.contains('values')) db.createObjectStore('values');
    if (db.objectStoreNames.contains('queue')) db.deleteObjectStore('queue');
  };
  open.onsuccess = () => resolve(open.result);
  open.onerror = () => reject(open.error);
});

async function store(mode, fn) {
  const db = await idb;
  return new Promise((resolve, reject) => {
    const tx = db.transaction('values', mode);
    const req = fn(tx.objectStore('values'));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
  });
}
const getValue = key => store('readonly', s => s.get(key));
const putValue = (key, value) => store('readwrite', s => s.put(value, key));
const putValues = entries => store('readwrite', s => { for (const [k, v] of entries) s.put(v, k); });

// Whether changes() named anything: a score, a cleared score, or the judge's settings.
function anything(changes) {
  if (!changes) return false;
  const c = JSON.parse(changes);
  return c.scores.length > 0 || c.cleared.length > 0 || c.settings !== null;
}

// The app, and the judge's changes as last kept. Loaded once, however many requests ask at once.
let app = null;
let changes = NO_CHANGES;
let loading = null;
function theApp() {
  loading ??= (async () => {
    const cache = await caches.open(ASSETS);
    let wasm = await cache.match(WASM);
    if (!wasm) { await cache.add(WASM); wasm = await cache.match(WASM); }
    const rb = await RedBallroom.load(await wasm.arrayBuffer());
    const [data, config, kept] = await Promise.all([getValue('data'), getValue('config'), getValue('changes')]);
    if (!data || !config) throw new Error('no copy of the event in this browser yet');
    rb.open(new Uint8Array(data), { ...config, judge });
    if (anything(kept)) rb.apply(kept);
    changes = kept ?? NO_CHANGES;
    app = rb;
    return rb;
  })().catch(e => { loading = null; throw e; });
  return loading;
}

let lastRefresh = 0;

// Fetches the event from the server: its settings and the tables judging reads.
async function fetchCopy() {
  const [config, data] = await Promise.all([
    fetch(`${base}/offline/config`, { cache: 'no-store' }).then(r => { if (!r.ok) throw new Error(`config: ${r.status}`); return r.json(); }),
    fetch(`${base}/offline/${judge}/data`, { cache: 'no-store' }).then(r => { if (!r.ok) throw new Error(`data: ${r.status}`); return r.arrayBuffer(); }),
  ]);
  return { config: { config: config.config, head: config.head }, data, head: config.head };
}

// Loads a fresh copy and puts back whatever the judge changed that the server hasn't got. This
// runs with no await between reading `changes` and replacing the app, so no request answered
// meanwhile is lost.
async function replaceCopy(copy) {
  await putValues([['config', copy.config], ['data', copy.data]]);
  lastRefresh = Date.now();
  if (!app) return;
  app.open(new Uint8Array(copy.data), { ...copy.config, judge });
  if (anything(changes)) app.apply(changes);
  changes = app.changes();
  await putValue('changes', changes);
}

// Everything the pages' <head> names: stylesheets, scripts and the import map's modules.
async function precache(head) {
  const urls = new Set([WASM, `${base}/intertwingly.png`]);
  for (const m of head.matchAll(/(?:href|src)=["']([^"']+)["']/g)) urls.add(m[1]);
  const map = head.match(/<script type="importmap"[^>]*>([\s\S]*?)<\/script>/);
  if (map) for (const url of Object.values(JSON.parse(map[1]).imports ?? {})) urls.add(url);
  const cache = await caches.open(ASSETS);
  const local = [...urls].filter(u => new URL(u, scope).origin === scope.origin);
  await Promise.all(local.map(u => cache.add(u).catch(() => {})));
}

self.addEventListener('install', event => {
  event.waitUntil((async () => {
    const copy = await fetchCopy();
    await putValues([['config', copy.config], ['data', copy.data], ['changes', NO_CHANGES]]);
    lastRefresh = Date.now();
    await precache(copy.head);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

// Sends the judge's changes, if there are any, then refreshes the copy (at most every REFRESH_MS
// when there was nothing to send). Offline, it tries again after the next request.
let syncing = null;
function sync() {
  syncing ??= (async () => {
    try {
      await theApp();
      const sending = changes;
      if (anything(sending)) {
        let r;
        try {
          r = await fetch(`${base}/offline/${judge}/changes`, {
            method: 'POST', body: sending, headers: { 'Content-Type': 'application/json' },
          });
        } catch {
          return; // still offline
        }
        if (!r.ok) return;
        const result = await r.json();
        if (result.conflicts.length) console.warn('scores changed on the server too, kept this judge\'s:', result.conflicts);
      } else if (Date.now() - lastRefresh < REFRESH_MS) {
        return;
      }
      let copy;
      try { copy = await fetchCopy(); } catch { return; }
      await replaceCopy(copy);
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

async function answer(request) {
  const url = new URL(request.url);
  await theApp();
  const body = ['GET', 'HEAD'].includes(request.method) ? new Uint8Array() : new Uint8Array(await request.arrayBuffer());
  let headers = `Host: ${url.host}\r\n`;
  for (const [k, v] of request.headers) headers += `${k}: ${v}\r\n`;
  const result = app.request(request.method, url.pathname + url.search, { headers, body });
  if (result.changed) {
    changes = app.changes();
    await putValue('changes', changes);
  }
  const out = new Headers();
  if (result.contentType) out.set('Content-Type', result.contentType);
  for (const [k, v] of result.headers) out.append(k, v);
  out.set('X-Red-Ballroom', 'wasm');
  if ([301, 302, 303, 307, 308].includes(result.status) && out.has('Location')) {
    return Response.redirect(new URL(out.get('Location'), url).href, result.status);
  }
  return new Response([204, 304].includes(result.status) ? null : result.body, { status: result.status, headers: out });
}

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== scope.origin || !url.pathname.startsWith(`${base}/`)) return;
  const path = url.pathname.slice(base.length);
  if (NETWORK.some(re => re.test(path))) return;
  if (path.startsWith('/assets/') || /^\/[^/]+\.(png|jpg|svg|ico|css|js)$/.test(path)) {
    event.respondWith(caches.open(ASSETS).then(async cache =>
      (await cache.match(event.request)) ?? fetch(event.request).then(r => { if (r.ok) cache.put(event.request, r.clone()); return r; })));
    return;
  }
  event.respondWith(answer(event.request).finally(() => { sync(); }));
});
