// Canned edit model replies for the Preact target, by name (a scenario step's "ref"): search-and-replace blocks on
// the board fixture, like the React target's.
import fs from 'node:fs'
const fx = n => fs.readFileSync(new URL(`../fixtures/preact/${n}`, import.meta.url), 'utf8')
const file = t => `<<<<<<< FILE\n${t.trimEnd()}\n>>>>>>> FILE\n`
const sr = (a, b) => `<<<<<<< SEARCH\n${a}\n=======\n${b}\n>>>>>>> REPLACE\n`
const STATUS = '        <p class="status">Tic-tac-toe</p>'
const CELL = '  .cell { width: 96px; height: 96px; font-size: 48px; border: 0; border-radius: 12px; background: #ffffff; }'
const BODY = '  body { font-family: system-ui, sans-serif; background: #f4f1ea; color: #1d2430; }'
const withFooter = fx('board.js').replace(STATUS + '\n', STATUS + '\n        <footer class="footer">Made by voice</footer>\n')

export default {
  'ttt-build': file(fx('board.js')),
  'ttt-playable': sr("import { html } from 'htm/preact'", `import { useState } from 'preact/hooks'
import { html } from 'htm/preact'

const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]]
function winnerOf(cells) {
  for (const [a, b, c] of LINES) if (cells[a] && cells[a] === cells[b] && cells[a] === cells[c]) return cells[a]
  return null
}`) + sr('  const cells = Array(9).fill(null)', `  const [cells, setCells] = useState(Array(9).fill(null))
  const [xNext, setXNext] = useState(true)
  const winner = winnerOf(cells)
  const play = i => {
    if (cells[i] || winner) return
    const next = cells.slice()
    next[i] = xNext ? 'X' : 'O'
    setCells(next)
    setXNext(!xNext)
  }`) + sr('          ${cells.map((c, i) => html`<button key=${i} class="cell">${c}</button>`)}', '          ${cells.map((c, i) => html`<button key=${i} class="cell" onClick=${() => play(i)}>${c}</button>`)}') +
    sr(STATUS, "        <p class=\"status\">${winner ? `${winner} wins` : `${xNext ? 'X' : 'O'} to play`}</p>"),
  'cells-blue': sr(CELL, CELL.replace('background: #ffffff; }', 'background: #2459d6; color: #ffffff; }')),
  'bg-dark': sr(BODY, BODY.replace('background: #f4f1ea; color: #1d2430;', 'background: #1d2430; color: #f4f1ea;')),
  'status-red': sr('  .status { text-align: center; margin-top: 16px; font-size: 20px; }', '  .status { text-align: center; margin-top: 16px; font-size: 20px; color: #c62828; }'),
  'title-noughts': sr(STATUS, '        <p class="status">Noughts and crosses</p>'),
  // a module that does not parse, then the repair
  'hint-broken': sr('  const cells = Array(9).fill(null)', "  const cells = Array(9).fill(null)\n  const hint = 'Click a cell to play"),
  'hint-fix': sr("  const hint = 'Click a cell to play", "  const hint = 'Click a cell to play'"),
  // a name that does not exist, then the repair
  'caps-broken': sr(STATUS, '        <p class="status">${titel.toUpperCase()}</p>'),
  'caps-fix': sr('        <p class="status">${titel.toUpperCase()}</p>', "        <p class=\"status\">${'Tic-tac-toe'.toUpperCase()}</p>"),
  // an edit that does not apply: the whole module is asked for
  'footer-miss': sr('  .cells { this line is not in the module }', '  .cells { }'),
  'footer-file': file(withFooter),
  // an error the repair does not fix: put back
  'helper-broken': sr(STATUS, '        <p class="status">${nope()}</p>'),
  'helper-broken2': sr('        <p class="status">${nope()}</p>', '        <p class="status">${stillNope()}</p>'),
  // endless loops: in render, then on a click
  'loop-render': sr('  const cells = Array(9).fill(null)', '  const cells = Array(9).fill(null)\n  let spins = 0\n  while (true) { spins++ }'),
  'loop-render2': sr('  while (true) { spins++ }', '  while (spins >= 0) { spins++ }'),
  'loop-click': sr('          ${cells.map((c, i) => html`<button key=${i} class="cell">${c}</button>`)}', '          ${cells.map((c, i) => html`<button key=${i} class="cell" onClick=${() => { for (;;) { } }}>${c}</button>`)}'),
}
