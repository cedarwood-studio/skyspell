// The page's layout: the panel's size (so the app beside it, or above it on a narrow window, is never covered), collapsing
// the panel, the app at a phone's size, and More. Its own state (whether phone size is wanted) is kept here and in
// localStorage. ctx: $ (an element by id) and send (a message to the server, sent only while the socket is up).
// Returns setPhone (window.skyspell's, for tests) and tellViewport (sent again by the socket's open).
export function createLayout({ $, send }) {
  // the panel's size, so the app beside it (or above it, on a narrow window) is never covered
  const measure = () => { const r = $('tool').getBoundingClientRect(); document.documentElement.style.setProperty('--tool-h', `${Math.ceil(r.height)}px`); document.documentElement.style.setProperty('--tool-w', `${Math.ceil(r.width)}px`) }
  new ResizeObserver(measure).observe($('tool'))
  measure()
  // collapse: the panel shrinks to the Talk button, and the app gets the room
  function setCollapsed(on) {
    document.body.classList.toggle('collapsed', on)
    $('collapseBtn').setAttribute('aria-expanded', String(!on))
    $('collapseBtn').title = on ? 'Show the panel' : 'Hide the panel: the app gets the room'
    $('collapseBtn').setAttribute('aria-label', on ? 'Show the panel' : 'Hide the panel')
    try { localStorage.setItem('skyspell-collapsed', on ? '1' : '') } catch {}
    measure()
  }
  $('collapseBtn').onclick = () => setCollapsed(!document.body.classList.contains('collapsed'))
  try { if (localStorage.getItem('skyspell-collapsed')) setCollapsed(true) } catch {}
  // Phone size: the app frame at a phone's viewport inside this page, so the app's own media queries respond as on a
  // phone (an iframe's viewport is its own size). Scaled down to fit a smaller window; remembered for this browser; not
  // offered on a phone itself (a narrow window or a touch screen without hover). The server is told, so the voice model
  // knows which size the user sees; the outline says it too (window 390x844).
  const PHONE = { w: 390, h: 844 }
  const onPhone = matchMedia('(max-width: 720px), (hover: none) and (pointer: coarse)')
  let phoneWanted = false
  try { phoneWanted = localStorage.getItem('skyspell-phone') === '1' } catch {}
  const phoneShown = () => phoneWanted && !onPhone.matches
  function fitPhone() {
    if (!document.body.classList.contains('phone')) return
    const c = $('canvas').getBoundingClientRect()
    const s = Math.max(0.25, Math.min(1, (c.width - 48) / (PHONE.w + 22), (c.height - 44) / (PHONE.h + 22)))
    document.documentElement.style.setProperty('--phone-scale', s.toFixed(3))
    $('canvas').dataset.size = `Phone size ${PHONE.w} × ${PHONE.h}${s < 1 ? `, shown at ${Math.round(s * 100)}%` : ''}`
  }
  function setPhone(on) {
    if (on != null) { phoneWanted = on; try { localStorage.setItem('skyspell-phone', on ? '1' : '') } catch {} }
    document.documentElement.style.setProperty('--phone-w', `${PHONE.w}px`); document.documentElement.style.setProperty('--phone-h', `${PHONE.h}px`)
    document.body.classList.toggle('phone', phoneShown())
    $('phoneBtn').setAttribute('aria-pressed', String(phoneShown()))
    fitPhone()
    tellViewport()
  }
  const tellViewport = () => send(phoneShown() ? { type: 'viewport', mode: 'phone', w: PHONE.w, h: PHONE.h } : { type: 'viewport', mode: 'full' })
  $('phoneBtn').onclick = () => setPhone(!phoneShown())
  onPhone.addEventListener('change', () => setPhone())
  new ResizeObserver(fitPhone).observe($('canvas'))
  setPhone()

  // More: the settings under the conversation, shown or hidden; remembered for this browser
  function setMore(on) {
    $('moreBody').hidden = !on
    $('moreBtn').setAttribute('aria-expanded', String(on))
    try { localStorage.setItem('skyspell-more', on ? '1' : '') } catch {}
  }
  $('moreBtn').onclick = () => setMore($('moreBody').hidden)
  try { if (localStorage.getItem('skyspell-more')) setMore(true) } catch {}
  return { setPhone, tellViewport }
}
