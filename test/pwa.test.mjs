// Installing the page as an app: the manifest and icons the server hands out (also behind the launch cookie and the login
// gate), that every address in them is relative so the same files work at the root and under a sub-path, the policy that
// lets them load and nothing more, and the worker: it answers a page load that failed and nothing else. No browser; the
// installability check in a real browser is in pwa-browser.test.mjs.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import vm from 'node:vm'
import { loadConfig, makeServer, pageCsp } from '../src/server/server.ts'
import { LaunchAuth } from '../src/server/localauth.ts'

const PUBLIC = path.join(import.meta.dirname, '..', 'public')
const read = f => fs.readFileSync(path.join(PUBLIC, f), 'utf8')

async function serve(extra = {}, auth = false) {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-pwa-'))
  const cfg = loadConfig(null)
  Object.assign(cfg, { state_dir: state, team: { enabled: false }, think: { enabled: false }, ...extra })
  if (auth) cfg.auth = new LaunchAuth({})
  const server = makeServer(cfg)
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  cfg.auth?.setPort(port)
  return { cfg, port, close: () => server.close() }
}
const get = (S, p, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: S.port, path: p, method, headers: { host: `localhost:${S.port}`, ...headers } }, res => {
    const parts = []
    res.on('data', d => parts.push(d))
    res.on('end', () => { const body = Buffer.concat(parts); resolve({ status: res.statusCode, headers: res.headers, body, text: () => body.toString('utf8') }) })
  })
  req.on('error', reject); req.end()
})
const png = b => ({ w: b.readUInt32BE(16), h: b.readUInt32BE(20), sig: b.subarray(0, 8).toString('hex') })

test('the manifest and its icons: served with the right types, named by the page, every address relative and inside the scope', async () => {
  const S = await serve()
  try {
    const r = await get(S, '/manifest.webmanifest')
    assert.equal(r.status, 200); assert.equal(r.headers['content-type'], 'application/manifest+json'); assert.equal(r.headers['cache-control'], 'no-store')
    assert.equal((await get(S, '/manifest.webmanifest', {}, 'HEAD')).status, 200)
    const m = JSON.parse(r.text())
    assert.equal(m.name, 'Skyspell'); assert.ok(m.short_name); assert.ok(m.description); assert.equal(m.display, 'standalone')
    // no id: the browser takes the start address, so copies under two sub-paths of one host are two apps
    assert.equal('id' in m, false)
    assert.match(m.theme_color, /^#[0-9a-f]{6}$/); assert.match(m.background_color, /^#[0-9a-f]{6}$/)
    const html = read('index.html')
    assert.match(html, /<link rel="manifest" href="manifest\.webmanifest" crossorigin="use-credentials">/)
    assert.match(html, /<meta name="theme-color" content="#f3f5f6" media="\(prefers-color-scheme: light\)">/); assert.match(html, /<meta name="theme-color" content="#0f1316" media="\(prefers-color-scheme: dark\)">/)
    assert.match(html, /rel="apple-touch-icon" href="apple-touch-icon\.png"/)
    // the colors are the page's own panel colors
    const css = read('app.css'); assert.ok(css.includes(`--panel-bg: ${m.theme_color}`)); assert.ok(css.includes('--panel-bg: #0f1316'))
    // relative at the root and under a sub-path: every address resolves inside the scope, at either place
    for (const base of ['http://localhost:8793/manifest.webmanifest', 'https://host.example/rc/manifest.webmanifest']) {
      const scope = new URL(m.scope, base).href, start = new URL(m.start_url, base).href
      assert.ok(start.startsWith(scope), `${base}: start_url inside scope`)
      assert.equal(scope, new URL('./', base).href, 'the scope is the folder the manifest is in')
      for (const x of [m.start_url, m.scope, ...m.icons.map(i => i.src)]) assert.ok(!/^([a-z][a-z0-9+.-]*:|\/)/i.test(x), `${x} is relative`)
      for (const i of m.icons) assert.ok(new URL(i.src, base).href.startsWith(scope), i.src)
    }
    assert.equal(m.start_url.includes('?'), false, 'the launch link is never the start address')
    // icons: 192 and 512 for any, a 512 for maskable, each really that size, each served
    const by = (size, purpose) => m.icons.find(i => i.sizes === size && i.purpose === purpose)
    for (const i of [by('192x192', 'any'), by('512x512', 'any'), by('512x512', 'maskable')]) {
      assert.ok(i, 'icon listed'); assert.equal(i.type, 'image/png')
      const f = await get(S, `/${i.src}`); assert.equal(f.status, 200, i.src); assert.equal(f.headers['content-type'], 'image/png')
      const { w, h, sig } = png(f.body); assert.equal(sig, '89504e470d0a1a0a'); assert.equal(`${w}x${h}`, i.sizes, i.src)
    }
    const a = png(fs.readFileSync(path.join(PUBLIC, 'apple-touch-icon.png'))); assert.deepEqual([a.w, a.h], [180, 180])
    // a manifest of any other name is not a route
    assert.equal((await get(S, '/other.webmanifest')).status, 404)
  } finally { S.close() }
})

test('the policy adds a manifest and a worker from this server only; nothing else is loosened, and the page still loads nothing from elsewhere', () => {
  const csp = pageCsp('h.example'), had = "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' wss://h.example ws://h.example; media-src 'self'; frame-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'"
  assert.match(csp, /manifest-src 'self';/); assert.match(csp, /worker-src 'self';/)
  assert.equal(csp.replace(" manifest-src 'self'; worker-src 'self';", ''), had)
  for (const f of ['index.html', 'pwa.js', 'manifest.webmanifest', 'sw.js']) assert.doesNotMatch(read(f), /https?:\/\/(?!\*)/, `${f} names no other host`)
})

test('behind the launch cookie: no manifest, icon or worker without the session; with it, all of them (the manifest link sends the cookie)', async () => {
  const S = await serve({}, true)
  try {
    const paths = ['/manifest.webmanifest', '/icon-192.png', '/icon-512.png', '/icon-maskable-512.png', '/sw.js', '/pwa.js']
    for (const p of paths) { const r = await get(S, p); assert.equal(r.status, 401, p); assert.ok(!/skyspell|icon/i.test(r.text()), `${p}: nothing of the branding when signed out`) }
    const nav = { accept: 'text/html', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }
    const cookie = (await get(S, `/?t=${S.cfg.auth.token}`, nav)).headers['set-cookie'][0].split(';')[0]
    for (const p of paths) assert.equal((await get(S, p, { cookie, 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' })).status, 200, p)
  } finally { S.close() }
})

test('behind the login gate: the same files load for a signed-in login and are refused without one', async () => {
  const S = await serve({ require_identity: true, identity_header: 'X-Login', allowed_logins: ['me@example.org'], allowed_origins: ['https://box.example'] })
  try {
    for (const p of ['/manifest.webmanifest', '/icon-192.png', '/sw.js']) {
      assert.equal((await get(S, p)).status, 403, `${p} without a login`)
      assert.equal((await get(S, p, { 'x-login': 'other@example.org' })).status, 403, `${p} for another login`)
      const r = await get(S, p, { 'x-login': 'me@example.org', host: 'box.example', origin: 'https://box.example', 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors' }); assert.equal(r.status, 200, p)
    }
  } finally { S.close() }
})

// the worker in a stand-in global scope; each call of `fetch` is the network
function loadWorker({ network, scope = 'http://localhost:8793/' }) {
  const on = {}, calls = []
  const self = { addEventListener: (t, f) => { on[t] = f }, skipWaiting: () => { calls.push('skipWaiting') }, clients: { claim: () => { calls.push('claim'); return Promise.resolve() } }, registration: { scope } }
  const sandbox = { self, Response, fetch: network, URL }
  vm.runInNewContext(read('sw.js'), sandbox)
  const ask = req => { let answered; const e = { request: req, respondWith: p => { answered = p }, waitUntil: p => p }; on.fetch(e); return answered }
  return { on, ask, calls }
}
const req = (o = {}) => ({ method: 'GET', mode: 'navigate', destination: 'document', url: 'http://localhost:8793/', ...o })

for (const scope of ['http://localhost:8793/', 'https://host.example/rc/']) {
  test(`the worker answers a load of the page only when it could not be reached, and touches nothing else (scope ${scope})`, async () => {
    const seen = []
    const W = loadWorker({ scope, network: async r => { seen.push(r); if (r.fail) throw new TypeError('network error'); return new Response('live page', { status: r.status || 200 }) } })
    const at = p => new URL(p, scope).href
    const page = o => req({ url: scope, ...o })
    // not a top-level load of the page itself: no respondWith at all, so the browser does its own thing
    for (const o of [{ mode: 'cors', destination: '' }, { mode: 'same-origin', destination: 'script' }, { mode: 'navigate', destination: 'iframe' }, { mode: 'navigate', destination: 'frame' },
      { mode: 'websocket' }, { mode: 'no-cors', destination: 'image' }, { method: 'POST' }, { method: 'POST', mode: 'cors', destination: '' }, { mode: 'cors', destination: '', url: at('api/status') },
      { mode: 'navigate', destination: 'iframe', url: at('frame.html?target=react') }, { mode: 'navigate', destination: 'document', method: 'HEAD' },
      // the launch link, any query, another page of the server, a page outside the scope or on another origin
      { url: at('./?t=launch-secret') }, { url: at('./?to=setup') }, { url: at('api/replay-preview?c=1&t=2') }, { url: at('api/picture?c=1&u=x') }, { url: at('app.js') },
      { url: at('other/') }, { url: new URL('/elsewhere/', scope).href }, { url: 'https://other.example/' }]) {
      assert.equal(W.ask(page(o)), undefined, JSON.stringify(o))
    }
    assert.equal(seen.length, 0, 'nothing was fetched by the worker for those')
    // a load of the page that works is the live answer, whatever its status (the start-link page and the login gate's refusals included)
    for (const status of [200, 302, 401, 403, 404, 500]) { const r = await W.ask(page({ status })); assert.equal(r.status, status); assert.equal(await r.text(), 'live page') }
    assert.equal((await W.ask(page({ url: at('index.html') }))).status, 200)
    // the network failed, or a proxy in front could not reach the server: the note
    for (const o of [{ fail: true }, { status: 502 }, { status: 504 }]) {
      const r = await W.ask(page(o))
      assert.equal(r.status, 503); assert.match(r.headers.get('content-type'), /^text\/html/); assert.equal(r.headers.get('cache-control'), 'no-store')
      const body = await r.text()
      assert.match(body, /Skyspell can't be reached/); assert.match(body, /npx skyspell-app/)
      assert.doesNotMatch(body, /<script|https?:\/\//, 'the note loads and runs nothing')
    }
  })
}

test('the worker keeps no cache and no state, and takes control at once so an update shows on the next load', () => {
  const src = read('sw.js')
  assert.doesNotMatch(src.replace(/^\/\/.*$/gm, ''), /\bcaches\b|indexedDB|CacheStorage|localStorage/)
  const W = loadWorker({ network: async () => new Response('x') })
  W.on.install(); assert.deepEqual(W.calls, ['skipWaiting']); W.on.activate({ waitUntil: p => p }); assert.deepEqual(W.calls, ['skipWaiting', 'claim'])
  assert.deepEqual(Object.keys(W.on).sort(), ['activate', 'fetch', 'install'])
})

test('the page registers the worker with a relative address and scope, after load, and survives a browser with none', () => {
  const src = read('pwa.js')
  assert.match(src, /register\('sw\.js', \{ scope: '\.\/' \}\)/); assert.match(src, /'serviceWorker' in navigator/)
  const reg = []; let loaded
  const run = nav => vm.runInNewContext(src, { navigator: nav, addEventListener: (t, f) => { if (t === 'load') loaded = f } })
  run({ serviceWorker: { register: (u, o) => { reg.push([u, o]); return Promise.reject(new Error('refused')) } } }); loaded()
  assert.equal(JSON.stringify(reg), JSON.stringify([['sw.js', { scope: './' }]]))
  loaded = null; run({}); assert.equal(loaded, null, 'no worker support: nothing registered, nothing thrown')
  assert.match(read('index.html'), /<script type="module" src="pwa\.js"><\/script>/)
})
