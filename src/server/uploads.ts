// The upload routes: a screenshot (POST /api/image), a demonstration (POST /api/demo) and a text file (POST /api/file),
// each for the page connection C that the request's ?c= names and its login owns (null when there is none).
import { prepare as prepareImage, ImageError, MAX_BYTES as IMAGE_MAX_BYTES, mb } from '../pipeline/image.ts'
import { prepare as prepareFile, FileError, MAX_BYTES as FILE_MAX_BYTES } from '../pipeline/files.ts'
import { DemoError, BODY_MAX as DEMO_BODY_MAX } from '../pipeline/show-problem.ts'
import { headers } from './gate.ts'
import { log } from './log.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { TextFile } from '../pipeline/files.ts'

// What each route calls on its connection (server.ts connection()), and how it answers
type ImageConn = { attach(img: ReturnType<typeof prepareImage>): object }
type DemoConn = { demoReceive(id: string, body: Buffer): object }
type FileConn = { attachFile(f: TextFile): object }
type Json = (code: number, o: object) => void

const GONE = 'This page is not connected to the server. Reload it and try again.'

// An upload's body, read with its size limited as it arrives. A refusal (413 with tooBig(size), or 404 with `missing` when
// there is no connection for it) is sent at once; what the client is still sending is read and thrown away, up to drain
// times the limit, so the browser can read the answer instead of seeing the connection reset. onBody(bytes) runs when the
// whole body has come and nothing was refused. head: the answer's headers (the page's own, server/gate.ts).
export function readBody(req: IncomingMessage, res: ServerResponse, { max, tooBig, head, drain = 4, missing = null, onBody }: {
  max: number, tooBig: (size: number) => string, head: Record<string, string>, drain?: number, missing?: string | null, onBody: (body: Buffer) => void
}) {
  const chunks: Buffer[] = []
  let n = 0, refused = false
  // The refusal is sent once the client has finished sending (or the drain bound cuts it off): sent while a large body is
  // still arriving, the socket closed under the client's upload and some clients (macOS's network stack, often) saw a
  // reset instead of the answer.
  const refuse = (code: number, error: string) => {
    if (refused) return
    refused = true
    const send = () => { if (res.headersSent || res.destroyed) return; res.writeHead(code, { ...head, connection: 'close' }); res.end(JSON.stringify({ error })) }
    if (req.complete) send(); else { req.once('end', send); req.once('close', send) }
  }
  req.on('data', d => {
    n += d.length
    if (refused) { if (n > drain * max) req.destroy(); return }
    if (n > max) { chunks.length = 0; return refuse(413, tooBig(n)) }
    chunks.push(d)
  })
  req.on('error', () => { refused = true })
  req.on('end', () => { if (!refused) onBody(Buffer.concat(chunks)) })
  if (missing) return refuse(404, missing)
  const len = Number(req.headers['content-length'])
  if (Number.isFinite(len) && len > max) refuse(413, tooBig(len))
}

// POST /api/image?c=<this page's connection id>: the body is the image's bytes. It passes the same gate as every
// other route (identity, host, origin), the size is limited while it is read, and what is kept is what pipeline/image.ts
// makes of it: the type from the bytes, the metadata cut out.
// (in each, the casts: a body is read only when there is a connection, since readBody refuses it at once when there is none;
// and what the connection throws, when it is not the user's own error, is an Error)
export function postImage(C: ImageConn | null, req: IncomingMessage, res: ServerResponse, g: { host: string }, json: Json) {
  readBody(req, res, {
    max: IMAGE_MAX_BYTES, head: headers(g.host, 'application/json'), missing: C ? null : GONE,
    tooBig: size => `That image is ${mb(size)}; the limit is ${mb(IMAGE_MAX_BYTES)}. Take a smaller screenshot, or crop it to the part that matters.`,
    onBody: body => {
      try { return json(200, { ok: true, ...(C as ImageConn).attach(prepareImage(body)) }) }
      catch (e) {
        if (!(e instanceof ImageError)) { log(`image upload failed: ${(e as Error).message}`); return json(500, { error: 'The image could not be saved.' }) }
        return json(e.status, { error: e.message })
      }
    },
  })
}
// POST /api/demo?c=<connection id>&id=<demonstration id>: a demonstration's body (pipeline/show-problem.ts). The same gate and the same way
// of reading the body as the image route: the size is limited while it is read, and what is kept is nothing: it is
// checked, written up in words and dropped (C.demoReceive).
export function postDemo(C: DemoConn | null, req: IncomingMessage, res: ServerResponse, url: URL, g: { host: string }, json: Json) {
  readBody(req, res, {
    max: DEMO_BODY_MAX, drain: 2, head: headers(g.host, 'application/json'), missing: C ? null : GONE,
    tooBig: () => `That demonstration is larger than the limit (${mb(DEMO_BODY_MAX)}). Show less of it.`,
    onBody: body => {
      try { return json(202, (C as DemoConn).demoReceive(String(url.searchParams.get('id') || ''), body)) }
      catch (e) {
        if (!(e instanceof DemoError)) { log(`demonstration upload failed: ${(e as Error).message}`); return json(500, { error: 'The demonstration could not be read.' }) }
        return json(e.status, { error: e.message })
      }
    },
  })
}
// POST /api/file?c=<connection id>&name=<file name>: a text file's bytes (up to 1 MB). The same gate and the same way of
// reading the body as the image route; what is kept is what pipeline/files.ts makes of it.
export function postFile(C: FileConn | null, req: IncomingMessage, res: ServerResponse, url: URL, g: { host: string }, json: Json) {
  readBody(req, res, {
    max: FILE_MAX_BYTES, head: headers(g.host, 'application/json'), missing: C ? null : GONE,
    tooBig: size => `That file is ${mb(size)}; the limit for a text file is ${mb(FILE_MAX_BYTES)}. Cut it down to the part that matters, or split it.`,
    onBody: body => {
      try { return json(200, { ok: true, ...(C as FileConn).attachFile(prepareFile(String(url.searchParams.get('name') || ''), body)) }) }
      catch (e) {
        if (!(e instanceof FileError)) { log(`file upload failed: ${(e as Error).message}`); return json(500, { error: 'The file could not be saved.' }) }
        return json(e.status, { error: e.message })
      }
    },
  })
}
