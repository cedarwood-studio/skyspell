# Page and server protocol

This lists every HTTP request and every WebSocket message between the browser page (`public/`) and the server (`src/server/` and the modules it passes a send function to).
References name the file and the function (`server.ts` holds the routes and the page connection, `gate.ts` the request gate, `uploads.ts` the upload routes, `main.ts` the startup); line numbers are left out because they move. Server files are under `src/`, named by their file name alone (`voice.ts` is `src/live/voice.ts`).
Types use TypeScript-like notation: `?` marks an optional field, `T | null` a nullable one, `X[]` an array.
The WebSocket messages are also types in `src/protocol.ts` (`PageMessage` and `ServerMessage`, one union per direction), which the server's send and receive points are checked against. A message added or renamed goes in both places, and in the code; `test/protocol-types.test.mjs` fails when the names differ.

## HTTP routes

Every request first passes `gate()` (applied in `makeServer`, with `skipAuth: true`). In the table this is "gate". It checks:

- `Host` matches `^[A-Za-z0-9.:[\]-]{1,255}$`.
- With `require_identity`: the configured `identity_header` is present and, when `allowed_logins` is not empty, listed there. Without it: the host is a loopback name or listed in `allowed_hosts`.
- `Sec-Fetch-Site: cross-site` is refused, except a top-level GET navigation (`Sec-Fetch-Mode: navigate` and `Sec-Fetch-Dest: document`).
- `Origin`, when present, equals `http://<host>`, `https://<host>` or an entry of `allowed_origins`.
- On failure: `403`, `text/plain`, body `forbidden\n`.

"Cookie" means the launch cookie check (server.ts). It applies only when `cfg.auth` is set (local runs without `require_identity`, main.ts). The cookie is named `skyspell-<port>` (localauth.ts) and is set with `Path=/; HttpOnly; SameSite=Strict` (localauth.ts). Without a valid cookie:

- `GET /?t=<token>` exchanges the launch token. The answer is `302`, `Location: /` (or `/#setup` with `to=setup`), and `Set-Cookie`.
- Any other `GET` with `Accept: text/html` gets `401` and an HTML page (`noSessionPage`).
- Everything else gets `401`, JSON `{ error: 'no session' }`.

"Own connection" means `ownConn()` (server.ts): the query parameter `c` must be the id of a live page connection whose login equals the request's login. Otherwise the answer is `404`.

Any method other than GET or HEAD on a path not listed as POST gets `405 { error: 'not allowed' }` (server.ts). An uncaught error gets `400 { error: 'bad request' }` (server.ts). JSON responses carry the page headers (gate.ts:headers).

| Method | Path | Who calls it | Request | Response | Handler | Checks |
|---|---|---|---|---|---|---|
| GET, HEAD | `/api/health` | outside the page (a service manager or tray; docs/run-it.md, test/local.test.mjs) | none | `200` JSON `{ ok: true, name: string, version: string }` | server.ts | gate only (answered before the cookie check) |
| GET | `/` | browser navigation (the launch link printed at start, main.ts) | query `t?: string` (launch token), `to?: 'setup'` | Without a cookie and a valid `t`: `302` plus `Set-Cookie`. With a cookie: `200` `text/html` (public/index.html). Errors: `401` (see Cookie), `404` JSON `{ error: 'not found' }` | server.ts (exchange), 444-449 (file) | gate, cookie |
| GET, HEAD | `/api/status` | public/app.js:notice, app.js:lost (only reads the status code 401), app.js:pollSpend, app.js:loadChoices | none | `200` JSON, see "Status body" below | server.ts | gate, cookie |
| GET, HEAD | `/api/scenarios` | outside the page (test/local.test.mjs) | none | `200` JSON `{ scenarios: string[], sessions: string[] }` (scenario names; session file names `*.jsonl`, newest first, at most 30) | server.ts | gate, cookie |
| GET, HEAD | `/api/saved` | public/saved-menu.js:readSaved | none | `200` JSON `{ apps: { id: string, at: string, target: string, label: string, approved?: true, named?: string }[] }` (saved.ts). Also starts background naming | server.ts | gate, cookie |
| POST | `/api/image?c=<conn>` | public/app.js:uploadImage | query `c: string` (connection id from `conn.id`). Body: raw image bytes, `content-type: application/octet-stream`, at most 3.5 MiB (image.ts) | `200` JSON `{ ok: true, id: string, w: number, h: number, bytes: number, mime: string, auto: boolean }`. Errors as JSON `{ error: string }`: `404` (no connection, or page detached), `409` (no app yet), `413` (too large, image.ts, or Content-Length), `415` (not an accepted image type, image.ts), `429` (40 screenshots per connection), `400` (other ImageError), `500` (save failed) | uploads.ts:postImage, C.attach (attachments.ts) | gate, cookie, own connection |
| GET, HEAD | `/api/image?c=<conn>&id=<image>` | public/app.js:shotAttached, as the thumbnail `<img src>` | query `c: string`, `id: string` (from `image.attached.id`) | `200` with the stored image's MIME type, `content-security-policy: default-src 'none'; sandbox`, the image bytes. `404` JSON `{ error: 'not found' }` | server.ts:getImage | gate, cookie, own connection |
| POST | `/api/file?c=<conn>&name=<name>` | public/app.js:uploadText | query `c: string`, `name: string` (file name; `.csv`, `.tsv`, `.json`, `.txt`, `.md`). Body: raw bytes, at most 1 MiB (files.ts) | `200` JSON `{ ok: true, id: string, name: string, kind: 'CSV' \| 'TSV' \| 'JSON' \| 'text', size: number }`. Errors as JSON `{ error: string }`: `404`, `409`, `413` (files.ts or Content-Length), `429` (20 files, files.ts), `400` (other FileError: type, empty, encoding), `500` | uploads.ts:postFile, C.attachFile (attachments.ts) | gate, cookie, own connection |
| POST | `/api/demo?c=<conn>&id=<demo>` | public/demo.js:finish | query `c: string`, `id: string` (from `demo.ready.id`). Body: see "Demonstration body" below; at most `BODY_MAX` (show-problem.ts) | `202` JSON `{ ok: true }`. Errors as JSON `{ error: string }`: `404` (no connection or detached), `409` (no open demonstration with that id, or not capturing), `422` (no picture and no video readable), `413` (too large), `400` (damaged, show-problem.ts), `500` | uploads.ts:postDemo, C.demoReceive | gate, cookie, own connection |
| GET, HEAD | `/api/picture?c=<conn>&u=<url>` | public/code.js:fetchPicture, when the app frame asks for a picture its host will not let it read (`fetch-picture`, a look's screenshot) | query `c: string`, `u: string` (an https address, cut to 2048) | `200` with the picture's type by its bytes (PNG, JPEG, WebP, GIF or AVIF), `cache-control: no-store`, `content-security-policy: default-src 'none'; sandbox`, the bytes. Errors as JSON `{ error: string }`: `404` (no connection, or an address the app's latest outline did not list in `pics`), `429` (four already being fetched for this connection, or 60 in the last minute), and for every other refusal the same `502` `{ error: 'the picture could not be fetched' }` (not https, not the default port, credentials in it, an address or host name that is not public, over 8 MiB, not a picture, the host failed or answered other than 200, more than 4 redirects, over 8 s) | picture-fetch.ts:getPicture | gate, cookie, own connection; the host's addresses public on every hop (picture-fetch.ts:publicLookup, address.ts:publicAddress), no cookies or credentials sent, nothing stored |
| GET, HEAD | `/api/replay-preview?c=<conn>&t=<token>` | public/replay-draft.js:open2 (navigates a new tab to the URL from the `replay-preview` message) | query `c: string`, `t: string` (24 hex characters, server.ts) | `200` `text/html` replay page, with its own CSP (`replayCsp`) and `x-frame-options: DENY`. `404` JSON `{ error: 'not found' }` | server.ts:getReplayPreview | gate, cookie, own connection |
| GET, HEAD | `/frame.html?target=<t>&v=<v>` | public/code.js:newFrame, as the sandboxed iframe's `src` | query `target?: string` (a target id; a fixed default when absent, server.ts), `v?: string` (frame version from `/api/status.frame_v`; the server does not read it, it only varies the cache key) | `200` `text/html` (gzip when accepted), `cache-control: private, max-age=86400`, `FRAME_CSP`. `404` JSON `{ error: 'no such target' }` | server.ts | gate, cookie |
| GET, HEAD | `/<name>` (static) | `index.html` (scripts, styles, icons, `manifest.webmanifest` with the cookie sent, `pwa.js`, which registers `sw.js`), public/app.js:openMic (`worklet.js`), the target modules imported by code.js | the path must match `^[a-z0-9-]+(\/[a-z0-9.-]+)?\.(html\|js\|css\|svg\|ico\|png\|json\|webmanifest)$` and exist under `public/` | `200` with the type from the extension (server.ts). `404` JSON `{ error: 'not found' }` | server.ts | gate, cookie |
| GET (Upgrade) | `/api/live?r=<resume>` | public/app.js:connect | see "WebSocket: connection" | `101`, or a raw `HTTP/1.1 403 Forbidden` | server.ts | gate with the cookie (no `skipAuth`) |

### Status body (`GET /api/status`, server.ts)

- `voice: string`: the default voice's model name.
- `voice_default: string`: a provider id that has a key, else the first keyed one, else `'replay'`.
- `voices: { id: string, label: string, model: string }[]`: keyed voices only.
- `voice_options: { id: string, label: string, model: string, enabled: boolean, env: string | null }[]`: every supported voice.
- `tiers: Record<string, string>`: tier name to model (`instant`, `builder`, `repair`, `vision`, `video?`, `strong`, `router`).
- `frame_v: string`: 12 hex characters.
- `targets: { id: string, label: string }[]`, `target_default: string`.
- `start`: `describeStart()` (gate.ts), either `{ ok: false, can_build: boolean, can_talk: boolean, found: { vendor: string, source: string }[], summary: string }` or `{ ok: true, can_build, can_talk, found, voice: string | null, build_model: string, build_provider: string, hour_usd: number, daily_usd: number, summary: string }`.
- `spent_today: number`, `daily_usd: number`, `spent_estimated?: string[]` and `estimate_price?: { in: number, out: number }` (only when a model with no listed price was counted at an estimate), `image_max_bytes: number`, `file_max_bytes: number`, `share: boolean`.

### Demonstration body (`POST /api/demo`)

Built by public/demo.js:finish, parsed by show-problem.ts:parseDemo:

- Bytes 0-3: header length, uint32 big-endian.
- Then the header as UTF-8 JSON: `{ ms: number, timeline: object[] (at most 300; fields t, k, t2?, n?, what?, key?, field?, level?, label?), pictures: { t: number, why: string, w: number, h: number, notes: string[], bytes: number }[], video: { bytes: number, ms: number } | null }`.
- Then each picture's JPEG bytes in order (at most 6, each at most 150000 bytes), then the WebM video bytes (at most 4 MiB, at most 22 s).

## WebSocket: connection

- URL: `ws:` or `wss:` (follows the page's scheme) `<page base>/api/live`, with query `?r=<resume token>` when the tab has one in `sessionStorage['skyspell-resume']` (public/app.js:connect). Other paths are refused (server.ts).
- Headers: the browser's own. The server applies the full `gate()`, launch cookie included (server.ts). Failure: the socket is answered with `HTTP/1.1 403 Forbidden` and closed.
- Resume: when `r` names a kept connection (`byResume`) whose `login` equals the request's login (or both are null), the socket is attached to it (`C.reattach`, server.ts). That connection is kept for `resume_s` (default 120 s) after a drop, longer while a background job runs. Otherwise a new connection is made (server.ts).
- Limits: `maxPayload` 4 MiB (server.ts). The page sets `binaryType = 'arraybuffer'`.
- Text frames are JSON objects with a string `type`. A frame that does not parse, or has no string `type`, is ignored (server.ts). An unknown `type` is ignored (no `default` case). Every server text frame is passed through `redact()` before sending (server.ts).

First messages:

1. Page, on open: `hello` (app.js), then `viewport` (app.js, via `tellViewport` in layout.js).
2. Server, on `hello` (server.ts), in this order:
   - `conn`
   - `demo.status`: only on a resumed connection that has a demonstration status kept
   - `activity` with `op: 'all'`
   - `team`
   - `team.enabled`
   - `image.gone`: only when the target changed
   - `code.source`: the app with `reason: 'load'`, `final: true`
   - `controls`
   - `image.attached` and `file.attached` (one per file): only when resumed
   - the voice outcome from `voiceBack` (drivers.ts): nothing, `live.closed`, `live.started` (`back: true`), or a new session's `live.starting` and `live.started`
3. Until the page has said `hello` on a resumed connection, background landings wait (`attached()`, server.ts).

## WebSocket: page to server

Senders are in `public/`; handlers are in server.ts:onMessage unless noted. onMessage hands the frame's relays (`pointed`, `hovered`, `code.pulsed`, `code.rendered`, `code.painted`, `layout`, `code.outline`, `code.picture`, `code.error`, `check-result`) to the table in frame-messages.ts, and the sharing and replay-draft messages (`download`, `share`, `share.list`, `unshare`, `replay-draft`, `replay-preview`, `replay-publish`, `replay-remove`) to the table in share-messages.ts, and what the page reports of itself (`viewport`, `mic`) to the table in page-reports.ts, before its own switch. Strings are cut on the server as noted.

| `type` | Fields | When sent | Sender | Handler |
|---|---|---|---|---|
| `hello` | `target: string`, `source: string \| null` (the draft kept in localStorage; cut to 200000), `voice: { driver: string, muted: boolean, cid: string } \| null`, `zone?: string` (the browser's time zone, `Intl.DateTimeFormat().resolvedOptions().timeZone`, cut to 64), `locales?: string[]` (`navigator.languages`, at most 8, each cut to 35) | socket open | app.js:connect | `conn` and the rest of "First messages"; `setTarget`; `voiceBack`; the zone and locales are checked (locale.ts:checkUserLocale: a zone this server's ICU knows, well-formed language tags, at most 8) and kept as `C.userLocale`; absent or refused, the server's zone and `en-US` stand in |
| `target` | `target: string`, `source: string \| null` | the kind of app is changed in the selector | app.js:setTarget | `setTarget` (server.ts), which stops what is running; while a session runs, the session is told of the switch |
| `start` | `driver: string` (a provider id, or `'replay'`), `cid: string` (cut to 20), `name?: string` (replay: a scenario or session file name). Read but never sent by the page: `muted?: boolean`, `scenario?: object` | Talk pressed (voice); `window.skyspell.replay(name)` (replay); `window.skyspell.start(m)` (test hook, any fields) | app.js:voiceOn, app.js | startDriver |
| `stop` | none | Talk pressed off; `pagehide` | app.js:voiceOff | |
| `mute` | `on: boolean` | Mute toggled while voice is live | app.js:setMuted | |
| `stopall` | none | Stop everything | app.js | answers `stopped` |
| `ping` | none | reconnect probe and heartbeat every 15 s while visible | app.js:reconnectNow | answers `pong` |
| `mic` | `event: 'silent' \| 'resumed' \| 'reopened' \| 'failed'`, `ctx: string` (AudioContext state or `'none'`), `track: string` (track readyState or `'none'`), `track_muted: boolean` | the microphone went quiet while Talk is on | app.js:watchMic | (log only; values outside the lists become `'other'`) |
| `typed` | `text: string` (cut to 2000, trimmed) | the text box is submitted | app.js:sendTyped | echoes `heard` with `typed: true`; then the live voice session, the text conductor, or `classify` plus `call` (first time also `strip`) |
| `call` | `name: string` (`'undo' \| 'redo' \| 'new' \| 'approve'` from the page). Read but never sent by the page: `args?: object` | the app buttons | app.js:press | hub call with `via: 'typed'`; the outcome arrives as `result` and `controls` |
| `download` | none | Download pressed | app.js | answers `download` or `live.error` |
| `share` | `confirm?: string[]` (host names, sent back from `share.confirm.reach`) | Share pressed; the reach list confirmed | share-panel.js | answers `share.confirm`, `share.done` or `share.error` |
| `share.list` | none | after `conn` when sharing is on; after a `share.error` with an `id`; at load | app.js:connected, loadChoices; share-panel.js:shareDone | answers `share.list` |
| `unshare` | `id: string` (cut to 64) | Unshare on a shared link | share-panel.js:drawShared | answers `share.list` with `removed`, or `share.error` with `id` |
| `replay-draft` | none | "Include a replay" opened | replay-draft.js:open | answers `replay-draft` or `replay-error` |
| `replay-preview` | `sel: { keep: number[], on: number[], captions: Record<number, string>, replies: number[], reply_text: Record<number, string>, from: number, to: number }`, `id: string` (the share id) | Watch it | replay-draft.js:go | answers `replay-preview` or `replay-error` |
| `replay-publish` | same as `replay-preview` | Publish the replay | replay-draft.js:go | answers `replay-published` or `replay-error` |
| `replay-remove` | `id: string` (cut to 64) | Remove the replay | share-panel.js:drawShared | answers `replay-removed` or `replay-error` |
| `rename` | `name: string` (page cuts to 60, server to 200) | Rename pressed | saved-menu.js | answers `saved.renamed` or `live.error` |
| `restore` | `id: string` (a saved app id from `/api/saved`) | an earlier app chosen | saved-menu.js | restore: answers `code.target?`, `image.gone`, `code.source`, `saved.loaded`, `controls`, or `live.error` |
| `team.enabled` | `on: boolean` | the background team checkbox | work.js | answers `team.enabled` (and `team.said` when the config keeps it off) |
| `team.cancel` | `id?: string` (the job id from `team.id`) | Cancel on the background job row | work.js:drawWork | (re-sends `team` when nothing was cancelled) |
| `file.clear` | `id: string` (empty means all) | Remove on an attached file | app.js:drawAttached | dropFiles: answers `file.gone` |
| `image.clear` | `id: string` (empty means all) | Remove on the screenshot | app.js | dropImage: answers `image.gone` |
| `demo.begin` | none | Show the problem pressed | demo.js:ask | demoBegin: answers `demo.ready` or `demo.refused` |
| `demo.cancel` | `why: string` (`'too short' \| 'nothing captured'`; server cuts to 80) | a demonstration too short, or with nothing captured | demo.js:finish | demoDrop |
| `viewport` | `mode: 'phone' \| 'full'`, `w?: number`, `h?: number` (with `phone`: 390 by 844) | after `hello`; phone size toggled | layout.js:tellViewport | (`phone` only with 200 <= w <= 1200 and 300 <= h <= 2000) |
| `layout` | `text: string` (cut to 1500) | relayed from the frame (`lu: 'layout'`) | code.js | `C.code.layout` |
| `code.painted` | `n: number` (integer render number) | relayed (`lu: 'painted'`) | code.js | edit-session.ts:painted |
| `code.rendered` | `n: number`, `ok: boolean`, `error: { kind: string, message: string, line?: number } \| null`, `empty?: boolean`, `t: { compile_ms?: number, paint_ms?: number, refresh?: string }` | relayed (`lu: 'rendered'`); a compile error on the page; a hung frame replaced during a final render | code.js | edit-session.ts:rendered resolves the waiting `push` |
| `code.error` | `error: { kind: string, message: string, line?: number }`, `count?: number`, `repeat?: boolean`, `n?: number`, `stale?: true` | relayed (`lu: 'error'`); a hung frame replaced outside a render | code.js | edit-session.ts:runtimeError |
| `code.outline` | `n?: number`, `settled?: true`, `answer?: string` (12), `id?: string` (20), `text: string` (1600), `vis: string`, `vis2: string`, `win: string` (20 each), `count: number`, `errors: { message: string, count: number, kind: string }[]` (5), `fails: { kind: string, url: string }[]` (5), `requests?: { method: string, url: string, status: number }[]` (5: the app's own requests that failed since this version ran), `sig?: { d: string, parts: string, h: string, animated: boolean }`, `pics?: string[]` (60, each at most 2048: the addresses of the pictures the app shows; the server keeps the https ones as the only addresses `/api/picture` fetches) | relayed (`lu: 'outline'`): after a final render, a settle, or a `code.look` | code.js | edit-session.ts:outlined |
| `code.picture` | `id: string` (20), `ok: boolean`. With `ok: false`: `reason: string` (200). With `ok: true`: `mime: 'image/jpeg'`, `data: string` (base64 JPEG, at most 300000 bytes before encoding), `w?: number`, `h?: number`, `mode: 'canvases' \| 'page'`, `notes: string[]` (6), `ms?: number`, `missing?: string[]` (10, each 300: the addresses of pictures the screenshot shows as labeled boxes), `missing_n?: number` (how many there were) | relayed (`lu: 'captured'`) after a `code.capture` | code.js:sendPicture | edit-session.ts:pictured then picture.ts:checkPicture |
| `code.pulsed` | `id: string` (20), `ok: boolean`, `label: string` (120), `src: string` (12) | relayed (`lu: 'pulsed'`) after a `code.pulse` | code.js | edit-session.ts:pulsed |
| `hovered` | `point: { src: string, label: string, html: string, oid: string }` (12, 120, 800, 8) | relayed (`lu: 'hover'`), the pointer rests on a part (pointing on) | code.js | edit-session.ts:hover, silent note to the voice model |
| `pointed` | `points: { key: string, src: string, label: string, html: string, oid?: string }[]` (at most 6), `labels: string[]` (newest first) | relayed (`lu: 'pointed'`): a click on a part, or a `replay.point` | code.js | edit-session.ts:point; resolves replay point waiters |
| `check-result` | `id: string` (20), `ok: boolean`, `detail: string` (300) | relayed (`lu: 'check-result'`) after a `replay.check` | code.js | resolves `C.pendingChecks` |

## WebSocket: server to page

Handlers are in public/app.js:onMessage unless noted. Messages not matched there go to demo.js:handle, then code.js:handle. Every `live.*` message from a voice session gets `cid` added (drivers.ts). A `live.*` message whose `cid` differs from the page's current one is dropped, except that `live.closed` sets the status line when no session is live (app.js).

### Connection, status and work

| `type` | Fields | When sent | Sender | Handler |
|---|---|---|---|---|
| `conn` | `id: string` (16 hex), `resume: string` (32 hex, new on every attach), `resumed: boolean`, `hold_s: number` | answer to `hello` | server.ts | app.js:connected |
| `pong` | none | answer to `ping` | server.ts | app.js |
| `problem` | `kind: 'key' \| 'offline'`, `text: string` | a model host refused a key, or could not be reached (at most once per 30 s per kind, to every page) | server.ts:tell, via models.ts hooks | app.js |
| `controls` | `undo: number`, `redo: number`, `approved: boolean` | after every hub `result`, `setTarget`, `restore` | server.ts:controls | app.js |
| `activity` | `op: 'start'`, `id: string`, `kind: 'fast' \| 'strong' \| 'team' \| 'think'`, `label: string` (120), `shade?: string`, `group?: string`, `at: number`. Or `op: 'end'`, `id: string`. Or `op: 'all'`, `list: (the start entry without type and op)[]` | a model call or agent starts or ends; `all` on `hello` | activity.ts:start, end, snapshot | app.js, activity.js:handle |
| `team` | `state: 'idle'`. Or `state: 'waiting' \| 'running'`, `id: string`, `title: string`, `status: string`, `agents: number`, `started_at: number`, `limit_ms: number` | job state changes; on `hello`; after a refused `team.cancel` | team.ts:show, forwarded by server.ts | app.js, work.js:showTeam |
| `team.enabled` | `on: boolean` | on `hello`; answer to `team.enabled` | server.ts | app.js |
| `team.said` | `text: string` | a background job reports; a job found interrupted on adopt; the team is off by config | server.ts; app-record.ts (adopt) | app.js |
| `stopped` | `what: string[]` | answer to `stopall` | server.ts | app.js |
| `strip` | `text: string` | the first typed request with no text model set up | server.ts | app.js |

### Conversation and live session

| `type` | Fields | When sent | Sender | Handler |
|---|---|---|---|---|
| `heard` | `text: string`, `typed?: true` | voice transcript of the user (a fragment); a typed turn echoed whole | voice.ts:heard, server.ts | app.js |
| `said` | Voice: `text: string` (a transcript fragment). Text conductor: `text: string` (the whole reply so far), `reply: true`, `done: boolean`, `error?: true`, `budget?: true` | voice model speech; text conductor reply | voice.ts:said, text-session.ts | app.js |
| `interrupted` | none | the voice model's speech was cut off | voice.ts | app.js (resets the playback clock) |
| `live.starting` | `provider: string`, `cid` | a voice session begins connecting | voice.ts:start | app.js |
| `live.started` | `provider: string` (`'replay'` for a replay), `model: string`, `continued?: boolean`, `back?: true`, `cid: string` | first vendor connection ready; replay start; session kept through a page reconnect | voice.ts:takeOver, drivers.ts | app.js |
| `live.renewed` | `text: string`, `cid` | the session went on past a limit, or on a fresh vendor connection | voice.ts:continued | app.js |
| `live.warning` | `text: string`, `budget?: true`, `cid` | a minute before the end; ended at the ceiling or the daily stop | voice.ts:atLimit, endingSoon, dropped via end | app.js |
| `live.error` | `text: string`, `budget?: true`, `cid?: string` | the session cannot start or failed; a vendor error; a refused page action (restore while live, rename, download pack, unknown scenario) | voice.ts; server.ts; drivers.ts | app.js |
| `live.closed` | `reason: string`, `usd?: number`, `cid: string` | session finished; replay done or failed; page came back after the session ended | voice.ts:finish, drivers.ts | app.js |

### The app and its edits

| `type` | Fields | When sent | Sender | Handler |
|---|---|---|---|---|
| `result` | `id: string`, `name: string` (a tool name: `build`, `quick_edit`, `edit`, `undo`, `redo`, `new`, `approve`, `look`, `point`, `think`, `change_of_mind`, `repair`, `land`, `escalate`, `demo_fix`, or any name a `call` gave), `ok: boolean`, `duplicate: boolean`, `summary: string`, `detail?: object` (varies; the page reads `pending?: boolean`, `failed?: string`, `usd?: number`, `t?: { tier?, model?, heard_to_call_ms?, first_token_ms?, first_edit_ms?, model_done_ms?, applied_ms?, compile_ms?, paint_ms?, rendered_ms?, fallback?, repair? }`; for `think` only `{ think: { ms: number } }`) | every hub result | server.ts (hub.on) | app.js, pressedResult, code.js:result |
| `code.source` | `n: number`, `source: string`, `final: boolean`, `reason: 'progress' \| 'edit' \| 'repair' \| 'check' \| 'revert' \| 'undo' \| 'redo' \| 'new' \| 'load'`, `target: string`, `settle?: true`, `fresh?: true`. For keyed targets also `patches: object[] \| null`, `base: string \| null`, `hash: string \| null` | every version pushed to the frame | edit-session.ts:push | code.js:handle, then render |
| `code.ack` | none | an edit or repair started | edit-session.ts | code.js |
| `code.done` | none | an edit or repair ended | edit-session.ts | code.js |
| `code.note` | `text: string`, `progress?: true`, `budget?: true` | the escalation ladder's lines; queued requests; an answer or data taken back | server.ts; edit-session.ts | app.js |
| `code.look` | `id: string` (`L<n>`) | the look tool or an outline request | edit-session.ts:outlineNow, look | code.js (frame answers through `code.outline` with `id`) |
| `code.capture` | `id: string` (`C<n>`) | look with a picture | edit-session.ts:capture | code.js (answered by `code.picture`) |
| `code.pulse` | `id: string` (`P<n>`), `target: string` | the point tool | edit-session.ts:pulse | code.js (answered by `code.pulsed`) |
| `code.pulse-changed` | `ids: string[]` | parts that moved after a change | edit-session.ts | code.js |
| `code.points` | `points: []` | the pointed parts were used by a request | edit-session.ts:clearPoints | code.js |
| `code.target` | `target: string` | a replay scenario or a restored app is of another kind | server.ts | app.js |
| `image.attached` | `id: string`, `mime: string`, `size: number`, `w: number`, `h: number`, `auto: boolean` | a screenshot was uploaded; re-shown on resume | attachments.ts (C.attach); server.ts on resume | app.js:shotAttached |
| `image.used` | `id?: string` | the screenshot went to the builder | edit-session.ts | app.js:shotUsed |
| `image.gone` | `id?: string` (absent means all) | removed, a new app, another target or restore | attachments.ts:dropImage | app.js:shotGone |
| `file.attached` | `id: string`, `name: string`, `kind: string`, `size: number` | a text file was uploaded; re-sent on resume | attachments.ts (C.attachFile); server.ts on resume | app.js:fileAttached |
| `file.gone` | `id?: string` (absent means all) | removed; a new app | attachments.ts:dropFiles | app.js:fileGone |
| `saved.loaded` | `id: string`, `target: string`, `undo: number` | answer to `restore` | server.ts | app.js |
| `saved.renamed` | `id: string`, `name: string` | answer to `rename` | server.ts | app.js |
| `download` | `target: string`, `files: { name: string, text: string }[]` | answer to `download` | share-messages.ts | app.js:saveFiles |

### Show the problem (demonstration)

| `type` | Fields | When sent | Sender | Handler |
|---|---|---|---|---|
| `demo.ready` | `id: string` (12 hex), `max_s: number`, `video: boolean` | `demo.begin` accepted | demo-run.ts | demo.js:handle resolves ask; begin |
| `demo.refused` | `text: string`, `budget?: true` | `demo.begin` refused (no app, daily stop, blank app) | demo-run.ts | demo.js |
| `demo.status` | `state: 'working'`, `video: boolean`, `video_why?: string`. Or `state: 'written'`, `via: 'video' \| 'pictures'`. Or `state: 'failed' \| 'budget'`, `text: string` | after the body was received; when the write-up finishes; re-sent on resume | demo-run.ts:demoTell (from demoWrite and C.demoReceive); server.ts on `hello` after a resume | demo.js:handle |

### Scripted replay (started by `start` with `driver: 'replay'`)

| `type` | Fields | When sent | Sender | Handler |
|---|---|---|---|---|
| `replay.point` | `point: { src?: string, text?: string }` (a scenario step) | a scenario step points | drivers.ts | code.js (frame answers through `pointed`) |
| `replay.check` | `id: string`, `name: string`, `script: string` | a scenario check step | drivers.ts | code.js (frame answers through `check-result`) |
| `replay.check-result` | `name: string`, `ok: boolean`, `detail?: string` | after a check | scenario-driver.ts | app.js |
| `replay.done` | `name?: string`, `summary: object` (summarize: `edits`, `failed`, `duplicates_dropped`, `checks`, `checks_passed`, `total_ms`, `rendered_ms: { median, worst }`, `usd`, ...), `results: object[]`, `checks: object[]`, `notes: { at: number, text: string }[]` | the scenario ended | scenario-driver.ts | app.js, code.js:replayDone |

### Sharing and published replays

| `type` | Fields | When sent | Sender | Handler |
|---|---|---|---|---|
| `share.confirm` | `reach: string[]` (hosts), `off: string[]`, `changed: boolean` | the app calls sites that were not confirmed | share-messages.ts | app.js, share-panel.js:shareAsk |
| `share.done` | `url: string`, `id: string`, `again: boolean`, `items: ShareItem[]`, `reach: string[]`, `offsite: string[]`, `report: string` | published | share-messages.ts | app.js, share-panel.js:shareDone |
| `share.error` | `text: string`, `id?: string` (only from a failed `unshare`) | sharing off, nothing to share, pack or publish failed | share-messages.ts | app.js, share-panel.js:shareDone |
| `share.list` | `items: ShareItem[]`, `removed?: string` | answer to `share.list` and `unshare` | share-messages.ts | app.js, share-panel.js:sharedList |
| `replay-draft` | `items: { i: number, at: number, by: string, from: '' \| 'said' \| 'typed' \| 'request', caption: string, on: boolean, data: string[] }[]`, `replies: { j: number, at: number, text: string, on: boolean }[]`, `approx: boolean`, `start: number`, `end: number`, `title: string`, `max_mb: number` | answer to `replay-draft` | share-messages.ts (timeline.ts:draft, 193) | replay-draft.js:handle, draw |
| `replay-preview` | `url: string` (relative, `api/replay-preview?c=..&t=..`), `versions: number`, `dropped: number`, `bytes: number`, `captions: number` | answer to `replay-preview` | share-messages.ts | replay-draft.js, say |
| `replay-published` | `id: string`, `url: string`, `items: ShareItem[]`, `versions`, `dropped`, `bytes`, `captions` (numbers) | answer to `replay-publish` | share-messages.ts | replay-draft.js, app.js |
| `replay-removed` | `id: string`, `items: ShareItem[]` | answer to `replay-remove` | share-messages.ts | app.js |
| `replay-error` | `text: string` | any replay step failed | share-messages.ts | replay-draft.js |

`ShareItem` is `{ id: string, url: string, name: string, target: string, at: string | number, replay?: string }` (share.ts).

## Binary frames

Page to server (microphone):

- Format: 16-bit signed PCM, mono, 24 kHz, in the browser's native byte order (little-endian on current platforms). The server reads it as little-endian (voice.ts). Built by public/worklet.js (`down24k`, 1-18), which posts a chunk once it holds at least 2400 samples (100 ms; in practice 2432 samples, 4864 bytes, at 128-sample render quanta).
- Sent by app.js:openMic's port handler: only while a voice session is live (`voiceLive`), the socket is open, the page is not muted, and `ws.bufferedAmount <= 24000`. Otherwise the frame is dropped; five seconds of backlog triggers a reconnect.
- Handled at server.ts:onMessage: dropped while `C.muted`, else `C.driver.audio(Buffer)`. A replay driver has no `audio`, so the frame is dropped. voice.ts:audio drops it unless the session is started, open, not closed, not muted and at least 2 bytes. It queues at most 500 ms (48 bytes per ms, voice.ts), drops the quietest frames past that, and paces them to real time. The 16 kHz vendor class resamples 24 kHz to 16 kHz (voice.ts); the other sends the bytes as base64 (voice.ts).

Server to page (voice output):

- Format: 16-bit signed PCM, mono, 24 kHz, the vendor's audio chunk as decoded from base64 (voice.ts). Chunk size is the vendor's.
- Sent by voice.ts:audioOut through io.audioToPage (drivers.ts).
- Handled by app.js:connect's onmessage: any non-string frame goes to play, which reads an `Int16Array` and schedules it at 24000 Hz. It is ignored when no AudioContext is open; `interrupted` resets the schedule.

## Out of scope: page and frame postMessage

The page talks to its sandboxed app frame with `postMessage` objects tagged `lu`. These do not reach the server themselves; the relayed ones are listed above under their WebSocket types.

- Frame to page (code.js): `beat`, `image`, `drag`, `pong`, `layout`*, `painted`*, `outline`*, `captured`*, `fetch-picture`, `demo-result`, `ready`, `hover`*, `pulsed`*, `rendered`*, `error`*, `pointed`*, `check-result`*. The ones marked * are relayed as `layout`, `code.painted`, `code.outline`, `code.picture`, `hovered`, `code.pulsed`, `code.rendered`, `code.error`, `pointed`, `check-result`. `demo-result` feeds the `/api/demo` body. `fetch-picture` (`id`, `url`) asks the page to fetch a picture through `/api/picture`; the page answers `fetched-picture` (`id`, `ok`, `blob`).
- Page to frame (code.js): `render`, `pointmode`, `ping`, `working`, `outline`, `capture`, `fetched-picture`, `pulse-many`, `pulse`, `clear-points`, `point`, `check`, `demo-start`, `demo-stop`, `demo-drop`.

## Mismatches

Each item was checked against the code.

1. `start.muted` is read but never sent by the page.
   - Handler: server.ts (`C.muted = !!m.muted`).
   - Sender: app.js:voiceOn sends `driver`, `cid` (and `name`) only. Only the server's own call from voiceBack passes `muted` (drivers.ts).
2. `start.scenario` (an inline scenario object) is read but never sent by the page.
   - Handler: server.ts.
   - Sender: app.js sends `name` only. An object can come only through `window.skyspell.start` (app.js).
3. `call.args` is read but never sent.
   - Handler: server.ts (`args: m.args && typeof m.args === 'object' ? m.args : {}`).
   - Sender: app.js sends `{ type: 'call', name }`. So the `approve` note read at server.ts (`call.args.note`) is always empty from the page.
4. `code.pulsed.src` is sent but never read.
   - Sender: code.js.
   - Handler: server.ts passes `id`, `ok` and `label` only.
5. `code.picture.mime` and `code.picture.ms` are sent but never read.
   - Sender: code.js.
   - Handler: server.ts passes `id`, `ok`, `reason`, `data`, `w`, `h`, `mode`, `notes`, `missing` and `missing_n`. picture.ts takes the MIME type from the decoded bytes.
6. `pointed.points[].oid` is sent but never read.
   - Sender: code.js.
   - Handler: server.ts calls edit-session.ts:point, which reads `src`, `key`, `html` and `label` only. `hovered.point.oid` is read (server.ts).
7. `demo.status` with `state: 'dropped'` is checked by the page but never sent.
   - Page: demo.js.
   - Server: demoTell is called with `failed` or `budget`, `written`, `working` and `failed`. demoDrop sends nothing.
8. `demo.status` fields `via`, `video` and `video_why` are sent but never read.
    - Sender: demo-run.ts (demoTell).
    - Page: demo.js:handle reads `state` and `text` only.
9. `demo.ready.max_s` is sent but never read.
    - Sender: demo-run.ts (demoBegin).
    - Page: demo.js:begin reads `id` and `video`. The countdown uses the constant `SHOW.maxS = 20` (demo.js). Today it agrees with `DEMO.maxSeconds = 20` (show-problem.ts), but a change on one side would not reach the other.
10. The `budget` flag is lost on a `live.warning` that ends a session at the daily stop when a fresh vendor connection is refused.
    - voice.ts:cannotReopen builds `{ type: 'live.warning', text, reason: 'daily stop', refused, budget: true }`. Its `bound: true` variant is a `live.error`.
    - voice.ts:dropped sends it through `end()`, which sends only `{ type, text }`.
    - The page reads `m.budget` (app.js) to show the spending notice. For this path it shows a plain notice instead.
11. `code.source.reason` is sent but never read by the page.
    - Sender: edit-session.ts.
    - Page: code.js passes `n`, `source`, `final`, `patches`, `base`, `hash`, `fresh` and `settle`.
12. `replay-draft` fields `start`, `end`, `title` and `max_mb` are sent but never read.
    - Sender: server.ts, with timeline.ts.
    - Page: replay-draft.js:draw reads `items`, `replies` and `approx`.
13. `team.limit_ms` is sent but never read.
    - Sender: team.ts.
    - Page: work.js:jobText and drawWork read `state`, `title`, `status`, `agents`, `started_at` and `id`.
14. Other fields sent but never read by the page:
    - `image.attached.mime`: server.ts; app.js.
    - `activity.at`: activity.ts; activity.js:add.
    - `live.starting.provider`: voice.ts; app.js.
    - `saved.loaded.id`: server.ts; app.js.
    - `replay-published.id`: server.ts; replay-draft.js.
    - `replay-removed.id`: server.ts; app.js.
    - `replay.check.name`: server.ts; code.js.
    - `result.id`: server.ts; app.js, code.js.
    - `/api/status` fields `voice`, `start.found`, `start.can_talk`, `start.voice`, `start.build_model`, `start.hour_usd` and `start.daily_usd`: server.ts; app.js reads only `start.summary`, `start.ok` and `start.can_build` of `start` (441, 894-898), and never `voice`.
15. The `/api/demo` header fields `pictures[].w`, `pictures[].h` and `video.ms` are sent but never read.
    - Sender: demo.js.
    - Parser: show-problem.ts:parseDemo takes width and height from the decoded image and reads only `video.bytes`. The video length comes from the WebM itself.
16. The same list is named `off` in `share.confirm` and `offsite` in `share.done`. Handled, not a defect.
    - Sender: server.ts.
    - Page: app.js reads `m.offsite || m.off`; app.js reads `m.offsite`.
