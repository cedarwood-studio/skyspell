// The command line's start: arguments, the config file and the per-user folders, the preflight, the launch link or the
// login gate, the server on a free port, and the start-up lines. bin/skyspell-app.mjs calls it (through server.ts, which
// re-exports it and calls it when run directly).
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { NAME } from '../config/name.ts'
import { userDirs } from '../config/paths.ts'
import { remember } from '../config/secrets.ts'
import { LaunchAuth } from './localauth.ts'
import { listenFree, listenProblem, openBrowser, parseArgs } from './launch.ts'
import { preflight, applyPreflight, keyReport } from './preflight.ts'
import { claimStateDir } from '../store/state-lock.ts'
import { loadConfig } from './load-config.ts'
import { hasKey } from './keys.ts'
import { describeStart } from './gate.ts'
import { log } from './log.ts'
import { makeServer } from './server.ts'
import type { LaunchSessions, LoadedConfig } from '../config/types.ts'
import type { ListenError } from './launch.ts'

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')   // the package's own folder (this file is in src/server/)

// The command: `npx skyspell-app`, `npm start`. Returns the server once it is listening (tests use it); exits the process
// with a sentence on a mistake. Writes only to the per-user config and state folders.
export async function main(argv = process.argv.slice(2), env = process.env) {
  const p = parseArgs(argv, env)
  const fail: (text: string, code?: number) => never = (text, code = 1) => { console.error(text); process.exit(code) }
  if (p.exit != null) { (p.exit ? console.error : console.log)(p.out.trimEnd()); process.exit(p.exit) }
  const o = p.opts
  const dirs = userDirs({ env })
  if (env.SKYSPELL_CONFIG_DIR) dirs.config = path.resolve(env.SKYSPELL_CONFIG_DIR)
  if (process.platform === 'win32') console.error('Skyspell is not supported on Windows yet. On Windows, use WSL (Windows Subsystem for Linux) and run it there; it may not work here.')
  // the config: --config, SKYSPELL_CONFIG, else config.json in the package's own folder (the clone's root, as before), else config.json in the config folder, else none
  const beside = path.join(HERE, 'config.json'), inDir = path.join(dirs.config, 'config.json')
  const asked = o.config || env.SKYSPELL_CONFIG
  const file = asked ? path.resolve(asked) : fs.existsSync(beside) ? beside : fs.existsSync(inDir) ? inDir : null
  // (the cast: a file that was asked for has a path)
  if (asked && !fs.existsSync(file as string)) fail(`${NAME}: the config file ${file} does not exist.`)
  let cfg: LoadedConfig
  // (the casts here: what loadConfig, makeServer and listen throw is an Error)
  try { cfg = loadConfig(file, { dirs, env,  }) } catch (e) { fail(`${NAME}: ${(e as Error).message}`) }
  if (o.port != null) cfg.listen.port = o.port
  for (const w of cfg.warnings || []) console.error(`${NAME}: ${w}`)
  if (process.platform !== 'win32' && file) { try { if (fs.statSync(file).mode & 0o044 && cfg.keys && Object.keys(cfg.keys).length) console.error(`${NAME}: ${file} holds keys and other accounts can read it. Run: chmod 600 "${file}"`) } catch { /* unreadable: loadConfig said so */ } }
  const report = preflight(cfg)
  if (report.fatal) fail(report.fatal)
  if (o.preflight) {
    console.log(report.lines.join('\n'))
    console.log(describeStart(cfg).summary)
    process.exit(0)
  }
  applyPreflight(cfg, report)
  const local = !cfg.require_identity
  if (local) {
    const fixed = String(env.SKYSPELL_TOKEN || '')
    if (fixed && fixed.length < 16) fail(`${NAME}: SKYSPELL_TOKEN must be at least 16 characters.`)
    cfg.auth = new LaunchAuth(fixed ? { token: fixed, fixed: true } : {})
  }
  let server: ReturnType<typeof makeServer>
  try { server = makeServer(cfg) } catch (e) { fail(`${NAME}: ${(e as Error).message}`) }
  let port: number
  try { port = await listenFree(server, cfg.listen.host, cfg.listen.port, o.port != null || !!env.SKYSPELL_PORT) } catch (e) { fail(`${NAME}: ${listenProblem(e as ListenError)}`) }
  server.on('error', (e: Error) => log(`server error: ${e.message}`))
  // one Skyspell per state folder: a second one is told, and goes on (store/state-lock.ts)
  const lock = claimStateDir(cfg.state_dir)
  if (lock.other) console.error(`${NAME}: another Skyspell is using this state folder; its spending and apps are not shared with this one.`)
  process.on('exit', () => lock.release())
  for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => { server.shutdown(); setTimeout(() => process.exit(0), 2500) })
  const start = describeStart(cfg)
  if (local) {
    // (the casts: a local run set cfg.auth above)
    (cfg.auth as LaunchSessions).setPort(port); remember((cfg.auth as LaunchSessions).token)
    const link = `http://localhost:${port}/?t=${(cfg.auth as LaunchSessions).token}`
    const opened = o.open && openBrowser(link)
    // one line: where it is, and what to do if the browser does not open; then what it found
    console.log(`${NAME} is running: ${link}${opened ? ' (opening your browser; if it does not open, paste this link into one)' : ' (paste this link into your browser)'}`)
    console.log(start.summary)
    if ((cfg.auth as LaunchSessions).fixed) console.error(`${NAME}: SKYSPELL_TOKEN is set. That link works every time, for anyone who has it, and it spends your keys. A fixed token on the open internet is weak; keep this behind a private network or a proxy that signs people in. A real login is planned.`)
  } else {
    log(`${NAME} on http://${cfg.listen.host}:${port}/ (${cfg.code_target}, instant ${cfg.code_tiers.instant.model}, builder ${cfg.code_tiers.builder.model}; voices ${(Object.values(cfg.voices) as any[]).filter(hasKey).map(v => v.model).join(', ') || 'none'})`)
    log(`login gate on: the ${cfg.identity_header} header must name one of ${cfg.allowed_logins.length || 'any'} login(s); keep this port reachable only through the proxy that sets it`)
    for (const l of report.lines) log(l)
    for (const k of keyReport(cfg, hasKey)) log(`missing key: ${k}`)
  }
  return server
}
