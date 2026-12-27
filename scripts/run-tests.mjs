// (A test that hangs fails after four minutes, and a file that leaves a handle open does not keep the run alive.)
// `npm test` on every system: the unit suite with PLAYWRIGHT_CORE removed from the environment (the browser tests then skip
// themselves; `scripts/gate.sh` runs them). It replaces `env -u`, which Windows does not have.
// With no file named, it runs test/*.test.mjs, so the helpers beside the tests (fake-host.mjs and the like) are not run as tests.
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
const env = { ...process.env }
delete env.PLAYWRIGHT_CORE
const args = process.argv.slice(2)
const dir = path.relative(process.cwd(), path.join(import.meta.dirname, '..', 'test')) || '.'
const files = args.some(a => /\.[cm]?[jt]s$/.test(a)) ? [] : fs.readdirSync(dir).filter(f => /\.test\.mjs$/.test(f)).sort().map(f => path.join(dir, f))
const r = spawnSync(process.execPath, ['--test', '--test-timeout=240000', '--test-force-exit', ...args, ...files], { stdio: 'inherit', env })
process.exit(r.status ?? 1)
