import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Bell,
  Camera,
  CheckCircle2,
  ExternalLink,
  MapPin,
  Mic,
  MonitorUp,
  RefreshCw,
  ShieldAlert,
  ShieldCheck,
  Volume2,
  Wifi,
} from 'lucide-react';
import { SectionCard, StatusBadge } from './ui';
import type { DesktopPermissionSnapshot } from '../types';

interface PermissionCenterProps {
  onNotice?: (msg: string) => void;
}

type PermStatus = 'granted' | 'denied' | 'prompt' | 'unknown';

function renderPermBadge(status: PermStatus, t: (key: string) => string) {
  if (status === 'granted') {
    return <StatusBadge tone="success" icon={<CheckCircle2 className="w-3 h-3" />} label={t('permissions.status.granted')} />;
  }
  if (status === 'denied') {
    return <StatusBadge tone="danger" icon={<ShieldAlert className="w-3 h-3" />} label={t('permissions.status.denied')} />;
  }
  return <StatusBadge tone="warning" icon={<ShieldCheck className="w-3 h-3" />} label={t('permissions.status.prompt')} />;
}

export const PermissionCenter: React.FC<PermissionCenterProps> = ({ onNotice }) => {
  const { t } = useTranslation('modalsA');
  const [desktopSnap, setDesktopSnap] = useState<DesktopPermissionSnapshot | null>(null);
  const [camStatus, setCamStatus] = useState<PermStatus>('prompt');
  const [micStatus, setMicStatus] = useState<PermStatus>('prompt');
  const [geoStatus, setGeoStatus] = useState<PermStatus>('prompt');
  const [notifStatus, setNotifStatus] = useState<PermStatus>('prompt');
  const [screenStatus, setScreenStatus] = useState<PermStatus>('prompt');

  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [mics, setMics] = useState<MediaDeviceInfo[]>([]);
  const [selectedCam, setSelectedCam] = useState('');
  const [selectedMic, setSelectedMic] = useState('');

  // Live preview tests
  const [testingCam, setTestingCam] = useState(false);
  const [camStream, setCamStream] = useState<MediaStream | null>(null);
  const camVideoRef = useRef<HTMLVideoElement | null>(null);

  const [testingMic, setTestingMic] = useState(false);
  const [micLevel, setMicLevel] = useState(0);
  const micStreamRef = useRef<MediaStream | null>(null);
  const audioCtxRef = useRef<AudioContext | null>(null);
  const rafRef = useRef<number | null>(null);

  const [gpsResult, setGpsResult] = useState<{ lat: number; lng: number; acc: number } | null>(null);
  const [gpsBusy, setGpsBusy] = useState(false);
  const [wifiResult, setWifiResult] = useState<{ connected: boolean; ssid: string; bssid: string } | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const flash = useCallback(
    (msg: string) => {
      setFeedback(msg);
      onNotice?.(msg);
      window.setTimeout(() => setFeedback(null), 3500);
    },
    [onNotice],
  );

  const stopCamPreview = useCallback(() => {
    setCamStream((prev) => {
      prev?.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      return null;
    });
    setTestingCam(false);
  }, []);

  const stopMicPreview = useCallback(() => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = null;
    }
    if (audioCtxRef.current) {
      audioCtxRef.current.close().catch(() => { /* AudioContext đã đóng */ });
      audioCtxRef.current = null;
    }
    if (micStreamRef.current) {
      micStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      micStreamRef.current = null;
    }
    setMicLevel(0);
    setTestingMic(false);
  }, []);

  const refreshAll = useCallback(async () => {
    if (window.ekoflowDesktop?.getPermissions) {
      try {
        const snap = await window.ekoflowDesktop.getPermissions();
        setDesktopSnap(snap);
        setCamStatus(snap.appPermissions.camera);
        setMicStatus(snap.appPermissions.microphone);
        setGeoStatus(snap.appPermissions.geolocation);
        setNotifStatus(snap.appPermissions.notifications);
        setScreenStatus(snap.appPermissions.screen);
      } catch {}
    } else if (navigator.permissions?.query) {
      const check = async (name: PermissionName): Promise<PermStatus> => {
        try {
          const r = await navigator.permissions.query({ name });
          return r.state;
        } catch {
          return 'prompt';
        }
      };
      setCamStatus(await check('camera' as PermissionName));
      setMicStatus(await check('microphone' as PermissionName));
      setGeoStatus(await check('geolocation' as PermissionName));
      setScreenStatus(typeof (navigator.mediaDevices as any)?.getDisplayMedia === 'function' ? 'granted' : 'denied');
    }

    if (typeof Notification !== 'undefined') {
      setNotifStatus(Notification.permission === 'granted' ? 'granted' : Notification.permission === 'denied' ? 'denied' : 'prompt');
    }

    if (navigator.mediaDevices?.enumerateDevices) {
      try {
        const devs = await navigator.mediaDevices.enumerateDevices();
        const c = devs.filter((d) => d.kind === 'videoinput');
        const m = devs.filter((d) => d.kind === 'audioinput');
        setCameras(c);
        setMics(m);
        if (c[0] && !selectedCam) setSelectedCam(c[0].deviceId);
        if (m[0] && !selectedMic) setSelectedMic(m[0].deviceId);
      } catch {}
    }
  }, [selectedCam, selectedMic]);

  useEffect(() => {
    refreshAll();
    return () => {
      stopCamPreview();
      stopMicPreview();
    };
  }, [refreshAll, stopCamPreview, stopMicPreview]);

  useEffect(() => {
    const el = camVideoRef.current;
    if (el && camStream) {
      el.srcObject = camStream;
      el.play().catch(() => { /* Bỏ qua chặn autoplay camera test */ });
    }
  }, [camStream]);

  async function handleTestCamera() {
    if (testingCam) {
      stopCamPreview();
      return;
    }
    try {
      if (window.ekoflowDesktop?.requestMediaPermission) {
        await window.ekoflowDesktop.requestMediaPermission('camera');
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        flash(t('permissions.camera.noApi'));
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: selectedCam ? { deviceId: { ideal: selectedCam }, width: { ideal: 640 }, height: { ideal: 360 } } : true,
      });
      setCamStream(stream);
      setTestingCam(true);
      setCamStatus('granted');
      flash(t('permissions.camera.ok'));
      await refreshAll();
    } catch (err: any) {
      setCamStatus('denied');
      flash(
        err?.name === 'NotFoundError'
          ? t('permissions.camera.notFound')
          : t('permissions.camera.failed', { reason: err?.message || err?.name }),
      );
    }
  }

  async function handleTestMic() {
    if (testingMic) {
      stopMicPreview();
      return;
    }
    try {
      if (window.ekoflowDesktop?.requestMediaPermission) {
        await window.ekoflowDesktop.requestMediaPermission('microphone');
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        flash(t('permissions.mic.noApi'));
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: selectedMic ? { deviceId: { ideal: selectedMic }, echoCancellation: true, noiseSuppression: true } : true,
      });
      micStreamRef.current = stream;
      setTestingMic(true);
      setMicStatus('granted');
      const Ctx = window.AudioContext || (window as any).webkitAudioContext;
      if (Ctx) {
        const ctx = new Ctx();
        if (ctx.state === 'suspended') await ctx.resume().catch(() => { /* Bỏ qua resume AudioContext */ });
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);
        audioCtxRef.current = ctx;
        const buf = new Uint8Array(analyser.frequencyBinCount);
        const tick = () => {
          analyser.getByteFrequencyData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) sum += buf[i];
          setMicLevel(Math.min(100, Math.round((sum / buf.length) * 1.8)));
          rafRef.current = requestAnimationFrame(tick);
        };
        rafRef.current = requestAnimationFrame(tick);
      }
      flash(t('permissions.mic.recording'));
      await refreshAll();
    } catch (err: any) {
      setMicStatus('denied');
      flash(
        err?.name === 'NotFoundError'
          ? t('permissions.mic.notFound')
          : t('permissions.mic.failed', { reason: err?.message || err?.name }),
      );
    }
  }

  function handleTestSpeakerTone() {
    try {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(523.25, ctx.currentTime);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.45);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.45);
      window.setTimeout(() => ctx.close().catch(() => { /* Bỏ qua đóng AudioContext thử loa */ }), 550);
      flash(t('permissions.speaker.ok'));
    } catch {
      flash(t('permissions.speaker.failed'));
    }
  }

  function handleTestGps() {
    if (!navigator.geolocation) {
      flash(t('permissions.gps.unsupported'));
      return;
    }
    setGpsBusy(true);
    if (window.ekoflowDesktop?.setPermission) {
      window.ekoflowDesktop.setPermission('geolocation', 'granted').catch(() => { /* Không bắt buộc trong web runtime */ });
    }
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGpsBusy(false);
        setGeoStatus('granted');
        setGpsResult({
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          acc: Math.round(pos.coords.accuracy || 0),
        });
        flash(t('permissions.gps.ok'));
      },
      (err) => {
        setGpsBusy(false);
        setGeoStatus('denied');
        flash(t('permissions.gps.failed', { reason: err.message || t('permissions.gps.deniedFallback') }));
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  }

  async function handleTestNotification() {
    if (window.ekoflowDesktop?.showNotification) {
      await window.ekoflowDesktop.setPermission('notifications', 'granted').catch(() => { /* Không bắt buộc trong web runtime */ });
      const r = await window.ekoflowDesktop.showNotification({
        title: t('permissions.notifications.testTitle'),
        body: t('permissions.notifications.desktopBody'),
        targetTab: 'home',
      });
      setNotifStatus(r.ok ? 'granted' : 'denied');
      flash(r.ok ? t('permissions.notifications.windowsOk') : t('permissions.notifications.windowsOff'));
      return;
    }
    if (typeof Notification === 'undefined') {
      flash(t('permissions.notifications.unsupported'));
      return;
    }
    const perm = await Notification.requestPermission();
    setNotifStatus(perm === 'granted' ? 'granted' : 'denied');
    if (perm === 'granted') {
      new Notification(t('permissions.notifications.testTitle'), { body: t('permissions.notifications.webBody') });
      flash(t('permissions.notifications.enabled'));
    } else {
      flash(t('permissions.notifications.blocked'));
    }
  }

  async function handleCheckWifi() {
    if (!window.ekoflowDesktop?.getWifiInfo) {
      flash(t('permissions.wifi.desktopOnly'));
      return;
    }
    const info = await window.ekoflowDesktop.getWifiInfo();
    setWifiResult(info);
    flash(
      info.connected
        ? t('permissions.wifi.connected', { ssid: info.ssid, bssid: info.bssid })
        : t('permissions.wifi.notConnected'),
    );
  }

  return (
    <div className="space-y-3 text-xs max-h-[64vh] overflow-y-auto pr-1" data-testid="permission-center-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-bold text-[13px] text-[var(--text-primary)]">
            {t('permissions.header.title')}
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">
            {t('permissions.header.subtitle')}
          </div>
        </div>
        <button
          type="button"
          onClick={refreshAll}
          className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] font-semibold flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" /> {t('permissions.actions.rescan')}
        </button>
      </div>

      {feedback && (
        <div className="px-3 py-2 rounded-lg bg-[#0052FF]/10 text-[#0052FF] font-semibold text-[11px]">
          {feedback}
        </div>
      )}

      {/* Camera */}
      <SectionCard
        title={t('permissions.camera.title')}
        subtitle={cameras.length > 0 ? t('permissions.camera.detected', { count: cameras.length }) : t('permissions.camera.noneDetected')}
        headerRight={renderPermBadge(camStatus, t)}
      >
        <div className="space-y-2.5">
          {cameras.length > 0 && (
            <select
              value={selectedCam}
              onChange={(e) => setSelectedCam(e.target.value)}
              className="studio-input w-full rounded-lg px-2.5 py-1.5 text-xs"
            >
              {cameras.map((c, idx) => (
                <option key={c.deviceId || idx} value={c.deviceId}>
                  {c.label || t('permissions.camera.fallbackLabel', { index: idx + 1 })}
                </option>
              ))}
            </select>
          )}
          {testingCam && camStream && (
            <div className="rounded-xl overflow-hidden bg-[#0B1F5C] aspect-video max-h-44 flex items-center justify-center">
              <video ref={camVideoRef} autoPlay playsInline muted className="w-full h-full object-cover scale-x-[-1]" />
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="perm-test-camera-btn"
              onClick={handleTestCamera}
              className="studio-btn-primary px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Camera className="w-3.5 h-3.5" />
              {testingCam ? t('permissions.camera.stopTest') : t('permissions.camera.startTest')}
            </button>
            {window.ekoflowDesktop?.openSystemPrivacy && (
              <button
                type="button"
                onClick={() => window.ekoflowDesktop?.openSystemPrivacy('camera')}
                className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <ExternalLink className="w-3 h-3" /> {t('permissions.camera.windowsSettings')}
              </button>
            )}
          </div>
        </div>
      </SectionCard>

      {/* Microphone & Speaker */}
      <SectionCard
        title={t('permissions.mic.title')}
        subtitle={mics.length > 0 ? t('permissions.mic.detected', { count: mics.length }) : t('permissions.mic.noneDetected')}
        headerRight={renderPermBadge(micStatus, t)}
      >
        <div className="space-y-2.5">
          {mics.length > 0 && (
            <select
              value={selectedMic}
              onChange={(e) => setSelectedMic(e.target.value)}
              className="studio-input w-full rounded-lg px-2.5 py-1.5 text-xs"
            >
              {mics.map((m, idx) => (
                <option key={m.deviceId || idx} value={m.deviceId}>
                  {m.label || t('permissions.mic.fallbackLabel', { index: idx + 1 })}
                </option>
              ))}
            </select>
          )}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <span>{t('permissions.mic.inputLevel')}</span>
              <span className="font-num font-semibold">{micLevel}%</span>
            </div>
            <div className="h-2 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
              <div
                className="h-full bg-[#0E9F6E] transition-all duration-75"
                style={{ width: `${testingMic ? Math.max(4, micLevel) : 0}%` }}
              />
            </div>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              data-testid="perm-test-mic-btn"
              onClick={handleTestMic}
              className="studio-btn-primary px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Mic className="w-3.5 h-3.5" />
              {testingMic ? t('permissions.mic.stopTest') : t('permissions.mic.startTest')}
            </button>
            <button
              type="button"
              onClick={handleTestSpeakerTone}
              className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Volume2 className="w-3.5 h-3.5" /> {t('permissions.speaker.testBtn')}
            </button>
            {window.ekoflowDesktop?.openSystemPrivacy && (
              <button
                type="button"
                onClick={() => window.ekoflowDesktop?.openSystemPrivacy('microphone')}
                className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <ExternalLink className="w-3 h-3" /> {t('permissions.mic.windowsSettings')}
              </button>
            )}
          </div>
        </div>
      </SectionCard>

      {/* GPS, Wi-Fi & Notifications Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <SectionCard title={t('permissions.gps.title')} headerRight={renderPermBadge(geoStatus, t)}>
          <div className="space-y-2">
            {gpsResult && (
              <div className="text-[11px] font-num px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)]">
                {t('permissions.gps.lat')} <b>{gpsResult.lat}</b> · {t('permissions.gps.lng')} <b>{gpsResult.lng}</b> (±{gpsResult.acc}m)
              </div>
            )}
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                data-testid="perm-test-gps-btn"
                disabled={gpsBusy}
                onClick={handleTestGps}
                className="studio-btn-primary px-2.5 py-1.5 rounded-lg text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <MapPin className="w-3.5 h-3.5" /> {gpsBusy ? t('permissions.gps.locating') : t('permissions.gps.testBtn')}
              </button>
              {window.ekoflowDesktop?.openSystemPrivacy && (
                <button
                  type="button"
                  onClick={() => window.ekoflowDesktop?.openSystemPrivacy('location')}
                  className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] text-[11px] font-semibold cursor-pointer"
                >
                  {t('permissions.gps.locationSettings')}
                </button>
              )}
            </div>
          </div>
        </SectionCard>

        <SectionCard title={t('permissions.notifications.title')} headerRight={renderPermBadge(notifStatus, t)}>
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <span className="flex items-center gap-1">
                <MonitorUp className="w-3.5 h-3.5" /> {t('permissions.screen.label')}
              </span>
              {renderPermBadge(screenStatus, t)}
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                data-testid="perm-test-notif-btn"
                onClick={handleTestNotification}
                className="studio-btn-primary px-2.5 py-1.5 rounded-lg text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Bell className="w-3.5 h-3.5" /> {t('permissions.notifications.testBtn')}
              </button>
              <button
                type="button"
                onClick={handleCheckWifi}
                className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Wifi className="w-3.5 h-3.5" /> {t('permissions.wifi.checkBtn')}
              </button>
            </div>
            {wifiResult && (
              <div className="text-[11px] font-num text-[var(--text-muted)]">
                {wifiResult.connected ? `${wifiResult.ssid} · ${wifiResult.bssid}` : t('permissions.wifi.disconnectedShort')}
              </div>
            )}
          </div>
        </SectionCard>
      </div>

      {desktopSnap && (
        <div className="text-[11px] text-[var(--text-muted)] px-1">
          {t('permissions.desktopEnv', { platform: desktopSnap.platform })} · {t('permissions.osStatus')} Cam <code>{desktopSnap.osMedia.camera}</code> · Mic{' '}
          <code>{desktopSnap.osMedia.microphone}</code>
        </div>
      )}
    </div>
  );
};
