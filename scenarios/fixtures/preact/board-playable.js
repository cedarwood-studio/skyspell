import { useState } from 'preact/hooks'
import { html } from 'htm/preact'

const LINES = [[0, 1, 2], [3, 4, 5], [6, 7, 8], [0, 3, 6], [1, 4, 7], [2, 5, 8], [0, 4, 8], [2, 4, 6]]
function winnerOf(cells) {
  for (const [a, b, c] of LINES) if (cells[a] && cells[a] === cells[b] && cells[a] === cells[c]) return cells[a]
  return null
}

const css = `
  html, body, #root { margin: 0; height: 100%; }
  body { font-family: system-ui, sans-serif; background: #f4f1ea; color: #1d2430; }
  .app { min-height: 100%; display: grid; place-items: center; }
  .board { display: grid; grid-template-columns: repeat(3, 96px); gap: 8px; }
  .cell { width: 96px; height: 96px; font-size: 48px; border: 0; border-radius: 12px; background: #ffffff; }
  .status { text-align: center; margin-top: 16px; font-size: 20px; }
`

export default function App() {
  const [cells, setCells] = useState(Array(9).fill(null))
  const [xNext, setXNext] = useState(true)
  const winner = winnerOf(cells)
  const play = i => {
    if (cells[i] || winner) return
    const next = cells.slice()
    next[i] = xNext ? 'X' : 'O'
    setCells(next)
    setXNext(!xNext)
  }
  return html`
    <div class="app">
      <style>${css}</style>
      <div>
        <div class="board">
          ${cells.map((c, i) => html`<button key=${i} class="cell" onClick=${() => play(i)}>${c}</button>`)}
        </div>
        <p class="status">${winner ? `${winner} wins` : `${xNext ? 'X' : 'O'} to play`}</p>
      </div>
    </div>
  `
}
