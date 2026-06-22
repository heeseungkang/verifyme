import { Router } from "express";
import { SignupBody, LoginBody } from "@workspace/api-zod";

const router = Router();

const MOCK_USER = {
  id: "usr_demo",
  email: "demo@verifyme.kr",
  name: "Demo User",
  company: "Demo Corp",
  plan: "growth" as const,
  createdAt: new Date().toISOString(),
};

const MOCK_TOKEN = "mock.jwt.token";

router.post("/auth/signup", (req, res) => {
  const parsed = SignupBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid request body" });
  }
  const { email, name, company } = parsed.data;
  return res.status(201).json({
    token: MOCK_TOKEN,
    user: { ...MOCK_USER, email, name, company },
  });
});

router.post("/auth/login", (req, res) => {
  const parsed = LoginBody.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: "Invalid request body" });
  }
  return res.status(200).json({
    token: MOCK_TOKEN,
    user: MOCK_USER,
  });
});

router.get("/auth/me", (req, res) => {
  const auth = req.headers.authorization;
  if (!auth || !auth.startsWith("Bearer ")) {
    return res.status(401).json({ error: "Unauthorized" });
  }
  return res.status(200).json(MOCK_USER);
});

export default router;
