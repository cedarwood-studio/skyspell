// The Preact target's frame runtime: Preact with htm and Signals, and Prefresh's runtime for hot swapping without a
// bundler. Each new version of the module is evaluated; each component it defines replaces the one of the same name
// in the live tree (Prefresh's replaceComponent), keeping its hook state when the hooks it calls are unchanged or
// only added to at the end, and resetting them otherwise, so a style or text change keeps a game in progress.
(() => {
  const P = window.SkyPreact
  SKY.srcAttr = 'data-src'
  const mods = { preact: P, 'preact/hooks': P, 'htm/preact': P, '@preact/signals': P, htm: P }
  // the vendored libraries, and modules by https URL (a CDN), loaded before the version runs (SKY.importUrls)
  const require = name => {
    if (name in mods) return mods[name]
    const ext = SKY.urlModule(name)
    if (ext) return ext
    throw new Error(`Only preact, preact/hooks, htm/preact, @preact/signals and modules by https URL can be imported in this app, not '${name}'`)
  }

  // a hook signature (hook-key.js): the hooks a function calls and the starting value of its state
  const hookKey = (fn, own) => window.SkyHookKey(fn, own, named || {})
  let named = null
  window.__skyspell_reg = n => { named = n }

  class Boundary extends P.Component {
    constructor(p) { super(p); this.state = { error: null }; window.__skyspell_boundary = this }
    static getDerivedStateFromError(error) { return { error } }
    componentDidCatch(error) { SKY.renderError(error, 'render') }
    render() { return this.state.error ? null : this.props.children }
  }
  // the current root component lives outside the tree too: after an error the boundary drops its children, and the
  // Host it mounts again must start from the newest version
  let setApp = null, currentApp = null
  function Host() { const [App, set] = P.useState(() => currentApp); setApp = set; return App ? P.h(App, null) : null }
  const live = new Map()   // component name -> { fn, key }
  let mounted = false

  SKY.target = {
    async render(code) {
      await SKY.importUrls(code)
      named = null
      const module = { exports: {} }
      new Function('require', 'module', 'exports', code)(require, module, module.exports)
      const App = module.exports.default
      if (typeof App !== 'function') throw new Error('the module has no default export component')
      const own = {}
      for (const [k, v] of Object.entries(named || {})) if (typeof v === 'function') own[k] = v
      let refresh = 'mount'
      if (!mounted) {
        P.render(P.h(Boundary, null, P.h(Host)), document.getElementById('root'))
        mounted = true
      } else {
        refresh = 'refresh'
        const reset = []
        for (const [k, fn] of Object.entries(own)) {
          if (!/^[A-Z]/.test(k)) continue
          const key = hookKey(fn, own), old = live.get(k)
          // Preact keeps hooks by position: new hooks after the existing ones start fresh and the rest keep their
          // state; any other change to the hooks resets the component
          const keep = old && (key === old.key || old.key === '' || key.startsWith(old.key + ','))
          if (old && old.fn !== fn) { window.__PREFRESH__.replaceComponent(old.fn, fn, !keep); if (!keep) reset.push(k) }
        }
        if (reset.length) refresh = `refresh, reset ${reset.join(', ')}`
        const b = window.__skyspell_boundary
        if (b?.state.error) b.setState({ error: null })
      }
      for (const [k, fn] of Object.entries(own)) if (/^[A-Z]/.test(k)) live.set(k, { fn, key: hookKey(fn, own) })
      currentApp = App
      setApp(() => App)
      // Preact batches renders: let this one run before the frame measures the paint
      await new Promise(r => setTimeout(r, 0))
      return { ok: true, t: { refresh } }
    },
  }
})()
