#!/usr/bin/env bash
# The local gate: the checks a change must pass before it is committed (quick) and pushed (smoke).
#   scripts/gate.sh quick    npm test: no browser, no network, no keys
#   scripts/gate.sh smoke    the happy path in one headless Firefox, stubbed models (about 20 s)
#   scripts/gate.sh full     every stubbed scenario on every kind, Firefox then Chromium, and the screen-sharing video checks
#                            under xvfb-run where it exists (several minutes)
# The git hooks in .githooks call it; scripts/install-hooks.sh turns them on for every worktree of the clone.
# On a shared machine it waits while the machine is busy (1-minute load over SKYSPELL_GATE_MAX_LOAD, default 6, or under
# SKYSPELL_GATE_MIN_MEM_MB available, default 2048), up to SKYSPELL_GATE_WAIT_S (default 600) seconds; runs each step in its own
# memory cap where systemd allows it (SKYSPELL_GATE_MEM, default 2G); and takes the browser lock before opening a browser.
# Settings from git config (set by install-hooks.sh): gate.playwrightCore, gate.browserLock.
set -uo pipefail
mode=${1:-quick}
root=$(git rev-parse --show-toplevel 2>/dev/null || pwd)
cd "$root" || exit 2

say() { printf 'gate: %s\n' "$*" >&2; }

wait_for_room() {
  local max_load=${SKYSPELL_GATE_MAX_LOAD:-6} min_mem=${SKYSPELL_GATE_MIN_MEM_MB:-2048} wait_s=${SKYSPELL_GATE_WAIT_S:-600} waited=0 load mem
  while :; do
    load=$(cut -d' ' -f1 /proc/loadavg 2>/dev/null || echo 0)
    mem=$(awk '/MemAvailable/ { print int($2 / 1024) }' /proc/meminfo 2>/dev/null || echo 999999)
    if awk -v l="$load" -v m="$max_load" 'BEGIN { exit !(l <= m) }' && [ "$mem" -ge "$min_mem" ]; then return 0; fi
    if [ "$waited" -ge "$wait_s" ]; then
      say "the machine stayed busy for ${wait_s}s (load $load, ${mem} MB available); not run."
      say "Run it again when the machine is quieter: scripts/gate.sh $mode"
      exit 1
    fi
    [ "$waited" -eq 0 ] && say "the machine is busy (load $load, ${mem} MB available); waiting for it to settle..."
    sleep 15; waited=$((waited + 15))
  done
}

# its own memory cap, where a user systemd is there to give one; otherwise as is
capped() {
  if command -v systemd-run >/dev/null 2>&1 && systemd-run --user --scope --quiet -p MemoryMax=64M true >/dev/null 2>&1; then
    systemd-run --user --scope --quiet -p MemoryMax="${SKYSPELL_GATE_MEM:-2G}" -p MemorySwapMax=0 -- "$@"
  else
    "$@"
  fi
}

playwright() {
  local pw=${PLAYWRIGHT_CORE:-$(git config --get gate.playwrightCore || true)}
  if [ -z "$pw" ]; then pw=$(node -e "try { console.log(require('path').dirname(require.resolve('playwright-core/package.json'))) } catch {}" 2>/dev/null); fi
  if [ -z "$pw" ] || [ ! -d "$pw" ]; then
    say "no Playwright: set PLAYWRIGHT_CORE to a playwright-core install (with its browsers), or"
    say "  git config gate.playwrightCore /path/to/node_modules/playwright-core"
    exit 1
  fi
  export PLAYWRIGHT_CORE=$pw
}

# the browsers a run needs must be installed: one sentence and a stop, rather than a test that waits on a launch
need_browsers() {
  local missing
  missing=$(node --input-type=module -e "
    import fs from 'node:fs'; import path from 'node:path'; import { pathToFileURL } from 'node:url'
    const pw = await import(pathToFileURL(path.join(process.env.PLAYWRIGHT_CORE, 'index.mjs')).href)
    const out = []
    for (const b of process.argv.slice(1)) { let p = ''; try { p = (pw[b] || pw.default[b]).executablePath() } catch {} if (!p || !fs.existsSync(p)) out.push(b) }
    console.log(out.join(' '))" "$@" 2>/dev/null) || missing="$*"
  if [ -n "$missing" ]; then
    say "the browser this needs is not installed ($missing): install it with npx playwright-core install $missing, or pick another with SKYSPELL_SMOKE_BROWSER (smoke) or SKYSPELL_BROWSERS (full)."
    exit 1
  fi
}

# one headless browser at a time on the machine: hold the lock until this script ends
browser_lock() {
  local lock=${SKYSPELL_BROWSER_LOCK:-$(git config --get gate.browserLock || echo /tmp/skyspell-browser.lock)}
  command -v flock >/dev/null 2>&1 || return 0
  exec 9>>"$lock"
  flock -n 9 || { say "waiting for the browser lock ($lock)..."; flock 9; }
}

[ -d node_modules ] || { say "node_modules is missing: run npm ci first"; exit 1; }
start=$(date +%s)
case "$mode" in
  quick)
    wait_for_room
    capped npm test --silent; rc=$? ;;
  smoke)
    playwright; need_browsers "${SKYSPELL_SMOKE_BROWSER:-firefox}"; wait_for_room
    browser_lock; capped node --test test/smoke.test.mjs; rc=$? ;;
  full)
    playwright; need_browsers $(printf %s "${SKYSPELL_BROWSERS:-firefox,chromium}" | tr ',' ' '); wait_for_room
    browser_lock; capped node --test test/browser.test.mjs test/stuck-loops.test.mjs test/capture.test.mjs test/share-browser.test.mjs test/share-network-browser.test.mjs test/share-guard-browser.test.mjs test/toolbar-browser.test.mjs test/replay-browser.test.mjs test/demo-browser.test.mjs test/toast-browser.test.mjs test/present-browser.test.mjs test/work-peek-browser.test.mjs test/local-browser.test.mjs test/page-browser.test.mjs test/pwa-browser.test.mjs; rc=$?
    # the video half of "Show the problem" shares a real window: it needs a display (xvfb-run), and is skipped without one
    if [ "$rc" -eq 0 ]; then
      if command -v xvfb-run >/dev/null 2>&1; then SKYSPELL_HEADED=1 capped xvfb-run -a -s "-screen 0 1600x1000x24" node --test test/demo-video-browser.test.mjs; rc=$?
      else say "no xvfb-run: the screen-sharing video checks (test/demo-video-browser.test.mjs) were skipped"; fi
    fi ;;
  *) say "unknown mode $mode (quick, smoke or full)"; exit 2 ;;
esac
if [ "$rc" -ne 0 ]; then
  say "$mode FAILED after $(( $(date +%s) - start ))s (exit $rc). Fix it before committing or pushing."
  [ "$rc" -eq 137 ] && say "exit 137: the step hit its memory cap (SKYSPELL_GATE_MEM=${SKYSPELL_GATE_MEM:-2G})."
  exit "$rc"
fi
say "$mode passed in $(( $(date +%s) - start ))s"
