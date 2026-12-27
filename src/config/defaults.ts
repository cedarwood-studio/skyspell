// The defaults every config starts from: the server's own settings, each voice's, and the two edit tiers'. The config
// loader (loadConfig) lays the file, the environment and a preset over them.
import type { ModelSettings, VoiceSettings } from './types.ts'

// The day the prices in this file, in config/presets.ts and in server/load-config.ts were last read from the vendors' pages:
// the start-up line's estimate is said to be at these prices. Change it when the prices are read again
// (test/prices-date.test.mjs holds the two together).
export const PRICES_READ = '2026-12-25'

export const GEMINI_URL = 'wss://generativelanguage.googleapis.com/ws/google.ai.generativelanguage.v1beta.GenerativeService.BidiGenerateContent'
export const DEFAULTS = {
  listen: { host: '127.0.0.1', port: 8793 },
  state_dir: null,   // none set: the person's own folder for their system (config/paths.ts), or an earlier work folder that already exists
  require_identity: false, identity_header: 'Tailscale-User-Login', allowed_logins: [], allowed_origins: [],
  daily_usd: 1.5, record_every_usd: 0.05, budget_check_cmd: null, budget_record_cmd: null, cwd: '.',
  keep_sessions: 30, dedupe_ms: 3000, code_progressive: true, code_target: 'react', resume_s: 120,
  patch: { provider: 'google', base_url: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-3.5-flash-lite',
    api_key_env: 'GEMINI_API_KEY', api_key_cmd: null, usd_per_mtok_in: 0.3, usd_per_mtok_out: 2.5, temperature: 0.2, max_tokens: 2000 },
  // the default voice provider's settings; `voices` below adds or overrides per provider
  voice: { provider: 'google', model: 'gemini-4-live', voice: 'Kore', api_key_env: 'GEMINI_API_KEY', api_key_cmd: null, url: GEMINI_URL,
    usd_per_min_in: 0.005, usd_per_min_out: 0.018, max_session_min: 15, idle_close_s: 90, renew_if_heard_s: 120, max_total_min: 60 },
}
export const VOICE_DEFAULTS: Record<string, VoiceSettings> = {
  google: { provider: 'google', label: 'Gemini Live', model: 'gemini-4-live', voice: 'Kore', api_key_env: 'GEMINI_API_KEY', api_key_cmd: null, url: GEMINI_URL,
    usd_per_min_in: 0.005, usd_per_min_out: 0.018, max_session_min: 15, idle_close_s: 90, renew_if_heard_s: 120, max_total_min: 60,
    // function results that start no speech when they worked (Gemini's SILENT scheduling); thinking_level unset keeps
    // the Live model's fast default, under which response scheduling is supported
    silent_on: ['quick_edit', 'point'], thinking_level: null },
  // GPT Live is billed by session seconds, which it reports. With Responses delegation (the default) a backend model
  // chooses and calls the tools; it is billed by tokens on top. `delegation: "client"` is the older path.
  openai: { provider: 'openai', label: 'GPT Live', model: 'gpt-live-1.1', voice: 'marin', api_key_env: 'OPENAI_API_KEY', api_key_cmd: null, url: 'wss://api.openai.com/v1/live/sessions',
    usd_per_min: 0.05, max_session_min: 15, idle_close_s: 90, renew_if_heard_s: 120, max_total_min: 60, settle_ms: 350, settle_max_ms: 1500,
    delegation: 'responses', responses: { model: 'gpt-6-luna', service_tier: 'priority', usd_per_mtok_in: 0.2, usd_per_mtok_out: 1.0 } },
}
// the two edit model tiers; any OpenAI-compatible host. Unset fields come from `patch` (host, key, prices: the
// defaults every tier starts from; the name is from the page mode an earlier version once had).
// Google's price for this model doubles on 2027-01-01 (its pricing page, read 2026-12-23): the table has both
export const VIDEO_PRICE_FROM = [{ from: '2027-01-01', usd_per_mtok_in: 1.5, usd_per_mtok_out: 7.5 }]
export const TIER_DEFAULTS: Record<string, ModelSettings> = {
  instant: { temperature: 0.2, max_tokens: 4000 },
  builder: { temperature: 0.2, max_tokens: 16000 },
}
