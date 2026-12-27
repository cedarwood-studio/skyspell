// The pid file in the state folder: which running Skyspell uses it. Two at once keep separate spending totals and
// separate lists of apps in memory, each writing over the other's files, so a second one is told at start. A pid file
// whose process is gone (a crash, a kill) is taken over.
import fs from 'node:fs'
import path from 'node:path'

export const PID_FILE = 'skyspell.pid'

// whether a process with this id is running (EPERM: it is, as another user)
export function alive(pid: number): boolean {
  try { process.kill(pid, 0); return true } catch (e) { return typeof e === 'object' && e !== null && 'code' in e && e.code === 'EPERM' }
}

// other: the pid of a live process that already holds the folder (the file is then left as it is), else null.
// release(): removes the file if it is still this process's own.
export function claimStateDir(dir: string, pid: number = process.pid): { file: string, other: number | null, release: () => void } {
  const file = path.join(dir, PID_FILE)
  const holder = (): number => { try { return Number.parseInt(fs.readFileSync(file, 'utf8'), 10) || 0 } catch { return 0 } }
  const was = holder()
  const other = was > 0 && was !== pid && alive(was) ? was : null
  if (!other) {
    try {
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
      const tmp = `${file}.${pid}.tmp`
      fs.writeFileSync(tmp, `${pid}\n`, { mode: 0o600 })
      fs.renameSync(tmp, file)
    } catch { /* a folder that cannot be written: the server says so when it saves */ }
  }
  return { file, other, release: () => { if (!other && holder() === pid) { try { fs.unlinkSync(file) } catch {} } } }
}
