// The seam between whatever plays the live model (a voice model, the replay driver, the typed box) and the edit
// pipeline. Everything a live model can do to the system is one of TOOLS, called through Hub.call(); everything it
// hears back is a Result. Voice adapters translate their vendor's tool-call format to this and nothing more; the
// edit pipeline (pipeline/edit-session.ts, on the server) knows nothing about voice.
//
//   call:    { id, name: 'quick_edit' | 'build' | 'undo' | 'redo' | 'new' | 'approve' | 'look' | 'change_of_mind' | 'point' | 'think' (| 'edit'), args, via, heard_at? }
//            via: 'google' | 'openai' | 'replay' | 'typed';
//            heard_at: when the voice model last heard the user's words (ms epoch), where the provider says
//   result:  { id, name, ok, summary, duplicate?, detail? }           summary is what the live model may say from
//   context: the page's `pointed` message (server/frame-messages.ts) tells the driver what the user points at (silent context, never a reply)

import { mergeRound, roundSummary } from './waiting.ts'
import type { RoundPart } from './waiting.ts'

// A call's arguments as the live model sent them: anything (tidyArgs makes the edit hints usable, checkCall checks the rest)
export type CallArgs = Record<string, unknown>
// hub.call's argument; onJob hears the job id a change gets
export type Call = { id?: string, name: string, args?: CallArgs, via?: string, heard_at?: number | null, onJob?: (id: string) => void }
// what the executor runs: the call as it arrived, or a round of merged requests (parts, round)
export type ExecCall = { id: string, name: string, args: CallArgs, via: string, received: number, heard_at: number | null, job?: string, parts?: RoundPart[], roundId?: number, restarts?: number, round?: number }
// what a result carries besides its summary: the fields its listeners read by name (a round built together, here; a background
// job's hand-off, agents/team.ts; a thinking step's answer, agents/think.ts; a step still pending or why it failed, the
// pipeline), and whatever else the pipeline adds
export type ResultDetail = {
  round?: { n: number, size: number, ids: string[], instructions: string[] }, team?: { id?: string, title?: string, note?: boolean },
  think?: { ms?: number, chars?: number, answer?: string, why?: string }, pending?: boolean, failed?: string, [field: string]: unknown,
}
export type ExecResult = { ok?: boolean, summary?: string, detail?: ResultDetail }
export type Executor = (c: ExecCall) => ExecResult | Promise<ExecResult>
// what the caller hears back
export type Result = { id: string, name: string, ok: boolean, summary: string, duplicate?: true, detail?: ResultDetail, job?: string }
// what listeners hear (hub.on)
export type HubEvent = { type: 'call', id: string, name: string, args: CallArgs, via: string, at: number, heard_to_call_ms?: number }
  | ({ type: 'result', at: number } & Result)
  | { type: 'round', n: number, requests: { id: string, job: string, instruction: string }[], restarts: number, at: number }
// a change waiting or running (held: waiting outside the hub, see hold)
export type Job = { id: string, call: string, name: string, instruction: string, state: 'waiting' | 'running', at: number, held?: true, started?: number, round?: number, dropped?: string }
// a change in a round: the call, its job, and how its caller is answered
type Item = { id: string, name: string, args: CallArgs, via: string, received: number, heardAt: number | null, job: Job, gen: number, dkey: string | null, promise: Promise<Result>, resolve: (r: Promise<Result>) => void, done?: boolean }
type Round = { id: number, seq: number, items: Item[], next: Item[], queue: Item[][], started: boolean, restart: boolean, n: number, restarts: number, noted?: boolean, stopped?: string | null, stoppedBy?: Item | null }
type Dup = { state: 'running' } | { state: 'done', result: Result }
// a thrown value's message, or the value itself
const messageOf = (e: unknown) => String((e && typeof e === 'object' && 'message' in e && e.message) || e)

const INSTRUCTION = { type: 'string', description: 'The whole request as one complete, self-contained instruction for the editor, written by you: what to change and how, with every detail the user gave, corrections included. Keep "this", "that" and "here" when the user pointed. No filler, no greetings, nothing that people in the room said to each other.' }
// Whether this request asks again for what an earlier one asked, because its result did not do it. The editor gives a
// repeat a different approach each time (pipeline/escalate.ts): a closer look, then a worked-out plan, then the background team.
const REPEAT = { type: 'boolean', description: 'true when the user is asking again for something an earlier request already asked for (in any words: a complaint such as "it still does not move", "try again" after a failure, the same request again) because the result did not do what they wanted. false for a new request, and for a follow-up that builds on a result they kept, even in the same words ("bigger", "bigger still", "now add a reset button"). The editor trusts this.' }
const WRONG = { type: 'string', description: 'whenever repeat is true, fill this: what the user said or showed was wrong with the last result, briefly, in their words ("the pieces still do not move", "it is still the old colour"); if they said nothing specific, what they asked for that is still not there. Empty when repeat is false.' }
const PRESENT = { type: 'boolean', description: 'true when this build shows the ANSWER to a question about public data, next to your spoken answer (a forecast, a schedule, a table of rates, a comparison, a list, places): in the same turn, instruction says what to show and which public service without a key to read it from when you know one. Only when the screen is blank or already shows an answer you presented; never over an app of the user\'s own. false or absent otherwise.' }
const FOLLOW = { type: 'boolean', description: 'with present: true when this only changes the answer already on screen (another day, another city: "and tomorrow?", "what about Austin?"), so the same app is updated; absent or false for another question, which replaces it.' }
const RESEARCH = { type: 'boolean', description: 'with present: true when no public service without a key serves this data (news, recent results, prices on a site): the editor looks it up on the web first and shows it with its date and sources. Absent or false when a service can.' }
const FACTS = { type: 'string', description: 'with present: the facts you already have for it (a lookup that came back), as plain text, so what is shown agrees with what you say. Optional; at most 1,500 characters.' }
const EDIT_PARAMS = { type: 'object', properties: { instruction: INSTRUCTION, repeat: REPEAT, what_was_wrong: WRONG }, required: ['instruction', 'repeat'] }
export const TOOLS = [
  { name: 'quick_edit', description: 'Change how something already on screen looks or what it says: colour, size, spacing, font, alignment, wording, hiding or showing it. Fast. For anything new, any behaviour, data or structure, use build.',
    parameters: EDIT_PARAMS },
  { name: 'build', description: 'Build or change structure and behaviour: a new app or a new part, what happens on a click or a key, data, logic, layout that adds, removes or moves parts. Use it when unsure between quick_edit and build. Also how an answer worth looking at is shown on screen (present).',
    parameters: { ...EDIT_PARAMS, properties: { ...EDIT_PARAMS.properties, present: PRESENT, facts: FACTS, follow_up: FOLLOW, research: RESEARCH } } },
  { name: 'undo', description: 'Take back the most recent change. One call per request: each call goes one step back.', parameters: { type: 'object', properties: {} } },
  { name: 'redo', description: 'Bring back the change the last undo took away (after undoing too far).', parameters: { type: 'object', properties: {} } },
  { name: 'new', description: 'Clear the app to a blank start. Only when the user asks for a blank slate, to start over from nothing, or to clear everything. Undo brings the app back.', parameters: { type: 'object', properties: {} } },
  { name: 'approve', description: 'Save what is on screen now, with its change log, as approved.',
    parameters: { type: 'object', properties: { note: { type: 'string', description: 'anything the user said about the approval' } } } },
  { name: 'look', description: 'Get an outline of what is on screen right now: headings, visible text, controls and their state, lists, charts, and any errors the app has thrown. Use it when the user asks what is there, whether something worked, or why something fails. Set picture to also see a picture of the screen, only when the outline cannot answer: how something looks (colours, shapes, layout), what a canvas, game or 3D scene draws, or to confirm a change to the look that the outline cannot show. Not on every look.',
    parameters: { type: 'object', properties: {
      picture: { type: 'boolean', description: 'true to see a picture of the app as well; slower, and limited per session' },
      question: { type: 'string', description: 'with picture: what you want to know from it, such as "what colour is the star now?"' } } } },
  { name: 'set_conventions', description: 'The user asked for other units or another clock from now on ("use Celsius", "metric please", "give me 24-hour time", or back to the default). It is kept for every later session and the next change to the app. Only units and the clock.',
    parameters: { type: 'object', properties: {
      units: { type: 'string', enum: ['us', 'metric', 'default'], description: 'us: Fahrenheit, miles, pounds; metric: Celsius, kilometers, kilograms; default: what their browser\'s settings imply' },
      clock: { type: 'string', enum: ['12', '24', 'default'], description: 'a 12- or 24-hour clock, or default' } } } },
  { name: 'change_of_mind', description: 'The user said stop, cancel, never mind, forget that, or corrected something still being worked on ("no, make it blue instead"). Pass their words exactly as said; the editor works out what to stop, take back or redo. Use it for those words instead of undo or a new request.',
    parameters: { type: 'object', properties: { words: { type: 'string', description: "the user's words, verbatim" } }, required: ['words'] } },
  { name: 'point', description: 'Make one part of the app pulse for two seconds so the user sees which part you mean.',
    parameters: { type: 'object', properties: { target: { type: 'string', description: 'an id from the latest outline, such as "#4", or the part\'s visible text' } }, required: ['target'] } },
  { name: 'think', description: 'Ask a stronger model to think a question through, with web search: deeper reasoning, a design judgment, or facts and research from the web. It changes nothing and takes up to two minutes; its answer comes back as research notes for you to put in your own words. Never use it to change the app. Not for public data that an app can read (a forecast, rates, a schedule): that is build with present, on screen in seconds.',
    parameters: { type: 'object', properties: {
      question: { type: 'string', description: 'the question, complete and self-contained' },
      context: { type: 'string', description: 'what is needed to answer it well: what the user is after, what is already decided, constraints. Nothing private that the question does not need.' },
      about_the_app: { type: 'boolean', description: 'true when the question is about the app on screen: an outline of it goes along' } }, required: ['question'] } },
]
// The tools a live model is offered: the thinking tool only where it can run (think.enabled, which the preflight and the
// server set from the helper plan, server/helpers.ts: true only when a backend can run it). Offered while off, it was called after an answer failed and refused at once, and
// the user got neither the answer on screen nor a researched one.
export function toolsFor(cfg: { think?: { enabled?: boolean } | null } | null | undefined) { return cfg?.think?.enabled ? TOOLS : TOOLS.filter(t => t.name !== 'think') }
// what a call to it says where it is not offered (a model that calls it anyway, from the instructions)
export const THINK_OFF = 'Thinking (research on the web) is not available in this app, for the whole session: do not call think again. Answer from what you know, and say it may be out of date.'
export const TOOL_NAMES = new Set(TOOLS.map(t => t.name))
// the tools that change the app from an instruction. 'edit' is the old single tool: still accepted from scenario
// files, saved sessions and the typed box, and sent to a tier by the word rule (pipeline/edit-session.ts route()).
export const EDIT_NAMES = new Set(['quick_edit', 'build', 'edit'])
// calls with no text that a voice model may fire twice in a breath: an identical one from a voice model within
// BURST_MS of the first is answered with the first one's outcome instead of running again (two undos would go two
// steps back). Buttons, the typed box and scripted replays are deliberate and are not collapsed.
export const BURST_NAMES = new Set(['undo', 'redo', 'approve', 'new'])
export const BURST_MS = 1500
// calls that change nothing, so they need not wait their turn behind a change in progress
export const READ_NAMES = new Set(['look', 'point', 'think', 'set_conventions'])
// calls that act on the work itself: they run at once, never behind the work they may stop
export const NOW_NAMES = new Set(['change_of_mind'])
// the changes that collect into rounds while one runs (live/waiting.ts): what the user asks for, and the ladder's own change
// after its thinking step
export const MERGE_NAMES = new Set(['quick_edit', 'build', 'edit', 'escalate'])
const firstLineOf = (x: unknown) => String(x || '').split('\n')[0].replace(/\s+/g, ' ').trim().slice(0, 160)
const droppedResult = (it: Item, reason: string): Result => ({ id: it.id, name: it.name, ok: false, summary: `Dropped: ${reason}; it was not done.`, ...(it.job ? { job: it.job.id } : {}) })

// the pipeline's own calls, never offered to a live model: a repair of an error after a change, a background job
// landing, the escalation ladder's change after its thinking step (pipeline/escalate.ts), and the change a demonstration leads
// to when the user said nothing with it (pipeline/show-problem.ts), and the follow-on change that puts real pictures in for
// random placeholder photos (pipeline/lookup.ts subjectPlaceholders: a barrier of its own, never merged with the user's requests)
export const PIPELINE_NAMES = new Set(['repair', 'land', 'escalate', 'demo_fix', 'pictures'])

// The hints an edit call may carry beside its instruction, made usable instead of refused: a change is never lost over
// a hint. repeat given as "true" or "false" becomes a boolean, anything else is dropped (the server then decides);
// what_was_wrong that is not text is dropped, and an over-long one is cut to 600 characters.
export function tidyArgs(name: string, args: CallArgs): CallArgs {
  if (!EDIT_NAMES.has(name) || !args || typeof args !== 'object') return args
  const a = { ...args }
  if (typeof a.repeat === 'string' && /^(true|false)$/i.test(a.repeat.trim())) a.repeat = a.repeat.trim().toLowerCase() === 'true'
  if (a.repeat != null && typeof a.repeat !== 'boolean') delete a.repeat
  if (a.what_was_wrong != null && typeof a.what_was_wrong !== 'string') delete a.what_was_wrong
  // present (an answer shown on screen): a boolean or nothing; facts: text, cut to 1,500 characters, only with present
  if (typeof a.present === 'string' && /^(true|false)$/i.test(a.present.trim())) a.present = a.present.trim().toLowerCase() === 'true'
  if (a.present != null && typeof a.present !== 'boolean') delete a.present
  if (a.present !== true || typeof a.facts !== 'string' || !a.facts.trim()) delete a.facts
  else a.facts = a.facts.slice(0, 1500)
  if (typeof a.follow_up === 'string' && /^(true|false)$/i.test(a.follow_up.trim())) a.follow_up = a.follow_up.trim().toLowerCase() === 'true'
  if (a.present !== true || typeof a.follow_up !== 'boolean') delete a.follow_up
  if (typeof a.research === 'string' && /^(true|false)$/i.test(a.research.trim())) a.research = a.research.trim().toLowerCase() === 'true'
  if (a.present !== true || typeof a.research !== 'boolean') delete a.research
  if (typeof a.what_was_wrong === 'string' && a.what_was_wrong.length > 600) a.what_was_wrong = a.what_was_wrong.slice(0, 600)
  return a
}

// The check a call must pass to reach the pipeline. Returns an error string or null.
export function checkCall(c: { name: string, args?: CallArgs, via?: string } | null) {
  // repair is the pipeline's own call (an error after a change), never offered to a live model
  if (!c || typeof c !== 'object' || !(TOOL_NAMES.has(c.name) || c.name === 'edit' || (PIPELINE_NAMES.has(c.name) && c.via === 'auto'))) return 'unknown tool'
  const a: CallArgs = c.args && typeof c.args === 'object' ? c.args : {}
  if (EDIT_NAMES.has(c.name)) {
    if (typeof a.instruction !== 'string' || !a.instruction.trim()) return `${c.name} needs an instruction`
    if (a.instruction.length > 2000) return 'instruction too long'
  }
  if (c.name === 'point' && (typeof a.target !== 'string' || !a.target.trim() || a.target.length > 200)) return 'point needs a target'
  if (c.name === 'think' && (typeof a.question !== 'string' || !a.question.trim() || a.question.length > 1000)) return 'think needs a question (at most 1,000 characters)'
  if (c.name === 'think' && a.context != null && (typeof a.context !== 'string' || a.context.length > 3000)) return 'think context too long'
  if (c.name === 'look' && a.question != null && (typeof a.question !== 'string' || a.question.length > 500)) return 'look question too long (at most 500 characters)'
  if (c.name === 'set_conventions' && ((a.units != null && !['us', 'metric', 'default'].includes(a.units as string)) || (a.clock != null && !['12', '24', 'default'].includes(a.clock as string)) || (a.units == null && a.clock == null))) return 'set_conventions needs units (us, metric or default) or clock (12, 24 or default)'
  if (c.name === 'change_of_mind' && (typeof a.words !== 'string' || !a.words.trim() || a.words.length > 1000)) return 'change_of_mind needs the words'
  return null
}

// "Make it RED." and "make it red" are the same request.
export const normalize = (s: unknown) => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}\s]/gu, ' ').replace(/\s+/g, ' ').trim()

// One spoken request must produce one edit. An identical instruction arriving while the same one is running, or
// within windowMs after it finished, is a duplicate, and is answered with what happened to the first one: still
// running, done, or failed (with its summary). The window runs from when the first one finished and is not extended
// by duplicates, so a burst gets the same answer throughout and the same words said again after it run again.
// Undo and approve are not deduplicated by text: they have no text.
export class Deduper {
  declare inflight: Map<string, number>; declare now: () => number; declare recent: Map<string, { at: number, result: Result }>; declare windowMs: number
  constructor(windowMs = 3000, now = () => Date.now()) { this.windowMs = windowMs; this.now = now; this.inflight = new Map(); this.recent = new Map() }
  // null when the call should run; otherwise {state: 'running' | 'done', result?}
  check(instruction: string | null): Dup | null {
    const k = normalize(instruction)
    if (!k) return null
    if (this.inflight.has(k)) return { state: 'running' }
    const r = this.recent.get(k)
    if (r && this.now() - r.at <= this.windowMs) return { state: 'done', result: r.result }
    return null
  }
  begin(instruction: string | null) { this.inflight.set(normalize(instruction), this.now()) }
  end(instruction: string | null, result: Result) {
    const k = normalize(instruction)
    this.inflight.delete(k)
    this.recent.set(k, { at: this.now(), result })
    for (const [key, v] of this.recent) if (this.now() - v.at > this.windowMs) this.recent.delete(key)
  }
}

// The answer to a duplicate: the first call's real outcome, so the live model neither reports a failure as done nor
// calls again for a request that is still running.
export function duplicateResult(dup: Dup) {
  const strip = (s: unknown) => String(s || '').replace(/\s+/g, ' ').trim().replace(/\.$/, '')
  if (dup.state === 'running') return { ok: true, summary: 'That request is already being done; its result will follow when it finishes. Do not call again for it.' }
  const r: { ok?: boolean, summary?: string } = dup.result || {}
  if (r.ok) return { ok: true, summary: `That request was already done a moment ago (${strip(r.summary) || 'done'}). Nothing more to do; do not call again for it.` }
  return { ok: false, summary: `That request was already tried a moment ago and it failed: ${strip(r.summary) || 'not done'}. Calling again with the same words will not change that; tell the user.` }
}

// Classify a typed sentence (and, in GPT Live's client-delegation fallback, the words heard since the last hand-off):
// short undo, new and approve phrases; everything else is an edit, sent to a tier by the word rule.
export function classify(text: string): { name: string, args: CallArgs } {
  const s = normalize(text)
  if (/^(please )?(undo|undo that|undo it|go back|put it back|revert|revert that|take that back)( please)?$/.test(s)) return { name: 'undo', args: {} }
  if (/^(please )?(redo|redo that|bring it back|bring that back)( please)?$/.test(s)) return { name: 'redo', args: {} }
  if (/^(please )?(new|start over|clear everything|clear it all|blank slate|start from scratch)( please)?$/.test(s)) return { name: 'new', args: {} }
  const ap = /^(please )?(approve|approved|save it|save this|that s it save it|looks good save it)\b ?(.*)$/.exec(s)
  if (ap && s.split(' ').length <= 12) return { name: 'approve', args: { note: ap[3] || '' } }
  return { name: 'edit', args: { instruction: String(text).replace(/\s+/g, ' ').trim() } }
}

// The hub: serializes calls (one change at a time, in order of arrival), drops duplicates, hands each call to the
// executor and tells listeners. executor(call) -> Promise<{ok, summary, detail?}>.
export class Hub {
  declare barrier: number; declare barrierSeq: number; declare burst: Map<string, { at: number, result: Promise<Result> }>; declare burstMs: number
  declare canRestart: (() => boolean) | null; declare cancelReason: string | undefined; declare chain: Promise<unknown>; declare dedupe: Deduper
  declare executor: Executor; declare gen: number; declare jn: number; declare jobs: Map<string, Job>
  // (set by the server: the instruction of each recent call, by call id)
  declare lastInstruction: Map<string, string> | undefined
  declare listeners: Set<(ev: HubEvent) => void>; declare n: number; declare now: () => number
  declare onStopRunning: ((reason: string) => void) | null; declare onWaiting: ((w: { count: number, note: string | null }) => void) | null
  declare roundIds: number; declare roundN: number; declare rounds: Round[]
  constructor(executor: Executor, { windowMs = 3000, burstMs = BURST_MS, now }: { windowMs?: number, burstMs?: number, now?: () => number } = {}) {
    this.executor = executor
    this.dedupe = new Deduper(windowMs, now)
    this.burstMs = burstMs; this.burst = new Map(); this.now = now || (() => Date.now())
    this.gen = 0   // raised by cancel(): calls waiting their turn from before it are dropped
    this.chain = Promise.resolve()
    this.listeners = new Set()
    this.n = 0
    // the changes waiting or running, by a short job id (j1, j2...), so a change of mind can name and stop one
    this.jobs = new Map(); this.jn = 0
    this.onStopRunning = null   // set by the server: stop the change that is running (TargetSession.cancel)
    // requests that arrive while a change runs collect and are built together by the next round (live/waiting.ts)
    this.rounds = []            // the rounds waiting their turn or running, oldest first: { items, next, started, restart, n }
    this.barrierSeq = 0         // raised by each of them: a round is joined only by requests that came before the next barrier
    this.barrier = 0            // calls that are not changes (undo, a landing team job, a repair) waiting or running on the queue
    this.roundN = 0; this.roundIds = 0
    this.canRestart = null      // set by the server: whether the change running has applied nothing yet (TargetSession.restartable)
    this.onWaiting = null       // set by the server: ({ count, note }) when the number of requests waiting changes
  }
  // the work in progress, oldest first: { id, name, instruction, state: 'waiting' | 'running', at }
  work() { return [...this.jobs.values()].map(j => ({ id: j.id, name: j.name, instruction: j.instruction, state: j.state, at: j.at, call: j.call })) }
  // stop one job: dropped if it is waiting its turn, stopped if it is running. Returns whether it was there.
  cancelJob(id: string, reason: string) {
    const j = this.jobs.get(id)
    if (!j) return false
    j.dropped = reason
    const hit = this.find(id)
    if (!hit) { if (j.state === 'running') this.onStopRunning?.(reason); return true }
    const { round, item, where } = hit
    if (where === 'items' && !round.started) { this.pull(round, item); this.finishItem(item, droppedResult(item, reason)); this.notifyWaiting(); return true }
    if (where === 'next') { this.pull(round, item); this.finishItem(item, droppedResult(item, reason)); this.notifyWaiting(); return true }
    // in the round that is running
    if (round.items.length === 1) { this.onStopRunning?.(reason); return true }
    // one request of several is taken back while they are being built together: before the first edit the round starts
    // again without it; after that the whole round is stopped (the others are told, and can be asked again)
    if (this.canRestartRound(round) && round.items.length > 1) { this.pull(round, item); round.restart = true; this.finishItem(item, droppedResult(item, reason)); this.onStopRunning?.('restarted without a request taken back'); return true }
    round.stopped = reason; round.stoppedBy = item
    this.onStopRunning?.(reason)
    return true
  }
  // where a job is: in a round's items, or in the next set of the round that is running
  find(jobId: string): { round: Round, item: Item, where: 'items' | 'next' } | null {
    for (const round of this.rounds) {
      for (const where of ['items', 'next'] as const) { const item = round[where].find(i => i.job?.id === jobId); if (item) return { round, item, where } }
      for (const g of round.queue || []) { const item = g.find(i => i.job?.id === jobId); if (item) return { round, item, where: 'next' } }
    }
    return null
  }
  pull(round: Round, item: Item) { for (const set of [round.items, round.next, ...(round.queue || [])]) { const i = set.indexOf(item); if (i >= 0) set.splice(i, 1) } }
  // the requests waiting for a round (not the ones being built)
  // A request held outside the hub for a while (one made together with a demonstration waits for its written account): it is
  // listed with the work in progress, counted as waiting, and a "never mind" can drop it (job.dropped, read when it is released)
  hold(c: Call) {
    const job: Job = { id: `j${++this.jn}`, call: String(c.id || ''), name: c.name, instruction: String(c.args?.instruction || ''), state: 'waiting', at: Date.now(), held: true }
    this.jobs.set(job.id, job)
    this.notifyWaiting()
    return { job, release: () => { this.jobs.delete(job.id); this.notifyWaiting() } }
  }
  waitingCount() { return [...this.jobs.values()].filter(j => j.held).length + this.rounds.reduce((n, r, i) => n + (i === 0 ? (r.started ? r.next.length : 0) : r.items.length + r.next.length) + (r.queue || []).reduce((m, g) => m + g.length, 0), 0) }
  notifyWaiting(note: string | null = null) { this.onWaiting?.({ count: this.waitingCount(), note }) }
  // Everything waiting in the round this job is in, taken out of the queue (a hand off to the background team takes
  // the round, not one request); the others are told it went with this one. Returns their instructions, in order.
  takeWaiting(jobId: string, reason: string) {
    const hit = this.find(jobId)
    if (!hit || (hit.where === 'items' && hit.round.started)) return null
    const { round } = hit
    const set = hit.where === 'items' ? round.items : round.next
    const others = set.filter(i => i !== hit.item)
    for (const i of others) { i.job.dropped = reason; this.pull(round, i); this.finishItem(i, droppedResult(i, reason)) }
    this.notifyWaiting()
    return others.map(i => String(i.args.instruction || ''))
  }
  on(fn: (ev: HubEvent) => void) { this.listeners.add(fn); return () => this.listeners.delete(fn) }
  emit(ev: HubEvent) { for (const fn of this.listeners) { try { fn(ev) } catch {} } }
  call(c: Call): Promise<Result> {
    const id = String(c.id || `c${++this.n}`)
    const name = c.name
    const args = tidyArgs(name, c.args && typeof c.args === 'object' ? c.args : {})
    const via = c.via || 'unknown'
    const received = Date.now()
    const heardAt = typeof c.heard_at === 'number' && Number.isFinite(c.heard_at) ? c.heard_at : null
    const bad = checkCall({ name, args, via })
    this.emit({ type: 'call', id, name, args, via, at: received, ...(heardAt ? { heard_to_call_ms: received - heardAt } : {}) })
    if (bad) return this.settle({ id, name, ok: false, summary: `Not done: ${bad}.` })
    // the same words twice in a breath are one request: an edit, or a change of mind (Gemini Live has been seen to
    // repeat "cancel that" seven times in a second; run each, and a later one could take back a change that landed)
    const dkey = EDIT_NAMES.has(name) ? `${args.instruction}${args.present === true ? ' (shown on screen)' : ''}` : name === 'change_of_mind' ? `change of mind: ${args.words}` : null
    if (dkey != null) {
      const dup = this.dedupe.check(dkey)
      if (dup) {
        return this.settle({ id, name, ...duplicateResult(dup), duplicate: true })
      }
      this.dedupe.begin(dkey)
    }
    const gen = this.gen
    const job: Job | null = EDIT_NAMES.has(name) || name === 'repair' || name === 'escalate' || name === 'demo_fix' || name === 'pictures' ? { id: `j${++this.jn}`, call: id, name, instruction: String(args.instruction || args.error || ''), state: 'waiting', at: received } : null
    if (job) { this.jobs.set(job.id, job); c.onJob?.(job.id) }
    // a change the user asked for (or the ladder's own after its thinking step) is one of a round: see below
    // (every change that merges has a job)
    if (MERGE_NAMES.has(name) && job) {
      const { promise, resolve } = Promise.withResolvers<Result>()
      const item: Item = { id, name, args, via, received, heardAt, job, gen, dkey, promise, resolve }
      this.enqueue(item)
      return item.promise
    }
    const go = async (): Promise<Result> => {
      if (gen !== this.gen && !READ_NAMES.has(name) && !NOW_NAMES.has(name)) return { id, name, ok: false, summary: `Dropped: ${this.cancelReason || 'the session stopped'}; it was not done.` }
      if (job?.dropped) return { id, name, ok: false, summary: `Dropped: ${job.dropped}; it was not done.`, ...(job ? { job: job.id } : {}) }
      if (job) { job.state = 'running'; job.started = Date.now() }
      let r: ExecResult
      try { r = await this.executor({ id, name, args, via, received, heard_at: heardAt, job: job?.id }) }
      catch (e) { r = { ok: false, summary: `Not done: ${messageOf(e).slice(0, 200)}.` } }
      return { id, name, ok: !!r.ok, summary: String(r.summary || ''), ...(r.detail ? { detail: r.detail } : {}), ...(job ? { job: job.id } : {}) }
    }
    const done = () => { if (job) this.jobs.delete(job.id) }
    const voiced = !['typed', 'replay', 'auto', 'unknown'].includes(via)
    if (BURST_NAMES.has(name) && voiced) {
      const b = this.burst.get(name)
      if (b && this.now() - b.at <= this.burstMs) {
        return b.result.then(res => this.settle({ id, name, ok: res.ok, duplicate: true, summary: `That ${name} was just done, a moment ago (${String(res.summary || '').split('\n')[0].replace(/\.$/, '')}). It was not done again; do not call again for it.` }))
      }
    }
    // look, point and think change nothing, and a change of mind acts on the work itself: they run at once, even while a
    // change is in progress
    if (READ_NAMES.has(name)) return go().then(res => this.settle(res))
    if (NOW_NAMES.has(name)) return go().then(res => { this.dedupe.end(dkey, res); return this.settle(res) })
    // anything else (undo, a landing team job, a repair) takes its place on the queue and is a barrier: requests that
    // arrive after it are not merged into a round that runs before it
    this.barrier++; this.barrierSeq++
    const run = this.chain.then(go).then(res => { this.barrier--; done(); return res }, (e: unknown) => { this.barrier--; done(); throw e })
    this.chain = run.catch(() => {})
    if (BURST_NAMES.has(name) && voiced) this.burst.set(name, { at: this.now(), result: run })
    return run.then(res => {
      if (dkey != null) this.dedupe.end(dkey, res)
      return this.settle(res)
    })
  }

  // ----- rounds: the changes asked for while one runs are built together (live/waiting.ts) -----
  // A request joins the last round when that has not started (they start together); when it has started and applied
  // nothing yet, within the restart window (see canRestartRound), it is stopped and starts again with the newcomer in it,
  // once, so nothing is built twice; otherwise the newcomer waits in that round's next set, and the next round builds
  // them all at once. Quick edits keep their own fast path: one that arrives while only quick edits run is a round of
  // its own. The ladder's own change after its thinking step (name escalate) is never merged with the user's requests:
  // it runs as its own round, and the others follow as theirs.
  // Whether the round that is running may be stopped and started again with another request in it: once per round; only
  // before its first edit (the server says so: canRestart, which also holds the time and output limits); never for a
  // round holding a request that asks again or the ladder's own change (the ladder would count the ask twice, or its plan
  // would be gone), and never with such a newcomer.
  canRestartRound(round: Round, item: Item | null = null) {
    const bad = (i: Item) => i.args.repeat === true || i.name === 'escalate'
    const kind = (i: Item) => i.args.present === true
    return !!round.started && !round.restart && !(round.restarts > 0) && !round.items.some(bad) && !(item && bad(item)) && !(item && round.items.some(i => kind(i) !== kind(item))) && !!this.canRestart?.()
  }
  enqueue(item: Item) {
    const last = this.rounds.at(-1)
    const quick = (i: Item) => i.name === 'quick_edit'
    // (a request joins the last round only if no barrier was queued after that round: a change that is not a request, such as
    // an undo or a demonstration's change, keeps its place, and what is spoken after it forms a round after it)
    if (last && last.seq === this.barrierSeq && item.name !== 'escalate') {
      if (!last.started && !last.items.some(i => i.name === 'escalate')) { last.items.push(item); this.notifyWaiting(); return }
      if (last.started && !(quick(item) && last.items.every(quick))) {
        if (this.canRestartRound(last, item)) {
          last.restart = true; last.next.push(item)
          this.onWaiting?.({ count: this.waitingCount(), note: last.noted ? null : 'restart' }); last.noted = true
          this.onStopRunning?.('restarted with a newer request')
          return
        }
        const first = !last.noted && this.waitingCount() === 0
        last.next.push(item)
        this.onWaiting?.({ count: this.waitingCount(), note: first ? 'queued' : null }); last.noted = true
        return
      }
    }
    // a round of its own, in its turn on the queue
    const round: Round = { id: ++this.roundIds, seq: this.barrierSeq, items: [item], next: [], queue: [], started: false, restart: false, n: 0, restarts: 0 }
    this.rounds.push(round)
    this.chain = this.chain.then(() => this.drain(round)).catch(() => {})
    if (this.rounds.length > 1) this.onWaiting?.({ count: this.waitingCount(), note: 'queued' })
  }
  // the groups a set of requests runs as: each of the ladder's own changes alone, first; then the user's requests together
  groupsOf(items: Item[]): Item[][] {
    const esc = items.filter(i => i.name === 'escalate')
    const rest = items.filter(i => i.name !== 'escalate')
    // an answer to show (present) is never built together with a request of the user's own: each kind is a group of its own, the
    // groups in the order their first request was spoken, and an answer is checked against the screen when its group runs
    const ans = rest.filter(i => i.args.present === true), own = rest.filter(i => i.args.present !== true)
    const kinds = [ans, own].filter(g => g.length).sort((a, b) => rest.indexOf(a[0]) - rest.indexOf(b[0]))
    return [...esc.map(i => [i]), ...kinds]
  }
  async drain(round: Round) {
    try {
      round.queue = this.groupsOf(round.items)
      while (round.queue.length) {
        const g = round.queue.shift()
        if (!g) break
        round.items = g
        await this.runRound(round)
        if (round.restart) {   // started again with the requests that arrived before its first edit, once
          round.restart = false; round.items.push(...round.next); round.next = []; round.restarts = (round.restarts || 0) + 1
          round.queue.unshift(round.items)
          continue
        }
        if (!round.queue.length && round.next.length) {
          // the next round: everything that waited, in the order spoken (a fresh round: its own stop and restart count)
          round.queue = this.groupsOf(round.next); round.next = []; round.restarts = 0
        }
      }
    } finally {
      const i = this.rounds.indexOf(round); if (i >= 0) this.rounds.splice(i, 1)
      this.notifyWaiting()
    }
  }
  async runRound(round: Round) {
    // (what the round before it stopped for is not this round's: it was a landed round reported as dropped)
    round.stopped = null; round.stoppedBy = null
    const live: Item[] = []
    for (const it of round.items) {
      const dropped = it.gen !== this.gen ? `${this.cancelReason || 'the session stopped'}` : it.job?.dropped
      if (dropped) this.finishItem(it, droppedResult(it, dropped)); else live.push(it)
    }
    round.items = live
    if (!live.length) return
    const n = round.n = ++this.roundN
    const merged = mergeRound(live)
    for (const it of live) { it.job.state = 'running'; it.job.started = Date.now(); it.job.round = n }
    round.started = true
    this.notifyWaiting()
    const requests = live.map(i => ({ id: i.id, job: i.job?.id, instruction: String(i.args.instruction || '') }))
    this.emit({ type: 'round', n, requests, restarts: round.restarts || 0, at: Date.now() })
    let r: ExecResult
    try { r = await this.executor({ id: live.length > 1 ? `r${n}` : live[0].id, name: merged.name, args: merged.args, via: merged.via, received: live[0].received, heard_at: live[0].heardAt, job: live[0].job?.id, parts: merged.parts, roundId: round.id, restarts: round.restarts || 0, ...(live.length > 1 ? { round: n } : {}) }) }
    catch (e) { r = { ok: false, summary: `Not done: ${messageOf(e).slice(0, 200)}.` } }
    round.started = false
    if (round.restart) return   // (its result is of the stopped attempt: nothing of it was applied)
    const ids = live.map(i => i.id)
    live.forEach((it, k) => {
      // (stopped on its own, or with Stop everything: the change's own answer, "Dropped: ...; nothing changed". A request
      // built together with one that was taken back is told so)
      const stoppedWith = round.stopped && round.stoppedBy !== it && live.length > 1
      // one result line to speak for the round: the first request carries it; the others say it was reported there
      const summary = stoppedWith ? `Dropped: ${round.stopped}; this was built together with a request that was taken back, so it was not done. Ask for it again.`
        : round.stoppedBy === it ? String(r.summary || '')
        : live.length > 1 && k > 0 ? `This was done together with the first request of its round, whose result has the whole outcome: ${firstLineOf(r.summary)} Say nothing more about it.`
        : roundSummary(live.length, String(r.summary || ''))
      this.finishItem(it, { id: it.id, name: it.name, ok: stoppedWith ? false : !!r.ok, summary, detail: { ...(r.detail || {}), round: { n, size: live.length, ids, instructions: requests.map(x => x.instruction) } }, job: it.job?.id })
    })
  }
  finishItem(it: Item, res: Result) {
    if (it.done) return
    it.done = true
    if (it.job) this.jobs.delete(it.job.id)
    if (it.dkey != null) this.dedupe.end(it.dkey, res)
    it.resolve(this.settle(res))
  }
  // stop: calls waiting their turn are dropped; the caller stops the one running (TargetSession.cancel)
  cancel(reason: string) { this.gen++; this.cancelReason = reason; this.burst.clear(); for (const j of this.jobs.values()) j.dropped ||= reason; this.notifyWaiting() }
  settle(res: Result) { this.emit({ type: 'result', ...res, at: Date.now() }); return Promise.resolve(res) }
  idle() { return this.chain }
}
