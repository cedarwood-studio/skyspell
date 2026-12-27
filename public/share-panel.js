// Share and the replay link: publishing the app on screen at a link (only the Share press and its confirm publish), the
// sites the shared page may reach, the list of shared links under More with Copy and Unshare, and the replay beside a
// link (replay-draft.js). It owns whether a share is under way (sharing), whether the server shares at all (shareOn) and
// the link last shown (shareId). ctx: $, send, toast, notice, drawControls and act (the buttons'), OFFLINE (the words for
// no connection), and getters for what the page holds: connId(), sockUp(), kindLabel(id).
import { createReplayDraft } from './replay-draft.js'
import { listOf, when } from './page-words.js'

export function createSharePanel({ $, send, toast, notice, drawControls, act, OFFLINE, connId, sockUp, kindLabel }) {
  let sharing = false, shareOn = false, shareId = ''
  act('shareBtn', () => { if (!sockUp()) return toast(OFFLINE); sharing = true; drawControls(); $('shareBtn').setAttribute('aria-busy', 'true'); send({ type: 'share' }) })
  // The sites the app calls, shown before anything is published: a shared page can send requests to exactly these and no others,
  // and only this confirm sends the list back (the server checks it against the app as it is then)
  let askReach = []
  function shareAsk(m) {
    sharing = false; $('shareBtn').removeAttribute('aria-busy'); drawControls()
    askReach = (m.reach || []).map(String)
    $('shareReach').textContent = `This page will be able to reach: ${listOf(askReach)}`
    $('shareAskWhy').textContent = (m.changed ? 'The sites the app calls have changed since you pressed Share: check the list. ' : '') + 'It can send requests to those sites and to no others, so anything a visitor types into it could go to them. Share it only if you trust them.'
    const off = (m.offsite || m.off || []).map(String)
    $('shareAskOff').textContent = off.length ? `Will not load on the shared page: pictures, styles, fonts or scripts from ${listOf(off)}.` : ''
    $('shareAskOff').hidden = !off.length
    $('shareAsk').hidden = false; $('shareLink').hidden = true; $('sharePanel').hidden = false
    $('shareConfirm').focus()
  }
  $('shareConfirm').onclick = () => { if (!connId() || !sockUp()) return toast(OFFLINE); sharing = true; drawControls(); $('shareBtn').setAttribute('aria-busy', 'true'); $('sharePanel').hidden = true; send({ type: 'share', confirm: askReach }) }
  $('shareCancel').onclick = () => { $('sharePanel').hidden = true; $('shareAsk').hidden = true; $('shareLink').hidden = false }
  function shareDone(m) {
    sharing = false; $('shareBtn').removeAttribute('aria-busy'); drawControls()
    if (m.type === 'share.error') { if (!m.id) notice(m.text); else { toast(m.text, 3500, { kind: 'error' }); send({ type: 'share.list' }) } return }
    $('shareAsk').hidden = true; $('shareLink').hidden = false
    $('shareUrl').value = m.url
    shareId = String(m.id || '')
    showReplayLink(m.items)
    // what the shared page cannot load, and the sites it was confirmed to reach
    const reach = Array.isArray(m.reach) ? m.reach.map(String) : []
    $('shareReached').textContent = reach.length ? `This page can reach: ${listOf(reach)}.` : ''
    $('shareReached').hidden = !reach.length
    const rep = String(m.report || '').replace(/^mailto:/, '').split('?')[0]
    $('shareReport').textContent = rep ? `Reports from visitors go to ${rep}.` : ''
    $('shareReport').hidden = !rep
    const off = Array.isArray(m.offsite) ? m.offsite.map(String) : []
    $('shareOff').textContent = off.length ? `Will not load on the shared page: pictures, styles, fonts or scripts from ${listOf(off)}. It loads those only from the usual library and picture sites.` : ''
    $('shareOff').hidden = !off.length
    $('sharePanel').hidden = false
    toast(m.again ? 'Already shared: the same link.' : 'Shared.')
    if (m.items) drawShared(m.items)
  }
  async function copyLink(url) {
    try { await navigator.clipboard.writeText(url); return true } catch {}
    const f = $('shareUrl'); const was = f.value
    f.value = url; f.select()
    let ok = false; try { ok = document.execCommand('copy') } catch {}
    f.value = was
    return ok
  }
  $('shareCopy').onclick = async () => { toast((await copyLink($('shareUrl').value)) ? 'Link copied.' : 'Select the link and copy it.') }
  $('shareUrl').onfocus = () => $('shareUrl').select()
  $('shareClose').onclick = () => { $('sharePanel').hidden = true }
  // a replay beside the link (replay-draft.js): the owner sees a draft first and publishes only what they leave in
  const replayDraft = createReplayDraft({ $, send, toast, notice })
  $('replayBtn').onclick = () => { if (!connId()) return toast(OFFLINE); replayDraft.open(shareId) }
  function showReplayLink(items) {
    const r = (items || []).find(s => s.id === shareId)?.replay
    $('replayLink').hidden = !r
    if (r) $('replayLink').href = r
    $('replayBtn').textContent = r ? 'Replace the replay' : 'Include a replay'
  }
  function drawShared(items) {
    const ul = $('sharedList'); ul.textContent = ''
    for (const s of items) {
      const li = document.createElement('li')
      const a = Object.assign(document.createElement('a'), { href: s.url, target: '_blank', rel: 'noopener noreferrer', textContent: s.name || 'App' })
      const meta = Object.assign(document.createElement('span'), { className: 'muted small', textContent: ` ${kindLabel(s.target)}, ${when(s.at)} ` })
      const copy = Object.assign(document.createElement('button'), { type: 'button', className: 'link-btn', textContent: 'Copy' })
      copy.onclick = async () => toast((await copyLink(s.url)) ? 'Link copied.' : 'Select the link and copy it.')
      const un = Object.assign(document.createElement('button'), { type: 'button', className: 'link-btn', textContent: 'Unshare' })
      un.dataset.id = s.id
      un.onclick = () => { if (!connId()) return toast(OFFLINE); un.disabled = true; un.textContent = 'Removing...'; send({ type: 'unshare', id: s.id }) }
      li.append(a, meta, copy, un)
      if (s.replay) {
        const rp = Object.assign(document.createElement('a'), { href: s.replay, target: '_blank', rel: 'noopener noreferrer', className: 'small', textContent: 'Replay' })
        const rr = Object.assign(document.createElement('button'), { type: 'button', className: 'link-btn', textContent: 'Remove the replay' })
        rr.dataset.replayId = s.id
        rr.onclick = () => { if (!connId()) return toast(OFFLINE); rr.disabled = true; send({ type: 'replay-remove', id: s.id }) }
        li.append(' ', rp, rr)
      }
      ul.append(li)
    }
    $('sharedNone').hidden = items.length > 0
  }
  function sharedList(m) {
    drawShared(m.items || [])
    showReplayLink(m.items)
    if (m.removed) { toast('Unshared. Within a minute the link says the page was removed.'); if ($('shareUrl').value.endsWith(`/s/${m.removed}`)) $('sharePanel').hidden = true }
  }
  // (what the rest of the page reads and sets of the state kept here)
  const isSharing = () => sharing
  const endSharing = () => { sharing = false; $('shareBtn').removeAttribute('aria-busy') }
  const isShareOn = () => shareOn
  const setShareOn = on => { shareOn = on }
  return { isSharing, endSharing, isShareOn, setShareOn, shareAsk, shareDone, drawShared, sharedList, showReplayLink, replayDraft }
}
