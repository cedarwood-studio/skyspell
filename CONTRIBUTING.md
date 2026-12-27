# Contributing

Issues are welcome: bug reports, rough edges, and ideas. Pull requests aren't being taken yet, because the code is still changing quickly and every change is reviewed against how it behaves in the real page. If you'd like to change something, open an issue first and describe it there.

## Working on the code

- [AGENTS.md](https://github.com/cedarwood-studio/skyspell/blob/main/AGENTS.md) maps the files: where each part lives, what the misleading names mean, and every place to touch to add a voice tool or a setting.
- `npm ci`, then `npm test`. It runs the type check (`npm run check`) and then the suite, and needs no browser, network or keys. `npm test -- test/unit.test.mjs` runs one file.
- `npm run smoke` runs the main path in one headless Firefox with stand-in models. It needs `PLAYWRIGHT_CORE` set to a `playwright-core` install. `npm run test:browser` runs every stand-in scenario on every kind of app in Firefox and Chromium. Where one of the two is not installed, `SKYSPELL_SMOKE_BROWSER=chromium` (smoke) and `SKYSPELL_BROWSERS=chromium` (the full run) pick the other.
- `scripts/install-hooks.sh` turns on git hooks that run `npm test` before a commit and the smoke test before a push.
- `node scripts/public-tree-check.mjs` checks that nothing private has crept into the files (CI runs it too).
- A change in behavior comes with a test that fails without it, through the real path where it can: the page, the WebSocket, the hub.
- Style: TypeScript in `src/` that Node runs as it is, with no build step, so only syntax Node can erase (no enums, namespaces or parameter properties; `import type` for types). The type check is strict over all of `src/`. The page in `public/` is plain JavaScript. No new dependency without a reason. Comments say why.

By contributing you agree that your work is released under the project's license, AGPL-3.0-only.
