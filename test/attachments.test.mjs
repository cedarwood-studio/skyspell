// The connection's attachments as the routes and the page reach them, through the real server, a stand-in page and a
// stand-in model host (no browser, no keys): every route that reads a field of the connection (C.attach, C.shots,
// C.attachFile, C.demoReceive, C.previews) answers from that connection, and New drops the screenshots and the files for
// every kind of app, not only the one on screen. These hold the attachments in place while they move out of
// connection() (docs/connection-split-plan.md, step 1).
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fakeHost } from './fake-host.mjs'
import { start, page, upload, tinyJpeg } from './fake-page.mjs'

const app = words => `import React from 'react'\n\nexport default function App() {\n  return <div className="panel"><h1>${words}</h1></div>\n}\n`
const builder = rec => (rec.model === 'fake-instant' ? { text: 'YES' } : { text: `<<<<<<< FILE\n${app(/Request: (.*)$/m.exec(String(rec.user?.at?.(-1)?.text ?? rec.user))?.[1] || 'x')}>>>>>>> FILE\n` })
const CSV = 'name,score\nada,10\nbob,7\n'
const postFile = (S, P, name, body) => fetch(`${S.base}/api/file?c=${P.id}&name=${encodeURIComponent(name)}`, { method: 'POST', headers: { ...S.h, 'content-type': 'application/octet-stream' }, body })
const sessions = S => path.join(S.state, 'sessions')
const folder = (S, ext) => { const f = fs.readdirSync(sessions(S)).find(x => x.endsWith(ext)); return f ? path.join(sessions(S), f) : null }

test('each route that reads the connection answers from it: the screenshot upload and its thumbnail, the file upload, the demonstration upload and the replay preview', async () => {
  const host = await fakeHost(builder)
  const S = await start(host)
  const P = await page(S)
  const results = () => P.got.filter(m => m.type === 'result').length
  const type = async text => { const n = results(); P.ws.send(JSON.stringify({ type: 'typed', text })); await P.wait(() => results() > n, 15000) }
  try {
    await type('make a lemonade stand tracker')
    // POST /api/image reaches C.attach; GET /api/image reads C.shots: the same bytes back, for this connection only
    const jpeg = tinyJpeg(40, 30)
    const up = await upload(S, P, jpeg)
    assert.equal(up.status, 200)
    const shot = await up.json()
    assert.equal(shot.auto, false, 'an app that has a version waits for the next request')
    const thumb = await fetch(`${S.base}/api/image?c=${P.id}&id=${shot.id}`, { headers: S.h })
    assert.equal(thumb.status, 200)
    assert.deepEqual(Buffer.from(await thumb.arrayBuffer()), jpeg)
    assert.equal((await fetch(`${S.base}/api/image?c=${P.id}&id=${shot.id}`, { method: 'HEAD', headers: S.h })).status, 200)
    assert.equal((await fetch(`${S.base}/api/image?c=${P.id}&id=nope`, { headers: S.h })).status, 404)
    assert.equal((await fetch(`${S.base}/api/image?c=nope&id=${shot.id}`, { headers: S.h })).status, 404, 'another connection id holds no such screenshot')
    // POST /api/file reaches C.attachFile: kept in this connection's .files folder and told to the page
    const f = await postFile(S, P, 'scores.csv', CSV)
    assert.equal(f.status, 200)
    const rec = await f.json()
    await P.wait(m => m.type === 'file.attached' && m.id === rec.id)
    assert.deepEqual(fs.readdirSync(folder(S, '.files')), ['1-scores.csv'])
    // POST /api/demo reaches C.demoReceive: with no demonstration open it says so (a 404 would mean no connection)
    const demo = await fetch(`${S.base}/api/demo?c=${P.id}&id=x`, { method: 'POST', headers: { ...S.h, 'content-type': 'application/octet-stream' }, body: Buffer.from('x') })
    assert.equal(demo.status, 409)
    assert.match((await demo.json()).error, /not open any more/)
    // GET /api/replay-preview reads C.previews: the token the page was given, and no other
    P.ws.send(JSON.stringify({ type: 'replay-draft' }))
    await P.wait(m => m.type === 'replay-draft')
    P.ws.send(JSON.stringify({ type: 'replay-preview', sel: { keep: [0, 1], on: [1], captions: { 1: 'a lemonade tracker' }, from: 0, to: 1 } }))
    const pv = await P.wait(m => m.type === 'replay-preview')
    const prev = await fetch(new URL(pv.url, S.base + '/'), { headers: S.h })
    assert.equal(prev.status, 200)
    assert.match(await prev.text(), /a lemonade tracker/)
    assert.equal((await fetch(new URL(pv.url.replace(/t=\w+/, 't=nope'), S.base + '/'), { headers: S.h })).status, 404)
    assert.equal((await fetch(new URL(pv.url.replace(/c=\w+/, 'c=nope'), S.base + '/'), { headers: S.h })).status, 404)
  } finally { P.ws.close(); S.server.close(); host.close() }
})

test('New drops the screenshots and the files for every kind of app: their files deleted, the page told, and no later request in either kind carries them', async () => {
  const host = await fakeHost(builder)
  const S = await start(host)
  const P = await page(S)
  const results = () => P.got.filter(m => m.type === 'result').length
  const type = async text => { const n = host.seen.length, r = results(); P.ws.send(JSON.stringify({ type: 'typed', text })); await P.wait(() => results() > r, 15000); return host.seen.slice(n).filter(x => x.model !== 'fake-instant') }
  // (a switch the page asks for is not echoed: the other kind's version comes, then the buttons' state)
  const kind = async target => { const n = P.got.filter(m => m.type === 'controls').length; P.ws.send(JSON.stringify({ type: 'target', target })); await P.wait(m => m.type === 'controls' && P.got.filter(x => x.type === 'controls').indexOf(m) >= n) }
  const carries = seen => seen.some(x => JSON.stringify(x.user).includes('scores.csv') || JSON.stringify(x.user).includes('image_url') || x.model === 'fake-vision')
  try {
    await type('make a lemonade stand tracker')
    // a file for the connection, then another kind of app with a version of its own and a screenshot waiting there
    assert.equal((await postFile(S, P, 'scores.csv', CSV)).status, 200)
    await kind('alpine')
    await type('make a lemonade stand tracker')
    assert.ok(carries(await type('make the cups yellow')), 'the file goes with a change in the other kind too')
    assert.equal((await upload(S, P, tinyJpeg(40, 30))).status, 200)
    assert.equal(fs.readdirSync(folder(S, '.images')).length, 1)
    const r = results()
    P.ws.send(JSON.stringify({ type: 'call', name: 'new' }))
    await P.wait(m => m.type === 'image.gone' && !m.id)
    await P.wait(m => m.type === 'file.gone' && !m.id)
    await P.wait(() => results() > r)
    assert.equal(fs.readdirSync(folder(S, '.images')).length, 0, 'the screenshot file is deleted')
    assert.equal(fs.readdirSync(folder(S, '.files')).length, 0, 'the attached file is deleted')
    assert.equal(carries(await type('make a heading that says Hello')), false, 'nothing goes with a request in this kind')
    await kind('react')
    assert.equal(carries(await type('make the heading say Goodbye')), false, 'nor in the kind it was attached in first')
  } finally { P.ws.close(); S.server.close(); host.close() }
})
