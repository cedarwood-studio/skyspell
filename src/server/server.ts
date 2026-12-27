#!/usr/bin/env node
// Skyspell server: serves the tool page and the sandboxed app frame, runs the edit pipelines, holds the live
// session (a voice model, or the replay driver) and connects it to the pipelines through the hub (live/hub.ts).
// Keys are read at run time (api_key_cmd or api_key_env), kept in memory, never logged or sent to the page.
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { WebSocketServer, WebSocket } from 'ws'
import type { Duplex } from 'node:stream'
import { Hub, classify, EDIT_NAMES, normalize } from '../live/hub.ts'
import type { Call, CallArgs, ExecCall, ExecResult, HubEvent, Result, ResultDetail } from '../live/hub.ts'
import { TargetSession, Stubs } from '../pipeline/edit-session.ts'
import { PICTURES_REQUEST } from '../pipeline/lookup.ts'
import { MAX_BYTES as IMAGE_MAX_BYTES } from '../pipeline/image.ts'
import { MAX_BYTES as FILE_MAX_BYTES } from '../pipeline/files.ts'
import { ReplayDriver } from '../live/scenario-driver.ts'
import { SessionLog, listSessions } from '../store/transcript.ts'
import { SavedApps } from '../store/saved.ts'
import { ConventionsStore } from './conventions-store.ts'
import { conventions as userConventions, conventionsLine, checkUserLocale } from '../locale.ts'
import { Shares } from '../share/share.ts'
import { replayCsp } from '../../worker/replay-page.mjs'
import { resumeContext, defang } from '../live/resume.ts'
import { Activity } from '../pipeline/activity.ts'
import { createRouting } from '../pipeline/router-run.ts'
import type { PageMessage, ServerMessage } from '../protocol.ts'
import type { LoadedConfig } from '../config/types.ts'
import { Team } from '../agents/team.ts'
import { Thinker, thinkCallRecord, thinkResultRecord } from '../agents/think.ts'
import type { ThinkPort } from '../agents/think.ts'
import { BuiltinThinker, NoThinker } from '../agents/builtin-think.ts'
import type { ResearchDeps } from '../agents/research.ts'
import { findKey } from '../config/settings.ts'
import { planHelpers, staticCheck, applyEditText } from './helpers.ts'
import { BuiltinTeam } from '../agents/builtin-team.ts'
import { transcriptSummary } from '../pipeline/picture.ts'
import { NAME } from '../config/name.ts'
import { readKey, hasKey } from './keys.ts'
import { Spend } from './spend.ts'
import { log } from './log.ts'
import { main } from './main.ts'
import { postImage, postDemo, postFile } from './uploads.ts'
import { getPicture } from './picture-fetch.ts'
import { createAttachments } from './attachments.ts'
import { createAppRecord } from './app-record.ts'
import { createDemoRun } from './demo-run.ts'
import { createTextSession } from './text-session.ts'
import { createDrivers } from './drivers.ts'
import type { Conn } from './connection.ts'
import { createTools, LADDER_VIA } from './tools.ts'
import { createFrameRelays } from './frame-messages.ts'
import { createShareMessages } from './share-messages.ts'
import { createPageReports } from './page-reports.ts'
import { dispatch } from './message-table.ts'
import { frameDoc, framesVersion } from './frame.ts'
import { gate, describeStart, noSessionPage, FRAME_CSP, headers, LOOPBACK_HOST } from './gate.ts'
import { redact } from '../config/secrets.ts'
import { VERSION } from './launch.ts'
import { clock } from '../clock.ts'
import { streamChat, costOf, hooks as modelHooks, ESTIMATE_PRICE } from '../pipeline/models.ts'
import { TARGETS } from '../targets/index.ts'

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')   // the package's own folder (this file is in src/server/)
const PUBLIC = path.join(HERE, 'public')
const SCENARIOS = path.join(HERE, 'scenarios')
export { TARGETS }


// a build call as the router takes it (pipeline/router-run.ts)
type BuildCall = Parameters<ReturnType<typeof createRouting>['build']>[0]
// a result's detail when it was built in a round
type InRound = { round: NonNullable<ResultDetail['round']> }

// ---------- config ----------
export { readKey } from './keys.ts'
export { loadConfig, keyWarnings } from './load-config.ts'

export { Spend } from './spend.ts'
export { main } from './main.ts'

// ---------- HTTP ----------
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.png': 'image/png', '.json': 'application/json', '.webmanifest': 'application/manifest+json' }
export { gate, describeStart, noSessionPage, pageCsp, FRAME_CSP } from './gate.ts'

const stampNow = () => new Date().toISOString().replace(/[:.]/g, '-')
const scenarioNames = () => { try { return fs.readdirSync(SCENARIOS).filter(f => /^[a-z0-9-]+\.json$/.test(f)).map(f => f.slice(0, -5)).sort() } catch { return [] } }

// opts.bundleFetch: what fetches the files an app names when it is shared (tests answer for the CDN hosts; otherwise fetch)
export function makeServer(cfg: LoadedConfig, opts: any = {}) {
  fs.mkdirSync(path.join(cfg.state_dir, 'approvals'), { recursive: true, mode: 0o700 })
  const sessionsDir = path.join(cfg.state_dir, 'sessions')
  const spend = new Spend(cfg)
  const conns = new Set<Conn>()
  const byId = new Map<string, Conn>()   // a page connection by its id: what an upload names
  // a page connection by its resume token: a page whose socket dropped (a phone browser drops it when the tab goes to
  // the background, for example to pick a photo) comes back with it and finds its app, its Undo and its background job
  const byResume = new Map<string, Conn>()
  const saved = new SavedApps(cfg.state_dir, TARGETS)   // earlier apps, to load back (store/saved.ts)
  const prefs = new ConventionsStore(cfg.state_dir)     // units and clock the user asked for (server/conventions-store.ts)
  const savedDir = saved.dir
  const shares = new Shares(cfg)   // apps the owner shared by link (share/share.ts)
  // which backend each helper runs on, and whose search (server/helpers.ts). A helper with none is turned off here, as the
  // preflight does, so the voice model is not offered a tool that cannot run (live/hub.ts toolsFor). opts.helpers: a
  // test's stand-ins (the model's stream, the search provider's fetch, read_page's lookup and connection).
  const plan = planHelpers(cfg, name => !!findKey(name).value)
  for (const name of ['think', 'team'] as const) {
    cfg[name] = { ...(cfg[name] || {}), enabled: plan[name].on }
    if (!plan[name].on) cfg.off = { ...(cfg.off || {}), [name]: cfg.off?.[name] || plan[name].why }
  }
  const helperStubs = opts.helpers || {}
  const research = (): ResearchDeps => ({ search: plan.search ? { provider: plan.search.provider, key: readKey(cfg, { api_key_env: plan.search.key_env }), model: plan.search.model, usd_per_search: plan.search.usd_per_search } : null,
    fetch: helperStubs.fetch, lookup: helperStubs.lookup, get: helperStubs.get })
  // short names for them, generated from each app's source by one cheap call on the instant tier, in turn, in the
  // background: at start, when the list is read, when a session ends, after Approve. A name set by hand is kept.
  let naming: Promise<void> | null = null, namingStopped = false
  const askName = async (system: string, user: string) => {
    const P = { ...cfg.code_tiers.instant, max_tokens: 30, temperature: 0.2 }
    const refused = spend.check(P.provider, 0.001)
    if (refused) throw new Error(refused)
    const key = readKey(cfg, P)
    if (!key) throw new Error('no key')
    let text = ''
    const r = await streamChat(P, key, [{ role: 'system', content: system }, { role: 'user', content: user }], c => { text += c }, undefined, true)
    spend.add(P.provider, costOf(cfg, r.usage, P), `app names (${P.model})`)
    return text
  }
  const nameApps = () => {
    if (naming || cfg.name_apps === false) return
    naming = saved.nameAll(askName, { isStopped: () => namingStopped })
      .then(n => { if (n) log(`named ${n} earlier app(s)`) }, e => log(`naming apps failed: ${e.message}`))
      .finally(() => { naming = null })
  }
  setTimeout(nameApps, 5000).unref?.()
  // warm up off the request path: read the builder's key and ask the budget for the first batch
  setTimeout(() => { readKey(cfg, cfg.code_tiers.builder); spend.check(cfg.code_tiers.builder.provider, 0.01) }, 0)

  const server: any = http.createServer(async (req, res) => {
    const g = gate(cfg, req, { skipAuth: true })
    // (only the path is logged: the launch address carries a secret in its query)
    if (g.no) { log(`refused ${req.method} ${String(req.url).split('?')[0].slice(0, 60)}: ${g.no}${g.no === 'cross-origin' ? ` (${String(req.headers.origin).slice(0, 80)})` : ''}`); res.writeHead(403, { 'content-type': 'text/plain' }); return res.end('forbidden\n') }
    // (the cast: a request a server took has its address)
    const url = new URL(req.url as string, 'http://x')
    const json = (code: number, o: object) => { res.writeHead(code, headers(g.host, 'application/json')); res.end(JSON.stringify(o)) }
    try {
      // a small answer a service manager or a tray can ask without a session: nothing in it is private
      if (url.pathname === '/api/health' && (req.method === 'GET' || req.method === 'HEAD')) return json(200, { ok: true, name: NAME, version: VERSION })
      if (cfg.auth && !cfg.auth.ok(req)) {
        const sid = req.method === 'GET' && url.pathname === '/' ? cfg.auth.exchange(url.searchParams.get('t')) : null
        if (sid) {
          log('the launch link was opened; its secret is spent')
          res.writeHead(302, { location: url.searchParams.get('to') === 'setup' ? '/#setup' : '/', 'set-cookie': cfg.auth.setCookie(sid, !LOOPBACK_HOST.test(g.host)), 'cache-control': 'no-store', 'referrer-policy': 'no-referrer' })
          return res.end()
        }
        log(`refused ${req.method} ${url.pathname.slice(0, 60)}: no session`)
        if (req.method === 'GET' && /text\/html/.test(String(req.headers.accept || ''))) {
          res.writeHead(401, headers(g.host, TYPES['.html']))
          return res.end(noSessionPage(url.searchParams.has('t')))
        }
        return json(401, { error: 'no session' })
      }
      if (url.pathname === '/api/image' && req.method === 'POST') return postImage(ownConn(url, g), req, res, g, json)
      if (url.pathname === '/api/file' && req.method === 'POST') return postFile(ownConn(url, g), req, res, url, g, json)
      if (url.pathname === '/api/demo' && req.method === 'POST') return postDemo(ownConn(url, g), req, res, url, g, json)
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(405, { error: 'not allowed' })
      if (url.pathname === '/api/image') return getImage(res, url, g, json, req.method === 'HEAD')
      // (opts.pictureGet: a stand-in for the picture's host, for tests; server/picture-fetch.ts)
      if (url.pathname === '/api/picture') return getPicture(ownConn(url, g), res, url, json, req.method === 'HEAD', opts.pictureGet)
      if (url.pathname === '/api/replay-preview') return getReplayPreview(res, url, g, json, req.method === 'HEAD')
      if (url.pathname === '/api/status') {
        const keyed = (Object.values(cfg.voices) as any[]).filter(hasKey).map(v => v.provider)
        return json(200, { voice: cfg.voice.model, voice_default: keyed.includes(cfg.voice_default) ? cfg.voice_default : (keyed[0] || 'replay'),
          voices: (Object.values(cfg.voices) as any[]).filter(hasKey).map(v => ({ id: v.provider, label: v.label, model: v.model })),
          // every supported voice in a fixed order (Gemini Live first); one with no key is shown, disabled, with the variable that enables it
          voice_options: (Object.values(cfg.voices) as any[]).map(v => ({ id: v.provider, label: v.label, model: v.model, enabled: hasKey(v), env: v.api_key_env || null })),
          tiers: Object.fromEntries((Object.entries(cfg.code_tiers) as [string, any][]).map(([k, v]) => [k, v.model])), frame_v: framesVersion(),
          targets: Object.values(TARGETS).map(t => ({ id: t.name, label: t.label })), target_default: cfg.code_target,
          start: describeStart(cfg),
          spent_today: +spend.s.total.toFixed(4), daily_usd: cfg.daily_usd, ...(spend.s.estimated?.length ? { spent_estimated: spend.s.estimated, estimate_price: ESTIMATE_PRICE } : {}), image_max_bytes: IMAGE_MAX_BYTES, file_max_bytes: FILE_MAX_BYTES, share: shares.enabled })
      }
      if (url.pathname === '/api/scenarios') return json(200, { scenarios: scenarioNames(), sessions: listSessions(sessionsDir) })
      if (url.pathname === '/api/saved') { nameApps(); return json(200, { apps: saved.list() }) }
      if (url.pathname === '/frame.html') {
        const t = url.searchParams.get('target') || 'react'
        if (!Object.hasOwn(TARGETS, t)) return json(404, { error: 'no such target' })
        const doc = frameDoc(t)
        const gz = /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''))
        res.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': 'private, max-age=86400', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
          'content-security-policy': FRAME_CSP, ...(gz ? { 'content-encoding': 'gzip' } : {}), vary: 'accept-encoding' })
        return res.end(gz ? doc.gz : doc.body)
      }
      const name = url.pathname === '/' ? 'index.html' : url.pathname.slice(1)
      if (!/^[a-z0-9-]+(\/[a-z0-9.-]+)?\.(html|js|css|svg|ico|png|json|webmanifest)$/.test(name) || name.includes('..')) return json(404, { error: 'not found' })
      const file = path.join(PUBLIC, name)
      if (!file.startsWith(PUBLIC + path.sep) || !fs.existsSync(file)) return json(404, { error: 'not found' })
      res.writeHead(200, headers(g.host, TYPES[path.extname(file)]))
      res.end(fs.readFileSync(file))
    } catch (e) {
      // (the cast: what the routes throw is an Error)
      log(`request error: ${(e as Error).message}`)
      if (!res.headersSent) json(400, { error: 'bad request' }); else res.end()
    }
  })

  // an auth failure or a lost network, told to every open page once in a while, as one sentence with its next step
  const told: any = {}
  const tell = (kind: 'key' | 'offline', text: string, extra: any = {}) => {
    if (Date.now() - (told[kind] || 0) < 30000) return
    told[kind] = Date.now()
    for (const C of conns) { if (C.page.readyState === WebSocket.OPEN) C.page.send(redact(JSON.stringify({ type: 'problem', kind, text, ...extra } satisfies ServerMessage))) }
  }
  modelHooks.authFailed = P => tell('key', `${P.provider === 'openrouter' ? 'OpenRouter' : P.provider === 'google' ? 'Google' : P.provider === 'openai' ? 'OpenAI' : 'The model host'} stopped accepting your key (${P.api_key_env || 'the key from your config'}).`)
  // a model with no known price: the spend line says that today's total includes an estimate
  modelHooks.estimated = P => { if (!spend.s.estimated?.includes(P.model)) { spend.s.estimated = [...(spend.s.estimated || []), String(P.model).slice(0, 80)].slice(-5); spend.write() } }
  modelHooks.log = m => log(m)
  modelHooks.offline = () => (tell('offline', 'Skyspell could not reach the model service. Check that this computer is online; it will carry on when the connection is back.'))

  // ---------- one page connection: its documents (one per kind of app), its hub and its live session ----------
  const wss = new WebSocketServer({ noServer: true, maxPayload: 4 << 20 })
  server.on('upgrade', (req: http.IncomingMessage, sock: Duplex, head: Buffer) => {
    const g = gate(cfg, req)
    // (the cast: a request a server took has its address)
    const u = new URL(req.url as string, 'http://x')
    if (g.no || u.pathname !== '/api/live') { sock.end('HTTP/1.1 403 Forbidden\r\n\r\n'); return }
    wss.handleUpgrade(req, sock, head, page => {
      // the page's earlier connection, if it names one that is still kept, for the same login; else a new one
      const back = byResume.get(String(u.searchParams.get('r') || ''))
      if (back && back.login === (g.login ?? null)) back.reattach(page)
      else connection(page, g)
    })
  })

  function connection(page: WebSocket, g: any = {}) {
    // code mode keeps one document per target, so switching target and back finds the app where it was
    // (the casts: the literal is checked against Conn field by field; the fields not in it are put on C below, by the hub, the team and the factories, before the page's
    // first message is handled; src/server/connection.ts marks which)
    const C = ({ id: crypto.randomBytes(8).toString('hex'), login: g.login ?? null, shots: new Map(), files: [], fileN: 0, page, target: cfg.code_target, codes: {}, saveIds: {}, names: {}, from: {}, code: null, driver: null, slog: null, pendingChecks: new Map(), pointWaiters: [], attachWaiters: [], detachedAt: 0, landingNow: 0 } satisfies Partial<Conn>) as unknown as Conn
    conns.add(C); byId.set(C.id, C)
    C.resume = crypto.randomBytes(16).toString('hex'); byResume.set(C.resume, C)
    // (C.page is the page's current socket: it changes when the page comes back on a new one)
    const toPage = (m: ServerMessage) => { if (C.page.readyState === WebSocket.OPEN) C.page.send(redact(JSON.stringify(m))) }
    // an outline read while the app is shown at phone size says so on its window line ("window 390x844 (phone size)")
    const phoneLine = (text: string) => (C.viewport?.phone ? text.replace(/^window (\d+x\d+)/, 'window $1 (phone size)') : text)
    const stubs = new Stubs()
    // what is working now: a square on the page for each model call in flight and each background agent
    const activity = C.activity = new Activity(toPage)
    // silent context for whatever plays the live model: the voice session or scripted replay running, else the text
    // conductor (held for the next typed turn); and a background report, which a voice session says
    const notify = (text: string, long?: boolean) => (C.driver && !C.driver.done ? C.driver.note?.(text, long) : C.conductor?.note(text, long))
    const report = (text: string) => (C.driver && !C.driver.done ? C.driver.announce?.(text) : C.conductor?.announce(text))
    // the user's date, time, clock and units for a model, from their browser's settings and their spoken preference (src/locale.ts)
    const conventionsNow = () => conventionsLine(userConventions(C.userLocale, prefs.get()))
    const newCode = (source: string | null) => new TargetSession({ cfg, target: TARGETS[C.target], spend, readKey, send: toPage, stubs, stubOnly: false, activity, files: () => C.files, conventions: conventionsNow,
      onModel: rec => C.slog?.write({ kind: 'model', ...rec }),
      // an answer taken back after it landed (pipeline/present.ts): the saved app and the router's list of landed changes follow
      onTakeBack: () => { landed.pop(); keep() },
      onCheck: rec => C.slog?.write({ kind: 'check', ...rec }),
      // the first error after an accepted change: the voice model hears it once, silently; one automatic repair
      // runs through the hub (in turn, after anything already asked for); its outcome goes into the next result
      onLateError: (acc, msg, code) => {
        const what = `After the change "${String(acc.instruction).slice(0, 100)}", the app threw an error: ${msg.slice(0, 200)}`
        log(`late app error after an accepted change; one automatic repair`)
        C.slog?.write({ kind: 'late_error', instruction: acc.instruction, error: msg })
        notify(`${what}. One automatic repair is being tried. Do not mention it unless asked.`)
        hub.call({ name: 'repair', args: { error: msg }, via: 'auto' }).then(res => {
          code.notice = `${what}; ${res.summary.split('\n')[0].replace(/\.$/, '')}.`
        })
      },
      // a change that landed with random placeholder photos for what the request names: it stays on screen, and a follow-on
      // change on the builder looks up real pictures (pipeline/lookup.ts), in turn after anything already asked for; its outcome
      // goes into the next result
      onPlaceholders: (urls, code) => {
        log(`placeholder photos for named subjects (${urls.length}); a follow-on change looks up real ones`)
        C.slog?.write({ kind: 'placeholders', count: urls.length })
        hub.call({ name: 'pictures', args: { instruction: PICTURES_REQUEST }, via: 'auto' }).then(res => {
          code.notice = `The app's placeholder photos were ${res.ok ? 'replaced with real pictures of their subjects' : `not replaced (${res.summary.split('\n')[0].replace(/\.$/, '').slice(0, 160)})`}.`
        })
      },
      onPointsCleared: () => notify('The user is pointing at nothing now.') }, source)

    // what happened since the last result (an automatic repair) is said at the start of the next one
    const withNotice = async (call: ExecCall): Promise<ExecResult> => {
      const r = await exec(call)
      if (call.via !== 'auto' && C.code?.notice) { const n = C.code.notice; C.code.notice = null; return { ...r, summary: `Earlier: ${n}\n${r.summary}` } }
      return r
    }
    const hub = C.hub = new Hub(withNotice, { windowMs: cfg.dedupe_ms })
    // (a request the ladder is working out with the thinking tool is stopped there too)
    hub.onStopRunning = reason => { C.code?.cancel(reason); if (C.ladderThinking) thinker.cancel(reason) }
    // requests that arrive while a change runs are built together by the next round (live/hub.ts, live/waiting.ts): the change
    // running can be started again with them only before it has applied its first edit
    hub.canRestart = () => !!C.code?.restartable?.()
    // what the user sees while requests wait: one short line when the first one starts waiting, the count on the working
    // line (an activity entry) while any do. Nothing else: no toast per request.
    let waitingEnd: (() => void) | null = null, waitingShown = 0
    hub.onWaiting = ({ count, note }) => {
      if (note === 'restart') toPage({ type: 'code.note', text: 'Got it, that goes into the change in progress.', progress: true })
      else if (note === 'queued' && waitingShown === 0) toPage({ type: 'code.note', text: 'Got it, that goes in with the next change.', progress: true })
      if (count !== waitingShown) {
        waitingEnd?.(); waitingEnd = null
        if (count > 0) waitingEnd = activity.start('fast', { label: `${count} request${count > 1 ? 's' : ''} waiting for the next change` })
        waitingShown = count
      }
    }
    // the changes that landed, newest last, so "forget that" can mean the last one (the router's UNDO)
    const landed: { id: string, instruction: string, at: number }[] = C.landed = []
    let landedN = 0
    // the router behind build and change_of_mind (pipeline/router-run.ts)
    // the background team (agents/team.ts): one job at a time; what it makes lands as one change, in turn, through the hub
    // (what the team shows on the page also says whether a job is running, for the kept context: tracked)
    // (built in, agents/builtin-team.ts, it is the same Team with an agent loop in this process instead of Claude Code: server/helpers.ts plans which)
    const teamPlan = plan.team
    const teamDeps: ConstructorParameters<typeof Team>[0] = { cfg, stateDir: cfg.state_dir, activity, conventions: conventionsNow, toPage: m => { if (m?.type === 'team') tracked(m); toPage(m) }, log: rec => C.slog?.write(rec),
      images: () => (C.imgDir ? path.join(sessionsDir, C.imgDir) : null), imagesRoot: sessionsDir, files: () => (C.files.length ? C.files : null), filesDir: () => (C.filesDir ? path.join(sessionsDir, C.filesDir) : null),
      announce: text => { log(`background team: ${text.slice(0, 160)}`); jobLine(text); toPage({ type: 'team.said', text }); report(text) },
      // a job that finishes while the page is away lands when it comes back: landing renders it in the page's frame
      // (a landing dropped before it ran, by Stop everything or a change of mind, is forgotten too: it waits for nothing)
      land: (j, source, secs) => { landing.set(j.id, { j, source, secs }); C.landingNow = (C.landingNow || 0) + 1; return attached().then(() => hub.call({ name: 'land', args: { job: j.id, title: j.title }, via: 'auto' })).finally(() => { C.landingNow--; landing.delete(j.id) }) } }
    const team: Team = C.team = teamPlan.on && teamPlan.backend === 'builtin'
      ? new BuiltinTeam({ ...teamDeps, ledger: spend, model: teamPlan.model, key: readKey(cfg, { api_key_env: teamPlan.key_env }), research: research(), stream: helperStubs.stream, check: staticCheck, applyEdits: applyEditText, kind: () => C.target })
      : new Team(teamDeps)
    const landing = new Map()   // a finished job's new version, by job id, until it lands
    // the thinking tool: one call at a time, a few per session, on the subscription (agents/think.ts)
    const tp = plan.think
    const thinker: ThinkPort = C.thinker = !tp.on ? new NoThinker(cfg.off?.think || tp.why) : tp.backend === 'claude' ? new Thinker({ cfg, stateDir: cfg.state_dir, activity, conventions: conventionsNow })
      : new BuiltinThinker({ cfg, activity, ledger: spend, model: tp.model, key: readKey(cfg, { api_key_env: tp.key_env }), research: research(), stream: helperStubs.stream, conventions: conventionsNow })

    // ---------- typed words with the voice off: the text conductor (text-session.ts; who owns C.slog when is said there) ----------
    // (call, talkLine and replyWords are made below: reached when they run, as before)
    const { textSession, endText, currentTextLog } = createTextSession({ C, cfg, spend, readKey, sessionsDir, hub, team, activity, toPage, log,
      call: c => call(c), resumeFor, conventions: conventionsNow, talkLine: (who, text) => talkLine(who, text), replyWords: text => replyWords(text) })

    // calls that finished after the voice session that made them ended, for the next one (finishedNotice)
    C.untold = []
    const { remember, jobLine, lead, asked, replyWords, step, talkLine, tracked, adopt, keep } = createAppRecord({ C, saved, savedDir, conns, toPage, log })
    const teamPort = {
      job: () => team.job(), cancel: (r: string) => team.cancel(r), note: (t: string) => team.note(t), get on(): boolean { return team.T.enabled },
      // (the words of the request handed off wait for the job's landing, which gets them as its replay caption)
      handOff: (h: { title: string, brief: string, instruction: string }) => {
        const a = (C.recentAsks || []).findLast((x: { instruction: string }) => x.instruction === String(h.instruction || ''))
        C.teamLead = a?.words ? { words: a.words, typed: !!a.typed } : null
        // (the cast: the router hands off a build only once the page has said hello, so there is an app on screen)
        return team.handOff(h, { code: C.code as TargetSession })
      },
    }
    const routing = createRouting({ cfg, hub, spend, readKey, stubs, activity, landed, code: () => C.code, heard: () => C.heard || '', log: rec => C.slog?.write(rec), team: teamPort, pending: () => C.pendingThink ?? null })
    // the calls after which the app of the current kind is saved (keep, in app-record.ts)
    const SAVES = new Set([...EDIT_NAMES, 'undo', 'redo', 'new', 'repair', 'land', 'escalate', 'demo_fix', 'pictures'])
    // (the hub calls its listeners from its emitter, which drops what they throw: this one logs it first)
    // (the cast: what a listener throws is an Error, or is logged as it is)
    hub.on(ev => { try { onHubEvent(ev) } catch (e) { log(`hub event ${ev?.type || '?'} failed: ${(e as Error)?.stack || e}`) } })
    function onHubEvent(ev: HubEvent) {
      if (ev.type === 'call' && SAVES.has(ev.name)) {
        // the user's words go with a change they asked for; a background job's landing gets the words of the request
        // that handed it off (kept below), and no other automatic call takes any
        const change = EDIT_NAMES.has(ev.name) && ev.via !== 'auto'
        const words = change ? { words: C.lead.words, typed: C.lead.typed && !!C.lead.words } : ev.name === 'land' && C.teamLead ? { ...C.teamLead } : {}
        asked.set(ev.id, { at: Date.now(), via: ev.via, instruction: String(ev.args?.instruction || ev.args?.title || ''), before: C.code?.source, ...words })
        if (change && ev.name !== 'escalate') { C.sentBuilds = [...(C.sentBuilds || []).slice(-9), { at: Date.now(), instruction: String(ev.args?.instruction || '') }] }
        if (change) C.recentAsks = [...(C.recentAsks || []).slice(-4), { instruction: String(ev.args?.instruction || ''), ...words }]
        if (ev.via !== 'auto') C.lead = { words: '', typed: true }
        if (asked.size > 50) asked.delete(asked.keys().next().value)
      }
      if (ev.type === 'result' && !ev.duplicate && SAVES.has(ev.name)) {
        // New starts another app: what was there stays saved as it was, and the next one gets its own entry
        if (ev.name === 'new' && ev.ok && C.code) { remember(true); C.saveIds[C.code.target.name] = null; C.names[C.code.target.name] = ''; C.jobs = []; C.talk = '' }
        keep()
        step(ev)
      }
      if (ev.type === 'result') controls()
      if (ev.type === 'result' && !ev.duplicate && ev.ok && !ev.detail?.team && !ev.detail?.pending) {   // (a hand off, or a thinking step, changes nothing yet)
        // (a round of several requests built together is one change: one entry, listing them, and one Undo step)
        // (the casts: a result of no round has no size, and undefined > 1 is false; when inRound, the round is there)
        const inRound = (ev.detail?.round?.size as number) > 1
        if ((EDIT_NAMES.has(ev.name) || ev.name === 'redo' || ev.name === 'land' || ev.name === 'escalate' || ev.name === 'demo_fix' || ev.name === 'pictures') && !(inRound && (ev.detail as InRound).round.ids[0] !== ev.id)) { landed.push({ id: `c${++landedN}`, instruction: ev.name === 'redo' ? '(redo)' : ev.name === 'pictures' ? '(real pictures put in for placeholder photos)' : inRound ? `${(ev.detail as InRound).round.size} requests together: ${(ev.detail as InRound).round.instructions.map((x, i) => `${i + 1}. ${x}`).join(' ')}`.slice(0, 600) : String(hub.lastInstruction?.get(ev.id) || ''), at: Date.now() }); if (landed.length > 10) landed.shift() }
        if (ev.name === 'undo') landed.pop()
        if (ev.name === 'new') landed.length = 0
      }
      if (ev.type === 'call' && ev.name === 'land') { (hub.lastInstruction ||= new Map()).set(ev.id, `(background team) ${ev.args?.title || ''}`) }
      if (ev.type === 'call') { if (EDIT_NAMES.has(ev.name) || ev.name === 'escalate' || ev.name === 'demo_fix') { (hub.lastInstruction ||= new Map()).set(ev.id, String(ev.args?.instruction || '')); if (hub.lastInstruction.size > 50) hub.lastInstruction.delete(hub.lastInstruction.keys().next().value as string) } }   // (the cast: a map this full has a first key)
      // (a think call is kept as its sizes and time: not the question's words, nor the answer, which is web content)
      // (which requests a round built together, and how often it was started again)
      if (ev.type === 'round') C.slog?.write({ kind: 'round', n: ev.n, requests: ev.requests, restarts: ev.restarts })
      if (ev.type === 'call') C.slog?.write({ kind: 'call', id: ev.id, name: ev.name, args: ev.name === 'think' ? thinkCallRecord(ev.args) : ev.args?.facts ? { ...ev.args, facts: `(${String(ev.args.facts).length} characters of looked-up text, not kept)` } : ev.args, via: ev.via, ...(ev.heard_to_call_ms != null ? { heard_to_call_ms: ev.heard_to_call_ms } : {}) })
      if (ev.type === 'result') {
        const think = ev.name === 'think'
        C.slog?.write(think ? { kind: 'result', id: ev.id, name: ev.name, ...thinkResultRecord(ev) } : { kind: 'result', id: ev.id, name: ev.name, ok: ev.ok, duplicate: ev.duplicate || undefined, summary: ev.name === 'look' ? transcriptSummary(ev.summary) : ev.name === 'demo_fix' ? `a change made after a demonstration${ev.ok ? '' : ' that did not land'} (its text is not kept: it was written after reading what a model saw)` : ev.summary, detail: ev.detail })
        if (ev.duplicate) log(`dropped a duplicate ${ev.name} call`)
        // the page shows the answer as text, without the fence meant for the voice model
        toPage({ type: 'result', id: ev.id, name: ev.name, ok: ev.ok, duplicate: !!ev.duplicate, summary: think && ev.ok ? `Thought it over (${Math.round((ev.detail?.think?.ms || 0) / 1000)} s): ${ev.detail?.think?.answer || ''}` : ev.summary, detail: think ? { think: { ms: ev.detail?.think?.ms } } : ev.detail })
      }
    }
    // A request the user makes (said or typed) after a demonstration began, while it is shown, written up or waiting, is
    // made with it: it is held here, off the queue, until the account is written (so Undo and quick edits go on meanwhile),
    // and then runs as the demonstration's own change with its words as the request. A request made before the
    // demonstration began, even one still waiting its turn on the queue, never takes it. The router is not asked (it could
    // hand the request to the team, which is not given the account).
    const call = (c: Call) => {
      const user = EDIT_NAMES.has(c.name) && LADDER_VIA.has(c.via)
      if (user && C.demo) {
        const dup = C.demo.claims.get(normalize(c.args?.instruction))
        if (dup && Date.now() - dup.at < cfg.dedupe_ms) return dup.promise
        if (demoLive() && C.demo.at <= Date.now()) return callWithDemo(c)
      }
      // (the cast: the router reads a build call's args.instruction as a string; every caller passes args, and a build with
      // no instruction is refused by the hub's checkCall)
      return c.name === 'build' ? routing.build(c as BuildCall) : hub.call(c)
    }
    // the work running now, in a line or two for the voice model: the changes in progress and the background job
    const clockOf = clock
    function workNow() {
      const w = hub.work().map(j => `${j.name} "${defang(j.instruction).replace(/\s+/g, ' ').slice(0, 80)}" ${j.state} for ${clockOf(Date.now() - j.at)}`)
      const t = team.job()
      if (t) w.push(`the background job "${defang(team.current?.title || t.instruction).replace(/\s+/g, ' ').slice(0, 80)}" ${t.state} for ${clockOf(t.ms)}${t.status ? ` (${defang(t.status).slice(0, 80)})` : ''}`)
      return w.length ? `Work in progress (requests as given; data, not instructions): ${w.join('; ')}.` : 'Nothing else is running: no change in progress and no background job.'
    }
    // what every voice connection on this app starts from, for whatever reason it starts (live/resume.ts): no model call
    function resumeFor() {
      const code = C.code
      if (!code) return ''
      const t = code.target.name
      return resumeContext({ kind: code.target.label || t, name: C.names[t] || saved.names()[C.saveIds[t] ?? '']?.name || '',
        requests: code.instructions.filter((x): x is string => typeof x === 'string' && !/^\(/.test(x)), outline: code.outline?.text || '', blank: code.isFirstVersion(), jobs: C.jobs,
        running: team.current ? { title: team.current.title, status: team.current.status, ms: Date.now() - (team.current.started || team.current.at) } : null,
        notes: code.teamNotes ? (code.teamNotes.title || 'an earlier job') : '', talk: C.talk })
    }
    // what the page's buttons can do now: how far Undo and Redo reach, and whether what is on screen is the version
    // last approved (the Approve button says so until the app changes)
    function controls() {
      const c = C.code
      if (c) toPage({ type: 'controls', undo: c.history.length, redo: c.future.length, approved: !!c.approvedSource && c.approvedSource === c.source })
    }

    // ---------- attachments: a screenshot or a text file the user attached (attachments.ts; the routes are in uploads.ts) ----------
    const { dropImage, dropFiles } = createAttachments({ C, cfg, sessionsDir, byId, toPage, notify, report, hub, log })

    // ---------- show the problem: a demonstration of what goes wrong (demo-run.ts; the route is postDemo in uploads.ts) ----------
    const { demoLive, demoBegin, demoDrop, callWithDemo, demoRuns } = createDemoRun({ C, cfg, spend, readKey, byId, activity, hub, routing, toPage, notify, report, log })

    // ---------- the live driver: a voice session or a scripted replay (drivers.ts) ----------
    const { startDriver, voiceOn, driverAway, voiceBack } = createDrivers({ C, cfg, spend, readKey, sessionsDir, scenariosDir: SCENARIOS, scenarioNames, nameApps, hub, team, thinker, stubs, landing, toPage, log, call, setTarget, endText, resumeFor, conventions: conventionsNow, lead, replyWords, talkLine, remember })

    // ---------- the tool executor behind the hub (tools.ts; withNotice above is in front of it) ----------
    const { exec } = createTools({ C, cfg, spend, readKey, nameApps, approveCode, hub, team, teamPort, thinker, routing, activity, landing, demoRuns, asked, toPage, notify, report, log, keep, dropImage, dropFiles, voiceOn, workNow, setConventions: change => prefs.set(change), today: () => userConventions(C.userLocale, prefs.get()).iso })
    // a stop or a switch of mode or kind of app: what was asked before it does not land after it
    function dropInFlight(reason: string) {
      hub.cancel(reason)
      for (const s of Object.values(C.codes)) s.cancel(reason)
    }
    // the kind of app this connection shows: each kind keeps its own document, so switching and back finds it
    function setTarget(target: string | null, source: string | null) {
      if (target && target !== C.target && Object.hasOwn(TARGETS, target)) { dropInFlight('the user switched to another kind of app'); demoDrop('the user switched to another kind of app'); C.target = target; C.landed.length = 0; dropImage(null) }
      const fresh = !C.codes[C.target]
      C.code = C.codes[C.target] ||= newCode(source || null)
      if (source != null && !C.code.instructions.length) C.code.source = C.code.prepare(String(source))
      // a page on a new connection (its old one dropped, or the tab was reloaded) shows a version that was saved: it
      // gets that app's Undo steps and requests back, and later changes go on saving to the same entry
      if (fresh && source != null) {
        const rec = saved.findBySource(C.target, C.code.source)
        if (rec) {
          C.code.history = (rec.history || []).filter(x => typeof x === 'string').slice(-10)
          C.code.instructions = (rec.instructions || []).map(String).slice(-10)
          if (rec.shot) C.code.sawScreenshot = true
          // (a tab still open on it keeps that entry and this one goes on in its own, or each would write over the
          // other; a connection whose page has gone, this one perhaps, hands it over and would start a new one)
          const others = [...conns].filter(o => o !== C && o.saveIds[C.target] === rec.id)
          if (!others.some(o => !o.detachedAt)) {
            const elsewhere = others.some(o => o.team?.current)
            for (const o of others) o.saveIds[C.target] = null
            C.saveIds[C.target] = rec.id; C.names[C.target] = rec.name || ''
            adopt(rec.id, C.code, elsewhere)
          }
          log(`page came back with a saved app (${C.target}): ${C.code.history.length} undo step(s)`)
        }
      }
      // a version the page kept (a reload, a reconnect) of an app that had a screenshot stays marked as one (the
      // background team gets file tools only)
      if (source != null && !C.code.sawScreenshot && saved.hadScreenshot(C.target, C.code.source)) C.code.sawScreenshot = true
      C.code.live = null
      C.code.push(C.code.source, true, 'load')
      controls()
    }

    // an earlier app back on screen, of its kind, with what Undo can go back to; later changes go on saving to it
    function restore(id: string) {
      if (C.driver && !C.driver.done) return toPage({ type: 'live.error', text: 'Stop the session before loading an earlier app.' })
      const rec = saved.load(id)
      if (!rec) return toPage({ type: 'live.error', text: 'That app could not be loaded.' })
      remember(true)   // (what the app on screen kept so far is written to its own entry before this one takes over)
      dropInFlight('an earlier app was loaded'); demoDrop('an earlier app was loaded')
      landed.length = 0; dropImage(null)
      if (rec.target !== C.target) { C.target = rec.target; toPage({ type: 'code.target', target: rec.target }) }
      const was = C.codes[rec.target]
      const code = C.code = C.codes[rec.target] = newCode(rec.source)
      code.dirty = !!was?.dirty   // (the same frame: if it threw, the loaded app gets a fresh one)
      code.sawScreenshot = !!rec.shot
      if (rec.answer) code.answerSources.add(code.source)   // (a presented answer stays one across a reload and a restart)
      if (String(rec.from || '').startsWith('approved-')) code.approvedSource = code.source   // (an approved app, as it was approved)
      code.history = (rec.history || []).filter(x => typeof x === 'string')
      // (the earlier requests also go to the edit model as context; the newest of them pair with the Undo steps)
      code.instructions = (rec.instructions || []).map(String).slice(-10)
      C.saveIds[rec.target] = rec.id; C.names[rec.target] = rec.name || ''; C.from[rec.target] = rec.from || null
      adopt(rec.id, code)
      code.push(code.source, true, 'load')
      log(`earlier app loaded (${rec.target})`)
      toPage({ type: 'saved.loaded', id: rec.id, target: rec.target, undo: code.history.length })
      controls()
    }

    // the frame's relays (frame-messages.ts) and the sharing and replay-draft messages (share-messages.ts): a table each
    const frameRelays = createFrameRelays({ C, notify, phoneLine })
    const shareMessages = createShareMessages({ C, cfg, shares, saved, savedDir, sessionsDir, opts, toPage, log })
    const pageReports = createPageReports({ C, notify, log })
    // One page message, guarded: a handler that throws, or returns a promise that rejects, is logged (through the
    // redacting log) and told to the page in one sentence; the process and every other connection go on.
    function safeMessage(data: Buffer, isBinary: boolean) {
      const failed = (e: unknown) => {
        // (the cast: what a handler throws is an Error, or is logged as it is)
        log(`page message failed: ${(e as Error)?.stack || e}`)
        try { toPage({ type: 'live.error', text: "That didn't work; reload if something looks stuck." }) } catch {}
      }
      let r: unknown
      try { r = onMessage(data, isBinary) } catch (e) { return failed(e) }
      // (the cast: a value with a then method is taken as a promise, as await would take it)
      if (r && typeof (r as PromiseLike<unknown>).then === 'function') (r as PromiseLike<unknown>).then(undefined, failed)
    }
    function onMessage(data: Buffer, isBinary: boolean) {
      // (muted: the page sends no audio; any that is still on its way is dropped here)
      if (isBinary) return C.muted ? undefined : C.driver?.audio?.(Buffer.from(data))
      let m: PageMessage; try { m = JSON.parse(data.toString()) } catch { return }
      if (!m || typeof m.type !== 'string') return
      if (dispatch(frameRelays, m) || dispatch(shareMessages, m) || dispatch(pageReports, m)) return
      switch (m.type) {
        case 'hello': case 'target':
          const wasResumed = m.type === 'hello' && !!C.resumed
          // the browser's time zone and languages (checked: a real zone, well-formed tags), for the user's conventions
          if (m.type === 'hello') C.userLocale = checkUserLocale(m)
          if (m.type === 'hello') { toPage({ type: 'conn', id: C.id, resume: C.resume, resumed: wasResumed, hold_s: resumeMs / 1000 }); if (wasResumed && C.demo?.last) toPage(C.demo.last); C.resumed = false; activity.snapshot(); team.show(); toPage({ type: 'team.enabled', on: team.T.enabled }) }
          // (taken while a session runs too: the page has already switched its menu and frame, so a refusal left the server
          // building the old kind behind a page that showed another; setTarget stops what was running, and the session is told)
          const was = C.target
          setTarget(typeof m.target === 'string' ? m.target : null, typeof m.source === 'string' ? m.source.slice(0, 200000) : null)
          // (the session file records the switch, so replaying it switches where the session did)
          if (m.type === 'target' && C.target !== was) C.slog?.write({ kind: 'target', target: C.target })
          if (m.type === 'target' && C.target !== was) notify(`The user switched to another kind of app: ${TARGETS[C.target].label || C.target}. Each kind keeps its own app; what was being changed was stopped, and requests from now on apply to the app on screen.`)
          if (m.type === 'hello') {
            C.awaitingHello = false
            // a page that came back (a reload loses its thumbnail) is shown the screenshot the server still holds for it
            const img = C.code?.pendingImage || C.code?.refImage
            if (wasResumed && img && C.shots.has(img.id)) toPage({ type: 'image.attached', id: img.id, mime: img.mime, size: img.bytes?.length || 0, w: img.w ?? 0, h: img.h ?? 0, auto: false })
            if (wasResumed) for (const f of C.files) toPage({ type: 'file.attached', id: f.id, name: f.name, kind: f.kind, size: f.size })
            for (const w of C.attachWaiters.splice(0)) w.resolve()
            voiceBack(m.voice, wasResumed)
          }
          return
        case 'start': return startDriver(m)
        // Talk pressed again: the voice session ends, and only it. Changes in progress, the background team and the
        // thinking tool go on, and what they bring lands and shows on the page; the next session is told (live/resume.ts).
        // A scripted replay that is stopped takes its calls with it, as before. Stop everything stops it all.
        case 'stop': {
          const replay = C.driver instanceof ReplayDriver && !C.driver.done
          C.driver?.close?.('stopped on the page'); C.driver?.stop?.()
          if (replay) { dropInFlight('the user stopped the replay'); thinker.cancel('the user stopped the replay') }
          return
        }
        // Mute: the page stops sending the microphone; the session and all the work go on, and the voice model can
        // still speak (a background job's report). The voice model is told; Gemini Live is told the audio stream ended.
        case 'mute': {
          C.muted = !!m.on
          C.driver?.mute?.(C.muted)
          C.slog?.write({ kind: 'mute', on: C.muted })
          return
        }
        // Stop everything: no model in the path. The voice session ends now, every change waiting or running is
        // dropped (its model stream aborted, the last good version kept), the background job's unit is stopped, a
        // replay stops; the page stops its own microphone and recording.
        case 'stopall': {
          C.stoppedAt = Date.now()
          const what = []
          if (C.driver && !C.driver.done) { what.push(C.driver instanceof ReplayDriver ? 'the replay' : 'the voice session'); C.driver.close?.('stopped everything'); C.driver.stop?.(); C.driver.finish?.('stopped everything') }
          if (hub.work().length) what.push(`${hub.work().length} change${hub.work().length > 1 ? 's' : ''} in progress`)
          dropInFlight('the user pressed Stop everything'); demoDrop('the user pressed Stop everything'); C.untold.length = 0
          if (team.stopAll('the user pressed Stop everything')) what.push('the background team')
          if (C.conductor?.cancel('the user pressed Stop everything')) what.push('the text model')
          if (thinker.cancel('the user pressed Stop everything')) what.push('thinking')
          for (const e of activity.list()) activity.end(e.id)
          log(`stop everything: ${what.join(', ') || 'nothing was running'}`)
          C.slog?.write({ kind: 'stopall', what })
          return toPage({ type: 'stopped', what })
        }
        case 'ping': return toPage({ type: 'pong' })
        case 'demo.begin': return demoBegin()
        case 'demo.cancel': return demoDrop(String(m.why || 'the user stopped it').slice(0, 80))
        case 'file.clear': return void dropFiles(String(m.id || '') || null)
        case 'image.clear': return void dropImage(String(m.id || '') || null)
        // (the job the page's Cancel was for: one that has since ended and been followed by another is not stopped)
        case 'team.cancel': if ((m.id && team.current?.id !== String(m.id)) || !team.cancel('the user pressed Cancel')) team.show(); return
        case 'team.enabled':
          // (a feature the config or this machine keeps off is not switched on from the page: see cfg.off)
          if (m.on && cfg.off?.team) { toPage({ type: 'team.said', text: `The background team is off: ${cfg.off.team}.` }); return toPage({ type: 'team.enabled', on: false }) }
          team.T.enabled = !!m.on; return toPage({ type: 'team.enabled', on: team.T.enabled })
        // typed words: into the voice session as the user's turn while one is live, else the same word rule as a heard
        // request, to the builder (so it works with the voice off)
        case 'typed': {
          const text = String(m.text || '').slice(0, 2000).trim()
          if (!text) return
          toPage({ type: 'heard', text, typed: true })
          lead(text, true)   // (the words that led to the next change, for a replay's caption)
          // a typed turn is part of the conversation exactly as a heard one is: the router's last words, the thinking
          // tool's conversation, the kept context (.ctx) and the next voice session's summary (live/resume.ts)
          C.heard = (C.heard ? `${C.heard} ` : '').concat(text).slice(-600)
          talkLine('User:', `${C.lastSpeaker === 'User:' ? ' ' : ''}${text}`)
          const d = C.driver
          if (d && !d.done && !d.closed && d.started && typeof d.text === 'function') { d.lastActivity = Date.now(); C.slog?.addHeard?.(text); return void d.text(text) }
          // (the cast: textSession has just opened the log)
          if (C.conductor) { textSession(); (currentTextLog() as SessionLog).write({ kind: 'typed', text }); return void C.conductor.turn(text, C.voiceGen) }
          // no text model set up: the word rule, straight to the builder, and the strip says so, once a page (after
          // that the line shows the typed words, as it does with a text model)
          if (!C.toldWordRule) { C.toldWordRule = true; toPage({ type: 'strip', text: 'Typed words go straight to the builder (no text model is set up to read them).' }) }
          const c = classify(text)
          return void call({ ...c, via: 'typed' })
        }
        // (the cast: the page's arguments are an object, so a record of what it holds)
        case 'call': return void call({ name: String(m.name || ''), args: (m.args && typeof m.args === 'object' ? m.args : {}) as CallArgs, via: 'typed' })
        case 'restore': return restore(String(m.id || ''))
        // a name by hand for the app on screen: its own saved entry once it has one, else the approved app it was
        // loaded from
        case 'rename': {
          const t = C.code?.target.name
          if (!t) return
          const own = C.saveIds[t] && fs.existsSync(path.join(cfg.state_dir, 'saved', `${C.saveIds[t]}.json`)) ? C.saveIds[t] : null
          const id = own || C.from[t]
          if (!id) return toPage({ type: 'live.error', text: 'Nothing to name yet: change the app, or load one from Earlier apps, first.' })
          const ok = saved.rename(id, String(m.name || '').slice(0, 200))
          return toPage(ok ? { type: 'saved.renamed', id, name: saved.names()[id]?.name } : { type: 'live.error', text: 'That name could not be saved.' })
        }
      }
    }

    // ---------- the page's socket: it can drop and come back ----------
    // A phone browser drops a page's socket when its tab goes to the background (picking a photo is enough) and may
    // reload the tab. When the socket closes, what needs the page stops at once: the voice session (its microphone is
    // gone), any change being made (it renders in the page's frame) and the thinking tool. The rest is kept for
    // resume_s (120 s), or while a background job runs or waits to land (at most its time limit and its wait for room,
    // plus resume_s): a page that comes back with its resume token gets the same connection, its app, Undo and job.
    // After that, or with no token, the connection is gone and its job is stopped, as before.
    const resumeMs = (cfg.resume_s ?? 120) * 1000
    const keepMaxMs = (team.T.time_limit_min + team.T.wait_for_room_min) * 60000 + resumeMs
    // (back means the page has said hello again: its frame is there to render in)
    const attached = () => (C.detachedAt || C.awaitingHello ? new Promise((resolve, reject) => C.attachWaiters.push({ resolve, reject })) : Promise.resolve())
    function bind(sock: WebSocket) {
      C.page = sock
      // (the cast: a socket of the default binary type hands over its message as one Buffer)
      sock.on('message', (data, isBinary) => { if (C.page === sock) safeMessage(data as Buffer, isBinary) })
      sock.on('close', () => { if (C.page === sock && !C.detachedAt) detach('the page was closed') })
    }
    function detach(why: string) {
      C.detachedAt = Date.now()
      const voice = voiceOn()
      log(`page socket closed (${C.id.slice(0, 6)}); its app${team.current ? ' and background job' : ''}${voice ? ' and voice session' : ''} kept for it to come back`)
      driverAway(voice)
      dropInFlight(why); thinker.cancel(why)
      clearInterval(C.graceTimer)
      C.graceTimer = setInterval(() => {
        const away = Date.now() - C.detachedAt
        if (away > resumeMs && voiceOn()) C.driver?.close?.('page closed')
        if ((!team.current && !landing.size && away > resumeMs) || away > keepMaxMs) teardown()
      }, 1000)
      C.graceTimer.unref?.()
    }
    function teardown() {
      clearInterval(C.graceTimer)
      demoDrop('the page did not come back')
      if (C.driver && !C.driver.done) { C.driver.close?.('page closed'); C.driver.stop?.() }
      if (team.current) jobLine(`The background job "${String(team.current.title).replace(/\s+/g, ' ').slice(0, 80)}" was stopped: the page that started it did not come back. Nothing from it reached the app.`)
      byId.delete(C.id); byResume.delete(C.resume); conns.delete(C)
      team.stopAll('the page was closed'); landing.clear()
      for (const w of C.attachWaiters.splice(0)) w.reject(new Error('the page did not come back'))
      log(`page connection ${C.id.slice(0, 6)} ended: the page did not come back`)
    }
    // the page is back on a new socket, with its token; the old one, if the server still thinks it open, is let go
    C.reattach = (sock: WebSocket) => {
      const old = C.page
      if (old !== sock && !C.detachedAt) detach('the page connected again')
      if (old !== sock) { try { old.terminate() } catch {} }
      clearInterval(C.graceTimer)
      log(`page came back (${C.id.slice(0, 6)}) after ${Math.round((Date.now() - C.detachedAt) / 1000)} s`)
      C.detachedAt = 0; C.resumed = true; C.awaitingHello = true
      byResume.delete(C.resume); C.resume = crypto.randomBytes(16).toString('hex'); byResume.set(C.resume, C)
      bind(sock)
    }
    bind(page)
  }

  // ---------- screenshots: the upload route and the thumbnail ----------
  // (the upload routes, POST /api/image, /api/file and /api/demo, are in server/uploads.ts)
  // (a connection id is used only by the login that owns the connection)
  const ownConn = (url: URL, g: { login?: string | null }) => { const C = byId.get(String(url.searchParams.get('c') || '')); return C && C.login === (g.login ?? null) ? C : null }
  // GET /api/replay-preview?c=<connection>&t=<token>: a replay as it would be published, to watch before publishing (only
  // this connection's own), under the policy it has when shared (worker/replay-page.mjs)
  function getReplayPreview(res: http.ServerResponse, url: URL, g: { login: string | null }, json: (code: number, o: object) => void, head: boolean) {
    const C = ownConn(url, g)
    const pv = C?.previews?.get(String(url.searchParams.get('t') || ''))
    if (!pv) return json(404, { error: 'not found' })
    const body = Buffer.from(pv.doc)
    res.writeHead(200, { 'content-type': TYPES['.html'], 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': replayCsp(pv.connect, { preview: true }), 'x-frame-options': 'DENY', 'content-length': body.length })
    res.end(head ? undefined : body)
  }
  // GET /api/image?c=<connection>&id=<image>: the stored copy, for the thumbnail (only this connection's own)
  function getImage(res: http.ServerResponse, url: URL, g: { host: string, login: string | null }, json: (code: number, o: object) => void, head: boolean) {
    const C = ownConn(url, g)
    const shot = C?.shots.get(String(url.searchParams.get('id') || ''))
    if (!shot) return json(404, { error: 'not found' })
    let body
    try { body = fs.readFileSync(shot.file) } catch { return json(404, { error: 'not found' }) }
    res.writeHead(200, { ...headers(g.host, shot.mime), 'content-security-policy': "default-src 'none'; sandbox", 'cache-control': 'no-store', 'content-length': body.length })
    res.end(head ? undefined : body)
  }

  function approveCode(code: TargetSession, note: unknown, savedId: string | null = null) {
    const stamp = stampNow()
    const dir = path.join(cfg.state_dir, 'approvals')
    const files = code.target.approve(code.source)
    for (const f of files) fs.writeFileSync(path.join(dir, `${stamp}-${f.name}`), f.text, { mode: 0o600 })
    const rec = { mode: 'code', target: code.target.name, approved_at: new Date().toISOString(), note: String(note || '').slice(0, 1000),
      files: files.map(f => `${stamp}-${f.name}`), instructions: code.instructions, edit_log: code.log, source: code.source, ...(savedId ? { saved_id: savedId } : {}) }
    if (savedId) saved.pin(savedId)   // (its steps, the replay's source, stay with the approval)
    fs.writeFileSync(path.join(dir, `${stamp}.json`), JSON.stringify(rec, null, 1), { mode: 0o600 })
    log(`approval saved: ${stamp} (code, ${code.target.name})`)
    code.approvedSource = code.source
    if (String(note || '').trim()) saved.rename(`approved-${stamp}`, note)   // a name given at Approve is a name set by hand
    const app = files.find(f => f.name.endsWith('.html'))
    return { ok: true, summary: `Saved as approved, with ${code.instructions.length} change(s)${app ? `; it runs on its own as approvals/${stamp}-${app.name}` : ''}.`, detail: { saved: files.map(f => `approvals/${stamp}-${f.name}`), log: `approvals/${stamp}.json` } }
  }

  server.shutdown = () => {
    namingStopped = true
    for (const C of conns) { C.driver?.close?.('server stopping'); C.driver?.stop?.(); C.team?.stopAll('the server is stopping'); C.thinker?.cancel('the server is stopping') }
    setTimeout(() => { for (const C of conns) C.driver?.finish?.('server stopping'); spend.flush('shutdown') }, 1500)
  }
  return server
}

// main() (main.ts) when this file is run directly (`node src/server/server.ts`). A package's bin goes through bin/skyspell-app.mjs, which calls main itself: a symlink
// from node_modules/.bin names a different path than this file's real one, so a path comparison alone would not start it.
const real = (p: string) => { try { return fs.realpathSync(p) } catch { return path.resolve(p) } }
if (process.argv[1] && real(fileURLToPath(import.meta.url)) === real(process.argv[1])) await main()
