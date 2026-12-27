// Target: Hotwire without a server. The edit model's vocabulary is Turbo Stream actions (append, prepend, before,
// after, replace, update, remove; method="morph" on replace and update), plus four custom actions in the way Hotwire
// apps extend Turbo: set_attribute and remove_attribute (as the turbo_power library has them), css (one CSS rule) and
// controller (a Stimulus controller's source). Each action is applied here to the server's copy of the document as it
// streams in, then sent to the frame, normalized to name its elements by key, and rendered there by Turbo's own
// stream renderer; Stimulus controllers are registered at run time from the source the model wrote.
import { NETWORK_HTML } from './network.ts'
import { parseHTML } from 'linkedom'
import { StreamParser } from './op-parsers.ts'
import { HtmlDoc, setRule, stripKeys, diffDocs } from './html-doc.ts'
import type { Applied, DocCache, DomElement, DomNode } from './html-doc.ts'
import { standalone } from './standalone.ts'

const STARTER = `<style>
  html, body { margin: 0; height: 100%; }
  body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: #ffffff; color: #1d2430; }
  #root { height: 100%; }
  .app { min-height: 100%; display: grid; place-items: center; }
  .hint { color: #8a94a6; }
</style>
<div class="app">
  <p class="hint">Say what to build.</p>
</div>
`

const SYSTEM = `You write and edit one HTML document while its owner watches it run. The document is the whole app: a Hotwire app (Turbo and Stimulus 3, no server) that fills the browser window, inside a sandboxed frame that can reach the internet over https (it has no other files of its own). Every edit is applied at once and shown.

The document:
- It is the inside of the page's root element: one <style> element first, then the markup, then the Stimulus controllers. The app owns the whole window: html, body and #root are styled in the <style>.
- Behavior lives in Stimulus controllers. Each controller is one element at the end of the document:
  <script type="text/x-controller" data-name="board">
  class extends Controller {
    static targets = ['cell', 'status']
    static values = { turn: { type: String, default: 'X' } }
    play(event) { ... }
  }
  </script>
  Connect markup with data-controller="board", data-action="click->board#play", data-board-target="cell", data-board-turn-value="X", and action parameters data-board-index-param="3" (read as event.params.index). Controller is the only name in scope; no imports.
- The page is the state: controllers change the DOM (text, classes, attributes) and read it back. Keep state in values or in the DOM, not only in controller fields.
- No other inline <script> elements. Forms: data-action="submit->name#save" and event.preventDefault().
${NETWORK_HTML}
- Make things really work: a request for something interactive gets real logic, not a picture of it.
- No alert, confirm or prompt: show messages in the page.
- Every element carries data-k="N", its key. In edits, name an element by its key with k="N" (or by its id with target="id"). In markup you write, keep the data-k of elements you keep; new elements need none.

Answer with Turbo Stream elements only, nothing else (no prose, no code fences):
<turbo-stream action="css" selector=".cell" set="background: #2563eb; color: #fff"></turbo-stream>   sets these properties on the CSS rule with exactly this selector (created if missing)
<turbo-stream action="set_attribute" k="12" attribute="class" value="cell big"></turbo-stream>   (remove_attribute: attribute only)
<turbo-stream action="update" k="12"><template>new content of the element</template></turbo-stream>
<turbo-stream action="replace" k="12"><template><div ...>the element and everything in it</div></template></turbo-stream>
<turbo-stream action="append" k="12"><template>...</template></turbo-stream>   append, prepend: inside the element, last or first; before, after: next to it
<turbo-stream action="remove" k="12"></turbo-stream>
<turbo-stream action="controller" name="board"><template>class extends Controller { ... }</template></turbo-stream>   adds or replaces a controller
method="morph" on replace or update keeps unchanged parts of the page in place.
To write the whole document, when the request starts over or builds something new, or when most of it changes:
<<<<<<< FILE
the complete document
>>>>>>> FILE
If the request cannot be done in this document, one line: NONE: <short reason>

Rules:
- Do what was asked and keep everything else as it is. Use the fewest, smallest edits: a look change is usually one css edit on a selector the <style> already has, or a class.
- "this", "that", "here" mean the pointed elements, given with their keys.
- "Scratch everything", "start over", or "make a <new thing>" with nothing worth keeping: write the whole document.`

function docFor(src: string, cache: DocCache) {
  if (cache.doc && cache.src === src) return cache.doc
  cache.doc = new HtmlDoc(src); cache.src = cache.doc.html()
  return cache.doc
}
const ACTIONS = new Set(['append', 'prepend', 'before', 'after', 'replace', 'update', 'remove', 'set_attribute', 'remove_attribute', 'css', 'controller'])
const ATTR_NAME = /^[a-zA-Z_][\w:.-]*$/
const esc = (s: unknown) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const at = (k: string | null) => `targets="[data-k='${k}']"`
const stream = (action: string, k: string | null, content: string | null = null, extra = '') => `<turbo-stream action="${action}" ${at(k)}${extra}>${content == null ? '' : `<template>${content}</template>`}</turbo-stream>`

// the model's stream element, read: action, how it names its targets, its template's markup
export function readStream(raw: string) {
  const { document } = parseHTML('<!doctype html><html><body></body></html>')
  const t = document.createElement('template')
  t.innerHTML = String(raw)
  const s = [...t.children].find(e => e.localName === 'turbo-stream')
  if (!s) return null
  const a = (n: string) => s.getAttribute(n)
  // the template's content as written (a parser would take "i<board.length" in a controller for a tag)
  const open = /<template\b[^>]*>/i.exec(raw), close = String(raw).lastIndexOf('</template>')
  const html = open && close > open.index ? String(raw).slice(open.index + open[0].length, close) : null
  return { action: a('action'), k: a('k'), target: a('target'), targets: a('targets'), method: a('method'), attribute: a('attribute'), value: a('value'), selector: a('selector'), set: a('set'), name: a('name'), html }
}

const controllers = (doc: HtmlDoc) => [...doc.all()].filter(e => e.localName === 'script' && e.getAttribute('type') === 'text/x-controller')

// What the frame is sent: Turbo Stream elements, rendered by Turbo's own stream renderer
export type StreamPatch = { p: 'stream', html: string }

// One stream action on the document. Returns {ok, source, patch: {p:'stream', html}} or {ok:false, why}.
export function applyStream(src: string, raw: string, cache: DocCache = {}): Applied<StreamPatch> {
  const doc = docFor(src, cache)
  const fail = (why: string): Applied<StreamPatch> => ({ ok: false, why })
  const s = readStream(raw)
  if (!s) return fail('not a turbo-stream element')
  if (!ACTIONS.has(s.action)) return fail(`unknown action ${String(s.action).slice(0, 20)}`)
  // (a step whose action has no case below adds nothing: join skips it)
  const out: (string | undefined)[] = []
  const done = (): Applied<StreamPatch> => { const source = doc.html(); cache.src = source; return { ok: true, source, patch: { p: 'stream', html: out.join('') }, how: s.action } }
  if (s.action === 'css') {
    if (!s.selector?.trim()) return fail('css needs selector')
    const style = doc.style()
    const r = setRule(style.textContent, s.selector, s.set == null ? (s.html?.trim() ? s.html : null) : s.set)
    if (r.empty) return fail('css set has no properties')
    style.textContent = r.css
    out.push(stream('update', style.getAttribute('data-k'), esc(r.css)))
    return done()
  }
  if (s.action === 'controller') {
    const name = String(s.name || '').trim()
    if (!/^[a-z][a-z0-9-]*$/.test(name)) return fail('controller needs a name in lower case')
    if (!s.html?.trim()) return fail('controller needs its source in a template')
    const code = s.html.trim()
    const have = controllers(doc).find(e => e.getAttribute('data-name') === name)
    if (have) {
      have.textContent = `\n${code}\n`
      out.push(stream('replace', have.getAttribute('data-k'), have.outerHTML))
    } else {
      const [el] = doc.fragment(`<script type="text/x-controller" data-name="${name}"></script>`)
      el.textContent = `\n${code}\n`
      const last = [...doc.root.children].at(-1)
      doc.root.append(doc.document.createTextNode('\n'), el)
      // (a document with no elements, an empty one or only text, has no last one to go after: the controller is
      // appended to the root, which the frame finds by its id)
      out.push(last ? stream('after', last.getAttribute('data-k'), el.outerHTML) : `<turbo-stream action="append" target="root"><template>${el.outerHTML}</template></turbo-stream>`)
    }
    return done()
  }
  // the elements it names: by key, by id, or by a selector
  let els: DomElement[] = []
  if (s.k != null) { const e = doc.byKey(s.k); if (e) els = [e] }
  else if (s.target) els = [...doc.all()].filter(e => e.id === s.target).slice(0, 1)
  else if (s.targets) { try { els = [...doc.root.querySelectorAll(s.targets)] } catch { return fail(`bad selector ${s.targets}`) } }
  if (!els.length) return fail(`no element ${s.k != null ? `with data-k ${s.k}` : s.target ? `with id ${s.target}` : `matching ${s.targets}`}`)
  for (const el of els) {
    const k = el.getAttribute('data-k')
    if (el === doc.root) return fail('the root is not an edit target; use FILE')
    const above = el.parentElement ? doc.template(el.parentElement) : null
    const needsHtml = ['append', 'prepend', 'before', 'after', 'replace', 'update'].includes(s.action)
    if (needsHtml && s.html == null) return fail(`${s.action} needs a template`)
    const nodes = () => doc.fragment(s.html, s.action === 'replace' ? el : null)
    const html = (ns: DomNode[]) => ns.map(n => n.outerHTML ?? esc(n.textContent)).join('')
    let msg
    switch (s.action) {
      case 'append': { const ns = nodes(); el.append(...ns); msg = stream('append', k, html(ns)); break }
      case 'prepend': { const ns = nodes(); el.prepend(...ns); msg = stream('prepend', k, html(ns)); break }
      case 'before': { const ns = nodes(); el.before(...ns); msg = stream('before', k, html(ns)); break }
      case 'after': { const ns = nodes(); el.after(...ns); msg = stream('after', k, html(ns)); break }
      case 'replace': { if (el.localName === 'style') return fail('change the stylesheet with css'); const ns = nodes(); el.replaceWith(...ns); msg = stream('replace', k, html(ns), s.method === 'morph' ? ' method="morph"' : ''); break }
      case 'update': {
        if (el.localName === 'style') { el.textContent = s.html; msg = stream('update', k, esc(el.textContent)); break }
        const ns = nodes(); el.replaceChildren(...ns); msg = stream('update', k, html(ns), s.method === 'morph' ? ' method="morph"' : ''); break
      }
      case 'remove': if (el.localName === 'style') return fail('the stylesheet stays'); el.remove(); msg = stream('remove', k); break
      case 'set_attribute': case 'remove_attribute': {
        const name = String(s.attribute || '')
        if (!ATTR_NAME.test(name) || name === 'data-k') return fail(`attribute ${name} refused`)
        if (s.action === 'remove_attribute') el.removeAttribute(name); else el.setAttribute(name, String(s.value ?? ''))
        msg = `<turbo-stream action="${s.action}" ${at(k)} attribute="${esc(name)}"${s.action === 'set_attribute' ? ` value="${esc(s.value ?? '')}"` : ''}></turbo-stream>`
        break
      }
    }
    // a change inside a <template> is shown by replacing the whole template
    const tpl = above || (el.localName === 'template' && ['append', 'prepend', 'update', 'set_attribute', 'remove_attribute'].includes(s.action) ? el : null)
    out.push(tpl ? stream('replace', tpl.getAttribute('data-k'), tpl.outerHTML) : msg)
  }
  return done()
}

export function applyFile(text: string, cache: DocCache = {}) {
  const doc = new HtmlDoc(text)
  cache.doc = doc; cache.src = doc.html()
  return { source: cache.src, patch: { p: 'doc' } }
}

// the approved app: Turbo and Stimulus inlined, the controllers registered from the document as it starts
const BOOT = `Turbo.config && Turbo.config.drive ? (Turbo.config.drive.enabled = false) : (Turbo.session.drive = false)
const app = Stimulus.Application.start()
for (const s of document.querySelectorAll('script[type="text/x-controller"]')) {
  try { app.register(s.dataset.name, new Function('Controller', 'return (' + s.textContent + ')')(Stimulus.Controller)) } catch (e) { console.error(s.dataset.name, e) }
}`

export default {
  name: 'hotwire',
  label: 'Hotwire',
  file: 'app.html',
  starter: new HtmlDoc(STARTER).html(),
  system: SYSTEM,
  Parser: StreamParser,
  apply: (src: string, ev: { op: { raw: string } }, cache: DocCache) => applyStream(src, ev.op.raw, cache),
  applyFile,
  keyed: true,
  markupOf: (source: string, k: unknown) => new HtmlDoc(source).byKey(k)?.outerHTML?.slice(0, 600) || '',
  // undo and put-back as Turbo Streams: the keyed difference between two versions
  diff: (a: string, b: string) => {
    const d = diffDocs(new HtmlDoc(a), new HtmlDoc(b))
    if (!d) return null
    return d.map(p => ({ p: 'stream', html: p.p === 'attr' ? (p.value == null ? `<turbo-stream action="remove_attribute" ${at(p.k)} attribute="${esc(p.name)}"></turbo-stream>` : `<turbo-stream action="set_attribute" ${at(p.k)} attribute="${esc(p.name)}" value="${esc(p.value)}"></turbo-stream>`)
      : p.p === 'text' ? stream('update', p.k, esc(p.text)) : stream('replace', p.k, p.html) }))
  },
  frame: { scripts: ['vendor/hotwire.js'], runtime: 'targets/hotwire-frame.js', srcAttr: 'data-k' },
  page: 'targets/hotwire.js',
  approve: (source: string) => [{ name: 'app.html', text: standalone({ title: 'App', body: stripKeys(source), scripts: ['vendor/hotwire.js'], boot: BOOT }) }],
  prepare: (source: string) => new HtmlDoc(source).html(),
}
