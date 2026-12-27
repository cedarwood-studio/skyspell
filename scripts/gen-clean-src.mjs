// Writes worker/clean-src.mjs: the text of worker/clean.mjs's makeClean, which the guard script and the replay player embed as source.
// Run it after changing worker/clean.mjs (test/share-worker.test.mjs fails while the two differ).
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { makeClean } from '../worker/clean.mjs'
const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'worker')
fs.writeFileSync(path.join(dir, 'clean-src.mjs'), `// Made by scripts/gen-clean-src.mjs from worker/clean.mjs: do not edit.\nexport const MAKE_CLEAN_SRC = ${JSON.stringify(makeClean.toString())}\n`)
