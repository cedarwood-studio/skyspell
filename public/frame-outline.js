// The outline: a compact text account of what the app has actually rendered and is showing, read from the live
// page in the frame (no network, no screenshot). It goes back to the voice model with every result, to the
// automatic check after every change, and to the edit model when a change is retried. Every part listed gets an
// id (#1, #2, ...) that point(target) can name; ids hold until the next outline.
//   SKY.outline() -> { text, vis, count, errors }
//     text: the outline, at most OUTLINE_MAX characters
//     vis:  a fingerprint of what is visible (text, boxes, colours, fonts), to tell whether anything on screen changed
//     count: the number of parts listed; errors: runtime errors since the last change, repeats collapsed
//     fails: what did not load from the internet and is still on the page ({kind, url})
//     requests: the app's own requests that failed since this version ran ({method, url, status}; status 0: no answer could be read)
// Written so a screenshot can later be produced beside it (SKY.outline stays the text half).
(() => {
  const OUTLINE_MAX = 1500
  const LINE_MAX = 110
  const SKIP = new Set(['style', 'script', 'template', 'title', 'head', 'meta', 'link', 'noscript'])
  const INLINE = new Set(['b', 'i', 'em', 'strong', 'small', 'span', 'code', 'mark', 'u', 's', 'sub', 'sup', 'abbr', 'kbd', 'br', 'time', 'q'])
  const CONTROL = new Set(['button', 'input', 'select', 'textarea', 'a'])
  const MARKS = 'rect,circle,ellipse,line,polyline,polygon,path'
  const one = s => String(s ?? '').replace(/\s+/g, ' ').trim()
  const cut = (s, n) => (s.length > n ? s.slice(0, n - 3) + '...' : s)
  const q = s => `"${cut(one(s), 60)}"`
  let ids = []   // outline id -> element, from the latest outline

  // the box of an element when it is visible at all, else null
  function shown(el) {
    const cs = getComputedStyle(el)
    if (cs.display === 'none' || cs.visibility === 'hidden' || +cs.opacity === 0) return null
    const r = el.getBoundingClientRect()
    return { r, cs, zero: r.width < 1 || r.height < 1 }
  }
  const ownText = el => one([...el.childNodes].filter(n => n.nodeType === 3).map(n => n.textContent).join(' '))
  // the text an element shows itself: its own text and that of inline children, not that of buttons or blocks inside
  const inlineText = el => one([...el.childNodes].map(n => (n.nodeType === 3 ? n.textContent : n.nodeType === 1 && INLINE.has(n.localName) ? (n.innerText ?? n.textContent) : ' ')).join(''))
  const textOf = el => one(el.innerText ?? el.textContent)
  const nameOf = el => `${el.localName}${el.classList.length ? '.' + [...el.classList].slice(0, 2).join('.') : ''}`
  const hash = str => { let h = 5381; for (let k = 0; k < str.length; k++) h = (h * 33 + str.charCodeAt(k)) | 0; return (h >>> 0).toString(36) }
  // the pictures inside a control (an icon beside its words, or in place of them). A control is listed as one part,
  // so without this an icon added, redrawn or resized inside a button changed nothing the check could see.
  const icons = el => [...el.querySelectorAll('svg, img')].filter(g => { const s = shown(g); return s && !s.zero && !g.parentElement.closest('svg') })
  // (its layout size, not its box on screen: a spinning icon's box changes every frame while nothing else does; a style
  // or class set on it, such as a rotation asked for, still counts)
  const iconSig = el => icons(el).map(g => { const cs = getComputedStyle(g); return `${g.localName}:${Math.round(parseFloat(cs.width) || 0)}x${Math.round(parseFloat(cs.height) || 0)}:${cs.color}:${hash(`${g.getAttribute('class') || ''}|${g.getAttribute('style') || ''}|${g.localName === 'img' ? g.currentSrc || g.src : g.innerHTML}`)}` }).join(',')
  // where on screen, roughly: only what helps (below the fold, or a narrow part's column)
  function where(r) {
    const W = innerWidth, H = innerHeight, t = []
    if (r.top >= H) t.push('below the fold')
    else if (r.bottom <= 0) t.push('scrolled past')
    if (r.width < W * 0.6) { const c = (r.left + r.width / 2) / W; t.push(c < 0.34 ? 'left' : c > 0.66 ? 'right' : 'middle') }
    return t.length ? ` (${t.join(', ')})` : ''
  }
  function labelFor(el) {
    const aria = el.getAttribute('aria-label') || el.getAttribute('title')
    if (aria) return aria
    if (el.id) { try { const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`); if (l) return textOf(l) } catch {} }
    const wrap = el.closest('label')
    if (wrap) return one(ownText(wrap) || textOf(wrap).replace(el.value || '', ''))
    return el.getAttribute('placeholder') || el.getAttribute('name') || ''
  }
  function control(el) {
    const n = el.localName
    const state = []
    if (el.disabled) state.push('disabled')
    if (n === 'button' || el.getAttribute('role') === 'button' || (n === 'input' && /^(button|submit|reset)$/.test(el.type))) {
      const words = textOf(el) || el.value
      const t = words || el.getAttribute('aria-label') || el.getAttribute('title') || (el.querySelector('svg') ? 'icon' : '')
      if (el.getAttribute('aria-pressed') === 'true') state.push('pressed')
      return `button ${q(t)}${words && icons(el).length ? ' with an icon' : ''}${state.length ? ` [${state.join(', ')}]` : ''}`
    }
    if (n === 'a') return `link ${q(textOf(el) || el.getAttribute('aria-label') || '')}`
    if (n === 'select') return `select ${q(labelFor(el))} = ${q(el.selectedOptions?.[0]?.textContent || '')}${el.options ? ` (${el.options.length} options)` : ''}`
    if (n === 'input' && /^(checkbox|radio)$/.test(el.type)) return `${el.type} ${q(labelFor(el))} ${el.checked ? 'checked' : 'unchecked'}${state.length ? ` [${state.join(', ')}]` : ''}`
    if (n === 'input' && el.type === 'range') return `slider ${q(labelFor(el))} = ${el.value} (${el.min || 0} to ${el.max || 100})`
    const v = el.value
    return `${n === 'textarea' ? 'text area' : `input${el.type && el.type !== 'text' ? ' ' + el.type : ''}`} ${q(labelFor(el))} ${v ? `= ${q(v)}` : '(empty)'}${state.length ? ` [${state.join(', ')}]` : ''}`
  }
  // children that repeat (the same tag and class), three or more of them, or the items of a list or table
  function repeated(el, kids) {
    if (/^(ul|ol)$/.test(el.localName) && kids.length) return kids
    if (kids.length < 3) return null
    const sig = k => `${k.localName}.${k.className && typeof k.className === 'string' ? k.className.split(/\s+/).filter(c => !/^(active|selected|done|checked|completed|current|on|off|win|winner|x|o)$/i.test(c)).sort().join('.') : ''}`
    const counts = new Map()
    for (const k of kids) counts.set(sig(k), (counts.get(sig(k)) || 0) + 1)
    const [best, n] = [...counts].sort((a, b) => b[1] - a[1])[0]
    return n >= 3 && n >= kids.length * 0.6 ? kids.filter(k => sig(k) === best) : null
  }
  function graphic(el) {
    if (el.localName === 'canvas') return 'canvas (drawn by script)'
    if (el.localName === 'img') return `image ${q(el.alt || '')}`
    const marks = el.querySelectorAll(MARKS).length, texts = el.querySelectorAll('text').length
    const words = one([...el.querySelectorAll('text')].slice(0, 4).map(t => t.textContent).join(' | '))
    return `${marks >= 3 ? 'chart' : 'picture'} svg with ${marks} mark${marks === 1 ? '' : 's'}${texts ? `, ${texts} label${texts === 1 ? '' : 's'}${words ? ` ${q(words)}` : ''}` : ''}`
  }

  // style facts for the part the user points at, so "what font size is that?" has an answer
  const hex = c => { const m = String(c).match(/[\d.]+/g); if (!m || m.length < 3) return c; const [r, g, b, a = 1] = m.map(Number); return a === 0 ? 'transparent' : '#' + [r, g, b].map(v => Math.round(v).toString(16).padStart(2, '0')).join('') + (a < 1 ? ` at ${Math.round(a * 100)}% opacity` : '') }
  function styleFacts(el) {
    const cs = getComputedStyle(el), r = el.getBoundingClientRect()
    let bg = 'transparent'
    for (let e = el; e && e !== document.documentElement; e = e.parentElement) { const b = getComputedStyle(e).backgroundColor; if (b && b !== 'transparent' && !/rgba\(.*, 0\)$/.test(b)) { bg = hex(b); break } }
    const fam = cs.fontFamily.split(',')[0].replace(/["']/g, '').trim()
    return `font ${cs.fontSize} ${fam}${+cs.fontWeight >= 600 ? ' bold' : ''}${cs.fontStyle === 'italic' ? ' italic' : ''}, text ${hex(cs.color)} on ${bg}, ${Math.round(r.width)}x${Math.round(r.height)} px${parseFloat(cs.borderRadius) ? `, corners ${cs.borderRadius}` : ''}${parseFloat(cs.borderTopWidth) ? `, border ${cs.borderTopWidth} ${hex(cs.borderTopColor)}` : ''}`
  }

  SKY.outline = () => {
    const root = document.getElementById('root')
    const layer = SKY.layer
    const lines = [], vis = [], flags = []
    ids = []
    const add = (el, s, r) => { ids.push(el); lines.push(cut(`#${ids.length} ${s}${r ? where(r) : ''}`, LINE_MAX)); return ids.length }
    const fp = (el, r, cs, t) => vis.push(`${el.localName}|${t}|@${Math.round(r.left)},${Math.round(r.top)}@|${Math.abs(r.width - innerWidth) < 1 ? 'W' : Math.round(r.width)},${Math.abs(r.height - innerHeight) < 1 ? 'H' : Math.round(r.height)}|${cs.color}|${cs.backgroundColor}|${cs.backgroundImage}|${cs.fontSize}|${cs.fontWeight}|${cs.fontStyle}|${cs.fontFamily}|${cs.textDecorationLine}|${cs.textTransform}|${cs.letterSpacing}|${cs.textAlign}|${cs.borderTopColor}|${cs.borderTopWidth}|${cs.borderTopStyle}|${cs.borderTopLeftRadius}|${cs.boxShadow}|${cs.opacity}|${cs.transform}|${cs.animationName}`)
    function visit(el) {
      if (!el || el.nodeType !== 1 || SKIP.has(el.localName) || (layer && layer.contains(el))) return
      const s = shown(el)
      if (!s) return
      const { r, cs } = s
      const n = el.localName
      if (s.zero) {
        // a part with a name of its own and something inside that takes no room: worth flagging (an empty chart)
        if (el.classList.length && cs.display !== 'contents' && (el.children.length || /chart|graph|list|log|board|grid|canvas|plot/i.test(el.className)) && flags.length < 3)
          flags.push(`${nameOf(el)} takes no room (${Math.round(r.width)}x${Math.round(r.height)})`)
        if (cs.display !== 'contents' && cs.overflow !== 'visible') return
      }
      // a layer over the whole window with nothing on it (a dimmed overlay, an empty modal): everything under it is
      // listed, but the user sees only the layer
      if ((cs.position === 'fixed' || cs.position === 'absolute') && r.width * r.height >= innerWidth * innerHeight * 0.8 && r.left <= 1 && r.top <= 1) {
        const paintedBg = cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent' || cs.backgroundImage !== 'none' || cs.backdropFilter && cs.backdropFilter !== 'none'
        if (paintedBg && !textOf(el) && !el.querySelector('svg, canvas, img, button, input, select, textarea')) { fp(el, r, cs, 'cover'); flags.unshift(`${nameOf(el)} covers the screen and shows nothing`); return }
      }
      if (n === 'svg' || n === 'canvas' || n === 'img') { fp(el, r, cs, el.querySelectorAll(MARKS).length); add(el, graphic(el), r); return }
      if (/^h[1-6]$/.test(n)) { const t = textOf(el); fp(el, r, cs, t); add(el, `${n} ${q(t)}`, r); return }
      if (CONTROL.has(n) || el.getAttribute('role') === 'button') { const c = control(el); fp(el, r, cs, c + iconSig(el)); add(el, c, r); return }
      const kids = [...el.children].filter(k => !SKIP.has(k.localName) && shown(k) && !shown(k).zero)
      const rep = el.localName === 'table' ? [...el.querySelectorAll('tr')].filter(k => shown(k)) : repeated(el, kids)
      if (rep && rep.length) {
        const texts = rep.map(k => cut(textOf(k), 40))
        const filled = texts.filter(Boolean).length
        const isCtl = CONTROL.has(rep[0].localName) || rep[0].getAttribute('role') === 'button'
        const kind = el.localName === 'table' ? 'table' : cs.display.includes('grid') ? 'grid' : 'list'
        const what = el.localName === 'table' ? 'rows' : isCtl ? `${rep[0].localName === 'a' ? 'link' : rep[0].localName}s` : 'items'
        const inside = isCtl ? null : rep[0].querySelector('button, input, select, a, [role=button]')
        fp(el, r, cs, texts.join('/'))
        for (const k of rep.slice(0, 12)) { const kr = k.getBoundingClientRect(); fp(k, kr, getComputedStyle(k), textOf(k) + iconSig(k)) }
        // a board: say which cells hold what; a list: its first items
        const body = !filled ? 'all empty' : isCtl && rep.length <= 16 && texts.every(x => x.length <= 3) ? texts.map(x => x || '_').join(' ') : `${texts.slice(0, 3).map(q).join(' | ')}${rep.length > 3 ? ' | ...' : ''}`
        add(el, `${kind} of ${rep.length} ${what}: ${body}${inside ? `; each with a ${control(inside).split(' ')[0]}` : ''}`, r)
        return
      }
      const own = ownText(el)
      const onlyInline = [...el.children].every(k => INLINE.has(k.localName))
      if (own || (onlyInline && el.children.length && textOf(el))) {
        const t = onlyInline ? textOf(el) : inlineText(el)
        fp(el, r, cs, t)
        add(el, `text ${q(t)}`, r)
        if (onlyInline) return
      } else if (!kids.length && !s.zero) {
        // a box with nothing in it: flagged when it is large or painted (an empty panel where a chart should be)
        const painted = (cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent') || parseFloat(cs.borderTopWidth) > 0 || cs.backgroundImage !== 'none'
        fp(el, r, cs, '')
        if (painted && r.width * r.height > innerWidth * innerHeight * 0.03 && flags.length < 3) flags.push(`${nameOf(el)} is an empty box (${Math.round(r.width)}x${Math.round(r.height)})`)
        return
      } else fp(el, r, cs, '')
      for (const k of el.children) visit(k)
    }
    const body = getComputedStyle(document.body)
    vis.push(`body|${body.backgroundColor}|${body.color}|${body.fontFamily}`)
    if (root) for (const k of root.children) visit(k)
    // runtime errors since the last change, repeats collapsed
    const errs = [...(SKY.errorsSince?.values() || [])]
    const tail = []
    const focus = SKY.pointedEl?.()
    if (focus && focus.isConnected) { try { tail.push(cut(`pointed at: ${focus.localName} ${q(textOf(focus))}${SKY.outlineIdOf(focus) ? ` (${SKY.outlineIdOf(focus)})` : ''}: ${styleFacts(focus)}`, 260)) } catch {} }
    if (flags.length) tail.push(`flagged: ${flags.join('; ')}`)
    if (errs.length) tail.push(`errors since the last change: ${errs.slice(0, 3).map(e => `${cut(one(e.message), 140)}${e.count > 1 ? ` (x${e.count})` : ''}`).join('; ')}`)
    // what did not load from the internet and is still on the page
    const fails = SKY.currentFails?.() || []
    if (fails.length) tail.push(`did not load: ${fails.slice(0, 3).map(f => `${f.kind} ${cut(f.url, 120)}`).join('; ')}`)
    // the app's own requests (fetch, XMLHttpRequest) that failed since this version ran: method, URL and status, or no answer
    const reqs = SKY.currentRequestFails?.() || []
    if (reqs.length) tail.push(`requests that failed: ${reqs.slice(-3).map(r => `${r.method} ${cut(r.url, 160)} ${r.status ? `(answered ${r.status})` : '(no answer: blocked by the browser, as for a service that does not allow other sites, or a network error)'}`).join('; ')}`)
    const doc = document.documentElement
    const more = Math.max(0, doc.scrollHeight - scrollY - innerHeight)
    const head = `window ${innerWidth}x${innerHeight}${more > 20 ? `, ${Math.round(more)}px more below` : ''}${ids.length ? '' : '; nothing visible'}`
    let text = head
    const room = OUTLINE_MAX - tail.join('\n').length - 40
    let i = 0
    for (; i < lines.length && text.length + lines[i].length + 1 < room; i++) text += '\n' + lines[i]
    if (i < lines.length) text += `\n... ${lines.length - i} more parts`
    if (tail.length) text += '\n' + tail.join('\n')
    // two fingerprints: with positions, and without (a window that changed size moves a centred app without any
    // change to the app); the check compares positions only when the window is the same size
    const all = vis.join('\n')
    return { text: text.slice(0, OUTLINE_MAX), vis: hash(all), vis2: hash(all.replace(/@[^@]*@/g, '')), win: `${innerWidth}x${innerHeight}`, count: ids.length, errors: errs.slice(0, 5).map(e => ({ message: cut(one(e.message), 300), count: e.count, kind: e.kind })), fails: fails.slice(0, 5).map(f => ({ kind: f.kind, url: cut(f.url, 300) })), requests: reqs.slice(-5) }
  }
  // the element an outline id names, from the latest outline
  // the outline id of an element or of the nearest listed part that holds it, from the latest outline
  SKY.outlineIdOf = el => { for (let e = el; e && e !== document.body; e = e.parentElement) { const i = ids.indexOf(e); if (i >= 0) return `#${i + 1}` } return null }
  SKY.outlineElement = id => { const n = Number.parseInt(String(id).replace(/^#/, ''), 10); const el = ids[n - 1]; return el && el.isConnected ? el : null }
})()
