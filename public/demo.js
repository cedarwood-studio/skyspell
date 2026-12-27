// Show the problem, the page's half: the button, its states, and what leaves the device.
//
// Press it, make the app do the wrong thing for up to 20 seconds, press again. In the app's frame (frame-demo.js) a
// timeline of what the user did and what the app did, and a few pictures, are taken; where the browser can share the
// screen, a small video of the app's frame alone is made too (demo-video.js). When it ends they are posted once to the
// server (POST api/demo), which has a model write up what went wrong and throws the pictures and the video away.
// Nothing is downloaded, and nothing is kept on this device. A browser with no screen sharing (a phone), or a "no"
// to its prompt, gives the pictures and the timeline alone, with no error. No audio is ever asked for.
import { createVideoCapture, videoSupported, VIDEO } from './demo-video.js'

export const SHOW = { maxS: 20, minMs: 1500, pictureMax: 150000 }

// words for each state (the page's whole vocabulary for this button)
export const WORDS = {
  idle: 'Show the problem',
  title: 'Show the problem: make the app go wrong for up to 20 seconds, then press again. A model watches and writes down what went wrong; nothing is saved.',
  stop: 'Stop showing the problem',
  asking: 'Starting...',
  capturing: s => `Showing the problem: ${s} s left. Press again when you are done.`,
  sending: 'Sending what you showed...',
  working: 'Writing up what it saw...',
  written: 'Saw it, working on it.',
  denied: 'Sharing was not allowed, so it is using pictures only.',
  nosupport: 'This browser cannot share the screen, so it is using pictures only.',
  notfound: 'Could not find the app in what was shared, so it is using pictures only.',
  surface: 'Only a tab or this window can be shared for video, so it is using pictures only.',
  cut: why => `The video stopped early (${why}); what was captured is still sent.`,
  budget: "Today's spending limit is reached. Nothing was sent.",
  tooShort: 'That was too short to show anything. Nothing was sent.',
  nothing: 'Nothing could be captured from the app. Nothing was sent.',
  stopped: 'Stopped. Nothing was sent.',
  offline: 'Not connected to the server; reconnecting...',
  slow: 'It is taking too long to write up, and nothing came of it. Try again.',
}

// deps: { button, line, clock, note, send(msg), connId(), code: { demoStart(), demoStop() -> {pictures, timeline, ms}|null, demoDrop(), frameEl() }, toast(text) }
export function createDemo({ button, line, clock, note, send, connId, code, toast = () => {}, onCapturing = () => {} }) {
  let wasShowing = false, state = 'idle', id = '', vc = null, tick = null, started = 0, ac = null, wait = null, denied = '', said = ''
  const say = t => { said = t; line.textContent = t }
  const drawButton = () => {
    const on = state === 'capturing'
    button.setAttribute('aria-pressed', String(on))
    button.setAttribute('aria-label', on ? WORDS.stop : WORDS.idle)
    button.dataset.title = on ? WORDS.stop : WORDS.title
    button.dataset.tip = button.dataset.title
    button.classList.toggle('showing', on)
    button.setAttribute('aria-busy', String(['asking', 'sending', 'working'].includes(state)))
    // (from the press, before the browser's prompt, until the clip is done: nothing of the tool's own is put over the app)
    const hiding = on || state === 'asking'
    document.body.classList.toggle('is-showing', hiding)
    if (hiding !== wasShowing) { wasShowing = hiding; onCapturing(hiding) }
    note.classList.toggle('open', state !== 'idle' || !!said)
    const t = button.querySelector('.btn-label'); if (t) t.textContent = on ? WORDS.stop : WORDS.idle
    clock.textContent = on ? `${Math.max(0, SHOW.maxS - Math.floor((Date.now() - started) / 1000))}` : ''
  }
  // (a demonstration that is written up never takes this long: the server's own limit is 90 s; past it the button is let go)
  let workTimer = 0
  const to = (s, text) => {
    state = s; if (text != null) say(text)
    clearTimeout(workTimer)
    if (s === 'working') workTimer = setTimeout(() => { if (state === 'working') idle(WORDS.slow) }, 150000)
    drawButton()
  }
  const idle = text => { clearInterval(tick); tick = null; vc = null; ac = null; id = ''; to('idle', text) }

  // the server's answer to "may I start" (demo.ready or demo.refused) is waited for here
  const ask = () => new Promise(resolve => {
    const t = setTimeout(() => { wait = null; resolve({ refused: true, text: WORDS.offline }) }, 6000)
    wait = m => { clearTimeout(t); wait = null; resolve(m) }
    send({ type: 'demo.begin' })
  })

  async function begin() {
    if (state !== 'idle') return
    if (!connId()) { toast(WORDS.offline); return }
    to('asking', WORDS.asking)
    const r = await ask()
    if (r.type !== 'demo.ready') { const t = r.budget ? WORDS.budget : r.text || WORDS.offline; idle(t); toast(t); return }
    id = r.id
    denied = ''
    // the video first (the browser's prompt; the frame is not recorded until it is answered), where the server has a
    // model for it and the browser can share a screen
    vc = null
    if (r.video && videoSupported()) {
      const frame = code.frameEl()
      if (frame) {
        const v = createVideoCapture({ frameEl: frame })
        const b = await v.begin()
        if (!b.ok && b.detail) { console.info('Show the problem: no video:', b.why, b.detail); button.dataset.noVideo = `${b.why}: ${b.detail}` }
        if (b.ok) vc = v
        else denied = b.why === 'denied' ? WORDS.denied : b.why === 'notfound' ? WORDS.notfound : b.why === 'surface' ? WORDS.surface : WORDS.nosupport
      } else denied = WORDS.nosupport
    } else if (r.video) denied = WORDS.nosupport
    if (state !== 'asking') { vc?.abort(); vc = null; return }   // (Stop everything came while the prompt was open)
    code.demoStart()
    started = Date.now()
    state = 'capturing'
    say(WORDS.capturing(SHOW.maxS))
    if (denied) toast(denied)
    drawButton()
    // (the seconds are on the button for the eye; the line, which a screen reader announces each time it changes, says the
    // time left only at the start, at 10 and at 5)
    let spoken = SHOW.maxS
    tick = setInterval(() => {
      const left = Math.ceil(SHOW.maxS - (Date.now() - started) / 1000)
      if (left <= 0) { finish(); return }
      if ((left === 10 || left === 5) && spoken !== left) { spoken = left; line.textContent = denied ? `${WORDS.capturing(left)} ${denied}` : WORDS.capturing(left) }
      drawButton()
    }, 500)
    line.textContent = denied ? `${WORDS.capturing(SHOW.maxS)} ${denied}` : WORDS.capturing(SHOW.maxS)
  }

  // the demonstration ends (the second press, or the cap): what was captured is posted once
  async function finish() {
    if (state !== 'capturing') return
    clearInterval(tick); tick = null
    const ms = Date.now() - started
    const myId = id, v = vc
    vc = null
    to('sending', WORDS.sending)
    const [res, clip] = await Promise.all([code.demoStop(), v ? v.end().catch(() => null) : null])
    if (state !== 'sending') return   // (Stop everything came meanwhile)
    if (ms < SHOW.minMs) { send({ type: 'demo.cancel', why: 'too short' }); return idle(WORDS.tooShort) }
    const pictures = (res?.pictures || []).filter(p => p.image instanceof Blob && p.image.type === 'image/jpeg' && p.image.size <= SHOW.pictureMax).slice(0, 6)
    const video = clip?.blob && clip.blob.size > 0 ? clip : null
    if (!pictures.length && !video) { send({ type: 'demo.cancel', why: 'nothing captured' }); return idle(WORDS.nothing) }
    const head = {
      ms: Math.min(ms, 60000),
      timeline: Array.isArray(res?.timeline) ? res.timeline.slice(0, 300) : [],
      pictures: pictures.map(p => ({ t: p.t, why: p.why, w: p.w, h: p.h, notes: p.notes, bytes: p.image.size })),
      video: video ? { bytes: video.blob.size, ms: video.ms } : null,
    }
    const hb = new TextEncoder().encode(JSON.stringify(head))
    const len = new Uint8Array(4); new DataView(len.buffer).setUint32(0, hb.length)
    const body = new Blob([len, hb, ...pictures.map(p => p.image), ...(video ? [video.blob] : [])])
    const extra = video?.cut ? ` ${WORDS.cut(video.cut)}` : ''
    ac = new AbortController()
    try {
      const r = await fetch(`api/demo?c=${encodeURIComponent(connId())}&id=${encodeURIComponent(myId)}`, { method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body, signal: ac.signal })
      if (state !== 'sending') return
      const j = await r.json().catch(() => ({}))
      if (!r.ok) return idle(j.error || `It was refused (HTTP ${r.status}).`)
      to('working', `${WORDS.working}${denied ? ` ${denied}` : ''}${extra}`)
    } catch (e) {
      if (state === 'sending') idle(e?.name === 'AbortError' ? WORDS.stopped : 'It could not be sent. Check the connection and try again.')
    }
  }

  // what the server says as it goes
  function handle(m) {
    if (m.type === 'demo.ready' || m.type === 'demo.refused') { wait?.(m); return true }
    if (m.type !== 'demo.status') return false
    if (state === 'idle' && m.state !== 'dropped') return true   // (a late word for one that was stopped)
    if (m.state === 'working') { if (state === 'sending') to('working', WORDS.working); return true }
    if (m.state === 'written') { to('idle', WORDS.written); return true }
    if (m.state === 'budget') { idle(WORDS.budget); toast(WORDS.budget); return true }
    if (m.state === 'failed') { idle(m.text || 'It could not be written up.'); return true }
    return true
  }

  // Stop everything: whatever is captured is thrown away, and whatever is being sent is cut off
  function stopAll() {
    if (state === 'idle') return
    clearInterval(tick); tick = null
    vc?.abort(); vc = null
    ac?.abort()
    code.demoDrop()
    wait?.({ type: 'demo.refused', text: WORDS.stopped })
    idle(WORDS.stopped)
  }

  button.onclick = () => (state === 'capturing' ? finish() : begin())
  drawButton()
  return { handle, stopAll, state: () => state }
}
export { VIDEO }
