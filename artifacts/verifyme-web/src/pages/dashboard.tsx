import { useState } from "react";
import { Layout } from "@/components/layout/layout";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { useAuth } from "@/hooks/use-auth";
import { useLocation } from "wouter";
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer } from "recharts";
import { Loader2, Key, Plus, Trash2, Shield, Activity, Settings, User as UserIcon } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { 
  useGetMe, 
  useListApiKeys, 
  useCreateApiKey, 
  useRevokeApiKey,
  getListApiKeysQueryKey
} from "@workspace/api-client-react";
import { useQueryClient } from "@tanstack/react-query";

export default function Dashboard() {
  const { isAuthenticated } = useAuth();
  const [, setLocation] = useLocation();
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const [newKeyName, setNewKeyName] = useState("");
  const [activeTab, setActiveTab] = useState("overview");

  // Redirect if not logged in
  if (!isAuthenticated) {
    setLocation("/login");
    return null;
  }

  const { data: user, isLoading: userLoading } = useGetMe();
  const { data: apiKeys, isLoading: keysLoading } = useListApiKeys();
  
  const createKeyMutation = useCreateApiKey({
    mutation: {
      onSuccess: () => {
        toast({ title: "API Key created" });
        setNewKeyName("");
        queryClient.invalidateQueries({ queryKey: getListApiKeysQueryKey() });
      },
      onError: (error: any) => {
        toast({ title: "Error creating key", description: error.error || "Unknown error", variant: "destructive" });
      }
    }
  });

  const revokeKeyMutation = useRevokeApiKey({
    mutation: {
      onSuccess: () => {
        toast({ title: "API Key revoked" });
        queryClient.invalidateQueries({ queryKey: getListApiKeysQueryKey() });
      }
    }
  });

  const handleCreateKey = () => {
    if (!newKeyName.trim()) return;
    createKeyMutation.mutate({ data: { name: newKeyName } });
  };

  const handleRevokeKey = (id: string) => {
    revokeKeyMutation.mutate({ keyId: id });
  };

  // Mock data since API is missing usage endpoints in reality
  const mockUsageSummary = {
    totalRequests: 1420,
    includedRequests: 700,
    overageRequests: 720,
    overageCostKrw: 36000,
  };

  const mockUsageHistory = Array.from({ length: 30 }).map((_, i) => ({
    date: new Date(Date.now() - (29 - i) * 86400000).toISOString().split('T')[0],
    count: Math.floor(Math.random() * 100) + 10,
  }));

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
        {/* Sidebar */}
        <aside className="w-64 border-r border-border bg-muted/20 p-6 hidden md:block">
          <div className="space-y-1">
            <button 
              onClick={() => setActiveTab("overview")}
              className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors ${activeTab === "overview" ? "bg-primary text-primary-foreground" : "hover:bg-muted text-muted-foreground hover:text-foreground"}`}
            >
              <Activity className="h-4 w-4" /> Overview
            </button>
            <button 
              onClick={() => setActiveTab("apikeys")}
              className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors ${activeTab === "apikeys" ? "bg-primary text-primary-foreground" : "hover:bg-muted text-muted-foreground hover:text-foreground"}`}
            >
              <Key className="h-4 w-4" /> API Keys
            </button>
            <button 
              onClick={() => setActiveTab("settings")}
              className={`flex w-full items-center gap-3 rounded-md px-3 py-2 text-sm font-medium transition-colors ${activeTab === "settings" ? "bg-primary text-primary-foreground" : "hover:bg-muted text-muted-foreground hover:text-foreground"}`}
            >
              <Settings className="h-4 w-4" /> Settings
            </button>
          </div>
        </aside>

        {/* Main Content */}
        <main className="flex-1 p-6 md:p-8 overflow-y-auto">
          <div className="max-w-5xl mx-auto space-y-8">
            <header className="flex items-center justify-between">
              <div>
                <h1 className="text-3xl font-bold tracking-tight">Dashboard</h1>
                <p className="text-muted-foreground mt-1">Welcome back, {user?.name} from {user?.company}</p>
              </div>
            </header>

            {activeTab === "overview" && (
              <>
                <div className="grid gap-4 md:grid-cols-2 lg:grid-cols-4">
                  <Card>
                    <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                      <CardTitle className="text-sm font-medium">Total Requests</CardTitle>
                      <Activity className="h-4 w-4 text-muted-foreground" />
                    </CardHeader>
                    <CardContent>
                      <div className="text-2xl font-bold">{mockUsageSummary.totalRequests.toLocaleString()}</div>
                      <p className="text-xs text-muted-foreground">This billing cycle</p>
                    </CardContent>
                  </Card>
                  <Card>
                    <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                      <CardTitle className="text-sm font-medium">Current Plan</CardTitle>
                      <Shield className="h-4 w-4 text-muted-foreground" />
                    </CardHeader>
                    <CardContent>
                      <div className="text-2xl font-bold capitalize">{user?.plan || "Free"}</div>
                      <p className="text-xs text-muted-foreground">{mockUsageSummary.includedRequests} reqs included</p>
                    </CardContent>
                  </Card>
                  <Card>
                    <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                      <CardTitle className="text-sm font-medium">Overage</CardTitle>
                      <Activity className="h-4 w-4 text-muted-foreground" />
                    </CardHeader>
                    <CardContent>
                      <div className="text-2xl font-bold">{mockUsageSummary.overageRequests.toLocaleString()}</div>
                      <p className="text-xs text-muted-foreground">Requests over limit</p>
                    </CardContent>
                  </Card>
                  <Card>
                    <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
                      <CardTitle className="text-sm font-medium">Est. Overage Cost</CardTitle>
                      <Activity className="h-4 w-4 text-muted-foreground" />
                    </CardHeader>
                    <CardContent>
                      <div className="text-2xl font-bold text-destructive">₩{mockUsageSummary.overageCostKrw.toLocaleString()}</div>
                      <p className="text-xs text-muted-foreground">Will be billed next month</p>
                    </CardContent>
                  </Card>
                </div>

                <Card>
                  <CardHeader>
                    <CardTitle>Usage History (30 Days)</CardTitle>
                    <CardDescription>Daily verification volume</CardDescription>
                  </CardHeader>
                  <CardContent className="pl-0">
                    <div className="h-[300px] w-full mt-4">
                      <ResponsiveContainer width="100%" height="100%">
                        <BarChart data={mockUsageHistory}>
                          <XAxis 
                            dataKey="date" 
                            stroke="#888888" 
                            fontSize={12} 
                            tickLine={false} 
                            axisLine={false}
                            tickFormatter={(value) => value.slice(5)} // MM-DD
                          />
                          <YAxis 
                            stroke="#888888" 
                            fontSize={12} 
                            tickLine={false} 
                            axisLine={false}
                          />
                          <Tooltip 
                            cursor={{fill: 'rgba(0,0,0,0.1)'}} 
                            contentStyle={{ borderRadius: '8px', border: '1px solid var(--border)', backgroundColor: 'var(--card)' }}
                          />
                          <Bar dataKey="count" fill="hsl(var(--primary))" radius={[4, 4, 0, 0]} />
                        </BarChart>
                      </ResponsiveContainer>
                    </div>
                  </CardContent>
                </Card>
              </>
            )}

            {activeTab === "apikeys" && (
              <div className="space-y-6">
                <Card>
                  <CardHeader>
                    <CardTitle>Create API Key</CardTitle>
                    <CardDescription>Generate a new key for a specific environment or application.</CardDescription>
                  </CardHeader>
                  <CardContent>
                    <div className="flex gap-4">
                      <Input 
                        placeholder="e.g. Production Mobile App" 
                        value={newKeyName}
                        onChange={(e) => setNewKeyName(e.target.value)}
                        className="max-w-sm"
                      />
                      <Button onClick={handleCreateKey} disabled={createKeyMutation.isPending || !newKeyName.trim()}>
                        {createKeyMutation.isPending ? <Loader2 className="h-4 w-4 animate-spin mr-2"/> : <Plus className="h-4 w-4 mr-2"/>}
                        Generate Key
                      </Button>
                    </div>
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle>Active API Keys</CardTitle>
                    <CardDescription>Never share your API keys or commit them to version control.</CardDescription>
                  </CardHeader>
                  <CardContent>
                    {keysLoading ? (
                      <div className="flex justify-center p-8"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
                    ) : apiKeys?.length === 0 ? (
                      <div className="text-center p-8 border border-dashed rounded-lg bg-muted/20">
                        <Key className="h-8 w-8 text-muted-foreground mx-auto mb-3" />
                        <p className="text-muted-foreground">No API keys found. Create one to get started.</p>
                      </div>
                    ) : (
                      <div className="border rounded-lg overflow-hidden">
                        <table className="w-full text-sm text-left">
                          <thead className="bg-muted/50 text-muted-foreground">
                            <tr>
                              <th className="px-4 py-3 font-medium">Name</th>
                              <th className="px-4 py-3 font-medium">Key Prefix</th>
                              <th className="px-4 py-3 font-medium">Created</th>
                              <th className="px-4 py-3 font-medium">Last Used</th>
                              <th className="px-4 py-3 font-medium text-right">Actions</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-border bg-card">
                            {apiKeys?.map((key) => (
                              <tr key={key.id}>
                                <td className="px-4 py-3 font-medium">{key.name}</td>
                                <td className="px-4 py-3 font-mono text-muted-foreground">{key.prefix}••••••••</td>
                                <td className="px-4 py-3 text-muted-foreground">{new Date(key.createdAt).toLocaleDateString()}</td>
                                <td className="px-4 py-3 text-muted-foreground">{key.lastUsedAt ? new Date(key.lastUsedAt).toLocaleDateString() : 'Never'}</td>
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

            {activeTab === "settings" && (
              <Card>
                <CardHeader>
                  <CardTitle>Account Settings</CardTitle>
                  <CardDescription>Manage your account profile and preferences.</CardDescription>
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
                      <label className="text-sm font-medium">Company</label>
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
