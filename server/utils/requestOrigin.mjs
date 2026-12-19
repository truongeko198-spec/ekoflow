// The address links and OAuth callbacks should point to.
// PUBLIC_BASE_URL wins. Otherwise the Host header is used; X-Forwarded-Host/Proto are only
// believed when EKOFLOW_TRUST_PROXY=1 (set it when a reverse proxy you control sits in front),
// because anyone can send those headers straight to the server.
const HOST_RE = /^[a-z0-9.-]+(:\d{1,5})?$|^\[[0-9a-f:.]+\](:\d{1,5})?$/i;

function firstValue(v) {
  return String(v || '').split(',')[0].trim();
}

export function getPublicOrigin(req, fallbackHost = 'localhost:3840') {
  const pub = String(process.env.PUBLIC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (pub) return pub;
  const trustProxy = process.env.EKOFLOW_TRUST_PROXY === '1';
  let proto = trustProxy ? firstValue(req.headers['x-forwarded-proto']) : '';
  if (proto !== 'http' && proto !== 'https') proto = req.protocol === 'https' ? 'https' : 'http';
  let host = trustProxy ? firstValue(req.headers['x-forwarded-host']) : '';
  if (!host || !HOST_RE.test(host)) host = firstValue(req.get('host'));
  if (!host || !HOST_RE.test(host)) host = fallbackHost;
  return `${proto}://${host}`;
}
