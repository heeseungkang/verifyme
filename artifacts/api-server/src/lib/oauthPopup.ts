/**
 * 네이버/카카오 로그인 인증을 "팝업 창"으로 진행할 때 공통으로 쓰는 유틸.
 *
 * - 팝업 로그인 흐름은 오프너(메인 창)가 /status/:sessionId 를 폴링해서 결과를 감지하므로,
 *   팝업 자체는 어떤 페이지에 도달하든 그냥 스스로 닫히기만 하면 된다. 이 파일이 그 "닫기 전용"
 *   HTML 페이지를 만들어준다.
 * - 팝업이 아닌(레거시 풀-페이지 리디렉션) 흐름에서 이 페이지에 도달하면 window.opener가 없으므로,
 *   전달받은 dest 경로로 그대로 이동시켜 기존 동작을 그대로 유지한다.
 */

/** "새로 로그인함"으로 간주하는 경과시간 임계값(ms).
 *  네이버는 무상호작용 세션 체크(prompt=none)를 지원하지 않아 완벽한 판별이 불가능하므로,
 *  세션 생성 시각(createdAt) 대비 콜백 도달 시각의 경과시간으로 추정하는 휴리스틱을 쓴다.
 *  로그인 화면 없이 SSO로 통과하면 수 초 내에 콜백이 오지만, 아이디/비번 입력 및 카카오
 *  동의 화면(최초 1회) 등은 통상 10초 이상 걸리므로 임계값을 넉넉하게 잡아 "이미 로그인된 세션을
 *  실수로 로그아웃시키는" 사고를 방지한다(로그아웃을 놓치는 것은 무해하지만, 반대는 요구사항 위반).
 */
export const POPUP_FRESH_LOGIN_THRESHOLD_MS = 10_000;

/** 팝업 종료 페이지(오프너 인지형)의 절대/상대 경로를 만든다. */
export function popupDonePath(apiBase: string, dest: string): string {
  return `${apiBase}/v1/verify/oauth-popup-done?dest=${encodeURIComponent(dest)}`;
}

/**
 * 팝업 종료 안내 HTML.
 * - window.opener 가 있으면(=팝업으로 열린 경우) 즉시 스스로 닫는다.
 * - window.opener 가 없으면(=레거시 풀-페이지 리디렉션) dest 경로로 이동한다.
 */
export function oauthPopupDoneHtml(dest: string): string {
  // JSON.stringify는 "</script>"를 이스케이프하지 않으므로, dest에 그 문자열이 들어있으면
  // <script> 블록이 조기 종료되어 임의 스크립트가 실행될 수 있다(반사형 XSS). '<'를 유니코드
  // 이스케이프로 치환해 HTML 파서가 태그로 해석하지 못하게 막는다.
  const safeDest = JSON.stringify(dest).replace(/</g, "\\u003c");
  return `<!doctype html>
<html lang="ko">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>인증 처리</title>
</head>
<body style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;text-align:center;padding-top:96px;color:#333;background:#fff">
  <p style="font-size:15px;font-weight:600">인증 처리가 완료되었습니다.</p>
  <p id="vm-msg" style="font-size:13px;color:#888">이 창은 자동으로 닫힙니다…</p>
  <button
    id="vm-close-btn"
    type="button"
    style="display:none;margin-top:12px;padding:8px 20px;border-radius:8px;border:1px solid #ccc;background:#fafafa;font-size:13px;cursor:pointer"
    onclick="window.close()"
  >창 닫기</button>
  <script>
    (function () {
      if (window.opener) {
        try { window.close(); } catch (e) {}
        setTimeout(function () {
          var msg = document.getElementById('vm-msg');
          var btn = document.getElementById('vm-close-btn');
          if (msg) msg.textContent = '창을 닫아주세요.';
          if (btn) btn.style.display = 'inline-block';
        }, 800);
      } else {
        location.replace(${safeDest});
      }
    })();
  </script>
</body>
</html>`;
}
