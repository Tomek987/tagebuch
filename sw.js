// Offline-Betrieb: alle App-Dateien liegen im Cache. Bei jeder Änderung VERSION erhöhen.
const VERSION = 'v5';
const CACHE = 'tagebuch-app-' + VERSION;
const FILES = ['./', 'index.html', 'app.css', 'app.js', 'store.js', 'worker.js', 'manifest.webmanifest',
  'icons/icon.svg', 'icons/icon-180.png', 'icons/icon-192.png', 'icons/icon-512.png', 'vendor/instrument-sans.woff2',
  'vendor/transformers.min.js', 'vendor/ort-wasm-simd-threaded.asyncify.mjs', 'vendor/ort-wasm-simd-threaded.asyncify.wasm'];
const CSP = "default-src 'self'; script-src 'self' blob: 'wasm-unsafe-eval'; worker-src 'self' blob:; connect-src 'self' blob: https://huggingface.co https://*.huggingface.co https://*.hf.co; media-src blob:; img-src 'self' data:; style-src 'self' 'unsafe-inline'; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

addEventListener('install', e => e.waitUntil(caches.open(CACHE).then(c => c.addAll(FILES.map(f => new Request(f, { cache: 'reload' })))).then(() => skipWaiting())));
addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k.startsWith('tagebuch-app-') && k !== CACHE) await caches.delete(k);
  await clients.claim();
})()));
addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin || !u.href.startsWith(registration.scope)) return;
  e.respondWith((async () => {
    const c = await caches.open(CACHE);
    const r = await c.match(e.request.mode === 'navigate' ? 'index.html' : e.request, { ignoreSearch: true }) || await fetch(e.request);
    // COOP/COEP erlauben mehrere Threads und damit schnellere Transkription.
    const h = new Headers(r.headers);
    h.set('Cross-Origin-Opener-Policy', 'same-origin');
    h.set('Cross-Origin-Embedder-Policy', 'require-corp');
    h.set('Content-Security-Policy', CSP);
    return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
  })());
});
