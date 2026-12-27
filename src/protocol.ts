// The messages between the page and the server over the WebSocket, as types: one discriminated union per direction,
// on `type`. docs/protocol.md is the description of each (when it is sent, by whom, what answers it); this module is
// the same list for the checker, and test/protocol-types.test.mjs fails when the two lists differ. Types only: it
// imports nothing and emits nothing at run time, so any folder in src/ may import it.
//
// Fields are as the server sends them or reads them. A page message's fields are what the page sends; the server still
// checks every value it reads (the page is not trusted), so the handler's own checks stay.

// ---------- page to server ----------

type Err = { kind: string, message: string, line?: number }
type Point = { key?: string, src: string, label: string, html: string, oid?: string }
export type HoverPoint = { src: string, label: string, html: string, oid: string }
type ReplaySelection = { keep: number[], on: number[], captions: Record<number, string>, replies: number[], reply_text: Record<number, string>, from: number, to: number }

export type PageMessage =
  | { type: 'hello', target: string, source: string | null, voice?: { driver: string, muted: boolean, cid: string } | null, zone?: string, locales?: string[] }
  | { type: 'target', target: string, source: string | null }
  | { type: 'start', driver: string, cid?: string, name?: string, muted?: boolean, scenario?: object }
  | { type: 'stop' }
  | { type: 'mute', on: boolean }
  | { type: 'stopall' }
  | { type: 'ping' }
  | { type: 'mic', event: 'silent' | 'resumed' | 'reopened' | 'failed', ctx: string, track: string, track_muted: boolean }
  | { type: 'typed', text: string }
  | { type: 'call', name: string, args?: object }
  | { type: 'download' }
  | { type: 'share', confirm?: string[] }
  | { type: 'share.list' }
  | { type: 'unshare', id: string }
  | { type: 'replay-draft' }
  | { type: 'replay-preview', sel: ReplaySelection, id: string }
  | { type: 'replay-publish', sel: ReplaySelection, id: string }
  | { type: 'replay-remove', id: string }
  | { type: 'rename', name: string }
  | { type: 'restore', id: string }
  | { type: 'team.enabled', on: boolean }
  | { type: 'team.cancel', id?: string }
  | { type: 'file.clear', id: string }
  | { type: 'image.clear', id: string }
  | { type: 'demo.begin' }
  | { type: 'demo.cancel', why: string }
  | { type: 'viewport', mode: 'phone' | 'full', w?: number, h?: number }
  | { type: 'layout', text: string }
  | { type: 'code.painted', n: number }
  | { type: 'code.rendered', n: number, ok: boolean, error?: Err | null, empty?: boolean, t?: { compile_ms?: number, paint_ms?: number, refresh?: string } }
  | { type: 'code.error', error: Err, count?: number, repeat?: boolean, n?: number, stale?: true }
  | { type: 'code.outline', n?: number, settled?: true, answer?: string, id?: string, text: string, vis: string, vis2?: string, win?: string, count: number, errors: { message: string, count: number, kind: string }[], fails?: { kind: string, url: string }[], requests?: { method: string, url: string, status: number }[], sig?: { d: string, parts: string, h: string, animated: boolean }, pics?: string[] }
  | { type: 'code.picture', id: string, ok: boolean, reason?: string, mime?: 'image/jpeg', data?: string, w?: number, h?: number, mode?: 'canvases' | 'page', notes?: string[], ms?: number, missing?: string[], missing_n?: number }
  | { type: 'code.pulsed', id: string, ok: boolean, label: string, src?: string }
  | { type: 'hovered', point: HoverPoint }
  | { type: 'pointed', points: Point[], labels: string[] }
  | { type: 'check-result', id: string, ok: boolean, detail: string }

// ---------- server to page ----------

type ShareItem = { id: string, url: string, name: string, target: string, at: string | number, replay?: string }
type Entry = { id: string, kind: string, label: string, shade?: string, group?: string, at: number }
type Cid = { cid?: string }

export type ServerMessage =
  // connection, status and work
  | { type: 'conn', id: string, resume: string, resumed: boolean, hold_s: number }
  | { type: 'pong' }
  | { type: 'problem', kind: 'key' | 'offline', text: string }
  | { type: 'controls', undo: number, redo: number, approved: boolean }
  | ({ type: 'activity', op: 'start' } & Entry) | { type: 'activity', op: 'end', id: string } | { type: 'activity', op: 'all', list: Entry[] }
  | { type: 'team', state: 'idle' } | { type: 'team', state: string, id: string, title: string, status: string, agents: number, started_at: number, limit_ms: number }
  | { type: 'team.enabled', on: boolean }
  | { type: 'team.said', text: string }
  | { type: 'stopped', what: string[] }
  | { type: 'strip', text: string }
  // conversation and live session
  | { type: 'heard', text: string, typed?: true }
  | { type: 'said', text: string, reply?: true, done?: boolean, error?: true, budget?: true }
  | { type: 'interrupted' }
  | ({ type: 'live.starting', provider: string } & Cid)
  | ({ type: 'live.started', provider: string, model: string, continued?: boolean, back?: true } & Cid)
  | ({ type: 'live.renewed', text: string } & Cid)
  | ({ type: 'live.warning', text: string, budget?: true } & Cid)
  | ({ type: 'live.error', text: string, budget?: true } & Cid)
  | ({ type: 'live.closed', reason: string, usd?: number } & Cid)
  // the app and its edits
  | { type: 'result', id: string, name: string, ok: boolean, duplicate: boolean, summary: string, detail?: any }
  | { type: 'code.source', n: number, source: string, final: boolean, reason: string, target: string, settle?: true, fresh?: true, patches?: object[] | null, base?: string | null, hash?: string | null }
  | { type: 'code.ack' }
  | { type: 'code.done' }
  | { type: 'code.note', text: string, progress?: true, budget?: true }
  | { type: 'code.look', id: string }
  | { type: 'code.capture', id: string }
  | { type: 'code.pulse', id: string, target: string }
  | { type: 'code.pulse-changed', ids: string[] }
  | { type: 'code.points', points: [] }
  | { type: 'code.target', target: string }
  | { type: 'image.attached', id: string, mime: string, size: number, w: number, h: number, auto: boolean }
  | { type: 'image.used', id?: string }
  | { type: 'image.gone', id?: string }
  | { type: 'file.attached', id: string, name: string, kind: string, size: number }
  | { type: 'file.gone', id?: string }
  | { type: 'saved.loaded', id: string, target: string, undo: number }
  | { type: 'saved.renamed', id: string, name: string }
  | { type: 'download', target: string, files: { name: string, text: string }[] }
  // Show the problem
  | { type: 'demo.ready', id: string, max_s: number, video: boolean }
  | { type: 'demo.refused', text: string, budget?: true }
  | { type: 'demo.status', state: 'working', video: boolean, video_why?: string } | { type: 'demo.status', state: 'written', via: 'video' | 'pictures' } | { type: 'demo.status', state: 'failed' | 'budget', text: string }
  // scripted replay
  | { type: 'replay.point', point: { src?: string, text?: string } }
  | { type: 'replay.check', id: string, name: string, script: string }
  | { type: 'replay.check-result', name: string, ok: boolean, detail?: string }
  | { type: 'replay.done', name?: string, summary: object, results: object[], checks: object[], notes: { at: number, text: string }[] }
  // sharing and published replays
  | { type: 'share.confirm', reach: string[], off: string[], changed: boolean }
  | { type: 'share.done', url: string, id: string, again: boolean, items: ShareItem[], reach: string[], offsite: string[], report: string }
  | { type: 'share.error', text: string, id?: string }
  | { type: 'share.list', items: ShareItem[], removed?: string }
  | { type: 'replay-draft', items: object[], replies: object[], approx: boolean, start: number, end: number, title: string, max_mb: number }
  | { type: 'replay-preview', url: string, versions: number, dropped: number, bytes: number, captions: number }
  | { type: 'replay-published', id: string, url: string, items: ShareItem[], versions: number, dropped: number, bytes: number, captions: number }
  | { type: 'replay-removed', id: string, items: ShareItem[] }
  | { type: 'replay-error', text: string }

export type PageType = PageMessage['type']
export type ServerType = ServerMessage['type']
