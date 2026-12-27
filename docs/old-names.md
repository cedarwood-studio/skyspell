# The project's old short name

The project began under another name, shortened to two letters, `l` and `u`. That short name survived in the code
after the rename to Skyspell. This file lists every place it was found, grouped by kind, and what was done with each.
The rule: what only the code itself refers to is renamed; what a person's existing data, an open page or an earlier
release depends on is kept, and the reason is said.

The search covered every tracked file except `package-lock.json` and the built bundles in `public/vendor/` (which
`scripts/vendor.mjs` makes from the sources listed below), for the two letters standing as a word or as the start of
an identifier in either case. The public tree check (`scripts/public-tree-check.mjs`) refuses the forms that spell
out the earlier name, so this file names those forms by description rather than by writing them.

## Renamed (internal only)

| Kind | Was | Now | Where |
|---|---|---|---|
| Identifier: the page's test hook | `window.lu` | `window.skyspell` | `public/app.js` (where it is set, and one comment); used by the browser tests (`test/browser.test.mjs`, `capture`, `demo-browser`, `local-browser`, `replay-browser`, `share-browser`, `share-network-browser`, `smoke`, `toast-browser`, `toolbar-browser`, `work-peek-browser`), by `tools/browser-replay.mjs` and `tools/make-screenshot-fixture.mjs`, and named in `docs/how-it-works.md`, `docs/protocol.md` and `docs/page-split-plan.md` |
| Identifier: the frame's Preact global | `window.LuPreact` | `window.SkyPreact` | `scripts/vendor.mjs` (made there, and its header comment), `public/vendor/preact.js` (built), `public/targets/preact-frame.js`, `src/targets/preact.ts` (an approved Preact app reads it) |
| Identifier: the frame's Fast Refresh global | `window.LuRefresh` | `window.SkyRefresh` | `scripts/vendor.mjs`, `public/vendor/react-refresh.js` (built), `public/targets/react-frame.js` |
| Identifier: the hook signature helper | `LuHookKey` | `SkyHookKey` | `public/hook-key.js` (set there), `public/targets/preact-frame.js`, `public/targets/react-frame.js`, `test/targets.test.mjs` |

No CSS class, test name, file name or message shown to a person carried the old name.

These globals live inside the app frame or the page and are read only by code served with them. An app approved or
shared before the rename carries its own copy of the Preact bundle under the old name, inlined beside the code that
reads it, so it goes on working; a new one carries the new name on both sides.

`public/vendor/preact.js` and `public/vendor/react-refresh.js` were rebuilt with `node scripts/vendor.mjs` from the
same `node_modules` (a rebuild before the change reproduced the committed files byte for byte). Besides the global's
name, the minifier picked different short names for some local variables in those two files; nothing else changed.

## Kept, with the reason

| Kind | What | Where | Why it stays |
|---|---|---|---|
| Storage key | The prefix of the settings an earlier version kept in the browser's localStorage: the two letters and a hyphen, assembled in code as `['l', 'u'].join('') + '-'` | `public/app.js`, at the top | It is how those settings are found and moved to the `skyspell-` prefix, once, in a browser that still has them. Renaming it would leave them behind. |
| State folder name | The folder an earlier release kept its work in on Linux and macOS, under `~/.local/state`, assembled in code from its three parts | `src/config/paths.ts` (`legacyStateDir`) | A person who ran the earlier release keeps their apps: the folder is used when it exists. It is the user's data. |
| Protocol field | The tag on every `postMessage` between the page and its app frame: `{ lu: 'render', ... }`, `m.lu === 'outline'` and so on | `public/code.js` (32 lines), `public/frame-base.js` (42 lines, with its header comment), `public/frame-demo.js` (8 lines), `docs/protocol.md` (11 lines: the relayed rows and the section on frame messages), `test/capture.test.mjs` (1 line, listening for the frame's errors), `test/share-network-browser.test.mjs` (1 line, checking that a shared page holds none of the frame's tool code) | It is the page-to-frame protocol (`docs/protocol.md`). A page already open keeps its script when the server restarts on a new release, while the frame it loads next (a kind switch, a hung frame replaced) comes from the new one: both sides must keep using the same tag. Renaming it is a protocol change of its own, with a way for the two versions to meet. |
| Check rule | The pattern of the old name's forms | `scripts/public-tree-check.mjs` | It is what keeps the old name out of the public tree. |
| History | How these names came to light: a read of the whole tree before the first release listed the page's test hook, the frame's globals and the frame's tag as left over from the earlier name | This file | The tables above are the whole record of what that read found and what was done with each; nothing outside this file is needed to follow it. |
