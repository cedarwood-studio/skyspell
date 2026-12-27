# Security policy

## Reporting a problem

Please report a security problem privately, not in a public issue.

- Use the "Report a vulnerability" button on this repository's Security tab.
- Or write to hello@skyspell.app.

You'll get an acknowledgment within 14 days, then a fix or a written answer. Fixes go into the latest release.

## What's in scope

Skyspell runs on your own computer for one person. In scope is what another site, another program or a generated app can reach.

- The local server and its gates: the host and origin checks, the WebSocket, and the optional login gate (`require_identity`).
- Keys: anything that makes a model vendor's key reach the page, a log, a transcript or a file.
- The sandboxed frame the generated app runs in: anything that lets an app read the Skyspell page, its storage or the server.
- The two optional helpers (the background team and the thinking tool): anything that gets a session out of its sandbox, or to your files or keys.
- The sharing Worker in `worker/`: anything that lets a shared page read another shared app's storage, load from a host outside its list, send data to a site its owner didn't confirm, open a window or navigate by script, or set a cookie.
- Untrusted input: screenshots, attached files, web pages the thinking tool reads, and model replies.

## Known, by design

- Started from a terminal, Skyspell needs the one-time start link before it answers. Until your browser opens that link, another account on the same computer may see it in the process list, and a program that runs as you can read your keys from your environment. It is meant for a computer you don't share.
- The generated app may call any https address.
- The optional helpers have internet access and use your own Claude Code login. They're off unless you turn them on, and the README's "What it can do" links to how they're contained.
