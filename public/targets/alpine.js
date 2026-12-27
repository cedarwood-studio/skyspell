// The Alpine target's page step: no compile. The document and its patches go to the frame as they are, except that
// loops in Alpine expressions (x-data methods, @click handlers) get the loop guard, so an endless loop in an attribute
// is stopped like one in code. Runs in the tool page; it only transforms text.
import { guardLoops } from '../loop-guard.js'

const EXPR_ATTR = /(\s(?:x-[\w:.-]+|@[\w.:-]+|:[\w.-]+)=")([^"]*)"/g
export const guardAttrs = html => String(html).replace(EXPR_ATTR, (m, a, v) => a + (/\b(for|while|do)\b/.test(v) ? guardLoops(v) : v) + '"')
const guardPatch = p => (p.p === 'attr' && p.value != null && /^(x-|@|:)/.test(p.name) ? { ...p, value: guardAttrs(` ${p.name}="${p.value}"`).replace(/^ [^=]+="([\s\S]*)"$/, '$1') } : p.html ? { ...p, html: guardAttrs(p.html) } : p)

export function compile(source, { patches = null, base = null, hash = null } = {}) {
  const t0 = performance.now()
  const code = JSON.stringify({ source: guardAttrs(source), patches: patches && patches.map(guardPatch), base, hash })
  return { code, ms: Math.round(performance.now() - t0) }
}
