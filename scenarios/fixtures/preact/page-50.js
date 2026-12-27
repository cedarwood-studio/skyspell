import { useState } from 'preact/hooks'
import { html } from 'htm/preact'

const css = `
  html, body, #root { margin: 0; min-height: 100%; }
  body { font-family: system-ui, sans-serif; background: #ffffff; color: #1d2430; }
  .page { max-width: 960px; margin: 0 auto; padding: 24px; }
  .top { display: flex; justify-content: space-between; align-items: center; }
  .basket { font-size: 16px; }
  .grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(200px, 1fr)); gap: 16px; }
  .product { border: 1px solid #e3e6eb; border-radius: 10px; padding: 14px; }
  .product h3 { margin: 0 0 6px; font-size: 18px; color: #1d2430; }
  .desc { color: #5a6474; font-size: 14px; }
  .price { font-weight: 600; }
  .footer { margin-top: 32px; color: #8a94a6; }
`

export default function App() {
  const [count, setCount] = useState(0)
  return html`
    <div class="page">
      <style>${css}</style>
      <header class="top">
        <h1>Northside Outfitters</h1>
        <p class="basket">Items in basket: ${count} <button class="add-basket" onClick=${() => setCount(count + 1)}>Add one</button></p>
      </header>
      <main class="grid">
        <section class="product">
          <h3>Trail jacket 1</h3>
          <p class="desc">Light, warm and packs small.</p>
          <p class="price">$20</p>
        </section>
        <section class="product">
          <h3>Rain shell 1</h3>
          <p class="desc">Keeps the weather out all day.</p>
          <p class="price">$57</p>
        </section>
        <section class="product">
          <h3>Wool beanie 1</h3>
          <p class="desc">Soft merino for cold mornings.</p>
          <p class="price">$94</p>
        </section>
      </main>
      <footer class="footer">Free returns within 30 days.</footer>
    </div>
  `
}
