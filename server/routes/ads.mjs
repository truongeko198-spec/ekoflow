import express from 'express';
import { getUserOrgId, requireAuth } from '../auth.mjs';
import { ensureBillingAndAdsDefaults } from '../db.mjs';

export function createAdsRouter({ db }) {
  const router = express.Router();
  ensureBillingAndAdsDefaults(db);

  router.get('/chat-feed', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const sub = db.prepare('SELECT plan_code, status FROM org_subscriptions WHERE org_id = ?').get(orgId);

    const isPaidPro = Boolean(
      sub && (sub.plan_code === 'pro_monthly' || sub.plan_code === 'pro_annual') && sub.status === 'active',
    );

    if (isPaidPro) {
      return res.json({ ads: [], ad_free: true, dismiss_days: 3 });
    }

    const ads = db
      .prepare('SELECT id, badge, title, subtitle, cta_label, cta_action, cta_url, accent_tone FROM chat_ads WHERE active = 1 ORDER BY sort_order ASC, created_at ASC')
      .all();
    res.json({ ads, ad_free: false, dismiss_days: 3 });
  });

  return router;
}
