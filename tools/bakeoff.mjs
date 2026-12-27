#!/usr/bin/env node
// The target bake-off: every real-model scenario on every target, with the configured edit models (both tiers),
// several runs, one at a time, in one headless browser against one in-process server. Targets are interleaved
// within each round, so a slow minute at a model host falls on all of them alike. This spends money.
//   PLAYWRIGHT_CORE=... node tools/bakeoff.mjs --config base-config.json --out results.json
//     [--runs 3] [--targets react,alpine,hotwire,preact,plain] [--scenarios a,b] [--browser firefox] [--summary results.json]
// --summary only reads a results file and prints the tables.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { EDIT_NAMES } from '../src/live/hub.ts'
import { loadScenario } from '../src/live/scenario-driver.ts'

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d }
const SC = path.join(import.meta.dirname, '..', 'scenarios')
export const BAKEOFF = ['tic-tac-toe', 'todo', 'counter-timer', 'form', 'instant-set', 'live-board', 'live-todo', 'undo-chain', 'size-50', 'size-300', 'size-1000']
const median = a => { if (!a.length) return null; const b = [...a].sort((x, y) => x - y); const m = b.length >> 1; return b.length % 2 ? b[m] : Math.round((b[m - 1] + b[m]) / 2) }
const pct = (a, p) => { if (!a.length) return null; const b = [...a].sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.floor(p * b.length))] }

// one row per target from the raw runs
export function aggregate(runs) {
  const by = {}
  for (const r of runs) (by[r.target] ||= []).push(r)
  const rows = {}
  for (const [target, rs] of Object.entries(by)) {
    const edits = rs.flatMap(r => (r.results || []).filter(x => EDIT_NAMES.has(x.name) && !x.duplicate && x.t))
    const pick = (k, es = edits) => es.map(e => e.t[k]).filter(x => typeof x === 'number')
    const checks = rs.flatMap(r => r.checks || [])
    const state = checks.filter(c => /state kept/.test(c.name))
    const stage = (k, es) => ({ median: median(pick(k, es)), p90: pct(pick(k, es), 0.9), worst: pick(k, es).length ? Math.max(...pick(k, es)) : null })
    const tier = name => { const es = edits.filter(e => e.t.tier === name); return { edits: es.length, first_token: stage('first_token_ms', es), first_paint: stage('first_paint_ms', es), on_screen: stage('rendered_ms', es) } }
    const size = Object.fromEntries([50, 300, 1000].map(n => { const es = rs.filter(r => r.scenario === `size-${n}`).flatMap(r => (r.results || []).filter(x => EDIT_NAMES.has(x.name) && x.t)); return [n, { edits: es.length, on_screen: median(pick('rendered_ms', es)), first_paint: median(pick('first_paint_ms', es)), tokens_out: median(es.map(e => e.tokens_out).filter(x => typeof x === 'number')), ok: es.filter(e => e.ok).length }] }))
    rows[target] = {
      target, runs: rs.length, errors: rs.filter(r => r.error).length,
      edits: edits.length, edits_ok: edits.filter(e => e.ok).length,
      first_token: stage('first_token_ms'), first_paint: stage('first_paint_ms'), model_done: stage('model_done_ms'), applied: stage('applied_ms'), on_screen: stage('rendered_ms'),
      tokens_out: { median: median(edits.map(e => e.tokens_out).filter(x => typeof x === 'number')), mean: Math.round(edits.reduce((a, e) => a + (e.tokens_out || 0), 0) / Math.max(1, edits.length)) },
      checks: `${checks.filter(c => c.ok).length}/${checks.length}`, checks_ok: checks.filter(c => c.ok).length, checks_n: checks.length,
      state_kept: `${state.filter(c => c.ok).length}/${state.length}`,
      repairs: edits.filter(e => e.t.repair).length, fallbacks: edits.filter(e => e.t.fallback).length, failed: edits.filter(e => !e.ok).length,
      usd: +edits.reduce((a, e) => a + (e.usd || 0), 0).toFixed(4), usd_per_edit: +(edits.reduce((a, e) => a + (e.usd || 0), 0) / Math.max(1, edits.length)).toFixed(5),
      by_tier: { instant: tier('instant'), builder: tier('builder') },
      by_scenario: Object.fromEntries([...new Set(rs.map(r => r.scenario))].map(s => { const x = rs.filter(r => r.scenario === s); const c = x.flatMap(r => r.checks || []); const es = x.flatMap(r => (r.results || []).filter(e => EDIT_NAMES.has(e.name) && e.t)); return [s, { checks: `${c.filter(k => k.ok).length}/${c.length}`, on_screen: median(pick('rendered_ms', es)), failed: es.filter(e => !e.ok).length }] })),
      size,
    }
  }
  return rows
}

const s = ms => (ms == null ? '-' : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${ms} ms`)
export function tables(rows) {
  const T = Object.values(rows)
  const L = []
  L.push('| Target | First token | First change on screen | Model done | On screen, median | On screen, p90 | On screen, worst | Output tokens per edit (median) | Checks passed | State kept | Edits failed | Repairs | Whole-document fallbacks | Cost per edit |')
  L.push('| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |')
  for (const r of T) L.push(`| ${r.target} | ${s(r.first_token.median)} | ${s(r.first_paint.median)} | ${s(r.model_done.median)} | ${s(r.on_screen.median)} | ${s(r.on_screen.p90)} | ${s(r.on_screen.worst)} | ${r.tokens_out.median} | ${r.checks} | ${r.state_kept} | ${r.failed}/${r.edits} | ${r.repairs} | ${r.fallbacks} | $${r.usd_per_edit.toFixed(4)} |`)
  L.push('', '| Target | Instant tier: edits, first change, on screen (median / worst) | Builder tier: edits, first change, on screen (median / worst) |', '| --- | --- | --- |')
  for (const r of T) { const i = r.by_tier.instant, b = r.by_tier.builder; L.push(`| ${r.target} | ${i.edits}, ${s(i.first_paint.median)}, ${s(i.on_screen.median)} / ${s(i.on_screen.worst)} | ${b.edits}, ${s(b.first_paint.median)}, ${s(b.on_screen.median)} / ${s(b.on_screen.worst)} |`) }
  L.push('', '| Target | ~50 lines: on screen, tokens | ~300 lines | ~1,000 lines |', '| --- | --- | --- | --- |')
  for (const r of T) L.push(`| ${r.target} | ${[50, 300, 1000].map(n => `${s(r.size[n].on_screen)}, ${r.size[n].tokens_out ?? '-'} tok (${r.size[n].ok}/${r.size[n].edits} ok)`).join(' | ')} |`)
  const scen = [...new Set(T.flatMap(r => Object.keys(r.by_scenario)))]
  L.push('', `| Scenario | ${T.map(r => r.target).join(' | ')} |`, `| --- | ${T.map(() => '---').join(' | ')} |`)
  for (const sc of scen) L.push(`| ${sc} | ${T.map(r => { const x = r.by_scenario[sc]; return x ? `${x.checks}, ${s(x.on_screen)}` : '-' }).join(' | ')} |`)
  return L.join('\n')
}

if (process.argv[1] && path.resolve(process.argv[1]) === import.meta.filename) {
  if (arg('summary')) {
    const d = JSON.parse(fs.readFileSync(arg('summary'), 'utf8'))
    console.log(tables(aggregate(d.runs)))
    process.exit(0)
  }
  const { loadConfig, makeServer } = await import('../src/server/server.ts')
  const { launch, runScenario } = await import('./browser-replay.mjs')
  const targets = (arg('targets') || 'react,alpine,hotwire,preact,plain').split(',')
  const names = arg('scenarios') ? arg('scenarios').split(',') : BAKEOFF
  const runsN = +arg('runs', '3')
  const out = arg('out')
  const base = arg('config') ? JSON.parse(fs.readFileSync(arg('config'), 'utf8')) : {}
  const state = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-bakeoff-'))
  const file = path.join(state, 'config.json')
  fs.writeFileSync(file, JSON.stringify({ ...base, listen: { host: '127.0.0.2', port: 0 }, state_dir: state, require_identity: false, keep_sessions: 5000, daily_usd: +arg('daily-usd', '4') }))
  console.log(`transcripts: ${state}/sessions`)
  const cfg = loadConfig(file)
  if (base.cwd) cfg.cwd = base.cwd
  const server = makeServer(cfg)
  await new Promise(r => server.listen(0, '127.0.0.2', r))
  const url = `http://127.0.0.2:${server.address().port}/`
  const browser = await launch(arg('browser', 'firefox'))
  const runs = []
  const save = () => out && fs.writeFileSync(out, JSON.stringify({ at: new Date().toISOString(), tiers: { instant: cfg.code_tiers.instant.model, builder: cfg.code_tiers.builder.model }, runs }, null, 1))
  try {
    for (let i = 1; i <= runsN; i++) for (const name of names) for (const target of targets) {
      const sc = loadScenario(path.join(SC, `${name}.json`))
      sc.edit_model = 'real'; sc.target = target
      for (const st of sc.steps) delete st.stub
      let r
      const t0 = Date.now()
      try { r = await runScenario(browser, sc, { url, timeoutMs: 8 * 60000 }) } catch (e) { r = { error: e.message, results: [], checks: [], summary: {} } }
      runs.push({ run: i, scenario: name, target, wall_ms: Date.now() - t0, ...r })
      const c = r.checks || []
      console.log(`run ${i} ${name} ${target}: checks ${c.filter(x => x.ok).length}/${c.length}, on screen ${JSON.stringify(r.summary?.rendered_ms || r.error)}, $${r.summary?.usd ?? 0}`)
      for (const x of c) if (!x.ok) console.log(`   FAIL ${x.name} (${(x.detail || '').slice(0, 160)})`)
      save()
    }
  } finally { await browser.close(); server.shutdown?.(); await new Promise(r => setTimeout(r, 2000)); server.close() }
  console.log(tables(aggregate(runs)))
  process.exit(0)
}
