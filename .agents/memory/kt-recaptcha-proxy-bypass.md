---
name: KT/carrier reCAPTCHA proxy bypass
description: Why carrier OTP sends fail through the SOCKS5 proxy and how the reCAPTCHA bypass fixes it
---

# Carrier portals: bypass the proxy for Google/reCAPTCHA

The Korean carrier identity portals (KT unified portal at accounts.kt.com, and
later SKT/LGU+) gate OTP sending behind an **invisible Google reCAPTCHA**. The
browser must complete `recaptcha/api2/reload` → `clr` to get a token before
`POST accounts.kt.com/api/v2/auth/sms` will succeed.

**Problem:** the upstream SOCKS5 proxy (SOCKS5_PROXY_URL*) cannot tunnel
Google's reCAPTCHA endpoints — Chromium logs `net::ERR_TUNNEL_CONNECTION_FAILED`
for them. The reCAPTCHA token never forms, so KT shows
"인증번호 요청 중 오류가 발생했습니다" and the SMS API is never called. This is
what looked like "phone entry fails" — it was actually the downstream OTP send
failing.

**Fix:** when a proxy is in use, set Playwright `proxy.bypass` so Google /
gstatic / recaptcha.net load **directly** while carrier traffic
(accounts.kt.com) still flows through the Korean proxy. reCAPTCHA tokens are
domain-scoped, not IP-locked, so KT accepts the token even though reCAPTCHA ran
from the (non-Korean) direct IP. Verified: with bypass, the SMS API request
fires and reaches KT's backend.

**Why:** the upstream proxy refuses/cannot establish tunnels to Google's
reCAPTCHA hosts; bypassing them is the only reliable path and keeps the
carrier-facing IP Korean.

**How to apply:** keep the bypass list in `browser-pool.ts` (`PROXY_BYPASS`,
applied in `newContext`). Any new carrier automation that uses the shared
browser pool inherits it automatically.

## Agreement-button root cause (separate confirmed fix)

The OTP timeout reported as "통신사 인증 자동화에 실패했습니다" was actually caused by
**agreement toggles not being accepted**, NOT reCAPTCHA. See `kt-agreement-button.md`
for the full analysis. Short: the portal renders agreements as `<button aria-checked>`,
and a broad text-match click hits the outer wrapper `<div>` (no-op). Fix: click the
actual `<button>` and verify `aria-checked=true` with a retry loop. Confirmed: real
SMS arrived at test number after the fix.

## Related gotchas
- KT does NOT geo-block the OTP send by requester IP — OTP sent fine even from a
  US/Replit IP. The Korean proxy is for legitimacy/consistency, not a hard gate
  on the send step.
- Real KT OTP input placeholder is "6자리 숫자를 입력해주세요" (NOT name
  authNum/certNum/otp). Match on `placeholder*='6자리'`.
- KT surfaces failures in a modal; detect known substrings (오류가 발생,
  차단된 상태, 일치하지 않, 초과, 본인인증이 차단) and surface the real text
  instead of a generic timeout.
- `errorCode 40600 "한국모바일인증 본인인증이 차단된 상태입니다"` = the identity
  was temporarily blocked at the KMC anti-abuse layer from repeated test
  attempts, not a code bug. Stop re-running with the same test identity.
- Carrier-specific fallback pages (kt.ts/skt.ts/lgu.ts) are disabled via
  `ENABLE_CARRIER_FALLBACK=false` in carriers/index.ts so KT errors surface
  instead of silently jumping to the broken LGU+ site. Flip to re-enable later.
