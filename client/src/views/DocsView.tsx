import React, { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api';
import { DocsHubView } from './docs/DocsHubView';
import { DocEditorCanvas } from './docs/DocEditorCanvas';
import type { DocStarterTemplate } from './docs/docTemplates';
import type { BaseTable, CloudFile, Department, DocItem, FileRecord, NavTab, Organization, TaskItem, User } from '../types';

interface DocsViewProps {
  docs: DocItem[];
  cloudFiles: CloudFile[];
  baseTables?: BaseTable[];
  users?: User[];
  departments?: Department[];
  tasks?: TaskItem[];
  activeChannelId: string;
  organization?: Organization | null;
  getUser: (id: string | null | undefined) => User | null;
  hasPerm: (perm: string) => boolean;
  onPreviewFile?: (file: FileRecord) => void;
  onNavigateTab?: (tab: NavTab) => void;
  onQuickCreate?: (kind: 'mail' | 'sheet' | 'base' | 'doc' | 'task') => void;
  pendingDocTarget?: { docId: string; blockId?: string | null } | null;
  onConsumedDocTarget?: () => void;
}

export const DocsView: React.FC<DocsViewProps> = ({
  docs,
  cloudFiles,
  baseTables = [],
  users = [],
  departments = [],
  tasks = [],
  activeChannelId,
  organization,
  getUser,
  hasPerm,
  onPreviewFile,
  onNavigateTab = () => {},
  onQuickCreate = () => {},
  pendingDocTarget = null,
  onConsumedDocTarget,
}) => {
  const { t } = useTranslation('docsWorkflow');
  const [surface, setSurface] = useState<'hub' | 'editor'>('hub');
  const [activeDocId, setActiveDocId] = useState<string>(docs[0]?.id || '');
  const [focusBlockId, setFocusBlockId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ msg: string; tone: 'ok' | 'err' } | null>(null);

  const canWrite = hasPerm('notes:write');
  const activeDoc = docs.find((d) => d.id === activeDocId) || null;
  const parentDoc = activeDoc?.parent_id ? docs.find((d) => d.id === activeDoc.parent_id) || null : null;

  function flash(msg: string, tone: 'ok' | 'err' = 'ok') {
    setNotice({ msg, tone });
    window.setTimeout(() => setNotice(null), tone === 'err' ? 4000 : 2400);
  }

  useEffect(() => {
    if (!pendingDocTarget?.docId) return;
    setActiveDocId(pendingDocTarget.docId);
    setFocusBlockId(pendingDocTarget.blockId || null);
    setSurface('editor');
    onConsumedDocTarget?.();
  }, [pendingDocTarget?.docId, pendingDocTarget?.blockId]);

  function handleOpenDoc(id: string, blockId: string | null = null) {
    setActiveDocId(id);
    setFocusBlockId(blockId);
    setSurface('editor');
    if (canWrite) {
      api.patchDoc(id, { last_opened_at: new Date().toISOString() }).catch((err) => {
        flash(err?.message || t('docsView.errors.updateOpenTimeFailed'), 'err');
      });
    }
  }

  async function handleCreateBlankDoc(opts?: {
    doc_type?: 'wiki' | 'note';
    location_space?: 'drive' | 'wiki';
    parent_id?: string | null;
    title?: string;
  }) {
    if (!canWrite) return;
    try {
      const created: any = await api.createDoc({
        title: opts?.title ?? '',
        emoji: '📄',
        category: opts?.doc_type === 'wiki' ? 'SOP' : t('docsView.defaults.noteCategory'),
        doc_type: opts?.doc_type || 'note',
        location_space: opts?.location_space || 'drive',
        folder: opts?.doc_type === 'wiki' ? 'SOP' : t('docsView.defaults.generalFolder'),
        parent_id: opts?.parent_id || null,
        blocks: [{ id: `b-${Date.now().toString(36)}`, type: 'p', text: '' }],
      });
      setActiveDocId(created.id);
      setFocusBlockId(null);
      setSurface('editor');
    } catch (err: any) {
      flash(err?.message || t('docsView.errors.createDocFailed'), 'err');
    }
  }

  async function handleCreateFromTemplate(tpl: DocStarterTemplate) {
    if (!canWrite) return;
    try {
      const created: any = await api.createDoc({
        title: tpl.title,
        emoji: '📄',
        category: tpl.folder,
        doc_type: tpl.doc_type,
        location_space: tpl.location_space,
        folder: tpl.folder,
        blocks: tpl.blocks,
      });
      setActiveDocId(created.id);
      setFocusBlockId(null);
      setSurface('editor');
    } catch (err: any) {
      flash(err?.message || t('docsView.errors.createFromTemplateFailed'), 'err');
    }
  }

  async function handleImportDocx(file: File) {
    if (!canWrite) return;
    try {
      const created: any = await api.importDocxFile(file);
      setActiveDocId(created.id);
      setFocusBlockId(null);
      setSurface('editor');
      flash(t('docsView.flash.importedDocx', { title: created.title || file.name }));
    } catch (err: any) {
      flash(err?.message || t('docsView.errors.importDocxFailed'), 'err');
    }
  }

  async function handleCreateSubPage(parent: DocItem) {
    if (!canWrite) return;
    try {
      const created: any = await api.createDoc({
        title: t('docsView.defaults.subpageTitle', {
          parentTitle: parent.title || t('docsView.defaults.docFallback'),
        }),
        emoji: '📄',
        category: parent.category || 'SOP',
        doc_type: parent.doc_type || 'wiki',
        location_space: parent.location_space || 'drive',
        folder: parent.folder || 'SOP',
        parent_id: parent.id,
        blocks: [{ id: `sub-${Date.now().toString(36)}`, type: 'p', text: '' }],
      });
      setActiveDocId(created.id);
      setFocusBlockId(null);
      setSurface('editor');
    } catch (err: any) {
      flash(err?.message || t('docsView.errors.createSubpageFailed'), 'err');
    }
  }

  async function handleToggleStar(doc: DocItem) {
    if (!canWrite) return;
    try {
      await api.patchDoc(doc.id, { starred: !doc.starred });
    } catch (err: any) {
      flash(err?.message || t('docsView.errors.toggleStarFailed'), 'err');
    }
  }

  async function handleTogglePin(doc: DocItem) {
    if (!canWrite) return;
    try {
      await api.patchDoc(doc.id, { pinned: !doc.pinned });
    } catch (err: any) {
      flash(err?.message || t('docsView.errors.togglePinFailed'), 'err');
    }
  }

  async function handleDeleteDoc(doc: DocItem) {
    if (!canWrite) return;
    try {
      await api.deleteDoc(doc.id);
      if (activeDocId === doc.id) {
        setSurface('hub');
        setActiveDocId('');
      }
      flash(t('docsView.flash.deleted'));
    } catch (err: any) {
      flash(err?.message || t('docsView.errors.deleteFailed'), 'err');
    }
  }

  async function handleShareToChat(doc: DocItem) {
    try {
      const docTitle = doc.title || t('docsView.defaults.untitled');
      await api.sendMessage(activeChannelId, {
        content: t('docsView.chatShare.content', { title: docTitle }),
        card_type: 'doc',
        card_payload: {
          docId: doc.id,
          title: docTitle,
          emoji: doc.emoji,
          category: doc.category,
        },
      });
      flash(t('docsView.flash.sharedToChat'));
    } catch (err: any) {
      flash(err?.message || t('docsView.errors.shareToChatFailed'), 'err');
    }
  }

  return (
    <div className="h-full w-full relative overflow-hidden">
      {notice && (
        <div
          className={`fixed top-14 right-5 z-50 px-3 py-1.5 rounded-lg text-white text-xs font-semibold shadow-md ${
            notice.tone === 'err' ? 'bg-[#DC2626]' : 'bg-[#10B981]'
          }`}
        >
          {notice.msg}
        </div>
      )}

      {surface === 'editor' && activeDoc ? (
        <DocEditorCanvas
          doc={activeDoc}
          parentDoc={parentDoc}
          orgName={organization?.name || 'Eko Tech Agency'}
          cloudFiles={cloudFiles}
          baseTables={baseTables}
          users={users}
          departments={departments}
          tasks={tasks}
          allDocs={docs}
          activeChannelId={activeChannelId}
          canWrite={canWrite}
          focusBlockId={focusBlockId}
          onConsumedFocusBlock={() => setFocusBlockId(null)}
          getUser={getUser}
          onBackToHub={() => setSurface('hub')}
          onOpenDoc={(id) => handleOpenDoc(id)}
          onCreateSubPage={handleCreateSubPage}
          onDeleteDoc={handleDeleteDoc}
          onShareToChat={handleShareToChat}
          onPreviewFile={onPreviewFile}
        />
      ) : (
        <DocsHubView
          docs={docs}
          canWrite={canWrite}
          getUser={getUser}
          onOpenDoc={(id) => handleOpenDoc(id)}
          onCreateBlankDoc={handleCreateBlankDoc}
          onCreateFromTemplate={handleCreateFromTemplate}
          onImportDocx={handleImportDocx}
          onToggleStar={handleToggleStar}
          onTogglePin={handleTogglePin}
          onDeleteDoc={handleDeleteDoc}
          onNavigateTab={onNavigateTab}
          onQuickCreate={onQuickCreate}
        />
      )}
    </div>
  );
};
