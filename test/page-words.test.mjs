// The page's pure helpers (public/page-words.js), run in Node: the words the page shows for a date, a size, a clock, a
// button's tooltip, a microphone that cannot start and a session that ended (docs/page-split-plan.md, step 1).
import test from 'node:test'
import assert from 'node:assert/strict'
import { tipText, listOf, when, micUnsupported, micProblem, ended, clock, upper, mbText, isImage, isTextFile } from '../public/page-words.js'

test('when: a date the page can read, and nothing for one it cannot', () => {
  assert.equal(when('not a date'), '')
  assert.equal(when(undefined), '')
  const s = when('2026-03-04T05:06:07Z')
  assert.ok(s && /\d/.test(s), s)
  assert.equal(s, new Date('2026-03-04T05:06:07Z').toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }))
})

test('mbText: megabytes with one decimal', () => {
  assert.equal(mbText(0), '0.0 MB')
  assert.equal(mbText(1048576), '1.0 MB')
  assert.equal(mbText(3.5 * 1024 * 1024), '3.5 MB')
  assert.equal(mbText(1048576 * 1.26), '1.3 MB')
})

test('clock: seconds under a minute, then minutes and two-digit seconds', () => {
  assert.equal(clock(-5000), '0s')
  assert.equal(clock(0), '0s')
  assert.equal(clock(59400), '59s')
  assert.equal(clock(59600), '1m 00s', 'rounds up across the minute')
  assert.equal(clock(60000), '1m 00s')
  assert.equal(clock(61000), '1m 01s')
  assert.equal(clock(65000), '1m 05s')
  assert.equal(clock(600000 + 42000), '10m 42s')
})

test('tipText: the name alone, the description alone, or the two joined', () => {
  const b = (label, tip) => ({ getAttribute: n => (n === 'aria-label' ? label : null), dataset: tip == null ? {} : { tip } })
  assert.equal(tipText(b('Undo', '')), 'Undo', 'no description')
  assert.equal(tipText(b('Undo', null)), 'Undo')
  assert.equal(tipText(b('Undo', 'Undo')), 'Undo', 'the same words')
  assert.equal(tipText(b('Undo', 'Go back one change.')), 'Undo: Go back one change.')
  assert.equal(tipText(b('Pointing: on', 'Press to turn it off.')), 'Pointing: on. Press to turn it off.', 'a name with a colon ends with a stop')
  assert.equal(tipText(b('Undo', 'undo the last change')), 'undo the last change', 'a description that starts with the name')
  assert.equal(tipText(b(null, 'Go back one change.')), 'Go back one change.', 'no name')
  assert.equal(tipText(b(null, null)), '')
})

test('micProblem: one sentence for each reason the microphone did not start', () => {
  const said = name => micProblem(Object.assign(new Error('x'), { name }))
  for (const n of ['NotAllowedError', 'SecurityError']) assert.match(said(n), /^The browser blocked the microphone\. Allow it/)
  for (const n of ['NotFoundError', 'OverconstrainedError']) assert.match(said(n), /^No microphone was found\./)
  for (const n of ['NotReadableError', 'AbortError']) assert.match(said(n), /^Another program is using the microphone\./)
  assert.equal(said('TypeError'), 'The microphone could not be started (TypeError). Reload the page and press Talk again, or type below.')
  assert.equal(micProblem(null), 'The microphone could not be started (unknown problem). Reload the page and press Talk again, or type below.')
  for (const n of ['NotAllowedError', 'NotFoundError', 'NotReadableError', 'Whatever']) assert.match(said(n), /or type below\.$/)
})

test('micUnsupported: an address that is not secure, a browser without what Talk needs, or nothing', () => {
  const nav = { mediaDevices: { getUserMedia() {} } }
  const win = { isSecureContext: true, AudioContext() {}, AudioWorkletNode() {} }
  assert.equal(micUnsupported(win, nav), '')
  assert.match(micUnsupported({ ...win, isSecureContext: false }, nav), /will not open the microphone on this address/)
  assert.match(micUnsupported(win, {}), /cannot use the microphone/)
  assert.match(micUnsupported({ ...win, AudioWorkletNode: undefined }, nav), /cannot use the microphone/)
})

test('ended: a replay or a voice, with the reason and the cost when there was one', () => {
  assert.equal(ended({ reason: 'replay done' }), 'Replay ended (replay done).')
  assert.equal(ended({ reason: 'replay failed', usd: 0.0123 }), 'Replay ended (replay failed), about $0.012.')
  assert.equal(ended({ reason: 'quiet', usd: 0.25 }), 'Voice ended (quiet), about $0.250.')
  assert.equal(ended({ reason: 'stopped' }), 'Voice ended (stopped).')
})

test('listOf, upper, isImage, isTextFile', () => {
  assert.equal(listOf([]), '')
  assert.equal(listOf(['a']), 'a')
  assert.equal(listOf(['a', 'b']), 'a and b')
  assert.equal(listOf(['a', 'b', 'c']), 'a, b and c')
  assert.equal(upper('working'), 'Working')
  assert.equal(upper(''), '')
  assert.ok(isImage({ type: 'image/png', name: 'x' }))
  assert.ok(isImage({ type: '', name: 'shot.JPEG' }))
  assert.ok(!isImage({ type: 'text/csv', name: 'a.csv' }))
  assert.ok(!isImage(null))
  assert.ok(isTextFile({ name: 'scores.csv' }))
  assert.ok(isTextFile({ name: 'notes.MD' }))
  assert.ok(!isTextFile({ name: 'app.exe' }))
  assert.ok(!isTextFile(undefined))
})
