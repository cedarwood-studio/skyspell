// Toasts: the short notices the page raises (what a button did, why it cannot act, a link copied, a change that landed).
// One region outside the tool panel, so it never covers the tool's own controls (Talk, the buttons, the request field,
// Send, the share panel); where it sits is in app.css. Newest nearest the edge, at most three shown and the older ones
// behind a "+N more" button; the same message again is one toast with a count; a press anywhere on a toast, or its
// close button, or Escape on it, dismisses it; ordinary ones dissolve by themselves, and hovering or focusing one holds
// its timer. Errors stay until dismissed. Nothing here takes the focus, and everything can be dismissed.
//
// While a demonstration is being captured ("Show the problem") the region is hidden and its timers wait, so a toast is never
// in the clip; they come back, in order, when it ends. Screen readers are told of each new toast once, by two small live
// regions of their own (polite, and assertive for an error); the visible toasts are not live regions, so none is read twice.
//
// Progress belongs to running work and is shown in the working line, not here (app.js).
export const TOASTS = { shown: 3, kept: 12, ms: 3500 }

export function createToasts({ list, moreItem, status, alert, doc = document }) {
  let items = [], showAll = false, n = 0, suspended = false
  const byEl = new Map()
  const more = moreItem.firstElementChild   // the button in the list's last item

  function arm(it) {
    clearTimeout(it.timer); it.timer = 0
    if (it.sticky || it.held || suspended) return
    it.due = Date.now() + it.left
    it.timer = setTimeout(() => dismiss(it.id), it.left)
  }
  function hold(it, on) {
    if (on === it.held || it.sticky) return
    it.held = on
    if (on) { clearTimeout(it.timer); it.timer = 0; it.left = Math.max(1200, (it.due || 0) - Date.now()) }   // (a second or so more once it is let go, so it can be read)
    else arm(it)
  }
  function dismiss(id) {
    const i = items.findIndex(x => x.id === id)
    if (i < 0) return
    clearTimeout(items[i].timer)
    items.splice(i, 1)
    draw()
  }
  function build(it) {
    const li = doc.createElement('li')
    li.className = `toast${it.kind === 'error' ? ' toast-error' : ''}`
    li.dataset.id = String(it.id)
    const text = doc.createElement('span'); text.className = 'toast-text'; text.textContent = it.text
    const count = doc.createElement('span'); count.className = 'toast-count'; count.textContent = it.count > 1 ? `×${it.count}` : ''
    count.setAttribute('aria-label', it.count > 1 ? `${it.count} times` : '')
    const x = doc.createElement('button')
    x.type = 'button'; x.className = 'toast-x'; x.textContent = '×'
    x.setAttribute('aria-label', 'Dismiss this notice'); x.title = 'Dismiss'
    x.onclick = e => { e.stopPropagation(); dismiss(it.id) }
    li.append(text, count, x)
    // a press anywhere on it dismisses it (not the end of selecting its words)
    li.addEventListener('click', () => { if (String(doc.getSelection?.() || '')) return; dismiss(it.id) })
    li.addEventListener('keydown', e => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); dismiss(it.id) } })
    li.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') hold(it, true) })
    li.addEventListener('pointerleave', () => { if (!li.contains(doc.activeElement)) hold(it, false) })
    li.addEventListener('focusin', () => hold(it, true))
    li.addEventListener('focusout', e => { if (!li.contains(e.relatedTarget) && !li.matches(':hover')) hold(it, false) })
    return li
  }
  // the page shows the newest first; the edge it sits at decides which way that reads (app.css)
  function draw() {
    const shown = showAll ? items : items.slice(0, TOASTS.shown)
    const keep = new Set(shown.map(i => i.id))
    for (const [id, el] of byEl) if (!keep.has(id) || !items.some(i => i.id === id)) {
      el.remove(); byEl.delete(id)
      // (a toast the pointer or the focus was on, taken off the screen by newer ones, never gets its leave: its hold is let go)
      const gone = items.find(i => i.id === id)
      if (gone && gone.held) { gone.held = false; gone.left = Math.max(gone.left || 0, 1500); arm(gone) }
    }
    shown.forEach((it, k) => {
      let el = byEl.get(it.id)
      if (!el) { el = build(it); byEl.set(it.id, el) }
      const count = el.querySelector('.toast-count'), label = it.count > 1 ? `\u00d7${it.count}` : ''
      if (count.textContent !== label) { count.textContent = label; count.setAttribute('aria-label', it.count > 1 ? `${it.count} times` : '') }
      if (list.children[k] !== el) list.insertBefore(el, list.children[k] || moreItem)
    })
    const extra = items.length - TOASTS.shown
    moreItem.hidden = extra <= 0
    more.textContent = showAll ? 'Show fewer' : `+${extra} more`
    more.setAttribute('aria-expanded', String(showAll))
    if (extra <= 0) showAll = false
  }
  more.onclick = () => { showAll = !showAll; draw() }

  // told once to a screen reader, in a region made for it (an error in the assertive one)
  function say(it) {
    const el = it.kind === 'error' ? alert : status
    if (!el) return
    const words = `${it.text}${it.count > 1 ? `, ${it.count} times` : ''}`
    el.textContent = ''
    setTimeout(() => { el.textContent = words }, 60)
  }
  // while a demonstration is captured: nothing shows and no timer runs; afterwards each toast has at least two seconds
  function suspend(on) {
    if (on === suspended) return
    suspended = on
    list.parentElement.dataset.suspended = on ? '1' : ''
    for (const it of items) {
      if (on) { clearTimeout(it.timer); it.timer = 0; if (!it.sticky && it.due) it.left = Math.max(2000, it.due - Date.now()) }
      else { it.left = Math.max(it.left || 0, 2000); arm(it) }
    }
    if (!on) for (const it of [...items].reverse()) if (it.unsaid) { it.unsaid = false; say(it) }
  }
  // text; opts: { ms, kind: 'info' | 'error', sticky }
  function show(text, { ms = TOASTS.ms, kind = 'info', sticky = kind === 'error' } = {}) {
    text = String(text ?? '').replace(/\s+/g, ' ').trim()
    if (!text) return null
    let it = items.find(x => x.text === text && x.kind === kind)
    if (it) { items.splice(items.indexOf(it), 1); it.count++ } else it = { id: ++n, text, kind, count: 1, held: false }
    it.sticky = sticky; it.left = ms
    items.unshift(it)
    if (items.length > TOASTS.kept) for (const old of items.splice(TOASTS.kept)) clearTimeout(old.timer)
    arm(it)
    draw()
    if (suspended) it.unsaid = true; else say(it)
    return it.id
  }
  function clear() { for (const it of items) clearTimeout(it.timer); items = []; showAll = false; draw() }
  return { show, dismiss, clear, suspend, count: () => items.length }
}
