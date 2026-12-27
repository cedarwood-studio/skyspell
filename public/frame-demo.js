// Show the problem, in the app's frame: while a demonstration runs, a timeline of what the user did and what the app
// did, and a few pictures at the moments that matter. Both are made here, in the frame, from what the frame itself sees
// (nothing is read from the rest of the page, and no permission is asked), and handed to the tool page when it asks.
//   in:  {lu:'demo-start'}   {lu:'demo-stop'}   {lu:'demo-drop'} (Stop everything: forget it all)
//   out: {lu:'demo-result', ok, timeline: [{t, k, ...}], pictures: [{t, why, image (a JPEG Blob), w, h, notes}], ms}
// The timeline is facts, never what the user typed: a control key is its name (Enter, an arrow, Tab, Space), any
// character key is only "a character key", and typing into a field is "typed N characters into a text field" with the
// field's kind and label. An element is named by its tag, its label or a few words of its own text.
// The timeline holds at most MAX_EVENTS events and the frame at most MAX_PICS pictures at once (the best six are sent).
(() => {
  const SKY = window.SKY
  if (!SKY?.takePicture || !SKY.native) return
  const P = window.parent
  const post = m => P.postMessage(m, '*')
  // the runtime's own timers (the app's are wrapped by frame-base.js; these are not the app's)
  const { setTimeout, clearTimeout, setInterval, clearInterval, addEventListener, removeEventListener } = SKY.native
  const MAX_MS = 22000, MAX_EVENTS = 300, MAX_PICS = 12, SEND_PICS = 6, MIN_GAP = 900
  const PIC = { side: 768, bytes: 110000 }
  let run = null

  const clip = (s, n) => String(s ?? '').replace(/\s+/g, ' ').trim().slice(0, n)
  const isEditable = el => !!el && (el.isContentEditable || (el.localName === 'textarea') || (el.localName === 'input' && !/^(button|submit|reset|checkbox|radio|range|color|file|image)$/i.test(el.type || 'text')))
  const fieldKind = el => (el.localName === 'input' ? (el.type === 'password' ? 'password' : el.type || 'text') : el.localName === 'textarea' ? 'text' : 'editable')
  // a short name for an element: what a person would call it
  function nameOf(el) {
    if (!(el instanceof Element)) return 'the page'
    const e = el.closest('button, a, input, select, textarea, summary, [role], label, canvas, svg, img, li, h1, h2, h3, p, td, th, div, span') || el
    const tag = e.localName
    if (tag === 'input' && e.type === 'password') return 'a password field'
    const label = e.getAttribute('aria-label') || e.getAttribute('title') || e.getAttribute('alt') || (tag === 'input' || tag === 'textarea' ? e.getAttribute('placeholder') : '') || ''
    // (one or two characters on a part are a key of a PIN pad or a keyboard, so they are not named)
    let own = tag === 'canvas' || tag === 'input' || tag === 'textarea' || tag === 'select' ? '' : clip(e.textContent, 40)
    if ([...own].length <= 2) own = ''
    const word = { a: 'a link', button: 'a button', input: 'a field', textarea: 'a text field', select: 'a menu', canvas: 'the drawing', svg: 'a graphic', img: 'a picture', li: 'a list item', summary: 'a toggle' }[tag] || (tag.startsWith('h') && tag.length === 2 ? 'a heading' : 'a part of the page')
    const what = clip(label || own, 40)
    return what ? `${word} "${what}"` : word
  }
  const rel = (x, y) => (innerWidth && innerHeight ? { x: Math.round(100 * x / innerWidth), y: Math.round(100 * y / innerHeight) } : {})

  function note(ev) {
    if (!run) return
    const t = Date.now() - run.t0
    const last = run.events.at(-1)
    // the same thing again at once (a key held down, a pointer jittering) is one event with a count
    if (last && last.k === ev.k && last.key === ev.key && last.what === ev.what && t - last.t < 400 && ev.k !== 'error' && ev.k !== 'console') { last.n = (last.n || 1) + 1; last.t2 = t; return }
    if (run.events.length >= MAX_EVENTS) { run.cutEvents = true; return }
    run.events.push({ t, ...ev })
  }

  // ---------- pictures ----------
  // A moment worth a picture is wanted, not taken at once: pictures are not closer together than MIN_GAP, and while one
  // is waiting for its turn a more important moment (an error over a tap over a change) takes its place. Candidates are
  // kept as they are taken and the best are chosen at the end.
  async function snap(why, prio) {
    if (!run) return
    run.busy = true
    const at = Date.now() - run.t0
    try {
      const r = await SKY.takePicture(PIC)
      if (run && r?.ok && r.image instanceof Blob) { run.lastPic = Date.now() - run.t0; run.pics.push({ t: at, why, prio, image: r.image, w: r.w, h: r.h, notes: r.notes || [] }) }
      else if (run && !r?.ok) run.picFails.push(String(r?.reason || 'no picture').slice(0, 120))
    } finally { if (run) run.busy = false }
  }
  function want(why, prio) {
    if (!run || run.pics.length >= MAX_PICS) return
    if (!run.want || prio < run.want.prio) run.want = { why, prio }
    pump()
  }
  function pump() {
    if (!run || run.busy || run.pumping || !run.want) return
    const wait = Math.max(0, MIN_GAP - (Date.now() - run.t0 - run.lastPic))
    if (wait > 0) { run.pumping = setTimeout(() => { if (run) { run.pumping = null; pump() } }, wait); return }
    const w = run.want; run.want = null
    snap(w.why, w.prio).then(pump)
  }
  const later = (why, prio, ms) => { if (!run) return; const id = setTimeout(() => { run?.timers.delete(id); want(why, prio) }, ms); run.timers.add(id) }

  // ---------- what the user does ----------
  const onDown = e => {
    if (!run || !e.isTrusted) return
    const where = rel(e.clientX, e.clientY)
    note({ k: e.pointerType === 'touch' ? 'tap' : 'click', what: nameOf(e.target), ...where })
    later('after a tap or click', 2, 450)
  }
  const NAMED = { ' ': 'Space', Enter: 'Enter', Escape: 'Escape', Tab: 'Tab', Backspace: 'Backspace', Delete: 'Delete', ArrowUp: 'ArrowUp', ArrowDown: 'ArrowDown', ArrowLeft: 'ArrowLeft', ArrowRight: 'ArrowRight' }
  // what is typed is never recorded: that typing happened, the kind and label of the field, and how many characters
  const fieldLabel = el => clip(el.getAttribute?.('aria-label') || el.getAttribute?.('placeholder') || el.labels?.[0]?.textContent || el.getAttribute?.('name') || '', 40)
  function flushTyping() {
    const ty = run?.typing
    if (!ty) return
    run.typing = null
    note({ k: 'type', field: ty.kind, chars: ty.n, ...(ty.label ? { label: ty.label } : {}) })
  }
  const onKey = e => {
    if (!run || !e.isTrusted) return
    const el = e.target
    if (isEditable(el)) {
      const kind = fieldKind(el)
      if (e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
        if (!run.typing || run.typing.el !== el) { flushTyping(); run.typing = { el, kind, n: 0, label: fieldLabel(el) } }
        run.typing.n++
        clearTimeout(run.typing.timer); run.typing.timer = setTimeout(flushTyping, 700)
        return
      }
      flushTyping()
      if (NAMED[e.key]) { note({ k: 'key', key: NAMED[e.key], what: `in ${kind === 'password' ? 'a password field' : 'a ' + kind + ' field'}` }); if (e.key === 'Enter') later('after a key press', 2, 450) }
      return
    }
    // outside a field: a control key by its name; any character key only as "a character key" (it may be a PIN pad or a
    // canvas editor: what was pressed is not sent)
    const key = NAMED[e.key] || (/^F\d{1,2}$/.test(e.key) ? e.key : e.key.length === 1 ? 'a character key' : null)
    if (!key) return
    note({ k: 'key', key })
    later('after a key press', 2, 450)
  }
  const onBlur = () => flushTyping()
  const onScroll = () => { if (run) { clearTimeout(run.scrollT); run.scrollT = setTimeout(() => note({ k: 'scroll', y: Math.round(scrollY) }), 250) } }
  const onResize = () => { if (run) { clearTimeout(run.resizeT); run.resizeT = setTimeout(() => note({ k: 'page', what: `the frame was resized to ${innerWidth} by ${innerHeight}` }), 250) } }
  const onHash = () => note({ k: 'page', what: 'the address changed to ' + clip(location.hash || location.pathname, 80) })
  const onVis = () => note({ k: 'page', what: document.visibilityState === 'hidden' ? 'the page was hidden' : 'the page was shown again' })

  // ---------- what the app does ----------
  const onError = e => {
    if (!run) return
    note({ k: 'error', what: clip(e.message || e.error?.message || 'an error', 200) })
    later('after an error', 1, 150)
  }
  const onReject = e => { if (run) { note({ k: 'error', what: clip('an unhandled promise rejection: ' + (e.reason?.message || e.reason || ''), 200) }); later('after an error', 1, 150) } }
  const realConsole = {}
  function hookConsole() {
    for (const m of ['error', 'warn']) {
      realConsole[m] = console[m]
      console[m] = function (...a) {
        try { if (run) { note({ k: 'console', level: m, what: clip(a.map(x => (x instanceof Error ? x.message : typeof x === 'object' ? '' : String(x))).join(' '), 200) }); if (m === 'error') later('after a console error', 1, 150) } } catch {}
        return realConsole[m].apply(this, a)
      }
    }
  }
  function unhookConsole() { for (const m of ['error', 'warn']) if (realConsole[m]) { console[m] = realConsole[m]; delete realConsole[m] } }
  const realHistory = {}
  function hookHistory() {
    for (const m of ['pushState', 'replaceState']) {
      realHistory[m] = history[m]
      history[m] = function (...a) { const r = realHistory[m].apply(this, a); try { onHash() } catch {} return r }
    }
  }
  function unhookHistory() { for (const m of ['pushState', 'replaceState']) if (realHistory[m]) { history[m] = realHistory[m]; delete realHistory[m] } }

  // the page changing under it: a burst of changes, settled, counted, with the first words that changed
  function watchDom() {
    let n = 0, first = '', timer = null
    const mo = new MutationObserver(list => {
      for (const m of list) {
        n++
        if (!first) first = m.type === 'characterData' ? clip(m.target.data, 60) : m.type === 'childList' ? clip([...m.addedNodes].map(x => x.textContent).join(' '), 60) : ''
      }
      clearTimeout(timer)
      timer = setTimeout(() => {
        if (!run) return
        note({ k: 'change', n, ...(first ? { text: first } : {}) })
        if (n >= 3) later('after the page changed', 3, 150)
        n = 0; first = ''
      }, 350)
    })
    mo.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: false })
    return () => { mo.disconnect(); clearTimeout(timer) }
  }
  // a drawing area: whether it is moving, said when that changes
  function watchCanvas() {
    let state = null, busy = false
    const id = setInterval(async () => {
      if (busy || !run) return
      busy = true
      try {
        const s = await SKY.canvasSig()
        if (!run) return
        const now = s ? (s.parts.includes('blank') ? 'could not be read (it reads as empty)' : s.animated ? 'moving' : 'still') : null
        if (now && now !== state) { note({ k: 'canvas', what: `the drawing area is ${now}` }); state = now }
      } catch {} finally { busy = false }
    }, 1500)
    return () => clearInterval(id)
  }

  function start() {
    if (run) stop(true)
    run = { t0: Date.now(), events: [], pics: [], picFails: [], timers: new Set(), lastPic: -1e9, busy: false, want: null, pumping: null, typing: null, cutEvents: false, undo: [] }
    const L = (t, f, o) => { addEventListener(t, f, o); run.undo.push(() => removeEventListener(t, f, o)) }
    L('pointerdown', onDown, { capture: true, passive: true })
    L('keydown', onKey, { capture: true, passive: true })
    L('focusout', onBlur, { capture: true, passive: true })
    L('scroll', onScroll, { capture: true, passive: true })
    L('resize', onResize, { passive: true })
    L('hashchange', onHash); L('popstate', onHash)
    L('error', onError, true); L('unhandledrejection', onReject)
    L('visibilitychange', onVis)
    hookConsole(); hookHistory()
    run.undo.push(unhookConsole, unhookHistory, watchDom(), watchCanvas())
    note({ k: 'start', what: `the app is ${innerWidth} by ${innerHeight}` })
    snap('the start', 5).then(pump)
    run.cap = setTimeout(() => { /* the page ends it; this only frees the frame if the page never asks */ if (run) drop() }, MAX_MS + 5000)
  }
  function drop() {
    if (!run) return
    const r = run; run = null
    clearTimeout(r.cap); clearTimeout(r.scrollT); clearTimeout(r.resizeT); clearTimeout(r.typing?.timer); clearTimeout(r.pumping)
    for (const id of r.timers) clearTimeout(id)
    for (const u of r.undo) { try { u() } catch {} }
  }
  // the best SEND_PICS of what was taken: the start and the end, then errors, then taps and keys, then page changes, each
  // kind spread over the time
  function choose(pics, end) {
    if (pics.length <= SEND_PICS) return pics.slice().sort((a, b) => a.t - b.t)
    const keep = new Set([pics[0], end || pics.at(-1)])
    for (const prio of [1, 2, 3]) {
      const of = pics.filter(p => p.prio === prio && !keep.has(p))
      const k = Math.min(SEND_PICS - keep.size, prio === 1 ? 2 : 99, of.length)
      for (let i = 0; i < k; i++) keep.add(of[Math.floor((i + 0.5) * of.length / k)])
    }
    return [...keep].sort((a, b) => a.t - b.t)
  }
  async function stop(quiet) {
    if (!run) return quiet ? null : post({ lu: 'demo-result', ok: false })
    flushTyping()
    // the moment waiting for its turn (an error just before the end), then the last picture, taken now after one already
    // being taken; each bounded, so a busy machine costs a picture, never the whole demonstration
    const within = (p, ms) => Promise.race([p, new Promise(r => setTimeout(r, ms))])
    const idle = async () => { for (let i = 0; i < 130 && run?.busy; i++) await new Promise(r => setTimeout(r, 30)) }
    await idle()
    if (run?.want) { const w = run.want; run.want = null; await within(snap(w.why, w.prio), 4500) }
    await idle()
    if (run) await within(snap('the end', 5), 4500)
    const r = run
    if (!r) return post({ lu: 'demo-result', ok: false })
    const ms = Date.now() - r.t0
    const last = r.pics.find(p => p.why === 'the end')
    const pictures = choose(r.pics, last).map(p => ({ t: p.t, why: p.why, image: p.image, w: p.w, h: p.h, notes: p.notes }))
    const timeline = r.events.concat(r.cutEvents ? [{ t: ms, k: 'note', what: 'more events happened than are listed here' }] : [])
    const fails = r.picFails.slice(0, 3)
    drop()
    if (!quiet) post({ lu: 'demo-result', ok: true, ms, timeline, pictures, fails })
  }

  addEventListener('message', e => {
    if (e.source !== P) return
    const m = e.data
    if (!m || typeof m !== 'object') return
    if (m.lu === 'demo-start') start()
    else if (m.lu === 'demo-stop') stop(false)
    else if (m.lu === 'demo-drop') drop()
  })
})()
