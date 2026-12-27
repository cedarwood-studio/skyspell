#!/usr/bin/env node
// Scores the router (src/pipeline/router.ts) on the labelled cases (tools/router-cases.json) with a real model, and times it.
// This spends money (about $0.0002 a case on DeepSeek V4.1 Flash).
//   node tools/router-eval.mjs --config config.json [--model <id>] [--runs 1] [--only build|change] [--json out.json]
// --model overrides code_tiers.router.model (same host and key). Prints a confusion table per input kind, the cases it
// got wrong, and the time to the first action (what a direct build waits for) and to the end of the answer.
import fs from 'node:fs'
import path from 'node:path'
import { loadConfig, readKey } from '../src/server/server.ts'
import { streamChat, costOf } from '../src/pipeline/models.ts'
import { ROUTER_SYSTEM, routerPrompt, RouterParser } from '../src/pipeline/router.ts'

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d }
const cfg = loadConfig(arg('config'))
const P = { ...cfg.code_tiers.router, ...(arg('model') ? { model: arg('model') } : {}) }
if (arg('reasoning') === 'off') P.extra = { ...P.extra, reasoning: { enabled: false } }
if (arg('provider-extra')) P.extra = { ...P.extra, ...JSON.parse(arg('provider-extra')) }
const data = JSON.parse(fs.readFileSync(arg('cases', path.join(import.meta.dirname, 'router-cases.json')), 'utf8'))
const runs = +arg('runs', '1')
const key = readKey(cfg, P)
if (!key) { console.error('no key for the router model'); process.exit(2) }

const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.floor((s.length - 1) / 2)] : null }
const pct = (a, p) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[Math.min(s.length - 1, Math.floor(s.length * p))] : null }

// the class an answer falls in, and whether its ids are right
function score(c, actions) {
  const e = c.expect
  const running = (c.work || []).map(w => w.id)
  const cancels = actions.filter(a => a.action === 'cancel')
  const cancelIds = new Set(cancels.flatMap(a => (a.all ? running : a.ids)))
  if (c.kind === 'build') {
    const v = actions.find(a => ['direct', 'quick', 'hand_off'].includes(a.action))
    const got = v ? v.action : (actions.some(a => a.action === 'none') ? 'none' : 'nothing')
    const want = e.verdict
    const okVerdict = got === want || (c.accept || []).includes(got)
    const wantCancel = new Set(e.cancel || [])
    const okCancel = [...wantCancel].every(x => cancelIds.has(x)) && [...cancelIds].every(x => wantCancel.has(x))
    return { want, got, ok: okVerdict && okCancel, why: okCancel ? '' : `cancelled ${[...cancelIds].join(',') || 'nothing'}` }
  }
  const main = actions.find(a => ['cancel', 'undo', 'amend'].includes(a.action)) || actions.find(a => a.action === 'none')
  const got = main ? main.action : 'nothing'
  const want = e.change
  let ok = got === want, why = ''
  if (ok && want === 'cancel') {
    const ids = e.ids === 'all' ? running : e.ids
    const accAll = c.accept_all || e.ids === 'all'
    ok = (ids.every(x => cancelIds.has(x)) && [...cancelIds].every(x => ids.includes(x))) || (accAll && cancels.some(a => a.all))
    if (!ok) why = `cancelled ${[...cancelIds].join(',')}`
  }
  if (ok && want === 'undo') { const u = actions.find(a => a.action === 'undo'); ok = !u.id || u.id === e.ids[0]; if (!ok) why = `undo ${u.id}` }
  if (ok && want === 'amend') {
    const a = actions.find(x => x.action === 'amend')
    ok = a.id === e.ids[0] && (!e.mention || new RegExp(e.mention, 'i').test(a.instruction))
    if (!ok) why = `amend ${a.id}: ${a.instruction}`
  }
  return { want, got, ok, why }
}

const rows = []
let usd = 0
for (let r = 0; r < runs; r++) {
  for (const [i, c] of data.cases.entries()) {
    if (arg('only') && c.kind !== arg('only')) continue
    const app = data.apps[c.app]
    const prompt = routerPrompt({ kind: c.kind, words: c.words, heard: c.heard || '', outline: app.outline, lines: app.lines, target: app.target, pointed: c.pointed || [], work: c.work || [], landed: c.landed || [] })
    let text = '', firstAction = null
    const t0 = performance.now()
    const parser = new RouterParser(() => { if (firstAction == null) firstAction = Math.round(performance.now() - t0) })
    let res
    try { res = await streamChat(P, key, [{ role: 'system', content: ROUTER_SYSTEM }, { role: 'user', content: prompt }], d => { text += d; parser.feed(d) }) }
    catch (e) { rows.push({ i, kind: c.kind, words: c.words, error: e.message.slice(0, 200) }); continue }
    const actions = parser.end()
    if (firstAction == null) firstAction = Math.round(performance.now() - t0)
    const cost = costOf(cfg, res.usage, P); usd += cost
    const s = score(c, actions)
    rows.push({ i, kind: c.kind, words: c.words, ...s, first_action_ms: firstAction, first_token_ms: res.first_token_ms, total_ms: res.model_ms, text: text.trim().slice(0, 600), usd: cost })
    process.stderr.write(s.ok ? '.' : 'x')
  }
}
process.stderr.write('\n')

for (const kind of ['build', 'change']) {
  const R = rows.filter(x => x.kind === kind && !x.error)
  if (!R.length) continue
  const classes = [...new Set([...R.map(x => x.want), ...R.map(x => x.got)])]
  console.log(`\n${kind === 'build' ? 'build requests' : 'change of mind'}: ${R.filter(x => x.ok).length}/${R.length} right (rows: expected, columns: answered)`)
  console.log(['expected \\ got', ...classes].map(s => s.padEnd(14)).join(''))
  for (const w of classes) {
    const row = R.filter(x => x.want === w)
    if (!row.length) continue
    console.log([w, ...classes.map(g => String(row.filter(x => x.got === g).length))].map(s => s.padEnd(14)).join(''))
  }
  const firsts = R.map(x => x.first_action_ms), totals = R.map(x => x.total_ms)
  console.log(`time to the first action: median ${median(firsts)} ms, p90 ${pct(firsts, 0.9)} ms; whole answer: median ${median(totals)} ms`)
  if (kind === 'build') { const d = R.filter(x => x.got === 'direct' || x.got === 'quick').map(x => x.first_action_ms); console.log(`added before a direct build starts (first action, direct and quick answers): median ${median(d)} ms, p90 ${pct(d, 0.9)} ms`) }
}
const wrong = rows.filter(x => x.error || !x.ok)
if (wrong.length) { console.log('\nwrong:'); for (const w of wrong) console.log(`- [${w.kind}] "${w.words}": expected ${w.want}, got ${w.got}${w.why ? ` (${w.why})` : ''}${w.error ? ` ERROR ${w.error}` : ''} | ${String(w.text || '').replace(/\n/g, ' / ').slice(0, 220)}`) }
console.log(`\nmodel ${P.model}; ${rows.length} answers; $${usd.toFixed(4)}`)
if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify({ model: P.model, rows, usd }, null, 1))
