// Where a person's own copy of Skyspell keeps its config and its work, on each system: the folders the system itself
// expects (XDG on Linux, Application Support on macOS, %APPDATA% on Windows). Created for the owner alone.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const APP_DIR = 'skyspell'

// { config, state } for a system. `env`, `home` and `platform` are parameters so a test can ask about any system.
export function userDirs({ platform = process.platform, env = process.env, home = os.homedir() } = {}) {
  const abs = (p: string | undefined) => (p && path.isAbsolute(p) ? p : '')
  if (platform === 'win32') {
    const base = path.win32.join(abs(env.APPDATA) || path.win32.join(home, 'AppData', 'Roaming'), APP_DIR)
    return { config: base, state: path.win32.join(base, 'state') }
  }
  if (platform === 'darwin') {
    const base = path.posix.join(home, 'Library', 'Application Support', APP_DIR)
    return { config: base, state: path.posix.join(base, 'state') }
  }
  return {
    config: path.posix.join(abs(env.XDG_CONFIG_HOME) || path.posix.join(home, '.config'), APP_DIR),
    state: path.posix.join(abs(env.XDG_STATE_HOME) || path.posix.join(home, '.local', 'state'), APP_DIR),
  }
}

// Where an earlier release of this tool kept its work on Linux and macOS; a person who ran it before keeps their apps.
// (the folder's name is assembled so the earlier project name is not spelled out in the public tree)
export const legacyStateDir = (home = os.homedir()) => path.join(home, '.local', 'state', ['live', 'ui', 'spike'].join('-'))

// The work folder for a run whose config names none: the system's own place, unless the earlier folder exists (then it stays
// the work folder, even once the new one has been made by some other run, so an earlier install never loses its apps).
export function defaultStateDir(dirs = userDirs(), { exists = fs.existsSync, home = os.homedir() } = {}) {
  const old = legacyStateDir(home)
  return exists(old) ? old : dirs.state
}
