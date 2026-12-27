// The spend ledger (spend.json in the state folder): a daily stop for this service, and records to an outside ledger in
// batches (budget_check_cmd, budget_record_cmd).
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { log } from './log.ts'
import type { Config } from '../config/types.ts'

// the settings the ledger reads
type SpendConfig = Pick<Config, 'cwd' | 'state_dir' | 'daily_usd' | 'record_every_usd' | 'budget_check_cmd' | 'budget_record_cmd'>

const today = () => new Date().toISOString().slice(0, 10)

function runCmd(cfg: Pick<Config, 'cwd'>, argv: string[], vars: Record<string, string>) {
  const args = argv.map(a => a.replace(/\{(\w+)\}/g, (m: string, n: string) => (n in vars ? String(vars[n]) : m)))
  const r = spawnSync(args[0], args.slice(1), { cwd: cfg.cwd, encoding: 'utf8', timeout: 20000 })
  return { ok: r.status === 0, err: (r.stderr || r.stdout || '').trim().slice(0, 300) }
}

// ---------- spend: a daily stop for this service, and records to an outside ledger in batches ----------
export class Spend {
  declare cfg: SpendConfig; declare file: string; declare s: any
  constructor(cfg: SpendConfig) { this.cfg = cfg; this.file = path.join(cfg.state_dir, 'spend.json'); this.s = this.read() }
  read() {
    let s; try { s = JSON.parse(fs.readFileSync(this.file, 'utf8')) } catch { s = null }
    return s && s.date === today() ? s : { date: today(), total: 0, unrecorded: {}, checked: {} }
  }
  // (to a file of its own, then renamed over the ledger: a process killed mid-write leaves the last whole ledger, not an
  // empty one that read() would take for a new day)
  write() {
    const tmp = `${this.file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(this.s, null, 1), { mode: 0o600 })
    fs.renameSync(tmp, this.file)
  }
  roll() { if (this.s.date !== today()) { this.flush('day end'); this.s = { date: today(), total: 0, unrecorded: {}, checked: {} } } }
  left() { this.roll(); return this.cfg.daily_usd - this.s.total }
  // before spending: refuse past the daily stop; ask the outside budget once per batch
  // (provider: every model and voice loadConfig sets up names one)
  check(provider: string, usd: number) {
    if (this.left() < usd) return `daily stop reached ($${this.s.total.toFixed(3)} of $${this.cfg.daily_usd} today)`
    if (this.cfg.budget_check_cmd && !this.s.checked[provider]) {
      const r = runCmd(this.cfg, this.cfg.budget_check_cmd, { usd: Math.max(usd, this.cfg.record_every_usd).toFixed(2), provider })
      // (a command that says nothing on refusing gets no colon: the sentence ends there, on the page as in the log)
      if (!r.ok) return r.err ? `budget check refused: ${r.err}` : 'budget check refused'
      this.s.checked[provider] = true; this.write()
    }
    return null
  }
  add(provider: string, usd: number, purpose: string) {
    this.roll()
    this.s.total += usd
    this.s.unrecorded[provider] = (this.s.unrecorded[provider] || 0) + usd
    this.s.by_provider = { ...this.s.by_provider, [provider]: (this.s.by_provider?.[provider] || 0) + usd }
    this.s.purposes = { ...this.s.purposes, [provider]: purpose }
    this.write()
    if (this.s.unrecorded[provider] >= this.cfg.record_every_usd) this.flush('batch', provider)
  }
  flush(why: string, only?: string) {
    for (const [provider, usd] of Object.entries(this.s.unrecorded) as [string, any][]) {
      if ((only && provider !== only) || !(usd > 0)) continue
      if (this.cfg.budget_record_cmd) {
        const r = runCmd(this.cfg, this.cfg.budget_record_cmd, { usd: Math.max(0.01, Math.ceil(usd * 100) / 100).toFixed(2), provider, purpose: `skyspell: ${this.s.purposes?.[provider] || 'calls'}` })
        if (!r.ok) { log(`budget record failed: ${r.err}`); continue }
      }
      log(`spend recorded (${why}): ${provider} $${usd.toFixed(4)}`)
      this.s.unrecorded[provider] = 0
      this.s.checked[provider] = false
      // ask for the next batch now, off the request path; a refusal shows on the next check()
      if (this.cfg.budget_check_cmd && why !== 'shutdown' && why !== 'day end') {
        const r = runCmd(this.cfg, this.cfg.budget_check_cmd, { usd: this.cfg.record_every_usd.toFixed(2), provider })
        this.s.checked[provider] = r.ok
      }
    }
    this.write()
  }
}
