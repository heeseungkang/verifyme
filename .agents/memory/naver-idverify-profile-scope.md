---
name: Naver profile fields are per-app, not per-account
description: Why a Naver OAuth token from one registered app can return empty name/mobile/birthday even after successful login — and the two-step chain workaround.
---

Naver's `/v1/nid/me` profile fields (name, mobile, birthyear, birthday) are gated by
**which specific registered app (client_id) issued the token** — not by what the user's
account has, and not shareable across a developer's other apps. A token minted via one
app's `/oauth2.0/authorize` + `/oauth2.0/token` will only ever return the fields that
*that exact app* has enabled under "제공 정보 선택" in the Naver Developers console.

**Why:** Discovered when a dedicated "네이버 인증서/본인인증" app (registered separately
from the main login app to trigger the stronger 인증서 auth screen) returned
`resultcode: "00"` with a valid access token, but `name`/`mobile`/`birthyear`/`birthday`
were all empty — because that app category has no checkboxes for those fields in its
console at all. Confirmed by querying stored session rows: `verified_name_len=0`,
`verified_birthdate_len=0` on every attempt, even with correct real user input.
You cannot fix this by tweaking server code, changing which secret you call `/v1/nid/me`
with, or swapping client_id at the profile-fetch step — the code/token is bound to the
app that issued it.

**How to apply:** If you need both (a) a distinct/stronger Naver app experience (e.g. a
"본인인증" branded flow or 인증서-gated login) and (b) actual profile fields, you must
chain two full OAuth round-trips: step 1 authorizes via the dedicated app (proves
whatever that app's assurance level is, no profile fetch), step 2 immediately
re-authorizes via the login app (`NAVER_CLIENT_ID/SECRET`) whose console has the profile
checkboxes enabled, and only step 2's token calls `/v1/nid/me` for matching. This means
the user sees two consecutive Naver screens, and the login app needs its OWN registered
callback URL for the step-2 redirect (separate from any other callback URLs already
registered on that same app).
