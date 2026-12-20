import { cloudFileAccessLevel } from './cloudAcl.mjs';

export const MAX_CLOUD_FILE_REFS = 20;

function refId(item) {
  const id = typeof item === 'string' ? item : item && typeof item === 'object' ? item.id : null;
  if (typeof id !== 'string') return null;
  const trimmed = id.trim();
  return trimmed && trimmed.length <= 120 ? trimmed : null;
}

function toRef(file) {
  return {
    id: file.id,
    name: file.name,
    mime_type: file.mime_type,
    size_bytes: Number(file.size_bytes) || 0,
    current_version_num: Number(file.current_version_num) || 1,
  };
}

/**
 * Accepts only files in the caller's org that the caller can open; metadata comes from the stored file.
 * Entries already saved on the record (`previous`) are kept unchanged.
 */export function resolveCloudFileRefs(db, { user, orgId, refs, previous = [], max = MAX_CLOUD_FILE_REFS }) {
  if (refs === undefined || refs === null) return { ok: true, refs: [] };
  if (!Array.isArray(refs)) {
    return { ok: false, status: 400, code: 'CLOUD_FILES_INVALID', error: 'Danh sách tệp đính kèm không hợp lệ' };
  }
  const kept = new Map();
  for (const item of Array.isArray(previous) ? previous : []) {
    const id = refId(item);
    if (id && item && typeof item === 'object') kept.set(id, item);
  }
  const ids = [];
  for (const item of refs) {
    const id = refId(item);
    if (!id) {
      return { ok: false, status: 400, code: 'CLOUD_FILES_INVALID', error: 'Danh sách tệp đính kèm không hợp lệ' };
    }
    if (!ids.includes(id)) ids.push(id);
  }
  if (ids.length > max) {
    return { ok: false, status: 400, code: 'CLOUD_FILES_TOO_MANY', error: `Tối đa ${max} tệp đính kèm` };
  }
  const out = [];
  for (const id of ids) {
    if (kept.has(id)) {
      out.push(kept.get(id));
      continue;
    }
    const file = db.prepare('SELECT * FROM cloud_files WHERE id = ?').get(id);
    const level = file && Number(file.trashed) !== 1 ? cloudFileAccessLevel(db, file, user, orgId) : null;
    if (!level) {
      return { ok: false, status: 403, code: 'CLOUD_FILE_FORBIDDEN', error: 'Bạn không có quyền đính kèm một trong các tệp đã chọn' };
    }
    out.push(toRef(file));
  }
  return { ok: true, refs: out };
}

export function sendCloudRefError(res, result) {
  return res.status(result.status).json({ error: result.error, code: result.code });
}
