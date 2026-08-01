import { useState, useRef } from "react";
import { AdminLayout } from "@/components/layout";
import { getToken } from "@/lib/api";
import {
  Download,
  Upload,
  Eye,
  EyeOff,
  Copy,
  Check,
  Loader2,
  KeyRound,
  Lock,
  FileKey,
  AlertCircle,
} from "lucide-react";

const API_BASE = import.meta.env.BASE_URL.replace(/\/$/, "").replace(/\/admin-web$/, "");

// ---------------------------------------------------------------------------
// Crypto helpers (Web Crypto API — runs entirely in the browser)
// ---------------------------------------------------------------------------

async function deriveKey(password: string, salt: Uint8Array): Promise<CryptoKey> {
  const enc = new TextEncoder();
  const baseKey = await crypto.subtle.importKey(
    "raw",
    enc.encode(password),
    { name: "PBKDF2" },
    false,
    ["deriveKey"],
  );
  return crypto.subtle.deriveKey(
    { name: "PBKDF2", salt: salt as unknown as BufferSource, iterations: 120_000, hash: "SHA-256" },
    baseKey,
    { name: "AES-GCM", length: 256 },
    false,
    ["decrypt"],
  );
}

async function decryptFile(
  data: ArrayBuffer,
  password: string,
): Promise<Record<string, string>> {
  const buf = new Uint8Array(data);

  const version = new DataView(data, 0, 4).getUint32(0, false);
  if (version !== 1) throw new Error("지원하지 않는 파일 버전입니다");

  const salt = buf.slice(4, 20);           // 16 bytes
  const iv   = buf.slice(20, 32);          // 12 bytes
  const ciphertext = buf.slice(32);        // ciphertext + 16B authTag (GCM appends tag)

  const key = await deriveKey(password, salt);

  let plaintext: ArrayBuffer;
  try {
    plaintext = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv, tagLength: 128 },
      key,
      ciphertext,
    );
  } catch {
    throw new Error("비밀번호가 올바르지 않거나 파일이 손상되었습니다");
  }

  const text = new TextDecoder().decode(plaintext);
  return JSON.parse(text) as Record<string, string>;
}

// ---------------------------------------------------------------------------
// Small UI helpers
// ---------------------------------------------------------------------------

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button
      onClick={copy}
      className="p-1.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
      title="복사"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
    </button>
  );
}

function MaskedValue({ value }: { value: string }) {
  const [visible, setVisible] = useState(false);
  return (
    <div className="flex items-center gap-1 min-w-0">
      <span className="font-mono text-xs truncate text-foreground">
        {visible ? value : "•".repeat(Math.min(value.length, 24))}
      </span>
      <button
        onClick={() => setVisible((v) => !v)}
        className="flex-shrink-0 p-1.5 rounded hover:bg-muted text-muted-foreground hover:text-foreground transition-colors"
        title={visible ? "숨기기" : "보기"}
      >
        {visible ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
      </button>
      <CopyButton text={value} />
    </div>
  );
}

// ---------------------------------------------------------------------------
// Main page
// ---------------------------------------------------------------------------

export default function SettingsPage() {
  // --- Export state ---
  const [exportPassword, setExportPassword] = useState("");
  const [exportLoading, setExportLoading] = useState(false);
  const [exportError, setExportError] = useState<string | null>(null);
  const [exportedKeys, setExportedKeys] = useState<string[] | null>(null);

  // --- Import state ---
  const fileRef = useRef<HTMLInputElement>(null);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importPassword, setImportPassword] = useState("");
  const [importLoading, setImportLoading] = useState(false);
  const [importError, setImportError] = useState<string | null>(null);
  const [importedSecrets, setImportedSecrets] = useState<Record<string, string> | null>(null);
  const [allCopied, setAllCopied] = useState(false);

  // --- Export handler ---
  const handleExport = async () => {
    setExportError(null);
    setExportedKeys(null);

    if (exportPassword.length < 8) {
      setExportError("비밀번호는 8자 이상이어야 합니다");
      return;
    }

    setExportLoading(true);
    try {
      const token = getToken();
      const res = await fetch(`${API_BASE}/api/admin/secrets/export`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify({ password: exportPassword }),
      });

      if (!res.ok) {
        const err = await res.json().catch(() => ({})) as { error?: string };
        throw new Error(err.error ?? `서버 오류 (${res.status})`);
      }

      const keysHeader = res.headers.get("X-Exported-Keys");
      if (keysHeader) {
        try { setExportedKeys(JSON.parse(keysHeader) as string[]); } catch { /* ignore */ }
      }

      const blob = await res.blob();
      const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `verifyme-secrets-${date}.enc`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (e) {
      setExportError(e instanceof Error ? e.message : "알 수 없는 오류");
    } finally {
      setExportLoading(false);
    }
  };

  // --- Import handler ---
  const handleImport = async () => {
    setImportError(null);
    setImportedSecrets(null);

    if (!importFile) { setImportError("파일을 선택해 주세요"); return; }
    if (!importPassword) { setImportError("비밀번호를 입력해 주세요"); return; }

    setImportLoading(true);
    try {
      const buf = await importFile.arrayBuffer();
      const secrets = await decryptFile(buf, importPassword);
      setImportedSecrets(secrets);
    } catch (e) {
      setImportError(e instanceof Error ? e.message : "복호화 실패");
    } finally {
      setImportLoading(false);
    }
  };

  const handleCopyAll = async () => {
    if (!importedSecrets) return;
    const text = Object.entries(importedSecrets)
      .map(([k, v]) => `${k}=${v}`)
      .join("\n");
    await navigator.clipboard.writeText(text);
    setAllCopied(true);
    setTimeout(() => setAllCopied(false), 2000);
  };

  return (
    <AdminLayout>
      <div className="p-8 max-w-3xl mx-auto space-y-8">
        <div>
          <h1 className="text-2xl font-bold text-foreground">시크릿 이전</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Repl Fork 시 시크릿을 암호화 파일로 내보내고 새 Repl에서 복호화합니다
          </p>
        </div>

        {/* ── Export ── */}
        <section className="bg-card border border-border rounded-xl p-6 space-y-5">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-blue-400/10 text-blue-400">
              <Download className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-foreground">내보내기</h2>
              <p className="text-xs text-muted-foreground">현재 Repl의 시크릿을 암호화하여 .enc 파일로 다운로드</p>
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1.5">
                암호화 비밀번호 <span className="text-muted-foreground/60">(8자 이상)</span>
              </label>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                <input
                  type="password"
                  value={exportPassword}
                  onChange={(e) => setExportPassword(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleExport()}
                  placeholder="비밀번호 입력"
                  className="w-full pl-9 pr-4 py-2 bg-background border border-input rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>
            </div>

            {exportError && (
              <div className="flex items-center gap-2 text-xs text-destructive">
                <AlertCircle className="h-3.5 w-3.5 flex-shrink-0" />
                {exportError}
              </div>
            )}

            <button
              onClick={handleExport}
              disabled={exportLoading || exportPassword.length < 8}
              className="flex items-center gap-2 px-4 py-2 bg-primary text-primary-foreground rounded-lg text-sm font-medium hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {exportLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Download className="h-4 w-4" />
              )}
              암호화하여 다운로드
            </button>
          </div>

          {exportedKeys && exportedKeys.length > 0 && (
            <div className="border border-border rounded-lg p-4 bg-background space-y-2">
              <p className="text-xs font-medium text-muted-foreground">
                내보낸 키 목록 ({exportedKeys.length}개)
              </p>
              <div className="flex flex-wrap gap-1.5">
                {exportedKeys.map((k) => (
                  <span
                    key={k}
                    className="inline-flex items-center px-2 py-0.5 rounded bg-muted text-xs font-mono text-foreground"
                  >
                    {k}
                  </span>
                ))}
              </div>
            </div>
          )}
        </section>

        {/* ── Import ── */}
        <section className="bg-card border border-border rounded-xl p-6 space-y-5">
          <div className="flex items-center gap-2.5">
            <div className="p-2 rounded-lg bg-violet-400/10 text-violet-400">
              <Upload className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-semibold text-foreground">가져오기</h2>
              <p className="text-xs text-muted-foreground">
                .enc 파일을 업로드하고 복호화 — 복호화는 브라우저에서만 처리되며 값이 서버로 전송되지 않습니다
              </p>
            </div>
          </div>

          <div className="space-y-3">
            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1.5">.enc 파일</label>
              <div
                className="flex items-center gap-3 border border-dashed border-input rounded-lg px-4 py-3 cursor-pointer hover:bg-muted/50 transition-colors"
                onClick={() => fileRef.current?.click()}
              >
                <FileKey className="h-4 w-4 text-muted-foreground flex-shrink-0" />
                <span className="text-sm text-muted-foreground truncate">
                  {importFile ? importFile.name : "클릭하여 파일 선택 (.enc)"}
                </span>
                <input
                  ref={fileRef}
                  type="file"
                  accept=".enc"
                  className="hidden"
                  onChange={(e) => {
                    setImportFile(e.target.files?.[0] ?? null);
                    setImportedSecrets(null);
                    setImportError(null);
                  }}
                />
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-muted-foreground mb-1.5">비밀번호</label>
              <div className="relative">
                <Lock className="absolute left-3 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground pointer-events-none" />
                <input
                  type="password"
                  value={importPassword}
                  onChange={(e) => setImportPassword(e.target.value)}
                  onKeyDown={(e) => e.key === "Enter" && handleImport()}
                  placeholder="암호화 시 사용한 비밀번호"
                  className="w-full pl-9 pr-4 py-2 bg-background border border-input rounded-lg text-sm focus:outline-none focus:ring-1 focus:ring-primary"
                />
              </div>
            </div>

            {importError && (
              <div className="flex items-center gap-2 text-xs text-destructive">
                <AlertCircle className="h-3.5 w-3.5 flex-shrink-0" />
                {importError}
              </div>
            )}

            <button
              onClick={handleImport}
              disabled={importLoading || !importFile || !importPassword}
              className="flex items-center gap-2 px-4 py-2 bg-violet-600 text-white rounded-lg text-sm font-medium hover:bg-violet-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {importLoading ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <KeyRound className="h-4 w-4" />
              )}
              복호화
            </button>
          </div>

          {importedSecrets && (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-xs font-medium text-muted-foreground">
                  복호화 결과 — {Object.keys(importedSecrets).length}개 키
                </p>
                <button
                  onClick={handleCopyAll}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-muted hover:bg-muted/80 rounded-lg transition-colors"
                >
                  {allCopied ? (
                    <><Check className="h-3.5 w-3.5 text-emerald-400" /> 복사됨</>
                  ) : (
                    <><Copy className="h-3.5 w-3.5" /> 전체 복사 (KEY=VALUE)</>
                  )}
                </button>
              </div>

              <div className="border border-border rounded-lg overflow-hidden">
                <table className="w-full text-xs">
                  <thead>
                    <tr className="bg-muted/50 border-b border-border">
                      <th className="text-left px-4 py-2.5 font-medium text-muted-foreground w-2/5">키</th>
                      <th className="text-left px-4 py-2.5 font-medium text-muted-foreground">값</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-border">
                    {Object.entries(importedSecrets).map(([k, v]) => (
                      <tr key={k} className="hover:bg-muted/30 transition-colors">
                        <td className="px-4 py-2.5 font-mono font-medium text-foreground align-middle">{k}</td>
                        <td className="px-4 py-2.5 align-middle">
                          <MaskedValue value={v} />
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              <p className="text-xs text-muted-foreground">
                위 값을 새 Repl의 Secrets에 직접 붙여넣으세요.
              </p>
            </div>
          )}
        </section>
      </div>
    </AdminLayout>
  );
}
