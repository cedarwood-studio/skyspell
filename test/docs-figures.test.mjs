// The figures README.md and docs/run-it.md give for what Skyspell costs, held to the tool's own price table and settings,
// so a price, a default or the day the table was read cannot change without the docs failing here. Each figure is worked
// out the way the start-up line works it out (describeStart, src/pipeline/estimates.ts), at the prices of PRICES_READ.
// When this fails: the table or a default changed. Write the new figure (and the new date) into the doc this names.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadConfig, describeStart } from '../src/server/server.ts'
import { DEFAULTS, VOICE_DEFAULTS, PRICES_READ } from '../src/config/defaults.ts'
import { userDirs } from '../src/config/paths.ts'
import { KEY_ENVS } from '../src/config/settings.ts'
import { money } from '../src/pipeline/estimates.ts'

const ROOT = path.join(import.meta.dirname, '..')
const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8')
const tmp = p => fs.mkdtempSync(path.join(os.tmpdir(), p))
const NOKEYS = Object.fromEntries(Object.values(KEY_ENVS).flat().map(k => [k, null]))
const withEnv = (vars, fn) => {
  const old = {}
  for (const k of Object.keys(vars)) { old[k] = process.env[k]; if (vars[k] == null) delete process.env[k]; else process.env[k] = vars[k] }
  try { return fn() } finally { for (const [k, v] of Object.entries(old)) { if (v == null) delete process.env[k]; else process.env[k] = v } }
}
const dirs = userDirs({ platform: 'linux', env: {}, home: tmp('skyspell-docs-home-') })
// what a start on these keys says, and its hour, worked out on the day the test runs as the start-up line works it out: a
// dated price change in the table that reaches these setups fails here on the day it takes effect, not silently. (The
// example command is the clone's, as the docs show it.)
const startWith = keys => withEnv({ ...NOKEYS, ...keys }, () => describeStart(loadConfig(null, { dirs, env: process.env }), 'npm start'))
const SETUPS = {
  google: { GEMINI_API_KEY: 'AIza-DOCS-0001-abcdef' },
  googleOpenRouter: { GEMINI_API_KEY: 'AIza-DOCS-0001-abcdef', OPENROUTER_API_KEY: 'sk-or-DOCS-0002-abcdef' },
  openrouter: { OPENROUTER_API_KEY: 'sk-or-DOCS-0002-abcdef' },
  openai: { OPENAI_API_KEY: 'sk-openai-DOCS-0003' },
  openaiOpenRouter: { OPENAI_API_KEY: 'sk-openai-DOCS-0003', OPENROUTER_API_KEY: 'sk-or-DOCS-0002-abcdef' },
}
const hour = k => startWith(SETUPS[k]).hour_usd
// PRICES_READ written out as the README writes a day: December 25, 2026
const inWords = iso => new Date(`${iso}T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

test('docs/run-it.md: the start-up lines it shows are what a start on those keys says', () => {
  const doc = read('docs/run-it.md')
  for (const k of ['google', 'googleOpenRouter']) {
    const { summary } = startWith(SETUPS[k])
    assert.ok(doc.includes(`\n${summary}\n`), `docs/run-it.md should show, for ${k}:\n${summary}`)
  }
  const none = startWith({})
  assert.ok(doc.includes(`\n${none.summary}\n`), `docs/run-it.md should show, with no key:\n${none.summary}`)
})

test('docs/run-it.md: the cost table is the start-up line\'s hour for each setup, at the date the table was read', () => {
  const doc = read('docs/run-it.md')
  assert.ok(doc.includes(`| Setup | An hour, at the prices of ${PRICES_READ} |`), `the table's heading names ${PRICES_READ}`)
  const rows = { google: 'Google key alone', googleOpenRouter: 'Google key and OpenRouter key', openrouter: 'OpenRouter key alone', openai: 'OpenAI key alone', openaiOpenRouter: 'OpenAI and OpenRouter keys' }
  for (const [k, label] of Object.entries(rows)) {
    const row = doc.split('\n').find(l => l.startsWith(`| ${label} (`) || l.startsWith(`| ${label} |`))
    assert.ok(row, `a row for ${label}`)
    assert.ok(row.endsWith(`| about ${money(hour(k))} |`), `${label}: about ${money(hour(k))}, the row says: ${row}`)
  }
})

test('README.md: what it costs, held to the price table, the voice prices and the daily stop', () => {
  const doc = read('README.md')
  const part = doc.slice(doc.indexOf('## What it costs'), doc.indexOf('## Where your data goes'))
  assert.ok(part.includes(`estimated from the tool's price table on ${inWords(PRICES_READ)}`), `the hour estimate names the day the table was read (${inWords(PRICES_READ)})`)
  assert.ok(part.includes(`about ${money(hour('google'))} on a Google key alone`), `a Google key alone: about ${money(hour('google'))}`)
  assert.ok(part.includes(`With an OpenRouter key added for building, about ${money(hour('googleOpenRouter'))}`), `Google and OpenRouter: about ${money(hour('googleOpenRouter'))}`)
  // (GPT Live, in round figures: to the dollar with building on OpenRouter, to ten cents on an OpenAI key alone)
  assert.ok(part.includes(`an hour on it is about $${Math.round(hour('openaiOpenRouter'))} with building on OpenRouter`), `GPT Live and OpenRouter: about $${Math.round(hour('openaiOpenRouter'))}`)
  assert.ok(part.includes(`about $${(Math.round(hour('openai') * 10) / 10).toFixed(2)} on an OpenAI key alone`), `an OpenAI key alone: about $${(Math.round(hour('openai') * 10) / 10).toFixed(2)}`)
  // the voices' prices per minute, as the table has them
  const G = VOICE_DEFAULTS.google, O = VOICE_DEFAULTS.openai
  assert.equal(G.usd_per_min_in, 0.005, 'README: "about half a cent a minute for what it hears"')
  assert.ok(Math.abs(G.usd_per_min_out - 0.02) <= 0.0025, 'README: "about two cents a minute for what it says"')
  assert.ok(part.includes('about half a cent a minute for what it hears and about two cents a minute for what it says'))
  assert.equal(O.usd_per_min, 0.05, 'README: GPT Live "billed by the session minute, about five cents"')
  assert.ok(part.includes('billed by the session minute, about five cents'))
  // the daily stop
  assert.ok(part.includes(`A daily spending stop is on by default: ${money(DEFAULTS.daily_usd)} a day`), `the daily stop: ${money(DEFAULTS.daily_usd)}`)
  // the dated price change the table carries for Google's main Flash model
  const change = [...read('src/config/presets.ts').matchAll(/'(gemini-[\w.-]*flash)': \{[^\n]*from: '(\d{4}-\d\d-\d\d)'/g)].map(m => m[2])
  assert.ok(change.length > 0, 'the presets carry a dated price change for a Flash model')
  for (const d of new Set(change)) assert.ok(part.includes(`on ${inWords(d)}`), `the README names the day the Flash price changes: ${inWords(d)}`)
})

test('docs/how-it-works.md: the vision tier it prices a picture on is the default on an OpenRouter key', () => {
  const cfg = withEnv({ ...NOKEYS, ...SETUPS.googleOpenRouter }, () => loadConfig(null, { dirs, env: process.env }))
  // the model as the doc names it: anthropic/claude-sonnet-5.5 is "Claude Sonnet 5.5"
  const named = cfg.code_tiers.vision.model.split('/').pop().split('-').map(w => w.replace(/^./, c => c.toUpperCase())).join(' ')
  assert.ok(read('docs/how-it-works.md').includes(`with the default ${named} on OpenRouter, at its price as of`), `the picture's cost is priced on ${named}, and dated`)
})

// The helpers' cost note in the README (the thinking tool and the background team, built in): their caps, their default
// models' prices from the price table, and what a search is counted at
test('README.md: the helpers\' caps, their models\' prices and the search figure are the code\'s', async () => {
  const { THINK_DEFAULTS } = await import('../src/agents/think.ts')
  const { TEAM_DEFAULTS } = await import('../src/agents/team.ts')
  const { AGENT_MODELS } = await import('../src/server/helpers.ts')
  const { USD_PER_SEARCH } = await import('../src/agents/research.ts')
  const doc = read('README.md')
  const part = doc.slice(doc.indexOf('- The two helpers count against the same stop'), doc.indexOf('## Where your data goes'))
  assert.ok(part.length > 100, 'the README has the helpers\' cost note')
  assert.ok(part.includes(`at most $${THINK_DEFAULTS.max_usd.toFixed(2)} for one question`), `the thinking tool's cap: $${THINK_DEFAULTS.max_usd}`)
  assert.ok(part.includes(`$${TEAM_DEFAULTS.max_usd.toFixed(2)} for one background job`), `the team's cap: $${TEAM_DEFAULTS.max_usd}`)
  const usd = n => `$${n.toFixed(2)}`
  for (const p of ['google', 'openai']) {
    const M = AGENT_MODELS[p]
    assert.ok(part.includes(`\`${M.model}\`, ${usd(M.usd_per_mtok_in)} per million tokens in`) || part.includes(`\`${M.model}\`, ${usd(M.usd_per_mtok_in)} in`), `${p}: ${M.model} at ${usd(M.usd_per_mtok_in)} in`)
    assert.ok(part.includes(`${usd(M.usd_per_mtok_out)} out`), `${p}: ${usd(M.usd_per_mtok_out)} out`)
  }
  assert.ok(part.includes(`\`${AGENT_MODELS.openrouter.model}\`, at the charge OpenRouter reports`))
  assert.ok(part.includes(`assumed $${USD_PER_SEARCH}`), `a search at $${USD_PER_SEARCH}`)
})
