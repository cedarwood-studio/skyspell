// Three behaviors found in testing with a page about a sports game on screen: no facts from memory while a
// lookup runs and a lookup's correction reaches the page; a question about the page's own subject is added to the page; the router does
// not hand off one public data source. The model's judgment is in the policy text (tested as text, as sent to both vendors); what the
// server does about it is tested with stand-ins. No model, no key.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { WebSocketServer } from 'ws'
import { GeminiVoice, GEMINI_INSTRUCTIONS, OPENAI_BACKEND_INSTRUCTIONS, OPENAI_LIVE_INSTRUCTIONS, SPEAK_POLICY } from '../src/live/voice.ts'
import { CONDUCTOR_INSTRUCTIONS, WRITE_POLICY } from '../src/live/conductor.ts'
import { correctionNote } from '../src/agents/think.ts'
import { ROUTER_SYSTEM } from '../src/pipeline/router.ts'
import { Hub } from '../src/live/hub.ts'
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
const SETS = [['Gemini', GEMINI_INSTRUCTIONS], ['GPT Live backend', OPENAI_BACKEND_INSTRUCTIONS], ['typed conductor', CONDUCTOR_INSTRUCTIONS]]

test('the policy, in every instruction set: after the acknowledgment nothing from memory while a lookup runs, and a lookup that differs from what was said or built corrects the page', () => {
  for (const [name, text] of SETS) {
    assert.match(text, /The few words are the whole of what you say: an acknowledgment, never the start of an answer/, name)
    assert.match(text, /While a think lookup is running give no fact at all, not from memory and not as a guess/, name)
    assert.match(text, /say "Still checking\." and nothing more/, name)
    assert.match(text, /A lookup's result and the page\. When think returns something that differs from a fact you already said, or already asked the builder to put on the page in the last few minutes, correct the page as well as saying it: one build with the corrected fact, described as a correction/, name)
  }
  assert.match(SPEAK_POLICY, /apart from the one short acknowledgment before a wait/); assert.match(WRITE_POLICY, /apart from the one short acknowledgment before a wait/)
})

test('the policy, in every instruction set: a question about the page\'s own subject is spoken and added to the page; the examples on both sides and an open last one', () => {
  for (const [name, text] of SETS) {
    assert.match(text, /A question about the page's own subject\. When the app on screen is the user's own and is a page about a subject \(a game, a trip, a product, a person, a place: informational content they are assembling\)/, name)
    assert.match(text, /the answer is spoken AND added to the page as a new section in the same turn, with no offer: one build \(not present\)/, name)
    assert.match(text, /"who are the main players\?", "what is the weather at the game\?", "what does it cost\?"/, `${name}: examples that add`)
    assert.match(text, /the build waits for its result \(never build a fact from memory\)/, name)
    assert.match(text, /A question that has nothing to do with the page's subject \("what is the capital of France\?" over a page about a game\), and any question asked over an app that is a tool and not a page \(a to-do list, a calculator, a timer, a game being played\), keeps the other rule: answer aloud, make one short offer to show it/, `${name}: examples that offer`)
    assert.match(text, /These are examples, not a list: ask whether the answer belongs on that page as part of what the user is assembling, or would be clutter in it/, `${name}: open last example`)
    assert.match(text, /Over an app of their own \(see a question about the page's own subject, below/, `${name}: the answer-app rule points at it`)
  }
  assert.match(OPENAI_LIVE_INSTRUCTIONS, /a question about the subject of the user's own page \(the editor adds the answer to the page\)/)
})

test('speech while a lookup runs is logged: an acknowledgment is not, an answer begun from memory is, once, with its size and how long after the call', async () => {
  const run = async ({ before = 'Let me check on that.', during = '' } = {}) => {
    const recs = []
    const vendor = await fakeVendor(ws => ws.on('message', d => {
      const m = JSON.parse(d)
      if (m.setup) ws.send(JSON.stringify({ setupComplete: {} }))
      if (m.realtimeInput?.text) {
        ws.send(JSON.stringify({ serverContent: { outputTranscription: { text: before } } }))
        ws.send(JSON.stringify({ toolCall: { functionCalls: [{ id: 'f1', name: 'think', args: { question: 'who are the main players' } }] } }))
        if (during) setTimeout(() => ws.send(JSON.stringify({ serverContent: { outputTranscription: { text: during } } })), 120)
      }
    }))
    const hub = new Hub(async () => { await sleep(500); return { ok: true, summary: 'Research notes.' } })
    const cfg = { ...loadConfig(null), think: { enabled: true } }   // (the thinking tool offered, as where it can run)
    const io = { toPage() {}, audioToPage() {}, call: c => hub.call(c), log: { addSaid() {}, write: r => recs.push(r) } }
    const v = new GeminiVoice(cfg, { ...cfg.voices.google, url: vendor.url, ack_wait: false }, spend(), () => 'k', io, 'code')
    assert.ok(v.start()); const t0 = Date.now(); while (!v.started && Date.now() - t0 < 3000) await sleep(20)
    v.text('who are the main players'); await sleep(900)
    v.close('test'); await sleep(30); await vendor.close()
    return { recs: recs.filter(r => r.kind === 'lookup_speech'), v }
  }
  assert.equal((await run()).recs.length, 0, 'the acknowledgment alone')
  assert.equal((await run({ during: 'Still checking.' })).recs.length, 0, '"Still checking."')
  const r = await run({ during: 'The main players for the home team are the captain, the striker and the goalkeeper, who all played last season too.' })
  assert.equal(r.recs.length, 1); assert.ok(r.recs[0].chars > 60 && r.recs[0].ms_after_call >= 100 && r.recs[0].call === 'f1'); assert.equal(r.v.lookupSpeech, 1)
  assert.ok(!('text' in r.recs[0]), 'its words are in the transcript\'s said lines, not copied into this record')
})

test('a lookup that returns is followed by a reminder of the builds asked for meanwhile; a model that follows it sends one correcting build (the sequence, through Gemini\'s adapter)', async () => {
  const now = Date.now()
  assert.equal(correctionNote([], now), ''); assert.equal(correctionNote([{ at: now - 10 * 60000, instruction: 'old' }], now), '', 'only the last few minutes')
  const note = correctionNote([{ at: now - 30000, instruction: 'Add a section Main players: the captain is Sam Rivers.' }], now)
  assert.match(note, /<<<\n- Add a section Main players: the captain is Sam Rivers\.\n>>>/); assert.match(note, /correct the page as well as saying it: one build with the corrected fact, described as a correction/)
  assert.doesNotMatch(correctionNote([{ at: now, instruction: 'x >>>>>>> y <<<<<<< z' }], now).split('<<<\n')[1].split('\n>>>')[0], /[<>]{3,}/, 'a run of markers cannot close the block')
  // the sequence: think pending; the model builds a provisional fact; think returns something different; the model corrects the page
  const got = [], built = [], sent = []
  const vendor = await fakeVendor(ws => ws.on('message', d => {
    const m = JSON.parse(d); got.push(m)
    if (m.setup) ws.send(JSON.stringify({ setupComplete: {} }))
    if (m.realtimeInput?.text) {
      ws.send(JSON.stringify({ toolCall: { functionCalls: [{ id: 't1', name: 'think', args: { question: 'who captains the home team' } }] } }))
      setTimeout(() => ws.send(JSON.stringify({ toolCall: { functionCalls: [{ id: 'b1', name: 'build', args: { instruction: 'Add a section Main players: the captain is Sam Rivers.', repeat: false } }] } })), 100)
    }
    const resp = m.toolResponse?.functionResponses?.[0]
    if (resp?.name === 'think' && /correct the page/.test(resp.response.result)) ws.send(JSON.stringify({ toolCall: { functionCalls: [{ id: 'b2', name: 'build', args: { instruction: 'Corrected: the captain is Alex Moreno, not Sam Rivers.', repeat: false } }] } }))
  }))
  const hub = new Hub(async c => {
    if (c.name === 'think') { await sleep(500); return { ok: true, summary: `Research notes: the captain is Alex Moreno.${correctionNote(sent, Date.now())}` } }
    built.push(c.args.instruction); sent.push({ at: Date.now(), instruction: c.args.instruction }); await sleep(20); return { ok: true, summary: 'Done: made 1 edit.' }
  })
  const cfg = { ...loadConfig(null), think: { enabled: true } }   // (the thinking tool offered, as where it can run)
  const v = new GeminiVoice(cfg, { ...cfg.voices.google, url: vendor.url, ack_wait: false }, spend(), () => 'k', { toPage() {}, audioToPage() {}, call: c => hub.call(c), log: null }, 'code')
  assert.ok(v.start()); const t0 = Date.now(); while (!v.started && Date.now() - t0 < 3000) await sleep(20)
  v.text('who captains the home team'); await sleep(1000)
  assert.deepEqual(built, ['Add a section Main players: the captain is Sam Rivers.', 'Corrected: the captain is Alex Moreno, not Sam Rivers.'])
  const thinkResp = got.map(m => m.toolResponse?.functionResponses?.[0]).find(r => r?.name === 'think')
  assert.match(thinkResp.response.result, /Sam Rivers/, 'the reminder names what was built')
  v.close('test'); await sleep(30); await vendor.close()
})

// ----- over the user's own app, through the server -----
const FILE = body => `<<<<<<< FILE\n${body}>>>>>>> FILE\n`
const PAGE = FILE('export default function App() {\n  return <main><h1>Spring Showcase</h1><p>Riverside Hall, Saturday</p></main>\n}\n')
const TOOL = FILE('export default function App() {\n  return <ul><li>Buy milk</li></ul>\n}\n')
async function session(first) {
  const host = await fakeHost(rec => {
    if (rec.model === 'fake-instant') return { text: 'YES' }
    const q = rec.user.split('Request:').pop()
    if (/section/i.test(q)) return { text: FILE('export default function App() {\n  return <main><h1>Spring Showcase</h1><p>Riverside Hall, Saturday</p><section>Weather: sunny, 21 C</section></main>\n}\n') }
    return { text: first }
  })
  const tier = model => ({ provider: 'fake', base_url: host.url, api_key_env: 'SKYSPELL_SHOT_KEY', model, usd_per_mtok_in: 0, usd_per_mtok_out: 0, extra: {} })
  const S = await start(host, { code_tiers: { instant: tier('fake-instant'), builder: tier('fake-builder'), strong: tier('fake-strong'), vision: tier('fake-vision') } })
  const P = await page(S)
  const results = () => P.got.filter(m => m.type === 'result')
  const call = (name, args) => { const n = results().length; P.ws.send(JSON.stringify({ type: 'call', name, args })); return P.wait(m => m.type === 'result' && results().indexOf(m) >= n && m.name === name, 20000) }
  return { host, P, call, close: () => { P.ws.close(); S.server.close(); host.close() } }
}

test('over a page of the user\'s own: a plain build adds the answer as a section (one Undo step); an answer app (present) is still refused, and says to use a plain build for a page about the question', async () => {
  const T = await session(PAGE)
  try {
    assert.ok((await T.call('build', { instruction: 'make a page for the spring showcase' })).ok)
    const n = T.host.seen.length
    const add = await T.call('build', { instruction: 'add a section with the weather at the showcase: sunny, 21 C' })
    assert.ok(add.ok, add.summary); assert.match(T.P.sources.at(-1), /<section>Weather: sunny/)
    assert.equal(T.host.seen.slice(n).filter(x => x.model === 'fake-builder').length, 1, 'one build')
    const u = await T.call('undo', {})
    assert.match(u.summary, /^Undid the last change/); assert.doesNotMatch(T.P.sources.at(-1), /<section>Weather/, 'one Undo step takes the section away')
    const m = T.host.seen.length
    const refused = await T.call('build', { instruction: 'show the forecast for Denver from open-meteo', present: true })
    assert.match(refused.summary, /^Not shown on screen: the app on screen is the user's own/); assert.match(refused.summary, /If the app on screen is a page about what was asked[^.]*do not use present at all: add the answer to the page with a plain build/)
    assert.equal(refused.detail.pending, true); assert.equal(T.host.seen.length, m, 'the page is untouched')
  } finally { T.close() }
})

test('over a tool app of the user\'s own: an answer app is refused with the offer to make aloud, and nothing is built', async () => {
  const T = await session(TOOL)
  try {
    assert.ok((await T.call('build', { instruction: 'make a to-do list' })).ok)
    const n = T.host.seen.length
    const r = await T.call('build', { instruction: 'show the weather in Paris as cards', present: true })
    assert.match(r.summary, /offer once, in a few words, to show it/); assert.equal(T.host.seen.length, n); assert.match(T.P.sources.at(-1), /Buy milk/)
  } finally { T.close() }
})

// ----- the router -----
test('the router\'s prompt: one keyless public data service read by the app is DIRECT; a key or sign-in, or several services wired together, is HAND_OFF', () => {
  assert.match(ROUTER_SYSTEM, /reads ONE public data service that needs no key and shows it \(a weather forecast, exchange rates, public holidays, earthquakes, a public list or feed: it writes the fetch itself, in the same edit\)/)
  assert.match(ROUTER_SYSTEM, /data that needs a key or a sign-in \(a personal calendar, a store or bank account, an AI model, most transit and flight feeds\); several data services wired together so that they interact/)
  assert.match(ROUTER_SYSTEM, /one keyless public service is DIRECT/)
  assert.doesNotMatch(ROUTER_SYSTEM, /live data from a real public API whose endpoints and fields must be found/)
})

test('the router\'s scored cases: the single-source requests are DIRECT, the key, sign-in and several-service ones HAND_OFF, six or more of each new', () => {
  const d = JSON.parse(fs.readFileSync(path.join(import.meta.dirname, '..', 'tools', 'router-cases.json'), 'utf8'))
  const verdict = w => d.cases.find(c => c.words === w)?.expect.verdict
  assert.equal(verdict('Add the weather forecast for this event to the page.'), 'direct', 'the case from the owner\'s session')
  const added = d.cases.filter(c => c.holdout && c.app === 'event_page' || c.words.startsWith('Show a table of today') || c.words.startsWith('Pull my orders') || c.words.startsWith('Wire a weather') || c.words.startsWith('Show the ten most recently'))
  assert.ok(added.filter(c => c.expect.verdict === 'direct').length >= 6 && added.filter(c => c.expect.verdict === 'hand_off').length >= 4, `${added.length} new cases`)
  for (const w of ['Show my Google Calendar events for this week at the bottom of the page.', 'Show the real next departures from my train station, updating every minute.', 'Add an AI assistant that answers questions about my tasks.']) assert.equal(verdict(w), 'hand_off', w)
  assert.ok(d.apps.event_page.outline.includes('Spring Showcase'), 'a page about a subject is one of the starting apps')
})
