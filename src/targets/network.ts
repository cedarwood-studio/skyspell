// What every edit model is told about the internet. The app frame may load scripts, styles, images, fonts and data
// over https (server/gate.ts FRAME_CSP); a load that fails reaches the check after the change as a fact, so the model can
// try another source. It also carries two rules about the app's scripts that every kind needs (SCRIPTS).

const COMMON = `- The app may use the internet over https: images, fonts and stylesheets by URL, and fetch from public APIs that allow it from any site (CORS). Every URL must be one you know exists: never invent an image URL. For a picture of a particular subject (a named animal, a dish, a place, a product) whose real URL you do not know, use LOOKUP images when lookups are offered below the request; without one, draw it as inline SVG. Only where any photo will do (a background, a texture), https://picsum.photos/seed/<word>/<width>/<height> gives a random photo: the seed only keeps the same photo each time and never picks its subject. If something does not load, or one of the app's requests fails, you are told, with its URL; then use another source.`

// A line starting with ( or [ after a statement with no semicolon is joined to that statement (a session's edit broke
// that way); a loop or a WebGL renderer not stopped in its cleanup goes on after the code that made it is replaced,
// and each WebGL context left behind counts against the browser's small limit.
const SCRIPTS = `- In scripts, end every statement with a semicolon, and never start a line with ( or [.
- Animation loops, timers and 3D (three.js, WebGL): start them where they can be stopped and stop them in the cleanup (an effect's returned function): cancelAnimationFrame the latest frame id, clear timers, remove listeners, and for three.js call renderer.dispose() and renderer.forceContextLoss() and remove its canvas. Create everything a loop uses before the loop first runs.`

// for the module targets (React, Preact): libraries are imported by URL from a CDN that serves ES modules
export const NETWORK_MODULE = `${COMMON}
${SCRIPTS}
- Libraries from a CDN may be imported by full URL with a pinned version, from esm.sh or jsDelivr: import L from 'https://esm.sh/leaflet@1.9.4'; import confetti from 'https://cdn.jsdelivr.net/npm/canvas-confetti@1.9.3/+esm'. Use plain JavaScript libraries (Leaflet, Chart.js, date-fns, canvas-confetti), driven from a ref and an effect; not ones that bring their own React or Preact. A library's stylesheet goes in a <link rel="stylesheet" href="https://..."> element in the markup.`

// for the HTML targets (Alpine, Hotwire, Plain HTML): libraries are classic scripts by URL
export const NETWORK_HTML = `${COMMON}
${SCRIPTS}
- Libraries from a CDN may be loaded with <script src="https://..."></script> elements with a pinned version, from jsDelivr or unpkg: <script src="https://unpkg.com/leaflet@1.9.4/dist/leaflet.js"></script> with <link rel="stylesheet" href="https://unpkg.com/leaflet@1.9.4/dist/leaflet.css">, or <script src="https://cdn.jsdelivr.net/npm/chart.js@4.4.1"></script>. They are loaded once, in order, before the document is shown, and stay loaded.`
