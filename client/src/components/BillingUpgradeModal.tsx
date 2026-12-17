import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  CheckCircle2,
  Copy,
  CreditCard,
  QrCode,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import { api, formatVnd } from '../api';
import type { BillingInvoiceItem, BillingQuotePayload, BillingSummaryPayload } from '../types';

interface BillingUpgradeModalProps {
  open: boolean;
  onClose: () => void;
  onUpgraded?: () => Promise<void> | void;
  initialSummary?: BillingSummaryPayload | null;
  reasonMessage?: string | null;
}

function luhnCheck(raw: string): boolean {
  const digits = raw.replace(/\D/g, '');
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

function detectBrand(raw: string): string {
  const d = raw.replace(/\D/g, '');
  if (/^4/.test(d)) return 'Visa';
  if (/^(5[1-5]|2[2-7])/.test(d)) return 'Mastercard';
  if (/^35/.test(d)) return 'JCB';
  return 'Card';
}

function formatCardDisplay(raw: string): string {
  const digits = raw.replace(/\D/g, '').slice(0, 19);
  return digits.replace(/(.{4})/g, '$1 ').trim();
}

// Deterministic fallback QR matrix SVG when offline / external VietQR CDN blocked
const FallbackQrSvg: React.FC<{ seed: string }> = ({ seed }) => {
  const cells = useMemo(() => {
    let h = 2166136261;
    for (let i = 0; i < seed.length; i++) {
      h ^= seed.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    const grid: boolean[] = [];
    for (let r = 0; r < 21; r++) {
      for (let c = 0; c < 21; c++) {
        const isTopLeft = r < 7 && c < 7;
        const isTopRight = r < 7 && c >= 14;
        const isBotLeft = r >= 14 && c < 7;
        if (isTopLeft || isTopRight || isBotLeft) {
          const rr = r >= 14 ? r - 14 : r;
          const cc = c >= 14 ? c - 14 : c;
          const border = rr === 0 || rr === 6 || cc === 0 || cc === 6;
          const inner = rr >= 2 && rr <= 4 && cc >= 2 && cc <= 4;
          grid.push(border || inner);
        } else {
          h ^= (r * 31 + c * 17) | 0;
          h = Math.imul(h, 16777619);
          grid.push(((h >>> 3) & 1) === 1);
        }
      }
    }
    return grid;
  }, [seed]);

  return (
    <svg viewBox="0 0 21 21" className="w-40 h-40 bg-white p-2 rounded-lg border border-[#DBE7FF]" shapeRendering="crispEdges">
      {cells.map((on, idx) =>
        on ? <rect key={idx} x={idx % 21} y={Math.floor(idx / 21)} width={1} height={1} fill="#0B1F5C" /> : null,
      )}
    </svg>
  );
};

export const BillingUpgradeModal: React.FC<BillingUpgradeModalProps> = ({
  open,
  onClose,
  onUpgraded,
  initialSummary = null,
  reasonMessage = null,
}) => {
  const { t } = useTranslation('modalsA');
  const [summary, setSummary] = useState<BillingSummaryPayload | null>(initialSummary);
  const [cycle, setCycle] = useState<'monthly' | 'annual'>('annual');
  const [seats, setSeats] = useState<number>(20);
  const [quote, setQuote] = useState<BillingQuotePayload | null>(null);
  const [method, setMethod] = useState<'vietqr' | 'card'>('vietqr');

  // Card inputs
  const [cardholder, setCardholder] = useState('');
  const [cardNumber, setCardNumber] = useState('');
  const [expMonth, setExpMonth] = useState('12');
  const [expYear, setExpYear] = useState('2028');
  const [cvc, setCvc] = useState('');

  // VietQR state
  const [qrInvoice, setQrInvoice] = useState<BillingInvoiceItem | null>(null);
  const [qrImgFailed, setQrImgFailed] = useState(false);

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setSuccessMsg(null);
    setQrInvoice(null);
    setQrImgFailed(false);
    (async () => {
      try {
        const s = initialSummary || (await api.getBillingSummary());
        setSummary(s);
        const minSeats = Math.max(16, (s.active_users || 0) + 1);
        setSeats((prev) => Math.max(minSeats, prev));
      } catch {}
    })();
  }, [open, initialSummary]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    api
      .getBillingQuote(seats, cycle)
      .then((q) => {
        if (!cancelled) setQuote(q);
      })
      .catch((err: unknown) => {
        if (!cancelled) console.warn('Failed to load billing upgrade quote:', err);
      });
    return () => {
      cancelled = true;
    };
  }, [open, seats, cycle]);

  if (!open) return null;

  const minAllowedSeats = Math.max(16, summary?.active_users || 16);
  const usdRate = summary?.pricing?.usd_vnd_rate || 25500;
  const computedTotalUsd = quote?.total_usd ?? Number((seats * (cycle === 'annual' ? 1.99 * 12 : 2.5)).toFixed(2));
  const computedTotalVnd = quote?.total_vnd ?? Math.round(computedTotalUsd * usdRate);
  const computedSavingsUsd = quote?.savings_usd ?? (cycle === 'annual' ? Number(((2.5 - 1.99) * 12 * seats).toFixed(2)) : 0);

  const cleanCardDigits = cardNumber.replace(/\D/g, '');
  const cardLuhnOk = cleanCardDigits.length >= 13 && luhnCheck(cleanCardDigits);
  const cardBrand = detectBrand(cleanCardDigits);

  async function handleCardCheckout(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      const res = await api.checkoutBillingCard({
        seats: Math.max(minAllowedSeats, seats),
        billing_cycle: cycle,
        cardholder_name: cardholder.trim(),
        card_number: cleanCardDigits,
        exp_month: expMonth.trim(),
        exp_year: expYear.trim(),
        cvc: cvc.trim(),
      });
      setSuccessMsg(t('billing.success.card', { code: res.invoice.invoice_code, maxUsers: res.max_users }));
      await onUpgraded?.();
    } catch (err: any) {
      setError(err?.message || t('billing.errors.cardFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateQr() {
    setError(null);
    setQrImgFailed(false);
    setBusy(true);
    try {
      const res = await api.checkoutBillingQr({
        seats: Math.max(minAllowedSeats, seats),
        billing_cycle: cycle,
      });
      setQrInvoice(res.invoice);
    } catch (err: any) {
      setError(err?.message || t('billing.errors.qrCreateFailed'));
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmQr() {
    if (!qrInvoice) return;
    setError(null);
    setBusy(true);
    try {
      const res = await api.confirmBillingInvoice(qrInvoice.id);
      setSuccessMsg(t('billing.success.qr', { code: res.invoice.invoice_code, maxUsers: res.max_users }));
      await onUpgraded?.();
    } catch (err: any) {
      setError(err?.message || t('billing.errors.qrConfirmFailed'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 bg-[#0B101D]/55 flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
      onClick={onClose}
    >
      <div
        data-testid="billing-upgrade-modal"
        onClick={(e) => e.stopPropagation()}
        className="w-full max-w-2xl rounded-2xl overflow-hidden border shadow-xl my-auto"
        style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)', color: 'var(--text-primary)' }}
      >
        {/* Royal Navy Enterprise Header */}
        <div className="px-5 py-4 bg-[#0B1F5C] text-white flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded bg-white/15 text-[10.5px] font-bold tracking-wide">
                EKOTECH BILLING
              </span>
              <span className="text-[11px] text-[#DBE7FF]">{t('billing.header.freeTierBadge')}</span>
            </div>
            <h3 className="text-base font-extrabold mt-1">{t('billing.header.title')}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('billing.actions.close')}
            className="p-1.5 rounded-lg hover:bg-white/15 text-white cursor-pointer shrink-0"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs max-h-[82vh] overflow-y-auto">
          {reasonMessage && (
            <div className="rounded-xl px-3.5 py-2.5 bg-[#F0F5FF] border border-[#B2CBFF] text-[#0B1F5C] font-medium">
              {reasonMessage}
            </div>
          )}

          {error && (
            <div className="rounded-xl px-3.5 py-2.5 bg-red-500/12 text-[#DC2626] font-semibold">
              {error}
            </div>
          )}

          {successMsg ? (
            <div className="rounded-xl border border-emerald-500/30 bg-emerald-500/10 p-5 text-center space-y-3">
              <CheckCircle2 className="w-10 h-10 text-[#0F9D76] mx-auto" />
              <div className="text-sm font-bold text-[#0F9D76]">{successMsg}</div>
              <button
                type="button"
                onClick={onClose}
                className="px-4 py-2 rounded-lg bg-[#0052FF] text-white font-bold cursor-pointer"
              >
                {t('billing.actions.done')}
              </button>
            </div>
          ) : (
            <>
              {/* Cycle + Seat Configuration */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <button
                  type="button"
                  data-testid="billing-cycle-monthly"
                  onClick={() => {
                    setCycle('monthly');
                    setQrInvoice(null);
                  }}
                  className={`rounded-xl border p-3.5 text-left transition cursor-pointer ${
                    cycle === 'monthly'
                      ? 'border-[#0052FF] bg-[#F0F5FF] text-[#0B1F5C]'
                      : 'border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold">{t('billing.cycle.monthly.title')}</span>
                    <span className="font-num font-extrabold text-sm text-[#0052FF]">{t('billing.cycle.monthly.price')}</span>
                  </div>
                  <div className="text-[11px] mt-1 opacity-75">{t('billing.cycle.monthly.desc')}</div>
                </button>

                <button
                  type="button"
                  data-testid="billing-cycle-annual"
                  onClick={() => {
                    setCycle('annual');
                    setQrInvoice(null);
                  }}
                  className={`rounded-xl border p-3.5 text-left transition cursor-pointer ${
                    cycle === 'annual'
                      ? 'border-[#0052FF] bg-[#F0F5FF] text-[#0B1F5C]'
                      : 'border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold">{t('billing.cycle.annual.title')}</span>
                    <span className="font-num font-extrabold text-sm text-[#0052FF]">{t('billing.cycle.annual.price')}</span>
                  </div>
                  <div className="text-[11px] mt-1 opacity-75">{t('billing.cycle.annual.desc')}</div>
                </button>
              </div>

              <div
                className="rounded-xl border p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}
              >
                <div className="flex items-center gap-2.5">
                  <div className="w-9 h-9 rounded-lg bg-[#0B1F5C] text-white flex items-center justify-center shrink-0">
                    <Users className="w-4 h-4" />
                  </div>
                  <div>
                    <label className="font-bold block">{t('billing.seats.label')}</label>
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {t('billing.seats.minHint', { min: minAllowedSeats })}
                    </span>
                  </div>
                </div>
                <div className="flex items-center gap-3">
                  <input
                    type="number"
                    min={minAllowedSeats}
                    max={2000}
                    value={seats}
                    onChange={(e) => {
                      setSeats(Math.max(minAllowedSeats, Number(e.target.value) || minAllowedSeats));
                      setQrInvoice(null);
                    }}
                    data-testid="billing-seats-input"
                    className="studio-input w-24 px-2.5 py-1.5 rounded-lg text-sm font-bold font-num text-center"
                  />
                  <div className="text-right">
                    <div className="text-sm font-extrabold font-num text-[#0052FF]" data-testid="billing-total-usd">
                      ${computedTotalUsd.toFixed(2)}
                    </div>
                    <div className="text-[11px] font-num" style={{ color: 'var(--text-muted)' }}>
                      ≈ {formatVnd(computedTotalVnd)}
                      {computedSavingsUsd > 0 && ` (${t('billing.seats.savings', { amount: computedSavingsUsd.toFixed(2) })})`}
                    </div>
                  </div>
                </div>
              </div>

              {/* Payment Method Tabs */}
              <div className="flex gap-2 border-b pb-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
                <button
                  type="button"
                  data-testid="billing-tab-vietqr"
                  onClick={() => setMethod('vietqr')}
                  className={`px-3 py-1.5 rounded-lg font-semibold flex items-center gap-1.5 cursor-pointer ${
                    method === 'vietqr' ? 'bg-[#0052FF] text-white' : 'bg-[var(--bg-subtle)]'
                  }`}
                >
                  <QrCode className="w-3.5 h-3.5" /> {t('billing.tabs.vietqr')}
                </button>
                <button
                  type="button"
                  data-testid="billing-tab-card"
                  onClick={() => setMethod('card')}
                  className={`px-3 py-1.5 rounded-lg font-semibold flex items-center gap-1.5 cursor-pointer ${
                    method === 'card' ? 'bg-[#0052FF] text-white' : 'bg-[var(--bg-subtle)]'
                  }`}
                >
                  <CreditCard className="w-3.5 h-3.5" /> {t('billing.tabs.card')}
                </button>
              </div>

              {method === 'vietqr' ? (
                <div className="space-y-3" data-testid="billing-vietqr-pane">
                  {!qrInvoice ? (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border p-4" style={{ borderColor: 'var(--border-subtle)' }}>
                      <div className="space-y-1">
                        <div className="font-bold text-[13px]">{t('billing.vietqr.title')}</div>
                        <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {t('billing.vietqr.desc')}
                        </p>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        data-testid="billing-qr-generate"
                        onClick={handleCreateQr}
                        className="px-4 py-2 rounded-lg bg-[#0052FF] text-white font-bold shrink-0 cursor-pointer disabled:opacity-60"
                      >
                        {busy ? t('billing.vietqr.generating') : t('billing.vietqr.generateBtn')}
                      </button>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 rounded-xl border p-4 items-center" style={{ borderColor: 'var(--border-subtle)' }}>
                      <div className="sm:col-span-5 flex flex-col items-center gap-2">
                        {!qrImgFailed && qrInvoice.qr_image_url ? (
                          <img
                            src={qrInvoice.qr_image_url}
                            alt={t('billing.vietqr.alt')}
                            onError={() => setQrImgFailed(true)}
                            className="w-44 h-44 object-contain rounded-lg border bg-white p-1"
                            style={{ borderColor: 'var(--border-subtle)' }}
                          />
                        ) : (
                          <FallbackQrSvg seed={qrInvoice.qr_payload || qrInvoice.transfer_content || qrInvoice.invoice_code} />
                        )}
                        <span className="text-[10.5px] font-mono" style={{ color: 'var(--text-muted)' }}>
                          {qrInvoice.invoice_code}
                        </span>
                      </div>
                      <div className="sm:col-span-7 space-y-2">
                        <div className="font-bold text-sm">{t('billing.vietqr.transferInfoTitle')}</div>
                        <div className="space-y-1.5 text-[11.5px]">
                          <div className="flex justify-between">
                            <span style={{ color: 'var(--text-muted)' }}>{t('billing.vietqr.bank')}</span>
                            <span className="font-semibold">{summary?.bank_info?.bank_name || 'MB Bank'}</span>
                          </div>
                          <div className="flex justify-between">
                            <span style={{ color: 'var(--text-muted)' }}>{t('billing.vietqr.accountNo')}</span>
                            <span className="font-mono font-bold">{summary?.bank_info?.account_no || '0988868686'}</span>
                          </div>
                          <div className="flex justify-between">
                            <span style={{ color: 'var(--text-muted)' }}>{t('billing.vietqr.accountName')}</span>
                            <span className="font-semibold">{summary?.bank_info?.account_name || 'CONG TY TNHH EKOTECH AGENCY'}</span>
                          </div>
                          <div className="flex justify-between">
                            <span style={{ color: 'var(--text-muted)' }}>{t('billing.vietqr.amount')}</span>
                            <span className="font-num font-extrabold text-[#0052FF]">{formatVnd(qrInvoice.total_vnd)}</span>
                          </div>
                          <div className="flex items-center justify-between gap-2 pt-1">
                            <span style={{ color: 'var(--text-muted)' }}>{t('billing.vietqr.transferContent')}</span>
                            <button
                              type="button"
                              onClick={() => navigator.clipboard?.writeText(qrInvoice.transfer_content || '')}
                              className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-[#F0F5FF] text-[#0B1F5C] font-mono font-bold cursor-pointer"
                            >
                              {qrInvoice.transfer_content} <Copy className="w-3 h-3" />
                            </button>
                          </div>
                        </div>

                        <div className="pt-2 flex flex-wrap gap-2">
                          <button
                            type="button"
                            disabled={busy}
                            data-testid="billing-qr-confirm"
                            onClick={handleConfirmQr}
                            className="flex-1 px-3.5 py-2 rounded-lg bg-[#0052FF] text-white font-bold cursor-pointer disabled:opacity-60"
                          >
                            {busy ? t('billing.vietqr.activating') : t('billing.vietqr.confirmBtn')}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              ) : (
                <form onSubmit={handleCardCheckout} className="space-y-3" data-testid="billing-card-pane">
                  <div>
                    <label className="block font-semibold mb-1">{t('billing.card.holderLabel')}</label>
                    <input
                      required
                      value={cardholder}
                      onChange={(e) => setCardholder(e.target.value)}
                      placeholder="NGUYEN MINH ANH"
                      data-testid="billing-cardholder-input"
                      className="studio-input w-full px-3 py-2 rounded-lg uppercase"
                    />
                  </div>
                  <div>
                    <div className="flex items-center justify-between mb-1">
                      <label className="font-semibold">{t('billing.card.numberLabel')}</label>
                      {cleanCardDigits.length >= 4 && (
                        <span className={`text-[10.5px] font-bold ${cardLuhnOk ? 'text-[#0F9D76]' : 'text-[#DC2626]'}`}>
                          {cardBrand === 'Card' ? t('billing.card.genericBrand') : cardBrand}{' '}
                          {cardLuhnOk ? t('billing.card.luhnValid') : t('billing.card.luhnInvalid')}
                        </span>
                      )}
                    </div>
                    <input
                      required
                      inputMode="numeric"
                      value={formatCardDisplay(cardNumber)}
                      onChange={(e) => setCardNumber(e.target.value)}
                      placeholder="4111 1111 1111 1111"
                      data-testid="billing-cardnumber-input"
                      className="studio-input w-full px-3 py-2 rounded-lg font-mono tracking-wider"
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-2">
                    <div>
                      <label className="block font-semibold mb-1">{t('billing.card.expMonth')}</label>
                      <input
                        required
                        maxLength={2}
                        value={expMonth}
                        onChange={(e) => setExpMonth(e.target.value)}
                        placeholder="12"
                        className="studio-input w-full px-3 py-2 rounded-lg font-num text-center"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">{t('billing.card.expYear')}</label>
                      <input
                        required
                        maxLength={4}
                        value={expYear}
                        onChange={(e) => setExpYear(e.target.value)}
                        placeholder="2028"
                        className="studio-input w-full px-3 py-2 rounded-lg font-num text-center"
                      />
                    </div>
                    <div>
                      <label className="block font-semibold mb-1">CVC / CVV</label>
                      <input
                        required
                        maxLength={4}
                        type="password"
                        value={cvc}
                        onChange={(e) => setCvc(e.target.value)}
                        placeholder="123"
                        data-testid="billing-cvc-input"
                        className="studio-input w-full px-3 py-2 rounded-lg font-num text-center"
                      />
                    </div>
                  </div>
                  <div className="flex items-center justify-between pt-1">
                    <span className="text-[11px] flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                      <ShieldCheck className="w-3.5 h-3.5 text-[#0F9D76]" /> {t('billing.card.securityNote')}
                    </span>
                    <button
                      type="submit"
                      disabled={busy}
                      data-testid="billing-card-submit"
                      className="px-4 py-2 rounded-lg bg-[#0052FF] text-white font-bold cursor-pointer disabled:opacity-60"
                    >
                      {busy ? t('billing.card.processing') : t('billing.card.payBtn', { amount: computedTotalUsd.toFixed(2) })}
                    </button>
                  </div>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </div>
  );
};
