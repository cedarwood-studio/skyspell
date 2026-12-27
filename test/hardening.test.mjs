// Small guards before release, through the real server where they need it: a page message whose handler throws does not end
// the process; the spend ledger survives a write cut short; more secrets are masked in the log; config file keys are checked.
import test from 'node:test'
import assert from 'node:assert/strict'
import { fakeHost } from './fake-host.mjs'
import { start, page } from './fake-page.mjs'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { Spend, loadConfig } from '../src/server/server.ts'
import { KNOWN, applyEnv, unknownFileKeys, parseConfigText } from '../src/config/settings.ts'
import { claimStateDir, PID_FILE } from '../src/store/state-lock.ts'
import { redact } from '../src/config/secrets.ts'
import { shareConfig } from '../src/share/share.ts'
import { subscriptionToken } from '../src/agents/team.ts'
import { stopSummary } from '../src/pipeline/escalate.ts'

const builder = rec => (rec.model === 'fake-instant' ? { text: 'YES' } : { text: '<<<<<<< FILE\nimport React from \'react\'\nexport default function App() { return <h1>x</h1> }\n>>>>>>> FILE\n' })

test('a page message whose handler throws: logged, the page told in one sentence, the connection and the process go on', async () => {
  const host = await fakeHost(builder)
  const S = await start(host)
  const lines = [], was = console.log
  console.log = (...a) => { lines.push(a.join(' ')); was(...a) }
  try {
    const P = await page(S)
    // (a point that is not an object: the pointing handler reads a field of it and throws)
    P.ws.send(JSON.stringify({ type: 'pointed', points: [null], labels: [] }))
    const err = await P.wait(m => m.type === 'live.error')
    assert.equal(err.text, "That didn't work; reload if something looks stuck.")
    assert.ok(lines.some(l => /page message failed/.test(l)), 'logged')
    P.ws.send(JSON.stringify({ type: 'ping' }))
    await P.wait(m => m.type === 'pong')
    P.ws.close()
  } finally {
    console.log = was
    S.server.shutdown?.(); S.server.close(); host.close()
  }
})

test('the spend ledger: a write cut short leaves the last whole ledger, so the daily stop is not reset', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-spend-'))
  const cfg = { state_dir: dir, daily_usd: 1, record_every_usd: 100 }
  const a = new Spend(cfg)
  a.add('fake', 0.4, 'test')
  // the process dies halfway through the next write: half the text reaches the disk, then nothing
  const was = fs.writeFileSync
  fs.writeFileSync = (f, data, o) => { was(f, String(data).slice(0, 10), o); throw new Error('killed') }
  try { assert.throws(() => a.add('fake', 0.1, 'test'), /killed/) } finally { fs.writeFileSync = was }
  const b = new Spend(cfg)
  assert.equal(b.s.total, 0.4, 'the total from before the cut write')
  assert.ok(b.left() < 0.61)
})

test('the outside budget check refusing: the reason it gives, or a whole sentence when it gives none', () => {
  // (what the page shows is built from stopSummary's line: public/app.js's code.done handler, and the browser test of the spending notice)
  for (const [cmd, want, line] of [
    [['false'], 'budget check refused', '(budget check refused.)'],
    [['sh', '-c', 'echo over the monthly cap >&2; exit 1'], 'budget check refused: over the monthly cap', '(budget check refused: over the monthly cap.)'],
    [['sh', '-c', 'echo over the cap \\(monthly\\) >&2; exit 1'], 'budget check refused: over the cap (monthly)', '(budget check refused: over the cap (monthly).)'],
  ]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-spend-'))
    const s = new Spend({ cwd: '.', state_dir: dir, daily_usd: 5, record_every_usd: 0.05, budget_check_cmd: cmd })
    const why = s.check('fake', 0.01)
    assert.equal(why, want)
    assert.ok(stopSummary(why).endsWith(` ${line}`), stopSummary(why))
    // as the edit session words a failed call (pipeline/edit-session.ts modelFailure), with what is on screen after it
    assert.ok(stopSummary(`Nothing changed: the edit model call failed (${why})\nOn screen: a board`).endsWith(` ${line}`), why)
    assert.doesNotMatch(stopSummary(why), /: \.\)|: \)/)
    // (runLadder words a stopped rung's summary again: the line comes back as it was, not wrapped twice)
    assert.equal(stopSummary(stopSummary(why)), stopSummary(why))
  }
})

test('the state folder pid file: taken when free or stale, left to a live holder, removed on release', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-pid-'))
  const file = path.join(dir, PID_FILE)
  // free
  const a = claimStateDir(dir)
  assert.equal(a.other, null)
  assert.equal(fs.readFileSync(file, 'utf8').trim(), String(process.pid))
  // a second process on the same folder: told who holds it, and the file is left alone
  const b = claimStateDir(dir, process.pid + 100000)
  assert.equal(b.other, process.pid)
  b.release()
  assert.equal(fs.readFileSync(file, 'utf8').trim(), String(process.pid))
  a.release()
  assert.equal(fs.existsSync(file), false)
  // stale: a process that has ended
  const gone = spawnSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8' }).stdout.trim()
  fs.writeFileSync(file, `${gone}\n`)
  const c = claimStateDir(dir)
  assert.equal(c.other, null)
  assert.equal(fs.readFileSync(file, 'utf8').trim(), String(process.pid))
  c.release()
})

test('the share secret and the subscription token are masked in log lines once read', () => {
  const secret = 'share-secret-for-the-redaction-test-0123456789'
  assert.ok(redact(`refused: Bearer ${secret}`).includes(secret), 'not known before it is read')
  shareConfig({ endpoint: 'https://share.example.test', secret, report_link: 'mailto:owner@example.test' })
  assert.equal(redact(`refused: Bearer ${secret}`), 'refused: Bearer [key]')
  // the token from a token command (the background team and the thinking tool both read it here)
  const fromCmd = 'token-from-command-for-the-redaction-test'
  assert.equal(subscriptionToken({ token_cmd: [process.execPath, '-e', `console.log(${JSON.stringify(fromCmd)})`] }, 1).token, fromCmd)
  assert.equal(redact(`session said ${fromCmd}`), 'session said [key]')
  // the token from a Claude Code login file
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-cred-'))
  const fromFile = 'token-from-login-file-for-the-redaction-test'
  fs.writeFileSync(path.join(dir, 'c.json'), JSON.stringify({ claudeAiOauth: { accessToken: fromFile, expiresAt: Date.now() + 3600e3 } }))
  assert.equal(subscriptionToken({ credentials: path.join(dir, 'c.json') }, 1).token, fromFile)
  assert.equal(redact(`job failed: ${fromFile}`), 'job failed: [key]')
})

test('config file keys: an unknown name is warned about at any level, a known one is not; SKYSPELL_NO_BWRAP is no setting warning', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-keys-'))
  const file = path.join(dir, 'config.json')
  fs.writeFileSync(file, JSON.stringify({ state_dir: dir, dailey_usd: 5, daily_usd: 2, listen: { host: '127.0.0.1', typo_inside: 1 } }))
  const c = loadConfig(file)
  assert.deepEqual(c.warnings, ['The config file\'s "dailey_usd" is not a setting Skyspell knows, so it was ignored.',
    'The config file\'s "listen.typo_inside" is not a setting Skyspell knows, so it was ignored.'])
  assert.equal(c.daily_usd, 2)
  assert.deepEqual(unknownFileKeys({ listen: {}, build: {}, keys: {} }), [])
  assert.deepEqual(applyEnv({}, { SKYSPELL_NO_BWRAP: '1' }).warnings, [])
})

test('config file keys: names inside sections are checked against the settings, down to the vendor\'s own values', () => {
  const warned = raw => unknownFileKeys(raw).map(w => w.match(/"([^"]+)"/)[1])
  assert.deepEqual(warned({
    code_tiers: { biulder: { model: 'x' }, builder: { modle: 'x', model: 'y', extra: { provider: { sort: 'throughput' } } }, video: false },
    voices: { google: { search: true, realtime_input_config: { automaticActivityDetection: {} } }, openai: { responses: { reasoning: { effort: 'low' }, web_serch: true } }, other: {} },
    voice: { provider: 'google', silent_on: ['point'] },
    escalate: { first_render: 'strong', frist_render_effort: 'low' },
    team: { enabled: true, tiem_limit_min: 5 }, think: { claude: 'claude' }, share: { endpoint: 'x', prevous: [] }, demo: { grace: 3 },
    conductor: { look_picture: 'direct', idle_s: 5, extra: { service_tier: 'priority' } },
    keys: { GOOGLE: 'k', openia: 'k' }, build: 'openrouter',
  }), ['code_tiers.biulder', 'code_tiers.builder.modle', 'voices.openai.responses.web_serch', 'voices.other', 'escalate.frist_render_effort', 'team.tiem_limit_min',
    'share.prevous', 'demo.grace', 'keys.openia'])
  // the example configs use only settings Skyspell knows, and leave state_dir to each system's own default
  for (const name of ['config.example.json', 'config.multi-vendor.example.json']) {
    const example = parseConfigText(fs.readFileSync(path.join(import.meta.dirname, '..', name), 'utf8'))
    assert.deepEqual(unknownFileKeys(example), [], name)
    assert.ok(!('state_dir' in example), `${name} sets state_dir`)
  }
})

test('SKYSPELL_* variables: a nested name is checked like a top-level one, and an unknown one is not applied', () => {
  const r = applyEnv({}, { SKYSPELL_LISTEN__PROT: '9000', SKYSPELL_CODE_TIERS__BUIDLER__MODEL: 'x', SKYSPELL_CODE_TIERS__BUILDER__MODEL: 'y',
    SKYSPELL_CODE_TIERS__BUILDER__EXTRA__PROVIDER__SORT: 'price', SKYSPELL_LISTEN__PORT__X: '1', SKYSPELL_VOICES__OPENAI__RESPONSES__WEB_SEARCH: 'true' })
  assert.deepEqual(r.warnings.sort(), ['SKYSPELL_CODE_TIERS__BUIDLER__MODEL is not a setting Skyspell knows, so it was ignored.',
    'SKYSPELL_LISTEN__PORT__X is not a setting Skyspell knows, so it was ignored.', 'SKYSPELL_LISTEN__PROT is not a setting Skyspell knows, so it was ignored.'])
  assert.deepEqual(r.raw, { code_tiers: { builder: { model: 'y', extra: { provider: { sort: 'price' } } } }, voices: { openai: { responses: { web_search: true } } } })
  // nothing reads SKYSPELL_STATE_DIR_LEGACY, so it is reported like any other unknown name
  assert.deepEqual(applyEnv({}, { SKYSPELL_STATE_DIR_LEGACY: '/x' }).warnings, ['SKYSPELL_STATE_DIR_LEGACY is not a setting Skyspell knows, so it was ignored.'])
})

test('docs/run-it.md: its settings table names exactly the settings Skyspell knows', () => {
  const md = fs.readFileSync(path.join(import.meta.dirname, '..', 'docs', 'run-it.md'), 'utf8').split('\n')
  const at = md.findIndex(l => /^\| Setting \| Environment name \| Default \|/.test(l))
  assert.ok(at >= 0, 'the settings table is there')
  const documented = new Set()
  for (const l of md.slice(at + 2)) {
    if (!l.startsWith('|')) break
    const first = l.split('|')[1]
    for (const [, name] of first.matchAll(/`([a-z_]+)(?:\.[a-z_.]+)?`/g)) documented.add(name)
  }
  assert.deepEqual([...documented].sort(), [...KNOWN].sort())
})

test('a command setting written as a string is refused at start, naming the setting and the list form; a list or none loads', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-cmd-'))
  const file = path.join(dir, 'config.json')
  const load = (raw, env = {}) => { fs.writeFileSync(file, JSON.stringify({ state_dir: dir, ...raw })); return () => loadConfig(file, { dirs: { config: dir, state: dir }, env }) }
  const refused = (raw, name, env) => assert.throws(load(raw, env), e => e.message.startsWith(`${name} must be a list`) && e.message.includes('["program", "first argument"]'), name)
  refused({ budget_check_cmd: 'ledger check' }, 'budget_check_cmd')
  refused({ budget_record_cmd: [] }, 'budget_record_cmd')
  refused({ team: { token_cmd: 'cat token' } }, 'team.token_cmd')
  refused({ patch: { api_key_cmd: 'pass show google' } }, 'patch.api_key_cmd')
  refused({ code_tiers: { builder: { api_key_cmd: 'pass show openrouter' } } }, 'code_tiers.builder.api_key_cmd')
  refused({ voices: { openai: { api_key_cmd: 'pass show openai' } } }, 'voices.openai.api_key_cmd')
  refused({ conductor: { model: 'm', api_key_cmd: ['ok', 1] } }, 'conductor.api_key_cmd')
  // a variable's text that is not a JSON list is a string too, and says how to write it
  assert.throws(load({}, { SKYSPELL_BUDGET_CHECK_CMD: 'ledger check' }), /^Error: budget_check_cmd must be a list.*in a SKYSPELL_ variable, the same list as JSON/)
  const c = load({ budget_check_cmd: ['ledger', 'check'], code_tiers: { video: false } }, { SKYSPELL_BUDGET_RECORD_CMD: '["ledger","record"]' })()
  assert.deepEqual([c.budget_check_cmd, c.budget_record_cmd], [['ledger', 'check'], ['ledger', 'record']])
  // through the command: one sentence and exit 1 at start, never a crash once it runs
  fs.writeFileSync(file, JSON.stringify({ state_dir: dir, patch: { api_key_cmd: 'pass show google' } }))
  const r2 = spawnSync(process.execPath, [path.join(import.meta.dirname, '..', 'bin', 'skyspell-app.mjs'), '--config', file, '--no-open'], { encoding: 'utf8', timeout: 20000,
    env: { PATH: process.env.PATH, HOME: dir, SKYSPELL_CONFIG_DIR: dir, SKYSPELL_STATE_DIR: dir, GEMINI_API_KEY: 'AIza-fake-key-for-the-test' } })
  assert.equal(r2.status, 1, r2.stderr)
  assert.match(r2.stderr.trim(), /^Skyspell: patch\.api_key_cmd must be a list with the program first/)
  assert.doesNotMatch(r2.stderr, /at .*\.ts:\d+|ERR_INVALID_ARG_TYPE/, 'no stack trace')
})

