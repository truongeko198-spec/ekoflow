import { addCalendarDays } from '../utils/vnCalendar.ts';

export const WORKDAY_START_HOUR = 8;
export const WORKDAY_END_HOUR = 18;

export type WorkdayTask = {
  id: string;
  title: string;
  status: string;
  due_date?: string | null;
  due_time?: string | null;
};

export type DaySlot = { day: string; hour: number | null; clear?: boolean };

export function weekStartMonday(dayKey: string): string {
  const [y, m, d] = dayKey.split('-').map(Number);
  const dow = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  const delta = dow === 0 ? -6 : 1 - dow;
  return addCalendarDays(dayKey, delta);
}

export function weekDays(monday: string): string[] {
  return Array.from({ length: 7 }, (_, i) => addCalendarDays(monday, i));
}

export function taskDay(due?: string | null): string | null {
  if (!due) return null;
  const match = String(due).match(/^(\d{4}-\d{2}-\d{2})/);
  return match ? match[1] : null;
}

export function hourFromTime(dueTime?: string | null): number | null {
  if (!dueTime || dueTime.length < 2) return null;
  const hour = Number(dueTime.slice(0, 2));
  if (!Number.isInteger(hour)) return null;
  if (hour < WORKDAY_START_HOUR || hour >= WORKDAY_END_HOUR) return null;
  return hour;
}

export function slotKey(day: string, hour: number): string {
  return `${day}|${hour}`;
}

export function placeTasks(tasks: WorkdayTask[], days: string[]) {
  const open = new Set(days);
  const cells = new Map<string, WorkdayTask[]>();
  const allDay = new Map<string, WorkdayTask[]>();
  const backlog: WorkdayTask[] = [];
  const closed = new Set(['done', 'completed', 'cancelled', 'canceled']);

  for (const task of tasks) {
    if (closed.has(String(task.status || '').toLowerCase())) continue;
    const day = taskDay(task.due_date);
    if (!day || !open.has(day)) {
      backlog.push(task);
      continue;
    }
    const hour = hourFromTime(task.due_time);
    if (hour == null) {
      const list = allDay.get(day) || [];
      list.push(task);
      allDay.set(day, list);
      continue;
    }
    const key = slotKey(day, hour);
    const list = cells.get(key) || [];
    list.push(task);
    cells.set(key, list);
  }

  const byTitle = (a: WorkdayTask, b: WorkdayTask) => a.title.localeCompare(b.title, 'vi') || (a.id < b.id ? -1 : 1);
  backlog.sort(byTitle);
  for (const list of allDay.values()) list.sort(byTitle);
  for (const list of cells.values()) list.sort(byTitle);
  return { cells, allDay, backlog };
}

export function slotPatch(slot: DaySlot, keepTime?: string | null): { due_date: string | null; due_time: string | null } {
  if (slot.clear) return { due_date: null, due_time: null };
  if (slot.hour == null) return { due_date: slot.day, due_time: null };
  const minutes = /^(\d{2}):(\d{2})/.exec(String(keepTime || ''))?.[2] || '00';
  return { due_date: slot.day, due_time: `${String(slot.hour).padStart(2, '0')}:${minutes}` };
}

export const WORKDAY_HOUR_PX = 52;

export function hourAtOffset(offsetPx: number, hourPx = WORKDAY_HOUR_PX): number {
  const raw = WORKDAY_START_HOUR + Math.floor(offsetPx / hourPx);
  if (raw < WORKDAY_START_HOUR) return WORKDAY_START_HOUR;
  if (raw >= WORKDAY_END_HOUR) return WORKDAY_END_HOUR - 1;
  return raw;
}

export function eventBlock(start?: string | null, end?: string | null): { top: number; height: number } | null {
  const startMatch = /^(\d{2}):(\d{2})/.exec(String(start || ''));
  if (!startMatch) return null;
  const startMin = Number(startMatch[1]) * 60 + Number(startMatch[2]);
  const endMatch = /^(\d{2}):(\d{2})/.exec(String(end || ''));
  let endMin = endMatch ? Number(endMatch[1]) * 60 + Number(endMatch[2]) : startMin + 60;
  if (endMin <= startMin) endMin = startMin + 60;
  const gridStart = WORKDAY_START_HOUR * 60;
  const gridEnd = WORKDAY_END_HOUR * 60;
  const visStart = Math.max(startMin, gridStart);
  const visEnd = Math.min(endMin, gridEnd);
  if (visEnd <= gridStart || visStart >= gridEnd) return null;
  const px = WORKDAY_HOUR_PX / 60;
  return { top: (visStart - gridStart) * px, height: Math.max(20, (visEnd - visStart) * px) };
}

export function coversDay(eventDate: string, endDate: string | null | undefined, day: string): boolean {
  const start = String(eventDate || '').slice(0, 10);
  const end = String(endDate || eventDate || '').slice(0, 10);
  return Boolean(start) && day >= start && day <= end;
}

/** Hours on the 08:00–18:00 grid that an event occupies. 09:00–11:00 covers 9 and 10. */
export function coveredHours(start?: string | null, end?: string | null): number[] {
  const startMatch = /^(\d{2}):(\d{2})/.exec(String(start || ''));
  if (!startMatch) return [];
  const startHour = Number(startMatch[1]);
  const endMatch = /^(\d{2}):(\d{2})/.exec(String(end || ''));
  let endHour = endMatch ? Number(endMatch[1]) : startHour + 1;
  const endMinute = endMatch ? Number(endMatch[2]) : 0;
  if (endMinute === 0 && endHour > startHour) endHour -= 1;
  if (endHour < startHour) endHour = startHour;
  const from = Math.max(WORKDAY_START_HOUR, startHour);
  const to = Math.min(WORKDAY_END_HOUR - 1, endHour);
  if (to < from) return [];
  const hours: number[] = [];
  for (let hour = from; hour <= to; hour += 1) hours.push(hour);
  return hours;
}

export const WORKDAY_HOURS = Array.from(
  { length: WORKDAY_END_HOUR - WORKDAY_START_HOUR },
  (_, i) => WORKDAY_START_HOUR + i,
);
