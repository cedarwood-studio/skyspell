# Arch Linux package (AUR: skyspell-app)

These files build the AUR package `skyspell-app` from the release tarball of the public repository. They are not part of the npm package.

The package is not published yet. It will follow the first tagged release: until that tag exists, the tarball the PKGBUILD downloads does not, and the build fails.

## What it installs

- The app under `/usr/lib/skyspell-app`: the files the npm package ships (the `files` list in `package.json`, as `npm pack` selects them, with `src/` compiled to `dist/` by the prepack script) and their production dependencies (`npm ci --omit=dev`). The build installs the dev dependencies in the source folder first, because the compile needs TypeScript.
- The command `/usr/bin/skyspell-app`, a small shell launcher for `bin/skyspell-app.mjs`. There is no `skyspell` command: an unrelated program owns that name.
- The license at `/usr/share/licenses/skyspell-app/LICENSE`.
- A desktop entry, `skyspell-app.desktop`, with the icon `assets/skyspell-fairy.svg` as `skyspell-app.svg` in the hicolor theme. It opens in a terminal, because the server runs there and stops with Ctrl+C.

## Dependencies

- `nodejs>=22.18` at run time (the launcher refuses an older one), `npm` to build.
- `bubblewrap`, optional. Skyspell runs esbuild inside bubblewrap (`/usr/bin/bwrap`, no network) to bundle the online libraries of an app that is being shared; without it, Share on such an app says why it cannot, and downloading the app as a file still works. The optional background team also runs inside it (and needs systemd and Claude Code as well). Everything else works without it.
- `arch` lists `x86_64` and `aarch64` because esbuild, a production dependency, installs a native binary for the build machine.

## At release

1. Tag `v0.1.0` in the public repository, so the tarball at `https://github.com/cedarwood-studio/skyspell/archive/refs/tags/v0.1.0.tar.gz` exists.
2. Replace the `SKIP` checksums: run `updpkgsums` in this folder.
3. Build in a clean chroot (`extra-x86_64-build`, or `makepkg -s` for a first try), then check with `namcap PKGBUILD` and `namcap skyspell-app-0.1.0-1-*.pkg.tar.zst`.
4. Write `.SRCINFO` again from the PKGBUILD: `makepkg --printsrcinfo > .SRCINFO`. The copy here was written by hand to match.
5. Push `PKGBUILD`, `.SRCINFO` and `skyspell-app.desktop` to the AUR repository `skyspell-app`.

## Running it

`skyspell-app` starts the server on `127.0.0.1` and opens the browser on a one-time link, as `npx skyspell-app` does. Settings and keys work as described in `/usr/lib/skyspell-app/docs/run-it.md`; nothing is written under `/usr/lib/skyspell-app`.

## On Omarchy

[`../omarchy`](../omarchy) installs this package, runs Skyspell as a systemd user service, and adds a Waybar module that shows whether it is running and opens it on click.

## Known rough edges

- The hints Skyspell prints name `npm start` as the way to start it again, because it recognizes only a clone and a `node_modules` install (`startCommand` in `src/server/launch.ts`). Under this package the command is `skyspell-app`.
