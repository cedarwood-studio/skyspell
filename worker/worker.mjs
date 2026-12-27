// Shared pages: a small Cloudflare Worker that hosts apps the owner chose to share, each at a link nobody can guess.
// The tool's server publishes an app (its one self-contained HTML file, and the libraries, styles, fonts and pictures it
// names, fetched by the tool when the owner pressed Share: assets) with a bearer secret only it and this Worker hold; anyone
// with the link can open it. Deploy it to your own Cloudflare account (docs/how-it-works.md, "Sharing an app").
//
// What a visitor's browser gets:
//   GET /s/<id>  a thin page with a bar at the top and the app in a sandboxed frame; no script of its own
//   the app itself, only into that frame, under a Content-Security-Policy (frameCsp): it loads script, style, fonts and
//                pictures from nothing but its own address (what was bundled when it was shared) and data/blob, and sends data only
//                to the sites the owner confirmed (page.connect, else nowhere). No form posts, no frames, no navigation of the
//                page; strings that become markup or script go through Trusted Types; and first in the document, a script (GUARD)
//                that cleans markup before it is parsed, removes WebRTC, opens links only in a new tab, takes window.open away.
//                Where SITE_HOST is set the app is at https://<label>.<APP_DOMAIN or SITE_HOST>/<id>/ (the label is a random value
//                of its own, not the id: it goes out in DNS and TLS where the id must not), so it has an origin of its own: local
//                storage and IndexedDB work and no other app, nor the page with the bar, can read them. Anywhere else (another
//                address of the Worker, a page made before) it is at /f/<id>/ with an opaque origin and no storage.
//   GET /r/<id>  when the owner added one, how the app was made: a short time-lapse of its versions with the words that
//                led to each change, ending on the app, live (worker/replay-page.mjs). The page with the bar links to it.
// What the tool's server calls (Authorization: Bearer <SHARE_SECRET>):
//   POST   /api/pages       { html, title?, bar_text?, bar_link?, make_link?, report_link, connect?, assets? }  ->  201 { id, url }
//                           connect: the https origins the owner confirmed (sanitizeConnect); report_link: required; assets:
//                           [{ name, type }] to be sent next; anything wrong is a 400
//   PUT    /api/pages/<id>/assets/<name>  the bytes of one asset named above (at most MAX_ASSET)  ->  204
//   DELETE /api/pages/<id>  ->  204; the link then answers 404 "This page was removed." (its replay and assets go with it)
//   PUT    /api/pages/<id>/replay  { replay, make_link?, assets? }  ->  200 { url }; a replay already there is replaced
//   PUT    /api/pages/<id>/replay/assets/<name>  ->  204
//   DELETE /api/pages/<id>/replay  ->  204
// Storage: one Workers KV value per page (binding PAGES), one per asset (<id>.a.<name>), and one more for its replay (<id>.replay,
// at most REPLAY_MAX_BYTES, under KV's 25 MiB per value) with its assets (<id>.r.<name>). The Worker sets no cookies, reads none and
// loads nothing from elsewhere.

export const MAX_BYTES = 2 * 1024 * 1024
// what is bundled with a page: each asset at most MAX_ASSET, a page at most MAX_ASSETS of them (the tool keeps the total under
// MAX_ASSET_TOTAL); a replay has its own set
export const MAX_ASSET = 8 * 1024 * 1024
export const MAX_ASSETS = 100
export const MAX_ASSET_TOTAL = 24 * 1024 * 1024
const ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/
// the kinds of file an app may carry with it, by the type it is served as
export const ASSET_TYPES = new Set(['application/javascript', 'text/css', 'application/json', 'font/woff2', 'font/woff', 'font/ttf', 'font/otf',
  'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/svg+xml', 'image/x-icon', 'image/bmp', 'video/mp4', 'video/webm',
  'audio/mpeg', 'audio/ogg', 'audio/wav', 'audio/mp4', 'application/wasm'])
// the hosts an app's libraries are fetched from when it is shared (src/targets/network.ts tells the edit models to use these, with
// pinned versions): the tool bundles what they serve into the page, and the shared page itself loads from none of them
export const SCRIPT_HOSTS = ['https://esm.sh', 'https://cdn.jsdelivr.net', 'https://unpkg.com']
// the two picture libraries apps use (the builder's picture lookup gives Wikimedia Commons addresses; models reach for
// Unsplash), fetched and bundled the same way
export const PICTURE_HOSTS = ['https://upload.wikimedia.org', 'https://images.unsplash.com']
// every host the tool fetches an app's files from at share time (src/share/share.ts warns the owner about the others)
export const SHARED_HOSTS = [...SCRIPT_HOSTS, ...PICTURE_HOSTS]
const ID = /^[A-Za-z0-9_-]{22}$/   // 16 random bytes, base64url: 128 bits
// The Source link in the bar. This Worker is AGPL-3.0: if you change it and serve it to others, point this at your changed
// source, so its visitors can get it (section 13 of the license).
export const SOURCE_URL = 'https://github.com/cedarwood-studio/skyspell'
const REPLAY_KEY = id => `${id}.replay`
// (read when a request comes: replay-page.mjs and this module import each other)
const maxReplayBody = () => REPLAY_MAX_BYTES + 16384
const MAX_BODY = MAX_BYTES * 2 + 65536   // the JSON around the HTML (escaping can double it)
const REMOVED = 'This page was removed.'
import { REPLAY_MAX_BYTES, checkReplay, replayCsp, replayPage } from './replay-page.mjs'
import { makeClean } from './clean.mjs'
import { MAKE_CLEAN_SRC } from './clean-src.mjs'
export { makeClean, MAKE_CLEAN_SRC }
const MAX_CONNECT = 8

// ---- the sites a shared page may send data to: only those the owner confirmed when sharing -------------------------
// Each is an exact https origin (a host, no port, no wildcard). Refused: an address that is not a name (an IP literal),
// a name that is local or private by its ending, one of the services that turn a name into a given IP address, a private
// network's names (ts.net), the Worker's own domains (SITE_HOST, APP_DOMAIN and every subdomain of them), and any domain
// listed in EXTRA_RESERVED (comma-separated: the Worker owner's other sites and servers), so a shared page can never be
// made to talk to its owner's own servers. A name that merely resolves to a private address cannot be told from here: the
// browser's own refusal of public pages reaching private networks, and CORS, stand there.
const RESERVED_SUFFIXES = ['localhost', 'local', 'localdomain', 'internal', 'intranet', 'lan', 'home', 'corp', 'private', 'home.arpa', 'test', 'example',
  'invalid', 'onion', 'ts.net', 'nip.io', 'sslip.io', 'xip.io', 'localtest.me', 'lvh.me', 'traefik.me']
// the domains a Worker refuses beyond the generic list: its own, and those its owner lists in EXTRA_RESERVED
export const ownHosts = env => [env.SITE_HOST, env.APP_DOMAIN, ...String(env.EXTRA_RESERVED || '').split(',')]
  .map(h => String(h || '').trim().toLowerCase()).filter(Boolean)
const HOST_RE = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,24}$/
export function reservedHost(h) { return RESERVED_SUFFIXES.some(x => h === x || h.endsWith('.' + x)) }
// a list of origins as it may be kept: { connect: [...] } or { error }. Nothing is dropped quietly.
/** @returns {{ connect: string[], error?: undefined } | { error: `connect: ${string}`, connect?: undefined }} */
export function sanitizeConnect(list, { siteHost = '' } = {}) {
  const mine = [].concat(siteHost || []).map(h => String(h).toLowerCase().replace(/:\d+$/, '')).filter(Boolean)
  if (list == null) return { connect: [] }
  if (!Array.isArray(list)) return { error: 'connect: a list of https origins' }
  if (list.length > MAX_CONNECT) return { error: `connect: at most ${MAX_CONNECT} sites` }
  const out = new Set()
  for (const raw of list) {
    const m = /^https:\/\/([^/:?#@\s]+)\/?$/.exec(String(raw ?? '').trim().toLowerCase())
    if (!m || m[1].length > 253 || !HOST_RE.test(m[1])) return { error: `connect: ${oneLine(raw, 60)} is not an https site name` }
    const h = m[1]
    if (reservedHost(h) || mine.some(m => h === m || h.endsWith('.' + m))) return { error: `connect: ${h} is not allowed` }
    out.add(`https://${h}`)
  }
  return { connect: [...out].sort() }
}

// ---- a page's own origin: a random label of its own (26 letters of base32, under DNS's 63), kept with the page. It is not the page's
// id and cannot be turned into it: the label goes out in DNS queries and TLS, where the id (which is the link) must not.
const B32 = 'abcdefghijklmnopqrstuvwxyz234567'
export function newLabel() {
  const b = crypto.getRandomValues(new Uint8Array(16))
  let bits = 0, v = 0, out = ''
  for (const x of b) { v = (v << 8) | x; bits += 8; while (bits >= 5) { out += B32[(v >>> (bits - 5)) & 31]; bits -= 5 } v &= (1 << bits) - 1 }
  if (bits) out += B32[(v << (5 - bits)) & 31]
  return out
}
const LABEL = /^[a-z2-7]{26}$/

const enc = new TextEncoder()
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const oneLine = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n)
// a link for the bar: https only (and mailto for Report), or nothing
function link(s, mailto = false) {
  const v = String(s ?? '').trim()
  if (!v || v.length > 500) return ''
  try { const u = new URL(v); return u.protocol === 'https:' || (mailto && u.protocol === 'mailto:') ? u.href : '' } catch { return '' }
}

export function newId() {
  const b = crypto.getRandomValues(new Uint8Array(16))
  return btoa(String.fromCharCode(...b)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

// the secret compared without leaking its length or where it differs: both sides hashed, then every byte compared
async function authorized(req, env) {
  const secret = String(env.SHARE_SECRET || '')
  if (secret.length < 32) return false
  const m = /^Bearer (\S+)$/.exec(req.headers.get('authorization') || '')
  if (!m) return false
  const [a, b] = await Promise.all([m[1], secret].map(async s => new Uint8Array(await crypto.subtle.digest('SHA-256', enc.encode(s)))))
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i]
  return d === 0
}

const BASE = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'x-robots-tag': 'noindex, nofollow, noarchive',
}
// what a page may never use, for the outer page and (inherited) its frame; the frame's allow="" denies them as well,
// except those a browser allows in every frame by default (attribution-reporting, browsing-topics: kept here although a
// Chromium built without them notes "Unrecognized feature" in the console). bluetooth and web-share are left out: off
// in the frame by default, and only noise in such a console.
const PERMISSIONS = ['accelerometer', 'attribution-reporting', 'browsing-topics', 'camera', 'clipboard-read', 'clipboard-write',
  'display-capture', 'encrypted-media', 'fullscreen', 'geolocation', 'gyroscope', 'hid', 'identity-credentials-get', 'idle-detection',
  'local-fonts', 'magnetometer', 'microphone', 'midi', 'otp-credentials', 'payment', 'picture-in-picture', 'publickey-credentials-create',
  'publickey-credentials-get', 'screen-wake-lock', 'serial', 'storage-access', 'usb', 'window-management', 'xr-spatial-tracking'].map(f => `${f}=()`).join(', ')
// kept by the browser only, and checked with the Worker on every visit (a 304 when unchanged), so that Unshare holds at
// once for anyone who saw the page and no shared cache keeps a copy. no-transform: Cloudflare adds nothing to a page that
// says so (it would add its analytics script to every page, the app's and the page with the bar, where the policy refuses it)
const CACHE = 'private, no-cache, no-transform'

function text(status, body, extra = {}) {
  return new Response(body + '\n', { status, headers: { ...BASE, 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'no-store', ...extra } })
}
function json(status, o) {
  return new Response(JSON.stringify(o), { status, headers: { ...BASE, 'content-type': 'application/json', 'cache-control': 'no-store' } })
}

// the sandbox of a shared app (the iframe's attribute and the policy's directive, the same): scripts; forms, so a form's own
// handler runs (form-action below sends none anywhere); popups, so a link the visitor follows opens in a new tab (GUARD gives
// every link a new tab with no opener and takes window.open away). A tab opened this way keeps the app's sandbox (it is not
// allowed to escape it): its page runs scripts, forms and, where the app has an origin of its own, keeps its own origin, but
// cannot open a modal, start a download or navigate its opener, and, if it opens a popup of its own, that one is sandboxed too.
// Only where the app has an origin of its own, that origin. Never top navigation, modals, downloads, pointer lock, orientation lock.
export function sandboxFlags(own) { return `allow-scripts allow-forms allow-popups${own ? ' allow-same-origin' : ''}` }
// where the app may send data: the owner's confirmed list, else nowhere
export function connectSrc(list) { return list && list.length ? list.join(' ') : "'none'" }

// own: the app is at an origin of its own (storage works); connect: the confirmed https origins; wrapper: the origin of
// the page with the bar, the only page that may frame it; legacy: a page made before assets were bundled (the hosts it loaded
// from are still named); preview: the owner's own preview of a replay on the tool, which loads the libraries from their hosts
// because nothing has been bundled yet
export function frameCsp(wrapper, { own = false, connect = [], legacy = false, preview = false } = {}) {
  const hosts = legacy || preview
  return [
    legacy ? 'sandbox allow-scripts' : `sandbox ${sandboxFlags(own)}`,
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' ${hosts ? SCRIPT_HOSTS.join(' ') : "'self'"}`,
    `style-src 'unsafe-inline' ${hosts ? SCRIPT_HOSTS.join(' ') : "'self'"}`,
    `img-src data: blob: ${hosts ? SHARED_HOSTS.join(' ') : "'self'"}`,
    `media-src data: blob: ${hosts ? SHARED_HOSTS.join(' ') : "'self'"}`,
    `font-src data: ${hosts ? SCRIPT_HOSTS.join(' ') : "'self'"}`,
    `connect-src ${legacy ? "'none'" : connectSrc(connect)}`,
    "frame-src 'none'",
    "child-src 'none'",
    "worker-src 'none'",
    "manifest-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    ...(legacy ? [] : ["require-trusted-types-for 'script'", 'trusted-types default']),
    `frame-ancestors ${wrapper}`,
  ].join('; ')
}
// Navigation: the page with the bar frames the app under a policy whose frame-src is exactly the app's address, so the browser
// refuses, before any request is sent, to load anything else in that frame: a script setting location, a meta refresh, a link
// with no target or a form. The app's own policy sets frame-src 'none' and form-action 'none' for the same reason below it.
// Origin-Agent-Cluster keeps the app's origin in a process group of its own where the browser can.
const ISOLATE = { 'origin-agent-cluster': '?1' }

// What no content security policy covers, closed by a script that runs before anything of the app's. It is written so that nothing
// the app does afterwards can change what it does: every function, getter and constructor it needs is taken first (the app has
// run nothing yet) and only those are called, through Reflect.apply, which is taken too; after that it uses no method of a string,
// array, regular expression or iterator, and reads no property that is a getter on a prototype the app could redefine. The things
// the owner's rules depend on, and what holds each of them:
//   - no frame exists: markup is cleaned before the browser parses it (the served markup, every string sink wrapped here, and the
//     Trusted Types default policy where the browser has them), nodes are cleaned before they go in, document.write and
//     document.open are gone, and a MutationObserver is the backstop. A frame would have a window of its own (its own open(),
//     WebRTC, cookies) the app could reach the moment it is made (window[0]).
//   - no window.open, no cookies, no WebRTC, links only in a new tab: this script alone.
//   - no navigation, no send to another site, no outside script: the policy and the page with the bar's frame-src.
export const GUARD = `(() => {
  'use strict';
  const G = globalThis, R = Reflect.apply, C = Reflect.construct, def = Object.defineProperty, gopd = Object.getOwnPropertyDescriptor, S = String;
  const E = Element.prototype, N = Node.prototype, D = Document.prototype;
  const getter = (proto, name) => { const d = gopd(proto, name); return d && d.get; };
  const { clean, relOk, eqi } = (${MAKE_CLEAN_SRC})(R, String.prototype.charCodeAt, String.prototype.slice);
  const str1 = v => R(S, undefined, [v]);   // one conversion to a string, by the intrinsic: what is checked is what is passed on, never the object again
  const slice = Array.prototype.slice, open = G.open, now = Date.now, setT = G.setTimeout, cca = String.prototype.charCodeAt, sslice = String.prototype.slice, lastIdx = String.prototype.lastIndexOf;
  const mouseButton = getter(MouseEvent.prototype, 'button');
  const matches = E.matches, all = E.querySelectorAll, allIn = DocumentFragment.prototype.querySelectorAll, remove = E.remove, attach = E.attachShadow, observe = MutationObserver.prototype.observe;
  const getAttr = E.getAttribute, setAttr = E.setAttribute, setAttrNS = E.setAttributeNS, delAttr = E.removeAttribute;
  const nodeType = getter(N, 'nodeType'), baseURI = getter(N, 'baseURI'), nlLength = getter(NodeList.prototype, 'length'), ownerDoc = getter(N, 'ownerDocument');
  const localName = getter(E, 'localName'), contentType = getter(D, 'contentType'), docEl = getter(D, 'documentElement');
  const textSet = gopd(N, 'textContent').set;
  const lenDesc = gopd(G, 'length') || gopd(Window.prototype, 'length'), winLength = lenDesc && lenDesc.get;
  const recType = getter(MutationRecord.prototype, 'type'), recTarget = getter(MutationRecord.prototype, 'target'), recAdded = getter(MutationRecord.prototype, 'addedNodes');
  const URLC = G.URL, uHash = getter(URL.prototype, 'hash'), uOrigin = getter(URL.prototype, 'origin'), uPath = getter(URL.prototype, 'pathname'), uSearch = getter(URL.prototype, 'search'), uProto = getter(URL.prototype, 'protocol'), uHref = getter(URL.prototype, 'href');
  const composedPath = Event.prototype.composedPath, prevent = Event.prototype.preventDefault, addListener = EventTarget.prototype.addEventListener;
  const attrName = getter(Attr.prototype, 'name'), attrValue = getter(Attr.prototype, 'value'), attrOwner = getter(Attr.prototype, 'ownerElement');
  const append = N.appendChild, mkComment = D.createComment, mkEl = D.createElement, mkElNS = D.createElementNS, DOC = document, LOC = G.location;
  const wsAdd = WeakSet.prototype.add, wsHas = WeakSet.prototype.has;
  const kind = n => { try { return R(nodeType, n, []); } catch (e) { return 0; } };
  for (const k of Object.getOwnPropertyNames(G)) if (k.startsWith('RTC') || k.startsWith('webkitRTC') || k.startsWith('mozRTC')) { try { delete G[k]; } catch (e) {} }
  // Trusted Types where the browser has them (the policy requires them for every string that becomes markup or script): the one
  // policy there can be is this, and it cleans every string before the parser sees it
  try { if (G.trustedTypes && G.trustedTypes.createPolicy) G.trustedTypes.createPolicy('default', { createHTML: s => clean(s), createScript: s => s, createScriptURL: s => s }); } catch (e) {}
  // ---- what is a frame, and the page that is stopped if one is ever found ----
  const FRAME_NAMES = ['iframe', 'frame', 'frameset', 'object', 'embed', 'fencedframe', 'portal'];
  const frameName = n => { for (let i = 0; i < FRAME_NAMES.length; i++) if (eqi(n, FRAME_NAMES[i])) return true; return false; };
  const FRAMES = 'iframe,frame,frameset,object,embed,fencedframe,portal,link';
  const lname = e => { try { return R(localName, e, []); } catch (x) { return ''; } };
  const isLink = e => kind(e) === 1 && eqi(lname(e), 'link');
  // a frame-like element (by its local name, whatever its namespace prefix), or a link that is not one of the harmless kinds
  const isFrame = e => frameName(lname(e)) || R(matches, e, [FRAMES]) && !isLink(e);
  const bad = e => isFrame(e) || (isLink(e) && !relOk(R(getAttr, e, ['rel']) || ''));
  let stopped = false, armed = 0;
  // A frame that exists although nothing here let one in is a way in nobody saw: the page is replaced by one line, and nothing of the
  // app is left on it (the frame goes with the rest). What a frame can do in the task it was made in, before this runs, it has done.
  const stop = () => {
    if (stopped) return; stopped = true;
    try { const root = R(docEl, DOC, []); R(textSet, root, ['']); const b = R(mkEl, DOC, ['body']); R(textSet, b, ['This page was stopped.']); R(append, root, [R(mkEl, DOC, ['head'])]); R(append, root, [b]); } catch (e) {}
  };
  const check = () => {
    if (stopped) return;
    try { if (winLength && R(winLength, G, []) > 0) return stop(); } catch (e) {}
    const t = R(now, undefined, []);
    if (t - armed > 150) { armed = t; R(setT, G, [check, 100]); }
  };
  const hrefOk = v => {
    // an address a link may carry: none, a path, a fragment, or http, https, mailto, tel; any other kind of address is not left on a link
    const s = str1(v), n = s.length;
    let i = 0;
    while (i < n && R(cca, s, [i]) <= 32) i++;
    let j = i;
    while (j < n) { const c = R(cca, s, [j]); if (c === 58) break; if (c === 47 || c === 63 || c === 35) return true; j++; }
    if (j >= n) return true;
    const sch = R(sslice, s, [i, j]);
    return eqi(sch, 'http') || eqi(sch, 'https') || eqi(sch, 'mailto') || eqi(sch, 'tel');
  };
  const sweepList = (list, found) => { for (let i = 0, n = R(nlLength, list, []); i < n; i++) { const e = list[i]; if (bad(e)) { if (found && isFrame(e)) found.hit = true; R(remove, e, []); } } };
  const sweep = (n, found) => {
    const k = kind(n);
    if (k === 1) {
      if (bad(n)) { if (isFrame(n)) found.hit = true; return void R(remove, n, []); }
      sweepList(R(all, n, [FRAMES]), found);
      if (R(matches, n, ['a[href],area[href]']) && !hrefOk(R(getAttr, n, ['href']))) R(delAttr, n, ['href']);
      const as = R(all, n, ['a[href],area[href]']);
      for (let i = 0, m = R(nlLength, as, []); i < m; i++) if (!hrefOk(R(getAttr, as[i], ['href']))) R(delAttr, as[i], ['href']);
    } else if (k === 11) sweepList(R(allIn, n, [FRAMES]), found);
  };
  const mo = new MutationObserver(rs => {
    const found = { hit: false };
    for (let i = 0; i < rs.length; i++) {
      const r = rs[i];
      if (R(recType, r, []) === 'attributes') sweep(R(recTarget, r, []), found);
      else { const a = R(recAdded, r, []); for (let j = 0, n = R(nlLength, a, []); j < n; j++) sweep(a[j], found); }
    }
    if (found.hit) stop();
    check();
  });
  const watch = (t, o) => R(observe, mo, [t, o]);
  const WATCH = { childList: true, subtree: true, attributes: true, attributeFilter: ['rel', 'href'] };
  watch(DOC, WATCH);
  E.attachShadow = function (o) { const r = R(attach, this, [{ ...o, mode: 'open', clonable: false }]); watch(r, WATCH); return r; };
  for (const [o, k] of [[E, 'setHTMLUnsafe'], [E, 'setHTML'], [ShadowRoot.prototype, 'setHTMLUnsafe'], [Document, 'parseHTMLUnsafe'], [G, 'XSLTProcessor']]) { try { delete o[k]; } catch (e) {} }
  // A frame is never made, not even for the moment it takes the observer to run (a frame made on the spot can be reached at
  // once, window[0], with a window of its own): a node with a frame in it is cleaned before it goes in, every string the parser
  // would be given is cleaned before it is, no frame element can be made by script, and no document made by anything but the HTML parser
  // reaches the page. (Native insertions that cannot be wrapped, such as select[0] = option, can then only be handed what cannot be a frame.)
  const strip = n => {
    if (!n || typeof n !== 'object') return false;
    const k = kind(n);
    if (k === 1) { if (bad(n)) return true; sweepList(R(all, n, [FRAMES])); }
    else if (k === 11) sweepList(R(allIn, n, [FRAMES]));
    return false;
  };
  const cleanNode = n => (strip(n) ? R(mkComment, DOC, ['']) : n);
  const wrap = (proto, name, fix) => {
    const orig = proto[name];
    if (typeof orig !== 'function') return;
    def(proto, name, { value: { [name]() { return R(orig, this, fix(R(slice, arguments, []))); } }[name], writable: true, configurable: true });
  };
  const nodes = pick => a => { for (let i = 0; i < a.length; i++) if (pick(i)) a[i] = cleanNode(a[i]); return a; };
  const str = i => a => { if (a.length > i && a[i] !== null) a[i] = clean(a[i]); return a; };
  for (const [proto, name, pick] of [
    [N, 'appendChild', i => i === 0], [N, 'insertBefore', i => i === 0], [N, 'replaceChild', i => i === 0],
    [E, 'append', () => true], [E, 'prepend', () => true], [E, 'replaceChildren', () => true], [E, 'before', () => true], [E, 'after', () => true], [E, 'replaceWith', () => true],
    [D, 'append', () => true], [D, 'prepend', () => true], [D, 'replaceChildren', () => true], [D, 'adoptNode', i => i === 0], [D, 'importNode', i => i === 0],
    [DocumentFragment.prototype, 'append', () => true], [DocumentFragment.prototype, 'prepend', () => true], [DocumentFragment.prototype, 'replaceChildren', () => true],
    [CharacterData.prototype, 'before', () => true], [CharacterData.prototype, 'after', () => true], [CharacterData.prototype, 'replaceWith', () => true],
    [DocumentType.prototype, 'before', () => true], [DocumentType.prototype, 'after', () => true], [DocumentType.prototype, 'replaceWith', () => true],
    [Range.prototype, 'insertNode', i => i === 0], [Range.prototype, 'surroundContents', i => i === 0],
    [HTMLSelectElement.prototype, 'add', i => i === 0], [HTMLOptionsCollection.prototype, 'add', i => i === 0],
  ]) wrap(proto, name, nodes(pick));
  // the setters that put a node in natively: table.caption = node, tHead, tFoot
  for (const prop of ['caption', 'tHead', 'tFoot']) { const d = gopd(HTMLTableElement.prototype, prop); if (d && d.set) { const set = d.set; try { def(HTMLTableElement.prototype, prop, { get: d.get, set(v) { R(set, this, [cleanNode(v)]); }, enumerable: d.enumerable, configurable: true }); } catch (e) {} } }
  // (an element that is or holds a frame is not put in, and nothing is returned, as for a position that is not one)
  { const orig = E.insertAdjacentElement; if (typeof orig === 'function') def(E, 'insertAdjacentElement', { value: { insertAdjacentElement(pos, el) { return strip(el) ? null : R(orig, this, [pos, el]); } }.insertAdjacentElement, writable: true, configurable: true }); }
  // no frame element is made by script: asked for one, a script gets an element that is nothing (x-iframe), as the markup does
  const colon = n => R(lastIdx, n, [':']) + 1;
  // the local part of a name is what makes an element a frame, prefix or none: x- goes before it (after the prefix, not before it)
  const safeName = n => { const k = colon(n); return frameName(R(sslice, n, [k])) ? R(sslice, n, [0, k]) + 'x-' + R(sslice, n, [k]) : n; };
  def(D, 'createElement', { value: { createElement(name, opts) { return R(mkEl, this, [safeName(str1(name)), opts]); } }.createElement, writable: true, configurable: true });
  def(D, 'createElementNS', { value: { createElementNS(ns, name, opts) { return R(mkElNS, this, [ns === null ? null : str1(ns), safeName(str1(name)), opts]); } }.createElementNS, writable: true, configurable: true });
  { const orig = DOMImplementation.prototype.createDocument; if (typeof orig === 'function') def(DOMImplementation.prototype, 'createDocument', { value: { createDocument() { throw new TypeError('not allowed'); } }.createDocument, writable: true, configurable: true }); }
  // a document from anything but the HTML parser is refused: an XML parser reads <h:iframe> as a frame, whatever the cleaning saw
  { const orig = DOMParser.prototype.parseFromString; def(DOMParser.prototype, 'parseFromString', { value: { parseFromString(s, type) { const t = str1(type); if (!eqi(t, 'text/html')) throw new TypeError('only text/html'); return R(orig, this, [clean(s), t]); } }.parseFromString, writable: true, configurable: true }); }
  try { const d = gopd(XMLHttpRequest.prototype, 'responseXML'); if (d && d.get) def(XMLHttpRequest.prototype, 'responseXML', { get() { return null; }, enumerable: d.enumerable, configurable: true }); } catch (e) {}
  const htmlDoc = n => { try { return eqi(str1(R(contentType, R(ownerDoc, n, []), [])), 'text/html'); } catch (e) { return false; } };
  { const orig = E.insertAdjacentHTML; def(E, 'insertAdjacentHTML', { value: { insertAdjacentHTML(pos, html) { if (!htmlDoc(this)) return undefined; return R(orig, this, [pos, clean(html)]); } }.insertAdjacentHTML, writable: true, configurable: true }); }
  wrap(Range.prototype, 'createContextualFragment', str(0));
  for (const [proto, prop] of [[E, 'innerHTML'], [ShadowRoot.prototype, 'innerHTML'], [E, 'outerHTML']]) {
    const d = gopd(proto, prop);
    if (d && d.set) { const set = d.set; try { def(proto, prop, { get: d.get, set(v) { if (!htmlDoc(this)) return; R(set, this, [v === null ? v : clean(v)]); }, enumerable: d.enumerable, configurable: true }); } catch (e) {} }
  }
  // A link that is already in the page cannot be turned into a preconnect, dns-prefetch, prefetch or prerender either (or anything
  // else not on the list): the browser acts on the change at once (Firefox opens the connection in the same task), long before the
  // observer runs. Every way to set a link's rel is checked, once, and what was checked is what is passed on: the property, the
  // attribute, the token list, an attribute node and its value.
  const lists = new WeakSet();
  const guardSetter = (proto, prop, applies) => {
    const d = gopd(proto, prop);
    if (d && d.set) { const set = d.set; try { def(proto, prop, { get: d.get, set(v) { const s = str1(v); if (applies(this) && !relOk(s)) return; R(set, this, [s]); }, enumerable: d.enumerable, configurable: true }); } catch (e) {} }
  };
  guardSetter(HTMLLinkElement.prototype, 'rel', () => true);
  guardSetter(HTMLLinkElement.prototype, 'relList', () => true);
  guardSetter(DOMTokenList.prototype, 'value', l => R(wsHas, lists, [l]));
  { const d = gopd(HTMLLinkElement.prototype, 'relList');
    if (d && d.get) { const get = d.get; try { def(HTMLLinkElement.prototype, 'relList', { get() { const l = R(get, this, []); R(wsAdd, lists, [l]); return l; }, set: d.set, enumerable: d.enumerable, configurable: true }); } catch (e) {} } }
  const forLists = (name, ok) => { const o = DOMTokenList.prototype[name]; if (typeof o === 'function') def(DOMTokenList.prototype, name, { value: { [name]() { const a = R(slice, arguments, []); for (let i = 0; i < a.length && i < 2; i++) if (typeof a[i] !== 'boolean') a[i] = str1(a[i]); return R(wsHas, lists, [this]) && !ok(a) ? (name === 'toggle' ? false : undefined) : R(o, this, a); } }[name], writable: true, configurable: true }); };
  forLists('add', a => { for (let i = 0; i < a.length; i++) if (!relOk(a[i])) return false; return true; }); forLists('replace', a => relOk(a[1])); forLists('toggle', a => a[1] === false || relOk(a[0]));
  def(E, 'setAttribute', { value: { setAttribute(n, v) { const sn = str1(n), sv = str1(v); if (isLink(this) && eqi(sn, 'rel') && !relOk(sv)) return undefined; if (eqi(sn, 'href') && (kind(this) === 1) && R(matches, this, ['a,area']) && !hrefOk(sv)) return undefined; return R(setAttr, this, [sn, sv]); } }.setAttribute, writable: true, configurable: true });
  def(E, 'setAttributeNS', { value: { setAttributeNS(ns, n, v) { const sn = str1(n), sv = str1(v); return isLink(this) && eqi(sn, 'rel') && !relOk(sv) ? undefined : R(setAttrNS, this, [ns === null ? null : str1(ns), sn, sv]); } }.setAttributeNS, writable: true, configurable: true });
  const attrBad = a => { try { return a && eqi(str1(R(attrName, a, [])), 'rel') && !relOk(R(attrValue, a, [])); } catch (e) { return false; } };
  for (const [proto, name, own] of [[E, 'setAttributeNode', true], [E, 'setAttributeNodeNS', true], [NamedNodeMap.prototype, 'setNamedItem', false], [NamedNodeMap.prototype, 'setNamedItemNS', false]]) {
    const o = proto[name]; if (typeof o === 'function') def(proto, name, { value: { [name](a) { return attrBad(a) && (!own || isLink(this)) ? null : R(o, this, [a]); } }[name], writable: true, configurable: true });
  }
  for (const [proto, prop] of [[Attr.prototype, 'value'], [N, 'nodeValue'], [N, 'textContent']]) {
    const d = gopd(proto, prop);
    if (d && d.set) { const set = d.set; try { def(proto, prop, { get: d.get, set(v) { const s = v === null ? v : str1(v); if (kind(this) === 2 && eqi(str1(R(attrName, this, [])), 'rel') && isLink(R(attrOwner, this, [])) && !relOk(s)) return; R(set, this, [s]); }, enumerable: d.enumerable, configurable: true }); } catch (e) {} }
  }
  const bd = gopd(D, 'body');
  if (bd && bd.set) { const set = bd.set; try { def(D, 'body', { get: bd.get, set(v) { R(set, this, [cleanNode(v)]); }, enumerable: bd.enumerable, configurable: true }); } catch (e) {} }
  const dexec = D.execCommand;
  if (typeof dexec === 'function') def(D, 'execCommand', { value: function execCommand(c) { const a = R(slice, arguments, []); a[0] = str1(c); return eqi(a[0], 'inserthtml') ? false : R(dexec, this, a); }, writable: true, configurable: true });
  for (const Cn of [HTMLIFrameElement, HTMLFrameElement, HTMLObjectElement, HTMLEmbedElement]) for (const k of ['contentWindow', 'contentDocument']) { try { if (Cn && gopd(Cn.prototype, k)) def(Cn.prototype, k, { get() { return null; }, configurable: false }); } catch (e) {} }
  // document.open, write, writeln and close do nothing, ever: a write can build a tag out of two calls the cleaning never sees whole,
  // and open() erases every listener this script has put on the document and the window
  for (const k of ['open', 'write', 'writeln', 'close']) { try { def(D, k, { value: { [k]() { return k === 'open' ? this : undefined; } }[k], writable: false, configurable: false }); } catch (e) {} }
  // No window.open by script (a link the visitor follows is the only way to a new tab: the guard opens it itself, below). Fixed.
  try { def(G, 'open', { value: function open() { return null; }, writable: false, configurable: false }); } catch (e) {}
  // No cookies: nothing is read or set (one set for the whole domain would reach the pages on its other names), and no cookie store
  try { if (gopd(D, 'cookie')) def(D, 'cookie', { get() { return ''; }, set() {}, configurable: false }); } catch (e) {}
  for (const k of ['cookieStore', 'CookieStore', 'CookieStoreManager', 'CookieChangeEvent']) { try { delete G[k]; } catch (e) {} }
  // No form is ever sent (the policy's form-action refuses it, but a browser may open an empty tab for a form that targets a new
  // window before it asks): the page's own handlers still run on submit, the default is cancelled, and submit() does nothing
  try { def(HTMLFormElement.prototype, 'submit', { value: function submit() {}, writable: true, configurable: true }); } catch (e) {}
  R(addListener, G, ['submit', ev => { R(prevent, ev, []); check(); }, true]);
  // (Shadow roots are made open, whatever the app asked for: a link inside a closed one would be hidden from the listeners below.)
  const linkOf = ev => {
    const path = R(composedPath, ev, []);
    for (let i = 0, n = path.length; i < n; i++) { const el = path[i]; if (kind(el) === 1 && R(matches, el, ['a,area'])) return el; }
    return null;
  };
  // The other ways to follow a link than a click: a middle click (auxclick), a menu (contextmenu), a drag, are cancelled on a link, so
  // the browser's own "open in a new tab" has nothing to be asked (and a link that carries a blob: or data: address is stripped of it, above)
  for (const type of ['auxclick', 'contextmenu', 'dragstart', 'mouseup', 'mousedown']) R(addListener, G, [type, ev => { check(); if (linkOf(ev) && (type !== 'mouseup' && type !== 'mousedown' || R(mouseButton, ev, []) === 1)) R(prevent, ev, []); }, true]);
  // Links. The listener is the first on the window, so none of the app's comes before it. A click on a link is always cancelled here, and
  // what the visitor meant is done here, from what the link says now, by this script: a link to another place opens in a new tab with no
  // opener and no referrer (the app's own anchor is never the one that navigates, so nothing it does to the anchor or the event after
  // this can change where it goes); a link inside the page scrolls; a click a script made does nothing; nothing but http and https
  // is followed (a mailto: or tel: link does nothing: opening one would be a window with nothing in it in Firefox).
  R(addListener, G, ['click', ev => {
    check();
    const a = linkOf(ev);
    if (!a) return;
    R(prevent, ev, []);
    if (!ev.isTrusted) return;
    const raw = R(getAttr, a, ['href']) ?? R(getAttr, a, ['xlink:href']);
    if (raw === null) return;
    let u, here;
    try { const base = R(baseURI, DOC, []); u = C(URLC, [raw, base]); here = C(URLC, [base]); } catch (e) { return; }
    const proto = R(uProto, u, []);
    if (proto === R(uProto, here, []) && R(uOrigin, u, []) + R(uPath, u, []) + R(uSearch, u, []) === R(uOrigin, here, []) + R(uPath, here, []) + R(uSearch, here, [])) { try { LOC.hash = R(uHash, u, []); } catch (e) {} return; }
    if (proto === 'http:' || proto === 'https:') R(open, G, [R(uHref, u, []), '_blank', 'noopener,noreferrer']);
  }, true]);
  check();
})();`

// Markup as the browser may be given it (makeClean, above, run with the intrinsics as they are here, where nothing has been changed)
const cleaner = makeClean(Reflect.apply, String.prototype.charCodeAt, String.prototype.slice)
export function noFrames(html) { return cleaner.clean(html) }
export const relOk = v => cleaner.relOk(v)
// the app as served: the guard first (after a doctype, so the page keeps its mode), and the markup cleaned (above)
export function guarded(html) {
  const h = noFrames(html)
  const d = /^﻿?\s*<!doctype[^>]*>/i.exec(h)
  const at = d ? d[0].length : 0
  return `${h.slice(0, at)}<script>${GUARD}</script>${h.slice(at)}`
}

// frameSrc: the one address the page may frame, its app's
export function wrapperCsp(frameSrc) {
  return `default-src 'none'; style-src 'unsafe-inline'; img-src data:; frame-src ${frameSrc}; form-action 'none'; base-uri 'none'; frame-ancestors 'none'`
}

// The page with the bar. No script. The bar is at the top and carries the studio's line, a "Make your own" button, a
// Source link (SOURCE_URL), and (when set) Report and the link to a replay. All its colors are the variables below: restyle it there.
// frame: { src, own, legacy } the app's address, whether it has an origin of its own, and whether the page was made before
// the app could send data or keep any
function wrapper(id, p, frame, pageUrl) {
  const t = esc(p.title || 'App')
  const label = p.bar_text ? esc(p.bar_text) : ''
  const said = !label ? '' : p.bar_link ? `<a class="said" href="${esc(p.bar_link)}" target="_blank" rel="noopener noreferrer">${label}</a>` : `<span class="said">${label}</span>`
  const make = p.make_link ? `<a class="make" href="${esc(p.make_link)}" target="_blank" rel="noopener noreferrer">Make your own</a>` : ''
  // Report: where reports go is named in the link's title; a mailto link carries the page's address as its subject and body
  const reportTo = p.report_link ? (p.report_link.startsWith('mailto:') ? p.report_link.slice(7).split('?')[0] : p.report_link) : ''
  const reportHref = !p.report_link ? '' : p.report_link.startsWith('mailto:') && !p.report_link.includes('?')
    ? `${p.report_link}?subject=${encodeURIComponent('Report a shared page')}&body=${encodeURIComponent(pageUrl)}` : p.report_link
  const report = p.report_link ? `<a class="report" href="${esc(reportHref)}" target="_blank" rel="noopener noreferrer" title="${esc(`Report this page: it goes to ${reportTo}`)}">Report</a>` : ''
  const hasBar = !!(said || make || report)
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<link rel="icon" href="data:,">
<title>${t}</title>
<style>
:root { --bar-bg: #f6f7f9; --bar-fg: #2b303b; --bar-line: #dfe3ea; --bar-link: #2b303b; --btn-bg: #2b303b; --btn-fg: #fff; --page-bg: #fff; }
@media (prefers-color-scheme: dark) { :root { --bar-bg: #1a1c20; --bar-fg: #e4e8ef; --bar-line: #2c2f36; --bar-link: #e4e8ef; --btn-bg: #e4e8ef; --btn-fg: #14161a; --page-bg: #111; } }
html, body { margin: 0; height: 100%; background: var(--page-bg); }
body { display: flex; flex-direction: column; height: 100dvh; font: 15px/1.3 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--bar-fg); }
iframe { flex: 1 1 auto; width: 100%; border: 0; display: block; }
/* The bar: at the top, 56 px, with room at the right for the corner control below */
.bar { flex: none; box-sizing: border-box; display: flex; align-items: center; flex-wrap: wrap; gap: 4px 14px; min-height: 56px; padding: 6px 62px 6px 16px; border-bottom: 1px solid var(--bar-line); background: var(--bar-bg); }
.bar a { color: var(--bar-link); }
.said { font-weight: 600; margin-right: auto; }
a.said { text-decoration: none; }
.bar .make { display: inline-flex; align-items: center; min-height: 36px; box-sizing: border-box; padding: 0 16px; border-radius: 8px; background: var(--btn-bg); color: var(--btn-fg); font-weight: 600; text-decoration: none; }
.bar .make:hover { opacity: .88; }
.bar .make:focus-visible, .bar a:focus-visible { outline: 2px solid #4c8dff; outline-offset: 2px; }
.bar .report, .bar .watch, .bar .source { font-size: 13px; }
/* Fill the window: a corner control hides the bar so the app has the whole window, and brings it back. No script: a
   checkbox (visually hidden, still the focusable control a keyboard or screen reader uses) and its label as the 44 px
   target; dark with a light ring, so it shows on any background. Unchecked on every load (autocomplete off). */
.fill { position: fixed; top: 0; right: 0; width: 1px; height: 1px; margin: 0; opacity: 0; }
.fill-btn { position: fixed; top: 6px; right: 6px; z-index: 1; width: 44px; height: 44px; display: grid; place-items: center; box-sizing: border-box; border-radius: 50%; cursor: pointer;
  background: rgba(20, 22, 26, .62); border: 1.5px solid rgba(255, 255, 255, .85); box-shadow: 0 1px 4px rgba(0, 0, 0, .45); color: #fff; opacity: .7; }
.fill-btn:hover, .fill:focus-visible + .fill-btn { opacity: 1; }
.fill:focus-visible + .fill-btn { outline: 2px solid #4c8dff; outline-offset: 2px; }
.fill-btn svg { width: 20px; height: 20px; fill: none; stroke: currentColor; stroke-width: 2; stroke-linecap: round; stroke-linejoin: round; }
.fill-btn .in, .fill:checked + .fill-btn .out { display: none; }
.fill:checked + .fill-btn .in { display: block; }
.fill:checked ~ .bar { display: none; }
/* How it was made: when the owner added a replay, a link to it in the bar (it goes with the bar when the app fills
   the window); on a page with no bar, in the top left corner in the corner control's style */
.bar .watch { font-weight: 600; padding: 6px 0; }
.made { position: fixed; top: 6px; left: 6px; z-index: 1; min-height: 44px; display: flex; align-items: center; gap: 6px; box-sizing: border-box; padding: 0 14px 0 10px; border-radius: 22px;
  background: rgba(20, 22, 26, .62); border: 1.5px solid rgba(255, 255, 255, .85); box-shadow: 0 1px 4px rgba(0, 0, 0, .45); color: #fff; opacity: .8; font-weight: 600; text-decoration: none; }
.made:hover, .made:focus-visible { opacity: 1; }
.made:focus-visible { outline: 2px solid #4c8dff; outline-offset: 2px; }
.made svg { width: 18px; height: 18px; fill: currentColor; }
.fill:checked ~ .made { display: none; }
</style>
</head>
<body>
${hasBar ? `<input class="fill" id="fill" type="checkbox" autocomplete="off" aria-label="Fill the window (hides the bar)">
<label class="fill-btn" for="fill" title="Fill the window, or bring the bar back"><svg class="out" viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg><svg class="in" viewBox="0 0 24 24" aria-hidden="true"><path d="M9 4v5H4M15 4v5h5M9 20v-5H4M15 20v-5h5"/></svg></label>
<header class="bar">${said}${p.replay ? `<a class="watch" href="/r/${id}">Watch it being made</a>` : ''}${report}<a class="source" href="${esc(SOURCE_URL)}" target="_blank" rel="noopener noreferrer">Source</a>${make}</header>
` : ''}${p.replay && !hasBar ? `<a class="made" href="/r/${id}"><svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg>Watch it being made</a>
` : ''}<iframe src="${esc(frame.src)}" sandbox="${frame.legacy ? 'allow-scripts' : sandboxFlags(frame.own)}" referrerpolicy="${frame.own ? 'origin' : 'same-origin'}" allow="" title="${t}"></iframe>
</body>
</html>
`
}

// (the answer depends on these, so a browser must not reuse a framed copy for a page of its own: Vary)
const FRAME_VARY = 'sec-fetch-dest, referer'
// referer: what a browser that sends no Sec-Fetch-Dest must send instead, the address of the page with the bar (or, for an app on
// an origin of its own, that page's origin, which is all a frame's referrer policy "origin" sends)
export function framed(req, referer) {
  const dest = req.headers.get('sec-fetch-dest')
  if (dest) return dest === 'iframe'
  return req.headers.get('referer') === referer
}

async function readPage(env, id) {
  const v = await env.PAGES.get(id)
  if (v == null) return null
  try { return JSON.parse(v) } catch { return null }
}

const assetKey = (id, kind, name) => `${id}.${kind}.${name}`
// a list of [{ name, type }] as it may be kept: { assets: { name: type } } or { error }
function checkAssets(list) {
  if (list == null) return { assets: {} }
  if (!Array.isArray(list) || list.length > MAX_ASSETS) return { error: `assets: a list of at most ${MAX_ASSETS}` }
  const out = {}
  for (const a of list) {
    if (!a || !ASSET_NAME.test(String(a.name)) || !ASSET_TYPES.has(String(a.type)) || out[a.name]) return { error: `assets: ${oneLine(a?.name, 40)} is not a name and type that may be kept` }
    out[a.name] = a.type
  }
  return { assets: out }
}
const noContent = () => new Response(null, { status: 204, headers: { ...BASE, 'cache-control': 'no-store' } })
// one asset's bytes, kept under its page (kind "a") or its replay (kind "r"); the name and type were declared first
async function putAsset(req, env, id, kind, name, declared) {
  if (!declared || !(name in declared)) return json(404, { error: 'no such asset declared' })
  const len = Number(req.headers.get('content-length') || 0)
  if (len > MAX_ASSET) return json(413, { error: 'too large' })
  const buf = await req.arrayBuffer()
  if (buf.byteLength > MAX_ASSET) return json(413, { error: 'too large' })
  await env.PAGES.put(assetKey(id, kind, name), buf)
  return noContent()
}
async function assetResponse(req, env, id, kind, name, declared) {
  const type = declared && declared[name]
  const buf = type ? await env.PAGES.get(assetKey(id, kind, name), 'arrayBuffer') : null
  if (!buf) return text(404, 'Not found.')
  const etag = `"${kind}-${id}-${name}"`
  // (the bytes of a file somebody else made, served as what it was declared to be and never as a page; the app and a replay's
  // versions may be cross-origin to it (an opaque origin), hence the open CORS and CORP; the id in the path is what keeps it private)
  const headers = { ...BASE, 'cache-control': CACHE, etag, 'content-type': type, 'cross-origin-resource-policy': 'cross-origin', 'access-control-allow-origin': '*',
    'content-security-policy': "default-src 'none'; sandbox", 'x-dns-prefetch-control': 'off' }
  if ((req.headers.get('if-none-match') || '').split(/,\s*/).includes(etag)) return new Response(null, { status: 304, headers })
  return new Response(req.method === 'HEAD' ? null : buf, { status: 200, headers })
}
async function dropAssets(env, id, kind, declared) {
  await Promise.all(Object.keys(declared || {}).map(n => env.PAGES.delete(assetKey(id, kind, n))))
}

async function publish(req, env, origin) {
  const hosts = ownHosts(env)
  const len = Number(req.headers.get('content-length') || 0)
  if (len > MAX_BODY) return json(413, { error: 'too large' })
  if (!/^application\/json\b/.test(req.headers.get('content-type') || '')) return json(415, { error: 'send application/json' })
  const raw = await req.text()
  if (raw.length > MAX_BODY) return json(413, { error: 'too large' })
  let b; try { b = JSON.parse(raw) } catch { return json(400, { error: 'bad json' }) }
  if (!b || typeof b.html !== 'string' || !b.html.trim()) return json(400, { error: 'html is required' })
  if (enc.encode(b.html).length > MAX_BYTES) return json(413, { error: `the page is over ${MAX_BYTES} bytes` })
  const c = sanitizeConnect(b.connect, { siteHost: hosts })
  if (c.error) return json(400, { error: c.error })
  const a = checkAssets(b.assets)
  if (a.error) return json(400, { error: a.error })
  // a page without a way to report it is not published: the Report link is part of the page
  const report = link(b.report_link, true)
  if (!report) return json(400, { error: 'report_link is required (https or mailto:)' })
  const page = {
    html: b.html,
    title: oneLine(b.title, 80),
    bar_text: oneLine(b.bar_text, 120),
    bar_link: link(b.bar_link),
    make_link: link(b.make_link),
    report_link: report,
    at: new Date().toISOString(),
    v: 2,
    connect: c.connect,
    assets: a.assets,
    ...(env.SITE_HOST ? { own: newLabel() } : {}),
  }
  const id = newId()
  await env.PAGES.put(id, JSON.stringify(page))
  return json(201, { id, url: `${origin}/s/${id}` })
}

// a replay for a page that exists: checked (replay-page.mjs), kept beside the page, and the page marked as having one
async function putReplay(req, env, origin, id) {
  const len = Number(req.headers.get('content-length') || 0)
  if (len > maxReplayBody()) return json(413, { error: 'too large' })
  if (!/^application\/json\b/.test(req.headers.get('content-type') || '')) return json(415, { error: 'send application/json' })
  const raw = await req.text()
  if (enc.encode(raw).length > maxReplayBody()) return json(413, { error: 'too large' })
  let b; try { b = JSON.parse(raw) } catch { return json(400, { error: 'bad json' }) }
  const page = await readPage(env, id)
  if (!page) return json(404, { error: 'no such page' })
  const c = checkReplay(b?.replay)
  if (c.error) return json(400, { error: c.error })
  const a = checkAssets(b.assets)
  if (a.error) return json(400, { error: a.error })
  const data = JSON.stringify({ replay: c.replay, make_link: link(b.make_link), assets: a.assets, at: new Date().toISOString() })
  if (enc.encode(data).length > REPLAY_MAX_BYTES) return json(413, { error: `the replay is over ${REPLAY_MAX_BYTES} bytes` })
  await dropAssets(env, id, 'r', (await readReplay(env, id))?.assets)
  await env.PAGES.put(REPLAY_KEY(id), data)
  await env.PAGES.put(id, JSON.stringify({ ...page, replay: Date.now().toString(36) }))
  return json(200, { url: `${origin}/r/${id}` })
}
async function readReplay(env, id) {
  try { return JSON.parse(await env.PAGES.get(REPLAY_KEY(id)) || 'null') } catch { return null }
}
async function dropReplay(env, id) {
  await dropAssets(env, id, 'r', (await readReplay(env, id))?.assets)
  await env.PAGES.delete(REPLAY_KEY(id))
  const page = await readPage(env, id)
  if (page?.replay) { delete page.replay; await env.PAGES.put(id, JSON.stringify(page)) }
}
async function dropPage(env, id) {
  const page = await readPage(env, id)
  await dropReplay(env, id)
  await dropAssets(env, id, 'a', page?.assets)
  await env.PAGES.delete(id)
}
async function replayResponse(req, env, origin, id, page) {
  const r = page.replay ? await readReplay(env, id) : null
  if (!r?.replay) return text(404, 'This page has no replay.')
  const etag = `"r-${id}-${page.replay}"`
  const headers = { ...BASE, 'cache-control': CACHE, etag, 'permissions-policy': PERMISSIONS, 'x-dns-prefetch-control': 'off' }
  if ((req.headers.get('if-none-match') || '').split(/,\s*/).includes(etag)) return new Response(null, { status: 304, headers })
  // each version may reach only the sites it used, and never one the page's owner did not confirm
  const sites = page.connect || []
  const replay = { ...r.replay, connects: Array.isArray(r.replay.connects) ? r.replay.connects.map(l => l.filter(o => sites.includes(o))) : r.replay.versions.map(() => sites) }
  const html = replayPage({ title: page.title, appLink: `/s/${id}`, makeLink: r.make_link || page.bar_link || '', replay })
  return new Response(html, { status: 200, headers: { ...headers, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': replayCsp(sites), 'x-frame-options': 'DENY', 'cross-origin-opener-policy': 'same-origin', ...ISOLATE } })
}

// the app's own address when it has an origin of its own, for the page with the bar to frame: https://<label>.<APP_DOMAIN>/<id>/
const appDomain = env => String(env.APP_DOMAIN || env.SITE_HOST || '').toLowerCase()

// An app on an origin of its own: https://<label>.<APP_DOMAIN>/<id>/ and its files at /<id>/a/<name>. The label is the page's own
// random value, not its id; the id is the path (the secret stays in the encrypted part of the address). Only into the page
// with the bar's frame, and nothing is said to a visitor who comes any other way: no redirect, no hint of what the page is.
async function appHost(req, env, url, dom) {
  const get = req.method === 'GET' || req.method === 'HEAD'
  const body = r => (req.method === 'HEAD' ? new Response(null, r) : r)
  if (!get) return text(405, 'Not allowed.', { allow: 'GET, HEAD' })
  const wrapper = `${url.protocol}//${String(env.SITE_HOST).toLowerCase()}`
  const label = url.host.toLowerCase().slice(0, -(dom.length + 1))
  if (url.pathname === '/robots.txt') return body(text(200, 'User-agent: *\nDisallow: /'))
  const m = /^\/([A-Za-z0-9_-]{22})\/$/.exec(url.pathname) || /^\/([A-Za-z0-9_-]{22})\/a\/([A-Za-z0-9][A-Za-z0-9._-]{0,79})$/.exec(url.pathname)
  if (!LABEL.test(label) || !m) return body(text(404, 'Not found.'))
  const [, id, name] = m
  const page = await readPage(env, id)
  if (!page || page.v < 2 || page.own !== label) return body(text(404, 'Not found.'))
  if (name) return body(await assetResponse(req, env, id, 'a', name, page.assets))
  if (!framed(req, `${wrapper}/`)) return body(text(404, 'Not found.'))
  const etag = `"o-${id}"`
  const common = { ...BASE, 'cache-control': CACHE, etag, 'permissions-policy': PERMISSIONS, vary: FRAME_VARY, 'x-dns-prefetch-control': 'off', ...ISOLATE }
  if ((req.headers.get('if-none-match') || '').split(/,\s*/).includes(etag)) return new Response(null, { status: 304, headers: common })
  return body(new Response(guarded(page.html), { status: 200, headers: { ...common, 'content-type': 'text/html; charset=utf-8',
    'content-security-policy': frameCsp(wrapper, { own: true, connect: page.connect }), 'cross-origin-resource-policy': 'cross-origin' } }))
}

export default {
  async fetch(req, env) {
    const url = new URL(req.url)
    const origin = url.origin
    const host = url.host.toLowerCase()
    // SITE_HOST: the host (with its port, if any) the page with the bar is served at. APP_DOMAIN: the domain whose subdomains
    // hold the apps (SITE_HOST when not set): one value, so the apps can move to a domain of their own without a change of code
    const site = String(env.SITE_HOST || '').toLowerCase()
    const dom = appDomain(env)
    if (site && host.endsWith(`.${dom}`)) return appHost(req, env, url, dom)
    const own = !!site && host === site   // an app of a page made for it has an origin of its own
    // (the apps' own domain, when it is not the page's, serves apps and nothing else)
    if (site && host === dom && dom !== site) return text(404, 'Not found.')
    const p = url.pathname
    const get = req.method === 'GET' || req.method === 'HEAD'
    const body = r => (req.method === 'HEAD' ? new Response(null, r) : r)

    if (p === '/api/pages' || p.startsWith('/api/pages/')) {
      if (!(await authorized(req, env))) return json(401, { error: 'unauthorized' })
      if (p === '/api/pages' && req.method === 'POST') return publish(req, env, origin)
      const r = /^\/api\/pages\/([^/]+)\/replay$/.exec(p)
      if (r && ID.test(r[1])) {
        if (req.method === 'PUT') return putReplay(req, env, origin, r[1])
        if (req.method === 'DELETE') { await dropReplay(env, r[1]); return noContent() }
        return json(405, { error: 'no such route' })
      }
      const a = /^\/api\/pages\/([^/]+)\/(replay\/)?assets\/([^/]+)$/.exec(p)
      if (a && ID.test(a[1]) && ASSET_NAME.test(a[3])) {
        if (req.method !== 'PUT') return json(405, { error: 'no such route' })
        const page = await readPage(env, a[1])
        if (!page) return json(404, { error: 'no such page' })
        return putAsset(req, env, a[1], a[2] ? 'r' : 'a', a[3], a[2] ? (await readReplay(env, a[1]))?.assets : page.assets)
      }
      const id = p.slice('/api/pages/'.length)
      if (req.method === 'DELETE' && ID.test(id)) { await dropPage(env, id); return noContent() }
      return json(p === '/api/pages' || ID.test(id) ? 405 : 404, { error: 'no such route' })
    }
    if (!get) return text(405, 'Not allowed.', { allow: 'GET, HEAD' })
    if (p === '/robots.txt') return body(text(200, 'User-agent: *\nDisallow: /'))

    // /s/<id> the page with the bar; /f/<id> (a page made before assets) or /f/<id>/ and /f/<id>/a/<name> an app with no origin
    // of its own; /r/<id> a replay and /r/<id>/a/<name> its files
    const m = /^\/([sfr])\/([A-Za-z0-9_-]{22})(\/|\/a\/([A-Za-z0-9][A-Za-z0-9._-]{0,79}))?$/.exec(p)
    if (!m) return body(text(404, 'Not found.'))
    const [, kind, id, tail, name] = m
    const page = await readPage(env, id)
    if (!page) return body(text(404, REMOVED))
    const v2 = page.v >= 2
    if (kind === 'r') {
      if (name) { const r = await readReplay(env, id); return r ? body(await assetResponse(req, env, id, 'r', name, r.assets)) : body(text(404, 'Not found.')) }
      if (tail) return body(text(404, 'Not found.'))
      return body(await replayResponse(req, env, origin, id, page))
    }
    if (kind === 's' && tail) return body(text(404, 'Not found.'))
    if (kind === 'f') {
      // an app with an origin of its own is not served here at all
      if (v2 && own && page.own) return body(text(404, 'Not found.'))
      if (v2 ? tail === undefined : !!tail) return body(text(404, 'Not found.'))
      if (name) return body(await assetResponse(req, env, id, 'a', name, page.assets))
      // Where an app has no origin of its own it is on this one (sandboxed to an opaque origin), only inside its frame on the page
      // with the bar: opened on its own, a document can navigate itself. So it is served only to a frame (Sec-Fetch-Dest:
      // iframe), or, from a browser that does not send that header, to a request whose Referer is its own page (the frame asks
      // with referrerpolicy="same-origin"). Anything else is sent to the page with the bar.
      if (!framed(req, `${origin}/s/${id}`)) return new Response(null, { status: 302, headers: { ...BASE, location: `/s/${id}`, 'cache-control': 'no-store', vary: FRAME_VARY } })
    }
    // (a page with a replay shows the link to it: its copy changes when a replay is added or removed)
    const etag = kind === 's' && page.replay ? `"s-${id}-${page.replay}"` : `"${kind}-${id}"`
    const common = { ...BASE, 'cache-control': CACHE, etag, 'permissions-policy': PERMISSIONS, ...(v2 ? ISOLATE : {}), ...(kind === 'f' ? { vary: FRAME_VARY, 'x-dns-prefetch-control': 'off' } : {}) }
    if ((req.headers.get('if-none-match') || '').split(/,\s*/).includes(etag)) return new Response(null, { status: 304, headers: common })
    if (kind === 's') {
      const ownApp = v2 && own && page.own
      const frame = ownApp ? { src: `${url.protocol}//${page.own}.${dom}/${id}/`, own: true } : { src: v2 ? `${origin}/f/${id}/` : `${origin}/f/${id}`, own: false, legacy: !v2 }
      const shown = page.report_link ? page : { ...page, report_link: link(env.REPORT_LINK, true) }   // (a page made before the Report link was required takes the Worker's)
      return body(new Response(wrapper(id, shown, frame, `${origin}/s/${id}`), { status: 200, headers: { ...common, 'content-type': 'text/html; charset=utf-8',
        'content-security-policy': wrapperCsp(frame.src), 'x-frame-options': 'DENY', 'cross-origin-opener-policy': 'same-origin' } }))
    }
    return body(new Response(guarded(page.html), { status: 200, headers: { ...common, 'content-type': 'text/html; charset=utf-8',
      'content-security-policy': frameCsp(origin, { own: false, connect: page.connect, legacy: !v2 }), 'cross-origin-resource-policy': 'same-origin' } }))
  },
}
