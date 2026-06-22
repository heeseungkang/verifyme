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
        {/* Sidebar */}
        <aside className="w-full md:w-64 shrink-0">
          <div className="sticky top-24 space-y-8">
            <div>
              <h4 className="font-semibold mb-3 text-foreground text-xs uppercase tracking-wider text-muted-foreground">
                Getting Started
              </h4>
              <ul className="space-y-2 text-sm text-muted-foreground">
                <li>
                  <a href="#authentication" className="hover:text-primary transition-colors">
                    Authentication
                  </a>
                </li>
                <li>
                  <a href="#errors" className="hover:text-primary transition-colors">
                    Error Codes
                  </a>
                </li>
              </ul>
            </div>
            <div>
              <h4 className="font-semibold mb-3 text-xs uppercase tracking-wider text-muted-foreground">
                Carrier Auth
              </h4>
              <ul className="space-y-2 text-sm text-muted-foreground">
                <li>
                  <a href="#carrier-request" className="hover:text-primary transition-colors">
                    Request OTP
                  </a>
                </li>
                <li>
                  <a href="#carrier-confirm" className="hover:text-primary transition-colors">
                    Confirm OTP
                  </a>
                </li>
                <li>
                  <a href="#carrier-status" className="hover:text-primary transition-colors">
                    Session Status
                  </a>
                </li>
              </ul>
            </div>
            <div>
              <h4 className="font-semibold mb-3 text-xs uppercase tracking-wider text-muted-foreground">
                SMS Auth
              </h4>
              <ul className="space-y-2 text-sm text-muted-foreground">
                <li>
                  <a href="#sms-request" className="hover:text-primary transition-colors">
                    Request SMS
                  </a>
                </li>
                <li>
                  <a href="#sms-status" className="hover:text-primary transition-colors">
                    SMS Status
                  </a>
                </li>
              </ul>
            </div>
            <div>
              <h4 className="font-semibold mb-3 text-xs uppercase tracking-wider text-muted-foreground">
                Email Auth
              </h4>
              <ul className="space-y-2 text-sm text-muted-foreground">
                <li>
                  <a href="#email-request" className="hover:text-primary transition-colors">
                    Request Email
                  </a>
                </li>
                <li>
                  <a href="#email-status" className="hover:text-primary transition-colors">
                    Email Status
                  </a>
                </li>
              </ul>
            </div>
            <div>
              <h4 className="font-semibold mb-3 text-xs uppercase tracking-wider text-muted-foreground">
                Account
              </h4>
              <ul className="space-y-2 text-sm text-muted-foreground">
                <li>
                  <a href="#api-keys" className="hover:text-primary transition-colors">
                    API Keys
                  </a>
                </li>
                <li>
                  <a href="#usage" className="hover:text-primary transition-colors">
                    Usage
                  </a>
                </li>
              </ul>
            </div>
          </div>
        </aside>

        {/* Main content */}
        <main className="flex-1 max-w-4xl space-y-16">
          <div>
            <h1 className="text-4xl font-bold tracking-tight mb-4">API Reference</h1>
            <p className="text-lg text-muted-foreground">
              Integrate Verifyme.kr into your application with our REST API. Base URL:{" "}
              <code className="bg-muted px-1.5 py-0.5 rounded text-sm font-mono">
                https://api.verifyme.kr
              </code>
            </p>
          </div>

          {/* Authentication */}
          <section id="authentication" className="scroll-mt-24">
            <h2 className="text-2xl font-semibold mb-4 pb-2 border-b">Authentication</h2>
            <p className="mb-4 text-muted-foreground leading-relaxed">
              All API requests must include your API key in the{" "}
              <code className="bg-muted px-1 rounded font-mono text-sm">Authorization</code> header
              as a Bearer token. Generate keys from your{" "}
              <a href="/dashboard" className="text-primary hover:underline">
                dashboard
              </a>
              .
            </p>
            <CodeBlock code={`Authorization: Bearer vm_live_xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx`} />
          </section>

          {/* Errors */}
          <section id="errors" className="scroll-mt-24">
            <h2 className="text-2xl font-semibold mb-4 pb-2 border-b">Error Codes</h2>
            <div className="bg-card border rounded-md overflow-hidden">
              <table className="w-full text-sm">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="px-4 py-3 text-left font-medium">HTTP Status</th>
                    <th className="px-4 py-3 text-left font-medium">Meaning</th>
                  </tr>
                </thead>
                <tbody>
                  {(
                    [
                      ["400", "Bad Request — missing or invalid parameters"],
                      ["401", "Unauthorized — API key missing or invalid"],
                      ["402", "Payment Required — usage limit exceeded for your plan"],
                      ["404", "Not Found — session or resource not found"],
                      ["429", "Too Many Requests — rate limit exceeded"],
                      ["500", "Server Error — please retry with exponential backoff"],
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

          {/* Carrier: Request OTP */}
          <section id="carrier-request" className="scroll-mt-24">
            <div className="flex items-center gap-3 mb-2 pb-2 border-b">
              <MethodBadge method="POST" />
              <h2 className="text-xl font-semibold font-mono">/v1/verify/carrier/request</h2>
            </div>
            <p className="mb-4 text-muted-foreground">
              Submit user identity info to trigger a carrier OTP via KT, SKT, or LG U+ PASS app.
              Returns a session ID. Costs 1 verification credit.
            </p>
            <h3 className="font-medium mb-2 text-sm uppercase tracking-wider text-muted-foreground">
              Request Body
            </h3>
            <div className="bg-card border rounded-md overflow-hidden mb-4">
              <table className="w-full text-sm">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="px-4 py-3 text-left">Field</th>
                    <th className="px-4 py-3 text-left">Type</th>
                    <th className="px-4 py-3 text-left">Description</th>
                  </tr>
                </thead>
                <tbody>
                  <ParamRow
                    field="phone"
                    type="string"
                    required
                    desc='Phone number without hyphens (e.g. "01012345678")'
                  />
                  <ParamRow
                    field="carrier"
                    type="string"
                    required
                    desc='"kt" | "skt" | "lgu" | "kt_mvno" | "skt_mvno" | "lgu_mvno"'
                  />
                  <ParamRow field="name" type="string" required desc="Legal name in Korean" />
                  <ParamRow
                    field="birthdate"
                    type="string"
                    required
                    desc="Date of birth in YYMMDD format (e.g. 900101)"
                  />
                </tbody>
              </table>
            </div>
            <CodeTabs
              curl={`curl -X POST https://api.verifyme.kr/v1/verify/carrier/request \\
  -H "Authorization: Bearer vm_live_xxxx" \\
  -H "Content-Type: application/json" \\
  -d '{"phone":"01012345678","carrier":"skt","name":"홍길동","birthdate":"900101"}'`}
              js={`const res = await fetch('https://api.verifyme.kr/v1/verify/carrier/request', {
  method: 'POST',
  headers: {
    'Authorization': 'Bearer vm_live_xxxx',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({
    phone: '01012345678',
    carrier: 'skt',
    name: '홍길동',
    birthdate: '900101'
  })
});
const { sessionId } = await res.json();`}
              python={`import requests
r = requests.post(
    'https://api.verifyme.kr/v1/verify/carrier/request',
    headers={'Authorization': 'Bearer vm_live_xxxx'},
    json={'phone': '01012345678', 'carrier': 'skt', 'name': '홍길동', 'birthdate': '900101'}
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

          {/* Carrier: Confirm OTP */}
          <section id="carrier-confirm" className="scroll-mt-24">
            <div className="flex items-center gap-3 mb-2 pb-2 border-b">
              <MethodBadge method="POST" />
              <h2 className="text-xl font-semibold font-mono">/v1/verify/carrier/confirm</h2>
            </div>
            <p className="mb-4 text-muted-foreground">
              Submit the OTP the user received to complete carrier verification.
            </p>
            <div className="bg-card border rounded-md overflow-hidden mb-4">
              <table className="w-full text-sm">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="px-4 py-3 text-left">Field</th>
                    <th className="px-4 py-3 text-left">Type</th>
                    <th className="px-4 py-3 text-left">Description</th>
                  </tr>
                </thead>
                <tbody>
                  <ParamRow field="sessionId" type="string" required desc="Session ID from the request step" />
                  <ParamRow field="otp" type="string" required desc="6-digit OTP received by the user" />
                </tbody>
              </table>
            </div>
            <ResponseBlock
              code={`{
  "sessionId": "ses_a1b2c3d4",
  "verified": true,
  "phone": "01012345678",
  "carrier": "skt"
}`}
            />
          </section>

          {/* Carrier: Status */}
          <section id="carrier-status" className="scroll-mt-24">
            <div className="flex items-center gap-3 mb-2 pb-2 border-b">
              <MethodBadge method="GET" />
              <h2 className="text-xl font-semibold font-mono">/v1/verify/carrier/status/:sessionId</h2>
            </div>
            <p className="mb-4 text-muted-foreground">
              Poll session status. Values:{" "}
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

          {/* SMS: Request */}
          <section id="sms-request" className="scroll-mt-24">
            <div className="flex items-center gap-3 mb-2 pb-2 border-b">
              <MethodBadge method="POST" />
              <h2 className="text-xl font-semibold font-mono">/v1/verify/sms/request</h2>
            </div>
            <p className="mb-4 text-muted-foreground">
              Generate a 6-digit code and instruct the user to SMS it to{" "}
              <code className="bg-muted px-1 rounded font-mono text-sm">01038239113</code> from
              their phone. Free on all plans.
            </p>
            <div className="bg-card border rounded-md overflow-hidden mb-4">
              <table className="w-full text-sm">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="px-4 py-3 text-left">Field</th>
                    <th className="px-4 py-3 text-left">Type</th>
                    <th className="px-4 py-3 text-left">Description</th>
                  </tr>
                </thead>
                <tbody>
                  <ParamRow field="phone" type="string" required desc="Phone number to verify (01012345678)" />
                </tbody>
              </table>
            </div>
            <CodeTabs
              curl={`curl -X POST https://api.verifyme.kr/v1/verify/sms/request \\
  -H "Authorization: Bearer vm_live_xxxx" \\
  -H "Content-Type: application/json" \\
  -d '{"phone":"01012345678"}'`}
              js={`const res = await fetch('https://api.verifyme.kr/v1/verify/sms/request', {
  method: 'POST',
  headers: {
    'Authorization': 'Bearer vm_live_xxxx',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({ phone: '01012345678' })
});
const { sessionId, code, sendTo, instruction } = await res.json();
// Show instruction to user before polling status`}
              python={`import requests
r = requests.post(
    'https://api.verifyme.kr/v1/verify/sms/request',
    headers={'Authorization': 'Bearer vm_live_xxxx'},
    json={'phone': '01012345678'}
)
data = r.json()  # data['instruction'] → show to user`}
            />
            <div className="mt-4">
              <ResponseBlock
                code={`{
  "sessionId": "ses_sms_x9y8z7",
  "code": "482910",
  "sendTo": "01038239113",
  "instruction": "Send '482910' as SMS to 01038239113 from 01012345678",
  "expiresAt": "2024-06-22T12:45:00Z"
}`}
              />
            </div>
          </section>

          {/* SMS: Status */}
          <section id="sms-status" className="scroll-mt-24">
            <div className="flex items-center gap-3 mb-2 pb-2 border-b">
              <MethodBadge method="GET" />
              <h2 className="text-xl font-semibold font-mono">/v1/verify/sms/status/:sessionId</h2>
            </div>
            <p className="mb-4 text-muted-foreground">
              Poll every 2–3 seconds until{" "}
              <code className="bg-muted px-1 rounded font-mono text-xs">status</code> is{" "}
              <code className="bg-muted px-1 rounded font-mono text-xs">verified</code> or{" "}
              <code className="bg-muted px-1 rounded font-mono text-xs">expired</code>.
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

          {/* Email: Request */}
          <section id="email-request" className="scroll-mt-24">
            <div className="flex items-center gap-3 mb-2 pb-2 border-b">
              <MethodBadge method="POST" />
              <h2 className="text-xl font-semibold font-mono">/v1/verify/email/request</h2>
            </div>
            <p className="mb-4 text-muted-foreground">
              Instructs the user to send an email from their carrier email address to a unique inbox.
              Supports SKT (
              <code className="bg-muted px-1 rounded font-mono text-xs">@7.co.kr</code>), LG U+ (
              <code className="bg-muted px-1 rounded font-mono text-xs">@mmsmail.uplus.co.kr</code>
              ), KT (
              <code className="bg-muted px-1 rounded font-mono text-xs">@ktfmms.magicn.com</code>).
              Free on all plans.
            </p>
            <div className="bg-card border rounded-md overflow-hidden mb-4">
              <table className="w-full text-sm">
                <thead className="bg-muted/50">
                  <tr>
                    <th className="px-4 py-3 text-left">Field</th>
                    <th className="px-4 py-3 text-left">Type</th>
                    <th className="px-4 py-3 text-left">Description</th>
                  </tr>
                </thead>
                <tbody>
                  <ParamRow field="phone" type="string" required desc="Phone number to verify (01012345678)" />
                </tbody>
              </table>
            </div>
            <CodeTabs
              curl={`curl -X POST https://api.verifyme.kr/v1/verify/email/request \\
  -H "Authorization: Bearer vm_live_xxxx" \\
  -H "Content-Type: application/json" \\
  -d '{"phone":"01012345678"}'`}
              js={`const res = await fetch('https://api.verifyme.kr/v1/verify/email/request', {
  method: 'POST',
  headers: {
    'Authorization': 'Bearer vm_live_xxxx',
    'Content-Type': 'application/json'
  },
  body: JSON.stringify({ phone: '01012345678' })
});
const { sessionId, sendTo, instruction } = await res.json();
// Show instruction: tell user to send any email to sendTo`}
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
  "instruction": "Send any email from 01012345678@7.co.kr to verify-q1w2e3@verifyme.kr",
  "expiresAt": "2024-06-22T12:55:00Z"
}`}
              />
            </div>
          </section>

          {/* Email: Status */}
          <section id="email-status" className="scroll-mt-24">
            <div className="flex items-center gap-3 mb-2 pb-2 border-b">
              <MethodBadge method="GET" />
              <h2 className="text-xl font-semibold font-mono">/v1/verify/email/status/:sessionId</h2>
            </div>
            <p className="mb-4 text-muted-foreground">
              Poll until verified or expired (15-minute TTL).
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

          {/* API Keys */}
          <section id="api-keys" className="scroll-mt-24">
            <h2 className="text-2xl font-semibold mb-6 pb-2 border-b">API Keys</h2>
            <div className="space-y-8">
              <div>
                <div className="flex items-center gap-3 mb-2">
                  <MethodBadge method="GET" />
                  <span className="font-mono text-sm font-semibold">/api/keys</span>
                </div>
                <p className="text-sm text-muted-foreground mb-3">
                  List all API keys for the authenticated account.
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
                  Create a new API key. The full key is only shown once — store it securely.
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
                  Revoke a key immediately. In-flight requests using this key will fail.
                </p>
                <ResponseBlock code={`{ "success": true, "message": "API key revoked" }`} />
              </div>
            </div>
          </section>

          {/* Usage */}
          <section id="usage" className="scroll-mt-24">
            <h2 className="text-2xl font-semibold mb-6 pb-2 border-b">Usage</h2>
            <div>
              <div className="flex items-center gap-3 mb-2">
                <MethodBadge method="GET" />
                <span className="font-mono text-sm font-semibold">/api/usage</span>
              </div>
              <p className="text-sm text-muted-foreground mb-3">
                Current billing period usage summary.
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
