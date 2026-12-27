// The frame runtime shared by every target. It runs inside <iframe sandbox="allow-scripts allow-forms"> with no
// same-origin access; its content security policy lets the app use the internet over https (CDN libraries, real
// pictures, public APIs), and the tool page, its session and its keys stay out of reach. It talks to the tool page only by postMessage:
//   in:  {lu:'render', n, code, final, settle?}  (settle: an answer's page: read again when its data has landed, below)  {lu:'clear-points'}  {lu:'point', text|src}  {lu:'check', id, script}
//        {lu:'working', on}  a request arrived (on) or finished (off): the frame shows it at once
//        {lu:'ping', id}  the watchdog asking whether the frame still answers; out: {lu:'pong', id}
//        {lu:'pointmode', mode}  'off' | 'auto'   {lu:'pulse', id, target}  ring a part for two seconds
//   out (pointing): {lu:'hover', src, label, html, oid?} where the pointer rests (auto)  {lu:'pulsed', id, ok, label}
//   out: {lu:'ready'}  {lu:'rendered', n, ok, error, empty, t} (empty: the app shows nothing at all)  {lu:'error', error, count, n, stale}  {lu:'pointed', key, src, label, html}  {lu:'check-result', id, ok, detail}
//        {lu:'beat'} four times a second (the page's watchdog)  {lu:'layout', text} measured layout facts for the edit model
//        {lu:'outline', n | id, text, vis, count, errors} what is on screen (frame-outline.js), after each final render
//        and on {lu:'outline', id} from the page; with sig, a small signature of the app's canvases (see canvasSig)
//   in:  {lu:'capture', id}  a picture of what the app shows; out: {lu:'captured', id, ok, image (a JPEG Blob), w, h, mode, notes, missing} or {ok: false, reason}
//        while it is drawn, a picture another site will not let the frame read: out {lu:'fetch-picture', id, url}, in {lu:'fetched-picture', id, ok, blob}
// A target's runtime sets SKY.target = { render(code, {n, final}) -> Promise<{ok, error, t}> } and reports render
// errors with SKY.renderError(err). SKY.srcAttr names the attribute that maps an element back to the source: its line
// (data-src, code targets) or its key (data-k, patch targets).
(() => {
  // the runtime's own timers and listeners, bound before any app code runs: a target may track the app's (Plain
  // HTML clears them when a new version runs) without touching these
  const { setTimeout, clearTimeout, setInterval, clearInterval, requestAnimationFrame } = window
  const addEventListener = window.addEventListener.bind(window), removeEventListener = window.removeEventListener.bind(window)
  const P = window.parent
  const post = m => P.postMessage(m, '*')
  const SKY = window.SKY = { target: null, current: null, srcAttr: 'data-src' }
  // (for frame-demo.js, which must not be caught by the app's wrapping or by a target that clears the app's listeners)
  SKY.native = { setTimeout, clearTimeout, setInterval, clearInterval, addEventListener, removeEventListener }
  // the app's own requests, counted (before any app code runs): an answer shown next to a spoken one reads its data from the
  // internet after its first paint, and the outline the voice model reads must be taken when that has landed (watchSettle)
  const NET = { inflight: 0, last: 0 }
  // The app's requests that failed, by the version whose code made them: an answer that "could not get its data" says
  // which request it was, so a retry can fix its parameters or use another source. Only what the frame can see: the
  // method, the URL as asked (with its query, where the fault often is) and the status, or 0 when no answer could be
  // read (the browser blocked it, as for a service that does not allow other sites (CORS), or the network failed). Never
  // a response body, never a fragment or a user name and password in the URL, and never the value of a query parameter
  // whose name says it is a key, a token or a secret (an app may carry one the user pasted in). Kept here, at most 12,
  // and sent only in the outline, to the tool page.
  const netFails = []
  const SECRET = /(key|appid|app[-_]?id|token|secret|password|passwd|pwd|signature|sig|auth|authorization|session[-_]?id)$/i
  const tidyUrl = url => {
    let u = String(url || '').slice(0, 2000)
    try {
      // (a relative URL stays relative: the frame's own address is not the app's business)
      const abs = /^[a-z][a-z0-9+.-]*:/i.test(u), x = new URL(u, 'https://relative.invalid/')
      if (x.protocol === 'data:' || x.protocol === 'blob:') return ''
      x.username = ''; x.password = ''; x.hash = ''
      for (const k of [...x.searchParams.keys()]) if (SECRET.test(k)) x.searchParams.set(k, 'HIDDEN')
      u = abs ? x.href : `${x.pathname}${x.search}`
    } catch { if (/^(data|blob):/i.test(u)) return '' }
    return u.slice(0, 300)
  }
  const noteFail = (n, method, url, status) => {
    const u = tidyUrl(url)
    if (!u) return
    netFails.push({ n, method: String(method || 'GET').toUpperCase().slice(0, 10), url: u, status: Number(status) || 0 })
    if (netFails.length > 12) netFails.shift()
  }
  SKY.currentRequestFails = () => netFails.filter(f => f.n === SKY.version).map(({ method, url, status }) => ({ method, url, status }))
  if (typeof window.fetch === 'function') {
    const nativeFetch = window.fetch.bind(window)
    // (the app gets the very promise fetch returned, so its value, its errors and its timing are fetch's own; what is noted
    // here hangs off it and reads no body)
    window.fetch = (...a) => {
      NET.inflight++; NET.last = performance.now()
      const n = SKY.version
      const done = () => { NET.inflight--; NET.last = performance.now() }
      let url = '', method = 'GET'
      try { const req = a[0], init = a[1] || {}; url = typeof req === 'string' ? req : String(req?.url || req || ''); method = String(init.method || req?.method || 'GET') } catch {}
      let p
      try { p = nativeFetch(...a) } catch (e) { done(); noteFail(n, method, url, 0); throw e }
      p.then(r => { done(); try { if (r && !r.ok && r.type !== 'opaque' && r.type !== 'opaqueredirect') noteFail(n, method, url, r.status) } catch {} }, e => { done(); if (e?.name !== 'AbortError') noteFail(n, method, url, 0) })
      return p
    }
  }
  if (typeof XMLHttpRequest === 'function') {
    // (the request is held beside the object, not on it, and the listeners are the runtime's own, removed when it ends: a
    // reused request object is counted once per send, and an app's own listeners and properties are untouched)
    const X = XMLHttpRequest.prototype, open = X.open, send = X.send, reqs = new WeakMap()
    const on = EventTarget.prototype.addEventListener, off = EventTarget.prototype.removeEventListener
    X.open = function (method, url, ...rest) { const r = open.call(this, method, url, ...rest); reqs.set(this, { method: String(method || 'GET'), url: String(url || '') }); return r }
    X.send = function (...a) {
      const r = reqs.get(this)
      if (!r) return send.apply(this, a)
      const n = SKY.version, xhr = this
      let how = '', ended = false
      const seen = e => { how = e.type }
      const end = () => {
        if (ended) return
        ended = true
        for (const t of ['load', 'error', 'timeout', 'abort']) off.call(xhr, t, seen)
        off.call(xhr, 'loadend', end)
        NET.inflight--; NET.last = performance.now()
        if (how === 'error' || how === 'timeout' || (how === 'load' && xhr.status >= 400)) noteFail(n, r.method, r.url, how === 'load' ? xhr.status : 0)
      }
      for (const t of ['load', 'error', 'timeout', 'abort']) on.call(xhr, t, seen)
      on.call(xhr, 'loadend', end)
      NET.inflight++; NET.last = performance.now()
      try { return send.apply(this, a) } catch (e) {
        // (send refused at once, as for a request already sent, or a synchronous request that failed: no loadend comes)
        if (!ended && e?.name === 'NetworkError') how = 'error'
        end()
        throw e
      }
    }
  }

  // where an error happened, as a line in the source when the stack says (generated code is run with new Function)
  SKY.errorInfo = (err, kind = 'runtime') => {
    const e = err instanceof Error ? err : new Error(String(err?.message || err))
    const m = /(?:<anonymous>|> Function|> eval):(\d+):(\d+)/.exec(String(e.stack || ''))
    return { kind, message: String(e.message || e).slice(0, 600), ...(m ? { line: Math.max(1, +m[1] - 2) } : {}) }
  }
  // errors during a render belong to it; later ones (from a click, a timer) are reported on their own
  // runtime errors since the last change, by message, with how often each was thrown (for the outline)
  // Each report names the version it belongs to (n): the one whose code started the timer or frame that threw (tag),
  // else the version on screen. An error from a timer or frame an earlier version started is stale: it is reported as
  // that version's (stale), never charged to the version being rendered or checked now, and not in the outline.
  SKY.errorsSince = new Map()
  SKY.version = null   // the render number of the newest version whose code has run
  SKY.partial = false  // that version is a partial one, shown while an edit streams in
  SKY.renderError = (err, kind = 'render', { tag = null, note = '' } = {}) => {
    const info = SKY.errorInfo(err, kind)
    if (note) info.message = `${info.message} (${note})`.slice(0, 600)
    if (tag != null && SKY.version != null && tag < SKY.version) return post({ lu: 'error', error: info, count: 1, n: tag, stale: true })
    const n = tag ?? SKY.version
    const seen = SKY.errorsSince.get(info.message)
    if (seen) seen.count++
    else if (SKY.errorsSince.size < 20) SKY.errorsSince.set(info.message, { ...info, count: 1, n })
    if (SKY.current) { SKY.current.errors.push(info); return }
    // a later error (a click, a timer, the mouse moving): the first of each kind at once, its repeats collapsed into
    // one count sent at most once a second, so an error thrown 43 times a second is one report and a number
    const e = SKY.errorsSince.get(info.message)
    if (!seen || !e) return post({ lu: 'error', error: info, count: 1, ...(n != null ? { n } : {}) })
    if (!e.timer) e.timer = setTimeout(() => { e.timer = null; post({ lu: 'error', error: { kind: e.kind, message: e.message, ...(e.line ? { line: e.line } : {}) }, count: e.count, repeat: true, ...(e.n != null ? { n: e.n } : {}) }) }, 1000)
  }
  // The app's animation frames and timers. A loop books its next turn and then does its work; when that work throws,
  // the loop would go on throwing every frame for ever, and when it was started by an effect that threw, React never
  // got the cleanup that would stop it (nor the renderer and listeners it set up). So when a turn throws, what it booked
  // is cancelled (an interval that throws is cleared), and one error says the loop was stopped: a broken loop dies at
  // its first error. The error still goes to the window's error event, as any uncaught error does. Each turn carries the version that started it (what a turn books inherits its tag), so an error
  // from an earlier version's loop is said to be that version's. The runtime's own timers are bound above and untouched.
  {
    const W = window, nat = { raf: W.requestAnimationFrame, caf: W.cancelAnimationFrame, st: W.setTimeout, ct: W.clearTimeout, si: W.setInterval, ci: W.clearInterval }
    let turn = null   // { tag, booked: [[cancel, id]] } while one of the app's callbacks runs
    const NOTE = { frame: 'in an animation loop, which was stopped', timer: 'in a timer loop, which was stopped', interval: 'in a repeating timer, which was stopped' }
    const wrap = (f, tag, kind, stop) => function (...a) {
      const was = turn, me = turn = { tag, booked: [] }
      try { return f.apply(this, a) } catch (err) {
        // (not while a partial version of an edit is on screen: its errors are not judged, and a loop stopped there
        // would be missing from the final version without an error left to show it; it is stopped there if it still throws)
        if (SKY.partial) { thrown = { err, tag, note: '' }; throw err }
        for (const [cancel, id] of me.booked) cancel.call(W, id)
        stop?.()
        // thrown on, as before (a runtime may read the error event: Alpine's names its element), with what is known
        thrown = { err, tag, note: me.booked.length || stop ? NOTE[kind] : '' }
        throw err
      } finally { turn = was }
    }
    const book = (native, cancel, kind) => function (f, ...rest) {
      if (typeof f !== 'function') return native.call(W, f, ...rest)
      // (a target whose code lives in the page and is updated in place, SKY.liveCode: Alpine, Hotwire, runs this
      // version's code in a timer an earlier version started, so a turn there is never another version's)
      const tag = SKY.liveCode ? null : turn ? turn.tag : SKY.version
      let id
      const stop = kind === 'interval' ? () => cancel.call(W, id) : null
      id = native.call(W, wrap(f, tag, kind, stop), ...rest)
      turn?.booked.push([cancel, id])
      return id
    }
    W.requestAnimationFrame = book(nat.raf, nat.caf, 'frame')
    W.setTimeout = book(nat.st, nat.ct, 'timer')
    W.setInterval = book(nat.si, nat.ci, 'interval')
  }
  // WebGL contexts are few (a browser refuses new ones past about sixteen) and a removed canvas keeps its context until
  // it is collected; renderer.dispose() does not free it. A canvas that was on the page and is gone after a version is
  // rendered has its context released, so version after version of a 3D scene does not run the frame out of them.
  // (held weakly: a canvas that never reaches the page, such as a library's check for WebGL support, is not kept
  // alive here, with its context, for the rest of the session)
  const glCanvases = new Set(), glSeen = new WeakSet()   // { c: WeakRef(canvas), ctx: WeakRef(context), shown }
  {
    const getContext = HTMLCanvasElement.prototype.getContext
    HTMLCanvasElement.prototype.getContext = function (type, ...a) {
      const ctx = getContext.call(this, type, ...a)
      if (ctx && /webgl/i.test(String(type)) && !glSeen.has(this)) { glSeen.add(this); glCanvases.add({ c: new WeakRef(this), ctx: new WeakRef(ctx), shown: this.isConnected }) }
      return ctx
    }
  }
  SKY.releaseGl = () => {
    for (const g of glCanvases) {
      const c = g.c.deref(), ctx = g.ctx.deref()
      if (!c || !ctx) { glCanvases.delete(g); continue }
      if (c.isConnected) { g.shown = true; continue }
      if (!g.shown) continue
      try { ctx.getExtension('WEBGL_lose_context')?.loseContext() } catch {}
      glCanvases.delete(g); glSeen.delete(c)
    }
  }
  // (an error from one of the app's timers or frames arrives here with what its turn knew: whose it was, and whether a
  // loop was stopped; see below)
  let thrown = null
  addEventListener('error', e => {
    const t = thrown && (e.error === thrown.err || e.error == null) ? thrown : null
    thrown = null
    SKY.renderError(e.error || e.message, 'runtime', t ? { tag: t.tag, note: t.note } : {})
  })
  // what did not load from the internet and is still on the page (a picture, a stylesheet, a video): facts
  // for the outline and the check after a change, so the edit model can try another source. A failed load fires on
  // the element and does not bubble, so it is caught on the way down.
  SKY.loadFails = new Map()
  const KINDS = { img: 'image', image: 'image', script: 'script', link: 'stylesheet', video: 'video', audio: 'audio', source: 'media', track: 'media' }
  addEventListener('error', e => {
    const el = e.target
    if (!el || el === window || el.nodeType !== 1 || !KINDS[el.localName] || layer?.contains(el)) return
    const url = String(el.currentSrc || el.src || el.href || el.getAttribute('src') || el.getAttribute('href') || '')
    if (!url || /^(data|blob):/.test(url)) return
    SKY.loadFails.set(url, { kind: KINDS[el.localName], url, el })
    if (SKY.loadFails.size > 20) SKY.loadFails.delete(SKY.loadFails.keys().next().value)
  }, true)
  // what failed and is still on the page with the same URL (an element kept across a re-render does not load again,
  // so a failure stays a fact until the element goes or its URL changes)
  SKY.currentFails = () => {
    for (const [url, f] of SKY.loadFails) if (!f.el.isConnected || ![f.el.currentSrc, f.el.src, f.el.href].includes(url)) SKY.loadFails.delete(url)
    return [...SKY.loadFails.values()].map(({ kind, url }) => ({ kind, url }))
  }
  // library scripts by URL, for the HTML targets: each loaded once, in order, before the version that names them is
  // shown; one that does not load is an error of that version, with the URL, so the model can choose another
  const scriptsDone = new Map()   // url -> Promise
  SKY.scriptUrls = html => [...String(html).matchAll(/<script\b[^>]*?\bsrc\s*=\s*["'](https:\/\/[^"'\s>]+)["'][^>]*>/gi)].map(m => m[1].replace(/&amp;/g, '&'))
  SKY.loadScripts = async urls => {
    for (const url of urls) {
      if (!scriptsDone.has(url)) scriptsDone.set(url, new Promise((ok, no) => {
        const s = document.createElement('script')
        s.src = url; s.async = false
        s.onload = () => ok()
        s.onerror = () => { scriptsDone.delete(url); no(new Error(`the script ${url} did not load (the URL does not exist, or the host refused it)`)) }
        document.head.appendChild(s)
      }))
      await scriptsDone.get(url)
    }
  }
  // modules by URL, for the module targets (import X from 'https://...'): loaded before the version runs, then
  // handed out by require() as it asks for them
  const modsDone = new Map()   // url -> module
  SKY.importUrls = async code => {
    for (const m of String(code).matchAll(/\brequire\((['"])(https:\/\/[^'"\s]+)\1\)/g)) {
      const url = m[2]
      if (modsDone.has(url)) continue
      let ns
      try { ns = await import(url) } catch (err) { throw new Error(`the module ${url} did not load (the URL does not exist, the host refused it, or it is not an ES module): ${String(err?.message || err).slice(0, 120)}`) }
      modsDone.set(url, ns)
    }
  }
  SKY.urlModule = url => modsDone.get(url)
  // the watchdog's heartbeat: it stops when generated code blocks the frame
  setInterval(() => post({ lu: 'beat' }), 250)
  // loop guard: the page's compile step puts __skyspell_guard() at the top of every loop body. A loop that has kept the
  // frame busy for over a second (this timestamp is refreshed only when the event loop is free) is stopped with an error.
  let tick = performance.now(), spins = 0
  setInterval(() => { tick = performance.now() }, 100)
  window.__skyspell_guard = () => { if (++spins % 1000 === 0 && performance.now() - tick > 1000) { tick = performance.now(); throw new Error('A loop ran for over a second without stopping, so it was stopped (endless loop?)') } }
  addEventListener('unhandledrejection', e => SKY.renderError(e.reason, 'runtime'))

  // Whether the app shows nothing at all: no visible text, no visible picture or control, and no visible box of its
  // own (a background or border) smaller than the window. An empty wrapper that fills the window does not count.
  const GRAPHIC = new Set(['img', 'svg', 'canvas', 'video', 'input', 'button', 'select', 'textarea', 'progress', 'meter', 'hr', 'iframe', 'object'])
  const SKIP = new Set(['style', 'script', 'template', 'title', 'head', 'meta', 'link'])
  function showsNothing() {
    const root = document.getElementById('root')
    if (!innerWidth || !innerHeight) return null   // the frame is not laid out (hidden): not known
    if (!root) return true
    const area = Math.max(1, innerWidth * innerHeight)
    for (const el of root.querySelectorAll('*')) {
      if (SKIP.has(el.localName) || el.closest('svg') && el.localName !== 'svg') continue
      const r = el.getBoundingClientRect()
      if (r.width < 1 || r.height < 1) continue
      const cs = getComputedStyle(el)
      if (cs.visibility === 'hidden' || +cs.opacity === 0) continue
      if (GRAPHIC.has(el.localName)) return false
      if ([...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())) return false
      const painted = (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent') || cs.backgroundImage !== 'none' || parseFloat(cs.borderTopWidth) > 0 || parseFloat(cs.borderLeftWidth) > 0 || cs.boxShadow !== 'none'
      if (painted && r.width * r.height < area * 0.9) return false
    }
    return true
  }

  let queue = Promise.resolve()
  async function render(m) {
    SKY.current = { n: m.n, errors: [] }
    SKY.version = m.n; SKY.partial = !m.final
    if (m.final) {
      // a new version: repeats not yet reported are sent now, then the count starts again
      // (each with the version it belongs to: an error a partial version threw while an edit streamed in, or the last
      // version threw, is that version's, never charged to the one being rendered now)
      for (const e of SKY.errorsSince.values()) if (e.timer) { clearTimeout(e.timer); post({ lu: 'error', error: { kind: e.kind, message: e.message, ...(e.line ? { line: e.line } : {}) }, count: e.count, repeat: true, ...(e.n != null ? { n: e.n, ...(e.n < m.n ? { stale: true } : {}) } : {}) }) }
      SKY.errorsSince.clear()
    }
    const t0 = performance.now()
    let r
    try { r = await SKY.target.render(m.code, { n: m.n, final: m.final }) }
    catch (err) { r = { ok: false, error: SKY.errorInfo(err, 'load') } }
    // effects and the first paint: wait one frame and a tick after it, then a moment for effect errors
    await new Promise(res => requestAnimationFrame(() => setTimeout(res, 0)))
    const paint = performance.now() - t0
    if (m.final) await new Promise(res => setTimeout(res, 40))
    const errors = SKY.current.errors
    SKY.current = null
    if (m.final) {
      SKY.releaseGl()
      const error = r.error || errors[0] || null
      post({ lu: 'rendered', n: m.n, ok: !error, ...(error ? { error } : {}), empty: showsNothing() ?? undefined, t: { paint_ms: Math.round(paint), ...(r.t || {}) } })
    } else if (!r.error) post({ lu: 'painted', n: m.n })   // a partial result is on screen (the first visible change)
    redrawMarks()
    if (m.final) { SKY.reportLayout(); sendOutline({ n: m.n }); if (m.settle) watchSettle(m.n) }
  }
  // An answer's page is read again when its data has landed: the app says so itself (data-answer-state on any element: not
  // "loading"), or its requests are done and the page has stayed still for a moment, or SETTLE_MAX_MS has passed. Sent
  // once, as {lu:'outline', n, settled:true}, with answer (that state) when the app sets it. A newer version ends the watch.
  const SETTLE_MIN_MS = 400, SETTLE_QUIET_MS = 300, SETTLE_MAX_MS = 7000
  function watchSettle(n) {
    const t0 = performance.now(); let changed = t0
    let mo = null
    try { mo = new MutationObserver(() => { changed = performance.now() }); mo.observe(document.documentElement, { subtree: true, childList: true, characterData: true, attributes: true }) } catch {}
    const tick = () => {
      if (SKY.version !== n) { mo?.disconnect(); return }
      const now = performance.now()
      const st = answerState()
      const quiet = NET.inflight === 0 && now - NET.last > SETTLE_QUIET_MS && now - changed > SETTLE_QUIET_MS
      // (an app that says it is loading is waited for, however still it is; one that says nothing is judged by its requests and its page)
      const done = st ? st !== 'loading' : quiet
      if (now - t0 >= SETTLE_MIN_MS && (done || now - t0 >= SETTLE_MAX_MS)) { mo?.disconnect(); sendOutline({ n, settled: true }, 0); return }
      setTimeout(tick, 100)
    }
    setTimeout(tick, 200)
  }
  // what the app says of its data: loading, ready, empty or error, set as data-answer-state on any element ('' when it does not say)
  function answerState() { try { return String(document.querySelector('[data-answer-state]')?.getAttribute('data-answer-state') || '').toLowerCase().slice(0, 12) } catch { return '' } }
  // the outline of what is on screen, a moment after a final render (effects and their first timers have run) or
  // when asked for; the result reaches the screen without waiting for it
  // after a change, pictures still loading are waited for (at most IMAGES_MS more), so one that fails is in the outline
  const OUTLINE_SETTLE_MS = 120, IMAGES_MS = 2500
  const loading = () => [...document.images].some(i => !i.complete && i.loading !== 'lazy' && !layer.contains(i))
  function sendOutline(tag, delay = OUTLINE_SETTLE_MS) {
    setTimeout(async () => {
      if (tag.n != null) for (const end = performance.now() + IMAGES_MS; loading() && performance.now() < end;) await new Promise(r => setTimeout(r, 100))
      let o
      try { o = SKY.outline() } catch (err) { o = { text: `outline failed: ${String(err?.message || err).slice(0, 200)}`, vis: '', count: 0, errors: [] } }
      // (a canvas's drawing, which the outline cannot read: its signature, for the check after a change)
      let sig = null
      try { sig = await canvasSig() } catch {}
      const answer = answerState()
      post({ lu: 'outline', ...tag, ...o, ...(sig ? { sig } : {}), ...(answer ? { answer } : {}), pics: SKY.picUrls() })
    }, delay)
  }

  // ---------- pointing: in edit mode the pointer points instead of operating the app ----------
  const style = document.createElement('style')
  style.textContent = '.skyspell-mark{position:fixed;pointer-events:none;z-index:2147483647;border-radius:4px}.skyspell-mark{border:2px dashed #f59e0b}.skyspell-ripple{position:fixed;pointer-events:none;width:16px;height:16px;margin:-8px 0 0 -8px;border-radius:50%;border:3px solid #f59e0b;z-index:2147483647;animation:skyspell-ripple .6s ease-out forwards}@keyframes skyspell-ripple{to{transform:scale(4);opacity:0}}.skyspell-work{position:fixed;left:0;top:0;height:3px;width:100%;pointer-events:none;z-index:2147483647;background:linear-gradient(90deg,transparent,#f59e0b,transparent);background-size:40% 100%;background-repeat:no-repeat;animation:skyspell-work 0.9s linear infinite}@keyframes skyspell-work{from{background-position:-40% 0}to{background-position:140% 0}}.skyspell-mark.skyspell-busy{border-style:solid;animation:skyspell-pulse .8s ease-in-out infinite alternate}@keyframes skyspell-pulse{from{background:rgb(245 158 11/.05)}to{background:rgb(245 158 11/.22)}}.skyspell-ring{position:fixed;box-sizing:border-box;pointer-events:none;z-index:2147483647;border-radius:6px;border:3px solid #f59e0b;box-shadow:0 0 0 4px rgb(245 158 11/.35);animation:skyspell-ring .5s ease-in-out 4 alternate}@keyframes skyspell-ring{from{box-shadow:0 0 0 2px rgb(245 158 11/.15)}to{box-shadow:0 0 0 10px rgb(245 158 11/.45)}}'
  document.documentElement.appendChild(style)
  const layer = SKY.layer = document.createElement('div')
  document.documentElement.appendChild(layer)
  let points = []   // elements pointed since the last instruction
  // pointer modes: 'off' (nothing is pointed by the pointer), 'auto' (the app is used as is; where the pointer rests and
  // what was last clicked are pointed, without getting in the way). (A third, 'manual', in which a tap pointed instead of
  // operating the app, was removed: it never worked well.)
  SKY.pointMode = 'auto'
  const box = (el, b) => { const r = el.getBoundingClientRect(); Object.assign(b.style, { left: r.left + 'px', top: r.top + 'px', width: r.width + 'px', height: r.height + 'px' }) }
  const pickable = t => {
    if (!t || t.nodeType !== 1 || layer.contains(t)) return null
    const el = t.closest(`[${SKY.srcAttr}]`) || t
    return el === document.documentElement || el === document.body ? null : el
  }
  function redrawMarks() {
    for (const m of layer.querySelectorAll('.skyspell-mark')) m.remove()
    points = points.filter(p => p.el.isConnected)
    // the dashed marks show only while a request is being done (a game being played in auto mode is not covered in
    // marks), or with pointing off
    if (SKY.pointMode === 'auto' && !working) return
    for (const p of points) { const m = Object.assign(document.createElement('div'), { className: `skyspell-mark${working ? ' skyspell-busy' : ''}` }); box(p.el, m); layer.appendChild(m) }
  }
  addEventListener('scroll', redrawMarks, { passive: true, capture: true }); addEventListener('resize', redrawMarks)
  let keyN = 0
  const describe = el => {
    const txt = (el.innerText ?? el.textContent ?? '').trim().replace(/\s+/g, ' ')
    const label = `${el.localName}${txt ? ` "${txt.slice(0, 30)}${txt.length > 30 ? '...' : ''}"` : ''}`
    const html = el.outerHTML.replace(/\s+data-(src|k)="[^"]*"/g, '').replace(/>\s+</g, '><')
    const oid = SKY.outlineIdOf?.(el)
    return { src: el.getAttribute(SKY.srcAttr) || '', label, html: html.length > 600 ? html.slice(0, 600) + '...' : html, ...(oid ? { oid } : {}) }
  }
  function ripple(x, y) { const r = Object.assign(document.createElement('div'), { className: 'skyspell-ripple' }); r.style.left = x + 'px'; r.style.top = y + 'px'; layer.appendChild(r); setTimeout(() => r.remove(), 700) }
  // a ring around an element for about two seconds, drawn on the frame's own layer (the app's code is not touched)
  function pulse(el, ms = 2000) {
    if (el.getBoundingClientRect().bottom < 0 || el.getBoundingClientRect().top > innerHeight) el.scrollIntoView({ block: 'center' })
    const ring = Object.assign(document.createElement('div'), { className: 'skyspell-ring' })
    const place = () => { const r = el.getBoundingClientRect(); Object.assign(ring.style, { left: r.left - 4 + 'px', top: r.top - 4 + 'px', width: r.width + 8 + 'px', height: r.height + 8 + 'px' }) }
    place(); layer.appendChild(ring)
    // follows the part every frame while it shows (the app may move under it: a resize, a re-render)
    // (frames are not always painted, so a resize of the frame, the usual cause, also moves it at once)
    const end = performance.now() + ms
    const onResize = () => { if (el.isConnected) place() }
    addEventListener('resize', onResize)
    const tick = setInterval(onResize, 100)   // and a timer, for when the browser holds frames back
    const stop = () => { clearInterval(tick); removeEventListener('resize', onResize); ring.remove() }
    const follow = () => { if (performance.now() >= end || !ring.isConnected) return stop(); if (el.isConnected) place(); requestAnimationFrame(follow) }
    requestAnimationFrame(follow)
    setTimeout(stop, ms + 50)
    return ring
  }
  SKY.pulse = pulse
  // the part pointed at most recently (clicked, tapped or rested on), for the outline's style facts
  let pointedLast = null
  SKY.pointedEl = () => pointedLast
  function point(el, x, y, only = false) {
    if (x != null) ripple(x, y)
    const old = points.find(p => p.el === el)
    const key = old?.key || `p${++keyN}`
    points = only ? [{ el, key }] : [...points.filter(p => p.el !== el), { el, key }]
    pointedLast = el
    post({ lu: 'pointed', key, ...describe(el), ...(only ? { only: true } : {}) })
    redrawMarks()
    SKY.reportLayout?.()
  }
  // auto: where the pointer rests. Sent when it has rested on something new for REST_MS, so at most about one
  // update every REST_MS and only on a change; passing over parts on the way to the toolbar sends nothing.
  const REST_MS = 300
  let restEl = null, restTimer = null, lastHover = null
  function rested() {
    restTimer = null
    if (!restEl || restEl === lastHover || !restEl.isConnected) return
    lastHover = pointedLast = restEl
    post({ lu: 'hover', ...describe(restEl) })
  }
  addEventListener('pointermove', e => {
    if (SKY.pointMode !== 'auto' || e.pointerType === 'touch') return
    const el = pickable(document.elementFromPoint(e.clientX, e.clientY))
    if (el === restEl) return
    restEl = el
    clearTimeout(restTimer)
    if (el && el !== lastHover) restTimer = setTimeout(rested, REST_MS)
  }, { capture: true, passive: true })
  // auto: a click or tap works the app as usual, and also makes the clicked part the most recent pointed one,
  // confirmed by a ripple and a short ring; nothing is prevented or stopped
  addEventListener('pointerdown', e => {
    if (SKY.pointMode !== 'auto' || !e.isPrimary) return
    const el = pickable(document.elementFromPoint(e.clientX, e.clientY) || e.target)
    if (!el) return
    lastHover = el
    point(el, e.clientX, e.clientY, true)
    pulse(el, 900)
  }, { capture: true, passive: true })
  // the moment a request arrives: a moving line along the top, and the pointed parts pulse, until it is done
  let working = false, clearAfter = false
  const bar = Object.assign(document.createElement('div'), { className: 'skyspell-work', hidden: true })
  layer.appendChild(bar)
  function setWorking(on) {
    working = on; bar.hidden = !on
    for (const m of layer.querySelectorAll('.skyspell-mark')) m.classList.toggle('skyspell-busy', on)
    if (!on && clearAfter) { clearAfter = false; points = []; redrawMarks(); SKY.reportLayout() }
  }

  // ---------- layout facts for the edit model: viewport, and for the pointed elements (or the app's root) their box
  // and the ancestors with whatever limits their size or arranges them ----------
  const name = el => `${el.localName}${el.id ? '#' + el.id : ''}${el.classList.length ? '.' + [...el.classList].slice(0, 2).join('.') : ''}`
  const px = v => Math.round(v)
  function constraints(el) {
    const cs = getComputedStyle(el), out = []
    if (cs.display !== 'block') out.push(`display:${cs.display}`)
    if (cs.display.includes('grid')) { if (cs.gridTemplateColumns !== 'none') out.push(`grid-template-columns:${cs.gridTemplateColumns}`); if (cs.placeItems && cs.placeItems !== 'normal') out.push(`place-items:${cs.placeItems}`) }
    if (cs.display.includes('flex')) { out.push(`flex-direction:${cs.flexDirection}`); if (cs.justifyContent !== 'normal') out.push(`justify-content:${cs.justifyContent}`); if (cs.alignItems !== 'normal') out.push(`align-items:${cs.alignItems}`) }
    if (cs.maxWidth !== 'none') out.push(`max-width:${cs.maxWidth}`)
    if (cs.maxHeight !== 'none') out.push(`max-height:${cs.maxHeight}`)
    const sw = el.style.width || ''
    if (sw) out.push(`width:${sw}`)
    if (cs.position !== 'static') out.push(`position:${cs.position}`)
    const pad = [cs.paddingTop, cs.paddingRight, cs.paddingBottom, cs.paddingLeft].map(parseFloat)
    if (pad.some(x => x > 0)) out.push(`padding:${pad.map(px).join(' ')}`)
    if (cs.overflow !== 'visible') out.push(`overflow:${cs.overflow}`)
    return out.join(' ')
  }
  function chain(el) {
    const parts = []
    for (let a = el.parentElement, i = 0; a && a !== document.documentElement && i < 7; a = a.parentElement, i++) {
      const r = a.getBoundingClientRect(), c = constraints(a)
      parts.push(`${name(a)} ${px(r.width)}x${px(r.height)}${c ? ' ' + c : ''}`)
    }
    return parts.join(' < ')
  }
  function layoutFacts() {
    const L = [`viewport ${innerWidth}x${innerHeight}`]
    const els = points.length ? points.map(p => p.el).filter(e => e.isConnected).reverse() : [document.getElementById('root')?.firstElementChild].filter(Boolean)
    els.slice(0, 3).forEach((el, i) => {
      const r = el.getBoundingClientRect(), c = constraints(el)
      const src = el.getAttribute(SKY.srcAttr)
      L.push(`${points.length ? `pointed ${i + 1}` : 'app root'}${src ? ` (${SKY.srcAttr === 'data-k' ? 'data-k' : 'line'} ${src})` : ''}: ${name(el)} ${px(r.width)}x${px(r.height)}${c ? ' ' + c : ''}; inside: ${chain(el) || 'nothing'}`)
    })
    return L.join('\n')
  }
  let layoutTimer = null
  SKY.reportLayout = () => { clearTimeout(layoutTimer); layoutTimer = setTimeout(() => { try { post({ lu: 'layout', text: layoutFacts().slice(0, 1500) }) } catch {} }, 30) }
  addEventListener('resize', () => SKY.reportLayout())

  // ---------- checks: scenario assertions, run against the rendered app whatever the target ----------
  const visible = el => { if (!el || !el.isConnected) return false; const cs = getComputedStyle(el); const r = el.getBoundingClientRect(); return cs.display !== 'none' && cs.visibility !== 'hidden' && r.width > 0 && r.height > 0 }
  const text = el => (el?.innerText ?? el?.textContent ?? '').replace(/\s+/g, ' ').trim()
  const appEls = () => [...document.body.querySelectorAll('*')].filter(el => !layer.contains(el) && el.localName !== 'style' && el.localName !== 'script')
  const H = {
    wait: ms => new Promise(r => setTimeout(r, ms)),
    text, visible,
    pageText: () => text(document.body).replace(text(layer), ''),
    all: sel => [...document.querySelectorAll(sel)].filter(el => !layer.contains(el)),
    // the smallest visible element whose own text matches
    find: re => { const rx = re instanceof RegExp ? re : new RegExp(String(re), 'i'); return appEls().filter(el => visible(el) && rx.test(text(el))).sort((a, b) => text(a).length - text(b).length || a.querySelectorAll('*').length - b.querySelectorAll('*').length)[0] || null },
    // a parent with exactly n visible element children of about the same size: a board, a grid of cells
    grid: n => {
      for (const el of appEls()) {
        const kids = [...el.children].filter(visible)
        if (kids.length !== n) continue
        const rs = kids.map(k => k.getBoundingClientRect())
        const w = rs[0].width, h = rs[0].height
        if (w < 8 || h < 8) continue
        if (rs.every(r => Math.abs(r.width - w) < 3 && Math.abs(r.height - h) < 3)) return kids
      }
      return null
    },
    click: async el => {
      if (!el) throw new Error('nothing to click')
      const r = el.getBoundingClientRect(), o = { bubbles: true, cancelable: true, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, view: window }
      el.dispatchEvent(new PointerEvent('pointerdown', o)); el.dispatchEvent(new MouseEvent('mousedown', o))
      el.dispatchEvent(new PointerEvent('pointerup', o)); el.dispatchEvent(new MouseEvent('mouseup', o))
      el.click()
      await new Promise(res => requestAnimationFrame(() => setTimeout(res, 20)))
    },
    color: el => getComputedStyle(el).color, bg: el => getComputedStyle(el).backgroundColor,
    rgb: s => (String(s).match(/[\d.]+/g) || []).map(Number),
  }
  async function check(m) {
    let ok = false, detail = ''
    try {
      const r = await new Function('h', `return (async () => { ${m.script} })()`)(H)
      ok = r === true || (r && r.ok === true)
      detail = typeof r === 'object' && r ? String(r.detail || '') : ''
    } catch (err) { detail = String(err?.message || err).slice(0, 300) }
    post({ lu: 'check-result', id: m.id, ok, detail })
  }

  // ---------- a picture dropped or pasted on the app is the user's screenshot, for the tool page ----------
  // (the frame is a separate document, so the tool page never sees these events itself). The tool page makes this frame
  // ignore the pointer while a file is dragged, so a file is dropped on the page and never here; this is the backstop for
  // a drop that still lands (it is taken before the app's own handlers see it, and the app's code never gets the file).
  // A paste with an image while the focus is in here is passed on too; a paste into a text field stays in the field.
  const hasFiles = dt => !!dt && [...(dt.types || [])].includes('Files')
  const editable = el => !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))
  let dragging = false
  const drag = on => { if (on !== dragging) { dragging = on; post({ lu: 'drag', on }) } }
  addEventListener('dragenter', e => { if (hasFiles(e.dataTransfer)) { e.preventDefault(); drag(true) } }, true)
  addEventListener('dragover', e => { if (hasFiles(e.dataTransfer)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy' } }, true)
  addEventListener('dragleave', e => { if (e.relatedTarget === null) drag(false) })
  addEventListener('dragend', () => drag(false))
  addEventListener('drop', e => {
    drag(false)
    if (!hasFiles(e.dataTransfer)) return
    e.preventDefault(); e.stopImmediatePropagation()
    for (const f of [...e.dataTransfer.files].slice(0, 10)) post({ lu: 'image', file: f, via: 'drop' })   // (any file: the tool page says which it takes)
  }, true)
  addEventListener('paste', e => {
    if (e.defaultPrevented || editable(document.activeElement)) return
    const fs = [...(e.clipboardData?.files || [])].filter(x => /^image\//.test(x.type) || /\.(csv|tsv|json|txt|md)$/i.test(x.name)).slice(0, 10)
    if (!fs.length) return
    e.preventDefault()
    for (const f of fs) post({ lu: 'image', file: f, via: 'paste' })
  })

  // ---------- a picture of what the app shows, for the voice model's look (picture mode) ----------
  // Drawn here, in the frame, at the frame's current viewport: the page's text and boxes by copying the visible DOM with
  // its computed styles into an SVG foreignObject and drawing that to a canvas, with each of the app's own canvases read
  // directly and put in its place as a picture. A WebGL canvas is read in an animation frame, after the app's own frame
  // callback has drawn it and before the browser shows it (its drawing buffer is cleared after that unless the app asked
  // to keep it). The SVG drawing loads nothing itself, so every picture the app shows (an img, a picture's chosen source,
  // a CSS background, an SVG image, a video's poster before it plays) goes in as a data URL, made smaller to the size it
  // is shown at (inlinePictures): read from the picture the app has when the browser lets it, else asked for again from
  // its host with CORS (a host that allows it answers from the cache), else fetched by the tool's own server on this
  // machine (the page asks /api/picture and hands the bytes here). One that none of the three can read is drawn as a
  // labeled box and named in the result (missing), so a blank is never taken for the picture. Web fonts (the browser's
  // fonts stand in), pseudo-elements' pictures and scroll positions inside the app are still left out. If the browser
  // will not draw the SVG cleanly, the picture is the canvases alone, and it says so.
  // Nothing here is the app's: a failure is reported to the page as a failed capture, never as an app error.
  // (ms: the whole capture; pics_ms: the pictures' share of it, after which the rest are drawn as labeled boxes)
  // (server_pics: how many of one capture's pictures may go through the tool's server; the rest are labeled boxes, named)
  const CAP = { side: 1024, bytes: 200000, ms: 9000, els: 1500, load_ms: 1500, pics_ms: 5000, pic_side: 1024, pics: 60, server_pics: 12 }
  const NO_COPY = new Set(['script', 'style', 'template', 'link', 'meta', 'noscript', 'iframe', 'object', 'embed', 'title', 'head'])
  // the canvases on screen, read now: { el, rect, copy } or { el, rect, skip: why }
  function readCanvases(s) {
    const out = []
    for (const c of document.querySelectorAll('canvas')) {
      if (layer.contains(c) || !c.isConnected) continue
      const r = c.getBoundingClientRect()
      if (r.width < 1 || r.height < 1 || r.bottom <= 0 || r.right <= 0 || r.top >= innerHeight || r.left >= innerWidth) continue
      const copy = document.createElement('canvas')
      copy.width = Math.max(1, Math.round(r.width * s)); copy.height = Math.max(1, Math.round(r.height * s))
      const x = copy.getContext('2d')
      try {
        x.drawImage(c, 0, 0, copy.width, copy.height)
        const px = x.getImageData(0, 0, copy.width, copy.height).data   // (throws on a canvas tainted by another host's picture)
        let shown = false
        for (let i = 3; i < px.length; i += 16) if (px[i]) { shown = true; break }
        out.push({ el: c, rect: r, copy, gl: glSeen.has(c), blank: !shown })
      } catch { out.push({ el: c, rect: r, skip: 'it shows a picture from another site, which cannot be copied' }) }
    }
    return out
  }
  // read in an animation frame (after the app's own frame callback, which was booked first) or, when frames are held
  // back (a hidden tab), after a moment
  const inFrame = (f, ms = 300) => new Promise(res => {
    let done = false
    const go = () => { if (done) return; done = true; try { res(f()) } catch { res(null) } }
    requestAnimationFrame(go); setTimeout(go, ms)
  })
  // the computed style the browser gives an element of this kind with no author CSS (read in a shadow root, which the
  // app's styles do not reach), so only what differs is copied
  const plainStyles = new Map()
  let plainRoot = null
  function plainStyle(tag) {
    if (plainStyles.has(tag)) return plainStyles.get(tag)
    if (!plainRoot) {
      const host = document.createElement('div')
      host.style.cssText = 'all:initial;position:fixed;left:-99999px;top:0'
      layer.appendChild(host)
      plainRoot = host.attachShadow({ mode: 'closed' })
    }
    const el = document.createElement(tag)
    plainRoot.appendChild(el)
    const cs = getComputedStyle(el), m = new Map()
    for (let i = 0; i < cs.length; i++) m.set(cs[i], cs.getPropertyValue(cs[i]))
    el.remove()
    plainStyles.set(tag, m)
    return m
  }
  const SKIP_PROP = /^(transition|animation|cursor|pointer-events|will-change|user-select|-webkit-user-select|-moz-user-select|caret-color)/
  // pics: the inlined pictures by URL (inlinePictures), for a background; lost: called when a background picture could not be
  // inlined (its element is then drawn as a labeled box)
  function styleText(cs, plain, note, pics = null, lost = null) {
    const parts = []
    for (let i = 0; i < cs.length; i++) {
      const p = cs[i]
      if (SKIP_PROP.test(p)) continue
      let v = cs.getPropertyValue(p)
      if (v === plain.get(p)) continue
      if (/url\(/.test(v) && p === 'background-image' && pics) {
        // each layer's picture by its inlined copy; a layer whose picture could not be read is dropped
        const layers = splitLayers(v).map(l => { const u = urlOf(l); if (!u || /^data:/.test(u)) return l; const a = absUrl(u), d = pics.get(a); if (d) return `url("${d}")`; lost?.(a); return null }).filter(Boolean)
        v = layers.length ? layers.join(', ') : 'none'
      }
      // any other picture by URL (a mask, a list marker, a border image) is not loaded inside the drawing: left out
      else if (/url\(/.test(v) && !/^url\(["']?data:/.test(v.replace(/^.*?url\(/, 'url('))) { v = 'none'; note('background pictures by URL were left out') }
      parts.push(`${p}:${v}`)
    }
    return parts.join(';')
  }
  // a background-image value's layers, split at the commas between them (not those inside a url() or a gradient)
  function splitLayers(v) {
    const out = []; let depth = 0, q = '', cur = ''
    for (const ch of v) {
      if (q) { if (ch === q) q = ''; cur += ch; continue }
      if (ch === '"' || ch === "'") q = ch
      else if (ch === '(') depth++
      else if (ch === ')') depth--
      else if (ch === ',' && !depth) { out.push(cur.trim()); cur = ''; continue }
      cur += ch
    }
    if (cur.trim()) out.push(cur.trim())
    return out
  }
  const urlOf = layer => { const m = /^url\(\s*(["']?)(.*?)\1\s*\)$/.exec(layer); return m ? m[2] : null }
  const absUrl = u => { try { return new URL(u, document.baseURI).href } catch { return '' } }
  // whether a box is in the frame's viewport (only what is there is in the picture, or named as missing from it)
  const onScreen = r => r.width >= 1 && r.height >= 1 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth
  // the labeled box drawn where a picture could not be captured
  const LOST_BOX = 'box-sizing:border-box;border:2px dashed #8a8a8a;background:repeating-linear-gradient(45deg,#ececec 0 10px,#dcdcdc 10px 20px);color:#333;font:600 12px/1.2 sans-serif;align-items:center;justify-content:center;text-align:center;overflow:hidden'
  const LOST_TEXT = 'picture not captured'
  // ---------- the pictures the app shows, for the drawing ----------
  // Every picture by URL that is on screen now: { url, need } (need: the largest size it is shown at, in picture pixels at
  // scale s), with the element each one was found on. An img's chosen source (currentSrc, which covers a picture element
  // and srcset), a CSS background's layers, an SVG image's href, a video's poster before it has a frame. Only https and
  // blob addresses (data: ones need nothing).
  function picSources(s = 1, visibleOnly = true) {
    const found = new Map()
    const add = (raw, r) => {
      const url = absUrl(raw)
      if (!/^(https|blob):/.test(url) || url.length > 2048) return
      const need = Math.min(CAP.pic_side, Math.ceil(Math.max(r.width, r.height) * s))
      const f = found.get(url)
      if (f) f.need = Math.max(f.need, need); else if (found.size < CAP.pics) found.set(url, { url, need })
    }
    const seen = r => !visibleOnly || onScreen(r)
    let n = 0
    for (const el of document.body ? document.body.querySelectorAll('*') : []) {
      if (++n > CAP.els) break
      if (layer.contains(el)) continue
      const tag = el.localName
      const bg = getComputedStyle(el).backgroundImage
      const hasBg = bg !== 'none' && /url\(/.test(bg)
      if (!hasBg && tag !== 'img' && tag !== 'image' && tag !== 'video') continue
      const r = el.getBoundingClientRect()
      if (!seen(r)) continue
      if (tag === 'img') add(el.currentSrc || el.src, r)
      else if (tag === 'image') add(el.getAttribute('href') || el.getAttribute('xlink:href') || '', r)
      else if (tag === 'video' && el.poster && el.readyState < 2) add(el.poster, r)
      if (hasBg) for (const l of splitLayers(bg)) { const u = urlOf(l); if (u) add(u, r) }
    }
    return [...found.values()]
  }
  // the https pictures the app shows, for the outline: the tool's server fetches a picture only when it is one of these
  SKY.picUrls = () => { try { return picSources(1, false).map(p => p.url).filter(u => u.startsWith('https:')) } catch { return [] } }
  // pictures on screen that are still loading, waited for (a moment at most) before the drawing
  async function picturesLoaded(ms) {
    const end = performance.now() + ms
    const pending = () => [...document.images].filter(i => !layer.contains(i) && !i.complete && (() => { const r = i.getBoundingClientRect(); return r.bottom > 0 && r.top < innerHeight && r.right > 0 && r.left < innerWidth })())
    while (pending().length && performance.now() < end) await new Promise(r => setTimeout(r, 50))
  }
  // a picture drawn at the size it is needed (never larger than it is), as a data URL: JPEG, or PNG where it has transparency
  function scaled(src, w, h, need) {
    const k = Math.min(1, need / Math.max(w, h, 1))
    const c = document.createElement('canvas')
    c.width = Math.max(1, Math.round(w * k)); c.height = Math.max(1, Math.round(h * k))
    const x = c.getContext('2d')
    x.drawImage(src, 0, 0, c.width, c.height)
    let clear = false
    const d = x.getImageData(0, 0, c.width, c.height).data   // (throws on a picture this frame may not read)
    const step = Math.max(4, Math.floor(d.length / 4 / 2000) * 4)
    for (let i = 3; i < d.length; i += step) if (d[i] < 255) { clear = true; break }
    return clear ? c.toDataURL('image/png') : c.toDataURL('image/jpeg', 0.82)
  }
  const timed = (p, ms) => Promise.race([p, new Promise(res => setTimeout(() => res(null), ms))])
  // the picture as this frame already has it: an img element whose picture the browser lets it read (its own, a blob,
  // one its host allowed)
  function fromElement(url, need) {
    for (const img of document.images) {
      if ((img.currentSrc || img.src) !== url || !img.complete || !img.naturalWidth) continue
      try { return scaled(img, img.naturalWidth, img.naturalHeight, need) } catch { return null }
    }
    return null
  }
  // asked for again from its host with CORS (from the cache where it is there): null when the host does not allow it
  async function fromCors(url, ms) {
    const im = new Image()
    im.crossOrigin = 'anonymous'; im.decoding = 'async'
    im.src = url
    const ok = await timed(im.decode().then(() => true, () => false), ms)
    return ok && im.naturalWidth ? im : null
  }
  // fetched by the tool's own server (through the page): the bytes as a Blob, decoded here
  let fetchN = 0
  const fetchWait = new Map()
  function fromServer(url, ms) {
    const id = `F${++fetchN}`
    return timed(new Promise(res => { fetchWait.set(id, res); post({ lu: 'fetch-picture', id, url }) }), ms)
      .then(async b => { fetchWait.delete(id); if (!(b instanceof Blob)) return null; try { return await createImageBitmap(b) } catch { return null } })
  }
  // copies kept for the next capture (a look, then another, or a demonstration's pictures): by URL and size
  // (at most 80 copies and about 16 MB of data URLs in all, the oldest dropped first: a phone's memory is small)
  const picCache = new Map()
  let picCacheChars = 0
  function cacheKeep(k, d) {
    if (picCache.has(k)) picCacheChars -= picCache.get(k).length
    picCache.set(k, d); picCacheChars += d.length
    while (picCache.size > 80 || (picCacheChars > 16e6 && picCache.size > 1)) { const [old, v] = picCache.entries().next().value; picCache.delete(old); picCacheChars -= v.length }
  }
  // Every picture on screen as a data URL, or null for one none of the routes could read: Map url -> data URL | null
  async function inlinePictures(s, ms) {
    const out = new Map()
    const list = picSources(s)
    const end = performance.now() + ms
    const left = () => Math.max(0, end - performance.now())
    const keep = (p, d) => { out.set(p.url, d); if (d) cacheKeep(`${p.url} ${p.need}`, d) }
    const draw = (p, src, w, h) => { try { return scaled(src, w, h, p.need) } catch { return null } }
    const need = []
    for (const p of list) {
      const c = picCache.get(`${p.url} ${p.need}`)
      if (c) { out.set(p.url, c); continue }
      const d = fromElement(p.url, p.need)
      if (d) keep(p, d); else need.push(p)
    }
    // CORS, all at once (the browser spreads them over its connections), then the server for those refused, four at a time
    const refused = []
    await Promise.all(need.map(async p => {
      const im = await fromCors(p.url, Math.min(left(), 2500))
      const d = im ? draw(p, im, im.naturalWidth, im.naturalHeight) : null
      if (d) keep(p, d); else if (p.url.startsWith('https:')) refused.push(p); else out.set(p.url, null)
    }))
    const queue = refused.slice(0, CAP.server_pics)
    for (const p of refused.slice(CAP.server_pics)) out.set(p.url, null)
    await Promise.all([0, 1, 2, 3].map(async () => {
      for (let p; (p = queue.shift());) {
        if (left() < 50) { out.set(p.url, null); continue }
        const bm = await fromServer(p.url, left())
        const d = bm ? draw(p, bm, bm.width, bm.height) : null
        bm?.close?.()
        keep(p, d)
      }
    }))
    for (const p of list) if (!out.has(p.url)) out.set(p.url, null)
    return out
  }
  const hasBackground = cs => !!cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent' || (cs.backgroundImage && cs.backgroundImage !== 'none')
  const pseudoText = v => { const m = /^"((?:[^"\\]|\\.)*)"$/.exec(v || ''); return m ? m[1].replace(/\\(.)/g, '$1') : '' }
  // The copy is built in a document of its own with no window (no custom elements, nothing loads, no handler runs), so
  // copying runs none of the app's code: not a custom element's constructor, not an onload in an SVG, and no picture
  // in it is fetched again.
  let inert = null
  // pics: the inlined pictures (inlinePictures); lost: the addresses of pictures that could not be drawn, filled here
  async function copyDom(snaps, note, pics = new Map(), lost = new Set()) {
    let count = 0
    const byEl = new Map(snaps.map(s => [s.el, s]))
    const D = inert ||= document.implementation.createHTMLDocument('')
    const copy = async src => {
      if (src.nodeType === 3) return D.createTextNode(src.data)
      if (src.nodeType !== 1 || src === layer || NO_COPY.has(src.localName)) return null
      if (++count > CAP.els) { if (count === CAP.els + 1) note(`only the first ${CAP.els} parts were drawn`); return null }
      if (count % 150 === 0) await new Promise(r => setTimeout(r, 0))   // (the heartbeat keeps going on a long page)
      const cs = getComputedStyle(src)
      if (cs.display === 'none') return null
      const tag = src.localName
      let out, as = tag
      if (tag === 'canvas') {
        const s = byEl.get(src)
        out = D.createElement('img')
        if (s?.copy) out.setAttribute('src', s.copy.toDataURL('image/png'))
      } else if (tag === 'img' || (tag === 'video' && src.poster && src.readyState < 2)) {
        // (a video before its first frame shows its poster: drawn as a picture in its place)
        const u = absUrl(tag === 'img' ? src.currentSrc || src.src : src.poster)
        const d = /^data:image\//.test(u) ? u : pics.get(u) || null
        if (!d) {
          // one that could not be read keeps its room, as a labeled box, and is named in the result
          const r = src.getBoundingClientRect()
          if (u && onScreen(r)) lost.add(u)
          out = D.createElement('span')
          out.textContent = r.width >= 60 && r.height >= 24 ? LOST_TEXT : ''
          out.setAttribute('style', `${styleText(cs, plainStyle('img'), note)};display:${cs.display === 'inline' ? 'inline-flex' : 'flex'};width:${r.width}px;height:${r.height}px;${LOST_BOX}`)
          return out
        }
        out = D.createElement('img')
        out.setAttribute('src', d); out.setAttribute('alt', '')
        if (tag === 'video') { out.setAttribute('style', `${styleText(cs, plainStyle('video'), note)};object-fit:${cs.objectFit === 'fill' ? 'contain' : cs.objectFit}`); return out }
      } else if (src instanceof SVGElement) {
        out = D.importNode(src, true)
        // an SVG's pictures by URL, inlined like the rest (one that could not be read is taken out and named)
        for (const im of out.querySelectorAll('image')) {
          const raw = im.getAttribute('href') || im.getAttribute('xlink:href') || ''
          if (!raw || /^data:/.test(raw)) continue
          const u = absUrl(raw), d = pics.get(u)
          if (d) { im.setAttribute('href', d); im.removeAttribute('xlink:href') } else { im.remove(); if (u && onScreen(src.getBoundingClientRect())) lost.add(u) }
        }
        // an SVG's look often comes from CSS classes: its parts get their painted values
        const a = [src, ...src.querySelectorAll('*')], b = [out, ...out.querySelectorAll('*')]
        a.forEach((el, i) => { const c = getComputedStyle(el); b[i].setAttribute?.('style', ['fill', 'stroke', 'stroke-width', 'opacity', 'fill-opacity', 'stroke-opacity', 'color', 'font-size', 'font-family', 'font-weight', 'visibility', 'display'].map(p => `${p}:${c.getPropertyValue(p)}`).join(';') + (el === src ? `;width:${cs.width};height:${cs.height}` : '')) })
        return out
      } else {
        // (a custom element, whose tag has a dash, is copied as a div: its look comes from its computed style)
        as = /^[a-z][a-z0-9]*$/.test(tag) && tag !== 'body' && tag !== 'html' ? tag : 'div'
        out = D.createElement(as)
      }
      let gone = false
      let st = styleText(cs, plainStyle(as), note, pics, u => { gone = true; if (onScreen(src.getBoundingClientRect())) lost.add(u) })
      // a background picture that could not be read: the element is striped and outlined, so it is not taken for a plain box
      if (gone) st += `;background-image:repeating-linear-gradient(45deg,#ececec 0 10px,#dcdcdc 10px 20px);outline:2px dashed #8a8a8a;outline-offset:-2px`
      // the body's background, when the page's own passes to the whole canvas (the root has none), is drawn once on the
      // wrapper below: left on the copy it would paint over a part that sits behind the content (a 3D background at
      // z-index -1, the commonest place for a game's scene)
      if (tag === 'body' && !hasBackground(getComputedStyle(document.documentElement))) st = st.replace(/(?:^|;)background-color:[^;]*/g, "").replace(/^;/, "")
      out.setAttribute('style', st)
      // what the user typed or chose lives in properties, not attributes
      if (tag === 'input') { if (src.type === 'checkbox' || src.type === 'radio') { if (src.checked) out.setAttribute('checked', '') } else out.setAttribute('value', src.value); out.setAttribute('type', src.type) }
      if (tag === 'textarea') { out.textContent = src.value; return out }
      if (tag === 'select') { const o = src.options[src.selectedIndex]; out.appendChild(Object.assign(D.createElement('option'), { textContent: o ? o.text : '' })); return out }
      // text put before and after by CSS (a check mark, a bullet), as a span of its own
      const pseudo = where => {
        const p = getComputedStyle(src, where), t = pseudoText(p.content)
        if (t && p.display !== 'none') { const span = D.createElement('span'); span.textContent = t; span.setAttribute('style', styleText(p, plainStyle('span'), note)); out.appendChild(span) }
      }
      pseudo('::before')
      for (const k of src.childNodes) { const c = await copy(k); if (c) out.appendChild(c) }
      pseudo('::after')
      return out
    }
    return copy(document.body)
  }
  const blobOf = (c, q) => new Promise(res => { try { c.toBlob(b => res(b), 'image/jpeg', q) } catch { res(null) } })
  async function encode(c, note, cap = CAP.bytes) {
    for (let shrink = 1; shrink > 0.3; shrink *= 0.7) {
      let src = c
      if (shrink < 1) { src = document.createElement('canvas'); src.width = Math.round(c.width * shrink); src.height = Math.round(c.height * shrink); src.getContext('2d').drawImage(c, 0, 0, src.width, src.height) }
      for (const q of [0.8, 0.65, 0.5]) {
        const b = await blobOf(src, q)
        if (!b) return null
        if (b.size <= cap) { if (shrink < 1) note('made smaller to fit'); return { blob: b, w: src.width, h: src.height } }
      }
    }
    return null
  }
  // opt: { side, bytes } for a smaller picture than a look's (the pictures of a demonstration, frame-demo.js)
  async function capture(opt = {}) {
    const t0 = performance.now(), notes = new Set(), note = t => notes.add(t)
    const W = innerWidth, H = innerHeight
    if (!W || !H) return { ok: false, reason: 'the app is not laid out (hidden)' }
    const s = Math.min(Math.max(1, devicePixelRatio || 1), 2, (opt.side || CAP.side) / Math.max(W, H))
    // the pictures on screen: loaded (a moment at most), then each one made readable for the drawing
    await picturesLoaded(CAP.load_ms)
    const pics = await inlinePictures(s, CAP.pics_ms)
    const lost = new Set()
    const snaps = (await inFrame(() => readCanvases(s))) || []
    for (const x of snaps) if (x.skip) note(`a canvas was left out: ${x.skip}`); else if (x.gl && x.blank) note('a WebGL canvas read as empty (a scene that is not redrawn every frame cannot be read)')
    const out = document.createElement('canvas')
    out.width = Math.round(W * s); out.height = Math.round(H * s)
    const ctx = out.getContext('2d')
    const bg = [document.documentElement, document.body].map(e => getComputedStyle(e).backgroundColor).find(c => c && c !== 'rgba(0, 0, 0, 0)' && c !== 'transparent') || '#fff'
    ctx.fillStyle = bg; ctx.fillRect(0, 0, out.width, out.height)
    let mode = 'page'
    try {
      const body = await copyDom(snaps, note, pics, lost)
      const wrap = inert.createElement('div')
      wrap.setAttribute('style', `width:${W}px;height:${H}px;overflow:hidden;position:relative;isolation:isolate;background:${bg}`)
      const inner = inert.createElement('div')
      inner.setAttribute('style', `position:absolute;left:${-scrollX}px;top:${-scrollY}px;width:${document.documentElement.scrollWidth}px;min-height:${H}px`)
      if (body) inner.appendChild(body)
      wrap.appendChild(inner)
      const xml = new XMLSerializer().serializeToString(wrap)
      const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}"><foreignObject x="0" y="0" width="100%" height="100%">${xml}</foreignObject></svg>`
      const img = new Image()
      img.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
      await img.decode()
      ctx.drawImage(img, 0, 0, out.width, out.height)
      ctx.getImageData(0, 0, 1, 1)   // (throws when this browser counts the drawing as another origin's)
    } catch {
      // the canvases alone, in their places, on a plain background (a fresh canvas: the failed drawing may have tainted it)
      mode = 'canvases'
      note('this browser would not draw the page\'s text and boxes into a picture, so it shows only the app\'s canvases; the outline has the rest')
      ctx.fillStyle = bg; ctx.fillRect(0, 0, out.width, out.height)
      try { ctx.getImageData(0, 0, 1, 1) } catch { return { ok: false, reason: 'the browser would not let the picture be read' } }
      for (const x of snaps) if (x.copy) ctx.drawImage(x.copy, Math.round(x.rect.left * s), Math.round(x.rect.top * s))
    }
    const e = await encode(out, note, opt.bytes || CAP.bytes)
    if (!e) return { ok: false, reason: 'the picture could not be encoded small enough' }
    const missing = mode === 'page' ? [...lost] : []
    return { ok: true, image: e.blob, mime: 'image/jpeg', w: e.w, h: e.h, mode, notes: [...notes].slice(0, 6), ...(missing.length ? { missing: missing.slice(0, 10), missing_n: missing.length } : {}), pictures: pics.size, ms: Math.round(performance.now() - t0) }
  }
  let capturing = Promise.resolve()
  // one picture at a time; time-boxed; whatever happens, a result and never an app error
  const pictureNow = opt => Promise.race([capture(opt), new Promise(res => setTimeout(() => res({ ok: false, reason: `it took longer than ${CAP.ms / 1000} s` }), CAP.ms))])
    .catch(err => ({ ok: false, reason: `it failed (${String(err?.message || err).slice(0, 120)})` }))
  // (the demonstration's pictures, frame-demo.js, wait their turn behind a look's)
  SKY.takePicture = opt => (capturing = capturing.then(() => pictureNow(opt)))
  function captureFor(id) {
    capturing = capturing.then(() => pictureNow())
      .then(r => { try { post({ lu: 'captured', id, ...r }) } catch { post({ lu: 'captured', id, ok: false, reason: 'it could not be sent' }) } })
    return capturing
  }
  // A small signature of the app's canvases (each of the largest three as 32 by 32 averages of its pixels), sent with
  // the outline, so the check after a change can tell whether a canvas's drawing changed: two samples a moment apart,
  // and when they differ the canvas is animated and a comparison would prove nothing. Each cell is the average of the
  // pixels under it (read at up to 256 pixels wide); beside them, a hash of every pixel read, because a part of a few
  // pixels on a large canvas (a star) moves its cell's average by less than the noise allowed: "the same" means the
  // same pixels. No picture leaves the frame for this.
  const SIG = 32, SIG_READ = 256
  const sigCanvases = () => [...document.querySelectorAll('canvas')].filter(c => !layer.contains(c) && c.isConnected).map(c => ({ c, r: c.getBoundingClientRect() }))
    .filter(({ r }) => r.width >= 8 && r.height >= 8 && r.bottom > 0 && r.right > 0 && r.top < innerHeight && r.left < innerWidth)
    .sort((a, b) => b.r.width * b.r.height - a.r.width * a.r.height).slice(0, 3)
  function sigSample() {
    const cs = sigCanvases()
    if (!cs.length) return null
    const bytes = [], parts = [], hashes = []
    for (const { c } of cs) {
      const w = Math.max(SIG, Math.min(SIG_READ, c.width || SIG)), h = Math.max(SIG, Math.min(SIG_READ, Math.round(w * (c.height || SIG) / (c.width || SIG))))
      const t = document.createElement('canvas'); t.width = w; t.height = h
      const x = t.getContext('2d', { willReadFrequently: true })
      try {
        x.drawImage(c, 0, 0, w, h)
        const d = x.getImageData(0, 0, w, h).data, sum = new Float64Array(SIG * SIG * 3), n = new Uint32Array(SIG * SIG)
        let shown = false, hash = 0x811c9dc5
        for (let y = 0; y < h; y++) for (let xx = 0; xx < w; xx++) {
          const i = (y * w + xx) * 4, k = Math.floor(y * SIG / h) * SIG + Math.floor(xx * SIG / w)
          sum[k * 3] += d[i]; sum[k * 3 + 1] += d[i + 1]; sum[k * 3 + 2] += d[i + 2]; n[k]++
          if (d[i + 3]) shown = true
          hash = Math.imul(hash ^ (d[i] | d[i + 1] << 8 | d[i + 2] << 16), 0x01000193) >>> 0
        }
        hashes.push(hash.toString(16))
        for (let k = 0; k < SIG * SIG; k++) for (let ch = 0; ch < 3; ch++) bytes.push(n[k] ? Math.round(sum[k * 3 + ch] / n[k]) : 0)
        parts.push(shown || !glSeen.has(c) ? 'ok' : 'blank')
      } catch { for (let i = 0; i < SIG * SIG * 3; i++) bytes.push(0); parts.push('tainted'); hashes.push('0') }
    }
    return { bytes, parts, h: hashes.join(',') }
  }
  const sigDiffers = (a, b) => { if (a.length !== b.length) return true; for (let i = 0; i < a.length; i++) if (Math.abs(a[i] - b[i]) > 12) return true; return false }
  async function canvasSig() {
    // (an app with no canvas on screen pays nothing: no frame is waited for)
    if (!sigCanvases().length) return null
    const a = await inFrame(sigSample)
    if (!a) return null
    await new Promise(r => setTimeout(r, 150))
    const b = await inFrame(sigSample)
    if (!b || b.parts.join() !== a.parts.join()) return null
    let bin = ''
    for (const v of b.bytes) bin += String.fromCharCode(v)
    return { d: btoa(bin), parts: b.parts.join(','), h: b.h, animated: a.h !== b.h || sigDiffers(a.bytes, b.bytes) }
  }
  SKY.canvasSig = canvasSig

  // ---------- messages from the tool page only ----------
  addEventListener('message', e => {
    if (e.source !== P) return
    const m = e.data
    if (!m || typeof m !== 'object' || typeof m.lu !== 'string') return
    if (m.lu === 'render' && typeof m.code === 'string' && Number.isInteger(m.n)) queue = queue.then(() => render(m))
    else if (m.lu === 'pointmode' && ['off', 'auto'].includes(m.mode)) { SKY.pointMode = m.mode; if (m.mode !== 'auto') { clearTimeout(restTimer); restEl = lastHover = null } redrawMarks() }
    else if (m.lu === 'pulse' && typeof m.id === 'string') {
      // point(target) from the voice model: an outline id ("#4") from the latest outline, else visible text
      const t = String(m.target || '').trim().slice(0, 200)
      let el = /^#?\d+$/.test(t) ? SKY.outlineElement(t) : null
      if (!el && t) { const esc = t.replace(/^["']|["']$/g, '').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); el = H.find(new RegExp(`^\\s*${esc}\\s*$`, 'i')) || H.find(new RegExp(esc, 'i')) }
      if (el) pulse(el)
      post({ lu: 'pulsed', id: m.id.slice(0, 20), ok: !!el, ...(el ? { label: describe(el).label, src: el.getAttribute(SKY.srcAttr) || '' } : {}) })
    }
    else if (m.lu === 'pulse-many' && Array.isArray(m.ids)) {
      // the parts a change added or changed (outline ids): the innermost ones, smallest first, at most three
      const els = m.ids.map(id => SKY.outlineElement(String(id))).filter(Boolean)
      const inner = els.filter(el => !els.some(o => o !== el && el.contains(o)))
      const area = el => { const r = el.getBoundingClientRect(); return r.width * r.height }
      for (const el of inner.sort((a, b) => area(a) - area(b)).slice(0, 3)) pulse(el, 1600)
    }
    else if (m.lu === 'clear-points') { if (working) clearAfter = true; else { points = []; redrawMarks(); SKY.reportLayout() } }
    else if (m.lu === 'point') {
      const el = m.src ? document.querySelector(`[${SKY.srcAttr}="${CSS.escape(String(m.src))}"]`) : m.text ? H.find(String(m.text)) : null
      if (el) point(el)
      else post({ lu: 'pointed', key: '', src: '', label: '', html: '', missing: true })
    } else if (m.lu === 'check' && typeof m.script === 'string') queue = queue.then(() => check(m))
    else if (m.lu === 'ping' && typeof m.id === 'string') post({ lu: 'pong', id: m.id.slice(0, 20) })   // the watchdog asking
    else if (m.lu === 'working') setWorking(!!m.on)
    else if (m.lu === 'outline' && typeof m.id === 'string') sendOutline({ id: m.id.slice(0, 20) }, 0)
    else if (m.lu === 'capture' && typeof m.id === 'string') captureFor(m.id.slice(0, 20))
    else if (m.lu === 'fetched-picture' && typeof m.id === 'string') { const w = fetchWait.get(m.id); if (w) { fetchWait.delete(m.id); w(m.ok && m.blob instanceof Blob ? m.blob : null) } }
  })
  addEventListener('DOMContentLoaded', () => post({ lu: 'ready' }))
})()
