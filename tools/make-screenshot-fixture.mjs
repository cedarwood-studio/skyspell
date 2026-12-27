#!/usr/bin/env node
// Writes test/fixtures/sidebar.png: a screenshot of this tool's own side panel, the picture the screenshot tests
// attach (a natural first use is to iterate on the panel from a screenshot of it). Needs Playwright.
//   PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core node tools/make-screenshot-fixture.mjs
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { loadConfig, makeServer } from '../src/server/server.ts'
import { launch } from './browser-replay.mjs'

const state = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-shot-'))
const cfgFile = path.join(state, 'config.json')
fs.writeFileSync(cfgFile, JSON.stringify({ listen: { host: '127.0.0.2', port: 0 }, state_dir: state, daily_usd: 0, team: { enabled: false } }))
const server = makeServer(loadConfig(cfgFile))
await new Promise(r => server.listen(0, '127.0.0.2', r))
const browser = await launch('firefox')
try {
  const page = await (await browser.newContext({ viewport: { width: 1100, height: 760 }, colorScheme: 'light', deviceScaleFactor: 1 })).newPage()
  await page.goto(`http://127.0.0.2:${server.address().port}/?target=react`)
  await page.waitForFunction(() => window.skyspell, null, { timeout: 30000 })
  await page.waitForTimeout(800)
  const out = path.join(import.meta.dirname, '..', 'test', 'fixtures', 'sidebar.png')
  await page.locator('#tool').screenshot({ path: out })
  console.log(`wrote ${out} (${fs.statSync(out).size} bytes)`)
} finally { await browser.close(); server.close(); fs.rmSync(state, { recursive: true, force: true }) }
