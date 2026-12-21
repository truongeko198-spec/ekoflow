import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);

/**
 * Express 4 does not forward errors from async handlers to the error middleware.
 * Route a rejected promise from any handler to `next(err)` so one failing request
 * answers with an error instead of stopping the process.
 */
export function installAsyncErrorForwarding() {
  const Layer = require('express/lib/router/layer.js');
  if (Layer.prototype.__asyncErrorsInstalled) return;
  const original = Layer.prototype.handle_request;
  Layer.prototype.handle_request = function handleRequest(req, res, next) {
    const fn = this.handle;
    if (fn.length > 3) return original.call(this, req, res, next);
    try {
      const result = fn(req, res, next);
      if (result && typeof result.then === 'function') {
        result.then(undefined, (err) => next(err || new Error('Request failed')));
      }
    } catch (err) {
      next(err);
    }
    return undefined;
  };
  Layer.prototype.__asyncErrorsInstalled = true;
}

export function installProcessErrorLogging(logger = console) {
  if (process.__ekoflowErrorLogging) return;
  process.__ekoflowErrorLogging = true;
  process.on('unhandledRejection', (reason) => {
    logger.error('[EkoFlow] Unhandled rejection:', reason instanceof Error ? reason.stack || reason.message : reason);
  });
}
