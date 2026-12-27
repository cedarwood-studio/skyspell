# Third-party code

Skyspell is AGPL-3.0-only (see [LICENSE](LICENSE)). It uses the code below, all under licenses that allow this. None of them asks for a separate NOTICE file.

## Shipped in this repository

The libraries the page and the app frame load are built into `public/vendor/` by `scripts/vendor.mjs` and committed, so running Skyspell needs no build step. The full license text of each is in [public/vendor/LICENSES.txt](public/vendor/LICENSES.txt).

| Package | Version | License | In |
| --- | --- | --- | --- |
| react, react-dom | 18.3.1 | MIT | `react*.js`, `react-dom*.js` |
| scheduler (inside React DOM's build) | 0.23.2 | MIT | `react-dom*.js` |
| react-refresh | 0.14.2 | MIT | `react-refresh.js` |
| sucrase | 3.35.1 | MIT | `sucrase.js` |
| lines-and-columns, @jridgewell/gen-mapping, resolve-uri, sourcemap-codec, trace-mapping (inside Sucrase) | 1.2.4, 0.3.13, 3.1.3, 1.6.0, 0.3.31 | MIT | `sucrase.js` |
| ts-interface-checker (inside Sucrase) | 0.1.13 | Apache-2.0 | `sucrase.js` |
| alpinejs | 3.17.6 | MIT | `alpine.js` |
| @vue/reactivity, @vue/shared (inside Alpine's build) | 3.5.47 | MIT | `alpine.js` |
| @hotwired/turbo | 8.0.23 | MIT (stated in its package; it ships no license file) | `hotwire.js` |
| @hotwired/stimulus | 3.2.2 | MIT | `hotwire.js` |
| preact | 10.29.8 | MIT | `preact.js` |
| @preact/signals, @preact/signals-core | 2.12.0, 1.15.0 | MIT | `preact.js` |
| @prefresh/core | 1.5.11 | MIT | `preact.js` |
| htm | 3.1.1 | Apache-2.0 | `preact.js` |

## Installed by npm to run the server

| Package | License |
| --- | --- |
| esbuild, and its prebuilt binary for your platform | MIT |
| linkedom | ISC |
| ws | MIT |
| htmlparser2, dom-serializer, html-escaper | MIT |
| css-select, css-what, domelementtype, domhandler, domutils, entities, nth-check | BSD-2-Clause |
| boolbase, uhyphen | ISC |
| cssomnom | Apache-2.0 |
| @earendil-works/pi-ai, @earendil-works/pi-agent-core, @earendil-works/pi-schema, @earendil-works/pi-telemetry (the built-in helpers' agent loop) | MIT (stated in their packages; they ship no license file) |
| openai, the one vendor SDK the helpers load | Apache-2.0 |
| @google/genai, google-auth-library, gaxios, gcp-metadata, google-logging-utils, @anthropic-ai/sdk, @aws-sdk/*, @aws/lambda-invoke-store, @smithy/* (pulled in by pi-ai, never loaded by Skyspell) | Apache-2.0, MIT for @anthropic-ai/sdk |
| partial-json, agent-base, http-proxy-agent, https-proxy-agent, proxy-agent-negotiate, node-fetch, fetch-blob, formdata-polyfill, data-uri-to-buffer, node-domexception, web-streams-polyfill, json-bigint, bignumber.js, json-schema-to-ts, ts-algebra, jwa, jws, extend, base64-js, bowser, debug, ms, p-retry, retry, safe-buffer, standardwebhooks, @babel/runtime, @types/node, @types/retry, undici-types | MIT |
| ecdsa-sig-formatter, long | Apache-2.0 |
| protobufjs and its @protobufjs/* parts, buffer-equal-constant-time | BSD-3-Clause |
| tslib | 0BSD |

The development dependencies in `package.json` are the sources of `public/vendor/`, plus their own dependencies (MIT, Apache-2.0 for `htm` and `ts-interface-checker`). Exact versions are in `package-lock.json`.
