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

// Trust the Replit/Cloudflare reverse proxy so req.ip reflects the real client IP
// from the X-Forwarded-For header (needed for admin IP whitelist enforcement)
app.set("trust proxy", true);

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

// Global error handler — always returns JSON (never HTML)
// Must be registered AFTER all routes (4 arguments = error middleware)
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  logger.error({ err }, "Unhandled error");
  res.status(500).json({ error: err.message ?? "Internal server error" });
});

export default app;
