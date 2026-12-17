import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BookOpen, Edit3, Plus, Search, Trash2, X } from 'lucide-react';
import { api } from '../api';
import type { LingoTerm } from '../types';

export const LingoView: React.FC = () => {
  const { t } = useTranslation('social');
  const [terms, setTerms] = useState<LingoTerm[]>([]);
  const [query, setQuery] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('all');
  const [loading, setLoading] = useState(true);

  const [addOpen, setAddOpen] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [termInput, setTermInput] = useState('');
  const [aliasesInput, setAliasesInput] = useState('');
  const [categoryInput, setCategoryInput] = useState(() => t('lingo.form.defaultCategory'));
  const [defInput, setDefInput] = useState('');
  const [notice, setNotice] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  async function loadTerms() {
    setLoading(true);
    setErrorMsg(null);
    try {
      const res = await api.getLingoTerms(query.trim() || undefined);
      setTerms(res.terms || []);
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : t('lingo.errors.loadFailed'));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadTerms();
  }, [query]);

  useEffect(() => {
    const onUpdated = () => {
      void loadTerms();
    };
    window.addEventListener('ekoflow:lingo-updated', onUpdated);
    return () => window.removeEventListener('ekoflow:lingo-updated', onUpdated);
  }, [query]);

  function flash(msg: string) {
    setNotice(msg);
    window.setTimeout(() => setNotice(null), 2400);
  }

  const categories = ['all', ...Array.from(new Set(terms.map((t) => t.category).filter(Boolean)))];
  const filtered = selectedCategory === 'all' ? terms : terms.filter((t) => t.category === selectedCategory);

  async function handleCreateOrUpdate(e: React.FormEvent) {
    e.preventDefault();
    if (!termInput.trim() || !defInput.trim()) return;
    setErrorMsg(null);
    try {
      if (editingId) {
        const updated = await api.updateLingoTerm(editingId, {
          term: termInput.trim(),
          aliases: aliasesInput,
          category: categoryInput.trim() || t('lingo.form.defaultCategory'),
          definition: defInput.trim(),
        });
        setTerms((prev) =>
          prev.map((x) => (x.id === editingId ? updated : x)).sort((a, b) => a.term.localeCompare(b.term)),
        );
        setEditingId(null);
        flash(t('lingo.notices.updated', { term: updated.term }));
      } else {
        const created = await api.createLingoTerm({
          term: termInput.trim(),
          aliases: aliasesInput,
          category: categoryInput.trim() || t('lingo.form.defaultCategory'),
          definition: defInput.trim(),
        });
        setTerms((prev) => [...prev, created].sort((a, b) => a.term.localeCompare(b.term)));
        flash(t('lingo.notices.created', { term: created.term }));
      }
      setTermInput('');
      setAliasesInput('');
      setCategoryInput(t('lingo.form.defaultCategory'));
      setDefInput('');
      setAddOpen(false);
    } catch (err: any) {
      setErrorMsg(err?.message || t('lingo.errors.saveFailed'));
    }
  }

  return (
    <div className="flex-1 overflow-y-auto p-4 sm:p-6" data-testid="lingo-view" style={{ background: 'var(--bg-subtle)' }}>
      <div className="max-w-5xl mx-auto space-y-5 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h1 className="text-lg font-extrabold flex items-center gap-2" style={{ color: 'var(--text-primary)' }}>
              <BookOpen className="w-5 h-5 text-[#0052FF]" /> {t('lingo.header.title')}
            </h1>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              {t('lingo.header.subtitle')}
            </p>
          </div>

          <div className="flex items-center gap-2">
            {notice && (
              <span className="px-2.5 py-1 rounded-[6px] bg-emerald-500/12 text-[#0F9D76] font-semibold">
                {notice}
              </span>
            )}
            <button
              type="button"
              data-testid="lingo-add-btn"
              onClick={() => {
                setEditingId(null);
                setTermInput('');
                setAliasesInput('');
                setCategoryInput(t('lingo.form.defaultCategory'));
                setDefInput('');
                setAddOpen((v) => !v);
              }}
              className="studio-btn-primary rounded-[6px] px-3.5 py-2 text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" /> {t('lingo.actions.addTerm')}
            </button>
          </div>
        </div>

        {errorMsg && (
          <div className="px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-300 border border-rose-200 dark:border-rose-900">
            {errorMsg}
          </div>
        )}

        {addOpen && (
          <form
            onSubmit={handleCreateOrUpdate}
            data-testid="lingo-add-form"
            className="studio-card rounded-2xl p-4 space-y-3 border"
            style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
          >
            <div className="flex items-center justify-between">
              <div className="font-bold text-sm">{editingId ? t('lingo.form.editTitle') : t('lingo.form.createTitle')}</div>
              <button
                type="button"
                onClick={() => {
                  setAddOpen(false);
                  setEditingId(null);
                }}
                className="p-1 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <input
                required
                data-testid="lingo-term-input"
                value={termInput}
                onChange={(e) => setTermInput(e.target.value)}
                placeholder={t('lingo.form.termPlaceholder')}
                className="studio-input rounded-[6px] px-3 py-1.5 text-xs"
              />
              <input
                value={aliasesInput}
                onChange={(e) => setAliasesInput(e.target.value)}
                placeholder={t('lingo.form.aliasesPlaceholder')}
                className="studio-input rounded-[6px] px-3 py-1.5 text-xs"
              />
              <input
                value={categoryInput}
                onChange={(e) => setCategoryInput(e.target.value)}
                placeholder={t('lingo.form.categoryPlaceholder')}
                className="studio-input rounded-[6px] px-3 py-1.5 text-xs"
              />
            </div>
            <textarea
              required
              rows={2}
              data-testid="lingo-def-input"
              value={defInput}
              onChange={(e) => setDefInput(e.target.value)}
              placeholder={t('lingo.form.definitionPlaceholder')}
              className="studio-input w-full p-2.5 rounded-[6px] text-xs resize-none"
            />
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setAddOpen(false)} className="px-3 py-1.5 rounded-[6px] border cursor-pointer" style={{ borderColor: 'var(--border-subtle)' }}>
                {t('lingo.form.cancel')}
              </button>
              <button type="submit" data-testid="lingo-save-btn" className="studio-btn-primary px-4 py-1.5 rounded-[6px] cursor-pointer">
                {t('lingo.form.save')}
              </button>
            </div>
          </form>
        )}

        {/* Filter & Search */}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 flex-wrap">
            {categories.map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setSelectedCategory(cat)}
                className={`px-3 py-1.5 rounded-[6px] font-semibold cursor-pointer ${
                  selectedCategory === cat ? 'bg-[#0052FF] text-white' : 'bg-[var(--bg-elevated)] hover:bg-[var(--bg-hover)]'
                }`}
                style={selectedCategory !== cat ? { color: 'var(--text-secondary)' } : undefined}
              >
                {cat === 'all' ? t('lingo.filter.all') : cat}
              </button>
            ))}
          </div>

          <div className="relative">
            <Search className="w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2" style={{ color: 'var(--text-muted)' }} />
            <input
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t('lingo.filter.searchPlaceholder')}
              className="studio-input pl-8 pr-3 py-1.5 rounded-[6px] text-xs w-52"
            />
          </div>
        </div>

        {/* Terms Grid */}
        {loading && filtered.length === 0 ? (
          <div className="p-8 text-center" style={{ color: 'var(--text-muted)' }}>
            {t('lingo.loading')}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {filtered.map((item) => (
              <div
                key={item.id}
                data-testid={`lingo-card-${item.term}`}
                className="studio-card rounded-2xl p-4 space-y-2 border flex flex-col justify-between"
                style={{ background: 'var(--bg-elevated)', borderColor: 'var(--border-subtle)' }}
              >
                <div className="space-y-1.5">
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-extrabold text-[#0052FF]">{item.term}</span>
                      <span className="px-2 py-0.5 rounded-[4px] bg-[var(--bg-subtle)] text-[10px] font-semibold" style={{ color: 'var(--text-secondary)' }}>
                        {item.category}
                      </span>
                    </div>
                    <div className="flex items-center gap-1 shrink-0">
                      <button
                        type="button"
                        data-testid={`lingo-edit-${item.term}`}
                        onClick={() => {
                          setEditingId(item.id);
                          setTermInput(item.term);
                          setAliasesInput((item.aliases || []).join(', '));
                          setCategoryInput(item.category || t('lingo.form.defaultCategory'));
                          setDefInput(item.definition);
                          setAddOpen(true);
                        }}
                        className="p-1 text-[var(--text-muted)] hover:text-[#0052FF] cursor-pointer"
                        title={t('lingo.actions.editTerm')}
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          setErrorMsg(null);
                          try {
                            await api.deleteLingoTerm(item.id);
                            setTerms((prev) => prev.filter((x) => x.id !== item.id));
                            flash(t('lingo.notices.deleted', { term: item.term }));
                          } catch (err: unknown) {
                            setErrorMsg(err instanceof Error ? err.message : t('lingo.errors.deleteFailed'));
                          }
                        }}
                        className="p-1 text-[var(--text-muted)] hover:text-[#DC2626] cursor-pointer"
                        title={t('lingo.actions.deleteTerm')}
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                  {item.aliases?.length > 0 && (
                    <div className="text-[11px] font-medium" style={{ color: 'var(--text-muted)' }}>
                      {item.aliases.join(' · ')}
                    </div>
                  )}
                  <p className="text-[12px] leading-relaxed" style={{ color: 'var(--text-primary)' }}>
                    {item.definition}
                  </p>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
