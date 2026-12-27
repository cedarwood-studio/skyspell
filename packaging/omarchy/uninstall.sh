#!/bin/bash
# Takes out what install.sh put in: the service, the helper scripts and the Waybar module. Your apps, settings and keys
# (the state and config folders Skyspell itself uses) are left alone. It shows every change first and makes none until
# you say yes.
#
#   packaging/omarchy/uninstall.sh [--dry-run] [--yes] [--purge] [--remove-package]
#     --purge            also delete omarchy.env (the port and the launch token)
#     --remove-package   also remove the skyspell-app package (sudo pacman -R)
set -euo pipefail

CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}"
SHARE="$HOME/.local/share/skyspell-omarchy"
UNIT="$CONFIG/systemd/user/skyspell.service"
ENV_FILE="$CONFIG/skyspell/omarchy.env"
WAYBAR="$CONFIG/waybar/config.jsonc"
[ -f "$WAYBAR" ] || WAYBAR="$CONFIG/waybar/config"
TAG='// skyspell-omarchy'

dry=0 yes=0 purge=0 package=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) dry=1 ;;
    --yes) yes=1 ;;
    --purge) purge=1 ;;
    --remove-package) package=1 ;;
    -h|--help) sed -n '2,9p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "uninstall.sh: unknown option $1 (see --help)" >&2; exit 2 ;;
  esac
  shift
done
if [ "$(id -u)" = 0 ]; then echo "uninstall.sh: run it as yourself, not as root." >&2; exit 1; fi

plan=()
step() { plan+=("$1"); }
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

unit=0
if [ -e "$UNIT" ] || systemctl --user is-enabled --quiet skyspell.service 2>/dev/null; then
  unit=1
  step "Stop and disable skyspell.service, delete $UNIT and reload systemd's user units."
fi
[ -d "$SHARE" ] && step "Delete $SHARE (the service's start script and the Waybar helper)."
waybar=0
if [ -f "$WAYBAR" ] && grep -qF "$TAG" "$WAYBAR"; then
  grep -vF "$TAG" "$WAYBAR" > "$tmp/waybar" || true
  waybar=1
  step "Take the lines that end in $TAG out of $WAYBAR, and reload Waybar:"$'\n'"$(diff -u "$WAYBAR" "$tmp/waybar" || true)"
fi
if [ -f "$ENV_FILE" ]; then
  if [ "$purge" = 1 ]; then step "Delete $ENV_FILE (the port and the launch token)."; else echo "Kept: $ENV_FILE (--purge deletes it)."; fi
fi
if [ "$package" = 1 ]; then
  if pacman -Q skyspell-app >/dev/null 2>&1; then step "Remove the skyspell-app package (sudo pacman -R skyspell-app)."; else echo "Package: skyspell-app is not installed."; package=0; fi
fi
[ -f "$WAYBAR.skyspell-backup" ] && echo "Kept: $WAYBAR.skyspell-backup, the copy install.sh made before it edited the config (delete it when you no longer want it)."

if [ ${#plan[@]} -eq 0 ]; then echo "Nothing to take out."; exit 0; fi
echo
echo "This will:"
n=0; for s in "${plan[@]}"; do n=$((n + 1)); printf '%d. %s\n' "$n" "$s"; done
echo
if [ "$dry" = 1 ]; then echo "(--dry-run: nothing was changed)"; exit 0; fi
if [ "$yes" != 1 ]; then
  read -r -p "Make these changes? [y/N] " answer
  case "$answer" in y|Y|yes|Yes) ;; *) echo "Nothing was changed."; exit 1 ;; esac
fi

if [ "$unit" = 1 ]; then
  systemctl --user disable --now skyspell.service 2>/dev/null || true
  rm -f "$UNIT"
  systemctl --user daemon-reload
fi
rm -rf "$SHARE"
if [ "$waybar" = 1 ]; then
  cat "$tmp/waybar" > "$WAYBAR"
  if command -v omarchy-restart-waybar >/dev/null 2>&1; then omarchy-restart-waybar; else pkill -SIGUSR2 -x waybar || true; fi
fi
[ "$purge" = 1 ] && rm -f "$ENV_FILE"
[ "$package" = 1 ] && sudo pacman -R skyspell-app
echo "Done."
