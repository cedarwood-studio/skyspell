// The tool executor behind a connection's hub: what each tool a live model, the typed box or the pipeline calls does, on
// this connection's app of the current kind. Moved out of connection() in server.ts (docs/connection-split-plan.md,
// step 7) with the bodies as they were; ctx supplies what they used to reach from there. In front of the table of
// tools, as before: the check that the page has connected its app, an answer to show (present) and the escalation
// ladder for a request the user made. withNotice stays in server.ts, in front of this.
import { EDIT_NAMES } from '../live/hub.ts'
import type { ExecCall, ExecResult, Hub } from '../live/hub.ts'
import { PictureLook } from '../pipeline/picture.ts'
import { runLadder, SHOWN, retryable, firstLine } from '../pipeline/escalate.ts'
import type { LadderDeps, LadderResult } from '../pipeline/escalate.ts'
import { presentDecision, FAILED_NOTE } from '../pipeline/present.ts'
import { researchedAnswer } from '../pipeline/researched.ts'
import type { Researched } from '../pipeline/researched.ts'
import type { Activity } from '../pipeline/activity.ts'
import type { createRouting } from '../pipeline/router-run.ts'
import type { Team } from '../agents/team.ts'
import { TALK_MAX, correctionNote } from '../agents/think.ts'
import type { ThinkPort } from '../agents/think.ts'
import type { TargetSession } from '../pipeline/edit-session.ts'
import type { LoadedConfig } from '../config/types.ts'
import type { ServerMessage } from '../protocol.ts'
import { clock } from '../clock.ts'
import { DEMO_REQUEST } from './demo-run.ts'
import type { Spend } from './spend.ts'
import type { readKey as ReadKey } from './keys.ts'
import type { Conn } from './connection.ts'
import type { Prefs } from '../locale.ts'

// the callers whose requests go through the escalation ladder: the voices and the typed box (the user), not the
// pipeline's own calls ('auto') or a scripted replay
export const LADDER_VIA = new Set<string | undefined>(['google', 'openai', 'typed'])
// the lines the ladder shows that say what the editor is doing, not what came of it: the page keeps them in the working line
// under Talk, where they go with the work, instead of raising a notice (the stop and the question are outcomes)
const PROGRESS = new Set([SHOWN.first, SHOWN.strong, SHOWN.auto, SHOWN.think, SHOWN.team, SHOWN.pending, SHOWN.demo, SHOWN.joined])

// the team as the ladder and the router reach it (teamPort in server.ts)
type TeamPort = { readonly on: boolean, handOff: NonNullable<LadderDeps['team']>['handOff'] }
// a finished background job's new version, waiting to land (landing in server.ts)
type Landing = { j: any, source: string, secs: number }
// a tool's handler: one call in, its result out
type Tool = (call: ExecCall) => ExecResult | Promise<ExecResult>

// ctx: the connection object C, the per-process cfg, spend, readKey, nameApps and approveCode; the connection's hub, team,
// teamPort, thinker, routing, activity, the landings waiting, the demonstrations' changes (demoRuns), the words asked
// (asked) and its helpers. It owns the look tool's pictures and the ladder's held options (escalations, escalateN).
export function createTools({ C, cfg, spend, readKey, nameApps, approveCode, hub, team, teamPort, thinker, routing, activity, landing, demoRuns, asked, toPage, notify, report, log, keep, dropImage, dropFiles, voiceOn, workNow, setConventions, today }: {
  C: Conn, cfg: LoadedConfig, spend: Spend, readKey: typeof ReadKey, nameApps: () => void,
  approveCode: (code: TargetSession, note: unknown, savedId?: string | null) => ExecResult,
  hub: Hub, team: Team, teamPort: TeamPort, thinker: ThinkPort, routing: ReturnType<typeof createRouting>, activity: Activity,
  landing: Map<string, Landing>, demoRuns: Map<string, { account: string, call?: { name: string, args: Record<string, unknown> } }>,
  asked: Map<string, { words?: string }>, toPage: (m: ServerMessage) => void, notify: (text: string, long?: boolean) => void,
  report: (text: string) => void, log: (text: string) => void, keep: (note?: string) => void, dropImage: (id: string | null) => void,
  dropFiles: (id: string | null) => void, voiceOn: () => boolean, workNow: () => string,
  setConventions: (change: { units?: unknown, clock?: unknown }) => Prefs,
  // the user's date (YYYY-MM-DD in their time zone, src/locale.ts)
  today?: () => string,
}) {
  // the look tool's pictures of the app (pipeline/picture.ts)
  const pictures = new PictureLook({ cfg, spend, readKey, activity })
  // the executor behind the hub: everything runs on the server, on this connection's document for the current kind
  // a lookup that returns is followed by a reminder of what the voice model asked the builder for meanwhile (agents/think.ts)
  const withCorrectionNote = async <R extends ExecResult>(p: Promise<R>) => { const r = await p; return r?.ok ? { ...r, summary: `${r.summary}${correctionNote(C.sentBuilds, Date.now())}` } : r }
  const escalations = new Map(); let escalateN = 0
  // the app on screen: exec has checked that there is one, and C.code never goes back to null once the page has said hello
  const app = (): TargetSession => { if (!C.code) throw new Error('the page has not connected its app'); return C.code }
  // a request the user made goes through the escalation ladder (pipeline/escalate.ts): a repeat of the last intent gets a
  // different approach, and a fast attempt that failed outright goes up at once. The pipeline's own calls (a
  // screenshot rebuilt, a correction restarted) and scripted replays go straight to the pipeline.
  // the escalation ladder's dependencies for one call (pipeline/escalate.ts runLadder)
  const ladderDeps = (call: ExecCall): LadderDeps => ({ code: app(), team: teamPort.on ? { on: true, busy: () => !!team.current, handOff: teamPort.handOff } : null,
        show: text => toPage({ type: 'code.note', text, ...(PROGRESS.has(text) ? { progress: true } : {}) }), notify: text => notify(text),
        // (the cast: a call with no job finds none)
        stopped: () => hub.jobs.get(call.job as string)?.dropped || null,
        log: rec => C.slog?.write(rec),
        // the daily stop for a strong call, asked before a rung starts (it is asked again by the call itself)
        budget: () => spend.check(cfg.code_tiers.strong.provider, 0.01),
        current: () => app(),
        // (Stop everything since the thinking step started: its change is not made)
        abandoned: since => (C.stoppedAt || 0) >= since,
        // the thinking step runs off the edit queue; the change it leads to is one of its own, in turn on the queue
        later: fn => { Promise.resolve().then(fn).catch(e => log(`escalation: ${String(e?.message || e).slice(0, 160)}`)) },
        enqueue: (instruction, opts) => { const key = `e${++escalateN}`; escalations.set(key, opts); return hub.call({ name: 'escalate', args: { instruction, key }, via: 'auto' }) },
        report: (text, r, flags: any = {}) => { toPage({ type: 'code.note', text: String(text).split('\n')[0].slice(0, 300), ...(flags.budget ? { budget: true } : {}) }); report(r ? `${text}\n${r.summary.split('\n').slice(1).join('\n')}`.trim() : text) },
        // the thinking step, listed with the work in progress so a change of mind can stop it (pipeline/router-run.ts)
        pend: job => { const k = C.pendingThink = { id: `k${++escalateN}`, instruction: job.instruction, at: Date.now(), cancel: (reason: string) => { job.cancelled = reason; if (C.ladderThinking) thinker.cancel(reason) } }; return () => { if (C.pendingThink === k) C.pendingThink = null } },
        // (the thinking tool gets what a think call about the app gets: the outline, the source, the attached text
        // files and the recent conversation, fenced as data; never a picture)
        think: async q => {
          C.ladderThinking = true
          try {
            const r: any = await thinker.ask({ ...q, talk: C.talk.slice(-TALK_MAX), outline: app().outline?.text || '', source: app().source || '', files: C.files, purpose: 'diagnose' })
            return { ok: !!r.ok, answer: r.ok ? String(r.detail?.think?.answer || '') : '' }
          } finally { C.ladderThinking = false }
        } })
  const exec = async (call: ExecCall): Promise<ExecResult> => {
    if (!C.code) return { ok: false, summary: 'The page has not connected its app yet.' }
    // An answer to show next to a spoken one (pipeline/present.ts). Checked here, when it runs (never when it was asked: a round that is
    // being built may be the user's own app by then): only on a blank page or over an answer shown before, never over the
    // user's own app, and not beyond escalate.present_max_per_session; refused, it is answered aloud only, and is not a
    // change (nothing landed). It is outside the escalation ladder: no asks, no thinking or team rung; one more try on the
    // fast builder when it failed outright, a strong retry when its data did not load (below), three tries at most in all,
    // then it gives up quietly (the spoken answer stands).
    if (EDIT_NAMES.has(call.name) && call.args.present === true) {
      const d = presentDecision({ blank: app().isFirstVersion(), answerApp: app().isAnswerApp() })
      const cap = cfg.escalate?.present_max_per_session ?? 30
      if (!d.ok) return { ok: true, summary: d.summary, detail: { pending: true, present: { refused: d.why } } }
      if ((C.presentN || 0) >= cap) return { ok: true, summary: `Not shown on screen: ${cap} answers have been shown in this session, which is the limit. Answer aloud only.`, detail: { pending: true, present: { refused: 'the limit per session' } } }
      C.presentN = (C.presentN || 0) + 1
      // (the casts here: the hub's checkCall and tidyArgs have made an edit's instruction a string, and facts a string or nothing)
      const a = call.args, followUp = a.follow_up === true && !app().isFirstVersion()
      const opts = { received: call.received, heard_at: call.heard_at, tool: followUp ? 'quick_edit' : 'build', present: { facts: (a.facts as string | undefined) || '', followUp } }
      const dropped = () => !!hub.jobs.get(call.job as string)?.dropped
      // (three builds at most in all: tries counts the builds made; a lookup that found nothing built nothing)
      let tries = 0
      // Research first (pipeline/researched.ts), only with a thinking backend on: when the voice model knows no service
      // without a key for this data (research), or as the second attempt when the app could not get its data. Its data
      // stays with the retries below, so a retry after a failed build does not go back to fetching.
      const research = thinker.T.enabled
      let researchedTried = false, kept: Researched | undefined
      const researched = async () => {
        researchedTried = true
        const out = await researchedAnswer({ today: today?.(), instruction: a.instruction as string, context: (a.facts as string | undefined) || '', talk: C.talk.slice(-TALK_MAX), thinker,
          note: text => toPage({ type: 'code.note', text, progress: true }),
          edit: present => { kept = present.researched; tries++; return app().edit(a.instruction as string, { ...opts, tool: 'build', present }) } })
        return out
      }
      // what failed, as the ladder's automatic retry tells it (pipeline/escalate.ts retryBlock, auto)
      const auto = (res: ExecResult) => firstLine(res.summary).replace(/^Nothing (changed|shown): /, '')
      const again = (res: ExecResult, tier: string, reason: string, after?: 'source' | 'last') => {
        log(`present: ${reason}`)
        C.slog?.write({ kind: 'escalation', approach: tier, automatic: true, present: true, why: reason })
        tries++
        const present = after ? { ...opts.present, followUp: false, after, failed: String(res.detail?.requests || '') } : { ...opts.present, followUp: false, ...(kept ? { researched: kept } : {}) }
        return app().edit(a.instruction as string, { ...opts, tool: 'build', present, escalate: { tier, reason: `nothing built yet: an answer to show (${reason})`, retry: { earlier: [], wrong: '', auto: auto(res) } } })
      }
      let r: LadderResult
      if (a.research === true && research) r = await researched()
      else { tries++; r = await app().edit(a.instruction as string, opts) }
      if (retryable(r) && !dropped() && r.detail?.failed !== 'present') r = await again(r, 'builder', 'once more on the fast builder, after a failure')
      // An answer whose page could not get its data: looked up on the web and built with the data written in (when the
      // thinking tool is on and that was not tried yet), else, with the thinking tool off, the strong model, told which
      // requests failed, fixes them or uses another source, or builds it without a fetch (labeled as from memory). If that
      // does not come up either, or the lookup found nothing, a last try with no fetch at all, so the user is not left with
      // nothing on screen.
      if (!r.ok && r.detail?.failed === 'present' && !dropped() && tries < 3) {
        toPage({ type: 'code.note', text: SHOWN.auto, progress: true })
        if (research && !researchedTried) r = await researched()
        else if (!researchedTried) r = await again(r, 'strong', 'its data did not load: the strong model, with what failed', 'source')
        if (!r.ok && r.detail?.failed === 'present' && !dropped() && tries < 3) r = await again(r, 'builder', 'its data did not load again: without a fetch', 'last')
      }
      return r.ok || r.detail?.failed === 'present' ? r : { ...r, summary: `${String(r.summary).split('\n')[0]}\n${FAILED_NOTE}` }
    }
    if (EDIT_NAMES.has(call.name) && LADDER_VIA.has(call.via)) {
      const a = call.args
      // a round that was stopped before it applied anything and starts again plans as it did the first time: the
      // ladder's streak is put back to what it was before the round (live/hub.ts, restarts)
      // (the cast: a round never started again has no count, and undefined > 0 is false)
      if ((call.restarts as number) > 0 && C.roundSnap?.id === call.roundId) app().ladder?.restore(C.roundSnap?.snap)
      else C.roundSnap = { id: call.roundId, snap: app().ladder?.snapshot() }
      // (the casts: the hub's checkCall and tidyArgs have made instruction a string, facts a string or nothing, and each
      // part's repeat flag a boolean or nothing)
      return runLadder(ladderDeps(call),
      { instruction: a.instruction as string, tool: call.name, ...(a.present === true ? { present: true, facts: (a.facts as string | undefined) || '' } : {}), flagged: typeof a.repeat === 'boolean' ? a.repeat : undefined, wrong: String(a.what_was_wrong || ''), words: call.parts && call.parts.length > 1 ? call.parts.map(p => asked.get(p.id)?.words || '').filter(Boolean).join(' ') : asked.get(call.id)?.words || '', parts: call.parts && call.parts.length > 1 ? call.parts.map(p => ({ instruction: p.instruction as string, flagged: p.flagged as boolean | undefined })) : undefined, received: call.received, heard_at: call.heard_at })
    }
    // (a name the hub lets through and no tool here handles; checkCall refuses every such name today)
    const tool = Object.hasOwn(TOOLS, call.name) ? TOOLS[call.name] : null
    return tool ? tool(call) : { ok: false, summary: `Unknown tool ${call.name}.` }
  }
  // a demonstration's change: with the words the user said or typed after it began (they are the request, and the
  // account is what was wrong), or alone, with a request to fix what it shows. It is a call of its own on the queue
  // (never merged into other requests), made once the account is written: see callWithDemo
  function demoFixTool(call: ExecCall) {
    const run = demoRuns.get(String(call.args.key)); demoRuns.delete(String(call.args.key))
    if (!run) return { ok: false, summary: 'Nothing to do.' }
    const a = run.call?.args || {}
    return runLadder(ladderDeps(call), { instruction: run.call ? String(a.instruction) : DEMO_REQUEST, tool: run.call?.name || 'build', flagged: true, wrong: String(a.what_was_wrong || ''), words: '', received: call.received, heard_at: call.heard_at ?? null, demo: run.account })
  }
  // (the casts: the hub's checkCall and tidyArgs have made an edit's instruction a string, and facts a string or nothing)
  function editTool(call: ExecCall) { return app().edit(call.args.instruction as string, { received: call.received, heard_at: call.heard_at, tool: call.name, ...(call.args.present === true ? { present: { facts: (call.args.facts as string | undefined) || '' } } : {}) }) }
  // the ladder's change after its thinking step (pipeline/escalate.ts); its options (the retry context, the advice) are held
  // here, not in the call, so the session record keeps neither the advice nor the attempts
  function escalateTool(call: ExecCall) {
    const opts = escalations.get(String(call.args.key)); escalations.delete(String(call.args.key))
    if (!opts) return { ok: false, summary: 'Nothing to do.' }
    return app().edit(String(call.args.instruction || ''), opts)
  }
  function undoTool(call: ExecCall) { return app().undo() }
  function redoTool(call: ExecCall) { return app().redo() }
  async function newTool(call: ExecCall) {
    const r = await app().fresh(); C.slog?.write({ kind: 'new' })
    // a new app starts clean: a screenshot kept with the old app, or one still waiting for a request, is dropped
    // (its file deleted, its thumbnail gone), so it is never sent to the model host for an app it has nothing to do with
    const shot = C.shots.size > 0 || Object.values(C.codes).some(s => s.pendingImage || s.refImage)
    if (shot) dropImage(null)
    const data = C.files.length > 0
    if (data) dropFiles(null)
    notify(`The app was cleared; it is empty now. Earlier requests no longer apply.${shot ? ' The screenshot is gone too.' : ''}${data ? ' The attached files are gone too.' : ''}`)
    return r
  }
  function approveTool(call: ExecCall) { app()._ladder?.reset('approved'); keep(String(call.args.note || '')); const r = approveCode(app(), call.args.note, C.saveIds[app().target.name]); nameApps(); return r }
  // what is running goes with what the app shows, so "check in with the back end" has an answer
  // (with a picture when asked: pipeline/picture.ts; never handed to the thinking tool)
  async function lookTool(call: ExecCall) { const r = await pictures.look({ code: app(), args: call.args, via: call.via, driver: call.via === 'typed' && C.conductor && !voiceOn() ? C.conductor : C.driver, callId: call.id }); return { ...r, summary: `${r.summary}\n${workNow()}` } }
  function pointTool(call: ExecCall) { return app().pulse(String(call.args.target || '')) }
  function repairTool(call: ExecCall) { return app().lateRepair(String(call.args.error || '')) }
  // real pictures for the random placeholder photos a change left (pipeline/lookup.ts), only while that change is still on screen
  function picturesTool(call: ExecCall) { return app().replacePlaceholders() }
  // the units or clock the user asked for, kept for the install (server/conventions-store.ts); the next change to the app,
  // the next lookup and every later session use them
  function conventionsTool(call: ExecCall) {
    const p = setConventions({ units: call.args.units, clock: call.args.clock })
    return { ok: true, summary: `Kept from now on: ${p.units ? (p.units === 'us' ? 'US units (°F, miles, pounds)' : 'metric units (°C, kilometers, kilograms)') : 'units as the browser implies'}, ${p.clock ? `a ${p.clock}-hour clock` : 'the clock as the browser implies'}. The next change to the app uses them; nothing on screen changed yet.` }
  }
  function changeOfMindTool(call: ExecCall) { return routing.changeOfMind(String(call.args.words || '')) }
  // the thinking tool (agents/think.ts): the question, the voice model's context, the recent conversation
  function thinkTool(call: ExecCall) {
    return withCorrectionNote(thinker.ask({ question: String(call.args.question), context: String(call.args.context || ''), talk: C.talk.slice(-TALK_MAX),
      // (a question about the app gets its whole context: outline, source and attached text files, fenced as data; never
      // a picture. By design: the thinking tool needs the full app context to give a useful answer)
      ...(call.args.about_the_app ? { outline: app().outline?.text || '', source: app().source || '', files: C.files } : {}) }))
  }
  async function landTool(call: ExecCall) {
    const got = landing.get(String(call.args.job)); landing.delete(String(call.args.job))
    if (!got) return { ok: false, summary: 'Nothing to land.' }
    const { j, source, secs } = got
    if (app() !== j.code) return { ok: false, summary: `The background job "${j.title}" finished, but the app on screen is now another one, so it was not applied.` }
    const r = await app().landTeam(source, j)
    if (r.ok && j.image) app().clearImage(j.image.id)   // (the session was shown it)
    // the wait is counted from the hand-off, the moment the user asked; a job that waited for room says so (the
    // run alone was once reported as the whole wait: 17 s for a 137 s wait)
    const waited = j.started ? j.started - j.at : 0
    const t = `${clock(secs * 1000)}${waited >= 5000 ? ` (${clock(waited)} waiting for the machine to have room, then ${clock(secs * 1000 - waited)} running)` : ''}`
    return { ...r, summary: r.ok ? `The background job "${j.title}" is done after ${t} and is on screen now. Undo takes it back. ${r.summary}` : `The background job "${j.title}" finished after ${t}, but it could not be applied: ${r.summary}` }
  }
  // one handler per tool; an edit tool goes here only when neither the present nor the ladder decision above took it
  const TOOLS: Record<string, Tool> = {
    demo_fix: demoFixTool,
    quick_edit: editTool,
    build: editTool,
    edit: editTool,
    escalate: escalateTool,
    undo: undoTool,
    redo: redoTool,
    new: newTool,
    approve: approveTool,
    look: lookTool,
    point: pointTool,
    repair: repairTool,
    pictures: picturesTool,
    change_of_mind: changeOfMindTool,
    set_conventions: conventionsTool,
    think: thinkTool,
    land: landTool,
  }
  return { exec }
}
