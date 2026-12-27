// The Alpine target's frame runtime. The page sends the document and, when the frame holds the version they apply to,
// the patches that lead from it to the new one (set an attribute, set text, replace an element, insert, remove), each
// naming its element by key (data-k). A patch is applied to the live page in place, with Alpine's mutation observer
// paused and the changed subtree re-initialised explicitly, so nothing is initialised twice. Component state is
// carried by key: when a component (an element with x-data) is re-created or its x-data changes, its methods and new
// fields come from the new code and the fields it already had keep their live values. Without usable patches the
// whole document is replaced the same way, state carried by key.
(() => {
  const A = window.Alpine
  SKY.srcAttr = 'data-k'
  // components and controllers are kept and updated in place: a timer one of them started earlier runs this version's
  // code against this version's page, so its error is this version's (frame-base.js)
  SKY.liveCode = true
  // the runtime is loaded in <head>: the root element exists only once the body has been parsed
  let rootEl = null
  const getRoot = () => (rootEl ||= document.getElementById('root'))
  let started = false, current = null
  const keyOf = el => el.getAttribute?.('data-k')
  const byKey = k => getRoot().querySelector(`[data-k="${CSS.escape(String(k))}"]`)
  const components = scope => [scope, ...scope.querySelectorAll('[x-data]')].filter(el => el.nodeType === 1 && el.hasAttribute('x-data'))

  // the live fields of every component in a subtree, by key: copies of the values (Alpine may reuse the data
  // object when it initialises the component again, so a reference would see the fresh values)
  const copy = v => { try { return structuredClone(v) } catch { return v } }
  function snapshot(scope) {
    const m = new Map()
    for (const el of components(scope)) {
      const data = el._x_dataStack?.[0]
      if (!data || !keyOf(el)) continue
      const raw = A.raw(data), fields = {}
      for (const k of Object.keys(raw)) { const d = Object.getOwnPropertyDescriptor(raw, k); if (d && !d.get && !d.set && typeof d.value !== 'function') fields[k] = copy(A.raw(d.value)) }
      m.set(keyOf(el), { fields, expr: el.getAttribute('x-data') })
    }
    return m
  }
  // the starting value of each plain field an x-data expression declares, as text (null when it cannot be worked out
  // on its own, e.g. it uses $persist: then every field is carried, as before)
  function starts(expr) {
    try {
      const o = new Function(`return (${expr || '{}'})`)()
      if (!o || typeof o !== 'object') return null
      const out = {}
      for (const k of Object.keys(o)) { const d = Object.getOwnPropertyDescriptor(o, k); if (d && !d.get && !d.set && typeof d.value !== 'function') out[k] = JSON.stringify(d.value) ?? 'undefined' }
      return out
    } catch { return null }
  }
  // after a subtree was initialised again: each component gets back the fields it still has, from its old self,
  // except a field whose starting value the edit changed (items: [] to items: [...]): that one takes the new value
  function carry(snap, scope) {
    for (const el of components(scope)) {
      const old = snap.get(keyOf(el))
      const cur = el._x_dataStack?.[0]
      if (!old || !cur) continue
      const now = A.raw(cur)
      const expr = el.getAttribute('x-data')
      let fresh = null
      // (a starting value that differs between two readings of the same code, Math.random(), is not a change)
      if (expr !== old.expr) { const a = starts(old.expr), b = starts(expr), b2 = starts(expr); if (a && b && b2) fresh = new Set(Object.keys(b).filter(k => k in a && a[k] !== b[k] && b[k] === b2[k])) }
      for (const [k, v] of Object.entries(old.fields)) {
        if (fresh?.has(k)) continue
        const nd = Object.getOwnPropertyDescriptor(now, k)
        if (!nd || nd.get || nd.set || typeof nd.value === 'function') continue
        if (typeof nd.value !== typeof v || Array.isArray(nd.value) !== Array.isArray(v) || (nd.value === null) !== (v === null)) continue
        cur[k] = v
      }
    }
  }
  // re-create a subtree's Alpine bindings (its DOM already changed, with the observer paused)
  function reinit(oldNodes, newNodes, snap) {
    for (const n of oldNodes) if (n.nodeType === 1) A.destroyTree(n)
    for (const n of newNodes) if (n.nodeType === 1 && n.isConnected) A.initTree(n)
    for (const n of newNodes) if (n.nodeType === 1 && n.isConnected) carry(snap, n)
  }
  const nodesOf = html => { const t = document.createElement('template'); t.innerHTML = html; return [...t.content.childNodes] }

  function patch(p) {
    const el = byKey(p.k)
    if (!el) throw new Error(`no element ${p.k}`)
    if (p.p === 'text') { A.mutateDom(() => { el.textContent = p.text }); return }
    if (p.p === 'attr') {
      const directive = /^(x-|@|:)/.test(p.name)
      if (!directive) { A.mutateDom(() => { if (p.value == null) el.removeAttribute(p.name); else el.setAttribute(p.name, p.value) }); return }
      // a directive: re-create this element's bindings (and its children's), keeping component state
      const snap = snapshot(el)
      A.destroyTree(el)
      A.mutateDom(() => { if (p.value == null) el.removeAttribute(p.name); else el.setAttribute(p.name, p.value) })
      A.initTree(el); carry(snap, el)
      return
    }
    if (p.p === 'remove') { A.destroyTree(el); A.mutateDom(() => el.remove()); return }
    if (p.p === 'replace') {
      const snap = snapshot(el)
      const nodes = nodesOf(p.html)
      A.destroyTree(el)
      A.mutateDom(() => el.replaceWith(...nodes))
      reinit([], nodes, snap)
      return
    }
    if (p.p === 'insert') {
      const nodes = nodesOf(p.html)
      A.mutateDom(() => { const put = { beforebegin: () => el.before(...nodes), afterend: () => el.after(...nodes), afterbegin: () => el.prepend(...nodes), beforeend: () => el.append(...nodes) }[p.pos]; if (!put) throw new Error(`bad position ${p.pos}`); put() })
      reinit([], nodes, new Map())
      return
    }
    throw new Error(`unknown patch ${p.p}`)
  }
  function whole(source) {
    const snap = snapshot(getRoot())
    const old = [...getRoot().childNodes]
    for (const n of old) if (n.nodeType === 1) A.destroyTree(n)
    A.mutateDom(() => { getRoot().innerHTML = source })
    reinit([], [...getRoot().childNodes], snap)
  }

  // Errors during a partial result (a patch that names a field the next patch adds) are not judged; but an error
  // that is still there when the answer is complete must be. Alpine reports an expression error with its element:
  // those elements are initialised again in the final render, so an error that remains shows up in it.
  const errored = new Set()
  addEventListener('error', e => { if (e.error?.el?.nodeType === 1) errored.add(e.error.el) })
  function recheck() {
    const els = [...errored].filter(el => el.isConnected)
    errored.clear()
    for (const el of els) { if (!el.isConnected) continue; const snap = snapshot(el); A.destroyTree(el); A.initTree(el); carry(snap, el) }
  }

  SKY.target = {
    async render(code, { final } = {}) {
      const m = JSON.parse(code)
      // library scripts by URL (a CDN) are loaded once, before the version that names them is shown
      await SKY.loadScripts(SKY.scriptUrls(m.source))
      let how = 'patch'
      if (!started) {
        A.mutateDom(() => { getRoot().innerHTML = m.source })
        A.start(); started = true; how = 'mount'
      } else if (m.patches?.length && m.base === current) {
        try { for (const p of m.patches) patch(p) }
        catch (e) { how = 'whole (patch failed)'; whole(m.source) }
      } else if (m.hash !== current) { how = 'whole'; whole(m.source) }
      else how = 'unchanged'
      current = m.hash
      if (final) recheck()
      return { ok: true, t: { refresh: how } }
    },
  }
})()
