import React, { useState } from 'react'

const css = `
  html, body, #root { margin: 0; height: 100%; }
  body { font-family: system-ui, sans-serif; background: #f6f7f9; color: #1d2430; }
  .app { min-height: 100%; display: grid; place-items: center; }
  .card { width: 320px; background: #ffffff; border-radius: 12px; padding: 20px; box-shadow: 0 2px 10px rgb(0 0 0 / 0.08); }
  .row { display: flex; gap: 8px; }
  .row input { flex: 1; padding: 8px; font-size: 16px; }
  .row button { padding: 8px 14px; font-size: 16px; }
  .list { list-style: none; padding: 0; margin: 16px 0; }
  .list li { padding: 8px 4px; border-bottom: 1px solid #eef0f3; cursor: pointer; }
  .list li.done { text-decoration: line-through; color: #8a94a6; }
  .left { color: #5a6474; font-size: 14px; }
`

export default function App() {
  const [todos, setTodos] = useState([])
  const [text, setText] = useState('')
  const add = e => {
    e.preventDefault()
    if (!text.trim()) return
    setTodos([...todos, { id: Date.now() + Math.random(), text: text.trim(), done: false }])
    setText('')
  }
  const toggle = id => setTodos(todos.map(t => (t.id === id ? { ...t, done: !t.done } : t)))
  const left = todos.filter(t => !t.done).length
  return (
    <div className="app">
      <style>{css}</style>
      <div className="card">
        <h1>To do</h1>
        <form className="row" onSubmit={add}>
          <input value={text} onChange={e => setText(e.target.value)} placeholder="New task" />
          <button type="submit">Add</button>
        </form>
        <ul className="list">
          {todos.map(t => (
            <li key={t.id} className={t.done ? 'done' : ''} onClick={() => toggle(t.id)}>{t.text}</li>
          ))}
        </ul>
        <p className="left">{left} left</p>
      </div>
    </div>
  )
}
