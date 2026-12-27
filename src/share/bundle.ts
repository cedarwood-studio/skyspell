// Bundling at share time. An app names libraries, styles, fonts and pictures by address on a few public hosts (the CDNs the edit
// models are told to use, and two picture libraries). A shared page loads from none of them: code at a CDN can change after the
// owner pressed Share, and an address on a host is a request that can carry data. So when the owner shares, this fetches
// everything the app names, on the tool's side, and the page is published with it: the files are kept beside the page, served
// from the app's own address, and every address in the app is rewritten to its copy.
//
// - An address is found anywhere in the app's text (a script, a link, an import, a string, a stylesheet's url()), on the hosts
//   in SHARED_HOSTS only; any other host is refused, named.
// - A library from a CDN must be pinned to a version (@1.2.3, or a full commit); the module graph it imports is followed to the
//   end (esbuild, with the fetch below as its resolver), shared modules kept once, with one file per address the app names.
//   A classic script (<script src>) is kept as it is. A stylesheet's url() and @import are followed (three levels).
// - Whatever cannot be bundled stops the share, with the address and the reason.
// - What is fetched is somebody else's code, here only bytes: parsed by esbuild to find its imports, never run, and never read
//   into a model. Each file is capped (MAX_ASSET), and the whole (MAX_ASSET_TOTAL, MAX_ASSETS files).
// - esbuild runs in a process of its own (share/bundle-child.ts), in a sandbox: bubblewrap with no network, no environment, the system's
//   programs and this package's node_modules read-only, and an empty /work as the only other thing it can see. It never fetches:
//   it asks this process for each module, which checks the host, every redirect, the size and the time. A library that builds an
//   import path at run time (a glob over a folder, to esbuild) is refused, any input that is not an https module sent from here
//   refuses the build, and so does output that holds a path or text of this machine. Without bubblewrap nothing is bundled.
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import dns from 'node:dns'
import net from 'node:net'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'
import { rootDirs } from '../agents/team.ts'
import { SHARED_HOSTS, ASSET_TYPES, MAX_ASSET, MAX_ASSETS, MAX_ASSET_TOTAL } from '../../worker/worker.mjs'

const HOSTS = new Set(SHARED_HOSTS.map(u => new URL(u).hostname))
const CDNS = new Set(['esm.sh', 'cdn.jsdelivr.net', 'unpkg.com'])
const TIMEOUT_MS = 20000
const DEADLINE_MS = 90000   // the whole of one bundling, fetches and build
const MAX_FETCHES = 400     // files fetched for one bundling (the module graph's size)
const MAX_HOPS = 5
const HERE = path.dirname(fileURLToPath(import.meta.url))
const SELF_EXT = path.extname(fileURLToPath(import.meta.url))   // .ts run from a clone, .js in the built package: the child and its scanner are named alike
const ROOT = path.join(HERE, '..', '..')   // the package's own folder (this file is in src/share/)
const URL_RE = /https:\/\/(?:esm\.sh|cdn\.jsdelivr\.net|unpkg\.com|upload\.wikimedia\.org|images\.unsplash\.com)(?![\w.-])(?:\/(?:[^\s"'`<>\\()]|\([^\s"'`<>\\()]*\))*)?/g
const EXT_TYPE: Record<string, string> = { js: 'application/javascript', mjs: 'application/javascript', css: 'text/css', json: 'application/json', woff2: 'font/woff2', woff: 'font/woff', ttf: 'font/ttf', otf: 'font/otf',
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', ico: 'image/x-icon', bmp: 'image/bmp',
  mp4: 'video/mp4', webm: 'video/webm', mp3: 'audio/mpeg', ogg: 'audio/ogg', wav: 'audio/wav', m4a: 'audio/mp4', wasm: 'application/wasm' }
const TYPE_EXT = Object.fromEntries(Object.entries(EXT_TYPE).reverse().map(([e, t]) => [t, e]))
const PIN = /@(?:\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?|[0-9a-f]{40})(?=[/?#]|$)/

export class BundleError extends Error {}
// a file fetched for a page, a file the bundler made, and a file kept with the page under its name
type Fetched = { bytes: Buffer, type: string, final: string }
type BuiltFile = { name: string, bytes: Buffer }
export type BundledAsset = { name: string, type: string, bytes: Buffer }
// what runs esbuild (defaultSandbox; a test gives a stand-in): the entries by name, and the fetch it asks for each module
// what the bundler process says, one JSON per line (share/bundle-child.ts): a module it wants, a failure, or the files it made
export type ChildMessage = { type: 'get', id: number, url: string } | { type: 'error', message: string } | { type: 'done', inputs: number, files: { name: string, b64: string }[] }
// and what it is told: a module's bytes, or why there are none
export type FileReply = { type: 'file', id: number, ok: true, ctype: string, b64: string } | { type: 'file', id: number, ok: false, error: string }
type Sandbox = (entries: Record<string, string>, getFile: (url: string) => Promise<{ type: string, bytes: Buffer }>, t0: number) => Promise<BuiltFile[]>
const trim = (u: string) => u.replace(/[.,;:!?]+$/, '')
const short = (u: string) => (u.length > 90 ? u.slice(0, 87) + '...' : u)
const sha = (b: Buffer) => crypto.createHash('sha256').update(b).digest('hex')
const kb = (n: number) => `${(n / 1048576).toFixed(1)} MB`

// texts: the strings that make up an app (its page, or a replay's parts); prefix: what an address becomes (where the files will
// be served from, relative to the page that names them). Returns the texts with every address replaced, and the files.
export async function bundleTexts(texts: string[], { prefix = './a/', fetchImpl = fetch, sandbox = defaultSandbox }: { prefix?: string, fetchImpl?: typeof fetch, sandbox?: Sandbox } = {}) {
  // (the addresses a name resolves to are checked when it is the real fetch; a stand-in answers for names that do not exist)
  const checkAddresses = fetchImpl === fetch
  const all = texts.join('\n')
  const found = [...new Set([...all.matchAll(URL_RE)].map(m => trim(m[0])))]
  if (!found.length) return { texts, assets: [] }
  if (found.length > MAX_ASSETS) throw new BundleError(`it names ${found.length} outside files; at most ${MAX_ASSETS} can be bundled`)

  // classic scripts: an address that only ever appears as <script src="..."> with no type="module"
  const classic = new Set<string>()
  for (const u of found) {
    const esc = u.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    const tags = [...all.matchAll(new RegExp(`<script\\b[^>]*\\bsrc\\s*=\\s*["']${esc}["'][^>]*>`, 'gi'))]
    const uses = all.split(u).length - 1
    if (tags.length && tags.length === uses && tags.every(t => !/\btype\s*=\s*["']?module/i.test(t[0]))) classic.add(u)
  }

  let total = 0, fetches = 0
  const t0 = Date.now()
  const late = () => { if (Date.now() - t0 > DEADLINE_MS) throw new BundleError(`it took more than ${DEADLINE_MS / 1000} seconds to fetch and bundle what the app names`) }
  const allowed = (url: string, from?: string) => {
    let u; try { u = new URL(url) } catch { throw new BundleError(`${short(url)} is not an address`) }
    if (u.protocol !== 'https:' || !HOSTS.has(u.hostname)) throw new BundleError(`${short(url)} ${from ? `(from ${short(from)}) ` : ''}is not on a host that can be bundled (${[...HOSTS].join(', ')})`)
    return u
  }
  const cache = new Map<string, Promise<Fetched>>()
  const get = async (url: string): Promise<Fetched> => {
    // (the cast: has() said it is there)
    if (cache.has(url)) return cache.get(url) as Promise<Fetched>
    const p = (async () => {
      allowed(url)
      if (++fetches > MAX_FETCHES) throw new BundleError(`it names more than ${MAX_FETCHES} files, counting what its libraries import`)
      late()
      const ac = new AbortController(); const t = setTimeout(() => ac.abort(), Math.min(TIMEOUT_MS, Math.max(1, DEADLINE_MS - (Date.now() - t0))))
      try {
        // every hop is checked before it is followed: https, one of the hosts, a public address; a few hops at most
        let cur = url, r: Response
        for (let hop = 0; ; hop++) {
          const u = allowed(cur, hop ? url : '')
          if (checkAddresses) await publicAddresses(u.hostname)
          r = await fetchImpl(cur, { signal: ac.signal, redirect: 'manual', headers: { accept: '*/*', 'user-agent': 'skyspell-bundler' } })
          const loc = r.status >= 300 && r.status < 400 && r.headers.get('location')
          if (!loc) break
          if (hop >= MAX_HOPS) throw new BundleError(`${short(url)} redirects more than ${MAX_HOPS} times`)
          try { cur = new URL(loc, cur).href } catch { throw new BundleError(`${short(url)} redirects to something that is not an address`) }
        }
        if (r.url) { const f = new URL(r.url); if (f.protocol !== 'https:' || !HOSTS.has(f.hostname)) throw new BundleError(`${short(url)} redirects to ${short(r.url)}, which is not on a host that can be bundled`) }
        if (!r.ok) throw new BundleError(`${short(url)} answered ${r.status}`)
        const len = Number(r.headers.get('content-length') || 0)
        if (len > MAX_ASSET) throw new BundleError(`${short(url)} is ${kb(len)}, over the ${kb(MAX_ASSET)} a file can be`)
        // read as it comes, and stop at the cap (what is counted is what the body is after it is decoded): a body is never read whole first
        const parts: Buffer[] = []; let n = 0
        const reader = r.body && typeof r.body.getReader === 'function' ? r.body.getReader() : null
        if (reader) {
          for (;;) {
            const { done, value } = await reader.read()
            if (done) break
            n += value.length
            if (n > MAX_ASSET) { await reader.cancel().catch(() => {}); throw new BundleError(`${short(url)} is over the ${kb(MAX_ASSET)} a file can be`) }
            parts.push(Buffer.from(value))
          }
        } else { const b = Buffer.from(await r.arrayBuffer()); n = b.length; parts.push(b) }
        const bytes = Buffer.concat(parts)
        if (bytes.length > MAX_ASSET) throw new BundleError(`${short(url)} is ${kb(bytes.length)}, over the ${kb(MAX_ASSET)} a file can be`)
        total += bytes.length
        if (total > MAX_ASSET_TOTAL) throw new BundleError(`what it names comes to more than ${kb(MAX_ASSET_TOTAL)} (at ${short(url)})`)
        return { bytes, type: String(r.headers.get('content-type') || '').split(';')[0].trim().toLowerCase(), final: r.url || url }
      } catch (e) {
        if (e instanceof BundleError) throw e
        // (the cast: what a failed fetch throws is an Error)
        throw new BundleError(`${short(url)} could not be fetched (${(e as Error).name === 'AbortError' ? 'no answer in time' : (e as Error).message})`)
      } finally { clearTimeout(t) }
    })()
    cache.set(url, p)
    return p
  }
  const typeOf = (res: Fetched, url: string) => {
    const ext = path.extname(new URL(url).pathname).slice(1).toLowerCase()
    let t = res.type
    if (!t || t === 'application/octet-stream' || t === 'text/plain') t = EXT_TYPE[ext] || t
    if (t === 'text/javascript' || t === 'application/x-javascript') t = 'application/javascript'
    if (t === 'image/jpg') t = 'image/jpeg'
    if (t === 'font/sfnt') t = ext === 'otf' ? 'font/otf' : 'font/ttf'
    if (!ASSET_TYPES.has(t)) throw new BundleError(`${short(url)} is ${t || 'of no known type'}, which cannot be kept with a page`)
    return t
  }

  const assets = new Map<string, { type: string, bytes: Buffer }>()   // name -> { type, bytes }
  const put = (type: string, bytes: Buffer, name?: string) => {
    name = name || `${sha(bytes).slice(0, 20)}.${TYPE_EXT[type] || 'bin'}`
    if (!assets.has(name)) assets.set(name, { type, bytes })
    return name
  }
  const map = new Map<string, string>()      // address -> name
  const modules: string[] = []         // addresses to be bundled as modules

  // a stylesheet: what it loads is kept beside it and the addresses made relative to it (they are served from one place)
  const css = async (url: string, text: string, depth: number): Promise<string> => {
    if (depth > 3) throw new BundleError(`${short(url)}: stylesheets import each other more than three deep`)
    const refs = [...text.matchAll(/url\(\s*(["']?)([^"')\s]+)\1\s*\)|@import\s+(["'])([^"']+)\3/g)]
    const out: string[] = []; let last = 0
    for (const m of refs) {
      const ref = m[2] ?? m[4]
      out.push(text.slice(last, m.index)); last = m.index + m[0].length
      if (/^(data:|#)/i.test(ref)) { out.push(m[0]); continue }
      let abs; try { abs = new URL(ref, url).href } catch { throw new BundleError(`${short(url)} names ${short(ref)}, which is not an address`) }
      const res = await get(abs)
      const type = typeOf(res, abs)
      let name
      if (type === 'text/css') name = put(type, Buffer.from(await css(abs, res.bytes.toString('utf8'), depth + 1)))
      else name = put(type, res.bytes)
      out.push(m[0].replace(ref, `./${name}`))
    }
    out.push(text.slice(last))
    return out.join('')
  }

  for (const u of found) {
    const pu = new URL(u)
    if (CDNS.has(pu.hostname) && !PIN.test(pu.pathname) && !/^\/v\d+\//.test(pu.pathname)) throw new BundleError(`${short(u)} is not pinned to a version: name one, as in pkg@1.2.3`)
    const res = await get(u)
    const type = typeOf(res, u)
    if (type === 'application/javascript') {
      if (classic.has(u)) map.set(u, put(type, res.bytes))
      else modules.push(u)
    } else if (type === 'text/css') map.set(u, put(type, Buffer.from(await css(u, res.bytes.toString('utf8'), 0))))
    else map.set(u, put(type, res.bytes))
  }

  if (modules.length) {
    const entries = Object.fromEntries(modules.map((u, i) => [`m${i}`, u]))
    const files = await sandbox(entries, async url => { late(); const r = await get(url); return { type: r.type, bytes: r.bytes } }, t0)
    const marks = localMarkers()
    for (const f of files) {
      const type = f.name.endsWith('.css') ? 'text/css' : f.name.endsWith('.js') ? 'application/javascript' : EXT_TYPE[path.extname(f.name).slice(1)]
      if (!type) throw new BundleError(`a library carries ${f.name}, which cannot be kept with a page`)
      const text = f.bytes.toString('latin1')
      const hit = marks.find(m => text.includes(m))
      if (hit) throw new BundleError(`what a library bundles to holds text from this machine (${JSON.stringify(hit.slice(0, 30))}); nothing was kept`)
      put(type, f.bytes, f.name)
    }
    modules.forEach((u, i) => map.set(u, `m${i}.js`))
  }

  if (assets.size > MAX_ASSETS) throw new BundleError(`it comes to ${assets.size} files; at most ${MAX_ASSETS} can be kept with a page`)
  let sum = 0
  for (const [name, a] of assets) { sum += a.bytes.length; if (a.bytes.length > MAX_ASSET) throw new BundleError(`${name} is ${kb(a.bytes.length)}, over the ${kb(MAX_ASSET)} a file can be`) }
  if (sum > MAX_ASSET_TOTAL) throw new BundleError(`the files come to ${kb(sum)}, over the ${kb(MAX_ASSET_TOTAL)} a page can keep`)
  const out = texts.map(t => t.replace(URL_RE, m => { const u = trim(m); return `${prefix}${map.get(u)}${m.slice(u.length)}` }))
  return { texts: out, assets: [...assets].map(([name, a]) => ({ name, type: a.type, bytes: a.bytes })), bytes: sum }
}

// ---- the sandbox esbuild runs in ----
const NODE_ROOT = (() => { const f = fs.realpathSync(process.execPath); return f.startsWith('/opt/') ? path.dirname(path.dirname(f)) : f })()
// text that is only found in a file of this machine: a path of the tool's own, the home folder, a passwd line, a private key
export function localMarkers() {
  return [...new Set([ROOT, os.homedir(), os.tmpdir() + '/skyspell-', '/etc/passwd', 'root:x:0:0', 'BEGIN PRIVATE KEY', 'BEGIN OPENSSH PRIVATE KEY'].filter(x => x && x.length > 4))]
}
// usable means the real thing works here: the same arguments the build gets, running node on a one-line script (a machine that
// lets bwrap start but not mount what the build needs, or run node from where it lives, is not one that can bundle)
let _usable: boolean | undefined
export const sandboxAvailable = () => {
  if (_usable !== undefined) return _usable
  try {
    if (process.env.SKYSPELL_NO_BWRAP || !fs.existsSync('/usr/bin/bwrap')) return (_usable = false)   // (the variable lets a test run as on a machine without bubblewrap)
    const work = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-bundle-probe-'))
    try {
      fs.writeFileSync(path.join(work, 'probe.mjs'), 'import { transform } from "/app/node_modules/esbuild/lib/main.js"; const r = await transform("let a = 1", { minify: true }); console.log("skyspell-sandbox-ok " + r.code.trim()); process.exit(0)')
      const argv = sandboxArgv(work, { script: '/work/probe.mjs' })
      const env = argv[0] === 'systemd-run' ? Object.fromEntries(['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'PATH'].filter(k => process.env[k]).map(k => [k, process.env[k]])) : { PATH: '/usr/bin:/bin' }
      const r = spawnSync(argv[0], argv.slice(1), { env, encoding: 'utf8', timeout: 20000 })
      _usable = r.status === 0 && /skyspell-sandbox-ok/.test(r.stdout || '')
      if (!_usable) console.error('# bundling sandbox not usable here:', r.status, r.signal || '', String(r.stderr || r.error || '').slice(-400).replace(/\n/g, ' | '))
      return _usable
    } finally { fs.rmSync(work, { recursive: true, force: true }) }
  } catch { return (_usable = false) }
}
const hasSystemd = (() => { let ok; return () => (ok ??= (() => { try { return spawnSync('systemd-run', ['--user', '--scope', '--quiet', '-p', 'MemoryMax=64M', 'true']).status === 0 } catch { return false } })()) })()

// What the child needs from node_modules is esbuild and its native binary (@esbuild/<platform>, a sibling package). They are found with
// Node's own resolution from this file, not as <this folder>/node_modules: installed as a dependency (npx, a global install) the
// package's dependencies sit in a folder above it, and the sandbox must not start looking for a folder that does not exist.
// Only those packages are bound, not the whole folder they are found in.
export function esbuildBinds() {
  const dir = path.dirname(path.dirname(fs.realpathSync(createRequire(import.meta.url).resolve('esbuild/package.json'))))   // the node_modules that holds esbuild
  const binds = ['--ro-bind', path.join(dir, 'esbuild'), '/app/node_modules/esbuild']
  const native = path.join(dir, '@esbuild')
  if (fs.existsSync(native)) for (const n of fs.readdirSync(native)) binds.push('--ro-bind', fs.realpathSync(path.join(native, n)), `/app/node_modules/@esbuild/${n}`)
  return binds
}

// argv for the sandbox: no network, no environment, the system's programs, node, and this package's node_modules read-only,
// and `work` (empty) as /work, the only thing it can write. A memory cap and a time limit where systemd can give them.
export function sandboxArgv(work: string, { memory = '1G', script = `/app/bundle-child${SELF_EXT}`, unit = '' }: { memory?: string, script?: string, unit?: string } = {}) {
  const bwrap = ['/usr/bin/bwrap', '--unshare-all', '--die-with-parent', '--new-session', '--clearenv', '--setenv', 'PATH', '/usr/local/bin:/usr/bin:/bin', '--setenv', 'HOME', '/work',
    '--ro-bind', '/usr', '/usr', ...rootDirs(), '--ro-bind', NODE_ROOT, NODE_ROOT,
    '--proc', '/proc', '--dev', '/dev', '--tmpfs', '/tmp',
    ...esbuildBinds(), '--ro-bind', path.join(HERE, `bundle-child${SELF_EXT}`), `/app/bundle-child${SELF_EXT}`, '--ro-bind', path.join(HERE, `bundle-scan${SELF_EXT}`), `/app/bundle-scan${SELF_EXT}`,
    '--ro-bind', path.join(ROOT, 'package.json'), '/app/package.json', '--bind', work, '/work', '--chdir', '/work',
    '--', fs.realpathSync(process.execPath), '--max-old-space-size=512', script]
  return hasSystemd() ? ['systemd-run', '--user', '--quiet', '--collect', '--pipe', ...(unit ? ['--unit', unit] : []), '-p', `MemoryMax=${memory}`, '-p', 'MemorySwapMax=0', '-p', `RuntimeMaxSec=${Math.ceil(DEADLINE_MS / 1000)}`, '-p', 'KillMode=control-group', '--', ...bwrap] : bwrap
}

async function defaultSandbox(entries: Record<string, string>, getFile: (url: string) => Promise<{ type: string, bytes: Buffer }>, t0: number): Promise<BuiltFile[]> {
  if (!sandboxAvailable()) throw new BundleError(process.platform === 'linux' ? 'libraries cannot be bundled here: it needs bubblewrap (the same the background team uses), and it is not usable' : `sharing an app that loads online libraries works on Linux only for now (this is ${process.platform === 'darwin' ? 'macOS' : process.platform}); you can still download the app as a file`)
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-bundle-'))
  const unit = `skyspell-bundle-${process.pid}-${Date.now().toString(36)}`
  const argv = sandboxArgv(work, { unit })
  // (what systemd-run needs to reach the user's manager, and nothing else: the sandbox itself starts with no environment)
  const env = argv[0] === 'systemd-run' ? Object.fromEntries(['XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'PATH'].filter(k => process.env[k]).map(k => [k, process.env[k]])) : { PATH: '/usr/bin:/bin' }
  const child = spawn(argv[0], argv.slice(1), { stdio: ['pipe', 'pipe', 'pipe'], env })
  child.stdin.on('error', () => {})
  // killing the launcher leaves the sandbox running until its time limit: the unit is stopped too
  const killAll = () => { try { child.kill('SIGKILL') } catch {} if (argv[0] === 'systemd-run') { try { spawnSync('systemctl', ['--user', 'kill', '--signal=SIGKILL', `${unit}.service`], { timeout: 5000 }) } catch {} } }
  let err = ''
  child.stderr.on('data', d => { err += d; if (err.length > 4000) err = err.slice(-4000) })
  try {
    return await new Promise<BuiltFile[]>((resolve, reject) => {
      const timer = setTimeout(() => { killAll(); reject(new BundleError(`bundling took more than ${DEADLINE_MS / 1000} seconds`)) }, Math.max(1000, DEADLINE_MS - (Date.now() - t0)))
      let buf = ''
      const fail = (e: Error) => { clearTimeout(timer); killAll(); reject(e instanceof BundleError ? e : new BundleError(String(e.message || e))) }
      child.on('error', fail)
      child.stdout.setEncoding('utf8')
      child.on('close', code => { clearTimeout(timer); reject(new BundleError(buf.trim() ? `the bundler's answer was cut off (${buf.length} characters of a message that did not end)` : `the bundler stopped (${code})${err ? `: ${(err.trim().split('\n').pop() as string).slice(0, 200)}` : ''}`)) })
      child.stdout.on('data', async d => {
        buf += d
        if (buf.length > 64 * 1024 * 1024) return fail(new BundleError('the bundler said too much'))
        let k
        while ((k = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, k); buf = buf.slice(k + 1)
          let m: ChildMessage; try { m = JSON.parse(line) } catch { return fail(new BundleError('the bundler said something that is not a message')) }
          if (m.type === 'get') {
            let reply: FileReply
            try { const r = await getFile(String(m.url)); reply = { type: 'file', id: m.id, ok: true, ctype: r.type, b64: r.bytes.toString('base64') } } catch (e) { reply = { type: 'file', id: m.id, ok: false, error: (e as Error).message } }
            // (a reply is written when the child can take it: a child that asks for the same big file again and again waits its turn here)
            if (!child.stdin.write(JSON.stringify(reply) + '\n')) await new Promise(res => { child.stdin.once('drain', res); child.stdin.once('close', res) })
          } else if (m.type === 'error') return fail(new BundleError(m.message))
          else if (m.type === 'done') {
            clearTimeout(timer)
            const files = (m.files || []).map(f => ({ name: String(f.name), bytes: Buffer.from(f.b64, 'base64') }))
            if (!files.length || files.some(f => !/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(f.name))) return fail(new BundleError('the bundler gave files that cannot be kept'))
            child.removeAllListeners('close'); killAll()
            return resolve(files)
          }
        }
      })
      child.stdin.write(JSON.stringify({ type: 'build', entries }) + '\n')
    })
  } finally { killAll(); fs.rmSync(work, { recursive: true, force: true }) }
}

// no address this name resolves to may be on this machine or the network around it
export async function publicAddresses(host: string) {
  const list = await dns.promises.lookup(host, { all: true })
  for (const { address } of list) if (!isPublic(address)) throw new BundleError(`${host} resolves to ${address}, which is not a public address`)
}
export function isPublic(ip: string): boolean {
  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number)
    return !(a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 192 && b === 0) || (a === 198 && (b === 18 || b === 19)) || a >= 224)
  }
  if (net.isIPv6(ip)) {
    const x = ip.toLowerCase()
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(x)
    if (mapped) return isPublic(mapped[1])
    // an IPv4 address carried inside an IPv6 one, in any spelling (::ffff:7f00:1, ::127.0.0.1, NAT64 64:ff9b::, 6to4 2002::):
    // judged as that IPv4 address
    const g = groups6(x)
    if (!g) return false
    const v4 = (hi: number, lo: number) => `${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}`
    if (g.slice(0, 5).every(n => n === 0) && (g[5] === 0xffff || (g[5] === 0 && (g[6] !== 0 || g[7] > 1)))) return isPublic(v4(g[6], g[7]))
    if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every(n => n === 0)) return isPublic(v4(g[6], g[7]))
    if (g[0] === 0x2002) return isPublic(v4(g[1], g[2]))
    return !(x === '::' || x === '::1' || x.startsWith('fc') || x.startsWith('fd') || /^fe[89ab]/.test(x) || x.startsWith('ff') || x.startsWith('2001:db8'))
  }
  return false
}
// an IPv6 address as its eight 16-bit groups (a dotted IPv4 tail becomes the last two), or null
function groups6(x: string): number[] | null {
  let s = x.replace(/%.*$/, '')
  const tail = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s)
  if (tail) { const [a, b, c, d] = tail.slice(1).map(Number); s = s.slice(0, tail.index) + `${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}` }
  const [head, rest] = s.split('::')
  const h = head ? head.split(':') : [], r = rest != null && rest !== '' ? rest.split(':') : []
  const fill = s.includes('::') ? 8 - h.length - r.length : 0
  const all = [...h, ...Array(Math.max(0, fill)).fill('0'), ...r]
  if (all.length !== 8 || all.some(p => !/^[0-9a-f]{1,4}$/.test(p))) return null
  return all.map(p => parseInt(p, 16))
}
