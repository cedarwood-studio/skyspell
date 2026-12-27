// What Approve saves for every target: one HTML file that runs on its own (open it in a browser, or put it on any
// static host), with the target's libraries inlined. Only what the app itself names by URL (a CDN library, a picture)
// loads from elsewhere.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'public')
const lib = (f: string) => fs.readFileSync(path.join(PUBLIC, f), 'utf8')
const safe = (s: unknown) => String(s).replace(/<\/script/gi, '<\\/script')

// body: markup inside <div id="root">; scripts: vendored files, inlined in order; boot: the app's own script
export function standalone({ title = 'App', body = '', scripts = [], boot = '' }: { title?: string, body?: string, scripts?: string[], boot?: string }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${String(title).replace(/[<&]/g, '')}</title>
<style>html,body{margin:0;height:100%}#root{height:100%}</style>
</head>
<body>
<div id="root">${body}</div>
${scripts.map(f => `<script>\n${safe(lib(f))}\n</script>`).join('\n')}
<script>
${safe(boot)}
</script>
</body>
</html>
`
}

// the modules a compiled file imports by https URL (require("https://...")), for a boot script to load first
export const urlImports = (code: unknown) => [...new Set([...String(code).matchAll(/\brequire\((['"])(https:\/\/[^'"\s]+)\1\)/g)].map(m => m[2]))]
