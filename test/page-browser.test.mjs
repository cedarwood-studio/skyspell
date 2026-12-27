// The tool page's own plumbing, through a real browser, before public/app.js is split into modules
// (docs/page-split-plan.md, "Tests to have first"): the first messages on a socket and what the hello carries; the
// resume token kept for the tab and named by the next socket; the kind of app remembered across a reload and taken
// from ?target=; a text file added while the socket is down, or refused because the server let the connection go,
// sent when the connection is back (on the new connection, or on the pong of the one that looked open); and the
// page's half of Stop everything, in order.
// Skipped unless PLAYWRIGHT_CORE points at a playwright-core install. SKYSPELL_BROWSERS picks the browsers (default
// "firefox,chromium").
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadConfig, makeServer } from '../src/server/server.ts'
import { launch } from '../tools/browser-replay.mjs'

const PW = process.env.PLAYWRIGHT_CORE
const BROWSERS = (process.env.SKYSPELL_BROWSERS || 'firefox,chromium').split(',').map(s => s.trim()).filter(Boolean)

async function startServer() {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-page-'))
  fs.writeFileSync(path.join(state, 'config.json'), JSON.stringify({ listen: { host: '127.0.0.2', port: 0 }, state_dir: state, daily_usd: 5, team: { enabled: false }, router: false, conductor: false }))
  const server = makeServer(loadConfig(path.join(state, 'config.json')))
  await new Promise(r => server.listen(0, '127.0.0.2', r))
  return { server, url: `http://127.0.0.2:${server.address().port}/` }
}
// a page whose sockets are watched: every socket's address, and the JSON messages it sent and got, in order
function watch(page) {
  const socks = []
  page.on('websocket', ws => {
    const s = { url: ws.url(), sent: [], got: [] }
    socks.push(s)
    const parse = f => { try { return typeof f.payload === 'string' ? JSON.parse(f.payload) : null } catch { return null } }
    ws.on('framesent', f => { const m = parse(f); if (m) s.sent.push(Object.defineProperty(m, 'at', { value: Date.now() })) })
    ws.on('framereceived', f => { const m = parse(f); if (m) s.got.push(m) })
  })
  return socks
}
const connectedPage = page => page.waitForFunction(() => window.skyspell && document.getElementById('newBtn').getAttribute('aria-disabled') === 'false', null, { timeout: 30000 })
const until = async (fn, what, ms = 10000) => { const end = Date.now() + ms; while (!(await fn())) { if (Date.now() > end) throw new Error(`timed out: ${what}`); await new Promise(r => setTimeout(r, 50)) } }

for (const name of BROWSERS) {
  test(`${name}: the page's socket, its first messages, the resume token, the kind of app, uploads that wait, Stop everything`, { skip: !PW && 'PLAYWRIGHT_CORE is not set', timeout: 300000 }, async t => {
    const S = await startServer()
    const browser = await launch(name)
    try {
      await t.test('the first two messages on a socket are hello, then viewport; the hello names the kind chosen and the kept draft', async () => {
        const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } })
        const page = await ctx.newPage()
        const socks = watch(page)
        try {
          await page.goto(`${S.url}?mode=code&target=react`)
          await page.frameLocator('#canvas iframe').locator('#root .app').first().waitFor({ timeout: 30000 })
          await connectedPage(page)
          await until(() => socks[0]?.sent.length >= 2, 'two messages sent')
          const [hello, viewport] = socks[0].sent
          assert.equal(hello.type, 'hello')
          assert.equal(hello.target, 'react')
          assert.equal(hello.source, null, 'nothing kept yet in a new browser')
          assert.equal(hello.voice, null, 'Talk is off')
          assert.deepEqual(viewport, { type: 'viewport', mode: 'full' })
          // the app the server sent is kept for this kind, and the next socket's hello carries it
          const draft = await page.evaluate(() => localStorage.getItem('skyspell-code-draft'))
          assert.ok(draft && draft.length > 20, 'a draft is kept')
          await page.reload()
          await connectedPage(page)
          await until(() => socks[1]?.sent.length >= 2, 'two messages sent after the reload')
          assert.deepEqual(socks[1].sent.slice(0, 2).map(m => m.type), ['hello', 'viewport'])
          assert.equal(socks[1].sent[0].source, draft)
          // at phone size the viewport says so
          await page.evaluate(() => window.skyspell.setPhone(true))
          await page.reload()
          await connectedPage(page)
          await until(() => socks[2]?.sent.length >= 2, 'two messages sent at phone size')
          assert.deepEqual(socks[2].sent.slice(0, 2).map(m => m.type), ['hello', 'viewport'])
          assert.deepEqual(socks[2].sent[1], { type: 'viewport', mode: 'phone', w: 390, h: 844 })
        } finally { await ctx.close() }
      })

      await t.test('the resume token is kept for the tab and named by the next socket, so a reload gets the same connection back', async () => {
        const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } })
        const page = await ctx.newPage()
        const socks = watch(page)
        try {
          await page.goto(`${S.url}?mode=code&target=react`)
          await connectedPage(page)
          // (the conn on whichever socket got it: a page may open a second socket before its first is answered)
          const connOn = from => socks.slice(from).find(s => s.got.some(m => m.type === 'conn'))
          await until(() => connOn(0), 'conn')
          const s0 = connOn(0), first = s0.got.find(m => m.type === 'conn')
          assert.ok(first.resume, 'the server gave a token')
          assert.equal(first.resumed, false)
          assert.ok(!new URL(s0.url).searchParams.has('r'), 'a new tab names no token')
          assert.equal(await page.evaluate(() => sessionStorage.getItem('skyspell-resume')), first.resume)
          const before = socks.length
          await page.reload()
          await connectedPage(page)
          await until(() => connOn(before), 'conn after the reload')
          const s1 = connOn(before)
          assert.equal(new URL(s1.url).searchParams.get('r'), first.resume)
          const again = s1.got.find(m => m.type === 'conn')
          assert.equal(again.resumed, true)
          assert.equal(again.id, first.id, 'the same connection')
        } finally { await ctx.close() }
      })

      await t.test('the kind of app is remembered across a reload, and ?target= in the address wins over it', async () => {
        const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } })
        const page = await ctx.newPage()
        const socks = watch(page)
        try {
          await page.goto(S.url)
          await connectedPage(page)
          assert.equal(await page.inputValue('#targetSel'), 'react', 'the server default in a new browser')
          await page.selectOption('#targetSel', 'alpine')
          assert.equal(await page.evaluate(() => localStorage.getItem('skyspell-target')), 'alpine')
          await page.reload()
          await connectedPage(page)
          assert.equal(await page.inputValue('#targetSel'), 'alpine')
          await until(() => socks[1]?.sent.length >= 1, 'hello after the reload')
          assert.equal(socks[1].sent[0].target, 'alpine')
          await page.goto(`${S.url}?target=preact`)
          await connectedPage(page)
          assert.equal(await page.inputValue('#targetSel'), 'preact')
          await until(() => socks[2]?.sent.length >= 1, 'hello with ?target=')
          assert.equal(socks[2].sent[0].target, 'preact')
          // (an unknown kind in the address: the server's default, not the one remembered)
          await page.evaluate(() => localStorage.setItem('skyspell-target', 'hotwire'))
          await page.goto(`${S.url}?target=nonsense`)
          await connectedPage(page)
          assert.equal(await page.inputValue('#targetSel'), 'react')
        } finally { await ctx.close() }
      })

      await t.test('a text file added while the socket is down waits and goes on the new connection; one refused with 404 goes once more on the pong', async () => {
        const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } })
        const page = await ctx.newPage()
        const socks = watch(page)
        const errors = []
        page.on('pageerror', e => errors.push(e.message))
        try {
          await page.goto(`${S.url}?mode=code&target=react`)
          await connectedPage(page)
          // the socket drops and a file is picked at once: it waits, the page reconnects by itself, the file goes as
          // soon as the new connection is there (not on a later ping's pong)
          const posted = []
          page.on('request', r => { if (r.method() === 'POST' && /\/api\/file\?/.test(r.url())) posted.push(Date.now()) })
          // (the network is off while the file is picked, so the page cannot reconnect first, however slow the pick)
          await ctx.setOffline(true)
          await page.evaluate(() => window.skyspell.dropSocket())
          await page.setInputFiles('#addFile', { name: 'scores.csv', mimeType: 'text/csv', buffer: Buffer.from('name,score\nAda,3\nGrace,5\n') })
          assert.match(await page.textContent('#shotNote'), /Waiting for the connection to send scores\.csv/)
          await ctx.setOffline(false)
          await page.waitForFunction(() => window.skyFiles?.some(f => f.name === 'scores.csv'), null, { timeout: 15000 })
          assert.equal(await page.locator('#notice').isVisible(), false, await page.textContent('#notice'))
          assert.ok(socks.length >= 2, 'a new socket')
          const ping = socks.at(-1).sent.find(m => m.type === 'ping')
          assert.ok(posted.length === 1 && (!ping || posted[0] <= ping.at), 'sent on conn, before any ping of the new socket')
          // the server let the connection go before the page saw it: refused with 404 once, then sent again after the
          // pong of the socket that looked open (no new socket)
          const before = socks.length
          let posts = 0
          await page.route('**/api/file?c=*', route => {
            if (route.request().method() !== 'POST' || posts++) return route.continue()
            return route.fulfill({ status: 404, contentType: 'application/json', body: JSON.stringify({ error: 'This page is not connected to the server. Reload it and try again.' }) })
          })
          await page.setInputFiles('#addFile', { name: 'more.json', mimeType: 'application/json', buffer: Buffer.from('{"a":1}') })
          await page.waitForFunction(() => window.skyFiles?.some(f => f.name === 'more.json'), null, { timeout: 15000 })
          assert.equal(posts, 2, 'refused once, then sent again')
          assert.equal(socks.length, before, 'sent on the pong, on the same socket')
          assert.ok(socks.at(-1).sent.some(m => m.type === 'ping') && socks.at(-1).got.some(m => m.type === 'pong'))
          assert.equal(await page.locator('#notice').isVisible(), false, await page.textContent('#notice'))
          assert.deepEqual(errors, [])
        } finally { await ctx.close() }
      })

      await t.test('Stop everything on the page: the server is told, then Talk is off, then the event Show the problem listens for, then the status line; the work row is cleared on stopped', async () => {
        const ctx = await browser.newContext({ viewport: { width: 1200, height: 900 } })
        const page = await ctx.newPage()
        const socks = watch(page)
        try {
          await page.goto(`${S.url}?mode=code&target=react`)
          await connectedPage(page)
          // work showing, and a session on (a scripted replay: Talk shows it as running)
          await page.evaluate(() => {
            window.skyspell.showActivity({ type: 'activity', op: 'start', id: 'x1', kind: 'builder', label: 'build: a board' })
            window.skyShowTeam({ type: 'team', state: 'running', id: 't1', title: 'a job', status: 'working', agents: 1, started_at: Date.now() })
          })
          assert.equal(await page.textContent('#workState'), 'Working')
          const seen = await page.evaluate(() => {
            window.skyspell.replay('todo')
            const before = document.getElementById('voiceBtn').dataset.state
            let atEvent = null, atSend = null
            const was = WebSocket.prototype.send
            WebSocket.prototype.send = function (d) { if (typeof d === 'string' && d.includes('"stopall"')) atSend = document.getElementById('voiceBtn').dataset.state; return was.call(this, d) }
            window.addEventListener('skyspell-stopall', () => { atEvent = { talk: document.getElementById('voiceBtn').dataset.state, status: document.getElementById('status').textContent } }, { once: true })
            // (every text the status line takes from here: the replay's own end may be said after "Stopped everything")
            window.skyStatusSeen = []
            new MutationObserver(() => window.skyStatusSeen.push(document.getElementById('status').textContent)).observe(document.getElementById('status'), { childList: true, characterData: true, subtree: true })
            document.getElementById('stopAllBtn').click()
            WebSocket.prototype.send = was
            return { before, atSend, atEvent, after: document.getElementById('voiceBtn').dataset.state, status: document.getElementById('status').textContent }
          })
          assert.equal(seen.before, 'replay')
          assert.equal(seen.atSend, 'replay', 'the server is told first, with Talk still on')
          assert.ok(seen.atEvent, 'the event was sent')
          assert.equal(seen.atEvent.talk, 'off', 'Talk was off before the event')
          assert.notEqual(seen.atEvent.status, 'Stopping everything...', 'the status line comes after the event')
          assert.equal(seen.after, 'off')
          assert.equal(seen.status, 'Stopping everything...')
          await until(() => socks.at(-1).sent.some(m => m.type === 'stopall'), 'stopall sent')
          const sent = socks.at(-1).sent.map(m => m.type)
          assert.ok(sent.lastIndexOf('start') < sent.indexOf('stopall'), sent.join(','))
          await page.waitForFunction(() => window.skyStopped, null, { timeout: 10000 })
          assert.equal(await page.textContent('#workState'), 'Idle')
          assert.equal(await page.getAttribute('#activity', 'aria-label'), 'Nothing working')
          assert.equal(await page.locator('#teamSq').isHidden(), true)
          // (the status line said so on stopped; a scripted replay's own end, which the server sends after stopped, may
          // follow it, at a pace that differs by browser)
          await page.waitForFunction(() => window.skyStatusSeen.some(t => /^Stopped everything/.test(t)), null, { timeout: 5000 })
        } finally { await ctx.close() }
      })
    } finally { await browser.close(); S.server.closeAllConnections?.(); S.server.close() }
  })
}
