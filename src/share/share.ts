// Share: the owner publishes the app on screen as a page anyone with the link can open, on a shared-pages Worker they
// deployed (worker/worker.mjs). Only the owner's press on the page does it; no model has a tool for it. The links made
// are kept in the state folder (shares.json), so the same version shared again gets the same link, a changed one a new
// link, and each can be taken down (Unshare).
// Config: share.endpoint (the Worker's address), share.secret (its SHARE_SECRET; read here, never logged or sent to the
// page), share.bar_text, share.bar_link, share.report_link (required with sharing: an https or mailto: address of your own
// where the Report link in the bar goes; a page is never shared without one), share.make_link (where the "Make your own"
// button in the bar and at the end of a replay goes; empty, the default, for no button). With no endpoint or secret,
// sharing is off.
// A replay (store/timeline.ts builds it from what the owner left in) is published beside a shared link, at /r/<id>, and goes
// with it on Unshare.
// share.previous: addresses the same Worker answered at before (its workers.dev address, after moving to a domain of its
// own): links made there stay listed, keep working where they are, and are taken down (and given a replay) through the
// current address.
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { SHARED_HOSTS, sanitizeConnect } from '../../worker/worker.mjs'
import { remember } from '../config/secrets.ts'
import type { Config, ShareSettings } from '../config/types.ts'
import type { BundledAsset } from './bundle.ts'

// A link as shares.json keeps it: the page's id and address, a hash of what was shared and the sites confirmed with it, the
// Worker that holds it, and its replay's address once it has one
type SharedLink = { id: string, url: string, hash: string, name: string, target: string, at: string, endpoint: string, connect: string[], replay?: string }
// what a publish answers: the link, whether it was there already, and the sites the page may send data to
type Published = { id: string, url: string, again: boolean, connect: string[] }
// what the Worker answers besides a new page: a replay's address, or why it refused
type WorkerAnswer = { url?: string, error?: string }

// No default sends anything to a site of the project's: the Report address and the "Make your own" link are the user's own.
export const SHARE_DEFAULTS = { bar_text: 'Made with Skyspell. Apps by incantation.', bar_link: '', report_link: '', make_link: '' }
const MAX_KEPT = 200
const TIMEOUT_MS = 20000

export function shareConfig(raw: ShareSettings | undefined): Config['share'] {
  const s = raw && typeof raw === 'object' ? raw : {}
  const endpoint = String(s.endpoint || '').replace(/\/+$/, '')
  const secret = String(s.secret || '')
  if (!endpoint || !secret) return null
  let u; try { u = new URL(endpoint) } catch { throw new Error('share.endpoint must be a URL') }
  if (u.protocol !== 'https:' && !/^(127\.\d+\.\d+\.\d+|localhost|\[::1\])$/.test(u.hostname)) throw new Error('share.endpoint must be https')
  if (secret.length < 32) throw new Error('share.secret must be at least 32 characters (the Worker refuses a shorter one)')
  remember(secret)   // (masked in every log line, transcript and page message from here on: config/secrets.ts)
  const report = String(s.report_link || '').trim()
  if (!/^(https:\/\/\S+|mailto:\S+@\S+)$/.test(report)) throw new Error('share.report_link is required with sharing: an https or mailto: address of your own, where people can report a shared page')
  const previous = (Array.isArray(s.previous) ? s.previous : []).map(p => String(p || '').replace(/\/+$/, '')).filter(p => /^(https:\/\/[^/]+|http:\/\/(127\.\d+\.\d+\.\d+|localhost)(:\d+)?)$/.test(p) && p !== endpoint)
  return { endpoint, secret, bar_text: s.bar_text ?? SHARE_DEFAULTS.bar_text, bar_link: s.bar_link || '', report_link: report, make_link: s.make_link ?? SHARE_DEFAULTS.make_link, ...(previous.length ? { previous } : {}) }
}

// The other sites the app's source names, in two lists. A shared page sends data only to the sites its owner confirms when
// sharing, loads scripts, styles, fonts and pictures only from the hosts in SHARED_HOSTS, and follows a link only in a new
// tab. So, of the hosts the source names (read from the source the owner made, not from the packed file, whose bundled
// libraries name sites of their own):
//   reach  hosts the app seems to call for data: the list the owner is asked to confirm (https names the page may send to)
//   off    hosts that cannot work on the shared page: only ever named as a picture, style, font, script or media file, or a
//          name a shared page may never reach (a studio host, a local or private name)
// A host named only as a link target (href) is neither: the page's links open it in a new tab with no need of either list.
// (www.w3.org: the SVG and XHTML namespace names, which are never loaded)
const OK_HOSTS = new Set([...SHARED_HOSTS.map(u => new URL(u).hostname), 'www.w3.org'])
const ASSET_EXT = /\.(?:png|jpe?g|gif|webp|avif|svg|ico|bmp|css|woff2?|ttf|otf|eot|mp4|webm|mov|mp3|ogg|wav|m4a)(?:[?#]|$)/i
export function siteLists(source: unknown) {
  const src = String(source || '')
  const found = new Map<string, { call: boolean, asset: boolean, link: boolean }>()   // host -> { call, asset, link }
  for (const m of src.matchAll(/(?:\bhttps?:)?\/\/([a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)*\.[a-z]{2,})\b([^\s"'`<>)]*)/gi)) {
    const h = m[1].toLowerCase()
    if (OK_HOSTS.has(h)) continue
    const f = found.get(h) || { call: false, asset: false, link: false }
    const before = src.slice(Math.max(0, m.index - 24), m.index)
    if (/\bhref\s*[=:]\s*\{?\s*["'`]?$/i.test(before)) f.link = true
    else if (ASSET_EXT.test(m[2]) || /\b(?:src|srcset|poster)\s*[=:]\s*\{?\s*["'`]?$|url\(\s*["']?$|@import\s+["']?$/i.test(before)) f.asset = true
    else f.call = true
    found.set(h, f)
  }
  const want = [...found].filter(([, f]) => f.call).map(([h]) => `https://${h}`)
  const reach = want.filter(x => !sanitizeConnect([x]).error).slice(0, 8)   // (a name that is not allowed is not offered)
  const offHosts = [...found].filter(([h, f]) => !f.link && (!f.call || !reach.includes(`https://${h}`)) && (f.asset || f.call)).map(([h]) => h)
  return { reach: reach.map(o => o.slice(8)), off: [...new Set(offHosts)].sort().slice(0, 8) }
}
// (the earlier name: every host a shared page cannot load from)
export const offsite = (source: unknown) => { const { reach, off } = siteLists(source); return [...reach, ...off].sort() }

export class Shares {

  declare S: any; declare busy: Map<string, Promise<Published>>; declare fetch: typeof fetch; declare file: string
  constructor(cfg: Pick<Config, 'share' | 'state_dir'>, { fetchImpl = fetch }: { fetchImpl?: typeof fetch } = {}) {
    this.S = cfg.share || null
    this.file = path.join(cfg.state_dir, 'shares.json')
    this.fetch = fetchImpl
    this.busy = new Map()   // a version being published: a second press waits for the same answer
  }
  get enabled() { return !!this.S }
  read(): SharedLink[] {
    try { const j = JSON.parse(fs.readFileSync(this.file, 'utf8')); return Array.isArray(j) ? j : [] } catch { return [] }
  }
  write(list: SharedLink[]) {
    const tmp = `${this.file}.${process.pid}.tmp`
    fs.writeFileSync(tmp, JSON.stringify(list.slice(-MAX_KEPT), null, 1), { mode: 0o600 })
    fs.renameSync(tmp, this.file)
  }
  // what the page shows: the link, the app's name, its kind and when; newest first
  // links of this Worker: made at its current address or at one it had before
  ours(s: SharedLink) { return !!this.S && (s.endpoint === this.S.endpoint || (this.S.previous || []).includes(s.endpoint)) }
  // the confirmed origins of one link of this Worker (what its replay may reach), else none
  connectOf(id: string) { const s = this.read().find(x => x.id === id && this.ours(x)); return Array.isArray(s?.connect) ? s.connect : [] }
  list() { return this.read().filter(s => this.ours(s)).map(({ id, url, name, target, at, replay }) => ({ id, url, name, target, at, ...(replay ? { replay } : {}) })).reverse() }

  async call(method: string, p: string, body?: object): Promise<Response> {
    const ac = new AbortController()
    const t = setTimeout(() => ac.abort(), TIMEOUT_MS)
    try {
      return await this.fetch(`${this.S.endpoint}${p}`, { method, signal: ac.signal, redirect: 'error',
        headers: { authorization: `Bearer ${this.S.secret}`, ...(body ? { 'content-type': 'application/json' } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) })
    // (the cast: what a failed fetch throws is an Error)
    } catch (e) { throw new Error((e as Error).name === 'AbortError' ? 'the share host did not answer in time' : 'the share host could not be reached') }
    finally { clearTimeout(t) }
  }

  // publish one HTML file; the same file again (still shared) returns its link
  // connect: the sites the owner confirmed (host names; the page may send data to those and to no others)
  // html is what the owner has on screen and is what the link is for (the same app and list again gets its link back); bundled
  // is it with its libraries, styles, fonts and pictures bundled (share/bundle.ts) and assets are those files: what is published
  // (the key holds the rules the page was made under: a page shared before the share page could send data or keep anything
  // is not found, so sharing it again makes a new one under the present rules)
  key(html: string, connect: string[] = []) { return crypto.createHash('sha256').update(`rules 2\n${connect.join(',')}\n`).update(html).digest('hex') }
  has(html: string, connect: string[] = []) { const hash = this.key(html, connect); return this.read().some(s => s.hash === hash && s.endpoint === this.S?.endpoint) }
  async publish({ html, bundled = html, assets = [], name = '', target = '', connect = [] }: { html: string, bundled?: string, assets?: BundledAsset[], name?: string, target?: string, connect?: string[] }): Promise<Published> {
    if (!this.S) throw new Error('sharing is not set up')
    const c = sanitizeConnect(connect.map(h => `https://${h}`))
    if (c.error) throw new Error(c.error)
    const hash = this.key(html, c.connect.map(o => o.slice(8)))
    const had = this.read().find(s => s.hash === hash && s.endpoint === this.S.endpoint)
    if (had) return { id: had.id, url: had.url, again: true, connect: c.connect.map(o => o.slice(8)) }
    // (the cast: has() said it is there)
    if (this.busy.has(hash)) return this.busy.get(hash) as Promise<Published>
    const p = (async () => {
      const r = await this.call('POST', '/api/pages', { html: bundled, title: name || 'App', bar_text: this.S.bar_text, bar_link: this.S.bar_link, make_link: this.S.make_link, report_link: this.S.report_link,
        connect: c.connect, assets: assets.map(a => ({ name: a.name, type: a.type })) })
      if (r.status === 413) throw new Error('the app is too large to share (over 2 MB of page)')
      if (r.status === 401) throw new Error('the share host refused the secret (share.secret must match its SHARE_SECRET)')
      // (the casts: the Worker's answers as worker/worker.mjs writes them; the link is checked before it is used)
      if (r.status === 400) throw new Error(`the share host refused it: ${((await r.json().catch(() => ({}))) as WorkerAnswer).error || 'bad request'}`)
      if (r.status !== 201) throw new Error(`the share host answered ${r.status}`)
      const j = (await r.json().catch(() => ({}))) as { id: string, url: string }
      if (!/^[A-Za-z0-9_-]{22,}$/.test(String(j.id || '')) || !String(j.url || '').startsWith(this.S.endpoint + '/s/')) throw new Error('the share host gave no usable link')
      // its files, then the link is kept; a file that cannot be sent takes the page down again, so nothing half-made is left
      try { await this.sendAssets(`/api/pages/${j.id}/assets`, assets) } catch (e) { await this.call('DELETE', `/api/pages/${j.id}`).catch(() => {}); throw e }
      this.write([...this.read(), { id: j.id, url: j.url, hash, name: String(name).slice(0, 80), target, at: new Date().toISOString(), endpoint: this.S.endpoint, connect: c.connect }])
      return { id: j.id, url: j.url, again: false, connect: c.connect.map(o => o.slice(8)) }
    })()
    this.busy.set(hash, p)
    try { return await p } finally { this.busy.delete(hash) }
  }
  async sendAssets(base: string, assets: BundledAsset[]) {
    for (const a of assets) {
      const ac = new AbortController(); const t = setTimeout(() => ac.abort(), TIMEOUT_MS * 3)
      try {
        const r = await this.fetch(`${this.S.endpoint}${base}/${a.name}`, { method: 'PUT', signal: ac.signal, redirect: 'error', headers: { authorization: `Bearer ${this.S.secret}`, 'content-type': 'application/octet-stream' }, body: a.bytes })
        if (r.status !== 204) throw new Error(`the share host answered ${r.status} for ${a.name}`)
      // (the cast: what a failed fetch throws, or the check above, is an Error)
      } catch (e) { throw new Error((e as Error).name === 'AbortError' ? 'the share host did not answer in time' : (e as Error).message.startsWith('the share host') ? (e as Error).message : 'the share host could not be reached') }
      finally { clearTimeout(t) }
    }
  }

  // a replay beside a shared link (replacing one there): { url }
  async publishReplay(id: string, replay: unknown, assets: BundledAsset[] = []) {
    if (!this.S) throw new Error('sharing is not set up')
    // (a link made at an earlier address of the same Worker gets its replay too: the same KV, reached here; its page
    // there links to /r/<id> at its own address)
    if (!this.read().some(x => x.id === id && this.ours(x))) throw new Error('no such shared link')
    const r = await this.call('PUT', `/api/pages/${encodeURIComponent(id)}/replay`, { replay, make_link: this.S.make_link || this.S.bar_link, assets: assets.map(a => ({ name: a.name, type: a.type })) })
    if (r.status === 413) throw new Error('the replay is too large for the share host')
    if (r.status === 404) throw new Error('the share host no longer has that link')
    if (r.status === 401) throw new Error('the share host refused the secret (share.secret must match its SHARE_SECRET)')
    // (the casts: the Worker's answers as worker/worker.mjs writes them; the address is checked before it is used)
    if (r.status === 400) throw new Error(`the share host refused it: ${((await r.json().catch(() => ({}))) as WorkerAnswer).error || 'bad request'}`)
    if (r.status !== 200) throw new Error(`the share host answered ${r.status}`)
    const j = (await r.json().catch(() => ({}))) as WorkerAnswer
    const url = String(j.url || '')
    if (url !== `${this.S.endpoint}/r/${id}`) throw new Error('the share host gave no usable link')
    await this.sendAssets(`/api/pages/${encodeURIComponent(id)}/replay/assets`, assets)
    this.write(this.read().map(x => (x.id === id ? { ...x, replay: url } : x)))
    return { url }
  }
  async removeReplay(id: string) {
    if (!this.S) throw new Error('sharing is not set up')
    const r = await this.call('DELETE', `/api/pages/${encodeURIComponent(id)}/replay`)
    if (r.status !== 204 && r.status !== 404) throw new Error(`the share host answered ${r.status}`)
    this.write(this.read().map(x => (x.id === id ? (({ replay, ...rest }) => rest)(x) : x)))
  }

  // take a link down: deleted on the host, then dropped from the list (also when the host no longer has it)
  async unshare(id: string) {
    if (!this.S) throw new Error('sharing is not set up')
    const list = this.read()
    const s = list.find(x => x.id === id && this.ours(x))
    if (!s) throw new Error('no such shared link')
    const r = await this.call('DELETE', `/api/pages/${encodeURIComponent(id)}`)
    if (r.status !== 204 && r.status !== 404) throw new Error(`the share host answered ${r.status}`)
    this.write(this.read().filter(x => x.id !== id))
  }
}
