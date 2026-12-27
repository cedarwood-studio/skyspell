// The per-launch secret for a run on a shared computer. The launcher opens `/?t=<token>`; the first request with that token
// is answered with a cookie (HttpOnly, SameSite=Strict) and a redirect to `/`, and the token is spent. Every later request
// and the WebSocket must carry the cookie. A new launch has a new token and forgets every cookie.
import crypto from 'node:crypto'

const MAX_SESSIONS = 50
const same = (a: unknown, b: unknown) => { const x = Buffer.from(String(a)), y = Buffer.from(String(b)); return x.length === y.length && crypto.timingSafeEqual(x, y) }

export class LaunchAuth {

  declare fixed: boolean; declare name: string; declare sessions: Set<string>; declare spent: boolean; declare token: string
  constructor({ token = crypto.randomBytes(24).toString('base64url'), port = 0, fixed = false } = {}) {
    this.token = token
    this.fixed = fixed   // a token the operator chose (SKYSPELL_TOKEN): it works every time, not once
    this.spent = false
    this.sessions = new Set()
    this.name = `skyspell-${port}`   // (cookies are shared by every port of a host name, so each port's cookie has its own name)
  }
  setPort(port: number) { this.name = `skyspell-${port}` }
  // the cookie's value from a request, or ''
  cookie(req: { headers: { cookie?: string } }) {
    for (const part of String(req.headers.cookie || '').split(';')) {
      const i = part.indexOf('=')
      if (i > 0 && part.slice(0, i).trim() === this.name) return part.slice(i + 1).trim()
    }
    return ''
  }
  ok(req: { headers: { cookie?: string } }) {
    const c = this.cookie(req)
    return !!c && this.sessions.has(c)
  }
  // the token once: a cookie value, or null (wrong, or already used)
  exchange(given: string | null) {
    if ((this.spent && !this.fixed) || !given || !same(given, this.token)) return null
    this.spent = true
    const sid = crypto.randomBytes(24).toString('base64url')
    // (the cast: a set this full has a first value)
    if (this.sessions.size >= MAX_SESSIONS) this.sessions.delete(this.sessions.values().next().value as string)
    this.sessions.add(sid)
    return sid
  }
  setCookie(sid: string, secure = false) { return `${this.name}=${sid}; Path=/; HttpOnly; SameSite=Strict${secure ? '; Secure' : ''}` }
}
