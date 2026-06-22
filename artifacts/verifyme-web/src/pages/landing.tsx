import { Link } from "wouter";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Layout } from "@/components/layout/layout";
import { ShieldCheck, Smartphone, Mail, Code2, Zap, Lock, Server } from "lucide-react";
import { SiReact, SiPython, SiNodedotjs, SiGo } from "react-icons/si";

export default function Landing() {
  return (
    <Layout>
      {/* Hero Section */}
      <section className="relative overflow-hidden bg-background pt-24 pb-32 md:pt-32 md:pb-40">
        <div className="absolute inset-0 bg-[linear-gradient(to_right,#80808012_1px,transparent_1px),linear-gradient(to_bottom,#80808012_1px,transparent_1px)] bg-[size:24px_24px]"></div>
        <div className="container relative mx-auto max-w-screen-xl px-4 text-center">
          <div className="mx-auto max-w-3xl">
            <h1 className="mb-6 text-4xl font-extrabold tracking-tight text-foreground sm:text-5xl md:text-6xl">
              <span className="block text-primary mb-2">본인인증의 새로운 표준</span>
              Developer-First Identity Verification
            </h1>
            <p className="mb-10 text-lg text-muted-foreground md:text-xl">
              A reliable, cost-effective alternative to legacy providers. Integrate carrier, SMS, and email verification in minutes with our modern API. Built for Korean startups and enterprises.
            </p>
            <div className="flex flex-col sm:flex-row justify-center gap-4">
              <Link href="/signup">
                <Button size="lg" className="w-full sm:w-auto text-base h-12 px-8" data-testid="button-hero-signup">
                  Get API Key
                </Button>
              </Link>
              <Link href="/docs">
                <Button variant="outline" size="lg" className="w-full sm:w-auto text-base h-12 px-8" data-testid="button-hero-docs">
                  Read Documentation
                </Button>
              </Link>
            </div>
          </div>
        </div>
      </section>

      {/* Logos Section */}
      <section className="border-y border-border/40 bg-muted/30 py-10">
        <div className="container mx-auto max-w-screen-xl px-4 text-center">
          <p className="mb-6 text-sm font-medium text-muted-foreground uppercase tracking-widest">Trusted by forward-thinking teams</p>
          <div className="flex flex-wrap justify-center gap-8 md:gap-16 opacity-50 grayscale">
            {/* Placeholders for logos */}
            <div className="flex items-center gap-2 font-bold text-xl"><Zap className="w-6 h-6"/> TechCorp</div>
            <div className="flex items-center gap-2 font-bold text-xl"><Server className="w-6 h-6"/> DataFlow</div>
            <div className="flex items-center gap-2 font-bold text-xl"><Code2 className="w-6 h-6"/> DevSync</div>
            <div className="flex items-center gap-2 font-bold text-xl"><ShieldCheck className="w-6 h-6"/> SecureNet</div>
          </div>
        </div>
      </section>

      {/* Methods Section */}
      <section className="py-24 bg-background">
        <div className="container mx-auto max-w-screen-xl px-4">
          <div className="mb-16 text-center">
            <h2 className="text-3xl font-bold tracking-tight text-foreground sm:text-4xl mb-4">Three ways to verify</h2>
            <p className="text-lg text-muted-foreground max-w-2xl mx-auto">
              Choose the right level of friction and security for your specific use case.
            </p>
          </div>
          <div className="grid gap-8 md:grid-cols-3">
            <Card className="bg-card">
              <CardHeader>
                <Smartphone className="w-10 h-10 text-primary mb-4" />
                <CardTitle>Carrier Automation</CardTitle>
                <CardDescription>통신사 본인인증 (PASS)</CardDescription>
              </CardHeader>
              <CardContent>
                <p className="text-muted-foreground mb-4">
                  The highest level of assurance. Direct integration with KT, SKT, and LG U+ to verify the user's real identity against carrier records.
                </p>
                <ul className="space-y-2 text-sm">
                  <li className="flex items-center gap-2"><CheckIcon /> Legal identity verified</li>
                  <li className="flex items-center gap-2"><CheckIcon /> Prevents duplicate accounts</li>
                  <li className="flex items-center gap-2"><CheckIcon /> Premium tier</li>
                </ul>
              </CardContent>
            </Card>
            <Card className="bg-card">
              <CardHeader>
                <Mail className="w-10 h-10 text-primary mb-4" />
                <CardTitle>SMS Verification</CardTitle>
                <CardDescription>문자 인증</CardDescription>
              </CardHeader>
              <CardContent>
                <p className="text-muted-foreground mb-4">
                  Fast and familiar. Send a 6-digit OTP to the user's phone number. Perfect for simple login flows and basic sybil resistance.
                </p>
                <ul className="space-y-2 text-sm">
                  <li className="flex items-center gap-2"><CheckIcon /> Global coverage</li>
                  <li className="flex items-center gap-2"><CheckIcon /> Low friction</li>
                  <li className="flex items-center gap-2"><CheckIcon /> Free tier included</li>
                </ul>
              </CardContent>
            </Card>
            <Card className="bg-card">
              <CardHeader>
                <Lock className="w-10 h-10 text-primary mb-4" />
                <CardTitle>Email Verification</CardTitle>
                <CardDescription>이메일 인증</CardDescription>
              </CardHeader>
              <CardContent>
                <p className="text-muted-foreground mb-4">
                  Verify ownership of an email address via magic link or OTP. Useful as a fallback or secondary factor.
                </p>
                <ul className="space-y-2 text-sm">
                  <li className="flex items-center gap-2"><CheckIcon /> Zero user cost</li>
                  <li className="flex items-center gap-2"><CheckIcon /> Seamless UX</li>
                  <li className="flex items-center gap-2"><CheckIcon /> Free tier included</li>
                </ul>
              </CardContent>
            </Card>
          </div>
        </div>
      </section>

      {/* Code Section */}
      <section className="py-24 bg-muted/30 border-y border-border/40">
        <div className="container mx-auto max-w-screen-xl px-4">
          <div className="grid lg:grid-cols-2 gap-16 items-center">
            <div>
              <h2 className="text-3xl font-bold tracking-tight text-foreground sm:text-4xl mb-4">Built for developers</h2>
              <p className="text-lg text-muted-foreground mb-8">
                Skip the months of legacy SOAP integration, VPN setup, and ActiveX modules. Our REST API is intuitive, fully documented, and uses standard JSON.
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
                  Explore API Reference &rarr;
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
                    <span className="text-[#ff7b72]">import</span> {'{ Verifyme }'} <span className="text-[#ff7b72]">from</span> <span className="text-[#a5d6ff]">'@verifyme/node'</span>;<br/><br/>
                    <span className="text-[#ff7b72]">const</span> client = <span className="text-[#ff7b72]">new</span> <span className="text-[#d2a8ff]">Verifyme</span>(process.env.<span className="text-[#79c0ff]">VERIFYME_KEY</span>);<br/><br/>
                    <span className="text-[#8b949e]">// Trigger a carrier verification</span><br/>
                    <span className="text-[#ff7b72]">const</span> session = <span className="text-[#ff7b72]">await</span> client.carrier.<span className="text-[#d2a8ff]">request</span>({'{'}<br/>
                    {'  '}phone: <span className="text-[#a5d6ff]">"01012345678"</span>,<br/>
                    {'  '}carrier: <span className="text-[#a5d6ff]">"SKT"</span>,<br/>
                    {'  '}name: <span className="text-[#a5d6ff]">"홍길동"</span>,<br/>
                    {'  '}birthdate: <span className="text-[#a5d6ff]">"900101"</span><br/>
                    {'}'});<br/><br/>
                    <span className="text-[#8b949e]">// Verify the received OTP</span><br/>
                    <span className="text-[#ff7b72]">const</span> result = <span className="text-[#ff7b72]">await</span> client.carrier.<span className="text-[#d2a8ff]">verify</span>({'{'}<br/>
                    {'  '}sessionId: session.id,<br/>
                    {'  '}code: <span className="text-[#a5d6ff]">"123456"</span><br/>
                    {'}'});
                  </code>
                </pre>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Pricing Section */}
      <section id="pricing" className="py-24 bg-background">
        <div className="container mx-auto max-w-screen-xl px-4">
          <div className="mb-16 text-center">
            <h2 className="text-3xl font-bold tracking-tight text-foreground sm:text-4xl mb-4">Transparent Pricing</h2>
            <p className="text-lg text-muted-foreground max-w-2xl mx-auto">
              SMS and Email verification are free for all plans. Pay only for premium carrier verification.
            </p>
          </div>
          <div className="grid md:grid-cols-3 gap-8 max-w-5xl mx-auto">
            <Card className="bg-card">
              <CardHeader>
                <CardTitle className="text-xl">Starter</CardTitle>
                <CardDescription>For early-stage startups</CardDescription>
                <div className="mt-4 flex items-baseline text-4xl font-extrabold">
                  $10
                  <span className="ml-1 text-xl font-medium text-muted-foreground">/mo</span>
                </div>
              </CardHeader>
              <CardContent>
                <ul className="space-y-4 text-sm mb-8">
                  <li className="flex items-center justify-between">
                    <span className="text-muted-foreground">Included requests</span>
                    <span className="font-semibold text-foreground">220건</span>
                  </li>
                  <li className="flex items-center justify-between">
                    <span className="text-muted-foreground">Overage</span>
                    <span className="font-semibold text-foreground">60원/req</span>
                  </li>
                  <li className="flex items-center justify-between">
                    <span className="text-muted-foreground">SMS / Email</span>
                    <span className="font-semibold text-foreground">Unlimited</span>
                  </li>
                </ul>
                <Link href="/signup">
                  <Button className="w-full" variant="outline">Start Free Trial</Button>
                </Link>
              </CardContent>
            </Card>
            
            <Card className="bg-card border-primary relative overflow-hidden">
              <div className="absolute top-0 right-0 bg-primary text-primary-foreground text-xs font-bold px-3 py-1 rounded-bl-lg">
                POPULAR
              </div>
              <CardHeader>
                <CardTitle className="text-xl">Growth</CardTitle>
                <CardDescription>For scaling applications</CardDescription>
                <div className="mt-4 flex items-baseline text-4xl font-extrabold text-primary">
                  $20
                  <span className="ml-1 text-xl font-medium text-muted-foreground">/mo</span>
                </div>
              </CardHeader>
              <CardContent>
                <ul className="space-y-4 text-sm mb-8">
                  <li className="flex items-center justify-between">
                    <span className="text-muted-foreground">Included requests</span>
                    <span className="font-semibold text-foreground">450건</span>
                  </li>
                  <li className="flex items-center justify-between">
                    <span className="text-muted-foreground">Overage</span>
                    <span className="font-semibold text-foreground">55원/req</span>
                  </li>
                  <li className="flex items-center justify-between">
                    <span className="text-muted-foreground">SMS / Email</span>
                    <span className="font-semibold text-foreground">Unlimited</span>
                  </li>
                </ul>
                <Link href="/signup">
                  <Button className="w-full" variant="default">Get Started</Button>
                </Link>
              </CardContent>
            </Card>
            
            <Card className="bg-card">
              <CardHeader>
                <CardTitle className="text-xl">Scale</CardTitle>
                <CardDescription>For high-volume platforms</CardDescription>
                <div className="mt-4 flex items-baseline text-4xl font-extrabold">
                  $30
                  <span className="ml-1 text-xl font-medium text-muted-foreground">/mo</span>
                </div>
              </CardHeader>
              <CardContent>
                <ul className="space-y-4 text-sm mb-8">
                  <li className="flex items-center justify-between">
                    <span className="text-muted-foreground">Included requests</span>
                    <span className="font-semibold text-foreground">700건</span>
                  </li>
                  <li className="flex items-center justify-between">
                    <span className="text-muted-foreground">Overage</span>
                    <span className="font-semibold text-foreground">50원/req</span>
                  </li>
                  <li className="flex items-center justify-between">
                    <span className="text-muted-foreground">SMS / Email</span>
                    <span className="font-semibold text-foreground">Unlimited</span>
                  </li>
                </ul>
                <Link href="/signup">
                  <Button className="w-full" variant="outline">Contact Sales</Button>
                </Link>
              </CardContent>
            </Card>
          </div>
        </div>
      </section>

      {/* CTA Section */}
      <section className="py-24 bg-primary text-primary-foreground">
        <div className="container mx-auto max-w-screen-xl px-4 text-center">
          <h2 className="text-3xl font-bold tracking-tight sm:text-4xl mb-6">Ready to ship better verification?</h2>
          <p className="text-lg text-primary-foreground/80 max-w-2xl mx-auto mb-10">
            Join hundreds of Korean developers building secure applications with Verifyme.kr. Create an account to get your API keys instantly.
          </p>
          <Link href="/signup">
            <Button size="lg" variant="secondary" className="text-base h-12 px-8 font-semibold text-primary" data-testid="button-cta-signup">
              Create Free Account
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
