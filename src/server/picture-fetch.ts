// GET /api/picture?c=<connection>&u=<address>: a picture the app shows, fetched on this machine for a look's screenshot.
// The app frame first asks the picture's host itself (a CORS request, public/frame-base.js); a host that does not allow
// that leaves the picture unreadable to the frame, and the screenshot would show a blank where it is. The page then asks
// this route, which fetches the picture from the host that serves it and returns the bytes to the page, which hands them to
// the frame to draw. Guarded by the one address guard every fetch here uses (src/address.ts). The list of addresses comes
// from the app's frame, which runs the app's code (and that code can be shaped by what it fetched or by a model), so the
// list narrows what is asked but is never trusted: every check below stands without it.
// - only for the owner's own connection (gate, launch cookie, own connection, as the other page routes), and only for an
//   address the frame reported among the pictures the app shows (the latest outline, pipeline/edit-session.ts picUrls);
//   PER_CONN at a time and PER_MIN a minute per connection;
// - https on the default port, no user name or password in it; each hop of a redirect checked again, MAX_HOPS at most;
// - the host's addresses resolved and checked in the connection itself (the lookup the socket uses refuses any address
//   that is not public: loopback, private, link-local, CGNAT, cloud metadata), so a name cannot change between check and use;
// - no cookies, no credentials, no referrer sent; no compression asked for (an answer compressed anyway is not a picture by
//   its bytes, so it is refused); an image type both by the host's header and by its bytes (an SVG is refused: it is a
//   document), MAX_BYTES at most, counted as it streams, TIME_MS for all hops;
// - every refusal after the list check is the same answer (502, one message), so the route cannot tell a page which
//   addresses answer, how, or what they said; nothing of a host's answer but a picture's bytes is ever passed on;
// - held in memory for the answer only: nothing is written to disk, and the bytes go to the page, not to a model.
import https from 'node:https'
import http from 'node:http'
import dns from 'node:dns'
import net from 'node:net'
import { publicAddress, PRIVATE_NAMES } from '../address.ts'
import { sniffType } from '../pipeline/image.ts'
import type { Conn } from './connection.ts'

export const PICTURE_FETCH = { MAX_BYTES: 8 * 1024 * 1024, TIME_MS: 8000, MAX_HOPS: 4, PER_CONN: 4, PER_MIN: 60 }
// the one answer for any picture that could not be fetched, whatever the reason
export const NOT_FETCHED = 'the picture could not be fetched'
export class FetchRefused extends Error { declare status: number; constructor(m: string, status = 422) { super(m); this.status = status } }

// the picture types a browser draws, by their bytes (an SVG is not taken: it is a document, not a picture)
export function pictureType(b: Buffer): string | null {
  const t = sniffType(b)
  if (t) return t
  if (b.length >= 6 && /^GIF8[79]a$/.test(b.toString('latin1', 0, 6))) return 'image/gif'
  if (b.length >= 12 && b.toString('latin1', 4, 8) === 'ftyp' && /^avi[fs]$/.test(b.toString('latin1', 8, 12))) return 'image/avif'
  return null
}

// an address this route may ask: https, the default port, no credentials (throws FetchRefused)
export function allowedUrl(raw: string): URL {
  let u: URL
  try { u = new URL(raw) } catch { throw new FetchRefused('not an address', 400) }
  if (u.protocol !== 'https:') throw new FetchRefused('only https addresses are fetched', 400)
  if (u.port && u.port !== '443') throw new FetchRefused('only the default https port is fetched', 400)
  if (u.username || u.password) throw new FetchRefused('an address with a user name or password is not fetched', 400)
  const h = u.hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (net.isIP(h) ? !publicAddress(h) : PRIVATE_NAMES.test(h) || !h.includes('.')) throw new FetchRefused('not a public address')
  return u
}

type LookupCb = (err: NodeJS.ErrnoException | null, address: string | dns.LookupAddress[], family?: number) => void
// the lookup the socket itself uses: every address the name resolves to must be public, and the socket connects to one of
// them (so a second, different answer cannot slip in between a check and the connection)
export function publicLookup(resolve: typeof dns.lookup = dns.lookup) {
  return (host: string, opts: dns.LookupOptions, cb: LookupCb) => {
    resolve(host, { ...opts, all: true }, (err, list) => {
      if (err) return cb(err, '')
      const all = list as unknown as dns.LookupAddress[]
      const bad = all.find(a => !publicAddress(a.address))
      if (!all.length || bad) return cb(Object.assign(new Error(`${host} resolves to an address that is not public`), { code: 'ENOTPUBLIC' }), '')
      if (opts.all) return cb(null, all)
      cb(null, all[0].address, all[0].family)
    })
  }
}

type Got = { status: number, location: string | null, type: string, bytes: Buffer | null }
type Getter = (u: URL, signal: AbortSignal) => Promise<Got>
// one request: no cookies, no referrer, no credentials, a picture asked for; the body read up to the cap
export function httpsGetter(lookup = publicLookup()): Getter {
  return (u, signal) => new Promise((resolve, reject) => {
    const req = https.request(u, { method: 'GET', lookup: lookup as unknown as typeof dns.lookup, signal, agent: false,
      headers: { accept: 'image/avif,image/webp,image/png,image/jpeg,image/gif;q=0.9', 'user-agent': 'skyspell-picture', 'accept-encoding': 'identity' } }, res => {
      const status = res.statusCode || 0, location = typeof res.headers.location === 'string' ? res.headers.location : null
      if (status >= 300 && status < 400) { res.resume(); return resolve({ status, location, type: '', bytes: null }) }
      if (status !== 200) { res.resume(); return resolve({ status, location: null, type: '', bytes: null }) }
      const len = Number(res.headers['content-length'] || 0)
      if (len > PICTURE_FETCH.MAX_BYTES) { res.destroy(); return reject(new FetchRefused('the picture is too large', 413)) }
      const parts: Buffer[] = []; let n = 0
      res.on('data', (d: Buffer) => { n += d.length; if (n > PICTURE_FETCH.MAX_BYTES) { res.destroy(); reject(new FetchRefused('the picture is too large', 413)) } else parts.push(d) })
      res.on('end', () => resolve({ status, location: null, type: String(res.headers['content-type'] || '').split(';')[0].trim().toLowerCase(), bytes: Buffer.concat(parts) }))
      res.on('error', reject)
    })
    req.on('error', reject)
    req.end()
  })
}

// the picture at an address, every hop checked: { type, bytes } or a FetchRefused
export async function fetchPicture(raw: string, get: Getter = httpsGetter()): Promise<{ type: string, bytes: Buffer }> {
  const ac = new AbortController(), timer = setTimeout(() => ac.abort(), PICTURE_FETCH.TIME_MS)
  try {
    let u = allowedUrl(raw)
    for (let hop = 0; ; hop++) {
      let r: Got
      try { r = await get(u, ac.signal) } catch (e) {
        if (e instanceof FetchRefused) throw e
        if (ac.signal.aborted) throw new FetchRefused(`the host took longer than ${PICTURE_FETCH.TIME_MS / 1000} s`, 504)
        throw new FetchRefused((e as NodeJS.ErrnoException)?.code === 'ENOTPUBLIC' ? 'not a public address' : 'the host could not be reached', 502)
      }
      if (r.location != null) {
        if (hop >= PICTURE_FETCH.MAX_HOPS) throw new FetchRefused('too many redirects', 502)
        let next: string
        try { next = new URL(r.location, u).href } catch { throw new FetchRefused('a redirect to something that is not an address', 502) }
        u = allowedUrl(next)
        continue
      }
      if (r.status !== 200 || !r.bytes) throw new FetchRefused(`the host answered ${r.status}`, 502)
      const type = pictureType(r.bytes)
      if (!type || !/^image\//.test(r.type)) throw new FetchRefused('not a picture', 415)
      return { type, bytes: r.bytes }
    }
  } finally { clearTimeout(timer) }
}

// the route: only the connection's own, only an address its app shows, a few at a time
export async function getPicture(C: Conn | null | undefined, res: http.ServerResponse, url: URL, json: (code: number, o: object) => void, head: boolean, get?: Getter) {
  if (!C) return json(404, { error: 'not found' })
  const raw = String(url.searchParams.get('u') || '').slice(0, 2048)
  if (!C.code?.picUrls?.has(raw)) return json(404, { error: 'not a picture the app shows' })
  if ((C.picFetches || 0) >= PICTURE_FETCH.PER_CONN) return json(429, { error: 'busy' })
  const now = Date.now()
  C.picTimes = (C.picTimes || []).filter(t => now - t < 60000)
  if (C.picTimes.length >= PICTURE_FETCH.PER_MIN) return json(429, { error: 'busy' })
  C.picTimes.push(now)
  C.picFetches = (C.picFetches || 0) + 1
  try {
    const p = await fetchPicture(raw, get)
    res.writeHead(200, { 'content-type': p.type, 'content-length': p.bytes.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'content-security-policy': "default-src 'none'; sandbox" })
    res.end(head ? undefined : p.bytes)
  } catch {
    // (the reason stays here: FetchRefused carries it for the tests, the page gets the one answer)
    json(502, { error: NOT_FETCHED })
  } finally { C.picFetches = (C.picFetches || 1) - 1 }
}
