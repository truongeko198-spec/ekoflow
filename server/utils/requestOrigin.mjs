/**
 * Resolves the trusted HTTP(S) origin for callback/redirect URL generation.
 * Never trusts client-controllable proxy headers such as X-Forwarded-Host or Forwarded.
 */

const VALID_HOST_HEADER_RE = /^[a-zA-Z0-9.-]+(?::\d{1,5})?$|^\[[0-9a-fA-F:]+\](?::\d{1,5})?$/;

function parseConfiguredOrigin(raw) {
  const value = String(raw || '').trim();
  if (!value) return '';
  try {
    const parsed = new URL(value);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') {
      return parsed.origin;
    }
  } catch {}
  return '';
}

export function getConfiguredPublicOrigin() {
  return (
    parseConfiguredOrigin(process.env.PUBLIC_BASE_URL) ||
    parseConfiguredOrigin(process.env.EKOFLOW_PUBLIC_ORIGIN)
  );
}

export function assertProductionPublicOrigin() {
  if (process.env.NODE_ENV !== 'production') return '';
  const configured = getConfiguredPublicOrigin();
  if (!configured) {
    throw new Error(
      'Production server requires a valid http(s) URL in PUBLIC_BASE_URL or EKOFLOW_PUBLIC_ORIGIN',
    );
  }
  return configured;
}

export function resolveTrustedOrigin(req) {
  const configured = getConfiguredPublicOrigin();
  if (configured) return configured;

  if (process.env.NODE_ENV === 'production') {
    throw new Error(
      'Cannot fall back to Host header in production: set PUBLIC_BASE_URL or EKOFLOW_PUBLIC_ORIGIN',
    );
  }

  const rawHost = String(req?.get?.('host') || req?.headers?.host || '')
    .split(',')[0]
    .trim();
  const safeHost = VALID_HOST_HEADER_RE.test(rawHost) ? rawHost : 'localhost:3840';

  const trustProxy = Boolean(req?.app?.get?.('trust proxy'));
  let proto = req?.protocol === 'https' ? 'https' : 'http';
  if (trustProxy) {
    const xfp = String(req?.headers?.['x-forwarded-proto'] || '')
      .split(',')[0]
      .trim()
      .toLowerCase();
    if (xfp === 'http' || xfp === 'https') {
      proto = xfp;
    }
  }

  return `${proto}://${safeHost}`;
}
