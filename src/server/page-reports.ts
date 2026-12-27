// What the page reports of itself: the size it shows the app at (the full window or phone size) and what its microphone
// did when it went quiet. Cases of the page message switch in server.ts until docs/connection-split-plan.md, step 8,
// moved them here as a table, with the bodies as they were; ctx supplies what they used to reach from there.
import type { Handlers, Msg } from './message-table.ts'
import type { Conn } from './connection.ts'

export type ReportType = 'viewport' | 'mic'

// ctx: the connection object C, its notify (silent context for the live model) and log
export function createPageReports({ C, notify, log }: {
  C: Conn, notify: (text: string, long?: boolean) => void, log: (text: string) => void,
}): Handlers<ReportType> {
  // the size the app is shown at: the full window, or phone size (the frame at a phone's viewport inside the
  // page). The voice model is told when it changes; every outline's window line says it while it is on.
  function onViewport(m: Msg<'viewport'>) {
    const w = Math.round(Number(m.w)), h = Math.round(Number(m.h))
    const v = m.mode === 'phone' && w >= 200 && w <= 1200 && h >= 300 && h <= 2000 ? { phone: true, w, h } : { phone: false }
    const was = C.viewport
    C.viewport = v
    if (!was ? !v.phone : was.phone === v.phone && was.w === v.w && was.h === v.h) return
    C.slog?.write({ kind: 'viewport', ...v })
    notify(v.phone ? `The user switched the app to phone size: it is shown as on a phone, ${w} by ${h} CSS pixels, so its phone layout (its media queries for narrow screens) is what they see now.` : 'The user switched the app back to the full window size.')
    return
  }
  // what the page's microphone did when it went quiet (a context the browser suspended, a track that ended): fixed
  // words and states only, for the log and the session's record
  function onMic(m: Msg<'mic'>) {
    const pick = (x: string, ok: string[]) => (ok.includes(x) ? x : 'other')
    const r = { event: pick(m.event, ['silent', 'resumed', 'reopened', 'failed']), ctx: pick(m.ctx, ['running', 'suspended', 'closed', 'interrupted', 'none']), track: pick(m.track, ['live', 'ended', 'none']), track_muted: !!m.track_muted }
    log(`microphone on the page: ${r.event} (context ${r.ctx}, track ${r.track}${r.track_muted ? ', muted by the system' : ''})`)
    C.slog?.write({ kind: 'mic', ...r })
    return
  }
  return {
    'viewport': onViewport,
    'mic': onMic,
  }
}
