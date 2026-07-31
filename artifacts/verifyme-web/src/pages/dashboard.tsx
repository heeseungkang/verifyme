import { useState } from "react";
import { Layout } from "@/components/layout/layout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/use-auth";
import { useLocation, useSearch } from "wouter";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, Legend } from "recharts";
import { Loader2, Key, Plus, Trash2, Shield, Activity, Settings, User as UserIcon, FlaskConical, History, CheckCircle, XCircle, Clock, AlertCircle, Filter, X, ChevronLeft, ChevronRight, ChevronsRight, Smartphone, Send, Copy } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import {
  useGetMe,
  useListApiKeys,
  useCreateApiKey,
  useRevokeApiKey,
  getListApiKeysQueryKey,
  useListVerificationHistory,
  type ApiKeyWithSecret,
  type ListVerificationHistoryParams,
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";
import { VerifyTestSection } from "@/components/verify-test-panel";
import { EasyAuthTestSection } from "@/components/easy-auth-test-panel";
import { UnifiedVerifySection } from "@/components/unified-verify-panel";
import { DanalTestSection } from "@/components/danal-test-panel";
import { RcsSendPanel } from "@/components/rcs-send-panel";

export default function Dashboard() {
  const { isAuthenticated } = useAuth();
  const [currentPath, setLocation] = useLocation();
  const search = useSearch();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [newKeyName, setNewKeyName] = useState("");
  const [newlyCreatedKey, setNewlyCreatedKey] = useState<ApiKeyWithSecret | null>(null);
  const [activeTab, setActiveTab] = useState(
    () => new URLSearchParams(window.location.search).get("tab") || "overview",
  );
  const [historyOffset, setHistoryOffset] = useState(0);
  const [jumpPageInput, setJumpPageInput] = useState("");
  const [chartMode, setChartMode] = useState<"method" | "status">("method");
  const HISTORY_LIMIT = 50;

  const searchParams = new URLSearchParams(search);
  const historyFilters: ListVerificationHistoryParams = {
    method: (searchParams.get("method") as ListVerificationHistoryParams["method"]) || undefined,
    status: (searchParams.get("status") as ListVerificationHistoryParams["status"]) || undefined,
    dateFrom: searchParams.get("dateFrom") ? `${searchParams.get("dateFrom")}T00:00:00.000Z` : undefined,
    dateTo: searchParams.get("dateTo") ? `${searchParams.get("dateTo")}T23:59:59.999Z` : undefined,
  };

  const pushFilterParams = (updates: Partial<ListVerificationHistoryParams>) => {
    const merged = { ...historyFilters, ...updates };
    const params = new URLSearchParams();
    if (merged.method) params.set("method", merged.method);
    if (merged.status) params.set("status", merged.status);
    if (merged.dateFrom) params.set("dateFrom", merged.dateFrom.slice(0, 10));
    if (merged.dateTo) params.set("dateTo", merged.dateTo.slice(0, 10));
    const qs = params.toString();
    setLocation(qs ? `${currentPath}?${qs}` : currentPath);
    setHistoryOffset(0);
    setJumpPageInput("");
  };

  if (!isAuthenticated) {
    setLocation("/login");
    return null;
  }

  const overviewDateTo = new Date().toISOString().split("T")[0];
  const overviewDateFrom = new Date(Date.now() - 29 * 86400000).toISOString().split("T")[0];

  const { data: user, isLoading: userLoading } = useGetMe();
  const isTestUser = user?.email === "daniel@dotname.co.kr";
  const effectiveTab = (activeTab === "verify" || activeTab === "easy-auth" || activeTab === "unified" || activeTab === "carrier-danal" || activeTab === "rcs-send") && !isTestUser ? "overview" : activeTab;
  const { data: apiKeys, isLoading: keysLoading } = useListApiKeys();
  const { data: overviewData, isLoading: overviewLoading } = useListVerificationHistory({
    dateFrom: `${overviewDateFrom}T00:00:00.000Z`,
    dateTo: `${overviewDateTo}T23:59:59.999Z`,
    limit: 1,
  });
  const { data: historyData, isLoading: historyLoading } = useListVerificationHistory({
    ...historyFilters,
    limit: HISTORY_LIMIT,
    offset: historyOffset,
  });

  const historyItems = historyData?.items;
  const historyTotal = historyData?.total ?? 0;
  const historyPage = Math.floor(historyOffset / HISTORY_LIMIT) + 1;
  const historyTotalPages = Math.max(1, Math.ceil(historyTotal / HISTORY_LIMIT));

  const hasActiveFilters =
    !!historyFilters.method ||
    !!historyFilters.status ||
    !!historyFilters.dateFrom ||
    !!historyFilters.dateTo;

  const hasDateFilter = !!historyFilters.dateFrom || !!historyFilters.dateTo;
  const statusCounts = historyData?.statusCounts;
  const trendData = historyData?.trendData;
  const trendGranularity = historyData?.granularity;
  const successRate =
    statusCounts && historyTotal > 0
      ? Math.round((statusCounts.verified / historyTotal) * 100)
      : null;

  const clearFilters = () => {
    setLocation(currentPath);
    setHistoryOffset(0);
    setJumpPageInput("");
  };

  const handleJumpToPage = () => {
    const page = parseInt(jumpPageInput, 10);
    if (!isNaN(page) && page >= 1 && page <= historyTotalPages) {
      setHistoryOffset((page - 1) * HISTORY_LIMIT);
      setJumpPageInput("");
    }
  };

  const createKeyMutation = useCreateApiKey({
    mutation: {
      onSuccess: (createdKey) => {
        toast({ title: "API 키가 생성되었습니다" });
        setNewlyCreatedKey(createdKey);
        setNewKeyName("");
        queryClient.invalidateQueries({ queryKey: getListApiKeysQueryKey() });
      },
      onError: (error: any) => {
        toast({ title: "키 생성 실패", description: error.error || "알 수 없는 오류", variant: "destructive" });
      },
    },
  });

  const revokeKeyMutation = useRevokeApiKey({
    mutation: {
      onSuccess: () => {
        toast({ title: "API 키가 폐기되었습니다" });
        queryClient.invalidateQueries({ queryKey: getListApiKeysQueryKey() });
      },
    },
  });

  const handleCreateKey = () => {
    if (!newKeyName.trim()) return;
    createKeyMutation.mutate({ data: { name: newKeyName } });
  };

  const handleCopyApiKey = async () => {
    if (!newlyCreatedKey?.key) return;
    try {
      await navigator.clipboard.writeText(newlyCreatedKey.key);
      toast({ title: "API 키가 클립보드에 복사되었습니다" });
    } catch {
      toast({
        title: "복사하지 못했습니다",
        description: "아래 키를 직접 선택해서 복사해 주세요.",
        variant: "destructive",
      });
    }
  };

  const handleRevokeKey = (id: string) => {
    revokeKeyMutation.mutate({ keyId: id });
  };

  const mockUsageSummary = {
    totalRequests: 1420,
    includedRequests: 700,
    overageRequests: 720,
    overageCostKrw: 36000,
  };

  const overviewTrendData = overviewData?.trendData ?? [];

  if (userLoading) {
    return (
      <Layout>
        <div className="flex h-[50vh] items-center justify-center">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      </Layout>
    );
  }

  return (
    <Layout>
      <div className="flex min-h-[calc(100vh-4rem)]">
        {/* 사이드바 */}
        <aside className="w-64 border-r border-border bg-muted/20 p-6 hidden md:block">
          <div className="space-y-1">
            <button
              onClick={() => setActiveTab("overview")}
              className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors ${activeTab === "overview" ? "bg-primary text-primary-foreground" : "hover:bg-muted text-muted-foreground hover:text-foreground"}`}
            >
              <Activity className="h-4 w-4" /> 개요
            </button>
            <button
              onClick={() => setActiveTab("apikeys")}
              className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors ${activeTab === "apikeys" ? "bg-primary text-primary-foreground" : "hover:bg-muted text-muted-foreground hover:text-foreground"}`}
            >
              <Key className="h-4 w-4" /> API 키
            </button>
            {isTestUser && (
              <button
                onClick={() => setActiveTab("verify")}
                className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors ${activeTab === "verify" ? "bg-primary text-primary-foreground" : "hover:bg-muted text-muted-foreground hover:text-foreground"}`}
              >
                <FlaskConical className="h-4 w-4" /> 인증 테스트
              </button>
            )}
            {isTestUser && (
              <button
                onClick={() => setActiveTab("easy-auth")}
                className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors ${activeTab === "easy-auth" ? "bg-primary text-primary-foreground" : "hover:bg-muted text-muted-foreground hover:text-foreground"}`}
              >
                <UserIcon className="h-4 w-4" /> 간편인증테스트
              </button>
            )}
            {isTestUser && (
              <button
                onClick={() => setActiveTab("unified")}
                className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors ${activeTab === "unified" ? "bg-primary text-primary-foreground" : "hover:bg-muted text-muted-foreground hover:text-foreground"}`}
              >
                <Shield className="h-4 w-4" /> 통합 인증 테스트
              </button>
            )}
            {isTestUser && (
              <button
                onClick={() => setActiveTab("carrier-danal")}
                className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors ${activeTab === "carrier-danal" ? "bg-primary text-primary-foreground" : "hover:bg-muted text-muted-foreground hover:text-foreground"}`}
              >
                <Smartphone className="h-4 w-4" /> PASS인증테스트
              </button>
            )}
            {isTestUser && (
              <button
                onClick={() => setActiveTab("rcs-send")}
                className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors ${activeTab === "rcs-send" ? "bg-primary text-primary-foreground" : "hover:bg-muted text-muted-foreground hover:text-foreground"}`}
              >
                <Send className="h-4 w-4" /> RCS 발송 테스트
              </button>
            )}
            <button
              onClick={() => setActiveTab("history")}
              className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors ${activeTab === "history" ? "bg-primary text-primary-foreground" : "hover:bg-muted text-muted-foreground hover:text-foreground"}`}
            >
              <History className="h-4 w-4" /> 인증 이력
            </button>
            <button
              onClick={() => setActiveTab("settings")}
              className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors ${activeTab === "settings" ? "bg-primary text-primary-foreground" : "hover:bg-muted text-muted-foreground hover:text-foreground"}`}
            >
              <Settings className="h-4 w-4" /> 설정
            </button>
          </div>
        </aside>

        {/* 메인 콘텐츠 */}
        <main className="flex-1 p-6 md:p-8 overflow-y-auto">
          <div className="max-w-5xl mx-auto space-y-8">
            <header className="flex items-center justify-between">
              <div>
                <h1 className="text-3xl font-bold tracking-tight">대시보드</h1>
                <p className="text-muted-foreground mt-1">
                  반갑습니다, {user?.name}님 ({user?.company})
                </p>
              </div>
            </header>

            {activeTab === "overview" && (
              <>
                {user?.naverLinked && user.naverProfile && (
                  <Card className="border-[#03C75A]/30">
                    <CardHeader>
                      <CardTitle className="flex items-center gap-2">
                        <span className="inline-flex h-5 w-5 items-center justify-center rounded bg-[#03C75A] text-[11px] font-bold text-white">
                          N
                        </span>
                        네이버 계정 정보
                      </CardTitle>
                      <CardDescription>네이버 로그인으로 연동되어 제공받은 회원 정보입니다.</CardDescription>
                    </CardHeader>
                    <CardContent>
                      <dl className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                        <div>
                          <dt className="text-xs text-muted-foreground">회원이름</dt>
                          <dd className="font-medium">{user.name || "-"}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">닉네임</dt>
                          <dd className="font-medium">{user.naverProfile.nickname || "-"}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">성별</dt>
                          <dd className="font-medium">
                            {user.naverProfile.gender === "M"
                              ? "남성"
                              : user.naverProfile.gender === "F"
                                ? "여성"
                                : "-"}
                          </dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">생일</dt>
                          <dd className="font-medium">{user.naverProfile.birthday || "-"}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">출생연도</dt>
                          <dd className="font-medium">{user.naverProfile.birthyear || "-"}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">휴대전화번호</dt>
                          <dd className="font-medium">{user.naverProfile.mobile || "-"}</dd>
                        </div>
                        <div>
                          <dt className="text-xs text-muted-foreground">이메일 주소</dt>
                          <dd className="font-medium">{user.email || "-"}</dd>
                        </div>
                      </dl>
                    </CardContent>
                  </Card>
                )}

                <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
                  <Card>
                    <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                      <CardTitle className="text-sm font-medium">이번 달 요청 수</CardTitle>
                      <Activity className="h-4 w-4 text-muted-foreground" />
                    </CardHeader>
                    <CardContent>
                      <div className="text-2xl font-bold">{mockUsageSummary.totalRequests.toLocaleString()}</div>
                      <p className="text-xs text-muted-foreground">당월 누적</p>
                    </CardContent>
                  </Card>
                  <Card>
                    <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                      <CardTitle className="text-sm font-medium">현재 요금제</CardTitle>
                      <Shield className="h-4 w-4 text-muted-foreground" />
                    </CardHeader>
                    <CardContent>
                      <div className="text-2xl font-bold capitalize">{user?.plan || "무료"}</div>
                      <p className="text-xs text-muted-foreground">기본 {mockUsageSummary.includedRequests}건 포함</p>
                    </CardContent>
                  </Card>
                  <Card>
                    <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                      <CardTitle className="text-sm font-medium">초과 건수</CardTitle>
                      <Activity className="h-4 w-4 text-muted-foreground" />
                    </CardHeader>
                    <CardContent>
                      <div className="text-2xl font-bold">{mockUsageSummary.overageRequests.toLocaleString()}</div>
                      <p className="text-xs text-muted-foreground">한도 초과 요청</p>
                    </CardContent>
                  </Card>
                  <Card>
                    <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                      <CardTitle className="text-sm font-medium">예상 추가 요금</CardTitle>
                      <Activity className="h-4 w-4 text-muted-foreground" />
                    </CardHeader>
                    <CardContent>
                      <div className="text-2xl font-bold text-destructive">
                        ₩{mockUsageSummary.overageCostKrw.toLocaleString()}
                      </div>
                      <p className="text-xs text-muted-foreground">다음 달 청구 예정</p>
                    </CardContent>
                  </Card>
                </div>

                <Card>
                  <CardHeader>
                    <CardTitle>최근 30일 사용량</CardTitle>
                    <CardDescription>일별 인증 요청 건수 ({overviewDateFrom} ~ {overviewDateTo})</CardDescription>
                  </CardHeader>
                  <CardContent className="pl-0">
                    <div className="h-[300px] w-full mt-4">
                      {overviewLoading ? (
                        <div className="flex h-full items-center justify-center">
                          <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                        </div>
                      ) : overviewTrendData.length === 0 ? (
                        <div className="flex h-full items-center justify-center">
                          <p className="text-sm text-muted-foreground">최근 30일간 인증 데이터가 없습니다.</p>
                        </div>
                      ) : (
                        <ResponsiveContainer width="100%" height="100%">
                          <BarChart data={overviewTrendData} margin={{ top: 0, right: 0, left: -20, bottom: 0 }}>
                            <XAxis
                              dataKey="date"
                              stroke="#888888"
                              fontSize={12}
                              tickLine={false}
                              axisLine={false}
                              tickFormatter={(v: string) => {
                                const d = new Date(v);
                                return `${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")}`;
                              }}
                            />
                            <YAxis
                              stroke="#888888"
                              fontSize={12}
                              tickLine={false}
                              axisLine={false}
                              allowDecimals={false}
                            />
                            <Tooltip
                              cursor={{ fill: "rgba(0,0,0,0.05)" }}
                              contentStyle={{
                                borderRadius: "8px",
                                border: "1px solid var(--border)",
                                backgroundColor: "var(--card)",
                                fontSize: "12px",
                              }}
                              labelFormatter={(v: string) => {
                                const d = new Date(v);
                                return d.toLocaleDateString("ko-KR", { year: "numeric", month: "2-digit", day: "2-digit" });
                              }}
                            />
                            <Legend
                              iconType="circle"
                              iconSize={8}
                              formatter={(value: string) =>
                                value === "carrier" ? "통신사" : value === "sms" ? "SMS" : "이메일"
                              }
                              wrapperStyle={{ fontSize: "12px" }}
                            />
                            <Bar dataKey="carrier" fill="#9333ea" radius={[3, 3, 0, 0]} maxBarSize={32} />
                            <Bar dataKey="sms" fill="#3b82f6" radius={[3, 3, 0, 0]} maxBarSize={32} />
                            <Bar dataKey="email" fill="#f97316" radius={[3, 3, 0, 0]} maxBarSize={32} />
                          </BarChart>
                        </ResponsiveContainer>
                      )}
                    </div>
                  </CardContent>
                </Card>
              </>
            )}

            {activeTab === "apikeys" && (
              <div className="space-y-6">
                <Card>
                  <CardHeader>
                    <CardTitle>API 키 생성</CardTitle>
                    <CardDescription>환경별 또는 애플리케이션별로 새 키를 생성하세요.</CardDescription>
                  </CardHeader>
                  <CardContent>
                    {newlyCreatedKey && (
                      <div className="mb-6 rounded-lg border border-amber-500/50 bg-amber-500/10 p-4">
                        <div className="mb-3 flex items-start gap-3">
                          <AlertCircle className="mt-0.5 h-5 w-5 shrink-0 text-amber-600" />
                          <div>
                            <p className="font-semibold">새 API 키를 지금 복사하세요</p>
                            <p className="mt-1 text-sm text-muted-foreground">
                              보안을 위해 전체 키는 생성 직후에만 표시됩니다. 이 화면을 닫거나 새로고침하면 다시 확인할 수 없습니다.
                            </p>
                          </div>
                        </div>
                        <div className="flex flex-col gap-2 sm:flex-row">
                          <Input
                            value={newlyCreatedKey.key}
                            readOnly
                            aria-label="새로 생성된 API 키"
                            onFocus={(event) => event.currentTarget.select()}
                            className="font-mono text-sm"
                          />
                          <Button type="button" variant="outline" onClick={handleCopyApiKey}>
                            <Copy className="h-4 w-4" />
                            복사
                          </Button>
                          <Button
                            type="button"
                            variant="secondary"
                            onClick={() => setNewlyCreatedKey(null)}
                          >
                            확인 완료
                          </Button>
                        </div>
                      </div>
                    )}
                    <div className="flex gap-4">
                      <Input
                        placeholder="예: 프로덕션 모바일 앱"
                        value={newKeyName}
                        onChange={(e) => setNewKeyName(e.target.value)}
                        className="max-w-sm"
                      />
                      <Button onClick={handleCreateKey} disabled={createKeyMutation.isPending || !newKeyName.trim()}>
                        {createKeyMutation.isPending ? (
                          <Loader2 className="h-4 w-4 animate-spin mr-2" />
                        ) : (
                          <Plus className="h-4 w-4 mr-2" />
                        )}
                        키 생성
                      </Button>
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle>활성 API 키</CardTitle>
                    <CardDescription>API 키는 절대 공유하거나 버전 관리에 커밋하지 마세요.</CardDescription>
                  </CardHeader>
                  <CardContent>
                    {keysLoading ? (
                      <div className="flex justify-center p-8">
                        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                      </div>
                    ) : apiKeys?.length === 0 ? (
                      <div className="text-center p-8 border border-dashed rounded-lg bg-muted/20">
                        <Key className="h-8 w-8 text-muted-foreground mx-auto mb-3" />
                        <p className="text-muted-foreground">API 키가 없습니다. 위에서 새 키를 생성하세요.</p>
                      </div>
                    ) : (
                      <div className="border rounded-lg overflow-hidden">
                        <table className="w-full text-sm text-left">
                          <thead className="bg-muted/50 text-muted-foreground">
                            <tr>
                              <th className="px-4 py-3 font-medium">이름</th>
                              <th className="px-4 py-3 font-medium">키 앞부분</th>
                              <th className="px-4 py-3 font-medium">생성일</th>
                              <th className="px-4 py-3 font-medium">마지막 사용</th>
                              <th className="px-4 py-3 font-medium text-right">관리</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border bg-card">
                            {apiKeys?.map((key) => (
                              <tr key={key.id}>
                                <td className="px-4 py-3 font-medium">{key.name}</td>
                                <td className="px-4 py-3 font-mono text-muted-foreground">{key.prefix}••••••••</td>
                                <td className="px-4 py-3 text-muted-foreground">
                                  {new Date(key.createdAt).toLocaleDateString("ko-KR")}
                                </td>
                                <td className="px-4 py-3 text-muted-foreground">
                                  {key.lastUsedAt
                                    ? new Date(key.lastUsedAt).toLocaleDateString("ko-KR")
                                    : "사용 없음"}
                                </td>
                                <td className="px-4 py-3 text-right">
                                  <Button
                                    variant="ghost"
                                    size="sm"
                                    className="text-destructive hover:text-destructive hover:bg-destructive/10"
                                    onClick={() => handleRevokeKey(key.id)}
                                    disabled={revokeKeyMutation.isPending}
                                  >
                                    <Trash2 className="h-4 w-4" />
                                  </Button>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </CardContent>
                </Card>
              </div>
            )}

            {effectiveTab === "verify" && (
              <Card>
                <CardHeader>
                  <CardTitle>인증 방식 테스트</CardTitle>
                  <CardDescription>
                    SMS 및 이메일 인증 플로우를 실제 API로 직접 테스트합니다. API 키를 입력하고 전화번호를 입력하면 인증 세션이 시작됩니다.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <VerifyTestSection apiKeys={apiKeys ?? []} />
                </CardContent>
              </Card>
            )}

            {effectiveTab === "easy-auth" && (
              <Card>
                <CardHeader>
                  <CardTitle>간편인증테스트</CardTitle>
                  <CardDescription>
                    네이버·카카오 등 소셜 로그인으로 이름·휴대폰번호·생년월일을 검증하는 간편인증을 테스트합니다.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <EasyAuthTestSection />
                </CardContent>
              </Card>
            )}

            {effectiveTab === "unified" && (
              <Card>
                <CardHeader>
                  <CardTitle>통합 인증 테스트</CardTitle>
                  <CardDescription>
                    정부24 간편인증 화면처럼 8가지 인증 방식(네이버·카카오·통신사·문자·메일)을 하나의 팝업에서 선택해 테스트합니다.
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <UnifiedVerifySection />
                </CardContent>
              </Card>
            )}

            {effectiveTab === "carrier-danal" && (
              <Card>
                <CardHeader>
                  <CardTitle>PASS인증테스트</CardTitle>
                  <CardDescription>
                    통신사 PASS 인증으로 본인인증을 테스트 합니다
                  </CardDescription>
                </CardHeader>
                <CardContent>
                  <DanalTestSection />
                </CardContent>
              </Card>
            )}

            {activeTab === "history" && (
              <div className="space-y-6">
                <Card>
                  <CardHeader>
                    <div className="flex items-center justify-between">
                      <div>
                        <CardTitle>인증 이력</CardTitle>
                        <CardDescription className="mt-1">인증 세션 결과를 확인합니다. 페이지당 {HISTORY_LIMIT}건씩 표시됩니다.</CardDescription>
                      </div>
                      {hasActiveFilters && (
                        <Button variant="ghost" size="sm" onClick={clearFilters} className="gap-1.5 text-muted-foreground hover:text-foreground">
                          <X className="h-3.5 w-3.5" />
                          필터 초기화
                        </Button>
                      )}
                    </div>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    {/* Filter controls */}
                    <div className="flex flex-wrap gap-3 p-3 bg-muted/30 rounded-lg border">
                      <div className="flex items-center gap-2">
                        <Filter className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                        <span className="text-xs font-medium text-muted-foreground">필터</span>
                      </div>
                      {/* Method filter */}
                      <select
                        value={historyFilters.method ?? ""}
                        onChange={(e) => {
                          pushFilterParams({
                            method: e.target.value
                              ? (e.target.value as ListVerificationHistoryParams["method"])
                              : undefined,
                          });
                        }}
                        className="h-8 rounded-md border border-input bg-background px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                      >
                        <option value="">방식 전체</option>
                        <option value="sms">SMS</option>
                        <option value="email">이메일</option>
                        <option value="carrier">통신사</option>
                      </select>
                      {/* Status filter */}
                      <select
                        value={historyFilters.status ?? ""}
                        onChange={(e) => {
                          pushFilterParams({
                            status: e.target.value
                              ? (e.target.value as ListVerificationHistoryParams["status"])
                              : undefined,
                          });
                        }}
                        className="h-8 rounded-md border border-input bg-background px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                      >
                        <option value="">상태 전체</option>
                        <option value="verified">인증 완료</option>
                        <option value="failed">실패</option>
                        <option value="expired">만료</option>
                        <option value="awaiting_otp">OTP 대기</option>
                        <option value="pending">대기 중</option>
                      </select>
                      {/* Date from */}
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs text-muted-foreground">시작</span>
                        <input
                          type="date"
                          value={historyFilters.dateFrom ? historyFilters.dateFrom.slice(0, 10) : ""}
                          onChange={(e) => {
                            pushFilterParams({
                              dateFrom: e.target.value ? `${e.target.value}T00:00:00.000Z` : undefined,
                            });
                          }}
                          className="h-8 rounded-md border border-input bg-background px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                        />
                      </div>
                      {/* Date to */}
                      <div className="flex items-center gap-1.5">
                        <span className="text-xs text-muted-foreground">종료</span>
                        <input
                          type="date"
                          value={historyFilters.dateTo ? historyFilters.dateTo.slice(0, 10) : ""}
                          onChange={(e) => {
                            pushFilterParams({
                              dateTo: e.target.value ? `${e.target.value}T23:59:59.999Z` : undefined,
                            });
                          }}
                          className="h-8 rounded-md border border-input bg-background px-2 py-1 text-xs focus:outline-none focus:ring-1 focus:ring-ring"
                        />
                      </div>
                    </div>

                    {/* Active filter badges */}
                    {hasActiveFilters && (
                      <div className="flex flex-wrap gap-2">
                        {historyFilters.method && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 text-primary px-2.5 py-0.5 text-xs font-medium">
                            방식: {historyFilters.method === "sms" ? "SMS" : historyFilters.method === "email" ? "이메일" : "통신사"}
                            <button
                              onClick={() => pushFilterParams({ method: undefined })}
                              className="ml-0.5 hover:opacity-70"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </span>
                        )}
                        {historyFilters.status && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 text-primary px-2.5 py-0.5 text-xs font-medium">
                            상태: {historyFilters.status === "verified" ? "인증 완료" : historyFilters.status === "failed" ? "실패" : historyFilters.status === "expired" ? "만료" : historyFilters.status === "awaiting_otp" ? "OTP 대기" : "대기 중"}
                            <button
                              onClick={() => pushFilterParams({ status: undefined })}
                              className="ml-0.5 hover:opacity-70"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </span>
                        )}
                        {historyFilters.dateFrom && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 text-primary px-2.5 py-0.5 text-xs font-medium">
                            시작: {historyFilters.dateFrom.slice(0, 10)}
                            <button
                              onClick={() => pushFilterParams({ dateFrom: undefined })}
                              className="ml-0.5 hover:opacity-70"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </span>
                        )}
                        {historyFilters.dateTo && (
                          <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 text-primary px-2.5 py-0.5 text-xs font-medium">
                            종료: {historyFilters.dateTo.slice(0, 10)}
                            <button
                              onClick={() => pushFilterParams({ dateTo: undefined })}
                              className="ml-0.5 hover:opacity-70"
                            >
                              <X className="h-3 w-3" />
                            </button>
                          </span>
                        )}
                      </div>
                    )}

                    {/* Date filter summary bar */}
                    {hasDateFilter && statusCounts && !historyLoading && (
                      <div className="rounded-lg border bg-muted/20 px-4 py-3">
                        <div className="flex flex-wrap items-center gap-3">
                          <span className="text-xs font-semibold text-muted-foreground uppercase tracking-wide mr-1">기간 요약</span>
                          <div className="flex items-center gap-1.5 rounded-md bg-green-100 dark:bg-green-900/30 px-3 py-1.5">
                            <CheckCircle className="h-3.5 w-3.5 text-green-600 dark:text-green-400 shrink-0" />
                            <span className="text-xs font-medium text-green-700 dark:text-green-300">인증 완료</span>
                            <span className="text-sm font-bold text-green-700 dark:text-green-300 ml-0.5">{statusCounts.verified.toLocaleString()}</span>
                          </div>
                          <div className="flex items-center gap-1.5 rounded-md bg-red-100 dark:bg-red-900/30 px-3 py-1.5">
                            <XCircle className="h-3.5 w-3.5 text-red-600 dark:text-red-400 shrink-0" />
                            <span className="text-xs font-medium text-red-700 dark:text-red-300">실패</span>
                            <span className="text-sm font-bold text-red-700 dark:text-red-300 ml-0.5">{statusCounts.failed.toLocaleString()}</span>
                          </div>
                          <div className="flex items-center gap-1.5 rounded-md bg-muted px-3 py-1.5">
                            <Clock className="h-3.5 w-3.5 text-muted-foreground shrink-0" />
                            <span className="text-xs font-medium text-muted-foreground">만료</span>
                            <span className="text-sm font-bold text-foreground ml-0.5">{statusCounts.expired.toLocaleString()}</span>
                          </div>
                          {successRate !== null && (
                            <div className="ml-auto flex items-center gap-2">
                              <span className="text-xs text-muted-foreground">성공률</span>
                              <span className={`text-lg font-bold ${successRate >= 80 ? "text-green-600 dark:text-green-400" : successRate >= 50 ? "text-yellow-600 dark:text-yellow-400" : "text-red-600 dark:text-red-400"}`}>
                                {successRate}%
                              </span>
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Trend chart */}
                    {hasDateFilter && !historyLoading && trendData && trendData.length > 0 && (
                      <div className="rounded-lg border bg-card p-4">
                        <div className="flex items-center justify-between mb-3">
                          <p className="text-xs font-semibold text-muted-foreground uppercase tracking-wide">
                            {trendGranularity === "hour" ? "시간별 인증 추이" : "일별 인증 추이"}
                          </p>
                          <div className="flex items-center rounded-md border overflow-hidden text-xs">
                            <button
                              onClick={() => setChartMode("method")}
                              className={`px-2.5 py-1 font-medium transition-colors ${chartMode === "method" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"}`}
                            >
                              방식별
                            </button>
                            <button
                              onClick={() => setChartMode("status")}
                              className={`px-2.5 py-1 font-medium transition-colors border-l ${chartMode === "status" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:bg-muted"}`}
                            >
                              상태별
                            </button>
                          </div>
                        </div>
                        <div className="h-[220px] w-full">
                          <ResponsiveContainer width="100%" height="100%">
                            <BarChart data={trendData} margin={{ top: 0, right: 0, left: -20, bottom: 0 }}>
                              <XAxis
                                dataKey="date"
                                stroke="#888888"
                                fontSize={11}
                                tickLine={false}
                                axisLine={false}
                                tickFormatter={(v: string) => {
                                  const d = new Date(v);
                                  return trendGranularity === "hour"
                                    ? `${String(d.getUTCHours()).padStart(2, "0")}:00`
                                    : `${String(d.getUTCMonth() + 1).padStart(2, "0")}/${String(d.getUTCDate()).padStart(2, "0")}`;
                                }}
                              />
                              <YAxis
                                stroke="#888888"
                                fontSize={11}
                                tickLine={false}
                                axisLine={false}
                                allowDecimals={false}
                              />
                              <Tooltip
                                cursor={{ fill: "rgba(0,0,0,0.05)" }}
                                contentStyle={{
                                  borderRadius: "8px",
                                  border: "1px solid var(--border)",
                                  backgroundColor: "var(--card)",
                                  fontSize: "12px",
                                }}
                                labelFormatter={(v: string) => {
                                  const d = new Date(v);
                                  return trendGranularity === "hour"
                                    ? d.toLocaleString("ko-KR", { month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
                                    : d.toLocaleDateString("ko-KR", { year: "numeric", month: "2-digit", day: "2-digit" });
                                }}
                                formatter={(value: number, name: string) => {
                                  const label =
                                    name === "carrier" ? "통신사" :
                                    name === "sms" ? "SMS" :
                                    name === "email" ? "이메일" :
                                    name === "verified" ? "인증 완료" :
                                    name === "failed" ? "실패" :
                                    name === "expired" ? "만료" : name;
                                  return [value, label];
                                }}
                              />
                              <Legend
                                iconType="circle"
                                iconSize={8}
                                formatter={(value: string) =>
                                  value === "carrier" ? "통신사" :
                                  value === "sms" ? "SMS" :
                                  value === "email" ? "이메일" :
                                  value === "verified" ? "인증 완료" :
                                  value === "failed" ? "실패" :
                                  value === "expired" ? "만료" : value
                                }
                                wrapperStyle={{ fontSize: "12px" }}
                              />
                              {chartMode === "method" ? (
                                <>
                                  <Bar dataKey="carrier" fill="#9333ea" radius={[3, 3, 0, 0]} maxBarSize={32} />
                                  <Bar dataKey="sms" fill="#3b82f6" radius={[3, 3, 0, 0]} maxBarSize={32} />
                                  <Bar dataKey="email" fill="#f97316" radius={[3, 3, 0, 0]} maxBarSize={32} />
                                </>
                              ) : (
                                <>
                                  <Bar dataKey="verified" fill="#22c55e" radius={[3, 3, 0, 0]} maxBarSize={32} />
                                  <Bar dataKey="failed" fill="#ef4444" radius={[3, 3, 0, 0]} maxBarSize={32} />
                                  <Bar dataKey="expired" fill="#94a3b8" radius={[3, 3, 0, 0]} maxBarSize={32} />
                                </>
                              )}
                            </BarChart>
                          </ResponsiveContainer>
                        </div>
                      </div>
                    )}

                    {historyLoading ? (
                      <div className="flex justify-center p-8">
                        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
                      </div>
                    ) : !historyItems || historyItems.length === 0 ? (
                      <div className="text-center p-8 border border-dashed rounded-lg bg-muted/20">
                        <History className="h-8 w-8 text-muted-foreground mx-auto mb-3" />
                        <p className="text-muted-foreground">
                          {hasActiveFilters
                            ? "조건에 맞는 인증 이력이 없습니다."
                            : "인증 이력이 없습니다. 인증 테스트 탭에서 인증을 시작해 보세요."}
                        </p>
                      </div>
                    ) : (
                      <>
                      <div className="border rounded-lg overflow-hidden">
                        <table className="w-full text-sm text-left">
                          <thead className="bg-muted/50 text-muted-foreground">
                            <tr>
                              <th className="px-4 py-3 font-medium">날짜/시각</th>
                              <th className="px-4 py-3 font-medium">방식</th>
                              <th className="px-4 py-3 font-medium">전화번호</th>
                              <th className="px-4 py-3 font-medium">통신사</th>
                              <th className="px-4 py-3 font-medium">상태</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border bg-card">
                            {historyItems.map((item) => (
                              <tr key={item.id} className="hover:bg-muted/30 transition-colors">
                                <td className="px-4 py-3 text-muted-foreground whitespace-nowrap">
                                  {new Date(item.createdAt).toLocaleString("ko-KR", {
                                    year: "numeric",
                                    month: "2-digit",
                                    day: "2-digit",
                                    hour: "2-digit",
                                    minute: "2-digit",
                                  })}
                                </td>
                                <td className="px-4 py-3">
                                  <span className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs font-medium ${
                                    item.method === "carrier"
                                      ? "bg-purple-100 text-purple-700 dark:bg-purple-900/30 dark:text-purple-300"
                                      : item.method === "sms"
                                      ? "bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300"
                                      : "bg-orange-100 text-orange-700 dark:bg-orange-900/30 dark:text-orange-300"
                                  }`}>
                                    {item.method === "carrier" ? "통신사" : item.method === "sms" ? "SMS" : "이메일"}
                                  </span>
                                </td>
                                <td className="px-4 py-3 font-mono">{item.phone}</td>
                                <td className="px-4 py-3 text-muted-foreground">{item.carrier ?? "—"}</td>
                                <td className="px-4 py-3">
                                  {item.status === "verified" ? (
                                    <span className="inline-flex items-center gap-1 text-green-600 dark:text-green-400 font-medium">
                                      <CheckCircle className="h-3.5 w-3.5" /> 인증 완료
                                    </span>
                                  ) : item.status === "failed" ? (
                                    <span className="inline-flex items-center gap-1 text-destructive font-medium">
                                      <XCircle className="h-3.5 w-3.5" /> 실패
                                    </span>
                                  ) : item.status === "expired" ? (
                                    <span className="inline-flex items-center gap-1 text-muted-foreground">
                                      <Clock className="h-3.5 w-3.5" /> 만료
                                    </span>
                                  ) : item.status === "awaiting_otp" ? (
                                    <span className="inline-flex items-center gap-1 text-yellow-600 dark:text-yellow-400">
                                      <AlertCircle className="h-3.5 w-3.5" /> OTP 대기
                                    </span>
                                  ) : (
                                    <span className="inline-flex items-center gap-1 text-muted-foreground">
                                      <Clock className="h-3.5 w-3.5" /> 대기 중
                                    </span>
                                  )}
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                      {/* Pagination controls */}
                      <div className="flex flex-col gap-3 pt-2">
                        <div className="flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3">
                          <p className="text-xs text-muted-foreground">
                            전체 <span className="font-medium text-foreground">{historyTotal.toLocaleString()}</span>건 중{" "}
                            {historyOffset + 1}–{Math.min(historyOffset + HISTORY_LIMIT, historyTotal)}건 표시
                          </p>
                          <div className="flex items-center gap-2 flex-wrap">
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setHistoryOffset((o) => Math.max(0, o - HISTORY_LIMIT))}
                              disabled={historyOffset === 0 || historyLoading}
                              className="h-8 gap-1"
                            >
                              <ChevronLeft className="h-3.5 w-3.5" />
                              이전
                            </Button>
                            <span className="text-xs text-muted-foreground px-1">
                              {historyPage} / {historyTotalPages}
                            </span>
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => setHistoryOffset((o) => o + HISTORY_LIMIT)}
                              disabled={historyOffset + HISTORY_LIMIT >= historyTotal || historyLoading}
                              className="h-8 gap-1"
                            >
                              다음
                              <ChevronRight className="h-3.5 w-3.5" />
                            </Button>
                            <div className="flex items-center gap-1.5 border-l pl-2 ml-1">
                              <span className="text-xs text-muted-foreground whitespace-nowrap">페이지 이동</span>
                              <input
                                type="number"
                                min={1}
                                max={historyTotalPages}
                                value={jumpPageInput}
                                onChange={(e) => setJumpPageInput(e.target.value)}
                                onKeyDown={(e) => { if (e.key === "Enter") handleJumpToPage(); }}
                                placeholder={String(historyTotalPages)}
                                className="h-8 w-16 rounded-md border border-input bg-background px-2 py-1 text-xs text-center focus:outline-none focus:ring-1 focus:ring-ring [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
                              />
                              <Button
                                variant="outline"
                                size="sm"
                                onClick={handleJumpToPage}
                                disabled={
                                  historyLoading ||
                                  !jumpPageInput ||
                                  isNaN(parseInt(jumpPageInput, 10)) ||
                                  parseInt(jumpPageInput, 10) < 1 ||
                                  parseInt(jumpPageInput, 10) > historyTotalPages
                                }
                                className="h-8 px-2"
                              >
                                <ChevronsRight className="h-3.5 w-3.5" />
                              </Button>
                            </div>
                          </div>
                        </div>
                        {/* Page number buttons */}
                        {historyTotalPages > 1 && (
                          <div className="flex items-center gap-1 flex-wrap">
                            {(() => {
                              const pages: (number | "ellipsis-start" | "ellipsis-end")[] = [];
                              if (historyTotalPages <= 10) {
                                for (let i = 1; i <= historyTotalPages; i++) pages.push(i);
                              } else {
                                const delta = 2;
                                const rangeStart = Math.max(2, historyPage - delta);
                                const rangeEnd = Math.min(historyTotalPages - 1, historyPage + delta);
                                pages.push(1);
                                if (rangeStart > 2) pages.push("ellipsis-start");
                                for (let i = rangeStart; i <= rangeEnd; i++) pages.push(i);
                                if (rangeEnd < historyTotalPages - 1) pages.push("ellipsis-end");
                                pages.push(historyTotalPages);
                              }
                              return pages.map((p, idx) => {
                                if (p === "ellipsis-start" || p === "ellipsis-end") {
                                  return (
                                    <span key={p} className="flex h-8 w-8 items-center justify-center text-xs text-muted-foreground select-none">
                                      …
                                    </span>
                                  );
                                }
                                const isActive = p === historyPage;
                                return (
                                  <button
                                    key={p}
                                    onClick={() => setHistoryOffset((p - 1) * HISTORY_LIMIT)}
                                    disabled={historyLoading}
                                    className={`flex h-8 w-8 items-center justify-center rounded-md text-xs font-medium transition-colors border ${
                                      isActive
                                        ? "bg-primary text-primary-foreground border-primary"
                                        : "bg-background border-input hover:bg-muted text-foreground"
                                    }`}
                                  >
                                    {p}
                                  </button>
                                );
                              });
                            })()}
                          </div>
                        )}
                      </div>
                      </>
                    )}
                  </CardContent>
                </Card>
              </div>
            )}

            {effectiveTab === "rcs-send" && (
              <div className="space-y-2">
                <header>
                  <h2 className="text-xl font-bold">RCS 발송 테스트</h2>
                  <p className="text-sm text-muted-foreground mt-1">
                    Samsung Messages(채팅+/RCS) 또는 SMS 발송을 테스트합니다. smsnow 앱 대체 기능.
                  </p>
                </header>
                <RcsSendPanel />
              </div>
            )}

            {activeTab === "settings" && (
              <Card>
                <CardHeader>
                  <CardTitle>계정 설정</CardTitle>
                  <CardDescription>계정 프로필 및 환경설정을 관리합니다.</CardDescription>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div className="flex items-center gap-4">
                    <div className="h-16 w-16 bg-muted rounded-full flex items-center justify-center border">
                      <UserIcon className="h-8 w-8 text-muted-foreground" />
                    </div>
                    <div>
                      <h3 className="font-medium text-lg">{user?.name}</h3>
                      <p className="text-sm text-muted-foreground">{user?.email}</p>
                    </div>
                  </div>
                  <div className="grid gap-4 mt-6">
                    <div className="grid gap-1">
                      <label className="text-sm font-medium">회사명</label>
                      <Input value={user?.company} disabled className="max-w-md bg-muted/50" />
                    </div>
                  </div>
                </CardContent>
              </Card>
            )}
          </div>
        </main>
      </div>
    </Layout>
  );
}
