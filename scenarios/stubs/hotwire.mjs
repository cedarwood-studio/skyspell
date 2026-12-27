// Canned edit model replies for the Hotwire target, by name (a scenario step's "ref"). Keys (data-k) are the ones
// the board fixture gets: 1 style, 2 .app, 3 inner div, 4 .board, 5 to 13 the cells, 14 .status (15: the footer
// after the whole-file fallback); a FILE answer is keyed afresh in the same order.
import fs from 'node:fs'
const fx = n => fs.readFileSync(new URL(`../fixtures/hotwire/${n}`, import.meta.url), 'utf8')
const file = t => `<<<<<<< FILE\n${t.trimEnd()}\n>>>>>>> FILE\n`
const attr = (k, a, v) => `<turbo-stream action="set_attribute" k="${k}" attribute="${a}" value="${v}"></turbo-stream>\n`
const ctl = (name, src) => `<turbo-stream action="controller" name="${name}"><template>${src}</template></turbo-stream>\n`
const css = (sel, set) => `<turbo-stream action="css" selector="${sel}" set="${set}"></turbo-stream>\n`
const GAME = fx('board-playable.html').match(/<script type="text\/x-controller" data-name="game">\n([\s\S]*?)<\/script>/)[1]
const withFooter = fx('board.html').replace('    <p class="status">Tic-tac-toe</p>\n', '    <p class="status">Tic-tac-toe</p>\n    <footer class="footer">Made by voice</footer>\n')

export default {
  'ttt-build': file(fx('board.html')),
  'ttt-playable': attr(2, 'data-controller', 'game') + attr(4, 'data-action', 'click->game#play') + attr(14, 'data-game-target', 'status') +
    `<turbo-stream action="update" k="14"><template>X to play</template></turbo-stream>\n` + ctl('game', GAME),
  'cells-blue': css('.cell', 'background: #2459d6; color: #ffffff'),
  'bg-dark': css('body', 'background: #1d2430; color: #f4f1ea'),
  'status-red': css('.status', 'color: #c62828'),
  'title-noughts': `<turbo-stream action="update" k="14"><template>Noughts and crosses</template></turbo-stream>\n`,
  // a controller that does not parse, then the repair
  'hint-broken': `<turbo-stream action="after" k="14"><template><p class="hint" data-controller="hint"></p></template></turbo-stream>\n` +
    ctl('hint', "class extends Controller {\n  connect() { this.element.textContent = 'Click a cell to play' \n}"),
  'hint-fix': ctl('hint', "class extends Controller {\n  connect() { this.element.textContent = 'Click a cell to play' }\n}"),
  // a name that does not exist, then the repair
  'caps-broken': attr(14, 'data-controller', 'title') + ctl('title', 'class extends Controller {\n  connect() { this.element.textContent = titel.toUpperCase() }\n}'),
  'caps-fix': ctl('title', "class extends Controller {\n  connect() { this.element.textContent = 'Tic-tac-toe'.toUpperCase() }\n}"),
  // an edit naming no element: the whole document is asked for
  'footer-miss': `<turbo-stream action="update" k="999"><template>Made by voice</template></turbo-stream>\n`,
  'footer-file': file(withFooter),
  // an error the repair does not fix: put back
  'helper-broken': attr(14, 'data-controller', 'helper') + ctl('helper', 'class extends Controller {\n  connect() { this.element.textContent = nope() }\n}'),
  'helper-broken2': ctl('helper', 'class extends Controller {\n  connect() { this.element.textContent = stillNope() }\n}'),
  // endless loops: when the controller connects, then on a click
  'loop-render': attr(2, 'data-controller', 'spin') + ctl('spin', 'class extends Controller {\n  connect() { let spins = 0; while (true) { spins++ } }\n}'),
  'loop-render2': ctl('spin', 'class extends Controller {\n  connect() { let spins = 0; while (spins >= 0) { spins++ } }\n}'),
  'loop-click': attr(4, 'data-controller', 'spin') + attr(4, 'data-action', 'click->spin#go') + ctl('spin', 'class extends Controller {\n  go() { for (;;) { } }\n}'),
}
