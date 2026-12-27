<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="assets/skyspell-fairy-dark.svg">
    <img src="assets/skyspell-fairy.svg" alt="Skyspell: a fairy with a wand, a star at its tip" width="96" height="96">
  </picture>
</p>

# Skyspell

Say what you want, and a small working web app appears in your browser and changes as you keep talking.

You talk (or type), point at a part of the app, and say what should change: "make a tic-tac-toe game", "make that playable", "make the cells blue". A voice model hears you, an edit model rewrites the app's source, and the page shows the new version without a reload. A first version took about 5 to 6 seconds to appear and a small change about 2 to 3 (measured on December 24, 2026, one machine, one Google key, typed requests). Undo takes any change back, and Approve keeps the version on screen.

It runs on your own computer, for one person, with your own model keys.

This Skyspell isn't related to `skyspell`, the command-line spell checker.

## Run it

It needs Linux or macOS (on Windows, through WSL), [Node.js](https://nodejs.org/) 22.19 or later, and at least one API key.

The recommended setup is two keys: a Google key from [Google AI Studio](https://aistudio.google.com/apikey) for the voice, and an [OpenRouter](https://openrouter.ai/) key for building. In our measurements on December 25, 2026, OpenRouter's default model put a first version on screen in about 2 seconds, against about 6 on Google's and 8 on OpenAI's ([docs/provider-presets.md](docs/provider-presets.md)).

One key works too, and Skyspell picks the models from the keys it finds:

- **Google key only:** Talk uses Gemini Live and apps are built by `gemini-3.5-flash-lite` with thinking off. A key without billing works for trying it out; the free tier has usage limits ([Google's rate limits](https://aistudio.google.com/docs/rate-limits)).
- **OpenRouter key only:** apps are built by `deepseek/deepseek-v4.1-flash-1214`, and you type your requests (no voice).
- **OpenAI key only:** Talk uses GPT Live and apps are built by `gpt-5.4-mini`.
- **A server of your own** (Ollama, LM Studio, or any other server with an OpenAI-compatible chat API): one setting, `"build": { "provider": "custom", "base_url": "...", "model": "..." }`. Add a Google or OpenAI key for the voice.

Any provider or model can be chosen in the settings instead ([docs/run-it.md](docs/run-it.md#choosing-the-models-yourself)). `config.example.json` shows the one-line `build` setting; `config.multi-vendor.example.json` shows the detailed model settings for an OpenRouter setup, with Gemini Live as the voice and GPT Live as the second.

On a key without billing, Google may use what you send, including your microphone audio, to improve its products, and people at Google may read it. With billing turned on for the key, Google doesn't use your prompts and responses that way. In the European Economic Area, Switzerland and the United Kingdom, use a key with billing turned on. Google's API is for people 18 or older ([terms](https://aistudio.google.com/docs/terms)).

There's no setup screen. Settings live in one config file, `config.json` in your user config folder (`~/.config/skyspell/` on Linux, `~/Library/Application Support/skyspell/` on macOS; a `config.json` in the clone's own folder wins over it; `config.example.json` is a start), and in environment variables, which win over the file. Keys are picked up from the variables they usually live in: `GEMINI_API_KEY`, `GOOGLE_API_KEY`, `OPENROUTER_API_KEY` and `OPENAI_API_KEY`. When it starts, the terminal says which keys it found (the variable's name, never the key), which models that picks and what an hour costs; the page says it too, under More, Models. With no key, both say which variable to set (the page under the request field) and nothing is sent anywhere. Every setting, its environment name and its default are in [docs/run-it.md](docs/run-it.md).

From a clone:

```sh
git clone https://github.com/cedarwood-studio/skyspell
cd skyspell
npm ci --omit=dev
read -rs GEMINI_API_KEY && export GEMINI_API_KEY            # if it isn't set already: paste the key and press Enter; it stays out of your shell history
read -rs OPENROUTER_API_KEY && export OPENROUTER_API_KEY    # optional, for faster building
npm start
```

Or from npm, in one line:

```sh
npx skyspell-app
```

Either way it prints the address (the next free port if 8793 is taken) and opens your default browser on it; `--no-open` leaves the browser alone (`npx skyspell-app --no-open`; through npm the options go after `--`: `npm start -- --no-open`, `npm start -- --port 9000`). The address carries a one-time token that your browser trades for a session cookie, so knowing the port isn't enough to open the page. Press Talk and say what you'd like to make. The Voice menu offers Gemini Live and GPT Live, each enabled when its key is set. Without a microphone, type in the box under the buttons.

`npm run preflight` (`npx skyspell-app --preflight` from an installed package) prints what this computer can run and which keys it found, then exits.

Windows isn't supported natively. On Windows, use WSL and run it there.

## Install as an app

Skyspell can be installed so it opens in its own window, or from a home-screen icon on a phone. It still runs on your computer: the installed copy is the same page, and it works only while Skyspell is running. If it can't reach Skyspell, it says so and shows the command to start it.

- **Firefox on Android:** open your Skyspell address, open the menu, and choose Install (older versions: Add to Home screen). Open Skyspell on the phone through HTTPS, as described in [docs/phone.md](docs/phone.md); the microphone needs it.
- **Chrome or another Chromium browser, desktop or Android:** use the install icon in the address bar, or the menu's Install or Add to Home screen.
- **Safari on iPhone or iPad:** Share, then Add to Home Screen. On a Mac, File, then Add to Dock.
- **Firefox on a computer:** on Windows, recent versions can pin a site to the taskbar; on a Mac or Linux, keep using it in a tab.

If Skyspell is behind a sub-path (for example `https://example.org/skyspell/`), install from that address with the trailing slash. When you start Skyspell again on your own computer, open the new link it prints; an installed window opened with an old session shows the start-link page.

## What it costs

Skyspell itself is free. The model vendors bill you for what you use, on your own key.

- Voice on Gemini Live, at Google's list prices on December 23, 2026: about half a cent a minute for what it hears and about two cents a minute for what it says. Building is billed per token on top, and Google's listed price for its main Flash text model doubles on January 1, 2027. See [Google's pricing](https://aistudio.google.com/docs/pricing).
- An hour of play, estimated from the tool's price table on December 25, 2026 (about 60 minutes of listening, 11 of speech, 56 small changes and 4 first versions): about $0.78 on a Google key alone with Gemini Live. With an OpenRouter key added for building, about $0.52. GPT Live is billed by the session minute, about five cents, so an hour on it is about $3 with building on OpenRouter, and about $3.30 on an OpenAI key alone (building there uses OpenAI's priority tier, whose price is assumed at twice the standard price, not read from OpenAI's page). The GPT Live figures leave out its Responses backend, which is billed by the token on top. The table already carries Google's January 1, 2027 increase for its main Flash model, which the tool uses only to watch screen recordings.
- Measured on December 24, 2026, on one machine with one Google key and typed requests (three apps, each built once and changed once): a first version cost $0.009 to $0.011 and a small change $0.007 to $0.014. Your numbers depend on the app and your connection.
- A daily spending stop is on by default: $1.50 a day, counted before every model call. When it's reached, nothing more is sent until midnight UTC, and the page says so. Set `daily_usd` in your config to change it.
- The stop counts by the prices in the config, so it's an estimate. Set a spending limit on your key at the vendor too, where the vendor offers one.
- The two helpers count against the same stop, each call as it happens, and each has its own cap: at most $0.15 for one question to the thinking tool and $0.60 for one background job (`think.max_usd`, `team.max_usd`). They run on a stronger model than building: on a Google key `gemini-4-hydrogen`, $1.50 per million tokens in and $7.50 out; on an OpenAI key `gpt-5.4-mini`, $0.75 in and $4.50 out; on OpenRouter `anthropic/claude-sonnet-5.5`, at the charge OpenRouter reports. Each web search they make is counted at an assumed $0.035 on top of its tokens (`search.usd_per_search`), since every provider charges for its search and the price is not read from their pages. A cap holds before each call: the call's input is priced before it is sent and its answer may use only what is left, so a run stays within its cap, as far as the estimate of its input (about four characters a token) is right. A call stopped part way is counted too.

## Where your data goes

| Goes to | What | When |
| --- | --- | --- |
| Google (Gemini) | Your voice while Talk is on with Gemini Live, and "Show the problem" video. With Gemini Live, a screenshot of the app and its outline each time you ask it to look at the app, to the voice model in that session. When Google builds: the app's source, your requests and any text files you attach; screenshots you attach, and "Show the problem" pictures or video | With a Google key: the voice and the video by default, and building when there is no OpenRouter key |
| OpenAI | Your voice while Talk is on with GPT Live, and what you type while it is on. With GPT Live, a screenshot of the app and its outline each time you ask it to look at the app, to the model that answers for it. When OpenAI builds: the app's source, your requests, attached files and pictures | With an OpenAI key: GPT Live, and building when it is your only key |
| OpenRouter, and the model maker it routes to | The app's source, your requests, attached files and pictures, and "Show the problem" pictures; "Show the problem" video only when there is no Google key | With an OpenRouter key: it builds |
| A server you name (`custom`) | The app's source, your requests, attached files and pictures | Only if you set it up |
| The provider whose key the helpers run on (Google, OpenAI or OpenRouter, in the order under "Helpers" below) | The thinking tool's question, its context and the last part of the conversation (with the app's source, outline and attached text files when the question is about the app; for an answer shown on screen, what to show); the background agent's brief, the app's source, the files it reads and a screenshot you attached; and the pages and search results they read | With any of those keys, unless you turn the helpers off |
| That provider's web search: Google Search, OpenAI's web search, or OpenRouter's search partner | The short search queries the helpers' model writes from what it was given above: words of its own, never a key, a web address, or a run copied from the app or a file | When a helper searches the web |
| Sites a helper reads | A request for one page from your computer's IP address, with no cookies and a user agent that names Skyspell | When a helper reads a page from its search results or one you named |
| Anthropic, through your own Claude Code | The app's source and the request; the thinking tool also searches the web | Only if you choose Claude Code for a helper (`think.backend` or `team.backend` set to `claude`) |
| Cloudflare, on your own account | The app you share and its replay | Only when you press Share |
| Every model host above that gets a prompt | Your browser's time zone name and language list (as the date, time, clock and units to use), with the prompt; never a location | With every prompt to a voice, builder or thinking model |
| Wikimedia Commons and the npm registry | Search words the edit model chooses, to find pictures and library versions, from your IP address | When the edit model asks for a lookup |
| Sites the app itself uses | Your IP address and the app's requests (libraries, pictures, public data) | Whenever the app runs |
| Sites that host the app's pictures | Your IP address and the picture's address, asked again by your computer (no cookies) when a look's screenshot needs a picture the app frame cannot read | When you ask it to look at an app that shows pictures from other sites |
| Cedarwood Studio | Nothing: there is no telemetry and no account | Never |

On your computer, under `state_dir` (`~/.local/state/skyspell` on Linux, `~/Library/Application Support/skyspell/state` on macOS): session transcripts (what was heard and said, and the edit models' replies), saved apps, and the screenshots and files you attached, readable only by your account on the computer. The newest 30 sessions and 100 apps are kept. To delete everything, stop the server and remove that folder. Keys are read from the environment or the config file and stay in the server's memory; they never reach the page or the log.

## What it can do

- Build and change small apps in React, the default and the best tested. Four other kinds are there to try and are experimental, so less tested: Preact, Alpine, Hotwire and plain HTML. The Kind menu switches between them.
- Take a screenshot as a starting point, or a CSV or JSON file as data to work with.
- Show a question's answer as a small app when the answer is public data, like a forecast or a table.
- Download an app as one HTML file that runs on its own.
- Talk from a laptop or desktop browser. The microphone needs `localhost` or https, so a phone needs Tailscale in front and the settings in [docs/phone.md](docs/phone.md); a simpler way is planned (see "What's next").
- Share an app at a public link, once you've deployed the small sharing Worker to your own Cloudflare account and set your own address for abuse reports (`worker/` and [docs/how-it-works.md](docs/how-it-works.md#sharing-an-app)). Packing a page for sharing needs bubblewrap, so sharing is Linux only.
- Two helpers, on by default with any Google, OpenAI or OpenRouter key (see "Helpers" below): a thinking tool, for a spoken question that needs research on the web, and a background team, for a build or repair the quick edits could not do.

### Helpers

Both run inside Skyspell on your own key, with nothing else to install: they use the provider the text models were chosen for when its key is there, else the first of OpenRouter, Google and OpenAI you have a key for. The start-up line and `npm run preflight` say which model and which search each one uses, or why it is off.

- The thinking tool answers a question the voice model hands it, after searching the web and reading a few pages. It changes nothing. An answer worth looking at whose data no free public service has (news, recent results, a price on a site) is looked up this way first and then shown with a line saying when it is from and where.
- The background team takes a build or repair the quick edits could not do and works on it for up to five minutes; the new version lands like any change, with Undo. It can read only its own job's files and the files you attached, write only the app and its notes, and search the web only when it has seen no screenshot or file of yours. It has no shell.
- Their web search goes to your key's provider (Google first, then OpenAI, then OpenRouter, whichever you have a key for; `search.provider` sets another, `"off"` turns it off). Pages are fetched from your computer, only https, only addresses from their own search results or from your words, never an address on your own network.
- To turn one off, set `"think": { "enabled": false }` or `"team": { "enabled": false }` in your config, or `SKYSPELL_THINK__ENABLED=false`, `SKYSPELL_TEAM__ENABLED=false`. Either can run on your own logged-in Claude Code instead (`"backend": "claude"`: Linux only, with a systemd user session and bubblewrap; [how that is contained](docs/how-it-works.md#the-background-team)).
- What they send and to whom is under "Where your data goes" above; how they are built and their limits: [docs/agents-builtin.md](docs/agents-builtin.md).

## How it works

```
voice (Gemini Live or GPT Live) ─┐
typed box ──────────────────────┼─> hub: quick edit, build, undo, look, point, think
                                 │        │
                                 │        ├─> router: build now, or hand to the background team
                                 │        └─> edit models write search-and-replace edits
                                 │                 │
browser page <── new version ────┴──── server applies them, checks the rendered result, repairs or undoes
```

- The server listens on `127.0.0.1` only and checks the host and origin of every request, so a page from another site open in your browser can't send it commands.
- The generated app runs in a sandboxed frame that can't read the Skyspell page or its storage. It can call any https address, so don't put secrets into an app you build.
- After every change the page sends back an outline of what's on screen, and a change that broke the app is repaired or rolled back.

The full account, with every setting, is in [docs/how-it-works.md](docs/how-it-works.md).

## Limits and rough edges

- Another account on the same computer can reach the local port, but can't use it without the start link. Until your browser opens that link, other accounts may see it in the process list, so it's meant for a computer you don't share.
- A voice round trip with a real vendor needs a person, so the automated tests use stand-ins for the voice vendors.
- Tested in Firefox and Chromium. Not tested in Safari.
- The check after a change reads what's on screen. It doesn't click through the app, so a bug that only shows after a click can slip past it.
- A screenshot is copied by eye, by a model, so the result is approximate.

## What's next

These are planned, roughly in this order, with no dates set.

- An Arch package and an Omarchy plugin that installs, configures and runs it from the system bar. Their files are in `packaging/`, but neither is published yet: they will follow the first tagged release.
- Built-in versions of the thinking tool and the background team, so they no longer need an outside program.
- A simpler way to use it from your phone. Today it works through Tailscale with a few settings, and [docs/phone.md](docs/phone.md) walks through it.
- One-step self-hosting on a cloud host.
- A hosted version.

## Security

Please report a security problem privately, as [SECURITY.md](SECURITY.md) describes, and not in a public issue.

## Contributing

Issues are welcome. Pull requests aren't being taken yet; [CONTRIBUTING.md](CONTRIBUTING.md) says why and how the code is checked.

## License

[AGPL-3.0](LICENSE), copyright Cedarwood Studio. You can run it, change it and share it. If you offer a changed version to other people as a service, you share your changes under the same license. Third-party code and its licenses are listed in [THIRD-PARTY.md](THIRD-PARTY.md).
