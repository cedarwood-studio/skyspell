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
        <section className="product">
          <h3>Camp stove 5</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$181</p>
        </section>
        <section className="product">
          <h3>Head torch 5</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$38</p>
        </section>
        <section className="product">
          <h3>Water filter 5</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$75</p>
        </section>
        <section className="product">
          <h3>Sleeping mat 5</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$112</p>
        </section>
        <section className="product">
          <h3>Trekking poles 5</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$149</p>
        </section>
        <section className="product">
          <h3>Fleece top 5</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$186</p>
        </section>
        <section className="product">
          <h3>Map case 5</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$43</p>
        </section>
        <section className="product">
          <h3>Trail jacket 6</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$80</p>
        </section>
        <section className="product">
          <h3>Rain shell 6</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$117</p>
        </section>
        <section className="product">
          <h3>Wool beanie 6</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$154</p>
        </section>
        <section className="product">
          <h3>Hiking boots 6</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$191</p>
        </section>
        <section className="product">
          <h3>Day pack 6</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$48</p>
        </section>
        <section className="product">
          <h3>Camp stove 6</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$85</p>
        </section>
        <section className="product">
          <h3>Head torch 6</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$122</p>
        </section>
        <section className="product">
          <h3>Water filter 6</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$159</p>
        </section>
        <section className="product">
          <h3>Sleeping mat 6</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$196</p>
        </section>
        <section className="product">
          <h3>Trekking poles 6</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$53</p>
        </section>
        <section className="product">
          <h3>Fleece top 6</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$90</p>
        </section>
        <section className="product">
          <h3>Map case 6</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$127</p>
        </section>
        <section className="product">
          <h3>Trail jacket 7</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$164</p>
        </section>
        <section className="product">
          <h3>Rain shell 7</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$21</p>
        </section>
        <section className="product">
          <h3>Wool beanie 7</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$58</p>
        </section>
        <section className="product">
          <h3>Hiking boots 7</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$95</p>
        </section>
        <section className="product">
          <h3>Day pack 7</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$132</p>
        </section>
        <section className="product">
          <h3>Camp stove 7</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$169</p>
        </section>
        <section className="product">
          <h3>Head torch 7</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$26</p>
        </section>
        <section className="product">
          <h3>Water filter 7</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$63</p>
        </section>
        <section className="product">
          <h3>Sleeping mat 7</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$100</p>
        </section>
        <section className="product">
          <h3>Trekking poles 7</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$137</p>
        </section>
        <section className="product">
          <h3>Fleece top 7</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$174</p>
        </section>
        <section className="product">
          <h3>Map case 7</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$31</p>
        </section>
        <section className="product">
          <h3>Trail jacket 8</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$68</p>
        </section>
        <section className="product">
          <h3>Rain shell 8</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$105</p>
        </section>
        <section className="product">
          <h3>Wool beanie 8</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$142</p>
        </section>
        <section className="product">
          <h3>Hiking boots 8</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$179</p>
        </section>
        <section className="product">
          <h3>Day pack 8</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$36</p>
        </section>
        <section className="product">
          <h3>Camp stove 8</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$73</p>
        </section>
        <section className="product">
          <h3>Head torch 8</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$110</p>
        </section>
        <section className="product">
          <h3>Water filter 8</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$147</p>
        </section>
        <section className="product">
          <h3>Sleeping mat 8</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$184</p>
        </section>
        <section className="product">
          <h3>Trekking poles 8</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$41</p>
        </section>
        <section className="product">
          <h3>Fleece top 8</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$78</p>
        </section>
        <section className="product">
          <h3>Map case 8</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$115</p>
        </section>
        <section className="product">
          <h3>Trail jacket 9</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$152</p>
        </section>
        <section className="product">
          <h3>Rain shell 9</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$189</p>
        </section>
        <section className="product">
          <h3>Wool beanie 9</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$46</p>
        </section>
        <section className="product">
          <h3>Hiking boots 9</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$83</p>
        </section>
        <section className="product">
          <h3>Day pack 9</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$120</p>
        </section>
        <section className="product">
          <h3>Camp stove 9</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$157</p>
        </section>
        <section className="product">
          <h3>Head torch 9</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$194</p>
        </section>
        <section className="product">
          <h3>Water filter 9</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$51</p>
        </section>
        <section className="product">
          <h3>Sleeping mat 9</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$88</p>
        </section>
        <section className="product">
          <h3>Trekking poles 9</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$125</p>
        </section>
        <section className="product">
          <h3>Fleece top 9</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$162</p>
        </section>
        <section className="product">
          <h3>Map case 9</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$199</p>
        </section>
        <section className="product">
          <h3>Trail jacket 10</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$56</p>
        </section>
        <section className="product">
          <h3>Rain shell 10</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$93</p>
        </section>
        <section className="product">
          <h3>Wool beanie 10</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$130</p>
        </section>
        <section className="product">
          <h3>Hiking boots 10</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$167</p>
        </section>
        <section className="product">
          <h3>Day pack 10</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$24</p>
        </section>
        <section className="product">
          <h3>Camp stove 10</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$61</p>
        </section>
        <section className="product">
          <h3>Head torch 10</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$98</p>
        </section>
        <section className="product">
          <h3>Water filter 10</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$135</p>
        </section>
        <section className="product">
          <h3>Sleeping mat 10</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$172</p>
        </section>
        <section className="product">
          <h3>Trekking poles 10</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$29</p>
        </section>
        <section className="product">
          <h3>Fleece top 10</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$66</p>
        </section>
        <section className="product">
          <h3>Map case 10</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$103</p>
        </section>
        <section className="product">
          <h3>Trail jacket 11</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$140</p>
        </section>
        <section className="product">
          <h3>Rain shell 11</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$177</p>
        </section>
        <section className="product">
          <h3>Wool beanie 11</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$34</p>
        </section>
        <section className="product">
          <h3>Hiking boots 11</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$71</p>
        </section>
        <section className="product">
          <h3>Day pack 11</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$108</p>
        </section>
        <section className="product">
          <h3>Camp stove 11</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$145</p>
        </section>
        <section className="product">
          <h3>Head torch 11</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$182</p>
        </section>
        <section className="product">
          <h3>Water filter 11</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$39</p>
        </section>
        <section className="product">
          <h3>Sleeping mat 11</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$76</p>
        </section>
        <section className="product">
          <h3>Trekking poles 11</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$113</p>
        </section>
        <section className="product">
          <h3>Fleece top 11</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$150</p>
        </section>
        <section className="product">
          <h3>Map case 11</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$187</p>
        </section>
        <section className="product">
          <h3>Trail jacket 12</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$44</p>
        </section>
        <section className="product">
          <h3>Rain shell 12</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$81</p>
        </section>
        <section className="product">
          <h3>Wool beanie 12</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$118</p>
        </section>
        <section className="product">
          <h3>Hiking boots 12</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$155</p>
        </section>
        <section className="product">
          <h3>Day pack 12</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$192</p>
        </section>
        <section className="product">
          <h3>Camp stove 12</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$49</p>
        </section>
        <section className="product">
          <h3>Head torch 12</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$86</p>
        </section>
        <section className="product">
          <h3>Water filter 12</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$123</p>
        </section>
        <section className="product">
          <h3>Sleeping mat 12</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$160</p>
        </section>
        <section className="product">
          <h3>Trekking poles 12</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$197</p>
        </section>
        <section className="product">
          <h3>Fleece top 12</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$54</p>
        </section>
        <section className="product">
          <h3>Map case 12</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$91</p>
        </section>
        <section className="product">
          <h3>Trail jacket 13</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$128</p>
        </section>
        <section className="product">
          <h3>Rain shell 13</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$165</p>
        </section>
        <section className="product">
          <h3>Wool beanie 13</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$22</p>
        </section>
        <section className="product">
          <h3>Hiking boots 13</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$59</p>
        </section>
        <section className="product">
          <h3>Day pack 13</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$96</p>
        </section>
        <section className="product">
          <h3>Camp stove 13</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$133</p>
        </section>
        <section className="product">
          <h3>Head torch 13</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$170</p>
        </section>
        <section className="product">
          <h3>Water filter 13</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$27</p>
        </section>
        <section className="product">
          <h3>Sleeping mat 13</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$64</p>
        </section>
        <section className="product">
          <h3>Trekking poles 13</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$101</p>
        </section>
        <section className="product">
          <h3>Fleece top 13</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$138</p>
        </section>
        <section className="product">
          <h3>Map case 13</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$175</p>
        </section>
        <section className="product">
          <h3>Trail jacket 14</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$32</p>
        </section>
        <section className="product">
          <h3>Rain shell 14</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$69</p>
        </section>
        <section className="product">
          <h3>Wool beanie 14</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$106</p>
        </section>
        <section className="product">
          <h3>Hiking boots 14</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$143</p>
        </section>
        <section className="product">
          <h3>Day pack 14</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$180</p>
        </section>
        <section className="product">
          <h3>Camp stove 14</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$37</p>
        </section>
        <section className="product">
          <h3>Head torch 14</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$74</p>
        </section>
        <section className="product">
          <h3>Water filter 14</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$111</p>
        </section>
        <section className="product">
          <h3>Sleeping mat 14</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$148</p>
        </section>
        <section className="product">
          <h3>Trekking poles 14</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$185</p>
        </section>
        <section className="product">
          <h3>Fleece top 14</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$42</p>
        </section>
        <section className="product">
          <h3>Map case 14</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$79</p>
        </section>
        <section className="product">
          <h3>Trail jacket 15</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$116</p>
        </section>
        <section className="product">
          <h3>Rain shell 15</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$153</p>
        </section>
        <section className="product">
          <h3>Wool beanie 15</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$190</p>
        </section>
        <section className="product">
          <h3>Hiking boots 15</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$47</p>
        </section>
        <section className="product">
          <h3>Day pack 15</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$84</p>
        </section>
        <section className="product">
          <h3>Camp stove 15</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$121</p>
        </section>
        <section className="product">
          <h3>Head torch 15</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$158</p>
        </section>
        <section className="product">
          <h3>Water filter 15</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$195</p>
        </section>
        <section className="product">
          <h3>Sleeping mat 15</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$52</p>
        </section>
        <section className="product">
          <h3>Trekking poles 15</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$89</p>
        </section>
        <section className="product">
          <h3>Fleece top 15</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$126</p>
        </section>
        <section className="product">
          <h3>Map case 15</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$163</p>
        </section>
        <section className="product">
          <h3>Trail jacket 16</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$20</p>
        </section>
        <section className="product">
          <h3>Rain shell 16</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$57</p>
        </section>
        <section className="product">
          <h3>Wool beanie 16</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$94</p>
        </section>
        <section className="product">
          <h3>Hiking boots 16</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$131</p>
        </section>
        <section className="product">
          <h3>Day pack 16</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$168</p>
        </section>
        <section className="product">
          <h3>Camp stove 16</h3>
          <p className="desc">Keeps the weather out all day.</p>
          <p className="price">$25</p>
        </section>
        <section className="product">
          <h3>Head torch 16</h3>
          <p className="desc">Soft merino for cold mornings.</p>
          <p className="price">$62</p>
        </section>
        <section className="product">
          <h3>Water filter 16</h3>
          <p className="desc">Grippy soles, broken in fast.</p>
          <p className="price">$99</p>
        </section>
        <section className="product">
          <h3>Sleeping mat 16</h3>
          <p className="desc">Twenty litres with a hip belt.</p>
          <p className="price">$136</p>
        </section>
        <section className="product">
          <h3>Trekking poles 16</h3>
          <p className="desc">Boils a litre in three minutes.</p>
          <p className="price">$173</p>
        </section>
        <section className="product">
          <h3>Fleece top 16</h3>
          <p className="desc">Bright, with a red night mode.</p>
          <p className="price">$30</p>
        </section>
        <section className="product">
          <h3>Map case 16</h3>
          <p className="desc">Clean water from any stream.</p>
          <p className="price">$67</p>
        </section>
        <section className="product">
          <h3>Trail jacket 17</h3>
          <p className="desc">Light, warm and packs small.</p>
          <p className="price">$104</p>
        </section>
      </main>
      <footer className="footer">Free returns within 30 days.</footer>
    </div>
  )
}
