// Where Skyspell's settings and keys come from: one config file (JSON, with // comments allowed) and environment
// variables. The environment wins over the file. Keys are read from the names people already have set.
import { remember } from './secrets.ts'
import type { BuildSettings, ConductorSettings, EscalateSettings, KeySettings, ModelSettings, RawConfig, SearchSettings, ShareSettings, TeamSettings, ThinkSettings, TierName, VoiceBackend, VoiceSettings } from './types.ts'

// Every name a key is looked for under, in this order. The first that is set wins; then the config file's `keys`.
export const KEY_ENVS: Record<string, string[]> = {
  GEMINI_API_KEY: ['SKYSPELL_GEMINI_API_KEY', 'SKYSPELL_GOOGLE_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY'],
  OPENROUTER_API_KEY: ['SKYSPELL_OPENROUTER_API_KEY', 'OPENROUTER_API_KEY'],
  OPENAI_API_KEY: ['SKYSPELL_OPENAI_API_KEY', 'OPENAI_API_KEY'],
}
// the names the config file's `keys` section uses
const FILE_KEY: Record<string, string> = { google: 'GEMINI_API_KEY', gemini: 'GEMINI_API_KEY', openrouter: 'OPENROUTER_API_KEY', openai: 'OPENAI_API_KEY' }

let fileKeys: Record<string, string> = {}
// the `keys` section of the config just loaded: { google, openrouter, openai }
export function setFileKeys(section: unknown) {
  fileKeys = {}
  for (const [k, v] of Object.entries(section && typeof section === 'object' ? section : {})) {
    const name = FILE_KEY[String(k).toLowerCase()]
    if (name && typeof v === 'string' && v.trim()) fileKeys[name] = remember(v.trim())
  }
}
// { value, source } for a key by the variable a config names for it; source is a variable's name or 'config file' (never the value)
export function findKey(envName: string, env: NodeJS.ProcessEnv = process.env): { value: string, source: string | null } {
  for (const n of KEY_ENVS[envName] || [envName]) {
    const v = String(env[n] || '').trim()
    if (v) return { value: remember(v), source: n }
  }
  if (fileKeys[envName]) return { value: fileKeys[envName], source: 'config file' }
  return { value: '', source: null }
}

// Every name a config file or SKYSPELL_* variable may use, level by level: `true` is a value, `FREE` a value passed to a
// vendor as it is (ProviderExtras: any names inside), and an object a section with names of its own. Each list must name
// exactly the fields of its type in config/types.ts, which the type check holds it to.
const FREE = 'free'
type Names = { [name: string]: true | typeof FREE | Names }
const MODEL = { provider: true, label: true, base_url: true, model: true, api_key_env: true, api_key_cmd: true, usd_per_mtok_in: true, usd_per_mtok_out: true,
  price_from: true, usd_per_call_fallback: true, temperature: true, max_tokens: true, max_tokens_field: true, max_completion_tokens: true, reasoning_effort: true,
  effort_off: true, no_key: true, api: true, fps: true, generation: FREE, extra: FREE } as const satisfies Record<keyof ModelSettings, true | typeof FREE>
const CONDUCTOR = { ...MODEL, look_picture: true, idle_s: true } as const satisfies Record<keyof ConductorSettings, true | typeof FREE>
const BACKEND = { model: true, service_tier: true, reasoning: FREE, max_output_tokens: true, usd_per_mtok_in: true, usd_per_mtok_out: true, web_search: true } as const satisfies Record<keyof VoiceBackend, true | typeof FREE>
const VOICE = { provider: true, label: true, model: true, voice: true, api_key_env: true, api_key_cmd: true, url: true, usd_per_min_in: true, usd_per_min_out: true, usd_per_min: true,
  max_session_min: true, idle_close_s: true, renew_if_heard_s: true, max_total_min: true, reopen_max: true, reopen_window_s: true, look_picture: true, look_pictures_before_renew: true,
  silent_on: true, thinking_level: true, realtime_input_config: FREE, ack_wait: true, search: true, delegation: true, responses: BACKEND, settle_ms: true, settle_max_ms: true,
  acknowledgement_delay_ms: true } as const satisfies Record<keyof VoiceSettings, true | typeof FREE | Names>
const TIERS = { instant: MODEL, builder: MODEL, repair: MODEL, vision: MODEL, video: MODEL, strong: MODEL, router: MODEL } as const satisfies Record<TierName, Names>
const BUILD = { provider: true, model: true, base_url: true, api_key_env: true, usd_per_mtok_in: true, usd_per_mtok_out: true, reasoning_effort: true, temperature: true } as const satisfies Record<keyof BuildSettings, true>
const ESCALATE = { enabled: true, first_render: true, first_render_effort: true, first_render_builder_effort: true, restart_window_ms: true, restart_max_chars: true, present_effort: true,
  present_watch_s: true, present_settle_s: true, present_max_per_session: true, auto_retry: true, fast_first_token_s: true, strong_first_token_s: true, breaker_after: true,
  breaker_window_min: true, breaker_hold_min: true, window_min: true, similar_when_unhappy: true, related_floor: true } as const satisfies Record<keyof EscalateSettings, true>
const TEAM = { enabled: true, backend: true, provider: true, agent_model: true, max_steps: true, max_usd: true, time_limit_min: true, memory_max: true, cpu_quota: true, max_load: true, min_available_mb: true, wait_for_room_min: true, claude: true, bwrap: true,
  model: true, token_cmd: true, credentials: true } as const satisfies Record<keyof TeamSettings, true>
const THINK = { enabled: true, backend: true, provider: true, agent_model: true, max_steps: true, max_usd: true, model: true, timeout_s: true, max_calls: true, max_chars: true, memory_max: true, cpu_quota: true, claude: true } as const satisfies Record<keyof ThinkSettings, true>
const SEARCH = { provider: true, usd_per_search: true } as const satisfies Record<keyof SearchSettings, true>
const SHARE = { endpoint: true, secret: true, bar_text: true, bar_link: true, report_link: true, make_link: true, previous: true } as const satisfies Record<keyof ShareSettings, true>
const KEYS = { google: true, gemini: true, openrouter: true, openai: true } as const satisfies Record<keyof KeySettings, true>
const SETTINGS = {
  listen: { host: true, port: true }, state_dir: true, require_identity: true, identity_header: true, allowed_logins: true, allowed_origins: true, allowed_hosts: true, daily_usd: true,
  record_every_usd: true, budget_check_cmd: true, budget_record_cmd: true, cwd: true, keep_sessions: true, dedupe_ms: true, code_progressive: true, code_target: true, resume_s: true,
  build: BUILD, patch: MODEL, code_tiers: TIERS, voice: VOICE, voices: { google: VOICE, openai: VOICE }, voice_default: true, conductor: CONDUCTOR, escalate: ESCALATE, router: true,
  router_timeout_ms: true, team: TEAM, think: THINK, search: SEARCH, share: SHARE, demo: { grace_s: true }, name_apps: true, keys: KEYS,
} as const satisfies Record<keyof RawConfig, true | Names>

// the settings a config file or SKYSPELL_* variable may name at the top level
export const KNOWN = new Set(Object.keys(SETTINGS))
// SKYSPELL_* variables that are not settings (read where they are used: the command line, and the bundling sandbox's check in share/bundle.ts)
const RESERVED = new Set(['CONFIG', 'CONFIG_DIR', 'NO_OPEN', 'TOKEN', 'NO_BWRAP'])
// names that would reach an object's prototype instead of a setting
const UNSAFE = new Set(['__proto__', 'prototype', 'constructor'])
const ARRAYS = new Set(['allowed_logins', 'allowed_origins', 'allowed_hosts'])

// Whether a setting's path (its names from the top, such as ['code_tiers', 'builder', 'model']) is one Skyspell knows: every
// name a field of the section above it, down to a value; anything below a FREE value. The `keys` section's names are read
// in any case (setFileKeys).
function knownPath(path: string[]): boolean {
  let at: Names[string] = SETTINGS
  for (const p of path) {
    if (at === FREE) return true
    if (at === true || !Object.hasOwn(at, at === SETTINGS.keys ? p.toLowerCase() : p)) return false
    at = at[at === SETTINGS.keys ? p.toLowerCase() : p]
  }
  return true
}

// The config file's names that are not settings, at every level (a typo such as "dailey_usd" or "code_tiers.biulder"
// would otherwise be ignored silently), each as a warning in the words the variables' warnings use. Only a section's own
// names are looked at: a value that is not an object (a tier set to false, `build` as a provider name) has none, and a
// FREE value's names are the vendor's.
export function unknownFileKeys(raw: unknown): string[] {
  const out: string[] = []
  const walk = (o: unknown, path: string[]) => {
    if (!o || typeof o !== 'object' || Array.isArray(o)) return
    for (const [k, v] of Object.entries(o)) {
      const p = [...path, k]
      if (!knownPath(p)) { out.push(`The config file's "${p.join('.')}" is not a setting Skyspell knows, so it was ignored.`); continue }
      walk(v, p)
    }
  }
  walk(raw, [])
  return out
}

// The settings that name a command to run (a key, the outside budget ledger, the team's login): each a list, the
// program and then each argument as its own string. A string, or anything else, is refused at start with one sentence
// that names the setting (it would otherwise fail later, when the command is first run). Throws at the first that is not a list.
export function checkCommands(raw: RawConfig): void {
  const found: [string, unknown][] = [['budget_check_cmd', raw.budget_check_cmd], ['budget_record_cmd', raw.budget_record_cmd], ['team.token_cmd', raw.team?.token_cmd],
    ['patch.api_key_cmd', raw.patch?.api_key_cmd], ['voice.api_key_cmd', raw.voice?.api_key_cmd]]
  const section = (name: string, o: unknown) => { if (o && typeof o === 'object' && 'api_key_cmd' in o) found.push([`${name}.api_key_cmd`, o.api_key_cmd]) }
  for (const [k, t] of Object.entries(raw.code_tiers || {})) section(`code_tiers.${k}`, t)
  for (const [k, v] of Object.entries(raw.voices || {})) section(`voices.${k}`, v)
  section('conductor', raw.conductor)
  for (const [name, v] of found) {
    if (v == null || (Array.isArray(v) && v.length > 0 && v.every(x => typeof x === 'string' && x !== ''))) continue
    throw new Error(`${name} must be a list with the program first and each argument as its own string, such as ["program", "first argument"]${typeof v === 'string' ? ` (in a SKYSPELL_ variable, the same list as JSON: '["program","first argument"]')` : ''}.`)
  }
}

// A config file's text: JSON, where // and /* */ comments and trailing commas are allowed (strings are left alone).
export function parseConfigText(text: string, name = 'the config file') {
  try { return JSON.parse(text) } catch { /* maybe comments */ }
  let out = '', i = 0
  while (i < text.length) {
    const c = text[i], d = text[i + 1]
    if (c === '"') { let j = i + 1; while (j < text.length && text[j] !== '"') j += text[j] === '\\' ? 2 : 1; out += text.slice(i, j + 1); i = j + 1 }
    else if (c === '/' && d === '/') { while (i < text.length && text[i] !== '\n') i++ }
    else if (c === '/' && d === '*') { const j = text.indexOf('*/', i + 2); i = j < 0 ? text.length : j + 2 }
    else { out += c; i++ }
  }
  out = out.replace(/,(\s*[}\]])/g, '$1')
  try { return JSON.parse(out) } catch (e) { throw new Error(`${name} is not valid: ${e instanceof Error ? e.message : e}`) }
}

// The environment laid over a config: SKYSPELL_<SETTING>, upper case, with __ between the levels of a nested one
// (SKYSPELL_DAILY_USD=2, SKYSPELL_LISTEN__PORT=9000, SKYSPELL_CODE_TIERS__BUILDER__MODEL=...); SKYSPELL_PORT and
// SKYSPELL_HOST are short forms of the listen settings. A value is JSON where it parses as JSON, else text (a list is
// comma-separated). Returns { raw, used: [names], warnings: [text] }.
type Settings = { [name: string]: unknown }
export function applyEnv(raw: unknown, env: NodeJS.ProcessEnv = process.env): { raw: Settings, used: string[], warnings: string[] } {
  const out: Settings = JSON.parse(JSON.stringify(raw || {})), used: string[] = [], warnings: string[] = []
  for (const [name, val] of Object.entries(env)) {
    if (!name.startsWith('SKYSPELL_') || val === '' || val == null) continue
    const rest = name.slice(9)
    if (RESERVED.has(rest) || /_API_KEY$/.test(rest)) continue
    const path = rest === 'PORT' ? ['listen', 'port'] : rest === 'HOST' ? ['listen', 'host'] : rest.toLowerCase().split('__')
    if (!knownPath(path) || path.some(p => !p || UNSAFE.has(p))) { warnings.push(`${name} is not a setting Skyspell knows, so it was ignored.`); continue }
    if (path[0] === 'keys') { warnings.push(`${name} was ignored: a key goes in its usual variable (for example GEMINI_API_KEY) or in the config file.`); continue }
    let v: unknown
    try { v = JSON.parse(val) } catch { v = ARRAYS.has(path[0]) ? val.split(',').map(x => x.trim()).filter(Boolean) : val }
    if (ARRAYS.has(path[0]) && !Array.isArray(v)) v = String(v).split(',').map(x => x.trim()).filter(Boolean)
    let o = out
    for (const p of path.slice(0, -1)) { const next = Object.hasOwn(o, p) ? o[p] : undefined; o = next && typeof next === 'object' ? next as Settings : (o[p] = {}) }
    o[path[path.length - 1]] = v
    used.push(name)
  }
  return { raw: out, used, warnings }
}
