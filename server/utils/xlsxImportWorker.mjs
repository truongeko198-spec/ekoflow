import { parentPort } from 'node:worker_threads';
import { importXlsxBufferWithReport } from './sheetXlsx.mjs';

parentPort.on('message', async ({ id, payload }) => {
  try {
    const buffer = Buffer.from(payload.data, payload.byteOffset || 0, payload.byteLength);
    const value = await importXlsxBufferWithReport(buffer, payload.limits);
    parentPort.postMessage({ id, ok: true, value });
  } catch (err) {
    parentPort.postMessage({
      id,
      ok: false,
      error: { message: err?.message || '', status: err?.status, code: err?.code },
    });
  }
});
parentPort.postMessage({ ready: true });
