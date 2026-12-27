// The markup cleaner of the guard script, kept in a file of its own because it is also written, as source, into the guard (clean-src.mjs,
// made from this file by scripts/gen-clean-src.mjs; a test checks that it is up to date). Wrangler's bundler adds helpers to a function
// it bundles, which would make the function's own text useless as source, so the Worker never takes the guard's text from a function.
// The markup cleaner, written to need nothing the app could have changed: it is handed the three intrinsics it uses (Reflect.apply,
// String.prototype.charCodeAt and slice), as they were when the guard started, and calls only those; no regular expression, no
// string method looked up when it runs, no iterator. It is written into GUARD and into the replay player as source (makeClean
// is self-contained), and the Worker uses it on the markup it serves.
//   - frame, object, embed, frameset, fencedframe and portal tags are renamed <x-iframe> and so on, and so is shadowrootmode;
//   - a tag with a namespace prefix is matched by its local name (<h:iframe>);
//   - a <link> whose tag is not in a plain grammar, or whose rel is anything but a short allowlist (or holds an entity), is renamed
//     <x-link>: preconnect, dns-prefetch, prefetch and prerender open a connection or fetch ahead, and Chromium applies no policy
//     to the first two.
export function makeClean(R, cca, sl) {
  const at = (s, i) => R(cca, s, [i])
  const sub = (s, a, b) => R(sl, s, [a, b])
  const low = c => (c >= 65 && c <= 90 ? c + 32 : c)
  const ws = c => c === 32 || c === 9 || c === 10 || c === 12 || c === 13
  const word = (s, i, w) => { for (let k = 0; k < w.length; k++) if (low(at(s, i + k)) !== at(w, k)) return false; return true }
  const eqi = (s, w) => s.length === w.length && word(s, 0, w)
  const TAGS = ['iframe', 'frame', 'frameset', 'object', 'embed', 'fencedframe', 'portal']
  const RELS = ['stylesheet', 'icon', 'shortcut', 'apple-touch-icon', 'preload', 'modulepreload', 'alternate', 'canonical', 'author', 'license']
  // a rel value that opens nothing and fetches nothing it should not: every token on the list, no entity in it
  const relOk = v => {
    const s = '' + v, n = s.length
    let i = 0
    while (i < n) {
      while (i < n && ws(at(s, i))) i++
      let j = i
      while (j < n && !ws(at(s, j))) { if (at(s, j) === 38) return false; j++ }
      if (j > i) {
        let ok = false
        for (let t = 0; t < RELS.length; t++) if (j - i === RELS[t].length && word(s, i, RELS[t])) { ok = true; break }
        if (!ok) return false
      }
      i = j
    }
    return true
  }
  // A <link> is kept only when its tag is in a plain grammar this reads exactly as a browser's tokenizer would: attribute names of
  // letters, digits and hyphens, then optionally = and a value that is quoted, or has no quote, equals sign, angle bracket or
  // backtick; a space before each name; nothing but a / right before the closing >. Anything else (a stray =, a quote in a name, a
  // / between attributes, a missing end) is not read at all: the tag is renamed, so the two cannot disagree about what is in it.
  // And every rel in it must pass relOk.
  const linkOk = (s, p, n) => {
    let i = p
    for (;;) {
      let sp = false
      while (i < n && ws(at(s, i))) { i++; sp = true }
      if (i >= n) return false
      const c = at(s, i)
      if (c === 62) return true
      if (c === 47) return at(s, i + 1) === 62
      if (!sp) return false
      const a0 = low(c)
      if (!(a0 >= 97 && a0 <= 122)) return false
      const a = i
      while (i < n) { const d = low(at(s, i)); if ((d >= 97 && d <= 122) || (d >= 48 && d <= 57) || d === 45) i++; else break }
      const name = sub(s, a, i)
      while (i < n && ws(at(s, i))) i++
      let val = ''
      if (at(s, i) === 61) {
        i++
        while (i < n && ws(at(s, i))) i++
        const q = at(s, i)
        if (q === 34 || q === 39) {
          const b = ++i
          while (i < n && at(s, i) !== q) i++
          if (i >= n) return false
          val = sub(s, b, i); i++
          const e = at(s, i)
          if (!(ws(e) || e === 62 || e === 47)) return false
        } else {
          const b = i
          while (i < n && !ws(at(s, i)) && at(s, i) !== 62) { const d = at(s, i); if (d === 34 || d === 39 || d === 61 || d === 60 || d === 96) return false; i++ }
          if (i === b) return false
          val = sub(s, b, i)
        }
      }
      if (eqi(name, 'rel') && !relOk(val)) return false
    }
  }
  const clean = html => {
    const s = '' + html, n = s.length
    let out = '', last = 0
    for (let i = 0; i < n; i++) {
      const c = at(s, i)
      if (c === 60) {
        let j = i + 1
        if (at(s, j) === 47) j++
        // the tag's name, whatever namespace prefix it carries (<h:iframe xmlns:h=...> is an iframe to an XML parser): its local name is after the last colon
        let e = j, lc = j - 1
        while (e < n) { const d = at(s, e); if (ws(d) || d === 47 || d === 62) break; if (d === 58) lc = e; e++ }
        const ln = lc + 1
        let done = false
        for (let t = 0; t < TAGS.length; t++) if (e - ln === TAGS[t].length && word(s, ln, TAGS[t])) { out += sub(s, last, j) + 'x-'; last = j; done = true; break }
        if (!done && j === i + 1 && e - ln === 4 && word(s, ln, 'link') && !linkOk(s, e, n)) { out += sub(s, last, j) + 'x-'; last = j }
      } else if ((c === 115 || c === 83) && word(s, i, 'shadowrootmode')) {
        out += sub(s, last, i + 13) + (at(s, i + 13) === 69 ? 'X' : 'x'); last = i + 14; i += 13
      }
    }
    return last === 0 ? s : out + sub(s, last, n)
  }
  return { clean, relOk, eqi }
}
