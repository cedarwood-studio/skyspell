// Who may use the server and what a page may load: the request gate (host, origin, the login header or the launch
// cookie), the content security policies of the tool page and the app frame, the headers every page answer carries,
// and the words a run starts with (the start-up summary and the page a browser with no session sees).
import { findKey } from '../config/settings.ts'
import { PRICES_READ } from '../config/defaults.ts'
import { hourCost, money } from '../pipeline/estimates.ts'
import { priceOf, ESTIMATE_PRICE } from '../pipeline/models.ts'
import { startCommand } from './launch.ts'
import { hasKey } from './keys.ts'
import type { IncomingMessage } from 'node:http'
import type { Config, LoadedConfig, ModelSettings } from '../config/types.ts'

// What the gate says of a request: why it is refused (with the host it named, when the refusal is for no session), or who
// made it (login, with require_identity) and the host it named
export type Gated = { no: 'bad host' | 'no identity' | 'login not allowed' | 'host not allowed' | 'cross-site' | 'cross-origin', login?: undefined, host?: undefined }
  | { no: 'no session', host: string, login?: undefined } | { no?: undefined, login: string | null, host: string }

export const LOOPBACK_HOST = /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])(:\d+)?$/

// who is asking, or why not. With require_identity the proxy's header is the gate; the listener must be reachable only by it.
export function gate(cfg: Pick<Config, 'require_identity' | 'identity_header' | 'allowed_logins' | 'allowed_hosts' | 'allowed_origins' | 'auth'>, req: IncomingMessage, { skipAuth = false }: { skipAuth?: boolean } = {}): Gated {
  const host = String(req.headers.host || '')
  if (!/^[A-Za-z0-9.:[\]-]{1,255}$/.test(host)) return { no: 'bad host' }
  let login: string | null = null
  if (cfg.require_identity) {
    login = String(req.headers[cfg.identity_header.toLowerCase()] || '')
    if (!login) return { no: 'no identity' }
    if (cfg.allowed_logins.length && !cfg.allowed_logins.includes(login)) return { no: 'login not allowed' }
  } else if (!LOOPBACK_HOST.test(host) && !(cfg.allowed_hosts || []).includes(host.replace(/:\d+$/, ''))) return { no: 'host not allowed' }
  // a request from another site, or from the app frame (its origin is opaque, so to this server it is another site),
  // is refused whatever identity the proxy adds: the frame may use the internet, but not this server
  // except a person following a link to the page (a top-level GET navigation): the sandboxed frame cannot navigate the top
  const followedLink = req.method === 'GET' && req.headers['sec-fetch-mode'] === 'navigate' && req.headers['sec-fetch-dest'] === 'document'
  if (req.headers['sec-fetch-site'] === 'cross-site' && !followedLink) return { no: 'cross-site' }
  const origin = req.headers.origin
  if (origin && origin !== `https://${host}` && origin !== `http://${host}` && !cfg.allowed_origins.includes(origin)) return { no: 'cross-origin' }
  // a run for one person on their own computer: the launch secret (server/localauth.ts) must have been exchanged for this cookie
  if (cfg.auth && !skipAuth && !cfg.auth.ok(req)) return { no: 'no session', host }
  return { login, host }
}

// What this run found and what it will do with it, in the words the terminal and the top of the page both use. Names of
// variables, never values.
export function describeStart(cfg: LoadedConfig, cmd = startCommand()) {
  // (the cast: filter(Boolean) has dropped the nulls)
  const found = [['Google', 'GEMINI_API_KEY'], ['OpenRouter', 'OPENROUTER_API_KEY'], ['OpenAI', 'OPENAI_API_KEY']].map(([vendor, env]) => { const f = findKey(env); return f.value ? { vendor, source: f.source } : null }).filter(Boolean) as { vendor: string, source: string | null }[]
  const b = cfg.code_tiers.builder, can_build = hasKey(b)
  const voices = (Object.values(cfg.voices) as any[]).filter(hasKey)
  const v = voices.find(x => x.provider === cfg.voice_default) || voices[0] || null
  const host = hostName(b)
  if (!can_build) {
    const want = b.no_key || !b.api_key_env ? '' : ` (${b.api_key_env})`
    const what = cfg.build?.explicit ? `The settings choose ${cfg.build.label} for building, but its key${want} is not set, so nothing can be built yet.` : 'No API key found, so nothing can be built yet.'
    return { ok: false, can_build, can_talk: !!v, found, summary: `${what} Set OPENROUTER_API_KEY, GEMINI_API_KEY (a free key from https://aistudio.google.com/apikey) or OPENAI_API_KEY, then start again. For example, run read -rs GEMINI_API_KEY && export GEMINI_API_KEY, paste the key and press Enter (it stays out of your shell history), then ${cmd}` }
  }
  const hour = hourCost({ voice: v, fast: cfg.code_tiers.instant, first: b })
  const names = found.map(f => `${f.vendor} key (${f.source})`)
  const from = found.length ? `Found your ${names.length > 2 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names.join(' and ')}.` : b.no_key ? '' : 'Keys come from api_key_cmd in the config.'
  // why each was chosen, when more than one key could have been (one key found says it already)
  const several = found.length > 1
  const talk = v ? `Talk uses ${v.label} (${v.model})${several && cfg.voice_why && v.provider === cfg.voice_default ? `, because ${cfg.voice_why}` : ''}${voices.length > 1 ? `; ${voices.filter(x => x !== v).map(x => x.label).join(' and ')} is in the Voice menu too` : ''}.`
    : 'There is no voice key, so typing only: a Google key (GEMINI_API_KEY) or an OpenAI key (OPENAI_API_KEY) adds voice.'
  const build = `Apps are built by ${b.model}${host ? ` through ${host}` : ''}${cfg.build && (several || cfg.build.explicit) ? `, because ${cfg.build.why}` : ''}.`
  const unpriced = [b, cfg.code_tiers.instant].some(P => (priceOf(P) as any).estimate && !/openrouter\.ai/.test(String(P.base_url)))
  return { ok: true, can_build, can_talk: !!v, found, voice: v ? v.model : null, build_model: b.model, build_provider: host, hour_usd: hour, daily_usd: cfg.daily_usd,
    summary: [from, talk, build, `About ${money(hour)} an hour (an estimate at the prices of ${PRICES_READ}${unpriced ? `; ${b.model} has no listed price here, so it is counted at an estimated $${ESTIMATE_PRICE.in} in and $${ESTIMATE_PRICE.out} out per million tokens; set usd_per_mtok_in and usd_per_mtok_out in build, 0 for a model on this computer, to count it exactly` : ''}); it stops for the day at ${money(cfg.daily_usd)}.`].filter(Boolean).join(' ') }
}
// the host a model is reached through, in the words a person knows it by
// (the host and port only: never a user name, password or query an address might carry)
const hostName = (P: ModelSettings) => {
  if (!P.base_url) return ''
  let h; try { h = new URL(String(P.base_url)) } catch { return 'the address in the settings' }
  return /(^|\.)openrouter\.ai$/.test(h.hostname) ? 'OpenRouter' : h.hostname === 'generativelanguage.googleapis.com' ? 'Google' : h.hostname === 'api.openai.com' ? 'OpenAI' : h.host
}

// What a browser with no session sees: the page's own words, no script, nothing of the app.
export function noSessionPage(hadToken: boolean, cmd = startCommand()) {
  const msg = hadToken
    ? 'That link was already used, or it is not the one this run printed. If you opened it in this browser, reload the address without the part after the question mark. Otherwise, start Skyspell again and use the new link it prints.'
    : `Skyspell opens from the link its start-up message prints. Start it again (for example with <code>${cmd}</code>) and use that link; it is made new each time.`
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Skyspell</title><style>body{font:16px/1.5 system-ui,sans-serif;max-width:34rem;margin:15vh auto;padding:0 1rem;color:#222}@media (prefers-color-scheme:dark){body{background:#161616;color:#ddd}}</style></head><body><h1>This page needs its start link</h1><p>${msg}</p></body></html>\n`
}

// The tool page: scripts only from this server, frames only from this server (the app frame), no third party.
export function pageCsp(host: string) {
  return `default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self'; connect-src 'self' wss://${host} ws://${host}; media-src 'self'; frame-src 'self'; manifest-src 'self'; worker-src 'self'; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`
}
// The app frame: inline script and style (the generated app and the vendored libraries, all inlined), eval for
// running each new version, and the internet over https: scripts, styles, images, fonts, media and data from any
// https host (CDN libraries, real pictures, public APIs), and workers from blob: (some map and chart libraries).
// Still no frames, no plugins and no forms sent anywhere. The frame's origin is opaque, so a request it makes to this
// server carries no usable identity: the gate refuses it (Origin: null, or Sec-Fetch-Site: cross-site).
// The sandbox directive repeats the iframe's sandbox, so the document is sandboxed even opened alone.
export const FRAME_CSP = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https:; style-src 'unsafe-inline' https:; img-src data: blob: https:; media-src data: blob: https:; font-src data: https:; connect-src https: wss:; frame-src 'none'; child-src 'none'; worker-src blob:; manifest-src 'none'; object-src 'none'; form-action 'none'; base-uri 'none'; frame-ancestors 'self'; sandbox allow-scripts allow-forms"

export function headers(host: string, type: string) {
  return {
    'content-type': type, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
    'content-security-policy': pageCsp(host),
    'permissions-policy': 'microphone=(self), display-capture=(self)',
  }
}
