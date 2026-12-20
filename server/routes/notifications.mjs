import express from 'express';
import { getUserOrgId, hasPermission, requireAuth } from '../auth.mjs';
import { checkOutboundUrl, privateWebhooksAllowed } from '../utils/safeOutbound.mjs';
import {
  ensureVapidKeys,
  getUserNotificationPrefs,
  registerPushSubscription,
  runNotificationSchedulerTick,
  updateUserNotificationPrefs,
} from '../pushEngine.mjs';

export function createNotificationsRouter({ db, broadcast, createNotification }) {
  const router = express.Router();

  router.get('/push/vapid-public-key', requireAuth, (_req, res) => {
    const { publicKey } = ensureVapidKeys(db);
    res.json({ publicKey });
  });

  router.get('/push/subscriptions', requireAuth, (req, res) => {
    const subs = db
      .prepare('SELECT id, org_id, user_id, endpoint, device_label, created_at, last_used_at FROM push_subscriptions WHERE user_id = ? ORDER BY created_at DESC')
      .all(req.user.id);
    res.json({ subscriptions: subs, count: subs.length });
  });

  router.post('/push/subscribe', requireAuth, (req, res) => {
    const { subscription, endpoint, keys, device_label = '' } = req.body || {};
    const subEndpoint = subscription?.endpoint || endpoint;
    const p256dh = subscription?.keys?.p256dh || keys?.p256dh;
    const auth = subscription?.keys?.auth || keys?.auth;
    if (!subEndpoint || !p256dh || !auth) {
      return res.status(400).json({ error: 'Thiếu thông tin đăng ký thông báo đẩy' });
    }
    const epCheck = checkOutboundUrl(subEndpoint);
    if (!epCheck.ok) {
      return res.status(400).json({ error: epCheck.error, code: 'INVALID_PUSH_ENDPOINT' });
    }
    if (!privateWebhooksAllowed() && !epCheck.url.startsWith('https://')) {
      return res.status(400).json({ error: 'Địa chỉ nhận thông báo đẩy phải dùng HTTPS', code: 'INVALID_PUSH_ENDPOINT' });
    }
    const orgId = getUserOrgId(req);
    const saved = registerPushSubscription(db, {
      userId: req.user.id,
      orgId,
      endpoint: subEndpoint,
      p256dh,
      auth,
      userAgent: req.headers['user-agent'] || '',
      deviceLabel: device_label,
    });
    res.status(201).json({ ok: true, subscription: saved });
  });

  router.post('/push/unsubscribe', requireAuth, (req, res) => {
    const endpoint = String(req.body?.endpoint || '').trim();
    if (endpoint) {
      db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').run(req.user.id, endpoint);
    } else {
      db.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').run(req.user.id);
    }
    res.json({ ok: true });
  });

  router.post('/push/test', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const title = String(req.body?.title || 'Thông báo thử nghiệm từ EkoFlow').trim();
    const body = String(req.body?.body || 'Hệ thống thông báo đẩy đa kênh đang hoạt động ổn định.').trim();
    const created = createNotification(db, broadcast, {
      user_id: req.user.id,
      org_id: orgId,
      type: 'info',
      title,
      body,
      target_tab: 'home',
      urgent: Boolean(req.body?.urgent),
    });
    res.status(201).json({ ok: true, notification: created });
  });

  router.get('/notifications/preferences', requireAuth, (req, res) => {
    const prefs = getUserNotificationPrefs(db, req.user.id);
    res.json(prefs);
  });

  router.patch('/notifications/preferences', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const updated = updateUserNotificationPrefs(db, req.user.id, orgId, req.body || {});
    res.json(updated);
  });

  router.post('/notifications/run-checks', requireAuth, (req, res) => {
    if (!hasPermission(db, req.user, '*') && !req.user.is_platform_admin) {
      return res.status(403).json({ error: 'Chỉ quản trị viên mới được kích hoạt kiểm tra thông báo hệ thống' });
    }
    let nowDate = new Date();
    const rawNow = req.body?.now;
    if (rawNow && (process.env.EKOFLOW_DISABLE_RATE_LIMIT === '1' || hasPermission(db, req.user, '*'))) {
      const parsed = new Date(rawNow);
      if (Number.isFinite(parsed.getTime())) nowDate = parsed;
    }
    const result = runNotificationSchedulerTick(db, broadcast, createNotification, nowDate);
    res.json({ ok: true, ...result });
  });

  return router;
}
