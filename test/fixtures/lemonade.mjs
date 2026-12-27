// A short made-up session for replay tests and demos: a lemonade stand tracker built in four requests (stubbed replies,
// so no model runs). Each step is a whole file, as the builder would write it.
const app = ({ title, bg = '#fffbe6', cup = '#f5c400', goal = false, chart = false }) => `import React, { useState } from 'react'

const css = \`
  html, body, #root { margin: 0; height: 100%; }
  body { font-family: system-ui, sans-serif; background: ${bg}; color: #2a2410; }
  .app { min-height: 100%; display: grid; align-content: start; gap: 14px; padding: 18px; box-sizing: border-box; }
  h1 { margin: 0; font-size: 26px; }
  .row { display: flex; gap: 10px; align-items: center; }
  button { font: inherit; font-size: 18px; padding: 10px 16px; border-radius: 12px; border: 0; background: ${cup}; color: #2a2410; font-weight: 700; }
  .cups { display: flex; flex-wrap: wrap; gap: 6px; }
  .cup { width: 26px; height: 34px; border-radius: 4px 4px 10px 10px; background: ${cup}; }
  .bar { height: 14px; border-radius: 7px; background: #eadfb0; overflow: hidden; }
  .bar i { display: block; height: 100%; background: #3a9d4a; }
\`

export default function App() {
  const [sold, setSold] = useState(3)
  return (
    <div className="app">
      <style>{css}</style>
      <h1>${title}</h1>
      <div className="row"><button onClick={() => setSold(sold + 1)}>Sold a cup</button><span>{sold} cups, {'$' + (sold * 1.5).toFixed(2)}</span></div>
      <div className="cups">{Array.from({ length: sold }, (_, i) => <span className="cup" key={i} />)}</div>${goal ? `
      <div>Goal: 20 cups</div><div className="bar"><i style={{ width: Math.min(100, sold * 5) + '%' }} /></div>` : ''}${chart ? `
      <div className="row">{['Mon', 'Tue', 'Wed', 'Thu'].map((d, i) => <span key={d} style={{ display: 'inline-block', width: 36, textAlign: 'center' }}><span style={{ display: 'block', height: 20 + i * 14, background: '${cup}', borderRadius: 4 }} />{d}</span>)}</div>` : ''}
    </div>
  )
}
`
const file = o => `<<<<<<< FILE\n${app(o)}>>>>>>> FILE\n`
export const LEMONADE = {
  name: 'lemonade', mode: 'code', edit_model: 'stub', target: 'react', stub_target: 'react', source: 'starter',
  steps: [
    { call: 'build', args: { instruction: 'Make a lemonade stand tracker: a button to count cups sold and the money made' }, stub: file({ title: 'Lemonade stand' }) },
    { pause_ms: 1200 },
    { call: 'build', args: { instruction: 'Make the cups bright yellow and the background a soft cream' }, stub: file({ title: 'Lemonade stand', bg: '#fff8dc', cup: '#ffd21f' }) },
    { pause_ms: 1200 },
    { call: 'build', args: { instruction: 'Add a goal of twenty cups with a progress bar' }, stub: file({ title: 'Lemonade stand', bg: '#fff8dc', cup: '#ffd21f', goal: true }) },
    { pause_ms: 1200 },
    { call: 'build', args: { instruction: 'Show cups sold per day this week as small bars' }, stub: file({ title: 'Lemonade stand', bg: '#fff8dc', cup: '#ffd21f', goal: true, chart: true }) },
  ],
}
