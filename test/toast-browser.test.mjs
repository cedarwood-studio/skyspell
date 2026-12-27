// The tool page's toasts in real browsers (public/toasts.js, app.css): one region outside the tool panel that never covers
// the panel's own controls, at desktop and phone width; stacking (newest nearest the edge, three shown, "+N more", the same
// message once with a count); dismissal (a press, the close button, Escape) and the automatic dissolve that hovering or
// focusing holds; errors that stay until dismissed; progress in the working line and not as a toast; the case that left a
// toast on screen for ever (a notice arriving while the panel is collapsed on a narrow window); and the region's
// accessibility (a polite live region, an alert for an error, no focus taken, less motion).
// Skipped unless PLAYWRIGHT_CORE points at a playwright-core install. SKYSPELL_BROWSERS picks the browsers (default
// "firefox,chromium"). SKYSPELL_PICTURES_DIR, when set, is where the screenshots with three stacked toasts are written.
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

async function startServer() {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-toast-'))
  fs.writeFileSync(path.join(state, 'config.json'), JSON.stringify({ listen: { host: '127.0.0.2', port: 0 }, state_dir: state, daily_usd: 5, team: { enabled: false }, router: false }))
  const server = makeServer(loadConfig(path.join(state, 'config.json')))
  await new Promise(r => server.listen(0, '127.0.0.2', r))
  return { server, url: `http://127.0.0.2:${server.address().port}/` }
}
async function open(browser, url, viewport, extra = {}) {
  const ctx = await browser.newContext({ viewport, ...extra })
  const page = await ctx.newPage()
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.goto(`${url}?mode=code&target=plain`)
  await page.frameLocator('#canvas iframe').locator('#root').waitFor({ state: 'attached', timeout: 30000 })
  await page.waitForFunction(() => window.skyspell?.toast, null, { timeout: 15000 })
  await page.waitForTimeout(500)
  return { ctx, page, errors }
}
const toast = (page, text, ms, opts) => page.evaluate(([t, m, o]) => window.skyspell.toast(t, m, o), [text, ms, opts || {}])
const texts = page => page.locator('#toastList .toast .toast-text').allTextContents()
const rect = (page, sel) => page.evaluate(s => { const r = document.querySelector(s).getBoundingClientRect(); return { x: r.x, y: r.y, w: r.width, h: r.height, r: r.right, b: r.bottom } }, sel)
const overlap = (a, b) => a.x < b.r && a.r > b.x && a.y < b.b && a.b > b.y

for (const name of BROWSERS) {
  test(`${name}: toasts`, { skip: !PW && 'PLAYWRIGHT_CORE is not set', timeout: 300000 }, async t => {
    const S = await startServer()
    const browser = await launch(name)
    try {
      for (const [label, viewport] of [['desktop', { width: 1280, height: 800 }], ['phone', { width: 390, height: 844 }]]) {
        await t.test(`${label}: the region is outside the panel and covers none of its controls, with three stacked toasts`, async () => {
          const { ctx, page, errors } = await open(browser, S.url, viewport)
          try {
            for (const n of ['one', 'two', 'three']) await toast(page, `Notice ${n}: a short line that says what happened`, 60000)
            await page.locator('#toastList .toast').nth(2).waitFor({ state: 'visible' })
            await page.waitForTimeout(300)
            const region = await rect(page, '#toasts'), panel = await rect(page, '#tool')
            assert.equal(overlap(region, panel), false, `the region ${JSON.stringify(region)} is clear of the panel ${JSON.stringify(panel)}`)
            // none of the panel's controls
            for (const sel of ['#voiceBtn', '#undoBtn', '#approveBtn', '#pointBtn', '#demoBtn', '#typeText', '#typeSend', '#addBtn', '#stopAllBtn']) {
              const el = page.locator(sel)
              if (!(await el.count())) continue
              const r = await el.evaluate(e => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, w: b.width, h: b.height, r: b.right, b: b.bottom } })
              for (const toastBox of await page.locator('#toastList .toast').evaluateAll(els => els.map(e => { const b = e.getBoundingClientRect(); return { x: b.x, y: b.y, r: b.right, b: b.bottom } }))) assert.equal(overlap(r, toastBox), false, `${sel} is not covered`)
            }
            // where: the corner of the app area farthest from the panel on a wide window, the top of the screen on a phone
            const boxes = await page.locator('#toastList .toast').evaluateAll(els => els.map(e => { const b = e.getBoundingClientRect(); return { y: b.y, b: b.bottom, x: b.x, r: b.right, text: e.textContent } }))
            assert.equal(boxes.length, 3)
            if (label === 'desktop') {
              assert.ok(boxes[0].x < 20 && boxes[0].b > viewport.height - 30, `bottom left: ${JSON.stringify(boxes[0])}`)
              assert.ok(boxes[0].b > boxes[1].b && boxes[1].b > boxes[2].b, 'the newest is nearest the bottom edge')
              assert.ok(Math.max(...boxes.map(b => b.r)) < panel.x - 8, 'and ends before the panel')
            } else {
              assert.ok(boxes[0].y < 20 && boxes[0].y < boxes[1].y && boxes[1].y < boxes[2].y, `top of the screen, the newest first: ${JSON.stringify(boxes.map(b => b.y))}`)
              assert.ok(boxes.every(b => b.x >= 0 && b.r <= viewport.width), 'inside the window')
              assert.ok(Math.max(...boxes.map(b => b.b)) < panel.y, 'above the sheet')
            }
            assert.match(boxes[0].text, /Notice three/)
            if (OUT) await page.screenshot({ path: path.join(OUT, `toasts-${name}-${label}.png`) })
            assert.deepEqual(errors, [])
          } finally { await ctx.close() }
        })
      }

      await t.test('stacking: at most three shown, the older behind "+N more" that opens and closes; the same message once with a count', async () => {
        const { ctx, page } = await open(browser, S.url, { width: 1280, height: 800 })
        try {
          for (const n of [1, 2, 3, 4, 5]) await toast(page, `Message ${n}`, 60000)
          assert.deepEqual(await texts(page), ['Message 5', 'Message 4', 'Message 3'], 'newest first, three shown')
          assert.equal(await page.locator('#toastMore').isVisible(), true)
          assert.equal((await page.textContent('#toastMore')).trim(), '+2 more')
          await page.click('#toastMore')
          assert.deepEqual(await texts(page), ['Message 5', 'Message 4', 'Message 3', 'Message 2', 'Message 1'])
          assert.equal(await page.getAttribute('#toastMore', 'aria-expanded'), 'true'); assert.equal((await page.textContent('#toastMore')).trim(), 'Show fewer')
          await page.click('#toastMore')
          assert.equal((await texts(page)).length, 3)
          // the same message again is one toast with a count, and moves to the newest place
          await toast(page, 'Message 3', 60000); await toast(page, 'Message 3', 60000)
          assert.deepEqual(await texts(page), ['Message 3', 'Message 5', 'Message 4'])
          assert.equal((await page.locator('#toastList .toast .toast-count').first().textContent()).trim(), '×3')
          assert.equal(await page.locator('#toastList .toast').count(), 3)
          // dismissing one brings the next up
          await page.locator('#toastList .toast').first().click()
          assert.deepEqual(await texts(page), ['Message 5', 'Message 4', 'Message 2'])
          assert.equal((await page.textContent('#toastMore')).trim(), '+1 more')
        } finally { await ctx.close() }
      })

      await t.test('dismissal: a press anywhere on it, its close button, and Escape on it; the close button is shown on hover and focus on a mouse, always on touch', async () => {
        const { ctx, page } = await open(browser, S.url, { width: 1280, height: 800 })
        try {
          for (const n of ['a', 'b', 'c', 'd']) await toast(page, `Toast ${n}`, 60000)
          const x = i => page.locator('#toastList .toast').nth(i).locator('.toast-x')
          assert.equal(await x(0).getAttribute('aria-label'), 'Dismiss this notice')
          assert.equal(await x(0).evaluate(e => getComputedStyle(e).opacity), '0', 'not shown until hovered or focused')
          await page.locator('#toastList .toast').nth(0).hover()
          await page.waitForFunction(() => getComputedStyle(document.querySelector('#toastList .toast .toast-x')).opacity === '1')
          await x(0).click()
          assert.deepEqual(await texts(page), ['Toast c', 'Toast b', 'Toast a'])
          // a press on the text
          await page.locator('#toastList .toast .toast-text').first().click()
          assert.deepEqual(await texts(page), ['Toast b', 'Toast a'])
          // the keyboard: Tab to the close button (shown by the focus), Escape dismisses that toast
          await page.focus('#typeText')
          for (let i = 0; i < 40 && !(await page.evaluate(() => document.activeElement?.classList.contains('toast-x'))); i++) await page.keyboard.press(i < 20 ? 'Tab' : 'Shift+Tab')
          assert.equal(await page.evaluate(() => document.activeElement?.classList.contains('toast-x')), true, 'the close button can be reached by keyboard')
          assert.equal(await page.evaluate(() => getComputedStyle(document.activeElement).opacity), '1')
          await page.keyboard.press('Escape')
          assert.equal((await texts(page)).length, 1)
          await page.locator('#toastList .toast .toast-x').first().focus(); await page.keyboard.press('Enter')
          assert.equal((await texts(page)).length, 0)
          // touch: the close button is there without hovering
          const touch = await open(browser, S.url, { width: 390, height: 844 }, { hasTouch: true, isMobile: true })
          try {
            await toast(touch.page, 'Touch toast', 60000)
            assert.equal(await touch.page.locator('#toastList .toast-x').first().evaluate(e => getComputedStyle(e).opacity), '1')
            await touch.page.locator('#toastList .toast-x').first().tap()
            assert.equal(await touch.page.locator('#toastList .toast').count(), 0)
          } finally { await touch.ctx.close() }
        } finally { await ctx.close() }
      })

      await t.test('an ordinary toast dissolves by itself; hovering or focusing it holds the timer; an error stays until dismissed; none of it takes the focus', async () => {
        const { ctx, page } = await open(browser, S.url, { width: 1280, height: 800 })
        try {
          await page.focus('#typeText')
          await toast(page, 'Gone soon', 900)
          assert.equal(await page.evaluate(() => document.activeElement?.id), 'typeText', 'the focus stays where it was')
          await page.waitForFunction(() => !document.querySelector('#toastList .toast'), null, { timeout: 5000 })
          // held by the pointer: still there well past its time; let go and it goes
          await toast(page, 'Held by the pointer', 700)
          await page.locator('#toastList .toast').first().hover()
          await page.waitForTimeout(2200)
          assert.equal(await page.locator('#toastList .toast').count(), 1, 'held while the pointer is on it')
          await page.mouse.move(5, 5)
          await page.waitForFunction(() => !document.querySelector('#toastList .toast'), null, { timeout: 6000 })
          // held by the keyboard focus
          await toast(page, 'Held by focus', 700)
          await page.locator('#toastList .toast-x').first().focus()
          await page.waitForTimeout(2200)
          assert.equal(await page.locator('#toastList .toast').count(), 1, 'held while focused')
          await page.keyboard.press('Escape')
          assert.equal(await page.locator('#toastList .toast').count(), 0)
          // an error stays, and can be dismissed
          await toast(page, 'It did not work', 500, { kind: 'error' })
          await page.waitForTimeout(2000)
          assert.equal(await page.locator('#toastList .toast-error').count(), 1, 'an error stays until it is dismissed')
          assert.equal(await page.locator('#toastList .toast-error').getAttribute('role'), null, 'the visible toast is not itself a live region (an error is said once, by the alert region)')
          assert.equal((await page.textContent('#toastAlert')).trim(), 'It did not work')
          await page.locator('#toastList .toast-error .toast-x').click({ force: true })
          assert.equal(await page.locator('#toastList .toast').count(), 0)
          // the region: a polite live region; an ordinary toast is not an alert
          assert.equal(await page.getAttribute('#toastStatus', 'aria-live'), 'polite'); assert.equal(await page.getAttribute('#toastList', 'aria-live'), null)
          assert.equal(await page.getAttribute('#toastAlert', 'role'), 'alert')
          assert.equal(await page.getAttribute('#toasts', 'role'), 'region'); assert.equal(await page.getAttribute('#toasts', 'aria-label'), 'Notices')
          await toast(page, 'Plain', 60000)
          assert.equal(await page.locator('#toastList .toast').first().getAttribute('role'), null)
        } finally { await ctx.close() }
      })

      await t.test('progress is in the working line, not a toast; an outcome is a toast; a result clears the progress', async () => {
        const { ctx, page } = await open(browser, S.url, { width: 1280, height: 800 })
        try {
          await page.evaluate(() => window.skyspell.receive({ type: 'code.note', text: 'Taking a closer look...', progress: true }))
          assert.match(await page.textContent('#workLine'), /Taking a closer look\.\.\./)
          assert.equal(await page.locator('#toastList .toast').count(), 0, 'not a toast')
          assert.doesNotMatch(await page.textContent('#status'), /closer look/, 'nor left in the status line')
          await page.evaluate(() => window.skyspell.receive({ type: 'result', id: 'x', name: 'build', ok: true, summary: 'Made the board bigger.', detail: {} }))
          await page.waitForFunction(() => !/closer look/.test(document.getElementById('workLine').textContent), null, { timeout: 5000 })
          // with nothing running, a progress line is gone within a few seconds even if no result comes
          await page.evaluate(() => window.skyspell.receive({ type: 'code.note', text: 'Still working on that one. The change follows on its own.', progress: true }))
          await page.waitForFunction(() => !/Still working/.test(document.getElementById('workLine').textContent), null, { timeout: 8000 })
          // an outcome: a toast, and the status line
          await page.evaluate(() => window.skyspell.receive({ type: 'code.note', text: 'The closer look at "the grid" is done and on screen.' }))
          assert.match(await texts(page).then(a => a.join('|')), /closer look at "the grid" is done/)
        } finally { await ctx.close() }
      })

      await t.test('the case that left a toast on screen for ever: a notice arriving while the panel is collapsed on a narrow window', async () => {
        // (it threw on the collapsed panel before its timer was set, was shown when the panel opened and never went)
        const { ctx, page, errors } = await open(browser, S.url, { width: 390, height: 844 })
        try {
          await page.click('#collapseBtn'); await page.waitForTimeout(300)
          await page.evaluate(() => window.skyspell.receive({ type: 'code.note', text: 'The closer look is done.', budget: true }))
          assert.equal(await page.locator('#toastList .toast').count(), 1, 'it shows (it is outside the panel)')
          await page.click('#collapseBtn'); await page.waitForTimeout(300)
          assert.equal(await page.locator('#notice').isVisible(), true, 'the notice after it was not skipped by an error')
          assert.deepEqual(errors, [])
          await page.locator('#toastList .toast-error').first().click()
          assert.equal(await page.locator('#toastList .toast').count(), 0)
          // an ordinary one, in the same state, goes by itself
          await page.click('#collapseBtn'); await page.waitForTimeout(300)
          await toast(page, 'Link copied.', 800)
          await page.click('#collapseBtn')
          await page.waitForFunction(() => !document.querySelector('#toastList .toast'), null, { timeout: 5000 })
        } finally { await ctx.close() }
      })

      await t.test('review 8: a new toast is said once; the others are not read again; an error only by the alert region', async () => {
        const { ctx, page } = await open(browser, S.url, { width: 1280, height: 800 })
        try {
          await page.evaluate(() => { window.__muts = []; new MutationObserver(l => { for (const m of l) window.__muts.push(m.target.className || m.target.parentElement?.className || '') }).observe(document.getElementById('toastList'), { subtree: true, childList: true, characterData: true }) })
          await toast(page, 'First notice', 60000); await toast(page, 'Second notice', 60000)
          await page.evaluate(() => { window.__muts.length = 0 })
          await toast(page, 'Third notice', 60000)
          await page.waitForTimeout(300)
          // the third was added; the first two were not touched (their text is not written again)
          const touched = await page.evaluate(() => window.__muts.filter(c => /toast-text|toast-count/.test(c)).length)
          assert.equal(touched, 0, 'no existing toast was rewritten')
          assert.equal((await page.textContent('#toastStatus')).trim(), 'Third notice', 'the polite region says the new one')
          await toast(page, 'Broke', 60000, { kind: 'error' })
          await page.waitForTimeout(300)
          assert.equal((await page.textContent('#toastAlert')).trim(), 'Broke'); assert.equal((await page.textContent('#toastStatus')).trim(), 'Third notice', 'an error is not said twice')
          assert.equal(await page.locator('#toastList [role], #toastList [aria-live]').count(), 0, 'nothing in the visible list is a live region')
        } finally { await ctx.close() }
      })

      await t.test('review 9: a toast hovered when newer ones push it off the screen is not held for ever', async () => {
        const { ctx, page } = await open(browser, S.url, { width: 1280, height: 800 })
        try {
          await toast(page, 'Hovered one', 1200)
          await page.locator('#toastList .toast').first().hover()
          await page.waitForTimeout(1600)
          assert.equal(await page.locator('#toastList .toast').count(), 1, 'held under the pointer')
          for (const n of [1, 2, 3]) await toast(page, `Newer ${n}`, 60000)
          assert.equal((await texts(page)).includes('Hovered one'), false, 'pushed behind "+1 more"')
          await page.mouse.move(5, 5)
          await page.waitForTimeout(3500)
          assert.equal(await page.evaluate(() => window.skyspell.toasts.count()), 3, 'it went by itself: only the three newer ones are kept')
          assert.equal(await page.locator('#toastMore').isVisible(), false)
        } finally { await ctx.close() }
      })

      await t.test('while a demonstration is captured the region is hidden and its timers wait; they come back after, in order', async () => {
        const { ctx, page } = await open(browser, S.url, { width: 1280, height: 800 })
        try {
          await page.evaluate(() => { document.body.classList.add('is-showing'); window.skyspell.toasts.suspend(true) })
          await toast(page, 'During one', 700); await toast(page, 'During two', 700)
          assert.equal(await page.locator('#toasts').evaluate(e => getComputedStyle(e).visibility), 'hidden', 'not in what is on screen')
          assert.equal((await page.textContent('#toastStatus')).trim(), '', 'and not said while hidden')
          await page.waitForTimeout(1600)
          assert.equal(await page.locator('#toastList .toast').count(), 2, 'their timers waited')
          await page.evaluate(() => { document.body.classList.remove('is-showing'); window.skyspell.toasts.suspend(false) })
          assert.equal(await page.locator('#toasts').evaluate(e => getComputedStyle(e).visibility), 'visible')
          assert.deepEqual(await texts(page), ['During two', 'During one'])
          await page.waitForFunction(() => !document.querySelector('#toastList .toast'), null, { timeout: 8000 })
        } finally { await ctx.close() }
      })

      await t.test('with less motion asked for, a toast does not animate', async () => {
        const { ctx, page } = await open(browser, S.url, { width: 1280, height: 800 }, { reducedMotion: 'reduce' })
        try {
          await toast(page, 'Still', 60000)
          assert.equal(await page.locator('#toastList .toast').first().evaluate(e => getComputedStyle(e).animationName), 'none')
        } finally { await ctx.close() }
      })

      await t.test('both themes: the text is readable on the toast', async () => {
        for (const scheme of ['light', 'dark']) {
          const { ctx, page } = await open(browser, S.url, { width: 1280, height: 800 }, { colorScheme: scheme })
          try {
            await toast(page, 'Readable', 60000); await toast(page, 'Also readable', 60000, { kind: 'error' })
            const lum = c => { const v = c.match(/\d+(\.\d+)?/g).slice(0, 3).map(Number).map(x => { x /= 255; return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4 }); return 0.2126 * v[0] + 0.7152 * v[1] + 0.0722 * v[2] }
            for (const sel of ['#toastList .toast:not(.toast-error)', '#toastList .toast-error']) {
              const [fg, bg] = await page.locator(sel).first().evaluate(e => [getComputedStyle(e).color, getComputedStyle(e).backgroundColor])
              const [a, b] = [lum(fg), lum(bg)].sort((p, q) => q - p)
              assert.ok((a + 0.05) / (b + 0.05) >= 4.5, `${scheme} ${sel}: contrast ${((a + 0.05) / (b + 0.05)).toFixed(1)} (${fg} on ${bg})`)
            }
          } finally { await ctx.close() }
        }
      })
    } finally { await browser.close(); S.server.closeAllConnections?.(); S.server.close() }
  })
}
