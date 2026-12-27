// The shared-pages Worker's routes, called as Cloudflare calls it: writing and deleting need the secret, the size cap
// holds, ids are 128 random bits, and every response carries the headers the design depends on.
import test from 'node:test'
import assert from 'node:assert/strict'
import worker, { noFrames, relOk, MAX_BYTES, GUARD, guarded, newId, wrapperCsp, sanitizeConnect, ownHosts, newLabel, sandboxFlags } from '../worker/worker.mjs'
import { memoryKv } from './fake-share.mjs'

const SECRET = 's'.repeat(48)
const O = 'https://pages.example'
const env = () => ({ SHARE_SECRET: SECRET, PAGES: memoryKv() })
const call = (E, method, p, { auth = SECRET, body, headers = {} } = {}) => worker.fetch(new Request(O + p, {
  method, headers: { ...(auth ? { authorization: `Bearer ${auth}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}), ...headers },
  ...(body !== undefined ? { body: typeof body === 'string' ? body : JSON.stringify(body) } : {}),
}), E)
const APP = '<!doctype html><html><body><button id="b">0</button><script>b.onclick=()=>b.textContent=+b.textContent+1</script></body></html>'
const REPORT = 'mailto:report@example.org'
const publish = async (E, extra = {}) => { const r = await call(E, 'POST', '/api/pages', { body: { html: APP, report_link: REPORT, ...extra } }); assert.equal(r.status, 201, await r.clone().text()); return r.json() }

test('ids: 22 url-safe characters (128 bits), all different', () => {
  const ids = new Set(Array.from({ length: 2000 }, newId))
  assert.equal(ids.size, 2000)
  for (const id of ids) assert.match(id, /^[A-Za-z0-9_-]{22}$/)
})

test('publish needs the secret; with it, the page is stored and its link returned', async () => {
  const E = env()
  for (const auth of [null, 'wrong', SECRET + 'x', SECRET.slice(1)]) {
    const r = await call(E, 'POST', '/api/pages', { auth, body: { html: APP } })
    assert.equal(r.status, 401, String(auth))
  }
  assert.equal(E.PAGES.m.size, 0)
  const { id, url } = await publish(E)
  assert.match(id, /^[A-Za-z0-9_-]{22}$/)
  assert.equal(url, `${O}/s/${id}`)
  assert.equal(JSON.parse(E.PAGES.m.get(id)).html, APP)
})

test('a Worker with no secret, or a short one, refuses every write', async () => {
  for (const s of [undefined, '', 'short']) {
    const E = { SHARE_SECRET: s, PAGES: memoryKv() }
    assert.equal((await call(E, 'POST', '/api/pages', { auth: s || 'x', body: { html: APP } })).status, 401)
  }
})

test('the size cap: 2 MB of HTML is taken, a byte more is refused; JSON only; html required', async () => {
  const E = env()
  const pad = n => APP + ' '.repeat(n - Buffer.byteLength(APP))
  assert.equal((await call(E, 'POST', '/api/pages', { body: { report_link: REPORT, html: pad(MAX_BYTES) } })).status, 201)
  assert.equal((await call(E, 'POST', '/api/pages', { body: { report_link: REPORT, html: pad(MAX_BYTES + 1) } })).status, 413)
  // counted in bytes, not characters
  assert.equal((await call(E, 'POST', '/api/pages', { body: { report_link: REPORT, html: 'é'.repeat(MAX_BYTES / 2 + 1) } })).status, 413)
  assert.equal((await call(E, 'POST', '/api/pages', { body: '{"html":' })).status, 400)
  assert.equal((await call(E, 'POST', '/api/pages', { body: { report_link: REPORT, html: '' } })).status, 400)
  assert.equal((await worker.fetch(new Request(O + '/api/pages', { method: 'POST', headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'text/html' }, body: APP }), E)).status, 415)
  assert.equal(E.PAGES.m.size, 1)
})

test('unshare needs the secret; the link then says the page was removed', async () => {
  const E = env()
  const { id } = await publish(E)
  assert.equal((await call(E, 'DELETE', `/api/pages/${id}`, { auth: null })).status, 401)
  assert.equal((await call(E, 'DELETE', `/api/pages/${id}`, { auth: 'nope' })).status, 401)
  assert.equal((await call(E, 'GET', `/s/${id}`, { auth: null })).status, 200)
  assert.equal((await call(E, 'DELETE', `/api/pages/${id}`)).status, 204)
  for (const k of ['s', 'f']) {
    const r = await call(E, 'GET', `/${k}/${id}`, { auth: null, headers: { 'sec-fetch-dest': k === 'f' ? 'iframe' : 'document' } })
    assert.equal(r.status, 404)
    assert.equal(await r.text(), 'This page was removed.\n')
    assert.equal(r.headers.get('cache-control'), 'no-store')
    assert.equal(r.headers.get('content-type'), 'text/plain; charset=utf-8')
  }
  assert.equal((await call(E, 'DELETE', '/api/pages/not-an-id')).status, 404)
  assert.equal((await call(E, 'GET', '/api/pages', {})).status, 405)
})

test('the page: a bar and the app in a frame that may only run scripts; no scripts, no cookies, nothing from elsewhere', async () => {
  const E = env()
  const { id } = await publish(E, { title: 'Counter <b>', bar_text: 'Made by talking.' })
  const r = await call(E, 'GET', `/s/${id}`, { auth: null })
  assert.equal(r.status, 200)
  const h = Object.fromEntries(r.headers)
  assert.equal(h['content-type'], 'text/html; charset=utf-8')
  assert.equal(h['x-robots-tag'], 'noindex, nofollow, noarchive')
  assert.equal(h['referrer-policy'], 'no-referrer')
  assert.equal(h['x-content-type-options'], 'nosniff')
  assert.equal(h['x-frame-options'], 'DENY')
  // kept by the browser only and checked on every visit, so no shared cache holds a page after Unshare
  assert.equal(h['cache-control'], 'private, no-cache, no-transform')
  assert.equal(h.etag, `"s-${id}"`)
  assert.equal(h['set-cookie'], undefined)
  assert.equal(h['content-security-policy'], `default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-src ${O}/f/${id}/; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`)
  for (const f of ['camera', 'microphone', 'geolocation', 'clipboard-read', 'clipboard-write', 'fullscreen', 'display-capture', 'attribution-reporting']) assert.match(h['permissions-policy'], new RegExp(`(^|, )${f}=\\(\\)`), f)
  const html = await r.text()
  // (the frame's request names this page as its Referer: how the app knows it is framed where a browser sends no
  // Sec-Fetch-Dest; the page itself sends none onward)
  assert.match(html, new RegExp(`<iframe src="${O}/f/${id}/" sandbox="allow-scripts allow-forms allow-popups" referrerpolicy="same-origin" allow=""`))
  // an icon of its own, so the browser does not ask for /favicon.ico (which the policy would refuse, an error in Firefox)
  assert.match(html, /<link rel="icon" href="data:,">/)
  // (the one outside address is the Source link, a link the visitor follows, not something the page loads)
  assert.doesNotMatch(html.replace('<a class="source" href="https://github.com/cedarwood-studio/skyspell"', ''), /<script|https?:\/\/(?!pages\.example)/)
  assert.match(html, /<title>Counter &lt;b&gt;<\/title>/)
  assert.match(html, /<header class="bar"><span class="said">Made by talking\.<\/span><a class="report" href="mailto:report@example\.org\?subject=Report%20a%20shared%20page&amp;body=https%3A%2F%2Fpages\.example%2Fs%2F[A-Za-z0-9_-]{22}" target="_blank" rel="noopener noreferrer" title="Report this page: it goes to report@example\.org">Report<\/a><a class="source" href="https:\/\/github\.com\/cedarwood-studio\/skyspell" target="_blank" rel="noopener noreferrer">Source<\/a><\/header>/)
  // a second visit with the copy it has: nothing sent again
  const again = await call(E, 'GET', `/s/${id}`, { auth: null, headers: { 'if-none-match': h.etag } })
  assert.equal(again.status, 304)
})

test('the bar: a link only when it is https; a page needs a way to report it (https or mailto), and the bar always has it', async () => {
  const E = env()
  const show = async extra => (await call(E, 'GET', `/s/${(await publish(E, extra)).id}`, { auth: null })).text()
  assert.match(await show({ bar_text: 'Made by talking.', bar_link: 'https://example.org/x?a=1&b="2"', report_link: 'mailto:abuse@example.org' }),
    /<a class="said" href="https:\/\/example\.org\/x\?a=1&amp;b=%222%22" target="_blank" rel="noopener noreferrer">Made by talking\.<\/a><a class="report" href="mailto:abuse@example\.org\?subject=[^"]*" target="_blank" rel="noopener noreferrer" title="Report this page: it goes to abuse@example\.org">Report<\/a><a class="source" href="https:\/\/github\.com\/cedarwood-studio\/skyspell"[^>]*>Source<\/a>/)
  const bad = await show({ bar_text: 'Hi', bar_link: 'javascript:alert(1)' })
  assert.doesNotMatch(bad, /javascript:/)
  assert.match(bad, /<span class="said">Hi<\/span>/)
  // no way to report it, or one that is not https or mailto: not published
  for (const report_link of ['', 'http://plain.example', 'javascript:alert(1)', 'ftp://x.example/']) assert.equal((await call(E, 'POST', '/api/pages', { body: { html: APP, report_link } })).status, 400, report_link)
  assert.equal((await call(E, 'POST', '/api/pages', { body: { html: APP } })).status, 400)
  // a bar with nothing said still has the report link
  assert.match(await show({}), /class="report"/)
})

test('fill the window: with a bar, a corner checkbox and its label hide it by CSS alone; unchecked on every load; no script', async () => {
  const E = env()
  const { id } = await publish(E, { bar_text: 'Made by talking.' })
  const r = await call(E, 'GET', `/s/${id}`, { auth: null })
  const html = await r.text()
  assert.match(html, /<input class="fill" id="fill" type="checkbox" autocomplete="off" aria-label="Fill the window \(hides the bar\)">/)
  assert.doesNotMatch(html, /checked>|checked=/)
  assert.match(html, /<label class="fill-btn" for="fill"/)
  assert.match(html, /\.fill:checked ~ \.bar \{ display: none; \}/)
  assert.match(html, /\.fill-btn \{[^}]*width: 44px; height: 44px;/)
  assert.doesNotMatch(html, /<script|\bon[a-z]+=/i)
  // the input comes before the bar (now at the top, above the frame), so the sibling selectors reach it
  assert.ok(html.indexOf('id="fill"') < html.indexOf('<header class="bar"') && html.indexOf('<header class="bar"') < html.indexOf('<iframe'))
  assert.equal(r.headers.get('content-security-policy'), `default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-src ${O}/f/${id}/; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`)
})

test('the app: served as written after the guard script, under a policy that sandboxes it and lets it reach no server of its own', async () => {
  const E = env()
  const { id } = await publish(E)
  const r = await call(E, 'GET', `/f/${id}/`, { auth: null, headers: { 'sec-fetch-dest': 'iframe' } })
  assert.equal(r.status, 200)
  // the guard first, after the doctype (so the page keeps its mode); then the app as written
  assert.equal(await r.text(), `<!doctype html><script>${GUARD}</script>` + APP.slice('<!doctype html>'.length))
  assert.equal(guarded('<p>no doctype</p>'), `<script>${GUARD}</script><p>no doctype</p>`)
  // no shadow root written in markup (one the guard could not watch); the same word in script stays a harmless name
  assert.equal(guarded('<!DOCTYPE html><template ShadowRootMode="closed"></template><script>t.shadowRootMode</script>'),
    `<!DOCTYPE html><script>${GUARD}</script><template ShadowRootModx="closed"></template><script>t.shadowRootModx</script>`)
  assert.doesNotThrow(() => new Function(GUARD))
  const h = Object.fromEntries(r.headers)
  assert.equal(h['content-type'], 'text/html; charset=utf-8')
  assert.equal(h['x-robots-tag'], 'noindex, nofollow, noarchive')
  assert.equal(h['referrer-policy'], 'no-referrer')
  assert.equal(h['cross-origin-resource-policy'], 'same-origin')
  // a framed copy is never reused for the app opened on its own (which is sent to the page with the bar)
  assert.equal(h.vary, 'sec-fetch-dest, referer')
  assert.equal(h['cache-control'], 'private, no-cache, no-transform')
  assert.equal(h['x-dns-prefetch-control'], 'off')
  assert.equal(h['set-cookie'], undefined)
  const csp = Object.fromEntries(h['content-security-policy'].split('; ').map(d => { const [k, ...v] = d.split(' '); return [k, v.join(' ')] }))
  assert.equal(csp.sandbox, sandboxFlags(false))
  assert.equal(csp.sandbox, 'allow-scripts allow-forms allow-popups')   // (no allow-same-origin: an opaque origin here; and no allow-popups-to-escape-sandbox: a tab a link opens keeps the sandbox)
  assert.equal(csp['default-src'], "'none'")
  // nothing is loaded from any other address: what an app names was bundled with it, and is served from its own
  assert.equal(csp['script-src'], "'unsafe-inline' 'unsafe-eval' 'self'")
  assert.equal(csp['require-trusted-types-for'], "'script'"); assert.equal(csp['trusted-types'], 'default')
  for (const d of ['connect-src', 'frame-src', 'child-src', 'worker-src', 'object-src', 'form-action', 'base-uri', 'manifest-src']) assert.equal(csp[d], "'none'", d)
  assert.equal(csp['frame-ancestors'], O)
  // pictures, media, styles and fonts only from the library and picture hosts: an address on any other host is a
  // request a page could put what a visitor types into
  assert.equal(csp['style-src'], "'unsafe-inline' 'self'")
  assert.equal(csp['font-src'], "data: 'self'")
  for (const d of ['img-src', 'media-src']) assert.equal(csp[d], "data: blob: 'self'", d)
  assert.doesNotMatch(h['content-security-policy'], /(^|\s)(https?:|\*|http:\/\/)(;|\s|$)/, 'no scheme or host wildcard anywhere')
})

test('the app is served only into its frame on its own page; opened any other way, the visitor gets the page with the bar', async () => {
  const E = env()
  const { id } = await publish(E)
  const other = (await publish(E)).id
  const get = headers => call(E, 'GET', `/f/${id}/`, { auth: null, headers })
  for (const headers of [
    { 'sec-fetch-dest': 'iframe' },
    // a browser that sends no Sec-Fetch-Dest: the frame's request carries its page as Referer
    { referer: `${O}/s/${id}` },
  ]) assert.equal((await get(headers)).status, 200, JSON.stringify(headers))
  for (const headers of [
    { 'sec-fetch-dest': 'document' },
    { 'sec-fetch-dest': 'empty' },
    { 'sec-fetch-dest': 'document', referer: `${O}/s/${id}` },
    // no Sec-Fetch-Dest and no Referer, or another page's: opened directly, from a link elsewhere or by another app
    {},
    { referer: 'https://elsewhere.example/' },
    { referer: `${O}/s/${other}` },
    { referer: `${O}/f/${id}` },
    { referer: `${O}/s/${id}?x` },
  ]) {
    const r = await get(headers)
    assert.equal(r.status, 302, JSON.stringify(headers))
    assert.equal(r.headers.get('location'), `/s/${id}`)
    assert.equal(r.headers.get('cache-control'), 'no-store')
    assert.equal(await r.text(), '')
  }
})

test('anything else: not found, robots kept out, no writes by GET', async () => {
  const E = env()
  for (const p of ['/', '/s/', '/s/short', '/f/' + 'a'.repeat(23), '/x']) assert.equal((await call(E, 'GET', p, { auth: null })).status, 404, p)
  assert.equal((await call(E, 'GET', '/s/' + 'a'.repeat(22), { auth: null })).status, 404)
  const robots = await call(E, 'GET', '/robots.txt', { auth: null })
  assert.match(await robots.text(), /Disallow: \//)
  assert.equal((await call(E, 'PUT', '/s/' + 'a'.repeat(22), { auth: null })).status, 405)
  assert.equal((await call(E, 'HEAD', '/robots.txt', { auth: null })).status, 200)
})

test('one Worker at two addresses (its workers.dev one and a domain of its own): each page frames its app from its own address only', async () => {
  const E = env()
  const { id } = await publish(E)
  for (const origin of ['https://shared-pages.example.workers.dev', 'https://skyspell.example']) {
    const get = (p, headers = {}) => worker.fetch(new Request(origin + p, { headers }), E)
    const s = await get(`/s/${id}`)
    assert.equal(s.status, 200)
    assert.equal(s.headers.get('content-security-policy'), wrapperCsp(`${origin}/f/${id}/`))
    assert.match(await s.text(), new RegExp(`<iframe src="${origin.replace(/\./g, '\\.')}/f/${id}/"`))
    const f = await get(`/f/${id}/`, { 'sec-fetch-dest': 'iframe' })
    assert.equal(f.status, 200)
    assert.match(f.headers.get('content-security-policy'), new RegExp(`frame-ancestors ${origin.replace(/\./g, '\\.')}$`))
    // a frame request naming the other address's page as Referer (no Sec-Fetch-Dest) is not its own page: sent to the page
    const other = origin.includes('workers.dev') ? 'https://skyspell.example' : 'https://shared-pages.example.workers.dev'
    const x = await get(`/f/${id}/`, { referer: `${other}/s/${id}` })
    assert.equal(x.status, 302)
    // a publish answered at an address gives links at that address
    const r = await worker.fetch(new Request(`${origin}/api/pages`, { method: 'POST', headers: { authorization: `Bearer ${SECRET}`, 'content-type': 'application/json' }, body: JSON.stringify({ html: APP, report_link: REPORT }) }), E)
    assert.ok((await r.json()).url.startsWith(`${origin}/s/`))
  }
})

// ---------- the rules of 2026-12-22: the sites a page may reach, an origin of its own, links, the header ----------

test('the sites a page may reach: exact https names only; anything else is refused, never dropped quietly', () => {
  assert.deepEqual(sanitizeConnect(undefined), { connect: [] })
  assert.deepEqual(sanitizeConnect([]), { connect: [] })
  assert.deepEqual(sanitizeConnect(['https://api.open-meteo.com', 'HTTPS://API.OPEN-METEO.COM/', 'https://geocoding-api.open-meteo.com']), { connect: ['https://api.open-meteo.com', 'https://geocoding-api.open-meteo.com'] })
  for (const bad of ['http://api.open-meteo.com', '//api.open-meteo.com', 'api.open-meteo.com', '*', 'https://*.open-meteo.com', 'https://*', 'https://open-meteo.com:8443', 'https://open-meteo.com/v1', 'https://open-meteo.com?x',
    'https://user@open-meteo.com', 'https://1.2.3.4', 'https://[::1]', 'https://0x7f000001', 'https://2130706433', 'https://localhost', 'https://printer.local', 'https://nas.lan', 'https://router.home.arpa', 'https://x.internal',
    'https://127.0.0.1.nip.io', 'https://a.b.sslip.io', 'https://host.tailnet-name.ts.net', 'https://a b.com', 'https://', '', null, 42, { x: 1 }]) {
    assert.ok(sanitizeConnect([bad]).error, String(bad))
  }
  assert.ok(sanitizeConnect('https://a.example.com').error, 'a list')
  assert.ok(sanitizeConnect(Array.from({ length: 9 }, (_, i) => `https://s${i}.example.com`)).error, 'at most 8')
  assert.equal(sanitizeConnect(['https://api.open-meteo.com', 'https://x.internal']).connect, undefined, 'one bad entry refuses the list')
  // the host the page itself is served from, and its subdomains, whatever it is called
  assert.ok(sanitizeConnect(['https://pages.example.net'], { siteHost: 'pages.example.net' }).error)
  assert.ok(sanitizeConnect(['https://x.pages.example.net'], { siteHost: 'pages.example.net' }).error)
  assert.ok(sanitizeConnect(['https://x.pages.example.net'], { siteHost: 'pages.example.net:8787' }).error)
  assert.deepEqual(sanitizeConnect(['https://other.example.net'], { siteHost: 'pages.example.net' }), { connect: ['https://other.example.net'] })
  // the Worker owner's other sites, listed in EXTRA_RESERVED, and everything under them
  const own = ownHosts({ SITE_HOST: 'pages.example.net', EXTRA_RESERVED: ' my-product.example.org, My-Studio.example.com ,' })
  assert.deepEqual(own, ['pages.example.net', 'my-product.example.org', 'my-studio.example.com'])
  for (const h of ['my-product.example.org', 'api.my-product.example.org', 'my-studio.example.com']) assert.ok(sanitizeConnect([`https://${h}`], { siteHost: own }).error, h)
  assert.deepEqual(ownHosts({}), [])
})

test('a page is made with its confirmed list or none; a bad list is a 400 and nothing is stored', async () => {
  const E = env()
  const bad = await call(E, 'POST', '/api/pages', { body: { html: APP, report_link: REPORT, connect: ['https://api.open-meteo.com', 'https://x.internal'] } })
  assert.equal(bad.status, 400)
  assert.match((await bad.json()).error, /x\.internal is not allowed/)
  assert.equal(E.PAGES.m.size, 0)
  // a domain the Worker's owner lists in EXTRA_RESERVED is refused too
  const mine = await call({ ...E, EXTRA_RESERVED: 'my-product.example.org' }, 'POST', '/api/pages', { body: { html: APP, report_link: REPORT, connect: ['https://api.my-product.example.org'] } })
  assert.equal(mine.status, 400)
  assert.equal(E.PAGES.m.size, 0)
  const { id } = await publish(E, { connect: ['https://api.open-meteo.com'] })
  assert.deepEqual(JSON.parse(E.PAGES.m.get(id)).connect, ['https://api.open-meteo.com'])
  assert.equal(JSON.parse(E.PAGES.m.get(id)).v, 2)
  const get = async i => call(E, 'GET', `/f/${i}/`, { auth: null, headers: { 'sec-fetch-dest': 'iframe' } })
  const f = await get(id)
  assert.match(f.headers.get('content-security-policy'), /(^|; )connect-src https:\/\/api\.open-meteo\.com(;|$)/)
  // the list is only what was confirmed: nothing else of the policy moves
  const none = await get((await publish(E)).id)
  for (const d of ['img-src', 'script-src', 'style-src', 'font-src', 'frame-src', 'form-action', 'base-uri', 'require-trusted-types-for']) {
    const pick = r => r.headers.get('content-security-policy').split('; ').find(x => x.startsWith(d + ' '))
    assert.equal(pick(f), pick(none), d)
  }
  assert.match(none.headers.get('content-security-policy'), /(^|; )connect-src 'none'(;|$)/)
})

test('a page made before the new rules is served as it was: opaque origin, no sending, hosts named, no files', async () => {
  const E = env()
  const id = newId()
  await E.PAGES.put(id, JSON.stringify({ html: APP, title: 'Old', bar_text: 'Made by talking.', bar_link: '', report_link: '', at: '2026-12-21T00:00:00Z' }))
  const s = await call(E, 'GET', `/s/${id}`, { auth: null })
  assert.match(await s.text(), /<iframe src="https:\/\/pages\.example\/f\/[^"/]+" sandbox="allow-scripts" referrerpolicy="same-origin"/)
  const f = await call(E, 'GET', `/f/${id}`, { auth: null, headers: { 'sec-fetch-dest': 'iframe' } })
  const csp = f.headers.get('content-security-policy')
  assert.match(csp, /^sandbox allow-scripts; /)
  assert.match(csp, /connect-src 'none'/)
  assert.doesNotMatch(csp, /trusted-types/)
  assert.equal((await call(E, 'GET', `/f/${id}/`, { auth: null, headers: { 'sec-fetch-dest': 'iframe' } })).status, 404)
  // and with a SITE_HOST set it is still not given an origin of its own
  const s2 = await call({ ...E, SITE_HOST: 'pages.example' }, 'GET', `/s/${id}`, { auth: null })
  assert.match(await s2.text(), /<iframe src="https:\/\/pages\.example\/f\/[^"/]+"/)
})

test('an origin of its own: a random label of its own, the id only in the path; nothing but the page with the bar\'s frame can open it', async () => {
  const E = { ...env(), SITE_HOST: 'pages.example' }
  const { id } = await publish(E, { connect: ['https://api.open-meteo.com'], bar_text: 'Made with Skyspell.', make_link: 'https://make.example.org' })
  const page = JSON.parse(E.PAGES.m.get(id))
  const label = page.own
  assert.match(label, /^[a-z2-7]{26}$/)
  // the label is not the id and cannot be turned into it: it is a value of its own, and no two pages share one
  const bytesOf = l => { let bits = 0, v = 0; const out = []; for (const c of l) { v = (v << 5) | 'abcdefghijklmnopqrstuvwxyz234567'.indexOf(c); bits += 5; if (bits >= 8) { out.push((v >>> (bits - 8)) & 255); bits -= 8; v &= (1 << bits) - 1 } } return Buffer.from(out.slice(0, 16)).toString('base64url') }
  assert.notEqual(bytesOf(label), id)
  const labels = new Set(Array.from({ length: 500 }, newLabel)); assert.equal(labels.size, 500)
  for (const l of labels) assert.match(l, /^[a-z2-7]{26}$/)
  const app = `https://${label}.pages.example`
  const s = await call(E, 'GET', `/s/${id}`, { auth: null })
  const html = await s.text()
  assert.match(html, new RegExp(`<iframe src="${app}/${id}/" sandbox="allow-scripts allow-forms allow-popups allow-same-origin" referrerpolicy="origin" allow=""`))
  assert.equal(s.headers.get('content-security-policy'), wrapperCsp(`${app}/${id}/`))
  assert.equal(s.headers.get('cross-origin-opener-policy'), 'same-origin')
  const get = (p, headers = {}, host = `${label}.pages.example`, method = 'GET') => worker.fetch(new Request(`https://${host}${p}`, { method, headers }), E)
  const f = await get(`/${id}/`, { 'sec-fetch-dest': 'iframe' })
  assert.equal(f.status, 200)
  assert.equal(await f.text(), `<!doctype html><script>${GUARD}</script>` + APP.slice('<!doctype html>'.length))
  const h = Object.fromEntries(f.headers)
  const csp = Object.fromEntries(h['content-security-policy'].split('; ').map(d => { const [k, ...v] = d.split(' '); return [k, v.join(' ')] }))
  assert.equal(csp.sandbox, 'allow-scripts allow-forms allow-popups allow-same-origin')
  assert.equal(csp['connect-src'], 'https://api.open-meteo.com')
  assert.equal(csp['frame-ancestors'], 'https://pages.example')
  for (const d of ['frame-src', 'child-src', 'worker-src', 'object-src', 'form-action', 'base-uri', 'manifest-src']) assert.equal(csp[d], "'none'", d)
  assert.equal(h['cross-origin-resource-policy'], 'cross-origin')
  assert.equal(h['origin-agent-cluster'], '?1')
  assert.equal(h['set-cookie'], undefined)
  // (no Clear-Site-Data: a browser ignores it in a frame's response, and from the page with the bar it would clear the platform's own cookies too)
  assert.equal(h['clear-site-data'], undefined); assert.equal(s.headers.get('clear-site-data'), null)
  assert.equal(h['referrer-policy'], 'no-referrer')
  // a browser that sends no Sec-Fetch-Dest: the frame's referrer policy is "origin", which is the page's origin
  assert.equal((await get(`/${id}/`, { referer: 'https://pages.example/' })).status, 200)
  // opened any other way: nothing, and not a hint of where the page is (no redirect, the same words as for a page that is not there)
  for (const headers of [{ 'sec-fetch-dest': 'document' }, {}, { referer: 'https://elsewhere.example/' }, { referer: `https://pages.example/s/${id}` }, { referer: `https://${label}.pages.example/` }]) {
    const r = await get(`/${id}/`, headers)
    assert.equal(r.status, 404, JSON.stringify(headers))
    assert.equal(r.headers.get('location'), null)
    assert.equal(await r.text(), 'Not found.\n')
  }
  // the bare name says nothing; the wrong name, or no such page, or another path, is the same nothing
  for (const [p, host] of [['/', undefined], ['/x', undefined], [`/${id}`, undefined], [`/s/${id}`, undefined], ['/api/pages', undefined], [`/${id}/`, 'www.pages.example'], [`/${id}/`, `${'a'.repeat(26)}.pages.example`], [`/${id}/`, `x.${label}.pages.example`],
    [`/${newId()}/`, undefined]]) {
    const r = await get(p, { 'sec-fetch-dest': 'iframe' }, host)
    assert.equal(r.status, 404, `${host || ''}${p}`)
    assert.equal(await r.text(), 'Not found.\n')
  }
  assert.equal((await get(`/${id}/`, { 'sec-fetch-dest': 'iframe' }, undefined, 'POST')).status, 405)
  // another page's name does not open this page, and this page's name does not open another's
  const other = await publish(E)
  const otherLabel = JSON.parse(E.PAGES.m.get(other.id)).own
  assert.notEqual(otherLabel, label)
  assert.equal((await get(`/${id}/`, { 'sec-fetch-dest': 'iframe' }, `${otherLabel}.pages.example`)).status, 404)
  assert.equal((await get(`/${other.id}/`, { 'sec-fetch-dest': 'iframe' })).status, 404)
  // the page with the bar's own host does not serve the app at all
  assert.equal((await call(E, 'GET', `/f/${id}/`, { auth: null, headers: { 'sec-fetch-dest': 'iframe' } })).status, 404)
  // unshared: the page with the bar and the app both say so
  await call(E, 'DELETE', `/api/pages/${id}`)
  assert.equal((await get(`/${id}/`, { 'sec-fetch-dest': 'iframe' })).status, 404)
  assert.equal((await call(E, 'GET', `/s/${id}`, { auth: null })).status, 404)
  assert.equal((await get('/robots.txt')).status, 200)
})

test('the apps on a domain of their own: one value says where, and the page with the bar and the apps are on different sites', async () => {
  const E = { ...env(), SITE_HOST: 'pages.example', APP_DOMAIN: 'apps.example.net' }
  const { id } = await publish(E, { connect: ['https://api.open-meteo.com'] })
  const label = JSON.parse(E.PAGES.m.get(id)).own
  const app = `https://${label}.apps.example.net`
  const s = await call(E, 'GET', `/s/${id}`, { auth: null })
  assert.match(await s.text(), new RegExp(`<iframe src="${app}/${id}/"`))
  assert.equal(s.headers.get('content-security-policy'), wrapperCsp(`${app}/${id}/`))
  const f = await worker.fetch(new Request(`${app}/${id}/`, { headers: { 'sec-fetch-dest': 'iframe' } }), E)
  assert.equal(f.status, 200)
  assert.match(f.headers.get('content-security-policy'), /frame-ancestors https:\/\/pages\.example$/)
  // the old place no longer serves it, and the apps' domain serves no page with a bar
  assert.equal((await worker.fetch(new Request(`https://${label}.pages.example/${id}/`, { headers: { 'sec-fetch-dest': 'iframe' } }), E)).status, 404)
  assert.equal((await worker.fetch(new Request(`https://apps.example.net/s/${id}`), E)).status, 404)
  // neither domain, nor anything under either, can be a site the page reaches
  for (const h of ['pages.example', 'x.pages.example', 'apps.example.net', 'x.apps.example.net']) {
    const r = await call(E, 'POST', '/api/pages', { body: { html: APP, report_link: REPORT, connect: [`https://${h}`] } })
    assert.equal(r.status, 400, h)
  }
})

test('the header: at the top, its line and a "Make your own" button that opens a new tab; the Report link says where it goes; no script; one place to restyle', async () => {
  const E = env()
  const { id } = await publish(E, { bar_text: 'Made with Skyspell. Apps by incantation.', make_link: 'https://make.example.org', report_link: 'mailto:report@example.org' })
  const html = await (await call(E, 'GET', `/s/${id}`, { auth: null })).text()
  assert.ok(html.indexOf('<header class="bar"') < html.indexOf('<iframe'), 'the bar is above the app')
  assert.match(html, /<header class="bar"><span class="said">Made with Skyspell\. Apps by incantation\.<\/span><a class="report" href="mailto:report@example\.org\?subject=Report%20a%20shared%20page&amp;body=https%3A%2F%2Fpages\.example%2Fs%2F[A-Za-z0-9_-]{22}" target="_blank" rel="noopener noreferrer" title="Report this page: it goes to report@example\.org">Report<\/a><a class="source" href="https:\/\/github\.com\/cedarwood-studio\/skyspell" target="_blank" rel="noopener noreferrer">Source<\/a><a class="make" href="https:\/\/make\.example\.org\/" target="_blank" rel="noopener noreferrer">Make your own<\/a><\/header>/)
  assert.doesNotMatch(html, /<script|\bon[a-z]+=/i)
  assert.match(html, /:root \{ --bar-bg: [^}]*--btn-bg: /)
  assert.match(html, /\.bar \{[^}]*min-height: 56px;/)
  // a link that is not https is not shown
  const bad = await (await call(E, 'GET', `/s/${(await publish(E, { bar_text: 'x', make_link: 'javascript:alert(1)' })).id}`, { auth: null })).text()
  assert.doesNotMatch(bad, /class="make"|javascript:/)
  // every outside link in the page opens a new tab with no opener
  for (const a of html.match(/<a [^>]*href="(?:https?:|mailto:)[^>]*>/g)) assert.match(a, /target="_blank" rel="noopener noreferrer"/)
  // a page made before a report address was needed takes the Worker's, when it has one
  const old = newId()
  await E.PAGES.put(old, JSON.stringify({ html: APP, title: 'Old', bar_text: 'x' }))
  assert.doesNotMatch(await (await call(E, 'GET', `/s/${old}`, { auth: null })).text(), /class="report"/)
  assert.match(await (await call({ ...E, REPORT_LINK: 'mailto:report@example.org' }, 'GET', `/s/${old}`, { auth: null })).text(), /class="report" href="mailto:report@example\.org\?/)
})

test('files kept with a page: declared first, then sent; served from its own address as what they were declared to be, and never as a page; they go with the page', async () => {
  const E = { ...env(), SITE_HOST: 'pages.example' }
  const { id } = await publish(E, { assets: [{ name: 'm0.js', type: 'application/javascript' }, { name: 'c-ABC123.js', type: 'application/javascript' }, { name: 'x.png', type: 'image/png' }] })
  const label = JSON.parse(E.PAGES.m.get(id)).own
  const put = (p, bytes, auth = SECRET) => worker.fetch(new Request(O + p, { method: 'PUT', headers: { ...(auth ? { authorization: `Bearer ${auth}` } : {}), 'content-type': 'application/octet-stream' }, body: bytes }), E)
  const js = new TextEncoder().encode('export const x = 1;\n'), png = Uint8Array.from([137, 80, 78, 71, 0, 255, 1, 2])
  assert.equal((await put(`/api/pages/${id}/assets/m0.js`, js, null)).status, 401)
  assert.equal((await put(`/api/pages/${id}/assets/m0.js`, js)).status, 204)
  assert.equal((await put(`/api/pages/${id}/assets/x.png`, png)).status, 204)
  assert.equal((await put(`/api/pages/${id}/assets/undeclared.js`, js)).status, 404)
  assert.equal((await put(`/api/pages/${id}/assets/m0.js`, new Uint8Array(8 * 1024 * 1024 + 1))).status, 413)
  assert.equal((await put(`/api/pages/${newId()}/assets/m0.js`, js)).status, 404)
  // served from the app's own address (and, for an app with no origin of its own, from /f/<id>/a/), the bytes as sent
  const get = (p, host = `${label}.pages.example`, h = {}) => worker.fetch(new Request(`https://${host}${p}`, { headers: h }), E)
  const a = await get(`/${id}/a/m0.js`)
  assert.equal(a.status, 200)
  assert.equal(a.headers.get('content-type'), 'application/javascript')
  assert.equal(a.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(a.headers.get('access-control-allow-origin'), '*')
  assert.equal(a.headers.get('cross-origin-resource-policy'), 'cross-origin')
  assert.equal(a.headers.get('content-security-policy'), "default-src 'none'; sandbox")
  assert.equal(a.headers.get('set-cookie'), null)
  assert.deepEqual(new Uint8Array(await a.arrayBuffer()), js)
  assert.deepEqual(new Uint8Array(await (await get(`/${id}/a/x.png`)).arrayBuffer()), png)
  assert.equal((await get(`/${id}/a/x.png`, undefined, { 'if-none-match': (await get(`/${id}/a/x.png`)).headers.get('etag') })).status, 304)
  assert.equal((await get(`/${id}/a/c-ABC123.js`)).status, 404, 'declared and never sent')
  assert.equal((await get(`/${id}/a/undeclared.js`)).status, 404)
  assert.equal((await get(`/${id}/a/m0.js`, `${JSON.parse(E.PAGES.m.get((await publish(E)).id)).own}.pages.example`)).status, 404, 'another name')
  // an app with no origin of its own is served at /f/<id>/ and its files under it
  const P = { SHARE_SECRET: SECRET, PAGES: E.PAGES }
  assert.equal((await worker.fetch(new Request(`${O}/f/${id}/a/m0.js`), P)).status, 200)
  // what may be declared: a name and a type from the list, not twice, not too many
  for (const assets of [[{ name: '../x.js', type: 'application/javascript' }], [{ name: 'a.html', type: 'text/html' }], [{ name: 'a.js', type: 'application/javascript' }, { name: 'a.js', type: 'application/javascript' }],
    Array.from({ length: 101 }, (_, i) => ({ name: `f${i}.js`, type: 'application/javascript' })), 'x', [null]]) assert.equal((await call(E, 'POST', '/api/pages', { body: { html: APP, report_link: REPORT, assets } })).status, 400)
  // they go with the page
  assert.ok([...E.PAGES.m.keys()].some(k => k.startsWith(id + '.a.')))
  await call(E, 'DELETE', `/api/pages/${id}`)
  assert.deepEqual([...E.PAGES.m.keys()].filter(k => k.startsWith(id)), [])
  assert.equal((await get(`/${id}/a/m0.js`)).status, 404)
})

test('a replay follows its page: each version reaches only what it used and never more than the page\'s list; its files are its own; links in a new tab', async () => {
  const E = env()
  const { id } = await publish(E, { connect: ['https://api.open-meteo.com', 'https://geocoding-api.open-meteo.com'] })
  const none = await publish(E)
  const replay = { v: 1, parts: ['<p>hi</p>', '<p>there</p>'], versions: [[0], [1]], timeline: [{ t: 0, version: 0 }, { t: 100, version: 1 }], captions: [],
    connects: [['https://api.open-meteo.com'], ['https://geocoding-api.open-meteo.com', 'https://elsewhere.example.org']] }
  assert.equal((await call(E, 'PUT', `/api/pages/${id}/replay`, { body: { replay, make_link: 'https://make.example.org' } })).status, 200)
  assert.equal((await call(E, 'PUT', `/api/pages/${none.id}/replay`, { body: { replay: { ...replay, connects: undefined }, make_link: 'https://make.example.org' } })).status, 200)
  // a list that is not a list per version, or has a name that is not allowed, is not kept
  for (const connects of [[[]], 'x', [[], ['https://x.internal']], [[], ['*']]]) assert.equal((await call(E, 'PUT', `/api/pages/${id}/replay`, { body: { replay: { ...replay, connects } } })).status, 400, JSON.stringify(connects))
  const get = async i => call(E, 'GET', `/r/${i}`, { auth: null })
  const r = await get(id), csp = r.headers.get('content-security-policy')
  assert.match(csp, /(^|; )connect-src https:\/\/api\.open-meteo\.com https:\/\/geocoding-api\.open-meteo\.com(;|$)/)
  assert.match(csp, /^sandbox allow-scripts allow-forms allow-popups; /)
  assert.match(csp, /script-src 'unsafe-inline' 'unsafe-eval' 'self';/)
  assert.match((await get(none.id)).headers.get('content-security-policy'), /(^|; )connect-src 'none'(;|$)/)
  const html = await r.text()
  // the version lists in the page are cut to the page's own list: the second version asked for a site the owner never confirmed
  const data = JSON.parse(/<script type="application\/json" id="replay-data">([\s\S]*?)<\/script>/.exec(html)[1].replace(/\\u003c/g, '<'))
  assert.deepEqual(data.replay.connects, [['https://api.open-meteo.com'], ['https://geocoding-api.open-meteo.com']])
  // a replay with none of its own: every version gets the page's list; a page with none gets none
  const d2 = JSON.parse(/<script type="application\/json" id="replay-data">([\s\S]*?)<\/script>/.exec(await (await get(none.id)).text())[1].replace(/\\u003c/g, '<'))
  assert.deepEqual(d2.replay.connects, [[], []])
  assert.match(html, /target="_blank" rel="noopener noreferrer">Make your own<\/a>/)
  assert.match(html, /"flags":"allow-scripts allow-forms allow-popups"/)
  // its files: declared with the replay, sent, served under /r/<id>/a/, gone with the replay
  assert.equal((await call(E, 'PUT', `/api/pages/${id}/replay`, { body: { replay, assets: [{ name: 'r1.js', type: 'application/javascript' }] } })).status, 200)
  const put = bytes => worker.fetch(new Request(`${O}/api/pages/${id}/replay/assets/r1.js`, { method: 'PUT', headers: { authorization: `Bearer ${SECRET}` }, body: bytes }), E)
  assert.equal((await put(new TextEncoder().encode('export {}'))).status, 204)
  const asset = await call(E, 'GET', `/r/${id}/a/r1.js`, { auth: null })
  assert.equal(asset.status, 200); assert.equal(asset.headers.get('content-type'), 'application/javascript'); assert.equal(await asset.text(), 'export {}')
  assert.equal((await call(E, 'GET', `/r/${none.id}/a/r1.js`, { auth: null })).status, 404)
  await call(E, 'DELETE', `/api/pages/${id}/replay`)
  assert.equal((await call(E, 'GET', `/r/${id}/a/r1.js`, { auth: null })).status, 404)
  assert.deepEqual([...E.PAGES.m.keys()].filter(k => k.startsWith(id + '.')), [])
})

test('markup: frame, object and embed tags are renamed, in any case, wherever they are written; nothing else is touched', () => {
  assert.equal(noFrames('<IFRAME src=x></iframe><object data=y/><embed src=z><frame><frameset><fencedframe><portal>'), '<x-IFRAME src=x></x-iframe><x-object data=y/><x-embed src=z><x-frame><x-frameset><x-fencedframe><x-portal>')
  assert.equal(noFrames('<iframe\nsrcdoc="a"><iframe\tx>'), '<x-iframe\nsrcdoc="a"><x-iframe\tx>')
  for (const same of ['<iframes>', '<foreignObject>', '<p>iframe</p>', 'a < iframe', '<objectx>', 'iframe,frame,object']) assert.equal(noFrames(same), same)
  // links that open a connection or fetch ahead are renamed too; a stylesheet, an icon or a preload is not touched
  assert.equal(noFrames('<link rel="preconnect" href="https://a.example"><LINK REL=\'Dns-Prefetch\' href=x><link href=y rel="prefetch next"><link rel=prerender href=z>'), '<x-link rel="preconnect" href="https://a.example"><x-LINK REL=\'Dns-Prefetch\' href=x><x-link href=y rel="prefetch next"><x-link rel=prerender href=z>')
  for (const same of ['<link rel="stylesheet" href="./a/x.css">', '<link rel=icon href=data:,>', '<link rel="preload" as="style" href="./a/x.css">', '<a href="https://a.example" rel="noopener">x</a>']) assert.equal(noFrames(same), same)
  assert.match(guarded('<!doctype html><iframe src="https://x.example"></iframe>'), /<x-iframe src="https:\/\/x\.example"><\/x-iframe>/)
})

test('links: only rels that open and fetch nothing they should not stay a link, however the word is written', () => {
  for (const bad of ['<link rel="preconnect" href=x>', '<link rel="&#112;reconnect" href=x>', '<link rel="&#x70;reconnect" href=x>', '<link rel="pre&shy;connect" href=x>', '<link rel=dns-prefetch href=x>', '<link rel="stylesheet preconnect" href=x>',
    '<link rel="  PRECONNECT" href=x>', "<link href=x rel='prefetch'>", '<link/rel=prerender href=x>', '<link rel=manifest href=x>', '<link rel="stylesheet" rel="preconnect" href=x>', '<link foo="rel=stylesheet" rel=preconnect href=x>']) {
    assert.match(noFrames(bad), /^<x-link/i, bad)
  }
  for (const good of ['<link rel="stylesheet" href="./a/x.css">', '<link rel="icon" href="data:,">', '<link rel="shortcut icon" href=x>', '<link rel="preload" as="style" href="./a/x.css">', '<link rel="modulepreload" href=./a/m0.js>', '<link href=x>', '<link rel="alternate stylesheet" href=x>']) assert.equal(noFrames(good), good, good)
})

test('the cleaner needs nothing an app can change after the guard has run: every string, array and regular expression method it might have used is replaced, and it still cleans', () => {
  const saved = []   // (restored with plain loops: the iterators are among what is replaced)
  const swap = (o, k, v) => { saved[saved.length] = { o, k, d: Object.getOwnPropertyDescriptor(o, k) }; Object.defineProperty(o, k, { value: v, configurable: true, writable: true }) }
  const lie = function () { return 'LIE' }
  let out
  try {
    const S = ['replace', 'replaceAll', 'split', 'match', 'matchAll', 'indexOf', 'includes', 'toLowerCase', 'toUpperCase', 'startsWith', 'substring', 'substr', 'trim', 'concat', 'search', 'at', 'codePointAt', Symbol.iterator]
    const Rx = ['test', 'exec', Symbol.replace, Symbol.match, Symbol.split]
    const A = ['push', 'join', 'map', 'filter', 'some', 'every', 'forEach', 'indexOf', 'includes', Symbol.iterator]
    const F = ['call', 'apply', 'bind']
    for (let i = 0; i < S.length; i++) swap(String.prototype, S[i], lie)
    for (let i = 0; i < Rx.length; i++) swap(RegExp.prototype, Rx[i], lie)
    for (let i = 0; i < A.length; i++) swap(Array.prototype, A[i], lie)
    for (let i = 0; i < F.length; i++) swap(Function.prototype, F[i], lie)
    out = [noFrames('<iframe></iframe><OBJECT data=x><embed><link rel="&#112;reconnect"><template shadowrootmode=open>'), relOk('stylesheet'), relOk('preconnect')]
  } finally { for (let i = saved.length - 1; i >= 0; i--) Object.defineProperty(saved[i].o, saved[i].k, saved[i].d) }
  assert.deepEqual(out, ['<x-iframe></x-iframe><x-OBJECT data=x><x-embed><x-link rel="&#112;reconnect"><template shadowrootmodx=open>', true, false])
})

test('the guard is the same text in the Worker as it is here: the cleaner\'s source is made from its file, and a bundle of the Worker (as wrangler makes it, helpers added to named functions) has an identical guard', async () => {
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path'), { build } = await import('esbuild'), { pathToFileURL } = await import('node:url')
  const { makeClean } = await import('../worker/clean.mjs')
  const { MAKE_CLEAN_SRC } = await import('../worker/clean-src.mjs')
  assert.equal(MAKE_CLEAN_SRC, makeClean.toString(), 'run: node scripts/gen-clean-src.mjs')
  assert.equal(new Function('return (' + MAKE_CLEAN_SRC + ')')()(Reflect.apply, String.prototype.charCodeAt, String.prototype.slice).clean('<iframe></iframe>'), '<x-iframe></x-iframe>')
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-wbundle-'))
  try {
    for (const keepNames of [true, false]) {
      const out = path.join(dir, `w${keepNames}.mjs`)
      await build({ entryPoints: [new URL('../worker/worker.mjs', import.meta.url).pathname], bundle: true, format: 'esm', keepNames, outfile: out, logLevel: 'silent', platform: 'neutral' })
      const m = await import(pathToFileURL(out).href)
      assert.equal(m.GUARD, GUARD, `keepNames ${keepNames}`)
      assert.equal(m.MAKE_CLEAN_SRC, MAKE_CLEAN_SRC)
      assert.doesNotMatch(m.GUARD, /__name/)
      assert.equal(m.noFrames('<IFRAME></IFRAME><link rel=preconnect>'), '<x-IFRAME></x-IFRAME><x-link rel=preconnect>')
    }
  } finally { fs.rmSync(dir, { recursive: true, force: true }) }
})

test('the cleaner reads what the tokenizer reads: a namespace prefix does not hide a tag, and a link is kept only in a plain grammar', () => {
  // a frame, object or embed by its local name, whatever prefix the tag carries (an XML parser reads <h:iframe> as a frame)
  assert.equal(noFrames('<h:caption xmlns:h="http://www.w3.org/1999/xhtml"><h:iframe/></h:caption>'), '<h:caption xmlns:h="http://www.w3.org/1999/xhtml"><x-h:iframe/></h:caption>')
  for (const t of ['<a:b:iframe>', '</h:IFRAME >', '<h:object data=x>', '<h:EMBED/>', '<svg:iframe />', '<h:frameset>', '<h:portal>', '<h:fencedframe>']) assert.match(noFrames(t), /^<\/?x-/, t)
  for (const t of ['<h:iframes>', '<h:iframe-x>', '<hiframe>', '<h:frames>']) assert.equal(noFrames(t), t, t)
  // the round-three probes: an = before an attribute name, a quote inside a name, a slash between attributes, no space, an unclosed quote
  for (const bad of ['<link =" rel=preconnect href=https://leak.example ">', "<link =' rel=dns-prefetch href=//leak.example '>", '<link "rel=preconnect href=x>', "<link rel='preconnect href=x>", '<link/rel=preconnect href=x>', '<link rel="stylesheet"href=x>',
    '<link rel=stylesheet "x"=y>', '<link a=b=c rel=preconnect>', '<link rel=preconnect', '<link rel=`preconnect` href=x>', '<link rel=stylesheet href=a"b>', '<h:link rel=preconnect href=x/>', '<link rel=stylesheet href=>', '<link é=1 rel=preconnect>']) {
    assert.match(noFrames(bad), /<x-/, bad)
  }
  for (const good of ['<link rel="stylesheet" href="./a/x.css">', '<link rel=stylesheet href=./a/x.css>', '<link rel="icon" href="data:,"/>', '<link\n  rel="preload"\n  as="style"\n  href="a?b=c&d=e" />', '<link rel="alternate stylesheet" title=x href=y>']) assert.equal(noFrames(good), good, good)
})
