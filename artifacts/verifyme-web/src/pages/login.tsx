import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Link, useLocation } from "wouter";
import { Layout } from "@/components/layout/layout";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { useLogin } from "@workspace/api-client-react";
import { useAuth } from "@/hooks/use-auth";
import { ShieldCheck, Loader2 } from "lucide-react";
import { useToast } from "@/hooks/use-toast";
import { NaverLoginButton } from "@/components/naver-login-button";
import { KakaoLoginButton } from "@/components/kakao-login-button";
import { useEffect } from "react";

const formSchema = z.object({
  email: z.string().email({ message: "올바른 이메일 주소를 입력해 주세요." }),
  password: z.string().min(1, { message: "비밀번호를 입력해 주세요." }),
});

const NAVER_ERROR_MESSAGES: Record<string, string> = {
  email_exists: "이미 이메일/비밀번호로 가입된 계정입니다. 해당 방식으로 로그인해 주세요.",
  invalid_state: "네이버 인증 요청이 만료되었습니다. 다시 시도해 주세요.",
  server_error: "네이버 로그인 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.",
};

const KAKAO_ERROR_MESSAGES: Record<string, string> = {
  email_exists: "이미 이메일/비밀번호로 가입된 계정입니다. 해당 방식으로 로그인해 주세요.",
  invalid_state: "카카오 인증 요청이 만료되었습니다. 다시 시도해 주세요.",
  server_error: "카카오 로그인 중 오류가 발생했습니다. 잠시 후 다시 시도해 주세요.",
};

export default function Login() {
  const [, setLocation] = useLocation();
  const { login: setAuthToken } = useAuth();
  const { toast } = useToast();

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const naverError = params.get("naver_error");
    const kakaoError = params.get("kakao_error");
    if (naverError || kakaoError) {
      window.history.replaceState({}, "", window.location.pathname);
      // Toaster의 리스너 구독이 마운트 시점 effect로 등록되는데, 이 effect가
      // 형제 컴포넌트보다 먼저 실행되어 toast()가 유실될 수 있다.
      // 다음 tick으로 미뤄 Toaster 구독이 끝난 뒤 호출되도록 한다.
      setTimeout(() => {
        if (naverError) {
          toast({
            title: "네이버 로그인 실패",
            description: NAVER_ERROR_MESSAGES[naverError] ?? "네이버 로그인 중 오류가 발생했습니다.",
            variant: "destructive",
          });
        } else if (kakaoError) {
          toast({
            title: "카카오 로그인 실패",
            description: KAKAO_ERROR_MESSAGES[kakaoError] ?? "카카오 로그인 중 오류가 발생했습니다.",
            variant: "destructive",
          });
        }
      }, 0);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const loginMutation = useLogin({
    mutation: {
      onSuccess: (data) => {
        setAuthToken(data.token);
        toast({
          title: "로그인 성공",
          description: "Verifyme.kr에 오신 것을 환영합니다.",
        });
        setLocation("/dashboard");
      },
      onError: (error) => {
        toast({
          title: "로그인 실패",
          description: (error as any)?.data?.error || "이메일 또는 비밀번호를 확인해 주세요.",
          variant: "destructive",
        });
      },
    },
  });

  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: { email: "", password: "" },
  });

  function onSubmit(values: z.infer<typeof formSchema>) {
    loginMutation.mutate({ data: values });
  }

  return (
    <Layout>
      <div className="flex min-h-[calc(100vh-4rem)] items-center justify-center p-4">
        <div className="w-full max-w-md space-y-8">
          <div className="text-center">
            <ShieldCheck className="mx-auto h-12 w-12 text-primary" />
            <h2 className="mt-6 text-3xl font-extrabold text-foreground">계정에 로그인</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              또는{" "}
              <Link href="/signup" className="font-medium text-primary hover:text-primary/80">
                새 계정 만들기
              </Link>
            </p>
          </div>

          <div className="mt-8 bg-card border shadow-sm rounded-xl p-6 sm:p-8">
            <Form {...form}>
              <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
                <FormField
                  control={form.control}
                  name="email"
                  render={({ field }) => (
                    <FormItem>
                      <FormLabel>이메일 주소</FormLabel>
                      <FormControl>
                        <Input placeholder="developer@company.com" {...field} data-testid="input-email" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <FormField
                  control={form.control}
                  name="password"
                  render={({ field }) => (
                    <FormItem>
                      <div className="flex items-center justify-between">
                        <FormLabel>비밀번호</FormLabel>
                        <Link href="/forgot-password" className="text-sm font-medium text-primary hover:text-primary/80">
                          비밀번호 찾기
                        </Link>
                      </div>
                      <FormControl>
                        <Input type="password" placeholder="••••••••" {...field} data-testid="input-password" />
                      </FormControl>
                      <FormMessage />
                    </FormItem>
                  )}
                />

                <Button
                  type="submit"
                  className="w-full h-11 text-base font-semibold"
                  disabled={loginMutation.isPending}
                  data-testid="button-submit-login"
                >
                  {loginMutation.isPending && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                  로그인
                </Button>

                <div className="relative py-2">
                  <div className="absolute inset-0 flex items-center">
                    <span className="w-full border-t border-border" />
                  </div>
                  <div className="relative flex justify-center text-xs uppercase">
                    <span className="bg-card px-2 text-muted-foreground">또는</span>
                  </div>
                </div>

                <NaverLoginButton label="네이버로 로그인" />
                <KakaoLoginButton label="카카오로 로그인" />
              </form>
            </Form>
          </div>
        </div>
      </div>
    </Layout>
  );
}
