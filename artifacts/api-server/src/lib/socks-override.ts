/**
 * SocksClient 목적지 IP 오버라이드
 *
 * proxy-chain의 chain_socks.js는 SocksClient.createConnection()에
 * hostname 문자열을 그대로 전달한다 (SOCKS5 address type 0x03 = domain name).
 * SOCKS5 서버는 받은 hostname을 자신의 DNS로 해석하므로,
 * 서버 hosts에 없는 서브도메인은 Cloudflare IP로 해석된다.
 *
 * 이 모듈은 SocksClient.createConnection()을 패치해 특정 hostname을
 * 직접 IP로 교체한다 (SOCKS5 address type 0x01 = IPv4).
 * 그 결과 SOCKS5 서버는 Cloudflare를 거치지 않고 실서버 IP에 직접 연결한다.
 *
 * groot-gw.account.lguplus.com → 23.77.197.22 (LGU+ 실서버, Cloudflare 없음)
 *
 * 반드시 src/index.ts 최상단에서 import해야 proxy-chain보다 먼저 패치된다.
 */

import { SocksClient, type SocksClientOptions } from "socks";
import { logger } from "./logger";

const DIRECT_IP_MAP: Record<string, string> = {
  "groot-gw.account.lguplus.com": "23.77.197.22",
  "groot-client-production.account.lguplus.com": "23.77.197.22",
};

const origCreateConnection = SocksClient.createConnection.bind(SocksClient);

// eslint-disable-next-line @typescript-eslint/no-explicit-any
(SocksClient as any).createConnection = function (
  options: SocksClientOptions,
  callback?: Parameters<typeof SocksClient.createConnection>[1],
) {
  const host = options?.destination?.host;
  const override = host ? DIRECT_IP_MAP[host] : undefined;
  if (override) {
    logger.info(
      { originalHost: host, overrideIp: override },
      "[socks-override] hostname → IP override (Cloudflare bypass)",
    );
    options = {
      ...options,
      destination: { ...options.destination, host: override },
    };
  }
  if (callback) {
    return origCreateConnection(options, callback);
  }
  return origCreateConnection(options);
};

logger.info(
  { overrides: Object.keys(DIRECT_IP_MAP) },
  "[socks-override] SocksClient.createConnection 패치 완료",
);
