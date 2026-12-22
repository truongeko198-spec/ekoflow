import { StatementSync } from 'node:sqlite';
import { monitorEventLoopDelay } from 'node:perf_hooks';

const SLOW_QUERY_MS = (() => {
  const raw = process.env.EKOFLOW_SLOW_QUERY_MS;
  const v = raw ? Number(raw) : NaN;
  return Number.isFinite(v) && v >= 0 ? v : 200;
})();
const SLOW_QUERY_TOP_N = 10;
const SLOW_QUERY_MAX_KEYS = 200;
const SQL_TEXT_MAX = 300;
const LOOP_RESOLUTION_MS = 10;
const LOOP_WINDOW_MS = Math.max(5_000, Number(process.env.EKOFLOW_LOOP_WINDOW_MS) || 60_000);

const slowState = {
  installed: false,
  total: 0,
  since: new Date().toISOString(),
  byKey: new Map(),
};

const loopState = {
  histogram: null,
  timer: null,
  windowStartedAt: 0,
  lastWindow: null,
};

// Literals are replaced so that inlined values never reach the report; bound parameters are never read.
export function normalizeSql(sql) {
  const text = String(sql || '')
    .replace(/--[^\n]*/g, ' ')
    .replace(/\b[xX]'[0-9a-fA-F]*'/g, '?')
    .replace(/'(?:[^']|'')*'/g, '?')
    .replace(/"(?:[^"]|"")*"/g, (m) => (/^"[A-Za-z_][A-Za-z0-9_]*"$/.test(m) ? m : '?'))
    .replace(/(?<![A-Za-z_0-9])-?\d+(?:\.\d+)?(?![A-Za-z_0-9])/g, '?')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > SQL_TEXT_MAX ? `${text.slice(0, SQL_TEXT_MAX)}…` : text;
}

function recordSlowQuery(sql, durationMs) {
  slowState.total += 1;
  const key = normalizeSql(sql);
  const now = new Date().toISOString();
  const entry = slowState.byKey.get(key);
  if (entry) {
    entry.count += 1;
    entry.total_ms += durationMs;
    if (durationMs > entry.max_ms) entry.max_ms = durationMs;
    entry.last_ms = durationMs;
    entry.last_at = now;
    return;
  }
  if (slowState.byKey.size >= SLOW_QUERY_MAX_KEYS) {
    let minKey = null;
    let minMs = Infinity;
    for (const [k, v] of slowState.byKey) {
      if (v.max_ms < minMs) {
        minMs = v.max_ms;
        minKey = k;
      }
    }
    if (minKey !== null && minMs < durationMs) slowState.byKey.delete(minKey);
    else return;
  }
  slowState.byKey.set(key, { sql: key, count: 1, total_ms: durationMs, max_ms: durationMs, last_ms: durationMs, last_at: now });
}

function timed(original) {
  return function timedStatementCall(...args) {
    const started = performance.now();
    try {
      return original.apply(this, args);
    } finally {
      const elapsed = performance.now() - started;
      if (elapsed >= SLOW_QUERY_MS) recordSlowQuery(this.sourceSQL, elapsed);
    }
  };
}

export function installSqlTiming() {
  if (slowState.installed || process.env.EKOFLOW_SQL_TIMING === '0') return;
  slowState.installed = true;
  const proto = StatementSync.prototype;
  for (const name of ['get', 'all', 'run']) {
    const original = proto[name];
    if (typeof original === 'function') proto[name] = timed(original);
  }
}

export function getSlowQueryStats() {
  const top = [...slowState.byKey.values()]
    .sort((a, b) => b.max_ms - a.max_ms)
    .slice(0, SLOW_QUERY_TOP_N)
    .map((e) => ({
      sql: e.sql,
      count: e.count,
      max_ms: round(e.max_ms),
      avg_ms: round(e.total_ms / e.count),
      last_ms: round(e.last_ms),
      last_at: e.last_at,
    }));
  return {
    threshold_ms: SLOW_QUERY_MS,
    total: slowState.total,
    distinct: slowState.byKey.size,
    since: slowState.since,
    covered: 'prepared statements: get/all/run',
    top,
  };
}

function round(n) {
  return Math.round(n * 100) / 100;
}

// Histogram samples include the timer resolution itself; report only the excess delay.
function delayMs(ns) {
  return Math.max(0, round(ns / 1e6 - LOOP_RESOLUTION_MS));
}

function snapshotLoop(h, startedAt) {
  const has = h.count > 0;
  return {
    window_sec: Math.round((Date.now() - startedAt) / 1000),
    samples: h.count,
    p50_ms: has ? delayMs(h.percentile(50)) : 0,
    p99_ms: has ? delayMs(h.percentile(99)) : 0,
    max_ms: has ? delayMs(h.max) : 0,
    mean_ms: has ? delayMs(h.mean) : 0,
  };
}

export function startEventLoopMonitor() {
  if (loopState.histogram) return loopState.timer;
  const h = monitorEventLoopDelay({ resolution: LOOP_RESOLUTION_MS });
  h.enable();
  loopState.histogram = h;
  loopState.windowStartedAt = Date.now();
  loopState.timer = setInterval(() => {
    loopState.lastWindow = { ...snapshotLoop(h, loopState.windowStartedAt), ended_at: new Date().toISOString() };
    h.reset();
    loopState.windowStartedAt = Date.now();
  }, LOOP_WINDOW_MS);
  loopState.timer.unref?.();
  return loopState.timer;
}

export function getEventLoopStats() {
  const h = loopState.histogram;
  if (!h) return { enabled: false, last_window: null, current: null };
  return {
    enabled: true,
    window_target_sec: Math.round(LOOP_WINDOW_MS / 1000),
    last_window: loopState.lastWindow,
    current: snapshotLoop(h, loopState.windowStartedAt),
  };
}

export function getRuntimeMetrics({ wsConnections = 0, disk = null } = {}) {
  const mem = process.memoryUsage();
  return {
    sampled_at: new Date().toISOString(),
    event_loop: getEventLoopStats(),
    slow_queries: getSlowQueryStats(),
    websocket: { connections: Number(wsConnections) || 0 },
    disk: disk
      ? { ...disk, used_pct: Math.round((100 - Number(disk.free_pct || 0)) * 10) / 10 }
      : null,
    memory_mb: {
      rss: Math.round(mem.rss / 1048576),
      heap_used: Math.round(mem.heapUsed / 1048576),
    },
  };
}
