// Draws the install icons from public/favicon.svg onto the same pale gradient as public/apple-touch-icon.png:
// icon-192.png and icon-512.png (the fairy fills about 70% of the square, like the touch icon) and icon-maskable-512.png
// (full-bleed background, the fairy inside the central 60% so any mask shape leaves it whole). Run after changing the
// favicon: PLAYWRIGHT_CORE=/path/to/playwright-core node scripts/gen-icons.mjs
import fs from 'node:fs'
import path from 'node:path'
import { launch } from '../tools/browser-replay.mjs'

const PUBLIC = path.join(import.meta.dirname, '..', 'public')
const svg = fs.readFileSync(path.join(PUBLIC, 'favicon.svg'), 'utf8').replace(/<style>.*?<\/style>/s, '')
const ICONS = [['icon-192.png', 192, 0.72], ['icon-512.png', 512, 0.72], ['icon-maskable-512.png', 512, 0.6]]

const browser = await launch(process.env.SKYSPELL_ICON_BROWSER || 'chromium')
try {
  for (const [file, size, fill] of ICONS) {
    const page = await browser.newPage({ viewport: { width: size, height: size } })
    await page.setContent(`<!doctype html><style>html,body{margin:0}body{width:${size}px;height:${size}px;display:grid;place-items:center;background:linear-gradient(135deg,#f6d6dc,#e6d3ec 50%,#cce7e8)}svg{width:${Math.round(size * fill)}px;height:${Math.round(size * fill)}px}</style>${svg}`)
    fs.writeFileSync(path.join(PUBLIC, file), await page.screenshot({ type: 'png', clip: { x: 0, y: 0, width: size, height: size } }))
    await page.close()
  }
} finally { await browser.close() }
