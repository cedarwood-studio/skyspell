// The targets' edit formats and how each edit is applied: no browser, no network.
import test from 'node:test'
import assert from 'node:assert/strict'
import { HtmlDoc, setRule, splitRules, diffDocs, stripKeys } from '../src/targets/html-doc.ts'
import { JsonOpParser, StreamParser } from '../src/targets/op-parsers.ts'
import alpine, { applyOp, svgTemplate, SVG_TEMPLATE_HINT } from '../src/targets/alpine.ts'
import hotwire, { applyStream, readStream } from '../src/targets/hotwire.ts'
import preact from '../src/targets/preact.ts'
import react from '../src/targets/react.ts'
import plain from '../src/targets/plain.ts'
import { preparePlain } from '../public/targets/plain.js'
import { rewriteModule, tagTemplates, preparePreact } from '../public/targets/preact.js'
import { guardAttrs } from '../public/targets/alpine.js'
import { guardControllers } from '../public/targets/hotwire.js'
import { TargetSession, Stubs, hashOf } from '../src/pipeline/edit-session.ts'
import { loadConfig } from '../src/server/server.ts'
import fs from 'node:fs'
import vm from 'node:vm'
import { compile as compileReact } from '../public/targets/react.js'

const chunked = (P, text, size) => { const ev = []; const p = new P(e => ev.push(e)); for (let i = 0; i < text.length; i += size) p.feed(text.slice(i, i + size)); return { ev, end: p.end() } }

test('keyed document: every element gets a unique key, kept across edits; fragments reuse free keys only', () => {
  const d = new HtmlDoc('<style>.a{}</style><div><p>a</p><template x-for="i in n"><li>x</li></template></div>')
  const keys = [...d.all()].map(e => e.getAttribute('data-k'))
  assert.deepEqual(keys, ['1', '2', '3', '4', '5'])
  assert.equal(d.byKey(5).localName, 'li', 'elements inside a template are walked')
  assert.equal(d.template(d.byKey(5)).getAttribute('data-k'), '4')
  const again = new HtmlDoc(d.html())
  assert.equal(again.html(), d.html(), 'keys are stable when the document is read again')
  const [p] = d.fragment('<p data-k="3">dup</p>')
  assert.equal(p.getAttribute('data-k'), '6', 'a key used elsewhere is replaced')
  const [q] = d.fragment('<p data-k="3">same</p>', d.byKey(3))
  assert.equal(q.getAttribute('data-k'), '3', 'the replaced element\'s own key is kept')
  assert.equal(stripKeys(d.html()).includes('data-k'), false)
})

test('css rules: set properties on a rule by selector, create it, remove it; nested blocks kept', () => {
  const css = '\n  body { margin: 0; color: #111; }\n  @media (max-width: 400px) { .a { color: red } }\n  .cell { background: #fff; }\n'
  assert.equal(splitRules(css).length, 3)
  let r = setRule(css, '.cell', 'background: #2563eb; color: white')
  assert.match(r.css, /\.cell \{ background: #2563eb; color: white; \}/); assert.equal(r.found, true)
  assert.match(r.css, /@media \(max-width: 400px\) \{ \.a \{ color: red \} \}/)
  r = setRule(r.css, 'body', 'background: url(data:image/png;base64,AAA=)')
  assert.match(r.css, /body \{ margin: 0; color: #111; background: url\(data:image\/png;base64,AAA=\); \}/, 'a semicolon inside url() is not a separator')
  r = setRule(r.css, '.new >  .x', 'gap: 4px'); assert.equal(r.found, false); assert.match(r.css, /\.new > \.x \{ gap: 4px; \}/)
  r = setRule(r.css, '.new>.x', null); assert.doesNotMatch(r.css, /gap: 4px/)
  assert.equal(setRule(css, '.cell', '  ').empty, true)
})

test('keyed difference: attribute, text and replace patches; null when the top level changes shape', () => {
  const a = new HtmlDoc('<style>.a{}</style><div class="x"><p>one</p><ul><li>a</li></ul></div>')
  const b = new HtmlDoc(a.html().replace('class="x"', 'class="y"').replace('<p data-k="3">one</p>', '<p data-k="3">two</p>').replace('<li data-k="5">a</li>', '<li data-k="5">a</li><li data-k="9">b</li>').replace('.a{}', '.a{color:red}'))
  const d = diffDocs(a, b)
  assert.deepEqual(d.map(p => `${p.p} ${p.k}`), ['text 1', 'attr 2', 'text 3', 'replace 4'])
  assert.equal(diffDocs(a, new HtmlDoc(a.html() + '<p>extra</p>')), null)
  assert.deepEqual(diffDocs(a, a), [])
})

test('Alpine: JSON-line edits parsed as they stream, in any chunking', () => {
  const text = '```json\n{"op":"css","sel":".a","set":"color: red"}\n{"op":"replace","k":3,\n "html":"<p>x</p>"}\nnoise\nNONE: no\n<<<<<<< FILE\n<p>a</p>\n>>>>>>> FILE\n'
  for (const size of [1, 4, 1000]) {
    const { ev, end } = chunked(JsonOpParser, text, size)
    assert.deepEqual(ev, [{ op: { op: 'css', sel: '.a', set: 'color: red' } }, { op: { op: 'replace', k: 3, html: '<p>x</p>' } }, { none: 'no' }, { file: '<p>a</p>\n' }])
    assert.equal(end.stray, 1); assert.equal(end.unfinished, false)
  }
})

test('Alpine: each edit applied to the server copy, with the patch the frame applies', () => {
  const c = {}
  const board = alpine.prepare('<style>.cell { background: #fff; }</style><div class="app" x-data="{ cells: [1, 2] }"><template x-for="c in cells"><button class="cell" x-text="c"></button></template><p class="status">Hi</p></div>')
  let r = applyOp(board, { op: 'css', sel: '.cell', set: 'background: blue' }, c)
  assert.equal(r.ok, true); assert.deepEqual([r.patch.p, r.patch.k], ['text', '1']); assert.match(r.source, /\.cell \{ background: blue; \}/)
  r = applyOp(r.source, { op: 'attr', k: 2, name: 'x-data', value: "{ cells: [], n: 0 }" }, c)
  assert.deepEqual(r.patch, { p: 'attr', k: '2', name: 'x-data', value: '{ cells: [], n: 0 }' })
  // an element inside an x-for template: the template is replaced as a whole
  r = applyOp(r.source, { op: 'attr', k: 4, name: '@click', value: 'n++' }, c)
  assert.equal(r.patch.p, 'replace'); assert.equal(r.patch.k, '3'); assert.match(r.patch.html, /^<template data-k="3"[^>]*>.*@click="n\+\+"/s)
  r = applyOp(r.source, { op: 'text', k: 5, text: 'Your turn' }, c)
  assert.deepEqual(r.patch, { p: 'text', k: '5', text: 'Your turn' })
  r = applyOp(r.source, { op: 'insert', k: 5, pos: 'after', html: '<button @click="n = 0">Reset</button>' }, c)
  assert.equal(r.patch.p, 'insert'); assert.equal(r.patch.pos, 'afterend'); assert.match(r.patch.html, /data-k="6"/)
  r = applyOp(r.source, { op: 'replace', k: 5, html: '<p class="status">Bye</p>' }, c)
  assert.match(r.patch.html, /^<p data-k="5" class="status">Bye<\/p>$/, 'one element replacing one of its kind keeps its key')
  r = applyOp(r.source, { op: 'replace', k: 5, html: '<h2 class="status">Bye</h2>' }, c)
  assert.match(r.patch.html, /^<h2 data-k="7" class="status">Bye<\/h2>$/, 'another kind of element is a new element')
  r = applyOp(r.source, { op: 'replace', k: 7, html: '<p class="status">Hi</p>' }, c)
  r = applyOp(r.source, { op: 'remove', k: 6 }, c)
  assert.deepEqual(r.patch, { p: 'remove', k: '6' }); assert.doesNotMatch(r.source, /Reset/)
  for (const [bad, why] of [[{ op: 'text', k: 99, text: 'x' }, /no element/], [{ op: 'attr', k: 2, name: 'data-k', value: '9' }, /refused/], [{ op: 'attr', k: 2, name: 'on click', value: 'x' }, /refused/], [{ op: 'insert', k: 2, pos: 'inside', html: 'x' }, /unknown pos/], [{ op: 'css', sel: '.nope', set: null }, /no CSS rule/], [{ op: 'exec' }, /unknown op|no element/]])
    assert.match(applyOp(r.source, bad, c).why, why)
  r = applyOp(r.source, { op: 'replace', k: 1, html: '<style>.cell { color: red; }</style>' }, c)
  assert.equal(r.ok, true); assert.match(r.patch.html, /^<style data-k="1">/, 'a stylesheet may replace the stylesheet')
  assert.match(applyOp(r.source, { op: 'replace', k: 1, html: '<p>no</p>' }, c).why, /only with a <style>/)
  const f = alpine.applyFile('<style></style><div><p>x</p></div>', c)
  assert.equal(f.patch.p, 'doc'); assert.match(f.source, /<p data-k="3">x<\/p>/)
})

test('Hotwire: Turbo Stream elements parsed as they stream, attribute values with ">" and self-closing ones', () => {
  const text = '<turbo-stream action="remove" k="3"></turbo-stream><turbo-stream action="set_attribute" k="4" attribute="data-action" value="click->game#play"/>\n<turbo-stream action="replace" k="5"><template>\n<div>\n</div>\n</template></turbo-stream>\nNONE: x\n'
  for (const size of [1, 5, 1000]) {
    const { ev } = chunked(StreamParser, text, size)
    assert.equal(ev.length, 4)
    assert.equal(readStream(ev[1].op.raw).value, 'click->game#play')
    assert.equal(readStream(ev[2].op.raw).html, '\n<div>\n</div>\n')
    assert.deepEqual(ev[3], { none: 'x' })
  }
})

test('Hotwire: each action applied to the server copy and normalized to name elements by key', () => {
  const c = {}
  const doc = hotwire.prepare('<style>.cell { background: #fff; }</style><div class="app" id="game"><button class="cell"></button><p class="status">Hi</p></div>')
  let r = applyStream(doc, '<turbo-stream action="css" selector=".cell" set="background: blue"></turbo-stream>', c)
  assert.match(r.patch.html, /^<turbo-stream action="update" targets="\[data-k='1'\]"><template>/); assert.match(r.source, /background: blue/)
  r = applyStream(r.source, '<turbo-stream action="set_attribute" target="game" attribute="data-controller" value="game"></turbo-stream>', c)
  assert.match(r.patch.html, /action="set_attribute" targets="\[data-k='2'\]" attribute="data-controller" value="game"/)
  r = applyStream(r.source, '<turbo-stream action="append" targets=".app"><template><button class="cell">X</button></template></turbo-stream>', c)
  assert.match(r.patch.html, /action="append" targets="\[data-k='2'\]"><template><button data-k="5" class="cell">X<\/button>/)
  r = applyStream(r.source, '<turbo-stream action="update" k="4" method="morph"><template>O to play</template></turbo-stream>', c)
  assert.match(r.patch.html, /method="morph"/); assert.match(r.source, />O to play</)
  // a controller: its source kept as written, "<" and all
  r = applyStream(r.source, '<turbo-stream action="controller" name="game"><template>class extends Controller { play() { for (let i = 0; i<board.length; i++) {} } }</template></turbo-stream>', c)
  assert.match(r.source, /<script data-k="6" type="text\/x-controller" data-name="game">\nclass extends Controller \{ play\(\) \{ for \(let i = 0; i<board\.length; i\+\+\) \{\} \} \}\n<\/script>/)
  r = applyStream(r.source, '<turbo-stream action="controller" name="game"><template>class extends Controller { connect() {} }</template></turbo-stream>', c)
  assert.match(r.patch.html, /action="replace" targets="\[data-k='6'\]"/); assert.equal((r.source.match(/x-controller/g) || []).length, 1)
  r = applyStream(r.source, '<turbo-stream action="remove" k="5"></turbo-stream>', c)
  assert.doesNotMatch(r.source, /data-k="5"/)
  for (const [bad, why] of [['<turbo-stream action="explode" k="2"></turbo-stream>', /unknown action/], ['<turbo-stream action="remove" k="99"></turbo-stream>', /no element/], ['<turbo-stream action="replace" k="2"></turbo-stream>', /needs a template/], ['<turbo-stream action="controller" name="Bad"><template>x</template></turbo-stream>', /lower case/], ['<p>no</p>', /not a turbo-stream/]])
    assert.match(applyStream(r.source, bad, c).why, why)
  // undo as streams: the keyed difference
  const d = hotwire.diff(doc, r.source)
  assert.ok(d === null || d.every(p => p.p === 'stream' && /^<turbo-stream/.test(p.html)))
  const small = hotwire.diff(r.source, r.source.replace('background: blue', 'background: red'))
  assert.equal(small.length, 1); assert.match(small[0].html, /action="update" targets="\[data-k='1'\]"/)
})

test('Preact: imports and exports become plain statements, elements in html templates get their line, lines kept', () => {
  const src = "import { useState } from 'preact/hooks'\nimport { html as h2 } from 'htm/preact'\nimport * as S from '@preact/signals'\nimport {\n  render\n} from 'preact'\n\nexport function Cell({ v }) {\n  return h2`<button class=\"c\">${v}</button>`\n}\nexport default function App() {\n  const s = 'html`<p>not a template</p>`'\n  return html`<div>\n    ${[1].map(i => html`<${Cell} v=${i} /><span>${`<b>${i}</b>`}</span>`)}\n  </div>`\n}\n"
  const out = rewriteModule(src)
  assert.match(out, /^const \{ useState \} = require\("preact\/hooks"\);\nconst \{ html: h2 \} = require\("htm\/preact"\);\nconst S = require\("@preact\/signals"\);\nconst \{ render \} = require\("preact"\);\n\n\n\nfunction Cell/)
  assert.match(out, /\nfunction App\(\) \{/); assert.match(out, /;module\.exports\.default = App$/)
  const tagged = tagTemplates(src)
  assert.equal(tagged.split('\n').length, src.split('\n').length)
  assert.match(tagged, /return html`<div data-src="13">/)
  assert.match(tagged, /<\$\{Cell\} v=\$\{i\} \/><span data-src="14">/)
  assert.match(tagged, /'html`<p>not a template<\/p>`'/, 'strings are left alone')
  assert.match(tagged, /`<b>\$\{i\}<\/b>`/, 'a plain template literal is left alone')
  const p = preparePreact(src).code
  assert.equal(p.split('\n').length, src.split('\n').length + 2, 'the default export and the registration are the only added lines')
  assert.match(p, /__skyspell_reg\(\{ "Cell": typeof Cell/)
})

test('loop guards: Alpine expressions and Stimulus controllers', () => {
  assert.equal(guardAttrs('<div x-data="{ go() { while (true) { } } }" @click="for (;;) {}" class="for while">'), '<div x-data="{ go() { while (true) {__skyspell_guard(); } } }" @click="for (;;) {__skyspell_guard();}" class="for while">')
  assert.match(guardControllers('<script type="text/x-controller" data-name="a">class extends Controller { x() { while (1) {} } }</script>'), /while \(1\) \{__skyspell_guard\(\);\}/)
})

test('approved apps: one HTML file per target that runs on its own, without keys or frame internals', () => {
  for (const t of [react, alpine, hotwire, preact]) {
    const files = t.approve(t.prepare ? t.prepare(t.starter) : t.starter)
    const app = files.find(f => f.name === 'app.html')
    assert.ok(app, t.name)
    assert.match(app.text, /^<!doctype html>/); assert.match(app.text, /<div id="root">/)
    assert.doesNotMatch(app.text, /data-k=|data-src=|__skyspell_|<script src=|<link /, t.name)
  }
})

// a stand-in page for the pipeline: records what was pushed, reports a render
function fakePage(s) {
  const sent = []
  s.send = m => { sent.push(m); if (m.type === 'code.source' && m.final) setTimeout(() => s.rendered({ n: m.n, ok: !/BROKEN/.test(m.source), ...(/BROKEN/.test(m.source) ? { error: { kind: 'runtime', message: 'x' } } : {}), t: {} }), 3) }
  return sent
}

test('pipeline with a patch target: patches pushed from the version the page has, keyed difference for undo, fallback to a whole document', async () => {
  const cfg = loadConfig(null)
  const s = new TargetSession({ cfg, target: alpine, spend: { check: () => null, add: () => {} }, readKey: () => 'k', send: () => {}, stubs: new Stubs(), stubOnly: true, outline_wait_ms: 50 }, '<style>.a { color: red; }</style><div class="app"><p class="t">Hi</p></div>')
  const sent = fakePage(s)
  await s.load(s.source)
  s.stubs.add('blue', ['{"op":"css","sel":".a","set":"color: blue"}\n{"op":"text","k":3,"text":"Hello"}\n'])
  let r = await s.edit('blue')
  assert.equal(r.ok, true)
  const pushes = sent.filter(m => m.type === 'code.source')
  const prog = pushes.filter(m => !m.final)
  assert.equal(prog.length, 2, 'each edit is pushed as it applies')
  assert.deepEqual(prog[0].patches.map(p => p.p), ['text']); assert.equal(prog[0].base, hashOf(pushes[0].source))
  assert.equal(prog[1].base, prog[0].hash)
  assert.deepEqual(pushes.at(-1).patches, [], 'the final push has nothing left to apply')
  assert.ok(sent.some(m => m.type === 'code.ack') && sent.some(m => m.type === 'code.done'))
  // undo: the keyed difference, as small as the edit
  await s.undo()
  const u = sent.filter(m => m.type === 'code.source').at(-1)
  assert.deepEqual(u.patches.map(p => `${p.p} ${p.k}`), ['text 1', 'text 3'])
  // an edit naming no element: the whole document is asked for, and the page replaces everything
  s.stubs.add('footer', ['{"op":"text","k":99,"text":"x"}\n', '<<<<<<< FILE\n<style></style><div class="app"><footer>Made</footer></div>\n>>>>>>> FILE\n'])
  r = await s.edit('footer')
  assert.equal(r.ok, true); assert.match(r.detail.t.fallback, /no element/); assert.match(s.source, /<footer data-k="3">Made<\/footer>/)
  // an error, repaired; then one that is not: put back with a keyed difference
  s.stubs.add('broken', ['{"op":"text","k":3,"text":"BROKEN"}\n', '{"op":"text","k":3,"text":"fixed"}\n'])
  r = await s.edit('broken'); assert.equal(r.ok, true); assert.ok(r.detail.t.repair); assert.match(s.source, />fixed</)
  s.stubs.add('worse', ['{"op":"text","k":3,"text":"BROKEN 1"}\n', '{"op":"text","k":3,"text":"BROKEN 2"}\n'])
  r = await s.edit('worse'); assert.equal(r.ok, false); assert.match(s.source, />fixed</)
  const back = sent.filter(m => m.type === 'code.source').at(-1)
  // (the broken version threw, so it is put back in a fresh frame: the whole document, no patches)
  assert.equal(back.reason, 'revert'); assert.equal(back.fresh, true); assert.equal(back.patches, null)
  // a revert after a version that threw nothing keeps the frame, with a keyed difference
  s.stubs.add('blank it', ['{"op":"text","k":3,"text":"later"}\n'])
  s.blank = false; s.waitOutline = async () => null
  s.check = async () => ({ verdict: 'fail', kind: 'error', reason: 'x' })
  r = await s.edit('blank it'); assert.equal(r.ok, false)
  const kept = sent.filter(m => m.type === 'code.source').at(-1)
  assert.equal(kept.reason, 'revert'); assert.equal(kept.fresh, undefined); assert.deepEqual(kept.patches.map(p => p.p), ['text'])
})

// a session on a target with a fake page: render reports from judge(source) -> {ok, error?, empty?}; every prompt kept
function judgedSession(target, source, judge) {
  const cfg = loadConfig(null)
  const s = new TargetSession({ cfg, target, spend: { check: () => null, add: () => {} }, readKey: () => 'k', send: () => {}, stubs: new Stubs(), stubOnly: true, outline_wait_ms: 50 }, source)
  const sent = [], prompts = []
  s.send = m => { sent.push(m); if (m.type === 'code.source' && m.final) setTimeout(() => s.rendered({ n: m.n, t: {}, ...judge(m.source) }), 3) }
  const call = s.callModel.bind(s)
  s.callModel = (instruction, purpose, prompt, ...rest) => { prompts.push({ purpose, prompt }); return call(instruction, purpose, prompt, ...rest) }
  return { s, sent, prompts }
}

test('Alpine: a <template> inside <svg> is caught before rendering and repaired with a hint naming the cause', async () => {
  assert.equal(svgTemplate('<svg viewBox="0 0 9 9"><template x-for="p in pts"><circle></circle></template></svg>'), true)
  assert.equal(svgTemplate('<svg><g x-html="bars()"></g></svg><template x-for="r in rows"><li></li></template>'), false)
  assert.match(alpine.system, /Inside <svg>, <template> does not work/)
  assert.match(alpine.system, /x-html on a <g>/)
  assert.equal(alpine.repairHint('runtime error: can\'t access property "children", e.content is undefined', '<div><svg></svg></div>'), SVG_TEMPLATE_HINT)
  assert.equal(alpine.repairHint('runtime error: nope is not defined', '<div><svg></svg></div>'), null)

  const doc = '<style>.a { color: red; }</style><div class="app" x-data="{ vals: [1, 2] }"><svg viewBox="0 0 9 9"></svg></div>'
  const { s, sent, prompts } = judgedSession(alpine, doc, src => ({ ok: true, empty: false }))
  await s.load(s.source)
  const finals = () => sent.filter(m => m.type === 'code.source' && m.final).length
  const before = finals()
  s.stubs.add('add a bar chart', [
    '{"op":"insert","k":3,"pos":"end","html":"<template x-for=\\"v in vals\\"><rect :height=\\"v\\"></rect></template>"}\n',
    '{"op":"replace","k":3,"html":"<svg viewBox=\\"0 0 9 9\\"><g x-html=\\"vals.map(v => `<rect height=\'${v}\'></rect>`).join(\'\')\\"></g></svg>"}\n',
  ])
  const r = await s.edit('add a bar chart')
  assert.equal(r.ok, true, r.summary)
  assert.match(r.detail.t.lint, /<template>.*inside an <svg>/)
  assert.equal(finals() - before, 1, 'the version with the template was never rendered as final; only the repaired one')
  const repair = prompts.find(p => p.purpose === 'repair')
  assert.ok(repair.prompt.includes(`Cause: ${SVG_TEMPLATE_HINT}`))
  assert.doesNotMatch(s.source, /<template/)
  // a repair that still has one: put back
  s.stubs.add('add dots', ['{"op":"insert","k":2,"pos":"end","html":"<svg><template x-for=\\"v in vals\\"><circle></circle></template></svg>"}\n', '{"op":"insert","k":2,"pos":"end","html":"<svg><template x-if=\\"vals.length\\"><circle></circle></template></svg>"}\n'])
  const kept = s.source
  const r2 = await s.edit('add dots')
  assert.equal(r2.ok, false); assert.equal(s.source, kept)
})

test('blank page: an app that showed something and shows nothing after an edit is repaired once, else put back; a whole file may be empty', async () => {
  const starter = '<style>.a { color: red; }</style><div class="app"><p class="t">Hi</p><p class="u">There</p></div>'
  // the fake page: empty when no <p> is left
  const { s, sent, prompts } = judgedSession(alpine, starter, src => ({ ok: true, empty: !/<p\b/.test(src) }))
  await s.load(s.source)
  // the edit and its repair both remove everything (what happened in a session): put back, reported as not done
  s.stubs.add('delete the route map', ['{"op":"remove","k":3}\n{"op":"remove","k":4}\n', '{"op":"remove","k":2}\n'])
  let r = await s.edit('delete the route map')
  assert.equal(r.ok, false); assert.match(r.summary, /left the app showing nothing(; .*)?, so it was put back/)
  assert.equal(s.source, s.prepare(starter))
  assert.equal(sent.filter(m => m.type === 'code.source' && m.final).at(-1).reason, 'revert')
  assert.match(prompts.filter(p => p.purpose === 'repair').at(-1).prompt, /Cause: The app showed something before this request and shows nothing at all now/)
  // the repair brings back what was not asked to go: done
  s.stubs.add('remove the first line', ['{"op":"remove","k":3}\n{"op":"remove","k":4}\n', '{"op":"insert","k":2,"pos":"end","html":"<p class=\\"u\\">There</p>"}\n'])
  r = await s.edit('remove the first line')
  assert.equal(r.ok, true, r.summary); assert.match(r.summary, /after fixing an error/); assert.doesNotMatch(s.source, />Hi</)
  // a whole document that is empty on purpose ("clear the page"): allowed
  s.stubs.add('clear the page', ['<<<<<<< FILE\n<style></style><div class="app"></div>\n>>>>>>> FILE\n'])
  r = await s.edit('clear the page')
  assert.equal(r.ok, true, r.summary); assert.doesNotMatch(s.source, /<p\b/)
  // from an empty app, an edit that leaves it empty is not a failure
  s.stubs.add('make the background blue', ['{"op":"css","sel":".app","set":"background: blue"}\n'])
  r = await s.edit('make the background blue')
  assert.equal(r.ok, true, r.summary)
})

test('hook signatures: a changed starting value of state (its argument or a top-level name it uses) changes it; other edits do not', () => {
  const ctx = {}
  vm.runInNewContext(fs.readFileSync(new URL('../public/hook-key.js', import.meta.url), 'utf8'), ctx)
  // the file as the React frame gets it (compiled), run with stand-ins, its top-level names collected
  const key = (src, name = 'App') => {
    const named = {}, module = { exports: {} }
    new Function('require', 'module', 'exports', '__skyspell_reg', '__h', '__F', '__skyspell_guard', compileReact(src).code)(() => ({}), module, module.exports, n => Object.assign(named, n), () => null, null, () => {})
    const own = Object.fromEntries(Object.entries(named).filter(([, v]) => typeof v === 'function'))
    return ctx.SkyHookKey(named[name], own, named)
  }
  const app = (init, seed = '[{ id: 1 }]', cls = 'list', extra = '') => `import React, { useState, useReducer } from 'react'\nconst SEED_RUNS = ${seed}\nconst reducer = (s, a) => s${extra}\nexport default function App() {\n  const [runs, setRuns] = useState(${init})\n  const [n, dispatch] = useReducer(reducer, 0)\n  return <div className="${cls}">{runs.length}</div>\n}\n`
  const base = key(app('[]'))
  assert.equal(key(app('[]', undefined, 'list wide')), base, 'a look change keeps the signature')
  assert.equal(key(app('[]', undefined, undefined, ' + 0')), base, 'a reducer change is behavior, not starting state')
  assert.notEqual(key(app('SEED_RUNS')), base, 'useState([]) to useState(SEED_RUNS)')
  assert.equal(key(app('() => SEED_RUNS')), key(app('() => SEED_RUNS')))
  assert.notEqual(key(app('() => SEED_RUNS')), key(app('() => SEED_RUNS', '[{ id: 1 }, { id: 2 }]')), 'the constant it uses changed')
  assert.notEqual(key(app('SEED_RUNS').replace('useReducer(reducer, 0)', 'useReducer(reducer, 1)')), key(app('SEED_RUNS')), 'a reducer\'s starting state')
  // custom hooks are followed, starting values included
  const custom = init => `import React, { useState } from 'react'\nfunction useRuns() { return useState(${init}) }\nexport default function App() { const [r] = useRuns(); return <p>{r.length}</p> }\n`
  assert.notEqual(key(custom('[]')), key(custom('[1]')))
  assert.equal(key(custom('[]')), key(custom('[]')))
})

test('plain: markup tagged with its lines, the app script taken out with its line and guarded, libraries listed, approve runs on its own', () => {
  const src = '<style>p { color: red }</style>\n<div class="a">\n  <button onclick="for (;;) {}">x</button>\n</div>\n<script src="https://cdn.example/lib@1.0.0/x.js"></script>\n<script>\nconst state = store({ n: 0 }, render)\nfunction render() { while (state.n > 9) { state.n-- } }\n</script>\n'
  const r = preparePlain(src)
  assert.match(r.html, /<div data-src="2" class="a">\n  <button data-src="3" onclick="for \(;;\) \{__skyspell_guard\(\);\}">x<\/button>/)
  assert.doesNotMatch(r.html, /<script/); assert.equal(r.html.split('\n').length, src.split('\n').length)
  assert.deepEqual(r.libs, ['https://cdn.example/lib@1.0.0/x.js'])
  assert.equal(r.scripts.length, 1); assert.equal(r.scripts[0].line, 6); assert.match(r.scripts[0].code, /__skyspell_guard/)
  const [app] = plain.approve(src)
  assert.equal(app.name, 'app.html'); assert.match(app.text, /window\.store = function store/); assert.ok(app.text.indexOf('window.store') < app.text.indexOf('const state = store'))
  assert.match(plain.starter, /const state = store\(\{\}, render\)/)
})
