import React, { useEffect, useMemo, useState } from 'react';
import { CalendarDays, Clock, Edit3, MapPin, Plus, ShieldCheck, Trash2, Users, Wifi } from 'lucide-react';
import { api } from '../../api';
import { ConfirmDialog, EmptyState, MotionModal, SectionCard, SegmentedTabs, StatusBadge } from '../../components/ui';
import { vnTodayIso } from '../../components/QuickTaskModal';
import { AttendanceGroupWizard } from './AttendanceGroupWizard';
import type { AttendanceGroup, Department, User } from '../../types';

interface AdminAttendanceSectionProps {
  users: User[];
  departments: Department[];
  flash: (msg: string) => void;
  onChanged?: () => void;
}

export const AdminAttendanceSection: React.FC<AdminAttendanceSectionProps> = ({ users, departments, flash, onChanged }) => {
  const [subTab, setSubTab] = useState<'groups' | 'shifts' | 'roster' | 'leave_types' | 'offsite'>('groups');
  const [groups, setGroups] = useState<AttendanceGroup[]>([]);
  const [shifts, setShifts] = useState<any[]>([]);
  const [leaveTypes, setLeaveTypes] = useState<any[]>([]);
  const [offsiteItems, setOffsiteItems] = useState<any[]>([]);
  const [offsiteMonth, setOffsiteMonth] = useState(() => vnTodayIso(0).slice(0, 7));
  const [leaveBusy, setLeaveBusy] = useState(false);
  const [wizardOpen, setWizardOpen] = useState(false);
  const [editingGroup, setEditingGroup] = useState<AttendanceGroup | null>(null);
  const [deletingGroup, setDeletingGroup] = useState<AttendanceGroup | null>(null);

  // Shift Library modal (Create + Edit + Delete)
  const [shiftModalOpen, setShiftModalOpen] = useState(false);
  const [editingShiftId, setEditingShiftId] = useState<string | null>(null);
  const [deletingShift, setDeletingShift] = useState<any | null>(null);
  const [shiftForm, setShiftForm] = useState({
    name: '',
    start_time: '08:30',
    end_time: '17:30',
    grace_minutes: '10',
    early_grace_minutes: '0',
    lunch_minutes: '60',
    is_flexible: false,
    overnight: false,
  });

  // Roster state (dynamic current Vietnam month + search/filter/pagination)
  const [rosterGroupId, setRosterGroupId] = useState('');
  const [rosterMonth, setRosterMonth] = useState(() => vnTodayIso(0).slice(0, 7));
  const [rosterMap, setRosterMap] = useState<Record<string, { shift_id: string; is_day_off: boolean }>>({});
  const [rosterQuery, setRosterQuery] = useState('');
  const [rosterDeptFilter, setRosterDeptFilter] = useState('all');
  const [rosterPage, setRosterPage] = useState(0);
  const ROSTER_PAGE_SIZE = 15;

  async function loadAll() {
    try {
      const [gRows, sRes, ltRows] = await Promise.all([
        api.getAttendanceGroups(),
        api.getWorkShifts(),
        api.getLeaveTypes(true).catch(() => []),
      ]);
      setGroups(gRows || []);
      setShifts(sRes?.shifts || []);
      setLeaveTypes(ltRows || []);
      if (!rosterGroupId && gRows?.[0]?.id) setRosterGroupId(gRows[0].id);
    } catch (err: any) {
      flash(err?.message || 'Không tải được dữ liệu chấm công');
    }
  }

  useEffect(() => {
    loadAll();
  }, []);

  useEffect(() => {
    if (subTab === 'offsite') {
      api.getOffsiteReport(offsiteMonth)
        .then((r) => setOffsiteItems(r?.items || []))
        .catch((err: any) => flash(err?.message || 'Không tải được báo cáo ngoài vùng'));
    }
  }, [subTab, offsiteMonth]);

  useEffect(() => {
    if (subTab === 'roster' && rosterGroupId) {
      api
        .getAttendanceRoster(rosterGroupId, rosterMonth)
        .then((r) => {
          const map: Record<string, { shift_id: string; is_day_off: boolean }> = {};
          for (const e of r.entries || []) {
            map[`${e.user_id}__${e.work_date}`] = { shift_id: e.shift_id || '', is_day_off: Boolean(e.is_day_off) };
          }
          setRosterMap(map);
        })
        .catch((err: any) => flash(err?.message || 'Không tải được bảng phân ca tháng'));
    }
  }, [subTab, rosterGroupId, rosterMonth]);

  const staff = users.filter((u) => u.active && u.role_key !== 'guest' && u.id !== 'u-ekobot');
  const filteredRosterStaff = useMemo(() => {
    const q = rosterQuery.trim().toLowerCase();
    return staff.filter((u) => {
      if (rosterDeptFilter !== 'all' && u.department_id !== rosterDeptFilter) return false;
      if (!q) return true;
      return u.name.toLowerCase().includes(q) || (u.email || '').toLowerCase().includes(q);
    });
  }, [staff, rosterQuery, rosterDeptFilter]);
  const rosterTotalPages = Math.max(1, Math.ceil(filteredRosterStaff.length / ROSTER_PAGE_SIZE));
  const safeRosterPage = Math.min(rosterPage, rosterTotalPages - 1);
  const pagedRosterStaff = useMemo(
    () => filteredRosterStaff.slice(safeRosterPage * ROSTER_PAGE_SIZE, (safeRosterPage + 1) * ROSTER_PAGE_SIZE),
    [filteredRosterStaff, safeRosterPage],
  );
  const rosterDates = useMemo(() => {
    const [yy, mm] = rosterMonth.split('-').map(Number);
    const totalDays = yy && mm ? new Date(yy, mm, 0).getDate() : 30;
    return Array.from({ length: totalDays }, (_, i) => {
      const iso = `${rosterMonth}-${String(i + 1).padStart(2, '0')}`;
      const dow = new Date(`${iso}T12:00:00Z`).getUTCDay();
      return { iso, day: i + 1, isWeekend: dow === 0 || dow === 6 };
    });
  }, [rosterMonth]);

  if (wizardOpen) {
    return (
      <AttendanceGroupWizard
        initialGroup={editingGroup}
        users={users}
        departments={departments}
        shifts={shifts}
        onCancel={() => {
          setWizardOpen(false);
          setEditingGroup(null);
        }}
        onSaved={() => {
          setWizardOpen(false);
          setEditingGroup(null);
          loadAll();
          onChanged?.();
          flash('Đã lưu cấu hình Nhóm chấm công');
        }}
      />
    );
  }

  function openNewShiftModal() {
    setEditingShiftId(null);
    setShiftForm({
      name: '',
      start_time: '08:30',
      end_time: '17:30',
      grace_minutes: '10',
      early_grace_minutes: '0',
      lunch_minutes: '60',
      is_flexible: false,
      overnight: false,
    });
    setShiftModalOpen(true);
  }

  function openEditShiftModal(s: any) {
    setEditingShiftId(s.id);
    setShiftForm({
      name: s.name || '',
      start_time: s.start_time || '08:30',
      end_time: s.end_time || '17:30',
      grace_minutes: String(s.grace_minutes ?? 10),
      early_grace_minutes: String(s.early_grace_minutes ?? 0),
      lunch_minutes: String(s.lunch_minutes ?? 60),
      is_flexible: Boolean(s.is_flexible),
      overnight: Boolean(s.overnight),
    });
    setShiftModalOpen(true);
  }

  async function handleSaveShift(e: React.FormEvent) {
    e.preventDefault();
    try {
      const payload = {
        ...shiftForm,
        grace_minutes: Number(shiftForm.grace_minutes) || 0,
        early_grace_minutes: Number(shiftForm.early_grace_minutes) || 0,
        lunch_minutes: Number(shiftForm.lunch_minutes) || 60,
        overnight: Boolean(shiftForm.overnight),
      };
      if (editingShiftId) {
        await api.updateWorkShift(editingShiftId, payload);
        flash('Đã cập nhật ca làm việc');
      } else {
        await api.createWorkShift(payload);
        flash('Đã thêm ca làm việc mới');
      }
      setEditingShiftId(null);
      setShiftForm({
        name: '',
        start_time: '08:30',
        end_time: '17:30',
        grace_minutes: '10',
        early_grace_minutes: '0',
        lunch_minutes: '60',
        is_flexible: false,
        overnight: false,
      });
      setShiftModalOpen(false);
      await loadAll();
      onChanged?.();
    } catch (err: any) {
      flash(err?.message || 'Không lưu được ca làm việc');
    }
  }

  async function handleSaveRoster() {
    if (!rosterGroupId) return;
    const entries = Object.entries(rosterMap).map(([k, val]) => {
      const [user_id, work_date] = k.split('__');
      return { user_id, work_date, shift_id: val.shift_id || null, is_day_off: val.is_day_off };
    });
    await api.saveAttendanceRoster(rosterGroupId, entries);
    onChanged?.();
    flash('Đã lưu bảng phân ca theo lịch');
  }

  function handleQuickFillMonFri() {
    const defaultShiftId = shifts.find((s) => s.is_default)?.id || shifts[0]?.id || '';
    if (!defaultShiftId) return;
    setRosterMap((prev) => {
      const next = { ...prev };
      for (const u of staff) {
        for (const d of rosterDates) {
          const key = `${u.id}__${d.iso}`;
          next[key] = d.isWeekend ? { shift_id: '', is_day_off: true } : { shift_id: defaultShiftId, is_day_off: false };
        }
      }
      return next;
    });
    flash('Đã điền nhanh ca chuẩn T2–T6 (cuối tuần nghỉ). Hãy bấm "Lưu phân ca" để áp dụng.');
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-extrabold text-[var(--text-primary)] flex items-center gap-2">
            <Clock className="w-5 h-5 text-[var(--accent)]" strokeWidth={1.75} />
            Nhóm chấm công & Ca làm việc
          </h2>
          <p className="text-xs text-[var(--text-muted)] mt-0.5">
            Thiết lập nhóm nhân sự chấm công, quy tắc GPS / Wi-Fi / Ảnh xác thực, thư viện ca và xếp lịch làm việc.
          </p>
        </div>

        <SegmentedTabs
          layoutId="admin-att-tabs"
          value={subTab}
          onChange={setSubTab}
          items={[
            { id: 'groups', label: 'Nhóm chấm công', count: groups.length, icon: Users, dataTestId: 'admin-att-tab-groups' },
            { id: 'shifts', label: 'Thư viện ca', count: shifts.length, icon: Clock, dataTestId: 'admin-att-tab-shifts' },
            { id: 'roster', label: 'Xếp ca theo lịch', icon: CalendarDays, dataTestId: 'admin-att-tab-roster' },
            { id: 'leave_types', label: 'Loại phép & Quỹ', count: leaveTypes.length, icon: ShieldCheck, dataTestId: 'admin-att-tab-leave-types' },
            { id: 'offsite', label: 'Chấm ngoài vùng', count: offsiteItems.length || undefined, icon: MapPin, dataTestId: 'admin-att-tab-offsite' },
          ]}
        />
      </div>

      {subTab === 'groups' && (
        <SectionCard
          title="Danh sách Nhóm chấm công"
          subtitle="Mỗi nhân sự được áp dụng quy tắc chấm công từ nhóm tương ứng."
          headerRight={
            <button
              type="button"
              data-testid="admin-add-attendance-group-btn"
              onClick={() => {
                setEditingGroup(null);
                setWizardOpen(true);
              }}
              className="studio-btn-primary px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" strokeWidth={2} /> Thêm nhóm chấm công
            </button>
          }
        >
          {groups.length === 0 ? (
            <EmptyState
              icon={Users}
              title="Chưa có Nhóm chấm công nào"
              description="Tạo nhóm chấm công đầu tiên để áp dụng ca làm việc và phương thức GPS/Wi-Fi."
            />
          ) : (
            <div className="space-y-3">
              {groups.map((grp) => (
                <div
                  key={grp.id}
                  data-testid={`attendance-group-card-${grp.id}`}
                  className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] p-4 flex flex-wrap items-center justify-between gap-4"
                >
                  <div className="space-y-1.5 min-w-0 flex-1">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-sm font-bold">{grp.name}</span>
                      <StatusBadge
                        tone="accent"
                        label={grp.shift_type === 'fixed' ? 'Ca cố định' : grp.shift_type === 'scheduled' ? 'Ca xếp lịch' : 'Ca tự do'}
                      />
                      <StatusBadge tone="neutral" label={`${grp.required_count || 0} bắt buộc`} tabular />
                      {(grp.optional_count || 0) > 0 && (
                        <StatusBadge tone="neutral" label={`${grp.optional_count} tự nguyện`} tabular />
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-muted)]">
                      {grp.gps_enabled && (
                        <span className="inline-flex items-center gap-1">
                          <MapPin className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.75} />
                          GPS ({grp.gps_locations?.length || 0} điểm)
                        </span>
                      )}
                      {grp.wifi_enabled && (
                        <span className="inline-flex items-center gap-1">
                          <Wifi className="w-3.5 h-3.5 text-[var(--accent)]" strokeWidth={1.75} />
                          Wi-Fi ({grp.wifi_bssids?.length || 0} BSSID)
                        </span>
                      )}
                      {grp.require_photo && (
                        <span className="inline-flex items-center gap-1 text-[var(--status-warning-text)]">
                          <ShieldCheck className="w-3.5 h-3.5" strokeWidth={1.75} />
                          Bắt buộc ảnh chụp
                        </span>
                      )}
                      <span>
                        {grp.allow_offsite ? 'Cho phép ngoài khu vực' : 'Khóa đúng vị trí'}
                      </span>
                    </div>
                  </div>

                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      data-testid={`edit-attendance-group-${grp.id}`}
                      onClick={() => {
                        setEditingGroup(grp);
                        setWizardOpen(true);
                      }}
                      className="px-3 py-1.5 rounded-lg border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
                    >
                      <Edit3 className="w-3.5 h-3.5" strokeWidth={1.75} /> Cấu hình 4 bước
                    </button>
                    <button
                      type="button"
                      onClick={() => setDeletingGroup(grp)}
                      className="p-2 rounded-lg border border-[var(--border-hairline)] text-[var(--text-muted)] hover:text-[var(--danger)] hover:bg-[var(--bg-surface-hover)] cursor-pointer"
                      aria-label="Xóa nhóm"
                    >
                      <Trash2 className="w-3.5 h-3.5" strokeWidth={1.75} />
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </SectionCard>
      )}

      {subTab === 'shifts' && (
        <SectionCard
          title="Thư viện Ca làm việc"
          subtitle="Khung giờ vào/ra, thời gian ân hạn đi muộn và thời gian nghỉ trưa."
          headerRight={
            <button
              type="button"
              data-testid="admin-add-shift-btn"
              onClick={openNewShiftModal}
              className="studio-btn-primary px-3.5 py-2 rounded-xl text-xs font-semibold flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-3.5 h-3.5" strokeWidth={2} /> Tạo ca làm mới
            </button>
          }
        >
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
            {shifts.map((s) => (
              <div key={s.id} className="rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-2)] p-4 space-y-2 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold truncate">{s.name}</span>
                  <div className="flex items-center gap-1 shrink-0">
                    {s.is_flexible && <StatusBadge tone="accent" label="Linh hoạt" />}
                    <button
                      type="button"
                      data-testid={`edit-shift-${s.id}`}
                      onClick={() => openEditShiftModal(s)}
                      className="p-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-secondary)] cursor-pointer"
                      title="Sửa ca làm việc"
                    >
                      <Edit3 className="w-3 h-3" strokeWidth={1.75} />
                    </button>
                    {shifts.length > 1 && (
                      <button
                        type="button"
                        data-testid={`delete-shift-${s.id}`}
                        onClick={() => setDeletingShift(s)}
                        className="p-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] text-[var(--text-muted)] hover:text-[var(--danger)] cursor-pointer"
                        title="Xóa ca làm việc"
                      >
                        <Trash2 className="w-3 h-3" strokeWidth={1.75} />
                      </button>
                    )}
                  </div>
                </div>
                <div className="text-base font-extrabold tabular-nums text-[var(--accent)] flex items-center gap-2">
                  <span>{s.start_time} – {s.end_time}</span>
                  {Boolean(s.overnight) && (
                    <span className="px-1.5 py-0.5 rounded text-[10px] font-bold bg-[#7C3AED]/12 text-[#7C3AED]">
                      Qua đêm
                    </span>
                  )}
                </div>
                <div className="text-[11px] text-[var(--text-muted)] tabular-nums">
                  Ân hạn muộn: {s.grace_minutes}p · Về sớm: {s.early_grace_minutes || 0}p · Nghỉ giữa ca: {s.lunch_minutes}p · {s.member_count || 0} nhân sự
                </div>
              </div>
            ))}
          </div>
        </SectionCard>
      )}

      {subTab === 'roster' && (
        <SectionCard
          title="Xếp ca làm việc cả tháng"
          subtitle="Phân ca từng ngày cho toàn bộ tháng hoặc điền nhanh lịch T2–T6."
        >
          <div className="flex flex-wrap items-center justify-between gap-2 pb-3 mb-3 border-b border-[var(--border-hairline)]">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={rosterGroupId}
                onChange={(e) => setRosterGroupId(e.target.value)}
                className="studio-input rounded-lg px-2.5 py-1.5 text-xs"
              >
                {groups.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.name}
                  </option>
                ))}
              </select>
              <input
                type="month"
                value={rosterMonth}
                onChange={(e) => setRosterMonth(e.target.value)}
                className="studio-input rounded-lg px-2.5 py-1.5 text-xs tabular-nums"
              />
              <input
                type="text"
                data-testid="roster-search-input"
                value={rosterQuery}
                onChange={(e) => {
                  setRosterQuery(e.target.value);
                  setRosterPage(0);
                }}
                placeholder="Tìm nhân sự..."
                className="studio-input rounded-lg px-2.5 py-1.5 text-xs w-36 sm:w-44"
              />
              <select
                value={rosterDeptFilter}
                onChange={(e) => {
                  setRosterDeptFilter(e.target.value);
                  setRosterPage(0);
                }}
                className="studio-input rounded-lg px-2.5 py-1.5 text-xs"
              >
                <option value="all">Tất cả phòng ban</option>
                {departments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleQuickFillMonFri}
                className="px-2.5 py-1.5 rounded-lg border border-[var(--border-hairline)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold cursor-pointer whitespace-nowrap"
              >
                Áp dụng nhanh T2–T6
              </button>
              <button
                type="button"
                onClick={handleSaveRoster}
                className="studio-btn-primary px-3.5 py-1.5 rounded-lg text-xs font-semibold cursor-pointer whitespace-nowrap"
              >
                Lưu phân ca
              </button>
            </div>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-[var(--border-hairline)] text-[11px] text-[var(--text-muted)]">
                  <th className="py-2 px-3 sticky left-0 z-10 min-w-[150px] bg-[var(--bg-surface-1)]">Nhân sự</th>
                  {rosterDates.map((d) => (
                    <th
                      key={d.iso}
                      className="py-2 px-1 text-center tabular-nums min-w-[68px]"
                      style={{ color: d.isWeekend ? '#DC2626' : undefined }}
                    >
                      {String(d.day).padStart(2, '0')}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--border-hairline)]">
                {pagedRosterStaff.map((u) => (
                  <tr key={u.id}>
                    <td className="py-2 px-3 font-semibold sticky left-0 z-10 bg-[var(--bg-surface-1)]">{u.name}</td>
                    {rosterDates.map((d) => {
                      const key = `${u.id}__${d.iso}`;
                      const cur = rosterMap[key];
                      const val = cur?.is_day_off ? 'OFF' : cur?.shift_id || '';
                      return (
                        <td key={d.iso} className="py-1.5 px-1 text-center">
                          <select
                            value={val}
                            onChange={(e) => {
                              const v = e.target.value;
                              setRosterMap((prev) => ({
                                ...prev,
                                [key]: v === 'OFF' ? { shift_id: '', is_day_off: true } : { shift_id: v, is_day_off: false },
                              }));
                            }}
                            className="studio-input rounded px-1 py-1 text-[10.5px] w-full"
                          >
                            <option value="">Mặc định</option>
                            <option value="OFF">Nghỉ</option>
                            {shifts.map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.start_time}
                              </option>
                            ))}
                          </select>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {filteredRosterStaff.length > ROSTER_PAGE_SIZE && (
            <div className="pt-3 mt-3 border-t border-[var(--border-hairline)] flex items-center justify-between text-xs">
              <span className="text-[var(--text-muted)] tabular-nums">
                Hiển thị {safeRosterPage * ROSTER_PAGE_SIZE + 1}–{Math.min((safeRosterPage + 1) * ROSTER_PAGE_SIZE, filteredRosterStaff.length)} / {filteredRosterStaff.length} nhân sự
              </span>
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  disabled={safeRosterPage === 0}
                  onClick={() => setRosterPage((p) => Math.max(0, p - 1))}
                  className="px-2.5 py-1 rounded-lg border border-[var(--border-hairline)] disabled:opacity-40 cursor-pointer"
                >
                  Trước
                </button>
                <span className="px-2 font-num font-semibold">
                  {safeRosterPage + 1} / {rosterTotalPages}
                </span>
                <button
                  type="button"
                  disabled={safeRosterPage >= rosterTotalPages - 1}
                  onClick={() => setRosterPage((p) => Math.min(rosterTotalPages - 1, p + 1))}
                  className="px-2.5 py-1 rounded-lg border border-[var(--border-hairline)] disabled:opacity-40 cursor-pointer"
                >
                  Sau
                </button>
              </div>
            </div>
          )}
        </SectionCard>
      )}

      {subTab === 'leave_types' && (
        <SectionCard
          title="Cấu hình Loại nghỉ phép & Tích lũy quỹ phép"
          subtitle="Quản lý định mức năm, tỷ lệ cộng phép hàng tháng và kết chuyển phép tồn sang năm mới."
          headerRight={
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={leaveBusy}
                onClick={async () => {
                  setLeaveBusy(true);
                  try {
                    const res = await api.accrueLeaveBalances({ mode: 'monthly' });
                    flash(`Đã cộng phép tháng cho ${res?.updated || 0} nhân sự`);
                  } catch (err: any) {
                    flash(err?.message || 'Không thực hiện được cộng phép tháng');
                  } finally {
                    setLeaveBusy(false);
                  }
                }}
                className="px-3 py-1.5 rounded-xl border border-[var(--border-hairline)] bg-[var(--bg-surface-1)] hover:bg-[var(--bg-surface-hover)] text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                + Cộng phép tháng (+1 ngày)
              </button>
              <button
                type="button"
                disabled={leaveBusy}
                onClick={async () => {
                  setLeaveBusy(true);
                  try {
                    const res = await api.accrueLeaveBalances({ mode: 'carryover' });
                    flash(`Đã kết chuyển phép năm mới cho ${res?.updated || 0} nhân sự`);
                  } catch (err: any) {
                    flash(err?.message || 'Không thực hiện được kết chuyển phép');
                  } finally {
                    setLeaveBusy(false);
                  }
                }}
                className="studio-btn-primary px-3 py-1.5 rounded-xl text-xs font-semibold cursor-pointer disabled:opacity-50"
              >
                Kết chuyển phép cuối năm
              </button>
            </div>
          }
        >
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b text-[11px] font-bold" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}>
                  <th className="py-2 px-3">Mã / Tên loại phép</th>
                  <th className="py-2 px-2 text-center font-num">Định mức/năm</th>
                  <th className="py-2 px-2 text-center font-num">Tích lũy/tháng</th>
                  <th className="py-2 px-2 text-center font-num">Chuyển tối đa</th>
                  <th className="py-2 px-2 text-center">Hưởng lương</th>
                  <th className="py-2 px-2 text-center">Trạng thái</th>
                </tr>
              </thead>
              <tbody>
                {leaveTypes.map((lt) => (
                  <tr key={lt.id} className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                    <td className="py-2 px-3">
                      <div className="font-semibold">{lt.name}</div>
                      <div className="text-[10px] font-mono text-[var(--text-muted)]">{lt.code}</div>
                    </td>
                    <td className="py-2 px-2 text-center font-num font-bold">{lt.default_days ?? 0} ngày</td>
                    <td className="py-2 px-2 text-center font-num">{lt.accrual_per_month ?? 0} ngày</td>
                    <td className="py-2 px-2 text-center font-num">{lt.carryover_max ?? 0} ngày</td>
                    <td className="py-2 px-2 text-center">
                      <StatusBadge tone={lt.paid ? 'success' : 'neutral'} label={lt.paid ? 'Có lương' : 'Không lương'} />
                    </td>
                    <td className="py-2 px-2 text-center">
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await api.updateLeaveType(lt.id, { active: !lt.active });
                            await loadAll();
                            flash(`Đã ${!lt.active ? 'bật' : 'tắt'} loại phép "${lt.name}"`);
                          } catch (err: any) {
                            flash(err?.message || 'Không cập nhật được loại phép');
                          }
                        }}
                        className="px-2 py-0.5 rounded-lg border text-[11px] font-semibold cursor-pointer"
                        style={{ borderColor: 'var(--border-hairline)' }}
                      >
                        {lt.active ? 'Đang bật' : 'Đã tắt'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </SectionCard>
      )}

      {subTab === 'offsite' && (
        <SectionCard
          title="Báo cáo Chấm công Ngoài vùng (Offsite)"
          subtitle="Theo dõi các lượt check-in ngoài phạm vi GPS/Wi-Fi văn phòng trong tháng."
          headerRight={
            <input
              type="month"
              value={offsiteMonth}
              onChange={(e) => setOffsiteMonth(e.target.value)}
              className="studio-input rounded-lg px-2.5 py-1.5 text-xs tabular-nums"
            />
          }
        >
          {offsiteItems.length === 0 ? (
            <EmptyState
              icon={MapPin}
              title="Không có lượt chấm ngoài vùng"
              description={`Tháng ${offsiteMonth} chưa ghi nhận lượt check-in ngoài phạm vi quy định.`}
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse text-xs">
                <thead>
                  <tr className="border-b text-[11px] font-bold" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-sidebar)' }}>
                    <th className="py-2 px-3">Nhân sự</th>
                    <th className="py-2 px-2 font-num">Ngày</th>
                    <th className="py-2 px-2 font-num">Giờ vào / ra</th>
                    <th className="py-2 px-2">Tọa độ / IP</th>
                    <th className="py-2 px-2">Ghi chú</th>
                  </tr>
                </thead>
                <tbody>
                  {offsiteItems.map((it) => (
                    <tr key={it.id} className="border-b" style={{ borderColor: 'var(--border-subtle)' }}>
                      <td className="py-2 px-3 font-semibold">{it.user_name} <span className="text-[10px] text-[var(--text-muted)]">({it.department})</span></td>
                      <td className="py-2 px-2 font-num">{it.work_date}</td>
                      <td className="py-2 px-2 font-num">{it.check_in} – {it.check_out || '--:--'}</td>
                      <td className="py-2 px-2 font-mono text-[11px]">{it.gps_lat ? `${it.gps_lat.toFixed(4)},${it.gps_lng?.toFixed(4)} (±${Math.round(it.gps_accuracy || 0)}m)` : it.client_ip || '--'}</td>
                      <td className="py-2 px-2 text-[var(--text-muted)]">{it.note || 'Ngoài vùng văn phòng'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </SectionCard>
      )}

      <MotionModal
        open={shiftModalOpen}
        onClose={() => {
          setShiftModalOpen(false);
          setEditingShiftId(null);
        }}
        title={editingShiftId ? 'Chỉnh sửa ca làm việc' : 'Tạo ca làm việc mới'}
        size="md"
      >
        <form onSubmit={handleSaveShift} className="p-5 space-y-3 text-xs">
          <div>
            <label className="block font-semibold mb-1">Tên ca làm việc *</label>
            <input
              type="text"
              required
              value={shiftForm.name}
              onChange={(e) => setShiftForm((p) => ({ ...p, name: e.target.value }))}
              placeholder="VD: Ca Sáng Kho vận (06:00 – 14:00)"
              className="studio-input w-full rounded-xl px-3 py-2"
            />
          </div>
          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block font-semibold mb-1">Giờ bắt đầu</label>
              <input
                type="text"
                value={shiftForm.start_time}
                onChange={(e) => setShiftForm((p) => ({ ...p, start_time: e.target.value }))}
                className="studio-input w-full rounded-xl px-3 py-2 tabular-nums"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">Giờ kết thúc</label>
              <input
                type="text"
                value={shiftForm.end_time}
                onChange={(e) => setShiftForm((p) => ({ ...p, end_time: e.target.value }))}
                className="studio-input w-full rounded-xl px-3 py-2 tabular-nums"
              />
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2">
            <div>
              <label className="block font-semibold mb-1">Ân hạn đi muộn (phút)</label>
              <input
                type="number"
                value={shiftForm.grace_minutes}
                onChange={(e) => setShiftForm((p) => ({ ...p, grace_minutes: e.target.value }))}
                className="studio-input w-full rounded-xl px-3 py-2 tabular-nums"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">Ân hạn về sớm (phút)</label>
              <input
                type="number"
                value={shiftForm.early_grace_minutes}
                onChange={(e) => setShiftForm((p) => ({ ...p, early_grace_minutes: e.target.value }))}
                className="studio-input w-full rounded-xl px-3 py-2 tabular-nums"
              />
            </div>
            <div>
              <label className="block font-semibold mb-1">Nghỉ giữa ca (phút)</label>
              <input
                type="number"
                value={shiftForm.lunch_minutes}
                onChange={(e) => setShiftForm((p) => ({ ...p, lunch_minutes: e.target.value }))}
                className="studio-input w-full rounded-xl px-3 py-2 tabular-nums"
              />
            </div>
          </div>
          <div className="flex flex-col gap-2">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={shiftForm.overnight}
                onChange={(e) => setShiftForm((p) => ({ ...p, overnight: e.target.checked }))}
                className="accent-[var(--accent)]"
              />
              <span>Ca qua đêm (kết thúc sang ngày hôm sau, VD 22:00 – 06:00)</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={shiftForm.is_flexible}
                onChange={(e) => setShiftForm((p) => ({ ...p, is_flexible: e.target.checked }))}
                className="accent-[var(--accent)]"
              />
              <span>Ca linh hoạt (không tính đi muộn)</span>
            </label>
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button type="button" onClick={() => setShiftModalOpen(false)} className="px-3.5 py-2 rounded-xl border border-[var(--border-hairline)] cursor-pointer">
              Hủy
            </button>
            <button type="submit" className="studio-btn-primary px-4 py-2 rounded-xl cursor-pointer">
              Lưu ca làm việc
            </button>
          </div>
        </form>
      </MotionModal>

      <ConfirmDialog
        open={Boolean(deletingGroup)}
        onClose={() => setDeletingGroup(null)}
        tone="danger"
        title="Xóa Nhóm chấm công"
        description={`Bạn chắc chắn muốn xóa nhóm "${deletingGroup?.name || ''}"? Nhân sự trong nhóm sẽ chuyển về quy tắc mặc định.`}
        confirmLabel="Xóa nhóm"
        onConfirm={async () => {
          if (!deletingGroup) return;
          await api.deleteAttendanceGroup(deletingGroup.id);
          setDeletingGroup(null);
          await loadAll();
          onChanged?.();
          flash('Đã xóa nhóm chấm công');
        }}
      />

      <ConfirmDialog
        open={Boolean(deletingShift)}
        onClose={() => setDeletingShift(null)}
        tone="danger"
        dataTestId="confirm-delete-shift"
        title="Xóa Ca làm việc"
        description={`Bạn chắc chắn muốn xóa ca "${deletingShift?.name || ''}"? Nhân sự đang dùng ca này sẽ tự động chuyển sang ca khác.`}
        confirmLabel="Xóa ca"
        onConfirm={async () => {
          if (!deletingShift) return;
          try {
            await api.deleteWorkShift(deletingShift.id);
            setDeletingShift(null);
            await loadAll();
            onChanged?.();
            flash('Đã xóa ca làm việc');
          } catch (err: any) {
            flash(err?.message || 'Không thể xóa ca làm việc');
          }
        }}
      />
    </div>
  );
};
