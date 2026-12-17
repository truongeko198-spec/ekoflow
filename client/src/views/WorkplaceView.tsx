import React, { useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Search, Star } from 'lucide-react';
import { api } from '../api';
import { EkoAppTileIcon } from '../components/icons/EkoAppIcons';
import type { NavTab, User } from '../types';

interface WorkplaceViewProps {
  currentUser: User | null;
  organizationName?: string;
  canOpenAdmin: boolean;
  pendingApprovalsCount?: number;
  unreadMailCount?: number;
  onNavigateTab: (tab: NavTab) => void;
  onOpenSkill: (key: string) => void;
  onOpenEkobot: () => void;
  onStartQuickCall: () => void;
}

type CategoryId =
  | 'all'
  | 'recent'
  | 'comms'
  | 'docs'
  | 'hr'
  | 'finance'
  | 'okr'
  | 'automation';

interface AppCatalogItem {
  key: string;
  name: string;
  subtitle: string;
  category: Exclude<CategoryId, 'all' | 'recent'>;
  badgeText?: string;
  action: 'tab' | 'skill' | 'bot' | 'call';
  target: string;
  adminOnly?: boolean;
}

const RECENT_STORAGE_KEY = 'ekoflow-workplace-recent';

export const WorkplaceView: React.FC<WorkplaceViewProps> = ({
  organizationName,
  canOpenAdmin,
  pendingApprovalsCount = 0,
  unreadMailCount = 0,
  onNavigateTab,
  onOpenSkill,
  onOpenEkobot,
  onStartQuickCall,
}) => {
  const { t } = useTranslation('home');
  const categories: { id: CategoryId; label: string }[] = useMemo(
    () => [
      { id: 'all', label: t('workplace.categories.all') },
      { id: 'recent', label: t('workplace.categories.recent') },
      { id: 'comms', label: t('workplace.categories.comms') },
      { id: 'docs', label: t('workplace.categories.docs') },
      { id: 'hr', label: t('workplace.categories.hr') },
      { id: 'finance', label: t('workplace.categories.finance') },
      { id: 'okr', label: t('workplace.categories.okr') },
      { id: 'automation', label: t('workplace.categories.automation') },
    ],
    [t],
  );
  const [favorites, setFavorites] = useState<string[]>([]);
  const [favoritesLoaded, setFavoritesLoaded] = useState(false);
  const [recentKeys, setRecentKeys] = useState<string[]>(() => {
    try {
      const raw = localStorage.getItem(RECENT_STORAGE_KEY);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  });
  const [category, setCategory] = useState<CategoryId>('all');
  const [query, setQuery] = useState('');
  const [editFavMode, setEditFavMode] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const loadFavorites = () => {
    setErrorMsg(null);
    api
      .getWorkplaceFavorites()
      .then((res) => {
        if (Array.isArray(res?.favorites)) {
          setFavorites(res.favorites);
        } else {
          setFavorites([]);
        }
        setFavoritesLoaded(true);
      })
      .catch((err: unknown) => {
        setErrorMsg(err instanceof Error ? err.message : t('workplace.errors.loadFavorites'));
        setFavoritesLoaded(true);
      });
  };

  useEffect(() => {
    loadFavorites();
  }, []);

  const catalog: AppCatalogItem[] = useMemo(
    () => [
      {
        key: 'approvals',
        name: t('workplace.apps.approvals.name'),
        subtitle: t('workplace.apps.approvals.subtitle'),
        category: 'finance',
        badgeText: pendingApprovalsCount > 0 ? t('workplace.badges.pending', { count: pendingApprovalsCount }) : undefined,
        action: 'tab',
        target: 'approvals',
      },
      {
        key: 'leave',
        name: t('workplace.apps.leave.name'),
        subtitle: t('workplace.apps.leave.subtitle'),
        category: 'hr',
        action: 'skill',
        target: 'approve',
      },
      {
        key: 'expense',
        name: t('workplace.apps.expense.name'),
        subtitle: t('workplace.apps.expense.subtitle'),
        category: 'finance',
        action: 'tab',
        target: 'approvals',
      },
      {
        key: 'attendance',
        name: t('workplace.apps.attendance.name'),
        subtitle: t('workplace.apps.attendance.subtitle'),
        category: 'hr',
        action: 'tab',
        target: 'attendance',
      },
      {
        key: 'tasks',
        name: t('workplace.apps.tasks.name'),
        subtitle: t('workplace.apps.tasks.subtitle'),
        category: 'okr',
        action: 'tab',
        target: 'tasks',
      },
      {
        key: 'goals',
        name: t('workplace.apps.goals.name'),
        subtitle: t('workplace.apps.goals.subtitle'),
        category: 'okr',
        action: 'tab',
        target: 'goals',
      },
      {
        key: 'ekobot',
        name: t('workplace.apps.ekobot.name'),
        subtitle: t('workplace.apps.ekobot.subtitle'),
        category: 'automation',
        badgeText: t('workplace.badges.assistant'),
        action: 'bot',
        target: 'dm-ekobot',
      },
      {
        key: 'meetings',
        name: t('workplace.apps.meetings.name'),
        subtitle: t('workplace.apps.meetings.subtitle'),
        category: 'comms',
        action: 'tab',
        target: 'meetings',
      },
      {
        key: 'quick-call',
        name: t('workplace.apps.quickCall.name'),
        subtitle: t('workplace.apps.quickCall.subtitle'),
        category: 'comms',
        action: 'call',
        target: 'instant',
      },
      {
        key: 'calendar',
        name: t('workplace.apps.calendar.name'),
        subtitle: t('workplace.apps.calendar.subtitle'),
        category: 'comms',
        action: 'tab',
        target: 'calendar',
      },
      {
        key: 'notes',
        name: t('workplace.apps.notes.name'),
        subtitle: t('workplace.apps.notes.subtitle'),
        category: 'docs',
        action: 'tab',
        target: 'notes',
      },
      {
        key: 'sheets',
        name: t('workplace.apps.sheets.name'),
        subtitle: t('workplace.apps.sheets.subtitle'),
        category: 'docs',
        action: 'tab',
        target: 'sheets',
      },
      {
        key: 'base',
        name: t('workplace.apps.base.name'),
        subtitle: t('workplace.apps.base.subtitle'),
        category: 'automation',
        action: 'tab',
        target: 'base',
      },
      {
        key: 'cloud',
        name: t('workplace.apps.cloud.name'),
        subtitle: t('workplace.apps.cloud.subtitle'),
        category: 'docs',
        action: 'tab',
        target: 'cloud',
      },
      {
        key: 'mail',
        name: t('workplace.apps.mail.name'),
        subtitle: t('workplace.apps.mail.subtitle'),
        category: 'comms',
        badgeText: unreadMailCount > 0 ? t('workplace.badges.newCount', { count: unreadMailCount }) : undefined,
        action: 'tab',
        target: 'mail',
      },
      {
        key: 'contacts',
        name: t('workplace.apps.contacts.name'),
        subtitle: t('workplace.apps.contacts.subtitle'),
        category: 'hr',
        action: 'tab',
        target: 'contacts',
      },
      {
        key: 'chat',
        name: t('workplace.apps.chat.name'),
        subtitle: t('workplace.apps.chat.subtitle'),
        category: 'comms',
        action: 'tab',
        target: 'chat',
      },
      {
        key: 'home',
        name: t('workplace.apps.home.name'),
        subtitle: t('workplace.apps.home.subtitle'),
        category: 'automation',
        action: 'tab',
        target: 'home',
      },
      {
        key: 'moments',
        name: t('workplace.apps.moments.name'),
        subtitle: t('workplace.apps.moments.subtitle'),
        category: 'comms',
        action: 'tab',
        target: 'moments',
      },
      {
        key: 'lingo',
        name: t('workplace.apps.lingo.name'),
        subtitle: t('workplace.apps.lingo.subtitle'),
        category: 'docs',
        action: 'tab',
        target: 'lingo',
      },
      ...(canOpenAdmin
        ? [
            {
              key: 'admin',
              name: t('workplace.apps.admin.name'),
              subtitle: t('workplace.apps.admin.subtitle'),
              category: 'automation' as const,
              action: 'tab' as const,
              target: 'admin',
              adminOnly: true,
            },
          ]
        : []),
    ],
    [canOpenAdmin, pendingApprovalsCount, unreadMailCount, t],
  );

  const launchApp = (app: AppCatalogItem) => {
    const nextRecent = [app.key, ...recentKeys.filter((k) => k !== app.key)].slice(0, 8);
    setRecentKeys(nextRecent);
    try {
      localStorage.setItem(RECENT_STORAGE_KEY, JSON.stringify(nextRecent));
    } catch {}

    if (app.action === 'tab') {
      onNavigateTab(app.target as NavTab);
    } else if (app.action === 'skill') {
      onOpenSkill(app.target);
    } else if (app.action === 'bot') {
      onOpenEkobot();
    } else if (app.action === 'call') {
      onStartQuickCall();
    }
  };

  const handleToggleFavorite = async (e: React.MouseEvent, appKey: string) => {
    e.stopPropagation();
    const prevFavs = favorites;
    setErrorMsg(null);
    setFavorites((prev) => (prev.includes(appKey) ? prev.filter((k) => k !== appKey) : [...prev, appKey]));
    try {
      const res = await api.toggleWorkplaceFavorite(appKey);
      if (Array.isArray(res.favorites)) setFavorites(res.favorites);
    } catch (err: unknown) {
      setFavorites(prevFavs);
      setErrorMsg(err instanceof Error ? err.message : t('workplace.errors.toggleFavorite'));
    }
  };

  const favoriteApps = useMemo(
    () => favorites.map((k) => catalog.find((a) => a.key === k)).filter(Boolean) as AppCatalogItem[],
    [favorites, catalog],
  );

  const filteredApps = useMemo(() => {
    const q = query.trim().toLowerCase();
    return catalog.filter((app) => {
      if (category === 'recent' && !recentKeys.includes(app.key)) return false;
      if (category !== 'all' && category !== 'recent' && app.category !== category) return false;
      if (q && !app.name.toLowerCase().includes(q) && !app.subtitle.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [catalog, category, query, recentKeys]);

  return (
    <div
      data-testid="workplace-view"
      className="h-full overflow-y-auto studio-canvas p-4 sm:p-6 space-y-6"
    >
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <EkoAppTileIcon name="workplace" size={38} />
          <div>
            <h1 className="text-lg sm:text-xl font-extrabold">
              {t('workplace.header.title', { org: organizationName || 'EkoTech' })}
            </h1>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {t('workplace.header.subtitle')}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-3 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
            <input
              data-testid="workplace-search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('workplace.searchPlaceholder')}
              className="studio-input rounded-xl pl-8 pr-3 py-1.5 text-xs w-48 sm:w-64"
            />
          </div>
          <button
            type="button"
            onClick={() => setEditFavMode((v) => !v)}
            className={`px-3 py-1.5 rounded-xl border text-xs font-semibold cursor-pointer transition ${
              editFavMode ? 'bg-[var(--accent)] text-white border-[var(--accent)]' : 'hover:bg-[var(--bg-hover)]'
            }`}
            style={!editFavMode ? { borderColor: 'var(--border-hairline)' } : undefined}
          >
            {editFavMode ? t('workplace.doneEditing') : t('workplace.customizeFavorites')}
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-300 border border-rose-200 dark:border-rose-900 text-xs flex items-center justify-between gap-2">
          <span>{errorMsg}</span>
          <button type="button" onClick={loadFavorites} className="font-bold underline cursor-pointer shrink-0">
            {t('workplace.retry')}
          </button>
        </div>
      )}

      {/* Pinned Favorites Shelf */}
      <section className="space-y-2.5" data-testid="workplace-favorites-section">
        <div className="flex items-center justify-between">
          <h2 className="text-xs font-extrabold uppercase tracking-wider flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
            <Star className="w-3.5 h-3.5 text-amber-500 fill-amber-500" /> {t('workplace.favoritesTitle', { count: favoritesLoaded ? favoriteApps.length : '…' })}
          </h2>
        </div>

        {favoriteApps.length === 0 ? (
          <div
            className="rounded-2xl border border-dashed p-4 text-xs text-center"
            style={{ borderColor: 'var(--border-hairline)', color: 'var(--text-muted)' }}
          >
            {t('workplace.favoritesEmpty')}
          </div>
        ) : (
          <div className="flex flex-wrap gap-2.5">
            {favoriteApps.map((app) => (
              <div
                key={app.key}
                onClick={() => launchApp(app)}
                className="group studio-card rounded-2xl px-3.5 py-2.5 flex items-center gap-2.5 cursor-pointer hover:border-[var(--accent)] transition min-w-[168px]"
              >
                <EkoAppTileIcon name={app.key} size={32} />
                <span className="text-xs font-bold truncate flex-1">{app.name}</span>
                {editFavMode && (
                  <button
                    type="button"
                    onClick={(e) => handleToggleFavorite(e, app.key)}
                    className="text-[10px] font-bold text-[#D13438] px-1.5 py-0.5 rounded hover:bg-red-500/10 cursor-pointer"
                  >
                    {t('workplace.unpin')}
                  </button>
                )}
              </div>
            ))}
          </div>
        )}
      </section>

      {/* Category Filter Strip */}
      <div className="flex items-center md:flex-wrap gap-1 overflow-x-auto md:overflow-visible no-scrollbar pb-1 border-b" style={{ borderColor: 'var(--border-subtle)' }}>
        {categories.map((cat) => {
          const active = category === cat.id;
          return (
            <button
              key={cat.id}
              type="button"
              data-testid={`workplace-cat-${cat.id}`}
              onClick={() => setCategory(cat.id)}
              className={`px-2.5 py-1.5 rounded-t-xl text-xs font-semibold shrink-0 border-b-2 cursor-pointer transition ${
                active
                  ? 'border-[var(--accent)] text-[var(--accent)] bg-[var(--accent-soft)]'
                  : 'border-transparent hover:bg-[var(--bg-hover)]'
              }`}
              style={!active ? { color: 'var(--text-muted)' } : undefined}
            >
              {cat.label}
            </button>
          );
        })}
      </div>

      {/* All Applications Grid */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5">
        {filteredApps.map((app) => {
          const isFav = favorites.includes(app.key);
          return (
            <div
              key={app.key}
              data-testid={`workplace-app-${app.key}`}
              onClick={() => launchApp(app)}
              className="group studio-card rounded-2xl p-4 flex items-start gap-3 cursor-pointer hover:border-[var(--accent)] transition relative"
            >
              <EkoAppTileIcon name={app.key} size={38} />
              <div className="min-w-0 flex-1 space-y-1">
                <div className="flex items-center gap-1.5 pr-6">
                  <span className="text-xs font-extrabold truncate">{app.name}</span>
                  {app.badgeText && (
                    <span className="px-1.5 py-0.5 rounded bg-[var(--accent-soft)] text-[var(--accent)] text-[9.5px] font-bold shrink-0">
                      {app.badgeText}
                    </span>
                  )}
                </div>
                <p className="text-[11px] line-clamp-2 leading-relaxed" style={{ color: 'var(--text-muted)' }}>
                  {app.subtitle}
                </p>
              </div>
              <button
                type="button"
                data-testid={`workplace-star-${app.key}`}
                onClick={(e) => handleToggleFavorite(e, app.key)}
                title={isFav ? t('workplace.removeFromFavorites') : t('workplace.pinToFavorites')}
                className={`absolute top-3 right-3 p-1 rounded-lg cursor-pointer transition ${
                  isFav
                    ? 'text-amber-500 opacity-100'
                    : 'text-[var(--text-muted)] opacity-50 group-hover:opacity-100 hover:bg-[var(--bg-hover)]'
                }`}
              >
                <Star className={`w-3.5 h-3.5 ${isFav ? 'fill-amber-500' : ''}`} />
              </button>
            </div>
          );
        })}
        {filteredApps.length === 0 && (
          <div className="col-span-full py-10 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            {t('workplace.emptySearch')}
          </div>
        )}
      </section>
    </div>
  );
};
