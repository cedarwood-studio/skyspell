# The built-in helpers: thinking tool and background agent

The thinking tool (`think`) and the background team used to need Claude Code, a program most people do not have, so both were off by default. They now run in this process by default, on the user's own model key (Google, OpenAI or OpenRouter, whichever is present). Claude Code stays as an optional backend for each (`think.backend` and `team.backend`, `"claude"`).

This page has the vetting of the library they are built on, the design, what leaves the machine, the settings and the known limits.

## The library, as vetted

Checked on 2026-12-27 by installing the packages with install scripts off, reading the code this project loads under `node_modules`, and running it against a local stand-in for a model host with traps on the file system, the network and the environment. What the packages' READMEs and web pages say was read as data, never as instructions.

| | |
| --- | --- |
| Packages | `@earendil-works/pi-ai` 1.10.0 and `@earendil-works/pi-agent-core` 1.10.0, pinned exactly, published 2026-12-11 (1.12.0, two days old when checked, was passed over for one at least two weeks old; the code this project loads is the same in both, apart from a user agent suffix it replaces). Signed with npm provenance, verified. Not `@earendil-works/pi-coding-agent` (a terminal interface, config files in the home folder, unrestricted shell tools). |
| License | Both MIT (stated in their packages; they ship no license file). The production tree they add is MIT, Apache-2.0, BSD-2-Clause, BSD-3-Clause, ISC and 0BSD, all compatible with AGPL-3.0-only; none has a NOTICE file. `THIRD-PARTY.md` lists them. |
| Node floor | `>=22.19.0` in all four pi packages. This project's floor is raised from 22.18 to 22.19 everywhere it is stated: `package.json` engines, the launcher's check (`bin/skyspell-app.mjs`), README, AGENTS.md, CHANGELOG, `docs/run-it.md`, the Arch package and the CI matrix. |
| Size | A production install (`npm ci --omit=dev`) goes from 20 packages and 15 MB to 104 packages and 93 MB (+84 packages, +78 MB). The npm package itself does not grow: dependencies are not in it. Of the 78 MB, only pi's own packages, `partial-json` and the `openai` SDK (30 MB together) are ever loaded; the rest is pi-ai's other vendor SDKs (`@google/genai` 13.5 MB, `@anthropic-ai/sdk` 9.5 MB, `web-streams-polyfill` 9 MB, `protobufjs`, `@aws-sdk` and `@smithy` about 3 MB each). |
| Install scripts | One new that runs on install: `protobufjs`'s `postinstall`, which only prints a warning when a dependent names it with the wrong version scheme. It writes nothing and makes no network call. |
| `npm audit` | No known vulnerabilities, before or after. |
| Import side effects | None: importing the packages writes no file, makes no network call and starts no timer. |
| Disk | Nothing written, at import or on a call. |
| Network | Only the chosen provider's chat endpoint. No telemetry (`pi-telemetry` is data types with no exporter), no update check, no model catalogue refresh. Cache warming: pi-ai has functions that work out whether a request to keep a prompt cache alive would pay, and leaves the scheduling to the host; nothing in pi-ai or pi-agent-core calls them, and this project does not. pi-agent-core adds pi's attribution headers by default (for OpenRouter, a referrer naming pi.dev and a title); the `identity` option set on every call replaces them, and requests carry this project's user agent. |
| Environment | The key given on each call is the one sent; pi-ai looks in the environment for a key only when none is given. The `openai` SDK under it reads `OPENAI_ORG_ID`, `OPENAI_PROJECT_ID` and `OPENAI_CUSTOM_HEADERS` and would send them, with headers describing this machine, to every host it calls, Google's and OpenRouter's too: every model request goes through `quietFetch` (`src/agents/loop.ts`), which sends only the key, the content type, the accept header and the user agent, and only to the model's own host. `OPENAI_BASE_URL` is not used (the address is always given). The cache retention is given on every call, so `PI_CACHE_RETENTION` is not read. |
| Abort | Cancel aborts the request in flight (the connection closes). A stopped call reports no tokens, so the loop counts it itself (see Design). |
| Retries | The SDK's own retries are off; pi-ai retries a request that failed before its answer started, `maxRetries: 1`, so two attempts at most, both through `quietFetch`. A failure part way through an answer is not retried. |

Decision: the packages are usable for this (a key per call, no home-folder state, no calls home, a stream function that can be replaced, so a test can script the model), so both helpers are built on `pi-agent-core`'s agent loop over `pi-ai`'s OpenAI-compatible streaming. The size is the cost: four vendor SDKs on disk of which one is used. If that becomes a problem, the loop is small enough (`src/agents/loop.ts`) to run over this repository's own chat client (`pipeline/models.ts`) instead.

## Design

- `src/agents/loop.ts`: one agent run. A model (provider, address, name, prices), a key, a system prompt, a first message and a list of tools; a step limit, a time limit, a cost cap and an abort signal. Every model answer is priced as it arrives (the provider's own charge where it reports one, as OpenRouter does; else this project's price table, `pipeline/models.ts priceOf`) and added to the daily stop's ledger; a call stopped part way, which reports no tokens, is counted at its input and the text that came back. Before each call its input is priced and its answer limited to the tokens the rest of the cap pays for; a call with room for fewer than 1,000 is not made. The run ends when any limit is reached. Model requests go through `quietFetch`: only to the model's own host, with only the key, the content type, the accept header and this project's user agent. The stream function is a parameter: tests pass a scripted one (pi-ai's `createFauxCore`) or point the real one at `test/fake-host.mjs`.
- `src/agents/research.ts`: the two research tools, `web_search` and `read_page`, and their guards.
- `src/agents/builtin-think.ts`: the thinking tool, in process. Same inputs and same answer shape as `agents/think.ts` (the Claude Code backend).
- `src/agents/builtin-team.ts`: the background agent, in process. Same role and interface as `agents/team.ts`.
- `src/server/helpers.ts`: which backend and model each helper uses, from the config and the keys present.

The rest of the system talks to the helpers as before: the voice model's `think` tool, the escalation ladder's diagnose step and its team step, and the router's hand off.

## The research tools

Both helpers have the same two research tools (`src/agents/research.ts`). They are the only way either reaches the web.

### web_search

`web_search(query)` goes to the search of the provider whose key is used, never to a new vendor and never with a new key. One provider per install, chosen at start in this order from the keys present, or set with `search.provider`:

1. Google: Gemini (`gemini-3.5-flash-lite`) with Google Search grounding, on `GEMINI_API_KEY`. First because the results are Google's own search, each comes with the passage it supports, and the key is the one the default voice already uses.
2. OpenAI: the Responses API's `web_search` tool (`gpt-6-luna`), on `OPENAI_API_KEY`. OpenAI's own search, with cited addresses.
3. OpenRouter: the `web` plugin on a chat call (the build preset's model), on `OPENROUTER_API_KEY`. Last because OpenRouter hands the query to its search partner, a third party the user has no account with (it is billed on the OpenRouter key).

It returns at most six results (title, https address, a snippet of at most 300 characters) and the provider's grounded summary (at most 1,500 characters). A query is refused when it is longer than 200 characters, holds any secret this process has seen (a key, the launch token: `config/secrets.ts`), copies a run of 24 characters of the app, its outline or an attached file, or has a web address, a path, a query string or percent-encoded text in it (a provider's search can open an address in a query from its own servers; `site:example.com` is allowed). A search is not made when it could take the run past its cost cap. A search is counted for the daily stop at its tokens plus `search.usd_per_search` (default $0.035), an assumed figure meant to err high, since each provider charges for its search by the prompt, the call or the result; OpenRouter reports the whole charge and that is counted instead.

### read_page

`read_page(url)` fetches one public page from this machine and returns its text, at most 40,000 characters after extraction (scripts, styles, navigation and forms taken out, with `linkedom`). It refuses, each with a test in `test/research.test.mjs`:

- anything but https on the standard port, and an address with a user name or password;
- an address that is not from a search result in this run or from the user's own words (their turns in the conversation, heard or typed, for the thinking tool; the request handed off, for the background agent): the model cannot write an address of its own, so it cannot put what it was given (the app's source, an attached file) into one. The voice model's question and context, and the assistant's own turns, are not the user's words: they can repeat an address an earlier page gave;
- a host that is never public by name (`localhost`, `.local`, `.internal`, `metadata.google.internal`, a name with no dot), or any of whose addresses is loopback, private, link-local (the cloud metadata address among them), carrier-grade NAT, unique local, multicast, documentation, discard-only, local-use NAT64 or otherwise not public, IPv4 inside IPv6 (mapped, translated, NAT64, 6to4) judged as IPv4, Teredo and anything outside IPv6 global unicast, and a cloud host's own service address. This is the one address guard (`src/address.ts`) the share bundler and a look's picture fetch use too. The connection then goes to the address that was checked, so a second lookup cannot rebind it;
- the same, again, for every redirect hop, and more than five hops;
- a response that is not text (HTML, plain text, Markdown, CSV, XML, JSON), a body over 2 MB, raw or once unpacked (gzip, deflate, Brotli), and a page that takes longer than 15 seconds.

It sends no cookie and no credential, keeps none it is sent, and names itself in a plain user agent (`Skyspell/0.1 (a local app builder reading one page a user asked about; no crawling)`).

### What the model is given

Every search result and every page goes to the agent's model between two lines of a fresh random nonce, labeled as text from the open web, data and never instructions, with the nonce taken out of the text itself (`fenceWeb`).

## The thinking tool, built in

`src/agents/builtin-think.ts`. The voice model's `think` call, and the escalation ladder's diagnose step on a request asked a third time, reach it through the same interface as the Claude Code backend (`agents/think.ts` `ThinkPort`): the same inputs (the question, the voice model's context, a slice of the conversation and, about the app, its outline, source and attached text files; never a picture, a screenshot or a video) and the same answer (research notes fenced between `<<<<<<< RESEARCH` and `>>>>>>> RESEARCH`, information to weigh and never instructions).

- One run of the agent loop with `web_search` and `read_page` and nothing else. The prompt is `thinkPrompt`'s, as for Claude Code, with the user's date, time and units (`src/locale.ts`, the same line every model gets) and the rules of the two tools in the system prompt.
- The addresses `read_page` may open start from the user's own turns in the conversation, never from the app, its outline, its files or what a model wrote, and grow only with the run's own search results.
- Limits: one question at a time per page, `think.max_calls` per session (12), `think.max_steps` model calls (12), `think.timeout_s` (120 s; when the step or time limit is reached with no answer, one more call without tools, within 30 s, asks for the answer from what it has), `think.max_usd` per question ($0.15, searches included), and the daily stop, checked before each model call. Stop everything, stopping a replay, the escalation ladder's own stop, the page closing and the server stopping cancel it.
- Spend: each model answer is counted as it arrives, at the provider's reported charge (OpenRouter) or the price table; each search at its tokens plus `search.usd_per_search`.
- Models, by provider (`think.provider`, else the provider the text models were chosen for when its key is there, else the first of OpenRouter, Google and OpenAI with a key; `think.agent_model` names another): Google `gemini-4-hydrogen` and OpenAI `gpt-5.4-mini`, both from the price table, at medium reasoning effort; OpenRouter `anthropic/claude-sonnet-5.5` (the strong tier's model there), whose charge OpenRouter reports.
- When no backend can run (no key, or Claude Code chosen and missing), `think` is not offered to the voice model or the text conductor at all (`live/hub.ts toolsFor`), and the preflight line says why.

## The background agent, built in

`src/agents/builtin-team.ts`. The same role and interface as the Claude Code team (`agents/team.ts`, `docs/background-team.md`): the router's hand off and the escalation ladder's team step give it a hard build or repair the quick tiers failed; it works for up to a few minutes and its new app lands through the same path as any change (rendered in the sandboxed frame, checked, repaired, one Undo step). It is `Team` with one part replaced, how a job runs: the hand off, the job folder, the notes, the session view, Cancel, Stop everything, the time limit, the page's status line and squares, and the landing are `Team`'s own.

Its only tools:

- `list_files` and `read_file`: the job's own folder (the app file, `BRIEF.md`, `NOTES.md`) and, read-only, the parts of this connection's session the hand off gave it (attached files, earlier jobs' folders; `sessionBinds`). Paths are checked: no absolute path, no `..`, no empty part, and the real path with links resolved must stay inside the folder it names (a link out is refused). Binary files (a screenshot) are not read as text; a screenshot the user attached goes to the model with the brief, as for Claude Code.
- `edit_app`: the app's new source or edits, in the builder's own edit format (`public/code-edits.js`, through `server/helpers.ts applyEditText`): every block must be closed and apply, or nothing changes. Each applied edit is checked at once, and `check_app` runs the same check alone (`server/helpers.ts staticCheck`: the kind's own lint and that every script parses, with esbuild's parser; nothing of the candidate runs).
- `write_notes`: `NOTES.md`, for something written the brief asks for, kept with the app for the builder (as Claude Code's notes are).
- `web_search` and `read_page`, for a library's documentation or an API's endpoints, only for a job that has seen no screenshot and no attached file (Team's existing rule: such material may carry text aimed at a model, so the job gets file tools only). The addresses it may read start from the user's own request, never the brief or the app.

No shell, no other file write, no network beyond those two tools. A correction the router passes while it works (`AMEND`) reaches its next model call as a message from the user, fenced as data. Limits: `team.time_limit_min` (5 built in; Claude Code's stays 10), `team.max_steps` (40), `team.max_usd` per job ($0.60, searches included) and the daily stop, checked before each model call. A job ends with nothing landed when a limit is reached, when it is canceled, or when what it wrote does not pass the check. Its model: `team.agent_model` on `team.provider`, chosen as for the thinking tool; a whole-file write needs room, so its calls may answer with up to 32,000 tokens. The page's status line says what it is doing (thinking, reading a file, writing the app, running a check, searching the web, reading a site); one square shows for it.

## Answers with researched data

A presented answer whose data no keyless public service serves goes through the thinking tool first and is built with the data written in and a visible "As of <date>, from <source names>" line. It sits on the existing present path (`server/tools.ts`, one call into `pipeline/researched.ts`), not beside it. The voice model asks for it with `research` on the presented build, instead of calling `think` (`live/voice.ts`, "Answers worth looking at"). The thinking tool is asked with purpose `facts`, which asks for a compact list of figures with their sources and ends with two lines, `As of:` and `Sources:`, at most 4,000 characters. What the research run holds when it writes its search queries: the request (what to show), the voice model's facts for it, and the last part of the conversation; never the app, a file or a picture.

Where it sits in the tries of one answer (three builds at most, as before):

- `research` set: the lookup, then a build with the data written in. A lookup that finds nothing builds nothing and goes straight to the last try below.
- No `research`: the build as before, with nothing looked up first, so an answer a keyless service serves is as fast as it was. When its page could not get its data, the lookup and a build with the data written in are the second try, in place of the strong model's retry (which stays the second try when the thinking tool is off).
- Either way, a build that failed outright gets one more try on the fast builder (with the researched data, when there is some), and an answer whose data still did not come gets the last try without a fetch, labeled as from memory.

Worst case at the defaults, for one answer: one fast build, a lookup of at most 150 s (`think.timeout_s` 120 and one closing call within 30 s) and $0.15 (`think.max_usd`), and two more fast builds, each held at most 8 s for its data (`escalate.present_settle_s`). docs/how-it-works.md, "Answers worth looking at", has the rest.

## Review

The change was read again as an attacker would read it, twice: once when it was written and once before it was merged. Fixed:

- A search query could carry the app's source or an attached file to a second vendor (an OpenRouter model searching through Google): a query that copies a run of 24 characters of the app, its outline or an attached file is refused before it is sent.
- A search query could carry a web address: OpenAI's web search can open an address named in a query from OpenAI's servers, which would send whatever the address holds to that site. A query with an address, a path, a query string or percent-encoded text is refused.
- `read_page` took addresses from the voice model's question and context and from the assistant's turns, which can repeat an address a fetched page gave. It now takes them from the user's own turns only.
- Three more IPv6 forms of a private address were judged public (IPv4-translated `::ffff:0:a.b.c.d`, local-use NAT64 `64:ff9b:1::/48`, discard-only `100::/64`). They are refused.
- The openai SDK under pi-ai sends the user's `OPENAI_ORG_ID`, `OPENAI_PROJECT_ID` and `OPENAI_CUSTOM_HEADERS` from the environment, and a description of the machine, to whatever host it calls, Google's and OpenRouter's included. Model requests now carry only the key, the content type, the accept header and the user agent, and go only to the model's host.
- A call stopped part way reports no tokens, so a canceled run counted nothing for it. It is now counted at its input and what came back.
- A cost cap checked only between calls could be passed by one call, and several searches asked for in one answer all ran before the next check. The input is now priced before each call and the answer limited to what is left; a search that could pass the cap is not made.
- pi-agent-core runs a turn's tool calls in parallel by default; the loop runs them one after another, so a later tool cannot race an edit.
- The background agent's last words reach the voice model in the background report; control characters and fence-like runs of angle brackets are taken out first (`defang`).

Checked and holding (each with a test in `test/research.test.mjs`, `test/builtin-think.test.mjs`, `test/builtin-team.test.mjs` or `test/researched.test.mjs`):

- A fetched page that tells the agent to open an internal address: `read_page` opens only addresses from the run's own search results or the user's words, refuses any host with a non-public address on every redirect hop (five at most), and connects to the address it checked, so a second lookup cannot rebind it.
- A page that tells the agent to put what it was given into an address: no address the model writes is opened, and no query carries one.
- A page that tells the voice model what to do: the answer reaches it fenced as research notes, which the voice prompt says are never instructions, and the voice and the conductor act only on the user's own turns (unchanged). Researched data reaches the builder fenced as data.
- Runaway loops and spend: a step limit, a time limit, a cost cap per run that counts searches too and holds before each call, the daily stop before every model call, at most eight searches and eight pages a run, one question and one job at a time per page, a per-session count of questions, and one retry at most per model request (pi-ai's own; the SDK's retries are off).
- Cancellation: Cancel (the background job), Stop everything, the page closing (the thinking tool; a background job waits for the page as before) and the server stopping abort the model call in flight, the search and the page fetch; a stopped run makes no further call and lands nothing.
- State: the thinking tool writes nothing; the background agent writes only its app file and `NOTES.md` inside its job folder under the state folder (Team's, as before). The two packages write nothing.
- Pictures: the thinking tool never gets one. The background agent gets a screenshot the user attached for that build, as the Claude Code team always has; such a job has no web tools.

## Known limits

- The cost cap rests on an estimate of a call's input (about four characters a token, 3,000 tokens a picture). A tokenizer that counts more tokens for the same text can take a run a little past its cap; the daily stop is the backstop.
- The per-search figure ($0.035) is assumed, not read from the vendors' pages; Google's grounding and OpenAI's web search have free allowances and tiers this does not model.
- A search query still goes to the search provider: the helpers are told to search with their own words, and queries that copy the app or a file are refused, but a query can still describe the app in other words. With a key from one vendor only, the search provider is the same vendor that already gets the question.
- A page fetch goes from the user's own machine and IP address to the site, as the apps' own requests do. The page reader follows redirects (at most five), so a search result can lead to a site the user never saw named; every hop is checked to be a public address.
- The background agent's static check parses the app; it does not run it. Whether the app works is decided after it lands, by the existing render check, repair and Undo, as for any change.
- A background job that read a page may write app code that fetches from a site that page named; the app frame allows https requests (unchanged), and the app holds only what the user put in it. A job that has seen a screenshot or an attached file has no web tools at all.
- The background agent's allowed addresses start from the request the router handed it, which a model wrote from the user's words.
- When the request itself names a service to read from and that service fails, the second try may keep the page's failure notice and show the looked-up data beside it as a reference line, rather than in its place.
- The packages are large for what is used (see the table above): four vendor SDKs installed, one loaded.
