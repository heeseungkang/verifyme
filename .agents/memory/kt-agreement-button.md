---
name: KT agreement button — aria-checked <button> not checkbox
description: KT 통합 포털 agreement toggles are custom <button aria-checked> elements; text-match on wrapper divs is a no-op; must click the real button and verify aria-checked with retry.
---

# KT portal: agreement toggles are `<button aria-checked>`, not checkboxes

## The rule

`checkAllAgreements` must click the actual `<button>` element with `hasText: /^모두 동의하기/`
and verify `aria-checked === "true"` **before** proceeding. A plain text-match that
includes `div`/`span`/`label` tags will hit the outer wrapper `<div>` first (document
order), which has no handler → no-op → agreements stay unchecked → submit stays
disabled → OTP field never appears → TIMEOUT.

**Why:** the KT accounts.kt.com portal (React) renders each agreement row and the
"모두 동의하기" toggle as a custom `<button role-adjacent aria-checked>` component.
There are no native `<input type="checkbox">` in the DOM (checkboxCount = 0).
Every wrapper `<div>` in the same subtree also contains the same text (innerText
inherits from children), so a querySelectorAll over broad tags matches the div first.

**How to apply:** in `checkAllAgreements`, use:
```ts
page.locator("button").filter({ hasText: /^모두 동의하기/ }).first()
```
then verify `aria-checked === "true"` in a retry loop (6 attempts, ~500ms + 700ms
gap) to absorb the React hydration race that occurs on slow proxied connections.
If the primary button isn't available, fall back to individual `(필수)` buttons
(same retry-verify pattern), then legacy clickByText, then native checkbox selectors.

## Secondary quirks found during debugging

- **Hydration race:** under the SOCKS5 proxy the page takes longer to hydrate. A
  click that lands before React attaches the onClick handler is silently swallowed —
  `aria-checked` stays false even though the click "succeeded". The retry loop handles
  this; do not remove or shorten it.

- **mode=dump vs beforeInfo selector disagreement:** `page.locator().filter().click()`
  (Playwright actionable click) can time out on a hidden/non-actionable element if the
  combined locator (button + a + input) resolves to a wrong first match. For the submit
  click use `clickByText` with evaluate-based `el.click()` (button-only tags) — it
  bypasses actionability and hits the real enabled `<button>` directly.

- **KMC 40600 block:** "한국모바일인증 본인인증이 차단된 상태입니다" is a temporary
  anti-abuse block at the KMC layer, not a code bug. Stop re-running with the same
  test identity until the block clears (~minutes to hours).

## Confirmed end-to-end

Real SMS arrived at test number (01044309113 / 강희승 / LG U+ 알뜰폰) after the fix.
OTP field appeared (`outcome: "otp_field_appeared"`) under proxy=auto on accounts.kt.com.
