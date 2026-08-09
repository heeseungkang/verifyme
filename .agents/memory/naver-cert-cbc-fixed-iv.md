---
name: Naver cert CBC fixed IV
description: Naver 인증서 API는 AES-256-CBC에 고정 IV를 강제 — 서버가 임의 변경 불가.
---
네이버 간편인증(Profile 방식) 요청 본문(realName/birthday/mobile) 암호화는 AES-256-CBC + 고정 IV `"6C2Syq8tbK3eApue"`(UTF-8 16바이트)를 네이버 대외비 연동 가이드(부록 1)가 강제한다. 키는 SHA256(clientSecret).

**Why:** IV를 랜덤화하면 네이버 서버가 복호화하지 못해 인증이 전면 실패한다. AES-CBC가 SAST(Semgrep)에서 약한 모드로 지적되지만, 전환(GCM 등)은 공급사 스펙 변경 없이는 불가능.
**How to apply:** SAST가 이 코드를 다시 플래그해도 비준수(not-a-bug)·우회(bypass)로 처리. 문서화 + 시크릿(클라이언트 시크릿) 교체 전략으로만 완화. 코드 주석에 스펙 근거를 유지한다.
