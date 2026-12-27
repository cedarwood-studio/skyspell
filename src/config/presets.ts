// Named setups for the text models (building, edits, the text conductor, the router, app names, pictures and video),
// chosen by which keys a person has or by one short setting. Each is a set of defaults on top of the one seam the tool
// has: any OpenAI-compatible chat endpoint (pipeline/models.ts). The detailed settings (`patch`, `code_tiers`, `conductor`,
// `escalate`) still win over a preset, field by field.
//
//   "build": { "provider": "openrouter" }                        the recommended setup
//   "build": { "provider": "google", "model": "gemini-3.8-flash" }  one model for every text role
//   "build": { "provider": "custom", "base_url": "http://localhost:11434/v1", "model": "qwen3:8b" }   Ollama, LM Studio, ...
//
// The same from the environment: SKYSPELL_BUILD__PROVIDER, SKYSPELL_BUILD__MODEL, SKYSPELL_BUILD__BASE_URL,
// SKYSPELL_BUILD__API_KEY_ENV. The default models were picked by measurement: docs/provider-presets.md.

import type { BuildSettings, ModelSettings, Preset, PresetName, PresetPick, RawConfig, TierName } from './types.ts'

const GOOGLE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai'
const OPENAI_URL = 'https://api.openai.com/v1'
const OPENROUTER_URL = 'https://openrouter.ai/api/v1'
// OpenRouter: the fastest provider for each call, the charge reported with the answer, reasoning off (a first version
// still asks for escalate.first_render_builder_effort, medium; a model that requires reasoning is asked again without the
// off setting: pipeline/models.ts postChat)
const OR_EXTRA = { provider: { sort: 'throughput' }, reasoning: { enabled: false }, usage: { include: true } }

// List prices per million tokens of the models a preset names, so a model chosen with build.model is priced too where it is
// one of these. A model not listed is counted at an estimate (pipeline/models.ts ESTIMATE_PRICE) and the spend line says so; on
// OpenRouter the host reports each call's charge, so no table is needed there.
export const PRICES: Record<string, ModelSettings> = {
  'gemini-3.5-flash-lite': { usd_per_mtok_in: 0.3, usd_per_mtok_out: 2.5 },
  'gemini-4-hydrogen': { usd_per_mtok_in: 1.5, usd_per_mtok_out: 7.5 },
  // Google's price for Gemini 3.8 Flash doubles on 2027-01-01 (its pricing page, read 2026-12-23)
  'gemini-3.8-flash': { usd_per_mtok_in: 0.75, usd_per_mtok_out: 3.75, price_from: [{ from: '2027-01-01', usd_per_mtok_in: 1.5, usd_per_mtok_out: 7.5 }] },
  'gpt-6-luna': { usd_per_mtok_in: 0.1, usd_per_mtok_out: 0.5 },
  'gpt-5.4-mini': { usd_per_mtok_in: 0.75, usd_per_mtok_out: 4.5 },
}
// OpenAI's priority tier for gpt-5.4-mini: an ASSUMED price, not read from OpenAI's page, at twice the standard price (the
// ratio gpt-6-luna has), meant to err high; docs/provider-presets.md says so too
const PRIORITY = { extra: { service_tier: 'priority' }, usd_per_mtok_in: 1.5, usd_per_mtok_out: 9 }
const priced = (model: string): ModelSettings => PRICES[model] || {}

// A preset: who it is for, its key, and its roles. `build` writes first versions and changes, `fast` the small look and
// wording changes, the router and app names, `strong` a request asked again and a second repair, `vision` a request with
// a picture; `video` (where there is one) watches a demonstration's video, else the pictures go to `vision`.
// `first_effort` is the reasoning effort of a first version (escalate.first_render_builder_effort).
export const PRESETS: Record<PresetName, Preset> = {
  google: {
    label: 'Google', key: 'GEMINI_API_KEY',
    // Flash-Lite with thinking off: the one Google model that put every first version on screen in under ten seconds
    build: { provider: 'google', base_url: GOOGLE_URL, api_key_env: 'GEMINI_API_KEY', model: 'gemini-3.5-flash-lite', ...priced('gemini-3.5-flash-lite'), temperature: 0.2, reasoning_effort: 'none', effort_off: 'none' },
    fast: null,
    // a request asked again, a second repair and a picture: the stronger model, where a wait is expected
    strong: { provider: 'google', base_url: GOOGLE_URL, api_key_env: 'GEMINI_API_KEY', model: 'gemini-4-hydrogen', ...priced('gemini-4-hydrogen'), temperature: 0.2, reasoning_effort: 'low', effort_off: 'low' },
    first_effort: 'off',
  },
  openai: {
    label: 'OpenAI', key: 'OPENAI_API_KEY',
    build: { provider: 'openai', base_url: OPENAI_URL, api_key_env: 'OPENAI_API_KEY', model: 'gpt-5.4-mini', ...PRIORITY, temperature: 0.2, reasoning_effort: 'none', effort_off: 'none', max_tokens_field: 'max_completion_tokens' },
    fast: { provider: 'openai', base_url: OPENAI_URL, api_key_env: 'OPENAI_API_KEY', model: 'gpt-6-luna', ...priced('gpt-6-luna'), temperature: 0.2, reasoning_effort: 'none', effort_off: 'none', max_tokens_field: 'max_completion_tokens' },
    strong: null,
    first_effort: 'off',
  },
  openrouter: {
    label: 'OpenRouter', key: 'OPENROUTER_API_KEY',
    // (OpenRouter reports each call's charge; the prices are its listing, read 2026-12-25, for the hourly estimate)
    build: { provider: 'openrouter', base_url: OPENROUTER_URL, api_key_env: 'OPENROUTER_API_KEY', model: 'deepseek/deepseek-v4.1-flash-1214', usd_per_mtok_in: 0.013, usd_per_mtok_out: 0.21, extra: OR_EXTRA },
    fast: null,
    strong: null,   // the existing defaults: Claude Sonnet 5.5 for repairs, pictures and requests asked again; Gemini 3.8 Flash for video
    first_effort: undefined,   // escalate's own default (medium)
  },
  custom: { label: 'your own endpoint', key: null, build: null, fast: null, strong: null, first_effort: null },
}
export const PRESET_NAMES = Object.keys(PRESETS)
const isPreset = (name: string): name is PresetName => Object.hasOwn(PRESETS, name)

// Which preset serves the text models, and why: { name, why, build } or null for the settings as they are (an existing
// config with `patch` or `code_tiers` and no `build`, or a run that does not choose by keys, such as the tests).
// auto: choose by the keys there are (a person's own run); has(name): whether that key is set (never its value).
export function pickBuild(raw: RawConfig, { auto = false, has = (_key: string) => false }: { auto?: boolean, has?: (key: string) => boolean } = {}): PresetPick | null {
  const b: BuildSettings | null = raw.build && typeof raw.build === 'object' ? raw.build : raw.build ? { provider: String(raw.build) } : null
  // (each wrong value is one sentence that says what to write instead, never a silent other choice)
  if (b && b.model != null && !(typeof b.model === 'string' && b.model.trim()) && typeof b.model !== 'number') throw new Error('build.model must be a model name, such as "gemini-3.5-flash-lite".')
  if (b?.provider) {
    const name = String(b.provider).toLowerCase()
    if (!isPreset(name)) throw new Error(`build.provider must be one of ${PRESET_NAMES.join(', ')} (it is "${b.provider}").`)
    if (name === 'custom' && (!b.base_url || !b.model)) throw new Error('build.provider "custom" needs build.base_url (an OpenAI-compatible address, such as http://localhost:11434/v1) and build.model.')
    if (name !== 'custom' && b.base_url != null) throw new Error(`build.base_url is only for build.provider "custom" (it is "${name}"). Remove it, or set build.provider to "custom".`)
    if (name === 'custom') {
      let u: URL | null = null; try { u = new URL(String(b.base_url)) } catch { /* said below */ }
      if (!u || !/^https?:$/.test(u.protocol)) throw new Error('build.base_url must be a web address that starts with http:// or https://, such as http://localhost:11434/v1.')
      if (u.username || u.password) throw new Error('build.base_url must not hold a user name or password: put the key in a variable and name it in build.api_key_env.')
    }
    return { name, why: 'the settings say so (build.provider)', build: b, explicit: true }
  }
  if (b?.model && auto) {
    // a model with no provider: the provider the keys choose (the detailed settings, if any, still win field by field)
    const name = byKeys(has)
    if (name) return { name, why: `${keyWords(name)} was found`, build: b }
  }
  // (a config with only `patch`: an OpenRouter key moves the two edit tiers to it and nothing else, as before presets)
  if (auto && raw.patch && !raw.code_tiers && has('OPENROUTER_API_KEY')) return { name: 'openrouter', why: `${keyWords('openrouter')} was found`, build: {}, legacy: true }
  if (raw.patch || raw.code_tiers || !auto) return null
  const name = byKeys(has)
  return name ? { name, why: `${keyWords(name)} was found${name === 'openrouter' ? ' (the recommended setup)' : ''}`, build: {} } : null
}
const byKeys = (has: (key: string) => boolean): PresetName | null => (has('OPENROUTER_API_KEY') ? 'openrouter' : has('GEMINI_API_KEY') ? 'google' : has('OPENAI_API_KEY') ? 'openai' : null)
const keyWords = (name: PresetName) => `${name === 'openrouter' ? 'an OpenRouter' : name === 'google' ? 'a Google' : 'an OpenAI'} key (${PRESETS[name].key})`

// The preset laid under the config: a new raw config whose `patch`, `code_tiers`, `conductor` and `escalate` start from the
// preset and keep every field the config itself sets. A tier the config gives its own base_url is taken as it is.
export function layerPreset(raw: RawConfig, pick: PresetPick): RawConfig {
  const P = PRESETS[pick.name], b: BuildSettings = pick.build || {}
  if (pick.legacy) return { ...raw, code_tiers: { instant: { ...P.build }, builder: { ...P.build } } }
  // (every preset but custom has a build model; custom's is the config's own)
  let build: ModelSettings = pick.name === 'custom' ? { provider: 'custom', base_url: b.base_url, model: b.model, api_key_env: b.api_key_env || null, temperature: 0.2 } : { ...P.build }
  let fast = P.fast ? { ...P.fast } : null, strong = P.strong ? { ...P.strong } : null
  if (pick.name === 'custom' && !b.api_key_env) build.no_key = true
  if (b.model) {
    // one model for every text role: priced from the table where it is in it (else an estimate, or the host's own charge)
    const own = { model: String(b.model), usd_per_mtok_in: undefined, usd_per_mtok_out: undefined, price_from: undefined, ...priced(String(b.model)) }
    build = { ...build, ...own }
    // (the preset's reasoning setting is kept only where the named model takes it: OpenAI's GPT-5 and GPT-6 families take
    // "none"; a Gemini model's lowest level differs by model, so it is left to the model unless build.reasoning_effort says)
    if (pick.name === 'google' || pick.name === 'custom' || (pick.name === 'openai' && !/^gpt-[56]/.test(String(b.model)))) { delete build.reasoning_effort; delete build.effort_off }
    if (pick.name === 'openai') { delete build.extra; build.usd_per_mtok_in = PRICES[String(b.model)]?.usd_per_mtok_in; build.usd_per_mtok_out = PRICES[String(b.model)]?.usd_per_mtok_out }
    fast = null; strong = null
  }
  if (b.usd_per_mtok_in != null) build.usd_per_mtok_in = b.usd_per_mtok_in
  if (b.usd_per_mtok_out != null) build.usd_per_mtok_out = b.usd_per_mtok_out
  if (b.reasoning_effort != null) build.reasoning_effort = b.reasoning_effort
  if (b.temperature != null) build.temperature = b.temperature
  if (b.api_key_env && pick.name !== 'custom') build.api_key_env = b.api_key_env
  fast = fast || build
  const tiers: Partial<Record<TierName, ModelSettings | false>> = { ...(raw.code_tiers || {}) }
  const under = (name: TierName, d: ModelSettings) => { const own = tiers[name]; if (own === false) return; tiers[name] = own && own.base_url ? own : { ...d, ...(own || {}) } }
  under('instant', fast)
  under('builder', build)
  if (pick.name !== 'openrouter' || b.model) {
    // (on OpenRouter without a model of one's own, repair, pictures and asked-again keep their defaults: server/load-config.ts)
    under('repair', strong || build); under('vision', strong || build); under('strong', strong || build)
  }
  under('router', { ...fast, temperature: 0, max_tokens: 600 })
  // video: with a Google key, Google's own API watches it, whatever builds (server/load-config.ts); without one, OpenAI and a server of
  // one's own have no video model, so the pictures go to the vision tier
  if ((pick.name === 'openai' || pick.name === 'custom') && !pick.google_video) { if (tiers.video === undefined) tiers.video = false }
  const out: RawConfig = { ...raw, patch: raw.patch && raw.patch.base_url ? raw.patch : { ...build, ...(raw.patch || {}) }, code_tiers: tiers }
  // the text conductor follows the preset too, on its fast model, unless the config names its own
  if (raw.conductor === undefined) out.conductor = { ...fast, temperature: 0.2, max_tokens: 1200 }
  if (raw.escalate !== false && P.first_effort !== undefined && raw.escalate?.first_render_builder_effort === undefined) out.escalate = { ...(raw.escalate || {}), first_render_builder_effort: P.first_effort }
  return out
}
