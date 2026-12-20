export interface MessageWindows {
  recallMinutes: number;
  editMinutes: number;
}

export const DEFAULT_MESSAGE_WINDOWS: MessageWindows = { recallMinutes: 24 * 60, editMinutes: 0 };

function minutesOrDefault(value: unknown, fallback: number): number {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Math.trunc(Number(value));
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function messageWindowsFromPolicies(policies: Record<string, unknown> | null | undefined): MessageWindows {
  return {
    recallMinutes: minutesOrDefault(policies?.chat_recall_window_minutes, DEFAULT_MESSAGE_WINDOWS.recallMinutes),
    editMinutes: minutesOrDefault(policies?.chat_edit_window_minutes, DEFAULT_MESSAGE_WINDOWS.editMinutes),
  };
}

export function withinMessageWindow(createdAt: string, minutes: number, nowMs = Date.now()): boolean {
  if (!minutes) return true;
  const age = nowMs - new Date(createdAt).getTime();
  return Number.isFinite(age) && age <= minutes * 60_000;
}
