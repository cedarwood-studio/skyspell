// The sharing and replay-draft messages from the page: Download, Share and Unshare, the list of links, and the replay
// of an app beside its shared link (its draft, a preview to watch, publishing and taking it down). Cases of the page
// message switch in server.ts until docs/connection-split-plan.md, step 6, moved them here as a table, with the bodies as
// they were (timelineNow and appName, which only they used, came with them); ctx supplies what they used to reach from
// there.
import crypto from 'node:crypto'
import { siteLists } from '../share/share.ts'
import type { Shares } from '../share/share.ts'
import { bundleTexts, BundleError } from '../share/bundle.ts'
import { readSteps, rebuild, draft as replayDraft, buildReplay, dataFrom } from '../store/timeline.ts'
import { replayPage, REPLAY_MAX_BYTES } from '../../worker/replay-page.mjs'
import type { SavedApps } from '../store/saved.ts'
import type { LoadedConfig } from '../config/types.ts'
import type { ServerMessage } from '../protocol.ts'
import type { Handlers, Msg } from './message-table.ts'
import type { Conn } from './connection.ts'

// a file an app kind's Approve makes (targets/*.ts approve)
type AppFile = { name: string, text: string }

export type ShareType = 'download' | 'share' | 'share.list' | 'replay-draft' | 'replay-preview' | 'replay-publish' | 'replay-remove' | 'unshare'

// ctx: the connection object C, the per-process cfg, shares, saved (and its folder, savedDir), sessionsDir and opts
// (opts.bundleFetch, for tests), and the connection's toPage and log
export function createShareMessages({ C, cfg, shares, saved, savedDir, sessionsDir, opts, toPage, log }: {
  C: Conn, cfg: LoadedConfig, shares: Shares, saved: SavedApps, savedDir: string, sessionsDir: string, opts: { bundleFetch?: typeof fetch },
  toPage: (m: ServerMessage) => void, log: (text: string) => void,
}): Handlers<ShareType> {
  // how the app on screen was made (store/timeline.ts): its kept steps, or a draft rebuilt from what was kept before them;
  // ending on the app as it is now. Or null when there is nothing to replay.
  function timelineNow() {
    const code = C.code
    if (!code) return null
    const id = C.saveIds[code.target.name]
    if (!id) return null
    let tl = { ...readSteps(savedDir, id), approx: false }
    if (!tl.versions.length) { const rec = saved.load(id); if (rec) tl = rebuild(rec, sessionsDir) }
    if (tl.versions.at(-1)?.source !== code.source) tl.versions.push({ at: Date.now(), asked: Date.now(), by: 'now', via: '', instruction: '', words: '', typed: false, source: code.source })
    return tl.versions.length ? tl : null
  }
  // the app's name: one set by hand or generated, else none
  function appName() {
    const t = C.code?.target.name
    const names = saved.names()
    return String((t && (C.names[t] || names[C.saveIds[t] ?? '']?.name || names[C.from[t] ?? '']?.name)) || '')
  }
  // the current app as files to keep: what Approve would save (one HTML file that runs on its own, and the
  // source file where the kind has one), without saving anything here
  function onDownload(m: Msg<'download'>) {
    if (!C.code) return
    let files: AppFile[]
    // (the cast: what approve throws is an Error)
    try { files = C.code.target.approve(C.code.source) } catch (e) { return toPage({ type: 'live.error', text: `The app could not be packed: ${String((e as Error).message).slice(0, 120)}` }) }
    return toPage({ type: 'download', target: C.code.target.name, files: files.map((f: AppFile) => ({ name: f.name, text: f.text })) })
  }
  // Share: the app on screen, packed as Download packs it, published by link (share/share.ts). Only this press does
  // it: no model has a tool for it. The same version again gets its link back; the list of links and Unshare.
  // A shared page may send data to the sites the app seems to call, and only after the owner confirms that list:
  // with sites, the first press answers with the list (share.confirm) and publishes nothing; the press that
  // confirms sends that list back, and it is checked against the app as it is now (the app may have changed since).
  function onShare(m: Msg<'share'>) {
    if (!shares.enabled) return toPage({ type: 'share.error', text: 'Sharing is not set up on this server.' })
    if (!C.code) return toPage({ type: 'share.error', text: 'There is no app to share yet.' })
    let html: string | undefined
    // (the cast: what approve throws is an Error)
    try { html = C.code.target.approve(C.code.source).find((f: AppFile) => f.name.endsWith('.html'))?.text } catch (e) { return toPage({ type: 'share.error', text: `The app could not be packed: ${String((e as Error).message).slice(0, 120)}` }) }
    if (!html) return toPage({ type: 'share.error', text: 'The app could not be packed.' })
    const target = C.code.target.name
    // the sites the app calls (to confirm), and what will not work on the shared page, named to the owner beside the link
    const { reach, off } = siteLists(C.code.source)
    const confirmed = Array.isArray(m.confirm) ? m.confirm.map(String).sort() : null
    const same = confirmed && confirmed.length === reach.length && confirmed.every((h, k) => h === reach[k])
    if (reach.length && !same && !shares.has(html, reach)) return toPage({ type: 'share.confirm', reach, off, changed: !!confirmed })
    // what the app names at the CDNs and picture libraries is fetched now and published with it (share/bundle.ts): the shared page
    // loads from none of those hosts. Not for a link already made (it keeps what it was made with).
    const make = async () => {
      if (shares.has(html, reach)) return {}
      const b = await bundleTexts([html], { fetchImpl: opts.bundleFetch })
      return { bundled: b.texts[0], assets: b.assets, size: b.bytes }
    }
    make().then(m => shares.publish({ html, ...m, name: appName(), target, connect: reach })).then(r => {
      try { saved.pin(C.saveIds[target]) } catch {}   // (a shared app keeps its steps: its replay is drawn from them)
      log(`shared the ${target} app${r.again ? ' (already shared)' : ''}${reach.length ? ` (may reach ${reach.length} site(s))` : ''}: ${r.id.slice(0, 4)}...`)
      C.slog?.write({ kind: 'share', again: r.again, reach: reach.length })
      toPage({ type: 'share.done', url: r.url, id: r.id, again: r.again, items: shares.list(), reach, offsite: off, report: cfg.share?.report_link || '' })
    }, e => { log(`share failed: ${e.message}`); toPage({ type: 'share.error', text: e instanceof BundleError ? `Not shared: ${e.message}.` : `Not shared: ${e.message}.` }) })
    return
  }
  function onShareList(m: Msg<'share.list'>) { return toPage({ type: 'share.list', items: shares.enabled ? shares.list() : [] }) }
  // A replay of the app on screen, beside its shared link: the owner is shown a draft first (every version and
  // caption, the voice's replies off), changes what he likes, can watch it here, and only then publishes it.
  function onReplayDraft(m: Msg<'replay-draft'>) {
    const tl = timelineNow()
    if (!tl) return toPage({ type: 'replay-error', text: 'There is nothing to replay yet: change the app first.' })
    C.replayTl = tl
    // a version that holds data from an attached file (kept when it landed, or found now from the files still
    // attached) is marked, so the owner sees that publishing it publishes that data
    const dr = replayDraft(tl)
    for (const it of dr.items) it.data = [...new Set([...it.data, ...dataFrom(tl.versions[it.i].source, C.files)])]
    return toPage({ type: 'replay-draft', ...dr, title: appName(), max_mb: Math.round(REPLAY_MAX_BYTES / 1048576) })
  }
  function onReplayBuild(m: Msg<'replay-preview' | 'replay-publish'>) {
    const tl = C.replayTl
    if (!tl || !C.code) return toPage({ type: 'replay-error', text: 'Open the replay again: the draft is gone.' })
    const sel = m.sel && typeof m.sel === 'object' ? m.sel : {}
    const target = C.code.target
    const pack = (src: string) => target.approve(src).find((f: AppFile) => f.name.endsWith('.html'))?.text
    const b: any = buildReplay(tl, sel, pack, { title: appName(), maxBytes: REPLAY_MAX_BYTES - 16384 })
    if (b.error) return toPage({ type: 'replay-error', text: b.error })
    const info = { versions: b.versions, dropped: b.dropped, bytes: b.bytes, captions: b.replay.captions.length }
    // what each version may reach: the sites it used, and never more than the page's confirmed list
    const confirmed = shares.connectOf(String(m.id || ''))
    b.replay.connects = b.sources.map((src: string) => siteLists(src).reach.map(h => `https://${h}`).filter(o => confirmed.includes(o)))
    if (m.type === 'replay-preview') {
      const tok = crypto.randomBytes(12).toString('hex')
      C.previews = new Map([...(C.previews || new Map()).entries()].slice(-2)); C.previews.set(tok, { connect: shares.connectOf(String(m.id || '')), doc: replayPage({ title: appName(), replay: b.replay, makeLink: cfg.share?.make_link || cfg.share?.bar_link || '' }) })
      return toPage({ type: 'replay-preview', url: `api/replay-preview?c=${encodeURIComponent(C.id)}&t=${tok}`, ...info })
    }
    if (!shares.enabled) return toPage({ type: 'replay-error', text: 'Sharing is not set up on this server.' })
    const id = String(m.id || '').slice(0, 64)
    // the libraries, styles, fonts and pictures the versions name are fetched now and published with the replay (share/bundle.ts)
    try { saved.pin(C.saveIds[target.name]) } catch {}
    bundleTexts(b.replay.parts, { prefix: `/r/${id}/a/`, fetchImpl: opts.bundleFetch }).then(bd => { b.replay.parts = bd.texts; return shares.publishReplay(id, b.replay, bd.assets) }).then(r => {
      log(`replay published for ${id.slice(0, 4)}...: ${info.versions} version(s), ${info.captions} caption(s), ${(info.bytes / 1048576).toFixed(1)} MB${info.dropped ? `, ${info.dropped} left out for size` : ''}`)
      C.slog?.write({ kind: 'share', replay: true, versions: info.versions, captions: info.captions, dropped: info.dropped })
      toPage({ type: 'replay-published', id, url: r.url, items: shares.list(), ...info })
    }, e => { log(`replay not published: ${e.message}`); toPage({ type: 'replay-error', text: `The replay was not published: ${e.message}.` }) })
    return
  }
  function onReplayRemove(m: Msg<'replay-remove'>) {
    if (!shares.enabled) return toPage({ type: 'replay-error', text: 'Sharing is not set up on this server.' })
    const id = String(m.id || '').slice(0, 64)
    shares.removeReplay(id).then(() => toPage({ type: 'replay-removed', id, items: shares.list() }), e => toPage({ type: 'replay-error', text: `The replay was not taken down: ${e.message}.` }))
    return
  }
  function onUnshare(m: Msg<'unshare'>) {
    if (!shares.enabled) return toPage({ type: 'share.error', text: 'Sharing is not set up on this server.' })
    const id = String(m.id || '').slice(0, 64)
    shares.unshare(id).then(() => {
      log(`unshared ${id.slice(0, 4)}...`)
      toPage({ type: 'share.list', items: shares.list(), removed: id })
    }, e => { log(`unshare failed: ${e.message}`); toPage({ type: 'share.error', text: `Not taken down: ${e.message}.`, id }) })
    return
  }
  return {
    'download': onDownload,
    'share': onShare,
    'share.list': onShareList,
    'replay-draft': onReplayDraft,
    'replay-preview': onReplayBuild,
    'replay-publish': onReplayBuild,
    'replay-remove': onReplayRemove,
    'unshare': onUnshare,
  }
}
