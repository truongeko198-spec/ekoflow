import React, { useEffect, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Copy,
  Globe,
  Mail,
  Plus,
  RefreshCw,
  Send,
  Server,
  ShieldCheck,
  Trash2,
} from 'lucide-react';
import { api, formatDateShort, formatTimeShort } from '../../api';
import type { AdminConsolePayload } from '../../types';

interface AdminEmailSectionProps {
  section: string;
  data: AdminConsolePayload;
  isAdmin: boolean;
  onReload: () => Promise<void>;
  onNotice: (msg: string) => void;
}

export const AdminEmailSection: React.FC<AdminEmailSectionProps> = ({
  section,
  data,
  isAdmin,
  onReload,
  onNotice,
}) => {
  const [domainInput, setDomainInput] = useState('');
  const [busy, setBusy] = useState(false);

  // Gateway (SMTP / IMAP / Inbound Webhook) state
  const [accounts, setAccounts] = useState<any[]>([]);
  const [outbox, setOutbox] = useState<any[]>([]);
  const [gatewayLoading, setGatewayLoading] = useState(false);
  const [revealedWebhookSecret, setRevealedWebhookSecret] = useState<string | null>(null);
  const [gwEmail, setGwEmail] = useState('');
  const [gwDisplay, setGwDisplay] = useState('EkoMail Gateway');
  const [gwSmtpHost, setGwSmtpHost] = useState('');
  const [gwSmtpPort, setGwSmtpPort] = useState('587');
  const [gwSmtpSecure, setGwSmtpSecure] = useState(false);
  const [gwSmtpUser, setGwSmtpUser] = useState('');
  const [gwSmtpPass, setGwSmtpPass] = useState('');
  const [gwImapHost, setGwImapHost] = useState('');
  const [gwImapPort, setGwImapPort] = useState('993');
  const [gwImapSecure, setGwImapSecure] = useState(true);
  const [gwImapUser, setGwImapUser] = useState('');
  const [gwImapPass, setGwImapPass] = useState('');

  // OAuth2 1-Click Connect Status (Credentials managed centrally by EkoTech Ops)
  const [oauthApps, setOauthApps] = useState<Record<string, any>>({});

  async function loadGatewayData() {
    setGatewayLoading(true);
    try {
      const [accRes, outRes, oauthRes] = await Promise.all([
        api.getAdminMailAccounts(),
        api.getMailOutbox(),
        api.getAdminMailOAuthApps().catch(() => ({ apps: {} })),
      ]);
      setAccounts(accRes?.accounts || []);
      setOutbox(outRes?.outbox || []);
      setOauthApps(oauthRes?.apps || {});
    } catch {} finally {
      setGatewayLoading(false);
    }
  }

  useEffect(() => {
    if (section === 'gateway') {
      loadGatewayData();
    }
  }, [section]);

  async function handleCreateGateway(e: React.FormEvent) {
    e.preventDefault();
    if (!gwEmail.trim() || !isAdmin) return;
    setBusy(true);
    try {
      const res = await api.createAdminMailAccount({
        email_address: gwEmail.trim(),
        display_name: gwDisplay.trim() || 'EkoMail Gateway',
        smtp_host: gwSmtpHost.trim(),
        smtp_port: Number(gwSmtpPort) || 587,
        smtp_secure: gwSmtpSecure,
        smtp_user: gwSmtpUser.trim(),
        smtp_pass: gwSmtpPass,
        imap_host: gwImapHost.trim(),
        imap_port: Number(gwImapPort) || 993,
        imap_secure: gwImapSecure,
        imap_user: gwImapUser.trim(),
        imap_pass: gwImapPass,
      });
      if (res?.inbound_webhook_secret) {
        setRevealedWebhookSecret(res.inbound_webhook_secret);
      }
      setGwEmail('');
      setGwSmtpHost('');
      setGwSmtpUser('');
      setGwSmtpPass('');
      setGwImapHost('');
      setGwImapUser('');
      setGwImapPass('');
      await loadGatewayData();
      onNotice('Đã lưu cấu hình cổng Email gửi/nhận ngoài (mật khẩu đã được mã hóa bảo mật)');
    } catch (err: any) {
      onNotice(err?.message || 'Không thể lưu cổng Email');
    } finally {
      setBusy(false);
    }
  }

  async function handleAddDomain(e: React.FormEvent) {
    e.preventDefault();
    if (!domainInput.trim()) return;
    setBusy(true);
    try {
      await api.adminCreateMailDomain(domainInput.trim());
      setDomainInput('');
      await onReload();
      onNotice('Đã thêm tên miền Email mới');
    } catch (err: any) {
      onNotice(err?.message || 'Không thể thêm tên miền');
    } finally {
      setBusy(false);
    }
  }

  if (section === 'gateway') {
    return (
      <div className="space-y-4" data-testid="admin-mail-gateway-panel">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold flex items-center gap-2">
              <Server className="w-4 h-4 text-[#0052FF]" /> Cổng gửi/nhận Email bên ngoài (SMTP / IMAP / Webhook)
            </h2>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              Cấu hình máy chủ SMTP &amp; IMAP để gửi/nhận email 2 chiều với Gmail, Outlook và đối tác bên ngoài. Thông tin kết nối được bảo mật tự động theo chuẩn doanh nghiệp.
            </p>
          </div>
          <button
            type="button"
            onClick={loadGatewayData}
            disabled={gatewayLoading}
            className="px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <RefreshCw className={`w-3.5 h-3.5 ${gatewayLoading ? 'animate-spin' : ''}`} />
            Làm mới
          </button>
        </div>

        {revealedWebhookSecret && (
          <div className="p-3.5 rounded-xl border border-[#10B981]/40 bg-[#10B981]/10 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div>
              <div className="font-bold text-[#10B981]">Khóa bí mật Inbound Webhook (chỉ hiển thị 1 lần):</div>
              <div className="font-mono mt-0.5 break-all">{revealedWebhookSecret}</div>
            </div>
            <button
              type="button"
              onClick={() => {
                navigator.clipboard?.writeText(revealedWebhookSecret).catch(() => { /* Trình duyệt từ chối clipboard */ });
                onNotice('Đã sao chép khóa Webhook Inbound');
              }}
              className="px-2.5 py-1.5 rounded-lg bg-[#0B1F5C] text-white font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Copy className="w-3.5 h-3.5" /> Sao chép
            </button>
          </div>
        )}

        {/* OAuth2 1-Click Connect Status (Configured centrally by EkoTech Ops) */}
        <div
          data-testid="admin-mail-oauth-section"
          className="rounded-xl border p-4 flex flex-wrap items-center justify-between gap-3"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <div className="space-y-0.5">
            <div className="text-xs font-bold flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4 text-[#0052FF]" /> Kết nối 1 chạm Gmail &amp; Outlook (Quản lý mặc định bởi EkoTech)
            </div>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              Ứng dụng OAuth2 dùng chung được vận hành sẵn ở tầng hệ thống; nhân sự chỉ cần bấm &ldquo;Kết nối 1 chạm&rdquo; trong EkoMail.
            </div>
          </div>
          <div className="flex items-center gap-2 text-[11px] font-bold">
            <span className={`px-2.5 py-1 rounded-full ${oauthApps.google?.configured ? 'bg-[#10B981]/15 text-[#0E9F6E]' : 'bg-black/5 dark:bg-white/10 text-[var(--text-muted)]'}`}>
              Gmail: {oauthApps.google?.configured ? 'Sẵn sàng' : 'Chưa kích hoạt'}
            </span>
            <span className={`px-2.5 py-1 rounded-full ${oauthApps.microsoft?.configured ? 'bg-[#10B981]/15 text-[#0E9F6E]' : 'bg-black/5 dark:bg-white/10 text-[var(--text-muted)]'}`}>
              Outlook: {oauthApps.microsoft?.configured ? 'Sẵn sàng' : 'Chưa kích hoạt'}
            </span>
          </div>
        </div>

        {isAdmin && (
          <form
            onSubmit={handleCreateGateway}
            className="rounded-xl border p-4 space-y-3"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="text-xs font-bold">Thêm cấu hình cổng SMTP / IMAP mới</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 text-xs">
              <input
                value={gwEmail}
                onChange={(e) => setGwEmail(e.target.value)}
                data-testid="gw-email-input"
                placeholder="Email gửi/nhận (vd: noreply@ekotech.io.vn)"
                className="studio-input rounded-lg px-3 py-1.5"
                required
              />
              <input
                value={gwDisplay}
                onChange={(e) => setGwDisplay(e.target.value)}
                placeholder="Tên hiển thị (vd: EkoTech Mail)"
                className="studio-input rounded-lg px-3 py-1.5"
              />
              <input
                value={gwSmtpHost}
                onChange={(e) => setGwSmtpHost(e.target.value)}
                data-testid="gw-smtp-host-input"
                placeholder="SMTP Host (vd: smtp.gmail.com)"
                className="studio-input rounded-lg px-3 py-1.5"
              />
              <div className="flex gap-2">
                <input
                  value={gwSmtpPort}
                  onChange={(e) => setGwSmtpPort(e.target.value)}
                  placeholder="Port (587)"
                  className="studio-input rounded-lg px-2.5 py-1.5 w-24"
                />
                <label className="flex items-center gap-1.5 text-[11px] cursor-pointer">
                  <input type="checkbox" checked={gwSmtpSecure} onChange={(e) => setGwSmtpSecure(e.target.checked)} />
                  SSL/TLS
                </label>
              </div>
              <input
                value={gwSmtpUser}
                onChange={(e) => setGwSmtpUser(e.target.value)}
                placeholder="SMTP User"
                className="studio-input rounded-lg px-3 py-1.5"
              />
              <input
                type="password"
                value={gwSmtpPass}
                onChange={(e) => setGwSmtpPass(e.target.value)}
                placeholder="SMTP App Password"
                className="studio-input rounded-lg px-3 py-1.5"
              />
              <input
                value={gwImapHost}
                onChange={(e) => setGwImapHost(e.target.value)}
                placeholder="IMAP Host (vd: imap.gmail.com)"
                className="studio-input rounded-lg px-3 py-1.5"
              />
              <div className="flex gap-2">
                <input
                  value={gwImapPort}
                  onChange={(e) => setGwImapPort(e.target.value)}
                  placeholder="Port (993)"
                  className="studio-input rounded-lg px-2.5 py-1.5 w-24"
                />
                <label className="flex items-center gap-1.5 text-[11px] cursor-pointer">
                  <input type="checkbox" checked={gwImapSecure} onChange={(e) => setGwImapSecure(e.target.checked)} />
                  IMAP TLS
                </label>
              </div>
              <input
                value={gwImapUser}
                onChange={(e) => setGwImapUser(e.target.value)}
                placeholder="IMAP User"
                className="studio-input rounded-lg px-3 py-1.5"
              />
              <input
                type="password"
                value={gwImapPass}
                onChange={(e) => setGwImapPass(e.target.value)}
                placeholder="IMAP App Password"
                className="studio-input rounded-lg px-3 py-1.5"
              />
            </div>
            <div className="flex justify-end">
              <button
                type="submit"
                disabled={busy}
                data-testid="gw-save-btn"
                className="studio-btn-primary rounded-lg px-4 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" /> Lưu cấu hình cổng Mail
              </button>
            </div>
          </form>
        )}

        <div className="rounded-xl border overflow-x-auto" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
          <table className="w-full text-left border-collapse text-xs min-w-[640px]">
            <thead>
              <tr className="border-b text-[11px] font-semibold" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}>
                <th className="py-2.5 px-3.5">Địa chỉ cổng</th>
                <th className="py-2.5 px-3.5">SMTP Outbound</th>
                <th className="py-2.5 px-3.5">IMAP Inbound</th>
                <th className="py-2.5 px-3.5">Trạng thái</th>
                <th className="py-2.5 px-3.5 text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {accounts.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                    Chưa có cổng SMTP/IMAP nào được cấu hình.
                  </td>
                </tr>
              ) : (
                accounts.map((acc) => (
                  <tr key={acc.id} className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                    <td className="py-2.5 px-3.5 font-semibold">
                      <div>{acc.email_address}</div>
                      <div className="text-[10px]" style={{ color: 'var(--text-muted)' }}>{acc.display_name}</div>
                    </td>
                    <td className="py-2.5 px-3.5 font-num">{acc.smtp_host ? `${acc.smtp_host}:${acc.smtp_port}` : '—'}</td>
                    <td className="py-2.5 px-3.5 font-num">{acc.imap_host ? `${acc.imap_host}:${acc.imap_port}` : '—'}</td>
                    <td className="py-2.5 px-3.5">
                      <span
                        className={`px-2 py-0.5 rounded text-[11px] font-semibold ${
                          acc.status === 'verified'
                            ? 'bg-[#10B981]/12 text-[#10B981]'
                            : acc.status === 'error'
                            ? 'bg-red-500/12 text-[#DC2626]'
                            : 'bg-[#0052FF]/12 text-[#0052FF]'
                        }`}
                      >
                        {acc.status === 'verified' ? 'Đã xác thực' : acc.status === 'error' ? 'Lỗi kết nối' : 'Đã cấu hình'}
                      </span>
                      {acc.last_error && (
                        <div className="text-[10px] text-[#DC2626] truncate max-w-[180px]" title={acc.last_error}>
                          {acc.last_error}
                        </div>
                      )}
                    </td>
                    <td className="py-2.5 px-3.5 text-right space-x-1.5 whitespace-nowrap">
                      {isAdmin && (
                        <>
                          <button
                            type="button"
                            data-testid={`gw-test-smtp-${acc.id}`}
                            onClick={async () => {
                              try {
                                const r = await api.testAdminMailSmtp(acc.id);
                                onNotice(r.ok ? `Kết nối SMTP thành công (${r.latency_ms}ms)` : `Lỗi SMTP: ${r.error}`);
                              } catch (err: any) {
                                onNotice(err?.message || 'Kiểm tra SMTP thất bại');
                              }
                              loadGatewayData();
                            }}
                            className="px-2 py-1 rounded border text-[11px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
                            style={{ borderColor: 'var(--border-subtle)' }}
                          >
                            Test SMTP
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                const r = await api.syncAdminMailImap(acc.id);
                                onNotice(r.ok ? `Đã đồng bộ ${r.synced} thư mới qua IMAP` : `Lỗi IMAP: ${r.error}`);
                              } catch (err: any) {
                                onNotice(err?.message || 'Đồng bộ IMAP thất bại');
                              }
                              loadGatewayData();
                            }}
                            className="px-2 py-1 rounded border text-[11px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
                            style={{ borderColor: 'var(--border-subtle)' }}
                          >
                            Sync IMAP
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              await api.deleteAdminMailAccount(acc.id);
                              onNotice('Đã xóa cấu hình cổng Email');
                              loadGatewayData();
                            }}
                            className="p-1.5 rounded text-[#DC2626] hover:bg-red-500/10 inline-flex items-center cursor-pointer"
                            title="Xóa cổng"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="rounded-xl border overflow-x-auto" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
          <div className="px-4 py-2.5 border-b text-xs font-bold flex items-center justify-between" style={{ borderColor: 'var(--border-subtle)' }}>
            <span className="flex items-center gap-1.5">
              <Send className="w-3.5 h-3.5 text-[#0052FF]" /> Hàng đợi gửi thư ra ngoài (Outbox: {outbox.length})
            </span>
          </div>
          <table className="w-full text-left border-collapse text-xs min-w-[600px]">
            <thead>
              <tr className="border-b text-[11px] font-semibold" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}>
                <th className="py-2 px-3.5">Người nhận ngoài</th>
                <th className="py-2 px-3.5">Tiêu đề</th>
                <th className="py-2 px-3.5">Trạng thái</th>
                <th className="py-2 px-3.5">Thời gian</th>
                <th className="py-2 px-3.5 text-right">Thao tác</th>
              </tr>
            </thead>
            <tbody>
              {outbox.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-5 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                    Chưa có email gửi ra ngoài nào trong hàng đợi.
                  </td>
                </tr>
              ) : (
                outbox.map((item) => (
                  <tr key={item.id} className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                    <td className="py-2 px-3.5 font-num">{(item.to_emails || []).join(', ') || '—'}</td>
                    <td className="py-2 px-3.5 truncate max-w-[200px]">{item.subject}</td>
                    <td className="py-2 px-3.5">
                      <span
                        className={`px-2 py-0.5 rounded text-[10.5px] font-semibold ${
                          item.status === 'sent'
                            ? 'bg-[#10B981]/12 text-[#10B981]'
                            : item.status === 'failed'
                            ? 'bg-red-500/12 text-[#DC2626]'
                            : 'bg-amber-500/12 text-[#D97706]'
                        }`}
                      >
                        {item.status === 'sent' ? 'Đã gửi' : item.status === 'failed' ? 'Thất bại' : 'Đang chờ'}
                      </span>
                      {item.last_error && (
                        <div className="text-[10px] text-[#DC2626] truncate max-w-[180px]" title={item.last_error}>
                          {item.last_error}
                        </div>
                      )}
                    </td>
                    <td className="py-2 px-3.5 font-num" style={{ color: 'var(--text-muted)' }}>
                      {formatDateShort(item.created_at)} {formatTimeShort(item.created_at)}
                    </td>
                    <td className="py-2 px-3.5 text-right">
                      {item.status === 'failed' && (
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.retryMailOutbox(item.id);
                              onNotice('Đã thử gửi lại email qua SMTP');
                            } catch (err: any) {
                              onNotice(err?.message || 'Gửi lại thất bại');
                            }
                            loadGatewayData();
                          }}
                          className="px-2 py-1 rounded border text-[11px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        >
                          Thử lại
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (section === 'addresses') {
    return (
      <div className="space-y-4">
        <div>
          <h2 className="text-base font-bold">Quản lý địa chỉ Email doanh nghiệp</h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            Danh bạ hộp thư nội bộ gắn với tên miền đã xác minh của {data.organization?.name}.
          </p>
        </div>

        <div className="rounded-xl border overflow-x-auto" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
          <table className="w-full text-left border-collapse text-xs min-w-[560px]">
            <thead>
              <tr className="border-b text-[11px] font-semibold" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}>
                <th className="py-2.5 px-3.5">Nhân sự</th>
                <th className="py-2.5 px-3.5">Địa chỉ Email</th>
                <th className="py-2.5 px-3.5">Phòng ban</th>
                <th className="py-2.5 px-3.5">Trạng thái hộp thư</th>
              </tr>
            </thead>
            <tbody>
              {data.users.filter((u) => u.id !== 'u-ekobot').map((u) => (
                <tr key={u.id} className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                  <td className="py-2.5 px-3.5 font-semibold">{u.name}</td>
                  <td className="py-2.5 px-3.5 font-num">{u.email}</td>
                  <td className="py-2.5 px-3.5" style={{ color: 'var(--text-secondary)' }}>{u.department}</td>
                  <td className="py-2.5 px-3.5">
                    <span className={`px-2 py-0.5 rounded text-[11px] font-semibold ${u.active ? 'bg-[#10B981]/12 text-[#10B981]' : 'bg-red-500/12 text-[#DC2626]'}`}>
                      {u.active ? 'Đang nhận thư' : 'Tạm khóa'}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    );
  }

  if (section === 'security' || section === 'compliance') {
    const watermark = Boolean(data.organization?.policies?.watermark_enabled);
    return (
      <div className="space-y-4 max-w-2xl">
        <div>
          <h2 className="text-base font-bold">
            {section === 'security' ? 'Bảo mật và chống thư rác EkoMail' : 'Tuân thủ & Lưu trữ dữ liệu Email'}
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            Áp dụng chính sách bảo mật thư điện tử toàn tổ chức {data.organization?.name}.
          </p>
        </div>

        <div className="rounded-xl border divide-y" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
          <div className="p-4 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-bold flex items-center gap-1.5">
                <ShieldCheck className="w-4 h-4 text-[#10B981]" /> Kiểm tra SPF / DKIM / DMARC bắt buộc
              </div>
              <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Cảnh báo tự động khi nhận email giả mạo tên miền doanh nghiệp.
              </div>
            </div>
            <span className="px-2.5 py-1 rounded bg-[#10B981]/12 text-[#10B981] text-[11px] font-bold">Luôn bật</span>
          </div>

          <div className="p-4 flex items-center justify-between gap-3">
            <div>
              <div className="text-xs font-bold">Watermark bảo mật trên Email & Tài liệu nội bộ</div>
              <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
                Gắn dấu vết người xem lên màn hình đọc thư nhạy cảm.
              </div>
            </div>
            <button
              type="button"
              disabled={!isAdmin}
              onClick={async () => {
                await api.adminUpdateOrganization({ policies: { watermark_enabled: !watermark } });
                await onReload();
                onNotice(`Đã ${!watermark ? 'bật' : 'tắt'} Watermark bảo mật`);
              }}
              className={`px-3 py-1 rounded-lg text-xs font-semibold cursor-pointer ${
                watermark ? 'bg-[#0052FF] text-white' : 'bg-[var(--bg-subtle)]'
              }`}
            >
              {watermark ? 'Đang bật' : 'Đang tắt'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  // Default: Domains Management (Image 8)
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold flex items-center gap-2">
            <Mail className="w-4 h-4 text-[#0052FF]" /> Quản lý tên miền
          </h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
            Email &gt; Quản lý Dịch vụ &gt; Quản lý tên miền gửi/nhận của {data.organization?.name}.
          </p>
        </div>

        {isAdmin && (
          <form onSubmit={handleAddDomain} className="flex items-center gap-2">
            <input
              value={domainInput}
              onChange={(e) => setDomainInput(e.target.value)}
              data-testid="add-domain-input"
              placeholder="vd: media.ekotech.io.vn"
              className="studio-input rounded-lg px-3 py-1.5 text-xs w-52"
            />
            <button
              type="submit"
              disabled={busy}
              data-testid="add-domain-submit"
              className="studio-btn-primary rounded-lg px-3.5 py-1.5 text-xs flex items-center gap-1 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> Thêm tên miền
            </button>
          </form>
        )}
      </div>

      <div className="rounded-xl border overflow-x-auto" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
        <table className="w-full text-left border-collapse text-xs min-w-[640px]">
          <thead>
            <tr className="border-b text-[11px] font-semibold" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)', color: 'var(--text-muted)' }}>
              <th className="py-2.5 px-3.5">Tên miền</th>
              <th className="py-2.5 px-3.5">Loại</th>
              <th className="py-2.5 px-3.5">Bản ghi DNS (MX / SPF / DKIM / DMARC)</th>
              <th className="py-2.5 px-3.5">Trạng thái</th>
              <th className="py-2.5 px-3.5 text-right">Thao tác</th>
            </tr>
          </thead>
          <tbody>
            {data.mailDomains.map((d) => (
              <tr key={d.id} className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                <td className="py-3 px-3.5 font-semibold flex items-center gap-2">
                  <Globe className="w-3.5 h-3.5 text-[#0052FF] shrink-0" />
                  <span className="font-num">{d.domain}</span>
                </td>
                <td className="py-3 px-3.5">
                  <span className="px-2 py-0.5 rounded bg-[var(--bg-subtle)] text-[11px] font-medium">
                    {d.is_primary ? 'Tên miền chính' : 'Tên miền phụ'}
                  </span>
                </td>
                <td className="py-3 px-3.5">
                  <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] font-num">
                    {[
                      ['MX', d.mx_verified],
                      ['SPF', d.spf_verified],
                      ['DKIM', d.dkim_verified],
                      ['DMARC', d.dmarc_verified],
                    ].map(([k, ok]) => (
                      <span
                        key={String(k)}
                        className={`px-1.5 py-0.5 rounded font-semibold ${
                          ok ? 'bg-[#10B981]/12 text-[#10B981]' : 'bg-amber-500/12 text-[#D97706]'
                        }`}
                      >
                        {k} {ok ? '✓' : '?'}
                      </span>
                    ))}
                  </div>
                </td>
                <td className="py-3 px-3.5">
                  {d.status === 'verified' ? (
                    <span className="inline-flex items-center gap-1 text-[#10B981] font-semibold">
                      <CheckCircle2 className="w-3.5 h-3.5" /> Đã xác minh
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 text-[#D97706] font-semibold">
                      <AlertCircle className="w-3.5 h-3.5" /> Chờ xác minh
                    </span>
                  )}
                </td>
                <td className="py-3 px-3.5 text-right space-x-1.5">
                  {isAdmin && d.status !== 'verified' && (
                    <button
                      type="button"
                      data-testid={`verify-domain-${d.domain}`}
                      onClick={async () => {
                        await api.adminVerifyMailDomain(d.id);
                        await onReload();
                        onNotice(`Đã xác minh DNS cho ${d.domain}`);
                      }}
                      className="px-2.5 py-1 rounded-md bg-[#0052FF] text-white text-[11px] font-semibold cursor-pointer"
                    >
                      Xác minh DNS
                    </button>
                  )}
                  {isAdmin && !d.is_primary && (
                    <button
                      type="button"
                      data-testid={`delete-domain-${d.domain}`}
                      onClick={async () => {
                        await api.adminDeleteMailDomain(d.id);
                        await onReload();
                        onNotice(`Đã xóa tên miền ${d.domain}`);
                      }}
                      className="p-1.5 rounded-md text-[#DC2626] hover:bg-red-500/10 cursor-pointer inline-flex items-center"
                      title="Xóa tên miền"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
