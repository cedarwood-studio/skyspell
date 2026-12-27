// The React target's page step: the source file to what the frame runs. Sucrase turns JSX into calls to the frame's
// __h (which tags each element with its source line) and imports into require(); the file's top-level functions
// are handed to the frame for Fast Refresh. Runs in the tool page; it only transforms text, it never runs it.
import { transform } from '../vendor/sucrase.js'
import { guardLoops } from '../loop-guard.js'

// top-level function and const declarations, by name (the frame registers the capitalized ones as components)
const TOP = /^(?:export\s+(?:default\s+)?)?(?:async\s+)?(?:function\s*\*?\s*([A-Za-z_$][\w$]*)|(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*=)/gm

export { guardLoops }

export function compile(source) {
  const t0 = performance.now()
  try {
    const out = transform(source, { transforms: ['jsx', 'imports'], jsxPragma: '__h', jsxFragmentPragma: '__F', production: false, filePath: 'App.jsx' }).code
    const names = [...new Set([...source.matchAll(TOP)].map(m => m[1] || m[2]).filter(Boolean))]
    const reg = names.length ? `\n;try { __skyspell_reg({ ${names.map(n => `${JSON.stringify(n)}: typeof ${n} === 'undefined' ? undefined : ${n}`).join(', ')} }) } catch (e) {}` : ''
    return { code: guardLoops(out) + reg, ms: Math.round(performance.now() - t0) }
  } catch (e) {
    return { error: { kind: 'compile', message: String(e.message || e).slice(0, 600), ...(e.loc?.line ? { line: e.loc.line } : {}) }, ms: Math.round(performance.now() - t0) }
  }
}

// keep the transformer warm: the first transform is the slow one
compile('export default function A() { return <div /> }')
