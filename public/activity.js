// The squares under Talk: one per piece of work the server is running (a model call, a background agent), from the
// server's activity events. Each says what it is in its tooltip; the legend is under More. The page is told of every
// change (onChange), to say beside them whether anything is working and what (app.js, the work row).
export const NAMES = { fast: 'Fast model', strong: 'Builder', team: 'Background agent', think: 'Thinking' }
export function createActivity(box, onChange = () => {}) {
  const live = new Map()
  let started = 0
  const seen = new Set()
  const label = () => {
    const n = { fast: 0, strong: 0, team: 0, think: 0 }
    for (const e of live.values()) n[e.kind] = (n[e.kind] || 0) + 1
    const parts = Object.entries(n).filter(([, c]) => c).map(([k, c]) => (k === 'think' ? 'thinking' : `${c} ${NAMES[k].toLowerCase()}${c > 1 ? (k === 'team' ? 's' : ' calls') : ''}`))
    box.setAttribute('aria-label', parts.length ? `Working: ${parts.join(', ')}` : 'Nothing working')
    onChange()
  }
  const add = e => {
    if (!e || typeof e.id !== 'string' || live.has(e.id)) return
    const kind = NAMES[e.kind] ? e.kind : 'strong'
    const el = document.createElement('span')
    el.className = `sq sq-${kind}`
    if (e.shade) el.dataset.shade = String(e.shade).slice(0, 12)
    el.title = `${NAMES[kind]}${e.shade ? ` (${e.shade})` : ''}: ${String(e.label || '').slice(0, 120)}`
    live.set(e.id, { kind, el, label: String(e.label || '').slice(0, 120), shade: e.shade ? String(e.shade).slice(0, 12) : '', group: e.group ? String(e.group) : '' })
    box.append(el)
    started++
    seen.add(kind)
  }
  const remove = id => { const e = live.get(id); if (e) { e.el.remove(); live.delete(id) } }
  return {
    handle(m) {
      if (m.op === 'start') add(m)
      else if (m.op === 'end') remove(String(m.id))
      else if (m.op === 'all' && Array.isArray(m.list)) { for (const id of [...live.keys()]) remove(id); m.list.slice(0, 40).forEach(add) }
      label()
    },
    clear() { for (const id of [...live.keys()]) remove(id); label() },
    // what is working, in the order it started: { kind, label, shade, group }
    list: () => [...live.values()].map(({ kind, label, shade, group }) => ({ kind, label, shade, group })),
    // for tests: what is showing, and how many have come and gone
    state: () => ({ live: [...live.values()].map(e => e.kind), started, seen: [...seen] }),
  }
}
