// The connection object C: what connection() in server.ts keeps for one page, and the files split out of it reach
// (docs/connection-split-plan.md, "The connection object"). Types only. Fields marked "set by" are put on C by a factory
// after the object is built; every one of them is set before the page's first message is handled.
import type { WebSocket } from 'ws'
import type { Hub } from '../live/hub.ts'
import type { VOICES } from '../live/voice.ts'
import type { UserLocale } from '../locale.ts'
import type { ReplayDriver } from '../live/scenario-driver.ts'
import type { TextConductor } from '../live/conductor.ts'
import type { TargetSession } from '../pipeline/edit-session.ts'
import type { Activity } from '../pipeline/activity.ts'
import type { Ladder } from '../pipeline/escalate.ts'
import type { Team } from '../agents/team.ts'
import type { ThinkPort } from '../agents/think.ts'
import type { SessionLog } from '../store/transcript.ts'
import type { Timeline } from '../store/timeline.ts'
import type { StoredFile, TextFile } from '../pipeline/files.ts'
import type { prepare as prepareImage } from '../pipeline/image.ts'
import type { DemoState } from './demo-run.ts'

// a voice session (live/voice.ts)
export type VoiceDriver = InstanceType<(typeof VOICES)[keyof typeof VOICES]>
// what plays the live model: a voice session or a scripted replay. A replay has none of a voice session's own members
// (it is never closing, has no audio, cannot be muted or typed to), and a voice session has no stop of its own; code that reaches either on C.driver asks first.
type VoiceOnly = Partial<Pick<VoiceDriver, 'closed' | 'started' | 'reason' | 'lastActivity' | 'V' | 'close' | 'finish' | 'audio' | 'mute' | 'text' | 'say'>>
type ReplayOnly = Partial<Pick<ReplayDriver, 'stop'>>
export type LiveDriver = (VoiceDriver & ReplayOnly) | (ReplayDriver & VoiceOnly)
// a text file the user attached, as kept for the connection (attachments.ts)
export type AttachedFile = Omit<StoredFile, 'ext'> & { id: string }
// the words that led to a change (app-record.ts lead, and a job's landing)
export type Lead = { words: string, typed: boolean }

export type Conn = {
  // identity and socket
  id: string, login: string | null, page: WebSocket, resume: string, detachedAt: number, resumed?: boolean, awaitingHello?: boolean,
  // the browser's time zone and languages from its hello, checked (src/locale.ts)
  userLocale?: Partial<UserLocale>,
  attachWaiters: { resolve: (v?: unknown) => void, reject: (e: Error) => void }[], graceTimer?: NodeJS.Timeout,
  // the app of each kind
  target: string, codes: Record<string, TargetSession>, code: TargetSession | null,
  saveIds: Record<string, string | null>, names: Record<string, string>, from: Record<string, string | null>,
  // the live model
  driver: LiveDriver | null, slog: SessionLog | null, conductor?: TextConductor, voiceGen: number, muted?: boolean, heard?: string,
  endedAway?: { cid: string | undefined, reason: string | undefined } | null, untold: { text: string, at: number }[],
  // work
  hub: Hub, activity: Activity, team: Team, thinker: ThinkPort, landed: { id: string, instruction: string, at: number }[], landingNow: number,
  pendingThink?: { id: string, instruction: string, at: number, cancel: (reason: string) => void } | null, ladderThinking?: boolean,
  roundSnap?: { id: number | undefined, snap: ReturnType<Ladder['snapshot']> | undefined }, presentN?: number, stoppedAt?: number,
  // attachments (set by attachments.ts: attach, attachFile, dropImage)
  shots: Map<string, { file: string, mime: string }>, imgDir?: string,
  // pictures the page is fetching through /api/picture right now (server/picture-fetch.ts)
  picFetches?: number, picTimes?: number[], files: AttachedFile[], filesDir?: string, fileN: number,
  attach: (img: ReturnType<typeof prepareImage>) => object, attachFile: (f: TextFile) => object, dropImage: (id: string | null) => void,
  // Show the problem (set by demo-run.ts)
  demo: DemoState | null, demoReceive: (id: string, body: Buffer) => object,
  // the kept context and replay steps (set by app-record.ts)
  jobs: string[], running: { title: string, at: number } | null, talk: string, lastSpeaker?: string, lead: Lead, teamLead?: Lead | null,
  recentAsks?: ({ instruction: string } & Partial<Lead>)[], sentBuilds?: { at: number, instruction: string }[],
  // page details
  viewport?: { phone: boolean, w?: number, h?: number }, pendingChecks: Map<string, (r: { ok: boolean, detail: string }) => void>,
  pointWaiters: ((v?: unknown) => void)[], replayTl?: Timeline, previews?: Map<string, { connect: string[], doc: string }>, toldWordRule?: boolean,
  // methods for the upgrade and the typed session (set in server.ts and text-session.ts)
  reattach: (sock: WebSocket) => void, endText: (reason: string) => void,
}
