// The Hotwire target's frame runtime: Turbo renders the patches (Turbo Stream elements) with its own stream renderer,
// and Stimulus runs the controllers, registered at run time from the controller source in the document whenever it
// changes. Turbo Drive is off (there is no server to visit). When the frame does not hold the version the patches
// start from, the whole document is morphed in with Turbo's update action (method="morph").
(() => {
  SKY.srcAttr = 'data-k'
  // components and controllers are kept and updated in place: a timer one of them started earlier runs this version's
  // code against this version's page, so its error is this version's (frame-base.js)
  SKY.liveCode = true
  const T = window.Turbo, S = window.Stimulus
  try { if (T.config?.drive) T.config.drive.enabled = false; else T.session.drive = false } catch {}
  // the runtime is loaded in <head>: the root element exists only once the body has been parsed
  let rootEl = null
  const getRoot = () => (rootEl ||= document.getElementById('root'))
  const app = S.Application.start()
  // controllers with an error since the last complete answer: registered again in the final render, so an error that
  // is still there shows up in it (one during a partial answer may be fixed by the next patch)
  const bad = new Set()
  app.handleError = (error, message, detail) => { if (detail?.identifier) bad.add(detail.identifier); SKY.renderError(error, 'runtime') }
  // the custom actions the model may use, as turbo_power defines them
  T.StreamActions.set_attribute = function () { const n = this.getAttribute('attribute'), v = this.getAttribute('value') ?? ''; this.targetElements.forEach(e => e.setAttribute(n, v)) }
  T.StreamActions.remove_attribute = function () { const n = this.getAttribute('attribute'); this.targetElements.forEach(e => e.removeAttribute(n)) }

  // controllers: (re)registered when their source changes; Stimulus reconnects the elements that use them
  const registered = new Map()
  function syncControllers() {
    const seen = new Set()
    for (const s of getRoot().querySelectorAll('script[type="text/x-controller"]')) {
      const name = s.dataset.name, src = s.textContent
      if (!name) continue
      seen.add(name)
      if (registered.get(name) === src) continue
      let cls
      try { cls = new Function('Controller', `return (${src}\n)`)(S.Controller) }
      catch (e) { registered.set(name, src); bad.add(name); SKY.renderError(Object.assign(e, { message: `controller ${name}: ${e.message}` }), 'compile'); continue }
      if (typeof cls !== 'function') { SKY.renderError(new Error(`controller ${name} is not a class`), 'compile'); continue }
      app.register(name, cls)
      registered.set(name, src)
    }
    for (const name of [...registered.keys()]) if (!seen.has(name)) { app.unload(name); registered.delete(name) }
  }

  // Turbo renders each stream element after the next repaint; wait for all of them
  let waiting = 0, settle = null
  addEventListener('turbo:before-stream-render', e => {
    const render = e.detail.render
    waiting++
    e.detail.render = async el => {
      try { await render(el) } catch (err) { SKY.renderError(err, 'render') }
      finally { if (--waiting === 0 && settle) { const s = settle; settle = null; s() } }
    }
  })
  async function streams(html) {
    // every element a stream names must exist, or the frame does not hold the version they start from
    const t = document.createElement('template')
    t.innerHTML = html
    for (const s of t.content.querySelectorAll('turbo-stream')) {
      const sel = s.getAttribute('targets'), id = s.getAttribute('target')
      if (sel && !getRoot().querySelector(sel)) throw new Error(`no element ${sel}`)
      if (id && !document.getElementById(id)) throw new Error(`no element #${id}`)
    }
    const done = new Promise(r => { settle = r })
    T.renderStreamMessage(html)
    await Promise.race([done, new Promise(r => setTimeout(r, 2000))])
  }
  const whole = source => streams(`<turbo-stream action="update" method="morph" target="root"><template>${source}</template></turbo-stream>`)

  let started = false, current = null
  SKY.target = {
    async render(code, { final } = {}) {
      const m = JSON.parse(code)
      // library scripts by URL (a CDN) are loaded once, before the version that names them is shown
      await SKY.loadScripts(SKY.scriptUrls(m.source))
      let how = 'stream'
      if (!started) { getRoot().innerHTML = m.source; started = true; how = 'mount' }
      else if (m.patches?.length && m.base === current) {
        try { await streams(m.patches.map(p => p.html).join('')) }
        catch (e) { how = 'whole (patch failed)'; await whole(m.source) }
      } else if (m.hash !== current) { how = 'whole'; await whole(m.source) }
      else how = 'unchanged'
      if (final) { for (const name of bad) registered.delete(name); bad.clear() }
      syncControllers()
      current = m.hash
      return { ok: true, t: { refresh: how } }
    },
  }
})()
