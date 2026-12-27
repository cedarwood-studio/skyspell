// Phone size, through the server: while the page shows the app at phone size, every outline the voice model reads
// says so on its window line; back at the full window it does not. No browser (test/browser.test.mjs has the page).
import test from 'node:test'
import assert from 'node:assert/strict'
import { fakeHost } from './fake-host.mjs'
import { start, page } from './fake-page.mjs'

const APP = `import React from 'react'

export default function App() {
  return <div className="app"><h1>Narrow</h1></div>
}
`
test('the outline says phone size while the page shows the app at phone size, and not after', async () => {
  const host = await fakeHost(rec => (rec.model === 'fake-instant' ? { text: 'YES' } : { text: `<<<<<<< FILE\n${APP}>>>>>>> FILE\n` }))
  const S = await start(host)
  const P = await page(S)
  const build = async (instruction, n) => { P.ws.send(JSON.stringify({ type: 'call', name: 'build', args: { instruction } })); await P.wait(() => P.got.filter(m => m.type === 'result' && m.name === 'build').length >= n, 15000); return P.got.filter(m => m.type === 'result' && m.name === 'build')[n - 1] }
  try {
    P.ws.send(JSON.stringify({ type: 'viewport', mode: 'phone', w: 390, h: 844 }))
    const r = await build('make a heading that says Narrow', 1)
    assert.ok(r.ok, r.summary)
    assert.match(r.summary, /\nwindow 800x600 \(phone size\)\n/)
    P.ws.send(JSON.stringify({ type: 'viewport', mode: 'full' }))
    const r2 = await build('make the heading say Narrow again', 2)
    assert.match(r2.summary, /\nwindow 800x600\n/)
    // a size out of reason is not phone size
    P.ws.send(JSON.stringify({ type: 'viewport', mode: 'phone', w: 1e9, h: 844 }))
    const r3 = await build('make the heading say Narrow once more', 3)
    assert.doesNotMatch(r3.summary, /phone size/)
  } finally { P.ws.close(); S.server.close(); host.close() }
})
