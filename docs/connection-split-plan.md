# Splitting `connection()`: a plan

`connection()` in `src/server/server.ts` holds everything for one page: about 1,130 lines inside one function, from the
tool executor to the voice session's lifecycle. This is a plan for moving pieces of it into their own files without a
change in behavior. It changes no code. Line counts are as of this writing and only give the size.

Where it stands: steps 1 (attachments), 2 (the kept context and replay steps), 3 (Show the problem), 4 (the typed session),
5 (the live driver lifecycle), 6 (the page message switch), 7 (the tool executor) and 8 (what was left of the switch)
are done: every step in the plan; each says so below. The tests the plan asked for first (gaps 1 to 6 below) are in
`test/connection-spine.test.mjs`.

## What it holds

### The connection object, `C`

`C` is built at the top and registered in three per-process maps (`conns`, `byId`, `byResume`). Code outside the
function reads it, so its fields are an interface; `Conn` in `src/server/connection.ts` declares them.

| Group | Fields | Read from outside `connection()` |
|---|---|---|
| Identity and socket | `id`, `login`, `page`, `resume`, `detachedAt`, `resumed`, `awaitingHello`, `attachWaiters`, `graceTimer` | `byId` and `ownConn` (the upload and thumbnail routes check `login`), `byResume` on the WebSocket upgrade, `reattach` |
| The app of each kind | `target`, `codes` (one `TargetSession` per kind), `code` (the current one), `saveIds`, `names`, `from` | other connections read `saveIds`, `team` and `detachedAt` in `adopt` and `setTarget`, so two tabs do not save over each other |
| Live model | `driver` (voice session or replay), `slog` (the session log), `conductor`, `voiceGen`, `muted`, `heard`, `endedAway`, `untold` | |
| Work | `hub`, `activity`, `team`, `thinker`, `landed`, `landingNow`, `pendingThink`, `ladderThinking`, `roundSnap`, `presentN`, `stoppedAt` | |
| Attachments | `shots`, `imgDir`, `files`, `filesDir`, `fileN` | `getImage` reads `shots` |
| Show the problem | `demo` | |
| Kept context and replay steps | `jobs`, `running`, `talk`, `lastSpeaker`, `lead`, `teamLead`, `recentAsks`, `sentBuilds` | |
| Page details | `viewport`, `pendingChecks`, `pointWaiters`, `replayTl`, `previews`, `toldWordRule` | `getReplayPreview` reads `previews` |
| Methods for routes | `attach`, `attachFile`, `demoReceive`, `dropImage`, `reattach`, `endText` | `src/server/uploads.ts` calls `attach`, `attachFile` and `demoReceive`; the upgrade calls `reattach` |

### Closure state (not on `C`)

These live only as local variables and are reached through the functions that close over them: `stubs`, `pictures`
(the look tool's pictures), `escalations` and `escalateN` (the ladder's held options; these three in `tools.ts` since step 7), `waitingEnd` and `waitingShown`
(the waiting line), `landedN`, `landing` (a finished background job's version until it lands), `textLog` and `textIdle`
(the typed session; in `text-session.ts` since step 4), `rememberTimer`, `asked` and `reply` (replay steps and the voice's reply; in `app-record.ts` since step 2), `demoWriter`,
`demoRuns` and `demoN` (in `demo-run.ts` since step 3), `routing` and `teamPort`.

### The shared helpers everything calls

- `toPage(m)`: sends to the page's current socket, through `redact`.
- `notify(text)` and `report(text)`: silent context and a spoken report, to the voice or replay driver if one runs, else
  the text conductor.
- `call(c)`: a call from the voice model, the conductor or the page buttons; routes a build through the router and holds
  a request made during a demonstration.
- `keep()` and `remember()`: save the app and its kept context.
- `controls()`, `dropInFlight()`, `setTarget()`, `restore()`.

Nearly every piece below uses `C`, `toPage`, `notify`, `log` and `C.slog`. That is the main thing a split has to
supply.

### The knots

- `exec`, the tool executor (about 120 lines): one branch per tool, and it reaches into the ladder, the router, the team,
  the thinker, pictures, demonstrations, saving and attachments.
- `onHubEvent` (about 45 lines): every hub event goes through it, and it saves the app, writes the replay step, keeps the
  landed list for the router, writes the session log and tells the page the result. The order matters: `keep()` before
  `step()`, `controls()` on every result.
- `onMessage` (about 260 lines): one `switch` for every page message (see `docs/protocol.md`).
- The lifecycle: `bind`, `detach`, `voiceBack`, `teardown` and `reattach`, which decide what survives a dropped socket.

## What can move, and in what order

Each step is a move, not a rewrite: the functions keep their bodies and comments, and only how they reach their
dependencies changes. One step per pull request, each with the full suite and the browser smoke test.

The pattern: a factory per piece, `createX(ctx)`, in `src/server/`, where `ctx` is the connection object plus the shared
helpers (`toPage`, `notify`, `report`, `log`, `hub`, `call`, and the per-process `cfg`, `spend`, `readKey`, `saved`,
`sessionsDir`). It returns the functions that used to be local. Nothing under `src/` outside `src/server/` imports the
new files, which keeps to the import direction in `AGENTS.md`. Where a piece needs a function that has not moved yet, it
gets it through `ctx`.

1. **Attachments** (`C.attach`, `dropImage`, `C.attachFile`, `dropFiles`; about 70 lines). The most self-contained piece:
   it needs `C`, `sessionsDir`, `cfg.keep_sessions`, `toPage`, `notify`, `report`, `hub.call` and the log. To
   `src/server/attachments.ts`. Done: `createAttachments(ctx)` in that file. It also needed `byId`
   (an upload for a page that has gone is refused there); `test/attachments.test.mjs` holds gaps 7 and 8 below.
2. **The kept context and replay steps** (`remember`, `jobLine`, `talkLine`, `tracked`, `adopt`, `keep`, `lead`,
   `replyWords`, `step`; about 100 lines). It owns `rememberTimer`, `asked` and `reply`. To `src/server/app-record.ts`.
   It goes before the executor and the hub handler because both call into it. Done: `createAppRecord(ctx)` in that file,
   called where the block stood. It also needed `conns` (`adopt` asks whether another connection runs a job on the app),
   and returns `asked` too, which the executor and the hub handler read and fill; `SAVES` stays with the hub handler.
   `test/app-record.test.mjs` holds, through the server, a typed change's words, the reply kept after it and the
   conversation's two sides in the kept context.
3. **Show the problem** (`demoLive`, `demoBegin`, `demoDrop`, `callWithDemo`, `demoAlone`, `demoTell`, `demoWrite`,
   `C.demoReceive`; about 130 lines). It needs `routing` and `hub.hold`, so `call` stays in `connection()` and asks the
   demo module whether a request goes with a demonstration. To `src/server/demo-run.ts`. Done: `createDemoRun(ctx)` in
   that file, called where the block stood, with `DEMO_REQUEST` (the tool executor imports it) and `DEMO_HOLD_MS`. It
   also needed `byId` (an upload for a page that has gone is refused, as in step 1) and returns `demoRuns`, from which the
   executor takes a demonstration's change. `test/demo.test.mjs` now also holds the three other ways a demonstration is
   dropped (Cancel, another kind of app, an earlier app loaded), and `test/protocol-types.test.mjs` reads the messages
   the two new files send.
4. **The typed session** (`textSession`, `endText`, the conductor's construction; about 35 lines). Small, but it shares
   `C.slog` with the voice session, so it moves together with a short note on who owns `C.slog` when. Done:
   `createTextSession(ctx)` in `src/server/text-session.ts`, called where the block stood, with the note on `C.slog` at
   the top of that file. `call`, `talkLine` and `replyWords` are made later in `connection()`, so ctx carries arrows that
   reach them when they run, as the closures did. It returns `currentTextLog()`, which the `typed` message writes the
   words to.
5. **The live driver lifecycle** (`startDriver`, the voice half of `detach`, `voiceBack`; about 150 lines). It owns the
   session log of a voice or replay session and the `io` object the drivers get. To `src/server/drivers.ts`. It goes
   after the typed session, since starting Talk ends the typed session. Done: `createDrivers(ctx)` in that file, called
   where `startDriver` stood, returning `startDriver`, `voiceOn`, `voiceBack` and `driverAway` (the voice half of
   `detach`: the two lines that keep a voice session or stop a replay; the rest of `detach` stays in `connection()`
   with the lifecycle). `STAYS_ENDED`, the `isLive` check and the driver types moved with them; the scenarios folder
   and its names come in through ctx. `test/connection-spine.test.mjs` holds teardown and Stop everything (gaps 1 and
   3), and `test/protocol-types.test.mjs` reads the messages the new file sends.
6. **The page message switch.** The frame relays (`code.rendered`, `code.outline`, `code.picture`, `code.error`,
   `code.pulsed`, `code.painted`, `layout`, `pointed`, `hovered`, `check-result`) become a table of handlers on
   `C.code`; the sharing and replay-draft cases (`share`, `share.list`, `unshare`, `replay-draft`, `replay-preview`,
   `replay-publish`, `replay-remove`, `download`) move to `src/server/share-messages.ts`. What is left in the switch is
   the connection's own: `hello`, `target`, `start`, `stop`, `stopall`, `mute`, `restore`, `rename`, `typed`, `call`.
   Done: the relays are `createFrameRelays(ctx)` in `src/server/frame-messages.ts` and the sharing and replay-draft
   cases `createShareMessages(ctx)` in `src/server/share-messages.ts`, each a table of handlers by message type (one
   function per case, its body as it was; `timelineNow` and `appName`, used only there, moved too). `onMessage` hands a
   message to `dispatch` (`src/server/message-table.ts`) for each table before its switch. The small cases the plan did
   not place stay in the switch: `ping`, `demo.begin`, `demo.cancel`, `file.clear`, `image.clear`, `team.cancel`,
   `team.enabled`, `viewport` and `mic`. `test/protocol-types.test.mjs` reads the two tables as handled messages, and
   `test/connection-spine.test.mjs` holds the first messages and the check round trip (gaps 2 and 5).
7. **The tool executor**, last, because it calls into everything above. Split it into one handler per tool in a map,
   with `withNotice` and the present and ladder decisions kept in front of it. To `src/server/tools.ts`. Done:
   `createTools(ctx)` in that file, called after `createDrivers` (it needs `voiceOn`, the demonstrations' changes and
   the team port, all made after the hub), returning `exec`. `withNotice` stays in `connection()`, in front of it, and
   reaches `exec` when a call runs, as it did. In `exec`, in the order they were: the check that the page has connected
   its app, the present decision and the ladder decision; then `TOOLS`, one handler per tool (each the body of its old
   branch; the three edit names share one). `ladderDeps` takes the call it is for instead of closing over it. The look
   tool's pictures, `withCorrectionNote` and the ladder's held options (`escalations`, `escalateN`) moved too, as did
   `LADDER_VIA` (exported: `call` in `connection()` reads it) and `PROGRESS`. `test/connection-spine.test.mjs` holds
   the executor's own answers (gap 4).

8. **What was left of the switch.** After step 6 the switch held 18 cases (19 message types: `hello` and
   `target` share one). Each was weighed for a table by three tests:
   its body is more than a hand-off (a case that only calls a function that has already moved is as thin as a table entry
   would be); it reads and writes only fields of `C` that no other case orders itself against, and per-process objects;
   and it starts or stops nothing. Done: the two that pass all three, `viewport` and `mic` (what the page reports of
   itself), are `createPageReports(ctx)` in `src/server/page-reports.ts`, a third table `onMessage` hands to before its
   switch, with their bodies as they were. `test/connection-spine.test.mjs` holds what they write to the session log and
   the log, written before the move. The rest stay, and why:
   - Hand-offs, one line each to a function made elsewhere: `start` (`startDriver`), `call` (`call`), `restore`
     (`restore`), `demo.begin` and `demo.cancel` (`demo-run.ts`), `file.clear` and `image.clear` (`attachments.ts`),
     and `ping` (one `toPage`). A table would add a name and change nothing.
   - The spine's own order of side effects, which this plan keeps in one place: `hello` and `target` (the first
     messages, `setTarget`, the attach waiters, `voiceBack`), `stop` and `stopall` (what is stopped, dropped and told,
     and in what order).
   - `mute`: it sets `C.muted`, which the top of `onMessage` reads to drop audio frames still on their way, and tells
     the live driver; it goes with the audio path and `stop`, not with what the page reports.
   - `typed`: it reaches into the live driver, the text session, the kept context and `call`, and chooses between them;
     it is the switch's own routing.
   - `team.cancel` and `team.enabled`: small, but `team.cancel` stops a job, and the two belong together.
   - `rename`: self-contained, but it is the pair of `restore` for the saved apps, and they read best side by side.
   With that, the plan for the switch is finished: what is left is the connection's own.

What stays in `connection()`: building `C` and registering it, the shared helpers, the hub and its listeners, `setTarget`,
`restore`, `dropInFlight`, `controls`, and the lifecycle (`bind`, `detach`, `reattach`, `teardown`). That is the spine,
and keeping it in one place keeps the order of side effects visible.

### Things a move must not change

- The order of side effects in `setTarget`, `restore`, `stopall`, `detach` and `teardown`: what is stopped, dropped,
  saved and told, and when.
- `toPage` goes through `redact`, and only to `C.page`, the current socket. A module must never keep its own copy of the
  socket; a reattached page has a new one.
- The `C.page === sock` checks in `bind`, so a message or close from a let-go socket is ignored.
- `attached()`: a landing waits for the page's `hello` after a reattach.
- What is per connection (`C` and the closure state) and what is per process (`spend`, `saved`, `shares`, the
  redaction list). A factory gets the per-process objects passed in; it never makes its own.
- Timers are `unref`'d, and every timer a piece starts is cleared by `teardown` or by the piece's own drop.
- The security boundaries listed in `AGENTS.md` are not part of this work. The upload routes keep checking `login`
  through `ownConn` before they reach `C.attach` and its kin.

## Tests to have first

The suite already covers much of this through the real server and socket (`test/fake-page.mjs`):

- Reconnects and the kept app, Undo and screenshot: `reconnect.test.mjs`.
- A dropped page with Talk on, and every way a voice session goes on or ends: `page-drop.test.mjs`, `transitions.test.mjs`,
  `mute-resume.test.mjs`.
- The kept context per app: `context-per-app.test.mjs`. Replay steps and drafts: `replay.test.mjs`.
- Show the problem: `demo.test.mjs`. Attachments: `attach.test.mjs`, `screenshot.test.mjs`. Sharing: `share.test.mjs`.
- The typed conductor: `conductor.test.mjs`. Waiting requests: `waiting.test.mjs`. The team hand-off: `handoff.test.mjs`.
  The thinking tool: `think.test.mjs`.

Gaps to fill before the step that touches each one (none of these is covered by a unit test today):

1. **Teardown.** A page away past `resume_s` with no job and no voice: its entries leave `byId` and `byResume`, an upload
   naming its id is refused, its team is stopped, and a landing waiting on `attached()` is rejected. Before step 5 and
   any change to the lifecycle.
2. **The first messages on `hello`.** Their order, as `docs/protocol.md` lists it (`conn`, `activity`, `team`,
   `team.enabled`, `code.source`, `controls`), and on a resumed connection `image.attached` and `file.attached`. Before
   step 6.
3. **Stop everything in one place.** One test that asserts the whole effect of `stopall`: the driver stopped, the hub's
   work dropped, the team stopped, a demonstration dropped, the typed turn cancelled, and the `stopped` answer listing
   what was stopped. Parts are covered in four files today; one test makes a reordering visible. Before step 5.
4. **The executor's own answers.** An unknown tool name, and any call before the page has said `hello` ("The page has not
   connected its app yet"). Before step 7.
5. **A replay check round trip** (`replay.check` out, `check-result` back, and the 15 s timeout): only the browser tests
   cover it. Before step 6.
6. **Restore while a session runs is refused, and rename.** Neither has a test. Before step 6.
7. **New drops the screenshot and the files** across every kind's session, not only the current one. `attach.test.mjs` and
   `screenshot.test.mjs` cover the current kind. Before step 1.
8. **The fields the routes read.** A test that drives each route that reaches into `C` (`/api/image`, `/api/file`,
   `/api/demo`, `/api/replay-preview`, the thumbnail) through a real connection, so a move that drops `C.attach`,
   `C.shots` or `C.previews` fails at once. Most exist one by one; the replay preview is covered only through the
   page's own flow. Before step 1.
9. **A kind switch while a build runs.** Covered now by `test/kind-switch.test.mjs` (nothing of the old kind's build
   lands, and the session file records the switch); keep it passing through any change to `setTarget`.

With those in place, each step above is checked by the suite as it stands: a move that changes behavior fails a test
that already exists.
