# Splitting the page script: a plan

`public/app.js` is the browser page's script: about 1,000 lines in one module, from the toolbar's tooltips to the
microphone. It already imports six modules made the same way (`code.js`, `activity.js`, `demo.js`, `replay-draft.js`,
`toasts.js`, `zip.js`), each a `createX(ctx)` factory or a pure helper. This is a plan for moving the rest into modules
of that kind without a change in behavior, in the manner of `docs/connection-split-plan.md`. It changes no code. Line
numbers and counts are as of this writing and only give the size and the place.

## What it holds

The file is a run of sections, each opened by a `// ---------- name ----------` comment. In order:

| Lines | Section | What it does |
|---|---|---|
| 1-19 | Start | Imports, `$`, `now`, the move of settings kept under the earlier storage prefix, `status`, the activity squares |
| 21-40 | Pointing | `pointMode`, `setPointMode` (the button, its words, `code.setPointMode`) |
| 42-63 | Notice and toasts | `notice` (with today's spend when it is about money), `toasts`, `toast` |
| 65-140 | The app buttons | `ctl`, `ACTS`, `drawControls`, the tooltips (`showTip`, `tipText`, `hideTip`), `act`, `press` |
| 142-285 | Share, replay link, results | `shareAsk`, `shareDone`, `copyLink`, `replayDraft`, `showReplayLink`, `drawShared`, `sharedList`, `pressedResult`, `sparkle`, `saveFiles` |
| 286-372 | The socket | `connect`, `lost`, `reconnectNow`, the heartbeat, `connected`, `sendPendingShot`, `code` (made here), `setTarget` |
| 374-406 | Earlier apps | `kindLabel`, `when`, `loadSaved`, `readSaved`, rename, the menu |
| 408-538 | Talk and the voice session | `talkState`, `voiceOn`, `micUnsupported`, `micProblem`, `openMic`, `watchMic`, `setMuted` |
| 539-627 | Server messages | `onMessage` (about 70 lines, one branch per server message), `ended`, `liveOff`, `voiceOff`, `play` |
| 629-632 | Show the problem | `demo` (demo.js) |
| 634-730 | The work row | `drawWork`, `showTeam`, `announceWork`, `jobText`, `square`; Stop everything; `pagehide` |
| 732-845 | Files | `connId`, the size limits, the drop hint, `uploadImage`, `uploadText`, `addFiles`, the attached list, the screenshot thumbnail, drag and paste |
| 846-875 | The text field | `sendTyped`, its size, the phone's typing layout |
| 876-934 | Spend and choices | `drawSpend`, `pollSpend`, `drawStart`, `loadChoices` (reads `api/status` and sets up the voice menu, the kinds of app, sharing, limits) |
| 935-987 | Layout | the panel's size, collapse, phone size, More |
| 989-995 | Start-up | `await loadChoices()`, `loadSaved()`, `code.mount()`, `drawControls()`, `connect()`, `setPointMode()`, then `window.skyspell` |

### The shared state

Module-level variables that more than one section reads or writes. These are what a split has to hand around.

| Variable | Written by | Read by |
|---|---|---|
| `connId` (declared in Files, line 734) | the socket (`connected`, `lost`) | the buttons (`ACTS`, `act`), share, the replay button, Talk (`voiceOn`), files (uploads), Show the problem (`connId()`) |
| `ws`, `wsOpen`, `pingTimer` | the socket | `send`, `sockUp`, the microphone's frames (`ws.bufferedAmount`, `ws.send`), files (`wsOpen`), `window.skyspell.dropSocket` |
| `live`, `liveKind`, `voiceLive`, `muted`, `cid`, `voiceAsked`, `holdTimer`, `holdMs` | Talk (`voiceOn`, `liveOff`, `setMuted`), `onMessage` (`live.started`) | the socket (`lost`, the hello's `voiceWanted`), `onMessage` (the `cid` filter), `pressedResult`, the earlier apps menu, Stop everything, `pagehide` |
| `ctx`, `mic`, `node`, `playHead` | the microphone (`openMic`, `liveOff`) | `play`, `watchMic`, `onMessage` (`interrupted`), `window.skyspell.audio` |
| `ctl`, `pressed`, `sharing` | `onMessage` (`controls`), `press`, share | `drawControls`, `pressedResult`, `connected` |
| `shareOn`, `shareId` | `loadChoices`, `shareDone` | `connected`, the replay button, `showReplayLink` |
| `workNote` | `setWorkNote`, `pressedResult` | `drawWork` |
| `serverInfo`, `imageMax`, `fileMax` | `loadChoices`, `pollSpend` | Talk (no voice key), uploads |
| `pendingUp`, `shotId`, `fileRows` | files, `connected` (`shotGone`, `fileGone` on a new connection) | `sendPendingShot` (on `conn` and `pong`) |
| `savedLoading` | earlier apps, `onMessage` (`saved.renamed`) | `loadSaved` |
| `pointMode`, `tipFor` | pointing, tooltips | `setPointMode`, `drawControls` |

### The shared helpers everything calls

`$`, `status`, `notice`, `toast`, `send` (only when `sockUp()`), `reconnectNow`, `OFFLINE`, `kindLabel`, `when`, and
`code` (the app frame's side, code.js). Nearly every section uses `$`, `status`, `toast` and `send`; that is the main thing
a split has to supply, as `ctx` does for the modules that already exist.

### The knots

- `onMessage` (lines 540-608): one `if ... else if` chain for every server message (see `docs/protocol.md`). It reaches
  into Talk, the buttons, share, the replay draft, files, the work row, the earlier apps menu and the status line, and its
  order matters: the `cid` filter for `live.*` messages first, `problem` before the rest, and the two fall-throughs last
  (`demo.handle(m)`, then `code.handle(m)`).
- The socket's lifecycle (`connect`, `lost`, `connected`, `reconnectNow`): `lost` stops or keeps the voice session,
  clears the activity squares and the team line and redraws the buttons; `connect`'s open sends the hello with
  `code.target()`, `code.draft()` and `voiceWanted()`, then the viewport (`tellViewport`, from the layout section);
  `connected` keeps the resume token, drops the screenshot and files on a new connection, asks for the share list and
  sends uploads that waited.
- The voice session's state is read far from where it is written (the table above). It moves as one piece, with the
  others reading it through functions, never through their own copies.
- Declaration order: `code` is made at line 362 and `connId` declared at line 734, but functions above them use both;
  they work because nothing calls those functions until start-up. Modules make this explicit: a factory that needs
  `code` is made after it, or reaches it through `ctx` when it runs.
- Start-up order (lines 989-994): the voice menu, the kinds of app and the frame version must be read (`loadChoices`)
  before the frame is mounted and the socket opened, so the hello names the right kind and the frame loads the right
  version.
- What tests reach on `window`: `window.skyspell` (receive, toast, toasts, setMuted, dropSocket, audio, setPhone, activity,
  showActivity, setTarget, send, setPointMode, replay, start) and the `window.sky*` values the page sets for them
  (`skyReplay`, `skyReplayError`, `skyStopped`, `skyTeamSaid`, `skyShowTeam`, `skyShot`, `skyShotUsed`, `skyShotVia`,
  `skyFiles`, `skyFileVia`, `skyFileDrag`, `skySparkled`, `skyMicFixes`, `skyAudioSent`) and reads from them
  (`skyHeartbeatMs`, `skyPongMs`, `skyHeartbeatPongMs`). The browser tests and `tools/` depend on every one.

## What can move, and in what order

Each step is a move, not a rewrite: the functions keep their bodies and comments, and only how they reach what they
share changes. One step per pull request, each with the full suite and the browser tests (`npm run test:browser`), since
the page has almost no tests that run without a browser.

The pattern is the one the page already uses: a module in `public/` exporting `createX(ctx)`, where `ctx` holds the
shared helpers (`$`, `status`, `notice`, `toast`, `send`, `code`) and getters for shared state it reads (`connId: () =>
connId`, as `demo.js` is given). A module never keeps its own copy of shared state; it asks. Module names keep to what
the server serves from `public/` (lower case and hyphens, at most one folder: the route's pattern in
`src/server/server.ts`), and `package.json`'s `files` already ships all of `public/`.

1. **Pure helpers** (`listOf`, `when`, `mbText`, `clock`, `upper`, `isImage`, `isTextFile`, `tipText`, `micUnsupported`,
   `micProblem`, `ended`; about 40 lines). No state and no DOM, except `micUnsupported`, which reads `window` and
   `navigator` and can take them as arguments. To `public/page-words.js`. They can then be tested in Node.
   **Done:** `public/page-words.js`, with the bodies as they were; `micUnsupported(win = window, nav = navigator)` takes
   the two as arguments, the page's own by default. Tested in Node by `test/page-words.test.mjs`.
2. **Layout** (the panel's size, collapse, phone size, More; about 55 lines). Its own state (`phoneWanted`) and
   `localStorage`; it needs `send` for `tellViewport`, which the socket's open also calls. To `public/layout.js`,
   returning `setPhone` and `tellViewport`. **Done:** `createLayout({ $, send })` in `public/layout.js`, made in `app.js`
   where the block stood (just before start-up), so its listeners and first measurements run at the same moment.
   `test/protocol-types.test.mjs` now reads every module `app.js` imports for what the page sends, not a fixed list.
3. **The work row** (`drawWork`, `showTeam`, `announceWork`, `jobText`, `square`, `setWorkNote`, `workNote`; about 95
   lines). It needs `activity`, `send` and `$`. `pressedResult` clears `workNote`: the module returns a `clearNote()` for
   it. To `public/work.js`. **Done:** `createWork({ $, send, activity })` in `public/work.js`, made where the section stood;
   it returns `drawWork`, `showTeam`, `setWorkNote` and `clearNote`. The work row's More switch (`teamOn`) and
   `window.skyShowTeam` went with it.
4. **Earlier apps** (`kindLabel`, `loadSaved`, `readSaved`, rename, the menu; about 35 lines). It needs `live` (the menu
   refuses while a session runs): through `ctx`. `drawShared` uses `kindLabel` and `when`, so this goes before share. To
   `public/saved-menu.js`. **Done:** `createSavedMenu({ $, send, status, isLive })` in `public/saved-menu.js`, made where
   the section stood; it returns `kindLabel`, `loadSaved` and `loadAgain` (the `saved.renamed` handler's fresh read, which
   cleared `savedLoading` itself before).
5. **Share and the replay link** (`shareAsk`, `shareDone`, `copyLink`, `showReplayLink`, `drawShared`, `sharedList`,
   the replay draft's button; about 90 lines). It owns `sharing`, `shareOn` and `shareId`, and returns what `connected`,
   `drawControls` and `loadChoices` read of them. To `public/share-panel.js`. **Done:** `createSharePanel(ctx)` in
   `public/share-panel.js`, made where the section stood. It also makes the replay draft (`replay-draft.js`) and adds the
   Share button's handler through the buttons' `act`. It returns `isSharing`, `endSharing`, `isShareOn`, `setShareOn`
   for `ACTS`, `connected` and `loadChoices`, and the handlers `onMessage` calls (`shareAsk`, `shareDone`, `sharedList`,
   `drawShared`, `showReplayLink`, `replayDraft`). `connId`, `sockUp` and `kindLabel` are declared further down
   `app.js`, so it gets arrows that reach them when a handler runs.
6. **The buttons** (`ctl`, `ACTS`, `drawControls`, the tooltips, `act`, `press`, `pressedResult`, `sparkle`,
   `saveFiles`; about 140 lines). It needs `connId`, `sharing`, the voice state (`pressedResult` speaks for a change only
   with no voice on), `reconnectNow` and the work row's `clearNote`. To `public/controls.js`.
7. **Files and the screenshot** (the drop hint, the uploads, `addFiles`, the attached list, the thumbnail, drag and
   paste, `pendingUp`; about 115 lines). It needs `connId`, `wsOpen`, `reconnectNow` and the size limits, and returns
   `sendPendingShot`, `shotGone`, `fileGone` and the message handlers. `code` is made with `onImage` and `onDrag` from
   here, so `code` is made after it, or given arrows that reach it when they run (as the server's text session is). To
   `public/attach.js`.
8. **Talk and the voice session** (`talkState`, `voiceOn`, `openMic`, `watchMic`, `setMuted`, `liveOff`, `voiceOff`,
   `play`, the state in the table; about 200 lines). The most read state in the page: it returns getters (`isLive()`,
   `voiceWanted()`, `isVoiceLive()`) and is the only writer. It needs the socket (`sockUp`, `ws.bufferedAmount` for the
   backlog check), so it takes `sockUp` and a `sendAudio(data)` that reports the backlog, instead of the socket itself.
   To `public/voice.js`.
9. **The socket** (`connect`, `lost`, `reconnectNow`, the heartbeat, `connected`, `send`, `sockUp`; about 75 lines).
   It owns `ws`, `wsOpen`, `connId` and the timers, and is given what to call on open, on a lost socket and on each
   message. Last but one, because it calls into nearly everything above. To `public/socket.js`.
10. **The message table**, last. `onMessage` becomes a table of handlers by type, each module contributing its own
    (as the server's onMessage became in `docs/connection-split-plan.md`, step 6), with the `cid` filter and `problem`
    in front of it and `demo.handle`, then `code.handle`, behind it, as now.

What stays in `app.js`: making the modules and their `ctx`, the start-up order at the bottom, `window.skyspell`, Stop
everything (it reaches the socket, Talk, the work row and Show the problem at once) and `pagehide`. That is the spine;
keeping it in one place keeps the start-up order visible.

### Things a move must not change

- The start-up order: `loadChoices` (awaited), `loadSaved`, `code.mount`, `drawControls`, `connect`, `setPointMode`,
  then `window.skyspell`.
- What the page sends first on a socket: `hello` (with the kind, the kept draft and Talk's state), then `viewport`
  (`docs/protocol.md`, "First messages").
- `send` sends only while `sockUp()`; nothing else writes to the socket except the microphone's frames, which check the
  same and the backlog.
- The order in which `onMessage` looks at a message, and that `demo.handle` comes before `code.handle`.
- Every name on `window` that the tests and tools use, and every value the page sets there for them.
- Every `localStorage` and `sessionStorage` key (`skyspell-*`, and the move from the earlier prefix at the top), and every
  element id `index.html` has.
- Each event listener is added once: a module made once at start-up adds its listeners then, and none is made again.
- The page's CSP is `script-src 'self'`: modules are files in `public/`, loaded by `import`, with no inline script.

## Tests to have first

The browser tests (`test/browser.test.mjs` and the other `*-browser.test.mjs` files, through Playwright) cover most of
the page by what a person sees: the buttons and their reasons (`toolbar-browser`), toasts (`toast-browser`), the work
row (`work-peek-browser`, `browser`), a dropped socket and Talk through it (`browser`, `local-browser`, `demo-browser`,
`share-browser` via `window.skyspell.dropSocket`), the heartbeat (`browser`, with `skyHeartbeatMs`), phone size, collapse and
More (`browser`, `local-browser`), earlier apps and rename (`browser`, `smoke`), share (`share-browser`,
`share-network-browser`), files and screenshots (`browser`, `replay-browser`). They need `PLAYWRIGHT_CORE`; `npm test`
skips them. Nothing in `npm test` runs `app.js` (`test/protocol-types.test.mjs` reads it as text, for what it sends).

Gaps to fill before the step that touches each one. **Done**, each as noted below: the browser ones in
`test/page-browser.test.mjs` unless another file is named.

1. **The page handles exactly the server messages the doc lists.** `test/protocol-types.test.mjs` checks what the
   page sends; nothing checks what it handles. A static test like it: every `m.type === '...'` in `onMessage` and in
   the modules it hands to, against the server-to-page table of `docs/protocol.md`, with `demo.js` and `code.js`.
   Before step 10, and useful from step 1, since each step moves handlers. **Done:** `test/protocol-types.test.mjs`,
   reading `app.js` and every module it imports.
2. **The pure helpers in Node.** Once step 1 has moved them: `when` with a bad date, `mbText`, `clock` across a minute,
   `tipText` with and without a description, `micProblem` for each error name, `ended` for a replay and a voice. With
   step 1. **Done:** `test/page-words.test.mjs`.
3. **An upload made while the socket is down is sent when it is back** (`pendingUp`, `sendPendingShot` on `conn` and on
   `pong`), and a 404 from a connection the server let go is retried once. No test covers either. Before step 7.
   **Done:** for a text file (the screenshot's two cases were in `test/browser.test.mjs`).
4. **A server started again**: a page that gets 401 from `api/status` while reconnecting stops retrying and says to
   open the new link. No test covers it. Before step 9. **Done:** the notice was tested in `test/local-browser.test.mjs`;
   it now also checks that no socket opens after it.
5. **The resume token** is kept in `sessionStorage` and sent on the next socket, so a reload of the tab gets the same
   connection back; covered from the server's side (`test/reconnect.test.mjs`), not through the page. Before step 9.
   **Done.**
6. **The kind of app is remembered** (`skyspell-target`, and `?target=` in the address) across a reload. No test
   covers it. Before step 2 or wherever `loadChoices` moves. **Done.**
7. **Start-up order**: the first two messages on a socket are `hello` then `viewport`, and the hello carries the kind
   chosen and the kept draft. Before step 9. **Done.**
8. **Stop everything on the page**: the page's own half (Talk off, the work row cleared on `stopped`, the demonstration
   dropped through `skyspell-stopall`). Parts are in `browser` and `demo-browser`; one test of the whole makes a
   reordering visible. Before step 8. **Done.**

With those in place, each step above is checked by the suites as they stand: a move that changes behavior fails a test
that already exists.
