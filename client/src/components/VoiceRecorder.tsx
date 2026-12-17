import React, { useEffect, useRef, useState } from 'react';
import { Mic, RotateCcw, Square } from 'lucide-react';
import { useTranslation } from 'react-i18next';

interface VoiceRecorderProps {
  onRecorded: (file: File) => void;
}

export const VoiceRecorder: React.FC<VoiceRecorderProps> = ({ onRecorded }) => {
  const { t } = useTranslation('modalsB');
  const [recording, setRecording] = useState(false);
  const [sec, setSec] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch {}
        });
      }
    };
  }, []);

  async function start() {
    setErrorMsg(null);
    setSec(0);
    chunksRef.current = [];
    try {
      if (window.ekoflowDesktop?.requestMediaPermission) {
        await window.ekoflowDesktop.requestMediaPermission('microphone').catch(() => { /* Fallback qua getUserMedia chuẩn */ });
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        setErrorMsg(t('voiceRecorder.errors.unsupported'));
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true },
      });
      streamRef.current = stream;
      const rec = new MediaRecorder(stream);
      mediaRecRef.current = rec;
      rec.ondataavailable = (e) => {
        if (e.data.size > 0) chunksRef.current.push(e.data);
      };
      rec.onstop = () => {
        stream.getTracks().forEach((t) => {
          try {
            t.stop();
          } catch {}
        });
        streamRef.current = null;
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' });
        if (blob.size > 0) {
          const file = new File([blob], `voice-note-${Date.now()}.webm`, { type: blob.type });
          onRecorded(file);
        }
      };
      rec.start();
      setRecording(true);
      timerRef.current = window.setInterval(() => setSec((s) => s + 1), 1000);
    } catch (err: any) {
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
        setErrorMsg(t('voiceRecorder.errors.permissionDenied'));
      } else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
        setErrorMsg(t('voiceRecorder.errors.notFound'));
      } else if (name === 'NotReadableError') {
        setErrorMsg(t('voiceRecorder.errors.inUse'));
      } else {
        setErrorMsg(t('voiceRecorder.errors.generic'));
      }
    }
  }

  function stop() {
    if (timerRef.current) clearInterval(timerRef.current);
    setRecording(false);
    if (mediaRecRef.current && mediaRecRef.current.state !== 'inactive') {
      mediaRecRef.current.stop();
    }
  }

  if (recording) {
    return (
      <button
        type="button"
        onClick={stop}
        className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#DC2626] text-white text-xs font-bold cursor-pointer animate-pulse"
        title={t('voiceRecorder.stopTitle')}
      >
        <Square className="w-3 h-3 fill-current" />
        <span className="font-num">0:{String(sec).padStart(2, '0')}</span>
      </button>
    );
  }

  return (
    <div className="relative inline-flex items-center">
      <button
        type="button"
        onClick={start}
        className="p-2 rounded-full hover:bg-[#0052FF]/10 cursor-pointer transition"
        style={{ color: errorMsg ? '#DC2626' : 'var(--text-secondary)' }}
        title={errorMsg || t('voiceRecorder.startTitle')}
      >
        <Mic className="w-4 h-4" />
      </button>
      {errorMsg && (
        <div className="absolute bottom-10 left-0 z-50 w-64 max-w-[calc(100vw-32px)] rounded-xl border border-[#DC2626]/30 bg-[var(--bg-elevated)] shadow-xl p-2.5 text-[11px] space-y-2">
          <div className="font-semibold text-[#DC2626]">{errorMsg}</div>
          <div className="flex items-center justify-between gap-1.5">
            <button
              type="button"
              onClick={() => {
                setErrorMsg(null);
                window.dispatchEvent(new CustomEvent('ekoflow:open-permissions'));
              }}
              className="px-2 py-1 rounded bg-[#0052FF] text-white font-semibold cursor-pointer"
            >
              {t('voiceRecorder.openPermissions')}
            </button>
            <button
              type="button"
              onClick={start}
              className="px-2 py-1 rounded border border-[var(--border-hairline)] flex items-center gap-1 font-semibold cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" /> {t('voiceRecorder.retry')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
