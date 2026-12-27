// What a connection keeps beside the app it is making: the kept context every voice session on the app starts from
// (store/saved.ts, live/resume.ts) and the replay steps (store/timeline.ts), and saving the app itself. Moved out of
// connection() in server.ts (docs/connection-split-plan.md, step 2) with the bodies as they were; ctx supplies what
// they used to reach from there.
import { SavedApps } from '../store/saved.ts'
import { addStep, addReply, dataFrom, LEAD_MAX } from '../store/timeline.ts'
import { TALK_TAIL } from '../live/resume.ts'
import type { ServerMessage } from '../protocol.ts'
import type { HubEvent, ResultDetail } from '../live/hub.ts'
import type { TargetSession } from '../pipeline/edit-session.ts'
import type { Conn } from './connection.ts'

// a result's detail when it was built in a round
type InRound = { round: NonNullable<ResultDetail['round']> }

// ctx: the connection object C, the per-process saved apps (saved, savedDir) and connections (conns), and the
// connection's helpers (toPage, log). It owns rememberTimer, asked and reply; asked is returned for the tool executor
// and the hub handler, which read and fill it.
export function createAppRecord({ C, saved, savedDir, conns, toPage, log }: {
  C: Conn, saved: SavedApps, savedDir: string, conns: Set<Conn>, toPage: (m: ServerMessage) => void, log: (text: string) => void,
}) {
  // ---------- what every voice session on this app starts from (live/resume.ts), kept with the saved app (store/saved.ts) ----------
  // How the background jobs ended (what the team announced), a job running, and the conversation as heard and said
  // across voice sessions (TALK_TAIL of it; the thinking tool gets its last TALK_MAX). Written beside the saved app,
  // two seconds after a change (at once when a job starts or ends), so a restart or a reload finds it; an app not
  // saved yet keeps it in memory until it is.
  C.jobs = []; C.running = null; C.talk = ''
  let rememberTimer: NodeJS.Timeout | null = null
  function remember(now = false) {
    // (the cast: clearTimeout takes null too)
    clearTimeout(rememberTimer as NodeJS.Timeout | undefined)
    const write = () => {
      const code = C.code, id = code && C.saveIds[code.target.name]
      if (!id) return
      try { saved.saveContext(id, { jobs: C.jobs, running: C.running, notes: code.teamNotes || null, talk: C.talk }) } catch (e) { log(`saving the session context failed: ${(e as Error).message}`) }
    }
    if (now) write(); else { rememberTimer = setTimeout(write, 2000); rememberTimer.unref?.() }
  }
  function jobLine(text: string) { C.jobs.push(String(text).slice(0, 300)); if (C.jobs.length > 5) C.jobs.shift(); remember(true) }
  // ---------- what a replay of the app is made from (store/timeline.ts) ----------
  // The user's words since the last change (heard or typed) go with the next change as the words that led to it;
  // the voice's words in the 20 s after a change are kept as its reply. Both only for the saved app's own file.
  C.lead = { words: '', typed: true }
  function lead(text: string, typed = false) {
    C.lead.words = (C.lead.words + (typed && C.lead.words ? ' ' : '') + text).slice(-LEAD_MAX * 4)
    if (!typed) C.lead.typed = false
  }
  const asked = new Map()   // a change call by id: when it was asked, the words before it, the app before it
  let reply: { id: string, at: number, until: number, text: string, timer?: NodeJS.Timeout } | null = null
  function replyWords(text: string) {
    if (!reply || Date.now() > reply.until) return
    reply.text += text
    clearTimeout(reply.timer)
    reply.timer = setTimeout(() => { const r = reply; reply = null; if (r?.text.trim()) { try { addReply(savedDir, r.id, r.at, r.text) } catch {} } }, 1500)
    reply.timer.unref?.()
  }
  function step(ev: Extract<HubEvent, { type: 'result' }>) {
    const a = asked.get(ev.id); asked.delete(ev.id)
    // (a round of several requests is one version: one step, for its first request)
    // (the casts: a result of no round has no size, and undefined > 1 is false; past that, the round is there)
    if ((ev.detail?.round?.size as number) > 1 && (ev.detail as InRound).round.ids[0] !== ev.id) return
    const code = C.code, id = code && C.saveIds[code.target.name]
    if (!ev.ok) return
    // a correction passed to the background job changes nothing yet: its words join the job's (teamPort.handOff)
    if (ev.detail?.pending) return   // (the ladder's thinking step: nothing changed yet)
    if (ev.detail?.team) {
      if (ev.detail.team.note && a?.words) C.teamLead = { words: C.teamLead ? `${C.teamLead.words} ${a.words}` : a.words, typed: !!a.typed && (!C.teamLead || C.teamLead.typed) }
      return
    }
    if (ev.name === 'land') C.teamLead = null
    if (!id) return
    const tail = (s: string) => (s.length > LEAD_MAX ? `...${s.slice(-(LEAD_MAX - 3))}` : s)
    try {
      if (addStep(savedDir, id, { at: Date.now(), asked: a?.at, by: ev.name, via: a?.via, instruction: a?.instruction, words: a?.words ? tail(a.words.replace(/\s+/g, ' ').trim()) : '', typed: a?.typed, source: code.source, before: a?.before, data: dataFrom(code.source, C.files) })) {
        clearTimeout(reply?.timer); reply = { id, at: Date.now(), until: Date.now() + 20000, text: '' }
      }
    } catch (e) { log(`keeping a replay step failed: ${(e as Error).message}`) }
  }
  // one turn of the conversation, heard, typed or said: what the thinking tool, the kept context and the next session's
  // summary read
  function talkLine(who: string, text: string) {
    C.talk = (C.talk + (C.lastSpeaker === who ? '' : `\n${who} `) + text).slice(-TALK_TAIL); C.lastSpeaker = who
    remember()
  }
  function tracked(m: { state: string, title?: string, started_at?: number }) {
    const r = m.state && m.state !== 'idle' && m.title ? { title: String(m.title), at: Number(m.started_at) || Date.now() } : null
    if ((r?.title ?? null) === (C.running?.title ?? null)) return
    C.running = r; remember(true)
  }
  // the kept context of a saved app this connection takes on (a reload, a later visit, the service restarted): its jobs,
  // the team's notes, the conversation if this connection has none yet. A job it says was running, that no connection
  // here is running, was cut off (by a restart, or a page that did not come back): the next session is told so, and the
  // page says it.
  // (elsewhere: whether another connection here still runs a job on it; asked before it hands the entry over)
  function adopt(id: string, code: TargetSession, elsewhere = [...conns].some(o => o !== C && o.saveIds[code.target.name] === id && o.team?.current)) {
    const k = saved.loadContext(id)
    C.jobs = k.jobs
    C.talk = k.talk   // (the conversation is the app's own: what this connection said on another app stays with that one)
    if (k.notes && !code.teamNotes) code.teamNotes = k.notes
    C.running = null
    if (k.running && !elsewhere) {
      const text = `The background job "${k.running.title.replace(/\s+/g, ' ').slice(0, 80)}" was interrupted (the server restarted, or the page that started it did not come back) and did not finish. Nothing from it reached the app; ask for it again to redo it.`
      jobLine(text)
      toPage({ type: 'team.said', text })
    }
  }
  // the app of the current kind is saved after every change, so it can be loaded back later (store/saved.ts); an app
  // nobody has asked anything of yet is not
  function keep(name = '') {
    const code = C.code
    if (!code) return
    const t = code.target.name
    if ((!C.saveIds[t] && !code.instructions.length) || code.source === code.prepare(code.target.starter)) return
    C.saveIds[t] ||= SavedApps.newId(t)
    name ||= C.names[t] || ''
    try { saved.save(C.saveIds[t], code, name ? { name } : {}) } catch (e) { log(`saving the app failed: ${(e as Error).message}`) }
    remember()
  }
  return { remember, jobLine, lead, asked, replyWords, step, talkLine, tracked, adopt, keep }
}
