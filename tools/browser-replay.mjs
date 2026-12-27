#!/usr/bin/env node
// Plays a scenario (or a saved session transcript) against a running server and a real page, in one headless
// browser, as the live model would: the page is opened, the replay driver on the server sends the scenario's calls
// through the hub, and the summary (per stage median and worst, per tier, checks) is printed.
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core node tools/browser-replay.mjs scenarios/tic-tac-toe.json
//     [--url http://127.0.0.2:8793/] [--config config.json] [--browser firefox|chromium] [--edit-model stub|real]
//     [--repeat 1] [--json out.json] [--target react|alpine|hotwire|preact]
// --edit-model real ignores the scenario's canned replies and calls the configured models (this spends money).
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { loadScenario } from '../src/live/scenario-driver.ts'

const arg = (n, d) => { const i = process.argv.indexOf(`--${n}`); return i > 0 ? process.argv[i + 1] : d }
const url = arg('url', 'http://127.0.0.2:8793/')
const cfg = arg('config') ? JSON.parse(fs.readFileSync(arg('config'), 'utf8')) : {}
const headers = cfg.require_identity ? { [cfg.identity_header || 'Tailscale-User-Login']: (cfg.allowed_logins || [])[0] || 'replay' } : {}
const repeat = +arg('repeat', '1')

// args (Chromium) and firefoxUserPrefs: more of either, for a test that needs the browser set up (a name that points at this machine)
export async function launch(which = 'firefox', { fakeMedia = false, args = [], firefoxUserPrefs = {} } = {}) {
  const pwPath = process.env.PLAYWRIGHT_CORE
  const pw = pwPath ? await import(pathToFileURL(path.join(pwPath, 'index.mjs')).href) : await import('playwright-core')
  const B = pw[which] || pw.default[which]
  // fakeMedia: a stand-in microphone that needs no permission prompt (for tests of Talk and Mute)
  const media = !fakeMedia ? {} : which === 'firefox' ? { firefoxUserPrefs: { 'media.navigator.streams.fake': true, 'media.navigator.permission.disabled': true } }
    : which === 'chromium' ? { args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'] } : {}
  // SKYSPELL_HEADED=1 (under xvfb-run) opens a headed browser: the only way to give a Firefox a real clipboard
  const extra = which === 'firefox' ? (Object.keys(firefoxUserPrefs).length ? { firefoxUserPrefs: { ...(media.firefoxUserPrefs || {}), ...firefoxUserPrefs } } : {}) : which === 'chromium' && args.length ? { args: [...(media.args || []), ...args] } : {}
  return B.launch({ headless: !process.env.SKYSPELL_HEADED, ...media, ...extra })
}

// one scenario in one page: returns the driver's summary, results and checks
// shot: a file to save a screenshot of the final page to; route: [pattern, handler] for Playwright's context.route, to answer
// an app's requests to the internet with a stand-in (a test's service that answers 404)
export async function runScenario(browser, sc, { url, headers = {}, timeoutMs = 10 * 60000, viewport = { width: 1200, height: 900 }, shot = null, route = null }) {
  const ctx = await browser.newContext({ extraHTTPHeaders: headers, viewport })
  if (route) await ctx.route(...route)
  const page = await ctx.newPage()
  const external = []
  page.on('request', r => { if (!r.url().startsWith(new URL(url).origin) && !r.url().startsWith('data:') && !r.url().startsWith('about:') && !r.url().startsWith('blob:')) external.push(r.url()) })
  page.on('pageerror', e => console.error('page error:', e.message))
  try {
    await page.goto(`${url}?mode=${sc.mode || 'code'}${sc.target ? `&target=${encodeURIComponent(sc.target)}` : ''}`)
    await page.waitForFunction(() => window.skyspell, null, { timeout: 30000 })
    if ((sc.mode || 'code') === 'code') await page.frameLocator('#canvas iframe').locator('#root').waitFor({ state: 'attached', timeout: 30000 })
    await page.waitForTimeout(300)
    await page.evaluate(s => { window.skyReplay = null; window.skyReplayError = null; window.skyspell.start({ driver: 'replay', scenario: s }) }, sc)
    await page.waitForFunction(() => window.skyReplay || window.skyReplayError, null, { timeout: timeoutMs, polling: 250 })
    const r = await page.evaluate(() => window.skyReplay || { error: window.skyReplayError, results: [], checks: [], summary: {} })
    if (shot) await page.screenshot({ path: shot }).catch(() => {})
    return { ...r, external }
  } finally { await ctx.close() }
}

const fmt = s => {
  const L = [`  edits ${s.edits}, failed ${s.failed}, duplicates dropped ${s.duplicates_dropped}, repairs ${s.repairs}, fallbacks ${s.fallbacks}${s.checks ? `, checks ${s.checks_passed}/${s.checks}` : ''}, $${s.usd}`]
  for (const k of ['first_token_ms', 'first_edit_ms', 'model_done_ms', 'applied_ms', 'compile_ms', 'paint_ms', 'page_roundtrip_ms', 'rendered_ms']) if (s[k]) L.push(`  ${k.padEnd(18)} median ${String(s[k].median).padStart(6)}  worst ${String(s[k].worst).padStart(6)}`)
  for (const [t, v] of Object.entries(s.by_tier || {})) L.push(`  tier ${t} (${v.model}): ${v.edits} edits, on screen median ${v.rendered_ms?.median ?? '-'} ms, worst ${v.rendered_ms?.worst ?? '-'} ms`)
  return L.join('\n')
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  const files = process.argv.slice(2).filter((a, i, all) => !a.startsWith('--') && !(all[i - 1] || '').startsWith('--'))
  if (!files.length) { console.error('usage: tools/browser-replay.mjs <scenario.json | session.jsonl>... [--url U] [--browser firefox|chromium] [--edit-model stub|real]'); process.exit(2) }
  const browser = await launch(arg('browser', 'firefox'))
  const all = []
  try {
    for (const f of files) for (let i = 0; i < repeat; i++) {
      const sc = loadScenario(f)
      if (arg('edit-model')) sc.edit_model = arg('edit-model')
      if (arg('target')) sc.target = arg('target')
      if (sc.edit_model === 'real') for (const st of sc.steps) delete st.stub
      const r = await runScenario(browser, sc, { url, headers })
      all.push({ scenario: sc.name || f, run: i + 1, ...r })
      console.log(`${sc.name || f} (run ${i + 1}, ${arg('browser', 'firefox')}, edit model ${sc.edit_model || 'real'})`)
      console.log(fmt(r.summary))
      for (const c of r.checks || []) console.log(`  check ${c.ok ? 'ok  ' : 'FAIL'} ${c.name}${c.ok ? '' : ` (${c.detail || ''})`}`)
      if (r.external.length) console.log(`  requests to other hosts: ${r.external.length}`)
    }
  } finally { await browser.close() }
  if (arg('json')) fs.writeFileSync(arg('json'), JSON.stringify(all, null, 1))
  process.exit(all.every(r => (r.checks || []).every(c => c.ok)) ? 0 : 1)
}
