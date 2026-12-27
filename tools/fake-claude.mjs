#!/usr/bin/env node
// A stand-in for Claude Code in the background team's tests: it speaks the same stream-json events (an init, a
// sub-agent started and finished, a result) and rewrites the app file in /work. A brief that says "slow" makes it
// take a minute (for tests of stopping it); one that says "fail" makes it give up; one that says "specification"
// writes NOTES.md and leaves the app as it is. An app it changes says whether it was given an earlier job's notes,
// which earlier jobs' folders it could read under /work/session, and whether a write there was refused.
// Started for the thinking tool (src/agents/think.ts: no BRIEF.md, an empty folder), it answers with what it could reach from
// inside its sandbox instead: the tools it was given, whether /work takes a write, what its home holds, and for each
// "PROBE <path>" line in the question whether that path is visible. A question that says "slow" takes a minute.
import fs from 'node:fs'
const out = e => process.stdout.write(JSON.stringify(e) + '\n')
const sleep = ms => new Promise(r => setTimeout(r, ms))
let buf = ''
process.stdin.on('data', async d => {
  buf += d
  if (!buf.includes('\n')) return
  const first = JSON.parse(buf.slice(0, buf.indexOf('\n'))); buf = ''
  if (first.type !== 'user' || started) return
  started = true
  if (!fs.existsSync('/work/BRIEF.md')) return think(first)
  const brief = fs.readFileSync('/work/BRIEF.md', 'utf8')
  const file = fs.readdirSync('/work').find(f => f !== 'BRIEF.md' && f !== 'NOTES.md' && f !== 'session')
  const notes = fs.existsSync('/work/NOTES.md')
  out({ type: 'system', subtype: 'init', model: 'fake', tools: ['Agent', 'Write'] })
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'a1', name: 'TodoWrite', input: { todos: [{ status: 'in_progress', content: 'Write the game', activeForm: 'Writing the game logic' }] } }] }, parent_tool_use_id: null })
  out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'sub1', name: 'Agent', input: { description: 'Design the scoring' } }] }, parent_tool_use_id: null })
  await sleep(/slow/.test(brief) ? 60000 : 1500)
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'sub1', content: 'done' }] }, parent_tool_use_id: null })
  if (/fail/.test(brief)) { out({ type: 'result', subtype: 'error_during_execution', is_error: true, result: 'could not do it' }); return }
  if (/specification/.test(brief)) {
    fs.writeFileSync('/work/NOTES.md', '# Panel style\n\n- Accent: a deep teal, #0f766e\n- Corners: 10px\n')
    out({ type: 'result', subtype: 'success', is_error: false, result: 'I wrote the specification to NOTES.md and left the app as it was.', duration_ms: 1600, num_turns: 2 })
    return
  }
  const src = fs.readFileSync(`/work/${file}`, 'utf8')
  const saw = Array.isArray(first.message.content) && first.message.content.some(c => c.type === 'image' && c.source?.media_type === 'image/png' && c.source.data) && /screenshot/.test(JSON.stringify(first.message.content))
  let earlier = []
  try { earlier = fs.readdirSync('/work/session/jobs').filter(d => fs.existsSync(`/work/session/jobs/${d}/BRIEF.md`)) } catch {}
  let wrote = 'none'
  if (earlier.length) { try { fs.writeFileSync(`/work/session/jobs/${earlier[0]}/NOTES.md`, 'changed'); wrote = 'written' } catch { wrote = 'refused' } }
  fs.writeFileSync(`/work/${file}`, src.replace(/<h1>[^<]*<\/h1>/, `<h1>Tetris from the team${saw ? ' (screenshot seen)' : ''}${notes ? ' (notes seen)' : ''}${earlier.length ? ` (earlier jobs: ${earlier.join(' ')}; write ${wrote})` : ''}</h1>`))
  out({ type: 'result', subtype: 'success', is_error: false, result: 'Built Tetris.', duration_ms: 1600, num_turns: 3 })
})
let started = false
process.stdin.on('end', () => process.exit(0))

async function think(first) {
  const prompt = String(first.message.content)
  out({ type: 'system', subtype: 'init', model: 'fake', tools: ['WebSearch', 'WebFetch'] })
  if (/slow/.test(prompt)) await sleep(60000)
  // "LEAK": fails, printing its token (a session that echoes its login in an error must not hand it on)
  if (/LEAK/.test(prompt)) { process.stderr.write(`failed with ${process.env.CLAUDE_CODE_OAUTH_TOKEN}\n`); process.exit(3) }
  const arg = name => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : null }
  let write = 'refused'
  try { fs.writeFileSync('/work/x', 'x'); write = 'written' } catch {}
  const probes = [...prompt.matchAll(/PROBE (\S+)/g)].map(m => `${m[1]}=${fs.existsSync(m[1]) ? 'visible' : 'absent'}`)
  const lines = [`tools=${arg('--tools')}`, `disallowed=${arg('--disallowed-tools')}`, `model=${arg('--model')}`, `work=${fs.readdirSync('/work').join(',') || 'empty'}`, `write=${write}`,
    `home=${fs.readdirSync(process.env.HOME || '/home/sandbox').join(',') || 'empty'}`, `cwd=${process.cwd()}`, `outline=${/What the app on screen shows now/.test(prompt) ? 'given' : 'none'}`, `source=${/The app's current source/.test(prompt) ? 'given' : 'none'}`, `files=${(prompt.match(/A data file the user attached/g) || []).length}`, `marks=${[...new Set(prompt.match(/MARK-[A-Z]+/g) || [])].join(',') || 'none'}`, ...probes, `prompt=${prompt.length}`]
  out({ type: 'result', subtype: 'success', is_error: false, result: `Fake research.\n${lines.join('\n')}`, duration_ms: 50, num_turns: 1 })
}
