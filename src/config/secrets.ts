// The secrets this process has handled (an API key, the launch token, a session value), so that nothing it writes or sends
// can carry one by accident: a vendor's error text that echoes a key, an exception that includes a URL with `?key=`.
// `redact` is applied to every log line, every line of a session transcript and every message to the page.
const known = new Set<string>()

export function remember<T>(value: T): T {
  const v = String(value || '')
  if (v.length >= 8) known.add(v)
  return value
}
export function forget(value: unknown) { known.delete(String(value || '')) }
export function redact(text: unknown): string {
  let s = String(text)
  for (const k of known) {
    if (s.includes(k)) s = s.split(k).join('[key]')
    // inside a JSON string a key has no characters that change; inside a URL it may be percent-encoded
    const e = encodeURIComponent(k)
    if (e !== k && s.includes(e)) s = s.split(e).join('[key]')
  }
  return s
}
// A key typed or pasted into a form: one line with no spaces, of a plausible length. Returns the key or an error sentence.
export function cleanKey(raw: unknown): { key: string } | { error: string } {
  const k = String(raw ?? '').trim()
  if (!k) return { error: 'Paste the key first.' }
  if (/\s/.test(k)) return { error: 'That has a space or a line break inside it. A key is one unbroken piece of text: copy it again and paste only that.' }
  if (k.length < 16 || k.length > 400 || !/^[\x21-\x7e]+$/.test(k)) return { error: 'That does not look like a key (they are one long piece of letters and numbers). Copy it again from the vendor\'s page.' }
  return { key: k }
}
