import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Download, Loader2 } from 'lucide-react';
import { api } from '../../api';

type ExportChannel = Awaited<ReturnType<typeof api.adminExportChannels>>[number];

interface AdminDataExportPanelProps {
  onNotice: (msg: string) => void;
}

export const AdminDataExportPanel: React.FC<AdminDataExportPanelProps> = ({ onNotice }) => {
  const { t } = useTranslation('adminOrg');
  const [channels, setChannels] = useState<ExportChannel[]>([]);
  const [channelId, setChannelId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [busy, setBusy] = useState<'members' | 'messages' | null>(null);

  useEffect(() => {
    api
      .adminExportChannels()
      .then(setChannels)
      .catch(() => setChannels([]));
  }, []);

  async function download(kind: 'members' | 'messages') {
    setBusy(kind);
    try {
      if (kind === 'members') {
        await api.downloadAdminCsv('/api/admin/export/members.csv', 'ekoflow-nhan-su.csv');
      } else {
        const qs = new URLSearchParams();
        if (from) qs.set('from', from);
        if (to) qs.set('to', to);
        const suffix = qs.toString() ? `?${qs}` : '';
        await api.downloadAdminCsv(
          `/api/admin/export/channels/${encodeURIComponent(channelId)}/messages.csv${suffix}`,
          `ekoflow-chat-${channelId}.csv`,
        );
      }
      onNotice(t('dataExport.downloaded'));
    } catch (err: any) {
      onNotice(err?.message || t('dataExport.error'));
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="rounded-xl border p-4 space-y-3" style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}>
      <div>
        <div className="text-xs font-bold">{t('dataExport.title')}</div>
        <div className="text-[11px] mt-0.5" style={{ color: 'var(--text-muted)' }}>
          {t('dataExport.subtitle')}
        </div>
      </div>

      <button
        type="button"
        onClick={() => download('members')}
        disabled={busy !== null}
        data-testid="admin-export-members"
        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border text-xs font-semibold cursor-pointer hover:bg-[var(--bg-hover)] disabled:opacity-50"
        style={{ borderColor: 'var(--border-subtle)' }}
      >
        {busy === 'members' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
        {t('dataExport.members')}
      </button>

      <div className="grid grid-cols-1 sm:grid-cols-[1fr_auto_auto_auto] gap-2 items-end">
        <label className="block">
          <span className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
            {t('dataExport.channel')}
          </span>
          <select
            value={channelId}
            onChange={(e) => setChannelId(e.target.value)}
            data-testid="admin-export-channel"
            className="studio-input w-full rounded-xl px-3 py-2 text-xs"
          >
            <option value="">{t('dataExport.channelPlaceholder')}</option>
            {channels.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} · {t('dataExport.messageCount', { count: c.message_count })}
              </option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
            {t('dataExport.from')}
          </span>
          <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} className="studio-input rounded-xl px-3 py-2 text-xs" />
        </label>
        <label className="block">
          <span className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
            {t('dataExport.to')}
          </span>
          <input type="date" value={to} onChange={(e) => setTo(e.target.value)} className="studio-input rounded-xl px-3 py-2 text-xs" />
        </label>
        <button
          type="button"
          onClick={() => download('messages')}
          disabled={!channelId || busy !== null}
          data-testid="admin-export-messages"
          className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold text-white bg-[#0052FF] cursor-pointer disabled:opacity-50"
        >
          {busy === 'messages' ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Download className="w-3.5 h-3.5" />}
          {t('dataExport.messages')}
        </button>
      </div>
      <div className="text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
        {t('dataExport.note')}
      </div>
    </div>
  );
};
