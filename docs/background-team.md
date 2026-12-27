# The background team: real runs and the containment checks

These runs and checks are of the Claude Code backend (`team.backend` `"claude"`). The team now runs built in by default, in this process on the user's own model key, with no shell and file tools only inside its own job folder: `docs/agents-builtin.md` has its design, tools and limits, and `test/builtin-team.test.mjs` its checks (the path checks, the edit format, the static check, Cancel, the time limit, the daily stop, the web tools only for a job that has seen no screenshot or file, and a hand off through the real server). It has not yet been run against a real model.

Measured on December 17, 2026 on a Linux machine, through the real page and socket, with the real router (DeepSeek V4.1 Flash 1214) and a real Claude Code session (2.1.311, its default model, Claude Sonnet 5.5).

## Three real jobs

| request | router | job | landed | what the indicator showed |
| --- | --- | --- | --- | --- |
| "Turn this into a playable Tetris with levels, scoring and a high-score table" (on a counter) | hand off, brief written from the request and the app | 41 s, one agent, 308-line App.jsx | as one change, no repair needed | one amber square for the lead agent; "Background: reading the app, 1 agent, 13s", then "running a check" |
| "Add a real map of the bike stations in New York from a public API, showing how many bikes each one has right now" (on a list of three made-up stations) | hand off | 24 s, one agent | as one change; about 2,000 live Citi Bike stations with their bike counts, colored by count, with a refresh | one amber square; "Background: running a check, 1 agent, 18s" |
| "Make a chess game where I play white against the computer, with all the rules: castling, en passant, promotion, check and checkmate" (on an empty board page), after the prompt asked for two or three sub-agents | hand off | 42 s, one agent | as one change; a board with "Your move (White)" and New game | one amber square; "Background: thinking", then "writing the app" for 30 s, then "running a check" |

- In all three runs the session chose not to start sub-agents, the third time even though its prompt asked for two or three, so only the lead agent's square showed. For jobs this size it writes the file itself in under a minute. The sub-agent squares (one per agent, gone when it hands back) are exercised by the browser test with a stand-in for Claude Code.
- The map's background tiles did not load: OpenStreetMap's tile servers refuse requests without a Referer, and the app frame sends none. The stations and counts showed. This affects direct builds that use OpenStreetMap tiles too; the team's prompt now says to use another tile host.
- From "build" to the new version on screen: about 45 s for Tetris, 30 s for the map, including the router and the render check.

## Containment, as checked

Each check was run inside the same sandbox the job uses (a transient unit, bubblewrap, the same Claude Code flags), by asking the session to try it and report.

- The file tools cannot read outside the job folder: the sandbox home and `/etc/passwd` were refused ("outside /work"), `/proc/1/environ` was refused.
- The shell cannot read the session's login token: with the default shell, `/proc/$PPID/environ` held it (count 1); with the shell in its own process namespace (`src/agents/team-shell/bash`) the session's process is not visible and no process's environment holds it (count 0). The shell's own environment never had it.
- The shell can write only to the job folder, the empty home and `/tmp` (both thrown away with the job); `node` runs.
- Nothing of this machine's home is in the sandbox: no repositories, `~/.config`, `~/.claude` or keys; the environment is cleared (the unit's own environment is not passed on).
- Claude Code's own sandbox (which would confine the shell's network) needs `socat`, which was not installed on the test machine; it is not used.
- The job's unit is gone after it ends, is canceled, or Stop everything is pressed (browser test).

What is not contained: the session has the internet, can run any installed program inside the sandbox, and holds a short-lived access token for the subscription that it could send anywhere. See the README.
