// Fixed-size worker_threads pool for CPU-bound jobs. One job per worker at a time.
// Protocol: worker posts { ready: true } once loaded; main posts { id, payload }, worker answers { id, ok: true, value } or
// { id, ok: false, error: { message, status, code } }.
import os from 'node:os';
import { Worker } from 'node:worker_threads';

export function defaultPoolSize() {
  const cpus = typeof os.availableParallelism === 'function' ? os.availableParallelism() : os.cpus().length;
  return Math.max(1, Math.min(2, cpus - 1));
}

function poolError(kind, message, cause) {
  const err = new Error(message);
  err.poolFailure = kind;
  if (cause) err.cause = cause;
  return err;
}

export function createWorkerPool({
  filename,
  workerOptions = {},
  size = defaultPoolSize(),
  maxQueue = 16,
  timeoutMs = 60_000,
  startupTimeoutMs = 15_000,
  inlineFallback = null,
  name = 'worker-pool',
}) {
  const slots = [];
  const queue = [];
  let nextId = 1;
  let everOnline = false;
  let startFailures = 0;
  let disabled = false;
  let closed = false;

  function settle(job, err, value) {
    clearTimeout(job.timer);
    if (err) job.reject(err);
    else job.resolve(value);
  }

  function disableAndDrain(cause) {
    if (disabled) return;
    disabled = true;
    console.warn(`[${name}] worker threads unavailable, running jobs in-process: ${cause?.message || cause}`);
    for (const slot of slots.splice(0)) {
      slot.dead = true;
      clearTimeout(slot.startTimer);
      if (slot.job) runInline(slot.job);
      slot.job = null;
      slot.worker.terminate().catch(() => {});
    }
    while (queue.length) runInline(queue.shift());
  }

  function runInline(job) {
    clearTimeout(job.timer);
    if (!inlineFallback) {
      job.reject(poolError('crash', 'Worker unavailable'));
      return;
    }
    Promise.resolve()
      .then(() => inlineFallback(job.payload))
      .then(job.resolve, job.reject);
  }

  function spawn() {
    let worker;
    try {
      worker = new Worker(filename, workerOptions);
    } catch (err) {
      disableAndDrain(err);
      return null;
    }
    const slot = { worker, job: null, dead: false, ready: false, startTimer: null };
    worker.unref();
    slot.startTimer = setTimeout(() => worker.terminate().catch(() => {}), startupTimeoutMs);
    slot.startTimer.unref?.();
    worker.on('message', (msg) => {
      if (msg && msg.ready === true) {
        everOnline = true;
        startFailures = 0;
        slot.ready = true;
        clearTimeout(slot.startTimer);
        pump();
        return;
      }
      const job = slot.job;
      if (!job || !msg || msg.id !== job.id) return;
      slot.job = null;
      worker.unref();
      if (msg.ok) {
        settle(job, null, msg.value);
      } else {
        const e = new Error(msg.error?.message || 'Worker job failed');
        if (msg.error?.status) e.status = msg.error.status;
        if (msg.error?.code) e.code = msg.error.code;
        settle(job, e);
      }
      pump();
    });
    const onFailure = (err) => {
      if (slot.dead) return;
      slot.dead = true;
      clearTimeout(slot.startTimer);
      const idx = slots.indexOf(slot);
      if (idx >= 0) slots.splice(idx, 1);
      const job = slot.job;
      slot.job = null;
      if (!slot.ready && !closed) {
        startFailures += 1;
        if (!everOnline || startFailures >= 3) {
          disableAndDrain(err || new Error('worker exited before start'));
          return;
        }
      }
      if (job) settle(job, poolError(job.timedOut ? 'timeout' : 'crash', job.timedOut ? 'Worker job timed out' : 'Worker crashed', err));
      pump();
    };
    worker.on('error', onFailure);
    worker.on('exit', (code) => onFailure(code === 0 ? null : new Error(`worker exited with code ${code}`)));
    slots.push(slot);
    return slot;
  }

  function pump() {
    if (disabled || closed) return;
    while (queue.length) {
      const slot = slots.find((s) => s.ready && !s.job && !s.dead);
      if (!slot) {
        let starting = slots.filter((s) => !s.ready).length;
        while (slots.length < size && starting < queue.length && !disabled) {
          if (!spawn()) return;
          starting += 1;
        }
        return;
      }
      const job = queue.shift();
      slot.job = job;
      slot.worker.ref();
      job.timer = setTimeout(() => {
        job.timedOut = true;
        slot.worker.terminate().catch(() => {});
      }, timeoutMs);
      try {
        slot.worker.postMessage({ id: job.id, payload: job.payload }, job.transfer);
      } catch (err) {
        slot.job = null;
        settle(job, err);
      }
    }
  }

  function run(payload, transfer = []) {
    return new Promise((resolve, reject) => {
      const job = { id: nextId++, payload, transfer, resolve, reject, timer: null, timedOut: false };
      if (closed) return reject(poolError('closed', 'Worker pool closed'));
      if (disabled) return runInline(job);
      const busy = slots.filter((s) => s.job).length;
      if (busy >= size && queue.length >= maxQueue) return reject(poolError('busy', 'Worker pool queue full'));
      queue.push(job);
      pump();
    });
  }

  async function close() {
    closed = true;
    while (queue.length) settle(queue.shift(), poolError('closed', 'Worker pool closed'));
    await Promise.all(
      slots.splice(0).map((s) => {
        clearTimeout(s.startTimer);
        if (s.job) settle(s.job, poolError('closed', 'Worker pool closed'));
        s.job = null;
        s.dead = true;
        return s.worker.terminate().catch(() => {});
      }),
    );
  }

  return {
    run,
    close,
    get stats() {
      return { workers: slots.length, busy: slots.filter((s) => s.job).length, queued: queue.length, inline: disabled };
    },
  };
}
