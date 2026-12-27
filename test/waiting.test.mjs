// Requests that arrive while a change runs are built together by the next round (src/live/hub.ts Hub, src/live/waiting.ts): the
// hub with a stand-in executor, the ladder's counting, the router's hand off of a waiting round, and one round trip
// through the real server. No model, no browser, no key.
import test from 'node:test'
import assert from 'node:assert/strict'
import { Hub } from '../src/live/hub.ts'
import { mergeRound, mergedInstruction } from '../src/live/waiting.ts'
import { Ladder } from '../src/pipeline/escalate.ts'
import { Stubs } from '../src/pipeline/edit-session.ts'
import { createRouting } from '../src/pipeline/router-run.ts'
import { TargetSession } from '../src/pipeline/edit-session.ts'
import { loadConfig, TARGETS } from '../src/server/server.ts'
import fs from 'node:fs'
import path from 'node:path'
import { fakeHost } from './fake-host.mjs'
import { start, page } from './fake-page.mjs'

const sleep = ms => new Promise(r => setTimeout(r, ms))
const B = (instruction, extra = {}, name = 'build') => ({ name, args: { instruction, ...extra }, via: 'google' })

// a hub whose executor takes `ms`, can be stopped (onStopRunning ends the running call at once), and records its calls
function rig({ ms = 40, restartable = false } = {}) {
  const calls = [], notes = [], events = []
  let stop = null
  const hub = new Hub(c => {
    calls.push(c)
    return new Promise(res => {
      const t = setTimeout(() => { stop = null; res({ ok: true, summary: 'Done: made 2 edits to the app.' }) }, ms)
      stop = reason => { clearTimeout(t); stop = null; res({ ok: false, summary: `Dropped: ${reason}; nothing changed`, detail: { failed: 'cancelled' } }) }
    })
  })
  hub.onStopRunning = reason => stop?.(reason)
  hub.canRestart = () => restartable
  hub.onWaiting = n => notes.push(n)
  hub.on(e => events.push(e))
  return { hub, calls, notes, events }
}

test('three rapid requests during a build become ONE next round: numbered, verbatim, in the order spoken; one result line for all', async () => {
  const { hub, calls, notes } = rig()
  const a = hub.call(B('make a weather app'))
  await sleep(10)
  const [b, c, d] = [hub.call(B('pull a live 10-day forecast')), hub.call(B('add a packing list')), hub.call(B('make it blue instead', {}, 'quick_edit'))]
  const [ra, rb, rc, rd] = await Promise.all([a, b, c, d])
  assert.equal(calls.length, 2, 'the first build, then one round')
  assert.equal(calls[1].name, 'build', 'a quick edit among builds: the builder')
  assert.equal(calls[1].args.instruction, mergedInstruction(['pull a live 10-day forecast', 'add a packing list', 'make it blue instead']))
  assert.match(calls[1].args.instruction, /^3 requests[^\n]*later request wins\.\n1\. pull a live 10-day forecast\n2\. add a packing list\n3\. make it blue instead$/)
  assert.equal(calls[1].parts.length, 3)
  assert.equal(ra.summary, 'Done: made 2 edits to the app.')
  assert.match(rb.summary, /^Did 3 requests together, as one change \(one Undo step/, 'the first request of the round carries the one result line')
  for (const r of [rc, rd]) assert.match(r.summary, /^This was done together with the first request of its round.*Say nothing more about it\.$/, 'the others say it was reported there: spoken once')
  for (const r of [rb, rc, rd]) { assert.equal(r.ok, true); assert.equal(r.detail.round.size, 3); assert.deepEqual(r.detail.round.ids, [rb.id, rc.id, rd.id]); assert.equal(r.detail.round.instructions.length, 3) }
  assert.ok(notes.some(n => n.note === 'queued'), 'told once that they are queued')
  assert.equal(notes.filter(n => n.note === 'queued').length, 1, 'one line, not one per request')
  assert.equal(notes.at(-1).count, 0)
  assert.equal(hub.work().length, 0)
})

test('restart before the first edit: the running change is stopped and started again with the newcomers, so nothing is built twice', async () => {
  const { hub, calls, notes, events } = rig({ restartable: true })
  const a = hub.call(B('make a weather app'))
  await sleep(10)
  const b = hub.call(B('and show the next ten days'))
  const [ra, rb] = await Promise.all([a, b])
  assert.equal(calls.length, 2, 'one stopped attempt, one restart')
  assert.match(calls[1].args.instruction, /\n1\. make a weather app\n2\. and show the next ten days$/, 'the original first, then the newcomer')
  assert.match(ra.summary, /^Did 2 requests together/); assert.match(rb.summary, /^This was done together/)
  assert.ok(notes.some(n => n.note === 'restart'))
  assert.equal(events.filter(e => e.type === 'round').map(e => e.restarts).join(), '0,1', 'the transcript records the restart')
  // a request that asks again is never folded into a restart (the ladder would count the ask twice)
  const r2 = rig({ restartable: true })
  const x = r2.hub.call(B('make a board')); await sleep(10)
  const y = r2.hub.call(B('it still does not move', { repeat: true }))
  await Promise.all([x, y])
  assert.equal(r2.calls.length, 2); assert.equal(r2.calls[0].args.instruction, 'make a board'); assert.equal(r2.calls[1].args.instruction, 'it still does not move', 'a round of its own, single, unchanged')
})

test('a "never mind" removes one waiting request before it is built; what is left is not merged with nothing', async () => {
  const { hub, calls } = rig()
  const ids = []
  const a = hub.call(B('make a map of Paris'))
  await sleep(10)
  const b = hub.call({ ...B('add a leaderboard'), onJob: id => ids.push(id) })
  const c = hub.call(B('make the title red', {}, 'quick_edit'))
  assert.ok(hub.cancelJob(ids[0], 'the user changed their mind'))
  const rb = await b
  assert.equal(rb.ok, false); assert.match(rb.summary, /^Dropped: the user changed their mind/)
  const rc = await c; await a
  assert.equal(calls.length, 2); assert.equal(calls[1].name, 'quick_edit'); assert.equal(calls[1].args.instruction, 'make the title red', 'one left: it runs as it was said, a quick edit stays quick')
  assert.equal(rc.summary, 'Done: made 2 edits to the app.')
})

test('a "never mind" for one request of several being built together: before the first edit the round starts again without it; after, the round is stopped and the others are told', async () => {
  // before the first edit (both asked in one breath: one round; one of them is taken back at once, so the round is started again without it)
  let r = rig({ restartable: true })
  const ids = []
  const a = r.hub.call({ ...B('make a map'), onJob: id => ids.push(id) })
  const b = r.hub.call(B('add a title'))
  await sleep(10)
  assert.ok(r.hub.cancelJob(ids[0], 'never mind the map'))
  const [ra, rb] = await Promise.all([a, b])
  assert.match(ra.summary, /^Dropped: never mind the map/); assert.equal(rb.ok, true)
  assert.equal(r.calls.at(-1).args.instruction, 'add a title', 'it runs alone, as it was said')
  // after the first edit (not restartable): the whole round is stopped
  r = rig({ restartable: false })
  const ids2 = []
  const c = r.hub.call({ ...B('make a map'), onJob: id => ids2.push(id) })
  const d = r.hub.call(B('add a title'))   // same breath: one round of two
  await sleep(10)
  assert.ok(r.hub.cancelJob(ids2[0], 'never mind the map'))
  const [rc, rd] = await Promise.all([c, d])
  assert.equal(rc.ok, false); assert.match(rc.summary, /^Dropped: never mind the map/)
  assert.equal(rd.ok, false); assert.match(rd.summary, /^Dropped: never mind the map; this was built together with a request that was taken back.*Ask for it again/)
})

test('a quick edit keeps its fast path: alone it runs at once as a quick edit; behind a quick edit it is a round of its own; behind a build it waits for the next round', async () => {
  let r = rig()
  await r.hub.call(B('make it red', {}, 'quick_edit'))
  assert.equal(r.calls[0].name, 'quick_edit')
  r = rig()
  const q1 = r.hub.call(B('make it red', {}, 'quick_edit')); await sleep(5)
  const q2 = r.hub.call(B('make it bigger', {}, 'quick_edit'))
  await Promise.all([q1, q2])
  assert.deepEqual(r.calls.map(c => [c.name, c.args.instruction]), [['quick_edit', 'make it red'], ['quick_edit', 'make it bigger']], 'two quick edits in a row stay two fast edits')
  r = rig()
  const b = r.hub.call(B('make a quiz')); await sleep(5)
  const q = r.hub.call(B('make it red', {}, 'quick_edit'))
  const [, rq] = await Promise.all([b, q])
  assert.deepEqual(r.calls.map(c => c.name), ['build', 'quick_edit'], 'one waiting quick edit alone goes to the instant tier')
  assert.equal(rq.summary, 'Done: made 2 edits to the app.')
  // quick edit plus a build waiting: the merged round is a build (the builder), not the instant tier
  assert.equal(mergeRound([{ id: 'c1', name: 'quick_edit', args: { instruction: 'make it red' }, via: 'google', job: { id: 'j2' } }, { id: 'c2', name: 'build', args: { instruction: 'add a timer' }, via: 'google', job: { id: 'j3' } }]).name, 'build')
  assert.equal(mergeRound([{ id: 'c1', name: 'quick_edit', args: { instruction: 'a' }, via: 'google' }, { id: 'c2', name: 'quick_edit', args: { instruction: 'b' }, via: 'google' }]).name, 'quick_edit')
})

test('the ladder\'s change after its thinking step is never merged with the user\'s requests: it runs as a round of its own, and they follow as theirs', async () => {
  const { hub, calls } = rig()
  const a = hub.call(B('make a board')); await sleep(10)
  const e = hub.call({ name: 'escalate', args: { instruction: 'the pieces still do not move', key: 'e1' }, via: 'auto' })
  const n = hub.call(B('and add a score', { repeat: true, what_was_wrong: 'no score' }))
  const o = hub.call(B('and a timer'))
  const [, re, rn, ro] = await Promise.all([a, e, n, o])
  assert.deepEqual(calls.map(c => [c.name, c.args.instruction]).slice(1), [['escalate', 'the pieces still do not move'], ['build', mergedInstruction(['and add a score', 'and a timer'])]], 'the plan\'s change alone, then the two requests together')
  assert.equal(calls[1].args.key, 'e1'); assert.equal(calls[2].args.repeat, true, 'the flag of a request that asks again is not lost')
  assert.equal(re.summary, 'Done: made 2 edits to the app.'); assert.match(rn.summary, /^Did 2 requests together/); assert.match(ro.summary, /^This was done together/)
  // an escalation that arrives before the round has started does not join it either
  const r2 = rig()
  const x = r2.hub.call(B('make a quiz'))
  const y = r2.hub.call({ name: 'escalate', args: { instruction: 'try another way', key: 'e2' }, via: 'auto' })
  const z = r2.hub.call(B('add a timer'))
  await Promise.all([x, y, z])
  assert.deepEqual(r2.calls.map(c => c.name), ['build', 'escalate', 'build'])
})

test('Stop everything clears the waiting set: nothing waiting is built, every request is told, and the count goes to zero', async () => {
  const { hub, calls, notes } = rig({ ms: 100 })
  const a = hub.call(B('make a quiz')); await sleep(10)
  const b = hub.call(B('add a timer')); const c = hub.call(B('add a score'))
  assert.equal(hub.waitingCount(), 2)
  hub.cancel('the user pressed Stop everything'); hub.onStopRunning('the user pressed Stop everything')
  const rs = await Promise.all([a, b, c])
  assert.ok(rs.every(r => r.ok === false && /^Dropped: the user pressed Stop everything/.test(r.summary)), JSON.stringify(rs.map(r => r.summary)))
  assert.equal(calls.length, 1, 'no round started for the waiting ones')
  assert.equal(hub.waitingCount(), 0); assert.equal(notes.at(-1).count, 0); assert.equal(hub.work().length, 0)
})

test('an undo asked after a request keeps its place: requests spoken after it are not merged into the round that runs before it', async () => {
  const { hub, calls } = rig()
  const a = hub.call(B('make a quiz')); await sleep(5)
  const b = hub.call(B('add a timer'))
  const u = hub.call({ name: 'undo', args: {}, via: 'google' })
  const c = hub.call(B('add a score'))
  await Promise.all([a, b, u, c])
  assert.deepEqual(calls.map(x => x.name === 'undo' ? 'undo' : x.args.instruction), ['make a quiz', 'add a timer', 'undo', 'add a score'])
})

test('a repeat inside a merged round: the round is a repeat, takes the highest rung its asks reach, and each request is recorded as an attempt', () => {
  const m = mergeRound([
    { id: 'c1', name: 'build', args: { instruction: 'make the board bigger', repeat: false }, via: 'google', job: { id: 'j1' } },
    { id: 'c2', name: 'build', args: { instruction: 'the pieces still do not move', repeat: true, what_was_wrong: 'they do not move' }, via: 'google', job: { id: 'j2' } }])
  assert.equal(m.args.repeat, true); assert.equal(m.args.what_was_wrong, 'they do not move')
  assert.equal(mergeRound([{ name: 'build', args: { instruction: 'a', repeat: false }, via: 'x' }, { name: 'build', args: { instruction: 'b', repeat: false }, via: 'x' }]).args.repeat, false)
  assert.equal(mergeRound([{ name: 'build', args: { instruction: 'a' }, via: 'x' }, { name: 'build', args: { instruction: 'b' }, via: 'x' }]).args.repeat, undefined)
  const L = new Ladder({})
  const p1 = L.plan({ instruction: 'make the pieces move', flagged: false }); assert.equal(p1.approach, 'first')
  L.record(p1, { ok: true, summary: 'Done' }, 'builder')
  // one request that asks again, in a round with a new one: the second ask's rung (the strong model)
  const p2 = L.plan({ instruction: m.args.instruction, flagged: true, wrong: 'they do not move', parts: m.parts })
  assert.equal(p2.approach, 'strong'); assert.equal(p2.ask, 2)
  L.record(p2, { ok: false, summary: 'Nothing changed' }, 'strong')
  assert.deepEqual(L.streak.attempts.map(a => a.instruction), ['make the pieces move', 'make the board bigger', 'the pieces still do not move'], 'recorded per original request')
  // two requests that both ask again in one round count as two asks: the highest rung they reach (the thinking step)
  const L2 = new Ladder({})
  const q1 = L2.plan({ instruction: 'make the pieces move', flagged: false }); L2.record(q1, { ok: false, summary: 'no' }, 'builder')
  const q2 = L2.plan({ instruction: 'merged', flagged: true, wrong: 'x', parts: [{ instruction: 'the pieces still do not move', flagged: true }, { instruction: 'the pieces still do not move at all', flagged: true }] })
  assert.equal(q2.ask, 3); assert.equal(q2.approach, 'think')
})

test('a hand off of a request waiting with others hands off the round, with the others in the brief; the first-version rule holds for requests waiting behind the first build', async () => {
  const logs = [], handed = []
  const hub = new Hub(async () => { await sleep(120); return { ok: true, summary: 'Done' } })
  hub.onStopRunning = () => {}
  const stubs = new Stubs()
  const code = { stubOnly: false, hovered: null, points: [], outline: null, source: 'x\n', target: { name: 'react' }, imageFor: () => null, isFirstVersion: () => true }
  const routing = createRouting({ cfg: { router: true, code_tiers: { router: {} } }, hub, spend: {}, readKey: () => 'k', stubs, activity: { start: () => () => {} }, landed: [], code: () => code, heard: () => '', log: r => logs.push(r),
    team: { job: () => null, cancel() {}, note: () => false, on: true, handOff: h => { handed.push(h); return { ok: true, summary: 'handed' } } } })
  stubs.add('router: make a weather app', ['DIRECT'])
  stubs.add('router: pull a live ten day forecast', ['HAND_OFF: Live forecast\nBRIEF: Ten days of Open-Meteo data.'])
  stubs.add('router: add a packing list', ['DIRECT'])
  const a = routing.build({ name: 'build', args: { instruction: 'make a weather app' }, via: 'google' })
  await sleep(10)
  const b = routing.build({ name: 'build', args: { instruction: 'pull a live ten day forecast' }, via: 'google' })
  const c = routing.build({ name: 'build', args: { instruction: 'add a packing list' }, via: 'google' })
  const [, rb, rc] = await Promise.all([a, b, c])
  assert.equal(handed.length, 1, 'waiting behind the first build is not a first version: handed off')
  assert.match(handed[0].brief, /Open-Meteo/); assert.match(handed[0].brief, /Asked in the same breath[^\n]*\n1\. add a packing list/)
  assert.equal(rb.summary, 'handed')
  assert.match(rc.summary, /^Dropped: handed to the background team together with this request/)
})

test('round trip through the real server: requests in a breath while the first version builds are built together: the first start again with the first newcomer, the rest as one next round', async () => {
  const FILE = body => `<<<<<<< FILE\n${body}>>>>>>> FILE\n`
  const host = await fakeHost(rec => (rec.model === 'fake-instant' ? { text: 'YES' } : { delay_ms: 300, text: FILE(`export default function App() { return <h1>${/Request: ([^\n]*)/.exec(rec.user)?.[1]?.slice(0, 20) || 'x'}</h1> }\n`) }))
  const S = await start(host, { escalate: { restart_window_ms: 8000 } })   // (a slow machine must not close the window under the test)
  const P = await page(S)
  try {
    const results = () => P.got.filter(m => m.type === 'result')
    const send = (name, instruction) => P.ws.send(JSON.stringify({ type: 'call', name, args: { instruction } }))
    send('build', 'make a weather app')
    await sleep(80)
    send('build', 'pull a live ten day forecast'); await sleep(30)
    send('build', 'add a packing list'); await sleep(30)
    send('quick_edit', 'make it blue')
    await P.wait(() => results().length >= 4, 20000)
    const builds = host.seen.filter(r => r.model === 'fake-builder').map(r => r.user.split('Request:').pop().trim())
    assert.match(builds.at(-2), /^2 requests[^\n]*\n1\. make a weather app\n2\. pull a live ten day forecast$/, 'started again once, with the first newcomer')
    assert.match(builds.at(-1), /^2 requests[^\n]*\n1\. add a packing list\n2\. make it blue$/, 'the rest, as one next round, on the builder')
    assert.equal(results().filter(r => /^Did 2 requests together/.test(r.summary)).length, 2, 'one line per round')
    assert.ok(P.got.some(m => m.type === 'code.note' && m.progress === true && /goes into the change in progress|goes in with the next change/.test(m.text)), 'one short line that they were taken in, in the working line and not a toast')
    assert.equal(P.got.filter(m => m.type === 'code.note' && /Got it/.test(m.text)).length <= 2, true, 'no pile of notes')
  } finally { P.ws.close(); S.server.close(); host.close() }
})

test('fix 1 (reproduced): a round stopped for a request taken back does not poison the round that runs next on the same object: it lands, and is reported as done', async () => {
  const { hub, calls } = rig({ ms: 60 })
  const ids = []
  const a = hub.call({ ...B('make a map'), onJob: id => ids.push(id) })
  const b = hub.call(B('add a title'))                 // one round [A, B], same breath
  await sleep(15)
  const c = hub.call(B('add a legend')); const d = hub.call(B('add a scale'))   // wait for the next round
  assert.ok(hub.cancelJob(ids[0], 'never mind the map'))   // past its first edit (not restartable): the whole round stops
  const [ra, rb, rc, rd] = await Promise.all([a, b, c, d])
  assert.equal(ra.ok, false); assert.match(ra.summary, /^Dropped: never mind the map/)
  assert.equal(rb.ok, false); assert.match(rb.summary, /Ask for it again/)
  assert.equal(calls.length, 2, 'the second round ran')
  assert.equal(rc.ok, true, rc.summary); assert.match(rc.summary, /^Did 2 requests together/); assert.doesNotMatch(rc.summary, /Dropped/)
  assert.equal(rd.ok, true, rd.summary); assert.doesNotMatch(rd.summary, /Dropped|Ask for it again/)
})

test('fix 2: a round is started again at most once, and a build that is past the window or well into its answer is never stopped', async () => {
  // three newcomers: the first restarts the round, the others wait for the next round
  const { hub, calls } = rig({ ms: 80, restartable: true })
  const a = hub.call(B('make a map')); await sleep(10)
  const b = hub.call(B('add a title')); await sleep(10)   // restart
  const c = hub.call(B('add a legend')); const d = hub.call(B('add a scale'))
  await Promise.all([a, b, c, d])
  assert.deepEqual(calls.map(x => x.args.instruction.split('\n').slice(1).join('|') || x.args.instruction), ['make a map', '1. make a map|2. add a title', '2 requests, asked in this order, to be done together as one change. Where they conflict, the later request wins.'.length ? '1. add a legend|2. add a scale' : ''], 'one stop, then the newcomers after the round')
  // the session's own rule: window and share of the answer
  const cfg = loadConfig(null)
  const s = new TargetSession({ cfg, target: TARGETS.react, spend: { check: () => null, add: () => {} }, readKey: () => 'k', send: () => {}, stubs: new Stubs(), stubOnly: true })
  s.current = { T0: performance.now(), t: {}, chars: 100 }
  assert.equal(s.restartable(), true, 'just started, little of the answer')
  s.current = { T0: performance.now() - 1500, t: {}, chars: 100 }
  assert.equal(s.restartable(), false, 'past the window')
  s.current = { T0: performance.now(), t: {}, chars: 5000 }
  assert.equal(s.restartable(), false, 'well into the answer')
  s.current = { T0: performance.now(), t: { first_edit_ms: 300 }, chars: 100 }
  assert.equal(s.restartable(), false, 'its first edit applied')
})

test('fix 2: a stopped model call is charged as an estimate against the daily stop and the ledger, and put in the transcript', async () => {
  const host = await fakeHost(() => ({ text: '<<<<<<< FILE\nexport default function App() { return null }\n>>>>>>> FILE\n', delay_ms: 400 }))
  process.env.SKYSPELL_SHOT_KEY = 'k'
  const cfg = loadConfig(null)
  const tier = { provider: 'fake', base_url: host.url, api_key_env: 'SKYSPELL_SHOT_KEY', model: 'm', usd_per_mtok_in: 1000, usd_per_mtok_out: 1000, extra: {} }
  cfg.code_tiers = { ...cfg.code_tiers, instant: tier, builder: tier, strong: tier, repair: tier, vision: tier }
  cfg.escalate = { ...cfg.escalate, first_render: 'builder', first_render_builder_effort: null }
  const spent = [], models = []
  const s = new TargetSession({ cfg, target: TARGETS.react, spend: { check: () => null, add: (p, usd, why) => spent.push({ p, usd, why }) }, readKey: () => 'k', send: () => {}, stubs: new Stubs(), stubOnly: false, onModel: r => models.push(r) })
  const run = s.edit('make a map of Paris', { tool: 'build' })
  await sleep(100)
  s.cancel('restarted with a newer request')
  const r = await run
  assert.equal(r.ok, false); assert.match(r.summary, /^Dropped: restarted/)
  assert.equal(spent.length, 1); assert.ok(spent[0].usd > 0); assert.match(spent[0].why, /stopped.*estimated/)
  assert.equal(models.length, 1); assert.equal(models[0].aborted, true); assert.equal(models[0].estimated, true)
  host.close()
})

test('fix 3: a restart reuses the plan already made for the round: the ladder\'s streak is put back, so the restart is not a repeat', () => {
  const L = new Ladder({})
  const p1 = L.plan({ instruction: 'make the pieces move', flagged: false })
  L.record(p1, { ok: true, summary: 'Done' }, 'builder')
  // the backstop reads a request unhappy with the last result as a repeat; it is the round's plan, made once
  const snap = L.snapshot()
  const p2 = L.plan({ instruction: 'it still doesn\'t move', flagged: undefined })
  assert.equal(p2.repeat, true); assert.equal(p2.ask, 2)
  L.record(p2, { ok: false, summary: 'Nothing changed: edits did not apply', detail: { failed: 'apply' } }, 'builder')   // the first try failed; the automatic retry is running...
  L.restore(snap)                                                    // ...and the round is stopped and starts again
  const again = L.plan({ instruction: 'it still doesn\'t move', flagged: undefined })
  assert.equal(again.ask, 2, 'the ask is counted once, not twice'); assert.equal(again.approach, p2.approach, 'the same rung it had, not the next one')
  assert.equal(L.streak.attempts.length, 1, 'the aborted attempt is not an attempt')
  // a streak that did not exist before the round is gone again
  const L2 = new Ladder({}); const snap2 = L2.snapshot(); L2.plan({ instruction: 'make a board', flagged: false }); L2.restore(snap2)
  assert.equal(L2.streak, null)
})

test('fix 2 and 3 together at the hub: the restart carries the round id and its count, and a request that asks again or the ladder\'s change is never folded into a restart', async () => {
  const seen = []
  const hub = new Hub(c => { seen.push({ roundId: c.roundId, restarts: c.restarts }); return new Promise(res => { hub.stop = r => res({ ok: false, summary: `Dropped: ${r}`, detail: { failed: 'cancelled' } }); setTimeout(() => res({ ok: true, summary: 'Done' }), 60) }) })
  hub.onStopRunning = r => hub.stop?.(r); hub.canRestart = () => true
  const a = hub.call(B('make a map')); await sleep(10)
  const b = hub.call(B('add a title'))
  await Promise.all([a, b])
  assert.equal(seen.length, 2); assert.equal(seen[0].roundId, seen[1].roundId); assert.deepEqual(seen.map(x => x.restarts), [0, 1])
  const h2 = new Hub(() => new Promise(res => setTimeout(() => res({ ok: true, summary: 'Done' }), 40))); h2.canRestart = () => true; h2.onStopRunning = () => { throw new Error('must not stop') }
  const x = h2.call(B('make a map')); await sleep(5)
  const y = h2.call(B('it still does not move', { repeat: true })); await Promise.all([x, y])
})

test('fix 4: a round of several requests is ONE landed change for the router and one Undo step, and its result is spoken once', async () => {
  const FILE = body => `<<<<<<< FILE\n${body}>>>>>>> FILE\n`
  const host = await fakeHost(rec => /^You are the router/.test(rec.system) ? { text: 'NONE: test' } : rec.model === 'fake-instant' ? { text: 'YES' } : { delay_ms: 150, text: FILE(`export default function App() { return <h1>${(/Request: ([^\n]*)/.exec(rec.user)?.[1] || '').slice(0, 12)}</h1> }\n`) })
  const tier = model => ({ provider: 'fake', base_url: host.url, api_key_env: 'SKYSPELL_SHOT_KEY', model, usd_per_mtok_in: 0, usd_per_mtok_out: 0, extra: {} })
  const S = await start(host, { router: true, escalate: { restart_window_ms: 0 }, code_tiers: { instant: tier('fake-instant'), builder: tier('fake-builder'), strong: tier('fake-strong'), vision: tier('fake-vision') } })
  const P = await page(S)
  try {
    const results = () => P.got.filter(m => m.type === 'result')
    const send = (name, args) => P.ws.send(JSON.stringify({ type: 'call', name, args }))
    send('build', { instruction: 'make a to-do list' }); await sleep(40)
    send('build', { instruction: 'add a header' }); send('build', { instruction: 'add a footer' }); send('build', { instruction: 'add a clock' })
    await P.wait(() => results().filter(r => r.name === 'build').length >= 4, 20000)
    const merged = results().filter(r => r.name === 'build' && r.detail?.round?.size === 3)
    assert.equal(merged.length, 3); assert.equal(merged.filter(r => /^Did 3 requests together/.test(r.summary)).length, 1, 'said once')
    // what the router is shown as recently landed: the first change, then ONE entry for the round
    P.ws.send(JSON.stringify({ type: 'call', name: 'change_of_mind', args: { words: 'never mind' } }))
    await P.wait(m => m.type === 'result' && m.name === 'change_of_mind', 10000)
    const router = host.seen.filter(r => /^You are the router/.test(r.system)).at(-1).user
    const landed = router.split('\n').filter(l => /^- c\d+: landed/.test(l))
    assert.equal(landed.length, 2, router)
    assert.match(landed[1], /3 requests together: 1\. add a header 2\. add a footer 3\. add a clock/)
    // one Undo takes the round back; the change before it is still there
    send('undo', {}); await P.wait(m => m.type === 'result' && m.name === 'undo', 10000)
    assert.match(P.sources.at(-1), /make a to-do/)
  } finally { P.ws.close(); S.server.close(); host.close() }
})

test('fix 5: the round event is written to the session transcript: which requests, and how many starts', async () => {
  const FILE = body => `<<<<<<< FILE\n${body}>>>>>>> FILE\n`
  const conductor = rec => rec.messages.at(-1).role === 'tool' ? { text: 'Done.' } : { calls: ['add a header', 'add a footer', 'add a clock'].map(instruction => ({ name: 'build', args: { instruction, repeat: false } })) }
  const host = await fakeHost(rec => rec.model === 'fake-conductor' ? conductor(rec) : rec.model === 'fake-instant' ? { text: 'YES' } : { text: FILE('export default function App() { return <h1>Page</h1> }\n') })
  const tier = model => ({ provider: 'fake', base_url: host.url, api_key_env: 'SKYSPELL_SHOT_KEY', model, usd_per_mtok_in: 0, usd_per_mtok_out: 0, extra: {} })
  const S = await start(host, { conductor: { ...tier('fake-conductor'), temperature: 0.2, max_tokens: 500 }, code_tiers: { instant: tier('fake-instant'), builder: tier('fake-builder'), strong: tier('fake-strong'), vision: tier('fake-vision') } })
  const P = await page(S)
  try {
    P.ws.send(JSON.stringify({ type: 'typed', text: 'do three things to the page' }))
    await P.wait(m => m.type === 'result' && m.name === 'build', 20000)
    await sleep(300)
    const dir = path.join(S.state, 'sessions')
    const lines = fs.readdirSync(dir).flatMap(f => fs.readFileSync(path.join(dir, f), 'utf8').split('\n')).filter(Boolean).map(l => JSON.parse(l))
    const rounds = lines.filter(l => l.kind === 'round')
    assert.ok(rounds.length >= 1, JSON.stringify(lines.map(l => l.kind)))
    assert.deepEqual(rounds.map(r => r.requests[0].instruction), ['add a header', 'add a footer', 'add a clock'].slice(0, rounds.length)); assert.ok(rounds.every(r => r.restarts === 0 && r.n > 0))
  } finally { P.ws.close(); S.server.close(); host.close() }
})

test('fix 3 through the server: a round stopped during the automatic strong retry starts again at the builder, not as an asked-again second try', async () => {
  const FILE = body => `<<<<<<< FILE\n${body}>>>>>>> FILE\n`
  let n = 0
  const host = await fakeHost(rec => {
    if (rec.model === 'fake-instant') return { text: 'YES' }
    if (rec.model === 'fake-builder') return ++n <= 2 ? { text: '<<<<<<< SEARCH\nnothing like this\n=======\nx\n>>>>>>> REPLACE\n' } : { text: FILE('export default function App() { return <h1>Built</h1> }\n') }
    return { delay_ms: 1500, text: FILE('export default function App() { return <h1>Strong</h1> }\n') }   // the automatic retry
  })
  const tier = model => ({ provider: 'fake', base_url: host.url, api_key_env: 'SKYSPELL_SHOT_KEY', model, usd_per_mtok_in: 0, usd_per_mtok_out: 0, extra: {} })
  const S = await start(host, { escalate: { first_render: 'builder', first_render_builder_effort: null, restart_window_ms: 8000 }, code_tiers: { instant: tier('fake-instant'), builder: tier('fake-builder'), strong: tier('fake-strong'), vision: tier('fake-vision') } })
  const P = await page(S)
  try {
    const first = new Promise(res => { P.ws.send(JSON.stringify({ type: 'call', name: 'build', args: { instruction: 'make a board' } })); P.wait(m => m.type === 'result' && m.name === 'build', 20000).then(res) })
    await sleep(500)   // (both builder tries failed; the automatic retry is under way)
    P.ws.send(JSON.stringify({ type: 'call', name: 'build', args: { instruction: 'and make it bigger' } }))
    const r = await first
    const models = host.seen.filter(x => x.model !== 'fake-instant').map(x => x.model)
    assert.ok(r.ok, r.summary)
    assert.ok(host.seen.filter(x => x.model === 'fake-strong').length >= 1, 'the automatic retry had started')
    assert.match(r.summary, /^Did 2 requests together/)
    assert.doesNotMatch(r.summary, /Asked a \w+ time/, 'not read as a second ask')
    assert.equal(models.at(-1), 'fake-builder', models.join())
  } finally { P.ws.close(); S.server.close(); host.close() }
})

test('a request held for a demonstration\'s account is in the hub\'s work list and the waiting count, and a "never mind" can drop it', async () => {
  const { hub, notes } = rig()
  const held = hub.hold({ id: 'c9', name: 'build', args: { instruction: 'make the map bigger' } })
  assert.deepEqual(hub.work().map(j => [j.name, j.state, j.instruction]), [['build', 'waiting', 'make the map bigger']])
  assert.equal(hub.waitingCount(), 1); assert.equal(notes.at(-1).count, 1)
  assert.ok(hub.cancelJob(held.job.id, 'the user changed their mind')); assert.equal(held.job.dropped, 'the user changed their mind')
  held.release()
  assert.equal(hub.waitingCount(), 0); assert.deepEqual(hub.work(), [])
  // Stop everything marks it dropped as well
  const h2 = hub.hold({ id: 'c10', name: 'build', args: { instruction: 'x' } }); hub.cancel('the user pressed Stop everything')
  assert.equal(h2.job.dropped, 'the user pressed Stop everything')
})

test('a demonstration\'s change is a barrier on the queue, never merged: requests that arrive while it runs form their own round after it', async () => {
  const { hub, calls } = rig()
  const d = hub.call({ name: 'demo_fix', args: { instruction: 'fix what the demonstration shows', key: 'd1' }, via: 'auto' }); await sleep(10)
  const a = hub.call(B('add a title')); const b = hub.call(B('add a footer'))
  await Promise.all([d, a, b])
  assert.deepEqual(calls.map(c => c.name), ['demo_fix', 'build'], 'its own call first, the two requests together after it')
  assert.equal(calls[0].args.key, 'd1'); assert.match(calls[1].args.instruction, /\n1\. add a title\n2\. add a footer$/)
})
