// The config loader: the config file, the SKYSPELL_* variables, a preset chosen by the keys or by `build`, and the defaults
// (config/defaults.ts), made into the one settings object every part reads. It lives with the server, not in config/,
// because it reads the kinds of app, the escalation, sharing and conductor defaults, which config/ may not import.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { TARGETS } from '../targets/index.ts'
import { DEFAULTS, VOICE_DEFAULTS, TIER_DEFAULTS, VIDEO_PRICE_FROM } from '../config/defaults.ts'
import { userDirs, defaultStateDir } from '../config/paths.ts'
import { findKey, setFileKeys, applyEnv, parseConfigText, unknownFileKeys, checkCommands, KEY_ENVS } from '../config/settings.ts'
import { pickBuild, layerPreset, PRESETS } from '../config/presets.ts'
import type { Config, LoadedConfig, ModelSettings, PresetPick, RawConfig, TierName } from '../config/types.ts'
import { ESCALATE_DEFAULTS } from '../pipeline/escalate.ts'
import { shareConfig } from '../share/share.ts'
import { conductorConfig } from '../live/conductor.ts'
import { hasKey } from './keys.ts'

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..')   // the package's own folder (this file is in src/server/)
const home = (p: string) => (p && p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p)

// opts.dirs: the command line's own start (the per-user folders, config/paths.ts). Then SKYSPELL_* variables are laid over the
// file (config/settings.ts), the work folder is the system's own place when no file names one (an earlier folder that already exists is kept), the voice follows the key there
// is, and the text models follow the keys there are (config/presets.ts: OpenRouter, else Google, else OpenAI). Without opts, the
// file is read as it is (the tests and tools); a `build` setting chooses a preset either way.
export function loadConfig(file: string | null | undefined, opts: { dirs?: { config: string, state: string }, env?: NodeJS.ProcessEnv, stateDir?: string } = {}): LoadedConfig {
  let raw: RawConfig = file ? parseConfigText(fs.readFileSync(file, 'utf8'), file) : {}
  setFileKeys(raw.keys)
  const fileWarnings = unknownFileKeys(raw)
  let env: any = { used: [], warnings: [] }, voiceWhy = null
  if (opts.dirs) {
    env = applyEnv(raw, opts.env || process.env); raw = env.raw
    // (the login-gate setup keeps the voice it had: GPT Live unless its config names another)
    if (!raw.voice_default && !raw.require_identity) {
      const g = !!findKey('GEMINI_API_KEY').value, o = !!findKey('OPENAI_API_KEY').value
      raw.voice_default = g || !o ? 'google' : 'openai'
      voiceWhy = g ? 'a Google key (GEMINI_API_KEY) was found' : o ? 'an OpenAI key (OPENAI_API_KEY) was found' : null
    }
  }
  checkCommands(raw)
  // the text models' preset: by `build`, else (a person's own run, with no detailed model settings) by the keys there are
  const has = (name: string) => !!findKey(name).value
  const pick: PresetPick | null = pickBuild(raw, { auto: !!opts.dirs && !raw.require_identity, has })
  // (with a Google key, a demonstration's video goes to Google directly, never through a second company; an older config
  // that names its own models keeps the video it had)
  if (pick) { pick.google_video = !pick.legacy && has('GEMINI_API_KEY'); raw = layerPreset(raw, pick) }
  // (the settings worked out below from the raw ones are left out here: each is set further down.) The voice the toolbar
  // starts with: GPT Live unless voice_default says otherwise (`voice` keeps meaning the settings of the provider it
  // names, as before).
  const { build: _build, code_tiers: _tiers, voices: _voices, voice_default: _voiceDefault, conductor: _conductor, escalate: _escalate, share: _share, demo: _demo, router: _router, ...plain } = raw
  // (the casts: a voice_default that is not set is looked up as the word "undefined", which is no voice's name)
  const c: Config = { ...DEFAULTS, ...plain, listen: { ...DEFAULTS.listen, ...raw.listen }, patch: { ...DEFAULTS.patch, ...raw.patch }, voice: { ...DEFAULTS.voice, ...raw.voice },
    state_dir: home(raw.state_dir || defaultStateDir(opts.dirs || userDirs())), voice_default: (raw.voice_default as string) in VOICE_DEFAULTS ? (raw.voice_default as string) : 'openai', voices: {}, code_tiers: {} }
  c.cwd = path.resolve(file ? path.dirname(file) : HERE, home(c.cwd))
  if (c.require_identity && !c.identity_header) throw new Error('require_identity needs identity_header')
  // only this machine's own address: without a gate, anyone who could reach the port could use the keys, and the login
  // gate trusts a header that anyone reaching the port directly could send too, so it is no gate on an open port
  if (!/^127\.\d+\.\d+\.\d+$|^::1$|^localhost$/.test(c.listen.host))
    throw new Error(`Refusing to listen on ${c.listen.host}: it is not this machine's own address. Use 127.0.0.1 (the default). To reach it from another device, run a proxy on this machine that signs people in and sets the login header, and set require_identity (docs/operating.md).`)
  if (!TARGETS[c.code_target]) throw new Error(`code_target must be one of ${Object.keys(TARGETS).join(', ')}`)
  for (const [name, d] of Object.entries(VOICE_DEFAULTS)) {
    const legacy = raw.voice?.provider === name || (!raw.voice?.provider && name === 'google') ? (raw.voice || {}) : {}
    const own = raw.voices?.[name] || {}
    c.voices[name] = { ...d, ...legacy, ...own, ...(d.responses ? { responses: { ...d.responses, ...legacy.responses, ...own.responses } } : {}), provider: name }
  }
  c.voice = c.voices[c.voice_default]
  const base = { provider: c.patch.provider, base_url: c.patch.base_url, api_key_env: c.patch.api_key_env, api_key_cmd: c.patch.api_key_cmd,
    model: c.patch.model, usd_per_mtok_in: c.patch.usd_per_mtok_in, usd_per_mtok_out: c.patch.usd_per_mtok_out }
  c.code_tiers = {}
  for (const tier of ['instant', 'builder'] satisfies TierName[]) c.code_tiers[tier] = { ...base, ...TIER_DEFAULTS[tier], ...(raw.code_tiers?.[tier] || {}) }
  // repair: the stronger model a second repair of a builder change goes to. By default on the builder's host: on
  // OpenRouter Claude Sonnet 5.5 (about $0.01 a repair call), elsewhere the builder's own model.
  // (the cast: the loop above has just set it)
  const b = c.code_tiers.builder as ModelSettings
  // (it requires reasoning on OpenRouter, so it runs at low effort, not with the builder's reasoning turned off)
  const strong = /openrouter\.ai/.test(String(b.base_url)) ? { model: 'anthropic/claude-sonnet-5.5', usd_per_mtok_in: 2, usd_per_mtok_out: 10, extra: { ...b.extra, reasoning: { effort: 'low' } } } : {}
  c.code_tiers.repair = { ...b, max_tokens: 16000, ...strong, ...(raw.code_tiers?.repair || {}) }
  // vision: the model a request with a screenshot goes to; it must accept images. By default the repair tier's (Claude
  // Sonnet 5.5 on OpenRouter, else the builder's own model).
  c.code_tiers.vision = { ...c.code_tiers.repair, ...(raw.code_tiers?.vision || {}) }
  // video: the model a demonstration's video goes to ("Show the problem", pipeline/show-problem.ts); it must take video. By default
  // Gemini 3.8 Flash: on Google's own API (generateContent, the video inline, looked at twice a second) where the
  // patch host is Google's, or, on a run whose models come from a preset, wherever there is a Google key (so building
  // through OpenRouter does not send the video through it too); else through OpenRouter (a video_url part) where the
  // builder is on OpenRouter, else none (the pictures and the timeline then go to the vision tier).
  // `code_tiers.video: false` turns the video off.
  {
    const pg = /generativelanguage\.googleapis\.com/.test(String(c.patch.base_url))
    const orb = /openrouter\.ai/.test(String(b.base_url))
    const google = { api: 'gemini' as const, base_url: 'https://generativelanguage.googleapis.com/v1beta', model: 'gemini-3.8-flash', usd_per_mtok_in: 0.75, usd_per_mtok_out: 3.75, price_from: VIDEO_PRICE_FROM, temperature: 0.2, max_tokens: 4000, fps: 2 }
    // (the Google key only: never a command or a key variable of another host's tier)
    const dflt = pg ? { provider: c.patch.provider, ...google, api_key_env: c.patch.api_key_env, api_key_cmd: c.patch.api_key_cmd }
      : pick?.google_video ? { provider: 'google', ...google, api_key_env: 'GEMINI_API_KEY', api_key_cmd: null }
      : orb ? { ...b, api: 'chat' as const, model: 'google/gemini-3.8-flash', usd_per_mtok_in: 0.75, usd_per_mtok_out: 3.75, price_from: VIDEO_PRICE_FROM, temperature: 0.2, max_tokens: 4000, extra: { ...b.extra, reasoning: undefined } }
      : null
    // (no entry at all when there is none: videoTier() is then undefined)
    if (raw.code_tiers?.video !== false && (dflt || raw.code_tiers?.video)) c.code_tiers.video = { ...(dflt || base), ...(raw.code_tiers?.video || {}) }
  }
  // how long a demonstration waits for words to go with it before it is acted on alone
  c.demo = { grace_s: 8, ...(raw.demo || {}) }
  // strong: a new app's first version, and a request the user makes again (pipeline/escalate.ts). By default the repair tier's
  // model (Claude Sonnet 5.5 on OpenRouter, else the builder's own model).
  c.code_tiers.strong = { ...c.code_tiers.repair, ...(raw.code_tiers?.strong || {}) }
  // the escalation ladder (pipeline/escalate.ts); escalate: false keeps every request on its usual tier (a first version still
  // goes to escalate.first_render, 'builder' unless set)
  c.escalate = raw.escalate === false ? { ...ESCALATE_DEFAULTS, enabled: false, auto_retry: false, fast_first_token_s: 0 } : { ...ESCALATE_DEFAULTS, ...(raw.escalate || {}) }
  // router: decides what a build request (direct, quick, or the background team) and a change of mind (cancel, undo,
  // amend) mean for the work; on the instant tier's host and model unless set. router: false turns it off (a build
  // always goes straight to the builder, as before).
  c.router = raw.router !== false
  c.code_tiers.router = { ...c.code_tiers.instant, temperature: 0, max_tokens: 600, ...(raw.code_tiers?.router || {}) }
  // sharing (share/share.ts): on only with an endpoint and a secret
  c.share = shareConfig(raw.share)
  // the text conductor (live/conductor.ts): what plays the voice model's part for typed words while the voice is off
  c.conductor = conductorConfig(c, raw, hasKey)
  if (opts.dirs) { c.config_dir = opts.dirs.config; c.config_file = file || null; c.env_used = env.used; c.warnings = env.warnings }
  if (fileWarnings.length) c.warnings = [...fileWarnings, ...(c.warnings || [])]
  // what chose the text models and the voice, for the start-up line (names of settings and variables, never a key)
  c.build = pick ? { provider: pick.name, label: PRESETS[pick.name].label, explicit: !!pick.explicit, why: (() => { const by = env.used.filter((n: string) => n.startsWith('SKYSPELL_BUILD__')); return by.length && pick.explicit ? `${by.join(' and ')} ${by.length > 1 ? 'say' : 'says'} so` : pick.why })() } : null
  c.voice_why = voiceWhy
  // a key that would leave in the clear, or go to a host that is not its vendor's: said at start (names and hosts, never a key)
  const kw = keyWarnings(c)
  if (kw.length) c.warnings = [...(c.warnings || []), ...kw]
  // (the cast: every tier but video is set above, each laid over the patch, which has an address and a model)
  return c as LoadedConfig
}
// The vendor whose key a variable names (any of the names a key is looked for under), and that vendor's hosts
const KEY_VENDOR: Record<string, [string, RegExp]> = { GEMINI_API_KEY: ['Google', /(^|\.)googleapis\.com$/], OPENROUTER_API_KEY: ['OpenRouter', /(^|\.)openrouter\.ai$/], OPENAI_API_KEY: ['OpenAI', /(^|\.)openai\.com$/] }
const vendorOfVar = (name: string) => Object.keys(KEY_VENDOR).find(k => k === name || KEY_ENVS[k]?.includes(name))
export const isLocalHost = (h: string) => /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(h)
// Each text model that sends a key: one sentence where it goes over plain http to another machine, or where a vendor's key
// (GEMINI_API_KEY, OPENROUTER_API_KEY, OPENAI_API_KEY) goes to a host that is not that vendor's.
export function keyWarnings(c: Pick<Config, 'patch' | 'code_tiers' | 'conductor'>) {
  const out = new Set<string>()
  const roles: [string, ModelSettings | null | undefined][] = [['patch', c.patch], ...Object.entries(c.code_tiers || {}).map(([k, v]): [string, ModelSettings | undefined] => [`code_tiers.${k}`, v]), ['conductor', c.conductor]]
  for (const [name, T] of roles) {
    if (!T || !T.base_url || T.no_key || (!T.api_key_env && !T.api_key_cmd)) continue
    let u; try { u = new URL(String(T.base_url)) } catch { out.add(`${name}.base_url is not a web address, so that model cannot be reached.`); continue }
    if (u.protocol === 'http:' && !isLocalHost(u.hostname)) out.add(`${name} sends its key to ${u.host} over plain http, where anyone on the way can read it; use an https address.`)
    // (the casts: with no api_key_cmd there is an api_key_env, the check above says; a variable of no vendor's finds nothing)
    const v = !T.api_key_cmd && KEY_VENDOR[vendorOfVar(T.api_key_env as string) as string]
    if (v && !v[1].test(u.hostname)) out.add(`${name} sends your ${v[0]} key (${T.api_key_env}) to ${u.host}, which is not ${v[0]}'s; name another key variable (api_key_env) if that is not meant.`)
  }
  return [...out]
}
