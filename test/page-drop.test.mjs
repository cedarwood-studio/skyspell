// A page whose socket drops while Talk is on, through the real server with a stand-in Gemini Live and a stand-in page
// (no browser, no keys). Seen in testing: the page's socket dropped for one second, the server
// closed the voice session ("page closed"), nothing opened it again for the page that came back, and Talk pressed again
// right after a stop could be refused while the last session settled. The user keeps talking as if nothing happened:
// the session goes on for the page that comes back (or is opened again with the context every session starts from),
// the mute kept. test/browser.test.mjs has the page's side, with a microphone.
import test from 'node:test'
import assert from 'node:assert/strict'
import { WebSocketServer } from 'ws'
import { fakeHost } from './fake-host.mjs'
import { start, page } from './fake-page.mjs'
import { EARLIER } from '../src/live/resume.ts'
import { MUTED } from '../src/live/voice.ts'

const sleep = ms => new Promise(r => setTimeout(r, ms))
const until = async (f, ms = 8000, what = 'condition') => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error(`timed out waiting for ${what}`); await sleep(25) } }
const builder = rec => (rec.model === 'fake-instant' ? { text: 'YES' } : { text: '<<<<<<< FILE\nimport React from \'react\'\nexport default function App() { return <h1>x</h1> }\n>>>>>>> FILE\n' })

// a stand-in Gemini Live: answers setup, keeps what each connection got
async function gemini() {
  const V = { conns: [] }
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise(r => wss.on('listening', r))
  wss.on('connection', ws => {
    const c = { ws, got: [], closed: false }; V.conns.push(c)
    ws.on('close', () => { c.closed = true })
    ws.on('message', d => { const m = JSON.parse(d); c.got.push(m); if (m.setup) ws.send(JSON.stringify({ setupComplete: {} })) })
  })
  V.url = `ws://127.0.0.1:${wss.address().port}/`
  V.close = () => new Promise(r => { for (const x of wss.clients) x.terminate(); wss.close(r) })
  return V
}
const audioIn = c => c.got.filter(m => m.realtimeInput?.audio).length
const frame = () => Buffer.alloc(4800, 1)   // 100 ms of 24 kHz 16-bit audio, as the page's worklet sends
const talk = (P, cid, extra = {}) => P.ws.send(JSON.stringify({ type: 'start', driver: 'google', cid, ...extra }))
const closed = P => new Promise(r => { P.ws.on('close', r); P.ws.close() })
const serverWith = (host, V, extra = {}) => start(host, { voice_default: 'google', voices: { google: { url: V.url, api_key_env: 'SKYSPELL_SHOT_KEY' } }, ...extra })

test('a page socket that drops while Talk is on: the voice session is kept, and the page that comes back talks on in it', async () => {
  const host = await fakeHost(builder), V = await gemini()
  const S = await serverWith(host, V)
  let A, B
  try {
    A = await page(S)
    talk(A, 'c1')
    await A.wait(m => m.type === 'live.started' && m.cid === 'c1')
    for (let i = 0; i < 3; i++) A.ws.send(frame())
    await until(() => audioIn(V.conns[0]) === 3, 3000, 'audio before the drop')
    await closed(A)
    await sleep(400)
    assert.equal(V.conns[0].closed, false, 'the vendor connection is not closed at the drop')
    B = await page(S, { resume: A.resume, voice: { driver: 'google', muted: false, cid: 'c1' } })
    assert.equal(B.resumed, true)
    const back = await B.wait(m => m.type === 'live.started')
    assert.equal(back.cid, 'c1'); assert.equal(back.back, true); assert.equal(back.continued, true)
    for (let i = 0; i < 3; i++) B.ws.send(frame())
    await until(() => audioIn(V.conns[0]) === 6, 3000, 'audio after the page came back')
    assert.equal(V.conns.length, 1, 'the same vendor connection, no new session')
    assert.ok(!B.got.some(m => m.type === 'live.closed'), 'nothing told the page its session ended')
  } finally { B?.ws.close(); S.server.close(); host.close(); await V.close() }
})

test('a voice session that ended while the page was away is opened again for it, with the context, muted as it was', async () => {
  const host = await fakeHost(builder), V = await gemini()
  const S = await serverWith(host, V)
  let A, B
  try {
    A = await page(S)
    A.ws.send(JSON.stringify({ type: 'call', name: 'build', args: { instruction: 'one' } }))
    await A.wait(m => m.type === 'result' && m.name === 'build', 15000)
    talk(A, 'c1')
    await A.wait(m => m.type === 'live.started')
    A.ws.send(JSON.stringify({ type: 'mute', on: true }))
    await until(() => V.conns[0].got.some(m => m.realtimeInput?.audioStreamEnd), 3000, 'the mute')
    await closed(A)
    // while it is away, the vendor ends the connection and nothing keeps the session going: it ends
    V.conns[0].ws.close(1000)
    await sleep(600)
    B = await page(S, { resume: A.resume, voice: { driver: 'google', muted: true, cid: 'c1' } })
    await B.wait(m => m.type === 'live.started' && m.cid === 'c1')
    await until(() => V.conns.length === 2 && V.conns[1].got.some(m => m.clientContent), 3000, 'a new vendor connection')
    const texts = V.conns[1].got.filter(m => m.clientContent).map(m => m.clientContent.turns[0].parts[0].text)
    const seed = V.conns[1].got.find(m => m.clientContent?.turns[0].parts[0].text.startsWith(EARLIER))
    assert.ok(seed, 'seeded with the context every session starts from')
    assert.equal(seed.clientContent.turnComplete, false, 'no reply asked for')
    assert.ok(texts.some(t => t.includes(MUTED)), 'told the user is muted')
    for (let i = 0; i < 3; i++) B.ws.send(frame())
    await sleep(300)
    assert.equal(audioIn(V.conns[1]), 0, 'still muted: nothing heard')
    B.ws.send(JSON.stringify({ type: 'mute', on: false }))
    await sleep(100)
    for (let i = 0; i < 3; i++) B.ws.send(frame())
    await until(() => audioIn(V.conns[1]) === 3, 3000, 'heard once unmuted')
  } finally { B?.ws.close(); S.server.close(); host.close(); await V.close() }
})

test('away longer than the server keeps it: the voice session ends, and a page that comes back after is told so', async () => {
  const host = await fakeHost(builder), V = await gemini()
  const S = await serverWith(host, V, { resume_s: 1 })
  let A, B
  try {
    A = await page(S)
    talk(A, 'c1')
    await A.wait(m => m.type === 'live.started')
    await closed(A)
    await until(() => V.conns[0].closed, 6000, 'the vendor connection closed after the hold')
    B = await page(S, { resume: A.resume, voice: { driver: 'google', muted: false, cid: 'c1' } })
    assert.equal(B.resumed, false)
    const end = await B.wait(m => m.type === 'live.closed')
    assert.equal(end.cid, 'c1')
    await sleep(300)
    assert.equal(V.conns.length, 1, 'no session opened for it')
  } finally { B?.ws.close(); S.server.close(); host.close(); await V.close() }
})

test('Talk turned off while the page was away (its hello says no voice): the kept session ends', async () => {
  const host = await fakeHost(builder), V = await gemini()
  const S = await serverWith(host, V)
  let A, B
  try {
    A = await page(S)
    talk(A, 'c1')
    await A.wait(m => m.type === 'live.started')
    await closed(A)
    B = await page(S, { resume: A.resume })
    await until(() => V.conns[0].closed, 5000, 'the vendor connection closed')
    assert.ok(!B.got.some(m => m.type === 'live.started'))
  } finally { B?.ws.close(); S.server.close(); host.close(); await V.close() }
})

test('Talk pressed again right after a stop starts at once, and the session that was ending takes nothing of the new one', async () => {
  const host = await fakeHost(builder), V = await gemini()
  const S = await serverWith(host, V)
  let A
  try {
    A = await page(S)
    talk(A, 'c1')
    await A.wait(m => m.type === 'live.started' && m.cid === 'c1')
    A.ws.send(JSON.stringify({ type: 'stop' }))
    talk(A, 'c2')
    const r = await A.wait(m => (m.type === 'live.started' && m.cid === 'c2') || m.type === 'live.error')
    assert.equal(r.type, 'live.started', r.text)
    const ended = A.got.find(m => m.type === 'live.closed')
    assert.equal(ended?.cid, 'c1', 'the end of the first session names it')
    // (the first session's own timers run out after the second has started)
    await sleep(3500)
    for (let i = 0; i < 3; i++) A.ws.send(frame())
    await until(() => audioIn(V.conns[1]) === 3, 3000, 'the new session hears')
    // a second start for the same Talk is not an error
    talk(A, 'c2')
    await sleep(200)
    assert.ok(!A.got.some(m => m.type === 'live.error'), JSON.stringify(A.got.filter(m => m.type === 'live.error')))
  } finally { A?.ws.close(); S.server.close(); host.close(); await V.close() }
})

test('a session that ended while the page was away for a reason of its own (its time limit, quiet) is not opened again: the page is told why', async () => {
  const host = await fakeHost(builder), V = await gemini()
  // (a time limit of about a second, with nobody talking: the session closes at it, as it would with the page there)
  const S = await start(host, { voice_default: 'google', voices: { google: { url: V.url, api_key_env: 'SKYSPELL_SHOT_KEY', max_session_min: 0.02 } } })
  let A, B
  try {
    A = await page(S)
    talk(A, 'c1')
    await A.wait(m => m.type === 'live.started')
    await closed(A)
    await until(() => V.conns[0].closed, 8000, 'the session closed at its limit')
    await sleep(3500)
    B = await page(S, { resume: A.resume, voice: { driver: 'google', muted: false, cid: 'c1' } })
    assert.equal(B.resumed, true)
    const end = await B.wait(m => m.type === 'live.closed' || m.type === 'live.started')
    assert.equal(end.type, 'live.closed'); assert.equal(end.reason, 'time limit'); assert.equal(end.cid, 'c1')
    await sleep(300)
    assert.equal(V.conns.length, 1, 'no session opened for it')
  } finally { B?.ws.close(); S.server.close(); host.close(); await V.close() }
})
