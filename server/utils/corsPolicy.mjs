const APP_ORIGIN_RE = /^(capacitor|ionic|app|tauri):\/\/[a-z0-9.-]+$/i;
const LOCAL_ORIGIN_RE = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/i;

function configuredOrigins() {
  const list = [
    process.env.PUBLIC_BASE_URL,
    ...(process.env.EKOFLOW_ALLOWED_ORIGINS || '').split(','),
    ...(process.env.EKOFLOW_CORS_ORIGINS || '').split(','),
  ];
  return new Set(list.map((o) => String(o || '').trim().replace(/\/+$/, '').toLowerCase()).filter(Boolean));
}

/** Cookies are only shared with the app's own origins; other origins may still call the API with a bearer token. */
export function isTrustedOrigin(origin, host) {
  if (!origin) return true;
  const o = String(origin).trim().toLowerCase();
  if (o === 'null') return false;
  if (APP_ORIGIN_RE.test(o) || LOCAL_ORIGIN_RE.test(o)) return true;
  if (configuredOrigins().has(o)) return true;
  try {
    return new URL(o).host === String(host || '').toLowerCase();
  } catch {
    return false;
  }
}

export function corsOptionsFor(baseOptions) {
  return (req, callback) => {
    const trusted = isTrustedOrigin(req.headers.origin, req.headers.host);
    callback(null, { ...baseOptions, origin: true, credentials: trusted });
  };
}
