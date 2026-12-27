// The React target's frame runtime: React's development build with Fast Refresh, no bundler. Each new version of the
// file is evaluated as a module; its components are registered with the refresh runtime under their names, with a
// signature made of the hooks they call, so React keeps a component's state when its hooks are unchanged and remounts
// it when they change. The first version mounts the app; later ones refresh it in place, without reloading the frame.
(() => {
  const R = window.React, RR = window.SkyRefresh
  // the JSX factory the page compiles to: the source line of each element becomes data-src, for pointing
  window.__F = R.Fragment
  window.__h = function (type, props, ...kids) {
    if (props && ('__source' in props || '__self' in props)) {
      const { __source, __self, ...rest } = props
      if (typeof type === 'string' && __source?.lineNumber) rest['data-src'] = String(__source.lineNumber)
      props = rest
    }
    return R.createElement(type, props, ...kids)
  }
  const modules = { react: R, 'react-dom': window.ReactDOM, 'react-dom/client': window.ReactDOM }
  // 'react', and modules by https URL (a CDN), loaded before the version runs (SKY.importUrls)
  const require = name => {
    if (name in modules) return modules[name]
    const ext = SKY.urlModule(name)
    if (ext) return { ...ext, __esModule: true }
    throw new Error(`Only 'react' and modules by https URL can be imported in this app, not '${name}'`)
  }

  // called by the compiled module with its top-level names; each component is registered with its hook signature
  // (hook-key.js: its hooks and the starting value of its state), so a changed starting value remounts it
  window.__skyspell_reg = (named) => {
    const own = {}
    for (const [k, v] of Object.entries(named)) if (typeof v === 'function') own[k] = v
    for (const [k, v] of Object.entries(own)) {
      if (!/^[A-Z]/.test(k)) continue
      RR.register(v, `App.jsx ${k}`)
      RR.setSignature(v, window.SkyHookKey(v, own, named), false)
    }
  }

  class Boundary extends R.Component {
    constructor(p) { super(p); this.state = { error: null }; window.__skyspell_boundary = this }
    static getDerivedStateFromError(error) { return { error } }
    componentDidCatch(error) { SKY.renderError(error, 'render') }
    render() { return this.state.error ? null : this.props.children }
  }
  let setApp = null
  function Host() { const [App, set] = R.useState(() => null); setApp = set; return App ? R.createElement(App) : null }
  let root = null

  SKY.target = {
    async render(code) {
      await SKY.importUrls(code)
      const module = { exports: {} }
      new Function('require', 'module', 'exports', code)(require, module, module.exports)
      const App = module.exports.default
      if (typeof App !== 'function') throw new Error('the file has no default export component')
      let refresh = 'mount'
      if (!root) {
        root = window.ReactDOM.createRoot(document.getElementById('root'))
        window.ReactDOM.flushSync(() => root.render(R.createElement(Boundary, null, R.createElement(Host))))
      } else refresh = 'refresh'
      const b = window.__skyspell_boundary
      window.ReactDOM.flushSync(() => {
        if (b?.state.error) b.setState({ error: null })
        RR.performReactRefresh()
        setApp(() => App)
      })
      return { ok: true, t: { refresh } }
    },
  }
})()
