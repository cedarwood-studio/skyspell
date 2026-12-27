// An answer shown next to a spoken one, through a real frame (src/pipeline/present.ts): its data arrives after its first paint, so the
// outline the voice reads is taken when the page has settled, and a page whose data does not come is taken back. Stand-in model
// host, real page and frame. Skipped unless PLAYWRIGHT_CORE points at a playwright-core install; SKYSPELL_BROWSERS picks the browsers.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadConfig, makeServer } from '../src/server/server.ts'
import { launch, runScenario } from '../tools/browser-replay.mjs'
import { fakeHost } from './fake-host.mjs'

const PW = process.env.PLAYWRIGHT_CORE
const BROWSERS = (process.env.SKYSPELL_BROWSERS || 'firefox,chromium').split(',').map(s => s.trim()).filter(Boolean)
const FILE = body => `<<<<<<< FILE\n${body}>>>>>>> FILE\n`
const app = (effect, view) => FILE(`import React, { useEffect, useState } from 'react'\nexport default function App() {\n  const [d, setD] = useState(null)\n  useEffect(() => { ${effect} }, [])\n  return ${view}\n}\n`)
const APPS = {
  // data after 900 ms: first paint says Loading, then the figures, with the state set by the page
  slow: app("setTimeout(() => setD('Austin: 21 C and clear'), 900)", "<div className=\"app\" data-answer-state={d ? 'ready' : 'loading'}>{d || 'Loading the forecast...'}</div>"),
  // the same without the page saying its state: the page is judged by when it stops changing
  quiet: app("fetch('https://no-such-host.invalid/forecast').catch(() => setTimeout(() => setD('Paris: 18 C and cloudy'), 50))", "<div className=\"app\">{d || 'Loading the forecast...'}</div>"),
  // a real request that fails after the first draw (no such host), said by the page's own state
  fails: app("fetch('https://no-such-host.invalid/forecast').then(r => r.json()).then(setD).catch(() => setD('x'))", "<div className=\"app\" data-answer-state={d ? 'error' : 'loading'}>{d ? 'Something went wrong.' : 'Loading the forecast...'}</div>"),
  // a request that fails and a page that does not say its state: the words ("Something went wrong") are what is left to judge by
  failsQuiet: app("fetch('https://no-such-host.invalid/forecast').then(r => r.json()).then(setD).catch(() => setD('x'))", "<div className=\"app\">{d ? 'Something went wrong. Try again later.' : 'Loading the forecast...'}</div>"),
  // a service that answers 404 (a stand-in, below): the page says error, and the frame says which request and its status
  status: app("fetch('https://api.example.test/schedule?week=1&league=two').then(r => { if (!r.ok) throw new Error('bad'); return r.json() }).then(() => setD('ok')).catch(() => setD('error'))", "<div className=\"app\" data-answer-state={d === 'ok' ? 'ready' : d ? 'error' : 'loading'}>{d === 'error' ? 'Could not get the schedule.' : d ? 'Week 1' : 'Loading...'}</div>"),
  // the same through XMLHttpRequest, with a key in its query and a fragment: the frame names it with the key's value hidden
  xhr: app("const x = new XMLHttpRequest(); x.open('GET', 'https://api.example.test/weather?q=Paris&appid=s3cret#top'); x.onload = () => setD(x.status === 200 ? 'ok' : 'error'); x.onerror = () => setD('error'); x.send()", "<div className=\"app\" data-answer-state={d === 'ok' ? 'ready' : d ? 'error' : 'loading'}>{d === 'error' ? 'Could not get the weather.' : d ? 'Paris' : 'Loading...'}</div>"),
  // a valid answer that says so: nothing in this range; it is not a failure
  empty: app("setTimeout(() => setD('none'), 500)", "<div className=\"app\" data-answer-state={d ? 'empty' : 'loading'}>{d ? 'Could not find any holidays in this range.' : 'Loading...'}</div>"),
}
const which = rec => { const q = rec.user.split('Request:').pop(); return Object.keys(APPS).find(k => q.includes(`[${k}]`)) || 'slow' }

async function startServer(host) {
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-present-'))
  process.env.SKYSPELL_PRESENT_KEY = 'k'
  const tier = model => ({ provider: 'fake', base_url: host.url, api_key_env: 'SKYSPELL_PRESENT_KEY', model, usd_per_mtok_in: 0, usd_per_mtok_out: 0, extra: {} })
  const file = path.join(state, 'config.json')
  fs.writeFileSync(file, JSON.stringify({ listen: { host: '127.0.0.2', port: 0 }, state_dir: state, daily_usd: 5, conductor: false, router: false, team: { enabled: false }, escalate: { present_watch_s: 0 }, code_tiers: { instant: tier('fake-instant'), builder: tier('fake-builder'), strong: tier('fake-strong'), vision: tier('fake-vision') } }))
  const server = makeServer(loadConfig(file))
  await new Promise(r => server.listen(0, '127.0.0.2', r))
  return { server, url: `http://127.0.0.2:${server.address().port}/` }
}

for (const name of BROWSERS) {
  test(`${name}: an answer's outline is taken when its data has landed, and a page whose data does not come is taken back`, { skip: !PW && 'PLAYWRIGHT_CORE is not set', timeout: 240000 }, async t => {
    const host = await fakeHost(rec => (rec.model === 'fake-instant' ? { text: 'YES' } : { text: APPS[which(rec)] }))
    const S = await startServer(host)
    const browser = await launch(name)
    const run = async kind => {
      const sc = { name: kind, mode: 'code', edit_model: 'real', source: 'starter', steps: [{ call: 'build', args: { instruction: `show the forecast [${kind}]`, present: true } }, { check: { name: 'on screen', script: 'return { ok: true, detail: h.pageText().slice(0, 100) }' } }] }
      const r = await runScenario(browser, sc, { url: S.url, timeoutMs: 90000, route: ['https://api.example.test/**', rt => rt.fulfill({ status: 404, headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' }, body: '{}' })] })
      return { r, res: r.results[0], text: r.checks[0]?.detail || '' }
    }
    try {
      await t.test('data that arrives after the first paint is in the outline the voice is given (taken when the page settled, not 120 ms in)', async () => {
        for (const kind of ['slow', 'quiet']) {
          const { res } = await run(kind)
          assert.ok(res.ok, `${kind}: ${res.summary}`)
          assert.match(res.summary, /(21 C and clear|18 C and cloudy)/, `${kind}: the figures are in the result the voice reads: ${res.summary.slice(0, 300)}`)
          assert.doesNotMatch(res.summary, /Loading the forecast/, kind)
          assert.ok(res.t.settled_ms >= (kind === 'slow' ? 600 : 0), `${kind}: waited for the data (${res.t.settled_ms} ms)`)
        }
      })
      await t.test('a request that fails after the first draw: the screen is as it was, the spoken answer stands, and nothing is kept to redo', async () => {
        for (const kind of ['fails', 'failsQuiet']) {
          const { res, text } = await run(kind)
          assert.equal(res.ok, false, `${kind}: ${res.summary}`)
          assert.equal(res.t?.present, true)
          assert.match(res.summary, /Say so in a few words/); assert.doesNotMatch(text, /Something went wrong/, `${kind}: no error app on screen (${text})`)
        }
      })
      await t.test('a request that failed is named with the reason, query kept: its status, or that no answer could be read', async () => {
        const st = await run('status')
        assert.equal(st.res.ok, false, st.res.summary)
        assert.ok(st.res.summary.includes('GET https://api.example.test/schedule?week=1&league=two answered 404'), st.res.summary.split('\n')[0])
        const xr = await run('xhr')
        assert.equal(xr.res.ok, false, xr.res.summary)
        assert.ok(xr.res.summary.includes('GET https://api.example.test/weather?q=Paris&appid=HIDDEN answered 404'), xr.res.summary)
        assert.ok(!xr.res.summary.includes('s3cret') && !xr.res.summary.includes('#top'), 'a key and a fragment never leave the frame')
        const nf = await run('fails')
        assert.ok(nf.res.summary.includes('GET https://no-such-host.invalid/forecast got no answer the page could read'), nf.res.summary.split('\n')[0])
      })
      await t.test('an honest empty answer is kept, not taken back for its words', async () => {
        const { res, text } = await run('empty')
        assert.ok(res.ok, res.summary); assert.match(res.summary, /nothing for this question/); assert.match(text, /Could not find any holidays/)
      })
    } finally { await browser.close(); S.server.closeAllConnections?.(); S.server.close(); host.close() }
  })
}
