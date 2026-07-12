---
name: Kakao QR login — dedicated qr_login page works
description: accounts.kakao.com/qr_login/ is a real separate URL that defaults to QR scan; no URL param needed on the authorize endpoint.
---

`accounts.kakao.com/qr_login/` is a dedicated page that shows a QR code for KakaoTalk scanning, distinct from the regular `/login/` form.

**Pattern:**
```
https://accounts.kakao.com/qr_login/
  ?append_stay_signed_in=false
  &continue=<encoded_kauth_authorize_url>
  &lang=ko
  &showHeader=false
  &stay_signed_in=false
```

The `continue` parameter wraps the full `kauth.kakao.com/oauth/authorize?...` URL (including `through_account=true`). The authorize URL itself does NOT need any special param — the QR behaviour comes from using `qr_login/` as the outer URL.

**Why:** Earlier memory noted "no URL param makes QR default on authorize endpoint" — that was correct but incomplete; the workaround is to skip the `/login/` page entirely and open `/qr_login/` directly with the authorize URL as `continue`.

**How to apply:** When generating Kakao OAuth authUrl, build the standard authorize URL and wrap it in the qr_login outer URL as shown above. Dynamic params like `auth_tran_id` and `ka` that appear in Kakao's own redirects are server-generated and do not need to be supplied manually.
