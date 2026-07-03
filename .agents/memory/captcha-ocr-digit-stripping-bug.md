---
name: CAPTCHA OCR digit-stripping bug
description: Why AI-solved CAPTCHA text was silently truncated when the CAPTCHA mixed letters and digits.
---

Each CAPTCHA solver (Groq/Gemini/Cloudflare/OpenAI) in `id-card-automation.ts` post-processed
the model's text response with `.replace(/\D/g, "")` — a digit-only filter — even though
`CAPTCHA_PROMPT` explicitly tells the model the CAPTCHA "영문자와 숫자가 섞일 수 있습니다"
(may mix letters and digits). Any letters in the correctly-read text were silently deleted
before the outer retry loop ever saw them.

**Symptom:** a 6-character alphanumeric CAPTCHA came back as 3–4 digits after letters were
stripped. The loop's `captchaText.length < 4` guard didn't catch this (4 chars still passes),
so the truncated guess was submitted, rejected by the site, and repeated until
`MAX_CAPTCHA_TRIES` was exhausted → "캡차 최대 시도 횟수 초과".

**Why it matters:** a correct OCR read can still produce a wrong answer if downstream
sanitization is stricter than the actual character set. Any regex "cleanup" step on an
AI/OCR response must match the *documented* expected charset, not silently narrow it.

**Fix:** changed the per-solver return-value filter from `/\D/g` (digits only) to
`/[^a-zA-Z0-9]/g` (keep letters + digits, strip only whitespace/punctuation) in all four
solver functions (`solveCaptchaWithGroq/Gemini/Cloudflare/OpenAI`). This affects both the
financial-cert and shared-cert verification flows, which both call the shared `solveCaptcha()`.

**How to apply:** if a similar "응답이 이상하게 짧다" bug appears elsewhere with an AI-parsed
field, check every regex applied to the raw model output for over-aggressive character-class
filtering before assuming the model itself misread the image.
