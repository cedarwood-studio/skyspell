// The Plain HTML kind's page step: the document to what the frame runs. Every element written in the markup is
// tagged with its source line (data-src, for pointing); the app's own <script> elements are taken out and handed to
// the frame with the line they start on (their loops guarded); library scripts by URL are listed to be loaded first.
// Runs in the tool page; it only transforms text, it never runs it.
import { guardLoops } from '../loop-guard.js'

const RAW = /^<(script|style|textarea|title)\b/i

// split the document into markup (tagged, scripts removed, line count kept), inline scripts and library URLs
export function preparePlain(source, { tag = true, guard = true } = {}) {
  const src = String(source)
  let html = '', i = 0, line = 1
  const scripts = [], libs = []
  const n = src.length
  const count = s => { for (const ch of s) if (ch === '\n') line++ }
  while (i < n) {
    const lt = src.indexOf('<', i)
    if (lt < 0) { html += src.slice(i); break }
    html += src.slice(i, lt); count(src.slice(i, lt)); i = lt
    if (src.startsWith('<!--', i)) { const e = src.indexOf('-->', i + 4); const j = e < 0 ? n : e + 3; html += src.slice(i, j); count(src.slice(i, j)); i = j; continue }
    const open = /^<([a-zA-Z][\w-]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/.exec(src.slice(i, i + 4000))
    if (!open) { html += '<'; i++; continue }
    const name = open[1].toLowerCase()
    if (RAW.test(open[0])) {
      const close = src.toLowerCase().indexOf(`</${name}`, i + open[0].length)
      const endTag = close < 0 ? n : src.indexOf('>', close) + 1 || n
      const whole = src.slice(i, endTag)
      if (name === 'script') {
        const srcAttr = /\bsrc\s*=\s*["']([^"']+)["']/i.exec(open[2])
        const type = (/\btype\s*=\s*["']([^"']*)["']/i.exec(open[2])?.[1] || '').toLowerCase()
        if (srcAttr) { if (/^https:\/\//.test(srcAttr[1])) libs.push(srcAttr[1].replace(/&amp;/g, '&')) }
        else if (!type || /javascript|^module$/.test(type)) {
          const code = src.slice(i + open[0].length, close < 0 ? n : close)
          scripts.push({ line, code: guard ? guardLoops(code) : code })
        }
        html += '\n'.repeat((whole.match(/\n/g) || []).length)   // the element goes; its lines stay
      } else html += whole
      count(whole); i = endTag; continue
    }
    // inline handlers written in the markup get the loop guard too
    const attrs = guard ? open[2].replace(/(\son[a-z]+\s*=\s*")([^"]*)"/gi, (m, a, v) => a + (/\b(for|while|do)\b/.test(v) ? guardLoops(v) : v) + '"') : open[2]
    html += tag ? `<${open[1]} data-src="${line}"${attrs}>` : `<${open[1]}${attrs}>`
    count(open[0]); i += open[0].length
  }
  return { html, scripts, libs }
}

export function compile(source) {
  const t0 = performance.now()
  try { return { code: JSON.stringify(preparePlain(source)), ms: Math.round(performance.now() - t0) } }
  catch (e) { return { error: { kind: 'compile', message: String(e.message || e).slice(0, 600) }, ms: Math.round(performance.now() - t0) } }
}
