// Target: attribute HTML. One HTML document whose behavior lives in attributes (Alpine.js 3). The edit model answers
// with small patches, one JSON object per line (set a CSS rule, set an attribute, set text, replace, insert, remove),
// each applied here to the server's copy of the document as it streams in and sent to the frame as a DOM patch. The
// frame applies it to the live page in place, re-initialising only what changed, so component state (x-data) survives; when a component's
// x-data changes, its methods and new fields come from the new code and its existing fields keep their live values.
import { NETWORK_HTML } from './network.ts'
import { JsonOpParser } from './op-parsers.ts'
import type { JsonOp } from './op-parsers.ts'
import { HtmlDoc, setRule, stripKeys, diffDocs } from './html-doc.ts'
import type { Applied, DocCache, DocPatch, DomElement, DomNode } from './html-doc.ts'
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

const SYSTEM = `You write and edit one HTML document while its owner watches it run. The document is the whole app: an Alpine.js 3 app that fills the browser window, inside a sandboxed frame that can reach the internet over https (it has no other files of its own). Every edit is applied at once and shown.

The document:
- It is the inside of the page's root element: one <style> element first, then the markup. The app owns the whole window: html, body and #root are styled in the <style>.
- Behavior lives in attributes. A component's state and methods are an object literal in x-data on its outer element, for example x-data="{ count: 0, add() { this.count++ } }". Use x-text, x-html, x-show, x-if and x-for (on a <template>), x-model, :class, :style, :disabled, @click, @input, @submit.prevent, @keydown.enter, x-init, x-effect. Getters work in x-data: get left() { return this.items.filter(i => !i.done).length }.
- Inside <svg>, <template> does not work (it is not an HTML template there), so neither does x-for or x-if. For a chart or any shapes drawn from data: put x-html on a <g> with a method that returns the shapes as an SVG string (<g x-html="bars()"></g>), or bind one element's attributes (<polyline :points="points()">, <path :d="line()">), or draw it with HTML elements (div bars with x-for outside any svg). Build an SVG string with backticks and single-quoted attributes: bars() { return this.vals.map((v, i) => \`<rect x='\${i * 40}' height='\${v}'></rect>\`).join('') }.
- Alpine is loaded and started. No inline <script> elements: behavior goes in attributes.
${NETWORK_HTML}
- Inside attribute values, write JavaScript strings with single quotes ('X'), never double quotes.
- Make things really work: a request for something interactive gets real state and logic, not a picture of it.
- No alert, confirm or prompt: show messages in the page.
- Every element carries data-k="N", its key. Use keys to name elements in edits. In markup you write, keep the data-k of elements you keep; new elements need none.

Answer with edits only, one JSON object per line, nothing else (no prose, no code fences). Each line is strict JSON: inside a string value, write every double quote as \" (so markup reads "html":"<div class=\"banner\">...</div>").
{"op":"css","sel":".cell","set":"background: #2563eb; color: #fff"}   sets these properties on the CSS rule with exactly this selector (it is created if missing); "set": null removes the rule
{"op":"attr","k":12,"name":"class","value":"cell big"}   sets an attribute; "value": null removes it
{"op":"text","k":12,"text":"New words"}   the element's own text
{"op":"replace","k":12,"html":"<div ...>...</div>"}   the element and everything in it
{"op":"insert","k":12,"pos":"before","html":"<p>...</p>"}   pos: before, after, start (inside, first) or end (inside, last)
{"op":"remove","k":12}
To write the whole document, when the request starts over or builds something new, or when most of it changes:
<<<<<<< FILE
the complete document
>>>>>>> FILE
If the request cannot be done in this document, one line: NONE: <short reason>

Rules:
- Do what was asked and keep everything else as it is. Use the fewest, smallest edits: a look change is usually one css edit on a selector the <style> already has, or a class.
- A behavior change usually sets x-data (the whole new object) and the attributes that use it; the live values of fields you keep are kept.
- "this", "that", "here" mean the pointed elements, given with their keys.
- "Scratch everything", "start over", or "make a <new thing>" with nothing worth keeping: write the whole document.`

// A <template> inside <svg> is not an HTML template (it has no .content), so Alpine's x-for and x-if on it throw
// ("e.content is undefined" in Firefox). Found before rendering, it goes straight to the repair with this hint.
export const SVG_TEMPLATE_HINT = 'Inside <svg>, <template> is not an HTML template, so x-for and x-if there cannot work. Remove every <template> inside <svg>; draw the repeated shapes with x-html on a <g> (a method returning the shapes as an SVG string), or one element with bound attributes (<polyline :points="...">, <path :d="...">), or HTML elements outside the svg.'
export function svgTemplate(source: unknown) {
  for (const m of String(source).matchAll(/<svg\b[\s\S]*?(?:<\/svg>|$)/gi)) if (/<template\b/i.test(m[0])) return true
  return false
}
export function lint(source: unknown) {
  return svgTemplate(source) ? { kind: 'check', message: 'a <template> (x-for or x-if) is inside an <svg>, where Alpine cannot use it' } : null
}
export function repairHint(error: unknown, source: string) {
  // the error as Firefox and Chromium word it, from a document with an svg (the template may come from x-html)
  const named = /\.content is undefined|reading 'children'/.test(String(error)) && /<svg\b/i.test(source)
  return svgTemplate(source) || named ? SVG_TEMPLATE_HINT : null
}

// the server's parsed copy, kept between edits of one session
function docFor(src: string, cache: DocCache) {
  if (cache.doc && cache.src === src) return cache.doc
  cache.doc = new HtmlDoc(src); cache.src = cache.doc.html()
  return cache.doc
}
// What a patch tells the frame to do: a keyed patch (html-doc.ts), an insert or a removal by key, or a whole new document
export type AlpinePatch = DocPatch | { p: 'insert', k: string | null, pos: string, html: string } | { p: 'remove', k: string | null } | { p: 'doc' }
const POS: Record<string, string | undefined> = { before: 'beforebegin', after: 'afterend', start: 'afterbegin', end: 'beforeend', beforebegin: 'beforebegin', afterend: 'afterend', afterbegin: 'afterbegin', beforeend: 'beforeend' }
const ATTR_NAME = /^[@:a-zA-Z_][\w:.@-]*$/

// One patch on the document. Returns {ok, source, patch} (patch: what the frame does) or {ok:false, why}.
export function applyOp(src: string, op: JsonOp, cache: DocCache = {}): Applied<AlpinePatch> {
  const doc = docFor(src, cache)
  const done = (patch: AlpinePatch): Applied<AlpinePatch> => { const source = doc.html(); cache.src = source; return { ok: true, source, patch, how: op.op } }
  const fail = (why: string): Applied<AlpinePatch> => ({ ok: false, why })
  if (!op || typeof op !== 'object') return fail('malformed edit')
  if (op.op === 'css') {
    if (typeof op.sel !== 'string' || !op.sel.trim()) return fail('css needs sel')
    const style = doc.style()
    const r = setRule(style.textContent, op.sel, op.set == null ? null : String(op.set))
    if (r.empty) return fail('css set has no properties')
    if (op.set == null && !r.found) return fail(`no CSS rule ${op.sel}`)
    style.textContent = r.css
    return done({ p: 'text', k: style.getAttribute('data-k'), text: r.css })
  }
  const el = doc.byKey(op.k)
  if (!el) return fail(`no element with data-k ${op.k}`)
  const k = el.getAttribute('data-k')
  // a change inside a <template> (an x-for row, an x-if block) is shown by replacing the whole template
  // (or by replacing the template itself when the change is to the template or its content)
  // (pos is read as a key of POS whatever the model sent, which TypeScript allows only for a string: one that is not a
  // position word, or not a string, finds nothing)
  const inside = op.op === 'attr' || op.op === 'text' || (op.op === 'insert' && (POS[op.pos as string] === 'afterbegin' || POS[op.pos as string] === 'beforeend'))
  const tpl = (el.parentElement && doc.template(el.parentElement)) || (el.localName === 'template' && inside ? el : null)
  // (the casts: viaTemplate is called only once tpl is known to be set)
  const viaTemplate = () => done({ p: 'replace', k: (tpl as DomElement).getAttribute('data-k'), html: (tpl as DomElement).outerHTML })
  switch (op.op) {
    case 'attr': {
      const name = String(op.name || '')
      if (!ATTR_NAME.test(name) || name === 'data-k') return fail(`attribute ${name} refused`)
      if (op.value == null) el.removeAttribute(name); else el.setAttribute(name, String(op.value))
      if (tpl) return viaTemplate()
      return done({ p: 'attr', k, name, value: op.value == null ? null : String(op.value) })
    }
    case 'text': {
      if (typeof op.text !== 'string') return fail('text needs text')
      if (!el.children.length) el.textContent = op.text
      else { const tn = [...el.childNodes].find(n => n.nodeType === 3 && n.textContent.trim()); if (tn) tn.textContent = op.text; else el.prepend(doc.document.createTextNode(op.text)) }
      if (tpl) return viaTemplate()
      return el.children.length ? done({ p: 'replace', k, html: el.outerHTML }) : done({ p: 'text', k, text: op.text })
    }
    case 'replace': {
      if (typeof op.html !== 'string' || !op.html.trim()) return fail('replace needs html')
      // the stylesheet may be replaced by a stylesheet (a restyle of everything), not by markup
      if (el.localName === 'style' && !/^\s*<style[\s>][\s\S]*<\/style>\s*$/i.test(op.html)) return fail('replace the stylesheet only with a <style> element; use css edits for single rules')
      const nodes = doc.fragment(op.html, el)
      el.replaceWith(...nodes)
      if (tpl && tpl !== el) return viaTemplate()
      return done({ p: 'replace', k, html: nodes.map(n => n.outerHTML ?? n.textContent).join('') })
    }
    case 'insert': {
      const pos = POS[op.pos as string]
      if (!pos) return fail(`unknown pos ${op.pos}`)
      if (typeof op.html !== 'string' || !op.html.trim()) return fail('insert needs html')
      const nodes = doc.fragment(op.html)
      if (pos === 'beforebegin') el.before(...nodes); else if (pos === 'afterend') el.after(...nodes); else if (pos === 'afterbegin') el.prepend(...nodes); else el.append(...nodes)
      if (tpl) return viaTemplate()
      return done({ p: 'insert', k, pos, html: nodes.map(n => n.outerHTML ?? n.textContent).join('') })
    }
    case 'remove': {
      if (el.localName === 'style') return fail('the stylesheet stays')
      const t = doc.template(el.parentElement || el)
      el.remove()
      if (t) return done({ p: 'replace', k: t.getAttribute('data-k'), html: t.outerHTML })
      return done({ p: 'remove', k })
    }
  }
  return fail(`unknown op ${String(op.op).slice(0, 20)}`)
}

// a whole document from the model: keys assigned; the frame replaces the document, component state carried by key
export function applyFile(text: string, cache: DocCache = {}) {
  const doc = new HtmlDoc(text)
  cache.doc = doc; cache.src = doc.html()
  return { source: cache.src, patch: { p: 'doc' } }
}

export default {
  name: 'alpine',
  label: 'Alpine',
  file: 'app.html',
  starter: new HtmlDoc(STARTER).html(),
  system: SYSTEM,
  Parser: JsonOpParser,
  apply: (src: string, ev: { op: JsonOp }, cache: DocCache) => applyOp(src, ev.op, cache),
  applyFile,
  keyed: true,
  markupOf: (source: string, k: unknown) => new HtmlDoc(source).byKey(k)?.outerHTML?.slice(0, 600) || '',
  diff: (a: string, b: string) => diffDocs(new HtmlDoc(a), new HtmlDoc(b)),
  frame: { scripts: ['vendor/alpine.js'], runtime: 'targets/alpine-frame.js', srcAttr: 'data-k' },
  page: 'targets/alpine.js',
  approve: (source: string) => [{ name: 'app.html', text: standalone({ title: 'App', body: stripKeys(source), scripts: ['vendor/alpine.js'], boot: 'Alpine.start()' }) }],
  prepare: (source: string) => new HtmlDoc(source).html(),
  lint,
  repairHint,
}
