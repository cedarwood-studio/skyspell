// Code mode's edit format and how an edit is applied to the source. Pure functions, shared by the server (which parses
// the model's stream) and the page (which applies the edits); tested in node without a browser.
//
// The model writes, with nothing else around them:
//   <<<<<<< SEARCH            lines copied exactly from the current file
//   =======                   then the lines that replace them
//   >>>>>>> REPLACE
// or a whole file:
//   <<<<<<< FILE
//   ...
//   >>>>>>> FILE
// or one line "NONE: <reason>" when the request cannot be done.

const OPEN_SEARCH = /^<{5,9} ?SEARCH\s*$/
const OPEN_FILE = /^<{5,9} ?FILE\s*$/
const DIVIDER = /^={5,9}\s*$/
const CLOSE_REPLACE = /^>{5,9} ?REPLACE\s*$/
const CLOSE_FILE = /^>{5,9} ?FILE\s*$/

// Incremental parser: feed() text as it streams, end() at the close. Calls onEvent with
// {edit: {search, replace}}, {file: text} or {none: reason} as each block completes.
export class EditParser {
  constructor(onEvent) { this.onEvent = onEvent; this.buf = ''; this.state = 'out'; this.a = []; this.b = []; this.events = 0; this.stray = 0 }
  feed(text) {
    this.buf += text
    let i
    while ((i = this.buf.indexOf('\n')) >= 0) { this.line(this.buf.slice(0, i).replace(/\r$/, '')); this.buf = this.buf.slice(i + 1) }
  }
  end() {
    if (this.buf) { this.line(this.buf); this.buf = '' }
    // a whole file whose closing marker never came (the output was cut short) is not applied
    return { events: this.events, unfinished: this.state !== 'out', stray: this.stray }
  }
  emit(ev) { this.events++; this.onEvent(ev) }
  line(l) {
    switch (this.state) {
      case 'out': {
        if (OPEN_SEARCH.test(l)) { this.state = 'search'; this.a = []; this.b = [] }
        else if (OPEN_FILE.test(l)) { this.state = 'file'; this.a = [] }
        else { const m = /^\s*NONE:\s*(.*)$/.exec(l); if (m) this.emit({ none: m[1].trim() || 'not possible' }); else if (l.trim() && !l.trim().startsWith('```')) this.stray++ }
        return
      }
      case 'search': if (DIVIDER.test(l)) this.state = 'replace'; else this.a.push(l); return
      case 'replace':
        // some models write a second divider just before the close; it is not part of the code
        if (CLOSE_REPLACE.test(l)) { if (this.b.length && DIVIDER.test(this.b[this.b.length - 1])) this.b.pop(); this.state = 'out'; this.emit({ edit: { search: this.a.join('\n'), replace: this.b.join('\n') } }) }
        else this.b.push(l)
        return
      case 'file':
        if (CLOSE_FILE.test(l)) { this.state = 'out'; this.emit({ file: stripFence(this.a.join('\n')) + '\n' }) }
        else this.a.push(l)
        return
    }
  }
}

// a file block the model wrapped in a code fence anyway
function stripFence(s) {
  const m = /^\s*```[\w-]*\n([\s\S]*?)\n```\s*$/.exec(s)
  return m ? m[1] : s
}

function count(hay, needle) {
  let n = 0, i = -1
  while ((i = hay.indexOf(needle, i + 1)) >= 0) { n++; if (n > 1) break }
  return n
}

// One edit on the source. Exact match first (it must occur once); then a line-wise match that ignores leading and
// trailing white space on each line, also only when it is unique. Returns {ok, source, how} or {ok:false, why}.
/** @returns {{ ok: true, source: string, how: string, why?: undefined } | { ok: false, why: string, source?: undefined, how?: undefined }} */
export function applyEdit(source, { search, replace }) {
  if (typeof search !== 'string' || typeof replace !== 'string') return { ok: false, why: 'malformed edit' }
  if (!search.trim()) return { ok: false, why: 'empty SEARCH' }
  const n = count(source, search)
  if (n === 1) return { ok: true, source: source.replace(search, () => replace), how: 'exact' }
  if (n > 1) return { ok: false, why: 'SEARCH matches more than one place' }
  const lines = source.split('\n')
  const want = search.split('\n').map(l => l.trim())
  while (want.length && !want[0]) want.shift()
  while (want.length && !want[want.length - 1]) want.pop()
  if (!want.length) return { ok: false, why: 'empty SEARCH' }
  const hits = []
  for (let i = 0; i + want.length <= lines.length; i++) {
    let j = 0
    while (j < want.length && lines[i + j].trim() === want[j]) j++
    if (j === want.length) { hits.push(i); if (hits.length > 1) break }
  }
  if (hits.length !== 1) return { ok: false, why: hits.length ? 'SEARCH matches more than one place' : 'SEARCH not found in the file' }
  const at = hits[0]
  const out = [...lines.slice(0, at), ...replace.split('\n'), ...lines.slice(at + want.length)]
  return { ok: true, source: out.join('\n'), how: 'loose' }
}

// The events of one answer, applied in order. A file replaces everything; an edit that does not apply is reported.
export function applyEvents(source, events) {
  let src = source
  const results = []
  for (const ev of events) {
    if (ev.file != null) { src = ev.file; results.push({ kind: 'file', ok: true, chars: ev.file.length }) }
    else if (ev.edit) {
      const r = applyEdit(src, ev.edit)
      if (r.ok) src = r.source
      results.push({ kind: 'edit', ok: r.ok, ...(r.how ? { how: r.how } : {}), ...(r.why ? { why: r.why } : {}), search: ev.edit.search.slice(0, 200) })
    } else if (ev.none != null) results.push({ kind: 'none', ok: false, why: ev.none })
  }
  return { source: src, results, failed: results.filter(r => r.kind === 'edit' && !r.ok) }
}

// The source with line numbers, for showing the model where a pointed element is.
export function lineOf(source, n) { return String(source).split('\n')[n - 1] ?? '' }
