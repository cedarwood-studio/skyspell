// What this machine has, checked at startup, so a missing tool is one plain sentence and not a crash in the middle of
// a conversation. A feature that needs a tool that is missing stays off; the rest runs. `skyspell-app --preflight` prints
// the same report without starting the server (`npm run preflight` in a clone).
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { NAME } from '../config/name.ts'
import { TEAM_DEFAULTS, hasLogin } from '../agents/team.ts'
import { THINK_DEFAULTS } from '../agents/think.ts'
import type { TeamSettings } from '../agents/team.ts'
import type { Config, LoadedConfig, ModelSettings, VoiceSettings } from '../config/types.ts'

// a contained feature, on or off and why; what the preflight found (fatal: why it cannot run at all); what it looks at
type Feature = { on: boolean, why?: string }
export type PreflightReport = { fatal: string | null, lines: string[], features: Record<string, Feature> }
export type PreflightEnv = ReturnType<typeof realEnv>

export const NODE_MIN = 22

const which = (cmd: string) => {
  if (cmd.includes('/')) return fs.existsSync(cmd) ? cmd : null
  for (const d of String(process.env.PATH || '').split(path.delimiter)) {
    const f = path.join(d, cmd)
    try { fs.accessSync(f, fs.constants.X_OK); return f } catch { /* next */ }
  }
  return null
}

// the real machine; tests pass their own
export function realEnv() {
  return {
    platform: process.platform,
    node: process.versions.node,
    which,
    exists: (f: string) => fs.existsSync(f),
    userSystemd: () => { const r = spawnSync('systemctl', ['--user', 'show-environment'], { stdio: 'ignore', timeout: 5000 }); return r.status === 0 },
    login: (T: TeamSettings) => hasLogin(T),
  }
}

// The first thing the two contained features (the background team and the thinking tool) are missing, or null.
function containedGap(T: TeamSettings, env: PreflightEnv) {
  if (env.platform !== 'linux') return `they need Linux (this is ${env.platform})`
  if (!env.which('systemd-run')) return 'systemd-run was not found on the PATH'
  if (!env.userSystemd()) return 'there is no systemd user session (systemctl --user does not answer)'
  if (!env.exists(T.bwrap)) return `bubblewrap was not found at ${T.bwrap} (install it, or set team.bwrap)`
  if (!env.which(T.claude)) return `Claude Code was not found (${T.claude}; install it, or set team.claude)`
  if (!env.login(T)) return 'no Claude Code login was found (log in with Claude Code, or set team.token_cmd)'
  return null
}

// report({ fatal, lines, features: { team, think } }) for a loaded config. A feature is { on, why } where `why` says
// why it is off. Nothing here changes the config; applyPreflight does.
export function preflight(cfg: Pick<Config, 'team' | 'think'>, env: PreflightEnv = realEnv()): PreflightReport {
  const lines: string[] = []
  const major = Number(String(env.node).split('.')[0])
  if (!(major >= NODE_MIN)) return { fatal: `${NAME} needs Node.js ${NODE_MIN} or later; this is ${env.node}.`, lines, features: {} }
  const T = { ...TEAM_DEFAULTS, ...(cfg.team || {}) }
  const K = { ...THINK_DEFAULTS, ...(cfg.think || {}) }
  const gap = T.enabled || K.enabled ? containedGap(T, env) : null
  const feature = (key: string, wants: boolean): Feature => {
    if (!wants) return { on: false, why: `not turned on in the config (set ${key}.enabled to true to opt in)` }
    if (gap) return { on: false, why: gap }
    return { on: true }
  }
  const features: Record<string, Feature> = { team: feature('team', T.enabled), think: feature('think', K.enabled) }
  for (const [name, label] of [['team', 'background team'], ['think', 'thinking tool']]) {
    const f = features[name]
    lines.push(f.on ? `${label}: on. It runs a contained Claude Code session with open internet access on your Claude Code login (see the README, "Where your data goes").`
      : `${label}: off, ${f.why}.`)
  }
  return { fatal: null, lines, features }
}

// Turns off what the machine cannot run, and records why, so the page's switch cannot turn it on later.
export function applyPreflight(cfg: Pick<Config, 'off' | 'team' | 'think'>, report: PreflightReport) {
  cfg.off = {}
  for (const name of ['team', 'think'] satisfies ('team' | 'think')[]) {
    const f = report.features[name]
    if (f && !f.on) { cfg[name] = { ...(cfg[name] || {}), enabled: false }; cfg.off[name] = f.why }
  }
  return cfg
}

// What the key-less start looks like: which keys the config names and the environment lacks.
export function keyReport(cfg: Pick<LoadedConfig, 'code_tiers' | 'voices'>, hasKey: (L: ModelSettings | VoiceSettings) => boolean) {
  const want = new Map<string, string[]>()
  const note = (what: string, L: ModelSettings | VoiceSettings) => { if (!hasKey(L)) { const k = L.api_key_env || 'an api_key_cmd'; want.set(k, [...(want.get(k) || []), what]) } }
  note('the edit models', cfg.code_tiers.builder)
  if (cfg.code_tiers.instant.api_key_env !== cfg.code_tiers.builder.api_key_env) note('the fast edit model', cfg.code_tiers.instant)
  // one voice is enough: name the voice keys only when none is set
  const voices = Object.values(cfg.voices) as any[]
  if (!voices.some(hasKey)) for (const v of voices) note(`${v.label || v.provider} voice`, v)
  return [...want].map(([k, w]) => `${k} is not set (needed for ${[...new Set(w)].join(', ')})`)
}
