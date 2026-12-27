// The key reader: a model's key from its api_key_cmd, the environment or the config file's `keys`, read once and kept for the
// life of the process (every key read is registered with the log redaction, config/secrets.ts).
import { spawnSync } from 'node:child_process'
import { findKey } from '../config/settings.ts'
import { remember } from '../config/secrets.ts'
import { NO_KEY } from '../pipeline/models.ts'
import type { Config } from '../config/types.ts'

// where a model or a voice gets its key (the fields ModelSettings and VoiceSettings share), and whether it needs none
type KeyFrom = { api_key_env?: string | null, api_key_cmd?: string[] | null, no_key?: boolean }

// Where a key comes from, in this order: api_key_cmd, then the environment (config/settings.ts lists the names), then the config
// file's `keys`.
export const hasKey = (L: KeyFrom) => !!(L.no_key || L.api_key_cmd || (L.api_key_env && findKey(L.api_key_env).value))

const keys = new Map<string, string>()
export function readKey(cfg: Pick<Config, 'cwd'>, L: KeyFrom) {
  const id = JSON.stringify([L.api_key_cmd, L.api_key_env])
  // (the cast: has() said it is there)
  if (keys.has(id)) return keys.get(id) as string
  let k = ''
  if (L.api_key_cmd) {
    const r = spawnSync(L.api_key_cmd[0], L.api_key_cmd.slice(1), { cwd: cfg.cwd, encoding: 'utf8', timeout: 20000 })
    k = r.status === 0 ? (r.stdout || '').trim() : ''
  } else if (L.api_key_env) k = findKey(L.api_key_env).value
  if (k) keys.set(id, remember(k))
  // a host that needs no key (build.provider "custom" with no api_key_env): pipeline/models.ts sends no authorization header
  return k || (L.no_key ? NO_KEY : '')
}
