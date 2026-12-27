#!/usr/bin/env node
// Checks the package as a stranger gets it: packs it (which builds dist/), installs the tarball into an empty folder with
// its runtime dependencies only, starts the installed command on a free port with throwaway config and state folders and
// no keys, fetches the page with the start link, and stops it. Exits 1 with a reason when any step fails.
//
//   node scripts/pack-check.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import net from 'node:net'
import { spawn, execFileSync } from 'node:child_process'

const ROOT = path.join(import.meta.dirname, '..')
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-pack-'))
const fail = m => { console.error(`pack-check: ${m}`); process.exitCode = 1 }
const npm = (args, cwd) => execFileSync(process.platform === 'win32' ? 'npm.cmd' : 'npm', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'] })
const freePort = () => new Promise((res, rej) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)) }).on('error', rej) })

let child
try {
  const packed = npm(['pack', '--json', '--pack-destination', tmp], ROOT)
  const [{ filename }] = JSON.parse(packed.slice(packed.indexOf('[')))   // (after any line a lifecycle script printed)
  const app = path.join(tmp, 'app')
  fs.mkdirSync(app)
  npm(['install', '--omit=dev', '--no-audit', '--no-fund', '--no-save', path.join(tmp, filename)], app)
  const pkg = path.join(app, 'node_modules', 'skyspell-app')
  if (fs.existsSync(path.join(pkg, 'src'))) throw new Error('the package holds src/, which Node will not run from node_modules')
  if (!fs.existsSync(path.join(pkg, 'dist', 'server', 'server.js'))) throw new Error('the package has no dist/server/server.js')
  const port = await freePort()
  // no keys and nothing of this machine's own settings: an empty environment plus what node and npm need to run
  const env = { PATH: process.env.PATH, HOME: tmp, SKYSPELL_NO_OPEN: '1', SKYSPELL_PORT: String(port), SKYSPELL_CONFIG_DIR: path.join(tmp, 'config'), SKYSPELL_STATE_DIR: path.join(tmp, 'state') }
  const bin = path.join(app, 'node_modules', '.bin', 'skyspell-app')
  child = spawn(process.execPath, [bin], { cwd: app, env, stdio: ['ignore', 'pipe', 'pipe'] })
  let out = '', err = ''
  child.stdout.on('data', d => { out += d })
  child.stderr.on('data', d => { err += d })
  const link = await new Promise((res, rej) => {
    const t = setTimeout(() => rej(new Error(`no start line within 30 s\n${out}${err}`)), 30000)
    const look = () => { const m = /is running: (http:\/\/localhost:\d+\/\?t=\S+)/.exec(out); if (m) { clearTimeout(t); res(m[1]) } }
    child.stdout.on('data', look)
    child.on('exit', code => { clearTimeout(t); rej(new Error(`it exited (${code}) before starting\n${out}${err}`)) })
  })
  const r = await fetch(link, { redirect: 'manual' })
  const cookie = r.headers.get('set-cookie')?.split(';')[0]
  const page = r.status === 200 ? r : await fetch(new URL(r.headers.get('location') || '/', link), { headers: cookie ? { cookie } : {} })
  const html = await page.text()
  if (page.status !== 200 || !/<title>[^<]*Skyspell/i.test(html)) throw new Error(`the page did not load (HTTP ${page.status})`)
  if (/ExperimentalWarning/.test(err)) throw new Error(`Node printed a warning on start:\n${err}`)
  console.log(`pack-check: ${filename} installed, started on Node ${process.versions.node} (pid ${child.pid}, port ${port}) and served the page`)
} catch (e) {
  fail(e.message)
} finally {
  if (child && child.exitCode == null) {
    const gone = new Promise(res => child.once('exit', res))
    child.kill('SIGTERM')
    await Promise.race([gone, new Promise(res => setTimeout(res, 5000))])
    if (child.exitCode == null) child.kill('SIGKILL')
  }
  fs.rmSync(tmp, { recursive: true, force: true })
}
