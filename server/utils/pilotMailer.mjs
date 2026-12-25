import nodemailer from 'nodemailer';

/**
 * Check whether an outbound mail driver (Resend API or SMTP) is configured in environment variables.
 */
export function getPilotMailDriverStatus() {
  const resendKey = String(process.env.RESEND_API_KEY || '').trim();
  const smtpHost = String(process.env.SMTP_HOST || '').trim();
  if (resendKey) {
    return { configured: true, driver: 'resend' };
  }
  if (smtpHost) {
    return { configured: true, driver: 'smtp' };
  }
  return { configured: false, driver: null };
}

/**
 * Build bilingual/trilingual OTP email subject & body (vi, en, zh) for EkoFlow authentication.
 */
export function buildOtpEmailTemplate({ code, locale = 'vi' }) {
  const cleanCode = String(code || '').trim();
  const norm = String(locale || 'vi').toLowerCase().startsWith('zh')
    ? 'zh'
    : String(locale || 'vi').toLowerCase().startsWith('en')
      ? 'en'
      : 'vi';

  if (norm === 'en') {
    return {
      subject: `[EkoFlow] Your verification code: ${cleanCode}`,
      text: `Hello,\n\nYour EkoFlow sign-in verification code is: ${cleanCode}\nThis code expires in 10 minutes and can only be used once.\n\nIf you did not request this code, please ignore this email.\n\n— EkoFlow · EkoTech`,
      html: `<div style="font-family:Inter,Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;border:1px solid #DCE4F2;border-radius:12px;color:#0B1F5C">
        <div style="font-weight:700;font-size:18px;margin-bottom:8px">EkoFlow Verification Code</div>
        <p style="font-size:14px;color:#3E4C6E;margin:0 0 16px">Use the 6-digit code below to sign in or create your EkoFlow account. It expires in <strong>10 minutes</strong>.</p>
        <div style="font-size:28px;font-weight:800;letter-spacing:6px;padding:14px 20px;background:#F0F5FF;border-radius:10px;text-align:center;color:#0052FF">${cleanCode}</div>
        <p style="font-size:12px;color:#5B6785;margin-top:16px">If you didn't request this email, you can safely ignore it.</p>
      </div>`,
    };
  }

  if (norm === 'zh') {
    return {
      subject: `[EkoFlow] 您的登录验证码：${cleanCode}`,
      text: `您好，\n\n您正在登录或注册 EkoFlow，验证码为：${cleanCode}\n验证码 10 分钟内有效，仅限使用一次。\n\n如非本人操作，请忽略此邮件。\n\n— EkoFlow · EkoTech`,
      html: `<div style="font-family:'Microsoft YaHei','PingFang SC',sans-serif;max-width:480px;margin:0 auto;padding:24px;border:1px solid #DCE4F2;border-radius:12px;color:#0B1F5C">
        <div style="font-weight:700;font-size:18px;margin-bottom:8px">EkoFlow 邮箱验证码</div>
        <p style="font-size:14px;color:#3E4C6E;margin:0 0 16px">请输入以下 6 位验证码完成登录或注册，验证码将在 <strong>10 分钟</strong>后失效。</p>
        <div style="font-size:28px;font-weight:800;letter-spacing:6px;padding:14px 20px;background:#F0F5FF;border-radius:10px;text-align:center;color:#0052FF">${cleanCode}</div>
        <p style="font-size:12px;color:#5B6785;margin-top:16px">如果这不是您本人的操作，请忽略这封邮件。</p>
      </div>`,
    };
  }

  return {
    subject: `[EkoFlow] Mã xác nhận đăng nhập: ${cleanCode}`,
    text: `Xin chào,\n\nMã xác nhận EkoFlow của bạn là: ${cleanCode}\nMã có hiệu lực trong 10 phút và chỉ sử dụng một lần.\n\nNếu bạn không yêu cầu đăng nhập, vui lòng bỏ qua email này.\n\n— EkoFlow · EkoTech`,
    html: `<div style="font-family:'Be Vietnam Pro',Inter,Arial,sans-serif;max-width:480px;margin:0 auto;padding:24px;border:1px solid #DCE4F2;border-radius:12px;color:#0B1F5C">
      <div style="font-weight:700;font-size:18px;margin-bottom:8px">Mã xác nhận EkoFlow</div>
      <p style="font-size:14px;color:#3E4C6E;margin:0 0 16px">Nhập mã 6 chữ số bên dưới để đăng nhập hoặc đăng ký tài khoản EkoFlow. Mã hết hạn sau <strong>10 phút</strong>.</p>
      <div style="font-size:28px;font-weight:800;letter-spacing:6px;padding:14px 20px;background:#F0F5FF;border-radius:10px;text-align:center;color:#0052FF">${cleanCode}</div>
      <p style="font-size:12px;color:#5B6785;margin-top:16px">Nếu bạn không thực hiện yêu cầu này, hãy bỏ qua email này.</p>
    </div>`,
  };
}

/**
 * Send a plain email through the configured driver (Resend HTTP API or SMTP).
 */
export async function sendPilotMail({ to, subject, text, html }) {
  const status = getPilotMailDriverStatus();
  if (!status.configured) {
    const err = new Error('Chưa cấu hình gửi mail');
    err.status = 503;
    err.code = 'MAIL_NOT_CONFIGURED';
    throw err;
  }

  const from = String(process.env.MAIL_FROM || 'EkoFlow <noreply@ekotech.io.vn>').trim();

  if (status.driver === 'resend') {
    const apiBase = String(process.env.RESEND_API_BASE_URL || 'https://api.resend.com').replace(/\/+$/, '');
    const resp = await fetch(`${apiBase}/emails`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${String(process.env.RESEND_API_KEY).trim()}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject,
        ...(html ? { html } : {}),
        text,
      }),
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) {
      const detail = await resp.text().catch(() => '');
      const err = new Error(`Không thể gửi email qua Resend (HTTP ${resp.status})`);
      err.status = 502;
      err.code = 'MAIL_SEND_FAILED';
      err.detail = detail.slice(0, 200);
      throw err;
    }
    const data = await resp.json().catch(() => ({}));
    return { ok: true, driver: 'resend', id: data?.id || null };
  }

  const port = Number(process.env.SMTP_PORT || 587);
  const secure = process.env.SMTP_SECURE === '1' || port === 465;
  const transporter = nodemailer.createTransport({
    host: String(process.env.SMTP_HOST).trim(),
    port,
    secure,
    auth: process.env.SMTP_USER
      ? {
          user: String(process.env.SMTP_USER).trim(),
          pass: String(process.env.SMTP_PASS || ''),
        }
      : undefined,
  });
  const info = await transporter.sendMail({
    from,
    to,
    subject,
    text,
    ...(html ? { html } : {}),
  });
  return { ok: true, driver: 'smtp', id: info?.messageId || null };
}

/**
 * Send an OTP verification email via Resend HTTP API or SMTP fallback.
 */
export async function sendPilotOtpMail({ to, code, locale = 'vi' }) {
  const tpl = buildOtpEmailTemplate({ code, locale });
  return sendPilotMail({ to, subject: tpl.subject, text: tpl.text, html: tpl.html });
}
