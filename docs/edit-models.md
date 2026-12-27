# Edit models for code mode, December 2026

The default models of each provider preset (Google, OpenAI, OpenRouter) and how they were picked: `docs/provider-presets.md`. This note is the history of the OpenRouter tiers.

Code mode has two tiers. The **instant** tier makes look and wording changes to an app that exists ("make the cells blue", "rename the title"); first token and time on screen are what matter. The **builder** tier writes behavior and structure ("make a tic-tac-toe game", "make that playable"); it has to write working application code, fast. This note records how the defaults were picked.

## Shortlist

- **Speed:** OpenRouter's model list (`/api/v1/models`, 469 models) and each model's endpoints (`/api/v1/models/<id>/endpoints`), which give each provider's throughput and latency percentiles over the last 30 minutes. Pulled 2026-12-14 23:03 UTC, for text models released in the last 300 days and priced under $15 per million output tokens (254 models). Ranked by the best provider's median throughput, kept those with a median latency under about 0.8 s.
- **Capability:** Artificial Analysis' Intelligence Index (leaderboard page, read 2026-12-14; its coding index was not readable in text form). Several fast models are not listed there, so the index only ordered the ones it covers; the scenarios below are the real test.
- **Left out on purpose:** frontier models (GPT 6.x Sol, Kimi K3.1 Pro, GLM 5.4), the opposite of what a tier for speed needs.
- **Configured already:** Gemini 3.5 Flash-Lite (the removed page mode's model) and Gemini 3.8 Flash, both on Google's own endpoint.

Each candidate ran with reasoning off where the host allows it (`reasoning: {enabled: false}`); GLM 5.3 Flash, Inkling 2 Small and MiniMax M3.1 Flash require reasoning, so they ran at the lowest effort. OpenRouter routed each request to the fastest provider (`provider.sort`).

## Method

`tools/model-bench.mjs` puts the candidate in its tier, plays the tier's scenarios twice each in headless Firefox through the real server and page, and records the stages of every edit. Builder scenarios: `tic-tac-toe` (build a board from nothing, make it playable, recolor it mid-game, win; 6 checks) and `todo` (build a to-do app, add ticking off and a count, restyle; 3 checks). Instant scenario: `instant-set` (five look and wording edits on a built board; 6 checks). Checks run against the rendered app, so they score the result, not the code. "On screen" is from the call reaching the server to the frame reporting its first paint, measured on the server; "first edit" is when the first edit block was applied. Costs are what OpenRouter reported per call, or tokens at list price for Google.

## Builder tier

| Model | First token | First edit | On screen, median | On screen, worst | Edits clean | Checks | Cost per edit |
| --- | --- | --- | --- | --- | --- | --- | --- |
| DeepSeek V4.1 Flash (1017) | 290 ms | 558 ms | 876 ms | 2.1 s | 12/12 | 18/18 | $0.0026 |
| Qwen3.8 27B | 235 ms | 669 ms | 821 ms | 1.6 s | 10/12 (1 whole-file fallback) | 18/18 | $0.0032 |
| GLM 5.3 Flash | 371 ms | 723 ms | 1.19 s | 3.4 s | 12/12 | 18/18 | $0.0010 |
| DeepSeek V4.1 Flash (1214, the latest by name) | 545 ms | 1.26 s | 1.87 s | 4.9 s | 10/12 (2 repairs) | 16/18 | $0.0011 |
| MiniMax M3.1 Flash | 594 ms | 1.75 s | 2.12 s | 4.5 s | 12/12 | 13/18 | $0.0009 |
| Inkling 2 Small | 485 ms | 1.65 s | 1.77 s | 4.2 s | 4/12 (8 fallbacks) | 0/18 | $0.0048 |
| Gemini 3.8 Flash (Google, effort low) | 1.56 s | 4.83 s | 13.8 s | 42 s | 12/12 (3 fallbacks) | 10/18 | $0.0137 |

**Pick: DeepSeek V4.1 Flash (1017).** Every edit applied cleanly and every check passed, under a second to screen at the median. Qwen3.8 27B is as good and a little faster at the median but had one edit that did not apply; GLM 5.3 Flash is the cheapest of the three that passed everything. The newest DeepSeek Flash (1214) was slower here and missed "make the cells blue" twice (it chose a very light blue).

## Instant tier

| Model | First token | First edit | On screen, median | On screen, worst | Edits clean | Checks | Cost per edit |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Qwen3.8 27B | 217 ms | 263 ms | 318 ms | 1.1 s | 10/10 | 12/12 | $0.0011 |
| Inkling 2 Mini | 306 ms | 481 ms | 544 ms | 816 ms | 10/10 | 12/12 | $0.0001 |
| DeepSeek V4.1 Flash (1214) | 346 ms | 505 ms | 568 ms | 2.2 s | 10/10 | 12/12 | under $0.0001 |
| DeepSeek V4.1 Flash (1017) | 428 ms | 568 ms | 625 ms | 1.1 s | 10/10 | 12/12 | $0.0006 |
| Nemotron 3.5 Lightning | 319 ms | 565 ms | 628 ms | 904 ms | 10/10 | 12/12 | under $0.0001 |
| Gemini 3.5 Flash-Lite (Google; the configured model) | 518 ms | 819 ms | 883 ms | 2.5 s | 10/10 | 10/12 | $0.0009 |

**Pick: Qwen3.8 27B**, served from fast inference hardware: about a third of a second to screen at the median, every check passed. It is materially faster than the configured Gemini 3.5 Flash-Lite, which also missed "make the cells blue" both times. Inkling 2 Mini is the cheap alternative at about half a second.

## Limits of this test

- Two runs per scenario per model, three scenarios, one afternoon: the medians are indicative, not stable rankings. OpenRouter's provider choice changes with load, and so do the times.
- The scenarios are small apps. A larger file makes every call slower and makes whole-file fallbacks expensive.
- The hosts behind OpenRouter were not checked for their terms; only the project's own sample apps were sent.
- Total spent on this experiment: about $0.24 on OpenRouter and $0.17 on Google (most of it Gemini 3.8 Flash).

## Re-measured, December 17, 2026

On ten small look and wording requests (two runs each, React board, through the real page), Qwen3.8 27B was no longer the faster tier: a median of 354 ms to first token and 666 ms to screen, against 249 ms and 539 ms for DeepSeek V4.1 Flash (1017). It also wrote three malformed answers out of twenty. The instant tier now uses DeepSeek V4.1 Flash too, with the quick-edit rule (small edits only): 213 ms to first token and 384 ms to screen, 20 of 20. Details are in `docs/feedback-loop.md`.


## Switch to DeepSeek V4.1 Flash (1214), December 17, 2026

Both code tiers now use `deepseek/deepseek-v4.1-flash-1214` ($0.034 per million tokens in, $0.46 out, OpenRouter's listing); the repair tier is unchanged. It was measured in the same way as before, with nothing in the prompts or the edit formats changed for it.

Ten small look and wording requests (`quick_edit`, React board, each undone before the next, two runs, through the real page):

| Instant model | First token | First change | On screen | Worst | Passed |
| --- | --- | --- | --- | --- | --- |
| 1017 (before) | 213 ms | 331 ms | 384 ms | 1.2 s | 20 of 20 |
| 1214 | 240 ms | 356 ms | 411 ms | 6.6 s | 20 of 20 |

Three of the twenty requests waited 3.1 to 6.5 s for the first token. The others were as fast as 1017.

One bake-off run of the 11 scenarios on all five kinds ($0.44 in all):

| Kind | 1017: on screen, checks, state kept | 1214: on screen, checks, state kept |
| --- | --- | --- |
| React | 451 ms, 40/48, 3/6 | 492 ms, 44/48, 4/6 |
| Alpine | 388 ms, 48/48, 6/6 | 435 ms, 48/48, 6/6 |
| Hotwire | 447 ms, 48/48, 6/6 | 465 ms, 48/48, 6/6 |
| Preact | 490 ms, 45/48, 5/6 | 571 ms, 47/48, 5/6 |
| Plain HTML | 439 ms, 46/48, 6/6 | 489 ms, 48/48, 6/6 |

With 1214, no edit failed, nothing fell back to a whole document and one edit needed a repair; no answer was malformed. Edits reached the screen about 40 ms later at the median, and cost about 20% more per edit ($0.0024 to $0.0031) because of the higher output price.

## A strong tier for first versions and requests asked again, December 21, 2026

First versions from the fast builder cost more time in fixes than their speed saved. A new app's first version now goes to `code_tiers.strong` (by default the repair tier's model, Claude Sonnet 5.5 on OpenRouter at low reasoning effort), and so does a request the user makes again; changes to an app that exists stay on the fast tiers. How the ladder works: `docs/how-it-works.md`, "Escalation".

One keyed check through the real page in Firefox: "make a tic-tac-toe game: two people take turns on this screen, X first, it says whose turn it is, shows the winner or a draw, and has a reset button" on a blank React app, by the strong tier: first token 0.9 s, on screen at 6.6 s, all three play checks passed, $0.015 (1,787 tokens in, 1,178 out). Through the stand-in page (no browser), the same request cost $0.040 on the strong tier and $0.008 on the fast builder, each with a second try after the check; an escalated edit ("make the winning three squares light up gold", asked again) cost $0.011 against $0.0016 for the first, fast try. One run each: indicative only.

First versions at medium reasoning effort (`escalate.first_render_effort`), measured the same way, two runs each, on December 21, 2026:

| Effort | First token | On screen | Cost | Reasoning tokens billed | Play checks |
| --- | --- | --- | --- | --- | --- |
| low (the tier's own) | 1.27 s, 0.89 s | 6.9 s, 6.8 s | $0.0153, $0.0151 | 0, 0 | 3 of 3, both runs |
| medium | 0.60 s, 0.70 s | 6.5 s, 6.6 s | $0.0156, $0.0153 | 0, 0 | 3 of 3, both runs |

The host billed no reasoning tokens at either effort, so on this route medium changes nothing measurable today (hypothesis: the provider OpenRouter picks for throughput does not reason at these settings). It is set for first versions anyway; a model or route that does reason would take a few seconds more for it.

## A fast first version again, December 22, 2026

On December 22 the strong first version was right but too slow: a first version should be on screen in single-digit seconds. Two causes. The router read the first request (a weather forecast with live data) as a hand-off and the background team took 2 min 17 s, so a first version is now never handed off (`docs/how-it-works.md`, "The router"). And the strong tier takes 6 to 20 s for a first version, shown below.

Method: `tools/model-bench.mjs` with `first-strong` and `first-builder` candidates, each set through the setting that picks it (`escalate.first_render` with `first_render_effort` or `first_render_builder_effort`), the router and the automatic retry off, three first requests on a blank React app through the real page in headless Firefox, two runs each: a tic-tac-toe game ("let's scratch everything and make a tic-tac-toe game"; checks: nine cells, X then O on clicks), a 10-day weather forecast for a chosen city next to a packing list that changes with the selected days (live data from Open-Meteo; checks: ten temperatures appear, a city field and packing words exist, a click changes the packing list) and the sign-up form with validation of `scenarios/form.json` (2 checks). Scenarios: `tools/bench-scenarios/`. "On screen" is from the call reaching the server to the frame's first paint. Cost is what OpenRouter reported. OpenRouter's rankings page lists usage only, not quality or speed, and showed no clearly better fast model for front-end code (the top places are the DeepSeek V4.1 Flash versions already in use, then Claude Opus 5.5, GLM 5.3 Flash, GPT-6 Luna); GPT-6 Luna at low effort was tried as the one other candidate, as the cheapest well-ranked model from another maker.

On screen, seconds, run 1 and run 2 (first token in brackets); checks passed of all (14 per candidate); cost of the six runs; reasoning tokens billed in the six runs:

| Candidate | Tic-tac-toe | Weather, live data | Sign-up form | Worst | Checks | Cost | Reasoning billed |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Builder (DeepSeek V4.1 Flash 1214), reasoning off | 1.3 (0.4), 1.1 (0.3) | 4.1 (0.3), 2.9 (0.4) | 1.3 (0.4), 1.3 (0.2) | 4.1 | 14 of 14 | $0.036 | 0 |
| Builder, low | 1.8 (0.6), 1.6 (0.4) | 10.3 (7.2), 22.9 (15.9) | 1.7 (0.3), 1.6 (0.4) | 22.9 | 14 of 14 | $0.087 | 16,100 |
| Builder, medium | 1.7 (0.6), 2.2 (0.5) | 9.3 (5.2), 12.3 (8.3) | 1.5 (0.3), 1.4 (0.2) | 12.3 | 14 of 14 | $0.109 | 13,300 |
| Builder, high | 1.9 (0.6), 5.1 (2.6) | 17.2 (12.7), 14.1 (10.3) | 2.2 (0.6), 1.7 (0.5) | 17.2 | 12 of 14 | $0.136 | 23,800 |
| Strong (Claude Sonnet 5.5), medium (the setting before) | 10.2 (2.7), 8.2 (0.6) | 18.9 (0.5), 19.7 (1.2) | 6.7 (0.7), 6.5 (0.6) | 19.7 | 14 of 14 | $0.151 | 0 |
| GPT-6 Luna, low | 14.2 (2.9), 13.8 (2.9) | 26.7 (3.0), 29.0 (2.4) | 8.9 (2.4), 8.6 (2.4) | 29.0 | 11 of 14 | $0.009 | 500 |

Reading it:

- Only the builder with reasoning off had a worst time on screen under 10 s on all three (4.1 s). It was the default from December 22: `escalate.first_render` `builder` and `escalate.first_render_builder_effort` `off`; see the December 23 line below. Flipping `first_render` back to `strong` (and `first_render_effort`) restores the strong first version, 6 to 20 s.
- Reasoning on this host is billed and slow: any effort added 5 to 19 s to the live-data app, because the model reasons through the API's fields before its first token, and bought no check the off setting missed. (On the strong tier the host billed no reasoning tokens at low or medium, as measured on December 21.) High failed two checks: one run's weather app, whose packing list did not change with the selected days, and one tic-tac-toe run that wrote no findable board.
- Luna's two tic-tac-toe misses: one run drew "×" and "○" glyphs where the check reads X and O letters (a strict check, kept as it was), the other had no findable board; its weather miss was a packing list that did not change. It is cheapest per run and slowest.
- These checks say the app works, not that it is good looking.
- Two runs each, one day, hosts that vary by run (the provider that served a run changed between runs, from 0.2 s to 0.6 s to first token on the same prompt): indicative only. The checks are the repo's and were not weakened; the weather check types a city and presses the forecast button when the app waits for one, which is how a person would use it. The first version of that check did not type a city, failed the builder's weather apps for it, and was corrected before the runs in the table (that aborted run cost $0.04).
- The second ask of the same thing still goes to the strong tier (the ladder counts a builder first version as the first approach), so a fast first version the user dislikes gets a strong second try.

**December 23, 2026.** First versions now use `escalate.first_render_builder_effort` `medium` (still on the builder tier). Expect from the December 22 runs of medium (two runs each, indicative): the live-data weather app on screen at 9.3 s and 12.3 s (first token 5.2 s and 8.3 s), small apps (tic-tac-toe, form) 1.4 to 2.2 s, all 14 checks passed, about $0.11 for the six runs against $0.036 with reasoning off. The weather app misses the single-digit-seconds target on one of two runs. `off` restores the December 22 default.

## How long a change can still be restarted, December 23, 2026

A change in progress that has applied nothing yet is stopped and started again with requests that arrive meanwhile (`docs/how-it-works.md`, "Requests that arrive while a change runs"). How long that window is open, from `first_edit_ms` against time on screen, on the builder (DeepSeek V4.1 Flash 1214; two runs of `tic-tac-toe` and `todo`, whose three or four later edits per run are the edits above and whose first versions ran at reasoning off through the real page in Firefox, $0.04, plus the first versions of December 22):

| Kind of change | Window open (first edit applied at) | Time on screen | Share of the wait inside the window |
| --- | --- | --- | --- |
| First version, small app, reasoning off | 1.0 to 1.2 s | 1.1 to 1.3 s | 91 to 99% |
| First version, live-data app, reasoning off | 2.8 and 4.0 s | 2.9 and 4.1 s | 96 to 97% |
| First version, live-data app, medium reasoning | 9.2 and 12.2 s | 9.3 and 12.3 s | 98 to 99% |
| Later edit, one short answer (8 of 10) | 0.4 to 0.9 s (median 0.6 s) | 0.5 to 1.0 s | 67 to 93% |
| Later edit, several blocks (2 of 10) | 0.4 and 0.5 s | 1.6 and 2.0 s | 23 to 26% |

The builder writes a change as one answer and the first edit counts as applied only when its first complete edit block (or the whole file) has arrived, so for almost every change the window stays open for nearly the whole build: a request spoken within a second or two of the last one catches it open. It is kept, with limits: a whole-file write applies nothing until it is complete, so a window open for 91 to 99% of the wait would let newcomers stop a nearly finished build again and again. A restart is therefore allowed once per round, within 1 s of the build's start and while under 1,500 characters of its answer have come (`escalate.restart_window_ms`, `restart_max_chars`), which is most of a small edit (0.4 to 0.9 s) and the first second of a first version; later requests wait for the next round. The aborted call is billed by the host, so an estimate of it is charged to the daily stop and the ledger. A restart costs the time already spent on the stopped attempt (the window is under 1 s for a later edit and 1 to 4 s for a first version on reasoning off) and a few tenths of a cent of tokens, against building the same app twice and waiting for both; a request that comes after the first edit waits for the next round instead. Two runs each on this day's hosts: indicative only. The strong tier's window was 0.9 to 1.1 s on the sign-up form (edit blocks, progressive) and the whole 8 to 20 s on whole-file first versions. Not measured: how often requests actually arrive inside the window in real sessions (no real voice session was run).

## An answer shown next to a spoken one, December 23, 2026

A question whose answer is public data, such as the weather, is now spoken and shown at once (`docs/how-it-works.md`, "Answers worth looking at"). The shown part is a small app on the fast builder with reasoning off (`escalate.present_effort`, apart from the first version's setting). Measured with `tools/model-bench.mjs` (`present-builder`), through the real page in Firefox, one run each, DeepSeek V4.1 Flash 1214, the request naming a public keyless service and the app reading it live in the page:

| Answer | First token | First paint | Cost | Data on screen (check, 12 s allowed) |
| --- | --- | --- | --- | --- |
| Weather for a city (Open-Meteo, 7 days) | 0.49 s | 1.7 s | $0.0040 | passed |
| Currency conversion table (Frankfurter) | 0.38 s | 1.5 s | $0.0027 | passed |
| Next five public holidays (Nager.Date) | 0.21 s | 0.7 s | $0.0019 | passed |

Two earlier runs failed, and say what the failure paths are for. The first currency run named `api.frankfurter.app`, which redirects to another host without the headers a browser needs: the app came up showing "Exchange rates could not be loaded." (cause reproduced with `curl`: a 301 to `api.frankfurter.dev`). The first holidays run asked for the whole year 2026, of which only Christmas Day was left. The currency page is exactly what the answer rule takes back (the outline says the data could not load): the version before returns and the spoken answer stands. The three runs above are the corrected requests; these were five short keyed runs in all, $0.014.

The gap between the first spoken word and the first paint, by race order. The first paint is 0.7 to 1.7 s after the request. The first spoken word, when it comes from `think`, is 10 to 45 s after (measured on December 22: 10, 14, 16, 21, 24 and 45 s), so the app is on screen 8 to 44 s before the voice has the answer (app first, the usual order); when the voice answers from what it already knows or from the app's outline in the build result, it speaks at about the same moment as the paint (together, within 2 s); a voice that is faster than the paint (it knows the answer and starts at once) is ahead by at most the 0.7 to 1.7 s the build takes. Stand-in tests (`test/present.test.mjs`) show that neither waits for the other. Not measured: a real voice session, or the time from paint to the data appearing (the page's own fetch, not timed apart from the check passing within 12 s).
