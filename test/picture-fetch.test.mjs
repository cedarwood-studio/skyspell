// The picture route (src/server/picture-fetch.ts), GET /api/picture: the tool's server fetches a picture the app shows when
// its host will not let the app frame read it, for a look's screenshot. Only for the owner's own connection and only for
// an address the app's latest outline listed; https on the default port; every host address public, checked in the
// socket's own lookup and on every redirect hop; a picture by its bytes; bounded; nothing kept.
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { isPublic } from '../src/share/bundle.ts'
import { allowedUrl, publicLookup, fetchPicture, httpsGetter, pictureType, FetchRefused, PICTURE_FETCH } from '../src/server/picture-fetch.ts'
import { fakeHost } from './fake-host.mjs'
import { start, page, tinyJpeg } from './fake-page.mjs'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64')
const refused = async (p, re) => { await assert.rejects(p, e => e instanceof FetchRefused && re.test(e.message), String(re)) }

test('the address guard: an IPv4 address inside an IPv6 one is judged as that IPv4 address, in every spelling', () => {
  for (const ip of ['::ffff:7f00:1', '::ffff:a00:1', '::ffff:a9fe:a9fe', '::127.0.0.1', '::a00:1', '64:ff9b::a9fe:a9fe', '64:ff9b::127.0.0.1', '2002:7f00:1::1', '2002:a9fe:a9fe::', '0:0:0:0:0:ffff:c0a8:0101', '::ffff:100.64.0.1'])
    assert.equal(isPublic(ip), false, ip)
  for (const ip of ['::ffff:808:808', '64:ff9b::808:808', '2002:808:808::1', '2606:4700:4700::1111']) assert.equal(isPublic(ip), true, ip)
})

test('only an https address on the default port, with no credentials and no private address literal', () => {
  assert.equal(allowedUrl('https://images.example.com/a.jpg').hostname, 'images.example.com')
  assert.equal(allowedUrl('https://images.example.com:443/a.jpg').hostname, 'images.example.com')
  for (const [u, why] of [['http://images.example.com/a.jpg', /only https/], ['https://images.example.com:8443/a.jpg', /default https port/], ['https://user:pw@images.example.com/a.jpg', /user name or password/],
    ['https://127.0.0.1/a.jpg', /not a public address/], ['https://[::1]/a.jpg', /not a public address/], ['https://169.254.169.254/latest/meta-data', /not a public address/], ['https://10.0.0.8/a.jpg', /not a public address/],
    ['https://100.64.1.1/a.jpg', /not a public address/], ['https://[::ffff:7f00:1]/a.jpg', /not a public address/], ['file:///etc/passwd', /only https/], ['nonsense', /not an address/]])
    assert.throws(() => allowedUrl(u), e => e instanceof FetchRefused && why.test(e.message), u)
})

test('the socket\'s lookup refuses a name with any address that is not public, and answers in the shape asked', async () => {
  const fake = answers => (host, opts, cb) => cb(null, answers[host] || [])
  const look = publicLookup(fake({ 'ok.example': [{ address: '93.184.216.34', family: 4 }], 'inside.example': [{ address: '93.184.216.34', family: 4 }, { address: '10.0.0.1', family: 4 }], 'meta.example': [{ address: '169.254.169.254', family: 4 }], 'local.example': [{ address: '::1', family: 6 }] }))
  const ask = (h, all) => new Promise(res => look(h, { all }, (err, a, f) => res({ err, a, f })))
  assert.deepEqual(await ask('ok.example', false), { err: null, a: '93.184.216.34', f: 4 })
  assert.deepEqual((await ask('ok.example', true)).a, [{ address: '93.184.216.34', family: 4 }])
  for (const h of ['inside.example', 'meta.example', 'local.example']) assert.equal((await ask(h, false)).err?.code, 'ENOTPUBLIC', h)
  // the real request, through that lookup: a name that resolves to loopback is never connected to
  const loop = publicLookup((host, opts, cb) => cb(null, [{ address: '127.0.0.1', family: 4 }]))
  await assert.rejects(httpsGetter(loop)(new URL('https://pictures.example/a.jpg'), new AbortController().signal), e => e.code === 'ENOTPUBLIC')
  await refused(fetchPicture('https://pictures.example/a.jpg', httpsGetter(loop)), /not a public address/)
})

test('every redirect hop is checked, a few at most; a picture by its bytes and its type; the host\'s failures named', async () => {
  const hosts = {
    'https://a.example/p.png': { status: 200, location: null, type: 'image/png', bytes: PNG },
    'https://a.example/to-meta': { status: 302, location: 'https://169.254.169.254/latest/meta-data', type: '', bytes: null },
    'https://a.example/to-http': { status: 301, location: 'http://a.example/p.png', type: '', bytes: null },
    'https://a.example/to-port': { status: 301, location: 'https://a.example:8080/p.png', type: '', bytes: null },
    'https://a.example/hop': { status: 302, location: '/p.png', type: '', bytes: null },
    'https://a.example/loop': { status: 302, location: '/loop', type: '', bytes: null },
    'https://a.example/page.html': { status: 200, location: null, type: 'text/html', bytes: Buffer.from('<html>') },
    'https://a.example/lying.png': { status: 200, location: null, type: 'image/png', bytes: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>') },
    'https://a.example/as-html.png': { status: 200, location: null, type: 'text/html', bytes: PNG },
    'https://a.example/gone.png': { status: 404, location: null, type: '', bytes: null },
  }
  const asked = []
  const get = async u => { asked.push(u.href); return hosts[u.href] || { status: 404, location: null, type: '', bytes: null } }
  assert.deepEqual(await fetchPicture('https://a.example/p.png', get), { type: 'image/png', bytes: PNG })
  assert.equal((await fetchPicture('https://a.example/hop', get)).type, 'image/png', 'a redirect on the same terms is followed')
  await refused(fetchPicture('https://a.example/to-meta', get), /not a public address/)
  await refused(fetchPicture('https://a.example/to-http', get), /only https/)
  await refused(fetchPicture('https://a.example/to-port', get), /default https port/)
  asked.length = 0
  await refused(fetchPicture('https://a.example/loop', get), /too many redirects/)
  assert.equal(asked.length, PICTURE_FETCH.MAX_HOPS + 1)
  await refused(fetchPicture('https://a.example/page.html', get), /not a picture/)
  await refused(fetchPicture('https://a.example/lying.png', get), /not a picture/)
  await refused(fetchPicture('https://a.example/as-html.png', get), /not a picture/)
  await refused(fetchPicture('https://a.example/gone.png', get), /answered 404/)
  assert.equal(pictureType(Buffer.from('GIF89a......')), 'image/gif')
  assert.equal(pictureType(Buffer.concat([Buffer.from([0, 0, 0, 0x1c]), Buffer.from('ftypavif')])), 'image/avif')
  assert.equal(pictureType(tinyJpeg(4, 4)), 'image/jpeg')
})

test('the route: the owner\'s own connection only, only an address its app showed, a few at a time, nothing kept', async () => {
  const host = await fakeHost(() => ({ text: 'unused' }))
  const asked = []
  let hold = null
  const pictureGet = async u => { asked.push(u.href); if (hold) await hold; return u.href === 'https://photos.example/cat.png' ? { status: 200, location: null, type: 'image/png', bytes: PNG } : { status: 404, location: null, type: '', bytes: null } }
  const S = await start(host, {}, null, { pictureGet })
  const P = await page(S)
  const get = (u, h = S.h, c = P.id) => fetch(`${S.base}/api/picture?c=${c}&u=${encodeURIComponent(u)}`, { headers: h })
  try {
    // nothing listed yet: refused without a request
    assert.equal((await get('https://photos.example/cat.png')).status, 404)
    assert.equal(asked.length, 0)
    // the frame's outline lists the pictures the app shows
    P.ws.send(JSON.stringify({ type: 'code.outline', id: 'Lx', text: 'window 800x600\n#1 image "cat"', vis: 'v', count: 1, errors: [], pics: ['https://photos.example/cat.png', 'http://photos.example/plain.png', 'https://photos.example/dog.png'] }))
    await new Promise(r => setTimeout(r, 100))
    const r = await get('https://photos.example/cat.png')
    assert.equal(r.status, 200)
    assert.equal(r.headers.get('content-type'), 'image/png')
    assert.equal(r.headers.get('cache-control'), 'no-store')
    assert.match(r.headers.get('content-security-policy'), /sandbox/)
    assert.deepEqual(Buffer.from(await r.arrayBuffer()), PNG)
    assert.equal((await get('https://photos.example/elsewhere.png')).status, 404, 'an address the app did not show')
    assert.equal((await get('http://photos.example/plain.png')).status, 404, 'an http address is never listed')
    assert.equal((await get('https://photos.example/dog.png')).status, 502, 'listed, but the host has none')
    assert.equal(asked.filter(u => u.includes('elsewhere') || u.startsWith('http:')).length, 0)
    // another login, or no connection: as if it were not there
    assert.equal((await get('https://photos.example/cat.png', { 'X-Shot-Login': 'someone' })).status, 403)
    assert.equal((await get('https://photos.example/cat.png', S.h, 'nope')).status, 404)
    // at most four at once for a connection
    let release; hold = new Promise(r => { release = r })
    const five = [1, 2, 3, 4, 5].map(() => get('https://photos.example/cat.png'))
    await new Promise(r => setTimeout(r, 100))
    release(); hold = null
    const codes = (await Promise.all(five)).map(x => x.status).sort()
    assert.deepEqual(codes, [200, 200, 200, 200, 429])
    // nothing written to the state folder
    assert.ok(!fs.readdirSync(S.state, { recursive: true }).some(f => /cat|\.png$/.test(String(f))), 'no picture kept on disk')
  } finally { P.ws.close(); S.server.close(); host.close() }
})

test('one address guard for every fetch: the picture route, read_page and the share bundler refuse the same addresses', async () => {
  const { publicAddress } = await import('../src/address.ts')
  const research = await import('../src/agents/research.ts')
  assert.equal(research.publicAddress, publicAddress); assert.equal(isPublic, publicAddress)
  for (const ip of ['0:0:0:0:0:0:0:1', '::1', '::', '::ffff:0:7f00:1', '64:ff9b:1::a00:1', '64:ff9b::1:0:0:808:808', '100::1', '2001:0:4136:e378:8000:63bf:3fff:fdd2', '2001:db8::1', '2001:2::1',
    'fe80::1%eth0', 'fec0::1', 'ff02::1', 'fd00:ec2::254', '4000::1', '::8.8.8.8', '168.63.129.16', '192.0.1.1', '198.51.100.7', '203.0.113.9', '192.88.99.1', '255.255.255.255'])
    assert.equal(publicAddress(ip), false, ip)
  for (const ip of ['2001:4860:4860::8888', '2001:200::1', '2a00:1450:4001::1', '8.8.8.8', '168.63.129.17']) assert.equal(publicAddress(ip), true, ip)
  for (const u of ['https://localhost/a.png', 'https://metadata.google.internal/x', 'https://intranet/x', 'https://printer.local/x', 'https://[fd00:ec2::254]/x'])
    assert.throws(() => allowedUrl(u), e => e instanceof FetchRefused && /not a public address/.test(e.message), u)
})

test('the route answers every refusal the same way, and bounds a connection by the minute', async () => {
  const host = await fakeHost(() => ({ text: 'unused' }))
  const pictureGet = async u => {
    if (u.pathname === '/slow.png') throw Object.assign(new Error('x'), { code: 'ETIMEDOUT' })
    if (u.pathname === '/meta') return { status: 302, location: 'https://169.254.169.254/latest/meta-data', type: '', bytes: null }
    if (u.pathname === '/page') return { status: 200, location: null, type: 'text/html', bytes: Buffer.from('<html>secret body</html>') }
    if (u.pathname === '/gone.png') return { status: 404, location: null, type: '', bytes: null }
    if (u.pathname === '/down.png') throw Object.assign(new Error('x'), { code: 'ECONNREFUSED' })
    return { status: 200, location: null, type: 'image/png', bytes: PNG }
  }
  const S = await start(host, {}, null, { pictureGet })
  const P = await page(S)
  const base = 'https://p.example'
  const list = ['/slow.png', '/meta', '/page', '/gone.png', '/down.png', '/ok.png'].map(p => base + p).concat(['https://10.0.0.1/x.png', 'https://localhost/x.png'])
  const get = u => fetch(`${S.base}/api/picture?c=${P.id}&u=${encodeURIComponent(u)}`, { headers: S.h })
  try {
    P.ws.send(JSON.stringify({ type: 'code.outline', id: 'L1', text: 'window 800x600', vis: 'v', count: 1, errors: [], pics: list }))
    await new Promise(r => setTimeout(r, 100))
    const answers = []
    for (const u of list.filter(u => !u.endsWith('/ok.png'))) { const r = await get(u); answers.push([r.status, await r.text()]) }
    assert.equal(new Set(answers.map(a => JSON.stringify(a))).size, 1, JSON.stringify(answers))
    assert.equal(answers[0][0], 502); assert.doesNotMatch(answers[0][1], /secret|404|169\.254|ECONN/)
    // a connection gets PER_MIN fetches a minute (the refusals above count), then a busy answer
    let n = answers.length, last = 0
    while (n < PICTURE_FETCH.PER_MIN) { last = (await get(base + '/ok.png')).status; n++ }
    assert.equal(last, 200)
    assert.equal((await get(base + '/ok.png')).status, 429)
  } finally { P.ws.close(); S.server.close(); host.close() }
})
