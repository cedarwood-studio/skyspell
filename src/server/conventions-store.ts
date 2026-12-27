// The user's spoken preferences for units and the clock (src/locale.ts Prefs), kept for the install in the state folder
// (`conventions.json`), so they hold across voice sessions, connections and restarts, and override what the browser's
// settings imply. Only these two: this is not a general preferences store. Written by the voice tool set_conventions
// (server/tools.ts).
import fs from 'node:fs'
import path from 'node:path'
import type { Prefs } from '../locale.ts'

export class ConventionsStore {
  declare file: string; declare prefs: Prefs
  constructor(stateDir: string) {
    this.file = path.join(stateDir, 'conventions.json')
    this.prefs = {}
    try { this.prefs = clean(JSON.parse(fs.readFileSync(this.file, 'utf8'))) } catch {}
  }
  get(): Prefs { return { ...this.prefs } }
  // a change: a field given as 'default' goes back to what the browser implies; the others are kept as they were
  set(change: { units?: unknown, clock?: unknown }) {
    const next: Prefs = { ...this.prefs }
    if (change.units === 'default') delete next.units; else if (change.units === 'us' || change.units === 'metric') next.units = change.units
    if (change.clock === 'default') delete next.clock; else if (change.clock === '12' || change.clock === '24') next.clock = change.clock
    const tmp = `${this.file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(next), { mode: 0o600 })
    fs.renameSync(tmp, this.file)
    this.prefs = next
    return this.get()
  }
}
// only the known values of the known fields
function clean(o: unknown): Prefs {
  const r: Prefs = {}
  if (o && typeof o === 'object') {
    const x = o as Record<string, unknown>
    if (x.units === 'us' || x.units === 'metric') r.units = x.units
    if (x.clock === '12' || x.clock === '24') r.clock = x.clock
  }
  return r
}
