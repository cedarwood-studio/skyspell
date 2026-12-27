// A run for one person on their own computer: where it keeps things on each system, how settings and keys are found, what it
// tells a person it found, the launch link and cookie that keep other accounts on the same computer out, and that no key
// reaches a log, a transcript, a saved file or a message to the page. No browser; the vendors are stand-ins.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { WebSocket } from 'ws'
import { loadConfig, makeServer, gate, describeStart, noSessionPage } from '../src/server/server.ts'
import { PRESETS } from '../src/config/presets.ts'
import { PRICES_READ } from '../src/config/defaults.ts'
import { userDirs, defaultStateDir, legacyStateDir } from '../src/config/paths.ts'
import { parseConfigText, applyEnv, findKey, setFileKeys, KEY_ENVS } from '../src/config/settings.ts'
import { parseArgs, listenFree, openBrowser, listenProblem, startCommand } from '../src/server/launch.ts'
import { LaunchAuth } from '../src/server/localauth.ts'
import { redact, remember } from '../src/config/secrets.ts'
import { start as startFake, page } from './fake-page.mjs'

const tmp = p => fs.mkdtempSync(path.join(os.tmpdir(), p))
const withEnv = async (vars, fn) => {
  const old = {}
  for (const k of Object.keys(vars)) { old[k] = process.env[k]; if (vars[k] == null) delete process.env[k]; else process.env[k] = vars[k] }
  try { return await fn() } finally { for (const [k, v] of Object.entries(old)) { if (v == null) delete process.env[k]; else process.env[k] = v } }
}
const NOKEYS = Object.fromEntries(Object.values(KEY_ENVS).flat().map(k => [k, null]))

const HL = ['', 'home', 'sandbox'].join('/'), HM = ['', 'Users', 'sandbox'].join('/')   // example homes
test('where a run keeps its config and its work, per system; an earlier work folder is kept whenever it exists', () => {
  assert.deepEqual(userDirs({ platform: 'linux', env: {}, home: HL }), { config: `${HL}/.config/skyspell`, state: `${HL}/.local/state/skyspell` })
  assert.deepEqual(userDirs({ platform: 'linux', env: { XDG_CONFIG_HOME: '/x/c', XDG_STATE_HOME: '/x/s' }, home: HL }), { config: '/x/c/skyspell', state: '/x/s/skyspell' })
  assert.equal(userDirs({ platform: 'linux', env: { XDG_CONFIG_HOME: 'relative' }, home: HL }).config, `${HL}/.config/skyspell`, 'a relative XDG path is ignored')
  assert.deepEqual(userDirs({ platform: 'darwin', env: {}, home: HM }), { config: `${HM}/Library/Application Support/skyspell`, state: `${HM}/Library/Application Support/skyspell/state` })
  const d = userDirs({ platform: 'linux', env: {}, home: HL })
  assert.equal(defaultStateDir(d, { exists: f => f === legacyStateDir(HL), home: HL }), `${HL}/.local/state/${path.basename(legacyStateDir(HL))}`)
  assert.equal(defaultStateDir(d, { exists: () => true, home: HL }), legacyStateDir(HL), 'a new folder made by some other run does not take an earlier install\'s apps away')
  assert.equal(defaultStateDir(d, { exists: f => f === d.state, home: HL }), d.state)
  assert.equal(defaultStateDir(d, { exists: () => false, home: '/home/example' }), d.state)
})

test('a config file may carry comments; SKYSPELL_ variables win over it, nested ones use __, unknown ones are named and ignored', () => {
  assert.deepEqual(parseConfigText('// c\n{ "a": "x // not a comment", /* b */ "daily_usd": 2, }'), { a: 'x // not a comment', daily_usd: 2 })
  assert.throws(() => parseConfigText('{ nope', 'cfg.json'), /cfg\.json is not valid/)
  const r = applyEnv({ daily_usd: 1.5, listen: { host: '127.0.0.1', port: 8793 }, allowed_logins: [] }, {
    SKYSPELL_DAILY_USD: '3', SKYSPELL_PORT: '9000', SKYSPELL_CODE_TIERS__BUILDER__MODEL: 'some/model', SKYSPELL_ALLOWED_LOGINS: 'a@b, c@d', SKYSPELL_NOPE: '1',
    SKYSPELL_GEMINI_API_KEY: 'k-not-a-setting', SKYSPELL_TOKEN: 'abc', SKYSPELL_CONFIG: '/x', SKYSPELL_CODE_TARGET: 'alpine' })
  assert.equal(r.raw.daily_usd, 3); assert.equal(r.raw.listen.port, 9000); assert.equal(r.raw.listen.host, '127.0.0.1')
  assert.equal(r.raw.code_tiers.builder.model, 'some/model'); assert.deepEqual(r.raw.allowed_logins, ['a@b', 'c@d']); assert.equal(r.raw.code_target, 'alpine')
  assert.deepEqual(r.warnings, ['SKYSPELL_NOPE is not a setting Skyspell knows, so it was ignored.'])
  assert.ok(!('token' in r.raw) && !('gemini_api_key' in r.raw) && !('config' in r.raw), 'keys, the token and the config path are not settings')
  // names that would reach a prototype, empty levels and keys by this route are refused with a warning, and nothing leaks onto Object
  const bad = applyEnv({ listen: { port: 1 } }, { SKYSPELL_LISTEN__CONSTRUCTOR__PROTOTYPE__POLLUTED: '1', SKYSPELL_SHARE__PROTOTYPE__X: '1', SKYSPELL_LISTEN____PORT: '2', SKYSPELL_KEYS__GOOGLE: 'AIza-env-MARKER-0010-abc' })
  assert.equal(bad.used.length, 0); assert.equal(bad.warnings.length, 4); assert.equal(bad.raw.listen.port, 1); assert.ok(!('keys' in bad.raw))
  assert.equal({}.polluted, undefined); assert.equal(Object.prototype.x, undefined)
  assert.ok(!bad.warnings.join(' ').includes('MARKER'), 'a warning names the variable, never its value')
})

test('keys: the prefixed names, then GEMINI_API_KEY, then GOOGLE_API_KEY, then the config file; the source is a name, never a value', () => {
  const k = 'AIzaMARKERmarkerMARKER0001'
  assert.deepEqual(findKey('GEMINI_API_KEY', { GOOGLE_API_KEY: k }), { value: k, source: 'GOOGLE_API_KEY' })
  assert.equal(findKey('GEMINI_API_KEY', { GOOGLE_API_KEY: k, GEMINI_API_KEY: 'other-value-12345' }).source, 'GEMINI_API_KEY')
  assert.equal(findKey('GEMINI_API_KEY', { GOOGLE_API_KEY: k, GEMINI_API_KEY: 'other-value-12345', SKYSPELL_GEMINI_API_KEY: 'third-value-12345' }).source, 'SKYSPELL_GEMINI_API_KEY')
  assert.equal(findKey('OPENROUTER_API_KEY', { OPENROUTER_API_KEY: '  ' }).source, null, 'blank is not a key')
  setFileKeys({ google: 'file-key-MARKER-0002', openrouter: 'or-file-key-0003' })
  try {
    assert.deepEqual(findKey('GEMINI_API_KEY', {}), { value: 'file-key-MARKER-0002', source: 'config file' })
    assert.equal(findKey('GEMINI_API_KEY', { GOOGLE_API_KEY: k }).source, 'GOOGLE_API_KEY', 'the environment is first')
  } finally { setFileKeys(null) }
})

test('what a start says: no key names the variable, the link and an example; a key names where it came from and what an hour costs', async () => {
  const dirs = userDirs({ platform: 'linux', env: {}, home: tmp('skyspell-home-') })
  const cfgFor = (env, file = null) => loadConfig(file, { dirs, env })
  await withEnv(NOKEYS, async () => {
    const none = describeStart(cfgFor({}))
    assert.equal(none.ok, false)
    assert.match(none.summary, /No API key found/); assert.match(none.summary, /GEMINI_API_KEY/); assert.match(none.summary, /aistudio\.google\.com\/apikey/); assert.match(none.summary, /read -rs GEMINI_API_KEY && export GEMINI_API_KEY, paste the key and press Enter \(it stays out of your shell history\), then npm start/); assert.ok(!/=your-key/.test(none.summary), 'never a key on the command line')
    await withEnv({ OPENAI_API_KEY: 'sk-openai-MARKER-0004' }, () => { const d = describeStart(cfgFor({})); assert.equal(d.ok, true, 'an OpenAI key alone talks and builds'); assert.match(d.summary, /through OpenAI/) })
    await withEnv({ GOOGLE_API_KEY: 'AIza-MARKER-0005-abcdef' }, () => {
      const c = cfgFor({}), d = describeStart(c)
      assert.equal(d.ok, true); assert.match(d.summary, /Google key \(GOOGLE_API_KEY\)/); assert.match(d.summary, /Gemini Live/); assert.ok(d.summary.includes(PRESETS.google.build.model))
      assert.match(d.summary, /About \$\d+\.\d\d an hour \(an estimate at the prices of \d{4}-\d\d-\d\d\)/); assert.ok(d.summary.includes(`at the prices of ${PRICES_READ})`), 'the price table\'s own date, not the day it runs')
      assert.match(d.summary, /stops for the day at \$1\.50/)
      assert.ok(d.hour_usd > 0.2 && d.hour_usd < 3, `an hour: ${d.hour_usd}`)
      assert.ok(!d.summary.includes('AIza-MARKER'), 'never the value')
      assert.equal(c.voice_default, 'google'); assert.equal(c.code_tiers.builder.provider, 'google')
    })
    await withEnv({ GEMINI_API_KEY: 'AIza-MARKER-0006-abcdef', OPENROUTER_API_KEY: 'sk-or-MARKER-0007-abcdef' }, () => {
      const c = cfgFor({}), d = describeStart(c)
      assert.equal(c.code_tiers.builder.provider, 'openrouter', 'an OpenRouter key moves the edit models to it')
      assert.match(d.summary, /Google key \(GEMINI_API_KEY\) and OpenRouter key \(OPENROUTER_API_KEY\)/); assert.match(d.summary, /through OpenRouter/)
    })
    await withEnv({ OPENROUTER_API_KEY: 'sk-or-MARKER-0008-abcdef' }, () => { const d = describeStart(cfgFor({})); assert.equal(d.ok, true); assert.equal(d.can_talk, false); assert.match(d.summary, /typing only/) })
    // a key in the config file, an explicit config file's own setting kept, and the file's work folder unchanged
    const f = path.join(tmp('skyspell-cfg-'), 'config.json'); fs.writeFileSync(f, '// mine\n{ "keys": { "google": "AIza-FILE-MARKER-0009-abc" }, "daily_usd": 2 }')
    const c = cfgFor({}, f), d = describeStart(c)
    assert.match(d.summary, /Google key \(config file\)/); assert.match(d.summary, /stops for the day at \$2\.00/); assert.equal(c.state_dir, defaultStateDir(dirs))
  })
})

test('the login-gate setup keeps GPT Live as its voice when its config names none, whatever keys are set', async () => {
  const dirs = userDirs({ platform: 'linux', env: {}, home: tmp('skyspell-home-') })
  const f = path.join(tmp('skyspell-cfg-'), 'config.json'); fs.writeFileSync(f, JSON.stringify({ require_identity: true, identity_header: 'X-Login' }))
  await withEnv({ ...NOKEYS, GEMINI_API_KEY: 'AIza-MARKER-0011-abcdef', OPENROUTER_API_KEY: 'sk-or-MARKER-0012-abcdef' }, () => {
    const c = loadConfig(f, { dirs, env: process.env })
    assert.equal(c.voice_default, 'openai'); assert.notEqual(c.code_tiers.builder.provider, 'openrouter')
    assert.equal(loadConfig(null, { dirs, env: process.env }).voice_default, 'google', 'a run for one person follows the key')
  })
})

test('the command line, the free port, a headless machine', async () => {
  assert.equal(parseArgs(['--version']).exit, 0); assert.match(parseArgs(['--help']).out, /--no-open/); assert.equal(parseArgs(['--port', 'x']).exit, 2); assert.equal(parseArgs(['--wat']).exit, 2)
  assert.deepEqual(parseArgs(['--port', '9001', '--no-open'], {}).opts, { open: false, port: 9001, config: null, preflight: false })
  assert.equal(parseArgs(['init'], {}).exit, 2, 'there is no subcommand'); assert.equal(parseArgs(['--config-dir', '/c']).exit, 2); assert.equal(parseArgs([], { SKYSPELL_NO_OPEN: '1' }).opts.open, false)
  assert.match(parseArgs(['--help']).out, /npm start/); assert.match(parseArgs(['--help']).out, /--preflight/); assert.match(parseArgs(['--help']).out, /config\.json beside the program, else in the config folder/); assert.ok(!/skyspell init|skyspell \[/.test(parseArgs(['--help']).out))
  const a = http.createServer(), b = http.createServer()
  await new Promise(r => a.listen(0, '127.0.0.1', r))
  try {
    const taken = a.address().port
    const got = await listenFree(b, '127.0.0.1', taken, false)
    assert.notEqual(got, taken, 'the next free port is used when none was asked for')
    await assert.rejects(listenFree(http.createServer(), '127.0.0.1', taken, true), e => /already in use/.test(listenProblem(e)) && /--port/.test(listenProblem(e)))
  } finally { a.close(); b.close() }
  const ran = []
  assert.equal(openBrowser('http://x', { platform: 'linux', env: {}, run: () => ran.push(1) }), false, 'no display: nothing to open, and no failure')
  assert.equal(openBrowser('http://x', { platform: 'linux', env: { DISPLAY: ':0' }, run: (c, args) => { ran.push(c, args); return { on() {}, unref() {} } } }), true)
  assert.deepEqual(ran, ['xdg-open', ['http://x']])
  let given
  openBrowser('http://x', { platform: 'linux', env: { DISPLAY: ':0', PATH: '/usr/bin', GEMINI_API_KEY: 'AIza-MARKER-0013-abc', OPENROUTER_API_KEY: 'k', SKYSPELL_TOKEN: 't', ANTHROPIC_API_KEY: 'a' }, run: (c, a, o) => { given = o.env; return { on() {}, unref() {} } } })
  assert.deepEqual(given, { DISPLAY: ':0', PATH: '/usr/bin' }, 'the browser is started without the keys or the token in its environment')
  assert.equal(openBrowser('http://x', { platform: 'darwin', env: {}, run: (c) => { ran.push(c); return { on() {}, unref() {} } } }), true); assert.equal(ran.at(-1), 'open')
  assert.equal(openBrowser('http://x', { platform: 'linux', env: { DISPLAY: ':0' }, run: () => { throw new Error('no such program') } }), false)
})

// ---------- the launch link and the cookie ----------
async function localServer(extra = {}, authOpts = {}) {
  const state = tmp('skyspell-local-')
  const cfg = loadConfig(null)
  Object.assign(cfg, { state_dir: state, team: { enabled: false }, think: { enabled: false }, ...extra })
  cfg.auth = new LaunchAuth(authOpts)
  const server = makeServer(cfg)
  await new Promise(r => server.listen(0, '127.0.0.1', r))
  const port = server.address().port
  cfg.auth.setPort(port)
  return { cfg, server, state, port, base: `http://localhost:${port}`, token: cfg.auth.token, close: () => server.close() }
}
// a request with any Host and Origin (fetch will not send those as given); -> { status, headers: { get }, text(), json() }
const get = (S, p, headers = {}, method = 'GET') => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port: S.port, path: p, method, headers: { host: `localhost:${S.port}`, ...headers } }, res => {
    const parts = []
    res.on('data', d => parts.push(d))
    res.on('end', () => { const body = Buffer.concat(parts).toString('utf8'); resolve({ status: res.statusCode, headers: { get: n => { const v = res.headers[n.toLowerCase()]; return Array.isArray(v) ? v.join(', ') : v ?? null } }, text: async () => body, json: async () => JSON.parse(body) }) })
  })
  req.on('error', reject); req.end()
})

test('the launch link: no cookie, no page; the token is exchanged once for an HttpOnly SameSite=Strict cookie that then opens everything', async () => {
  const S = await localServer()
  try {
    const nav = { accept: 'text/html', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }
    let r = await get(S, '/', nav); assert.equal(r.status, 401); assert.match(await r.text(), /needs its start link/)
    for (const p of ['/api/status', '/app.js', '/favicon.ico', '/favicon.svg', '/apple-touch-icon.png', '/frame.html?target=react', '/api/saved', '/api/scenarios']) assert.equal((await get(S, p)).status, 401, p)
    assert.equal((await get(S, '/api/status', {}, 'POST')).status, 401)
    r = await get(S, '/api/health'); assert.equal(r.status, 200); assert.deepEqual(Object.keys(await r.json()).sort(), ['name', 'ok', 'version'])
    assert.equal((await get(S, '/?t=wrong', nav)).status, 401)
    r = await get(S, `/?t=${S.token}`, nav)
    assert.equal(r.status, 302); assert.equal(r.headers.get('location'), '/')
    const set = r.headers.get('set-cookie'); assert.match(set, /HttpOnly/); assert.match(set, /SameSite=Strict/); assert.match(set, /Path=\//); assert.ok(!/Secure/.test(set), 'plain http on this computer')
    assert.equal((await get(S, `/?t=${S.token}`, nav)).status, 401, 'the token works once')
    const cookie = set.split(';')[0]
    for (const p of ['/', '/api/status', '/app.js', '/frame.html?target=react', '/api/saved']) assert.equal((await get(S, p, { cookie })).status, 200, p)
    // the icons are served like any other static file: behind the session, with the page's own policy, and the page links them
    for (const [p, type] of [['/favicon.ico', 'image/x-icon'], ['/favicon.svg', 'image/svg+xml'], ['/favicon-32.png', 'image/png'], ['/apple-touch-icon.png', 'image/png']]) {
      const i = await get(S, p, { cookie }); assert.equal(i.status, 200, p); assert.equal(i.headers.get('content-type'), type); assert.match(i.headers.get('content-security-policy'), /img-src 'self' data:/)
    }
    const html = await (await get(S, '/', { cookie })).text()
    assert.match(html, /rel="icon" href="favicon\.svg"/); assert.doesNotMatch(html, /<link[^>]*href="https?:/, 'no icon is loaded from another host')
    const st = await (await get(S, '/api/status', { cookie })).json()
    assert.ok(st.start.summary)
    assert.equal((await get(S, '/api/status', { cookie: `${cookie.split('=')[0]}=guessed` })).status, 401)
    assert.equal((await get(S, '/api/status', { cookie: `skyspell-1=${cookie.split('=')[1]}` })).status, 401, 'another port\'s cookie name is not this one')
    // the socket needs it too
    const open = (headers) => new Promise(res => { const w = new WebSocket(`ws://127.0.0.1:${S.port}/api/live`, { headers: { host: `localhost:${S.port}`, ...headers } }); w.on('open', () => { w.close(); res('open') }); w.on('error', () => res('refused')); w.on('unexpected-response', () => res('refused')) })
    assert.equal(await open({}), 'refused'); assert.equal(await open({ cookie }), 'open')
    assert.equal(await open({ cookie, origin: 'http://evil.example' }), 'refused', 'a foreign page with the cookie is still refused')
  } finally { S.close() }
})

test('with the login gate off, another site, another origin and a rebound name are refused, before and after the launch link', async () => {
  const open = { require_identity: false, allowed_origins: [] }
  const h = x => ({ headers: { host: 'localhost:8793', ...x } })
  assert.equal(gate(open, { method: 'POST', ...h({ 'sec-fetch-site': 'cross-site' }) }).no, 'cross-site')
  assert.equal(gate(open, { method: 'GET', ...h({ 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'cors' }) }).no, 'cross-site')
  assert.equal(gate(open, { method: 'POST', ...h({ origin: 'http://evil.example' }) }).no, 'cross-origin')
  assert.equal(gate(open, { method: 'POST', ...h({ origin: 'null' }) }).no, 'cross-origin')
  assert.equal(gate(open, { method: 'GET', headers: { host: 'rebound.example:8793' } }).no, 'host not allowed')
  assert.ok(!gate(open, { method: 'POST', ...h({ origin: 'http://localhost:8793', 'sec-fetch-site': 'same-origin' }) }).no)
  assert.ok(!gate(open, { method: 'GET', ...h({ 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' }) }).no, 'a person following a link is let through the gate, and meets the launch link check')
  const S = await localServer()
  try {
    const cookie = (await get(S, `/?t=${S.token}`)).headers.get('set-cookie').split(';')[0]
    assert.equal((await get(S, '/api/status', { cookie, 'sec-fetch-site': 'cross-site' })).status, 403, 'a cross-site read with the cookie')
    assert.equal((await get(S, '/api/status', { cookie, origin: 'http://evil.example' }, 'POST')).status, 403)
    assert.equal((await get(S, '/api/status', { host: 'rebound.example', cookie })).status, 403)
    // a followed link from another site is shown the start-link page, not the app: SameSite=Strict keeps the cookie from it, so a request without it is what arrives
    const r = await get(S, '/', { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document', accept: 'text/html' })
    assert.equal(r.status, 401)
  } finally { S.close() }
})

test('a fixed token (SKYSPELL_TOKEN) works every time; behind a named host the cookie is Secure; other hosts stay refused', async () => {
  const S = await localServer({ allowed_hosts: ['skyspell.example'] }, { token: 'a-fixed-token-of-some-length', fixed: true })
  try {
    for (let i = 0; i < 2; i++) assert.equal((await get(S, '/?t=a-fixed-token-of-some-length')).status, 302)
    const r = await get(S, '/?t=a-fixed-token-of-some-length', { host: 'skyspell.example' })
    assert.equal(r.status, 302); assert.match(r.headers.get('set-cookie'), /Secure/)
    assert.equal((await get(S, '/api/health', { host: 'other.example' })).status, 403)
  } finally { S.close() }
})

test('the login-gate mode is as it was: no token, no cookie, and the health answer needs no login', async () => {
  const H = await (await import('./fake-host.mjs')).fakeHost(() => ({ text: 'x' }))
  const S = await startFake(H)
  try {
    assert.equal((await fetch(`${S.base}/api/status`, { headers: S.h })).status, 200)
    assert.equal((await fetch(`${S.base}/api/status`)).status, 403)
    assert.equal((await fetch(`${S.base}/api/health`)).status, 403, 'still behind the gate: the host and identity checks come first')
  } finally { S.server.close(); H.close() }
})

// ---------- no key reaches a log, a transcript, a saved file or a message to the page ----------
test('redaction: keys from the environment and from the config file, through a build, an error that echoes them, a quick edit and a stopped stream, appear nowhere', async () => {
  const ENV_KEY = 'AIzaENVmarker0123456789abcdefENV', FILE_KEY = 'sk-or-FILEmarker0123456789abcdefFILE'
  const seenAuth = [], seenModel = []
  // a model host that, whatever it is asked, says the key it was given in its answer: the worst case for a vendor's error text
  const slow = { on: false }
  const host = http.createServer((req, res) => {
    let b = ''
    req.on('data', d => { b += d })
    req.on('end', () => {
      const auth = String(req.headers.authorization || ''); seenAuth.push(auth); seenModel.push(JSON.parse(b).model)
      const body = JSON.parse(b)
      if (slow.on) { res.writeHead(200, { 'content-type': 'text/event-stream' }); res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '<<<<<<< FILE\nimport React from "react"\n' } }] })}\n\n`); return }   // never ends
      res.writeHead(500, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ error: { message: `upstream failure for ${auth} (${body.model}) key=${auth.replace('Bearer ', '')}` } }))
    })
  })
  await new Promise(r => host.listen(0, '127.0.0.1', r))
  const url = `http://127.0.0.1:${host.address().port}/v1`
  const tier = (model, env) => ({ provider: 'fake', base_url: url, api_key_env: env, model, usd_per_mtok_in: 0, usd_per_mtok_out: 0, extra: {} })
  const lines = []
  const orig = console.log
  console.log = (...a) => { lines.push(a.join(' ')); orig.apply(console, a) }
  const old = process.env.SKYSPELL_ENVMARK_KEY
  process.env.SKYSPELL_ENVMARK_KEY = ENV_KEY
  let S, P
  try {
    S = await startFake({ url }, { keys: { openrouter: FILE_KEY }, code_tiers: { instant: tier('fake-instant', 'SKYSPELL_ENVMARK_KEY'), builder: tier('fake-builder', 'SKYSPELL_ENVMARK_KEY'), repair: tier('fake-repair', 'OPENROUTER_API_KEY'), strong: tier('fake-strong', 'OPENROUTER_API_KEY'), vision: tier('fake-vision', 'SKYSPELL_ENVMARK_KEY') } })
    P = await page(S)
    const call = async (name, args) => { const n = P.got.filter(m => m.type === 'result' && m.name === name).length; P.ws.send(JSON.stringify({ type: 'call', name, args })); await P.wait(m => m.type === 'result' && m.name === name && P.got.filter(x => x.type === 'result' && x.name === name).length > n, 15000) }
    await call('build', { instruction: 'a counter' })           // builder: the file key; the host echoes it back in its error
    await call('quick_edit', { instruction: 'make it red' })    // instant: the environment key
    assert.ok(seenAuth.some(a => a.includes(FILE_KEY)) && seenAuth.some(a => a.includes(ENV_KEY)), `both keys were really used (${seenModel.join(',')}; ${P.got.filter(m => m.type === 'result').map(m => m.summary).join(' | ').slice(0, 300)})`)
    // a stream that is stopped part way
    slow.on = true
    P.ws.send(JSON.stringify({ type: 'call', name: 'build', args: { instruction: 'something long' } }))
    await new Promise(r => setTimeout(r, 600))
    P.ws.send(JSON.stringify({ type: 'stopall' }))
    await new Promise(r => setTimeout(r, 800))
  } finally {
    console.log = orig
    if (old == null) delete process.env.SKYSPELL_ENVMARK_KEY; else process.env.SKYSPELL_ENVMARK_KEY = old
    P?.ws.close(); S?.server.close(); host.close()
  }
  const everything = []
  const walk = d => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) walk(f); else if (e.name !== 'config.json') everything.push([f, fs.readFileSync(f, 'utf8')]) } }
  walk(S.state)   // (everything Skyspell wrote; the config file is the person's own, and holds the file key by design)
  const hay = [...lines.map(l => ['log line', l]), ...P.got.map(m => ['page message', JSON.stringify(m)]), ...everything.map(([f, t]) => [f, t])]
  for (const [where, text] of hay) for (const k of [ENV_KEY, FILE_KEY, ENV_KEY.slice(0, 20), FILE_KEY.slice(0, 20)]) assert.ok(!text.includes(k), `${where} holds a key: ${text.slice(Math.max(0, text.indexOf(k) - 40), text.indexOf(k) + 60)}`)
  assert.ok(everything.length > 0 && lines.length > 0 && P.got.length > 0, 'something was written to search')
  // and the redaction itself
  remember('abcdefgh-secret'); assert.equal(redact('x abcdefgh-secret y ?key=abcdefgh-secret'), 'x [key] y ?key=[key]')
})

test('the voice menu lists every supported voice, Gemini Live first; one with no key is disabled and names the variable that turns it on', async () => {
  const S = await localServer()
  try {
    const cookie = (await get(S, `/?t=${S.token}`)).headers.get('set-cookie').split(';')[0]
    const st = async () => (await (await get(S, '/api/status', { cookie })).json()).voice_options
    await withEnv({ ...NOKEYS, GEMINI_API_KEY: 'AIza-MARKER-0010-abcdef' }, async () => {
      assert.deepEqual((await st()).map(v => [v.id, v.enabled, v.env]), [['google', true, 'GEMINI_API_KEY'], ['openai', false, 'OPENAI_API_KEY']])
    })
    await withEnv({ ...NOKEYS, OPENAI_API_KEY: 'sk-MARKER-0011-abcdef' }, async () => assert.deepEqual((await st()).map(v => v.enabled), [false, true]))
    await withEnv({ ...NOKEYS, GEMINI_API_KEY: 'AIza-MARKER-0012-abcdef', OPENAI_API_KEY: 'sk-MARKER-0013-abcdef' }, async () => assert.deepEqual((await st()).map(v => v.enabled), [true, true]))
  } finally { S.close() }
})

test('prices by date: the Gemini 3.8 Flash video model doubles on 2027-01-01, in the table and in the estimates', async () => {
  const { priceOf } = await import('../src/pipeline/models.ts')
  const cfg = loadConfig(null, { dirs: userDirs({ platform: 'linux', env: {}, home: '/h' }), env: {} })
  const withKey = await withEnv({ ...NOKEYS, GEMINI_API_KEY: 'AIza-MARKER-0014-abcdef' }, () => loadConfig(null, { dirs: userDirs({ platform: 'linux', env: {}, home: '/h' }), env: {} }))
  const video = withKey.code_tiers.video
  assert.equal(video.model, 'gemini-3.8-flash')
  assert.deepEqual(priceOf(video, new Date('2026-12-31T23:59:00Z')), { in: 0.75, out: 3.75 })
  assert.deepEqual(priceOf(video, new Date('2027-01-01T00:00:00Z')), { in: 1.5, out: 7.5 })
  assert.deepEqual(priceOf({ usd_per_mtok_in: 0.3, usd_per_mtok_out: 2.5 }, new Date('2030-01-01')), { in: 0.3, out: 2.5 }, 'a model with no dated change keeps its price')
  assert.ok(cfg)
})

test('the start command fits how Skyspell was started: npm start from a clone, npx skyspell-app from an installed package', async () => {
  assert.equal(startCommand('/work/skyspell-app'), 'npm start')
  assert.equal(startCommand('/opt/me/.npm/_npx/ab12/node_modules/skyspell-app'), 'npx skyspell-app')
  assert.equal(startCommand(), 'npm start')   // this suite runs from a clone
  const dirs = userDirs({ platform: 'linux', env: {}, home: tmp('skyspell-home-') })
  await withEnv(NOKEYS, () => {
    const cfg = loadConfig(null, { dirs, env: {} })
    assert.match(describeStart(cfg).summary, /export GEMINI_API_KEY, .*then npm start/)
    assert.match(describeStart(cfg, 'npx skyspell-app').summary, /export GEMINI_API_KEY, .*then npx skyspell-app/)
  })
  assert.match(noSessionPage(false), /<code>npm start<\/code>/)
  assert.match(noSessionPage(false, 'npx skyspell-app'), /<code>npx skyspell-app<\/code>/)
  // a link with a token that cannot be used: spent, from an earlier run, or cut off when pasted; the page names each
  assert.match(noSessionPage(true), /already used, or it is not the one this run printed/)
})

test('SKYSPELL_STATE_DIR reaches state_dir through the variables, with no option of the command line', () => {
  const dirs = userDirs({ platform: 'linux', env: {}, home: tmp('skyspell-home-') })
  const where = tmp('skyspell-state-')
  assert.equal(loadConfig(null, { dirs, env: { SKYSPELL_STATE_DIR: where } }).state_dir, where)
  assert.equal(parseArgs([], { SKYSPELL_STATE_DIR: where }).opts.stateDir, undefined)
})
