---
name: OAuth popup login done-page pattern
description: Popup-based Naver/Kakao OAuth login uses a shared opener-aware "done page"; covers its XSS/open-redirect pitfalls and the freshLogin heuristic.
---

Popup-based OAuth login (as opposed to full-page redirect) works by having the OAuth
callback route ALL exits (success, error, expired, mismatch) through one shared
"done page": if `window.opener` exists, the page closes itself; otherwise it does
`location.replace(dest)` to preserve the legacy full-page-redirect behavior for
callers that don't opt into popup mode. The opener polls `/status/:sessionId`
separately and force-closes the popup once it observes a terminal status — the
done page's own self-close is just a fallback/UX nicety.

**Why:** this lets one popup-blocker-safe flow (`window.open()` called synchronously
inside the click handler, before any `await`) coexist with an existing full-page
redirect flow without duplicating callback logic, and without the popup needing to
know its own final destination.

**How to apply / pitfalls:**
- The done-page HTML embeds a `dest` query param inside an inline `<script>` via
  `JSON.stringify(dest)`. `JSON.stringify` does NOT escape `</script>`, so a `dest`
  containing that literal string breaks out of the script block — reflected XSS on
  a public, unauthenticated route. Always post-process with
  `.replace(/</g, "\\u003c")` before interpolating into a `<script>` block.
- Validate `dest` as relative-only: reject values starting with `//` or `/\` (both
  are browser-normalized to protocol-relative/absolute URLs) to prevent open
  redirects via `location.replace(dest)`.
- For providers without a "silent session check" (e.g. Naver has no `prompt=none`,
  unlike Kakao's `prompt=none`), whether the popup login was a *fresh* login (user
  typed credentials) vs. an existing SSO session can only be estimated heuristically
  — e.g. elapsed time between session creation and callback arrival (~10s threshold:
  SSO passthrough is sub-second/few-seconds, actual credential entry or first-time
  consent screens take much longer). Log the measured elapsed time in the callback
  during initial rollout to sanity-check the threshold and catch timezone-parsing
  bugs in the stored timestamp.
