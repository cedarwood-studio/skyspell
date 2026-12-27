// A Stimulus controller added to a Hotwire document that has no elements (an empty document, or only text or a
// comment, as a whole-file answer can leave it): the controller action used to read the last element's key to place
// the new one after it, and threw when there was none. It now appends the controller to the root, which the frame's
// stream renderer finds by its id (public/targets/hotwire-frame.js).
import test from 'node:test'
import assert from 'node:assert/strict'
import { parseHTML } from 'linkedom'
import { applyStream } from '../src/targets/hotwire.ts'

const controller = name => `<turbo-stream action="controller" name="${name}"><template>class extends Controller { connect() { this.element.textContent = '${name}' } }</template></turbo-stream>`
// the frame's side, as far as it checks a stream: every element a stream names must exist in the root
const names = (html, rootHtml) => {
  const { document } = parseHTML(`<!doctype html><html><body><div id="root">${rootHtml}</div></body></html>`)
  const t = document.createElement('template')
  t.innerHTML = html
  return [...t.content.querySelectorAll('turbo-stream')].map(s => {
    const sel = s.getAttribute('targets'), id = s.getAttribute('target')
    return sel ? !!document.getElementById('root').querySelector(sel) : id ? !!document.getElementById(id) : false
  })
}

for (const src of ['', '   \n', '<!-- nothing yet -->', 'just some words']) {
  test(`a controller added to a document with no elements (${JSON.stringify(src)}) is appended to the root`, () => {
    const r = applyStream(src, controller('board'))
    assert.equal(r.ok, true)
    assert.match(r.source, /<script[^>]*type="text\/x-controller"[^>]*data-name="board"[^>]*>\s*class extends Controller/)
    assert.match(r.patch.html, /^<turbo-stream action="append" target="root"><template><script [^>]*data-name="board"/)
    assert.deepEqual(names(r.patch.html, src), [true], 'the frame finds what the stream names')
    // a second controller goes after the first, by its key, as in any other document
    const r2 = applyStream(r.source, controller('clock'))
    assert.equal(r2.ok, true)
    assert.match(r2.patch.html, /^<turbo-stream action="after" targets="\[data-k='\d+'\]">/)
    assert.deepEqual(names(r2.patch.html, r.source), [true])
  })
}

test('a controller added to a document that has elements still goes after the last one', () => {
  const r = applyStream('<style></style>\n<div class="app"></div>', controller('board'))
  assert.equal(r.ok, true)
  assert.match(r.patch.html, /^<turbo-stream action="after" targets="\[data-k='2'\]">/)
})
