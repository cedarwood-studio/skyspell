// Target: Plain HTML. One HTML document (styles, markup, one script) with no framework. State is plain data in one
// small store (public/plain-store.js, written for this: about 50 lines): store({...}, render) returns the data as an
// object that calls render() after any change, and in Skyspell's frame its fields keep their live values across
// edits. Chosen over a library (Reef, VanJS, petite-vue) because it is the smallest thing that keeps state across a
// re-run of the whole document, and it leaves the model writing ordinary HTML and JavaScript. Edited by
// search-and-replace blocks, like the React target; each version is shown whole and its script run again.
import { EditParser, applyEdit } from '../../public/code-edits.js'
import { NETWORK_HTML } from './network.ts'
import { standalone } from './standalone.ts'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const STORE = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public', 'plain-store.js'), 'utf8')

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
<script>
// The app's state: plain data. Change it like any object; render() runs after every change.
const state = store({}, render)

// Shows the state on the page. Runs once at the start and after every change to state.
function render() {
}
</script>
`

const SYSTEM = `You write and edit one HTML document while its owner watches it run. The document is the whole app: plain HTML, CSS and JavaScript, no framework, filling the browser window, inside a sandboxed frame that can reach the internet over https (it has no other files of its own). Every answer is applied at once and shown.

The document:
- It is the inside of the page's root element: one <style> element first, then the markup, then one <script> element at the end with the app's code. The app owns the whole window: html, body and #root are styled in the <style>.
- State lives in one store: const state = store({ count: 0, items: [] }, render). It returns the data as an ordinary object; change it directly (state.count++, state.items.push(x), state.items = state.items.filter(...)), and render() runs once after any change. render() also runs once at the start. Keep everything the user enters or plays in the store, as plain data (strings, numbers, booleans, arrays, objects).
- render() shows the state on the page: set textContent, classes and attributes, and the innerHTML of the parts built from lists (use esc(text) for any text that goes into markup). Do not re-create an input the user may be typing in.
- Events: onclick="add()" and similar attributes calling functions declared with function in the script, or addEventListener in the script. Forms: onsubmit="add(event)" with event.preventDefault().
- The app is in use while you edit it: each new version of the document runs its script again, and the store keeps the live values of fields it already had (a field whose starting value you change starts over with the new value). Timers and window listeners from the last version are stopped first.
- Make things really work: a request for something interactive gets real state, events and logic, not a picture of it.
- No alert, confirm or prompt (they are blocked): show messages in the page.
${NETWORK_HTML}

Answer with edit blocks only. No prose, no explanations, no code fences around the blocks.
- To change the document, one or more blocks:
<<<<<<< SEARCH
lines copied exactly from the current document
=======
the lines that replace them
>>>>>>> REPLACE
  SEARCH must match the current document exactly, including indentation, and match only one place: add a neighbouring line when needed. Keep each block small; several small blocks beat one large one. Blocks are applied in order, each to the result of the one before.
- To write the whole document, when the request starts over or builds something new, or when most of it changes:
<<<<<<< FILE
the complete document
>>>>>>> FILE
- If the request cannot be done in this document, one line: NONE: <short reason>

Rules:
- Do what was asked and keep everything else as it is.
- "this", "that", "here" mean the pointed elements, given with their line in the document.
- "Scratch everything", "start over", or "make a <new thing>" with nothing worth keeping: write the whole document.`

export default {
  name: 'plain',
  label: 'Plain HTML',
  file: 'index.html',
  starter: STARTER,
  system: SYSTEM,
  Parser: EditParser,
  apply: (src: string, ev: { edit: { search: string, replace: string } }) => applyEdit(src, ev.edit),
  frame: { scripts: ['plain-store.js'], runtime: 'targets/plain-frame.js', srcAttr: 'data-src' },
  page: 'targets/plain.js',
  // the app as one HTML file that runs on its own: the store first, then the document as written
  approve: (source: string) => [{ name: 'app.html', text: standalone({ title: 'App', body: `<script>\n${STORE}</script>\n${source}` }) }],
}
