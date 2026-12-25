const DEFAULT_STATE = {
  consecutive_failures: 0,
  is_down: false,
  last_error: null,
  last_checked_at: null,
  last_recovered_at: null,
  last_disk_alert_at: null,
  last_backup_alert_id: null,
};

async function readState(kv) {
  if (!kv) return { ...DEFAULT_STATE };
  try {
    const raw = await kv.get('state', { type: 'json' });
    if (raw && typeof raw === 'object') {
      return { ...DEFAULT_STATE, ...raw };
    }
  } catch {}
  return { ...DEFAULT_STATE };
}

async function writeState(kv, state) {
  if (!kv) return;
  await kv.put('state', JSON.stringify(state));
}

async function sendTelegramAlert(fetchFn, env, text) {
  const token = String(env?.TELEGRAM_BOT_TOKEN || '').trim();
  const chatId = String(env?.TELEGRAM_CHAT_ID || '').trim();
  if (!token || !chatId) return false;
  try {
    const resp = await fetchFn(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text }),
    });
    return resp.ok;
  } catch {
    return false;
  }
}

/**
 * Evaluate EkoFlow /api/health endpoint, alerting on 2 consecutive failures and recovery.
 */
export async function checkHealthAndAlert({ fetchFn = fetch, stateStore = null, env = {}, now = new Date() } = {}) {
  const healthUrl = String(env?.HEALTH_URL || 'https://app.ekotech.io.vn/api/health').trim();
  const state = await readState(stateStore || env?.HEALTH_STATE);
  const nowIso = now.toISOString();
  const alertsSent = [];

  let ok = false;
  let errorDetail = '';
  let payload = null;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const resp = await fetchFn(healthUrl, { signal: controller.signal });
      if (!resp.ok) {
        errorDetail = `HTTP ${resp.status}`;
      } else {
        payload = await resp.json();
        ok = Boolean(payload?.ok);
        if (!ok) errorDetail = `db=${payload?.db || 'unknown'}`;
      }
    } finally {
      clearTimeout(timer);
    }
  } catch (err) {
    errorDetail = err?.message || 'Fetch error';
  }

  state.last_checked_at = nowIso;

  if (!ok) {
    state.consecutive_failures += 1;
    state.last_error = errorDetail;
    // Alert only on 2nd consecutive failure (avoid single transient hiccup AND avoid repeat spam)
    if (state.consecutive_failures >= 2 && !state.is_down) {
      state.is_down = true;
      const msg = `[EkoFlow DOWN] Máy chủ không phản hồi ${state.consecutive_failures} lần liên tiếp (${healthUrl}). Lỗi: ${errorDetail}`;
      await sendTelegramAlert(fetchFn, env, msg);
      alertsSent.push({ type: 'down', message: msg });
    }
    await writeState(stateStore || env?.HEALTH_STATE, state);
    return { ok: false, state, alertsSent };
  }

  // Recovered from outage
  if (state.is_down) {
    state.is_down = false;
    state.last_recovered_at = nowIso;
    const msg = `[EkoFlow RECOVERED] Máy chủ đã hoạt động trở lại (${healthUrl}). Uptime: ${payload?.uptime_sec ?? 0}s.`;
    await sendTelegramAlert(fetchFn, env, msg);
    alertsSent.push({ type: 'recovered', message: msg });
  }
  state.consecutive_failures = 0;
  state.last_error = null;

  // Optional proactive alerts from /api/health disk & backup fields
  const freePct = payload?.disk?.free_pct;
  if (typeof freePct === 'number' && freePct < 15) {
    const lastAlertMs = state.last_disk_alert_at ? Date.parse(state.last_disk_alert_at) : 0;
    if (!lastAlertMs || now.getTime() - lastAlertMs >= 6 * 3600_000) {
      state.last_disk_alert_at = nowIso;
      const msg = `[EkoFlow DISK LOW] Ổ đĩa máy chủ chỉ còn ${freePct}% trống.`;
      await sendTelegramAlert(fetchFn, env, msg);
      alertsSent.push({ type: 'disk_low', message: msg });
    }
  }

  if (payload?.backup?.status === 'failed' && payload?.backup?.id && payload.backup.id !== state.last_backup_alert_id) {
    state.last_backup_alert_id = payload.backup.id;
    const msg = `[EkoFlow BACKUP FAILED] Lần backup ${payload.backup.id} báo lỗi: ${payload.backup.message || 'Unknown error'}`;
    await sendTelegramAlert(fetchFn, env, msg);
    alertsSent.push({ type: 'backup_failed', message: msg });
  }

  await writeState(stateStore || env?.HEALTH_STATE, state);
  return { ok: true, state, payload, alertsSent };
}

export default {
  async scheduled(_event, env, ctx) {
    ctx.waitUntil(checkHealthAndAlert({ env }));
  },
  async fetch(_request, env) {
    const result = await checkHealthAndAlert({ env });
    return new Response(JSON.stringify({ ok: result.ok, state: result.state }), {
      status: result.ok ? 200 : 503,
      headers: { 'Content-Type': 'application/json' },
    });
  },
};
