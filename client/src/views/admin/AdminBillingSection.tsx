import React, { useEffect, useState } from 'react';
import { CreditCard, QrCode, Receipt, ShieldCheck, Users } from 'lucide-react';
import { api, formatDateShort, formatVnd } from '../../api';
import { BillingUpgradeModal } from '../../components/BillingUpgradeModal';
import type { BillingSummaryPayload } from '../../types';

interface AdminBillingSectionProps {
  onRefreshBootstrap: () => void;
  onNotice: (msg: string) => void;
}

export const AdminBillingSection: React.FC<AdminBillingSectionProps> = ({
  onRefreshBootstrap,
  onNotice,
}) => {
  const [summary, setSummary] = useState<BillingSummaryPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [upgradeOpen, setUpgradeOpen] = useState(false);

  async function loadSummary() {
    setLoading(true);
    try {
      const res = await api.getBillingSummary();
      setSummary(res);
    } catch {
      // ignore
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadSummary();
  }, []);

  if (loading && !summary) {
    return (
      <div className="p-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
        Đang tải thông tin gói cước &amp; thanh toán...
      </div>
    );
  }

  const activeUsers = summary?.active_users || 0;
  const maxUsers = summary?.max_users || 15;
  const pct = Math.min(100, Math.round((activeUsers / Math.max(1, maxUsers)) * 100));
  const invoices = summary?.invoices || [];

  return (
    <div className="space-y-4 text-xs" data-testid="admin-billing-section">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold">Gói cước &amp; Thanh toán Startup</h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            Miễn phí tối đa 15 nhân sự mỗi công ty · Vượt mức chỉ $2.50/user/tháng hoặc $1.99/user/tháng khi mua cả năm.
          </p>
        </div>
        <button
          type="button"
          data-testid="open-billing-modal-btn"
          onClick={() => setUpgradeOpen(true)}
          className="px-3.5 py-2 rounded-lg bg-[#0052FF] text-white font-bold flex items-center gap-1.5 cursor-pointer"
        >
          <CreditCard className="w-3.5 h-3.5" /> Nâng cấp / Thanh toán
        </button>
      </div>

      {/* Plan Overview Grid */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
        <div
          className="rounded-xl border p-4 space-y-2"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
            Gói hiện tại
          </div>
          <div className="text-lg font-extrabold text-[#0B1F5C]" style={{ color: 'var(--text-primary)' }}>
            {summary?.org?.plan || 'Startup Free'}
          </div>
          <div className="flex items-center gap-1.5 text-[11px] text-[#0F9D76] font-semibold">
            <ShieldCheck className="w-3.5 h-3.5" /> Chu kỳ: {summary?.subscription?.billing_cycle || 'free'}
          </div>
        </div>

        <div
          className="rounded-xl border p-4 space-y-2"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
              <Users className="w-3.5 h-3.5 text-[#0052FF]" /> Hạn mức nhân sự (Seats)
            </span>
            <span className="font-num font-bold text-[#0052FF]">
              {activeUsers} / {maxUsers}
            </span>
          </div>
          <div className="w-full h-2 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
            <div
              className={`h-full transition-all ${pct >= 90 ? 'bg-[#DC2626]' : 'bg-[#0052FF]'}`}
              style={{ width: `${pct}%` }}
            />
          </div>
          <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {activeUsers >= maxUsers
              ? 'Đã chạm giới hạn — cần nâng cấp gói Pro để thêm nhân sự mới.'
              : `Còn ${Math.max(0, maxUsers - activeUsers)} chỗ trống trong hạn mức.`}
          </div>
        </div>

        <div
          className="rounded-xl border p-4 space-y-1.5"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
            Biểu phí mở rộng công ty
          </div>
          <div className="flex items-baseline justify-between">
            <span>Trả theo tháng:</span>
            <span className="font-num font-bold">$2.50 / user / tháng</span>
          </div>
          <div className="flex items-baseline justify-between">
            <span>Mua cả năm:</span>
            <span className="font-num font-extrabold text-[#0052FF]">$1.99 / user / tháng</span>
          </div>
          <div className="text-[11px] flex items-center gap-1.5 pt-1" style={{ color: 'var(--text-muted)' }}>
            <QrCode className="w-3.5 h-3.5" /> Hỗ trợ Thẻ Visa/MC &amp; VietQR 24/7
          </div>
        </div>
      </div>

      {/* Invoices List */}
      <div
        className="rounded-xl border overflow-hidden"
        style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
      >
        <div
          className="px-4 py-3 border-b flex items-center gap-2 font-bold text-[13px]"
          style={{ borderColor: 'var(--border-subtle)' }}
        >
          <Receipt className="w-4 h-4 text-[#0052FF]" />
          <span>Lịch sử hóa đơn &amp; Gia hạn ({invoices.length})</span>
        </div>

        {invoices.length === 0 ? (
          <div className="p-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            Tổ chức đang sử dụng gói Startup Free (tối đa 15 nhân sự, chưa phát sinh hóa đơn).
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b text-[11px]" style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-muted)' }}>
                  <th className="py-2.5 px-4">Mã hóa đơn</th>
                  <th className="py-2.5 px-4">Chu kỳ &amp; Seats</th>
                  <th className="py-2.5 px-4">Tổng tiền</th>
                  <th className="py-2.5 px-4">Phương thức</th>
                  <th className="py-2.5 px-4">Trạng thái</th>
                  <th className="py-2.5 px-4">Ngày tạo</th>
                  <th className="py-2.5 px-4 text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody>
                {invoices.map((inv) => (
                  <tr key={inv.id} className="border-b last:border-0" style={{ borderColor: 'var(--border-subtle)' }}>
                    <td className="py-2.5 px-4 font-mono font-bold">{inv.invoice_code}</td>
                    <td className="py-2.5 px-4 font-num">
                      {inv.billing_cycle === 'annual' ? 'Năm ($1.99)' : 'Tháng ($2.50)'} · <b>{inv.seats}</b> users
                    </td>
                    <td className="py-2.5 px-4 font-num">
                      <b>${Number(inv.total_usd).toFixed(2)}</b>{' '}
                      <span style={{ color: 'var(--text-muted)' }}>({formatVnd(inv.total_vnd)})</span>
                    </td>
                    <td className="py-2.5 px-4">
                      {inv.payment_method === 'card'
                        ? `${inv.card_brand || 'Card'} •••• ${inv.card_last4}`
                        : `VietQR (${inv.transfer_content || inv.invoice_code})`}
                    </td>
                    <td className="py-2.5 px-4">
                      <span
                        className={`px-2 py-0.5 rounded-[4px] text-[10.5px] font-bold ${
                          inv.status === 'paid'
                            ? 'bg-emerald-500/15 text-[#0F9D76]'
                            : 'bg-amber-500/15 text-[#C97A16]'
                        }`}
                      >
                        {inv.status === 'paid' ? 'Đã thanh toán' : 'Chờ xác nhận'}
                      </span>
                    </td>
                    <td className="py-2.5 px-4 font-num">{formatDateShort(inv.created_at)}</td>
                    <td className="py-2.5 px-4 text-right">
                      {inv.status === 'pending' && (
                        <button
                          type="button"
                          onClick={async () => {
                            await api.confirmBillingInvoice(inv.id);
                            await loadSummary();
                            onRefreshBootstrap();
                            onNotice(`Đã kích hoạt hóa đơn ${inv.invoice_code}`);
                          }}
                          className="px-2.5 py-1 rounded bg-[#0052FF]/12 text-[#0052FF] font-semibold cursor-pointer"
                        >
                          Xác nhận đã CK
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      <BillingUpgradeModal
        open={upgradeOpen}
        onClose={() => setUpgradeOpen(false)}
        initialSummary={summary}
        onUpgraded={async () => {
          await loadSummary();
          onRefreshBootstrap();
          onNotice('Đã nâng cấp gói & cập nhật hạn mức nhân sự');
        }}
      />
    </div>
  );
};
