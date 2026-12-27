#!/usr/bin/env node
// Checks the clone starts as a person starts it: preflight with no keys (it must say what is missing and exit 0), then
// bin/skyspell-app.mjs on a free port with throwaway config and state folders and no keys, waits for its running line,
// checks the page is refused without the launch token and served with it (the app shell: the title, the canvas, app.js),
// and stops it. Exits 1 with a reason when any step fails. CI runs it; so can a person, after npm ci.
//
//   node scripts/start-check.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { spawn, execFileSync } from 'node:child_process'

const ROOT = path.join(import.meta.dirname, '..')
const BIN = path.join(ROOT, 'bin', 'skyspell-app.mjs')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-start-'))
const freePort = () => new Promise((res, rej) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)) }).on('error', rej) })

let child
try {
  const port = await freePort()
  // no keys and nothing of this machine's own settings: an empty environment plus what node needs to run
  const env = { PATH: process.env.PATH, HOME: tmp, SKYSPELL_NO_OPEN: '1', SKYSPELL_PORT: String(port), SKYSPELL_CONFIG_DIR: path.join(tmp, 'config'), SKYSPELL_STATE_DIR: path.join(tmp, 'state') }
  const pre = execFileSync(process.execPath, [BIN, '--preflight'], { cwd: ROOT, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  if (!/KEY/.test(pre)) throw new Error(`preflight with no keys did not name a key to set:\n${pre}`)
  child = spawn(process.execPath, [BIN], { cwd: ROOT, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = '', err = ''
  child.stdout.on('data', d => { out += d })
  child.stderr.on('data', d => { err += d })
  const link = await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`no running line within 30 s\n${out}${err}`)), 30000)
    const look = () => { const m = /is running: (http:\/\/localhost:\d+\/\?t=\S+)/.exec(out); if (m) { clearTimeout(t); res(m[1]) } }
    child.stdout.on('data', look)
    child.on('exit', code => { clearTimeout(t); rej(new Error(`it exited (${code}) before starting\n${out}${err}`)) })
  })
  const bare = await fetch(new URL('/', link), { redirect: 'manual' })
  if (bare.status === 200) throw new Error('the page was served without the launch token')
  const r = await fetch(link, { redirect: 'manual' })
  const cookie = r.headers.get('set-cookie')?.split(';')[0]
  const page = r.status === 200 ? r : await fetch(new URL(r.headers.get('location') || '/', link), { headers: cookie ? { cookie } : {} })
  const html = await page.text()
  if (page.status !== 200) throw new Error(`the page did not load with the token (HTTP ${page.status})`)
  for (const [what, re] of [['the title', /<title>[^<]*Skyspell/i], ['the canvas', /id="canvas"/], ['app.js', /<script[^>]+src="app\.js"/]]) {
    if (!re.test(html)) throw new Error(`the page has no ${what}: not the app shell`)
  }
  if (/ExperimentalWarning/.test(err)) throw new Error(`Node printed a warning on start:\n${err}`)
  console.log(`start-check: preflight ok; started on Node ${process.versions.node} (pid ${child.pid}, port ${port}), refused the page without the token and served the app shell with it`)
} catch (e) {
  console.error(`start-check: ${e.message}`)
  process.exitCode = 1
} finally {
  if (child && child.exitCode == null) {
    const gone = new Promise(res => child.once('exit', res))
    child.kill('SIGTERM')
    await Promise.race([gone, new Promise(res => setTimeout(res, 5000))])
    if (child.exitCode == null) child.kill('SIGKILL')
  }
  fs.rmSync(tmp, { recursive: true, force: true })
}
