// Target one: a single React component file (JSX, function components and hooks), compiled in the page by Sucrase
// and run in the sandboxed frame with React's development build and Fast Refresh, so state survives most edits.
// A target defines: the starting document, what the edit model is told (prompt and edit format), how an edit is
// applied, how the frame runs it (its vendored scripts and runtime, and the page's compile step), and what Approve saves.
import { NETWORK_MODULE } from './network.ts'
import { EditParser, applyEdit } from '../../public/code-edits.js'
import { transform } from '../../public/vendor/sucrase.js'
import { standalone, urlImports } from './standalone.ts'

const STARTER = `import React, { useState } from 'react'

const css = \`
  html, body, #root { margin: 0; height: 100%; }
  body { font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; background: #ffffff; color: #1d2430; }
  .app { min-height: 100%; display: grid; place-items: center; }
  .hint { color: #8a94a6; }
\`

export default function App() {
  return (
    <div className="app">
      <style>{css}</style>
      <p className="hint">Say what to build.</p>
    </div>
  )
}
`

const SYSTEM = `You write and edit one React component file while its owner watches it run. The file is the whole app: it fills the entire browser window, inside a sandboxed frame that can reach the internet over https (it has no other files of its own). Every answer is applied at once and shown.

The file:
- JavaScript with JSX: React 18 function components and hooks. Import from 'react' (for example: import React, { useState, useEffect } from 'react') and from CDN URLs as below; no TypeScript.
${NETWORK_MODULE}
- The default export is the root component. It is rendered into an empty page (#root); the app owns the whole window, including html, body and #root: set their size, layout and background in its CSS.
- Styles: plain CSS in a template string named css near the top of the file, rendered as <style>{css}</style> inside the root component. Use class names; inline styles only for values computed at run time.
- Make things really work: a request for something interactive gets real state, event handlers and logic, not a picture of it.
- The app is in use while you edit it: a component whose hooks change starts over with fresh state on screen. When you add a feature to a component that holds what the user has entered or played, put the feature's own state in a new component instead of adding hooks to that one.
- No alert, confirm or prompt (they are blocked): show messages in the page. Forms: handle onSubmit with preventDefault, or a button's onClick.

Answer with edit blocks only. No prose, no explanations, no code fences around the blocks.
- To change the file, one or more blocks:
<<<<<<< SEARCH
lines copied exactly from the current file
=======
the lines that replace them
>>>>>>> REPLACE
  SEARCH must match the current file exactly, including indentation, and match only one place: add a neighbouring line when needed. Keep each block small; several small blocks beat one large one. Blocks are applied in order, each to the result of the one before.
- To write the whole file, when the request starts over or builds something new, or when most of the file changes:
<<<<<<< FILE
the complete file
>>>>>>> FILE
- If the request cannot be done in this file, one line: NONE: <short reason>

Rules:
- Do what was asked and keep everything else as it is.
- "this", "that", "here" mean the pointed elements, given with their line in the file.
- "Scratch everything", "start over", or "make a <new thing>" with nothing worth keeping: write the whole file.`


const boot = (source: string) => {
  const code = transform(source, { transforms: ['jsx', 'imports'], production: true, filePath: 'App.jsx' }).code
  return `(async () => {
  const ext = {}
  for (const u of ${JSON.stringify(urlImports(code))}) ext[u] = await import(u)
  const module = { exports: {} }
  const require = n => { if (n === 'react') return React; if (n === 'react-dom' || n === 'react-dom/client') return ReactDOM; if (n in ext) return { ...ext[n], __esModule: true }; throw new Error('cannot import ' + n) }
  new Function('require', 'module', 'exports', 'React', ${JSON.stringify(code)})(require, module, module.exports, React)
  ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(module.exports.default))
})()`
}

export default {
  name: 'react',
  label: 'React',
  file: 'App.jsx',
  starter: STARTER,
  system: SYSTEM,
  // the edit vocabulary: search-and-replace blocks or a whole file, applied to the text
  Parser: EditParser,
  apply: (src: string, ev: { edit: { search: string, replace: string } }) => applyEdit(src, ev.edit),
  // the frame: scripts inlined into its document, in order (vendored), then the shared frame runtime and this target's
  frame: { scripts: ['vendor/react-refresh.js', 'vendor/react.development.js', 'vendor/react-dom.development.js', 'hook-key.js'], runtime: 'targets/react-frame.js' },
  // the page module that turns the source into what the frame runs (compile in the page, keep the transformer warm)
  page: 'targets/react.js',
  // Approve saves the component file a developer can drop into a React project, and the app as one HTML file that
  // runs on its own (React's production build inlined, the file compiled once)
  approve: (source: string) => [{ name: 'App.jsx', text: source }, { name: 'app.html', text: standalone({ title: 'App', scripts: ['vendor/react.production.min.js', 'vendor/react-dom.production.min.js'], boot: boot(source) }) }],
}
