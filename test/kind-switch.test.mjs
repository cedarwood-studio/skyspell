// A kind switch while a build streams, through the real server and socket with a stand-in page: the switch is taken
// (not refused while a session runs), the running build is stopped, and nothing of it reaches the page afterwards, on
// either kind; the live session is told. The page switches its menu and frame at once (public/app.js, setTarget), so a
// server that refused the switch went on building the old kind behind a page that showed another.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fakeHost } from './fake-host.mjs'
import { start, page } from './fake-page.mjs'

const sleep = ms => new Promise(r => setTimeout(r, ms))
// a slow stubbed build, as in the smoke test: the stub streams for about 2.5 s
const slowBuild = () => {
  const stub = `<<<<<<< FILE\nimport React from 'react'\n/* ${'padding '.repeat(3600)} */\nexport default function App() { return <h1>LANDED</h1> }\n>>>>>>> FILE\n`
  return { name: 'switch', mode: 'code', edit_model: 'stub', steps: [{ call: 'build', args: { instruction: 'replace everything with a heading' }, stub }] }
}
const landed = m => /^code\./.test(m.type) && /LANDED/.test(JSON.stringify(m))

for (const back of [false, true]) {
  test(`a kind switch${back ? ' and back' : ''} while a build streams: the switch is taken and nothing of the build lands`, { timeout: 30000 }, async () => {
    const host = await fakeHost(() => ({ text: 'unused' }))
    const S = await start(host)
    const P = await page(S)
    try {
      P.ws.send(JSON.stringify({ type: 'start', driver: 'replay', scenario: slowBuild() }))
      await P.wait(m => m.type === 'code.stream' || m.type === 'code.status' || m.type === 'activity', 8000).catch(() => {})
      await sleep(400)
      const at = P.got.length
      P.ws.send(JSON.stringify({ type: 'target', target: 'alpine', source: null }))
      if (back) { await sleep(700); P.ws.send(JSON.stringify({ type: 'target', target: 'react', source: null })) }
      await sleep(3500)
      const after = P.got.slice(at)
      assert.deepEqual(after.filter(m => m.type === 'live.error').map(m => m.text), [], 'the switch was not refused')
      assert.equal(after.filter(landed).length, 0, 'nothing of the build reached the page after the switch')
      // the session file records the switch, so replaying it switches where the session did (the switch back comes after
      // the replay has ended, its one build stopped, so it is in no session)
      const dir = path.join(S.state, 'sessions')
      const lines = fs.readdirSync(dir).filter(f => f.endsWith('.jsonl')).flatMap(f => fs.readFileSync(path.join(dir, f), 'utf8').trim().split('\n').map(l => JSON.parse(l)))
      assert.deepEqual(lines.filter(l => l.kind === 'target').map(l => l.target), ['alpine'])
    } finally {
      P.ws.close(); S.server.shutdown?.(); await sleep(50); S.server.close(); await host.close?.()
    }
  })
}

test('a replayed session switches kind where the session did', { timeout: 30000 }, async () => {
  const host = await fakeHost(() => ({ text: 'unused' }))
  const S = await start(host)
  const P = await page(S)
  try {
    P.ws.send(JSON.stringify({ type: 'start', driver: 'replay', scenario: { name: 'switch', mode: 'code', edit_model: 'stub', steps: [{ target: 'alpine' }] } }))
    const m = await P.wait(m => m.type === 'code.target', 8000)
    assert.equal(m.target, 'alpine')
    await P.wait(m => m.type === 'code.source' && m.target === 'alpine', 8000)
  } finally {
    P.ws.close(); S.server.shutdown?.(); await sleep(50); S.server.close(); await host.close?.()
  }
})
