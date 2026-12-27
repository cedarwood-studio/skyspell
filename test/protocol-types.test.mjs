// The WebSocket message names agree in three places: docs/protocol.md (the tables), src/protocol.ts (the types the
// checker holds the send and receive points to) and the code (what the server handles and sends, what the page sends).
// A message added, renamed or dropped in one place and not the others fails here, with the names that differ.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'

const ROOT = path.join(import.meta.dirname, '..')
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8')
const sorted = s => [...new Set(s)].sort()
const between = (text, from, to) => { const a = text.indexOf(from); const b = text.indexOf(to, a + 1); assert.ok(a >= 0 && b > a, `${from} ... ${to}`); return text.slice(a, b) }
const literals = (text, re) => [...text.matchAll(re)].map(m => m[1])
// names in one list and not the other, both ways, for a message that says which
const same = (a, b, what) => {
  const onlyA = sorted(a).filter(x => !b.includes(x)), onlyB = sorted(b).filter(x => !a.includes(x))
  assert.deepEqual({ onlyA, onlyB }, { onlyA: [], onlyB: [] }, what)
}

const doc = read('docs/protocol.md')
const rows = section => literals(section, /^\| `([a-z][\w.-]*)` \|/gm).filter(x => x !== 'type')   // (not the header row)
const docPage = rows(between(doc, '## WebSocket: page to server', '## WebSocket: server to page'))
const docServer = rows(between(doc, '## WebSocket: server to page', '## Binary frames'))

const types = read('src/protocol.ts')
const tsPage = literals(between(types, 'export type PageMessage =', '\n\n'), /type: '([^']+)'/g)
const tsServer = literals(between(types, 'export type ServerMessage =', '\n\n'), /type: '([^']+)'/g)

// the code: the server's message switch; every message object built on the way to the page (a line that sends to the
// page, in the files that do); the page's sends
const server = read('src/server/server.ts')
// (the switch's own cases, and the three tables it hands a message to first: the frame's relays, the sharing messages
// and what the page reports of itself)
const tableKeys = f => literals(between(read(f), '  return {\n', '\n  }\n'), /^ {4}'([a-z][\w.-]*)': on\w+,$/gm)
const handled = literals(between(server, 'function onMessage(', '\n    function '), /case '([^']+)'/g)
  .concat(tableKeys('src/server/frame-messages.ts'), tableKeys('src/server/share-messages.ts'), tableKeys('src/server/page-reports.ts'))
const SENDS = { 'src/server/server.ts': /./, 'src/server/attachments.ts': /./, 'src/server/app-record.ts': /./, 'src/server/demo-run.ts': /./, 'src/server/text-session.ts': /./, 'src/server/drivers.ts': /./, 'src/server/share-messages.ts': /./, 'src/pipeline/activity.ts': /./, 'src/live/scenario-driver.ts': /./, 'src/pipeline/edit-session.ts': /this\.send\(|const msg: /, 'src/agents/team.ts': /this\.toPage\(/, 'src/live/voice.ts': /this\.io\.toPage\(|const end = |cannotReopen|return \{ type: 'live\./ }
const sent = Object.entries(SENDS).flatMap(([f, line]) => read(f).split('\n').filter(l => line.test(l)).flatMap(l => literals(l, /\{ type: '([a-z][\w.-]*)'/g)))
  .concat(literals(read('src/live/voice.ts'), /end\('([a-z.-]+)'/g))
// the page's script and the modules it imports, followed from public/app.js, so a module split out of it later is read too
const pageModules = (() => {
  const seen = new Set(), todo = ['public/app.js']
  while (todo.length) {
    const f = todo.pop(); if (seen.has(f)) continue; seen.add(f)
    for (const m of read(f).matchAll(/^import [^\n]* from '\.\/([\w-]+\.js)'/gm)) todo.push(`public/${m[1]}`)
  }
  return [...seen]
})()
const PAGE = pageModules
const pageSent = PAGE.flatMap(f => literals(read(f), /(?:send\(|base = |send\(.* \? )\{ type: '([a-z][\w.-]*)'/g)).concat(literals(read('public/replay-draft.js'), /go\('([a-z-]+)'\)/g))

// what the page handles: every server message type they compare against, by name or by a pattern of names
const pageHandled = pageModules.flatMap(f => {
  const text = read(f)
  const named = literals(text, /\bm\.type [!=]== '([a-z][\w.-]*)'/g)
  // (a few names: /^replay-(draft|preview|published|error)$/.test(m.type))
  const alts = [...text.matchAll(/\/\^([a-z][\w.\\-]*)\(([\w|.-]+)\)\$\/\.test\(m\.type\)/g)].flatMap(m => m[2].split('|').map(a => m[1].replace(/\\/g, '') + a))
  return named.concat(alts)
})

test('page to server: the doc and src/protocol.ts name the same messages', () => same(docPage, tsPage, 'only in the doc / only in src/protocol.ts'))
test('server to page: the doc and src/protocol.ts name the same messages', () => same(docServer, tsServer, 'only in the doc / only in src/protocol.ts'))
test('page to server: the server handles exactly the messages the doc lists', () => same(handled, docPage, 'handled but not in the doc / in the doc but not handled'))
test('page to server: the page sends exactly the messages the doc lists', () => same(pageSent, docPage, 'sent by the page but not in the doc / in the doc but never sent'))
test('server to page: the server sends exactly the messages the doc lists', () => same(sent, docServer, 'sent but not in the doc / in the doc but never sent'))
test('server to page: the page handles exactly the messages the doc lists', () => {
  assert.ok(pageModules.includes('public/code.js') && pageModules.includes('public/demo.js'), pageModules.join(' '))
  same(pageHandled, docServer, 'handled by the page but not in the doc / in the doc but not handled by the page')
})
test('the lists are not empty (the parsing found them)', () => {
  for (const [what, l] of Object.entries({ docPage, docServer, tsPage, tsServer, handled, sent, pageSent, pageHandled })) assert.ok(l.length > 20, `${what}: ${l.length}`)
})
