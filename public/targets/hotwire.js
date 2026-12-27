// The Hotwire target's page step: no compile. The document and its Turbo Stream patches go to the frame as they are,
// except that loops in Stimulus controllers get the loop guard. Runs in the tool page; it only transforms text.
import { guardLoops } from '../loop-guard.js'

const CONTROLLER = /(<script\b[^>]*type="text\/x-controller"[^>]*>)([\s\S]*?)(<\/script>)/g
export const guardControllers = html => String(html).replace(CONTROLLER, (m, a, code, b) => a + guardLoops(code) + b)

export function compile(source, { patches = null, base = null, hash = null } = {}) {
  const t0 = performance.now()
  const code = JSON.stringify({ source: guardControllers(source), patches: patches && patches.map(p => (p.html ? { ...p, html: guardControllers(p.html) } : p)), base, hash })
  return { code, ms: Math.round(performance.now() - t0) }
}
