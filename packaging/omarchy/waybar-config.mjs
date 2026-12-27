// Adds the Skyspell module to a Waybar config (JSON with comments, as Omarchy's config.jsonc is) and prints the new text;
// install.sh shows the difference before it writes anything. Every line it adds ends in the TAG comment, so uninstall.sh
// can take them out again with sed, comments and layout of the rest left as they were.
//   node waybar-config.mjs add <config file> <helper path>
// Exits 1 with a reason when the file is not laid out as expected (the README then says what to add by hand).
import fs from 'node:fs'

const TAG = '// skyspell-omarchy'
const [cmd, file, helper] = process.argv.slice(2)
if (cmd !== 'add' || !file || !helper) { console.error('usage: node waybar-config.mjs add <config file> <helper path>'); process.exit(2) }
const text = fs.readFileSync(file, 'utf8')
const fail = why => { console.error(why); process.exit(1) }
if (text.includes('"custom/skyspell"')) fail('the config already names custom/skyspell')

// the config's code, with the comments taken out and each string kept whole: [offset, token] pairs, where a token is one
// character or a string with its quotes
function tokens(s) {
  const out = []
  for (let i = 0; i < s.length; i++) {
    const c = s[i], d = s[i + 1]
    if (c === '"') { let j = i + 1; while (j < s.length && s[j] !== '"') j += s[j] === '\\' ? 2 : 1; out.push([i, s.slice(i, j + 1)]); i = j }
    else if (c === '/' && d === '/') { while (i < s.length && s[i] !== '\n') i++ }
    else if (c === '/' && d === '*') { const j = s.indexOf('*/', i + 2); i = j < 0 ? s.length : j + 1 }
    else if (!/\s/.test(c)) out.push([i, c])
  }
  return out
}
const T = tokens(text)
// the top object (the first bar, where the config is a list of bars) and its "modules-right": [ ... ]
const top = T.find(([, t]) => t === '{')
const k = T.findIndex(([, t], n) => t === '"modules-right"' && T[n + 1]?.[1] === ':' && T[n + 2]?.[1] === '[')
if (!top || k < 0 || top[0] > T[k][0]) fail('the config is not laid out as expected (an object with a "modules-right" list)')
const open = T[k + 2][0], empty = T[k + 3]?.[1] === ']'

// a line put in just after the character at offset `at`: before the end of that line when nothing else is on it, else
// with the rest of the line moved to the next one (the tag comment would otherwise hide it)
const after = (s, at, line) => {
  const rest = s.slice(at + 1).match(/^[ \t]*(?=\r?\n|$)/)
  return s.slice(0, at + 1) + '\n' + line + (rest ? '' : '\n') + s.slice(at + 1)
}
const run = helper.replace(/[\\"]/g, '\\$&')
const module = `  "custom/skyspell": { "exec": "${run} status", "return-type": "json", "interval": 5, "signal": 8, "on-click": "${run} open", "on-click-right": "${run} stop" }, ${TAG}`
// the module's name first in the list; then its settings first in the object (which comes before the list, so the list's
// offset is used first)
let out = after(text, open, `    "custom/skyspell"${empty ? '' : ','} ${TAG}`)
out = after(out, top[0], module)
process.stdout.write(out)
