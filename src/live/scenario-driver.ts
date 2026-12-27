// The replay driver: a scripted stand-in for the live model. It plays a scenario's calls into the hub with their
// timing (bursts, duplicates, overlapping calls, a call arriving mid-edit), exactly as a voice adapter would, and can
// load canned edit model replies so a run needs no model at all. A session transcript (store/transcript.ts) is also a
// scenario: its calls are replayed at their recorded times, with the edit model's recorded replies.
//
// Scenario: { name, mode: 'code' (optional; the only one), edit_model: 'stub' | 'real' | 'recorded', source?, steps: [step...] }
// step:   { call: 'quick_edit' | 'build' | 'edit' | 'undo' | 'new' | 'approve' | 'look' | 'point', args, stub?: text | [text...], judge?: text | [text...] (the check's judge model, stubbed), router?: text (the router's answer, stubbed), wait?: true, delay_ms?, at_ms? }
//         { point: { text?, src?, selector? }, delay_ms?, at_ms? }     the user points at something
//         { pause_ms }                                                 nothing happens for a while
//         { check: { name, script } }   after every call so far has finished, an assertion run in the app frame against
//                                       the rendered app (DOM-level, so the same check scores every target); the script
//                                       gets helpers as h (h.find, h.grid, h.click, h.text, h.pageText, h.wait) and
//                                       returns true when it holds
// A call waits for its result before the next step unless wait is false. delay_ms waits after the previous step;
// at_ms waits until that long after the start.
import type { ServerMessage } from '../protocol.ts'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { EDIT_NAMES, TOOL_NAMES } from './hub.ts'

// A scenario as its file has it (the shape above; checkScenario checks what a run relies on)
type Point = { text?: string, src?: string, selector?: string }
type StepArgs = { instruction?: string, words?: string, [field: string]: unknown }
type Step = { call?: string, args?: StepArgs, stub?: string | string[], ref?: string | string[], judge?: string | string[], router?: string, wait?: boolean, delay_ms?: number, at_ms?: number,
  point?: Point, pause_ms?: number, stub_delay_ms?: number, check?: { name: string, script: string }, target?: string, id?: string }
export type Scenario = { name?: string, mode?: string, edit_model?: string, source?: string | { fixture?: string, [target: string]: string | undefined }, stub_target?: string, target?: string,
  stubs?: Record<string, string | string[]>, steps: Step[] }
// What a call answers, as far as the record and the summary read it (t: the edit's timings, pipeline/edit-session.ts)
type Timings = { tier?: string, model?: string, repair?: unknown, fallback?: unknown, [stage: string]: unknown }
type CallResult = { ok?: boolean, duplicate?: boolean, summary?: string, detail?: { router?: unknown, t?: Timings, usd?: number, tokens_out?: number, target?: string, [field: string]: unknown } }
type Rec = { id: string, name: string | undefined, instruction: string | undefined, router?: unknown, sent_ms: number, took_ms: number, ok: boolean | undefined, duplicate: boolean, summary: string | undefined,
  t: Timings | undefined, usd: number | undefined, tokens_out: number | undefined, target: string | undefined }
type Check = { name: string, ok: boolean, detail?: string }
type DriverIO = {
  call(c: { id: string, name: string | undefined, args: StepArgs, via: string }): Promise<CallResult>, toPage(m: ServerMessage): void,
  stubs: { add(instruction: unknown, replies: string[]): void }, setStubOnly(on: boolean): void, setStubDelay?(ms: number): void,
  point(p: Point): Promise<unknown>, target?(kind: string): void, check?(name: string, script: string): Promise<{ ok?: boolean, detail?: string }>,
}
// an edit call (a step past the others may have no call at all)
const isEdit = (name: string | undefined) => !!name && EDIT_NAMES.has(name)

// Per-target material for scenarios. Checks are written against the rendered page, so one scenario scores every
// target; what differs is the starting document (a fixture, scenarios/fixtures/<target>/<name>.*) and, for stubbed
// runs, each edit model reply (inline "stub" is the React reply; "ref" names a reply in scenarios/stubs/<target>.mjs).
const SCENARIOS = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'scenarios')
const STUBS: Record<string, Record<string, string>> = {}
for (const f of fs.existsSync(path.join(SCENARIOS, 'stubs')) ? fs.readdirSync(path.join(SCENARIOS, 'stubs')) : []) {
  const m = /^([a-z]+)\.mjs$/.exec(f)
  if (m) STUBS[m[1]] = (await import(pathToFileURL(path.join(SCENARIOS, 'stubs', f)).href)).default
}
export function fixture(target: string, name: string) {
  const dir = path.join(SCENARIOS, 'fixtures', target)
  if (!/^[a-z0-9-]+$/.test(name) || !fs.existsSync(dir)) return null
  const f = fs.readdirSync(dir).find(x => x.replace(/\.[a-z]+$/, '') === name)
  return f ? fs.readFileSync(path.join(dir, f), 'utf8') : null
}
// the scenario as one target plays it: its starting document and its stubbed replies
export function resolveScenario(sc: Scenario, target: string) {
  const out = { ...sc, steps: sc.steps.map(st => ({ ...st })) }
  // inline replies and a source string belong to one target: React's in the shipped scenarios, the recording
  // target's in a transcript
  const own = (sc.stub_target || 'react') === target
  const src = sc.source
  if (src && typeof src === 'object') {
    if (src.fixture) { const f = fixture(target, src.fixture); if (f == null) return { error: `no fixture ${src.fixture} for ${target}` }; out.source = f }
    else if (target in src) out.source = src[target]
    else return { error: `no starting document for ${target}` }
  } else if (typeof src === 'string' && src !== 'starter' && !own) return { error: `this scenario starts from a ${sc.stub_target || 'react'} document; no ${target} version` }
  for (const st of out.steps) {
    if (!isEdit(st.call)) continue
    if (own && st.stub != null) continue
    const refs = st.ref == null ? null : Array.isArray(st.ref) ? st.ref : [st.ref]
    const lib = STUBS[target] || {}
    if (refs) { const got = refs.map(r => lib[r]); if (got.some(g => g == null) && sc.edit_model !== 'real') return { error: `no ${target} stub ${refs.find((r, i) => got[i] == null)}` }; st.stub = got.length === 1 ? got[0] : got }
    else if (!own && st.stub != null) delete st.stub
  }
  return { scenario: out }
}

const sleep = (ms: number) => new Promise(r => setTimeout(r, Math.max(0, ms)))

export function checkScenario(s: { mode?: unknown, steps?: unknown } | null | undefined) {
  if (!s || typeof s !== 'object' || !Array.isArray(s.steps)) return 'a scenario needs steps'
  if (s.steps.length > 500) return 'too many steps'
  if (s.mode && s.mode !== 'code') return 'page mode ("dom") was removed; only code scenarios run'
  for (const st of s.steps) {
    if (!st || typeof st !== 'object') return 'bad step'
    if (st.call && !(TOOL_NAMES.has(st.call) || st.call === 'edit')) return `unknown call ${String(st.call).slice(0, 30)}`
    if (st.check && (typeof st.check.script !== 'string' || !st.check.name)) return 'a check needs a name and a script'
    if (st.target != null && (typeof st.target !== 'string' || !/^[a-z]+$/.test(st.target))) return 'a target is a kind of app'
    if (!st.call && !st.point && !st.check && !st.target && st.pause_ms == null && st.stub_delay_ms == null) return 'a step is a call, a point, a check, a kind switch or a pause'
    if (st.ref != null && ![st.ref].flat().every(r => typeof r === 'string' && /^[a-z0-9-]+$/.test(r))) return 'a ref is a stub name'
  }
  return null
}

// A transcript file (JSON Lines from SessionLog) as a scenario: calls at their recorded times, pointing as it
// happened, and the edit model's recorded replies as stubs (code mode) so the run is the same without a model.
export function scenarioFromTranscript(text: string, name = 'transcript'): Scenario {
  const lines = String(text).split('\n').filter(Boolean).map(l => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  const start = lines.find(l => l.kind === 'start') || {}
  const steps: Step[] = []
  const replies = new Map<string | undefined, string[]>()   // call id -> model replies in order
  let lastCall: Step | null = null
  for (const l of lines) {
    if (l.kind === 'call' && l.via !== 'auto') { lastCall = { call: l.name, args: l.args || {}, at_ms: l.t, wait: false, id: l.id }; steps.push(lastCall) }
    else if (l.kind === 'model' && lastCall && !l.stub) { const r = replies.get(lastCall.id) || []; r.push(l.text); replies.set(lastCall.id, r) }
    else if (l.kind === 'target' && typeof l.target === 'string') steps.push({ target: l.target, at_ms: l.t })
    else if (l.kind === 'pointed' && Array.isArray(l.points)) for (const p of l.points.slice(-1)) steps.push({ point: { src: p.line ? String(p.line) : undefined, text: p.label }, at_ms: l.t })
  }
  for (const s of steps) if (s.id) { const r = replies.get(s.id); if (r?.length) s.stub = r; delete s.id }
  return { name, mode: start.mode || 'code', ...(start.target ? { target: start.target, stub_target: start.target } : {}), edit_model: [...replies.values()].length ? 'recorded' : 'real', steps }
}

export function loadScenario(file: string) {
  const text = fs.readFileSync(file, 'utf8')
  return file.endsWith('.jsonl') ? scenarioFromTranscript(text, file.split('/').pop()) : JSON.parse(text)
}

// io: { call({id,name,args,via}) -> Promise<result>, point(p) -> Promise, target(kind), stubs: Stubs, setStubOnly(bool), toPage(msg), log }
export class ReplayDriver {
  declare checks: Check[]; declare cid: string | undefined; declare done: boolean | undefined; declare io: DriverIO; declare notes: { at: number, text: string }[]; declare results: Rec[]
  declare s: Scenario; declare stopped: boolean
  constructor(scenario: Scenario, io: DriverIO) { this.s = scenario; this.io = io; this.results = []; this.checks = []; this.notes = []; this.stopped = false }
  // the silent context a voice model would get (what is pointed at, errors after a change), kept for tests
  note(text: unknown) { if (this.notes.length < 200) this.notes.push({ at: Date.now(), text: String(text).slice(0, 400) }) }
  stop() { this.stopped = true }
  announce(text: unknown) { this.note(`[background report] ${text}`) }
  async run() {
    const s = this.s
    const t0 = Date.now()
    const pending: Promise<Rec>[] = []
    const stubbed = s.edit_model === 'stub' || s.edit_model === 'recorded'
    this.io.setStubOnly(s.edit_model === 'stub')
    // canned replies for requests no step names (a request the router writes itself, such as an amended one)
    if (stubbed && s.stubs && typeof s.stubs === 'object') for (const [k, v] of Object.entries(s.stubs)) this.io.stubs.add(k, [v].flat())
    let i = 0
    for (const st of s.steps) {
      if (this.stopped) break
      if (st.at_ms != null) await sleep(t0 + st.at_ms - Date.now())
      if (st.delay_ms) await sleep(st.delay_ms)
      if (st.pause_ms) { await sleep(st.pause_ms); continue }
      // stubbed replies streamed slowly, so a change is still running when the next step comes (tests of stopping)
      if (st.stub_delay_ms != null) { this.io.setStubDelay?.(st.stub_delay_ms); continue }
      if (st.point) { await this.io.point(st.point); continue }
      // a kind switch, as the page's selector makes it: what is running is stopped (server.ts setTarget)
      if (st.target) { this.io.target?.(st.target); continue }
      if (st.check) {
        await Promise.all(pending)
        const r = this.io.check ? await this.io.check(st.check.name, st.check.script) : { ok: false, detail: 'checks need a page' }
        const rec: Check = { name: st.check.name, ok: !!r.ok, ...(r.detail ? { detail: r.detail } : {}) }
        this.checks.push(rec)
        this.io.toPage({ type: 'replay.check-result', ...rec })
        continue
      }
      const args: StepArgs = st.args || {}
      if (stubbed && st.stub != null && isEdit(st.call)) this.io.stubs.add(args.instruction, Array.isArray(st.stub) ? st.stub : [st.stub])
      // the judge model's canned answers for this request ("NO: ..."), when the check asks it
      if (stubbed && st.judge != null && isEdit(st.call)) this.io.stubs.add(`judge: ${args.instruction}`, Array.isArray(st.judge) ? st.judge : [st.judge])
      // the router's canned answer for this build or change of mind (pipeline/router.ts grammar)
      if (stubbed && st.router != null) this.io.stubs.add(`router: ${args.instruction || args.words}`, [st.router])
      const id = `r${++i}`
      const sent = Date.now()
      const p = this.io.call({ id, name: st.call, args, via: 'replay' }).then(res => {
        const rec: Rec = { id, name: st.call, instruction: args.instruction ?? args.words, ...(res.detail?.router ? { router: res.detail.router } : {}), sent_ms: sent - t0, took_ms: Date.now() - sent, ok: res.ok, duplicate: !!res.duplicate, summary: res.summary, t: res.detail?.t, usd: res.detail?.usd, tokens_out: res.detail?.tokens_out, target: res.detail?.target }
        this.results.push(rec)
        return rec
      })
      pending.push(p)
      if (st.wait !== false) await p
    }
    await Promise.all(pending)
    this.io.setStubOnly(false)
    const summary = summarize(this.results, this.checks)
    this.io.toPage({ type: 'replay.done', name: s.name, summary, results: this.results, checks: this.checks, notes: this.notes })
    return { summary, results: this.results, checks: this.checks, notes: this.notes }
  }
}

const median = (a: number[]) => { if (!a.length) return null; const b = [...a].sort((x, y) => x - y); const m = b.length >> 1; return b.length % 2 ? b[m] : Math.round((b[m - 1] + b[m]) / 2) }
// median and worst of each stage, over the edits that ran (not the dropped duplicates)
const STAGES = ['first_token_ms', 'first_edit_ms', 'first_paint_ms', 'model_done_ms', 'applied_ms', 'compile_ms', 'paint_ms', 'page_roundtrip_ms', 'rendered_ms', 'total_ms']
function stages(edits: { t: Timings }[]) {
  const out: Record<string, { median: number | null, worst: number }> = {}
  for (const k of STAGES) {
    const v = edits.map(r => r.t[k]).filter(x => typeof x === 'number')
    if (v.length) out[k] = { median: median(v), worst: Math.max(...v) }
  }
  return out
}
export function summarize(results: Rec[], checks: Check[] = []) {
  const edits = results.filter((r): r is Rec & { t: Timings } => isEdit(r.name) && !r.duplicate && !!r.t)
  const out: Record<string, unknown> & { usd: number } = { calls: results.length, edits: edits.length, duplicates_dropped: results.filter(r => r.duplicate).length, failed: results.filter(r => !r.ok && !r.duplicate).length,
    usd: +results.reduce((a, r) => a + (r.usd || 0), 0).toFixed(5), ...(checks.length ? { checks_passed: checks.filter(c => c.ok).length, checks: checks.length } : {}),
    repairs: edits.filter(r => r.t.repair).length, fallbacks: edits.filter(r => r.t.fallback).length, ...stages(edits) }
  // by tier: how many went where, and their own timings
  const tiers = [...new Set(edits.map(r => r.t.tier).filter((t): t is string => !!t))]
  if (tiers.length) out.by_tier = Object.fromEntries(tiers.map(t => { const e = edits.filter(r => r.t.tier === t); return [t, { edits: e.length, model: e[0].t.model, ...stages(e) }] }))
  return out
}
