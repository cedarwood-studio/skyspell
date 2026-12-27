#!/usr/bin/env node
// Writes the large-page fixtures (scenarios/fixtures/<target>/page-<n>.*): the same shop page in each target's
// language, a basket counter with live state at the top and product cards below, at about 50, 300 and 1,000 lines
// of source. The size scenarios restyle and restructure them to see how time grows with the document.
//   node tools/make-fixtures.mjs
import fs from 'node:fs'
import path from 'node:path'

const OUT = path.join(import.meta.dirname, '..', 'scenarios', 'fixtures')
const NAMES = ['Trail jacket', 'Rain shell', 'Wool beanie', 'Hiking boots', 'Day pack', 'Camp stove', 'Head torch', 'Water filter', 'Sleeping mat', 'Trekking poles', 'Fleece top', 'Map case']
const DESCS = ['Light, warm and packs small.', 'Keeps the weather out all day.', 'Soft merino for cold mornings.', 'Grippy soles, broken in fast.', 'Twenty litres with a hip belt.', 'Boils a litre in three minutes.', 'Bright, with a red night mode.', 'Clean water from any stream.']
const card = i => ({ name: `${NAMES[i % NAMES.length]} ${Math.floor(i / NAMES.length) + 1}`, desc: DESCS[i % DESCS.length], price: `$${20 + ((i * 37) % 180)}` })
const CSS = `  html, body, #root { margin: 0; min-height: 100%; }
  body { font-family: system-ui, sans-serif; background: #ffffff; color: #1d2430; }
  .page { max-width: 960px; margin: 0 auto; padding: 24px; }
  .top { display: flex; justify-content: space-between; align-items: center; }
  .basket { font-size: 16px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 16px; }
  .product { border: 1px solid #e3e6eb; border-radius: 10px; padding: 14px; }
  .product h3 { margin: 0 0 6px; font-size: 18px; color: #1d2430; }
  .desc { color: #5a6474; font-size: 14px; }
  .price { font-weight: 600; }
  .footer { margin-top: 32px; color: #8a94a6; }`
const cardsFor = (n, cls, ind) => Array.from({ length: n }, (_, i) => card(i)).map(c => [
  `${ind}<section ${cls}="product">`, `${ind}  <h3>${c.name}</h3>`, `${ind}  <p ${cls}="desc">${c.desc}</p>`, `${ind}  <p ${cls}="price">${c.price}</p>`, `${ind}</section>`].join('\n')).join('\n')

const T = {
  react: { ext: 'jsx', make: n => `import React, { useState } from 'react'

const css = \`
${CSS}
\`

export default function App() {
  const [count, setCount] = useState(0)
  return (
    <div className="page">
      <style>{css}</style>
      <header className="top">
        <h1>Northside Outfitters</h1>
        <p className="basket">Items in basket: {count} <button className="add-basket" onClick={() => setCount(count + 1)}>Add one</button></p>
      </header>
      <main className="grid">
${cardsFor(n, 'className', '        ')}
      </main>
      <footer className="footer">Free returns within 30 days.</footer>
    </div>
  )
}
` },
  preact: { ext: 'js', make: n => `import { useState } from 'preact/hooks'
import { html } from 'htm/preact'

const css = \`
${CSS}
\`

export default function App() {
  const [count, setCount] = useState(0)
  return html\`
    <div class="page">
      <style>\${css}</style>
      <header class="top">
        <h1>Northside Outfitters</h1>
        <p class="basket">Items in basket: \${count} <button class="add-basket" onClick=\${() => setCount(count + 1)}>Add one</button></p>
      </header>
      <main class="grid">
${cardsFor(n, 'class', '        ')}
      </main>
      <footer class="footer">Free returns within 30 days.</footer>
    </div>
  \`
}
` },
  alpine: { ext: 'html', make: n => `<style>
${CSS}
</style>
<div class="page">
  <header class="top">
    <h1>Northside Outfitters</h1>
    <p class="basket" x-data="{ count: 0 }">Items in basket: <span x-text="count"></span> <button class="add-basket" @click="count++">Add one</button></p>
  </header>
  <main class="grid">
${cardsFor(n, 'class', '    ')}
  </main>
  <footer class="footer">Free returns within 30 days.</footer>
</div>
` },
  hotwire: { ext: 'html', make: n => `<style>
${CSS}
</style>
<div class="page">
  <header class="top">
    <h1>Northside Outfitters</h1>
    <p class="basket" data-controller="basket">Items in basket: <span data-basket-target="count">0</span> <button class="add-basket" data-action="basket#add">Add one</button></p>
  </header>
  <main class="grid">
${cardsFor(n, 'class', '    ')}
  </main>
  <footer class="footer">Free returns within 30 days.</footer>
</div>
<script type="text/x-controller" data-name="basket">
class extends Controller {
  static targets = ['count']
  add() { this.countTarget.textContent = +this.countTarget.textContent + 1 }
}
</script>
` },
  plain: { ext: 'html', make: n => `<style>
${CSS}
</style>
<div class="page">
  <header class="top">
    <h1>Northside Outfitters</h1>
    <p class="basket">Items in basket: <span id="count">0</span> <button class="add-basket" onclick="addOne()">Add one</button></p>
  </header>
  <main class="grid">
${cardsFor(n, 'class', '    ')}
  </main>
  <footer class="footer">Free returns within 30 days.</footer>
</div>
<script>
const state = store({ count: 0 }, render)

function addOne() { state.count++ }

function render() {
  document.getElementById('count').textContent = state.count
}
</script>
` },
}

// card counts that put each target's source near 50, 300 and 1,000 lines
for (const [name, t] of Object.entries(T)) {
  for (const lines of [50, 300, 1000]) {
    const base = t.make(0).split('\n').length
    const n = Math.max(2, Math.round((lines - base) / 5))
    const text = t.make(n)
    fs.writeFileSync(path.join(OUT, name, `page-${lines}.${t.ext}`), text)
    console.log(name, lines, text.split('\n').length, 'lines', n, 'cards')
  }
}
