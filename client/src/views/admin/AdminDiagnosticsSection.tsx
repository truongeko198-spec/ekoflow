import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CheckCircle2, AlertTriangle, XCircle, Info, RefreshCw, Copy, Mail, Radio, ChevronDown, ChevronUp } from 'lucide-react';
import { api, formatBytes } from '../../api';
import type { AdminDiagnosticsReport, DiagnosticRow, DiagnosticStatus } from '../../api';
import { formatDateTime } from '../../utils/fmt';

interface Props {
  onNotice?: (msg: string) => void;
}

type RelayResult = { status: DiagnosticStatus; detail: string } | null;

const STATUS_STYLE: Record<DiagnosticStatus, { color: string; Icon: typeof CheckCircle2 }> = {
  ok: { color: 'var(--status-success-text, #16a34a)', Icon: CheckCircle2 },
  warn: { color: 'var(--status-warning-text, #d97706)', Icon: AlertTriangle },
  error: { color: 'var(--status-danger-text, #dc2626)', Icon: XCircle },
  info: { color: 'var(--text-muted)', Icon: Info },
};

/** Thử lấy candidate "relay" từ TURN đang cấu hình, ngay trên trình duyệt của admin. */
async function runRelayProbe(timeoutMs = 8000): Promise<RelayResult> {
  if (typeof RTCPeerConnection === 'undefined') return { status: 'info', detail: 'unsupported' };
  const cfg = await api.getRtcConfig();
  const servers = (cfg.iceServers || []).filter((s) => {
    const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
    return urls.some((u) => /^turns?:/i.test(String(u)));
  });
  if (servers.length === 0) return { status: 'warn', detail: 'no_turn' };
  const pc = new RTCPeerConnection({ iceServers: servers, iceTransportPolicy: 'relay' });
  try {
    pc.createDataChannel('ekoflow-diag');
    const found = new Promise<boolean>((resolve) => {
      const timer = window.setTimeout(() => resolve(false), timeoutMs);
      pc.onicecandidate = (ev) => {
        if (ev.candidate && /\btyp relay\b/.test(ev.candidate.candidate)) {
          window.clearTimeout(timer);
          resolve(true);
        }
      };
      pc.onicegatheringstatechange = () => {
        if (pc.iceGatheringState === 'complete') {
          window.clearTimeout(timer);
          resolve(false);
        }
      };
    });
    await pc.setLocalDescription(await pc.createOffer());
    return (await found) ? { status: 'ok', detail: 'relay_ok' } : { status: 'error', detail: 'relay_failed' };
  } finally {
    pc.close();
  }
}

export const AdminDiagnosticsSection: React.FC<Props> = ({ onNotice }) => {
  const { t, i18n } = useTranslation('adminDiagnostics');
  const [report, setReport] = useState<AdminDiagnosticsReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [relay, setRelay] = useState<RelayResult>(null);
  const [relayBusy, setRelayBusy] = useState(false);
  const [mailBusy, setMailBusy] = useState(false);
  const [showGoogleGuide, setShowGoogleGuide] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      setReport(await api.getAdminDiagnostics());
    } catch (err: any) {
      setError(err?.message || t('loadFailed'));
    } finally {
      setLoading(false);
    }
  }, [t]);

  useEffect(() => {
    void load();
  }, [load]);

  const formatValue = (row: DiagnosticRow): string => {
    const v = row.value;
    if (v === null || v === undefined || v === '') return '';
    switch (row.key) {
      case 'turn':
        return t(`turnSource.${v}`, { defaultValue: String(v) });
      case 'mail':
        return String(v).toUpperCase();
      case 'backup':
        return t('value.backup', {
          at: formatDateTime(v.at, undefined, i18n.language),
          size: formatBytes(Number(v.size_bytes || 0)),
          files: Number(v.file_count || 0),
        });
      case 'disk':
        return t('value.disk', {
          free: formatBytes(Number(v.free_bytes || 0)),
          total: formatBytes(Number(v.total_bytes || 0)),
          pct: v.free_pct,
        });
      case 'clock':
        return t('value.clock', { sec: v.skew_sec });
      case 'google':
      case 'ai':
        return t(`value.${row.key}.${v}`, { defaultValue: '' });
      default:
        return typeof v === 'object' ? '' : String(v);
    }
  };

  const hintFor = (row: DiagnosticRow): string => {
    if (row.status === 'ok') return '';
    const specific = row.detail ? t(`hint.${row.key}.${row.detail}`, { defaultValue: '' }) : '';
    return specific || t(`hint.${row.key}.default`, { defaultValue: '' });
  };

  const buildReportText = (): string => {
    if (!report) return '';
    const lines = [
      `EkoFlow ${report.version} · ${t('reportGenerated')}: ${formatDateTime(report.generated_at, undefined, i18n.language)}`,
      `Node ${report.node} · uptime ${Math.round(report.uptime_sec / 60)} min`,
      '',
    ];
    for (const row of report.rows) {
      const value = formatValue(row);
      lines.push(`[${row.status.toUpperCase()}] ${t(`label.${row.key}`)}${value ? `: ${value}` : ''}${row.detail ? ` (${row.detail})` : ''}`);
    }
    if (relay) lines.push(`[${relay.status.toUpperCase()}] ${t('label.relay')} (${relay.detail})`);
    return lines.join('\n');
  };

  const copyText = async (text: string, okMsg: string) => {
    try {
      await navigator.clipboard.writeText(text);
      onNotice?.(okMsg);
    } catch {
      onNotice?.(t('copyFailed'));
    }
  };

  const handleRelay = async () => {
    setRelayBusy(true);
    try {
      setRelay(await runRelayProbe());
    } catch {
      setRelay({ status: 'error', detail: 'relay_failed' });
    } finally {
      setRelayBusy(false);
    }
  };

  const handleTestMail = async () => {
    setMailBusy(true);
    try {
      const res = await api.sendDiagnosticsTestMail();
      onNotice?.(t('testMailSent', { to: res.to }));
    } catch (err: any) {
      onNotice?.(err?.message || t('testMailFailed'));
    } finally {
      setMailBusy(false);
    }
  };

  const rowView = (key: string, status: DiagnosticStatus, value: string, hint: string, action?: React.ReactNode) => {
    const { color, Icon } = STATUS_STYLE[status];
    return (
      <div key={key} className="flex items-start gap-3 px-4 py-3 border-b last:border-b-0" style={{ borderColor: 'var(--border-subtle)' }} data-testid={`diag-row-${key}`}>
        <Icon className="w-4 h-4 mt-0.5 shrink-0" style={{ color }} aria-label={t(`status.${status}`)} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center justify-between gap-2">
            <span className="text-[13px] font-semibold">{t(`label.${key}`)}</span>
            <span className="text-[11px] font-semibold uppercase" style={{ color }}>
              {t(`status.${status}`)}
            </span>
          </div>
          {value && (
            <div className="text-xs break-all" style={{ color: 'var(--text-secondary)' }}>
              {value}
            </div>
          )}
          {hint && (
            <div className="text-xs mt-1" style={{ color: 'var(--text-muted)' }}>
              {hint}
            </div>
          )}
          {action && <div className="mt-2">{action}</div>}
        </div>
      </div>
    );
  };

  const mailRow = report?.rows.find((r) => r.key === 'mail');
  const googleRow = report?.rows.find((r) => r.key === 'google');

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-lg font-bold">{t('title')}</h2>
          <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
            {t('subtitle')}
          </p>
        </div>
        <div className="flex gap-2">
          <button
            type="button"
            onClick={() => void copyText(buildReportText(), t('reportCopied'))}
            disabled={!report}
            className="studio-btn-secondary px-3 py-2 rounded-lg text-xs cursor-pointer flex items-center gap-1.5"
          >
            <Copy className="w-3.5 h-3.5" />
            {t('copyReport')}
          </button>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="studio-btn-primary px-3 py-2 rounded-lg text-xs cursor-pointer flex items-center gap-1.5"
            data-testid="diag-run"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            {loading ? t('running') : t('runAgain')}
          </button>
        </div>
      </div>

      {error && <div className="text-xs text-[var(--status-danger-text)]">{error}</div>}

      {report && (
        <>
          <div className="flex flex-wrap gap-2 text-xs">
            {(['error', 'warn', 'ok', 'info'] as DiagnosticStatus[]).map((s) => (
              <span key={s} className="px-2.5 py-1 rounded-full font-semibold" style={{ color: STATUS_STYLE[s].color, background: 'var(--bg-elevated)' }}>
                {t(`summary.${s}`, { count: report.summary[s] || 0 })}
              </span>
            ))}
            <span className="px-2.5 py-1" style={{ color: 'var(--text-muted)' }}>
              {t('reportGenerated')}: {formatDateTime(report.generated_at, undefined, i18n.language)}
            </span>
          </div>

          <div className="rounded-xl border overflow-hidden" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
            {report.rows.map((row) => {
              let action: React.ReactNode = null;
              if (row.key === 'mail' && mailRow?.status !== 'warn') {
                action = (
                  <button type="button" onClick={() => void handleTestMail()} disabled={mailBusy} className="studio-btn-secondary px-2.5 py-1 rounded-lg text-[11px] cursor-pointer inline-flex items-center gap-1">
                    <Mail className="w-3 h-3" />
                    {t('sendTestMail')}
                  </button>
                );
              }
              if (row.key === 'google') {
                action = (
                  <button type="button" onClick={() => setShowGoogleGuide((v) => !v)} className="studio-btn-secondary px-2.5 py-1 rounded-lg text-[11px] cursor-pointer inline-flex items-center gap-1">
                    {showGoogleGuide ? <ChevronUp className="w-3 h-3" /> : <ChevronDown className="w-3 h-3" />}
                    {t('google.guideButton')}
                  </button>
                );
              }
              if (row.key === 'turn') {
                action = (
                  <button type="button" onClick={() => void handleRelay()} disabled={relayBusy} className="studio-btn-secondary px-2.5 py-1 rounded-lg text-[11px] cursor-pointer inline-flex items-center gap-1" data-testid="diag-relay">
                    <Radio className="w-3 h-3" />
                    {relayBusy ? t('relayRunning') : t('relayTest')}
                  </button>
                );
              }
              const view = rowView(row.key, row.status, formatValue(row), hintFor(row), action);
              if (row.key === 'turn' && relay) {
                return (
                  <React.Fragment key="turn-group">
                    {view}
                    {rowView('relay', relay.status, '', relay.status === 'ok' ? '' : t(`hint.relay.${relay.detail}`, { defaultValue: '' }))}
                  </React.Fragment>
                );
              }
              if (row.key === 'google' && showGoogleGuide) {
                return (
                  <React.Fragment key="google-group">
                    {view}
                    <div className="px-4 py-3 border-b text-xs space-y-2" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
                      <ol className="list-decimal pl-4 space-y-1" style={{ color: 'var(--text-secondary)' }}>
                        <li>{t('google.step1')}</li>
                        <li>{t('google.step2')}</li>
                        <li>{t('google.step3')}</li>
                        <li>{t('google.step4')}</li>
                      </ol>
                      {[
                        { label: t('google.origin'), value: report.google_setup.javascript_origin },
                        { label: t('google.redirect'), value: report.google_setup.redirect_uri },
                      ].map((item) => (
                        <div key={item.label} className="flex items-center gap-2">
                          <span className="font-semibold shrink-0">{item.label}</span>
                          <code className="flex-1 min-w-0 truncate px-2 py-1 rounded" style={{ background: 'var(--bg-elevated)' }}>
                            {item.value}
                          </code>
                          <button type="button" onClick={() => void copyText(item.value, t('copied'))} className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer" aria-label={t('copy')}>
                            <Copy className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      ))}
                      <p style={{ color: 'var(--text-muted)' }}>{t('google.httpsNote')}</p>
                      {googleRow?.status !== 'ok' && <p style={{ color: 'var(--text-muted)' }}>{t('google.envNote')}</p>}
                    </div>
                  </React.Fragment>
                );
              }
              return view;
            })}
          </div>
        </>
      )}
    </div>
  );
};

export default AdminDiagnosticsSection;
