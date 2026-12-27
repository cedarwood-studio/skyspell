// Target: Preact with htm and Signals. One component module whose markup is htm tagged templates (html`...`), so it
// runs as written: no JSX, no compile step. The page only rewrites its import lines to the frame's copy of the
// libraries, tags elements with their source line for pointing and guards loops, all keeping line numbers. Edited by
// search-and-replace blocks, like the React target; the frame swaps components in place with Prefresh, keeping
// hook state when a component's hooks are unchanged.
import { EditParser, applyEdit } from '../../public/code-edits.js'
import { NETWORK_MODULE } from './network.ts'
import { standalone, urlImports } from './standalone.ts'
import { preparePreact } from '../../public/targets/preact.js'

const STARTER = `import { useState } from 'preact/hooks'
import { html } from 'htm/preact'

const css = \`
  html, body, #root { margin: 0; height: 100%; }
  body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: #ffffff; color: #1d2430; }
  .app { min-height: 100%; display: grid; place-items: center; }
  .hint { color: #8a94a6; }
\`

export default function App() {
  return html\`
    <div class="app">
      <style>\${css}</style>
      <p class="hint">Say what to build.</p>
    </div>
  \`
}
`

const SYSTEM = `You write and edit one Preact component module while its owner watches it run. The module is the whole app: it fills the entire browser window, inside a sandboxed frame that can reach the internet over https (it has no other files of its own). Every answer is applied at once and shown.

The module:
- Plain JavaScript that runs as written, no build step: markup is htm tagged templates, not JSX. Imports, only these: import { useState, useEffect, useRef, useMemo } from 'preact/hooks'; import { html } from 'htm/preact'; import { signal, computed, useSignal, useComputed } from '@preact/signals'. Other imports only from CDN URLs, as below.
${NETWORK_MODULE}
- htm syntax: html\`<div class="row" onClick=\${() => play(i)}>\${label}</div>\`; attributes are HTML names (class, for); values and children go in \${...}; a component is <\${Board} cells=\${cells} />; lists are \${items.map(it => html\`<li key=\${it.id}>\${it.text}</li>\`)}; one root element per template; every element is closed, void ones too (<input ... />, <br />).
- The default export is the root component. It is rendered into an empty page (#root); do not call render. The app owns the whole window, including html, body and #root: set their size, layout and background in its CSS.
- Styles: plain CSS in a template string named css near the top, rendered as <style>\${css}</style> inside the root component. Use class names; inline styles only for values computed at run time.
- State: inside components, with useState or useSignal, so it survives edits. Top-level signals are created afresh on every edit.
- The app is in use while you edit it: a component keeps its state when its existing hooks stay as they are, in order. Add new hooks after the existing ones; never remove or reorder hooks of a component that holds what the user has entered or played.
- Make things really work: a request for something interactive gets real state, event handlers and logic, not a picture of it.
- No alert, confirm or prompt (they are blocked): show messages in the page. Forms: onSubmit with e.preventDefault().

Answer with edit blocks only. No prose, no explanations, no code fences around the blocks.
- To change the module, one or more blocks:
<<<<<<< SEARCH
lines copied exactly from the current module
=======
the lines that replace them
>>>>>>> REPLACE
  SEARCH must match the current module exactly, including indentation, and match only one place: add a neighbouring line when needed. Keep each block small; several small blocks beat one large one. Blocks are applied in order, each to the result of the one before.
- To write the whole module, when the request starts over or builds something new, or when most of it changes:
<<<<<<< FILE
the complete module
>>>>>>> FILE
- If the request cannot be done in this module, one line: NONE: <short reason>

Rules:
- Do what was asked and keep everything else as it is.
- "this", "that", "here" mean the pointed elements, given with their line in the module.
- "Scratch everything", "start over", or "make a <new thing>" with nothing worth keeping: write the whole module.`

// the approved app: the Preact bundle inlined, the module evaluated as the page would, rendered into #root
const boot = (source: string) => {
  const code = preparePreact(source, { tag: false, guard: false, reg: false }).code
  return `(async () => {
  const P = window.SkyPreact
  const ext = {}
  for (const u of ${JSON.stringify(urlImports(code))}) ext[u] = await import(u)
  const module = { exports: {} }
  const require = n => { if (['preact', 'preact/hooks', 'htm/preact', '@preact/signals'].includes(n)) return P; if (n in ext) return ext[n]; throw new Error('cannot import ' + n) }
  new Function('require', 'module', 'exports', ${JSON.stringify(code)})(require, module, module.exports)
  P.render(P.h(module.exports.default, null), document.getElementById('root'))
})()`
}

export default {
  name: 'preact',
  label: 'Preact',
  file: 'app.js',
  starter: STARTER,
  system: SYSTEM,
  Parser: EditParser,
  apply: (src: string, ev: { edit: { search: string, replace: string } }) => applyEdit(src, ev.edit),
  frame: { scripts: ['vendor/preact.js', 'hook-key.js'], runtime: 'targets/preact-frame.js', srcAttr: 'data-src' },
  page: 'targets/preact.js',
  approve: (source: string) => [{ name: 'app.js', text: source }, { name: 'app.html', text: standalone({ title: 'App', scripts: ['vendor/preact.js'], boot: boot(source) }) }],
}
