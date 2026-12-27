// Which backend each helper (the thinking tool and the background team) runs on, and on which model and key; and whose
// search the built-in ones use. Decided at start from the config and the keys present (docs/agents-builtin.md):
//   - think.backend / team.backend: "builtin" (the default: an agent loop in this process, agents/builtin-think.ts and
//     agents/builtin-team.ts) or "claude" (Claude Code in a sandbox, agents/think.ts and agents/team.ts; Linux only).
//   - the built-in helpers run on think.provider / team.provider when set, else on the provider the text models were
//     chosen for (the preset, config/presets.ts) when it is Google, OpenAI or OpenRouter and its key is there, else on the
//     first of OpenRouter, Google and OpenAI with a key (the presets' own order). The model is agent_model, else the
//     provider's default below.
//   - the search: search.provider when set ("off" turns it off), else the first of Google, OpenAI and OpenRouter with a
//     key (agents/research.ts SEARCH_ORDER says why that order).
// The static check the background agent runs on a candidate app is here too, since it needs the kinds of app (targets/).
import { transformSync } from 'esbuild'
import { parseHTML } from 'linkedom'
import { PRICES } from '../config/presets.ts'
import { SEARCH_MODELS, SEARCH_ORDER, USD_PER_SEARCH } from '../agents/research.ts'
import type { SearchModel } from '../agents/research.ts'
import type { AgentModel } from '../agents/loop.ts'
import type { Config, HelperProvider } from '../config/types.ts'
import { TARGETS } from '../targets/index.ts'
import { EditParser, applyEvents } from '../../public/code-edits.js'

export const KEY_OF: Record<HelperProvider, string> = { google: 'GEMINI_API_KEY', openai: 'OPENAI_API_KEY', openrouter: 'OPENROUTER_API_KEY' }
const WORDS: Record<HelperProvider, string> = { google: 'Google', openai: 'OpenAI', openrouter: 'OpenRouter' }
const MODEL_ORDER: HelperProvider[] = ['openrouter', 'google', 'openai']
const isHelper = (p: unknown): p is HelperProvider => p === 'google' || p === 'openai' || p === 'openrouter'

// The default model of a built-in helper, by provider: a capable reasoning model from the price table (config/presets.ts
// PRICES), at medium effort. OpenRouter reports each call's charge, which is what is counted; its model's listed price
// (the strong tier's, server/load-config.ts) is what a call is priced at before it is sent (agents/loop.ts, the cost cap).
export const AGENT_MODELS: Record<HelperProvider, AgentModel> = {
  google: { provider: 'google', base_url: 'https://generativelanguage.googleapis.com/v1beta/openai', model: 'gemini-4-hydrogen', ...PRICES['gemini-4-hydrogen'], api_key_env: KEY_OF.google, reasoning_effort: 'medium' },
  openai: { provider: 'openai', base_url: 'https://api.openai.com/v1', model: 'gpt-5.4-mini', ...PRICES['gpt-5.4-mini'], api_key_env: KEY_OF.openai, reasoning_effort: 'medium' },
  openrouter: { provider: 'openrouter', base_url: 'https://openrouter.ai/api/v1', model: 'anthropic/claude-sonnet-5.5', usd_per_mtok_in: 2, usd_per_mtok_out: 10, api_key_env: KEY_OF.openrouter, reasoning_effort: 'low' },
}
// the model for a provider and a model name of the config's: priced from the table when it is in it
export function agentModel(provider: HelperProvider, name?: string | null): AgentModel {
  const base = AGENT_MODELS[provider]
  if (!name || name === base.model) return { ...base }
  const known = PRICES[name]
  return { ...base, model: name, usd_per_mtok_in: known?.usd_per_mtok_in, usd_per_mtok_out: known?.usd_per_mtok_out, price_from: known?.price_from }
}

export type SearchPlan = { provider: HelperProvider, key_env: string, model: SearchModel, usd_per_search: number }
// A helper as planned: off (and why), on Claude Code, or built in on a provider's model
export type HelperPlan = { on: false, why: string, backend: 'builtin' | 'claude' } | { on: true, backend: 'claude' } | { on: true, backend: 'builtin', provider: HelperProvider, key_env: string, model: AgentModel }
export type Plan = { search: SearchPlan | null, think: HelperPlan, team: HelperPlan }

// has(env name): whether that key is set (never its value)
export function planHelpers(cfg: Pick<Config, 'think' | 'team' | 'search' | 'build' | 'off'>, has: (envName: string) => boolean): Plan {
  const keyed = (p: HelperProvider) => has(KEY_OF[p])
  const S = cfg.search || {}
  let search: SearchPlan | null = null
  if (S.provider !== 'off') {
    const p = isHelper(S.provider) ? (keyed(S.provider) ? S.provider : null) : SEARCH_ORDER.find(keyed) || null
    if (p) search = { provider: p, key_env: KEY_OF[p], model: searchModel(p), usd_per_search: S.usd_per_search ?? USD_PER_SEARCH }
  }
  const one = (name: 'think' | 'team'): HelperPlan => {
    const H = cfg[name] || {}
    const backend = H.backend === 'claude' ? 'claude' : 'builtin'
    if (H.enabled === false) return { on: false, backend, why: cfg.off?.[name] || `turned off in the config (${name}.enabled is false)` }
    if (backend === 'claude') return { on: true, backend }
    if (H.provider != null && !isHelper(H.provider)) return { on: false, backend, why: `${name}.provider must be google, openai or openrouter` }
    const preset = cfg.build?.provider
    const p = H.provider ? (keyed(H.provider) ? H.provider : null) : isHelper(preset) && keyed(preset) ? preset : MODEL_ORDER.find(keyed) || null
    if (!p) return { on: false, backend, why: H.provider ? `${name}.provider is ${H.provider}, and no ${WORDS[H.provider]} key (${KEY_OF[H.provider]}) was found` : 'no Google, OpenAI or OpenRouter key was found (it runs on one of them)' }
    return { on: true, backend, provider: p, key_env: KEY_OF[p], model: agentModel(p, H.agent_model) }
  }
  return { search, think: one('think'), team: one('team') }
}
function searchModel(p: HelperProvider): SearchModel {
  const m = SEARCH_MODELS[p], known = PRICES[m.model]
  return { ...m, ...(known ? { usd_per_mtok_in: known.usd_per_mtok_in, usd_per_mtok_out: known.usd_per_mtok_out } : {}) }
}

// The start-up and preflight line for a helper
export function planLine(label: string, h: HelperPlan, search: SearchPlan | null) {
  if (!h.on) return `${label}: off, ${h.why}.`
  if (h.backend === 'claude') return `${label}: on, Claude Code in a sandbox. It runs a contained Claude Code session with open internet access on your Claude Code login (see the README, "Where your data goes").`
  return `${label}: on, built in, on ${h.model.model} (your ${WORDS[h.provider]} key)${search ? `; web search through ${WORDS[search.provider]} (your ${WORDS[search.provider]} key)` : '; no web search (search.provider is off or no key for it)'}. What it is asked goes to ${WORDS[h.provider]}${search && search.provider !== h.provider ? ` and its searches to ${WORDS[search.provider]}` : ''}; pages it reads are fetched from this computer.`
}

// The static check of a candidate app, by kind: the kind's own lint, and that every script parses (JSX for React and
// Preact; each inline script of an HTML app). Parsing only: nothing of the candidate runs here. null when it passes.
export function staticCheck(kind: string, source: string): string | null {
  if (!source.trim()) return 'the app is empty'
  if (source.length > 200000) return `the app is too large (${Math.round(source.length / 1000)} kB; at most 200 kB)`
  const T = TARGETS[kind]
  const bad = T && 'lint' in T && typeof T.lint === 'function' ? T.lint(source) : null
  if (bad) return bad.message.slice(0, 300)
  const parse = (code: string, loader: 'js' | 'jsx', where: string) => {
    try { transformSync(code, { loader, format: 'esm', logLevel: 'silent' }); return null } catch (e) {
      const m = e && typeof e === 'object' && 'errors' in e && Array.isArray(e.errors) ? e.errors[0] : null
      return `${where} does not parse: ${m ? `${String(m.text)}${m.location ? ` (line ${m.location.line})` : ''}` : String(e).slice(0, 200)}`
    }
  }
  if (kind === 'react' || kind === 'preact') return parse(source, 'jsx', T?.file || 'the app')
  const { document } = parseHTML(source)
  let i = 0
  for (const s of [...document.querySelectorAll('script')]) {
    i++
    const type = String(s.getAttribute('type') || '').toLowerCase()
    if (s.getAttribute('src') || (type && !/^(module|text\/javascript|application\/javascript)$/.test(type))) continue
    const r = parse(s.textContent || '', 'js', `script ${i}`)
    if (r) return r
  }
  return null
}

// one parsed block of the edit format (public/code-edits.js EditParser)
type EditEvent = { file?: string, edit?: { search: string, replace: string }, none?: string }
// The background agent's edits (agents/builtin-team.ts edit_app), in the builder's edit format (public/code-edits.js):
// every block must be closed and apply, or nothing changes
export function applyEditText(source: string, text: string): { source: string, why?: string } {
  const events: EditEvent[] = []
  const parser = new EditParser((ev: EditEvent) => events.push(ev))
  parser.feed(String(text))
  if (parser.end().unfinished) return { source, why: 'a block was not closed' }
  if (!events.some(e => e.file != null || e.edit)) return { source, why: 'no FILE block and no SEARCH/REPLACE block was found' }
  // (the cast: code-edits.js is plain JavaScript; applyEvents returns the source and the edits that failed, each with why)
  const out = applyEvents(source, events) as { source: string, failed: { why?: string }[] }
  if (out.failed.length) return { source, why: `${out.failed.length} block(s) did not match (${out.failed.map(f => f.why).join('; ')}); read the file again and copy the lines exactly` }
  return { source: out.source }
}
