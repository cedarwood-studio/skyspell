// Shared by the code targets' page steps (React, Preact) and the patch targets' (expressions in Alpine attributes,
// Stimulus controllers): pure text, no browser needed.
// Loop guard: __skyspell_guard() at the top of every braced loop body (and in place of an empty one), so an endless loop
// throws instead of freezing the frame (and, where the browser runs the frame in the page's process, the page).
// A small scanner that skips strings, template literals and comments; line numbers are kept.
export function guardLoops(code) {
  let out = '', i = 0
  const n = code.length
  const skipString = q => { let j = i + 1; while (j < n && code[j] !== q) { if (code[j] === '\\') j++; j++ } return j + 1 }
  while (i < n) {
    const c = code[i]
    if (c === '"' || c === "'" || c === '`') { const j = skipString(c); out += code.slice(i, j); i = j; continue }
    if (c === '/' && code[i + 1] === '/') { const j = code.indexOf('\n', i); const e = j < 0 ? n : j; out += code.slice(i, e); i = e; continue }
    if (c === '/' && code[i + 1] === '*') { const j = code.indexOf('*/', i + 2); const e = j < 0 ? n : j + 2; out += code.slice(i, e); i = e; continue }
    const m = /^(for|while)\s*\(/.exec(code.slice(i, i + 12))
    if (m && !/[\w$.]/.test(code[i - 1] || '')) {
      // copy up to the matching close paren
      let j = i + m[0].length, depth = 1
      while (j < n && depth) { const d = code[j]; if (d === '"' || d === "'" || d === '`') { const save = i; i = j; j = skipString(d); i = save; continue } if (d === '(') depth++; else if (d === ')') depth--; j++ }
      out += code.slice(i, j); i = j
      let k = i; while (k < n && /\s/.test(code[k])) k++
      if (code[k] === '{') { out += code.slice(i, k + 1) + '__skyspell_guard();'; i = k + 1 }
      else if (code[k] === ';') { out += code.slice(i, k) + '{__skyspell_guard()}'; i = k + 1 }
      continue
    }
    if (code.startsWith('do', i) && !/[\w$.]/.test(code[i - 1] || '') && /^do\s*\{/.test(code.slice(i, i + 8))) { const k = code.indexOf('{', i); out += code.slice(i, k + 1) + '__skyspell_guard();'; i = k + 1; continue }
    out += c; i++
  }
  return out
}
