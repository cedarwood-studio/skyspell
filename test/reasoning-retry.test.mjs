// A model that requires reasoning, reached with a request that turns reasoning off (the OpenRouter preset sends
// reasoning: { enabled: false } for changes, the router and typed replies): the host's 400 is answered by one more request
// without that setting, and the model is remembered so later requests leave it out. A different 400 is not retried.
// Through the suite's stand-in model host; no keys.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fakeHost } from './fake-host.mjs'
import { start, page } from './fake-page.mjs'
import { streamChat, forgetReasoning, withoutReasoningOff, hooks } from '../src/pipeline/models.ts'
import { streamTools } from '../src/live/conductor.ts'

const MANDATORY = 'Reasoning is mandatory for this endpoint and cannot be disabled.'
const OFF = { provider: { sort: 'throughput' }, reasoning: { enabled: false }, usage: { include: true } }
// the host: a model whose name starts "needs-" refuses a request that turns reasoning off
const answer = rec => (/^needs-/.test(rec.model) && rec.body.reasoning?.enabled === false ? { status: 400, message: MANDATORY }
  : rec.model === 'bad-request' ? { status: 400, message: 'max_tokens is too large' } : { text: 'ok' })
const tier = (host, model) => ({ provider: 'openrouter', base_url: host.url, model, temperature: 0.2, max_tokens: 100, extra: OFF })
const msgs = [{ role: 'system', content: 's' }, { role: 'user', content: 'u' }]

test('a 400 that says reasoning is mandatory: retried once without the off setting, and later calls leave it out', async () => {
  forgetReasoning()
  const host = await fakeHost(answer)
  const said = [], was = hooks.log
  hooks.log = m => said.push(m)
  try {
    const P = tier(host, 'needs-reasoning-a')
    let text = ''
    await streamChat(P, 'k', msgs, c => { text += c })
    assert.equal(text, 'ok')
    assert.equal(host.seen.length, 2, 'the refused request and the retry')
    assert.deepEqual(host.seen[0].body.reasoning, { enabled: false })
    assert.equal('reasoning' in host.seen[1].body, false, 'the retry has no reasoning setting')
    assert.deepEqual(host.seen[1].body.provider, { sort: 'throughput' }, 'the rest of the extras are kept')
    assert.equal(said.length, 1); assert.match(said[0], /needs-reasoning-a requires reasoning/)
    // the next call to that model goes out without the setting at once, and says nothing more
    await streamChat(P, 'k', msgs, () => {})
    assert.equal(host.seen.length, 3)
    assert.equal('reasoning' in host.seen[2].body, false)
    assert.equal(said.length, 1, 'logged once')
    // a setting that asks for reasoning (a first version at medium) is never taken out
    await streamChat({ ...P, extra: { ...OFF, reasoning: { effort: 'medium' } } }, 'k', msgs, () => {})
    assert.deepEqual(host.seen[3].body.reasoning, { effort: 'medium' })
  } finally { hooks.log = was; host.close() }
})

test('the typed conductor\'s calls get the same handling', async () => {
  forgetReasoning()
  const host = await fakeHost(answer)
  const was = hooks.log
  hooks.log = () => {}
  try {
    const P = tier(host, 'needs-reasoning-b')
    const r = await streamTools(P, 'k', msgs, [], () => {})
    assert.equal(r.text, 'ok')
    assert.equal(host.seen.length, 2)
    assert.equal('reasoning' in host.seen[1].body, false)
    await streamTools(P, 'k', msgs, [], () => {})
    assert.equal(host.seen.length, 3)
    assert.equal('reasoning' in host.seen[2].body, false)
  } finally { hooks.log = was; host.close() }
})

test('a different 400 is not retried, and a model that takes reasoning off keeps the setting', async () => {
  forgetReasoning()
  const host = await fakeHost(answer)
  try {
    await assert.rejects(streamChat(tier(host, 'bad-request'), 'k', msgs, () => {}), /model HTTP 400: .*max_tokens is too large/)
    assert.equal(host.seen.length, 1, 'no second request')
    await streamChat(tier(host, 'takes-off'), 'k', msgs, () => {})
    assert.deepEqual(host.seen[1].body.reasoning, { enabled: false })
  } finally { host.close() }
})

test('withoutReasoningOff: takes out only what turns reasoning off', () => {
  const b = { model: 'm', reasoning: { effort: 'low' } }
  assert.equal(withoutReasoningOff(b), b)
  assert.deepEqual(withoutReasoningOff({ model: 'm', reasoning: { enabled: false }, provider: 1 }), { model: 'm', provider: 1 })
  assert.deepEqual(withoutReasoningOff({ model: 'm', reasoning_effort: 'none' }), { model: 'm' })
  assert.deepEqual(withoutReasoningOff({ model: 'm', reasoning_effort: 'low', reasoning: { enabled: false } }), { model: 'm', reasoning_effort: 'low' })
})

test('through the server: a first version and then a change on a builder that requires reasoning both land', async () => {
  forgetReasoning()
  const app = n => `<<<<<<< FILE\nimport React from 'react'\nexport default function App() { return <h1>v${n}</h1> }\n>>>>>>> FILE\n`
  let n = 0
  const host = await fakeHost(rec => (rec.body.reasoning?.enabled === false ? { status: 400, message: MANDATORY } : { text: app(++n) }))
  const T = model => ({ provider: 'openrouter', base_url: host.url, api_key_env: 'SKYSPELL_SHOT_KEY', model, usd_per_mtok_in: 0, usd_per_mtok_out: 0, extra: OFF })
  const S = await start(host, { code_tiers: { instant: T('needs-instant'), builder: T('needs-builder'), vision: T('needs-vision') } })
  try {
    const P = await page(S)
    const results = () => P.got.filter(m => m.type === 'result')
    const call = (name, instruction) => { const k = results().length; P.ws.send(JSON.stringify({ type: 'call', name, args: { instruction } })); return P.wait(m => m.type === 'result' && results().indexOf(m) >= k, 20000) }
    const first = await call('build', 'make a heading')
    assert.equal(first.ok, true, first.summary)
    const second = await call('build', 'change the heading text')
    assert.equal(second.ok, true, second.summary)
    const third = await call('build', 'make the heading blue')
    assert.equal(third.ok, true, third.summary)
    // at most one refused request per model, however many calls
    const refused = host.seen.filter(r => r.body.reasoning?.enabled === false).map(r => r.model)
    assert.ok(refused.length >= 1, 'a change was sent with reasoning off first')
    assert.equal(new Set(refused).size, refused.length, refused.join(', '))
    P.ws.close()
  } finally { S.server.shutdown?.(); S.server.close(); host.close() }
})
