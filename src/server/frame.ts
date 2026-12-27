// The app frame's document for each kind of app: its vendored scripts, the shared frame runtime and its own, inlined into
// one page (served at /frame.html under FRAME_CSP, server/gate.ts), built once and kept with its gzip and its version.
import fs from 'node:fs'
import path from 'node:path'
import zlib from 'node:zlib'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { TARGETS } from '../targets/index.ts'

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public')   // (this file is in src/server/)

// The frame document for a target: its vendored scripts, the shared frame runtime and its own, inlined; built once.
// a kind's frame document, built once: its bytes, gzipped, and a short hash that names its version
type FrameDoc = { body: Buffer, gz: Buffer, v: string }
const frames = new Map<string, FrameDoc>()
export function frameDoc(name: string): FrameDoc {
  // (the cast: has() said it is there)
  if (frames.has(name)) return frames.get(name) as FrameDoc
  const t = TARGETS[name]
  const read = (f: string) => fs.readFileSync(path.join(PUBLIC, f), 'utf8').replace(/<\/script/gi, '<\\/script')
  const scripts = [...t.frame.scripts, 'frame-base.js', 'frame-outline.js', 'frame-demo.js', t.frame.runtime].map(f => `<script>\n${read(f)}\n</script>`).join('\n')
  const html = `<!doctype html>\n<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>app</title>\n<style>html,body{margin:0;height:100%}#root{height:100%}</style>\n${scripts}\n</head><body><div id="root"></div></body></html>\n`
  const body = Buffer.from(html)
  const doc = { body, gz: zlib.gzipSync(body), v: crypto.createHash('sha256').update(body).digest('hex').slice(0, 12) }
  frames.set(name, doc)
  return doc
}
// one version for every frame document, so a cached frame of any target is replaced when any of them changes
export const framesVersion = () => crypto.createHash('sha256').update(Object.keys(TARGETS).map(t => frameDoc(t).v).join()).digest('hex').slice(0, 12)
