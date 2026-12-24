export const BASE_PAGE_MAX = 1000;
export const BASE_PAGE_DEFAULT = 200;
const FILTER_OPS = new Set(['contains', 'equals', 'not_equals', 'is_empty', 'not_empty']);
const COMPUTED_TYPES = new Set(['auto_number', 'created_by', 'updated_by', 'created_at', 'updated_at', 'formula', 'lookup', 'rollup']);

export function parseBaseRecordQuery(query = {}, fields = []) {
  const fieldIds = new Set((Array.isArray(fields) ? fields : []).map((f) => String(f.id)));
  const limit = Math.min(BASE_PAGE_MAX, Math.max(1, Math.floor(Number(query.limit)) || BASE_PAGE_DEFAULT));
  const offset = Math.max(0, Math.floor(Number(query.offset)) || 0);
  const q = String(query.q || '').trim().toLowerCase().slice(0, 200);

  let filters = [];
  if (query.filters) {
    let parsed;
    try {
      parsed = typeof query.filters === 'string' ? JSON.parse(query.filters) : query.filters;
    } catch {
      return { error: 'Bộ lọc không hợp lệ' };
    }
    if (!Array.isArray(parsed) || parsed.length > 20) return { error: 'Bộ lọc không hợp lệ' };
    filters = parsed
      .filter((f) => f && fieldIds.has(String(f.field_id)) && FILTER_OPS.has(f.op))
      .map((f) => ({ field_id: String(f.field_id), op: f.op, value: String(f.value ?? '').toLowerCase() }));
  }
  const filterMode = query.filter_mode === 'or' ? 'or' : 'and';

  const sortField = String(query.sort_field || '');
  const sort = fieldIds.has(sortField) ? { field_id: sortField, dir: query.sort_dir === 'desc' ? 'desc' : 'asc' } : null;
  const lang = /^[a-z]{2}(-[A-Za-z]{2})?$/.test(String(query.lang || '')) ? String(query.lang) : 'vi';

  return { limit, offset, q, filters, filterMode, sort, lang };
}

export function baseQueryIsPlain(opts) {
  return !opts.q && opts.filters.length === 0 && !opts.sort;
}

// True when matching or ordering reads values that only exist after hydration.
export function baseQueryNeedsHydration(opts, fields = []) {
  const computed = new Set((Array.isArray(fields) ? fields : []).filter((f) => COMPUTED_TYPES.has(f.type)).map((f) => String(f.id)));
  if (computed.size === 0) return false;
  if (opts.q) return true;
  if (opts.sort && computed.has(opts.sort.field_id)) return true;
  return opts.filters.some((f) => computed.has(f.field_id));
}

function matchesFilter(record, flt) {
  const val = String(record.values?.[flt.field_id] ?? '').toLowerCase();
  if (flt.op === 'is_empty') return !val.trim();
  if (flt.op === 'not_empty') return Boolean(val.trim());
  if (flt.op === 'equals') return val === flt.value;
  if (flt.op === 'not_equals') return val !== flt.value;
  return val.includes(flt.value);
}

export function applyBaseRecordQuery(records, opts) {
  let list = records;
  if (opts.q) list = list.filter((r) => JSON.stringify(r.values || {}).toLowerCase().includes(opts.q));
  if (opts.filters.length > 0) {
    list = list.filter((r) =>
      opts.filterMode === 'or' ? opts.filters.some((f) => matchesFilter(r, f)) : opts.filters.every((f) => matchesFilter(r, f)),
    );
  }
  if (opts.sort) {
    const { field_id: fid, dir } = opts.sort;
    const collator = new Intl.Collator(opts.lang || 'vi');
    list = [...list].sort((a, b) => {
      const av = a.values?.[fid] ?? '';
      const bv = b.values?.[fid] ?? '';
      const cmp = typeof av === 'number' && typeof bv === 'number' ? av - bv : collator.compare(String(av), String(bv));
      return dir === 'desc' ? -cmp : cmp;
    });
  }
  return list;
}
