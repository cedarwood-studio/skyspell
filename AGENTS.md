# Working on Skyspell

A map for anyone changing the code, person or coding agent: the commands, where each part lives, what the misleading names mean, and every place a common change has to touch. [CONTRIBUTING.md](CONTRIBUTING.md) has the rules for changes; [docs/how-it-works.md](docs/how-it-works.md) explains the design. [docs/protocol.md](docs/protocol.md) lists every request and message between the page and the server.

## Commands

- `npm ci`, then `npm test`: the type check, then the whole suite. No browser, network or keys needed. Browser tests skip themselves unless `PLAYWRIGHT_CORE` points at a `playwright-core` install.
- `npm test -- test/unit.test.mjs` runs one file; `npm run check` runs the type check alone.
- `npm run smoke` (the main path in one headless Firefox) and `npm run test:browser` (every scenario, Firefox and Chromium) need `PLAYWRIGHT_CORE`. `SKYSPELL_SMOKE_BROWSER` picks the smoke test's browser and `SKYSPELL_BROWSERS` the full run's (for example `chromium` where Firefox is not installed).
- `npm start` runs Skyspell from the clone. Set `SKYSPELL_STATE_DIR` and `SKYSPELL_CONFIG_DIR` to scratch folders to keep a test run away from your own apps and settings, `SKYSPELL_PORT` for a port, `SKYSPELL_NO_OPEN=1` to skip the browser.
- `npm run start-check` (`node scripts/start-check.mjs`) runs preflight, starts the clone with no keys on a free port, fetches the page with the launch token and stops it: run it after changing `bin/`, start-up or the page shell.
- `node scripts/pack-check.mjs` packs the npm package, installs it into a scratch folder and starts it: run it after changing `package.json`, `bin/` or the build.
- `node scripts/public-tree-check.mjs` checks the tree for things that must never be published (CI runs it).
- `node scripts/gen-clean-src.mjs` after any change to `worker/clean.mjs`.
- `node scripts/gen-icons.mjs` (needs `PLAYWRIGHT_CORE`) after any change to `public/favicon.svg`: it redraws the install icons.
- `scripts/install-hooks.sh` turns on the git hooks: `npm test` before a commit, the smoke test before a push.

## How the code runs

- `src/` is TypeScript that Node runs as it is, by stripping the types (Node 22.19 or later, no flag). So only syntax Node can erase: no `enum`, `namespace`, parameter properties or `<T>x` casts. Imports name the `.ts` file; a type-only import is `import type`. A class declares the fields it assigns as `declare x: Type`, which creates no field at run time.
- The type check is strict over all of `src/` (`tsconfig.json` has `strict` on; `npm run check` runs it). Use real types, not `any` or a non-null assertion; a cast is for what the code already knows and TypeScript cannot see, with a comment that says what.
- The npm package cannot run `.ts` (Node does not strip types under `node_modules`), so `npm pack` compiles `src/` to `dist/` (`scripts/build.mjs`, `tsconfig.build.json`) and deletes it again afterwards. `dist/` mirrors `src/` folder for folder, so a path built from a file's own folder works in both.
- `bin/skyspell-app.mjs` is the one entry point (`npm start`, `npx skyspell-app`). It checks the Node version, then loads `src/server/server.ts` in a clone or `dist/server/server.js` in an installed package. It stays plain JavaScript so an old Node can print the version message.
- Plain JavaScript, no build step: `public/` (the page and the app frame), `worker/` (deployed on its own; `clean.mjs` is embedded in pages as source), `bin/`, `scripts/`, `tools/`, `test/`.

## File map

`src/` has eight folders; each file opens with a comment saying what it holds.

- `src/server/`: startup and the HTTP and WebSocket surface.
  - `server.ts`: `makeServer` (routes), `connection()` (everything for one page that has not moved to its own file: the hub event handler, the message switch, `setTarget`, `restore`, saved apps and the lifecycle), and re-exports of the names below that tests and tools import from it (`loadConfig`, `readKey`, `Spend`, `gate`, `main`, ...).
  - `load-config.ts` (`loadConfig`, `keyWarnings`: the config file, the variables, the preset and the defaults made into one config; here and not in `src/config/` because it reads targets, escalation, share and conductor settings), `keys.ts` (`readKey` and its cache, `hasKey`), `spend.ts` (the `Spend` ledger), `gate.ts` (the request `gate`, the page and frame CSPs, the page headers, the start-up summary and the no-session page), `frame.ts` (the frame builder, `frameDoc`), `uploads.ts` (the image, demonstration and file upload routes and their `readBody`), `attachments.ts` (a connection's screenshots and text files: `C.attach`, `C.attachFile`, `dropImage`, `dropFiles`), `app-record.ts` (what a connection keeps beside its app: the kept context, the replay steps and saving the app; `remember`, `step`, `keep`, `adopt`), `demo-run.ts` (Show the problem for one connection: `demoBegin`, `demoDrop`, `callWithDemo`, `C.demoReceive`), `helpers.ts` (which backend, provider and model each helper runs on, whose search, the preflight line; the background agent's static check and edit parser), `text-session.ts` (the typed session for one connection: the text conductor, `textSession`, `endText`, and who owns `C.slog` when), `drivers.ts` (the live driver for one connection: `startDriver` for a voice session or a scripted replay, `voiceBack`, `voiceOn`, `driverAway`), `tools.ts` (the tool executor behind a connection's hub: the present and ladder decisions, then `TOOLS`, one handler per tool), `conventions-store.ts` (the units and clock the user asked for, kept in the state folder), `frame-messages.ts`, `share-messages.ts` and `page-reports.ts` (tables of page message handlers that `onMessage` hands to first, through `dispatch` in `message-table.ts`: the frame's relays to `C.code`; Download, Share, Unshare and the replay draft; and the page's size and microphone), `connection.ts` (types only: `Conn`, the connection object `C` every piece above reaches), `log.ts` (the redacting log line), `main.ts` (`main()`, the command line's start).
  - `launch.ts` (command line, free port, browser), `localauth.ts` (the launch token and cookie), `preflight.ts` (what this machine has).
- `src/config/`: `settings.ts` (config file and `SKYSPELL_*` variables, `SETTINGS`: every name they may use, at every level), `defaults.ts` (`DEFAULTS`, the voice and tier defaults), `presets.ts` (text model setups by key), `paths.ts` (per-user folders), `secrets.ts` (redaction of every secret this process has seen), `name.ts`, and `types.ts` (the shapes of the settings and presets, types only).
- `src/live/`: the live side. `hub.ts` (the hub: `TOOLS`, the tool name sets, `Hub.call`), `voice.ts` (Gemini Live and GPT Live adapters, `TOOL_POLICY`), `conductor.ts` (the typed box's stand-in for the voice), `waiting.ts` (requests that collect while a build runs), `resume.ts` (what a new voice session is told), `scenario-driver.ts` (scripted stand-in for the live model).
- `src/pipeline/`: one edit, from model call to the screen. `edit-session.ts` (`TargetSession`, per kind of app), `models.ts` (streamed chat calls, prices), `check.ts` (the check after a change), `escalate.ts` (the ladder for a request made again), `router.ts` and `router-run.ts`, `lookup.ts`, `files.ts`, `image.ts`, `picture.ts`, `present.ts`, `researched.ts` (an answer whose data is looked up first), `activity.ts`, `estimates.ts`, `show-problem.ts`.
- `src/agents/`: the two helpers. Built in (the default, on the user's model key, docs/agents-builtin.md): `loop.ts` (one agent run on pi-agent-core and pi-ai, with its limits and spend; the stream function is the tests' stub seam), `research.ts` (`web_search` and `read_page` with its address guards), `builtin-think.ts` (the thinking tool), `builtin-team.ts` (the background team: `Team` with its job run in process). On Claude Code, as contained processes: `team.ts` (the background team, and `containedArgv`, the sandbox command line), `think.ts` (the thinking tool, and the prompt both backends use), `team-shell/bash`.
- `src/store/`: files in the state folder. `saved.ts` (earlier apps), `transcript.ts` (session logs), `timeline.ts` (how an app was made, for its replay), `state-lock.ts` (the pid file that tells a second Skyspell on the same folder).
- `src/share/`: publishing an app by link. `share.ts` (talks to the Worker), `bundle.ts`, `bundle-child.ts`, `bundle-scan.ts` (packing libraries inside the bundling sandbox).
- `src/targets/`: the five kinds of app (`react`, `alpine`, `hotwire`, `preact`, `plain`) and their shared parts (`html-doc`, `op-parsers`, `network`, `standalone`); `index.ts` is the `TARGETS` table. `src/clock.ts` is a small shared helper, `src/locale.ts` the user's conventions (date, time, clock and units from the browser's time zone and languages, and the line a model is told), and `src/address.ts` the one address guard every fetch for a model or a page uses (the share bundler, `read_page`, the picture fetch). `src/protocol.ts` holds the WebSocket messages as types (`PageMessage`, `ServerMessage`), the same list as `docs/protocol.md`.
- `public/`: the page (`app.js` and the modules it imports; `manifest.webmanifest`, the `icon-*.png` files and `sw.js` with its `pwa.js` make it installable as an app, icons drawn by `scripts/gen-icons.mjs`) and the sandboxed app frame (`frame-base.js`, `targets/*-frame.js`). `public/vendor/` is built by `npm run vendor`.
- `worker/`: the Cloudflare Worker for shared pages (`worker.mjs`, `replay-page.mjs`, `clean.mjs`, `clean-src.mjs`, `wrangler.jsonc`).
- `scenarios/`: scripted scenarios and fixtures for the scenario driver and the tests. `test/`: one process per file, real server and sockets against fakes (`fake-host.mjs`, `fake-page.mjs`, `fake-share.mjs`, `tools/fake-claude.mjs`). `tools/`: research and test tools, never imported by `src/` and not shipped.

## Names that mislead

- **Replay** means three things. The shared replay is how an app was made, played back on its shared page (`src/store/timeline.ts`, `worker/replay-page.mjs`, `public/replay-draft.js`). `src/live/scenario-driver.ts` plays a scripted scenario into the hub, for tests and demos (its class is still `ReplayDriver`). `tools/browser-replay.mjs` drives a real browser through a scenario.
- **Demo** is "Show the problem": the user makes the app go wrong and a model writes up what it saw (`src/pipeline/show-problem.ts`, `public/demo.js`, `public/demo-video.js`, `public/frame-demo.js`).
- **Code** is the edit pipeline: `src/pipeline/edit-session.ts` on the server, `public/code.js` on the page, `code.*` messages between them.
- **Router** is `router.ts` (its prompt and parser); `router-run.ts` runs it per connection.
- **Live** and **hub**: the hub (`src/live/hub.ts`) is the seam every live model goes through; `live.*` messages carry what the live model says and calls.
- **Patch** in the config is the base model settings the text tiers start from, not a diff.

## Adding a voice tool

1. `src/live/hub.ts`: its schema in `TOOLS`, and the name sets it belongs to (`EDIT_NAMES`, `BURST_NAMES`, `READ_NAMES`, `NOW_NAMES`, `MERGE_NAMES`), and its argument check in `checkCall`.
2. `src/live/voice.ts`: how the model should use it, in `TOOL_POLICY` (the text conductor reuses it).
3. `src/server/tools.ts`: what it does, a handler in `TOOLS` (the tool executor); `src/server/server.ts`: whether it saves the app (`SAVES`). `src/config/defaults.ts`: whether the voice stays silent on it (`silent_on` in the voice defaults).
4. `src/store/timeline.ts`: `CHANGES`, if it changes the app.
5. `public/replay-draft.js`: its label in `BY`.
6. `test/conductor.test.mjs`: the list of tool names the conductor is given.

## Adding a setting

1. `src/config/types.ts`: the field in `RawConfig` and `Config` (or in the section's own type), and `src/config/settings.ts`: the same name in `SETTINGS` (the type check holds the two to each other; the environment variable and the unknown-name warning follow from it).
2. `src/config/defaults.ts`: its default in `DEFAULTS` (or the voice or tier defaults beside it); `src/server/load-config.ts`: any merging in `loadConfig`.
3. Where it is used. If the page needs it, `/api/status` in `makeServer` and the page that reads it.
4. `docs/run-it.md`, the settings table, and `docs/how-it-works.md` where it explains the feature.

## Import direction

Not enforced by a tool; keep to it.

- `src/config/`, `src/clock.ts`, `src/locale.ts`, `src/address.ts` and `src/protocol.ts` import nothing else in `src/`; any folder may import `src/locale.ts` and `src/address.ts`; `src/protocol.ts` is types only and any folder may import it (`import type`).
- `src/targets/` imports only `public/` (`code-edits.js`, `targets/preact.js`, `vendor/sucrase.js`).
- `src/live/` and `src/pipeline/` import each other's leaf helpers (`hub.ts` and `waiting.ts` one way, `models.ts` the other); `src/pipeline/` also imports `src/config/` and `public/code-edits.js`, and `src/live/` only the types in `config/types.ts`. Neither imports `src/server/`.
- `src/store/` imports `src/config/`, `live/resume.ts` and `worker/replay-page.mjs`.
- `src/agents/` imports `src/pipeline/`, `live/resume.ts`, `config/secrets.ts` and `src/clock.ts` (and the types in `config/types.ts`), and the agent library (`@earendil-works/pi-agent-core`, `@earendil-works/pi-ai`; nothing else in `src/` imports it); `src/share/` imports `agents/team.ts` (for the sandbox), `config/secrets.ts` and `worker/worker.mjs`.
- Only `src/server/` imports everything.
- `public/` and `worker/` never import from `src/`.

## State: per connection or per process

- Per page connection: `C`, the object `connection()` builds in `server.ts` (the app of each kind, the hub, the voice or driver, the team, Undo). It goes away with the page, after a grace period for a reconnect.
- Per process, shared by every connection: `spend` (the daily stop), `saved` (earlier apps), `shares` (published pages), built in `makeServer`, and the redaction list in `secrets.ts`.

## Leave these alone unless the change is about them

They are the security boundaries; a change to one needs a test that shows the boundary still holds.

- The request gate (`gate` in `src/server/gate.ts`) and `src/server/localauth.ts`: host, origin and launch-token checks on every request and on the WebSocket upgrade.
- Redaction: `src/config/secrets.ts`, and every log line going through it.
- The app frame's sandbox: the frame CSP (`src/server/gate.ts`) and `frameDoc` (`src/server/frame.ts`), the `e.source` checks in `public/code.js` and `public/frame-base.js`.
- The address guard (`src/address.ts`) and the picture route (`src/server/picture-fetch.ts`).
- The bundling and helper sandboxes: `src/share/bundle.ts`, `bundle-child.ts`, `bundle-scan.ts`, `containedArgv` in `src/agents/team.ts`, and the sandbox checks in `src/server/preflight.ts`.
- The built-in helpers' guards: `read_page`'s address checks and the `Allowed` list in `src/agents/research.ts`, the path checks in `src/agents/builtin-team.ts` (`resolveIn`), and the limits in `src/agents/loop.ts`.
