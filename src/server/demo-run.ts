// Show the problem: a demonstration of what goes wrong, from the page's request to begin to the change it leads to
// (pipeline/show-problem.ts writes it up; the page's half is public/demo.js; the route is postDemo in uploads.ts). Moved
// out of connection() in server.ts (docs/connection-split-plan.md, step 3) with the bodies as they were; ctx supplies
// what they used to reach from there.
import crypto from 'node:crypto'
import { normalize } from '../live/hub.ts'
import type { Hub, Call, CallArgs, Result } from '../live/hub.ts'
import { DemoWriter, DemoError, DEMO, parseDemo, demoRecord, videoTier } from '../pipeline/show-problem.ts'
import type { Demo } from '../pipeline/show-problem.ts'
import type { Activity } from '../pipeline/activity.ts'
import type { createRouting } from '../pipeline/router-run.ts'
import type { ServerMessage } from '../protocol.ts'
import type { LoadedConfig } from '../config/types.ts'
import type { Spend } from './spend.ts'
import type { readKey as ReadKey } from './keys.ts'
import type { Conn } from './connection.ts'

// the request made for a demonstration the user gave no words with (pipeline/show-problem.ts)
export const DEMO_REQUEST = "Fix what goes wrong in the app, as the user's demonstration shows (the account of it is below)."
// a written account stays attached to the app, for words that come with it, this long
const DEMO_HOLD_MS = 90000
// a demonstration the user is giving (C.demo): where it stands, its account once written, the requests that took it, and
// what the page was last told of it
export type DemoState = {
  id: string, state: 'capturing' | 'writing' | 'ready' | 'failed' | 'dropped', at: number, used: boolean, account: string, readyAt: number,
  claims: Map<string, { at: number, promise: Promise<{ ok: boolean, summary: string }> }>, settled: Promise<unknown>, settle: (v?: unknown) => void,
  expire?: NodeJS.Timeout, graceTimer?: NodeJS.Timeout, ac?: AbortController, last?: ServerMessage,
}
// what the page is told of a demonstration: each kind of demo.status message, without its type
type DemoStatus = Extract<ServerMessage, { type: 'demo.status' }> extends infer S ? S extends unknown ? Omit<S, 'type'> : never : never
// a build call as the router takes it (pipeline/router-run.ts)
type Routing = ReturnType<typeof createRouting>
type BuildCall = Parameters<Routing['build']>[0]

// ctx: the connection object C, the per-process cfg, spend, readKey and byId (what an upload names), and the
// connection's activity, hub, routing (a request held for a demonstration that could not be written up goes on as an
// ordinary one) and helpers (toPage, notify, report, log). It owns demoWriter, demoRuns and demoN. C.demoReceive is set
// on C for the upload route; call() in connection() asks demoLive and hands a request to callWithDemo, and the tool
// executor takes a demonstration's change from demoRuns.
export function createDemoRun({ C, cfg, spend, readKey, byId, activity, hub, routing, toPage, notify, report, log }: {
  C: Conn, cfg: LoadedConfig, spend: Spend, readKey: typeof ReadKey, byId: Map<string, unknown>, activity: Activity, hub: Hub, routing: Routing,
  toPage: (m: ServerMessage) => void, notify: (text: string, long?: boolean) => void, report: (text: string) => void, log: (text: string) => void,
}) {
  // ---------- show the problem: a demonstration of what goes wrong (pipeline/show-problem.ts; the page's half is public/demo.js) ----------
  // The page asks to begin (the daily stop is checked first: nothing is captured or sent once it is reached), takes the
  // pictures and the timeline in the app's frame and, where the browser allows, a video of the frame, and posts them
  // here once. They are checked, held in memory only for the one call that writes them up in words (a video model for
  // the video, else the vision tier for the pictures), and dropped. Only the words are kept: as the account, fenced as
  // data, attached to the app for DEMO_HOLD_MS. A request the user makes meanwhile (said or typed, while showing it or
  // right after) takes it and goes to the strong model with it (pipeline/escalate.ts); if none comes within demo.grace_s the
  // account is acted on alone. Stop everything, another app and a closed page drop all of it.
  const demoWriter = new DemoWriter({ cfg, spend, readKey, activity })
  const demoRuns = new Map(); let demoN = 0
  C.demo = null
  const demoLive = () => { const d = C.demo; return !!d && !d.used && (d.state === 'capturing' || d.state === 'writing' || (d.state === 'ready' && Date.now() - d.readyAt < DEMO_HOLD_MS)) }
  function demoBegin() {
    if (!C.code) return toPage({ type: 'demo.refused', text: 'The page has not connected its app yet. Wait a moment and try again.' })
    const no = demoWriter.allowed()
    if (no) { C.slog?.write({ kind: 'demo', op: 'refused', budget: true }); return toPage({ type: 'demo.refused', budget: true, text: "Today's spending limit is reached." }) }
    // (a blank page has nothing to show: a demonstration of it would ask the strong model to fix an app that is not there)
    if (C.code.isFirstVersion?.()) return toPage({ type: 'demo.refused', text: 'Nothing is built yet, so there is nothing to show. Say what to build first.' })
    demoDrop('a new demonstration began')
    // (the cast: settled and settle are set on the next line)
    const d = C.demo = { id: crypto.randomBytes(6).toString('hex'), state: 'capturing', at: Date.now(), used: false, account: '', readyAt: 0, claims: new Map() } as DemoState
    d.settled = new Promise(res => { d.settle = res })
    d.expire = setTimeout(() => demoDrop('it was never sent'), (DEMO.maxSeconds + 40) * 1000)
    d.expire.unref?.()
    C.slog?.write({ kind: 'demo', op: 'begin', video_model: !!videoTier(cfg) })
    notify('The user is showing a problem in the app by demonstrating it; a few seconds of it are being recorded. Say nothing about it unless asked. Anything they ask for in words while showing it or right after goes to the editor together with what was shown: pass it on as a request as usual, with repeat set to true.')
    toPage({ type: 'demo.ready', id: d.id, max_s: DEMO.maxSeconds, video: !!videoTier(cfg) })
  }
  // forget the demonstration: its write is stopped (the page knows: it is what stopped it)
  function demoDrop(why: string) {
    const d = C.demo
    if (!d) return
    C.demo = null
    clearTimeout(d.expire); clearTimeout(d.graceTimer)
    d.state = 'dropped'; d.ac?.abort()
    d.settle()
    C.slog?.write({ kind: 'demo', op: 'dropped', why })
  }
  // a request made with the demonstration (see call): held until the account is written, then its own change
  function callWithDemo(c: Call) {
    // (the cast: call() in server.ts hands a request here only while a demonstration is live)
    const d = C.demo as DemoState
    d.used = true; clearTimeout(d.graceTimer)
    // (the casts here: see call() in server.ts for the build call; a typed request has no id, and its result goes out without
    // one; and every caller passes args)
    const ordinary = () => (c.name === 'build' ? routing.build(c as BuildCall) : hub.call(c))
    // (held in the hub's list meanwhile, so the work list and the waiting count see it and a "never mind" can drop it)
    const held = hub.hold(c)
    const p = (async () => {
      if (d.state !== 'ready') await Promise.race([d.settled, new Promise(r => setTimeout(r, (DEMO.maxSeconds + 70) * 1000).unref?.())])
      held.release()
      if (held.job.dropped) return hub.settle({ id: c.id as string, name: c.name, ok: false, summary: `Dropped: ${held.job.dropped}; it was not done.` })
      if (d.state === 'dropped') return hub.settle({ id: c.id as string, name: c.name, ok: false, summary: 'Dropped: it was stopped before the demonstration was written up; it was not done.' })
      if (d.state !== 'ready') return ordinary()   // (it could not be written up: an ordinary request)
      const key = `d${++demoN}`
      demoRuns.set(key, { account: d.account, call: { name: c.name, args: c.args } })
      C.slog?.write({ kind: 'demo', op: 'with_request' })
      // (the caller, the voice model or the typed box, gets its own call's name back; the page's event says demo_fix)
      return hub.call({ id: c.id, name: 'demo_fix', args: { instruction: String((c.args as CallArgs).instruction), key }, via: 'auto', heard_at: c.heard_at, onJob: c.onJob }).then(r => ({ ...r, name: c.name }))
    })()
    d.claims.set(normalize((c.args as CallArgs).instruction), { at: Date.now(), promise: p })
    return p
  }
  // the demonstration's change on its own, when no words came with it
  function demoAlone(d: DemoState) {
    if (C.demo !== d || d.used || d.state !== 'ready') return
    // (not for a page that is away, nor an account the page has been kept waiting on past its hold: the work of a page that
    // is not there is not started; it is when the page comes back, or dropped when it does not)
    if (Date.now() - d.readyAt > DEMO_HOLD_MS) return
    if (C.detachedAt) { d.graceTimer = setTimeout(() => demoAlone(d), 2000); d.graceTimer.unref?.(); return }
    d.used = true
    const key = `d${++demoN}`
    demoRuns.set(key, { account: d.account })
    C.slog?.write({ kind: 'demo', op: 'alone' })
    hub.call({ name: 'demo_fix', args: { instruction: DEMO_REQUEST, key }, via: 'auto' }).then(r => {
      if (r.detail?.failed === 'cancelled') return
      const line = String(r.summary || '').split('\n').find(l => l.trim()) || ''
      report(r.ok ? `The closer look at what the user showed is done and on screen. ${line}` : `The closer look at what the user showed did not get it: ${line}`)
    })
  }
  // what the page is told of a demonstration's progress, kept so a page that came back after a dropped connection is told
  // again where it stands (a message sent while it was away is not replayed)
  function demoTell(d: DemoState, m: DemoStatus) { d.last = { type: 'demo.status', ...m }; toPage(d.last) }
  async function demoWrite(d: DemoState, data: Demo) {
    d.ac = new AbortController()
    const r: any = await demoWriter.write(data, { signal: d.ac.signal })
    if (C.demo !== d || d.state === 'dropped') return
    if (!r.ok) {
      d.state = 'failed'
      C.slog?.write({ kind: 'demo', op: 'not_written', why: String(r.why).slice(0, 160), budget: !!r.budget })
      demoTell(d, { state: r.budget ? 'budget' : 'failed', text: r.budget ? "Today's spending limit is reached." : r.unusable ? 'It could not make out anything useful in what you showed. Nothing was sent to the editor.' : `Could not write it up: ${r.why}.` })
      d.settle()
      return
    }
    d.account = r.text; d.state = 'ready'; d.readyAt = Date.now()
    C.slog?.write({ kind: 'demo', op: 'written', via: r.via, model: r.model, usd: +r.usd.toFixed(5), ms: r.ms, chars: r.text.length })   // (never the account)
    demoTell(d, { state: 'written', via: r.via })
    d.settle()
    d.graceTimer = setTimeout(() => demoAlone(d), (cfg.demo?.grace_s ?? 8) * 1000)
    d.graceTimer.unref?.()
  }
  // the body POSTed to /api/demo; returns what the page is told
  C.demoReceive = (id: string, buf: Buffer) => {
    const d = C.demo
    if (byId.get(C.id) !== C || C.detachedAt) throw new DemoError('This page is not connected to the server. Reload it and try again.', 404)
    if (!d || d.id !== id || d.state !== 'capturing') throw new DemoError('That demonstration is not open any more.', 409)
    const data = parseDemo(buf)
    if (!data.pictures.length && !data.video) throw new DemoError('Nothing in the demonstration could be read as a picture or a video.', 422)
    clearTimeout(d.expire)
    d.state = 'writing'
    C.slog?.write({ kind: 'demo', op: 'received', ...demoRecord(data) })   // (type, size and length; never the content)
    demoTell(d, { state: 'working', video: !!data.video, ...(data.videoWhy ? { video_why: data.videoWhy } : {}) })
    demoWrite(d, data).catch(e => { log(`demonstration failed: ${String(e?.message || e).slice(0, 160)}`); if (C.demo === d) { d.state = 'failed'; d.settle(); demoTell(d, { state: 'failed', text: 'Could not write it up.' }) } })
    return { ok: true }
  }
  return { demoLive, demoBegin, demoDrop, callWithDemo, demoRuns }
}
