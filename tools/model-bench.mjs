#!/usr/bin/env node
// Edit model bake-off: for each candidate, a server with that model in its tier, the tier's real-model scenarios
// played in one headless browser, and a row of results: first token, first edit, time on screen, clean edits,
// whole-file fallbacks, repairs, checks passed, cost per edit. This spends money: each candidate's calls are real.
//   PLAYWRIGHT_CORE=... node tools/model-bench.mjs --candidates candidates.json --config base-config.json
//     [--browser firefox] [--repeat 1] [--only label,label] [--scenarios name,name] [--out results.json]
// candidates.json: [{ "label", "tier": "builder" | "instant" | "first-strong" | "first-builder", "model", "base_url",
//   "api_key_cmd" | "api_key_env", "provider", "usd_per_mtok_in", "usd_per_mtok_out", "reasoning_effort"?, "extra"?,
//   "effort"? }]
// A builder candidate fills both tiers (every edit goes to it) and plays the builder scenarios; an instant candidate
// fills the instant tier and plays the instant scenarios.
// A "present-builder" candidate plays the three answer-shown-next-to-a-spoken-one scenarios (present: true) on the builder
// at `effort` (escalate.present_effort), through the same path. A first-version candidate is measured through the setting that picks it (escalate.first_render and its effort): a
// "first-strong" candidate fills the strong tier at `effort` (escalate.first_render_effort; "off", "low", "medium",
// "high" or absent for the tier's own), a "first-builder" candidate the builder tier at `effort`
// (escalate.first_render_builder_effort). Both play the first-version scenarios of tools/bench-scenarios (the first
// request of a blank app: a tic-tac-toe game, a live-data weather and packing-list app, a sign-up form), with the
// router and the automatic retry off, so each row is the first version alone. The row also carries the reasoning
// tokens the host billed.
// A "preset" candidate fills every code tier (instant, builder, strong, repair) and plays the bake-off scenarios of
// tools/bench-scenarios (bake-*: a first version and two follow-up edits each, with the router and the automatic retry
// off), so every call of the build path is that one model; its first versions run at `effort`
// (escalate.first_render_builder_effort), or at the tier's own setting when it is absent. --shots <dir> saves a
// screenshot of each scenario's final page.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EDIT_NAMES } from '../src/live/hub.ts'
import { loadConfig, makeServer } from '../src/server/server.ts'
import { launch, runScenario } from './browser-replay.mjs'
import { loadScenario } from '../src/live/scenario-driver.ts'

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d }
const SC = path.join(import.meta.dirname, '..', 'scenarios')
const BSC = path.join(import.meta.dirname, 'bench-scenarios')
const FIRST = ['first-ttt', 'first-weather', 'first-form']
const PRESENT = ['present-weather', 'present-currency', 'present-holidays']
const BAKE = ['bake-tip', 'bake-kanban', 'bake-game', 'bake-table']
const SETS = { preset: BAKE, builder: ['tic-tac-toe', 'todo'], instant: ['instant-set'], 'first-strong': FIRST, 'first-builder': FIRST, 'present-builder': PRESENT }
const cands = JSON.parse(fs.readFileSync(arg('candidates'), 'utf8'))
const baseCfg = arg('config') ? JSON.parse(fs.readFileSync(arg('config'), 'utf8')) : {}
const repeat = +arg('repeat', '1')
const only = arg('only') ? new Set(arg('only').split(',')) : null
if (arg('scenarios')) for (const t of Object.keys(SETS)) SETS[t] = SETS[t].filter(n => arg('scenarios').split(',').includes(n))
const median = a => { if (!a.length) return null; const b = [...a].sort((x, y) => x - y); const m = b.length >> 1; return b.length % 2 ? b[m] : Math.round((b[m - 1] + b[m]) / 2) }

const browser = await launch(arg('browser', 'firefox'))
const rows = []
try {
  for (const c of cands) {
    if (only && !only.has(c.label)) continue
    const state = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-bench-'))
    const file = path.join(state, 'config.json')
    const tier = { ...c }; delete tier.label; delete tier.tier; delete tier.effort
    const preset = c.tier === 'preset'
    const first = c.tier.startsWith('first-') || c.tier === 'present-builder' || preset
    const tiers = preset ? { instant: tier, builder: tier, strong: tier, repair: tier } : first ? { builder: baseCfg.code_tiers?.builder || tier, instant: baseCfg.code_tiers?.instant || tier, [c.tier === 'first-strong' ? 'strong' : 'builder']: tier }
      : c.tier === 'builder' ? { builder: tier, instant: tier } : { instant: tier, builder: baseCfg.code_tiers?.builder || tier }
    const escalate = first ? { first_render: c.tier === 'first-strong' ? 'strong' : 'builder', ...(c.tier === 'present-builder' ? { present_effort: c.effort ?? 'off', present_watch_s: 0 } : {}), auto_retry: false, fast_first_token_s: 0, strong_first_token_s: 0,
      ...(c.tier === 'first-strong' ? { first_render_effort: c.effort ?? null } : { first_render_builder_effort: c.effort ?? null }) } : undefined
    fs.writeFileSync(file, JSON.stringify({ ...baseCfg, listen: { host: '127.0.0.2', port: 0 }, state_dir: state, cwd: baseCfg.cwd || '.', require_identity: false,
      ...(first ? { router: false, escalate } : {}), code_tiers: tiers }))
    const cfg = loadConfig(file)
    if (baseCfg.cwd) cfg.cwd = baseCfg.cwd
    const server = makeServer(cfg)
    await new Promise(r => server.listen(0, '127.0.0.2', r))
    const url = `http://127.0.0.2:${server.address().port}/`
    const runs = []
    for (const name of SETS[c.tier]) for (let i = 0; i < repeat; i++) {
      const sc = loadScenario(path.join(first ? BSC : SC, `${name}.json`))
      sc.edit_model = 'real'
      for (const st of sc.steps) delete st.stub
      let r
      const shot = arg('shots') ? path.join(arg('shots'), `${c.label.replace(/[^\w.-]+/g, '_')}-${name}-${i + 1}.png`) : null
      try { r = await runScenario(browser, sc, { url, timeoutMs: 6 * 60000, shot }) }
      catch (e) { r = { error: e.message, results: [], checks: [], summary: {} } }
      runs.push({ scenario: name, ...r })
      console.log(`${c.label} ${name}: checks ${r.checks?.filter(x => x.ok).length}/${r.checks?.length}, ${JSON.stringify(r.summary?.rendered_ms || r.error)}`)
      for (const x of (r.results || []).filter(x => EDIT_NAMES.has(x.name) && x.t)) console.log(`   first token ${x.t.first_token_ms} ms, on screen ${x.t.rendered_ms} ms, $${x.usd}, ${x.tokens_out} tokens out, reasoning billed ${x.t.reasoning_tokens ?? 0}, ${x.t.provider || '?'}, ${x.ok ? 'ok' : 'FAILED'}${x.t.repair ? ', repaired' : ''}${x.t.fallback ? ', fallback' : ''}`)
      for (const x of r.checks || []) if (!x.ok) console.log(`   FAIL ${x.name} (${x.detail || ''})`)
    }
    const edits = runs.flatMap(r => (r.results || []).filter(x => EDIT_NAMES.has(x.name) && !x.duplicate && x.t))
    const pick = k => edits.map(e => e.t[k]).filter(x => typeof x === 'number')
    const checks = runs.flatMap(r => r.checks || [])
    const row = {
      label: c.label, tier: c.tier, model: c.model, runs: runs.length,
      first_token_ms: median(pick('first_token_ms')), first_edit_ms: median(pick('first_edit_ms')),
      on_screen_ms: median(pick('rendered_ms')), on_screen_worst_ms: Math.max(0, ...pick('rendered_ms')),
      edits: edits.length, ok: edits.filter(e => e.ok).length, fallbacks: edits.filter(e => e.t.fallback).length, repairs: edits.filter(e => e.t.repair).length,
      checks: `${checks.filter(x => x.ok).length}/${checks.length}`,
      usd: +edits.reduce((a, e) => a + (e.usd || 0), 0).toFixed(5),
      usd_per_edit: edits.length ? +(edits.reduce((a, e) => a + (e.usd || 0), 0) / edits.length).toFixed(5) : null,
      reasoning_tokens: edits.reduce((a, e) => a + (e.t.reasoning_tokens || 0), 0), provider: [...new Set(edits.map(e => e.t.provider).filter(Boolean))].join(','),
      scenarios_all_checks: runs.filter(r => r.checks?.length && r.checks.every(x => x.ok)).length,
    }
    rows.push({ ...row, detail: runs.map(r => ({ scenario: r.scenario, summary: r.summary, checks: r.checks, results: r.results })) })
    console.log(JSON.stringify(row))
    if (arg('out')) fs.writeFileSync(arg('out'), JSON.stringify({ at: new Date().toISOString(), rows }, null, 1))   // after each candidate
    server.shutdown?.()
    await new Promise(r => setTimeout(r, 1800))
    server.close()
  }
} finally { await browser.close() }
if (arg('out')) fs.writeFileSync(arg('out'), JSON.stringify({ at: new Date().toISOString(), rows }, null, 1))
process.exit(0)
