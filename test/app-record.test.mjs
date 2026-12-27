// What a connection keeps beside the app it is making (src/server/server.ts: remember, talkLine, lead, step, replyWords,
// keep): through the real server with a stand-in page and models, the typed words that lead to a change are its step's
// words, the reply said after it is kept as its reply, and both sides of the conversation are written to the app's kept
// context. Held before these functions move out of connection() (docs/connection-split-plan.md, step 2).
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { fakeHost } from './fake-host.mjs'
import { start, page } from './fake-page.mjs'
import { readSteps } from '../src/store/timeline.ts'
import { SavedApps } from '../src/store/saved.ts'
import { TARGETS } from '../src/targets/index.ts'

const sleep = ms => new Promise(r => setTimeout(r, ms))
const until = async (f, ms = 8000, what = 'condition') => { const t = Date.now(); while (!f()) { if (Date.now() - t > ms) throw new Error(`timed out waiting for ${what}`); await sleep(25) } }
const APP = words => `import React from 'react'\n\nexport default function App() {\n  return <div className="panel"><h1>${words}</h1></div>\n}\n`
const conductorTier = host => ({ provider: 'fake', base_url: host.url, api_key_env: 'SKYSPELL_SHOT_KEY', model: 'fake-conductor', usd_per_mtok_in: 0, usd_per_mtok_out: 0 })
// the stand-in models: the conductor builds what it is asked and then says one line; the builder writes the request as the app
function models(rec) {
  if (rec.model === 'fake-conductor') {
    const m = rec.messages.at(-1)
    if (m.role === 'tool') return { text: 'The panel is on screen.' }
    return { calls: [{ name: 'build', args: { instruction: 'Make a panel with a heading' } }] }
  }
  if (rec.model === 'fake-instant') return { text: 'YES' }
  return { text: `<<<<<<< FILE\n${APP(/Request: (.*)$/m.exec(String(rec.user?.at?.(-1)?.text ?? rec.user))?.[1] || 'x')}>>>>>>> FILE\n` }
}

test('a typed change: its words go with its step, the reply after it is kept as its reply, and the conversation is kept with the app', async () => {
  const host = await fakeHost(models)
  const S = await start(host, { conductor: { ...conductorTier(host), idle_s: 30 } })
  const P = await page(S)
  const dir = path.join(S.state, 'saved')
  try {
    P.ws.send(JSON.stringify({ type: 'typed', text: 'make a panel' }))
    await P.wait(m => m.type === 'said' && m.reply && m.done, 15000)
    const saved = new SavedApps(S.state, TARGETS)
    const id = () => saved.list().map(e => e.id)[0]
    await until(() => id(), 5000, 'the app saved')
    // the step: the typed words before it (lead), the call that made it
    const { versions } = readSteps(dir, id())
    assert.deepEqual(versions.map(v => [v.by, v.words, v.typed]), [['start', '', false], ['build', 'make a panel', true]])
    // the reply: kept 1.5 s after the last words of it (replyWords)
    await until(() => readSteps(dir, id()).said.length, 5000, 'the reply kept')
    assert.deepEqual(readSteps(dir, id()).said.map(s => s.text), ['The panel is on screen.'])
    // the kept context: both sides of the conversation (talkLine), written two seconds after the last line (remember)
    await until(() => /The panel is on screen/.test(saved.loadContext(id()).talk || ''), 5000, 'the context kept')
    const talk = saved.loadContext(id()).talk
    assert.match(talk, /User: make a panel/); assert.match(talk, /Assistant: The panel is on screen\./)
  } finally { P.ws.close(); S.server.closeAllConnections(); S.server.close(); host.close() }
})
