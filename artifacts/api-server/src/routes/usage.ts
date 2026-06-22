import { Router } from "express";

const router = Router();

const BILLING_PLANS = [
  {
    id: "starter",
    name: "Starter",
    monthlyFeeUsd: 10,
    includedRequests: 220,
    overageRateKrw: 60,
    description: "소규모 서비스에 적합한 시작 플랜",
  },
  {
    id: "growth",
    name: "Growth",
    monthlyFeeUsd: 20,
    includedRequests: 450,
    overageRateKrw: 55,
    description: "성장하는 서비스를 위한 플랜",
  },
  {
    id: "scale",
    name: "Scale",
    monthlyFeeUsd: 30,
    includedRequests: 700,
    overageRateKrw: 50,
    description: "대규모 트래픽을 처리하는 엔터프라이즈 플랜",
  },
];

function generateDailyHistory() {
  const records = [];
  const methods = ["carrier", "sms", "email"] as const;
  const now = new Date();
  for (let i = 29; i >= 0; i--) {
    const date = new Date(now);
    date.setDate(date.getDate() - i);
    const dateStr = date.toISOString().split("T")[0];
    for (const method of methods) {
      const count =
        method === "carrier"
          ? Math.floor(Math.random() * 12) + 1
          : Math.floor(Math.random() * 8);
      records.push({ date: dateStr, count, method });
    }
  }
  return records;
}

function requireAuth(req: any, res: any): boolean {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith("Bearer ")) {
    res.status(401).json({ error: "Unauthorized" });
    return false;
  }
  return true;
}

router.get("/usage", (req, res) => {
  if (!requireAuth(req, res)) return;
  const now = new Date();
  const period = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}`;
  return res.status(200).json({
    period,
    planId: "growth",
    totalRequests: 312,
    includedRequests: 450,
    overageRequests: 0,
    overageCostKrw: 0,
    carrierVerifications: 198,
    smsVerifications: 74,
    emailVerifications: 40,
  });
});

router.get("/usage/history", (req, res) => {
  if (!requireAuth(req, res)) return;
  return res.status(200).json(generateDailyHistory());
});

router.get("/plans", (req, res) => {
  return res.status(200).json(BILLING_PLANS);
});

export default router;
