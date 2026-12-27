// The real server with a stand-in page: the socket, answering each final version with a render and an outline, as the
// real page does, and the screenshot upload route. For tests that go through the server without a browser.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { WebSocket } from 'ws'
import { loadConfig, makeServer } from '../src/server/server.ts'

export const HEADER = 'X-Shot-Login'

// (state: an existing state folder, for a server started again on what an earlier one left, as after a restart; typed
// words go by the word rule unless a test sets conductor)
export async function start(host, extra = {}, state = null, opts = {}) {
  process.env.SKYSPELL_SHOT_KEY = 'test-key'
  state ||= fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-shot-test-'))
  const cfgFile = path.join(state, 'config.json')
  const tier = model => ({ provider: 'fake', base_url: host.url, api_key_env: 'SKYSPELL_SHOT_KEY', model, usd_per_mtok_in: 0, usd_per_mtok_out: 0, extra: {} })
  fs.writeFileSync(cfgFile, JSON.stringify({ listen: { host: '127.0.0.1', port: 0 }, state_dir: state, daily_usd: 5, require_identity: true, identity_header: HEADER, allowed_logins: ['owner'], router: false, conductor: false, team: { enabled: false },
    code_tiers: { instant: tier('fake-instant'), builder: tier('fake-builder'), vision: tier('fake-vision') }, ...extra }))
  const server = makeServer(loadConfig(cfgFile), opts)
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  return { server, state, base: `http://127.0.0.1:${server.address().port}`, h: { [HEADER]: 'owner' } }
}

// a page: the socket, answering each final version with a render and an outline, as the real page does. opts:
// resume (the token a page that comes back names), source (the version it says it shows), headers (other identity),
// voice (what its hello says of Talk: { driver, muted, cid } while it is on), settled(m) (more fields for an answer's settled
// outline: the requests that failed), onFinal(m, ws) (called with each final version, to send more as the frame would),
// hello (more fields for its hello: the browser's zone and locales)
export async function page(S, opts = {}) {
  const ws = new WebSocket(`${S.base.replace('http', 'ws')}/api/live${opts.resume ? `?r=${opts.resume}` : ''}`, { headers: opts.headers || S.h })
  const got = []
  const waiters = []
  const P = { ws, got, id: null, sources: [] }
  // (every page socket of this server, so a test's finally can close them: one left open keeps the run alive)
  ;(S.pages ||= new Set()).add(ws)
  ws.on('message', (data, bin) => {
    if (bin) return
    const m = JSON.parse(data.toString())
    got.push(m)
    if (m.type === 'conn') { P.id = m.id; P.resume = m.resume; P.resumed = m.resumed }
    if (m.type === 'code.source' && m.final) {
      P.sources.push(m.source)
      const lines = m.source.split('\n').filter(Boolean)
      setTimeout(() => ws.send(JSON.stringify({ type: 'code.rendered', n: m.n, ok: true, empty: false, t: { compile_ms: 1 } })), 3)
      setTimeout(() => ws.send(JSON.stringify({ type: 'code.outline', n: m.n, text: `window 800x600\n${lines.map((l, i) => `#${i + 1} text "${l}"`).join('\n')}`, vis: `${m.source.length}`, count: lines.length, errors: [] })), 6)
      // an answer's page (src/pipeline/present.ts) is read again when its data has landed: the same lines, with the state the source sets
      opts.onFinal?.(m, ws)
      if (m.settle) setTimeout(() => ws.send(JSON.stringify({ type: 'code.outline', n: m.n, settled: true, ...(opts.settled ? opts.settled(m) : {}), ...(/data-answer-state=\{?["'](\w+)/.exec(m.source) ? { answer: /data-answer-state=\{?["'](\w+)/.exec(m.source)[1] } : {}), text: `window 800x600\n${lines.map((l, i) => `#${i + 1} text "${l}"`).join('\n')}`, vis: `${m.source.length}`, count: lines.length, errors: [] })), 12)
    }
    // the look tool's outline of what is on screen: the last version's lines
    if (m.type === 'code.look') {
      const lines = (P.sources.at(-1) || '').split('\n').filter(Boolean)
      setTimeout(() => ws.send(JSON.stringify({ type: 'code.outline', id: m.id, text: `window 800x600\n${lines.map((l, i) => `#${i + 1} text "${l}"`).join('\n')}`, vis: 'v', count: lines.length, errors: [] })), 3)
    }
    // a picture of the app (look with a picture): opts.capture(m) says what the page sends back, by default a small JPEG
    if (m.type === 'code.capture') {
      const r = opts.capture ? opts.capture(m) : { ok: true, data: tinyJpeg(64, 48).toString('base64'), w: 64, h: 48, mode: 'page', notes: [] }
      if (r) setTimeout(() => ws.send(JSON.stringify({ type: 'code.picture', id: m.id, ...r })), opts.captureMs ?? 5)
    }
    for (const w of waiters.slice()) if (w.test(m)) { waiters.splice(waiters.indexOf(w), 1); w.resolve(m) }
  })
  await new Promise((r, no) => { ws.on('open', r); ws.on('error', no) })
  P.wait = (test, ms = 8000) => new Promise((resolve, reject) => {
    const had = got.find(test); if (had) return resolve(had)
    const t = setTimeout(() => reject(new Error(`timed out waiting (${got.map(m => m.type).join(',')})`)), ms)
    waiters.push({ test, resolve: m => { clearTimeout(t); resolve(m) } })
  })
  ws.send(JSON.stringify({ type: 'hello', target: 'react', source: opts.source ?? null, ...(opts.voice ? { voice: opts.voice } : {}), ...(opts.hello || {}) }))
  await P.wait(m => m.type === 'conn')
  return P
}
export const upload = (S, P, body, headers = {}) => fetch(`${S.base}/api/image?c=${P.id}`, { method: 'POST', headers: { ...S.h, 'content-type': 'application/octet-stream', ...headers }, body })

// a small, well-formed JPEG (headers, one scan, the end marker; not meant to be decoded): what src/pipeline/image.ts accepts
export function tinyJpeg(w, h, fill = 0x12) {
  const sof = [0xff, 0xc0, 0x00, 0x11, 0x08, h >> 8, h & 255, w >> 8, w & 255, 0x03, 0x01, 0x22, 0x00, 0x02, 0x11, 0x01, 0x03, 0x11, 0x01]
  const sos = [0xff, 0xda, 0x00, 0x0c, 0x03, 0x01, 0x00, 0x02, 0x11, 0x03, 0x11, 0x00, 0x3f, 0x00]
  return Buffer.from([0xff, 0xd8, ...sof, ...sos, fill, 0x34, 0x56, 0xff, 0xd9])
}
