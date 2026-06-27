import { useState, useEffect } from "react";
import { Link, useLocation } from "wouter";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Layout } from "@/components/layout/layout";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { ShieldCheck, Loader2, CheckCircle2, XCircle } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { getBaseUrl } from "@/lib/api";

const formSchema = z
  .object({
    password: z.string().min(8, { message: "비밀번호는 8자 이상이어야 합니다." }),
    confirmPassword: z.string(),
  })
  .refine((d) => d.password === d.confirmPassword, {
    message: "비밀번호가 일치하지 않습니다.",
    path: ["confirmPassword"],
  });

type Status = "idle" | "loading" | "success" | "error";

export default function ResetPassword() {
  const [, navigate] = useLocation();
  const { toast } = useToast();
  const [status, setStatus] = useState<Status>("idle");
  const [errorMsg, setErrorMsg] = useState("");

  const token = new URLSearchParams(window.location.search).get("token") ?? "";

  useEffect(() => {
    if (!token) {
      setStatus("error");
      setErrorMsg("유효하지 않은 링크입니다. 비밀번호 찾기를 다시 시도해 주세요.");
    }
  }, [token]);

  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: { password: "", confirmPassword: "" },
  });

  async function onSubmit(values: z.infer<typeof formSchema>) {
    setStatus("loading");
    try {
      const res = await fetch(`${getBaseUrl()}/auth/reset-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, password: values.password }),
      });
      const data = (await res.json()) as { error?: string };
      if (!res.ok) {
        setStatus("error");
        setErrorMsg(data.error ?? "비밀번호 재설정에 실패했습니다.");
      } else {
        setStatus("success");
        toast({ title: "비밀번호가 변경되었습니다", description: "새 비밀번호로 로그인해 주세요." });
        setTimeout(() => navigate("/login"), 2500);
      }
    } catch {
      setStatus("error");
      setErrorMsg("서버 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.");
    }
  }

  return (
    <Layout>
      <div className="flex min-h-[calc(100vh-4rem)] items-center justify-center p-4">
        <div className="w-full max-w-md space-y-8">
          <div className="text-center">
            <ShieldCheck className="mx-auto h-12 w-12 text-primary" />
            <h2 className="mt-6 text-3xl font-extrabold text-foreground">새 비밀번호 설정</h2>
            <p className="mt-2 text-sm text-muted-foreground">8자 이상의 새 비밀번호를 입력해 주세요</p>
          </div>

          <div className="mt-8 bg-card border shadow-sm rounded-xl p-6 sm:p-8">
            {status === "success" ? (
              <div className="text-center space-y-4">
                <CheckCircle2 className="mx-auto h-12 w-12 text-green-500" />
                <h3 className="text-lg font-semibold text-foreground">비밀번호가 변경되었습니다</h3>
                <p className="text-sm text-muted-foreground">잠시 후 로그인 페이지로 이동합니다...</p>
              </div>
            ) : status === "error" && !token ? (
              <div className="text-center space-y-4">
                <XCircle className="mx-auto h-12 w-12 text-destructive" />
                <h3 className="text-lg font-semibold text-foreground">링크가 유효하지 않습니다</h3>
                <p className="text-sm text-muted-foreground">{errorMsg}</p>
                <Button asChild variant="outline" className="w-full">
                  <Link href="/forgot-password">비밀번호 찾기 다시 시도</Link>
                </Button>
              </div>
            ) : (
              <Form {...form}>
                <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
                  {status === "error" && (
                    <div className="flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 p-3">
                      <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                      <p className="text-sm text-destructive">{errorMsg}</p>
                    </div>
                  )}
                  <FormField
                    control={form.control}
                    name="password"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>새 비밀번호</FormLabel>
                        <FormControl>
                          <Input type="password" placeholder="8자 이상" autoComplete="new-password" {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <FormField
                    control={form.control}
                    name="confirmPassword"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>비밀번호 확인</FormLabel>
                        <FormControl>
                          <Input type="password" placeholder="비밀번호 재입력" autoComplete="new-password" {...field} />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <Button
                    type="submit"
                    className="w-full h-11 text-base font-semibold"
                    disabled={status === "loading"}
                  >
                    {status === "loading" && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    비밀번호 변경하기
                  </Button>
                </form>
              </Form>
            )}
          </div>

          <p className="text-center text-sm text-muted-foreground">
            <Link href="/login" className="font-medium text-primary hover:text-primary/80">
              로그인으로 돌아가기
            </Link>
          </p>
        </div>
      </div>
    </Layout>
  );
}
