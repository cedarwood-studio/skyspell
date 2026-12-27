// A component's hook signature for hot swapping (React's Fast Refresh, Prefresh), shared by the React and Preact
// frames: inlined before their runtime as a classic script, and evaluated in node by the unit tests.
(g => {
  // The signature is the hooks a component calls, following the module's own custom hooks, and the starting value of
  // each piece of state (the initial argument of useState, useReducer or useSignal, with the current value of any
  // top-level name it uses). An edit that changes a starting value (useState([]) to useState(SEED), or the SEED
  // constant itself) changes the signature, so the component starts over and the new starting data shows; an edit
  // that leaves them alone keeps the state.
  //   fn: the component; own: the module's top-level functions by name; values: all its top-level names
  const HOOK = /\b(use[A-Z]\w*)\b/g
  const STATE_HOOK = { useState: 0, useReducer: 1, useSignal: 0 }   // which argument is the starting value
  function callArgs(src, at) {
    const head = /^\s*(\.call\s*)?\(/.exec(src.slice(at, at + 16))
    if (!head) return null
    const out = []
    let i = at + head[0].length, depth = 0, cur = '', q = null
    for (; i < src.length; i++) {
      const c = src[i]
      if (q) { cur += c; if (c === '\\') cur += src[++i] ?? ''; else if (c === q) q = null; continue }
      if (c === '"' || c === "'" || c === '`') q = c
      else if ('([{'.includes(c)) depth++
      else if (')]}'.includes(c)) { if (!depth) break; depth-- }
      else if (c === ',' && !depth) { out.push(cur.trim()); cur = ''; continue }
      cur += c
    }
    out.push(cur.trim())
    if (head[1] && out[0] === 'void 0') out.shift()   // Sucrase writes an imported hook's call as useState.call(void 0, x)
    return out
  }
  const valueText = v => { if (typeof v === 'function') return String(v); try { return JSON.stringify(v) ?? String(v) } catch { return String(v) } }
  const short = s => { let h = 5381; for (let i = 0; i < s.length; i++) h = (h * 33 + s.charCodeAt(i)) | 0; return (h >>> 0).toString(36) }
  function hookKey(fn, own, values = {}, seen = new Set()) {
    const src = String(fn), out = []
    for (const m of src.matchAll(HOOK)) {
      const name = m[1]
      if (name in STATE_HOOK) {
        const args = callArgs(src, m.index + name.length)
        const init = args ? args.slice(STATE_HOOK[name]).join(',') : ''
        const names = [...new Set(init.match(/[A-Za-z_$][\w$]*/g) || [])].filter(k => Object.hasOwn(values, k))
        out.push(`${name}:${short(init + names.map(k => `|${k}=${valueText(values[k])}`).join(''))}`)
        continue
      }
      out.push(name)
      const custom = own[name]
      if (custom && custom !== fn && !seen.has(name)) { seen.add(name); out.push(`{${hookKey(custom, own, values, seen)}}`) }
    }
    return out.join(',')
  }
  g.SkyHookKey = hookKey
})(typeof window !== 'undefined' ? window : globalThis)
