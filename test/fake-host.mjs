// A stand-in for the edit model host (an OpenAI-compatible streaming chat endpoint on loopback), for tests that need
// to see what the server sent a model: each request is recorded ({model, system, user}); `answer(rec)` says what to
// reply ({ text } or { status, message }, with an optional delay_ms, finish and completion_tokens_details), or, for a
// request with tools, { calls: [{ name, args }] } (tool calls, streamed as a host streams them) with optional text. The
// whole conversation and the tools offered are recorded too (messages, tools).
import http from 'node:http'

export async function fakeHost(answer) {
  const seen = []
  const srv = http.createServer((req, res) => {
    let body = ''
    req.on('data', d => { body += d })
    req.on('end', async () => {
      const b = JSON.parse(body)
      const rec = { model: b.model, system: b.messages[0].content, user: b.messages[1]?.content, messages: b.messages, tools: b.tools || null, body: b, headers: req.headers }
      seen.push(rec)
      const r = answer(rec)
      if (r.delay_ms) await new Promise(ok => setTimeout(ok, r.delay_ms))
      if (r.status) { res.writeHead(r.status, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: r.message || 'refused' } })) }
      res.writeHead(200, { 'content-type': 'text/event-stream' })
      if (r.text != null) res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: r.text } }] })}\n\n`)
      // tool calls in pieces: the name first, the arguments in two halves
      for (const [i, c] of (r.calls || []).entries()) {
        const a = JSON.stringify(c.args || {}), half = Math.ceil(a.length / 2)
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: i, id: `call_${seen.length}_${i}`, type: 'function', ...(c.extra_content ? { extra_content: c.extra_content } : {}), function: { name: c.name, arguments: '' } }] } }] })}\n\n`)
        for (const part of [a.slice(0, half), a.slice(half)]) res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: i, function: { arguments: part } }] } }] })}\n\n`)
      }
      // why the model stopped, when the answer says (finish: { finish_reason, native_finish_reason, provider })
      if (r.finish) { const { provider, ...f } = r.finish; res.write(`data: ${JSON.stringify({ ...(provider ? { provider } : {}), choices: [{ delta: {}, ...f }] })}\n\n`) }
      res.write(`data: ${JSON.stringify({ choices: [], usage: { prompt_tokens: 10, completion_tokens: 10, cost: 0.001, ...(r.completion_tokens_details ? { completion_tokens_details: r.completion_tokens_details } : {}) } })}\n\n`)
      res.end('data: [DONE]\n\n')
    })
  })
  await new Promise(r => srv.listen(0, '127.0.0.1', r))
  return { seen, url: `http://127.0.0.1:${srv.address().port}/v1`, close: () => srv.close() }
}

// A stand-in for Google's generateContent (the video tier): records what it was sent ({ url, key, body }); `answer(body)` says
// what to reply ({ text } or { status }, with optional delay_ms and finish: 'MAX_TOKENS'; answer(body, n) is told which call this is), with usage the way Google reports it.
export async function fakeGemini(answer = () => ({ text: 'An account of a demonstration. MARKER-ACCOUNT' })) {
  const seen = []
  const srv = http.createServer((req, res) => {
    let b = ''
    req.on('data', d => { b += d })
    req.on('end', async () => {
      const body = JSON.parse(b)
      seen.push({ url: req.url, key: req.headers['x-goog-api-key'], body })
      const r = answer(body, seen.length)
      if (r.delay_ms) await new Promise(ok => setTimeout(ok, r.delay_ms))
      if (r.status) { res.writeHead(r.status, { 'content-type': 'application/json' }); return res.end(JSON.stringify({ error: { message: 'no' } })) }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: r.text }] }, finishReason: r.finish || 'STOP' }], usageMetadata: { promptTokenCount: 2000, candidatesTokenCount: 100, thoughtsTokenCount: 50 } }))
    })
  })
  await new Promise(r => srv.listen(0, '127.0.0.1', r))
  return { seen, url: `http://127.0.0.1:${srv.address().port}/v1beta`, close: () => srv.close() }
}

