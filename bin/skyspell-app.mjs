#!/usr/bin/env node
// `npx skyspell-app` and `npm start`. Checks Node first, so an old one gets one sentence and not a stack trace; it stays
// plain JavaScript so that it can. Then starts the server: from a clone, the TypeScript in src/ (Node strips the types);
// from an installed package, which has no src/, the JavaScript built into dist/ (Node does not strip types under
// node_modules).
import fs from 'node:fs'
const [major, minor] = process.versions.node.split('.').map(Number)
if (major < 22 || (major === 22 && minor < 19)) {
  console.error(`Skyspell needs Node.js 22.19 or later; this is ${process.versions.node}. Get the current version from https://nodejs.org and run the command again.`)
  process.exit(1)
}
const src = new URL('../src/server/server.ts', import.meta.url)
const installed = import.meta.url.includes('/node_modules/')
const { main } = await import(!installed && fs.existsSync(src) ? src.href : new URL('../dist/server/server.js', import.meta.url).href)
await main(process.argv.slice(2))
