import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Camera,
  CheckSquare,
  Clock,
  Download,
  FileText,
  Film,
  History,
  MessageSquare,
  Mic,
  NotebookPen,
  Play,
  ShieldCheck,
  Users,
  Video,
  VideoOff,
  Volume2,
} from 'lucide-react';
import { api, formatBytes, formatDateShort, formatTimeShort } from '../api';
import { MotionDrawer, MotionModal } from '../components/ui';
import { vnTodayIso } from '../components/QuickTaskModal';
import { EkoAppTileIcon } from '../components/icons/EkoAppIcons';
import { CallHistoryPanel } from '../components/CallHistoryPanel';
import type { CalendarEvent, Channel, HuddleItem, HuddleMessageItem, NavTab, User } from '../types';

interface MeetingsViewProps {
  activeHuddle: HuddleItem | null;
  users: User[];
  channels: Channel[];
  activeChannelId: string;
  currentUserId: string;
  getUser: (id: string | null | undefined) => User | null;
  onStartCall: (
    channelId: string,
    title: string,
    extra?: { calendar_event_id?: string; participant_ids?: string[] },
  ) => Promise<void>;
  onJoinCall: (id: string) => Promise<void>;
  onOpenCallRoom: () => void;
  onNavigateTab: (tab: NavTab) => void;
}

export const MeetingsView: React.FC<MeetingsViewProps> = ({
  activeHuddle,
  users,
  channels,
  activeChannelId,
  currentUserId,
  getUser,
  onStartCall,
  onJoinCall,
  onOpenCallRoom,
  onNavigateTab,
}) => {
  const todayIso = useMemo(() => vnTodayIso(0), []);
  const [instantTitle, setInstantTitle] = useState('');
  const [instantChannelId, setInstantChannelId] = useState(activeChannelId || 'ch-general');
  const [joinCode, setJoinCode] = useState('');
  const [joining, setJoining] = useState(false);

  const [activeList, setActiveList] = useState<HuddleItem[]>([]);
  const [historyList, setHistoryList] = useState<HuddleItem[]>([]);
  const [upcomingEvents, setUpcomingEvents] = useState<CalendarEvent[]>([]);
  const [toast, setToast] = useState<string | null>(null);

  // Schedule meeting modal
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [schedTitle, setSchedTitle] = useState('');
  const [schedDate, setSchedDate] = useState(todayIso);
  const [schedStart, setSchedStart] = useState('10:00');
  const [schedEnd, setSchedEnd] = useState('11:00');
  const [schedDesc, setSchedDesc] = useState('');

  // History transcript, recordings & notes drawer
  const [detailOpen, setDetailOpen] = useState(false);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailHuddle, setDetailHuddle] = useState<HuddleItem | null>(null);
  const [detailMessages, setDetailMessages] = useState<HuddleMessageItem[]>([]);
  const [detailRecordings, setDetailRecordings] = useState<any[]>([]);
  const [extracting, setExtracting] = useState(false);
  const [extractedTasks, setExtractedTasks] = useState<any[]>([]);

  // Pre-join Camera & Mic Hardware Check
  const [prejoinOpen, setPrejoinOpen] = useState(false);
  const [previewCamOn, setPreviewCamOn] = useState(false);
  const [previewMicOn, setPreviewMicOn] = useState(false);
  const [previewMicLevel, setPreviewMicLevel] = useState(0);
  const [previewCams, setPreviewCams] = useState<MediaDeviceInfo[]>([]);
  const [previewMics, setPreviewMics] = useState<MediaDeviceInfo[]>([]);
  const [selectedPreviewCam, setSelectedPreviewCam] = useState('');
  const [selectedPreviewMic, setSelectedPreviewMic] = useState('');
  const [previewStream, setPreviewStream] = useState<MediaStream | null>(null);
  const previewVideoRef = useRef<HTMLVideoElement | null>(null);
  const previewMicStreamRef = useRef<MediaStream | null>(null);
  const previewCtxRef = useRef<AudioContext | null>(null);
  const previewRafRef = useRef<number | null>(null);

  const stopPreviewMedia = useCallback(() => {
    setPreviewStream((prev) => {
      prev?.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      return null;
    });
    if (previewRafRef.current) {
      cancelAnimationFrame(previewRafRef.current);
      previewRafRef.current = null;
    }
    if (previewCtxRef.current) {
      previewCtxRef.current.close().catch(() => { /* AudioContext preview đã đóng */ });
      previewCtxRef.current = null;
    }
    if (previewMicStreamRef.current) {
      previewMicStreamRef.current.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      previewMicStreamRef.current = null;
    }
    setPreviewCamOn(false);
    setPreviewMicOn(false);
    setPreviewMicLevel(0);
  }, []);

  useEffect(() => () => stopPreviewMedia(), [stopPreviewMedia]);

  useEffect(() => {
    const el = previewVideoRef.current;
    if (el && previewStream) {
      el.srcObject = previewStream;
      el.play().catch(() => { /* Bỏ qua chặn autoplay preview camera */ });
    }
  }, [previewStream]);

  const loadPreviewDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      const c = list.filter((d) => d.kind === 'videoinput');
      const m = list.filter((d) => d.kind === 'audioinput');
      setPreviewCams(c);
      setPreviewMics(m);
      if (c[0] && !selectedPreviewCam) setSelectedPreviewCam(c[0].deviceId);
      if (m[0] && !selectedPreviewMic) setSelectedPreviewMic(m[0].deviceId);
    } catch {}
  }, [selectedPreviewCam, selectedPreviewMic]);

  const togglePreviewCam = async () => {
    if (previewCamOn) {
      previewStream?.getTracks().forEach((t) => t.stop());
      setPreviewStream(null);
      setPreviewCamOn(false);
      return;
    }
    try {
      if (window.ekoflowDesktop?.requestMediaPermission) {
        await window.ekoflowDesktop.requestMediaPermission('camera').catch(() => { /* Fallback qua getUserMedia chuẩn */ });
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        video: selectedPreviewCam ? { deviceId: { ideal: selectedPreviewCam }, width: { ideal: 640 }, height: { ideal: 360 } } : true,
      });
      setPreviewStream(stream);
      setPreviewCamOn(true);
      await loadPreviewDevices();
    } catch (err: any) {
      showNotice(err?.name === 'NotFoundError' ? 'Không tìm thấy Camera trên thiết bị' : `Không bật được Camera: ${err?.message || err?.name}`);
    }
  };

  const togglePreviewMic = async () => {
    if (previewMicOn) {
      if (previewRafRef.current) cancelAnimationFrame(previewRafRef.current);
      previewCtxRef.current?.close().catch(() => { /* AudioContext preview đã đóng */ });
      previewCtxRef.current = null;
      previewMicStreamRef.current?.getTracks().forEach((t) => t.stop());
      previewMicStreamRef.current = null;
      setPreviewMicOn(false);
      setPreviewMicLevel(0);
      return;
    }
    try {
      if (window.ekoflowDesktop?.requestMediaPermission) {
        await window.ekoflowDesktop.requestMediaPermission('microphone').catch(() => { /* Fallback qua getUserMedia chuẩn */ });
      }
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: selectedPreviewMic ? { deviceId: { ideal: selectedPreviewMic }, echoCancellation: true } : true,
      });
      previewMicStreamRef.current = stream;
      setPreviewMicOn(true);
      const Ctx = window.AudioContext || (window as any).webkitAudioContext;
      if (Ctx) {
        const ctx = new Ctx();
        if (ctx.state === 'suspended') await ctx.resume().catch(() => { /* Bỏ qua resume AudioContext test mic */ });
        const src = ctx.createMediaStreamSource(stream);
        const analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        src.connect(analyser);
        previewCtxRef.current = ctx;
        const buf = new Uint8Array(analyser.frequencyBinCount);
        const tick = () => {
          analyser.getByteFrequencyData(buf);
          let sum = 0;
          for (let i = 0; i < buf.length; i++) sum += buf[i];
          setPreviewMicLevel(Math.min(100, Math.round((sum / buf.length) * 1.8)));
          previewRafRef.current = requestAnimationFrame(tick);
        };
        previewRafRef.current = requestAnimationFrame(tick);
      }
      await loadPreviewDevices();
    } catch (err: any) {
      showNotice(err?.name === 'NotFoundError' ? 'Không tìm thấy Micro trên thiết bị' : `Không bật được Micro: ${err?.message || err?.name}`);
    }
  };

  const testSpeakerTone = () => {
    try {
      const Ctx = window.AudioContext || (window as any).webkitAudioContext;
      if (!Ctx) return;
      const ctx = new Ctx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.frequency.setValueAtTime(523.25, ctx.currentTime);
      gain.gain.setValueAtTime(0.08, ctx.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.4);
      window.setTimeout(() => ctx.close().catch(() => { /* Bỏ qua đóng AudioContext thử loa */ }), 500);
      showNotice('Đã phát âm thử ra loa.');
    } catch {}
  };

  const showNotice = (msg: string) => {
    setToast(msg);
    window.setTimeout(() => setToast(null), 2600);
  };

  const loadData = useCallback(async () => {
    try {
      const [hRes, calRes] = await Promise.all([
        api.getHuddles(),
        api.getCalendar(todayIso.slice(0, 7)),
      ]);
      setActiveList(hRes.active || []);
      setHistoryList(hRes.history || []);
      setUpcomingEvents(calRes.events || []);
    } catch {}
  }, [todayIso]);

  useEffect(() => {
    loadData();
  }, [loadData, activeHuddle?.id, activeHuddle?.active]);

  const handleInstantCall = async (e: React.FormEvent) => {
    e.preventDefault();
    const title = instantTitle.trim() || 'Cuộc họp nhanh';
    await onStartCall(instantChannelId || activeChannelId || 'ch-general', title);
    setInstantTitle('');
    await loadData();
  };

  const handleJoinByCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!joinCode.trim() || joining) return;
    setJoining(true);
    try {
      await api.joinHuddleByCode(joinCode.trim());
      setJoinCode('');
      onOpenCallRoom();
      await loadData();
    } catch (err: any) {
      showNotice(err?.message || 'Không tìm thấy cuộc họp với mã này');
    } finally {
      setJoining(false);
    }
  };

  const openHistoryDetail = async (id: string) => {
    setDetailOpen(true);
    setDetailLoading(true);
    setDetailRecordings([]);
    setExtractedTasks([]);
    try {
      const [res, recs] = await Promise.all([
        api.getHuddleDetail(id),
        api.getHuddleRecordings(id).catch(() => []),
      ]);
      setDetailHuddle(res.huddle);
      setDetailMessages(res.messages || []);
      setDetailRecordings(Array.isArray(recs) ? recs : []);
    } catch (err: any) {
      showNotice(err?.message || 'Không tải được chi tiết cuộc họp');
      setDetailOpen(false);
    } finally {
      setDetailLoading(false);
    }
  };

  const liveHuddles = useMemo(() => {
    const map = new Map<string, HuddleItem>();
    if (activeHuddle?.active) map.set(activeHuddle.id, activeHuddle);
    for (const h of activeList) {
      if (h.active) map.set(h.id, h);
    }
    return Array.from(map.values());
  }, [activeHuddle, activeList]);

  return (
    <div
      data-testid="meetings-view"
      className="h-full overflow-y-auto studio-canvas p-4 sm:p-6 space-y-6"
    >
      {toast && (
        <div className="fixed top-4 right-4 z-[85] studio-popover rounded-xl px-4 py-2 text-xs font-bold shadow-lg border border-[var(--accent)]/35 text-[var(--accent)]">
          {toast}
        </div>
      )}

      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <EkoAppTileIcon name="meetings" size={38} />
          <div>
            <h1 className="text-lg sm:text-xl font-extrabold">Cuộc họp &amp; Phòng Video</h1>
            <p className="text-xs mt-0.5" style={{ color: 'var(--text-muted)' }}>
              Họp video trực tuyến, trò chuyện trong phòng, ghi hình &amp; đồng bộ biên bản vào EkoDocs.
            </p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-testid="meetings-prejoin-btn"
            onClick={() => {
              const next = !prejoinOpen;
              setPrejoinOpen(next);
              if (next) loadPreviewDevices();
              else stopPreviewMedia();
            }}
            className="px-3 py-1.5 rounded-xl border text-xs font-semibold hover:bg-[var(--bg-hover)] cursor-pointer transition flex items-center gap-1.5"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <Camera className="w-3.5 h-3.5 text-[var(--accent)]" />
            {prejoinOpen ? 'Ẩn kiểm tra thiết bị' : 'Thử Camera & Micro'}
          </button>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent('ekoflow:open-permissions'))}
            className="px-3 py-1.5 rounded-xl border text-xs font-semibold hover:bg-[var(--bg-hover)] cursor-pointer transition flex items-center gap-1.5"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            <ShieldCheck className="w-3.5 h-3.5 text-[var(--accent)]" /> Quyền thiết bị
          </button>
          <button
            type="button"
            onClick={() => onNavigateTab('calendar')}
            className="px-3 py-1.5 rounded-xl border text-xs font-semibold hover:bg-[var(--bg-hover)] cursor-pointer transition"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            Mở Lịch họp
          </button>
        </div>
      </div>

      {prejoinOpen && (
        <section
          data-testid="meetings-prejoin-panel"
          className="studio-card rounded-2xl p-4 grid grid-cols-1 md:grid-cols-12 gap-4 items-center"
        >
          <div className="md:col-span-5 rounded-xl overflow-hidden bg-[#0B1F5C] aspect-video flex items-center justify-center relative">
            {previewCamOn && previewStream ? (
              <video ref={previewVideoRef} autoPlay playsInline muted className="w-full h-full object-cover scale-x-[-1]" />
            ) : (
              <div className="text-center text-[#DBE7FF]/75 text-xs space-y-2 p-4">
                <VideoOff className="w-7 h-7 mx-auto opacity-75" />
                <div>Camera đang tắt</div>
              </div>
            )}
          </div>
          <div className="md:col-span-7 space-y-3 text-xs">
            <div className="font-extrabold text-sm">Kiểm tra phần cứng trước cuộc họp</div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5">
              <div>
                <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>
                  Camera
                </label>
                <select
                  value={selectedPreviewCam}
                  onChange={(e) => setSelectedPreviewCam(e.target.value)}
                  className="studio-input w-full rounded-lg px-2.5 py-1.5"
                >
                  {previewCams.length === 0 ? (
                    <option value="">Chưa thấy camera</option>
                  ) : (
                    previewCams.map((c, idx) => (
                      <option key={c.deviceId || idx} value={c.deviceId}>
                        {c.label || `Camera ${idx + 1}`}
                      </option>
                    ))
                  )}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold mb-1" style={{ color: 'var(--text-muted)' }}>
                  Micro
                </label>
                <select
                  value={selectedPreviewMic}
                  onChange={(e) => setSelectedPreviewMic(e.target.value)}
                  className="studio-input w-full rounded-lg px-2.5 py-1.5"
                >
                  {previewMics.length === 0 ? (
                    <option value="">Chưa thấy micro</option>
                  ) : (
                    previewMics.map((m, idx) => (
                      <option key={m.deviceId || idx} value={m.deviceId}>
                        {m.label || `Micro ${idx + 1}`}
                      </option>
                    ))
                  )}
                </select>
              </div>
            </div>
            <div className="space-y-1">
              <div className="flex justify-between text-[11px]" style={{ color: 'var(--text-muted)' }}>
                <span>Tín hiệu Micro trực tiếp</span>
                <span className="font-num font-bold">{previewMicLevel}%</span>
              </div>
              <div className="h-2 rounded-full bg-[var(--bg-subtle)] overflow-hidden">
                <div
                  className="h-full bg-[#0E9F6E] transition-all duration-75"
                  style={{ width: `${previewMicOn ? Math.max(4, previewMicLevel) : 0}%` }}
                />
              </div>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                onClick={togglePreviewCam}
                className="studio-btn-primary px-3 py-1.5 rounded-lg text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
              >
                <Camera className="w-3.5 h-3.5" /> {previewCamOn ? 'Tắt Camera' : 'Bật thử Camera'}
              </button>
              <button
                type="button"
                onClick={togglePreviewMic}
                className="px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <Mic className="w-3.5 h-3.5" /> {previewMicOn ? 'Dừng thử Micro' : 'Thử Micro'}
              </button>
              <button
                type="button"
                onClick={testSpeakerTone}
                className="px-3 py-1.5 rounded-lg border text-xs font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer"
                style={{ borderColor: 'var(--border-hairline)' }}
              >
                <Volume2 className="w-3.5 h-3.5" /> Thử loa
              </button>
            </div>
          </div>
        </section>
      )}

      {/* Top 3 Meeting Action Cards */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
        {/* Card 1: Instant Call */}
        <form
          onSubmit={handleInstantCall}
          className="studio-card rounded-2xl p-4 space-y-3 flex flex-col justify-between"
        >
          <div className="space-y-2.5">
            <div className="flex items-center gap-2.5">
              <EkoAppTileIcon name="quick-call" size={36} />
              <div>
                <div className="text-sm font-bold">Họp ngay</div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Mở phòng video kèm biên bản tự động
                </div>
              </div>
            </div>
            <input
              data-testid="meetings-instant-title"
              value={instantTitle}
              onChange={(e) => setInstantTitle(e.target.value)}
              placeholder="Tên cuộc họp (vd: Giao ban sáng)..."
              className="studio-input w-full rounded-xl px-3 py-2 text-xs"
            />
            <select
              value={instantChannelId}
              onChange={(e) => setInstantChannelId(e.target.value)}
              className="studio-input w-full rounded-xl px-3 py-1.5 text-xs"
            >
              {channels.filter((c) => c.type !== 'dm').slice(0, 8).map((ch) => (
                <option key={ch.id} value={ch.id}>
                  Gắn vào kênh: #{ch.name}
                </option>
              ))}
            </select>
          </div>
          <button
            type="submit"
            data-testid="meetings-instant-btn"
            className="studio-btn-primary w-full rounded-xl py-2 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Play className="w-3.5 h-3.5" /> Bắt đầu cuộc họp
          </button>
        </form>

        {/* Card 2: Join by Meeting Code */}
        <form
          onSubmit={handleJoinByCode}
          className="studio-card rounded-2xl p-4 space-y-3 flex flex-col justify-between"
        >
          <div className="space-y-2.5">
            <div className="flex items-center gap-2.5">
              <EkoAppTileIcon name="contacts" size={36} />
              <div>
                <div className="text-sm font-bold">Tham gia bằng mã</div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Nhập mã phòng gồm 9 chữ số của đồng đội
                </div>
              </div>
            </div>
            <input
              data-testid="meetings-join-code-input"
              value={joinCode}
              onChange={(e) => setJoinCode(e.target.value)}
              placeholder="Ví dụ: 842-193-506"
              className="studio-input w-full rounded-xl px-3 py-2 text-xs font-num"
            />
          </div>
          <button
            type="submit"
            data-testid="meetings-join-code-btn"
            disabled={!joinCode.trim() || joining}
            className="w-full rounded-xl py-2 text-xs font-bold bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-white disabled:opacity-45 cursor-pointer transition"
          >
            {joining ? 'Đang kết nối...' : 'Vào phòng họp'}
          </button>
        </form>

        {/* Card 3: Schedule Meeting */}
        <div className="studio-card rounded-2xl p-4 space-y-3 flex flex-col justify-between">
          <div className="space-y-2.5">
            <div className="flex items-center gap-2.5">
              <EkoAppTileIcon name="calendar" size={36} />
              <div>
                <div className="text-sm font-bold">Lên lịch cuộc họp</div>
                <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Đặt lịch và tự động nhắc mời các thành viên
                </div>
              </div>
            </div>
            <p className="text-xs leading-relaxed" style={{ color: 'var(--text-secondary)' }}>
              Tạo sự kiện lịch đồng bộ để cả nhóm cùng xem khung giờ họp và mở phòng video chỉ với 1 lần nhấn.
            </p>
          </div>
          <button
            type="button"
            data-testid="meetings-schedule-open-btn"
            onClick={() => {
              setSchedTitle('');
              setSchedDate(todayIso);
              setScheduleOpen(true);
            }}
            className="w-full rounded-xl py-2 text-xs font-bold border hover:bg-[var(--bg-hover)] cursor-pointer transition"
            style={{ borderColor: 'var(--border-hairline)' }}
          >
            + Đặt lịch cuộc họp mới
          </button>
        </div>
      </div>

      {/* Live / Active Meetings */}
      {liveHuddles.length > 0 && (
        <section className="space-y-2.5">
          <div className="text-xs font-extrabold uppercase tracking-wider flex items-center gap-2 text-[var(--status-success-text)]">
            <span className="w-2 h-2 rounded-full bg-[var(--success)] animate-pulse" />
            Phòng họp đang diễn ra ({liveHuddles.length})
          </div>
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {liveHuddles.map((h) => (
              <div
                key={h.id}
                className="studio-card rounded-2xl p-4 flex items-center justify-between gap-3 border-[var(--success)]/40"
              >
                <div className="min-w-0 space-y-1">
                  <div className="text-sm font-extrabold truncate">{h.title}</div>
                  <div className="flex items-center gap-2 text-[11px] font-num" style={{ color: 'var(--text-muted)' }}>
                    <span>Mã: {h.meeting_code || h.id}</span>
                    <span>· {h.participants.length} đang họp</span>
                    <span>· Bắt đầu {formatTimeShort(h.started_at)}</span>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={async () => {
                    await onJoinCall(h.id);
                    onOpenCallRoom();
                  }}
                  className="px-3.5 py-2 rounded-xl bg-[var(--success)] text-white text-xs font-bold shrink-0 cursor-pointer hover:opacity-90"
                >
                  Mở phòng họp
                </button>
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Upcoming Scheduled Meetings + Recent Call History */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-5">
        {/* Upcoming Calendar Events */}
        <section className="studio-card rounded-2xl p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-extrabold flex items-center gap-2">
              <Clock className="w-4 h-4 text-[var(--accent)]" /> Lịch họp tháng {todayIso.slice(5, 7)}
            </h2>
            <span className="text-[11px] font-num" style={{ color: 'var(--text-muted)' }}>
              {upcomingEvents.length} lịch hẹn
            </span>
          </div>

          {upcomingEvents.length === 0 ? (
            <div className="py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              Chưa có cuộc họp nào được đặt lịch trong tháng này.
            </div>
          ) : (
            <div className="space-y-2">
              {upcomingEvents.slice(0, 8).map((ev) => (
                <div
                  key={ev.id}
                  className="rounded-xl border p-3 flex items-center justify-between gap-3 hover:border-[var(--accent)] transition"
                  style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
                >
                  <div className="min-w-0 space-y-0.5">
                    <div className="text-xs font-bold truncate">{ev.title}</div>
                    <div className="text-[11px] font-num" style={{ color: 'var(--text-muted)' }}>
                      {ev.event_date} · {ev.start_time}–{ev.end_time}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => onStartCall(activeChannelId || 'ch-general', ev.title, { calendar_event_id: ev.id })}
                      className="px-2.5 py-1.5 rounded-lg studio-btn-primary text-[11px] flex items-center gap-1 cursor-pointer"
                    >
                      <Video className="w-3 h-3" /> Vào họp
                    </button>
                    <button
                      type="button"
                      onClick={async () => {
                        await api.createMeetingMinutesDoc(ev.id);
                        onNavigateTab('notes');
                      }}
                      className="px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer"
                      style={{ borderColor: 'var(--border-hairline)' }}
                    >
                      Biên bản
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </section>

        <CallHistoryPanel
          currentUserId={currentUserId}
          fallbackChannelId={activeChannelId || 'ch-general'}
          onCallBack={(channelId, title, participantIds) => onStartCall(channelId, title, { participant_ids: participantIds })}
          onJoinCall={onJoinCall}
        />

        {/* Call History & Saved Minutes */}
        <section className="studio-card rounded-2xl p-4 space-y-3" data-testid="meetings-history-list">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-extrabold flex items-center gap-2">
              <History className="w-4 h-4 text-[var(--accent)]" /> Lịch sử cuộc họp &amp; Biên bản
            </h2>
            <span className="text-[11px] font-num" style={{ color: 'var(--text-muted)' }}>
              {historyList.length} cuộc họp
            </span>
          </div>

          {historyList.length === 0 ? (
            <div className="py-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
              Chưa có cuộc họp nào kết thúc. Nhấn &ldquo;Bắt đầu cuộc họp&rdquo; để trải nghiệm ngay.
            </div>
          ) : (
            <div className="space-y-2">
              {historyList.slice(0, 12).map((h) => (
                <div
                  key={h.id}
                  className="rounded-xl border p-3 flex items-center justify-between gap-3 hover:border-[var(--accent)] transition"
                  style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
                >
                  <div className="min-w-0 space-y-1">
                    <div className="text-xs font-bold truncate">{h.title}</div>
                    <div className="flex flex-wrap items-center gap-2 text-[11px] font-num" style={{ color: 'var(--text-muted)' }}>
                      <span>{formatDateShort(h.started_at)}</span>
                      {h.duration_text && <span>· {h.duration_text}</span>}
                      <span className="inline-flex items-center gap-0.5">
                        <Users className="w-3 h-3" /> {h.participants.length}
                      </span>
                      <span className="inline-flex items-center gap-0.5">
                        <MessageSquare className="w-3 h-3" /> {h.message_count || 0} tin nhắn
                      </span>
                    </div>
                  </div>
                  <button
                    type="button"
                    data-testid={`meetings-history-detail-${h.id}`}
                    onClick={() => openHistoryDetail(h.id)}
                    className="px-2.5 py-1.5 rounded-lg border text-[11px] font-semibold hover:bg-[var(--bg-hover)] shrink-0 cursor-pointer flex items-center gap-1"
                    style={{ borderColor: 'var(--border-hairline)' }}
                  >
                    <NotebookPen className="w-3 h-3" /> Ghi chú &amp; Ghi hình
                  </button>
                </div>
              ))}
            </div>
          )}
        </section>
      </div>

      {/* Modal: Schedule New Meeting */}
      <MotionModal open={scheduleOpen} onClose={() => setScheduleOpen(false)} title="Đặt lịch cuộc họp mới" size="md">
        <form
          onSubmit={async (e) => {
            e.preventDefault();
            if (!schedTitle.trim()) return;
            await api.createCalendarEvent({
              title: schedTitle.trim(),
              event_date: schedDate,
              start_time: schedStart,
              end_time: schedEnd,
              event_type: 'meeting',
              room_or_link: 'Phòng họp Video EkoFlow',
              description: schedDesc.trim(),
              attendees: users.filter((u) => u.id !== 'u-ekobot').slice(0, 4).map((u) => u.id),
            });
            setScheduleOpen(false);
            await loadData();
            showNotice('Đã đặt lịch cuộc họp mới');
          }}
          className="space-y-3 text-xs"
        >
          <input
            required
            value={schedTitle}
            onChange={(e) => setSchedTitle(e.target.value)}
            placeholder="Tiêu đề cuộc họp..."
            className="studio-input w-full rounded-xl px-3 py-2 text-xs font-semibold"
          />
          <div className="grid grid-cols-3 gap-2">
            <input
              type="date"
              value={schedDate}
              onChange={(e) => setSchedDate(e.target.value)}
              className="studio-input rounded-xl px-2.5 py-2"
            />
            <input
              type="time"
              value={schedStart}
              onChange={(e) => setSchedStart(e.target.value)}
              className="studio-input rounded-xl px-2.5 py-2"
            />
            <input
              type="time"
              value={schedEnd}
              onChange={(e) => setSchedEnd(e.target.value)}
              className="studio-input rounded-xl px-2.5 py-2"
            />
          </div>
          <textarea
            rows={2}
            value={schedDesc}
            onChange={(e) => setSchedDesc(e.target.value)}
            placeholder="Nội dung chuẩn bị..."
            className="studio-input w-full rounded-xl px-3 py-2"
          />
          <button type="submit" className="studio-btn-primary w-full py-2 rounded-xl text-xs font-bold cursor-pointer">
            Lưu lịch họp
          </button>
        </form>
      </MotionModal>

      {/* Drawer: Meeting History Transcript, Recordings & Notes */}
      <MotionDrawer
        open={detailOpen}
        onClose={() => setDetailOpen(false)}
        title={detailHuddle?.title || 'Chi tiết cuộc họp'}
        subtitle={
          detailHuddle
            ? `Mã phòng: ${detailHuddle.meeting_code || detailHuddle.id}${detailHuddle.duration_text ? ` · Thời lượng ${detailHuddle.duration_text}` : ''}`
            : ''
        }
        width="md"
      >
        {detailLoading ? (
          <div className="py-10 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
            Đang tải nội dung cuộc họp...
          </div>
        ) : detailHuddle ? (
          <div className="space-y-4 text-xs">
            {/* Saved Recordings */}
            {detailRecordings.length > 0 && (
              <div className="space-y-2">
                <div className="font-bold uppercase tracking-wider text-[11px] flex items-center gap-1.5" style={{ color: 'var(--text-muted)' }}>
                  <Film className="w-3.5 h-3.5 text-[var(--accent)]" /> Bản ghi hình ({detailRecordings.length})
                </div>
                {detailRecordings.map((rec) => {
                  const streamUrl = api.getRecordingStreamUrl(rec.id);
                  return (
                    <div
                      key={rec.id}
                      className="rounded-xl border p-2.5 space-y-2"
                      style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
                    >
                      <video controls preload="metadata" src={streamUrl} className="w-full rounded-lg max-h-48 bg-[#07143D]" />
                      <div className="flex items-center justify-between gap-2 text-[11px]" style={{ color: 'var(--text-muted)' }}>
                        <span className="truncate font-num">
                          {rec.file_name} · {formatBytes(rec.size_bytes || 0)}
                        </span>
                        <a
                          href={streamUrl}
                          download={rec.file_name}
                          className="font-bold text-[var(--accent)] flex items-center gap-1 hover:underline shrink-0"
                        >
                          <Download className="w-3 h-3" /> Tải về
                        </a>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="rounded-xl border p-3 space-y-2" style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <div className="font-bold flex items-center gap-1.5 text-[#0B1F5C] dark:text-white">
                    <CheckSquare className="w-3.5 h-3.5 text-[#0052FF]" /> Biến kết luận họp thành Công việc
                  </div>
                  <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                    Tự động trích xuất đầu việc từ ghi chú `- [ ]` hoặc tin nhắn phòng họp và gắn liên kết Biên bản.
                  </div>
                </div>
                <button
                  type="button"
                  data-testid="meeting-extract-actions-btn"
                  disabled={extracting}
                  onClick={async () => {
                    if (!detailHuddle) return;
                    setExtracting(true);
                    try {
                      const res = await api.extractHuddleActions(detailHuddle.id, { post_to_channel: true });
                      setExtractedTasks(res?.created_tasks || []);
                      setToast(`Đã tạo ${(res?.created_tasks || []).length} công việc gắn liên kết Biên bản`);
                      window.setTimeout(() => setToast(null), 2600);
                    } finally {
                      setExtracting(false);
                    }
                  }}
                  className="studio-btn-primary px-3 py-1.5 rounded-lg text-xs font-bold flex items-center gap-1.5 cursor-pointer"
                >
                  <CheckSquare className="w-3.5 h-3.5" />
                  <span>{extracting ? 'Đang trích xuất...' : 'Trích xuất & Giao việc'}</span>
                </button>
              </div>
              {extractedTasks.length > 0 && (
                <div className="space-y-1 pt-1">
                  {extractedTasks.map((t: any) => (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => {
                        setDetailOpen(false);
                        onNavigateTab('tasks');
                      }}
                      className="w-full px-2.5 py-1.5 rounded-lg border bg-[var(--bg-surface-1)] text-left flex items-center justify-between gap-2 hover:border-[#0052FF] cursor-pointer"
                      style={{ borderColor: 'var(--border-subtle)' }}
                    >
                      <span className="font-semibold truncate">✓ {t.title}</span>
                      <span className="text-[10.5px] text-[#0052FF] font-bold shrink-0">Mở EkoTask →</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-bold uppercase tracking-wider text-[11px]" style={{ color: 'var(--text-muted)' }}>
                  Biên bản ghi chú
                </span>
                <button
                  type="button"
                  onClick={() => {
                    setDetailOpen(false);
                    onNavigateTab('notes');
                  }}
                  className="text-[11px] font-bold text-[var(--accent)] flex items-center gap-1 cursor-pointer hover:underline"
                >
                  <FileText className="w-3.5 h-3.5" /> Mở trong EkoDocs
                </button>
              </div>
              <pre
                className="rounded-xl border p-3 whitespace-pre-wrap font-sans leading-relaxed"
                style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-2)' }}
              >
                {detailHuddle.notes_md || 'Chưa có ghi chú trong cuộc họp này.'}
              </pre>
            </div>

            <div className="space-y-2 pt-2 border-t" style={{ borderColor: 'var(--border-hairline)' }}>
              <div className="font-bold uppercase tracking-wider text-[11px]" style={{ color: 'var(--text-muted)' }}>
                Lịch sử trò chuyện trong cuộc họp ({detailMessages.length})
              </div>
              {detailMessages.length === 0 ? (
                <div className="py-4 text-center" style={{ color: 'var(--text-muted)' }}>
                  Không có tin nhắn nào được gửi trong cuộc họp.
                </div>
              ) : (
                <div className="space-y-2">
                  {detailMessages.map((m) => (
                    <div
                      key={m.id}
                      className="rounded-xl border p-2.5 space-y-1"
                      style={{ borderColor: 'var(--border-hairline)', background: 'var(--bg-surface-1)' }}
                    >
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="font-bold">{getUser(m.user_id)?.name || 'Thành viên'}</span>
                        <span className="font-num" style={{ color: 'var(--text-muted)' }}>
                          {formatTimeShort(m.created_at)}
                        </span>
                      </div>
                      <div className="leading-relaxed">{m.content}</div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        ) : null}
      </MotionDrawer>
    </div>
  );
};
