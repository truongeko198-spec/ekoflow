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

interface PermissionCenterProps {
  onNotice?: (msg: string) => void;
}

type PermStatus = 'granted' | 'denied' | 'prompt' | 'unknown';

function renderPermBadge(status: PermStatus) {
  if (status === 'granted') {
    return <StatusBadge tone="success" icon={<CheckCircle2 className="w-3 h-3" />} label="Đã cấp quyền" />;
  }
  if (status === 'denied') {
    return <StatusBadge tone="danger" icon={<ShieldAlert className="w-3 h-3" />} label="Đang bị chặn" />;
  }
  return <StatusBadge tone="warning" icon={<ShieldCheck className="w-3 h-3" />} label="Chưa cấp" />;
}

export const PermissionCenter: React.FC<PermissionCenterProps> = ({ onNotice }) => {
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
        flash('Môi trường hiện tại không hỗ trợ API Camera.');
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: selectedCam ? { deviceId: { ideal: selectedCam }, width: { ideal: 640 }, height: { ideal: 360 } } : true,
      });
      setCamStream(stream);
      setTestingCam(true);
      setCamStatus('granted');
      flash('Camera đã hoạt động bình thường.');
      await refreshAll();
    } catch (err: any) {
      setCamStatus('denied');
      flash(err?.name === 'NotFoundError' ? 'Không tìm thấy thiết bị Camera trên máy.' : `Không bật được Camera: ${err?.message || err?.name}`);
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
        flash('Môi trường hiện tại không hỗ trợ API Micro.');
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
      flash('Micro đang thu âm — hãy thử nói để xem thanh âm lượng.');
      await refreshAll();
    } catch (err: any) {
      setMicStatus('denied');
      flash(err?.name === 'NotFoundError' ? 'Không tìm thấy Micro trên máy.' : `Không bật được Micro: ${err?.message || err?.name}`);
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
      flash('Đã phát âm thử nghiệm ra loa.');
    } catch {
      flash('Không phát được âm thanh thử nghiệm.');
    }
  }

  function handleTestGps() {
    if (!navigator.geolocation) {
      flash('Thiết bị không hỗ trợ định vị GPS.');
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
        flash('Đã lấy tọa độ GPS thành công.');
      },
      (err) => {
        setGpsBusy(false);
        setGeoStatus('denied');
        flash(`Không lấy được GPS (${err.message || 'Từ chối quyền vị trí'}).`);
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  }

  async function handleTestNotification() {
    if (window.ekoflowDesktop?.showNotification) {
      await window.ekoflowDesktop.setPermission('notifications', 'granted').catch(() => { /* Không bắt buộc trong web runtime */ });
      const r = await window.ekoflowDesktop.showNotification({
        title: 'EkoFlow · Kiểm tra thông báo',
        body: 'Quyền thông báo Desktop đang hoạt động bình thường.',
        targetTab: 'home',
      });
      setNotifStatus(r.ok ? 'granted' : 'denied');
      flash(r.ok ? 'Đã gửi thông báo Windows thành công.' : 'Hệ điều hành đang tắt thông báo ứng dụng.');
      return;
    }
    if (typeof Notification === 'undefined') {
      flash('Trình duyệt không hỗ trợ thông báo.');
      return;
    }
    const perm = await Notification.requestPermission();
    setNotifStatus(perm === 'granted' ? 'granted' : 'denied');
    if (perm === 'granted') {
      new Notification('EkoFlow · Kiểm tra thông báo', { body: 'Quyền thông báo đang hoạt động ổn định.' });
      flash('Đã bật quyền thông báo.');
    } else {
      flash('Trình duyệt đã chặn quyền thông báo.');
    }
  }

  async function handleCheckWifi() {
    if (!window.ekoflowDesktop?.getWifiInfo) {
      flash('Tính năng đọc Wi-Fi BSSID tự động chỉ khả dụng trên bản Desktop .exe.');
      return;
    }
    const info = await window.ekoflowDesktop.getWifiInfo();
    setWifiResult(info);
    flash(info.connected ? `Đang kết nối Wi-Fi: ${info.ssid} (${info.bssid})` : 'Không phát hiện kết nối Wi-Fi (đang dùng mạng dây LAN).');
  }

  return (
    <div className="space-y-3 text-xs max-h-[64vh] overflow-y-auto pr-1" data-testid="permission-center-panel">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="font-bold text-[13px] text-[var(--text-primary)]">
            Quyền ứng dụng &amp; Phần cứng thiết bị
          </div>
          <div className="text-[11px] text-[var(--text-muted)]">
            Kiểm tra, cấp quyền và thử trực tiếp Camera, Micro, GPS chấm công, Wi-Fi văn phòng và Thông báo.
          </div>
        </div>
        <button
          type="button"
          onClick={refreshAll}
          className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] font-semibold flex items-center gap-1.5 cursor-pointer"
        >
          <RefreshCw className="w-3.5 h-3.5" /> Quét lại
        </button>
      </div>

      {feedback && (
        <div className="px-3 py-2 rounded-lg bg-[#0052FF]/10 text-[#0052FF] font-semibold text-[11px]">
          {feedback}
        </div>
      )}

      {/* Camera */}
      <SectionCard
        title="Camera · Họp Video & Chấm công"
        subtitle={cameras.length > 0 ? `${cameras.length} thiết bị được phát hiện` : 'Chưa phát hiện thiết bị camera hoặc chưa cấp quyền'}
        headerRight={renderPermBadge(camStatus)}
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
              {testingCam ? 'Tắt xem thử Camera' : 'Cấp quyền & Xem thử Camera'}
            </button>
            {window.ekoflowDesktop?.openSystemPrivacy && (
              <button
                type="button"
                onClick={() => window.ekoflowDesktop?.openSystemPrivacy('camera')}
                className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <ExternalLink className="w-3 h-3" /> Cài đặt Windows Camera
              </button>
            )}
          </div>
        </div>
      </SectionCard>

      {/* Microphone & Speaker */}
      <SectionCard
        title="Micro & Loa (Phòng họp & Ghi âm)"
        subtitle={mics.length > 0 ? `${mics.length} micro được phát hiện` : 'Chưa phát hiện thiết bị micro'}
        headerRight={renderPermBadge(micStatus)}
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
              <span>Mức tín hiệu âm thanh đầu vào</span>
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
              {testingMic ? 'Dừng thử Micro' : 'Cấp quyền & Thử Micro'}
            </button>
            <button
              type="button"
              onClick={handleTestSpeakerTone}
              className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
            >
              <Volume2 className="w-3.5 h-3.5" /> Phát âm thử loa
            </button>
            {window.ekoflowDesktop?.openSystemPrivacy && (
              <button
                type="button"
                onClick={() => window.ekoflowDesktop?.openSystemPrivacy('microphone')}
                className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <ExternalLink className="w-3 h-3" /> Cài đặt Windows Mic
              </button>
            )}
          </div>
        </div>
      </SectionCard>

      {/* GPS, Wi-Fi & Notifications Grid */}
      <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
        <SectionCard title="Vị trí GPS (Chấm công)" headerRight={renderPermBadge(geoStatus)}>
          <div className="space-y-2">
            {gpsResult && (
              <div className="text-[11px] font-num px-2.5 py-1.5 rounded-lg bg-[var(--bg-subtle)]">
                Vĩ độ: <b>{gpsResult.lat}</b> · Kinh độ: <b>{gpsResult.lng}</b> (±{gpsResult.acc}m)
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
                <MapPin className="w-3.5 h-3.5" /> {gpsBusy ? 'Đang định vị...' : 'Lấy GPS thử'}
              </button>
              {window.ekoflowDesktop?.openSystemPrivacy && (
                <button
                  type="button"
                  onClick={() => window.ekoflowDesktop?.openSystemPrivacy('location')}
                  className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] text-[11px] font-semibold cursor-pointer"
                >
                  Cài đặt vị trí
                </button>
              )}
            </div>
          </div>
        </SectionCard>

        <SectionCard title="Thông báo & Chia sẻ màn hình" headerRight={renderPermBadge(notifStatus)}>
          <div className="space-y-2">
            <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
              <span className="flex items-center gap-1">
                <MonitorUp className="w-3.5 h-3.5" /> Chia sẻ màn hình
              </span>
              {renderPermBadge(screenStatus)}
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                data-testid="perm-test-notif-btn"
                onClick={handleTestNotification}
                className="studio-btn-primary px-2.5 py-1.5 rounded-lg text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Bell className="w-3.5 h-3.5" /> Bật &amp; Thử thông báo
              </button>
              <button
                type="button"
                onClick={handleCheckWifi}
                className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
              >
                <Wifi className="w-3.5 h-3.5" /> Đọc Wi-Fi
              </button>
            </div>
            {wifiResult && (
              <div className="text-[11px] font-num text-[var(--text-muted)]">
                {wifiResult.connected ? `${wifiResult.ssid} · ${wifiResult.bssid}` : 'Không kết nối Wi-Fi'}
              </div>
            )}
          </div>
        </SectionCard>
      </div>

      {desktopSnap && (
        <div className="text-[11px] text-[var(--text-muted)] px-1">
          Môi trường Desktop ({desktopSnap.platform}) · Trạng thái OS: Cam <code>{desktopSnap.osMedia.camera}</code> · Mic{' '}
          <code>{desktopSnap.osMedia.microphone}</code>
        </div>
      )}
    </div>
  );
};
