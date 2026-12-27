# Reaching your own copy from your phone

Skyspell runs on your laptop and serves its page on that laptop alone. This note is for an owner who wants to use their own running copy from their own phone, over a private network such as Tailscale. It describes what the code does today; each setting is described by what it checks, nothing more.

## Why the server listens only on the laptop

The server listens on `127.0.0.1` by default, and it refuses to start on any other address. The config loader accepts `listen.host` only if it is `127.x.x.x`, `::1` or `localhost`, and otherwise stops with "Refusing to listen on ...: it is not this machine's own address".

The reason is in the comment beside that check. Without a login gate, anyone who could reach the port could spend your model keys. With the login gate on, the server trusts a header that names who is asking, and anyone who could reach the port directly could send that header too. So the port stays on the laptop, and something that runs on the same laptop stands in front of it: a proxy that knows who is asking, removes any copy of the header a client sent, and adds the real one. On a Tailscale network that proxy is `tailscale serve`. Skyspell cannot tell whether a proxy does this; it only reads the header that arrives.

## The settings, and what each one checks

All of these are read by the request gate (`gate()`), which runs on every HTTP request and on the WebSocket upgrade at `/api/live`. Each can be set in the config file or as an environment variable (`SKYSPELL_` and the name in upper case; lists are comma-separated).

- `require_identity` (default `false`): turns on the login gate. When it is on, a request without the header named by `identity_header` is refused with 403 ("no identity" in the log). It also turns off the launch token (see below), and the startup line no longer prints a link or opens a browser.
- `identity_header` (default `Tailscale-User-Login`): the name of the header that carries the login. The server reads it and compares it, nothing else; it does not check who set it. If `require_identity` is on and this is empty, the server will not start.
- `allowed_logins` (default empty): the logins that may use the server, compared exactly with the header's value. Empty means any request that has the header gets in, whatever login it names.
- `allowed_origins` (default empty): extra values of the `Origin` header to accept. A request whose `Origin` is neither `https://<Host>` nor `http://<Host>` (with the `Host` header the server received) nor in this list is refused ("cross-origin"). Browsers send `Origin` on the WebSocket and on the page's module scripts and uploads, so this matters when the proxy changes the `Host` header.
- `allowed_hosts` (default empty): extra host names accepted in the `Host` header, but only while the login gate is off. With `require_identity` on, the `Host` header is not compared with any list (it only has to be made of host name characters).
- `listen` (default `{ "host": "127.0.0.1", "port": 8793 }`): where the server listens. Only the laptop's own addresses are accepted, as above. Some userspace-networking setups forward a node's own traffic to `127.0.0.1` past the proxy; `docs/operating.md` suggests `127.0.0.2` in that case.

Whatever the gate settings, a request marked by the browser as cross-site is refused, except a person following a link to the page itself.

## What the launch token does in this mode

Nothing: there is none. At startup the server creates the launch token (`LaunchAuth`, `src/server/localauth.ts`) only when `require_identity` is off. In identity mode there is no `?t=` link, no session cookie and no "link was used" page; the identity header is the only gate. `SKYSPELL_TOKEN` is ignored in this mode.

A consequence: with the gate on, the laptop's own `http://localhost:8793/` is refused too, because a browser on the laptop does not send the header. Use the same HTTPS address on the laptop as on the phone.

## The microphone needs HTTPS on a phone

A browser gives a page the microphone only in a secure context: `localhost` on the same machine, or HTTPS. A phone reaching the laptop over plain `http://` gets the page, but Talk cannot start and only typing works. `tailscale serve` gives the laptop an HTTPS address on your tailnet with a certificate, which is what the phone needs. The page's own `Permissions-Policy` header allows the microphone for the page itself (`microphone=(self)`); the phone's browser still asks you the first time.

## A worked example with Tailscale

This assumes the laptop and the phone are both on your tailnet, signed in as you, and that HTTPS certificates are turned on for the tailnet in Tailscale's admin console (Tailscale calls this "HTTPS Certificates"; serve asks for it if it is off). Replace the example names with yours: `laptop.example-tailnet.ts.net` is the laptop's name on the tailnet, and `you@example.org` is your Tailscale login.

1. Write a config file, for example `~/.config/skyspell/config.json`, with the gate on:

   ```json
   {
     "require_identity": true,
     "identity_header": "Tailscale-User-Login",
     "allowed_logins": ["you@example.org"],
     "allowed_origins": ["https://laptop.example-tailnet.ts.net"],
     "listen": { "host": "127.0.0.1", "port": 8793 }
   }
   ```

   The same settings as environment variables: `SKYSPELL_REQUIRE_IDENTITY=true SKYSPELL_ALLOWED_LOGINS=you@example.org SKYSPELL_ALLOWED_ORIGINS=https://laptop.example-tailnet.ts.net`.

2. Start Skyspell as usual, with a fixed port so the proxy knows where it is. If the key isn't set already, `read -rs GEMINI_API_KEY && export GEMINI_API_KEY` first (paste the key and press Enter; it stays out of your shell history), then `npx skyspell-app --port 8793`. The terminal says `login gate on: the Tailscale-User-Login header must name one of 1 login(s)`.

3. Put `tailscale serve` in front of it, on the same laptop: `tailscale serve --bg 8793`. This serves `https://laptop.example-tailnet.ts.net/` to devices on your tailnet and passes each request to `http://127.0.0.1:8793`. For a request from a device signed in as a user, serve adds `Tailscale-User-Login` with that user's login. (Requests from tagged devices and from Tailscale Funnel carry no login, so the gate refuses them.) `tailscale serve status` shows what is being served.

4. On the phone, open `https://laptop.example-tailnet.ts.net/` with the trailing slash, press Talk, and allow the microphone when the browser asks.

If the page does not load, the server's log names the check that refused it: `no identity` (the header did not arrive), `login not allowed` (the login is not in `allowed_logins`; the log does not print the login, so compare with `tailscale status`), or `cross-origin` with the origin it saw (add that origin to `allowed_origins`).

## What this does not protect

- Anyone your tailnet's access rules let reach the laptop on port 443 reaches the proxy. With `allowed_logins` empty, every one of them gets in, as whatever login Tailscale names. With a list, only those logins do. Either way, Skyspell does not see or check the tailnet's rules.
- The gate checks a header, so it holds only while the port is reachable through the proxy alone. Any program on the laptop, under any account, can connect to `127.0.0.1:8793` and send `Tailscale-User-Login: you@example.org` itself. On a shared computer, every account on it can do that.
- Someone holding your unlocked phone, or a signed-in browser on another of your devices, is you as far as the gate can tell.
- Everyone who gets in spends your model keys, up to the daily stop (`daily_usd`).

## Turning it off again

1. Stop the proxy: `tailscale serve --https=443 off` (or `tailscale serve reset` to clear every serve setting on the laptop). Check with `tailscale serve status`.
2. Stop Skyspell, remove `require_identity` (and the other gate settings) from the config file or the environment, and start it again. It is back to the launch token and `http://localhost` on the laptop only.

## Rough edges

Found while reading the code for this note.

- Identity mode changes the defaults. The config loader picks the voice and the text models from the keys that are set only when `require_identity` is off. With the gate on and no `voice_default`, the default voice is GPT Live, so a Google-key-only setup starts on a voice it has no key for; `/api/status` then falls back to the first voice that has a key, so it still works. Setting `"voice_default": "google"` avoids the surprise.
- `allowed_hosts` is not read in identity mode (`gate()`), so the `Host` header is not checked against anything there.
- The laptop's own browser is refused in identity mode (no header), and the startup prints no link; the owner has to use the tailnet address on the laptop too.
- When the microphone cannot start because the page is not in a secure context, the page says to open the link that starts with `http://localhost` (`public/app.js`). On a phone that advice cannot be followed; the fix there is the HTTPS address.
- The log line for "login not allowed" does not say which login arrived, which makes a mismatch (for example a different capitalization) hard to spot.
