// The typed session: typed words with the voice off, read by the text conductor (live/conductor.ts), and the session
// log of its turns. Moved out of connection() in server.ts (docs/connection-split-plan.md, step 4) with the bodies as
// they were; ctx supplies what they used to reach from there.
//
// Who owns C.slog, when: C.slog is the log of whichever session is on the record now, and the hub handler, the
// executor and the page messages write to it without asking which. A voice or replay session sets it when it opens
// (startDriver in drivers.ts) and clears it when it closes, if it is still its own. The typed session sets it at the
// first typed turn with no session open (textSession) and clears it when it ends (endText), again only if it is still
// its own. Starting Talk or a replay ends the typed session first (endText('voice'), endText('replay')), so the two
// never hold it at once; a typed session's own lines (the typed words, the replies) go to textLog, which it keeps.
import { SessionLog } from '../store/transcript.ts'
import { TextConductor } from '../live/conductor.ts'
import type { Call, Hub } from '../live/hub.ts'
import type { Activity } from '../pipeline/activity.ts'
import type { Team } from '../agents/team.ts'
import type { ConductorSettings, LoadedConfig } from '../config/types.ts'
import type { ServerMessage } from '../protocol.ts'
import type { Spend } from './spend.ts'
import type { readKey as ReadKey } from './keys.ts'
import type { Conn } from './connection.ts'

// ctx: the connection object C, the per-process cfg, spend, readKey and sessionsDir, and the connection's hub, team,
// activity and helpers. call, talkLine and replyWords are reached through ctx when they run (they are made after this
// in connection()). It owns textLog and textIdle; currentTextLog() is for the typed message, which writes the words.
export function createTextSession({ C, cfg, spend, readKey, sessionsDir, hub, team, activity, toPage, log, call, resumeFor, conventions, talkLine, replyWords }: {
  C: Conn, cfg: LoadedConfig, spend: Spend, readKey: typeof ReadKey, sessionsDir: string, hub: Hub, team: Team, activity: Activity,
  toPage: (m: ServerMessage) => void, log: (text: string) => void, call: (c: Call) => Promise<{ ok: boolean, summary: string }>, resumeFor: () => string, conventions: () => string,
  talkLine: (who: string, text: string) => void, replyWords: (text: string) => void,
}) {
  // ---------- typed words with the voice off: the text conductor (live/conductor.ts) plays the voice model's part ----------
  // Its turns are a session of their own on the record: a transcript like a voice session's (driver "text"), opened at
  // the first typed turn and ended after conductor.idle_s (300) with no turn and no work, or when Talk starts. A voice
  // session in between (C.voiceGen) starts its conversation again from the summary every session starts from.
  C.voiceGen = 0
  let textLog: SessionLog | null = null, textIdle: NodeJS.Timeout | null = null
  function textSession() {
    // (the casts: clearTimeout takes null too, and does nothing, though Node's types leave it out; and a text session is
    // started only when there is a conductor, so cfg.conductor is set)
    clearTimeout(textIdle as NodeJS.Timeout | undefined)
    if (!textLog) { textLog = C.slog = new SessionLog(sessionsDir, { driver: 'text', mode: 'code', model: (cfg.conductor as ConductorSettings).model }, cfg.keep_sessions); log(`text session started (${(cfg.conductor as ConductorSettings).model})`) }
    const idle = () => { textIdle = setTimeout(() => (hub.work().length || team.current || C.conductor?.ac ? idle() : endText('quiet')), ((cfg.conductor as ConductorSettings).idle_s ?? 300) * 1000); textIdle.unref?.() }
    idle()
  }
  function endText(reason: string) {
    // (the cast: clearTimeout takes null too)
    clearTimeout(textIdle as NodeJS.Timeout | undefined)
    if (!textLog) return
    textLog.close({ reason }); if (C.slog === textLog) C.slog = null
    textLog = null
    log(`text session ended (${reason})`)
  }
  C.endText = endText
  if (cfg.conductor) C.conductor = new TextConductor({ cfg, P: cfg.conductor, spend, readKey, io: {
    // (the cast: the arguments the conductor parsed are an object, so a record of what it holds)
    call: c => call(c as Call), resume: () => resumeFor(), conventions, activity, log: () => textLog,
    reply: (text, { done, error, usd, budget }: any = {}) => {
      toPage({ type: 'said', text, reply: true, done: !!done, ...(error ? { error: true } : {}), ...(budget ? { budget: true } : {}) })
      if (done && text) { talkLine('Assistant:', text); if (!error) replyWords(text); textLog?.write({ kind: 'said', text, ...(usd != null ? { usd: +usd.toFixed(5) } : {}) }) }
    } } })
  return { textSession, endText, currentTextLog: () => textLog }
}
