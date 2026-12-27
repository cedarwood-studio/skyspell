// The voice vendors' own limits, as seen in testing on GPT Live: the context a session starts from was
// refused whole ("Context append text must not exceed 500 tokens"), so the voice began with nothing carried and the page
// showed the vendor's raw words; and audio arriving in a burst after an unmute was refused as faster than real time.
// Through the real server with a stand-in GPT Live that enforces both, and on the session itself with a stand-in socket.
import test from 'node:test'
import assert from 'node:assert/strict'
import { WebSocketServer, WebSocket } from 'ws'
import { fakeHost } from './fake-host.mjs'
import { start, page } from './fake-page.mjs'
import { EARLIER } from '../src/live/resume.ts'
import { OpenAIVoice, GeminiVoice, appendParts, tokenBound, APPEND_MAX, AUDIO_AHEAD_MS, AUDIO_HOLD_MS } from '../src/live/voice.ts'

const sleep = ms => new Promise(r => setTimeout(r, ms))
// (2 characters a token: what the vendor's 500-token cap allows at the least)
const TOKENS = s => Math.ceil(s.length / 2)
const strip = p => p.replace(/^\(continued, part \d+ of \d+\) /, '')

test('appendParts: a 6,000-character text arrives whole, in order, in parts each under the cap, cut at a line where it can be', () => {
  const lines = Array.from({ length: 120 }, (_, i) => `- request ${i}: make the ${i}th thing a little bigger and teal`)
  const text = `${EARLIER} header\n<<<\n${lines.join('\n')}\n>>>`.slice(0, 6000)
  const parts = appendParts(text)
  assert.ok(parts.length > 1)
  for (const p of parts) assert.ok(p.length <= APPEND_MAX && TOKENS(p) <= 500, `${p.length} chars`)
  assert.equal(parts.map(strip).join(''), text, 'nothing lost, nothing added, in order')
  assert.ok(parts.slice(0, -1).every(p => p.endsWith('\n')), 'cut at line ends')
  assert.match(parts[1], /^\(continued, part 2 of \d+\) /)
  // a text with no break at all is cut anyway; a short one is left as it is
  const flat = appendParts('x'.repeat(5000))
  assert.ok(flat.every(p => p.length <= APPEND_MAX)); assert.equal(flat.map(strip).join(''), 'x'.repeat(5000))
  assert.deepEqual(appendParts('short'), ['short'])
})

// a session with a stand-in socket that keeps what is sent
function session(Kind, V = {}) {
  const toPage = []
  const v = new Kind({}, { provider: 'x', model: 'm', label: 'X', usd_per_min: 0, ...V }, { check: () => null, add: () => {} }, () => 'k', { toPage: m => toPage.push(m) })
  const sent = []
  v.ws = { readyState: WebSocket.OPEN, send: s => sent.push(JSON.parse(s)), close() {} }
  v.started = Date.now()
  return { v, sent, toPage }
}

test('GPT Live: an oversize note or result is split under the cap, never refused; a refused request is logged, not shown in the vendor\'s words', () => {
  const { v, sent, toPage } = session(OpenAIVoice, { delegation: 'client' })
  v.note('the user is pointing at '.repeat(80))
  v.reply('d1', 'edit', { summary: 'Done: '.padEnd(1500, 'y') })
  v.seed(`${EARLIER} ${'z'.repeat(5990)}`)
  const appends = sent.filter(m => /\.append$/.test(m.type))
  assert.ok(appends.length >= 9)
  for (const m of appends) assert.ok(m.content.length <= APPEND_MAX && TOKENS(m.content) <= 500, `${m.type}: ${m.content.length} chars`)
  assert.equal(sent.filter(m => m.type === 'session.commentary.append').map(m => strip(m.content)).join(''), 'Done: '.padEnd(1500, 'y'), 'the whole result, in order')
  for (const error of [{ type: 'invalid_request_error', code: 'invalid_value', message: 'Context append text must not exceed 500 tokens.' }, { type: 'invalid_request_error', code: 'input_audio_rate_limit_exceeded', message: 'Input audio is arriving too quickly.' }])
    v.onEvent({ type: 'error', error })
  assert.deepEqual(toPage, [], 'nothing on the page for a request of ours it refused')
  v.onEvent({ type: 'error', error: { type: 'other_error', message: 'Something <b>odd</b> at https://example.invalid' } })
  assert.equal(toPage.length, 1)
  assert.doesNotMatch(toPage[0].text, /odd|example|<b>/, 'never the vendor\'s own words')
})

test('audio goes on no faster than real time: a burst waits its turn or is dropped as too late, never sent at once; muted, the queue goes', async () => {
  for (const Kind of [OpenAIVoice, GeminiVoice]) {
    const { v, sent } = session(Kind)
    const audio = () => sent.filter(m => m.type === 'session.input_audio.append' || m.realtimeInput?.audio).length
    const frame = () => Buffer.alloc(4800, 1)   // 100 ms
    // three seconds of audio held up on the way, arriving at once
    const t0 = Date.now()
    for (let i = 0; i < 30; i++) v.audio(frame())
    assert.ok(audio() <= 2, `${Kind.name}: at most ${AUDIO_AHEAD_MS} ms ahead at once (${audio()} frames)`)
    await sleep(1000)
    const ms = Date.now() - t0
    assert.ok(audio() * 100 <= ms + AUDIO_AHEAD_MS + 100, `${Kind.name}: no faster than real time (${audio()} frames in ${ms} ms)`)
    assert.ok(audio() <= AUDIO_HOLD_MS / 100 + 2, `${Kind.name}: what was too late was dropped (${audio()} sent)`)
    // frames that come in pairs every 200 ms (a jittery link at real time) all go
    await sleep(300)
    const n0 = audio()
    for (let i = 0; i < 5; i++) { v.audio(frame()); v.audio(frame()); await sleep(200) }
    await sleep(300)
    assert.equal(audio() - n0, 10, `${Kind.name}: nothing lost at real time`)
    // muted: what is waiting is not sent later
    for (let i = 0; i < 6; i++) v.audio(frame())
    v.muted = true
    const n1 = audio()
    await sleep(800)
    assert.equal(audio(), n1, `${Kind.name}: nothing sent after the mute`)
    v.closed = true
  }
})

test('through the server: a GPT Live session on an app with a long history starts with all of its context, with no error on the page', async () => {
  // a stand-in GPT Live that refuses an append over the cap as the real one does
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1' })
  await new Promise(r => wss.on('listening', r))
  const got = []
  wss.on('connection', ws => ws.on('message', d => {
    const m = JSON.parse(d); got.push(m)
    if (m.type === 'session.start') ws.send(JSON.stringify({ type: 'session.started', session: { id: 's' } }))
    if (/\.append$/.test(m.type) && m.type !== 'session.input_audio.append' && TOKENS(m.content) > 500) ws.send(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', code: 'invalid_value', message: 'Context append text must not exceed 500 tokens.', client_event_id: m.event_id } }))
  }))
  const app = words => `import React from 'react'\n\nexport default function App() {\n  return <div className="panel"><h1>${words}</h1></div>\n}\n`
  const host = await fakeHost(rec => (rec.model === 'fake-instant' ? { text: 'YES' } : { text: `<<<<<<< FILE\n${app(/Request: (.*)$/.exec(rec.user)?.[1]?.slice(0, 40) || 'x')}>>>>>>> FILE\n` }))
  const S = await start(host, { voice_default: 'openai', voices: { openai: { url: `ws://127.0.0.1:${wss.address().port}/`, api_key_env: 'SKYSPELL_SHOT_KEY' } } })
  let P
  try {
    P = await page(S)
    for (let i = 0; i < 8; i++) {
      P.ws.send(JSON.stringify({ type: 'call', name: 'build', args: { instruction: `request ${i}: ${'add a small row of snowflakes along the top edge, each one a little different, '.repeat(3)}` } }))
      await P.wait(m => m.type === 'result' && m.name === 'build' && P.got.filter(x => x.type === 'result' && x.name === 'build').length === i + 1, 15000)
    }
    P.ws.send(JSON.stringify({ type: 'start', driver: 'openai' }))
    await P.wait(m => m.type === 'live.started')
    await sleep(300)
    const backend = got.find(m => m.type === 'response.item.create' && m.item.content?.[0]?.text?.startsWith(EARLIER)).item.content[0].text
    assert.ok(backend.length > 2 * APPEND_MAX, `a long context (${backend.length} chars)`)
    const voice = got.filter(m => m.type === 'session.thinking.append' && /^earlier_/.test(m.event_id)).map(m => strip(m.content)).join('')
    assert.equal(voice, backend, 'the voice got all of it')
    assert.ok(!P.got.some(m => m.type === 'live.error'), JSON.stringify(P.got.filter(m => m.type === 'live.error')))
  } finally { P?.ws.close(); S.server.close(); host.close(); await new Promise(r => { for (const c of wss.clients) c.terminate(); wss.close(r) }) }
})

// (a strict upper bound for text that is not ASCII: no tokenizer makes more tokens of a character than its UTF-8 bytes)
const bytesOutsideAscii = s => [...s].reduce((n, ch) => n + (ch.codePointAt(0) < 128 ? 0 : Buffer.byteLength(ch)), 0)
const loneSurrogate = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/

test('appendParts: dense text that is not ASCII (CJK, emoji) stays under the cap, and no character is cut in two', () => {
  for (const unit of ['漢字のテキスト、', '日本語の説明です。\n', '🎄❄️🎁 ', 'Привет, мир. ']) {
    const text = `${EARLIER} ${unit.repeat(1000)}`.slice(0, 6000)
    const parts = appendParts(text)
    for (const p of parts) {
      assert.ok(bytesOutsideAscii(p) + [...p].filter(ch => ch.codePointAt(0) < 128).length / 2 <= 500, `${JSON.stringify(unit)}: a part of ${p.length} characters, ${bytesOutsideAscii(p)} bytes outside ASCII`)
      assert.ok(tokenBound(p) <= 500)
      assert.doesNotMatch(p, loneSurrogate, 'no character cut in two')
    }
    assert.equal(parts.map(strip).join(''), text, 'nothing lost, in order')
  }
})

test('GPT Live: an error the user must know (out of credit, a refused key, the account limited) is said in plain words; our own refused requests are not', () => {
  const { v, toPage } = session(OpenAIVoice)
  v.onEvent({ type: 'error', error: { type: 'invalid_request_error', code: 'insufficient_quota', message: 'You exceeded your current quota, please check your plan and billing details.' } })
  v.onEvent({ type: 'error', error: { type: 'invalid_request_error', code: 'invalid_api_key', message: 'Incorrect API key provided.' } })
  v.onEvent({ type: 'error', error: { type: 'requests', code: 'rate_limit_exceeded', message: 'Rate limit reached for requests.' } })
  v.onEvent({ type: 'error', error: { type: 'invalid_request_error', code: 'input_audio_rate_limit_exceeded', message: 'Input audio is arriving too quickly.' } })
  assert.deepEqual(toPage.map(m => m.type), ['live.error', 'live.error', 'live.error'])
  assert.match(toPage[0].text, /out of credit/)
  assert.match(toPage[1].text, /key/)
  assert.match(toPage[2].text, /limiting/)
  assert.doesNotMatch(toPage.map(m => m.text).join(' '), /exceeded|Incorrect|Rate limit reached/, 'never the vendor\'s own words')
})

test('audio held up once is caught up: a stall does not leave the rest of the talk late; over the hold, silence goes before speech', async () => {
  const { v, sent } = session(OpenAIVoice)
  const audio = () => sent.filter(m => m.type === 'session.input_audio.append').length
  const quiet = () => Buffer.alloc(4800)
  const loud = i => { const b = Buffer.alloc(4800); for (let k = 0; k < 2400; k++) b.writeInt16LE(k % 2 ? 8000 : -8000, k * 2); b.writeInt16LE(i, 0); return b }
  // real time, a stall of 400 ms (four frames then arrive at once), then real time for four seconds
  let n = 0
  for (let i = 0; i < 5; i++) { v.audio(quiet()); n++; await sleep(100) }
  await sleep(300)
  for (let i = 0; i < 4; i++) { v.audio(quiet()); n++ }
  for (let i = 0; i < 40; i++) { await sleep(100); v.audio(quiet()); n++ }
  await sleep(60)
  assert.ok(n - audio() <= 1, `caught up: ${n - audio()} frame(s) still waiting after the stall, four seconds on`)
  // a burst of 1.5 s: speech first, then silence; what is dropped is the silence
  v.audioQ.length = 0; v.audioQd = 0; await sleep(300)
  const before = sent.length
  for (let i = 0; i < 5; i++) v.audio(loud(i + 1))
  for (let i = 0; i < 10; i++) v.audio(quiet())
  await sleep(1200)
  const got = sent.slice(before).filter(m => m.type === 'session.input_audio.append').map(m => Buffer.from(m.audio, 'base64'))
  const speech = got.filter(b => b.readInt16LE(2) !== 0).map(b => b.readInt16LE(0))
  assert.deepEqual(speech, [1, 2, 3, 4, 5], 'every frame of speech went, in order')
  v.closed = true
})

test('the page\'s own frames (2,432 samples, a little over 100 ms) go at real time, on both vendors', async () => {
  for (const Kind of [OpenAIVoice, GeminiVoice]) {
    const { v, sent } = session(Kind)
    const audio = () => sent.filter(m => m.type === 'session.input_audio.append' || m.realtimeInput?.audio).length
    try {
      for (let i = 0; i < 15; i++) { v.audio(Buffer.alloc(4864, 1)); await sleep(101) }
      await sleep(150)
      assert.equal(audio(), 15, `${Kind.name}: every frame went`)
    } finally { v.closed = true; clearTimeout(v.pumpTimer) }
  }
})
