// The Preact target's page step. The module runs as written; three text passes make it runnable in the frame and
// keep every line where it was: import lines become lookups in the frame's copy of the libraries (the frame cannot
// load modules), each element in an html`...` template is tagged with its source line (data-src, for pointing), and
// loops are guarded. The module's top-level functions are handed to the frame for hot swapping. Runs in the tool
// page (and on the server, for approved apps); it only transforms text, it never runs it.
import { guardLoops } from '../loop-guard.js'

const TOP = /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function\s*\*?\s*([A-Za-z_$][\w$]*)|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=)/gm

// import and export lines to plain statements, line count kept
export function rewriteModule(source) {
  let defaultName = null
  let code = source.replace(/^[ \t]*import\s+(?:([\w$*{}\s,]+?)\s+from\s+)?(['"])([^'"]+)\2[ \t]*;?/gm, (m, clause, q, mod) => {
    const pad = '\n'.repeat((m.match(/\n/g) || []).length)
    if (!clause) return pad
    const req = `require(${JSON.stringify(mod)})`
    const parts = []
    let rest = clause.trim()
    const ns = /^\*\s+as\s+([\w$]+)$/.exec(rest)
    if (ns) return `const ${ns[1]} = ${req};` + pad
    const named = /\{([^}]*)\}/.exec(rest)
    if (named) { rest = rest.replace(named[0], '').replace(/,\s*$/, '').replace(/^\s*,/, '').trim(); parts.push(`const { ${named[1].split(',').map(s => s.trim()).filter(Boolean).map(s => s.replace(/^([\w$]+)\s+as\s+([\w$]+)$/, '$1: $2')).join(', ')} } = ${req};`) }
    if (rest) parts.unshift(`const ${rest} = ${req}.default ?? ${req};`)
    return parts.join(' ') + pad
  })
  code = code.replace(/^([ \t]*)export\s+default\s+(async\s+)?function\s*([\w$]*)/m, (m, ind, as, name) => { defaultName = name || '__default'; return `${ind}${as || ''}function ${defaultName}` })
  if (!defaultName) code = code.replace(/^([ \t]*)export\s+default\s+/m, '$1module.exports.default = ')
  code = code.replace(/^([ \t]*)export\s+(?=(?:async\s+)?function|const|let|var|class)/gm, '$1')
  if (defaultName) code += `\n;module.exports.default = ${defaultName}`
  return code
}

// data-src="<line>" on every element written in an html`...` template (also inside ${...} in one)
export function tagTemplates(code) {
  let out = '', i = 0, line = 1
  const n = code.length
  const stack = []   // {tpl: true, html} or {expr: true, depth}
  const copy = j => { const s = code.slice(i, j); for (const ch of s) if (ch === '\n') line++; out += s; i = j }
  while (i < n) {
    const c = code[i]
    const top = stack[stack.length - 1]
    if (top?.tpl) {
      if (c === '\\') { copy(Math.min(n, i + 2)); continue }
      if (c === '`') { stack.pop(); copy(i + 1); continue }
      if (c === '$' && code[i + 1] === '{') { stack.push({ expr: true, depth: 0 }); copy(i + 2); continue }
      if (top.html && c === '<') { const m = /^<([a-z][\w-]*)/.exec(code.slice(i, i + 64)); if (m) { copy(i + m[0].length); out += ` data-src="${line}"`; continue } }
      copy(i + 1); continue
    }
    if (c === '"' || c === "'") { let j = i + 1; while (j < n && code[j] !== c && code[j] !== '\n') { if (code[j] === '\\') j++; j++ } copy(Math.min(n, j + 1)); continue }
    if (c === '/' && code[i + 1] === '/') { const j = code.indexOf('\n', i); copy(j < 0 ? n : j); continue }
    if (c === '/' && code[i + 1] === '*') { const j = code.indexOf('*/', i + 2); copy(j < 0 ? n : j + 2); continue }
    if (c === '`') { stack.push({ tpl: true, html: /\bhtml\s*$/.test(out.slice(-16)) }); copy(i + 1); continue }
    if (top?.expr) { if (c === '{') top.depth++; else if (c === '}') { if (top.depth === 0) { stack.pop(); copy(i + 1); continue } top.depth-- } }
    copy(i + 1)
  }
  return out
}

// Every html`...` template must close what it opens, as JSX must: a half-applied edit (one block of several) can
// leave a template unbalanced, and htm would build a tree that breaks the page (and its state) instead of failing.
// This is the check React's target gets from its compile step. Returns {message, line} or null.
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr'])
export function checkTemplates(code) {
  const n = code.length
  let i = 0, line = 1
  const stack = []   // {tpl, html, text, line} or {expr, depth}
  const done = []    // finished html templates: {text, line}
  const top = () => stack[stack.length - 1]
  while (i < n) {
    const c = code[i], t = top()
    if (c === '\n') line++
    if (t?.tpl) {
      if (c === '\\') { t.text += code.slice(i, i + 2); if (code[i + 1] === '\n') line++; i += 2; continue }
      if (c === '`') { stack.pop(); if (t.html) done.push(t); i++; continue }
      if (c === '$' && code[i + 1] === '{') { t.text += '\u0000'; stack.push({ expr: true, depth: 0 }); i += 2; continue }
      t.text += c; i++; continue
    }
    if (c === '"' || c === "'") { let j = i + 1; while (j < n && code[j] !== c && code[j] !== '\n') { if (code[j] === '\\') j++; j++ } i = j + 1; continue }
    if (c === '/' && code[i + 1] === '/') { const j = code.indexOf('\n', i); i = j < 0 ? n : j; continue }
    if (c === '/' && code[i + 1] === '*') { const j = code.indexOf('*/', i + 2); for (const ch of code.slice(i, j < 0 ? n : j)) if (ch === '\n') line++; i = j < 0 ? n : j + 2; continue }
    if (c === '`') { stack.push({ tpl: true, html: /\bhtml\s*$/.test(code.slice(Math.max(0, i - 16), i)), text: '', line }); i++; continue }
    if (t?.expr) { if (c === '{') t.depth++; else if (c === '}') { if (t.depth === 0) { stack.pop(); i++; continue } t.depth-- } }
    i++
  }
  if (stack.some(x => x.tpl)) return { message: 'a template literal is not closed', line: stack.find(x => x.tpl).line }
  for (const t of done) {
    const open = []
    for (const m of t.text.matchAll(/<(\/?)([a-zA-Z][\w-]*|\u0000)?((?:[^>"']|"[^"]*"|'[^']*')*?)(\/?)>/g)) {
      const [, close, name = '', , self] = m
      const ln = t.line + (t.text.slice(0, m.index).match(/\n/g) || []).length
      if (close) {
        const want = open.pop()
        if (!want) return { message: `</${name || '/'}> closes nothing in this html template`, line: ln }
        if (name && name !== '\u0000' && want.name !== name) return { message: `<${want.name === '\u0000' ? '${...}' : want.name}> (line ${want.line}) is closed by </${name}>`, line: ln }
      } else if (!self) {
        if (VOID.has(name.toLowerCase())) return { message: `<${name}> must be written <${name} /> in an html template`, line: ln }
        open.push({ name, line: ln })
      }
    }
    if (open.length) { const o = open.at(-1); return { message: `<${o.name === '\u0000' ? '${...}' : o.name}> is not closed in its html template`, line: o.line } }
  }
  return null
}

export function preparePreact(source, { tag = true, guard = true, reg = true } = {}) {
  let code = rewriteModule(source)
  if (tag) code = tagTemplates(code)
  if (guard) code = guardLoops(code)
  const names = [...new Set([...source.matchAll(TOP)].map(m => m[1] || m[2]).filter(Boolean))]
  const regs = reg && names.length ? `\n;try { __skyspell_reg({ ${names.map(n => `${JSON.stringify(n)}: typeof ${n} === 'undefined' ? undefined : ${n}`).join(', ')} }) } catch (e) {}` : ''
  return { code: code + (regs || '') }
}

export function compile(source) {
  const t0 = performance.now()
  try {
    const bad = checkTemplates(source)
    if (bad) return { error: { kind: 'compile', message: bad.message, line: bad.line }, ms: Math.round(performance.now() - t0) }
    return { code: preparePreact(source).code, ms: Math.round(performance.now() - t0) }
  }
  catch (e) { return { error: { kind: 'compile', message: String(e.message || e).slice(0, 600) }, ms: Math.round(performance.now() - t0) } }
}
