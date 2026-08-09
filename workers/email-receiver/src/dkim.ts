/**
 * DKIM 검증 헬퍼 (RFC 6376 부분 구현).
 *
 * 목적: 통신사 발신 이메일이 스푸핑(From 헤더 위조)되지 않았는지 확인하기 위해
 * DKIM 서명이 존재하면 그 서명을 검증한다.
 *
 * 정책(회귀 최소화 + 방어 강화):
 *  - 모든 DKIM-Signature 를 순서대로 검사한다.
 *    - "확정적으로 unsafe"한 서명(l=, bh= 없음, From h=에 없음 등) → reject.
 *    - "확정적으로 검증 가능하고 성공"한 서명 → 통과.
 *    - 모든 서명이 "검증 불가"(DNS 오류, 알 수 없는 알고리즘 등) → 통과.
 *  이 정책은 공격자가 DNS에 없는 가짜 selector/domain DKIM-Signature 를 앞에 붙여
 *  기존 서명 검사를 회피하는 "prepend-and-tamper" 바이패스를 차단한다.
 *  - d= 도메인이 봉투 발신자 도메인과 정렬되지 않으면 → reject.
 *
 * 본문 해시:
 *  DKIM 정규화는 바이트 수준 연산이다. 원문 바이트를 UTF-8 디코딩 후 재인코딩하면
 *  8비트 본문에서 대체 문자(U+FFFD)가 발생해 본문 해시 불일치가 생긴다.
 *  verifyDkim 은 Uint8Array 를 직접 수신해 바이트를 보존한다.
 */

export interface DkimResult {
  /** 메시지가 DKIM-Signature 헤더를 갖고 있는지 */
  signed: boolean;
  /** 서명이 검증됐는지 */
  verified: boolean;
  /** 서명을 "확정적으로" 검증 또는 부정할 수 있었는지 */
  verifiable: boolean;
  /** 검증 실패 또는 검증 못 한 사유 */
  reason?: string;
}

// ---------------------------------------------------------------------------
// Byte helpers
// ---------------------------------------------------------------------------

/**
 * 문자열을 latin-1(ISO-8859-1)으로 인코딩한다.
 * 각 문자의 charCode 를 하위 1바이트로 취급해 Uint8Array 를 만든다.
 * 이 방식은 0x00–0xFF 범위의 바이트를 손실 없이 왕복할 수 있다.
 */
export function bytesFromLatin1(s: string): Uint8Array {
  const bytes = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i) & 0xff;
  return bytes;
}

/**
 * latin-1(ISO-8859-1)으로 디코딩한다.
 * 8비트 바이트를 손실 없이 문자열로 변환한다.
 */
function decodeLatin1(bytes: Uint8Array): string {
  let s = "";
  for (const b of bytes) s += String.fromCharCode(b);
  return s;
}

// ---------------------------------------------------------------------------
// RFC 5322 header grouping / unfolding
// ---------------------------------------------------------------------------

/**
 * 물리적 헤더 줄 목록을 논리적 헤더로 묶는다 (RFC 5322 §2.2.3).
 * WSP 로 시작하는 줄은 이전 헤더의 continuation 이다.
 *
 * Returns:
 *  unfolded — 각 논리 헤더의 펼쳐진 텍스트 (파싱·relaxed 정규화에 사용)
 *  raw      — 각 논리 헤더의 원본 바이트 (폴딩 보존, CRLF 제외; simple 정규화에 사용)
 */
function groupHeaders(physicalLines: string[]): {
  unfolded: string[];
  raw: string[];
} {
  const unfolded: string[] = [];
  const raw: string[] = [];
  for (const line of physicalLines) {
    if (unfolded.length > 0 && /^[ \t]/.test(line)) {
      unfolded[unfolded.length - 1] += line;
      raw[raw.length - 1] += "\r\n" + line;
    } else {
      unfolded.push(line);
      raw.push(line);
    }
  }
  return { unfolded, raw };
}

/**
 * 폴딩된 헤더 줄 목록을 언폴딩한다 (RFC 5322 §2.2.3).
 * @deprecated 테스트/외부 사용용; 내부에선 groupHeaders 사용.
 */
export function unfoldHeaders(rawLines: string[]): string[] {
  return groupHeaders(rawLines).unfolded;
}

// ---------------------------------------------------------------------------
// Message splitting (string path — for tests / internal header parsing)
// ---------------------------------------------------------------------------

/**
 * 원문 메일(string)을 헤더와 본문으로 분리한다.
 * 반환값의 body 는 편의용 문자열이다; DKIM 본문 해시에는 bodyBytes 를 사용하라.
 */
export function splitMessage(raw: string): {
  headers: string[];
  rawHeaders: string[];
  body: string;
} {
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
  const physicalLines = headerStr.split(/\r?\n/);
  const { unfolded, raw: rawHdrs } = groupHeaders(physicalLines);
  return { headers: unfolded, rawHeaders: rawHdrs, body: bodyStr };
}

/**
 * 원문 메일(Uint8Array)을 헤더 섹션(string)과 본문 바이트로 분리한다.
 * DKIM 본문 해시에 사용하는 바이트 수준 분리이다.
 */
function splitRaw(raw: Uint8Array): {
  headers: string[];
  rawHeaders: string[];
  bodyBytes: Uint8Array;
} {
  // \r\n\r\n (0D 0A 0D 0A) 구분자 탐색
  let sepIdx = -1;
  for (let i = 0; i < raw.length - 3; i++) {
    if (raw[i] === 0x0d && raw[i + 1] === 0x0a && raw[i + 2] === 0x0d && raw[i + 3] === 0x0a) {
      sepIdx = i;
      break;
    }
  }
  // \n\n (0A 0A) 구분자 폴백
  if (sepIdx === -1) {
    for (let i = 0; i < raw.length - 1; i++) {
      if (raw[i] === 0x0a && raw[i + 1] === 0x0a) {
        sepIdx = i;
        break;
      }
    }
  }

  const headerBuf = sepIdx !== -1 ? raw.slice(0, sepIdx) : raw;
  const bodyBytes = sepIdx !== -1
    ? (raw[sepIdx] === 0x0d ? raw.slice(sepIdx + 4) : raw.slice(sepIdx + 2))
    : new Uint8Array(0);

  // 헤더는 RFC 5322상 ASCII 이어야 하지만, 테스트 메시지에서 UTF-8 문자가
  // 포함될 수 있어 UTF-8 로 디코딩한다 (ASCII ⊂ UTF-8 이므로 실제 메일도 정상 처리).
  const headerStr = new TextDecoder("utf-8", { fatal: false, ignoreBOM: false }).decode(headerBuf);
  const physicalLines = headerStr.split(/\r?\n/);
  const { unfolded, raw: rawHdrs } = groupHeaders(physicalLines);
  return { headers: unfolded, rawHeaders: rawHdrs, bodyBytes };
}

// ---------------------------------------------------------------------------
// Tag-value parsing (RFC 6376 §3.2)
// ---------------------------------------------------------------------------

export function parseParams(header: string): Record<string, string> {
  const out: Record<string, string> = {};
  const colonIdx = header.indexOf(":");
  if (colonIdx === -1) return out;
  const tokens = header.slice(colonIdx + 1).split(";");
  for (const tok of tokens) {
    const eq = tok.indexOf("=");
    if (eq === -1) continue;
    const key = tok.slice(0, eq).trim().toLowerCase();
    const val = tok.slice(eq + 1).trim();
    if (key) out[key] = val;
  }
  return out;
}

// ---------------------------------------------------------------------------
// b= tag clearing (RFC 6376 §3.7 step 5)
// ---------------------------------------------------------------------------

/**
 * DKIM-Signature の b= タグの値を空にする。
 * b= がどの位置にあっても(最初のタグでも)正しく処理する。
 * RFC 6376 はタグの順序を規定しないため `;` の有無に依存してはならない。
 *
 * bh= (b で始まるが b= ではない) には一致しない: \bb= は b の直後に = を要求する.
 */
function clearBValue(s: string): string {
  return s.replace(/\bb=[A-Za-z0-9+/=\s]*/g, "b=");
}

// ---------------------------------------------------------------------------
// RFC 6376 §3.4 — canonicalization (body takes Uint8Array; headers take string)
// ---------------------------------------------------------------------------

/** relaxed 헤더 정규화 (RFC 6376 §3.4.2). */
export function canonicalizeHeaderRelaxed(name: string, value: string): string {
  return `${name.toLowerCase().trim()}:${value.replace(/[ \t]+/g, " ").trim()}\r\n`;
}

/**
 * simple 헤더 정규화 (RFC 6376 §3.4.1).
 * raw = 논리 헤더의 원본 텍스트 (폴딩 포함, trailing CRLF 미포함).
 * simple canon = raw + "\r\n".
 */
export function canonicalizeHeaderSimple(raw: string): string {
  return `${raw}\r\n`;
}

/**
 * relaxed 본문 정규화 (RFC 6376 §3.4.4). 입력: 원본 바이트.
 * a. 각 줄 내 연속 WSP → 단일 SP.
 * b. 각 줄 끝의 WSP 제거 (CRLF 유지).
 * c. 본문 끝 빈 줄 제거; 내용이 없거나 모두 빈 줄이면 CRLF 하나 반환 (RFC §3.4.4).
 * 8비트 바이트는 latin-1 로 처리해 손실 없이 보존한다.
 */
export function canonicalizeBodyRelaxed(body: Uint8Array): Uint8Array {
  const CRLF = bytesFromLatin1("\r\n");
  const bodyStr = decodeLatin1(body);
  const normalized = bodyStr.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  const processed = lines.map((l) =>
    l.replace(/[ \t]+/g, " ").replace(/[ \t]+$/, ""),
  );
  while (processed.length > 0 && processed[processed.length - 1] === "") {
    processed.pop();
  }
  // RFC 6376 §3.4.4: empty or all-trailing body canonicalizes to exactly CRLF
  if (processed.length === 0) return CRLF;
  return bytesFromLatin1(processed.join("\r\n") + "\r\n");
}

/**
 * simple 본문 정규화 (RFC 6376 §3.4.3). 입력: 원본 바이트.
 * 본문 끝 빈 줄 제거; 내용이 없거나 모두 빈 줄이면 CRLF 하나 반환 (RFC §3.4.3).
 * 내용 바이트는 그대로 보존한다.
 */
export function canonicalizeBodySimple(body: Uint8Array): Uint8Array {
  const CRLF = bytesFromLatin1("\r\n");
  const bodyStr = decodeLatin1(body);
  const normalized = bodyStr.replace(/\r\n/g, "\n").replace(/\r/g, "\n");
  const lines = normalized.split("\n");
  while (lines.length > 0 && lines[lines.length - 1] === "") {
    lines.pop();
  }
  // RFC 6376 §3.4.3: empty or all-trailing body canonicalizes to exactly CRLF
  if (lines.length === 0) return CRLF;
  return bytesFromLatin1(lines.join("\r\n") + "\r\n");
}

// ---------------------------------------------------------------------------
// Domain alignment
// ---------------------------------------------------------------------------

/**
 * DKIM d= 도메인이 발신자 도메인과 정렬되는지 확인한다.
 *
 * 정렬 기준 (양방향 부모-자식 관계):
 *  - exact:  d= == sender (동일 도메인)
 *  - parent: d= 가 sender 의 부모 도메인 (sender 가 d= 의 서브도메인)
 *  - child:  d= 가 sender 의 서브도메인 (통신사 MMS 게이트웨이가 부모 도메인
 *            을 From 으로 쓰고 별도 서브도메인 selector 로 서명하는 패턴을 허용)
 *
 * 주의: 공개 접미어(PSL) 기반 조직 도메인 비교는 구현하지 않는다.
 * 관계 없는 도메인(attacker.com vs vmms.nate.com)은 항상 거부된다.
 */
export function isDomainAligned(dkimDomain: string, senderDomain: string): boolean {
  const d = dkimDomain.toLowerCase().trim();
  const s = senderDomain.toLowerCase().trim();
  // d= == sender, or sender is subdomain of d=, or d= is subdomain of sender
  return s === d || s.endsWith("." + d) || d.endsWith("." + s);
}

// ---------------------------------------------------------------------------
// DNS / key helpers
// ---------------------------------------------------------------------------

/**
 * DNS TXT RDATA の "data" 文字列からすべてのquoted character-stringsを抽出し連結する.
 *
 * DoH(DNS-over-HTTPS)の JSON レスポンスでは長い TXT レコード（特に2048-bit DKIM鍵）が
 * 複数の引用符付き文字列として分割される. 例:
 *   "v=DKIM1; k=rsa; p=MIIBIjAN..." "ABCDEF...QAB"
 * これらをすべて連結して完全なTXTレコード値を得る必要がある.
 *
 * エスケープ: \" は ", \\ は \. 引用符がない場合は文字列全体を返す.
 */
function parseTxtRdata(raw: string): string {
  const segments: string[] = [];
  const re = /"((?:[^"\\]|\\.)*)"/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(raw)) !== null) {
    // 各セグメントのエスケープ文字を展開して連結
    segments.push(m[1]!.replace(/\\"/g, '"').replace(/\\\\/g, "\\"));
  }
  if (segments.length > 0) return segments.join("");
  // フォールバック: 引用符なしの生テキスト
  return raw;
}

async function fetchDkimKey(s: string, d: string, env: any): Promise<string> {
  const lookupName = `${s}._domainkey.${d}`;
  const api =
    (env as { DKIM_DOH_API?: string }).DKIM_DOH_API ||
    "https://cloudflare-dns.com/dns-query";
  const resp = await fetch(
    `${api}?name=${encodeURIComponent(lookupName)}&type=TXT`,
    { headers: { Accept: "application/dns-json" } },
  );
  if (!resp.ok) throw new Error(`DKIM DNS lookup failed: ${resp.status}`);
  const data: any = await resp.json();
  const answer = data?.Answer ?? [];
  for (const rec of answer) {
    const rawData = rec?.data ?? "";
    if (typeof rawData !== "string") continue;
    // 複数セグメントを連結して完全な TXT レコード値を再構成する
    const parsed = parseTxtRdata(rawData);
    if (/^v=DKIM1/i.test(parsed)) return parsed;
  }
  throw new Error("DKIM key not found");
}

function extractPublicKey(txt: string): string {
  const m = txt.match(/p=([A-Za-z0-9+/=]+)/);
  if (!m) throw new Error("no p= in DKIM key");
  return m[1]!;
}

function b64ToBytes(b64: string): Uint8Array {
  const bin = atob(b64.replace(/\s+/g, ""));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function bytesToB64(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

/**
 * p= 값(SubjectPublicKeyInfo DER, base64)에서 RSASSA-PKCS1-v1_5 CryptoKey 를 임포트한다.
 * hashAlgo 는 서명 알고리즘(a= 태그)에서 파생해야 한다.
 */
async function importRsaKey(pemP: string, hashAlgo: "SHA-1" | "SHA-256"): Promise<CryptoKey> {
  const spki = b64ToBytes(pemP);
  return crypto.subtle.importKey(
    "spki",
    spki as BufferSource,
    { name: "RSASSA-PKCS1-v1_5", hash: hashAlgo },
    false,
    ["verify"],
  );
}

// ---------------------------------------------------------------------------
// Single-signature verification (internal)
// ---------------------------------------------------------------------------

interface SingleResult {
  verified: boolean;
  verifiable: boolean;
  reason?: string;
}

/**
 * 하나의 DKIM-Signature 헤더를 검증한다.
 *
 * @param sigHeader   언폴딩된 DKIM-Signature (파싱용)
 * @param sigRaw      DKIM-Signature 원본 바이트 (폴딩 보존, CRLF 제외; simple 정규화용)
 * @param allHeaders  언폴딩된 논리 헤더 목록
 * @param rawHeaders  원본 바이트 논리 헤더 목록 (allHeaders 와 1:1 대응)
 * @param bodyBytes   원본 본문 바이트 (DKIM 해시에 사용)
 *
 * 반환값:
 *  verifiable:true  → 확정적 판단 (verified:true = 성공, false = 실패/거부)
 *  verifiable:false → 판단 불가 (DNS 오류, 지원 안 하는 알고리즘 등)
 */
async function verifySingleSig(
  sigHeader: string,
  sigRaw: string,
  allHeaders: string[],
  rawHeaders: string[],
  bodyBytes: Uint8Array,
  env: any,
  senderDomain?: string,
): Promise<SingleResult> {
  const params = parseParams(sigHeader);

  // ── 진정으로 검증 불가한 경우 (verifiable:false) ───────────────────────────
  // d/s/b/v/a 가 없으면 키 조회나 알고리즘 결정이 불가하다.
  if (!params.d || !params.s || !params.b || !params.v || !params.a) {
    return { verified: false, verifiable: false, reason: "incomplete_signature" };
  }
  if (params.v.trim() !== "1") {
    return { verified: false, verifiable: false, reason: "unsupported_version" };
  }

  // ── 확정적으로 unsafe 한 경우 (verifiable:true, verified:false) ───────────
  // 아래 조건은 "서명이 발신자 신원이나 본문을 인증하지 못한다"는 사실을 우리가
  // 확정적으로 알 수 있으므로 pass-through 가 아니라 거부한다.
  //
  // l= (부분 본문): 서명된 접두어 이후에 공격자가 임의 OTP 를 추가할 수 있다.
  if (params.l !== undefined) {
    return { verified: false, verifiable: true, reason: "partial_body_signature_rejected" };
  }
  // bh= 없음: 본문이 서명에 포함되지 않음 → 어떤 본문이든 수용된다.
  if (!params.bh) {
    return { verified: false, verifiable: true, reason: "body_not_authenticated" };
  }
  // h= 없음: 서명 범위를 알 수 없어 From 이 포함됐는지 보장할 수 없다.
  if (!params.h) {
    return { verified: false, verifiable: true, reason: "signing_scope_unknown" };
  }

  try {
    // 알고리즘 화이트리스트: rsa-sha256 / rsa-sha1 만 지원
    const algo = params.a.toLowerCase();
    let hashAlgo: "SHA-1" | "SHA-256";
    if (algo === "rsa-sha256") {
      hashAlgo = "SHA-256";
    } else if (algo === "rsa-sha1") {
      hashAlgo = "SHA-1";
    } else {
      return { verified: false, verifiable: false, reason: `unsupported_algorithm:${algo}` };
    }

    // c= tag: "header-algo/body-algo". RFC 6376 기본값: simple/simple.
    const cTag = (params.c ?? "simple/simple").toLowerCase().trim();
    const [hAlgoStr, bAlgoStr] = cTag.split("/");
    const headerAlgo = hAlgoStr?.trim() === "relaxed" ? "relaxed" : "simple";
    const bodyAlgo = bAlgoStr?.trim() === "relaxed" ? "relaxed" : "simple";

    // h= 에 From 이 없으면 발신자 신원을 인증할 수 없다 → 거부
    const signedHeaderNames: string[] = params.h
      .split(":")
      .map((n) => n.trim())
      .filter(Boolean);
    if (!signedHeaderNames.some((n) => n.toLowerCase() === "from")) {
      return { verified: false, verifiable: true, reason: "from_not_signed" };
    }

    // RFC 6376 §5.4.2: per-name 역순 선택 (bottom-up cursor)
    const reverseOccurrences = new Map<
      string,
      { unfolded: string; raw: string }[]
    >();
    for (let i = allHeaders.length - 1; i >= 0; i--) {
      const hdr = allHeaders[i]!;
      const raw = rawHeaders[i]!;
      const ci = hdr.indexOf(":");
      if (ci === -1) continue;
      const lname = hdr.slice(0, ci).toLowerCase().trim();
      const value = hdr.slice(ci + 1);
      if (!reverseOccurrences.has(lname)) reverseOccurrences.set(lname, []);
      reverseOccurrences.get(lname)!.push({ unfolded: value, raw });
    }
    const cursor = new Map<string, number>();

    const signedHeaderLines: string[] = [];
    for (const hname of signedHeaderNames) {
      const lower = hname.toLowerCase().trim();
      const occList = reverseOccurrences.get(lower);
      const idx = cursor.get(lower) ?? 0;
      if (!occList || idx >= occList.length) {
        signedHeaderLines.push(
          headerAlgo === "relaxed"
            ? canonicalizeHeaderRelaxed(lower, "")
            : `${lower}:\r\n`,
        );
      } else {
        const { unfolded, raw } = occList[idx]!;
        cursor.set(lower, idx + 1);
        signedHeaderLines.push(
          headerAlgo === "relaxed"
            ? canonicalizeHeaderRelaxed(lower, unfolded)
            : canonicalizeHeaderSimple(raw),
        );
      }
    }

    // DKIM-Signature 를 b= 비워서 canonical data 에 추가 (RFC 6376 §3.5 / §3.7).
    // clearBValue 는 세미콜론 유무와 무관하게 b= 만 정확히 지운다.
    const dkimValue = clearBValue(sigHeader.replace(/^DKIM-Signature:\s*/i, ""));
    const rawNoB = clearBValue(sigRaw);
    signedHeaderLines.push(
      headerAlgo === "relaxed"
        ? canonicalizeHeaderRelaxed("DKIM-Signature", dkimValue)
        : canonicalizeHeaderSimple(rawNoB),
    );

    const headerData = new TextEncoder().encode(signedHeaderLines.join(""));

    // 본문 해시 (bh=). 바이트 수준으로 처리해 8비트 본문도 정확히 해시한다.
    const bodyEnc: Uint8Array =
      bodyAlgo === "relaxed"
        ? canonicalizeBodyRelaxed(bodyBytes)
        : canonicalizeBodySimple(bodyBytes);

    const bodyHashBuf = await crypto.subtle.digest(hashAlgo, bodyEnc);
    const computed = bytesToB64(new Uint8Array(bodyHashBuf));
    if (params.bh.replace(/\s+/g, "") !== computed) {
      return { verified: false, verifiable: true, reason: "body_hash_mismatch" };
    }

    // 공개 키 조회 및 헤더 서명 검증
    const keyTxt = await fetchDkimKey(params.s, params.d, env);
    const pemP = extractPublicKey(keyTxt);
    const key = await importRsaKey(pemP, hashAlgo);
    const sig = b64ToBytes(params.b);

    const valid = await crypto.subtle.verify(
      { name: "RSASSA-PKCS1-v1_5", hash: hashAlgo },
      key,
      sig as BufferSource,
      headerData as BufferSource,
    );
    if (!valid) {
      return { verified: false, verifiable: true, reason: "signature_mismatch" };
    }

    // 도메인 정렬 검사 (DMARC relaxed)
    if (senderDomain && !isDomainAligned(params.d, senderDomain)) {
      return {
        verified: false,
        verifiable: true,
        reason: `domain_alignment_failure:d=${params.d},sender=${senderDomain}`,
      };
    }

    return { verified: true, verifiable: true };
  } catch (err) {
    return {
      verified: false,
      verifiable: false,
      reason: `verify_error:${String(err)}`,
    };
  }
}

// ---------------------------------------------------------------------------
// Main verification entry point
// ---------------------------------------------------------------------------

/**
 * 원문 이메일의 DKIM 서명을 검증한다.
 *
 * raw 는 Uint8Array(원본 바이트, 권장)또는 string(테스트용) 중 하나를 받는다.
 * Uint8Array 를 사용하면 8비트 본문이 손실 없이 처리된다.
 * string 을 사용하면 각 문자를 latin-1(하위 1바이트)으로 취급한다.
 *
 * @param raw          원문 이메일 (Uint8Array 또는 string)
 * @param env          Cloudflare Worker env (DKIM_DOH_API 등)
 * @param senderDomain 봉투 발신자 도메인 (from 주소의 @ 이후).
 */
export async function verifyDkim(
  raw: Uint8Array | string,
  env: any,
  senderDomain?: string,
): Promise<DkimResult> {
  // string 이면 UTF-8 로 인코딩한다 (테스트 메시지는 JS 문자열; 실제 메일은
  // Uint8Array 로 직접 전달해야 8비트 본문이 손실 없이 처리된다).
  const rawBytes: Uint8Array =
    typeof raw === "string" ? new TextEncoder().encode(raw) : raw;

  const { headers, rawHeaders, bodyBytes } = splitRaw(rawBytes);

  const sigPairs = headers
    .map((h, i) => ({ header: h, rawHdr: rawHeaders[i]! }))
    .filter(({ header }) => /^DKIM-Signature:/i.test(header));

  if (sigPairs.length === 0) {
    return { signed: false, verified: false, verifiable: false, reason: "no_dkim_signature" };
  }

  const results: SingleResult[] = [];
  for (const { header, rawHdr } of sigPairs) {
    const r = await verifySingleSig(
      header, rawHdr, headers, rawHeaders, bodyBytes, env, senderDomain,
    );
    results.push(r);
  }

  // 확정적으로 invalid → 즉시 거부
  const definitivelyBad = results.find((r) => r.verifiable && !r.verified);
  if (definitivelyBad) {
    return { signed: true, verified: false, verifiable: true, reason: definitivelyBad.reason };
  }

  // 확정적으로 valid → 통과
  const definitivelyGood = results.find((r) => r.verifiable && r.verified);
  if (definitivelyGood) {
    return { signed: true, verified: true, verifiable: true };
  }

  // 모두 검증 불가 → pass-through (통신사 DNS 오류 등으로 차단하지 않음)
  const lastReason = results[results.length - 1]?.reason;
  return { signed: true, verified: false, verifiable: false, reason: lastReason };
}
