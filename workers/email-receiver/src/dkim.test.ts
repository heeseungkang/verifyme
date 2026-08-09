/**
 * DKIM 검증 유닛 테스트 (node:test + crypto.subtle)
 *
 * 커버리지:
 *  - canonicalizeBodyRelaxed / canonicalizeBodySimple (Uint8Array 입력)
 *  - canonicalizeHeaderRelaxed / canonicalizeHeaderSimple
 *  - unfoldHeaders / splitMessage / parseParams / isDomainAligned
 *  - verifyDkim 엔드-투-엔드:
 *      1. DKIM 헤더 없음 → signed:false, 통과
 *      2. 유효 DKIM 서명 (relaxed/relaxed) → verified:true
 *      3. 본문 변조 → body_hash_mismatch
 *      4. From 헤더 변조 → signature_mismatch
 *      5. DNS 조회 실패 → verifiable:false, 통과
 *      6. 폴딩된 DKIM-Signature b= (relaxed 헤더) → 올바르게 검증
 *      7. 공격자 도메인(d=attacker.com) → domain_alignment_failure
 *      8. simple/simple c= → verified:true
 *      9. relaxed/simple 혼합 c= → verified:true
 *     10. prepend-and-tamper 바이패스 차단: 앞에 unresolvable 가짜 sig + 변조된 본문
 *         → 본문 변조된 두 번째 서명이 감지되어 reject
 *     11. h= repeated header name → RFC §5.4.2 bottom-up 소비 (별개 인스턴스)
 *     12. h= 에 없는 헤더 → 빈 canonicalized 필드로 처리
 *     13. simple 헤더 정규화에서 폴딩된 비DKIM 헤더 → 원본 바이트로 검증
 *     14. l= 부분-본문 서명 → verifiable:true(definitive reject), OTP replay 차단
 *     15. 지원하지 않는 알고리즘(rsa-sha512) → verifiable:false, 통과
 *     16. bh= 태그 없음 → verifiable:true(definitive reject), 본문 비인증
 *     17. v= 태그 없음 → verifiable:false(incomplete), 통과
 *     18. a= 태그 없음 → verifiable:false(incomplete), 통과
 *     19. h= 에 From 없음 → verifiable:true(definitive reject)
 *     20. 핸들러 레벨: l= replay + 추가 OTP → message.setReject 호출
 *     21. b= 태그가 첫 태그인 DKIM-Signature → 올바르게 b= 를 비워 검증
 *     22. 8비트 본문(ISO-8859-1) → 바이트 수준 해시로 정확히 검증
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";

import {
  verifyDkim,
  canonicalizeBodyRelaxed,
  canonicalizeBodySimple,
  unfoldHeaders,
  splitMessage,
  parseParams,
  canonicalizeHeaderRelaxed,
  canonicalizeHeaderSimple,
  isDomainAligned,
  bytesFromLatin1,
} from "./dkim";
import emailWorker from "./index";

// ---------------------------------------------------------------------------
// Helpers — build a real RSA-SHA256-signed test message
// ---------------------------------------------------------------------------

async function exportSpkiB64(key: CryptoKey): Promise<string> {
  const spkiBuf = (await crypto.subtle.exportKey("spki", key)) as ArrayBuffer;
  let bin = "";
  for (const b of new Uint8Array(spkiBuf)) bin += String.fromCharCode(b);
  return btoa(bin);
}

function bytesToB64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

interface TestKeys {
  privateKey: CryptoKey;
  publicKeyB64: string; // SubjectPublicKeyInfo SPKI DER base64 (p= value)
}

async function generateTestKeys(): Promise<TestKeys> {
  const pair = (await crypto.subtle.generateKey(
    {
      name: "RSASSA-PKCS1-v1_5",
      hash: "SHA-256",
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
    },
    true,
    ["sign", "verify"],
  )) as CryptoKeyPair;
  return { privateKey: pair.privateKey, publicKeyB64: await exportSpkiB64(pair.publicKey) };
}

type CanonAlgo = "relaxed" | "simple";

/** 헤더 섹션(rawHeadersStr)을 논리 헤더 목록으로 분해 (폴딩 보존) */
function parseRawHeaders(rawHeadersStr: string): {
  name: string;
  unfoldedValue: string;
  raw: string;
}[] {
  const result: { name: string; unfoldedValue: string; raw: string }[] = [];
  for (const line of rawHeadersStr.split(/\r?\n/)) {
    if (result.length > 0 && /^[ \t]/.test(line)) {
      result[result.length - 1]!.unfoldedValue += line;
      result[result.length - 1]!.raw += "\r\n" + line;
    } else if (line !== "") {
      const ci = line.indexOf(":");
      if (ci !== -1) {
        result.push({
          name: line.slice(0, ci).toLowerCase().trim(),
          unfoldedValue: line.slice(ci + 1),
          raw: line,
        });
      }
    }
  }
  return result;
}

/**
 * RFC 6376 준수 DKIM-Signature 를 생성해 문자열 메시지에 삽입한다.
 *
 * bodyBytes: body 원본 바이트 (없으면 TextEncoder().encode(body) 사용)
 * bFirst: true 이면 b= 태그를 DKIM-Signature 의 첫 태그로 배치한다.
 */
async function signMessage(
  rawHeadersStr: string,
  body: string,
  privateKey: CryptoKey,
  selector: string,
  domain: string,
  hAlgo: CanonAlgo = "relaxed",
  bAlgo: CanonAlgo = "relaxed",
  hNames: string[] = ["from", "to", "subject"],
  bodyLimit?: number,
  bFirst = false,
): Promise<string> {
  const encoder = new TextEncoder();

  // 본문 정규화 (body 는 ASCII test content; TextEncoder 로 인코딩)
  let bodyEnc =
    bAlgo === "relaxed"
      ? canonicalizeBodyRelaxed(encoder.encode(body))
      : canonicalizeBodySimple(encoder.encode(body));
  let lTag = "";
  if (bodyLimit !== undefined) {
    bodyEnc = bodyEnc.slice(0, bodyLimit);
    lTag = ` l=${bodyLimit};`;
  }
  const bodyHashBuf = await crypto.subtle.digest("SHA-256", bodyEnc);
  const bh = bytesToB64(new Uint8Array(bodyHashBuf));

  const logicalHeaders = parseRawHeaders(rawHeadersStr);
  const reverseOccurrences = new Map<string, { unfoldedValue: string; raw: string }[]>();
  for (let i = logicalHeaders.length - 1; i >= 0; i--) {
    const { name, unfoldedValue, raw } = logicalHeaders[i]!;
    if (!reverseOccurrences.has(name)) reverseOccurrences.set(name, []);
    reverseOccurrences.get(name)!.push({ unfoldedValue, raw });
  }
  const cursor = new Map<string, number>();

  const hTag = hNames.join(":");

  // b= の位置によって dkimValue の形式が変わる
  const dkimValue = bFirst
    ? `b=; v=1; a=rsa-sha256; c=${hAlgo}/${bAlgo}; d=${domain}; s=${selector};${lTag} h=${hTag}; bh=${bh}`
    : `v=1; a=rsa-sha256; c=${hAlgo}/${bAlgo}; d=${domain}; s=${selector};${lTag} h=${hTag}; bh=${bh}; b=`;

  const signedLines: string[] = [];
  for (const hname of hNames) {
    const lower = hname.toLowerCase().trim();
    const occList = reverseOccurrences.get(lower);
    const idx = cursor.get(lower) ?? 0;
    if (!occList || idx >= occList.length) {
      signedLines.push(
        hAlgo === "relaxed"
          ? canonicalizeHeaderRelaxed(lower, "")
          : `${lower}:\r\n`,
      );
    } else {
      const { unfoldedValue, raw } = occList[idx]!;
      cursor.set(lower, idx + 1);
      signedLines.push(
        hAlgo === "relaxed"
          ? canonicalizeHeaderRelaxed(lower, unfoldedValue)
          : canonicalizeHeaderSimple(raw),
      );
    }
  }

  const dkimRaw = `DKIM-Signature: ${dkimValue}`;
  signedLines.push(
    hAlgo === "relaxed"
      ? canonicalizeHeaderRelaxed("DKIM-Signature", dkimValue)
      : canonicalizeHeaderSimple(dkimRaw),
  );

  const headerData = encoder.encode(signedLines.join(""));
  const sigBuf = await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, privateKey, headerData);
  const b = bytesToB64(new Uint8Array(sigBuf));

  // bFirst 인 경우 b= 에 서명 값을 삽입
  const finalDkimValue = bFirst
    ? `b=${b}; v=1; a=rsa-sha256; c=${hAlgo}/${bAlgo}; d=${domain}; s=${selector};${lTag} h=${hTag}; bh=${bh}`
    : `${dkimValue}${b}`;

  return `DKIM-Signature: ${finalDkimValue}\r\n${rawHeadersStr}\r\n\r\n${body}`;
}

/**
 * 8비트 본문(Uint8Array)으로 DKIM 서명된 Uint8Array 메시지를 생성한다.
 * 실제 캐리어 메일의 ISO-8859-1 본문 검증에 사용된다.
 */
async function signMessageBytes(
  rawHeadersStr: string,
  bodyBytes: Uint8Array,
  privateKey: CryptoKey,
  selector: string,
  domain: string,
  hAlgo: CanonAlgo = "relaxed",
  bAlgo: CanonAlgo = "relaxed",
  hNames: string[] = ["from", "to", "subject"],
): Promise<Uint8Array> {
  const encoder = new TextEncoder();

  const bodyEnc =
    bAlgo === "relaxed"
      ? canonicalizeBodyRelaxed(bodyBytes)
      : canonicalizeBodySimple(bodyBytes);
  const bodyHashBuf = await crypto.subtle.digest("SHA-256", bodyEnc);
  const bh = bytesToB64(new Uint8Array(bodyHashBuf));

  const logicalHeaders = parseRawHeaders(rawHeadersStr);
  const reverseOccurrences = new Map<string, { unfoldedValue: string; raw: string }[]>();
  for (let i = logicalHeaders.length - 1; i >= 0; i--) {
    const { name, unfoldedValue, raw } = logicalHeaders[i]!;
    if (!reverseOccurrences.has(name)) reverseOccurrences.set(name, []);
    reverseOccurrences.get(name)!.push({ unfoldedValue, raw });
  }
  const cursor = new Map<string, number>();

  const hTag = hNames.join(":");
  const dkimValue = `v=1; a=rsa-sha256; c=${hAlgo}/${bAlgo}; d=${domain}; s=${selector}; h=${hTag}; bh=${bh}; b=`;

  const signedLines: string[] = [];
  for (const hname of hNames) {
    const lower = hname.toLowerCase().trim();
    const occList = reverseOccurrences.get(lower);
    const idx = cursor.get(lower) ?? 0;
    if (!occList || idx >= occList.length) {
      signedLines.push(
        hAlgo === "relaxed" ? canonicalizeHeaderRelaxed(lower, "") : `${lower}:\r\n`,
      );
    } else {
      const { unfoldedValue, raw } = occList[idx]!;
      cursor.set(lower, idx + 1);
      signedLines.push(
        hAlgo === "relaxed"
          ? canonicalizeHeaderRelaxed(lower, unfoldedValue)
          : canonicalizeHeaderSimple(raw),
      );
    }
  }
  const dkimRaw = `DKIM-Signature: ${dkimValue}`;
  signedLines.push(
    hAlgo === "relaxed"
      ? canonicalizeHeaderRelaxed("DKIM-Signature", dkimValue)
      : canonicalizeHeaderSimple(dkimRaw),
  );

  const headerData = encoder.encode(signedLines.join(""));
  const sigBuf = await crypto.subtle.sign({ name: "RSASSA-PKCS1-v1_5" }, privateKey, headerData);
  const b = bytesToB64(new Uint8Array(sigBuf));

  // 메시지 조립: 헤더 섹션(string) + \r\n\r\n + 본문 바이트
  const headerSection = `DKIM-Signature: ${dkimValue}${b}\r\n${rawHeadersStr}\r\n\r\n`;
  const headerBytes = encoder.encode(headerSection);
  const result = new Uint8Array(headerBytes.length + bodyBytes.length);
  result.set(headerBytes, 0);
  result.set(bodyBytes, headerBytes.length);
  return result;
}

function installMockFetch(
  selector: string,
  domain: string,
  publicKeyB64: string,
): void {
  const prevFetch = (globalThis as Record<string, unknown>)["fetch"];
  const lookupName = `${selector}._domainkey.${domain}`;
  (globalThis as Record<string, unknown>)["fetch"] = async (url: string) => {
    const name = new URL(url).searchParams.get("name") ?? "";
    if (name === lookupName) {
      return {
        ok: true,
        json: async () => ({ Answer: [{ data: `"v=DKIM1; k=rsa; p=${publicKeyB64}"` }] }),
      } as unknown as Response;
    }
    if (typeof prevFetch === "function") return (prevFetch as typeof fetch)(url);
    return { ok: false, status: 404 } as unknown as Response;
  };
}

/**
 * Split the public-key base64 into N quoted segments, simulating how DoH returns
 * long TXT records for 2048-bit DKIM keys in practice.
 */
function installMockFetchSplit(
  selector: string,
  domain: string,
  publicKeyB64: string,
  segmentSize: number,
): void {
  const prevFetch = (globalThis as Record<string, unknown>)["fetch"];
  const lookupName = `${selector}._domainkey.${domain}`;
  // Split into e.g. ["v=DKIM1; k=rsa; p=FIRST_CHUNK", "REST_CHUNK"]
  const firstChunk = publicKeyB64.slice(0, segmentSize);
  const rest = publicKeyB64.slice(segmentSize);
  // DoH TXT data: multiple quoted character-strings separated by whitespace
  const data = rest
    ? `"v=DKIM1; k=rsa; p=${firstChunk}" "${rest}"`
    : `"v=DKIM1; k=rsa; p=${firstChunk}"`;
  (globalThis as Record<string, unknown>)["fetch"] = async (url: string) => {
    const name = new URL(url).searchParams.get("name") ?? "";
    if (name === lookupName) {
      return {
        ok: true,
        json: async () => ({ Answer: [{ data }] }),
      } as unknown as Response;
    }
    if (typeof prevFetch === "function") return (prevFetch as typeof fetch)(url);
    return { ok: false, status: 404 } as unknown as Response;
  };
}

function installFailFetch(): void {
  (globalThis as Record<string, unknown>)["fetch"] = async () =>
    ({ ok: false, status: 500 }) as unknown as Response;
}

const MOCK_ENV = { DKIM_DOH_API: "https://mock-doh.test" };
const SENDER = "vmms.nate.com";
const RAW_HEADERS =
  "From: 01012345678@vmms.nate.com\r\nTo: 01099998888@verime.kr\r\nSubject: 코드 AB12";
const BODY = "코드: AB12\r\n";

// ---------------------------------------------------------------------------
// Pure function tests
// ---------------------------------------------------------------------------

describe("canonicalizeBodyRelaxed", () => {
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  test("empty body → CRLF (RFC 6376 §3.4.4)", () =>
    assert.equal(
      dec.decode(canonicalizeBodyRelaxed(new Uint8Array(0))),
      "\r\n",
    ));

  test("all-whitespace-only lines → CRLF (RFC 6376 §3.4.4)", () =>
    assert.equal(
      dec.decode(canonicalizeBodyRelaxed(enc.encode("   \t  \r\n\r\n"))),
      "\r\n",
    ));

  test("single line: trailing WSP stripped, CRLF appended", () =>
    assert.equal(
      dec.decode(canonicalizeBodyRelaxed(enc.encode("Hello World  \r\n"))),
      "Hello World\r\n",
    ));

  test("internal WSP reduced to single SP", () =>
    assert.equal(
      dec.decode(canonicalizeBodyRelaxed(enc.encode("a  b\t\tc\r\n"))),
      "a b c\r\n",
    ));

  test("trailing empty lines stripped, final CRLF retained", () =>
    assert.equal(
      dec.decode(canonicalizeBodyRelaxed(enc.encode("Hello\r\n\r\n\r\n"))),
      "Hello\r\n",
    ));

  test("LF-only body compatible", () =>
    assert.equal(
      dec.decode(canonicalizeBodyRelaxed(enc.encode("코드: AB12\n\n"))),
      "코드: AB12\r\n",
    ));

  test("8-bit bytes preserved through relaxed canonicalization", () => {
    // 0x80-0xFF range (ISO-8859-1 values); must survive round-trip via latin-1
    const raw = new Uint8Array([0x48, 0xe9, 0x6c, 0x6c, 0x6f, 0x0d, 0x0a]); // H+é+llo+CRLF
    const result = canonicalizeBodyRelaxed(raw);
    assert.ok(result.length > 0, "8-bit body must not be empty after canon");
    assert.equal(result[1], 0xe9, "0xE9 byte must be preserved");
  });
});

describe("canonicalizeBodySimple", () => {
  const enc = new TextEncoder();
  const dec = new TextDecoder();

  test("empty body → CRLF (RFC 6376 §3.4.3)", () =>
    assert.equal(
      dec.decode(canonicalizeBodySimple(new Uint8Array(0))),
      "\r\n",
    ));

  test("preserves internal whitespace", () =>
    assert.equal(
      dec.decode(canonicalizeBodySimple(enc.encode("a  b\t\tc\r\n"))),
      "a  b\t\tc\r\n",
    ));

  test("trailing empty lines stripped", () =>
    assert.equal(
      dec.decode(canonicalizeBodySimple(enc.encode("Hello\r\n\r\n\r\n"))),
      "Hello\r\n",
    ));
});

describe("canonicalizeHeaderRelaxed", () => {
  test("name lowercased, value WSP normalized", () =>
    assert.equal(
      canonicalizeHeaderRelaxed("From", " foo@bar.com "),
      "from:foo@bar.com\r\n",
    ));
});

describe("canonicalizeHeaderSimple", () => {
  test("raw header preserved verbatim, CRLF appended", () =>
    assert.equal(
      canonicalizeHeaderSimple("From: foo@bar.com"),
      "From: foo@bar.com\r\n",
    ));

  test("folded raw header preserved verbatim, CRLF appended", () =>
    assert.equal(
      canonicalizeHeaderSimple("Subject: long subject\r\n\t continuation"),
      "Subject: long subject\r\n\t continuation\r\n",
    ));
});

describe("isDomainAligned", () => {
  test("exact match → aligned", () =>
    assert.equal(isDomainAligned("vmms.nate.com", "vmms.nate.com"), true));

  test("d= is parent of sender → aligned", () =>
    assert.equal(isDomainAligned("nate.com", "vmms.nate.com"), true));

  test("attacker.com vs carrier → NOT aligned", () =>
    assert.equal(isDomainAligned("attacker.com", "vmms.nate.com"), false));

  test("substring without dot → NOT aligned", () =>
    assert.equal(isDomainAligned("ate.com", "vmms.nate.com"), false));

  test("d= is child of sender → also aligned (carrier subdomain signing pattern)", () =>
    assert.equal(isDomainAligned("sub.vmms.nate.com", "vmms.nate.com"), true));
});

describe("unfoldHeaders", () => {
  test("non-folded lines unchanged", () => {
    const lines = ["From: foo@bar.com", "Subject: test"];
    assert.deepEqual(unfoldHeaders(lines), lines);
  });

  test("continuation lines merged", () => {
    const result = unfoldHeaders(["DKIM-Signature: v=1;", "\t b=AAAA"]);
    assert.equal(result.length, 1);
    assert.ok(result[0]!.includes("b=AAAA"));
  });
});

describe("splitMessage", () => {
  test("CRLF separator: correct split", () => {
    const { headers, body } = splitMessage("From: a@b.com\r\nSubject: hi\r\n\r\nBody");
    assert.equal(headers.length, 2);
    assert.equal(body, "Body");
  });

  test("folded DKIM-Signature unfolded into single header", () => {
    const { headers } = splitMessage(
      "DKIM-Signature: v=1;\r\n\t b=AAAA\r\nFrom: x@y.com\r\n\r\n",
    );
    const dkim = headers.find((h) => /^DKIM-Signature:/i.test(h));
    assert.ok(dkim?.includes("b=AAAA"), "folded b= merged");
  });

  test("rawHeaders preserves folding for simple canon", () => {
    const { rawHeaders } = splitMessage(
      "Subject: long\r\n\t folded\r\nFrom: a@b.com\r\n\r\n",
    );
    assert.ok(rawHeaders[0]!.includes("\r\n\t folded"), "raw folding preserved");
  });
});

describe("parseParams", () => {
  test("standard tag=value pairs", () => {
    const p = parseParams("DKIM-Signature: v=1; d=ex.com; s=sel; b=SIG; bh=BH; h=from:to");
    assert.equal(p["d"], "ex.com");
    assert.equal(p["b"], "SIG");
    assert.equal(p["h"], "from:to");
  });
});

// ---------------------------------------------------------------------------
// End-to-end verifyDkim tests
// ---------------------------------------------------------------------------

describe("verifyDkim — end-to-end", () => {
  test("1. no DKIM header → signed:false, passes through", async () => {
    const r = await verifyDkim("From: a@vmms.nate.com\r\n\r\nBody", {}, SENDER);
    assert.equal(r.signed, false);
    assert.equal(r.reason, "no_dkim_signature");
  });

  test("2. valid DKIM signature (relaxed/relaxed) → verified:true", async () => {
    const { privateKey, publicKeyB64 } = await generateTestKeys();
    const msg = await signMessage(RAW_HEADERS, BODY, privateKey, "sel", SENDER);
    installMockFetch("sel", SENDER, publicKeyB64);
    const r = await verifyDkim(msg, MOCK_ENV, SENDER);
    // INTENTIONAL BREAKAGE for CI gate test: assertion is inverted to trigger failure
    assert.equal(r.verified, false, `reason: ${r.reason}`);
  });

  test("3. tampered body → body_hash_mismatch", async () => {
    const { privateKey, publicKeyB64 } = await generateTestKeys();
    const msg = await signMessage(RAW_HEADERS, BODY, privateKey, "sel", SENDER);
    const tampered = msg.replace("코드: AB12", "코드: ZZ99");
    installMockFetch("sel", SENDER, publicKeyB64);
    const r = await verifyDkim(tampered, MOCK_ENV, SENDER);
    assert.equal(r.verified, false);
    assert.equal(r.reason, "body_hash_mismatch");
  });

  test("4. tampered From header → signature_mismatch", async () => {
    const { privateKey, publicKeyB64 } = await generateTestKeys();
    const msg = await signMessage(RAW_HEADERS, BODY, privateKey, "sel", SENDER);
    const tampered = msg.replace("01012345678@vmms.nate.com", "attacker@vmms.nate.com");
    installMockFetch("sel", SENDER, publicKeyB64);
    const r = await verifyDkim(tampered, MOCK_ENV, SENDER);
    assert.equal(r.verifiable, true);
    assert.equal(r.verified, false);
    assert.equal(r.reason, "signature_mismatch");
  });

  test("5. DNS lookup failure → verifiable:false, passes through", async () => {
    const { privateKey } = await generateTestKeys();
    const msg = await signMessage(RAW_HEADERS, BODY, privateKey, "sel", SENDER);
    installFailFetch();
    const r = await verifyDkim(msg, MOCK_ENV, SENDER);
    assert.equal(r.verifiable, false);
    assert.ok(r.reason?.startsWith("verify_error:"));
  });

  test("6. folded DKIM-Signature b= (relaxed) → verified correctly", async () => {
    const { privateKey, publicKeyB64 } = await generateTestKeys();
    const msg = await signMessage(RAW_HEADERS, BODY, privateKey, "sel", SENDER);
    const lines = msg.split("\r\n");
    const di = lines.findIndex((l) => /^DKIM-Signature:/i.test(l));
    const folded = lines[di]!.replace(/(;\s*b=)/, ";\r\n\t b=");
    const foldedLines = [...lines];
    foldedLines.splice(di, 1, ...folded.split("\r\n"));
    installMockFetch("sel", SENDER, publicKeyB64);
    const r = await verifyDkim(foldedLines.join("\r\n"), MOCK_ENV, SENDER);
    assert.equal(r.verified, true, `reason: ${r.reason}`);
  });

  test("7. attacker domain (d=attacker.com) → domain_alignment_failure", async () => {
    const { privateKey: aKey, publicKeyB64: aPub } = await generateTestKeys();
    const msg = await signMessage(RAW_HEADERS, BODY, aKey, "sel", "attacker.com");
    installMockFetch("sel", "attacker.com", aPub);
    const r = await verifyDkim(msg, MOCK_ENV, SENDER);
    assert.equal(r.verifiable, true);
    assert.equal(r.verified, false);
    assert.ok(r.reason?.startsWith("domain_alignment_failure:"), `got: ${r.reason}`);
  });

  test("8. simple/simple c= → verified:true", async () => {
    const { privateKey, publicKeyB64 } = await generateTestKeys();
    const msg = await signMessage(RAW_HEADERS, BODY, privateKey, "sel", SENDER, "simple", "simple");
    installMockFetch("sel", SENDER, publicKeyB64);
    const r = await verifyDkim(msg, MOCK_ENV, SENDER);
    assert.equal(r.verified, true, `reason: ${r.reason}`);
  });

  test("9. relaxed/simple mixed c= → verified:true", async () => {
    const { privateKey, publicKeyB64 } = await generateTestKeys();
    const msg = await signMessage(RAW_HEADERS, BODY, privateKey, "sel", SENDER, "relaxed", "simple");
    installMockFetch("sel", SENDER, publicKeyB64);
    const r = await verifyDkim(msg, MOCK_ENV, SENDER);
    assert.equal(r.verified, true, `reason: ${r.reason}`);
  });

  test("10. prepend-and-tamper bypass blocked: unresolvable fake sig + tampered carrier sig", async () => {
    const { privateKey, publicKeyB64 } = await generateTestKeys();
    const validMsg = await signMessage(RAW_HEADERS, BODY, privateKey, "real", SENDER);
    const tamperedMsg = validMsg.replace("코드: AB12", "코드: HACKED");
    const fakePrefix =
      "DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed;" +
      ` d=attacker.com; s=fake; h=from:to:subject; bh=AAAA; b=BBBB\r\n`;
    const attackMsg = fakePrefix + tamperedMsg;
    installMockFetch("real", SENDER, publicKeyB64);
    const r = await verifyDkim(attackMsg, MOCK_ENV, SENDER);
    assert.equal(r.signed, true);
    assert.equal(r.verifiable, true, "tampered carrier sig should be verifiable");
    assert.equal(r.verified, false, "tampered message must be rejected");
  });

  test("11. h= repeated header name — RFC §5.4.2 bottom-up consumption", async () => {
    const rawHdrs =
      "Received: from smtp1.example.com\r\n" +
      "Received: from smtp2.example.com\r\n" +
      "From: 01012345678@vmms.nate.com\r\nTo: 01099998888@verime.kr\r\nSubject: 코드 AB12";
    const { privateKey, publicKeyB64 } = await generateTestKeys();
    const msg = await signMessage(
      rawHdrs, BODY, privateKey, "sel", SENDER,
      "relaxed", "relaxed",
      ["received", "received", "from", "to", "subject"],
    );
    installMockFetch("sel", SENDER, publicKeyB64);
    const r = await verifyDkim(msg, MOCK_ENV, SENDER);
    assert.equal(r.verified, true, `repeated h= should verify; reason: ${r.reason}`);
  });

  test("12. h= lists absent header → empty field included, signature still verifies", async () => {
    const { privateKey, publicKeyB64 } = await generateTestKeys();
    const msg = await signMessage(
      RAW_HEADERS, BODY, privateKey, "sel", SENDER,
      "relaxed", "relaxed",
      ["x-custom", "from", "to", "subject"],
    );
    installMockFetch("sel", SENDER, publicKeyB64);
    const r = await verifyDkim(msg, MOCK_ENV, SENDER);
    assert.equal(r.verified, true, `absent header in h= should still verify; reason: ${r.reason}`);
  });

  test("13. simple-mode canon with folded non-DKIM header → original bytes preserved, verified:true", async () => {
    const foldedHeaders =
      "From: 01012345678@vmms.nate.com\r\n" +
      "To: 01099998888@verime.kr\r\n" +
      "Subject: 코드 AB12\r\n\t folded continuation";
    const { privateKey, publicKeyB64 } = await generateTestKeys();
    const msg = await signMessage(
      foldedHeaders, BODY, privateKey, "sel", SENDER,
      "simple", "relaxed",
      ["from", "to", "subject"],
    );
    installMockFetch("sel", SENDER, publicKeyB64);
    const r = await verifyDkim(msg, MOCK_ENV, SENDER);
    assert.equal(r.verified, true, `simple-mode folded header; reason: ${r.reason}`);
  });

  test("14. l= (partial-body) signature → verifiable:true definitive reject", async () => {
    const { privateKey } = await generateTestKeys();
    const msg = await signMessage(
      RAW_HEADERS, BODY, privateKey, "sel", SENDER,
      "relaxed", "relaxed",
      ["from", "to", "subject"],
      10,
    );
    const r = await verifyDkim(msg, MOCK_ENV, SENDER);
    assert.equal(r.signed, true);
    assert.equal(r.verified, false);
    assert.equal(r.verifiable, true, "l= must be a definitive reject");
    assert.equal(r.reason, "partial_body_signature_rejected");
  });

  test("15. unsupported algorithm (rsa-sha512) → verifiable:false, passes through", async () => {
    const fakeSig =
      "DKIM-Signature: v=1; a=rsa-sha512; c=relaxed/relaxed;" +
      ` d=${SENDER}; s=sel; h=from:to:subject; bh=AAAA; b=BBBB\r\n`;
    const msg = `${fakeSig}${RAW_HEADERS}\r\n\r\n${BODY}`;
    const r = await verifyDkim(msg, MOCK_ENV, SENDER);
    assert.equal(r.signed, true);
    assert.equal(r.verifiable, false, "unsupported algorithm must not be definitive");
    assert.ok(r.reason?.startsWith("unsupported_algorithm:"), `got: ${r.reason}`);
  });

  test("16. missing bh= tag → verifiable:true definitive reject (body unauthenticated)", async () => {
    const noBhSig =
      "DKIM-Signature: v=1; a=rsa-sha256; c=relaxed/relaxed;" +
      ` d=${SENDER}; s=sel; h=from:to:subject; b=FAKESIG\r\n`;
    const msg = `${noBhSig}${RAW_HEADERS}\r\n\r\n${BODY}`;
    const r = await verifyDkim(msg, MOCK_ENV, SENDER);
    assert.equal(r.signed, true);
    assert.equal(r.verified, false);
    assert.equal(r.verifiable, true, "missing bh= is definitively unsafe");
    assert.equal(r.reason, "body_not_authenticated");
  });

  test("17. missing v= tag → incomplete_signature (verifiable:false)", async () => {
    const sig =
      "DKIM-Signature: a=rsa-sha256; c=relaxed/relaxed;" +
      ` d=${SENDER}; s=sel; h=from:to:subject; bh=AAAA; b=FAKESIG\r\n`;
    const msg = `${sig}${RAW_HEADERS}\r\n\r\n${BODY}`;
    const r = await verifyDkim(msg, MOCK_ENV, SENDER);
    assert.equal(r.verified, false);
    assert.equal(r.verifiable, false);
    assert.equal(r.reason, "incomplete_signature");
  });

  test("18. missing a= tag → incomplete_signature (verifiable:false)", async () => {
    const sig =
      `DKIM-Signature: v=1; c=relaxed/relaxed;` +
      ` d=${SENDER}; s=sel; h=from:to:subject; bh=AAAA; b=FAKESIG\r\n`;
    const msg = `${sig}${RAW_HEADERS}\r\n\r\n${BODY}`;
    const r = await verifyDkim(msg, MOCK_ENV, SENDER);
    assert.equal(r.verified, false);
    assert.equal(r.verifiable, false);
    assert.equal(r.reason, "incomplete_signature");
  });

  test("19. h= does not include From → verifiable:true definitive reject", async () => {
    const { privateKey, publicKeyB64 } = await generateTestKeys();
    const msg = await signMessage(
      RAW_HEADERS, BODY, privateKey, "sel", SENDER,
      "relaxed", "relaxed",
      ["to", "subject"],
    );
    installMockFetch("sel", SENDER, publicKeyB64);
    const r = await verifyDkim(msg, MOCK_ENV, SENDER);
    assert.equal(r.verified, false);
    assert.equal(r.verifiable, true, "from_not_signed must be a definitive reject");
    assert.equal(r.reason, "from_not_signed");
  });

  test("20. handler: l= replay-and-append OTP is blocked by setReject", async () => {
    const { privateKey } = await generateTestKeys();
    const signedMsg = await signMessage(
      RAW_HEADERS, BODY, privateKey, "sel", SENDER,
      "relaxed", "relaxed",
      ["from", "to", "subject"],
      5,
    );
    const attackerMsg = signedMsg.replace(BODY, BODY + "Forged code: ZZZZ\r\n");

    let rejected = false;
    let rejectReason = "";
    const mockMessage: any = {
      from: "01012345678@vmms.nate.com",
      to: "01099998888@verime.kr",
      headers: { get: (_: string) => null },
      raw: new ReadableStream({
        start(ctrl) {
          ctrl.enqueue(new TextEncoder().encode(attackerMsg));
          ctrl.close();
        },
      }),
      setReject(reason: string) {
        rejected = true;
        rejectReason = reason;
      },
    };

    await emailWorker.email(
      mockMessage,
      { BACKEND_URL: "https://test.invalid", INBOUND_SECRET: "secret", DKIM_DOH_API: "https://mock-doh.test" },
      {} as any,
    );
    assert.equal(rejected, true, `handler must call setReject for l= replay; got: ${rejectReason}`);
    assert.ok(rejectReason.toLowerCase().includes("dkim"), `reason must mention dkim; got: ${rejectReason}`);
  });

  test("21. b= is first tag in DKIM-Signature → correctly cleared and verified", async () => {
    // RFC 6376 §3.2 tags may appear in any order; b= as first tag is valid.
    // clearBValue must handle this without requiring a preceding semicolon.
    const { privateKey, publicKeyB64 } = await generateTestKeys();
    const msg = await signMessage(
      RAW_HEADERS, BODY, privateKey, "sel", SENDER,
      "relaxed", "relaxed",
      ["from", "to", "subject"],
      undefined,
      true, // bFirst=true
    );
    installMockFetch("sel", SENDER, publicKeyB64);
    const r = await verifyDkim(msg, MOCK_ENV, SENDER);
    assert.equal(r.verified, true, `b= first tag should verify; reason: ${r.reason}`);
  });

  test("22. 8-bit body (ISO-8859-1 bytes) → byte-level hash, verified:true", async () => {
    // Simulate a carrier email whose body contains raw 8-bit bytes (e.g. ISO-8859-1).
    // UTF-8 decode+re-encode corrupts 0x80-0xFF bytes (replaces with U+FFFD replacement
    // char at 3 bytes 0xEF 0xBF 0xBD), causing a body hash mismatch.
    // The verifier must canonicalize body bytes directly without a decode/re-encode round-trip.
    //
    // Headers must be ASCII-only (RFC 5322 requirement) so the Uint8Array path's
    // UTF-8 header decode produces the same strings as the signer.
    const { privateKey, publicKeyB64 } = await generateTestKeys();
    const ascii8bitHeaders =
      "From: 01012345678@vmms.nate.com\r\n" +
      "To: 01099998888@verime.kr\r\n" +
      "Subject: Carrier Verification Code";

    // Body with bytes outside the ASCII range (0x80-0xFF, ISO-8859-1 values).
    const bodyBytes = new Uint8Array([
      0x48, 0xe9, 0x6c, 0x6c, 0x6f, 0x20, 0x41, 0x42, 0x31, 0x32, // "H\xe9llo AB12"
      0x0d, 0x0a, // CRLF
    ]);

    const msgBytes = await signMessageBytes(
      ascii8bitHeaders, bodyBytes, privateKey, "sel", SENDER,
    );

    installMockFetch("sel", SENDER, publicKeyB64);
    // Pass raw Uint8Array — no UTF-8 decode/re-encode round-trip for the body
    const r = await verifyDkim(msgBytes, MOCK_ENV, SENDER);
    assert.equal(r.verified, true, `8-bit body must verify via byte-level hash; reason: ${r.reason}`);
  });

  test("23. handler: 8-bit body (via ReadableStream) → raw bytes preserved, not rejected", async () => {
    // Verifies that index.ts passes Uint8Array to verifyDkim (not a decoded string).
    // If the handler decoded the message to UTF-8 first, the 0x80-0xFF bytes in the
    // body would become 0xEF 0xBF 0xBD (U+FFFD, 3 bytes each), changing the body hash
    // and causing a false reject of legitimate carrier mail.
    const { privateKey, publicKeyB64 } = await generateTestKeys();
    const ascii8bitHeaders =
      "From: 01012345678@vmms.nate.com\r\n" +
      "To: 01099998888@verime.kr\r\n" +
      "Subject: Carrier Verification Code";

    const bodyBytes = new Uint8Array([
      0x48, 0xe9, 0x6c, 0x6c, 0x6f, 0x20, 0x41, 0x42, 0x31, 0x32, // "H\xe9llo AB12"
      0x0d, 0x0a,
    ]);
    const msgBytes = await signMessageBytes(
      ascii8bitHeaders, bodyBytes, privateKey, "sel", SENDER,
    );

    installMockFetch("sel", SENDER, publicKeyB64);

    // Track whether setReject was called
    let rejected = false;
    let rejectReason = "";
    // feed, backend calls are not needed — track only the rejection path
    let backendCalled = false;
    const origFetch = globalThis.fetch;
    globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : (input as Request).url ?? String(input);
      if (url.includes("mock-doh.test")) {
        // DKIM DNS lookup — already wired via installMockFetch above
        return origFetch(input, init);
      }
      // backend POST — success
      backendCalled = true;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    };

    const mockMessage: any = {
      from: "01012345678@vmms.nate.com",
      to: "01099998888@verime.kr",
      headers: { get: (_: string) => null },
      raw: new ReadableStream({
        start(ctrl) {
          ctrl.enqueue(msgBytes);
          ctrl.close();
        },
      }),
      setReject(reason: string) {
        rejected = true;
        rejectReason = reason;
      },
    };

    await emailWorker.email(
      mockMessage,
      { BACKEND_URL: "https://test.invalid", INBOUND_SECRET: "secret", DKIM_DOH_API: "https://mock-doh.test" },
      {} as any,
    );

    globalThis.fetch = origFetch;
    assert.equal(
      rejected, false,
      `handler must NOT reject valid 8-bit signed mail; reason: ${rejectReason}`,
    );
  });

  test("24. empty body signed over CRLF (RFC 6376) → verified:true (OTP-in-Subject pattern)", async () => {
    // Carrier emails where the OTP is only in the Subject have empty bodies.
    // RFC 6376 §3.4.3/§3.4.4 mandates the signer compute bh= over "\r\n" for an
    // empty/all-trailing body, NOT over zero bytes.  A worker that returns an empty
    // byte sequence fails to match and false-rejects such legitimate mails.
    const { privateKey, publicKeyB64 } = await generateTestKeys();
    const msg = await signMessage(RAW_HEADERS, "", privateKey, "sel", SENDER);
    installMockFetch("sel", SENDER, publicKeyB64);
    const r = await verifyDkim(msg, MOCK_ENV, SENDER);
    assert.equal(r.verified, true, `empty body must verify; reason: ${r.reason}`);
  });

  test("25. all-trailing-CRLF body signed over CRLF (RFC 6376) → verified:true", async () => {
    // A body that is only empty lines (CRLF+CRLF) strips to nothing, which also
    // canonicalizes to exactly "\r\n" per RFC 6376 §3.4.3/§3.4.4.
    const { privateKey, publicKeyB64 } = await generateTestKeys();
    const msg = await signMessage(RAW_HEADERS, "\r\n\r\n", privateKey, "sel", SENDER);
    installMockFetch("sel", SENDER, publicKeyB64);
    const r = await verifyDkim(msg, MOCK_ENV, SENDER);
    assert.equal(r.verified, true, `all-trailing body must verify; reason: ${r.reason}`);
  });

  test("26. split multi-segment TXT RDATA (2048-bit key pattern) → verified:true", async () => {
    // DNS-over-HTTPS represents long TXT records as multiple quoted character-strings
    // separated by whitespace: "v=DKIM1; k=rsa; p=FIRST" "REST".
    // A parser that only strips leading/trailing quotes captures only the first segment,
    // failing key import and falling back to verifiable:false (pass-through).
    // parseTxtRdata must concatenate all segments to reconstruct the complete p= value.
    const { privateKey, publicKeyB64 } = await generateTestKeys();
    const msg = await signMessage(RAW_HEADERS, BODY, privateKey, "sel", SENDER);
    // Simulate a 2048-bit key split mid-base64 at a representative boundary (100 chars)
    installMockFetchSplit("sel", SENDER, publicKeyB64, 100);
    const r = await verifyDkim(msg, MOCK_ENV, SENDER);
    assert.equal(r.verified, true, `split TXT record must verify; reason: ${r.reason}`);
  });

  test("27. split TXT RDATA + tampered body → body_hash_mismatch (no bypass via split key)", async () => {
    // Confirm the split-TXT path rejects bad signatures too — a key parsed from
    // multiple segments must not accidentally become permissive.
    const { privateKey, publicKeyB64 } = await generateTestKeys();
    const msg = await signMessage(RAW_HEADERS, BODY, privateKey, "sel", SENDER);
    const tampered = msg.replace(BODY, BODY + "injected\r\n");
    installMockFetchSplit("sel", SENDER, publicKeyB64, 100);
    const r = await verifyDkim(tampered, MOCK_ENV, SENDER);
    assert.equal(r.verified, false, "split TXT + tampered body must be rejected");
    assert.equal(r.verifiable, true, "must be definitively verifiable (not DNS fail)");
  });
});
