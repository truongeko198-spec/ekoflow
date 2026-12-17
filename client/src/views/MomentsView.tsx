import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Edit3, EyeOff, Flame, ImagePlus, MessageCircle, Pin, Search, Send, Shield, Trash2, X } from 'lucide-react';
import { api, formatDateShort, formatTimeShort, uploadFilesWithProgress, withAuthUrl } from '../api';
import type { MomentPost, User } from '../types';

interface MomentsViewProps {
  currentUser: User | null;
  hasPerm: (perm: string) => boolean;
}

const CATEGORIES: { id: 'all' | 'announcement' | 'culture' | 'praise' | 'qa'; labelKey: string }[] = [
  { id: 'all', labelKey: 'moments.categories.all' },
  { id: 'announcement', labelKey: 'moments.categories.announcement' },
  { id: 'culture', labelKey: 'moments.categories.culture' },
  { id: 'praise', labelKey: 'moments.categories.praise' },
  { id: 'qa', labelKey: 'moments.categories.qa' },
];

const CAT_BADGE: Record<string, { labelKey: string; cls: string }> = {
  announcement: { labelKey: 'moments.badges.announcement', cls: 'bg-[#0052FF]/12 text-[#0052FF]' },
  culture: { labelKey: 'moments.badges.culture', cls: 'bg-emerald-500/12 text-[#0F9D76]' },
  praise: { labelKey: 'moments.badges.praise', cls: 'bg-amber-500/15 text-[#C97A16]' },
  qa: { labelKey: 'moments.badges.qa', cls: 'bg-[#0B1F5C]/10 text-[#0B1F5C]' },
};

const QUICK_EMOJIS = ['👍', '❤️', '🎉', '🔥'];

export const MomentsView: React.FC<MomentsViewProps> = ({ hasPerm }) => {
  const { t } = useTranslation('social');
  const [posts, setPosts] = useState<MomentPost[]>([]);
  const [category, setCategory] = useState<'all' | 'announcement' | 'culture' | 'praise' | 'qa'>('all');
  const [query, setQuery] = useState('');
  const [loading, setLoading] = useState(true);

  const [draft, setDraft] = useState('');
  const [draftCat, setDraftCat] = useState<'announcement' | 'culture' | 'praise' | 'qa'>('culture');
  const [draftImageUrl, setDraftImageUrl] = useState<string | null>(null);
  const [uploadingImage, setUploadingImage] = useState(false);
  const [isAnonymous, setIsAnonymous] = useState(false);
  const [posting, setPosting] = useState(false);

  const [editingPostId, setEditingPostId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState('');
  const [editSaving, setEditSaving] = useState(false);
  const imageInputRef = useRef<HTMLInputElement | null>(null);

  const [commentDrafts, setCommentDrafts] = useState<Record<string, string>>({});
  const [openComments, setOpenComments] = useState<Record<string, boolean>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const isAdmin = hasPerm('*');

  async function loadMoments() {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await api.getMoments({ category, q: query.trim() || undefined });
      setPosts(res.posts || []);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : t('moments.errors.loadFailed'));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadMoments();
  }, [category, query]);

  useEffect(() => {
    const onUpdated = () => {
      void loadMoments();
    };
    window.addEventListener('ekoflow:moments-updated', onUpdated);
    return () => window.removeEventListener('ekoflow:moments-updated', onUpdated);
  }, [category, query]);

  function flash(msg: string) {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 2400);
  }

  async function handlePublish(e: React.FormEvent) {
    e.preventDefault();
    if (!draft.trim()) return;
    setPosting(true);
    setErrorMsg(null);
    try {
      const created = await api.createMoment({
        category: draftCat,
        content: draft.trim(),
        is_anonymous: isAnonymous,
        image_url: draftImageUrl,
      });
      setPosts((prev) => [created, ...prev]);
      setDraft('');
      setDraftImageUrl(null);
      setIsAnonymous(false);
      flash(t('moments.notices.published'));
    } catch (err: any) {
      const msg = err?.message || t('moments.errors.publishFailed');
      setErrorMsg(msg);
      flash(msg);
    } finally {
      setPosting(false);
    }
  }

  async function handleImagePicked(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setUploadingImage(true);
    setErrorMsg(null);
    try {
      const { promise } = uploadFilesWithProgress([file], { compressed: true });
      const files = await promise;
      const uploaded = files?.[0];
      if (uploaded?.url) {
        setDraftImageUrl(uploaded.url);
      }
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : t('moments.errors.uploadImageFailed'));
    } finally {
      setUploadingImage(false);
    }
  }

  return (
    <div className="flex-1 overflow-y-auto p-4 sm:p-6" data-testid="moments-view" style={{ background: 'var(--bg-subtle)' }}>
      <div className="max-w-3xl mx-auto space-y-5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-extrabold flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
              <Flame className="w-5 h-5 text-[#0052FF]" /> {t('moments.header.title')}
            </h1>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {t('moments.header.subtitle')}
            </p>
          </div>
          {notice && (
            <span className="px-3 py-1 rounded-[6px] bg-emerald-500/12 text-[#0F9D76] font-semibold">
              {notice}
            </span>
          )}
        </div>

        {errorMsg && (
          <div className="px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-300 border border-rose-200 dark:border-rose-900">
            {errorMsg}
          </div>
        )}

        {/* Composer Card */}
        <form
          onSubmit={handlePublish}
          className="studio-card rounded-2xl p-4 space-y-3 border"
          style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
        >
          <textarea
            rows={3}
            data-testid="moment-composer-input"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            placeholder={t('moments.composer.placeholder')}
            className="studio-input w-full p-3 rounded-xl text-xs resize-none"
          />
          {draftImageUrl && (
            <div className="relative inline-block">
              <img
                src={withAuthUrl(draftImageUrl)}
                alt={t('moments.composer.imageAlt')}
                className="max-h-40 rounded-lg border object-cover"
                style={{ borderColor: 'var(--border-subtle)' }}
              />
              <button
                type="button"
                onClick={() => setDraftImageUrl(null)}
                className="absolute top-1 right-1 p-1 rounded-full bg-black/60 text-white cursor-pointer"
                title={t('moments.composer.removeImage')}
              >
                <X className="w-3 h-3" />
              </button>
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2 flex-wrap">
              <input
                ref={imageInputRef}
                type="file"
                accept="image/*"
                onChange={handleImagePicked}
                className="hidden"
              />
              <button
                type="button"
                disabled={uploadingImage}
                data-testid="moment-attach-image-btn"
                onClick={() => imageInputRef.current?.click()}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[6px] border cursor-pointer font-semibold hover:bg-[var(--bg-hover)] disabled:opacity-50"
                style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
              >
                <ImagePlus className="w-3.5 h-3.5" />
                <span>{uploadingImage ? t('moments.composer.uploadingImage') : t('moments.composer.attachImage')}</span>
              </button>
              <select
                value={draftCat}
                onChange={(e) => setDraftCat(e.target.value as any)}
                className="studio-input rounded-[6px] px-2.5 py-1.5 text-xs font-semibold"
              >
                <option value="culture">{t('moments.categories.culture')}</option>
                <option value="announcement">{t('moments.categories.announcement')}</option>
                <option value="praise">{t('moments.categories.praise')}</option>
                <option value="qa">{t('moments.categories.qa')}</option>
              </select>

              <label
                data-testid="moment-anon-toggle"
                className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-[6px] border cursor-pointer font-semibold ${
                  isAnonymous ? 'bg-[#0B1F5C] text-white border-[#0B1F5C]' : 'hover:bg-[var(--bg-hover)]'
                }`}
                style={!isAnonymous ? { borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' } : undefined}
              >
                <input
                  type="checkbox"
                  checked={isAnonymous}
                  onChange={(e) => setIsAnonymous(e.target.checked)}
                  className="hidden"
                />
                <EyeOff className="w-3.5 h-3.5" />
                <span>{isAnonymous ? t('moments.composer.anonymousOn') : t('moments.composer.anonymousOff')}</span>
              </label>
            </div>

            <button
              type="submit"
              data-testid="moment-publish-btn"
              disabled={posting || !draft.trim()}
              className="studio-btn-primary rounded-[6px] px-4 py-1.5 text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-50"
            >
              <Send className="w-3.5 h-3.5" /> {t('moments.composer.publish')}
            </button>
          </div>
        </form>

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            {CATEGORIES.map((c) => (
              <button
                key={c.id}
                type="button"
                onClick={() => setCategory(c.id)}
                className={`px-3 py-1.5 rounded-[6px] font-semibold cursor-pointer transition ${
                  category === c.id ? 'bg-[#0052FF] text-white' : 'bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)]'
                }`}
                style={category !== c.id ? { color: 'var(--text-secondary)' } : undefined}
              >
                {t(c.labelKey)}
              </button>
            ))}
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('moments.filter.searchPlaceholder')}
              className="studio-input pl-8 pr-3 py-1.5 rounded-[6px] text-xs w-44"
            />
          </div>
        </div>

        {/* Feed */}
        {loading && posts.length === 0 ? (
          <div className="p-8 text-center" style={{ color: 'var(--text-muted)' }}>
            {t('moments.feed.loading')}
          </div>
        ) : posts.length === 0 ? (
          <div className="studio-card rounded-2xl p-10 text-center" style={{ color: 'var(--text-muted)' }}>
            {t('moments.feed.empty')}
          </div>
        ) : (
          <div className="space-y-3.5">
            {posts.map((post) => {
              const catInfo = CAT_BADGE[post.category] || CAT_BADGE.culture;
              const expanded = Boolean(openComments[post.id]) || post.comments.length > 0;
              return (
                <article
                  key={post.id}
                  data-testid={`moment-post-${post.id}`}
                  className="studio-card rounded-2xl p-4 space-y-3 border"
                  style={{ background: 'var(--bg-elevated)', borderColor: post.is_pinned ? '#0052FF' : 'var(--border-subtle)' }}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5">
                      <div
                        className="w-9 h-9 rounded-full flex items-center justify-center text-white text-xs font-bold shrink-0"
                        style={{ background: post.author.avatar_color }}
                      >
                        {post.author.avatar_initials}
                      </div>
                      <div>
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-bold text-[13px]">{post.author.name}</span>
                          {post.is_anonymous && <Shield className="w-3 h-3 text-[var(--text-muted)]" />}
                          <span className={`px-2 py-0.5 rounded-[4px] text-[10px] font-bold ${catInfo.cls}`}>
                            {t(catInfo.labelKey)}
                          </span>
                          {post.is_pinned && (
                            <span className="px-2 py-0.5 rounded-[4px] bg-[#0052FF] text-white text-[10px] font-bold flex items-center gap-0.5">
                              <Pin className="w-2.5 h-2.5" /> {t('moments.post.pinned')}
                            </span>
                          )}
                        </div>
                        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {post.author.role || t('moments.post.defaultRole')} · {formatDateShort(post.created_at)} {formatTimeShort(post.created_at)}
                        </div>
                      </div>
                    </div>

                    <div className="flex items-center gap-1">
                      {(isAdmin || post.is_mine) && (
                        <>
                          <button
                            type="button"
                            data-testid={`moment-edit-${post.id}`}
                            onClick={() => {
                              setEditingPostId(post.id);
                              setEditDraft(post.content);
                            }}
                            title={t('moments.post.editTitle')}
                            className="p-1.5 rounded-[6px] hover:bg-[var(--bg-hover)] cursor-pointer text-[var(--text-muted)] hover:text-[#0052FF]"
                          >
                            <Edit3 className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                const r = await api.pinMoment(post.id);
                                setPosts((prev) =>
                                  prev.map((x) => (x.id === post.id ? { ...x, is_pinned: r.is_pinned } : x)),
                                );
                              } catch (err: unknown) {
                                flash(err instanceof Error ? err.message : t('moments.errors.pinFailed'));
                              }
                            }}
                            title={t('moments.post.pinTitle')}
                            className={`p-1.5 rounded-[6px] hover:bg-[var(--bg-hover)] cursor-pointer ${post.is_pinned ? 'text-[#0052FF]' : ''}`}
                          >
                            <Pin className="w-3.5 h-3.5" />
                          </button>
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                await api.deleteMoment(post.id);
                                setPosts((prev) => prev.filter((x) => x.id !== post.id));
                                flash(t('moments.notices.deleted'));
                              } catch (err: unknown) {
                                flash(err instanceof Error ? err.message : t('moments.errors.deleteFailed'));
                              }
                            }}
                            title={t('moments.post.deleteTitle')}
                            className="p-1.5 rounded-[6px] hover:bg-red-500/10 text-[var(--text-muted)] hover:text-[#DC2626] cursor-pointer"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </>
                      )}
                    </div>
                  </div>

                  {editingPostId === post.id ? (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        if (!editDraft.trim()) return;
                        setEditSaving(true);
                        try {
                          const updated = await api.updateMoment(post.id, { content: editDraft.trim() });
                          setPosts((prev) => prev.map((x) => (x.id === post.id ? updated : x)));
                          setEditingPostId(null);
                          flash(t('moments.notices.updated'));
                        } catch (err: unknown) {
                          flash(err instanceof Error ? err.message : t('moments.errors.updateFailed'));
                        } finally {
                          setEditSaving(false);
                        }
                      }}
                      className="space-y-2"
                    >
                      <textarea
                        rows={3}
                        value={editDraft}
                        onChange={(e) => setEditDraft(e.target.value)}
                        className="studio-input w-full p-2.5 rounded-lg text-xs"
                      />
                      <div className="flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => setEditingPostId(null)}
                          className="px-2.5 py-1 rounded border text-[11px] cursor-pointer"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        >
                          {t('moments.post.cancelEdit')}
                        </button>
                        <button
                          type="submit"
                          disabled={editSaving || !editDraft.trim()}
                          className="studio-btn-primary px-3 py-1 rounded text-[11px] cursor-pointer disabled:opacity-50"
                        >
                          {editSaving ? t('moments.post.savingEdit') : t('moments.post.saveEdit')}
                        </button>
                      </div>
                    </form>
                  ) : (
                    <p className="text-[13px] leading-relaxed whitespace-pre-wrap" style={{ color: 'var(--text-primary)' }}>
                      {post.content}
                    </p>
                  )}

                  {post.image_url && (
                    <img
                      src={withAuthUrl(post.image_url)}
                      alt={t('moments.post.imageAlt')}
                      className="max-h-80 w-full rounded-xl object-cover border"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    />
                  )}

                  {/* Reactions & Comment toggle */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      {QUICK_EMOJIS.map((em) => {
                        const count = Array.isArray(post.reactions?.[em]) ? post.reactions[em].length : 0;
                        return (
                          <button
                            key={em}
                            type="button"
                            onClick={async () => {
                              try {
                                const r = await api.reactMoment(post.id, em);
                                setPosts((prev) =>
                                  prev.map((x) => (x.id === post.id ? { ...x, reactions: r.reactions } : x)),
                                );
                              } catch (err: unknown) {
                                flash(err instanceof Error ? err.message : t('moments.errors.reactFailed'));
                              }
                            }}
                            className={`px-2 py-0.5 rounded-[6px] border text-[11px] flex items-center gap-1 cursor-pointer ${
                              count > 0 ? 'bg-[var(--accent-soft)] border-[#0052FF]/30 font-bold' : 'hover:bg-[var(--bg-hover)]'
                            }`}
                            style={count === 0 ? { borderColor: 'var(--border-subtle)' } : undefined}
                          >
                            <span>{em}</span>
                            {count > 0 && <span className="font-num">{count}</span>}
                          </button>
                        );
                      })}
                    </div>

                    <button
                      type="button"
                      onClick={() => setOpenComments((prev) => ({ ...prev, [post.id]: !prev[post.id] }))}
                      className="text-[11px] font-semibold flex items-center gap-1 hover:text-[#0052FF] cursor-pointer"
                      style={{ color: 'var(--text-muted)' }}
                    >
                      <MessageCircle className="w-3.5 h-3.5" /> {t('moments.post.commentsCount', { count: post.comments.length })}
                    </button>
                  </div>

                  {expanded && (
                    <div className="space-y-2 pt-1">
                      {post.comments.map((cm) => (
                        <div key={cm.id} className="rounded-xl px-3 py-2 flex items-start gap-2" style={{ background: 'var(--bg-subtle)' }}>
                          <div
                            className="w-6 h-6 rounded-full flex items-center justify-center text-white text-[10px] font-bold shrink-0 mt-0.5"
                            style={{ background: cm.author.avatar_color }}
                          >
                            {cm.author.avatar_initials}
                          </div>
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="font-bold text-[11.5px]">{cm.author.name}</span>
                              <span className="text-[10px]" style={{ color: 'var(--text-muted)' }}>
                                {formatTimeShort(cm.created_at)}
                              </span>
                            </div>
                            <div className="text-[12px]" style={{ color: 'var(--text-primary)' }}>{cm.content}</div>
                          </div>
                        </div>
                      ))}

                      <form
                        onSubmit={async (e) => {
                          e.preventDefault();
                          const txt = (commentDrafts[post.id] || '').trim();
                          if (!txt) return;
                          try {
                            const created = await api.commentMoment(post.id, { content: txt });
                            setPosts((prev) =>
                              prev.map((x) =>
                                x.id === post.id ? { ...x, comments: [...x.comments, created] } : x,
                              ),
                            );
                            setCommentDrafts((prev) => ({ ...prev, [post.id]: '' }));
                          } catch (err: unknown) {
                            flash(err instanceof Error ? err.message : t('moments.errors.commentFailed'));
                          }
                        }}
                        className="flex gap-1.5"
                      >
                        <input
                          value={commentDrafts[post.id] || ''}
                          onChange={(e) => setCommentDrafts((prev) => ({ ...prev, [post.id]: e.target.value }))}
                          placeholder={t('moments.post.commentPlaceholder')}
                          className="studio-input flex-1 px-3 py-1.5 rounded-[6px] text-xs"
                        />
                        <button type="submit" className="studio-btn-primary px-3 py-1.5 rounded-[6px] text-xs cursor-pointer">
                          {t('moments.post.sendComment')}
                        </button>
                      </form>
                    </div>
                  )}
                </article>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
};
