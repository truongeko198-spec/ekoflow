import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X, Save, Eye, Edit3, Check } from 'lucide-react';
import { api, withAuthUrl } from '../api';
import type { CloudFile } from '../types';

interface FileEditorModalProps {
  file: CloudFile | null;
  canEdit: boolean;
  onClose: () => void;
  onSaved: () => void;
}

export const FileEditorModal: React.FC<FileEditorModalProps> = ({ file, canEdit, onClose, onSaved }) => {
  const { t } = useTranslation('drive');
  const [content, setContent] = useState('');
  const [note, setNote] = useState(() => t('fileEditor.defaultNote'));
  const [mode, setMode] = useState<'edit' | 'preview'>('edit');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!file) return;
    setLoading(true);
    setError(null);
    setNote(t('fileEditor.versionNote', { version: file.current_version_num + 1 }));
    fetch(withAuthUrl(`/api/cloud/files/${file.id}/content`))
      .then((r) => r.text())
      .then((txt) => setContent(txt))
      .catch((e) => setError(e.message || t('fileEditor.loadError')))
      .finally(() => setLoading(false));
  }, [file]);

  if (!file) return null;

  const isCsv = file.name.toLowerCase().endsWith('.csv');
  const isJson = file.name.toLowerCase().endsWith('.json');

  async function handleSave() {
    if (!file || !canEdit) return;
    if (isJson) {
      try {
        JSON.parse(content);
      } catch (e: any) {
        setError(t('fileEditor.invalidJson', { message: e.message }));
        return;
      }
    }
    setSaving(true);
    setError(null);
    try {
      await api.saveCloudTextFile(file.id, { content, change_note: note.trim() || t('fileEditor.fallbackNote') });
      onSaved();
      onClose();
    } catch (e: any) {
      setError(e.message || t('fileEditor.saveError'));
    } finally {
      setSaving(false);
    }
  }

  const csvRows = isCsv
    ? content
        .replace(/^\uFEFF/, '')
        .split(/\r?\n/)
        .filter(Boolean)
        .map((line) => line.split(','))
    : [];

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 bg-[#0B101D]/60" onClick={onClose}>
      <div
        onClick={(e) => e.stopPropagation()}
        className="studio-popover w-full max-w-4xl h-[84vh] rounded-xl flex flex-col overflow-hidden"
      >
        {/* Header */}
        <div className="px-4 py-3 border-b flex flex-wrap items-center justify-between gap-2" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <span className="text-sm font-bold truncate" style={{ color: 'var(--text-primary)' }}>
                {file.name}
              </span>
              <span className="text-[11px] font-num font-bold px-2 py-0.5 rounded bg-[var(--accent-soft)] text-[#0052FF]">
                {t('fileEditor.editingVersion', { version: file.current_version_num })}
              </span>
            </div>
            <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
              {t('fileEditor.autoVersionHint', { version: file.current_version_num + 1 })}
            </div>
          </div>

          <div className="flex items-center gap-2">
            <div className="flex items-center p-0.5 rounded-lg border" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
              <button
                onClick={() => setMode('edit')}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                  mode === 'edit' ? 'bg-[#0052FF] text-white' : ''
                }`}
              >
                <Edit3 className="w-3.5 h-3.5" /> {t('fileEditor.modeEdit')}
              </button>
              <button
                onClick={() => setMode('preview')}
                className={`flex items-center gap-1 px-2.5 py-1 rounded-md text-xs font-semibold cursor-pointer ${
                  mode === 'preview' ? 'bg-[#0052FF] text-white' : ''
                }`}
              >
                <Eye className="w-3.5 h-3.5" /> {t('fileEditor.modePreview')}
              </button>
            </div>
            <button onClick={onClose} aria-label={t('fileEditor.close')} className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-hidden flex flex-col">
          {loading ? (
            <div className="p-6 text-xs" style={{ color: 'var(--text-muted)' }}>
              {t('fileEditor.loading')}
            </div>
          ) : mode === 'edit' ? (
            <textarea
              value={content}
              onChange={(e) => setContent(e.target.value)}
              readOnly={!canEdit}
              data-testid="file-editor-textarea"
              className="flex-1 w-full p-4 bg-transparent outline-none font-mono text-xs sm:text-[13px] leading-relaxed resize-none"
              style={{ color: 'var(--text-primary)' }}
            />
          ) : isCsv ? (
            <div className="flex-1 overflow-auto p-4">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                    {(csvRows[0] || []).map((h, i) => (
                      <th key={i} className="py-2 px-3 font-bold" style={{ color: 'var(--text-primary)' }}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {csvRows.slice(1).map((r, ri) => (
                    <tr key={ri} className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                      {r.map((cell, ci) => (
                        <td key={ci} className="py-2 px-3 font-num" style={{ color: 'var(--text-secondary)' }}>
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <pre className="flex-1 overflow-auto p-5 text-xs sm:text-sm whitespace-pre-wrap leading-relaxed" style={{ color: 'var(--text-primary)' }}>
              {content}
            </pre>
          )}
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t flex flex-wrap items-center justify-between gap-2" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}>
          <div className="flex items-center gap-2 flex-1 min-w-[200px]">
            <input
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder={t('fileEditor.notePlaceholder')}
              data-testid="file-editor-note"
              className="studio-input rounded-lg px-3 py-1.5 text-xs flex-1 max-w-md"
            />
            {error && <span className="text-xs font-semibold text-[#DC2626]">{error}</span>}
          </div>
          {canEdit ? (
            <button
              onClick={handleSave}
              disabled={saving}
              data-testid="file-editor-save"
              className="studio-btn-primary rounded-lg px-4 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              {saving ? <Check className="w-3.5 h-3.5" /> : <Save className="w-3.5 h-3.5" />}
              {saving ? t('fileEditor.saving') : t('fileEditor.saveVersion', { version: file.current_version_num + 1 })}
            </button>
          ) : (
            <span className="text-xs font-semibold text-[#D97706]">{t('fileEditor.viewOnly')}</span>
          )}
        </div>
      </div>
    </div>
  );
};
