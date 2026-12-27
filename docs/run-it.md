# Run it

## The command

You need Node.js 22.19 or later on Linux or macOS. On Windows, use WSL. Get a free key from Google at <https://aistudio.google.com/apikey> (on a key without billing, Google may use what you send, your microphone audio included, to improve its products; the README says more), then, in a clone:

```sh
npm ci --omit=dev
read -rs GEMINI_API_KEY && export GEMINI_API_KEY   # paste the key and press Enter; it stays out of your shell history
npm start
```

`npx skyspell-app` does the same without a clone. The command starts the server on this computer, picks the next free port if 8793 is taken, prints the address, and opens your default browser on it. `--no-open` leaves the browser alone (on a machine with no screen it only prints the address). Through `npm start`, the options go after `--`, or npm keeps them for itself: `npm start -- --no-open`, `npm start -- --port 9000`.

```text
Skyspell is running: http://localhost:8793/?t=<one-time token> (opening your browser; if it does not open, paste this link into one)
```

The command takes these options and nothing else:

- `--port <n>`: the port to listen on. Without it, 8793 or the next free one. With it, that port or an error.
- `--no-open`: do not open the browser.
- `--config <file>`: use this config file.
- `--preflight`: print what this computer can run and which keys were found, then exit (`npm run preflight` in a clone).
- `--version` (or `-v`) and `--help` (or `-h`).

## Keys

Keys are read from the environment first, by the names you probably already have set, then from the config file. Nothing asks you for one.

| Key | Environment names, first found wins | Config file | What it turns on |
| --- | --- | --- | --- |
| Google | `SKYSPELL_GEMINI_API_KEY`, `SKYSPELL_GOOGLE_API_KEY`, `GEMINI_API_KEY`, `GOOGLE_API_KEY` | `keys.google` | Gemini Live (the voice, the default), and building on Gemini models when there is no OpenRouter key |
| OpenRouter | `SKYSPELL_OPENROUTER_API_KEY`, `OPENROUTER_API_KEY` | `keys.openrouter` | Building on the measured OpenRouter defaults (the recommended setup for building) |
| OpenAI | `SKYSPELL_OPENAI_API_KEY`, `OPENAI_API_KEY` | `keys.openai` | GPT Live (a second voice), and building on OpenAI models when there is no other key |

A setting `api_key_cmd` (a command that prints the key, written as a list: the program, then each argument, such as `["pass", "show", "openai"]`) still works and comes before both. A command written as one string is refused at start. Any one of the three keys is enough to build. Voice needs a Google or an OpenAI key; with an OpenRouter key alone, you type.

Which key serves what, when nothing in the settings says otherwise:

- **Building** (first versions, changes, the text replies when the voice is off, the router, app names, pictures): OpenRouter if its key is there, else Google, else OpenAI.
- **Voice:** Gemini Live if there is a Google key, else GPT Live if there is an OpenAI key, else none (typing only).
- **The video of "Show the problem":** Gemini 3.8 Flash on Google if there is a Google key, whatever builds; else through OpenRouter when OpenRouter builds; else none, and pictures go to the model that reads them.

| Keys you have | Voice | Building (first versions and changes) |
| --- | --- | --- |
| Google | Gemini Live | `gemini-3.5-flash-lite` on Google, thinking off |
| OpenAI | GPT Live | `gpt-5.4-mini` on OpenAI (priority tier, counted at an assumed twice the standard price); small changes and typed replies on `gpt-6-luna` |
| OpenRouter | none: type your requests | `deepseek/deepseek-v4.1-flash-1214` on OpenRouter, reasoning off except first versions (medium effort) |
| Google and OpenRouter (recommended) | Gemini Live | `deepseek/deepseek-v4.1-flash-1214` on OpenRouter, reasoning off except first versions (medium effort) |

The defaults were picked by measurement: `docs/provider-presets.md`.

### Choosing the models yourself

One setting chooses another provider, or one model for every text role:

```json
{ "build": { "provider": "google", "model": "gemini-4-hydrogen", "reasoning_effort": "low" } }
```

`provider` is `openrouter`, `google`, `openai` or `custom`. The same from the environment: `SKYSPELL_BUILD__PROVIDER=openai`, `SKYSPELL_BUILD__MODEL=gpt-6-luna`. A model named there is used for building, changes, typed replies, the router, app names and pictures; it is priced from the tool's table when it is in it, OpenRouter reports its own charges, and any other model is counted at an estimate on the high side ($5 in and $25 out per million tokens, which the start-up line and the spend line say), so the daily stop comes early rather than late. A server that sends no token counts is counted from the characters sent and received. `build` also takes `reasoning_effort` (a model's own levels, such as `none` or `low`) and `usd_per_mtok_in` and `usd_per_mtok_out` for a model the table does not price.

On OpenRouter, changes, the router, app names and typed replies are sent with reasoning turned off (`reasoning: { enabled: false }`), and a new app's first version at medium effort (`escalate.first_render_builder_effort`). A model that cannot run with reasoning off (Claude Sonnet, for example) refuses that request; Skyspell then sends it once more without the setting, says so in one line, and leaves the setting out for that model until it is started again, so such a model works for every call at the cost of one refused request.

`custom` is any server that speaks the OpenAI chat API, such as Ollama or LM Studio on your own computer. It needs no key unless you name the variable that holds one:

```json
{ "build": { "provider": "custom", "base_url": "http://localhost:11434/v1", "model": "qwen3:8b" } }
```

Add `"api_key_env": "MY_SERVER_KEY"` for a server that wants a key (the terminal warns at start when a key would go over plain `http://` to another machine, or when a Google, OpenRouter or OpenAI key would go to a host that is not that vendor's), and `"usd_per_mtok_in": 0, "usd_per_mtok_out": 0` for one that costs nothing. A custom server has no voice and no video model; set a Google or OpenAI key for the voice. With a Google key, the video of "Show the problem" goes to Google; without one, it goes as pictures to the model that reads them. A model that does not read pictures says so when you attach one; `code_tiers.vision` can point pictures at another model.

The detailed settings (`patch`, `code_tiers`, `conductor`, `escalate`) still work and win over `build`, field by field. A config that already sets `patch` or `code_tiers` and no `build` keeps the models it names.


When it starts, the terminal and the page (under More, Models) both say which keys were found and from which variable (never the value), which voice and which build model that selects, and what an hour costs on that setup. For example, with only a Google key:

```text
Found your Google key (GEMINI_API_KEY). Talk uses Gemini Live (gemini-4-live). Apps are built by gemini-3.5-flash-lite through Google. About $0.78 an hour (an estimate at the prices of 2026-12-25); it stops for the day at $1.50.
```

With more than one key, it says why each was chosen:

```text
Found your Google key (GEMINI_API_KEY) and OpenRouter key (OPENROUTER_API_KEY). Talk uses Gemini Live (gemini-4-live), because a Google key (GEMINI_API_KEY) was found. Apps are built by deepseek/deepseek-v4.1-flash-1214 through OpenRouter, because an OpenRouter key (OPENROUTER_API_KEY) was found (the recommended setup). About $0.52 an hour (an estimate at the prices of 2026-12-25); it stops for the day at $1.50.
```

With no key, both say the same short thing (the page under the request field) and no model is called:

```text
No API key found, so nothing can be built yet. Set OPENROUTER_API_KEY, GEMINI_API_KEY (a free key from https://aistudio.google.com/apikey) or OPENAI_API_KEY, then start again. For example, run read -rs GEMINI_API_KEY && export GEMINI_API_KEY, paste the key and press Enter (it stays out of your shell history), then npm start
```

(From an installed package, the example names `npx skyspell-app` instead.)

The Voice menu lists Gemini Live and GPT Live. A voice whose key is present can be picked; the other is greyed out with a hint naming the variable. Gemini is the default when there is a Google key.

## What it costs

Skyspell is free. Your model vendors bill your own key. The estimate is for an hour with the microphone on: about 60 minutes of listening, 11 of speech, 56 small changes and 4 first versions. Prices are those in the tool's price table; the start-up line gives the date they were read from the vendors' pages.

| Setup | An hour, at the prices of 2026-12-25 |
| --- | --- |
| Google key alone (Gemini Live; builds on `gemini-3.5-flash-lite`) | about $0.78 |
| Google key and OpenRouter key (Gemini Live; builds on the OpenRouter defaults) | about $0.52 |
| OpenRouter key alone (typing only) | about $0.02 |
| OpenAI key alone (GPT Live; builds on `gpt-5.4-mini`, priority tier, its price assumed at twice the standard price) | about $3.33 |
| OpenAI and OpenRouter keys (GPT Live; OpenRouter defaults) | about $3.02 |

The two GPT Live rows count its session minutes only; its Responses backend (`voices.openai.responses`) is billed by the token on top.

The spend line sits under the Talk button and is always visible: today's total and the daily stop. The stop is `daily_usd` (default $1.50); nothing more is sent to a model once it is reached, until midnight UTC. With an OpenAI key alone, that is about 27 minutes of use: GPT Live is billed by the session minute ($3 an hour on its own), and $1.50 is 27 minutes of the $3.33 hour above. To go on longer, raise it in the config (`"daily_usd": 5`) or with `SKYSPELL_DAILY_USD=5`. Google lists its main Flash text model at $0.75 in and $3.75 out per million tokens until 2026-12-31, and $1.50 and $7.50 from 2027-01-01. The price table carries both and uses the one for the day. Prices change; check the vendor's page.

## Laptop only, for the microphone

A browser gives a page the microphone only on this computer's own address (`localhost`) or on https. The command serves `http://localhost:<port>/`, so Talk works on the computer that runs it. From a phone or another computer on your network the page loads over plain http, the browser withholds the microphone, and you can only type. Reaching it from a phone needs https, and so a proxy; see the identity mode below and `docs/operating.md`.

## On a shared computer

Each launch makes a new random token. The address the command prints and opens carries it once: the first request with it is answered with a session cookie (`HttpOnly`, `SameSite=Strict`) and a redirect to the plain address, and the token is spent. Every page, every request and the WebSocket need that cookie (the health answer below is the one exception). Someone else on the same computer who finds the port gets a refusal, and so does the same address opened again. Stopping the program and starting it again forgets every session. Until the browser has opened the link, it is on the browser's command line, where other accounts can see it in the process list; whoever opens it first gets the session (if that was not you, the page says the link was used, and starting again makes a new one). For that reason this is still meant for a computer you don't share. The host check (which stops DNS rebinding) and the origin check stay on, and a request from another site is refused whether or not a login gate is on; with the login gate on, the host is not compared with any list, since the proxy's header is the gate.

A cloud instance that has to keep one address can set `SKYSPELL_TOKEN` (at least 16 characters). That link then works every time, for anyone who has it, and it spends your keys; the command prints a warning that a fixed token is weak on the open internet. Keep such an instance behind a private network or a proxy that signs people in.

## Private-network identity mode

Use this to reach it from other devices on a private network. Bind to this computer's own address, put a proxy in front of it that signs people in and sets a header with their login, and turn the gate on. With `require_identity` on there is no launch token and no cookie: the header is the gate.

```json
{
  "require_identity": true,
  "identity_header": "Tailscale-User-Login",
  "allowed_logins": ["you@example.org"],
  "allowed_origins": ["https://your-machine.your-tailnet.ts.net"],
  "listen": { "host": "127.0.0.1", "port": 8793 }
}
```

- `require_identity: true` (or `SKYSPELL_REQUIRE_IDENTITY=true`) is the one setting that turns it on.
- `identity_header` is the header the proxy sets (default `Tailscale-User-Login`, the one `tailscale serve` adds).
- `allowed_logins` lists who may use it; empty lets any login the proxy names through.
- The listener stays on 127.0.0.1 and must be reachable only through the proxy, because anyone who can reach the port directly could send the header too.
- With the gate on, the keys no longer choose the models: the voice is GPT Live unless `voice_default` names another, and building uses Google's defaults unless `build` names a provider. Set both for the keys you have.
- `allowed_hosts` is not read with the gate on; the `Host` header is not compared with any list.

## Settings

One config file, `config.json` in the per-user config folder (Linux `~/.config/skyspell/`, macOS `~/Library/Application Support/skyspell/`), or any file named with `--config` or `SKYSPELL_CONFIG`. It is JSON, and `//` comments are allowed. `config.example.json` is a start. Any setting can also be a variable: `SKYSPELL_` and the name in upper case, with two underscores between levels (`SKYSPELL_DAILY_USD=2`, `SKYSPELL_LISTEN__PORT=9000`, `SKYSPELL_CODE_TIERS__BUILDER__MODEL=...`). The environment wins over the file. Lists are comma-separated. Unknown `SKYSPELL_` names, and names in the file that are not settings (at the top level, the ones in the table below; inside a setting such as `code_tiers.builder`, the fields it has), are reported at start and ignored. The fields passed to a vendor as they are (`extra`, the video tier's `generation`, Gemini Live's `realtime_input_config`, GPT Live's `responses.reasoning`) are not checked inside.

| Setting | Environment name | Default |
| --- | --- | --- |
| `listen.host` | `SKYSPELL_HOST` | `127.0.0.1` (only this computer's own address is accepted) |
| `listen.port` | `SKYSPELL_PORT`, or `--port` | `8793`, then the next free one; a port set with `SKYSPELL_PORT` or `--port` is used or is an error |
| `state_dir` | `SKYSPELL_STATE_DIR` | Linux `~/.local/state/skyspell`, macOS `~/Library/Application Support/skyspell/state`; if the folder an earlier version of this tool used exists, it stays the work folder |
| (config folder) | `SKYSPELL_CONFIG_DIR` | the per-user config folder above |
| (config file) | `SKYSPELL_CONFIG`, or `--config` | `config.json` beside the program, else in the config folder, else none |
| (open the browser) | `SKYSPELL_NO_OPEN`, or `--no-open` | opens it |
| (fixed token) | `SKYSPELL_TOKEN` | a new random token each launch |
| `keys` | the key names above | none |
| `voice_default` | `SKYSPELL_VOICE_DEFAULT` | `google` (Gemini Live); `openai` when there is an OpenAI key and no Google key |
| `voice`, `voices` | `SKYSPELL_VOICE__...`, `SKYSPELL_VOICES__...` | per voice: model, voice name, key variable, prices, session limits |
| `build` | `SKYSPELL_BUILD__PROVIDER`, `SKYSPELL_BUILD__MODEL`, `SKYSPELL_BUILD__BASE_URL`, `SKYSPELL_BUILD__API_KEY_ENV` | chosen by the keys there are (above) |
| `patch` | `SKYSPELL_PATCH__...` | the build preset's model; with neither `build` nor a key, Google's compatible endpoint and `gemini-3.5-flash-lite` |
| `code_tiers` | `SKYSPELL_CODE_TIERS__...` | each tier from the build preset; a tier set here wins, field by field |
| `code_target` | `SKYSPELL_CODE_TARGET` | `react` (`preact`, `alpine`, `hotwire` and `plain` are experimental) |
| `code_progressive` | `SKYSPELL_CODE_PROGRESSIVE` | `true` |
| `escalate` | `SKYSPELL_ESCALATE` | on |
| `router`, `router_timeout_ms` | `SKYSPELL_ROUTER`, `SKYSPELL_ROUTER_TIMEOUT_MS` | on, 6000 |
| `name_apps` | `SKYSPELL_NAME_APPS` | on |
| `daily_usd` | `SKYSPELL_DAILY_USD` | `1.5` |
| `record_every_usd` | `SKYSPELL_RECORD_EVERY_USD` | `0.05` |
| `budget_check_cmd`, `budget_record_cmd` (each a list: the program, then each argument; in a variable, the list as JSON) | `SKYSPELL_BUDGET_CHECK_CMD`, `SKYSPELL_BUDGET_RECORD_CMD` | none |
| `keep_sessions` | `SKYSPELL_KEEP_SESSIONS` | `30` |
| `dedupe_ms` | `SKYSPELL_DEDUPE_MS` | `3000` |
| `resume_s` | `SKYSPELL_RESUME_S` | `120` |
| `cwd` | `SKYSPELL_CWD` | `.` (the config file's folder) |
| `demo` | `SKYSPELL_DEMO__...` | `grace_s` 8 |
| `conductor` | `SKYSPELL_CONDUCTOR` | on, on the build preset's fast model |
| `share` | `SKYSPELL_SHARE__...` | off until an endpoint and a secret are set; with those, a report link is required, or it does not start |
| `team` | `SKYSPELL_TEAM__ENABLED`, `SKYSPELL_TEAM__BACKEND`, ... | on with a Google, OpenAI or OpenRouter key, built in (`backend` `builtin`); `backend` `claude` runs it on Claude Code instead (needs Linux, `systemd-run` with a user session, bubblewrap and Claude Code); `enabled` `false` turns it off. Built in: `provider`, `agent_model`, `max_steps` (40), `max_usd` per job (0.6), `time_limit_min` (5 built in, 10 on Claude Code) |
| `think` | `SKYSPELL_THINK__ENABLED`, `SKYSPELL_THINK__BACKEND`, ... | on with a Google, OpenAI or OpenRouter key, built in; `backend` `claude` as for `team`; `enabled` `false` turns it off. Built in: `provider`, `agent_model`, `max_steps` (12), `max_usd` per question (0.15), `timeout_s` (120), `max_calls` per session (12) |
| `search` | `SKYSPELL_SEARCH__PROVIDER`, `SKYSPELL_SEARCH__USD_PER_SEARCH` | the built-in helpers' web search: the first of `google`, `openai`, `openrouter` with a key; `off` turns it off. Each search is counted at its tokens plus `usd_per_search` (0.035, an assumed figure meant to err high) |
| `require_identity` | `SKYSPELL_REQUIRE_IDENTITY` | `false` |
| `identity_header` | `SKYSPELL_IDENTITY_HEADER` | `Tailscale-User-Login` |
| `allowed_logins` | `SKYSPELL_ALLOWED_LOGINS` | none (any login the proxy names) |
| `allowed_hosts` | `SKYSPELL_ALLOWED_HOSTS` | none; extra host names accepted when the login gate is off |
| `allowed_origins` | `SKYSPELL_ALLOWED_ORIGINS` | none |

## Without bubblewrap

Sharing an app that loads libraries from the internet bundles those libraries inside a sandbox that needs Linux and bubblewrap. On a machine without it (a Mac, or a Linux box where it is not installed), everything else works, and pressing Share on such an app says why it cannot and that you can still download the app as a file. The background team and the thinking tool need it only when set to run on Claude Code (`backend` `claude`); built in, the default, they need nothing beyond a Google, OpenAI or OpenRouter key, and the start-up lines (and `npm run preflight`) say which model and which search each uses, or why it is off.

## Where things go

Skyspell writes only to the per-user config and state folders above, and to a folder you name with `SKYSPELL_STATE_DIR` or `SKYSPELL_CONFIG_DIR`. `GET /api/health` answers `{ ok, name, version }` with no session, for a service manager; it holds nothing private. `/api/status` (behind the cookie) says what is running.
