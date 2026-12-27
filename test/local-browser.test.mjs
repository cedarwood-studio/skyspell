// The page for a run on one person's computer, in real browsers: it opens only through the launch link (the cookie then
// reaches the page, its app frame and its socket), says at the top what keys it found or what to set, shows the spend in
// plain sight, and tells a person in one sentence why Talk could not start. Needs Playwright (PLAYWRIGHT_CORE);
// SKYSPELL_BROWSERS picks the browsers (default "firefox,chromium").
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadConfig, makeServer } from '../src/server/server.ts'
import { LaunchAuth } from '../src/server/localauth.ts'
import { launch } from '../tools/browser-replay.mjs'
import { fakeHost } from './fake-host.mjs'

const PW = process.env.PLAYWRIGHT_CORE
const BROWSERS = (process.env.SKYSPELL_BROWSERS || 'firefox,chromium').split(',').map(s => s.trim()).filter(Boolean)

async function run(host, env, fn, keyEnv = 'GEMINI_API_KEY') {
  const old = {}
  for (const [k, v] of Object.entries(env)) { old[k] = process.env[k]; if (v == null) delete process.env[k]; else process.env[k] = v }
  const cfg = loadConfig(null)
  cfg.state_dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-localbr-'))
  cfg.team = { enabled: false }; cfg.think = { enabled: false }
  if (host) for (const t of ['instant', 'builder', 'repair', 'strong', 'vision', 'router']) cfg.code_tiers[t] = { ...cfg.code_tiers[t], base_url: host.url, api_key_env: keyEnv, model: 'fake', usd_per_mtok_in: 0, usd_per_mtok_out: 0, extra: {} }
  if (host && cfg.conductor) cfg.conductor = { ...cfg.conductor, base_url: host.url, api_key_env: keyEnv }
  cfg.auth = new LaunchAuth()
  const server = makeServer(cfg)
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  cfg.auth.setPort(port)
  try { return await fn({ url: `http://localhost:${port}/`, link: `http://localhost:${port}/?t=${cfg.auth.token}`, cfg }) } finally {
    server.close()
    for (const [k, v] of Object.entries(old)) { if (v == null) delete process.env[k]; else process.env[k] = v }
  }
}
const NOKEY = { GEMINI_API_KEY: null, GOOGLE_API_KEY: null, OPENROUTER_API_KEY: null, OPENAI_API_KEY: null, SKYSPELL_GEMINI_API_KEY: null, SKYSPELL_GOOGLE_API_KEY: null }

for (const name of BROWSERS) {
  test(`${name}: the launch link opens the page; the app frame and the socket work on its cookie; the top says what was found; the address alone is refused`, { skip: !PW && 'PLAYWRIGHT_CORE is not set', timeout: 90000 }, async t => {
    const browser = await launch(name)
    try {
      await run(null, { ...NOKEY, GOOGLE_API_KEY: 'AIza-browser-test-0000000000' }, async S => {
        const ctx = await browser.newContext({ viewport: { width: 1200, height: 800 } })
        const page = await ctx.newPage()
        const errors = []
        page.on('pageerror', e => errors.push(e.message))
        const bare = await page.goto(S.url)
        assert.equal(bare.status(), 401); assert.match(await page.textContent('body'), /needs its start link/)
        await page.goto(S.link)
        await page.waitForFunction(() => window.skyspell, null, { timeout: 30000 })
        assert.equal(new URL(page.url()).search, '', 'the secret is gone from the address bar')
        await page.frameLocator('#canvas iframe').locator('#root').waitFor({ state: 'attached', timeout: 30000 })
        await page.waitForFunction(() => document.getElementById('newBtn').getAttribute('aria-disabled') === 'false', null, { timeout: 15000 })   // the socket is connected
        const note = await page.textContent('#startNote')
        assert.match(note, /Google key \(GOOGLE_API_KEY\)/); assert.match(note, /Gemini Live/); assert.match(note, /an hour \(an estimate at the prices of/); assert.ok(!note.includes('browser-test'))
        const spend = await page.textContent('#spendLine'); assert.match(spend, /^About \$0\.00 today, stops at \$1\.50\.$/)
        const opts = await page.evaluate(() => [...document.getElementById('driverSel').options].map(o => [o.value, o.disabled, o.textContent]))
        assert.deepEqual(opts.map(o => [o[0], o[1]]), [['google', false], ['openai', true]]); assert.match(opts[1][2], /set OPENAI_API_KEY to turn on/)
        assert.equal(await page.inputValue('#driverSel'), 'google')
        assert.ok(await page.isVisible('#spendLine'), 'the spend is in plain sight, not under More')
        // with a key, what was found is detail: in the Models card under More, not standing text in the panel
        assert.equal(await page.isVisible('#startNote'), false); assert.equal(await page.locator('#moreBody #startNote').count(), 1)
        await page.click('#moreBtn'); assert.ok(await page.isVisible('#startNote'))
        // the cookie is not readable by the page's script
        assert.equal(await page.evaluate(() => document.cookie), '')
        assert.deepEqual(errors, [])
        // a second tab of the same browser needs no link; another browser context (no cookie) does
        const again = await ctx.newPage(); await again.goto(S.url); await again.waitForFunction(() => window.skyspell, null, { timeout: 30000 })
        const other = await (await browser.newContext()).newPage()
        assert.equal((await other.goto(S.url)).status(), 401)
      })
    } finally { await browser.close() }
  })

  test(`${name}: a page left open across a new start says to open the new link, instead of reconnecting forever`, { skip: !PW && 'PLAYWRIGHT_CORE is not set', timeout: 60000 }, async () => {
    const browser = await launch(name)
    try {
      await run(null, { ...NOKEY, GEMINI_API_KEY: 'AIza-browser-test-0000000000' }, async S => {
        const page = await (await browser.newContext()).newPage()
        let sockets = 0
        page.on('websocket', () => { sockets++ })
        await page.goto(S.link)
        await page.waitForFunction(() => document.getElementById('newBtn').getAttribute('aria-disabled') === 'false', null, { timeout: 30000 })
        // what a new start looks like to this page: its cookie is no longer known, and its socket drops
        S.cfg.auth = new LaunchAuth(); S.cfg.auth.setPort(new URL(S.url).port)
        await page.evaluate(() => window.skyspell.dropSocket())
        await page.waitForFunction(() => /started again.*new link/.test(document.getElementById('notice').textContent), null, { timeout: 15000 })
        // and it stops trying: no new socket for longer than the longest wait between tries (8 s), once one that was on
        // its way when the notice came has ended
        await page.waitForTimeout(2000)
        const tries = sockets
        await page.waitForTimeout(9000)
        assert.equal(sockets, tries, 'no socket opened after the notice')
        assert.match(await page.textContent('#notice'), /started again.*new link/)
      })
    } finally { await browser.close() }
  })

  test(`${name}: with no key the page says which variable to set and nothing is asked of a model; Talk says why it cannot start`, { skip: !PW && 'PLAYWRIGHT_CORE is not set', timeout: 60000 }, async () => {
    const host = await fakeHost(() => ({ text: 'x' }))
    const browser = await launch(name)
    try {
      await run(host, NOKEY, async S => {
        const page = await (await browser.newContext()).newPage()
        await page.goto(S.link)
        await page.waitForFunction(() => window.skyspell, null, { timeout: 30000 })
        const note = await page.textContent('#startNote')
        assert.match(note, /No API key found/); assert.match(note, /read -rs GEMINI_API_KEY && export GEMINI_API_KEY, .*then npm start/); assert.match(note, /https:\/\/aistudio\.google\.com\/apikey/)
        await page.click('#voiceBtn')
        await page.waitForFunction(() => /No API key found|Talk needs a voice key/.test(document.getElementById('liveState').textContent), null, { timeout: 5000 })
        await page.fill('#typeText', 'make a counter'); await page.click('#typeSend')
        await page.waitForTimeout(1200)
        assert.equal(host.seen.length, 0, 'no model was called')
      }, 'SKYSPELL_FAKE_NOKEY_VAR')
    } finally { await browser.close(); host.close() }
  })

  test(`${name}: why the microphone could not start, in one sentence each, on the page`, { skip: !PW && 'PLAYWRIGHT_CORE is not set', timeout: 90000 }, async () => {
    const browser = await launch(name)
    try {
      await run(null, { ...NOKEY, GEMINI_API_KEY: 'AIza-browser-test-0000000000' }, async S => {
        const ctx = await browser.newContext()
        const page = await ctx.newPage()
        await page.goto(S.link)
        await page.waitForFunction(() => window.skyspell, null, { timeout: 30000 })
        await page.waitForFunction(() => document.getElementById('newBtn').getAttribute('aria-disabled') === 'false', null, { timeout: 15000 })
        const cases = [['NotAllowedError', /blocked the microphone.*Allow it/], ['NotFoundError', /No microphone was found.*Plug one in/], ['NotReadableError', /Another program is using the microphone/]]
        for (const [err, re] of cases) {
          await page.evaluate(n => { navigator.mediaDevices.getUserMedia = () => Promise.reject(Object.assign(new Error('x'), { name: n })) }, err)
          await page.click('#voiceBtn')
          await page.waitForFunction(re => new RegExp(re).test(document.getElementById('liveState').textContent), re.source, { timeout: 8000 })
          assert.match(await page.textContent('#liveState'), /type below|Talk again/, `${err}: a next step`)
        }
        await page.evaluate(() => { Object.defineProperty(navigator, 'mediaDevices', { value: undefined, configurable: true }) })
        await page.click('#voiceBtn')
        await page.waitForFunction(() => /cannot use the microphone|will not open the microphone/.test(document.getElementById('liveState').textContent), null, { timeout: 8000 })
      })
    } finally { await browser.close() }
  })

  test(`${name}: a key the vendor refuses while working is said on the page with the next step`, { skip: !PW && 'PLAYWRIGHT_CORE is not set', timeout: 90000 }, async () => {
    const host = await fakeHost(() => ({ status: 401, message: 'bad key' }))
    const browser = await launch(name)
    try {
      await run(host, { ...NOKEY, GEMINI_API_KEY: 'AIza-browser-test-0000000000' }, async S => {
        const page = await (await browser.newContext()).newPage()
        await page.goto(S.link)
        await page.waitForFunction(() => window.skyspell, null, { timeout: 30000 })
        await page.waitForFunction(() => document.getElementById('newBtn').getAttribute('aria-disabled') === 'false', null, { timeout: 15000 })
        await page.fill('#typeText', 'make a counter'); await page.click('#typeSend')
        await page.waitForFunction(() => /stopped accepting your key/.test(document.getElementById('notice').textContent), null, { timeout: 15000 })
        const t = await page.textContent('#notice')
        assert.match(t, /GEMINI_API_KEY|key/); assert.match(t, /start Skyspell again/); assert.ok(!t.includes('browser-test'))
      })
    } finally { await browser.close(); host.close() }
  })
}
