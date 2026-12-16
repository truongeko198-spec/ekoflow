import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  Camera,
  Clock,
  Check,
  CheckCircle2,
  XCircle,
  Bell,
  Flame,
  CalendarDays,
  Download,
  FileCheck2,
  MapPin,
  Plus,
  Settings,
  ShieldCheck,
  Upload,
  Wifi,
} from 'lucide-react';
import { api, formatTimeShort, formatVnd, uploadFilesWithProgress } from '../api';
import { formatDate as fmtDate, formatTime as fmtTime } from '../utils/fmt';
import { MotionModal, StatusBadge } from '../components/ui';
import { vnTodayIso } from '../components/QuickTaskModal';
import { AdminAttendanceSection } from './admin/AdminAttendanceSection';
import type { ApprovalItem, CheckinItem, Department, MyAttendanceContext, NavTab, ReminderItem, TaskItem, TimesheetResponse, User } from '../types';

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

interface AttendanceViewProps {
  currentUser: User | null;
  users: User[];
  departments?: Department[];
  getUser: (id: string | null | undefined) => User | null;
  tasks: TaskItem[];
  approvals: ApprovalItem[];
  checkins: CheckinItem[];
  reminders: ReminderItem[];
  hasPerm: (perm: string) => boolean;
  onToggleCheckin: (mode: string, note?: string) => Promise<void>;
  onRefreshBootstrap?: () => Promise<void> | void;
  onDecideApproval: (id: string, status: 'approved' | 'rejected', comment?: string) => Promise<void>;
  onToggleTaskDone: (task: TaskItem) => Promise<void>;
  onToggleReminder: (id: string) => Promise<void>;
  onNavigateTab: (tab: NavTab) => void;
  onOpenSkill: (key: string) => void;
}

const CELL_STYLE: Record<string, { label: string; bg: string; fg: string }> = {
  ontime: { label: '✓', bg: 'rgba(14,159,110,0.14)', fg: '#0E9F6E' },
  late: { label: 'M', bg: 'rgba(217,119,6,0.16)', fg: '#D97706' },
  early: { label: 'S', bg: 'rgba(220,38,38,0.14)', fg: '#DC2626' },
  ot: { label: 'OT', bg: 'rgba(0,82,255,0.14)', fg: '#0052FF' },
  leave: { label: 'P', bg: 'rgba(11,31,92,0.14)', fg: '#0B1F5C' },
  holiday: { label: 'L', bg: 'rgba(124,58,237,0.14)', fg: '#7C3AED' },
  absent: { label: 'V', bg: 'rgba(220,38,38,0.16)', fg: '#B91C1C' },
  missing_checkout: { label: '?', bg: 'rgba(245,158,11,0.2)', fg: '#B45309' },
};

export const AttendanceView: React.FC<AttendanceViewProps> = ({
  currentUser,
  users,
  departments = [],
  getUser,
  tasks,
  approvals,
  checkins,
  reminders,
  hasPerm,
  onRefreshBootstrap,
  onDecideApproval,
  onToggleTaskDone,
  onToggleReminder,
  onNavigateTab,
  onOpenSkill,
}) => {
  const { t } = useTranslation('attendance');
  const canConfigureAttendance = hasPerm('*') || hasPerm('approval:decide');
  const todayIso = useMemo(() => vnTodayIso(0), []);
  const [subTab, setSubTab] = useState<'today' | 'timesheet' | 'requests' | 'setup'>('today');
  const [now, setNow] = useState(() => new Date());
  const [workMode, setWorkMode] = useState<'onsite' | 'wfh' | 'remote'>('onsite');
  const [checkinNote, setCheckinNote] = useState('');

  // Timesheet Matrix State (Dynamic VN month)
  const [month, setMonth] = useState(() => vnTodayIso(0).slice(0, 7));
  const [timesheet, setTimesheet] = useState<TimesheetResponse | null>(null);
  const [loadingSheet, setLoadingSheet] = useState(false);
  const [sheetError, setSheetError] = useState<string | null>(null);

  // Quick Request State
  const [reqType, setReqType] = useState<'leave' | 'ot' | 'expense'>('leave');
  const [reqTitle, setReqTitle] = useState('');
  const [reqDate, setReqDate] = useState(() => vnTodayIso(0));
  const [reqReason, setReqReason] = useState('');
  const [reqAmount, setReqAmount] = useState('0');
  const [reqFilter, setReqFilter] = useState<'all' | 'pending' | 'approved' | 'rejected'>('all');
  const [reqSubmitting, setReqSubmitting] = useState(false);
  const [rejectingId, setRejectingId] = useState<string | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [decidingId, setDecidingId] = useState<string | null>(null);
  const [myBalance, setMyBalance] = useState<any | null>(null);
  const [myShiftName, setMyShiftName] = useState<string>('');
  const [myAttContext, setMyAttContext] = useState<MyAttendanceContext | null>(null);
  const [attContextMode, setAttContextMode] = useState<'normal' | 'out_of_office' | 'business_trip'>('normal');
  const [checkinPhotoUrl, setCheckinPhotoUrl] = useState('');
  const [checkinBusy, setCheckinBusy] = useState(false);
  const [corrOpen, setCorrOpen] = useState(false);
  const [corrType, setCorrType] = useState<'forgot_checkout' | 'forgot_checkin' | 'both'>('both');
  const [corrDate, setCorrDate] = useState(() => vnTodayIso(0));
  const [corrIn, setCorrIn] = useState('08:30');
  const [corrOut, setCorrOut] = useState('17:30');
  const [corrReason, setCorrReason] = useState('');
  const [corrPreview, setCorrPreview] = useState<any | null>(null);
  const [corrPreviewBusy, setCorrPreviewBusy] = useState(false);
  const [corrError, setCorrError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ text: string; tone: 'ok' | 'err' } | null>(null);

  // Live GPS & Electron Wi-Fi Verification State
  const [gpsPos, setGpsPos] = useState<{ lat: number; lng: number; acc: number } | null>(null);
  const [gpsBusy, setGpsBusy] = useState(false);
  const [gpsErr, setGpsErr] = useState<string | null>(null);
  const [wifiInfo, setWifiInfo] = useState<{ connected: boolean; ssid: string; bssid: string } | null>(null);

  // Selfie Camera Check-in Modal
  const [photoModalOpen, setPhotoModalOpen] = useState(false);
  const [photoStream, setPhotoStream] = useState<MediaStream | null>(null);
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [photoUploading, setPhotoUploading] = useState(false);
  const photoVideoRef = useRef<HTMLVideoElement | null>(null);

  const showBanner = useCallback((text: string, tone: 'ok' | 'err' = 'ok') => {
    setBanner({ text, tone });
    window.setTimeout(() => setBanner(null), 3200);
  }, []);

  const refreshAttContext = useCallback(() => {
    api
      .getLeaveBalances(false)
      .then((rows) => setMyBalance(rows?.[0] || null))
      .catch((err: unknown) => showBanner(err instanceof Error ? err.message : t('errors.loadLeaveBalance'), 'err'));
    api
      .getMyAttendanceGroup()
      .then((ctx: MyAttendanceContext) => {
        setMyAttContext(ctx || null);
        if (ctx?.today?.shift?.name) {
          const sh = ctx.today.shift;
          setMyShiftName(sh.name.includes(sh.start_time) ? sh.name : `${sh.name} (${sh.start_time} – ${sh.end_time})`);
        }
      })
      .catch((err: unknown) => showBanner(err instanceof Error ? err.message : t('errors.loadGroupConfig'), 'err'));
  }, [showBanner, t]);

  useEffect(() => {
    refreshAttContext();
    api
      .getWorkShifts()
      .then((res) => {
        const found = (res?.shifts || []).find((s: any) => s.id === res?.my_shift_id) || res?.shifts?.[0];
        if (found?.name) setMyShiftName((prev) => prev || found.name);
      })
      .catch((err: unknown) => showBanner(err instanceof Error ? err.message : t('errors.loadShifts'), 'err'));
  }, [currentUser?.id, approvals.length, refreshAttContext, showBanner, t]);

  const fetchWifiTelemetry = useCallback(async () => {
    if (!window.ekoflowDesktop?.getWifiInfo) return;
    try {
      const info = await window.ekoflowDesktop.getWifiInfo();
      setWifiInfo(info);
    } catch {}
  }, []);

  const detectGps = useCallback(() => {
    if (!navigator.geolocation) {
      setGpsErr(t('gps.unsupported'));
      return;
    }
    setGpsBusy(true);
    setGpsErr(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGpsBusy(false);
        setGpsPos({
          lat: Number(pos.coords.latitude.toFixed(6)),
          lng: Number(pos.coords.longitude.toFixed(6)),
          acc: Math.round(pos.coords.accuracy || 0),
        });
      },
      (err) => {
        setGpsBusy(false);
        setGpsErr(err?.code === 1 ? t('gps.permissionDenied') : t('gps.unavailable'));
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  }, [t]);

  useEffect(() => {
    fetchWifiTelemetry();
    if (navigator.permissions?.query) {
      navigator.permissions
        .query({ name: 'geolocation' as PermissionName })
        .then((res) => {
          if (res.state === 'granted') detectGps();
        })
        .catch(() => {
          /* Trình duyệt không hỗ trợ Permission API geolocation */
        });
    }
  }, [fetchWifiTelemetry, detectGps]);

  const nearestGpsMatch = useMemo(() => {
    const locs = myAttContext?.group?.gps_locations || [];
    if (!gpsPos || locs.length === 0) return null;
    let best: { name: string; distance: number; radius: number; inside: boolean } | null = null;
    for (const loc of locs) {
      const dist = Math.round(haversineMeters(gpsPos.lat, gpsPos.lng, Number(loc.lat), Number(loc.lng)));
      const radius = Number(loc.radius_m || 300);
      if (!best || dist < best.distance) {
        best = { name: loc.name, distance: dist, radius, inside: dist <= radius };
      }
    }
    return best;
  }, [gpsPos, myAttContext?.group?.gps_locations]);

  const wifiMatched = useMemo(() => {
    const list = myAttContext?.group?.wifi_bssids || [];
    if (!wifiInfo?.connected || !wifiInfo.bssid || list.length === 0) return false;
    return list.some((w) => String(w.bssid || '').trim().toUpperCase() === wifiInfo.bssid.toUpperCase());
  }, [wifiInfo, myAttContext?.group?.wifi_bssids]);

  const stopPhotoCamera = useCallback(() => {
    setPhotoStream((prev) => {
      prev?.getTracks().forEach((t) => {
        try {
          t.stop();
        } catch {}
      });
      return null;
    });
  }, []);

  useEffect(() => {
    const el = photoVideoRef.current;
    if (el && photoStream) {
      el.srcObject = photoStream;
      el.play().catch(() => {
        /* Trình duyệt chặn autoplay preview camera */
      });
    }
  }, [photoStream]);

  useEffect(() => () => stopPhotoCamera(), [stopPhotoCamera]);

  async function openPhotoCaptureModal() {
    setPhotoModalOpen(true);
    setPhotoError(null);
    try {
      if (window.ekoflowDesktop?.requestMediaPermission) {
        await window.ekoflowDesktop.requestMediaPermission('camera').catch(() => {
          /* Tiếp tục xin quyền qua getUserMedia */
        });
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        setPhotoError(t('photoModal.browserUnsupported'));
        return;
      }
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'user', width: { ideal: 720 }, height: { ideal: 540 } } });
      setPhotoStream(stream);
    } catch (err: any) {
      setPhotoError(
        err?.name === 'NotAllowedError'
          ? t('photoModal.permissionDenied')
          : t('photoModal.cameraNotFound'),
      );
    }
  }

  async function captureAndUploadPhoto() {
    const video = photoVideoRef.current;
    if (!video || !video.videoWidth) return;
    setPhotoUploading(true);
    try {
      const canvas = document.createElement('canvas');
      canvas.width = video.videoWidth;
      canvas.height = video.videoHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) return;
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      const blob: Blob | null = await new Promise((resolve) => canvas.toBlob(resolve, 'image/jpeg', 0.88));
      if (!blob) throw new Error(t('photoModal.exportError'));
      const file = new File([blob], `checkin-${todayIso}-${Date.now()}.jpg`, { type: 'image/jpeg' });
      const { promise } = uploadFilesWithProgress([file], { channel_id: null, compressed: true });
      const uploaded = await promise;
      if (uploaded[0]?.url) {
        setCheckinPhotoUrl(uploaded[0].url);
        stopPhotoCamera();
        setPhotoModalOpen(false);
        showBanner(t('photoModal.capturedSuccess'));
      }
    } catch (err: any) {
      setPhotoError(err?.message || t('photoModal.uploadFailed'));
    } finally {
      setPhotoUploading(false);
    }
  }

  async function handleSelectPhotoFile(file: File | null) {
    if (!file) return;
    setPhotoUploading(true);
    try {
      const { promise } = uploadFilesWithProgress([file], { channel_id: null, compressed: true });
      const uploaded = await promise;
      if (uploaded[0]?.url) {
        setCheckinPhotoUrl(uploaded[0].url);
        stopPhotoCamera();
        setPhotoModalOpen(false);
        showBanner(t('photoModal.uploadedSuccess'));
      }
    } catch (err: any) {
      setPhotoError(err?.message || t('photoModal.uploadImageFailed'));
    } finally {
      setPhotoUploading(false);
    }
  }

  async function loadCorrectionPreview(nextType = corrType, nextDate = corrDate, nextIn = corrIn, nextOut = corrOut) {
    setCorrPreviewBusy(true);
    setCorrError(null);
    try {
      const data = await api.previewAttendanceCorrection({
        work_date: nextDate,
        correction_type: nextType,
        requested_check_in: nextType === 'forgot_checkout' ? undefined : nextIn,
        requested_check_out: nextType === 'forgot_checkin' ? undefined : nextOut,
      });
      setCorrPreview(data);
    } catch (err: any) {
      setCorrError(err?.message || t('correction.previewError'));
    } finally {
      setCorrPreviewBusy(false);
    }
  }

  function openCorrectionModal(opts?: { date?: string; type?: 'forgot_checkout' | 'forgot_checkin' | 'both'; checkIn?: string; checkOut?: string }) {
    const nextType = opts?.type || 'both';
    const d = opts?.date || vnTodayIso(0);
    const cin = opts?.checkIn || '08:30';
    const cout = opts?.checkOut || '17:30';
    setCorrType(nextType);
    setCorrDate(d);
    setCorrIn(cin);
    setCorrOut(cout);
    setCorrPreview(null);
    setCorrError(null);
    setCorrOpen(true);
    void loadCorrectionPreview(nextType, d, cin, cout);
  }

  async function handleSubmitCorrection(e: React.FormEvent) {
    e.preventDefault();
    if (!corrReason.trim()) return;
    setCorrError(null);
    try {
      await api.submitAttendanceCorrection({
        work_date: corrDate,
        correction_type: corrType,
        requested_check_in: corrType === 'forgot_checkout' ? undefined : corrIn,
        requested_check_out: corrType === 'forgot_checkin' ? undefined : corrOut,
        reason: corrReason.trim(),
      });
      setCorrReason('');
      setCorrPreview(null);
      setCorrOpen(false);
      showBanner(t('correction.submitSuccess'));
    } catch (err: any) {
      const msg = err?.message || t('correction.submitError');
      setCorrError(msg);
      showBanner(msg, 'err');
    }
  }

  useEffect(() => {
    const id = window.setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);

  const loadTimesheet = async (targetMonth = month) => {
    setLoadingSheet(true);
    setSheetError(null);
    try {
      const data = await api.getAttendanceTimesheet(targetMonth);
      setTimesheet(data);
    } catch (e: any) {
      setSheetError(e?.message || t('timesheet.loadError'));
    } finally {
      setLoadingSheet(false);
    }
  };

  useEffect(() => {
    if (subTab === 'timesheet') {
      loadTimesheet(month);
    }
  }, [subTab, month, currentUser?.id, checkins.length, approvals.length]);

  const openShift = checkins.find((c) => c.user_id === currentUser?.id && !c.checked_out_at);
  const streakDays = openShift?.streak_days || 1;
  const shiftDuration = (() => {
    if (!openShift) return '00:00:00';
    const sec = Math.max(0, Math.floor((now.getTime() - new Date(openShift.checked_in_at).getTime()) / 1000));
    const h = String(Math.floor(sec / 3600)).padStart(2, '0');
    const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
    const s = String(sec % 60).padStart(2, '0');
    return `${h}:${m}:${s}`;
  })();

  const pendingApprovals = approvals.filter((a) => a.status === 'pending');
  const canDecide = hasPerm('approval:decide');

  async function handleSubmitRequest(e: React.FormEvent) {
    e.preventDefault();
    if (!reqTitle.trim() || reqSubmitting) return;
    setReqSubmitting(true);
    try {
      await api.requestApprovalFlow({
        type: reqType,
        title: reqTitle.trim(),
        date_range: reqDate,
        reason: reqReason.trim(),
        amount_vnd: Number(reqAmount) || 0,
        custom_fields:
          reqType === 'leave'
            ? { leave_category: 'Phép năm', leave_days: 1, start_date: reqDate }
            : {},
      });
      setReqTitle('');
      setReqReason('');
      setReqAmount('0');
      showBanner(t('requests.submitSuccess'));
      await onRefreshBootstrap?.();
    } catch (err: any) {
      showBanner(err?.message || t('requests.submitError'), 'err');
    } finally {
      setReqSubmitting(false);
    }
  }

  async function handleQuickDecide(id: string, status: 'approved' | 'rejected', comment?: string) {
    if (decidingId) return;
    setDecidingId(id);
    try {
      await onDecideApproval(id, status, comment);
      setRejectingId(null);
      setRejectReason('');
      showBanner(status === 'approved' ? t('requests.approvedSuccess') : t('requests.rejectedSuccess'));
      await onRefreshBootstrap?.();
    } catch (err: any) {
      showBanner(err?.message || t('requests.decideError'), 'err');
    } finally {
      setDecidingId(null);
    }
  }

  return (
    <div className="h-full flex flex-col overflow-hidden">
      {/* Sub-navigation bar */}
      <div
        className="px-4 sm:px-6 py-2.5 border-b flex flex-wrap items-center justify-between gap-2 shrink-0"
        style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}
      >
        <div className="flex rounded-lg p-0.5 bg-[var(--bg-subtle)] overflow-x-auto no-scrollbar max-w-full">
          <button
            onClick={() => setSubTab('today')}
            data-testid="attendance-tab-today"
            className={`px-3 py-1.5 rounded-md text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
              subTab === 'today' ? 'bg-[var(--bg-card)] shadow-sm text-[#0052FF]' : ''
            }`}
          >
            <Clock className="w-3.5 h-3.5" /> {t('tabs.today')}
          </button>
          <button
            onClick={() => setSubTab('timesheet')}
            data-testid="attendance-tab-timesheet"
            className={`px-3 py-1.5 rounded-md text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
              subTab === 'timesheet' ? 'bg-[var(--bg-card)] shadow-sm text-[#0052FF]' : ''
            }`}
          >
            <CalendarDays className="w-3.5 h-3.5" /> {t('tabs.timesheet')}
          </button>
          <button
            onClick={() => setSubTab('requests')}
            data-testid="attendance-tab-requests"
            className={`px-3 py-1.5 rounded-md text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
              subTab === 'requests' ? 'bg-[var(--bg-card)] shadow-sm text-[#0052FF]' : ''
            }`}
          >
            <FileCheck2 className="w-3.5 h-3.5" /> {t('tabs.requests', { count: pendingApprovals.length })}
          </button>
          {canConfigureAttendance && (
            <button
              onClick={() => setSubTab('setup')}
              data-testid="attendance-tab-setup"
              className={`px-3 py-1.5 rounded-md text-xs font-bold flex items-center gap-1.5 cursor-pointer whitespace-nowrap shrink-0 ${
                subTab === 'setup' ? 'bg-[var(--bg-card)] shadow-sm text-[#0052FF]' : ''
              }`}
            >
              <Settings className="w-3.5 h-3.5" /> {t('tabs.setup')}
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 flex-wrap">
          <span className="text-[11px] font-semibold tabular-nums" style={{ color: 'var(--text-muted)' }}>
            {myAttContext?.group?.name ? `${myAttContext.group.name} · ` : ''}
            {myShiftName || t('header.defaultShiftName')}
            {myBalance ? ` · ${t('header.annualLeaveRemaining', { remaining: myBalance.annual_remaining, total: myBalance.annual_total })}` : ''}
          </span>
          {canConfigureAttendance && subTab !== 'setup' && (
            <button
              type="button"
              onClick={() => setSubTab('setup')}
              className="px-2.5 py-1 rounded-lg border text-[11px] font-semibold hover:bg-[var(--bg-hover)] inline-flex items-center gap-1 cursor-pointer"
              style={{ borderColor: 'var(--border-subtle)', color: 'var(--text-secondary)' }}
            >
              <Settings className="w-3 h-3" strokeWidth={1.75} /> {t('header.configureGroupsShifts')}
            </button>
          )}
          <button
            type="button"
            data-testid="attendance-correction-btn"
            onClick={() => openCorrectionModal()}
            className="px-2.5 py-1 rounded-lg border text-[11px] font-semibold text-[#0052FF] hover:bg-[var(--bg-hover)] cursor-pointer"
            style={{ borderColor: 'var(--border-subtle)' }}
          >
            {t('header.correctionBtn')}
          </button>
        </div>
      </div>

      {banner && (
        <div
          className={`mx-6 mt-2 px-3 py-1.5 rounded-lg text-xs font-semibold ${
            banner.tone === 'err' ? 'bg-[#DC2626]/12 text-[#DC2626]' : 'bg-[#0E9F6E]/15 text-[#0E9F6E]'
          }`}
        >
          {banner.text}
        </div>
      )}

      {corrOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/45" onClick={() => setCorrOpen(false)}>
          <form onSubmit={handleSubmitCorrection} onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-lg rounded-2xl p-5 space-y-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-bold">{t('correction.title')}</h3>
              <div className="flex items-center gap-2">
                {corrPreview?.quota && (
                  <span
                    className="px-2 py-0.5 rounded-full text-[10px] font-bold tabular-nums"
                    style={{
                      background: corrPreview.quota.remaining > 0 ? 'rgba(0,82,255,0.1)' : 'rgba(220,38,38,0.14)',
                      color: corrPreview.quota.remaining > 0 ? '#0052FF' : '#DC2626',
                    }}
                  >
                    {t('correction.quotaRemaining', { remaining: corrPreview.quota.remaining, limit: corrPreview.quota.limit })}
                  </span>
                )}
                <button type="button" onClick={() => setCorrOpen(false)} aria-label={t('photoModal.close')} className="p-1 cursor-pointer">✕</button>
              </div>
            </div>
            <div className="grid grid-cols-3 gap-1.5">
              {[
                { id: 'forgot_checkout', label: t('correction.types.forgotCheckout') },
                { id: 'forgot_checkin', label: t('correction.types.forgotCheckin') },
                { id: 'both', label: t('correction.types.both') },
              ].map((tpl) => (
                <button
                  key={tpl.id}
                  type="button"
                  onClick={() => {
                    const nextType = tpl.id as 'forgot_checkout' | 'forgot_checkin' | 'both';
                    setCorrType(nextType);
                    void loadCorrectionPreview(nextType, corrDate, corrIn, corrOut);
                  }}
                  className={`px-2.5 py-1.5 rounded-xl border text-[11px] font-semibold cursor-pointer ${
                    corrType === tpl.id ? 'bg-[#0052FF]/10 border-[#0052FF] text-[#0052FF]' : ''
                  }`}
                  style={corrType === tpl.id ? undefined : { borderColor: 'var(--border-subtle)' }}
                >
                  {tpl.label}
                </button>
              ))}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
              <div>
                <label className="block text-[11px] font-semibold mb-1">{t('correction.workDate')}</label>
                <input
                  type="date"
                  value={corrDate}
                  onChange={(e) => setCorrDate(e.target.value)}
                  className="studio-input w-full rounded-xl px-2.5 py-1.5 tabular-nums"
                />
              </div>
              {corrType !== 'forgot_checkout' && (
                <div>
                  <label className="block text-[11px] font-semibold mb-1">{t('correction.checkInTime')}</label>
                  <input
                    type="text"
                    value={corrIn}
                    onChange={(e) => setCorrIn(e.target.value)}
                    placeholder="08:30"
                    className="studio-input w-full rounded-xl px-2.5 py-1.5 tabular-nums"
                  />
                </div>
              )}
              {corrType !== 'forgot_checkin' && (
                <div>
                  <label className="block text-[11px] font-semibold mb-1">{t('correction.checkOutTime')}</label>
                  <input
                    type="text"
                    value={corrOut}
                    onChange={(e) => setCorrOut(e.target.value)}
                    placeholder="17:30"
                    className="studio-input w-full rounded-xl px-2.5 py-1.5 tabular-nums"
                  />
                </div>
              )}
            </div>
            {corrPreview && (
              <div className="rounded-xl p-2.5 border text-[11px] space-y-1" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}>
                <div className="flex items-center justify-between">
                  <span className="font-semibold">{t('correction.previewTitle')}</span>
                  <button
                    type="button"
                    onClick={() => loadCorrectionPreview()}
                    disabled={corrPreviewBusy}
                    className="text-[#0052FF] font-semibold hover:underline cursor-pointer"
                  >
                    {corrPreviewBusy ? t('correction.recalculating') : t('correction.recalculate')}
                  </button>
                </div>
                <div className="flex flex-wrap gap-3 tabular-nums" style={{ color: 'var(--text-secondary)' }}>
                  <span>{t('correction.previewIn')} <strong>{corrPreview.requested_check_in || '--'}</strong></span>
                  <span>{t('correction.previewOut')} <strong>{corrPreview.requested_check_out || '--'}</strong></span>
                  <span>{t('correction.previewLate')} <strong>{t('correction.minutesShort', { count: corrPreview.after?.late_minutes ?? 0 })}</strong></span>
                  <span>{t('correction.previewEarly')} <strong>{t('correction.minutesShort', { count: corrPreview.after?.early_leave_minutes ?? 0 })}</strong></span>
                  <span>{t('correction.previewHours')} <strong>{t('correction.hoursShort', { count: corrPreview.after?.worked_hours ?? 0 })}</strong></span>
                </div>
              </div>
            )}
            {corrError && (
              <div className="px-3 py-1.5 rounded-lg bg-[#DC2626]/12 text-[#DC2626] text-[11px] font-semibold">
                {corrError}
              </div>
            )}
            <div>
              <label className="block text-[11px] font-semibold mb-1">{t('correction.reasonLabel')}</label>
              <textarea
                rows={2}
                required
                value={corrReason}
                onChange={(e) => setCorrReason(e.target.value)}
                placeholder={t('correction.reasonPlaceholder')}
                className="studio-input w-full rounded-xl px-3 py-2 resize-none"
              />
            </div>
            <div className="flex justify-between items-center gap-2">
              <button
                type="button"
                onClick={() => loadCorrectionPreview()}
                disabled={corrPreviewBusy}
                className="px-3 py-1.5 rounded-xl border font-semibold cursor-pointer text-[#0052FF]"
                style={{ borderColor: 'var(--border-subtle)' }}
              >
                {corrPreviewBusy ? t('correction.previewing') : t('correction.previewBtn')}
              </button>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => setCorrOpen(false)} className="px-3 py-1.5 rounded-xl border font-semibold cursor-pointer" style={{ borderColor: 'var(--border-subtle)' }}>
                  {t('correction.cancel')}
                </button>
                <button type="submit" className="studio-btn-primary px-3.5 py-1.5 rounded-xl font-semibold cursor-pointer">
                  {t('correction.submit')}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {subTab === 'today' && (
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-5 max-w-[1320px] w-full mx-auto">
          {/* Top Check-in & Team Status Strip */}
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
            <div className="lg:col-span-7 studio-card rounded-xl p-5 flex flex-wrap items-center justify-between gap-4">
              <div className="space-y-2 flex-1 min-w-[240px]">
                <div className="text-[11px] font-bold uppercase tracking-wider text-[#0052FF]">
                  {t('today.title')} · {fmtDate(now, { weekday: 'long', day: '2-digit', month: '2-digit', year: 'numeric' })}
                </div>
                <div className="flex items-baseline gap-3 flex-wrap">
                  <span className="text-3xl font-extrabold font-num" style={{ color: 'var(--text-primary)' }}>
                    {fmtTime(now, { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })}
                  </span>
                  {openShift && (
                    <span className="text-xs font-num font-bold px-2.5 py-1 rounded bg-[#0E9F6E]/12 text-[#0E9F6E]">
                      {t('today.workingDuration', { duration: shiftDuration })}
                    </span>
                  )}
                  <span className="inline-flex items-center gap-1 text-xs font-num font-bold px-2.5 py-1 rounded bg-[#0B1F5C] text-white">
                    <Flame className="w-3.5 h-3.5 text-[#F59E0B]" /> {t('today.streakDays', { count: streakDays })}
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {(['onsite', 'wfh', 'remote'] as const).map((m) => (
                    <button
                      key={m}
                      onClick={() => setWorkMode(m)}
                      className={`px-2.5 py-1 rounded text-[11px] font-bold uppercase cursor-pointer ${
                        workMode === m ? 'bg-[#0052FF] text-white' : 'bg-[var(--bg-subtle)]'
                      }`}
                    >
                      {m === 'onsite' ? t('today.workMode.onsite') : m === 'wfh' ? t('today.workMode.wfh') : t('today.workMode.remote')}
                    </button>
                  ))}
                  <select
                    value={attContextMode}
                    onChange={(e) => setAttContextMode(e.target.value as any)}
                    className="studio-input rounded-lg px-2 py-1 text-[11px]"
                  >
                    <option value="normal">{t('today.contextMode.normal')}</option>
                    <option value="out_of_office">{t('today.contextMode.outOfOffice')}</option>
                    <option value="business_trip">{t('today.contextMode.businessTrip')}</option>
                  </select>
                  <input
                    value={checkinNote}
                    onChange={(e) => setCheckinNote(e.target.value)}
                    placeholder={t('today.shiftNotePlaceholder')}
                    className="studio-input rounded-lg px-2.5 py-1 text-xs flex-1 min-w-[140px]"
                  />
                </div>
                <div className="flex flex-wrap items-center gap-2 pt-1">
                  {myAttContext?.group?.gps_enabled && (
                    <div className="inline-flex items-center gap-1.5">
                      <StatusBadge
                        tone={nearestGpsMatch ? (nearestGpsMatch.inside ? 'success' : 'warning') : 'accent'}
                        icon={<MapPin className="w-3 h-3" />}
                        label={
                          nearestGpsMatch
                            ? nearestGpsMatch.inside
                              ? t('gps.inRange', { distance: nearestGpsMatch.distance })
                              : t('gps.outOfRange', { distance: nearestGpsMatch.distance })
                            : t('gps.pointsCount', { count: myAttContext.group.gps_locations?.length || 0 })
                        }
                      />
                      <button
                        type="button"
                        onClick={detectGps}
                        disabled={gpsBusy}
                        className="px-2 py-0.5 rounded border text-[11px] font-semibold hover:bg-[var(--bg-hover)] cursor-pointer whitespace-nowrap shrink-0"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        {gpsBusy ? t('gps.detecting') : gpsPos ? t('gps.refresh') : t('gps.detect')}
                      </button>
                      {gpsErr && (
                        <button
                          type="button"
                          onClick={() => window.dispatchEvent(new CustomEvent('ekoflow:open-permissions'))}
                          className="px-2 py-0.5 rounded bg-[#DC2626]/10 text-[#DC2626] text-[11px] font-semibold cursor-pointer"
                        >
                          {t('gps.grantPermission', { error: gpsErr })}
                        </button>
                      )}
                    </div>
                  )}
                  {myAttContext?.group?.wifi_enabled && (
                    <StatusBadge
                      tone={wifiMatched ? 'success' : 'accent'}
                      icon={<Wifi className="w-3 h-3" />}
                      label={
                        wifiInfo?.connected
                          ? wifiMatched
                            ? t('wifi.matched', { ssid: wifiInfo.ssid })
                            : t('wifi.connected', { ssid: wifiInfo.ssid || wifiInfo.bssid })
                          : t('wifi.companyWifi')
                      }
                    />
                  )}
                  {myAttContext?.group?.require_photo && (
                    <div className="inline-flex items-center gap-2">
                      <button
                        type="button"
                        data-testid="attendance-capture-photo-btn"
                        onClick={openPhotoCaptureModal}
                        className="px-2.5 py-1 rounded-lg border text-[11px] font-semibold flex items-center gap-1.5 hover:bg-[var(--bg-hover)] cursor-pointer text-[#0052FF]"
                        style={{ borderColor: 'var(--border-subtle)' }}
                      >
                        <Camera className="w-3.5 h-3.5" />
                        {checkinPhotoUrl ? t('today.retakePhoto') : t('today.capturePhotoRequired')}
                      </button>
                      {checkinPhotoUrl && (
                        <img
                          src={checkinPhotoUrl}
                          alt={t('today.photoAlt')}
                          className="w-7 h-7 rounded object-cover border"
                          style={{ borderColor: 'var(--border-subtle)' }}
                        />
                      )}
                    </div>
                  )}
                </div>
              </div>

              <button
                disabled={checkinBusy}
                onClick={async () => {
                  setCheckinBusy(true);
                  try {
                    const res = await api.toggleCheckin({
                      mode: workMode,
                      note: checkinNote,
                      gps_lat: gpsPos?.lat,
                      gps_lng: gpsPos?.lng,
                      gps_accuracy: gpsPos?.acc,
                      wifi_bssid: wifiInfo?.bssid || undefined,
                      photo_url: checkinPhotoUrl || undefined,
                      attendance_context: attContextMode,
                    });
                    setCheckinNote('');
                    setCheckinPhotoUrl('');
                    await onRefreshBootstrap?.();
                    showBanner(res?.action === 'checked_out' ? t('today.checkOutSuccess') : t('today.checkInSuccess'));
                  } catch (err: any) {
                    showBanner(err?.message || t('today.checkInError'), 'err');
                  } finally {
                    setCheckinBusy(false);
                  }
                }}
                data-testid="pulse-checkin-btn"
                className={`rounded-lg px-5 py-2.5 text-xs font-bold cursor-pointer flex items-center gap-2 disabled:opacity-60 ${
                  openShift ? 'bg-[#0B1F5C] text-white' : 'studio-btn-primary'
                }`}
              >
                <Clock className="w-4 h-4" />
                {openShift ? t('today.checkOutBtn') : t('today.checkInBtn')}
              </button>
            </div>

            <div
              className="lg:col-span-5 rounded-xl border p-5 flex flex-col justify-between"
              style={{ background: '#0B1F5C', color: '#FFFFFF', borderColor: '#0B1F5C' }}
            >
              <div className="flex items-center justify-between">
                <span className="text-[11px] font-bold uppercase tracking-wider text-[#29D3B7]">
                  {t('team.title')}
                </span>
                <span className="text-xs font-num">
                  {t('team.workingCount', { active: checkins.filter((c) => !c.checked_out_at).length, total: users.length })}
                </span>
              </div>
              <div className="grid grid-cols-3 gap-2 my-3">
                {users.slice(0, 6).map((u) => {
                  const active = checkins.some((c) => c.user_id === u.id && !c.checked_out_at);
                  return (
                    <div key={u.id} className="rounded-lg bg-white/8 px-2.5 py-2 flex items-center gap-2">
                      <span className={`w-2 h-2 rounded-full shrink-0 ${active ? 'bg-[#29D3B7]' : 'bg-white/30'}`} />
                      <span className="text-[11px] font-semibold truncate">{u.name}</span>
                    </div>
                  );
                })}
              </div>
              <button
                onClick={() => setSubTab('timesheet')}
                className="text-left text-xs font-bold text-[#29D3B7] hover:underline cursor-pointer"
              >
                {t('team.openTimesheetLink')}
              </button>
            </div>
          </div>

          {/* Tasks, Approvals & Reminders */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            <div className="studio-card rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-extrabold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                  {t('cards.tasks.title')}
                </h3>
                <button onClick={() => onNavigateTab('tasks')} className="text-xs font-bold text-[#0052FF] cursor-pointer">
                  {t('cards.tasks.openKanban')}
                </button>
              </div>
              <div className="space-y-2">
                {tasks
                  .filter((t) => t.status !== 'done')
                  .slice(0, 4)
                  .map((task) => (
                    <div key={task.id} className="p-2.5 rounded-lg border flex items-center gap-2.5" style={{ borderColor: 'var(--border-subtle)' }}>
                      <button
                        onClick={() => onToggleTaskDone(task)}
                        className="w-4 h-4 rounded border border-[#0052FF] cursor-pointer shrink-0"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="text-xs font-semibold truncate">{task.title}</div>
                        <div className="text-[10px] font-num" style={{ color: 'var(--text-muted)' }}>
                          {getUser(task.assignee_id)?.name} · {task.due_date || t('cards.tasks.thisWeek')}
                        </div>
                      </div>
                    </div>
                  ))}
              </div>
            </div>

            <div className="studio-card rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-extrabold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                  {t('cards.approvals.title', { count: pendingApprovals.length })}
                </h3>
                <button onClick={() => setSubTab('requests')} className="text-xs font-bold text-[#0052FF] cursor-pointer">
                  {t('cards.approvals.manageBtn')}
                </button>
              </div>
              <div className="space-y-2">
                {approvals.slice(0, 4).map((ap) => (
                  <div key={ap.id} className="p-2.5 rounded-lg border space-y-2" style={{ borderColor: 'var(--border-subtle)' }}>
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="text-xs font-bold">{ap.title}</div>
                        <div className="text-[11px]" style={{ color: 'var(--text-muted)' }}>
                          {getUser(ap.requester_id)?.name} · {ap.date_range || (ap.amount_vnd > 0 ? formatVnd(ap.amount_vnd) : ap.type)}
                        </div>
                      </div>
                      <span
                        className={`text-[10px] font-bold px-1.5 py-0.5 rounded shrink-0 ${
                          ap.status === 'approved'
                            ? 'bg-emerald-500/12 text-[#0E9F6E]'
                            : ap.status === 'rejected'
                            ? 'bg-red-500/12 text-[#DC2626]'
                            : 'bg-amber-500/12 text-[#D97706]'
                        }`}
                      >
                        {ap.status === 'approved'
                          ? t('status.approved')
                          : ap.status === 'rejected'
                          ? t('status.rejected')
                          : ap.status === 'returned'
                          ? t('status.returned')
                          : t('status.pending')}
                      </span>
                    </div>
                    {ap.status === 'pending' && (ap.can_decide ?? (canDecide && ap.requester_id !== currentUser?.id)) && (
                      rejectingId === ap.id ? (
                        <div className="flex gap-1.5 items-center">
                          <input
                            type="text"
                            value={rejectReason}
                            onChange={(e) => setRejectReason(e.target.value)}
                            placeholder={t('actions.rejectReasonPlaceholder')}
                            className="studio-input flex-1 rounded px-2 py-1 text-[11px]"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              setRejectingId(null);
                              setRejectReason('');
                            }}
                            className="px-2 py-1 rounded border text-[11px] cursor-pointer"
                            style={{ borderColor: 'var(--border-subtle)' }}
                          >
                            {t('actions.cancel')}
                          </button>
                          <button
                            type="button"
                            disabled={decidingId === ap.id || !rejectReason.trim()}
                            onClick={() => void handleQuickDecide(ap.id, 'rejected', rejectReason.trim())}
                            className="px-2.5 py-1 rounded bg-[#DC2626] text-white text-[11px] font-bold cursor-pointer disabled:opacity-40"
                          >
                            {t('actions.send')}
                          </button>
                        </div>
                      ) : (
                        <div className="flex gap-1.5">
                          <button
                            type="button"
                            disabled={decidingId === ap.id}
                            onClick={() => void handleQuickDecide(ap.id, 'approved')}
                            className="flex-1 py-1 rounded bg-[#0E9F6E] text-white text-[11px] font-bold cursor-pointer flex items-center justify-center gap-1 disabled:opacity-50"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" /> {t('actions.approve')}
                          </button>
                          <button
                            type="button"
                            disabled={decidingId === ap.id}
                            onClick={() => {
                              setRejectingId(ap.id);
                              setRejectReason('');
                            }}
                            className="flex-1 py-1 rounded border text-[#DC2626] text-[11px] font-bold cursor-pointer flex items-center justify-center gap-1 disabled:opacity-50"
                            style={{ borderColor: 'var(--border-subtle)' }}
                          >
                            <XCircle className="w-3.5 h-3.5" /> {t('actions.reject')}
                          </button>
                        </div>
                      )
                    )}
                  </div>
                ))}
              </div>
            </div>

            <div className="studio-card rounded-xl p-4 space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-xs font-extrabold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                  {t('cards.reminders.title')}
                </h3>
                <button onClick={() => onOpenSkill('remind')} className="text-xs font-bold text-[#0052FF] cursor-pointer">
                  {t('cards.reminders.addBtn')}
                </button>
              </div>
              <div className="space-y-2">
                {reminders.map((r) => (
                  <button
                    key={r.id}
                    onClick={() => onToggleReminder(r.id)}
                    className="w-full p-2.5 rounded-lg border flex items-center gap-2.5 text-left hover:bg-[var(--bg-hover)] cursor-pointer"
                    style={{ borderColor: 'var(--border-subtle)' }}
                  >
                    <span className={`w-4 h-4 rounded border flex items-center justify-center shrink-0 ${r.done ? 'bg-[#0E9F6E] border-[#0E9F6E] text-white' : 'border-[#0052FF]'}`}>
                      {r.done && <Check className="w-3 h-3" />}
                    </span>
                    <div className="min-w-0 flex-1">
                      <div className={`text-xs font-medium truncate ${r.done ? 'line-through opacity-50' : ''}`}>{r.text}</div>
                      <div className="text-[10px] font-num flex items-center gap-1" style={{ color: 'var(--text-muted)' }}>
                        <Bell className="w-3 h-3" /> {formatTimeShort(r.remind_at)}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}

      {subTab === 'timesheet' && (
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <input
                type="month"
                value={month}
                onChange={(e) => setMonth(e.target.value)}
                data-testid="timesheet-month-input"
                className="studio-input rounded-lg px-3 py-1.5 text-xs font-num font-bold"
              />
              {timesheet && (
                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-md text-[11px] font-bold bg-[var(--accent-soft)] text-[#0052FF]">
                  <ShieldCheck className="w-3.5 h-3.5" />
                  {timesheet.canViewAll ? t('timesheet.scopeAll', { count: timesheet.rows.length }) : t('timesheet.scopePersonal')}
                </span>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-3">
              <div className="flex flex-wrap items-center gap-2 text-[11px] font-bold">
                <span className="px-1.5 py-0.5 rounded" style={{ background: CELL_STYLE.ontime.bg, color: CELL_STYLE.ontime.fg }}>{CELL_STYLE.ontime.label} {t('timesheet.legend.ontime')}</span>
                <span className="px-1.5 py-0.5 rounded" style={{ background: CELL_STYLE.late.bg, color: CELL_STYLE.late.fg }}>{CELL_STYLE.late.label} {t('timesheet.legend.late')}</span>
                <span className="px-1.5 py-0.5 rounded" style={{ background: CELL_STYLE.ot.bg, color: CELL_STYLE.ot.fg }}>{CELL_STYLE.ot.label} {t('timesheet.legend.ot')}</span>
                <span className="px-1.5 py-0.5 rounded" style={{ background: CELL_STYLE.leave.bg, color: CELL_STYLE.leave.fg }}>{CELL_STYLE.leave.label} {t('timesheet.legend.leave')}</span>
                <span className="px-1.5 py-0.5 rounded" style={{ background: CELL_STYLE.holiday.bg, color: CELL_STYLE.holiday.fg }}>{CELL_STYLE.holiday.label} {t('timesheet.legend.holiday')}</span>
                <span className="px-1.5 py-0.5 rounded" style={{ background: CELL_STYLE.absent.bg, color: CELL_STYLE.absent.fg }}>{CELL_STYLE.absent.label} {t('timesheet.legend.absent')}</span>
                <span className="px-1.5 py-0.5 rounded" style={{ background: CELL_STYLE.missing_checkout.bg, color: CELL_STYLE.missing_checkout.fg }}>{CELL_STYLE.missing_checkout.label} {t('timesheet.legend.missingCheckout')}</span>
              </div>
              <button
                onClick={async () => {
                  try {
                    await api.downloadAttendanceCsv(month);
                  } catch (err: any) {
                    showBanner(err?.message || t('timesheet.exportError'), 'err');
                  }
                }}
                data-testid="attendance-export-csv"
                className="studio-btn-primary rounded-lg px-3.5 py-1.5 text-xs flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5" /> {t('timesheet.exportCsvBtn')}
              </button>
            </div>
          </div>

          <div className="studio-card rounded-xl overflow-x-auto">
            {sheetError ? (
              <div className="p-8 text-center text-xs text-[#DC2626] space-y-2">
                <div>{sheetError}</div>
                <button onClick={() => loadTimesheet(month)} className="studio-btn-primary rounded-lg px-3 py-1.5 text-xs cursor-pointer">
                  {t('timesheet.retry')}
                </button>
              </div>
            ) : loadingSheet && !timesheet ? (
              <div className="p-8 text-center text-xs" style={{ color: 'var(--text-muted)' }}>
                {t('timesheet.loading', { month })}
              </div>
            ) : timesheet ? (
              <table className="w-full text-left border-collapse text-xs" data-testid="timesheet-table">
                <thead>
                  <tr className="border-b text-[11px] font-bold" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}>
                    <th className="py-2.5 px-3 sticky left-0 z-10 min-w-[170px]" style={{ background: 'var(--bg-sidebar)' }}>{t('timesheet.columns.employee')}</th>
                    <th className="py-2.5 px-2 text-center font-num">{t('timesheet.columns.workDays')}</th>
                    <th className="py-2.5 px-2 text-center font-num">{t('timesheet.columns.lateDays')}</th>
                    <th className="py-2.5 px-2 text-center font-num">{t('timesheet.columns.otMinutes')}</th>
                    <th className="py-2.5 px-2 text-center font-num">{t('timesheet.columns.leaveDays')}</th>
                    <th className="py-2.5 px-2 text-center font-num">{t('timesheet.columns.absentDays')}</th>
                    <th className="py-2.5 px-2 text-center font-num">{t('timesheet.columns.missingCheckout')}</th>
                    <th className="py-2.5 px-2 text-center font-num">{t('timesheet.columns.totalHours')}</th>
                    {timesheet.days.map((d) => (
                      <th
                        key={d.date}
                        className="py-2 px-1 text-center font-num min-w-[30px]"
                        style={{ color: d.isWeekend ? '#DC2626' : 'var(--text-muted)' }}
                      >
                        {String(d.day).padStart(2, '0')}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {timesheet.rows.map((r) => (
                    <tr key={r.user.id} className="border-b hover:bg-[var(--bg-hover)]" style={{ borderColor: 'var(--border-subtle)' }}>
                      <td className="py-2 px-3 sticky left-0 z-10 font-bold" style={{ background: 'var(--bg-card)' }}>
                        <div className="flex items-center gap-2">
                          <span
                            className="w-6 h-6 rounded-full flex items-center justify-center text-white text-[9px] font-bold shrink-0"
                            style={{ background: r.user.avatar_color }}
                          >
                            {r.user.avatar_initials}
                          </span>
                          <div className="min-w-0">
                            <div className="truncate">{r.user.name}</div>
                            <div className="text-[10px] font-normal" style={{ color: 'var(--text-muted)' }}>{r.user.department}</div>
                          </div>
                        </div>
                      </td>
                      <td className="py-2 px-2 text-center font-num font-bold">{r.summary.workDays}</td>
                      <td className="py-2 px-2 text-center font-num text-[#D97706] font-bold">{r.summary.lateDays}</td>
                      <td className="py-2 px-2 text-center font-num text-[#0052FF] font-bold">{r.summary.otMinutes}</td>
                      <td className="py-2 px-2 text-center font-num">{r.summary.leaveDays}</td>
                      <td className="py-2 px-2 text-center font-num text-[#B91C1C] font-bold">{r.summary.absentDays ?? 0}</td>
                      <td className="py-2 px-2 text-center font-num text-[#B45309] font-bold">{r.summary.missingCheckoutDays ?? 0}</td>
                      <td className="py-2 px-2 text-center font-num font-extrabold">{t('timesheet.hoursShort', { count: r.summary.totalHours })}</td>
                      {timesheet.days.map((d) => {
                        const cell = r.cells[d.date];
                        const st = cell ? CELL_STYLE[cell.status] || CELL_STYLE.ontime : null;
                        const canQuickFix = cell?.status === 'missing_checkout' && r.user.id === currentUser?.id;
                        return (
                          <td
                            key={d.date}
                            className="py-1.5 px-0.5 text-center"
                            title={
                              cell
                                ? `${d.date}: ${cell.checkIn}${cell.checkOut ? ` - ${cell.checkOut}` : ''}${cell.punchCount && cell.punchCount > 1 ? ` (${t('timesheet.tooltip.punchCount', { count: cell.punchCount })})` : ''}${cell.lateMinutes ? ` · ${t('timesheet.tooltip.late', { minutes: cell.lateMinutes })}` : ''}${cell.otMinutes ? ` · ${t('timesheet.tooltip.ot', { minutes: cell.otMinutes })}` : ''}${cell.isOffsite ? ` · ${t('timesheet.tooltip.offsite')}` : ''}${cell.note ? ` · ${cell.note}` : ''}`
                                : d.date
                            }
                          >
                            {st ? (
                              canQuickFix ? (
                                <button
                                  type="button"
                                  onClick={() => openCorrectionModal({ date: d.date, type: 'forgot_checkout', checkIn: cell.checkIn || '08:30', checkOut: '17:30' })}
                                  className="inline-flex items-center justify-center w-6 h-6 rounded text-[10px] font-num font-extrabold cursor-pointer ring-1 ring-[#B45309]/40 hover:opacity-80"
                                  style={{ background: st.bg, color: st.fg }}
                                >
                                  {st.label}
                                </button>
                              ) : (
                                <span
                                  className="inline-flex items-center justify-center w-6 h-6 rounded text-[10px] font-num font-extrabold"
                                  style={{ background: st.bg, color: st.fg }}
                                >
                                  {st.label}
                                </span>
                              )
                            ) : (
                              <span className="text-[10px] opacity-25">{d.isWeekend ? '·' : '—'}</span>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : null}
          </div>
        </div>
      )}

      {subTab === 'requests' && (
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 max-w-5xl w-full mx-auto grid grid-cols-1 lg:grid-cols-12 gap-5">
          <form onSubmit={handleSubmitRequest} className="lg:col-span-4 studio-card rounded-xl p-4 space-y-3 h-fit">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-extrabold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                {t('requests.createTitle')}
              </h3>
              <Plus className="w-4 h-4 text-[#0052FF]" />
            </div>
            <select value={reqType} onChange={(e) => setReqType(e.target.value as any)} className="studio-input w-full rounded-lg px-3 py-2 text-xs font-semibold">
              <option value="leave">{t('requests.typesOption.leave')}</option>
              <option value="ot">{t('requests.typesOption.ot')}</option>
              <option value="expense">{t('requests.typesOption.expense')}</option>
            </select>
            <input
              required
              value={reqTitle}
              onChange={(e) => setReqTitle(e.target.value)}
              data-testid="request-title-input"
              placeholder={t('requests.titlePlaceholder')}
              className="studio-input w-full rounded-lg px-3 py-2 text-xs"
            />
            <div className="grid grid-cols-2 gap-2">
              <input
                type="date"
                value={reqDate}
                onChange={(e) => setReqDate(e.target.value)}
                data-testid="request-date-input"
                className="studio-input rounded-lg px-2.5 py-2 text-xs font-num"
              />
              <input
                type="number"
                value={reqAmount}
                onChange={(e) => setReqAmount(e.target.value)}
                placeholder={t('requests.amountPlaceholder')}
                className="studio-input rounded-lg px-2.5 py-2 text-xs font-num"
              />
            </div>
            <textarea
              rows={2}
              value={reqReason}
              onChange={(e) => setReqReason(e.target.value)}
              placeholder={t('requests.reasonPlaceholder')}
              className="studio-input w-full rounded-lg px-3 py-2 text-xs"
            />
            <button type="submit" data-testid="request-submit-btn" className="studio-btn-primary w-full rounded-lg py-2.5 text-xs cursor-pointer">
              {t('requests.submitBtn')}
            </button>
          </form>

          <div className="lg:col-span-8 space-y-3">
            <div className="flex items-center justify-between flex-wrap gap-2">
              <h3 className="text-xs font-extrabold uppercase tracking-wider" style={{ color: 'var(--text-muted)' }}>
                {t('requests.listTitle', { count: approvals.length })}
              </h3>
              <div className="flex gap-1">
                {(['all', 'pending', 'approved', 'rejected'] as const).map((f) => (
                  <button
                    key={f}
                    onClick={() => setReqFilter(f)}
                    className={`px-2.5 py-1 rounded text-[11px] font-bold uppercase cursor-pointer ${
                      reqFilter === f ? 'bg-[#0052FF] text-white' : 'bg-[var(--bg-subtle)]'
                    }`}
                  >
                    {f === 'all'
                      ? t('requests.filters.all')
                      : f === 'pending'
                      ? t('requests.filters.pending')
                      : f === 'approved'
                      ? t('requests.filters.approved')
                      : t('requests.filters.rejected')}
                  </button>
                ))}
              </div>
            </div>

            <div className="space-y-2.5">
              {approvals
                .filter((a) => reqFilter === 'all' || a.status === reqFilter)
                .map((ap) => (
                  <div key={ap.id} className="studio-card rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
                    <div className="space-y-1">
                      <div className="flex items-center gap-2">
                        <span className="px-2 py-0.5 rounded text-[10px] font-bold bg-[var(--bg-subtle)]">
                          {ap.type === 'leave'
                            ? t('requests.typeBadge.leave')
                            : ap.type === 'ot'
                            ? t('requests.typeBadge.ot')
                            : ap.type === 'expense'
                            ? t('requests.typeBadge.expense')
                            : ap.type === 'purchase'
                            ? t('requests.typeBadge.purchase')
                            : ap.type === 'attendance_correction'
                            ? t('requests.typeBadge.attendance_correction')
                            : ap.type}
                        </span>
                        <span className="text-sm font-bold">{ap.title}</span>
                      </div>
                      <div className="text-xs" style={{ color: 'var(--text-muted)' }}>
                        {t('requests.requesterLabel')} <strong>{getUser(ap.requester_id)?.name}</strong> · {t('requests.dateRangeLabel')} <span className="font-num">{ap.date_range || '—'}</span>
                        {ap.amount_vnd > 0 && ` · ${formatVnd(ap.amount_vnd)}`}
                      </div>
                      {ap.reason && <div className="text-xs" style={{ color: 'var(--text-secondary)' }}>{ap.reason}</div>}
                    </div>

                    <div className="flex items-center gap-2">
                      <span
                        className={`px-2.5 py-1 rounded text-[11px] font-bold ${
                          ap.status === 'approved'
                            ? 'bg-emerald-500/12 text-[#0E9F6E]'
                            : ap.status === 'rejected'
                            ? 'bg-red-500/12 text-[#DC2626]'
                            : 'bg-amber-500/12 text-[#D97706]'
                        }`}
                      >
                        {ap.status === 'approved'
                          ? t('status.approved')
                          : ap.status === 'rejected'
                          ? t('status.rejected')
                          : ap.status === 'returned'
                          ? t('status.returned')
                          : t('status.pending')}
                      </span>
                      {ap.status === 'pending' && (ap.can_decide ?? (canDecide && ap.requester_id !== currentUser?.id)) && (
                        rejectingId === ap.id ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={rejectReason}
                              onChange={(e) => setRejectReason(e.target.value)}
                              placeholder={t('actions.rejectReasonPlaceholder')}
                              className="studio-input rounded-lg px-2.5 py-1 text-xs w-40"
                            />
                            <button
                              type="button"
                              onClick={() => {
                                setRejectingId(null);
                                setRejectReason('');
                              }}
                              className="px-2.5 py-1.5 rounded-lg border text-xs cursor-pointer"
                              style={{ borderColor: 'var(--border-subtle)' }}
                            >
                              {t('actions.cancel')}
                            </button>
                            <button
                              type="button"
                              disabled={decidingId === ap.id || !rejectReason.trim()}
                              onClick={() => void handleQuickDecide(ap.id, 'rejected', rejectReason.trim())}
                              className="px-3 py-1.5 rounded-lg bg-[#DC2626] text-white text-xs font-bold cursor-pointer disabled:opacity-40"
                            >
                              {t('actions.confirm')}
                            </button>
                          </div>
                        ) : (
                          <>
                            <button
                              type="button"
                              disabled={decidingId === ap.id}
                              onClick={() => void handleQuickDecide(ap.id, 'approved')}
                              data-testid={`approve-btn-${ap.id}`}
                              className="px-3 py-1.5 rounded-lg bg-[#0E9F6E] text-white text-xs font-bold cursor-pointer disabled:opacity-50"
                            >
                              {t('actions.approve')}
                            </button>
                            <button
                              type="button"
                              disabled={decidingId === ap.id}
                              onClick={() => {
                                setRejectingId(ap.id);
                                setRejectReason('');
                              }}
                              className="px-3 py-1.5 rounded-lg border text-[#DC2626] text-xs font-bold cursor-pointer disabled:opacity-50"
                              style={{ borderColor: 'var(--border-subtle)' }}
                            >
                              {t('actions.reject')}
                            </button>
                          </>
                        )
                      )}
                    </div>
                  </div>
                ))}
            </div>
          </div>
        </div>
      )}
      {subTab === 'setup' && canConfigureAttendance && (
        <div className="flex-1 overflow-y-auto p-4 sm:p-6 max-w-[1320px] w-full mx-auto" data-testid="attendance-setup-panel">
          <AdminAttendanceSection
            users={users}
            departments={departments}
            flash={(msg) => showBanner(msg, 'ok')}
            onChanged={() => {
              refreshAttContext();
              onRefreshBootstrap?.();
            }}
          />
        </div>
      )}

      {/* Selfie Photo Verification Modal */}
      <MotionModal
        open={photoModalOpen}
        onClose={() => {
          stopPhotoCamera();
          setPhotoModalOpen(false);
        }}
        title={t('photoModal.title')}
        size="md"
      >
        <div className="p-4 space-y-3 text-xs">
          <div className="rounded-xl overflow-hidden bg-[#0B1F5C] aspect-video flex items-center justify-center">
            {photoStream ? (
              <video ref={photoVideoRef} autoPlay playsInline muted className="w-full h-full object-cover scale-x-[-1]" />
            ) : (
              <div className="p-6 text-center text-[#DBE7FF]/80 space-y-2">
                <Camera className="w-8 h-8 mx-auto opacity-75" />
                <div>{photoError || t('photoModal.startingCamera')}</div>
              </div>
            )}
          </div>
          {photoError && photoStream && (
            <div className="text-[#DC2626] font-semibold">{photoError}</div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-hover)] font-semibold flex items-center gap-1.5 cursor-pointer">
              <Upload className="w-3.5 h-3.5" /> {t('photoModal.chooseFile')}
              <input
                type="file"
                accept="image/*"
                capture="user"
                className="hidden"
                onChange={(e) => handleSelectPhotoFile(e.target.files?.[0] || null)}
              />
            </label>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  stopPhotoCamera();
                  setPhotoModalOpen(false);
                }}
                className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] font-semibold cursor-pointer"
              >
                {t('photoModal.close')}
              </button>
              <button
                type="button"
                disabled={!photoStream || photoUploading}
                onClick={captureAndUploadPhoto}
                className="studio-btn-primary px-4 py-1.5 rounded-lg font-semibold cursor-pointer disabled:opacity-50"
              >
                {photoUploading ? t('photoModal.uploading') : t('photoModal.captureAndUse')}
              </button>
            </div>
          </div>
        </div>
      </MotionModal>
    </div>
  );
};
