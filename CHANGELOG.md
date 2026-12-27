# Changelog

This project follows [Semantic Versioning](https://semver.org/). Before 1.0, anything may change between minor versions.

## Unreleased

- Skyspell can be installed as an app: a web app manifest, install icons and a small worker that shows a "can't be reached" note, with the command to start it, when an installed copy is opened while the server is off (or a proxy in front of it answers that it is). The worker caches nothing and leaves every other request alone, so a new version of the server shows on the next load.

## 0.1.0 (2026-12-27)

The first public release.

- Talk or type to build and change a small web app, with each change shown in place without a reload. React is the default kind of app; Preact, Alpine, Hotwire and plain HTML are there to try and are experimental.
- Voice through Gemini Live or GPT Live, or typed requests with the voice off.
- Any one key is enough to build: the models follow the keys you have (OpenRouter, else Google, else OpenAI for building; Google, else OpenAI for the voice), and the start-up line says which and why. One `build` setting, or `SKYSPELL_BUILD__PROVIDER` and `SKYSPELL_BUILD__MODEL`, chooses another provider or model, including any server with an OpenAI-compatible chat API (`custom`, with or without a key). The defaults per provider were measured (`docs/provider-presets.md`); detailed model settings still win.
- With a Google key, the video of "Show the problem" goes to Google directly, whichever provider builds.
- A model with no listed price, or a server that sends no token counts, is counted at an estimate for the daily stop, and the spend line says so. A key that would go over plain http to another machine, or to a host that is not its vendor's, is named at start.
- Point at a part of the app to say "this" or "that". Undo, Redo, New, Approve and Download.
- A check after every change reads what's on screen, retries a change that didn't land, and repairs or rolls back one that broke the app.
- Start from a screenshot, or attach a CSV, TSV, JSON, text or Markdown file as data.
- A question whose answer is public data (a forecast, a table) is answered aloud and shown as a small app.
- "Show the problem": make the app go wrong for up to 20 seconds, and a model writes up what it saw for the edit model.
- Earlier apps, with names, are kept and can be opened again with their Undo history.
- A daily spending stop, $1.50 by default.
- Sharing at a public link through a Cloudflare Worker you deploy yourself, with an optional replay of how the app was made. Off until you set it up.
- Two helpers, a thinking tool and a background team, built in and on by default with a Google, OpenAI or OpenRouter key: an agent loop in the server on your own key, with web search through that provider and a guarded page reader, each with a step limit, a time limit, a cost cap and the daily stop. Either can run on your own Claude Code in a sandbox instead (`backend` `claude`, Linux only). A presented answer whose data no keyless service has is looked up first and shown with its date and sources.
- The server listens only on this computer, and checks the host and origin of every request.
- Needs Node.js 22.19 or later. From a clone, `npm start` runs the TypeScript source as it is, with no build step; the npm package carries the same code compiled to JavaScript.
