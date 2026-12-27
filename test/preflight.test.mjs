// Safe defaults and portability: the contained features are off unless the config opts in, a machine without their
// tools degrades with a plain message, and the listener refuses a non-loopback address without a gate.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadConfig } from '../src/server/server.ts'
import { preflight, applyPreflight, keyReport, realEnv } from '../src/server/preflight.ts'
import { TEAM_DEFAULTS, rootDirs, containedArgv } from '../src/agents/team.ts'
import { THINK_DEFAULTS } from '../src/agents/think.ts'

const good = { platform: 'linux', node: '22.1.0', which: () => '/usr/bin/x', exists: () => true, userSystemd: () => true, login: () => true }
const cfgOf = raw => {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pf-')), 'c.json')
  fs.writeFileSync(f, JSON.stringify(raw))
  return loadConfig(f)
}

test('the background team and the thinking tool ship off', () => {
  assert.equal(TEAM_DEFAULTS.enabled, false)
  assert.equal(THINK_DEFAULTS.enabled, false)
  const r = preflight(cfgOf({}), good)
  assert.equal(r.features.team.on, false)
  assert.equal(r.features.think.on, false)
  assert.match(r.lines.join('\n'), /team\.enabled/)
})

test('a config that opts in gets them on when the machine has what they need', () => {
  const r = preflight(cfgOf({ team: { enabled: true }, think: { enabled: true } }), good)
  assert.deepEqual([r.features.team.on, r.features.think.on], [true, true])
  const only = preflight(cfgOf({ think: { enabled: true } }), good)
  assert.deepEqual([only.features.team.on, only.features.think.on], [false, true])
})

test('each missing tool turns the features off with a plain reason, and the page cannot switch them on', () => {
  const cases = [
    [{ platform: 'darwin' }, /Linux/], [{ which: c => (c === 'systemd-run' ? null : '/x') }, /systemd-run/], [{ userSystemd: () => false }, /systemd user session/],
    [{ exists: () => false }, /bubblewrap/], [{ which: c => (c === 'claude' ? null : '/x') }, /Claude Code was not found/], [{ login: () => false }, /no Claude Code login/],
  ]
  for (const [bad, why] of cases) {
    const cfg = cfgOf({ team: { enabled: true }, think: { enabled: true } })
    const r = preflight(cfg, { ...good, ...bad })
    assert.equal(r.features.team.on, false); assert.match(r.features.team.why, why); assert.match(r.features.think.why, why)
    applyPreflight(cfg, r)
    assert.equal(cfg.team.enabled, false); assert.equal(cfg.think.enabled, false); assert.match(cfg.off.team, why)
  }
})

test('an old Node is a plain stop', () => {
  assert.match(preflight(cfgOf({}), { ...good, node: '20.11.0' }).fatal, /Node\.js 22 or later/)
})

test("the listener defaults to 127.0.0.1 and refuses any address that is not this machine's own, gate or not", () => {
  assert.equal(cfgOf({}).listen.host, '127.0.0.1')
  // the login gate trusts a header; on a port others can reach, anyone could send that header themselves
  for (const host of ['0.0.0.0', '::', '192.168.1.5', '[::1]', '::ffff:127.0.0.1', 'localhost.example.com'])
    for (const gate of [{}, { require_identity: true }, { require_identity: true, allowed_logins: ['a@b'] }])
      assert.throws(() => cfgOf({ listen: { host }, ...gate }), /not this machine's own address/, `${host} ${JSON.stringify(gate)}`)
  for (const host of ['127.0.0.2', '::1', 'localhost']) assert.equal(cfgOf({ listen: { host } }).listen.host, host)
})

test('a Claude Code login whose access token has expired still counts as a login (Claude Code renews it)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pf-login-'))
  const f = path.join(dir, 'credentials.json')
  const T = { ...TEAM_DEFAULTS, credentials: f }
  assert.equal(realEnv().login(T), false, 'no file, no login')
  fs.writeFileSync(f, JSON.stringify({ claudeAiOauth: { accessToken: 'a', refreshToken: 'r', expiresAt: Date.now() - 3600e3 } }))
  assert.equal(realEnv().login(T), true)
  const cfg = cfgOf({ team: { enabled: true, credentials: f } })
  assert.equal(preflight(cfg, { ...good, login: realEnv().login }).features.team.on, true)
  fs.writeFileSync(f, '{}')
  assert.equal(realEnv().login(T), false)
  assert.equal(realEnv().login({ ...T, token_cmd: ['/nonexistent'] }), true, 'a token command is a login; it is run per job, not at startup')
})

test('the sandbox has the program loader where this machine keeps it (/lib64 on x86_64)', () => {
  const link = t => ({ isSymbolicLink: () => true, isDirectory: () => false, t })
  const dir = { isSymbolicLink: () => false, isDirectory: () => true }
  // a merged-/usr x86_64 system, as on most CI runners and desktops
  const x86 = { '/bin': link('usr/bin'), '/sbin': link('usr/sbin'), '/lib': link('usr/lib'), '/lib64': link('usr/lib64') }
  assert.deepEqual(rootDirs(p => x86[p] || null, p => x86[p].t), ['--symlink', 'usr/bin', '/bin', '--symlink', 'usr/sbin', '/sbin', '--symlink', 'usr/lib', '/lib', '--symlink', 'usr/lib64', '/lib64'])
  // an older layout where they are real folders
  const old = { '/bin': dir, '/lib': dir, '/lib64': dir }
  assert.deepEqual(rootDirs(p => old[p] || null), ['--ro-bind', '/bin', '/bin', '--ro-bind', '/lib', '/lib', '--ro-bind', '/lib64', '/lib64'])
  // and the real argv carries this machine's own
  const argv = containedArgv({ unit: 'u', memoryMax: '1G', cpuQuota: '100%', runtimeS: 60, work: '/tmp/w', claudeBin: process.execPath, claudeArgs: [] })
  for (const p of ['/bin', '/lib', '/lib64']) if (fs.existsSync(p)) assert.ok(argv.includes(p), p)
  // a stopped job's unit is killed within 5 s, not left "deactivating" for systemd's default 90 s
  assert.ok(argv.includes('TimeoutStopSec=5'))
})

test('with no keys the report names what is missing, and one voice key is enough', () => {
  const cfg = cfgOf({})
  const none = keyReport(cfg, () => false).join('\n')
  assert.match(none, /GEMINI_API_KEY is not set/)
  const gem = L => L.api_key_env === 'GEMINI_API_KEY'
  assert.deepEqual(keyReport(cfg, gem), [])
})
