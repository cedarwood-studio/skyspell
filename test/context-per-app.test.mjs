// The kept conversation context belongs to the app it was kept for (found in review of the one-transition change): an
// earlier app loaded in a tab that had been talking takes its own context, not the current conversation; a new app
// starts with none; and the page is not told to press Talk while an automatic reopen is still going to be tried.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { WebSocketServer } from 'ws'
import { fakeHost } from './fake-host.mjs'
import { start, page } from './fake-page.mjs'
import { EARLIER } from '../src/live/resume.ts'
import { SavedApps } from '../src/store/saved.ts'

const sleep = ms => new Promise(r => setTimeout(r, ms))
const until = async (f, ms = 8000, what = 'condition') => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error(`timed out waiting for ${what}`); await sleep(25) } }
const app = words => `import React from 'react'\n\nexport default function App() {\n  return <div className="panel"><h1>${words}</h1></div>\n}\n`
const builder = rec => (rec.model === 'fake-instant' ? { text: 'YES' } : { text: `<<<<<<< FILE\n${app(/Request: (.*)$/.exec(rec.user)?.[1] || 'x')}>>>>>>> FILE\n` })

async function vendors() {
  const V = { conns: [], refuse: [], onReady: () => {} }
  const wss = new WebSocketServer({ port: 0, host: '127.0.0.1', verifyClient: (_, cb) => { const s = V.refuse.shift(); s ? cb(false, s, 'refused') : cb(true) } })
  await new Promise(r => wss.on('listening', r))
  wss.on('connection', ws => {
    const c = { ws, got: [], closed: false, n: V.conns.length }; V.conns.push(c)
    ws.on('close', () => { c.closed = true })
    ws.on('message', d => { const m = JSON.parse(d); c.got.push(m); if (m.setup) setTimeout(() => { ws.send(JSON.stringify({ setupComplete: {} })); V.onReady(c) }, 0) })
  })
  V.url = `ws://127.0.0.1:${wss.address().port}/`
  V.close = () => new Promise(r => { for (const x of wss.clients) x.terminate(); wss.close(r) })
  return V
}
const hear = (c, text) => c.ws.send(JSON.stringify({ serverContent: { inputTranscription: { text } } }))
const seedOf = c => c.got.find(m => m.clientContent?.turns?.[0]?.parts?.[0]?.text?.startsWith(EARLIER))?.clientContent.turns[0].parts[0].text ?? null

// a tab with a voice: Talk says what it hears, Stop ends the session; its words are kept for the app on screen
async function rig() {
  const host = await fakeHost(builder)
  const V = await vendors()
  const S = await start(host, { voice_default: 'google', voices: { google: { url: V.url, api_key_env: 'SKYSPELL_SHOT_KEY', renew_if_heard_s: 120 } } })
  const P = await page(S)
  const build = async instruction => {
    const n = P.got.filter(m => m.type === 'result' && m.name === 'build').length
    P.ws.send(JSON.stringify({ type: 'call', name: 'build', args: { instruction } }))
    await P.wait(m => m.type === 'result' && m.name === 'build' && P.got.filter(x => x.type === 'result' && x.name === 'build').length > n, 15000)
  }
  const say = async words => {
    const n = V.conns.length, started = P.got.filter(m => m.type === 'live.started').length
    V.onReady = c => { if (c.n === n) setTimeout(() => hear(c, words), 20) }
    P.ws.send(JSON.stringify({ type: 'start', driver: 'google' }))
    await until(() => P.got.filter(m => m.type === 'live.started').length > started, 8000, 'Talk')
    await sleep(300)
    const seed = seedOf(V.conns[n])
    const closed = P.got.filter(m => m.type === 'live.closed').length
    P.ws.send(JSON.stringify({ type: 'stop' }))
    await until(() => P.got.filter(m => m.type === 'live.closed').length > closed, 6000, 'Stop')
    return seed
  }
  const call = async name => { const n = P.got.filter(m => m.type === 'result' && m.name === name).length; P.ws.send(JSON.stringify({ type: 'call', name, args: {} })); await until(() => P.got.filter(m => m.type === 'result' && m.name === name).length > n, 8000, name) }
  const saved = () => new SavedApps(S.state, { react: {} })
  const ids = () => fs.readdirSync(path.join(S.state, 'saved')).filter(f => f.endsWith('.json') && f !== 'names.json').sort().map(f => f.slice(0, -5))
  const end = async () => { P.ws.close(); S.server.close(); await V.close(); host.close() }
  return { P, S, V, build, say, call, saved, ids, end }
}

test('loading an earlier saved app takes that app\'s kept context, and what the tab had been saying stays with the app it was said on', async () => {
  const R = await rig()
  try {
    await R.build('one')
    assert.match(await R.say('alpha talk about the first app') ?? '', /^$|/)
    await sleep(2300)   // (kept two seconds after a change; at once when a session ends)
    const [a] = R.ids()
    await R.call('new')
    await R.build('two')
    await R.say('beta talk about the second app')
    const b = R.ids().find(i => i !== a)
    // the tab has been talking on the second app; the first is loaded
    R.P.ws.send(JSON.stringify({ type: 'restore', id: a }))
    await R.P.wait(m => m.type === 'saved.loaded' && m.id === a)
    const seed = await R.say('gamma more about the first')
    assert.match(seed, /alpha talk about the first app/, 'the first app\'s own conversation')
    assert.doesNotMatch(seed, /beta talk/, 'not the second app\'s')
    await R.build('three')   // saves to the first app's entry
    await sleep(2300)
    assert.doesNotMatch(R.saved().loadContext(a).talk, /beta talk/, 'the first app\'s kept context did not take the second app\'s conversation')
    assert.match(R.saved().loadContext(b).talk, /beta talk/, 'the second app keeps its own')
    assert.doesNotMatch(R.saved().loadContext(b).talk, /alpha talk|gamma/, 'and nothing of the first')
  } finally { await R.end() }
})

test('a new app starts with empty context; the old app keeps its own', async () => {
  const R = await rig()
  try {
    await R.build('one')
    await R.say('alpha talk about the first app')
    const [a] = R.ids()
    await R.call('new')
    await R.build('two')
    const seed = await R.say('beta talk about the second app')
    assert.doesNotMatch(seed ?? '', /alpha talk/, 'the new app\'s summary has none of the old conversation')
    await sleep(2300)
    const b = R.ids().find(i => i !== a)
    assert.doesNotMatch(R.saved().loadContext(b).talk, /alpha talk/)
    assert.match(R.saved().loadContext(a).talk, /alpha talk/, 'the old app keeps its own')
  } finally { await R.end() }
})

test('the page is not told to press Talk while a reopen is still going to be tried', async () => {
  const { GeminiVoice } = await import('../src/live/voice.ts')
  const { loadConfig } = await import('../src/server/server.ts')
  const V = await vendors()
  const cfg = loadConfig(null)
  const page = []
  let first = true
  V.onReady = c => {
    if (!first) return
    first = false
    setTimeout(() => {
      hear(c, 'and then')
      V.refuse.push(503)   // the fresh connection the goAway asks for is refused
      c.ws.send(JSON.stringify({ goAway: { timeLeft: '4.2s' } }))
      setTimeout(() => c.ws.close(1011, 'Internal error encountered.'), 1200)   // the old one closes later: the reopen follows
    }, 100)
  }
  const v = new GeminiVoice(cfg, { ...cfg.voices.google, url: V.url }, { check: () => null, add() {}, flush() {} }, () => 'k',
    { toPage: m => page.push(m), audioToPage() {}, call: async () => ({ ok: true, summary: '' }), log: null })
  try {
    assert.ok(v.start())
    await until(() => page.some(m => m.type === 'live.warning'), 5000, 'the warning')
    await until(() => page.some(m => m.type === 'live.renewed'), 6000, 'the reopen')
    assert.equal(V.conns.length, 2, 'it did reopen by itself')
    const said = page.filter(m => m.type === 'live.warning').map(m => m.text)
    assert.ok(said.length >= 1)
    for (const t of said) assert.doesNotMatch(t, /Press Talk/, t)
    v.close('test'); await sleep(3200)
  } finally { v.finish('test'); await V.close() }
})
