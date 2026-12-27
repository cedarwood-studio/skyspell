#!/usr/bin/env node
// Checks the files of this repository for things that must never be published in it: assistant attribution lines and
// session links, paths of a particular machine, private network names, email addresses other than the project's
// contact and the documentation domains, claims the code cannot back, and upstream projects' issue and pull request
// links. CI runs it on every push; `--release` adds the checks for a release tree (no placeholders left, no internal
// files). `--names FILE` adds patterns kept outside the repository, one regular expression per line (`label: regex`
// also works; `#` starts a comment), so names that must not appear are never written here.
//
//   node scripts/public-tree-check.mjs [--release] [--names FILE] [dir]
//
// Prints one line per finding (file:line: rule: the matched text) and exits 1 if there is any. A file marked
// `export-ignore` in .gitattributes is not part of a release tree and is skipped.
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

const args = process.argv.slice(2)
const RELEASE = args.includes('--release')
const namesAt = args.indexOf('--names')
const NAMES_FILE = namesAt >= 0 ? args[namesAt + 1] : null
const ROOT = path.resolve(args.find((a, i) => !a.startsWith('--') && i !== namesAt + 1) || path.join(path.dirname(new URL(import.meta.url).pathname), '..'))
const NAMES = NAMES_FILE ? fs.readFileSync(NAMES_FILE, 'utf8').split('\n').map(l => l.replace(/^\s*#.*$/, '').trim()).filter(Boolean)
  .map(l => { const m = /^([a-z][\w -]*):\s+(.+)$/i.exec(l); return [m ? `name (${m[1]})` : 'name', new RegExp(m ? m[2] : l, 'i')] }) : []
const SELF = 'scripts/public-tree-check.mjs'

const CONTACT = 'hello@skyspell.app'
const DOC_DOMAIN = /^((.+\.)?example(\.(com|org|net|dev))?|standin-[a-z]+\.net)$/

// [rule, regex, which files (default: every text file)]
const RULES = [
  ['attribution', /Co-Authored-By:|Claude-Session:|Generated with \[?Claude Code|claude\.ai\/code|\u{1F916}/iu],
  ['machine path', /\/home\/(?!sandbox\b)[a-z][\w.-]*\/|\/Users\/[A-Za-z][\w.-]*\/|[A-Z]:\\Users\\/],
  ['private network name', /\btail[0-9a-f]{4,}\.ts\.net\b/i],
  ['banned phrase', /\bmake it so\b|\bstar ?trek\b|\bstarfleet\b|\bpicard\b|\bholodeck\b|\bjedi\b|\bstar wars\b/i],
  ['product framing', /\bChatGPT\b|\bCodex\b/],
  ['claim', /\b(audited|security audit|certified|guaranteed|military[- ]grade|bank[- ]grade|unhackable|(100%|completely|fully|totally) (private|secure))\b/i, f => f.endsWith('.md')],
  ['earlier project name', /\bLU_|\b__lu|\blu-|\blu[A-Z]|\bLU\b|\bspike\b|live-ui/, f => f !== 'src/config/paths.ts'],
  ['upstream link', /github\.com\/[^/\s]+\/[^/\s]+\/(issues|pull|discussions)\/\d+/i],
]
const RELEASE_RULES = [
  ['placeholder', /RELEASE-TODO|<NAME>|<CLONE-URL>/],
]
const RELEASE_ABSENT = ['docs/release-checklist.md', 'docs/review-notes.md', 'docs/design']

function files() {
  let list
  try {
    list = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).split('\0').filter(Boolean)
    const attrs = execFileSync('git', ['check-attr', '-z', 'export-ignore', '--stdin'], { cwd: ROOT, input: list.join('\0'), encoding: 'utf8' }).split('\0')
    const ignored = new Set()
    for (let i = 0; i + 2 < attrs.length; i += 3) if (attrs[i + 2] === 'set') ignored.add(attrs[i])
    list = list.filter(f => !ignored.has(f))
  } catch {
    list = []
    const walk = d => { for (const e of fs.readdirSync(path.join(ROOT, d), { withFileTypes: true })) {
      const p = d ? `${d}/${e.name}` : e.name
      if (e.name === '.git' || e.name === 'node_modules') continue
      if (e.isDirectory()) walk(p); else if (e.isFile()) list.push(p)
    } }
    walk('')
  }
  return list.filter(f => f !== SELF && fs.existsSync(path.join(ROOT, f)))
}

const findings = []
const add = (f, n, rule, text) => findings.push(`${f}:${n}: ${rule}: ${String(text).slice(0, 80)}`)
const vendor = f => f.startsWith('public/vendor/')

for (const f of files()) {
  const buf = fs.readFileSync(path.join(ROOT, f))
  if (buf.includes(0)) continue   // binary
  const lines = buf.toString('utf8').split('\n')
  lines.forEach((line, i) => {
    const n = i + 1
    for (const [rule, re, only] of [...RULES, ...(RELEASE ? RELEASE_RULES : []), ...NAMES]) {
      if (only && !only(f)) continue
      if (vendor(f) && rule !== 'attribution') continue   // third-party code and its notices, as published upstream
      const m = re.exec(line)
      if (m) add(f, n, rule, m[0])
    }
    if (vendor(f)) return
    for (const m of line.matchAll(/(^|[^\w/:.@-])([A-Za-z0-9._%+-]+)@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})\b/g)) {
      const addr = `${m[2]}@${m[3]}`.toLowerCase()
      if (addr === CONTACT || DOC_DOMAIN.test(m[3].toLowerCase())) continue
      add(f, n, 'email address', addr)
    }
  })
}
if (RELEASE) for (const p of RELEASE_ABSENT) if (fs.existsSync(path.join(ROOT, p)) && files().some(f => f === p || f.startsWith(p + '/'))) add(p, 0, 'internal file in a release tree', p)

if (findings.length) {
  console.log(findings.join('\n'))
  console.log(`\n${findings.length} finding(s). Remove each, or generalize it (an example.org address, a config value).`)
  process.exit(1)
}
console.log(`public tree check: clean${RELEASE ? ' (release)' : ''}`)
