import crypto from 'node:crypto';
import express from 'express';
import { v4 as uuid } from 'uuid';
import { getUserOrgId, hasPermission, isPlatformOperator, requireAuth, requirePermission, writeAudit } from '../auth.mjs';
import { ensureBillingAndAdsDefaults, withTransaction } from '../db.mjs';

export const FREE_SEAT_LIMIT = 15;
export const PRICE_MONTHLY_USD = 2.5;
export const PRICE_ANNUAL_USD = 1.99;

export function validateLuhn(rawDigits) {
  const digits = String(rawDigits || '').replace(/\D/g, '');
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = parseInt(digits[i], 10);
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

export function detectCardBrand(rawDigits) {
  const digits = String(rawDigits || '').replace(/\D/g, '');
  if (/^4/.test(digits)) return 'Visa';
  if (/^(5[1-5]|2[2-7])/.test(digits)) return 'Mastercard';
  if (/^35(2[89]|[3-8])/.test(digits)) return 'JCB';
  if (/^3[47]/.test(digits)) return 'Amex';
  return 'Card';
}

export function computeBillingQuote(seatsInput, cycleInput, usdVndRate = 25500) {
  const cycle = cycleInput === 'annual' ? 'annual' : 'monthly';
  const seats = Math.max(FREE_SEAT_LIMIT + 1, Math.min(2000, Math.floor(Number(seatsInput) || (FREE_SEAT_LIMIT + 1))));
  const unitPriceUsd = cycle === 'annual' ? PRICE_ANNUAL_USD : PRICE_MONTHLY_USD;
  const months = cycle === 'annual' ? 12 : 1;
  const totalUsd = Number((seats * unitPriceUsd * months).toFixed(2));
  const fullMonthlyYearUsd = Number((seats * PRICE_MONTHLY_USD * 12).toFixed(2));
  const savingsUsd = cycle === 'annual' ? Number((fullMonthlyYearUsd - totalUsd).toFixed(2)) : 0;
  const rate = Math.max(1000, Number(usdVndRate) || 25500);
  const totalVnd = Math.round(totalUsd * rate);
  return {
    seats,
    billing_cycle: cycle,
    months,
    unit_price_usd: unitPriceUsd,
    total_usd: totalUsd,
    total_vnd: totalVnd,
    usd_vnd_rate: rate,
    savings_usd: savingsUsd,
  };
}

export function buildVietQrUrl({ bankBin, accountNo, accountName, amountVnd, addInfo }) {
  const bin = encodeURIComponent(String(bankBin || '970422').trim());
  const acc = encodeURIComponent(String(accountNo || '0988868686').trim());
  const qs = new URLSearchParams({
    amount: String(Math.max(0, Math.round(Number(amountVnd) || 0))),
    addInfo: String(addInfo || '').trim(),
    accountName: String(accountName || '').trim(),
  });
  return `https://img.vietqr.io/image/${bin}-${acc}-compact2.png?${qs.toString()}`;
}

function buildEmvQrPayload({ bankBin, accountNo, amountVnd, addInfo }) {
  return `VIETQR|BIN:${bankBin}|ACC:${accountNo}|AMT:${Math.round(amountVnd)}|INFO:${addInfo}`;
}

export function countOrgActiveUsers(db, orgId) {
  return (
    db
      .prepare(
        `SELECT COUNT(*) as c FROM users
         WHERE active = 1 AND id != 'u-ekobot'
           AND (id IN (SELECT user_id FROM organization_members WHERE org_id = ?) OR COALESCE(active_org_id, 'org-ekotech') = ?)`,
      )
      .get(orgId, orgId)?.c || 0
  );
}

export function applyPaidSubscription(db, { orgId, seats, cycle, paymentMethod, cardBrand = '', cardLast4 = '', unitPriceUsd }) {
  const now = new Date();
  const startIso = now.toISOString();
  const endDate = new Date(now.getTime() + (cycle === 'annual' ? 365 : 30) * 86400 * 1000);
  const endIso = endDate.toISOString();
  const planLabel = cycle === 'annual' ? 'Startup Pro (Năm)' : 'Startup Pro (Tháng)';
  const planCode = cycle === 'annual' ? 'pro_annual' : 'pro_monthly';

  db.prepare('UPDATE organizations SET max_users = ?, plan = ?, updated_at = ? WHERE id = ?').run(
    seats,
    planLabel,
    startIso,
    orgId,
  );
  db.prepare(
    `INSERT INTO org_subscriptions (
       org_id, plan_code, billing_cycle, seats_limit, unit_price_usd, status,
       current_period_start, current_period_end, payment_method, card_brand, card_last4, updated_at
     ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)
     ON CONFLICT(org_id) DO UPDATE SET
       plan_code = excluded.plan_code,
       billing_cycle = excluded.billing_cycle,
       seats_limit = excluded.seats_limit,
       unit_price_usd = excluded.unit_price_usd,
       status = 'active',
       current_period_start = excluded.current_period_start,
       current_period_end = excluded.current_period_end,
       payment_method = excluded.payment_method,
       card_brand = CASE WHEN excluded.card_brand != '' THEN excluded.card_brand ELSE org_subscriptions.card_brand END,
       card_last4 = CASE WHEN excluded.card_last4 != '' THEN excluded.card_last4 ELSE org_subscriptions.card_last4 END,
       updated_at = excluded.updated_at`,
  ).run(orgId, planCode, cycle, seats, unitPriceUsd, 'active', startIso, endIso, paymentMethod, cardBrand, cardLast4, startIso);
}

export function createBillingRouter({ db, broadcast }) {
  const router = express.Router();
  const orgAdmin = requirePermission(db, '*');

  ensureBillingAndAdsDefaults(db);

  function getSettings() {
    ensureBillingAndAdsDefaults(db);
    return db.prepare("SELECT * FROM billing_settings WHERE id = 'default'").get();
  }

  router.get('/summary', requireAuth, (req, res) => {
    if (req.user.role_key === 'guest') {
      return res.status(403).json({ error: 'Tài khoản khách không có quyền xem thông tin gói cước' });
    }
    const orgId = getUserOrgId(req);
    const orgRow = db.prepare('SELECT id, name, org_code, plan, max_users FROM organizations WHERE id = ?').get(orgId);
    if (!orgRow) return res.status(404).json({ error: 'Không tìm thấy tổ chức' });
    const isAdmin = hasPermission(db, req.user, '*');

    const sub =
      db.prepare('SELECT * FROM org_subscriptions WHERE org_id = ?').get(orgId) || {
        org_id: orgId,
        plan_code: 'free_15',
        billing_cycle: 'free',
        seats_limit: Number(orgRow.max_users || FREE_SEAT_LIMIT),
        unit_price_usd: 0,
        status: 'active',
        payment_method: 'none',
        card_brand: '',
        card_last4: '',
      };

    const settings = getSettings();
    const activeUsers = countOrgActiveUsers(db, orgId);
    const maxUsers = Number(orgRow.max_users || sub.seats_limit || FREE_SEAT_LIMIT);
    const invoices = isAdmin
      ? db.prepare('SELECT * FROM billing_invoices WHERE org_id = ? ORDER BY created_at DESC LIMIT 20').all(orgId)
      : [];
    const safeSub = isAdmin
      ? sub
      : { ...sub, card_brand: '', card_last4: '', payment_method: 'none' };

    res.json({
      org: orgRow,
      active_users: activeUsers,
      max_users: maxUsers,
      free_seat_limit: FREE_SEAT_LIMIT,
      requires_upgrade: activeUsers >= maxUsers,
      subscription: safeSub,
      pricing: {
        monthly_usd: PRICE_MONTHLY_USD,
        annual_usd: PRICE_ANNUAL_USD,
        usd_vnd_rate: Number(settings?.usd_vnd_rate || 25500),
      },
      bank_info: {
        bank_bin: settings?.bank_bin || '970422',
        bank_name: settings?.bank_name || 'MB Bank',
        account_no: settings?.account_no || '0988868686',
        account_name: settings?.account_name || 'CONG TY TNHH EKOTECH AGENCY',
      },
      invoices,
    });
  });

  router.post('/quote', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const activeUsers = countOrgActiveUsers(db, orgId);
    const settings = getSettings();
    const { seats = Math.max(FREE_SEAT_LIMIT + 1, activeUsers + 1), billing_cycle = 'annual' } = req.body || {};
    const requestedSeats = Math.max(activeUsers, Number(seats) || (FREE_SEAT_LIMIT + 1));
    res.json(computeBillingQuote(requestedSeats, billing_cycle, settings?.usd_vnd_rate));
  });

  router.post('/checkout/card', orgAdmin, (req, res) => {
    const orgId = getUserOrgId(req);
    const activeUsers = countOrgActiveUsers(db, orgId);
    const settings = getSettings();
    const {
      seats = Math.max(FREE_SEAT_LIMIT + 1, activeUsers + 1),
      billing_cycle = 'annual',
      cardholder_name = '',
      card_number = '',
      exp_month = '',
      exp_year = '',
      cvc = '',
    } = req.body || {};

    const digits = String(card_number || '').replace(/\D/g, '');
    if (!String(cardholder_name || '').trim()) {
      return res.status(400).json({ error: 'Vui lòng nhập tên chủ thẻ' });
    }
    if (!validateLuhn(digits)) {
      return res.status(400).json({ error: 'Số thẻ không hợp lệ (kiểm tra chuẩn Luhn)' });
    }
    const mm = parseInt(String(exp_month || ''), 10);
    let yy = parseInt(String(exp_year || ''), 10);
    if (yy > 0 && yy < 100) yy += 2000;
    const nowDate = new Date();
    const nowYm = nowDate.getFullYear() * 12 + (nowDate.getMonth() + 1);
    const expYm = yy * 12 + mm;
    if (!(mm >= 1 && mm <= 12) || !(yy >= 2024) || expYm < nowYm) {
      return res.status(400).json({ error: 'Ngày hết hạn thẻ không hợp lệ hoặc đã hết hạn' });
    }
    if (!/^\d{3,4}$/.test(String(cvc || '').trim())) {
      return res.status(400).json({ error: 'Mã bảo mật CVC/CVV phải gồm 3-4 chữ số' });
    }

    const reqSeats = Number(seats) || (FREE_SEAT_LIMIT + 1);
    if (reqSeats <= FREE_SEAT_LIMIT || reqSeats < activeUsers) {
      return res.status(400).json({ error: `Số lượng ghế gói trả phí phải từ ${Math.max(FREE_SEAT_LIMIT + 1, activeUsers)} trở lên` });
    }

    const quote = computeBillingQuote(reqSeats, billing_cycle, settings?.usd_vnd_rate);
    const brand = detectCardBrand(digits);
    const last4 = digits.slice(-4);
    const nowIso = new Date().toISOString();
    const id = `inv-${uuid().slice(0, 8)}`;
    const invoiceCode = `INV-${nowIso.slice(0, 10).replace(/-/g, '')}-${crypto.randomBytes(2).toString('hex').toUpperCase()}`;
    const providerRef = `CARD-${crypto.randomBytes(4).toString('hex').toUpperCase()}`;

    withTransaction(db, () => {
      db.prepare(
        `INSERT INTO billing_invoices (
          id, org_id, actor_id, invoice_code, billing_cycle, seats, unit_price_usd,
          total_usd, total_vnd, payment_method, status, card_brand, card_last4, provider_ref, paid_at, created_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        id,
        orgId,
        req.user.id,
        invoiceCode,
        quote.billing_cycle,
        quote.seats,
        quote.unit_price_usd,
        quote.total_usd,
        quote.total_vnd,
        'card',
        'paid',
        brand,
        last4,
        providerRef,
        nowIso,
        nowIso,
      );

      applyPaidSubscription(db, {
        orgId,
        seats: quote.seats,
        cycle: quote.billing_cycle,
        paymentMethod: 'card',
        cardBrand: brand,
        cardLast4: last4,
        unitPriceUsd: quote.unit_price_usd,
      });
    });

    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'billing.card_paid',
      target_type: 'billing_invoice',
      target_id: id,
      detail: { invoice_code: invoiceCode, seats: quote.seats, cycle: quote.billing_cycle, total_usd: quote.total_usd, card_brand: brand, card_last4: last4 },
    });
    broadcast('org:updated', { orgId }, null, { orgId });

    const invoice = db.prepare('SELECT * FROM billing_invoices WHERE id = ?').get(id);
    const subscription = db.prepare('SELECT * FROM org_subscriptions WHERE org_id = ?').get(orgId);
    res.json({ ok: true, invoice, subscription, max_users: quote.seats });
  });

  router.post('/checkout/qr', orgAdmin, (req, res) => {
    const orgId = getUserOrgId(req);
    const orgRow = db.prepare('SELECT id, org_code FROM organizations WHERE id = ?').get(orgId);
    const activeUsers = countOrgActiveUsers(db, orgId);
    const settings = getSettings();
    const { seats = Math.max(FREE_SEAT_LIMIT + 1, activeUsers + 1), billing_cycle = 'annual' } = req.body || {};

    const reqSeats = Number(seats) || (FREE_SEAT_LIMIT + 1);
    if (reqSeats <= FREE_SEAT_LIMIT || reqSeats < activeUsers) {
      return res.status(400).json({ error: `Số lượng ghế gói trả phí phải từ ${Math.max(FREE_SEAT_LIMIT + 1, activeUsers)} trở lên` });
    }

    const quote = computeBillingQuote(reqSeats, billing_cycle, settings?.usd_vnd_rate);
    const nowIso = new Date().toISOString();
    const id = `inv-${uuid().slice(0, 8)}`;
    const randSuffix = crypto.randomBytes(2).toString('hex').toUpperCase();
    const invoiceCode = `INV-${nowIso.slice(0, 10).replace(/-/g, '')}-${randSuffix}`;
    const orgSlug = String(orgRow?.org_code || orgId).replace(/[^A-Za-z0-9]/g, '');
    const transferContent = `EKOFLOW ${orgSlug} ${randSuffix}`.slice(0, 42);

    const qrImageUrl = buildVietQrUrl({
      bankBin: settings?.bank_bin,
      accountNo: settings?.account_no,
      accountName: settings?.account_name,
      amountVnd: quote.total_vnd,
      addInfo: transferContent,
    });
    const qrPayload = buildEmvQrPayload({
      bankBin: settings?.bank_bin || '970422',
      accountNo: settings?.account_no || '0988868686',
      amountVnd: quote.total_vnd,
      addInfo: transferContent,
    });

    db.prepare(
      `INSERT INTO billing_invoices (
        id, org_id, actor_id, invoice_code, billing_cycle, seats, unit_price_usd,
        total_usd, total_vnd, payment_method, status, qr_payload, qr_image_url, transfer_content, created_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      orgId,
      req.user.id,
      invoiceCode,
      quote.billing_cycle,
      quote.seats,
      quote.unit_price_usd,
      quote.total_usd,
      quote.total_vnd,
      'vietqr',
      'pending',
      qrPayload,
      qrImageUrl,
      transferContent,
      nowIso,
    );

    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'billing.qr_created',
      target_type: 'billing_invoice',
      target_id: id,
      detail: { invoice_code: invoiceCode, seats: quote.seats, total_vnd: quote.total_vnd, transfer_content: transferContent },
    });

    const invoice = db.prepare('SELECT * FROM billing_invoices WHERE id = ?').get(id);
    res.status(201).json({
      invoice,
      bank_info: {
        bank_bin: settings?.bank_bin || '970422',
        bank_name: settings?.bank_name || 'MB Bank',
        account_no: settings?.account_no || '0988868686',
        account_name: settings?.account_name || 'CONG TY TNHH EKOTECH AGENCY',
      },
    });
  });

  router.post('/invoices/:id/confirm', requireAuth, (req, res) => {
    const inv = db.prepare('SELECT * FROM billing_invoices WHERE id = ?').get(req.params.id);
    if (!inv) return res.status(404).json({ error: 'Không tìm thấy hóa đơn thanh toán' });

    const orgId = getUserOrgId(req);
    const platformOp = isPlatformOperator(req);
    if (!platformOp) {
      if ((inv.org_id || 'org-ekotech') !== orgId) {
        return res.status(404).json({ error: 'Không tìm thấy hóa đơn thanh toán' });
      }
      if (req.user.role_key !== 'admin') {
        return res.status(403).json({ error: 'Chỉ Admin tổ chức mới được xác nhận kích hoạt gói cước' });
      }
    }

    if (inv.status === 'paid') {
      const sub = db.prepare('SELECT * FROM org_subscriptions WHERE org_id = ?').get(inv.org_id);
      return res.json({ ok: true, idempotent: true, invoice: inv, subscription: sub, max_users: inv.seats });
    }

    const nowIso = new Date().toISOString();
    const providerRef = String(req.body?.provider_ref || `QR-${crypto.randomBytes(4).toString('hex').toUpperCase()}`);
    withTransaction(db, () => {
      db.prepare("UPDATE billing_invoices SET status = 'paid', provider_ref = ?, paid_at = ? WHERE id = ?").run(
        providerRef,
        nowIso,
        inv.id,
      );

      applyPaidSubscription(db, {
        orgId: inv.org_id,
        seats: Number(inv.seats),
        cycle: inv.billing_cycle === 'annual' ? 'annual' : 'monthly',
        paymentMethod: inv.payment_method || 'vietqr',
        unitPriceUsd: Number(inv.unit_price_usd || PRICE_ANNUAL_USD),
      });
    });

    writeAudit(db, {
      actor_id: req.user.id,
      org_id: inv.org_id,
      action: 'billing.qr_confirmed',
      target_type: 'billing_invoice',
      target_id: inv.id,
      detail: { invoice_code: inv.invoice_code, seats: inv.seats, provider_ref: providerRef },
    });
    broadcast('org:updated', { orgId: inv.org_id }, null, { orgId: inv.org_id });

    const updated = db.prepare('SELECT * FROM billing_invoices WHERE id = ?').get(inv.id);
    const subscription = db.prepare('SELECT * FROM org_subscriptions WHERE org_id = ?').get(inv.org_id);
    res.json({ ok: true, invoice: updated, subscription, max_users: Number(inv.seats) });
  });

  return router;
}
