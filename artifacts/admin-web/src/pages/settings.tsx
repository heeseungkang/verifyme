import { useState, useRef } from "react";
import { AdminLayout } from "@/components/layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { api } from "@/lib/api";
import { Download, Upload, Copy, Check, Lock, KeyRound, Eye, EyeOff, AlertTriangle } from "lucide-react";
import { toast } from "sonner";

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  const handle = async () => {
    await navigator.clipboard.writeText(value);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };
  return (
    <button
      onClick={handle}
      className="ml-2 text-muted-foreground hover:text-foreground transition-colors shrink-0"
      title="복사"
    >
      {copied ? <Check className="h-3.5 w-3.5 text-green-500" /> : <Copy className="h-3.5 w-3.5" />}
    </button>
  );
}

function PasswordInput({
  value,
  onChange,
  placeholder,
}: {
  value: string;
  onChange: (v: string) => void;
  placeholder?: string;
}) {
  const [show, setShow] = useState(false);
  return (
    <div className="relative">
      <Input
        type={show ? "text" : "password"}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder={placeholder}
        className="pr-9"
      />
      <button
        type="button"
        onClick={() => setShow((s) => !s)}
        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
      >
        {show ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
      </button>
    </div>
  );
}

export default function SettingsPage() {
  const [exportPassword, setExportPassword] = useState("");
  const [exportLoading, setExportLoading] = useState(false);
  const [exportKeys, setExportKeys] = useState<string[] | null>(null);

  const [importPassword, setImportPassword] = useState("");
  const [importLoading, setImportLoading] = useState(false);
  const [importSecrets, setImportSecrets] = useState<Record<string, string> | null>(null);
  const [hiddenValues, setHiddenValues] = useState<Set<string>>(new Set());
  const fileRef = useRef<HTMLInputElement>(null);
  const [importPayload, setImportPayload] = useState<string>("");

  const handleExport = async () => {
    if (exportPassword.length < 8) {
      toast.error("비밀번호는 8자 이상이어야 합니다");
      return;
    }
    setExportLoading(true);
    try {
      const res = await api.secretsExport(exportPassword);
      const blob = new Blob([res.payload], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      const date = new Date().toISOString().slice(0, 10).replace(/-/g, "");
      a.href = url;
      a.download = `verifyme-secrets-${date}.enc`;
      a.click();
      URL.revokeObjectURL(url);
      setExportKeys(res.keys);
      toast.success(`${res.count}개 시크릿을 내보냈습니다`);
    } catch (e: unknown) {
      toast.error((e as Error).message ?? "내보내기 실패");
    } finally {
      setExportLoading(false);
    }
  };

  const handleFileChange = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (ev) => setImportPayload((ev.target?.result as string) ?? "");
    reader.readAsText(file);
  };

  const handleImportPreview = async () => {
    if (!importPayload) {
      toast.error(".enc 파일을 먼저 선택하세요");
      return;
    }
    if (!importPassword) {
      toast.error("비밀번호를 입력하세요");
      return;
    }
    setImportLoading(true);
    setImportSecrets(null);
    try {
      const res = await api.secretsImportPreview(importPayload, importPassword);
      setImportSecrets(res.secrets);
      setHiddenValues(new Set(Object.keys(res.secrets)));
      toast.success(`${res.count}개 시크릿이 복호화되었습니다`);
    } catch (e: unknown) {
      toast.error((e as Error).message ?? "복호화 실패");
    } finally {
      setImportLoading(false);
    }
  };

  const toggleHide = (key: string) => {
    setHiddenValues((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const copyAll = () => {
    if (!importSecrets) return;
    const text = Object.entries(importSecrets)
      .map(([k, v]) => `${k}=${v}`)
      .join("\n");
    navigator.clipboard.writeText(text);
    toast.success("전체 복사됨 (KEY=VALUE 형식)");
  };

  return (
    <AdminLayout>
      <div className="p-6 space-y-6 max-w-3xl">
        <div>
          <h1 className="text-xl font-semibold">환경 설정 이전</h1>
          <p className="text-sm text-muted-foreground mt-1">
            Replit 프로젝트를 리믹스할 때 시크릿·환경변수를 암호화 파일로 이전합니다
          </p>
        </div>

        {/* ─── EXPORT ─────────────────────────────────────────────────── */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Download className="h-4 w-4 text-primary" />
              내보내기 (Export)
            </CardTitle>
            <CardDescription>
              현재 서버에 설정된 시크릿을 AES-256-GCM으로 암호화해 .enc 파일로 저장합니다.
              Replit 내부 변수(REPL_*, DATABASE_URL 등)는 제외됩니다.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">암호화 비밀번호 (8자 이상)</label>
              <PasswordInput
                value={exportPassword}
                onChange={setExportPassword}
                placeholder="새 Replit에서 복호화에 사용할 비밀번호"
              />
            </div>
            <Button
              onClick={handleExport}
              disabled={exportLoading || exportPassword.length < 8}
              className="w-full"
            >
              {exportLoading ? (
                "내보내는 중..."
              ) : (
                <>
                  <Lock className="h-4 w-4 mr-2" /> 암호화하여 .enc 파일 다운로드
                </>
              )}
            </Button>

            {exportKeys && (
              <div className="rounded-md border bg-muted/40 p-3">
                <p className="text-xs font-medium text-muted-foreground mb-2">내보낸 키 목록</p>
                <div className="flex flex-wrap gap-1.5">
                  {exportKeys.map((k) => (
                    <Badge key={k} variant="outline" className="font-mono text-xs">
                      {k}
                    </Badge>
                  ))}
                </div>
              </div>
            )}
          </CardContent>
        </Card>

        {/* ─── IMPORT ─────────────────────────────────────────────────── */}
        <Card>
          <CardHeader className="pb-3">
            <CardTitle className="text-base flex items-center gap-2">
              <Upload className="h-4 w-4 text-primary" />
              가져오기 (Import)
            </CardTitle>
            <CardDescription>
              .enc 파일을 복호화해 키-값 목록을 보여줍니다.
              복호화된 값은 이 화면에서만 표시되며, 직접 Replit Secrets 탭에 붙여넣어야 합니다.
            </CardDescription>
          </CardHeader>
          <CardContent className="space-y-3">
            <div className="space-y-1.5">
              <label className="text-sm font-medium">.enc 파일 선택</label>
              <input
                ref={fileRef}
                type="file"
                accept=".enc,.json"
                onChange={handleFileChange}
                className="hidden"
              />
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  onClick={() => fileRef.current?.click()}
                  className="flex-1"
                >
                  <Upload className="h-4 w-4 mr-2" />
                  {importPayload ? "파일 재선택" : "파일 선택"}
                </Button>
                {importPayload && (
                  <Badge variant="secondary" className="self-center">
                    로드됨
                  </Badge>
                )}
              </div>
            </div>
            <div className="space-y-1.5">
              <label className="text-sm font-medium">비밀번호</label>
              <PasswordInput
                value={importPassword}
                onChange={setImportPassword}
                placeholder="내보낼 때 사용한 비밀번호"
              />
            </div>
            <Button
              onClick={handleImportPreview}
              disabled={importLoading || !importPayload || !importPassword}
              variant="outline"
              className="w-full"
            >
              {importLoading ? (
                "복호화 중..."
              ) : (
                <>
                  <KeyRound className="h-4 w-4 mr-2" /> 복호화하여 미리보기
                </>
              )}
            </Button>

            {importSecrets && (
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-xs font-medium text-muted-foreground">
                    복호화된 시크릿 — Replit Secrets 탭에 직접 입력하세요
                  </p>
                  <Button size="sm" variant="ghost" onClick={copyAll} className="h-7 text-xs">
                    <Copy className="h-3.5 w-3.5 mr-1" /> 전체 복사
                  </Button>
                </div>

                <div className="rounded-md border bg-muted/40 p-0 overflow-hidden divide-y divide-border">
                  {Object.entries(importSecrets).map(([k, v]) => (
                    <div key={k} className="flex items-center px-3 py-2 gap-2 hover:bg-muted/60 transition-colors">
                      <span className="font-mono text-xs font-semibold text-primary shrink-0 w-52 truncate">
                        {k}
                      </span>
                      <span className="font-mono text-xs text-muted-foreground flex-1 truncate">
                        {hiddenValues.has(k) ? "••••••••" : v}
                      </span>
                      <button
                        onClick={() => toggleHide(k)}
                        className="text-muted-foreground hover:text-foreground shrink-0"
                        title={hiddenValues.has(k) ? "값 보기" : "값 숨기기"}
                      >
                        {hiddenValues.has(k) ? (
                          <EyeOff className="h-3.5 w-3.5" />
                        ) : (
                          <Eye className="h-3.5 w-3.5" />
                        )}
                      </button>
                      <CopyButton value={v} />
                    </div>
                  ))}
                </div>

                <div className="flex gap-2 items-start rounded-md bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-800 p-3 text-xs text-amber-800 dark:text-amber-300">
                  <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
                  <div>
                    <strong>주의:</strong> 이 값들은 새 Replit 프로젝트의{" "}
                    <code className="font-mono bg-amber-100 dark:bg-amber-900 px-1 rounded">Secrets</code>{" "}
                    탭에 직접 붙여넣어야 합니다. 페이지를 이동하면 이 목록은 사라집니다.
                  </div>
                </div>
              </div>
            )}
          </CardContent>
        </Card>
      </div>
    </AdminLayout>
  );
}
