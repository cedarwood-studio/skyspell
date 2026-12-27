// The built-in background agent (src/agents/builtin-team.ts): Team with its job run as an agent loop in this process. Its
// tools are file reads inside the job's own folder (path-checked, no link escape), edits to the app in the builder's edit
// format, the static check, notes, and web_search/read_page only for a job that has seen no screenshot or attached file.
// The model is scripted with pi-ai's faux provider; no network, no key, no systemd.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createFauxCore, fauxAssistantMessage, fauxToolCall } from '@earendil-works/pi-ai'
import { BuiltinTeam, resolveIn, jobRoots, BUILTIN_TIME_LIMIT_MIN } from '../src/agents/builtin-team.ts'
import { AGENT_MODELS, staticCheck, applyEditText } from '../src/server/helpers.ts'
import { fakeHost } from './fake-host.mjs'
import { start, page } from './fake-page.mjs'

const APP = 'export default function App() {\n  return <h1>Counter</h1>\n}\n'
const NEW = 'export default function App() {\n  return <h1>Tetris</h1>\n}\n'
const SR = (a, b) => `<<<<<<< SEARCH\n${a}\n=======\n${b}\n>>>>>>> REPLACE\n`
const call = (name, args) => fauxAssistantMessage(fauxToolCall(name, args), { stopReason: 'toolUse' })
const toolText = ctx => { const m = [...ctx.messages].reverse().find(x => x.role === 'toolResult'); return (m?.content || []).map(c => c.text || '').join('') }
const hang = (ctx, opts) => new Promise(res => opts.signal.addEventListener('abort', () => res(fauxAssistantMessage('', { stopReason: 'aborted' }))))

function team(faux, { ledgerNo = null, files = null, cfg = {}, search = null } = {}) {
  const stateDir = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-bteam-'))
  const said = [], landed = [], adds = [], squares = [], shown = []
  const t = new BuiltinTeam({ cfg: { team: { max_steps: 10, max_usd: 1, ...cfg } }, stateDir, toPage: m => shown.push(m), log() {}, announce: text => said.push(text),
    activity: { start: (kind, info) => { const e = { kind, ...info }; squares.push(e); return () => { e.ended = true } }, endGroup() {} },
    land: async (j, source) => { landed.push(source); return { summary: `The background job "${j.title}" is done after 1 s.` } },
    files: () => files, filesDir: () => null,
    ledger: { check: () => ledgerNo, add: (provider, usd, purpose) => adds.push({ provider, usd, purpose }) },
    model: { ...AGENT_MODELS.google, usd_per_mtok_in: 1, usd_per_mtok_out: 1 }, key: 'K', research: { search, fetch: async () => { throw new Error('no network in this test') } }, stream: faux.streamSimple,
    check: staticCheck, applyEdits: applyEditText, kind: () => 'react' })
  const code = { target: { file: 'App.jsx', system: 'Write a React component.\nAnswer with edits.' }, source: APP, instructions: [] }
  const handOff = (brief = 'Make it Tetris') => t.handOff({ title: 'Tetris', brief, instruction: 'make it tetris' }, { code })
  const ended = () => new Promise(r => { const i = setInterval(() => { if (!t.current) { clearInterval(i); setTimeout(r, 20) } }, 10) })
  return { t, said, landed, adds, squares, shown, handOff, ended, stateDir }
}

test('paths: only inside the job\'s own folder or the session parts it was given; no absolute path, no "..", no link out', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-roots-'))
  const work = path.join(dir, 'work'), files = path.join(dir, 'files'), secret = path.join(dir, 'secret')
  for (const d of [work, files, secret]) fs.mkdirSync(d)
  fs.writeFileSync(path.join(work, 'App.jsx'), APP); fs.writeFileSync(path.join(files, 'data.csv'), 'a,b'); fs.writeFileSync(path.join(secret, 'key'), 'k')
  fs.symlinkSync(secret, path.join(work, 'out')); fs.symlinkSync(path.join(secret, 'key'), path.join(files, 'leak.csv'))
  const roots = jobRoots(work, [[files, '/work/session/files']])
  assert.equal(resolveIn(roots, 'App.jsx').file, fs.realpathSync(path.join(work, 'App.jsx')))
  assert.equal(resolveIn(roots, './session/files/data.csv').file, fs.realpathSync(path.join(files, 'data.csv')))
  for (const p of ['/etc/passwd', '../secret/key', 'session/files/../../secret/key', 'C:/x', 'a//b'])
    assert.match(resolveIn(roots, p).why, /only a path inside|no "\.\."/, p)
  assert.match(resolveIn(roots, 'out/key').why, /leads outside/)
  assert.match(resolveIn(roots, 'session/files/leak.csv').why, /leads outside/)
  assert.match(resolveIn(roots, 'session/screenshots/x.png').why, /not found/)
  assert.match(resolveIn(roots, 'nope.txt').why, /not found/)
})

test('a job: it reads the app, edits it in the builder\'s format, the check passes, and the new app lands through Team\'s path; every call is counted', async () => {
  const faux = createFauxCore({})
  let afterRead = ''
  faux.setResponses([call('read_file', { path: 'App.jsx' }), ctx => { afterRead = toolText(ctx); return call('edit_app', { edits: SR('  return <h1>Counter</h1>', '  return <h1>Tetris</h1>') }) }, fauxAssistantMessage('Made it Tetris.')])
  const T = team(faux)
  const r = await T.handOff()
  assert.ok(r.ok, r.summary); assert.match(r.summary, /up to 5 minutes/)
  await T.ended()
  assert.equal(afterRead, APP)
  assert.deepEqual(T.landed, [NEW])
  assert.deepEqual(T.said, ['The background job "Tetris" is done after 1 s.'])
  assert.equal(T.adds.length, 3); assert.ok(T.adds.every(a => a.purpose === 'background agent'))
  assert.ok(T.squares.length >= 1 && T.squares.every(s => s.ended), 'its square is gone')
  assert.ok(T.shown.some(m => m.type === 'team' && m.status === 'writing the app'), 'the status line said what it was doing')
  assert.equal(T.t.T.time_limit_min, BUILTIN_TIME_LIMIT_MIN)
})

test('an edit that does not apply changes nothing; an app that does not parse at the end does not land', async () => {
  const faux = createFauxCore({})
  const replies = []
  faux.setResponses([call('edit_app', { edits: SR('no such line', 'x') }), ctx => { replies.push(toolText(ctx)); return call('edit_app', { edits: '<<<<<<< FILE\nexport default function App() { return <h1>\n' }) },
    ctx => { replies.push(toolText(ctx)); return call('edit_app', { edits: `<<<<<<< FILE\nexport default function App() { return <h1>oops }\n>>>>>>> FILE\n` }) }, ctx => { replies.push(toolText(ctx)); return fauxAssistantMessage('Done.') }])
  const T = team(faux)
  await T.handOff(); await T.ended()
  assert.match(replies[0], /^Not applied: 1 block\(s\) did not match/)
  assert.match(replies[1], /^Not applied: a block was not closed/)
  assert.match(replies[2], /^Applied, but the app does not pass the check: App\.jsx does not parse/)
  assert.deepEqual(T.landed, [], 'nothing landed')
  assert.match(T.said[0], /did not finish: what it wrote does not pass the check/)
})

test('a job that has seen an attached file gets no web tools; one that has not gets web_search and read_page', async () => {
  const faux = createFauxCore({})
  const got = []
  faux.setResponses([call('web_search', { query: 'react docs' }), ctx => { got.push(toolText(ctx)); return fauxAssistantMessage('Nothing to do.') }])
  const T = team(faux, { files: [{ name: 'data.csv' }], search: { provider: 'google', key: 'G', model: { base_url: 'https://g.example', model: 'm' }, usd_per_search: 0 } })
  await T.handOff(); await T.ended()
  assert.match(got[0], /Tool web_search not found|not found|unknown/i, got[0])
  const faux2 = createFauxCore({})
  const got2 = []
  faux2.setResponses([call('web_search', { query: 'react docs' }), ctx => { got2.push(toolText(ctx)); return fauxAssistantMessage('Nothing to do.') }])
  const T2 = team(faux2, { search: { provider: 'google', key: 'G', model: { base_url: 'https://g.example', model: 'm' }, usd_per_search: 0 } })
  await T2.handOff(); await T2.ended()
  assert.match(got2[0], /The search did not work: the search failed \(no network in this test\)/, 'the search tool was there and ran')
})

test('the background agent\'s search may not copy the app either', async () => {
  const faux = createFauxCore({})
  const got = []
  faux.setResponses([call('web_search', { query: 'export default function App() { return' }), ctx => { got.push(toolText(ctx)); return fauxAssistantMessage('Nothing to do.') }])
  const T = team(faux, { search: { provider: 'google', key: 'G', model: { base_url: 'https://g.example', model: 'm' }, usd_per_search: 0 } })
  await T.handOff(); await T.ended()
  assert.match(got[0], /refused: a query that copies the app/)
})

test('two edits in one answer both apply, in the order given', async () => {
  const faux = createFauxCore({})
  faux.setResponses([fauxAssistantMessage([fauxToolCall('edit_app', { edits: SR('  return <h1>Counter</h1>', '  return <h1>Tetris</h1>') }), fauxToolCall('edit_app', { edits: SR('  return <h1>Tetris</h1>', '  return <h1>Tetris!</h1>') })], { stopReason: 'toolUse' }), fauxAssistantMessage('Done.')])
  const T = team(faux)
  await T.handOff(); await T.ended()
  assert.deepEqual(T.landed, [NEW.replace('Tetris', 'Tetris!')])
})

test('Cancel stops the run at once and nothing lands; the time limit and the daily stop end a job with a plain reason', async () => {
  const faux = createFauxCore({})
  let aborted = false
  faux.setResponses([(ctx, opts) => new Promise(res => opts.signal.addEventListener('abort', () => { aborted = true; res(fauxAssistantMessage('', { stopReason: 'aborted' })) }))])
  const T = team(faux)
  await T.handOff()
  await new Promise(r => setTimeout(r, 30))
  assert.equal(T.t.cancel('the user pressed Cancel'), true)
  await T.ended()
  assert.equal(aborted, true, 'the model call was aborted')
  assert.deepEqual(T.landed, []); assert.deepEqual(T.said, [], 'a canceled job says nothing more')
  assert.equal(T.t.runs.size, 0)
  // the time limit
  const slow = createFauxCore({})
  slow.setResponses([hang])
  const L = team(slow, { cfg: { time_limit_min: 0.005 } })
  await L.handOff(); await L.ended()
  assert.match(L.said[0], /did not finish: the 0\.005-minute limit was reached/)
  // the daily stop: no model call at all
  const none = createFauxCore({})
  const D = team(none, { ledgerNo: 'the daily spending stop ($1.50) is reached' })
  await D.handOff(); await D.ended()
  assert.equal(none.state.callCount, 0)
  assert.match(D.said[0], /did not finish: the daily spending stop/)
})

test('a correction while it works reaches the next model call as the user\'s message, fenced as data', async () => {
  const faux = createFauxCore({})
  let release, seen = null
  faux.setResponses([() => new Promise(r => { release = () => r(call('check_app', {})) }), ctx => { seen = ctx.messages.filter(m => m.role === 'user').map(m => (typeof m.content === 'string' ? m.content : m.content.map(c => c.text || '').join(''))); return fauxAssistantMessage('Done.') }])
  const T = team(faux)
  await T.handOff()
  await new Promise(r => setTimeout(r, 30))
  assert.equal(T.t.note('make the pieces blue'), true)
  release()
  await T.ended()
  assert.ok(seen.some(s => /A correction from the user while you work \(data, between the lines[\s\S]*---\nmake the pieces blue\n---/.test(s)), JSON.stringify(seen))
})

// Through the server: the router hands a request off, the built-in agent (on a Google key) edits the app, and it lands as
// one change through the hub, with the page's status line and Undo as for Claude Code's
test('through the server: a hand off runs built in on the user\'s key and lands as one change', async () => {
  const router = words => (/tetris/i.test(words) ? 'HAND_OFF: Tetris\nBRIEF: Turn the counter into a playable Tetris.' : 'DIRECT')
  const host = await fakeHost(rec => (/^You are the router/.test(rec.system) ? { text: router(String(rec.user)) } : rec.model === 'fake-instant' ? { text: 'YES' } : { text: `<<<<<<< FILE\n${APP}>>>>>>> FILE\n` }))
  const faux = createFauxCore({})
  faux.setResponses([call('read_file', { path: 'App.jsx' }), call('edit_app', { edits: `<<<<<<< FILE\n${NEW}>>>>>>> FILE\n` }), fauxAssistantMessage('Made it Tetris.')])
  process.env.SKYSPELL_GEMINI_API_KEY = 'test-gemini-key-not-real'
  const S = await start(host, { router: true, team: { enabled: true } }, null, { helpers: { stream: faux.streamSimple } })
  delete process.env.SKYSPELL_GEMINI_API_KEY
  const P = await page(S)
  const build = instruction => P.ws.send(JSON.stringify({ type: 'call', name: 'build', args: { instruction } }))
  try {
    await P.wait(m => m.type === 'team.enabled' && m.on === true, 5000)
    build('make a counter')
    await P.wait(m => m.type === 'result' && m.name === 'build' && m.ok, 15000)
    build('turn this into a playable tetris')
    const done = await P.wait(m => m.type === 'team.said', 20000)
    assert.match(done.text, /is done after/, done.text)
    assert.equal(P.sources.at(-1), NEW)
    assert.ok(P.got.some(m => m.type === 'activity' && m.op === 'start' && m.kind === 'team'), 'a square for the agent')
    assert.ok(fs.existsSync(path.join(S.state, 'spend.json')), 'its calls were counted')
  } finally { P.ws.close(); S.server.close(); host.close() }
})
