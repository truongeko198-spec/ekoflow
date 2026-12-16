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

export type DaySlot = { day: string; hour: number | null };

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

export function slotPatch(slot: DaySlot): { due_date: string; due_time: string | null } {
  if (slot.hour == null) return { due_date: slot.day, due_time: null };
  return { due_date: slot.day, due_time: `${String(slot.hour).padStart(2, '0')}:00` };
}

export const WORKDAY_HOURS = Array.from(
  { length: WORKDAY_END_HOUR - WORKDAY_START_HOUR },
  (_, i) => WORKDAY_START_HOUR + i,
);
