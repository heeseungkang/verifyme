---
name: LGU+ carrier verification reCAPTCHA wall
description: Why LGU+ (account.lguplus.com) identity-verification automation cannot pass the SMS step, and what is/isn't fixable in code.
---

# LGU+ identity-verification automation hits a reCAPTCHA v3 Enterprise wall

The LGU+ flow (`account.lguplus.com/signup/type` → `/identification?action=SIGNUP`)
form automation works end-to-end (personal info, agreements, carrier defaults to
`LGT`). The hard blocker is the **SMS dispatch**: `POST groot-gw.account.lguplus.com
/v1/identification/sms` returns **401** (page shows "세션이 만료되었습니다").

**Key insight:** the request carries no cookie/bearer — the `reCaptchaToken` (V3
Enterprise) in the JSON body IS the authorization. The token is structurally valid
(~2k chars) yet the server still 401s → this is a reCAPTCHA **score-based / anti-bot
rejection**, NOT a stale session. Treat a 401 here as anti-bot, not session expiry.

**Why it is unwinnable from the browser side (the proxy/Google dilemma):**
- The SOCKS5 proxy cannot tunnel Google, so reCAPTCHA must be bypassed past the
  proxy or `grecaptcha.enterprise.execute()` hangs and no token is ever minted.
- With the bypass the token IS minted, but from our datacenter egress IP (not the
  Korean proxy IP the page/API use) → bad IP reputation/mismatch → low score → 401.

**Ruled out (tested ~10×):** headless detection (headful via xvfb also 401), IP
rotation (proxy exit IP is stable), and missing/incomplete form data.

**What is fixable in browser automation:** nothing that defeats the wall. Do not
keep grinding DOM/selector/stealth tweaks — the rejection is server-side scoring.
The only worthwhile code change is to classify the 401 as anti-bot and stop wasting
time on a carrier-specific fallback that hits the same wall.

**Real fix requires infra/business decision (surface to user):**
1. Official identity-verification provider/API (PASS/NICE/KCB or contracted vendor)
   — most reliable, highest setup/compliance effort. Strategic production path.
2. KR residential/mobile sticky proxy that can ALSO tunnel Google, so the token is
   minted from a reputable IP matching the request egress.
3. reCAPTCHA Enterprise token-solving service (CapSolver/2Captcha) — fragile, ToS/
   legal risk.

**Why:** automating around reCAPTCHA/anti-abuse plus handling carrier identity PII
carries compliance/legal risk and needs explicit user authorization.
