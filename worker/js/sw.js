// Runs Red Ballroom in the browser: every page and score is answered by the app's WebAssembly
// build from a copy of the event's database kept in IndexedDB, so the judge sees no difference
// between online and offline. Changes are queued and sent to the server, in order, whenever it
// can be reached; then the copy is refreshed from the server.
import { RedBallroom } from './assets/offline/red-ballroom.js';

const scope = new URL(self.registration.scope);
const base = scope.pathname.replace(/\/$/, '');
const WASM = `${base}/assets/offline/red-ballroom.wasm`;
const ASSETS = 'red-ballroom-assets';
// Paths the server answers itself, even when the app could.
const NETWORK = [/^\/offline\//, /^\/cable$/, /^\/_broadcast$/, /^\/sw\.js$/];
const REFRESH_MS = 15000;

// IndexedDB: one store of named values ('image', 'config') and one of queued requests.
const idb = new Promise((resolve, reject) => {
  const open = indexedDB.open('red-ballroom', 1);
  open.onupgradeneeded = () => {
    open.result.createObjectStore('values');
    open.result.createObjectStore('queue', { autoIncrement: true });
  };
  open.onsuccess = () => resolve(open.result);
  open.onerror = () => reject(open.error);
});

async function store(name, mode, fn) {
  const db = await idb;
  return new Promise((resolve, reject) => {
    const tx = db.transaction(name, mode);
    const req = fn(tx.objectStore(name));
    tx.oncomplete = () => resolve(req?.result);
    tx.onerror = () => reject(tx.error);
  });
}
const getValue = key => store('values', 'readonly', s => s.get(key));
const putValue = (key, value) => store('values', 'readwrite', s => s.put(value, key));

// The app, opened on the kept copy of the database.
let app = null;
async function theApp() {
  if (app) return app;
  const cache = await caches.open(ASSETS);
  let wasm = await cache.match(WASM);
  if (!wasm) { await cache.add(WASM); wasm = await cache.match(WASM); }
  const rb = await RedBallroom.load(await wasm.arrayBuffer());
  const [image, config] = await Promise.all([getValue('image'), getValue('config')]);
  if (!image || !config) throw new Error('no copy of the event in this browser yet');
  rb.open(new Uint8Array(image), config);
  app = rb;
  return app;
}

// Copies the event from the server: its settings, its database, and what its pages load.
async function download() {
  const [config, image] = await Promise.all([
    fetch(`${base}/offline/config`, { cache: 'no-store' }).then(r => { if (!r.ok) throw new Error(`config: ${r.status}`); return r.json(); }),
    fetch(`${base}/offline/database`, { cache: 'no-store' }).then(r => { if (!r.ok) throw new Error(`database: ${r.status}`); return r.arrayBuffer(); }),
  ]);
  await putValue('config', config);
  await putValue('image', image);
  if (app) app.open(new Uint8Array(image), config);
  lastRefresh = Date.now();
  return config;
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
    const config = await download();
    await precache(config.head);
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

// Requests that changed something, waiting to be sent to the server.
let lastRefresh = 0;
let syncing = null;
function sync() {
  syncing ??= (async () => {
    try {
      for (;;) {
        const entry = await new Promise(resolve => {
          idb.then(db => {
            const req = db.transaction('queue').objectStore('queue').openCursor();
            req.onsuccess = () => resolve(req.result ? { key: req.result.key, value: req.result.value } : null);
          });
        });
        if (!entry) break;
        const { method, url, headers, body } = entry.value;
        try {
          await fetch(url, { method, headers, body, redirect: 'manual' });
        } catch {
          return; // still offline: try again later
        }
        // Sent, whatever the server made of it.
        await store('queue', 'readwrite', s => s.delete(entry.key));
      }
      if (Date.now() - lastRefresh > REFRESH_MS) await download().catch(() => {});
    } finally {
      syncing = null;
    }
  })();
  return syncing;
}

async function answer(request) {
  const url = new URL(request.url);
  const rb = await theApp();
  const body = ['GET', 'HEAD'].includes(request.method) ? new Uint8Array() : new Uint8Array(await request.arrayBuffer());
  let headers = `Host: ${url.host}\r\n`;
  for (const [k, v] of request.headers) headers += `${k}: ${v}\r\n`;
  const target = url.pathname + url.search;
  const result = rb.request(request.method, target, { headers, body });
  if (result.changed) await putValue('image', rb.image().buffer);
  if (!['GET', 'HEAD'].includes(request.method)) {
    const keep = {};
    for (const name of ['content-type', 'accept', 'x-csrf-token', 'x-requested-with']) {
      if (request.headers.has(name)) keep[name] = request.headers.get(name);
    }
    await store('queue', 'readwrite', s => s.add({ method: request.method, url: request.url, headers: keep, body: body.buffer }));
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
