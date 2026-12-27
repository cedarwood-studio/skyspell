// The work row under Talk: what is being worked on (the activity squares, the background team's job, the editor's note on
// what it is doing), in one line beside the squares and, opened, as a list with Cancel for a background job.
// ctx: $ (an element by id), send (a message to the server) and activity (the squares, activity.js). Returns drawWork
// (activity.js calls it on every change), showTeam (the team message), setWorkNote (a progress note) and clearNote (a
// result ends what the editor said it was doing).
import { NAMES } from './activity.js'
import { clock, upper } from './page-words.js'

export function createWork({ $, send, activity }) {
  // Collapsed, one line: Working or Idle, every square, and as much of what is being done as fits. The arrow opens a list
  // with one row per thing being worked on (its square and the whole description) and, for a background job, Cancel.
  // Working means anything at all runs: a model call, a background job (also one still waiting for room, which has no
  // agent yet: it gets its square anyway), so the tag and the squares pulse while it does; Idle only when nothing does.
  let teamState = { state: 'idle' }, teamTick = null, workOpen = false
  let workNote = '', workNoteAt = 0, noteTimer = 0
  const NOTE_MS = 4000
  function setWorkNote(text) { workNote = text; workNoteAt = Date.now(); drawWork() }
  const what = e => upper(e.kind === 'think' ? `thinking: ${e.label}` : e.label || NAMES[e.kind] || 'working')
  function jobText(t, full) {
    return `Background${full && t.title ? ` job "${t.title}"` : ''}: ${t.status || 'working'}${t.state === 'running' ? `, ${t.agents} agent${t.agents > 1 ? 's' : ''}, ${clock(Date.now() - t.started_at)}` : ''}`
  }
  function square(kind, shade) {
    const s = document.createElement('span')
    s.className = `sq sq-${NAMES[kind] ? kind : 'strong'}`
    if (shade) s.dataset.shade = shade
    s.setAttribute('aria-hidden', 'true')
    return s
  }
  let workSaid = '', workSayTimer = 0
  function announceWork(text) {
    clearTimeout(workSayTimer)
    if (text === workSaid) return
    workSayTimer = setTimeout(() => { workSaid = text; if (text) $('workSay').textContent = text }, 700)
  }
  function drawWork() {
    const t = teamState, job = t.state === 'running' || t.state === 'waiting'
    const items = activity.list(), busy = job || items.length > 0
    $('workState').textContent = busy ? 'Working' : 'Idle'
    $('workState').toggleAttribute('data-live', busy)
    // (what a screen reader hears of the squares: a job waiting for room has no agent square in them, and is working too)
    const jobPart = job && !items.some(e => e.kind === 'team') ? [t.state === 'waiting' ? 'a background job waiting for room' : 'a background job'] : []
    $('activity').setAttribute('aria-label', busy ? `Working: ${[...jobPart, ...items.map(what)].join(', ')}` : 'Nothing working')
    $('teamSq').hidden = !(job && !items.some(e => e.kind === 'team'))
    // what the editor says it is doing (a first version, a closer look): shown while work runs, and for a few seconds after
    const note = workNote && (busy || Date.now() - workNoteAt < NOTE_MS) ? workNote : ''
    clearTimeout(noteTimer)
    if (note && !busy) noteTimer = setTimeout(drawWork, NOTE_MS - (Date.now() - workNoteAt) + 20)
    if (!note) workNote = ''
    $('workLine').textContent = [note, job ? jobText(t, false) : '', ...items.filter(e => e.kind !== 'team').map(what)].filter(Boolean).join(' · ')
    // with the panel collapsed the same text sits beside the squares (no clock in it, so it changes only when the work does); a screen
    // reader hears it once it has stood still for a moment, not every time a square comes or goes
    const peek = [note, job ? `Background: ${t.status || 'working'}` : '', ...items.filter(e => e.kind !== 'team').map(what)].filter(Boolean).join(' · ')
    const pk = $('workPeek')
    if (pk.textContent !== peek) { pk.textContent = peek; pk.title = peek }
    pk.hidden = !peek
    announceWork(peek)
    if (!busy) workOpen = false
    $('workMore').hidden = !busy
    $('workMore').setAttribute('aria-expanded', String(workOpen))
    $('workMore').title = workOpen ? 'Show less' : 'Show everything being worked on'
    $('workMore').setAttribute('aria-label', $('workMore').title)
    $('workList').hidden = !workOpen
    if (!workOpen) { $('workList').textContent = ''; delete $('workList').dataset.sig; return }
    // the list: the background job (with Cancel) and its agents, then every other piece of work. Rebuilt only when what
    // is in it changes; the job's clock is updated in place, so Cancel stays put under a finger.
    const order = [...items.filter(e => e.kind === 'team'), ...items.filter(e => e.kind !== 'team')]
    const sig = `${job ? `job ${t.id || ''}\n` : ''}${order.map(e => `${e.kind} ${e.shade} ${e.label}`).join('\n')}`
    if ($('workList').dataset.sig === sig) { const j = $('workList').querySelector('.work-job .work-text'); if (j) j.textContent = jobText(t, true); return }
    const rows = []
    if (job) {
      const li = document.createElement('li')
      li.className = 'work-item work-job'
      const cancel = Object.assign(document.createElement('button'), { type: 'button', id: 'teamCancel', className: 'link-btn', textContent: 'Cancel', title: 'Stop the background job; nothing of it lands' })
      const id = t.id
      cancel.onclick = () => send({ type: 'team.cancel', ...(id ? { id } : {}) })
      li.append(square('team'), Object.assign(document.createElement('span'), { className: 'work-text', textContent: jobText(t, true) }), cancel)
      rows.push(li)
    }
    for (const e of order) {
      const li = document.createElement('li')
      li.className = `work-item${e.group ? ' work-sub' : ''}`
      li.append(square(e.kind, e.shade), Object.assign(document.createElement('span'), { className: 'work-text', textContent: what(e) }))
      rows.push(li)
    }
    // (a rebuild keeps the keyboard on Cancel if it was there)
    const onCancel = document.activeElement?.id === 'teamCancel'
    $('workList').replaceChildren(...rows)
    if (onCancel) $('teamCancel')?.focus()
    $('workList').dataset.sig = sig
  }
  function showTeam(m) {
    teamState = m
    clearInterval(teamTick); teamTick = null
    if (m.state === 'running' || m.state === 'waiting') teamTick = setInterval(drawWork, 1000)
    drawWork()
  }
  $('workMore').onclick = () => { workOpen = !workOpen; drawWork() }
  window.skyShowTeam = showTeam   // (for tests: the team's line as the server would send it)
  $('teamOn').onchange = () => send({ type: 'team.enabled', on: $('teamOn').checked })
  function clearNote() { workNote = ''; drawWork() }
  return { drawWork, showTeam, setWorkNote, clearNote }
}
