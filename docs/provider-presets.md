# Default models per provider, December 25, 2026

Skyspell picks its text models from the keys it finds: OpenRouter, else Google, else OpenAI (`src/config/presets.ts`, settings in `docs/run-it.md`). This note records how each provider's default build model was picked.

The requirement: a first version on screen in single-digit seconds. Among the models that meet it, the one that builds best.

## Shortlist

- **What each key can call:** the `/models` list of Google's OpenAI-compatible endpoint, OpenAI's API and OpenRouter, read with the project's own keys on December 25, 2026. The OpenRouter key used has privacy settings that leave some models out of its list; the candidates are among the models it could reach.
- **A first probe:** one short request ("make a tip calculator", one HTML file) to about 30 combinations of model and reasoning setting, timed to the first and last token. Models that took well over ten seconds for that small file at their fastest setting were left out (Gemini 3.5 Flash, 3.6 Flash, 3.7 Flash and the `gemini-flash-latest` alias; GPT-6.1 Terra, GPT-5.4 Nano and GPT-4.1 Mini; Qwen3.8 27B, which wrote three times as much). Gemini 3.8 Flash, 3.7 Flash and Gemini 4 Hydrogen do not take a thinking level below `low`.
- **Candidates:** Gemini 3.5 Flash-Lite (the default before this change), Gemini 3.8 Flash and Gemini 4 Hydrogen on Google; GPT-5.4 Mini and GPT-6 Luna on OpenAI, each on the standard and the priority tier; DeepSeek V4.1 Flash 1214 (the model `config.multi-vendor.example.json` uses), GLM 5.3 Flash and Claude Haiku 5.5 on OpenRouter.

## Method

`tools/model-bench.mjs` with `preset` candidates: the candidate model fills every code tier, so the first version, both follow-up edits and any repair go to it, through the real server and page in headless Firefox. The router and the automatic retry are off, so each row is that model alone. Four apps, each a first version and then two edits (`tools/bench-scenarios/bake-*.json`):

- a tip calculator, then a round-up button, then a dark look;
- a kanban board with drag between columns, then a count per column, then a delete button per card;
- a canvas paddle-and-ball game, then a Pause button, then a speed-up with a speed readout;
- a sortable, searchable table of 20 made-up employees, then a department filter, then the average salary of the rows shown.

Each app has 3 to 5 checks that use the rendered app the way a person would: type a bill and press 20%, add a card and drag it, press Start and watch the canvas move, click a column header twice. A screenshot of each final app was looked at. "On screen" is from the request reaching the server to the app's first paint. Cost is what OpenRouter reported per call, or tokens at list price for Google and OpenAI (OpenAI's priority tier is an assumption: counted at twice the standard price, not read from OpenAI's page). Only these synthetic requests were sent.

Settings as each preset sends them: Flash-Lite with thinking off (`reasoning_effort: "none"`) or as shipped before (first versions at `medium`); Gemini 3.8 Flash and Hydrogen at `low`, their lowest; OpenAI models at `reasoning_effort: "none"`; DeepSeek with reasoning off for edits and `medium` for first versions (the current `escalate.first_render_builder_effort` default); GLM 5.3 Flash at `low` (it requires reasoning); Haiku with reasoning off. Each candidate ran the four apps once per run, in two or three runs.

## Results

| Model and setting | Runs | First token, first version | On screen, first version: median | Worst | Under 10 s | Edits on screen: median | Worst | Checks passed | Misses caused by the check itself | Cost per app (3 calls) |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| **Google** | | | | | | | | | | |
| Gemini 3.5 Flash-Lite, thinking off (**new default**) | 2 | 0.5 s | 6.2 s | 8.0 s | 8 of 8 | 2.8 s | 7.6 s | 32/32 | 0 | $0.016 |
| Gemini 3.5 Flash-Lite, first versions at medium (before) | 2 | 1.6 s | 7.3 s | 17.2 s | 6 of 8 | 2.4 s | 7.7 s | 24/32 | 4 | $0.019 |
| Gemini 4 Hydrogen, low | 3 | 1.8 s | 9.8 s | 19.2 s | 7 of 12 | 4.9 s | 14.9 s | 45/48 | 3 | $0.051 |
| Gemini 3.8 Flash, low | 1 | 1.8 s | 29.6 s | 44.7 s | 0 of 4 | 9.1 s | 43.5 s | 14/16 | 1 | $0.052 |
| **OpenAI** | | | | | | | | | | |
| GPT-5.4 Mini, priority tier (**new default**) | 2 | 0.5 s | 8.3 s | 11.1 s | 6 of 8 | 2.3 s | 6.6 s | 26/32 | 2 | $0.056 |
| GPT-6 Luna, priority tier | 2 | 0.4 s | 9.5 s | 12.0 s | 4 of 8 | 2.2 s | 4.0 s | 31/32 | 0 | $0.005 |
| GPT-5.4 Mini, standard tier | 2 | 0.5 s | 10.0 s | 16.3 s | 4 of 8 | 4.5 s | 13.2 s | 29/32 | 0 | $0.031 |
| GPT-6 Luna, standard tier | 2 | 0.6 s | 15.1 s | 18.2 s | 0 of 8 | 3.3 s | 11.5 s | 27/32 | 2 | $0.003 |
| **OpenRouter** | | | | | | | | | | |
| DeepSeek V4.1 Flash 1214 (**default, unchanged**) | 3 | 0.5 s | 2.0 s | 4.2 s | 12 of 12 | 0.8 s | 2.3 s | 46/48 | 0 | $0.016 |
| GLM 5.3 Flash, low | 2 | 0.3 s | 1.7 s | 3.2 s | 8 of 8 | 1.0 s | 4.1 s | 31/32 | 0 | $0.004 |
| Claude Haiku 5.5 | 2 | 0.5 s | 6.7 s | 7.6 s | 8 of 8 | 2.5 s | 8.3 s | 24/32 | 8 | $0.003 |

"Misses caused by the check itself" are failed checks where the screenshot and the check's own report showed a working app that the check could not read: a label that wraps the field in another element, a column title written as "To do2", a header renamed "Employee", "Avg" instead of "average", a stepper with no number field, a "Deleted" notice that repeats the card's name, columns stacked one above another. The checks were corrected between runs; the counts are left as the runs recorded them.

Failures that were the app's, from the screenshots and the checks' reports: Flash-Lite as shipped before wrote a kanban board with no delete buttons and its third column cut off at the window's edge; a card added during the run was gone after a later edit (the app's state was not kept) once each for DeepSeek, GLM 5.3 Flash and GPT-5.4 Mini; GPT-5.4 Mini wrote no Pause button once on each tier, and once a delete button that raised an error (Skyspell's repair step was fixing it when the run ended).

## Defaults chosen

- **Google: Gemini 3.5 Flash-Lite with thinking off.** It is the only Google model here that put every first version on screen in under ten seconds (median 6.2 s) and it passed every check in both runs. Thinking at `medium` for first versions, as before, was slower (two of eight over ten seconds, one at 17 s) and its kanban board was broken in one run. No Gemini model that is better than Flash-Lite on these checks met the requirement: Gemini 4 Hydrogen passed as many checks but took 10 s or more on 5 of 12 first versions, and Gemini 3.8 Flash took 21 to 45 s. A request asked again, a second repair and a request with a picture go to Gemini 4 Hydrogen on this preset, where a wait is expected (not measured here for that role; it read the test picture correctly).
- **OpenAI: GPT-5.4 Mini on the priority tier.** No OpenAI model met the requirement every time. GPT-5.4 Mini on the priority tier came closest (median 8.3 s, six of eight under ten seconds). GPT-6 Luna on the priority tier passed more checks (31 of 32) at a tenth of the cost, with a median of 9.5 s and half its first versions over ten seconds; it is a one-line change (`"build": { "provider": "openai", "model": "gpt-6-luna" }` plus `"code_tiers": { "builder": { "extra": { "service_tier": "priority" }, "usd_per_mtok_in": 0.2, "usd_per_mtok_out": 1.0 } }`). The small changes, the router, app names and typed replies use GPT-6 Luna on the standard tier.
- **OpenRouter: DeepSeek V4.1 Flash 1214, unchanged.** Every first version in about 2 s (worst 4.2 s), edits under a second at the median, 46 of 48 checks. GLM 5.3 Flash was as fast and passed as many checks at a quarter of the cost; its apps were plainer to look at. Claude Haiku 5.5 was slower (median 6.7 s). Repairs, pictures and requests asked again stay on Claude Sonnet 5.5.

OpenRouter is the recommended setup for building: its first versions were three to four times faster than the Google and OpenAI defaults (median 2.0 s against 6.2 s and 8.3 s), and it passed 46 of 48 checks.

## Every role on every preset

Each text role was called once with the project's keys on each preset (December 25, 2026): the typed conductor (a whole typed turn: a tool call, its result and the answer, then a question), the router, app names, and a request with a picture.

| Role | Google | OpenAI | OpenRouter |
| --- | --- | --- | --- |
| Typed replies (tool calls) | Flash-Lite: worked | GPT-6 Luna: worked | DeepSeek V4.1 Flash: worked |
| Router | Flash-Lite: worked | GPT-6 Luna: worked | DeepSeek V4.1 Flash: worked |
| App names | Flash-Lite: worked | GPT-6 Luna: worked | DeepSeek V4.1 Flash: worked |
| A picture | Gemini 4 Hydrogen: worked | GPT-5.4 Mini: worked | Claude Sonnet 5.5: worked |
| Video of a demonstration | Gemini 3.8 Flash on Google (as before; not called here) | Gemini 3.8 Flash on Google with a Google key; else none, and the pictures go to the picture model | Gemini 3.8 Flash on Google with a Google key, else through OpenRouter (not called here) |

A server of your own (`custom`) gets one model for every role and no video model of its own: with a Google key the video goes to Google, else the pictures go to that model. A model there that does not read pictures answers a request with a picture with one sentence that names it and says to set `code_tiers.vision`.

## Limits of this test

- Two or three runs per model, four small apps, one day. The medians are indicative. OpenRouter's choice of provider changes with load, and so do the times.
- The machine was shared with other work. During part of the first run of Gemini 3.8 Flash and Gemini 4 Hydrogen, the project's unit tests ran alongside; their own times do not depend on this machine, but compile and paint do.
- The checks say an app works, not that it looks good. The screenshots were looked at, but no one scored them.
- OpenAI's priority price for GPT-5.4 Mini is an assumption, not read from OpenAI's page: it is counted at twice the standard price, the ratio GPT-6 Luna has, in this note, in the tool's price table and in the hourly estimates. OpenAI's own page is the authority.
- Spent on this experiment, probes and role calls included: about $2.34 (Google $1.22, OpenAI $0.80, OpenRouter $0.32), estimated from list prices and OpenRouter's reported charges.
