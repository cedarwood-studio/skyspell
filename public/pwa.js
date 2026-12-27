// Registers the small worker that shows a "not running" note (sw.js, relative so it works under a sub-path). A browser that
// has no workers here (a private window, an address that is not secure) simply goes without.
if ('serviceWorker' in navigator) {
  addEventListener('load', () => { navigator.serviceWorker.register('sw.js', { scope: './' }).catch(() => {}) })
}
