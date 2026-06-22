import { Router, type IRouter } from "express";
import healthRouter from "./health";
import authRouter from "./auth";
import keysRouter from "./keys";
import usageRouter from "./usage";
import verifyRouter from "./verify";
import carrierRouter from "./carrier";
import smsRouter from "./sms";
import emailRouter from "./email";

const router: IRouter = Router();

router.use(healthRouter);
router.use(authRouter);
router.use(keysRouter);
router.use(usageRouter);
router.use(verifyRouter);
router.use(carrierRouter);
router.use(smsRouter);
router.use(emailRouter);

export default router;
