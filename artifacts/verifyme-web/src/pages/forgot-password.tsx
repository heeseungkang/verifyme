import { useState } from "react";
import { Link } from "wouter";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Layout } from "@/components/layout/layout";
import { Button } from "@/components/ui/button";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Input } from "@/components/ui/input";
import { ShieldCheck, Loader2, ArrowLeft, MailCheck } from "lucide-react";
import { getBaseUrl } from "@/lib/api";

const formSchema = z.object({
  email: z.string().email({ message: "올바른 이메일 주소를 입력해 주세요." }),
});

export default function ForgotPassword() {
  const [sent, setSent] = useState(false);
  const [isLoading, setIsLoading] = useState(false);

  const form = useForm<z.infer<typeof formSchema>>({
    resolver: zodResolver(formSchema),
    defaultValues: { email: "" },
  });

  async function onSubmit(values: z.infer<typeof formSchema>) {
    setIsLoading(true);
    try {
      await fetch(`${getBaseUrl()}/auth/forgot-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: values.email }),
      });
      // 이메일 존재 여부와 무관하게 항상 성공 화면 표시 (열거 방지)
      setSent(true);
    } finally {
      setIsLoading(false);
    }
  }

  return (
    <Layout>
      <div className="flex min-h-[calc(100vh-4rem)] items-center justify-center p-4">
        <div className="w-full max-w-md space-y-8">
          <div className="text-center">
            <ShieldCheck className="mx-auto h-12 w-12 text-primary" />
            <h2 className="mt-6 text-3xl font-extrabold text-foreground">비밀번호 찾기</h2>
            <p className="mt-2 text-sm text-muted-foreground">
              가입한 이메일로 재설정 링크를 보내드립니다
            </p>
          </div>

          <div className="mt-8 bg-card border shadow-sm rounded-xl p-6 sm:p-8">
            {sent ? (
              <div className="text-center space-y-4">
                <MailCheck className="mx-auto h-12 w-12 text-green-500" />
                <h3 className="text-lg font-semibold text-foreground">이메일을 확인해 주세요</h3>
                <p className="text-sm text-muted-foreground leading-relaxed">
                  가입된 이메일 주소로 비밀번호 재설정 링크를 발송했습니다.
                  <br />
                  링크는 <strong>30분</strong> 후 만료됩니다.
                </p>
                <p className="text-xs text-muted-foreground">
                  메일이 오지 않으면 스팸함을 확인하거나 다시 시도해 주세요.
                </p>
                <Button
                  variant="outline"
                  className="w-full mt-2"
                  onClick={() => { setSent(false); form.reset(); }}
                >
                  다시 요청하기
                </Button>
              </div>
            ) : (
              <Form {...form}>
                <form onSubmit={form.handleSubmit(onSubmit)} className="space-y-6">
                  <FormField
                    control={form.control}
                    name="email"
                    render={({ field }) => (
                      <FormItem>
                        <FormLabel>이메일 주소</FormLabel>
                        <FormControl>
                          <Input
                            placeholder="가입 시 사용한 이메일"
                            type="email"
                            autoComplete="email"
                            {...field}
                          />
                        </FormControl>
                        <FormMessage />
                      </FormItem>
                    )}
                  />
                  <Button
                    type="submit"
                    className="w-full h-11 text-base font-semibold"
                    disabled={isLoading}
                  >
                    {isLoading && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
                    재설정 링크 보내기
                  </Button>
                </form>
              </Form>
            )}
          </div>

          <p className="text-center text-sm text-muted-foreground">
            <Link href="/login" className="inline-flex items-center gap-1 font-medium text-primary hover:text-primary/80">
              <ArrowLeft className="h-3.5 w-3.5" />
              로그인으로 돌아가기
            </Link>
          </p>
        </div>
      </div>
    </Layout>
  );
}
