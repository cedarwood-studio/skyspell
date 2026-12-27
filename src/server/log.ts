// The server's log line: a timestamp, the text, and every secret this process has seen masked (config/secrets.ts).
import { redact } from '../config/secrets.ts'

export const log = (m: unknown) => console.log(redact(`${new Date().toISOString().replace(/\.\d+Z$/, 'Z')} ${m}`))
