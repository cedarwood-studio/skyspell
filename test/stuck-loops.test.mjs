// A loop an app left running, and what the pipeline says about it. In a session building a three.js scene, an edit
// removed the code that created an object but left the animation loop using it: the loop booked its next frame and
// then threw, inside an effect that therefore never gave React its cleanup. Rolled back, undone, redone, the frame kept
// that loop (and its renderer) alive, and every later version was charged with its error; the stale error was also
// fed into the next request. Here: the frame stops a loop at its first error and says whose error it was, the server
// gives a fresh frame when it puts a version back after the frame threw, and only the error of the version on screen
// is carried forward. Also: why a model stopped is recorded and a cut-off answer is said as such; a change inside a
// canvas is not reported as not done; a router AMEND of the background job on a build is a note, not a second build.
// The browser part needs Playwright (PLAYWRIGHT_CORE), like browser.test.mjs; SKYSPELL_BROWSERS picks the browsers.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { TargetSession, Stubs } from '../src/pipeline/edit-session.ts'
import { streamChat } from '../src/pipeline/models.ts'
import { judgeRules } from '../src/pipeline/check.ts'
import { Hub } from '../src/live/hub.ts'
import { createRouting } from '../src/pipeline/router-run.ts'
import { loadConfig, makeServer } from '../src/server/server.ts'
import react from '../src/targets/react.ts'
import { fakeHost } from './fake-host.mjs'
import { start, page } from './fake-page.mjs'

const sleep = ms => new Promise(r => setTimeout(r, ms))
const sr = (a, b) => `<<<<<<< SEARCH\n${a}\n=======\n${b}\n>>>>>>> REPLACE\n`

// a session with a stand-in page: renders fail where the source says BROKEN; the outline is each line as a text, or a
// fixed one (canvas) when given
function session(source, { outline = null } = {}) {
  const s = new TargetSession({ cfg: loadConfig(null), target: react, spend: { check: () => null, add: () => {} }, readKey: () => 'k', send: () => {}, stubs: new Stubs(), stubOnly: true }, source)
  const sent = []
  s.send = m => {
    sent.push(m)
    if (m.type !== 'code.source' || !m.final) return
    const lines = m.source.split('\n').filter(Boolean)
    const o = outline ? outline(m.source) : { text: `window 800x600\n${lines.map((l, i) => `#${i + 1} text "${l}"`).join('\n')}`, vis: m.source, count: lines.length, errors: [] }
    setTimeout(() => s.rendered(/BROKEN/.test(m.source) ? { n: m.n, ok: false, error: { kind: 'runtime', message: 'ball is not defined' } } : { n: m.n, ok: true, t: {} }), 3)
    setTimeout(() => s.outlined({ n: m.n, ...o }), 6)
  }
  return { s, sent }
}
const finals = sent => sent.filter(m => m.type === 'code.source' && m.final)

test('B: only the error of the version on screen is carried into the next request; a version put back clears it', async () => {
  const { s } = session('A\nB\nC\n')
  s.stubs.add('one', [sr('B', 'B1')])
  assert.equal((await s.edit('one', { tool: 'build' })).ok, true)
  const shown = s.shownN
  // an error from a timer an earlier version started, and one reported for a version before the one on screen
  s.runtimeError('ball is not defined', { n: shown - 1, stale: true })
  assert.equal(s.lastError, null, 'a stale error is not this version\'s')
  s.runtimeError('ball is not defined', { n: shown - 1 })
  assert.equal(s.lastError, null, 'an error of an earlier version is not this version\'s')
  s.runtimeError('track is not defined', { n: shown })
  assert.equal(s.lastError, 'track is not defined', 'the version on screen threw: carried into the next request')
  // undo puts a version back: the error goes with the version it belonged to, also when it is reported late
  await s.undo()
  s.runtimeError('track is not defined', { n: shown })
  assert.equal(s.lastError, null)
  // and the next request is not asked to guard against it
  const prompts = []
  const call = s.callModel.bind(s)
  s.callModel = (i, p, prompt, ...rest) => { prompts.push(prompt); return call(i, p, prompt, ...rest) }
  s.stubs.add('two', [sr('B', 'B2')])
  await s.edit('two', { tool: 'build' })
  assert.doesNotMatch(prompts[0], /The app currently shows this error/)
  // a failed change rolled back: the error it threw goes with it
  s.stubs.add('three', [sr('B2', 'BROKEN')])
  const r = await s.edit('three', { tool: 'build' })
  assert.equal(r.ok, false); assert.match(r.summary, /put back/)
  s.runtimeError('ball is not defined', { n: s.shownN - 1 })
  assert.equal(s.lastError, null)
})

test('A: a version put back after the frame threw gets a fresh frame; one that threw nothing keeps its frame and state', async () => {
  const { s, sent } = session('A\nB\nC\n')
  s.stubs.add('one', [sr('B', 'B1')])
  await s.edit('one', { tool: 'build' })
  await s.undo()
  assert.equal(finals(sent).at(-1).fresh, undefined, 'nothing threw: the frame is kept')
  await s.redo()
  // a change whose version throws and is rolled back
  s.stubs.add('two', [sr('B1', 'BROKEN')])
  assert.equal((await s.edit('two', { tool: 'build' })).ok, false)
  const back = finals(sent).at(-1)
  assert.equal(back.reason, 'revert'); assert.equal(back.fresh, true)
  // the next change is shown in that fresh frame as usual
  s.stubs.add('three', [sr('B1', 'B3')])
  assert.equal((await s.edit('three', { tool: 'build' })).ok, true)
  assert.equal(finals(sent).at(-1).fresh, undefined)
  // a late error after a change, then undo away from that version: a fresh frame
  s.runtimeError('loop broke', { n: s.shownN })
  await s.undo()
  assert.equal(finals(sent).at(-1).fresh, true)
  await s.redo()
  assert.equal(finals(sent).at(-1).fresh, undefined, 'once fresh, clean until it throws again')
})

test('C: the edit of a 3D scene shows no partial versions; other apps still do', async () => {
  const gl = "import * as THREE from 'https://esm.sh/three@0.160.0'\nconst r = new THREE.WebGLRenderer()\nA\nB\n"
  const { s, sent } = session(gl)
  s.cfg.code_progressive = true
  s.stubs.add('two edits', [sr('A', 'A1') + sr('B', 'B1')])
  assert.equal((await s.edit('two edits', { tool: 'build' })).ok, true)
  assert.equal(sent.filter(m => m.type === 'code.source' && !m.final).length, 0)
  const p = session('A\nB\n')
  p.s.cfg.code_progressive = true
  p.s.stubs.add('two edits', [sr('A', 'A1') + sr('B', 'B1')])
  await p.s.edit('two edits', { tool: 'build' })
  assert.ok(p.sent.some(m => m.type === 'code.source' && !m.final))
})

test('C and D: every kind is told to end statements with semicolons and to stop loops and WebGL contexts in cleanup', async () => {
  for (const name of ['react', 'preact', 'alpine', 'hotwire', 'plain']) {
    const t = (await import(`../src/targets/${name}.ts`)).default
    assert.match(t.system, /end every statement with a semicolon, and never start a line with \( or \[/, name)
    assert.match(t.system, /renderer\.forceContextLoss\(\)/, name)
    assert.match(t.system, /cancelAnimationFrame/, name)
  }
})

test('E: why the model stopped is recorded (no content); an answer that ends without its closing marker is said to be cut off', async () => {
  const half = '<<<<<<< FILE\nimport React from \'react\'\nexport default function App() {\n'
  const host = await fakeHost(() => ({ text: half, finish: { finish_reason: 'length', native_finish_reason: 'max_tokens', provider: 'SomeHost' }, completion_tokens_details: { reasoning_tokens: 7, note: 'x' } }))
  try {
    // streamChat itself
    const r = await streamChat({ base_url: host.url, model: 'm' }, 'k', [{ role: 'system', content: 's' }, { role: 'user', content: 'x' }], () => {})
    assert.deepEqual(r.finish, { reason: 'length', native: 'max_tokens', provider: 'SomeHost', details: { reasoning_tokens: 7 } })
    // through the pipeline: the model record carries it, the result says cut off, and the whole-file retry ran
    const { s } = session('A\nB\n')
    s.stubOnly = false
    for (const k of Object.keys(s.cfg.code_tiers)) Object.assign(s.cfg.code_tiers[k], { base_url: host.url, usd_per_mtok_in: 0, usd_per_mtok_out: 0, extra: {} })
    const recs = []
    s.onModel = rec => recs.push(rec)
    const res = await s.edit('make a scene', { tool: 'build' })
    assert.equal(res.ok, false)
    assert.match(res.summary, /^Nothing changed: the edit model's answer was cut off before it finished \(it reached its output limit\), on the second try too\./)
    assert.equal(recs.length, 2, 'one automatic retry')
    for (const rec of recs) {
      assert.equal(rec.finish_reason, 'length'); assert.equal(rec.native_finish_reason, 'max_tokens'); assert.equal(rec.provider_served, 'SomeHost')
      assert.deepEqual(rec.completion_tokens_details, { reasoning_tokens: 7 }); assert.equal(rec.unfinished, true)
    }
    assert.equal(s.source, 'A\nB\n')
  } finally { host.close() }
  // an edit that does not apply is still said as before
  const { s } = session('A\nB\n')
  s.stubs.add('nope', [sr('ZZZ', 'Y'), sr('ZZZ', 'Y')])
  assert.match((await s.edit('nope', { tool: 'build' })).summary, /^Nothing changed: the edit did not apply\./)
})

test('E: an answer the model ended itself (finish "stop") without its closing marker is not said to be cut off', async () => {
  const half = '<<<<<<< FILE\nimport React from \'react\'\nexport default function App() {\n'
  const host = await fakeHost(() => ({ text: half, finish: { finish_reason: 'stop' } }))
  try {
    const { s } = session('A\nB\n')
    s.stubOnly = false
    for (const k of Object.keys(s.cfg.code_tiers)) Object.assign(s.cfg.code_tiers[k], { base_url: host.url, usd_per_mtok_in: 0, usd_per_mtok_out: 0, extra: {} })
    const res = await s.edit('make a scene', { tool: 'build' })
    assert.equal(res.ok, false)
    assert.doesNotMatch(res.summary, /cut off/)
    assert.match(res.summary, /^Nothing changed: the edit did not apply\./)
  } finally { host.close() }
})

test('F: a canvas on the page does not excuse an empty state still showing after a request to add data', () => {
  const page = { text: 'window 800x600\n#1 heading "Runs"\n#2 canvas (drawn by script)\n#3 text "No runs logged yet"', vis: 'same', count: 3, errors: [] }
  assert.equal(judgeRules({ tool: 'build', instruction: 'add some sample runs', before: page, after: page }).verdict, 'unsure')
})

test('F: a change inside a canvas is applied and said to be unconfirmed, never "not done"', async () => {
  const canvas = { text: 'window 800x600\n#1 canvas (drawn by script)\n#2 text "Drag to orbit"', vis: 'same', count: 2, errors: [] }
  assert.deepEqual(judgeRules({ tool: 'quick_edit', instruction: 'make the snow chunkier', before: canvas, after: canvas }), { verdict: 'ok', kind: 'canvas' })
  assert.deepEqual(judgeRules({ tool: 'build', instruction: 'make the house red', before: canvas, after: canvas }), { verdict: 'ok', kind: 'canvas' })
  const plain = { text: 'window 800x600\n#1 text "Hello"', vis: 'same', count: 1, errors: [] }
  assert.equal(judgeRules({ tool: 'quick_edit', instruction: 'make it red', before: plain, after: plain }).verdict, 'fail', 'without a canvas, as before')
  // through the pipeline
  const { s } = session('A\nB\n', { outline: () => canvas })
  await s.load('A\nB\n'); await sleep(20)
  s.stubs.add('make the snow chunkier', [sr('B', 'B1')])
  const r = await s.edit('make the snow chunkier', { tool: 'quick_edit' })
  assert.equal(r.ok, true, r.summary)
  assert.match(r.summary, /^Done: made 1 edit to the app\. The change is inside a canvas, which the outline cannot read, so it was applied but could not be confirmed on screen\./)
  assert.equal(r.detail.attempts.length, 1, 'no second try')
})

test('G: a build the router reads as a correction of the background job is passed to it, and no second build runs', async () => {
  const notes = [], logs = [], ran = []
  let stopRunning = null
  const hub = new Hub(async call => {
    ran.push(call.args.instruction)
    const stopped = await new Promise(r => { stopRunning = r; setTimeout(() => r(null), 400) })
    return stopped ? { ok: false, summary: `Dropped: ${stopped}; nothing changed` } : { ok: true, summary: 'Done: made 3 edits to the app.' }
  })
  hub.onStopRunning = reason => stopRunning?.(reason)
  const stubs = new Stubs()
  const code = { stubOnly: false, hovered: null, points: [], outline: null, source: 'x\n', target: { name: 'react' }, imageFor: () => null }
  let job = { id: 't1', instruction: 'Build a gingerbread house', ms: 20000, state: 'running' }
  const routing = createRouting({ cfg: { router: true, code_tiers: { router: {} } }, hub, spend: {}, readKey: () => 'k', stubs, activity: { start: () => () => {} }, landed: [], code: () => code, heard: () => '', log: rec => logs.push(rec),
    team: { job: () => job, cancel: () => {}, note: t => { notes.push(t); return true }, on: true, handOff: () => ({ ok: true, summary: 'handed' }) } })
  stubs.add('router: add sparkles', ['AMEND: t1: Build a gingerbread house with sparkles'])
  const r = await routing.build({ name: 'build', args: { instruction: 'add sparkles' }, via: 'google' })
  assert.equal(r.ok, true, r.summary)
  assert.match(r.summary, /^Passed to the background team as a correction to its job: "Build a gingerbread house with sparkles"/)
  assert.deepEqual(notes, ['Build a gingerbread house with sparkles'])
  assert.equal(r.detail.router.verdict, 'amend'); assert.ok(r.detail.team, 'a note changes nothing yet: not counted as landed')
  assert.equal(hub.jobs.size, 0)
  // the router's own reply is in the log, so a hand-over can be checked
  assert.equal(logs.at(-1).kind, 'router'); assert.match(logs.at(-1).text, /^AMEND: t1: /)
  // an AMEND naming something that is not the background job leaves the build alone; so does DIRECT
  stubs.add('router: add snow', ['AMEND: j9: add snow'])
  assert.match((await routing.build({ name: 'build', args: { instruction: 'add snow' }, via: 'google' })).summary, /^Done/)
  job = null
  stubs.add('router: add stars', ['AMEND: t1: add stars'])
  assert.match((await routing.build({ name: 'build', args: { instruction: 'add stars' }, via: 'google' })).summary, /^Done/)
  assert.equal(notes.length, 1)
  // a router that fails is logged too
  const failing = createRouting({ cfg: { router: true, code_tiers: { router: { provider: 'p', model: 'm' } } }, hub, spend: { check: () => 'over the daily stop' }, readKey: () => 'k', stubs: new Stubs(), activity: { start: () => () => {} }, landed: [], code: () => code, heard: () => '', log: rec => logs.push(rec), team: null })
  await failing.build({ name: 'build', args: { instruction: 'add moon' }, via: 'google' })
  assert.match(logs.at(-1).error, /over the daily stop/)
})

test('G: a job that has already given its answer takes no note, so the router keeps the direct build', async () => {
  const { Team } = await import('../src/agents/team.ts')
  const team = new Team({ cfg: {}, stateDir: os.tmpdir(), activity: { start: () => () => {}, endGroup: () => {} }, toPage: () => {}, log: () => {} })
  // between the session's result and its process closing, the job is still current, but a note would never be read
  team.current = { id: 't1', notes: [], state: 'running', proc: null, brief: 'b', events: { result: { ok: true, text: 'done' } } }
  assert.equal(team.note('add sparkles'), false)
  team.current.events.result = null
  assert.equal(team.note('add sparkles'), true, 'a job still working takes it')
})

// ---------- a page that comes back (the server's resume path, a reload, a saved app loaded) ----------
// The frame names each error with the render number of the version that threw. A version the server sends after the
// page comes back (or after an earlier app is loaded) must be numbered past every version the frame has shown, or an
// error from the app that was on screen before is charged to the one now, carried into the next request and repaired.
test('A and B through the server: after a page comes back or a saved app is loaded, an error of the version before is not charged to the one now', async () => {
  const prompts = []
  const app = w => `import React from 'react'\n\nexport default function App() {\n  return <div className="panel"><h1>${w}</h1></div>\n}\n`
  const host = await fakeHost(rec => {
    prompts.push(rec.user)
    if (/^You are the router/.test(rec.system)) return { text: 'DIRECT' }
    if (rec.model === 'fake-instant') return { text: 'YES' }
    return { text: `<<<<<<< FILE\n${app(/Request: (.*)$/m.exec(rec.user)?.[1] || 'x')}>>>>>>> FILE\n` }
  })
  const S = await start(host)
  const finalsOf = P => P.got.filter(m => m.type === 'code.source' && m.final)
  const build = async (P, instruction) => {
    const n = P.got.filter(m => m.type === 'result').length
    P.ws.send(JSON.stringify({ type: 'call', name: 'build', args: { instruction } }))
    await P.wait(() => P.got.filter(m => m.type === 'result').length > n, 15000)
    return P.got.filter(m => m.type === 'result')[n]
  }
  // the frame reports an error of the version it showed before (n), then the next request must not carry it
  const oldError = async (P, n, message) => {
    P.ws.send(JSON.stringify({ type: 'code.error', error: { kind: 'runtime', message }, count: 1, n }))
    await sleep(100)
    prompts.length = 0
    assert.ok((await build(P, 'make it blue')).ok)
    assert.ok(!prompts.some(p => p.includes(message)), `${message}: charged to the version now on screen`)
  }
  let A, B, C
  try {
    A = await page(S)
    for (const w of ['one', 'two']) assert.ok((await build(A, w)).ok)
    let before = finalsOf(A).at(-1).n
    // 1. the socket drops and the page comes back with its token, its frame kept
    const token = A.resume
    await new Promise(r => { A.ws.on('close', r); A.ws.close() })
    await sleep(100)
    B = await page(S, { resume: token, source: A.sources.at(-1) })
    await B.wait(m => m.type === 'code.source' && m.final)
    assert.ok(finalsOf(B)[0].n > before, 'resumed: numbered past what the frame showed')
    await oldError(B, before, 'resumed loop broke')
    // 2. a saved app is loaded into the same frame
    before = finalsOf(B).at(-1).n
    const id = fs.readdirSync(path.join(S.state, 'saved')).find(f => f.endsWith('.json') && f !== 'names.json').replace(/\.json$/, '')
    const k = finalsOf(B).length
    B.ws.send(JSON.stringify({ type: 'restore', id }))
    await B.wait(() => finalsOf(B).length > k)
    assert.ok(finalsOf(B).at(-1).n > before, 'loaded: numbered past what the frame showed')
    assert.equal(finalsOf(B).at(-1).fresh, true, 'the frame had thrown: the loaded app gets a fresh one')
    await oldError(B, before, 'restored loop broke')
    // 3. the page comes back after its connection is gone (no token): a new connection, the same frame
    before = finalsOf(B).at(-1).n
    const shown = B.sources.at(-1)
    await new Promise(r => { B.ws.on('close', r); B.ws.close() })
    C = await page(S, { source: shown })
    await C.wait(m => m.type === 'code.source' && m.final)
    assert.ok(finalsOf(C)[0].n > before, 'new connection: numbered past what the frame showed')
    await oldError(C, before, 'reconnected loop broke')
  } finally { for (const P of [A, B, C]) P?.ws.close(); S.server.close(); host.close() }
})

// ---------- in the browser: the loop itself ----------
const PW = process.env.PLAYWRIGHT_CORE
const BROWSERS = (process.env.SKYSPELL_BROWSERS || 'firefox,chromium').split(',').map(s => s.trim()).filter(Boolean)

const BALL = `import React, { useEffect, useRef } from 'react'

const css = \`
  html, body, #root { margin: 0; height: 100%; }
  .app { padding: 16px; font-family: system-ui, sans-serif; }
\`

export default function App() {
  const ref = useRef(null)
  useEffect(() => {
    const ctx = ref.current.getContext('2d')
    const ball = { x: 0 }
    let raf = 0
    function loop() {
      raf = requestAnimationFrame(loop)
      if (window.__skyspell_broken) throw new Error('the loop broke')
      ball.x = (ball.x + 2) % 280
      ctx.clearRect(0, 0, 300, 150)
      ctx.fillRect(ball.x, 60, 20, 20)
    }
    loop()
    return () => cancelAnimationFrame(raf)
  }, [])
  return (
    <div className="app">
      <style>{css}</style>
      <h1>Bouncing</h1>
      <canvas ref={ref} width="300" height="150"></canvas>
    </div>
  )
}
`
// no error of the loop's for half a second, in the frame as it is now
const quiet = re => `await h.wait(500); const e = [...SKY.errorsSince.keys()].filter(m => ${re}.test(m)); return { ok: !e.length, detail: e.join('; ') }`

const SCENARIO = {
  name: 'stuck-loop', mode: 'code', edit_model: 'stub', target: 'react', source: BALL,
  steps: [
    // the session's bug: the object the loop draws is no longer created; the loop books its next frame, then throws
    { call: 'build', args: { instruction: 'make the ball smaller' }, stub: sr('    const ball = { x: 0 }', '') },
    { check: { name: 'rolled back, and the broken loop is gone', script: quiet('/ball/') } },
    { check: { name: 'the app is back', script: 'return !!h.find(/^Bouncing$/) && h.all("canvas").length === 1' } },
    { call: 'quick_edit', args: { instruction: 'rename the heading to Bouncing ball' }, stub: sr('<h1>Bouncing</h1>', '<h1>Bouncing ball</h1>') },
    { call: 'quick_edit', args: { instruction: 'rename the heading to Ball' }, stub: sr('<h1>Bouncing ball</h1>', '<h1>Ball</h1>') },
    { call: 'undo', args: {} },
    { call: 'redo', args: {} },
    // a version that throws later, at run time: its loop stops at the first error; undo leaves it in a fresh frame
    { call: 'build', args: { instruction: 'add a button that breaks the loop' }, stub: sr('      <h1>Ball</h1>', '      <h1>Ball</h1>\n      <button onClick={() => { window.__skyspell_broken = true }}>Break</button>') },
    { check: { name: 'the loop breaks once and is stopped', script: 'await h.click(h.find(/^Break$/)); await h.wait(400); const e = [...SKY.errorsSince.values()].filter(x => /the loop broke/.test(x.message)); return { ok: e.length === 1 && e[0].count === 1 && /in an animation loop, which was stopped/.test(e[0].message), detail: JSON.stringify(e) }' } },
    { call: 'undo', args: {} },
    { check: { name: 'after undo: a fresh frame, nothing left of the broken loop', script: `if (window.__skyspell_broken) return { ok: false, detail: 'the same frame' }; ${quiet('/loop broke/')}` } },
    { call: 'redo', args: {} },
    { call: 'undo', args: {} },
    { check: { name: 'the app works after it all', script: 'return { ok: !!h.find(/^Ball$/) && !h.find(/^Break$/), detail: h.pageText() }' } },
  ],
}

// A timer started by a click in one version (not by an effect, so the next version does not stop it) throws as soon as
// the next version is on screen: that is the earlier version's error, not the new one's.
const LATER = `import React from 'react'

export default function App() {
  const arm = () => { const id = setInterval(() => { if (document.querySelector('h1')?.textContent === 'Second') { clearInterval(id); throw new Error('thrown by the first version') } }, 15) }
  return (
    <div>
      <h1>First</h1>
      <button onClick={arm}>Arm</button>
    </div>
  )
}
`
const SUCCESSOR = {
  name: 'late-error-not-charged', mode: 'code', edit_model: 'stub', target: 'react', source: LATER,
  steps: [
    { check: { name: 'arm the first version\'s timer', script: 'await h.click(h.find(/^Arm$/)); return true' } },
    { call: 'quick_edit', args: { instruction: 'rename the heading to Second' }, stub: sr('<h1>First</h1>', '<h1>Second</h1>') },
    { check: { name: 'the new version stays', script: 'await h.wait(200); return { ok: !!h.find(/^Second$/), detail: h.pageText() }' } },
  ],
}

// Version after version of a WebGL scene whose cleanup removes its canvas but does not release the context.
const GL = `import React, { useEffect, useRef } from 'react'

export default function App() {
  const ref = useRef(null)
  useEffect(() => {
    const c = document.createElement('canvas')
    ref.current.appendChild(c)
    const gl = c.getContext('webgl')
    if (gl) { (window.__ctxs ||= []).push(gl); gl.clearColor(0, 0.5, 0, 1); gl.clear(gl.COLOR_BUFFER_BIT) }
    return () => c.remove()
  }, [])
  return <div><h1>Scene 0</h1><div ref={ref}></div></div>
}
`
const GL_SWAPS = {
  name: 'webgl-swaps', mode: 'code', edit_model: 'stub', target: 'react', source: GL,
  steps: [
    ...[1, 2, 3, 4].map(i => ({ call: 'quick_edit', args: { instruction: `rename the heading to Scene ${i}` }, stub: sr(`<h1>Scene ${i - 1}</h1>`, `<h1>Scene ${i}</h1>`) })),
    { check: { name: 'one live WebGL context', script: 'const all = window.__ctxs || []; if (!all.length) return { ok: true, detail: "no webgl" }; const live = all.filter(g => !g.isContextLost()).length; return { ok: all.length >= 3 && live === 1, detail: `${live} live of ${all.length}` }' } },
  ],
}

// Alpine (and Hotwire) keep the app's code in the page and update it in place: a timer an earlier version started
// runs this version's code against this version's page. Here the edit removes the element the kept timer writes to;
// the timer's error is this version's, so the check must see it (it is not an earlier version's stale error).
const KEPT = `<style>
  html, body, #root { margin: 0; height: 100%; }
  .bar { height: 8px; background: #2563eb; }
</style>
<div class="app" x-data="{ w: 0, tick() { this.w = (this.w + 5) % 100; this.$refs.bar.style.width = this.w + '%' } }" x-init="setInterval(() => tick(), 5)">
  <h1>Progress</h1>
  <div class="bar" x-ref="bar"></div>
</div>
`
const KEPT_TIMER = {
  name: 'kept-timer-current', mode: 'code', edit_model: 'stub', target: 'alpine', stub_target: 'alpine', source: KEPT,
  steps: [
    { call: 'build', args: { instruction: 'remove the bar' }, stub: '{"op":"remove","k":4}\n' },
  ],
}

for (const name of BROWSERS) {
  test(`${name}: a timer kept across an Alpine edit runs the new version's code: its error is the new version's`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async () => {
    const { launch, runScenario } = await import('../tools/browser-replay.mjs')
    const state = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-loops-'))
    const cfgFile = path.join(state, 'config.json')
    fs.writeFileSync(cfgFile, JSON.stringify({ listen: { host: '127.0.0.2', port: 0 }, state_dir: state, daily_usd: 0, team: { enabled: false } }))
    const server = makeServer(loadConfig(cfgFile))
    await new Promise(r => server.listen(0, '127.0.0.2', r))
    const url = `http://127.0.0.2:${server.address().port}/`
    const browser = await launch(name)
    try {
      const r = await runScenario(browser, KEPT_TIMER, { url, timeoutMs: 60000 })
      assert.ok(!r.error, r.error)
      const [edit] = r.results
      assert.equal(edit.ok, false, edit.summary)
      assert.match(edit.summary, /style/, edit.summary)   // (Firefox and Chromium word the error differently)
    } finally { await browser.close(); server.close() }
  })
}

for (const name of BROWSERS) {
  test(`${name}: a loop that throws is stopped and put back in a fresh frame; a later error is not charged to the next version; WebGL contexts are released`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async () => {
    const { launch, runScenario } = await import('../tools/browser-replay.mjs')
    const state = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-loops-'))
    const cfgFile = path.join(state, 'config.json')
    fs.writeFileSync(cfgFile, JSON.stringify({ listen: { host: '127.0.0.2', port: 0 }, state_dir: state, daily_usd: 0, team: { enabled: false } }))
    const server = makeServer(loadConfig(cfgFile))
    await new Promise(r => server.listen(0, '127.0.0.2', r))
    const url = `http://127.0.0.2:${server.address().port}/`
    const browser = await launch(name)
    try {
      let r = await runScenario(browser, SCENARIO, { url, timeoutMs: 90000 })
      assert.ok(!r.error, r.error)
      const say = JSON.stringify(r.results.map(x => [x.name, x.ok, x.summary.split('\n')[0].slice(0, 200)]), null, 1)
      for (const c of r.checks) assert.ok(c.ok, `${c.name} (${c.detail || ''}) ${say}`)
      const [bad, rename1, rename2, undo1, redo1, button, undo2, redo2, undo3] = r.results
      assert.equal(bad.ok, false, say); assert.match(bad.summary, /ball is not defined[^\n]*put back/, say)
      for (const x of [rename1, rename2, button]) assert.equal(x.ok, true, say)
      for (const x of [undo1, redo1, undo2, redo2, undo3]) { assert.equal(x.ok, true, say); assert.doesNotMatch(x.summary, /shows an error in this version/, say) }

      r = await runScenario(browser, SUCCESSOR, { url, timeoutMs: 60000 })
      assert.ok(!r.error, r.error)
      for (const c of r.checks) assert.ok(c.ok, `${c.name} (${c.detail || ''})`)
      assert.equal(r.results[0].ok, true, r.results[0].summary)

      r = await runScenario(browser, GL_SWAPS, { url, timeoutMs: 60000 })
      assert.ok(!r.error, r.error)
      for (const c of r.checks) assert.ok(c.ok, `${name}: ${c.name} (${c.detail || ''})`)
      if (/no webgl/.test(r.checks[0].detail || '')) console.log(`# ${name}: headless WebGL is not available; the context check was skipped`)
    } finally { await browser.close(); server.close() }
  })
}

// An edit of several blocks shows each partial version as it streams in. One whose first block uses a name its second
// block defines throws until the second lands: a timer of that partial version throws again and again, and its repeats,
// held for their one-a-second report, are sent when the final version renders. They are that partial version's, marked
// with its render number (stale), never the final version's: the change is reported done, and nothing is repaired.
const TICKS = `import React, { useEffect, useState } from 'react'

export default function App() {
  const [t, setT] = useState(0)
  useEffect(() => { const id = setInterval(() => setT(x => x + 1), 30); return () => clearInterval(id) }, [])
  return <h1>Ticks {t > 0 ? 'running' : 'waiting'}</h1>
}
`
const PARTIAL = {
  name: 'partial-version-error', mode: 'code', edit_model: 'stub', target: 'react', source: TICKS,
  steps: [
    { stub_delay_ms: 150 },
    { call: 'build', args: { instruction: 'count by a step' }, stub: sr('setInterval(() => setT(x => x + 1), 30)', 'setInterval(() => { const s = step; setT(x => x + s) }, 30)') + sr("import React, { useEffect, useState } from 'react'", `import React, { useEffect, useState } from 'react'\n\n// how much each tick adds to the count, kept apart so it can be changed in one place later on\nconst step = 1`) },
    { check: { name: 'the final version throws nothing', script: 'await h.wait(300); return { ok: !SKY.errorsSince.size, detail: [...SKY.errorsSince.keys()].join("; ") }' } },
  ],
}

for (const name of BROWSERS) {
  test(`${name}: an error a partial version threw while an edit streamed in is that version's: the change is done, not repaired`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async () => {
    const { launch, runScenario } = await import('../tools/browser-replay.mjs')
    const state = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-loops-'))
    const cfgFile = path.join(state, 'config.json')
    fs.writeFileSync(cfgFile, JSON.stringify({ listen: { host: '127.0.0.2', port: 0 }, state_dir: state, daily_usd: 0, team: { enabled: false } }))
    const server = makeServer(loadConfig(cfgFile))
    await new Promise(r => server.listen(0, '127.0.0.2', r))
    const url = `http://127.0.0.2:${server.address().port}/`
    const browser = await launch(name)
    try {
      const r = await runScenario(browser, PARTIAL, { url, timeoutMs: 60000 })
      assert.ok(!r.error, r.error)
      const [edit] = r.results
      assert.equal(edit.ok, true, edit.summary)
      assert.ok(!edit.t?.repair, `nothing repaired: ${edit.t?.repair}`)
      for (const c of r.checks) assert.ok(c.ok, `${c.name} (${c.detail || ''})`)
      // the partial version did throw, again and again; its repeats were reported as its own (stale)
      const dir = path.join(state, 'sessions')
      const recs = fs.readdirSync(dir).flatMap(f => fs.readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).map(l => JSON.parse(l)))
      const errs = recs.filter(x => x.kind === 'app_error' && /step/.test(x.error?.message || ''))
      assert.ok(errs.some(x => x.count > 1), `the partial version threw more than once: ${JSON.stringify(errs)}`)
      for (const x of errs.filter(e => e.count > 1)) assert.equal(x.stale, true, `its repeats are its own: ${JSON.stringify(x)}`)
    } finally { await browser.close(); server.close() }
  })
}
