import React, { useEffect, useMemo, useState } from 'react';
import {
  CheckCircle2,
  Copy,
  QrCode,
  Users,
  X,
} from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api, formatVnd } from '../api';
import type { BillingInvoiceItem, BillingQuotePayload, BillingSummaryPayload } from '../types';

interface BillingUpgradeModalProps {
  open: boolean;
  onClose: () => void;
  onUpgraded?: () => Promise<void> | void;
  initialSummary?: BillingSummaryPayload | null;
  reasonMessage?: string | null;
}

// Fallback QR when the VietQR image cannot load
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
  const { t } = useTranslation('billing');
  const [summary, setSummary] = useState<BillingSummaryPayload | null>(initialSummary);
  const [cycle, setCycle] = useState<'monthly' | 'annual'>('annual');
  const [seats, setSeats] = useState<number>(20);
  const [quote, setQuote] = useState<BillingQuotePayload | null>(null);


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
        if (!cancelled) console.warn('billing quote failed', err);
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
      setError(err?.message || t('upgrade.qrFailed'));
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
      setSuccessMsg(t('upgrade.activated', { code: res.invoice.invoice_code, count: res.max_users }));
      await onUpgraded?.();
    } catch (err: any) {
      setError(err?.message || t('upgrade.confirmFailed'));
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
        {/* Header */}
        <div className="px-5 py-4 bg-[#0B1F5C] text-white flex items-center justify-between gap-3">
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="px-2 py-0.5 rounded bg-white/15 text-[10.5px] font-bold tracking-wide">
                EKOTECH BILLING
              </span>
              <span className="text-[11px] text-[#DBE7FF]">{t('upgrade.freeTier')}</span>
            </div>
            <h3 className="text-base font-extrabold mt-1">{t('upgrade.title')}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            aria-label={t('upgrade.close')}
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
                {t('upgrade.done')}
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
                    <span className="font-bold">{t('upgrade.monthly')}</span>
                    <span className="font-num font-extrabold text-sm text-[#0052FF]">$2.50 / user</span>
                  </div>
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
                    <span className="font-bold">{t('upgrade.annual')}</span>
                    <span className="font-num font-extrabold text-sm text-[#0052FF]">$1.99 / user</span>
                  </div>
                  <div className="text-[11px] mt-1 opacity-75">{t('upgrade.annualNote')}</div>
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
                    <label className="font-bold block">{t('upgrade.seats')}</label>
                    <span className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                      {t('upgrade.minSeats', { count: minAllowedSeats })}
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
                      {computedSavingsUsd > 0 && ` ${t('upgrade.savings', { amount: computedSavingsUsd.toFixed(2) })}`}
                    </div>
                  </div>
                </div>
              </div>

                <div className="space-y-3" data-testid="billing-vietqr-pane">
                  {!qrInvoice ? (
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 rounded-xl border p-4" style={{ borderColor: 'var(--border-subtle)' }}>
                      <div className="space-y-1">
                        <div className="font-bold text-[13px]">{t('upgrade.qrTitle')}</div>
                      </div>
                      <button
                        type="button"
                        disabled={busy}
                        data-testid="billing-qr-generate"
                        onClick={handleCreateQr}
                        className="px-4 py-2 rounded-lg bg-[#0052FF] text-white font-bold shrink-0 cursor-pointer disabled:opacity-60"
                      >
                        {busy ? t('upgrade.qrCreating') : t('upgrade.qrCreate')}
                      </button>
                    </div>
                  ) : (
                    <div className="grid grid-cols-1 sm:grid-cols-12 gap-4 rounded-xl border p-4 items-center" style={{ borderColor: 'var(--border-subtle)' }}>
                      <div className="sm:col-span-5 flex flex-col items-center gap-2">
                        {!qrImgFailed && qrInvoice.qr_image_url ? (
                          <img
                            src={qrInvoice.qr_image_url}
                            alt="VietQR Payment"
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
                        <div className="font-bold text-sm">{t('upgrade.transferInfo')}</div>
                        <div className="space-y-1.5 text-[11.5px]">
                          <div className="flex justify-between">
                            <span style={{ color: 'var(--text-muted)' }}>{t('upgrade.bank')}</span>
                            <span className="font-semibold">{summary?.bank_info?.bank_name || 'MB Bank'}</span>
                          </div>
                          <div className="flex justify-between">
                            <span style={{ color: 'var(--text-muted)' }}>{t('upgrade.accountNo')}</span>
                            <span className="font-mono font-bold">{summary?.bank_info?.account_no || '0988868686'}</span>
                          </div>
                          <div className="flex justify-between">
                            <span style={{ color: 'var(--text-muted)' }}>{t('upgrade.accountName')}</span>
                            <span className="font-semibold">{summary?.bank_info?.account_name || 'CONG TY TNHH EKOTECH AGENCY'}</span>
                          </div>
                          <div className="flex justify-between">
                            <span style={{ color: 'var(--text-muted)' }}>{t('upgrade.amount')}</span>
                            <span className="font-num font-extrabold text-[#0052FF]">{formatVnd(qrInvoice.total_vnd)}</span>
                          </div>
                          <div className="flex items-center justify-between gap-2 pt-1">
                            <span style={{ color: 'var(--text-muted)' }}>{t('upgrade.memo')}</span>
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
                            {busy ? t('upgrade.activating') : t('upgrade.iTransferred')}
                          </button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
