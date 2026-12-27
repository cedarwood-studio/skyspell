// A first version is never handed to the background team; its reasoning effort is a config value on either tier; the
// time a background job reports counts from the hand-off. No model is called.
import test from 'node:test'
import assert from 'node:assert/strict'
import os from 'node:os'
import { Hub } from '../src/live/hub.ts'
import { Stubs, firstEffort, withEffort, TargetSession, chooseTier } from '../src/pipeline/edit-session.ts'
import { loadConfig, TARGETS } from '../src/server/server.ts'
import { createRouting } from '../src/pipeline/router-run.ts'
import { clock } from '../src/clock.ts'
import { Team } from '../src/agents/team.ts'
import { ESCALATE_DEFAULTS } from '../src/pipeline/escalate.ts'

const sleep = ms => new Promise(r => setTimeout(r, ms))

function rig({ first, teamOn = true }) {
  const logs = [], handed = [], ran = []
  const hub = new Hub(async call => {
    ran.push(call.args.instruction)
    const stopped = await new Promise(r => { hub.onStopRunning = r; setTimeout(() => r(null), 150) })
    return stopped ? { ok: false, summary: `Dropped: ${stopped}; nothing changed` } : { ok: true, summary: 'Done: made 3 edits to the app.' }
  })
  const stubs = new Stubs()
  const code = { stubOnly: false, hovered: null, points: [], outline: null, source: 'x\n', target: { name: 'react' }, imageFor: () => null, isFirstVersion: () => first }
  const routing = createRouting({ cfg: { router: true, code_tiers: { router: {} } }, hub, spend: {}, readKey: () => 'k', stubs, activity: { start: () => () => {} }, landed: [], code: () => code, heard: () => '', log: rec => logs.push(rec),
    team: { job: () => null, cancel: () => {}, note: () => false, on: teamOn, handOff: h => { handed.push(h); return { ok: true, summary: 'handed' } } } })
  return { routing, stubs, handed, ran, logs, hub }
}
const WEATHER = 'a 10-day weather forecast for a chosen city next to a packing list that changes with the days you select'

test('first version: a HAND_OFF verdict starts no team job; the direct build carries on, and the verdict and the dropped brief stay in the record', async () => {
  const { routing, stubs, handed, ran, logs, hub } = rig({ first: true })
  stubs.add(`router: ${WEATHER}`, ['HAND_OFF: Weather forecast with packing list\nBRIEF: Use a public weather API for ten days.'])
  const r = await routing.build({ name: 'build', args: { instruction: WEATHER }, via: 'google' })
  assert.equal(r.ok, true, r.summary)
  assert.match(r.summary, /^Done/)
  assert.deepEqual(handed, [], 'no team job')
  assert.deepEqual(ran, [WEATHER])
  assert.equal(r.detail.router.verdict, 'hand_off', 'the verdict is kept')
  assert.equal(r.detail.router.first_version, true)
  assert.match(r.detail.router.note, /first version is never handed to the background team/)
  assert.match(r.detail.router.dropped_brief, /public weather API/)
  assert.match(logs.find(l => l.kind === 'router').text, /^HAND_OFF: Weather/, 'the router\'s own answer is in the log')
  assert.equal(hub.jobs.size, 0)
})

test('later requests on an existing app are handed off as before, and the first version rule does not stop a CANCEL', async () => {
  const { routing, stubs, handed, ran } = rig({ first: false })
  stubs.add(`router: ${WEATHER}`, ['HAND_OFF: Weather forecast\nBRIEF: Use a public weather API.'])
  const r = await routing.build({ name: 'build', args: { instruction: WEATHER }, via: 'google' })
  assert.equal(r.summary, 'handed')
  assert.equal(handed.length, 1); assert.match(handed[0].brief, /public weather API/)
  assert.equal(r.detail?.router?.verdict, 'hand_off')
  void ran
})

test('DIRECT on a first version is untouched', async () => {
  const { routing, stubs } = rig({ first: true, teamOn: false })
  stubs.add('router: make a timer', ['DIRECT'])
  const r = await routing.build({ name: 'build', args: { instruction: 'make a timer' }, via: 'google' })
  assert.equal(r.detail.router.verdict, 'direct'); assert.ok(!r.detail.router.first_version)
})

test('first version with the team off: the first-version note replaces the team-off note, and the build carries on', async () => {
  const { routing, stubs, handed } = rig({ first: true, teamOn: false })
  stubs.add('router: make a chess game', ['HAND_OFF: Chess\nBRIEF: Full rules.'])
  const r = await routing.build({ name: 'build', args: { instruction: 'make a chess game' }, via: 'google' })
  assert.match(r.summary, /^Done/); assert.deepEqual(handed, [])
  assert.match(r.detail.router.note, /first version is never handed/); assert.doesNotMatch(r.detail.router.note, /team is off/)
  // an existing app with the team off keeps the old note
  const b = rig({ first: false, teamOn: false })
  b.stubs.add('router: make a chess game', ['HAND_OFF: Chess\nBRIEF: Full rules.'])
  const r2 = await b.routing.build({ name: 'build', args: { instruction: 'make a chess game' }, via: 'google' })
  assert.match(r2.detail.router.note, /background team is off; kept the direct build/)
})

test('a second request spoken while the first build runs is not a first version: its hand off goes through (review finding 1)', async () => {
  const { routing, stubs, handed, ran } = rig({ first: true })   // (the app is still blank while the first build runs)
  stubs.add('router: make a weather app', ['DIRECT'])
  stubs.add('router: pull a live 10-day forecast with a packing list', ['HAND_OFF: Live forecast\nBRIEF: Ten days of Open-Meteo data and a packing list.'])
  const a = routing.build({ name: 'build', args: { instruction: 'make a weather app' }, via: 'google' })
  await sleep(10)
  const b = await routing.build({ name: 'build', args: { instruction: 'pull a live 10-day forecast with a packing list' }, via: 'google' })
  assert.equal(handed.length, 1, 'handed off, not dropped as a first version'); assert.match(handed[0].brief, /Open-Meteo/)
  assert.equal(b.summary, 'handed')
  assert.ok((await a).ok, 'the first build is untouched')
  assert.deepEqual(ran, ['make a weather app'], 'the handed-off request was never built directly')
})

test('one test for "nothing built yet" on every app kind: the tier choice, the ladder and the router agree on a blank page, and not on an app', async () => {
  const cfg = loadConfig(null)
  for (const [name, target] of Object.entries(TARGETS)) {
    const mk = src => new TargetSession({ cfg, target, spend: { check: () => null, add: () => {} }, readKey: () => 'k', send: () => {}, stubs: new Stubs(), stubOnly: true }, src)
    const blank = mk(undefined)
    assert.equal(blank.isFirstVersion(), true, `${name}: a blank page is a first version`)
    const r = await blank.edit('make a game', { tool: 'build' })
    assert.match(r.detail.t.route, /^nothing built yet/, `${name}: the tier choice sees a blank page (${r.detail.t.route})`)
    const built = mk(blank.source + '\n<!-- built -->')
    assert.equal(built.isFirstVersion(), false, name)
    const r2 = await built.edit('make a game', { tool: 'build' })
    assert.doesNotMatch(r2.detail.t.route, /^nothing built yet/, name)
    // chooseTier fed the prepared starter agrees; the raw starter is what used to be compared
    assert.equal(chooseTier('build', 'x', { source: blank.source, starter: blank.prepare(target.starter) }).tier, 'strong')
  }
})

test('the first-version effort takes effect for every config shape and is recorded on the edit (review finding 3)', async () => {
  const P = { base_url: 'https://openrouter.ai/api/v1', model: 'm' }
  assert.deepEqual(withEffort(P, 'off').extra.reasoning, { enabled: false }, 'OpenRouter with no reasoning setting')
  assert.deepEqual(withEffort(P, 'low').extra.reasoning, { effort: 'low' })
  const T = { base_url: 'https://api.example.com/v1', model: 'm', reasoning_effort: 'high' }
  assert.equal(withEffort(T, 'low').reasoning_effort, 'low', 'a top-level reasoning_effort is replaced')
  assert.ok(!('reasoning_effort' in withEffort(T, 'off')), 'off asks for none')
  assert.equal(withEffort({ base_url: 'https://api.example.com/v1' }, 'medium').reasoning_effort, 'medium')
  for (const shape of [{}, { reasoning_effort: 'high' }, { extra: { reasoning: { enabled: false } } }]) {
    const cfg = loadConfig(null)
    cfg.escalate = { ...cfg.escalate, first_render: 'builder', first_render_builder_effort: 'low' }
    cfg.code_tiers = { ...cfg.code_tiers, builder: { ...cfg.code_tiers.builder, base_url: 'https://api.example.com/v1', reasoning_effort: undefined, ...shape } }
    const s = new TargetSession({ cfg, target: TARGETS.react, spend: { check: () => null, add: () => {} }, readKey: () => 'k', send: () => {}, stubs: new Stubs(), stubOnly: true })
    const r = await s.edit('make a game', { tool: 'build' })
    assert.equal(r.detail.t.effort, 'low', JSON.stringify(shape)); assert.equal(r.detail.t.tier, 'builder')
  }
})

test('first render effort: a config value for each tier; off turns reasoning off; anything else is ignored', () => {
  assert.equal(ESCALATE_DEFAULTS.first_render, 'builder'); assert.equal(ESCALATE_DEFAULTS.first_render_builder_effort, 'medium')
  assert.equal(firstEffort({ first_render_effort: 'medium' }, 'strong'), 'medium')
  assert.equal(firstEffort({ first_render_effort: 'medium' }, 'builder'), null, 'each tier has its own setting')
  assert.equal(firstEffort({ first_render_builder_effort: 'off' }, 'builder'), 'off')
  assert.equal(firstEffort({ first_render_builder_effort: 'extreme' }, 'builder'), null)
  assert.equal(firstEffort({}, 'strong'), null)
  const P = { model: 'm', extra: { provider: { sort: 'throughput' }, reasoning: { enabled: false } } }
  assert.deepEqual(withEffort(P, 'high').extra.reasoning, { effort: 'high' }, 'effort replaces enabled:false')
  assert.deepEqual(withEffort({ ...P, extra: { reasoning: { effort: 'low', max_tokens: 5 } } }, 'off').extra.reasoning, { max_tokens: 5, enabled: false })
  assert.equal(withEffort(P, 'low').extra.provider.sort, 'throughput'); assert.deepEqual(P.extra.reasoning, { enabled: false }, 'the tier itself is not changed')
})

test('durations: seconds below a minute carry no "0 min"; a 137 s job reads 2 min 17 s', () => {
  assert.equal(clock(17000), '17 s')
  assert.equal(clock(137000), '2 min 17 s')
  assert.equal(clock(59600), '1 min 0 s')
  assert.equal(clock(120000), '2 min 0 s')
  assert.doesNotMatch(clock(17000), /min/)
})

test('a job that waited for room reports the whole wait from the hand-off, and how long it ran', () => {
  const recs = []
  const team = new Team({ cfg: {}, stateDir: os.tmpdir(), activity: { start: () => () => {}, endGroup: () => {} }, toPage: () => {}, log: r => recs.push(r), announce: () => {} })
  team.show = () => {}
  const now = Date.now()
  // handed off 137 s ago; the machine had no room for 120 s, then it ran 17 s (the session record of 2026-12-22)
  const j = { id: 't1', at: now - 137000, started: now - 17000, squares: new Map(), events: { agents: new Map() }, tools: [], title: 't', code: {}, dir: os.tmpdir() }
  team.current = j
  team.finish(j, { ok: false, why: 'stopped', cancelled: true })
  const end = recs.find(r => r.op === 'end')
  assert.equal(end.secs, 137); assert.equal(end.waited_s, 120)
})
