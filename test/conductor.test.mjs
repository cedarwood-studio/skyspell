// The text conductor (src/live/conductor.ts): with the voice off, typed words are read by a model that plays the voice model's
// part, through the real server with a stand-in page and model host (no browser, no keys, no network beyond loopback):
// it chooses the tool and writes the instruction (not the word rule), answers a question without an edit, hands big work
// to the background team through the router, keeps a transcript, and carries the conversation into a voice session and
// back. Without a text model the word rule still works, and the strip says so.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { WebSocketServer } from 'ws'
import { fakeHost } from './fake-host.mjs'
import { start, page } from './fake-page.mjs'
import { conductorConfig, CONDUCTOR_INSTRUCTIONS, streamTools, TextConductor, MAX_ROUNDS } from '../src/live/conductor.ts'
import { TOOL_POLICY, SPEAK_POLICY } from '../src/live/voice.ts'
import { loadConfig } from '../src/server/server.ts'

const sleep = ms => new Promise(r => setTimeout(r, ms))
const APP = words => `import React from 'react'\n\nexport default function App() {\n  return <div className="panel"><h1>${words}</h1></div>\n}\n`
const lastOf = rec => rec.messages.at(-1)
const conductorTier = host => ({ provider: 'fake', base_url: host.url, api_key_env: 'SKYSPELL_SHOT_KEY', model: 'fake-conductor', usd_per_mtok_in: 0, usd_per_mtok_out: 0 })
// the stand-in models: the conductor (tool calls, then an answer), the router, the builder
function models(rec) {
  if (rec.model === 'fake-conductor') {
    const m = lastOf(rec)
    if (m.role === 'tool') return { text: rec.messages.at(-2).tool_calls?.[0]?.function?.name === 'look' ? 'It shows a panel with a heading.' : 'Done.' }
    const u = String(m.content)
    if (/look more professional/.test(u)) return { calls: [{ name: 'build', args: { instruction: 'Restyle the app to look more professional: a calm palette, consistent spacing and a clear type scale' } }] }
    if (/what does the app show/.test(u)) return { calls: [{ name: 'look', args: {} }] }
    if (/make a panel/.test(u)) return { calls: [{ name: 'build', args: { instruction: 'Make a panel with a heading' } }] }
    if (/tetris/i.test(u)) return { calls: [{ name: 'build', args: { instruction: 'Turn this into a playable Tetris with levels and a high-score table' } }] }
    if (/\?$/.test(u)) return { text: 'A sans-serif at 16 pixels would read well here.' }
    return { text: 'Which part should change?' }
  }
  if (/^You are the router/.test(rec.system)) return { text: /tetris/i.test(String(rec.user)) ? 'HAND_OFF: Tetris\nBRIEF: Turn the panel into a playable Tetris with levels.' : 'DIRECT' }
  if (rec.model === 'fake-instant') return { text: 'YES' }
  return { text: `<<<<<<< FILE\n${APP(/Request: (.*)$/m.exec(String(rec.user?.at?.(-1)?.text ?? rec.user))?.[1] || 'x')}>>>>>>> FILE\n` }
}

test('conductorConfig: the configured model; else the GPT Live backend\'s model on OpenAI when that voice has a key; else the router\'s; else none', () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-cond-')), 'c.json')
  fs.writeFileSync(file, JSON.stringify({ state_dir: path.dirname(file) }))
  const cfg = loadConfig(file)
  const yes = () => true, no = () => false
  const o = conductorConfig(cfg, {}, L => L === cfg.voices.openai)
  // standard tier at gpt-6-luna's standard prices (not the voice backend's priority tier), shaped for function calling
  // on chat completions: reasoning_effort "none", max_completion_tokens, no temperature
  assert.deepEqual([o.base_url, o.model, o.api_key_env, o.usd_per_mtok_in, o.usd_per_mtok_out, o.extra.service_tier, o.look_picture], ['https://api.openai.com/v1', 'gpt-6-luna', 'OPENAI_API_KEY', 0.1, 0.5, undefined, 'vision'])
  assert.deepEqual([o.reasoning_effort, o.max_completion_tokens, o.temperature, o.max_tokens], ['none', 1200, null, null])
  const r = conductorConfig(cfg, {}, L => L === cfg.code_tiers.router)
  assert.equal(r.model, cfg.code_tiers.router.model)
  assert.equal(conductorConfig(cfg, {}, no), null)
  assert.equal(conductorConfig(cfg, { conductor: false }, yes), null)
  assert.equal(conductorConfig(cfg, { conductor: { model: 'x/y', base_url: 'https://h.example/v1', look_picture: 'direct' } }, no).model, 'x/y')
  // the same instructions as the voice models, the speech rules replaced
  assert.ok(CONDUCTOR_INSTRUCTIONS.startsWith(TOOL_POLICY))
  assert.ok(!CONDUCTOR_INSTRUCTIONS.includes(SPEAK_POLICY))
  assert.match(CONDUCTOR_INSTRUCTIONS, /typed conversation/)
})

test('streamTools: text and tool calls streamed in pieces come back whole', async () => {
  const host = await fakeHost(() => ({ text: 'ok', calls: [{ name: 'build', args: { instruction: 'a "quoted" thing' } }, { name: 'look', args: { picture: true } }] }))
  try {
    let seen = ''
    const r = await streamTools({ base_url: host.url, model: 'm' }, 'k', [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }], [], t => { seen = t })
    assert.equal(r.text, 'ok'); assert.equal(seen, 'ok')
    assert.deepEqual(r.calls.map(c => [c.name, c.args]), [['build', { instruction: 'a "quoted" thing' }], ['look', { picture: true }]])
  } finally { host.close() }
})

test('streamTools: the request for the OpenAI default is the shape gpt-6-luna takes on chat completions', async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-cond-')), 'c.json')
  fs.writeFileSync(file, JSON.stringify({ state_dir: path.dirname(file) }))
  const cfg = loadConfig(file)
  const host = await fakeHost(() => ({ text: 'ok' }))
  try {
    const P = { ...conductorConfig(cfg, {}, L => L === cfg.voices.openai), base_url: host.url }
    await streamTools(P, 'k', [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }], [{ type: 'function', function: { name: 'undo', parameters: { type: 'object', properties: {} } } }])
    const b = host.seen[0].body
    assert.equal(b.model, 'gpt-6-luna'); assert.equal(b.reasoning_effort, 'none'); assert.equal(b.max_completion_tokens, 1200); assert.equal(b.tool_choice, 'auto')
    for (const k of ['max_tokens', 'temperature', 'service_tier']) assert.ok(!(k in b), `no ${k}`)
  } finally { host.close() }
})

// the conductor on its own, with a stand-in hub: conversations the host would refuse, the daily stop, Stop everything
const validConversation = msgs => {
  for (const [i, m] of msgs.entries()) {
    if (m.role !== 'assistant' || !m.tool_calls?.length) continue
    const ids = m.tool_calls.map(c => c.id), next = msgs.slice(i + 1, i + 1 + ids.length)
    if (next.length !== ids.length || next.some((t, k) => t.role !== 'tool' || t.tool_call_id !== ids[k])) return false
  }
  return true
}
function bare(host, { call, check = () => null, P = {} } = {}) {
  const replies = [], spent = []
  const c = new TextConductor({ cfg: { patch: {} }, P: { provider: 'fake', base_url: host.url, model: 'fake-conductor', usd_per_mtok_in: 0, usd_per_mtok_out: 0, ...P }, readKey: () => 'k',
    spend: { check, add: (p, usd) => spent.push(usd) },
    io: { call: x => call(x, c), reply: (text, o) => replies.push({ text, ...o }), log: () => null } })
  return { c, replies, spent }
}

test('conductor: a turn stopped between two tool calls leaves a conversation the host still accepts', async () => {
  const host = await fakeHost(rec => (validConversation(rec.messages) ? (lastOf(rec).role === 'user' ? { calls: [{ name: 'build', args: { instruction: 'x' } }, { name: 'look', args: {} }] } : { text: 'Done.' }) : { status: 400, message: 'tool_calls must be followed by tool messages' }))
  try {
    const { c, replies } = bare(host, { call: (x, c) => { c.cancel('the user pressed Stop everything'); return { ok: true, summary: 'built' } } })
    await c.turn('make it blue')
    assert.equal(replies.at(-1).text, 'Stopped.')
    const { c: c2 } = { c }
    host.seen.length = 0
    const later = bare(host, { call: () => ({ ok: true, summary: 'fine' }) })
    later.c.messages = c2.messages; later.c.gen = 0
    await later.c.turn('and the title too')
    assert.ok(validConversation(host.seen[0].messages), JSON.stringify(host.seen[0].messages.map(m => m.role)))
    assert.equal(later.replies.at(-1).text, 'Done.')
  } finally { host.close() }
})

test('conductor: a picture for a look call comes after every result of that answer', async () => {
  const host = await fakeHost(rec => (validConversation(rec.messages) ? (lastOf(rec).role === 'user' && typeof lastOf(rec).content === 'string' ? { calls: [{ name: 'look', args: { picture: true } }, { name: 'undo', args: {} }] } : { text: 'A panel.' }) : { status: 400, message: 'tool_calls must be followed by tool messages' }))
  try {
    const { c, replies } = bare(host, { P: { look_picture: 'direct' }, call: (x, c) => { if (x.name === 'look') c.holdPicture(x.id, { mime: 'image/png', data: 'AAAA' }); return { ok: true, summary: x.name } } })
    await c.turn('what does it show?')
    assert.equal(replies.at(-1).text, 'A panel.')
    assert.equal(host.seen.length, 2)
    assert.deepEqual(host.seen[1].messages.slice(-4).map(m => m.role), ['assistant', 'tool', 'tool', 'user'])
  } finally { host.close() }
})

test('conductor: a background report that lands during a tool call does not come between the call and its result', async () => {
  const host = await fakeHost(rec => (validConversation(rec.messages) ? (lastOf(rec).role === 'user' && !/Background report/.test(String(lastOf(rec).content)) ? { calls: [{ name: 'build', args: { instruction: 'x' } }] } : { text: 'Done.' }) : { status: 400, message: 'tool_calls must be followed by tool messages' }))
  try {
    const { c, replies } = bare(host, { call: (x, c) => { c.announce('The job "Tetris" is done after 3 minutes.'); return { ok: true, summary: 'built' } } })
    await c.turn('make it a tetris')
    assert.equal(replies.at(-1).text, 'Done.')
    await c.turn('did it work?')
    assert.ok(host.seen.at(-1).messages.some(m => /^\[Background report, not spoken by the user\] The job/.test(String(m.content))), 'the report reaches the next turn')
  } finally { host.close() }
})

test('conductor: the daily stop is asked before every model call of a turn, not only the first', async () => {
  const host = await fakeHost(() => ({ calls: [{ name: 'undo', args: {} }] }))
  try {
    let asked = 0
    const { c, replies } = bare(host, { check: () => (++asked > 1 ? 'the daily limit is reached' : null), call: () => ({ ok: true, summary: 'undone' }) })
    await c.turn('undo it all')
    assert.equal(host.seen.length, 1, `one model call, not ${MAX_ROUNDS}`)
    assert.match(replies.at(-1).text, /daily limit/)
  } finally { host.close() }
})

test('conductor: turns waiting behind a stopped one are dropped, not run afterwards', async () => {
  const host = await fakeHost(rec => ({ text: 'ok', delay_ms: /first/.test(String(lastOf(rec).content)) ? 400 : 0 }))
  try {
    const { c } = bare(host, { call: () => ({ ok: true }) })
    const a = c.turn('first'), b = c.turn('second')
    await new Promise(r => setTimeout(r, 100))
    c.cancel('Talk started')
    await a; await b
    assert.ok(!host.seen.some(r => r.messages.some(m => m.content === 'second')), 'the waiting turn never reached the model')
  } finally { host.close() }
})

test('voice off: the conductor chooses the tool and writes the instruction, answers questions without an edit, keeps a transcript; Talk on and off keeps the conversation', async () => {
  const host = await fakeHost(models)
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise(r => wss.on('listening', r))
  const conns = []
  wss.on('connection', ws => { const c = { ws, got: [] }; conns.push(c); ws.on('message', d => { const m = JSON.parse(d); c.got.push(m); if (m.type === 'session.start') ws.send(JSON.stringify({ type: 'session.started', session: { id: 's' } })) }) })
  const S = await start(host, { router: true, conductor: { ...conductorTier(host), idle_s: 2 }, voice_default: 'openai', voices: { openai: { url: `ws://127.0.0.1:${wss.address().port}/`, api_key_env: 'SKYSPELL_SHOT_KEY' } } })
  const P = await page(S)
  const replies = () => P.got.filter(m => m.type === 'said' && m.reply && m.done)
  const type = async text => { const n = replies().length; P.ws.send(JSON.stringify({ type: 'typed', text })); await P.wait(() => replies().length > n, 15000); return replies().at(-1).text }
  const conductorCalls = () => host.seen.filter(r => r.model === 'fake-conductor')
  try {
    // a request: the conductor's tool choice and instruction, not the word rule's
    assert.equal(await type('make it look more professional'), 'Done.')
    const first = conductorCalls()[0]
    // (no think: this server has no Google, OpenAI or OpenRouter key, so no thinking backend, and the tool is not offered)
    assert.deepEqual(first.tools.map(t => t.function.name).sort(), ['approve', 'build', 'change_of_mind', 'look', 'new', 'point', 'quick_edit', 'redo', 'set_conventions', 'undo'])
    // (its standing instructions, then the user's conventions: src/locale.ts)
    assert.ok(first.messages[0].content.startsWith(`${CONDUCTOR_INSTRUCTIONS}\n\nThe user's conventions (their browser's settings): it is `), first.messages[0].content.slice(-400))
    const built = host.seen.find(r => r.model === 'fake-builder')
    assert.ok(built, 'the builder was called')
    assert.match(JSON.stringify(built.user), /Request: Restyle the app to look more professional: a calm palette/)
    assert.doesNotMatch(JSON.stringify(built.user), /Request: make it look more professional/, 'not the raw words (the word rule)')
    assert.ok(host.seen.some(r => /^You are the router/.test(r.system)), 'a build goes through the router, as the voice model\'s does')
    assert.ok(P.got.some(m => m.type === 'result' && m.name === 'build' && m.ok))
    // the tool result went back to the conductor, which answered
    const second = conductorCalls()[1]
    assert.equal(second.messages.at(-1).role, 'tool')
    // a question that needs the screen: look, then an answer; no edit
    const builds = host.seen.filter(r => r.model === 'fake-builder').length
    assert.equal(await type('what does the app show?'), 'It shows a panel with a heading.')
    // a question it answers itself: no tool at all
    assert.equal(await type('which font size would read well?'), 'A sans-serif at 16 pixels would read well here.')
    assert.equal(host.seen.filter(r => r.model === 'fake-builder').length, builds, 'no edit for a question')
    // the conversation the next turn sees has both sides
    const last = conductorCalls().at(-1).messages.map(m => m.content).join('\n')
    assert.match(last, /make it look more professional/); assert.match(last, /It shows a panel with a heading\./)
    // the transcript: a text session, with the turns, calls and results
    const dir = path.join(S.state, 'sessions')
    const file = () => fs.readdirSync(dir).filter(f => f.endsWith('-text.jsonl')).map(f => path.join(dir, f))
    const lines = f => fs.readFileSync(f, 'utf8').trim().split('\n').map(l => JSON.parse(l))
    const L = lines(file()[0])
    assert.equal(L[0].kind, 'start'); assert.equal(L[0].driver, 'text'); assert.equal(L[0].model, 'fake-conductor')
    for (const k of ['typed', 'call', 'result', 'said', 'router']) assert.ok(L.some(l => l.kind === k), k)
    assert.ok(L.some(l => l.kind === 'typed' && l.text === 'make it look more professional'))
    assert.ok(L.some(l => l.kind === 'said' && l.text === 'Done.'))
    // ended when quiet
    await sleep(2600)
    assert.equal(lines(file()[0]).at(-1).kind, 'end')

    // Talk on: the voice session starts from the summary, which holds the typed conversation and the replies
    P.ws.send(JSON.stringify({ type: 'start', driver: 'openai' }))
    await P.wait(m => m.type === 'live.started', 5000); await sleep(200)
    const seeded = conns[0].got.filter(m => m.type === 'session.thinking.append').map(m => m.content).join('')
    assert.match(seeded, /\[Earlier work, not spoken by the user\]/)
    assert.match(seeded, /User: make it look more professional/)
    assert.match(seeded, /Assistant: Done\./)
    // a typed turn while it is on goes to the voice session, not the conductor
    const n = conductorCalls().length
    P.ws.send(JSON.stringify({ type: 'typed', text: 'and make the title bigger' }))
    await sleep(300)
    assert.equal(conductorCalls().length, n)
    assert.ok(conns[0].got.some(m => m.type === 'response.item.create' && JSON.stringify(m).includes('make the title bigger')))
    // Talk off: the conductor carries on from the same summary, with what was typed during the voice session
    P.ws.send(JSON.stringify({ type: 'stop' }))
    await P.wait(m => m.type === 'live.closed', 8000)
    await type('which colour would suit it?')
    const back = conductorCalls().at(-1).messages
    assert.match(String(back[1].content), /^\[Earlier work, not spoken by the user\]/)
    assert.match(String(back[1].content), /make the title bigger/)
    assert.equal(back.at(-1).content, 'which colour would suit it?')
    assert.equal(file().length, 2, 'a new text session after the voice one')
  } finally { P.ws.close(); S.server.close(); host.close(); for (const c of wss.clients) c.terminate(); wss.close() }
})

test('without a text model: the word rule sends typed words to the builder, and the strip says so', async () => {
  const host = await fakeHost(models)
  const S = await start(host, { conductor: false })
  const P = await page(S)
  try {
    P.ws.send(JSON.stringify({ type: 'typed', text: 'make a counter' }))
    assert.match((await P.wait(m => m.type === 'strip')).text, /straight to the builder/)
    await P.wait(m => m.type === 'result', 10000)
    assert.ok(host.seen.some(r => r.model === 'fake-builder' && /Request: make a counter/.test(JSON.stringify(r.user))))
    assert.ok(!host.seen.some(r => r.model === 'fake-conductor'))
    // said once: the next typed turn shows as typed, with no second note
    P.ws.send(JSON.stringify({ type: 'typed', text: 'make it blue' }))
    await P.wait(m => m.type === 'result' && P.got.filter(x => x.type === 'result').length >= 2, 10000)
    assert.equal(P.got.filter(m => m.type === 'strip').length, 1)
  } finally { P.ws.close(); S.server.close(); host.close() }
})

const TEAM = (() => { try { execFileSync('systemctl', ['--user', 'is-system-running'], { stdio: 'ignore' }); return fs.existsSync('/usr/bin/bwrap') } catch (e) { return e.status === 1 && fs.existsSync('/usr/bin/bwrap') } })()
test('a typed request the router sends to the background team is handed off, and its report reaches the conductor', { skip: !TEAM && 'no user systemd or bubblewrap' }, async () => {
  const host = await fakeHost(models)
  const S = await start(host, { router: true, conductor: conductorTier(host), team: { enabled: true, backend: 'claude', claude: path.join(import.meta.dirname, '..', 'tools', 'fake-claude.mjs'), token_cmd: ['echo', 'fake-token'], max_load: 50, min_available_mb: 100 } })
  const P = await page(S)
  const replies = () => P.got.filter(m => m.type === 'said' && m.reply && m.done)
  try {
    P.ws.send(JSON.stringify({ type: 'typed', text: 'make a panel with a heading' }))
    await P.wait(() => replies().length >= 1, 15000)
    P.ws.send(JSON.stringify({ type: 'typed', text: 'turn this into a playable tetris' }))
    await P.wait(m => m.type === 'team' && m.state === 'running' && /Tetris/.test(m.title || ''), 20000)
    assert.match((await P.wait(m => m.type === 'result' && m.name === 'build' && /handed to the background team/.test(m.summary), 20000)).summary, /handed to the background team/)
    assert.ok(host.seen.some(r => /^You are the router/.test(r.system) && /tetris/i.test(String(r.user))), 'through the router')
    await P.wait(m => m.type === 'team.said' && /is done after|finished/.test(m.text), 60000)
    // the next turn: the conductor was told how the job ended
    const n = replies().length
    P.ws.send(JSON.stringify({ type: 'typed', text: 'did it work?' }))
    await P.wait(() => replies().length > n, 15000)
    const msgs = host.seen.filter(r => r.model === 'fake-conductor').at(-1).messages.map(m => String(m.content))
    assert.ok(msgs.some(c => /^\[Background report, not spoken by the user\]/.test(c)), 'the report is in the conversation')
  } finally { P.ws.close(); S.server.close(); host.close() }
})

test('Talk switched on while the conductor is on a typed turn: the conductor stops there, so only the voice session acts', async () => {
  const host = await fakeHost(rec => (rec.model === 'fake-conductor' && /slow request/.test(String(lastOf(rec).content)) ? { delay_ms: 800, calls: [{ name: 'build', args: { instruction: 'Make a panel with a heading' } }] } : models(rec)))
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise(r => wss.on('listening', r))
  wss.on('connection', ws => ws.on('message', d => { if (JSON.parse(d).type === 'session.start') ws.send(JSON.stringify({ type: 'session.started', session: { id: 's' } })) }))
  const S = await start(host, { router: true, conductor: conductorTier(host), voice_default: 'openai', voices: { openai: { url: `ws://127.0.0.1:${wss.address().port}/`, api_key_env: 'SKYSPELL_SHOT_KEY' } } })
  const P = await page(S)
  try {
    P.ws.send(JSON.stringify({ type: 'typed', text: 'a slow request' }))
    await sleep(200)
    P.ws.send(JSON.stringify({ type: 'start', driver: 'openai' }))
    await P.wait(m => m.type === 'live.started', 5000)
    await sleep(1500)
    assert.ok(!host.seen.some(r => r.model === 'fake-builder'), 'no build from the conductor after Talk started')
    assert.ok(!P.got.some(m => m.type === 'result' && m.name === 'build'))
  } finally { P.ws.close(); S.server.close(); host.close(); for (const c of wss.clients) c.terminate(); wss.close() }
})

// Google's OpenAI-compatible host signs each tool call it makes and answers 400 ("Function call is missing a thought_signature")
// when the next request carries the call back without it: a run on one Google key failed after every first tool call
test('conductor: a signature the host puts on a tool call is given back with it, so the next round and the next turn are accepted', async () => {
  const sig = { google: { thought_signature: 'sig-abc' } }
  const signed = msgs => msgs.filter(m => m.role === 'assistant' && m.tool_calls?.length).every(m => m.tool_calls[0].extra_content?.google?.thought_signature === 'sig-abc')
  const host = await fakeHost(rec => (!signed(rec.messages) ? { status: 400, message: 'Function call is missing a thought_signature in functionCall parts' } : lastOf(rec).role === 'user' ? { calls: [{ name: 'build', args: { instruction: 'x' }, extra_content: sig }] } : { text: 'Done.' }))
  try {
    const { c, replies } = bare(host, { call: () => ({ ok: true, summary: 'built' }) })
    await c.turn('make it blue'); await c.turn('and the title')
    assert.deepEqual(replies.filter(r => r.done).map(r => r.text), ['Done.', 'Done.'])
  } finally { host.close() }
})
