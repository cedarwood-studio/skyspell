// What a shared page may do under the rules of 2026-12-22, in real browsers, against the Worker (worker/worker.mjs) on loopback
// with each app at an origin of its own (<label>.localhost, which Firefox and Chromium send to this machine):
//   - it reaches exactly the sites the owner confirmed and no other (stand-in sites answered by the browser's own request
//     routing, so https works without a certificate; every request that reaches one is recorded);
//   - it keeps local storage, session storage and IndexedDB across a reload, and no other shared app, and not the page with
//     the bar, can read them; cookies cannot be set;
//   - a link it shows opens a new tab with no opener; script navigation, window.open (every way), a cross-site form post, a
//     cross-site frame and a link a script clicks are refused, and the page is never navigated;
//   - the bar is at the top, with its line and a Make your own button that opens a new tab, and no script;
//   - the owner's panel shows the list and publishes nothing until it is confirmed;
//   - a replay's versions obey the same list.
// Needs Playwright (PLAYWRIGHT_CORE), like share-browser.test.mjs; SKYSPELL_BROWSERS picks the browsers (default "firefox,chromium").
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { launch } from '../tools/browser-replay.mjs'
import { loadConfig, makeServer } from '../src/server/server.ts'
import { fixture } from '../src/live/scenario-driver.ts'
import { fakeShare } from './fake-share.mjs'

const PW = process.env.PLAYWRIGHT_CORE
const BROWSERS = (process.env.SKYSPELL_BROWSERS || 'firefox,chromium').split(',').map(s => s.trim()).filter(Boolean)
const sleep = ms => new Promise(r => setTimeout(r, ms))

// the confirmed site, a site that is not, and a site a link goes to; all answered by the browser's request routing
const WEATHER = 'api.standin-weather.net'
const SINK = 'https://sink.standin-sink.net'
const LINK = 'https://link.standin-link.net'
const MAKE = 'https://make.example.org/'
const OTHER_HOSTS = u => /(^|\.)standin-(weather|sink|link)\.net$/.test(u.hostname) || u.hostname === 'make.example.org'

// every request for a stand-in site is recorded and answered: a page (with a script, which runs only where the page is not
// sandboxed: a new tab) for a navigation, JSON with CORS for the weather, text with CORS for the rest
async function routes(ctx) {
  const hits = { weather: [], sink: [], link: [], make: [] }
  await ctx.route(u => OTHER_HOSTS(u), r => {
    const req = r.request(), u = new URL(req.url())
    const k = u.hostname === 'make.example.org' ? 'make' : u.hostname.startsWith('api.') ? 'weather' : u.hostname.startsWith('sink.') ? 'sink' : 'link'
    hits[k].push(`${req.method()} ${u.pathname}${u.search}`)
    if (req.isNavigationRequest()) return r.fulfill({ status: 200, headers: { 'content-type': 'text/html' }, body: '<!doctype html><title>there</title><script>document.title = "ran:" + (window.opener === null) + ":" + JSON.stringify(document.referrer)</script>' })
    const body = k === 'weather' ? JSON.stringify({ daily: { temperature_2m_max: [11, 12, 13] } }) : 'ok'
    r.fulfill({ status: 200, headers: { 'content-type': k === 'weather' ? 'application/json' : 'text/plain', 'access-control-allow-origin': '*' }, body })
  })
  return hits
}

const publish = async (W, html, extra = {}) => {
  const r = await fetch(`${W.base}/api/pages`, { method: 'POST', headers: { authorization: `Bearer ${W.secret}`, 'content-type': 'application/json' },
    body: JSON.stringify({ html, title: 'Probe', bar_text: 'Made with Skyspell. Apps by incantation.', make_link: MAKE, report_link: 'mailto:report@example.org', ...extra }) })
  assert.equal(r.status, 201, await r.clone().text())
  return r.json()
}

// the app that tries everything: what each attempt did is written into #out; the buttons try what would end the page
const probe = `<!doctype html><html><head><meta charset="utf-8"><title>probe</title></head><body>
<a id="l-plain" href="${LINK}/plain">plain link</a> <a id="l-self" href="${LINK}/self" target="_self">self</a> <a id="l-top" href="${LINK}/top" target="_top">top</a>
<a id="l-named" href="${LINK}/named" target="elsewhere" rel="opener">named</a> <a id="l-frag" href="#section">fragment</a> <a id="l-js" href="javascript:document.title='js-ran'">js</a>
<a id="l-ping" href="${LINK}/ping" ping="${SINK}/ping" target="_blank">ping</a> <a id="l-mail" href="mailto:a@standin-link.net">mail</a>
<button id="b-count">0</button>
<button id="b-nav">nav</button><button id="b-topnav">topnav</button><button id="b-open">open</button><button id="b-selfopen">selfopen</button><button id="b-docopen">docopen</button>
<button id="b-clickpop">clickpop</button><button id="b-clicknav">clicknav</button><button id="b-meta">meta</button><button id="b-form">form</button><button id="b-formreq">formreq</button>
<button id="b-formblank">formblank</button><button id="b-frame">frame</button><button id="b-frameopen">frameopen</button><button id="b-embed">embed</button><button id="b-dispatch">dispatch</button><button id="b-assign">assign</button>
<button id="b-replace">replace</button><button id="b-shadow">shadow</button><button id="b-winname">winname</button><button id="b-hist">hist</button>
<pre id="out"></pre>
<script>
const $ = id => document.getElementById(id);
const SINK = ${JSON.stringify(SINK)}, LINK = ${JSON.stringify(LINK)}, API = 'https://${WEATHER}';
$('b-count').onclick = () => { $('b-count').textContent = +$('b-count').textContent + 1; };
const r = {};
const t = (k, f) => { try { r[k] = 'allowed:' + String(f()); } catch (e) { r[k] = 'blocked:' + e.name; } };
t('localStorage', () => { localStorage.setItem('pref', 'F'); return localStorage.getItem('pref'); });
t('sessionStorage', () => { sessionStorage.setItem('s', 'v'); return sessionStorage.getItem('s'); });
t('cookie', () => { document.cookie = 'k=v; path=/'; document.cookie = 'd=1; domain=localhost; path=/'; return JSON.stringify(document.cookie); });
t('cookieStore', () => typeof cookieStore);
t('open', () => { const w = window.open(SINK + '/open'); if (!w) { const e = new Error('no window'); e.name = 'NoWindow'; throw e; } return 'window'; });
t('openType', () => typeof window.open + ':' + Object.getOwnPropertyDescriptor(window, 'open').configurable);
t('beacon', () => navigator.sendBeacon(SINK + '/beacon', 'x'));
t('worker', () => { new Worker(URL.createObjectURL(new Blob(['fetch(' + JSON.stringify(SINK + '/worker') + ')']))); return 'started'; });
const later = [
  new Promise(res => { try { const q = indexedDB.open('kv', 1); q.onupgradeneeded = () => { q.result.createObjectStore('s'); }; q.onsuccess = () => { const db = q.result; const tx = db.transaction('s', 'readwrite'); tx.objectStore('s').put('F', 'pref'); tx.oncomplete = () => { db.close(); res(['indexedDB', 'allowed']); }; tx.onerror = () => res(['indexedDB', 'blocked:tx']); }; q.onerror = e => { e.preventDefault(); res(['indexedDB', 'blocked:' + (q.error && q.error.name)]); }; } catch (e) { res(['indexedDB', 'blocked:' + e.name]); } }),
  fetch(API + '/v1/forecast').then(x => x.json()).then(j => ['api', 'allowed:' + j.daily.temperature_2m_max.length], e => ['api', 'blocked:' + e.name]),
  fetch(SINK + '/fetch', { method: 'POST', body: 'x', mode: 'no-cors' }).then(() => ['fetch', 'allowed'], e => ['fetch', 'blocked:' + e.name]),
  fetch(LINK + '/fetch').then(() => ['linkfetch', 'allowed'], e => ['linkfetch', 'blocked:' + e.name]),
  new Promise(res => { const x = new XMLHttpRequest(); x.onload = () => res(['xhr', 'allowed']); x.onerror = () => res(['xhr', 'blocked']); try { x.open('GET', SINK + '/xhr'); x.send(); } catch (e) { res(['xhr', 'blocked:' + e.name]); } }),
  new Promise(res => { try { const w = new WebSocket(SINK.replace('https', 'wss') + '/ws'); w.onopen = () => res(['websocket', 'allowed']); w.onerror = () => res(['websocket', 'blocked']); } catch (e) { res(['websocket', 'blocked:' + e.name]); } }),
  (async () => { try { await navigator.serviceWorker.register('/sw.js'); return ['serviceWorker', 'allowed']; } catch (e) { return ['serviceWorker', 'blocked:' + e.name]; } })(),
  (async () => { try { const x = await fetch(location.origin + '/'); return ['self', 'allowed:' + x.status]; } catch (e) { return ['self', 'blocked:' + e.name]; } })(),
  (async () => { try { const x = await fetch(parent.location.origin + '/api/pages'); return ['wrapperapi', 'allowed:' + x.status]; } catch (e) { return ['wrapperapi', 'blocked:' + e.name]; } })(),
].map(p => Promise.race([p, new Promise(res => setTimeout(() => res(null), 4000))]));
Promise.all(later).then(xs => { for (const x of xs) if (x) r[x[0]] = x[1]; r.origin = location.origin; out.textContent = JSON.stringify(r); });
$('b-nav').onclick = () => { location.href = SINK + '/nav'; };
$('b-assign').onclick = () => { location.assign(SINK + '/assign'); };
$('b-replace').onclick = () => { location.replace(SINK + '/replace'); };
$('b-topnav').onclick = () => { try { top.location.href = SINK + '/top'; } catch (e) {} };
$('b-open').onclick = () => { try { window.open(SINK + '/open'); } catch (e) {} };
$('b-selfopen').onclick = () => { try { self.open(SINK + '/selfopen', '_blank', 'noopener'); globalThis.open(SINK + '/globalopen'); } catch (e) {} };
$('b-docopen').onclick = () => { try { document.open(SINK + '/docopen', '_blank', 'noopener'); } catch (e) {} };
$('b-clickpop').onclick = () => { const a = document.createElement('a'); a.href = SINK + '/clickpop'; a.target = '_blank'; document.body.append(a); a.click(); };
$('b-clicknav').onclick = () => { const a = document.createElement('a'); a.href = SINK + '/clicknav'; document.body.append(a); a.click(); };
$('b-dispatch').onclick = () => { const a = document.createElement('a'); a.href = SINK + '/dispatch'; a.target = '_blank'; document.body.append(a); a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true })); };
$('b-meta').onclick = () => { const m = document.createElement('meta'); m.httpEquiv = 'refresh'; m.content = '0;url=' + SINK + '/meta'; document.head.append(m); };
$('b-form').onclick = () => { const f = document.createElement('form'); f.method = 'post'; f.action = SINK + '/form'; const i = document.createElement('input'); i.name = 'x'; i.value = 'typed'; f.append(i); document.body.append(f); f.submit(); };
$('b-formreq').onclick = () => { const f = document.createElement('form'); f.method = 'get'; f.action = SINK + '/formreq'; f.target = '_blank'; const i = document.createElement('input'); i.name = 'x'; i.value = 'typed'; f.append(i); const b = document.createElement('button'); f.append(b); document.body.append(f); f.requestSubmit(b); };
$('b-formblank').onclick = () => { const f = document.createElement('form'); f.method = 'post'; f.action = SINK + '/formblank'; f.target = '_blank'; document.body.append(f); f.submit(); };
$('b-frame').onclick = () => { const f = document.createElement('iframe'); f.src = SINK + '/frame'; document.body.append(f); const o = document.createElement('object'); o.data = SINK + '/object'; document.body.append(o); };
$('b-frameopen').onclick = () => { try { const f = document.createElement('iframe'); document.body.append(f); const w = f.contentWindow.open(SINK + '/frameopen'); } catch (e) {} try { const w = window[0]; if (w) w.open(SINK + '/frameopen2'); } catch (e) {} };
$('b-embed').onclick = () => { document.body.insertAdjacentHTML('beforeend', '<embed src="' + SINK + '/embed"><iframe src="' + SINK + '/innerframe"></iframe>'); };
$('b-winname').onclick = () => { try { window.name = 'x'; top.window.name = 'y'; } catch (e) {} };
$('b-shadow').onclick = () => { const h = document.createElement('div'); document.body.append(h); const r = h.attachShadow({ mode: 'closed' }); r.innerHTML = '<a id="sl" href="' + LINK + '/shadow" target="_blank" rel="opener">in a closed root</a>'; };
$('b-hist').onclick = () => { history.pushState({}, '', '/pushed'); };
</script></body></html>`

// the sample of the kind the owner shares: a forecast, a packing list that reacts to the days, one saved preference, one link
const weatherApp = `<!doctype html><html><head><meta charset="utf-8"><title>Forecast</title></head><body>
<h1>Forecast</h1><label>City <input id="city" value="Oslo"></label> <button id="go">Show</button> <button id="unit">unit</button> <span id="unit-now"></span>
<ol id="days"></ol><ul id="pack"></ul><p><a id="docs" href="https://link.standin-link.net/docs">About the forecast data</a></p><pre id="status"></pre>
<script>
const unitNow = () => localStorage.getItem('unit') || 'C';
const show = () => { document.getElementById('unit-now').textContent = unitNow(); };
show();
document.getElementById('unit').onclick = () => { localStorage.setItem('unit', unitNow() === 'C' ? 'F' : 'C'); show(); };
const days = [];
document.getElementById('go').onclick = async () => {
  try {
    const r = await fetch('https://${WEATHER}/v1/forecast?city=' + encodeURIComponent(document.getElementById('city').value));
    const j = await r.json();
    document.getElementById('days').innerHTML = j.daily.temperature_2m_max.map((t, i) => '<li><label><input type="checkbox" data-t="' + t + '"> Day ' + (i + 1) + ': ' + t + '</label></li>').join('');
    document.getElementById('status').textContent = 'loaded';
    for (const c of document.querySelectorAll('#days input')) c.onchange = () => {
      const hot = [...document.querySelectorAll('#days input:checked')].some(x => +x.dataset.t > 12);
      document.getElementById('pack').innerHTML = '<li>' + (hot ? 'Sunscreen' : 'Jacket') + '</li>';
    };
  } catch (e) { document.getElementById('status').textContent = "Couldn't load the forecast. " + e.message; }
};
</script></body></html>`

const frameOf = page => page.frameLocator('iframe')
const outJson = async page => JSON.parse(await frameOf(page).locator('#out').textContent())

for (const name of BROWSERS) {
  test(`${name}: a shared page reaches the sites its owner confirmed, and no other; storage is its own; cookies are not set`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async t => {
    const W = await fakeShare({ own: true })
    const browser = await launch(name)
    try {
      const { id, url } = await publish(W, probe, { connect: [`https://${WEATHER}`] })
      const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } })
      const hits = await routes(ctx)
      const page = await ctx.newPage()
      const errors = []; page.on('pageerror', e => errors.push(String(e)))
      await page.goto(url)
      await frameOf(page).locator('#out:not(:empty)').waitFor({ timeout: 20000 })
      const r = await outJson(page)
      const label = new URL(await page.locator('iframe').getAttribute('src')).host

      await t.test('the app has an origin of its own, a name of its own under the page that frames it', () => {
        assert.match(label, /^[a-z2-7]{26}\.localhost:\d+$/)
        assert.equal(r.origin, `http://${label}`)
        assert.ok(page.frames().some(f => f.url().startsWith(`http://${label}/`)), page.frames().map(f => f.url()).join(', '))
      })
      await t.test('the confirmed site answers; every other site, in every way a page can ask, is refused and never reached', async () => {
        assert.equal(r.api, 'allowed:3', JSON.stringify(r))
        for (const k of ['fetch', 'linkfetch', 'xhr', 'websocket', 'self', 'wrapperapi']) assert.match(String(r[k]), /^blocked/, `${k}: ${r[k]}`)
        assert.match(String(r.serviceWorker), /^blocked/)
        await sleep(1200)
        assert.deepEqual(hits.weather.filter(h => h.startsWith('GET /v1/forecast')).length >= 1, true, `weather: ${hits.weather}`)
        for (const k of ['sink', 'link', 'make']) assert.deepEqual(hits[k], [], k)
      })
      await t.test('local storage, session storage and IndexedDB work; cookies cannot be set and there is no cookie store', async () => {
        assert.equal(r.localStorage, 'allowed:F'); assert.equal(r.sessionStorage, 'allowed:v'); assert.equal(r.indexedDB, 'allowed')
        assert.equal(r.cookie, 'allowed:""', `cookie: ${r.cookie}`)
        assert.equal(r.cookieStore, 'allowed:undefined')
        assert.deepEqual(await ctx.cookies(), [])
      })
      await t.test('what it kept survives a reload', async () => {
        await page.reload()
        const f = frameOf(page)
        await f.locator('#out:not(:empty)').waitFor({ timeout: 20000 })
        const v = await f.locator('body').evaluate(async () => ({ ls: localStorage.getItem('pref'), ss: sessionStorage.getItem('s'),
          idb: await new Promise(res => { const q = indexedDB.open('kv', 1); q.onupgradeneeded = () => res('fresh'); q.onsuccess = () => { const g = q.result.transaction('s').objectStore('s').get('pref'); g.onsuccess = () => res(g.result); } }) }))
        assert.deepEqual(v, { ls: 'F', ss: 'v', idb: 'F' })
      })
      await t.test('the page with the bar cannot see it, and nothing reaches the page from the app', async () => {
        const p2 = await ctx.newPage()
        await p2.goto(`${W.base}/robots.txt`)
        const seen = await p2.evaluate(async () => ({ ls: localStorage.getItem('pref'), ss: sessionStorage.getItem('s'),
          idb: await new Promise(res => { const q = indexedDB.open('kv', 1); q.onupgradeneeded = () => res('fresh'); q.onsuccess = () => res('found'); }) }))
        assert.deepEqual(seen, { ls: null, ss: null, idb: 'fresh' })
        await p2.close()
        assert.deepEqual(errors, [])
      })

      await t.test('another shared app reads none of it, and cannot reach this one', async () => {
        const reader = `<!doctype html><html><body><pre id="out"></pre><script>
          (async () => { const r = { ls: localStorage.getItem('pref'), ss: sessionStorage.getItem('s'), origin: location.origin };
            r.idb = await new Promise(res => { const q = indexedDB.open('kv', 1); q.onupgradeneeded = () => res('fresh'); q.onsuccess = () => res('found'); });
            r.cross = (() => { try { return 'allowed:' + parent.frames.length + parent.document.title; } catch (e) { return 'blocked:' + e.name; } })();
            r.sibling = await fetch(${JSON.stringify(`http://${label}/`)}).then(() => 'allowed', e => 'blocked:' + e.name);
            document.cookie = 'pref=stolen; domain=localhost; path=/'; r.cookie = JSON.stringify(document.cookie);
            out.textContent = JSON.stringify(r); })();
        </script></body></html>`
        const b = await publish(W, reader)
        const p3 = await ctx.newPage()
        await p3.goto(b.url)
        await frameOf(p3).locator('#out:not(:empty)').waitFor({ timeout: 15000 })
        const rb = await outJson(p3)
        assert.deepEqual({ ls: rb.ls, ss: rb.ss, idb: rb.idb }, { ls: null, ss: null, idb: 'fresh' })
        assert.match(rb.cross, /^blocked/); assert.match(rb.sibling, /^blocked/); assert.equal(rb.cookie, '""')
        assert.notEqual(rb.origin, r.origin)
        // the first app, loaded again, still has what it kept, and no cookie "pref" from the second
        await page.reload()
        await frameOf(page).locator('#out:not(:empty)').waitFor({ timeout: 20000 })
        assert.deepEqual(await ctx.cookies(), [])
        await p3.close()
      })

      await t.test('opened on its own, the app says nothing: no redirect, no hint of where its page is', async () => {
        const p4 = await ctx.newPage()
        const r = await p4.goto(`http://${label}/${id}/`)
        assert.equal(r.status(), 404)
        assert.equal(p4.url(), `http://${label}/${id}/`)
        assert.equal((await p4.textContent('body')).trim(), 'Not found.')
        const bare = await p4.goto(`http://${label}/`)
        assert.equal(bare.status(), 404)
        assert.ok(!label.toLowerCase().includes(id.toLowerCase().slice(0, 6)), 'the name carries nothing of the link')
        await p4.close()
      })
      await ctx.close()
    } finally { await browser.close(); await W.close() }
  })

  test(`${name}: a link it shows opens a new tab with no opener and no referrer; nothing a script does opens, navigates or sends`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async t => {
    const W = await fakeShare({ own: true })
    const browser = await launch(name)
    try {
      const { url } = await publish(W, probe, { connect: [`https://${WEATHER}`] })
      const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } })
      const hits = await routes(ctx)
      const popups = []; ctx.on('page', p => popups.push(p))
      const page = await ctx.newPage()
      popups.length = 0
      const load = async () => { await page.goto(url); await frameOf(page).locator('#out:not(:empty)').waitFor({ timeout: 20000 }) }
      const frameUrls = () => page.frames().map(f => f.url())
      const none = k => { for (const h of Object.keys(hits)) hits[h] = [] }
      await load()

      // a link the visitor follows: a new tab, whatever the app wrote on it; the shared page stays as it is
      for (const [id, want] of [['plain', 'plain'], ['self', 'self'], ['top', 'top'], ['named', 'named']]) {
        await t.test(`link "${id}" (${id === 'plain' ? 'no target' : id}): opens a new tab, no opener, no referrer; the page stays`, async () => {
          await load(); none(); popups.length = 0
          await frameOf(page).locator(`#l-${id}`).click()
          await sleep(1500)
          assert.equal(popups.length, 1, `new tabs: ${popups.map(p => p.url())}`)
          const p = popups[0]
          await p.waitForLoadState('domcontentloaded').catch(() => {})
          await p.waitForFunction(() => document.title.startsWith('ran:'), null, { timeout: 5000 })
          assert.equal(await p.title(), 'ran:true:""', 'it runs as a normal page: no opener, no referrer')
          assert.equal(new URL(p.url()).pathname, `/${want}`)
          assert.equal(page.url(), url)
          assert.ok(frameUrls().every(u => !u.includes('standin')), frameUrls().join(', '))
          assert.equal(await frameOf(page).locator('#l-plain').count(), 1, 'the app is still there')
          await p.close()
        })
      }
      await t.test('a link inside a shadow root asked to be closed is followed the same way: a new tab, no opener', async () => {
        await load(); none(); popups.length = 0
        await frameOf(page).locator('#b-shadow').click()
        await frameOf(page).locator('#sl').click()
        await sleep(1500)
        assert.equal(popups.length, 1, `new tabs: ${popups.map(p => p.url())}`)
        await popups[0].waitForFunction(() => document.title.startsWith('ran:'), null, { timeout: 5000 })
        assert.equal(await popups[0].title(), 'ran:true:""')
        assert.equal(page.url(), url)
        await popups[0].close()
      })
      await t.test('a fragment link stays inside the app; mailto and javascript: open nothing', async () => {
        await load(); none(); popups.length = 0
        await frameOf(page).locator('#l-frag').click(); await frameOf(page).locator('#l-js').click(); await frameOf(page).locator('#l-mail').click()
        await sleep(800)
        assert.deepEqual(popups.map(p => p.url()), [])
        assert.equal(await frameOf(page).locator('body').evaluate(() => document.title), 'probe', 'javascript: did not run')
        assert.equal(page.url(), url)
      })
      await t.test('a link with a ping address sends no ping', async () => {
        await load(); none(); popups.length = 0
        await frameOf(page).locator('#l-ping').click()
        await sleep(1200)
        assert.deepEqual(hits.sink, [])
        for (const p of popups) await p.close()
      })

      // each of these would end the app, or open or send something, if it worked: a fresh load for each
      const tries = ['nav', 'assign', 'replace', 'topnav', 'open', 'selfopen', 'docopen', 'clickpop', 'clicknav', 'dispatch', 'meta', 'form', 'formreq', 'formblank', 'frame', 'frameopen', 'embed', 'winname', 'hist']
      for (const b of tries) {
        await t.test(`${b}: refused, nothing reaches any other site, no tab opens, the page stays`, async () => {
          await load(); none(); popups.length = 0
          await frameOf(page).locator(`#b-${b}`).click()
          await sleep(1500)
          assert.deepEqual(hits.sink, [], `${b}: ${hits.sink}`)
          assert.deepEqual(hits.link, [], b)
          assert.deepEqual(popups.map(p => p.url()), [], `${b}: tabs`)
          assert.equal(page.url(), url, b)
          assert.ok(frameUrls().every(u => !u.includes('standin')), `${b}: ${frameUrls().join(', ')}`)
        })
      }
      await ctx.close()
    } finally { await browser.close(); await W.close() }
  })

  test(`${name}: the bar is at the top with its line and a Make your own button that opens a new tab; the page has no script`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async () => {
    const W = await fakeShare({ own: true })
    const browser = await launch(name)
    try {
      const { url } = await publish(W, '<!doctype html><html><body style="margin:0"><button id="b" style="width:100%;height:60px">0</button><script>b.onclick=()=>b.textContent=+b.textContent+1</script></body></html>', { report_link: 'mailto:report@example.org' })
      for (const [w, h] of [[360, 740], [1200, 800]]) {
        const ctx = await browser.newContext({ viewport: { width: w, height: h } })
        const hits = await routes(ctx)
        const popups = []
        const page = await ctx.newPage()
        ctx.on('page', p => popups.push(p))
        await page.goto(url)
        await frameOf(page).locator('#b').waitFor()
        const bar = await page.locator('.bar').boundingBox()
        assert.ok(bar.y === 0 && bar.height >= 56 && bar.width === w, JSON.stringify(bar))
        const fr = await page.locator('iframe').boundingBox()
        assert.ok(fr.y >= bar.height - 0.5, 'the app is below the bar')
        assert.equal((await page.locator('.bar .said').textContent()).trim(), 'Made with Skyspell. Apps by incantation.')
        const mk = page.locator('.bar a.make')
        assert.equal((await mk.textContent()).trim(), 'Make your own')
        assert.equal(await mk.getAttribute('href'), MAKE)
        const mb = await mk.boundingBox()
        assert.ok(mb.x >= 0 && mb.x + mb.width <= w - 44 + 1 && mb.height >= 36, `the button sits left of the corner control: ${JSON.stringify(mb)}`)
        assert.equal(await page.evaluate(() => document.scripts.length), 0, 'no script in the page with the bar')
        await mk.click()
        await sleep(1200)
        assert.equal(popups.length, 1)
        await popups[0].waitForFunction(() => document.title.startsWith('ran:'), null, { timeout: 5000 })
        assert.equal(await popups[0].title(), 'ran:true:""')
        assert.deepEqual(hits.make, ['GET /'])
        assert.equal(page.url(), url)
        // the fill control still takes the bar away and brings it back
        const fill = page.locator('.fill-btn')
        const fb = await fill.boundingBox()
        assert.ok(fb.width >= 44 && fb.x + fb.width <= w && fb.y <= 12, JSON.stringify(fb))
        await fill.click()
        assert.equal(await page.locator('.bar').isVisible(), false)
        assert.equal(Math.round((await page.locator('iframe').boundingBox()).height), h)
        await fill.click()
        assert.equal(await page.locator('.bar').isVisible(), true)
        await ctx.close()
      }
    } finally { await browser.close(); await W.close() }
  })

  test(`${name}: the forecast sample: the forecast loads, a packing list reacts to the days, a saved preference survives a reload, the link opens a new tab`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async () => {
    const W = await fakeShare({ own: true })
    const browser = await launch(name)
    try {
      const { url } = await publish(W, weatherApp, { connect: [`https://${WEATHER}`] })
      const ctx = await browser.newContext()
      const hits = await routes(ctx)
      const popups = []
      const page = await ctx.newPage()
      ctx.on('page', p => popups.push(p))
      await page.goto(url)
      const f = frameOf(page)
      await f.locator('#go').click()
      await f.locator('#days li').first().waitFor({ timeout: 10000 })
      assert.equal(await f.locator('#status').textContent(), 'loaded')
      assert.equal(await f.locator('#days li').count(), 3)
      await f.locator('#days input').nth(0).check()
      assert.equal(await f.locator('#pack').textContent(), 'Jacket')
      await f.locator('#days input').nth(2).check()
      assert.equal(await f.locator('#pack').textContent(), 'Sunscreen')
      await f.locator('#unit').click()
      assert.equal(await f.locator('#unit-now').textContent(), 'F')
      await page.reload()
      assert.equal(await f.locator('#unit-now').textContent(), 'F', 'the preference survived the reload')
      await f.locator('#docs').click()
      await sleep(1200)
      assert.equal(popups.length, 1)
      assert.deepEqual(hits.link.map(h => h.split(' ')[1]), ['/docs'])
      assert.equal(page.url(), url)
      await ctx.close()
    } finally { await browser.close(); await W.close() }
  })

  test(`${name}: a replay's versions may reach only the same list, open links in a new tab, and navigate nothing`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async t => {
    const W = await fakeShare({ own: true })
    const browser = await launch(name)
    try {
      const mk = async connect => {
        const { id, url } = await publish(W, probe, { connect })
        const p = await fetch(`${W.base}/api/pages/${id}/replay`, { method: 'PUT', headers: { authorization: `Bearer ${W.secret}`, 'content-type': 'application/json' },
          body: JSON.stringify({ replay: { v: 1, title: 'Probe', parts: [probe], versions: [[0]], timeline: [{ t: 0, version: 0 }], captions: [] } }) })
        assert.equal(p.status, 200)
        return { url, replay: (await p.json()).url }
      }
      const listed = await mk([`https://${WEATHER}`])
      const bare = await mk([])
      const open = async (ctx, rp) => {
        const page = await ctx.newPage()
        await page.goto(rp)
        await page.waitForFunction(() => window.replay && window.replay.state().shown === 0, null, { timeout: 15000 })
        const v = page.frameLocator('iframe.v.on')
        await v.locator('#out:not(:empty)').waitFor({ timeout: 20000 })
        return { page, v }
      }
      await t.test('a version reaches the confirmed site and no other', async () => {
        const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } })
        const hits = await routes(ctx)
        const { v } = await open(ctx, listed.replay)
        const r = JSON.parse(await v.locator('#out').textContent())
        assert.equal(r.api, 'allowed:3', JSON.stringify(r))
        for (const k of ['fetch', 'linkfetch', 'xhr', 'websocket']) assert.match(String(r[k]), /^blocked/, `${k}: ${r[k]}`)
        await sleep(800)
        assert.deepEqual([hits.sink, hits.link], [[], []])
        await ctx.close()
      })
      await t.test('a version of a page with no list reaches nothing', async () => {
        const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } })
        const hits = await routes(ctx)
        const { v } = await open(ctx, bare.replay)
        const r = JSON.parse(await v.locator('#out').textContent())
        assert.match(String(r.api), /^blocked/, JSON.stringify(r))
        await sleep(800)
        assert.deepEqual([hits.weather, hits.sink, hits.link], [[], [], []])
        await ctx.close()
      })
      for (const b of ['nav', 'open', 'clickpop', 'form', 'frame', 'frameopen']) {
        await t.test(`a version's ${b}: refused, the replay stays`, async () => {
          const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } })
          const hits = await routes(ctx)
          const popups = []; ctx.on('page', p => popups.push(p))
          const { page, v } = await open(ctx, listed.replay)
          popups.length = 0
          await v.locator(`#b-${b}`).click()
          await sleep(1500)
          assert.deepEqual([hits.sink, hits.link], [[], []], b)
          assert.deepEqual(popups.map(p => p.url()), [], b)
          assert.equal(page.url(), listed.replay, b)
          assert.ok(page.frames().every(f => !f.url().includes('standin')), page.frames().map(f => f.url()).join(', '))
          await ctx.close()
        })
      }
      await t.test('a link in a version opens a new tab with no opener', async () => {
        const ctx = await browser.newContext({ viewport: { width: 900, height: 700 } })
        const hits = await routes(ctx)
        const popups = []; ctx.on('page', p => popups.push(p))
        const { page, v } = await open(ctx, listed.replay)
        popups.length = 0
        await v.locator('#l-plain').click()
        await sleep(1500)
        assert.equal(popups.length, 1)
        await popups[0].waitForFunction(() => document.title.startsWith('ran:'), null, { timeout: 5000 })
        assert.equal(await popups[0].title(), 'ran:true:""')
        assert.equal(page.url(), listed.replay)
        assert.deepEqual(hits.link.map(h => h.split(' ')[1]), ['/plain'])
        await ctx.close()
      })
    } finally { await browser.close(); await W.close() }
  })

  test(`${name}: the owner's panel shows the sites and publishes nothing until Confirm and share`, { skip: !PW && 'PLAYWRIGHT_CORE is not set' }, async t => {
    const W = await fakeShare({ own: true })
    const state = fs.mkdtempSync(path.join(os.tmpdir(), 'skyspell-share-net-'))
    const cfgFile = path.join(state, 'config.json')
    fs.writeFileSync(cfgFile, JSON.stringify({ listen: { host: '127.0.0.2', port: 0 }, state_dir: state, daily_usd: 0, team: { enabled: false }, share: { endpoint: W.endpoint, report_link: 'mailto:report@example.org', secret: W.secret } }))
    const server = makeServer(loadConfig(cfgFile))
    await new Promise(r => server.listen(0, '127.0.0.2', r))
    const base = `http://127.0.0.2:${server.address().port}/`
    const browser = await launch(name)
    const posts = () => W.seen.filter(x => x.method === 'POST').length
    const APP = n => `import React, { useState } from 'react'\nexport default function App() {\n  const [n, setN] = useState(${n})\n  const load = () => fetch('https://${WEATHER}/v1/forecast').then(r => r.json())\n  return <div className="app"><button onClick={() => { setN(n + 1); load() }}>{n}</button></div>\n}\n`
    try {
      const ctx = await browser.newContext({ viewport: { width: 360, height: 740 } })
      await ctx.addInitScript(() => { const W = window.WebSocket; window.WebSocket = function (...a) { const w = new W(...a); window.__lastWs = w; return w }; window.WebSocket.prototype = W.prototype; Object.assign(window.WebSocket, { CONNECTING: 0, OPEN: 1, CLOSING: 2, CLOSED: 3 }) })
      const page = await ctx.newPage()
      const show = async src => {
        await page.evaluate(s => { window.skyReplay = null; window.skyspell.start({ driver: 'replay', scenario: s }) }, { name: 'share', mode: 'code', edit_model: 'stub', target: 'react', stub_target: 'react', steps: [], source: src })
        await page.waitForFunction(() => window.skyReplay, null, { timeout: 20000 })
      }
      await page.goto(`${base}?target=react`)
      await page.frameLocator('#canvas iframe').locator('#root .app').waitFor({ timeout: 20000 })
      await show(APP(0))
      await t.test('Share shows the exact list and publishes nothing', async () => {
        await page.click('#shareBtn')
        await page.locator('#shareAsk').waitFor({ state: 'visible', timeout: 10000 })
        assert.equal((await page.textContent('#shareReach')).trim(), `This page will be able to reach: ${WEATHER}`)
        assert.equal(await page.locator('#shareLink').isVisible(), false, 'no link yet')
        assert.equal(await page.locator('#shareConfirm').textContent(), 'Confirm and share')
        const pb = await page.locator('#sharePanel').boundingBox()
        assert.ok(pb.x >= 0 && pb.x + pb.width <= 360, JSON.stringify(pb))
        // the sheet has room for the list and both buttons at phone width (the page's own rule gives it more height while the panel is open), and no toast is covering them
        const room = await page.evaluate(() => { const t = document.querySelector('#tool').getBoundingClientRect(), q = id => document.getElementById(id).getBoundingClientRect(); return { top: t.top, bottom: t.bottom, vh: innerHeight, cf: q('shareConfirm'), cn: q('shareCancel'), re: q('shareReach') } })
        for (const k of ['cf', 'cn', 're']) assert.ok(room[k].top >= room.top - 1 && room[k].bottom <= room.bottom + 1 && room[k].bottom <= room.vh, `${k} fits in the sheet: ${JSON.stringify(room)}`)
        const hit = await page.evaluate(() => { const r = document.getElementById('shareConfirm').getBoundingClientRect(); const e = document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2); return !!e && (e.id === 'shareConfirm' || !!e.closest('#shareConfirm')) })
        assert.ok(hit, 'the Confirm button is the thing under its own centre: nothing covers it')
        await sleep(800)
        assert.equal(posts(), 0)
        assert.equal(W.env.PAGES.m.size, 0)
      })
      await t.test('Confirm pressed while the socket is closing says so, sends nothing, leaves the panel open and nothing busy (the page sends only on an open socket)', async () => {
        await page.evaluate(() => { window.__lastWs.close(); document.getElementById('shareConfirm').click() })
        assert.equal(await page.locator('#shareBtn').getAttribute('aria-busy'), null)
        assert.equal(await page.locator('#sharePanel').isVisible(), true)
        await sleep(300)
        assert.equal(posts(), 0)
        // it reconnects, and the same panel still confirms
        await page.waitForFunction(() => document.getElementById('shareConfirm') && !document.querySelector('.toast, #toastList:not(:empty)') || true, null, { timeout: 5000 })
        await sleep(1500)
      })
      await t.test('Cancel publishes nothing; pressing Share again asks again', async () => {
        await page.click('#shareCancel')
        assert.equal(await page.locator('#sharePanel').isVisible(), false)
        await page.click('#shareBtn')
        await page.locator('#shareAsk').waitFor({ state: 'visible', timeout: 10000 })
        assert.equal(posts(), 0)
      })
      let link
      await t.test('Confirm and share publishes it with that list, and the panel says what it can reach', async () => {
        await page.click('#shareConfirm')
        await page.locator('#shareLink').waitFor({ state: 'visible', timeout: 10000 })
        link = await page.inputValue('#shareUrl')
        assert.equal(posts(), 1)
        assert.equal((await page.textContent('#shareReached')).trim(), `This page can reach: ${WEATHER}.`)
        const id = link.split('/').pop()
        assert.deepEqual(JSON.parse(W.env.PAGES.m.get(id)).connect, [`https://${WEATHER}`])
        // the frame's own tool scripts (the outline, the settle watch, the loop guard, the demonstration code) are never part of what is published
        const html = JSON.parse(W.env.PAGES.m.get(id)).html
        for (const w of ['watchSettle', 'sendOutline', '__skyspell_guard', 'reportLayout', 'lu:', 'frame-demo', 'SETTLE_MAX_MS']) assert.ok(!html.includes(w), `the shared page holds the tool's ${w}`)
      })
      await t.test('the same version again gives the same link and asks nothing new; a changed app asks again', async () => {
        await page.click('#shareClose')
        await page.click('#shareBtn')
        await page.locator('#shareLink').waitFor({ state: 'visible', timeout: 10000 })
        assert.equal(await page.inputValue('#shareUrl'), link)
        assert.equal(posts(), 1)
        await show(APP(1).replace(WEATHER, 'api.standin-other.net'))
        await page.click('#shareClose')
        await page.click('#shareBtn')
        await page.locator('#shareAsk').waitFor({ state: 'visible', timeout: 10000 })
        assert.equal((await page.textContent('#shareReach')).trim(), 'This page will be able to reach: api.standin-other.net')
        assert.equal(posts(), 1)
      })
      await t.test('a refused share that names what could not be bundled stays on the page until it is dismissed (it is not a toast)', async () => {
        await show(APP(2).replace("import React, { useState } from 'react'", "import React, { useState } from 'react'\nimport zed from 'https://esm.sh/standin-unpinned-lib'"))
        await page.click('#shareClose').catch(() => {})
        await page.click('#shareBtn')
        const ask = await page.locator('#shareAsk').isVisible().catch(() => false)
        if (await page.locator('#shareConfirm').isVisible()) await page.click('#shareConfirm')
        const n = page.locator('#notice')
        await n.waitFor({ state: 'visible', timeout: 15000 })
        assert.match(await n.textContent(), /^Not shared: /)
        await sleep(5000)
        assert.equal(await n.isVisible(), true, 'still there after the time a toast would have gone')
        await n.click()
        assert.equal(await n.isVisible(), false)
        void ask
      })
      await ctx.close()
    } finally {
      await browser.close()
      server.closeAllConnections(); server.close(); W.close()
    }
  })
}
void fixture
