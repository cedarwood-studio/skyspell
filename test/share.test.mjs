// Share through the real server and a stand-in page: the owner's press publishes the app on screen (as Download packs
// it) to the shared-pages Worker with the secret; the same version gets the same link, a changed one a new link;
// Unshare takes it down; with no share config there is nothing to press; the secret never reaches the page or the log.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { sandboxAvailable } from '../src/share/bundle.ts'
import path from 'node:path'
import { fakeHost } from './fake-host.mjs'
import { start, page } from './fake-page.mjs'
import { fakeShare } from './fake-share.mjs'
import { shareConfig, offsite, siteLists, Shares } from '../src/share/share.ts'
import { EDIT_NAMES } from '../src/live/hub.ts'

const APP = n => `import React, { useState } from 'react'\nexport default function App() {\n  const [n, setN] = useState(${n})\n  return <div className="app"><button onClick={() => setN(n + 1)}>{n}</button></div>\n}\n`

async function setup(shareExtra = {}, opts = {}) {
  const host = await fakeHost(() => ({ text: 'NONE: not used' }))
  const W = await fakeShare()
  const S = await start(host, { share: { endpoint: W.endpoint, report_link: 'mailto:report@example.org', secret: W.secret, ...shareExtra } }, null, opts)
  const lines = []
  const was = console.log
  console.log = (...a) => { lines.push(a.join(' ')); was(...a) }
  const done = () => { console.log = was; S.server.closeAllConnections(); S.server.close(); W.close(); host.close() }
  return { host, W, S, lines, done }
}

test('share: publishes the app on screen with the secret; the same version gets the same link; a new version a new one', async () => {
  const { W, S, lines, done } = await setup()
  try {
    const status = await (await fetch(`${S.base}/api/status`, { headers: S.h })).json()
    assert.equal(status.share, true)
    assert.doesNotMatch(JSON.stringify(status), new RegExp(W.secret))
    const P = await page(S, { source: APP(0) })
    P.ws.send(JSON.stringify({ type: 'share' }))
    const a = await P.wait(m => m.type === 'share.done')
    assert.match(a.url, new RegExp(`^${W.base}/s/[A-Za-z0-9_-]{22}$`))
    assert.equal(a.again, false)
    assert.equal(W.seen.at(-1).method, 'POST')
    assert.equal(W.seen.at(-1).auth, `Bearer ${W.secret}`)
    // what was published is what Download hands over
    P.ws.send(JSON.stringify({ type: 'download' }))
    const dl = await P.wait(m => m.type === 'download')
    const stored = JSON.parse(W.env.PAGES.m.get(a.id))
    assert.equal(stored.html, dl.files.find(f => f.name === 'app.html').text)
    assert.equal(stored.bar_text, 'Made with Skyspell. Apps by incantation.')
    assert.equal(stored.make_link, '', 'no Make your own button unless the user sets one')
    assert.deepEqual(stored.connect, [])
    assert.equal(stored.bar_link, '')
    assert.equal(stored.report_link, 'mailto:report@example.org')
    assert.deepEqual(stored.assets, {})
    // the same version again: the same link, nothing sent
    const posts = W.seen.length
    P.got.length = 0
    P.ws.send(JSON.stringify({ type: 'share' }))
    const b = await P.wait(m => m.type === 'share.done')
    assert.equal(b.url, a.url); assert.equal(b.again, true)
    assert.equal(W.seen.length, posts)
    // a changed app: a new link; both are listed, newest first
    const P2 = await page(S, { source: APP(5) })
    P2.ws.send(JSON.stringify({ type: 'share' }))
    const c = await P2.wait(m => m.type === 'share.done')
    assert.notEqual(c.url, a.url)
    assert.deepEqual(c.items.map(s => s.url), [c.url, a.url])
    // the page opens for anyone
    const r = await fetch(a.url)
    assert.equal(r.status, 200)
    // the secret is not in anything the page got, the log, or the list kept on disk
    for (const m of [...P.got, ...P2.got]) assert.doesNotMatch(JSON.stringify(m), new RegExp(W.secret))
    assert.doesNotMatch(lines.join('\n'), new RegExp(W.secret))
    const kept = fs.readFileSync(path.join(S.state, 'shares.json'), 'utf8')
    assert.doesNotMatch(kept, new RegExp(W.secret))
    if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(S.state, 'shares.json')).mode & 0o777, 0o600)
    P.ws.close(); P2.ws.close()
  } finally { done() }
})

test('unshare: deleted on the host, gone from the list; the link says the page was removed; sharing again makes a new link', async () => {
  const { W, S, done } = await setup({ bar_text: 'Made by talking.', bar_link: 'https://example.org/', report_link: 'mailto:report@example.org' })
  try {
    const P = await page(S, { source: APP(1) })
    P.ws.send(JSON.stringify({ type: 'share' }))
    const a = await P.wait(m => m.type === 'share.done')
    assert.equal(JSON.parse(W.env.PAGES.m.get(a.id)).report_link, 'mailto:report@example.org')
    P.ws.send(JSON.stringify({ type: 'unshare', id: a.id }))
    const l = await P.wait(m => m.type === 'share.list' && m.removed)
    assert.equal(l.removed, a.id)
    assert.deepEqual(l.items, [])
    assert.equal(W.seen.at(-1).method, 'DELETE'); assert.equal(W.seen.at(-1).auth, `Bearer ${W.secret}`)
    const r = await fetch(a.url)
    assert.equal(r.status, 404)
    assert.equal(await r.text(), 'This page was removed.\n')
    P.got.length = 0
    P.ws.send(JSON.stringify({ type: 'share' }))
    const b = await P.wait(m => m.type === 'share.done')
    assert.notEqual(b.id, a.id); assert.equal(b.again, false)
    // an id that is not ours is refused without a call to the host
    const n = W.seen.length
    P.ws.send(JSON.stringify({ type: 'unshare', id: 'x'.repeat(22) }))
    assert.match((await P.wait(m => m.type === 'share.error')).text, /no such shared link/)
    assert.equal(W.seen.length, n)
    P.ws.close()
  } finally { done() }
})

test('share after the page comes back: the same app, the same link', async () => {
  const { S, done } = await setup()
  try {
    const P = await page(S, { source: APP(2) })
    P.ws.send(JSON.stringify({ type: 'share' }))
    const a = await P.wait(m => m.type === 'share.done')
    P.ws.terminate()
    await new Promise(r => setTimeout(r, 100))
    const back = await page(S, { resume: P.resume })
    assert.equal(back.resumed, true)
    back.ws.send(JSON.stringify({ type: 'share.list' }))
    assert.deepEqual((await back.wait(m => m.type === 'share.list')).items.map(s => s.id), [a.id])
    back.ws.send(JSON.stringify({ type: 'share' }))
    const b = await back.wait(m => m.type === 'share.done')
    assert.equal(b.url, a.url)
    back.ws.close()
  } finally { done() }
})

test('a host that refuses or is away: said on the page, nothing listed', async () => {
  const host = await fakeHost(() => ({ text: 'NONE: not used' }))
  const W = await fakeShare()
  const S = await start(host, { share: { endpoint: W.endpoint, report_link: 'mailto:report@example.org', secret: 'y'.repeat(40) } })
  try {
    const P = await page(S, { source: APP(3) })
    P.ws.send(JSON.stringify({ type: 'share' }))
    assert.match((await P.wait(m => m.type === 'share.error')).text, /refused the secret/)
    W.close()
    P.got.length = 0
    P.ws.send(JSON.stringify({ type: 'share' }))
    assert.match((await P.wait(m => m.type === 'share.error')).text, /could not be reached/)
    P.ws.send(JSON.stringify({ type: 'share.list' }))
    assert.deepEqual((await P.wait(m => m.type === 'share.list')).items, [])
    P.ws.close()
  } finally { S.server.closeAllConnections(); S.server.close(); host.close() }
})

test('no share config: no button, and a share message publishes nothing', async () => {
  const host = await fakeHost(() => ({ text: 'NONE: not used' }))
  const S = await start(host)
  try {
    assert.equal((await (await fetch(`${S.base}/api/status`, { headers: S.h })).json()).share, false)
    const P = await page(S, { source: APP(4) })
    P.ws.send(JSON.stringify({ type: 'share' }))
    assert.match((await P.wait(m => m.type === 'share.error')).text, /not set up/)
    P.ws.close()
  } finally { S.server.closeAllConnections(); S.server.close(); host.close() }
})

test('no model can share: there is no share tool, and a call by that name is not one', async () => {
  assert.ok(!EDIT_NAMES.has?.('share') && ![...(EDIT_NAMES || [])].includes('share'))
  const { W, S, done } = await setup()
  try {
    const P = await page(S, { source: APP(6) })
    for (const name of ['share', 'publish', 'unshare']) P.ws.send(JSON.stringify({ type: 'call', name, args: {} }))
    await new Promise(r => setTimeout(r, 300))
    assert.equal(W.seen.length, 0)
    P.ws.close()
  } finally { done() }
  const voice = fs.readFileSync(new URL('../src/live/voice.ts', import.meta.url), 'utf8') + fs.readFileSync(new URL('../src/live/hub.ts', import.meta.url), 'utf8')
  assert.doesNotMatch(voice, /\bshare\b/i)
})

test('share config: off without both keys; the endpoint must be https (loopback aside); a short secret is refused', () => {
  assert.equal(shareConfig(undefined), null)
  assert.equal(shareConfig({ endpoint: 'https://x.example' }), null)
  assert.equal(shareConfig({ secret: 'z'.repeat(40) }), null)
  assert.throws(() => shareConfig({ endpoint: 'http://x.example', secret: 'z'.repeat(40) }), /https/)
  assert.throws(() => shareConfig({ endpoint: 'https://x.example', secret: 'short', report_link: 'mailto:r@example.org' }), /32/)
  // the Report address is the user's own: sharing is refused without one, and nothing defaults to a site of the project's
  for (const report_link of [undefined, '', 'http://plain.example', 'javascript:alert(1)', 'mailto:']) assert.throws(() => shareConfig({ endpoint: 'https://x.example', secret: 'z'.repeat(40), report_link }), /report_link is required/, String(report_link))
  const R = { report_link: 'mailto:r@example.org' }
  assert.deepEqual(shareConfig({ endpoint: 'https://x.example/', secret: 'z'.repeat(40), ...R }), { endpoint: 'https://x.example', secret: 'z'.repeat(40), bar_text: 'Made with Skyspell. Apps by incantation.', bar_link: '', report_link: 'mailto:r@example.org', make_link: '' })
  assert.equal(shareConfig({ endpoint: 'https://x.example', secret: 'z'.repeat(40), ...R, make_link: 'https://make.example.org/' }).make_link, 'https://make.example.org/')
  assert.equal(shareConfig({ endpoint: 'https://x.example', secret: 'z'.repeat(40), ...R, bar_text: '' }).bar_text, '')
})

test('the sites an app calls are told apart from the ones that cannot work: calls to confirm; pictures, styles and fonts that will not load; links not at all', () => {
  const src = `<img src="https://images.unsplash.com/p"><img src="https://upload.wikimedia.org/x.jpg">
    import L from 'https://esm.sh/leaflet@1.9.4'; <script src="https://unpkg.com/a@1"></script> <link href="https://cdn.jsdelivr.net/b@1/c.css">
    <svg xmlns="http://www.w3.org/2000/svg"></svg> // a comment
    fetch('https://api.open-meteo.com/v1/forecast'); <img src="//Pics.Example.org/a.png"> url(https://fonts.googleapis.com/css2?family=Inter)
    <a href="https://en.wikipedia.org/wiki/X"> <a href={'https://link.example.org/y'}>
    const U = 'https://geocoding-api.open-meteo.com/v1/search'; fetch("https://x.internal/api"); fetch('http://localhost:3000/x')`
  assert.deepEqual(siteLists(src), { reach: ['api.open-meteo.com', 'geocoding-api.open-meteo.com'], off: ['fonts.googleapis.com', 'pics.example.org', 'x.internal'] })
  assert.deepEqual(siteLists(APP(1)), { reach: [], off: [] })
  assert.deepEqual(offsite(src), ['api.open-meteo.com', 'fonts.googleapis.com', 'geocoding-api.open-meteo.com', 'pics.example.org', 'x.internal'])
  // a host named once as a call and once as a link is a call (it is asked about); never more than eight, never a name that is not allowed
  assert.deepEqual(siteLists(`fetch('https://a.example.com/x'); <a href="https://a.example.com/y">`).reach, ['a.example.com'])
  assert.equal(siteLists(Array.from({ length: 12 }, (_, i) => `fetch('https://s${i}.example.com/x')`).join('\n')).reach.length, 8)
})

test('share with sites: the press answers with the list and publishes nothing; only the press that confirms it publishes, and only the list as the app has it now', async () => {
  const { W, S, done } = await setup()
  try {
    const CALLS = APP(3).replace('<div className="app">', `<div className="app" data-x={String(fetch('https://api.open-meteo.com/v1/forecast?x=1'))}><img src="https://pics.example.org/cat.jpg" />`)
    const P = await page(S, { source: CALLS })
    const posts = () => W.seen.filter(x => x.method === 'POST').length
    P.ws.send(JSON.stringify({ type: 'share' }))
    const ask = await P.wait(m => m.type === 'share.confirm')
    assert.deepEqual(ask.reach, ['api.open-meteo.com']); assert.deepEqual(ask.off, ['pics.example.org']); assert.equal(ask.changed, false)
    assert.equal(posts(), 0, 'nothing was published by the first press')
    assert.equal(W.env.PAGES.m.size, 0)
    // a confirm of another list (the page's copy is stale, or someone is guessing) is not a confirm: it is asked again
    P.got.length = 0
    P.ws.send(JSON.stringify({ type: 'share', confirm: ['api.open-meteo.com', 'evil.example.com'] }))
    assert.equal((await P.wait(m => m.type === 'share.confirm')).changed, true)
    P.ws.send(JSON.stringify({ type: 'share', confirm: [] }))
    await P.wait(m => m.type === 'share.confirm')
    assert.equal(posts(), 0)
    P.got.length = 0
    P.ws.send(JSON.stringify({ type: 'share', confirm: ['api.open-meteo.com'] }))
    const done1 = await P.wait(m => m.type === 'share.done')
    assert.deepEqual(done1.reach, ['api.open-meteo.com'])
    assert.deepEqual(JSON.parse(W.env.PAGES.m.get(done1.id)).connect, ['https://api.open-meteo.com'])
    // the same app and list again: the same link, and no new allowance to ask about
    P.got.length = 0
    P.ws.send(JSON.stringify({ type: 'share' }))
    const again = await P.wait(m => m.type === 'share.done')
    assert.equal(again.again, true); assert.equal(again.url, done1.url)
    // the app changes to call another site: the list is shown again, and the old link is not handed back
    const P2 = await page(S, { source: CALLS.replace('api.open-meteo.com', 'api.other.example.org') })
    P2.ws.send(JSON.stringify({ type: 'share' }))
    assert.deepEqual((await P2.wait(m => m.type === 'share.confirm')).reach, ['api.other.example.org'])
    // an app that changed in other ways, its sites the same: still a new page (the page is the app), asked about again
    const P3 = await page(S, { source: CALLS.replace('useState(3)', 'useState(4)') })
    P3.ws.send(JSON.stringify({ type: 'share' }))
    await P3.wait(m => m.type === 'share.confirm')
    // a shared page of the earlier rules (no list, no rules mark) is not handed back for the same app: it is shared again under these
    const old = new Shares({ share: shareConfig({ endpoint: W.endpoint, report_link: 'mailto:report@example.org', secret: W.secret }), state_dir: S.state }, {})
    assert.notEqual(old.key('<p>x</p>', []), (await import('node:crypto')).createHash('sha256').update('<p>x</p>').digest('hex'))
    P.ws.close(); P2.ws.close(); P3.ws.close()
  } finally { done() }
})

test('the Worker refuses a list the tool would not send, and the tool refuses before it sends', async () => {
  const W = await fakeShare()
  try {
    const state = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'skyspell-sh-'))
    const sh = new Shares({ share: shareConfig({ endpoint: W.endpoint, report_link: 'mailto:report@example.org', secret: W.secret }), state_dir: state })
    await assert.rejects(sh.publish({ html: '<p>x</p>', connect: ['x.internal'] }), /not allowed/)
    await assert.rejects(sh.publish({ html: '<p>x</p>', connect: ['*.example.com'] }), /not an https site name/)
    assert.equal(W.seen.length, 0)
    const ok = await sh.publish({ html: '<p>x</p>', connect: ['api.open-meteo.com'] })
    assert.deepEqual(ok.connect, ['api.open-meteo.com'])
    assert.deepEqual(sh.connectOf(ok.id), ['https://api.open-meteo.com'])
    assert.deepEqual(sh.connectOf('nope'), [])
  } finally { W.close() }
})

test('a new address for the same Worker (its own domain): links made at the old one stay listed, keep working, and Unshare takes them down through the new one', async () => {
  const W = await fakeShare()
  const host = await fakeHost(() => ({ text: 'NONE: not used' }))
  // the same Worker answers at two addresses: 127.0.0.1 (the old one) and localhost (the new one)
  const port = new URL(W.base).port
  const oldEnd = `http://127.0.0.1:${port}`, newEnd = `http://localhost:${port}`
  const S1 = await start(host, { share: { endpoint: oldEnd, report_link: 'mailto:report@example.org', secret: W.secret } })
  try {
    const P = await page(S1, { source: APP(1) })
    P.ws.send(JSON.stringify({ type: 'share' }))
    const a = await P.wait(m => m.type === 'share.done')
    assert.ok(a.url.startsWith(`${oldEnd}/s/`))
    P.ws.close(); S1.server.closeAllConnections(); S1.server.close()
    // the config moves to the new address, naming the old one
    const S2 = await start(host, { share: { endpoint: newEnd, report_link: 'mailto:report@example.org', secret: W.secret, previous: [`${oldEnd}/`] } }, S1.state)
    try {
      const P2 = await page(S2, { source: APP(2) })
      P2.ws.send(JSON.stringify({ type: 'share.list' }))
      assert.deepEqual((await P2.wait(m => m.type === 'share.list')).items.map(i => i.url), [a.url])
      // a new share: at the new address
      P2.ws.send(JSON.stringify({ type: 'share' }))
      const b = await P2.wait(m => m.type === 'share.done')
      assert.ok(b.url.startsWith(`${newEnd}/s/`))
      // the old link still opens, at either address
      assert.equal((await fetch(a.url)).status, 200)
      assert.equal((await fetch(a.url.replace(oldEnd, newEnd))).status, 200)
      // a replay for the old link: put through the new address, and it opens at both
      const S = new Shares({ state_dir: S2.state, share: shareConfig({ endpoint: newEnd, report_link: 'mailto:report@example.org', secret: W.secret, previous: [oldEnd] }) })
      const rp = await S.publishReplay(a.id, { v: 1, parts: ['<p>one</p>'], versions: [[0]], timeline: [{ t: 0, version: 0 }] })
      assert.equal(rp.url, `${newEnd}/r/${a.id}`)
      assert.equal((await fetch(`${oldEnd}/r/${a.id}`)).status, 200)
      assert.equal((await fetch(rp.url)).status, 200)
      assert.match(await (await fetch(a.url)).text(), new RegExp(`href="/r/${a.id}"`))
      // Unshare of the old link goes to the new address and takes it down everywhere
      P2.ws.send(JSON.stringify({ type: 'unshare', id: a.id }))
      await P2.wait(m => m.type === 'share.list' && m.removed === a.id)
      assert.match(W.seen.at(-1).url, new RegExp(`/api/pages/${a.id}$`))
      assert.equal((await fetch(a.url)).status, 404)
      assert.equal((await fetch(`${oldEnd}/r/${a.id}`)).status, 404)
      P2.ws.close()
    } finally { S2.server.closeAllConnections(); S2.server.close() }
  } finally { W.close(); host.close() }
})

test('share.previous: only https or loopback addresses, never the current one', () => {
  const c = shareConfig({ endpoint: 'https://new.example', report_link: 'mailto:report@example.org', secret: 'z'.repeat(40), previous: ['https://old.example/', 'http://plain.example', 'https://new.example', 'https://x.example/path', 7] })
  assert.deepEqual(c.previous, ['https://old.example'])
  assert.equal('previous' in shareConfig({ endpoint: 'https://new.example', report_link: 'mailto:report@example.org', secret: 'z'.repeat(40) }), false)
})

// the app names a library, a stylesheet and a picture on the CDN hosts: they are fetched when the owner presses Share, and the page is
// published with them
const CDN = {
  'https://esm.sh/lib-a@1.0.0': ['application/javascript', 'import b from "/lib-b@2.0.0/es2022/b.mjs"; export default () => b() + 1;'],
  'https://esm.sh/lib-b@2.0.0/es2022/b.mjs': ['application/javascript', 'export default () => 41;'],
  'https://cdn.jsdelivr.net/npm/x@1.0.0/x.css': ['text/css', 'body { color: red }'],
  'https://upload.wikimedia.org/p/a.png': ['image/png', 'PNGBYTES'],
}
const cdnFetch = (log = []) => async url => { log.push(url); const f = CDN[url]; if (!f) return new Response('no', { status: 404 }); const r = new Response(f[1], { headers: { 'content-type': f[0] } }); Object.defineProperty(r, 'url', { value: url }); return r }
const WITH_LIBS = n => APP(n).replace('<div className="app">', '<div className="app"><img src="https://upload.wikimedia.org/p/a.png" />').replace("import React, { useState } from 'react'", "import React, { useState } from 'react'\nimport lib from 'https://esm.sh/lib-a@1.0.0'\nimport 'https://cdn.jsdelivr.net/npm/x@1.0.0/x.css'")

test('share bundles what the app names: fetched once at the press, kept with the page, every address the copy; a link already made is not fetched for again', { skip: !sandboxAvailable() && 'no usable bubblewrap (Linux only)' }, async () => {
  const log = []
  const { W, S, done } = await setup({}, { bundleFetch: cdnFetch(log) })
  try {
    const P = await page(S, { source: WITH_LIBS(0) })
    P.ws.send(JSON.stringify({ type: 'share' }))
    const a = await P.wait(m => m.type === 'share.done')
    assert.ok(log.length >= 3, log.join(' '))
    const stored = JSON.parse(W.env.PAGES.m.get(a.id))
    assert.doesNotMatch(stored.html, /https:\/\/(esm\.sh|cdn\.jsdelivr\.net|unpkg\.com|upload\.wikimedia\.org)/)
    assert.ok(Object.keys(stored.assets).length >= 3, JSON.stringify(stored.assets))
    for (const [name, type] of Object.entries(stored.assets)) assert.ok(W.env.PAGES.m.has(`${a.id}.a.${name}`), `${name} (${type}) is kept`)
    assert.ok(Object.values(stored.assets).includes('image/png'))
    // the same version again: the same link, and nothing fetched
    const n = log.length
    P.got.length = 0; P.ws.send(JSON.stringify({ type: 'share' }))
    assert.equal((await P.wait(m => m.type === 'share.done')).again, true)
    assert.equal(log.length, n)
    P.ws.close()
  } finally { done() }
})

test('share stops, naming it, when something the app names cannot be bundled; nothing is published', async () => {
  const { W, S, done } = await setup({}, { bundleFetch: cdnFetch() })
  try {
    for (const [src, re] of [
      [WITH_LIBS(1).replace('lib-a@1.0.0', 'lib-a'), /https:\/\/esm\.sh\/lib-a is not pinned to a version/],
      [WITH_LIBS(2).replace('/p/a.png', '/p/gone.png'), /gone\.png answered 404/]]) {
      const P = await page(S, { source: src })
      P.ws.send(JSON.stringify({ type: 'share' }))
      const e = await P.wait(m => m.type === 'share.error')
      assert.match(e.text, re)
      assert.match(e.text, /^Not shared: /)
      P.ws.close()
    }
    assert.equal(W.env.PAGES.m.size, 0)
    assert.equal(W.seen.filter(x => x.method === 'POST').length, 0)
  } finally { done() }
})

test('a file the share host cannot take takes the page down again: nothing half-made is left', async () => {
  const W = await fakeShare()
  try {
    const state = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'skyspell-sh-'))
    const real = global.fetch
    let puts = 0
    const sh = new Shares({ share: shareConfig({ endpoint: W.endpoint, report_link: 'mailto:report@example.org', secret: W.secret }), state_dir: state }, { fetchImpl: (u, o) => (o.method === 'PUT' && ++puts === 2 ? Promise.resolve(new Response('x', { status: 500 })) : real(u, o)) })
    await assert.rejects(sh.publish({ html: '<p>x</p>', assets: [{ name: 'a.js', type: 'application/javascript', bytes: Buffer.from('1') }, { name: 'b.js', type: 'application/javascript', bytes: Buffer.from('2') }] }), /answered 500 for b\.js/)
    assert.equal(W.env.PAGES.m.size, 0)
    assert.deepEqual(sh.list(), [])
  } finally { W.close() }
})
