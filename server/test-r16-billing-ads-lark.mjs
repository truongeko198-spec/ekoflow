import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';

const TEST_PORT = 3861;
const OPS_PORT = 3862;
const BASE = `http://127.0.0.1:${TEST_PORT}`;
const OPS_BASE = `http://127.0.0.1:${OPS_PORT}`;
const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r16-billing-'));
const TMP_DB = path.join(TMP_ROOT, 'data', 'ekoflow-v2.db');

let passed = 0;
async function step(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

async function waitForHealth(baseUrl) {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${baseUrl}/api/health`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Server at ${baseUrl} failed to become healthy`);
}

function makeClient(baseUrl, token = null) {
  const call = async (method, url, body) => {
    const r = await fetch(`${baseUrl}${url}`, {
      method,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const data = await r.json().catch(() => ({}));
    return { status: r.status, data };
  };
  return {
    token,
    get: (u) => call('GET', u),
    post: (u, b = {}) => call('POST', u, b),
    patch: (u, b = {}) => call('PATCH', u, b),
    del: (u) => call('DELETE', u),
  };
}

const serverProc = spawn('node', ['server/index.mjs'], {
  cwd: path.resolve('.'),
  env: {
    ...process.env,
    PORT: String(TEST_PORT),
    EKOFLOW_OPS_PORT: String(OPS_PORT),
    EKOFLOW_DISABLE_PUBLIC_OPS: '1',
    EKOFLOW_DISABLE_RATE_LIMIT: '1',
    EKOFLOW_DATA_ROOT: TMP_ROOT,
    EKOFLOW_DB_PATH: TMP_DB,
  },
  stdio: ['ignore', 'pipe', 'pipe'],
});

serverProc.stderr.on('data', (d) => process.stderr.write(d));

try {
  await waitForHealth(BASE);
  await waitForHealth(OPS_BASE);
  console.log('\nR16 15-Seat Startup Rule, Card + VietQR Billing, Chat Ads & Lark Parity Suite');

  const anon = makeClient(BASE);
  let founderClient;
  let startupOrgCode;
  let secondStartupOrgCode;
  let opsClient;
  let qrInvoiceId;

  await step('Disposable emails blocked on registration; new Startup defaults to max_users = 15', async () => {
    const spamReg = await anon.post('/api/auth/register', {
      name: 'Spammer',
      email: 'bot1@mailinator.com',
      password: 'Password123',
      company_name: 'Spam Co',
    });
    assert.equal(spamReg.status, 400);

    const reg = await anon.post('/api/auth/register', {
      name: 'Founder Nova',
      email: 'founder@novatech.io',
      password: 'Password123',
      company_name: 'NovaTech Startup',
    });
    assert.equal(reg.status, 201);
    founderClient = makeClient(BASE, reg.data.token);

    const summary = await founderClient.get('/api/billing/summary');
    assert.equal(summary.status, 200);
    assert.equal(summary.data.max_users, 15);
    assert.equal(summary.data.active_users, 1);
    assert.equal(summary.data.free_seat_limit, 15);
    assert.equal(summary.data.pricing.monthly_usd, 2.5);
    assert.equal(summary.data.pricing.annual_usd, 1.99);
    startupOrgCode = summary.data.org.org_code;

    const opsLogin = await makeClient(OPS_BASE).post('/api/auth/login', {
      email: 'minhanh@ekotech.io.vn',
      password: '123456',
    });
    assert.equal(opsLogin.status, 200);
    opsClient = makeClient(OPS_BASE, opsLogin.data.token);
  });

  await step('Anti-spam cap allows at most 2 Free Startups per founder account (3rd blocked with 402)', async () => {
    const org2 = await founderClient.post('/api/orgs', { name: 'Nova Second Free Org' });
    assert.equal(org2.status, 201);
    secondStartupOrgCode = org2.data.organization.org_code;
    assert.equal(org2.data.organization.max_users, 15);

    const org3 = await founderClient.post('/api/orgs', { name: 'Nova Third Spam Org' });
    assert.equal(org3.status, 402);
    assert.equal(org3.data.code, 'FREE_ORG_LIMIT_REACHED');

    // Switch back to first startup org for seat-cap testing
    const orgsRes = await founderClient.get('/api/orgs');
    const firstOrg = orgsRes.data.organizations.find((o) => o.org_code === startupOrgCode);
    await founderClient.post('/api/orgs/switch', { org_id: firstOrg.id });
  });

  await step('Enforce 15-seat cap: seats 2..15 succeed, seat #16 blocked with 402 on both /admin/users and /orgs/join', async () => {
    for (let i = 2; i <= 15; i++) {
      const addRes = await founderClient.post('/api/admin/users', {
        name: `Member ${i}`,
        email: `member${i}@novatech.io`,
        role_key: 'member',
      });
      assert.equal(addRes.status, 201, `Seat #${i} should be allowed`);
    }

    // Seat #16 via admin user creation -> 402 SEAT_LIMIT_EXCEEDED
    const blockedAdd = await founderClient.post('/api/admin/users', {
      name: 'Member 16',
      email: 'member16@novatech.io',
    });
    assert.equal(blockedAdd.status, 402);
    assert.equal(blockedAdd.data.code, 'SEAT_LIMIT_EXCEEDED');
    assert.equal(blockedAdd.data.max_users, 15);
    assert.equal(blockedAdd.data.pricing.monthly_usd, 2.5);
    assert.equal(blockedAdd.data.pricing.annual_usd, 1.99);

    // Seat #16 via self-join with org_code -> 402 SEAT_LIMIT_EXCEEDED
    const outsiderReg = await anon.post('/api/auth/register', {
      name: 'Outsider Joiner',
      email: 'joiner16@novatech.io',
      password: 'Password123',
      company_name: 'Temp Joiner Co',
    });
    assert.equal(outsiderReg.status, 201);
    const outsiderClient = makeClient(BASE, outsiderReg.data.token);
    const joinBlocked = await outsiderClient.post('/api/orgs/join', { org_code: startupOrgCode });
    assert.equal(joinBlocked.status, 402);
    assert.equal(joinBlocked.data.code, 'SEAT_LIMIT_EXCEEDED');
  });

  await step('Quote calculation matches $2.50 monthly & $1.99/user/month annual', async () => {
    const qMonth = await founderClient.post('/api/billing/quote', { seats: 20, billing_cycle: 'monthly' });
    assert.equal(qMonth.status, 200);
    assert.equal(qMonth.data.total_usd, 50);

    const qYear = await founderClient.post('/api/billing/quote', { seats: 20, billing_cycle: 'annual' });
    assert.equal(qYear.status, 200);
    assert.equal(qYear.data.total_usd, Number((20 * 1.99 * 12).toFixed(2)));
    assert.ok(qYear.data.savings_usd > 100);
  });

  await step('Free org receives subtle dismissible chat ads; upgrading via Card unlocks seats & hides ads', async () => {
    const adsBefore = await founderClient.get('/api/ads/chat-feed');
    assert.equal(adsBefore.status, 200);
    assert.equal(adsBefore.data.ad_free, false);
    assert.equal(adsBefore.data.dismiss_days, 3);
    assert.ok(adsBefore.data.ads.length >= 1);

    // Invalid Luhn card rejected
    const badCard = await founderClient.post('/api/billing/checkout/card', {
      seats: 20,
      billing_cycle: 'annual',
      cardholder_name: 'FOUNDER NOVA',
      card_number: '4111111111111112',
      exp_month: '12',
      exp_year: '2028',
      cvc: '123',
    });
    assert.equal(badCard.status, 400);

    // Valid Luhn test Visa accepted & masked
    const okCard = await founderClient.post('/api/billing/checkout/card', {
      seats: 20,
      billing_cycle: 'annual',
      cardholder_name: 'FOUNDER NOVA',
      card_number: '4111111111111111',
      exp_month: '12',
      exp_year: '2028',
      cvc: '123',
    });
    assert.equal(okCard.status, 200);
    assert.equal(okCard.data.max_users, 20);
    assert.equal(okCard.data.invoice.card_last4, '1111');
    assert.equal(okCard.data.invoice.card_brand, 'Visa');

    // Seat #16 now succeeds!
    const seat16 = await founderClient.post('/api/admin/users', {
      name: 'Member 16 Unlocked',
      email: 'member16.ok@novatech.io',
    });
    assert.equal(seat16.status, 201);

    // Pro org becomes ad-free!
    const adsAfter = await founderClient.get('/api/ads/chat-feed');
    assert.equal(adsAfter.status, 200);
    assert.equal(adsAfter.data.ad_free, true);
    assert.equal(adsAfter.data.ads.length, 0);

    // Verify raw PAN is never stored anywhere in DB
    const rawDb = new DatabaseSync(TMP_DB);
    const invRow = rawDb.prepare('SELECT * FROM billing_invoices WHERE id = ?').get(okCard.data.invoice.id);
    assert.ok(!JSON.stringify(invRow).includes('4111111111111111'));
    rawDb.close();
  });

  await step('VietQR checkout generates QR payload & confirms upgrade idempotently', async () => {
    // Switch to 2nd Free org, create QR invoice for 18 seats monthly
    const orgsRes = await founderClient.get('/api/orgs');
    const secondOrg = orgsRes.data.organizations.find((o) => o.org_code === secondStartupOrgCode);
    await founderClient.post('/api/orgs/switch', { org_id: secondOrg.id });

    const qrRes = await founderClient.post('/api/billing/checkout/qr', {
      seats: 18,
      billing_cycle: 'monthly',
    });
    assert.equal(qrRes.status, 201);
    assert.equal(qrRes.data.invoice.status, 'pending');
    assert.ok(qrRes.data.invoice.qr_image_url.includes('vietqr.io'));
    assert.ok(qrRes.data.invoice.transfer_content.startsWith('EKOFLOW'));
    qrInvoiceId = qrRes.data.invoice.id;

    // Confirm via Ops Console approve endpoint & idempotent confirm
    const opApprove = await opsClient.post(`/api/platform/billing/invoices/${qrInvoiceId}/approve`, {});
    assert.equal(opApprove.status, 200);
    assert.equal(opApprove.data.invoice.status, 'paid');

    const idemp = await founderClient.post(`/api/billing/invoices/${qrInvoiceId}/confirm`, {});
    assert.equal(idemp.status, 200);
    assert.equal(idemp.data.idempotent, true);
    assert.equal(idemp.data.max_users, 18);
  });

  await step('Mark-all-read & Ops Billing/Ads management APIs work cleanly', async () => {
    const markAll = await founderClient.post('/api/channels/mark-all-read', {});
    assert.equal(markAll.status, 200);
    assert.equal(markAll.data.ok, true);

    const opsBilling = await opsClient.get('/api/platform/billing/overview');
    assert.equal(opsBilling.status, 200);
    assert.ok(opsBilling.data.stats.paid_orgs >= 2);
    assert.ok(opsBilling.data.ads.length >= 3);

    const newAd = await opsClient.post('/api/platform/ads', {
      badge: 'Ops Test',
      title: 'Gợi ý tối ưu không gian Startup',
      subtitle: 'Hỗ trợ kỹ thuật 1-1 cùng EkoTech.',
      cta_label: 'Liên hệ',
    });
    assert.equal(newAd.status, 201);
    const delAd = await opsClient.del(`/api/platform/ads/${newAd.data.id}`);
    assert.equal(delAd.status, 200);
  });

  console.log(`\nALL ${passed}/${passed} R16 BILLING, ADS & LARK PARITY CHECKS PASSED!\n`);
} finally {
  serverProc.kill();
  await new Promise((r) => setTimeout(r, 300));
  fs.rmSync(TMP_ROOT, { recursive: true, force: true });
}
