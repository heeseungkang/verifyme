import { Resend } from "resend";
import { logger } from "./logger";

const FROM_ADDRESS =
  process.env.EMAIL_FROM_ADDRESS ?? "verify@mail.verify.me.kr";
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
/**
 * SOCKS5 프록시 / 터널 접속 실패 시 운영자에게 보내는 알림 메일.
 *
 * 통신사 인증 자동화 중 ERR_TUNNEL_CONNECTION_FAILED 등이 발생하면
 * 운영 서버 IP가 해당 통신사 포털에서 차단됐을 가능성이 높다.
 * SOCKS5_PROXY_URL* 환경변수에 새 프록시(해당 IP 대역 허용된 서버)를 추가하거나
 * 운영 서버 IP를 통신사에 화이트리스트 신청해야 한다.
 */
export async function sendProxyFailureAlert(opts: {
  carrier: string;
  failedUrl: string;
  reason: string;
  serverIp?: string | null;
}): Promise<boolean> {
  const recipients = (process.env.ALERT_EMAIL ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (recipients.length === 0) {
    logger.warn({ carrier: opts.carrier }, "ALERT_EMAIL 미설정 — SOCKS5 장애 알림 메일을 보낼 수 없습니다");
    return false;
  }

  const resend = getResendClient();
  if (!resend) return false;

  const when = new Date().toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });
  const ipNote = opts.serverIp
    ? `<tr>
         <td style="padding:8px 0;color:#9ca3af;width:120px;">운영 서버 IP</td>
         <td style="padding:8px 0;color:#111827;font-family:monospace;font-weight:700;">${opts.serverIp}</td>
       </tr>`
    : "";

  try {
    const { error } = await resend.emails.send({
      from: `Verifyme.kr 모니터링 <${FROM_ADDRESS}>`,
      to: recipients,
      subject: `[Verifyme.kr] 🚨 통신사 인증 프록시 접속 실패 — ${opts.carrier.toUpperCase()}`,
      html: `
<!DOCTYPE html>
<html lang="ko">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f9fafb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f9fafb;padding:40px 0;">
    <tr><td align="center">
      <table width="540" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;border:1px solid #e5e7eb;overflow:hidden;">
        <tr>
          <td style="background:#dc2626;padding:24px 40px;text-align:center;">
            <span style="color:#ffffff;font-size:18px;font-weight:700;">🚨 통신사 인증 프록시 접속 실패</span>
          </td>
        </tr>
        <tr>
          <td style="padding:36px 40px 28px;">
            <h1 style="margin:0 0 8px;font-size:20px;font-weight:700;color:#111827;">SOCKS5 터널 접속 차단 감지</h1>
            <p style="margin:0 0 20px;color:#6b7280;font-size:14px;line-height:1.6;">
              운영 서버 IP가 통신사 포털에서 차단됐거나, SOCKS5 프록시 서버 자체에 문제가 발생했습니다.<br>
              <strong>SOCKS5_PROXY_URL*</strong> 환경변수에 새 프록시를 추가하거나,
              아래 운영 서버 IP를 통신사 화이트리스트에 추가하세요.
            </p>
            <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;">
              <tr style="background:#f9fafb;">
                <td style="padding:8px 16px;color:#9ca3af;width:120px;border-bottom:1px solid #f3f4f6;">통신사</td>
                <td style="padding:8px 16px;color:#111827;font-weight:700;border-bottom:1px solid #f3f4f6;">${opts.carrier.toUpperCase()}</td>
              </tr>
              <tr>
                <td style="padding:8px 16px;color:#9ca3af;border-bottom:1px solid #f3f4f6;">오류 유형</td>
                <td style="padding:8px 16px;color:#dc2626;font-family:monospace;font-size:13px;border-bottom:1px solid #f3f4f6;">${opts.reason}</td>
              </tr>
              <tr style="background:#f9fafb;">
                <td style="padding:8px 16px;color:#9ca3af;border-bottom:1px solid #f3f4f6;">실패 URL</td>
                <td style="padding:8px 16px;color:#374151;font-family:monospace;font-size:12px;word-break:break-all;border-bottom:1px solid #f3f4f6;">${opts.failedUrl}</td>
              </tr>
              ${ipNote ? `<tr>
                <td style="padding:8px 16px;color:#9ca3af;border-bottom:1px solid #f3f4f6;">운영 서버 IP</td>
                <td style="padding:8px 16px;color:#111827;font-family:monospace;font-weight:700;border-bottom:1px solid #f3f4f6;">${opts.serverIp}</td>
              </tr>` : ""}
              <tr>
                <td style="padding:8px 16px;color:#9ca3af;">발생 시각</td>
                <td style="padding:8px 16px;color:#111827;">${when}</td>
              </tr>
            </table>
            <div style="margin:20px 0 0;padding:16px;background:#fef3c7;border:1px solid #fcd34d;border-radius:8px;">
              <p style="margin:0;color:#92400e;font-size:13px;line-height:1.6;">
                <strong>조치 방법:</strong><br>
                1. admin 콘솔 대시보드에서 현재 운영 서버 IP 확인<br>
                2. SOCKS5 프록시가 해당 통신사 트래픽을 허용하는지 확인<br>
                3. 차단된 경우 <code>SOCKS5_PROXY_URL</code> 환경변수에 새 프록시 서버 추가
              </p>
            </div>
          </td>
        </tr>
        <tr>
          <td style="padding:18px 40px;border-top:1px solid #f3f4f6;text-align:center;">
            <p style="margin:0;color:#d1d5db;font-size:12px;">Verifyme.kr 자동 모니터링 · 동일 오류는 30분간 중복 알림 억제</p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`,
    });

    if (error) {
      logger.error({ error }, "SOCKS5 장애 알림 메일 발송 실패");
      return false;
    }
    logger.info({ carrier: opts.carrier, recipients: recipients.length }, "SOCKS5 장애 알림 메일 발송");
    return true;
  } catch (err) {
    logger.error({ err }, "SOCKS5 장애 알림 메일 예외");
    return false;
  }
}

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

// ---------------------------------------------------------------------------
// 운영 서버 IP 변경 알림
// ---------------------------------------------------------------------------
export async function sendIpChangeAlert(opts: {
  oldIp: string | null;
  newIp: string;
}): Promise<boolean> {
  const recipients = (process.env.ALERT_EMAIL ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

  if (recipients.length === 0) return false;

  const resend = getResendClient();
  if (!resend) return false;

  const when = new Date().toLocaleString("ko-KR", { timeZone: "Asia/Seoul" });

  try {
    const { error } = await resend.emails.send({
      from: `Verifyme.kr 모니터링 <${FROM_ADDRESS}>`,
      to: recipients,
      subject: `[Verifyme.kr] 🌐 운영 서버 IP 변경 감지 — ${opts.newIp}`,
      html: `
<!DOCTYPE html>
<html lang="ko">
<head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;padding:0;background:#f9fafb;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',sans-serif;">
  <table width="100%" cellpadding="0" cellspacing="0" style="background:#f9fafb;padding:40px 0;">
    <tr><td align="center">
      <table width="540" cellpadding="0" cellspacing="0" style="background:#ffffff;border-radius:12px;border:1px solid #e5e7eb;overflow:hidden;">
        <tr>
          <td style="background:#2563eb;padding:24px 40px;text-align:center;">
            <span style="color:#ffffff;font-size:18px;font-weight:700;">🌐 운영 서버 IP 변경 감지</span>
          </td>
        </tr>
        <tr>
          <td style="padding:36px 40px 28px;">
            <h1 style="margin:0 0 8px;font-size:20px;font-weight:700;color:#111827;">서버 공인 IP가 바뀌었습니다</h1>
            <p style="margin:0 0 24px;color:#6b7280;font-size:14px;line-height:1.6;">
              통신사 자동화가 이 IP를 사용합니다. 기존 화이트리스트 설정을 새 IP로 업데이트하세요.
            </p>
            <table width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;font-size:14px;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;">
              <tr style="background:#f9fafb;">
                <td style="padding:10px 16px;color:#9ca3af;width:130px;border-bottom:1px solid #f3f4f6;">이전 IP</td>
                <td style="padding:10px 16px;color:#6b7280;font-family:monospace;font-size:15px;border-bottom:1px solid #f3f4f6;">${opts.oldIp ?? "(최초 감지)"}</td>
              </tr>
              <tr>
                <td style="padding:10px 16px;color:#9ca3af;border-bottom:1px solid #f3f4f6;">새 IP</td>
                <td style="padding:10px 16px;color:#1d4ed8;font-family:monospace;font-weight:700;font-size:15px;border-bottom:1px solid #f3f4f6;">${opts.newIp}</td>
              </tr>
              <tr style="background:#f9fafb;">
                <td style="padding:10px 16px;color:#9ca3af;">변경 감지 시각</td>
                <td style="padding:10px 16px;color:#111827;">${when}</td>
              </tr>
            </table>
            <div style="margin:20px 0 0;padding:16px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;">
              <p style="margin:0;color:#1e40af;font-size:13px;line-height:1.6;">
                <strong>조치 사항:</strong><br>
                SOCKS5 프록시 서버에 새 IP <code style="background:#dbeafe;padding:1px 4px;border-radius:3px;">${opts.newIp}</code>의 출력 트래픽을 허용하세요.<br>
                통신사 포털이 IP 기반 차단을 사용한다면 화이트리스트를 업데이트하세요.
              </p>
            </div>
          </td>
        </tr>
        <tr>
          <td style="padding:18px 40px;border-top:1px solid #f3f4f6;text-align:center;">
            <p style="margin:0;color:#d1d5db;font-size:12px;">Verifyme.kr 자동 모니터링 — IP 변경 감지 주기 5분</p>
          </td>
        </tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`,
    });

    if (error) {
      logger.error({ error }, "IP 변경 알림 메일 발송 실패");
      return false;
    }
    logger.info({ oldIp: opts.oldIp, newIp: opts.newIp }, "IP 변경 알림 메일 발송");
    return true;
  } catch (err) {
    logger.error({ err }, "IP 변경 알림 메일 예외");
    return false;
  }
}
