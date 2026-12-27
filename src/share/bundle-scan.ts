// Finds an import whose path is built at run time: import(`./${n}.js`), import('./' + n), require('../' + n). esbuild turns such an
// import into a glob over the folder it is bundled from, and bundles every file that matches: for a library fetched at share
// time that would be files of this machine in a public page. Such a library is refused whatever else keeps the build apart.
// Returns a short quote of the first one, or null. (A path that is a variable alone is not a glob and is left as it is: it
// fails at view time, where the policy refuses what it names.)
export function computedImport(text: unknown) {
  const s = String(text)
  const re = /(?<![\w$.])(import|require)\s*\(/g
  let m
  while ((m = re.exec(s))) {
    let i = m.index + m[0].length, depth = 0, str = false, plus = false, dyn = false
    scan: for (; i < s.length; i++) {
      const c = s[i]
      if (c === '"' || c === "'") { str = true; for (i++; i < s.length && s[i] !== c; i++) if (s[i] === '\\') i++ }
      else if (c === '`') {
        str = true
        for (i++; i < s.length && s[i] !== '`'; i++) {
          if (s[i] === '\\') i++
          else if (s[i] === '$' && s[i + 1] === '{') { dyn = true; break scan }
        }
      } else if (c === '(' || c === '[' || c === '{') depth++
      else if (c === ')' || c === ']' || c === '}') { if (depth === 0) break; depth-- }
      else if (c === ',' && depth === 0) break
      else if (c === '+' && depth === 0) plus = true
    }
    if (str && (dyn || plus)) return s.slice(m.index, Math.min(s.length, m.index + 60)).replace(/\s+/g, ' ')
  }
  return null
}
