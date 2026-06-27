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
