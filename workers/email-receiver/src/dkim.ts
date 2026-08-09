/**
 * DKIM 검증 헬퍼 (RFC 6376 부분 구현).
 *
 * 목적: 통신사 발신 이메일이 스푸핑(From 헤더 위조)되지 않았는지 확인하기 위해
 * DKIM 서명이 존재하면 그 서명을 검증한다.
 *
 * 정책(회귀 최소화 + 방어 강화):
 *  - DKIM-Signature 헤더가 있고 검증에 실패 → 위조/변조로 간주해 reject.
 *  - DKIM-Signature가 없거나 검증 가능한 키가 없는 발신은, 운영 호환성을 위해
 *    "검증 불가"로 기록만 하고 통과시킨다 (기존 동작 보존).
 * 이 접근은 서명이 들어온 가짜 메일(공격자가 서명을 붙여온 경우)과 본문/헤더가
 * 강탈된 실제 메일을 차단하면서, DKIM 서명을 하지 않는 정상 통신사 게이트웨이의
 * 인증 흐름을 깨뜨리지 않는다.
 */

export interface DkimResult {
  /** 메시지가 유효한 DKIM 서명을 갖고 있는지 */
  signed: boolean;
  /** 서명이 검증됐는지 (signed && verified) */
  verified: boolean;
  /** 서명을 "확정적으로" 검증할 수 있었는지 (키 조회·알고리즘 모두 가능했는가) */
  verifiable: boolean;
  /** 검증 실패 또는 검증 못 한 사유 */
  reason?: string;
}

interface DkimSignature {
  d: string;         // 도메인
  s: string;         // 셀렉터
  b: string;         // 헤더 서명 (b64)
  bh?: string;       // 본문 해시 (b64)
  h?: string[];      // 서명 대상 헤더
  a?: string;        // 알고리즘
  v?: string;        // 버전
}

/** RFC 2047 인코딩 해제 없이 헤더/본문을 CRLF 로 정규화한 문자열로 변환. */
function splitMessage(raw: string): { headers: string[]; body: string } {
  // 첫 빈 줄(CRLFCRLF) 기준으로 헤더/본문 분리. 일부 게이트웨이는 LF만 쓸 수 있어 호환 처리.
  const crlfIdx = raw.indexOf("\r\n\r\n");
  const lfIdx = raw.indexOf("\n\n");
  let headerStr: string;
  let bodyStr: string;
  if (crlfIdx !== -1 && (lfIdx === -1 || crlfIdx <= lfIdx)) {
    headerStr = raw.slice(0, crlfIdx);
    bodyStr = raw.slice(crlfIdx + 4);
  } else if (lfIdx !== -1) {
    headerStr = raw.slice(0, lfIdx);
    bodyStr = raw.slice(lfIdx + 2);
  } else {
    headerStr = raw;
    bodyStr = "";
  }
  const headers = headerStr.split(/\r?\n/);
  return { headers, body: bodyStr };
}

function parseParams(s: string): Record<string, string> {
  const out: Record<string, string> = {};
  // 반드시 ; 뒤 태그=값 (값에 ; 이 포함될 수 있는 base64는 따로 처리하지 않음 — b= 태그는 끝에 위치)
  const m = s.match(/DKIM-Signature:\s*(.*)/i);
  const tagStr = m ? m[1]!.trim() : s.trim();
  const tokens = tagStr.split(";");
  for (const tok of tokens) {
    const eq = tok.indexOf("=");
    if (eq === -1) continue;
    const key = tok.slice(0, eq).trim().toLowerCase();
    const val = tok.slice(eq + 1).trim();
    if (key) out[key] = val.replace(/\s+$/, "");
  }
  return out;
}

/** relaxed 헤더 정규화 (RFC 6376 3.4.2): 이름 소문자, 값 양끝/연속 공백 축소. */
function canonicalizeHeaderRelaxed(name: string, value: string): string {
  return `${name.toLowerCase().trim()}:${value.replace(/[\t ]+/g, " ").trim()}\r\n`;
}

/** simple 헤더 정규화 (RFC 6376 3.4.1). */
function canonicalizeHeaderSimple(name: string, value: string): string {
  return `${name.trim()}:${value}\r\n`;
}

/** relaxed 본문 정규화 (RFC 6376 3.4.4). */
function canonicalizeBodyRelaxed(body: string): Uint8Array {
  let b = body.replace(/\r\n/g, "\n").replace(/[ \t]+/g, " ");
  while (b.endsWith("\n")) b = b.slice(0, -1);
  return new TextEncoder().encode(b);
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/**
 * DNS로 선택기 키(s._domainkey.d)의 TXT 레코드를 조회한다.
 * Cloudflare Email Worker에서는 Cloudflare DoH JSON API + fetch 로 조회한다.
 */
async function fetchDkimKey(s: string, d: string, env: any): Promise<string> {
  const lookupName = `${s}._domainkey.${d}`;
  // WORKER 비밀(임시 서명)이 아니므로 mach 없이 보통 DoH 사용
  const api = (env as { DKIM_DOH_API?: string }).DKIM_DOH_API
    || "https://cloudflare-dns.com/dns-query";
  const resp = await fetch(`${api}?name=${encodeURIComponent(lookupName)}&type=TXT`, {
    headers: { Accept: "application/dns-json" },
  });
  if (!resp.ok) throw new Error(`DKIM DNS lookup failed: ${resp.status}`);
  const data: any = await resp.json();
  const answer = data?.Answer ?? [];
  for (const rec of answer) {
    const txt = rec?.data ?? "";
    if (typeof txt !== "string") continue;
    const cleaned = txt
      .replace(/^"/, "")
      .replace(/"(["'])?$/, "")
      .replace(/""/g, '"');
    if (/^v=DKIM1/i.test(cleaned)) return cleaned;
  }
  throw new Error("DKIM key not found");
}

/** DKIM 공개키 TXT(예: v=DKIM1; k=rsa; p=...) 에서 p= 값 추출. */
function extractPublicKey(txt: string): string {
  const m = txt.match(/p=([A-Za-z0-9+/=]+)/);
  if (!m) throw new Error("no p= in DKIM key");
  return m[1]!;
}

/** RSA 키(n,e)를 SubjectPublicKeyInfo(SPKI) DER로 조립해 importKey. */
async function importRsaKey(pemP: string): Promise<CryptoKey> {
  const der = b64ToBytes(pemP);
  // der 는 RSAPublicKey (SEQUENCE { n, e }). SPKI로 감싸서 importKey("spki") 가능하게 조립
  // RSAPublicKey 주어졌을 때 SPKI: SEQUENCE { SEQUENCE{OID rsaEncryption, NULL}, BIT STRING der }
  function derLength(len: number): number[] {
    if (len < 0x80) return [len];
    if (len < 0x100) return [0x81, len];
    const out = [0x82, (len >> 8) & 0xff, len & 0xff];
    return out;
  }
  function seq(inner: Uint8Array): Uint8Array {
    const hdr = new Uint8Array([0x30, ...derLength(inner.length)]);
    const out = new Uint8Array(hdr.length + inner.length);
    out.set(hdr, 0); out.set(inner, hdr.length);
    return out;
  }
  function bitString(inner: Uint8Array): Uint8Array {
    const body = new Uint8Array([0x00, ...inner]);
    const hdr = new Uint8Array([0x03, ...derLength(body.length)]);
    const out = new Uint8Array(hdr.length + body.length);
    out.set(hdr, 0); out.set(body, hdr.length);
    return out;
  }
  // rsaEncryption OID
  const oid = new Uint8Array([0x30, 0x0d, 0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01, 0x05, 0x00]);
  const alg = seq(oid);
  const spkiInner = new Uint8Array(alg.length + bitString(der as Uint8Array).length);
  spkiInner.set(alg, 0); spkiInner.set(bitString(der as Uint8Array), alg.length);
  const spki = seq(spkiInner);
  return crypto.subtle.importKey("spki", spki as BufferSource, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
}

/**
 * 원문 이메일의 DKIM 서명을 검증한다.
 *  - 헤더가 없으면 { signed:false }
 *  - 서명이 있고 검증되면 { signed:true, verified:true }
 *  - 서명이 있으나 검증 실패/키 없음/알고리즘 미지원이면 { signed:true, verified:false, reason }
 */
export async function verifyDkim(raw: string, env: any): Promise<DkimResult> {
  const { headers, body } = splitMessage(raw);
  const sigHeaders = headers.filter((ln) => /^DKIM-Signature:/i.test(ln));

  if (sigHeaders.length === 0) {
    return { signed: false, verified: false, verifiable: false, reason: "no_dkim_signature" };
  }

  // 첫 DKIM-Signature 사용 (일반적으로 서명 1개)
  const params = parseParams(sigHeaders[0]!);
  if (!params.d || !params.s || !params.b) {
    return { signed: true, verified: false, verifiable: false, reason: "incomplete_signature" };
  }

  try {
    const algo = (params.a ?? "rsa-sha256").toLowerCase();
    const hashAlgo = algo.endsWith("sha1") ? "SHA-1" : "SHA-256";
    if (!algo.startsWith("rsa")) {
      return { signed: true, verified: false, verifiable: false, reason: `unsupported_algorithm:${algo}` };
    }

    // 서명 대상 헤더 목록 (기본 From; + h= 목록)
    const signedHeaders = params.h && params.h.length
      ? params.h.filter((n) => n.trim())
      : ["from"];

    // b= 태그를 제거한 원본 DKIM-Signature 헤더 라인을 relaxed 정규화
    const dkimLine = params.v ? "DKIM-Signature:" : "DKIM-Signature:";
    // 원본에서 b= 값 제거 후 재조립
    const originalLine = sigHeaders[0]!;
    const originalNoB = originalLine.replace(/;\s*b=[^;]*/i, ";");
    const canonicalHeader = dkimLine === "DKIM-Signature:"
      ? canonicalizeHeaderRelaxed("DKIM-Signature", originalNoB.replace(/^DKIM-Signature:\s*/i, ""))
      : canonicalizeHeaderRelaxed("DKIM-Signature", originalNoB.replace(/^DKIM-Signature:\s*/i, ""));

    // 검증용 메시지 = 서명 대상 헤더들을 (자체 포함) 순서대로 정규화 + DKIM-Signature + 본문해시
    const signedHeaderLines: string[] = [];
    // (relaxed) 대상 헤더 각각을 원본 headers 에서 마지막 occurrence 기준으로 찾는다
    for (const hname of signedHeaders) {
      const lower = hname.toLowerCase();
      // 마지막 occurrence (거꾸로 탐색)
      for (let i = headers.length - 1; i >= 0; i--) {
        if (headers[i]!.toLowerCase().startsWith(`${lower}:`)) {
          signedHeaderLines.push(canonicalizeHeaderRelaxed(lower, headers[i]!.slice(hname.length + 1)));
          break;
        }
      }
    }
    signedHeaderLines.push(canonicalHeader);
    const headerDataStr = signedHeaderLines.join("");

    // 본문 해시
    let bodyHashBytes: Uint8Array;
    if (params.bh) {
      const bodyEnc = canonicalizeBodyRelaxed(body);
      const bodyHash = await crypto.subtle.digest(hashAlgo, bodyEnc);
      bodyHashBytes = new Uint8Array(bodyHash);
    } else {
      // cf (simple) 본문 해시 지원 — 기본은 relaxed로 통일해 두되, bh 없으면 빈 본문 취급
      bodyHashBytes = new Uint8Array(await crypto.subtle.digest(hashAlgo, new Uint8Array()));
    }

    if (params.bh && mismatchB64(params.bh!, bodyHashBytes)) {
      return { signed: true, verified: false, verifiable: true, reason: "body_hash_mismatch" };
    }

    // 최종 데이터 = 정규화 헤더 + 본문 해시 (relaxed: bh=로 이미 본문 커버)
    const encoder = new TextEncoder();
    const hashedBytes = encoder.encode(headerDataStr);

    const sig = b64ToBytes(params.b);
    const keyTxt = await fetchDkimKey(params.s, params.d, env);
    const pemP = extractPublicKey(keyTxt);
    const key = await importRsaKey(pemP);

    const valid = await crypto.subtle.verify(
      { name: "RSASSA-PKCS1-v1_5", hash: hashAlgo as HashAlgorithmIdentifier },
      key,
      sig as BufferSource,
      hashedBytes as BufferSource,
    );
    return { signed: true, verified: valid, verifiable: true, reason: valid ? undefined : "signature_mismatch" };
  } catch (err) {
    // 키 조회/알고리즘 등으로 검증 자체를 못 한 경우 — 확정 판정 불가로 처리
    // (정상 통신사 게이트웨이를 차단하지 않도록 거부가 아니라 "검증불가"로 분류)
    return { signed: true, verified: false, verifiable: false, reason: `verify_error:${String(err)}` };
  }
}

function mismatchB64(b64: string, bytes: Uint8Array): boolean {
  const actual = btoa(String.fromCharCode(...bytes));
  return b64.replace(/\s+/g, "") !== actual;
}
