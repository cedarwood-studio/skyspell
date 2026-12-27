// Streaming parsers for the patch formats (Alpine's JSON lines, Hotwire's Turbo Stream elements). Both also accept
// a whole document in a FILE block and a "NONE: reason" line, like the code targets. Each complete edit is handed to
// onEvent as soon as it has streamed in: {op}, {file} or {none}.
const OPEN_FILE = /^<{5,9} ?FILE\s*$/
const CLOSE_FILE = /^>{5,9} ?FILE\s*$/
const stripFence = (s: string) => { const m = /^\s*```[\w-]*\n([\s\S]*?)\n```\s*$/.exec(s); return m ? m[1] : s }

// An edit as an Alpine line has it: the parsed JSON object, whose op is a string; its other fields are as the model
// wrote them, and applyOp checks each one it reads
export type JsonOp = { op: string, [field: string]: unknown }
// What the parser hands on: one edit (a JSON op, or a stream element's raw text), a whole file, or NONE with its reason
export type OpEvent = { op: JsonOp | { raw: string } } | { file: string } | { none: string }

// What each subclass defines and this base class calls (types only).
interface LineParser {
  other(l: string): void
  flush(): void
}

// Line-oriented base: FILE blocks and NONE lines; everything else goes to this.other(line)
class LineParser {
  declare a: string[]; declare buf: string; declare events: number; declare onEvent: (ev: OpEvent) => void; declare pending: string | null | undefined
  declare state: 'out' | 'file'; declare stray: number
  constructor(onEvent: (ev: OpEvent) => void) { this.onEvent = onEvent; this.buf = ''; this.state = 'out'; this.a = []; this.events = 0; this.stray = 0 }
  feed(text: string) { this.buf += text; let i; while ((i = this.buf.indexOf('\n')) >= 0) { this.line(this.buf.slice(0, i).replace(/\r$/, '')); this.buf = this.buf.slice(i + 1) } }
  end() { if (this.buf) { this.line(this.buf); this.buf = '' } this.flush?.(); return { events: this.events, unfinished: this.state !== 'out' || !!this.pending, stray: this.stray } }
  emit(ev: OpEvent) { this.events++; this.onEvent(ev) }
  line(l: string) {
    if (this.state === 'file') { if (CLOSE_FILE.test(l)) { this.state = 'out'; this.emit({ file: stripFence(this.a.join('\n')) + '\n' }) } else this.a.push(l); return }
    if (!this.pending && OPEN_FILE.test(l)) { this.state = 'file'; this.a = []; return }
    if (!this.pending) { const m = /^\s*NONE:\s*(.*)$/.exec(l); if (m) { this.emit({ none: m[1].trim() || 'not possible' }); return } }
    this.other(l)
  }
}

// Alpine: one JSON object per line. An object the model broke over several lines is put back together.
export class JsonOpParser extends LineParser {
  other(l: string) {
    const t = l.trim()
    if (this.pending != null) {
      // a line that is a whole edit by itself starts afresh: the unfinished one before it is dropped
      const alone = t.startsWith('{') ? tryJson(t) : null
      if (alone) { this.pending = null; this.stray++; this.emit({ op: alone }); return }
      this.pending += '\n' + l
      const op = tryJson(this.pending)
      if (op) { this.pending = null; this.emit({ op }) }
      else if (this.pending.length > 60000) { this.pending = null; this.stray++ }
      return
    }
    if (!t || t.startsWith('```')) return
    if (!t.startsWith('{')) { this.stray++; return }
    const op = tryJson(t)
    if (op) this.emit({ op }); else this.pending = l
  }
  flush() { if (this.pending != null) { const op = tryJson(this.pending); if (op) this.emit({ op }); this.pending = op ? null : this.pending } }
}
function tryJson(s: string) {
  const t = s.trim().replace(/,\s*$/, '')
  if (!t.endsWith('}')) return null
  // (o: the parsed JSON, which this checks is an edit)
  const ok = (o: JsonOp | null) => (o && typeof o === 'object' && typeof o.op === 'string' ? o : null)
  try { return ok(JSON.parse(t)) } catch {}
  try { return ok(JSON.parse(repairJson(t))) } catch { return null }
}
// The commonest slip in a line of markup in JSON: double quotes inside a string value left unescaped
// ("html":"<div class="banner">"). The value of the one free-text field is taken to run to its last possible end,
// and its inner quotes escaped. Also a CSS edit whose selector came without its key ({"op":"css",".a","set":..}).
const FREE = ['html', 'text', 'value', 'set']
const KEYS = '(?:op|k|pos|sel|name|html|text|value|set)'
export function repairJson(t: string) {
  let s = t.replace(/^\{\s*"op"\s*:\s*"css"\s*,\s*"([^"]+)"\s*,/, '{"op":"css","sel":"$1",')
  for (const f of FREE) {
    const m = new RegExp(`"${f}"\\s*:\\s*"`).exec(s)
    if (!m) continue
    const start = m.index + m[0].length
    // the value ends before the last ","<key>": after it, or before the closing "}
    const rest = s.slice(start)
    const next = [...rest.matchAll(new RegExp(`"\\s*,\\s*"${KEYS}"\\s*:`, 'g'))].at(-1)
    const end = next ? start + next.index : s.lastIndexOf('"')
    if (end <= start) continue
    const inner = s.slice(start, end).replace(/\\"/g, '"').replace(/"/g, '\\"')
    s = s.slice(0, start) + inner + s.slice(end)
    break
  }
  return s
}

// Hotwire: <turbo-stream ...>...</turbo-stream> elements, possibly many on one line or one over many lines.
export class StreamParser extends LineParser {
  other(l: string) {
    this.pending = (this.pending != null ? this.pending + '\n' : '') + l
    for (;;) {
      const s: string = this.pending
      const start = s.search(/<turbo-stream\b/i)
      if (start < 0) { if (s.trim() && !s.trim().startsWith('```')) this.stray++; this.pending = null; return }
      const rest: string = s.slice(start)
      const open = openTagEnd(rest)
      if (open < 0) { this.pending = rest; return }
      let raw, used
      if (rest[open - 2] === '/') { raw = rest.slice(0, open - 2).trimEnd() + '></turbo-stream>'; used = open }
      else {
        const m = /<\/turbo-stream\s*>/i.exec(rest.slice(open))
        if (!m) { this.pending = rest; if (rest.length > 200000) { this.pending = null; this.stray++ } return }
        used = open + m.index + m[0].length
        raw = rest.slice(0, used)
      }
      this.emit({ op: { raw } })
      this.pending = rest.slice(used)
      if (!this.pending.trim()) { this.pending = null; return }
    }
  }
  flush() {}
}
// the index just past the opening tag's ">", skipping quoted attribute values; -1 while it is incomplete
function openTagEnd(s: string) {
  let q: string | null = null
  for (let i = 1; i < s.length; i++) {
    const c = s[i]
    if (q) { if (c === q) q = null }
    else if (c === '"' || c === "'") q = c
    else if (c === '>') return i + 1
  }
  return -1
}
