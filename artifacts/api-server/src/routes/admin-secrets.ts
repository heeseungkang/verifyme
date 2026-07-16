/**
 * 시크릿 Export / Import-preview
 *
 * POST /admin/secrets/export
 *   body: { password: string }
 *   → 현재 process.env 중 Replit 내부·시스템 변수를 제외한 값을
 *     AES-256-GCM + PBKDF2로 암호화해 JSON 반환
 *
 * POST /admin/secrets/import-preview
 *   body: { payload: string /* JSON *\/, password: string }
 *   → 복호화 후 키-값 목록을 평문으로 반환 (어드민이 직접 Replit Secrets에 입력하도록)
 */

import { Router } from "express";
import crypto from "crypto";
import { requireAdmin } from "../middlewares/requireAdmin";
import { requireAdminIp } from "../middlewares/requireAdminIp";

const router = Router();
router.use(requireAdminIp);
router.use(requireAdmin);

// ── 내부/시스템 변수 제외 목록 ──────────────────────────────────────────────
const SKIP_PREFIXES = [
  "REPL_", "REPLIT_", "npm_", "NVM_", "DBUS_",
  "XDG_", "DENO_", "BUN_",
];
const SKIP_EXACT = new Set([
  "HOME", "PATH", "SHELL", "USER", "LOGNAME", "LANG", "LC_ALL",
  "LC_CTYPE", "PWD", "OLDPWD", "TMPDIR", "TERM", "SHLVL",
  "PORT", "NODE_ENV", "NODE_PATH", "NODE_VERSION",
  "DATABASE_URL",           // Replit Helium DB — 리믹스 시 자동 재발급
  "PYTHONPATH", "PYTHONDONTWRITEBYTECODE",
  "GEM_HOME", "GEM_PATH", "GOPATH", "GOROOT",
  "JAVA_HOME", "ANDROID_HOME",
]);

function collectEnv(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) {
    if (!v) continue;
    if (SKIP_EXACT.has(k)) continue;
    if (SKIP_PREFIXES.some((p) => k.startsWith(p))) continue;
    out[k] = v;
  }
  return out;
}

// ── AES-256-GCM helpers ─────────────────────────────────────────────────────

const PBKDF2_ITER = 120_000;
const KEY_LEN     = 32; // 256-bit

function deriveKey(password: string, salt: Buffer): Buffer {
  return crypto.pbkdf2Sync(password, salt, PBKDF2_ITER, KEY_LEN, "sha256");
}

interface EncPayload {
  v: 1;
  salt: string; // base64
  iv:   string; // base64
  ct:   string; // base64
  tag:  string; // base64
}

function encrypt(plaintext: string, password: string): EncPayload {
  const salt = crypto.randomBytes(16);
  const iv   = crypto.randomBytes(12);
  const key  = deriveKey(password, salt);
  const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
  const ct     = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag    = cipher.getAuthTag();
  return {
    v:    1,
    salt: salt.toString("base64"),
    iv:   iv.toString("base64"),
    ct:   ct.toString("base64"),
    tag:  tag.toString("base64"),
  };
}

function decrypt(payload: EncPayload, password: string): string {
  const salt = Buffer.from(payload.salt, "base64");
  const iv   = Buffer.from(payload.iv,   "base64");
  const ct   = Buffer.from(payload.ct,   "base64");
  const tag  = Buffer.from(payload.tag,  "base64");
  const key  = deriveKey(password, salt);
  const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  return decipher.update(ct) + decipher.final("utf8");
}

// ── Routes ───────────────────────────────────────────────────────────────────

// POST /admin/secrets/export
router.post("/admin/secrets/export", (req, res) => {
  const { password } = req.body as { password?: string };
  if (!password || password.length < 8) {
    res.status(400).json({ error: "비밀번호는 8자 이상이어야 합니다" });
    return;
  }

  const env     = collectEnv();
  const plain   = JSON.stringify(env, null, 2);
  const payload = encrypt(plain, password);

  res.json({
    ok: true,
    count: Object.keys(env).length,
    keys: Object.keys(env),
    payload: JSON.stringify(payload),
  });
});

// POST /admin/secrets/import-preview
router.post("/admin/secrets/import-preview", (req, res) => {
  const { payload: rawPayload, password } = req.body as { payload?: string; password?: string };
  if (!rawPayload || !password) {
    res.status(400).json({ error: "payload와 password가 필요합니다" });
    return;
  }

  let parsed: EncPayload;
  try {
    parsed = JSON.parse(rawPayload) as EncPayload;
  } catch {
    res.status(400).json({ error: "payload가 올바른 JSON이 아닙니다" });
    return;
  }

  if (parsed.v !== 1) {
    res.status(400).json({ error: "지원하지 않는 payload 버전입니다" });
    return;
  }

  let plain: string;
  try {
    plain = decrypt(parsed, password);
  } catch {
    res.status(400).json({ error: "복호화 실패 — 비밀번호가 올바른지 확인하세요" });
    return;
  }

  let env: Record<string, string>;
  try {
    env = JSON.parse(plain) as Record<string, string>;
  } catch {
    res.status(400).json({ error: "복호화된 내용이 올바른 JSON이 아닙니다" });
    return;
  }

  res.json({ ok: true, count: Object.keys(env).length, secrets: env });
});

export default router;
