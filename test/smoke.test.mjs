// The happy path, end to end, in one browser (Firefox by default) with stubbed edit models: the page reached from a
// link on another site, through the identity gate, over the real websocket and hub; a build and a quick edit land and
// render and pass the check; then the panel's own buttons (Undo, Redo, New, Approve, Download), a kind switch and
// back, and Earlier apps. Each step goes the way a person's does: buttons are clicked, not called.
// Skipped unless PLAYWRIGHT_CORE points at a playwright-core install. SKYSPELL_SMOKE_BROWSER picks the browser.
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core node --test test/smoke.test.mjs     (npm run smoke)
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadConfig, makeServer } from '../src/server/server.ts'
import { launch } from '../tools/browser-replay.mjs'

const PW = process.env.PLAYWRIGHT_CORE
const BROWSER = process.env.SKYSPELL_SMOKE_BROWSER || 'firefox'
const HEADER = 'X-Smoke-Login'

test(`smoke: the happy path in ${BROWSER}`, { skip: !PW && 'PLAYWRIGHT_CORE is not set', timeout: 90000 }, async t => {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-smoke-'))
  const cfgFile = path.join(state, 'config.json')
  fs.writeFileSync(cfgFile, JSON.stringify({ listen: { host: '127.0.0.2', port: 0 }, state_dir: state, daily_usd: 0, require_identity: true, identity_header: HEADER, allowed_logins: ['smoke'] }))
  const server = makeServer(loadConfig(cfgFile))
  await new Promise(r => server.listen(0, '127.0.0.2', r))
  const url = `http://127.0.0.2:${server.address().port}/`
  const browser = await launch(BROWSER)
  const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 }, extraHTTPHeaders: { [HEADER]: 'smoke' }, acceptDownloads: true })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  const app = page.frameLocator('#canvas iframe')
  const cells = () => app.locator('.cell').count()
  const cellBlue = async () => {
    const bg = await app.locator('.cell').nth(3).evaluate(e => getComputedStyle(e).backgroundColor)
    const [r, g, b] = bg.match(/\d+/g).map(Number)
    return b > r + 40 && b > g
  }
  const settle = () => page.waitForTimeout(700)
  try {
    await t.test('the gate: no identity, no page', async () => {
      const r = await fetch(url)
      assert.equal(r.status, 403)
      const ok = await fetch(url, { headers: { [HEADER]: 'smoke' } })
      assert.equal(ok.status, 200)
    })

    await t.test('the page opens from a link on another site, and the app frame starts', async () => {
      await page.goto(`data:text/html,<a id="go" href="${url}?target=react">open the app</a>`)
      await page.click('#go')
      await page.waitForFunction(() => window.skyspell, null, { timeout: 30000 })
      await app.locator('#root').waitFor({ state: 'attached', timeout: 30000 })
    })

    await t.test('a scripted session: build, make it playable, quick edit, new, undo; every check passes', async () => {
      await page.evaluate(() => { window.skyReplay = null; window.skyReplayError = null; window.skyspell.replay('tools') })
      await page.waitForFunction(() => window.skyReplay || window.skyReplayError, null, { timeout: 45000, polling: 200 })
      const r = await page.evaluate(() => window.skyReplay || { error: window.skyReplayError })
      assert.ok(!r.error, r.error)
      assert.deepEqual(r.results.map(x => [x.name, x.ok]), [['build', true], ['build', true], ['quick_edit', true], ['new', true], ['undo', true]], JSON.stringify(r.results.map(x => x.summary)))
      for (const c of r.checks) assert.ok(c.ok, `${c.name} (${c.detail || ''})`)
      assert.equal(await cells(), 9); assert.ok(await cellBlue())
    })

    await t.test('the panel buttons: Undo, Redo, New, Undo again', async () => {
      await page.click('#undoBtn'); await settle()
      assert.equal(await cells(), 9); assert.equal(await cellBlue(), false, 'undo took the blue back')
      await page.click('#redoBtn'); await settle()
      assert.ok(await cellBlue(), 'redo brought the blue back')
      await page.click('#newBtn'); await settle()
      assert.equal(await cells(), 0, 'new cleared the app')
      await page.click('#undoBtn'); await settle()
      assert.equal(await cells(), 9, 'undo brought the app back')
      // a move survives nothing here, but the app must still play
      await app.locator('.cell').nth(0).click()
      assert.equal((await app.locator('.cell').nth(0).textContent()).trim(), 'X')
    })

    await t.test('Approve saves once; Download gives a file', async () => {
      const dir = path.join(state, 'approvals')
      const records = () => fs.existsSync(dir) ? fs.readdirSync(dir).filter(f => f.endsWith('.json')).length : 0   // one record per approval
      const before = records()
      await page.click('#approveBtn')
      const until = Date.now() + 5000
      while (records() === before && Date.now() < until) await page.waitForTimeout(100)
      await page.waitForTimeout(300)
      assert.equal(records() - before, 1, 'one approval saved')
      const [dl] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), page.click('#downloadBtn')])
      assert.match(dl.suggestedFilename(), /\.(zip|html)$/)
    })

    await t.test('a kind switch and back finds the app where it was', async () => {
      await page.selectOption('#targetSel', 'alpine')
      await app.locator('#root').waitFor({ state: 'attached', timeout: 15000 }); await settle()
      assert.equal(await cells(), 0, 'Alpine starts empty')
      await page.selectOption('#targetSel', 'react')
      await app.locator('.cell').first().waitFor({ timeout: 15000 })
      assert.equal(await cells(), 9); assert.ok(await cellBlue())
    })

    // a slow stubbed build: the stub streams for about 2.5 s
    const slowBuild = name => {
      const stub = `<<<<<<< FILE\nimport React from 'react'\n/* ${'padding '.repeat(3600)} */\nexport default function App() { return <h1>LANDED</h1> }\n>>>>>>> FILE\n`
      return { name, mode: 'code', edit_model: 'stub', steps: [{ call: 'build', args: { instruction: 'replace everything with a heading' }, stub }] }
    }
    const startReplay = sc => page.evaluate(s => { window.skyReplay = null; window.skyReplayError = null; window.skyspell.start({ driver: 'replay', scenario: s }) }, sc)

    await t.test('Stop while a build streams: nothing of the build lands afterwards', async () => {
      await startReplay(slowBuild('stop'))
      await page.waitForTimeout(400)
      await page.evaluate(() => window.skyspell.send({ type: 'stop' }))   // what the Talk button sends to stop
      await page.waitForTimeout(3000)
      assert.equal(await app.locator('h1', { hasText: 'LANDED' }).count(), 0, 'the build landed after the stop')
      assert.equal(await cells(), 9)
    })

    // (the server takes a kind switch while a session runs and stops the build; it used to refuse it while the page had
    // already switched, so the build landed: test/kind-switch.test.mjs)
    await t.test('a kind switch while a build streams: nothing of the build lands afterwards', async () => {
      await startReplay(slowBuild('switch'))
      await page.waitForTimeout(400)
      await page.selectOption('#targetSel', 'alpine'); await settle()
      await page.selectOption('#targetSel', 'react')
      await page.waitForTimeout(3000)
      assert.equal(await app.locator('h1', { hasText: 'LANDED' }).count(), 0, 'the build landed after the switch')
      assert.equal(await cells(), 9)
    })

    await t.test('Earlier apps lists what was made', async () => {
      await page.dispatchEvent('#savedSel', 'focus')
      await page.waitForFunction(() => document.querySelectorAll('#savedSel option').length > 1, null, { timeout: 10000 })
    })

    assert.deepEqual(errors, [], 'no error on the tool page')
  } finally {
    await ctx.close(); await browser.close()
    server.shutdown?.(); await new Promise(r => setTimeout(r, 1600)); server.close()
  }
})
