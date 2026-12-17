import express from 'express';
import { isPlatformOperator, requirePermission, writeAudit } from '../auth.mjs';
import { getCloudStats } from '../cloud.mjs';
import { decryptSecret, encryptSecret, secretAad } from '../cryptoVault.mjs';
import { GeminiError, generateGeminiText, getGeminiModel, maskSecret } from '../utils/gemini.mjs';
import {
  getOrgGeminiKeyRow,
  getTranslateDictionaryMode,
  isPlausibleGeminiKey,
  setOrgGeminiCipher,
  setTranslateDictionaryMode,
} from '../utils/orgAiSettings.mjs';
import { getPilotMailDriverStatus } from '../utils/pilotMailer.mjs';
import { getPlanStorageQuotaBytes } from '../utils/planConfig.mjs';

/**
 * R32 mục 1 bản gọn: trang Cấu hình công ty cho admin.
 * - Khóa Gemini (mã hóa, chỉ hiện 4 ký tự cuối, có nút thử), chế độ từ điển cho dịch.
 * - Mail công ty: chỉ đọc trạng thái hộp thư công ty (cấu hình ở mục Email) và mail hệ thống.
 * - Lưu trữ: dung lượng đã dùng / hạn mức theo gói (chỉ EkoTech đổi gói và hạn mức).
 */
export function createOrgConfigRouter({ db }) {
  const router = express.Router();
  const adminOnly = requirePermission(db, '*');
  const orgOf = (req) => req.user?.active_org_id || 'org-ekotech';

  function readMaskedKey(orgId) {
    const row = getOrgGeminiKeyRow(db, orgId);
    if (!row?.value) return { configured: false, masked: '', updated_at: null, readable: true };
    try {
      const plain = decryptSecret(row.value, {
        db,
        orgId,
        aad: secretAad('bot_settings', 'value', row.key || `${orgId}:gemini_api_key`),
      });
      return { configured: true, masked: maskSecret(plain), updated_at: row.updated_at || null, readable: true };
    } catch {
      return { configured: true, masked: '', updated_at: row.updated_at || null, readable: false };
    }
  }

  function readOrgMailAccount(orgId) {
    try {
      const acc = db
        .prepare(
          "SELECT email_address, status, smtp_host, last_error, updated_at FROM mail_accounts WHERE COALESCE(org_id, 'org-ekotech') = ? AND (user_id IS NULL OR user_id = '') AND active = 1 ORDER BY is_default DESC, updated_at DESC LIMIT 1",
        )
        .get(orgId);
      if (!acc) return { configured: false };
      return {
        configured: Boolean(acc.smtp_host),
        email: acc.email_address,
        status: acc.status,
        smtp_host: acc.smtp_host,
        has_error: Boolean(acc.last_error),
        updated_at: acc.updated_at,
      };
    } catch {
      return { configured: false };
    }
  }

  function readStorage(orgId) {
    const org = db.prepare('SELECT plan, storage_quota_bytes FROM organizations WHERE id = ?').get(orgId) || {};
    const quota = Number(org.storage_quota_bytes || getPlanStorageQuotaBytes(org.plan));
    let used = 0;
    try {
      const stats = getCloudStats(db, orgId);
      used = Number(stats?.total_used_bytes ?? stats?.logical_bytes ?? 0);
    } catch {
      used = 0;
    }
    return { plan: org.plan || null, quota_bytes: quota, used_bytes: used };
  }

  function buildConfig(req) {
    const orgId = orgOf(req);
    const mailDriver = getPilotMailDriverStatus();
    return {
      ai: {
        provider: 'gemini',
        model: getGeminiModel(),
        key: readMaskedKey(orgId),
        dictionary_mode: getTranslateDictionaryMode(db, orgId),
      },
      mail: {
        company_account: readOrgMailAccount(orgId),
        system_driver: mailDriver.configured ? mailDriver.driver : null,
      },
      storage: { ...readStorage(orgId), can_change_plan: isPlatformOperator(req) },
    };
  }

  router.get('/admin/org-config', adminOnly, (req, res) => {
    res.json(buildConfig(req));
  });

  router.put('/admin/org-config/ai', adminOnly, (req, res) => {
    const orgId = orgOf(req);
    const body = req.body || {};
    const changes = {};
    if (body.api_key !== undefined) {
      const key = String(body.api_key || '').trim();
      if (!isPlausibleGeminiKey(key)) {
        return res.status(400).json({ error: 'Khóa Gemini không đúng định dạng', code: 'GEMINI_KEY_INVALID' });
      }
      setOrgGeminiCipher(db, orgId, encryptSecret(key, { db, orgId, aad: secretAad('bot_settings', 'value', `${orgId}:gemini_api_key`) }));
      changes.gemini_key = 'set';
    }
    if (body.dictionary_mode !== undefined) {
      setTranslateDictionaryMode(db, orgId, Boolean(body.dictionary_mode));
      changes.dictionary_mode = Boolean(body.dictionary_mode);
    }
    if (!Object.keys(changes).length) {
      return res.status(400).json({ error: 'Không có thay đổi nào', code: 'NO_CHANGES' });
    }
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'org.config_ai_update', target_type: 'org', target_id: orgId, detail: changes });
    res.json(buildConfig(req));
  });

  router.delete('/admin/org-config/ai/key', adminOnly, (req, res) => {
    const orgId = orgOf(req);
    setOrgGeminiCipher(db, orgId, null);
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'org.config_ai_update', target_type: 'org', target_id: orgId, detail: { gemini_key: 'removed' } });
    res.json(buildConfig(req));
  });

  // Thử khóa: dùng khóa vừa nhập (chưa lưu) hoặc khóa đã lưu. Giới hạn 5 lần/phút mỗi công ty.
  const testHits = new Map();
  router.post('/admin/org-config/ai/test', adminOnly, async (req, res) => {
    const orgId = orgOf(req);
    const now = Date.now();
    const hits = (testHits.get(orgId) || []).filter((t) => now - t < 60_000);
    if (hits.length >= 5) {
      return res.status(429).json({ error: 'Thử quá nhiều lần, vui lòng đợi 1 phút', code: 'AI_TEST_COOLDOWN' });
    }
    hits.push(now);
    testHits.set(orgId, hits);

    let key = String(req.body?.api_key || '').trim();
    if (key) {
      if (!isPlausibleGeminiKey(key)) {
        return res.status(400).json({ error: 'Khóa Gemini không đúng định dạng', code: 'GEMINI_KEY_INVALID' });
      }
    } else {
      const row = getOrgGeminiKeyRow(db, orgId);
      if (!row?.value) return res.status(503).json({ error: 'Chưa có khóa Gemini để thử', code: 'AI_NOT_CONFIGURED' });
      try {
        key = decryptSecret(row.value, {
          db,
          orgId,
          aad: secretAad('bot_settings', 'value', row.key || `${orgId}:gemini_api_key`),
        });
      } catch {
        return res.status(500).json({ error: 'Không đọc được khóa đã lưu, hãy nhập lại khóa', code: 'GEMINI_KEY_UNREADABLE' });
      }
    }
    const started = Date.now();
    try {
      await generateGeminiText({ apiKey: key, prompt: 'Reply with the single word: OK', timeoutMs: 12000 });
      return res.json({ ok: true, model: getGeminiModel(), latency_ms: Date.now() - started });
    } catch (err) {
      const e = err instanceof GeminiError ? err : new GeminiError('lỗi không xác định');
      return res.status(e.status === 503 ? 503 : 502).json({ ok: false, error: `Dịch vụ AI lỗi: ${e.message}`, code: e.code });
    }
  });

  return router;
}
