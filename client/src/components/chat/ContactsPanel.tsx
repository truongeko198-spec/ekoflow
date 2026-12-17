import React, { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Search, UserPlus, Check, X, MessageSquare, UserMinus, Ban, Undo2 } from 'lucide-react';
import { api } from '../../api';
import type { ContactCard, ContactsOverview } from '../../types';

interface ContactsPanelProps {
  onOpenDm: (userId: string) => void;
  busy?: boolean;
}

function Avatar({ card }: { card: Pick<ContactCard, 'avatar_color' | 'avatar_initials'> }) {
  return (
    <div
      className="w-8 h-8 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0"
      style={{ background: card.avatar_color || '#64748B' }}
    >
      {card.avatar_initials}
    </div>
  );
}

export const ContactsPanel: React.FC<ContactsPanelProps> = ({ onOpenDm, busy }) => {
  const { t } = useTranslation('chat');
  const [data, setData] = useState<ContactsOverview | null>(null);
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<ContactCard | null | undefined>(undefined);
  const [notice, setNotice] = useState('');
  const [working, setWorking] = useState(false);

  const load = useCallback(() => {
    api.getContacts().then(setData).catch((err: unknown) => console.error('Load contacts error:', err));
  }, []);

  useEffect(() => {
    load();
    const onChange = () => load();
    window.addEventListener('ekoflow:contacts-changed', onChange);
    return () => window.removeEventListener('ekoflow:contacts-changed', onChange);
  }, [load]);

  async function run(fn: () => Promise<unknown>, okNotice?: string) {
    setWorking(true);
    setNotice('');
    try {
      await fn();
      if (okNotice) setNotice(okNotice);
      load();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : t('contacts.errors.generic'));
    } finally {
      setWorking(false);
    }
  }

  async function handleSearch(e: React.FormEvent) {
    e.preventDefault();
    const q = query.trim();
    if (!q) return;
    setWorking(true);
    setNotice('');
    try {
      const res = await api.lookupContact(q);
      setResult(res.match);
      if (res.self) setNotice(t('contacts.search.self'));
    } catch (err) {
      setResult(undefined);
      setNotice(err instanceof Error ? err.message : t('contacts.errors.generic'));
    } finally {
      setWorking(false);
    }
  }

  async function sendRequest() {
    await run(async () => {
      const res = await api.sendContactRequest({ query: query.trim() });
      setResult((prev) => (prev ? { ...prev, relationship: res.status === 'accepted' ? 'contact' : 'pending_out' } : prev));
    }, t('contacts.search.sent'));
  }

  const disabled = working || busy;
  const settings = data?.settings;

  return (
    <div className="space-y-3 max-h-[60vh] overflow-y-auto pr-0.5" data-testid="contacts-panel">
      <form onSubmit={handleSearch} className="flex gap-1.5">
        <input
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          data-testid="contacts-search-input"
          placeholder={t('contacts.search.placeholder')}
          className="studio-input flex-1 rounded-lg px-3 py-2 text-xs"
        />
        <button type="submit" disabled={disabled || !query.trim()} className="studio-btn-primary rounded-lg px-3 text-xs cursor-pointer flex items-center gap-1">
          <Search className="w-3.5 h-3.5" /> {t('contacts.search.button')}
        </button>
      </form>
      <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{t('contacts.search.hint')}</p>

      {result === null && <div className="text-xs studio-card rounded-lg p-2.5">{t('contacts.search.noMatch')}</div>}
      {result && (
        <div className="studio-card rounded-lg p-2.5 flex items-center gap-2.5" data-testid="contacts-search-result">
          <Avatar card={result} />
          <div className="min-w-0 flex-1">
            <div className="text-xs font-bold truncate">{result.name} {result.vibe_emoji || ''}</div>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {result.same_org ? t('contacts.labels.colleague') : t('contacts.labels.outside')}
            </div>
          </div>
          {result.relationship === 'none' && (
            <button disabled={disabled} onClick={sendRequest} data-testid="contacts-send-request" className="studio-btn-primary rounded-lg px-2.5 py-1.5 text-[11px] cursor-pointer flex items-center gap-1">
              <UserPlus className="w-3.5 h-3.5" /> {t('contacts.actions.add')}
            </button>
          )}
          {result.relationship === 'pending_in' && (
            <button disabled={disabled} onClick={sendRequest} className="studio-btn-primary rounded-lg px-2.5 py-1.5 text-[11px] cursor-pointer flex items-center gap-1">
              <Check className="w-3.5 h-3.5" /> {t('contacts.actions.accept')}
            </button>
          )}
          {result.relationship === 'pending_out' && <span className="text-[11px] font-semibold">{t('contacts.labels.pending')}</span>}
          {result.relationship === 'contact' && (
            <button disabled={disabled} onClick={() => onOpenDm(result.id)} className="studio-card rounded-lg px-2.5 py-1.5 text-[11px] cursor-pointer flex items-center gap-1">
              <MessageSquare className="w-3.5 h-3.5" /> {t('contacts.actions.message')}
            </button>
          )}
          {result.relationship === 'blocked' && <span className="text-[11px] font-semibold">{t('contacts.labels.blocked')}</span>}
        </div>
      )}
      {notice && <div className="text-[11px] font-semibold" style={{ color: 'var(--text-muted)' }} data-testid="contacts-notice">{notice}</div>}

      {data && data.incoming.length > 0 && (
        <section>
          <div className="text-[11px] font-bold mb-1.5" style={{ color: 'var(--text-muted)' }}>{t('contacts.sections.incoming', { count: data.incoming.length })}</div>
          <div className="space-y-1.5">
            {data.incoming.map((r) => r.user && (
              <div key={r.id} className="studio-card rounded-lg p-2.5 flex items-center gap-2.5" data-testid={`contacts-incoming-${r.id}`}>
                <Avatar card={r.user} />
                <div className="min-w-0 flex-1">
                  <div className="text-xs font-bold truncate">{r.user.name}</div>
                  {r.message && <div className="text-[11px] truncate" style={{ color: 'var(--text-muted)' }}>{r.message}</div>}
                </div>
                <button disabled={disabled} onClick={() => run(() => api.acceptContactRequest(r.id), t('contacts.notices.accepted'))} aria-label={t('contacts.actions.accept')} className="studio-btn-primary rounded-lg p-1.5 cursor-pointer">
                  <Check className="w-3.5 h-3.5" />
                </button>
                <button disabled={disabled} onClick={() => run(() => api.declineContactRequest(r.id))} aria-label={t('contacts.actions.decline')} className="studio-card rounded-lg p-1.5 cursor-pointer">
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {data && data.outgoing.length > 0 && (
        <section>
          <div className="text-[11px] font-bold mb-1.5" style={{ color: 'var(--text-muted)' }}>{t('contacts.sections.outgoing', { count: data.outgoing.length })}</div>
          <div className="space-y-1.5">
            {data.outgoing.map((r) => r.user && (
              <div key={r.id} className="studio-card rounded-lg p-2 flex items-center gap-2.5">
                <Avatar card={r.user} />
                <div className="text-xs font-semibold flex-1 truncate">{r.user.name}</div>
                <button disabled={disabled} onClick={() => run(() => api.cancelContactRequest(r.id))} className="text-[11px] font-semibold cursor-pointer hover:underline">
                  {t('contacts.actions.cancel')}
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      <section>
        <div className="text-[11px] font-bold mb-1.5" style={{ color: 'var(--text-muted)' }}>{t('contacts.sections.contacts', { count: data?.contacts.length ?? 0 })}</div>
        {data && data.contacts.length === 0 && <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>{t('contacts.empty')}</div>}
        <div className="space-y-1.5">
          {data?.contacts.map((c) => (
            <div key={c.id} className="studio-card rounded-lg p-2 flex items-center gap-2.5" data-testid={`contacts-item-${c.id}`}>
              <Avatar card={c} />
              <div className="min-w-0 flex-1">
                <div className="text-xs font-bold truncate">{c.name} {c.vibe_emoji || ''}</div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  {c.same_org ? t('contacts.labels.colleague') : t('contacts.labels.outside')}
                </div>
              </div>
              <button disabled={disabled} onClick={() => onOpenDm(c.id)} aria-label={t('contacts.actions.message')} className="studio-btn-primary rounded-lg p-1.5 cursor-pointer">
                <MessageSquare className="w-3.5 h-3.5" />
              </button>
              <button
                disabled={disabled}
                onClick={() => window.confirm(t('contacts.confirm.remove', { name: c.name })) && run(() => api.removeContact(c.id))}
                aria-label={t('contacts.actions.remove')}
                className="studio-card rounded-lg p-1.5 cursor-pointer"
              >
                <UserMinus className="w-3.5 h-3.5" />
              </button>
              <button
                disabled={disabled}
                onClick={() => window.confirm(t('contacts.confirm.block', { name: c.name })) && run(() => api.blockContact(c.id))}
                aria-label={t('contacts.actions.block')}
                className="studio-card rounded-lg p-1.5 cursor-pointer"
              >
                <Ban className="w-3.5 h-3.5" />
              </button>
            </div>
          ))}
        </div>
      </section>

      {data && data.blocked.length > 0 && (
        <section>
          <div className="text-[11px] font-bold mb-1.5" style={{ color: 'var(--text-muted)' }}>{t('contacts.sections.blocked', { count: data.blocked.length })}</div>
          <div className="space-y-1.5">
            {data.blocked.map((b) => (
              <div key={b.id} className="studio-card rounded-lg p-2 flex items-center gap-2.5">
                <Avatar card={b} />
                <div className="text-xs font-semibold flex-1 truncate">{b.name}</div>
                <button disabled={disabled} onClick={() => run(() => api.unblockContact(b.id))} className="text-[11px] font-semibold cursor-pointer hover:underline flex items-center gap-1">
                  <Undo2 className="w-3 h-3" /> {t('contacts.actions.unblock')}
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {settings && (
        <section className="border-t pt-2.5 space-y-1.5" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="text-[11px] font-bold" style={{ color: 'var(--text-muted)' }}>{t('contacts.settings.title')}</div>
          <label className="flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              data-testid="contacts-discover-email"
              checked={settings.discover_by_email}
              disabled={disabled}
              onChange={(e) => run(() => api.updateContactSettings({ discover_by_email: e.target.checked }))}
            />
            {t('contacts.settings.byEmail')}
          </label>
          <label className="flex items-center gap-2 text-xs cursor-pointer">
            <input
              type="checkbox"
              data-testid="contacts-discover-phone"
              checked={settings.discover_by_phone}
              disabled={disabled}
              onChange={(e) => run(() => api.updateContactSettings({ discover_by_phone: e.target.checked }))}
            />
            {t('contacts.settings.byPhone')}
          </label>
          <p className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
            {settings.has_phone ? t('contacts.settings.phoneUnverified') : t('contacts.settings.noPhone')}
          </p>
        </section>
      )}
    </div>
  );
};
