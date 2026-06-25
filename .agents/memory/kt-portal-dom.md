---
name: KT 통합 포털 실제 DOM 구조
description: accounts.kt.com/identify/personal 의 실제 input name/id — 진단 라우트로 확인
---

## 확인 날짜
2026-06-25

## 실제 필드 구조 (DOM 직접 확인)

| 필드 | name | id | type | placeholder | maxlength | 비고 |
|---|---|---|---|---|---|---|
| 이름 | `name` | `name` | text | 이름 입력 | 40 | |
| 주민등록번호 | `rrn` | `rrn` | text | 생년월일 － 1자리 ●●●●●● | 10 | 통합 1필드, class=text-transparent |
| 통신사 select | (없음) | (없음) | select-one | — | — | class="hidden", hidden native select |
| 전화번호 | `phoneNumber` | `phoneNumber` | tel | 숫자만 입력 | 13 | |
| reCAPTCHA | g-recaptcha-response | g-recaptcha-response-100000 | textarea | — | — | invisible reCAPTCHA (무시 가능) |

## 통신사 select option 값

| 텍스트 | value |
|---|---|
| KT | KTF |
| SKT | SKT |
| LG U+ | LGT |
| KT 알뜰폰 | KTM |
| SKT 알뜰폰 | SKM |
| LG U+ 알뜰폰 | LGM |

## 주민번호 입력 형식
- 필드: `input[name='rrn']`, maxlength=10, class=text-transparent (오버레이 마스킹)
- 입력값: `"YYMMDD-G"` 예: `"760201-1"` (8자)
- 이전 방식(jumin1/jumin2 두 필드)은 완전히 사라짐

## LGU+ 포털 상황
- `lguplus.com/membership/id-cert` → 에러 페이지 (Korean IP에서도 동일)
- `lguplus.com/mypage/certification` → account.lguplus.com/login 리다이렉트 (로그인 필요)
- 결론: LGU+ 자체 포털 없음; KT 통합 포털 dropdown(LGM/LGT)이 유일한 경로

**Why:** 셀렉터 수정 시 항상 이 DOM 정보를 먼저 확인할 것.
