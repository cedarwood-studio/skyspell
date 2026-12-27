// The part of bundling that runs esbuild (share/bundle.ts starts it inside a sandbox with nothing but an empty /work, no network, no
// environment). It never fetches: when esbuild wants a module it asks the parent, over stdin and stdout, one JSON per line, and
// gets the bytes back (the parent checks the host, the size, the redirects and the time). When the build is done it says which
// files went in, and refuses the build if any was not an https module the parent sent.
import readline from 'node:readline'
import path from 'node:path'
import { build, transform } from 'esbuild'
import { computedImport } from './bundle-scan.ts'
import type { Message, Plugin } from 'esbuild'
import type { ChildMessage, FileReply } from './bundle.ts'

// what esbuild's build throws when the build fails (any other failure has no errors)
type BuildError = Error & { errors: Message[] }

const send = (o: ChildMessage) => process.stdout.write(JSON.stringify(o) + '\n')
// the last message is written in full before the process ends: a pipe's writes are asynchronous, and process.exit() right after one
// cuts a long message (a big library's files) off at whatever had gone through
const sendLast = (o: ChildMessage) => process.stdout.write(JSON.stringify(o) + '\n', () => process.exit(0))
const pending = new Map<number, (r: FileReply) => void>()
let n = 0
const ask = (url: string) => new Promise<any>(res => { const id = ++n; pending.set(id, res); send({ type: 'get', id, url }) })
const short = (u: string) => (u.length > 90 ? u.slice(0, 87) + '...' : u)
const rl = readline.createInterface({ input: process.stdin })
rl.on('line', line => {
  const m = JSON.parse(line)
  if (m.type === 'file') { pending.get(m.id)?.(m); pending.delete(m.id) } else if (m.type === 'build') run(m.entries).catch(e => sendLast({ type: 'error', message: String(e.message || e).slice(0, 400) }))
})

async function run(entries: Record<string, string>) {
  const plugin: Plugin = {
    name: 'https',
    setup(b) {
      b.onResolve({ filter: /^https:\/\// }, a => ({ path: a.path, namespace: 'https' }))
      b.onResolve({ filter: /.*/, namespace: 'https' }, a => {
        let href; try { href = new URL(a.path, a.importer).href } catch { throw new Error(`${short(a.importer)} imports ${short(a.path)}, which is not an address`) }
        return { path: href, namespace: 'https' }
      })
      b.onLoad({ filter: /.*/, namespace: 'https' }, async a => {
        const r = await ask(a.path)
        if (!r.ok) throw new Error(r.error)
        const bytes = Buffer.from(r.b64, 'base64')
        const ext0 = path.extname(new URL(a.path).pathname).slice(1).toLowerCase()
        const isJs = !(ext0 === 'json' || r.ctype === 'application/json' || ext0 === 'css' || r.ctype === 'text/css')
        // (the scan reads what esbuild itself makes of the file, comments gone: a comment inside a call cannot hide a computed path from it)
        let code = ''
        if (isJs) { try { code = (await transform(bytes.toString('utf8'), { loader: 'js', legalComments: 'none', minifyWhitespace: true })).code } catch (e) { throw new Error(`${short(a.path)} is not a script esbuild can read`) } }
        const g = isJs ? computedImport(code) : null
        if (g) throw new Error(`${short(a.path)} builds an import path at run time (${g}), which cannot be bundled`)
        const ext = path.extname(new URL(a.path).pathname).slice(1).toLowerCase()
        return { contents: bytes, loader: ext === 'json' || r.ctype === 'application/json' ? 'json' : ext === 'css' || r.ctype === 'text/css' ? 'css' : 'js', resolveDir: '/work' }
      })
    },
  }
  let result
  try {
    result = await build({ entryPoints: entries, bundle: true, splitting: true, format: 'esm', outdir: 'out', entryNames: '[name]', chunkNames: 'c-[hash]', assetNames: 'f-[hash]',
      write: false, platform: 'browser', target: 'esnext', plugins: [plugin], logLevel: 'silent', legalComments: 'none', absWorkingDir: '/work', metafile: true })
  // (the casts: what build throws is an Error, with esbuild's messages when the build itself failed; they are looked for
  // before they are read)
  } catch (e) { throw new Error(((e as BuildError).errors && (e as BuildError).errors[0] && (e as BuildError).errors[0].text) || (e as BuildError).message) }
  const inputs = Object.keys(result.metafile.inputs)
  const local = inputs.find(i => !i.startsWith('https:https://'))
  if (local) throw new Error(`a library reads a file of this machine (${short(local)}), which is not bundled`)
  sendLast({ type: 'done', inputs: inputs.length, files: result.outputFiles.map(f => ({ name: path.basename(f.path), b64: Buffer.from(f.contents).toString('base64') })) })
}
