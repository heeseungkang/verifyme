import { Router, type IRouter } from "express";
import healthRouter from "./health";
import authRouter from "./auth";
import keysRouter from "./keys";
import usageRouter from "./usage";
import verifyRouter from "./verify";
import carrierRouter from "./carrier";
import identityVerificationRouter from "./identity-verification";
import smsRouter from "./sms";
import emailRouter from "./email";
import historyRouter from "./history";
import naverRouter from "./naver";
import naverAuthRouter from "./naver-auth";
import adminRouter from "./admin";
import apkRouter from "./apk";
import idCardRouter from "./id-card";
import driverLicenseRouter from "./driver-license";

const router: IRouter = Router();

router.use(healthRouter);
router.use(authRouter);
router.use(keysRouter);
router.use(usageRouter);
router.use(verifyRouter);
router.use(carrierRouter);
router.use(identityVerificationRouter);
router.use(smsRouter);
router.use(emailRouter);
router.use(historyRouter);
router.use(naverRouter);
router.use(naverAuthRouter);
router.use(adminRouter);
router.use(apkRouter);
router.use(idCardRouter);
router.use(driverLicenseRouter);

export default router;
