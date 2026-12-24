# Standalone vendored runtime

The standalone review host serves React locally and does not require npm at runtime.

| Component | Version | Upstream file | SHA-256 |
|---|---|---|---|
| React | 18.2.0 | `react@18.2.0/umd/react.production.min.js` | `4B4969FA4EF3594324DA2C6D78CE8766FBBC2FD121FFF395AEDF997DB0A99A06` |
| React DOM | 18.2.0 | `react-dom@18.2.0/umd/react-dom.production.min.js` | `21758ED084CD0E37E735722EE4F3957EA960628A29DFA6C3CE1A1D47A2D6E4F7` |

Both packages are MIT licensed. The upstream LICENSE text is retained verbatim in
`LICENSE.react.txt` and `LICENSE.react-dom.txt`. The production UMD files were fetched
from the official npm package mirror `https://unpkg.com/` on 2026-12-24 and are not
modified after download. `/static/client.js` is served directly from the package root
`client.js`; no second copy is maintained.
