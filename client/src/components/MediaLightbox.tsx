import React, { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AnimatePresence, motion } from 'motion/react';
import { X, Download, ZoomIn, ZoomOut, FileText, ChevronLeft, ChevronRight } from 'lucide-react';
import * as pdfjsLib from 'pdfjs-dist';
import { formatBytes } from '../api';
import { EKO_EASE } from './ui';
import type { FileRecord } from '../types';

pdfjsLib.GlobalWorkerOptions.workerSrc = new URL(
  'pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).toString();

interface MediaLightboxProps {
  file: FileRecord | null;
  onClose: () => void;
}

const PdfCanvasViewer: React.FC<{ url: string; downloadUrl: string; fileName: string }> = ({
  url,
  downloadUrl,
  fileName,
}) => {
  const { t } = useTranslation('drive');
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [pageNum, setPageNum] = useState(1);
  const [numPages, setNumPages] = useState(0);
  const [scale, setScale] = useState(1.2);
  const [loading, setLoading] = useState(true);
  const [pdfError, setPdfError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let loadedDoc: pdfjsLib.PDFDocumentProxy | null = null;
    setLoading(true);
    setPdfError(null);
    setPageNum(1);
    setNumPages(0);

    const task = pdfjsLib.getDocument({ url });
    task.promise
      .then((doc) => {
        if (!active) {
          void doc.cleanup();
          return;
        }
        loadedDoc = doc;
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (!active) return;
        setPdfError(err instanceof Error ? err.message : t('lightbox.pdfLoadError'));
        setLoading(false);
      });

    return () => {
      active = false;
      if (loadedDoc) void loadedDoc.cleanup();
      else void task.destroy();
    };
  }, [url]);

  useEffect(() => {
    if (!pdfDoc || !canvasRef.current) return;
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;
    pdfDoc
      .getPage(pageNum)
      .then((page) => {
        if (cancelled || !canvasRef.current) return;
        const viewport = page.getViewport({ scale });
        const canvas = canvasRef.current;
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        renderTask = page.render({ canvasContext: ctx, viewport, canvas });
        return renderTask.promise;
      })
      .catch((err: unknown) => {
        if (!cancelled) setPdfError(err instanceof Error ? err.message : t('lightbox.pdfRenderError'));
      });

    return () => {
      cancelled = true;
      renderTask?.cancel();
    };
  }, [pdfDoc, pageNum, scale]);

  if (pdfError) {
    return (
      <div className="rounded-xl bg-[#172138] border border-white/15 p-8 text-center text-white max-w-md space-y-3">
        <FileText className="w-10 h-10 mx-auto text-[#80A8FF]" />
        <div className="font-bold text-sm">{fileName}</div>
        <div className="text-xs text-rose-300">{pdfError}</div>
        <a
          href={downloadUrl}
          download={fileName}
          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#0052FF] font-bold text-xs"
        >
          <Download className="w-4 h-4" /> {t('lightbox.downloadPdf')}
        </a>
      </div>
    );
  }

  return (
    <div className="flex flex-col items-center gap-3 w-full max-w-4xl max-h-[82vh]">
      <div className="flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#172138] border border-white/15 text-white text-xs">
        <button
          type="button"
          disabled={pageNum <= 1}
          onClick={() => setPageNum((p) => Math.max(1, p - 1))}
          className="p-1 rounded hover:bg-white/10 disabled:opacity-40 cursor-pointer"
          aria-label={t('lightbox.prevPage')}
        >
          <ChevronLeft className="w-4 h-4" />
        </button>
        <span className="tabular-nums font-semibold">
          {t('lightbox.pageOf', { page: pageNum, total: numPages || '…' })}
        </span>
        <button
          type="button"
          disabled={numPages === 0 || pageNum >= numPages}
          onClick={() => setPageNum((p) => Math.min(numPages, p + 1))}
          className="p-1 rounded hover:bg-white/10 disabled:opacity-40 cursor-pointer"
          aria-label={t('lightbox.nextPage')}
        >
          <ChevronRight className="w-4 h-4" />
        </button>
        <span className="text-white/30">|</span>
        <button
          type="button"
          onClick={() => setScale((s) => Math.max(0.6, Math.round((s - 0.2) * 10) / 10))}
          className="p-1 rounded hover:bg-white/10 cursor-pointer"
          aria-label={t('lightbox.zoomOutPdf')}
        >
          <ZoomOut className="w-4 h-4" />
        </button>
        <span className="tabular-nums w-11 text-center">{Math.round(scale * 100)}%</span>
        <button
          type="button"
          onClick={() => setScale((s) => Math.min(2.4, Math.round((s + 0.2) * 10) / 10))}
          className="p-1 rounded hover:bg-white/10 cursor-pointer"
          aria-label={t('lightbox.zoomInPdf')}
        >
          <ZoomIn className="w-4 h-4" />
        </button>
      </div>
      <div className="overflow-auto w-full flex justify-center rounded-lg bg-white/5 p-3">
        {loading ? (
          <div className="py-12 text-xs text-white/75">{t('lightbox.loadingPdf')}</div>
        ) : (
          <canvas ref={canvasRef} className="rounded shadow-xl bg-white max-w-full" />
        )}
      </div>
    </div>
  );
};

export const MediaLightbox: React.FC<MediaLightboxProps> = ({ file, onClose }) => {
  const { t } = useTranslation('drive');
  const [zoom, setZoom] = useState(1);
  const [textPreview, setTextPreview] = useState<string | null>(null);
  const [previewError, setPreviewError] = useState<string | null>(null);

  useEffect(() => {
    setZoom(1);
    setTextPreview(null);
    setPreviewError(null);
    if (!file) return;
    const onEsc = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onEsc);
    if (
      file.mime_type.startsWith('text/') ||
      file.original_name.endsWith('.csv') ||
      file.original_name.endsWith('.md') ||
      file.original_name.endsWith('.json')
    ) {
      fetch(file.url)
        .then((r) => {
          if (!r.ok) throw new Error(t('lightbox.readContentError'));
          return r.text();
        })
        .then((txt) => setTextPreview(txt.slice(0, 12000)))
        .catch((err: unknown) => {
          setPreviewError(err instanceof Error ? err.message : t('lightbox.previewLoadError'));
        });
    }
    return () => window.removeEventListener('keydown', onEsc);
  }, [file, onClose]);

  const isImage = Boolean(file && file.mime_type.startsWith('image/'));
  const isVideo = Boolean(file && file.mime_type.startsWith('video/'));
  const isAudio = Boolean(file && file.mime_type.startsWith('audio/'));
  const isPdf = Boolean(file && (file.mime_type === 'application/pdf' || file.original_name.toLowerCase().endsWith('.pdf')));
  const isOffice = Boolean(
    file &&
      (/\.(docx?|xlsx?|pptx?)$/i.test(file.original_name) ||
        /wordprocessingml|spreadsheetml|presentationml|msword|ms-excel|ms-powerpoint/i.test(file.mime_type)),
  );
  const dlSep = file && file.url.includes('?') ? '&' : '?';

  return (
    <AnimatePresence>
      {file && (
        <motion.div
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.15, ease: EKO_EASE }}
          className="fixed inset-0 z-50 bg-[#0B101D]/90 flex flex-col"
          onClick={onClose}
        >
      <div
        className="flex items-center justify-between px-5 py-3.5 text-white border-b border-white/10"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="min-w-0">
          <div className="text-sm font-bold truncate">{file.original_name}</div>
          <div className="text-xs text-white/65 font-num">
            {formatBytes(file.size_bytes)} · {file.mime_type}
          </div>
        </div>
        <div className="flex items-center gap-2">
          {isImage && (
            <>
              <button
                onClick={() => setZoom((z) => Math.max(0.5, z - 0.25))}
                aria-label={t('lightbox.zoomOut')}
                className="p-2 rounded-lg bg-white/10 hover:bg-white/20 cursor-pointer"
              >
                <ZoomOut className="w-4 h-4" />
              </button>
              <button
                onClick={() => setZoom((z) => Math.min(2.5, z + 0.25))}
                aria-label={t('lightbox.zoomIn')}
                className="p-2 rounded-lg bg-white/10 hover:bg-white/20 cursor-pointer"
              >
                <ZoomIn className="w-4 h-4" />
              </button>
            </>
          )}
          <a
            href={`${file.url}${dlSep}download=1`}
            download={file.original_name}
            className="flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-[#0052FF] hover:bg-[#0044D6] text-xs font-bold"
          >
            <Download className="w-3.5 h-3.5" /> {t('lightbox.download')}
          </a>
          <button
            onClick={onClose}
            aria-label={t('lightbox.closePreview')}
            className="p-2 rounded-lg bg-white/10 hover:bg-white/20 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      </div>

      <div className="flex-1 flex items-center justify-center p-6 overflow-auto" onClick={(e) => e.stopPropagation()}>
        {isImage ? (
          <img
            src={file.url}
            alt={file.original_name}
            style={{ transform: `scale(${zoom})`, transition: 'transform 0.15s ease' }}
            className="max-h-[80vh] max-w-[92vw] rounded-lg object-contain bg-white/5"
          />
        ) : isVideo ? (
          <video src={file.url} controls autoPlay className="max-h-[80vh] max-w-[92vw] rounded-lg" />
        ) : isAudio ? (
          <div className="rounded-xl p-8 w-full max-w-md text-center bg-[#172138] border border-white/15 text-white">
            <div className="text-sm font-bold mb-4">{file.original_name}</div>
            <audio src={file.url} controls className="w-full" />
          </div>
        ) : isPdf ? (
          <PdfCanvasViewer
            url={file.url}
            downloadUrl={`${file.url}${dlSep}download=1`}
            fileName={file.original_name}
          />
        ) : textPreview !== null ? (
          <div className="w-full max-w-3xl max-h-[80vh] overflow-auto rounded-lg bg-[#0F1626] border border-white/15 p-5 text-white">
            <pre className="text-xs font-mono whitespace-pre-wrap leading-relaxed">{textPreview}</pre>
          </div>
        ) : (
          <div className="rounded-xl bg-[#172138] border border-white/15 p-8 text-center text-white max-w-md">
            <FileText className="w-10 h-10 mx-auto mb-3 text-[#80A8FF]" />
            <div className="font-bold text-sm mb-1">{file.original_name}</div>
            <div className="text-xs text-white/70 mb-2">{t('lightbox.fileSize', { size: formatBytes(file.size_bytes) })}</div>
            {previewError ? (
              <div className="text-xs text-rose-300 mb-4">{previewError}</div>
            ) : isOffice ? (
              <div className="text-xs text-white/75 mb-4">
                {t('lightbox.officeUnsupported')}
              </div>
            ) : (
              <div className="text-xs text-white/75 mb-4">{t('lightbox.previewUnsupported')}</div>
            )}
            <a
              href={`${file.url}${dlSep}download=1`}
              download={file.original_name}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-[#0052FF] font-bold text-xs"
            >
              <Download className="w-4 h-4" /> {t('lightbox.downloadFile')}
            </a>
          </div>
        )}
      </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
