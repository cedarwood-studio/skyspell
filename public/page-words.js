// The page's words and small helpers, with no state and no DOM of their own: public/app.js imports them, and
// test/page-words.test.mjs runs them in Node. tipText reads the button it is given; micUnsupported reads the window and
// navigator it is given, the page's own by default.
// the button's name, then what it does (or why it cannot act now): the name lives nowhere else on an icon button
export function tipText(b) {
  const name = b.getAttribute('aria-label') || '', desc = b.dataset.tip || ''
  if (!desc || desc === name) return name
  if (!name || desc.toLowerCase().startsWith(name.toLowerCase())) return desc
  return `${name}${name.includes(':') ? '.' : ':'} ${desc}`
}
export function listOf(xs) { return xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}` }
export const when = iso => { const d = new Date(iso); return isNaN(d) ? '' : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) }
// What to tell a person when the microphone cannot start: one sentence, and the one thing to try next. Typing always works.
export function micUnsupported(win = window, nav = navigator) {
  if (!win.isSecureContext) return 'This browser will not open the microphone on this address. Open Skyspell with the link it printed (it starts with http://localhost), or type below.'
  if (!nav.mediaDevices?.getUserMedia || !win.AudioContext || !win.AudioWorkletNode) return 'This browser cannot use the microphone for Skyspell. Try the current Firefox, Chrome or Edge, or type below.'
  return ''
}
export function micProblem(e) {
  const n = e?.name || ''
  if (n === 'NotAllowedError' || n === 'SecurityError') return 'The browser blocked the microphone. Allow it for this page (the icon at the left of the address bar), then press Talk again, or type below.'
  if (n === 'NotFoundError' || n === 'OverconstrainedError') return 'No microphone was found. Plug one in, then press Talk again, or type below.'
  if (n === 'NotReadableError' || n === 'AbortError') return 'Another program is using the microphone. Close it, then press Talk again, or type below.'
  return `The microphone could not be started (${n || 'unknown problem'}). Reload the page and press Talk again, or type below.`
}
export const ended = m => `${m.reason === 'replay done' || m.reason === 'replay failed' ? 'Replay' : 'Voice'} ended (${m.reason})${m.usd ? `, about $${m.usd.toFixed(3)}` : ''}.`
export const clock = ms => { const s = Math.max(0, Math.round(ms / 1000)); return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s` }
export const upper = t => t.replace(/^./, c => c.toUpperCase())
export const mbText = n => `${(n / 1048576).toFixed(1)} MB`
export const isImage = f => f && (/^image\//.test(f.type || '') || /\.(png|jpe?g|webp)$/i.test(f.name || ''))
export const isTextFile = f => f && /\.(csv|tsv|json|txt|md)$/i.test(f.name || '')
