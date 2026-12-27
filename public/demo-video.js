// Show the problem, the video half: a short, small clip of the app's frame and nothing else, made on this device.
// The browser's screen capture (getDisplayMedia) can only be asked for a tab, a window or a screen, never for one part
// of the page, so the rest is cut away here before anything is recorded: each captured frame is drawn into a canvas
// clipped to the app frame's rectangle, and only the canvas is recorded. Where the browser has region capture
// (Chromium: CropTarget), the capture itself is cropped to the frame first. Otherwise the page paints the frame
// one solid, unusual colour for a moment and finds that rectangle in the captured picture, so the crop is read from
// what the capture really shows, however it is scaled. When the frame cannot be found, nothing is recorded and the
// capture is closed at once.
//
// What may be shared for video: this tab (Chromium offers it first; with region capture the browser crops to the frame
// itself) or this window. A whole screen, or a surface whose type the browser does not say, is refused at once: the
// stream is stopped before a frame is read and the pictures and the timeline go alone. In a window share the frame is
// kept marked by a thin ring painted over its edge (outside the crop), found again in the capture about twice a second:
// when the ring cannot be confirmed (the window moved, or something is over the frame's edge), when the page loses focus
// or is hidden, or when the frame changes size or place, the clip ends there. What a window share can still show over
// the frame, and this cannot see, is something painted over the middle of it by another program: the browser's own
// sharing indicator, another window dragged across it, an operating system notification.
// No audio is asked for. The clip is held in memory; this module never downloads or stores it.
export const VIDEO = { fps: 5, side: 640, bps: 300000, maxMs: 20000, maxBytes: 4 * 1024 * 1024 }
const MARK = [255, 0, 255]

const wait = ms => new Promise(r => setTimeout(r, ms))
export function videoSupported() {
  return !!(navigator.mediaDevices?.getDisplayMedia && window.MediaRecorder && HTMLCanvasElement.prototype.captureStream)
}
const typeFor = () => ['video/webm;codecs=vp8', 'video/webm;codecs=vp9', 'video/webm', 'video/mp4'].find(t => MediaRecorder.isTypeSupported(t)) || ''

// where the solid colour is in a drawn picture: { x, y, w, h } in the picture's pixels, or null
export function findMark(data, W, H) {
  let x0 = W, y0 = H, x1 = -1, y1 = -1, n = 0
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      const i = (y * W + x) * 4
      if (data[i] > 190 && data[i + 1] < 90 && data[i + 2] > 190) { n++; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y }
    }
  }
  if (x1 < 0) return null
  const w = x1 - x0 + 1, h = y1 - y0 + 1
  return n / (w * h) > 0.9 ? { x: x0, y: y0, w, h } : null
}

// frameEl: the app's iframe. Returns { begin(), end(), abort() }.
export function createVideoCapture({ frameEl, limits = VIDEO }) {
  let stream = null, vid = null, out = null, rec = null, timer = null, chunks = [], bytes = 0, started = 0, ended = null
  let drawn = 0, crop = null, rect0 = null, win0 = null, cut = '', region = false, doneP = null, closed = false, ringEl = null, ringAt = null, surface = '', regionWhy = ''

  const rect = () => { const r = frameEl.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height } }
  // (the window's place on the screen is not read: screenX and screenY are always 0 on Wayland; a window share is watched through its ring)
  const winKey = () => `${window.innerWidth},${window.innerHeight},${devicePixelRatio}`
  const frameVideo = async () => {
    for (let i = 0; i < 100 && (!vid.videoWidth || vid.readyState < 2); i++) await wait(50)
    return vid.videoWidth > 0
  }
  function release() {
    clearInterval(timer); timer = null
    stream?.getTracks().forEach(t => t.stop()); stream = null
    if (vid) { vid.srcObject = null; vid.remove(); vid = null }
    ringEl?.remove(); ringEl = null
    out = null
  }

  // find the frame in what is being captured: paint it one colour, look for that colour, take the paint off
  async function calibrate() {
    const r = rect()
    if (r.w < 8 || r.h < 8) return null
    const mark = document.createElement('div')
    mark.style.cssText = `position:fixed;left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px;background:rgb(${MARK});z-index:2147483647;pointer-events:none`
    mark.setAttribute('aria-hidden', 'true')
    document.body.append(mark)
    const probe = document.createElement('canvas')
    let found = null
    try {
      for (let i = 0; i < 14 && !found; i++) {
        await wait(i === 0 ? 350 : 150)
        if (!vid.videoWidth) continue
        probe.width = vid.videoWidth; probe.height = vid.videoHeight
        const c = probe.getContext('2d', { willReadFrequently: true })
        c.drawImage(vid, 0, 0)
        const m = findMark(c.getImageData(0, 0, probe.width, probe.height).data, probe.width, probe.height)
        // the shape of what was found must be the frame's (it is scaled, never stretched)
        if (m && Math.abs(m.w / m.h - r.w / r.h) / (r.w / r.h) < 0.04) found = m
      }
    } finally { mark.remove() }
    if (!found) return null
    // a pixel in from each edge: the edges of a scaled, compressed picture blend with what is around the frame
    return { x: found.x + 1, y: found.y + 1, w: found.w - 2, h: found.h - 2, full: found, sc: found.w / r.w }
  }

  async function begin() {
    if (!videoSupported()) return { ok: false, why: 'unsupported' }
    const type = typeFor()
    if (!type) return { ok: false, why: 'unsupported' }
    try {
      stream = await navigator.mediaDevices.getDisplayMedia({ video: { frameRate: { ideal: 10, max: 15 }, displaySurface: 'browser' }, audio: false, preferCurrentTab: true, selfBrowserSurface: 'include', surfaceSwitching: 'exclude', monitorTypeSurfaces: 'exclude' })
    } catch (e) { stream = null; return { ok: false, why: e?.name === 'NotAllowedError' || e?.name === 'AbortError' ? 'denied' : 'unsupported' } }
    const track = stream.getVideoTracks()[0]
    // only a tab or this window: a screen, or a surface that is not said to be one of those, is refused before a frame is read
    surface = String(track.getSettings?.().displaySurface || '')
    if (surface !== 'browser' && surface !== 'window') {
      const detail = `${surface || 'no surface type'}`
      stream.getTracks().forEach(t => t.stop()); stream = null
      return { ok: false, why: 'surface', detail }
    }
    track.addEventListener('ended', () => { if (!closed) { cut ||= 'the share was ended'; stop() } })
    vid = document.createElement('video')
    vid.muted = true; vid.playsInline = true; vid.setAttribute('aria-hidden', 'true')
    vid.style.cssText = 'position:fixed;left:-9999px;top:0;width:16px;height:16px;opacity:0;pointer-events:none'
    document.body.append(vid)
    vid.srcObject = stream
    try { await vid.play() } catch {}
    if (!(await frameVideo())) { release(); return { ok: false, why: 'unsupported' } }
    // region capture first, where the browser has it and this is a tab capture. It is applied from the next frame on and,
    // seen to be intermittent, is checked: the picture must become the frame's shape. If it has not within two seconds it is
    // applied once more; if it still has not, the crop is taken off again (cropTo(null)) and the frame is found in the
    // whole picture as for any other capture.
    region = false
    rect0 = rect(); win0 = winKey()
    const shaped = () => Math.abs(vid.videoWidth / vid.videoHeight - rect0.w / rect0.h) / (rect0.w / rect0.h) <= 0.04
    if (window.CropTarget?.fromElement && track.cropTo && surface === 'browser') {
      for (let attempt = 0; attempt < 2 && !region; attempt++) {
        try {
          await track.cropTo(await CropTarget.fromElement(frameEl))
          for (let i = 0; i < 20 && !shaped(); i++) await wait(100)
          region = shaped()
        } catch (e) { regionWhy = `region capture failed (${e?.name})` }
      }
      if (region) { await wait(150); crop = { x: 0, y: 0, w: vid.videoWidth, h: vid.videoHeight } }
      else {
        regionWhy ||= `region capture gave ${vid.videoWidth}x${vid.videoHeight} for a frame of ${Math.round(rect0.w)}x${Math.round(rect0.h)}`
        try { await track.cropTo(null); await wait(600) } catch {}
      }
    }
    if (!region) {
      crop = await calibrate()
      if (!crop) { const detail = `${track.getSettings?.().displaySurface || 'unknown surface'}, ${vid?.videoWidth}x${vid?.videoHeight}, crop target ${!!window.CropTarget}${regionWhy ? `; ${regionWhy}` : ''}`; release(); return { ok: false, why: 'notfound', detail } }
    }
    // a window share: the frame's edge is marked by a ring, found again in the capture while recording; the crop is inside it
    if (!region && surface === 'window') {
      const r = rect0, sc = crop.sc || 1
      ringEl = document.createElement('div')
      ringEl.style.cssText = `position:fixed;left:${r.x}px;top:${r.y}px;width:${r.w}px;height:${r.h}px;box-sizing:border-box;border:3px solid rgb(${MARK});z-index:2147483647;pointer-events:none`
      ringEl.setAttribute('aria-hidden', 'true')
      document.body.append(ringEl)
      const f = crop.full, inset = Math.ceil(5 * sc)
      ringAt = { f, sc }
      crop = { x: f.x + inset, y: f.y + inset, w: f.w - 2 * inset, h: f.h - 2 * inset, full: f, sc }
    }
    // what is shown by the capture lags what is on screen: the paint is off the frame, but the stream may still carry it for a
    // moment. Recording starts only once the crop shows none of it, and the first picture drawn is of the app.
    if (!region) {
      const probe = document.createElement('canvas'); probe.width = crop.w; probe.height = crop.h
      const pc = probe.getContext('2d', { willReadFrequently: true })
      for (let i = 0; i < 40; i++) {
        pc.drawImage(vid, crop.x, crop.y, crop.w, crop.h, 0, 0, crop.w, crop.h)
        const d = pc.getImageData(Math.round(crop.w / 2), Math.round(crop.h / 2), 1, 1).data
        const edge = pc.getImageData(2, 2, 1, 1).data
        const marked = p => p[0] > 190 && p[1] < 90 && p[2] > 190
        if (!marked(d) && !marked(edge)) break
        await wait(60)
      }
      await wait(150)
    }
    // the ring, seen again: sixteen points along its middle in the picture the capture carries
    const rp = ringAt ? Object.assign(document.createElement('canvas'), { width: 1, height: 1 }) : null
    const rx = rp?.getContext('2d', { willReadFrequently: true })
    const ringSeen = () => {
      const { f, sc } = ringAt, o = 1.5 * sc
      const pts = []
      for (let i = 1; i <= 4; i++) { const t = i / 5; pts.push([f.x + f.w * t, f.y + o], [f.x + f.w * t, f.y + f.h - o], [f.x + o, f.y + f.h * t], [f.x + f.w - o, f.y + f.h * t]) }
      let hit = 0
      for (const [x, y] of pts) {
        rx.drawImage(vid, Math.floor(x), Math.floor(y), 1, 1, 0, 0, 1, 1)
        const p = rx.getImageData(0, 0, 1, 1).data
        if (p[0] > 150 && p[1] < 120 && p[2] > 150) hit++
      }
      return hit >= 12
    }
    const there = () => document.visibilityState === 'visible' && document.hasFocus()
    let ticks = 0, ringMisses = 0, away = 0
    const k = Math.min(1, limits.side / Math.max(crop.w, crop.h))
    const w = Math.max(16, Math.round(crop.w * k / 2) * 2), h = Math.max(16, Math.round(crop.h * k / 2) * 2)
    out = document.createElement('canvas'); out.width = w; out.height = h
    const ctx = out.getContext('2d')
    const draw = () => ctx.drawImage(vid, crop.x, crop.y, crop.w, crop.h, 0, 0, w, h)
    draw()
    const cs = out.captureStream(limits.fps)
    const ct = cs.getVideoTracks()[0]
    // (Firefox has requestFrame on the stream, Chromium on the track)
    const push = () => { try { (ct.requestFrame ? ct : cs).requestFrame?.() } catch {} }
    rec = new MediaRecorder(cs, { mimeType: type, videoBitsPerSecond: limits.bps })
    chunks = []; bytes = 0; ended = null; cut = ''; closed = false
    rec.ondataavailable = e => { if (e.data.size) { chunks.push(e.data); bytes += e.data.size; if (bytes > limits.maxBytes && !closed) { cut ||= 'it grew past its size limit'; stop() } } }
    doneP = new Promise(res => { rec.onstop = res })
    rec.start(1000)
    started = Date.now()
    timer = setInterval(() => {
      if (closed) return
      if (Date.now() - started >= limits.maxMs) { stop(); return }
      if (!region && (winKey() !== win0 || JSON.stringify(rect()) !== JSON.stringify(rect0))) { cut ||= 'the window or the app moved'; stop(); return }
      if (region && Math.abs(vid.videoWidth / vid.videoHeight - rect().w / rect().h) / (rect().w / rect().h) > 0.06) { cut ||= 'the app changed shape'; stop(); return }
      if (ringAt) {
        ticks++
        if (Date.now() - started > 1500) away = there() ? 0 : away + 1
        if (away >= 2) { cut ||= 'the page lost focus'; stop(); return }
        if (ticks % 2 === 0) { ringMisses = ringSeen() ? 0 : ringMisses + 1; if (ringMisses >= 2) { cut ||= "the app's place on the screen could not be confirmed"; stop(); return } }
      }
      draw(); push(); drawn++
    }, 1000 / limits.fps)
    return { ok: true, w, h, region, type }
  }

  function stop() {
    if (closed) return
    closed = true
    ended = Date.now()
    clearInterval(timer); timer = null
    try { if (rec && rec.state !== 'inactive') rec.stop() } catch {}
  }
  // the clip, or null when there is none
  async function end() {
    if (!rec) return null
    stop()
    await Promise.race([doneP, wait(3000)])
    const blob = chunks.length ? new Blob(chunks, { type: rec.mimeType || 'video/webm' }) : null
    const info = blob ? { blob, ms: Math.min(ended - started, limits.maxMs + 1000), w: out?.width || 0, h: out?.height || 0, type: blob.type, region, ...(cut ? { cut } : {}) } : null
    chunks = []; rec = null
    release()
    return info
  }
  // discard everything
  function abort() { closed = true; chunks = []; try { if (rec && rec.state !== 'inactive') { rec.ondataavailable = null; rec.stop() } } catch {} rec = null; release() }
  return { begin, end, abort, debug: () => ({ canvas: out, drawn, chunks: chunks.length, bytes }), active: () => !!rec && !closed, elapsed: () => (started ? (ended || Date.now()) - started : 0) }
}
