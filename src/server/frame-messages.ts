// The frame's relays: what the app frame reports through the page (a render, an outline, a picture, an error, a pulse, a
// paint, the layout, what is pointed at or hovered, a replay check's result), handed to the app's session C.code and
// the connection's log. Cases of the page message switch in server.ts until docs/connection-split-plan.md, step 6,
// moved them here as a table, with the bodies as they were; ctx supplies what they used to reach from there.
import type { HoverPoint, ServerMessage } from '../protocol.ts'
import type { Handlers, Msg } from './message-table.ts'
import type { Conn } from './connection.ts'

// the pictures an outline may list (the https addresses of the pictures the app shows; public/frame-base.js picSources)
export const PICS_MAX = 60

export type RelayType = 'pointed' | 'hovered' | 'code.pulsed' | 'code.rendered' | 'code.painted' | 'layout' | 'code.outline' | 'code.picture' | 'code.error' | 'check-result'

// ctx: the connection object C, and its notify (silent context for the live model) and phoneLine (an outline's window line
// at phone size)
export function createFrameRelays({ C, notify, phoneLine }: {
  C: Conn, notify: (text: string, long?: boolean) => void, phoneLine: (text: string) => string,
}): Handlers<RelayType> {
  function onPointed(m: Msg<'pointed'>) {
    const labels = Array.isArray(m.labels) ? m.labels.slice(0, 3).map(l => String(l).slice(0, 80)) : []
    if (C.code && Array.isArray(m.points)) { C.code.points = []; for (const p of m.points.slice(-6)) C.code.point(p) }
    C.slog?.write({ kind: 'pointed', points: (C.code ? C.code.points : []).map((p: { line: number | null, label: string }) => ({ line: p.line, label: p.label })), labels })
    notify(labels.length ? `The user is now pointing at: ${labels.join('; ')}. "This" and "that" mean it until they point elsewhere.` : 'The user is pointing at nothing now.')
    for (const w of C.pointWaiters.splice(0)) w()
    return
  }
  function onHovered(m: Msg<'hovered'>) {
    // auto pointing: the part the pointer rests on, as silent context; the frame sends it only after a rest and
    // on a change, so it comes at most about every 300 ms
    const p: Partial<HoverPoint> = m.point && typeof m.point === 'object' ? m.point : {}
    const label = String(p.label || '').slice(0, 120)
    if (!label || !C.code) return
    C.code.hover({ src: String(p.src || '').slice(0, 12), label, html: String(p.html || '').slice(0, 800) })
    const oid = /^#\d+$/.test(String(p.oid || '')) ? ` (${p.oid} in the latest outline)` : ''
    C.slog?.write({ kind: 'hover', label, ...(oid ? { oid: p.oid } : {}) })
    notify(`The user's pointer is resting on: ${label}${oid}. "This" and "that" mean it until they point elsewhere.`)
    return
  }
  function onCodePulsed(m: Msg<'code.pulsed'>) { if (C.code) C.code.pulsed({ id: String(m.id || ''), ok: !!m.ok, label: String(m.label || '').slice(0, 120) }); return }
  function onCodeRendered(m: Msg<'code.rendered'>) { if (C.code) C.code.rendered({ n: m.n, ok: m.ok !== false, error: m.error || null, ...(typeof m.empty === 'boolean' ? { empty: m.empty } : {}), t: m.t || {} }); return }
  function onCodePainted(m: Msg<'code.painted'>) { if (C.code && Number.isInteger(m.n)) C.code.painted(m.n); return }
  function onLayout(m: Msg<'layout'>) { if (C.code) C.code.layout = String(m.text || '').slice(0, 1500); return }
  function onCodeOutline(m: Msg<'code.outline'>) { if (C.code) C.code.outlined({ settled: m.settled === true, answer: String(m.answer || '').slice(0, 12), n: Number.isInteger(m.n) ? m.n : null, id: typeof m.id === 'string' ? m.id : null, text: phoneLine(String(m.text || '').slice(0, 1600)), vis: String(m.vis || '').slice(0, 20), vis2: String(m.vis2 || '').slice(0, 20), win: String(m.win || '').slice(0, 20), count: Number(m.count) || 0, errors: Array.isArray(m.errors) ? m.errors.slice(0, 5) : [], fails: Array.isArray(m.fails) ? m.fails.slice(0, 5).map(f => ({ kind: String(f?.kind || '').slice(0, 20), url: String(f?.url || '').slice(0, 300) })) : [], requests: Array.isArray(m.requests) ? m.requests.slice(-5).map(r => ({ method: String(r?.method || 'GET').slice(0, 10), url: String(r?.url || '').slice(0, 300), status: Number.isInteger(r?.status) ? r.status : 0 })) : [], ...(m.sig && typeof m.sig === 'object' ? { sig: { d: String(m.sig.d || '').slice(0, 16400), parts: String(m.sig.parts || '').slice(0, 40), h: String(m.sig.h || '').slice(0, 40), animated: !!m.sig.animated } } : {}), ...(Array.isArray(m.pics) ? { pics: m.pics.slice(0, PICS_MAX).map(String).filter(u => u.length <= 2048 && u.startsWith('https://')) } : {}) }); return }
  function onCodePicture(m: Msg<'code.picture'>) { if (C.code) C.code.pictured({ id: String(m.id || ''), ok: !!m.ok, reason: m.reason, data: typeof m.data === 'string' ? m.data : '', w: m.w, h: m.h, mode: m.mode, notes: m.notes, missing: m.missing, missing_n: m.missing_n }); return }
  function onCodeError(m: Msg<'code.error'>) {
    // (the casts: isInteger has said it is a number)
    const count = Number.isInteger(m.count) && (m.count as number) > 0 ? (m.count as number) : 1
    if (C.code) C.code.runtimeError(m.error?.message, { count, repeat: !!m.repeat, kind: String(m.error?.kind || ''), n: Number.isInteger(m.n) ? m.n : null, stale: !!m.stale })
    C.slog?.write({ kind: 'app_error', error: m.error, ...(count > 1 ? { count } : {}), ...(Number.isInteger(m.n) ? { n: m.n } : {}), ...(m.stale ? { stale: true } : {}) })
    return
  }
  function onCheckResult(m: Msg<'check-result'>) { const f = C.pendingChecks.get(String(m.id || '')); if (f) { C.pendingChecks.delete(String(m.id)); f({ ok: !!m.ok, detail: String(m.detail || '').slice(0, 300) }) } return }
  return {
    'pointed': onPointed,
    'hovered': onHovered,
    'code.pulsed': onCodePulsed,
    'code.rendered': onCodeRendered,
    'code.painted': onCodePainted,
    'layout': onLayout,
    'code.outline': onCodeOutline,
    'code.picture': onCodePicture,
    'code.error': onCodeError,
    'check-result': onCheckResult,
  }
}
