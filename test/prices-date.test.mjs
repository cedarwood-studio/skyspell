// PRICES_READ (src/config/defaults.ts) is the day the price table was last read from the vendors' pages, and the start-up
// line gives its estimate "at the prices of" that day. It is changed by hand, so this test holds it to the table: every
// price and every dated price change in the files that hold them, hashed, beside the date they were read on.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { PRICES_READ } from '../src/config/defaults.ts'

const FILES = ['src/config/defaults.ts', 'src/config/presets.ts', 'src/server/load-config.ts']
// each price as `name value`, and each dated change as `from day`, in the order the file has them (spacing and layout aside)
const prices = text => [...text.matchAll(/\b(usd_per_[a-z_]+)\s*:\s*(\d[\d.]*)|\bfrom\s*:\s*'(\d{4}-\d\d-\d\d)'/g)].map(m => (m[3] ? `from ${m[3]}` : `${m[1]} ${Number(m[2])}`))
const table = () => FILES.map(f => `${f}\n${prices(fs.readFileSync(path.join(import.meta.dirname, '..', f), 'utf8')).join('\n')}`).join('\n')

// When this fails: a price changed. If the prices were read again from the vendors' pages, set PRICES_READ to that day and both values here to what the failure shows; if not, put the price back.
const READ = { date: '2026-12-25', hash: '571cc2d583d5f762' }

test('the price table and the day it was read change together', () => {
  const hash = crypto.createHash('sha256').update(table()).digest('hex').slice(0, 16)
  assert.deepEqual({ date: PRICES_READ, hash }, READ, 'the prices changed, or PRICES_READ did, without the other (see the comment above READ)')
})

test('the hash sees every price in the table', () => {
  const t = table()
  for (const want of ['usd_per_mtok_in 0.3', 'usd_per_min 0.05', 'usd_per_min_in 0.005', 'usd_per_mtok_out 4.5', 'from 2027-01-01', 'usd_per_mtok_in 2'])
    assert.ok(t.split('\n').includes(want), want)
})
