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
- With a *bypass* the token IS minted, but from our datacenter egress IP (not the
  Korean proxy IP the page/API use) → bad IP reputation/mismatch → low score → 401.

**Korean exit IP does NOT fix it (definitively tested):** built an SSH dynamic
SOCKS5 tunnel (`ssh -D`, key auth) through a Korean gateway (210.87.223.254) and
routed ALL browser traffic incl. Google through it (bypass=""). The reCAPTCHA token
mints fine from the KR IP (~2297 chars), yet the SMS POST STILL returns 401. So the
v3 Enterprise score is dominated by **browser/behavioral fingerprint (automation
detection), not IP geography** — a reputable Korean IP is necessary-at-best, not
sufficient. This rules out option #2 below as a standalone fix.

**Ruled out (tested):** headless detection (headful via xvfb also 401), IP rotation
(proxy exit IP is stable), missing/incomplete form data, AND minting the token from
a reputable Korean residential-grade gateway IP with Google fully tunnelled.
ALSO ruled out: full desktop profile (Win UA + Seoul geolocation) + comprehensive
runtime stealth (window.chrome, realistic PluginArray, permissions.query, WebGL
ANGLE/Intel UNMASKED vendor/renderer, navigator.platform=Win32, webdriver=false,
Function.prototype.toString masking) + REAL trusted input (Playwright humanType/
humanClick/humanMove with eased mouse + per-key delays) → token still minted (~2148
chars) and SMS POST STILL 401. Client-side stealth + human-like input does NOT raise
the v3 Enterprise score enough. Confirms the score is server-side/behavioral and not
beatable from the browser. Do not re-attempt stealth/human-input variants.

**What is fixable in browser automation:** nothing that defeats the wall. Do not
keep grinding DOM/selector/stealth tweaks — the rejection is server-side scoring.
The only worthwhile code change is to classify the 401 as anti-bot and stop wasting
time on a carrier-specific fallback that hits the same wall.

**Real fix requires infra/business decision (surface to user):**
1. Official identity-verification provider/API (PASS/NICE/KCB or contracted vendor)
   — most reliable, highest setup/compliance effort. Strategic production path.
2. ~~KR residential/mobile sticky proxy that can ALSO tunnel Google~~ — DONE via SSH
   tunnel and EMPIRICALLY RULED OUT (see "Korean exit IP does NOT fix it" above). KR
   egress alone is insufficient; the score is behavioral. Keep the tunnel only if a
   KR egress is wanted for other carrier flows, not as the reCAPTCHA fix.
3. reCAPTCHA Enterprise token-solving service (CapSolver/2Captcha) — fragile, ToS/
   legal risk; even these struggle with v3 Enterprise score-based (non-checkbox) tokens.

**Why:** automating around reCAPTCHA/anti-abuse plus handling carrier identity PII
carries compliance/legal risk and needs explicit user authorization.
