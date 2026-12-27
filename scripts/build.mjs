// Builds the package's JavaScript: src/ compiled to dist/ by tsconfig.build.json, then every file under src/ that is not
// TypeScript (the background team's shell) copied beside it, mode kept. `npm pack` and `npm publish` run it (prepack), and
// `--clean` (postpack) removes dist/ again, so a clone keeps running src/ and nothing built is left lying about.
//
//   node scripts/build.mjs [--clean]
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'

const ROOT = path.join(import.meta.dirname, '..')
const DIST = path.join(ROOT, 'dist')
fs.rmSync(DIST, { recursive: true, force: true })
if (process.argv.includes('--clean')) process.exit(0)

let tsc
try { tsc = path.join(path.dirname(createRequire(import.meta.url).resolve('typescript/package.json')), 'bin', 'tsc') } catch {
  console.error('build: TypeScript is not installed (it is a dev dependency): run npm ci first.')
  process.exit(1)
}
const r = spawnSync(process.execPath, [tsc, '-p', path.join(ROOT, 'tsconfig.build.json')], { stdio: 'inherit' })
if (r.status !== 0) process.exit(r.status ?? 1)

const copy = rel => {
  for (const e of fs.readdirSync(path.join(ROOT, 'src', rel), { withFileTypes: true })) {
    const p = path.join(rel, e.name)
    if (e.isDirectory()) copy(p)
    else if (!e.name.endsWith('.ts')) {
      fs.mkdirSync(path.join(DIST, rel), { recursive: true })
      fs.copyFileSync(path.join(ROOT, 'src', p), path.join(DIST, p))
      fs.chmodSync(path.join(DIST, p), fs.statSync(path.join(ROOT, 'src', p)).mode & 0o777)
    }
  }
}
copy('')
console.error('build: dist/ written')
