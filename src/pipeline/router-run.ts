// The router at work, for one page connection (pipeline/router.ts holds its prompt and grammar).
//
// build: the builder starts at once, speculatively, exactly as without the router; the router reads the request in
// parallel (about a quarter of a second) and only then acts: on HAND_OFF the started build is stopped (before its
// first edit, almost always; any progress shown is put back) and the background team gets the brief; CANCEL lines
// stop running work the new request replaces. DIRECT and QUICK keep the started build (the builder does small
// changes too). So the router adds no time to a direct build, and a router that fails or is slow changes nothing.
// Exception: while nothing is built yet (a fresh page, or after New) a HAND_OFF changes nothing either: the first
// version is always the direct build, and the verdict is only recorded.
//
// change_of_mind: the user's words, the work in progress and the recent changes go to the router, which says what to
// cancel, undo or amend; that is done here, deterministically, and said back to the voice model.
import { streamChat, costOf } from './models.ts'
import type { ChatModel } from './models.ts'
import { ROUTER_SYSTEM, routerPrompt, RouterParser } from './router.ts'
import type { RouterAction, RouterWork, HandOffAction } from './router.ts'
import type { Activity } from './activity.ts'
import type { Config, ModelSettings } from '../config/types.ts'

// A tool call as the hub takes it, and what comes of it (from the hub or the background team)
type Call = { name: string, args: Record<string, unknown>, via?: string, onJob?: (id: string) => void, [field: string]: unknown }
type BuildCall = Call & { args: { instruction: string, present?: unknown } }
type Result = { ok: boolean, summary: string, detail?: Record<string, unknown> }
// What this file uses of the hub (live/hub.ts), the app's TargetSession (pipeline/edit-session.ts), the background team
// (agents/team.ts, through the server's port), the daily stop (server/spend.ts) and a request still being worked out
type RoutingHub = {
  work(): { id: string, name: string, instruction: string, state: string, at: number }[]
  cancelJob(id: string, reason: string): boolean
  call(c: Call): Promise<Result>
  jobs: { has(id: string): boolean }
  takeWaiting?(id: string, reason: string): string[] | null
}
type RoutingSession = {
  stubOnly?: boolean, hovered?: { label: string } | null, points: { label: string }[], outline?: { text?: string } | null, source: string,
  target: { name: string }, imageFor?: (words: string) => unknown, pendingImage?: unknown, isFirstVersion?: () => boolean,
}
type RoutingTeam = {
  on: boolean, job(): { id: string, instruction: string, state?: string, ms: number, status?: string } | null, cancel(reason: string): unknown,
  note(text: string): boolean, handOff(h: { title: string, brief: string, instruction: string }): Promise<Result>,
}
// (loadConfig always sets the router tier, on the instant tier's host and model unless the config sets its own)
type RoutingConfig = Config & { code_tiers: { router: ModelSettings } }
export type RoutingDeps = {
  cfg: RoutingConfig, hub: RoutingHub, activity: Activity, readKey: (cfg: Config, P: ModelSettings) => string | null | undefined,
  spend: { check(provider: string | undefined, usd: number): string | null, add(provider: string | undefined, usd: number, purpose: string): void },
  stubs: { take(instruction: string): string | null | undefined }, code: () => RoutingSession | null, heard: () => string,
  landed: { id: string, instruction: string, at: number }[], log?: (rec: Record<string, unknown>) => void, team: RoutingTeam | null,
  pending?: () => { id: string, instruction: string, at: number, cancel(reason: string): void } | null,
}
type AmendAction = Extract<RouterAction, { action: 'amend' }>
// a router tier with somewhere to send the call (every tier after loadConfig)
const chatModel = (P: ModelSettings): P is ChatModel => typeof P.base_url === 'string' && typeof P.model === 'string'
// a thrown value's message, whatever was thrown
const messageOf = (e: unknown) => (e && typeof e === 'object' && 'message' in e ? e.message : undefined)

const one = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim()
const cap = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '...' : s)
const WHAT: Record<string, string> = { build: 'build', edit: 'build', quick_edit: 'quick edit', repair: 'automatic repair', escalate: 'closer look at a request asked again', demo_fix: 'closer look at what the user showed' }

// deps: { cfg, hub, spend, readKey, stubs, activity, code() -> TargetSession, heard() -> string, landed: [], log(rec),
//         team: null | { job() -> {id, instruction, ms, status} | null, cancel(reason), note(text), handOff(...) } }
export function createRouting(deps: RoutingDeps) {
  const { cfg, hub, spend, readKey, stubs, activity } = deps

  // the work in progress as the router sees it: the hub's changes and the background job
  function work(exclude: string | null = null): RouterWork[] {
    const now = Date.now()
    const w: RouterWork[] = hub.work().filter(j => j.id !== exclude).map(j => ({ id: j.id, what: WHAT[j.name] || j.name, state: j.state, instruction: j.instruction, ms: now - j.at }))
    const t = deps.team?.job()
    if (t) w.push({ id: t.id, what: 'background team', state: t.state || 'running', instruction: t.instruction, ms: t.ms, status: t.status })
    // a request asked again, still being worked out before its change (pipeline/escalate.ts): a change of mind can stop it
    const k = deps.pending?.()
    if (k) w.push({ id: k.id, what: 'closer look (working out what went wrong first)', state: 'running', instruction: k.instruction, ms: now - k.at })
    return w
  }
  const landedNow = () => { const now = Date.now(); return deps.landed.map(c => ({ id: c.id, instruction: c.instruction, ms: now - c.at })) }

  // one router call; onAction(action) for each line as it completes. Returns { actions, first_ms, ms } or { skipped }.
  async function ask(kind: string, words: string, w: RouterWork[], onAction: (action: RouterAction) => void = () => {}): Promise<{ actions: RouterAction[], skipped?: string, first_ms?: number, ms?: number }> {
    const code = deps.code()
    const stub = stubs.take(`router: ${words}`)
    if (stub == null && code?.stubOnly) return { skipped: 'stubbed run with no router reply', actions: [] }
    const P = cfg.code_tiers.router
    const pointed = code ? [...(code.hovered ? [code.hovered.label] : []), ...code.points.map(p => p.label)].filter(Boolean) : []
    const prompt = routerPrompt({ kind, words, heard: deps.heard(), outline: code?.outline?.text || '', lines: code ? code.source.split('\n').length : 0, target: code?.target.name, image: !!(code?.imageFor ? code.imageFor(words) : code?.pendingImage), pointed, work: w, landed: landedNow() })
    const t0 = performance.now()
    let first: number | null = null
    const parser = new RouterParser(a => { if (first == null) first = Math.round(performance.now() - t0); onAction(a) })
    const stop = activity.start('fast', { label: `router: ${cap(one(words), 80)} (${stub != null ? 'stub' : P.model})` })
    let text = ''
    try {
      if (stub != null) { await new Promise(r => setTimeout(r, 30)); text = stub; parser.feed(stub) }
      else {
        const refused = spend.check(P.provider, 0.001)
        if (refused) throw new Error(refused)
        const key = readKey(cfg, P)
        if (!key) throw new Error('no key for the router model')
        if (!chatModel(P)) throw new Error('no base_url or model for the router model')
        const ac = new AbortController()
        const timer = setTimeout(() => ac.abort(), cfg.router_timeout_ms ?? 6000)
        try {
          const r = await streamChat(P, key, [{ role: 'system', content: ROUTER_SYSTEM }, { role: 'user', content: prompt }], d => { text += d; parser.feed(d) }, ac.signal)
          spend.add(P.provider, costOf(cfg, r.usage, P), `router calls (${P.model})`)
        } finally { clearTimeout(timer) }
      }
    } catch (e) {
      // a router that failed or timed out is logged too, with what it had said, so a hand-over can be checked
      deps.log?.({ kind: 'router', input: kind, words: cap(one(words), 300), text: text.slice(0, 3000), error: cap(String(messageOf(e) || e), 160), ms: Math.round(performance.now() - t0), stub: stub != null })
      throw e
    } finally { stop() }
    const actions = parser.end()
    const ms = Math.round(performance.now() - t0)
    deps.log?.({ kind: 'router', input: kind, words: cap(one(words), 300), text: text.slice(0, 3000), first_ms: first ?? ms, ms, stub: stub != null })
    return { actions, first_ms: first ?? ms, ms }
  }

  // stop one piece of work by its id: a change waiting or running, or the background job
  function cancelOne(id: string, reason: string) {
    if (hub.cancelJob(id, reason)) return true
    const k = deps.pending?.()
    if (k && k.id === id) { k.cancel(reason); return true }
    const t = deps.team?.job()
    if (t && t.id === id) { deps.team?.cancel(reason); return true }
    return false
  }
  const describe = (id: string) => { const x = work().find(w => w.id === id); return x ? `"${cap(one(x.instruction), 80)}"` : id }

  // build: started now; the router may stop it and hand off, and may cancel what it replaces
  async function build(c: BuildCall): Promise<Result> {
    if (!cfg.router) return hub.call(c)
    const before = work()
    // (set from callbacks, so held in one object: a plain let would read as still null after them)
    const r: { verdict: string | null, jobId: string | null, handoff: HandOffAction | null, amend: AmendAction | null } = { verdict: null, jobId: null, handoff: null, amend: null }
    // nothing built yet (a fresh page, or after New): the first version is never handed to the background team, however
    // big the request sounds; the direct build that has already started carries on (see below). An answer shown next to a
    // spoken one (present) is the same: a small fast app, never a background job. It is the first version
    // only if no change is waiting or running ahead of it: a second request spoken while the first build runs is
    // built on an app that exists by the time it runs, and is handed off as any later request is.
    const firstVersion = (!!deps.code()?.isFirstVersion?.() && !before.length) || c.args?.present === true
    const started = hub.call({ ...c, onJob: (id: string) => { r.jobId = id } })
    const cancelled: string[] = []
    let res: { skipped?: string, error?: unknown, first_ms?: number, ms?: number }
    try {
      res = await ask('build', c.args.instruction, before, a => {
        if (a.action === 'cancel') for (const id of a.all ? before.map(w => w.id) : a.ids) if (id !== r.jobId && before.some(w => w.id === id) && cancelOne(id, 'replaced by a newer request')) cancelled.push(id)
        if (!r.verdict && ['direct', 'quick', 'hand_off'].includes(a.action)) r.verdict = a.action
        if (a.action === 'hand_off') r.handoff = a
        // a request the router reads as a correction of the background job (AMEND <its id>): a note to the job
        if (a.action === 'amend' && !r.amend && deps.team?.job()?.id === a.id) r.amend = a
      })
    } catch (e) { res = { error: messageOf(e) } }
    const info: { verdict: string, ms?: number, first_ms?: number, error?: string, cancelled?: string[], note?: string, first_version?: boolean, dropped_brief?: string } = { verdict: r.verdict || (res.skipped ? 'skipped' : res.error ? 'failed' : 'none'), ms: res.ms, first_ms: res.first_ms, ...(res.error ? { error: cap(String(res.error), 160) } : {}), ...(cancelled.length ? { cancelled } : {}) }
    const withInfo = (x: Result): Result => ({ ...x, detail: { ...(x.detail || {}), router: info } })
    // a correction of the background job: the job gets the note and the started build is stopped, so the same request
    // is not built twice (once here, once by the team), which would leave a bigger merge when the job lands
    const amend = r.amend, handoff = r.handoff, jobId = r.jobId
    if (amend && !r.verdict && jobId != null && hub.jobs.has(jobId) && deps.team?.note(amend.instruction)) {
      info.verdict = 'amend'
      hub.cancelJob(jobId, 'passed to the background team as a correction')
      await started
      return withInfo({ ok: true, summary: `Passed to the background team as a correction to its job: "${cap(one(amend.instruction), 160)}". It folds it in and lands it with the job; nothing else was started. Tell the user briefly; do not call again for it.`, detail: { team: { id: amend.id, note: true } } })
    }
    // a first version: the verdict stays in the transcript, the direct build carries on and no team job starts. The
    // router's brief is dropped: the build was sent to its model before the router answered (that is what keeps the
    // first version fast), so there is nothing left to put it in; restarting the build for it would cost the seconds
    // this rule saves. The brief is kept in the record only.
    if (handoff && firstVersion) {
      info.note = 'the router said hand off, but nothing was built yet: a first version is never handed to the background team; the direct build carried on'
      info.first_version = true
      if (handoff.brief) info.dropped_brief = cap(one(handoff.brief), 600)
      return withInfo(await started)
    }
    // hand off: only while the started build has not finished (a slow router never undoes a change that landed)
    if (handoff && deps.team?.on && jobId != null && hub.jobs.has(jobId)) {
      // a request waiting with others for the next round hands off the round, not one item: the others, verbatim, go in the
      // brief and the job (they are told so, and not built directly)
      const others = hub.takeWaiting?.(jobId, 'handed to the background team together with this request') || []
      hub.cancelJob(jobId, 'handed to the background team')
      const together = others.length ? `\n\nAsked in the same breath, to be done in the same job (the user's words, in order):\n${others.map((t, i) => `${i + 1}. ${t}`).join('\n')}` : ''
      const out = await deps.team.handOff({ title: handoff.title, brief: (handoff.brief || c.args.instruction) + together, instruction: c.args.instruction + (others.length ? ` (with ${others.length} more)` : '') })
      await started
      return withInfo(out)
    }
    if (handoff) info.note = !deps.team?.on ? 'the background team is off; kept the direct build' : 'hand off came after the build had finished; kept the build'
    return withInfo(await started)
  }

  // change of mind: what the router says to do with the work, done here
  async function changeOfMind(words: string): Promise<Result> {
    const w = work()
    if (!cfg.router) {
      // without the router, a change of mind stops everything that is running
      if (!w.length) return { ok: true, summary: 'Nothing was running, so nothing was stopped.' }
      for (const x of w) cancelOne(x.id, 'the user changed their mind')
      return { ok: true, summary: `Stopped: ${w.map(x => `"${cap(one(x.instruction), 60)}"`).join(', ')}. The app is as it was before.` }
    }
    let res
    try { res = await ask('change', words, w) } catch (e) { return { ok: false, summary: `Could not work out what to stop (${cap(String(messageOf(e)), 120)}); nothing was changed. Ask the user to say it again, or press Stop everything.` } }
    const said: string[] = [], waits: Promise<string>[] = []
    for (const a of res.actions) {
      if (a.action === 'cancel') {
        const ids = a.all ? w.map(x => x.id) : a.ids
        const names = ids.map(describe)
        const done = ids.filter(id => cancelOne(id, 'the user changed their mind'))
        if (done.length) said.push(`Stopped ${names.filter((_, i) => done.includes(ids[i])).join(' and ')}; the app is as it was before ${done.length > 1 ? 'them' : 'it'}.`)
        else said.push('Nothing matching was running.')
      } else if (a.action === 'undo') {
        const newest = deps.landed.at(-1)
        if (!newest || (a.id && a.id !== newest.id)) { said.push('That change is not the newest one, so it was not taken back.'); continue }
        waits.push(hub.call({ name: 'undo', args: {}, via: 'auto' }).then(r => r.summary))
      } else if (a.action === 'amend') {
        const j = hub.work().find(x => x.id === a.id)
        const t = deps.team?.job()
        if (j) {
          hub.cancelJob(j.id, 'replaced by the corrected request')
          said.push(`Restarted "${cap(one(j.instruction), 60)}" as: "${cap(one(a.instruction), 160)}".`)
          const name = j.name === 'quick_edit' ? 'quick_edit' : 'build'
          waits.push(hub.call({ name, args: { instruction: a.instruction }, via: 'auto' }).then(r => r.summary))
        } else if (t && t.id === a.id) {
          deps.team?.note(a.instruction)
          said.push(`Passed the correction to the background team: "${cap(one(a.instruction), 160)}".`)
        } else said.push('What was corrected is no longer running; nothing was changed.')
      } else if (a.action === 'none') said.push(`Nothing was stopped or changed${a.reason ? ` (${cap(a.reason, 120)})` : ''}.`)
    }
    if (!res.actions.length) said.push('Nothing was stopped or changed.')
    const after = await Promise.all(waits)
    return { ok: true, summary: [...said, ...after].join('\n'), detail: { router: { actions: res.actions.map(a => a.action), ms: res.ms, first_ms: res.first_ms } } }
  }

  return { build, changeOfMind, work }
}
