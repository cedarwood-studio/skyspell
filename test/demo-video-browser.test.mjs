// Show the problem, the video half, in a real window: the browser's own screen sharing (its prompt accepted by a launch
// setting), the clip made from only the app's frame, and what is sent. Sharing needs a window to share, so this runs only
// under a display: SKYSPELL_HEADED=1 under xvfb-run (scripts/gate.sh does that where xvfb-run exists).
//   Chromium shares this tab; with region capture (CropTarget) the capture is cropped by the browser, and with it taken
//   away (a second run) by finding the frame in the picture. Firefox's test setting shares the whole screen, which must be
//   refused (only a tab or this window is shared for video): that is checked as it is. The window path (the ring that
//   keeps the frame's place confirmed, the focus rule) is run in both browsers on a capture whose surface type is said
//   to be a window (the capture itself is of the screen or the tab; only its reported type is changed), since no browser
//   can be made to pick a window by itself.
// Each clip is decoded again here and its edges are looked at in every frame it holds: the app's own colour, nothing of the
// tool's panel, the page around the frame or the screen. Skipped unless PLAYWRIGHT_CORE and SKYSPELL_HEADED are set.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadConfig, makeServer } from '../src/server/server.ts'
import { parseDemo } from '../src/pipeline/show-problem.ts'
import { fakeHost, fakeGemini } from './fake-host.mjs'

const PW = process.env.PLAYWRIGHT_CORE
const HEADED = !!process.env.SKYSPELL_HEADED
const BROWSERS = (process.env.SKYSPELL_BROWSERS || 'firefox,chromium').split(',').map(s => s.trim()).filter(Boolean)
const skip = !PW ? 'PLAYWRIGHT_CORE is not set' : !HEADED ? 'SKYSPELL_HEADED is not set (screen sharing needs a window: run under xvfb-run)' : false

// the app: one green page with a red square moving across the middle; its edges are the app's own colour in every frame
const APP = `<style>html, body { margin: 0; height: 100%; } body { background: rgb(0, 160, 0); } .app { height: 100%; position: relative; overflow: hidden; }
  .box { position: absolute; top: 40%; left: 0; width: 60px; height: 60px; background: rgb(220, 20, 20); animation: go 2s linear infinite alternate; } @keyframes go { to { left: 70%; } }</style>
<div class="app"><div class="box"></div><button id="b" style="position:absolute;left:45%;top:70%">Tap</button></div>
<script>const state = store({}, () => {}); function render() {}</script>\n`

async function launchHeaded(name) {
  const pw = await import(pathToFileURL(path.join(PW, 'index.mjs')).href)
  const B = pw[name] || pw.default[name]
  return name === 'chromium'
    ? B.launch({ headless: false, args: ['--auto-accept-this-tab-capture'] })
    : B.launch({ headless: false, firefoxUserPrefs: { 'media.navigator.permission.disabled': true, 'media.getdisplaymedia.enabled': true } })
}
async function startServer(host, gem) {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-demovideo-'))
  process.env.SKYSPELL_DEMO_KEY = 'test-key'
  const tier = model => ({ provider: 'fake', base_url: host.url, api_key_env: 'SKYSPELL_DEMO_KEY', model, usd_per_mtok_in: 0, usd_per_mtok_out: 0, extra: {} })
  fs.writeFileSync(path.join(state, 'config.json'), JSON.stringify({ listen: { host: '127.0.0.2', port: 0 }, state_dir: state, daily_usd: 5, team: { enabled: false }, router: false, demo: { grace_s: 30 },
    code_tiers: { vision: tier('fake-vision'), strong: tier('fake-strong'), builder: tier('fake-builder'), instant: tier('fake-instant'),
      video: { provider: 'fake', api: 'gemini', base_url: gem.url, api_key_env: 'SKYSPELL_DEMO_KEY', model: 'fake-video', usd_per_mtok_in: 0, usd_per_mtok_out: 0 } } }))
  const server = makeServer(loadConfig(path.join(state, 'config.json')))
  await new Promise(r => server.listen(0, '127.0.0.2', r))
  return { server, url: `http://127.0.0.2:${server.address().port}/` }
}

// every frame of a clip, decoded by the browser: its size, and how far its outer ring is from the app's green
async function ringOf(ctx, bytes, skipTop = false) {
  const page = await ctx.newPage()
  try {
    return await page.evaluate(async ([b64, skipTop]) => {
      const blob = new Blob([Uint8Array.from(atob(b64), c => c.charCodeAt(0))], { type: 'video/webm' })
      const v = document.createElement('video'); v.muted = true; v.src = URL.createObjectURL(blob); document.body.append(v)
      await new Promise(res => { v.onloadedmetadata = res; v.onerror = res })
      const c = document.createElement('canvas'), out = []
      const sample = () => {
        c.width = v.videoWidth; c.height = v.videoHeight
        const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(v, 0, 0)
        const d = x.getImageData(0, 0, c.width, c.height).data
        let worst = 0, n = 0, wx = 0, wy = 0
        const ring = 3
        for (let y = 0; y < c.height; y++) for (let xx = 0; xx < c.width; xx++) {
          // (Firefox's own "you are sharing your screen" bar is a window of the browser's, drawn over the top middle of the screen: where
          // it falls inside the frame it is in the clip, and it is the one thing there that is not the app's)
          if (skipTop && y < 40) continue
          if (y >= ring && y < c.height - ring && xx >= ring && xx < c.width - ring) { xx = c.width - ring - 1; continue }
          const i = (y * c.width + xx) * 4
          const dev = Math.max(Math.abs(d[i] - 0), Math.abs(d[i + 1] - 160), Math.abs(d[i + 2] - 0)); if (dev > worst) { worst = dev; wx = xx; wy = y }; n++
        }
        // and the middle is not just the edge colour: the square moves
        const mid = x.getImageData(Math.round(c.width / 2), Math.round(c.height * 0.45), 1, 1).data
        out.push({ png: out.length === 0 || worst > 60 ? c.toDataURL('image/png') : '', w: c.width, h: c.height, worst, wx, wy, n, mid: [...mid].slice(0, 3), t: v.currentTime })
      }
      await v.play().catch(() => {})
      const t0 = performance.now()
      await new Promise(res => { const tick = () => { if (performance.now() - t0 > 6000 || out.length >= 8 || v.ended) return res(); if (v.readyState >= 2 && v.currentTime > out.length * 0.25) sample(); requestAnimationFrame(tick) }; tick() })
      return out
    }, [Buffer.from(bytes).toString('base64'), skipTop])
  } finally { await page.close() }
}


// what the page sees of sharing: the real call, its tracks kept to see them stopped, and the surface type said as asked
// ('real', or what to say: 'window', 'monitor', 'none' for no type); the page's focus as a test says it
const sharing = ([spoof]) => {
  const gdm = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices)
  window.__tracks = []
  navigator.mediaDevices.getDisplayMedia = async c => {
    const st = await gdm(c)
    const t = st.getVideoTracks()[0]
    window.__tracks.push(t)
    if (spoof !== 'real') { const o = t.getSettings.bind(t); t.getSettings = () => { const x = { ...o() }; if (spoof === 'none') delete x.displaySurface; else x.displaySurface = spoof; return x } }
    return st
  }
  document.hasFocus = () => !window.__blurred
}

async function demonstrate(browser, url, { spoof = 'real', noCrop = false, hide = null, seconds = 3.6, blurAt = null }) {
  const ctx = await browser.newContext({ viewport: { width: 1100, height: 760 } })
  const page = await ctx.newPage()
  await page.addInitScript(([src, noCrop, sh]) => { try { localStorage.setItem('skyspell-code-draft-plain', src); localStorage.removeItem('skyspell-phone') } catch {}; if (noCrop) { try { delete window.CropTarget } catch {} } }, [APP, noCrop])
  await page.addInitScript(sharing, [spoof])
  const posts = []
  await page.route('**/api/demo?*', async r => { posts.push(r.request().postDataBuffer()); await r.continue() })
  await page.goto(`${url}?mode=code&target=plain`)
  await page.frameLocator('#canvas iframe').locator('#b').waitFor({ timeout: 30000 })
  await page.waitForFunction(() => document.getElementById('demoBtn'), null, { timeout: 15000 })
  await page.waitForTimeout(800)
  await page.click('#demoBtn')
  await page.waitForFunction(() => document.getElementById('demoBtn').getAttribute('aria-pressed') === 'true', null, { timeout: 40000 })
  const line = await page.textContent('#demoLine')
  const t0 = Date.now()
  await page.waitForTimeout(700)
  await page.frameLocator('#canvas iframe').locator('#b').click()
  if (hide != null) { await page.waitForTimeout(hide); await page.evaluate(() => { for (const d of document.body.querySelectorAll('div')) if (/rgb\(255, 0, 255\)/.test(d.style.border)) d.style.display = 'none' }) }
  if (blurAt != null) { await page.waitForTimeout(blurAt); await page.evaluate(() => { window.__blurred = true }) }
  await page.waitForTimeout(Math.max(0, seconds * 1000 - (Date.now() - t0)))
  await page.click('#demoBtn')
  await page.waitForFunction(() => /Saw it, working on it|Could not|Nothing could be captured/.test(document.getElementById('demoLine').textContent), null, { timeout: 40000 })
  const ended = await page.evaluate(() => (window.__tracks || []).map(t => t.readyState))
  const noVideo = await page.getAttribute('#demoBtn', 'data-no-video')
  return { ctx, page, posts, line, ended, noVideo, d: parseDemo(posts.at(-1)) }
}

for (const name of BROWSERS) {
  test(`${name}: the video holds the app's frame and nothing else`, { skip, timeout: 600000 }, async t => {
    const host = await fakeHost(() => ({ text: 'The square slides to the right and back.' }))
    const gem = await fakeGemini()
    const S = await startServer(host, gem)
    const browser = await launchHeaded(name)
    const framed = async (r, { top = name === 'firefox' } = {}) => {
      const fr = await r.page.locator('#canvas iframe').boundingBox()
      const frames = await ringOf(r.ctx, r.d.video.bytes, top)
      assert.ok(frames.length >= 3, `frames decoded: ${frames.length}`)
      for (const f of frames) {
        assert.ok(Math.abs(f.w / f.h - fr.width / fr.height) / (fr.width / fr.height) < 0.05, `its shape is the frame's: ${f.w}x${f.h} against ${Math.round(fr.width)}x${Math.round(fr.height)}`)
        assert.ok(f.w <= 640 && f.h <= 640, 'sized for a model')
        assert.ok(f.worst <= 60, `the edges are the app's green in every frame, nothing of the page around it, no ring (worst ${f.worst} at ${f.wx},${f.wy} of ${f.w}x${f.h})`)
      }
      assert.ok(new Set(frames.map(f => f.mid.join())).size >= 2, `it moves: ${JSON.stringify(frames.map(f => f.mid))}`)
      return frames
    }
    try {
      // --- a screen, or a surface that is not said to be a tab or a window: refused before a frame is read ---
      for (const [label, spoof] of name === 'firefox' ? [['the whole screen (what Firefox\'s test setting shares)', 'real'], ['a screen, said so', 'monitor'], ['a surface whose type is not said', 'none']] : [['a screen, said so', 'monitor'], ['a surface whose type is not said', 'none']])
        await t.test(`${label}: no video; the pictures and the timeline go, and the line says why`, async () => {
          const r = await demonstrate(browser, S.url, { spoof })
          try {
            assert.equal(r.d.video, null, 'no video was made'); assert.equal(r.d.videoWhy, '')
            assert.ok(r.d.pictures.length >= 2 && r.d.timeline.some(e => e.k === 'click'), 'pictures and timeline went')
            assert.match(r.line, /Only a tab or this window can be shared for video, so it is using pictures only\./)
            assert.ok(r.ended.length >= 1 && r.ended.every(s => s === 'ended'), `the share was stopped at once: ${r.ended}`)
            assert.equal(await r.page.isVisible('#notice'), false)
          } finally { await r.ctx.close() }
        })

      // --- a tab (Chromium), with the browser's own crop and without it ---
      if (name === 'chromium') for (const [label, noCrop] of [['this tab, cropped by the browser (region capture)', false], ['this tab, the frame found in the picture', true]])
        await t.test(label, async () => {
          const r = await demonstrate(browser, S.url, { noCrop })
          try {
            assert.ok(r.d.video, `a video went (${r.d.videoWhy}; ${r.line}; ${r.noVideo})`)
            assert.equal(r.d.video.mime, 'video/webm'); assert.ok(r.d.video.seconds >= 2.5 && r.d.video.seconds <= 7, `${r.d.video.seconds} s`)
            assert.ok(r.d.video.bytes.length < 1.5 * 1024 * 1024)
            await framed(r)
            assert.ok(r.d.timeline.some(e => e.k === 'click'))
          } finally { await r.ctx.close() }
        })

      // --- this window: the ring, the focus rule ---
      await t.test('this window (the surface said to be one): the frame is found, only it is recorded, no ring in the clip', async () => {
        const r = await demonstrate(browser, S.url, { spoof: 'window' })
        try {
          assert.ok(r.d.video, `a video went (${r.d.videoWhy}; ${r.line})`)
          assert.ok(r.d.video.seconds >= 2.5, `${r.d.video.seconds} s`)
          await framed(r)
        } finally { await r.ctx.close() }
      })
      await t.test('this window: the clip ends when the frame\'s place on the screen cannot be confirmed (its ring is gone)', async () => {
        const r = await demonstrate(browser, S.url, { spoof: 'window', hide: 1200, seconds: 6 })
        try {
          assert.ok(r.d.video, `a video went (${r.d.videoWhy}; ${r.line})`)
          assert.ok(r.d.video.seconds < 4, `it ended at the loss: ${r.d.video.seconds} s of a 6 s demonstration`)
          assert.match(await r.page.textContent('#demoLine'), /could not be confirmed|stopped early|Saw it/)
          await framed(r)
        } finally { await r.ctx.close() }
      })
      await t.test('this window: the clip ends when the page loses focus', async () => {
        const r = await demonstrate(browser, S.url, { spoof: 'window', blurAt: 1800, seconds: 7 })
        try {
          assert.ok(r.d.video, `a video went (${r.d.videoWhy}; ${r.line})`)
          assert.ok(r.d.video.seconds < 5, `it ended when the focus went: ${r.d.video.seconds} s of a 7 s demonstration`)
        } finally { await r.ctx.close() }
      })
    } finally { await browser.close(); S.server.closeAllConnections?.(); S.server.close(); host.close(); gem.close() }
  })
}
