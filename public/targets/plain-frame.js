// The Plain HTML kind's frame runtime. Each version of the document is shown whole: the markup replaces the root's
// content, then the app's scripts run again (indirect eval, so their function declarations are global and inline
// handlers such as onclick="add()" find them). State lives in store() (plain-store.js): the store hands each new
// version the live fields of the last one, so an edit keeps what the user entered or played. Timers, animation
// frames and window or document listeners the app started are stopped before the next version runs, so they do not
// pile up across edits.
(() => {
  SKY.srcAttr = 'data-src'
  const W = window, D = document
  // what the app started since the last version
  const timers = new Set(), intervals = new Set(), frames = new Set(), listeners = []
  const o = { st: W.setTimeout, si: W.setInterval, ct: W.clearTimeout, ci: W.clearInterval, raf: W.requestAnimationFrame, caf: W.cancelAnimationFrame, wa: W.addEventListener, da: D.addEventListener }
  W.setTimeout = function (f, ms, ...a) { const id = o.st.call(W, typeof f === 'function' ? (...x) => { timers.delete(id); return f(...x) } : f, ms, ...a); timers.add(id); return id }
  W.setInterval = function (...a) { const id = o.si.apply(W, a); intervals.add(id); return id }
  W.requestAnimationFrame = function (f) { const id = o.raf.call(W, t => { frames.delete(id); f(t) }); frames.add(id); return id }
  W.addEventListener = function (...a) { listeners.push([W, a]); return o.wa.apply(W, a) }
  D.addEventListener = function (...a) { listeners.push([D, a]); return o.da.apply(D, a) }
  function stopAll() {
    for (const id of timers) o.ct.call(W, id)
    for (const id of intervals) o.ci.call(W, id)
    for (const id of frames) o.caf.call(W, id)
    for (const [t, a] of listeners.splice(0)) t.removeEventListener(...a)
    timers.clear(); intervals.clear(); frames.clear()
  }

  let live = [], starts = []   // the last version's stores: live fields; the last final version's starting values
  SKY.target = {
    async render(code, { final } = {}) {
      const m = JSON.parse(code)
      await SKY.loadScripts(m.libs || [])
      stopAll()
      const K = W.__skyspellStores = { list: live, starts, next: [] }
      W.__skyspellStoreReset?.()
      document.getElementById('root').innerHTML = m.html
      // each script with its line in the document, so an error names the line (two lines for the frame's offset)
      for (const s of m.scripts || []) (0, eval)('\n'.repeat(s.line + 1) + s.code)
      if (K.next.length) live = K.next.map(x => x.raw)
      if (final) starts = K.next.map(x => x.starts)
      // the store renders in a microtask: let it run before the frame measures the paint
      await new Promise(r => o.st.call(W, r, 0))
      return { ok: true, t: { refresh: K.next.length ? `rerun, state kept for ${K.next.length} store${K.next.length > 1 ? 's' : ''}` : 'rerun' } }
    },
  }
})()
