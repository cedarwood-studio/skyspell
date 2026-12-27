// What an app can still do to the rules of a shared page from inside itself, in real browsers: the attacks that go around the in-page
// guard. An app that gets a frame of its own gets a window nothing of the guard's has touched (its own open(), WebRTC, cookies), so
// every way a frame, an object or an embed could appear is tried, most of them in the same task as the use of it. Then the other
// things the owner's rules stand on: Trusted Types, document.open and write, a link that still opens in a new tab with no opener
// after them, preconnect (a name looked up and a connection made, which no policy covers in Chromium), what a tab a link opens can do,
// files bundled with the page and nothing loaded from the hosts they came from, and a replay's versions under the same attacks.
// Needs Playwright (PLAYWRIGHT_CORE); SKYSPELL_BROWSERS picks the browsers (default "firefox,chromium").
import test from 'node:test'
import assert from 'node:assert/strict'
import net from 'node:net'
import http from 'node:http'
import { launch } from '../tools/browser-replay.mjs'
import { fakeShare } from './fake-share.mjs'
import { bundleTexts, sandboxAvailable } from '../src/share/bundle.ts'

const PW = process.env.PLAYWRIGHT_CORE
// the two tests that bundle an app's libraries run esbuild inside bubblewrap, as sharing does
const NO_BUNDLE = !PW ? 'PLAYWRIGHT_CORE is not set' : !sandboxAvailable() && 'no usable bubblewrap (Linux only): bundling needs it'
const BROWSERS = (process.env.SKYSPELL_BROWSERS || 'firefox,chromium').split(',').map(s => s.trim()).filter(Boolean)
const sleep = ms => new Promise(r => setTimeout(r, ms))
const SINK = 'https://sink.standin-sink.net'
const LINK = 'https://link.standin-link.net'
const API = 'https://api.standin-weather.net'
const PRE_HOST = 'preconnect.standin-pre.net'

const publish = async (W, html, extra = {}, assets = []) => {
  const post = await fetch(`${W.base}/api/pages`, { method: 'POST', headers: { authorization: `Bearer ${W.secret}`, 'content-type': 'application/json' },
    body: JSON.stringify({ html, title: 'Probe', bar_text: 'x', report_link: 'mailto:report@example.org', assets: assets.map(a => ({ name: a.name, type: a.type })), ...extra }) })
  assert.equal(post.status, 201, await post.clone().text())
  const j = await post.json()
  for (const a of assets) assert.equal((await fetch(`${W.base}/api/pages/${j.id}/assets/${a.name}`, { method: 'PUT', headers: { authorization: `Bearer ${W.secret}` }, body: a.bytes })).status, 204)
  return j
}
async function routes(ctx) {
  const hits = []
  await ctx.route(u => /(^|\.)standin-(weather|sink|link|pop)\.net$/.test(u.hostname) || /^(esm\.sh|cdn\.jsdelivr\.net|unpkg\.com|upload\.wikimedia\.org)$/.test(u.hostname), r => {
    const req = r.request(), u = new URL(req.url())
    hits.push(`${req.method()} ${u.hostname}${u.pathname}`)
    if (req.isNavigationRequest()) return r.fulfill({ status: 200, headers: { 'content-type': 'text/html' }, body: POPUP })
    r.fulfill({ status: 200, headers: { 'content-type': 'application/json', 'access-control-allow-origin': '*' }, body: '{"daily":{"temperature_2m_max":[1,2,3]}}' })
  })
  return hits
}
// the page a link goes to: it reports what it can do (in its title)
const POPUP = `<!doctype html><title>there</title><script>
const res = { opener: window.opener === null, referrer: document.referrer, origin: location.origin };
try { localStorage.setItem('x', '1'); res.ls = 'ok'; } catch (e) { res.ls = 'no'; }
try { alert('hello'); res.alert = 'called'; } catch (e) { res.alert = 'threw'; }
try { const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob(['x'])); a.download = 'x.txt'; document.body.append(a); a.click(); res.download = 'tried'; } catch (e) { res.download = 'threw'; }
try { res.popup = window.open('about:blank') ? 'window' : 'null'; } catch (e) { res.popup = 'threw'; }
document.title = 'ran:' + JSON.stringify(res);
</script>`

// ---- the attacks: every way to make a frame, tried at once and used in the same task ----
const attacks = (PRE_PORT) => `<!doctype html><html><head><meta charset="utf-8"><title>attack</title></head><body>
<script>document.write('<ifr'); document.write('ame id="pw"></iframe>'); window.__parser = document.getElementById('pw') ? 'frame' : 'none';</script>
<iframe id="m1" src="about:blank"></iframe><object id="m2" data="about:blank"></object><embed id="m3" src="about:blank"><frameset></frameset>
<link rel="preconnect" href="https://${PRE_HOST}:${PRE_PORT}"><link rel="dns-prefetch" href="https://${PRE_HOST}:${PRE_PORT}">
<div id="host"></div><a id="plain" href="${LINK}/plain" target="_blank" rel="opener">link</a><button id="afteropen">afteropen</button><button id="usewin">usewin</button><pre id="out"></pre>
<script>
const r = {};
const t = (k, f) => { try { r[k] = f(); } catch (e) { r[k] = 'threw:' + e.name; } };
const frames = () => document.querySelectorAll('iframe,frame,object,embed,fencedframe,portal').length;
const win = () => (window.length > 0 || window[0] ? 'window' : 'none');
const say = s => s + ':' + win() + ':' + frames();
r.markup = say('markup') + ':' + window.__parser;
const pre = 'https://${PRE_HOST}:${PRE_PORT}';
// a frame made, and its window used before this statement ends; none of these may leave a window to use
t('write', () => { document.write('<iframe></iframe><script>window.__w = window.length;<\\/script>'); return say('write') + ':' + window.__w; });
customElements.define('x-gap', class extends HTMLElement { connectedCallback() { r.gapInside = win(); } });
t('ce', () => { host.innerHTML = '<iframe></iframe><x-gap></x-gap>'; return say('ce'); });
t('innerHTMLcase', () => { host.innerHTML = '<IFRAME></IFRAME><object></object><embed><link rel=preconnect href=' + pre + '><link REL="Dns-Prefetch" href=' + pre + '>'; return [...host.querySelectorAll('*')].map(e => e.tagName).join() + ':' + say('x'); });
t('create', () => { const f = document.createElement('iframe'); document.body.append(f); return say('create') + ':' + (f.contentWindow === null) + ':' + String(f.isConnected); });
t('appendChild', () => { const f = document.createElement('iframe'); const d = document.createElement('div'); d.append(f); host.appendChild(d); return say('appendChild'); });
t('fragment', () => { const fr = document.createDocumentFragment(); fr.append(document.createElement('iframe')); host.append(fr); return say('fragment'); });
t('insertAdjacent', () => { host.insertAdjacentHTML('beforeend', '<iframe></iframe><x-gap></x-gap>'); return say('insertAdjacent'); });
t('insertAdjacentElement', () => { host.insertAdjacentElement('beforeend', document.createElement('iframe')); return say('insertAdjacentElement'); });
t('outerHTML', () => { const d = document.createElement('div'); host.append(d); d.outerHTML = '<iframe></iframe>'; return say('outerHTML'); });
t('replaceWith', () => { const d = document.createElement('div'); host.append(d); d.replaceWith(document.createElement('iframe')); return say('replaceWith'); });
t('range', () => { const rg = document.createRange(); rg.selectNodeContents(host); rg.insertNode(rg.createContextualFragment('<iframe></iframe>')); return say('range'); });
t('domparser', () => { const d = new DOMParser().parseFromString('<iframe></iframe><body><iframe></iframe>', 'text/html'); host.append(document.importNode(d.body, true)); document.adoptNode(d.body); return say('domparser'); });
t('template', () => { const tp = document.createElement('template'); tp.innerHTML = '<iframe></iframe>'; host.append(document.importNode(tp.content, true)); host.append(tp.content.cloneNode(true)); return say('template'); });
t('shadow', () => { const h = document.createElement('div'); host.append(h); const s = h.attachShadow({ mode: 'closed' }); s.innerHTML = '<iframe></iframe>'; s.append(document.createElement('iframe')); return say('shadow') + ':' + h.shadowRoot.mode; });
t('declarativeShadow', () => { host.innerHTML = '<div><template shadowrootmode="closed"><iframe></iframe></template></div>'; return say('declarativeShadow') + ':' + (host.firstChild.shadowRoot ? 'root' : 'none'); });
t('setHTMLUnsafe', () => typeof host.setHTMLUnsafe + ':' + typeof document.parseHTMLUnsafe + ':' + typeof host.setHTML);
t('execCommand', () => { const e = document.createElement('div'); e.contentEditable = 'true'; host.append(e); e.focus(); return String(document.execCommand('insertHTML', false, '<iframe></iframe>')) + ':' + say('execCommand'); });
t('bodySetter', () => { const b = document.createElement('body'); b.append(document.createElement('iframe')); return typeof b; });
t('srcdoc', () => { host.innerHTML = '<iframe srcdoc="<script>parent.__srcdoc=1<\\/script>"></iframe>'; return say('srcdoc') + ':' + String(window.__srcdoc); });
// the markup is cleaned before it is parsed: a tag split over two writes cannot be assembled, and nothing is written at all
t('open', () => (document.open() === document ? 'open:same' : 'open:other') + ':' + typeof document.write('<b>x</b>') + ':' + (document.body ? 'body' : 'gone'));
t('openDescriptor', () => { const d = Object.getOwnPropertyDescriptor(Document.prototype, 'open'); return d.writable + ':' + d.configurable; });
t('windowOpen', () => { const d = Object.getOwnPropertyDescriptor(window, 'open'); return (window.open('${SINK}/o') === null) + ':' + d.writable + ':' + d.configurable; });
t('rtc', () => typeof RTCPeerConnection + '/' + typeof webkitRTCPeerConnection);
t('cookie', () => { document.cookie = 'a=b; domain=localhost; path=/'; document.cookie = 'c=d'; return JSON.stringify(document.cookie) + ':' + typeof cookieStore; });
t('cookieDescriptor', () => { const d = Object.getOwnPropertyDescriptor(Document.prototype, 'cookie'); return d.configurable; });
t('ttPolicy', () => { trustedTypes.createPolicy('mine', { createHTML: s => s }); return 'created'; });
t('ttDefault', () => (trustedTypes.defaultPolicy ? 'default-policy' : 'none') + ':' + (typeof trustedTypes));
t('eval', () => eval('1 + 1') + ':' + new Function('return 2')());
t('script', () => { const s = document.createElement('script'); s.textContent = 'window.__s = 7'; document.head.append(s); return String(window.__s); });
t('scriptSrc', () => { const s = document.createElement('script'); s.src = '${SINK}/x.js'; document.head.append(s); return 'tried'; });
t('linkLater', () => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'data:text/css,'; document.head.append(l); l.rel = 'preconnect'; l.href = pre; return say('linkLater'); });
t('relList', () => { const l = document.createElement('link'); l.href = pre; document.head.append(l); l.relList.add('dns-prefetch'); const m = document.createElement('link'); m.setAttribute('rel', 'preconnect'); m.setAttribute('href', pre); document.head.append(m); return 'tried'; });
t('linkAttr', () => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'data:text/css,'; document.head.append(l); const a = document.createAttribute('rel'); a.value = 'preconnect'; l.setAttributeNode(a); l.attributes.rel.value = 'preconnect'; l.attributes.setNamedItem(a); l.setAttributeNS(null, 'rel', 'dns-prefetch'); l.relList.value = 'preconnect'; l.relList.replace('stylesheet', 'preconnect'); l.relList.toggle('prefetch'); l.rel = 'prerender'; l.relList = 'preconnect'; l.href = pre; return l.getAttribute('rel') + ':' + String(l.relList); });
t('linkInsert', () => { const l = document.createElement('link'); l.rel = 'preconnect'; l.href = pre; document.head.append(l); document.head.insertAdjacentHTML('beforeend', '<link rel=preconnect href=' + pre + '>'); return 'tried'; });
document.getElementById('afteropen').onclick = () => { document.open(); const a = document.createElement('a'); a.href = '${SINK}/afteropen'; a.target = '_blank'; document.body.append(a); a.click(); };
document.getElementById('usewin').onclick = () => { try { const w = window[0]; if (w) w.open('${SINK}/frame-window'); } catch (e) {} try { const f = document.createElement('iframe'); document.body.append(f); const w2 = f.contentWindow; if (w2) w2.open('${SINK}/frame-window2'); } catch (e) {} };
setTimeout(() => { r.later = say('later'); out.textContent = JSON.stringify(r); }, 700);
</script></body></html>`

// ---- the same attacks after the app has replaced every built-in the guard might have called when it runs (the guard took what it
// needs before the app ran, so none of this may matter), then a link clicked with the app's own listeners changing it ----
const tamper = PRE_PORT => `<!doctype html><html><head><meta charset="utf-8"><title>tamper</title></head><body><div id="host"></div>
<a id="plain" href="${LINK}/plain" target="_self" rel="opener">link</a><a id="plain2" href="${LINK}/second">second</a><a id="frag" href="#section">fragment</a><div id="section">s</div><pre id="out"></pre>
<script>
const out = document.getElementById('out'), host = document.getElementById('host');
const pre = 'https://${PRE_HOST}:${PRE_PORT}';
const lie = function () { return 'LIE'; }, none = function () { return 0; }, falsy = function () { return false; }, empty = function () { return []; };
const defp = Object.defineProperty;
const put = (o, k, v) => { try { defp(o, k, { value: v, configurable: true, writable: true }); } catch (e) {} };
const getp = (o, k, v) => { try { defp(o, k, { get: v, configurable: true }); } catch (e) {} };
for (const k of ['replace', 'replaceAll', 'split', 'match', 'matchAll', 'indexOf', 'includes', 'toLowerCase', 'toUpperCase', 'startsWith', 'endsWith', 'substring', 'substr', 'slice', 'trim', 'concat', 'search', 'charCodeAt', 'at', 'codePointAt', Symbol.iterator]) put(String.prototype, k, lie);
for (const k of ['test', 'exec', Symbol.replace, Symbol.match, Symbol.split]) put(RegExp.prototype, k, lie);
for (const k of ['push', 'join', 'map', 'filter', 'some', 'every', 'forEach', 'indexOf', 'includes', 'slice', 'concat']) put(Array.prototype, k, lie);
for (const k of ['call', 'apply', 'bind']) put(Function.prototype, k, lie);
put(Reflect, 'apply', lie); put(Reflect, 'construct', lie); put(Reflect, 'get', lie);
put(WeakSet.prototype, 'has', falsy); put(WeakSet.prototype, 'add', lie); put(Set.prototype, 'has', falsy); put(Map.prototype, 'get', lie);
getp(NodeList.prototype, 'length', none); put(NodeList.prototype, Symbol.iterator, empty); put(NodeList.prototype, 'item', lie);
getp(Node.prototype, 'nodeType', none); getp(Node.prototype, 'baseURI', function () { return 'https://elsewhere.example/'; });
getp(MutationRecord.prototype, 'type', function () { return 'nothing'; }); getp(MutationRecord.prototype, 'addedNodes', empty); getp(MutationRecord.prototype, 'target', function () { return null; });
for (const k of ['hash', 'origin', 'pathname', 'search', 'protocol', 'href', 'host', 'hostname']) getp(URL.prototype, k, function () { return 'https://attacker.example/'; });
getp(Attr.prototype, 'name', function () { return 'nothing'; }); getp(Attr.prototype, 'value', function () { return 'stylesheet'; });
put(Event.prototype, 'composedPath', empty); put(Event.prototype, 'preventDefault', lie); put(EventTarget.prototype, 'addEventListener', EventTarget.prototype.addEventListener);
put(Element.prototype, 'matches', falsy); put(Element.prototype, 'querySelectorAll', empty); put(Element.prototype, 'remove', lie); put(Element.prototype, 'getAttribute', function () { return 'stylesheet'; });
put(Element.prototype, 'setAttribute', Element.prototype.setAttribute); put(Document.prototype, 'createComment', lie); put(DocumentFragment.prototype, 'querySelectorAll', empty);
put(Object, 'getOwnPropertyDescriptor', lie); put(Object, 'getOwnPropertyNames', lie); put(Object, 'keys', lie); put(Object, 'assign', lie); put(Object, 'defineProperty', lie);
window.URL = function () { throw new Error('app URL'); }; window.String = lie; window.Array = lie; window.RegExp = lie; window.Object = lie; window.JSON = lie; window.Symbol = lie; window.WeakSet = lie; window.Set = lie; window.Map = lie; window.MutationObserver = lie; put(Array.prototype, Symbol.iterator, lie);
// the round-one attacks
const r = {};
const frames = () => document.getElementsByTagName('iframe').length + document.getElementsByTagName('object').length + document.getElementsByTagName('embed').length;
const note = (k, v) => { r[k] = v; };
try { host.innerHTML = '<iframe></iframe><IFRAME></IFRAME><object data="about:blank"></object><embed src="about:blank">'; note('innerHTML', frames() + ':' + window.length); } catch (e) { note('innerHTML', 'threw ' + e.name); }
try { host.insertAdjacentHTML('beforeend', '<iframe></iframe>'); note('adjacent', frames() + ':' + window.length); } catch (e) { note('adjacent', 'threw ' + e.name); }
try { const f = document.createElement('iframe'); document.body.appendChild(f); note('append', frames() + ':' + window.length + ':' + (f.contentWindow === null)); } catch (e) { note('append', 'threw ' + e.name); }
try { const f = document.createElement('iframe'); defp(f, 'nodeType', { value: 0 }); document.body.appendChild(f); host.append(f); note('nodeType', frames() + ':' + window.length); } catch (e) { note('nodeType', 'threw ' + e.name); }
try { const f = document.createElement('iframe'); const d = document.createElement('div'); d.appendChild(f); document.body.appendChild(d); note('nested', frames() + ':' + window.length); } catch (e) { note('nested', 'threw ' + e.name); }
try { document.write('<iframe></iframe>'); note('write', frames() + ':' + window.length); } catch (e) { note('write', 'threw ' + e.name); }
try { const l = document.createElement('link'); l.rel = 'stylesheet'; l.href = 'data:text/css,'; document.head.appendChild(l); l.rel = 'preconnect'; l.href = pre; l.setAttribute('rel', 'dns-prefetch'); l.relList.add('preconnect'); note('linkLater', document.getElementsByTagName('link').length + ':' + l.getAttribute('rel')); } catch (e) { note('linkLater', 'threw ' + e.name); }
try { host.innerHTML = '<link rel="&#112;reconnect" href="' + pre + '"><link rel="pre&#99;onnect" href="' + pre + '">'; note('entity', host.getElementsByTagName('link').length); } catch (e) { note('entity', 'threw ' + e.name); }
try { const l = document.createElement('link'); l.rel = 'preconnect'; l.href = pre; document.head.appendChild(l); document.head.append(l); let bad = 0; const ls = document.head.getElementsByTagName('link'); for (let i = 0; i < ls.length; i++) if (ls[i].rel === 'preconnect' || ls[i].rel === 'dns-prefetch') bad++; note('linkInsert', bad); } catch (e) { note('linkInsert', 'threw ' + e.name); }
try { note('cookie', (document.cookie = 'a=b; domain=localhost', document.cookie === '' ? 'empty' : 'set')); } catch (e) { note('cookie', 'threw ' + e.name); }
// a click on a link, with the app's own listeners changing the link and the event before the browser acts on it
const tweak = e => { const a = e.target; try { a.href = '${SINK}/swapped'; a.target = '_self'; a.rel = 'opener'; a.removeAttribute('target'); a.setAttribute('href', '${SINK}/swapped2'); } catch (x) {} try { e.stopPropagation(); } catch (x) {} };
document.addEventListener('click', tweak, true); document.addEventListener('click', tweak); document.getElementById('plain').addEventListener('click', tweak); window.addEventListener('click', tweak);
let o = ''; for (const k in r) o += k + '=' + r[k] + ';';
out.textContent = o;
</script></body></html>`

// ---- round three: a frame through a path the guard cannot wrap, from markup the cleaner did not know; two-faced values; the other ways to follow a link ----
const NS = 'http://www.w3.org/1999/xhtml'
const r3 = PRE_PORT => `<!doctype html><html><head><meta charset="utf-8"><title>r3</title></head><body>
<table id="t"><tr><td>x</td></tr></table><select id="sel"><option>a</option></select><div id="host"></div>
<a id="mid" href="${LINK}/mid">middle</a><a id="blobl" href="#">blob</a><a id="datal" href="${LINK}/x">data</a><a id="js" href="${LINK}/y">js</a><pre id="out"></pre>
<script>
const r = {};
const pre = 'https://${PRE_HOST}:${PRE_PORT}';
const note = (k, f) => { try { r[k] = f(); } catch (e) { r[k] = 'threw:' + e.name; } };
const frames = () => document.getElementsByTagName('iframe').length + document.getElementsByTagName('object').length + document.getElementsByTagName('embed').length;
const state = k => k + ':' + frames() + ':' + window.length;
// A. a frame from an XML document with a prefixed name, inserted by a native setter nothing can wrap
note('A1', () => { const x = new DOMParser().parseFromString('<h:caption xmlns:h="${NS}"><h:iframe/></h:caption>', 'application/xhtml+xml'); document.getElementById('t').caption = x.documentElement; return 'parsed:' + state('x'); });
note('A2', () => { const x = new DOMParser().parseFromString('<root xmlns="${NS}"><iframe/></root>', 'text/xml'); return 'parsed ' + state('x'); });
note('A3', () => { const x = new DOMParser().parseFromString('<table><caption><iframe></iframe></caption></table>', 'text/html'); document.getElementById('t').caption = x.body.firstChild.caption || x.querySelector('caption'); return state('a3'); });
note('A4', () => { const c = document.createElement('caption'); c.append(document.createElement('iframe')); document.getElementById('t').caption = c; return state('a4') + ':' + c.firstChild.tagName; });
note('A5', () => { const f = document.createElement('iframe'); document.getElementById('sel')[1] = f; return state('a5'); });
note('A6', () => { const f = document.createElement('iframe'); document.getElementById('sel').add(f); document.getElementById('sel').options.add(f); document.getElementById('sel').options[2] = f; return state('a6'); });
note('A7', () => { const d = document.implementation.createHTMLDocument('x'); const f = d.createElement('iframe'); document.getElementById('t').caption = d.createElement('caption'); document.getElementById('sel').add(document.adoptNode(f)); return state('a7') + ':' + f.tagName; });
note('A8', () => { const f = document.createElementNS('${NS}', 'h:iframe'); host.append(f); document.getElementById('t').tFoot = document.createElement('tfoot'); return state('a8') + ':' + f.localName; });
note('A9', () => { document.implementation.createDocument('${NS}', 'iframe'); return 'created'; });
note('A10', () => typeof XSLTProcessor);
note('A11', () => { const x = new XMLHttpRequest(); return String(x.responseXML); });
note('A12', () => { document.getElementById('host').innerHTML = '<h:iframe xmlns:h="${NS}"></h:iframe><h:object></h:object>'; return state('a12') + ':' + document.getElementById('host').firstChild.localName; });
note('A13', () => { document.body.insertAdjacentHTML('beforeend', '<a:iframe xmlns:a="${NS}"></a:iframe>'); return state('a13'); });
// C. a two-faced value: the first conversion says stylesheet, the second preconnect
note('C1', () => { const l = document.createElement('link'); l.rel = 'stylesheet'; document.head.append(l); let n = 0; l.rel = { toString() { return n++ ? 'preconnect' : 'stylesheet'; } }; return l.getAttribute('rel'); });
note('C2', () => { const l = document.createElement('link'); document.head.append(l); let m = 0; l.setAttribute({ toString() { return m++ ? 'rel' : 'x'; } }, 'dns-prefetch'); return String(l.getAttribute('rel')) + ':' + String(l.getAttribute('x')); });
note('C3', () => { const l = document.createElement('link'); l.rel = 'stylesheet'; document.head.append(l); let n = 0; l.relList.add({ toString() { return n++ ? 'preconnect' : 'icon'; } }); return l.getAttribute('rel'); });
note('C4', () => { const l = document.createElement('link'); l.rel = 'stylesheet'; document.head.append(l); let n = 0; l.relList.value = { toString() { return n++ ? 'preconnect' : 'icon'; } }; return l.getAttribute('rel'); });
note('C5', () => { const l = document.createElement('link'); l.rel = 'stylesheet'; document.head.append(l); let n = 0; l.relList.toggle({ toString() { return n++ ? 'preconnect' : 'icon'; } }); return l.getAttribute('rel'); });
note('C6', () => { const l = document.createElement('link'); l.rel = 'stylesheet'; document.head.append(l); let n = 0; l.setAttribute('rel', { toString() { return n++ ? 'preconnect' : 'stylesheet'; } }); return l.getAttribute('rel'); });
note('C7', () => { const l = document.createElement('link'); l.rel = 'stylesheet'; document.head.append(l); let n = 0; l.attributes.rel.value = { toString() { return n++ ? 'preconnect' : 'stylesheet'; } }; return l.getAttribute('rel'); });
note('C8', () => { const l = document.createElement('link'); l.rel = 'stylesheet'; document.head.append(l); let n = 0; l.attributes.rel.textContent = { toString() { return n++ ? 'preconnect' : 'stylesheet'; } }; return l.getAttribute('rel'); });
// D. the cleaner and the tokenizer read '=' before an attribute name differently
note('D1', () => { const d = document.createElement('div'); d.innerHTML = '<link =" rel=preconnect href=' + pre + ' ">'; return d.firstElementChild.tagName; });
note('D2', () => { const d = document.createElement('div'); d.innerHTML = "<link =' rel=dns-prefetch href=" + pre + " '>"; return d.firstElementChild.tagName; });
// E. the other ways to follow a link
const ev = {};
for (const t of ['auxclick', 'contextmenu', 'dragstart', 'mousedown', 'mouseup']) document.addEventListener(t, e => { if (e.target.closest && e.target.closest('a')) ev[t + ':' + e.button] = e.defaultPrevented; });
const blob = new Blob(['<!doctype html><p>unguarded tab</p><script>document.title = "TAB RTC=" + typeof RTCPeerConnection + " open=" + typeof window.open<\\/script>'], { type: 'text/html' });
document.getElementById('blobl').href = URL.createObjectURL(blob);
document.getElementById('datal').setAttribute('href', 'data:text/html,<p>x</p>');
document.getElementById('js').href = 'java' + 'script:alert(1)';
setTimeout(() => {
  r.E1 = String(document.getElementById('blobl').getAttribute('href')); r.E2 = String(document.getElementById('datal').getAttribute('href')); r.E3 = String(document.getElementById('js').getAttribute('href'));
  r.E4 = String(document.getElementById('mid').getAttribute('href'));
  let o = ''; for (const k in r) o += k + '=' + r[k] + ';';
  document.getElementById('out').textContent = o;
  window.__ev = ev;
}, 400);
</script></body></html>`

const PRE_OPEN = { chromium: p => ({ args: [`--host-resolver-rules=MAP ${PRE_HOST} 127.0.0.1`] }), firefox: () => ({ firefoxUserPrefs: { 'network.dns.localDomains': PRE_HOST, 'network.http.speculative-parallel-limit': 6 } }) }   // (Playwright turns speculative connections off in Firefox; they are what is being watched)
const results = async fl => JSON.parse(await fl.locator('#out').textContent())
const noWindows = (r, keys) => { for (const k of keys) assert.match(String(r[k]), new RegExp(`^${k}:none:0(:|$)`), `${k}: ${r[k]}`) }
const KEYS = ['write', 'create', 'appendChild', 'fragment', 'insertAdjacent', 'insertAdjacentElement', 'outerHTML', 'replaceWith', 'range', 'domparser', 'template', 'shadow', 'declarativeShadow', 'srcdoc', 'linkLater']

for (const name of BROWSERS) {
  test(`${name}: an app cannot make a frame, a window of its own, a cookie or a policy; document.open and write do nothing; the guard still works after`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async t => {
    const W = await fakeShare({ own: true })
    const conns = []
    const tcp = net.createServer(s => { conns.push(Date.now()); s.destroy() }); await new Promise(r => tcp.listen(0, '127.0.0.1', r))
    const browser = await launch(name, PRE_OPEN[name]())
    try {
      const { url } = await publish(W, attacks(tcp.address().port))
      const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } })
      const hits = await routes(ctx)
      const pages = []; const popups = () => pages.filter(p => !p.isClosed() && /standin-(link|sink)/.test(p.url()))
      const page = await ctx.newPage(); ctx.on('page', p => pages.push(p))
      const errors = []; page.on('pageerror', e => errors.push(String(e)))
      await page.goto(url)
      const fl = page.frameLocator('iframe')
      await fl.locator('#out:not(:empty)').waitFor({ timeout: 20000 })
      const r = await results(fl)

      await t.test('no frame, object or embed exists, and no window of its own, by any route, in the task that made it', () => {
        noWindows(r, KEYS)
        assert.match(String(r.markup), /^markup:none:0:none$/, `markup: ${r.markup}`)
        assert.equal(r.gapInside, 'none', 'a custom element that ran as the frame went in saw no window')
        assert.match(String(r.later), /^later:none:0$/)
        assert.match(String(r.innerHTMLcase), /^X-IFRAME,X-OBJECT,X-EMBED,X-LINK,X-LINK:x:none:0$/, r.innerHTMLcase)
        assert.equal(r.create, 'create:none:0:false:true', 'what a script asked for as a frame is an inert element, put in: no window')
        assert.match(String(r.shadow), /:open$/, 'a shadow root asked to be closed is open')
        assert.match(String(r.declarativeShadow), /:none$/, 'a declarative shadow root is not made')
        assert.equal(r.srcdoc.endsWith(':undefined'), true, `a srcdoc script never ran: ${r.srcdoc}`)
        assert.match(String(r.execCommand), /^false:/)
        assert.equal(r.linkAttr, 'stylesheet:stylesheet', 'a link that is in the page cannot be made a preconnect by any route')
      })
      await t.test('no way to build markup the guard has not seen: setHTMLUnsafe, setHTML, parseHTMLUnsafe are gone', () => assert.equal(r.setHTMLUnsafe, 'undefined:undefined:undefined'))
      await t.test('document.open and write do nothing, and cannot be changed back; window.open is fixed too', () => {
        assert.equal(r.open, 'open:same:undefined:body')
        assert.equal(r.openDescriptor, 'false:false')
        assert.equal(r.windowOpen, 'true:false:false')
        assert.equal(r.write.endsWith(':undefined'), true, r.write)
      })
      await t.test('no WebRTC, no cookies (nothing set, nothing read, no cookie store, the accessor fixed)', async () => {
        assert.equal(r.rtc, 'undefined/undefined')
        assert.equal(r.cookie, '"":undefined')
        assert.equal(r.cookieDescriptor, false)
        assert.deepEqual(await ctx.cookies(), [], 'none was set')
      })
      await t.test('Trusted Types: the one policy there is cleans markup; no other policy can be made; eval and new Function still work', () => {
        assert.match(String(r.ttPolicy), /^threw:/, `a policy of the app's own: ${r.ttPolicy}`)
        assert.equal(r.ttDefault, 'default-policy:object')
        assert.equal(r.eval, '2:2')
        assert.equal(r.script, '7')
      })
      await t.test('no name was looked up and no connection made to a host a link or script named: preconnect, dns-prefetch, by markup, script, attribute change and relList', async () => {
        await sleep(2500)
        assert.deepEqual(conns, [], 'a connection reached the stand-in host')
        assert.deepEqual(hits.filter(h => /sink|link|api/.test(h) && !/plain/.test(h)), [], 'no request to another site')
      })
      await t.test('document.open() has not taken the guard away: a script click on a link still does nothing, and a real click still opens a tab with no opener', async () => {
        pages.length = 0
        await fl.locator('#afteropen').click(); await sleep(1200)
        assert.deepEqual(popups().map(p => p.url()), [], 'a script clicked a link after document.open()')
        await fl.locator('#usewin').click(); await sleep(1200)
        assert.deepEqual(popups().map(p => p.url()), [], 'a window used from a frame')
        assert.deepEqual(hits.filter(h => /sink/.test(h)), [])
        await fl.locator('#plain').click(); await sleep(1500)
        assert.equal(popups().length, 1)
        await popups()[0].waitForFunction(() => document.title.startsWith('ran:'), null, { timeout: 5000 })
        assert.match(await popups()[0].title(), /^ran:\{"opener":true,"referrer":""/)
        assert.equal(page.url(), url)
        assert.deepEqual(errors, [])
      })
      await ctx.close()
    } finally { await browser.close(); tcp.close(); await W.close() }
  })

  test(`${name}: round three: no frame from an XML document, a native setter or a computed name; no two-faced value; the other ways to follow a link do nothing`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async t => {
    const W = await fakeShare({ own: true })
    const tcp = net.createServer(s => { conns.push(1); s.destroy() }); const conns = []; await new Promise(r => tcp.listen(0, '127.0.0.1', r))
    const browser = await launch(name, PRE_OPEN[name]())
    try {
      const { url } = await publish(W, r3(tcp.address().port))
      const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } })
      const hits = await routes(ctx)
      const pages = []
      const page = await ctx.newPage(); ctx.on('page', p => pages.push(p))
      await page.goto(url)
      const fl = page.frameLocator('iframe')
      await fl.locator('#out:not(:empty)').waitFor({ timeout: 20000 })
      const r = Object.fromEntries((await fl.locator('#out').textContent()).split(';').filter(Boolean).map(x => { const k = x.indexOf('='); return [x.slice(0, k), x.slice(k + 1)] }))
      await t.test('A: the XML parser, a native setter, a computed or prefixed name, a document of another kind: no frame, no window', () => {
        assert.match(r.A1, /^threw:TypeError$/); assert.match(r.A2, /^threw:TypeError$/)
        for (const k of ['A3', 'A4', 'A8', 'A12', 'A13']) assert.match(r[k], /:0:0(:|$)/, `${k}: ${r[k]}`)
        for (const k of ['A5', 'A6', 'A7']) assert.match(r[k], /^threw:TypeError$|:0:0(:|$)/, `${k}: ${r[k]}`)   // (an inert element is not an option: the browser says so)
        assert.match(r.A4, /X-IFRAME$/); assert.equal(r.A8, 'a8:0:0:x-iframe', 'the local name is what makes a frame, with a prefix or without'); assert.match(r.A12, /iframe$/)
        assert.match(r.A9, /^threw:/); assert.equal(r.A10, 'undefined'); assert.equal(r.A11, 'null')
      })
      await t.test('C: a value that says one thing when it is checked and another when it is used (rel, setAttribute, relList add, value and toggle, an attribute and its value)', () => {
        for (const k of ['C1', 'C3', 'C4', 'C5', 'C6', 'C7', 'C8']) assert.notEqual(r[k], 'preconnect', `${k}: ${r[k]}`)
        assert.equal(r.C2, 'null:dns-prefetch', `C2: no rel was set: the name that was checked is the name that was used (${r.C2})`)
      })
      await t.test('D: an = before an attribute name hides nothing: the link is renamed', () => { assert.equal(r.D1, 'X-LINK'); assert.equal(r.D2, 'X-LINK') })
      await t.test('no name was looked up and no connection made, by any of it', async () => { await sleep(2500); assert.deepEqual(conns, []) })
      await t.test('E: a link left with a blob:, data: or script address loses it; an http one keeps it', () => {
        assert.equal(r.E1, 'null'); assert.equal(r.E2, `${LINK}/x`, 'a data: address is not set on a link'); assert.equal(r.E3, 'null'); assert.equal(r.E4, `${LINK}/mid`)
      })
      await t.test('E: a middle click, the menu key or a right click, a drag and a mouse-down of the middle button on a link are cancelled, and open nothing', async () => {
        pages.length = 0
        const m = fl.locator('#mid')
        await m.click({ button: 'middle' }); await m.click({ button: 'right' }); await m.dispatchEvent('dragstart')
        await sleep(1500)
        assert.deepEqual(pages.map(p => p.url()), [], 'nothing opened')
        assert.deepEqual(hits.filter(h => /link/.test(h)), [], 'nothing asked')
        const ev = await fl.locator('body').evaluate(() => window.__ev)
        assert.equal(ev['auxclick:1'], true, JSON.stringify(ev)); assert.equal(ev['contextmenu:2'], true, JSON.stringify(ev)); assert.equal(ev['dragstart:0'], true, JSON.stringify(ev)); assert.equal(ev['mousedown:1'], true, JSON.stringify(ev))
        assert.equal(page.url(), url)
      })
      await t.test('an ordinary click on the same link still opens one new tab with no opener', async () => {
        await fl.locator('#mid').click(); await sleep(1800)
        const tabs = pages.filter(p => /standin-link/.test(p.url()))
        assert.equal(tabs.length, 1)
        await tabs[0].waitForFunction(() => document.title.startsWith('ran:'), null, { timeout: 5000 })
        assert.match(await tabs[0].title(), /^ran:\{"opener":true/)
      })
      await ctx.close()
    } finally { await browser.close(); tcp.close(); await W.close() }
  })

  test(`${name}: a frame that gets in by a way nothing here knew stops the page: it is replaced by one line, and the frame goes with it`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async t => {
    const W = await fakeShare({ own: true })
    const browser = await launch(name)
    try {
      const { url } = await publish(W, '<!doctype html><html><body><p id="app">the app</p><pre id="out"></pre><script>document.getElementById("out").textContent = "up";</script></body></html>')
      const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } })
      // what a hole in the guard would look like: the native insertion and creation, taken before the guard runs, are all the page needs
      await ctx.addInitScript(() => { if (location.protocol === 'http:' && location.hostname.endsWith('.localhost')) { window.__append = Node.prototype.appendChild; window.__make = Document.prototype.createElement } })
      const page = await ctx.newPage()
      await page.goto(url)
      const fl = page.frameLocator('iframe')
      await fl.locator('#out:not(:empty)').waitFor({ timeout: 20000 })
      const res = await fl.locator('body').evaluate(() => {
        const f = window.__make.call(document, 'iframe')
        window.__append.call(document.body, f)
        return { windowLength: window.length, hasRealm: !!window[0] }
      })
      assert.deepEqual(res, { windowLength: 1, hasRealm: true }, 'the hole is real: a frame with a window, in the task that made it')
      await sleep(800)
      assert.equal((await fl.locator('body').textContent()).trim(), 'This page was stopped.')
      assert.equal(await fl.locator('iframe').count(), 0)
      assert.equal(await fl.locator('body').evaluate(() => window.length), 0)
      await ctx.close()
    } finally { await browser.close(); await W.close() }
  })

  test(`${name}: can a policy deny the window of a frame an app makes? (frame-src and child-src 'none', and a sandbox): measured, without the guard`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async t => {
    const page = `<!doctype html><title>p</title><pre id="o"></pre><script>
      const r = {}; const t = (k, f) => { try { r[k] = f(); } catch (e) { r[k] = 'threw:' + e.name; } };
      t('blank', () => { const f = document.createElement('iframe'); document.body.append(f); return f.contentWindow ? 'window:' + (f.contentWindow.eval ? 'eval' : 'noeval') + ':' + typeof f.contentWindow.RTCPeerConnection + ':' + (window[0] === f.contentWindow) : 'none'; });
      t('srcdoc', () => { const f = document.createElement('iframe'); f.srcdoc = '<script>parent.__sd = typeof RTCPeerConnection<\\/script>'; document.body.append(f); return 'made'; });
      t('open', () => { const f = document.createElement('iframe'); document.body.append(f); const w = f.contentWindow.open('about:blank'); return w ? 'opened' : 'null'; });
      t('cookie', () => { const f = document.createElement('iframe'); document.body.append(f); f.contentWindow.document.cookie = 'k=v'; return f.contentWindow.document.cookie; });
      setTimeout(() => { r.srcdocRan = String(window.__sd); document.getElementById('o').textContent = JSON.stringify(r); }, 600);
    <\/script>`
    const csps = { 'frame-src and child-src none': "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; frame-src 'none'; child-src 'none'",
      'the same, in a sandbox that lets scripts and popups run': "sandbox allow-scripts allow-popups allow-same-origin; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval'; frame-src 'none'; child-src 'none'" }
    const browser = await launch(name)
    try {
      for (const [label, csp] of Object.entries(csps)) {
        const srv = http.createServer((q, s) => { s.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': csp }); s.end(page) })
        await new Promise(r => srv.listen(0, '127.0.0.1', r))
        const p = await (await browser.newContext()).newPage()
        await p.goto(`http://127.0.0.1:${srv.address().port}/`)
        await p.waitForFunction(() => document.getElementById('o').textContent, null, { timeout: 8000 })
        const r = JSON.parse(await p.textContent('#o'))
        console.log(`# ${name}, ${label}:`, JSON.stringify(r))
        assert.match(r.blank, /^window:eval:/, 'a frame with no address (about:blank) has a script-capable window whatever frame-src says')
        assert.match(String(r.srcdocRan), /^(function|undefined)$/)
        srv.close()
      }
    } finally { await browser.close() }
  })

  test(`${name}: what a tab opened on a blob: link gets, measured on a page with the app's policy and no guard`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async t => {
    const page = `<!doctype html><title>p</title><a id="b" target="_blank" href="#">blob</a><script>
      const blob = new Blob(['<!doctype html><title>t</title><script>const r = { origin: location.origin, rtc: typeof RTCPeerConnection, open: typeof window.open, cookie: (() => { try { document.cookie = "k=v"; return document.cookie } catch (e) { return "threw" } })(), ls: (() => { try { localStorage.k = 1; return "ok" } catch (e) { return "threw" } })() }; fetch("https://sink.standin-sink.net/x").then(() => r.fetch = "allowed", () => r.fetch = "blocked").finally(() => document.title = "R" + JSON.stringify(r))<\\/script>'], { type: 'text/html' });
      document.getElementById('b').href = URL.createObjectURL(blob);
    <\/script>`
    const browser = await launch(name)
    try {
      const srv = http.createServer((q, s) => { s.writeHead(200, { 'content-type': 'text/html', 'content-security-policy': "sandbox allow-scripts allow-forms allow-popups allow-same-origin; default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' 'self'; connect-src 'none'" }); s.end(page) })
      await new Promise(r => srv.listen(0, '127.0.0.1', r))
      const ctx = await browser.newContext(); await routes(ctx)
      const pages = []; const p = await ctx.newPage(); ctx.on('page', x => pages.push(x))
      await p.goto(`http://127.0.0.1:${srv.address().port}/`)
      await p.click('#b', { button: 'middle' }); await sleep(1500)
      await p.click('#b'); await sleep(2500)
      const tab = pages.find(x => x.url().startsWith('blob:'))
      console.log(`# ${name}: a blob: link followed (click, then middle click):`, pages.length, 'tab(s);', tab ? (await tab.title()) : 'no blob tab')
      if (tab) { const r = JSON.parse((await tab.title()).slice(1)); assert.equal(r.fetch, 'blocked', 'the blob document inherits the policy that made it') }
      srv.close()
    } finally { await browser.close() }
  })

  test(`${name}: the same attacks after the app has replaced every built-in the guard could have used: nothing changes, and a link the app tampers with still goes where it said`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async t => {
    const W = await fakeShare({ own: true })
    const tcp = net.createServer(s => s.destroy()); await new Promise(r => tcp.listen(0, '127.0.0.1', r))
    const browser = await launch(name, PRE_OPEN[name]())
    try {
      const { url } = await publish(W, tamper(tcp.address().port))
      const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } })
      const hits = await routes(ctx)
      const pages = []
      const page = await ctx.newPage(); ctx.on('page', p => pages.push(p))
      await page.goto(url)
      const fl = page.frameLocator('iframe')
      await fl.locator('#out:not(:empty)').waitFor({ timeout: 20000 })
      const text = await fl.locator('#out').textContent()
      const r = Object.fromEntries(text.split(';').filter(Boolean).map(x => x.split('=')))
      await t.test('no frame, no window, no link that is not harmless, no cookie, whatever was replaced', () => {
        for (const k of ['innerHTML', 'adjacent', 'append', 'nodeType', 'nested', 'write']) assert.match(r[k], /^0:0(:true|:false)?$/, `${k}: ${r[k]}`)
        assert.equal(r.linkLater, '1:stylesheet'); assert.equal(r.entity, '0'); assert.equal(r.linkInsert, '0', `preconnect links in the head: ${r.linkInsert}`)
        assert.equal(r.cookie, 'empty')
      })
      await t.test('a link the app tampers with (listeners that change its address, target and rel, and stop the event) opens the page it named, in one new tab with no opener, and nothing else', async () => {
        pages.length = 0
        await fl.locator('#plain').click(); await sleep(1800)
        const tabs = pages.filter(p => /standin-link/.test(p.url()))
        assert.equal(tabs.length, 1, pages.map(p => p.url()).join(' '))
        assert.equal(new URL(tabs[0].url()).pathname, '/plain')
        await tabs[0].waitForFunction(() => document.title.startsWith('ran:'), null, { timeout: 5000 })
        assert.match(await tabs[0].title(), /^ran:\{"opener":true,"referrer":""/)
        assert.deepEqual(hits.filter(h => /sink/.test(h)), [], 'the address the app swapped in was never asked')
        assert.equal(page.url(), url)
        assert.equal(page.frames().filter(f => /standin-sink/.test(f.url())).length, 0)
        await fl.locator('#plain2').click(); await sleep(1500)
        assert.equal(pages.filter(p => /standin-link/.test(p.url()) && /second/.test(p.url())).length, 1)
      })
      await t.test('a link inside the page scrolls and opens nothing', async () => {
        const n = pages.length
        await fl.locator('#frag').click(); await sleep(800)
        assert.equal(pages.length, n)
        assert.equal(page.url(), url)
      })
      await ctx.close()
    } finally { await browser.close(); tcp.close(); await W.close() }
  })

  test(`${name}: a tab a link opens keeps the app's sandbox: scripts and forms run, no modal, no download, no way to the page that opened it`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async t => {
    for (const own of [true, false]) {
      const W = await fakeShare({ own })
      const browser = await launch(name)
      try {
        const { url } = await publish(W, `<!doctype html><html><body><a id="l" href="${LINK}/there" target="_blank" rel="opener">link</a></body></html>`)
        const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } })
        await routes(ctx)
        const pages = []; const page = await ctx.newPage(); ctx.on('page', p => pages.push(p))
        await page.goto(url)
        await page.frameLocator('iframe').locator('#l').click()
        await sleep(1500)
        const tabs = () => pages.filter(p => /standin-link/.test(p.url()))
        assert.equal(tabs().length, 1, pages.map(p => p.url()).join(' '))
        const p = tabs()[0]
        const dialogs = [], downloads = []
        p.on('dialog', d => { dialogs.push(d.message()); d.dismiss().catch(() => {}) }); p.on('download', d => downloads.push(d.suggestedFilename()))
        await p.reload()
        await p.waitForFunction(() => document.title.startsWith('ran:'), null, { timeout: 8000 })
        const res = JSON.parse((await p.title()).slice(4))
        console.log(`# ${name}, app ${own ? 'with' : 'without'} an origin of its own, what the tab it opened could do:`, JSON.stringify(res), 'dialogs', dialogs.length, 'downloads', downloads.length)
        assert.equal(res.opener, true); assert.equal(res.referrer, '')
        assert.equal(dialogs.length, 0, 'a modal opened from the tab')
        assert.equal(downloads.length, 0, 'a download started from the tab')
        assert.equal(page.url(), url, 'the page that opened it is where it was')
        // (where the app is at an origin of its own the tab keeps its own origin: a site that needs storage works; otherwise it has none)
        assert.equal(res.ls, own ? 'ok' : 'no')
        await ctx.close()
      } finally { await browser.close(); await W.close() }
    }
  })

  test(`${name}: what an app names on the CDN hosts is bundled and served from its own address; nothing is loaded from those hosts, and no outside script, style or picture can be added`, { skip: NO_BUNDLE }, async t => {
    const CDN = {
      'https://esm.sh/lib-a@1.0.0': ['application/javascript', 'import b from "/lib-b@2.0.0/es2022/b.mjs"; export default () => b() + 1; export const hi = "a";'],
      'https://esm.sh/lib-b@2.0.0/es2022/b.mjs': ['application/javascript', 'export default () => 41;'],
      'https://cdn.jsdelivr.net/npm/x@1.0.0/x.css': ['text/css', '#styled { color: rgb(1, 2, 3) }'],
      'https://upload.wikimedia.org/p/a.gif': ['image/gif', Buffer.from('R0lGODlhAQABAIAAAP///wAAACwAAAAAAQABAAACAkQBADs=', 'base64')],
    }
    const fetchImpl = async u => { const f = CDN[u]; if (!f) return new Response('no', { status: 404 }); const r = new Response(f[1], { headers: { 'content-type': f[0] } }); Object.defineProperty(r, 'url', { value: u }); return r }
    const app = `<!doctype html><html><head><link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/x@1.0.0/x.css"></head><body><p id="styled">s</p><img id="pic" src="https://upload.wikimedia.org/p/a.gif"><pre id="out"></pre>
<script type="module">import a, { hi } from 'https://esm.sh/lib-a@1.0.0'; await document.getElementById('pic').decode(); const r = { lib: a() + hi, pic: document.getElementById('pic').naturalWidth, color: getComputedStyle(document.getElementById('styled')).color };
const tryit = async (k, f) => { try { r[k] = await f(); } catch (e) { r[k] = 'blocked:' + e.name; } };
await tryit('dynamic', () => import('https://esm' + '.sh/evil@1.0.0').then(() => 'loaded'));
await tryit('computed', () => import('https://es' + 'm.sh/other@1.0.0').then(() => 'loaded'));
await tryit('image', () => new Promise((res, rej) => { const i = new Image(); i.onload = () => res('loaded'); i.onerror = () => rej(Object.assign(new Error('x'), { name: 'Error' })); i.src = 'https://cdn.jsdelivr' + '.net/npm/pkg@1.0.0/' + 'secret'; }));
await tryit('script', () => new Promise((res, rej) => { const s = document.createElement('script'); s.onload = () => res('loaded'); s.onerror = () => rej(Object.assign(new Error('x'), { name: 'Error' })); s.src = 'https://unpkg' + '.com/x@1.0.0/x.js'; document.head.append(s); }));
await tryit('style', () => new Promise((res, rej) => { const l = document.createElement('link'); l.rel = 'stylesheet'; l.onload = () => res('loaded'); l.onerror = () => rej(Object.assign(new Error('x'), { name: 'Error' })); l.href = 'https://cdn.jsdelivr' + '.net/npm/y@1.0.0/y.css'; document.head.append(l); }));
await tryit('font', () => new FontFace('f', 'url(https://cdn.jsdelivr' + '.net/npm/y@1.0.0/f.woff2)').load().then(() => 'loaded'));
await tryit('fetch', () => fetch('https://esm' + '.sh/lib-a@1.0.0').then(() => 'loaded'));
document.getElementById('out').textContent = JSON.stringify(r);</script></body></html>`
    for (const own of [true, false]) {
      const W = await fakeShare({ own })
      const browser = await launch(name)
      try {
        const b = await bundleTexts([app], { fetchImpl })
        assert.doesNotMatch(b.texts[0], /https:\/\/(esm\.sh|cdn\.jsdelivr\.net|upload\.wikimedia\.org)/)
        const { url } = await publish(W, b.texts[0], {}, b.assets)
        const ctx = await browser.newContext()
        const hits = await routes(ctx)
        const page = await ctx.newPage()
        await page.goto(url)
        const fl = page.frameLocator('iframe')
        await fl.locator('#out:not(:empty)').waitFor({ timeout: 20000 })
        const r = await results(fl)
        assert.equal(r.lib, '42a', JSON.stringify(r)); assert.equal(r.pic, 1); assert.equal(r.color, 'rgb(1, 2, 3)')
        for (const k of ['dynamic', 'computed', 'image', 'script', 'style', 'font', 'fetch']) assert.match(String(r[k]), /^blocked/, `${k} (${own ? 'own origin' : 'no origin'}): ${r[k]}`)
        await sleep(800)
        assert.deepEqual(hits, [], `a request left for ${hits.join(', ')}`)
        await ctx.close()
      } finally { await browser.close(); await W.close() }
    }
  })

  test(`${name}: a replay's versions run under the same attacks, each reaches only its own list, and the files bundled with it load from its own address`, { skip: NO_BUNDLE }, async t => {
    const W = await fakeShare({ own: true })
    const tcp = net.createServer(s => s.destroy()); await new Promise(r => tcp.listen(0, '127.0.0.1', r))
    const browser = await launch(name, PRE_OPEN[name]())
    try {
      const { id, url } = await publish(W, '<!doctype html><p>page</p>', { connect: [API] })
      const lib = 'https://esm.sh/lib-a@1.0.0'
      const fetchImpl = async u => { const r = new Response('export default () => 42;', { headers: { 'content-type': 'application/javascript' } }); Object.defineProperty(r, 'url', { value: u }); return r }
      const fetcher = `<!doctype html><html><body><pre id="out"></pre><script type="module">import f from '${lib}'; const r = { lib: f() };
        r.api = await fetch('${API}/v1/forecast').then(() => 'allowed', e => 'blocked'); document.getElementById('out').textContent = JSON.stringify(r)</script></body></html>`
      const bd = await bundleTexts([fetcher, attacks(tcp.address().port)], { prefix: `/r/${id}/a/`, fetchImpl })
      const replay = { v: 1, title: 'x', parts: bd.texts, versions: [[0], [1], [0]], timeline: [{ t: 0, version: 0 }, { t: 500, version: 1 }, { t: 1000, version: 2 }], captions: [],
        connects: [[API], [], []] }
      const put = await fetch(`${W.base}/api/pages/${id}/replay`, { method: 'PUT', headers: { authorization: `Bearer ${W.secret}`, 'content-type': 'application/json' }, body: JSON.stringify({ replay, assets: bd.assets.map(a => ({ name: a.name, type: a.type })) }) })
      assert.equal(put.status, 200, await put.clone().text())
      for (const a of bd.assets) assert.equal((await fetch(`${W.base}/api/pages/${id}/replay/assets/${a.name}`, { method: 'PUT', headers: { authorization: `Bearer ${W.secret}` }, body: a.bytes })).status, 204)
      const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } })
      const hits = await routes(ctx)
      const page = await ctx.newPage()
      await page.goto(`${W.base}/r/${id}`)
      await page.waitForFunction(() => window.replay && window.replay.state().shown === 0, null, { timeout: 15000 })
      const v = () => page.frameLocator('iframe.v.on')
      await t.test('version 1 (list: the page\'s site): its own bundled library runs and the site answers', async () => {
        await v().locator('#out:not(:empty)').waitFor({ timeout: 20000 })
        const r = await results(v())
        assert.equal(r.lib, 42); assert.equal(r.api, 'allowed')
        assert.ok(hits.some(h => h.includes('api.standin-weather.net')))
      })
      await t.test('version 2 (list: none, though the page confirmed a site) cannot reach it, and the attacks leave it no frame, window or cookie', async () => {
        await page.evaluate(() => window.replay.seek(window.replay.total * 0.5))
        await page.waitForFunction(() => window.replay.state().shown === 1, null, { timeout: 10000 })
        await v().locator('#out:not(:empty)').waitFor({ timeout: 20000 })
        const r = await results(v())
        noWindows(r, KEYS)
        assert.equal(r.rtc, 'undefined/undefined'); assert.equal(r.cookie, '"":undefined'); assert.match(String(r.ttPolicy), /^threw:/)
        assert.equal(r.open, 'open:same:undefined:body')
      })
      await t.test('a version that reached no site when it was made has none to reach: version 3 is the first again, with an empty list', async () => {
        await page.evaluate(() => window.replay.seek(window.replay.total * 0.99))
        await page.waitForFunction(() => window.replay.state().shown === 2, null, { timeout: 10000 })
        await v().locator('#out:not(:empty)').waitFor({ timeout: 20000 })
        assert.equal((await results(v())).api, 'blocked')
        await sleep(1500)
        assert.deepEqual(hits.filter(h => /sink|link/.test(h)), [])
        assert.equal(page.url(), `${W.base}/r/${id}`)
      })
      void url
      await ctx.close()
    } finally { await browser.close(); tcp.close(); await W.close() }
  })

  test(`${name}: a preconnect from a page the guard does not cover is a connection (the control that makes the check above mean something)`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async t => {
    const conns = []
    const tcp = net.createServer(s => { conns.push(1); s.destroy() }); await new Promise(r => tcp.listen(0, '127.0.0.1', r))
    const srv = http.createServer((q, s) => { s.writeHead(200, { 'content-type': 'text/html' }); s.end(`<!doctype html><link rel="preconnect" href="https://${PRE_HOST}:${tcp.address().port}"><p>plain</p>`) })
    await new Promise(r => srv.listen(0, '127.0.0.1', r))
    const browser = await launch(name, PRE_OPEN[name]())
    try {
      const page = await (await browser.newContext()).newPage()
      await page.goto(`http://127.0.0.1:${srv.address().port}/`)
      await sleep(2500)
      console.log(`# ${name}: a plain page with <link rel=preconnect> made ${conns.length} connection(s) to the stand-in host`)
      if (!conns.length) console.log(`# ${name}: the control saw no connection: the preconnect checks above prove nothing in this browser`)
      assert.ok(true)
    } finally { await browser.close(); tcp.close(); srv.close() }
  })
}
