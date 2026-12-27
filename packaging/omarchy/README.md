# Skyspell on Omarchy

For Omarchy (Arch Linux with Hyprland and Waybar): Skyspell from the Arch package in [`../arch`](../arch), run as a systemd user service, and a Waybar module that shows whether it is running and opens it in the browser on click. These files are not part of the npm package.

Not published yet: the installer builds the Arch package, which will follow the first tagged release, so it cannot finish before then.

## Install

```sh
packaging/omarchy/install.sh --dry-run   # what it would change, and nothing else
packaging/omarchy/install.sh             # the same list, then it asks before it changes anything
```

Run it as yourself, not with sudo. It first lists every change (a file it would replace or edit is shown as a difference) and makes none until you answer yes. Options: `--yes` (no question), `--port N` (the port, 8793 unless given), `--skip-package` (you installed `skyspell-app` some other way, such as `yay -S skyspell-app`), `--no-waybar` (leave the Waybar config alone). Running it again changes only what is missing or different; when it replaces a file while the service runs, it restarts the service (a voice session running in it ends).

What it does:

1. Builds and installs the `skyspell-app` package from `packaging/arch` with `makepkg -si` (in a copy of that folder, so the clone stays clean), unless it is installed already. The PKGBUILD downloads the release tarball, so this needs the release to exist; see [`../arch/README.md`](../arch/README.md).
2. Writes `~/.config/skyspell/omarchy.env` (in `$XDG_CONFIG_HOME` when that is set; mode 600, folder 700), only if it is not there: `SKYSPELL_PORT` and a random `SKYSPELL_TOKEN`.
3. Adds `~/.config/systemd/user/skyspell.service` and two scripts in `~/.local/share/skyspell-omarchy/`: `skyspell-run`, which the service starts, and `skyspell-waybar`, the module's helper. Then `systemctl --user enable --now skyspell.service`.
4. Adds the module to `~/.config/waybar/config.jsonc`: its settings, and its name first in `modules-right`. Every line it adds ends in `// skyspell-omarchy`, and a copy of the file as it was is kept beside it as `config.jsonc.skyspell-backup`. Then it reloads Waybar (`omarchy-restart-waybar`, or a `SIGUSR2` to `waybar`).

## Keys

A user service does not see the variables your shell sets, so a key exported in `~/.bashrc` does not reach it. Put your keys in Skyspell's config file instead, `~/.config/skyspell/config.json`, readable by you alone (`chmod 600`):

```json
{ "keys": { "google": "...", "openrouter": "..." } }
```

[`docs/run-it.md`](../../docs/run-it.md) lists the keys and settings. After a change, `systemctl --user restart skyspell.service`.

## The Waybar module

- `✦` with the class `running` (it answers on its port), `starting` (the service is on, the server not answering yet) or `stopped`. The tooltip says which. It is checked every 5 seconds, and at once after a click.
- Click: starts the service if it is stopped, waits for it to answer, then opens `http://localhost:<port>/?t=<token>` with `xdg-open`.
- Right-click: stops the service.
- `SKYSPELL_WAYBAR_ICON` in Waybar's environment changes the mark.

To style it, add to `~/.config/waybar/style.css`, for example:

```css
#custom-skyspell.stopped { opacity: 0.5; }
#custom-skyspell.starting { opacity: 0.75; }
```

To add it by hand (when the installer could not edit the config), put this in the config, and `"custom/skyspell"` in one of the module lists (Waybar runs these through the shell, which fills in `$HOME`):

```jsonc
"custom/skyspell": {
  "exec": "\"$HOME/.local/share/skyspell-omarchy/skyspell-waybar\" status",
  "return-type": "json", "interval": 5, "signal": 8,
  "on-click": "\"$HOME/.local/share/skyspell-omarchy/skyspell-waybar\" open",
  "on-click-right": "\"$HOME/.local/share/skyspell-omarchy/skyspell-waybar\" stop"
}
```

## The launch link and its token

Skyspell started by hand prints a link with a new one-time token at each start (`http://localhost:<port>/?t=<token>`), and the first visit with it is answered with a cookie (`src/server/localauth.ts`). It writes the link nowhere else. A module that opens the app at any time needs a link that works more than once, so the service runs with a fixed token instead (`SKYSPELL_TOKEN`, from `omarchy.env`), the setting [`docs/run-it.md`](../../docs/run-it.md) describes. The server still listens on this computer only.

- The token is in `omarchy.env`, readable by you alone. Anyone who has it can use Skyspell, and spend your keys, while it runs. To change it, delete the file, run `install.sh` again and restart the service.
- The journal keeps what the service prints, so `skyspell-run` replaces the token in every line with `(hidden)`. Skyspell's own warning at each start, that a fixed token is set, names no token.
- The helper reads the token from the file and never prints it. It does pass the link to `xdg-open` on its command line, where other programs of yours can see it while the browser starts, and the browser keeps the link in its history.

## Uninstall

```sh
packaging/omarchy/uninstall.sh --dry-run
packaging/omarchy/uninstall.sh
```

It lists what it will take out and asks first: the service (stopped, disabled and deleted), `~/.local/share/skyspell-omarchy/`, and the lines ending in `// skyspell-omarchy` in the Waybar config. `--purge` also deletes `omarchy.env`; `--remove-package` also runs `sudo pacman -R skyspell-app`. Your apps, settings and keys (Skyspell's own state and config folders) and the Waybar backup are left alone. On a Waybar config with one entry per line, as Omarchy's is, taking the lines out leaves it as it was; where the installer had to split a line (a list written on one line), the split stays, and the backup has the original.

## Logs

```sh
journalctl --user -u skyspell.service -f
systemctl --user status skyspell.service
```

## What was checked, and what was not

This setup is untested on a real Omarchy desktop.

Checked: `bash -n` on every script; `systemd-analyze --user verify` on the unit, with its paths pointed at the files in this folder; the install and uninstall scripts end to end against a scratch home folder with stand-ins for `pacman`, `makepkg`, `systemctl`, `xdg-open` and `pkill` (a dry run that changes nothing, an install, a second run that finds nothing to change, a replaced script that restarts the service, and an uninstall that leaves an Omarchy-style Waybar config exactly as it was), and that the token appears in none of their output; the Waybar config edit on that layout and on one written on a single line, both still parsing.

Not run: `shellcheck` (not available where this was checked), Hyprland, Waybar itself, a real systemd user session, `makepkg` and the package build, `notify-send`, and the module on a real bar.
