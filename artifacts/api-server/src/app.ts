import express, { type Express, type Request, type Response, type NextFunction } from "express";
import cors from "cors";
import pinoHttp from "pino-http";
import router from "./routes";
import { logger } from "./lib/logger";

// rawBody를 req에 첨부하기 위한 타입 확장
declare global {
  namespace Express {
    interface Request {
      rawBody?: Buffer;
    }
  }
}

const app: Express = express();

// Trust exactly one reverse-proxy hop (the Cloudflare/Replit edge).
// Setting this to `1` (not `true`) ensures req.ip is taken from the rightmost
// entry added by the single trusted proxy, so client-supplied X-Forwarded-For
// values cannot be used to spoof req.ip for the admin IP whitelist check.
app.set("trust proxy", 1);

app.use(
  pinoHttp({
    logger,
    serializers: {
      req(req) {
        return {
          id: req.id,
          method: req.method,
          url: req.url?.split("?")[0],
        };
      },
      res(res) {
        return {
          statusCode: res.statusCode,
        };
      },
    },
  }),
);
app.use(cors());
// express.json()의 verify 콜백으로 원시 바이트를 req.rawBody에 보존
// 웹훅 HMAC 검증에 사용 (JSON.stringify 재직렬화 없이 byte-exact 서명 검증)
app.use(
  express.json({
    verify(req: Request, _res, buf) {
      req.rawBody = buf;
    },
  }),
);
app.use(express.urlencoded({ extended: true }));

app.use("/api", router); // dev: /api/v1/...
app.use("/", router);   // prod: api.verify.me.kr/v1/...

// ── noVNC 뷰어 (인증 없음 — 내부 디버깅 전용) ─────────────────────────────
// GET /api/vnc  또는  GET /vnc
// Xvfb(:99) + x11vnc + WebSocket 프록시(/api/vnc-ws)가 실행 중일 때 접근 가능
const VNC_HTML = `<!DOCTYPE html>
<html lang="ko">
<head>
  <meta charset="utf-8"/>
  <title>VNC — 자동화 브라우저 실시간 보기</title>
  <style>
    *{margin:0;padding:0;box-sizing:border-box;}
    body{background:#111;display:flex;flex-direction:column;height:100vh;font-family:sans-serif;}
    #toolbar{background:#1e1e1e;padding:8px 12px;display:flex;align-items:center;gap:12px;color:#ccc;font-size:13px;flex-shrink:0;}
    #status{color:#4ade80;font-weight:600;}
    #screen{flex:1;overflow:hidden;}
    #screen canvas{width:100%!important;height:100%!important;}
  </style>
</head>
<body>
  <div id="toolbar">
    <span>🖥 VNC 실시간 뷰어</span>
    <span id="status">연결 중...</span>
    <span style="margin-left:auto;color:#666;font-size:11px;">자동화 브라우저 (Xvfb :99)</span>
  </div>
  <div id="screen"></div>
  <script type="module">
    import RFB from 'https://cdn.jsdelivr.net/gh/novnc/noVNC@v1.5.0/core/rfb.js';
    const status = document.getElementById('status');
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = proto + '//' + location.host + (location.pathname.startsWith('/api') ? '' : '/api') + '/vnc-ws';
    try {
      const rfb = new RFB(document.getElementById('screen'), wsUrl);
      rfb.scaleViewport = true;
      rfb.resizeSession = false;
      rfb.addEventListener('connect', () => { status.textContent = '연결됨 ✓'; status.style.color = '#4ade80'; });
      rfb.addEventListener('disconnect', () => { status.textContent = '연결 끊김'; status.style.color = '#f87171'; });
    } catch(e) {
      status.textContent = '오류: ' + e.message;
      status.style.color = '#f87171';
    }
  </script>
</body>
</html>`;

// VNC 뷰어 — 개발 환경에서만 등록 (운영 환경에서는 404)
if (process.env.NODE_ENV !== "production") {
  app.get(["/api/vnc", "/vnc"], (_req, res) => {
    res.setHeader("Content-Type", "text/html; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    res.send(VNC_HTML);
  });
}

// Global error handler — always returns JSON (never HTML)
// Must be registered AFTER all routes (4 arguments = error middleware)
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  logger.error({ err }, "Unhandled error");
  res.status(500).json({ error: err.message ?? "Internal server error" });
});

export default app;
