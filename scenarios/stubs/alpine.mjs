// Canned edit model replies for the Alpine target, by name (a scenario step's "ref"). Keys (data-k) are the ones
// the board fixture gets: 1 style, 2 .app (x-data), 3 inner div, 4 .board, 5 the x-for template, 6 the cell button,
// 7 .status; a FILE answer is keyed afresh in the same order.
import fs from 'node:fs'
const fx = n => fs.readFileSync(new URL(`../fixtures/alpine/${n}`, import.meta.url), 'utf8')
const file = t => `<<<<<<< FILE\n${t.trimEnd()}\n>>>>>>> FILE\n`
const op = o => JSON.stringify(o) + '\n'
const PLAY = "{ cells: Array(9).fill(''), xNext: true, get winner() { for (const [a, b, c] of [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]]) if (this.cells[a] && this.cells[a] === this.cells[b] && this.cells[a] === this.cells[c]) return this.cells[a]; return null }, play(i) { if (this.cells[i] || this.winner) return; this.cells[i] = this.xNext ? 'X' : 'O'; this.xNext = !this.xNext } }"
const withFooter = fx('board.html').replace('    <p class="status">Tic-tac-toe</p>\n', '    <p class="status">Tic-tac-toe</p>\n    <footer class="footer">Made by voice</footer>\n')

export default {
  'ttt-build': file(fx('board.html')),
  'ttt-playable': op({ op: 'attr', k: 2, name: 'x-data', value: PLAY }) + op({ op: 'attr', k: 6, name: '@click', value: 'play(i)' }) +
    op({ op: 'replace', k: 7, html: `<p class="status" x-text="winner ? winner + ' wins' : (xNext ? 'X' : 'O') + ' to play'"></p>` }),
  'cells-blue': op({ op: 'css', sel: '.cell', set: 'background: #2459d6; color: #ffffff' }),
  'bg-dark': op({ op: 'css', sel: 'body', set: 'background: #1d2430; color: #f4f1ea' }),
  'status-red': op({ op: 'css', sel: '.status', set: 'color: #c62828' }),
  'title-noughts': op({ op: 'text', k: 7, text: 'Noughts and crosses' }),
  // an expression that does not parse, then the repair
  'hint-broken': op({ op: 'insert', k: 7, pos: 'after', html: '<p class="hint" x-data="{ a: }">Click a cell to play</p>' }),
  'hint-fix': op({ op: 'attr', k: 8, name: 'x-data', value: '{ a: 1 }' }),
  // a name that does not exist, then the repair
  'caps-broken': op({ op: 'attr', k: 7, name: 'x-text', value: 'titel.toUpperCase()' }),
  'caps-fix': op({ op: 'attr', k: 7, name: 'x-text', value: "'Tic-tac-toe'.toUpperCase()" }),
  // an edit naming no element: the whole document is asked for
  'footer-miss': op({ op: 'text', k: 999, text: 'Made by voice' }),
  'footer-file': file(withFooter),
  // an error the repair does not fix: put back
  'helper-broken': op({ op: 'attr', k: 7, name: 'x-text', value: 'nope()' }),
  'helper-broken2': op({ op: 'attr', k: 7, name: 'x-text', value: 'stillNope()' }),
  // endless loops: when the component starts, then on a click
  'loop-render': op({ op: 'attr', k: 2, name: 'x-init', value: 'let spins = 0; while (true) { spins++ }' }),
  'loop-render2': op({ op: 'attr', k: 2, name: 'x-init', value: 'let spins = 0; while (spins >= 0) { spins++ }' }),
  'loop-click': op({ op: 'attr', k: 6, name: '@click', value: 'for (;;) { }' }),
}
