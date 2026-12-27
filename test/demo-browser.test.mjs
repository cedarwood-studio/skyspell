// Show the problem in real browsers, through the real page, frame and server (stand-in model hosts): the timeline and the
// pictures the frame takes for each kind of app (React, Preact, Alpine, Hotwire, Plain HTML) and for a 2D canvas and a
// WebGL scene (including one drawn behind the page at z-index -1, and one that is not redrawn); what leaves the page and
// what does not (a password never, a picture or video never to a download, nothing from another host); and each state of
// the button: sharing denied, no screen sharing at all (a phone), the daily stop, a stop, a press that is too short.
// The video half needs a real window to share, and has its own file (test/demo-video-browser.test.mjs).
// Skipped unless PLAYWRIGHT_CORE points at a playwright-core install. SKYSPELL_BROWSERS picks the browsers (default
// "firefox,chromium"). SKYSPELL_PICTURES_DIR, when set, is where the pictures and toolbar screenshots are written to look at.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadConfig, makeServer } from '../src/server/server.ts'
import { parseDemo } from '../src/pipeline/show-problem.ts'
import { launch } from '../tools/browser-replay.mjs'
import { fakeHost, fakeGemini } from './fake-host.mjs'

const PW = process.env.PLAYWRIGHT_CORE
const BROWSERS = (process.env.SKYSPELL_BROWSERS || 'firefox,chromium').split(',').map(s => s.trim()).filter(Boolean)
const OUT = process.env.SKYSPELL_PICTURES_DIR || ''
const FX = path.join(import.meta.dirname, '..', 'scenarios', 'fixtures')
const BOARD = { react: 'react/board-playable.jsx', preact: 'preact/board-playable.js', alpine: 'alpine/board-playable.html', hotwire: 'hotwire/board-playable.html', plain: 'plain/board-playable.html' }
const draftKey = t => (t === 'react' ? 'skyspell-code-draft' : `skyspell-code-draft-${t}`)

async function startServer(host, gem, extra = {}) {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-demo-'))
  process.env.SKYSPELL_DEMO_KEY = 'test-key'
  const tier = model => ({ provider: 'fake', base_url: host.url, api_key_env: 'SKYSPELL_DEMO_KEY', model, usd_per_mtok_in: 0, usd_per_mtok_out: 0, extra: {} })
  const video = { provider: 'fake', api: 'gemini', base_url: gem.url, api_key_env: 'SKYSPELL_DEMO_KEY', model: 'fake-video', usd_per_mtok_in: 0, usd_per_mtok_out: 0 }
  fs.writeFileSync(path.join(state, 'config.json'), JSON.stringify({ listen: { host: '127.0.0.2', port: 0 }, state_dir: state, daily_usd: 5, team: { enabled: false }, router: false, demo: { grace_s: 30 },
    code_tiers: { vision: tier('fake-vision'), strong: tier('fake-strong'), builder: tier('fake-builder'), instant: tier('fake-instant'), video }, ...extra }))
  const server = makeServer(loadConfig(path.join(state, 'config.json')))
  await new Promise(r => server.listen(0, '127.0.0.2', r))
  return { server, url: `http://127.0.0.2:${server.address().port}/` }
}

// the page with an app on it; display: 'none' (no screen sharing, as on a phone), 'denied' (the prompt is refused) or
// 'real' (left alone: headless browsers refuse it, so it is the same as denied here)
async function open(browser, url, { target = 'plain', source, viewport = { width: 1200, height: 900 }, display = 'none', ready = '.cell' } = {}) {
  const ctx = await browser.newContext({ viewport })
  const page = await ctx.newPage()
  await page.addInitScript(([key, src, display]) => {
    try { localStorage.setItem(key, src); localStorage.removeItem('skyspell-phone') } catch {}
    window.__gdm = 0
    if (display === 'none') { try { Object.defineProperty(navigator.mediaDevices, 'getDisplayMedia', { value: undefined }) } catch {} }
    else if (display === 'denied') navigator.mediaDevices.getDisplayMedia = () => { window.__gdm++; return Promise.reject(Object.assign(new Error('no'), { name: 'NotAllowedError' })) }
  }, [draftKey(target), source, display])
  const posts = [], external = [], downloads = []
  await page.route('**/api/demo?*', async r => { posts.push(r.request().postDataBuffer()); await r.continue() })
  page.on('request', r => { const u = r.url(); if (!u.startsWith(new URL(url).origin) && !/^(data|blob|about):/.test(u)) external.push(u) })
  page.on('download', d => downloads.push(d.suggestedFilename()))
  await page.goto(`${url}?mode=code&target=${target}`)
  await page.frameLocator('#canvas iframe').locator(ready).first().waitFor({ state: 'attached', timeout: 30000 })
  await page.waitForFunction(() => document.getElementById('demoBtn') && document.getElementById('undoBtn'), null, { timeout: 15000 })
  await page.waitForTimeout(500)
  return { ctx, page, frame: page.frames().find(f => f.url().includes('frame.html')), posts, external, downloads }
}
const line = page => page.textContent('#demoLine')
// press, do something in the app, press again; the demonstration as posted
async function show(P, doing, { ms = 1900, done = /Saw it, working on it|Could not|refused|spending limit|Nothing could be captured|too short|could not be sent/ } = {}) {
  const { page } = P
  await page.click('#demoBtn')
  await page.waitForFunction(() => document.getElementById('demoBtn').getAttribute('aria-pressed') === 'true', null, { timeout: 15000 })
  const t0 = Date.now()
  await page.waitForTimeout(300)
  await doing()
  await page.waitForTimeout(Math.max(0, ms - (Date.now() - t0)))
  await page.click('#demoBtn')
  await page.waitForFunction(re => new RegExp(re).test(document.getElementById('demoLine').textContent), done.source, { timeout: 60000 }).catch(async e => { throw new Error(`${e.message} (the line said: "${await page.textContent('#demoLine')}"; ${P.posts.length} posted)`) })
  return P.posts.length ? parseDemo(P.posts.at(-1)) : null
}
// the brightness and colours of a JPEG, decoded by the browser
const look = (page, bytes, points = []) => page.evaluate(async ({ b64, points }) => {
  const img = new Image(); img.src = `data:image/jpeg;base64,${b64}`; await img.decode()
  const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight
  const x = c.getContext('2d'); x.drawImage(img, 0, 0)
  const d = x.getImageData(0, 0, c.width, c.height).data
  let lit = 0
  for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 30) lit++
  return { w: c.width, h: c.height, lit: lit / (c.width * c.height), at: points.map(([fx, fy]) => [...x.getImageData(Math.round(fx * c.width), Math.round(fy * c.height), 1, 1).data].slice(0, 3)) }
}, { b64: Buffer.from(bytes).toString('base64'), points })
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 30)

for (const name of BROWSERS) {
  test(`${name}: Show the problem`, { skip: !PW && 'PLAYWRIGHT_CORE is not set', timeout: 600000 }, async t => {
    let visionDelay = 0
    const host = await fakeHost(rec => (rec.model === 'fake-vision' ? { text: 'The mark appears and then the board is stuck.', delay_ms: visionDelay } : { text: 'NONE' }))
    const gem = await fakeGemini()
    const S = await startServer(host, gem)
    const browser = await launch(name)
    try {
      for (const kind of Object.keys(BOARD)) await t.test(`${kind}: a timeline of what was done and what the app did, pictures at the moments that matter, and no password`, async () => {
        const P = await open(browser, S.url, { target: kind, source: fs.readFileSync(path.join(FX, BOARD[kind]), 'utf8') })
        try {
          const n = host.seen.length
          const d = await show(P, async () => {
            const f = P.frame
            await f.locator('.cell').nth(0).click(); await P.page.waitForTimeout(500)
            await P.page.keyboard.press('ArrowRight'); await P.page.keyboard.press('q'); await P.page.waitForTimeout(200)
            await f.evaluate(() => { const i = document.createElement('input'); i.type = 'text'; i.id = 'tx'; i.setAttribute('aria-label', 'Search'); i.style.cssText = 'position:fixed;left:8px;bottom:40px'; document.body.append(i) })
            await f.locator('#tx').click(); await P.page.keyboard.type('visible123'); await P.page.waitForTimeout(900)
            await f.evaluate(() => { const i = document.createElement('input'); i.type = 'password'; i.id = 'pw'; i.style.cssText = 'position:fixed;left:8px;bottom:8px'; document.body.append(i) })
            await f.locator('#pw').click(); await P.page.keyboard.type('hunter2'); await P.page.waitForTimeout(900)
            await f.evaluate(() => { setTimeout(() => { throw new Error('boom from the app') }, 0); console.error('a logged problem') })
            await P.page.waitForTimeout(300)
            await f.locator('.cell').nth(4).click()
          }, { ms: 3200 })
          assert.ok(d, `a demonstration was posted (${await line(P.page)})`)
          const kinds = d.timeline.map(e => e.k)
          for (const k of ['start', 'click', 'key', 'type', 'error', 'console']) assert.ok(kinds.includes(k), `${k} is in the timeline: ${JSON.stringify(d.timeline)}`)
          assert.ok(d.timeline.find(e => e.k === 'click').what.startsWith('a button'), 'a click names what was clicked')
          assert.deepEqual(d.timeline.find(e => e.k === 'key'), { ...d.timeline.find(e => e.k === 'key'), key: 'ArrowRight' })
          const ty = d.timeline.find(e => e.k === 'type' && e.field === 'password'); assert.equal(ty.field, 'password'); assert.equal(ty.chars, 7); assert.equal(ty.text, undefined)
          assert.match(d.timeline.find(e => e.k === 'error').what, /boom from the app/)
          assert.match(d.timeline.find(e => e.k === 'console').what, /a logged problem/)
          assert.ok(!P.posts.at(-1).includes('hunter2') && !P.posts.at(-1).includes('visible123'), 'what was typed, into a password field or any other, is not in what was sent')
          const tx = d.timeline.filter(e => e.k === 'type').find(e => e.field !== 'password'); assert.equal(tx.chars, 10); assert.equal(tx.label, 'Search'); assert.equal(tx.text, undefined)
          assert.ok(d.timeline.some(e => e.k === 'key' && e.key === 'a character key') && !d.timeline.some(e => e.k === 'key' && e.key === 'q'), 'a character key is only said to be one')
          assert.ok(d.timeline.every((e, i, a) => !i || a[i - 1].t <= e.t), 'in time order')
          // pictures: the start and the end, and some between; each a bounded, non-blank JPEG that shows the app
          const pics = d.pictures
          assert.ok(pics.length >= 3 && pics.length <= 6, `${pics.length} pictures: ${pics.map(p => p.why)}`)
          assert.equal(pics[0].why, 'the start'); assert.equal(pics.at(-1).why, 'the end')
          assert.ok(pics.some(p => p.why === 'after a tap or click') && pics.some(p => /error/.test(p.why)), pics.map(p => p.why).join())
          for (const [i, p] of pics.entries()) {
            assert.ok(p.bytes.length <= 150000 && Math.max(p.w, p.h) <= 768, `${p.bytes.length} B, ${p.w}x${p.h}`)
            const l = await look(P.page, p.bytes)
            assert.ok(l.lit > 0.2, `picture ${i} (${p.why}) shows the app: ${Math.round(l.lit * 100)}% lit`)
            if (OUT) fs.writeFileSync(path.join(OUT, `demo-${kind}-${name}-${i}.jpg`), p.bytes)
          }
          assert.notDeepEqual(pics[0].bytes, pics.at(-1).bytes, 'a mark was played: the end differs from the start')
          // the vision tier got the same pictures, each labelled with its time and why, and the timeline as fenced data
          const vis = host.seen.slice(n).find(h => h.model === 'fake-vision')
          assert.equal(vis.user.filter(c => c.type === 'image_url').length, pics.length)
          assert.match(vis.user.at(-1).text, /<<<<<<< TIMELINE [0-9a-f]{12}\n[\s\S]*typed 7 characters into a password field; what was typed/)
          // nothing was downloaded, nothing was asked of another host, no error in the app from showing it (but the one thrown)
          assert.deepEqual(P.downloads, []); assert.deepEqual(P.external, [])
          // the frame put back what it wrapped
          assert.equal(await P.frame.evaluate(() => console.error.name), 'error', 'console.error is the browser\'s own again')
          assert.equal(await P.page.getAttribute('#demoBtn', 'aria-pressed'), 'false')
          assert.equal(await P.page.evaluate(() => window.__gdm), 0, 'no screen sharing was asked of a browser that has none')
          assert.match(await line(P.page), /Saw it, working on it\./)
        } finally { await P.ctx.close() }
      })

      // a drawing area: 2D, and WebGL where the browser has it (headless Firefox has none)
      const BASE = 'html, body { margin: 0; height: 100%; } body { background: #000; }'
      const GLAPP = (extra, loop) => `<style>${BASE} canvas { ${extra} } .t { position: fixed; left: 8px; top: 8px; color: #fff; font: 14px sans-serif; }</style>\n<div class="app"><div class="t" id="t">taps 0</div><canvas id="g" width="600" height="400"></canvas></div>\n<script>\nconst gl = document.getElementById('g').getContext('webgl')\ndocument.body.addEventListener('click', () => { document.getElementById('t').textContent = 'taps ' + (++window.n || (window.n = 1)) })\nfunction frame() { gl.disable(gl.SCISSOR_TEST); gl.clearColor(0, 0.8, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.enable(gl.SCISSOR_TEST); gl.scissor(100, 50, 100, 100); gl.clearColor(1, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); ${loop} }\n${loop.includes('requestAnimationFrame') ? 'requestAnimationFrame(frame)' : 'frame()'}\n</script>\n`
      if (name === 'chromium') {
        await t.test('a WebGL scene redrawn every frame, even one behind the page at z-index -1: its picture shows it', async () => {
          // (a common case: an animated 3D background behind a game)
          for (const [label, css] of [['in the page', 'position: absolute; left: 0; top: 0; width: 600px; height: 400px;'], ['behind it (z-index -1)', 'position: fixed; left: 0; top: 0; width: 100%; height: 100%; z-index: -1;']]) {
            const P = await open(browser, S.url, { source: GLAPP(css, 'requestAnimationFrame(frame)'), ready: '#g' })
            try {
              const d = await show(P, async () => { await P.page.mouse.click(300, 300) }, { ms: 1800 })
              assert.ok(d.pictures.length >= 2, label)
              const last = d.pictures.at(-1)
              const l = await look(P.page, last.bytes, [[0.05, 0.15]])
              assert.ok(l.lit > (css.includes('fixed') ? 0.7 : 0.2), `${label}: the scene is in the picture (${Math.round(l.lit * 100)}% lit)`)
              assert.ok(near(l.at[0], [0, 204, 0]), `${label}: green where the scene is green: ${JSON.stringify(l.at)}`)
              if (OUT) fs.writeFileSync(path.join(OUT, `demo-webgl-${label.replace(/\W+/g, '-')}-${name}.jpg`), last.bytes)
              assert.ok(d.timeline.some(e => e.k === 'canvas' && /still/.test(e.what)), `${label}: the timeline says the drawing area is still (it redraws the same picture): ${JSON.stringify(d.timeline.filter(e => e.k === 'canvas'))}`)
              assert.ok(!d.pictures.some(p => p.notes.length), `${label}: nothing was left out`)
            } finally { await P.ctx.close() }
          }
        })
        await t.test('a WebGL scene that is not redrawn reads blank, and the picture says so; the timeline still says what happened', async () => {
          const P = await open(browser, S.url, { source: GLAPP('position: absolute; left: 0; top: 0; width: 600px; height: 400px;', ''), ready: '#g' })
          try {
            const n = host.seen.length
            await P.page.waitForTimeout(500)
            const d = await show(P, async () => { await P.page.mouse.click(300, 300) }, { ms: 1800 })
            assert.ok(d.pictures.every(p => p.notes.some(x => /WebGL canvas read as empty/.test(x))), JSON.stringify(d.pictures.map(p => p.notes)))
            const vis = host.seen.slice(n).find(h => h.model === 'fake-vision')
            assert.ok(vis.user.some(c => c.type === 'text' && /Not in this picture: a WebGL canvas read as empty/.test(c.text)), 'the model is told the picture could not show it')
            assert.ok(d.timeline.some(e => e.k === 'click'))
          } finally { await P.ctx.close() }
        })
      }

      await t.test('no screen sharing (a phone): the pictures and the timeline go, with no error and no prompt', async () => {
        const P = await open(browser, S.url, { source: fs.readFileSync(path.join(FX, BOARD.plain), 'utf8'), display: 'none', viewport: { width: 390, height: 844 } })
        try {
          const d = await show(P, async () => { await P.frame.locator('.cell').nth(1).click() })
          assert.ok(d.pictures.length >= 2); assert.equal(d.video, null); assert.equal(d.videoWhy, '')
          assert.equal(await P.page.isVisible('#notice'), false); assert.equal(await P.page.isVisible('#appError'), false)
          assert.equal(await P.page.getAttribute('#demoBtn', 'aria-pressed'), 'false')
          assert.equal(host.seen.filter(h => h.model === 'fake-vision').length > 0, true); assert.equal(gem.seen.length, 0, 'no video, so the video tier is not asked')
        } finally { await P.ctx.close() }
      })

      await t.test('sharing refused: the same, and the line says why the video is not there', async () => {
        const P = await open(browser, S.url, { source: fs.readFileSync(path.join(FX, BOARD.plain), 'utf8'), display: 'denied' })
        try {
          await P.page.click('#demoBtn')
          await P.page.waitForFunction(() => document.getElementById('demoBtn').getAttribute('aria-pressed') === 'true', null, { timeout: 15000 })
          assert.match(await line(P.page), /Sharing was not allowed, so it is using pictures only\./)
          assert.equal(await P.page.evaluate(() => window.__gdm), 1, 'it asked once')
          await P.frame.locator('.cell').nth(2).click(); await P.page.waitForTimeout(1700)
          await P.page.click('#demoBtn')
          await P.page.waitForFunction(() => /Saw it/.test(document.getElementById('demoLine').textContent), null, { timeout: 30000 })
          const d = parseDemo(P.posts.at(-1)); assert.equal(d.video, null); assert.ok(d.pictures.length >= 2)
          assert.equal(await P.page.isVisible('#notice'), false)
        } finally { await P.ctx.close() }
      })

      await t.test('the connection drops while it is written up: the page is told again where it stands, and is not left waiting', async () => {
        // (found in the gate on a busy machine: the word that it was written up was sent while the page was away, and the
        // line stayed on "Writing up what it saw..." for ever)
        const P = await open(browser, S.url, { source: fs.readFileSync(path.join(FX, BOARD.plain), 'utf8'), display: 'none' })
        try {
          await P.page.click('#demoBtn')
          await P.page.waitForFunction(() => document.getElementById('demoBtn').getAttribute('aria-pressed') === 'true', null, { timeout: 15000 })
          await P.frame.locator('.cell').nth(1).click(); await P.page.waitForTimeout(1600)
          visionDelay = 1200
          const sent = P.page.waitForResponse(r => /\/api\/demo\?/.test(r.url()))
          await P.page.click('#demoBtn')
          await sent
          await P.page.evaluate(() => window.skyspell.dropSocket())   // (the model takes another 1.2 s: its answer is told while the page is away)
          await P.page.waitForTimeout(1800)
          await P.page.waitForFunction(() => /Saw it, working on it/.test(document.getElementById('demoLine').textContent), null, { timeout: 30000 })
        } finally { visionDelay = 0; await P.ctx.close() }
      })

      await t.test('a toast raised while a demonstration is captured is not on screen then (so not in the clip), and shows when it ends', async () => {
        const P = await open(browser, S.url, { source: fs.readFileSync(path.join(FX, BOARD.plain), 'utf8'), display: 'denied' })
        try {
          await P.page.click('#demoBtn')
          await P.page.waitForFunction(() => document.getElementById('demoBtn').getAttribute('aria-pressed') === 'true', null, { timeout: 15000 })
          await P.page.evaluate(() => window.skyspell.toast('Raised during the capture', 120000))   // (long enough to outlast a slow write-up on a busy machine; what is asserted is where it is, not how long it lasts)
          assert.equal(await P.page.locator('#toasts').evaluate(e => getComputedStyle(e).visibility), 'hidden')
          await P.page.waitForTimeout(1700)
          await P.page.click('#demoBtn')
          await P.page.waitForFunction(() => /Saw it/.test(document.getElementById('demoLine').textContent), null, { timeout: 60000 }).catch(async e => { throw new Error(`${e.message} (the line said: "${await P.page.textContent('#demoLine')}"; ${P.posts.length} posted)`) })
          assert.equal(await P.page.locator('#toasts').evaluate(e => getComputedStyle(e).visibility), 'visible')
          assert.ok((await P.page.locator('#toastList .toast-text').allTextContents()).includes('Raised during the capture'), 'it is shown after, not lost')
        } finally { await P.ctx.close() }
      })

      await t.test('a press that is too short sends nothing; Stop everything while showing throws it away', async () => {
        const P = await open(browser, S.url, { source: fs.readFileSync(path.join(FX, BOARD.plain), 'utf8') })
        try {
          const n = host.seen.length
          await P.page.click('#demoBtn'); await P.page.waitForFunction(() => document.getElementById('demoBtn').getAttribute('aria-pressed') === 'true')
          await P.page.click('#demoBtn')
          await P.page.waitForFunction(() => /too short/.test(document.getElementById('demoLine').textContent), null, { timeout: 10000 }).catch(async e => { throw new Error(`${e.message} (line: ${await line(P.page)})`) })
          assert.equal(P.posts.length, 0)
          await P.page.click('#demoBtn'); await P.page.waitForFunction(() => document.getElementById('demoBtn').getAttribute('aria-pressed') === 'true')
          await P.frame.locator('.cell').nth(3).click(); await P.page.waitForTimeout(600)
          await P.page.click('#stopAllBtn')
          await P.page.waitForFunction(() => /Stopped\. Nothing was sent\./.test(document.getElementById('demoLine').textContent), null, { timeout: 10000 })
          assert.equal(await P.page.getAttribute('#demoBtn', 'aria-pressed'), 'false')
          await P.page.waitForTimeout(500)
          assert.equal(P.posts.length, 0); assert.equal(host.seen.length, n, 'no model was asked')
          // the frame stopped recording: a click now is not in a later demonstration's timeline
          const d = await show(P, async () => { await P.frame.locator('.cell').nth(5).click() })
          assert.equal(d.timeline.filter(e => e.k === 'click').length, 1)
        } finally { await P.ctx.close() }
      })

      await t.test('the toolbar: Pointing and Show the problem are in the main controls, not under More; the two lines show only while the button is in use, its tooltip says what it does', async () => {
        for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
          const P = await open(browser, S.url, { source: fs.readFileSync(path.join(FX, BOARD.plain), 'utf8'), viewport })
          try {
            const { page } = P
            assert.equal(await page.isVisible('#pointBtn'), true); assert.equal(await page.isVisible('#demoBtn'), true)
            assert.equal(await page.isVisible('#moreBody'), false, 'More is closed')
            assert.equal(await page.locator('#moreBody #pointBtn, #moreBody #demoBtn').count(), 0)
            assert.equal(await page.getAttribute('#demoBtn', 'aria-label'), 'Show the problem')
            assert.equal(await page.getAttribute('#pointBtn', 'aria-label'), 'Pointing: on'); assert.equal(await page.getAttribute('#pointBtn', 'aria-pressed'), 'true')
            assert.equal(await page.evaluate(() => [...document.querySelectorAll('#pointBtn .btn-label, #demoBtn .btn-label')].every(s => s.getBoundingClientRect().width <= 1)), true, 'icons, their words hidden')
            const wide = viewport.width > 720
            assert.equal(await page.isVisible('#demoNote'), false, 'no standing text at rest')
            const words = await page.textContent('#demoNote')
            assert.match(words, /Press, make the app go wrong for up to 20 seconds, press again\. A model watches and writes down what went wrong\. Nothing is saved\./)
            assert.match(words, /The browser may ask to share this tab so the model can see motion\. Only the app's area is sent; say no and it gets pictures only\./)
            assert.ok(!/—/.test(words) && !/private/i.test(words))
            await page.focus('#demoBtn'); await page.keyboard.press('Shift+Tab'); await page.keyboard.press('Tab')
            await page.locator('#tip').waitFor({ state: 'visible' })
            assert.match(await page.textContent('#tip'), /^Show the problem: make the app go wrong/)
            assert.equal(await page.isVisible('#demoNote'), false, 'focus shows the tooltip, not the paragraph')
            await page.keyboard.press('Escape')
            // Pointing is a toggle, on and off; each says its state to a screen reader
            for (const [pressed, label] of [['false', 'Pointing: off'], ['true', 'Pointing: on']]) {
              await page.click('#pointBtn')
              assert.equal(await page.getAttribute('#pointBtn', 'aria-pressed'), pressed); assert.equal(await page.getAttribute('#pointBtn', 'aria-label'), label)
            }
            // the rows: the second row's buttons sit under the first's, none off the window
            // (the layout is read once it has settled, not after a fixed time: on a busy machine the first paint comes late)
            await page.waitForFunction(() => { const y = id => document.getElementById(id).getBoundingClientRect().y; return y('pointBtn') === y('demoBtn') && y('pointBtn') > y('undoBtn') }, null, { timeout: 10000 }).catch(() => {})
            const boxes = await page.evaluate(() => ['undoBtn', 'approveBtn', 'downloadBtn', 'pointBtn', 'demoBtn'].map(id => { const r = document.getElementById(id).getBoundingClientRect(); return { id, x: r.x, y: r.y, w: r.width, h: r.height } }))
            for (const b of boxes) assert.ok(b.x >= 0 && b.x + b.w <= viewport.width && b.w >= 44 && b.h >= 36, JSON.stringify(b))
            assert.ok(boxes[3].y === boxes[4].y && boxes[3].y > boxes[0].y, 'Pointing and Show the problem share the second row')
            if (OUT) await page.screenshot({ path: path.join(OUT, `toolbar-${name}-${viewport.width}.png`), clip: { x: 0, y: wide ? 0 : viewport.height * 0.4, width: viewport.width, height: wide ? 330 : viewport.height * 0.6 } })
          } finally { await P.ctx.close() }
        }
      })
    } finally { await browser.close(); S.server.closeAllConnections?.(); S.server.close(); host.close(); gem.close() }
  })

  test(`${name}: the daily stop: the button says so, and nothing is captured, asked of the browser or sent`, { skip: !PW && 'PLAYWRIGHT_CORE is not set', timeout: 120000 }, async () => {
    const host = await fakeHost(() => ({ text: 'x' }))
    const gem = await fakeGemini()
    const S = await startServer(host, gem, { daily_usd: 0 })
    const browser = await launch(name)
    try {
      const P = await open(browser, S.url, { source: fs.readFileSync(path.join(FX, BOARD.plain), 'utf8'), display: 'denied' })
      try {
        await P.page.click('#demoBtn')
        await P.page.waitForFunction(() => /spending limit is reached\. Nothing was sent\./.test(document.getElementById('demoLine').textContent), null, { timeout: 10000 })
        assert.equal(await P.page.getAttribute('#demoBtn', 'aria-pressed'), 'false')
        assert.equal(await P.page.evaluate(() => window.__gdm), 0, 'the browser was not asked to share anything')
        assert.equal(P.posts.length, 0); assert.equal(host.seen.length, 0)
      } finally { await P.ctx.close() }
    } finally { await browser.close(); S.server.closeAllConnections?.(); S.server.close(); host.close(); gem.close() }
  })
}
