/**
 * Cloudflare Worker — api.verify.me.kr 프록시
 *
 * api.verify.me.kr/* 요청을 Replit 개발 서버로 포워딩합니다.
 * Host 헤더를 Replit dev 도메인으로 교체하여 Replit 프록시가 올바른 서비스로 라우팅하도록 합니다.
 */

const BACKEND_ORIGIN = "https://5c9d88a8-835c-4741-9a54-2c30636070ad-00-1tkjpm53usob6.sisko.replit.dev";

export default {
  async fetch(request: Request): Promise<Response> {
    const url = new URL(request.url);

    const targetUrl = `${BACKEND_ORIGIN}${url.pathname}${url.search}`;

    const headers = new Headers(request.headers);
    headers.set("Host", "5c9d88a8-835c-4741-9a54-2c30636070ad-00-1tkjpm53usob6.sisko.replit.dev");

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
