// A table of page message handlers, by message type, and how onMessage in server.ts hands a message to one. Used by the
// frame's relays (frame-messages.ts) and the sharing and replay-draft messages (share-messages.ts), which were cases of
// that switch (docs/connection-split-plan.md, step 6), and by what the page reports of itself (page-reports.ts, step 8).
import type { PageMessage } from '../protocol.ts'

// a page message of the given type(s)
export type Msg<T extends PageMessage['type']> = Extract<PageMessage, { type: T }>
// a handler for each type the table names
export type Handlers<T extends PageMessage['type']> = { [K in T]: (m: Msg<K>) => unknown }

// hands m to its handler when the table has one; true when it did
export function dispatch<T extends PageMessage['type']>(table: Handlers<T>, m: PageMessage): boolean {
  if (!Object.hasOwn(table, m.type)) return false
  // (the cast: the table names m's own type, so its handler takes m; TypeScript cannot follow a key and its message together)
  ;(table[m.type as T] as (m: PageMessage) => unknown)(m)
  return true
}
