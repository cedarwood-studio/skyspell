# Running it for more than yourself

The quick start runs the server for one person on one machine. This note is for running it as a service, or reaching it from another device.

## As a service

Run it from its own checkout, not from the folder you develop in. The page's files are read from disk on every request, so switching branches in a shared folder serves new page files to an old server process.

- Install with `npm ci --omit=dev`, then start `node bin/skyspell-app.mjs --config /path/to/config.json` under whatever supervises your services (a systemd unit, a process manager, a container).
- Restart it only when nobody is in a session. The newest file in `<state_dir>/sessions/` ends with a `"kind":"end"` line when a session is over.
- Test servers should take their own port and state directory, never the service's.

## Reaching it from another device

The server listens on `127.0.0.1` by default and refuses any address that is not this machine's own. The login gate trusts a header that a proxy in front of the server sets, and anyone who reached the port directly could send that header too, so the proxy runs on the same machine.

1. Put an authenticating proxy in front that sets a header with the signed-in user's login and removes any copy of that header sent by clients.
2. In the config, set `require_identity` to `true`, `identity_header` to that header's name, and `allowed_logins` to the people who may use it. Set `allowed_origins` to the public address the proxy serves, for example `https://host.example`.
3. Keep the listener on a loopback address; the proxy runs on the same machine.

The page uses only relative addresses, so it works under a sub-path of a host; open it with the trailing slash. Pages under one host share an origin, so only put it beside pages you trust equally.

Some userspace-networking setups forward a node's own traffic to `127.0.0.1`, past the proxy, where the identity header could be forged. If yours does, listen on another loopback address such as `127.0.0.2` (`listen.host`), which they do not forward.

## What it keeps

Under `state_dir` (a folder under `~/.local/state/` by default): `sessions/` (transcripts, newest 30), `saved/` (saved apps, newest 100), `approvals/`, and `team/` (job folders of the background team, when it is on). To remove everything, stop the server and delete the folder.
