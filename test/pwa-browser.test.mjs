// Install as an app, in a real browser: the manifest the page links parses and has what an install needs (name, icons that
// load at their sizes, standalone display, a start address inside the scope), at the root and behind a prefix that a proxy
// strips; the worker registers with the scope of the folder and takes over; and with the server stopped an address the worker
// controls shows the "can't be reached" note (behind the prefix too, where the proxy answers 502), then the live page again
// when the server is back; with the launch cookie, a new run's launch link opens the page through the worker.
// Skipped unless PLAYWRIGHT_CORE points at a playwright-core install. SKYSPELL_BROWSERS picks the browsers (default
// "firefox,chromium").
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { loadConfig, makeServer } from '../src/server/server.ts'
import { LaunchAuth } from '../src/server/localauth.ts'
import { launch } from '../tools/browser-replay.mjs'

const PW = process.env.PLAYWRIGHT_CORE
const BROWSERS = (process.env.SKYSPELL_BROWSERS || 'firefox,chromium').split(',').map(s => s.trim()).filter(Boolean)
const HOST = '127.0.0.2'

function newServer(port = 0, { auth = false } = {}) {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-pwa-'))
  fs.writeFileSync(path.join(state, 'config.json'), JSON.stringify({ listen: { host: HOST, port: 0 }, state_dir: state, daily_usd: 5, team: { enabled: false }, router: false, conductor: false }))
  const cfg = loadConfig(path.join(state, 'config.json'))
  if (auth) cfg.auth = new LaunchAuth({})
  const server = makeServer(cfg)
  server.cfg = cfg
  trackSockets(server)
  return new Promise(r => server.listen(port, HOST, () => { cfg.auth?.setPort(server.address().port); r(server) }))
}
// every socket a server has accepted, the page's WebSocket too: closeAllConnections leaves an upgraded one open
const SOCKS = new WeakMap()
function trackSockets(s) { const all = new Set(); SOCKS.set(s, all); s.on('connection', c => { all.add(c); c.on('close', () => all.delete(c)) }) }
// a proxy that serves the tool under /rc/, as a reverse proxy with a path prefix does: it strips the prefix and passes the request, host included, on
function prefixProxy(upstream) {
  const proxy = http.createServer((req, res) => {
    if (!req.url.startsWith('/rc/')) { res.writeHead(404); return res.end() }
    const up = http.request({ host: HOST, port: upstream, path: req.url.slice(3), method: req.method, headers: req.headers }, r => { res.writeHead(r.statusCode, r.headers); r.pipe(res) })
    up.on('error', () => { res.writeHead(502); res.end() })
    req.pipe(up)
  })
  trackSockets(proxy)
  return new Promise(r => proxy.listen(0, HOST, () => r(proxy)))
}
const shut = s => s ? new Promise(r => { s.close(() => r()); s.closeAllConnections?.(); for (const c of SOCKS.get(s) || []) c.destroy() }) : undefined
const live = page => page.waitForFunction(() => window.skyspell, null, { timeout: 30000 })
const controlled = async page => { await page.evaluate(() => navigator.serviceWorker.ready); await page.reload(); await page.waitForFunction(() => navigator.serviceWorker.controller) }
async function seesNote(page, url) {
  await page.goto(url)
  assert.match(await page.textContent('h1'), /Skyspell can't be reached/); assert.match(await page.textContent('main'), /npx skyspell-app/)
}

async function checkInstallable(page, base) {
  const href = await page.evaluate(() => { const l = document.querySelector('link[rel=manifest]'); return { href: l.href, cred: l.crossOrigin } })
  assert.equal(href.href, `${base}manifest.webmanifest`); assert.equal(href.cred, 'use-credentials')
  const m = await page.evaluate(async h => (await fetch(h, { credentials: 'include' })).json(), href.href)
  assert.equal(m.name, 'Skyspell'); assert.equal(m.display, 'standalone')
  const scope = new URL(m.scope, href.href).href, start = new URL(m.start_url, href.href).href
  assert.equal(scope, base); assert.ok(start.startsWith(scope), 'start inside scope')
  const sizes = {}
  for (const i of m.icons) {
    const dim = await page.evaluate(src => new Promise((ok, no) => { const im = new Image(); im.onload = () => ok([im.naturalWidth, im.naturalHeight]); im.onerror = () => no(new Error('icon did not load')); im.src = src }), new URL(i.src, href.href).href)
    assert.equal(`${dim[0]}x${dim[1]}`, i.sizes, i.src); sizes[`${i.sizes} ${i.purpose}`] = true
  }
  assert.deepEqual(Object.keys(sizes).sort(), ['192x192 any', '512x512 any', '512x512 maskable'])
  assert.equal(await page.evaluate(() => document.querySelectorAll('meta[name=theme-color]').length), 2)
}

for (const name of BROWSERS) {
  test(`${name}: installable manifest, the worker's scope, and the note when the server is off`, { skip: !PW && 'PLAYWRIGHT_CORE is not set', timeout: 180000 }, async t => {
    let server, proxy, browser
    try {
      server = await newServer()
      const port = server.address().port
      proxy = await prefixProxy(port)
      browser = await launch(name)
      await t.test('at the root', async () => {
        const ctx = await browser.newContext()
        const page = await ctx.newPage()
        const bad = []; page.on('pageerror', e => bad.push(e.message))
        await page.goto(`http://${HOST}:${port}/`)
        await checkInstallable(page, `http://${HOST}:${port}/`)
        const scope = await page.evaluate(async () => (await navigator.serviceWorker.ready).scope)
        assert.equal(scope, `http://${HOST}:${port}/`)
        assert.deepEqual(bad, [])
        // the worker leaves a live page alone: after a reload it controls the page and the page still works
        await controlled(page); await live(page)
        assert.equal(await page.evaluate(() => document.title), 'Skyspell')
        // the server stops: the controlled address shows the note (and not the browser's error page)
        await shut(server)
        await seesNote(page, `http://${HOST}:${port}/`)
        // the server is back on the same port: the next load is the live page, nothing kept
        server = await newServer(port)
        await page.goto(`http://${HOST}:${port}/`); await live(page)
        await ctx.close()
      })
      await t.test('behind a prefix', async () => {
        const base = `http://${HOST}:${proxy.address().port}/rc/`
        const ctx = await browser.newContext()
        const page = await ctx.newPage()
        await page.goto(base)
        await checkInstallable(page, base)
        assert.equal(await page.evaluate(async () => (await navigator.serviceWorker.ready).scope), base)
        await controlled(page); await live(page)
        // the server stops and the proxy answers 502: the note, not the proxy's error; then the live page again
        await shut(server)
        await seesNote(page, base)
        server = await newServer(port)
        await page.goto(base); await live(page)
        await ctx.close()
      })
      await t.test('with the launch cookie: the launch link of a new run opens through the worker', async () => {
        let S = await newServer(0, { auth: true })
        const base = `http://${HOST}:${S.address().port}/`
        const ctx = await browser.newContext()
        try {
          const page = await ctx.newPage()
          await page.goto(`${base}?t=${S.cfg.auth.token}`); await live(page)
          await checkInstallable(page, base)
          await controlled(page); await live(page)
          // a new run on the same port forgets the cookie: the start-link page, then the new link opens the page
          await shut(S); S = await newServer(Number(new URL(base).port), { auth: true })
          await page.goto(base); assert.match(await page.textContent('h1'), /needs its start link/)
          await page.goto(`${base}?t=${S.cfg.auth.token}`); await live(page)
          assert.equal(page.url(), base); assert.equal(await page.evaluate(() => !!navigator.serviceWorker.controller), true)
        } finally { await ctx.close(); await shut(S) }
      })
    } finally { await browser?.close(); await shut(proxy); await shut(server) }
  })
}
