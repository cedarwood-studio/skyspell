// One file per live session (voice or replay) under <state_dir>/sessions/, mode 600, JSON Lines: what was heard and
// said, every call and its result, what the user pointed at, and the edit model's raw replies in code mode. Written
// whether or not Approve is tapped; the newest `keep` files are kept. A file can be replayed as a scenario.
import fs from 'node:fs'
import path from 'node:path'
import { redact } from '../config/secrets.ts'

// one line of the log: its kind and whatever goes with it
type Line = { [field: string]: unknown }

export class SessionLog {

  declare closed: boolean; declare file: string; declare heard: string; declare heardAt: number; declare heardEnd: number

  declare said: string; declare saidAt: number; declare saidEnd: number; declare t0: number
  constructor(dir: string, meta: Line, keep = 30) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    this.file = path.join(dir, `${stamp}-${String(meta.driver || 'session').replace(/[^a-z0-9-]/gi, '')}.jsonl`)
    this.t0 = Date.now()
    this.heard = ''; this.said = ''
    this.write({ kind: 'start', ...meta })
    SessionLog.prune(dir, keep)
  }
  static prune(dir: string, keep: number) {
    let files: string[] = [], shots: string[] = []
    try { const all = fs.readdirSync(dir); files = all.filter(f => f.endsWith('.jsonl')).sort(); shots = all.filter(f => /\.(images|files)$/.test(f)).sort() } catch { return }
    for (const f of files.slice(0, Math.max(0, files.length - keep))) { try { fs.unlinkSync(path.join(dir, f)) } catch {} }
    // the screenshots a page connection was given live in a folder beside the session files, and go with them: the
    // newest `keep` folders are kept
    for (const f of shots.slice(0, Math.max(0, shots.length - keep))) { try { fs.rmSync(path.join(dir, f), { recursive: true, force: true }) } catch {} }
  }
  // heard and said text arrives in fragments; a line is written when the other side speaks or something else happens.
  // Its t is when its first fragment arrived and t_end when its last one did, so a heard or said line can be written
  // after lines with a later t.
  flushText() {
    if (this.heard.trim()) this.line({ kind: 'heard', text: this.heard.replace(/\s+/g, ' ').trim(), t_end: this.heardEnd - this.t0 }, this.heardAt)
    if (this.said.trim()) this.line({ kind: 'said', text: this.said.replace(/\s+/g, ' ').trim(), t_end: this.saidEnd - this.t0 }, this.saidAt)
    this.heard = ''; this.said = ''
  }
  addHeard(t: string) {
    if (this.said) this.flushText()
    const now = Date.now()
    if (!this.heard.trim()) this.heardAt = now
    this.heard += t; this.heardEnd = now
  }
  addSaid(t: string) {
    if (this.heard) this.flushText()
    const now = Date.now()
    if (!this.said.trim()) this.saidAt = now
    this.said += t; this.saidEnd = now
  }
  write(o: Line) { this.flushText(); this.line(o) }
  line(o: Line, at = Date.now()) {
    if (this.closed) return
    try { fs.appendFileSync(this.file, redact(JSON.stringify({ t: at - this.t0, ...o })) + '\n', { mode: 0o600 }) } catch {}
  }
  close(o: Line = {}) { this.write({ kind: 'end', ...o }); this.closed = true }
}

export function listSessions(dir: string, n = 30) {
  try { return fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).sort().reverse().slice(0, n) } catch { return [] }
}
