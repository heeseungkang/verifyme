/**
 * GET /v1/verify/oauth-popup-done (공개)
 *
 * 네이버/카카오 "팝업 로그인" 흐름의 공통 종료 지점.
 * - 팝업으로 열린 경우: window.opener 감지 후 스스로 닫는다 (오프너가 /status 폴링으로 결과를 확인).
 * - 팝업이 아닌 경우(레거시 풀-페이지 리디렉션): ?dest= 로 전달된 경로로 이동한다.
 */

import { Router } from "express";
import { oauthPopupDoneHtml } from "../lib/oauthPopup";

const router = Router();

router.get("/v1/verify/oauth-popup-done", (req, res) => {
  const rawDest = req.query["dest"];
  // "/"로 시작해야 하고, "//"(프로토콜-상대 URL, 오픈 리다이렉트 위험)나 "/\"(브라우저가 종종
  // "//"와 동일하게 취급)로 시작하면 거부한다.
  const dest =
    typeof rawDest === "string" && rawDest.startsWith("/") && !rawDest.startsWith("//") && !rawDest.startsWith("/\\")
      ? rawDest
      : "/dashboard";
  res.type("html").send(oauthPopupDoneHtml(dest));
});

export default router;
