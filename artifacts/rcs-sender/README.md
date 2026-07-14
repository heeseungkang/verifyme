# RCS 발송기 — Android APK

삼성 메시지 앱(채팅+)을 AccessibilityService로 자동화해 RCS/SMS를 발송하는 Android 앱입니다.  
서버(api-server)의 발송 큐(`sms_send_jobs`)에서 작업을 가져와 처리합니다.

## 동작 원리

```
서버 sms_send_jobs 테이블
        ↓  (WebSocket push 또는 HTTP poll)
RcsPollingService (포그라운드 서비스)
        ↓  (Intent.ACTION_SENDTO)
삼성 메시지 앱 작성 화면
        ↓  (AccessibilityService → 전송 버튼 클릭)
RcsSendAccessibilityService
        ↓  (결과 보고)
서버 POST /v1/sms/jobs/:id/result
```

## 빌드 방법

1. Android Studio (Hedgehog 이상) 에서 이 폴더 열기
2. `Run → Build APK` 또는
   ```
   ./gradlew assembleRelease
   ```
3. 출력: `app/build/outputs/apk/release/app-release.apk`

## 초기 설정 (앱 설치 후)

1. **설정** 메뉴 → 서버 URL, Device ID, Secret 입력  
   (관리자 콘솔 `/sms-receiver` 페이지에서 기기 등록 후 발급)
2. **접근성 서비스 설정** → `RCS 자동발송` 활성화
3. **배터리 최적화 제외** 설정 (서비스 유지 필수)
4. **서비스 시작** 버튼
5. 삼성 메시지 앱을 **기본 메시지 앱**으로 설정

## 서버 인증 방식

- HTTP Poll: `X-Device-Id` + `X-Signature: sha256=<HMAC-SHA256>` 헤더
- WebSocket: 연결 후 `{"type":"auth","device_id":"…","secret":"…"}` 메시지

## API 엔드포인트

| 메서드 | 경로 | 설명 |
|---|---|---|
| POST | `/api/v1/sms/jobs/poll` | pending job 1건 가져가기 (claim 3분) |
| POST | `/api/v1/sms/jobs/:id/result` | 발송 결과 보고 |
| WS | `/api/ws/sms-device` | WebSocket 실시간 push 수신 |

## 발송 상태 흐름

```
queued → pushed → claimed → sending → submitted → confirmed → sent
                                                 ↘ failed
                                    ↘ retry (retryCount < maxRetries → queued)
```

## 주요 파일

| 파일 | 역할 |
|---|---|
| `service/RcsPollingService.kt` | 포그라운드 서비스, HTTP poll + WebSocket |
| `service/RcsSendAccessibilityService.kt` | 삼성 메시지 앱 UI 자동화 |
| `network/ApiClient.kt` | REST API 클라이언트 |
| `network/SmsWebSocketClient.kt` | WebSocket (job push 수신) |
| `util/DeviceAuth.kt` | HMAC-SHA256 서명, SharedPreferences |
| `data/AppDatabase.kt` | Room 로컬 DB (발송 이력) |
| `MainActivity.kt` | 상태 표시 + 서비스 토글 |
| `SettingsActivity.kt` | 서버 URL / Device ID / Secret 설정 |
| `HistoryActivity.kt` | 발송 이력 목록 |

## 주의사항

- AccessibilityService가 삼성 메시지 앱의 UI를 제어하므로, 앱 업데이트 시 View ID가 바뀔 수 있습니다.  
  `RcsSendAccessibilityService.kt`의 `findSendButton()`과 `findMessageInput()` 셀렉터를 점검하세요.
- 발송 단말은 전용 업무용 기기 권장 (화면이 켜진 상태로 메시지 앱이 전면에 나타납니다).
- Android 12(API 31) 이상 권장. minSdk = 28.
