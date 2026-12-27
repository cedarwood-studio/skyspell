// The server's copy of an HTML document, for the targets whose edits are patches to a live page (Alpine, Hotwire).
// The document is the inside of the app's root element: a <style> element and the markup. Every element carries a
// key (data-k="12"), stable across edits, so an edit can name an element in a few characters and pointing maps
// straight back to the source. New elements get fresh keys here; the page receives markup with its keys assigned, so
// the live page and this copy name the same elements. Elements inside a <template> are walked as ordinary children.
import { parseHTML } from 'linkedom'

// The parts of a linkedom node that this file and the patch targets use. linkedom's own types are written against the
// DOM library, which src/ does not load, so its document comes in untyped; these say what is read and called on it.
export interface DomNode {
  nodeType: number, localName: string, outerHTML?: string,
  // (null sets no text, as in the DOM)
  get textContent(): string, set textContent(text: string | null),
}
export interface DomElement extends DomNode {
  id: string, innerHTML: string, outerHTML: string, parentElement: DomElement | null,
  children: Iterable<DomElement> & { length: number }, childNodes: Iterable<DomNode>, attributes: Iterable<{ name: string }>,
  getAttribute(name: string): string | null, hasAttribute(name: string): boolean, removeAttribute(name: string): void,
  // (a value that is not a string is written as its string, as the DOM does)
  setAttribute(name: string, value: string | null): void,
  contains(node: DomNode): boolean, querySelectorAll(selector: string): Iterable<DomElement>,
  append(...nodes: DomNode[]): void, prepend(...nodes: DomNode[]): void, before(...nodes: DomNode[]): void, after(...nodes: DomNode[]): void,
  replaceWith(...nodes: DomNode[]): void, replaceChildren(...nodes: DomNode[]): void, remove(): void,
}
export interface DomDocument {
  createElement(name: string): DomElement, createTextNode(text: string): DomNode, getElementById(id: string): DomElement | null,
}

export const K = 'data-k'
// what one edit comes to: the new source and the patch for the frame (how: the edit's own name for what it did), or
// why it could not apply
export type Applied<P> = { ok: true, source: string, patch: P, how: string | null } | { ok: false, why: string }
// a target's parsed copy of the document, kept between the edits of one session, and the source it was made from
export type DocCache = { doc?: HtmlDoc, src?: string }
const elementsOf = function* (node: DomElement): Generator<DomElement> { for (const c of node.children || []) { yield c; yield* elementsOf(c) } }

export class HtmlDoc {

  declare document: DomDocument; declare max: number; declare root: DomElement
  constructor(html: unknown) {
    const { document } = parseHTML(`<!doctype html><html><head></head><body><div id="root"></div></body></html>`)
    this.document = document
    this.root = document.getElementById('root')
    this.root.innerHTML = String(html ?? '')
    this.max = 0
    this.keyAll(this.root)
  }
  html() { return this.root.innerHTML }
  *all(node = this.root) { yield* elementsOf(node) }
  byKey(k: unknown) { const s = String(k ?? '').trim(); if (!/^\d+$/.test(s)) return null; for (const el of this.all()) if (el.getAttribute(K) === s) return el; return null }
  // keys for every element of a subtree: a key already used elsewhere (or not a number) is replaced
  keyAll(node: DomElement, inUse: Set<string | null> | null = null) {
    const seen = inUse || new Set<string | null>()
    if (!inUse) for (const el of this.all()) { const k = el.getAttribute(K); if (/^\d+$/.test(k || '') && !node.contains?.(el)) seen.add(k) }
    // (the casts: filter(Boolean) has dropped the null, and a key that matched /^\d+$/ is a string; TypeScript sees neither)
    for (const el of [node === this.root ? null : node, ...elementsOf(node)].filter(Boolean) as DomElement[]) {
      const k = el.getAttribute(K)
      if (/^\d+$/.test(k || '') && !seen.has(k)) { seen.add(k); this.max = Math.max(this.max, +(k as string)); continue }
      el.setAttribute(K, String(++this.max))
      seen.add(String(this.max))
    }
  }
  // a fragment of markup as nodes of this document, with fresh keys where the model gave none or reused one
  fragment(html: unknown, replacing: DomElement | null = null) {
    const t = this.document.createElement('template')
    t.innerHTML = String(html ?? '')
    const used = new Set<string | null>()
    for (const el of this.all()) { if (replacing && (el === replacing || replacing.contains(el))) continue; const k = el.getAttribute(K); if (k) used.add(k) }
    // one element replacing one element is the same element, changed: it keeps the key (and the page keeps its state)
    const tops = [...t.children]
    if (replacing && tops.length === 1 && !tops[0].hasAttribute(K) && tops[0].localName === replacing.localName) tops[0].setAttribute(K, replacing.getAttribute(K))
    for (const el of elementsOf(t)) {
      const k = el.getAttribute(K)
      // (a key that matched /^\d+$/ is a string)
      if (/^\d+$/.test(k || '') && !used.has(k)) { used.add(k); this.max = Math.max(this.max, +(k as string)) }
      else { el.setAttribute(K, String(++this.max)); used.add(String(this.max)) }
    }
    return [...t.childNodes]
  }
  // the outermost <template> an element sits in: a change inside a template is shown by replacing that template
  template(el: DomElement | null) { let t = null; for (let a = el; a && a !== this.root; a = a.parentElement) if (a.localName === 'template') t = a; return t }
  style() {
    let s = [...this.root.children].find(e => e.localName === 'style')
    if (!s) { s = this.document.createElement('style'); this.root.prepend(s); this.keyAll(s) }
    return s
  }
}

// ---------- CSS: set declarations on one rule of the stylesheet, by its selector ----------
// Top-level rules are found by their selector text (white space ignored); nested blocks (@media, @keyframes) are kept
// as they are. Setting a property replaces it in the rule; null removes the rule.
export function splitRules(css: string) {
  const out: { sel?: string, body?: string, raw: string }[] = []
  let i = 0
  const n = css.length
  while (i < n) {
    while (i < n && /\s/.test(css[i])) i++
    if (i >= n) break
    if (css.startsWith('/*', i)) { const j = css.indexOf('*/', i + 2); const e = j < 0 ? n : j + 2; out.push({ raw: css.slice(i, e) }); i = e; continue }
    const open = css.indexOf('{', i)
    if (open < 0) { out.push({ raw: css.slice(i).trim() }); break }
    let depth = 1, j = open + 1
    while (j < n && depth) { if (css[j] === '{') depth++; else if (css[j] === '}') depth--; j++ }
    const sel = css.slice(i, open).trim()
    out.push({ sel, body: css.slice(open + 1, j - 1), raw: css.slice(i, j) })
    i = j
  }
  return out
}
const normSel = (s: unknown) => String(s).replace(/\s+/g, ' ').replace(/\s*([,>+~])\s*/g, '$1').trim()
export function parseDecls(text: unknown) {
  const out: [string, string][] = []
  for (const part of String(text || '').split(/;(?![^(]*\))/)) {
    const m = /^\s*([-\w]+)\s*:\s*([\s\S]+?)\s*$/.exec(part)
    if (m) out.push([m[1].toLowerCase(), m[2]])
  }
  return out
}
export function setRule(css: string, selector: string, decls: string | null) {
  const rules = splitRules(String(css || ''))
  const want = normSel(selector)
  const at = rules.findIndex(r => r.sel != null && !r.sel.startsWith('@') && normSel(r.sel) === want)
  const indent = '  '
  const render = (sel: string | undefined, pairs: [string, string][]) => `${sel} { ${pairs.map(([p, v]) => `${p}: ${v};`).join(' ')} }`
  if (decls == null) { if (at >= 0) rules.splice(at, 1); return { css: rules.map(r => r.raw).join('\n' + indent), found: at >= 0 } }
  const add = parseDecls(decls)
  if (!add.length) return { css, found: at >= 0, empty: true }
  if (at >= 0) {
    const have = parseDecls(rules[at].body)
    for (const [p, v] of add) { const i = have.findIndex(x => x[0] === p); if (i >= 0) have[i] = [p, v]; else have.push([p, v]) }
    rules[at].raw = render(rules[at].sel, have)
  } else rules.push({ raw: render(selector.trim().replace(/\s+/g, ' '), add) })
  return { css: '\n' + indent + rules.map(r => r.raw).join('\n' + indent) + '\n', found: at >= 0 }
}

// A patch to the live page by key (the frame applies it), as diffDocs makes them
export type DocPatch = { p: 'attr', k: string | null, name: string, value: string | null } | { p: 'replace', k: string | null, html: string } | { p: 'text', k: string | null, text: string }

// The patches that turn one version of a document into another, by key: an attribute, the text of a leaf, or a
// whole element whose children changed shape. null when the top level itself changed shape (the page then replaces
// the whole document). Used for undo and for putting a version back, so those are as small as the edit they undo.
export function diffDocs(a: HtmlDoc, b: HtmlDoc) {
  const out: DocPatch[] = []
  const sig = (n: DomNode) => n.nodeType === 1 || (n.nodeType === 3 && n.textContent.trim())
  const kids = (n: DomElement) => [...n.childNodes].filter(sig)
  const sameShape = (x: DomElement, y: DomElement) => {
    const xs = kids(x), ys = kids(y)
    if (xs.length !== ys.length) return false
    // (kids keeps elements and text only, so two nodes of the same type that is not text are both elements)
    return xs.every((c, i) => { const d = ys[i]; if (c.nodeType !== d.nodeType) return false; return c.nodeType === 3 ? c.textContent.trim() === d.textContent.trim() : c.localName === d.localName && (c as DomElement).getAttribute(K) === (d as DomElement).getAttribute(K) })
  }
  const attrs = (o: DomElement, n: DomElement, k: string | null) => {
    const names = new Set([...o.attributes].map(x => x.name).concat([...n.attributes].map(x => x.name)))
    for (const name of names) { if (name === K) continue; const v = n.getAttribute(name); if (o.getAttribute(name) !== v) out.push({ p: 'attr', k, name, value: v }) }
  }
  const el = (o: DomElement, n: DomElement): unknown => {
    const k = o.getAttribute(K)
    if (o.localName !== n.localName || k !== n.getAttribute(K)) return out.push({ p: 'replace', k, html: n.outerHTML })
    if (o.outerHTML === n.outerHTML) return
    if (o.localName === 'template') return out.push({ p: 'replace', k, html: n.outerHTML })
    if (o.localName === 'style' || o.localName === 'script') { attrs(o, n, k); if (o.textContent !== n.textContent) out.push({ p: 'text', k, text: n.textContent }); return }
    if (!sameShape(o, n)) {
      if (!o.children.length && !n.children.length) { attrs(o, n, k); out.push({ p: 'text', k, text: n.textContent }); return }
      return out.push({ p: 'replace', k, html: n.outerHTML })
    }
    attrs(o, n, k)
    const oc = [...o.children], nc = [...n.children]
    oc.forEach((c, i) => el(c, nc[i]))
  }
  if (!sameShape(a.root, b.root)) return null
  const oc = [...a.root.children], nc = [...b.root.children]
  oc.forEach((c, i) => el(c, nc[i]))
  return out
}

// The document as an approved app keeps no keys.
export const stripKeys = (html: unknown) => String(html).replace(/\s+data-k="\d+"/g, '')
