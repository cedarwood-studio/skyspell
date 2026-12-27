#!/bin/bash
# Installs Skyspell on Omarchy (Arch Linux with Hyprland and Waybar): the Arch package from packaging/arch, a systemd user
# service, and a Waybar module that shows whether it is running and opens it on click. It shows every change first and
# makes none until you say yes. See README.md in this folder.
#
#   packaging/omarchy/install.sh [--dry-run] [--yes] [--port N] [--skip-package] [--no-waybar]
set -euo pipefail

HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
CONFIG="${XDG_CONFIG_HOME:-$HOME/.config}"
SHARE="$HOME/.local/share/skyspell-omarchy"
UNIT_DIR="$CONFIG/systemd/user"
ENV_FILE="$CONFIG/skyspell/omarchy.env"
WAYBAR="$CONFIG/waybar/config.jsonc"
[ -f "$WAYBAR" ] || WAYBAR="$CONFIG/waybar/config"

dry=0 yes=0 port=8793 package=1 waybar=1 services=0 replaced=0
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) dry=1 ;;
    --yes) yes=1 ;;
    --port) [ $# -ge 2 ] || { echo "install.sh: --port needs a number" >&2; exit 2; }; port="$2"; shift ;;
    --skip-package) package=0 ;;
    --no-waybar) waybar=0 ;;
    -h|--help) sed -n '2,7p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) echo "install.sh: unknown option $1 (see --help)" >&2; exit 2 ;;
  esac
  shift
done
case "$port" in ''|*[!0-9]*) echo "install.sh: --port needs a number" >&2; exit 2 ;; esac
if [ "$(id -u)" = 0 ]; then echo "install.sh: run it as yourself, not as root: the service and the Waybar module are your own (it asks for sudo where the package needs it)." >&2; exit 1; fi

plan=()
step() { plan+=("$1"); }
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

# 1. the package
if pacman -Q skyspell-app >/dev/null 2>&1; then
  echo "Package: skyspell-app is installed ($(pacman -Q skyspell-app)); it is left as it is."
  package=0
elif [ "$package" = 1 ]; then
  step "Build the Arch package from packaging/arch with makepkg and install it (makepkg -si asks for your password for pacman)."
else
  echo "Package: --skip-package was given, but skyspell-app is not installed; the service will not start until it is (yay -S skyspell-app, or packaging/arch/README.md)."
fi

# 2. the port and the launch token, read by the service and by the Waybar helper
if [ -f "$ENV_FILE" ]; then
  echo "Settings: $ENV_FILE is there and is kept (its port and launch token stay as they are)."
else
  step "Write $ENV_FILE (mode 600): SKYSPELL_PORT=$port and a new random SKYSPELL_TOKEN, the fixed launch token the Waybar module opens the app with."
fi

# 3. the files: each one new, the same (nothing to do), or replaced (the difference is shown)
declare -A files=(
  ["$HERE/skyspell.service"]="$UNIT_DIR/skyspell.service"
  ["$HERE/skyspell-run"]="$SHARE/skyspell-run"
  ["$HERE/skyspell-waybar"]="$SHARE/skyspell-waybar"
)
for src in "$HERE/skyspell.service" "$HERE/skyspell-run" "$HERE/skyspell-waybar"; do
  dst="${files[$src]}"
  if [ ! -e "$dst" ]; then step "Add $dst"
  elif cmp -s "$src" "$dst"; then echo "Unchanged: $dst"
  else step "Replace $dst:"$'\n'"$(diff -u "$dst" "$src" || true)"; replaced=1
  fi
done
# (with the files as they were and the service on, there is nothing to start)
if [ ${#plan[@]} -gt 0 ] || ! systemctl --user is-enabled --quiet skyspell.service 2>/dev/null || ! systemctl --user is-active --quiet skyspell.service 2>/dev/null; then
  services=1
  step "Reload systemd's user units, then enable and start skyspell.service (systemctl --user enable --now skyspell.service)."
fi
# (a service already running keeps the files it started with until it restarts)
if [ "$replaced" = 1 ] && systemctl --user is-active --quiet skyspell.service 2>/dev/null; then
  step "Restart skyspell.service so the replaced files take effect (a voice session running in it ends)."
else
  replaced=0
fi

# 4. the Waybar module
if [ "$waybar" = 1 ]; then
  if [ ! -f "$WAYBAR" ]; then
    echo "Waybar: no config at $CONFIG/waybar/config.jsonc; add the module by hand (README.md)."
    waybar=0
  elif grep -q '"custom/skyspell"' "$WAYBAR"; then
    echo "Waybar: $WAYBAR already has the module; it is left as it is."
    waybar=0
  elif ! command -v node >/dev/null 2>&1 && [ "$package" = 0 ]; then
    echo "Waybar: node is not installed, so the config cannot be edited here; add the module by hand (README.md)."
    waybar=0
  else
    helper="'$SHARE/skyspell-waybar'"
    case "$SHARE" in *"'"*) echo "Waybar: your home folder's name has a quote in it; add the module by hand (README.md)."; waybar=0 ;; esac
  fi
  if [ "$waybar" = 1 ] && command -v node >/dev/null 2>&1; then
    if node "$HERE/waybar-config.mjs" add "$WAYBAR" "$helper" > "$tmp/waybar" 2> "$tmp/waybar.err"; then
      step "Edit $WAYBAR (a copy is kept as $WAYBAR.skyspell-backup; the added lines end in // skyspell-omarchy):"$'\n'"$(diff -u "$WAYBAR" "$tmp/waybar" || true)"
      step "Reload Waybar (omarchy-restart-waybar, or a SIGUSR2 to waybar)."
    else
      echo "Waybar: $WAYBAR was not edited ($(cat "$tmp/waybar.err")); add the module by hand (README.md)."
      waybar=0
    fi
  elif [ "$waybar" = 1 ]; then
    # (node comes with the package: the config is edited after the package is installed, and the difference shown then)
    step "Edit $WAYBAR once node is installed with the package (the difference is shown and asked about then)."
  fi
fi

if [ ${#plan[@]} -eq 0 ]; then echo "Nothing to change."; exit 0; fi
echo
echo "This will:"
n=0; for s in "${plan[@]}"; do n=$((n + 1)); printf '%d. %s\n' "$n" "$s"; done
echo
if [ "$dry" = 1 ]; then echo "(--dry-run: nothing was changed)"; exit 0; fi
if [ "$yes" != 1 ]; then
  read -r -p "Make these changes? [y/N] " answer
  case "$answer" in y|Y|yes|Yes) ;; *) echo "Nothing was changed."; exit 1 ;; esac
fi

if [ "$package" = 1 ]; then
  # (makepkg writes its src/ and pkg/ folders beside the PKGBUILD: a copy keeps them out of the clone)
  cp -R "$HERE/../arch" "$tmp/arch"
  (cd "$tmp/arch" && makepkg -si)
fi
if [ ! -f "$ENV_FILE" ]; then
  install -d -m 700 "$(dirname "$ENV_FILE")"
  token="$(head -c 24 /dev/urandom | base64 | tr '+/' '-_' | tr -d '=\n')"
  (umask 077; printf '# Read by skyspell.service and the Waybar helper (packaging/omarchy). Keep it to yourself: the token opens Skyspell.\nSKYSPELL_PORT=%s\nSKYSPELL_TOKEN=%s\n' "$port" "$token" > "$ENV_FILE")
  unset token
  echo "Wrote $ENV_FILE"
fi
install -Dm644 "$HERE/skyspell.service" "$UNIT_DIR/skyspell.service"
install -Dm755 "$HERE/skyspell-run" "$SHARE/skyspell-run"
install -Dm755 "$HERE/skyspell-waybar" "$SHARE/skyspell-waybar"
if [ "$services" = 1 ]; then
  systemctl --user daemon-reload
  systemctl --user enable --now skyspell.service
  if [ "$replaced" = 1 ]; then systemctl --user restart skyspell.service; fi
fi
if [ "$waybar" = 1 ]; then
  if [ ! -s "$tmp/waybar" ]; then
    if node "$HERE/waybar-config.mjs" add "$WAYBAR" "$helper" > "$tmp/waybar" 2> "$tmp/waybar.err"; then
      diff -u "$WAYBAR" "$tmp/waybar" || true
      if [ "$yes" != 1 ]; then
        read -r -p "Make this change to $WAYBAR? [y/N] " answer
        case "$answer" in y|Y|yes|Yes) ;; *) : > "$tmp/waybar" ;; esac
      fi
    else
      echo "Waybar: $WAYBAR was not edited ($(cat "$tmp/waybar.err")); add the module by hand (README.md)."
    fi
  fi
  if [ -s "$tmp/waybar" ]; then
    cp -p "$WAYBAR" "$WAYBAR.skyspell-backup"
    cat "$tmp/waybar" > "$WAYBAR"
    if command -v omarchy-restart-waybar >/dev/null 2>&1; then omarchy-restart-waybar; else pkill -SIGUSR2 -x waybar || true; fi
    echo "Edited $WAYBAR"
  fi
fi
echo "Done. Click the Skyspell mark in Waybar to open it, or run: $SHARE/skyspell-waybar open"
