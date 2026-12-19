import React, { useEffect, useRef, useState } from 'react';
import { Mic, RotateCcw, Square, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';

interface VoiceRecorderProps {
  onRecorded: (file: File) => void;
}

/** Longest voice note, in seconds: recording stops by itself here. */
export const MAX_VOICE_SECONDS = 300;

function formatClock(sec: number) {
  return `${Math.floor(sec / 60)}:${String(sec % 60).padStart(2, '0')}`;
}

// Recorders label files like "audio/webm;codecs=opus"; Safari records MP4 audio.
function voiceFileFor(blob: Blob): File {
  const base = String(blob.type || 'audio/webm').split(';')[0].trim().toLowerCase() || 'audio/webm';
  const ext = base.includes('mp4') || base.includes('aac') ? 'm4a' : base.includes('ogg') ? 'ogg' : 'webm';
  const type = ext === 'm4a' ? 'audio/mp4' : base;
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
  return new File([blob], `voice-${stamp}.${ext}`, { type });
}

export const VoiceRecorder: React.FC<VoiceRecorderProps> = ({ onRecorded }) => {
  const { t } = useTranslation('chat');
  const [recording, setRecording] = useState(false);
  const [sec, setSec] = useState(0);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const mediaRecRef = useRef<MediaRecorder | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const chunksRef = useRef<BlobPart[]>([]);
  const timerRef = useRef<number | null>(null);
  const discardRef = useRef(false);

  useEffect(() => {
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
      discardRef.current = true;
      if (mediaRecRef.current && mediaRecRef.current.state !== 'inactive') {
        try {
          mediaRecRef.current.stop();
        } catch {}
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((tr) => {
          try {
            tr.stop();
          } catch {}
        });
      }
    };
  }, []);

  useEffect(() => {
    if (recording && sec >= MAX_VOICE_SECONDS) stop(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [recording, sec]);

  async function start() {
    setErrorMsg(null);
    setSec(0);
    chunksRef.current = [];
    discardRef.current = false;
    try {
      if (window.ekoflowDesktop?.requestMediaPermission) {
        await window.ekoflowDesktop.requestMediaPermission('microphone').catch(() => {
          /* fall back to the standard getUserMedia prompt */
        });
      }
      if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
        setErrorMsg(t('voice.unsupported'));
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
        stream.getTracks().forEach((tr) => {
          try {
            tr.stop();
          } catch {}
        });
        streamRef.current = null;
        if (discardRef.current) return;
        const blob = new Blob(chunksRef.current, { type: rec.mimeType || 'audio/webm' });
        if (blob.size > 0) onRecorded(voiceFileFor(blob));
      };
      rec.start();
      setRecording(true);
      timerRef.current = window.setInterval(() => setSec((s) => s + 1), 1000);
    } catch (err: any) {
      const name = err?.name || '';
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError') setErrorMsg(t('voice.denied'));
      else if (name === 'NotFoundError' || name === 'DevicesNotFoundError') setErrorMsg(t('voice.noMic'));
      else if (name === 'NotReadableError') setErrorMsg(t('voice.micBusy'));
      else setErrorMsg(t('voice.failed'));
    }
  }

  function stop(discard: boolean) {
    if (timerRef.current) clearInterval(timerRef.current);
    timerRef.current = null;
    discardRef.current = discard;
    setRecording(false);
    if (mediaRecRef.current && mediaRecRef.current.state !== 'inactive') {
      mediaRecRef.current.stop();
    }
  }

  if (recording) {
    return (
      <div className="inline-flex items-center gap-1">
        <button
          type="button"
          onClick={() => stop(true)}
          data-testid="voice-cancel-btn"
          className="p-1.5 rounded-full hover:bg-[var(--bg-hover)] cursor-pointer"
          title={t('voice.cancel')}
          aria-label={t('voice.cancel')}
        >
          <X className="w-3.5 h-3.5" />
        </button>
        <button
          type="button"
          onClick={() => stop(false)}
          data-testid="voice-stop-btn"
          className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#DC2626] text-white text-xs font-bold cursor-pointer animate-pulse"
          title={t('voice.stopAttach')}
        >
          <Square className="w-3 h-3 fill-current" />
          <span className="font-num">{formatClock(sec)}</span>
        </button>
      </div>
    );
  }

  return (
    <div className="relative inline-flex items-center">
      <button
        type="button"
        onClick={start}
        data-testid="voice-record-btn"
        className="p-2 rounded-full hover:bg-[#0052FF]/10 cursor-pointer transition"
        style={{ color: errorMsg ? '#DC2626' : 'var(--text-secondary)' }}
        title={errorMsg || t('voice.record')}
        aria-label={t('voice.record')}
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
              {t('voice.openPermissions')}
            </button>
            <button
              type="button"
              onClick={start}
              className="px-2 py-1 rounded border border-[var(--border-hairline)] flex items-center gap-1 font-semibold cursor-pointer"
            >
              <RotateCcw className="w-3 h-3" /> {t('voice.retry')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
};
