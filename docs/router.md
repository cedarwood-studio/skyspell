# The router: how well it decides, and what it costs in time

Measured on December 17, 2026 with `tools/router-eval.mjs` and the labeled cases in `tools/router-cases.json`.

## The cases

75 cases against four starting apps (blank, tic-tac-toe, a task list, a bike-station list), each given to the router as it would be in a session: the request or the user's words, the app's outline and size, the work in progress and the recently landed changes.

- 46 build requests: 25 ordinary direct builds of every size (a reset button, a whole snake game, a quiz, a map of Paris with one marker, a kanban board), 4 trivial look changes, 14 that need the background team (Tetris with levels and high scores, a bike-station map from a public API, a weather forecast, chess with all rules, a platformer, live train departures, a multiplayer game), and 3 with work running that the new request replaces or does not.
- 29 change-of-mind cases: "stop" and "stop everything" with one or several pieces of work running, "never mind the map" with two jobs (only one is about the map), "forget that" after the change landed, "forget the color change" when it is not the newest change, corrections of running work ("no, make it blue instead", "never mind the timer, keep the rest"), "never mind" with nothing running, and talk not meant for the editor.
- The first 59 were scored before the prompt was settled; the 16 marked `holdout` were written afterwards and never used to change it.

The cases were written by the author of the prompt. They test the criteria as written; they are not an independent sample of what people will say.

## Results

DeepSeek V4.1 Flash 1214 (the configured router model), two runs of all 75 cases:

| build: expected \ answered | direct | quick | hand off |
| --- | --- | --- | --- |
| direct | 52 | 0 | 0 |
| quick | 0 | 8 | 0 |
| hand off | 2 | 0 | 30 |

| change of mind: expected \ answered | cancel | undo | amend | none |
| --- | --- | --- | --- | --- |
| cancel | 26 | 0 | 0 | 0 |
| undo | 0 | 10 | 0 | 0 |
| amend | 0 | 0 | 12 | 0 |
| none | 1 | 0 | 0 | 9 |

- Wrong both runs: "a markdown editor with live preview, syntax highlighting and export to PDF" went direct (labeled hand off; it is a borderline case, as a direct build with two CDN libraries can do much of it).
- Wrong once: "stop" with nothing running answered CANCEL all, which stops nothing.
- No ordinary build was handed off; every cancel named the right work, including "never mind the map" with two jobs running.
- Holdout cases: all right in both runs.

Time to the router's verdict (from the call to its first complete line): median 230 ms, 90th percentile 320 to 550 ms, whole answer the same for direct and change-of-mind answers (they are one line). A hand off takes longer (its brief), which does not matter: the user is told it will take a while.

Candidates compared on the first 59 cases, one run:

| model | build right | change of mind right | median time to verdict |
| --- | --- | --- | --- |
| deepseek/deepseek-v4.1-flash-1214 | 36/36 | 23/23 | 235 ms |
| anthropic/claude-haiku-5.5 | 35/36 | 19/23 | 560 ms |
| google/gemini-3.5-flash-lite | not run: it requires reasoning on OpenRouter, which the router's settings turn off | | |

Haiku refused to undo on a bare "forget that", undid an older change it was told it could not, and canceled where an amend was wanted; it also wrote prose after its lines.

## December 23, 2026: one public data service is direct

In testing, a question about the weather at a game, asked over a page about that game, was handed off by the router, and the background team took 29 seconds for one public forecast. The criterion was too wide: "live data from a real public API" covered every forecast, rate table and public list. Now one keyless public data service that the app reads itself (a forecast, exchange rates, public holidays, earthquakes, a public list or feed) is DIRECT, because the builder writes the fetch in the same edit. HAND_OFF stays for data that needs a key or a sign-in, several data services wired together so that they interact, several libraries wired together, and a large rewrite.

Ten cases were added (a fifth starting app, an event page, and a blank one), six DIRECT and four HAND_OFF, all marked `holdout`; four older cases that asked for one keyless source (the bike stations, the seven-day forecast, the USGS earthquakes, the bitcoin price) were relabeled DIRECT. Two runs on DeepSeek V4.1 Flash 1214, build requests only:

| run | build requests right |
| --- | --- |
| old prompt, the 46 older build cases with their old labels | 89/92 |
| old prompt, all 56 build cases with the new labels | 89/112 (the 20 single-source requests went to hand off) |
| new prompt, all 56 build cases with the new labels | 110/112 |

- Left wrong, both runs: the markdown editor with two CDN libraries went direct (labeled hand off; borderline, as before).
- The new cases: add the weather forecast for this event to the page; a table of today's euro, pound and yen rates; the next public holidays in Canada; a chart of last week's high temperatures in Denver; the ten newest issues of a public GitHub repository; sunrise and sunset for the event day (all DIRECT); my Google Calendar events; my Shopify orders with an API key; a weather, currency, flights and hotels planner wired together; sign-in, RSVP and a database (all HAND_OFF).
- Change-of-mind cases, whole set: 58/58 right after (56/58 before; the prompt change does not touch them, the difference is run to run).
- Cost: $0.0565, $0.0491 and $0.0745 for the three runs, $0.18 in all.

## Time added to a direct build

The builder starts at the same moment as the router (speculatively); the router only stops it on a hand off. Five real builds on tic-tac-toe, twice each, through the real page:

| | first token | first edit on screen | final version on screen |
| --- | --- | --- | --- |
| router on | median 242 / 221 ms | 370 / 337 ms | 921 / 610 ms |
| router off | median 210 / 275 ms | 349 / 405 ms | 645 / 619 ms |

The differences are within run-to-run noise: the router adds no measurable time to a direct build. Without the speculative start it would add its own median of about 230 ms.

## The voice models

Both voice vendors were given typed requests in a real session (`tools/voice-text.mjs`): "make the title bigger" and "make the buttons rounder" went to `quick_edit` directly, "add a leaderboard" to `build`, and "stop", "no, forget about that", "never mind the leaderboard" and "cancel that" to `change_of_mind` with the words verbatim. "No, make it blue instead" went to `change_of_mind` on Gemini Live and, with nothing running per its last result, to a new `build` on GPT Live. Gemini Live repeated some change-of-mind calls up to seven times in a second; the hub now answers repeats of the same words within the duplicate window with the first one's result.
