#!/usr/bin/env bash
# Turns on the gate's git hooks (.githooks) for this clone and every worktree of it: core.hooksPath is shared
# repository config, and the relative path resolves in each worktree, so a worktree whose branch has no .githooks
# yet runs no hook until it is rebased.
#   scripts/install-hooks.sh [--playwright /path/to/node_modules/playwright-core] [--browser-lock /path/to/lockfile]
set -euo pipefail
cd "$(git rev-parse --show-toplevel)"
while [ $# -gt 0 ]; do
  case "$1" in
    --playwright) git config gate.playwrightCore "$2"; shift 2 ;;
    --browser-lock) git config gate.browserLock "$2"; shift 2 ;;
    *) echo "unknown option $1" >&2; exit 2 ;;
  esac
done
chmod +x .githooks/* scripts/gate.sh
git config core.hooksPath .githooks
echo "hooks on: pre-commit runs scripts/gate.sh quick, pre-push runs scripts/gate.sh smoke"
