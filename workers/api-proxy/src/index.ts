/**
 * Cloudflare Worker — api.verify.me.kr 프록시
 *
 * api.verify.me.kr/* 요청을 Replit 개발 서버로 포워딩합니다.
 * Host 헤더를 업스트림 도메인으로 교체하여 Replit 프록시가 올바른 서비스로 라우팅하도록 합니다.
 *
 * 환경변수:
 *   UPSTREAM_URL — 포워딩 대상 전체 origin (예: https://<repl-id>.<region>.replit.dev)
 *                  wrangler.toml [vars] 또는 `wrangler secret put UPSTREAM_URL` 로 설정.
 */

export interface Env {
  UPSTREAM_URL: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const upstreamOrigin = (env.UPSTREAM_URL || "").replace(/\/$/, "");

    if (!upstreamOrigin) {
      return new Response(
        JSON.stringify({ error: "UPSTREAM_URL is not configured" }),
        { status: 503, headers: { "Content-Type": "application/json" } },
      );
    }

    const url = new URL(request.url);
    const upstreamHost = new URL(upstreamOrigin).host;

    const targetUrl = `${upstreamOrigin}${url.pathname}${url.search}`;

    const headers = new Headers(request.headers);
    headers.set("Host", upstreamHost);

    const proxyRequest = new Request(targetUrl, {
      method: request.method,
      headers,
      body: request.body,
    });

    try {
      return await fetch(proxyRequest);
    } catch (err) {
      return new Response(
        JSON.stringify({ error: "Backend unreachable", detail: String(err) }),
        { status: 502, headers: { "Content-Type": "application/json" } },
      );
    }
  },
};
