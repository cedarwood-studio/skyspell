// Include a replay: before a replay of the app goes out beside its shared link, the owner sees every version and every
// caption, and leaves in only what they want. A caption is what was said or typed before a change (or the request as the
// builder got it), on by default only for a change a request made; the voice's replies are listed, off. Any caption
// can be edited or switched off, any version dropped, the start and end trimmed. "Watch it" plays it as it would be
// published, in a new tab, from this server; "Publish the replay" sends only what is left (src/server/server.ts, "replay").
export function createReplayDraft({ $, send, toast, notice }) {
  let d = null, shareId = '', busy = false
  const dlg = $('replayDlg')
  const clock = at => { const t = new Date(at); return isNaN(t) ? '' : t.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' }) }
  const since = (at, t0) => { const s = Math.max(0, Math.round((at - t0) / 1000)); return s < 3600 ? `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}` : clock(at) }
  const BY = { start: 'Start', build: 'Build', quick_edit: 'Quick change', edit: 'Change', land: 'Background job', change_of_mind: 'Change', undo: 'Undo', redo: 'Redo', repair: 'Automatic repair', set_conventions: 'Units', now: 'As it is now' }
  const FROM = { said: 'what was said before it', typed: 'what was typed before it', request: 'the request as the builder got it' }

  function open(id) {
    shareId = String(id || '')
    if (!shareId) return toast('Share the app first.')
    d = null
    $('replayList').textContent = ''
    $('replaySum').textContent = 'Reading how it was made...'
    dlg.hidden = false
    document.body.classList.add('replay-open')
    $('replayClose').focus()
    send({ type: 'replay-draft' })
  }
  function close() { dlg.hidden = true; document.body.classList.remove('replay-open'); $('replayBtn')?.focus() }

  // what the owner has left in, as the server takes it
  function selection() {
    const keep = [], on = [], captions = {}, replies = [], reply_text = {}
    for (const li of $('replayList').querySelectorAll('li[data-i]')) {
      const i = Number(li.dataset.i)
      if (li.querySelector('.rv-keep input').checked) keep.push(i)
      const c = li.querySelector('.rv-cap-on')
      if (c?.checked) { on.push(i); captions[i] = li.querySelector('textarea').value }
    }
    for (const li of $('replayList').querySelectorAll('li[data-j]')) {
      const j = Number(li.dataset.j)
      if (li.querySelector('.rv-cap-on').checked) { replies.push(j); reply_text[j] = li.querySelector('textarea').value }
    }
    return { keep, on, captions, replies, reply_text, from: Number($('replayFrom').value), to: Number($('replayTo').value) }
  }
  function summarize() {
    if (!d) return
    const s = selection()
    const inRange = i => i >= s.from && i <= s.to
    const versions = s.keep.filter(inRange).length
    const caps = s.on.filter(i => inRange(i) && s.keep.includes(i) && String(s.captions[i]).trim()).length + s.replies.filter(j => String(s.reply_text[j]).trim()).length
    for (const li of $('replayList').querySelectorAll('li[data-i]')) li.classList.toggle('out', !inRange(Number(li.dataset.i)))
    // versions that hold data from a file the user attached: publishing them publishes that data
    const withData = d.items.filter(it => it.data?.length && inRange(it.i) && s.keep.includes(it.i))
    const files = [...new Set(withData.flatMap(it => it.data))]
    $('replayData').hidden = !withData.length
    $('replayData').textContent = withData.length ? `${withData.length === 1 ? `Version ${withData[0].i + 1} holds` : `Versions ${listOf(withData.map(it => String(it.i + 1)))} hold`} data from ${listOf(files)}. Publishing ${withData.length === 1 ? 'it' : 'them'} makes that data public: anyone with the link can see it. Untick ${withData.length === 1 ? 'that version' : 'those versions'} to keep it private.` : ''
    $('replaySum').textContent = `${versions} of ${d.items.length} version${d.items.length === 1 ? '' : 's'} and ${caps} caption${caps === 1 ? '' : 's'} will be published.`
    $('replayPublish').disabled = !versions || busy
    $('replayWatch').disabled = !versions || busy
  }
  const listOf = xs => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`)
  function row(cls, attrs) { const li = document.createElement('li'); li.className = cls; Object.assign(li.dataset, attrs); return li }
  function captionBox(text, on, label, from) {
    const box = document.createElement('div'); box.className = 'rv-cap'
    const l = document.createElement('label'); l.className = 'check'
    const cb = Object.assign(document.createElement('input'), { type: 'checkbox', className: 'rv-cap-on', checked: on })
    l.append(cb, ` ${label}`)
    const ta = Object.assign(document.createElement('textarea'), { rows: 2, maxLength: 280, value: text })
    ta.setAttribute('aria-label', label)
    ta.disabled = !on
    cb.onchange = () => { ta.disabled = !cb.checked; summarize() }
    ta.oninput = summarize
    box.append(l, ta)
    if (from) box.append(Object.assign(document.createElement('span'), { className: 'rv-from', textContent: `From ${from}.` }))
    return box
  }
  function draw(m) {
    d = m
    const t0 = m.items[0]?.at || 0
    $('replayApprox').hidden = !m.approx
    for (const sel of [$('replayFrom'), $('replayTo')]) {
      sel.textContent = ''
      for (const it of m.items) sel.append(new Option(`${it.i + 1} · ${BY[it.by] || 'Change'} · ${since(it.at, t0)}`, String(it.i)))
    }
    $('replayFrom').value = '0'; $('replayTo').value = String(m.items.length - 1)
    const list = $('replayList'); list.textContent = ''
    for (const it of m.items) {
      const li = row('rv', { i: it.i })
      const keep = document.createElement('label'); keep.className = 'rv-keep check'
      const cb = Object.assign(document.createElement('input'), { type: 'checkbox', checked: true })
      cb.setAttribute('aria-label', `Keep version ${it.i + 1}`)
      cb.onchange = () => { li.classList.toggle('dropped', !cb.checked); summarize() }
      keep.append(cb, Object.assign(document.createElement('span'), { textContent: `Version ${it.i + 1} · ${BY[it.by] || 'Change'} · ${since(it.at, t0)}` }))
      li.append(keep)
      if (it.data?.length) li.append(Object.assign(document.createElement('span'), { className: 'rv-data', textContent: `Holds data from ${listOf(it.data)}: published with this version.` }))
      if (it.caption || it.from) li.append(captionBox(it.caption, it.on, `Caption for version ${it.i + 1}`, FROM[it.from]))
      list.append(li)
      // the voice's replies after this version, before the next
      const next = m.items[it.i + 1]?.at ?? Infinity
      for (const r of m.replies.filter(r => r.at >= it.at && r.at < next)) {
        const rl = row('rv rv-reply', { j: r.j })
        rl.append(captionBox(r.text, r.on, `The voice's reply after version ${it.i + 1}`, ''))
        list.append(rl)
      }
    }
    summarize()
  }
  function handle(m) {
    if (m.type === 'replay-draft') { if (!dlg.hidden) draw(m) }
    else if (m.type === 'replay-preview') { busy = false; summarize(); open2(m.url); say(m) }
    else if (m.type === 'replay-published') {
      busy = false
      toast(m.dropped ? `Replay published; ${m.dropped} version${m.dropped > 1 ? 's were' : ' was'} left out to fit the size limit.` : 'Replay published.', 6000)
      close()
      return { url: m.url, items: m.items }
    } else if (m.type === 'replay-error') { busy = false; summarize(); if (!dlg.hidden) $('replaySum').textContent = m.text; else notice(m.text) }
    return null
  }
  function say(m) {
    $('replaySum').textContent = `${m.versions} version${m.versions === 1 ? '' : 's'}, ${m.captions} caption${m.captions === 1 ? '' : 's'}, ${(m.bytes / 1048576).toFixed(1)} MB${m.dropped ? `; ${m.dropped} version${m.dropped > 1 ? 's' : ''} left out to fit the size limit` : ''}.`
  }
  // the preview in a tab of its own, as it will look when shared: the tab is opened on the press (a browser lets a page
  // open one only then) and shown the replay when the server has made it
  let tab = null
  function open2(url) {
    if (tab && !tab.closed) { tab.location.href = new URL(url, location.href).href; tab = null; return }
    toast('Allow this page to open a tab, then press Watch it again.')
  }
  const go = type => () => { if (!d || busy) return; busy = true; summarize(); send({ type, sel: selection(), id: shareId }) }
  $('replayWatch').onclick = () => {
    if (!d || busy) return
    tab = window.open('about:blank', '_blank')
    if (tab) { try { tab.opener = null } catch {} }
    go('replay-preview')()
  }
  $('replayPublish').onclick = go('replay-publish')
  $('replayClose').onclick = close
  $('replayFrom').onchange = () => { if (Number($('replayFrom').value) > Number($('replayTo').value)) $('replayTo').value = $('replayFrom').value; summarize() }
  $('replayTo').onchange = () => { if (Number($('replayTo').value) < Number($('replayFrom').value)) $('replayFrom').value = $('replayTo').value; summarize() }
  dlg.addEventListener('keydown', e => { if (e.key === 'Escape') close() })
  return { open, handle, close, selection }
}
