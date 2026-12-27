// What connection() in src/server/server.ts keeps as its spine, through the real server, a stand-in page and a stand-in
// model host (no browser, no keys): teardown of a page that does not come back, the first messages on hello, the whole
// effect of Stop everything, the executor's own answers, a replay check's round trip, and restore and rename. These
// are the gaps listed under "Tests to have first" in docs/connection-split-plan.md (1 to 6), written before the steps
// that move the typed session, the driver lifecycle, the page message switch and the tool executor out of connection().
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { WebSocket } from 'ws'
import { fakeHost } from './fake-host.mjs'
import { start, page, upload, tinyJpeg } from './fake-page.mjs'
import { Team } from '../src/agents/team.ts'
import { SavedApps } from '../src/store/saved.ts'
import { TARGETS } from '../src/server/server.ts'

const sleep = ms => new Promise(r => setTimeout(r, ms))
const until = async (f, ms = 8000, what = 'condition') => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error(`timed out waiting for ${what}`); await sleep(25) } }
const APP = words => `import React from 'react'\n\nexport default function App() {\n  return <div className="panel"><h1>${words}</h1></div>\n}\n`
const wordsOf = rec => /Request: (.*)$/m.exec(String(rec.user?.at?.(-1)?.text ?? rec.user))?.[1] || 'x'
const builder = rec => (rec.model === 'fake-instant' ? { text: 'YES' } : { text: `<<<<<<< FILE\n${APP(wordsOf(rec))}>>>>>>> FILE\n` })
const closed = P => new Promise(r => { P.ws.on('close', r); P.ws.close() })
const call = (P, name, args = {}) => {
  const n = P.got.filter(m => m.type === 'result').length
  P.ws.send(JSON.stringify({ type: 'call', name, args }))
  return P.wait(m => m.type === 'result' && P.got.filter(x => x.type === 'result').indexOf(m) >= n, 15000)
}

// Every Team a connection makes, caught when it first shows itself (on hello), and every stopAll asked of one: a test
// can reach the team's land hook and see that Stop everything and teardown stop the team, without a real job (which
// needs user systemd and bubblewrap).
const teams = [], stops = []
const show = Team.prototype.show, stopAll = Team.prototype.stopAll
Team.prototype.show = function () { if (!teams.includes(this)) teams.push(this); return show.call(this) }
Team.prototype.stopAll = function (reason) { stops.push({ team: this, reason }); return stopAll.call(this, reason) }

test('teardown: a page away past resume_s leaves byId and byResume, its team is stopped and a landing waiting for it is refused', async () => {
  const host = await fakeHost(builder)
  // (a landing waiting holds a connection for the team's time limit and wait for room on top of resume_s: both tiny here)
  const S = await start(host, { resume_s: 1, team: { enabled: false, time_limit_min: 0.01, wait_for_room_min: 0 } })
  try {
    const A = await page(S)
    const team = teams.at(-1)
    await call(A, 'build', { instruction: 'a lemonade stand' })
    const shot = await (await upload(S, A, tinyJpeg(40, 30))).json()
    const thumb = () => fetch(`${S.base}/api/image?c=${A.id}&id=${shot.id}`, { headers: S.h }).then(r => r.status)
    await closed(A)
    await sleep(100)
    // while it is away it is kept: the thumbnail route still finds it by id
    assert.equal(await thumb(), 200, 'kept while away')
    // a background job finished while the page was away: its landing waits for the page to say hello again
    const landed = team.land({ id: 'j-test', title: 'a test job' }, APP('from the team'), 1)
    const outcome = landed.then(() => 'landed', e => e.message)
    await until(() => stops.some(s => s.team === team && s.reason === 'the page was closed'), 8000, 'the team stopped at teardown')
    assert.equal(await Promise.race([outcome, sleep(3000).then(() => 'still waiting')]), 'the page did not come back', 'the waiting landing is refused')
    assert.equal(await thumb(), 404, 'gone from byId: a route naming its id finds nothing')
    // gone from byResume: the token it was given opens a new connection, not the old one
    const B = await page(S, { resume: A.resume })
    assert.equal(B.resumed, false)
    assert.notEqual(B.id, A.id)
    const up = await upload(S, { id: A.id }, tinyJpeg(40, 30))
    assert.equal(up.status, 404, 'an upload naming the old id is refused')
    B.ws.close()
  } finally { for (const ws of S.pages || []) ws.terminate(); S.server.close(); host.close() }
})

test('the first messages on hello, in order: a new connection, and one that came back with a screenshot and a file attached', async () => {
  const host = await fakeHost(builder)
  const S = await start(host, { resume_s: 30 })
  try {
    const A = await page(S)
    await A.wait(m => m.type === 'controls')
    const kinds = P => P.got.map(m => m.type === 'activity' ? `activity:${m.op}` : m.type)
    assert.deepEqual(kinds(A), ['conn', 'activity:all', 'team', 'team.enabled', 'code.source', 'controls'])
    assert.equal(A.got[0].resumed, false)
    const src = A.got.find(m => m.type === 'code.source')
    assert.equal(src.reason, 'load'); assert.equal(src.final, true)
    await call(A, 'build', { instruction: 'a lemonade stand' })
    const shot = await (await upload(S, A, tinyJpeg(40, 30))).json()
    const file = await (await fetch(`${S.base}/api/file?c=${A.id}&name=scores.csv`, { method: 'POST', headers: { ...S.h, 'content-type': 'application/octet-stream' }, body: 'name,score\nada,10\n' })).json()
    await A.wait(m => m.type === 'file.attached')
    await closed(A)
    await sleep(100)
    const B = await page(S, { resume: A.resume, source: A.sources.at(-1) })
    await B.wait(m => m.type === 'file.attached')
    await sleep(100)
    assert.deepEqual(kinds(B), ['conn', 'activity:all', 'team', 'team.enabled', 'code.source', 'controls', 'image.attached', 'file.attached'])
    assert.equal(B.got[0].resumed, true)
    assert.equal(B.got.find(m => m.type === 'image.attached').id, shot.id)
    assert.equal(B.got.find(m => m.type === 'file.attached').id, file.id)
    B.ws.close()
  } finally { for (const ws of S.pages || []) ws.terminate(); S.server.close(); host.close() }
})

test('Stop everything, all of it in one place: the replay, the change in progress, the typed turn, the demonstration and the team; the answer lists what was stopped', async () => {
  const host = await fakeHost(rec => {
    if (rec.model === 'fake-conductor') return { text: 'Thinking it over.', delay_ms: 6000 }
    if (rec.model === 'fake-instant') return { text: 'YES' }
    return { text: `<<<<<<< FILE\n${APP(wordsOf(rec))}>>>>>>> FILE\n`, ...(/slow/.test(wordsOf(rec)) ? { delay_ms: 6000 } : {}) }
  })
  const conductor = { provider: 'fake', base_url: host.url, api_key_env: 'SKYSPELL_SHOT_KEY', model: 'fake-conductor', usd_per_mtok_in: 0, usd_per_mtok_out: 0 }
  const S = await start(host, { conductor, think: { enabled: false } })
  try {
    const P = await page(S)
    const team = teams.at(-1)
    // the open squares on the working line
    const open = new Set()
    P.ws.on('message', (d, bin) => { if (bin) return; const m = JSON.parse(d); if (m.type === 'activity' && m.op === 'start') open.add(m.id); if (m.type === 'activity' && m.op === 'end') open.delete(m.id); if (m.type === 'activity' && m.op === 'all') { open.clear(); for (const e of m.list) open.add(e.id) } })
    await call(P, 'build', { instruction: 'a lemonade stand' })
    // a change in progress
    P.ws.send(JSON.stringify({ type: 'call', name: 'build', args: { instruction: 'a slow change' } }))
    await until(() => host.seen.some(r => r.model === 'fake-builder' && /slow/.test(wordsOf(r))), 8000, 'the slow change at the model')
    // a demonstration open
    P.ws.send(JSON.stringify({ type: 'demo.begin' }))
    const demo = await P.wait(m => m.type === 'demo.ready')
    // a typed turn the text model is on
    P.ws.send(JSON.stringify({ type: 'typed', text: 'what do you think of it' }))
    await until(() => host.seen.some(r => r.model === 'fake-conductor'), 8000, 'the typed turn at the text model')
    // a replay running
    P.ws.send(JSON.stringify({ type: 'start', driver: 'replay', cid: 'r1', scenario: { name: 'waits', mode: 'code', steps: Array.from({ length: 20 }, () => ({ pause_ms: 300 })) } }))
    await P.wait(m => m.type === 'live.started' && m.provider === 'replay')
    const stopsBefore = stops.length
    P.ws.send(JSON.stringify({ type: 'stopall' }))
    const stopped = await P.wait(m => m.type === 'stopped')
    assert.deepEqual(stopped.what, ['the replay', '1 change in progress', 'the text model'])
    assert.deepEqual(stops.slice(stopsBefore).map(s => [s.team === team, s.reason]), [[true, 'the user pressed Stop everything']], 'the team is asked to stop')
    const slow = await P.wait(m => m.type === 'result' && m.name === 'build' && !m.ok)
    assert.match(slow.summary, /Stop everything|Stopped|Dropped/)
    const late = await fetch(`${S.base}/api/demo?c=${P.id}&id=${demo.id}`, { method: 'POST', headers: { ...S.h, 'content-type': 'application/octet-stream' }, body: Buffer.from('x') })
    assert.equal(late.status, 409, 'the demonstration is dropped')
    await P.wait(m => m.type === 'live.closed' && m.cid === 'r1')
    assert.equal(open.size, 0, 'no square left on the working line')
    // nothing of the typed turn comes back as a reply
    await sleep(300)
    assert.ok(!P.got.some(m => m.type === 'said' && /Thinking it over/.test(m.text || '')), 'the typed turn says nothing after it was stopped')
    P.ws.close()
  } finally { for (const ws of S.pages || []) ws.terminate(); S.server.close(); host.close() }
})

test('the executor\'s own answers: any call before the page has said hello, and a tool name the hub does not know', async () => {
  const host = await fakeHost(builder)
  const S = await start(host)
  try {
    const ws = new WebSocket(`${S.base.replace('http', 'ws')}/api/live`, { headers: S.h })
    const got = []
    ws.on('message', (d, bin) => { if (!bin) got.push(JSON.parse(d)) })
    await new Promise((r, no) => { ws.on('open', r); ws.on('error', no) })
    ws.send(JSON.stringify({ type: 'call', name: 'undo' }))
    ws.send(JSON.stringify({ type: 'call', name: 'build', args: { instruction: 'a lemonade stand' } }))
    ws.send(JSON.stringify({ type: 'call', name: 'no_such_tool' }))
    await until(() => got.filter(m => m.type === 'result').length === 3, 8000, 'three results')
    const by = name => got.find(m => m.type === 'result' && m.name === name)
    assert.equal(by('undo').summary, 'The page has not connected its app yet.')
    assert.equal(by('build').summary, 'The page has not connected its app yet.')
    // (an unknown name is refused by the hub's checkCall before it reaches the executor; the executor's own
    // "Unknown tool" answer is for a name the hub lets through and nothing handles, which no name does today)
    assert.equal(by('no_such_tool').summary, 'Not done: unknown tool.')
    assert.equal(by('no_such_tool').ok, false)
    assert.ok(!host.seen.length, 'no model was asked')
    ws.close()
  } finally { for (const ws of S.pages || []) ws.terminate(); S.server.close(); host.close() }
})

test('a replay check round trip: replay.check goes to the page, its check-result comes back as the replay\'s result; unanswered, it fails after 15 s', async () => {
  const host = await fakeHost(builder)
  const S = await start(host)
  try {
    const P = await page(S)
    await call(P, 'build', { instruction: 'a lemonade stand' })
    const steps = [{ check: { name: 'has a heading', script: 'return !!document.querySelector("h1")' } }, { check: { name: 'nobody answers', script: 'return true' } }]
    P.ws.send(JSON.stringify({ type: 'start', driver: 'replay', cid: 'r1', scenario: { name: 'checks', mode: 'code', steps } }))
    const first = await P.wait(m => m.type === 'replay.check' && m.name === 'has a heading')
    assert.equal(first.script, steps[0].check.script)
    assert.match(first.id, /^k\w+$/)
    P.ws.send(JSON.stringify({ type: 'check-result', id: first.id, ok: true, detail: 'one heading' }))
    const r1 = await P.wait(m => m.type === 'replay.check-result' && m.name === 'has a heading')
    assert.equal(r1.ok, true); assert.equal(r1.detail, 'one heading')
    // the second one is not answered: the replay waits 15 s for it, then counts it failed
    const second = await P.wait(m => m.type === 'replay.check' && m.name === 'nobody answers')
    const t = Date.now()
    const r2 = await P.wait(m => m.type === 'replay.check-result' && m.name === 'nobody answers', 20000)
    assert.ok(Date.now() - t >= 14000, 'waited for its answer')
    assert.equal(r2.ok, false); assert.equal(r2.detail, 'no answer')
    // an answer that comes after the wait finds nothing waiting for it, and is ignored
    P.ws.send(JSON.stringify({ type: 'check-result', id: second.id, ok: true, detail: 'too late' }))
    const done = await P.wait(m => m.type === 'replay.done')
    assert.deepEqual(done.checks.map(c => [c.name, c.ok]), [['has a heading', true], ['nobody answers', false]])
    P.ws.close()
  } finally { for (const ws of S.pages || []) ws.terminate(); S.server.close(); host.close() }
})

test('restore is refused while a session runs, and goes ahead once it has ended', async () => {
  const host = await fakeHost(builder)
  const S = await start(host)
  try {
    const P = await page(S)
    await call(P, 'build', { instruction: 'the first app' })
    await call(P, 'new')
    await call(P, 'build', { instruction: 'the second app' })
    const apps = new SavedApps(S.state, TARGETS)
    const first = apps.list().find(a => /the first app/.test(apps.load(a.id)?.source || ''))
    assert.ok(first, 'the first app was saved')
    P.ws.send(JSON.stringify({ type: 'start', driver: 'replay', cid: 'r1', scenario: { name: 'waits', mode: 'code', steps: Array.from({ length: 4 }, () => ({ pause_ms: 300 })) } }))
    await P.wait(m => m.type === 'live.started' && m.provider === 'replay')
    const sources = P.sources.length
    P.ws.send(JSON.stringify({ type: 'restore', id: first.id }))
    const no = await P.wait(m => m.type === 'live.error')
    assert.equal(no.text, 'Stop the session before loading an earlier app.')
    await sleep(100)
    assert.equal(P.sources.length, sources, 'nothing loaded')
    assert.ok(!P.got.some(m => m.type === 'saved.loaded'))
    await P.wait(m => m.type === 'live.closed' && m.cid === 'r1')
    P.ws.send(JSON.stringify({ type: 'restore', id: first.id }))
    const loaded = await P.wait(m => m.type === 'saved.loaded')
    assert.equal(loaded.id, first.id)
    await until(() => /the first app/.test(P.got.filter(m => m.type === 'code.source').at(-1)?.source || ''), 5000, 'the first app on screen')
    P.ws.close()
  } finally { for (const ws of S.pages || []) ws.terminate(); S.server.close(); host.close() }
})

test('rename: nothing to name before the app has an entry; then the app on screen gets the name, and an earlier app loaded is named in its own entry', async () => {
  const host = await fakeHost(builder)
  const S = await start(host)
  const rename = (P, name) => { const n = P.got.length; P.ws.send(JSON.stringify({ type: 'rename', name })); return P.wait(m => (m.type === 'saved.renamed' || m.type === 'live.error') && P.got.indexOf(m) >= n) }
  try {
    const P = await page(S)
    const none = await rename(P, 'Too soon')
    assert.equal(none.type, 'live.error')
    assert.match(none.text, /^Nothing to name yet/)
    await call(P, 'build', { instruction: 'the first app' })
    const saved = () => new SavedApps(S.state, TARGETS)
    const id = saved().list()[0].id
    const ok = await rename(P, 'Lemonade ledger')
    assert.deepEqual([ok.type, ok.id, ok.name], ['saved.renamed', id, 'Lemonade ledger'])
    assert.equal(saved().names()[id]?.name, 'Lemonade ledger')
    // a long name is cut (store/saved.ts keeps a short one)
    const long = await rename(P, 'x'.repeat(500))
    assert.equal(long.type, 'saved.renamed')
    assert.ok(saved().names()[id].name.length < 500)
    // New starts another entry; the earlier app, loaded back, is renamed in its own entry
    await call(P, 'new')
    await call(P, 'build', { instruction: 'the second app' })
    P.ws.send(JSON.stringify({ type: 'restore', id }))
    await P.wait(m => m.type === 'saved.loaded')
    const again = await rename(P, 'Lemonade ledger, again')
    assert.equal(again.id, id)
    assert.equal(saved().names()[id].name, 'Lemonade ledger, again')
    P.ws.close()
  } finally { for (const ws of S.pages || []) ws.terminate(); S.server.close(); host.close() }
})

test('rename after loading an approved app: the approved entry until the app has its own, then its own', async () => {
  const host = await fakeHost(builder)
  const S = await start(host)
  const rename = (P, name) => { const n = P.got.length; P.ws.send(JSON.stringify({ type: 'rename', name })); return P.wait(m => (m.type === 'saved.renamed' || m.type === 'live.error') && P.got.indexOf(m) >= n) }
  try {
    const P = await page(S)
    await call(P, 'build', { instruction: 'the approved app' })
    await call(P, 'approve', { note: 'keep this one' })
    await call(P, 'new')
    await call(P, 'build', { instruction: 'another app' })
    const approved = new SavedApps(S.state, TARGETS).list().find(a => a.approved)
    assert.ok(approved, 'the approved app is listed')
    P.ws.send(JSON.stringify({ type: 'restore', id: approved.id }))
    const loaded = await P.wait(m => m.type === 'saved.loaded')
    assert.notEqual(loaded.id, approved.id, 'an approved app loads into an entry of its own')
    // nothing changed yet: its own entry is not written, so the name goes to the approved app it came from
    const first = await rename(P, 'The approved one')
    assert.deepEqual([first.type, first.id], ['saved.renamed', approved.id])
    // once it is changed, it has its own entry, and that is what is named
    await call(P, 'build', { instruction: 'the approved app, changed' })
    const second = await rename(P, 'The changed one')
    assert.deepEqual([second.type, second.id], ['saved.renamed', loaded.id])
    P.ws.close()
  } finally { for (const ws of S.pages || []) ws.terminate(); S.server.close(); host.close() }
})

test('what the page reports of itself: the size it shows the app at, once per change, and what its microphone did, in fixed words; both in the session log, the microphone in the log too', async () => {
  const host = await fakeHost(builder)
  const S = await start(host)
  const lines = [], was = console.log
  console.log = (...a) => { lines.push(a.join(' ')); was(...a) }
  let P
  try {
    P = await page(S)
    P.ws.send(JSON.stringify({ type: 'start', driver: 'replay', cid: 'r1', scenario: { name: 'waits', mode: 'code', steps: Array.from({ length: 20 }, () => ({ pause_ms: 300 })) } }))
    await P.wait(m => m.type === 'live.started' && m.provider === 'replay')
    for (const m of [
      { type: 'viewport', mode: 'phone', w: 390, h: 844 },
      { type: 'viewport', mode: 'phone', w: 390, h: 844 },   // (the same again: not written)
      { type: 'viewport', mode: 'phone', w: 1e9, h: 844 },   // (out of reason: the full window)
      { type: 'viewport', mode: 'full' },                    // (the same again)
      { type: 'mic', event: 'reopened', ctx: 'suspended', track: 'ended', track_muted: false },
      { type: 'mic', event: '<b>made up</b>', ctx: 'x'.repeat(500), track: 'live', track_muted: 1 },
    ]) P.ws.send(JSON.stringify(m))
    P.ws.send(JSON.stringify({ type: 'ping' }))
    await P.wait(m => m.type === 'pong')
    const dir = path.join(S.state, 'sessions')
    const file = fs.readdirSync(dir).find(f => /replay\.jsonl$/.test(f))
    const rows = fs.readFileSync(path.join(dir, file), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)).filter(r => r.kind === 'viewport' || r.kind === 'mic').map(({ t, ...r }) => r)
    assert.deepEqual(rows, [
      { kind: 'viewport', phone: true, w: 390, h: 844 },
      { kind: 'viewport', phone: false },
      { kind: 'mic', event: 'reopened', ctx: 'suspended', track: 'ended', track_muted: false },
      { kind: 'mic', event: 'other', ctx: 'other', track: 'live', track_muted: true },
    ])
    assert.deepEqual(lines.filter(l => /microphone on the page/.test(l)).map(l => l.replace(/^\S+ /, '')), [
      'microphone on the page: reopened (context suspended, track ended)',
      'microphone on the page: other (context other, track live, muted by the system)',
    ])
  } finally { console.log = was; P?.ws.close(); S.server.close(); host.close() }
})
