import assert from 'node:assert/strict';
import { checkHealthAndAlert } from '../src/index.mjs';

function makeMemoryKv() {
  const map = new Map();
  return {
    async get(key, opts) {
      const v = map.get(key);
      if (v === undefined) return null;
      return opts?.type === 'json' ? JSON.parse(v) : v;
    },
    async put(key, val) {
      map.set(key, String(val));
    },
  };
}

async function run() {
  const kv = makeMemoryKv();
  const sentTelegram = [];
  let nextHealth = { ok: true, status: 200, body: { ok: true, uptime_sec: 120, disk: { free_pct: 60 }, backup: { id: 'b1', status: 'ok' } } };

  const mockFetch = async (url, init = {}) => {
    if (String(url).startsWith('https://api.telegram.org/')) {
      const parsed = JSON.parse(init.body || '{}');
      sentTelegram.push(parsed.text);
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }
    if (!nextHealth.ok) {
      return new Response('down', { status: nextHealth.status || 502 });
    }
    return new Response(JSON.stringify(nextHealth.body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });
  };

  const env = {
    HEALTH_URL: 'https://pilot.test/api/health',
    TELEGRAM_BOT_TOKEN: 'bot-tok',
    TELEGRAM_CHAT_ID: 'chat-123',
  };

  // 1. Healthy baseline
  const r0 = await checkHealthAndAlert({ fetchFn: mockFetch, stateStore: kv, env });
  assert.equal(r0.ok, true);
  assert.equal(sentTelegram.length, 0);

  // 2. First failure -> silent (consecutive=1)
  nextHealth = { ok: false, status: 502 };
  const r1 = await checkHealthAndAlert({ fetchFn: mockFetch, stateStore: kv, env });
  assert.equal(r1.ok, false);
  assert.equal(r1.state.consecutive_failures, 1);
  assert.equal(r1.state.is_down, false);
  assert.equal(sentTelegram.length, 0);

  // 3. Second failure -> triggers Telegram DOWN alert
  const r2 = await checkHealthAndAlert({ fetchFn: mockFetch, stateStore: kv, env });
  assert.equal(r2.ok, false);
  assert.equal(r2.state.consecutive_failures, 2);
  assert.equal(r2.state.is_down, true);
  assert.equal(sentTelegram.length, 1);
  assert.match(sentTelegram[0], /DOWN/);

  // 4. Third failure -> no duplicate DOWN spam
  const r3 = await checkHealthAndAlert({ fetchFn: mockFetch, stateStore: kv, env });
  assert.equal(r3.state.consecutive_failures, 3);
  assert.equal(sentTelegram.length, 1);

  // 5. Recovery -> sends RECOVERED alert
  nextHealth = { ok: true, status: 200, body: { ok: true, uptime_sec: 15, disk: { free_pct: 50 }, backup: { id: 'b2', status: 'ok' } } };
  const r4 = await checkHealthAndAlert({ fetchFn: mockFetch, stateStore: kv, env });
  assert.equal(r4.ok, true);
  assert.equal(r4.state.is_down, false);
  assert.equal(r4.state.consecutive_failures, 0);
  assert.equal(sentTelegram.length, 2);
  assert.match(sentTelegram[1], /RECOVERED/);

  // 6. Low disk (< 15%) and failed backup trigger proactive alerts
  nextHealth = {
    ok: true,
    status: 200,
    body: { ok: true, uptime_sec: 200, disk: { free_pct: 12.4 }, backup: { id: 'b-fail-1', status: 'failed', message: 'rclone error' } },
  };
  const r5 = await checkHealthAndAlert({ fetchFn: mockFetch, stateStore: kv, env });
  assert.equal(sentTelegram.length, 4);
  assert.match(sentTelegram[2], /DISK LOW/);
  assert.match(sentTelegram[3], /BACKUP FAILED/);

  console.log('ALL CLOUD HEALTH WORKER TESTS PASSED (6 scenarios)!');
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
