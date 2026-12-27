# What holds each rule of a shared page

The rules for a shared page, what enforces each, what is left over, and what has to change before anyone but the Worker's
owner can publish. The long account of how it works is "Sharing an app" in [how-it-works.md](how-it-works.md); this page is the
honest list.

Two kinds of enforcement. **Policy** is the browser's own: a content security policy, a sandbox flag, the same-origin rule, the page
with the bar's frame policy. An app cannot switch it off. **Guard** is the script that runs first in every app (`GUARD` in
`worker/worker.mjs`). It runs in the same page as the app it guards, so it is best effort: a way past it that nobody has found is a
way past the rule it holds. The guard is defense in depth where a policy stands behind it, and the only thing there is where none does.

## The rules

| Rule | Holds by | What holds it |
| --- | --- | --- |
| 1. Data leaves only to sites the owner confirmed | Policy, and the tool | `connect-src` is the confirmed origins or `'none'`; `form-action 'none'`; no frames, workers or service workers (`frame-src`, `child-src`, `worker-src` `'none'`); the tool asks the owner and the Worker refuses a bad list. |
| 1 (the channels no policy covers) | Guard only | WebRTC (constructors removed; no `webrtc` directive exists that both browsers know); a connection opened by `preconnect` or `dns-prefetch` (Chromium applies no policy to them; the cleaner refuses such links, in markup, strings and every later change). |
| 2. Local storage allowed, one creation cannot read another's | Policy | Each app has its own origin, `<random label>.<apps' domain>`, and `allow-same-origin` keeps it; the browser's same-origin rule keeps every other app, and the page with the bar, out of its storage. |
| 2 (no cookies) | Guard only, while the apps share a domain with the bar | The Worker sets and reads none; the guard makes `document.cookie` empty. A cookie set for the whole domain would reach every other shared page and can break them (headers too large). A listed domain for the apps would make this policy (see below). |
| 3. Links to other sites open in a new tab only | Guard, over a sandbox flag | `allow-popups` has to be in the sandbox for a new tab to open at all, and it also lets a script open a window; the guard removes `window.open`, cancels every click on a link and opens the page itself with no opener, and cancels middle click, menu and drag on links. A tab opened this way keeps the sandbox (no `allow-popups-to-escape-sandbox`). |
| 3 (the shared page is never navigated) | Policy | The page with the bar frames the app with `frame-src <the app's address>`, so the browser refuses any other address in that frame, whoever asks (script, meta refresh, a link without a target, a form); the sandbox has no top navigation. |
| 4. No script navigation | Policy for the page, guard for windows | As above for the page; `window.open` and scripted new tabs are the guard's. |
| 4. Nothing pulled in from other sites | Policy, and the tool | `script-src`, `style-src`, `font-src`, `img-src` and `media-src` are the app's own address, `data:` and `blob:`; what an app names at the five library hosts is fetched and bundled when the owner presses Share (pinned, in a sandbox, size and time capped). |
| 5. Only the owner's press publishes | The tool and the Worker | The Worker takes writes only with the secret, which only the tool's server holds; no model has a tool for it. |
| 5. The bar page has no script | Policy | Its policy has no `script-src`, and it carries none. |
| 5. A replay holds what the owner left in, and each version reaches only what it used | The tool, and policy | The tool builds it from the draft the owner edited; each version carries its own `connect-src`, narrower than the page's. |
| 5. A Report link stays | The Worker | A page without one is not published; the bar always shows it. |
| 6. The header | The Worker | Markup, with colors in one place. |

## What a frame can still do

A frame an app makes has a window of its own that none of the guard has touched: its own `open()`, its own WebRTC, its own `document.cookie`.
No policy denies that window: tested in both browsers, a frame with no address (`about:blank`) and a `srcdoc` frame get a script-capable
window under `frame-src 'none'` and `child-src 'none'`, and under a sandbox that lets scripts run (the app needs them). A sandbox
attribute cannot be forced on frames the app makes. So the guard works to make sure no frame ever exists: frame tags are renamed in the
markup and in every string before the parser sees it (also with a namespace prefix); a frame element cannot be created by script
(`createElement('iframe')` gives an inert `x-iframe`); XML documents, `DOMParser` types other than HTML, `XSLTProcessor`,
`createDocument` and `responseXML` are refused; nodes are cleaned before the setters and methods that insert them; an observer, a
timer and every guarded event look for a frame and, if one is ever found, **replace the page with "This page was stopped."**

What a frame that exists for less than one task can do before that: set a cookie (this lasts), start a WebRTC connection (it is
closed with the frame, but its first packets may have gone), open a window if the visitor's click is the task. Everything a hostile
app could do through such a frame is within the leftover risks below; none of it is a way to read another creation's storage.

A tab opened on a `blob:` link an app made (measured in both browsers, on a page with the app's policy and no guard) is a document at the
app's own origin that inherits the policy that made it (`connect-src` still refuses a fetch) but has its own `window.open`, WebRTC and
the app's storage, and in Firefox could set a cookie, with no guard in it. That is why a link keeps no `blob:`, `data:` or script
address, and why middle click, the menu and dragging on a link are canceled: the guard has to be in the page for the tab to be safe.

## Left over, while only the owner publishes

- A way into a frame that nobody has found (the guard has been beaten three times, each time through a path it did not wrap), and
  what a frame can do in the task it exists: cookies on the shared domain, WebRTC to any host, a scripted new tab.
- Cookie tossing across the apps and the bar page while they share a registrable domain (the guard is the only protection; the owner
  has the decision about a listed domain).
- Chromium's `preconnect` and `dns-prefetch`: no policy, and the check could not be observed in the test browser (hypothesis).
- A name on the confirmed list that resolves to a private address (the browser's local-network rules and CORS stand there).
- The library hosts' own content at share time (a pinned version of a package is what its publisher says it was).
- A browser without Trusted Types (Safari at the time of writing), where the markup cleaning is the only thing before the parser.
- What the owner confirms: a confirmed site gets whatever a visitor types into the app.

## Before anyone but the owner can publish

1. **A separate domain for the apps, on the Public Suffix List.** Then cookies and storage are separated by the browser, not by the guard.
2. **A design where a hostile creation cannot open windows or reach the network without the wrapper's help.** Today a creation is
   trusted code in the visitor's browser held in by policy and a script it could in principle defeat. The way to remove the guard from
   the list is to take the powers away: no `allow-popups` (links are opened by a small script in the page with the bar, on the apps'
   behalf, after a visitor's click), network only through a relay the Worker's operator runs (so `connect-src` names the relay and the relay names
   the sites), and storage as it is. WebRTC has no policy in any browser; only not running a creation's code in the visitor's
   browser, or running only creations a person has reviewed, removes it.
3. A curated list of data sites the confirm step may offer, or the relay, so that a stranger cannot confirm an attacker's site.
4. A takedown path behind the Report link, per-owner limits, and a look at storage per origin.
