import { Layout } from "@/components/layout/layout";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";

type HttpMethod = "GET" | "POST" | "DELETE";

const methodColors: Record<HttpMethod, string> = {
  POST: "bg-blue-500/10 text-blue-600 border border-blue-500/20",
  GET: "bg-emerald-500/10 text-emerald-600 border border-emerald-500/20",
  DELETE: "bg-red-500/10 text-red-600 border border-red-500/20",
};

function MethodBadge({ method }: { method: HttpMethod }) {
  return (
    <span className={`px-2 py-1 text-xs font-bold rounded font-mono ${methodColors[method]}`}>
      {method}
    </span>
  );
}

function CodeBlock({ code }: { code: string }) {
  return (
    <div className="rounded-md overflow-hidden border bg-[#0d1117]">
      <div className="p-4 overflow-x-auto text-sm font-mono text-[#c9d1d9]">
        <pre><code>{code.trim()}</code></pre>
      </div>
    </div>
  );
}

function ResponseBlock({ code }: { code: string }) {
  return (
    <div className="rounded-md overflow-hidden border bg-muted/30">
      <div className="px-4 py-2 border-b bg-muted/60 text-xs font-mono text-muted-foreground">
        Response 200 OK
      </div>
      <div className="p-4 overflow-x-auto text-sm font-mono text-foreground">
        <pre><code>{code.trim()}</code></pre>
      </div>
    </div>
  );
}

function ParamRow({
  field,
  type,
  required,
  desc,
}: {
  field: string;
  type: string;
  required?: boolean;
  desc: string;
}) {
  return (
    <tr className="border-b border-border last:border-0">
      <td className="px-4 py-3 font-mono text-sm">
        {field}
        {required && <span className="ml-1 text-red-500">*</span>}
      </td>
      <td className="px-4 py-3 text-sm text-muted-foreground">{type}</td>
      <td className="px-4 py-3 text-sm">{desc}</td>
    </tr>
  );
}

function CodeTabs({
  curl,
  js,
  python,
}: {
  curl: string;
  js: string;
  python: string;
}) {
  return (
    <Tabs defaultValue="curl">
      <TabsList className="mb-3">
        <TabsTrigger value="curl">cURL</TabsTrigger>
        <TabsTrigger value="js">Node.js</TabsTrigger>
        <TabsTrigger value="python">Python</TabsTrigger>
      </TabsList>
      <TabsContent value="curl">
        <CodeBlock code={curl} />
      </TabsContent>
      <TabsContent value="js">
        <CodeBlock code={js} />
      </TabsContent>
      <TabsContent value="python">
        <CodeBlock code={python} />
      </TabsContent>
    </Tabs>
  );
}

export default function Docs() {
  return (
    <Layout>
      <div className="container mx-auto max-w-screen-xl px-4 py-12 md:py-16 flex flex-col md:flex-row gap-12">
        {/* 사이드바 */}
        <aside className="w-full md:w-64 shrink-0">
          <div className="sticky top-24 space-y-8">
            <div>
              <h4 className="font-semibold mb-3 text-foreground text-xs uppercase tracking-wider text-muted-foreground">
                시작하기
              </h4>
              <ul className="space-y-2 text-sm text-muted-foreground">
                <li>
                  <a href="#authentication" className="hover:text-primary transition-colors">
                    인증
                  </a>
                </li>
                <li>
                  <a href="#errors" className="hover:text-primary transition-colors">
                    오류 코드
                  </a>
                </li>
              </ul>
            </div>
            <div>
              <h4 className="font-semibold mb-3 text-xs uppercase tracking-wider text-muted-foreground">
                통신사 본인인증
              </h4>
              <ul className="space-y-2 text-sm text-muted-foreground">
                <li>
                  <a href="#carrier-request" className="hover:text-primary transition-colors">
                    OTP 요청
                  </a>
                </li>
                <li>
                  <a href="#carrier-confirm" className="hover:text-primary transition-colors">
                    OTP 확인
                  </a>
                </li>
                <li>
                  <a href="#carrier-status" className="hover:text-primary transition-colors">
                    세션 상태
                  </a>
                </li>
              </ul>
            </div>
            <div>
              <h4 className="font-semibold mb-3 text-xs uppercase tracking-wider text-muted-foreground">
                다날 본인인증
              </h4>
              <ul className="space-y-2 text-sm text-muted-foreground">
                <li>
                  <a href="#danal-request" className="hover:text-primary transition-colors">
                    세션 생성
                  </a>
                </li>
                <li>
                  <a href="#danal-status" className="hover:text-primary transition-colors">
                    세션 상태
                  </a>
                </li>
              </ul>
            </div>
            <div>
              <h4 className="font-semibold mb-3 text-xs uppercase tracking-wider text-muted-foreground">
                SMS 인증
              </h4>
              <ul className="space-y-2 text-sm text-muted-foreground">
                <li>
                  <a href="#sms-request" className="hover:text-primary transition-colors">
                    SMS 요청
                  </a>
                </li>
                <li>
                  <a href="#sms-status" className="hover:text-primary transition-colors">
                    SMS 상태
                  </a>
                </li>
              </ul>
            </div>
            <div>
              <h4 className="font-semibold mb-3 text-xs uppercase tracking-wider text-muted-foreground">
                이메일 인증
              </h4>
              <ul className="space-y-2 text-sm text-muted-foreground">
                <li>
                  <a href="#email-request" className="hover:text-primary transition-colors">
                    이메일 요청
                  </a>
                </li>
                <li>
                  <a href="#email-status" className="hover:text-primary transition-colors">
                    이메일 상태
                  </a>
                </li>
              </ul>
            </div>
            <div>
              <h4 className="font-semibold mb-3 text-xs uppercase tracking-wider text-muted-foreground">
                계정
              </h4>
              <ul className="space-y-2 text-sm text-muted-foreground">
                <li>
                  <a href="#api-keys" className="hover:text-primary transition-colors">
                    API 키
                  </a>
                </li>
                <li>
                  <a href="#usage" className="hover:text-primary transition-colors">
                    사용량
                  </a>
                </li>
              </ul>
            </div>
          </div>
        </aside>

        {/* 메인 콘텐츠 */}
        <main className="flex-1 max-w-4xl space-y-16">
          <div>
            <h1 className="text-4xl font-bold tracking-tight mb-4">API 문서</h1>
            <p className="text-lg text-muted-foreground">
              Verifyme.kr REST API를 이용해 본인인증을 빠르게 연동하세요. 기본 URL:{" "}
              <code className="bg-muted px-1.5 py-0.5 rounded text-sm font-mono">
                https://api.verifyme.kr
              </code>
            </p>
          </div>

          {/* 인증 */}
          <section id="authentication" className="scroll-mt-24">
            <h2 className="text-2xl font-semibold mb-4 pb-2 border-b">인증</h2>
            <p className="mb-4 text-muted-foreground leading-relaxed">
              모든 API 요청은{" "}
              <code className="bg-muted px-1 rounded font-mono text-sm">Authorization</code> 헤더에
              Bearer 형식의 API 키를 포함해야 합니다. API 키는{" "}
              <a href="/dashboard" className="text-primary hover:underline">
                대시보드
              </a>
              에서 발급할 수 있습니다.
            </p>
            <CodeBlock code={`Authorization: Bearer vm_live_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`} />
          </section>

          {/* 오류 코드 */}
          <section id="errors" className="scroll-mt-24">
            <h2 className="text-2xl font-semibold mb-4 pb-2 border-b">오류 코드</h2>
            <div className="bg-card border rounded-md overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="px-4 py-3 text-left font-medium">HTTP 상태</th>
                    <th className="px-4 py-3 text-left font-medium">의미</th>
                  </tr>
                </thead>
                <tbody>
                  {(
                    [
                      ["400", "Bad Request — 누락 또는 잘못된 파라미터"],
                      ["401", "Unauthorized — API 키가 누락 되었거나 올바르지 않음"],
                      ["402", "Payment Required — 플랜 사용량 초과"],
                      ["404", "Not Found — 세션 또는 리소스를 찾을 수 없음"],
                      ["429", "Too Many Requests — 요축 제한 초과"],
                      ["500", "Server Error — 지수 백오 백제기법으로 재시도하세요"],
                    ] as [string, string][]
                  ).map(([code, desc]) => (
                    <tr key={code} className="border-t border-border">
                      <td className="px-4 py-3 font-mono">{code}</td>
                      <td className="px-4 py-3 text-muted-foreground">{desc}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>

          {/* 통신사: OTP 요청 */}
          <section id="carrier-request" className="scroll-mt-24">
            <div className="flex items-center gap-3 mb-2 pb-2 border-b">
              <MethodBadge method="POST" />
              <h2 className="text-xl font-semibold font-mono">/v1/verify/carrier/request</h2>
            </div>
            <p className="mb-4 text-muted-foreground">
              사용자 신상 정보를 제출해서 KT·SKT·LG U+ 통신사를
              통한 OTP SMS를 요청합니다. 세션 ID를 반환하며 1건의
              인증 크레딧이 사용됩니다.
            </p>
            <h3 className="font-medium mb-2 text-sm uppercase tracking-wider text-muted-foreground">
              요청 바디
            </h3>
            <div className="bg-card border rounded-md overflow-hidden mb-4">
              <table className="w-full text-sm">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="px-4 py-3 text-left">필드</th>
                    <th className="px-4 py-3 text-left">타입</th>
                    <th className="px-4 py-3 text-left">설명</th>
                  </tr>
                </thead>
                <tbody>
                  <ParamRow
                    field="phone"
                    type="string"
                    required
                    desc={'하이픈 없는 휴대폰 번호 (예: "01012345678")'}
                  />
                  <ParamRow
                    field="carrier"
                    type="string"
                    required
                    desc={'"kt" | "skt" | "lgu" | "kt_mvno" | "skt_mvno" | "lgu_mvno"'}
                  />
                  <ParamRow field="name" type="string" required desc="한국어 법적 이름" />
                  <ParamRow
                    field="birthdate"
                    type="string"
                    required
                    desc="생년월일 YYMMDD 형식 (예: 900101)"
                  />
                </tbody>
              </table>
            </div>
            <CodeTabs
              curl={`curl -X POST https://api.verifyme.kr/v1/verify/carrier/request \\\n  -H "Authorization: Bearer vm_live_xxxx" \\\n  -H "Content-Type: application/json" \\\n  -d '{"phone":"01012345678","carrier":"skt","name":"\uD64D\uAE38\uB3D9","birthdate":"900101"}'`}
              js={`const res = await fetch('https://api.verifyme.kr/v1/verify/carrier/request', {
  method: 'POST',
  headers: {
    'Authorization': 'Bearer vm_live_xxxx',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    phone: '01012345678',
    carrier: 'skt',
    name: '\uD64D\uAE38\uB3D9',
    birthdate: '900101'
  })
});
const { sessionId } = await res.json();`}
              python={`import requests
r = requests.post(
    'https://api.verifyme.kr/v1/verify/carrier/request',
    headers={'Authorization': 'Bearer vm_live_xxxx'},
    json={'phone': '01012345678', 'carrier': 'skt', 'name': '\uD64D\uAE38\uB3D9', 'birthdate': '900101'}
)
session_id = r.json()['sessionId']`}
            />
            <div className="mt-4">
              <ResponseBlock
                code={`{
  "sessionId": "ses_a1b2c3d4",
  "status": "pending",
  "expiresAt": "2024-06-22T12:35:00Z"
}`}
              />
            </div>
          </section>

          {/* 통신사: OTP 확인 */}
          <section id="carrier-confirm" className="scroll-mt-24">
            <div className="flex items-center gap-3 mb-2 pb-2 border-b">
              <MethodBadge method="POST" />
              <h2 className="text-xl font-semibold font-mono">/v1/verify/carrier/confirm</h2>
            </div>
            <p className="mb-4 text-muted-foreground">
              사용자가 수신한 OTP를 제출해 통신사 본인인증을
              완료합니다.
            </p>
            <div className="bg-card border rounded-md overflow-hidden mb-4">
              <table className="w-full text-sm">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="px-4 py-3 text-left">필드</th>
                    <th className="px-4 py-3 text-left">타입</th>
                    <th className="px-4 py-3 text-left">설명</th>
                  </tr>
                </thead>
                <tbody>
                  <ParamRow field="sessionId" type="string" required desc="요청 단계에서 받은 세션 ID" />
                  <ParamRow field="code" type="string" required desc="사용자가 수신한 4자리 OTP" />
                </tbody>
              </table>
            </div>
            <ResponseBlock
              code={`{
  "sessionId": "ses_a1b2c3d4",
  "verified": true,
  "verifiedAt": "2024-06-22T12:35:00Z"
}`}
            />
          </section>

          {/* 통신사: 세션 상태 */}
          <section id="carrier-status" className="scroll-mt-24">
            <div className="flex items-center gap-3 mb-2 pb-2 border-b">
              <MethodBadge method="GET" />
              <h2 className="text-xl font-semibold font-mono">/v1/verify/carrier/status/:sessionId</h2>
            </div>
            <p className="mb-4 text-muted-foreground">
              세션 상태를 폴링합니다. 상태 값:{" "}
              <code className="bg-muted px-1 rounded font-mono text-xs">pending</code>,{" "}
              <code className="bg-muted px-1 rounded font-mono text-xs">verified</code>,{" "}
              <code className="bg-muted px-1 rounded font-mono text-xs">failed</code>,{" "}
              <code className="bg-muted px-1 rounded font-mono text-xs">expired</code>.
            </p>
            <ResponseBlock
              code={`{
  "sessionId": "ses_a1b2c3d4",
  "status": "verified",
  "verifiedAt": "2024-06-22T12:32:14Z"
}`}
            />
          </section>

          {/* 다날: 세션 생성 */}
          <section id="danal-request" className="scroll-mt-24">
            <div className="flex items-center gap-3 mb-2 pb-2 border-b">
              <MethodBadge method="POST" />
              <h2 className="text-xl font-semibold font-mono">/v1/verify/danal/request</h2>
            </div>
            <p className="mb-4 text-muted-foreground leading-relaxed">
              포트원(PortOne) V2 다날 본인인증 세션을 생성합니다. 응답으로 받은{" "}
              <code className="bg-muted px-1 rounded font-mono text-xs">verification_url</code>로
              최종 사용자를 이동(또는 새 창으로 오픈)시키면, 사용자는 그 페이지에서 이름·생년월일·
              휴대폰번호·통신사를 직접 입력하고 다날 인증을 진행합니다. 인증이 끝나면 서버가 포트원
              API로 결과를 직접 재조회해 검증하므로, 클라이언트가 보낸 값은 신뢰하지 않습니다.
            </p>
            <h3 className="font-medium mb-2 text-sm uppercase tracking-wider text-muted-foreground">
              요청 바디
            </h3>
            <div className="bg-card border rounded-md overflow-hidden mb-4">
              <table className="w-full text-sm">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="px-4 py-3 text-left">필드</th>
                    <th className="px-4 py-3 text-left">타입</th>
                    <th className="px-4 py-3 text-left">설명</th>
                  </tr>
                </thead>
                <tbody>
                  <ParamRow
                    field="redirect_url"
                    type="string"
                    desc="인증 완료 후 사용자를 이동시킬 URL (?verification_id=...&status=verified 쿼리 추가됨)"
                  />
                  <ParamRow
                    field="webhook_url"
                    type="string"
                    desc="인증 완료 시 서버-서버로 결과를 전송받을 URL"
                  />
                </tbody>
              </table>
            </div>
            <CodeTabs
              curl={`curl -X POST https://api.verifyme.kr/v1/verify/danal/request \\\n  -H "Authorization: Bearer vm_live_xxxx" \\\n  -H "Content-Type: application/json" \\\n  -d '{"redirect_url":"https://your-app.com/callback"}'`}
              js={`const res = await fetch('https://api.verifyme.kr/v1/verify/danal/request', {
  method: 'POST',
  headers: {
    'Authorization': 'Bearer vm_live_xxxx',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({ redirect_url: 'https://your-app.com/callback' })
});
const { sessionId, verification_url } = await res.json();
// 사용자를 verification_url로 이동시키세요`}
              python={`import requests
r = requests.post(
    'https://api.verifyme.kr/v1/verify/danal/request',
    headers={'Authorization': 'Bearer vm_live_xxxx'},
    json={'redirect_url': 'https://your-app.com/callback'}
)
data = r.json()  # data['verification_url']로 사용자를 이동시키세요`}
            />
            <div className="mt-4">
              <ResponseBlock
                code={`{
  "sessionId": "b6e0b6b0-6e0b-4b0b-8e0b-6e0b6b0b6e0b",
  "status": "pending",
  "verification_url": "https://verifyme.kr/verify/danal/b6e0b6b0-6e0b-4b0b-8e0b-6e0b6b0b6e0b",
  "expires_at": "2024-06-22T12:45:00Z"
}`}
              />
            </div>
          </section>

          {/* 다날: 세션 상태 */}
          <section id="danal-status" className="scroll-mt-24">
            <div className="flex items-center gap-3 mb-2 pb-2 border-b">
              <MethodBadge method="GET" />
              <h2 className="text-xl font-semibold font-mono">/v1/verify/danal/status/:sessionId</h2>
            </div>
            <p className="mb-4 text-muted-foreground">
              2–3초 간격으로 폴링하거나 <code className="bg-muted px-1 rounded font-mono text-xs">webhook_url</code>,{" "}
              <code className="bg-muted px-1 rounded font-mono text-xs">redirect_url</code>을 사용해
              완료를 감지하세요. 상태 값:{" "}
              <code className="bg-muted px-1 rounded font-mono text-xs">pending</code>,{" "}
              <code className="bg-muted px-1 rounded font-mono text-xs">verified</code>,{" "}
              <code className="bg-muted px-1 rounded font-mono text-xs">failed</code>,{" "}
              <code className="bg-muted px-1 rounded font-mono text-xs">expired</code>.
            </p>
            <ResponseBlock
              code={`{
  "sessionId": "b6e0b6b0-6e0b-4b0b-8e0b-6e0b6b0b6e0b",
  "status": "verified",
  "name": "\uD64D\uAE38\uB3D9",
  "phone": "01012345678",
  "carrier": "skt",
  "birthdate": "1990-01-01",
  "gender": "male",
  "ci": "RmpQVzB4WEQ2N2...",
  "di": "aXlPaU5EUTJP...",
  "verifiedAt": "2024-06-22T12:42:11Z"
}`}
            />
          </section>

          {/* SMS: 요청 */}
          <section id="sms-request" className="scroll-mt-24">
            <div className="flex items-center gap-3 mb-2 pb-2 border-b">
              <MethodBadge method="POST" />
              <h2 className="text-xl font-semibold font-mono">/v1/verify/sms/request</h2>
            </div>
            <p className="mb-4 text-muted-foreground">
              4자리 인증 코드를 생성하고 사용자가{" "}
              <code className="bg-muted px-1 rounded font-mono text-sm">0505-950-1472</code> 으로
              SMS를 보내도록 안내합니다. 모든 플랜에서 무료입니다.
            </p>
            <div className="bg-card border rounded-md overflow-hidden mb-4">
              <table className="w-full text-sm">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="px-4 py-3 text-left">필드</th>
                    <th className="px-4 py-3 text-left">타입</th>
                    <th className="px-4 py-3 text-left">설명</th>
                  </tr>
                </thead>
                <tbody>
                  <ParamRow field="phone" type="string" required desc="인증할 휴대폰 번호 (01012345678)" />
                </tbody>
              </table>
            </div>
            <CodeTabs
              curl={`curl -X POST https://api.verifyme.kr/v1/verify/sms/request \\\n  -H "Authorization: Bearer vm_live_xxxx" \\\n  -H "Content-Type: application/json" \\\n  -d '{"phone":"01012345678"}'`}
              js={`const res = await fetch('https://api.verifyme.kr/v1/verify/sms/request', {
  method: 'POST',
  headers: {
    'Authorization': 'Bearer vm_live_xxxx',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({ phone: '01012345678' })
});
const { sessionId, code, sendTo, instruction } = await res.json();
// 사용자에게 instruction을 보여주고 상태를 폴링합니다`}
              python={`import requests
r = requests.post(
    'https://api.verifyme.kr/v1/verify/sms/request',
    headers={'Authorization': 'Bearer vm_live_xxxx'},
    json={'phone': '01012345678'}
)
data = r.json()  # data['instruction'] → 사용자에게 안내`}
            />
            <div className="mt-4">
              <ResponseBlock
                code={`{
  "sessionId": "ses_sms_x9y8z7",
  "code": "482910",
  "sendTo": "0505-950-1472",
  "instruction": "01012345678으로 482910을 SMS로 0505-950-1472에 보내주세요",
  "expiresAt": "2024-06-22T12:45:00Z"
}`}
              />
            </div>
          </section>

          {/* SMS: 상태 */}
          <section id="sms-status" className="scroll-mt-24">
            <div className="flex items-center gap-3 mb-2 pb-2 border-b">
              <MethodBadge method="GET" />
              <h2 className="text-xl font-semibold font-mono">/v1/verify/sms/status/:sessionId</h2>
            </div>
            <p className="mb-4 text-muted-foreground">
              2–3초 간격으로 폴링해서{" "}
              <code className="bg-muted px-1 rounded font-mono text-xs">status</code>가{" "}
              <code className="bg-muted px-1 rounded font-mono text-xs">verified</code>나{" "}
              <code className="bg-muted px-1 rounded font-mono text-xs">expired</code>가
              될 때까지 기다립니다.
            </p>
            <ResponseBlock
              code={`{
  "sessionId": "ses_sms_x9y8z7",
  "status": "verified",
  "phone": "01012345678",
  "verifiedAt": "2024-06-22T12:42:11Z"
}`}
            />
          </section>

          {/* 이메일: 요청 */}
          <section id="email-request" className="scroll-mt-24">
            <div className="flex items-center gap-3 mb-2 pb-2 border-b">
              <MethodBadge method="POST" />
              <h2 className="text-xl font-semibold font-mono">/v1/verify/email/request</h2>
            </div>
            <p className="mb-4 text-muted-foreground">
              통신사 전용 이메일 주소(예: 번호@7.co.kr)에서
              이메일을 보내도록 안내합니다.
              SKT(
              <code className="bg-muted px-1 rounded font-mono text-xs">@7.co.kr</code>), LG U+(
              <code className="bg-muted px-1 rounded font-mono text-xs">@mmsmail.uplus.co.kr</code>
              ), KT(
              <code className="bg-muted px-1 rounded font-mono text-xs">@ktfmms.magicn.com</code>)
              를 지원합니다. 모든 플랜에서 무료입니다.
            </p>
            <div className="bg-card border rounded-md overflow-hidden mb-4">
              <table className="w-full text-sm">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="px-4 py-3 text-left">필드</th>
                    <th className="px-4 py-3 text-left">타입</th>
                    <th className="px-4 py-3 text-left">설명</th>
                  </tr>
                </thead>
                <tbody>
                  <ParamRow field="phone" type="string" required desc="인증할 휴대폰 번호 (01012345678)" />
                </tbody>
              </table>
            </div>
            <CodeTabs
              curl={`curl -X POST https://api.verifyme.kr/v1/verify/email/request \\\n  -H "Authorization: Bearer vm_live_xxxx" \\\n  -H "Content-Type: application/json" \\\n  -d '{"phone":"01012345678"}'`}
              js={`const res = await fetch('https://api.verifyme.kr/v1/verify/email/request', {
  method: 'POST',
  headers: {
    'Authorization': 'Bearer vm_live_xxxx',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({ phone: '01012345678' })
});
const { sessionId, sendTo, instruction } = await res.json();
// 사용자에게 sendTo로 이메일 보내도록 안내`}
              python={`import requests
r = requests.post(
    'https://api.verifyme.kr/v1/verify/email/request',
    headers={'Authorization': 'Bearer vm_live_xxxx'},
    json={'phone': '01012345678'}
)
data = r.json()  # data['sendTo'], data['instruction']`}
            />
            <div className="mt-4">
              <ResponseBlock
                code={`{
  "sessionId": "ses_email_q1w2e3",
  "sendTo": "verify-q1w2e3@verifyme.kr",
  "instruction": "01012345678@7.co.kr 에서 verify-q1w2e3@verifyme.kr 에이메일 임의 보내주세요",
  "expiresAt": "2024-06-22T12:55:00Z"
}`}
              />
            </div>
          </section>

          {/* 이메일: 상태 */}
          <section id="email-status" className="scroll-mt-24">
            <div className="flex items-center gap-3 mb-2 pb-2 border-b">
              <MethodBadge method="GET" />
              <h2 className="text-xl font-semibold font-mono">/v1/verify/email/status/:sessionId</h2>
            </div>
            <p className="mb-4 text-muted-foreground">
              verified 또는 expired가 될 때까지 15분 TTL로 폴링합니다.
            </p>
            <ResponseBlock
              code={`{
  "sessionId": "ses_email_q1w2e3",
  "status": "verified",
  "phone": "01012345678",
  "carrier": "skt",
  "verifiedAt": "2024-06-22T12:48:30Z"
}`}
            />
          </section>

          {/* API 키 */}
          <section id="api-keys" className="scroll-mt-24">
            <h2 className="text-2xl font-semibold mb-6 pb-2 border-b">API 키</h2>
            <div className="space-y-8">
              <div>
                <div className="flex items-center gap-3 mb-2">
                  <MethodBadge method="GET" />
                  <span className="font-mono text-sm font-semibold">/api/keys</span>
                </div>
                <p className="text-sm text-muted-foreground mb-3">
                  인증된 계정의 모든 API 키를 목록합니다.
                </p>
                <ResponseBlock
                  code={`[{
  "id": "key_01",
  "name": "Production Key",
  "prefix": "vm_live_prod",
  "isActive": true,
  "lastUsedAt": "2024-06-22T11:00:00Z",
  "createdAt": "2024-06-07T00:00:00Z"
}]`}
                />
              </div>
              <div>
                <div className="flex items-center gap-3 mb-2">
                  <MethodBadge method="POST" />
                  <span className="font-mono text-sm font-semibold">/api/keys</span>
                </div>
                <p className="text-sm text-muted-foreground mb-3">
                  새 API 키를 생성합니다. 완료한 키는 한 번만
                  표시되므로 보안에 잘 저장하세요.
                </p>
                <ResponseBlock
                  code={`{
  "id": "key_03",
  "name": "New Key",
  "prefix": "vm_live_ne5f",
  "key": "vm_live_ne5f_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  "isActive": true,
  "createdAt": "2024-06-22T12:00:00Z"
}`}
                />
              </div>
              <div>
                <div className="flex items-center gap-3 mb-2">
                  <MethodBadge method="DELETE" />
                  <span className="font-mono text-sm font-semibold">/api/keys/:keyId</span>
                </div>
                <p className="text-sm text-muted-foreground mb-3">
                  API 키를 즉시 폐기합니다. 폐기된 키를 사용하는
                  진행 중인 요청은 실패합니다.
                </p>
                <ResponseBlock code={`{ "success": true, "message": "API 키가 폐기되었습니다" }`} />
              </div>
            </div>
          </section>

          {/* 사용량 */}
          <section id="usage" className="scroll-mt-24">
            <h2 className="text-2xl font-semibold mb-6 pb-2 border-b">사용량</h2>
            <div>
              <div className="flex items-center gap-3 mb-2">
                <MethodBadge method="GET" />
                <span className="font-mono text-sm font-semibold">/api/usage</span>
              </div>
              <p className="text-sm text-muted-foreground mb-3">
                현재 과금 기간의 사용량 요약입니다.
              </p>
              <ResponseBlock
                code={`{
  "period": "2024-06",
  "planId": "growth",
  "totalRequests": 312,
  "includedRequests": 450,
  "overageRequests": 0,
  "overageCostKrw": 0,
  "carrierVerifications": 198,
  "smsVerifications": 74,
  "emailVerifications": 40
}`}
              />
            </div>
          </section>
        </main>
      </div>
    </Layout>
  );
}
