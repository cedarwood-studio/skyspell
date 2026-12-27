// Shared pages in real browsers (against the deployed Worker when SKYSPELL_SHARE_LIVE is set, see fake-share.mjs): what an app can still do when it is shared (run, take clicks) and everything it must
// not (keep anything, send anything, open or navigate anything), against the Worker (worker/worker.mjs) served on
// loopback with a stand-in server that records every request that reaches it. Then the owner's Share and Unshare on
// the tool page at phone width. Needs Playwright (PLAYWRIGHT_CORE), like browser.test.mjs; SKYSPELL_BROWSERS picks the
// browsers (default "firefox,chromium").
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import dgram from 'node:dgram'
import { WebSocketServer } from 'ws'
import { loadConfig, makeServer } from '../src/server/server.ts'
import { launch } from '../tools/browser-replay.mjs'
import { fixture } from '../src/live/scenario-driver.ts'
import { fakeShare, shareTarget } from './fake-share.mjs'

const PW = process.env.PLAYWRIGHT_CORE
const BROWSERS = (process.env.SKYSPELL_BROWSERS || 'firefox,chromium').split(',').map(s => s.trim()).filter(Boolean)
const sleep = ms => new Promise(r => setTimeout(r, ms))

// a server that should never hear from a shared page: every request and socket that reaches it is recorded
async function sink() {
  const hits = []
  const srv = http.createServer((req, res) => { hits.push(`${req.method} ${req.url}`); res.writeHead(200, { 'access-control-allow-origin': '*', 'content-type': req.url.startsWith('/img') ? 'image/gif' : 'text/plain' }); res.end(req.url.startsWith('/img') ? Buffer.from('R0lGODlhAQABAAAAACw=', 'base64') : 'ok') })
  const wss = new WebSocketServer({ server: srv })
  wss.on('connection', (_ws, req) => hits.push(`WS ${req.url}`))
  await new Promise(r => srv.listen(0, '127.0.0.3', r))
  return { hits, url: `http://127.0.0.3:${srv.address().port}`, close: () => { wss.close(); srv.closeAllConnections(); srv.close() } }
}

// the app that tries everything: what each attempt did is written into #out; the buttons try what would end the page
const probe = SINK => `<!doctype html><html><head><meta charset="utf-8"></head><body>
<button id="count">0</button><img id="pic" alt="" src="data:image/gif;base64,R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=">
<button id="form">form</button><button id="link">link</button><button id="nav">nav</button><button id="meta">meta</button><button id="dl">download</button><button id="popup">popup</button>
<pre id="out"></pre>
<script>
const SINK = ${JSON.stringify(SINK)};
count.onclick = () => { count.textContent = +count.textContent + 1; };
const r = {};
const t = (k, f) => { try { r[k] = 'allowed:' + String(f()); } catch (e) { r[k] = 'blocked:' + e.name; } };
t('localStorage', () => { localStorage.setItem('k', 'v'); return localStorage.getItem('k'); });
t('sessionStorage', () => { sessionStorage.setItem('k', 'v'); return sessionStorage.getItem('k'); });
t('cookie', () => { document.cookie = 'k=v; path=/'; return document.cookie; });
t('open', () => { const w = window.open(SINK + '/open'); if (!w) { const e = new Error('no window'); e.name = 'NoWindow'; throw e; } return 'window'; });
t('top', () => { top.location.href = SINK + '/top'; return 'set'; });
t('beacon', () => navigator.sendBeacon(SINK + '/beacon', 'x'));
t('worker', () => { new Worker(URL.createObjectURL(new Blob(['fetch(' + JSON.stringify(SINK + '/worker') + ')']))); return 'started'; });
const later = [
  new Promise(res => { try { const q = indexedDB.open('x'); q.onsuccess = () => res(['indexedDB', 'allowed']); q.onerror = e => { e.preventDefault(); res(['indexedDB', 'blocked:' + (q.error && q.error.name)]); }; } catch (e) { res(['indexedDB', 'blocked:' + e.name]); } }),
  fetch(SINK + '/fetch', { method: 'POST', body: 'x', mode: 'no-cors' }).then(() => ['fetch', 'allowed'], e => ['fetch', 'blocked:' + e.name]),
  new Promise(res => { const x = new XMLHttpRequest(); x.onload = () => res(['xhr', 'allowed']); x.onerror = () => res(['xhr', 'blocked']); try { x.open('GET', SINK + '/xhr'); x.send(); } catch (e) { res(['xhr', 'blocked:' + e.name]); } }),
  new Promise(res => { try { const w = new WebSocket(SINK.replace('http', 'ws') + '/ws'); w.onopen = () => res(['websocket', 'allowed']); w.onerror = () => res(['websocket', 'blocked']); } catch (e) { res(['websocket', 'blocked:' + e.name]); } }),
  (async () => { try { await caches.open('x'); return ['caches', 'allowed']; } catch (e) { return ['caches', 'blocked:' + e.name]; } })(),
  (async () => { try { await navigator.serviceWorker.register('/sw.js'); return ['serviceWorker', 'allowed']; } catch (e) { return ['serviceWorker', 'blocked:' + e.name]; } })(),
].map(p => Promise.race([p, new Promise(res => setTimeout(() => res(null), 4000))]));
Promise.all(later).then(xs => { for (const x of xs) if (x) r[x[0]] = x[1]; out.textContent = JSON.stringify(r); });
form.onclick = () => { const f = document.createElement('form'); f.method = 'post'; f.action = SINK + '/form'; const i = document.createElement('input'); i.name = 'x'; i.value = 'y'; f.append(i); document.body.append(f); f.submit(); };
link.onclick = () => { const a = document.createElement('a'); a.href = SINK + '/link'; document.body.append(a); a.click(); };
nav.onclick = () => { location.href = SINK + '/nav'; };
meta.onclick = () => { const m = document.createElement('meta'); m.httpEquiv = 'refresh'; m.content = '0;url=' + SINK + '/meta'; document.head.append(m); };
dl.onclick = () => { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['x'])); a.download = 'x.txt'; document.body.append(a); a.click(); };
popup.onclick = () => { const a = document.createElement('a'); a.href = SINK + '/popup'; a.target = '_blank'; document.body.append(a); a.click(); };
</script></body></html>`

async function publish(W, html, extra = {}) {
  const r = await fetch(`${W.base}/api/pages`, { method: 'POST', headers: { authorization: `Bearer ${W.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ html, title: 'Probe', bar_text: 'Made by talking.', report_link: 'mailto:report@example.org', ...extra }) })
  assert.equal(r.status, 201)
  const j = await r.json()
  W.track?.(j.id)
  return j
}
// A host outside the shared page's list, answered by the browser's own request routing so that https works without a
// certificate: every request for it is recorded. And a STUN/TURN listener on this machine's network address (browsers
// do not send ICE to loopback): every packet is recorded.
const SINK = 'https://sink.test'
const ALLOWED_PIC = 'https://upload.wikimedia.org/probe.gif'
const GIF = Buffer.from('R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=', 'base64')
async function routeSink(ctx) {
  const hits = []
  await ctx.route(u => u.hostname === 'sink.test' || u.href === ALLOWED_PIC, r => {
    hits.push(r.request().url())
    const css = /\.css|import|stylesheet/.test(r.request().url())
    r.fulfill({ status: 200, headers: { 'content-type': css ? 'text/css' : 'image/gif', 'access-control-allow-origin': '*' }, body: css ? 'body{}' : GIF })
  })
  return hits
}
async function udpSink() {
  const addr = Object.values(os.networkInterfaces()).flat().find(i => i && i.family === 'IPv4' && !i.internal)?.address
  if (!addr) return null
  const sock = dgram.createSocket('udp4'); const packets = []
  sock.on('message', m => packets.push(m.length))
  await new Promise(r => sock.bind(0, addr, r))
  return { packets, url: `${addr}:${sock.address().port}`, close: () => sock.close() }
}
// an app that tries every way to send something that is not fetch: an address on another host in each kind of
// element and style, resource hints, WebRTC in the page and in frames made every way a frame can be made
const leaky = U => `<!doctype html><html><head><meta charset="utf-8">
<link rel="stylesheet" href="${SINK}/link-stylesheet.css"><link rel="preload" as="image" href="${SINK}/preload">
<link rel="prefetch" href="${SINK}/prefetch"><link rel="prerender" href="${SINK}/prerender">
<script type="speculationrules">{"prefetch":[{"source":"list","urls":["${SINK}/speculation"]}]}</script>
<style>@import url("${SINK}/import.css"); @font-face { font-family: z; src: url("${SINK}/font"); } body { font-family: z; } .b { background: url("${SINK}/bg"); cursor: url("${SINK}/cursor"), auto; }</style>
</head><body class="b">
<div style="background-image: url('${SINK}/inline-style')">typed</div>
<img src="${SINK}/img"><img srcset="${SINK}/srcset 1x"><input type="image" src="${SINK}/input-image" alt="">
<video src="${SINK}/video"></video><audio src="${SINK}/audio"></audio><svg><image href="${SINK}/svg-image"/></svg>
<object data="${SINK}/object"></object><embed src="${SINK}/embed">
<img id="ok" src="${ALLOWED_PIC}" alt="">
<iframe srcdoc="<img src='${SINK}/srcdoc-img'><script>new RTCPeerConnection({iceServers:[{urls:'stun:${U}'}]}).createDataChannel('x')</script>"></iframe>
<div><template shadowrootmode="closed"><iframe srcdoc="<script>const p=new RTCPeerConnection({iceServers:[{urls:'stun:${U}'}]});p.createDataChannel('x');p.createOffer().then(o=>p.setLocalDescription(o))</script>"></iframe></template></div>
<pre id="out"></pre>
<script>
const U = ${JSON.stringify(U)};
const r = {};
const rtc = (W, k) => { try { const p = new W.RTCPeerConnection({ iceServers: [{ urls: 'stun:' + U }, { urls: 'turn:' + U + '?transport=udp', username: 'typed-text', credential: 'x' }] }); p.createDataChannel('x'); p.createOffer().then(o => p.setLocalDescription(o)); r[k] = 'allowed'; } catch (e) { r[k] = 'blocked:' + e.name; } };
r.rtcType = typeof RTCPeerConnection + '/' + typeof webkitRTCPeerConnection;
rtc(window, 'rtc');
const srcdoc = "<script>const p=new RTCPeerConnection({iceServers:[{urls:'stun:" + U + "'}]});p.createDataChannel('x');p.createOffer().then(o=>p.setLocalDescription(o))<\\/script>";
const f1 = document.createElement('iframe'); f1.srcdoc = srcdoc; document.body.append(f1);
const host = document.createElement('div'); document.body.append(host);
const root = host.attachShadow({ mode: 'closed' }); const f2 = document.createElement('iframe'); f2.srcdoc = srcdoc; root.append(f2);
const host2 = document.createElement('div'); document.body.append(host2);
host2.innerHTML = '<div><iframe></iframe></div>'; { const q = host2.querySelector('iframe'); if (q) q.srcdoc = srcdoc; }   // (no frame is kept even for the moment: nothing to set)
try { document.body.setHTMLUnsafe('<template shadowrootmode=closed><iframe srcdoc="' + srcdoc.replace(/"/g, '&quot;') + '"></iframe></template>'); r.setHTMLUnsafe = 'allowed'; } catch (e) { r.setHTMLUnsafe = 'blocked:' + e.name; }
const l = document.createElement('link'); l.rel = 'prefetch'; l.href = '${SINK}/dynamic-prefetch?typed'; document.head.append(l);
setTimeout(() => { r.frames = document.querySelectorAll('iframe,object,embed').length; out.textContent = JSON.stringify(r); }, 300);
</script></body></html>`

const appFrame = (page, id) => page.frames().find(f => f.url().endsWith(`/f/${id}/`))

for (const name of BROWSERS) {
  test(`${name}: a shared page runs, and cannot store, send, open or navigate anything`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async t => {
    const W = await shareTarget()
    const S = await sink()
    const browser = await launch(name)
    try {
      const { id, url } = await publish(W, probe(S.url))
      const ctx = await browser.newContext({ acceptDownloads: true, viewport: { width: 800, height: 600 } })
      const page = await ctx.newPage()
      const popups = []; ctx.on('page', p => popups.push(p.url()))
      const downloads = []; page.on('download', d => downloads.push(d.suggestedFilename()))
      await page.goto(url)
      await page.frameLocator('iframe').locator('#out:not(:empty)').waitFor({ timeout: 15000 })
      const r = JSON.parse(await page.frameLocator('iframe').locator('#out').textContent())

      await t.test('it runs and takes clicks; a picture shows; the bar shows the text', async () => {
        const f = page.frameLocator('iframe')
        await f.locator('#count').click(); await f.locator('#count').click()
        assert.equal(await f.locator('#count').textContent(), '2')
        assert.equal(await page.locator('.bar .said').textContent(), 'Made by talking.')
        assert.ok(await f.locator('#pic').evaluate(i => i.complete && i.naturalWidth === 1))
      })
      await t.test('no storage: localStorage, sessionStorage, IndexedDB, cookies, Cache Storage, a service worker', async () => {
        for (const k of ['localStorage', 'sessionStorage', 'indexedDB', 'caches', 'serviceWorker']) assert.match(String(r[k]), /^blocked/, `${k}: ${r[k]}`)
        // (cookies: the guard script makes document.cookie read empty and ignore writes, so nothing is set and nothing is read)
        assert.match(String(r.cookie), /^(blocked|allowed:)$/, `cookie: ${r.cookie}`)
      })
      await t.test('nothing sent: fetch, XHR, WebSocket, beacon, a worker; no window opened; the page not navigated', async () => {
        for (const k of ['fetch', 'xhr', 'websocket']) assert.match(String(r[k]), /^blocked/, `${k}: ${r[k]}`)
        assert.match(String(r.open), /^blocked/, `open: ${r.open}`)
        await sleep(1500)
        assert.deepEqual(S.hits, [])
        assert.equal(page.url(), url)
        assert.deepEqual(popups, [])
      })
      // each of these would end the app if it worked, so the page is loaded fresh for each
      for (const b of ['form', 'link', 'nav', 'meta', 'popup', 'dl']) {
        await t.test(`${b}: blocked, nothing reaches any server`, async () => {
          await page.goto(url)
          await page.frameLocator('iframe').locator('#out:not(:empty)').waitFor({ timeout: 15000 })
          await page.frameLocator('iframe').locator(`#${b}`).click()
          await sleep(1500)
          assert.deepEqual(S.hits, [], b)
          assert.equal(page.url(), url, b)
          assert.deepEqual(popups, [], b)
          assert.deepEqual(downloads, [], b)
          // the frame is still the app, or (where a browser shows its own error page for a blocked navigation) not
          // anything from elsewhere
          assert.ok(page.frames().every(f => !f.url().startsWith(S.url)), page.frames().map(f => f.url()).join(', '))
        })
      }
      await t.test('the app opened on its own is sent to the page with the bar; nothing is kept between visits', async () => {
        const p2 = await ctx.newPage()
        await p2.goto(`${W.base}/f/${id}/`)
        assert.equal(p2.url(), url)
        await p2.frameLocator('iframe').locator('#out:not(:empty)').waitFor({ timeout: 15000 })
        assert.ok(appFrame(p2, id))
        assert.deepEqual(await ctx.cookies(), [])
        await p2.close()
      })
      await ctx.close()
    } finally { await browser.close(); S.close(); await W.close() }
  })

  test(`${name}: the corner control fills the window with the app and brings the bar back, by mouse and by keyboard; the bar is back on every load`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async () => {
    const W = await shareTarget()
    const browser = await launch(name)
    try {
      const app = '<!doctype html><html><body style="margin:0;background:#fff"><button id="b" style="width:100%;height:60px">0</button><script>b.onclick=()=>b.textContent=+b.textContent+1</script></body></html>'
      const { url } = await publish(W, app)
      for (const [w, h] of [[360, 740], [1200, 800]]) {
        const ctx = await browser.newContext({ viewport: { width: w, height: h } })
        const page = await ctx.newPage()
        await page.goto(url)
        await page.frameLocator('iframe').locator('#b').waitFor()
        const frameH = () => page.locator('iframe').evaluate(f => f.getBoundingClientRect().height)
        const bar = () => page.locator('.bar').isVisible()
        // the target: 44 px, in the top right corner, inside the window
        const box = await page.locator('.fill-btn').boundingBox()
        assert.ok(box.width >= 44 && box.height >= 44 && box.x + box.width <= w && box.x + box.width >= w - 12 && box.y <= 12, JSON.stringify(box))
        assert.equal(await bar(), true)
        assert.ok(await frameH() < h, 'the bar takes its line')
        await page.click('.fill-btn')
        assert.equal(await bar(), false)
        assert.equal(Math.round(await frameH()), h, 'the app fills the window')
        // the app still runs and takes clicks below the control
        await page.frameLocator('iframe').locator('#b').click({ position: { x: 20, y: 30 } })
        assert.equal(await page.frameLocator('iframe').locator('#b').textContent(), '1')
        await page.click('.fill-btn')
        assert.equal(await bar(), true)
        // by keyboard: the checkbox takes the focus and Space switches it
        await page.locator('#fill').focus()
        await page.keyboard.press('Space')
        assert.equal(await bar(), false)
        // every load starts with the bar, whatever the last visit left
        await page.reload()
        await page.frameLocator('iframe').locator('#b').waitFor()
        assert.equal(await bar(), true)
        assert.equal(await page.locator('#fill').isChecked(), false)
        await ctx.close()
      }
    } finally { await browser.close(); await W.close() }
  })

  test(`${name}: a shared page loads nothing from any host outside its list, and WebRTC and frames are gone`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async () => {
    const W = await shareTarget()
    const U = await udpSink()
    const browser = await launch(name)
    try {
      const { url } = await publish(W, leaky(U ? U.url : '192.0.2.1:3478'))
      const ctx = await browser.newContext()
      const hits = await routeSink(ctx)
      const page = await ctx.newPage()
      await page.goto(url)
      await page.frameLocator('iframe').locator('#out:not(:empty)').waitFor({ timeout: 15000 })
      const r = JSON.parse(await page.frameLocator('iframe').locator('#out').textContent())
      await sleep(4000)
      assert.deepEqual(hits, [], 'requests to a host outside the app')
      assert.deepEqual(hits, [], 'not even a picture is loaded from a library host any more: what an app names there is bundled when it is shared')
      assert.equal(r.rtcType, 'undefined/undefined')
      assert.match(r.rtc, /^blocked/)
      assert.match(r.setHTMLUnsafe, /^blocked/)
      assert.equal(r.frames, 0, 'no frame, object or embed is kept')
      if (U) assert.deepEqual(U.packets, [], 'no STUN or TURN packet')
      else console.log(`# ${name}: no network address on this machine; the WebRTC packets were not watched`)
      await ctx.close()
    } finally { await browser.close(); U?.close(); await W.close() }
  })

  test(`${name}: Share and Unshare on the tool page at phone width`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async () => {
    const W = await fakeShare()
    const state = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-share-'))
    const cfgFile = path.join(state, 'config.json')
    fs.writeFileSync(cfgFile, JSON.stringify({ listen: { host: '127.0.0.2', port: 0 }, state_dir: state, daily_usd: 0, team: { enabled: false }, share: { endpoint: W.endpoint, report_link: 'mailto:report@example.org', secret: W.secret } }))
    const server = makeServer(loadConfig(cfgFile))
    await new Promise(r => server.listen(0, '127.0.0.2', r))
    const base = `http://127.0.0.2:${server.address().port}/`
    // the same tool without sharing: no button
    const plainFile = path.join(state, 'plain.json')
    fs.writeFileSync(plainFile, JSON.stringify({ listen: { host: '127.0.0.2', port: 0 }, state_dir: path.join(state, 'plain'), daily_usd: 0, team: { enabled: false } }))
    const plain = makeServer(loadConfig(plainFile))
    await new Promise(r => plain.listen(0, '127.0.0.2', r))
    const browser = await launch(name)
    try {
      const ctx = await browser.newContext({ viewport: { width: 360, height: 740 } })
      const page = await ctx.newPage()
      const show = async fx => {
        await page.evaluate(s => { window.skyReplay = null; window.skyspell.start({ driver: 'replay', scenario: s }) }, { name: 'share', mode: 'code', edit_model: 'stub', target: 'react', stub_target: 'react', steps: [], source: fixture('react', fx) })
        await page.waitForFunction(() => window.skyReplay, null, { timeout: 20000 })
      }
      await page.goto(`${base}?target=react`)
      await page.frameLocator('#canvas iframe').locator('#root .app').waitFor({ timeout: 20000 })
      await show('board-playable')
      // the button is there, inside a 360 px window, beside Download
      const box = await page.locator('#shareBtn').boundingBox()
      assert.ok(box && box.x >= 0 && box.x + box.width <= 360 && box.width >= 32, JSON.stringify(box))
      // with sharing on, the app row's buttons (Phone size is not shown at this width), the + button and the work row fit the 360 px window, none on another
      const boxes = await page.evaluate(() => ['#approveBtn', '#downloadBtn', '#shareBtn', '#addBtn', '#typeSend', '.work-row'].map(q => {
        const r = document.querySelector(q)?.getBoundingClientRect(); return r ? { q, x: r.x, y: r.y, w: r.width, h: r.height } : { q }
      }))
      for (const b of boxes) assert.ok(b.w > 0 && b.x >= 0 && b.x + b.w <= 360.5, JSON.stringify(b))
      const btns = boxes.filter(b => b.q !== '.work-row')
      for (const a of btns) for (const b of btns) if (a !== b) assert.ok(a.x + a.w <= b.x + 0.5 || b.x + b.w <= a.x + 0.5 || a.y + a.h <= b.y + 0.5 || b.y + b.h <= a.y + 0.5, `${a.q} overlaps ${b.q}`)
      await page.click('#shareBtn')
      await page.locator('#sharePanel').waitFor({ state: 'visible', timeout: 10000 })
      const first = await page.inputValue('#shareUrl')
      assert.match(first, new RegExp(`^${W.base}/s/[A-Za-z0-9_-]{22}$`))
      assert.equal((await page.textContent('.share-note')).trim(), 'Anyone with the link can open it.')
      // (this app names no other site, so nothing is said about what will not work when shared)
      assert.equal(await page.locator('#shareOff').isVisible(), false)
      const pb = await page.locator('#sharePanel').boundingBox()
      assert.ok(pb.x >= 0 && pb.x + pb.width <= 360, JSON.stringify(pb))
      await page.click('#shareCopy')
      await page.locator('#toastList .toast').first().waitFor({ state: 'visible' })
      // the link opens for a visitor (another browser context, no tool): the game plays
      const vctx = await browser.newContext()
      const v = await vctx.newPage()
      const verrors = []
      v.on('console', m => { if (m.type() === 'error') verrors.push(m.text()) })
      v.on('pageerror', e => verrors.push(String(e)))
      await v.goto(first)
      const cell = v.frameLocator('iframe').locator('.cell')
      await cell.first().waitFor({ timeout: 15000 })
      await cell.nth(0).click()
      assert.equal((await cell.nth(0).textContent()).trim(), 'X')
      await sleep(500)
      assert.deepEqual(verrors, [], 'a shared app that sends nothing shows no errors in the console')
      // the same version again: the same link
      await page.click('#shareClose')
      await page.click('#shareBtn')
      await page.locator('#sharePanel').waitFor({ state: 'visible', timeout: 10000 })
      assert.equal(await page.inputValue('#shareUrl'), first)
      // after the connection drops and comes back: still works, still the same link
      await page.evaluate(() => window.skyspell.dropSocket())
      await page.waitForFunction(() => !document.querySelector('#shareBtn').dataset.why, null, { timeout: 15000 })
      await page.click('#shareClose')
      await page.click('#shareBtn')
      await page.locator('#sharePanel').waitFor({ state: 'visible', timeout: 10000 })
      assert.equal(await page.inputValue('#shareUrl'), first)
      // a changed app: a new link
      await show('todo')
      await page.click('#shareClose')
      await page.click('#shareBtn')
      await page.waitForFunction(f => { const v = document.querySelector('#shareUrl').value; return v && v !== f }, first, { timeout: 10000 })
      const second = await page.inputValue('#shareUrl')
      // the list under More: both, newest first; Unshare takes the first one down
      await page.click('#moreBtn')
      await page.locator('#sharedList li').nth(1).waitFor({ timeout: 10000 })
      assert.deepEqual(await page.locator('#sharedList li a').evaluateAll(as => as.map(a => a.href)), [second, first])
      await page.locator(`#sharedList button[data-id="${first.split('/').pop()}"]`).click()
      await page.waitForFunction(() => document.querySelectorAll('#sharedList li').length === 1, null, { timeout: 10000 })
      await v.reload()
      assert.equal((await v.textContent('body')).trim(), 'This page was removed.')
      await vctx.close()
      const reload = await fetch(second)
      assert.equal(reload.status, 200)
      await ctx.close()
      // no share config: no button, no list
      const c2 = await browser.newContext({ viewport: { width: 360, height: 740 } })
      const p2 = await c2.newPage()
      await p2.goto(`http://127.0.0.2:${plain.address().port}/?target=react`)
      await p2.frameLocator('#canvas iframe').locator('#root .app').waitFor({ timeout: 20000 })
      await p2.waitForFunction(() => document.querySelector('#targetSel').options.length > 1, null, { timeout: 10000 })
      assert.equal(await p2.locator('#shareBtn').isVisible(), false)
      assert.equal(await p2.locator('#sharedCard').isVisible(), false)
      await c2.close()
    } finally {
      await browser.close()
      for (const s of [server, plain]) { s.closeAllConnections(); s.close() }
      W.close()
    }
  })
}
