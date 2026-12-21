import React, { useCallback, useEffect, useRef, useState } from 'react';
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
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';

interface PermissionCenterProps {
  onNotice?: (msg: string) => void;
}

type PermStatus = 'granted' | 'denied' | 'prompt' | 'unknown';

function renderPermBadge(status: PermStatus, t: TFunction<'settings'>) {
  if (status === 'granted') {
    return <StatusBadge tone="success" icon={<CheckCircle2 className="w-3 h-3" />} label={t('permissionCenter.badges.granted')} />;
  }
  if (status === 'denied') {
    return <StatusBadge tone="danger" icon={<ShieldAlert className="w-3 h-3" />} label={t('permissionCenter.badges.denied')} />;
  }
  return <StatusBadge tone="warning" icon={<ShieldCheck className="w-3 h-3" />} label={t('permissionCenter.badges.prompt')} />;
}

export const PermissionCenter: React.FC<PermissionCenterProps> = ({ onNotice }) => {
  const { t } = useTranslation('settings');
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
      audioCtxRef.current.close().catch(() => { /* already closed */ });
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
      el.play().catch(() => { /* autoplay blocked */ });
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
        flash(t('permissionCenter.camera.unsupported'));
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: selectedCam ? { deviceId: { ideal: selectedCam }, width: { ideal: 640 }, height: { ideal: 360 } } : true,
      });
      setCamStream(stream);
      setTestingCam(true);
      setCamStatus('granted');
      flash(t('permissionCenter.camera.ok'));
      await refreshAll();
    } catch (err: any) {
      setCamStatus('denied');
      flash(err?.name === 'NotFoundError' ? t('permissionCenter.camera.notFound') : t('permissionCenter.camera.error', { error: err?.message || err?.name }));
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
        flash(t('permissionCenter.mic.unsupported'));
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
        if (ctx.state === 'suspended') await ctx.resume().catch(() => { /* resume refused */ });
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
      flash(t('permissionCenter.mic.ok'));
      await refreshAll();
    } catch (err: any) {
      setMicStatus('denied');
      flash(err?.name === 'NotFoundError' ? t('permissionCenter.mic.notFound') : t('permissionCenter.mic.error', { error: err?.message || err?.name }));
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
      window.setTimeout(() => ctx.close().catch(() => { /* already closed */ }), 550);
      flash(t('permissionCenter.speaker.ok'));
    } catch {
      flash(t('permissionCenter.speaker.error'));
    }
  }

  function handleTestGps() {
    if (!navigator.geolocation) {
      flash(t('permissionCenter.gps.unsupported'));
      return;
    }
    setGpsBusy(true);
    if (window.ekoflowDesktop?.setPermission) {
      window.ekoflowDesktop.setPermission('geolocation', 'granted').catch(() => { /* optional outside desktop */ });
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
        flash(t('permissionCenter.gps.ok'));
      },
      (err) => {
        setGpsBusy(false);
        setGeoStatus('denied');
        flash(t('permissionCenter.gps.error', { error: err.message || t('permissionCenter.gps.denied') }));
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  }

  async function handleTestNotification() {
    if (window.ekoflowDesktop?.showNotification) {
      await window.ekoflowDesktop.setPermission('notifications', 'granted').catch(() => { /* optional outside desktop */ });
      const r = await window.ekoflowDesktop.showNotification({
        title: t('permissionCenter.notify.testTitle'),
        body: t('permissionCenter.notify.desktopBody'),
        targetTab: 'home',
      });
      setNotifStatus(r.ok ? 'granted' : 'denied');
      flash(r.ok ? t('permissionCenter.notify.sent') : t('permissionCenter.notify.osOff'));
      return;
    }
    if (typeof Notification === 'undefined') {
      flash(t('permissionCenter.notify.unsupported'));
      return;
    }
    const perm = await Notification.requestPermission();
    setNotifStatus(perm === 'granted' ? 'granted' : 'denied');
    if (perm === 'granted') {
      new Notification(t('permissionCenter.notify.testTitle'), { body: t('permissionCenter.notify.webBody') });
      flash(t('permissionCenter.notify.enabled'));
    } else {
      flash(t('permissionCenter.notify.blocked'));
    }
  }

  async function handleCheckWifi() {
    if (!window.ekoflowDesktop?.getWifiInfo) {
      flash(t('permissionCenter.wifi.desktopOnly'));
      return;
    }
    const info = await window.ekoflowDesktop.getWifiInfo();
    setWifiResult(info);
    flash(info.connected ? t('permissionCenter.wifi.connected', { ssid: info.ssid, bssid: info.bssid }) : t('permissionCenter.wifi.none'));
  }

  return (
    <div className="space-y-3 text-xs max-h-[64vh] overflow-y-auto pr-1" data-testid="permission-center-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-bold text-[13px] text-[var(--text-primary)]">
            {t('permissionCenter.title')}
          </div>
        </div>
        <button
          type="button"
          onClick={refreshAll}
          className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] font-semibold flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" /> {t('permissionCenter.rescan')}
        </button>
      </div>

      {feedback && (
        <div className="px-3 py-2 rounded-lg bg-[#0052FF]/10 text-[#0052FF] font-semibold text-[11px]">
          {feedback}
        </div>
      )}

      {/* Camera */}
      <SectionCard
        title={t('permissionCenter.camera.title')}
        subtitle={cameras.length > 0 ? t('permissionCenter.camera.found', { count: cameras.length }) : t('permissionCenter.camera.none')}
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
                  {c.label || `Camera ${idx + 1}`}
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
              {testingCam ? t('permissionCenter.camera.stop') : t('permissionCenter.camera.test')}
            </button>
            {window.ekoflowDesktop?.openSystemPrivacy && (
              <button
                type="button"
                onClick={() => window.ekoflowDesktop?.openSystemPrivacy('camera')}
                className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <ExternalLink className="w-3 h-3" /> {t('permissionCenter.camera.osSettings')}
              </button>
            )}
          </div>
        </div>
      </SectionCard>

      {/* Microphone & Speaker */}
      <SectionCard
        title={t('permissionCenter.mic.title')}
        subtitle={mics.length > 0 ? t('permissionCenter.mic.found', { count: mics.length }) : t('permissionCenter.mic.none')}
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
                  {m.label || `Micro ${idx + 1}`}
                </option>
              ))}
            </select>
          )}
          <div className="space-y-1">
            <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <span>{t('permissionCenter.mic.level')}</span>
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
              {testingMic ? t('permissionCenter.mic.stop') : t('permissionCenter.mic.test')}
            </button>
            <button
              type="button"
              onClick={handleTestSpeakerTone}
              className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Volume2 className="w-3.5 h-3.5" /> {t('permissionCenter.speaker.test')}
            </button>
            {window.ekoflowDesktop?.openSystemPrivacy && (
              <button
                type="button"
                onClick={() => window.ekoflowDesktop?.openSystemPrivacy('microphone')}
                className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <ExternalLink className="w-3 h-3" /> {t('permissionCenter.mic.osSettings')}
              </button>
            )}
          </div>
        </div>
      </SectionCard>

      {/* GPS, Wi-Fi & Notifications Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <SectionCard title={t('permissionCenter.gps.title')} headerRight={renderPermBadge(geoStatus, t)}>
          <div className="space-y-2">
            {gpsResult && (
              <div className="text-[11px] font-num px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)]">
                {t('permissionCenter.gps.lat')} <b>{gpsResult.lat}</b> · {t('permissionCenter.gps.lng')} <b>{gpsResult.lng}</b> (±{gpsResult.acc}m)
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
                <MapPin className="w-3.5 h-3.5" /> {gpsBusy ? t('permissionCenter.gps.locating') : t('permissionCenter.gps.test')}
              </button>
              {window.ekoflowDesktop?.openSystemPrivacy && (
                <button
                  type="button"
                  onClick={() => window.ekoflowDesktop?.openSystemPrivacy('location')}
                  className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] text-[11px] font-semibold cursor-pointer"
                >
                  {t('permissionCenter.gps.osSettings')}
                </button>
              )}
            </div>
          </div>
        </SectionCard>

        <SectionCard title={t('permissionCenter.notify.title')} headerRight={renderPermBadge(notifStatus, t)}>
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <span className="flex items-center gap-1">
                <MonitorUp className="w-3.5 h-3.5" /> {t('permissionCenter.notify.screen')}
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
                <Bell className="w-3.5 h-3.5" /> {t('permissionCenter.notify.test')}
              </button>
              <button
                type="button"
                onClick={handleCheckWifi}
                className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Wifi className="w-3.5 h-3.5" /> {t('permissionCenter.wifi.read')}
              </button>
            </div>
            {wifiResult && (
              <div className="text-[11px] font-num text-[var(--text-muted)]">
                {wifiResult.connected ? `${wifiResult.ssid} · ${wifiResult.bssid}` : t('permissionCenter.wifi.notConnected')}
              </div>
            )}
          </div>
        </SectionCard>
      </div>

      {desktopSnap && (
        <div className="text-[11px] text-[var(--text-muted)] px-1">
          {t('permissionCenter.desktop.env', { platform: desktopSnap.platform })} <code>{desktopSnap.osMedia.camera}</code> · Mic{' '}
          <code>{desktopSnap.osMedia.microphone}</code>
        </div>
      )}
    </div>
  );
};
