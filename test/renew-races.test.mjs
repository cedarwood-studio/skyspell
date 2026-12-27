// Races around Gemini's goAway reopen (src/live/voice.ts, swap): found in review.
import test from 'node:test'
import assert from 'node:assert/strict'
import { WebSocketServer } from 'ws'
import { GeminiVoice } from '../src/live/voice.ts'
import { loadConfig } from '../src/server/server.ts'
import { fenceResearch } from '../src/agents/think.ts'
import { resumeContext } from '../src/live/resume.ts'

const sleep = ms => new Promise(r => setTimeout(r, ms))
async function fakeVendor(onConn) {
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise(r => wss.on('listening', r))
  const conns = []
  wss.on('connection', ws => { const c = { ws, got: [], closed: false }; conns.push(c); ws.on('close', () => { c.closed = true }); ws.on('message', d => { const m = JSON.parse(d); c.got.push(m); onConn(c, m, conns) }) })
  return { conns, url: `ws://127.0.0.1:${wss.address().port}/`, close: () => new Promise(r => { for (const c of wss.clients) c.terminate(); wss.close(r) }) }
}
const ledger = () => ({ check: () => null, add() {}, flush() {} })
const session = (url, call, page) => {
  const cfg = { ...loadConfig(null), think: { enabled: true } }   // (the thinking tool offered, as where it can run)
  const v = new GeminiVoice(cfg, { ...cfg.voices.google, url }, ledger(), () => 'k', { toPage: m => page.push(m), audioToPage() {}, call, log: null, resume: () => resumeContext({ talk: 'User: hello' }) })
  assert.ok(v.start())
  return v
}
// the user is heard, then the vendor says it closes in 3 s: under RECONNECT_BY_MS, so the fresh session opens at once
const talkThenGoAway = ws => {
  ws.send(JSON.stringify({ serverContent: { inputTranscription: { text: 'one more thing' } } }))
  setTimeout(() => ws.send(JSON.stringify({ goAway: { timeLeft: '3s' } })), 30)
}

test('a session closed while its fresh vendor session is being set up is not continued on it', async () => {
  const vendor = await fakeVendor((c, m, conns) => {
    if (!m.setup) return
    if (conns.length === 1) { c.ws.send(JSON.stringify({ setupComplete: {} })); talkThenGoAway(c.ws) }
    else setTimeout(() => c.ws.send(JSON.stringify({ setupComplete: {} })), 400)   // a slow setup
  })
  const page = []
  const v = session(vendor.url, async () => ({ ok: true, summary: '' }), page)
  try {
    while (vendor.conns.length < 2) await sleep(20)
    v.close('time limit')   // e.g. the ceiling, while the fresh session is still being set up
    await sleep(3300)
    assert.equal(page.filter(m => m.type === 'live.renewed').length, 0, 'no "continued" after the session was closed')
    assert.equal(vendor.conns[0].got.filter(m => m.clientContent).length, 1, 'the first connection was seeded')
    assert.equal(vendor.conns[1].got.filter(m => m.clientContent).length, 0, 'the closed session is not re-seeded')
    assert.ok(page.some(m => m.type === 'live.closed'))
  } finally { v.finish('test'); await vendor.close() }
})

test('a think result that outlives the old vendor session does not ask the new one for a gist it was not given', async () => {
  const vendor = await fakeVendor((c, m, conns) => {
    if (!m.setup) return
    c.ws.send(JSON.stringify({ setupComplete: {} }))
    if (conns.length === 1) {
      c.ws.send(JSON.stringify({ serverContent: { inputTranscription: { text: 'what is the best chart library' } } }))
      c.ws.send(JSON.stringify({ toolCall: { functionCalls: [{ id: 'f1', name: 'think', args: { question: 'best chart library' } }] } }))
      setTimeout(() => c.ws.send(JSON.stringify({ goAway: { timeLeft: '3s' } })), 30)
    }
  })
  const page = []
  const v = session(vendor.url, async () => { await sleep(1200); return { ok: true, summary: fenceResearch('Chart.js is the usual pick.', { secs: 1 }) } }, page)
  try {
    await sleep(2200)
    assert.equal(vendor.conns.length, 2)
    const told = vendor.conns[1].got.filter(m => m.clientContent?.turnComplete === true).map(m => m.clientContent.turns[0].parts[0].text)
    assert.equal(told.length, 1)
    assert.doesNotMatch(told[0], /Say the gist/, told[0])
    assert.match(told[0], /think/)
  } finally { v.finish('test'); await vendor.close() }
})

test('a tool call the old vendor session makes just after the swap is still carried out, and told to the new one', async () => {
  const calls = []
  const vendor = await fakeVendor((c, m, conns) => {
    if (!m.setup) return
    c.ws.send(JSON.stringify({ setupComplete: {} }))
    if (conns.length === 1) talkThenGoAway(c.ws)
    // the old session decides on the request it heard just as the new one is ready (before the old is closed)
    else setTimeout(() => conns[0].ws.send(JSON.stringify({ toolCall: { functionCalls: [{ id: 'f9', name: 'quick_edit', args: { instruction: 'make the title red' } }] } })), 60)
  })
  const page = []
  const v = session(vendor.url, async call => { calls.push(call); return { ok: true, summary: 'Done: made 1 edit.\n<<<\n#1 h1\n>>>' } }, page)
  try {
    await sleep(1500)
    assert.equal(vendor.conns.length, 2)
    assert.deepEqual(calls.map(c => c.name), ['quick_edit'], 'the request is not lost')
    const told = vendor.conns[1].got.filter(m => m.clientContent?.turnComplete === true).map(m => m.clientContent.turns[0].parts[0].text)
    assert.deepEqual(told, ['[Session notice, not spoken by the user] The earlier request (quick_edit) has finished: Done: made 1 edit.'])
    assert.equal(vendor.conns[1].got.filter(m => m.toolResponse).length, 0, 'never answered on a session that did not make the call')
  } finally { v.finish('test'); await vendor.close() }
})
