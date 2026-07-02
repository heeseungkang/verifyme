---
name: ANYSIGN safedriving.or.kr 공동인증서 자동화 흐름
description: safedriving.or.kr 운전면허 진위확인의 ANYSIGN P12 업로드 DOM 셀렉터 및 타이밍
---

# ANYSIGN 공동인증서 자동화 — safedriving.or.kr

## 핵심 흐름 (확인된 셀렉터)

1. **공동인증서 링크 단일 클릭** → 최대 30초 모달 안정화 대기  
   ANYSIGN SDK 초기화에 ~22초 소요. t=16s에 링크 재클릭 1회.  
   안정 확인: `#xwup_OkButton` AND `#xwup_media_memorystorage` 모두 visible.

2. **`#xwup_media_memorystorage` 클릭** → `input[type='file']` 등장 대기

3. **`setInputFiles(certPath)`** on `input[type='file']`.first()  
   → 서브레이어가 P12 암호 입력 폼으로 변경됨

4. **서브레이어 P12 암호**: `#xwup_inputpasswd_tek_input1` (TEK 가상키보드 방식)  
   반드시 `pressSequentially(pw, { delay: 40 })` 사용 — `fill()`은 TEK 이벤트 우회로 실패.

5. **`#xwup_ok` 클릭** (서브레이어 확인)  
   → 올바른 암호로 클릭 시 모달이 자동으로 닫히고 페이지가 DL 폼으로 리다이렉트됨.

6. **`#xwup_certselect_lite_input1`** (메인 암호 필드) — 이미 visible이면 fill.  
   단, P12 암호가 맞으면 xwup_ok 후 모달이 자동 닫힘 → 이 필드가 보이지 않을 수 있음.

7. **`#xwup_OkButton`** — visible이면 `click({ force: true, timeout: 12000 })`.  
   xwup_ok 후 모달 자동 종료 시 invisible → **throw 하지 말고 건너뜀**.

8. **`#xTsign_sign_ok`** — 전자서명 확인 팝업 (safedriving에서는 발생하지 않음).

## 인증 완료 후

- URL: `selectDrvLicnsCertInfo.do?menuCd=MN-PO-1241` (원래 DL 폼 페이지)
- "로그아웃" 표시 확인 → 인증 완료
- DL 폼 placeholder:
  - 이름: `이름을 입력해주세요`
  - 생년월일: `생년월일을 입력해주세요` (YYMMDD 형식)
  - 운전면허번호: `운전면허번호를 입력해주세요`
  - 암호일련번호: `암호일련번호를 입력해주세요`
  - 캡차: `문자를 입력해주세요`
  - 제출: `button:has-text("다음")` ("다음 >" 실제 텍스트)

## 환경변수

- `CERT_P12_B64`: P12 파일의 Base64 인코딩
- `CERT_PASS`: P12 파일 복호화 암호 (secrets)

## 주의사항

- P12 MAC verify error = CERT_PASS 불일치 (openssl로 검증 가능: `openssl pkcs12 -in cert.p12 -info -passin 'pass:...'`)
- 서비스 점검 모달 "면허증 진위여부조회 서비스 이용이 일시 중단됩니다" → 취소 클릭으로 현재 페이지 유지
- 상단 공지 배너 팝업 → `팝업닫기` 버튼으로 닫기
- ANYSIGN 초기화 전 클릭 시 스피닝 모달 발생 → 30초 대기가 해결책

**Why:** safedriving의 ANYSIGN은 브라우저 extension 없이 순수 JS로 동작하는 memorystorage 모드를 사용. P12 파일을 직접 브라우저 메모리에 로드한 뒤 서명. fill()은 TEK 이벤트 핸들러를 우회하므로 pressSequentially 필수.
