// A connection's attachments: the screenshots and the text files the user attaches (the routes are in uploads.ts), kept in
// the connection's own folders beside the session files, and dropped again. Moved out of connection() in server.ts
// (docs/connection-split-plan.md, step 1) with the bodies as they were; ctx supplies what they used to reach from there.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { REPRODUCE } from '../pipeline/edit-session.ts'
import { ImageError } from '../pipeline/image.ts'
import type { prepare as prepareImage } from '../pipeline/image.ts'
import { FileError, MAX_FILES, eventNote as fileEvent } from '../pipeline/files.ts'
import type { TextFile } from '../pipeline/files.ts'
import type { Result } from '../live/hub.ts'
import { SessionLog } from '../store/transcript.ts'
import type { ServerMessage } from '../protocol.ts'
import type { Conn } from './connection.ts'

const stampNow = () => new Date().toISOString().replace(/[:.]/g, '-')

// ctx: the connection object C, the per-process cfg, sessionsDir and byId (what an upload names), and the connection's
// helpers (toPage, notify, report, hub, log). C.attach and C.attachFile are set on C for the upload routes; dropImage and
// dropFiles are returned for the rest of connection() (C.dropImage too, as before).
export function createAttachments({ C, cfg, sessionsDir, byId, toPage, notify, report, hub, log }: {
  C: Conn, cfg: any, sessionsDir: string, byId: Map<string, Conn>, toPage: (m: ServerMessage) => void,
  notify: (text: string, long?: boolean) => void, report: (text: string) => void, hub: any, log: (text: string) => void,
}) {
  // ---------- a screenshot the user attached (pipeline/image.ts checks it; the route is postImage in uploads.ts) ----------
  // It is kept in this connection's folder beside the session files (same count, same pruning), held on the app's
  // document, and goes to the builder (or the background team) with the next request that lands; the first
  // screenshot of an empty app is also a request of its own: rebuild it as the working mock, then wait.
  C.attach = (img: ReturnType<typeof prepareImage>) => {
    const code = C.code
    // (an upload still arriving when its page closed is not kept, and starts no build for nobody)
    if (byId.get(C.id) !== C || C.detachedAt) throw new ImageError('This page is not connected to the server. Reload it and try again.', 404)
    if (!code) throw new ImageError('The page has not connected its app yet. Wait a moment and try again.', 409)
    if (C.shots.size >= 40) throw new ImageError('That is a lot of screenshots for one visit; reload the page to go on.', 429)
    const first = !C.imgDir
    C.imgDir ||= `${stampNow()}-${C.id.slice(0, 6)}.images`
    const dir = path.join(sessionsDir, C.imgDir)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (first) SessionLog.prune(sessionsDir, cfg.keep_sessions)
    const id = crypto.randomBytes(8).toString('hex')
    const file = path.join(dir, `${C.shots.size + 1}-${id.slice(0, 6)}.${img.ext}`)
    fs.writeFileSync(file, img.bytes, { mode: 0o600 })
    C.shots.set(id, { file, mime: img.mime })
    const shot = { id, mime: img.mime, bytes: img.bytes, w: img.w, h: img.h }
    const auto = code.isStarter() && !code.current
    code.attachImage(shot)
    code.sawScreenshot = true   // (the background team gets file tools only from now on: agents/team.ts)
    toPage({ type: 'image.attached', id, mime: img.mime, size: img.bytes.length, w: img.w, h: img.h, auto })
    C.slog?.write({ kind: 'image', op: 'attached', mime: img.mime, bytes: img.bytes.length, w: img.w, h: img.h, auto })   // (never the picture)
    if (auto) {
      notify('The user attached a screenshot of an interface; the app is being rebuilt from it right now. Do not make a request for it; say a few words if asked.')
      hub.call({ name: 'build', args: { instruction: REPRODUCE }, via: 'auto' }).then((r: Result) => {
        log(`screenshot rebuild: ${r.ok ? 'done' : 'not done'}`)
        report(r.ok ? `The screenshot was rebuilt as the app and is on screen. It stays with the app: an instruction that mentions the screenshot sends it to the builder again (for details it lost, such as icons). Wait for the user's next instruction.` : `The screenshot could not be rebuilt: ${String(r.summary).split('\n')[0].slice(0, 300)}`)
      })
    } else notify('The user attached a screenshot. It goes to the builder with their next request, as the current state or a reference; "this" is what it shows. It stays with the app afterwards: an instruction that mentions the screenshot sends it again.')
    return { id, w: img.w, h: img.h, bytes: img.bytes.length, mime: img.mime, auto }
  }
  function dropImage(id: string | null) {
    for (const s of Object.values(C.codes)) { if (!id || s.pendingImage?.id === id) s.pendingImage = null; if (!id || s.refImage?.id === id) s.refImage = null }   // (sawScreenshot stays: the app's source came from stranger pixels, however the picture was removed)
    for (const [k, v] of C.shots) if (!id || k === id) { try { fs.unlinkSync(v.file) } catch {} C.shots.delete(k) }
    toPage({ type: 'image.gone', ...(id ? { id } : {}) })
  }
  // ---------- a text file the user attached (pipeline/files.ts checks it; the route is postFile in uploads.ts) ----------
  // Kept beside the screenshots (a .files folder of this connection, mode 600, pruned with the session files), held
  // for the connection, and given to the builder with each request as data (pipeline/files.ts filesBlock), to the background
  // team as read-only files, and to the voice model as a page event with a short look. The text is kept out of the
  // transcript: only name, size and kind. Text a stranger may have written, so like a screenshot it marks the app
  // (the team then has file tools only).
  C.attachFile = (f: TextFile) => {
    if (byId.get(C.id) !== C || C.detachedAt) throw new FileError('This page is not connected to the server. Reload it and try again.', 404)
    if (!C.code) throw new FileError('The page has not connected its app yet. Wait a moment and try again.', 409)
    if (C.files.length >= MAX_FILES) throw new FileError(`That is a lot of files for one visit (${MAX_FILES}); remove one, or reload the page to go on.`, 429)
    const first = !C.filesDir
    C.filesDir ||= `${stampNow()}-${C.id.slice(0, 6)}.files`
    const dir = path.join(sessionsDir, C.filesDir)
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    if (first) SessionLog.prune(sessionsDir, cfg.keep_sessions)
    const id = crypto.randomBytes(8).toString('hex')
    const stored = `${++C.fileN}-${f.name}`
    fs.writeFileSync(path.join(dir, stored), f.text, { mode: 0o600 })
    const rec = { id, name: f.name, kind: f.kind, size: f.size, text: f.text, stored }
    C.files.push(rec)
    for (const s of Object.values(C.codes)) s.sawScreenshot = true
    toPage({ type: 'file.attached', id, name: f.name, kind: f.kind, size: f.size })
    C.slog?.write({ kind: 'file', op: 'attached', name: f.name, file_kind: f.kind, bytes: f.size })   // (never the text)
    notify(fileEvent(rec), true)
    return { id, name: f.name, kind: f.kind, size: f.size }
  }
  function dropFiles(id: string | null) {
    for (const f of C.files.slice()) if (!id || f.id === id) { try { fs.unlinkSync(path.join(sessionsDir, C.filesDir || '', f.stored)) } catch {} C.files.splice(C.files.indexOf(f), 1) }
    toPage({ type: 'file.gone', ...(id ? { id } : {}) })
  }
  C.dropImage = dropImage
  return { dropImage, dropFiles }
}
