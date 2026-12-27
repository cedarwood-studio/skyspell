// Code mode in the tool page: the renderer. The server holds the document and runs the edit pipeline; it pushes each
// new version here over the socket. This module compiles it (the target's page step) and hands the result to the
// sandboxed app frame, which renders it and reports back. It never runs the app's code itself, and everything the
// frame sends is checked for shape and treated as data. Each target has its own page step (targets/<name>.js) and
// frame document (frame.html?target=<name>); switching target replaces the frame.
import * as react from './targets/react.js'
import * as alpine from './targets/alpine.js'
import * as hotwire from './targets/hotwire.js'
import * as preact from './targets/preact.js'
import * as plain from './targets/plain.js'
const PAGE_STEPS = { react, alpine, hotwire, preact, plain }

// connId: the page's connection id, for the picture route (a look's screenshot, fetchPicture)
export function createCodeMode({ $, send, status, onImage = () => {}, onDrag = () => {}, connId = () => '' }) {
  const box = $('canvas')
  let frame = null, ready = false, frameV = '', mounted = false, pointMode = 'auto'
  let target = 'react'
  let queued = null          // the newest render waiting for the frame to be ready
  const compileMs = new Map() // render number -> compile time
  let points = []            // what was pointed in the frame since the last instruction
  const log = []
  const draftKey = () => (target === 'react' ? 'skyspell-code-draft' : `skyspell-code-draft-${target}`)
  // watchdog: the frame beats four times a second; silence for WATCHDOG_MS means generated code is blocking it
  const WATCHDOG_MS = 1500   // then a ping: about 2.5 s in all, as before
  let lastBeat = 0, pendingFinal = null, lastFinal = null

  function newFrame() {
    frame?.remove()
    ready = false
    lastBeat = performance.now() + 5000   // grace while it loads
    frame = document.createElement('iframe')
    frame.setAttribute('sandbox', 'allow-scripts allow-forms')
    frame.title = 'App'
    frame.src = `frame.html?target=${encodeURIComponent(target)}&v=${encodeURIComponent(frameV)}`
    box.append(frame)
  }
  const post = m => frame?.contentWindow?.postMessage(m, '*')

  addEventListener('message', e => {
    if (!frame || e.source !== frame.contentWindow) return
    const m = e.data
    if (!m || typeof m !== 'object' || typeof m.lu !== 'string') return
    if (m.lu === 'beat') { lastBeat = performance.now(); return }
    if (m.lu === 'image' && m.file instanceof Blob) { onImage(m.file, m.via === 'paste' ? 'paste' : 'drop'); return }   // (a picture dropped or pasted on the app)
    if (m.lu === 'drag') { if (m.on) onDrag(true); return }   // (only "on": the page itself ends a drag, see showDropHint)
    if (m.lu === 'pong') { lastBeat = performance.now(); if (probe && m.id === probe.id) probe.answered = true; return }
    if (m.lu === 'layout') { send({ type: 'layout', text: str(m.text, 1500) }); return }
    if (m.lu === 'painted' && Number.isInteger(m.n)) { send({ type: 'code.painted', n: m.n }); return }
    if (m.lu === 'outline') {
      const errors = Array.isArray(m.errors) ? m.errors.slice(0, 5).map(e => ({ message: str(e?.message, 300), count: num(e?.count) || 1, kind: str(e?.kind, 20) })) : []
      const sig = m.sig && typeof m.sig === 'object' ? { d: str(m.sig.d, 16400), parts: str(m.sig.parts, 40), h: str(m.sig.h, 40), animated: !!m.sig.animated } : null
      send({ type: 'code.outline', ...(Number.isInteger(m.n) ? { n: m.n } : {}), ...(m.settled ? { settled: true } : {}), ...(typeof m.answer === 'string' ? { answer: str(m.answer, 12) } : {}), ...(typeof m.id === 'string' ? { id: str(m.id, 20) } : {}), text: str(m.text, 1600), vis: str(m.vis, 20), vis2: str(m.vis2, 20), win: str(m.win, 20), count: num(m.count) || 0, errors, fails: Array.isArray(m.fails) ? m.fails.slice(0, 5).map(f => ({ kind: str(f?.kind, 20), url: str(f?.url, 300) })) : [], requests: Array.isArray(m.requests) ? m.requests.slice(-5).map(r => ({ method: str(r?.method, 10), url: str(r?.url, 300), status: num(r?.status) || 0 })) : [], ...(sig ? { sig } : {}), ...(Array.isArray(m.pics) ? { pics: m.pics.slice(0, 60).filter(u => typeof u === 'string' && u.length <= 2048) } : {}) })
      return
    }
    // a picture of the app for the voice model's look: passed on to the server as it is (a JPEG, bounded), never shown here
    if (m.lu === 'captured' && typeof m.id === 'string') { sendPicture(m); return }
    // a picture the app shows that its host will not let the frame read, for the screenshot: fetched by the tool's server
    if (m.lu === 'fetch-picture' && typeof m.id === 'string') { fetchPicture(str(m.id, 20), m.url); return }
    // what the frame took while a demonstration ran (frame-demo.js): kept in the page for demo.js, never shown or sent from here
    if (m.lu === 'demo-result') { demoGot?.(m); return }
    if (m.lu === 'ready') { ready = true; post({ lu: 'pointmode', mode: pointMode }); if (queued) { post(queued); queued = null } }
    else if (m.lu === 'hover') { send({ type: 'hovered', point: { src: str(m.src, 12), label: str(m.label, 120), html: str(m.html, 800), oid: str(m.oid, 8) } }); return }
    else if (m.lu === 'pulsed' && typeof m.id === 'string') { send({ type: 'code.pulsed', id: str(m.id, 20), ok: !!m.ok, label: str(m.label, 120), src: str(m.src, 12) }); return }
    else if (m.lu === 'rendered' && Number.isInteger(m.n)) {
      if (pendingFinal === m.n) pendingFinal = null
      const error = m.ok ? null : cleanError(m.error)
      showError(error)
      send({ type: 'code.rendered', n: m.n, ok: !!m.ok, error, ...(typeof m.empty === 'boolean' ? { empty: m.empty } : {}), t: { compile_ms: compileMs.get(m.n), paint_ms: num(m.t?.paint_ms), refresh: str(m.t?.refresh, 20) } })
      compileMs.delete(m.n)
    }
    else if (m.lu === 'error') {
      // (a stale error came from a timer or frame an earlier version started: logged, not shown as this version's)
      const error = cleanError(m.error), count = num(m.count) || 1
      if (!m.stale) showError(error, count)
      send({ type: 'code.error', error, count, repeat: !!m.repeat, ...(Number.isInteger(m.n) ? { n: m.n } : {}), ...(m.stale ? { stale: true } : {}) })
    }
    else if (m.lu === 'pointed') {
      if (!m.missing) {
        const p = { key: str(m.key, 20), src: str(m.src, 12), label: str(m.label, 120), html: str(m.html, 800), ...(m.oid ? { oid: str(m.oid, 8) } : {}) }
        points = m.only ? [p] : [...points.filter(x => x.key !== p.key), p].slice(-6)
      }
      drawPoints()
      send({ type: 'pointed', points, labels: points.map(p => p.label).reverse() })
    }
    else if (m.lu === 'check-result') send({ type: 'check-result', id: str(m.id, 20), ok: !!m.ok, detail: str(m.detail, 300) })
  })
  let demoGot = null
  const PICTURE_MAX = 300000
  async function sendPicture(m) {
    const id = str(m.id, 20), base = { type: 'code.picture', id }
    if (!m.ok || !(m.image instanceof Blob)) return send({ ...base, ok: false, reason: str(m.reason || 'no picture', 200) })
    if (m.image.size > PICTURE_MAX || m.image.type !== 'image/jpeg') return send({ ...base, ok: false, reason: 'the picture was too large' })
    try {
      const bytes = new Uint8Array(await m.image.arrayBuffer())
      let bin = ''
      for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
      send({ ...base, ok: true, mime: 'image/jpeg', data: btoa(bin), w: num(m.w), h: num(m.h), mode: m.mode === 'canvases' ? 'canvases' : 'page', notes: Array.isArray(m.notes) ? m.notes.slice(0, 6).map(x => str(x, 200)) : [], ms: num(m.ms),
        ...(Array.isArray(m.missing) && m.missing.length ? { missing: m.missing.slice(0, 10).map(x => str(x, 300)), missing_n: num(m.missing_n) || m.missing.length } : {}) })
    } catch { send({ ...base, ok: false, reason: 'the picture could not be read' }) }
  }
  // The tool's server fetches a picture the app shows (GET /api/picture, which takes only an https address the app's
  // latest outline listed) and the bytes go back to the frame as a Blob, never shown here. A few at a time.
  const PICTURE_FETCH_MAX = 8 * 1024 * 1024
  let fetching = 0
  const fetchQueue = []
  function fetchPicture(id, url) {
    const back = blob => post({ lu: 'fetched-picture', id, ok: !!blob, ...(blob ? { blob } : {}) })
    if (typeof url !== 'string' || url.length > 2048 || !url.startsWith('https://') || !connId()) return back(null)
    fetchQueue.push({ url, back })
    pump()
  }
  function pump() {
    while (fetching < 4 && fetchQueue.length) {
      const { url, back } = fetchQueue.shift()
      fetching++
      fetch(`api/picture?c=${encodeURIComponent(connId())}&u=${encodeURIComponent(url)}`, { credentials: 'same-origin' })
        .then(async r => { const b = r.ok ? await r.blob() : null; back(b && b.size <= PICTURE_FETCH_MAX && /^image\//.test(b.type) ? b : null) }, () => back(null))
        .finally(() => { fetching--; pump() })
    }
  }
  const str = (v, n) => String(v ?? '').slice(0, n)
  const num = v => (typeof v === 'number' && isFinite(v) ? Math.round(v) : undefined)
  const cleanError = e => (e && typeof e === 'object' ? { kind: str(e.kind, 20), message: str(e.message, 600), ...(Number.isInteger(e.line) ? { line: e.line } : {}) } : { kind: 'render', message: 'unknown error' })
  function showError(error, count = 1) {
    const el = $('appError')
    el.hidden = !error
    el.textContent = error ? `App error${error.line ? ` (line ${error.line})` : ''}: ${error.message}${count > 1 ? ` (${count} times)` : ''}` : ''
  }
  function drawPoints() {
    const el = $('pointed')
    el.textContent = ''
    // (nothing pointed: nothing shown; how to point is the Pointing button's tooltip)
    if (!points.length) return
    el.append('Pointed: ')
    for (const p of points) el.append(Object.assign(document.createElement('span'), { className: 'chip', textContent: `${p.src ? `line ${p.src} ` : ''}${p.label}` }))
  }

  // a new version from the server: compile here, render in the frame
  function render(n, source, final, extra = {}) {
    const c = (Object.hasOwn(PAGE_STEPS, target) ? PAGE_STEPS[target] : react).compile(source, extra)
    if (c.error) {
      if (final) { showError(c.error); send({ type: 'code.rendered', n, ok: false, error: c.error, t: { compile_ms: c.ms } }) }
      return
    }
    compileMs.set(n, c.ms)
    // a fresh frame: the server asks for one when it puts a version back after one that threw (a loop, a renderer or a
    // listener the broken version left running would go on in this one)
    if (extra.fresh && frame) newFrame()
    const msg = { lu: 'render', n, code: c.code, final: !!final, ...(final && extra.settle ? { settle: true } : {}) }
    if (final) { pendingFinal = n; lastFinal = { n, source, hash: extra.hash } }
    if (ready) post(msg); else if (!queued || final || !queued.final) queued = msg
  }

  // The frame stopped beating: replace it. A version being judged is reported as a hang (the server puts the previous
  // version back); otherwise the current version is rendered again in the new frame (its state is lost).
  // A stall of this page is not a hang of the frame: when this page's own thread was blocked (audio or microphone
  // setup, a busy tab) or the page was hidden, its timers and the frame's beats arrive late together, and a stale beat
  // proves nothing. So the watchdog measures its own lateness and starts the clock again after one; and before it
  // replaces a frame it asks it (a ping), giving it PROBE_MS of this page being responsive to answer.
  const TICK_MS = 250, PROBE_MS = 1000
  let lastTick = performance.now(), probe = null
  const replaceHung = () => {
    const n = pendingFinal
    newFrame()
    const error = { kind: 'hang', message: 'the app stopped responding (an endless loop?) and was restarted' }
    showError(error)
    status('The app stopped responding; it was restarted.')
    if (n != null) { pendingFinal = null; send({ type: 'code.rendered', n, ok: false, error, t: {} }) }
    else { send({ type: 'code.error', error }); if (lastFinal) render(lastFinal.n, lastFinal.source, false, { hash: lastFinal.hash }) }
  }
  setInterval(() => {
    const now = performance.now(), late = now - lastTick > TICK_MS * 3
    lastTick = now
    if (late || document.hidden) { lastBeat = now; if (probe) probe.since = now; return }
    if (!mounted || !frame || !ready) { probe = null; return }
    if (probe) {
      if (probe.answered) { probe = null; return }
      if (now - probe.since >= PROBE_MS) { probe = null; replaceHung() }
      return
    }
    if (now - lastBeat < WATCHDOG_MS) return
    probe = { id: Math.random().toString(36).slice(2, 8), since: now, answered: false }
    post({ lu: 'ping', id: probe.id })
  }, TICK_MS)

  // timings of one edit, as the server measured them (tool call received = 0)
  const fmt = t => {
    const parts = []
    if (t.tier) parts.push(`${t.tier} (${t.model})`)
    if (typeof t.heard_to_call_ms === 'number') parts.push(`heard to call ${t.heard_to_call_ms} ms`)
    for (const [k, label] of [['first_token_ms', 'first token'], ['first_edit_ms', 'first edit'], ['model_done_ms', 'model done'], ['applied_ms', 'applied'], ['compile_ms', 'compile'], ['paint_ms', 'paint'], ['rendered_ms', 'on screen']])
      if (typeof t[k] === 'number') parts.push(`${label} ${t[k]} ms`)
    if (t.fallback) parts.push(`whole-file fallback (${t.fallback})`)
    if (t.repair) parts.push('repaired after an error')
    return parts.join(' · ')
  }
  function drawLog() {
    $('logCount').textContent = String(log.length)
    $('log').textContent = ''
    for (const e of log) { const li = document.createElement('li'); li.className = e.ok ? '' : 'undone'; li.textContent = e.text; $('log').append(li) }
  }

  return {
    mount() { mounted = true; box.hidden = false; if (!frame) newFrame(); drawPoints(); drawLog() },
    unmount() { mounted = false; box.hidden = true },
    setFrameVersion(v) { frameV = v },
    setPointMode(mode) { pointMode = mode; post({ lu: 'pointmode', mode }); if (mounted) drawPoints() },
    draft() { try { return localStorage.getItem(draftKey()) } catch { return null } },
    target: () => target,
    // another target: a fresh frame for it (the server sends that target's document)
    setTarget(name) { if (!Object.hasOwn(PAGE_STEPS, name) || name === target) return; target = name; queued = null; pendingFinal = null; lastFinal = null; if (frame) newFrame() },
    // Show the problem (demo.js, frame-demo.js): the frame records a timeline and takes pictures between start and stop
    frameEl: () => frame,
    demoStart() { post({ lu: 'demo-start' }) },
    demoStop() {
      return new Promise(resolve => {
        const t = setTimeout(() => { demoGot = null; resolve(null) }, 16000)   // (a frame that was replaced or hangs answers nothing)
        demoGot = m => { clearTimeout(t); demoGot = null; resolve(m.ok ? { ms: num(m.ms) || 0, timeline: Array.isArray(m.timeline) ? m.timeline.slice(0, 300) : [], pictures: Array.isArray(m.pictures) ? m.pictures.slice(0, 6).filter(p => p && p.image instanceof Blob).map(p => ({ t: num(p.t) || 0, why: str(p.why, 40), image: p.image, w: num(p.w), h: num(p.h), notes: Array.isArray(p.notes) ? p.notes.slice(0, 4).map(x => str(x, 200)) : [] })) : [] } : null) }
        post({ lu: 'demo-stop' })
      })
    },
    demoDrop() { demoGot = null; post({ lu: 'demo-drop' }) },
    handle(m) {
      if (m.type === 'code.source') {
        if (m.target && m.target !== target) return   // a version for the target the page just left
        if (m.final) { try { localStorage.setItem(draftKey(), m.source) } catch {} }
        render(m.n, m.source, m.final, { patches: m.patches ?? null, base: m.base ?? null, hash: m.hash ?? null, fresh: !!m.fresh, settle: !!m.settle })
      }
      else if (m.type === 'code.ack') post({ lu: 'working', on: true })
      else if (m.type === 'code.look') post({ lu: 'outline', id: String(m.id).slice(0, 20) })
      else if (m.type === 'code.capture') post({ lu: 'capture', id: String(m.id).slice(0, 20) })
      else if (m.type === 'code.pulse-changed' && Array.isArray(m.ids)) post({ lu: 'pulse-many', ids: m.ids.slice(0, 6).map(x => String(x).slice(0, 8)) })
      else if (m.type === 'code.pulse') post({ lu: 'pulse', id: String(m.id).slice(0, 20), target: String(m.target || '').slice(0, 200) })
      else if (m.type === 'code.done') post({ lu: 'working', on: false })
      else if (m.type === 'code.points') { points = []; drawPoints(); post({ lu: 'clear-points' }) }
      else if (m.type === 'replay.point') post({ lu: 'point', ...(m.point.src ? { src: String(m.point.src) } : {}), ...(m.point.text ? { text: String(m.point.text) } : {}) })
      else if (m.type === 'replay.check') post({ lu: 'check', id: m.id, script: m.script })
    },
    // a result from the hub: the log, the status line and the timing line
    result(m) {
      const t = m.detail?.t
      if (/^(edit|quick_edit|build)$/.test(m.name) && t) {
        $('tFirst').textContent = t.first_edit_ms != null ? `${t.first_edit_ms} ms` : 'none'
        $('tLast').textContent = t.rendered_ms != null ? `${t.rendered_ms} ms` : '-'
        $('tNote').textContent = `(from the call; $${(m.detail.usd || 0).toFixed(4)})`
        $('tBreak').textContent = fmt(t)
      }
      log.push({ ok: m.ok, text: `${m.name}${m.detail?.t?.tier ? ` [${m.detail.t.tier}]` : ''}: ${m.summary}` })
      drawLog()
      status(m.summary)
    },
    replayDone(m) {
      const s = m.summary || {}
      status(`Replay done: ${s.edits} edits, ${s.failed} failed, ${s.duplicates_dropped} duplicates dropped${s.checks ? `, checks ${s.checks_passed}/${s.checks}` : ''}${s.total_ms ? `; on screen median ${s.rendered_ms?.median} ms, worst ${s.rendered_ms?.worst} ms` : ''}.`)
    },
  }
}
