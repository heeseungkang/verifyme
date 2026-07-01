/**
 * Cloudflare Worker — api.verify.me.kr 프록시
 *
 * api.verify.me.kr/* 요청을 Replit 개발 서버로 포워딩합니다.
 * Host 헤더를 업스트림 도메인으로 교체하여 Replit 프록시가 올바른 서비스로 라우팅하도록 합니다.
 *
 * 환경변수:
 *   UPSTREAM_URL — 포워딩 대상 전체 origin (예: https://<repl-id>.<region>.replit.dev)
 *                  wrangler.toml [vars] 또는 `wrangler secret put UPSTREAM_URL` 로 설정.
 *
 * 헬스체크:
 *   GET /healthz — UPSTREAM_URL 설정 여부 및 업스트림 연결 상태 확인.
 *                  UPSTREAM_URL 미설정 시 503, 업스트림 응답 없으면 502.
 */

export interface Env {
  UPSTREAM_URL: string;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const upstreamOrigin = (env.UPSTREAM_URL || "").replace(/\/$/, "");
    const url = new URL(request.url);

    // ── Health-check route ──────────────────────────────────────────────────
    if (url.pathname === "/healthz") {
      if (!upstreamOrigin) {
        return new Response(
          JSON.stringify({
            ok: false,
            error: "UPSTREAM_URL is not configured",
            hint: "Set UPSTREAM_URL in wrangler.toml [vars] or via `wrangler secret put UPSTREAM_URL`",
          }),
          { status: 503, headers: { "Content-Type": "application/json" } },
        );
      }

      // Probe the upstream's own healthz (or root) to verify reachability.
      const probeUrl = `${upstreamOrigin}/healthz`;
      try {
        const probeRes = await fetch(probeUrl, {
          method: "GET",
          headers: { "Host": new URL(upstreamOrigin).host },
          signal: AbortSignal.timeout(5_000),
        });
        return new Response(
          JSON.stringify({
            ok: true,
            upstream: upstreamOrigin,
            upstreamStatus: probeRes.status,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      } catch (err) {
        return new Response(
          JSON.stringify({
            ok: false,
            upstream: upstreamOrigin,
            error: "Upstream unreachable",
            detail: String(err),
          }),
          { status: 502, headers: { "Content-Type": "application/json" } },
        );
      }
    }

    // ── Guard: UPSTREAM_URL must be configured ──────────────────────────────
    if (!upstreamOrigin) {
      return new Response(
        JSON.stringify({
          error: "UPSTREAM_URL is not configured",
          hint: "Set UPSTREAM_URL in wrangler.toml [vars] or via `wrangler secret put UPSTREAM_URL`, then redeploy.",
        }),
        { status: 503, headers: { "Content-Type": "application/json" } },
      );
    }

    // ── Proxy request to upstream ───────────────────────────────────────────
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
