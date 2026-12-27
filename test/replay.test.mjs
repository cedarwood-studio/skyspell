// Replays (src/store/timeline.ts keeps how an app was made; worker/replay-page.mjs checks and plays one; the Worker serves it at
// /r/<id>): what is kept beside a saved app, the draft the owner sees (captions on only for changes a request made, the
// voice's replies off), what is published (only what the owner left in, versions shared once, the size cap), and the
// Worker's routes and headers. Then the whole path through the real server with a stand-in page, model host and Worker:
// typed words lead to a change, the draft lists them, publishing puts the replay beside the link, Unshare takes both.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { sandboxAvailable } from '../src/share/bundle.ts'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { addStep, addReply, readSteps, dropSteps, rebuild, draft, buildReplay, dataFrom, LEAD_MAX } from '../src/store/timeline.ts'
import { checkReplay, replayCsp, replayPage, REPLAY_MAX_BYTES, LIMITS } from '../worker/replay-page.mjs'
import worker, { GUARD } from '../worker/worker.mjs'
import { SavedApps } from '../src/store/saved.ts'
import { memoryKv, fakeShare } from './fake-share.mjs'
import { fakeHost } from './fake-host.mjs'
import { start, page } from './fake-page.mjs'

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-replay-'))
const ID = '2026-12-21T04-00-00-000Z-react'
const LIB = '<script>\n/* a library every version inlines */ window.L = 1\n</script>'
const pack = src => `<!doctype html>\n<html><body><div id="root"></div>\n${LIB}\n<script>\ndocument.getElementById('root').textContent = ${JSON.stringify(src)}\n</script>\n</body></html>\n`

test('kept beside the app: the start, every new version with its words, a version once; replies; removed with the app', () => {
  const dir = tmp()
  assert.equal(addStep(dir, 'not an id', { source: 'x' }), false)
  assert.equal(addStep(dir, ID, { at: 2000, asked: 1000, by: 'build', via: 'typed', instruction: 'make a counter', words: 'make   a counter', typed: true, source: 'v1', before: 'empty' }), true)
  // the same source again is not a version
  assert.equal(addStep(dir, ID, { at: 2500, by: 'quick_edit', source: 'v1' }), false)
  assert.equal(addStep(dir, ID, { at: 4000, asked: 3000, by: 'quick_edit', instruction: 'make it blue', words: 'w'.repeat(LEAD_MAX + 50), source: 'v2' }), true)
  assert.equal(addStep(dir, ID, { at: 5000, by: 'undo', source: 'v1' }), true)
  assert.equal(addReply(dir, ID, 5100, '  Done,   it is back.  '), true)
  const file = path.join(dir, `${ID}.steps`)
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600)
  const raw = fs.readFileSync(file, 'utf8').trim().split('\n').map(l => JSON.parse(l))
  // the start at the time the first change was asked for; each source written once
  assert.deepEqual(raw.map(e => [e.k, e.by, e.at, 'src' in e]), [['v', 'start', 1000, true], ['v', 'build', 2000, true], ['v', 'quick_edit', 4000, true], ['v', 'undo', 5000, false], ['said', undefined, 5100, false]])
  const { versions, said } = readSteps(dir, ID)
  assert.deepEqual(versions.map(v => v.source), ['empty', 'v1', 'v2', 'v1'])
  assert.equal(versions[1].words, 'make a counter')
  assert.equal(versions[1].typed, true)
  assert.equal(versions[2].words.length, LEAD_MAX)
  assert.deepEqual(said, [{ at: 5100, text: 'Done, it is back.' }])
  // with the app: pruned or removed, the steps go too
  dropSteps(dir, ID)
  assert.equal(fs.existsSync(file), false)
  const state = tmp(), apps = new SavedApps(state, { react: {} })
  const ids = Array.from({ length: 101 }, (_, i) => `2026-12-21T04-00-${String(i).padStart(2, '0')}-000Z-react`)
  for (const id of ids) {
    fs.writeFileSync(path.join(apps.dir, `${id}.json`), '{}')
    addStep(apps.dir, id, { at: 1, by: 'build', source: 's', before: 'b' })
  }
  apps.prune()
  assert.equal(fs.existsSync(path.join(apps.dir, `${ids[0]}.steps`)), false)
  assert.equal(fs.existsSync(path.join(apps.dir, `${ids[1]}.steps`)), true)
})

test('an approved or shared app is pinned: pruning past the newest 100 leaves it and its steps', () => {
  const state = tmp(), apps = new SavedApps(state, { react: {} })
  const ids = Array.from({ length: 103 }, (_, i) => `2026-12-21T04-00-${String(i).padStart(2, '0')}-000Z-react`)
  for (const id of ids) {
    fs.writeFileSync(path.join(apps.dir, `${id}.json`), '{}')
    addStep(apps.dir, id, { at: 1, by: 'build', source: 's', before: 'b' })
  }
  apps.pin(ids[0]); apps.pin(ids[1]); apps.pin(ids[0]); apps.pin('approved-2026-12-21T04-00-00-000Z')
  assert.deepEqual([...apps.pinned()].sort(), [ids[0], ids[1]])
  assert.equal(fs.statSync(apps.pinFile).mode & 0o777, 0o600)
  apps.prune()
  for (const i of [0, 1]) { assert.equal(fs.existsSync(path.join(apps.dir, `${ids[i]}.json`)), true); assert.equal(readSteps(apps.dir, ids[i]).versions.length, 2) }
  // the newest 100 others stay; the oldest unpinned (the third) is the one pruned
  assert.equal(fs.existsSync(path.join(apps.dir, `${ids[2]}.json`)), false)
  assert.equal(fs.existsSync(path.join(apps.dir, `${ids[2]}.steps`)), false)
  assert.equal(fs.existsSync(path.join(apps.dir, `${ids[3]}.steps`)), true)
  assert.equal(fs.existsSync(path.join(apps.dir, 'pinned.json')), true)
  assert.equal(apps.entries().some(e => e.id === 'pinned'), false, 'the pin file is not an app')
})

test('the draft: a caption for each change a request made (the words before it, else the request); on only for the user\'s own words; Undo and the start without; replies off', () => {
  const tl = { versions: [
    { at: 1, by: 'start', source: 'a' },
    { at: 2, asked: 1, by: 'build', instruction: 'Build a counter app with a plus button', words: 'make me a counter', typed: false, source: 'b' },
    { at: 3, by: 'quick_edit', instruction: 'Make the button blue', words: '', source: 'c' },
    { at: 4, by: 'undo', instruction: '', source: 'b' },
  ], said: [{ at: 2.5, text: 'Here it is.' }] }
  const d = draft(tl)
  assert.deepEqual(d.items.map(i => [i.by, i.caption, i.on, i.from]), [['start', '', false, ''], ['build', 'make me a counter', true, 'said'], ['quick_edit', 'Make the button blue', false, 'request'], ['undo', '', false, '']])
  assert.deepEqual(d.replies, [{ j: 0, at: 2.5, text: 'Here it is.', on: false }])
})

test('what is published: only what was left in, trimmed; versions and the libraries they share kept once; times from the start', () => {
  const tl = { versions: [
    { at: 10000, asked: 10000, by: 'start', source: 'empty' },
    { at: 30000, asked: 12000, by: 'build', words: 'a counter please', source: 'one' },
    { at: 40000, asked: 35000, by: 'quick_edit', instruction: 'bigger', source: 'two' },
    { at: 50000, by: 'undo', source: 'one' },
    { at: 90000, asked: 80000, by: 'build', words: 'add a reset, Alice said so', source: 'three' },
  ], said: [{ at: 31000, text: 'There you go.' }, { at: 41000, text: 'Bigger now.' }] }
  const sel = { keep: [0, 1, 2, 3, 4], on: [1, 2, 4], captions: { 1: 'a counter please', 2: 'bigger', 4: 'add a reset' }, replies: [0], from: 0, to: 4 }
  const b = buildReplay(tl, sel, pack, { title: 'Counter' })
  assert.equal(b.dropped, 0)
  const r = b.replay
  assert.equal(r.v, 1); assert.equal(r.title, 'Counter')
  // four different versions (one came back), the library once
  assert.equal(r.versions.length, 4)
  assert.equal(r.parts.filter(p => p.includes('a library every version inlines')).length, 1)
  assert.deepEqual(r.timeline, [{ t: 0, version: 0 }, { t: 20000, version: 1 }, { t: 30000, version: 2 }, { t: 40000, version: 1 }, { t: 80000, version: 3 }])
  // the captions at the time they were asked, as edited (Alice gone), and the one reply chosen
  assert.deepEqual(r.captions, [{ t: 2000, text: 'a counter please', who: 'user' }, { t: 21000, text: 'There you go.', who: 'assistant' }, { t: 25000, text: 'bigger', who: 'user' }, { t: 70000, text: 'add a reset', who: 'user' }])
  assert.doesNotMatch(JSON.stringify(r), /Alice|Bigger now/)
  // each version is its parts joined
  assert.equal(r.versions[3].map(i => r.parts[i]).join(''), pack('three'))
  assert.ok(checkReplay(r).replay)
  // trimmed: from version 2 to 3, without 2's caption; it starts when version 2 was asked for (its caption first)
  const t = buildReplay(tl, { ...sel, from: 1, to: 2, on: [1] }, pack).replay
  assert.deepEqual(t.timeline.map(s => s.t), [18000, 28000])
  assert.equal(t.captions[0].t, 0)
  assert.deepEqual(t.captions.map(c => c.text), ['a counter please', 'There you go.'])
  assert.equal(buildReplay(tl, { ...sel, keep: [] }, pack).error, 'Keep at least one version.')
  // an empty caption is no caption
  assert.equal(buildReplay(tl, { ...sel, captions: { 1: '   ' }, on: [1], replies: [] }, pack).replay.captions.length, 0)
})

test('the size cap: versions are left out from the middle until it fits, never the first or last, and the owner is told how many', () => {
  const versions = Array.from({ length: 12 }, (_, i) => ({ at: i * 1000, by: i ? 'build' : 'start', source: `v${i}` + 'x'.repeat(20000) }))
  const tl = { versions, said: [] }
  const all = buildReplay(tl, { keep: versions.map((_, i) => i), on: [] }, pack)
  assert.equal(all.dropped, 0)
  const b = buildReplay(tl, { keep: versions.map((_, i) => i), on: [] }, pack, { maxBytes: Math.floor(all.bytes / 2) })
  assert.ok(b.dropped > 0 && b.bytes <= Math.floor(all.bytes / 2), JSON.stringify({ dropped: b.dropped, bytes: b.bytes }))
  assert.equal(b.replay.timeline[0].t, 0)
  assert.equal(b.replay.timeline.at(-1).t, 11000)
  assert.equal(b.versions + b.dropped, 12)
  assert.match(buildReplay(tl, { keep: [0, 11], on: [] }, pack, { maxBytes: 1000 }).error, /over/)
})

test('an app saved before steps were kept: its Undo steps and requests, with times and words from a transcript where one has them', () => {
  const sessions = tmp()
  const lines = [{ t: 0, kind: 'start' }, { t: 1000, kind: 'heard', text: 'could you make a timer' }, { t: 1500, kind: 'call', name: 'build', args: { instruction: 'Build a timer' } }, { t: 9000, kind: 'call', name: 'quick_edit', args: { instruction: 'Red digits' } }]
  fs.writeFileSync(path.join(sessions, '2026-12-20T10-00-00-000Z-openai.jsonl'), lines.map(l => JSON.stringify(l)).join('\n') + '\n')
  const rec = { source: 'v2', history: ['v0', 'v1'], instructions: ['Build a timer', 'Red digits'], updated: '2026-12-20T10:05:00.000Z' }
  const tl = rebuild(rec, sessions)
  const t0 = Date.parse('2026-12-20T10:00:00.000Z')
  assert.deepEqual(tl.versions.map(v => [v.source, v.at - t0, v.words, v.instruction]), [['v0', 1500 - 10000, '', ''], ['v1', 1500, 'could you make a timer', 'Build a timer'], ['v2', 9000, '', 'Red digits']])
  assert.equal(tl.approx, true)
  assert.deepEqual(draft(tl).items.map(i => i.caption), ['', 'could you make a timer', 'Red digits'])
})

test('checkReplay: the shape the player reads, and nothing else', () => {
  const ok = { v: 1, parts: ['<p>a</p>'], versions: [[0]], timeline: [{ t: 0, version: 0 }], captions: [{ t: 5, text: ' hi\n there ', who: 'x' }], extra: 'dropped', tracks: { audio: [{ t: 0 }] } }
  assert.deepEqual(checkReplay(ok).replay, { v: 1, title: '', parts: ['<p>a</p>'], versions: [[0]], timeline: [{ t: 0, version: 0 }], captions: [{ t: 5, text: 'hi there', who: 'user' }], tracks: {} })
  for (const [bad, why] of [
    [{ ...ok, v: 2 }, /version/], [{ ...ok, parts: [] }, /parts/], [{ ...ok, versions: [[1]] }, /part index/], [{ ...ok, timeline: [{ t: 5, version: 0 }, { t: 1, version: 0 }] }, /order/],
    [{ ...ok, timeline: [{ t: 0, version: 3 }] }, /timeline/], [{ ...ok, captions: [{ t: -1, text: 'x' }] }, /caption/], [{ ...ok, versions: Array(LIMITS.versions + 1).fill([0]) }, /versions/], [null, /object/],
  ]) assert.match(checkReplay(bad).error, why)
  assert.equal(checkReplay({ ...ok, captions: [{ t: 1, text: 'y'.repeat(999) }] }).replay.captions[0].text.length, LIMITS.caption)
})

const SECRET = 's'.repeat(48)
const O = 'https://pages.example'
const call = (E, method, p, { auth = SECRET, body, headers = {} } = {}) => worker.fetch(new Request(O + p, {
  method, headers: { ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
  ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
}), E)
const APP = '<!doctype html><html><body><button id="b">0</button></body></html>'
const REPLAY = { v: 1, title: 'Counter', parts: [APP], versions: [[0]], timeline: [{ t: 0, version: 0 }], captions: [{ t: 0, text: 'make a counter</script><script>alert(1)</script>', who: 'user' }] }

test('the Worker: a replay is put beside a page with the secret, checked, capped; the page links to it; it goes with the page', async () => {
  const E = { SHARE_SECRET: SECRET, PAGES: memoryKv() }
  const { id } = await (await call(E, 'POST', '/api/pages', { body: { html: APP, title: 'Counter', bar_text: 'Made by talking.', bar_link: 'https://make.example/', report_link: 'mailto:r@example.org' } })).json()
  const before = await (await call(E, 'GET', `/s/${id}`, { auth: null })).text()
  assert.doesNotMatch(before, /Watch it being made|\/r\//, 'no replay, no link: the page is as it was')
  const etag0 = (await call(E, 'GET', `/s/${id}`, { auth: null })).headers.get('etag')
  for (const auth of [null, 'wrong']) assert.equal((await call(E, 'PUT', `/api/pages/${id}/replay`, { auth, body: { replay: REPLAY } })).status, 401)
  assert.equal((await call(E, 'PUT', `/api/pages/${'a'.repeat(22)}/replay`, { body: { replay: REPLAY } })).status, 404)
  assert.equal((await call(E, 'PUT', `/api/pages/${id}/replay`, { body: { replay: { ...REPLAY, v: 9 } } })).status, 400)
  assert.equal((await call(E, 'PUT', `/api/pages/${id}/replay`, { body: { replay: { ...REPLAY, parts: ['x'.repeat(REPLAY_MAX_BYTES)] } } })).status, 413)
  assert.equal((await call(E, 'GET', `/r/${id}`, { auth: null })).status, 404, 'no replay yet')
  const put = await call(E, 'PUT', `/api/pages/${id}/replay`, { body: { replay: REPLAY, make_link: 'javascript:alert(1)' } })
  assert.equal(put.status, 200)
  assert.deepEqual(await put.json(), { url: `${O}/r/${id}` })
  // the page: the link, by CSS and markup only; still no script; a new copy (its etag changed)
  const s = await call(E, 'GET', `/s/${id}`, { auth: null })
  const html = await s.text()
  assert.match(html, new RegExp(`<header class="bar"><a class="said" href="https://make\\.example/" target="_blank" rel="noopener noreferrer">Made by talking\\.</a><a class="watch" href="/r/${id}">Watch it being made</a><a class="report"`))
  assert.doesNotMatch(html, /<script|\bon[a-z]+=/i)
  assert.notEqual(s.headers.get('etag'), etag0)
  assert.equal(s.headers.get('content-security-policy'), `default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-src ${O}/f/${id}/; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`)
  // the replay page
  const r = await call(E, 'GET', `/r/${id}`, { auth: null })
  assert.equal(r.status, 200)
  const h = Object.fromEntries(r.headers)
  assert.equal(h['content-security-policy'], replayCsp())
  const csp = Object.fromEntries(h['content-security-policy'].split('; ').map(d => { const [k, ...v] = d.split(' '); return [k, v.join(' ')] }))
  assert.equal(csp.sandbox, 'allow-scripts allow-forms allow-popups')
  assert.equal(csp['connect-src'], "'none'")
  for (const d of ['default-src', 'frame-src', 'child-src', 'worker-src', 'object-src', 'form-action', 'base-uri', 'manifest-src', 'frame-ancestors']) assert.equal(csp[d], "'none'", d)
  assert.equal(csp['script-src'], "'unsafe-inline' 'unsafe-eval' 'self'")
  for (const d of ['img-src', 'media-src']) assert.equal(csp[d], "data: blob: 'self'")
  assert.equal(h['x-frame-options'], 'DENY'); assert.equal(h['cache-control'], 'private, no-cache, no-transform'); assert.equal(h['x-robots-tag'], 'noindex, nofollow, noarchive'); assert.equal(h['referrer-policy'], 'no-referrer')
  assert.equal(h['set-cookie'], undefined)
  const page = await r.text()
  // the data cannot end its element; the bad link is not used; the app's own page is linked; nothing from elsewhere
  assert.equal(page.match(/<\/script>/g).length, 2)
  assert.doesNotMatch(page, /javascript:/)
  assert.match(page, /<a href="https:\/\/make\.example\/" target="_blank" rel="noopener noreferrer">Make your own<\/a>/, 'the bar link when the given one is not https')
  assert.match(page, new RegExp(`<a href="/s/${id}">Open the app</a>`))
  assert.doesNotMatch(page.replace(/https:\/\/make\.example\//g, ''), /https?:\/\/(?!esm\.sh|cdn\.jsdelivr|unpkg|upload\.wikimedia|images\.unsplash|www\.w3\.org)/)
  const data = JSON.parse(/<script type="application\/json" id="replay-data">([\s\S]*?)<\/script>/.exec(page)[1])
  assert.equal(data.guard, GUARD)
  assert.equal(data.replay.captions[0].text, REPLAY.captions[0].text)
  assert.doesNotThrow(() => new Function(/<script>([\s\S]*?)<\/script>\s*<\/body>/.exec(page)[1]), 'the player parses')
  assert.equal((await call(E, 'GET', `/r/${id}`, { auth: null, headers: { 'if-none-match': h.etag } })).status, 304)
  // a replay can be taken down alone; then the page has no link
  assert.equal((await call(E, 'DELETE', `/api/pages/${id}/replay`, { auth: null })).status, 401)
  assert.equal((await call(E, 'DELETE', `/api/pages/${id}/replay`)).status, 204)
  assert.equal((await call(E, 'GET', `/r/${id}`, { auth: null })).status, 404)
  assert.doesNotMatch(await (await call(E, 'GET', `/s/${id}`, { auth: null })).text(), /Watch it being made/)
  // and Unshare takes both
  await call(E, 'PUT', `/api/pages/${id}/replay`, { body: { replay: REPLAY } })
  assert.equal(E.PAGES.m.size, 2)
  assert.equal((await call(E, 'DELETE', `/api/pages/${id}`)).status, 204)
  assert.equal(E.PAGES.m.size, 0)
  const gone = await call(E, 'GET', `/r/${id}`, { auth: null })
  assert.equal(gone.status, 404); assert.equal(await gone.text(), 'This page was removed.\n')
})

test('the replay page builds on its own: the player and the data, the title escaped, no "Make your own" without a link', () => {
  const html = replayPage({ title: 'x', replay: { ...checkReplay(REPLAY).replay, title: 'A <b> & co' } })
  assert.match(html, /<title>A &lt;b&gt; &amp; co: how it was made<\/title>/)
  assert.doesNotMatch(html, /Make your own|Open the app/)
  assert.match(html, /<button id="again" type="button">Watch again<\/button>/)
})

// ---------- the whole path: the real server, a stand-in page, model host and Worker ----------
const app = words => `import React from 'react'\n\nexport default function App() {\n  return <div className="panel"><h1>${words}</h1></div>\n}\n`
const builder = rec => (rec.model === 'fake-instant' ? { text: 'YES' } : { text: `<<<<<<< FILE\n${app(/Request: (.*)$/m.exec(String(rec.user?.at?.(-1)?.text ?? rec.user))?.[1] || 'x')}>>>>>>> FILE\n` })

test('through the server: typed words lead to changes; the draft lists them; only what the owner left is published; Unshare takes the replay too', async () => {
  const host = await fakeHost(builder)
  const W = await fakeShare()
  const S = await start(host, { share: { endpoint: W.endpoint, report_link: 'mailto:report@example.org', secret: W.secret, make_link: 'https://make.example/' } })
  const P = await page(S)
  const results = () => P.got.filter(m => m.type === 'result').length
  const type = async text => { const n = results(); P.ws.send(JSON.stringify({ type: 'typed', text })); await P.wait(() => results() > n, 15000) }
  try {
    await type('make a lemonade stand tracker')
    await type('make the cups yellow')
    // the steps beside the saved app: the start, then each change with the words typed before it
    const id = fs.readdirSync(path.join(S.state, 'saved')).find(f => f.endsWith('.steps')).slice(0, -6)
    const { versions } = readSteps(path.join(S.state, 'saved'), id)
    assert.deepEqual(versions.map(v => [v.by, v.words, v.typed]), [['start', '', false], ['edit', 'make a lemonade stand tracker', true], ['edit', 'make the cups yellow', true]])
    // the draft
    P.ws.send(JSON.stringify({ type: 'replay-draft' }))
    const d = await P.wait(m => m.type === 'replay-draft')
    assert.deepEqual(d.items.map(i => [i.caption, i.on, i.from]), [['', false, ''], ['make a lemonade stand tracker', true, 'typed'], ['make the cups yellow', true, 'typed']])
    // publishing needs a shared link: share, then publish with one caption edited and one off
    P.ws.send(JSON.stringify({ type: 'share' }))
    const shared = await P.wait(m => m.type === 'share.done')
    const sel = { keep: [0, 1, 2], on: [1], captions: { 1: 'a lemonade tracker', 2: 'make the cups yellow' }, from: 0, to: 2 }
    P.ws.send(JSON.stringify({ type: 'replay-preview', sel }))
    const pv = await P.wait(m => m.type === 'replay-preview')
    assert.equal(pv.versions, 3); assert.equal(pv.captions, 1)
    const prev = await fetch(new URL(pv.url, S.base + '/'), { headers: S.h })
    assert.equal(prev.status, 200)
    assert.equal(prev.headers.get('content-security-policy'), replayCsp([], { preview: true }))   // (the owner's preview loads the libraries from their hosts: nothing is bundled until it is published)
    assert.match(await prev.text(), /a lemonade tracker/)
    assert.equal((await fetch(new URL(pv.url.replace(/t=\w+/, 't=nope'), S.base + '/'), { headers: S.h })).status, 404)
    P.ws.send(JSON.stringify({ type: 'replay-publish', id: shared.id, sel }))
    const done = await P.wait(m => m.type === 'replay-published', 15000)
    assert.equal(done.url, `${W.base}/r/${shared.id}`)
    assert.equal(done.items.find(x => x.id === shared.id).replay, done.url)
    const kept = JSON.parse(W.env.PAGES.m.get(`${shared.id}.replay`))
    assert.equal(kept.make_link, 'https://make.example/')
    assert.deepEqual(kept.replay.captions.map(c => c.text), ['a lemonade tracker'])
    assert.ok(!JSON.stringify(kept.replay.captions).includes('make the cups yellow'), 'a caption switched off is not sent')
    assert.equal(kept.replay.versions.length, 3)
    // the session's transcript was never sent: only the two routes were called, with the secret
    assert.deepEqual(W.seen.map(s => `${s.method} ${s.url.replace(shared.id, 'ID')}`), ['POST /api/pages', 'PUT /api/pages/ID/replay'])
    assert.match(await (await fetch(`${W.base}/s/${shared.id}`)).text(), /Watch it being made/)
    // Unshare: the page and the replay
    P.ws.send(JSON.stringify({ type: 'unshare', id: shared.id }))
    await P.wait(m => m.type === 'share.list' && m.removed === shared.id)
    assert.equal(W.env.PAGES.m.size, 0)
    assert.equal((await fetch(`${W.base}/r/${shared.id}`)).status, 404)
  } finally { P.ws.close(); S.server.closeAllConnections(); S.server.close(); host.close(); W.close() }
})

test('through the server: a replay is published with what its versions name bundled, and each version with the sites it used, never more than the page\'s list', { skip: !sandboxAvailable() && 'no usable bubblewrap (Linux only)' }, async () => {
  const lib = 'https://esm.sh/lib-a@1.0.0', pic = 'https://upload.wikimedia.org/p/a.png'
  const build = words => `import React from 'react'\n${/two/.test(words) ? `import lib from '${lib}'\n` : ''}\nexport default function App() {\n  const go = () => fetch('https://api.${/two/.test(words) ? 'two' : 'one'}.example.org/x')\n  return <div className="panel"><h1>${words}</h1>${/two/.test(words) ? `<img src="${pic}" />` : ''}</div>\n}\n`
  const host = await fakeHost(rec => (rec.model === 'fake-instant' ? { text: 'YES' } : { text: `<<<<<<< FILE\n${build(/Request: (.*)$/m.exec(String(rec.user?.at?.(-1)?.text ?? rec.user))?.[1] || 'x')}>>>>>>> FILE\n` }))
  const W = await fakeShare()
  const CDN = { [lib]: ['application/javascript', 'export default () => 1;'], [pic]: ['image/png', 'PNG'] }
  const bundleFetch = async u => { const f = CDN[u]; if (!f) return new Response('no', { status: 404 }); const r = new Response(f[1], { headers: { 'content-type': f[0] } }); Object.defineProperty(r, 'url', { value: u }); return r }
  const S = await start(host, { share: { endpoint: W.endpoint, report_link: 'mailto:report@example.org', secret: W.secret } }, null, { bundleFetch })
  const P = await page(S)
  const results = () => P.got.filter(m => m.type === 'result').length
  const type = async text => { const n = results(); P.ws.send(JSON.stringify({ type: 'typed', text })); await P.wait(() => results() > n, 15000) }
  try {
    await type('make one'); await type('make two')
    P.ws.send(JSON.stringify({ type: 'replay-draft' }))
    await P.wait(m => m.type === 'replay-draft')
    P.ws.send(JSON.stringify({ type: 'share' }))
    const ask = await P.wait(m => m.type === 'share.confirm')
    assert.deepEqual(ask.reach, ['api.two.example.org'])
    P.ws.send(JSON.stringify({ type: 'share', confirm: ask.reach }))
    const shared = await P.wait(m => m.type === 'share.done')
    P.ws.send(JSON.stringify({ type: 'replay-publish', id: shared.id, sel: { keep: [0, 1, 2], on: [1, 2], captions: { 1: 'one', 2: 'two' }, from: 0, to: 2 } }))
    await P.wait(m => m.type === 'replay-published')
    const kept = JSON.parse(W.env.PAGES.m.get(`${shared.id}.replay`))
    // each version: the sites it used and the page confirmed; the first used none, the second used a site that was not confirmed
    assert.deepEqual(kept.replay.connects, [[], [], ['https://api.two.example.org']])
    // what the versions name is kept with the replay, and the versions point at the copies
    assert.deepEqual(Object.values(kept.assets).sort(), ['application/javascript', 'image/png'])
    const all = kept.replay.parts.join('')
    assert.doesNotMatch(all, /https:\/\/(esm\.sh|upload\.wikimedia\.org)/)
    for (const n of Object.keys(kept.assets)) { assert.ok(all.includes(`/r/${shared.id}/a/`)); assert.ok(W.env.PAGES.m.has(`${shared.id}.r.${n}`)) }
    assert.equal((await fetch(`${W.base}/r/${shared.id}/a/${Object.keys(kept.assets)[0]}`)).status, 200)
    // the page itself was bundled too, under its own prefix
    const page = JSON.parse(W.env.PAGES.m.get(shared.id))
    assert.doesNotMatch(page.html, /https:\/\/(esm\.sh|upload\.wikimedia\.org)/)
    P.ws.send(JSON.stringify({ type: 'unshare', id: shared.id }))
    await P.wait(m => m.type === 'share.list' && m.removed === shared.id)
    assert.equal(W.env.PAGES.m.size, 0, 'the page, its replay and every file are gone')
  } finally { P.ws.close(); S.server.closeAllConnections(); S.server.close(); host.close(); W.close() }
})

const TEAM = (() => { try { execFileSync('systemctl', ['--user', 'is-system-running'], { stdio: 'ignore' }); return fs.existsSync('/usr/bin/bwrap') } catch (e) { return e.status === 1 && fs.existsSync('/usr/bin/bwrap') } })()
test('a background job\'s version carries the words that handed it off, as its caption, on', { skip: !TEAM && 'no user systemd or bubblewrap' }, async () => {
  // (typed words go to a stand-in text conductor, which asks for a build; the router hands the Tetris to the team)
  const conductor = rec => {
    const m = rec.messages.at(-1)
    if (m.role === 'tool') return { text: 'Done.' }
    return { calls: [{ name: 'build', args: { instruction: /tetris/i.test(String(m.content)) ? 'Turn this into a playable Tetris' : 'Make a panel with a heading' } }] }
  }
  const host = await fakeHost(rec => (rec.model === 'fake-conductor' ? conductor(rec) : /^You are the router/.test(rec.system) ? { text: /tetris/i.test(String(rec.user)) ? 'HAND_OFF: Tetris\nBRIEF: Turn the panel into a playable Tetris.' : 'DIRECT' } : builder(rec)))
  const S = await start(host, { router: true, conductor: { provider: 'fake', base_url: host.url, api_key_env: 'SKYSPELL_SHOT_KEY', model: 'fake-conductor', usd_per_mtok_in: 0, usd_per_mtok_out: 0 }, team: { enabled: true, backend: 'claude', claude: path.join(import.meta.dirname, '..', 'tools', 'fake-claude.mjs'), token_cmd: ['echo', 'fake-token'], max_load: 50, min_available_mb: 100 } })
  const P = await page(S)
  try {
    let n = P.got.filter(m => m.type === 'result').length
    P.ws.send(JSON.stringify({ type: 'typed', text: 'make a panel with a heading' }))
    await P.wait(() => P.got.filter(m => m.type === 'result').length > n, 15000)
    P.ws.send(JSON.stringify({ type: 'typed', text: 'turn this into a playable tetris' }))
    await P.wait(m => m.type === 'result' && m.name === 'build' && /background team/.test(m.summary), 20000)
    await P.wait(m => m.type === 'result' && m.name === 'land' && m.ok, 90000)
    const saved = path.join(S.state, 'saved')
    const id = fs.readdirSync(saved).find(f => f.endsWith('.steps')).slice(0, -6)
    const land = readSteps(saved, id).versions.find(v => v.by === 'land')
    assert.ok(land, 'the job landed as a version')
    assert.equal(land.words, 'turn this into a playable tetris')
    const d = draft(readSteps(saved, id))
    assert.deepEqual(d.items.filter(i => i.by === 'land').map(i => [i.caption, i.on]), [['turn this into a playable tetris', true]])
  } finally { P.ws.close(); S.server.closeAllConnections(); S.server.close(); host.close() }
})

test('dataFrom: a source that writes in an attached file\'s values holds its data; one that only shares a heading does not', () => {
  const f = { name: 'sales.csv', text: 'region,month,amount\nNorthwest,2026-01,1834.50\nSoutheast,2026-01,977.25\nNorthwest,2026-02,2011.75\nMidwest,2026-02,1450.00\n' }
  const rows = 'const DATA = [{ region: "Northwest", month: "2026-01", amount: 1834.50 }, { region: "Southeast", month: "2026-01", amount: 977.25 }, { region: "Northwest", month: "2026-02", amount: 2011.75 }, { region: "Midwest", month: "2026-02", amount: 1450.00 }]'
  assert.deepEqual(dataFrom(rows, [f]), ['sales.csv'])
  assert.deepEqual(dataFrom('const cols = ["region", "month", "amount"]', [f]), [])
  assert.deepEqual(dataFrom(rows, []), [])
  // kept with the version when it landed, and said in the draft
  const dir = tmp()
  addStep(dir, ID, { at: 2, asked: 1, by: 'build', words: 'chart my sales', typed: true, source: rows, before: 'empty', data: ['sales.csv'] })
  const tl = readSteps(dir, ID)
  assert.deepEqual(tl.versions.map(v => v.data), [[], ['sales.csv']])
  assert.deepEqual(draft(tl).items.map(i => i.data), [[], ['sales.csv']])
})

test('through the server: a version built from an attached file is marked in the draft as holding its data', async () => {
  const CSV = 'region,month,amount\nNorthwest,2026-01,1834.50\nSoutheast,2026-01,977.25\nNorthwest,2026-02,2011.75\nMidwest,2026-02,1450.00\n'
  const withRows = rec => {
    const u = JSON.stringify(rec.user ?? '')
    if (rec.model === 'fake-instant' || !/Northwest/.test(u)) return builder(rec)
    return { text: `<<<<<<< FILE\nimport React from 'react'\nconst DATA = ${JSON.stringify(CSV.trim().split('\n').slice(1))}\nexport default function App() {\n  return <ul>{DATA.map(r => <li key={r}>{r}</li>)}</ul>\n}\n>>>>>>> FILE\n` }
  }
  const host = await fakeHost(withRows)
  const S = await start(host, {})
  const P = await page(S)
  const results = () => P.got.filter(m => m.type === 'result').length
  try {
    let n = results()
    P.ws.send(JSON.stringify({ type: 'typed', text: 'make a title' }))
    await P.wait(() => results() > n, 15000)
    const r = await fetch(`${S.base}/api/file?c=${P.id}&name=sales.csv`, { method: 'POST', headers: { ...S.h, 'content-type': 'application/octet-stream' }, body: CSV })
    assert.equal(r.status, 200)
    n = results()
    P.ws.send(JSON.stringify({ type: 'typed', text: 'list my sales rows' }))
    await P.wait(() => results() > n, 15000)
    P.ws.send(JSON.stringify({ type: 'replay-draft' }))
    const d = await P.wait(m => m.type === 'replay-draft')
    assert.deepEqual(d.items.map(i => i.data), [[], [], ['sales.csv']])
  } finally { P.ws.close(); S.server.closeAllConnections(); S.server.close(); host.close() }
})
