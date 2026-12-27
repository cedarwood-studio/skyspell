// The Plain HTML kind's state: one small store of plain data (window.store), and esc() for putting text into markup.
//   const state = store({ count: 0, items: [] }, render)
//   function render() { document.querySelector('#count').textContent = state.count }
// Reading and writing state works like any object (state.count++, state.items.push(x)); every change, however deep,
// schedules one call of render(), and render() is also called once at the start. That is the whole library.
// In Skyspell's frame each new version of the app calls store() again: the fields it already had keep their live
// values, except a field whose starting value the edit changed (items: [] to items: [...]), which takes the new one.
// Kept by call order when an app has more than one store. Opened on its own (an approved app), nothing is kept.
(() => {
  let calls = 0
  const json = v => { try { return JSON.stringify(v) } catch { return null } }
  window.store = function store(initial = {}, render) {
    const i = calls++
    const K = window.__skyspellStores   // set by Skyspell's frame: the last version's live fields and starting values
    const old = K?.list[i], starts = K?.starts[i] || {}
    const raw = {}
    for (const [k, v] of Object.entries(initial)) raw[k] = old && k in old && json(v) === starts[k] ? old[k] : v
    if (K) K.next.push({ raw, starts: Object.fromEntries(Object.entries(initial).map(([k, v]) => [k, json(v)])) })
    let queued = false
    const schedule = () => {
      if (queued || typeof render !== 'function') return
      queued = true
      queueMicrotask(() => { queued = false; render() })
    }
    const proxies = new WeakMap()
    const wrap = o => {
      if (!o || typeof o !== 'object') return o
      let p = proxies.get(o)
      if (!p) {
        p = new Proxy(o, {
          get: (t, k) => wrap(Reflect.get(t, k)),
          set: (t, k, v) => { const r = Reflect.set(t, k, v); schedule(); return r },
          deleteProperty: (t, k) => { const r = Reflect.deleteProperty(t, k); schedule(); return r },
        })
        proxies.set(o, p)
      }
      return p
    }
    schedule()
    return wrap(raw)
  }
  // text into markup: state.items.map(t => `<li>${esc(t.text)}</li>`).join('')
  window.esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
  window.__skyspellStoreReset = () => { calls = 0 }
})()
