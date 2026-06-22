import { Layout } from "@/components/layout/layout";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Card, CardContent } from "@/components/ui/card";
import { Code2 } from "lucide-react";

export default function Docs() {
  return (
    <Layout>
      <div className="container mx-auto max-w-screen-xl px-4 py-12 md:py-16 flex flex-col md:flex-row gap-12">
        <aside className="w-full md:w-64 shrink-0">
          <div className="sticky top-24 space-y-8">
            <div>
              <h4 className="font-semibold mb-3 text-foreground">Getting Started</h4>
              <ul className="space-y-2 text-sm text-muted-foreground">
                <li><a href="#introduction" className="hover:text-primary transition-colors">Introduction</a></li>
                <li><a href="#authentication" className="hover:text-primary transition-colors">Authentication</a></li>
                <li><a href="#errors" className="hover:text-primary transition-colors">Errors</a></li>
              </ul>
            </div>
            <div>
              <h4 className="font-semibold mb-3 text-foreground">Carrier Auth</h4>
              <ul className="space-y-2 text-sm text-muted-foreground">
                <li><a href="#request-carrier" className="hover:text-primary transition-colors">Request Verification</a></li>
                <li><a href="#verify-carrier" className="hover:text-primary transition-colors">Verify OTP</a></li>
              </ul>
            </div>
            <div>
              <h4 className="font-semibold mb-3 text-foreground">SMS Auth</h4>
              <ul className="space-y-2 text-sm text-muted-foreground">
                <li><a href="#request-sms" className="hover:text-primary transition-colors">Send SMS OTP</a></li>
                <li><a href="#verify-sms" className="hover:text-primary transition-colors">Verify SMS OTP</a></li>
              </ul>
            </div>
          </div>
        </aside>
        
        <main className="flex-1 max-w-4xl">
          <div className="mb-10">
            <h1 className="text-4xl font-bold tracking-tight mb-4">API Reference</h1>
            <p className="text-lg text-muted-foreground">
              Integrate Verifyme.kr into your application with our REST API.
            </p>
          </div>

          <section id="authentication" className="mb-16 scroll-mt-24">
            <h2 className="text-2xl font-semibold mb-4 border-b pb-2">Authentication</h2>
            <p className="mb-4 text-muted-foreground leading-relaxed">
              All API requests require a Bearer token in the Authorization header. You can generate API keys from your dashboard.
            </p>
            <Card className="bg-muted/30 border-border">
              <CardContent className="p-4 font-mono text-sm">
                Authorization: Bearer vk_live_xxxxxxxxxxxxxxxxx
              </CardContent>
            </Card>
          </section>

          <section id="request-carrier" className="mb-16 scroll-mt-24">
            <div className="flex items-center gap-3 mb-4 border-b pb-2">
              <span className="px-2 py-1 bg-primary/10 text-primary text-xs font-bold rounded">POST</span>
              <h2 className="text-2xl font-semibold">/api/v1/carrier/request</h2>
            </div>
            <p className="mb-6 text-muted-foreground leading-relaxed">
              Initiates a carrier verification request. This sends an OTP to the user's phone via their mobile carrier (PASS app or SMS).
            </p>
            
            <h3 className="text-lg font-medium mb-3">Request Body</h3>
            <div className="bg-card border rounded-md overflow-hidden mb-6">
              <table className="w-full text-sm text-left">
                <thead className="bg-muted/50 text-muted-foreground">
                  <tr>
                    <th className="px-4 py-3 font-medium">Field</th>
                    <th className="px-4 py-3 font-medium">Type</th>
                    <th className="px-4 py-3 font-medium">Description</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  <tr>
                    <td className="px-4 py-3 font-mono">phone</td>
                    <td className="px-4 py-3 text-muted-foreground">string</td>
                    <td className="px-4 py-3">Phone number without hyphens (e.g. "01012345678")</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-3 font-mono">carrier</td>
                    <td className="px-4 py-3 text-muted-foreground">string</td>
                    <td className="px-4 py-3">"SKT", "KT", "LGU", "SKT_MVNO", "KT_MVNO", "LGU_MVNO"</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-3 font-mono">name</td>
                    <td className="px-4 py-3 text-muted-foreground">string</td>
                    <td className="px-4 py-3">Legal name of the user</td>
                  </tr>
                  <tr>
                    <td className="px-4 py-3 font-mono">birthdate</td>
                    <td className="px-4 py-3 text-muted-foreground">string</td>
                    <td className="px-4 py-3">YYMMDD format</td>
                  </tr>
                </tbody>
              </table>
            </div>

            <Tabs defaultValue="curl" className="w-full">
              <TabsList className="mb-4">
                <TabsTrigger value="curl">cURL</TabsTrigger>
                <TabsTrigger value="js">Node.js</TabsTrigger>
                <TabsTrigger value="python">Python</TabsTrigger>
              </TabsList>
              <TabsContent value="curl">
                <div className="relative rounded-md overflow-hidden border bg-[#0d1117]">
                  <div className="p-4 overflow-x-auto text-sm font-mono text-[#c9d1d9]">
                    <pre>
                      <code>
curl -X POST https://api.verifyme.kr/v1/carrier/request \
  -H "Authorization: Bearer YOUR_API_KEY" \
  -H "Content-Type: application/json" \
  -d '{'{'}
    "phone": "01012345678",
    "carrier": "SKT",
    "name": "홍길동",
    "birthdate": "900101"
  {'}'}'
                      </code>
                    </pre>
                  </div>
                </div>
              </TabsContent>
              <TabsContent value="js">
                <div className="relative rounded-md overflow-hidden border bg-[#0d1117]">
                  <div className="p-4 overflow-x-auto text-sm font-mono text-[#c9d1d9]">
                    <pre>
                      <code>
const response = await fetch('https://api.verifyme.kr/v1/carrier/request', {'{'}
  method: 'POST',
  headers: {'{'}
    'Authorization': 'Bearer YOUR_API_KEY',
    'Content-Type': 'application/json'
  {'}'},
  body: JSON.stringify({'{'}
    phone: "01012345678",
    carrier: "SKT",
    name: "홍길동",
    birthdate: "900101"
  {'}'})
{'}'});
const data = await response.json();
                      </code>
                    </pre>
                  </div>
                </div>
              </TabsContent>
              <TabsContent value="python">
                <div className="relative rounded-md overflow-hidden border bg-[#0d1117]">
                  <div className="p-4 overflow-x-auto text-sm font-mono text-[#c9d1d9]">
                    <pre>
                      <code>
import requests

url = "https://api.verifyme.kr/v1/carrier/request"
headers = {'{'}
    "Authorization": "Bearer YOUR_API_KEY",
    "Content-Type": "application/json"
{'}'}
data = {'{'}
    "phone": "01012345678",
    "carrier": "SKT",
    "name": "홍길동",
    "birthdate": "900101"
{'}'}

response = requests.post(url, json=data, headers=headers)
print(response.json())
                      </code>
                    </pre>
                  </div>
                </div>
              </TabsContent>
            </Tabs>
          </section>
        </main>
      </div>
    </Layout>
  );
}
