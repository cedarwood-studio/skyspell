// A picture of what the app shows (the look tool's picture mode), drawn in the sandboxed frame and passed through the
// page and the server to the vision tier (a stand-in model host here): a DOM app, a 2D canvas app and a WebGL app (in
// Chromium; headless Firefox has no WebGL) come back as a non-blank JPEG of bounded size with the expected colours at
// known points; the app's pictures from other sites are in it (read with CORS where the host allows it, else fetched by the
// tool's server), and one that neither can read is a labeled box the result names; a capture that fails is reported as
// such and never as an app error. Then the check after a change to a canvas app, through a stubbed replay: a still canvas that
// changed, one that did not, and an animated one.
// Skipped unless PLAYWRIGHT_CORE points at a playwright-core install. SKYSPELL_BROWSERS picks the browsers (default
// "firefox,chromium"). SKYSPELL_PICTURES_DIR, when set, is where the pictures are written for a person to look at.
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core node --test test/capture.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import zlib from 'node:zlib'
import { loadConfig, makeServer } from '../src/server/server.ts'
import { launch, runScenario } from '../tools/browser-replay.mjs'
import { fakeHost } from './fake-host.mjs'

const PW = process.env.PLAYWRIGHT_CORE
const BROWSERS = (process.env.SKYSPELL_BROWSERS || 'firefox,chromium').split(',').map(s => s.trim()).filter(Boolean)
const OUT = process.env.SKYSPELL_PICTURES_DIR || ''

const BASE = 'html, body, #root { margin: 0; height: 100%; }'
const STORE = '<script>const state = store({}, () => {})</script>'
const APPS = {
  dom: `<style>\n  ${BASE}\n  body { background: rgb(244, 241, 234); color: #1d2430; font-family: sans-serif; }\n  .app { padding: 20px; }\n  .card { position: absolute; left: 40px; top: 120px; width: 200px; height: 100px; background: rgb(200, 30, 30); color: #fff; border-radius: 12px; font-size: 24px; padding: 10px; box-sizing: border-box; }\n  .ok::after { content: " done"; }\n  .far { position: absolute; left: 300px; top: 120px; width: 80px; height: 80px; }\n  .after { position: absolute; left: 400px; top: 120px; width: 60px; height: 60px; background: rgb(20, 150, 40); }\n</style>\n<div class="app"><h1>Picture</h1><div class="card ok">Hello</div><img class="far" src="https://pictures.example.test/far.png"><div class="after"></div></div>\n${STORE}\n`,
  c2d: `<style>\n  ${BASE}\n  body { background: rgb(34, 34, 34); color: #eee; font-family: sans-serif; }\n  .app { padding: 0; }\n  canvas { position: absolute; left: 20px; top: 80px; width: 300px; height: 200px; }\n</style>\n<div class="app"><h1>Two D</h1><canvas id="c" width="300" height="200"></canvas></div>\n<script>\nconst state = store({}, render)\nfunction render() { const x = document.getElementById('c').getContext('2d'); x.fillStyle = 'rgb(0, 0, 255)'; x.fillRect(0, 0, 300, 200); x.fillStyle = 'rgb(255, 255, 0)'; x.fillRect(100, 50, 100, 100) }\nrender()\n</script>\n`,
  gl: `<style>\n  ${BASE}\n  body { background: rgb(0, 0, 0); color: #fff; font-family: sans-serif; }\n  .app { padding: 0; }\n  canvas { position: absolute; left: 20px; top: 80px; width: 300px; height: 200px; }\n</style>\n<div class="app"><div class="hud">Scene</div><canvas id="g" width="300" height="200"></canvas></div>\n<script>\nconst state = store({}, () => {})\nconst gl = document.getElementById('g').getContext('webgl')\nfunction frame() { gl.disable(gl.SCISSOR_TEST); gl.clearColor(0, 0.8, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); gl.enable(gl.SCISSOR_TEST); gl.scissor(100, 50, 100, 100); gl.clearColor(1, 0, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT); requestAnimationFrame(frame) }\nrequestAnimationFrame(frame)\n</script>\n`,
}
// colour at a point (CSS pixels of the frame's viewport) -> what it should be, within JPEG's error
const EXPECT = {
  dom: [[60, 170, [200, 30, 30]], [430, 150, [20, 150, 40]], [600, 400, [244, 241, 234]]],
  c2d: [[40, 100, [0, 0, 255]], [170, 180, [255, 255, 0]], [600, 400, [34, 34, 34]]],
  gl: [[40, 100, [0, 204, 0]], [170, 180, [255, 0, 0]], [600, 400, [0, 0, 0]]],
}
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')
// a solid-colour PNG, w by h
function solidPng([r, g, b], w = 64, h = 48) {
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(zlib.crc32(td)); return Buffer.concat([len, td, crc]) }
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: w }, () => [r, g, b]).flat())])
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))])
}
const RED = solidPng([220, 20, 20]), GREEN = solidPng([20, 170, 40]), BLUE = solidPng([20, 40, 220]), YELLOW = solidPng([240, 220, 0])
// the pictures' host as the tool's server reaches it (GET /api/picture): a stand-in, so nothing leaves the machine
const hosted = { 'https://nocors.example.test/b.png': GREEN, 'https://nocors.example.test/c.png': BLUE }
const serverAsked = []
const pictureGet = async u => { serverAsked.push(u.href); return hosted[u.href] || u.pathname.startsWith('/many/') ? { status: 200, location: null, type: 'image/png', bytes: hosted[u.href] || GREEN } : { status: 404, location: null, type: '', bytes: null } }

async function startServer(host) {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-capture-'))
  process.env.SKYSPELL_CAPTURE_KEY = 'test-key'
  const tier = model => ({ provider: 'fake', base_url: host.url, api_key_env: 'SKYSPELL_CAPTURE_KEY', model, usd_per_mtok_in: 0, usd_per_mtok_out: 0, extra: {} })
  fs.writeFileSync(path.join(state, 'config.json'), JSON.stringify({ listen: { host: '127.0.0.2', port: 0 }, state_dir: state, daily_usd: 5, team: { enabled: false }, router: false,
    look_pictures_per_session: 50, code_tiers: { vision: tier('fake-vision') } }))
  const server = makeServer(loadConfig(path.join(state, 'config.json')), { pictureGet })
  await new Promise(r => server.listen(0, '127.0.0.2', r))
  return { server, url: `http://127.0.0.2:${server.address().port}/` }
}

// the page with an app of the Plain HTML kind on it, its frame's messages to the page counted
async function open(browser, url, app, viewport) {
  const ctx = await browser.newContext({ viewport })
  // a picture from another site (no CORS): served here, so nothing leaves the machine
  // (a host that does not allow CORS: Playwright adds an allowing header to a response it fulfills unless one is given, so a
  // header that names another origin stands for none)
  const NO_CORS = { 'access-control-allow-origin': 'https://elsewhere.example.test' }
  await ctx.route('https://pictures.example.test/**', r => r.fulfill({ status: 200, contentType: 'image/png', body: PNG, headers: NO_CORS }))
  // photos from two other sites: one that allows CORS, one that does not (the app shows both either way)
  await ctx.route('https://cors.example.test/**', r => r.fulfill({ status: 200, contentType: 'image/png', body: RED, headers: { 'access-control-allow-origin': '*' } }))
  // (in the browser every photo of the host without CORS is yellow; the tool's server gets green and blue ones from it, so
  // a colour in the picture says which route drew it)
  await ctx.route('https://nocors.example.test/**', r => r.fulfill({ status: 200, contentType: 'image/png', body: YELLOW, headers: NO_CORS }))
  const page = await ctx.newPage()
  await page.addInitScript(a => { try { localStorage.setItem('skyspell-code-draft-plain', a); localStorage.removeItem('skyspell-phone') } catch {} }, app)
  await page.goto(`${url}?mode=code&target=plain`)
  await page.frameLocator('#canvas iframe').locator('#root .app').first().waitFor({ state: 'attached', timeout: 30000 })
  await page.evaluate(() => { window.frameErrors = []; addEventListener('message', e => { if (e.data?.lu === 'error') window.frameErrors.push(e.data) }) })
  await page.waitForTimeout(500)
  return { ctx, page, frame: page.frames().find(f => f.url().includes('frame.html')) }
}
// look with a picture, through the real path; the picture as the vision tier got it
async function lookPicture(page, host) {
  const n = host.seen.length
  await page.evaluate(() => { document.getElementById('status').textContent = ''; window.skyspell.send({ type: 'call', name: 'look', args: { picture: true, question: 'what is drawn?' } }) })
  await page.waitForFunction(() => /What a vision model saw|No picture:/.test(document.getElementById('status').textContent), null, { timeout: 20000 })
  const status = await page.textContent('#status')
  const rec = host.seen.slice(n).find(r => Array.isArray(r.user))
  return { status, url: rec?.user[0].image_url.url || null }
}
// colours at points of a JPEG data URL, decoded by the browser; scale: picture pixels per CSS pixel of the frame
const colours = (page, url, points) => page.evaluate(async ({ url, points }) => {
  const img = new Image(); img.src = url; await img.decode()
  const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight
  const x = c.getContext('2d'); x.drawImage(img, 0, 0)
  const f = document.querySelector('#canvas iframe')
  const s = img.naturalWidth / f.clientWidth
  let lit = 0
  const all = x.getImageData(0, 0, c.width, c.height).data
  for (let i = 0; i < all.length; i += 4) if (all[i] + all[i + 1] + all[i + 2] > 30) lit++
  return { w: img.naturalWidth, h: img.naturalHeight, fw: f.clientWidth, fh: f.clientHeight, lit, at: points.map(([px, py]) => [...x.getImageData(Math.round(px * s), Math.round(py * s), 1, 1).data].slice(0, 3)) }
}, { url, points })
const near = (a, b) => a.every((v, i) => Math.abs(v - b[i]) <= 28)

for (const name of BROWSERS) {
  test(`${name}: a picture of the app`, { skip: !PW && 'PLAYWRIGHT_CORE is not set', timeout: 240000 }, async t => {
    const host = await fakeHost(() => ({ text: 'A picture of an app.' }))
    const S = await startServer(host)
    const browser = await launch(name)
    try {
      const sizes = name === 'firefox' ? [['desktop', { width: 1200, height: 900 }], ['phone', { width: 390, height: 844 }]] : [['desktop', { width: 1200, height: 900 }]]
      // headless Firefox has no WebGL
      const kinds = name === 'chromium' ? ['dom', 'c2d', 'gl'] : ['dom', 'c2d']
      for (const [size, viewport] of sizes) for (const kind of kinds) await t.test(`${kind} at ${size} size: a bounded, non-blank picture with the expected colours`, async () => {
        const { ctx, page } = await open(browser, S.url, APPS[kind], viewport)
        try {
          const { status, url } = await lookPicture(page, host)
          assert.ok(url, `a picture reached the vision tier (${status.slice(0, 300)})`)
          const bytes = Buffer.from(url.split(',')[1], 'base64')
          assert.ok(bytes.length < 200000, `bounded: ${bytes.length} bytes`)
          if (OUT) fs.writeFileSync(path.join(OUT, `${kind}-${name}-${size}.jpg`), bytes)
          const c = await colours(page, url, EXPECT[kind].filter(([x, y]) => x < viewport.width - 20 && y < 800))
          assert.ok(Math.max(c.w, c.h) <= 1024, `longest side ${c.w}x${c.h}`)
          assert.ok(Math.abs(c.w / c.h - c.fw / c.fh) < 0.02, 'the frame\'s viewport, its proportions kept')
          assert.ok(c.lit > c.w * c.h * 0.05, 'not blank')
          const want = EXPECT[kind].filter(([x, y]) => x < viewport.width - 20 && y < 800)
          c.at.forEach((got, i) => assert.ok(near(got, want[i][2]), `${kind} at ${want[i].slice(0, 2)}: ${got} (wanted ${want[i][2]})`))
          if (kind === 'dom') assert.match(status, /Not captured: 1 picture the app shows could not be read, so the screenshot has a striped box labeled "picture not captured" in its place \(pictures\.example\.test\/\.\.\.\/far\.png\)/, 'a picture no route could read is a labeled box, and named')
          assert.deepEqual(await page.evaluate(() => window.frameErrors), [], 'no app error')
          assert.equal(await page.isVisible('#appError'), false)
        } finally { await ctx.close() }
      })

      await t.test('a canvas with another site\'s picture is left out; a capture that fails is reported, never as an app error', async () => {
        const tainted = `<style>\n  ${BASE}\n  body { background: rgb(240, 240, 240); }\n  canvas { position: absolute; left: 20px; top: 80px; width: 100px; height: 100px; }\n  .box { position: absolute; left: 200px; top: 80px; width: 100px; height: 100px; background: rgb(0, 0, 200); }\n</style>\n<div class="app"><canvas id="c" width="100" height="100"></canvas><div class="box"></div></div>\n<script>\nconst state = store({}, () => {})\nconst im = new Image(); im.onload = () => document.getElementById('c').getContext('2d').drawImage(im, 0, 0, 100, 100); im.src = 'https://pictures.example.test/x.png'\n</script>\n`
        const { ctx, page, frame } = await open(browser, S.url, tainted, { width: 1200, height: 900 })
        try {
          let { status, url } = await lookPicture(page, host)
          assert.ok(url, status)
          assert.match(status, /a canvas was left out: it shows a picture from another site/)
          const c = await colours(page, url, [[250, 130]])
          assert.ok(near(c.at[0], [0, 0, 200]), `the rest is drawn: ${c.at[0]}`)
          // the browser refuses to encode: the look says so, the frame reports no error, the app is not touched
          await frame.evaluate(() => { HTMLCanvasElement.prototype.toBlob = function () { throw new Error('refused') } })
          ;({ status, url } = await lookPicture(page, host))
          assert.equal(url, null)
          assert.match(status, /No picture: the picture could not be taken \(the picture could not be encoded small enough\)\. Answer from the outline/)
          // and one that throws inside the drawing itself (in an animation frame)
          await frame.evaluate(() => { HTMLCanvasElement.prototype.getBoundingClientRect = function () { throw new Error('boom') } })
          ;({ status, url } = await lookPicture(page, host))
          assert.match(status, /No picture: the picture could not be taken/)
          await page.waitForTimeout(500)
          assert.deepEqual(await page.evaluate(() => window.frameErrors), [], 'a failed capture is never an app error')
          assert.equal(await page.isVisible('#appError'), false)
        } finally { await ctx.close() }
      })

      // copying the page runs none of the app's code and loads nothing: a custom element is not constructed again, an
      // onload in an SVG does not fire again, and no picture is fetched again
      // the app's photos from other sites: one whose host allows CORS (read again from the frame), two whose host does not
      // (an img and a CSS background, fetched by the tool's server), and one nobody can read (a labeled box, named)
      await t.test('photos from other sites are in the picture; one that cannot be read is a labeled box, named', async () => {
        const app = `<style>\n  ${BASE}\n  body { background: rgb(250, 250, 250); font-family: sans-serif; }\n  .p { position: absolute; top: 80px; width: 120px; height: 90px; }\n  .a { left: 20px; } .b { left: 160px; } .c { left: 300px; background: url(https://nocors.example.test/c.png) center / cover; } .d { left: 440px; }\n  .pw { position: absolute; left: 20px; top: 220px; }\n</style>\n<div class="app"><h1>Photos</h1><img class="p a" src="https://cors.example.test/a.png" alt="a"><img class="p b" src="https://nocors.example.test/b.png" alt="b"><div class="p c"></div><img class="p d" src="https://nocors.example.test/gone.png" alt="d"><input class="pw" type="password" value="hunter2secret"></div>\n${STORE}\n`
        const { ctx, page } = await open(browser, S.url, app, { width: 1200, height: 900 })
        try {
          const { status, url } = await lookPicture(page, host)
          assert.ok(url, status)
          if (OUT) fs.writeFileSync(path.join(OUT, `photos-${name}.jpg`), Buffer.from(url.split(',')[1], 'base64'))
          const c = await colours(page, url, [[80, 125], [220, 125], [360, 125], [500, 125]])
          assert.ok(near(c.at[0], [220, 20, 20]), `the CORS photo is drawn: ${c.at[0]}`)
          assert.ok(near(c.at[1], [20, 170, 40]), `the photo fetched by the tool's server is drawn: ${c.at[1]}`)
          assert.ok(near(c.at[2], [20, 40, 220]), `the background photo fetched by the tool's server is drawn: ${c.at[2]}`)
          assert.ok(c.at[3].every(v => v > 170 && v < 245) && Math.max(...c.at[3]) - Math.min(...c.at[3]) < 30, `the one nobody could read is a grey labeled box, not the yellow the browser shows and not the page: ${c.at[3]}`)
          assert.match(status, /Not captured: 1 picture the app shows could not be read.*\(nocors\.example\.test\/\.\.\.\/gone\.png\)/)
          assert.doesNotMatch(status, /a\.png|b\.png|c\.png/, 'the photos that were drawn are not named')
          assert.deepEqual(await page.evaluate(() => window.frameErrors), [], 'no app error')
        } finally { await ctx.close() }
      })

      await t.test('a capture runs none of the app\'s code, and asks only for the app\'s own pictures, with CORS', async () => {
        const app = `<style>\n  ${BASE}\n</style>\n<div class="app"><h1>Parts</h1><x-card>hello</x-card><svg width="100" height="100"><image href="https://pictures.example.test/s.png" width="50" height="50" onload="window.loads++"/><foreignObject width="50" height="50"><img xmlns="http://www.w3.org/1999/xhtml" src="https://pictures.example.test/f.png" onload="window.loads++"/></foreignObject></svg></div>\n<script>\nconst state = store({}, () => {})\nwindow.made = 0; window.loads = window.loads || 0\nif (!customElements.get('x-card')) customElements.define('x-card', class extends HTMLElement { constructor() { super(); window.made++; if (window.made > 1) throw new Error('x-card constructed again') } })\n</script>\n`
        const { ctx, page, frame } = await open(browser, S.url, app, { width: 1200, height: 900 })
        try {
          await page.waitForTimeout(500)
          const fetched = []
          page.on('request', r => { if (r.url().startsWith('https://pictures.example.test/')) fetched.push(r.allHeaders().then(h => ({ url: r.url(), mode: h['sec-fetch-mode'] || '', cookie: h.cookie || '' }))) })
          const before = await frame.evaluate(() => ({ made: window.made, loads: window.loads }))
          const { status, url } = await lookPicture(page, host)
          assert.ok(url, status)
          await page.waitForTimeout(800)
          assert.deepEqual(await frame.evaluate(() => ({ made: window.made, loads: window.loads })), before, 'no constructor or handler of the app ran')
          // (the two pictures the app shows, asked for again with CORS to inline them; no cookie, nothing else)
          const asked = await Promise.all(fetched)
          assert.ok(asked.every(f => /\/(s|f)\.png$/.test(f.url) && f.cookie === ''), JSON.stringify(asked))
          assert.ok(asked.length <= 2, `each at most once: ${JSON.stringify(asked)}`)
          assert.ok(asked.every(f => f.mode === 'cors' || (name === 'chromium' && f.mode === '')), JSON.stringify(asked))   // (Chromium does not report the header on an intercepted request)
          assert.deepEqual(await page.evaluate(() => window.frameErrors), [], 'no app error')
          assert.equal(await page.isVisible('#appError'), false)
        } finally { await ctx.close() }
      })

      // the check after a change to a canvas app: the outline cannot see inside the canvas, the signature can
      await t.test('a change inside a canvas: changed, unchanged and animated are told apart', async () => {
        const src = `<style>\n  ${BASE}\n  body { background: #111; color: #eee; font-family: sans-serif; }\n  canvas { display: block; width: 300px; height: 200px; }\n</style>\n<div class="app"><h1>Stars</h1><canvas id="sky" width="300" height="200"></canvas></div>\n<script>\nconst state = store({}, () => {})\nconst x = document.getElementById('sky').getContext('2d')\nx.fillStyle = '#000'; x.fillRect(0, 0, 300, 200)\nx.fillStyle = 'rgb(0, 0, 255)'; x.fillRect(140, 90, 3, 3)\n</script>\n`
        const sc = { name: 'canvas-check', edit_model: 'stub', target: 'plain', stub_target: 'plain', source: src, steps: [
          { pause_ms: 1000 },   // (the outline of the app as loaded, before the first change)
          { call: 'edit', args: { instruction: 'make the star red' }, stub: '<<<<<<< SEARCH\nx.fillStyle = \'rgb(0, 0, 255)\'\n=======\nx.fillStyle = \'rgb(255, 0, 0)\'\n>>>>>>> REPLACE\n' },
          { call: 'edit', args: { instruction: 'add a code comment about the sky' }, stub: '<<<<<<< SEARCH\nconst x = document\n=======\n// the night sky\nconst x = document\n>>>>>>> REPLACE\n' },
          { call: 'edit', args: { instruction: 'make the star twinkle' }, stub: '<<<<<<< SEARCH\nx.fillStyle = \'rgb(255, 0, 0)\'; x.fillRect(140, 90, 3, 3)\n=======\nconst tw = () => { x.fillStyle = \'#000\'; x.fillRect(0, 0, 300, 200); x.fillStyle = `rgb(${Math.round(128 + 127 * Math.sin(performance.now() / 60))}, 0, 0)`; x.fillRect(100, 50, 100, 100); requestAnimationFrame(tw) }\ntw()\n>>>>>>> REPLACE\n' },
        ] }
        const r = await runScenario(browser, sc, { url: S.url, timeoutMs: 90000 })
        assert.ok(!r.error, r.error)
        const said = r.results.map(x => x.summary.split('\n')[0])
        assert.equal(r.results.length, 3, JSON.stringify(said))
        assert.match(said[0], /^Done: .*The change is inside a canvas: its drawing changed on screen/, said[0])
        assert.match(said[1], /The change is inside a canvas, and the canvas looks the same as before/, said[1])
        assert.match(said[2], /The change is inside an animated canvas, which changes by itself, so whether the change shows could not be confirmed/, said[2])
        assert.doesNotMatch(said.join('\n'), /applied but could not be confirmed/)
      })

      // a canvas that changes slowly on its own (a colour that flips every 0.9 s by the clock) looks still across the two samples 150 ms
      // apart; an edit that changed nothing in it is never said to have changed its drawing
      await t.test('a canvas that changes slowly on its own is not said to have changed', async () => {
        const src = `<style>\n  ${BASE}\n  body { background: #111; color: #eee; font-family: sans-serif; }\n  canvas { display: block; width: 300px; height: 200px; }\n</style>\n<div class="app"><h1>Clock</h1><canvas id="sky" width="300" height="200"></canvas></div>\n<script>\nconst state = store({}, () => {})\nconst x = document.getElementById('sky').getContext('2d')\nconst draw = () => { const on = Math.floor(Date.now() / 900) % 2; x.fillStyle = '#000'; x.fillRect(0, 0, 300, 200); x.fillStyle = on ? 'rgb(255,0,0)' : 'rgb(0,0,255)'; x.fillRect(100, 50, 100, 100) }\ndraw(); setInterval(draw, 100)\n</script>\n`
        const sc = { name: 'slow-clock', edit_model: 'stub', target: 'plain', stub_target: 'plain', source: src, steps: [
          { pause_ms: 1000 },
          { call: 'edit', args: { instruction: 'add a code comment about the clock' }, stub: '<<<<<<< SEARCH\nconst x = document\n=======\n// the clock\nconst x = document\n>>>>>>> REPLACE\n' },
          { pause_ms: 400 },
          { call: 'edit', args: { instruction: 'add another code comment' }, stub: '<<<<<<< SEARCH\nconst x = document\n=======\n// more\nconst x = document\n>>>>>>> REPLACE\n' },
        ] }
        const r = await runScenario(browser, sc, { url: S.url, timeoutMs: 90000 })
        assert.ok(!r.error, r.error)
        const said = r.results.map(x => x.summary.split('\n')[0])
        assert.equal(said.length, 2, JSON.stringify(said))
        for (const s of said) assert.doesNotMatch(s, /its drawing changed on screen/, s)
      })

      // a star of a few pixels on a large canvas hardly moves a cell's average: a quick edit that changed its colour
      // changed the canvas, and is not failed as "nothing changed"
      await t.test('a small change on a large canvas counts as changed', async () => {
        const src = `<style>\n  ${BASE}\n  body { background: #111; color: #eee; font-family: sans-serif; }\n  canvas { display: block; width: 1000px; height: 700px; }\n</style>\n<div class="app"><h1>Stars</h1><canvas id="sky" width="1000" height="700"></canvas></div>\n<script>\nconst state = store({}, () => {})\nconst x = document.getElementById('sky').getContext('2d')\nx.fillStyle = '#000'; x.fillRect(0, 0, 1000, 700)\nx.fillStyle = 'rgb(255, 255, 0)'; x.fillRect(500, 300, 4, 4)\n</script>\n`
        const sc = { name: 'small-star', edit_model: 'stub', target: 'plain', stub_target: 'plain', source: src, steps: [
          { pause_ms: 1000 },
          { call: 'quick_edit', args: { instruction: 'make the star red' }, stub: '<<<<<<< SEARCH\nx.fillStyle = \'rgb(255, 255, 0)\'\n=======\nx.fillStyle = \'rgb(255, 0, 0)\'\n>>>>>>> REPLACE\n' },
        ] }
        const r = await runScenario(browser, sc, { url: S.url, timeoutMs: 90000 })
        assert.ok(!r.error, r.error)
        const said = r.results.map(x => x.summary.split('\n')[0])
        assert.match(said[0], /^Done: .*The change is inside a canvas: its drawing changed on screen/, said[0])
      })
    } finally { await browser.close(); S.server.close(); host.close() }
  })
}

for (const name of BROWSERS) {
  test(`${name}: a look fetches at most a dozen pictures through the tool's server; the rest are labeled boxes, named`, { skip: !PW && 'PLAYWRIGHT_CORE is not set', timeout: 120000 }, async () => {
    const host = await fakeHost(() => ({ text: 'A picture of an app.' }))
    const S = await startServer(host)
    const browser = await launch(name)
    try {
      const imgs = Array.from({ length: 16 }, (_, i) => `<img src="https://nocors.example.test/many/p${i}.png" style="width:60px;height:40px;margin:4px">`).join('')
      const app = `<style>\n  ${BASE}\n  body { background: rgb(244, 241, 234); }\n</style>\n<div class="app">${imgs}</div>\n${STORE}`
      const { ctx, page } = await open(browser, S.url, app, { width: 1200, height: 900 })
      try {
        const n = serverAsked.length
        const { status } = await lookPicture(page, host)
        const asked = serverAsked.slice(n).filter(u => u.includes('/many/'))
        assert.ok(asked.length <= 12, `${asked.length} fetched through the server`)
        assert.match(status, /Not captured: [4-9] pictures the app shows could not be read/, status.slice(0, 400))
      } finally { await ctx.close() }
    } finally { await browser.close(); S.server.close(); host.close() }
  })
}
