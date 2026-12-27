// The user's own conventions: their time zone and language list as their browser reports them (the page's hello), and
// what follows from those: today's date and the time where they are, the weekday, a 12- or 24-hour clock, the order of a
// date's parts, and the units (US customary or metric). A model is told them in one line (conventionsLine), so a date is
// never the server's (a server in UTC once gave the date in UTC) and a temperature comes in the units the user reads.
// These are the browser's settings and nothing else: no location is looked up, and the zone is never turned into a place.
// A preference the user says out loud (Celsius, a 24-hour clock) overrides the derived default (Prefs, kept in the state
// folder by server/conventions-store.ts). Imports nothing else in src/.

export type UserLocale = { zone: string, locales: string[] }
export type Units = 'us' | 'metric'
export type Prefs = { units?: Units, clock?: '12' | '24' }
export type Conventions = {
  zone: string, locale: string, region: string, fromBrowser: boolean,
  iso: string, weekday: string, time: string, hour12: boolean, dateOrder: 'MDY' | 'DMY' | 'YMD',
  units: Units, temperature: 'F' | 'C', set: { units: boolean, clock: boolean },
}

// regions that use US customary units day to day (miles, pounds, Fahrenheit), and the few more that read temperatures in
// Fahrenheit but measure in metric; everywhere else, metric and Celsius
const US_UNITS = new Set(['US', 'PR', 'GU', 'VI', 'AS', 'MP', 'UM', 'LR'])
const FAHRENHEIT = new Set([...US_UNITS, 'BS', 'BZ', 'KY', 'PW', 'FM', 'MH'])
const ZONE = /^[A-Za-z][A-Za-z0-9_+\-/]{0,63}$/
const TAG = /^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8}){0,6}$/

// a real IANA time zone name (one this Node's ICU knows), or null
export function checkZone(z: unknown): string | null {
  if (typeof z !== 'string' || !ZONE.test(z)) return null
  try { return new Intl.DateTimeFormat('en-US', { timeZone: z }).resolvedOptions().timeZone } catch { return null }
}
// well-formed language tags, canonical, at most 8 of them; the rest dropped
export function checkLocales(list: unknown): string[] {
  if (!Array.isArray(list)) return []
  const out: string[] = []
  for (const t of list.slice(0, 16)) {
    if (typeof t !== 'string' || t.length > 35 || !TAG.test(t)) continue
    try { const [c] = Intl.getCanonicalLocales(t); if (c && !out.includes(c)) out.push(c) } catch {}
    if (out.length >= 8) break
  }
  return out
}
// what the page said, checked: { zone, locales } with only what passed (either may be missing)
export function checkUserLocale(m: { zone?: unknown, locales?: unknown } | null | undefined): Partial<UserLocale> {
  const zone = checkZone(m?.zone), locales = checkLocales(m?.locales)
  return { ...(zone ? { zone } : {}), ...(locales.length ? { locales } : {}) }
}
export const serverZone = () => checkZone(Intl.DateTimeFormat().resolvedOptions().timeZone) || 'UTC'

// Which language tag sets the region (units) and the formats. The first tag decides; when it names no region (`en`), a
// later tag of the same language that does (`en-GB` in `en, en-GB`) says which one is meant; else the language's
// likeliest region from the locale data (`en` is `US`, `de` is `DE`, `pt` is `BR`). A tag of another language never
// decides (in `de, en-US` the user is German-speaking, not American). The zone is never used to guess a country.
export function pickLocale(tags: string[]): { locale: string, region: string } {
  const first = tags[0] || 'en-US'
  const info = (t: string) => { try { const l = new Intl.Locale(t); return { lang: l.language, region: l.region || '' } } catch { return { lang: '', region: '' } } }
  const f = info(first)
  let locale = first, region = f.region
  if (!region) {
    const same = tags.slice(1).find(t => { const i = info(t); return i.lang === f.lang && !!i.region })
    if (same) { locale = same; region = info(same).region }
  }
  if (!region) { try { region = new Intl.Locale(first).maximize().region || '' } catch {} }
  return { locale, region: region || 'US' }
}

// the conventions for a user (their browser's zone and languages, else this server's zone and en-US), with their
// spoken preferences over the derived ones, at a moment
export function conventions(user: Partial<UserLocale> | null | undefined, prefs: Prefs = {}, now = new Date()): Conventions {
  const zone = checkZone(user?.zone) || serverZone()
  const { locale, region } = pickLocale(checkLocales(user?.locales))
  const parts = (opts: Intl.DateTimeFormatOptions, loc = 'en-US') => new Intl.DateTimeFormat(loc, { timeZone: zone, ...opts }).formatToParts(now)
  const get = (ps: Intl.DateTimeFormatPart[], t: string) => ps.find(p => p.type === t)?.value || ''
  const d = parts({ year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'long' })
  const iso = `${get(d, 'year')}-${get(d, 'month')}-${get(d, 'day')}`
  let derived12 = false
  try { const hc = new Intl.DateTimeFormat(locale, { hour: 'numeric', timeZone: zone }).resolvedOptions().hourCycle; derived12 = hc === 'h12' || hc === 'h11' } catch {}
  const hour12 = prefs.clock ? prefs.clock === '12' : derived12
  const t = parts({ hour: 'numeric', minute: '2-digit', hour12 })
  const time = hour12 ? `${get(t, 'hour')}:${get(t, 'minute')} ${get(t, 'dayPeriod').toUpperCase()}` : `${get(t, 'hour').padStart(2, '0')}:${get(t, 'minute')}`
  let order: Conventions['dateOrder'] = 'MDY'
  try {
    const seq = new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'numeric', day: 'numeric', timeZone: zone }).formatToParts(now).map(p => p.type).filter(x => x === 'year' || x === 'month' || x === 'day').map(x => x[0].toUpperCase()).join('')
    if (seq === 'DMY' || seq === 'YMD' || seq === 'MDY') order = seq
  } catch {}
  const units: Units = prefs.units || (US_UNITS.has(region) ? 'us' : 'metric')
  const temperature = prefs.units ? (prefs.units === 'us' ? 'F' : 'C') : FAHRENHEIT.has(region) ? 'F' : 'C'
  return { zone, locale, region, fromBrowser: !!checkZone(user?.zone), iso, weekday: get(d, 'weekday'), time, hour12, dateOrder: order, units, temperature, set: { units: !!prefs.units, clock: !!prefs.clock } }
}

const ORDER = { MDY: 'month/day/year', DMY: 'day/month/year', YMD: 'year-month-day' }
// The one line a model is told: the date and time where the user is, the zone's name (only the name: it is not a place
// the user is at), the clock, the date order and the units, and to use them.
export function conventionsLine(c: Conventions) {
  // (the UK measures in metric but signs roads in miles and mph, and its forecasts give wind in mph)
  const unitWords = c.units === 'us'
    ? `US units (°${c.temperature}, miles, mph, inches, pounds)`
    : c.region === 'GB' && !c.set.units
      ? `metric units (°${c.temperature}, millimeters, kilograms), with miles and mph for road distances and speeds`
      : `metric units (°${c.temperature}, kilometers, km/h, millimeters, kilograms)`
  return `The user's conventions (their browser's settings): it is ${c.weekday}, ${c.iso}, ${c.time} in their time zone, ${c.zone}${c.fromBrowser ? '' : ' (the server\'s; their browser gave none)'}. Use a ${c.hour12 ? '12' : '24'}-hour clock, ${ORDER[c.dateOrder]} dates and ${unitWords}${c.set.units || c.set.clock ? ', as they asked' : ''}: where a service takes a unit parameter, ask for these units, and say and show values in them. The zone name is a setting, not where they are.`
}
