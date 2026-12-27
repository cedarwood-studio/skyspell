import React from 'react'

const css = `
  html, body, #root { margin: 0; height: 100%; }
  body { font-family: system-ui, sans-serif; background: #f4f1ea; color: #1d2430; }
  .app { min-height: 100%; display: grid; place-items: center; }
  .board { display: grid; grid-template-columns: repeat(3, 96px); gap: 8px; }
  .cell { width: 96px; height: 96px; font-size: 48px; border: 0; border-radius: 12px; background: #ffffff; }
  .status { text-align: center; margin-top: 16px; font-size: 20px; }
`

export default function App() {
  const cells = Array(9).fill(null)
  return (
    <div className="app">
      <style>{css}</style>
      <div>
        <div className="board">
          {cells.map((c, i) => (
            <button key={i} className="cell">{c}</button>
          ))}
        </div>
        <p className="status">Tic-tac-toe</p>
      </div>
    </div>
  )
}
