---
name: Chromium SOCKS5 auth workaround
description: Why carrier automation routes Chromium through a local HTTP forwarder instead of an authenticated SOCKS5 proxy directly.
---

Chromium **cannot perform SOCKS5 authentication** — it fails with "Browser does not
support socks5 proxy authentication". So Playwright/Chromium can never be pointed at an
authenticated `socks5://user:pass@host` upstream directly.

**Workaround (api-server):** start one local, loopback-only, *unauthenticated* HTTP proxy
per configured SOCKS5 upstream using `proxy-chain` (`new Server({ port: 0, host: "127.0.0.1",
prepareRequestFunction: () => ({ upstreamProxyUrl }) })`). Chromium connects to
`http://127.0.0.1:<ephemeralPort>` (no auth) and proxy-chain forwards through the
authenticated SOCKS5 upstream. With `port: 0`, read the real port from `server.port`
only **after** `await server.listen()`.

**Why:** carrier portals must be reached from a Korean residential IP via the
authenticated SOCKS5 proxy, but Chromium's auth limitation blocks the direct path.

**How to apply:** initialize the forwarders idempotently (cache the init promise) and
call init both eagerly at server startup and lazily before creating a browser context.
Non-browser fetches (Node) can still use `SocksProxyAgent` directly — they don't have
this limitation.
