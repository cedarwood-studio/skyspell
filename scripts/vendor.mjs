#!/usr/bin/env node
// Builds public/vendor/ from node_modules, with every bundled package's license in LICENSES.txt. The output is
// committed, so running Skyspell needs no build step; rerun after changing a version.
//   npm ci && node scripts/vendor.mjs
// React target: React and ReactDOM (development UMD builds, which Fast Refresh needs; production builds for approved
//   apps), React's Fast Refresh runtime, and a one-file browser build of Sucrase.
// Alpine target: Alpine.js (window.Alpine, not started: the frame starts it).
// Hotwire target: Turbo (for its stream renderer and morphing) and Stimulus (window.Turbo, window.Stimulus).
// Preact target: Preact, its hooks, Preact Signals, htm and Prefresh's runtime (window.SkyPreact), one shared Preact.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const NM = path.join(ROOT, 'node_modules')
const OUT = path.join(ROOT, 'public', 'vendor')
fs.mkdirSync(OUT, { recursive: true })
for (const f of fs.readdirSync(OUT)) if (f.endsWith('.js') || f.endsWith('.txt')) fs.unlinkSync(path.join(OUT, f))
for (const [from, to] of [['react/umd/react.development.js', 'react.development.js'], ['react-dom/umd/react-dom.development.js', 'react-dom.development.js'],
  ['react/umd/react.production.min.js', 'react.production.min.js'], ['react-dom/umd/react-dom.production.min.js', 'react-dom.production.min.js']])
  fs.copyFileSync(path.join(NM, from), path.join(OUT, to))

const pkgs = new Set(['react', 'react-dom'])
const bundle = async (contents, file, opts = {}) => {
  const r = await build({ metafile: true, stdin: { contents, resolveDir: ROOT }, bundle: true, format: 'iife', minify: true, platform: 'browser',
    outfile: path.join(OUT, file), legalComments: 'none', define: { 'process.env.NODE_ENV': '"production"' }, ...opts })
  for (const f of Object.keys(r.metafile.inputs)) { const m = /node_modules\/((?:@[^/]+\/)?[^/]+)\//.exec(f); if (m) pkgs.add(m[1]) }
}
// Fast Refresh: its runtime must hook in before ReactDOM loads, so the bundle does that as it runs
await bundle("import * as R from 'react-refresh/runtime'; R.injectIntoGlobalHook(window); window.SkyRefresh = R", 'react-refresh.js', { define: { 'process.env.NODE_ENV': '"development"' } })
await bundle("export { transform } from 'sucrase'", 'sucrase.js', { format: 'esm' })
await bundle("import Alpine from 'alpinejs'; window.Alpine = Alpine", 'alpine.js')
await bundle(`import * as Turbo from '@hotwired/turbo'; import { Application, Controller } from '@hotwired/stimulus'
window.Turbo = Turbo; window.Stimulus = { Application, Controller }`, 'hotwire.js')
// Prefresh's runtime hooks Preact's options, so it is imported first; everything shares the one Preact
await bundle(`import '@prefresh/core'
import { h, render, Component, Fragment, createContext, createRef, cloneElement, toChildArray } from 'preact'
import * as hooks from 'preact/hooks'
import { signal, computed, effect, batch, useSignal, useComputed, useSignalEffect } from '@preact/signals'
import htm from 'htm'
window.SkyPreact = { h, render, Component, Fragment, createContext, createRef, cloneElement, toChildArray, ...hooks, signal, computed, effect, batch, useSignal, useComputed, useSignalEffect, html: htm.bind(h) }`, 'preact.js')

// packages already inlined in another package's prebuilt file, so the metafile does not name them: Alpine's build carries
// @vue/reactivity and @vue/shared, React DOM's UMD build carries scheduler. Their notices go in too.
for (const p of ['@vue/reactivity', '@vue/shared', 'scheduler']) pkgs.add(p)
const licenseFile = p => fs.readdirSync(path.join(NM, p)).find(f => /^licen[sc]e/i.test(f))
const lic = [...pkgs].sort().map(p => {
  const j = JSON.parse(fs.readFileSync(path.join(NM, p, 'package.json'), 'utf8'))
  const f = licenseFile(p)
  // @hotwired/turbo ships no license file; its package.json and repository state MIT
  const text = f ? fs.readFileSync(path.join(NM, p, f), 'utf8').trim() : `No license file in the package; package.json states "${j.license}". Repository: ${j.repository?.url || j.repository || j.homepage || ''}`
  return `${p} ${j.version} (${j.license})\n\n${text}`
})
fs.writeFileSync(path.join(OUT, 'LICENSES.txt'), lic.join('\n\n----\n\n') + '\n')
for (const f of fs.readdirSync(OUT)) console.log(f, fs.statSync(path.join(OUT, f)).size)
