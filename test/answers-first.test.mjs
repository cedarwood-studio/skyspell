// "Show first, then describe": a question whose answer is public data, on a blank screen or over an earlier answer, is ONE call, build
// with present, answered at once, with no think before it and no offer. What is tested: the real policy text, as both vendors'
// adapters send it to their (stand-in) models, says so unambiguously; a stand-in model that follows it reaches the app in one call
// through each adapter (Gemini Live: direct function calls; GPT Live: its Responses backend, one call at a time); a follow-up is one
// quick call and never think; the page's context says a blank screen is blank. No model, no key, no network beyond loopback.
// (What the real models then do is checked by tools/voice-text.mjs, with a key.)
import test from 'node:test'
import assert from 'node:assert/strict'
import { WebSocketServer } from 'ws'
import { GeminiVoice, OpenAIVoice, GEMINI_INSTRUCTIONS, OPENAI_BACKEND_INSTRUCTIONS, OPENAI_LIVE_INSTRUCTIONS, SPEAK_POLICY } from '../src/live/voice.ts'
import { CONDUCTOR_INSTRUCTIONS, WRITE_POLICY } from '../src/live/conductor.ts'
import { resumeContext } from '../src/live/resume.ts'
import { Hub, TOOLS } from '../src/live/hub.ts'
import { loadConfig } from '../src/server/server.ts'
import { fakeHost } from './fake-host.mjs'
import { start, page } from './fake-page.mjs'

const sleep = ms => new Promise(r => setTimeout(r, ms))
async function fakeVendor(onConn) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise(r => wss.on('listening', r))
  wss.on('connection', ws => onConn(ws))
  return { url: `ws://127.0.0.1:${wss.address().port}/`, close: () => new Promise(r => { for (const c of wss.clients) c.terminate(); wss.close(r) }) }
}
const spend = () => ({ check: () => null, add() {}, flush() {} })
const ASK = 'what is the weather in Denver'
const BUILD_ARGS = { instruction: 'show the 7-day weather forecast for Denver, read live from the Open-Meteo forecast API', present: true, repeat: false }

test('the policy, as every instruction set carries it: on a blank screen the first and only call is build with present, never think first, never an offer; the offer is for the user\'s own app', () => {
  for (const [name, text] of [['Gemini', GEMINI_INSTRUCTIONS], ['GPT Live backend', OPENAI_BACKEND_INSTRUCTIONS], ['typed conductor', CONDUCTOR_INSTRUCTIONS]]) {
    assert.match(text, /your first and only call is build with present true/, name)
    assert.match(text, /Do not call think first/, name)
    // (data no service without a key serves is looked up by the editor before it builds: research true, never a think call first)
    assert.match(text, /When no public service without a key can supply it [^.]*set research true on that build[^.]*; do not call think for it/, name)
    assert.match(text, /On a blank screen, or over an answer you presented, build at once: never ask first whether they want it on screen/, name)
    assert.match(text, /Over an app of their own[^]*answer aloud and make one short offer to show it/, name)
    assert.match(text, /is one call, build with present and follow_up true and just the change[^.]*no think/, name)
    assert.match(text, /Describe it in a sentence or two|describe it in a sentence or two/i, name)
    assert.match(text, /Before a wait\. When what you are about to start will take more than about two seconds/, name)
    assert.match(text, /None before a quick edit, an undo or an answer build/, name)
    assert.doesNotMatch(text, /if you need the figures to speak, call think/, `${name}: the old wording that invited think first is gone`)
  }
  // the lines that said "no follow-up offers" and "say nothing until the result arrives" make room for the two exceptions
  assert.match(SPEAK_POLICY, /apart from the one short acknowledgment before a wait/); assert.match(WRITE_POLICY, /apart from the one short acknowledgment before a wait/)
  assert.match(SPEAK_POLICY, /the one short offer to show an answer/)
  assert.match(OPENAI_LIVE_INSTRUCTIONS, /one short acknowledgment before a wait of more than a couple of seconds/)
  assert.match(OPENAI_LIVE_INSTRUCTIONS, /puts it on screen at once, without asking first/)
  assert.match(TOOLS.find(t => t.name === 'think').description, /Not for public data that an app can read/)
})

test('the page context says a blank screen is blank, whatever was talked about before', () => {
  const ctx = resumeContext({ kind: 'React', requests: [], jobs: ['a job ended'], talk: 'we talked about the last app', blank: true })
  assert.match(ctx, /The screen is blank right now: nothing is built on it yet, whatever was done or said before\. An answer worth looking at goes on it at once, without asking first\./)
  assert.doesNotMatch(resumeContext({ kind: 'React', requests: ['make a timer'], blank: false }), /screen is blank/)
})

test('Gemini Live: the policy reaches the model, and a model that follows it makes one call, build with present; its result goes back at once, with no think in between', async () => {
  const got = []
  const vendor = await fakeVendor(ws => ws.on('message', d => {
    const m = JSON.parse(d); got.push(m)
    if (m.setup) ws.send(JSON.stringify({ setupComplete: {} }))
    if (m.realtimeInput?.text) ws.send(JSON.stringify({ toolCall: { functionCalls: [{ id: 'f1', name: 'build', args: BUILD_ARGS }] } }))
  }))
  const calls = []
  const hub = new Hub(async c => { calls.push(c.name); await sleep(30); return { ok: true, summary: 'Done: rewrote the app. It is on screen now, with its data loaded.' } })
  const cfg = loadConfig(null)
  const io = { toPage() {}, audioToPage() {}, call: c => hub.call(c), log: null }
  const v = new GeminiVoice(cfg, { ...cfg.voices.google, url: vendor.url }, spend(), () => 'k', io, 'code')
  assert.ok(v.start())
  const t0 = Date.now(); while (!v.started && Date.now() - t0 < 3000) await sleep(20)
  v.text(ASK)
  const until = Date.now() + 3000; while (!got.some(m => m.toolResponse) && Date.now() < until) await sleep(20)
  const setup = got.find(m => m.setup).setup
  assert.equal(setup.systemInstruction.parts[0].text, GEMINI_INSTRUCTIONS)
  const decl = setup.tools[0].functionDeclarations
  assert.ok(decl.every(f => f.behavior === 'NON_BLOCKING'), 'the model keeps speaking and listening while a function runs')
  assert.ok(decl.find(f => f.name === 'build').parameters.properties.present && decl.find(f => f.name === 'build').parameters.properties.follow_up)
  assert.deepEqual(calls, ['build'], 'one call, and it is the build')
  const resp = got.find(m => m.toolResponse).toolResponse.functionResponses[0]
  assert.equal(resp.name, 'build'); assert.equal(resp.scheduling, 'WHEN_IDLE', 'the model describes the screen once it is not speaking')
  v.close('test'); await sleep(50); await vendor.close()
})

test('GPT Live: the policy reaches its Responses backend, which calls one function at a time; a backend that follows it calls build with present first, and the result goes back as the function output', async () => {
  const got = []
  const vendor = await fakeVendor(ws => ws.on('message', d => {
    const m = JSON.parse(d); got.push(m)
    if (m.type === 'session.start') ws.send(JSON.stringify({ type: 'session.started', session: { id: 's' } }))
    // the typed words reach the backend as a user message (response.create): the stand-in backend answers with the build call
    if (m.type === 'response.create' && !got.some(x => x.type === 'response.item.create' && x.item?.type === 'function_call_output')) ws.send(JSON.stringify({ type: 'response.event', event: { type: 'response.output_item.done', item: { type: 'function_call', name: 'build', call_id: 'c1', arguments: JSON.stringify(BUILD_ARGS) } } }))
  }))
  const calls = []
  const hub = new Hub(async c => { calls.push(c.name); await sleep(30); return { ok: true, summary: 'Done: rewrote the app. It is on screen now, with its data loaded.' } })
  const cfg = loadConfig(null)
  const io = { toPage() {}, audioToPage() {}, call: c => hub.call(c), log: null }
  const v = new OpenAIVoice(cfg, { ...cfg.voices.openai, url: vendor.url }, spend(), () => 'k', io, 'code')
  assert.ok(v.start())
  const t0 = Date.now(); while (!v.started && Date.now() - t0 < 3000) await sleep(20)
  v.text(ASK)
  const until = Date.now() + 3000; while (!got.some(m => m.type === 'response.item.create' && m.item?.type === 'function_call_output') && Date.now() < until) await sleep(20)
  const st = got.find(m => m.type === 'session.start').session
  assert.equal(st.delegation.responses.instructions, OPENAI_BACKEND_INSTRUCTIONS)
  assert.equal(st.delegation.responses.parallel_tool_calls, false, 'one call at a time: think and build cannot be asked for in one turn, which is why build comes first and alone')
  assert.equal(st.instructions, OPENAI_LIVE_INSTRUCTIONS)
  assert.deepEqual(calls, ['build'])
  assert.match(got.find(m => m.type === 'response.item.create' && m.item?.type === 'function_call_output').item.output, /on screen now/)
  v.close('test'); await sleep(50); await vendor.close()
})

test('a follow-up on an answer app is ONE quick call that changes the parameter: the new figures on screen in about a second, and think is never called', async () => {
  const FILE = body => `<<<<<<< FILE\n${body}>>>>>>> FILE\n`
  const SR = (a, b) => `<<<<<<< SEARCH\n${a}\n=======\n${b}\n>>>>>>> REPLACE\n`
  const host = await fakeHost(rec => (rec.model === 'fake-instant' ? { text: /^You check whether/.test(rec.system || '') ? 'YES' : SR('Forecast for Austin', 'Forecast for Denver') } : { text: FILE('export default function App() {\n  return <h1>Forecast for Austin: 21 and clear</h1>\n}\n') }))
  const tier = model => ({ provider: 'fake', base_url: host.url, api_key_env: 'SKYSPELL_SHOT_KEY', model, usd_per_mtok_in: 0, usd_per_mtok_out: 0, extra: {} })
  const S = await start(host, { code_tiers: { instant: tier('fake-instant'), builder: tier('fake-builder'), strong: tier('fake-strong'), vision: tier('fake-vision') } })
  const P = await page(S)
  try {
    const results = () => P.got.filter(m => m.type === 'result')
    const call = (name, args) => { const n = results().length; P.ws.send(JSON.stringify({ type: 'call', name, args })); return P.wait(m => m.type === 'result' && results().indexOf(m) >= n && m.name === name, 20000) }
    const a = await call('build', { instruction: 'show the forecast for Austin from open-meteo.com', present: true })
    assert.ok(a.ok, a.summary)
    const seen0 = host.seen.length, t0 = Date.now()
    const f = await call('build', { instruction: 'what about Denver', present: true, follow_up: true })
    const ms = Date.now() - t0
    assert.ok(f.ok, f.summary); assert.equal(f.detail.t.tier, 'instant', 'the quick path')
    assert.equal(host.seen.slice(seen0).filter(x => x.model !== 'fake-instant' || !/^You check whether/.test(x.system || '')).length, 1, 'one model call changed the app')
    assert.match(P.sources.at(-1), /Forecast for Denver/); assert.ok(ms < 1500, `about a second or two (${ms} ms)`)
    assert.ok(!P.got.some(m => m.type === 'result' && m.name === 'think'), 'think was not called')
    assert.match(f.summary, /Describe it in a sentence or two/)
  } finally { P.ws.close(); S.server.close(); host.close() }
})

test('before a wait (Gemini Live): a think call the model did not announce gets one short notice asking for a few words; one it announced, a build, and an off switch do not', async () => {
  const run = async ({ speak = false, tool = 'think', V = {} } = {}) => {
    const got = []
    const vendor = await fakeVendor(ws => ws.on('message', d => {
      const m = JSON.parse(d); got.push(m)
      if (m.setup) ws.send(JSON.stringify({ setupComplete: {} }))
      if (m.realtimeInput?.text) {
        if (speak) ws.send(JSON.stringify({ serverContent: { outputTranscription: { text: 'Let me check on that.' } } }))
        ws.send(JSON.stringify({ toolCall: { functionCalls: [{ id: 'f1', name: tool, args: tool === 'think' ? { question: 'weather in Denver' } : BUILD_ARGS }] } }))
      }
    }))
    const hub = new Hub(async () => { await sleep(1900); return { ok: true, summary: 'Done.' } })
    const cfg = { ...loadConfig(null), think: { enabled: true } }   // (the thinking tool offered, as where it can run)
    const v = new GeminiVoice(cfg, { ...cfg.voices.google, url: vendor.url, ...V }, spend(), () => 'k', { toPage() {}, audioToPage() {}, call: c => hub.call(c), log: null }, 'code')
    assert.ok(v.start())
    const t0 = Date.now(); while (!v.started && Date.now() - t0 < 3000) await sleep(20)
    v.text(ASK)
    await sleep(1700)
    const notes = got.filter(m => m.clientContent?.turns?.[0]?.parts?.[0]?.text?.startsWith('[Session notice')).length
    v.close('test'); await sleep(50); await vendor.close()
    return notes
  }
  assert.equal(await run(), 1, 'silent model, think: one notice')
  assert.equal(await run({ speak: true }), 0, 'the model said its few words itself')
  assert.equal(await run({ tool: 'build' }), 0, 'an answer build takes a second or two: nothing to say before it')
  assert.equal(await run({ V: { ack_wait: false } }), 0, 'switched off')
})

test('the vendor-search experiment is off by default and changes nothing then; on, each vendor gets its own search beside our function tools, and the instructions say the screen is the answer when an answer is shown', async () => {
  const setupOf = async (cls, over) => {
    const got = []
    const vendor = await fakeVendor(ws => ws.on('message', d => { const m = JSON.parse(d); got.push(m); if (m.setup) ws.send(JSON.stringify({ setupComplete: {} })); if (m.type === 'session.start') ws.send(JSON.stringify({ type: 'session.started', session: { id: 's' } })) }))
    const cfg = { ...loadConfig(null), think: { enabled: true } }   // (the thinking tool offered, as where it can run)
    const V = cls === 'g' ? { ...cfg.voices.google, url: vendor.url, ...over } : { ...cfg.voices.openai, url: vendor.url, responses: { ...cfg.voices.openai.responses, ...over } }
    const v = new (cls === 'g' ? GeminiVoice : OpenAIVoice)(cfg, V, spend(), () => 'k', { toPage() {}, audioToPage() {}, call: async () => ({ ok: true, summary: 'x' }), log: null }, 'code')
    assert.ok(v.start()); const t0 = Date.now(); while (!v.started && Date.now() - t0 < 3000) await sleep(20)
    v.close('test'); await sleep(30); await vendor.close()
    return cls === 'g' ? got.find(m => m.setup).setup : got.find(m => m.type === 'session.start').session
  }
  const g0 = await setupOf('g', {}), g1 = await setupOf('g', { search: true })
  assert.equal(g0.tools.length, 1); assert.equal(g0.systemInstruction.parts[0].text, GEMINI_INSTRUCTIONS)
  assert.equal(g1.tools.length, 2); assert.deepEqual(g1.tools[1], { googleSearch: {} }); assert.ok(g1.tools[0].functionDeclarations.length > 5, 'our function tools are still there')
  assert.match(g1.systemInstruction.parts[0].text, /Quick facts\. For a plain factual question that needs no app and no research[^]*the screen is the answer/)
  const o0 = await setupOf('o', {}), o1 = await setupOf('o', { web_search: true })
  assert.ok(!o0.delegation.responses.tools.some(t => t.type === 'web_search')); assert.equal(o0.delegation.responses.instructions, OPENAI_BACKEND_INSTRUCTIONS)
  assert.ok(o1.delegation.responses.tools.some(t => t.type === 'web_search')); assert.ok(o1.delegation.responses.tools.filter(t => t.type === 'function').length > 5)
  assert.match(o1.delegation.responses.instructions, /Quick facts\./); assert.equal(o1.delegation.responses.parallel_tool_calls, false)
})
