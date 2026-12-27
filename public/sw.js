// The one job of this worker: when the address of an installed Skyspell is opened and the server is not running, show a
// short note that says how to start it, instead of the browser's error page. It never caches anything and answers nothing
// else: every request but a failed top-level page load goes straight to the network, so a new version of the server shows
// on the next load. The app frame, the API and the socket are never touched.
const NOTE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Skyspell</title>
<style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;background:#f3f5f6;color:#12191c}
@media(prefers-color-scheme:dark){body{background:#0f1316;color:#f1f5f4}}main{max-width:30rem;padding:1.5rem}code{font:inherit;font-family:ui-monospace,monospace;padding:.1em .35em;border-radius:4px;background:rgb(128 128 128/.2)}</style></head>
<body><main><h1>Skyspell is not running</h1><p>Start it with <code>npx skyspell-app</code>, then <a href="">try again</a>.</p></main></body></html>`

self.addEventListener('install', () => { self.skipWaiting() })
self.addEventListener('activate', e => { e.waitUntil(self.clients.claim()) })
self.addEventListener('fetch', e => {
  const r = e.request
  if (r.method !== 'GET' || r.mode !== 'navigate' || r.destination !== 'document') return
  e.respondWith(fetch(r).catch(() => new Response(NOTE, { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })))
})
