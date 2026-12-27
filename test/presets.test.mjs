// The text model presets (src/config/presets.ts): chosen by the keys a person has or by one `build` setting, each text role
// following the preset unless set on its own, an older detailed config resolving exactly as before, an endpoint that
// needs no key, and a model with no known price counted at a marked estimate.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { loadConfig, describeStart, readKey, Spend, keyWarnings } from '../src/server/server.ts'
import { userDirs } from '../src/config/paths.ts'
import { KEY_ENVS } from '../src/config/settings.ts'
import { streamChat, costOf, priceOf, hooks, NO_KEY, ESTIMATE_PRICE, httpFailure } from '../src/pipeline/models.ts'
import { remember } from '../src/config/secrets.ts'
import { withEffort } from '../src/pipeline/edit-session.ts'
import { pickBuild, PRESETS, PRICES } from '../src/config/presets.ts'

const tmp = p => fs.mkdtempSync(path.join(os.tmpdir(), p))
const withEnv = (vars, fn) => {
  const old = {}
  for (const k of Object.keys(vars)) { old[k] = process.env[k]; if (vars[k] == null) delete process.env[k]; else process.env[k] = vars[k] }
  try { return fn() } finally { for (const [k, v] of Object.entries(old)) { if (v == null) delete process.env[k]; else process.env[k] = v } }
}
const NOKEYS = Object.fromEntries([...Object.values(KEY_ENVS).flat(), 'SKYSPELL_BUILD__PROVIDER', 'SKYSPELL_BUILD__MODEL', 'SKYSPELL_BUILD__BASE_URL', 'SKYSPELL_BUILD__API_KEY_ENV', 'SKYSPELL_BUILD', 'SKYSPELL_TEST_LOCAL_KEY'].map(k => [k, null]))
const G = { GEMINI_API_KEY: 'AIza-MARKER-P001-abcdef' }, O = { OPENAI_API_KEY: 'sk-MARKER-P002-abcdef' }, R = { OPENROUTER_API_KEY: 'sk-or-MARKER-P003-abcdef' }
const dirs = userDirs({ platform: 'linux', env: {}, home: tmp('skyspell-home-') })
const run = (keys, file = null, env = {}) => withEnv({ ...NOKEYS, ...keys, ...env }, () => { const c = loadConfig(file, { dirs, env: { ...env } }); return { c, d: describeStart(c) } })
const cfgFile = obj => { const f = path.join(tmp('skyspell-cfg-'), 'config.json'); fs.writeFileSync(f, JSON.stringify(obj)); return f }
const ROLES = ['instant', 'builder', 'repair', 'strong', 'vision', 'router']
const host = P => new URL(P.base_url).host

test('one key each: the text models and the voice follow the keys there are, and the start-up line says why', () => {
  const google = run(G)
  for (const r of ROLES) assert.equal(host(google.c.code_tiers[r]), 'generativelanguage.googleapis.com', r)
  assert.equal(google.c.code_tiers.builder.model, PRESETS.google.build.model)
  assert.equal(google.c.code_tiers.video.api, 'gemini', 'the video goes to Google\'s own API')
  assert.equal(host(google.c.conductor), 'generativelanguage.googleapis.com', 'the text conductor follows the preset')
  assert.equal(google.c.voice_default, 'google')
  assert.match(google.d.summary, /^Found your Google key \(GEMINI_API_KEY\)\. Talk uses Gemini Live \(gemini-4-live\)\./)
  assert.match(google.d.summary, new RegExp(`Apps are built by ${PRESETS.google.build.model} through Google\\.`))

  const openai = run(O)
  assert.equal(openai.d.ok, true, 'an OpenAI key alone builds')
  for (const r of ROLES) assert.equal(host(openai.c.code_tiers[r]), 'api.openai.com', r)
  assert.equal(openai.c.code_tiers.builder.max_tokens_field, 'max_completion_tokens')
  assert.equal(openai.c.code_tiers.video, undefined, 'no video model on OpenAI: a demonstration goes as pictures')
  assert.equal(host(openai.c.conductor), 'api.openai.com')
  assert.equal(openai.c.voice_default, 'openai')
  assert.match(openai.d.summary, /Talk uses GPT Live/); assert.match(openai.d.summary, /through OpenAI\./)

  const or = run(R)
  assert.equal(or.d.ok, true); assert.equal(or.d.can_talk, false)
  for (const r of ['instant', 'builder', 'router']) assert.equal(or.c.code_tiers[r].model, PRESETS.openrouter.build.model, r)
  assert.equal(host(or.c.conductor), 'openrouter.ai', 'typing works on an OpenRouter key alone')
  assert.match(or.d.summary, /There is no voice key, so typing only: a Google key \(GEMINI_API_KEY\) or an OpenAI key \(OPENAI_API_KEY\) adds voice\./)
  assert.match(or.d.summary, /through OpenRouter\./)

  const both = run({ ...G, ...R })
  assert.equal(both.c.voice_default, 'google'); assert.equal(host(both.c.code_tiers.builder), 'openrouter.ai')
  assert.match(both.d.summary, /Talk uses Gemini Live \(gemini-4-live\), because a Google key \(GEMINI_API_KEY\) was found/)
  assert.match(both.d.summary, /through OpenRouter, because an OpenRouter key \(OPENROUTER_API_KEY\) was found \(the recommended setup\)/)
  assert.equal(both.c.code_tiers.video.api, 'gemini', 'with a Google key the video goes to Google directly, not through OpenRouter')
  assert.equal(host(both.c.code_tiers.video), 'generativelanguage.googleapis.com'); assert.equal(both.c.code_tiers.video.api_key_env, 'GEMINI_API_KEY')
  assert.equal(or.c.code_tiers.video.model, 'google/gemini-3.8-flash', 'no Google key: the video follows the build preset, through OpenRouter')
  assert.equal(host(or.c.code_tiers.video), 'openrouter.ai')
  assert.match(both.c.code_tiers.repair.model, /claude-sonnet/, 'repairs and pictures keep the stronger model on OpenRouter')

  const none = run({})
  assert.equal(none.d.ok, false); assert.match(none.d.summary, /No API key found/); assert.match(none.d.summary, /OPENROUTER_API_KEY, GEMINI_API_KEY .* or OPENAI_API_KEY/)
  for (const x of [google, openai, or, both]) assert.ok(!/MARKER/.test(x.d.summary), 'never a key')
})

test('an older config with the detailed model settings resolves exactly as before, whatever keys are set', () => {
  const example = JSON.parse(fs.readFileSync(new URL('../config.multi-vendor.example.json', import.meta.url), 'utf8'))
  const old = { patch: example.patch, code_tiers: example.code_tiers, voice_default: 'google' }
  const f = cfgFile(old)
  const asRead = loadConfig(f)   // the file as it is, choosing nothing by keys (the tests' and tools' way)
  for (const keys of [{ ...G, ...R, ...O }, G, R, O]) {
    const { c } = run(keys, f)
    assert.equal(c.build, null, 'no preset')
    for (const r of [...ROLES, 'video']) assert.deepEqual(c.code_tiers[r], asRead.code_tiers[r], `${r} with ${Object.keys(keys).join('+')}`)
    assert.deepEqual(c.patch, asRead.patch)
    assert.deepEqual(c.escalate, asRead.escalate)
  }
  // the same file before presets existed: the builder on OpenRouter as the file says, repairs on Claude Sonnet, video on OpenRouter
  assert.equal(asRead.code_tiers.builder.model, example.code_tiers.builder.model)
  assert.match(asRead.code_tiers.repair.model, /claude-sonnet/)
  // a config with only `patch` and an OpenRouter key: the two edit tiers move to OpenRouter, nothing else changes (as before)
  const p = cfgFile({ patch: example.patch })
  const withOr = run({ ...R, ...O }, p).c, without = run(O, p).c
  assert.equal(withOr.code_tiers.builder.model, PRESETS.openrouter.build.model); assert.equal(withOr.code_tiers.instant.model, PRESETS.openrouter.build.model)
  assert.equal(withOr.conductor.model, without.conductor.model, 'the text conductor as before')
  assert.equal(without.code_tiers.builder.model, example.patch.model)
  // the login-gate setup chooses nothing by keys
  const gated = run({ ...G, ...R }, cfgFile({ require_identity: true, identity_header: 'X-Login' })).c
  assert.equal(gated.build, null); assert.equal(gated.code_tiers.builder.model, 'gemini-3.5-flash-lite')
})

test('one short setting, from the file or the environment; the detailed settings still win field by field', () => {
  const g = run({ ...G, ...R }, cfgFile({ build: { provider: 'google' } }))
  assert.equal(host(g.c.code_tiers.builder), 'generativelanguage.googleapis.com', 'the setting wins over the keys')
  assert.match(g.d.summary, /because the settings say so \(build\.provider\)/)

  const env = run({ ...G, ...O }, null, { SKYSPELL_BUILD__PROVIDER: 'openai', SKYSPELL_BUILD__MODEL: 'gpt-6-luna' })
  for (const r of ROLES) assert.equal(env.c.code_tiers[r].model, 'gpt-6-luna', `${r}: one model for every text role`)
  assert.equal(env.c.code_tiers.builder.usd_per_mtok_out, 0.5, 'priced from the table')
  assert.equal(env.c.code_tiers.builder.reasoning_effort, 'none', 'GPT-6 keeps reasoning off'); assert.equal(env.c.code_tiers.builder.extra, undefined, 'the standard tier, as priced')
  assert.match(env.d.summary, /because SKYSPELL_BUILD__PROVIDER and SKYSPELL_BUILD__MODEL say so/)

  const mixed = run(R, cfgFile({ build: { provider: 'openrouter' }, code_tiers: { repair: { model: 'some/other-model' }, builder: { temperature: 0.5 } } })).c
  assert.equal(mixed.code_tiers.repair.model, 'some/other-model'); assert.equal(host(mixed.code_tiers.repair), 'openrouter.ai')
  assert.equal(mixed.code_tiers.builder.temperature, 0.5); assert.equal(mixed.code_tiers.builder.model, PRESETS.openrouter.build.model)

  assert.throws(() => run(G, cfgFile({ build: { provider: 'azure' } })), /build\.provider must be one of google, openai, openrouter, custom/)
  assert.throws(() => run(G, cfgFile({ build: { provider: 'custom', model: 'x' } })), /needs build\.base_url/)
  assert.equal(pickBuild({ patch: {} }, { auto: true, has: n => n !== 'OPENROUTER_API_KEY' }), null, 'a config with its own model settings keeps them')
})

test('custom: any OpenAI-compatible address; with no key variable nothing is asked for and no authorization header is sent', async () => {
  let seen = null
  const srv = http.createServer((req, res) => {
    let b = ''; req.on('data', d => { b += d }); req.on('end', () => {
      seen = { auth: req.headers.authorization ?? null, body: JSON.parse(b) }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'hello' } }] })}\n\n`)
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 1000, completion_tokens: 1000 } })}\n\n`); res.end('data: [DONE]\n\n')
    })
  })
  await new Promise(r => srv.listen(0, '127.0.0.1', r))
  try {
    const url = `http://127.0.0.1:${srv.address().port}/v1`
    const { c, d } = run({}, cfgFile({ build: { provider: 'custom', base_url: url, model: 'local-model' } }))
    assert.equal(d.ok, true, 'it can build with no key at all'); assert.equal(d.can_talk, false)
    assert.match(d.summary, /Apps are built by local-model through 127\.0\.0\.1:\d+/)
    assert.match(d.summary, new RegExp(`no listed price here, so it is counted at an estimated \\$${ESTIMATE_PRICE.in} in and \\$${ESTIMATE_PRICE.out} out per million tokens; set usd_per_mtok_in and usd_per_mtok_out in build`))
    for (const r of ROLES) assert.equal(c.code_tiers[r].model, 'local-model', r)
    assert.equal(c.code_tiers.video, undefined)
    const B = c.code_tiers.builder, key = readKey(c, B)
    assert.equal(key, NO_KEY)
    let text = ''; const r = await streamChat(B, key, [{ role: 'user', content: 'hi' }], t => { text += t })
    assert.equal(text, 'hello'); assert.equal(seen.auth, null, 'no authorization header'); assert.equal(seen.body.model, 'local-model')
    // a model with no known price: counted at the estimate, and marked as one
    let marked = null; hooks.estimated = P => { marked = P.model }
    try { assert.equal(costOf(c, r.usage, B), (1000 * ESTIMATE_PRICE.in + 1000 * ESTIMATE_PRICE.out) / 1e6); assert.equal(marked, 'local-model') } finally { hooks.estimated = null }
    // with a key variable, it is sent as usual
    const keyed = run({ SKYSPELL_TEST_LOCAL_KEY: 'local-MARKER-P004' }, cfgFile({ build: { provider: 'custom', base_url: url, model: 'm', api_key_env: 'SKYSPELL_TEST_LOCAL_KEY' } }))
    await withEnv({ SKYSPELL_TEST_LOCAL_KEY: 'local-MARKER-P004' }, () => streamChat(keyed.c.code_tiers.builder, readKey(keyed.c, keyed.c.code_tiers.builder), [{ role: 'user', content: 'hi' }], () => {}))
    assert.equal(seen.auth, 'Bearer local-MARKER-P004')
  } finally { srv.close() }
})

test('the daily stop still holds when a call is counted at an estimate', () => {
  const state = tmp('skyspell-spend-')
  const s = new Spend({ state_dir: state, daily_usd: 0.05, record_every_usd: 10 })
  const P = { model: 'unpriced', provider: 'custom' }
  assert.deepEqual(priceOf(P), { in: ESTIMATE_PRICE.in, out: ESTIMATE_PRICE.out, estimate: true })
  for (let i = 0; i < 3; i++) s.add('custom', costOf({}, { prompt_tokens: 4000, completion_tokens: 3000 }, P), 'test')   // $0.038 each
  assert.match(s.check('custom', 0.01), /daily stop reached/)
})

test('reasoning "off" asks each host for its own lowest level', () => {
  assert.equal(withEffort({ base_url: 'https://api.openai.com/v1', reasoning_effort: 'none', effort_off: 'none' }, 'off').reasoning_effort, 'none')
  assert.equal(withEffort({ base_url: 'https://generativelanguage.googleapis.com/v1beta/openai', reasoning_effort: 'low', effort_off: 'low' }, 'off').reasoning_effort, 'low')
  assert.equal(withEffort({ base_url: 'https://x.example/v1', reasoning_effort: 'low' }, 'off').reasoning_effort, undefined, 'none named: none asked for, as before')
  assert.deepEqual(withEffort({ base_url: 'https://openrouter.ai/api/v1', extra: { reasoning: { enabled: false } } }, 'medium').extra.reasoning, { effort: 'medium' })
})

test('a model that refuses a picture is named in one sentence that says what to change', async () => {
  const { pictureRefused } = await import('../src/pipeline/models.ts')
  const e = pictureRefused(new Error('model HTTP 400: image input is not supported'), { model: 'local-model' })
  assert.match(e.message, /^local-model did not take the picture; set code_tiers\.vision to a model that reads images/)
  const auth = new Error('model HTTP 401: bad key')
  assert.equal(pictureRefused(auth, { model: 'm' }), auth, 'a refused key is reported as one, elsewhere')
})

test('a demonstration\'s video: Google directly whenever there is a Google key, whatever builds; else the build preset, or pictures', () => {
  const gdirect = (v, why) => { assert.equal(v?.api, 'gemini', why); assert.equal(host(v), 'generativelanguage.googleapis.com', why); assert.equal(v.api_key_env, 'GEMINI_API_KEY', why); assert.equal(v.api_key_cmd ?? null, null, why) }
  gdirect(run({ ...G, ...R }).c.code_tiers.video, 'Google and OpenRouter keys')
  gdirect(run({ ...G, ...R, ...O }).c.code_tiers.video, 'all three keys')
  gdirect(run({ ...G, ...O }, cfgFile({ build: { provider: 'openai' } })).c.code_tiers.video, 'building on OpenAI by the settings')
  gdirect(run({ ...G, ...R }, cfgFile({ build: { provider: 'openrouter', model: 'z-ai/glm-5.3-flash' } })).c.code_tiers.video, 'one OpenRouter model for every role')
  gdirect(run(G, cfgFile({ build: { provider: 'custom', base_url: 'http://localhost:11434/v1', model: 'm', api_key_env: 'SKYSPELL_TEST_LOCAL_KEY' } })).c.code_tiers.video, 'a server of one\'s own')
  // no Google key: OpenAI and custom have none (pictures), OpenRouter keeps it there
  assert.equal(run(O).c.code_tiers.video, undefined)
  assert.equal(run({}, cfgFile({ build: { provider: 'custom', base_url: 'http://localhost:11434/v1', model: 'm' } })).c.code_tiers.video, undefined)
  assert.equal(host(run({ ...R, ...O }).c.code_tiers.video), 'openrouter.ai')
  // the settings still win: video off, or a video model of one's own
  assert.equal(run({ ...G, ...R }, cfgFile({ code_tiers: { video: false }, build: { provider: 'openrouter' } })).c.code_tiers.video, undefined)
  assert.equal(run({ ...G, ...R }, cfgFile({ build: { provider: 'openrouter' }, code_tiers: { video: { fps: 1 } } })).c.code_tiers.video.fps, 1)
})

test('the resolution table: every key combination, an empty key, and the setting that names a provider with no key', () => {
  const table = [
    [{ ...G, ...R, ...O }, 'openrouter.ai', 'google'],
    [{ ...G, ...R }, 'openrouter.ai', 'google'],
    [{ ...G, ...O }, 'generativelanguage.googleapis.com', 'google'],
    [{ ...R, ...O }, 'openrouter.ai', 'openai'],
    [G, 'generativelanguage.googleapis.com', 'google'],
    [O, 'api.openai.com', 'openai'],
    [R, 'openrouter.ai', 'google'],   // (no voice key: voice_default stays google and the line says typing only)
  ]
  for (const [keys, buildHost, voice] of table) {
    const { c, d } = run(keys), name = Object.keys(keys).join('+')
    assert.equal(d.ok, true, name); assert.equal(host(c.code_tiers.builder), buildHost, name); assert.equal(c.voice_default, voice, name)
    for (const r of [...ROLES, 'video']) if (c.code_tiers[r]) assert.ok(!/MARKER/.test(JSON.stringify(c.code_tiers[r])), `${name} ${r}: config holds no key`)
    assert.ok(!/MARKER/.test(d.summary + (c.warnings || []).join(' ')), `${name}: never a key in the start-up line or a warning`)
    assert.deepEqual(c.warnings || [], [], `${name}: nothing to warn about`)
  }
  // all three: the start-up line names the three and says why each was chosen
  const all = run({ ...G, ...R, ...O }).d.summary
  assert.match(all, /^Found your Google key \(GEMINI_API_KEY\), OpenRouter key \(OPENROUTER_API_KEY\) and OpenAI key \(OPENAI_API_KEY\)\./)
  assert.match(all, /GPT Live is in the Voice menu too/)
  // a key set to an empty string, or to spaces, is no key; the next name a key is looked for under is
  assert.equal(run({ GEMINI_API_KEY: '', ...R }).c.voice_default, 'google')
  assert.equal(run({ GEMINI_API_KEY: '   ', ...O }).c.voice_default, 'openai')
  assert.equal(host(run({ OPENROUTER_API_KEY: '', ...G }).c.code_tiers.builder), 'generativelanguage.googleapis.com')
  assert.equal(run({ GEMINI_API_KEY: '', GOOGLE_API_KEY: 'AIza-MARKER-P005-abcdef' }).d.ok, true, 'GOOGLE_API_KEY after an empty GEMINI_API_KEY')
  // the setting names a provider whose key is not set: one sentence, the other keys are not used for building
  for (const provider of ['openrouter', 'google', 'openai']) {
    const keys = provider === 'openrouter' ? { ...G, ...O } : provider === 'google' ? { ...R, ...O } : { ...G, ...R }
    const { c, d } = run(keys, cfgFile({ build: { provider } }))
    assert.equal(d.ok, false, provider); assert.equal(c.build.explicit, true)
    assert.match(d.summary, new RegExp(`^The settings choose ${PRESETS[provider].label} for building, but its key \\(${PRESETS[provider].key}\\) is not set, so nothing can be built yet\\.`), provider)
    assert.ok(!/MARKER/.test(d.summary))
  }
  // custom with no key variable needs none; a model name alone (no provider) goes to the provider the keys choose
  assert.equal(run({}, cfgFile({ build: { provider: 'custom', base_url: 'http://127.0.0.1:9/v1', model: 'm' } })).d.ok, true)
  const named = run({ ...G, ...R }, cfgFile({ build: { model: 'z-ai/glm-5.3-flash' } })).c
  assert.equal(named.code_tiers.builder.model, 'z-ai/glm-5.3-flash'); assert.equal(host(named.code_tiers.builder), 'openrouter.ai')
  // ... also beside the detailed settings, which still win field by field
  const beside = run(G, cfgFile({ build: { model: 'gemini-4-hydrogen' }, code_tiers: { instant: { temperature: 0.1 } } })).c
  assert.equal(beside.code_tiers.builder.model, 'gemini-4-hydrogen'); assert.equal(beside.code_tiers.instant.temperature, 0.1)
})

test('the environment over the file, and a wrong value is one plain sentence', () => {
  const file = cfgFile({ build: { provider: 'google', model: 'gemini-4-hydrogen' } })
  const over = run({ ...G, ...R }, file, { SKYSPELL_BUILD__PROVIDER: 'openrouter', SKYSPELL_BUILD__MODEL: 'deepseek/deepseek-v4.1-flash-1214' })
  assert.equal(host(over.c.code_tiers.builder), 'openrouter.ai', 'the environment wins'); assert.equal(over.c.code_tiers.builder.model, 'deepseek/deepseek-v4.1-flash-1214')
  assert.match(over.d.summary, /because SKYSPELL_BUILD__PROVIDER and SKYSPELL_BUILD__MODEL say so/)
  assert.equal(host(run({ ...G, ...R }, file, { SKYSPELL_BUILD: 'openrouter' }).c.code_tiers.builder), 'openrouter.ai', 'SKYSPELL_BUILD=<provider> is the short form')
  assert.equal(host(run({ ...G, ...R }, null, { SKYSPELL_BUILD: 'Google' }).c.code_tiers.builder), 'generativelanguage.googleapis.com', 'any case')
  // the environment switches to custom over a file that named another provider's key: no key goes there unasked, and the
  // one that would is named at start
  const sw = run({ ...R }, cfgFile({ build: { provider: 'openrouter', api_key_env: 'OPENROUTER_API_KEY' } }), { SKYSPELL_BUILD__PROVIDER: 'custom', SKYSPELL_BUILD__BASE_URL: 'https://llm.example.net/v1', SKYSPELL_BUILD__MODEL: 'm' })
  assert.ok(sw.c.warnings.some(w => /sends your OpenRouter key \(OPENROUTER_API_KEY\) to llm\.example\.net, which is not OpenRouter's/.test(w)), sw.c.warnings.join(' | '))
  const plain = run({}, null, { SKYSPELL_BUILD__PROVIDER: 'custom', SKYSPELL_BUILD__BASE_URL: 'https://llm.example.net/v1', SKYSPELL_BUILD__MODEL: 'm' })
  assert.equal(readKey(plain.c, plain.c.code_tiers.builder), NO_KEY, 'custom with no key variable sends no key, whatever keys are set')
  for (const [build, re] of [
    [{ provider: 'azure' }, /build\.provider must be one of/],
    [{ provider: 'custom', model: 'x' }, /needs build\.base_url/],
    [{ provider: 'custom', base_url: 'localhost:11434', model: 'x' }, /must be a web address that starts with http:\/\/ or https:\/\//],
    [{ provider: 'custom', base_url: 'ftp://h/v1', model: 'x' }, /must be a web address/],
    [{ provider: 'custom', base_url: 'https://u:p@h.example/v1', model: 'x' }, /must not hold a user name or password/],
    [{ provider: 'openai', base_url: 'https://proxy.example/v1' }, /build\.base_url is only for build\.provider "custom"/],
    [{ provider: 'google', model: { name: 'x' } }, /build\.model must be a model name/],
    [{ model: '' }, /build\.model must be a model name/],
  ]) {
    assert.throws(() => run({ ...G, ...R }, cfgFile({ build })), re, JSON.stringify(build))
    try { run({ ...G, ...R }, cfgFile({ build })) } catch (e) { assert.ok(!/MARKER/.test(e.message)); assert.ok(!e.message.includes('\n'), 'one sentence') }
  }
  assert.throws(() => run(G, null, { SKYSPELL_BUILD__PROVIDER: 'nope' }), /build\.provider must be one of/)
})

test('keys: never in the start-up line, a warning or an error; plain http and a key sent to another vendor\'s host are named', async () => {
  // a custom address with a query or a path shows only its host
  const q = run({}, cfgFile({ build: { provider: 'custom', base_url: 'https://llm.example.net/v1?token=SECRET-MARKER-P006', model: 'm' } }))
  assert.match(q.d.summary, /through llm\.example\.net, /); assert.ok(!/SECRET|token=/.test(q.d.summary))
  // a name that merely contains a vendor's host is not that vendor
  assert.match(run({}, cfgFile({ build: { provider: 'custom', base_url: 'https://openrouter.ai.example.net/v1', model: 'm' } })).d.summary, /through openrouter\.ai\.example\.net, /)
  // a key over plain http to another machine: named; to this machine: fine
  const lan = run({ SKYSPELL_TEST_LOCAL_KEY: 'local-MARKER-P007' }, cfgFile({ build: { provider: 'custom', base_url: 'http://192.168.1.20:11434/v1', model: 'm', api_key_env: 'SKYSPELL_TEST_LOCAL_KEY' } }))
  assert.ok(lan.c.warnings.some(w => /code_tiers\.builder sends its key to 192\.168\.1\.20:11434 over plain http/.test(w)), lan.c.warnings.join(' | '))
  for (const u of ['http://localhost:11434/v1', 'http://127.0.0.1:1234/v1', 'http://[::1]:8080/v1'])
    assert.deepEqual(run({ SKYSPELL_TEST_LOCAL_KEY: 'local-MARKER-P007' }, cfgFile({ build: { provider: 'custom', base_url: u, model: 'm', api_key_env: 'SKYSPELL_TEST_LOCAL_KEY' } })).c.warnings, [], u)
  assert.deepEqual(run({}, cfgFile({ build: { provider: 'custom', base_url: 'http://192.168.1.20:11434/v1', model: 'm' } })).c.warnings, [], 'no key, nothing to leave in the clear')
  // a Google key named for a custom host: said at start, by variable name only
  const g = run(G, cfgFile({ build: { provider: 'custom', base_url: 'https://llm.example.net/v1', model: 'm', api_key_env: 'GEMINI_API_KEY' } }))
  assert.ok(g.c.warnings.some(w => /sends your Google key \(GEMINI_API_KEY\) to llm\.example\.net/.test(w)))
  assert.ok(!/MARKER/.test(g.c.warnings.join(' ')))
  // an older detailed config that sends a vendor key to its vendor: nothing to say
  const example = JSON.parse(fs.readFileSync(new URL('../config.multi-vendor.example.json', import.meta.url), 'utf8'))
  assert.deepEqual(keyWarnings(run({ ...G, ...R, ...O }, cfgFile(example)).c), [])
  // every key the presets read is registered for redaction, so a host that echoes one never shows it, even cut short
  for (const k of [G.GEMINI_API_KEY, R.OPENROUTER_API_KEY, O.OPENAI_API_KEY]) {
    run({ ...G, ...R, ...O })
    const pad = 'x'.repeat(200 - 16 - Math.floor(k.length / 2))   // the key straddles the 200-character cut
    const e = await httpFailure(new Response(`${pad}${k} is not valid`, { status: 400 }), { model: 'm' })
    assert.ok(!e.message.includes(k.slice(0, 8)), `no part of ${k.slice(0, 6)}... survives the cut: ${e.message.slice(-40)}`)
  }
  remember('local-MARKER-P008-abcdef')
  const e2 = await httpFailure(new Response('bad key local-MARKER-P008-abcdef', { status: 401 }), { model: 'm', provider: 'custom' })
  assert.match(e2.message, /bad key \[key\]/)
})

test('spend: a host that sends no token counts is counted from the characters; the estimate errs high; every preset is priced', async () => {
  const srv = http.createServer((req, res) => {
    req.resume(); req.on('end', () => {
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: 'x'.repeat(4000) } }] })}\n\n`); res.end('data: [DONE]\n\n')
    })
  })
  await new Promise(r => srv.listen(0, '127.0.0.1', r))
  try {
    const P = { base_url: `http://127.0.0.1:${srv.address().port}/v1`, model: 'unpriced', provider: 'custom' }
    const r = await streamChat(P, NO_KEY, [{ role: 'user', content: [{ type: 'text', text: 'y'.repeat(4000) }, { type: 'image_url', image_url: { url: 'data:image/png;base64,AAAA' } }] }], () => {})
    assert.deepEqual(r.usage, { prompt_tokens: 1000 + 3000, completion_tokens: 1000, estimated: true })
    const usd = costOf({}, r.usage, P)
    assert.equal(usd, (4000 * ESTIMATE_PRICE.in + 1000 * ESTIMATE_PRICE.out) / 1e6)
    assert.ok(usd > 0.01, 'not the $0.001 a call with no counts was once taken as')
  } finally { srv.close() }
  // the estimate is at least the dearest list price the presets name, in and out
  for (const p of Object.values(PRICES)) { assert.ok(ESTIMATE_PRICE.in >= p.usd_per_mtok_in); assert.ok(ESTIMATE_PRICE.out >= p.usd_per_mtok_out) }
  // every model a preset sends to Google or OpenAI has a price (OpenRouter reports its own charge per call)
  for (const keys of [G, O, { ...G, ...O }]) {
    const { c } = run(keys)
    for (const [r, T] of Object.entries(c.code_tiers)) if (!/openrouter\.ai/.test(T.base_url)) assert.equal(priceOf(T).estimate, undefined, `${Object.keys(keys)} ${r} (${T.model})`)
    assert.equal(priceOf(c.conductor).estimate, undefined)
  }
  // OpenAI's priority tier is counted at no less than twice its standard price (an assumption: see docs/provider-presets.md)
  const oa = run(O).c.code_tiers.builder
  assert.equal(oa.extra?.service_tier, 'priority'); assert.ok(oa.usd_per_mtok_in >= 2 * PRICES['gpt-5.4-mini'].usd_per_mtok_in && oa.usd_per_mtok_out >= 2 * PRICES['gpt-5.4-mini'].usd_per_mtok_out)
})
