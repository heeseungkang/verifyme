import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Layout } from "@/components/layout/layout";
import { ShieldCheck, Smartphone, Mail, Code2, Zap, Lock, Server, FileText } from "lucide-react";
import { SiReact, SiPython, SiNodedotjs, SiGo } from "react-icons/si";
import { NaverLoginButton } from "@/components/naver-login-button";

export default function Landing() {
  return (
    <Layout>
      {/* 히어로 섹션 */}
      <section className="relative overflow-hidden bg-background pt-24 pb-32 md:pt-32 md:pb-40">
        <div className="absolute inset-0 bg-[linear-gradient(to_right,#80808012_1px,transparent_1px),linear-gradient(to_bottom,#80808012_1px,transparent_1px)] bg-[size:24px_24px]"></div>
        <div className="container relative mx-auto max-w-screen-xl px-4 text-center">
          <div className="mx-auto max-w-3xl">
            <div className="inline-flex items-center gap-2 rounded-full border border-primary/30 bg-primary/5 px-4 py-1.5 text-sm font-medium text-primary mb-6">
              <FileText className="h-4 w-4 flex-shrink-0" />
              특허출원 기술로 서비스가 제공됩니다
            </div>
            <h1 className="mb-6 text-4xl font-extrabold tracking-tight text-foreground sm:text-5xl md:text-6xl">
              <span className="block text-primary mb-2">본인인증의 새로운 표준</span>
              개발자 친화적 본인인증 API
            </h1>
            <p className="mb-10 text-lg text-muted-foreground md:text-xl">
              ActiveX·SOAP 없이 REST API 하나로 통신사, SMS, 이메일 인증을 몇 분 안에 연동하세요.
              한국 스타트업과 엔터프라이즈를 위해 설계된 현대적인 본인인증 플랫폼입니다.
            </p>
            <div className="flex flex-col sm:flex-row justify-center gap-4">
              <Link href="/signup">
                <Button size="lg" className="w-full sm:w-auto text-base h-12 px-8" data-testid="button-hero-signup">
                  무료로 시작하기
                </Button>
              </Link>
              <Link href="/docs">
                <Button variant="outline" size="lg" className="w-full sm:w-auto text-base h-12 px-8" data-testid="button-hero-docs">
                  API 문서 보기
                </Button>
              </Link>
            </div>
            <div className="mx-auto mt-4 max-w-xs">
              <NaverLoginButton label="네이버로 3초만에 시작하기" />
            </div>
          </div>
        </div>
      </section>

      {/* 신뢰 섹션 */}
      <section className="border-y border-border/40 bg-muted/30 py-10">
        <div className="container mx-auto max-w-screen-xl px-4 text-center">
          <p className="mb-6 text-sm font-medium text-muted-foreground uppercase tracking-widest">다양한 기업이 신뢰하는 서비스</p>
          <div className="flex flex-wrap justify-center gap-8 md:gap-16 opacity-50 grayscale">
            <div className="flex items-center gap-2 font-bold text-xl"><Zap className="w-6 h-6" /> TechCorp</div>
            <div className="flex items-center gap-2 font-bold text-xl"><Server className="w-6 h-6" /> DataFlow</div>
            <div className="flex items-center gap-2 font-bold text-xl"><Code2 className="w-6 h-6" /> DevSync</div>
            <div className="flex items-center gap-2 font-bold text-xl"><ShieldCheck className="w-6 h-6" /> SecureNet</div>
          </div>
        </div>
      </section>

      {/* 인증 방식 섹션 */}
      <section className="py-24 bg-background">
        <div className="container mx-auto max-w-screen-xl px-4">
          <div className="mb-16 text-center">
            <h2 className="text-3xl font-bold tracking-tight text-foreground sm:text-4xl mb-4">3가지 인증 방식</h2>
            <p className="text-lg text-muted-foreground max-w-2xl mx-auto">
              서비스 성격과 보안 수준에 맞는 인증 방식을 선택하세요.
            </p>
            <p className="mt-3 inline-flex items-center gap-1.5 text-sm font-medium text-primary">
              <FileText className="h-3.5 w-3.5" />
              특허출원 기술로 서비스가 제공됩니다
            </p>
          </div>
          <div className="grid gap-8 md:grid-cols-3">
            <Card className="bg-card">
              <CardHeader>
                <Smartphone className="w-10 h-10 text-primary mb-4" />
                <CardTitle>통신사 본인인증</CardTitle>
                <CardDescription>KT · SKT · LG U+ (PASS 앱)</CardDescription>
              </CardHeader>
              <CardContent>
                <p className="text-muted-foreground mb-4">
                  가장 높은 신뢰도. KT·SKT·LG U+ 통신사 연동으로 실명 및 본인 여부를 직접 검증합니다.
                </p>
                <ul className="space-y-2 text-sm">
                  <li className="flex items-center gap-2"><CheckIcon /> 법적 실명 인증</li>
                  <li className="flex items-center gap-2"><CheckIcon /> 중복 계정 방지</li>
                  <li className="flex items-center gap-2"><CheckIcon /> 프리미엄 플랜 제공</li>
                </ul>
              </CardContent>
            </Card>
            <Card className="bg-card">
              <CardHeader>
                <Mail className="w-10 h-10 text-primary mb-4" />
                <CardTitle>SMS 인증</CardTitle>
                <CardDescription>문자 메시지 기반 인증</CardDescription>
              </CardHeader>
              <CardContent>
                <p className="text-muted-foreground mb-4">
                  빠르고 익숙한 방식. 4자리 OTP를 사용자 휴대폰으로 발송하여 본인 소유 여부를 확인합니다.
                </p>
                <ul className="space-y-2 text-sm">
                  <li className="flex items-center gap-2"><CheckIcon /> 국내외 전 번호 지원</li>
                  <li className="flex items-center gap-2"><CheckIcon /> 낮은 이탈률</li>
                  <li className="flex items-center gap-2"><CheckIcon /> 모든 플랜 무료 제공</li>
                </ul>
              </CardContent>
            </Card>
            <Card className="bg-card">
              <CardHeader>
                <Lock className="w-10 h-10 text-primary mb-4" />
                <CardTitle>이메일 인증</CardTitle>
                <CardDescription>통신사 이메일 기반 인증</CardDescription>
              </CardHeader>
              <CardContent>
                <p className="text-muted-foreground mb-4">
                  통신사 전용 이메일 주소(예: 번호@7.co.kr)로 발신 여부를 확인해 휴대폰 소유를 검증합니다.
                </p>
                <ul className="space-y-2 text-sm">
                  <li className="flex items-center gap-2"><CheckIcon /> 사용자 비용 없음</li>
                  <li className="flex items-center gap-2"><CheckIcon /> 매끄러운 UX</li>
                  <li className="flex items-center gap-2"><CheckIcon /> 모든 플랜 무료 제공</li>
                </ul>
              </CardContent>
            </Card>
          </div>
        </div>
      </section>

      {/* 코드 예시 섹션 */}
      <section className="py-24 bg-muted/30 border-y border-border/40">
        <div className="container mx-auto max-w-screen-xl px-4">
          <div className="grid lg:grid-cols-2 gap-16 items-center">
            <div>
              <h2 className="text-3xl font-bold tracking-tight text-foreground sm:text-4xl mb-4">개발자를 위해 만들었습니다</h2>
              <p className="text-lg text-muted-foreground mb-8">
                수개월의 SOAP 연동, VPN 설정, ActiveX 모듈 설치 없이 표준 REST API와 JSON으로 바로 시작하세요.
                완전한 문서와 SDK로 빠르게 연동할 수 있습니다.
              </p>
              <div className="flex gap-4 mb-8">
                <div className="flex items-center justify-center w-12 h-12 rounded-lg bg-background border border-border">
                  <SiNodedotjs className="w-6 h-6 text-foreground" />
                </div>
                <div className="flex items-center justify-center w-12 h-12 rounded-lg bg-background border border-border">
                  <SiPython className="w-6 h-6 text-foreground" />
                </div>
                <div className="flex items-center justify-center w-12 h-12 rounded-lg bg-background border border-border">
                  <SiGo className="w-6 h-6 text-foreground" />
                </div>
                <div className="flex items-center justify-center w-12 h-12 rounded-lg bg-background border border-border">
                  <SiReact className="w-6 h-6 text-foreground" />
                </div>
              </div>
              <Link href="/docs">
                <Button variant="link" className="px-0 text-primary" data-testid="link-read-docs">
                  API 레퍼런스 보기 →
                </Button>
              </Link>
            </div>
            <div className="relative rounded-xl overflow-hidden border border-border/50 bg-[#0d1117] shadow-2xl">
              <div className="flex items-center px-4 py-3 bg-[#161b22] border-b border-[#30363d]">
                <div className="flex gap-2">
                  <div className="w-3 h-3 rounded-full bg-[#ff5f56]"></div>
                  <div className="w-3 h-3 rounded-full bg-[#ffbd2e]"></div>
                  <div className="w-3 h-3 rounded-full bg-[#27c93f]"></div>
                </div>
                <div className="ml-4 text-xs font-mono text-[#8b949e]">verify.js</div>
              </div>
              <div className="p-6 overflow-x-auto text-sm font-mono text-[#c9d1d9] leading-relaxed">
                <pre>
                  <code>
                    <span className="text-[#ff7b72]">import</span> {'{ Verifyme }'} <span className="text-[#ff7b72]">from</span> <span className="text-[#a5d6ff]">'@verifyme/node'</span>;<br /><br />
                    <span className="text-[#ff7b72]">const</span> client = <span className="text-[#ff7b72]">new</span> <span className="text-[#d2a8ff]">Verifyme</span>(process.env.<span className="text-[#79c0ff]">VERIFYME_KEY</span>);<br /><br />
                    <span className="text-[#8b949e]">// 통신사 인증 요청</span><br />
                    <span className="text-[#ff7b72]">const</span> session = <span className="text-[#ff7b72]">await</span> client.carrier.<span className="text-[#d2a8ff]">request</span>({'{'}<br />
                    {'  '}phone: <span className="text-[#a5d6ff]">"01012345678"</span>,<br />
                    {'  '}carrier: <span className="text-[#a5d6ff]">"SKT"</span>,<br />
                    {'  '}name: <span className="text-[#a5d6ff]">"홍길동"</span>,<br />
                    {'  '}birthdate: <span className="text-[#a5d6ff]">"900101"</span><br />
                    {'}'});<br /><br />
                    <span className="text-[#8b949e]">// 수신한 OTP 검증</span><br />
                    <span className="text-[#ff7b72]">const</span> result = <span className="text-[#ff7b72]">await</span> client.carrier.<span className="text-[#d2a8ff]">verify</span>({'{'}<br />
                    {'  '}sessionId: session.id,<br />
                    {'  '}code: <span className="text-[#a5d6ff]">"123456"</span><br />
                    {'}'});
                  </code>
                </pre>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* 요금제 섹션 */}
      <section id="pricing" className="py-24 bg-background">
        <div className="container mx-auto max-w-screen-xl px-4">
          <div className="mb-16 text-center">
            <h2 className="text-3xl font-bold tracking-tight text-foreground sm:text-4xl mb-4">투명한 요금제</h2>
            <p className="text-lg text-muted-foreground max-w-2xl mx-auto">
              SMS·이메일 인증은 모든 플랜에서 무료입니다. 통신사 본인인증 건수만 과금됩니다.
            </p>
          </div>
          <div className="grid md:grid-cols-3 gap-8 max-w-5xl mx-auto">
            <Card className="bg-card">
              <CardHeader>
                <CardTitle className="text-xl">스타터</CardTitle>
                <CardDescription>초기 스타트업에 적합</CardDescription>
                <div className="mt-4 flex items-baseline text-4xl font-extrabold">
                  $10
                  <span className="ml-1 text-xl font-medium text-muted-foreground">/월</span>
                </div>
              </CardHeader>
              <CardContent>
                <ul className="space-y-4 text-sm mb-8">
                  <li className="flex items-center justify-between">
                    <span className="text-muted-foreground">기본 제공 건수</span>
                    <span className="font-semibold text-foreground">220건</span>
                  </li>
                  <li className="flex items-center justify-between">
                    <span className="text-muted-foreground">초과 요금</span>
                    <span className="font-semibold text-foreground">60원/건</span>
                  </li>
                  <li className="flex items-center justify-between">
                    <span className="text-muted-foreground">SMS / 이메일</span>
                    <span className="font-semibold text-foreground">무제한 무료</span>
                  </li>
                </ul>
                <Link href="/signup">
                  <Button className="w-full" variant="outline">무료 체험 시작</Button>
                </Link>
              </CardContent>
            </Card>

            <Card className="bg-card border-primary relative overflow-hidden">
              <div className="absolute top-0 right-0 bg-primary text-primary-foreground text-xs font-bold px-3 py-1 rounded-bl-lg">
                인기
              </div>
              <CardHeader>
                <CardTitle className="text-xl">그로스</CardTitle>
                <CardDescription>성장하는 서비스에 최적</CardDescription>
                <div className="mt-4 flex items-baseline text-4xl font-extrabold text-primary">
                  $20
                  <span className="ml-1 text-xl font-medium text-muted-foreground">/월</span>
                </div>
              </CardHeader>
              <CardContent>
                <ul className="space-y-4 text-sm mb-8">
                  <li className="flex items-center justify-between">
                    <span className="text-muted-foreground">기본 제공 건수</span>
                    <span className="font-semibold text-foreground">450건</span>
                  </li>
                  <li className="flex items-center justify-between">
                    <span className="text-muted-foreground">초과 요금</span>
                    <span className="font-semibold text-foreground">55원/건</span>
                  </li>
                  <li className="flex items-center justify-between">
                    <span className="text-muted-foreground">SMS / 이메일</span>
                    <span className="font-semibold text-foreground">무제한 무료</span>
                  </li>
                </ul>
                <Link href="/signup">
                  <Button className="w-full" variant="default">시작하기</Button>
                </Link>
              </CardContent>
            </Card>

            <Card className="bg-card">
              <CardHeader>
                <CardTitle className="text-xl">스케일</CardTitle>
                <CardDescription>대규모 트래픽 처리</CardDescription>
                <div className="mt-4 flex items-baseline text-4xl font-extrabold">
                  $30
                  <span className="ml-1 text-xl font-medium text-muted-foreground">/월</span>
                </div>
              </CardHeader>
              <CardContent>
                <ul className="space-y-4 text-sm mb-8">
                  <li className="flex items-center justify-between">
                    <span className="text-muted-foreground">기본 제공 건수</span>
                    <span className="font-semibold text-foreground">700건</span>
                  </li>
                  <li className="flex items-center justify-between">
                    <span className="text-muted-foreground">초과 요금</span>
                    <span className="font-semibold text-foreground">50원/건</span>
                  </li>
                  <li className="flex items-center justify-between">
                    <span className="text-muted-foreground">SMS / 이메일</span>
                    <span className="font-semibold text-foreground">무제한 무료</span>
                  </li>
                </ul>
                <Link href="/signup">
                  <Button className="w-full" variant="outline">영업팀 문의</Button>
                </Link>
              </CardContent>
            </Card>
          </div>
        </div>
      </section>

      {/* CTA 섹션 */}
      <section className="py-24 bg-primary text-primary-foreground">
        <div className="container mx-auto max-w-screen-xl px-4 text-center">
          <h2 className="text-3xl font-bold tracking-tight sm:text-4xl mb-6">지금 바로 본인인증을 도입하세요</h2>
          <p className="text-lg text-primary-foreground/80 max-w-2xl mx-auto mb-6">
            수백 명의 한국 개발자들이 Verifyme.kr로 안전한 서비스를 구축하고 있습니다.
            계정을 만들면 즉시 API 키를 발급받을 수 있습니다.
          </p>
          <p className="inline-flex items-center gap-2 rounded-full bg-white/10 border border-white/20 px-4 py-1.5 text-sm font-medium text-primary-foreground mb-8">
            <FileText className="h-4 w-4" />
            특허출원 기술로 서비스가 제공됩니다
          </p>
          <br />
          <Link href="/signup">
            <Button size="lg" variant="secondary" className="text-base h-12 px-8 font-semibold text-primary" data-testid="button-cta-signup">
              무료 계정 만들기
            </Button>
          </Link>
        </div>
      </section>
    </Layout>
  );
}

function CheckIcon() {
  return (
    <svg className="w-4 h-4 text-primary" fill="none" viewBox="0 0 24 24" stroke="currentColor">
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5 13l4 4L19 7" />
    </svg>
  );
}
