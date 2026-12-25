import express from 'express';
import { v4 as uuid } from 'uuid';
import { parseJson, toVnDateParts } from '../db.mjs';
import { getUserOrgId, hasPermission, requireAuth, sanitizeUser, writeAudit } from '../auth.mjs';
import { isUserInOrg, requireOrgRow } from '../utils/guards.mjs';

const SHIFT_TYPES = ['fixed', 'scheduled', 'free'];
const POLICY_MODES = ['no_clock', 'shift_edges', 'leave_and_return'];
const MAC_REGEX = /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;
const DOW_KEYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];

export function getVietnamPublicHolidays(year = 2026) {
  const y = Number(year) || 2026;
  const tetMap = {
    2025: ['2025-01-28', '2025-01-29', '2025-01-30', '2025-01-31', '2025-02-01'],
    2026: ['2026-02-16', '2026-02-17', '2026-02-18', '2026-02-19', '2026-02-20'],
    2027: ['2027-02-05', '2027-02-06', '2027-02-07', '2027-02-08', '2027-02-09'],
  };
  const hungKingMap = {
    2025: '2025-04-07',
    2026: '2026-04-26',
    2027: '2027-04-16',
  };
  const list = [
    { date: `${y}-01-01`, name: 'Tết Dương lịch', type: 'public' },
    ...(tetMap[y] || [`${y}-02-17`, `${y}-02-18`, `${y}-02-19`]).map((d, idx) => ({
      date: d,
      name: `Nghỉ Tết Nguyên đán (Ngày ${idx + 1})`,
      type: 'public',
    })),
    { date: hungKingMap[y] || `${y}-04-26`, name: 'Giỗ Tổ Hùng Vương (10/3 ÂL)', type: 'public' },
    { date: `${y}-04-30`, name: 'Ngày Giải phóng miền Nam 30/4', type: 'public' },
    { date: `${y}-05-01`, name: 'Ngày Quốc tế Lao động 1/5', type: 'public' },
    { date: `${y}-09-02`, name: 'Ngày Quốc khánh 2/9', type: 'public' },
  ];
  return list;
}

export function haversineMeters(lat1, lng1, lat2, lng2) {
  const toRad = (deg) => (deg * Math.PI) / 180;
  const R = 6371000;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function getOrgStaff(db, orgId) {
  return db
    .prepare(
      `SELECT * FROM users
       WHERE active = 1 AND role_key != 'guest' AND id != 'u-ekobot'
         AND (id IN (SELECT user_id FROM organization_members WHERE org_id = ?) OR COALESCE(active_org_id, 'org-ekotech') = ?)
       ORDER BY name ASC`,
    )
    .all(orgId, orgId);
}

function matchesRule(user, rule) {
  const values = Array.isArray(rule?.values) ? rule.values.map(String) : [];
  if (values.length === 0) return false;
  const field = rule.field || 'dept_or_member';
  if (field === 'user') return values.includes(user.id);
  if (field === 'department') return Boolean(user.department_id && values.includes(user.department_id)) || values.includes(user.department);
  if (field === 'role') return values.includes(user.role_key);
  return (
    values.includes(user.id) ||
    (Boolean(user.department_id) && values.includes(user.department_id)) ||
    values.includes(user.department)
  );
}

export function resolveGroupMembers(db, orgId, mode = 'all', rules = []) {
  const staff = getOrgStaff(db, orgId);
  if (mode === 'none') return [];
  if (mode === 'all') return staff.map(sanitizeUser);
  const cleanRules = Array.isArray(rules) ? rules : [];
  if (cleanRules.length === 0) return [];
  return staff
    .filter((u) => {
      const includes = cleanRules.filter((r) => (r.operator || 'contains') === 'contains');
      const excludes = cleanRules.filter((r) => r.operator === 'not_contains');
      const inMatch = includes.length === 0 ? true : includes.some((r) => matchesRule(u, r));
      const exMatch = excludes.some((r) => matchesRule(u, r));
      return inMatch && !exMatch;
    })
    .map(sanitizeUser);
}

function normalizeClientIp(raw) {
  let s = String(raw || '').trim();
  if (!s) return '';
  if (s.includes(',')) s = s.split(',')[0].trim();
  if (s.startsWith('::ffff:')) s = s.slice(7);
  if (s === '::1') return '127.0.0.1';
  return s;
}

function ipv4ToInt(ip) {
  const parts = String(ip || '').split('.');
  if (parts.length !== 4) return null;
  let num = 0;
  for (const p of parts) {
    if (!/^\d+$/.test(p)) return null;
    const n = Number(p);
    if (n < 0 || n > 255) return null;
    num = (num << 8) | n;
  }
  return num >>> 0;
}

export function matchesIpRule(clientIpRaw, rule) {
  const ip = normalizeClientIp(clientIpRaw);
  const pattern = typeof rule === 'string' ? rule.trim() : String(rule?.cidr || rule?.ip || '').trim();
  if (!ip || !pattern) return false;
  if (ip === normalizeClientIp(pattern)) return true;
  if (pattern.includes('/')) {
    const [baseIp, prefixStr] = pattern.split('/');
    const prefix = Number(prefixStr);
    const baseInt = ipv4ToInt(baseIp);
    const ipInt = ipv4ToInt(ip);
    if (baseInt !== null && ipInt !== null && prefix >= 0 && prefix <= 32) {
      const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
      return (baseInt & mask) === (ipInt & mask);
    }
  }
  return false;
}

function serializeGroup(db, row) {
  if (!row) return null;
  const required_rules = parseJson(row.required_rules_json, []);
  const optional_rules = parseJson(row.optional_rules_json, []);
  const reqMembers = resolveGroupMembers(db, row.org_id || 'org-ekotech', row.required_mode, required_rules);
  const optMembers = resolveGroupMembers(db, row.org_id || 'org-ekotech', row.optional_mode, optional_rules);
  return {
    ...row,
    relocation_sync: Boolean(row.relocation_sync),
    auto_public_holidays: Boolean(row.auto_public_holidays),
    gps_enabled: Boolean(row.gps_enabled),
    wifi_enabled: Boolean(row.wifi_enabled),
    require_photo: Boolean(row.require_photo),
    allow_offsite: Boolean(row.allow_offsite),
    max_corrections_per_month: Math.max(0, Number(row.max_corrections_per_month ?? 3)),
    ot_to_comp_leave: Boolean(row.ot_to_comp_leave),
    ot_comp_rate: Number(row.ot_comp_rate || 1),
    owner_ids: parseJson(row.owner_ids_json, []),
    sub_owner_ids: parseJson(row.sub_owner_ids_json, []),
    required_rules,
    optional_rules,
    weekly_shifts: parseJson(row.weekly_shifts_json, {}),
    special_workdays: parseJson(row.special_workdays_json, []),
    special_offdays: parseJson(row.special_offdays_json, []),
    gps_locations: parseJson(row.gps_locations_json, []),
    wifi_bssids: parseJson(row.wifi_bssids_json, []),
    ip_rules: parseJson(row.ip_rules_json, []),
    required_count: reqMembers.length,
    optional_count: optMembers.length,
    required_member_ids: reqMembers.map((m) => m.id),
  };
}

export function findUserAttendanceGroup(db, user) {
  if (!user) return null;
  const orgId = user.active_org_id || 'org-ekotech';
  const rows = db.prepare('SELECT * FROM attendance_groups WHERE org_id = ? ORDER BY created_at ASC').all(orgId);
  const serialized = rows.map((r) => ({
    grp: serializeGroup(db, r),
    optIds: resolveGroupMembers(db, orgId, r.optional_mode, parseJson(r.optional_rules_json, [])).map((u) => u.id),
  }));
  // Specific custom groups always take precedence over catch-all 'all' default groups
  const specificReq = serialized.find(({ grp }) => grp.required_mode !== 'all' && grp.required_member_ids.includes(user.id));
  if (specificReq) return { group: specificReq.grp, is_optional: false };
  const allReq = serialized.find(({ grp }) => grp.required_mode === 'all' && grp.required_member_ids.includes(user.id));
  if (allReq) return { group: allReq.grp, is_optional: false };
  const specificOpt = serialized.find(({ grp, optIds }) => grp.optional_mode !== 'all' && optIds.includes(user.id));
  if (specificOpt) return { group: specificOpt.grp, is_optional: true };
  const allOpt = serialized.find(({ grp, optIds }) => grp.optional_mode === 'all' && optIds.includes(user.id));
  if (allOpt) return { group: allOpt.grp, is_optional: true };
  return null;
}

export function resolveShiftForDate(db, user, group, workDate) {
  const userShiftId = user?.shift_id || 'shift-standard';
  const fallbackShift =
    db.prepare('SELECT * FROM work_shifts WHERE id = ?').get(userShiftId) ||
    db.prepare('SELECT * FROM work_shifts WHERE is_default = 1').get() ||
    null;

  if (!group) {
    return { shift: fallbackShift, is_day_off: false, holiday_name: null };
  }
  if (group.shift_type === 'free') {
    return { shift: { id: 'shift-free', name: 'Ca tự do', start_time: '00:00', end_time: '23:59', grace_minutes: 0, is_flexible: 1 }, is_day_off: false, holiday_name: null };
  }
  const offEntry = (group.special_offdays || []).find((d) => (typeof d === 'string' ? d === workDate : d?.date === workDate));
  if (offEntry) {
    return { shift: null, is_day_off: true, holiday_name: typeof offEntry === 'object' ? offEntry.reason || 'Ngày nghỉ đặc biệt' : 'Ngày nghỉ đặc biệt' };
  }
  if (group.auto_public_holidays) {
    const year = Number(workDate.slice(0, 4));
    const holiday = getVietnamPublicHolidays(year).find((h) => h.date === workDate);
    if (holiday) return { shift: null, is_day_off: true, holiday_name: holiday.name };
  }

  const workEntry = (group.special_workdays || []).find((d) => (typeof d === 'string' ? d === workDate : d?.date === workDate));
  if (workEntry && typeof workEntry === 'object' && workEntry.shift_id) {
    const sh = db.prepare('SELECT * FROM work_shifts WHERE id = ?').get(workEntry.shift_id);
    if (sh) return { shift: sh, is_day_off: false, holiday_name: workEntry.reason || null };
  }

  if (group.shift_type === 'scheduled') {
    const roster = db
      .prepare('SELECT * FROM attendance_shift_roster WHERE group_id = ? AND user_id = ? AND work_date = ?')
      .get(group.id, user.id, workDate);
    if (roster) {
      if (roster.is_day_off || !roster.shift_id) return { shift: null, is_day_off: true, holiday_name: null };
      const sh = db.prepare('SELECT * FROM work_shifts WHERE id = ?').get(roster.shift_id);
      if (sh) return { shift: sh, is_day_off: false, holiday_name: null };
    }
  }

  const dow = DOW_KEYS[new Date(`${workDate}T12:00:00+07:00`).getUTCDay()];
  const weeklyMap = group.weekly_shifts && typeof group.weekly_shifts === 'object' ? group.weekly_shifts : {};
  const hasExplicitWeekly = Object.keys(weeklyMap).length > 0;
  if (!workEntry && !hasExplicitWeekly && (dow === 'sat' || dow === 'sun')) {
    return { shift: null, is_day_off: true, holiday_name: null };
  }
  const assignedId = workEntry ? group.default_shift_id || 'shift-standard' : weeklyMap[dow];
  if (!assignedId && !workEntry && hasExplicitWeekly && Object.prototype.hasOwnProperty.call(weeklyMap, dow)) {
    return { shift: null, is_day_off: true, holiday_name: null };
  }
  // Honor explicit per-user shift override when inside a catch-all fixed group
  const useUserShiftOverride =
    !workEntry &&
    group.required_mode === 'all' &&
    group.shift_type === 'fixed' &&
    user?.shift_id &&
    user.shift_id !== 'shift-standard' &&
    (!assignedId || assignedId === group.default_shift_id);
  const chosenShiftId = useUserShiftOverride ? userShiftId : assignedId || group.default_shift_id || userShiftId;
  const sh = db.prepare('SELECT * FROM work_shifts WHERE id = ?').get(chosenShiftId) || fallbackShift;
  return { shift: sh, is_day_off: false, holiday_name: null };
}

export function evaluateCheckinPolicy(db, user, payload = {}, nowIso = new Date().toISOString()) {
  const ctx = findUserAttendanceGroup(db, user);
  const { workDate } = toVnDateParts(nowIso);
  if (!ctx) {
    const shift = resolveShiftForDate(db, user, null, workDate).shift;
    return { ok: true, group: null, shift, is_offsite: false, attendance_context: payload.attendance_context || 'normal' };
  }

  const { group } = ctx;
  const resolved = resolveShiftForDate(db, user, group, workDate);
  const attCtx = ['normal', 'out_of_office', 'business_trip'].includes(payload.attendance_context)
    ? payload.attendance_context
    : 'normal';

  const hasPhoto = Boolean(String(payload.photo_url || '').trim());
  if (group.require_photo && !hasPhoto) {
    return {
      ok: false,
      status: 400,
      code: 'ATTENDANCE_PHOTO_REQUIRED',
      error: 'Nhóm chấm công yêu cầu chụp ảnh xác thực khi chấm công',
    };
  }

  // Out-of-office or business trip policy exemption when policy permits
  const activePolicy = attCtx === 'out_of_office' ? group.ooo_policy : attCtx === 'business_trip' ? group.business_trip_policy : null;
  if (activePolicy && ['no_clock', 'shift_edges', 'leave_and_return'].includes(activePolicy)) {
    return { ok: true, group, shift: resolved.shift, is_offsite: true, attendance_context: attCtx };
  }

  const hasIpRules = Array.isArray(group.ip_rules) && group.ip_rules.length > 0;
  // If no location/network restriction is configured, allow open check-in
  if (!group.gps_enabled && !group.wifi_enabled && !hasIpRules) {
    return { ok: true, group, shift: resolved.shift, is_offsite: false, verified_by: 'open', attendance_context: attCtx };
  }

  let gpsMatched = false;
  const hasGpsCoords =
    payload.gps_lat !== undefined &&
    payload.gps_lat !== null &&
    payload.gps_lng !== undefined &&
    payload.gps_lng !== null &&
    !Number.isNaN(Number(payload.gps_lat)) &&
    !Number.isNaN(Number(payload.gps_lng));
  const hasAccuracy =
    payload.gps_accuracy !== undefined &&
    payload.gps_accuracy !== null &&
    payload.gps_accuracy !== '' &&
    !Number.isNaN(Number(payload.gps_accuracy));
  if (group.gps_enabled && hasGpsCoords && hasAccuracy && Number(payload.gps_accuracy) > 100) {
    const accuracy = Math.round(Number(payload.gps_accuracy));
    return {
      ok: false,
      status: 400,
      code: 'ATTENDANCE_GPS_ACCURACY',
      params: { accuracy },
      error: `Độ chính xác GPS kém (${accuracy}m > 100m). Vui lòng bật vị trí chính xác cao và thử lại.`,
    };
  }
  if (group.gps_enabled && hasGpsCoords && (group.gps_locations || []).length > 0) {
    const lat = Number(payload.gps_lat);
    const lng = Number(payload.gps_lng);
    for (const loc of group.gps_locations) {
      const dist = haversineMeters(lat, lng, Number(loc.lat), Number(loc.lng));
      if (dist <= Number(loc.radius_m || 200)) {
        gpsMatched = true;
        break;
      }
    }
  }

  let wifiMatched = false;
  const cleanBssid = String(payload.wifi_bssid || '').trim().toUpperCase();
  if (group.wifi_enabled && cleanBssid && (group.wifi_bssids || []).length > 0) {
    wifiMatched = group.wifi_bssids.some((w) => String(w.bssid || '').trim().toUpperCase() === cleanBssid);
  }

  let ipMatched = false;
  const cleanIp = normalizeClientIp(payload.client_ip);
  if (hasIpRules && cleanIp) {
    ipMatched = group.ip_rules.some((rule) => matchesIpRule(cleanIp, rule));
  }

  const matchedAny = gpsMatched || wifiMatched || ipMatched;
  if (!matchedAny) {
    if (!group.allow_offsite) {
      return {
        ok: false,
        status: 400,
        code: 'ATTENDANCE_OUT_OF_RANGE',
        error: 'Vị trí GPS, Wi-Fi hoặc IP hiện tại không nằm trong phạm vi chấm công được phép',
      };
    }
    return { ok: true, group, shift: resolved.shift, is_offsite: true, verified_by: 'offsite', attendance_context: attCtx };
  }

  const verifiedBy = gpsMatched ? 'gps' : wifiMatched ? 'wifi' : 'ip';
  return { ok: true, group, shift: resolved.shift, is_offsite: false, verified_by: verifiedBy, attendance_context: attCtx };
}

function validateGroupPayload(body) {
  const name = String(body?.name || '').trim();
  if (!name) return { error: 'Vui lòng nhập tên nhóm chấm công' };
  if (name.length > 64) return { error: 'Tên nhóm chấm công tối đa 64 ký tự' };
  const shift_type = body?.shift_type || 'fixed';
  if (!SHIFT_TYPES.includes(shift_type)) return { error: 'Loại ca làm việc không hợp lệ' };
  const ooo_policy = body?.ooo_policy || 'no_clock';
  const business_trip_policy = body?.business_trip_policy || 'no_clock';
  if (!POLICY_MODES.includes(ooo_policy) || !POLICY_MODES.includes(business_trip_policy)) {
    return { error: 'Chính sách chấm công vắng mặt / công tác không hợp lệ' };
  }
  const gpsLocations = Array.isArray(body?.gps_locations) ? body.gps_locations : [];
  for (const loc of gpsLocations) {
    const lat = Number(loc.lat);
    const lng = Number(loc.lng);
    const rad = Number(loc.radius_m || 200);
    if (Number.isNaN(lat) || lat < -90 || lat > 90 || Number.isNaN(lng) || lng < -180 || lng > 180) {
      return { error: `Tọa độ GPS không hợp lệ cho "${loc.name || 'Vị trí'}"` };
    }
    if (rad < 50 || rad > 5000) {
      return { error: 'Bán kính GPS phải từ 50m đến 5.000m' };
    }
  }
  const wifiList = Array.isArray(body?.wifi_bssids) ? body.wifi_bssids : [];
  for (const w of wifiList) {
    if (!MAC_REGEX.test(String(w.bssid || '').trim())) {
      return { error: `Địa chỉ BSSID không đúng định dạng MAC (VD: AA:BB:CC:DD:EE:FF): ${w.bssid || ''}` };
    }
  }
  return {
    ok: true,
    name,
    shift_type,
    ooo_policy,
    business_trip_policy,
    gpsLocations: gpsLocations.map((l) => ({
      id: l.id || `loc-${uuid().slice(0, 6)}`,
      name: String(l.name || 'Vị trí văn phòng').trim(),
      address: String(l.address || '').trim(),
      lat: Number(l.lat),
      lng: Number(l.lng),
      radius_m: Number(l.radius_m || 200),
    })),
    wifiList: wifiList.map((w) => ({
      id: w.id || `wifi-${uuid().slice(0, 6)}`,
      ssid: String(w.ssid || 'Wi-Fi Văn phòng').trim(),
      bssid: String(w.bssid).trim().toUpperCase(),
    })),
  };
}

export function createAttendanceGroupsRouter({ db, broadcast }) {
  const router = express.Router();
  const canManage = (req) => hasPermission(db, req.user, '*') || hasPermission(db, req.user, 'approval:decide');

  router.get('/attendance/holidays', requireAuth, (req, res) => {
    const year = Number(req.query.year) || 2026;
    res.json({ year, country: 'VN', holidays: getVietnamPublicHolidays(year) });
  });

  router.get('/attendance/groups', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const rows = db.prepare('SELECT * FROM attendance_groups WHERE org_id = ? ORDER BY created_at ASC').all(orgId);
    res.json(rows.map((r) => serializeGroup(db, r)));
  });

  router.get('/attendance/groups/my', requireAuth, (req, res) => {
    const found = findUserAttendanceGroup(db, req.user);
    const { workDate } = toVnDateParts(new Date().toISOString());
    const todayInfo = resolveShiftForDate(db, req.user, found?.group || null, workDate);
    const shifts = db.prepare('SELECT * FROM work_shifts WHERE org_id = ?').all(getUserOrgId(req));
    res.json({
      group: found?.group || null,
      is_optional: Boolean(found?.is_optional),
      today: {
        work_date: workDate,
        shift: todayInfo.shift,
        is_day_off: todayInfo.is_day_off,
        holiday_name: todayInfo.holiday_name,
      },
      shifts,
    });
  });

  router.post('/attendance/groups/preview-members', requireAuth, (req, res) => {
    if (!canManage(req)) return res.status(403).json({ error: 'Bạn không có quyền xem trước danh sách nhóm chấm công' });
    const orgId = getUserOrgId(req);
    const {
      required_mode = 'all',
      required_rules = [],
      optional_mode = 'none',
      optional_rules = [],
      exclude_group_id = null,
    } = req.body || {};
    const required_users = resolveGroupMembers(db, orgId, required_mode, required_rules);
    const optional_users = resolveGroupMembers(db, orgId, optional_mode, optional_rules);

    const otherGroups = db.prepare('SELECT * FROM attendance_groups WHERE org_id = ?').all(orgId)
      .filter((g) => g.id !== exclude_group_id)
      .map((g) => serializeGroup(db, g));

    const conflicts = [];
    for (const u of required_users) {
      const existing = otherGroups.find((g) => g.required_member_ids.includes(u.id));
      if (existing) {
        conflicts.push({ user_id: u.id, user_name: u.name, existing_group_id: existing.id, existing_group_name: existing.name });
      }
    }
    res.json({ required_users, optional_users, conflicts });
  });

  router.post('/attendance/groups', requireAuth, (req, res) => {
    if (!canManage(req)) return res.status(403).json({ error: 'Chỉ quản trị viên hoặc quản lý mới tạo được nhóm chấm công' });
    const v = validateGroupPayload(req.body);
    if (!v.ok) return res.status(400).json({ error: v.error });

    const orgId = getUserOrgId(req);
    const id = `grp-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    const b = req.body || {};

    db.prepare(
      `INSERT INTO attendance_groups (
        id, org_id, name, owner_ids_json, sub_owner_ids_json, timezone, relocation_sync,
        required_mode, required_rules_json, optional_mode, optional_rules_json,
        shift_type, default_shift_id, weekly_shifts_json, auto_public_holidays,
        special_workdays_json, special_offdays_json,
        gps_enabled, gps_locations_json, wifi_enabled, wifi_bssids_json, ip_rules_json,
        require_photo, allow_offsite, ooo_policy, business_trip_policy,
        max_corrections_per_month, ot_to_comp_leave, ot_comp_rate,
        created_by, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      id,
      orgId,
      v.name,
      JSON.stringify(Array.isArray(b.owner_ids) ? b.owner_ids : [req.user.id]),
      JSON.stringify(Array.isArray(b.sub_owner_ids) ? b.sub_owner_ids : []),
      String(b.timezone || 'Asia/Ho_Chi_Minh'),
      b.relocation_sync === false ? 0 : 1,
      b.required_mode || 'all',
      JSON.stringify(Array.isArray(b.required_rules) ? b.required_rules : []),
      b.optional_mode || 'none',
      JSON.stringify(Array.isArray(b.optional_rules) ? b.optional_rules : []),
      v.shift_type,
      b.default_shift_id || 'shift-standard',
      JSON.stringify(b.weekly_shifts && typeof b.weekly_shifts === 'object' ? b.weekly_shifts : {}),
      b.auto_public_holidays === false ? 0 : 1,
      JSON.stringify(Array.isArray(b.special_workdays) ? b.special_workdays : []),
      JSON.stringify(Array.isArray(b.special_offdays) ? b.special_offdays : []),
      b.gps_enabled ? 1 : 0,
      JSON.stringify(v.gpsLocations),
      b.wifi_enabled ? 1 : 0,
      JSON.stringify(v.wifiList),
      JSON.stringify(Array.isArray(b.ip_rules) ? b.ip_rules : []),
      b.require_photo ? 1 : 0,
      b.allow_offsite === false ? 0 : 1,
      v.ooo_policy,
      v.business_trip_policy,
      b.max_corrections_per_month !== undefined ? Math.max(0, Number(b.max_corrections_per_month) || 0) : 3,
      b.ot_to_comp_leave ? 1 : 0,
      Number(b.ot_comp_rate || 1),
      req.user.id,
      now,
      now,
    );

    const created = serializeGroup(db, db.prepare('SELECT * FROM attendance_groups WHERE id = ?').get(id));
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'attendance_group.create', target_type: 'attendance_group', target_id: id, detail: { name: v.name } });
    broadcast('attendance:group_updated', created, null, { orgId });
    res.status(201).json(created);
  });

  router.put('/attendance/groups/:id', requireAuth, (req, res) => {
    if (!canManage(req)) return res.status(403).json({ error: 'Chỉ quản trị viên hoặc quản lý mới sửa được nhóm chấm công' });
    const orgId = getUserOrgId(req);
    const existing = db.prepare('SELECT * FROM attendance_groups WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy nhóm chấm công' });

    const v = validateGroupPayload(req.body);
    if (!v.ok) return res.status(400).json({ error: v.error });
    const b = req.body || {};
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE attendance_groups SET
        name = ?, owner_ids_json = ?, sub_owner_ids_json = ?, timezone = ?, relocation_sync = ?,
        required_mode = ?, required_rules_json = ?, optional_mode = ?, optional_rules_json = ?,
        shift_type = ?, default_shift_id = ?, weekly_shifts_json = ?, auto_public_holidays = ?,
        special_workdays_json = ?, special_offdays_json = ?,
        gps_enabled = ?, gps_locations_json = ?, wifi_enabled = ?, wifi_bssids_json = ?, ip_rules_json = ?,
        require_photo = ?, allow_offsite = ?, ooo_policy = ?, business_trip_policy = ?,
        max_corrections_per_month = ?, ot_to_comp_leave = ?, ot_comp_rate = ?, updated_at = ?
       WHERE id = ? AND org_id = ?`,
    ).run(
      v.name,
      JSON.stringify(Array.isArray(b.owner_ids) ? b.owner_ids : parseJson(existing.owner_ids_json, [])),
      JSON.stringify(Array.isArray(b.sub_owner_ids) ? b.sub_owner_ids : parseJson(existing.sub_owner_ids_json, [])),
      String(b.timezone || existing.timezone),
      b.relocation_sync === undefined ? existing.relocation_sync : b.relocation_sync ? 1 : 0,
      b.required_mode || existing.required_mode,
      JSON.stringify(Array.isArray(b.required_rules) ? b.required_rules : parseJson(existing.required_rules_json, [])),
      b.optional_mode || existing.optional_mode,
      JSON.stringify(Array.isArray(b.optional_rules) ? b.optional_rules : parseJson(existing.optional_rules_json, [])),
      v.shift_type,
      b.default_shift_id !== undefined ? b.default_shift_id : existing.default_shift_id,
      JSON.stringify(b.weekly_shifts && typeof b.weekly_shifts === 'object' ? b.weekly_shifts : parseJson(existing.weekly_shifts_json, {})),
      b.auto_public_holidays === undefined ? existing.auto_public_holidays : b.auto_public_holidays ? 1 : 0,
      JSON.stringify(Array.isArray(b.special_workdays) ? b.special_workdays : parseJson(existing.special_workdays_json, [])),
      JSON.stringify(Array.isArray(b.special_offdays) ? b.special_offdays : parseJson(existing.special_offdays_json, [])),
      b.gps_enabled === undefined ? existing.gps_enabled : b.gps_enabled ? 1 : 0,
      JSON.stringify(v.gpsLocations),
      b.wifi_enabled === undefined ? existing.wifi_enabled : b.wifi_enabled ? 1 : 0,
      JSON.stringify(v.wifiList),
      JSON.stringify(Array.isArray(b.ip_rules) ? b.ip_rules : parseJson(existing.ip_rules_json, [])),
      b.require_photo === undefined ? existing.require_photo : b.require_photo ? 1 : 0,
      b.allow_offsite === undefined ? existing.allow_offsite : b.allow_offsite ? 1 : 0,
      v.ooo_policy,
      v.business_trip_policy,
      b.max_corrections_per_month !== undefined
        ? Math.max(0, Number(b.max_corrections_per_month) || 0)
        : Number(existing.max_corrections_per_month ?? 3),
      b.ot_to_comp_leave === undefined ? existing.ot_to_comp_leave : b.ot_to_comp_leave ? 1 : 0,
      b.ot_comp_rate !== undefined ? Number(b.ot_comp_rate || 1) : Number(existing.ot_comp_rate || 1),
      now,
      existing.id,
      orgId,
    );

    const updated = serializeGroup(db, db.prepare('SELECT * FROM attendance_groups WHERE id = ?').get(existing.id));
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'attendance_group.update', target_type: 'attendance_group', target_id: existing.id, detail: { name: v.name } });
    broadcast('attendance:group_updated', updated, null, { orgId });
    res.json(updated);
  });

  router.delete('/attendance/groups/:id', requireAuth, (req, res) => {
    if (!canManage(req)) return res.status(403).json({ error: 'Chỉ quản trị viên hoặc quản lý mới xóa được nhóm chấm công' });
    const orgId = getUserOrgId(req);
    const info = db.prepare('DELETE FROM attendance_groups WHERE id = ? AND org_id = ?').run(req.params.id, orgId);
    if (!info.changes) return res.status(404).json({ error: 'Không tìm thấy nhóm chấm công' });
    db.prepare('DELETE FROM attendance_shift_roster WHERE group_id = ?').run(req.params.id);
    broadcast('attendance:group_deleted', { id: req.params.id }, null, { orgId });
    res.json({ ok: true });
  });

  // ---------- Batch Import Wi-Fi BSSID ----------
  router.post('/attendance/groups/:id/wifi/batch-import', requireAuth, (req, res) => {
    if (!canManage(req)) return res.status(403).json({ error: 'Không có quyền cập nhật điểm Wi-Fi' });
    const orgId = getUserOrgId(req);
    const existing = db.prepare('SELECT * FROM attendance_groups WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy nhóm chấm công' });

    const rawLines = Array.isArray(req.body?.lines) ? req.body.lines : String(req.body?.lines || '').split(/\r?\n/);
    const current = parseJson(existing.wifi_bssids_json, []);
    const seen = new Set(current.map((w) => String(w.bssid).toUpperCase()));
    const valid = [];
    const invalid = [];

    for (const raw of rawLines) {
      const line = String(raw || '').trim();
      if (!line) continue;
      const parts = line.split(/[,\t;]/).map((s) => s.trim()).filter(Boolean);
      let ssid = 'Wi-Fi Văn phòng';
      let bssid = parts[0] || '';
      if (parts.length >= 2) {
        ssid = parts[0];
        bssid = parts[1];
      }
      const upper = bssid.toUpperCase();
      if (!MAC_REGEX.test(upper)) {
        invalid.push({ line, reason: 'Sai định dạng MAC (AA:BB:CC:DD:EE:FF)' });
        continue;
      }
      if (!seen.has(upper)) {
        seen.add(upper);
        const item = { id: `wifi-${uuid().slice(0, 6)}`, ssid, bssid: upper };
        current.push(item);
        valid.push(item);
      }
    }

    db.prepare('UPDATE attendance_groups SET wifi_enabled = 1, wifi_bssids_json = ?, updated_at = ? WHERE id = ?').run(
      JSON.stringify(current),
      new Date().toISOString(),
      existing.id,
    );
    res.json({ added: valid.length, valid, invalid, wifi_bssids: current });
  });

  // ---------- Scheduled Roster ----------
  router.get('/attendance/groups/:id/roster', requireAuth, (req, res) => {
    const orgId = getUserOrgId(req);
    const grp = db.prepare('SELECT * FROM attendance_groups WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!grp) return res.status(404).json({ error: 'Không tìm thấy nhóm chấm công' });
    const month = /^\d{4}-\d{2}$/.test(String(req.query.month || '')) ? String(req.query.month) : toVnDateParts(new Date().toISOString()).workDate.slice(0, 7);
    const rows = db
      .prepare('SELECT * FROM attendance_shift_roster WHERE group_id = ? AND work_date LIKE ? ORDER BY work_date ASC')
      .all(grp.id, `${month}-%`)
      .map((r) => ({ ...r, is_day_off: Boolean(r.is_day_off) }));
    res.json({ group_id: grp.id, month, entries: rows });
  });

  router.put('/attendance/groups/:id/roster', requireAuth, (req, res) => {
    if (!canManage(req)) return res.status(403).json({ error: 'Không có quyền phân ca theo lịch' });
    const orgId = getUserOrgId(req);
    const grp = db.prepare('SELECT * FROM attendance_groups WHERE id = ? AND org_id = ?').get(req.params.id, orgId);
    if (!grp) return res.status(404).json({ error: 'Không tìm thấy nhóm chấm công' });
    const entries = Array.isArray(req.body?.entries) ? req.body.entries : [];
    const validEntries = [];
    for (const e of entries) {
      if (!e?.user_id || !ISO_DATE.test(String(e.work_date || ''))) continue;
      if (!isUserInOrg(db, e.user_id, orgId)) {
        return res.status(404).json({ error: 'Không tìm thấy nhân sự trong tổ chức' });
      }
      if (!e.is_day_off && e.shift_id) {
        if (!requireOrgRow(db, 'work_shifts', e.shift_id, orgId)) {
          return res.status(404).json({ error: 'Không tìm thấy ca làm việc trong tổ chức' });
        }
      }
      validEntries.push(e);
    }
    const now = new Date().toISOString();
    const upsert = db.prepare(
      `INSERT INTO attendance_shift_roster (id, org_id, group_id, user_id, work_date, shift_id, is_day_off, updated_at)
       VALUES (?,?,?,?,?,?,?,?)
       ON CONFLICT(group_id, user_id, work_date) DO UPDATE SET shift_id = excluded.shift_id, is_day_off = excluded.is_day_off, updated_at = excluded.updated_at`,
    );
    let saved = 0;
    for (const e of validEntries) {
      upsert.run(`rst-${uuid().slice(0, 8)}`, orgId, grp.id, e.user_id, e.work_date, e.is_day_off ? null : e.shift_id || null, e.is_day_off ? 1 : 0, now);
      saved += 1;
    }
    res.json({ ok: true, saved });
  });

  router.get('/attendance/offsite-report', requireAuth, (req, res) => {
    if (!hasPermission(db, req.user, '*') && !hasPermission(db, req.user, 'attendance:view_all')) {
      return res.status(403).json({ error: 'Bạn không có quyền xem báo cáo chấm công ngoài vùng' });
    }
    const orgId = getUserOrgId(req);
    const month = /^\d{4}-\d{2}$/.test(String(req.query.month || ''))
      ? String(req.query.month)
      : toVnDateParts(new Date().toISOString()).workDate.slice(0, 7);
    const rows = db
      .prepare(
        `SELECT c.*, u.name AS user_name, u.department
         FROM checkins c
         JOIN users u ON c.user_id = u.id
         WHERE c.is_offsite = 1
           AND COALESCE(c.work_date, substr(c.checked_in_at, 1, 10)) LIKE ?
           AND COALESCE(c.org_id, 'org-ekotech') = ?
         ORDER BY c.checked_in_at DESC`,
      )
      .all(`${month}-%`, orgId);
    res.json({ month, items: rows });
  });

  return router;
}
