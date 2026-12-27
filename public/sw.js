// The one job of this worker: when an installed Skyspell is opened and its server cannot be reached, show a short note that
// says how to start it, instead of the browser's or the proxy's error page. It never caches anything and answers nothing
// else. It looks only at a top-level GET of the page itself (the address of its scope, no query, so never the launch link):
// that one goes to the network, and only when it fails, or a proxy in front answers 502 or 504 (the server itself never
// answers the page with either), does the note take its place. Every other request, the app frame, the API, the socket,
// uploads and pictures included, never reaches it, so a new version of the server shows on the next load.
// To retire it, a later version serves a sw.js that calls self.registration.unregister(): the browser fetches this file
// again (it is served with no-store) after each load of the page.
const NOTE = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Skyspell</title>
<style>:root{color-scheme:light dark}body{margin:0;min-height:100vh;display:grid;place-items:center;font:16px/1.5 system-ui,sans-serif;background:#f3f5f6;color:#12191c}
@media(prefers-color-scheme:dark){body{background:#0f1316;color:#f1f5f4}}main{max-width:30rem;padding:1.5rem}code{font:inherit;font-family:ui-monospace,monospace;padding:.1em .35em;border-radius:4px;background:rgb(128 128 128/.2)}</style></head>
<body><main><h1>Skyspell can't be reached</h1><p>If it isn't running, start it on your computer with <code>npx skyspell-app</code> and open the link it prints. Already running? <a href="">Try again</a>.</p></main></body></html>`
const note = () => new Response(NOTE, { status: 503, headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } })

self.addEventListener('install', () => { self.skipWaiting() })
self.addEventListener('activate', e => { e.waitUntil(self.clients.claim()) })
self.addEventListener('fetch', e => {
  const r = e.request
  if (r.method !== 'GET' || r.mode !== 'navigate' || r.destination !== 'document') return
  const u = new URL(r.url), scope = new URL(self.registration.scope)
  if (u.origin !== scope.origin || u.search || (u.pathname !== scope.pathname && u.pathname !== `${scope.pathname}index.html`)) return
  e.respondWith(fetch(r).then(res => res.status === 502 || res.status === 504 ? note() : res, note))
})
