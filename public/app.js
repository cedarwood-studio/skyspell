// The tool page: the toolbar, the socket to the server, and the live session (a voice model or a scripted replay).
// The app itself runs in the sandboxed frame (code.js renders each version the server sends); everything a request
// changes is done on the server, through the hub.
import { createCodeMode } from './code.js'
import { zip } from './zip.js'
import { createActivity } from './activity.js'
import { createDemo } from './demo.js'
import { createToasts } from './toasts.js'
import { tipText, micUnsupported, micProblem, ended, mbText, isImage, isTextFile } from './page-words.js'
import { createLayout } from './layout.js'
import { createWork } from './work.js'
import { createSavedMenu } from './saved-menu.js'
import { createSharePanel } from './share-panel.js'

const $ = id => document.getElementById(id)
const now = () => performance.now()
// Settings an earlier version kept in this browser under another prefix move to the current one, once.
try {
  const old = ['l', 'u'].join('') + '-'
  for (const k of Object.keys(localStorage)) if (k.startsWith(old)) { const nk = 'skyspell-' + k.slice(old.length); if (localStorage.getItem(nk) == null) localStorage.setItem(nk, localStorage.getItem(k)); localStorage.removeItem(k) }
} catch {}
const status = t => { $('status').textContent = t }
const activity = createActivity($('activity'), () => drawWork())

// ---------- pointing: on (the default: where the pointer rests and what was clicked are pointed, the app works as usual) or
// off. One toggle. (A stored "manual" from the mode that was removed reads as on.) ----------
let pointMode = 'auto'
try { if (localStorage.getItem('skyspell-point') === 'off') pointMode = 'off' } catch {}
const POINT_WORDS = {
  auto: ['Pointing: on', 'Rest the pointer on a part, or click it, and say "this"; the app keeps working. Press to turn it off.'],
  off: ['Pointing: off', 'Nothing is pointed. Press to turn it on.'],
}
function setPointMode(m) {
  pointMode = m === 'off' ? 'off' : 'auto'
  try { localStorage.setItem('skyspell-point', pointMode) } catch {}
  const b = $('pointBtn'), [name, tip] = POINT_WORDS[pointMode]
  b.dataset.mode = pointMode
  b.setAttribute('aria-pressed', String(pointMode === 'auto'))
  b.setAttribute('aria-label', name)
  b.dataset.title = b.dataset.tip = tip
  b.querySelector('.btn-label').textContent = name
  if (tipFor === b) showTip(b)
  code.setPointMode(pointMode)
}

// ---------- a notice that cannot be missed: why voice or an edit was refused (the daily spending stop, a voice
// model that would not start, ...), with today's spend against the stop when it is about money ----------
// (kind 'budget': a refusal by the daily stop or the outside budget check, said by the server's structured field)
// the next midnight UTC, when the daily stop's count starts over, as a time on the user's own clock
const resetAt = () => { const n = new Date(); return new Date(Date.UTC(n.getUTCFullYear(), n.getUTCMonth(), n.getUTCDate() + 1)).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }) }
async function notice(text, kind = '') {
  $('notice').dataset.kind = kind
  let extra = ''
  if (kind === 'budget') {
    try { const s = await (await fetch('api/status')).json(); extra = ` Spent today: $${(s.spent_today || 0).toFixed(2)} of the $${(+s.daily_usd || 0).toFixed(2)} daily stop. Voice and edits work again at ${resetAt()} your time, when the day's count starts over (midnight UTC), or when the stop is raised in the config.` } catch {}
  }
  const el = $('notice')
  el.textContent = `${text.replace(/^./, c => c.toUpperCase())}.${extra}`.replace(/\.\./g, '.')
  el.hidden = false
}
$('notice').onclick = () => { $('notice').hidden = true }

// Toasts: what a button did, why it cannot act, a link copied, a change that landed. One region outside the tool panel
// (toasts.js; where it sits is in app.css), so it never covers the panel's own controls; each can be dismissed by a press,
// its close button or Escape, and ordinary ones go by themselves. An error stays until it is dismissed. Progress (what the
// editor is doing) is not a toast: it is in the working line under Talk.
const phoneWide = matchMedia('(max-width: 720px)')
const toasts = createToasts({ list: $('toastList'), moreItem: $('toastMoreItem'), status: $('toastStatus'), alert: $('toastAlert') })
function toast(text, ms = 3500, opts = {}) { toasts.show(text, { ms, ...opts }) }

// ---------- the app buttons: everything goes to the server's hub over the socket. They need only that connection,
// never a voice session. A button that cannot act right now looks disabled and says why when pressed; the server
// says how far Undo and Redo reach and whether the app on screen is the approved version ----------
$('pointBtn').onclick = () => setPointMode(pointMode === 'auto' ? 'off' : 'auto')
let ctl = { undo: 0, redo: 0, approved: false }, pressed = null
const OFFLINE = 'Not connected to the server; reconnecting...'
const ACTS = {
  undoBtn: () => (!connId ? OFFLINE : !ctl.undo ? 'Nothing to undo yet; this is the first version.' : ''),
  redoBtn: () => (!connId ? OFFLINE : !ctl.redo ? 'Nothing to redo.' : ''),
  newBtn: () => (!connId ? OFFLINE : ''),
  approveBtn: () => (!connId ? OFFLINE : ''),
  downloadBtn: () => (!connId ? OFFLINE : ''),
  shareBtn: () => (!connId ? OFFLINE : isSharing() ? 'Sharing...' : ''),
}
function drawControls() {
  for (const [id, why] of Object.entries(ACTS)) {
    const b = $(id), w = why()
    b.dataset.title ??= b.title
    b.setAttribute('aria-disabled', String(!!w))
    b.dataset.why = w
    b.dataset.tip = w || b.dataset.title
  }
  const a = $('approveBtn')
  a.classList.toggle('is-approved', ctl.approved)
  a.querySelector('span').textContent = ctl.approved ? 'Approved' : 'Approve'
  a.setAttribute('aria-label', ctl.approved ? 'Approved' : 'Approve')
  if (ctl.approved) a.dataset.tip = 'This version is approved and saved. Press again to save it again.'
  if (tipFor && tipFor.dataset.tip) showTip(tipFor)
}
// The action buttons are icons: each has its name for a screen reader (aria-label) and a tooltip, shown on hover and on
// keyboard focus, above the button and inside the window; it says why a button cannot act when it cannot. (Their
// title moves here, so no second tooltip from the browser shows over it.)
let tipFor = null
function showTip(b) {
  const tip = $('tip')
  tipFor = b
  tip.textContent = tipText(b)
  if (!tip.textContent) return hideTip()
  tip.hidden = false
  const r = b.getBoundingClientRect(), t = tip.getBoundingClientRect()
  const x = Math.max(6, Math.min(innerWidth - t.width - 6, r.left + r.width / 2 - t.width / 2))
  const y = r.top - t.height - 6 >= 4 ? r.top - t.height - 6 : r.bottom + 6
  Object.assign(tip.style, { left: `${Math.round(x)}px`, top: `${Math.round(y)}px` })
}
function hideTip() { tipFor = null; $('tip').hidden = true }
for (const b of document.querySelectorAll('.actions .btn, #addBtn')) {
  b.dataset.title ??= b.title
  b.dataset.tip ??= b.title
  b.removeAttribute('title')
  b.addEventListener('pointerenter', e => { if (e.pointerType === 'mouse') showTip(b) })
  b.addEventListener('pointerleave', hideTip)
  b.addEventListener('focus', () => { if (b.matches(':focus-visible')) showTip(b) })
  b.addEventListener('blur', hideTip)
  b.addEventListener('pointerdown', hideTip)
}
addEventListener('keydown', e => { if (e.key === 'Escape') hideTip() })
function act(id, fn) {
  $(id).onclick = () => {
    const why = $(id).dataset.why
    if (why) { toast(why); if (!connId) reconnectNow(); return }
    fn()
  }
}
const press = name => { pressed = { name, at: Date.now() }; send({ type: 'call', name }) }
act('undoBtn', () => press('undo'))
act('redoBtn', () => press('redo'))
act('newBtn', () => press('new'))
act('approveBtn', () => press('approve'))
act('downloadBtn', () => send({ type: 'download' }))

// ---------- Share: the app on screen at a link anyone can open (when the server has sharing set up). Only this press
// publishes; the server answers with the link, the same one for the same version. Shared links are listed under More,
// each with Unshare ----------
// (connId, sockUp and kindLabel are declared further down: reached when a handler runs, never while this is made)
const { isSharing, endSharing, isShareOn, setShareOn, shareAsk, shareDone, drawShared, sharedList, showReplayLink, replayDraft } =
  createSharePanel({ $, send, toast, notice, drawControls, act, OFFLINE, connId: () => connId, sockUp: () => sockUp(), kindLabel: id => kindLabel(id) })
// what a pressed button did, said where it is seen; Approve also shows a burst of sparkles (a check mark when the
// browser asks for less motion), and a failure says so
function pressedResult(m) {
  // (a result ends what the editor said it was doing)
  if (/^(build|quick_edit|edit|escalate|demo_fix|land|undo|redo|new)$/.test(m.name) && !m.detail?.pending) clearNote()
  if (m.name === 'approve' && !m.duplicate) {
    if (m.ok) { sparkle($('approveBtn')); toast('Approved: this version is saved.') }
    else notice(`Approve did not save: ${String(m.summary || 'no reason given').split('\n')[0]}`)
  }
  // with no voice session, a change that lands (a build still running when Talk was stopped, a background job) is
  // said here too, as the voice would have said it
  if (!voiceLive && !live && /^(build|quick_edit|edit|land)$/.test(m.name) && !m.duplicate) toast(String(m.summary || '').split('\n')[0].slice(0, 200), 6000, m.ok ? {} : { kind: 'error' })
  if (!pressed || pressed.name !== m.name) return
  pressed = null
  if (m.name !== 'approve') toast(String(m.summary || '').split('\n')[0].replace(/^Done: /, '') || (m.ok ? 'Done.' : 'Not done.'), 3500, m.ok ? {} : { kind: 'error' })
}
function sparkle(btn) {
  const r = btn.getBoundingClientRect()
  const layer = document.createElement('div')
  layer.className = 'sparkles'
  layer.setAttribute('aria-hidden', 'true')
  Object.assign(layer.style, { left: `${r.left + r.width / 2}px`, top: `${r.top + r.height / 2}px` })
  const check = document.createElement('i'); check.className = 'spark-check'; check.textContent = '\u2713'
  layer.append(check)
  if (!matchMedia('(prefers-reduced-motion: reduce)').matches) {
    const n = 18
    for (let i = 0; i < n; i++) {
      const s = document.createElement('i')
      const a = (i / n) * Math.PI * 2 + Math.random() * 0.4, d = 44 + Math.random() * 36
      s.className = `spark spark-${i % 3}`
      s.style.setProperty('--dx', `${Math.round(Math.cos(a) * d * 1.6)}px`)
      s.style.setProperty('--dy', `${Math.round(Math.sin(a) * d)}px`)
      s.style.setProperty('--delay', `${Math.round(Math.random() * 120)}ms`)
      layer.append(s)
    }
  } else layer.classList.add('still')
  document.body.append(layer)
  window.skySparkled = (window.skySparkled || 0) + 1
  setTimeout(() => layer.remove(), 1400)
}
// the app as a file: the HTML file alone, or a zip of it and the source file (App.jsx, app.js) where the kind has one
function saveFiles(m) {
  const files = Array.isArray(m.files) ? m.files.filter(f => f && typeof f.name === 'string' && typeof f.text === 'string') : []
  if (!files.length) return
  const base = `app-${String(m.target).replace(/[^a-z]/g, '')}-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '-')}`
  const one = files.length === 1
  const blob = one ? new Blob([files[0].text], { type: 'text/html' }) : new Blob([zip(files.map(f => ({ name: f.name.replace(/[^\w.-]/g, '_'), text: f.text })))], { type: 'application/zip' })
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(blob), download: `${base}.${one ? 'html' : 'zip'}` })
  document.body.append(a); a.click(); a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 10000)
  status(`Downloaded ${a.download}${one ? '' : ` (${files.map(f => f.name).join(' and ')})`}.`)
}

// ---------- the socket: one per page, always open; it carries the live session, the app's versions and replays ----------
// A phone browser drops it when the tab goes to the background (picking a photo is enough) and may reload the tab. The
// page reconnects on its own: after a drop (500 ms, doubling to 8 s), and at once when the tab comes back to the
// foreground, the window gets the focus or the network comes back; a socket that looks open then is asked for a pong
// and replaced if none comes. It names its resume token (kept for this tab), so the server gives it back its
// connection: the app, Undo, a background job still running and the voice session (Talk stays on through a drop).
// A socket can look open and be dead (a phone that changed networks): while the page is in view it is asked for a pong
// every HEARTBEAT_MS, and at once when the microphone's audio piles up unsent. The heartbeat's pong may take a while on
// a slow phone link (HEARTBEAT_PONG_MS): a socket replaced for being slow cancels a change being made.
const HEARTBEAT_MS = window.skyHeartbeatMs || 15000, PONG_MS = window.skyPongMs || 4000, HEARTBEAT_PONG_MS = window.skyHeartbeatPongMs || 10000
let ws = null, wsOpen = false, retry = 500, retryTimer = 0, pingTimer = 0, connNoticeTimer = 0
// (a socket asked to close is closing until its close event: wsOpen is still true then, and a send on it throws; the audio
// worklet sends every few milliseconds, so it hit that window and the page reported an error)
const sockUp = () => wsOpen && ws?.readyState === WebSocket.OPEN
function send(m) { if (sockUp()) ws.send(JSON.stringify(m)) }
function connect() {
  clearTimeout(retryTimer)
  let token = ''
  try { token = sessionStorage.getItem('skyspell-resume') || '' } catch {}
  const sock = ws = new WebSocket(Object.assign(new URL('api/live', location.href), { protocol: location.protocol === 'https:' ? 'wss:' : 'ws:', search: token ? `?r=${encodeURIComponent(token)}` : '', hash: '' }))
  sock.binaryType = 'arraybuffer'
  sock.onopen = () => { if (ws !== sock) return; wsOpen = true; retry = 500; send({ type: 'hello', target: code.target(), source: code.draft(), voice: voiceWanted(), ...browserLocale() }); tellViewport() }
  sock.onclose = () => { if (ws === sock) lost() }
  sock.onmessage = e => { if (ws !== sock) return; if (typeof e.data !== 'string') return play(e.data); onMessage(JSON.parse(e.data)) }
}
function lost() {
  ws = null; wsOpen = false; connId = ''
  clearTimeout(pingTimer); pingTimer = 0
  activity.clear(); showTeam({ state: 'idle' }); drawControls()
  // Talk on: the microphone stays on here (nothing is sent while the socket is down) and the server keeps the session;
  // when the socket is back the voice goes on by itself, muted if it was (voiceBack in src/server/server.ts). Not back within the
  // time the server keeps it: Talk goes off. A scripted replay stops, as before.
  if (live && liveKind === 'voice') {
    voiceLive = false; talkState('connecting', 'Connection lost. The voice goes on when it is back...')
    // (counted from the first drop: a reconnect that fails again does not start the wait over)
    if (!holdTimer) holdTimer = setTimeout(() => { holdTimer = 0; if (live && !voiceLive) { voiceOff(); status('Voice ended: the connection did not come back in time.') } }, holdMs)
  } else if (live) liveOff()
  clearTimeout(retryTimer); retryTimer = setTimeout(connect, retry); retry = Math.min(retry * 2, 8000)
  // (said only when it is not back at once, so a quick reconnect shows nothing)
  clearTimeout(connNoticeTimer); connNoticeTimer = setTimeout(() => {
    if (connId) return
    notice('Reconnecting to the server...', 'conn')
    // a server started again has a new launch link and does not know this page's cookie: say so instead of reconnecting forever
    fetch('api/status').then(r => { if (r.status === 401 && !connId) { clearTimeout(retryTimer); notice('Skyspell was started again, so this page has no session. Open the new link it printed in the terminal.', 'conn') } }, () => {})
  }, 1500)
}
function reconnectNow(wait = PONG_MS) {
  if (ws && ws.readyState === WebSocket.CONNECTING) return
  if (ws && wsOpen) {
    // it may look open and be dead (the server or the network let it go while the tab slept): a pong, or a new one
    if (pingTimer) return
    send({ type: 'ping' })
    pingTimer = setTimeout(() => { pingTimer = 0; const s = ws; lost(); try { s?.close() } catch {} retry = 500; connect() }, wait)
    return
  }
  retry = 500; connect()
}
addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') reconnectNow() })
addEventListener('pageshow', e => { if (e.persisted) reconnectNow() })
addEventListener('focus', () => reconnectNow())
addEventListener('online', () => reconnectNow())
setInterval(() => { if (wsOpen && document.visibilityState === 'visible') reconnectNow(HEARTBEAT_PONG_MS) }, HEARTBEAT_MS)
// connected (again): the token for next time, the banner gone, the buttons working, a screenshot that waited sent
function connected(m) {
  connId = String(m.id || '')
  if (m.hold_s > 0) holdMs = m.hold_s * 1000
  try { if (m.resume) sessionStorage.setItem('skyspell-resume', String(m.resume)) } catch {}
  if (!m.resumed) { shotGone(); fileGone() }
  clearTimeout(connNoticeTimer)
  if ($('notice').dataset.kind === 'conn') $('notice').hidden = true
  if (isShareOn()) send({ type: 'share.list' })
  if (isSharing()) endSharing()
  drawControls()
  sendPendingShot()
}
function sendPendingShot() { if (pendingUp.length && connId && wsOpen) { const q = pendingUp; pendingUp = []; (async () => { for (const p of q) await (p.text ? uploadText : uploadImage)(p.file, p.via, p.retried) })() } }
const code = createCodeMode({ $, send, status, onImage: (f, via) => addFiles([f], via), onDrag: on => showDropHint(on), connId: () => connId })

// the kind of app: React, Alpine, Hotwire, Preact or Plain HTML; each keeps its own app on the server
function setTarget(t, tell = true) {
  if (![...$('targetSel').options].some(o => o.value === t)) return
  $('targetSel').value = t
  try { localStorage.setItem('skyspell-target', t) } catch {}
  code.setTarget(t)
  if (tell) send({ type: 'target', target: t, source: code.draft() })
}
$('targetSel').onchange = () => setTarget($('targetSel').value)

// ---------- earlier apps: the list is read when the menu is opened; choosing one loads it back, with its kind ----------
const { kindLabel, loadSaved, loadAgain } = createSavedMenu({ $, send, status, isLive: () => live })

// ---------- the Talk button and what it shows: off, connecting, listening (with the microphone's level), a replay
// running, or why it could not start ----------
function talkState(state, text) {
  const b = $('voiceBtn')
  b.dataset.state = state
  b.setAttribute('aria-pressed', String(state === 'listening' || state === 'muted' || state === 'connecting' || state === 'replay'))
  $('talkLabel').textContent = state === 'listening' ? 'Listening' : state === 'muted' ? 'Muted' : state === 'connecting' ? 'Connecting...' : state === 'replay' ? 'Replay running' : 'Talk'
  $('muteBtn').hidden = !(state === 'listening' || state === 'muted')
  $('liveState').textContent = text || { off: 'Not listening', connecting: 'Connecting to the voice model...', listening: 'Listening. Point and speak.', muted: 'Muted: not heard. The work goes on.', replay: 'Playing a scenario.' }[state] || ''
  $('liveState').dataset.state = state
  if (state !== 'listening') $('meterBar').style.width = '0'
}

// ---------- the live session: a voice model (microphone to the server's session), or a scripted replay ----------
// (liveKind: 'voice' or 'replay'; cid: this page's id for the session it asked for, which the server puts on every
// live.* message, so a message about a session the page has let go is not taken for the one it waits for)
let ctx = null, mic = null, node = null, playHead = 0, said = '', live = false
let liveKind = '', cid = '', voiceDriver = '', voiceAsked = false, holdMs = 120000, holdTimer = 0
const driver = () => $('driverSel').value
const newCid = () => Math.random().toString(36).slice(2, 10)
// what the hello tells the server: Talk is on here (its microphone kept through a drop), muted or not
// the browser's own time zone and languages, sent with hello so dates, times and units are the user's (never a lookup of
// where they are; the server checks both)
const browserLocale = () => {
  let zone = ''
  try { zone = Intl.DateTimeFormat().resolvedOptions().timeZone || '' } catch {}
  const locales = (navigator.languages?.length ? [...navigator.languages] : [navigator.language]).filter(l => typeof l === 'string' && l).slice(0, 8)
  return { ...(zone ? { zone: zone.slice(0, 64) } : {}), ...(locales.length ? { locales: locales.map(l => l.slice(0, 35)) } : {}) }
}
const voiceWanted = () => (live && liveKind === 'voice' && voiceAsked ? { driver: voiceDriver, muted, cid } : null)
// Talk: the chosen voice model. A scripted replay (a scenario or a saved session played as if a voice model had made
// its calls) has no control on the page any more; tests and tools start one by name (window.skyspell.replay).
async function voiceOn(asReplay = false, name = '') {
  if (!connId) { status('Not connected to the server; reconnecting. Press Talk again in a moment.'); toast('Not connected to the server; reconnecting. Press Talk again in a moment.'); reconnectNow(); return }
  if (asReplay) {
    if (!name) { status('Pick a scenario.'); return }
    live = true; liveKind = 'replay'; cid = newCid(); talkState('replay')
    send({ type: 'start', driver: 'replay', name, cid })
    return
  }
  if (!driver()) {
    const msg = serverInfo.start?.summary ? `Talk needs a voice key. ${serverInfo.start.can_build ? 'Set GEMINI_API_KEY and start again; typing works meanwhile.' : serverInfo.start.summary}` : 'Could not start: no voice model is configured on the server.'
    talkState('error', msg); status(msg); toast(msg, 8000); return
  }
  const unsupported = micUnsupported()
  if (unsupported) { talkState('error', unsupported); status(unsupported); toast(unsupported, 8000); return }
  talkState('connecting', 'Asking for the microphone...')
  live = true; liveKind = 'voice'; voiceDriver = driver(); voiceAsked = false
  const mine = cid = newCid()
  try { await openMic() }
  catch (e) {
    if (cid !== mine) return
    live = false; liveKind = ''
    const msg = micProblem(e)
    talkState('error', msg); status(msg); toast(msg, 8000); return
  }
  if (cid !== mine || !live) return   // (Talk was pressed off meanwhile)
  talkState('connecting')
  voiceAsked = true
  send({ type: 'start', driver: voiceDriver, cid })
}
// The microphone to the worklet (16-bit PCM at 24 kHz in 100 ms frames). Opened for Talk, and
// opened again in place by the watch below; what it replaces is let go only once the new one is there.
async function openMic() {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true } })
  const c = new AudioContext()
  try { await c.audioWorklet.addModule('worklet.js') } catch (e) { stream.getTracks().forEach(t => t.stop()); c.close(); throw e }
  if (!live || liveKind !== 'voice') { stream.getTracks().forEach(t => t.stop()); c.close(); return }
  const n = new AudioWorkletNode(c, 'down24k')
  c.createMediaStreamSource(stream).connect(n)
  mic?.getTracks().forEach(x => x.stop()); ctx?.close()
  mic = stream; ctx = c; node = n; playHead = 0
  mic.getAudioTracks().forEach(x => { x.enabled = !muted })
  if (c.state === 'suspended') c.resume().catch(() => {})
  lastFrame = now()
  // the level meter: how loud the microphone is, so "listening" is visibly alive
  // (muted: nothing is sent, the track itself is off, and the meter stays empty)
  n.port.onmessage = e => {
    if (node !== n) return
    lastFrame = now()
    if (muted) return
    // audio the socket has not sent yet is never added to: with more than half a second waiting (a congested link,
    // which would deliver it later in a burst the voice vendor refuses), frames are dropped, and after five seconds of
    // that the socket is taken for dead
    if (voiceLive && sockUp()) {
      if (ws.bufferedAmount > 24000) { if (now() - (backlogSince ||= now()) > 5000) { backlogSince = 0; reconnectNow() } }
      else { backlogSince = 0; ws.send(e.data); window.skyAudioSent = (window.skyAudioSent || 0) + 1 }
    }
    const pcm = new Int16Array(e.data); let sum = 0
    for (let i = 0; i < pcm.length; i += 8) sum += (pcm[i] / 32768) ** 2
    if (voiceLive) $('meterBar').style.width = `${Math.min(100, Math.round(Math.sqrt(sum / Math.max(1, pcm.length / 8)) * 400))}%`
  }
}
// The microphone is watched while Talk is on: its worklet sends a frame every 100 ms, muted or not. With the page in view,
// a context the browser suspended is resumed, and a track that ended (or a microphone still quiet after that) is opened
// again; if it is still quiet, the page says so. Each step goes to the server's log in fixed words, so a phone whose
// microphone goes quiet leaves a record of why.
const MIC_QUIET_MS = 2500
let lastFrame = 0, micFix = 0, backlogSince = 0
function watchMic() {
  if (!live || liveKind !== 'voice' || !ctx || document.visibilityState !== 'visible') return
  const track = mic?.getAudioTracks()[0]
  const ended = !track || track.readyState === 'ended'
  if (!ended && now() - lastFrame < MIC_QUIET_MS) { micFix = 0; return }
  const report = event => send({ type: 'mic', event, ctx: ctx?.state || 'none', track: track?.readyState || 'none', track_muted: !!track?.muted })
  window.skyMicFixes = (window.skyMicFixes || 0) + 1
  if (micFix === 0 && !ended && ctx.state !== 'running') { micFix = 1; report('resumed'); lastFrame = now(); ctx.resume().catch(() => {}); return }
  if (micFix <= 1) { micFix = 2; report('reopened'); lastFrame = now(); openMic().catch(e => { report('failed'); notice(`The microphone could not be opened again (${e.name}). Press Talk to stop, then Talk again`) }); return }
  if (micFix === 2) { micFix = 3; report('failed'); notice('The microphone is not giving any sound. Press Talk to stop, then Talk again; if that does not help, reload the page') }
}
setInterval(watchMic, 500)
let voiceLive = false, warning = '', muted = false
// Mute: the microphone's audio stops leaving the browser at its source (its track is switched off and the worklet's
// frames are dropped), the server is told, and everything else goes on: the session, the work, the voice model's speech.
// Unmute is instant. A session muted with nothing running closes when quiet, as any quiet session does.
function setMuted(on) {
  if (!voiceLive) on = false
  muted = !!on
  mic?.getAudioTracks().forEach(t => { t.enabled = !muted })
  $('muteBtn').setAttribute('aria-pressed', String(muted))
  $('muteLabel').textContent = muted ? 'Muted' : 'Mute'
  $('muteBtn').title = muted ? 'Unmute: the microphone is heard again' : 'Mute: the microphone stops; the session and the work go on, and the voice can still speak'
  if (muted) $('meterBar').style.width = '0'
  if (voiceLive) { talkState(muted ? 'muted' : 'listening', muted ? '' : `Listening (${liveModel}). Point and speak.`); send({ type: 'mute', on: muted }) }
}
$('muteBtn').onclick = () => setMuted(!muted)
let liveModel = ''
function onMessage(m) {
  // (about a session this page has let go: only its end is said, on the status line, when no other has started)
  if (/^live\./.test(m.type) && m.cid && m.cid !== cid) { if (m.type === 'live.closed' && !live) status(ended(m)); return }
  if (m.type === 'problem') {
    // a key the vendor stopped accepting, or no network: said once on the page, with the next step
    notice(m.kind === 'key' ? `${m.text} Check that key and start Skyspell again` : m.text, m.kind)
    return
  }
  if (m.type === 'live.starting') { talkState('connecting'); status('Voice connecting...') }
  else if (m.type === 'live.started') {
    voiceLive = m.provider !== 'replay'
    clearTimeout(holdTimer); holdTimer = 0
    // (continued: the voice was told what was done and said before, so it carries on from there; back: the same session
    // went on after the connection came back)
    status(m.provider === 'replay' ? `Replaying ${m.model}...` : m.back ? `Connection back; the voice went on (${m.model}).` : `Voice on (${m.model})${m.continued ? ', carrying on from before' : ''}. Point and speak.`)
    if (m.provider !== 'replay') { liveModel = m.model; talkState(muted ? 'muted' : 'listening', muted ? '' : `Listening (${m.model}). Point and speak.`) }
  }
  else if (m.type === 'heard') $('caption').textContent = m.typed ? (said = '', 'Typed: ' + m.text).slice(0, 200) : ('Heard: ' + ($('caption').textContent.replace(/^(Heard|Said|Typed): /, '') + m.text)).slice(-200)
  // (the text conductor's reply, whole each time, as it arrives)
  else if (m.type === 'said' && m.reply) { said = ''; if (m.text) $('caption').textContent = 'Said: ' + m.text; if (m.done && !live) status(m.error ? m.text : 'Done.'); if (m.done && m.error && m.budget) notice(m.text, 'budget') }
  else if (m.type === 'said') { said = (said + m.text).slice(-200); $('caption').textContent = 'Said: ' + said }
  else if (m.type === 'strip') $('caption').textContent = m.text
  else if (m.type === 'interrupted') playHead = 0
  else if (m.type === 'result') {
    if (m.duplicate) status(`Dropped a repeated ${m.name} call.`); else code.result(m)
    pressedResult(m)
    // (refused by the daily stop or the budget check: the server says so in detail.failed, whatever the words)
    if (m.detail?.failed === 'budget') { const why = /daily stop reached[^)]*\)|budget check refused[^\n]*/.exec(String(m.summary || '')); notice(`Edits are refused: ${why ? `the ${why[0].replace(/\.\)?$/, '')}` : "today's spending limit is reached"}`, 'budget') }
  }
  else if (m.type === 'live.error') { notice(/refused (this account's|the) key|HTTP 40[13]|no key configured/i.test(m.text || '') ? `${m.text} Check the key you set, then start Skyspell again.` : m.text, m.budget ? 'budget' : ''); status('Session: ' + m.text); window.skyReplayError = m.text; if (!voiceLive) { liveOff(); talkState('error', `Could not start: ${m.text}`) } }
  else if (m.type === 'live.warning') { notice(m.text, m.budget ? 'budget' : ''); status(m.text); warning = m.text }
  // the session went on (past a limit because the user was still talking or work was running, or on a fresh vendor
  // connection): the status line only, quietly, and a warning it made moot goes away
  else if (m.type === 'live.renewed') { status(m.text); if (warning && $('notice').textContent.startsWith(warning.slice(0, 40))) $('notice').hidden = true; warning = '' }
  else if (m.type === 'saved.renamed') { status(`Named it "${m.name}".`); loadAgain() }
  else if (m.type === 'live.closed') { status(ended(m)); liveOff() }
  else if (m.type === 'replay.check-result') status(`Check ${m.ok ? 'passed' : 'FAILED'}: ${m.name}${m.detail ? ` (${m.detail})` : ''}`)
  else if (m.type === 'replay.done') { window.skyReplay = m; code.replayDone(m) }
  else if (m.type === 'code.target') setTarget(String(m.target), false)
  else if (m.type === 'download') saveFiles(m)
  else if (m.type === 'share.done' || m.type === 'share.error') shareDone(m)
  else if (m.type === 'share.confirm') shareAsk(m)
  else if (m.type === 'share.list') sharedList(m)
  else if (m.type === 'replay-removed') { toast('Replay taken down.'); drawShared(m.items || []); showReplayLink(m.items) }
  else if (/^replay-(draft|preview|published|error)$/.test(m.type)) { const r = replayDraft.handle(m); if (r) { drawShared(r.items || []); showReplayLink(r.items) } }
  else if (m.type === 'activity') activity.handle(m)
  else if (m.type === 'conn') connected(m)
  else if (m.type === 'pong') { clearTimeout(pingTimer); pingTimer = 0; sendPendingShot() }
  else if (m.type === 'controls') { ctl = { undo: Number(m.undo) || 0, redo: Number(m.redo) || 0, approved: !!m.approved }; drawControls() }
  else if (m.type === 'file.attached') fileAttached(m)
  else if (m.type === 'file.gone') fileGone(m)
  else if (m.type === 'image.attached') shotAttached(m)
  else if (m.type === 'image.used') shotUsed(m)
  else if (m.type === 'image.gone') shotGone(m)
  else if (m.type === 'team') showTeam(m)
  else if (m.type === 'team.enabled') $('teamOn').checked = !!m.on
  // a request that takes longer on purpose (a first version, a request asked again): a calm line, so the wait reads as work
  // a line from the editor: what it is doing (progress, `progress` set) goes in the working line under Talk and goes with the
  // work; an outcome (a closer look done, the daily stop, the question it asks) is a notice, and the status line keeps it
  else if (m.type === 'code.note') {
    const text = String(m.text || '')
    if (m.progress) setWorkNote(text)
    else { status(text); toast(text.slice(0, 200), 6000, m.budget ? { kind: 'error' } : {}); if (m.budget) notice(`Edits are refused: today's spending limit is reached`, 'budget') }
  }
  else if (m.type === 'team.said') { window.skyTeamSaid = m.text; status(m.text); toast(String(m.text).split('\n')[0].slice(0, 200), 8000); code.result({ name: 'background team', ok: !/did not finish|could not be applied|without changing|too large|failed/.test(m.text), summary: m.text }) }
  else if (m.type === 'stopped') { activity.clear(); showTeam({ state: 'idle' }); window.skyStopped = m; status(m.what?.length ? `Stopped everything: ${m.what.join(', ')}. The app is as it was.` : 'Stopped everything (nothing was running).') }
  else if (m.type === 'saved.loaded') status(`Loaded an earlier ${kindLabel(m.target)} app${m.undo ? `; Undo goes back ${m.undo} step${m.undo > 1 ? 's' : ''}` : ''}. Keep going by voice.`)
  else if (demo.handle(m)) return
  else code.handle(m)
}
function liveOff() {
  live = false; voiceLive = false; muted = false; liveKind = ''; cid = ''; voiceAsked = false; micFix = 0
  clearTimeout(holdTimer); holdTimer = 0
  $('muteBtn').setAttribute('aria-pressed', 'false'); $('muteLabel').textContent = 'Mute'
  mic?.getTracks().forEach(t => t.stop()); mic = null
  ctx?.close(); ctx = null; node = null; playHead = 0
  talkState('off')
}
function voiceOff() { send({ type: 'stop' }); liveOff() }
function play(buf) {
  const pcm = new Int16Array(buf); if (!pcm.length || !ctx) return
  const ab = ctx.createBuffer(1, pcm.length, 24000), ch = ab.getChannelData(0)
  for (let i = 0; i < pcm.length; i++) ch[i] = pcm[i] / 0x8000
  const s = ctx.createBufferSource(); s.buffer = ab; s.connect(ctx.destination)
  playHead = Math.max(playHead, ctx.currentTime + 0.05); s.start(playHead); playHead += ab.duration
}
$('voiceBtn').onclick = () => (live ? voiceOff() : voiceOn())

// ---------- Show the problem: a demonstration of what goes wrong, for the system to see (demo.js) ----------
// Nothing is downloaded or stored here; the server writes it up in words and drops the pictures and the video.
const demo = createDemo({ button: $('demoBtn'), line: $('demoLine'), clock: $('demoClock'), note: $('demoNote'), send, connId: () => connId, toast, code, onCapturing: on => toasts.suspend(on) })
window.addEventListener('skyspell-stopall', () => demo.stopAll())

// ---------- the work row under Talk: what is being worked on, with the background team's job; on or off under More ----------
const { drawWork, showTeam, setWorkNote, clearNote } = createWork({ $, send, activity })
// Stop everything: the server stops all work (no model involved); the microphone stops here at once, even if the
// server cannot be reached
$('stopAllBtn').onclick = () => { send({ type: 'stopall' }); if (live) liveOff(); window.dispatchEvent(new Event('skyspell-stopall')); status('Stopping everything...') }
addEventListener('pagehide', () => { if (live) voiceOff() })

// ---------- a file to add: an image (a screenshot to start from) or a text file (data to work with), dropped or pasted anywhere on the page (a file dragged over the app's frame lands on the page, see showDropHint), or picked with the + button (which is also how a phone gives one). It goes to the server, which
// checks it by its content and keeps it; the thumbnail is the server's copy, so it shows what the builder got ----------
let connId = '', imageMax = 3.5 * 1024 * 1024, fileMax = 1048576, shotId = '', pendingUp = []
// While a file is dragged over this window the app frame ignores the pointer, so a drop lands on this page and is
// a screenshot attachment, never a file handed to the app's own code (which may run third-party libraries). It is
// let go on drop, on leaving the window, on dragend, on Escape, and when the drag goes quiet.
let dragTimer = 0
function showDropHint(on) {
  $('dropHint').hidden = !on
  const f = document.querySelector('#canvas iframe')
  if (f) f.style.pointerEvents = on ? 'none' : ''
  clearTimeout(dragTimer)
  if (on) dragTimer = setTimeout(() => showDropHint(false), 1500)
}
window.skyFileDrag = () => !$('dropHint').hidden
async function uploadImage(file, via = 'pick', retried = false) {
  showDropHint(false)
  if (!file) return
  if (file.size > imageMax) { notice(`That image is ${mbText(file.size)}; the limit is ${mbText(imageMax)}. Take a smaller screenshot, or crop it to the part that matters`); return }
  // not connected (a phone drops the connection while its photo picker is open): it waits, and goes once connected
  if (!connId || !wsOpen) { pendingUp.push({ file, via, retried }); $('shotNote').textContent = 'Waiting for the connection to send the screenshot...'; reconnectNow(); return }
  $('shotNote').textContent = 'Sending the screenshot...'
  window.skyShotVia = via
  try {
    const r = await fetch(`api/image?c=${encodeURIComponent(connId)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file })
    const j = await r.json().catch(() => ({}))
    // (the server let this connection go before the page noticed: a phone returning from its photo picker can still
    // see the old socket as open for a moment. It waits for the connection to come back and goes once more)
    if (r.status === 404 && !retried) { pendingUp.push({ file, via, retried: true }); $('shotNote').textContent = 'Waiting for the connection to send the screenshot...'; reconnectNow(); return }
    if (!r.ok) { $('shotNote').textContent = ''; notice(j.error || `The screenshot was refused (HTTP ${r.status})`); return }
  } catch { $('shotNote').textContent = ''; notice('The screenshot could not be sent. Check the connection and try again') }
}
// a text file (src/pipeline/files.ts on the server): the same waiting for the connection as a screenshot
async function uploadText(file, via = 'pick', retried = false) {
  showDropHint(false)
  if (file.size > fileMax) { notice(`That file is ${mbText(file.size)}; the limit for a text file is ${mbText(fileMax)}. Cut it down to the part that matters, or split it`); return }
  const note = t => { $('shotNote').textContent = t }
  if (!connId || !wsOpen) { pendingUp.push({ file, via, retried, text: true }); note(`Waiting for the connection to send ${file.name}...`); reconnectNow(); return }
  note(`Sending ${file.name}...`)
  try {
    const r = await fetch(`api/file?c=${encodeURIComponent(connId)}&name=${encodeURIComponent(file.name)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: file })
    const j = await r.json().catch(() => ({}))
    if (r.status === 404 && !retried) { pendingUp.push({ file, via, retried: true, text: true }); note(`Waiting for the connection to send ${file.name}...`); reconnectNow(); return }
    if (!r.ok) { $('shotNote').textContent = ''; drawAttached(); notice(j.error || `${file.name} was refused (HTTP ${r.status})`); return }
    window.skyFileVia = via
  } catch { $('shotNote').textContent = ''; drawAttached(); notice(`${file.name} could not be sent. Check the connection and try again`) }
}
// every file from the picker, a drop or a paste: images and text files in order, anything else said plainly
async function addFiles(list, via) {
  showDropHint(false)
  for (const f of [...(list || [])].slice(0, 10)) {
    if (isImage(f)) await uploadImage(f, via)
    else if (isTextFile(f)) await uploadText(f, via)
    else notice(`${String(f.name || 'That file').slice(0, 60)} is not accepted. Use an image (PNG, JPEG or WebP) or a text file (.csv, .tsv, .json, .txt or .md)`)
  }
}
let fileRows = []
function drawAttached() {
  const ul = $('fileList')
  ul.textContent = ''
  for (const f of fileRows) {
    const li = document.createElement('li')
    const nm = document.createElement('span')
    nm.className = 'file-name'
    nm.textContent = `${f.name} (${f.kind}, ${f.size < 1024 ? `${f.size} B` : f.size < 1048576 ? `${(f.size / 1024).toFixed(1)} KB` : mbText(f.size)})`
    li.append(nm)
    const b = document.createElement('button')
    b.type = 'button'; b.className = 'link-btn'; b.textContent = 'Remove'; b.setAttribute('aria-label', `Remove ${f.name}`)
    b.onclick = () => send({ type: 'file.clear', id: f.id })
    li.append(b); ul.append(li)
  }
}
function fileAttached(m) {
  fileRows = fileRows.filter(f => f.id !== m.id).concat({ id: String(m.id), name: String(m.name), kind: String(m.kind), size: +m.size || 0 })
  $('shotNote').textContent = ''
  status(`${m.name} added. Say or type what to do with it.`)
  window.skyFiles = fileRows.map(f => ({ ...f }))
  drawAttached()
}
function fileGone(m) { fileRows = m?.id ? fileRows.filter(f => f.id !== m.id) : []; window.skyFiles = fileRows.map(f => ({ ...f })); drawAttached() }
function shotAttached(m) {
  shotId = String(m.id)
  const t = $('shotThumb')
  t.src = `api/image?c=${encodeURIComponent(connId)}&id=${encodeURIComponent(shotId)}`
  t.hidden = false; $('shotClear').hidden = false; drawAttached()
  $('shotNote').textContent = m.auto ? 'Building the app from this screenshot...' : 'Attached. It goes with your next request.'
  status(m.auto ? 'Screenshot received. Building the app from it...' : 'Screenshot attached. Say or type what to change; it goes with that request.')
  window.skyShot = { id: shotId, auto: !!m.auto, w: m.w, h: m.h, size: m.size }
}
// once used, it stays with the app: a request that mentions the screenshot gets it again, until Remove
function shotUsed(m) { if (!m.id || m.id === shotId) { $('shotNote').textContent = $('shotNote').textContent.startsWith('Building') ? 'Built from this screenshot.' : 'Used for the last request.'; $('shotThumb').title = 'Kept with the app: a request that mentions the screenshot gets it again'; window.skyShotUsed = shotId } }
function shotGone() { shotId = ''; $('shotThumb').hidden = true; $('shotThumb').removeAttribute('src'); $('shotThumb').title = ''; $('shotClear').hidden = true; $('shotNote').textContent = ''; drawAttached() }
$('addBtn').onclick = () => { document.body.classList.remove('typing'); $('addFile').click() }
$('addFile').onchange = () => { const fs = [...$('addFile').files]; $('addFile').value = ''; addFiles(fs, 'pick') }
$('shotClear').onclick = () => send({ type: 'image.clear', id: shotId })
// the page takes every file drop (the frame is made deaf to one while it is dragged); a file dropped anywhere else must never
// navigate the page away
const fileDrag = e => [...(e.dataTransfer?.types || [])].includes('Files')
addEventListener('dragenter', e => { if (fileDrag(e)) { e.preventDefault(); showDropHint(true) } })
addEventListener('dragover', e => { if (fileDrag(e)) { e.preventDefault(); e.dataTransfer.dropEffect = 'copy'; showDropHint(true) } })
addEventListener('dragleave', e => { if (e.relatedTarget === null) showDropHint(false) })
addEventListener('dragend', () => showDropHint(false))
addEventListener('keydown', e => { if (e.key === 'Escape') showDropHint(false) })
addEventListener('drop', e => { if (!fileDrag(e)) return; e.preventDefault(); showDropHint(false); addFiles(e.dataTransfer.files, 'drop') })
addEventListener('paste', e => {
  const el = document.activeElement
  if (el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName))) return   // (a paste into a field stays in it)
  const fs = [...(e.clipboardData?.files || [])].filter(f => isImage(f) || isTextFile(f))
  if (fs.length) { e.preventDefault(); addFiles(fs, 'paste') }
})

// ---------- the text field: typed words go to the voice session as the user's turn while one is live, else straight to the
// builder, as a heard request would. Enter sends on a computer, Shift+Enter is a new line (on a phone's keyboard Enter is a new
// line and Send sends). The field is the first thing in the scrolling part, so the pinned part under Talk stays small ----------
const typeText = $('typeText')
const sendTyped = () => {
  const text = typeText.value.trim()
  if (!text) return
  if (!connId) { notice(OFFLINE); return }
  typeText.value = ''; fitType()
  if (phoneWide.matches) { typeText.blur(); document.body.classList.remove('typing') }
  status('Working...')
  send({ type: 'typed', text })
}
function fitType() { typeText.style.height = 'auto'; typeText.style.height = `${Math.min(typeText.scrollHeight, 120)}px` }
$('typeBox').onsubmit = e => { e.preventDefault(); sendTyped() }
typeText.oninput = fitType
typeText.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && !matchMedia('(hover: none) and (pointer: coarse)').matches) { e.preventDefault(); sendTyped() } }
// the on-screen keyboard leaves a phone little room: while the field has the focus the pinned work row and app buttons step aside
// (body.typing), so the field is in view above the keyboard; they come back when the focus leaves the field and its buttons
const addBox = $('addBox')
// (only the text itself starts it: a tap on + or Send must not move them before the tap lands)
typeText.addEventListener('focus', () => { if (phoneWide.matches) document.body.classList.add('typing') })
addBox.addEventListener('focusout', e => { if (!addBox.contains(e.relatedTarget)) document.body.classList.remove('typing') })
if (window.visualViewport) {
  const vv = window.visualViewport
  const lift = () => { document.documentElement.style.setProperty('--kb', `${Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop))}px`) }
  vv.addEventListener('resize', lift); vv.addEventListener('scroll', lift); lift()
}
typeText.addEventListener('focus', () => setTimeout(() => typeText.scrollIntoView({ block: 'nearest' }), 250))

// ---------- the spend line (always in view) and what this run found ----------
let serverInfo = {}
function drawSpend(s) {
  const row = $('spendRow')
  if (!s || s.daily_usd == null) return
  row.hidden = false
  const spent = s.spent_today || 0, stop = s.daily_usd
  $('spendLine').textContent = spent >= stop ? `Stopped for today: about $${spent.toFixed(2)} spent, the daily stop is $${stop.toFixed(2)}.` : `About $${spent.toFixed(2)} today, stops at $${stop.toFixed(2)}.`
  // a model with no listed price is counted at an estimate (src/pipeline/models.ts): say so, once, after the total
  if (s.spent_estimated?.length) $('spendLine').textContent += ` Includes an estimate for ${s.spent_estimated.join(', ')}, which has no listed price.`
  row.dataset.state = spent >= stop ? 'stopped' : spent >= stop * 0.8 ? 'near' : ''
}
async function pollSpend() {
  if (document.visibilityState !== 'visible') return
  try { const s = await (await fetch('api/status')).json(); serverInfo = s; drawSpend(s); const m = $('spend'); if (s.tiers && m) m.textContent = m.textContent.replace(/Spent today \$[\d.]+ of the \$[\d.]+ daily stop\./, `Spent today $${(s.spent_today || 0).toFixed(3)} of the $${s.daily_usd} daily stop.`) } catch {}
}
setInterval(pollSpend, 10000)

// what this run found: the same sentence the terminal printed. With a key it is detail, kept in the Models card under More
// (the spend line under Talk is the short form); with no key it is the one thing to do, so it stays in view under the request field.
function drawStart(st) {
  const el = $('startNote')
  if (!st?.summary) return
  el.hidden = false; el.dataset.ok = String(!!st.ok); el.textContent = st.summary
  if (st.ok) $('hModels').after(el)
}

// what can drive a session: the voice models that have keys
async function loadChoices() {
  let s = {}
  try { s = await (await fetch('api/status')).json() } catch {}
  serverInfo = s; drawSpend(s)
  drawStart(s.start)
  const sel = $('driverSel'); sel.textContent = ''
  // every supported voice is listed; one with no key is disabled, and says which variable enables it
  for (const v of s.voice_options || (s.voices || []).map(x => ({ ...x, enabled: true }))) {
    const o = new Option(v.enabled ? v.label : `${v.label} (set ${v.env || 'its key'} to turn on)`, v.id)
    o.disabled = !v.enabled
    sel.append(o)
  }
  const on = id => [...sel.options].some(o => o.value === id && !o.disabled)
  let saved = null; try { saved = localStorage.getItem('skyspell-driver') } catch {}
  // (the saved choice if it still works, else the server's default, else the first voice with a key: Gemini Live comes first)
  sel.value = on(saved) ? saved : on(s.voice_default) ? s.voice_default : ([...sel.options].find(o => !o.disabled)?.value || '')
  const sync = () => { if (!live) talkState('off'); try { localStorage.setItem('skyspell-driver', sel.value) } catch {} }
  sel.onchange = sync; sync()
  code.setFrameVersion(s.frame_v || '')
  if (s.image_max_bytes) imageMax = s.image_max_bytes
  if (s.file_max_bytes) fileMax = s.file_max_bytes
  setShareOn(!!s.share)
  $('shareBtn').hidden = !isShareOn(); $('sharedCard').hidden = !isShareOn()
  if (isShareOn() && connId) send({ type: 'share.list' })
  const ts = $('targetSel'); ts.textContent = ''
  for (const t of s.targets || [{ id: 'react', label: 'React' }]) ts.append(new Option(t.label, t.id))
  let savedT = new URLSearchParams(location.search).get('target'); if (!savedT) { try { savedT = localStorage.getItem('skyspell-target') } catch {} }
  setTarget([...ts.options].some(o => o.value === savedT) ? savedT : (s.target_default || 'react'), false)
  if (s.tiers) $('spend').textContent = `Edit models: instant ${s.tiers.instant}, builder ${s.tiers.builder}${s.tiers.strong ? `, first versions and retries ${s.tiers.strong}` : ''}. Spent today $${(s.spent_today || 0).toFixed(3)} of the $${s.daily_usd} daily stop.`
}

// the layout: the panel's size, collapse, phone size and More (layout.js). Made here, where its listeners and first
// measurements always ran: after the rest of the page is set up, before the start-up below.
const { setPhone, tellViewport } = createLayout({ $, send })

await loadChoices()
loadSaved()
code.mount()
drawControls()
connect()
setPointMode(pointMode)
window.skyspell = { receive: m => onMessage(m), toast, toasts, setMuted, dropSocket: () => ws?.close(), audio: () => ({ ctx, track: mic?.getAudioTracks()[0] || null }), setPhone, activity: () => activity.state(), showActivity: m => activity.handle(m), setTarget, send, setPointMode, replay: name => voiceOn(true, String(name || '')), start: m => send({ type: 'start', ...m }) }
