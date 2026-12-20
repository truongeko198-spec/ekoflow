import { parseJson } from '../db.mjs';

export const DEFAULT_RECALL_WINDOW_MINUTES = 24 * 60;
export const DEFAULT_EDIT_WINDOW_MINUTES = 0;
const MAX_WINDOW_MINUTES = 30 * 24 * 60;

export function normalizeWindowMinutes(value, fallback) {
  if (value === undefined || value === null || value === '') return fallback;
  const n = Math.trunc(Number(value));
  if (!Number.isFinite(n) || n < 0) return fallback;
  return Math.min(n, MAX_WINDOW_MINUTES);
}

export function getMessageWindows(db, orgId) {
  const row = db.prepare('SELECT policies_json FROM organizations WHERE id = ?').get(orgId || 'org-ekotech');
  const p = parseJson(row?.policies_json, {}) || {};
  return {
    recallMinutes: normalizeWindowMinutes(p.chat_recall_window_minutes, DEFAULT_RECALL_WINDOW_MINUTES),
    editMinutes: normalizeWindowMinutes(p.chat_edit_window_minutes, DEFAULT_EDIT_WINDOW_MINUTES),
  };
}

export function isWithinWindow(createdAt, minutes, nowMs = Date.now()) {
  if (!minutes) return true;
  const age = nowMs - new Date(createdAt).getTime();
  return Number.isFinite(age) && age <= minutes * 60_000;
}

export function describeWindow(minutes) {
  if (minutes % 1440 === 0) return `${minutes / 1440} ngày`;
  if (minutes % 60 === 0) return `${minutes / 60} giờ`;
  return `${minutes} phút`;
}
