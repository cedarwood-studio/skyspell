// What is working right now, per page connection: one entry per model call in flight (the fast tier, the builder and
// its repairs and checks) and one per agent of a background job. The page draws a small pulsing square for each, so
// what it shows is what the server is running. Entries are added when work starts and removed when it ends; the page
// gets each change, and the whole list when it connects.
//   kind: 'fast' (the instant tier, the router, the check's judge) | 'strong' (the builder, a repair, a retry after the
//         check) | 'team' (an agent or sub-agent of a background job) | 'think' (the thinking tool's call)
import type { ServerMessage } from '../protocol.ts'

export const KINDS = new Set(['fast', 'strong', 'team', 'think'])
// one entry as the page gets it (the same shape as the activity messages in protocol.ts)
type Entry = { id: string, kind: string, label: string, shade?: string, group?: string, at: number }

// which kind a code tier's call is
export const kindOfTier = (name: string) => (name === 'instant' || name === 'router' ? 'fast' : name === 'team' ? 'team' : 'strong')

export class Activity {

  declare live: Map<string, Entry>; declare n: number; declare send: (m: ServerMessage) => void
  constructor(send: (m: ServerMessage) => void) { this.send = send; this.live = new Map(); this.n = 0 }
  // start: returns the function that ends it (safe to call twice)
  start(kind: string, info: { label?: string, shade?: string, group?: string } = {}) {
    const id = `w${++this.n}`
    const e: Entry = { id, kind: KINDS.has(kind) ? kind : 'strong', label: String(info.label || '').slice(0, 120), ...(info.shade ? { shade: String(info.shade) } : {}), ...(info.group ? { group: String(info.group) } : {}), at: Date.now() }
    this.live.set(id, e)
    this.send({ type: 'activity', op: 'start', ...e })
    let ended = false
    return () => { if (ended) return; ended = true; this.end(id) }
  }
  end(id: string) { if (this.live.delete(id)) this.send({ type: 'activity', op: 'end', id }) }
  // every entry of a group (a background job's agents) ends at once
  endGroup(group: string) { for (const e of [...this.live.values()]) if (e.group === group) this.end(e.id) }
  list() { return [...this.live.values()] }
  // the whole list, for a page that (re)connects
  snapshot() { this.send({ type: 'activity', op: 'all', list: this.list() }) }
}
