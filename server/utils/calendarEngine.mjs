import { parseJson } from '../db.mjs';
import { DEFAULT_TIME_ZONE, normalizeTimeZone, tzOffsetMs, zonedWallToUtcMs } from './timezones.mjs';

export const VN_OFFSET_MS = 7 * 3600_000;
export const DAY_MS = 86_400_000;

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const HHMM_RE = /^\d{1,2}:\d{2}(?::\d{2})?$/;
const WEEKDAY_CODES = ['SU', 'MO', 'TU', 'WE', 'TH', 'FR', 'SA'];
const VALID_FREQS = new Set(['DAILY', 'WEEKLY', 'MONTHLY', 'YEARLY']);
export const VALID_VISIBILITIES = new Set(['public', 'busy_only', 'private']);

function pad2(n) {
  return String(n).padStart(2, '0');
}

function pad4(n) {
  return String(n).padStart(4, '0');
}

// The vn* helpers take an optional IANA time zone; without one they keep Vietnam time.
export function vnLocalToUtcMs(dateStr, hhmm = '09:00', tz = DEFAULT_TIME_ZONE) {
  if (!ISO_DATE_RE.test(String(dateStr || '').trim())) return Number.NaN;
  const [y, m, d] = String(dateStr).trim().split('-').map(Number);
  const tMatch = String(hhmm || '09:00').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  const hh = tMatch ? Number(tMatch[1]) : 9;
  const mm = tMatch ? Number(tMatch[2]) : 0;
  const ss = tMatch && tMatch[3] ? Number(tMatch[3]) : 0;
  if (hh < 0 || hh > 23 || mm < 0 || mm > 59 || ss < 0 || ss > 59) return Number.NaN;
  // Guard calendar rollover like Feb 31
  const roll = new Date(Date.UTC(y, m - 1, d));
  if (roll.getUTCFullYear() !== y || roll.getUTCMonth() !== m - 1 || roll.getUTCDate() !== d) {
    return Number.NaN;
  }
  return zonedWallToUtcMs(y, m, d, hh, mm, ss, tz);
}

export function vnLocalToUtcIso(dateStr, hhmm = '09:00', tz = DEFAULT_TIME_ZONE) {
  const ms = vnLocalToUtcMs(dateStr, hhmm, tz);
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function utcIsoToVnParts(isoOrMs, tz = DEFAULT_TIME_ZONE) {
  const ms = typeof isoOrMs === 'number' ? isoOrMs : Date.parse(String(isoOrMs || ''));
  if (!Number.isFinite(ms)) return null;
  const vn = new Date(ms + tzOffsetMs(tz, ms));
  const year = vn.getUTCFullYear();
  const month = vn.getUTCMonth() + 1;
  const day = vn.getUTCDate();
  const hour = vn.getUTCHours();
  const minute = vn.getUTCMinutes();
  const second = vn.getUTCSeconds();
  const dow = vn.getUTCDay();
  return {
    ms,
    year,
    month,
    day,
    hour,
    minute,
    second,
    dow,
    weekdayCode: WEEKDAY_CODES[dow],
    date: `${pad4(year)}-${pad2(month)}-${pad2(day)}`,
    time: `${pad2(hour)}:${pad2(minute)}`,
  };
}

export function addVnDays(dateStr, deltaDays) {
  const ms = vnLocalToUtcMs(dateStr, '12:00');
  if (!Number.isFinite(ms)) return dateStr;
  return utcIsoToVnParts(ms + deltaDays * DAY_MS).date;
}

export function vnDayStartUtcMs(dateStr, tz = DEFAULT_TIME_ZONE) {
  return vnLocalToUtcMs(dateStr, '00:00', tz);
}

export function vnDayEndUtcMs(dateStr, tz = DEFAULT_TIME_ZONE) {
  const next = addVnDays(dateStr, 1);
  const end = vnLocalToUtcMs(next, '00:00', tz);
  return Number.isFinite(end) ? end - 1 : Number.NaN;
}

export function normalizeReminders(raw) {
  if (raw === undefined || raw === null) return [15];
  const arr = Array.isArray(raw) ? raw : parseJson(raw, [15]);
  if (!Array.isArray(arr)) return [15];
  const clean = Array.from(
    new Set(
      arr
        .map((x) => Number(x))
        .filter((n) => Number.isFinite(n) && n >= 0 && n <= 10080),
    ),
  ).sort((a, b) => a - b);
  return clean;
}

export function normalizeVisibility(raw) {
  const v = String(raw || 'public').trim();
  return VALID_VISIBILITIES.has(v) ? v : 'public';
}

export function normalizeEventTiming(input = {}, existing = null) {
  const rawTz = input.timezone !== undefined && input.timezone !== null && String(input.timezone).trim() !== ''
    ? input.timezone
    : existing?.timezone || DEFAULT_TIME_ZONE;
  const timezone = normalizeTimeZone(rawTz);
  if (!timezone) {
    return { error: 'Múi giờ không hợp lệ' };
  }
  const tz = timezone;
  const allDay =
    input.all_day !== undefined
      ? Boolean(input.all_day)
      : existing?.all_day !== undefined
      ? Boolean(existing.all_day)
      : false;

  const hasExplicitStartAt = input.start_at !== undefined && input.start_at !== null && String(input.start_at).trim() !== '';
  const hasExplicitEndAt = input.end_at !== undefined && input.end_at !== null && String(input.end_at).trim() !== '';

  let startMs = Number.NaN;
  let endMs = Number.NaN;

  if (allDay) {
    let startDate = String(input.event_date || '').trim();
    if (!ISO_DATE_RE.test(startDate) && hasExplicitStartAt) {
      startDate = utcIsoToVnParts(String(input.start_at), tz)?.date || '';
    }
    if (!ISO_DATE_RE.test(startDate) && existing) {
      startDate = existing.event_date || utcIsoToVnParts(existing.start_at, tz)?.date || '';
    }
    if (!ISO_DATE_RE.test(startDate)) {
      return { error: 'Ngày bắt đầu sự kiện không hợp lệ' };
    }

    let endDate = String(input.end_date || '').trim();
    if (!ISO_DATE_RE.test(endDate) && hasExplicitEndAt) {
      const p = utcIsoToVnParts(String(input.end_at), tz);
      endDate = p?.date || '';
    }
    if (!ISO_DATE_RE.test(endDate)) {
      endDate = startDate;
    }
    if (endDate < startDate) {
      return { error: 'Ngày kết thúc phải cùng hoặc sau ngày bắt đầu' };
    }
    startMs = vnLocalToUtcMs(startDate, '00:00', tz);
    endMs = vnLocalToUtcMs(endDate, '23:59', tz) + 59_000;
  } else if (hasExplicitStartAt || hasExplicitEndAt) {
    const startRaw = hasExplicitStartAt
      ? String(input.start_at).trim()
      : existing?.start_at || vnLocalToUtcIso(existing?.event_date, existing?.start_time || '09:00', tz);
    const endRaw = hasExplicitEndAt
      ? String(input.end_at).trim()
      : existing?.end_at || vnLocalToUtcIso(existing?.event_date, existing?.end_time || '10:00', tz);
    startMs = Date.parse(startRaw);
    endMs = Date.parse(endRaw);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
      return { error: 'Thời gian bắt đầu hoặc kết thúc (ISO) không hợp lệ' };
    }
    if (endMs <= startMs) {
      return { error: 'Thời gian kết thúc phải sau thời gian bắt đầu' };
    }
  } else {
    const startDate = String(input.event_date || existing?.event_date || '').trim();
    const startTime = String(input.start_time || existing?.start_time || '09:00').trim();
    const endTime = String(input.end_time || existing?.end_time || '10:00').trim();
    if (!ISO_DATE_RE.test(startDate) || !HHMM_RE.test(startTime) || !HHMM_RE.test(endTime)) {
      return { error: 'Ngày hoặc giờ sự kiện không hợp lệ' };
    }
    let endDate = String(input.end_date || '').trim();
    if (!ISO_DATE_RE.test(endDate)) {
      if (endTime < startTime) {
        // Overnight shift/event
        endDate = addVnDays(startDate, 1);
      } else {
        endDate = startDate;
      }
    }
    startMs = vnLocalToUtcMs(startDate, startTime, tz);
    endMs = vnLocalToUtcMs(endDate, endTime, tz);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
      return { error: 'Không thể quy đổi giờ cho sự kiện' };
    }
    if (endMs <= startMs) {
      return { error: 'Thời gian kết thúc phải sau thời gian bắt đầu' };
    }
  }

  const startVn = utcIsoToVnParts(startMs, tz);
  const endVn = utcIsoToVnParts(endMs, tz);
  if (!startVn || !endVn) {
    return { error: 'Mốc thời gian sự kiện không hợp lệ' };
  }

  return {
    start_at: new Date(startMs).toISOString(),
    end_at: new Date(endMs).toISOString(),
    startMs,
    endMs,
    timezone,
    all_day: allDay,
    event_date: startVn.date,
    start_time: allDay ? '00:00' : startVn.time,
    end_date: endVn.date,
    end_time: allDay ? '23:59' : endVn.time,
  };
}

// ==================== RRULE ENGINE ====================

export function parseRrule(rawRrule) {
  const s = String(rawRrule || '').trim().replace(/^RRULE:/i, '');
  if (!s) return null;
  const parts = s.split(';').filter(Boolean);
  const rule = {
    freq: '',
    interval: 1,
    count: null,
    untilMs: null,
    untilRaw: null,
    byDay: [],
    byMonthDay: [],
    byMonth: [],
    bySetPos: [],
    wkst: 'MO',
  };

  for (const part of parts) {
    const eq = part.indexOf('=');
    if (eq <= 0) return null;
    const key = part.slice(0, eq).trim().toUpperCase();
    const val = part.slice(eq + 1).trim();
    if (key === 'FREQ') {
      const f = val.toUpperCase();
      if (!VALID_FREQS.has(f)) return null;
      rule.freq = f;
    } else if (key === 'INTERVAL') {
      const n = Number(val);
      if (!Number.isInteger(n) || n < 1 || n > 365) return null;
      rule.interval = n;
    } else if (key === 'COUNT') {
      const n = Number(val);
      if (!Number.isInteger(n) || n < 1 || n > 730) return null;
      rule.count = n;
    } else if (key === 'UNTIL') {
      rule.untilRaw = val;
      if (/^\d{4}-\d{2}-\d{2}$/.test(val)) {
        rule.untilMs = vnDayEndUtcMs(val);
      } else if (/^\d{8}$/.test(val)) {
        const isoD = `${val.slice(0, 4)}-${val.slice(4, 6)}-${val.slice(6, 8)}`;
        rule.untilMs = vnDayEndUtcMs(isoD);
      } else if (/^\d{8}T\d{6}Z$/.test(val)) {
        const iso = `${val.slice(0, 4)}-${val.slice(4, 6)}-${val.slice(6, 8)}T${val.slice(9, 11)}:${val.slice(11, 13)}:${val.slice(13, 15)}Z`;
        rule.untilMs = Date.parse(iso);
      } else {
        const ms = Date.parse(val);
        rule.untilMs = Number.isFinite(ms) ? ms : null;
      }
      if (!Number.isFinite(rule.untilMs)) return null;
    } else if (key === 'BYDAY') {
      const items = val.split(',').map((x) => x.trim().toUpperCase()).filter(Boolean);
      for (const item of items) {
        if (!/^([+-]?\d+)?(MO|TU|WE|TH|FR|SA|SU)$/.test(item)) return null;
      }
      rule.byDay = items;
    } else if (key === 'BYMONTHDAY') {
      const items = val.split(',').map(Number);
      if (items.some((n) => !Number.isInteger(n) || n === 0 || n < -31 || n > 31)) return null;
      rule.byMonthDay = items;
    } else if (key === 'BYMONTH') {
      const items = val.split(',').map(Number);
      if (items.some((n) => !Number.isInteger(n) || n < 1 || n > 12)) return null;
      rule.byMonth = items;
    } else if (key === 'BYSETPOS') {
      const items = val.split(',').map(Number);
      if (items.length === 0 || items.some((n) => !Number.isInteger(n) || n === 0 || n < -366 || n > 366)) return null;
      rule.bySetPos = items;
    } else if (key === 'WKST') {
      const code = val.toUpperCase();
      if (!WEEKDAY_CODES.includes(code)) return null;
      rule.wkst = code;
    }
  }

  if (!rule.freq) return null;
  return rule;
}

export function validateRrule(rawRrule) {
  if (rawRrule === undefined || rawRrule === null || String(rawRrule).trim() === '') {
    return { ok: true, normalized: null };
  }
  const clean = String(rawRrule).trim().replace(/^RRULE:/i, '').toUpperCase();
  const parsed = parseRrule(clean);
  if (!parsed) {
    return { ok: false, error: 'Định dạng quy tắc lặp (RRULE) không hợp lệ' };
  }
  return { ok: true, normalized: clean };
}

export function formatIcsUntilUtc(ms) {
  const d = new Date(ms);
  return `${pad4(d.getUTCFullYear())}${pad2(d.getUTCMonth() + 1)}${pad2(d.getUTCDate())}T${pad2(d.getUTCHours())}${pad2(d.getUTCMinutes())}${pad2(d.getUTCSeconds())}Z`;
}

export function truncateRruleBefore(rawRrule, beforeUtcIso) {
  const beforeMs = Date.parse(beforeUtcIso);
  if (!Number.isFinite(beforeMs)) return rawRrule;
  const clean = String(rawRrule || '').trim().replace(/^RRULE:/i, '');
  const kept = clean
    .split(';')
    .filter(Boolean)
    .filter((p) => !/^COUNT=/i.test(p) && !/^UNTIL=/i.test(p));
  const untilMs = beforeMs - 1000;
  kept.push(`UNTIL=${formatIcsUntilUtc(untilMs)}`);
  return kept.join(';');
}

export function adjustRruleForSplit(masterStartIso, rawRrule, splitStartIso) {
  const rule = parseRrule(rawRrule);
  if (!rule || rule.count === null) return rawRrule;
  const masterMs = Date.parse(masterStartIso);
  const splitMs = Date.parse(splitStartIso);
  if (!Number.isFinite(masterMs) || !Number.isFinite(splitMs)) return rawRrule;
  const beforeCount = generateRuleOccurrenceStarts(masterMs, rawRrule, splitMs - 1, rule.count).length;
  const remaining = Math.max(1, rule.count - beforeCount);
  return String(rawRrule).replace(/COUNT=\d+/i, `COUNT=${remaining}`);
}

function daysInMonthUtc(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

function applyBySetPos(sortedItems, bySetPos) {
  if (!Array.isArray(bySetPos) || bySetPos.length === 0 || sortedItems.length === 0) {
    return sortedItems;
  }
  const selected = new Set();
  for (const pos of bySetPos) {
    const idx = pos > 0 ? pos - 1 : sortedItems.length + pos;
    if (idx >= 0 && idx < sortedItems.length) {
      selected.add(sortedItems[idx]);
    }
  }
  return Array.from(selected).sort((a, b) => a - b);
}

function generateRuleOccurrenceStarts(masterStartMs, rruleStr, rangeEndMs, maxOccurrences = 1000, tz = DEFAULT_TIME_ZONE) {
  // Occurrences repeat on the event's own wall clock, so 09:00 stays 09:00 across DST.
  const rule = parseRrule(rruleStr);
  if (!rule) return [masterStartMs];

  const baseVn = utcIsoToVnParts(masterStartMs, tz);
  if (!baseVn) return [masterStartMs];

  const untilCap = rule.untilMs !== null ? Math.min(rule.untilMs, rangeEndMs) : rangeEndMs;
  if (masterStartMs > untilCap) return [];

  const timeStr = `${pad2(baseVn.hour)}:${pad2(baseVn.minute)}:${pad2(baseVn.second)}`;
  const results = [];

  if (rule.freq === 'DAILY') {
    for (let step = 0; step < maxOccurrences * rule.interval; step += rule.interval) {
      const dateStr = addVnDays(baseVn.date, step);
      const occMs = vnLocalToUtcMs(dateStr, timeStr, tz);
      if (!Number.isFinite(occMs) || occMs > untilCap) break;
      if (occMs >= masterStartMs) {
        results.push(occMs);
        if (rule.count !== null && results.length >= rule.count) break;
      }
      if (results.length >= maxOccurrences) break;
    }
    return results;
  }

  if (rule.freq === 'WEEKLY') {
    const byDays = rule.byDay.length > 0 ? rule.byDay.map((d) => d.replace(/^[+-]?\d+/, '')) : [baseVn.weekdayCode];
    const wkstDow = Math.max(0, WEEKDAY_CODES.indexOf(rule.wkst || 'MO'));
    const offsetFromWkst = (baseVn.dow - wkstDow + 7) % 7;
    const baseWeekStartDate = addVnDays(baseVn.date, -offsetFromWkst);

    for (let weekIdx = 0; results.length < maxOccurrences && weekIdx < 520; weekIdx += rule.interval) {
      const weekStartDate = addVnDays(baseWeekStartDate, weekIdx * 7);
      const weekStartMs = vnLocalToUtcMs(weekStartDate, '00:00', tz);
      if (weekStartMs > untilCap) break;

      const periodMatches = [];
      for (let dOffset = 0; dOffset < 7; dOffset += 1) {
        const dStr = addVnDays(weekStartDate, dOffset);
        const occMs = vnLocalToUtcMs(dStr, timeStr, tz);
        if (!Number.isFinite(occMs)) continue;
        const p = utcIsoToVnParts(occMs, tz);
        if (p && byDays.includes(p.weekdayCode)) {
          periodMatches.push(occMs);
        }
      }
      const filteredMatches = applyBySetPos(periodMatches, rule.bySetPos);
      for (const occMs of filteredMatches) {
        if (occMs < masterStartMs) continue;
        if (occMs > untilCap) return results;
        results.push(occMs);
        if (rule.count !== null && results.length >= rule.count) return results;
        if (results.length >= maxOccurrences) return results;
      }
    }
    return results;
  }

  if (rule.freq === 'MONTHLY') {
    for (let mOffset = 0; results.length < maxOccurrences && mOffset < 240; mOffset += rule.interval) {
      const totalMonths = baseVn.year * 12 + (baseVn.month - 1) + mOffset;
      const targetYear = Math.floor(totalMonths / 12);
      const targetMonth = (totalMonths % 12) + 1;
      const totalDays = daysInMonthUtc(targetYear, targetMonth);

      const candidateDays = new Set();
      if (rule.byDay.length > 0) {
        for (const token of rule.byDay) {
          const m = token.match(/^([+-]?\d+)?(MO|TU|WE|TH|FR|SA|SU)$/);
          if (!m) continue;
          const nth = m[1] ? Number(m[1]) : null;
          const code = m[2];
          const targetDow = WEEKDAY_CODES.indexOf(code);
          const matchingDays = [];
          for (let d = 1; d <= totalDays; d += 1) {
            if (new Date(Date.UTC(targetYear, targetMonth - 1, d)).getUTCDay() === targetDow) {
              matchingDays.push(d);
            }
          }
          if (nth === null) {
            matchingDays.forEach((d) => candidateDays.add(d));
          } else if (nth > 0 && nth <= matchingDays.length) {
            candidateDays.add(matchingDays[nth - 1]);
          } else if (nth < 0 && matchingDays.length + nth >= 0) {
            candidateDays.add(matchingDays[matchingDays.length + nth]);
          }
        }
      } else {
        const targetMdList = rule.byMonthDay.length > 0 ? rule.byMonthDay : [baseVn.day];
        for (const md of targetMdList) {
          const d = md > 0 ? md : totalDays + 1 + md;
          if (d >= 1 && d <= totalDays) candidateDays.add(d);
        }
      }

      const sortedDays = applyBySetPos(Array.from(candidateDays).sort((a, b) => a - b), rule.bySetPos);
      for (const d of sortedDays) {
        const dStr = `${pad4(targetYear)}-${pad2(targetMonth)}-${pad2(d)}`;
        const occMs = vnLocalToUtcMs(dStr, timeStr, tz);
        if (!Number.isFinite(occMs) || occMs < masterStartMs) continue;
        if (occMs > untilCap) return results;
        results.push(occMs);
        if (rule.count !== null && results.length >= rule.count) return results;
        if (results.length >= maxOccurrences) return results;
      }
    }
    return results;
  }

  if (rule.freq === 'YEARLY') {
    const months = rule.byMonth.length > 0 ? rule.byMonth : [baseVn.month];
    for (let yOffset = 0; results.length < maxOccurrences && yOffset < 50; yOffset += rule.interval) {
      const targetYear = baseVn.year + yOffset;
      const yearCandidates = new Set();
      for (const targetMonth of months) {
        const maxD = daysInMonthUtc(targetYear, targetMonth);
        if (rule.byDay.length > 0) {
          for (const token of rule.byDay) {
            const m = token.match(/^([+-]?\d+)?(MO|TU|WE|TH|FR|SA|SU)$/);
            if (!m) continue;
            const nth = m[1] ? Number(m[1]) : null;
            const targetDow = WEEKDAY_CODES.indexOf(m[2]);
            const matchingDays = [];
            for (let d = 1; d <= maxD; d += 1) {
              if (new Date(Date.UTC(targetYear, targetMonth - 1, d)).getUTCDay() === targetDow) {
                matchingDays.push(d);
              }
            }
            const pickDays =
              nth === null
                ? matchingDays
                : nth > 0 && nth <= matchingDays.length
                  ? [matchingDays[nth - 1]]
                  : nth < 0 && matchingDays.length + nth >= 0
                    ? [matchingDays[matchingDays.length + nth]]
                    : [];
            for (const d of pickDays) {
              const occMs = vnLocalToUtcMs(`${pad4(targetYear)}-${pad2(targetMonth)}-${pad2(d)}`, timeStr, tz);
              if (Number.isFinite(occMs)) yearCandidates.add(occMs);
            }
          }
        } else {
          const daysList = rule.byMonthDay.length > 0 ? rule.byMonthDay : [baseVn.day];
          for (const rawD of daysList) {
            const d = rawD > 0 ? rawD : maxD + 1 + rawD;
            if (d < 1 || d > maxD) continue;
            const occMs = vnLocalToUtcMs(`${pad4(targetYear)}-${pad2(targetMonth)}-${pad2(d)}`, timeStr, tz);
            if (Number.isFinite(occMs)) yearCandidates.add(occMs);
          }
        }
      }
      const sortedYearOccs = applyBySetPos(Array.from(yearCandidates).sort((a, b) => a - b), rule.bySetPos);
      for (const occMs of sortedYearOccs) {
        if (occMs < masterStartMs) continue;
        if (occMs > untilCap) return results;
        results.push(occMs);
        if (rule.count !== null && results.length >= rule.count) return results;
        if (results.length >= maxOccurrences) return results;
      }
    }
    return results;
  }

  return [masterStartMs];
}

export function serializeEventRecord(row) {
  if (!row) return null;
  const startAt = row.start_at || vnLocalToUtcIso(row.event_date, row.start_time || '09:00');
  const endAt =
    row.end_at ||
    (() => {
      const sMs = vnLocalToUtcMs(row.event_date, row.start_time || '09:00');
      const eMs = vnLocalToUtcMs(
        row.end_time && row.start_time && row.end_time <= row.start_time ? addVnDays(row.event_date, 1) : row.event_date,
        row.end_time || '10:00',
      );
      return Number.isFinite(eMs) ? new Date(eMs).toISOString() : new Date((sMs || Date.now()) + 3600_000).toISOString();
    })();
  const rowTz = normalizeTimeZone(row.timezone) || DEFAULT_TIME_ZONE;
  const startVn = utcIsoToVnParts(startAt, rowTz);
  const endVn = utcIsoToVnParts(endAt, rowTz);

  return {
    ...row,
    start_at: startAt,
    end_at: endAt,
    timezone: rowTz,
    all_day: Boolean(row.all_day),
    event_date: startVn?.date || row.event_date,
    start_time: row.all_day ? '00:00' : startVn?.time || row.start_time,
    end_date: endVn?.date || row.event_date,
    end_time: row.all_day ? '23:59' : endVn?.time || row.end_time,
    rrule: row.rrule || null,
    exdates: parseJson(row.exdates_json, []),
    recurrence_parent_id: row.recurrence_parent_id || null,
    recurrence_instance_start: row.recurrence_instance_start || null,
    reminders: normalizeReminders(row.reminders_json),
    room_id: row.room_id || null,
    visibility: normalizeVisibility(row.visibility),
    minutes_doc_id: row.minutes_doc_id || null,
    chat_channel_id: row.chat_channel_id || null,
    attendees: parseJson(row.attendees_json, []),
    external_attendees: parseJson(row.external_attendees_json, []),
    ics_sequence: Number(row.ics_sequence || 0),
  };
}

export function expandEventOccurrences(rawMaster, rangeStartMs, rangeEndMs, rawOverrides = []) {
  const master = rawMaster.attendees ? rawMaster : serializeEventRecord(rawMaster);
  if (!master || !master.start_at || !master.end_at) return [];

  const startMs = Date.parse(master.start_at);
  const endMs = Date.parse(master.end_at);
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) return [];
  const durationMs = Math.max(60_000, endMs - startMs);

  const overrides = (rawOverrides || []).map((o) => (o.attendees ? o : serializeEventRecord(o)));
  const overriddenStarts = new Set(
    overrides.map((o) => o.recurrence_instance_start).filter(Boolean),
  );
  const exdateSet = new Set(
    (master.exdates || []).map((x) => String(x || '').trim()).filter(Boolean),
  );

  const out = [];
  if (!master.rrule) {
    if (startMs <= rangeEndMs && endMs >= rangeStartMs) {
      out.push({
        ...master,
        master_id: master.recurrence_parent_id || master.id,
        occurrence_id: `${master.id}::${master.start_at}`,
        occurrence_start: master.start_at,
        is_recurring: Boolean(master.recurrence_parent_id),
      });
    }
    return out;
  }

  // Generate occurrences whose interval [occStart, occEnd] intersects [rangeStartMs, rangeEndMs]
  const eventTz = normalizeTimeZone(master.timezone) || DEFAULT_TIME_ZONE;
  const occStarts = generateRuleOccurrenceStarts(startMs, master.rrule, rangeEndMs, 1000, eventTz);
  for (const occStartMs of occStarts) {
    const occStartIso = new Date(occStartMs).toISOString();
    const occEndMs = occStartMs + durationMs;
    const occEndIso = new Date(occEndMs).toISOString();
    const occStartVn = utcIsoToVnParts(occStartMs, eventTz);
    const occEndVn = utcIsoToVnParts(occEndMs, eventTz);

    if (exdateSet.has(occStartIso) || (occStartVn && exdateSet.has(occStartVn.date))) {
      continue;
    }
    if (overriddenStarts.has(occStartIso)) {
      continue;
    }
    if (occStartMs <= rangeEndMs && occEndMs >= rangeStartMs) {
      out.push({
        ...master,
        start_at: occStartIso,
        end_at: occEndIso,
        event_date: occStartVn?.date || master.event_date,
        start_time: master.all_day ? '00:00' : occStartVn?.time || master.start_time,
        end_date: occEndVn?.date || occStartVn?.date || master.end_date,
        end_time: master.all_day ? '23:59' : occEndVn?.time || master.end_time,
        master_id: master.id,
        occurrence_id: `${master.id}::${occStartIso}`,
        occurrence_start: occStartIso,
        is_recurring: true,
      });
    }
  }

  for (const ov of overrides) {
    const ovStartMs = Date.parse(ov.start_at);
    const ovEndMs = Date.parse(ov.end_at);
    if (Number.isFinite(ovStartMs) && Number.isFinite(ovEndMs) && ovStartMs <= rangeEndMs && ovEndMs >= rangeStartMs) {
      out.push({
        ...ov,
        master_id: master.id,
        occurrence_id: `${ov.id}::${ov.start_at}`,
        occurrence_start: ov.recurrence_instance_start || ov.start_at,
        is_recurring: true,
      });
    }
  }

  return out;
}

/**
 * Re-derives event_date / start_time / end_date / end_time on the viewer's clock.
 * All-day events keep their dates: a holiday on the 1st is the 1st everywhere.
 */
export function localizeEventForViewer(ev, viewerTz) {
  const tz = normalizeTimeZone(viewerTz);
  if (!ev || !tz) return ev;
  if (ev.all_day) return { ...ev, display_timezone: tz };
  const s = utcIsoToVnParts(ev.start_at, tz);
  const e = utcIsoToVnParts(ev.end_at, tz);
  if (!s || !e) return ev;
  return { ...ev, event_date: s.date, start_time: s.time, end_date: e.date, end_time: e.time, display_timezone: tz };
}

export function expandEventsInRange(db, { orgId = null, rangeStartMs, rangeEndMs, roomId = null, viewerTz = null }) {
  const params = [];
  let sql = 'SELECT * FROM calendar_events WHERE 1=1';
  if (orgId) {
    sql += " AND COALESCE(org_id, 'org-ekotech') = ?";
    params.push(orgId);
  }
  if (roomId) {
    sql += ' AND room_id = ?';
    params.push(roomId);
  }
  const rows = db.prepare(sql).all(...params);
  const serialized = rows.map(serializeEventRecord);

  const overridesByParent = new Map();
  const standaloneOrMasters = [];
  for (const ev of serialized) {
    if (ev.recurrence_parent_id) {
      if (!overridesByParent.has(ev.recurrence_parent_id)) {
        overridesByParent.set(ev.recurrence_parent_id, []);
      }
      overridesByParent.get(ev.recurrence_parent_id).push(ev);
    } else {
      standaloneOrMasters.push(ev);
    }
  }

  const expanded = [];
  const emittedOverrideIds = new Set();
  for (const master of standaloneOrMasters) {
    const ovs = overridesByParent.get(master.id) || [];
    for (const o of ovs) emittedOverrideIds.add(o.id);
    expanded.push(...expandEventOccurrences(master, rangeStartMs, rangeEndMs, ovs));
  }

  // Edge case: if filtering by roomId moved an override into another room while master has different/no room
  for (const ov of serialized) {
    if (ov.recurrence_parent_id && !emittedOverrideIds.has(ov.id)) {
      const ovStartMs = Date.parse(ov.start_at);
      const ovEndMs = Date.parse(ov.end_at);
      if (ovStartMs <= rangeEndMs && ovEndMs >= rangeStartMs) {
        expanded.push({
          ...ov,
          master_id: ov.recurrence_parent_id,
          occurrence_id: `${ov.id}::${ov.start_at}`,
          occurrence_start: ov.recurrence_instance_start || ov.start_at,
          is_recurring: true,
        });
      }
    }
  }

  expanded.sort((a, b) => Date.parse(a.start_at) - Date.parse(b.start_at));
  return viewerTz ? expanded.map((ev) => localizeEventForViewer(ev, viewerTz)) : expanded;
}

export function findRoomConflict(
  db,
  {
    orgId = 'org-ekotech',
    roomId,
    startAtIso,
    endAtIso,
    rrule = null,
    excludeEventId = null,
    excludeOccurrenceStart = null,
  },
) {
  if (!roomId) return null;
  const targetStartMs = Date.parse(startAtIso);
  const targetEndMs = Date.parse(endAtIso);
  if (!Number.isFinite(targetStartMs) || !Number.isFinite(targetEndMs)) return null;

  const durationMs = Math.max(60_000, targetEndMs - targetStartMs);
  const targetStarts = rrule
    ? generateRuleOccurrenceStarts(targetStartMs, rrule, targetStartMs + 180 * DAY_MS, 25)
    : [targetStartMs];
  const targetWindows = targetStarts.map((s) => ({ startMs: s, endMs: s + durationMs }));

  const minRange = Math.min(...targetWindows.map((w) => w.startMs));
  const maxRange = Math.max(...targetWindows.map((w) => w.endMs));

  const existingOccurrences = expandEventsInRange(db, {
    orgId,
    rangeStartMs: minRange,
    rangeEndMs: maxRange,
    roomId,
  });

  for (const existingOcc of existingOccurrences) {
    const existingMasterOrSelfId = existingOcc.id;
    if (excludeEventId && (existingMasterOrSelfId === excludeEventId || existingOcc.master_id === excludeEventId)) {
      if (!excludeOccurrenceStart) continue;
      if (existingOcc.occurrence_start === excludeOccurrenceStart || existingOcc.start_at === excludeOccurrenceStart) {
        continue;
      }
    }
    const exStart = Date.parse(existingOcc.start_at);
    const exEnd = Date.parse(existingOcc.end_at);
    for (const tw of targetWindows) {
      if (tw.startMs < exEnd && exStart < tw.endMs) {
        return {
          event_id: existingOcc.id,
          title: existingOcc.visibility === 'private' ? 'Phòng đã có lịch đặt' : existingOcc.title,
          start_at: existingOcc.start_at,
          end_at: existingOcc.end_at,
        };
      }
    }
  }
  return null;
}

export function maskEventForViewer(ev, viewerUserId) {
  if (!ev) return ev;
  const vis = normalizeVisibility(ev.visibility);
  const isParticipant =
    ev.creator_id === viewerUserId ||
    (Array.isArray(ev.attendees) && ev.attendees.includes(viewerUserId));

  if ((vis === 'private' || vis === 'busy_only') && !isParticipant) {
    return {
      id: ev.id,
      org_id: ev.org_id,
      title: 'Bận',
      description: '',
      start_at: ev.start_at,
      end_at: ev.end_at,
      timezone: ev.timezone || 'Asia/Ho_Chi_Minh',
      all_day: Boolean(ev.all_day),
      event_date: ev.event_date,
      start_time: ev.start_time,
      end_date: ev.end_date,
      end_time: ev.end_time,
      event_type: ev.event_type,
      room_or_link: '',
      room_id: null,
      attendees: [],
      reminders: [],
      visibility: vis,
      creator_id: ev.creator_id,
      master_id: ev.master_id || ev.id,
      occurrence_id: ev.occurrence_id || `${ev.id}::${ev.start_at}`,
      occurrence_start: ev.occurrence_start || ev.start_at,
      is_recurring: Boolean(ev.is_recurring || ev.rrule),
      masked: true,
      created_at: ev.created_at,
    };
  }
  return { ...ev, masked: false };
}

// ==================== RFC 5545 .ICS EXPORT & IMPORT ====================

function escapeIcsText(raw) {
  return String(raw || '')
    .replace(/\\/g, '\\\\')
    .replace(/\r?\n/g, '\\n')
    .replace(/,/g, '\\,')
    .replace(/;/g, '\\;');
}

function unescapeIcsText(raw) {
  return String(raw || '')
    .replace(/\\n/gi, '\n')
    .replace(/\\,/g, ',')
    .replace(/\\;/g, ';')
    .replace(/\\\\/g, '\\');
}

function formatIcsVnLocal(isoStr) {
  const p = utcIsoToVnParts(isoStr);
  if (!p) return '20260101T090000';
  return `${pad4(p.year)}${pad2(p.month)}${pad2(p.day)}T${pad2(p.hour)}${pad2(p.minute)}${pad2(p.second)}`;
}

function formatIcsDateOnly(dateStr) {
  return String(dateStr || '').replace(/-/g, '');
}

const ICS_PARTSTAT_MAP = {
  accepted: 'ACCEPTED',
  declined: 'DECLINED',
  tentative: 'TENTATIVE',
  pending: 'NEEDS-ACTION',
};

export function buildIcsCalendar(events, { usersById = {}, rsvpsByEventId = {}, viewerUserId = null, calName = 'EkoFlow Calendar' } = {}) {
  const dtStamp = formatIcsUntilUtc(Date.now());
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//EkoTech//EkoFlow Calendar//VI',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    `X-WR-CALNAME:${escapeIcsText(calName)}`,
    'X-WR-TIMEZONE:Asia/Ho_Chi_Minh',
    'BEGIN:VTIMEZONE',
    'TZID:Asia/Ho_Chi_Minh',
    'BEGIN:STANDARD',
    'DTSTART:19700101T000000',
    'TZOFFSETFROM:+0700',
    'TZOFFSETTO:+0700',
    'TZNAME:+07',
    'END:STANDARD',
    'END:VTIMEZONE',
  ];

  for (const rawEv of events) {
    const ev = viewerUserId ? maskEventForViewer(rawEv, viewerUserId) : rawEv;
    lines.push('BEGIN:VEVENT', `UID:${ev.id}@ekotech.io.vn`, `DTSTAMP:${dtStamp}`);

    if (ev.all_day) {
      const endPlus1 = addVnDays(ev.end_date || ev.event_date, 1);
      lines.push(
        `DTSTART;VALUE=DATE:${formatIcsDateOnly(ev.event_date)}`,
        `DTEND;VALUE=DATE:${formatIcsDateOnly(endPlus1)}`,
      );
    } else {
      lines.push(
        `DTSTART;TZID=Asia/Ho_Chi_Minh:${formatIcsVnLocal(ev.start_at)}`,
        `DTEND;TZID=Asia/Ho_Chi_Minh:${formatIcsVnLocal(ev.end_at)}`,
      );
    }

    lines.push(
      `SUMMARY:${escapeIcsText(ev.title)}`,
      `DESCRIPTION:${escapeIcsText(ev.description || '')}`,
      `LOCATION:${escapeIcsText(ev.room_or_link || '')}`,
    );

    if (ev.visibility === 'private') lines.push('CLASS:PRIVATE');
    else lines.push('CLASS:PUBLIC');

    if (ev.rrule && !ev.masked) {
      lines.push(`RRULE:${ev.rrule}`);
    }
    if (Array.isArray(ev.exdates) && ev.exdates.length > 0 && !ev.masked) {
      for (const ex of ev.exdates) {
        if (ISO_DATE_RE.test(String(ex))) {
          lines.push(`EXDATE;VALUE=DATE:${formatIcsDateOnly(ex)}`);
        } else {
          lines.push(`EXDATE;TZID=Asia/Ho_Chi_Minh:${formatIcsVnLocal(ex)}`);
        }
      }
    }

    if (!ev.masked && Array.isArray(ev.attendees)) {
      const eventRsvps = rsvpsByEventId[ev.id] || [];
      for (const uid of ev.attendees) {
        const u = usersById[uid];
        const r = eventRsvps.find((x) => x.user_id === uid);
        const partstat = ICS_PARTSTAT_MAP[r?.status || 'pending'] || 'NEEDS-ACTION';
        const cn = escapeIcsText(u?.name || uid);
        const email = u?.email || `${uid}@ekotech.io.vn`;
        lines.push(`ATTENDEE;CN=${cn};PARTSTAT=${partstat}:mailto:${email}`);
      }
    }

    if (!ev.masked && Array.isArray(ev.reminders)) {
      for (const remMin of ev.reminders) {
        const m = Math.max(0, Math.round(Number(remMin)));
        lines.push(
          'BEGIN:VALARM',
          'ACTION:DISPLAY',
          `DESCRIPTION:${escapeIcsText(ev.title)}`,
          `TRIGGER:-PT${m}M`,
          'END:VALARM',
        );
      }
    }

    lines.push('END:VEVENT');
  }

  lines.push('END:VCALENDAR');
  return `${lines.join('\r\n')}\r\n`;
}

function icsParamTzid(paramStr) {
  const m = String(paramStr || '').match(/(?:^|;)TZID=("[^"]*"|[^;]*)/i);
  return m ? m[1].replace(/^"|"$/g, '').trim() : '';
}

/**
 * Reads a DTSTART / DTEND value. A trailing Z is UTC, a TZID parameter names the
 * wall-clock zone (IANA or Windows name), and a "floating" time uses `defaultTz`.
 */
function parseIcsDateTimeValue(valStr, paramStr = '', defaultTz = DEFAULT_TIME_ZONE) {
  const val = String(valStr || '').trim();
  const tzid = icsParamTzid(paramStr);
  const tz = (tzid && normalizeTimeZone(tzid)) || defaultTz || DEFAULT_TIME_ZONE;
  const isDateOnly = /VALUE=DATE(?!-)/i.test(paramStr) || /^\d{8}$/.test(val);
  if (isDateOnly) {
    const m = val.match(/^(\d{4})(\d{2})(\d{2})$/);
    if (!m) return null;
    const dateStr = `${m[1]}-${m[2]}-${m[3]}`;
    return { allDay: true, dateStr, utcIso: vnLocalToUtcIso(dateStr, '00:00', tz), tz, explicitTz: Boolean(tzid) };
  }
  const m = val.match(/^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(Z)?$/);
  if (!m) return null;
  if (m[7] === 'Z') {
    const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}Z`;
    return { allDay: false, dateStr: utcIsoToVnParts(iso, defaultTz)?.date, utcIso: new Date(iso).toISOString(), tz: 'UTC', explicitTz: false };
  }
  const dateStr = `${m[1]}-${m[2]}-${m[3]}`;
  const timeStr = `${m[4]}:${m[5]}:${m[6]}`;
  return { allDay: false, dateStr, utcIso: vnLocalToUtcIso(dateStr, timeStr, tz), tz, explicitTz: Boolean(tzid) };
}

function parseIcsDurationMs(raw) {
  const m = String(raw || '').trim().toUpperCase().match(/^([+-])?P(?:(\d+)W)?(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?)?$/);
  if (!m) return null;
  const ms = ((Number(m[2] || 0) * 7 + Number(m[3] || 0)) * 86400 + Number(m[4] || 0) * 3600 + Number(m[5] || 0) * 60 + Number(m[6] || 0)) * 1000;
  return m[1] === '-' ? null : ms;
}

function parseTriggerMinutes(triggerVal) {
  const s = String(triggerVal || '').trim().toUpperCase();
  const dM = s.match(/^-P(\d+)D$/);
  if (dM) return Number(dM[1]) * 1440;
  const hM = s.match(/^-PT(\d+)H$/);
  if (hM) return Number(hM[1]) * 60;
  const mM = s.match(/^-PT(\d+)M$/);
  if (mM) return Number(mM[1]);
  return null;
}

export function parseIcsToEvents(icsText, { defaultTimeZone = DEFAULT_TIME_ZONE } = {}) {
  const raw = String(icsText || '');
  // Unfold RFC 5545 folded lines
  const unfolded = raw.replace(/\r\n[ \t]/g, '').replace(/\n[ \t]/g, '');
  const lines = unfolded.split(/\r?\n/);

  const parsedEvents = [];
  let cur = null;
  let inAlarm = false;
  // A calendar-wide X-WR-TIMEZONE (Google, Apple) applies to floating times.
  let calTz = normalizeTimeZone(defaultTimeZone) || DEFAULT_TIME_ZONE;
  for (const line of lines) {
    const t = line.trim();
    if (t === 'BEGIN:VEVENT') break;
    const mTz = t.match(/^X-WR-TIMEZONE(?:;[^:]*)?:(.+)$/i);
    if (mTz) {
      calTz = normalizeTimeZone(mTz[1]) || calTz;
      break;
    }
  }

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    if (trimmed === 'BEGIN:VEVENT') {
      cur = {
        title: '',
        description: '',
        room_or_link: '',
        dtStart: null,
        dtEnd: null,
        durationMs: null,
        rrule: null,
        reminders: [],
        visibility: 'public',
      };
      inAlarm = false;
      continue;
    }
    if (trimmed === 'END:VEVENT') {
      if (cur && cur.title && cur.dtStart?.utcIso) {
        const allDay = Boolean(cur.dtStart.allDay);
        // The event keeps the zone its start was written in, so repeats follow that clock.
        const eventTz = cur.dtStart.tz && cur.dtStart.tz !== 'UTC' ? cur.dtStart.tz : calTz;
        let startAt = cur.dtStart.utcIso;
        let endAt = cur.dtEnd?.utcIso || null;
        if (!endAt && cur.durationMs !== null && !allDay) {
          endAt = new Date(Date.parse(startAt) + cur.durationMs).toISOString();
        }
        if (allDay) {
          let endDate = cur.dtEnd?.dateStr ? addVnDays(cur.dtEnd.dateStr, -1) : cur.dtStart.dateStr;
          if (!cur.dtEnd && cur.durationMs) {
            endDate = addVnDays(cur.dtStart.dateStr, Math.max(0, Math.round(cur.durationMs / DAY_MS) - 1));
          }
          const safeEndDate = endDate >= cur.dtStart.dateStr ? endDate : cur.dtStart.dateStr;
          startAt = vnLocalToUtcIso(cur.dtStart.dateStr, '00:00', eventTz);
          endAt = new Date(vnLocalToUtcMs(safeEndDate, '23:59', eventTz) + 59_000).toISOString();
        } else if (!endAt || Date.parse(endAt) <= Date.parse(startAt)) {
          endAt = new Date(Date.parse(startAt) + 3600_000).toISOString();
        }
        parsedEvents.push({
          title: cur.title,
          description: cur.description,
          room_or_link: cur.room_or_link,
          start_at: startAt,
          end_at: endAt,
          all_day: allDay,
          timezone: eventTz,
          rrule: cur.rrule,
          reminders: cur.reminders.length > 0 ? cur.reminders : [15],
          visibility: cur.visibility,
        });
      }
      cur = null;
      inAlarm = false;
      continue;
    }
    if (!cur) continue;
    if (trimmed === 'BEGIN:VALARM') {
      inAlarm = true;
      continue;
    }
    if (trimmed === 'END:VALARM') {
      inAlarm = false;
      continue;
    }

    const colon = trimmed.indexOf(':');
    if (colon <= 0) continue;
    const left = trimmed.slice(0, colon);
    const val = trimmed.slice(colon + 1);
    const semi = left.indexOf(';');
    const prop = (semi > 0 ? left.slice(0, semi) : left).toUpperCase();
    const params = semi > 0 ? left.slice(semi + 1) : '';

    if (inAlarm) {
      if (prop === 'TRIGGER') {
        const m = parseTriggerMinutes(val);
        if (m !== null && !cur.reminders.includes(m)) cur.reminders.push(m);
      }
      continue;
    }

    if (prop === 'SUMMARY') cur.title = unescapeIcsText(val).trim();
    else if (prop === 'DESCRIPTION') cur.description = unescapeIcsText(val);
    else if (prop === 'LOCATION') cur.room_or_link = unescapeIcsText(val);
    else if (prop === 'DTSTART') cur.dtStart = parseIcsDateTimeValue(val, params, calTz);
    else if (prop === 'DTEND') cur.dtEnd = parseIcsDateTimeValue(val, params, calTz);
    else if (prop === 'DURATION') cur.durationMs = parseIcsDurationMs(val);
    else if (prop === 'RRULE') {
      const check = validateRrule(val);
      if (check.ok) cur.rrule = check.normalized;
    } else if (prop === 'CLASS') {
      if (val.trim().toUpperCase() === 'PRIVATE') cur.visibility = 'private';
    }
  }

  return parsedEvents;
}
