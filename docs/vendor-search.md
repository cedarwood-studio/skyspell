# The vendors' own search, an experiment (December 23, 2026)

Off by default; nothing about the defaults changes. Two switches add each vendor's own search beside our function tools, for a plain factual question that needs no app and no research, in place of `think` (a Claude session, 10 to 45 s in testing):

- `voices.google.search: true` adds `{ googleSearch: {} }` to the Gemini Live setup.
- `voices.openai.responses.web_search: true` adds `{ type: "web_search" }` to the GPT Live backend's tools.

With either on, a short instruction is added ("Quick facts": use your own search for a plain fact, answer at once; think is for real research; when the screen shows an answer, the screen is the answer). `think` stays the tool for real research either way.

## Measured

Typed questions through each vendor's real session (`tools/voice-text.mjs`; the tools answer with canned results), one run each, so indicative only.

| | Gemini Live (`gemini-4-live`) | GPT Live (backend `gpt-6-luna`) |
| --- | --- | --- |
| Beside our function tools in one session | yes: the session started and used both (3 grounded answers, 3 search queries, 3 sources reported) | yes: the session started; the backend ran its web search in 2 of 3 questions |
| End of question to first spoken word | weather in a city 1.1 s, a currency rate 1.2 s, tomorrow's sunrise 1.1 s | the voice is not exercised by typed words: first answer text 1.1 s (weather), 2.4 s (rate), none within 12 s (sunrise) |
| Cost of the three answers | about $0.004 for the session, plus the vendor's search charge: $14 per 1,000 requests after 5,000 free a month for Gemini 3 and newer, Live models included (price page, read December 23) | about $0.004 for the session and backend tokens, plus a "tool call cost" the guide does not give a figure for |
| What the vendor's terms say of the query | the prompt, context and results are used to produce the grounded answer; stored 30 days (debugging, under the Data Processing Addendum on paid quota; unpaid use may be reviewed and used to improve products); the results must be shown with their Search Suggestions, only to the user who asked, not cached, reused or trained on | the guide does not say how the query reaches a search provider or how long it is kept (a separate data guide covers zero data retention); it advises keeping public web search apart from private lookups, for prompt injection |
| The screen can be made to win | by instruction only ("the screen is the answer: look first"); not enforced, and not tested with an answer on screen | the same |

Two cautions from the runs: Gemini's grounded sunrise for the same question was 7:18 in one run and 6:48 in another (the first is the right order for Denver in late December), so a grounded answer is not a checked one; and the Google terms require showing Search Suggestions with grounded results, which a voice-only answer cannot do (a question to settle before this is switched on by default).

## What it would take, and what it does not replace

Seconds instead of tens of seconds for a plain fact, at a per-request search charge and the query going to the search provider. It replaces `think` only for facts; research stays on `think`. It does not touch answers worth looking at: those are `build` with `present`, which reads its figures from the page.
