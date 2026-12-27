// Replays: how a shared app was made, played as a short time-lapse at /r/<id> beside the app's own page (/s/<id>). The
// owner chooses what goes in (the tool's Share, "Include a replay"): versions of the app, the words that led to each
// change as captions, and the start and end. Only that is sent here; the session's transcript never is.
//
// A replay is one self-contained document: the player (the script below, written here, never sent by the tool), the
// replay's data, and nothing loaded from anywhere. Each version of the app runs in its own frame, made from the data
// (srcdoc) with sandbox="allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox" (worker.mjs sandboxFlags): an
// opaque origin, so no storage. The frames inherit the document's policy (replayCsp): connect-src only the https sites the
// owner confirmed when sharing, else none (no fetch, XHR, WebSocket or beacon elsewhere), form-action 'none', frame-src 'none' (a frame
// cannot be navigated anywhere; srcdoc frames still load), no popups or top navigation (the sandbox), and the guard
// script (worker.mjs GUARD) first in every version, as on a shared page. The player itself makes no request: the same
// policy holds it, and it only builds frames from the data it carries.
//
// The data (version 1), as the tool sends it:
//   { v: 1, title?, parts: [string], versions: [[part index...]], timeline: [{ t, version }], captions: [{ t, text, who }],
//     tracks?: {} }
//   parts      pieces of HTML; a version is its parts joined, so what every version shares (the libraries an app
//              inlines) is sent and kept once
//   timeline   when each version came on screen, in ms of the session's real time from the start, in order
//   captions   what was said or typed, at its real time: who is "user" or "assistant"
//   tracks     kept for later kinds of track (a timed audio track, say): a player that does not
//              know one ignores it, so a replay published now plays the same once there are more
// The player compresses the real time (a gap is capped, and the whole is fitted to about 30 to 60 seconds) and ends
// on the last version, live and usable.
import { GUARD, SCRIPT_HOSTS, SHARED_HOSTS, sandboxFlags, connectSrc, MAKE_CLEAN_SRC, sanitizeConnect } from './worker.mjs'

// the most a replay's data may be, as sent (the JSON, in bytes); one Workers KV value holds it (25 MiB is KV's limit)
export const REPLAY_MAX_BYTES = 8 * 1024 * 1024
export const LIMITS = { versions: 300, parts: 6000, timeline: 600, captions: 600, caption: 280, title: 80 }

const oneLine = (s, n) => String(s ?? '').replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n)
const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]))
const int = (x, max) => Number.isInteger(x) && x >= 0 && x <= max
const MAX_T = 400 * 24 * 3600 * 1000   // (an app kept going over a year of sessions is still one replay)

// the data as it may be kept and played: { replay } or { error }. Only what the player reads is kept (and tracks, empty
// until a kind of track is known here); a caption is one line of at most LIMITS.caption characters.
export function checkReplay(b) {
  if (!b || typeof b !== 'object' || Array.isArray(b)) return { error: 'a replay is an object' }
  if (b.v !== 1) return { error: 'unknown replay version' }
  const { parts, versions, timeline, captions = [] } = b
  if (!Array.isArray(parts) || !parts.length || parts.length > LIMITS.parts || !parts.every(p => typeof p === 'string')) return { error: 'parts: a list of strings' }
  if (!Array.isArray(versions) || !versions.length || versions.length > LIMITS.versions) return { error: `versions: 1 to ${LIMITS.versions}` }
  for (const v of versions) if (!Array.isArray(v) || !v.length || v.length > 400 || !v.every(i => int(i, parts.length - 1))) return { error: 'a version is a list of part indexes' }
  if (!Array.isArray(timeline) || !timeline.length || timeline.length > LIMITS.timeline) return { error: `timeline: 1 to ${LIMITS.timeline} steps` }
  let last = 0
  for (const s of timeline) {
    if (!s || !int(s.t, MAX_T) || !int(s.version, versions.length - 1) || s.t < last) return { error: 'timeline: { t, version } in order' }
    last = s.t
  }
  if (!Array.isArray(captions) || captions.length > LIMITS.captions) return { error: `captions: at most ${LIMITS.captions}` }
  const caps = []
  for (const c of captions) {
    if (!c || !int(c.t, MAX_T) || typeof c.text !== 'string') return { error: 'a caption is { t, text, who }' }
    const text = oneLine(c.text, LIMITS.caption)
    if (text) caps.push({ t: c.t, text, who: c.who === 'assistant' ? 'assistant' : 'user' })
  }
  caps.sort((a, x) => a.t - x.t)
  // connects: what each version may reach (the sites it used), one list of https origins per version; a version may never reach
  // more than the shared page's confirmed list, which the Worker intersects it with when it serves the replay
  let connects
  if (b.connects !== undefined) {
    if (!Array.isArray(b.connects) || b.connects.length !== versions.length) return { error: 'connects: one list per version' }
    connects = []
    for (const l of b.connects) { const c = sanitizeConnect(l); if (c.error) return { error: c.error }; connects.push(c.connect) }
  }
  return { replay: { v: 1, title: oneLine(b.title, LIMITS.title), parts, versions, timeline: timeline.map(s => ({ t: s.t, version: s.version })), captions: caps, ...(connects ? { connects } : {}), tracks: {} } }
}

// The replay page's policy. The versions' frames inherit it (srcdoc), so it lets in what a shared app may load (its own
// address, where the files bundled with the replay are, inline script and eval) and nothing else: no frame address, no form,
// no worker; sandboxed, so the page and every frame in it have an opaque origin and no storage; framed by no one. connect is the
// shared page's confirmed list, the most any version may reach: each version's own list (what it used) is put into the version
// by the player. (The player itself writes markup into frames, so Trusted Types are required by each version's own policy, not
// here.) preview: the owner's preview on the tool, where nothing has been bundled and the libraries load from their hosts.
export function replayCsp(connect = [], { preview = false } = {}) {
  return [
    `sandbox ${sandboxFlags(false)}`,
    "default-src 'none'",
    `script-src 'unsafe-inline' 'unsafe-eval' ${preview ? SCRIPT_HOSTS.join(' ') : "'self'"}`,
    `style-src 'unsafe-inline' ${preview ? SCRIPT_HOSTS.join(' ') : "'self'"}`,
    `img-src data: blob: ${preview ? SHARED_HOSTS.join(' ') : "'self'"}`,
    `media-src data: blob: ${preview ? SHARED_HOSTS.join(' ') : "'self'"}`,
    `font-src data: ${preview ? SCRIPT_HOSTS.join(' ') : "'self'"}`,
    `connect-src ${connectSrc(connect)}`,
    "frame-src 'none'",
    "child-src 'none'",
    "worker-src 'none'",
    "manifest-src 'none'",
    "object-src 'none'",
    "form-action 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
  ].join('; ')
}

// data inside <script type="application/json">: no "<" at all, so nothing in it can end the element
const jsonIn = o => JSON.stringify(o).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')

// The player. It runs only in this page, on the data above; every frame it makes is sandboxed and gets the guard first.
const PLAYER = String.raw`(() => {
  'use strict';
  const D = JSON.parse(document.getElementById('replay-data').textContent);
  const GUARD = D.guard;
  const $ = id => document.getElementById(id);
  const stage = $('stage'), capEl = $('cap'), endEl = $('end'), playBtn = $('play'), scrub = $('scrub'), ticks = $('ticks'), speedBtn = $('speed'), timeEl = $('time');
  const still = matchMedia('(prefers-reduced-motion: reduce)');
  const R = D.replay, versions = R.versions, parts = R.parts;
  const clean = new Function('return (' + D.makeClean + ')')()(Reflect.apply, String.prototype.charCodeAt, String.prototype.slice).clean;
  // a version: its markup cleaned, then (first, before any script) its own policy, which only narrows the page's: the sites it used
  // may be reached and no others, and every string that becomes markup or script goes through the guard's Trusted Types policy
  const html = v => {
    const h = clean(versions[v].map(i => parts[i]).join(''));
    const list = (R.connects && R.connects[v]) || [];
    const meta = '<meta http-equiv="Content-Security-Policy" content="connect-src ' + (list.length ? list.join(' ') : "'none'") + "; require-trusted-types-for 'script'; trusted-types default" + '">';
    const d = /^\uFEFF?\s*<!doctype[^>]*>/i.exec(h);
    const at = d ? d[0].length : 0;
    return h.slice(0, at) + meta + '<scr' + 'ipt>' + GUARD + '</scr' + 'ipt>' + h.slice(at);
  };

  // ---- the session's real time, compressed: every change and every caption is a beat; the gap between two beats is
  // capped, kept long enough to see a version or read a caption, and the whole fitted to about 30 to 60 seconds ----
  const words = s => s.split(/\s+/).filter(Boolean).length;
  const readMs = c => Math.min(4200, Math.max(1500, 400 + words(c.text) * 280));
  const beats = R.timeline.map(s => ({ t: s.t, v: s.version })).concat(R.captions.map((c, i) => ({ t: c.t, c: i })))
    .sort((a, b) => a.t - b.t || (a.c == null) - (b.c == null));
  const CAP = 4000, MIN_V = 1100, MIN_C = 900;
  const gaps = beats.map((b, k) => k === 0 ? 0 : Math.max(Math.min(beats[k].t - beats[k - 1].t, CAP), beats[k - 1].c != null ? MIN_C : MIN_V));
  // a caption stays up until the next one: that is at least its reading time
  let lastCap = -1;
  for (let k = 0; k < beats.length; k++) {
    if (beats[k].c == null) continue;
    if (lastCap >= 0) {
      let between = 0; for (let j = lastCap + 1; j <= k; j++) between += gaps[j];
      const need = readMs(R.captions[beats[lastCap].c]);
      if (between < need) gaps[k] += need - between;
    }
    lastCap = k;
  }
  let sum = gaps.reduce((a, b) => a + b, 0);
  const LO = 30000, HI = 60000;
  const scale = sum > HI ? HI / sum : sum > 0 && sum < LO ? Math.min(LO / sum, 2.5) : 1;
  const floor = Math.max(120, Math.min(MIN_V, HI / Math.max(1, beats.length)));
  let at = 0;
  const pos = gaps.map((g, k) => (at += k === 0 ? 0 : Math.max(g * scale, scale < 1 ? floor : 0)));
  const TAIL = 1800;
  const total = (pos[pos.length - 1] || 0) + TAIL;
  const vBeats = beats.map((b, k) => ({ ...b, p: pos[k] })).filter(b => b.v != null);
  const cBeats = beats.map((b, k) => ({ ...b, p: pos[k] })).filter(b => b.c != null);
  const lastV = vBeats[vBeats.length - 1].v;
  // what is on screen at a point: the newest version that has come (the first one before it comes), and the caption
  // that is up
  const versionAt = p => { let v = vBeats[0].v; for (const b of vBeats) { if (b.p <= p) v = b.v; else break; } return v; };
  const captionAt = p => {
    let cur = null;
    for (let i = 0; i < cBeats.length; i++) {
      const b = cBeats[i];
      if (b.p > p) break;
      const next = cBeats[i + 1];
      const firstV = vBeats.find(x => x.p >= b.p);
      const until = Math.min(next ? next.p : Infinity, Math.max(b.p + readMs(R.captions[b.c]), firstV ? firstV.p + 1500 : 0));
      if (p < until) cur = R.captions[b.c];
    }
    return cur;
  };

  // ---- one sandboxed frame per version, made when it is needed (the next one a little before), at most three kept ----
  const frames = new Map();
  let shown = -1;
  function frameFor(v) {
    let f = frames.get(v);
    if (f) { frames.delete(v); frames.set(v, f); return f; }
    f = document.createElement('iframe');
    f.setAttribute('sandbox', D.flags);
    f.setAttribute('allow', '');
    f.setAttribute('referrerpolicy', 'no-referrer');
    f.setAttribute('tabindex', '-1');
    f.title = 'The app, version ' + (v + 1) + ' of ' + versions.length;
    f.className = 'v';
    f.loaded = false;
    f.addEventListener('load', () => { f.loaded = true; if (want === v) setTimeout(() => show(v), 80); }, { once: true });
    f.srcdoc = html(v);
    stage.prepend(f);
    frames.set(v, f);
    for (const [k, old] of frames) { if (frames.size <= 3) break; if (k !== v && k !== shown && k !== want) { old.remove(); frames.delete(k); } }
    return f;
  }
  let want = -1;
  function show(v) {
    const f = frames.get(v);
    if (!f || !f.loaded || want !== v) return;
    for (const [k, g] of frames) g.classList.toggle('on', k === v);
    shown = v;
    stage.dataset.version = String(v + 1);
  }
  function setVersion(v) {
    if (want === v) return;
    want = v;
    const f = frameFor(v);
    if (f.loaded) show(v);
  }

  // ---- the clock: play, pause, scrub, speed; at the end the last version is live and the links show ----
  let p = 0, playing = false, last = 0, speed = 1, live = false;
  const SPEEDS = [1, 2, 0.5];
  const clock = ms => { const s = Math.round(ms / 1000); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); };
  scrub.max = String(Math.round(total));
  for (const b of vBeats) {
    const i = document.createElement('i');
    i.style.left = (100 * b.p / total) + '%';
    ticks.append(i);
  }
  function render() {
    setVersion(live ? lastV : versionAt(p));
    const c = live ? null : captionAt(p);
    if (c) {
      capEl.hidden = false;
      capEl.dataset.who = c.who;
      capEl.querySelector('.who').textContent = c.who === 'assistant' ? 'Reply' : '';
      capEl.querySelector('.txt').textContent = c.text;
    } else capEl.hidden = true;
    scrub.value = String(Math.round(p));
    scrub.setAttribute('aria-valuetext', clock(p) + ' of ' + clock(total));
    timeEl.textContent = clock(p) + ' / ' + clock(total);
    endEl.hidden = !live;
    stage.classList.toggle('live', live);
    document.body.classList.toggle('playing', playing);
  }
  function setPlaying(on) {
    playing = on;
    playBtn.setAttribute('aria-label', on ? 'Pause' : 'Play');
    playBtn.title = on ? 'Pause (Space)' : 'Play (Space)';
    if (on) { if (live || p >= total) { p = 0; live = false; } last = performance.now(); requestAnimationFrame(tick); }
    render();
  }
  function tick(now) {
    if (!playing) return;
    p += (now - last) * speed; last = now;
    if (p >= total) { p = total; playing = false; live = true; setPlaying(false); return; }
    render();
    // the next version is made a little before it is needed
    const next = vBeats.find(b => b.p > p);
    if (next && next.p - p < 2500 * speed) frameFor(next.v);
    requestAnimationFrame(tick);
  }
  playBtn.onclick = () => setPlaying(!playing);
  $('again').onclick = () => { p = 0; live = false; setPlaying(true); };
  scrub.oninput = () => { p = Number(scrub.value); live = p >= total; render(); };
  speedBtn.onclick = () => { speed = SPEEDS[(SPEEDS.indexOf(speed) + 1) % SPEEDS.length]; speedBtn.textContent = (speed === 0.5 ? '\u00bd' : speed) + '\u00d7'; speedBtn.setAttribute('aria-label', 'Speed ' + speedBtn.textContent); };
  addEventListener('keydown', e => { if ((e.key === ' ' || e.key === 'k') && e.target === document.body) { e.preventDefault(); setPlaying(!playing); } });
  window.replay = { total, beats: vBeats.length, captions: cBeats.length, state: () => ({ p, playing, live, shown, want, frames: frames.size }), seek: x => { p = Math.max(0, Math.min(total, x)); live = p >= total; render(); }, end: () => { p = total; live = true; setPlaying(false); } };
  render();
  // it plays by itself, unless the browser asks for less motion: then it waits for Play
  if (!still.matches) setPlaying(true);
})();`

const STYLE = `
:root { color-scheme: light dark; --bg: #f6f7f9; --ink: #1d2430; --muted: #5b6475; --line: #e3e6ec; --chip: rgba(20, 22, 26, .78); --accent: #2563eb; }
@media (prefers-color-scheme: dark) { :root { --bg: #111317; --ink: #e8ebf1; --muted: #a3abba; --line: #2c2f36; --chip: rgba(0, 0, 0, .78); --accent: #7aa2ff; } }
html, body { margin: 0; height: 100%; background: var(--bg); }
body { display: flex; flex-direction: column; height: 100dvh; font: 14px/1.35 system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; color: var(--ink); }
.top { flex: none; display: flex; align-items: center; gap: 10px; min-height: 40px; padding: 0 12px; border-bottom: 1px solid var(--line); }
.top h1 { flex: 1 1 auto; min-width: 0; margin: 0; font-size: 14px; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.top a { flex: none; color: var(--accent); font-weight: 600; text-decoration: none; padding: 10px 0; }
.stage { position: relative; flex: 1 1 auto; min-height: 0; overflow: hidden; background: #fff; }
.stage iframe.v { position: absolute; inset: 0; width: 100%; height: 100%; border: 0; display: block; background: #fff; opacity: 0; pointer-events: none; transition: opacity .25s ease; }
.stage iframe.v.on { opacity: 1; }
.stage.live iframe.v.on { pointer-events: auto; }
.cap { position: absolute; left: 10px; right: 10px; bottom: 12px; z-index: 2; margin: 0 auto; max-width: 640px; box-sizing: border-box; padding: 9px 12px; border-radius: 12px;
  background: var(--chip); color: #fff; font-size: 15px; line-height: 1.35; box-shadow: 0 4px 16px rgba(0, 0, 0, .35); pointer-events: none; }
.cap[hidden], .end[hidden] { display: none; }
.cap .who:empty { display: none; }
.cap .who { display: block; font-size: 11px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase; opacity: .75; }
.cap[data-who="assistant"] { background: rgba(37, 99, 235, .85); font-size: 13px; }
.end { flex: none; display: flex; align-items: center; gap: 8px; padding: 8px 12px; border-top: 1px solid var(--line); }
.end p { flex: 1 1 0; min-width: 0; margin: 0; color: var(--muted); }
.end a, .end button { font: inherit; font-weight: 700; min-height: 40px; padding: 0 12px; border-radius: 10px; display: inline-flex; white-space: nowrap; align-items: center; cursor: pointer; text-decoration: none; }
.end a { background: var(--accent); color: #fff; border: 0; }
.end button { background: transparent; color: var(--ink); border: 1px solid var(--line); }
.ctl { flex: none; display: flex; align-items: center; gap: 8px; padding: 6px 10px calc(6px + env(safe-area-inset-bottom)); border-top: 1px solid var(--line); }
.ctl button { flex: none; width: 44px; height: 44px; border-radius: 50%; border: 1px solid var(--line); background: transparent; color: var(--ink); font: 700 14px/1 system-ui, sans-serif; cursor: pointer; display: grid; place-items: center; padding: 0; }
.ctl button:focus-visible, .end a:focus-visible, .end button:focus-visible, .scrub:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
.ctl svg { width: 20px; height: 20px; fill: currentColor; }
.ctl .pause, body.playing .ctl .play { display: none; }
body.playing .ctl .pause { display: block; }
.track { position: relative; flex: 1 1 auto; min-width: 0; height: 44px; display: flex; align-items: center; }
.scrub { width: 100%; margin: 0; accent-color: var(--accent); }
.ticks { position: absolute; left: 8px; right: 8px; top: 50%; height: 0; pointer-events: none; }
.ticks i { position: absolute; top: 7px; width: 2px; height: 7px; margin-left: -1px; background: var(--muted); border-radius: 1px; }
.time { flex: none; min-width: 74px; text-align: right; font-variant-numeric: tabular-nums; color: var(--muted); font-size: 12px; }
@media (prefers-reduced-motion: reduce) { .stage iframe.v { transition: none; } }
`

// the replay page: a title line, the stage (the version frames and the caption over them), the end strip, the controls
export function replayPage({ title = '', appLink = '', makeLink = '', replay }) {
  const t = esc(replay.title || title || 'App')
  const data = jsonIn({ replay, guard: GUARD, flags: sandboxFlags(false), makeClean: MAKE_CLEAN_SRC })
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<link rel="icon" href="data:,">
<title>${t}: how it was made</title>
<style>${STYLE}</style>
</head>
<body>
<header class="top"><h1>${t}: how it was made</h1>${appLink ? `<a href="${esc(appLink)}">Open the app</a>` : ''}</header>
<div class="stage" id="stage" aria-label="The app as it was made"><p class="cap" id="cap" aria-live="polite" hidden><span class="who"></span><span class="txt"></span></p></div>
<div class="end" id="end" hidden><p>Done. Try it.</p>${makeLink ? `<a href="${esc(makeLink)}" target="_blank" rel="noopener noreferrer">Make your own</a>` : ''}<button id="again" type="button">Watch again</button></div>
<div class="ctl">
<button id="play" type="button" aria-label="Play" title="Play (Space)"><svg class="play" viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5v14l11-7z"/></svg><svg class="pause" viewBox="0 0 24 24" aria-hidden="true"><path d="M7 5h4v14H7zM13 5h4v14h-4z"/></svg></button>
<div class="track"><input class="scrub" id="scrub" type="range" min="0" max="1000" step="10" value="0" aria-label="Position in the replay"><div class="ticks" id="ticks" aria-hidden="true"></div></div>
<button id="speed" type="button" aria-label="Speed 1×" title="Speed">1×</button>
<span class="time" id="time" aria-hidden="true">0:00</span>
</div>
<noscript><p style="padding:12px">The replay needs JavaScript. ${appLink ? `<a href="${esc(appLink)}">Open the app</a> instead.` : ''}</p></noscript>
<script type="application/json" id="replay-data">${data}</script>
<script>${PLAYER}</script>
</body>
</html>
`
}
