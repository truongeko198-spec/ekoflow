// Runs .xlsx parsing on worker threads so a large import does not block other tenants.
// Only the parse step moves; permission checks and database writes stay on the main thread.
import { getOfficeLimits } from './officeLimits.mjs';
import { importXlsxBufferWithReport } from './sheetXlsx.mjs';
import { createWorkerPool } from './workerPool.mjs';

function envInt(name, fallback) {
  const raw = Number(process.env[name]);
  return Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : fallback;
}

let pool = null;

function getPool() {
  if (!pool) {
    pool = createWorkerPool({
      name: 'xlsx-import',
      filename: new URL('./xlsxImportWorker.mjs', import.meta.url),
      workerOptions: { resourceLimits: { maxOldGenerationSizeMb: envInt('EKOFLOW_XLSX_WORKER_HEAP_MB', 1024) } },
      maxQueue: envInt('EKOFLOW_XLSX_IMPORT_QUEUE', 16),
      timeoutMs: envInt('EKOFLOW_XLSX_IMPORT_TIMEOUT_MS', 60_000),
      inlineFallback: ({ data, byteOffset, byteLength, limits }) =>
        importXlsxBufferWithReport(Buffer.from(data, byteOffset, byteLength), limits),
    });
  }
  return pool;
}

function userError(message, status, code) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

export async function importXlsxOffThread(buffer) {
  const limits = getOfficeLimits();
  // Transfer the upload's memory when it owns its ArrayBuffer; otherwise copy just its bytes.
  const owns = buffer.byteOffset === 0 && buffer.byteLength === buffer.buffer.byteLength;
  const data = owns ? buffer.buffer : buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  const payload = { data, byteOffset: 0, byteLength: buffer.byteLength, limits };
  try {
    return await getPool().run(payload, [data]);
  } catch (err) {
    switch (err?.poolFailure) {
      case 'busy':
        throw userError('Máy chủ đang xử lý nhiều tệp Excel, vui lòng thử lại sau ít phút.', 503, 'XLSX_IMPORT_BUSY');
      case 'timeout':
        throw userError('Tệp Excel quá phức tạp để xử lý trong thời gian cho phép. Hãy tách tệp rồi nhập lại.', 413, 'XLSX_IMPORT_TIMEOUT');
      case 'crash':
      case 'closed':
        throw userError('Không thể đọc tệp Excel (.xlsx)', 400, 'XLSX_IMPORT_FAILED');
      default:
        throw err;
    }
  }
}

export function closeXlsxImportPool() {
  const p = pool;
  pool = null;
  return p ? p.close() : Promise.resolve();
}
