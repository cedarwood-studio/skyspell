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
        <section className="product">
          <h3>Hiking boots 1</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$131</p>
        </section>
        <section className="product">
          <h3>Day pack 1</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$168</p>
        </section>
        <section className="product">
          <h3>Camp stove 1</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$25</p>
        </section>
        <section className="product">
          <h3>Head torch 1</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$62</p>
        </section>
        <section className="product">
          <h3>Water filter 1</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$99</p>
        </section>
        <section className="product">
          <h3>Sleeping mat 1</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$136</p>
        </section>
        <section className="product">
          <h3>Trekking poles 1</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$173</p>
        </section>
        <section className="product">
          <h3>Fleece top 1</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$30</p>
        </section>
        <section className="product">
          <h3>Map case 1</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$67</p>
        </section>
        <section className="product">
          <h3>Trail jacket 2</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$104</p>
        </section>
        <section className="product">
          <h3>Rain shell 2</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$141</p>
        </section>
        <section className="product">
          <h3>Wool beanie 2</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$178</p>
        </section>
        <section className="product">
          <h3>Hiking boots 2</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$35</p>
        </section>
        <section className="product">
          <h3>Day pack 2</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$72</p>
        </section>
        <section className="product">
          <h3>Camp stove 2</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$109</p>
        </section>
        <section className="product">
          <h3>Head torch 2</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$146</p>
        </section>
        <section className="product">
          <h3>Water filter 2</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$183</p>
        </section>
        <section className="product">
          <h3>Sleeping mat 2</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$40</p>
        </section>
        <section className="product">
          <h3>Trekking poles 2</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$77</p>
        </section>
        <section className="product">
          <h3>Fleece top 2</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$114</p>
        </section>
        <section className="product">
          <h3>Map case 2</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$151</p>
        </section>
        <section className="product">
          <h3>Trail jacket 3</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$188</p>
        </section>
        <section className="product">
          <h3>Rain shell 3</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$45</p>
        </section>
        <section className="product">
          <h3>Wool beanie 3</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$82</p>
        </section>
        <section className="product">
          <h3>Hiking boots 3</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$119</p>
        </section>
        <section className="product">
          <h3>Day pack 3</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$156</p>
        </section>
        <section className="product">
          <h3>Camp stove 3</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$193</p>
        </section>
        <section className="product">
          <h3>Head torch 3</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$50</p>
        </section>
        <section className="product">
          <h3>Water filter 3</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$87</p>
        </section>
        <section className="product">
          <h3>Sleeping mat 3</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$124</p>
        </section>
        <section className="product">
          <h3>Trekking poles 3</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$161</p>
        </section>
        <section className="product">
          <h3>Fleece top 3</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$198</p>
        </section>
        <section className="product">
          <h3>Map case 3</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$55</p>
        </section>
        <section className="product">
          <h3>Trail jacket 4</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$92</p>
        </section>
        <section className="product">
          <h3>Rain shell 4</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$129</p>
        </section>
        <section className="product">
          <h3>Wool beanie 4</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$166</p>
        </section>
        <section className="product">
          <h3>Hiking boots 4</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$23</p>
        </section>
        <section className="product">
          <h3>Day pack 4</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$60</p>
        </section>
        <section className="product">
          <h3>Camp stove 4</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$97</p>
        </section>
        <section className="product">
          <h3>Head torch 4</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$134</p>
        </section>
        <section className="product">
          <h3>Water filter 4</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$171</p>
        </section>
        <section className="product">
          <h3>Sleeping mat 4</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$28</p>
        </section>
        <section className="product">
          <h3>Trekking poles 4</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$65</p>
        </section>
        <section className="product">
          <h3>Fleece top 4</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$102</p>
        </section>
        <section className="product">
          <h3>Map case 4</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$139</p>
        </section>
        <section className="product">
          <h3>Trail jacket 5</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$176</p>
        </section>
        <section className="product">
          <h3>Rain shell 5</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$33</p>
        </section>
        <section className="product">
          <h3>Wool beanie 5</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$70</p>
        </section>
        <section className="product">
          <h3>Hiking boots 5</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$107</p>
        </section>
        <section className="product">
          <h3>Day pack 5</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$144</p>
        </section>
      </main>
      <footer className="footer">Free returns within 30 days.</footer>
    </div>
  )
}
