// The shared-pages Worker (worker/worker.mjs) served on loopback with a KV namespace in memory, for tests of the tool's
// Share button and of what a shared page can do in a real browser. Workers and Node speak the same Request and
// Response, so the Worker runs as it is.
import http from 'node:http'
import worker from '../worker/worker.mjs'

export function memoryKv() {
  const m = new Map()
  // (text values as strings, files as the bytes put; a get "arrayBuffer" returns bytes, as Workers KV does)
  const bin = v => (typeof v === 'string' ? new TextEncoder().encode(v).buffer : v)
  return { m, get: async (k, type) => (m.has(k) ? (type === 'arrayBuffer' ? bin(m.get(k)) : m.get(k)) : null), put: async (k, v) => { m.set(k, typeof v === 'string' || v instanceof ArrayBuffer ? v : String(v)) }, delete: async k => { m.delete(k) } }
}

// own: the Worker serves each app at an origin of its own, as it does at its domain (SITE_HOST): <label>.localhost, which the
// browsers send to this machine, under http://localhost:<port> for the page with the bar
export async function fakeShare({ secret = 'x'.repeat(40), host = '127.0.0.1', own = false } = {}) {
  const env = { SHARE_SECRET: secret, PAGES: memoryKv() }
  const seen = []
  const srv = http.createServer(async (req, res) => {
    const chunks = []
    for await (const c of req) chunks.push(c)
    const body = Buffer.concat(chunks)
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization || '' })
    const r = await worker.fetch(new Request(`http://${req.headers.host}${req.url}`, { method: req.method, headers: req.headers, ...(body.length ? { body } : {}) }), env)
    res.writeHead(r.status, Object.fromEntries(r.headers))
    res.end(Buffer.from(await r.arrayBuffer()))
  })
  await new Promise(r => srv.listen(0, host, r))
  const port = srv.address().port
  if (own) env.SITE_HOST = `localhost:${port}`
  const base = own ? `http://localhost:${port}` : `http://${host}:${port}`
  return { env, seen, secret, base, endpoint: base, own, port, close: () => { srv.closeAllConnections(); srv.close() } }
}

// The deployed Worker instead, for the containment tests against a real address: SKYSPELL_SHARE_LIVE (its address, such as
// https://pages.example.org) and SKYSPELL_SHARE_SECRET. The pages a test publishes are taken down when it closes. Without them, the
// Worker on loopback as above.
export async function shareTarget() {
  const base = String(process.env.SKYSPELL_SHARE_LIVE || '').replace(/\/+$/, '')
  if (!base) return fakeShare()
  const secret = String(process.env.SKYSPELL_SHARE_SECRET || '')
  const made = []
  return { base, endpoint: base, secret, live: true, track: id => made.push(id),
    close: () => Promise.all(made.map(id => fetch(`${base}/api/pages/${id}`, { method: 'DELETE', headers: { authorization: `Bearer ${secret}` } }))) }
}
