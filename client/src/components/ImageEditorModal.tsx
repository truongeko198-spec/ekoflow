import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { X, RotateCw, Undo2, Save, PenTool, Square, ArrowUpRight, Type } from 'lucide-react';
import { uploadToCloudChunked, withAuthUrl } from '../api';
import type { CloudFile } from '../types';

interface ImageEditorModalProps {
  file: CloudFile | null;
  canEdit: boolean;
  onClose: () => void;
  onSaved: () => void;
}

type DrawTool = 'pen' | 'rect' | 'arrow' | 'text';
const PALETTE = ['#0052FF', '#DC2626', '#0E9F6E', '#F59E0B', '#FFFFFF'];

export const ImageEditorModal: React.FC<ImageEditorModalProps> = ({ file, canEdit, onClose, onSaved }) => {
  const { t } = useTranslation('drive');
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [tool, setTool] = useState<DrawTool>('pen');
  const [color, setColor] = useState('#DC2626');
  const [brightness, setBrightness] = useState(100);
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState<ImageData[]>([]);
  const [pendingTextPos, setPendingTextPos] = useState<{ x: number; y: number } | null>(null);
  const [textNoteDraft, setTextNoteDraft] = useState('');

  const drawingRef = useRef(false);
  const startPosRef = useRef<{ x: number; y: number }>({ x: 0, y: 0 });
  const snapshotRef = useRef<ImageData | null>(null);

  useEffect(() => {
    if (!file) return;
    setBrightness(100);
    setHistory([]);
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      canvas.width = img.naturalWidth || 720;
      canvas.height = img.naturalHeight || 400;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
    };
    img.src = withAuthUrl(`/api/cloud/files/${file.id}/content`);
  }, [file]);

  if (!file) return null;

  function pushHistory() {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    setHistory((h) => [...h.slice(-14), ctx.getImageData(0, 0, canvas.width, canvas.height)]);
  }

  function handleUndo() {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx || history.length === 0) return;
    const prev = history[history.length - 1];
    ctx.putImageData(prev, 0, 0);
    setHistory((h) => h.slice(0, -1));
  }

  function handleRotate90() {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    pushHistory();
    const off = document.createElement('canvas');
    off.width = canvas.width;
    off.height = canvas.height;
    off.getContext('2d')?.drawImage(canvas, 0, 0);
    canvas.width = off.height;
    canvas.height = off.width;
    ctx.save();
    ctx.translate(canvas.width / 2, canvas.height / 2);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(off, -off.width / 2, -off.height / 2);
    ctx.restore();
  }

  function getCoords(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current!;
    const rect = canvas.getBoundingClientRect();
    return {
      x: ((e.clientX - rect.left) / rect.width) * canvas.width,
      y: ((e.clientY - rect.top) / rect.height) * canvas.height,
    };
  }

  function onPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!canEdit) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const pos = getCoords(e);

    if (tool === 'text') {
      setPendingTextPos(pos);
      setTextNoteDraft('');
      return;
    }

    pushHistory();
    drawingRef.current = true;
    startPosRef.current = pos;
    snapshotRef.current = ctx.getImageData(0, 0, canvas.width, canvas.height);
    ctx.strokeStyle = color;
    ctx.lineWidth = 4;
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    if (tool === 'pen') {
      ctx.beginPath();
      ctx.moveTo(pos.x, pos.y);
    }
  }

  function onPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawingRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext('2d');
    if (!canvas || !ctx) return;
    const pos = getCoords(e);

    if (tool === 'pen') {
      ctx.lineTo(pos.x, pos.y);
      ctx.stroke();
      return;
    }

    if (snapshotRef.current) ctx.putImageData(snapshotRef.current, 0, 0);
    const sx = startPosRef.current.x;
    const sy = startPosRef.current.y;

    if (tool === 'rect') {
      ctx.strokeRect(sx, sy, pos.x - sx, pos.y - sy);
    } else if (tool === 'arrow') {
      const headlen = 16;
      const angle = Math.atan2(pos.y - sy, pos.x - sx);
      ctx.beginPath();
      ctx.moveTo(sx, sy);
      ctx.lineTo(pos.x, pos.y);
      ctx.lineTo(pos.x - headlen * Math.cos(angle - Math.PI / 6), pos.y - headlen * Math.sin(angle - Math.PI / 6));
      ctx.moveTo(pos.x, pos.y);
      ctx.lineTo(pos.x - headlen * Math.cos(angle + Math.PI / 6), pos.y - headlen * Math.sin(angle + Math.PI / 6));
      ctx.stroke();
    }
  }

  function onPointerUp() {
    drawingRef.current = false;
    snapshotRef.current = null;
  }

  async function handleSaveVersion() {
    const canvas = canvasRef.current;
    if (!canvas || !file) return;
    setSaving(true);
    try {
      const outCanvas = document.createElement('canvas');
      outCanvas.width = canvas.width;
      outCanvas.height = canvas.height;
      const octx = outCanvas.getContext('2d')!;
      octx.filter = `brightness(${brightness}%)`;
      octx.drawImage(canvas, 0, 0);

      const blob: Blob = await new Promise((resolve) =>
        outCanvas.toBlob((b) => resolve(b || new Blob()), 'image/png'),
      );
      const editedFile = new File([blob], file.name.replace(/\.svg$/i, '.png'), { type: 'image/png' });
      await uploadToCloudChunked(editedFile, {
        file_id: file.id,
        folder_id: file.folder_id,
        change_note: t('imageEditor.changeNote', { version: file.current_version_num + 1 }),
      });
      onSaved();
      onClose();
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-5 bg-[#0B101D]/75" onClick={onClose}>
      <div
        onClick={(e) => e.stopPropagation()}
        className="studio-popover w-full max-w-5xl h-[88vh] rounded-xl flex flex-col overflow-hidden"
      >
        {/* Toolbar */}
        <div className="px-4 py-3 border-b flex flex-wrap items-center justify-between gap-2" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center gap-2 min-w-0">
            <span className="text-sm font-bold truncate" style={{ color: 'var(--text-primary)' }}>
              {t('imageEditor.title', { name: file.name })}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            {([
              ['pen', t('imageEditor.tools.pen'), PenTool],
              ['rect', t('imageEditor.tools.rect'), Square],
              ['arrow', t('imageEditor.tools.arrow'), ArrowUpRight],
              ['text', t('imageEditor.tools.text'), Type],
            ] as const).map(([id, label, Icon]) => (
              <button
                key={id}
                onClick={() => setTool(id)}
                className={`flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer ${
                  tool === id ? 'bg-[#0052FF] text-white' : 'hover:bg-[var(--bg-hover)]'
                }`}
              >
                <Icon className="w-3.5 h-3.5" /> {label}
              </button>
            ))}

            <div className="h-5 w-px mx-1" style={{ background: 'var(--border-subtle)' }} />

            {PALETTE.map((c) => (
              <button
                key={c}
                onClick={() => setColor(c)}
                className={`w-5 h-5 rounded-full border cursor-pointer ${color === c ? 'ring-2 ring-[#0052FF] ring-offset-1' : ''}`}
                style={{ background: c, borderColor: 'var(--border-strong)' }}
              />
            ))}

            <div className="h-5 w-px mx-1" style={{ background: 'var(--border-subtle)' }} />

            <button
              onClick={handleRotate90}
              data-testid="image-rotate-btn"
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
            >
              <RotateCw className="w-3.5 h-3.5" /> {t('imageEditor.rotate90')}
            </button>
            <button
              onClick={handleUndo}
              disabled={history.length === 0}
              className="flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-semibold hover:bg-[var(--bg-hover)] disabled:opacity-40 cursor-pointer"
            >
              <Undo2 className="w-3.5 h-3.5" /> {t('imageEditor.undo')}
            </button>
            <button onClick={onClose} aria-label={t('imageEditor.close')} className="p-1.5 rounded-lg hover:bg-[var(--bg-hover)] cursor-pointer">
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Inline Text Annotation Bar (replaces browser prompt) */}
        {pendingTextPos && (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              const label = textNoteDraft.trim();
              const canvas = canvasRef.current;
              const ctx = canvas?.getContext('2d');
              if (label && canvas && ctx) {
                pushHistory();
                ctx.font = 'bold 22px "Be Vietnam Pro", Arial, sans-serif';
                ctx.fillStyle = color;
                ctx.fillText(label, pendingTextPos.x, pendingTextPos.y);
              }
              setPendingTextPos(null);
              setTextNoteDraft('');
            }}
            className="px-4 py-2 border-b flex items-center gap-2 text-xs bg-[var(--bg-surface-2)]"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            <span className="font-semibold text-[var(--accent)]">{t('imageEditor.textNoteLabel')}</span>
            <input
              type="text"
              autoFocus
              value={textNoteDraft}
              onChange={(e) => setTextNoteDraft(e.target.value)}
              placeholder={t('imageEditor.textNotePlaceholder')}
              className="studio-input flex-1 rounded-lg px-2.5 py-1 text-xs"
            />
            <button type="submit" className="studio-btn-primary px-3 py-1 rounded-lg font-semibold cursor-pointer">
              {t('imageEditor.applyText')}
            </button>
            <button
              type="button"
              onClick={() => {
                setPendingTextPos(null);
                setTextNoteDraft('');
              }}
              className="px-2.5 py-1 rounded-lg border font-semibold cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)' }}
            >
              {t('imageEditor.cancel')}
            </button>
          </form>
        )}

        {/* Canvas Stage */}
        <div className="flex-1 min-h-0 overflow-auto flex items-center justify-center p-4" style={{ background: 'var(--bg-subtle)' }}>
          <canvas
            ref={canvasRef}
            onPointerDown={onPointerDown}
            onPointerMove={onPointerMove}
            onPointerUp={onPointerUp}
            style={{ filter: `brightness(${brightness}%)` }}
            className="max-w-full max-h-full rounded-lg border shadow-sm cursor-crosshair bg-white"
          />
        </div>

        {/* Footer */}
        <div className="px-4 py-3 border-t flex flex-wrap items-center justify-between gap-3" style={{ borderColor: 'var(--border-subtle)' }}>
          <div className="flex items-center gap-3 text-xs">
            <span className="font-semibold" style={{ color: 'var(--text-secondary)' }}>
              {t('imageEditor.brightness')} (<span className="font-num">{brightness}%</span>)
            </span>
            <input
              type="range"
              min={60}
              max={140}
              value={brightness}
              onChange={(e) => setBrightness(Number(e.target.value))}
              className="w-32 accent-[#0052FF]"
            />
          </div>

          {canEdit && (
            <button
              onClick={handleSaveVersion}
              disabled={saving}
              data-testid="image-editor-save"
              className="studio-btn-primary rounded-lg px-4 py-2 text-xs flex items-center gap-1.5 cursor-pointer"
            >
              <Save className="w-3.5 h-3.5" />
              {saving ? t('imageEditor.saving') : t('imageEditor.saveNewVersion', { version: file.current_version_num + 1 })}
            </button>
          )}
        </div>
      </div>
    </div>
  );
};
