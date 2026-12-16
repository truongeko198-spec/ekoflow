import crypto from 'node:crypto';
import { v4 as uuid } from 'uuid';
import { decryptSecret } from '../cryptoVault.mjs';

function parseEvents(str) {
  try {
    const arr = JSON.parse(str || '[]');
    return Array.isArray(arr) ? arr : [];
  } catch {
    return [];
  }
}

export async function deliverSingleWebhook(db, hook, eventType, payload = {}) {
  const deliveryId = `whd-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  const bodyObj = {
    id: deliveryId,
    event: eventType,
    org_id: hook.org_id || 'org-ekotech',
    timestamp: now,
    data: payload,
  };
  const rawBody = JSON.stringify(bodyObj);
  const secret = decryptSecret(String(hook.secret || ''), { db, orgId: hook.org_id || 'org-ekotech' });
  const sig = crypto.createHmac('sha256', secret).update(rawBody).digest('hex');

  const startMs = Date.now();
  let statusCode = null;
  let responseBody = '';
  let success = 0;

  try {
    const res = await fetch(hook.url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-EkoFlow-Event': eventType,
        'X-EkoFlow-Delivery': deliveryId,
        'X-EkoFlow-Signature': `sha256=${sig}`,
      },
      body: rawBody,
      signal: AbortSignal.timeout(5000),
    });
    statusCode = res.status;
    responseBody = (await res.text().catch(() => '')).slice(0, 1000);
    success = res.ok ? 1 : 0;
  } catch (err) {
    statusCode = 0;
    responseBody = String(err?.message || 'Lỗi kết nối webhook').slice(0, 1000);
    success = 0;
  }

  const durationMs = Math.max(0, Date.now() - startMs);

  try {
    db.prepare(
      `INSERT INTO webhook_deliveries (id, webhook_id, org_id, event_type, payload_json, status_code, response_body, success, duration_ms, delivered_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      deliveryId,
      hook.id,
      hook.org_id || 'org-ekotech',
      eventType,
      rawBody,
      statusCode,
      responseBody,
      success,
      durationMs,
      now,
    );
    db.prepare('UPDATE enterprise_webhooks SET last_status = ?, last_triggered_at = ? WHERE id = ?').run(
      statusCode,
      now,
      hook.id,
    );
  } catch {
    // non-fatal delivery log error
  }

  return {
    id: deliveryId,
    webhook_id: hook.id,
    org_id: hook.org_id || 'org-ekotech',
    event_type: eventType,
    payload_json: rawBody,
    status_code: statusCode,
    response_body: responseBody,
    success: Boolean(success),
    duration_ms: durationMs,
    delivered_at: now,
  };
}

export async function dispatchWebhookEvent(db, orgId, eventType, payload = {}) {
  try {
    const resolvedOrg = orgId || 'org-ekotech';
    const hooks = db
      .prepare("SELECT * FROM enterprise_webhooks WHERE COALESCE(org_id, 'org-ekotech') = ? AND enabled = 1")
      .all(resolvedOrg);
    const matched = hooks.filter((h) => {
      const evs = parseEvents(h.events_json);
      return evs.includes('*') || evs.includes(eventType);
    });
    if (matched.length === 0) return [];
    const results = await Promise.allSettled(
      matched.map((hook) => deliverSingleWebhook(db, hook, eventType, payload)),
    );
    return results.map((r) => (r.status === 'fulfilled' ? r.value : null)).filter(Boolean);
  } catch {
    return [];
  }
}
