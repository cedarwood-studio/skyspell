// The shapes of the settings, as types only (nothing here runs). `loadConfig` (server/load-config.ts) returns a Config; the
// provider presets (config/presets.ts) are Presets. Every shape is exact: a field the code does not read is a type error
// here, and a config file or SKYSPELL_* variable that names one gets a warning at start (config/settings.ts, the same
// names as these). The one way out is ProviderExtras, for what is passed to a vendor as it is. docs/run-it.md and
// docs/how-it-works.md are the reference for what each field means.

// Fields handed to a vendor as they are, in whatever shape that vendor takes (OpenRouter's provider routing, a service
// tier, Gemini's generationConfig or realtimeInputConfig, GPT Live's reasoning settings): never read by name here.
export type ProviderExtras = Record<string, unknown>

// a price that changes on a date: from that day (YYYY-MM-DD) on, these prices count
export interface PriceFrom { from: string, usd_per_mtok_in?: number, usd_per_mtok_out?: number }

// One text model on an OpenAI-compatible chat endpoint: the `patch` base settings, each of `code_tiers`, a preset's roles.
export interface ModelSettings {
  provider?: string
  label?: string
  base_url?: string
  model?: string
  api_key_env?: string | null
  // a command and its arguments, as a list
  api_key_cmd?: string[] | null
  usd_per_mtok_in?: number
  usd_per_mtok_out?: number
  price_from?: PriceFrom[]
  // what a call is counted at when its host reports no usage
  usd_per_call_fallback?: number
  // null: the request leaves the field out (the conductor on OpenAI's reasoning models)
  temperature?: number | null
  max_tokens?: number | null
  // the name the limit goes under where a host takes it as another name (OpenAI's max_completion_tokens)
  max_tokens_field?: string
  max_completion_tokens?: number
  reasoning_effort?: string
  effort_off?: string
  // a server of one's own that takes no key
  no_key?: boolean
  // the video tier only: `chat` (a video_url part on a chat endpoint) or `gemini` (Google's generateContent), the frames
  // a second Gemini looks at, and Gemini's generationConfig fields
  api?: 'chat' | 'gemini'
  fps?: number
  generation?: ProviderExtras
  // fields sent with every request as they are (OpenRouter's provider routing, a service tier)
  extra?: ProviderExtras
}

// The text conductor (live/conductor.ts): a text model, how it takes a picture, and how long a quiet typed session lasts.
export interface ConductorSettings extends ModelSettings {
  look_picture?: LookPicture
  idle_s?: number
}

export type LookPicture = 'direct' | 'vision' | 'off'

// GPT Live's backend model, when it delegates the tool calls (Responses delegation)
export interface VoiceBackend {
  model?: string
  service_tier?: string
  reasoning?: ProviderExtras
  max_output_tokens?: number
  usd_per_mtok_in?: number
  usd_per_mtok_out?: number
  // the vendor's own search beside the tools, an experiment (docs/vendor-search.md)
  web_search?: boolean
}

// One live voice: Gemini Live (`google`) or GPT Live (`openai`).
export interface VoiceSettings {
  provider: string
  label?: string
  model: string
  voice?: string
  api_key_env?: string | null
  // a command and its arguments, as a list
  api_key_cmd?: string[] | null
  url?: string
  // prices: by the minute heard and spoken (Gemini Live), or by the session minute (GPT Live)
  usd_per_min_in?: number
  usd_per_min_out?: number
  usd_per_min?: number
  max_session_min?: number
  idle_close_s?: number
  renew_if_heard_s?: number
  max_total_min?: number
  // fresh vendor connections a session may open within reopen_window_s before it ends instead
  reopen_max?: number
  reopen_window_s?: number
  look_picture?: LookPicture
  look_pictures_before_renew?: number
  // Gemini Live: tool results that start no speech when they worked, its thinking level, its input settings as Gemini
  // takes them, the notice that asks for a few words before a wait, and the vendor's own search (an experiment)
  silent_on?: string[]
  thinking_level?: string | null
  realtime_input_config?: ProviderExtras
  ack_wait?: boolean
  search?: boolean
  // GPT Live: `responses` (a backend model calls the tools) or `client`; for client delegation, how long to wait for
  // the last words of a request and the vendor's acknowledgement delay
  delegation?: 'responses' | 'client'
  responses?: VoiceBackend
  settle_ms?: number
  settle_max_ms?: number
  acknowledgement_delay_ms?: number
}

export type PresetName = 'google' | 'openai' | 'openrouter' | 'custom'

// A provider preset: who it is for, the key that selects it, and its roles (null: the role keeps the existing default).
export interface Preset {
  label: string
  key: string | null
  build: ModelSettings | null
  fast: ModelSettings | null
  strong: ModelSettings | null
  first_effort?: string | null
}

// The preset chosen for a run and why (pickBuild), or null for the settings as they are.
export interface PresetPick {
  name: PresetName
  why: string
  build: BuildSettings
  explicit?: boolean
  legacy?: boolean
  google_video?: boolean
}

// `build`: the short way to choose the text models (config/presets.ts), a provider name or these fields
export interface BuildSettings {
  provider?: string
  model?: string
  base_url?: string
  api_key_env?: string | null
  usd_per_mtok_in?: number
  usd_per_mtok_out?: number
  reasoning_effort?: string
  temperature?: number
}

// The text model tiers by role. instant and builder are always there after loading; the others follow from them.
export type TierName = 'instant' | 'builder' | 'repair' | 'vision' | 'video' | 'strong' | 'router'

// The escalation ladder (pipeline/escalate.ts ESCALATE_DEFAULTS has each one's default and meaning)
export interface EscalateSettings {
  enabled?: boolean
  first_render?: 'builder' | 'strong'
  first_render_effort?: string | null
  first_render_builder_effort?: string | null
  restart_window_ms?: number
  restart_max_chars?: number
  present_effort?: string | null
  present_watch_s?: number
  present_settle_s?: number
  present_max_per_session?: number
  auto_retry?: boolean
  fast_first_token_s?: number
  strong_first_token_s?: number
  breaker_after?: number
  breaker_window_min?: number
  breaker_hold_min?: number
  window_min?: number
  similar_when_unhappy?: number
  related_floor?: number
}

// The provider a built-in helper or the search runs on: the key it uses (docs/agents-builtin.md)
export type HelperProvider = 'google' | 'openai' | 'openrouter'
// Which program a helper runs as: built in (an agent loop in this process, on the user's model key) or Claude Code
export type HelperBackend = 'builtin' | 'claude'

// The background team (agents/team.ts TEAM_DEFAULTS; the built-in one: agents/builtin-team.ts)
export interface TeamSettings {
  enabled?: boolean
  backend?: HelperBackend
  // the built-in backend: the provider and model it runs on, and its limits per job
  provider?: HelperProvider | null
  agent_model?: string | null
  max_steps?: number
  max_usd?: number
  time_limit_min?: number
  memory_max?: string
  cpu_quota?: string
  max_load?: number
  min_available_mb?: number
  wait_for_room_min?: number
  claude?: string
  bwrap?: string
  model?: string | null
  // a command and its arguments, as a list
  token_cmd?: string[] | null
  credentials?: string
}

// The thinking tool (agents/think.ts THINK_DEFAULTS; the built-in one: agents/builtin-think.ts); the login and the program
// are the team's unless set here
export interface ThinkSettings {
  enabled?: boolean
  backend?: HelperBackend
  // the built-in backend: the provider and model it runs on, and its limits per question
  provider?: HelperProvider | null
  agent_model?: string | null
  max_steps?: number
  max_usd?: number
  model?: string | null
  timeout_s?: number
  max_calls?: number
  max_chars?: number
  memory_max?: string
  cpu_quota?: string
  claude?: string
}

// The built-in helpers' web search (agents/research.ts): whose search, or off; and what one search is counted at
export interface SearchSettings {
  provider?: HelperProvider | 'off'
  usd_per_search?: number
}

// Sharing by link (share/share.ts shareConfig)
export interface ShareSettings {
  endpoint?: string
  secret?: string
  bar_text?: string
  bar_link?: string
  report_link?: string
  make_link?: string
  previous?: string[]
}

// "Show the problem" (pipeline/show-problem.ts)
export interface DemoSettings {
  grace_s?: number
}

// keys in the config file, by vendor (config/settings.ts setFileKeys; the names are read in any case)
export interface KeySettings {
  google?: string
  gemini?: string
  openrouter?: string
  openai?: string
}

// The launch token's sessions (server/localauth.ts LaunchAuth), as the start-up and the request gate use them. req is a
// request as node:http has it; only its headers are read.
export interface LaunchSessions {
  token: string
  fixed: boolean
  ok(req: { headers: { cookie?: string } }): boolean
  exchange(given: string | null): string | null
  setCookie(sid: string, secure?: boolean): string
  setPort(port: number): void
}

// A config as read (the file with the SKYSPELL_* variables laid over it), before the preset and the defaults. Every
// setting is optional here; Config is the same settings once filled in.
export interface RawConfig {
  listen?: { host?: string, port?: number }
  state_dir?: string | null
  require_identity?: boolean
  identity_header?: string
  allowed_logins?: string[]
  allowed_origins?: string[]
  allowed_hosts?: string[]
  daily_usd?: number
  record_every_usd?: number
  budget_check_cmd?: string[] | null
  budget_record_cmd?: string[] | null
  cwd?: string
  keep_sessions?: number
  dedupe_ms?: number
  code_progressive?: boolean
  code_target?: string
  resume_s?: number
  build?: BuildSettings | string | null
  patch?: ModelSettings
  // false turns a tier off (the video tier: no video model)
  code_tiers?: Partial<Record<TierName, ModelSettings | false>>
  voice?: Partial<VoiceSettings>
  voices?: Partial<Record<string, Partial<VoiceSettings>>>
  voice_default?: string
  conductor?: ConductorSettings | false
  escalate?: EscalateSettings | false
  router?: boolean
  router_timeout_ms?: number
  team?: TeamSettings
  think?: ThinkSettings
  search?: SearchSettings
  share?: ShareSettings
  demo?: DemoSettings
  name_apps?: boolean
  keys?: KeySettings
}

// The settings of one run, after the defaults, the config file, the SKYSPELL_* variables and the preset are laid together.
export interface Config {
  listen: { host: string, port: number }
  state_dir: string
  require_identity: boolean
  identity_header: string
  allowed_logins: string[]
  allowed_origins: string[]
  allowed_hosts?: string[]
  daily_usd: number
  record_every_usd: number
  budget_check_cmd: string[] | null
  budget_record_cmd: string[] | null
  cwd: string
  keep_sessions: number
  dedupe_ms: number
  code_progressive: boolean
  code_target: string
  resume_s: number
  patch: ModelSettings
  // the voice the toolbar starts with, and every voice by provider
  voice: VoiceSettings
  voice_default: string
  voice_why?: string | null
  voices: Record<string, VoiceSettings>
  // the text model tiers by role: instant, builder, router, and the others the presets and defaults add
  code_tiers: Partial<Record<TierName, ModelSettings>>
  // what chose the text models, for the start-up line (not the `build` setting itself)
  build?: { provider: string, label: string, explicit: boolean, why: string } | null
  escalate?: EscalateSettings
  // on unless the config sets router to false
  router?: boolean
  router_timeout_ms?: number
  // null: no text conductor is set up
  conductor?: ConductorSettings | null
  team?: TeamSettings
  think?: ThinkSettings
  search?: SearchSettings
  // null: sharing is off
  share?: Required<Pick<ShareSettings, 'endpoint' | 'secret' | 'bar_text' | 'bar_link' | 'report_link' | 'make_link'>> & { previous?: string[] } | null
  demo?: DemoSettings
  name_apps?: boolean
  keys?: KeySettings
  // where the settings came from, and what to tell the person about them
  config_file?: string | null
  config_dir?: string | null
  env_used?: string[]
  // (unset when there is nothing to say and the run is not a person's own: the tests and tools)
  warnings?: string[]
  // set at start for a local run: the launch token
  auth?: LaunchSessions
  // what the preflight turned off (the config or this machine keeps it off), and why (server/preflight.ts applyPreflight)
  off?: Partial<Record<'team' | 'think', string>>
}

// A Config as loadConfig returns it. Every text tier but video is set, each laid over the defaults' patch, so each has a
// provider, an address and a model (pipeline/models.ts ChatModel); video is set only when there is a model for it.
type TierWithHost = ModelSettings & { provider: string, base_url: string, model: string }
// Every voice starts from its defaults (config/defaults.ts VOICE_DEFAULTS), which give each an address, a session length and an
// idle limit.
type VoiceWithDefaults = VoiceSettings & { url: string, max_session_min: number, idle_close_s: number }
export type LoadedConfig = Omit<Config, 'code_tiers' | 'voice' | 'voices'> & {
  code_tiers: Record<'instant' | 'builder' | 'repair' | 'vision' | 'strong' | 'router', TierWithHost> & { video?: TierWithHost }
  voice: VoiceWithDefaults, voices: Record<string, VoiceWithDefaults>
}
