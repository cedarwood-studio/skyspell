// One run of a built-in helper (agents/builtin-think.ts, agents/builtin-team.ts): pi-agent-core's agent loop over pi-ai's
// OpenAI-compatible streaming, on the user's own key, with this project's limits around it. docs/agents-builtin.md has the
// vetting of the two packages and what is turned off in them.
//
// Limits: a number of model calls (steps), a time limit, a cost cap per run, the daily stop (spend.check before each call)
// and an abort signal (Cancel, Stop everything, the page going away). Every model answer is priced as it arrives: the
// provider's own charge where it reports one (OpenRouter), else the price table (pipeline/models.ts priceOf), and added to
// the daily stop's ledger at once, so a run that is stopped halfway has counted what it spent.
//
// The stream function is a parameter (the stub seam): a test passes a scripted one (pi-ai's createFauxCore) or points the
// real one at a stand-in host (test/fake-host.mjs).
import { runAgentLoop } from '@earendil-works/pi-agent-core'
import type { AgentEvent, AgentMessage, AgentTool, AgentToolResult, StreamFn } from '@earendil-works/pi-agent-core'
import { openAICompletionsApi } from '@earendil-works/pi-ai/api/openai-completions.lazy'
import { createAssistantMessageEventStream } from '@earendil-works/pi-ai'
import type { AssistantMessage, Model, OpenAICompletionsCompat, SimpleStreamOptions, ThinkingLevel } from '@earendil-works/pi-ai'
import { priceOf } from '../pipeline/models.ts'
import { redact } from '../config/secrets.ts'
import type { ModelSettings } from '../config/types.ts'

export type { AgentTool, StreamFn }
// The model a helper runs on: a text model as the config has it (an OpenAI-compatible address, a name, prices)
export type AgentModel = ModelSettings & { provider: string, base_url: string, model: string }
export type Limits = { maxSteps: number, timeoutMs: number, maxUsd: number }
// how a run ended
export type RunEnd = 'done' | 'steps' | 'time' | 'cost' | 'budget' | 'cancelled' | 'error'
export type RunResult = { ok: boolean, text: string, end: RunEnd, why?: string, steps: number, usd: number, ms: number }
// what a run tells its caller as it goes: a model call starts, a tool starts or ends
export type Progress = { kind: 'step', n: number } | { kind: 'tool', name: string, args: Record<string, unknown> } | { kind: 'tool_end', name: string, ok: boolean }
// the daily stop as a run uses it (server/spend.ts)
export type Ledger = { check(provider: string, usd: number): string | null, add(provider: string, usd: number, purpose: string): void }

// what every request says it is (no attribution headers: pi's own would name pi.dev to OpenRouter)
export const AGENT_USER_AGENT = 'Skyspell/0.1'
const api = openAICompletionsApi()

// pi-ai's model for one of ours. Gemini's OpenAI-compatible endpoint takes max_tokens and no `store` field.
export function piModel(M: AgentModel): Model<'openai-completions'> {
  const p = priceOf(M)
  const google = /generativelanguage\.googleapis\.com/.test(M.base_url)
  const compat: OpenAICompletionsCompat = google ? { supportsStore: false, maxTokensField: 'max_tokens', supportsDeveloperRole: false } : M.max_tokens_field === 'max_tokens' ? { maxTokensField: 'max_tokens' } : {}
  return { id: M.model, name: M.label || M.model, api: 'openai-completions', provider: M.provider, baseUrl: M.base_url.replace(/\/+$/, ''), reasoning: !!M.reasoning_effort && M.reasoning_effort !== 'none',
    input: ['text', 'image'], cost: { input: p.in, output: p.out, cacheRead: p.in, cacheWrite: p.in }, contextWindow: 200000, maxTokens: M.max_tokens || 8000, compat }
}
const LEVELS = new Set(['minimal', 'low', 'medium', 'high', 'xhigh'])
const level = (effort: string | undefined): ThinkingLevel | undefined => (effort && LEVELS.has(effort) ? effort as ThinkingLevel : undefined)

// The headers a model request may carry. The openai SDK under pi-ai adds others of its own: the user's OPENAI_ORG_ID,
// OPENAI_PROJECT_ID and OPENAI_CUSTOM_HEADERS from the environment (sent to whatever host the request is for, Google's and
// OpenRouter's too), and a description of this machine (X-Stainless-OS, -Arch, -Runtime-Version). None of them goes out.
const SENT_HEADERS = new Set(['authorization', 'content-type', 'accept', 'user-agent'])
// fetch for one model host: only to that host, only those headers
export function quietFetch(base: string, f: typeof fetch = globalThis.fetch): typeof fetch {
  const host = new URL(base).host
  return (input, init) => {
    const url = new URL(input instanceof Request ? input.url : String(input))
    if (url.host !== host) return Promise.reject(new Error(`a model request to ${url.host}, not the model's host, was not sent`))
    const given = new Headers(init?.headers ?? (input instanceof Request ? input.headers : undefined)), headers = new Headers()
    for (const [k, v] of given) if (SENT_HEADERS.has(k)) headers.set(k, v)
    return f(url, { ...init, headers })
  }
}

// The real stream function: pi-ai's OpenAI-compatible streaming with the key, our user agent and no attribution, the cache
// retention given (so pi-ai reads no PI_CACHE_RETENTION from the environment), one retry at most, and quietFetch.
export const realStream = (key: string): StreamFn => (model, context, options) =>
  api.streamSimple(model, context, { ...options, apiKey: key, identity: { userAgent: { custom: AGENT_USER_AGENT } }, cacheRetention: 'short', maxRetries: 1, fetch: quietFetch(model.baseUrl) })

// an answer that never went to the provider: the run was stopped, or a limit refused the call
function refused(m: Model<string>) {
  const s = createAssistantMessageEventStream()
  const error: AssistantMessage = { role: 'assistant', content: [], api: m.api, provider: m.provider, model: m.id, stopReason: 'aborted', timestamp: Date.now(),
    usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } }
  s.push({ type: 'error', reason: 'aborted', error })
  s.end(error)
  return s
}
// a tool result of plain text
export const textResult = (text: string, isError = false): AgentToolResult<null> => ({ content: [{ type: 'text', text }], details: null, ...(isError ? { isError: true } : {}) })

// What one answer cost: the provider's charge when it reported one, else its tokens at the table's prices
export function answerCost(M: AgentModel, m: AssistantMessage) {
  const u = m.usage
  if (!u) return 0
  if (u.cost?.totalFromProvider && typeof u.cost.total === 'number') return u.cost.total
  const p = priceOf(M)
  return ((u.input + u.cacheRead + u.cacheWrite) * p.in + u.output * p.out) / 1e6
}
// What a request will cost at least before it is sent: its input, about four characters a token and 3,000 tokens for each
// picture (pipeline/models.ts estimateUsage counts the same way), at the model's input price
export function inputTokens(messages: readonly unknown[]) {
  let chars = 0, pictures = 0
  const walk = (v: unknown): void => {
    if (typeof v === 'string') { chars += v.length; return }
    if (Array.isArray(v)) { for (const x of v) walk(x); return }
    if (v && typeof v === 'object') {
      if ('type' in v && v.type === 'image') { pictures++; return }
      for (const x of Object.values(v)) walk(x)
    }
  }
  walk(messages)
  return Math.ceil(chars / 4) + pictures * 3000
}
// the fewest tokens a model call is allowed to answer with; less room than this under the cost cap ends the run instead
export const MIN_ANSWER_TOKENS = 1000
const textOf = (m: AgentMessage | undefined) => (m && m.role === 'assistant' ? m.content.filter(c => c.type === 'text').map(c => (c.type === 'text' ? c.text : '')).join('').trim() : '')

// One run: the system prompt, the first message, the tools; ends with the model's last text. Never throws.
// wrapUp: when the run ends on its step or time limit with no answer, one more call without tools asks for the answer
// from what it has (counted like any other, within 30 s; skipped when the cost cap or the daily stop would be passed).
// outside(): what the run's tools spent besides the model calls (its searches), counted against the cost cap too.
// steer(): messages from the user that arrived while the run works (a correction), given to the next model call.
// onSpend(usd): each model call's cost as it is counted (a run's tools use it to keep their own spending under the cap).
export async function runAgent({ model, key, system, prompt, images = [], tools, limits, signal, stream = realStream(key), ledger, purpose, onProgress, wrapUp, outside = () => 0, steer, onSpend }:
  { model: AgentModel, key: string, system: string, prompt: string, images?: { mime: string, data: string }[], tools: AgentTool[], limits: Limits, signal?: AbortSignal, stream?: StreamFn,
    ledger: Ledger, purpose: string, onProgress?: (p: Progress) => void, wrapUp?: string, outside?: () => number, steer?: () => string[], onSpend?: (usd: number) => void }): Promise<RunResult> {
  const t0 = Date.now()
  // how it ended (the first reason wins), the calls made and what they cost
  const st: { end: RunEnd, why: string, steps: number, usd: number, cap: number } = { end: 'done', why: '', steps: 0, usd: 0, cap: limits.maxSteps }
  const spent = () => st.usd + outside()
  let ac = new AbortController()
  const stop = (e: RunEnd, w: string) => { if (st.end === 'done') { st.end = e; st.why = w } ac.abort() }
  const onAbort = () => { st.end = 'cancelled'; st.why = String(signal?.reason || 'stopped'); ac.abort() }
  if (signal?.aborted) onAbort(); else signal?.addEventListener('abort', onAbort)
  const timer = setTimeout(() => stop('time', `it took longer than ${+(limits.timeoutMs / 1000).toFixed(1)} s`), limits.timeoutMs)
  const pm = piModel(model)
  const options: SimpleStreamOptions = { reasoning: level(model.reasoning_effort), ...(model.temperature != null ? { temperature: model.temperature } : {}) }
  // each model call: refused, without reaching the provider, once the run is stopped or the step limit, the cost cap or the
  // daily stop is reached
  // The cost cap holds before each call, not only after it: the request's input is priced before it is sent, and the
  // answer may use only the tokens the rest of the cap pays for (at most the model's max_tokens). A call with less room
  // than MIN_ANSWER_TOKENS is not made.
  const price = priceOf(model)
  let inFlight: { inUsd: number } | null = null
  const guarded: StreamFn = (m, ctx, o) => {
    const inUsd = inputTokens(ctx.messages) * price.in / 1e6
    const room = Math.floor((limits.maxUsd - spent() - inUsd) / Math.max(price.out, 1e-9) * 1e6)
    const maxTokens = Math.min(model.max_tokens || 8000, room)
    const no = st.steps >= st.cap ? 'steps' : maxTokens < MIN_ANSWER_TOKENS ? 'cost' : null
    const day = no || ac.signal.aborted ? null : ledger.check(model.provider, Math.max(0.01, limits.maxUsd - spent()))
    if (no || day || ac.signal.aborted) {
      if (no === 'steps') stop('steps', `it reached its limit of ${limits.maxSteps} steps`)
      else if (no === 'cost') stop('cost', `it reached its limit of $${limits.maxUsd.toFixed(2)} for one run`)
      else if (day) stop('budget', String(day))
      return refused(m)
    }
    st.steps++
    inFlight = { inUsd }
    onProgress?.({ kind: 'step', n: st.steps })
    return stream(m, ctx, { ...o, maxTokens, signal: ac.signal })
  }
  const onEvent = (e: AgentEvent) => {
    if (e.type === 'message_end' && e.message.role === 'assistant') {
      const sent = inFlight
      inFlight = null
      let c = answerCost(model, e.message)
      // A call stopped part way (Cancel, a limit, a dropped connection) reports no tokens, but the provider may bill what
      // it read and wrote: counted at its input and the text that came back, so a stopped run has counted what it spent.
      if (c === 0 && sent && (e.message.stopReason === 'aborted' || e.message.stopReason === 'error')) c = sent.inUsd + inputTokens(e.message.content) * price.out / 1e6
      if (c > 0) { st.usd += c; ledger.add(model.provider, c, purpose); onSpend?.(c) }
      if (spent() >= limits.maxUsd) stop('cost', `it reached its limit of $${limits.maxUsd.toFixed(2)} for one run`)
    } else if (e.type === 'tool_execution_start') onProgress?.({ kind: 'tool', name: e.toolName, args: e.args && typeof e.args === 'object' ? e.args : {} })
    else if (e.type === 'tool_execution_end') onProgress?.({ kind: 'tool_end', name: e.toolName, ok: !e.isError })
  }
  const user = (text: string): AgentMessage => ({ role: 'user', content: text, timestamp: Date.now() })
  // (tools run one after another, in the order the model gave them: two edits to the app in one answer must not race)
  const config = { model: pm, ...options, toolExecution: 'sequential' as const, convertToLlm: (ms: AgentMessage[]) => ms, ...(steer ? { getSteeringMessages: async () => steer().map(user) } : {}),
    // (the limits end the run between turns too, before the next call is prepared)
    finishTurn: () => (st.steps >= st.cap || spent() >= limits.maxUsd || ac.signal.aborted ? { action: 'end' as const } : undefined) }
  const context: AgentMessage[] = [{ role: 'system', content: system, timestamp: Date.now() }]
  let out: AgentMessage[] = []
  const first: AgentMessage = images.length ? { role: 'user', content: [{ type: 'text', text: prompt }, ...images.map(i => ({ type: 'image' as const, data: i.data, mimeType: i.mime }))], timestamp: Date.now() } : user(prompt)
  try { out = await runAgentLoop([first], { messages: context, tools }, config, onEvent, ac.signal, guarded) }
  catch (e) { stop('error', redact(e instanceof Error ? e.message : String(e)).slice(0, 200)) }
  const last = out.findLast(m => m.role === 'assistant')
  let text = textOf(last)
  if (last?.role === 'assistant' && last.stopReason === 'error') stop('error', redact(String(last.errorMessage || 'the model call failed')).slice(0, 200))
  // (a run whose last answer still asked for tools was ended by a limit)
  if (last?.role === 'assistant' && last.stopReason === 'toolUse') stop('steps', `it reached its limit of ${limits.maxSteps} steps`)
  // out of steps or time with no answer: one last call, no tools, for the answer from what it has
  if (!text && wrapUp && (st.end === 'steps' || st.end === 'time') && !signal?.aborted && spent() < limits.maxUsd) {
    ac = new AbortController()
    const t2 = setTimeout(() => ac.abort(), 30000)
    st.cap = st.steps + 1
    try {
      const more = await runAgentLoop([user(wrapUp)], { messages: [...context, ...out], tools: [] }, config, onEvent, ac.signal, guarded)
      text = textOf(more.findLast(m => m.role === 'assistant'))
    } catch { /* no answer: the run ends as it was */ } finally { clearTimeout(t2) }
  }
  clearTimeout(timer)
  signal?.removeEventListener('abort', onAbort)
  const ms = Date.now() - t0
  const base = { end: st.end, ...(st.why ? { why: st.why } : {}), steps: st.steps, usd: st.usd, ms }
  if (st.end === 'cancelled') return { ok: false, text: '', ...base }
  return { ok: !!text && (st.end === 'done' || !!wrapUp), text, ...base }
}
