// How an app was made, for its replay (worker/replay-page.mjs plays one; the owner chooses what goes in, see server/server.ts,
// "replay"). Beside each saved app (store/saved.ts), <id>.steps holds every version that landed, in JSON Lines (mode 600,
// removed with its app): when it was asked for and when it landed, the tool, the request as the builder got it, and the
// words that led to it, what the user said or typed since the change before (at most LEAD_MAX characters). After a
// change, the voice's reply is kept too (at most REPLY_MAX): it is offered as a caption, off unless the owner turns it
// on. Nothing else from the conversation is kept here, and none of it leaves this machine unless the owner publishes
// a replay, and then only the captions and versions he left in.
// An app saved before this file existed gets a draft rebuilt from what was kept: its last Undo steps and requests, and,
// where the session transcripts still hold them, when each request was made and the words before it (approximate).
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { REPLAY_MAX_BYTES, LIMITS } from '../../worker/replay-page.mjs'

export const LEAD_MAX = 300, REPLY_MAX = 160
const STEPS_MAX = 400                 // versions kept in one app's file; past it, the oldest after the first go
const STEPS_BYTES = 24 * 1024 * 1024  // the most one app's file holds; past it, the same
const ID = /^[0-9TZ-]{20,30}-[a-z]+$/
// a version as read back (data: the attached files whose data it holds), a voice reply, and an app's history of them
export type Step = { at: number, asked: number, by: string, via: string, instruction: string, words: string, typed: boolean, data?: string[], source: string }
export type Said = { at: number, text: string }
export type Timeline = { versions: Step[], said: Said[], approx?: boolean }
// a version as the server hands it over when it lands (see addStep), and the owner's choice for a replay (as the page sends it, unchecked)
type Landed = { at: number, asked?: number, by?: string, via?: string, instruction?: string, words?: string, typed?: boolean, source?: unknown, before?: unknown, data?: unknown }
type Selection = { from?: number, to?: number, keep?: number[], on?: number[], captions?: Record<number, string>, replies?: number[], reply_text?: Record<number, string> }
// one JSON line as read from a steps file or a session transcript, and one as written to a steps file
type Read = { [field: string]: unknown }
type Written = { k: string, at: number, [field: string]: unknown }
// what one steps file already holds
type Known = { hashes: Set<unknown>, last: unknown, n: number }
const one = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim()
const cut = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 3)}...` : s)
const hash = (s: unknown) => crypto.createHash('sha256').update(String(s)).digest('hex').slice(0, 16)
const file = (dir: string, id: string) => path.join(dir, `${id}.steps`)

// what each app's file already holds (the hashes of its versions, the last one), read once per app
const known = new Map<string, Known>()
function knownFor(dir: string, id: string): Known {
  const f = file(dir, id)
  let k = known.get(f)
  if (k) return k
  k = { hashes: new Set(), last: null, n: 0 }
  for (const e of readLines(f)) if (e.k === 'v') { k.hashes.add(e.h); k.last = e.h; k.n++ }
  known.set(f, k)
  return k
}
function readLines(f: string): Read[] {
  let text = ''
  try { text = fs.readFileSync(f, 'utf8') } catch { return [] }
  const out: Read[] = []
  for (const l of text.split('\n')) { if (!l) continue; try { const e = JSON.parse(l); if (e && typeof e === 'object') out.push(e) } catch {} }
  return out
}
function append(dir: string, id: string, lines: Written[]) {
  fs.appendFileSync(file(dir, id), lines.map(l => JSON.stringify(l) + '\n').join(''), { mode: 0o600 })
}

// Whether an app's source holds data from files the user attached (an app built from a CSV writes its rows into its
// source, so a replay of it publishes them): the names of the files of which enough distinct values (at least five, and
// a fifth of up to 400 sampled) appear in the source, or []. Said to the owner in the draft; never published.
export function dataFrom(source: unknown, files: { name?: unknown, text?: unknown }[] | null | undefined) {
  const src = String(source || ''), out: string[] = []
  for (const f of files || []) {
    const vals = [...new Set(String(f?.text || '').split(/[\r\n,;\t|"{}[\]:]+/).map(x => x.trim()).filter(x => x.length >= 4 && !/^(true|false|null)$/i.test(x)))].slice(0, 400)
    if (!vals.length) continue
    const hit = vals.filter(v => src.includes(v)).length
    if (hit >= Math.min(5, vals.length) && hit / vals.length >= 0.2) out.push(String(f.name || 'a file'))
  }
  return out
}

// a version that landed: { at, asked, by, via, instruction, words, typed, source, before, data }. The first one of an app
// also keeps what was there before it (the empty start, a loaded app), at the time it was asked for. The same source
// as the last one is not a new version.
export function addStep(dir: string, id: string, s: Landed) {
  if (!ID.test(String(id)) || typeof s?.source !== 'string') return false
  const k = knownFor(dir, id)
  const h = hash(s.source)
  if (k.last === h) return false
  const lines: Written[] = []
  if (!k.n && typeof s.before === 'string' && hash(s.before) !== h) {
    const hb = hash(s.before)
    lines.push({ k: 'v', at: s.asked || s.at, by: 'start', h: hb, src: s.before })
    k.hashes.add(hb); k.n++
  }
  const words = cut(one(s.words), LEAD_MAX)
  lines.push({ k: 'v', at: s.at, ...(s.asked ? { asked: s.asked } : {}), by: String(s.by || ''), via: String(s.via || ''), i: cut(one(s.instruction), 300), ...(words ? { w: words } : {}), ...(s.typed ? { typed: true } : {}), ...(Array.isArray(s.data) && s.data.length ? { d: s.data.map(String).slice(0, 20) } : {}), h, ...(k.hashes.has(h) ? {} : { src: s.source }) })
  k.hashes.add(h); k.last = h; k.n++
  append(dir, id, lines)
  bound(dir, id)
  return true
}
// the voice's reply after a change, kept short
export function addReply(dir: string, id: string, at: number, text: unknown) {
  const t = cut(one(text), REPLY_MAX)
  if (!ID.test(String(id)) || !t || !knownFor(dir, id).n) return false
  append(dir, id, [{ k: 'said', at, text: t }])
  return true
}
// past its limits, an app's file keeps its first version and its newest ones
function bound(dir: string, id: string) {
  const f = file(dir, id)
  let size = 0
  try { size = fs.statSync(f).size } catch { return }
  const k = known.get(f)
  if (size <= STEPS_BYTES && (k?.n || 0) <= STEPS_MAX) return
  const { versions, said } = readSteps(dir, id)
  let keep = versions
  while (keep.length > 2 && (keep.length > STEPS_MAX * 0.75 || keep.reduce((a, v) => a + v.source.length, 0) > STEPS_BYTES * 0.6)) keep = [keep[0], ...keep.slice(2)]
  const from = keep[1]?.at ?? 0
  writeAll(dir, id, keep, said.filter(r => r.at >= from))
}
function writeAll(dir: string, id: string, versions: Step[], said: Said[]) {
  const f = file(dir, id)
  const seen = new Set<string>()
  const lines: Written[] = []
  for (const v of versions) {
    const h = hash(v.source)
    lines.push({ k: 'v', at: v.at, ...(v.asked ? { asked: v.asked } : {}), by: v.by, via: v.via, i: v.instruction, ...(v.words ? { w: v.words } : {}), ...(v.typed ? { typed: true } : {}), ...(v.data?.length ? { d: v.data } : {}), h, ...(seen.has(h) ? {} : { src: v.source }) })
    seen.add(h)
  }
  for (const r of said) lines.push({ k: 'said', at: r.at, text: r.text })
  lines.sort((a, b) => a.at - b.at)
  fs.writeFileSync(f + '.tmp', lines.map(l => JSON.stringify(l) + '\n').join(''), { mode: 0o600 })
  fs.renameSync(f + '.tmp', f)
  known.delete(f)
}
// { versions: [{ at, asked, by, via, instruction, words, typed, source }], said: [{ at, text }] }
export function readSteps(dir: string, id: string): { versions: Step[], said: Said[] } {
  const src = new Map<string, string>(), versions: Step[] = [], said: Said[] = []
  if (!ID.test(String(id))) return { versions, said }
  for (const e of readLines(file(dir, id))) {
    if (e.k === 'v' && typeof e.h === 'string') {
      if (typeof e.src === 'string') src.set(e.h, e.src)
      const source = src.get(e.h)
      if (source != null) versions.push({ at: Number(e.at) || 0, asked: Number(e.asked) || 0, by: String(e.by || ''), via: String(e.via || ''), instruction: String(e.i || ''), words: String(e.w || ''), typed: !!e.typed, data: Array.isArray(e.d) ? e.d.map(String) : [], source })
    } else if (e.k === 'said' && typeof e.text === 'string') said.push({ at: Number(e.at) || 0, text: e.text })
  }
  return { versions, said }
}
export function dropSteps(dir: string, id: string) { const f = file(dir, id); fs.rmSync(f, { force: true }); known.delete(f) }

// ---------- an app saved before the steps were kept: its last Undo steps, its requests, and the transcripts ----------
// The versions are the ones Undo still reaches (up to ten) and the app as it is; each is paired with the request that
// made it, newest first (an Undo between them can shift a pairing: the owner sees every caption before it goes out).
// A request found in a session transcript (the same words in a call) gets that call's time and the user's words before
// it in that session; otherwise the versions are spaced evenly.
function transcripts(sessionsDir: string) {
  let files: string[] = []
  try { files = fs.readdirSync(sessionsDir).filter(f => f.endsWith('.jsonl')).sort() } catch {}
  return files.map(f => {
    const m = /^(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/.exec(f)
    return { f: path.join(sessionsDir, f), t0: m ? Date.parse(`${m[1]}T${m[2]}:${m[3]}:${m[4]}.${m[5]}Z`) : NaN }
  }).filter(x => Number.isFinite(x.t0))
}
function findCall(list: { f: string, t0: number }[], instruction: string) {
  for (const s of list.slice().reverse()) {
    const lines = readLines(s.f)
    for (let i = lines.length - 1; i >= 0; i--) {
      const l = lines[i]
      const args = l.args
      if (l.kind !== 'call' || !(args && typeof args === 'object' && 'instruction' in args && args.instruction === instruction)) continue
      // the user's words since the call before it in that session
      const heard: unknown[] = []
      for (let j = i - 1; j >= 0 && lines[j].kind !== 'call'; j--) if (lines[j].kind === 'heard' && lines[j].text) heard.unshift(lines[j].text)
      return { at: s.t0 + (Number(l.t) || 0), words: cut(one(heard.join(' ')), LEAD_MAX) }
    }
  }
  return null
}
export function rebuild(rec: { history?: unknown[], source?: unknown, instructions?: unknown[], updated?: string }, sessionsDir: string): { versions: Step[], said: Said[], approx: boolean } {
  const versions = [...(rec.history || []).filter(x => typeof x === 'string'), rec.source].filter((x): x is string => typeof x === 'string')
  const reqs = (rec.instructions || []).map(String).filter(x => x !== '(new)')
  const list = transcripts(sessionsDir)
  const end = Date.parse(String(rec.updated)) || Date.now()
  const out = versions.map((source, k) => {
    const r = k > 0 ? reqs[reqs.length - (versions.length - k)] : null
    const found = r && !/^\(/.test(r) ? findCall(list, r) : null
    return { at: found?.at || 0, asked: found?.at || 0, by: k === 0 ? 'start' : r && /^\(/.test(r) ? r.replace(/^\((.*?)\).*$/, '$1') : 'edit', via: '', instruction: r && !/^\(/.test(r) ? r : '', words: found?.words || '', typed: false, source }
  })
  // times: what the transcripts gave, in order; the rest spaced evenly between them (or ten seconds apart)
  let approx = false
  for (let k = 0; k < out.length; k++) {
    if (out[k].at) continue
    approx = true
    const prev = k > 0 ? out[k - 1].at : 0
    const next = out.slice(k + 1).find(v => v.at)?.at
    out[k].at = prev && next ? prev + (next - prev) / 2 : prev ? prev + 10000 : next ? next - 10000 * (out.slice(k).findIndex(v => v.at)) : end - 10000 * (out.length - 1 - k)
    out[k].asked = out[k].at
  }
  for (let k = 1; k < out.length; k++) if (out[k].at < out[k - 1].at) { out[k].at = out[k - 1].at + 1000; out[k].asked = out[k].at; approx = true }
  return { versions: out, said: [], approx }
}

// ---------- the draft the owner sees, and the replay that is published ----------
// The draft: every version with its caption (the words that led to it, else the request as the builder got it), on
// by default only where the caption is the user's own words before a change a request made (not an Undo, a Redo, New
// or an automatic repair, and not a request a model wrote: that one is offered, off); the voice's replies listed, off. The owner can edit or remove any caption, drop any version, and trim the start and end.
const CHANGES = new Set(['build', 'quick_edit', 'edit', 'land', 'change_of_mind'])
export function draft(tl: Timeline) {
  const items = tl.versions.map((v, i) => {
    const text = cut(one(v.words || v.instruction), LIMITS.caption)
    return { i, at: v.at, by: v.by, from: v.words ? (v.typed ? 'typed' : 'said') : v.instruction ? 'request' : '', caption: CHANGES.has(v.by) ? text : '', on: CHANGES.has(v.by) && !!one(v.words), data: [...new Set(v.data || [])] }
  })
  const replies = tl.said.map((r, j) => ({ j, at: r.at, text: cut(one(r.text), LIMITS.caption), on: false }))
  return { items, replies, approx: !!tl.approx, start: tl.versions[0]?.at || 0, end: tl.versions.at(-1)?.at || 0 }
}

// the owner's choice applied: { keep: [i], captions: { i: text }, on: [i], replies: [j], from, to }. Returns the data
// to publish (worker/replay-page.mjs) with what was left out for size: { replay, dropped, bytes } or { error }.
// pack(source) -> the version as one HTML file (what Share publishes).
export function buildReplay(tl: Timeline, sel: Selection, pack: (source: string) => unknown, { title = '', maxBytes = REPLAY_MAX_BYTES }: { title?: string, maxBytes?: number } = {}) {
  const n = tl.versions.length
  if (!n) return { error: 'There is nothing to replay yet.' }
  const from = Math.max(0, Math.min(n - 1, typeof sel.from === 'number' && Number.isInteger(sel.from) ? sel.from : 0))
  const to = Math.max(from, Math.min(n - 1, typeof sel.to === 'number' && Number.isInteger(sel.to) ? sel.to : n - 1))
  const keepSet = new Set((Array.isArray(sel.keep) ? sel.keep : []).filter(Number.isInteger))
  let idx: number[] = []
  for (let i = from; i <= to; i++) if (keepSet.has(i)) idx.push(i)
  if (!idx.length) return { error: 'Keep at least one version.' }
  const on = new Set((Array.isArray(sel.on) ? sel.on : []).filter(Number.isInteger))
  const start = Math.min(tl.versions[idx[0]].asked || tl.versions[idx[0]].at, tl.versions[idx[0]].at)
  const t = (at: number) => Math.max(0, Math.round(at - start))
  const captions: { t: number, text: string, who: string }[] = []
  for (const i of idx) {
    if (!on.has(i)) continue
    const text = one(sel.captions?.[i] ?? '').slice(0, LIMITS.caption)
    const v = tl.versions[i]
    if (text) captions.push({ t: t(Math.min(v.asked || v.at, v.at)), text, who: 'user' })
  }
  const endAt = tl.versions[idx[idx.length - 1]].at
  for (const j of Array.isArray(sel.replies) ? sel.replies : []) {
    const r = tl.said[j]
    if (!r || r.at < start || r.at > endAt + 30000) continue
    const text = one(sel.reply_text?.[j] ?? r.text).slice(0, LIMITS.caption)
    if (text) captions.push({ t: t(r.at), text, who: 'assistant' })
  }
  captions.sort((a, b) => a.t - b.t)
  // the versions as files, identical ones once; each split at its scripts, so what versions share is kept once
  const packed = new Map<string, string>()
  for (const i of idx) {
    const s = tl.versions[i].source
    if (!packed.has(s)) {
      let html: unknown
      try { html = pack(s) } catch (e) { return { error: `A version could not be packed: ${String(e && typeof e === 'object' && 'message' in e ? e.message : undefined).slice(0, 120)}` } }
      if (typeof html !== 'string' || !html) return { error: 'A version could not be packed.' }
      packed.set(s, html)
    }
  }
  const make = (list: number[]) => {
    const parts: string[] = [], partIx = new Map<string, number>(), vIx = new Map<string, number>(), versions: number[][] = [], timeline: { t: number, version: number }[] = [], sources: string[] = []
    for (const i of list) {
      const html = packed.get(tl.versions[i].source)
      if (html === undefined) continue   // (never: every kept version was packed above)
      let v = vIx.get(html)
      if (v === undefined) {
        const ids = html.split(/(?=<script>)|(?<=<\/script>)/).map(p => { let ix = partIx.get(p); if (ix === undefined) { ix = parts.length; partIx.set(p, ix); parts.push(p) } return ix })
        v = versions.length; vIx.set(html, v); versions.push(ids); sources.push(tl.versions[i].source)
      }
      if (timeline.at(-1)?.version === v) continue
      timeline.push({ t: t(tl.versions[i].at), version: v })
    }
    for (let k = 1; k < timeline.length; k++) if (timeline[k].t < timeline[k - 1].t) timeline[k].t = timeline[k - 1].t
    return { replay: { v: 1, ...(title ? { title: cut(one(title), LIMITS.title) } : {}), parts, versions, timeline, captions, tracks: {} }, sources }
  }
  const size = (r: unknown) => Buffer.byteLength(JSON.stringify({ replay: r, make_link: '' }))
  // too large: versions are left out from the middle, evenly (never the first or the last), until it fits
  let list = idx, made = make(list), replay = made.replay, dropped = 0
  while (size(replay) > maxBytes || replay.versions.length > LIMITS.versions || replay.timeline.length > LIMITS.timeline) {
    if (list.length <= 2) return { error: `Even the first and last versions are over ${(maxBytes / 1048576).toFixed(0)} MB together.` }
    const mid = list.slice(1, -1).filter((_, k) => k % 2 === 1)
    dropped += list.length - 2 - mid.length
    list = [list[0], ...mid, list[list.length - 1]]
    made = make(list); replay = made.replay
  }
  // sources: the app source of each version in the replay, in order (the share finds, for each, the sites it used)
  return { replay, sources: made.sources, dropped, bytes: size(replay), versions: list.length }
}
