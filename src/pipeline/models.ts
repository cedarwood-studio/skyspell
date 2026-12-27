// Calls to the edit models: one streamed chat completion from any OpenAI-compatible host (OpenAI, OpenRouter,
// Gemini's compatibility endpoint, ...), and its cost. Host, model and prices are config values.
import { redact } from '../config/secrets.ts'
import type { ModelSettings } from '../config/types.ts'

// A model a chat call goes to: settings with at least an address and a model name
export type ChatModel = ModelSettings & { base_url: string, model: string }
// A chat message as sent (text, or parts of text and pictures), and a request body (the model's `extra` merged in)
export type ChatPart = { type?: string, text?: string, [field: string]: unknown }
export type ChatMessage = { role?: string, content?: string | ChatPart[] | null, tool_calls?: unknown, [field: string]: unknown }
export type ChatBody = { reasoning?: { enabled?: boolean, [field: string]: unknown }, reasoning_effort?: string, [field: string]: unknown }
// What a host reports a call used (or what estimateUsage counts), and what a million tokens cost
export type Usage = { prompt_tokens?: number, completion_tokens?: number, cost?: number, estimated?: boolean, completion_tokens_details?: unknown }
export type Price = { in: number, out: number, estimate?: true }
type Hook<T> = ((x: T) => void) | null
// a thrown value's message or name, whatever was thrown
const field = (e: unknown, k: string): unknown => (e && typeof e === 'object' && k in e ? (e as Record<string, unknown>)[k] : undefined)

// What the server hears about a failing key or a lost network, so the page can say so in one sentence (server/server.ts sets these).
// estimated: a call was priced at ESTIMATE_PRICE because its model has no known price (the spend line then says so)
export const hooks: { authFailed: Hook<ModelSettings>, offline: Hook<ModelSettings>, estimated: Hook<ModelSettings>, log: Hook<string> } = { authFailed: null, offline: null, estimated: null, log: null }
// A model host that needs no key (a local server such as Ollama or LM Studio): readKey hands this back, and no
// authorization header is sent with it.
export const NO_KEY = '(no key needed)'
export const authHeader = (key: string | null | undefined): { authorization?: string } => (key && key !== NO_KEY ? { authorization: `Bearer ${key}` } : {})
// What a call to a model with no known price is counted at, per million tokens: on the high side of the hosted models a
// person is likely to name, so the daily stop comes early rather than late. Set usd_per_mtok_in and usd_per_mtok_out
// (0 for a model on your own computer) to count it exactly.
export const ESTIMATE_PRICE = { in: 5, out: 25 }
// A host that sends no token counts (some servers of one's own): the call is counted from what was sent and what came
// back, about four characters a token and 3,000 tokens for each picture or video, so the daily stop still holds.
export function estimateUsage(messages: (ChatMessage | null)[] | null | undefined, outChars: number): Usage {
  let chars = 0, media = 0
  for (const m of messages || []) {
    const c = m?.content
    if (typeof c === 'string') chars += c.length
    else if (Array.isArray(c)) for (const p of c) { if (p?.type === 'text') chars += String(p.text || '').length; else media++ }
    if (m?.tool_calls) chars += JSON.stringify(m.tool_calls).length
  }
  return { prompt_tokens: Math.ceil(chars / 4) + media * 3000, completion_tokens: Math.ceil(outChars / 4), estimated: true }
}
export const authFailure = (status: number, text: unknown) => status === 401 || status === 403 || /api key not valid|invalid api key|incorrect api key|API_KEY_INVALID/i.test(String(text))
// the model host's own answer, for a failed call; a refused key is reported on the way
export async function httpFailure(r: Response, P: ModelSettings) {
  return failureOf(r.status, await r.text(), P)
}
function failureOf(status: number, text: string, P: ModelSettings) {
  // (any key the host echoes is taken out before the text is cut, so a cut never leaves part of one behind)
  const t = redact(text).slice(0, 200)
  if (authFailure(status, t)) hooks.authFailed?.(P)
  return new Error(`model HTTP ${status}: ${t}`)
}

// A model that will not run with its reasoning turned off. OpenRouter answers a request that turns it off for such a model
// (Claude Sonnet, GLM 5.3 Flash) with HTTP 400 "Reasoning is mandatory for this endpoint and cannot be disabled." The
// request is sent once more without the setting that turns it off, and the model is remembered (in memory, for the life
// of the process), so later requests to it leave the setting out and do not pay the refused round trip.
export const REASONING_REQUIRED = /reasoning is mandatory|cannot be disabled/i
const mustReason = new Set<string>()
const modelId = (P: ModelSettings) => `${String(P.base_url || '').replace(/\/+$/, '')} ${P.model}`
// a request body without what turns reasoning off: OpenRouter's reasoning: { enabled: false }, or reasoning_effort "none";
// the same body when it has neither
export function withoutReasoningOff(body: ChatBody): ChatBody {
  const off = body.reasoning?.enabled === false, none = body.reasoning_effort === 'none'
  if (!off && !none) return body
  const { reasoning, reasoning_effort, ...rest } = body
  return { ...rest, ...(off ? {} : reasoning ? { reasoning } : {}), ...(none ? {} : reasoning_effort ? { reasoning_effort } : {}) }
}
export const forgetReasoning = () => mustReason.clear()   // (for the tests)
// POST a chat completion request; the answer when it is ok, else the failure as an Error. Used by every chat call
// (streamChat here and the typed conductor's streamTools), so the router, app names and pictures get the same handling.
export async function postChat(P: ChatModel, key: string, body: ChatBody, signal?: AbortSignal, quiet = false): Promise<Response> {
  const id = modelId(P)
  const send = (b: ChatBody) => modelFetch(P, P.base_url.replace(/\/$/, '') + '/chat/completions', {
    method: 'POST', signal, headers: { 'content-type': 'application/json', ...authHeader(key) }, body: JSON.stringify(b),
  }, quiet)
  if (mustReason.has(id)) body = withoutReasoningOff(body)
  const r = await send(body)
  if (r.ok) return r
  const text = await r.text()
  const plain = withoutReasoningOff(body)
  if (r.status !== 400 || plain === body || !REASONING_REQUIRED.test(text)) throw failureOf(r.status, text, P)
  if (!mustReason.has(id)) {
    mustReason.add(id)
    say(`${P.model} requires reasoning, so it is asked without turning reasoning off from now on`)
  }
  const again = await send(plain)
  if (!again.ok) throw await httpFailure(again, P)
  return again
}
const say = (m: string) => (hooks.log ? hooks.log(m) : console.log(redact(m)))
// A request with a picture that the host refused (a model that does not read images, such as many on a server of
// one's own): one plain sentence that says what to change, instead of the host's error alone
export function pictureRefused<E>(e: E, P: ModelSettings): E | Error {
  const m = String(field(e, 'message') || e)
  if (!/^model HTTP 4\d\d/.test(m) || /HTTP 40[13]/.test(m)) return e
  return new Error(`${P.model} did not take the picture; set code_tiers.vision to a model that reads images (${m.replace(/\s+/g, ' ').slice(0, 100)})`)
}
// fetch to a model host; a call that never got an answer (no network, host unreachable) is reported on the way
export async function modelFetch(P: ModelSettings, url: string, init: RequestInit, quiet = false) {
  try { return await fetch(url, init) } catch (e) { if (field(e, 'name') !== 'AbortError' && !quiet) hooks.offline?.(P); throw e }
}

// One streamed chat completion from any OpenAI-compatible host. onText(delta) as text arrives. Resolves with usage and
// timings, and why the model stopped (finish: the host's finish_reason, OpenRouter's native_finish_reason and the provider
// that served it, and the completion token details such as reasoning tokens; no content). P: {base_url, model, temperature, reasoning_effort, max_tokens, max_tokens_field, extra}; `extra` is merged into the body
// as is (for example OpenRouter's provider routing or reasoning settings).
// quiet: a call nobody is waiting on (naming earlier apps in the background) does not raise the page's notice when it cannot connect
export async function streamChat(P: ChatModel, key: string, messages: ChatMessage[], onText: (delta: string) => void, signal?: AbortSignal, quiet = false) {
  const body: ChatBody = {
    model: P.model, stream: true, stream_options: { include_usage: true }, messages,
    ...(P.temperature != null ? { temperature: P.temperature } : {}),
    ...(P.reasoning_effort ? { reasoning_effort: P.reasoning_effort } : {}),
    // (OpenAI's newer models take the limit only as max_completion_tokens: max_tokens_field says which name a host uses)
    ...(P.max_tokens ? { [P.max_tokens_field || 'max_tokens']: P.max_tokens } : {}),
    ...(P.extra || {}),
  }
  const t0 = performance.now()
  const r = await postChat(P, key, body, signal, quiet)
  const dec = new TextDecoder()
  let sse = '', usage: Usage | null = null, firstToken: number | null = null, outChars = 0
  const finish: { provider?: string, reason?: string, native?: string, details?: Record<string, number> } = {}
  // (a successful chat answer always has a body; null only from a host that broke the protocol)
  if (!r.body) throw new Error('model answered with no body')
  for await (const chunk of r.body) {
    sse += dec.decode(chunk, { stream: true })
    let i
    while ((i = sse.indexOf('\n')) >= 0) {
      const l = sse.slice(0, i).trim(); sse = sse.slice(i + 1)
      if (!l.startsWith('data:')) continue
      const d = l.slice(5).trim()
      if (d === '[DONE]') continue
      let j; try { j = JSON.parse(d) } catch { continue }
      if (j.usage) usage = j.usage
      if (typeof j.provider === 'string') finish.provider = j.provider.slice(0, 60)
      const ch = j.choices?.[0]
      if (ch?.finish_reason) finish.reason = String(ch.finish_reason).slice(0, 40)
      if (ch?.native_finish_reason) finish.native = String(ch.native_finish_reason).slice(0, 40)
      const c = ch?.delta?.content
      if (c) { if (firstToken == null) firstToken = performance.now() - t0; outChars += c.length; onText(c) }
    }
  }
  if (!usage) usage = estimateUsage(messages, outChars)
  if (usage?.completion_tokens_details && typeof usage.completion_tokens_details === 'object') finish.details = Object.fromEntries(Object.entries(usage.completion_tokens_details).filter((e): e is [string, number] => typeof e[1] === 'number').slice(0, 8))
  return { usage, finish, first_token_ms: firstToken == null ? null : Math.round(firstToken), model_ms: Math.round(performance.now() - t0) }
}

// The price per million tokens a model has on a day: its `usd_per_mtok_in/out`, or the latest of its dated changes
// (`price_from: [{ from: 'YYYY-MM-DD', usd_per_mtok_in, usd_per_mtok_out }]`) that has begun. Google's price for the Gemini 3.8 Flash
// video model doubles on 2027-01-01, so the table carries both.
export function priceOf(P: ModelSettings, now = new Date()): Price {
  const day = now.toISOString().slice(0, 10)
  const cur = (P.price_from || []).filter(c => c.from <= day).sort((a, b) => (a.from < b.from ? -1 : 1)).at(-1)
  const p = { in: cur?.usd_per_mtok_in ?? P.usd_per_mtok_in, out: cur?.usd_per_mtok_out ?? P.usd_per_mtok_out }
  // no known price: counted at the estimate, and marked as one
  if (typeof p.in !== 'number' || typeof p.out !== 'number') return { in: typeof p.in === 'number' ? p.in : ESTIMATE_PRICE.in, out: typeof p.out === 'number' ? p.out : ESTIMATE_PRICE.out, estimate: true }
  return { in: p.in, out: p.out }
}

export function costOf(cfg: { patch: ModelSettings }, usage: Usage | null | undefined, P: ModelSettings = cfg.patch): number {
  if (!usage) return P.usd_per_call_fallback ?? 0.001
  if (typeof usage.cost === 'number') return usage.cost   // hosts that report the charge (OpenRouter)
  const p = priceOf(P)
  if (p.estimate) hooks.estimated?.(P)
  return ((usage.prompt_tokens || 0) * p.in + (usage.completion_tokens || 0) * p.out) / 1e6
}
