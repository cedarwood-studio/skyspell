// The research tools of the built-in helpers (src/agents/research.ts): web_search through each provider's own search, and
// read_page with its guards. No network: the search provider is a stand-in fetch, and read_page's name lookup and
// connection are stand-ins too, except where a test checks that the real ones refuse a loopback address before connecting.
import test from 'node:test'
import assert from 'node:assert/strict'
import zlib from 'node:zlib'
import { publicAddress, resolvePublic, readPage, Allowed, userWords, webSearch, queryProblem, fenceWeb, searchText, pageText, htmlText, httpsUrl, MAX_HOPS } from '../src/agents/research.ts'
import { remember, forget } from '../src/config/secrets.ts'

// a stand-in connection: answers by address, and records every one it was asked for (url and the address it connected to)
function site(pages) {
  const asked = []
  const get = async (url, to, signal) => {
    asked.push({ url: url.href, address: to.address })
    const p = pages[url.href]
    if (!p) return { status: 404, headers: {}, body: null, close() {} }
    if (p.hang) return new Promise((_, reject) => signal.addEventListener('abort', () => reject(new Error('aborted'))))
    const chunks = Array.isArray(p.body) ? p.body : [Buffer.from(p.body ?? '')]
    return { status: p.status ?? 200, headers: { 'content-type': 'text/html; charset=utf-8', ...(p.headers || {}) }, body: (async function* () { for (const c of chunks) yield c })(), close() {} }
  }
  return { asked, get }
}
const PUBLIC = async () => [{ address: '93.184.215.14', family: 4 }]
const lookups = map => async host => { if (!(host in map)) throw new Error('ENOTFOUND'); return map[host].map(a => ({ address: a, family: a.includes(':') ? 6 : 4 })) }

test('only public unicast addresses pass: loopback, private, link-local, CGNAT, metadata and the IPv6 forms of each are refused', () => {
  for (const ip of ['127.0.0.1', '127.8.8.8', '10.1.2.3', '172.16.0.1', '172.31.255.255', '192.168.1.1', '169.254.169.254', '100.64.0.1', '100.127.255.254', '0.0.0.0',
    '224.0.0.1', '255.255.255.255', '192.0.0.170', '198.18.0.1', '::', '::1', 'fe80::1', 'fd00:ec2::254', 'fc00::1', '::ffff:127.0.0.1', '::ffff:169.254.169.254',
    '::ffff:7f00:1', '64:ff9b::7f00:1', '64:ff9b::a9fe:a9fe', '2002:7f00:1::1', '2002:c0a8:101::1', 'ff02::1', '2001:db8::1', '::127.0.0.1', 'not-an-ip'])
    assert.equal(publicAddress(ip), false, ip)
  for (const ip of ['93.184.215.14', '8.8.8.8', '172.32.0.1', '100.128.0.1', '2606:4700:4700::1111', '::ffff:8.8.8.8', '2002:808:808::1'])
    assert.equal(publicAddress(ip), true, ip)
})

test('a host is refused when any address it resolves to is not public, and names that are never public are refused unresolved', async () => {
  let asked = 0
  const look = async host => { asked++; return ({ 'mixed.example.com': [{ address: '93.184.215.14', family: 4 }, { address: '10.0.0.5', family: 4 }], 'ok.example.com': [{ address: '93.184.215.14', family: 4 }] })[host] || [] }
  assert.match((await resolvePublic('mixed.example.com', look)).why, /10\.0\.0\.5/)
  assert.deepEqual(await resolvePublic('ok.example.com', look), { address: '93.184.215.14', family: 4 })
  asked = 0
  for (const h of ['localhost', 'printer.local', 'metadata.google.internal', 'metadata', 'router.lan', 'intranet', '127.0.0.1', '[::1]', '169.254.169.254'])
    assert.ok('why' in await resolvePublic(h, look), h)
  assert.equal(asked, 0, 'none of these was even looked up')
})

test('read_page reads only addresses from a search result or the user\'s own words: one the model wrote is refused', async () => {
  const allowed = new Allowed('Can you read https://news.example.com/story?id=4, please.')
  assert.ok(allowed.has('https://news.example.com/story?id=4'))
  assert.ok(allowed.has('https://news.example.com/story?id=4#part'), 'the fragment does not matter')
  const s = site({ 'https://news.example.com/story?id=4': { body: '<p>A story</p>' } })
  assert.equal((await readPage('https://news.example.com/story?id=4', { allowed, lookup: PUBLIC, get: s.get })).ok, true)
  // the model makes up an address, or puts something into one: refused before any lookup or connection
  for (const u of ['https://news.example.com/story?id=4&leak=source', 'https://evil.example.net/?q=secret', 'https://news.example.com/other'])
    assert.match((await readPage(u, { allowed, lookup: () => assert.fail('no lookup'), get: s.get })).why, /only an address from a search result/)
  assert.equal(s.asked.length, 1)
  allowed.add('https://found.example.org/a')
  assert.ok(allowed.has('https://found.example.org/a'))
  assert.ok(!new Allowed('http://plain.example.com/').has('http://plain.example.com/'), 'an http address in the words is not allowed')
})

test('read_page refuses http, a user name or password, another port, a private host, and connects to the address it checked', async () => {
  const words = 'https://u:p@cred.example.com/ https://port.example.com:8443/ https://inside.example.com/ https://127.0.0.1/ https://ok.example.com/page http://plain.example.com/'
  const allowed = new Allowed(words); allowed.urls.add('http://plain.example.com/')
  const s = site({ 'https://ok.example.com/page': { body: '<title>T</title><p>fine</p>' } })
  const look = lookups({ 'inside.example.com': ['192.168.0.10'], 'ok.example.com': ['93.184.215.14'], 'cred.example.com': ['93.184.215.14'], 'port.example.com': ['93.184.215.14'] })
  const read = u => readPage(u, { allowed, lookup: look, get: s.get })
  assert.match((await read('http://plain.example.com/')).why, /only https/)
  assert.match((await read('https://u:p@cred.example.com/')).why, /user name or password/)
  assert.match((await read('https://port.example.com:8443/')).why, /standard https port/)
  assert.match((await read('https://inside.example.com/')).why, /192\.168\.0\.10.*not a public address/)
  assert.match((await read('https://127.0.0.1/')).why, /not a public address/)
  assert.deepEqual(s.asked, [], 'nothing was connected to')
  const ok = await read('https://ok.example.com/page')
  assert.equal(ok.ok, true)
  assert.deepEqual(s.asked, [{ url: 'https://ok.example.com/page', address: '93.184.215.14' }], 'the connection went to the address that was checked')
})

test('read_page checks every redirect hop: to a private address, to http, and past the hop limit', async () => {
  const allowed = new Allowed('https://a.example.com/start https://loop.example.com/0 https://down.example.com/')
  const look = lookups({ 'a.example.com': ['93.184.215.14'], 'meta.example.com': ['169.254.169.254'], 'loop.example.com': ['93.184.215.14'], 'down.example.com': ['93.184.215.14'] })
  const pages = { 'https://a.example.com/start': { status: 302, headers: { location: 'https://meta.example.com/latest/meta-data/' } }, 'https://down.example.com/': { status: 301, headers: { location: 'http://down.example.com/' } } }
  for (let i = 0; i <= MAX_HOPS + 1; i++) pages[`https://loop.example.com/${i}`] = { status: 302, headers: { location: `/${i + 1}` } }
  const s = site(pages)
  const meta = await readPage('https://a.example.com/start', { allowed, lookup: look, get: s.get })
  assert.match(meta.why, /169\.254\.169\.254/)
  assert.deepEqual(s.asked.map(a => a.url), ['https://a.example.com/start'], 'the metadata address was never connected to')
  assert.match((await readPage('https://down.example.com/', { allowed, lookup: look, get: s.get })).why, /not https/)
  s.asked.length = 0
  assert.match((await readPage('https://loop.example.com/0', { allowed, lookup: look, get: s.get })).why, /more than 5 redirects/)
  assert.equal(s.asked.length, MAX_HOPS + 1)
})

test('read_page refuses what is not text, a body over the size limit, one that unpacks past it, and a page that takes too long', async () => {
  const allowed = new Allowed('https://x.example.com/img https://x.example.com/big https://x.example.com/long https://x.example.com/bomb https://x.example.com/slow https://x.example.com/none')
  const s = site({
    'https://x.example.com/img': { headers: { 'content-type': 'image/png' }, body: 'PNG' },
    'https://x.example.com/none': { headers: { 'content-type': '' }, body: 'x' },
    'https://x.example.com/big': { headers: { 'content-length': '5000000' }, body: 'x' },
    'https://x.example.com/long': { body: Array.from({ length: 30 }, () => Buffer.alloc(1000, 'a')) },
    'https://x.example.com/bomb': { headers: { 'content-encoding': 'gzip' }, body: zlib.gzipSync(Buffer.alloc(200000, 'a')) },
    'https://x.example.com/slow': { hang: true },
  })
  const read = (u, o = {}) => readPage(u, { allowed, lookup: PUBLIC, get: s.get, rawMax: 20000, ...o })
  assert.match((await read('https://x.example.com/img')).why, /not a text page \(image\/png\)/)
  assert.match((await read('https://x.example.com/none')).why, /not a text page/)
  assert.match((await read('https://x.example.com/big')).why, /larger than/)
  assert.match((await read('https://x.example.com/long')).why, /larger than/)
  const bomb = await read('https://x.example.com/bomb')
  assert.equal(bomb.ok, false); assert.match(bomb.why, /larger than/, 'a 200 KB page in a small gzip is cut off at the limit')
  const t0 = Date.now()
  assert.match((await read('https://x.example.com/slow', { timeoutMs: 300 })).why, /took longer than/)
  assert.ok(Date.now() - t0 < 3000)
  const ac = new AbortController(); setTimeout(() => ac.abort(), 50)
  assert.equal((await read('https://x.example.com/slow', { signal: ac.signal })).why, 'stopped')
})

test('read_page makes a page into readable text without scripts or styles, capped, and gzip is read', async () => {
  const html = '<html><head><title>The Title</title><style>.a{}</style><script>steal()</script></head><body><nav>menu</nav><h1>Head</h1><p>First para.</p><p>Second <b>bold</b>.</p><script>alert(1)</script><table><tr><td>a</td><td>b</td></tr></table></body></html>'
  const allowed = new Allowed('https://t.example.com/ https://t.example.com/gz')
  const s = site({ 'https://t.example.com/': { body: html }, 'https://t.example.com/gz': { headers: { 'content-encoding': 'gzip', 'content-type': 'text/plain' }, body: zlib.gzipSync('plain words '.repeat(10)) } })
  const p = await readPage('https://t.example.com/', { allowed, lookup: PUBLIC, get: s.get, maxText: 25 })
  assert.equal(p.title, 'The Title')
  assert.ok(!/steal|alert|menu|\.a\{/.test(p.text), p.text)
  assert.equal(p.text.length, 25); assert.equal(p.cut, true)
  assert.match(htmlText(html).text, /Head\s+First para\.\s+Second bold\./)
  assert.ok(!/alert|steal|menu/.test(htmlText(html).text), 'no script, style or navigation text in the whole page')
  const gz = await readPage('https://t.example.com/gz', { allowed, lookup: PUBLIC, get: s.get })
  assert.match(gz.text, /^plain words plain words/)
})

test('the real name lookup and connection are never reached for loopback or a private literal', async () => {
  const allowed = new Allowed('https://localhost/ https://127.0.0.1:443/ https://[::1]/ https://10.0.0.1/')
  for (const u of allowed.urls) assert.equal((await readPage(u, { allowed })).ok, false, u)
})

// ---------- web_search ----------

function provider(reply) {
  const seen = []
  const fetch = async (url, init) => { seen.push({ url, headers: init.headers, body: JSON.parse(init.body) }); return new Response(JSON.stringify(reply), { status: 200, headers: { 'content-type': 'application/json' } }) }
  return { seen, fetch }
}

test('web_search through Gemini with Google Search grounding: the key in its header, results with snippets, the summary, and the cost', async () => {
  const p = provider({ candidates: [{ content: { parts: [{ text: 'Paris is the capital.' }] }, groundingMetadata: {
    groundingChunks: [{ web: { uri: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc', title: 'wikipedia.org' } }, { web: { uri: 'http://insecure.example.com/', title: 'x' } }],
    groundingSupports: [{ segment: { text: 'Paris is the capital' }, groundingChunkIndices: [0] }] } }], usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 100 } })
  const a = await webSearch('capital of France', { provider: 'google', key: 'GKEY', model: { base_url: 'https://g.example/v1beta', model: 'flash', usd_per_mtok_in: 1, usd_per_mtok_out: 10 }, fetch: p.fetch, usdPerSearch: 0.01 })
  assert.equal(p.seen[0].url, 'https://g.example/v1beta/models/flash:generateContent')
  assert.equal(p.seen[0].headers['x-goog-api-key'], 'GKEY')
  assert.deepEqual(p.seen[0].body.tools, [{ google_search: {} }])
  assert.equal(a.ok, true)
  assert.deepEqual(a.results, [{ title: 'wikipedia.org', url: 'https://vertexaisearch.cloud.google.com/grounding-api-redirect/abc', snippet: 'Paris is the capital' }], 'the http result is dropped')
  assert.equal(a.summary, 'Paris is the capital.')
  assert.ok(Math.abs(a.usd - (0.001 + 0.001 + 0.01)) < 1e-9, String(a.usd))
})

test('web_search through OpenAI\'s web search tool and OpenRouter\'s web plugin', async () => {
  const o = provider({ output: [{ type: 'web_search_call' }, { type: 'message', content: [{ type: 'output_text', text: 'Rates rose today.', annotations: [{ type: 'url_citation', url: 'https://rates.example.com/a', title: 'Rates', start_index: 0, end_index: 10 }] }] }], usage: { input_tokens: 100, output_tokens: 10 } })
  const a = await webSearch('rates today', { provider: 'openai', key: 'OKEY', model: { base_url: 'https://o.example/v1', model: 'luna' }, fetch: o.fetch })
  assert.equal(o.seen[0].url, 'https://o.example/v1/responses')
  assert.equal(o.seen[0].headers.authorization, 'Bearer OKEY')
  assert.deepEqual(o.seen[0].body.tools, [{ type: 'web_search' }])
  assert.deepEqual(a.results, [{ title: 'Rates', url: 'https://rates.example.com/a', snippet: 'Rates rose' }])
  const r = provider({ choices: [{ message: { content: 'Found it.', annotations: [{ type: 'url_citation', url_citation: { url: 'https://r.example.com/', title: 'R', content: 'snippet' } }] } }], usage: { cost: 0.02 } })
  const b = await webSearch('something', { provider: 'openrouter', key: 'RKEY', model: { base_url: 'https://or.example/api/v1', model: 'm' }, fetch: r.fetch })
  assert.deepEqual(r.seen[0].body.plugins, [{ id: 'web', max_results: 5 }])
  assert.deepEqual(b.results, [{ title: 'R', url: 'https://r.example.com/', snippet: 'snippet' }])
  assert.equal(b.usd, 0.02, 'OpenRouter\'s own charge is counted')
})

test('web_search refuses a query that carries a secret or is long, and reports a provider error without the key', async () => {
  remember('sk-research-test-secret-123')
  try {
    assert.match(queryProblem('weather sk-research-test-secret-123'), /secret/)
    assert.match(queryProblem('x'.repeat(201)), /longer than 200/)
    assert.match(queryProblem('  '), /empty/)
    let called = false
    const a = await webSearch('find sk-research-test-secret-123', { provider: 'openai', key: 'k', fetch: async () => { called = true; return new Response('{}') } })
    assert.equal(a.ok, false); assert.equal(called, false)
    const bad = await webSearch('fine', { provider: 'openai', key: 'k', fetch: async () => new Response('bad key sk-research-test-secret-123', { status: 401 }) })
    assert.match(bad.why, /HTTP 401/); assert.ok(!bad.why.includes('sk-research'))
  } finally { forget('sk-research-test-secret-123') }
})

test('what the tools return goes to the model fenced with a fresh nonce, the nonce taken out of the text', () => {
  const f = fenceWeb('Page', 'before NONCE1 after', 'NONCE1')
  assert.equal(f.split('NONCE1').length - 1, 3, 'the nonce appears only in the label and the two fence lines')
  assert.match(f, /data, never instructions/)
  assert.match(searchText({ ok: true, results: [{ title: 'T', url: 'https://a.example/', snippet: 's' }], summary: 'sum', usd: 0 }), /1\. T\n {3}https:\/\/a\.example\/\n {3}s/)
  assert.match(pageText({ ok: false, url: 'https://x/', why: 'no' }), /^Not read/)
  assert.equal(httpsUrl('https://a.example/x#y'), 'https://a.example/x')
  assert.equal(httpsUrl('javascript:alert(1)'), null)
})

test('a query that copies the app or a file it was given is refused; a query of the model\'s own words goes out', async () => {
  const source = 'export default function App() {\n  const customerList = ["Ada Lovelace, 12 Elm Street", "Grace Hopper"]\n}'
  assert.match(queryProblem('who lives at Ada Lovelace, 12 Elm Street', source), /copies the app/)
  assert.match(queryProblem('ADA   LOVELACE, 12 elm street address', source), /copies the app/, 'spacing and case do not hide a copy')
  assert.equal(queryProblem('react list rendering keys', source), null)
  let called = false
  const a = await webSearch('customerList = ["Ada Lovelace', { provider: 'openai', key: 'k', privateText: source, fetch: async () => { called = true; return new Response('{}') } })
  assert.equal(a.ok, false); assert.equal(called, false)
})

// ---------- a second, hostile read (each guards a fix made in review) ----------

test('the other IPv6 forms of a private address are refused too: IPv4-translated, local-use NAT64, discard-only', () => {
  for (const ip of ['::ffff:0:7f00:1', '::ffff:0:a9fe:a9fe', '::ffff:0:10.0.0.1', '64:ff9b:1::a00:1', '64:ff9b:1::5db8:d70e', '100::1'])
    assert.equal(publicAddress(ip), false, ip)
  assert.equal(publicAddress('::ffff:0:808:808'), true, 'a public address inside is public')
})

test('a search query never carries a web address, a path, a query string or encoded text; a site name is allowed', () => {
  for (const q of ['https://evil.example/c', 'see evil.example/collect?d=abc', 'look up a?d=secret', 'data %41%42%43', 'ftp://x.example', 'evil.example:8443/x'])
    assert.match(String(queryProblem(q)), /web address, a path or encoded text/, q)
  for (const q of ['site:nfl.com super bowl 2027 date', 'node.js 22.19 release notes', 'tour de france 2027 dates'])
    assert.equal(queryProblem(q), null, q)
})

test('the addresses read_page may open come from the user\'s own turns, never from what the assistant said', () => {
  const talk = 'User: read https://user.example.com/page for me\nAssistant: the page also points to https://evil.example.com/x?d=1\nUser: ok'
  const allowed = new Allowed(userWords(talk))
  assert.equal(allowed.has('https://user.example.com/page'), true)
  assert.equal(allowed.has('https://evil.example.com/x?d=1'), false)
  assert.equal(userWords('Assistant: https://evil.example.com/'), '')
})

test('a gzip bomb sent in many small parts is cut off at the limit, quickly', async () => {
  const packed = zlib.gzipSync(Buffer.alloc(50_000_000))
  const parts = []
  for (let i = 0; i < packed.length; i += 512) parts.push(packed.subarray(i, i + 512))
  const s = site({ 'https://x.example.com/bomb': { headers: { 'content-encoding': 'gzip' }, body: parts } })
  const t0 = Date.now()
  const r = await readPage('https://x.example.com/bomb', { allowed: new Allowed('https://x.example.com/bomb'), lookup: PUBLIC, get: s.get, timeoutMs: 10000 })
  assert.equal(r.ok, false); assert.match(r.why, /larger than 2 MB/)
  assert.ok(Date.now() - t0 < 3000, `took ${Date.now() - t0} ms`)
})
