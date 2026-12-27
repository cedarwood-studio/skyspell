// Earlier apps: the menu of apps saved on the server, read when it is opened (approved ones first), Rename, and loading one
// back with its kind. ctx: $ (an element by id), send (a message to the server), status (the status line) and isLive
// (whether a session runs: the menu will not load an app under one). Returns kindLabel (the name of a kind of app, which
// the shared list and the loaded message use too), loadSaved (read the list, once for a focus and a pointerdown together)
// and loadAgain (read it afresh, after a rename).
import { when } from './page-words.js'

export function createSavedMenu({ $, send, status, isLive }) {
  const kindLabel = id => [...$('targetSel').options].find(o => o.value === id)?.textContent || id
  let savedLoading = null
  function loadSaved() { return (savedLoading ||= readSaved().finally(() => { savedLoading = null })) }   // (focus and pointerdown come together)
  async function readSaved() {
    let apps = []
    try { apps = (await (await fetch('api/saved')).json()).apps || [] } catch {}
    const sel = $('savedSel')
    sel.textContent = ''
    sel.append(new Option(apps.length ? `Earlier apps (${apps.length})` : 'Earlier apps (none yet)', ''))
    // approved apps first, then the rest; each: its name, then when and what kind
    for (const [title, list] of [['Approved', apps.filter(a => a.approved)], ['Recent', apps.filter(a => !a.approved)]]) {
      if (!list.length) continue
      const g = Object.assign(document.createElement('optgroup'), { label: title })
      for (const a of list) g.append(new Option(`${a.approved ? '★ ' : ''}${a.label} · ${kindLabel(a.target)} · ${when(a.at)}`, a.id))
      sel.append(g)
    }
    sel.value = ''
  }
  for (const ev of ['focus', 'pointerdown']) $('savedSel').addEventListener(ev, loadSaved)
  $('renameBtn').onclick = () => {
    const name = prompt('A name for the app on screen (it shows in Earlier apps):')
    if (name && name.trim()) send({ type: 'rename', name: name.trim().slice(0, 60) })
  }
  $('savedSel').onchange = () => {
    const id = $('savedSel').value
    $('savedSel').value = ''
    if (!id) return
    if (isLive()) { status('Stop the session before loading an earlier app.'); return }
    status('Loading...')
    send({ type: 'restore', id })
  }
  function loadAgain() { savedLoading = null; loadSaved() }
  return { kindLabel, loadSaved, loadAgain }
}
