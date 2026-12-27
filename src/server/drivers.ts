// The live driver lifecycle for one page connection: starting a voice session or a scripted replay (startDriver),
// the session log and the io object each one gets, what happens to it when the page's socket drops (driverAway, the
// voice half of detach) and when the page comes back (voiceBack). Moved out of connection() in server.ts
// (docs/connection-split-plan.md, step 5) with the bodies as they were; ctx supplies what they used to reach from there.
// A voice or replay session owns C.slog while it runs (see text-session.ts for who owns it when).
import path from 'node:path'
import { WebSocket } from 'ws'
import { VOICES, finishedNotice } from '../live/voice.ts'
import { ReplayDriver, checkScenario, loadScenario, resolveScenario } from '../live/scenario-driver.ts'
import type { Scenario } from '../live/scenario-driver.ts'
import { SessionLog, listSessions } from '../store/transcript.ts'
import { TARGETS } from '../targets/index.ts'
import type { Call, Hub } from '../live/hub.ts'
import type { Stubs, TargetSession } from '../pipeline/edit-session.ts'
import type { Team } from '../agents/team.ts'
import type { ThinkPort } from '../agents/think.ts'
import type { LoadedConfig } from '../config/types.ts'
import type { ServerMessage } from '../protocol.ts'
import type { Spend } from './spend.ts'
import type { readKey as ReadKey } from './keys.ts'
import type { Conn } from './connection.ts'

// a live.* message, which carries the session's cid to the page
const isLive = (m: ServerMessage): m is Extract<ServerMessage, { type: `live.${string}` }> => /^live\./.test(m?.type)
// a voice session's class (live/voice.ts), and a session
type VoiceClass = (typeof VOICES)[keyof typeof VOICES]
type VoiceDriver = InstanceType<VoiceClass>
// a result a voice session that has ended never told, kept for the next one (C.untold)
type Untold = { text: string, at: number }

// ctx: the connection object C, the per-process cfg, spend, readKey, sessionsDir, the scenarios folder and its names,
// and nameApps; the connection's hub, team, thinker, stubs, the landings waiting (landing) and its helpers. It owns the
// session log of a voice or replay session (slog, in startDriver) and the io object the drivers get.
export function createDrivers({ C, cfg, spend, readKey, sessionsDir, scenariosDir, scenarioNames, nameApps, hub, team, thinker, stubs, landing, toPage, log, call, setTarget, endText, resumeFor, conventions, lead, replyWords, talkLine, remember }: {
  C: Conn, cfg: LoadedConfig, spend: Spend, readKey: typeof ReadKey, sessionsDir: string, scenariosDir: string, scenarioNames: () => string[], nameApps: () => void,
  hub: Hub, team: Team, thinker: ThinkPort, stubs: Stubs, landing: Map<string, unknown>, toPage: (m: ServerMessage) => void, log: (text: string) => void,
  call: (c: Call) => Promise<{ ok: boolean, summary: string }>, setTarget: (target: string | null, source: string | null) => void, endText: (reason: string) => void, resumeFor: () => string, conventions: () => string,
  lead: (text: string, typed?: boolean) => void, replyWords: (text: string) => void, talkLine: (who: string, text: string) => void, remember: (now?: boolean) => void,
}) {
  function startDriver(m: { driver?: string, cid?: string, name?: string, muted?: boolean, scenario?: object }) {
    // (cid: the page's own id for this Talk, echoed on every live.* message, so the page can tell a message about a
    // session it has let go from one about the session it is waiting for)
    const cid = typeof m.cid === 'string' ? m.cid.slice(0, 20) : ''
    // a session that is closing (it takes up to 3 s to say its last words and settle its cost) ends now: Talk pressed
    // again, or a page come back, starts the next one at once instead of being refused
    if (C.driver && !C.driver.done && C.driver.closed) C.driver.finish?.(C.driver.reason || 'closed')
    if (C.driver && !C.driver.done) return cid && C.driver.cid === cid ? undefined : toPage({ type: 'live.error', text: 'a session is already running', ...(cid ? { cid } : {}) })
    const driverName = String(m.driver || cfg.voice_default)
    // (each session closes its own log and lets go of itself only: one that ends after the next has started takes
    // nothing of the next with it)
    let slog: SessionLog | null = null, mine: ReplayDriver | VoiceDriver | null = null
    const open = (meta: Record<string, unknown>) => { slog = C.slog = new SessionLog(sessionsDir, { driver: driverName, mode: 'code', ...meta }, cfg.keep_sessions) }
    const close = (o: Record<string, unknown>) => { slog?.close(o); if (C.slog === slog) C.slog = null; if (C.driver === mine) C.driver = null; nameApps() }
    if (driverName === 'replay') {
      // (the cast: what the page sent, or the file names, is checked by checkScenario below before anything uses it)
      let sc = (m.scenario && typeof m.scenario === 'object' ? structuredClone(m.scenario) : m.scenario) as Scenario
      if (typeof m.name === 'string') {
        const n = m.name
        if (/^[a-z0-9-]+$/.test(n) && scenarioNames().includes(n)) sc = loadScenario(path.join(scenariosDir, `${n}.json`))
        else if (listSessions(sessionsDir, 1000).includes(n)) sc = loadScenario(path.join(sessionsDir, n))
        else return toPage({ type: 'live.error', text: 'no such scenario' })
      }
      const bad = checkScenario(sc)
      if (bad) return toPage({ type: 'live.error', text: bad })
      if (sc.target && Object.hasOwn(TARGETS, sc.target) && sc.target !== C.target) { toPage({ type: 'code.target', target: sc.target }); setTarget(sc.target, null) }
      const R = resolveScenario(sc, C.target)
      if (R.error) return toPage({ type: 'live.error', text: R.error })
      // (the cast: with no error there is a scenario)
      sc = R.scenario as Scenario
      // (the cast: resolveScenario has made the source this kind's own document; and setTarget above has made C.code)
      if (sc.source !== undefined) (C.code as TargetSession).load(sc.source === 'starter' ? null : sc.source as string)
      endText('replay')
      open({ scenario: sc.name || 'scenario', target: C.target })
      thinker.newSession()
      const io = {
        // (the cast: a step with no call has no name, and the hub refuses it as an unknown tool)
        call: call as ConstructorParameters<typeof ReplayDriver>[1]['call'], toPage, stubs,
        setStubOnly: (on: boolean) => { if (C.code) C.code.stubOnly = on },
        setStubDelay: (ms: number) => { if (C.code) C.code.stubDelay = Math.max(0, Math.min(1000, Number(ms) || 0)) },
        point: (p: { src?: string, text?: string }) => new Promise(resolve => { C.pointWaiters.push(resolve); setTimeout(resolve, 2000); toPage({ type: 'replay.point', point: p }) }),
        check: (name: string, script: string) => new Promise<{ ok: boolean, detail: string }>(resolve => {
          const id = `k${Math.random().toString(36).slice(2, 8)}`
          const timer = setTimeout(() => { C.pendingChecks.delete(id); resolve({ ok: false, detail: 'no answer' }) }, 15000)
          C.pendingChecks.set(id, (r: { ok: boolean, detail: string }) => { clearTimeout(timer); resolve(r) })
          toPage({ type: 'replay.check', id, name, script })
        }),
        log: (o: Record<string, unknown>) => C.slog?.write(o),
        // a kind switch recorded in a session file, made as the page's selector makes it
        target: (t: string) => { if (Object.hasOwn(TARGETS, t) && t !== C.target) { toPage({ type: 'code.target', target: t }); setTarget(t, null); C.slog?.write({ kind: 'target', target: t }) } },
      }
      const d = mine = C.driver = new ReplayDriver(sc, io)
      d.cid = cid
      log(`replay started (${sc.name || 'scenario'})`)
      toPage({ type: 'live.started', provider: 'replay', model: sc.name || 'scenario', cid })
      d.run().then(r => { log(`replay ended: ${JSON.stringify(r.summary).slice(0, 300)}`); d.done = true; close({ summary: r.summary }); toPage({ type: 'live.closed', reason: 'replay done', usd: r.summary.usd, cid }) })
        .catch(e => { log(`replay failed: ${e.message}`); d.done = true; close({ error: e.message }); toPage({ type: 'live.closed', reason: 'replay failed', cid }) })
      return
    }
    const V = cfg.voices[driverName]
    // (the casts: any name is looked up; one that is no voice finds nothing, and past this check it is one)
    if (!V || !VOICES[driverName as keyof typeof VOICES]) return toPage({ type: 'live.error', text: 'no such voice provider' })
    // (Talk: the typed conversation goes on in the voice session, through its summary; a typed turn the conductor is
    // still on, or has waiting, stops there, so the voice model and the conductor never both act on the same words)
    C.conductor?.cancel('Talk started'); endText('voice'); C.voiceGen++
    open({ provider: driverName, model: V.model })
    // (muted: a session opened again for a page that came back muted starts muted, and its voice model is told so)
    C.heard = ''; C.muted = !!m.muted; thinker.newSession()
    // what was heard and said, kept for the router (the last words heard) and the thinking tool (both sides)
    const heardToo = (m: ServerMessage) => {
      if (m?.type === 'heard' || m?.type === 'said') {
        if (m.type === 'heard') { C.heard = (C.heard + m.text).slice(-600); lead(m.text) }
        else replyWords(m.text)
        talkLine(m.type === 'heard' ? 'User:' : 'Assistant:', m.text)
      }
      toPage(isLive(m) ? { ...m, cid: mine?.cid ?? cid } : m)
    }
    const io = { toPage: heardToo, audioToPage: b => { if (C.page.readyState === WebSocket.OPEN) C.page.send(b) }, call, get log() { return slog },
      // background work this session waits for (it is not closed as idle, nor at its time limit, while it runs)
      busy: () => !!(team.current || landing.size || C.landingNow || hub.work().length),
      resume: resumeFor, conventions,
      // a call that finished after the session that made it ended: told to the session on now, else to the next one
      // (a call dropped by Stop everything or a change of mind is not news)
      untold: (name, res) => {
        if (/^(Dropped|Stopped)\b/.test(String(res?.summary || ''))) return
        io.hold(finishedNotice(name, res))
      },
      // (also a result this session had kept for a fresh connection it never got). A session that is still connecting,
      // or closing, cannot be told (announce drops it): it is kept, and the next session to start reads it (held)
      hold: text => {
        const now = C.driver && C.driver !== v && !C.driver.done && C.driver.say ? C.driver : null
        if (now?.started && !now.closed) now.announce(text, 'Session notice', true)
        else { C.untold.push({ text, at: Date.now() }); if (C.untold.length > 5) C.untold.shift() }
      },
      held: () => C.untold.splice(0).filter((u: Untold) => Date.now() - u.at < 30 * 60000).map((u: Untold): [string, string, boolean] => [u.text, 'Session notice', true]) } satisfies ConstructorParameters<VoiceClass>[4]
    const v = mine = new VOICES[driverName as keyof typeof VOICES](cfg, V, spend, readKey, io)
    v.cid = cid; v.muted = C.muted
    // (the conversation is kept at once when a session ends; one that ends while the page is away is remembered, for
    // voiceBack to tell the page why)
    v.onDone = (o: { reason: string, usd: number }) => { close(o); remember(true); if (C.detachedAt) C.endedAway = { cid: v.cid, reason: o.reason } }
    C.driver = v
    if (!v.start()) { v.done = true; close({ reason: 'did not start' }) }
  }
  // A voice session is kept too, for resume_s: the page keeps its microphone through a drop, and when it comes back
  // the session goes on (voiceBack). A scripted replay stops, as it renders in the page.
  const STAYS_ENDED = ['quiet', 'time limit', 'session ceiling', 'daily stop', 'page closed', 'stopped on the page']
  const voiceOn = () => !!C.driver && !C.driver.done && !C.driver.closed && !(C.driver instanceof ReplayDriver)
  // the voice half of detach (server.ts): a voice session is kept for the page to come back, and anything else that
  // plays the live model (a scripted replay) stops
  function driverAway(voice: boolean) {
    if (voice) C.slog?.write({ kind: 'page', op: 'away' })
    else { C.driver?.close?.('page closed'); C.driver?.stop?.() }
  }
  // The page's hello says whether Talk is on there (it kept its microphone through the drop) and whether it is muted.
  // On a connection it came back to, the voice session goes on if it is still open, or else one is opened again with
  // the context every voice connection starts from (live/resume.ts), the mute kept: the user talks on as if nothing
  // happened. Talk off there ends a session kept for it (Talk pressed while it was away, or the tab reloaded). A page
  // whose connection was let go (away too long, the server restarted) is told its session ended.
  function voiceBack(v: { driver?: string, muted?: boolean, cid?: string } | null | undefined, resumed: boolean) {
    const want = v && typeof v === 'object' && v.driver !== 'replay' ? { driver: String(v.driver || ''), muted: !!v.muted, cid: typeof v.cid === 'string' ? v.cid.slice(0, 20) : '' } : null
    if (!want) { if (voiceOn()) { C.driver?.close?.('stopped on the page'); C.driver?.stop?.() } return }
    if (!resumed) return toPage({ type: 'live.closed', reason: 'the connection was lost', cid: want.cid })
    // a session that ended while the page was away for a reason a connected page would not have it reopened for (quiet,
    // its limit or ceiling, the daily stop, kept too long) stays ended: the page is told why, and nothing is opened
    const d0 = C.driver, away = d0 && !d0.done && d0.closed && !(d0 instanceof ReplayDriver) ? { cid: d0.cid, reason: d0.reason } : C.endedAway
    C.endedAway = null
    if (away && away.cid === want.cid && away.reason !== undefined && STAYS_ENDED.includes(away.reason)) {
      log(`voice session not opened again for the page that came back: it ended (${away.reason})`)
      return toPage({ type: 'live.closed', reason: away.reason, cid: want.cid })
    }
    if (voiceOn()) {
      // (the cast: voiceOn has said it is a voice session)
      const d = C.driver as VoiceDriver
      C.muted = want.muted; d.mute?.(want.muted)
      C.slog?.write({ kind: 'page', op: 'back', muted: want.muted })
      log('voice session went on for the page that came back')
      return toPage({ type: 'live.started', provider: d.V.provider, model: d.V.model, continued: true, back: true, cid: d.cid })
    }
    log('voice session opened again for the page that came back')
    startDriver({ driver: want.driver, muted: want.muted, cid: want.cid })
  }
  return { startDriver, voiceOn, driverAway, voiceBack }
}
