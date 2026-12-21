import crypto from 'node:crypto';
import nodemailer from 'nodemailer';
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';
import { v4 as uuid } from 'uuid';
import { decryptSecret, secretAad } from './cryptoVault.mjs';
import { ensureFreshOAuthAccessToken } from './mailOAuth.mjs';
import { readVersionRangeBuffer } from './cloud.mjs';
import { cloudFileAccessLevel } from './utils/cloudAcl.mjs';
import { parseJson, serializeEmail } from './db.mjs';
import { applyMailRulesToEmail, extractIcsInvite } from './utils/mailEngine.mjs';
import { maybeTriggerOooAutoReply } from './routes/larkDesktop.mjs';
import { applyInboundInviteReply } from './utils/calendarInvites.mjs';
import { assertPublicHostAsync } from './utils/safeOutbound.mjs';

const MAX_ATTACHMENT_TOTAL_BYTES = 15 * 1024 * 1024;
const BACKOFF_MS = [30_000, 120_000, 600_000, 1_800_000];

export const MAIL_PROVIDER_PRESETS = [
  {
    id: 'gmail',
    name: 'Gmail / Google Workspace',
    short_name: 'Gmail',
    smtp_host: 'smtp.gmail.com',
    smtp_port: 465,
    smtp_secure: true,
    imap_host: 'imap.gmail.com',
    imap_port: 993,
    imap_secure: true,
    tip: 'Bật xác minh 2 bước trong Google Account và tạo App Password 16 ký tự để kết nối an toàn.',
  },
  {
    id: 'outlook',
    name: 'Outlook / Microsoft 365',
    short_name: 'Outlook',
    smtp_host: 'smtp.office365.com',
    smtp_port: 587,
    smtp_secure: false,
    imap_host: 'outlook.office365.com',
    imap_port: 993,
    imap_secure: true,
    tip: 'Dùng tài khoản Microsoft 365 có bật SMTP AUTH hoặc tạo App Password khi tài khoản bật bảo mật 2 lớp.',
  },
  {
    id: 'lark',
    name: 'Lark Mail',
    short_name: 'Lark',
    smtp_host: 'smtp.larksuite.com',
    smtp_port: 465,
    smtp_secure: true,
    imap_host: 'imap.larksuite.com',
    imap_port: 993,
    imap_secure: true,
    tip: 'Vào Lark Mail Settings → Third-Party Email Clients để lấy mật khẩu chuyên dụng.',
  },
  {
    id: 'zoho',
    name: 'Zoho Mail',
    short_name: 'Zoho',
    smtp_host: 'smtppro.zoho.com',
    smtp_port: 465,
    smtp_secure: true,
    imap_host: 'imappro.zoho.com',
    imap_port: 993,
    imap_secure: true,
    tip: 'Bật IMAP Access trong Zoho Mail Settings và tạo App-Specific Password trong Zoho Security.',
  },
  {
    id: 'icloud',
    name: 'iCloud Mail',
    short_name: 'iCloud',
    smtp_host: 'smtp.mail.me.com',
    smtp_port: 587,
    smtp_secure: false,
    imap_host: 'imap.mail.me.com',
    imap_port: 993,
    imap_secure: true,
    tip: 'Tạo App-Specific Password tại appleid.apple.com → Đăng nhập & Bảo mật.',
  },
  {
    id: 'custom',
    name: 'IMAP / SMTP tùy chỉnh',
    short_name: 'SMTP/IMAP',
    smtp_host: '',
    smtp_port: 587,
    smtp_secure: false,
    imap_host: '',
    imap_port: 993,
    imap_secure: true,
    tip: 'Nhập trực tiếp địa chỉ máy chủ SMTP / IMAP từ nhà cung cấp hosting hoặc doanh nghiệp của bạn.',
  },
];

export function shouldVerifyMailTls(account) {
  if (process.env.EKOFLOW_MAIL_TLS_INSECURE === '1') return false;
  return !Number(account?.tls_allow_self_signed);
}

export function serializeMailAccount(row) {
  if (!row) return null;
  const {
    smtp_pass_enc,
    imap_pass_enc,
    inbound_webhook_secret_enc,
    dkim_private_key_enc,
    oauth_access_token_enc,
    oauth_refresh_token_enc,
    ...rest
  } = row;
  return {
    ...rest,
    color: row.color || '#0052FF',
    scope: row.scope || (row.user_id ? 'personal' : 'shared'),
    is_default: Boolean(row.is_default),
    auth_type: row.auth_type || 'password',
    oauth_provider: row.oauth_provider || null,
    oauth_expires_at: row.oauth_expires_at || null,
    has_oauth_token: Boolean(oauth_access_token_enc || oauth_refresh_token_enc),
    smtp_secure: Boolean(row.smtp_secure),
    imap_secure: Boolean(row.imap_secure),
    active: Boolean(row.active),
    has_smtp_pass: Boolean(smtp_pass_enc),
    has_imap_pass: Boolean(imap_pass_enc),
    has_webhook_secret: Boolean(inbound_webhook_secret_enc),
    has_dkim_key: Boolean(dkim_private_key_enc),
  };
}

export function resolveMailAccount(db, orgId = 'org-ekotech', userId = null) {
  const oid = orgId || 'org-ekotech';
  if (userId) {
    const personal = db
      .prepare(
        "SELECT * FROM mail_accounts WHERE COALESCE(org_id, 'org-ekotech') = ? AND user_id = ? AND active = 1 ORDER BY is_default DESC, updated_at DESC LIMIT 1",
      )
      .get(oid, userId);
    if (personal) return personal;
  }
  return (
    db
      .prepare(
        "SELECT * FROM mail_accounts WHERE COALESCE(org_id, 'org-ekotech') = ? AND (user_id IS NULL OR user_id = '') AND active = 1 ORDER BY is_default DESC, CASE WHEN status = 'verified' THEN 0 ELSE 1 END, updated_at DESC LIMIT 1",
      )
      .get(oid) || null
  );
}

// `target` is the result of assertPublicHostAsync: connect to the address it checked and keep
// the account's host name for TLS, so DNS cannot point the connection elsewhere in between.
function createImapClient(db, account, oauthAccessToken = null, target = null) {
  const orgId = account.org_id || 'org-ekotech';
  const auth =
    account.auth_type === 'oauth2'
      ? { user: account.imap_user || account.email_address, accessToken: oauthAccessToken || '' }
      : {
          user: account.imap_user || account.email_address,
          pass: account.imap_pass_enc
            ? decryptSecret(account.imap_pass_enc, {
                db,
                orgId,
                context: 'vault:secrets',
                aad: secretAad('mail_accounts', 'imap_pass_enc', account.id),
              })
            : '',
        };
  const servername = target ? target.servername : undefined;
  return new ImapFlow({
    host: target?.connectHost || account.imap_host,
    ...(servername ? { servername } : {}),
    port: Number(account.imap_port) || 993,
    secure: Boolean(account.imap_secure),
    auth,
    logger: false,
    tls: { rejectUnauthorized: shouldVerifyMailTls(account), ...(servername ? { servername } : {}) },
  });
}

export async function verifyImapAccount(db, account) {
  const start = Date.now();
  if (!account?.imap_host) {
    return { ok: false, latency_ms: 0, error: 'Thiếu địa chỉ máy chủ IMAP' };
  }
  const hostCheck = await assertPublicHostAsync(account.imap_host, { allowPrivateEnv: 'EKOFLOW_ALLOW_PRIVATE_MAIL_HOST' });
  if (!hostCheck.ok) {
    return { ok: false, latency_ms: Date.now() - start, error: hostCheck.error };
  }
  let client = null;
  try {
    const { accessToken } =
      account.auth_type === 'oauth2' ? await ensureFreshOAuthAccessToken(db, account) : { accessToken: null };
    client = createImapClient(db, account, accessToken, hostCheck);
    await client.connect();
    const st = await client.status('INBOX', { messages: true, unseen: true });
    const latency_ms = Date.now() - start;
    return {
      ok: true,
      latency_ms,
      messages: Number(st?.messages || 0),
      unseen: Number(st?.unseen || 0),
    };
  } catch (err) {
    return {
      ok: false,
      latency_ms: Date.now() - start,
      error: err?.message || 'Kết nối IMAP thất bại',
    };
  } finally {
    try {
      if (client) await client.logout();
    } catch {}
  }
}

export async function syncEmailFlagsToImap(db, account, imapUid, { is_read, is_starred, deleted } = {}) {
  const uidNum = Number(imapUid);
  if (!account?.imap_host || !Number.isFinite(uidNum) || uidNum <= 0) return { ok: false, skipped: true };
  let client = null;
  try {
    const imapCheck = await assertPublicHostAsync(account.imap_host, { allowPrivateEnv: 'EKOFLOW_ALLOW_PRIVATE_MAIL_HOST' });
    if (!imapCheck.ok) {
      return { ok: false, synced: 0, error: imapCheck.error };
    }
    const { accessToken } =
      account.auth_type === 'oauth2' ? await ensureFreshOAuthAccessToken(db, account) : { accessToken: null };
    client = createImapClient(db, account, accessToken, imapCheck);
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      const target = String(uidNum);
      if (deleted) {
        await client.messageFlagsAdd(target, ['\\Deleted'], { uid: true });
      } else {
        if (is_read === true) await client.messageFlagsAdd(target, ['\\Seen'], { uid: true });
        else if (is_read === false) await client.messageFlagsRemove(target, ['\\Seen'], { uid: true });

        if (is_starred === true) await client.messageFlagsAdd(target, ['\\Flagged'], { uid: true });
        else if (is_starred === false) await client.messageFlagsRemove(target, ['\\Flagged'], { uid: true });
      }
    } finally {
      lock.release();
    }
    return { ok: true };
  } catch {
    return { ok: false };
  } finally {
    try {
      await client.logout();
    } catch {}
  }
}

export function createSmtpTransport(db, account, oauthAccessToken = null, target = null) {
  const orgId = account.org_id || 'org-ekotech';
  const smtpPass = account.smtp_pass_enc
    ? decryptSecret(account.smtp_pass_enc, {
        db,
        orgId,
        context: 'vault:secrets',
        aad: secretAad('mail_accounts', 'smtp_pass_enc', account.id),
      })
    : '';
  const dkimKey = account.dkim_private_key_enc
    ? decryptSecret(account.dkim_private_key_enc, {
        db,
        orgId,
        context: 'vault:secrets',
        aad: secretAad('mail_accounts', 'dkim_private_key_enc', account.id),
      })
    : '';

  const auth =
    account.auth_type === 'oauth2'
      ? {
          type: 'OAuth2',
          user: account.smtp_user || account.email_address,
          accessToken: oauthAccessToken || '',
        }
      : account.smtp_user
        ? { user: account.smtp_user, pass: smtpPass }
        : undefined;

  const servername = target ? target.servername : undefined;
  const opts = {
    host: target?.connectHost || account.smtp_host,
    ...(servername ? { servername } : {}),
    port: Number(account.smtp_port) || 587,
    secure: Boolean(account.smtp_secure),
    auth,
    tls: { rejectUnauthorized: shouldVerifyMailTls(account), ...(servername ? { servername } : {}) },
    connectionTimeout: 8000,
    greetingTimeout: 8000,
    socketTimeout: 12000,
  };

  if (dkimKey && account.dkim_selector && account.email_address?.includes('@')) {
    opts.dkim = {
      domainName: account.email_address.split('@')[1],
      keySelector: account.dkim_selector,
      privateKey: dkimKey,
    };
  }

  return nodemailer.createTransport(opts);
}

export async function verifySmtpAccount(db, account) {
  const start = Date.now();
  const now = new Date().toISOString();
  if (!account?.smtp_host) {
    return { ok: false, latency_ms: 0, error: 'Thiếu địa chỉ máy chủ SMTP' };
  }
  const hostCheck = await assertPublicHostAsync(account.smtp_host, { allowPrivateEnv: 'EKOFLOW_ALLOW_PRIVATE_MAIL_HOST' });
  if (!hostCheck.ok) {
    return { ok: false, latency_ms: Date.now() - start, error: hostCheck.error };
  }
  try {
    const { accessToken } =
      account.auth_type === 'oauth2' ? await ensureFreshOAuthAccessToken(db, account) : { accessToken: null };
    const transport = createSmtpTransport(db, account, accessToken, hostCheck);
    await transport.verify();
    const latency_ms = Date.now() - start;
    db.prepare("UPDATE mail_accounts SET status = 'verified', last_error = NULL, updated_at = ? WHERE id = ?").run(
      now,
      account.id,
    );
    return { ok: true, latency_ms };
  } catch (err) {
    const latency_ms = Date.now() - start;
    const msg = err?.message || 'Kết nối SMTP thất bại';
    db.prepare("UPDATE mail_accounts SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?").run(
      msg,
      now,
      account.id,
    );
    return { ok: false, latency_ms, error: msg };
  }
}

export function buildCloudAttachments(db, cloudFiles = [], opts = {}) {
  if (!Array.isArray(cloudFiles) || cloudFiles.length === 0) return [];
  const attachments = [];
  let totalBytes = 0;
  const orgId = opts?.orgId || null;
  const senderUser = opts?.senderUser || null;

  for (const item of cloudFiles) {
    const fileId = typeof item === 'string' ? item : item?.id;
    if (!fileId) continue;
    const cfRow = db.prepare('SELECT * FROM cloud_files WHERE id = ? AND trashed = 0 LIMIT 1').get(fileId);
    if (!cfRow) continue;
    const fileOrgId = cfRow.org_id || 'org-ekotech';
    if (orgId && fileOrgId !== orgId) continue;
    if (senderUser && cloudFileAccessLevel(db, cfRow, senderUser, fileOrgId) === null) continue;
    const ver = db
      .prepare(
        `SELECT * FROM cloud_file_versions
         WHERE file_id = ? AND version_num = ? LIMIT 1`,
      )
      .get(cfRow.id, cfRow.current_version_num);
    if (!ver) continue;
    const sizeBytes = Number(ver.size_bytes || 0);
    if (totalBytes + sizeBytes > MAX_ATTACHMENT_TOTAL_BYTES) continue;

    const buf =
      sizeBytes > 0 ? readVersionRangeBuffer(ver, 0, sizeBytes - 1) : Buffer.alloc(0);
    totalBytes += buf.length;
    attachments.push({
      filename: (typeof item === 'object' ? item.name : null) || cfRow.name || 'attachment.bin',
      content: buf,
      contentType: (typeof item === 'object' ? item.mime_type : null) || cfRow.mime_type || 'application/octet-stream',
    });
  }
  return attachments;
}

export async function processOutboxItem(db, broadcast, outboxId) {
  const outbox = db.prepare('SELECT * FROM mail_outbox WHERE id = ?').get(outboxId);
  if (!outbox) return { ok: false, error: 'Outbox item not found' };

  const now = new Date().toISOString();
  const attempts = Number(outbox.attempts || 0) + 1;
  const emailRow = db.prepare('SELECT * FROM emails WHERE id = ?').get(outbox.email_id);
  const orgId = outbox.org_id || emailRow?.org_id || 'org-ekotech';

  const account =
    (outbox.account_id ? db.prepare('SELECT * FROM mail_accounts WHERE id = ? AND active = 1').get(outbox.account_id) : null) ||
    resolveMailAccount(db, orgId, emailRow?.owner_user_id || null);

  if (!account || !account.smtp_host) {
    const errMsg = 'Chưa kết nối tài khoản Email gửi đi (SMTP). Hãy bấm "+ Thêm tài khoản Email" trong EkoMail';
    db.prepare(
      "UPDATE mail_outbox SET status = 'failed', attempts = ?, last_error = ?, updated_at = ? WHERE id = ?",
    ).run(attempts, errMsg, now, outbox.id);
    if (emailRow) {
      db.prepare("UPDATE emails SET delivery_status = 'failed', external_error = ? WHERE id = ?").run(
        errMsg,
        emailRow.id,
      );
      broadcast('mail:updated', serializeEmail(db.prepare('SELECT * FROM emails WHERE id = ?').get(emailRow.id)), null, {
        orgId: emailRow.org_id || 'org-ekotech',
        userId: emailRow.owner_user_id,
      });
    }
    return { ok: false, status: 'failed', error: errMsg };
  }

  try {
    const smtpCheck = await assertPublicHostAsync(account.smtp_host, { allowPrivateEnv: 'EKOFLOW_ALLOW_PRIVATE_MAIL_HOST' });
    if (!smtpCheck.ok) {
      throw new Error(smtpCheck.error);
    }
    const { accessToken } =
      account.auth_type === 'oauth2' ? await ensureFreshOAuthAccessToken(db, account) : { accessToken: null };
    const transport = createSmtpTransport(db, account, accessToken, smtpCheck);
    const toList = parseJson(outbox.to_emails_json, []);
    const ccList = parseJson(outbox.cc_emails_json, []);
    const bccList = parseJson(outbox.bcc_emails_json, []);
    const cloudFiles = parseJson(outbox.attachments_json, []);
    const rawSender = emailRow?.owner_user_id ? db.prepare('SELECT * FROM users WHERE id = ?').get(emailRow.owner_user_id) : null;
    const senderUser = rawSender ? { ...rawSender, active_org_id: orgId } : null;
    const attachments = buildCloudAttachments(db, cloudFiles, { orgId, senderUser });

    const senderDisplay = account.display_name || emailRow?.from_name || 'EkoMail';
    const fromAddr = account.email_address || emailRow?.from_email;
    const replyTo =
      emailRow?.from_email && emailRow.from_email.toLowerCase() !== String(fromAddr || '').toLowerCase()
        ? emailRow.from_email
        : undefined;

    const info = await transport.sendMail({
      from: `${senderDisplay} <${fromAddr}>`,
      replyTo,
      to: toList.join(', '),
      cc: ccList.length ? ccList.join(', ') : undefined,
      bcc: bccList.length ? bccList.join(', ') : undefined,
      subject: outbox.subject,
      text: outbox.body_text || '',
      html: outbox.body_html || undefined,
      messageId: outbox.message_id || undefined,
      inReplyTo: outbox.in_reply_to || undefined,
      references: outbox.references_header || undefined,
      attachments,
      ...(outbox.ics_body
        ? { icalEvent: { method: outbox.ics_method || 'REQUEST', filename: 'invite.ics', content: outbox.ics_body } }
        : {}),
    });

    const sentAt = new Date().toISOString();
    const remoteResp = String(info?.response || info?.messageId || 'OK').slice(0, 500);
    db.prepare(
      "UPDATE mail_outbox SET status = 'sent', account_id = ?, attempts = ?, next_retry_at = NULL, last_error = NULL, remote_response = ?, updated_at = ? WHERE id = ?",
    ).run(account.id, attempts, remoteResp, sentAt, outbox.id);

    if (emailRow) {
      db.prepare("UPDATE emails SET delivery_status = 'sent_external', external_error = NULL WHERE id = ?").run(
        emailRow.id,
      );
      broadcast('mail:updated', serializeEmail(db.prepare('SELECT * FROM emails WHERE id = ?').get(emailRow.id)), null, {
        orgId: emailRow.org_id || 'org-ekotech',
        userId: emailRow.owner_user_id,
      });
    }
    return { ok: true, status: 'sent', messageId: info?.messageId || outbox.message_id, response: remoteResp };
  } catch (err) {
    const errMsg = err?.message || 'Lỗi gửi thư qua cổng SMTP';
    const maxAttempts = Number(outbox.max_attempts || 4);
    const delayMs = BACKOFF_MS[Math.min(BACKOFF_MS.length - 1, attempts - 1)];
    const nextRetryAt = attempts < maxAttempts ? new Date(Date.now() + delayMs).toISOString() : null;

    db.prepare(
      "UPDATE mail_outbox SET status = 'failed', account_id = ?, attempts = ?, next_retry_at = ?, last_error = ?, updated_at = ? WHERE id = ?",
    ).run(account.id, attempts, nextRetryAt, errMsg, new Date().toISOString(), outbox.id);

    if (emailRow) {
      db.prepare("UPDATE emails SET delivery_status = 'failed', external_error = ? WHERE id = ?").run(
        errMsg,
        emailRow.id,
      );
      broadcast('mail:updated', serializeEmail(db.prepare('SELECT * FROM emails WHERE id = ?').get(emailRow.id)), null, {
        orgId: emailRow.org_id || 'org-ekotech',
        userId: emailRow.owner_user_id,
      });
    }
    return { ok: false, status: 'failed', error: errMsg };
  }
}

export async function enqueueAndDispatchExternal(
  db,
  broadcast,
  {
    orgId = 'org-ekotech',
    senderUser,
    emailRow,
    externalTo = [],
    externalCc = [],
    externalBcc = [],
    cloudFiles = [],
    icsMethod = null,
    icsBody = null,
  },
) {
  const oid = orgId || 'org-ekotech';
  const explicitId = emailRow?.sender_account_id || emailRow?.account_id;
  let account = null;
  if (explicitId) {
    account =
      db
        .prepare(
          "SELECT * FROM mail_accounts WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ? AND active = 1 AND (user_id = ? OR user_id IS NULL OR user_id = '')",
        )
        .get(String(explicitId), oid, senderUser?.id || '') || null;
  }
  if (!account) {
    account = resolveMailAccount(db, oid, senderUser?.id || null);
  }
  const outboxId = `out-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();

  db.prepare(
    `INSERT INTO mail_outbox
     (id, org_id, email_id, account_id, to_emails_json, cc_emails_json, bcc_emails_json, subject, body_text, body_html, message_id, in_reply_to, references_header, attachments_json, status, attempts, max_attempts, created_at, updated_at, ics_method, ics_body)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    outboxId,
    oid,
    emailRow.id,
    account?.id || null,
    JSON.stringify(externalTo),
    JSON.stringify(externalCc),
    JSON.stringify(externalBcc),
    emailRow.subject || '(Không có tiêu đề)',
    emailRow.body || '',
    emailRow.body_html || '',
    emailRow.message_id || null,
    emailRow.in_reply_to || null,
    emailRow.references_header || null,
    JSON.stringify(cloudFiles || []),
    'queued',
    0,
    4,
    now,
    now,
    icsBody ? String(icsMethod || 'REQUEST').toUpperCase() : null,
    icsBody || null,
  );

  db.prepare("UPDATE emails SET delivery_status = 'queued' WHERE id = ?").run(emailRow.id);
  const result = await processOutboxItem(db, broadcast, outboxId);
  return { outbox_id: outboxId, ...result };
}

function normalizeMsgId(val) {
  const s = String(val || '').trim();
  if (!s) return null;
  return s;
}

export function ingestExternalEmail(
  db,
  broadcast,
  createNotification,
  {
    orgId = 'org-ekotech',
    account_id = null,
    owner_user_id = null,
    imap_uid = null,
    from_email,
    from_name = '',
    to_emails = [],
    cc_emails = [],
    subject = '(Không có tiêu đề)',
    body_text = '',
    body_html = '',
    message_id = null,
    in_reply_to = null,
    references_header = null,
    ics_raw = null,
    ics_attachments = [],
  },
) {
  const oid = orgId || 'org-ekotech';
  const cleanMsgId = normalizeMsgId(message_id) || `<ext-${uuid()}@ekoflow.inbound>`;
  const dup = owner_user_id
    ? db
        .prepare("SELECT id FROM emails WHERE message_id = ? AND direction = 'inbound_external' AND COALESCE(owner_user_id, '') = ? LIMIT 1")
        .get(cleanMsgId, owner_user_id)
    : db
        .prepare("SELECT id FROM emails WHERE message_id = ? AND direction = 'inbound_external' LIMIT 1")
        .get(cleanMsgId);
  if (dup) {
    return { deduplicated: true, email_ids: [] };
  }

  const toList = Array.isArray(to_emails)
    ? to_emails.map((x) => String(x).trim()).filter(Boolean)
    : String(to_emails).split(',').map((x) => x.trim()).filter(Boolean);
  const ccList = Array.isArray(cc_emails)
    ? cc_emails.map((x) => String(x).trim()).filter(Boolean)
    : String(cc_emails).split(',').map((x) => x.trim()).filter(Boolean);

  // Thread matching by In-Reply-To -> References -> Normalized Subject
  let threadId = null;
  if (in_reply_to) {
    const hit = db
      .prepare("SELECT thread_id FROM emails WHERE message_id = ? AND COALESCE(org_id, 'org-ekotech') = ? LIMIT 1")
      .get(String(in_reply_to).trim(), oid);
    if (hit?.thread_id) threadId = hit.thread_id;
  }
  if (!threadId && references_header) {
    const tokens = String(references_header).split(/\s+/).filter(Boolean).reverse();
    for (const tok of tokens) {
      const hit = db
        .prepare("SELECT thread_id FROM emails WHERE message_id = ? AND COALESCE(org_id, 'org-ekotech') = ? LIMIT 1")
        .get(tok.trim(), oid);
      if (hit?.thread_id) {
        threadId = hit.thread_id;
        break;
      }
    }
  }
  if (!threadId && subject) {
    const normSub = String(subject).replace(/^((re|fwd|fw):\s*)+/i, '').trim().toLowerCase();
    if (normSub) {
      const recent = db
        .prepare(
          "SELECT thread_id, subject FROM emails WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at DESC LIMIT 120",
        )
        .all(oid);
      const hit = recent.find(
        (r) => String(r.subject || '').replace(/^((re|fwd|fw):\s*)+/i, '').trim().toLowerCase() === normSub,
      );
      if (hit?.thread_id) threadId = hit.thread_id;
    }
  }
  if (!threadId) threadId = `thr-${uuid().slice(0, 6)}`;

  const allTargets = [...toList, ...ccList].map((x) => x.toLowerCase());
  const orgUsers = db
    .prepare("SELECT id, name, email, role_key FROM users WHERE active = 1 AND COALESCE(active_org_id, 'org-ekotech') = ?")
    .all(oid);

  let recipients = [];
  if (owner_user_id) {
    recipients = [{ id: owner_user_id }];
  } else {
    recipients = orgUsers.filter((u) => allTargets.includes(String(u.email || '').toLowerCase()));
    if (recipients.length === 0) {
      const primaryAdmin = db
        .prepare(
          "SELECT id, name, email FROM users WHERE active = 1 AND COALESCE(active_org_id, 'org-ekotech') = ? ORDER BY CASE WHEN role_key = 'admin' THEN 0 ELSE 1 END, created_at ASC LIMIT 1",
        )
        .get(oid);
      if (primaryAdmin) recipients = [primaryAdmin];
    }
  }

  const now = new Date().toISOString();
  const cleanText = String(body_text || '').trim() || String(body_html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
  const snippet = cleanText.slice(0, 120);
  const icsInvite = extractIcsInvite(db, {
    ics_raw,
    body_text: cleanText,
    attachments: ics_attachments,
  });
  const createdIds = [];

  let inviteReply = null;
  if (icsInvite?.ics_event?.method === 'REPLY') {
    try {
      inviteReply = applyInboundInviteReply(db, broadcast, createNotification, {
        orgId: oid,
        fromEmail: from_email,
        invite: icsInvite.ics_event,
      });
    } catch (err) {
      console.warn('[mail] could not apply calendar reply:', err?.message || err);
    }
  }

  for (const ru of recipients) {
    const id = `mail-${uuid().slice(0, 8)}`;
    db.prepare(
      `INSERT INTO emails
       (id, org_id, account_id, imap_uid, thread_id, folder, from_email, from_name, to_emails_json, cc_emails_json, bcc_emails_json, subject, body, body_html, snippet, labels_json, cloud_files_json, is_read, is_starred, priority, message_id, in_reply_to, references_header, direction, delivery_status, owner_user_id, created_at, ics_raw, ics_event_json)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      oid,
      account_id || null,
      imap_uid !== null && imap_uid !== undefined ? Number(imap_uid) : null,
      threadId,
      'inbox',
      String(from_email || '').trim(),
      String(from_name || from_email || 'Khách ngoài').trim(),
      JSON.stringify(toList),
      JSON.stringify(ccList),
      '[]',
      String(subject || '(Không có tiêu đề)').trim(),
      cleanText,
      String(body_html || ''),
      snippet,
      JSON.stringify(['Bên ngoài']),
      '[]',
      0,
      0,
      'normal',
      cleanMsgId,
      in_reply_to ? String(in_reply_to).trim() : null,
      references_header ? String(references_header).trim() : null,
      'inbound_external',
      'delivered',
      ru.id,
      now,
      icsInvite?.ics_raw || null,
      icsInvite ? JSON.stringify(icsInvite.ics_event) : null,
    );

    const ruleRes = applyMailRulesToEmail(db, { orgId: oid, userId: ru.id, emailId: id });
    const created = ruleRes.email || serializeEmail(db.prepare('SELECT * FROM emails WHERE id = ?').get(id));
    broadcast('mail:created', created, null, { orgId: created?.org_id || ru?.active_org_id || 'org-ekotech', userId: ru.id });
    if (createNotification) {
      createNotification(db, broadcast, {
        user_id: ru.id,
        org_id: oid,
        type: 'mail',
        title: `Email bên ngoài từ ${created.from_name}`,
        body: created.subject,
        target_tab: 'mail',
        target_id: created.id,
      });
    }
    createdIds.push(id);
  }

  return { deduplicated: false, thread_id: threadId, email_ids: createdIds, invite_reply: inviteReply };
}

export async function syncImapAccount(db, broadcast, createNotification, account) {
  const now = new Date().toISOString();
  if (!account?.imap_host || (!account?.imap_user && !account?.email_address)) {
    return { ok: false, synced: 0, error: 'Thiếu cấu hình máy chủ IMAP' };
  }
  const orgId = account.org_id || 'org-ekotech';
  let client = null;
  let maxUid = Number(account.imap_last_uid || 0);
  let synced = 0;

  try {
    const imapCheck = await assertPublicHostAsync(account.imap_host, { allowPrivateEnv: 'EKOFLOW_ALLOW_PRIVATE_MAIL_HOST' });
    if (!imapCheck.ok) {
      return { ok: false, synced: 0, error: imapCheck.error };
    }
    const { accessToken } =
      account.auth_type === 'oauth2' ? await ensureFreshOAuthAccessToken(db, account) : { accessToken: null };
    client = createImapClient(db, account, accessToken, imapCheck);
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      const existsCount = Number(client.mailbox?.exists || 0);
      if (maxUid > 0 || existsCount > 0) {
        const fetchRange =
          maxUid > 0
            ? { uid: `${maxUid + 1}:*` }
            : existsCount > 25
              ? `${Math.max(1, existsCount - 24)}:${existsCount}`
              : '1:*';
        for await (const msg of client.fetch(fetchRange, { uid: true, source: true })) {
          if (msg.uid <= Number(account.imap_last_uid || 0)) continue;
          const parsed = await simpleParser(msg.source);
          const fromFirst = parsed.from?.value?.[0];
          const toAddrs = (parsed.to?.value || []).map((v) => v.address).filter(Boolean);
          const ccAddrs = (parsed.cc?.value || []).map((v) => v.address).filter(Boolean);
          const refs = Array.isArray(parsed.references)
            ? parsed.references.join(' ')
            : parsed.references || null;

          const icsAtts = (parsed.attachments || []).filter((att) => {
            const fname = String(att?.filename || '').toLowerCase();
            const ctype = String(att?.contentType || '').toLowerCase();
            return ctype.includes('text/calendar') || fname.endsWith('.ics');
          });

          const res = ingestExternalEmail(db, broadcast, createNotification, {
            orgId,
            account_id: account.id,
            owner_user_id: account.user_id || null,
            imap_uid: msg.uid,
            from_email: fromFirst?.address || 'external@unknown',
            from_name: fromFirst?.name || fromFirst?.address || 'Khách ngoài',
            to_emails: toAddrs.length ? toAddrs : [account.email_address],
            cc_emails: ccAddrs,
            subject: parsed.subject || '(Không có tiêu đề)',
            body_text: parsed.text || '',
            body_html: parsed.html || '',
            message_id: parsed.messageId || null,
            in_reply_to: parsed.inReplyTo || null,
            references_header: refs,
            ics_attachments: icsAtts,
          });
          if (!res.deduplicated) synced++;
          if (msg.uid > maxUid) maxUid = msg.uid;
        }
      }
    } finally {
      lock.release();
    }
    db.prepare(
      "UPDATE mail_accounts SET imap_last_uid = ?, last_sync_at = ?, status = 'verified', last_error = NULL, updated_at = ? WHERE id = ?",
    ).run(maxUid, now, now, account.id);
    return { ok: true, synced, last_uid: maxUid };
  } catch (err) {
    const errMsg = err?.message || 'Đồng bộ IMAP thất bại';
    if (!errMsg.includes('OAuth2')) {
      db.prepare("UPDATE mail_accounts SET status = 'error', last_error = ?, updated_at = ? WHERE id = ?").run(
        errMsg,
        now,
        account.id,
      );
    }
    return { ok: false, synced, error: errMsg };
  } finally {
    try {
      if (client) await client.logout();
    } catch {}
  }
}

export function verifyInboundSignature(db, rawBody, signatureHeader) {
  const sig = String(signatureHeader || '').trim();
  if (!sig.startsWith('sha256=')) return { ok: false };
  const sigHex = sig.slice(7).toLowerCase();
  if (!/^[a-f0-9]{64}$/.test(sigHex)) return { ok: false };
  const sigBuf = Buffer.from(sigHex, 'hex');

  const accounts = db
    .prepare("SELECT * FROM mail_accounts WHERE active = 1 AND inbound_webhook_secret_enc != ''")
    .all();
  for (const acc of accounts) {
    try {
      const secret = decryptSecret(acc.inbound_webhook_secret_enc, {
        db,
        orgId: acc.org_id || 'org-ekotech',
        context: 'vault:secrets',
        aad: secretAad('mail_accounts', 'inbound_webhook_secret_enc', acc.id),
      });
      if (!secret) continue;
      const calcHex = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');
      const calcBuf = Buffer.from(calcHex, 'hex');
      if (calcBuf.length === sigBuf.length && crypto.timingSafeEqual(calcBuf, sigBuf)) {
        return { ok: true, account: acc };
      }
    } catch {}
  }
  return { ok: false };
}

const pendingUndoTimers = new Map();

export function cancelUndoOutboxTimer(emailId) {
  const existing = pendingUndoTimers.get(emailId);
  if (existing) {
    clearTimeout(existing);
    pendingUndoTimers.delete(emailId);
  }
}

export async function deliverEmailCopiesAndExternal(db, broadcast, rawEmailRow, createNotification = null) {
  if (!rawEmailRow) return null;
  const email = serializeEmail(rawEmailRow);
  const orgId = rawEmailRow.org_id || 'org-ekotech';
  const now = new Date().toISOString();

  const allUsers = db.prepare('SELECT id, name, email, active_org_id FROM users WHERE active = 1').all();
  const userByEmail = new Map(allUsers.map((u) => [String(u.email || '').toLowerCase(), u]));
  const isInternalAddr = (addr) => userByEmail.has(String(addr || '').toLowerCase());

  const toList = Array.isArray(email.to_emails) ? email.to_emails : [];
  const ccList = Array.isArray(email.cc_emails) ? email.cc_emails : [];
  const bccList = Array.isArray(email.bcc_emails) ? email.bcc_emails : [];
  const externalTo = toList.filter((a) => !isInternalAddr(a));
  const externalCc = ccList.filter((a) => !isInternalAddr(a));
  const externalBcc = bccList.filter((a) => !isInternalAddr(a));
  const hasExternal = externalTo.length + externalCc.length + externalBcc.length > 0;

  let dispatchOutboxId = null;

  if (email.separate_send && toList.length > 1) {
    for (const recipientAddr of toList) {
      const matched = userByEmail.get(String(recipientAddr || '').toLowerCase());
      if (matched) {
        const rxId = `mail-${uuid().slice(0, 8)}`;
        db.prepare(
          `INSERT INTO emails
           (id, org_id, thread_id, folder, from_email, from_name, to_emails_json, cc_emails_json, bcc_emails_json, subject, body, body_html, snippet, labels_json, cloud_files_json, is_read, is_starred, priority, message_id, in_reply_to, references_header, direction, delivery_status, separate_send, read_receipt, sender_account_id, owner_user_id, created_at, ics_raw, ics_event_json)
           VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
        ).run(
          rxId,
          orgId,
          email.thread_id,
          'inbox',
          email.from_email,
          email.from_name,
          JSON.stringify([recipientAddr]),
          '[]',
          '[]',
          email.subject,
          email.body,
          email.body_html || '',
          email.snippet || '',
          JSON.stringify(email.labels || []),
          JSON.stringify(email.cloud_files || []),
          0,
          0,
          email.priority || 'normal',
          email.message_id || null,
          email.in_reply_to || null,
          email.references_header || null,
          'internal',
          'delivered',
          1,
          email.read_receipt ? 1 : 0,
          email.sender_account_id || null,
          matched.id,
          now,
          rawEmailRow.ics_raw || null,
          rawEmailRow.ics_event_json || null,
        );
        const rxOrg = matched.active_org_id || orgId;
        const ruleRes = applyMailRulesToEmail(db, { orgId: rxOrg, userId: matched.id, emailId: rxId });
        const finalRx = ruleRes.email || serializeEmail(db.prepare('SELECT * FROM emails WHERE id = ?').get(rxId));
        broadcast('mail:created', finalRx, null, { orgId: rxOrg, userId: matched.id });
        if (matched.id !== email.owner_user_id) {
          if (createNotification) {
            createNotification(db, broadcast, {
              user_id: matched.id,
              org_id: orgId,
              type: 'mail',
              title: `Email mới từ ${email.from_name || email.from_email}`,
              body: email.subject || '(Không có tiêu đề)',
              target_tab: 'mail',
              target_id: rxId,
              urgent: email.priority === 'high',
            });
          }
          maybeTriggerOooAutoReply(db, broadcast, {
            recipientUser: matched,
            senderEmail: email.from_email,
            senderName: email.from_name,
            originalEmail: email,
            orgId,
          });
        }
      } else {
        const senderUser = db.prepare('SELECT * FROM users WHERE id = ?').get(email.owner_user_id) || { id: email.owner_user_id };
        const dispatch = await enqueueAndDispatchExternal(db, broadcast, {
          orgId,
          senderUser,
          emailRow: email,
          externalTo: [recipientAddr],
          externalCc: [],
          externalBcc: [],
          cloudFiles: email.cloud_files || [],
        });
        dispatchOutboxId = dispatch.outbox_id;
      }
    }
  } else {
    const internalUsers = new Map();
    for (const addr of [...toList, ...ccList, ...bccList]) {
      const matched = userByEmail.get(String(addr || '').toLowerCase());
      if (matched) internalUsers.set(matched.id, matched);
    }
    for (const ru of internalUsers.values()) {
      const rxId = `mail-${uuid().slice(0, 8)}`;
      db.prepare(
        `INSERT INTO emails
         (id, org_id, thread_id, folder, from_email, from_name, to_emails_json, cc_emails_json, bcc_emails_json, subject, body, body_html, snippet, labels_json, cloud_files_json, is_read, is_starred, priority, message_id, in_reply_to, references_header, direction, delivery_status, separate_send, read_receipt, sender_account_id, owner_user_id, created_at, ics_raw, ics_event_json)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        rxId,
        orgId,
        email.thread_id,
        'inbox',
        email.from_email,
        email.from_name,
        JSON.stringify(toList),
        JSON.stringify(ccList),
        '[]',
        email.subject,
        email.body,
        email.body_html || '',
        email.snippet || '',
        JSON.stringify(email.labels || []),
        JSON.stringify(email.cloud_files || []),
        0,
        0,
        email.priority || 'normal',
        email.message_id || null,
        email.in_reply_to || null,
        email.references_header || null,
        'internal',
        'delivered',
        0,
        email.read_receipt ? 1 : 0,
        email.sender_account_id || null,
        ru.id,
        now,
        rawEmailRow.ics_raw || null,
        rawEmailRow.ics_event_json || null,
      );
      const rxOrg = ru.active_org_id || orgId;
      const ruleRes = applyMailRulesToEmail(db, { orgId: rxOrg, userId: ru.id, emailId: rxId });
      const finalRx = ruleRes.email || serializeEmail(db.prepare('SELECT * FROM emails WHERE id = ?').get(rxId));
      broadcast('mail:created', finalRx, null, { orgId: rxOrg, userId: ru.id });
      if (ru.id !== email.owner_user_id) {
        if (createNotification) {
          createNotification(db, broadcast, {
            user_id: ru.id,
            org_id: orgId,
            type: 'mail',
            title: `Email mới từ ${email.from_name || email.from_email}`,
            body: email.subject || '(Không có tiêu đề)',
            target_tab: 'mail',
            target_id: rxId,
            urgent: email.priority === 'high',
          });
        }
        maybeTriggerOooAutoReply(db, broadcast, {
          recipientUser: ru,
          senderEmail: email.from_email,
          senderName: email.from_name,
          originalEmail: email,
          orgId,
        });
      }
    }

    if (hasExternal) {
      const senderUser = db.prepare('SELECT * FROM users WHERE id = ?').get(email.owner_user_id) || { id: email.owner_user_id };
      const dispatch = await enqueueAndDispatchExternal(db, broadcast, {
        orgId,
        senderUser,
        emailRow: email,
        externalTo,
        externalCc,
        externalBcc,
        cloudFiles: email.cloud_files || [],
      });
      dispatchOutboxId = dispatch.outbox_id;
    }
  }

  const updated = serializeEmail(db.prepare('SELECT * FROM emails WHERE id = ?').get(email.id));
  broadcast('mail:updated', updated, null, {
    orgId: updated?.org_id || orgId,
    userId: updated?.owner_user_id || email.owner_user_id,
  });
  return dispatchOutboxId ? { ...updated, outbox_id: dispatchOutboxId } : updated;
}

export async function flushUndoOutboxEmail(db, broadcast, emailId, createNotification = null) {
  cancelUndoOutboxTimer(emailId);
  const existingRow = db.prepare("SELECT * FROM emails WHERE id = ? AND folder = 'outbox'").get(emailId);
  if (!existingRow) return null;

  const email = serializeEmail(existingRow);
  const allUsers = db.prepare('SELECT email FROM users WHERE active = 1').all();
  const internalSet = new Set(allUsers.map((u) => String(u.email || '').toLowerCase()));
  const hasExternal = [...(email.to_emails || []), ...(email.cc_emails || []), ...(email.bcc_emails || [])].some(
    (a) => !internalSet.has(String(a || '').toLowerCase()),
  );

  const claim = db
    .prepare("UPDATE emails SET folder = 'sent', send_after = NULL, delivery_status = ? WHERE id = ? AND folder = 'outbox'")
    .run(hasExternal ? 'queued' : 'delivered', emailId);
  if (!claim.changes) return null;

  const freshRow = db.prepare('SELECT * FROM emails WHERE id = ?').get(emailId);
  return deliverEmailCopiesAndExternal(db, broadcast, freshRow, createNotification);
}

export function scheduleUndoOutboxFlush(db, broadcast, emailId, delayMs, createNotification = null) {
  cancelUndoOutboxTimer(emailId);
  const timer = setTimeout(() => {
    pendingUndoTimers.delete(emailId);
    flushUndoOutboxEmail(db, broadcast, emailId, createNotification).catch(() => {});
  }, Math.max(100, Number(delayMs) || 10_000));
  if (typeof timer.unref === 'function') timer.unref();
  pendingUndoTimers.set(emailId, timer);
}

export function wakeDueSnoozedEmails(db, broadcast, createNotification = null, { orgId = null, userId = null, nowIso = new Date().toISOString() } = {}) {
  let sql = 'SELECT * FROM emails WHERE snoozed_until IS NOT NULL AND snoozed_until <= ?';
  const params = [nowIso];
  if (orgId) {
    sql += " AND COALESCE(org_id, 'org-ekotech') = ?";
    params.push(orgId);
  }
  if (userId) {
    sql += ' AND owner_user_id = ?';
    params.push(userId);
  }
  const dueRows = db.prepare(sql).all(...params);
  let woken = 0;
  for (const row of dueRows) {
    const info = db
      .prepare("UPDATE emails SET snoozed_until = NULL, folder = 'inbox', is_read = 0 WHERE id = ? AND snoozed_until IS NOT NULL")
      .run(row.id);
    if (!info.changes) continue;
    woken += 1;
    const updated = serializeEmail(db.prepare('SELECT * FROM emails WHERE id = ?').get(row.id));
    broadcast('mail:updated', { ...updated, was_unread: false }, null, {
      orgId: updated?.org_id || 'org-ekotech',
      userId: updated?.owner_user_id,
    });
    if (createNotification && updated?.owner_user_id && updated.owner_user_id !== 'all') {
      createNotification(db, broadcast, {
        user_id: updated.owner_user_id,
        org_id: updated.org_id || 'org-ekotech',
        type: 'mail',
        title: 'Nhắc lại thư đã hoãn',
        body: updated.subject || '(Không có tiêu đề)',
        target_tab: 'mail',
        target_id: updated.id,
      });
    }
  }
  return woken;
}

export async function dispatchScheduledEmailRecord(db, broadcast, rawEmailRow, createNotification = null) {
  if (!rawEmailRow) return null;
  const email = serializeEmail(rawEmailRow);
  const allUsers = db.prepare('SELECT email FROM users WHERE active = 1').all();
  const internalSet = new Set(allUsers.map((u) => String(u.email || '').toLowerCase()));
  const hasExternal = [...(email.to_emails || []), ...(email.cc_emails || []), ...(email.bcc_emails || [])].some(
    (a) => !internalSet.has(String(a || '').toLowerCase()),
  );

  db.prepare("UPDATE emails SET folder = 'sent', scheduled_at = NULL, delivery_status = ? WHERE id = ?").run(
    hasExternal ? 'queued' : 'delivered',
    email.id,
  );
  const freshRow = db.prepare('SELECT * FROM emails WHERE id = ?').get(email.id);
  return deliverEmailCopiesAndExternal(db, broadcast, freshRow, createNotification);
}

export function startMailBackgroundWorker(db, broadcast, createNotification) {
  if (process.env.EKOFLOW_DISABLE_RATE_LIMIT === '1') return null;
  let running = false;

  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const nowIso = new Date().toISOString();
      const dueOutboxUndo = db
        .prepare("SELECT id FROM emails WHERE folder = 'outbox' AND send_after IS NOT NULL AND send_after <= ? LIMIT 20")
        .all(nowIso);
      for (const row of dueOutboxUndo) {
        await flushUndoOutboxEmail(db, broadcast, row.id, createNotification);
      }

      wakeDueSnoozedEmails(db, broadcast, createNotification, { nowIso });

      const dueScheduled = db
        .prepare("SELECT * FROM emails WHERE folder = 'scheduled' AND scheduled_at IS NOT NULL AND scheduled_at <= ? LIMIT 10")
        .all(nowIso);
      for (const row of dueScheduled) {
        await dispatchScheduledEmailRecord(db, broadcast, row, createNotification);
      }

      const dueOutbox = db
        .prepare(
          "SELECT id FROM mail_outbox WHERE status = 'failed' AND attempts < max_attempts AND next_retry_at IS NOT NULL AND next_retry_at <= ? LIMIT 10",
        )
        .all(nowIso);
      for (const row of dueOutbox) {
        await processOutboxItem(db, broadcast, row.id);
      }

      const imapAccounts = db
        .prepare("SELECT * FROM mail_accounts WHERE active = 1 AND imap_host != '' AND imap_user != ''")
        .all();
      for (const acc of imapAccounts) {
        await syncImapAccount(db, broadcast, createNotification, acc);
      }
    } catch {} finally {
      running = false;
    }
  };

  const timer = setInterval(tick, 10_000);
  if (typeof timer.unref === 'function') timer.unref();
  return timer;
}
