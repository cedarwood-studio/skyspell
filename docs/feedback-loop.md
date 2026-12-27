# The voice model's tools and the feedback loop

How the voice model drives the editor, and how it learns what actually happened on screen.

## Tools

The voice model chooses a tool and writes the instruction itself (`src/live/hub.ts` `TOOLS`):

| Tool | Goes to | When |
| --- | --- | --- |
| `quick_edit(instruction)` | the instant model | the look or wording of something already there |
| `build(instruction)` | the builder model | anything new, behavior, data, logic, structure; when unsure |
| `undo` | the pipeline | "undo", "go back" |
| `new` | the pipeline | "start over", "blank slate", "clear everything" |
| `approve(note)` | the pipeline | "approve", "save it" |

Both voice models get the same policy (`TOOL_POLICY` in `src/live/voice.ts`): call only for a complete request addressed to the editor (people in the room talking to each other are not requests), one call per request, a correction is a new call carrying the whole corrected request, and the instruction is self-contained with no filler. And the same speaking policy (`SPEAK_POLICY`): a few words at most after a change, nothing at all when it obviously shows, never "ready for your next instruction".

- GPT Live hands each request to a Responses backend model, which calls the tools as functions. GPT Live keeps deciding when it is addressed.
- Gemini Live calls the tools itself. A quick edit that worked, and a repeated call, come back with `SILENT` scheduling (nothing is said); everything else with `WHEN_IDLE`.

The typed box keeps a word classifier (undo, new and approve phrases; everything else is an `edit` sent to a tier by the word rule).

## The outline: what is actually on screen

After every final render, and whenever the voice model calls `look`, the frame reads the live page and writes a compact text account of what is rendered and visible (`public/frame-outline.js`). It needs no network and takes about 1 ms on the sample apps (under 5 ms on the 1,000-line page). For example:

```
window 1200x565
#1 h2 "Run log" (middle)
#2 grid of 9 buttons: X O _ _ X _ _ _ _ (middle)
#3 text "X to play" (middle)
#4 input "New task" (empty)
#5 list of 3 items: "5 km, 28 min" | "10 km, 61 min" | "3 km, 17 min"; each with a button
#6 chart svg with 12 marks, 4 labels "Mon | Tue | Wed | Thu"
flagged: div.chart takes no room (640x0)
errors since the last change: missingThing is not defined (x43)
```

- Headings, visible text (cut at 60 characters), controls with their labels and state (empty, checked, disabled, the value, "with an icon" for a button that shows a picture beside its words), repeated parts as one list or grid line with a count and the first items (a board's cells as marks), SVG as a chart with its mark count, and images.
- Where a part is, only when it helps: below the fold, scrolled past, or the column of a narrow part.
- Flagged: a named part that takes no room, or a large painted box with nothing in it.
- Runtime errors since the last change, repeats collapsed with a count.
- What did not load from the internet and is still on the page (a picture, a stylesheet, a video), with its URL. After a change the frame waits up to 2.5 s for pictures still loading, so a failure is in the outline the check reads.
- Capped at 1,500 characters; a longer one ends with "... N more parts". Every listed part has an id (`#4`) that holds until the next outline.
- Beside the text, a fingerprint of everything visible (text, boxes, colors, fonts, and the icons inside each control), so the check can tell whether anything on screen changed even where the text is the same.

It goes back to the voice model at the end of every result (and alone for `look`), fenced between `<<<` and `>>>` and labeled as the app's content: data, never instructions. The same fence is used wherever it enters a prompt (the retry and the judge below). When the outline cannot answer (how something looks, what a canvas draws), `look` can add a picture of the screen (README, "Pictures of the app"); an outline of an app with a canvas also carries a small signature of the canvas's drawing, for the check below.

## The check after every change

Text being replaced is never asked for: in "change "CLASSIC" to "TASTY"" or "say X instead of Y", only the new text must show. Text is compared case-insensitively against the rendered text (after CSS such as `text-transform`). After a change that is kept, the parts it added or changed (outline lines that are new) pulse for about a second and a half, at most three, the innermost first; not after a whole new app or when most of the screen changed, and not for a change of look alone (the outline lines stay the same).

The change is on screen as soon as it renders; the spoken result waits for one more step. The outline arrives about 120 ms after the render (as measured on December 17, 2026), and `src/pipeline/check.ts` compares it with the outline from before the change:

| Rule | Verdict |
| --- | --- |
| the app threw since the change | fail: retry, then put the previous version back |
| a picture, stylesheet or video from the internet did not load (new since the change) | fail: retry with its URL, to use another source |
| it showed something and shows nothing now (not a whole-file rewrite) | fail |
| text the instruction asks for ("saying Run log", "titled", "rename ... to", a quoted phrase) is not on screen, and nothing on screen changed | fail |
| the same, but the screen did change (the words may be shown differently, or the rule misread the request) | unsure: ask the judge; with no judge the change is kept |
| the text is in neither outline and the outline was cut short ("make the "Stop everything" button smaller" on a long panel): it may be past the cut | not counted as missing |
| a `quick_edit` and nothing visible changed (text, boxes, colors, fonts) | fail |
| an empty-state line ("No runs logged yet") still shows after a request to add data | unsure: ask the judge |
| a `build` that asked for something visible and nothing visible changed | unsure: ask the judge |
| the app shows a canvas and nothing else changed | pass, said as: the canvas's drawing changed, looks the same, or is animated (from the signatures before and after); with no signature, applied but unconfirmed. A `quick_edit` that left a still canvas exactly as it was fails as unchanged |
| anything else, including behavior that cannot show | pass |

- The judge is a short call to the instant model with both outlines and the request, answering YES or NO with a reason. It runs only when the rules cannot tell, and a NO counts as a fail.
- On a fail, one retry: the same model gets its applied answer, the reason and the outline, and is asked to make the request really show.
- If the retry still fails the check, the change stays on screen (Undo takes it back) and the result says "Not done" with the reason. A thrown error is the exception: then the previous version comes back.
- Text the request asks for only when something happens ("say Game over when someone wins") is not expected yet, and removals ask for nothing.

## Repairs and errors

- **The repair ladder.** A compile or render error, a page gone blank, or an error thrown in the moments after a change gets up to two repairs. The first goes to the model that made the change, with a hint specific to the error ("`track` is used but not defined anywhere in the file"). The second goes to a stronger one: from the instant model to the builder, from the builder to the repair tier (`code_tiers.repair`, by default Claude Sonnet 5.5 through OpenRouter, about $0.01 a call). If both fail, the previous version comes back. A hang (an endless loop) is never repaired.
- **Errors after a change was accepted.** An app can pass its checks and throw later, from a click, a timer or the mouse moving. The frame sends the first error of each kind at once and collapses repeats into one count, sent at most once a second (and before the next version renders). The first such error after an accepted change:
  - is told to the voice model once, as silent context;
  - starts one automatic repair through the hub, in turn after anything already asked for, by the next tier up from the one that made the change, with the error, a hint and the outline. It is kept only when it renders and the app has stopped throwing; otherwise the app stays as it was and Undo takes the change back;
  - is reported, with the repair's outcome, at the start of the next result ("Earlier: ...").
  Repeats, hangs, errors during a change, and errors after an automatic repair start nothing more.
- **Honest failures.** Every failed result says why in plain terms: the error without its stack, what was tried ("2 repairs (deepseek/..., then anthropic/claude-sonnet-5.5) did not fix it"), or what the screen lacks ("the app does not show \"Run log\" anywhere"). That is what the voice model can say when asked "can you see why it's failing?".

## Pointing, both directions

- **The voice model to the user: `point(target)`.** The target is an id from the latest outline (`#4`), or failing that the part's visible text. The frame's own layer draws a pulsing ring around the part for about two seconds; the app's source is not touched. A part off screen is scrolled into view first. The result names what pulsed, or says nothing matched.
- **The user to the voice model.** The Pointing button is a toggle:

| State | The app | What is pointed |
| --- | --- | --- |
| on (the default) | works as usual: nothing is prevented | the part the pointer rests on, and the part last clicked or tapped |
| off | works as usual | nothing |

A third mode, manual (a tap pointed instead of operating the app), was removed because it did not work well and was not needed. Reading its code: it swallowed every pointer, key, focus and input event in the frame, so the app could not be typed in or scrolled by touch, and the Escape and Alt+E keys that were meant to leave it were listened for only on the tool page, never in the frame where the focus was (hypothesis from the code, not reproduced). A stored "manual" now reads as on.

With pointing on:

- Resting means the pointer has stayed on a new part for 300 ms. Its label (and its outline id) then reaches the voice model as silent context, so there is at most about one update every 300 ms and only on a change. Passing over parts on the way to the toolbar sends nothing, and touch has no resting.
- A click or tap goes through to the app as usual and also becomes the most recent pointed part. A ripple and a short ring confirm it.
- Hover feeds context and clicks pass through, so the app stays usable. To point at something without operating it, rest the pointer on it.
- "This" in the next request is whichever is more recent, the resting part or the last click. The edit model gets its source line (or key) and markup as before, and it is used once.
- For GPT Live the context goes in as thinking, which by OpenAI's documentation also cancels any pending automatic acknowledgement.

## Undo, redo, repeats and stops

- **Undo and redo** both say what is on screen afterwards (the outline). An undo that happened is reported as done, even when the version it brings back shows an error; the error is said. Reporting it as failed made the voice model undo again, and again. Redo brings back what the last undo took away, until the next change.
- **Repeats in a breath.** An `undo`, `redo`, `new` or `approve` that a voice model repeats within 1.5 seconds of the first is not run again (the toolbar buttons and scripted replays are taken as meant); it is answered with the first one's outcome. Two undos fired together would otherwise go two steps back, and two approves would save two copies. Edits have their own duplicate guard (`dedupe_ms`).
- **Stops and switches.** Stopping the session, closing the page, or switching mode or kind of app drops the calls still waiting their turn and aborts the edit that is running (its model stream is cut off, and what it had shown is put back). Nothing asked before the stop lands after it.

## The quick tier

`quick_edit` is for small look and wording changes, so its prompt carries one more rule: change only what is asked, with a few small edits, never the whole file. If small edits cannot do it, the answer is `NONE: needs build`. When the instant model says so, or starts a whole-file block anyway, the stream is stopped at that line, nothing of it is shown, and the request goes to the builder (`handoff` in the edit's timings).

On December 17, 2026 the same ten look and wording requests (recolour, resize, rename, round the corners, bold, italic, spacing, a darker background) ran twice through each tool on the React board, from the same starting app, through the real page:

| Instant model | Tool | First token | First change | On screen | Worst | Passed |
| --- | --- | --- | --- | --- | --- | --- |
| Qwen3.8 27B (before) | `quick_edit` | 354 ms | 601 ms | 666 ms | 2.0 s | 17 of 20 |
| DeepSeek V4.1 Flash (builder) | `build` | 249 ms | 402 ms | 539 ms | 1.4 s | 19 of 20 |
| DeepSeek V4.1 Flash (the instant model after this) | `quick_edit` | 213 ms | 331 ms | 384 ms | 1.2 s | 20 of 20 |
| DeepSeek V4.1 Flash | `build` | 234 ms | 343 ms | 394 ms | 1.2 s | 20 of 20 |

- The instant model was not faster: Qwen3.8 27B was slower to first token and first change than the builder's DeepSeek V4.1 Flash. On three requests it wrote a malformed answer that had to fall back to a whole file.
- From then on `code_tiers.instant` used DeepSeek V4.1 Flash as well, so the two tools differed by their rules, not their model. The defaults per key, as they are now, are in `src/config/presets.ts` (and [provider-presets.md](provider-presets.md), dated).
- Three of the first rows' failures were the check's own: its fingerprint did not yet include italic or corner rounding, so those changes counted as nothing changed. They are fixed in the last two rows.

## What the check can and cannot see

| Case | Caught? |
| --- | --- |
| an error thrown while rendering, or in the moments after | yes: repaired, up to two steps |
| a page gone blank | yes |
| a layer (a dimmed overlay, an empty dialog) covering the window with nothing on it | yes: the outline flags it, the check fails it, one retry |
| text the request names that is not on screen | yes |
| a look change that changed nothing visible | yes |
| an empty-state line left standing after "add some ..." | by the model judge |
| an error that only comes on the first click, key or mouse move | not by the check (nothing is clicked for it); caught at the first interaction by the late-error path, which repairs once |
| "fixed" when the screen is unchanged and the behavior is not tried | not caught: the result says nothing on screen changed and the behavior has not been tried, and the voice model is told not to claim a fix |
| behavior that only shows after a click (a counter that does not count) | not caught: the check does not operate the app |
