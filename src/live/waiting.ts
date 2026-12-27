// Requests that arrive while a build runs do not each become a build of their own. They collect (live/hub.ts, Hub), and
// the next round builds them as ONE merged request: the requests in the order spoken, verbatim, numbered, with the
// line that later ones win where they conflict. One merged build is one Undo step.
//
// A round that has not started (or has not applied its first edit yet) takes the newcomers at once; one that has
// finishes, and the newcomers go to the next round. This file only builds the merged call and its words; the hub
// holds the sets.
import type { CallArgs } from './hub.ts'

// a request waiting for its round (live/hub.ts, Item), and what the executor is told of each one in a merged round
export type RoundRequest = { id: string, name: string, args: CallArgs, via: string, job?: { id: string } | null }
export type RoundPart = { id: string, job: string | undefined, instruction: unknown, flagged: unknown }

const one = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim()

// the tool a merged round runs as: anything that is not a quick edit makes it a build (the builder, not the instant
// tier); only quick edits together stay quick edits
export function roundTool(items: { name: string }[]) {
  const names = items.map(i => i.name)
  if (names.every(n => n === 'quick_edit')) return 'quick_edit'
  return 'build'
}

// The merged instruction: one numbered line per request, verbatim (the user's own words as the voice model wrote
// them, in the order they were asked).
export function mergedInstruction(instructions: unknown[]) {
  const L = instructions.map((s, i) => `${i + 1}. ${one(s)}`)
  return `${instructions.length} requests, asked in this order, to be done together as one change. Where they conflict, the later request wins.\n${L.join('\n')}`
}

// The call a round of two or more requests runs as. Each item: { id, job, name, args: { instruction, repeat?,
// what_was_wrong? }, via }. A single item is returned as it is (nothing merged, nothing changes for it).
export function mergeRound(items: RoundRequest[]): { name: string, args: CallArgs, via: string, parts: RoundPart[] } {
  if (items.length === 1) { const i = items[0]; return { name: i.name, args: i.args, via: i.via, parts: [{ id: i.id, job: i.job?.id, instruction: i.args.instruction, flagged: i.args.repeat }] } }
  const parts = items.map(i => ({ id: i.id, job: i.job?.id, instruction: String(i.args.instruction ?? ''), flagged: i.args.repeat }))
  const instruction = mergedInstruction(parts.map(p => p.instruction))
  // asked again: a repeat on any item makes the round a repeat; a round where every item says it is new is new
  const flags = items.map(i => i.args.repeat)
  const repeat = flags.some(f => f === true) ? true : flags.every(f => f === false) ? false : undefined
  const wrong = items.map(i => one(i.args.what_was_wrong)).filter(Boolean).join(' / ')
  // an answer shown on screen only when every request of the round is one (a request of the user's own is not an answer)
  const present = items.every(i => i.args.present === true)
  const facts = present ? items.map(i => one(i.args.facts)).filter(Boolean).join(' ').slice(0, 1500) : ''
  const follow = present && items.every(i => i.args.follow_up === true)
  const args = { instruction, ...(repeat !== undefined ? { repeat } : {}), ...(wrong ? { what_was_wrong: wrong.slice(0, 600) } : {}), ...(present ? { present: true, ...(facts ? { facts } : {}), ...(follow ? { follow_up: true } : {}) } : {}) }
  const voiced = items.filter(i => i.via && i.via !== 'auto').at(-1)
  return { name: roundTool(items), args, via: (voiced || items[items.length - 1]).via, parts }
}

// What a request in a merged round is told: the round's result, led by how many were done together
export function roundSummary(n: number, summary: string) {
  return n > 1 ? `Did ${n} requests together, as one change (one Undo step takes them all back). ${summary}` : summary
}

// A merged request keeps its numbered lines when it is put in a model's prompt (an ordinary request is one line)
export const isMerged = (s: unknown) => /^\d+ requests, asked in this order, to be done together/.test(String(s))
