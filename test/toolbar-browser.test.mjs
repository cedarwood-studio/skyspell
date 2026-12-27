// The app's action buttons in real browsers, and a typed answer from the text conductor: icons in one row at every width, each with a name for a screen reader and
// a tooltip on hover and on keyboard focus (which also says why a button cannot act); Approve keeps its green and its
// approved state. And the scripted replay has no control on the page, but still runs for tests and tools. Needs
// Playwright (PLAYWRIGHT_CORE); SKYSPELL_BROWSERS picks the browsers (default "firefox,chromium").
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadConfig, makeServer } from '../src/server/server.ts'
import { launch } from '../tools/browser-replay.mjs'
import { fakeShare } from './fake-share.mjs'
import { fakeHost } from './fake-host.mjs'

const PW = process.env.PLAYWRIGHT_CORE
const BROWSERS = (process.env.SKYSPELL_BROWSERS || 'firefox,chromium').split(',').map(s => s.trim()).filter(Boolean)
const IDS = ['undoBtn', 'redoBtn', 'newBtn', 'approveBtn', 'downloadBtn', 'shareBtn', 'pointBtn', 'demoBtn']
const NAMES = ['Undo', 'Redo', 'New', 'Approve', 'Download', 'Share', 'Pointing: on', 'Show the problem']

for (const name of BROWSERS) {
  test(`${name}: the action buttons are icons with names and tooltips, at desktop and phone width; no scripted replay control`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async t => {
    const W = await fakeShare()
    const state = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-toolbar-'))
    const cfgFile = path.join(state, 'config.json')
    fs.writeFileSync(cfgFile, JSON.stringify({ listen: { host: '127.0.0.2', port: 0 }, state_dir: state, daily_usd: 0, team: { enabled: false }, share: { endpoint: W.endpoint, report_link: 'mailto:report@example.org', secret: W.secret } }))
    const server = makeServer(loadConfig(cfgFile))
    await new Promise(r => server.listen(0, '127.0.0.2', r))
    const browser = await launch(name)
    try {
      for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
        await t.test(`${viewport.width} px`, async () => {
          const ctx = await browser.newContext({ viewport })
          const page = await ctx.newPage()
          await page.goto(`http://127.0.0.2:${server.address().port}/?target=react`)
          await page.frameLocator('#canvas iframe').locator('#root .app').waitFor({ timeout: 20000 })
          await page.waitForFunction(() => document.getElementById('newBtn').getAttribute('aria-disabled') === 'false' && !document.getElementById('shareBtn').hidden, null, { timeout: 15000 })
          const boxes = await page.evaluate(ids => ids.map(id => { const b = document.getElementById(id), r = b.getBoundingClientRect(); return { id, x: r.x, y: r.y, w: r.width, h: r.height, label: b.getAttribute('aria-label'), title: b.getAttribute('title'), text: [...b.querySelectorAll('.btn-label')].map(s => s.getBoundingClientRect().width) } }), IDS)
          // two rows (Undo, Redo, New, Approve; then Download, Share, Pointing, Show the problem), no visible words: every label is
          // visually hidden; each has its name. Each row is one line, and the second sits under the first.
          for (const [i, b] of boxes.entries()) {
            assert.equal(b.label, NAMES[i], b.id)
            assert.ok(b.text.every(w => w <= 1), `${b.id}: its words are hidden`)
            assert.equal(b.title, null, `${b.id}: no browser tooltip over ours`)
            assert.ok(b.h >= 36 && b.w >= 32 && b.w <= 130, `${b.id} ${JSON.stringify(b)}`)
            assert.equal(Math.round(b.y), Math.round(boxes[i < 4 ? 0 : 4].y), `${b.id} is in its row`)
            assert.ok(b.w >= 44, `${b.id} is wide enough to tap: ${Math.round(b.w)} px`)
          }
          const approve = boxes.find(b => b.id === 'approveBtn')
          assert.ok(approve.w > boxes[0].w * 1.5, 'Approve is the wide one')
          assert.equal(await page.locator('#approveBtn').evaluate(b => b.classList.contains('btn-strong')), true)
          // a tooltip on hover, above the button and in the window; it goes on leaving
          if (viewport.width > 720) {
            await page.hover('#downloadBtn')
            await page.locator('#tip').waitFor({ state: 'visible' })
            assert.match(await page.textContent('#tip'), /^Download: .*one HTML file/)
            const tb = await page.locator('#tip').boundingBox(), bb = await page.locator('#downloadBtn').boundingBox()
            assert.ok(tb.y + tb.height <= bb.y + 1 && tb.x >= 0 && tb.x + tb.width <= viewport.width, JSON.stringify({ tb, bb }))
            await page.mouse.move(5, 5)
            await page.locator('#tip').waitFor({ state: 'hidden' })
          }
          // and on keyboard focus: Undo says why it cannot act
          await page.focus('#redoBtn'); await page.keyboard.press('Shift+Tab')
          await page.locator('#tip').waitFor({ state: 'visible' })
          assert.equal(await page.textContent('#tip'), 'Undo: Nothing to undo yet; this is the first version.')
          await page.keyboard.press('Escape')
          await page.locator('#tip').waitFor({ state: 'hidden' })
          // Approve: its state and the sparkle, its name follows
          await page.click('#approveBtn')
          await page.waitForFunction(() => document.getElementById('approveBtn').classList.contains('is-approved'), null, { timeout: 10000 })
          assert.equal(await page.getAttribute('#approveBtn', 'aria-label'), 'Approved')
          assert.equal((await page.textContent('#approveBtn')).trim(), 'Approved')
          assert.ok(await page.evaluate(() => window.skySparkled >= 1))
          // no scripted replay control anywhere on the page
          await page.click('#moreBtn')
          assert.equal(await page.locator('#scenarioSel, #playBtn').count(), 0)
          assert.equal(await page.getByText('Scripted replay').count(), 0)
          await ctx.close()
        })
      }
      await t.test('a scripted replay still runs, started by name (as tests and tools do)', async () => {
        const ctx = await browser.newContext()
        const page = await ctx.newPage()
        await page.goto(`http://127.0.0.2:${server.address().port}/?target=react`)
        await page.frameLocator('#canvas iframe').locator('#root .app').waitFor({ timeout: 20000 })
        await page.waitForFunction(() => document.getElementById('newBtn').getAttribute('aria-disabled') === 'false', null, { timeout: 15000 })
        await page.evaluate(() => window.skyspell.replay('approve'))
        await page.waitForFunction(() => window.skyReplay && window.skyReplay.name === 'approve', null, { timeout: 30000 })
        await ctx.close()
      })
    } finally { await browser.close(); server.closeAllConnections(); server.close(); W.close() }
  })
}

// typed words with the voice off, read by the text conductor (src/live/conductor.ts, a stand-in model here): the answer shows
// in the conversation line as text, and no edit is made for a question
for (const name of BROWSERS) {
  test(`${name}: with the voice off, a typed question is answered in the conversation line`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async () => {
    process.env.SKYSPELL_TEXT_KEY = 'k'
    const host = await fakeHost(rec => (rec.model === 'fake-conductor' ? { text: 'A sans-serif at 16 pixels would read well.' } : { text: 'NONE: not here' }))
    const state = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-text-'))
    const cfgFile = path.join(state, 'config.json')
    fs.writeFileSync(cfgFile, JSON.stringify({ listen: { host: '127.0.0.2', port: 0 }, state_dir: state, daily_usd: 1, team: { enabled: false }, conductor: { base_url: host.url, model: 'fake-conductor', api_key_env: 'SKYSPELL_TEXT_KEY', usd_per_mtok_in: 0, usd_per_mtok_out: 0 } }))
    const server = makeServer(loadConfig(cfgFile))
    await new Promise(r => server.listen(0, '127.0.0.2', r))
    const browser = await launch(name)
    try {
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } })
      const page = await ctx.newPage()
      await page.goto(`http://127.0.0.2:${server.address().port}/?target=react`)
      await page.frameLocator('#canvas iframe').locator('#root .app').waitFor({ timeout: 20000 })
      await page.waitForFunction(() => document.getElementById('newBtn').getAttribute('aria-disabled') === 'false', null, { timeout: 15000 })
      await page.fill('#typeText', 'which font size would read well?')
      await page.click('#typeSend')
      await page.waitForFunction(() => /^Said: A sans-serif at 16 pixels/.test(document.getElementById('caption').textContent), null, { timeout: 15000 })
      assert.equal(host.seen.filter(r => r.model !== 'fake-conductor').length, 0, 'no edit for a question')
      await ctx.close()
    } finally { await browser.close(); server.closeAllConnections(); server.close(); host.close() }
  })
}
