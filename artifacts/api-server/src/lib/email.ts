import { Resend } from "resend";
import { logger } from "./logger";

const FROM_ADDRESS = "verify@mail.verify.me.kr";
const APP_DOMAIN = process.env.APP_DOMAIN ?? process.env.REPLIT_DEV_DOMAIN ?? "verifyme.kr";

function getResendClient(): Resend | null {
  const key = process.env.RESEND_API_KEY;
  if (!key) {
    logger.warn("RESEND_API_KEY not set — email sending disabled");
    return null;
  }
  return new Resend(key);
}

export async function sendPasswordResetEmail(opts: {
  toEmail: string;
  toName: string;
  resetToken: string;
}): Promise<boolean> {
  const resend = getResendClient();
  if (!resend) return false;

  const resetUrl = `https://${APP_DOMAIN}/reset-password?token=${opts.resetToken}`;

  try {
    const { error } = await resend.emails.send({
      from: `Verifyme.kr <${FROM_ADDRESS}>`,
      to: opts.toEmail,
      subject: "[Verifyme.kr] 비밀번호 재설정 안내",
      html: `
<!DOCTYPE html>
<html lang="ko">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f9fafb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f9fafb;padding:40px 0;">
    <tr><td align="center">
      <table width="520" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;border:1px solid #e5e7eb;overflow:hidden;">
        <tr>
          <td style="background:#0f172a;padding:28px 40px;text-align:center;">
            <span style="color:#ffffff;font-size:20px;font-weight:700;">🛡 Verifyme.kr</span>
          </td>
        </tr>
        <tr>
          <td style="padding:40px 40px 32px;">
            <h1 style="margin:0 0 8px;font-size:22px;font-weight:700;color:#111827;">비밀번호 재설정</h1>
            <p style="margin:0 0 24px;color:#6b7280;font-size:15px;line-height:1.6;">
              안녕하세요 <strong>${opts.toName}</strong>님,<br>
              비밀번호 재설정 요청을 받았습니다. 아래 버튼을 눌러 새 비밀번호를 설정하세요.
            </p>
            <table cellpadding="0" cellspacing="0" style="margin:0 0 24px;">
              <tr>
                <td style="background:#0f172a;border-radius:8px;padding:14px 28px;">
                  <a href="${resetUrl}" style="color:#ffffff;font-size:15px;font-weight:600;text-decoration:none;">
                    비밀번호 재설정하기 →
                  </a>
                </td>
              </tr>
            </table>
            <p style="margin:0 0 8px;color:#9ca3af;font-size:13px;">
              이 링크는 <strong>30분</strong> 후 만료됩니다.
            </p>
            <p style="margin:0;color:#9ca3af;font-size:13px;">
              본인이 요청하지 않았다면 이 메일을 무시하세요. 계정은 안전합니다.
            </p>
          </td>
        </tr>
        <tr>
          <td style="padding:20px 40px;border-top:1px solid #f3f4f6;text-align:center;">
            <p style="margin:0;color:#d1d5db;font-size:12px;">
              링크가 작동하지 않으면 아래 URL을 브라우저에 붙여넣으세요.<br>
              <span style="color:#6b7280;word-break:break-all;">${resetUrl}</span>
            </p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`,
    });

    if (error) {
      logger.error({ toEmail: opts.toEmail, error }, "Resend email send failed");
      return false;
    }

    logger.info({ toEmail: opts.toEmail }, "Password reset email sent");
    return true;
  } catch (err) {
    logger.error({ toEmail: opts.toEmail, err }, "Resend email exception");
    return false;
  }
}

/**
 * SMS 전달 헬스체크(프로브) 상태가 전환됐을 때 운영자에게 보내는 알림 메일.
 *
 * 수신자는 ALERT_EMAIL 환경변수(콤마로 여러 명 지정 가능)에서 읽는다. 미설정 시
 * 메일을 보낼 수 없으므로 경고만 남기고 false를 반환한다. ok=false → 장애 경보,
 * ok=true → 복구 알림.
 */
export async function sendSmsProbeAlert(opts: {
  ok: boolean;
  detail: string;
  checkedAt: Date;
}): Promise<boolean> {
  const recipients = (process.env.ALERT_EMAIL ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (recipients.length === 0) {
    logger.warn(
      { ok: opts.ok },
      "ALERT_EMAIL 미설정 — SMS 프로브 알림 메일을 보낼 수 없습니다",
    );
    return false;
  }

  const resend = getResendClient();
  if (!resend) return false;

  const when = opts.checkedAt.toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
  const isAlert = !opts.ok;
  const accent = isAlert ? "#dc2626" : "#16a34a";
  const badge = isAlert ? "🚨 SMS 전달 장애 감지" : "✅ SMS 전달 정상 복구";
  const heading = isAlert
    ? "운영 SMS 전달 경로가 응답하지 않습니다"
    : "운영 SMS 전달 경로가 정상으로 복구되었습니다";
  const subject = isAlert
    ? "[Verifyme.kr] 🚨 SMS 전달 장애 — 즉시 확인 필요"
    : "[Verifyme.kr] ✅ SMS 전달 복구";

  try {
    const { error } = await resend.emails.send({
      from: `Verifyme.kr 모니터링 <${FROM_ADDRESS}>`,
      to: recipients,
      subject,
      html: `
<!DOCTYPE html>
<html lang="ko">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f9fafb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f9fafb;padding:40px 0;">
    <tr><td align="center">
      <table width="520" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;border:1px solid #e5e7eb;overflow:hidden;">
        <tr>
          <td style="background:${accent};padding:24px 40px;text-align:center;">
            <span style="color:#ffffff;font-size:18px;font-weight:700;">${badge}</span>
          </td>
        </tr>
        <tr>
          <td style="padding:36px 40px 28px;">
            <h1 style="margin:0 0 12px;font-size:20px;font-weight:700;color:#111827;">${heading}</h1>
            <p style="margin:0 0 20px;color:#6b7280;font-size:15px;line-height:1.6;">
              자동 헬스체크 결과입니다. 인증 SMS 전달이 ${
                isAlert ? "실패" : "정상 동작"
              }하고 있습니다.
            </p>
            <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px;">
              <tr>
                <td style="padding:8px 0;color:#9ca3af;width:90px;">상태</td>
                <td style="padding:8px 0;color:${accent};font-weight:700;">${
                  isAlert ? "실패 (FAIL)" : "정상 (OK)"
                }</td>
              </tr>
              <tr>
                <td style="padding:8px 0;color:#9ca3af;">점검 시각</td>
                <td style="padding:8px 0;color:#111827;">${when}</td>
              </tr>
              <tr>
                <td style="padding:8px 0;color:#9ca3af;vertical-align:top;">상세</td>
                <td style="padding:8px 0;color:#111827;">${opts.detail}</td>
              </tr>
            </table>
            ${
              isAlert
                ? `<p style="margin:20px 0 0;color:#6b7280;font-size:13px;line-height:1.6;">
                     점검 항목: 수신 기기 온라인 여부, 기기 secret 유효성, 운영 webhook 응답.
                     admin 콘솔의 <strong>SMS Receiver</strong> 페이지에서 기기 상태와 마지막 점검 결과를 확인하세요.
                   </p>`
                : ""
            }
          </td>
        </tr>
        <tr>
          <td style="padding:18px 40px;border-top:1px solid #f3f4f6;text-align:center;">
            <p style="margin:0;color:#d1d5db;font-size:12px;">Verifyme.kr 자동 모니터링</p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`,
    });

    if (error) {
      logger.error({ error }, "SMS 프로브 알림 메일 발송 실패");
      return false;
    }
    logger.info({ ok: opts.ok, recipients: recipients.length }, "SMS 프로브 알림 메일 발송");
    return true;
  } catch (err) {
    logger.error({ err }, "SMS 프로브 알림 메일 예외");
    return false;
  }
}
