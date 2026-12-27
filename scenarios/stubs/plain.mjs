// Canned edit model replies for the Plain HTML target, by name (a scenario step's "ref"): search-and-replace blocks
// on the board fixture, like the React target's.
import fs from 'node:fs'
const fx = n => fs.readFileSync(new URL(`../fixtures/plain/${n}`, import.meta.url), 'utf8')
const file = t => `<<<<<<< FILE\n${t.trimEnd()}\n>>>>>>> FILE\n`
const sr = (a, b) => `<<<<<<< SEARCH\n${a}\n=======\n${b}\n>>>>>>> REPLACE\n`
const STATUS = '    <p class="status" id="status">Tic-tac-toe</p>'
const CELL = '  .cell { width: 96px; height: 96px; font-size: 48px; border: 0; border-radius: 12px; background: #ffffff; }'
const BODY = '  body { font-family: system-ui, sans-serif; background: #f4f1ea; color: #1d2430; }'
const RENDER = 'function render() {'
const script = t => t.slice(t.indexOf('<script>\n') + 9, t.indexOf('</script>')).trimEnd()
const withFooter = fx('board.html').replace(STATUS + '\n', STATUS + '\n    <footer class="footer">Made by voice</footer>\n')

export default {
  'ttt-build': file(fx('board.html')),
  'ttt-playable': sr(script(fx('board.html')), script(fx('board-playable.html'))),
  'cells-blue': sr(CELL, CELL.replace('background: #ffffff; }', 'background: #2459d6; color: #ffffff; }')),
  'bg-dark': sr(BODY, BODY.replace('background: #f4f1ea; color: #1d2430;', 'background: #1d2430; color: #f4f1ea;')),
  'status-red': sr('  .status { text-align: center; margin-top: 16px; font-size: 20px; }', '  .status { text-align: center; margin-top: 16px; font-size: 20px; color: #c62828; }'),
  'title-noughts': sr(STATUS, '    <p class="status" id="status">Noughts and crosses</p>'),
  // a script that does not parse, then the repair
  'hint-broken': sr('const state = store(', "const hint = 'Click a cell to play\nconst state = store("),
  'hint-fix': sr("const hint = 'Click a cell to play", "const hint = 'Click a cell to play'"),
  // a name that does not exist, then the repair
  'caps-broken': sr(RENDER, `${RENDER}\n  document.getElementById('status').textContent = titel.toUpperCase()`),
  'caps-fix': sr("  document.getElementById('status').textContent = titel.toUpperCase()", "  document.getElementById('status').textContent = 'Tic-tac-toe'.toUpperCase()"),
  // an edit that does not apply: the whole document is asked for
  'footer-miss': sr('  .cells { this line is not in the document }', '  .cells { }'),
  'footer-file': file(withFooter),
  // an error the repair does not fix: put back
  'helper-broken': sr(RENDER, `${RENDER}\n  document.getElementById('status').textContent = nope()`),
  'helper-broken2': sr("  document.getElementById('status').textContent = nope()", "  document.getElementById('status').textContent = stillNope()"),
  // endless loops: when the script runs, then on a click
  'loop-render': sr('const state = store(', 'let spins = 0\nwhile (true) { spins++ }\nconst state = store('),
  'loop-render2': sr('while (true) { spins++ }', 'while (spins >= 0) { spins++ }'),
  'loop-click': sr(RENDER, `${RENDER}\n  setTimeout(() => document.querySelectorAll('.cell').forEach(b => { b.onclick = () => { for (;;) { } } }))`),
}
