// Opt-in, against the real model: the text conductor's default (gpt-6-luna on OpenAI's chat completions, as
// conductorConfig shapes the request) chooses a tool for a request and answers a question in text. Skipped unless
// SKYSPELL_LIVE=1 and OPENAI_API_KEY are both set, so `npm test` never calls a vendor or needs a key. Costs well under a cent.
//   SKYSPELL_LIVE=1 OPENAI_API_KEY=... node --test test/live-conductor.test.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadConfig } from '../src/server/server.ts'
import { conductorConfig, CONDUCTOR_INSTRUCTIONS, chatTools, streamTools } from '../src/live/conductor.ts'
import { TOOLS } from '../src/live/hub.ts'

const LIVE = process.env.SKYSPELL_LIVE === '1' && !!process.env.OPENAI_API_KEY
test('live: the default text model calls build for a request and answers a question without a tool', { skip: !LIVE && 'set SKYSPELL_LIVE=1 and OPENAI_API_KEY to run against the real model' }, async () => {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-live-')), 'c.json')
  fs.writeFileSync(file, JSON.stringify({ state_dir: path.dirname(file) }))
  const cfg = loadConfig(file)
  const P = conductorConfig(cfg, {}, L => L === cfg.voices.openai)
  const ask = text => streamTools(P, process.env.OPENAI_API_KEY, [{ role: 'system', content: CONDUCTOR_INSTRUCTIONS }, { role: 'user', content: text }], chatTools(TOOLS))
  const a = await ask('Turn this into a todo list with due dates and a filter for overdue items.')
  assert.ok(a.calls.some(c => c.name === 'build' || c.name === 'quick_edit'), JSON.stringify(a.calls))
  const b = await ask('Which font size reads well on a phone for body text?')
  assert.equal(b.calls.length, 0, JSON.stringify(b.calls)); assert.ok(b.text.trim().length > 0)
  const usd = [a, b].reduce((s, r) => s + ((r.usage?.prompt_tokens || 0) * P.usd_per_mtok_in + (r.usage?.completion_tokens || 0) * P.usd_per_mtok_out) / 1e6, 0)
  console.log(`live conductor: ${JSON.stringify([a.usage, b.usage])}, about $${usd.toFixed(5)}`)
})
