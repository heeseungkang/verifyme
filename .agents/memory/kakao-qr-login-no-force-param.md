---
name: Kakao QR login has no official force-default parameter
description: Kakao OAuth authorize endpoint cannot be made to default to QR-code login instead of ID/password form.
---

Kakao's `kauth.kakao.com/oauth/authorize` only documents `client_id, redirect_uri, response_type, scope, prompt, login_hint, service_terms, state, nonce` (developers.kakao.com/docs/latest/ko/kakaologin/rest-api). None of these force QR-code login as the default screen. "QR코드로 로그인" on `accounts.kakao.com/login` is a client-side toggle with no separate/exposed URL — an AI-generated claim that `?tab=qr` works is unverified and should not be relied on.

**Why:** Confirmed via official docs + fetching the real login page HTML; wasted effort trying to find an undocumented bypass.

**How to apply:** When asked to default Kakao login to QR, don't attempt URL params. Instead add an on-screen instructional banner (near the login button and/or during the popup-wait state) telling users to open KakaoTalk → 더보기(•••) → QR코드 스캔, or manually pick "QR코드로 로그인" once the Kakao screen loads.
