# Four kinds of app, one bake-off (December 2026)

Skyspell builds and changes a working app while you talk to it. It started with React; this asks whether another way of writing the app makes it faster, more reliable or better at keeping what is on screen. Four targets ran in the same sandboxed frame against the same scenarios with the same edit models: React (the baseline), Alpine (an HTML document whose behavior lives in attributes, changed by small patches), Hotwire (Turbo Stream actions and Stimulus controllers, no server) and Preact (htm templates and Signals, no compile step).

## The result

| Target | First token | First change on screen | On screen, median | On screen, p90 | On screen, worst | Output tokens per edit (median) | Checks passed | State kept | Edits failed | Cost per edit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| React | 231 ms | 378 ms | 463 ms | 1.2 s | 2.8 s | 114 | 136/144 | 14/18 | 2/99 | $0.0025 |
| Alpine | 224 ms | 335 ms | 412 ms | 1.1 s | 3.3 s | 39 | 143/144 | 18/18 | 0/99 | $0.0026 |
| Hotwire | 237 ms | 331 ms | 494 ms | 1.3 s | 3.0 s | 34 | 144/144 | 18/18 | 2/99 | $0.0029 |
| Preact | 235 ms | 372 ms | 470 ms | 1.1 s | 2.5 s | 120 | 139/144 | 17/18 | 1/99 | $0.0024 |

Three runs of 11 scenarios on each target, 99 edits per target. Times run from the moment the request reaches the server. "First change on screen" is the first partial result the page painted. "State kept" counts checks that play the app (marks on a board, tasks in a list, a count), make an edit, and look for what was played. Repairs: one each for React, Hotwire and Preact, none for Alpine. Whole-document fallbacks: two for React, one for Alpine. Costs are the model host's own figures.

What sets them apart is the kind of edit:

| Kind of edit | React | Alpine | Hotwire | Preact |
| --- | --- | --- | --- | --- |
| Look or wording (instant tier, 45 each): tokens, on screen | 80, 361 ms | 25, 331 ms | 31, 357 ms | 80, 356 ms |
| Behavior added to a running app (builder, 36 each): tokens, on screen | 180, 536 ms | 70, 428 ms | 108, 576 ms | 180, 503 ms |
| Build from blank (12 each): first change, on screen | 1.2 s, 1.3 s | 0.9 s, 1.3 s | 0.4 s, 1.4 s | 1.1 s, 1.1 s |

And how time grows with the document (a restyle, another restyle and a banner added at the top, nine edits per size):

| Target | ~50 lines | ~300 lines | ~1,000 lines | Of which the page's part (applied to on screen), 50 / 1,000 lines |
| --- | --- | --- | --- | --- |
| React | 408 ms | 459 ms | 555 ms | 72 / 141 ms |
| Alpine | 349 ms | 394 ms | 490 ms | 68 / 68 ms |
| Hotwire | 479 ms | 565 ms | 528 ms | 85 / 80 ms |
| Preact | 441 ms | 464 ms | 585 ms | 76 / 180 ms |

Every edit on the large pages applied, on every target. Time grows by about 100 to 150 ms from 50 to 1,000 lines on all four, almost all of it the edit model reading a longer document. The page's own part stays flat for the patch targets (only the patch travels and is applied) and doubles for the code targets (the whole module is compiled and run again).

## How it was measured

- **Edit models:** as configured, both tiers, routed by the word rule: instant Qwen3.8 27B, builder DeepSeek V4.1 Flash (1017), through OpenRouter with reasoning off and the fastest provider first. The same models, router and pipeline for every target.
- **Scenarios** (`tools/bakeoff.mjs` lists them), each scored by checks on the rendered page, the same checks for every target: tic-tac-toe from blank (turns, a taken cell, a restyle mid-game, a win); a to-do list from blank (add, tick off, count, restyle, then filters while tasks are live); a counter from blank, then a countdown timer added while the count is live; a sign-up form with validation; eight restyles in a row; a behavior edit and a look edit on a game in progress; a behavior edit on a to-do list with tasks in it; three edits and three undos; and the shop page at three sizes with a basket count live throughout.
- **Runs:** three of each scenario on each target, 132 runs one at a time, targets interleaved within each round so a slow minute at a model host falls on all of them alike. One headless Firefox, server and browser on the same machine.
- **Repair and hang** cannot be provoked from a model on cue. They are tested with stubbed replies on every target (a load or compile error repaired, a runtime error repaired, one the repair cannot fix put back, an endless loop at start and one on a click stopped, an edit that does not apply followed by the whole document): all pass on all four, in Firefox and Chromium.

## Prompt tuning (one round each, after a pilot)

A one-run pilot showed what each target tripped on; each got one change aimed at it, then the measured runs used the result.

- **React:** one line saying that adding hooks to a component resets what the user entered, so a feature's state belongs in a new component. The builder took the hint sometimes (a `NewGameButton` component) and not others (filters added as a hook in the component holding the tasks).
- **Preact:** one line asking for new hooks after the existing ones, which the frame now keeps (Preact stores hooks by position, so appending is safe); and a check in the page step that every `html` template closes what it opens, so a half-applied edit is not rendered. The pilot's state losses came from exactly that: a partial result with an unclosed `<div>` broke the render and the boundary threw the tree away.
- **Alpine:** one line on escaping double quotes inside JSON, and a parser repair for the commonest slip (markup with unescaped quotes in `"html"`); in the pilot two edits fell back to a whole document over it. The frame's state carry was also fixed: it now copies a component's values before re-initializing it.
- **Hotwire:** none needed; it passed every check in the pilot.
- **For all four:** the checks now pause briefly between typing and clicking, as a person does. Without it Preact (which renders on the next microtask) failed checks that React passed only because it renders synchronously on input.

## Each target

**React (baseline).** The most familiar code, and the approved file drops straight into a React project. It lost state four times in 18: a behavior edit that adds a hook to the component holding the user's tasks or count makes Fast Refresh remount it, and the tasks are gone (`todo`, filters added: "Nothing here yet"). Its search-and-replace edits repeat the line they change, so a recolor is about 80 tokens where the patch targets spend 25 to 31. Two filter edits did not match the file and fell back to a whole file; one failed to compile twice and was put back.

**Alpine.** The fastest at every kind of edit and the only target with no failed edit. A recolor is one line (`{"op":"css","sel":".cell","set":"background: #2563eb; color: #fff"}`, 27 tokens); "add a New game button" on a game in progress is one insert of a button whose `@click` resets the board (105 tokens, on screen in 0.34 s, the game still on the board). State survived every edit, including ones that rewrote a component's `x-data`: the frame carries each field's live value across by name. Its weak points: a whole component's state and methods sit in one attribute, which gets long as the app grows; Alpine's scoping can bite (its one failed check: the model gave the new filter buttons their own `x-data="{ filter: 'all' }"`, which hid the list's field of the same name, so the buttons changed nothing); and builds from blank were sometimes a whole document (on screen at the end, about 1.3 s) rather than a stream of patches.

**Hotwire.** Every check passed, every time, and nothing it held was lost: the page is the state, and patches that do not touch an element leave what a controller wrote in it. Its builds stream: the model often sent the CSS, then the markup, then the controller as separate actions, so the first piece of a new app showed in about 0.4 s against 1.1 to 1.2 s for the code targets, which show a whole file at the end. Its costs: a controller is replaced whole, so changing one method resends the class (450 tokens for "add a New game button", against Alpine's 105), and twice the builder declined "make it look nicer" because the card already had a shadow. Without a server Hotwire's main strength, HTML rendered from server state, is not in play; a replace or undo that rewrites an element resets what a controller wrote into it.

**Preact.** React's model without the compile step, about as fast, slightly lighter to run. With the hook and template fixes it kept state 17 times in 18; the one miss was a build that failed its own repair (an unclosed template literal), so the counter it should have kept never existed. Another run's countdown never moved: the model's effect set the same number every 100 ms, Preact (like React) skips a render when state does not change, and the effect never ran again; replaying the recorded reply shows the same. It shares React's verbosity per edit. The no-compile promise is partly true: the page still rewrites import lines, tags elements for pointing and guards loops, all line for line.

## Recommendation

- **Default: Alpine.** It answers fastest at every kind of edit, it kept state through every edit including behavior changes to a running app (the moment that impresses: the game stays on the board while it gains a button), it spends a third of the tokens, and Approve gives one HTML file that runs anywhere. The margin over React is about 50 ms at the median for a look change and 100 ms for a behavior change, small next to the voice model's own turn, so the case rests on state kept and edit size more than on speed.
- **Keep Hotwire in the menu** for the streaming build: watching an app assemble from its first piece in 0.4 s is the most striking part of any run. A second round could combine that with Alpine: let the Alpine model build from blank as a series of patches (stylesheet, then markup, then behavior) instead of a whole document.
- **Keep React** for "move this into a real codebase": its approved file is the most portable. Preact adds little over React here.
- **No two-target combination yet** (attribute patches for the instant tier, component code for the builder): the builder is already under 0.65 s at the median on every target, so a hand-off between two document formats would add a translation step to buy a tenth of a second.

The default stays React.

## Limits

- Three runs per scenario per target, one evening (December 15, 2026, UTC), one network path. The medians are indicative; the gaps between targets at the median (tens of milliseconds) are within what OpenRouter's provider choice moves from minute to minute. The worst cases (2.5 to 3.3 s) are model-host slow starts and builds from blank, not the targets.
- Server and browser on one machine: times do not include the network between a phone and the server, or a phone's slower rendering.
- One browser engine (Firefox) for the measured runs; Chromium ran the stubbed scenarios only.
- Small apps. The largest document is a 1,000-line page of static cards; a large app with much logic in one Alpine `x-data` or one Stimulus controller would make those edits longer.
- Hotwire without a server is not how Hotwire is normally used; the comparison is of its client-side edit vocabulary.
- A spoken session was not run: these numbers start when the request reaches the pipeline. The voice model's own turn comes before them.
- The scenario checks were written for this test; a target that builds a correct app the checks do not recognize (a "Completed" tab where the check looks for "Done") would score a miss. The transcript behind each of the 14 failed checks was read: all but one are the model's doing (state reset by a new hook, filters that did not compile, a nested Alpine scope, a stalled countdown, a failed build); one, a Preact to-do count that dropped by two on a single tick, is not explained by the transcript.
- One change was made after the measured runs: Alpine may now replace its whole stylesheet with a stylesheet (one build in the runs tried that, was refused and fell back to a whole document, the 3.3 s worst case). It is covered by the unit tests, not by a measured run.

## Datastar

Not built. Datastar's element and signal patches arrive as server-sent events over `fetch`, and the frame then had no network by design (`connect-src 'none'`, opened to https since); feeding them in from inside the frame means calling its internals, which change between releases (it was at 1.0 beta when checked). Its model, signals and `data-*` attributes patched by element id, is close to Alpine's, so a fifth target would mostly re-measure the Alpine result with another syntax. If Skyspell moves to a server that holds the app, Datastar (or Hotwire with its server) becomes worth trying.

## Not done in this phase

- **Instant first, builder follows** (the instant tier shows a quick result while the builder works, then the builder's replaces it): not built. The measured builder already puts its first change on screen in 0.38 to 0.42 s at the median, against 0.27 to 0.31 s for the instant tier, so a preview would buy about a tenth of a second at twice the model calls for every builder edit. Where it would pay is a build from blank on a code target (React and Preact show nothing for 1.1 to 1.2 s); there, asking the builder for a stream of patches (as Hotwire's builds already do) is the cheaper fix.
- **The immediate acknowledgment** is built: when a request reaches the pipeline a line runs along the top of the app and the pointed parts pulse until the change is on screen.


## A fifth kind: Plain HTML (December 17, 2026)

Plain HTML is one HTML document with no framework: styles, markup and one script. State lives in a store of about 50 lines written for it (`public/plain-store.js`). `const state = store({ count: 0 }, render)` returns an ordinary object, and `render()` runs after any change to it. In the frame, each new version runs its script again, and the store hands it the live values of the fields it already had. A field whose starting value the edit changed takes the new value, as in the other kinds.

We chose this over a library (Reef, VanJS, petite-vue) for three reasons:

- It is the smallest thing that keeps state across a re-run of the whole document.
- It needs nothing vendored.
- The model writes ordinary HTML and JavaScript.

One run of the 11 scenarios on all five kinds, with the configured models (DeepSeek V4.1 Flash on both tiers), the network rule and lookups in the prompts, in Firefox. It cost $0.35.

| Target | First token | First change on screen | Model done | On screen, median | On screen, p90 | On screen, worst | Output tokens per edit (median) | Checks passed | State kept | Edits failed | Repairs | Whole-document fallbacks | Cost per edit |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| react | 231 ms | 388 ms | 388 ms | 451 ms | 1.2 s | 2.3 s | 117 | 40/48 | 3/6 | 1/33 | 0 | 0 | $0.0020 |
| alpine | 223 ms | 331 ms | 326 ms | 388 ms | 1.0 s | 1.3 s | 60 | 48/48 | 6/6 | 0/33 | 0 | 0 | $0.0022 |
| hotwire | 231 ms | 313 ms | 354 ms | 447 ms | 1.4 s | 2.1 s | 39 | 48/48 | 6/6 | 0/33 | 0 | 0 | $0.0023 |
| preact | 240 ms | 360 ms | 411 ms | 490 ms | 1.1 s | 1.9 s | 117 | 45/48 | 5/6 | 0/33 | 0 | 0 | $0.0019 |
| plain | 243 ms | 351 ms | 354 ms | 439 ms | 989 ms | 1.7 s | 117 | 46/48 | 6/6 | 0/33 | 0 | 0 | $0.0022 |

Plain HTML is level with the others on the measures that matter here:

- Checks: 46 of 48 passed.
- State kept: 6 of 6.
- Failed edits: none.
- Speed: on screen in 439 ms at the median.

One run is noisy. React's 40 of 48 this time is mostly one tic-tac-toe build whose board the check could not recognize as a grid. That is not an edit that failed.
