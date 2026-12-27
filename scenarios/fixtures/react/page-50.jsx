import React, { useState } from 'react'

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
  return (
    <div className="page">
      <style>{css}</style>
      <header className="top">
        <h1>Northside Outfitters</h1>
        <p className="basket">Items in basket: {count} <button className="add-basket" onClick={() => setCount(count + 1)}>Add one</button></p>
      </header>
      <main className="grid">
        <section className="product">
          <h3>Trail jacket 1</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$20</p>
        </section>
        <section className="product">
          <h3>Rain shell 1</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$57</p>
        </section>
        <section className="product">
          <h3>Wool beanie 1</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$94</p>
        </section>
      </main>
      <footer className="footer">Free returns within 30 days.</footer>
    </div>
  )
}
