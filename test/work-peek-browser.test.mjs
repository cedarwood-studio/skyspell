// The working text beside the squares when the tool panel is collapsed, at a desktop and a phone width: the same text as the working
// line (without its clock), one line cut with an ellipsis, a polite live region that is not told again every time a square comes or
// goes. Skipped unless PLAYWRIGHT_CORE points at a playwright-core install; SKYSPELL_BROWSERS picks the browsers; SKYSPELL_PICTURES_DIR, when set,
// is where the screenshots are written.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadConfig, makeServer } from '../src/server/server.ts'
import { launch } from '../tools/browser-replay.mjs'

const PW = process.env.PLAYWRIGHT_CORE
const BROWSERS = (process.env.SKYSPELL_BROWSERS || 'firefox,chromium').split(',').map(s => s.trim()).filter(Boolean)
const OUT = process.env.SKYSPELL_PICTURES_DIR || ''

for (const name of BROWSERS) {
  test(`${name}: with the panel collapsed, the working text sits beside the squares`, { skip: !PW && 'PLAYWRIGHT_CORE is not set', timeout: 120000 }, async () => {
    const state = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-peek-'))
    const file = path.join(state, 'config.json')
    fs.writeFileSync(file, JSON.stringify({ listen: { host: '127.0.0.2', port: 0 }, state_dir: state, daily_usd: 0, conductor: false, router: false, team: { enabled: false } }))
    const server = makeServer(loadConfig(file))
    await new Promise(r => server.listen(0, '127.0.0.2', r))
    const url = `http://127.0.0.2:${server.address().port}/`
    const browser = await launch(name)
    try {
      for (const viewport of [{ width: 1280, height: 800 }, { width: 390, height: 844 }]) {
        const ctx = await browser.newContext({ viewport })
        const page = await ctx.newPage()
        try {
          await page.goto(`${url}?mode=code&target=react`)
          await page.frameLocator('#canvas iframe').locator('#root .app').first().waitFor({ timeout: 30000 })
          const wide = viewport.width > 720
          const start = (id, kind, label) => page.evaluate(([id, kind, label]) => window.skyspell.showActivity({ type: 'activity', op: 'start', id, kind, label }), [id, kind, label])
          const end = id => page.evaluate(id => window.skyspell.showActivity({ type: 'activity', op: 'end', id }), id)
          // not collapsed: the working line is there, the peek is not
          await start('w1', 'strong', 'edit: make a tic-tac-toe game with a very long description that cannot fit (builder, a-model-name)')
          assert.equal(await page.isVisible('#workPeek'), false, 'open panel: no peek')
          assert.equal(await page.isVisible('#workLine'), true)
          await page.click('#collapseBtn')
          assert.equal(await page.evaluate(() => document.body.classList.contains('collapsed')), true)
          assert.equal(await page.isVisible('#workPeek'), true, 'collapsed and working: the text is there')
          const peek = await page.textContent('#workPeek'), line = await page.textContent('#workLine')
          assert.equal(peek, line, 'the same text as the working line')
          assert.match(peek, /make a tic-tac-toe game/)
          // one line, cut with an ellipsis (it does not fit), the whole of it is the tooltip
          const m = await page.evaluate(() => { const e = document.getElementById('workPeek'), cs = getComputedStyle(e); return { cut: e.scrollWidth > e.clientWidth, overflow: cs.textOverflow, ws: cs.whiteSpace, h: e.getBoundingClientRect().height, right: e.getBoundingClientRect().right, win: innerWidth, title: e.title } })
          assert.equal(m.cut, true, 'too long to fit: it is cut'); assert.equal(m.overflow, 'ellipsis'); assert.equal(m.ws, 'nowrap'); assert.ok(m.h < 20, `one line (${m.h}px)`); assert.ok(m.right <= m.win, 'inside the window'); assert.match(m.title, /make a tic-tac-toe game/)
          if (OUT) await page.screenshot({ path: path.join(OUT, `collapsed-working-${name}-${viewport.width}.png`), clip: wide ? { x: viewport.width - 140, y: 0, width: 140, height: 260 } : { x: 0, y: viewport.height - 130, width: viewport.width, height: 130 } })
          // a polite live region, told once the work has stood still: five changes in a moment are one announcement, the clock is not in it
          const heard = await page.evaluate(() => new Promise(res => { const n = []; const e = document.getElementById('workSay'); new MutationObserver(() => n.push(e.textContent)).observe(e, { childList: true, characterData: true, subtree: true }); window.__said = n; res(e.getAttribute('aria-live') + '/' + e.getAttribute('role')) }))
          assert.equal(heard, 'polite/status')
          for (let i = 0; i < 5; i++) { await start(`x${i}`, 'fast', `router: step ${i}`); await page.waitForTimeout(60) }
          await page.waitForTimeout(1500)
          const said = await page.evaluate(() => window.__said)
          assert.ok(said.length >= 1 && said.length <= 2, `announced once the work stood still, not on every change: ${JSON.stringify(said)}`)
          await page.waitForTimeout(2500)
          assert.equal((await page.evaluate(() => window.__said)).length, said.length, 'and not again while nothing changes')
          // no work: no peek
          for (const id of ['w1', 'x0', 'x1', 'x2', 'x3', 'x4']) await end(id)
          assert.equal(await page.isVisible('#workPeek'), false, 'idle: nothing beside the squares')
        } finally { await ctx.close() }
      }
    } finally { await browser.close(); server.closeAllConnections?.(); server.close() }
  })
}
