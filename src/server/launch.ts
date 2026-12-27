// Starting from a terminal: the command line, a free port, the browser, and the single line a person (or a service
// manager) reads. Nothing here writes anywhere.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { KEY_ENVS } from '../config/settings.ts'
import type { Server } from 'node:http'
import type { AddressInfo } from 'node:net'

// a failure to listen, with the port it was on
export type ListenError = NodeJS.ErrnoException & { port?: number }

// The command that starts this copy: `npx skyspell-app` when it sits inside a node_modules folder (npx and a global install
// put it there), `npm start` for a clone or any other folder.
export function startCommand(here = path.dirname(fileURLToPath(import.meta.url))) {
  return here.split(path.sep).includes('node_modules') ? 'npx skyspell-app' : 'npm start'
}

export const VERSION = createRequire(import.meta.url)('../../package.json').version

const HELP = `Skyspell: talk to a small web app and watch it change. Start it with: ${startCommand()}

  skyspell-app [options]

  --port <n>          the port to listen on (default 8793; with none given, the next free one is used)
  --no-open           do not open the browser; the address is printed
  --config <file>     a config file (also SKYSPELL_CONFIG; default: config.json beside the program, else in the config folder)
  --preflight         print what this computer can run and which keys were found, then exit
  --version, -v       print the version
  --help, -h          this text

Keys come from the environment (GEMINI_API_KEY, GOOGLE_API_KEY, OPENROUTER_API_KEY, OPENAI_API_KEY) or the config file.
The thinking tool and the background team run built in on one of those keys, with web search through its provider;
--preflight says which model and search each uses. SKYSPELL_THINK__ENABLED=false and SKYSPELL_TEAM__ENABLED=false turn them off.
Every setting and its environment name: docs/run-it.md. SKYSPELL_CONFIG_DIR and SKYSPELL_STATE_DIR move the folders.
`

// -> { opts } or { exit: <code>, out: <text> } (a request for text, or a mistake)
export function parseArgs(argv: string[], env = process.env) {
  const o: { open: boolean, port: number | null, config: string | null, preflight: boolean } = { open: !env.SKYSPELL_NO_OPEN, port: null, config: null, preflight: false }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const val = () => { const v = argv[++i]; if (v == null || v.startsWith('--')) throw new Error(`${a} needs a value.`); return v }
    try {
      if (a === '--help' || a === '-h') return { exit: 0, out: HELP }
      else if (a === '--version' || a === '-v') return { exit: 0, out: VERSION + '\n' }
      else if (a === '--no-open') o.open = false
      else if (a === '--preflight') o.preflight = true
      else if (a === '--port') { const n = Number(val()); if (!Number.isInteger(n) || n < 0 || n > 65535) throw new Error('--port needs a number from 0 to 65535.'); o.port = n }
      else if (a === '--config') o.config = val()
      else throw new Error(`Unknown option ${a}. Try --help.`)
    // (the cast: every throw above is an Error)
    } catch (e) { return { exit: 2, out: `skyspell-app: ${(e as Error).message}\n` } }
  }
  return { opts: o }
}

// Listens on `port`; when it is taken and `strict` is off, on the next free one (then any). Resolves with the port.
export function listenFree(server: Server, host: string, port: number, strict: boolean) {
  const tries = strict ? [port] : [...Array.from({ length: 20 }, (_, i) => port + i), 0]
  return new Promise<number>((resolve, reject) => {
    let i = 0
    const next = () => {
      const p = tries[i++]
      const onError = (e: ListenError) => {
        server.off('listening', onListen)
        if (e.code === 'EADDRINUSE' && i < tries.length) return next()
        reject(Object.assign(e, { port: p }))
      }
      // (the cast: a server listening on a port has an address with a port)
      const onListen = () => { server.off('error', onError); resolve((server.address() as AddressInfo).port) }
      server.once('error', onError); server.once('listening', onListen)
      server.listen(p, host)
    }
    next()
  })
}
// one sentence for a port that could not be used
export const listenProblem = (e: ListenError) => (e.code === 'EADDRINUSE' ? `Port ${e.port} is already in use. Close the other program, or start with --port <another number>.`
  : e.code === 'EACCES' ? `This computer does not allow listening on port ${e.port}. Start with --port 8793 (or another number above 1024).`
  : `Could not start listening on port ${e.port}: ${e.message}`)

// The default browser, if there is one to open (a machine with no screen or no browser just prints the address). A browser
// started here would keep this process's environment for as long as it runs, so the keys and the fixed token are left out of it.
const KEYLESS = new Set([...Object.values(KEY_ENVS).flat(), 'SKYSPELL_TOKEN'])
export const browserEnv = (env = process.env) => Object.fromEntries(Object.entries(env).filter(([k]) => !KEYLESS.has(k) && !/_API_KEY$/.test(k)))
export function openBrowser(url: string, { platform = process.platform, env = process.env, run = spawn }: any = {}) {
  if (platform === 'linux' && !env.DISPLAY && !env.WAYLAND_DISPLAY) return false
  const [cmd, args] = platform === 'darwin' ? ['open', [url]] : platform === 'win32' ? ['rundll32', ['url.dll,FileProtocolHandler', url]] : ['xdg-open', [url]]
  try {
    const p = run(cmd, args, { stdio: 'ignore', detached: true, env: browserEnv(env) })
    p.on?.('error', () => {})
    p.unref?.()
    return true
  } catch { return false }
}
