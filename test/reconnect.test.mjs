// A page whose socket drops and comes back, through the real server: a phone browser drops the socket when its tab goes
// to the background (picking a photo is enough) and may reload the tab. Seen in testing: after
// such a drop the page was on a new connection with no Undo steps, so Undo did nothing; an approval saved then had no
// requests in it; a screenshot picked during the drop was refused. No browser (test/browser.test.mjs has the page).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fakeHost } from './fake-host.mjs'
import { start, page, upload, HEADER } from './fake-page.mjs'

const TEAM = (() => { try { execFileSync('systemctl', ['--user', 'is-system-running'], { stdio: 'ignore' }); return fs.existsSync('/usr/bin/bwrap') } catch (e) { return e.status === 1 && fs.existsSync('/usr/bin/bwrap') } })()
const sleep = ms => new Promise(r => setTimeout(r, ms))
// an app whose heading is the request, so every version differs
const app = words => `import React from 'react'\n\nexport default function App() {\n  return <div className="panel"><h1>${words}</h1></div>\n}\n`
const builder = rec => {
  if (/^You are the router/.test(rec.system)) return { text: /tetris/i.test(rec.user) ? 'HAND_OFF: Tetris\nBRIEF: Turn the panel into a playable Tetris.' : 'DIRECT' }
  if (rec.model === 'fake-instant') return { text: 'YES' }
  return { text: `<<<<<<< FILE\n${app(/Request: (.*)$/.exec(rec.user)?.[1] || 'x')}>>>>>>> FILE\n` }
}
const results = (P, name) => P.got.filter(m => m.type === 'result' && m.name === name)
const call = async (P, name, args = {}) => {
  const n = results(P, name).length
  P.ws.send(JSON.stringify({ type: 'call', name, args }))
  await P.wait(() => results(P, name).length > n, 15000)
  return results(P, name)[n]
}
const controls = P => P.got.filter(m => m.type === 'controls').at(-1)
const closed = P => new Promise(r => { P.ws.on('close', r); P.ws.close() })

test('a page that comes back on a new connection with a saved version gets its Undo back, all the way to the first version', async () => {
  const host = await fakeHost(builder)
  const S = await start(host)
  const A = await page(S)
  let B
  try {
    for (const w of ['one', 'two', 'three']) assert.ok((await call(A, 'build', { instruction: w })).ok)
    assert.equal(controls(A).undo, 3)
    const shown = A.sources.at(-1)
    await closed(A)
    // the tab was reloaded (no token): it sends the version it kept
    B = await page(S, { source: shown })
    await B.wait(m => m.type === 'controls')
    assert.equal(controls(B).undo, 3, 'its Undo steps are back')
    for (const w of ['two', 'one']) { const r = await call(B, 'undo'); assert.ok(r.ok, r.summary); assert.match(B.sources.at(-1), new RegExp(`<h1>${w}</h1>`)) }
    // and a change after that goes on saving to the same entry, not a new one per connection
    assert.ok((await call(B, 'build', { instruction: 'four' })).ok)
    const saved = fs.readdirSync(path.join(S.state, 'saved')).filter(f => f.endsWith('.json') && f !== 'names.json')
    assert.equal(saved.length, 1, saved.join(', '))
  } finally { B?.ws.close(); S.server.close(); host.close() }
})

test('a page that comes back with its token gets the same connection: the app, Undo and its screenshot; the token is used once and only for its login', async () => {
  const host = await fakeHost(builder)
  const S = await start(host, { allowed_logins: ['owner', 'other'] })
  const A = await page(S)
  try {
    assert.ok((await call(A, 'build', { instruction: 'one' })).ok)
    const id = A.id, token = A.resume
    await closed(A)
    // someone else with the token: a connection of their own
    const X = await page(S, { resume: token, headers: { [HEADER]: 'other' } })
    assert.notEqual(X.id, id); assert.equal(X.resumed, false)
    X.ws.close()
    const B = await page(S, { resume: token })
    assert.equal(B.id, id, 'the same connection'); assert.equal(B.resumed, true)
    assert.notEqual(B.resume, token, 'a new token')
    assert.equal(controls(B).undo, 1)
    // an upload names the same connection id, and works
    const png = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'sidebar.png'))
    assert.equal((await upload(S, B, png)).status, 200)
    // the old token does not work twice
    const C = await page(S, { resume: token })
    assert.notEqual(C.id, id)
    C.ws.close(); B.ws.close()
  } finally { S.server.close(); host.close() }
})

test('a socket the server still thinks open is let go when the page comes back on a new one', async () => {
  const host = await fakeHost(builder)
  const S = await start(host)
  const A = await page(S)
  let B
  try {
    assert.ok((await call(A, 'build', { instruction: 'one' })).ok)
    B = await page(S, { resume: A.resume })
    assert.equal(B.id, A.id)
    await A.wait(() => A.ws.readyState === 3 || A.ws.readyState === 2, 3000).catch(() => {})
    await sleep(100)
    assert.ok(A.ws.readyState >= 2, 'the old socket is closed')
    assert.ok((await call(B, 'undo')).ok)
  } finally { B?.ws.close(); S.server.close(); host.close() }
})

test('Approve: the page is told the version on screen is approved, until it changes', async () => {
  const host = await fakeHost(builder)
  const S = await start(host)
  const P = await page(S)
  try {
    assert.ok((await call(P, 'build', { instruction: 'one' })).ok)
    assert.equal(controls(P).approved, false)
    const r = await call(P, 'approve')
    assert.ok(r.ok, r.summary)
    assert.equal(controls(P).approved, true)
    assert.ok((await call(P, 'build', { instruction: 'two' })).ok)
    assert.equal(controls(P).approved, false, 'a change since')
    assert.ok((await call(P, 'undo')).ok)
    assert.equal(controls(P).approved, true, 'back to the approved version')
  } finally { P.ws.close(); S.server.close(); host.close() }
})

test('a background job keeps running while the page is away, lands when it comes back, and Undo goes back through it to the first version', { skip: !TEAM && 'no user systemd or bubblewrap' }, async () => {
  const host = await fakeHost(builder)
  const S = await start(host, { router: true, team: { enabled: true, backend: 'claude', claude: path.join(import.meta.dirname, '..', 'tools', 'fake-claude.mjs'), token_cmd: ['echo', 'fake-token'], max_load: 50, min_available_mb: 100 } })
  const A = await page(S)
  let B
  try {
    assert.ok((await call(A, 'build', { instruction: 'one' })).ok)
    assert.ok((await call(A, 'build', { instruction: 'two' })).ok)
    A.ws.send(JSON.stringify({ type: 'call', name: 'build', args: { instruction: 'turn this into a playable tetris' } }))
    await A.wait(m => m.type === 'team' && m.state !== 'idle', 15000)
    await closed(A)
    await sleep(4000)   // (the stand-in takes about 1.5 s; it finishes while the page is away)
    B = await page(S, { resume: A.resume })
    const said = await B.wait(m => m.type === 'team.said', 20000)
    assert.match(said.text, /is done after .* and is on screen now/)
    assert.match(B.sources.at(-1), /Tetris from the team/)
    assert.equal(controls(B).undo, 3)
    for (const w of ['two', 'one']) { assert.ok((await call(B, 'undo')).ok); assert.match(B.sources.at(-1), new RegExp(`<h1>${w}</h1>`)) }
  } finally { B?.ws.close(); S.server.shutdown(); S.server.close(); host.close() }
})

// Found in review. Two tabs on one app: the second opens on the version the first shows (the page keeps it in its own
// storage, shared by the tabs). Each must save to its own entry, or one tab's changes write over the other's in
// Earlier apps.
test('two tabs on the same saved version save to two entries, not one over the other', async () => {
  const host = await fakeHost(builder)
  const S = await start(host)
  const A = await page(S)
  let B
  try {
    for (const w of ['one', 'two']) assert.ok((await call(A, 'build', { instruction: w })).ok)
    B = await page(S, { source: A.sources.at(-1) })
    await B.wait(m => m.type === 'controls')
    assert.equal(controls(B).undo, 2, 'the second tab still gets the Undo steps')
    assert.ok((await call(B, 'build', { instruction: 'tab b' })).ok)
    assert.ok((await call(A, 'build', { instruction: 'tab a' })).ok)
    const saved = fs.readdirSync(path.join(S.state, 'saved')).filter(f => f.endsWith('.json') && f !== 'names.json')
    const sources = saved.map(f => JSON.parse(fs.readFileSync(path.join(S.state, 'saved', f), 'utf8')).source).join('\n')
    assert.match(sources, /<h1>tab a<\/h1>/); assert.match(sources, /<h1>tab b<\/h1>/)
  } finally { A.ws.close(); B?.ws.close(); S.server.close(); host.close() }
})

// Found in review. A connection id lives on past its socket now; a screenshot upload or thumbnail names it, and only
// the login that owns the connection may use it.
test('a screenshot upload or thumbnail by connection id works only for the login that owns the connection', async () => {
  const host = await fakeHost(builder)
  const S = await start(host, { allowed_logins: ['owner', 'other'] })
  const A = await page(S)
  try {
    assert.ok((await call(A, 'build', { instruction: 'one' })).ok)
    const png = fs.readFileSync(path.join(import.meta.dirname, 'fixtures', 'sidebar.png'))
    assert.equal((await upload(S, A, png, { [HEADER]: 'other' })).status, 404, 'another login cannot attach to it')
    const r = await upload(S, A, png)
    assert.equal(r.status, 200)
    const { id } = await r.json()
    const get = login => fetch(`${S.base}/api/image?c=${A.id}&id=${id}`, { headers: { [HEADER]: login } })
    assert.equal((await get('owner')).status, 200)
    assert.equal((await get('other')).status, 404)
  } finally { A.ws.close(); S.server.close(); host.close() }
})

// Found in review. A finished job's landing that is dropped before it runs (Stop everything, a change of mind, a switch
// of kind) left its entry behind: the connection of a page that went away was then kept for the job's whole time
// limit instead of resume_s, as if a job were still waiting to land.
test('a landing dropped by Stop everything is forgotten: a page that goes away afterwards is not held past resume_s', { skip: !TEAM && 'no user systemd or bubblewrap' }, async () => {
  const slow = rec => (/slow/.test(String(rec.user)) && !/^You are the router/.test(rec.system) ? { ...builder(rec), delay_ms: 5000 } : builder(rec))
  const host = await fakeHost(slow)
  const S = await start(host, { resume_s: 1, router: true, team: { enabled: true, backend: 'claude', claude: path.join(import.meta.dirname, '..', 'tools', 'fake-claude.mjs'), token_cmd: ['echo', 'fake-token'], max_load: 50, min_available_mb: 100 } })
  const A = await page(S)
  let B
  try {
    assert.ok((await call(A, 'build', { instruction: 'one' })).ok)
    A.ws.send(JSON.stringify({ type: 'call', name: 'build', args: { instruction: 'turn this into a playable tetris' } }))
    await A.wait(m => m.type === 'team' && m.state !== 'idle', 15000)
    // a slow change holds the hub while the job finishes, so its landing waits its turn behind it (straight to the
    // hub: a build while a job runs would go to the job as a correction)
    const i = A.got.length
    A.ws.send(JSON.stringify({ type: 'call', name: 'edit', args: { instruction: 'slow one' } }))
    await A.wait(m => A.got.indexOf(m) >= i && m.type === 'team' && m.state === 'idle', 15000)
    await sleep(300)
    A.ws.send(JSON.stringify({ type: 'stopall' }))
    const landed = await A.wait(m => m.type === 'result' && m.name === 'land', 15000)
    assert.match(landed.summary, /Dropped/, 'the landing was dropped before it ran')
    await closed(A)
    await sleep(3500)   // past resume_s and the once-a-second check
    B = await page(S, { resume: A.resume })
    assert.equal(B.resumed, false, 'the connection is gone')
    assert.notEqual(B.id, A.id)
  } finally { B?.ws.close(); S.server.shutdown(); S.server.close(); host.close() }
})
