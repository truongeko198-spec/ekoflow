import React, { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  ArrowLeft,
  Calendar,
  Camera,
  Check,
  ChevronDown,
  Clock,
  Globe,
  Info,
  MapPin,
  Plus,
  Trash2,
  Upload,
  Users,
  Wifi,
} from 'lucide-react';
import { api } from '../../api';
import { MotionModal, SectionCard, StatusBadge, StepperRail } from '../../components/ui';
import type {
  AttendanceGpsLocation,
  AttendanceGroup,
  AttendanceHoliday,
  AttendanceRuleCondition,
  AttendanceWifiBssid,
  Department,
  User,
} from '../../types';

interface AttendanceGroupWizardProps {
  initialGroup: AttendanceGroup | null;
  users: User[];
  departments: Department[];
  shifts: any[];
  onCancel: () => void;
  onSaved: (group: AttendanceGroup) => void;
}

export const AttendanceGroupWizard: React.FC<AttendanceGroupWizardProps> = ({
  initialGroup,
  users,
  departments,
  shifts,
  onCancel,
  onSaved,
}) => {
  const { t } = useTranslation('adminAttendanceWizard');
  const [activeStep, setActiveStep] = useState('basic');

  const weekdays = useMemo(
    () => [
      { key: 'mon', label: t('weekdays.mon') },
      { key: 'tue', label: t('weekdays.tue') },
      { key: 'wed', label: t('weekdays.wed') },
      { key: 'thu', label: t('weekdays.thu') },
      { key: 'fri', label: t('weekdays.fri') },
      { key: 'sat', label: t('weekdays.sat') },
      { key: 'sun', label: t('weekdays.sun') },
    ],
    [t],
  );

  const timezones = useMemo(
    () => [
      { value: 'Asia/Ho_Chi_Minh', label: t('timezones.asiaHoChiMinh') },
      { value: 'Asia/Bangkok', label: t('timezones.asiaBangkok') },
      { value: 'Asia/Singapore', label: t('timezones.asiaSingapore') },
      { value: 'Asia/Tokyo', label: t('timezones.asiaTokyo') },
      { value: 'UTC', label: t('timezones.utc') },
    ],
    [t],
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Basic Info
  const defaultHumanOwner =
    users.find((u) => u.id !== 'u-ekobot' && u.role_key === 'admin') ||
    users.find((u) => u.id !== 'u-ekobot') ||
    users[0];
  const [name, setName] = useState(initialGroup?.name || '');
  const [ownerIds, setOwnerIds] = useState<string[]>(
    initialGroup?.owner_ids || (defaultHumanOwner ? [defaultHumanOwner.id] : []),
  );
  const [subOwnerIds, setSubOwnerIds] = useState<string[]>(initialGroup?.sub_owner_ids || []);
  const [timezone, setTimezone] = useState(initialGroup?.timezone || 'Asia/Ho_Chi_Minh');
  const [relocationSync, setRelocationSync] = useState(initialGroup ? initialGroup.relocation_sync : true);
  const [requiredMode, setRequiredMode] = useState<'all' | 'custom' | 'none'>(initialGroup?.required_mode || 'all');
  const [requiredRules, setRequiredRules] = useState<AttendanceRuleCondition[]>(
    initialGroup?.required_rules?.length
      ? initialGroup.required_rules
      : [{ id: 'rule-1', field: 'dept_or_member', operator: 'contains', values: [] }],
  );
  const [optionalMode, setOptionalMode] = useState<'all' | 'custom' | 'none'>(initialGroup?.optional_mode || 'none');
  const [optionalRules, setOptionalRules] = useState<AttendanceRuleCondition[]>(
    initialGroup?.optional_rules?.length
      ? initialGroup.optional_rules
      : [{ id: 'opt-1', field: 'dept_or_member', operator: 'contains', values: [] }],
  );
  const [previewResult, setPreviewResult] = useState<{ required_users: any[]; optional_users: any[]; conflicts: any[] } | null>(null);

  // Shift & Schedule
  const [shiftType, setShiftType] = useState<'fixed' | 'scheduled' | 'free'>(initialGroup?.shift_type || 'fixed');
  const defaultShiftIdInit = initialGroup?.default_shift_id || shifts[0]?.id || 'shift-standard';
  const [defaultShiftId, setDefaultShiftId] = useState<string>(defaultShiftIdInit);
  const [weeklyShifts, setWeeklyShifts] = useState<Record<string, string | null>>(
    initialGroup?.weekly_shifts || {
      mon: defaultShiftIdInit,
      tue: defaultShiftIdInit,
      wed: defaultShiftIdInit,
      thu: defaultShiftIdInit,
      fri: defaultShiftIdInit,
      sat: null,
      sun: null,
    },
  );
  const [autoPublicHolidays, setAutoPublicHolidays] = useState(initialGroup ? initialGroup.auto_public_holidays : true);
  const [holidays, setHolidays] = useState<AttendanceHoliday[]>([]);
  const [holidayModalOpen, setHolidayModalOpen] = useState(false);
  const [specialWorkdays, setSpecialWorkdays] = useState<{ date: string; shift_id?: string | null; reason?: string }[]>(
    initialGroup?.special_workdays || [],
  );
  const [specialOffdays, setSpecialOffdays] = useState<{ date: string; reason?: string }[]>(
    initialGroup?.special_offdays || [],
  );
  const [newSpecialDate, setNewSpecialDate] = useState('');
  const [newSpecialReason, setNewSpecialReason] = useState('');

  // Method (GPS / Wi-Fi / IP)
  const [gpsEnabled, setGpsEnabled] = useState(initialGroup?.gps_enabled ?? true);
  const [gpsLocations, setGpsLocations] = useState<AttendanceGpsLocation[]>(initialGroup?.gps_locations || []);
  const [addingGps, setAddingGps] = useState(false);
  const [gpsDraft, setGpsDraft] = useState({ name: '', address: '', lat: '10.8428', lng: '106.6256', radius_m: '300' });
  const [gpsDetecting, setGpsDetecting] = useState(false);
  const [importGpsOpen, setImportGpsOpen] = useState(false);
  const [importGpsText, setImportGpsText] = useState('');

  const [wifiEnabled, setWifiEnabled] = useState(initialGroup?.wifi_enabled ?? false);
  const [wifiBssids, setWifiBssids] = useState<AttendanceWifiBssid[]>(initialGroup?.wifi_bssids || []);
  const [addingWifi, setAddingWifi] = useState(false);
  const [wifiDraft, setWifiDraft] = useState({ ssid: '', bssid: '' });
  const [wifiDetecting, setWifiDetecting] = useState(false);
  const [importWifiOpen, setImportWifiOpen] = useState(false);
  const [importWifiText, setImportWifiText] = useState('');
  const [showMoreWifi, setShowMoreWifi] = useState(false);
  const [ipRules, setIpRules] = useState<string[]>(initialGroup?.ip_rules || []);
  const [ipDraft, setIpDraft] = useState('');

  // Settings
  const [requirePhoto, setRequirePhoto] = useState(initialGroup?.require_photo ?? false);
  const [allowOffsite, setAllowOffsite] = useState(initialGroup?.allow_offsite ?? true);
  const [maxCorrectionsPerMonth, setMaxCorrectionsPerMonth] = useState<number>(initialGroup?.max_corrections_per_month ?? 3);
  const [otToCompLeave, setOtToCompLeave] = useState<boolean>(Boolean(initialGroup?.ot_to_comp_leave));
  const [otCompRate, setOtCompRate] = useState<number>(Number(initialGroup?.ot_comp_rate ?? 1));
  const [oooPolicy, setOooPolicy] = useState<'no_clock' | 'shift_edges' | 'leave_and_return'>(initialGroup?.ooo_policy || 'no_clock');
  const [businessTripPolicy, setBusinessTripPolicy] = useState<'no_clock' | 'shift_edges' | 'leave_and_return'>(
    initialGroup?.business_trip_policy || 'no_clock',
  );

  const secRefs = useRef<Record<string, HTMLDivElement | null>>({});

  useEffect(() => {
    api
      .getAttendanceHolidays(2026)
      .then((r) => setHolidays(r.holidays || []))
      .catch((err: unknown) => {
        console.warn('Failed to load attendance holidays:', err);
      });
  }, []);

  const internalUsers = useMemo(
    () => users.filter((u) => u.active && u.role_key !== 'guest' && u.id !== 'u-ekobot'),
    [users],
  );

  const shiftById = useMemo(() => {
    const map = new Map<string, any>();
    for (const s of shifts) map.set(s.id, s);
    return map;
  }, [shifts]);

  function scrollToSection(stepId: string) {
    setActiveStep(stepId);
    secRefs.current[stepId]?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  async function runPreview() {
    try {
      const res = await api.previewAttendanceGroupMembers({
        required_mode: requiredMode,
        required_rules: requiredRules,
        optional_mode: optionalMode,
        optional_rules: optionalRules,
        exclude_group_id: initialGroup?.id || null,
      });
      setPreviewResult(res);
    } catch (e: any) {
      setError(e?.message || t('errors.previewFailed'));
    }
  }

  function applyDefaultShiftToWorkdays(newShiftId: string) {
    setDefaultShiftId(newShiftId);
    setWeeklyShifts((prev) => {
      const next = { ...prev };
      for (const wd of ['mon', 'tue', 'wed', 'thu', 'fri']) {
        if (next[wd] !== null) next[wd] = newShiftId;
      }
      return next;
    });
  }

  function addGpsLocation() {
    if (!gpsDraft.name.trim()) return;
    setGpsLocations((prev) => [
      ...prev,
      {
        id: `loc-${Date.now().toString(36)}`,
        name: gpsDraft.name.trim(),
        address: gpsDraft.address.trim(),
        lat: Number(gpsDraft.lat) || 10.8428,
        lng: Number(gpsDraft.lng) || 106.6256,
        radius_m: Number(gpsDraft.radius_m) || 300,
      },
    ]);
    setGpsDraft({ name: '', address: '', lat: '10.8428', lng: '106.6256', radius_m: '300' });
    setAddingGps(false);
  }

  function detectCurrentGpsForDraft() {
    if (!navigator.geolocation) {
      setError(t('errors.gpsUnsupported'));
      return;
    }
    setGpsDetecting(true);
    setError(null);
    navigator.geolocation.getCurrentPosition(
      (pos) => {
        setGpsDetecting(false);
        setGpsDraft((p) => ({
          ...p,
          lat: pos.coords.latitude.toFixed(6),
          lng: pos.coords.longitude.toFixed(6),
        }));
      },
      (err) => {
        setGpsDetecting(false);
        setError(t('errors.gpsFetchFailed', { reason: err.message || t('errors.gpsPermissionDenied') }));
      },
      { enableHighAccuracy: true, timeout: 10000 },
    );
  }

  async function detectCurrentWifiForDraft() {
    if (!window.ekoflowDesktop?.getWifiInfo) {
      setError(t('errors.wifiDesktopOnly'));
      return;
    }
    setWifiDetecting(true);
    setError(null);
    try {
      const info = await window.ekoflowDesktop.getWifiInfo();
      if (!info.connected || !info.bssid) {
        setError(t('errors.wifiNotConnected'));
      } else {
        setWifiDraft({ ssid: info.ssid || t('defaults.officeWifi'), bssid: info.bssid });
      }
    } finally {
      setWifiDetecting(false);
    }
  }

  function handleBatchImportGps() {
    const lines = importGpsText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    const parsed: AttendanceGpsLocation[] = [];
    for (const line of lines) {
      const [lname, lat, lng, rad, addr] = line.split(',').map((s) => s.trim());
      if (lname && !Number.isNaN(Number(lat)) && !Number.isNaN(Number(lng))) {
        parsed.push({
          id: `loc-${Date.now().toString(36)}-${parsed.length}`,
          name: lname,
          lat: Number(lat),
          lng: Number(lng),
          radius_m: Number(rad) || 300,
          address: addr || '',
        });
      }
    }
    if (parsed.length) setGpsLocations((prev) => [...prev, ...parsed]);
    setImportGpsText('');
    setImportGpsOpen(false);
  }

  function addWifiBssid() {
    const b = wifiDraft.bssid.trim().toUpperCase();
    if (!/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(b)) {
      setError(t('errors.invalidBssid'));
      return;
    }
    setError(null);
    setWifiBssids((prev) => [
      ...prev,
      { id: `wifi-${Date.now().toString(36)}`, ssid: wifiDraft.ssid.trim() || t('defaults.officeWifi'), bssid: b },
    ]);
    setWifiDraft({ ssid: '', bssid: '' });
    setAddingWifi(false);
  }

  async function handleBatchImportWifi() {
    const lines = importWifiText.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
    if (initialGroup?.id) {
      try {
        const res = await api.batchImportAttendanceWifi(initialGroup.id, lines);
        setWifiBssids(res.wifi_bssids || []);
        setImportWifiText('');
        setImportWifiOpen(false);
        return;
      } catch (e: any) {
        setError(e?.message || t('errors.batchWifiImportFailed'));
        return;
      }
    }
    const next = [...wifiBssids];
    for (const raw of lines) {
      const parts = raw.split(/[,\t;]/).map((s) => s.trim()).filter(Boolean);
      const ssid = parts.length >= 2 ? parts[0] : t('defaults.officeWifi');
      const bssid = (parts.length >= 2 ? parts[1] : parts[0] || '').toUpperCase();
      if (/^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(bssid)) {
        next.push({ id: `wifi-${Date.now().toString(36)}-${next.length}`, ssid, bssid });
      }
    }
    setWifiBssids(next);
    setWifiEnabled(true);
    setImportWifiText('');
    setImportWifiOpen(false);
  }

  async function handleSubmit() {
    if (!name.trim()) {
      setError(t('errors.missingGroupName'));
      scrollToSection('basic');
      return;
    }
    setSaving(true);
    setError(null);
    const payload = {
      name: name.trim(),
      owner_ids: ownerIds,
      sub_owner_ids: subOwnerIds,
      timezone,
      relocation_sync: relocationSync,
      required_mode: requiredMode,
      required_rules: requiredRules,
      optional_mode: optionalMode,
      optional_rules: optionalRules,
      shift_type: shiftType,
      default_shift_id: defaultShiftId,
      weekly_shifts: weeklyShifts,
      auto_public_holidays: autoPublicHolidays,
      special_workdays: specialWorkdays,
      special_offdays: specialOffdays,
      gps_enabled: gpsEnabled,
      gps_locations: gpsLocations,
      wifi_enabled: wifiEnabled,
      wifi_bssids: wifiBssids,
      ip_rules: ipRules,
      require_photo: requirePhoto,
      allow_offsite: gpsEnabled || wifiEnabled ? allowOffsite : true,
      max_corrections_per_month: Math.max(0, Number(maxCorrectionsPerMonth) || 0),
      ot_to_comp_leave: otToCompLeave,
      ot_comp_rate: Math.max(0.5, Number(otCompRate) || 1),
      ooo_policy: oooPolicy,
      business_trip_policy: businessTripPolicy,
    };
    try {
      const saved = initialGroup
        ? await api.updateAttendanceGroup(initialGroup.id, payload)
        : await api.createAttendanceGroup(payload);
      onSaved(saved);
    } catch (e: any) {
      setError(e?.message || t('errors.saveFailed'));
    } finally {
      setSaving(false);
    }
  }

  const renderConditionBuilder = (
    rules: AttendanceRuleCondition[],
    setRules: React.Dispatch<React.SetStateAction<AttendanceRuleCondition[]>>,
    prefix: string,
  ) => (
    <div className="mt-2.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] p-3.5 space-y-2.5">
      {rules.map((rule, rIdx) => (
        <div key={rule.id || rIdx} className="flex flex-wrap items-center gap-2">
          <select
            value={rule.field}
            onChange={(e) =>
              setRules((prev) => prev.map((r, i) => (i === rIdx ? { ...r, field: e.target.value as any } : r)))
            }
            className="studio-input rounded-lg px-2.5 py-1.5 text-xs min-w-[155px]"
          >
            <option value="dept_or_member">{t('conditions.fields.deptOrMember')}</option>
            <option value="department">{t('conditions.fields.department')}</option>
            <option value="user">{t('conditions.fields.user')}</option>
            <option value="role">{t('conditions.fields.role')}</option>
          </select>

          <select
            value={rule.operator}
            onChange={(e) =>
              setRules((prev) => prev.map((r, i) => (i === rIdx ? { ...r, operator: e.target.value as any } : r)))
            }
            className="studio-input rounded-lg px-2.5 py-1.5 text-xs"
          >
            <option value="contains">{t('conditions.operators.contains')}</option>
            <option value="not_contains">{t('conditions.operators.notContains')}</option>
          </select>

          <div className="flex-1 min-w-[200px] flex flex-wrap items-center gap-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] px-2.5 py-1.5">
            {rule.values.map((val) => {
              const dept = departments.find((d) => d.id === val || d.name === val);
              const usr = internalUsers.find((u) => u.id === val);
              return (
                <span
                  key={val}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-[var(--accent-soft)] text-[var(--accent)] text-[11px] font-semibold"
                >
                  {dept?.name || usr?.name || val}
                  <button
                    type="button"
                    onClick={() =>
                      setRules((prev) =>
                        prev.map((r, i) =>
                          i === rIdx ? { ...r, values: r.values.filter((v) => v !== val) } : r,
                        ),
                      )
                    }
                    className="hover:opacity-75 cursor-pointer"
                  >
                    ×
                  </button>
                </span>
              );
            })}
            <select
              value=""
              data-testid={`${prefix}-rule-select-${rIdx}`}
              onChange={(e) => {
                const picked = e.target.value;
                if (!picked) return;
                setRules((prev) =>
                  prev.map((r, i) =>
                    i === rIdx && !r.values.includes(picked) ? { ...r, values: [...r.values, picked] } : r,
                  ),
                );
              }}
              className="bg-transparent outline-none text-xs text-[var(--text-muted)] min-w-[120px]"
            >
              <option value="">{t('conditions.selectPlaceholder')}</option>
              {departments.map((d) => (
                <option key={d.id} value={d.id}>
                  {t('conditions.departmentPrefix', { name: d.name })}
                </option>
              ))}
              {internalUsers.map((u) => (
                <option key={u.id} value={u.id}>
                  {t('conditions.userPrefix', { name: u.name })}
                </option>
              ))}
            </select>
          </div>

          {rules.length > 1 && (
            <button
              type="button"
              onClick={() => setRules((prev) => prev.filter((_, i) => i !== rIdx))}
              className="p-1.5 rounded-lg text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
              aria-label={t('conditions.removeRuleAria')}
            >
              <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
            </button>
          )}
        </div>
      ))}
      <div className="flex items-center justify-between pt-1">
        <button
          type="button"
          onClick={() =>
            setRules((prev) => [
              ...prev,
              { id: `rule-${Date.now().toString(36)}`, field: 'dept_or_member', operator: 'contains', values: [] },
            ])
          }
          className="text-xs font-semibold text-[var(--accent)] hover:underline flex items-center gap-1 cursor-pointer"
        >
          <Plus className="w-3.5 h-3.5" strokeWidth={1.75} /> {t('conditions.addRule')}
        </button>
        <button
          type="button"
          data-testid="group-preview-members-btn"
          onClick={runPreview}
          className="text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--accent)] flex items-center gap-1 cursor-pointer"
        >
          <Users className="w-3.5 h-3.5" strokeWidth={1.75} /> {t('conditions.previewMembers')}
        </button>
      </div>
    </div>
  );

  return (
    <div className="h-full flex flex-col bg-[var(--bg-workspace)] text-[var(--text-primary)]">
      {/* Sticky Top Header */}
      <div className="px-5 py-3 border-b border-[var(--border-hairline)] bg-[var(--bg-surface-1)] flex items-center justify-between gap-3 shrink-0">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            data-testid="wizard-back-btn"
            onClick={onCancel}
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)] px-2.5 py-1.5 rounded-lg hover:bg-[var(--bg-surface-hover)] cursor-pointer transition"
          >
            <ArrowLeft className="w-4 h-4" strokeWidth={1.75} /> {t('header.back')}
          </button>
          <span className="h-4 w-[1px] bg-[var(--border-hairline)]" />
          <h1 className="text-sm font-bold truncate">
            {initialGroup ? t('header.editTitle', { name: initialGroup.name }) : t('header.createTitle')}
          </h1>
        </div>
        {error && (
          <div className="px-3 py-1 rounded-lg bg-[var(--status-danger-bg)] text-[var(--status-danger-text)] text-xs font-semibold">
            {error}
          </div>
        )}
      </div>

      {/* Main 2-Pane Wizard Body */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-8 py-6">
        <div className="max-w-5xl mx-auto flex flex-col md:flex-row gap-6">
          <StepperRail
            layoutId="attendance-wizard-rail"
            activeId={activeStep}
            onSelect={scrollToSection}
            steps={[
              { id: 'basic', label: t('steps.basic'), completed: Boolean(name.trim()) },
              {
                id: 'shift',
                label: t('steps.shift'),
                badge:
                  shiftType === 'fixed'
                    ? t('steps.shiftBadges.fixed')
                    : shiftType === 'scheduled'
                      ? t('steps.shiftBadges.scheduled')
                      : t('steps.shiftBadges.free'),
              },
              { id: 'method', label: t('steps.method'), badge: (gpsEnabled ? gpsLocations.length : 0) + (wifiEnabled ? wifiBssids.length : 0) },
              { id: 'settings', label: t('steps.settings') },
            ]}
          />

          <div className="flex-1 min-w-0 space-y-5 pb-10">
            {/* STEP 1: BASIC INFO */}
            <div ref={(el) => { secRefs.current.basic = el; }} onMouseEnter={() => setActiveStep('basic')}>
              <SectionCard
                id="sec-basic"
                title={t('basic.title')}
                subtitle={t('basic.subtitle')}
                dataTestId="wizard-section-basic"
              >
                <div className="space-y-4 text-xs">
                  {/* Group Name 0/64 */}
                  <div>
                    <label className="block font-semibold mb-1.5 text-[var(--text-primary)]">
                      {t('basic.groupNameLabel')} <span className="text-[var(--danger)]">*</span>
                    </label>
                    <div className="relative flex items-center">
                      <input
                        type="text"
                        maxLength={64}
                        data-testid="group-name-input"
                        value={name}
                        onChange={(e) => setName(e.target.value)}
                        placeholder={t('basic.groupNamePlaceholder')}
                        className="studio-input w-full rounded-xl px-3 py-2 pr-14"
                      />
                      <span
                        data-testid="group-name-counter"
                        className="absolute right-3 text-[11px] tabular-nums text-[var(--text-muted)]"
                      >
                        {name.length}/64
                      </span>
                    </div>
                  </div>

                  {/* Owners & Sub-owners */}
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <label className="flex items-center gap-1 font-semibold mb-1.5">
                        {t('basic.ownersLabel')}
                        <Info className="w-3.5 h-3.5 text-[var(--text-muted)]" strokeWidth={1.75} />
                      </label>
                      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] p-2 flex flex-wrap gap-1.5 min-h-[38px]">
                        {ownerIds.map((id) => {
                          const u = internalUsers.find((x) => x.id === id);
                          return (
                            <span
                              key={id}
                              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[var(--bg-surface-1)] border border-[var(--border-hairline)] text-[11px] font-semibold"
                            >
                              {u?.name || id}
                              <button
                                type="button"
                                onClick={() => setOwnerIds((p) => p.filter((x) => x !== id))}
                                className="text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                              >
                                ×
                              </button>
                            </span>
                          );
                        })}
                        <select
                          value=""
                          onChange={(e) => {
                            if (e.target.value && !ownerIds.includes(e.target.value)) {
                              setOwnerIds((p) => [...p, e.target.value]);
                            }
                          }}
                          className="bg-transparent outline-none text-[11px] text-[var(--text-muted)]"
                        >
                          <option value="">{t('basic.addOwnerOption')}</option>
                          {internalUsers.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>

                    <div>
                      <label className="flex items-center gap-1 font-semibold mb-1.5">
                        {t('basic.subOwnersLabel')}
                        <Info className="w-3.5 h-3.5 text-[var(--text-muted)]" strokeWidth={1.75} />
                      </label>
                      <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] p-2 flex flex-wrap gap-1.5 min-h-[38px]">
                        {subOwnerIds.map((id) => {
                          const u = internalUsers.find((x) => x.id === id);
                          return (
                            <span
                              key={id}
                              className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full bg-[var(--bg-surface-1)] border border-[var(--border-hairline)] text-[11px] font-semibold"
                            >
                              {u?.name || id}
                              <button
                                type="button"
                                onClick={() => setSubOwnerIds((p) => p.filter((x) => x !== id))}
                                className="text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                              >
                                ×
                              </button>
                            </span>
                          );
                        })}
                        <select
                          value=""
                          onChange={(e) => {
                            if (e.target.value && !subOwnerIds.includes(e.target.value)) {
                              setSubOwnerIds((p) => [...p, e.target.value]);
                            }
                          }}
                          className="bg-transparent outline-none text-[11px] text-[var(--text-muted)]"
                        >
                          <option value="">{t('basic.addSubOwnerOption')}</option>
                          {internalUsers.map((u) => (
                            <option key={u.id} value={u.id}>
                              {u.name}
                            </option>
                          ))}
                        </select>
                      </div>
                    </div>
                  </div>

                  {/* Timezone */}
                  <div>
                    <label className="flex items-center gap-1.5 font-semibold mb-1.5">
                      <Globe className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.75} /> {t('basic.timezoneLabel')}
                    </label>
                    <select
                      value={timezone}
                      onChange={(e) => setTimezone(e.target.value)}
                      className="studio-input w-full rounded-xl px-3 py-2"
                    >
                      {timezones.map((tz) => (
                        <option key={tz.value} value={tz.value}>
                          {tz.label}
                        </option>
                      ))}
                    </select>
                  </div>

                  {/* Relocation synchronization */}
                  <label className="flex items-start gap-2.5 p-3 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] cursor-pointer">
                    <input
                      type="checkbox"
                      checked={relocationSync}
                      onChange={(e) => setRelocationSync(e.target.checked)}
                      className="mt-0.5 accent-[var(--accent)]"
                    />
                    <div>
                      <div className="font-semibold">{t('basic.relocationSyncTitle')}</div>
                      <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                        {t('basic.relocationSyncDesc')}
                      </div>
                    </div>
                  </label>

                  {/* Required Members */}
                  <div>
                    <label className="block font-semibold mb-1.5">{t('basic.requiredMembersLabel')}</label>
                    <div className="flex items-center gap-5">
                      {[
                        { id: 'all', label: t('basic.modes.allStaff') },
                        { id: 'custom', label: t('basic.modes.customRules') },
                        { id: 'none', label: t('basic.modes.none') },
                      ].map((m) => (
                        <label key={m.id} className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="radio"
                            name="required_mode"
                            data-testid={`group-req-mode-${m.id}`}
                            checked={requiredMode === m.id}
                            onChange={() => setRequiredMode(m.id as any)}
                            className="accent-[var(--accent)]"
                          />
                          <span>{m.label}</span>
                        </label>
                      ))}
                    </div>
                    {requiredMode === 'custom' && renderConditionBuilder(requiredRules, setRequiredRules, 'req')}
                  </div>

                  {/* Optional Members */}
                  <div>
                    <label className="block font-semibold mb-1">{t('basic.optionalMembersLabel')}</label>
                    <p className="text-[11px] text-[var(--text-muted)] mb-1.5">
                      {t('basic.optionalMembersDesc')}
                    </p>
                    <div className="flex items-center gap-5">
                      {[
                        { id: 'all', label: t('basic.modes.all') },
                        { id: 'custom', label: t('basic.modes.custom') },
                        { id: 'none', label: t('basic.modes.none') },
                      ].map((m) => (
                        <label key={m.id} className="inline-flex items-center gap-1.5 cursor-pointer">
                          <input
                            type="radio"
                            name="optional_mode"
                            checked={optionalMode === m.id}
                            onChange={() => setOptionalMode(m.id as any)}
                            className="accent-[var(--accent)]"
                          />
                          <span>{m.label}</span>
                        </label>
                      ))}
                    </div>
                    {optionalMode === 'custom' && renderConditionBuilder(optionalRules, setOptionalRules, 'opt')}
                  </div>

                  {previewResult && (
                    <div
                      data-testid="group-preview-result"
                      className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] p-3 space-y-1.5"
                    >
                      <div className="flex items-center justify-between font-semibold">
                        <span>
                          {t('basic.previewSummary', {
                            requiredCount: previewResult.required_users.length,
                            optionalCount: previewResult.optional_users.length,
                          })}
                        </span>
                        {previewResult.conflicts.length > 0 && (
                          <StatusBadge
                            tone="warning"
                            label={t('basic.previewConflictBadge', { count: previewResult.conflicts.length })}
                          />
                        )}
                      </div>
                      {previewResult.conflicts.length > 0 && (
                        <div className="text-[11px] text-[var(--status-warning-text)]">
                          {t('basic.previewConflictNote', {
                            list: previewResult.conflicts.map((c) => `${c.user_name} (${c.existing_group_name})`).join(', '),
                          })}
                        </div>
                      )}
                    </div>
                  )}
                </div>
              </SectionCard>
            </div>

            {/* STEP 2: SHIFT & WORKDAYS */}
            <div ref={(el) => { secRefs.current.shift = el; }} onMouseEnter={() => setActiveStep('shift')}>
              <SectionCard
                id="sec-shift"
                title={t('shift.title')}
                subtitle={t('shift.subtitle')}
                dataTestId="wizard-section-shift"
              >
                <div className="space-y-4 text-xs">
                  {/* Shift type radios */}
                  <div className="space-y-2">
                    <div className="font-semibold">{t('shift.typeLabel')}</div>
                    {[
                      {
                        id: 'fixed',
                        title: t('shift.types.fixedTitle'),
                        desc: t('shift.types.fixedDesc'),
                      },
                      {
                        id: 'scheduled',
                        title: t('shift.types.scheduledTitle'),
                        desc: t('shift.types.scheduledDesc'),
                      },
                      {
                        id: 'free',
                        title: t('shift.types.freeTitle'),
                        desc: t('shift.types.freeDesc'),
                      },
                    ].map((st) => (
                      <label
                        key={st.id}
                        className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer transition ${
                          shiftType === st.id
                            ? 'border-[var(--accent)] bg-[var(--accent-soft)]'
                            : 'border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-hover)]'
                        }`}
                      >
                        <input
                          type="radio"
                          name="shift_type"
                          data-testid={`group-shift-type-${st.id}`}
                          checked={shiftType === st.id}
                          onChange={() => setShiftType(st.id as any)}
                          className="mt-0.5 accent-[var(--accent)]"
                        />
                        <div>
                          <div className="font-bold">{st.title}</div>
                          <div className="text-[11px] text-[var(--text-muted)] mt-0.5">{st.desc}</div>
                        </div>
                      </label>
                    ))}
                  </div>

                  {/* Weekday Shift Table when Fixed */}
                  {shiftType === 'fixed' && (
                    <div className="space-y-2.5 pt-1">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="font-semibold flex items-center gap-1.5">
                          <Clock className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.75} />
                          {t('shift.weeklyTableTitle')}
                        </div>
                        <div className="flex items-center gap-2 text-[11px]">
                          <span className="text-[var(--text-muted)]">{t('shift.quickDefaultShift')}</span>
                          <select
                            value={defaultShiftId}
                            onChange={(e) => applyDefaultShiftToWorkdays(e.target.value)}
                            className="studio-input rounded-lg px-2 py-1 text-[11px] font-semibold"
                          >
                            {shifts.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.name} ({s.start_time} ~ {s.end_time})
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>

                      <div className="rounded-xl border border-[var(--border-hairline)] overflow-hidden">
                        <table className="w-full text-left border-collapse text-xs">
                          <thead>
                            <tr className="bg-[var(--bg-surface-2)] border-b border-[var(--border-hairline)] text-[11px] text-[var(--text-muted)] font-semibold">
                              <th className="py-2.5 px-3 w-10">{t('shift.table.work')}</th>
                              <th className="py-2.5 px-3">{t('shift.table.weekday')}</th>
                              <th className="py-2.5 px-3">{t('shift.table.assignedShift')}</th>
                              <th className="py-2.5 px-3 text-right">{t('shift.table.action')}</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-[var(--border-hairline)]">
                            {weekdays.map((wd) => {
                              const assignedId = weeklyShifts[wd.key] ?? null;
                              const isWorking = Boolean(assignedId);
                              const shObj = assignedId ? shiftById.get(assignedId) : null;
                              return (
                                <tr key={wd.key} className="hover:bg-[var(--bg-surface-hover)]/50">
                                  <td className="py-2.5 px-3">
                                    <input
                                      type="checkbox"
                                      checked={isWorking}
                                      onChange={(e) =>
                                        setWeeklyShifts((prev) => ({
                                          ...prev,
                                          [wd.key]: e.target.checked ? defaultShiftId : null,
                                        }))
                                      }
                                      className="accent-[var(--accent)] cursor-pointer"
                                    />
                                  </td>
                                  <td className="py-2.5 px-3 font-medium">{wd.label}</td>
                                  <td className="py-2.5 px-3 tabular-nums">
                                    {isWorking ? (
                                      <span className="text-[var(--accent)] font-semibold">
                                        {shObj ? `${shObj.name} (${shObj.start_time} ~ ${shObj.end_time})` : t('shift.fallbackStandardShift')}
                                      </span>
                                    ) : (
                                      <span className="text-[var(--text-muted)]">{t('shift.dayOff')}</span>
                                    )}
                                  </td>
                                  <td className="py-2.5 px-3 text-right">
                                    <select
                                      value={assignedId || ''}
                                      onChange={(e) =>
                                        setWeeklyShifts((prev) => ({
                                          ...prev,
                                          [wd.key]: e.target.value || null,
                                        }))
                                      }
                                      className="bg-transparent text-[var(--accent)] font-semibold text-[11px] outline-none cursor-pointer"
                                    >
                                      <option value="">{t('shift.setDayOff')}</option>
                                      {shifts.map((s) => (
                                        <option key={s.id} value={s.id}>
                                          {t('shift.changeShiftOption', { start: s.start_time, end: s.end_time })}
                                        </option>
                                      ))}
                                    </select>
                                  </td>
                                </tr>
                              );
                            })}
                          </tbody>
                        </table>
                      </div>
                    </div>
                  )}

                  {/* Holidays & Special Days */}
                  <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] p-3.5 space-y-3">
                    <label className="flex items-center justify-between gap-2 cursor-pointer">
                      <span className="flex items-center gap-2 font-semibold">
                        <input
                          type="checkbox"
                          checked={autoPublicHolidays}
                          onChange={(e) => setAutoPublicHolidays(e.target.checked)}
                          className="accent-[var(--accent)]"
                        />
                        <span>{t('shift.autoPublicHolidays')}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setHolidayModalOpen(true)}
                        className="text-[11px] font-semibold text-[var(--accent)] hover:underline cursor-pointer"
                      >
                        {t('shift.viewHolidays', { count: holidays.length })}
                      </button>
                    </label>

                    <div className="pt-2 border-t border-[var(--border-hairline)] space-y-2">
                      <div className="font-semibold flex items-center gap-1.5">
                        <Calendar className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.75} />
                        {t('shift.specialDaysTitle')}
                      </div>
                      <div className="flex flex-wrap items-center gap-2">
                        <input
                          type="date"
                          value={newSpecialDate}
                          onChange={(e) => setNewSpecialDate(e.target.value)}
                          className="studio-input rounded-lg px-2.5 py-1.5 text-xs tabular-nums"
                        />
                        <input
                          type="text"
                          value={newSpecialReason}
                          onChange={(e) => setNewSpecialReason(e.target.value)}
                          placeholder={t('shift.specialNotePlaceholder')}
                          className="studio-input flex-1 min-w-[160px] rounded-lg px-2.5 py-1.5 text-xs"
                        />
                        <button
                          type="button"
                          onClick={() => {
                            if (!newSpecialDate) return;
                            setSpecialWorkdays((p) => [
                              ...p,
                              {
                                date: newSpecialDate,
                                shift_id: defaultShiftId,
                                reason: newSpecialReason || t('shift.defaultSpecialWorkdayReason'),
                              },
                            ]);
                            setNewSpecialDate('');
                            setNewSpecialReason('');
                          }}
                          className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-hover)] text-[11px] font-semibold cursor-pointer"
                        >
                          {t('shift.addSpecialWorkday')}
                        </button>
                        <button
                          type="button"
                          onClick={() => {
                            if (!newSpecialDate) return;
                            setSpecialOffdays((p) => [
                              ...p,
                              { date: newSpecialDate, reason: newSpecialReason || t('shift.defaultSpecialOffdayReason') },
                            ]);
                            setNewSpecialDate('');
                            setNewSpecialReason('');
                          }}
                          className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-hover)] text-[11px] font-semibold cursor-pointer"
                        >
                          {t('shift.addSpecialOffday')}
                        </button>
                      </div>

                      {(specialWorkdays.length > 0 || specialOffdays.length > 0) && (
                        <div className="flex flex-wrap gap-1.5 pt-1">
                          {specialWorkdays.map((d, idx) => (
                            <span key={`sw-${idx}`} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--accent-soft)] text-[var(--accent)] text-[11px] font-semibold tabular-nums">
                              {t('shift.specialWorkdayTag', { date: d.date })} {d.reason ? `· ${d.reason}` : ''}
                              <button type="button" onClick={() => setSpecialWorkdays((p) => p.filter((_, i) => i !== idx))} className="cursor-pointer">×</button>
                            </span>
                          ))}
                          {specialOffdays.map((d, idx) => (
                            <span key={`so-${idx}`} className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[var(--status-success-bg)] text-[var(--status-success-text)] text-[11px] font-semibold tabular-nums">
                              {t('shift.specialOffdayTag', { date: d.date })} {d.reason ? `· ${d.reason}` : ''}
                              <button type="button" onClick={() => setSpecialOffdays((p) => p.filter((_, i) => i !== idx))} className="cursor-pointer">×</button>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </SectionCard>
            </div>

            {/* STEP 3: ATTENDANCE METHOD */}
            <div ref={(el) => { secRefs.current.method = el; }} onMouseEnter={() => setActiveStep('method')}>
              <SectionCard
                id="sec-method"
                title={t('method.title')}
                subtitle={t('method.subtitle')}
                dataTestId="wizard-section-method"
              >
                <div className="space-y-4 text-xs">
                  {/* GPS Locations */}
                  <div className="rounded-xl border border-[var(--border-hairline)] p-4 space-y-3">
                    <label className="flex items-center justify-between cursor-pointer">
                      <span className="flex items-center gap-2 font-bold">
                        <input
                          type="checkbox"
                          data-testid="group-gps-toggle"
                          checked={gpsEnabled}
                          onChange={(e) => setGpsEnabled(e.target.checked)}
                          className="accent-[var(--accent)]"
                        />
                        <MapPin className="w-4 h-4 text-[var(--accent)]" strokeWidth={1.75} />
                        {t('method.gps.title')}
                      </span>
                      <StatusBadge tone={gpsEnabled ? 'accent' : 'neutral'} label={t('method.gps.countBadge', { count: gpsLocations.length })} tabular />
                    </label>

                    {gpsEnabled && (
                      <div className="space-y-2.5 pl-5">
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            data-testid="group-add-gps-btn"
                            onClick={() => setAddingGps((v) => !v)}
                            className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" strokeWidth={1.75} /> {t('method.gps.addButton')}
                          </button>
                          <button
                            type="button"
                            onClick={() => setImportGpsOpen(true)}
                            className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                          >
                            <Upload className="w-3.5 h-3.5" strokeWidth={1.75} /> {t('method.gps.batchImportButton')}
                          </button>
                        </div>

                        {addingGps && (
                          <div className="rounded-xl bg-[var(--bg-surface-2)] border border-[var(--border-hairline)] p-3 space-y-2">
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                              <input
                                type="text"
                                placeholder={t('method.gps.namePlaceholder')}
                                value={gpsDraft.name}
                                onChange={(e) => setGpsDraft((p) => ({ ...p, name: e.target.value }))}
                                className="studio-input rounded-lg px-2.5 py-1.5"
                              />
                              <input
                                type="text"
                                placeholder={t('method.gps.addressPlaceholder')}
                                value={gpsDraft.address}
                                onChange={(e) => setGpsDraft((p) => ({ ...p, address: e.target.value }))}
                                className="studio-input rounded-lg px-2.5 py-1.5"
                              />
                            </div>
                            <div className="grid grid-cols-3 gap-2">
                              <input
                                type="text"
                                placeholder={t('method.gps.latPlaceholder')}
                                value={gpsDraft.lat}
                                onChange={(e) => setGpsDraft((p) => ({ ...p, lat: e.target.value }))}
                                className="studio-input rounded-lg px-2.5 py-1.5 tabular-nums"
                              />
                              <input
                                type="text"
                                placeholder={t('method.gps.lngPlaceholder')}
                                value={gpsDraft.lng}
                                onChange={(e) => setGpsDraft((p) => ({ ...p, lng: e.target.value }))}
                                className="studio-input rounded-lg px-2.5 py-1.5 tabular-nums"
                              />
                              <input
                                type="number"
                                placeholder={t('method.gps.radiusPlaceholder')}
                                value={gpsDraft.radius_m}
                                onChange={(e) => setGpsDraft((p) => ({ ...p, radius_m: e.target.value }))}
                                className="studio-input rounded-lg px-2.5 py-1.5 tabular-nums"
                              />
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <button
                                type="button"
                                onClick={detectCurrentGpsForDraft}
                                disabled={gpsDetecting}
                                className="px-2.5 py-1 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-hover)] text-[11px] font-semibold text-[var(--accent)] flex items-center gap-1 cursor-pointer"
                              >
                                <MapPin className="w-3 h-3" /> {gpsDetecting ? t('method.gps.detecting') : t('method.gps.detectCurrent')}
                              </button>
                              <div className="flex justify-end gap-2">
                                <button type="button" onClick={() => setAddingGps(false)} className="px-2.5 py-1 rounded-lg border border-[var(--border-hairline)] cursor-pointer">{t('actions.cancel')}</button>
                                <button type="button" onClick={addGpsLocation} className="studio-btn-primary px-3 py-1 rounded-lg cursor-pointer">{t('method.gps.saveLocation')}</button>
                              </div>
                            </div>
                          </div>
                        )}

                        {gpsLocations.map((loc) => (
                          <div key={loc.id} className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border-hairline)]">
                            <div className="min-w-0">
                              <div className="font-semibold truncate">{loc.name}</div>
                              <div className="text-[11px] text-[var(--text-muted)] tabular-nums truncate">
                                {loc.address ? `${loc.address} · ` : ''}({loc.lat}, {loc.lng}) · {t('method.gps.radiusDisplay', { radius: loc.radius_m })}
                              </div>
                            </div>
                            <button
                              type="button"
                              onClick={() => setGpsLocations((p) => p.filter((x) => x.id !== loc.id))}
                              className="p-1 text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>

                  {/* Wi-Fi BSSID */}
                  <div className="rounded-xl border border-[var(--border-hairline)] p-4 space-y-3">
                    <label className="flex items-center justify-between cursor-pointer">
                      <span className="flex items-center gap-2 font-bold">
                        <input
                          type="checkbox"
                          data-testid="group-wifi-toggle"
                          checked={wifiEnabled}
                          onChange={(e) => setWifiEnabled(e.target.checked)}
                          className="accent-[var(--accent)]"
                        />
                        <Wifi className="w-4 h-4 text-[var(--accent)]" strokeWidth={1.75} />
                        {t('method.wifi.title')}
                      </span>
                      <StatusBadge tone={wifiEnabled ? 'accent' : 'neutral'} label={t('method.wifi.countBadge', { count: wifiBssids.length })} tabular />
                    </label>

                    {wifiEnabled && (
                      <div className="space-y-2.5 pl-5">
                        <div className="flex flex-wrap gap-2">
                          <button
                            type="button"
                            data-testid="group-add-wifi-btn"
                            onClick={() => setAddingWifi((v) => !v)}
                            className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                          >
                            <Plus className="w-3.5 h-3.5" strokeWidth={1.75} /> {t('method.wifi.addButton')}
                          </button>
                          <button
                            type="button"
                            data-testid="group-batch-wifi-btn"
                            onClick={() => setImportWifiOpen(true)}
                            className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                          >
                            <Upload className="w-3.5 h-3.5" strokeWidth={1.75} /> {t('method.wifi.batchImportButton')}
                          </button>
                        </div>

                        {addingWifi && (
                          <div className="rounded-xl bg-[var(--bg-surface-2)] border border-[var(--border-hairline)] p-3 flex flex-wrap items-center gap-2">
                            <input
                              type="text"
                              placeholder={t('method.wifi.ssidPlaceholder')}
                              value={wifiDraft.ssid}
                              onChange={(e) => setWifiDraft((p) => ({ ...p, ssid: e.target.value }))}
                              className="studio-input rounded-lg px-2.5 py-1.5 flex-1 min-w-[140px]"
                            />
                            <input
                              type="text"
                              placeholder={t('method.wifi.bssidPlaceholder')}
                              value={wifiDraft.bssid}
                              onChange={(e) => setWifiDraft((p) => ({ ...p, bssid: e.target.value }))}
                              className="studio-input rounded-lg px-2.5 py-1.5 flex-1 min-w-[180px] tabular-nums"
                            />
                            <button
                              type="button"
                              onClick={detectCurrentWifiForDraft}
                              disabled={wifiDetecting}
                              className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-hover)] text-[11px] font-semibold text-[var(--accent)] flex items-center gap-1 cursor-pointer"
                            >
                              <Wifi className="w-3 h-3" /> {wifiDetecting ? t('method.wifi.detecting') : t('method.wifi.detectCurrent')}
                            </button>
                            <button type="button" onClick={addWifiBssid} className="studio-btn-primary px-3 py-1.5 rounded-lg cursor-pointer">
                              {t('method.wifi.saveBssid')}
                            </button>
                          </div>
                        )}

                        {wifiBssids.map((w) => (
                          <div key={w.id} className="flex items-center justify-between gap-2 px-3 py-2 rounded-lg bg-[var(--bg-surface-2)] border border-[var(--border-hairline)]">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="font-semibold truncate">{w.ssid}</span>
                              <span className="text-[11px] font-mono tabular-nums text-[var(--text-muted)]">{w.bssid}</span>
                            </div>
                            <button
                              type="button"
                              onClick={() => setWifiBssids((p) => p.filter((x) => x.id !== w.id))}
                              className="p-1 text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                            >
                              <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                            </button>
                          </div>
                        ))}
                      </div>
                    )}

                    <div className="pt-1 pl-5">
                      <button
                        type="button"
                        onClick={() => setShowMoreWifi((v) => !v)}
                        className="text-[11px] font-semibold text-[var(--accent)] flex items-center gap-1 cursor-pointer"
                      >
                        {t('method.wifi.additionalMethods')} <ChevronDown className={`w-3.5 h-3.5 transition-transform ${showMoreWifi ? 'rotate-180' : ''}`} />
                      </button>
                      {showMoreWifi && (
                        <div className="mt-2 flex flex-wrap items-center gap-2">
                          <input
                            type="text"
                            placeholder={t('method.wifi.ipPlaceholder')}
                            value={ipDraft}
                            onChange={(e) => setIpDraft(e.target.value)}
                            className="studio-input rounded-lg px-2.5 py-1 text-xs tabular-nums"
                          />
                          <button
                            type="button"
                            onClick={() => {
                              if (ipDraft.trim()) {
                                setIpRules((p) => [...p, ipDraft.trim()]);
                                setIpDraft('');
                              }
                            }}
                            className="px-2.5 py-1 rounded-lg border border-[var(--border-hairline)] text-xs font-semibold cursor-pointer"
                          >
                            {t('method.wifi.addIp')}
                          </button>
                          {ipRules.map((ip, i) => (
                            <span key={i} className="px-2 py-0.5 rounded bg-[var(--bg-surface-2)] text-[11px] tabular-nums">
                              {ip} <button type="button" onClick={() => setIpRules((p) => p.filter((_, idx) => idx !== i))} className="ml-1 cursor-pointer">×</button>
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </SectionCard>
            </div>

            {/* STEP 4: ATTENDANCE SETTINGS */}
            <div ref={(el) => { secRefs.current.settings = el; }} onMouseEnter={() => setActiveStep('settings')}>
              <SectionCard
                id="sec-settings"
                title={t('settings.title')}
                subtitle={t('settings.subtitle')}
                dataTestId="wizard-section-settings"
              >
                <div className="space-y-4 text-xs">
                  <label className="flex items-start gap-2.5 p-3 rounded-xl border border-[var(--border-hairline)] cursor-pointer">
                    <input
                      type="checkbox"
                      data-testid="group-require-photo-toggle"
                      checked={requirePhoto}
                      onChange={(e) => setRequirePhoto(e.target.checked)}
                      className="mt-0.5 accent-[var(--accent)]"
                    />
                    <div>
                      <div className="font-semibold flex items-center gap-1.5">
                        <Camera className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.75} />
                        {t('settings.requirePhotoTitle')}
                      </div>
                      <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                        {t('settings.requirePhotoDesc')}
                      </div>
                    </div>
                  </label>

                  <label
                    className={`flex items-start gap-2.5 p-3 rounded-xl border border-[var(--border-hairline)] ${
                      !gpsEnabled && !wifiEnabled ? 'opacity-55 cursor-not-allowed' : 'cursor-pointer'
                    }`}
                  >
                    <input
                      type="checkbox"
                      data-testid="group-allow-offsite-toggle"
                      disabled={!gpsEnabled && !wifiEnabled}
                      checked={allowOffsite}
                      onChange={(e) => setAllowOffsite(e.target.checked)}
                      className="mt-0.5 accent-[var(--accent)]"
                    />
                    <div>
                      <div className="font-semibold">{t('settings.allowOffsiteTitle')}</div>
                      <div className="text-[11px] text-[var(--text-muted)] mt-0.5">
                        {!gpsEnabled && !wifiEnabled
                          ? t('settings.allowOffsiteDisabledDesc')
                          : t('settings.allowOffsiteDesc')}
                      </div>
                    </div>
                  </label>

                  {/* Correction Quota & OT to Comp Leave */}
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] p-3.5 space-y-1.5">
                      <label className="block font-semibold">{t('settings.maxCorrectionsTitle')}</label>
                      <input
                        type="number"
                        min={0}
                        max={31}
                        data-testid="group-max-corrections-input"
                        value={maxCorrectionsPerMonth}
                        onChange={(e) => setMaxCorrectionsPerMonth(Math.max(0, Number(e.target.value) || 0))}
                        className="studio-input w-full rounded-lg px-2.5 py-1.5 tabular-nums"
                      />
                      <div className="text-[11px] text-[var(--text-muted)]">{t('settings.maxCorrectionsHint')}</div>
                    </div>

                    <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] p-3.5 space-y-2">
                      <label className="flex items-start gap-2 cursor-pointer">
                        <input
                          type="checkbox"
                          data-testid="group-ot-comp-toggle"
                          checked={otToCompLeave}
                          onChange={(e) => setOtToCompLeave(e.target.checked)}
                          className="mt-0.5 accent-[var(--accent)]"
                        />
                        <div>
                          <div className="font-semibold">{t('settings.otToCompTitle')}</div>
                          <div className="text-[11px] text-[var(--text-muted)]">{t('settings.otToCompDesc')}</div>
                        </div>
                      </label>
                      {otToCompLeave && (
                        <div className="flex items-center gap-2 pl-5">
                          <span className="text-[11px] text-[var(--text-muted)]">{t('settings.otCompRateLabel')}</span>
                          <input
                            type="number"
                            step="0.5"
                            min="0.5"
                            max="3"
                            value={otCompRate}
                            onChange={(e) => setOtCompRate(Number(e.target.value) || 1)}
                            className="studio-input w-20 rounded-lg px-2 py-1 tabular-nums text-xs"
                          />
                          <span className="text-[11px] text-[var(--text-muted)]">{t('settings.otCompRateUnit')}</span>
                        </div>
                      )}
                    </div>
                  </div>

                  {/* Out-of-office attendance */}
                  <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] p-3.5 space-y-2">
                    <div className="font-semibold">{t('settings.oooPolicyTitle')}</div>
                    {[
                      { id: 'no_clock', label: t('settings.oooPolicies.noClock') },
                      { id: 'shift_edges', label: t('settings.oooPolicies.shiftEdges') },
                      { id: 'leave_and_return', label: t('settings.oooPolicies.leaveAndReturn') },
                    ].map((opt) => (
                      <label key={opt.id} className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="radio"
                          name="ooo_policy"
                          checked={oooPolicy === opt.id}
                          onChange={() => setOooPolicy(opt.id as any)}
                          className="accent-[var(--accent)]"
                        />
                        <span>{opt.label}</span>
                      </label>
                    ))}
                  </div>

                  {/* Business trip attendance */}
                  <div className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] p-3.5 space-y-2">
                    <div className="font-semibold">{t('settings.businessTripPolicyTitle')}</div>
                    {[
                      { id: 'no_clock', label: t('settings.businessTripPolicies.noClock') },
                      { id: 'shift_edges', label: t('settings.businessTripPolicies.shiftEdges') },
                      { id: 'leave_and_return', label: t('settings.businessTripPolicies.leaveAndReturn') },
                    ].map((opt) => (
                      <label key={opt.id} className="flex items-center gap-2 cursor-pointer">
                        <input
                          type="radio"
                          name="business_trip_policy"
                          checked={businessTripPolicy === opt.id}
                          onChange={() => setBusinessTripPolicy(opt.id as any)}
                          className="accent-[var(--accent)]"
                        />
                        <span>{opt.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
              </SectionCard>
            </div>
          </div>
        </div>
      </div>

      {/* Sticky Footer Confirm / Cancel */}
      <div className="px-6 py-3.5 border-t border-[var(--border-hairline)] bg-[var(--bg-surface-1)] flex items-center justify-between gap-3 shrink-0">
        <div className="text-[11px] text-[var(--text-muted)]">
          {t('footer.notice')}
        </div>
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            onClick={onCancel}
            className="px-4 py-2 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold cursor-pointer"
          >
            {t('footer.cancel')}
          </button>
          <button
            type="button"
            disabled={saving}
            data-testid="group-save-confirm-btn"
            onClick={handleSubmit}
            className="studio-btn-primary px-5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer disabled:opacity-60"
          >
            <Check className="w-3.5 h-3.5" strokeWidth={2} />
            {saving ? t('footer.saving') : t('footer.confirmSave')}
          </button>
        </div>
      </div>

      {/* Modals for Holidays & Batch Import */}
      <MotionModal open={holidayModalOpen} onClose={() => setHolidayModalOpen(false)} title={t('modals.holidays.title')} size="md">
        <div className="p-5 space-y-2 text-xs">
          {holidays.map((h) => (
            <div key={h.date} className="flex items-center justify-between py-2 px-3 rounded-lg bg-[var(--bg-surface-2)]">
              <span className="font-semibold">{h.name}</span>
              <span className="tabular-nums text-[var(--accent)] font-semibold">{h.date}</span>
            </div>
          ))}
        </div>
      </MotionModal>

      <MotionModal
        open={importGpsOpen}
        onClose={() => setImportGpsOpen(false)}
        title={t('modals.importGps.title')}
        size="md"
        footer={
          <>
            <button type="button" onClick={() => setImportGpsOpen(false)} className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] text-xs cursor-pointer">{t('actions.cancel')}</button>
            <button type="button" onClick={handleBatchImportGps} className="studio-btn-primary px-3.5 py-1.5 rounded-lg text-xs cursor-pointer">{t('modals.importGps.confirm')}</button>
          </>
        }
      >
        <div className="p-5 space-y-2 text-xs">
          <p className="text-[var(--text-muted)]">{t('modals.importGps.hintPrefix')} <code>{t('modals.importGps.formatExample')}</code></p>
          <textarea
            rows={5}
            value={importGpsText}
            onChange={(e) => setImportGpsText(e.target.value)}
            placeholder={t('modals.importGps.placeholder')}
            className="studio-input w-full rounded-xl p-2.5 text-xs font-mono"
          />
        </div>
      </MotionModal>

      <MotionModal
        open={importWifiOpen}
        onClose={() => setImportWifiOpen(false)}
        title={t('modals.importWifi.title')}
        size="md"
        footer={
          <>
            <button type="button" onClick={() => setImportWifiOpen(false)} className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] text-xs cursor-pointer">{t('actions.cancel')}</button>
            <button type="button" data-testid="batch-wifi-confirm-btn" onClick={handleBatchImportWifi} className="studio-btn-primary px-3.5 py-1.5 rounded-lg text-xs cursor-pointer">{t('modals.importWifi.confirm')}</button>
          </>
        }
      >
        <div className="p-5 space-y-2 text-xs">
          <p className="text-[var(--text-muted)]">{t('modals.importWifi.hintBefore')} <code>{t('modals.importWifi.formatExample')}</code> {t('modals.importWifi.hintAfter')}</p>
          <textarea
            rows={5}
            data-testid="batch-wifi-textarea"
            value={importWifiText}
            onChange={(e) => setImportWifiText(e.target.value)}
            placeholder={'EkoTech-Tang2,11:22:33:44:55:66\nEkoTech-Studio,AA:11:BB:22:CC:33'}
            className="studio-input w-full rounded-xl p-2.5 text-xs font-mono"
          />
        </div>
      </MotionModal>
    </div>
  );
};
