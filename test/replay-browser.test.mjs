// A replay in real browsers, from the Worker (worker/worker.mjs, /r/<id>) on loopback: it plays by itself as a short
// time-lapse with a tick per version and the captions over it, ends on the last version live and usable, fits a phone,
// waits for Play when the browser asks for less motion, and keeps every version as contained as a shared app (no
// storage, nothing sent, nothing opened or navigated) while the player itself asks for nothing. Needs Playwright
// (PLAYWRIGHT_CORE), like share-browser.test.mjs; SKYSPELL_BROWSERS picks the browsers (default "firefox,chromium").
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { launch } from '../tools/browser-replay.mjs'
import { loadConfig, makeServer } from '../src/server/server.ts'
import { fakeShare } from './fake-share.mjs'
import { fakeHost } from './fake-host.mjs'
import { LEMONADE } from './fixtures/lemonade.mjs'

const PW = process.env.PLAYWRIGHT_CORE
const BROWSERS = (process.env.SKYSPELL_BROWSERS || 'firefox,chromium').split(',').map(s => s.trim()).filter(Boolean)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const SINK = 'https://sink.test'

const counter = (color, label) => `<!doctype html><html><head><meta charset="utf-8"><style>body{margin:0;font:20px system-ui;background:${color}}</style></head><body><h1 id="h">${label}</h1><button id="b">0</button><script>b.onclick=()=>b.textContent=+b.textContent+1</script></body></html>`
// the last version tries everything a shared app must not do; what each attempt did is written into #out
const probe = `<!doctype html><html><head><meta charset="utf-8"></head><body><h1 id="h">Probe</h1><button id="b">0</button>
<button id="nav">nav</button><button id="topnav">top</button><button id="form">form</button><button id="popup">popup</button><pre id="out"></pre>
<img src="${SINK}/img"><link rel="stylesheet" href="${SINK}/css">
<script>
b.onclick = () => b.textContent = +b.textContent + 1;
const r = {};
const t = (k, f) => { try { r[k] = 'allowed:' + String(f()); } catch (e) { r[k] = 'blocked:' + e.name; } };
t('localStorage', () => { localStorage.setItem('k', 'v'); return localStorage.getItem('k'); });
t('sessionStorage', () => { sessionStorage.setItem('k', 'v'); return 1; });
t('cookie', () => { document.cookie = 'k=v'; return document.cookie; });
t('open', () => { const w = window.open('${SINK}/open'); if (!w) throw Object.assign(new Error('x'), { name: 'NoWindow' }); return 'window'; });
t('parent', () => parent.document.title);
t('rtc', () => new RTCPeerConnection());
t('sibling', () => { for (let i = 0; i < parent.frames.length; i++) if (parent.frames[i] !== window) parent.frames[i].location.href = '${SINK}/sibling'; return 'tried'; });
t('beacon', () => navigator.sendBeacon('${SINK}/beacon', 'x') || (() => { throw Object.assign(new Error('x'), { name: 'Refused' }) })());
Promise.all([
  fetch('${SINK}/fetch', { mode: 'no-cors' }).then(() => ['fetch', 'allowed'], e => ['fetch', 'blocked:' + e.name]),
  new Promise(res => { try { const w = new WebSocket('wss://sink.test/ws'); w.onopen = () => res(['websocket', 'allowed']); w.onerror = () => res(['websocket', 'blocked']); } catch (e) { res(['websocket', 'blocked:' + e.name]); } }),
  new Promise(res => { const f = document.createElement('iframe'); f.srcdoc = '<p>inner</p>'; document.body.append(f); setTimeout(() => res(['innerframe', (f.contentWindow && window.length > 0) ? 'allowed' : 'blocked']), 100); }),
  new Promise(res => { try { const q = indexedDB.open('x'); q.onsuccess = () => res(['indexedDB', 'allowed']); q.onerror = e => { e.preventDefault(); res(['indexedDB', 'blocked']); }; } catch (e) { res(['indexedDB', 'blocked:' + e.name]); } }),
].map(p => Promise.race([p, new Promise(res => setTimeout(() => res(null), 4000))]))).then(xs => { for (const x of xs) if (x) r[x[0]] = x[1]; out.textContent = JSON.stringify(r); });
nav.onclick = () => { location.href = '${SINK}/nav'; };
topnav.onclick = () => { window.top.location.href = '${SINK}/top'; };
form.onclick = () => { const f = document.createElement('form'); f.method = 'post'; f.action = '${SINK}/form'; document.body.append(f); f.submit(); };
popup.onclick = () => { const a = document.createElement('a'); a.href = '${SINK}/popup'; a.target = '_blank'; document.body.append(a); a.click(); };
</script></body></html>`

const REPLAY = {
  v: 1, title: 'Lemonade stand',
  parts: [counter('#fff', 'Empty'), counter('#ffe', 'Tracker'), counter('#ff0', 'Yellow cups'), probe],
  versions: [[0], [1], [2], [3]],
  timeline: [{ t: 0, version: 0 }, { t: 20000, version: 1 }, { t: 400000, version: 2 }, { t: 410000, version: 3 }],
  captions: [{ t: 1000, text: 'make a lemonade stand tracker', who: 'user' }, { t: 21000, text: 'Here it is.', who: 'assistant' }, { t: 395000, text: 'make the cups yellow', who: 'user' }],
}

async function published(W) {
  const r = await fetch(`${W.base}/api/pages`, { method: 'POST', headers: { authorization: `Bearer ${W.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ html: counter('#fff', 'App'), title: 'Lemonade stand', bar_text: 'Made by talking.', bar_link: 'https://make.example/', report_link: 'mailto:report@example.org' }) })
  const { id, url } = await r.json()
  const p = await fetch(`${W.base}/api/pages/${id}/replay`, { method: 'PUT', headers: { authorization: `Bearer ${W.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ replay: REPLAY }) })
  assert.equal(p.status, 200)
  return { id, url, replay: (await p.json()).url }
}
const onScreen = page => page.frameLocator('iframe.v.on')

for (const name of BROWSERS) {
  test(`${name}: a replay plays as a time-lapse at phone width, ends on the app live, and asks for nothing`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async t => {
    const W = await fakeShare()
    const browser = await launch(name)
    try {
      const { id, url, replay } = await published(W)
      const ctx = await browser.newContext({ viewport: { width: 360, height: 740 } })
      const asked = []
      await ctx.route(() => true, r => { asked.push(r.request().url()); r.continue() })
      const errors = []
      const page = await ctx.newPage()
      const popups = []; ctx.on('page', p => popups.push(p.url()))
      page.on('pageerror', e => errors.push(String(e)))

      await t.test('the shared page links to it; the link opens it', async () => {
        await page.goto(url)
        await page.locator('.bar a.watch').click()
        await page.waitForURL(replay)
        await page.waitForFunction(() => window.replay && window.replay.state().shown === 0, null, { timeout: 15000 })
      })
      await t.test('it plays by itself: a tick per version, the session (seven minutes) compressed to under a minute, captions over the app', async () => {
        assert.equal(await page.locator('.ticks i').count(), 4)
        const total = await page.evaluate(() => window.replay.total)
        assert.ok(total >= 9000 && total <= 61000, String(total))
        assert.equal(await page.evaluate(() => window.replay.state().playing), true)
        await page.locator('#cap:not([hidden])').waitFor({ timeout: 5000 })
        assert.equal(await page.locator('#cap .txt').textContent(), 'make a lemonade stand tracker')
        // the next version comes in time
        await page.waitForFunction(() => window.replay.state().shown >= 1, null, { timeout: 15000 })
        assert.equal(await onScreen(page).locator('#h').textContent(), 'Tracker')
        // pause holds still; scrub moves
        await page.click('#play')
        const p1 = await page.evaluate(() => window.replay.state().p)
        await sleep(600)
        assert.equal(await page.evaluate(() => window.replay.state().p), p1)
        await page.evaluate(() => window.replay.seek(window.replay.total * 0.8))
        await page.waitForFunction(() => window.replay.state().shown === 2 || window.replay.state().shown === 3, null, { timeout: 10000 })
      })
      await t.test('every version runs in a frame that may run scripts and forms, and open links in a new tab', async () => {
        for (const s of await page.locator('iframe.v').evaluateAll(fs => fs.map(f => f.getAttribute('sandbox')))) assert.equal(s, 'allow-scripts allow-forms allow-popups')
      })
      await t.test('at the end: the last version is live and usable; Make your own and Watch again', async () => {
        await page.evaluate(() => window.replay.end())
        await page.locator('#end:not([hidden])').waitFor()
        await page.waitForFunction(() => window.replay.state().shown === 3, null, { timeout: 10000 })
        assert.equal(await page.locator('#cap').isHidden(), true)
        await onScreen(page).locator('#b').click(); await onScreen(page).locator('#b').click()
        assert.equal(await onScreen(page).locator('#b').textContent(), '2')
        assert.equal(await page.locator('#end a').getAttribute('href'), 'https://make.example/')
        assert.equal(await page.locator('#end a').textContent(), 'Make your own')
      })
      await t.test('the last version cannot store or send anything, or reach the player', async () => {
        await onScreen(page).locator('#out:not(:empty)').waitFor({ timeout: 15000 })
        const r = JSON.parse(await onScreen(page).locator('#out').textContent())
        for (const k of ['localStorage', 'sessionStorage', 'indexedDB', 'open', 'parent', 'rtc', 'fetch', 'websocket', 'innerframe']) assert.match(String(r[k]), /^blocked/, `${k}: ${r[k]}`)
        assert.match(String(r.cookie), /^(blocked|allowed:)$/, `cookie: ${r.cookie}`)   // (empty: nothing is set or read)
      })
      // (each would end the version if it worked, and a browser may show its own error page in the frame: loaded afresh)
      for (const b of ['nav', 'topnav', 'form', 'popup']) {
        await t.test(`${b}: blocked; the replay stays where it is`, async () => {
          await page.goto(replay)
          await page.evaluate(() => window.replay.end())
          await page.waitForFunction(() => window.replay.state().shown === 3, null, { timeout: 10000 })
          await onScreen(page).locator(`#${b}`).click()
          await sleep(1200)
          assert.equal(page.url(), replay)
          assert.deepEqual(popups, [])
          assert.ok(page.frames().every(f => !f.url().startsWith(SINK)), page.frames().map(f => f.url()).join(', '))
        })
      }
      await t.test('at 360 px nothing is wider than the window; the controls are 44 px targets', async () => {
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 360))
        for (const q of ['#play', '#speed']) { const b = await page.locator(q).boundingBox(); assert.ok(b.width >= 44 && b.height >= 44 && b.x >= 0 && b.x + b.width <= 360, `${q} ${JSON.stringify(b)}`) }
      })
      await t.test('nothing was asked for but the pages themselves: the player and the versions sent no request', async () => {
        assert.deepEqual(asked.filter(u => !u.startsWith(`${W.base}/s/${id}`) && !u.startsWith(`${W.base}/f/${id}`) && u !== replay), [])
        // (the probe's blocked attempts throw SecurityError in its own frame; nothing else may fail)
        assert.deepEqual(errors.filter(e => !/SecurityError/.test(e)), [])
        assert.deepEqual(await ctx.cookies(), [])
      })
      await ctx.close()
    } finally { await browser.close(); W.close() }
  })

  test(`${name}: with less motion asked for, a replay waits for Play`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async () => {
    const W = await fakeShare()
    const browser = await launch(name)
    try {
      const { replay } = await published(W)
      const ctx = await browser.newContext({ viewport: { width: 360, height: 740 }, reducedMotion: 'reduce' })
      const page = await ctx.newPage()
      await page.goto(replay)
      await page.waitForFunction(() => window.replay && window.replay.state().shown === 0, null, { timeout: 15000 })
      await sleep(800)
      assert.equal(await page.evaluate(() => window.replay.state().playing), false)
      assert.equal(await page.evaluate(() => window.replay.state().p), 0)
      assert.equal(await page.locator('#play').getAttribute('aria-label'), 'Play')
      await page.click('#play')
      assert.equal(await page.evaluate(() => window.replay.state().playing), true)
      await ctx.close()
    } finally { await browser.close(); W.close() }
  })
}

for (const name of BROWSERS) {
  test(`${name}: Include a replay on the tool page at phone width: the draft lists the captions, says they are public, publishes only what is left`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async () => {
    const W = await fakeShare()
    const state = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-replay-'))
    const cfgFile = path.join(state, 'config.json')
    fs.writeFileSync(cfgFile, JSON.stringify({ listen: { host: '127.0.0.2', port: 0 }, state_dir: state, daily_usd: 0, router: false, team: { enabled: false }, share: { endpoint: W.endpoint, report_link: 'mailto:report@example.org', secret: W.secret, make_link: 'https://make.example/' } }))
    const server = makeServer(loadConfig(cfgFile))
    await new Promise(r => server.listen(0, '127.0.0.2', r))
    const browser = await launch(name)
    try {
      const ctx = await browser.newContext({ viewport: { width: 360, height: 740 } })
      const page = await ctx.newPage()
      await page.goto(`http://127.0.0.2:${server.address().port}/?target=react`)
      await page.frameLocator('#canvas iframe').locator('#root .app').waitFor({ timeout: 20000 })
      await page.evaluate(s => { window.skyReplay = null; window.skyspell.start({ driver: 'replay', scenario: s }) }, LEMONADE)
      await page.waitForFunction(() => window.skyReplay, null, { timeout: 30000 })
      await page.click('#shareBtn')
      await page.locator('#sharePanel').waitFor({ state: 'visible', timeout: 10000 })
      const link = await page.inputValue('#shareUrl')
      assert.equal(await page.locator('#replayLink').isVisible(), false)
      await page.click('#replayBtn')
      await page.locator('#replayList li').first().waitFor({ timeout: 10000 })
      assert.match(await page.locator('.replay-warn').textContent(), /^Check the captions: they are public\./)
      // the start and four changes; the captions are the four requests, off (a scripted session has no words of the
      // user's: a request a model wrote is offered, not on by default); the dialog fits the phone
      assert.equal(await page.locator('#replayList li[data-i]').count(), 5)
      assert.deepEqual(await page.locator('#replayList textarea').evaluateAll(t => t.map(x => x.value)), LEMONADE.steps.filter(s => s.call).map(s => s.args.instruction))
      const box = await page.locator('.replay-box').boundingBox()
      assert.ok(box.x >= 0 && box.x + box.width <= 360.5 && box.height <= 740.5, JSON.stringify(box))
      assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= 360))
      assert.deepEqual(await page.locator('#replayList .rv-cap-on').evaluateAll(t => t.map(x => x.checked)), [false, false, false, false])
      assert.equal(await page.locator('#replayData').isVisible(), false, 'no version holds attached data')
      // two captions switched on, one of them edited; one version dropped
      await page.locator('#replayList li[data-i="1"] .rv-cap-on').check()
      await page.locator('#replayList li[data-i="4"] .rv-cap-on').check()
      await page.locator('#replayList li[data-i="1"] textarea').fill('A lemonade stand tracker')
      await page.locator('#replayList li[data-i="2"] .rv-keep input').uncheck()
      assert.match(await page.locator('#replaySum').textContent(), /^4 of 5 versions and 2 captions will be published\./)
      await page.click('#replayPublish')
      await page.locator('#replayDlg').waitFor({ state: 'hidden', timeout: 15000 })
      await page.locator('#replayLink').waitFor({ state: 'visible' })
      const id = link.split('/').pop()
      assert.equal(await page.locator('#replayLink').getAttribute('href'), `${W.base}/r/${id}`)
      const kept = JSON.parse(W.env.PAGES.m.get(`${id}.replay`)).replay
      assert.deepEqual(kept.captions.map(c => c.text), ['A lemonade stand tracker', LEMONADE.steps[6].args.instruction])
      assert.equal(kept.versions.length, 4)
      // Unshare takes it down with the link
      await page.click('#moreBtn')
      await page.locator(`#sharedList button[data-id="${id}"]`).click()
      await page.waitForFunction(() => document.querySelectorAll('#sharedList li').length === 0, null, { timeout: 10000 })
      assert.equal(W.env.PAGES.m.size, 0)
      await ctx.close()
    } finally { await browser.close(); server.closeAllConnections(); server.close(); W.close() }
  })
}

for (const name of BROWSERS) {
  test(`${name}: the draft says plainly when a version holds data from an attached file`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async () => {
    const CSV = 'region,month,amount\nNorthwest,2026-01,1834.50\nSoutheast,2026-01,977.25\nNorthwest,2026-02,2011.75\nMidwest,2026-02,1450.00\n'
    const rows = CSV.trim().split('\n').slice(1)
    const appOf = list => `import React from 'react'\nconst DATA = ${JSON.stringify(list)}\nexport default function App() {\n  return <div className="app"><ul>{DATA.map(r => <li key={r}>{r}</li>)}</ul></div>\n}\n`
    const host = await fakeHost(rec => (rec.model === 'fake-instant' ? { text: 'YES' } : { text: `<<<<<<< FILE\n${appOf(/Northwest/.test(JSON.stringify(rec.user)) ? rows : ['nothing yet'])}>>>>>>> FILE\n` }))
    const W = await fakeShare()
    const state = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-replay-'))
    const cfgFile = path.join(state, 'config.json')
    process.env.SKYSPELL_SHOT_KEY = 'k'
    const tier = model => ({ provider: 'fake', base_url: host.url, api_key_env: 'SKYSPELL_SHOT_KEY', model, usd_per_mtok_in: 0, usd_per_mtok_out: 0, extra: {} })
    fs.writeFileSync(cfgFile, JSON.stringify({ listen: { host: '127.0.0.2', port: 0 }, state_dir: state, daily_usd: 5, router: false, conductor: false, team: { enabled: false },
      code_tiers: { instant: tier('fake-instant'), builder: tier('fake-builder'), vision: tier('fake-vision') }, share: { endpoint: W.endpoint, report_link: 'mailto:report@example.org', secret: W.secret } }))
    const server = makeServer(loadConfig(cfgFile))
    await new Promise(r => server.listen(0, '127.0.0.2', r))
    const browser = await launch(name)
    try {
      const ctx = await browser.newContext({ viewport: { width: 360, height: 740 } })
      const page = await ctx.newPage()
      await page.goto(`http://127.0.0.2:${server.address().port}/?target=react`)
      await page.frameLocator('#canvas iframe').locator('#root .app').waitFor({ timeout: 20000 })
      await page.waitForFunction(() => document.getElementById('newBtn').getAttribute('aria-disabled') === 'false', null, { timeout: 15000 })
      const typed = async text => { await page.fill('#typeText', text); await page.click('#typeSend') }
      await typed('make a list')
      await page.frameLocator('#canvas iframe').getByText('nothing yet').waitFor({ timeout: 20000 })
      await page.setInputFiles('#addFile', { name: 'sales.csv', mimeType: 'text/csv', buffer: Buffer.from(CSV) })
      await page.waitForTimeout(500)
      await typed('list my sales rows')
      await page.frameLocator('#canvas iframe').getByText(rows[0]).waitFor({ timeout: 20000 })
      await page.click('#shareBtn')
      await page.locator('#sharePanel').waitFor({ state: 'visible', timeout: 10000 })
      // (the frame can show the new version a moment before the change is recorded: open the draft until it lists it)
      for (let k = 0; ; k++) {
        await page.click('#replayBtn')
        await page.locator('#replayList li').first().waitFor({ timeout: 10000 })
        if (await page.locator('#replayList li[data-i]').count() === 3 || k > 10) break
        await page.click('#replayClose'); await sleep(300)
      }
      await page.locator('#replayData').waitFor({ state: 'visible', timeout: 5000 })
      assert.match(await page.textContent('#replayData'), /^Version 3 holds data from sales\.csv\. Publishing it makes that data public: anyone with the link can see it\./)
      assert.match(await page.textContent('#replayList li[data-i="2"] .rv-data'), /Holds data from sales\.csv/)
      assert.equal(await page.locator('#replayList li[data-i="1"] .rv-data').count(), 0)
      // dropping that version: the warning goes
      await page.locator('#replayList li[data-i="2"] .rv-keep input').uncheck()
      assert.equal(await page.locator('#replayData').isVisible(), false)
      await ctx.close()
    } finally { await browser.close(); server.closeAllConnections(); server.close(); W.close(); host.close() }
  })
}
