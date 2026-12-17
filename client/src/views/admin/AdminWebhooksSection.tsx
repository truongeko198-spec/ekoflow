import React, { useEffect, useState } from 'react';
import { Copy, History, Play, Plus, Trash2, Webhook } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api, formatDateShort, formatTimeShort } from '../../api';
import { SectionCard, StatusBadge } from '../../components/ui';

interface AdminWebhooksSectionProps {
  isAdmin: boolean;
  onNotice: (msg: string) => void;
}

export const AdminWebhooksSection: React.FC<AdminWebhooksSectionProps> = ({ isAdmin, onNotice }) => {
  const { t } = useTranslation('adminSectionsB');
  const [webhooks, setWebhooks] = useState<any[]>([]);
  const [availableEvents, setAvailableEvents] = useState<string[]>(['*']);
  const [loading, setLoading] = useState(true);

  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const [selectedEvents, setSelectedEvents] = useState<string[]>(['*']);
  const [revealedSecret, setRevealedSecret] = useState<{ name: string; secret: string } | null>(null);
  const [deliveriesByHook, setDeliveriesByHook] = useState<Record<string, any[]>>({});
  const [expandedHookId, setExpandedHookId] = useState<string | null>(null);

  async function loadWebhooks() {
    setLoading(true);
    try {
      const res = await api.getAdminWebhooks();
      setWebhooks(res?.webhooks || []);
      setAvailableEvents(res?.available_events || ['*']);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadWebhooks();
  }, []);

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || !url.trim()) return;
    try {
      const created = await api.createAdminWebhook({
        name: name.trim(),
        url: url.trim(),
        events: selectedEvents.length ? selectedEvents : ['*'],
      });
      if (created?.secret) setRevealedSecret({ name: created.name, secret: created.secret });
      setName('');
      setUrl('');
      setSelectedEvents(['*']);
      await loadWebhooks();
      onNotice(t('webhooks.notices.created'));
    } catch (err: any) {
      onNotice(err?.message || t('webhooks.notices.createFailed'));
    }
  }

  async function toggleDeliveries(hookId: string) {
    if (expandedHookId === hookId) {
      setExpandedHookId(null);
      return;
    }
    setExpandedHookId(hookId);
    const list = await api.getAdminWebhookDeliveries(hookId).catch(() => []);
    setDeliveriesByHook((prev) => ({ ...prev, [hookId]: Array.isArray(list) ? list : [] }));
  }

  return (
    <div className="space-y-5 max-w-5xl" data-testid="admin-webhooks-section">
      <div>
        <h2 className="text-base font-bold flex items-center gap-2">
          <Webhook className="w-4 h-4 text-[#0052FF]" /> {t('webhooks.title')}
        </h2>
        <p className="text-xs" style={{ color: 'var(--text-muted)' }}>
          {t('webhooks.subtitle')}
        </p>
      </div>

      {revealedSecret && (
        <div
          className="rounded-xl border p-4 flex flex-wrap items-center justify-between gap-3 text-xs"
          style={{ borderColor: 'var(--accent)', background: 'var(--accent-soft)' }}
        >
          <div className="space-y-0.5 min-w-0">
            <div className="font-bold" style={{ color: 'var(--accent)' }}>
              {t('webhooks.secretBanner', { name: revealedSecret.name })}
            </div>
            <div className="font-mono text-[11px] break-all">{revealedSecret.secret}</div>
          </div>
          <button
            type="button"
            onClick={() => {
              navigator.clipboard?.writeText(revealedSecret.secret).catch(() => { /* Browser denied clipboard access */ });
              onNotice(t('webhooks.notices.secretCopied'));
            }}
            className="studio-btn-primary px-3 py-1.5 rounded-lg flex items-center gap-1 cursor-pointer shrink-0"
          >
            <Copy className="w-3.5 h-3.5" /> {t('webhooks.copySecret')}
          </button>
        </div>
      )}

      {isAdmin && (
        <SectionCard title={t('webhooks.createCard.title')} subtitle={t('webhooks.createCard.subtitle')}>
          <form onSubmit={handleCreate} className="space-y-3 text-xs">
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <div>
                <label className="block font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>{t('webhooks.form.nameLabel')}</label>
                <input
                  required
                  data-testid="webhook-name-input"
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  placeholder={t('webhooks.form.namePlaceholder')}
                  className="studio-input w-full rounded-lg px-3 py-2"
                />
              </div>
              <div>
                <label className="block font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>{t('webhooks.form.urlLabel')}</label>
                <input
                  required
                  data-testid="webhook-url-input"
                  value={url}
                  onChange={(e) => setUrl(e.target.value)}
                  placeholder={t('webhooks.form.urlPlaceholder')}
                  className="studio-input w-full rounded-lg px-3 py-2"
                />
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="font-semibold" style={{ color: 'var(--text-muted)' }}>{t('webhooks.form.eventsLabel')}</div>
              <div className="flex flex-wrap gap-1.5">
                {availableEvents.map((ev) => {
                  const active = selectedEvents.includes(ev);
                  return (
                    <button
                      key={ev}
                      type="button"
                      onClick={() => {
                        if (ev === '*') {
                          setSelectedEvents(['*']);
                        } else {
                          setSelectedEvents((prev) => {
                            const cleaned = prev.filter((x) => x !== '*');
                            return cleaned.includes(ev) ? cleaned.filter((x) => x !== ev) : [...cleaned, ev];
                          });
                        }
                      }}
                      className="px-2.5 py-1 rounded-full border text-[11px] font-mono font-semibold cursor-pointer"
                      style={
                        active
                          ? { background: 'var(--accent-soft)', borderColor: 'var(--accent)', color: 'var(--accent)' }
                          : { borderColor: 'var(--border-hairline)', color: 'var(--text-secondary)' }
                      }
                    >
                      {ev === '*' ? t('webhooks.form.allEvents') : ev}
                    </button>
                  );
                })}
              </div>
            </div>

            <button
              type="submit"
              data-testid="webhook-create-btn"
              className="studio-btn-primary px-4 py-2 rounded-lg text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> {t('webhooks.form.submit')}
            </button>
          </form>
        </SectionCard>
      )}

      <SectionCard title={t('webhooks.list.title', { total: webhooks.length })} subtitle={t('webhooks.list.subtitle')}>
        {loading ? (
          <div className="py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>{t('webhooks.loading')}</div>
        ) : webhooks.length === 0 ? (
          <div className="py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            {t('webhooks.empty')}
          </div>
        ) : (
          <div className="space-y-3">
            {webhooks.map((hk) => {
              const expanded = expandedHookId === hk.id;
              const deliveries = deliveriesByHook[hk.id] || [];
              return (
                <div
                  key={hk.id}
                  className="rounded-xl border p-4 space-y-2.5 text-xs"
                  style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="font-bold text-sm" style={{ color: 'var(--text-primary)' }}>{hk.name}</span>
                        <StatusBadge tone={hk.enabled ? 'success' : 'neutral'} label={hk.enabled ? t('webhooks.status.enabled') : t('webhooks.status.disabled')} />
                        {hk.secret_preview && (
                          <span className="font-mono text-[10.5px]" style={{ color: 'var(--text-muted)' }}>
                            {hk.secret_preview}
                          </span>
                        )}
                      </div>
                      <div className="font-mono text-[11px] truncate" style={{ color: 'var(--text-secondary)' }}>{hk.url}</div>
                      <div className="flex flex-wrap gap-1">
                        {(hk.events || []).map((ev: string) => (
                          <span key={ev} className="px-1.5 py-0.5 rounded text-[10px] font-mono" style={{ background: 'var(--bg-surface-1)', color: 'var(--text-muted)' }}>
                            {ev}
                          </span>
                        ))}
                      </div>
                    </div>

                    {isAdmin && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <button
                          type="button"
                          onClick={async () => {
                            await api.patchAdminWebhook(hk.id, { enabled: !hk.enabled });
                            await loadWebhooks();
                          }}
                          className="px-2.5 py-1 rounded-lg border font-semibold cursor-pointer"
                          style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }}
                        >
                          {hk.enabled ? t('webhooks.actions.disable') : t('webhooks.actions.enable')}
                        </button>
                        <button
                          type="button"
                          data-testid={`webhook-test-${hk.id}`}
                          onClick={async () => {
                            const d = await api.testAdminWebhook(hk.id);
                            await loadWebhooks();
                            if (expandedHookId === hk.id) {
                              const fresh = await api.getAdminWebhookDeliveries(hk.id).catch(() => []);
                              setDeliveriesByHook((prev) => ({ ...prev, [hk.id]: fresh }));
                            }
                            onNotice(
                              d?.success
                                ? t('webhooks.notices.testSuccess', { code: d.status_code })
                                : t('webhooks.notices.testFailed', { reason: d?.error || d?.status_code || t('webhooks.notices.networkError') }),
                            );
                          }}
                          className="px-2.5 py-1 rounded-lg font-semibold flex items-center gap-1 cursor-pointer"
                          style={{ background: 'var(--accent-soft)', color: 'var(--accent)' }}
                        >
                          <Play className="w-3 h-3" /> {t('webhooks.actions.test')}
                        </button>
                        <button
                          type="button"
                          onClick={() => toggleDeliveries(hk.id)}
                          className="px-2.5 py-1 rounded-lg border font-semibold flex items-center gap-1 cursor-pointer"
                          style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }}
                        >
                          <History className="w-3 h-3" /> {t('webhooks.actions.history')}
                        </button>
                        <button
                          type="button"
                          onClick={async () => {
                            await api.deleteAdminWebhook(hk.id);
                            await loadWebhooks();
                            onNotice(t('webhooks.notices.deleted'));
                          }}
                          className="p-1.5 text-[#DC2626] hover:bg-red-500/10 rounded-lg cursor-pointer"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    )}
                  </div>

                  {expanded && (
                    <div className="pt-2 border-t space-y-1.5" style={{ borderColor: 'var(--border-hairline)' }}>
                      <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }}>
                        {t('webhooks.deliveries.title', { total: deliveries.length })}
                      </div>
                      {deliveries.length === 0 ? (
                        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{t('webhooks.deliveries.empty')}</div>
                      ) : (
                        deliveries.slice(0, 10).map((d) => (
                          <div
                            key={d.id}
                            className="px-2.5 py-1.5 rounded-lg border flex items-center justify-between gap-2 text-[11px]"
                            style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }}
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              <StatusBadge tone={d.success ? 'success' : 'danger'} label={d.status_code ? `HTTP ${d.status_code}` : t('webhooks.deliveries.error')} />
                              <span className="font-mono truncate">{d.event}</span>
                            </div>
                            <span className="tabular-nums shrink-0" style={{ color: 'var(--text-muted)' }}>
                              {formatDateShort(d.delivered_at)} {formatTimeShort(d.delivered_at)}
                            </span>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </SectionCard>
    </div>
  );
};
