import type {
  TaskTemplate,
  TaskTrashItem,
  ContactCard,
  ContactRequest,
  ContactsOverview,
  CalendarCheckinItem,
  ChannelTabItem,
  ChatFolderItem,
  CloudFile,
  CloudFileVersion,
  DocItem,
  FavoriteItem,
  FileRecord,
  HuddleItem,
  HuddleMessageItem,
  LingoTerm,
  MailAttachmentHubItem,
  MailOooSettings,
  MeshTopology,
  MomentComment,
  MomentPost,
  OrganizationSummary,
  OrgDiagnosticsPayload,
  PendingMeshShardItem,
  PlatformOverviewPayload,
  SavedAccountEntry,
  StorageNode,
  SupportTicketItem,
  SystemDiagnostics,
  TaskItem,
  User,
  ChannelInvite,
  ChatMessage,
  InvitePreview,
  ChannelJoinRequest,
} from './types';
import { formatCurrencyVnd, formatDate as fmtDate, formatTime as fmtTime } from './utils/fmt';
import i18n from './i18n';

export const TOKEN_KEY = 'ekoflow-token';
export const SAVED_ACCOUNTS_KEY = 'ekoflow-saved-accounts';
export const SERVER_URL_KEY = 'ekoflow-server-url';

/**
 * Normalize a user-supplied server URL (e.g. 192.168.1.10:3840 or https://flow.ekotech.io.vn/).
 * Returns '' when cleared so Web/Electron fallback to same-origin requests.
 */
export function normalizeServerUrl(raw: string): string {
  const trimmed = String(raw || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  const isLocalOrIp = /^(localhost|127\.0\.0\.1|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/i.test(trimmed) || trimmed.includes(':');
  return `${isLocalOrIp ? 'http' : 'https'}://${trimmed}`;
}

// Allow QR / deep-link pairing via ?server=http://192.168.x.x:3840
if (typeof window !== 'undefined') {
  try {
    const params = new URLSearchParams(window.location.search);
    const pairedServer = params.get('server');
    if (pairedServer !== null) {
      const normalized = normalizeServerUrl(pairedServer);
      if (normalized) localStorage.setItem(SERVER_URL_KEY, normalized);
      else localStorage.removeItem(SERVER_URL_KEY);
      params.delete('server');
      const nextQs = params.toString();
      window.history.replaceState({}, '', `${window.location.pathname}${nextQs ? `?${nextQs}` : ''}${window.location.hash}`);
    }
  } catch {
    // ignore URL parsing errors
  }
}

export function getDefaultServerUrl(): string {
  const embedded = typeof __EKOFLOW_DEFAULT_SERVER__ !== 'undefined' ? String(__EKOFLOW_DEFAULT_SERVER__ || '').trim() : '';
  const envBase = String((import.meta as any)?.env?.VITE_API_BASE_URL || '').trim();
  const raw = embedded || envBase || 'https://app.ekotech.io.vn';
  return raw.replace(/\/+$/, '');
}

export function getServerBaseUrl(): string {
  try {
    const saved = localStorage.getItem(SERVER_URL_KEY);
    if (saved) return saved.replace(/\/+$/, '');
  } catch {}
  const envBase = (import.meta as any)?.env?.VITE_API_BASE_URL || '';
  if (String(envBase || '').trim()) {
    return String(envBase).trim().replace(/\/+$/, '');
  }
  if (typeof window !== 'undefined') {
    const isCapacitorNative = Boolean((window as any)?.Capacitor?.isNativePlatform?.());
    const proto = String(window.location?.protocol || '').toLowerCase();
    if (isCapacitorNative || proto === 'capacitor:' || proto === 'file:') {
      return getDefaultServerUrl();
    }
  }
  return '';
}

export function setServerBaseUrl(raw: string): string {
  const normalized = normalizeServerUrl(raw);
  try {
    if (normalized) localStorage.setItem(SERVER_URL_KEY, normalized);
    else localStorage.removeItem(SERVER_URL_KEY);
  } catch {}
  return normalized;
}

export function apiUrl(path: string): string {
  if (!path) return path;
  if (/^(https?:|blob:|data:|capacitor:|file:)/i.test(path)) return path;
  const base = getServerBaseUrl();
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  return base ? `${base}${normalizedPath}` : normalizedPath;
}

export function wsUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const base = getServerBaseUrl();
  if (base) {
    try {
      const u = new URL(base);
      const proto = u.protocol === 'https:' ? 'wss:' : 'ws:';
      return `${proto}//${u.host}${normalizedPath}`;
    } catch {}
  }
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}${normalizedPath}`;
}

export function publicUrl(path: string): string {
  const normalizedPath = path.startsWith('/') ? path : `/${path}`;
  const origin = getServerBaseUrl() || (typeof window !== 'undefined' ? window.location.origin : '');
  return `${origin}${normalizedPath}`;
}

export async function probeServerHealth(baseUrl?: string): Promise<{
  ok: boolean;
  latencyMs: number;
  version?: string;
  clean_mode?: boolean;
  demo?: boolean;
  error?: string;
}> {
  const target = baseUrl !== undefined ? normalizeServerUrl(baseUrl) : getServerBaseUrl();
  const endpoint = target ? `${target}/api/health` : '/api/health';
  const ctrl = new AbortController();
  const timer = window.setTimeout(() => ctrl.abort(), 4500);
  const t0 = performance.now();
  try {
    const res = await fetch(endpoint, { signal: ctrl.signal });
    const latencyMs = Math.max(1, Math.round(performance.now() - t0));
    if (!res.ok) return { ok: false, latencyMs, error: `HTTP ${res.status}` };
    const data = await res.json().catch(() => ({}));
    return {
      ok: Boolean(data?.ok ?? true),
      latencyMs,
      version: data?.version,
      clean_mode: Boolean(data?.clean_mode),
      demo: Boolean(data?.demo),
    };
  } catch (err: any) {
    const latencyMs = Math.max(1, Math.round(performance.now() - t0));
    return {
      ok: false,
      latencyMs,
      error: err?.name === 'AbortError' ? i18n.t('common:api.timeout') : err?.message || i18n.t('common:api.offline'),
    };
  } finally {
    window.clearTimeout(timer);
  }
}

export function getAuthToken(): string | null {
  return localStorage.getItem(TOKEN_KEY);
}

export function setAuthToken(token: string | null) {
  const previous = localStorage.getItem(TOKEN_KEY);
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
  if (previous !== token) {
    clearMediaTicket();
    if (token) void refreshMediaTicket();
  }
}

export function getSavedAccounts(): SavedAccountEntry[] {
  try {
    const raw = localStorage.getItem(SAVED_ACCOUNTS_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((x) => x?.token && x?.user?.id) : [];
  } catch {
    return [];
  }
}

export function upsertSavedAccount(token: string, user: User): SavedAccountEntry[] {
  const list = getSavedAccounts().filter((a) => a.user.id !== user.id);
  const entry: SavedAccountEntry = {
    token,
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      role: user.role,
      role_key: user.role_key,
      avatar_initials: user.avatar_initials,
      avatar_color: user.avatar_color,
    },
    saved_at: new Date().toISOString(),
  };
  const next = [entry, ...list].slice(0, 6);
  localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(next));
  return next;
}

export function removeSavedAccount(userId: string): SavedAccountEntry[] {
  const next = getSavedAccounts().filter((a) => a.user.id !== userId);
  localStorage.setItem(SAVED_ACCOUNTS_KEY, JSON.stringify(next));
  return next;
}

type MediaTicket = { ticket: string; expiresAt: number };

const MEDIA_TICKET_EVENT = 'ekoflow:media-ticket';
const MEDIA_TICKET_REFRESH_MARGIN_MS = 3 * 60 * 1000;
let mediaTicket: MediaTicket | null = null;
let mediaTicketInflight: Promise<string | null> | null = null;
let mediaTicketTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleMediaTicketRefresh() {
  if (mediaTicketTimer) clearTimeout(mediaTicketTimer);
  mediaTicketTimer = undefined;
  if (!mediaTicket) return;
  const delay = Math.max(15_000, mediaTicket.expiresAt - Date.now() - MEDIA_TICKET_REFRESH_MARGIN_MS);
  mediaTicketTimer = setTimeout(() => void refreshMediaTicket(), delay);
}

export function clearMediaTicket() {
  mediaTicket = null;
  if (mediaTicketTimer) clearTimeout(mediaTicketTimer);
  mediaTicketTimer = undefined;
}

export function onMediaTicketChange(listener: () => void): () => void {
  window.addEventListener(MEDIA_TICKET_EVENT, listener);
  return () => window.removeEventListener(MEDIA_TICKET_EVENT, listener);
}

export function refreshMediaTicket(): Promise<string | null> {
  if (mediaTicketInflight) return mediaTicketInflight;
  const token = getAuthToken();
  if (!token) return Promise.resolve(null);
  mediaTicketInflight = (async () => {
    try {
      const res = await fetch(apiUrl('/api/auth/media-ticket'), {
        method: 'POST',
        headers: { Authorization: `Bearer ${token}` },
        credentials: 'include',
      });
      if (!res.ok || getAuthToken() !== token) return mediaTicket?.ticket ?? null;
      const data = await res.json();
      if (typeof data?.ticket !== 'string') return null;
      const expiresIn = Number(data.expires_in) || 0;
      const hadTicket = Boolean(mediaTicket && mediaTicket.expiresAt > Date.now());
      mediaTicket = { ticket: data.ticket, expiresAt: Date.now() + expiresIn * 1000 };
      scheduleMediaTicketRefresh();
      // Routine refreshes do not force a re-render, so playing media keeps its URL.
      if (!hadTicket) window.dispatchEvent(new CustomEvent(MEDIA_TICKET_EVENT));
      return data.ticket as string;
    } catch {
      return mediaTicket?.ticket ?? null;
    } finally {
      mediaTicketInflight = null;
    }
  })();
  return mediaTicketInflight;
}

export async function ensureMediaTicket(): Promise<string | null> {
  if (mediaTicket && mediaTicket.expiresAt - Date.now() > MEDIA_TICKET_REFRESH_MARGIN_MS) return mediaTicket.ticket;
  return refreshMediaTicket();
}

if (typeof document !== 'undefined') {
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && getAuthToken()) void ensureMediaTicket();
  });
}

/** Adds a short-lived media ticket for URLs loaded without headers (img, video, links). */
export function withAuthUrl(url: string): string {
  const resolved = apiUrl(url);
  if (!mediaTicket || mediaTicket.expiresAt <= Date.now() || !getAuthToken()) return resolved;
  if (/^[a-z][a-z0-9+.-]*:/i.test(url)) {
    const base = getServerBaseUrl() || (typeof location !== 'undefined' ? location.origin : '');
    if (!base || !url.startsWith(`${base}/`)) return resolved;
  }
  const sep = resolved.includes('?') ? '&' : '?';
  return `${resolved}${sep}ticket=${encodeURIComponent(mediaTicket.ticket)}`;
}

function formatApiErrorMessage(status: number, errData: any, fallback: string): string {
  if (errData?.code === 'STORAGE_QUOTA_EXCEEDED' || (status === 413 && !errData?.code)) {
    return i18n.t('common:errors.storageQuotaExceeded');
  }
  return errData?.error || fallback;
}

async function request<T>(url: string, options?: RequestInit): Promise<T> {
  const token = getAuthToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options?.headers as Record<string, string>) || {}),
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;

  const res = await fetch(apiUrl(url), { ...options, headers });
  if (res.status === 401 && !url.includes('/api/auth/login')) {
    window.dispatchEvent(new CustomEvent('ekoflow:unauthorized'));
  }
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    const errorObj: any = new Error(formatApiErrorMessage(res.status, err, i18n.t('common:api.status', { status: res.status })));
    errorObj.status = res.status;
    if (err?.requires_2fa) errorObj.requires_2fa = true;
    if (err?.latest !== undefined) errorObj.latest = err.latest;
    if (err?.current_version !== undefined) errorObj.current_version = err.current_version;
    if (err?.code) errorObj.code = err.code;
    if (err?.retry_after !== undefined) errorObj.retry_after = err.retry_after;
    if (err?.max_users !== undefined) errorObj.max_users = err.max_users;
    if (err?.current_users !== undefined) errorObj.current_users = err.current_users;
    if (err?.pricing) errorObj.pricing = err.pricing;
    throw errorObj;
  }
  return res.json();
}

const OAUTH_APP_VERIFIER_KEY = 'ekoflow-oauth-app-verifier';

function toBase64Url(bytes: Uint8Array): string {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function createOAuthAppPkce(): Promise<{ verifier: string; challenge: string }> {
  const raw = new Uint8Array(32);
  crypto.getRandomValues(raw);
  const verifier = toBase64Url(raw);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const challenge = toBase64Url(new Uint8Array(digest));
  try {
    sessionStorage.setItem(OAUTH_APP_VERIFIER_KEY, verifier);
  } catch {}
  try {
    localStorage.setItem(OAUTH_APP_VERIFIER_KEY, verifier);
  } catch {}
  return { verifier, challenge };
}

export function consumeOAuthAppVerifier(): string {
  let verifier = '';
  try {
    verifier = sessionStorage.getItem(OAUTH_APP_VERIFIER_KEY) || '';
    sessionStorage.removeItem(OAUTH_APP_VERIFIER_KEY);
  } catch {}
  try {
    if (!verifier) verifier = localStorage.getItem(OAUTH_APP_VERIFIER_KEY) || '';
    localStorage.removeItem(OAUTH_APP_VERIFIER_KEY);
  } catch {}
  return verifier;
}

export interface SheetTrashItem {
  id: string;
  title: string;
  owner_id: string;
  deleted_at: string;
  purge_at: string;
  updated_at: string;
}

export const api = {
  // Auth
  getNetworkInfo: () =>
    request<{ port: number; hostname?: string; clean_mode: boolean; lan_urls: string[] }>('/api/system/network-info'),
  login: (email: string, password: string, totp_code?: string) =>
    request<any>('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password, ...(totp_code ? { totp_code } : {}) }) }),
  setup2fa: () => request<{ secret: string; otpauth_uri: string }>('/api/auth/2fa/setup', { method: 'POST' }),
  verify2fa: (code: string) =>
    request<{ ok: boolean; totp_enabled: boolean }>('/api/auth/2fa/verify', { method: 'POST', body: JSON.stringify({ code }) }),
  disable2fa: (code: string) =>
    request<{ ok: boolean; totp_enabled: boolean }>('/api/auth/2fa/disable', { method: 'POST', body: JSON.stringify({ code }) }),
  getAuthProviders: () =>
    request<{
      google_configured: boolean;
      google_client_id: string | null;
      otp_configured?: boolean;
      otp_driver?: string;
      default_server_url?: string;
      local_google_sandbox: boolean;
      clean_mode?: boolean;
      demo?: boolean;
    }>('/api/auth/providers'),
  lookupSso: (email: string) =>
    request<{ sso: boolean; org_name?: string; enforce?: boolean }>(`/api/auth/sso/lookup?email=${encodeURIComponent(email)}`),
  requestEmailOtp: (email: string, locale?: string) =>
    request<{ ok: boolean; cooldown_sec: number; expires_in_sec: number; message: string }>('/api/auth/otp/request', {
      method: 'POST',
      body: JSON.stringify({ email, ...(locale ? { locale } : {}) }),
    }),
  verifyEmailOtp: (body: {
    email: string;
    code: string;
    name?: string;
    company_name?: string;
    invite_code?: string;
    locale?: string;
    purpose?: 'reset_password';
    totp_code?: string;
  }) => request<any>('/api/auth/otp/verify', { method: 'POST', body: JSON.stringify(body) }),
  exchangeAuthCode: (code: string, app_verifier?: string, totp_code?: string) =>
    request<any>('/api/auth/exchange-code', {
      method: 'POST',
      body: JSON.stringify({ code, ...(app_verifier ? { app_verifier } : {}), ...(totp_code ? { totp_code } : {}) }),
    }),
  loginWithGoogle: (body: { id_token?: string; email?: string; name?: string }) =>
    request<any>('/api/auth/google', { method: 'POST', body: JSON.stringify(body) }),
  registerAccount: (body: { name: string; email: string; password: string; company_name?: string; invite_code?: string }) =>
    request<any>('/api/auth/register', { method: 'POST', body: JSON.stringify(body) }),
  demoSwitch: (user_id: string) =>
    request<any>('/api/auth/demo-switch', { method: 'POST', body: JSON.stringify({ user_id }) }),
  me: () => request<any>('/api/auth/me'),
  logout: () => request('/api/auth/logout', { method: 'POST' }),

  // Multi-Company / Organizations
  getOrgs: () => request<{ active_org_id: string | null; organizations: OrganizationSummary[] }>('/api/orgs'),
  createOrg: (body: { name: string; plan?: string }) =>
    request<{ organization: OrganizationSummary; organizations: OrganizationSummary[] }>('/api/orgs', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  // A company code alone may only send a request to the company's admin: then `pending` is true.
  joinOrg: (org_code: string) =>
    request<{
      organization: OrganizationSummary;
      organizations?: OrganizationSummary[];
      pending?: boolean;
      request?: { id: string; org_name?: string; status: string };
    }>('/api/orgs/join', {
      method: 'POST',
      body: JSON.stringify({ org_code, invite_code: org_code }),
    }),
  getMyOrgInvites: () =>
    request<{ id: string; org_id: string; org_name: string; role_key: string; invited_by_name: string | null; expires_at: string }[]>(
      '/api/orgs/invites/mine',
    ),
  requestEmailVerification: () =>
    request<{ ok: boolean; already_verified?: boolean }>('/api/auth/verify-email/request', { method: 'POST' }),
  confirmEmailVerification: (code: string) =>
    request<{ ok: boolean; needs_onboarding: boolean; onboarding_state: string }>('/api/auth/verify-email/confirm', {
      method: 'POST',
      body: JSON.stringify({ code }),
    }),
  acceptOrgInvite: (id: string) =>
    request<{ organization: OrganizationSummary; organizations: OrganizationSummary[] }>(
      `/api/orgs/invites/${encodeURIComponent(id)}/accept`,
      { method: 'POST' },
    ),
  getMyJoinRequests: () => request<any[]>('/api/orgs/join-requests/mine'),
  submitJoinRequest: (org_code: string, message?: string) =>
    request<{ request: any; already_pending?: boolean }>('/api/orgs/join-requests', {
      method: 'POST',
      body: JSON.stringify({ org_code, ...(message ? { message } : {}) }),
    }),
  switchOrg: (org_id: string) =>
    request<{ organization: OrganizationSummary; organizations: OrganizationSummary[] }>('/api/orgs/switch', {
      method: 'POST',
      body: JSON.stringify({ org_id }),
    }),

  // Hybrid Encrypted Mesh Storage & Cloudflare R2 Edge Buffer
  getMeshTopology: () => request<MeshTopology>('/api/mesh/topology'),
  registerMeshNode: (body: { device_name: string; platform: 'desktop' | 'mobile' | 'cloudflare_r2'; allocated_gb?: number; endpoint_hint?: string }) =>
    request<StorageNode>('/api/mesh/nodes/register', { method: 'POST', body: JSON.stringify(body) }),
  patchMeshNode: (id: string, body: { status?: 'online' | 'offline'; allocated_gb?: number; device_name?: string }) =>
    request<StorageNode>(`/api/mesh/nodes/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteMeshNode: (id: string) => request<{ ok: boolean }>(`/api/mesh/nodes/${id}`, { method: 'DELETE' }),
  getPendingNodeShards: (nodeId: string) =>
    request<{ node_id: string; pending: PendingMeshShardItem[]; total_pending: number }>(
      `/api/mesh/nodes/${encodeURIComponent(nodeId)}/pending-shards`,
    ),
  fetchNodeShardPayload: async (nodeId: string, shardId: string): Promise<ArrayBuffer> => {
    const token = localStorage.getItem(TOKEN_KEY);
    const resp = await fetch(
      apiUrl(`/api/mesh/nodes/${encodeURIComponent(nodeId)}/shards/${encodeURIComponent(shardId)}/payload`),
      {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        credentials: 'include',
      },
    );
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    return resp.arrayBuffer();
  },
  ackNodeShard: (nodeId: string, shardId: string, body: { sha256: string; size_bytes?: number }) =>
    request<{ ok: boolean; device_pinned: boolean; evicted_r2?: any }>(
      `/api/mesh/nodes/${encodeURIComponent(nodeId)}/shards/${encodeURIComponent(shardId)}/ack`,
      { method: 'POST', body: JSON.stringify(body) },
    ),
  uploadNodeShardPayload: (nodeId: string, shardId: string, body: { sha256: string; content_base64: string }) =>
    request<{ ok: boolean }>(`/api/mesh/nodes/${encodeURIComponent(nodeId)}/shards/${encodeURIComponent(shardId)}/upload`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  saveR2Config: (body: {
    account_id?: string;
    bucket?: string;
    endpoint_url?: string;
    access_key_id?: string;
    secret_access_key?: string;
    buffer_ttl_hours?: number;
    web_storage_mode?: 'read_only_redirect' | 'allow_web_cache';
    quota_gb?: number;
    evict_threshold_pct?: number;
    adaptive_redundancy?: boolean;
    enabled?: boolean;
  }) => request<any>('/api/mesh/r2-config', { method: 'POST', body: JSON.stringify(body) }),
  meshEncryptUpload: (body: { file_name: string; mime_type: string; content_base64: string; scheme?: 'auto' | 'rs22' | 'rs42' }) =>
    request<any>('/api/mesh/encrypt-upload', { method: 'POST', body: JSON.stringify(body) }),
  meshE2eeUpload: (body: {
    file_name: string;
    mime_type: string;
    original_size: number;
    original_sha256: string;
    client_wrap_meta: any;
    shards: Array<{ index: number; role: string; label?: string; size_bytes?: number; sha256: string; content_base64: string }>;
  }) => request<{ manifest: any }>('/api/mesh/e2ee-upload', { method: 'POST', body: JSON.stringify(body) }),
  getMeshE2eeShards: (manifestId: string) =>
    request<{
      manifest_id: string;
      file_name: string;
      mime_type: string;
      original_size: number;
      original_sha256: string;
      client_wrap_meta: any;
      shards: Array<{ index: number; role: string; label?: string; sha256: string; content_base64: string }>;
    }>(`/api/mesh/e2ee/${encodeURIComponent(manifestId)}/shards`),
  evictR2Buffer: (respect_quota = false) =>
    request<{ evicted_manifests: number; freed_bytes: number }>('/api/mesh/r2-evict', {
      method: 'POST',
      body: JSON.stringify({ respect_quota }),
    }),
  healMesh: () =>
    request<{ manifests_checked: number; manifests_healed: number; shards_regenerated: number }>('/api/mesh/heal', {
      method: 'POST',
    }),
  auditMeshProof: () =>
    request<{ verified_shards: number; corrupted_shards: number; manifests_healed: number; shards_regenerated: number }>(
      '/api/mesh/audit-proof',
      { method: 'POST' },
    ),
  decommissionMeshNode: (id: string) =>
    request<{ ok: boolean; node_id: string; manifests_healed: number; shards_regenerated: number }>(
      `/api/mesh/nodes/${id}/decommission`,
      { method: 'POST' },
    ),
  hydrateMeshManifest: (id: string) =>
    request<{ manifest_id: string; hydrated_bytes: number; r2_buffer_status: string }>(
      `/api/mesh/manifests/${id}/hydrate`,
      { method: 'POST' },
    ),
  meshPresign: (body: { shard_hash: string; method?: 'PUT' | 'GET'; expires_sec?: number }) =>
    request<any>('/api/mesh/presign', { method: 'POST', body: JSON.stringify(body) }),
  meshNodeHeartbeat: (id: string, body: { free_disk_bytes?: number; battery_charging?: boolean; wifi_connected?: boolean }) =>
    request<StorageNode>(`/api/mesh/nodes/${id}/heartbeat`, { method: 'POST', body: JSON.stringify(body) }),
  meshReconstructUrl: (manifestId: string) => withAuthUrl(`/api/mesh/manifests/${manifestId}/reconstruct`),
  changePassword: (current_password: string, new_password: string) =>
    request<{ ok: boolean }>('/api/auth/change-password', {
      method: 'POST',
      body: JSON.stringify({ current_password, new_password }),
    }),
  getMySessions: () => request<any[]>('/api/auth/sessions'),
  revokeMyOtherSessions: () => request<{ ok: boolean; deleted: number }>('/api/auth/sessions', { method: 'DELETE' }),
  revokeMySession: (prefix: string) => request<{ ok: boolean }>(`/api/auth/sessions/${prefix}`, { method: 'DELETE' }),
  qrInit: () => request<{ challenge_id: string; expires_at: string }>('/api/auth/qr-init', { method: 'POST' }),
  qrStatus: (id: string) => request<{ status: string; token?: string; user?: any; permissions?: string[] }>(`/api/auth/qr-status/${id}`),
  qrConfirm: (id: string) => request<{ ok: boolean }>(`/api/auth/qr-confirm/${id}`, { method: 'POST' }),
  updateMyProfile: (body: {
    name?: string;
    bio?: string;
    phone?: string;
    vibe_emoji?: string;
    vibe_text?: string;
    status?: string;
    status_expires_at?: string | null;
  }) => request<User>('/api/users/me/profile', { method: 'PATCH', body: JSON.stringify(body) }),

  // Notifications Center & Push Engine
  getNotifications: (params?: { limit?: number; offset?: number; module?: string; unread?: boolean; mentions?: boolean }) => {
    const sp = new URLSearchParams();
    if (params?.limit) sp.set('limit', String(params.limit));
    if (params?.offset) sp.set('offset', String(params.offset));
    if (params?.module && params.module !== 'all') sp.set('module', params.module);
    if (params?.unread) sp.set('unread', '1');
    if (params?.mentions) sp.set('mentions', '1');
    const qs = sp.toString();
    return request<{ notifications: any[]; unread_count: number; total?: number; has_more?: boolean; next_offset?: number }>(
      `/api/notifications${qs ? `?${qs}` : ''}`,
    );
  },
  markNotificationRead: (id: string, is_read = true) =>
    request<{ ok: boolean; id: string; is_read: boolean }>(`/api/notifications/${id}/read`, {
      method: 'PATCH',
      body: JSON.stringify({ is_read }),
    }),
  snoozeNotification: (id: string, snoozed_until: string | null) =>
    request<{ ok: boolean; id: string; snoozed_until: string | null }>(`/api/notifications/${id}/snooze`, {
      method: 'PATCH',
      body: JSON.stringify({ snoozed_until }),
    }),
  markAllNotificationsRead: () => request<{ ok: boolean }>('/api/notifications/read-all', { method: 'POST' }),
  getVapidPublicKey: () => request<{ publicKey: string }>('/api/push/vapid-public-key'),
  getPushSubscriptions: () => request<{ subscriptions: any[]; count: number }>('/api/push/subscriptions'),
  subscribePush: (body: { subscription: any; device_label?: string }) =>
    request<{ ok: boolean; subscription: any }>('/api/push/subscribe', { method: 'POST', body: JSON.stringify(body) }),
  unsubscribePush: (endpoint?: string) =>
    request<{ ok: boolean }>('/api/push/unsubscribe', { method: 'POST', body: JSON.stringify({ endpoint }) }),
  sendTestPush: (body?: { title?: string; body?: string; urgent?: boolean }) =>
    request<{ ok: boolean; notification: any }>('/api/push/test', { method: 'POST', body: JSON.stringify(body || {}) }),
  getNotificationPrefs: () => request<any>('/api/notifications/preferences'),
  updateNotificationPrefs: (patch: Record<string, any>) =>
    request<any>('/api/notifications/preferences', { method: 'PATCH', body: JSON.stringify(patch) }),
  runNotificationChecks: () =>
    request<{ ok: boolean; overdue_notified: number; due_soon_notified: number; calendar_notified: number }>(
      '/api/notifications/run-checks',
      { method: 'POST' },
    ),

  // Bootstrap & Admin
  bootstrap: () => request<any>('/api/bootstrap'),
  adminOverview: () => request<any>('/api/admin/overview'),
  adminConsole: () => request<any>('/api/admin/console'),
  adminUpdateOrganization: (body: any) =>
    request<any>('/api/admin/organization', { method: 'PATCH', body: JSON.stringify(body) }),
  adminCreateDepartment: (body: { name: string; parent_id?: string | null; manager_id?: string | null }) =>
    request<any>('/api/admin/departments', { method: 'POST', body: JSON.stringify(body) }),
  adminUpdateDepartment: (id: string, body: any) =>
    request<any>(`/api/admin/departments/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  adminDeleteDepartment: (id: string) =>
    request<any>(`/api/admin/departments/${id}`, { method: 'DELETE' }),
  adminCreateGroup: (body: { name: string; description?: string; member_ids?: string[] }) =>
    request<any>('/api/admin/groups', { method: 'POST', body: JSON.stringify(body) }),
  adminUpdateGroupMembers: (id: string, member_ids: string[]) =>
    request<any>(`/api/admin/groups/${id}/members`, { method: 'PATCH', body: JSON.stringify({ member_ids }) }),
  adminDeleteGroup: (id: string) =>
    request<any>(`/api/admin/groups/${id}`, { method: 'DELETE' }),
  adminCreateUser: (body: any) => request('/api/admin/users', { method: 'POST', body: JSON.stringify(body) }),
  adminUpdateUserRole: (id: string, body: any) =>
    request(`/api/admin/users/${id}/role`, { method: 'PATCH', body: JSON.stringify(body) }),
  adminResetUserPassword: (id: string, body?: { password?: string; must_change_password?: boolean }) =>
    request<any>(`/api/admin/users/${id}/reset-password`, { method: 'POST', body: JSON.stringify(body || {}) }),
  adminGetHandover: (id: string) =>
    request<{ user_id: string; counts: Record<
      'tasks' | 'approval_steps' | 'docs' | 'sheets' | 'bases' | 'files' | 'folders' | 'channels' | 'task_lists' | 'deals' | 'okrs' | 'scheduled_messages' | 'total',
      number
    > }>(`/api/admin/users/${encodeURIComponent(id)}/handover`),
  adminRunHandover: (id: string, successorId: string) =>
    request<{ ok: boolean; successor_id: string; counts: Record<string, number> & { total: number } }>(
      `/api/admin/users/${encodeURIComponent(id)}/handover`,
      { method: 'POST', body: JSON.stringify({ successor_id: successorId }) },
    ),
  adminExportChannels: () =>
    request<{ id: string; name: string; type: string; visibility: string; member_count: number; message_count: number }[]>(
      '/api/admin/export/channels',
    ),
  downloadAdminCsv: async (path: string, filename: string) => {
    const token = getAuthToken();
    const res = await fetch(apiUrl(path), { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err?.error || i18n.t('common:api.status', { status: res.status }));
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.click();
    URL.revokeObjectURL(url);
  },
  adminRemoveUserFromOrg: (id: string) =>
    request<any>(`/api/admin/users/${id}/membership`, { method: 'DELETE' }),
  adminMyIp: () => request<{ ip: string }>('/api/admin/my-ip'),
  adminRevokeAllSessions: () => request<{ ok: boolean; deleted: number }>('/api/admin/sessions/revoke-all', { method: 'POST' }),
  adminRevokeSession: (prefix: string) =>
    request<any>(`/api/admin/sessions/${prefix}`, { method: 'DELETE' }),
  adminUpdateRolePermissions: (roleKey: string, permissions: string[]) =>
    request(`/api/admin/roles/${roleKey}`, { method: 'PATCH', body: JSON.stringify({ permissions }) }),
  adminCreateMailDomain: (domain: string) =>
    request<any>('/api/admin/mail-domains', { method: 'POST', body: JSON.stringify({ domain }) }),
  adminVerifyMailDomain: (id: string) =>
    request<any>(`/api/admin/mail-domains/${id}/verify`, { method: 'POST' }),
  adminDeleteMailDomain: (id: string) =>
    request<any>(`/api/admin/mail-domains/${id}`, { method: 'DELETE' }),
  adminListInvites: () => request<any[]>('/api/admin/invites'),
  adminBulkInvite: (entries: { email?: string; phone?: string; role_key?: string }[], expiresHours?: number) =>
    request<{ created: any[]; skipped: { index: number; contact?: string; reason: string }[] }>('/api/admin/invites/bulk', {
      method: 'POST',
      body: JSON.stringify({ entries, expires_hours: expiresHours }),
    }),
  adminCreateInvite: (body: { role_key?: string; email?: string | null; phone?: string; max_uses?: number; expires_hours?: number | null }) =>
    request<any>('/api/admin/invites', { method: 'POST', body: JSON.stringify(body) }),
  adminRevokeInvite: (id: string) =>
    request<{ ok: boolean; id?: string }>(`/api/admin/invites/${id}`, { method: 'DELETE' }),
  adminListJoinRequests: () => request<any[]>('/api/admin/join-requests'),
  adminDecideJoinRequest: (id: string, decision: 'approved' | 'rejected', role_key?: string) =>
    request<{ ok: boolean; status: string }>(`/api/admin/join-requests/${id}/decide`, {
      method: 'POST',
      body: JSON.stringify({ decision, ...(role_key ? { role_key } : {}) }),
    }),
  adminCloudGc: () => request<any>('/api/admin/cloud/gc', { method: 'POST' }),
  getAdminRtcConfig: () =>
    request<{ turn_url: string; turn_user: string; has_turn_pass: boolean; livekit_url: string; livekit_api_key?: string; has_livekit_api_secret?: boolean }>('/api/admin/rtc-config'),
  updateAdminRtcConfig: (body: { turn_url: string; turn_user: string; turn_pass?: string; livekit_url: string; livekit_api_key?: string; livekit_api_secret?: string }) =>
    request<{ ok: boolean; turn_url: string; turn_user: string; has_turn_pass: boolean; livekit_url: string; livekit_api_key?: string; has_livekit_api_secret?: boolean }>(
      '/api/admin/rtc-config',
      { method: 'PUT', body: JSON.stringify(body) },
    ),

  // Local Chunked Cloud
  cloudOverview: (filesLimit?: number) =>
    request<any>(filesLimit ? `/api/cloud/overview?files_limit=${filesLimit}` : '/api/cloud/overview'),
  getCloudFilesPage: (params: { before?: string | null; folder_id?: string; q?: string; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params.before) qs.set('before', params.before);
    if (params.folder_id) qs.set('folder_id', params.folder_id);
    if (params.q) qs.set('q', params.q);
    qs.set('limit', String(params.limit || 500));
    return request<{ items: any[]; next_cursor: string | null }>(`/api/cloud/files?${qs.toString()}`);
  },
  createCloudFolder: (body: { name: string; parent_id?: string; visibility?: string }) =>
    request('/api/cloud/folders', { method: 'POST', body: JSON.stringify(body) }),
  patchCloudFolder: (id: string, body: { name?: string; parent_id?: string; visibility?: string }) =>
    request(`/api/cloud/folders/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteCloudFolder: (id: string) =>
    request<{ ok: boolean; deleted_folders: number; trashed_files: number }>(`/api/cloud/folders/${id}`, { method: 'DELETE' }),
  getCloudVersions: (fileId: string) =>
    request<{ file: CloudFile; versions: CloudFileVersion[] }>(`/api/cloud/files/${fileId}/versions`),
  createCloudTextFile: (body: { name: string; folder_id: string; content: string; mime_type: string; visibility?: string }) =>
    request('/api/cloud/files/create-text', { method: 'POST', body: JSON.stringify(body) }),
  saveCloudTextFile: (fileId: string, body: { content: string; change_note: string }) =>
    request(`/api/cloud/files/${fileId}/save-text`, { method: 'POST', body: JSON.stringify(body) }),
  restoreCloudVersion: (fileId: string, versionId: string) =>
    request(`/api/cloud/files/${fileId}/versions/${versionId}/restore`, { method: 'POST' }),
  patchCloudFile: (fileId: string, body: any) =>
    request(`/api/cloud/files/${fileId}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteCloudFile: (fileId: string) => request(`/api/cloud/files/${fileId}`, { method: 'DELETE' }),
  restoreAllCloudTrash: () =>
    request<{ ok: boolean; restored_count: number }>('/api/cloud/trash/restore-all', { method: 'POST' }),
  emptyCloudTrash: () => request<{ ok: boolean; deleted_count: number; stats: any }>('/api/cloud/trash', { method: 'DELETE' }),
  getCloudPermissions: (resourceType: 'file' | 'folder', id: string) =>
    request<{ permissions: any[] }>(`/api/cloud/${resourceType === 'folder' ? 'folders' : 'files'}/${id}/permissions`),
  setCloudPermission: (
    resourceType: 'file' | 'folder',
    id: string,
    body: { target_type: 'user' | 'department'; target_id: string; permission: 'view' | 'edit' },
  ) =>
    request<any>(`/api/cloud/${resourceType === 'folder' ? 'folders' : 'files'}/${id}/permissions`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteCloudPermission: (resourceType: 'file' | 'folder', id: string, permId: string) =>
    request<{ ok: boolean }>(`/api/cloud/${resourceType === 'folder' ? 'folders' : 'files'}/${id}/permissions/${permId}`, {
      method: 'DELETE',
    }),
  createShareLink: (fileId: string, body: { password?: string; expires_hours?: number | null }) =>
    request<any>(`/api/cloud/files/${fileId}/share`, { method: 'POST', body: JSON.stringify(body) }),
  getFileShareLinks: (fileId: string) => request<{ shares: CloudShareLink[] }>(`/api/cloud/files/${fileId}/shares`),
  getOrgShareLinks: () => request<{ shares: CloudShareLink[] }>('/api/cloud/shares'),
  revokeShareLink: (token: string) => request<{ ok: boolean }>(`/api/cloud/shares/${encodeURIComponent(token)}`, { method: 'DELETE' }),

  // Chat & Workspace
  updateVibe: (userId: string, body: { vibe_emoji?: string; vibe_text?: string; status?: string }) =>
    request(`/api/users/${userId}/vibe`, { method: 'PATCH', body: JSON.stringify(body) }),
  updateMyLocale: (locale: 'vi' | 'en' | 'zh') =>
    request<{ ok: boolean; locale: 'vi' | 'en' | 'zh'; user: User }>('/api/users/me/locale', {
      method: 'PATCH',
      body: JSON.stringify({ locale }),
    }),
  updateMyTimezone: (timezone: string | null) =>
    request<{ ok: boolean; timezone: string | null; effective_timezone: string; user: User }>('/api/users/me/timezone', {
      method: 'PATCH',
      body: JSON.stringify({ timezone }),
    }),
  getChannels: () => request<any[]>('/api/channels'),
  createChannel: (body: any) => request('/api/channels', { method: 'POST', body: JSON.stringify(body) }),
  createDm: (target_user_id: string) => request<any>('/api/channels/dm', { method: 'POST', body: JSON.stringify({ target_user_id }) }),
  getContacts: () => request<ContactsOverview>('/api/contacts'),
  updateContactSettings: (body: { discover_by_email?: boolean; discover_by_phone?: boolean }) =>
    request<{ discover_by_email: boolean; discover_by_phone: boolean }>('/api/contacts/settings', { method: 'PATCH', body: JSON.stringify(body) }),
  lookupContact: (query: string) =>
    request<{ match: ContactCard | null; self?: boolean }>('/api/contacts/lookup', { method: 'POST', body: JSON.stringify({ query }) }),
  sendContactRequest: (body: { query?: string; user_id?: string; message?: string }) =>
    request<{ status: 'pending' | 'accepted'; request: ContactRequest }>('/api/contacts/requests', { method: 'POST', body: JSON.stringify(body) }),
  acceptContactRequest: (id: string) => request<{ status: 'accepted'; request: ContactRequest }>(`/api/contacts/requests/${id}/accept`, { method: 'POST' }),
  declineContactRequest: (id: string) => request<{ status: 'declined' }>(`/api/contacts/requests/${id}/decline`, { method: 'POST' }),
  cancelContactRequest: (id: string) => request<{ status: 'cancelled' }>(`/api/contacts/requests/${id}`, { method: 'DELETE' }),
  removeContact: (userId: string) => request<{ ok: boolean }>(`/api/contacts/${userId}`, { method: 'DELETE' }),
  blockContact: (userId: string) => request<{ ok: boolean; blocked: boolean }>(`/api/contacts/${userId}/block`, { method: 'POST' }),
  unblockContact: (userId: string) => request<{ ok: boolean; blocked: boolean }>(`/api/contacts/${userId}/block`, { method: 'DELETE' }),
  updateChannel: (id: string, body: any) => request<any>(`/api/channels/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  setChannelAutoDelete: (id: string, seconds: number) =>
    request<any>(`/api/channels/${id}/auto-delete`, { method: 'PATCH', body: JSON.stringify({ seconds }) }),
  addChannelMembers: (id: string, user_ids: string[]) =>
    request<any>(`/api/channels/${id}/members`, { method: 'POST', body: JSON.stringify({ user_ids }) }),
  updateChannelMember: (id: string, userId: string, body: any) =>
    request<any>(`/api/channels/${id}/members/${userId}`, { method: 'PATCH', body: JSON.stringify(body) }),
  removeChannelMember: (id: string, userId: string) =>
    request<any>(`/api/channels/${id}/members/${userId}`, { method: 'DELETE' }),
  getPresence: (ids: string[]) =>
    request<{ items: { user_id: string; online: boolean; last_seen_at: string | null; hidden?: boolean }[] }>(
      `/api/presence?ids=${encodeURIComponent(ids.join(','))}`,
    ),
  updatePrivacy: (body: { show_last_seen: boolean }) =>
    request<{ ok: boolean; user: any }>('/api/users/me/privacy', { method: 'PATCH', body: JSON.stringify(body) }),
  markChannelUnread: (channelId: string, messageId?: string) =>
    request<{ ok: boolean; channel_id: string; unread_count: number; mention_count: number; last_read_message_id: string | null }>(
      `/api/channels/${channelId}/mark-unread`,
      { method: 'POST', body: JSON.stringify(messageId ? { message_id: messageId } : {}) },
    ),
  markRead: (channelId: string, messageIds?: string[]) =>
    request<{ ok: boolean; count?: number; unread_count?: number; mention_count?: number; last_read_at?: string }>(
      `/api/channels/${channelId}/read`,
      { method: 'POST', body: JSON.stringify(messageIds?.length ? { message_ids: messageIds } : {}) },
    ),
  markChannelRead: (channelId: string, messageIds?: string[]) =>
    request<{ ok: boolean; count?: number; unread_count?: number; mention_count?: number }>(
      `/api/channels/${channelId}/mark-read`,
      { method: 'POST', body: JSON.stringify(messageIds?.length ? { message_ids: messageIds } : {}) },
    ),
  markThreadRead: (rootMessageId: string) =>
    request<{ ok: boolean; thread_root_id: string; channel_id: string; thread_unread_count: number }>(
      `/api/messages/${rootMessageId}/thread/read`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  updateChannelNotificationMode: (channelId: string, notification_mode: 'all' | 'mentions' | 'mute') =>
    request<any>(`/api/channels/${channelId}/notification-mode`, {
      method: 'PATCH',
      body: JSON.stringify({ notification_mode }),
    }),
  getChannelPins: (channelId: string) => request<ChatMessage[]>(`/api/channels/${channelId}/pins`),
  listChannelInvites: (channelId: string) => request<ChannelInvite[]>(`/api/channels/${channelId}/invites`),
  createChannelInvite: (
    channelId: string,
    body: { expires_in_hours?: number | null; max_uses?: number | null; requires_approval?: boolean; label?: string },
  ) => request<ChannelInvite>(`/api/channels/${channelId}/invites`, { method: 'POST', body: JSON.stringify(body) }),
  revokeChannelInvite: (channelId: string, code: string) =>
    request<ChannelInvite>(`/api/channels/${channelId}/invites/${encodeURIComponent(code)}`, { method: 'DELETE' }),
  previewInvite: (code: string) => request<InvitePreview>(`/api/invites/${encodeURIComponent(code)}`),
  joinInvite: (code: string, note = '') =>
    request<{ status: 'joined' | 'member' | 'pending'; channel_id: string; request_id?: string; needs_org_switch?: boolean }>(
      `/api/invites/${encodeURIComponent(code)}/join`,
      { method: 'POST', body: JSON.stringify({ note }) },
    ),
  listJoinRequests: (channelId: string) => request<ChannelJoinRequest[]>(`/api/channels/${channelId}/join-requests`),
  decideJoinRequest: (channelId: string, requestId: string, action: 'approve' | 'reject') =>
    request<{ ok: boolean }>(`/api/channels/${channelId}/join-requests/${requestId}/${action}`, { method: 'POST', body: '{}' }),
  getChannelDrafts: () => request<any[]>('/api/channels/drafts'),
  getChannelDraft: (channelId: string) => request<any>(`/api/channels/${channelId}/draft`),
  saveChannelDraft: (channelId: string, content: string, reply_to_id: string | null = null) =>
    request<any>(`/api/channels/${channelId}/draft`, {
      method: 'PUT',
      body: JSON.stringify({ content, reply_to_id }),
    }),
  getMessages: (
    channelId: string,
    params?: { q?: string; filter?: string; type?: string; sender_id?: string; date_from?: string; date_to?: string; limit?: number; offset?: number; before?: string },
  ) => {
    const sp = new URLSearchParams();
    if (params?.q) sp.set('q', params.q);
    if (params?.filter) sp.set('filter', params.filter);
    if (params?.type) sp.set('type', params.type);
    if (params?.sender_id) sp.set('sender_id', params.sender_id);
    if (params?.date_from) sp.set('date_from', params.date_from);
    if (params?.date_to) sp.set('date_to', params.date_to);
    if (params?.limit) sp.set('limit', String(params.limit));
    if (params?.offset) sp.set('offset', String(params.offset));
    if (params?.before) sp.set('before', params.before);
    const qs = sp.toString();
    return request<any[]>(`/api/channels/${channelId}/messages${qs ? `?${qs}` : ''}`);
  },
  getChannelMessagesPage: async (
    channelId: string,
    params?: { limit?: number; offset?: number; before?: string; q?: string; filter?: string; type?: string; sender_id?: string; date_from?: string; date_to?: string },
  ): Promise<{ messages: any[]; hasMore: boolean; nextCursor: string | null; totalCount: number; scanCapped: boolean }> => {
    const sp = new URLSearchParams();
    sp.set('limit', String(params?.limit || 60));
    if (params?.offset) sp.set('offset', String(params.offset));
    if (params?.before) sp.set('before', params.before);
    if (params?.q) sp.set('q', params.q);
    if (params?.filter) sp.set('filter', params.filter);
    if (params?.type) sp.set('type', params.type);
    if (params?.sender_id) sp.set('sender_id', params.sender_id);
    if (params?.date_from) sp.set('date_from', params.date_from);
    if (params?.date_to) sp.set('date_to', params.date_to);
    const token = getAuthToken();
    const res = await fetch(apiUrl(`/api/channels/${channelId}/messages?${sp.toString()}`), {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (res.status === 401) window.dispatchEvent(new CustomEvent('ekoflow:unauthorized'));
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(err.error || i18n.t('common:api.status', { status: res.status }));
    }
    const messages = await res.json();
    const hasMore = res.headers.get('X-Has-More') === 'true';
    const nextCursor = res.headers.get('X-Next-Cursor') || null;
    const totalCountHeader = res.headers.get('X-Total-Count');
    const totalCount = totalCountHeader !== null ? Number(totalCountHeader) : (Array.isArray(messages) ? messages.length : 0);
    // Set when the server searched decrypted text and stopped at its scan limit (older messages unsearched).
    const scanCapped = res.headers.get('X-Search-Scan-Capped') === 'true';
    return { messages: Array.isArray(messages) ? messages : [], hasMore, nextCursor, totalCount, scanCapped };
  },
  getMessageHistory: (messageId: string) => request<any>(`/api/messages/${messageId}/history`),
  getThread: (messageId: string) => request<any>(`/api/messages/${messageId}/thread`),
  setThreadFollow: (messageId: string, follow: boolean) =>
    request<{ ok: boolean; following: boolean }>(`/api/messages/${messageId}/thread-follow`, { method: 'POST', body: JSON.stringify({ follow }) }),
  sendMessage: (channelId: string, body: any) =>
    request(`/api/channels/${channelId}/messages`, { method: 'POST', body: JSON.stringify(body) }),
  patchMessage: (id: string, body: any) =>
    request(`/api/messages/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  recallMessage: (id: string) => request(`/api/messages/${id}/recall`, { method: 'POST' }),
  forwardMessage: (id: string, target_channel_ids: string[]) =>
    request(`/api/messages/${id}/forward`, { method: 'POST', body: JSON.stringify({ target_channel_ids }) }),
  mergeForwardMessages: (message_ids: string[], target_channel_id: string, title?: string) =>
    request('/api/messages/merge-forward', {
      method: 'POST',
      body: JSON.stringify({ message_ids, target_channel_id, title }),
    }),
  getMessageReads: (id: string) => request<any>(`/api/messages/${id}/reads`),
  getSavedMessages: () => request<any[]>('/api/saved-messages'),
  toggleSavedMessage: (messageId: string) => request<any>(`/api/saved-messages/${messageId}/toggle`, { method: 'POST' }),
  getAdminDiagnostics: () => request<AdminDiagnosticsReport>('/api/admin/diagnostics'),
  sendDiagnosticsTestMail: () =>
    request<{ ok: boolean; driver: string; to: string }>('/api/admin/diagnostics/test-mail', { method: 'POST', body: '{}' }),
  getBotSettings: () => request<{ has_gemini_key: boolean }>('/api/bot/settings'),
  getOrgConfig: () => request<OrgConfig>('/api/admin/org-config'),
  updateOrgAiConfig: (body: { api_key?: string; dictionary_mode?: boolean }) =>
    request<OrgConfig>('/api/admin/org-config/ai', { method: 'PUT', body: JSON.stringify(body) }),
  removeOrgGeminiKey: () => request<OrgConfig>('/api/admin/org-config/ai/key', { method: 'DELETE' }),
  testOrgGeminiKey: (api_key?: string) =>
    request<{ ok: boolean; model?: string; latency_ms?: number }>('/api/admin/org-config/ai/test', {
      method: 'POST',
      body: JSON.stringify(api_key ? { api_key } : {}),
    }),
  updateBotSettings: (gemini_api_key: string) =>
    request<{ has_gemini_key: boolean }>('/api/bot/settings', { method: 'PATCH', body: JSON.stringify({ gemini_api_key }) }),
  deleteMessage: (id: string) => request(`/api/messages/${id}`, { method: 'DELETE' }),
  toggleReaction: (id: string, emoji: string, user_id: string) =>
    request(`/api/messages/${id}/reactions`, { method: 'POST', body: JSON.stringify({ emoji, user_id }) }),

  getProjects: () => request<any[]>('/api/projects'),
  createProject: (body: { name: string; code?: string; color?: string; description?: string }) =>
    request<any>('/api/projects', { method: 'POST', body: JSON.stringify(body) }),
  createTask: (body: any) => request<any>('/api/tasks', { method: 'POST', body: JSON.stringify(body) }),
  patchTask: (id: string, body: any) => request<any>(`/api/tasks/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  toggleTaskMemberDone: (id: string) => request<any>(`/api/tasks/${id}/toggle-member-done`, { method: 'POST', body: '{}' }),
  promoteSubtask: (taskId: string, subId: string) =>
    request<any>(`/api/tasks/${taskId}/subtasks/${subId}/promote`, { method: 'POST', body: '{}' }),
  runTaskRemindersNow: () => request<{ ok: boolean; fired_task_reminders: number; fired_subtask_reminders: number }>('/api/tasks/reminders/run-now', { method: 'POST', body: '{}' }),
  duplicateTask: (id: string) => request<any>(`/api/tasks/${id}/duplicate`, { method: 'POST' }),
  bulkUpdateTasks: (body: { ids: string[]; action: 'status' | 'priority' | 'assignee' | 'delete'; value?: string }) =>
    request<{ ok: boolean; affected: number }>('/api/tasks/bulk', { method: 'POST', body: JSON.stringify(body) }),
  getTasksPage: (params: { limit?: number; offset?: number; status?: string; project_id?: string; assignee_id?: string; priority?: string; q?: string } = {}) => {
    const sp = new URLSearchParams({ paginated: '1' });
    if (params.limit !== undefined) sp.set('limit', String(params.limit));
    if (params.offset !== undefined) sp.set('offset', String(params.offset));
    if (params.status && params.status !== 'all') sp.set('status', params.status);
    if (params.project_id && params.project_id !== 'all') sp.set('project_id', params.project_id);
    if (params.assignee_id && params.assignee_id !== 'all') sp.set('assignee_id', params.assignee_id);
    if (params.priority && params.priority !== 'all') sp.set('priority', params.priority);
    if (params.q?.trim()) sp.set('q', params.q.trim());
    return request<{ items: TaskItem[]; total: number; limit: number; offset: number; has_more: boolean; next_offset: number }>(
      `/api/tasks?${sp.toString()}`,
    );
  },
  reorderTasks: (items: Array<{ id: string; status?: TaskItem['status']; custom_status_id?: string | null; position: number }>) =>
    request<{ ok: boolean; updated: TaskItem[] }>('/api/tasks/reorder', {
      method: 'POST',
      body: JSON.stringify({ items }),
    }),
  deleteTask: (id: string) =>
    request<{ ok: boolean; id: string; trash_id: string; removed_ids: string[]; detached_ids: string[]; retention_days: number }>(`/api/tasks/${id}`, {
      method: 'DELETE',
    }),
  getTaskTrash: () => request<{ items: TaskTrashItem[]; retention_days: number }>('/api/tasks/trash'),
  restoreTaskTrash: (trashId: string) => request<{ ok: boolean; task: any; tasks: any[] }>(`/api/tasks/trash/${trashId}/restore`, { method: 'POST' }),
  purgeTaskTrash: (trashId: string) => request<{ ok: boolean; id: string }>(`/api/tasks/trash/${trashId}`, { method: 'DELETE' }),
  getTaskTemplates: (kind?: 'task' | 'list') => request<TaskTemplate[]>(`/api/task-templates${kind ? `?kind=${kind}` : ''}`),
  createTaskTemplate: (body: { name: string; description?: string; visibility?: 'org' | 'private'; source_task_id?: string; source_list_id?: string }) =>
    request<TaskTemplate>('/api/task-templates', { method: 'POST', body: JSON.stringify(body) }),
  updateTaskTemplate: (id: string, body: { name?: string; description?: string; visibility?: 'org' | 'private' }) =>
    request<TaskTemplate>(`/api/task-templates/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteTaskTemplate: (id: string) => request<{ ok: boolean; id: string }>(`/api/task-templates/${id}`, { method: 'DELETE' }),
  applyTaskTemplate: (id: string, body: { list_id?: string; section_id?: string; due_date?: string; title?: string; name?: string } = {}) =>
    request<{ task?: any; tasks: any[]; list?: any }>(`/api/task-templates/${id}/apply`, { method: 'POST', body: JSON.stringify(body) }),
  getTaskDetails: (id: string) => request<{ task: any; comments: any[]; activities: any[]; timeLogs: any[] }>(`/api/tasks/${id}/details`),
  getTaskActivities: (id: string) => request<any[]>(`/api/tasks/${id}/activities`),
  addTaskComment: (id: string, bodyOrContent: string | { content: string; mentions?: string[]; attachments?: any[] }) => {
    const payload = typeof bodyOrContent === 'string' ? { content: bodyOrContent } : bodyOrContent;
    return request<{ comment: any; task: any }>(`/api/tasks/${id}/comments`, { method: 'POST', body: JSON.stringify(payload) });
  },
  updateTaskComment: (taskId: string, commentId: string, body: { content: string; mentions?: string[]; attachments?: any[] }) =>
    request<{ comment: any }>(`/api/tasks/${taskId}/comments/${commentId}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteTaskComment: (taskId: string, commentId: string) =>
    request<{ ok: boolean; id: string; task: any }>(`/api/tasks/${taskId}/comments/${commentId}`, { method: 'DELETE' }),
  getTaskLists: () => request<any[]>('/api/task-lists'),
  getTaskStatuses: () => request<any[]>('/api/task-statuses'),
  createTaskStatus: (body: { name: string; category: string; color?: string; list_id?: string | null }) =>
    request<any>('/api/task-statuses', { method: 'POST', body: JSON.stringify(body) }),
  updateTaskStatus: (id: string, body: { name?: string; category?: string; color?: string; position?: number }) =>
    request<any>(`/api/task-statuses/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteTaskStatus: (id: string) => request<any>(`/api/task-statuses/${id}`, { method: 'DELETE' }),
  createTaskList: (body: { name: string; description?: string; color?: string; sections?: string[]; members?: { user_id: string; role: string }[] }) =>
    request<any>('/api/task-lists', { method: 'POST', body: JSON.stringify(body) }),
  updateTaskList: (listId: string, body: { name?: string; description?: string; color?: string; restrict_tasks?: boolean }) =>
    request<any>(`/api/task-lists/${listId}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteTaskList: (listId: string) => request<{ ok: boolean; id: string }>(`/api/task-lists/${listId}`, { method: 'DELETE' }),
  updateTaskListMembers: (listId: string, members: { user_id: string; role: 'owner' | 'editor' | 'viewer' }[]) =>
    request<any>(`/api/task-lists/${listId}/members`, { method: 'PUT', body: JSON.stringify({ members }) }),
  createTaskListSection: (listId: string, name: string, position?: number) =>
    request<any>(`/api/task-lists/${listId}/sections`, { method: 'POST', body: JSON.stringify({ name, position }) }),
  updateTaskListSection: (listId: string, sectionId: string, body: { name?: string; position?: number }) =>
    request<any>(`/api/task-lists/${listId}/sections/${sectionId}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteTaskListSection: (listId: string, sectionId: string) =>
    request<{ ok: boolean }>(`/api/task-lists/${listId}/sections/${sectionId}`, { method: 'DELETE' }),
  addTaskToList: (listId: string, task_id: string, section_id?: string | null, position?: number) =>
    request<{ task: any; list: any }>(`/api/task-lists/${listId}/tasks`, { method: 'POST', body: JSON.stringify({ task_id, section_id, position }) }),
  moveTaskInList: (listId: string, taskId: string, body: { section_id?: string | null; position?: number }) =>
    request<{ task: any; list: any }>(`/api/task-lists/${listId}/tasks/${taskId}`, { method: 'PATCH', body: JSON.stringify(body) }),
  removeTaskFromList: (listId: string, taskId: string) =>
    request<{ ok: boolean; task: any; list: any }>(`/api/task-lists/${listId}/tasks/${taskId}`, { method: 'DELETE' }),
  getTaskViewPrefs: () => request<{ prefs: any; updated_at: string | null }>('/api/tasks/view-prefs'),
  saveTaskViewPrefs: (prefs: any) => request<{ prefs: any; updated_at: string }>('/api/tasks/view-prefs', { method: 'PUT', body: JSON.stringify({ prefs }) }),
  toggleTaskTimer: (id: string, note?: string) =>
    request<{ action: 'started' | 'stopped'; log: any; task: any }>(`/api/tasks/${id}/timer/toggle`, { method: 'POST', body: JSON.stringify({ note }) }),
  addTaskTimeLog: (id: string, duration_minutes: number, note?: string) =>
    request<{ log: any; task: any }>(`/api/tasks/${id}/time-logs`, { method: 'POST', body: JSON.stringify({ duration_minutes, note }) }),
  downloadCloudZip: async (body: { file_ids?: string[]; folder_id?: string }, fallbackName = 'EkoDrive') => {
    const token = getAuthToken();
    const res = await fetch(apiUrl('/api/cloud/download-zip'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => null);
      throw new Error(err?.error || i18n.t('common:api.downloadZip'));
    }
    const disposition = res.headers.get('content-disposition') || '';
    const match = disposition.match(/filename\*=UTF-8''([^;]+)/i);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = match ? decodeURIComponent(match[1]) : `${fallbackName}.zip`;
    a.click();
    URL.revokeObjectURL(url);
  },
  downloadTasksCsv: async () => {
    const token = getAuthToken();
    const res = await fetch(apiUrl('/api/tasks/export/csv'), { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!res.ok) throw new Error(i18n.t('common:api.exportTasks'));
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ekoflow-tasks.csv';
    a.click();
    URL.revokeObjectURL(url);
  },

  getDocs: () => request<DocItem[]>('/api/docs'),
  getWikiSpaces: () => request<{ spaces: import('./types').WikiSpace[] }>('/api/wiki/spaces'),
  createWikiSpace: (body: Partial<Pick<import('./types').WikiSpace, 'name' | 'icon' | 'description' | 'visibility' | 'default_access'>>) =>
    request<import('./types').WikiSpace>('/api/wiki/spaces', { method: 'POST', body: JSON.stringify(body) }),
  updateWikiSpace: (
    id: string,
    body: Partial<Pick<import('./types').WikiSpace, 'name' | 'icon' | 'description' | 'visibility' | 'default_access' | 'home_page_id'>>,
  ) => request<import('./types').WikiSpace>(`/api/wiki/spaces/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteWikiSpace: (id: string) => request<{ ok: boolean }>(`/api/wiki/spaces/${id}`, { method: 'DELETE' }),
  getWikiPages: (id: string) =>
    request<{ space: import('./types').WikiSpace; pages: import('./types').WikiPageNode[] }>(`/api/wiki/spaces/${id}/pages`),
  createWikiPage: (id: string, body: { title?: string; parent_id?: string | null }) =>
    request<{ id: string; title: string; parent_id: string | null; wiki_space_id: string }>(`/api/wiki/spaces/${id}/pages`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  moveWikiPage: (pageId: string, body: { parent_id?: string | null; space_id?: string | null }) =>
    request<{ ok: boolean; moved: number }>(`/api/wiki/pages/${pageId}/move`, { method: 'POST', body: JSON.stringify(body) }),
  getWikiMembers: (id: string) => request<{ members: import('./types').WikiSpaceMember[] }>(`/api/wiki/spaces/${id}/members`),
  setWikiMember: (id: string, body: { subject_type: 'user' | 'department' | 'group'; subject_id: string; role: import('./types').WikiSpaceRole }) =>
    request<{ ok: boolean }>(`/api/wiki/spaces/${id}/members`, { method: 'PUT', body: JSON.stringify(body) }),
  removeWikiMember: (id: string, type: string, subjectId: string) =>
    request<{ ok: boolean }>(`/api/wiki/spaces/${id}/members/${type}/${encodeURIComponent(subjectId)}`, { method: 'DELETE' }),
  createDoc: (body: any) => request<any>('/api/docs', { method: 'POST', body: JSON.stringify(body) }),
  patchDoc: (id: string, body: any) => request<any>(`/api/docs/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteDoc: (id: string) => request(`/api/docs/${id}`, { method: 'DELETE' }),
  getDocRevisions: (id: string) => request<any[]>(`/api/docs/${id}/revisions`),
  restoreDocRevision: (id: string, revId: string) =>
    request<{ doc: any; revisions: any[] }>(`/api/docs/${id}/revisions/${revId}/restore`, { method: 'POST' }),
  applyDocTemplate: (id: string, body: { title?: string; blocks: any[]; template_label?: string }) =>
    request<any>(`/api/docs/${id}/apply-template`, { method: 'POST', body: JSON.stringify(body) }),
  mentionInDoc: (id: string, body: { user_ids: string[]; block_id?: string | null; excerpt?: string }) =>
    request<{ ok: boolean; notified_count: number }>(`/api/docs/${id}/mention`, { method: 'POST', body: JSON.stringify(body) }),
  downloadDocx: async (id: string, filenameBase = 'ekodocs') => {
    const token = getAuthToken();
    const res = await fetch(apiUrl(`/api/docs/${id}/export/docx`), {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: i18n.t('common:api.exportDocx') }));
      throw new Error(err.error || i18n.t('common:api.exportDocx'));
    }
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    const slug = filenameBase
      .toLowerCase()
      .replace(/[^a-z0-9\u00c0-\u1ef9]+/gi, '-')
      .replace(/^-|-$/g, '');
    a.download = `${slug || 'ekodocs'}.docx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
  importDocxFile: async (file: File, docId?: string) => {
    const token = getAuthToken();
    const form = new FormData();
    form.append('file', file);
    const url = docId ? `/api/docs/${docId}/import/docx` : '/api/docs/import/docx';
    const res = await fetch(apiUrl(url), {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: form,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: i18n.t('common:api.importDocx') }));
      throw new Error(err.error || i18n.t('common:api.importDocx2'));
    }
    return res.json();
  },

  toggleSkill: (key: string, enabled: boolean) =>
    request(`/api/skills/${key}`, { method: 'PATCH', body: JSON.stringify({ enabled }) }),
  downloadApprovalsCsv: async (status = '') => {
    const token = getAuthToken();
    const qs = status ? `?status=${encodeURIComponent(status)}` : '';
    const res = await fetch(apiUrl(`/api/approvals/export/csv${qs}`), { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!res.ok) throw new Error(i18n.t('common:api.exportApprovals'));
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'ekoflow-approvals.csv';
    a.click();
    URL.revokeObjectURL(url);
  },
  createPoll: (body: any) => request('/api/polls', { method: 'POST', body: JSON.stringify(body) }),
  votePoll: (id: string, option_id: string) =>
    request(`/api/polls/${id}/vote`, { method: 'POST', body: JSON.stringify({ option_id }) }),
  createStandup: (body: any) => request('/api/standups', { method: 'POST', body: JSON.stringify(body) }),
  toggleCheckin: (body: {
    mode?: string;
    mood?: string;
    note?: string;
    gps_lat?: number;
    gps_lng?: number;
    gps_accuracy?: number;
    wifi_bssid?: string;
    photo_url?: string;
    attendance_context?: 'normal' | 'out_of_office' | 'business_trip';
  }) => request<any>('/api/checkins/toggle', { method: 'POST', body: JSON.stringify(body) }),
  getAttendanceTimesheet: (month: string) =>
    request<any>(`/api/attendance/timesheet?month=${encodeURIComponent(month)}`),
  downloadAttendanceCsv: async (month: string) => {
    const token = getAuthToken();
    const res = await fetch(apiUrl(`/api/attendance/export/csv?month=${encodeURIComponent(month)}`), {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    });
    if (!res.ok) throw new Error(i18n.t('common:api.exportAttendance'));
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ekoflow-bang-cong-${month}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  },
  createKudos: (body: any) => request<any>('/api/kudos', { method: 'POST', body: JSON.stringify(body) }),
  createDeal: (body: any) => request('/api/deals', { method: 'POST', body: JSON.stringify(body) }),
  patchDeal: (id: string, body: any) => request(`/api/deals/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  patchOkr: (id: string, body: any) => request(`/api/okrs/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  getHuddles: () => request<{ active: HuddleItem[]; history: HuddleItem[] }>('/api/huddles'),
  getHuddleDetail: (id: string) =>
    request<{ huddle: HuddleItem; messages: HuddleMessageItem[] }>(`/api/huddles/${id}`),
  startHuddle: (body: any) => request<HuddleItem>('/api/huddles/start', { method: 'POST', body: JSON.stringify(body) }),
  joinHuddle: (id: string) => request<HuddleItem>(`/api/huddles/${id}/join`, { method: 'POST' }),
  joinHuddleByCode: (code: string) =>
    request<HuddleItem>('/api/huddles/join-code', { method: 'POST', body: JSON.stringify({ code }) }),
  leaveHuddle: (id: string) => request<any>(`/api/huddles/${id}/leave`, { method: 'POST' }),
  patchHuddleState: (
    id: string,
    body: { muted?: boolean; camOn?: boolean; screenOn?: boolean; handRaised?: boolean },
  ) => request<HuddleItem>(`/api/huddles/${id}/state`, { method: 'PATCH', body: JSON.stringify(body) }),
  sendHuddleReaction: (id: string, emoji: string) =>
    request<any>(`/api/huddles/${id}/reaction`, { method: 'POST', body: JSON.stringify({ emoji }) }),
  getHuddleMessages: (id: string) => request<HuddleMessageItem[]>(`/api/huddles/${id}/messages`),
  sendHuddleMessage: (id: string, content: string, kind = 'text') =>
    request<HuddleMessageItem>(`/api/huddles/${id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ content, kind }),
    }),
  saveHuddleNotes: (id: string, notes_md: string) =>
    request<{ ok: boolean; notes_md: string; notes_doc_id: string | null }>(`/api/huddles/${id}/notes`, {
      method: 'PUT',
      body: JSON.stringify({ notes_md }),
    }),
  inviteToHuddle: (id: string, user_ids: string[]) =>
    request<any>(`/api/huddles/${id}/invite`, { method: 'POST', body: JSON.stringify({ user_ids }) }),
  declineHuddle: (id: string) => request<{ ok: boolean }>(`/api/huddles/${id}/decline`, { method: 'POST' }),
  getCallHistory: (params?: { limit?: number; before?: string }) => {
    const q = new URLSearchParams();
    if (params?.limit) q.set('limit', String(params.limit));
    if (params?.before) q.set('before', params.before);
    const qs = q.toString();
    return request<{ items: CallHistoryItem[]; missed_unseen: number }>(`/api/calls/history${qs ? `?${qs}` : ''}`);
  },
  getMissedCallCount: () => request<{ missed_unseen: number }>('/api/calls/missed-count'),
  getCallUsage: () => request<CallUsage>('/api/calls/usage'),
  markMissedCallsSeen: () => request<{ ok: boolean; marked: number; missed_unseen: number }>('/api/calls/missed/seen', { method: 'POST' }),
  endHuddle: (id: string, body: any) => request<any>(`/api/huddles/${id}/end`, { method: 'POST', body: JSON.stringify(body) }),
  getWorkplaceFavorites: () => request<{ favorites: string[] }>('/api/workplace/favorites'),
  toggleWorkplaceFavorite: (app_key: string) =>
    request<{ favorites: string[] }>('/api/workplace/favorites/toggle', {
      method: 'POST',
      body: JSON.stringify({ app_key }),
    }),
  getRtcConfig: () =>
    request<{
      iceServers: RTCIceServer[];
      turn_source?: string;
      relay_quota_exceeded?: boolean;
      relay_notice?: string | null;
      relay_usage?: { month_key: string; used_bytes: number; quota_bytes: number | null; remaining_bytes: number | null; exceeded: boolean };
      sfu_url?: string;
      sfu_enabled?: boolean;
      constraints: any;
    }>('/api/rtc/config'),
  getSfuToken: (huddleId: string) =>
    request<{ url: string; token: string; room: string }>(`/api/huddles/${huddleId}/sfu-token`, { method: 'POST' }),
  reportRtcRelayUsage: (body: { huddle_id?: string | null; bytes_sent: number; bytes_received: number }) =>
    request<{ ok: boolean; used_bytes: number; quota_bytes: number | null; remaining_bytes: number | null; exceeded: boolean }>(
      '/api/rtc/relay-usage',
      { method: 'POST', body: JSON.stringify(body) },
    ),
  getHuddleRtcStatus: (id: string) =>
    request<{ huddle_id: string; active_peers: any[]; peer_count: number }>(`/api/huddles/${id}/rtc-status`),
  getHuddleRecordings: (id: string) => request<any[]>(`/api/huddles/${id}/recordings`),
  uploadHuddleRecording: async (id: string, blob: Blob, durationSec = 0) => {
    const fd = new FormData();
    fd.append('file', blob, `cuoc-hop-${id}-${Date.now()}.webm`);
    fd.append('duration_sec', String(durationSec));
    const token = getAuthToken();
    const res = await fetch(apiUrl(`/api/huddles/${id}/recording`), {
      method: 'POST',
      headers: token ? { Authorization: `Bearer ${token}` } : {},
      body: fd,
    });
    if (!res.ok) throw new Error(i18n.t('common:api.uploadRecording'));
    return res.json();
  },
  getRecordingStreamUrl: (recId: string) => withAuthUrl(`/api/huddles/recordings/${recId}/stream`),
  createReminder: (body: any) => request('/api/reminders', { method: 'POST', body: JSON.stringify(body) }),
  toggleReminder: (id: string, done?: boolean) =>
    request(`/api/reminders/${id}/done`, { method: 'PATCH', body: JSON.stringify({ done }) }),

  // EkoMail
  getEmails: (folder = '', q = '', filter = '', accountId = '', page?: { limit?: number; before?: string | null }) =>
    request<{ emails: any[]; counts?: any; next_cursor?: string | null }>(
      `/api/mail?folder=${encodeURIComponent(folder)}&q=${encodeURIComponent(q)}${filter ? `&filter=${encodeURIComponent(filter)}` : ''}${accountId ? `&account_id=${encodeURIComponent(accountId)}` : ''}${page?.limit ? `&limit=${page.limit}` : ''}${page?.before ? `&before=${encodeURIComponent(page.before)}` : ''}`,
    ),
  getEmailThread: (threadId: string) =>
    request<{ thread_id: string; messages: any[] }>(`/api/mail/threads/${encodeURIComponent(threadId)}`),
  getMailFolders: () => request<{ folders: any[] }>('/api/mail/folders'),
  createMailFolder: (body: { name: string; parent_id?: string | null }) =>
    request<any>('/api/mail/folders', { method: 'POST', body: JSON.stringify(body) }),
  patchMailFolder: (id: string, body: { name?: string }) =>
    request<any>(`/api/mail/folders/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteMailFolder: (id: string) => request<any>(`/api/mail/folders/${id}`, { method: 'DELETE' }),
  getMailProviders: () => request<{ providers: any[] }>('/api/mail/providers'),
  getMailAccounts: () => request<{ accounts: any[] }>('/api/mail/accounts'),
  createMailAccount: (body: any) =>
    request<{ account: any; verification?: any }>('/api/mail/accounts', { method: 'POST', body: JSON.stringify(body) }),
  patchMailAccount: (id: string, body: any) =>
    request<{ account: any }>(`/api/mail/accounts/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteMailAccount: (id: string) =>
    request<{ ok: boolean }>(`/api/mail/accounts/${id}`, { method: 'DELETE' }),
  testMailAccount: (id: string) =>
    request<any>(`/api/mail/accounts/${id}/test`, { method: 'POST', body: '{}' }),
  syncMailAccount: (id: string) =>
    request<any>(`/api/mail/accounts/${id}/sync`, { method: 'POST', body: '{}' }),
  getMailOAuthStatus: () => request<{ providers: Record<string, any> }>('/api/mail/oauth/status'),
  startMailOAuth: (body: { provider: 'google' | 'microsoft'; color?: string; is_default?: boolean }) =>
    request<{ auth_url: string; state: string; redirect_uri: string; provider: string }>('/api/mail/oauth/start', {
      method: 'POST',
      body: JSON.stringify(body),
      // Keeps the one-time browser-binding cookie when the API is on another origin.
      credentials: 'include',
    }),
  getMailIdentities: () => request<{ identities: any[] }>('/api/mail/identities'),
  getMailLabels: () => request<{ labels: any[] }>('/api/mail/labels'),
  createMailLabel: (body: { name: string; color?: string }) =>
    request<any>('/api/mail/labels', { method: 'POST', body: JSON.stringify(body) }),
  patchMailLabel: (id: string, body: { name?: string; color?: string }) =>
    request<any>(`/api/mail/labels/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteMailLabel: (id: string) =>
    request<{ ok: boolean }>(`/api/mail/labels/${id}`, { method: 'DELETE' }),
  getMailPreferences: () =>
    request<{ undo_send_seconds: number; updated_at?: string | null }>('/api/mail/preferences'),
  updateMailPreferences: (body: { undo_send_seconds: number }) =>
    request<{ undo_send_seconds: number; updated_at?: string | null }>('/api/mail/preferences', {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  sendEmail: (body: any) => request<any>('/api/mail', { method: 'POST', body: JSON.stringify(body) }),
  sendScheduledEmailNow: (id: string) =>
    request<any>(`/api/mail/${id}/send-now`, { method: 'POST' }),
  cancelSendEmail: (id: string) =>
    request<{ ok: boolean; cancelled: boolean; email: any }>(`/api/mail/${id}/cancel-send`, { method: 'POST' }),
  snoozeEmail: (id: string, snoozed_until: string | null) =>
    request<any>(`/api/mail/${id}/snooze`, { method: 'POST', body: JSON.stringify({ snoozed_until }) }),
  addMailIcsToCalendar: (id: string) =>
    request<{ created: boolean; event: any; email: any }>(`/api/mail/${id}/ics/add-to-calendar`, { method: 'POST' }),
  rsvpMailIcs: (id: string, status: 'accepted' | 'tentative' | 'declined', note = '') =>
    request<{ ok: boolean; status: string; event_id: string | null; email: any; reply?: { sent: boolean; to?: string; reason?: string } | null }>(`/api/mail/${id}/ics/rsvp`, {
      method: 'POST',
      body: JSON.stringify({ status, note }),
    }),
  patchEmail: (id: string, body: any) => request<any>(`/api/mail/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteEmail: (id: string) => request<any>(`/api/mail/${id}`, { method: 'DELETE' }),
  shareEmailToChat: (id: string, channel_id: string) =>
    request<any>(`/api/mail/${id}/share-to-chat`, { method: 'POST', body: JSON.stringify({ channel_id }) }),
  emailToTask: (id: string, body: any = {}) =>
    request<any>(`/api/mail/${id}/to-task`, { method: 'POST', body: JSON.stringify(body) }),

  // Lark Sheet
  getSheets: () => request<any[]>('/api/sheets'),
  getSheet: (id: string) => request<any>(`/api/sheets/${id}`),
  createSheet: (body: { title?: string; folder?: string; tabs?: any[]; locale?: 'vi' | 'en' }) =>
    request<any>('/api/sheets', { method: 'POST', body: JSON.stringify(body) }),
  patchSheet: (id: string, body: any) => request<any>(`/api/sheets/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteSheet: (id: string) => request<any>(`/api/sheets/${id}`, { method: 'DELETE' }),
  getSheetTrash: () => request<SheetTrashItem[]>('/api/sheets?trashed=1'),
  restoreSheet: (id: string) => request<any>(`/api/sheets/${id}/restore`, { method: 'POST' }),
  purgeSheet: (id: string) => request<any>(`/api/sheets/${id}?permanent=1`, { method: 'DELETE' }),
  exportSheetXlsxUrl: (id: string) => withAuthUrl(`/api/sheets/${id}/export-xlsx`),
  importSheetXlsx: async (file: File, sheetId?: string) => {
    const fd = new FormData();
    fd.append('file', file);
    if (sheetId) fd.append('sheet_id', sheetId);
    const token = getAuthToken();
    const headers: Record<string, string> = {};
    if (token) headers['Authorization'] = `Bearer ${token}`;
    const res = await fetch(apiUrl('/api/sheets/import-xlsx'), { method: 'POST', headers, body: fd });
    if (!res.ok) {
      const err = await res.json().catch(() => ({ error: res.statusText }));
      throw new Error(formatApiErrorMessage(res.status, err, `HTTP ${res.status}`));
    }
    return res.json();
  },
  getSheetSnapshots: (id: string) => request<any[]>(`/api/sheets/${id}/snapshots`),
  createSheetSnapshot: (id: string, summary?: string) =>
    request<any>(`/api/sheets/${id}/snapshots`, { method: 'POST', body: JSON.stringify({ summary }) }),
  restoreSheetSnapshot: (id: string, snapId: string) =>
    request<any>(`/api/sheets/${id}/snapshots/${snapId}/restore`, { method: 'POST', body: JSON.stringify({}) }),

  // Lark Base
  getBaseTables: () => request<any[]>('/api/base/tables'),
  createBaseTable: (body: { name: string; description?: string; fields?: any[] }) =>
    request<any>('/api/base/tables', { method: 'POST', body: JSON.stringify(body) }),
  patchBaseTable: (id: string, body: any) => request<any>(`/api/base/tables/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  getBaseSharing: (tableId: string) => request<any>(`/api/base/tables/${tableId}/sharing`),
  updateBaseSharing: (tableId: string, body: { visibility?: string; org_access?: string; members?: { user_id: string; access_level: string }[] }) =>
    request<any>(`/api/base/tables/${tableId}/sharing`, { method: 'PUT', body: JSON.stringify(body) }),
  adminGetScim: () => request<import('./types').OrgScimSettings>('/api/admin/scim'),
  adminCreateScimToken: () =>
    request<import('./types').OrgScimSettings & { token: string }>('/api/admin/scim/token', { method: 'POST' }),
  adminRevokeScimToken: () => request<import('./types').OrgScimSettings>('/api/admin/scim/token', { method: 'DELETE' }),
  adminGetSso: () => request<import('./types').OrgSsoSettings>('/api/admin/sso'),
  adminSaveSso: (body: {
    issuer?: string;
    client_id?: string;
    client_secret?: string;
    enabled?: boolean;
    enforce?: boolean;
    default_role?: 'member' | 'guest';
  }) => request<import('./types').OrgSsoSettings>('/api/admin/sso', { method: 'PUT', body: JSON.stringify(body) }),
  adminDeleteSso: () => request<import('./types').OrgSsoSettings>('/api/admin/sso', { method: 'DELETE' }),
  adminAddSsoDomain: (domain: string) =>
    request<import('./types').OrgSsoSettings>('/api/admin/sso/domains', { method: 'POST', body: JSON.stringify({ domain }) }),
  adminVerifySsoDomain: (domain: string) =>
    request<import('./types').OrgSsoSettings>(`/api/admin/sso/domains/${encodeURIComponent(domain)}/verify`, { method: 'POST' }),
  adminRemoveSsoDomain: (domain: string) =>
    request<import('./types').OrgSsoSettings>(`/api/admin/sso/domains/${encodeURIComponent(domain)}`, { method: 'DELETE' }),
  getBaseRecords: (tableId: string) => request<{ table: any; records: any[] }>(`/api/base/tables/${tableId}/records`),
  queryBaseRecords: (
    tableId: string,
    params: {
      limit: number;
      offset?: number;
      q?: string;
      filters?: { field_id: string; op: string; value: string }[];
      filterMode?: 'and' | 'or';
      sortField?: string;
      sortDir?: 'asc' | 'desc';
      lang?: string;
    },
  ) => {
    const qs = new URLSearchParams({ limit: String(params.limit), offset: String(params.offset || 0) });
    if (params.q) qs.set('q', params.q);
    if (params.filters?.length) qs.set('filters', JSON.stringify(params.filters));
    if (params.filterMode) qs.set('filter_mode', params.filterMode);
    if (params.sortField) {
      qs.set('sort_field', params.sortField);
      qs.set('sort_dir', params.sortDir || 'asc');
    }
    if (params.lang) qs.set('lang', params.lang);
    return request<{ table: any; records: any[]; total: number; offset: number; limit: number; has_more: boolean }>(
      `/api/base/tables/${tableId}/records?${qs.toString()}`,
    );
  },
  createBaseRecord: (tableId: string, values: Record<string, any>) =>
    request<any>(`/api/base/tables/${tableId}/records`, { method: 'POST', body: JSON.stringify({ values }) }),
  duplicateBaseRecord: (tableId: string, recordId: string) =>
    request<any>(`/api/base/tables/${tableId}/records/${recordId}/duplicate`, { method: 'POST' }),
  importBaseCsv: (tableId: string, csvText: string) =>
    request<any>(`/api/base/tables/${tableId}/import-csv`, { method: 'POST', body: JSON.stringify({ csvText }) }),
  patchBaseRecord: (recordId: string, values: Record<string, any>, expectedVersion?: number) =>
    request<any>(`/api/base/records/${recordId}`, {
      method: 'PATCH',
      body: JSON.stringify(expectedVersion !== undefined ? { values, expected_version: expectedVersion } : { values }),
    }),
  deleteBaseRecord: (recordId: string, permanent = false) =>
    request<any>(`/api/base/records/${recordId}${permanent ? '?permanent=1' : ''}`, { method: 'DELETE' }),
  getBaseRecordHistory: (recordId: string) =>
    request<{ history: any[] }>(`/api/base/records/${recordId}/history`),
  getBaseTrash: (tableId: string) =>
    request<{ table: any; records: any[] }>(`/api/base/tables/${tableId}/trash`),
  restoreBaseRecord: (recordId: string) =>
    request<any>(`/api/base/records/${recordId}/restore`, { method: 'POST' }),
  emptyBaseTrash: (tableId: string) =>
    request<{ ok: boolean; deleted_count: number }>(`/api/base/tables/${tableId}/trash`, { method: 'DELETE' }),
  getBasePublicForms: (tableId: string) =>
    request<{ forms: any[] }>(`/api/base/tables/${tableId}/public-forms`),
  createBasePublicForm: (tableId: string, body: { title?: string; description?: string; view_id?: string | null; field_ids?: string[] }) =>
    request<any>(`/api/base/tables/${tableId}/public-forms`, { method: 'POST', body: JSON.stringify(body) }),
  patchBasePublicForm: (token: string, body: { enabled?: boolean; title?: string; description?: string; field_ids?: string[] }) =>
    request<any>(`/api/base/public-forms/${token}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteBasePublicForm: (token: string) =>
    request<{ ok: boolean }>(`/api/base/public-forms/${token}`, { method: 'DELETE' }),
  getPublicBaseForm: async (token: string) => {
    const res = await fetch(apiUrl(`/api/public/base-forms/${encodeURIComponent(token)}`));
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || i18n.t('common:api.loadForm'));
    return data as { token: string; title: string; description: string; table_name: string; fields: any[] };
  },
  submitPublicBaseForm: async (token: string, values: Record<string, any>, hp = '') => {
    const res = await fetch(apiUrl(`/api/public/base-forms/${encodeURIComponent(token)}/submit`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ values, _hp: hp }),
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || i18n.t('common:api.submitForm'));
    return data as { ok: boolean; id: string; auto_number: number };
  },
  getBaseViews: (tableId: string) => request<any[]>(`/api/base/tables/${tableId}/views`),
  createBaseView: (tableId: string, body: { name: string; view_type: string; config?: any }) =>
    request<any>(`/api/base/tables/${tableId}/views`, { method: 'POST', body: JSON.stringify(body) }),
  patchBaseView: (viewId: string, body: any) =>
    request<any>(`/api/base/views/${viewId}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteBaseView: (viewId: string) => request<any>(`/api/base/views/${viewId}`, { method: 'DELETE' }),
  getBaseAutomations: (tableId: string) => request<any[]>(`/api/base/tables/${tableId}/automations`),
  createBaseAutomation: (tableId: string, body: any) =>
    request<any>(`/api/base/tables/${tableId}/automations`, { method: 'POST', body: JSON.stringify(body) }),
  patchBaseAutomation: (autoId: string, body: any) =>
    request<any>(`/api/base/automations/${autoId}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteBaseAutomation: (autoId: string) => request<any>(`/api/base/automations/${autoId}`, { method: 'DELETE' }),
  downloadBaseCsv: async (tableId: string) => {
    const token = getAuthToken();
    const res = await fetch(apiUrl(`/api/base/tables/${tableId}/export/csv`), { headers: token ? { Authorization: `Bearer ${token}` } : {} });
    if (!res.ok) throw new Error(i18n.t('common:api.exportBase'));
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `ekoflow-${tableId}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  },

  // Lark Calendar
  getCalendar: (arg: string | { from: string; to: string; user_ids?: string[]; room_id?: string }) => {
    if (typeof arg === 'string') {
      return request<{ month: string; from?: string; to?: string; events: any[]; taskDeadlines: any[]; leaveDays: any[] }>(
        `/api/calendar?month=${encodeURIComponent(arg)}`,
      );
    }
    const qs = new URLSearchParams({ from: arg.from, to: arg.to });
    if (arg.user_ids && arg.user_ids.length > 0) qs.set('user_ids', arg.user_ids.join(','));
    if (arg.room_id) qs.set('room_id', arg.room_id);
    return request<{ month: string; from: string; to: string; events: any[]; taskDeadlines: any[]; leaveDays: any[] }>(
      `/api/calendar?${qs.toString()}`,
    );
  },
  createCalendarEvent: (body: any) => request<any>('/api/calendar', { method: 'POST', body: JSON.stringify(body) }),
  patchCalendarEvent: (id: string, body: any) => request<any>(`/api/calendar/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteCalendarEvent: (id: string, opts?: { scope?: 'single' | 'following' | 'all'; occurrence_start?: string }) => {
    const qs = new URLSearchParams();
    if (opts?.scope) qs.set('scope', opts.scope);
    if (opts?.occurrence_start) qs.set('occurrence_start', opts.occurrence_start);
    const qStr = qs.toString();
    return request<any>(`/api/calendar/${id}${qStr ? `?${qStr}` : ''}`, { method: 'DELETE' });
  },
  getCalendarExportIcsUrl: () => withAuthUrl('/api/calendar/export.ics'),
  getCalendarRooms: () => request<any[]>('/api/calendar/rooms'),
  createCalendarRoom: (body: { name: string; location?: string; capacity?: number; equipment?: string[] }) =>
    request<any>('/api/calendar/rooms', { method: 'POST', body: JSON.stringify(body) }),
  getCalendarRoomSchedule: (roomId: string, from: string, to: string) =>
    request<{ room: any; from: string; to: string; bookings: any[] }>(
      `/api/calendar/rooms/${roomId}/schedule?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}`,
    ),
  importCalendarIcs: (ics_text: string) =>
    request<{ imported: number; events: any[] }>('/api/calendar/import.ics', { method: 'POST', body: JSON.stringify({ ics_text }) }),
  getCalendarSubscribeToken: () => request<{ token: string; subscribe_path: string; rotated_at: string }>('/api/calendar/subscribe-token'),
  rotateCalendarSubscribeToken: () =>
    request<{ token: string; subscribe_path: string; rotated_at: string }>('/api/calendar/subscribe-token/rotate', {
      method: 'POST',
      body: '{}',
    }),

  // Chat Scheduled Send & Live Translate
  getScheduledMessages: (channelId: string) => request<any[]>(`/api/channels/${channelId}/scheduled`),
  createScheduledMessage: (channelId: string, content: string, send_at: string) =>
    request<any>(`/api/channels/${channelId}/scheduled`, { method: 'POST', body: JSON.stringify({ content, send_at }) }),
  updateScheduledMessage: (id: string, body: { content?: string; send_at?: string }) =>
    request<any>(`/api/scheduled/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  sendScheduledNow: (id: string) => request<any>(`/api/scheduled/${id}/send-now`, { method: 'POST' }),
  cancelScheduledMessage: (id: string) => request<any>(`/api/scheduled/${id}`, { method: 'DELETE' }),
  translateText: (text: string, target_lang: 'en' | 'vi' | 'zh') =>
    request<{ translated: string; source: string; target_lang: string; approximate?: boolean; ai_error?: string }>('/api/translate', {
      method: 'POST',
      body: JSON.stringify({ text, target_lang }),
    }),

  search: (q: string) => request<any>(`/api/search?q=${encodeURIComponent(q)}`),
  unifiedSearch: (q: string, type = 'all') =>
    request<{ q: string; results: any[]; message_scan_capped?: boolean }>(`/api/search/unified?q=${encodeURIComponent(q)}&type=${encodeURIComponent(type)}`),

  // Enterprise Workflows, Multi-Tier Approvals, Leave & Shifts
  getWorkflowAutomationResources: () =>
    request<{
      channels: { id: string; name: string; slug: string; type: string }[];
      base_tables: { id: string; name: string; icon: string; fields: { id: string; name: string; type: string }[] }[];
      departments: { id: string; name: string }[];
    }>('/api/workflows/automation-resources'),
  getWorkflowTemplates: (all = false) => request<any[]>(`/api/workflows/templates${all ? '?all=1' : ''}`),
  createWorkflowTemplate: (body: any) => request<any>('/api/workflows/templates', { method: 'POST', body: JSON.stringify(body) }),
  requestApprovalFlow: (body: any) => request<any>('/api/approvals/request', { method: 'POST', body: JSON.stringify(body) }),
  getApprovalFlow: (id: string) => request<any>(`/api/approvals/${id}/flow`),
  decideApprovalStep: (
    id: string,
    body: { decision: 'approved' | 'rejected' | 'returned'; comment?: string; admin_override?: boolean },
  ) => request<any>(`/api/approvals/${id}/step-decide`, { method: 'POST', body: JSON.stringify(body) }),
  resubmitApproval: (id: string, body: any = {}) =>
    request<any>(`/api/approvals/${id}/resubmit`, { method: 'POST', body: JSON.stringify(body) }),
  withdrawApproval: (id: string) =>
    request<any>(`/api/approvals/${id}/withdraw`, { method: 'POST', body: '{}' }),
  requestCancelApproval: (id: string, body: { reason: string }) =>
    request<any>(`/api/approvals/${id}/request-cancel`, { method: 'POST', body: JSON.stringify(body) }),
  addSignApproval: (id: string, body: { user_id: string; position: 'before' | 'after'; reason: string; step_name?: string }) =>
    request<any>(`/api/approvals/${id}/add-sign`, { method: 'POST', body: JSON.stringify(body) }),
  transferApprovalStep: (id: string, body: { to_user_id: string; comment?: string }) =>
    request<any>(`/api/approvals/${id}/transfer`, { method: 'POST', body: JSON.stringify(body) }),
  getApprovalComments: (id: string) => request<any[]>(`/api/approvals/${id}/comments`),
  getDoneTaskHistory: (before: string, limit = 200) =>
    request<{ items: any[]; next_cursor: string | null }>(
      `/api/tasks/done-history?limit=${limit}&before=${encodeURIComponent(before)}`,
    ),
  getApprovalHistory: (before: string | null, limit = 100) =>
    request<{ items: any[]; has_more: boolean }>(
      `/api/approvals/history?limit=${limit}${before ? `&before=${encodeURIComponent(before)}` : ''}`,
    ),
  addApprovalComment: (id: string, content: string) =>
    request<any>(`/api/approvals/${id}/comments`, { method: 'POST', body: JSON.stringify({ content }) }),
  getLeaveBalances: (all = false) => request<any[]>(`/api/attendance/leave-balances${all ? '?all=1' : ''}`),
  getLeaveTypes: (all = false) => request<any[]>(`/api/attendance/leave-types${all ? '?all=1' : ''}`),
  createLeaveType: (body: any) => request<any>('/api/attendance/leave-types', { method: 'POST', body: JSON.stringify(body) }),
  updateLeaveType: (id: string, body: any) =>
    request<any>(`/api/attendance/leave-types/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) }),
  accrueLeaveBalances: (body: { mode: 'monthly' | 'carryover'; year?: number; amount?: number }) =>
    request<any>('/api/attendance/leave-balances/accrue', { method: 'POST', body: JSON.stringify(body) }),
  getOffsiteReport: (month: string) =>
    request<{ month: string; items: any[] }>(`/api/attendance/offsite-report?month=${encodeURIComponent(month)}`),
  getWorkShifts: () => request<{ shifts: any[]; my_shift_id: string | null }>('/api/attendance/shifts'),
  createWorkShift: (body: any) => request<any>('/api/attendance/shifts', { method: 'POST', body: JSON.stringify(body) }),
  updateWorkShift: (id: string, body: any) =>
    request<any>(`/api/attendance/shifts/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteWorkShift: (id: string) =>
    request<any>(`/api/attendance/shifts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  assignWorkShift: (user_id: string, shift_id: string) =>
    request<any>('/api/attendance/shifts/assign', { method: 'POST', body: JSON.stringify({ user_id, shift_id }) }),
  previewAttendanceCorrection: (body: {
    work_date: string;
    requested_check_in?: string;
    requested_check_out?: string;
    correction_type?: 'forgot_checkout' | 'forgot_checkin' | 'both';
  }) => request<any>('/api/attendance/corrections/preview', { method: 'POST', body: JSON.stringify(body) }),
  submitAttendanceCorrection: (body: {
    work_date: string;
    requested_check_in?: string;
    requested_check_out?: string;
    correction_type?: 'forgot_checkout' | 'forgot_checkin' | 'both';
    reason: string;
  }) => request<any>('/api/attendance/corrections', { method: 'POST', body: JSON.stringify(body) }),

  // Sprints, Task Dependencies, Workload & OKRs
  getSprints: (projectId?: string) =>
    request<any[]>(`/api/sprints${projectId ? `?project_id=${encodeURIComponent(projectId)}` : ''}`),
  createSprint: (body: any) => request<any>('/api/sprints', { method: 'POST', body: JSON.stringify(body) }),
  completeSprint: (id: string, rollover_to: string | null = null) =>
    request<any>(`/api/sprints/${id}/complete`, { method: 'POST', body: JSON.stringify({ rollover_to }) }),
  assignTaskSprint: (taskId: string, body: { sprint_id: string | null; story_points?: number }) =>
    request<any>(`/api/tasks/${taskId}/sprint`, { method: 'POST', body: JSON.stringify(body) }),
  getAllTaskDependencies: () => request<any[]>('/api/tasks/dependencies/all'),
  getTaskDependencies: (taskId: string) => request<any>(`/api/tasks/${taskId}/dependencies`),
  addTaskDependency: (taskId: string, depends_on_task_id: string) =>
    request<any>(`/api/tasks/${taskId}/dependencies`, { method: 'POST', body: JSON.stringify({ depends_on_task_id }) }),
  removeTaskDependency: (taskId: string, depTaskId: string) =>
    request<any>(`/api/tasks/${taskId}/dependencies/${depTaskId}`, { method: 'DELETE' }),
  getTeamWorkload: (start?: string, end?: string) =>
    request<any>(`/api/work/workload${start && end ? `?start=${start}&end=${end}` : ''}`),
  getOkrs: (quarter?: string) =>
    request<any[]>(`/api/okrs${quarter && quarter !== 'all' ? `?quarter=${encodeURIComponent(quarter)}` : ''}`),
  getOkrCycles: () => request<{ current: string; cycles: string[] }>('/api/okrs/cycles'),
  runOkrReminders: (days_threshold = 7) =>
    request<{ reminded_count: number; okr_ids: string[] }>('/api/okrs/reminders/run-now', {
      method: 'POST',
      body: JSON.stringify({ days_threshold }),
    }),
  createOkr: (body: any) => request<any>('/api/okrs', { method: 'POST', body: JSON.stringify(body) }),
  patchOkrDetails: (id: string, body: any) =>
    request<any>(`/api/okrs/${id}/details`, { method: 'PATCH', body: JSON.stringify(body) }),
  linkOkrTask: (id: string, task_id: string, unlink = false, kr_id?: string | null) =>
    request<any>(`/api/okrs/${id}/link-task`, { method: 'POST', body: JSON.stringify({ task_id, unlink, kr_id: kr_id || null }) }),
  deleteOkr: (id: string) => request<any>(`/api/okrs/${id}`, { method: 'DELETE' }),
  getExecutiveSummary: () => request<any>('/api/work/executive-summary'),

  // Chat Topics, Calendar RSVP/Minutes & Mail Templates
  getChannelTopics: (channelId: string) => request<any[]>(`/api/channels/${channelId}/topics`),
  createChannelTopic: (channelId: string, body: any) =>
    request<any>(`/api/channels/${channelId}/topics`, { method: 'POST', body: JSON.stringify(body) }),
  getMessageContext: (msgId: string) => request<any>(`/api/messages/${msgId}/context`),
  getCalendarAvailability: (date: string, users: string[], duration = 60) =>
    request<any>(`/api/calendar/availability?date=${encodeURIComponent(date)}&users=${encodeURIComponent(users.join(','))}&duration=${duration}`),
  getCalendarRsvps: (eventId: string) => request<any[]>(`/api/calendar/${eventId}/rsvps`),
  submitCalendarRsvp: (eventId: string, status: 'accepted' | 'declined' | 'tentative', note = '') =>
    request<any>(`/api/calendar/${eventId}/rsvp`, { method: 'POST', body: JSON.stringify({ status, note }) }),
  createMeetingMinutesDoc: (eventId: string) =>
    request<any>(`/api/calendar/${eventId}/meeting-minutes`, { method: 'POST' }),
  getMailTemplates: () => request<any[]>('/api/mail/templates'),
  createMailTemplate: (body: any) => request<any>('/api/mail/templates', { method: 'POST', body: JSON.stringify(body) }),

  // Doc ACL, Comments & Cross-Module Links
  getDocPermissions: (docId: string) => request<any>(`/api/docs/${docId}/permissions`),
  getSheetPermissions: (sheetId: string) => request<any>(`/api/sheets/${sheetId}/permissions`),
  updateSheetPermissions: (sheetId: string, body: { visibility?: string; org_access?: string; entries?: { subject_type: string; subject_id: string; access_level: string }[] }) =>
    request<any>(`/api/sheets/${sheetId}/permissions`, { method: 'PUT', body: JSON.stringify(body) }),
  updateDocPermissions: (docId: string, body: any) =>
    request<any>(`/api/docs/${docId}/permissions`, { method: 'PUT', body: JSON.stringify(body) }),
  getDocComments: (docId: string) => request<any[]>(`/api/docs/${docId}/comments`),
  addDocComment: (
    docId: string,
    body: {
      content: string;
      block_id?: string | null;
      anchor_text?: string | null;
      anchor_start?: number | null;
      anchor_end?: number | null;
      parent_comment_id?: string | null;
      mentions?: string[];
    },
  ) => request<any>(`/api/docs/${docId}/comments`, { method: 'POST', body: JSON.stringify(body) }),
  resolveDocComment: (docId: string, commentId: string, resolved: boolean) =>
    request<any>(`/api/docs/${docId}/comments/${commentId}`, { method: 'PATCH', body: JSON.stringify({ resolved }) }),
  getEntityBacklinks: (type: string, id: string) =>
    request<{ links: any[]; backlinks: any[] }>(`/api/links/backlinks?type=${encodeURIComponent(type)}&id=${encodeURIComponent(id)}`),
  createEntityLink: (body: any) => request<any>('/api/links', { method: 'POST', body: JSON.stringify(body) }),
  deleteEntityLink: (id: string) => request<{ ok: boolean }>(`/api/links/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  searchLinkTargets: (q = '', excludeType = '', excludeId = '') =>
    request<{ targets: { type: string; id: string; title: string; tab: string; subtitle: string }[] }>(
      `/api/links/search-targets?q=${encodeURIComponent(q)}&exclude_type=${encodeURIComponent(excludeType)}&exclude_id=${encodeURIComponent(excludeId)}`,
    ),
  getKnowledgeGraph: () =>
    request<{ nodes: { key: string; type: string; id: string; title: string; tab: string; status?: string | null }[]; edges: { id: string; source: string; target: string; label: string }[] }>(
      '/api/links/graph',
    ),

  // EkoFlow Pulse Command Center & 5-in-1 Launcher
  getPulseCommandCenter: () => request<any>('/api/pulse/command-center'),
  launchProjectBundle: (body: { name: string; description?: string; member_ids?: string[] }) =>
    request<any>('/api/pulse/launch-project-bundle', { method: 'POST', body: JSON.stringify(body) }),
  nudgePulseBottlenecks: () => request<{ ok: boolean; nudged_count: number; targets: any[] }>('/api/pulse/nudge-bottlenecks', { method: 'POST' }),
  extractHuddleActions: (huddleId: string, body: { items?: any[]; post_to_channel?: boolean } = {}) =>
    request<{ created_tasks: any[]; minutes_doc_id: string; links_created: number }>(
      `/api/huddles/${encodeURIComponent(huddleId)}/extract-actions`,
      { method: 'POST', body: JSON.stringify(body) },
    ),

  // Enterprise Webhooks, Custom Roles, Activity Feed & Org Policies
  getOrgPolicies: () => request<{ org_id: string; org_name: string; policies: Record<string, boolean> }>('/api/org/policies'),
  getActivityFeed: (limit = 30) => request<any[]>(`/api/activity-feed?limit=${limit}`),
  getLinkPreview: (url: string) =>
    request<{ ok: boolean; url?: string; title?: string; description?: string; site_name?: string; image?: string; error?: string }>(
      `/api/link-preview?url=${encodeURIComponent(url)}`,
    ),
  getAdminWebhooks: () => request<{ webhooks: any[]; available_events: string[] }>('/api/admin/webhooks'),
  createAdminWebhook: (body: any) => request<any>('/api/admin/webhooks', { method: 'POST', body: JSON.stringify(body) }),
  patchAdminWebhook: (id: string, body: any) =>
    request<any>(`/api/admin/webhooks/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteAdminWebhook: (id: string) => request<any>(`/api/admin/webhooks/${id}`, { method: 'DELETE' }),
  testAdminWebhook: (id: string) => request<any>(`/api/admin/webhooks/${id}/test`, { method: 'POST' }),
  getAdminWebhookDeliveries: (id: string) => request<any[]>(`/api/admin/webhooks/${id}/deliveries`),
  createAdminRole: (body: any) => request<any>('/api/admin/roles', { method: 'POST', body: JSON.stringify(body) }),
  deleteAdminRole: (roleKey: string) => request<any>(`/api/admin/roles/${roleKey}`, { method: 'DELETE' }),
  getBaseAnalytics: (tableId: string, groupBy?: string, metric?: string) =>
    request<any>(`/api/base/tables/${tableId}/analytics?group_by=${encodeURIComponent(groupBy || '')}&metric=${encodeURIComponent(metric || '')}`),
  getBaseAutomationLogs: (tableId: string) => request<any[]>(`/api/base/tables/${tableId}/automation-logs`),
  runBaseAutomationsNow: (tableId: string, body: any = {}) =>
    request<any>(`/api/base/tables/${tableId}/automations/run`, { method: 'POST', body: JSON.stringify(body) }),

  // M2 Attendance Groups, Roster & Approval Builder/Delegations
  getAttendanceGroups: () => request<any[]>('/api/attendance/groups'),
  getMyAttendanceGroup: () => request<any>('/api/attendance/groups/my'),
  createAttendanceGroup: (body: any) =>
    request<any>('/api/attendance/groups', { method: 'POST', body: JSON.stringify(body) }),
  updateAttendanceGroup: (id: string, body: any) =>
    request<any>(`/api/attendance/groups/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteAttendanceGroup: (id: string) =>
    request<any>(`/api/attendance/groups/${id}`, { method: 'DELETE' }),
  previewAttendanceGroupMembers: (body: any) =>
    request<{ required_users: any[]; optional_users: any[]; conflicts: any[] }>('/api/attendance/groups/preview-members', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  getAttendanceHolidays: (year = 2026) =>
    request<{ year: number; country: string; holidays: any[] }>(`/api/attendance/holidays?year=${year}&country=VN`),
  batchImportAttendanceWifi: (groupId: string, lines: string | string[]) =>
    request<any>(`/api/attendance/groups/${groupId}/wifi/batch-import`, {
      method: 'POST',
      body: JSON.stringify({ lines }),
    }),
  getAttendanceRoster: (groupId: string, month: string) =>
    request<{ group_id: string; month: string; entries: any[] }>(`/api/attendance/groups/${groupId}/roster?month=${encodeURIComponent(month)}`),
  saveAttendanceRoster: (groupId: string, entries: any[]) =>
    request<any>(`/api/attendance/groups/${groupId}/roster`, {
      method: 'PUT',
      body: JSON.stringify({ entries }),
    }),
  updateWorkflowTemplate: (id: string, body: any) =>
    request<any>(`/api/workflows/templates/${id}`, { method: 'PUT', body: JSON.stringify(body) }),
  deleteWorkflowTemplate: (id: string) =>
    request<any>(`/api/workflows/templates/${id}`, { method: 'DELETE' }),
  getApprovalDelegations: (all = false) =>
    request<any[]>(`/api/approvals/delegations${all ? '?all=1' : ''}`),
  createApprovalDelegation: (body: { delegate_to_id: string; start_date: string; end_date: string; note?: string }) =>
    request<any>('/api/approvals/delegations', { method: 'POST', body: JSON.stringify(body) }),
  deleteApprovalDelegation: (id: string) =>
    request<any>(`/api/approvals/delegations/${id}`, { method: 'DELETE' }),

  // Phase 0: EkoVault KMS & Encrypted Backups
  getAdminVaultStatus: () => request<any>('/api/admin/vault/status'),
  adminVaultEncryptExisting: () =>
    request<any>('/api/admin/vault/encrypt-existing', { method: 'POST' }),
  adminVaultRotateKey: () =>
    request<any>('/api/admin/vault/rotate-key', { method: 'POST' }),
  adminVaultVerifyAudit: () => request<any>('/api/admin/vault/audit-verify'),
  adminVaultCreateBackup: () =>
    request<any>('/api/admin/vault/backup', { method: 'POST' }),
  adminVaultListBackups: () =>
    request<{ backups: any[] }>('/api/admin/vault/backups'),
  adminVaultVerifyBackup: (id: string) =>
    request<any>(`/api/admin/vault/backups/${encodeURIComponent(id)}/verify`, { method: 'POST' }),
  adminVaultInspectBackup: (id: string) =>
    request<any>(`/api/admin/vault/backups/${encodeURIComponent(id)}/inspect`, { method: 'POST' }),
  adminVaultDeleteBackup: (id: string) =>
    request<any>(`/api/admin/vault/backups/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  adminVaultPruneBackups: (keep = 5) =>
    request<{ ok: boolean; keep: number; deleted_count: number; remaining_count: number }>(
      '/api/admin/vault/backups/prune',
      { method: 'POST', body: JSON.stringify({ keep }) },
    ),
  // One-time link (valid one minute) so the session token never goes into a URL.
  adminVaultBackupDownloadTicket: (id: string) =>
    request<{ ticket: string; url: string; expires_in: number }>(
      `/api/admin/vault/backups/${encodeURIComponent(id)}/download-ticket`,
      { method: 'POST' },
    ),

  // Phase 2: EkoMail 2-Way Gateway (Admin + Outbox)
  getAdminMailAccounts: () => request<{ accounts: any[] }>('/api/admin/mail/accounts'),
  getAdminMailOAuthApps: () => request<{ apps: Record<string, any> }>('/api/admin/mail/oauth-apps'),
  saveAdminMailOAuthApp: (provider: 'google' | 'microsoft', body: any) =>
    request<{ app: any; apps: Record<string, any> }>(`/api/admin/mail/oauth-apps/${provider}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  createAdminMailAccount: (body: any) =>
    request<any>('/api/admin/mail/accounts', { method: 'POST', body: JSON.stringify(body) }),
  updateAdminMailAccount: (id: string, body: any) =>
    request<any>(`/api/admin/mail/accounts/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteAdminMailAccount: (id: string) =>
    request<any>(`/api/admin/mail/accounts/${id}`, { method: 'DELETE' }),
  testAdminMailSmtp: (id: string) =>
    request<any>(`/api/admin/mail/accounts/${id}/test-smtp`, { method: 'POST' }),
  syncAdminMailImap: (id: string) =>
    request<any>(`/api/admin/mail/accounts/${id}/sync-imap`, { method: 'POST' }),
  getMailOutbox: () => request<{ outbox: any[] }>('/api/mail/outbox'),
  retryMailOutbox: (id: string) =>
    request<any>(`/api/mail/outbox/${id}/retry`, { method: 'POST' }),

  // R7: EkoTech Distributor Platform Operations Console
  platformOverview: () => request<PlatformOverviewPayload>('/api/platform/overview'),
  platformOrgMesh: (orgId: string) =>
    request<MeshTopology & { organization?: { id: string; name: string; org_code: string; plan: string } }>(
      `/api/platform/orgs/${encodeURIComponent(orgId)}/mesh`,
    ),
  platformSaveR2Config: (orgId: string, body: any) =>
    request<any>(`/api/platform/orgs/${encodeURIComponent(orgId)}/r2-config`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  platformEvictR2: (orgId: string, respectQuota = false) =>
    request<any>(`/api/platform/orgs/${encodeURIComponent(orgId)}/r2-evict`, {
      method: 'POST',
      body: JSON.stringify({ respect_quota: respectQuota }),
    }),
  platformHealMesh: (orgId: string) =>
    request<any>(`/api/platform/orgs/${encodeURIComponent(orgId)}/heal`, { method: 'POST' }),
  platformAuditProof: (orgId: string) =>
    request<any>(`/api/platform/orgs/${encodeURIComponent(orgId)}/audit-proof`, { method: 'POST' }),
  platformHydrateManifest: (orgId: string, manifestId: string) =>
    request<any>(
      `/api/platform/orgs/${encodeURIComponent(orgId)}/manifests/${encodeURIComponent(manifestId)}/hydrate`,
      { method: 'POST' },
    ),
  platformCloudGc: () => request<any>('/api/platform/cloud/gc', { method: 'POST' }),
  platformOrgDiagnostics: (orgId: string) =>
    request<OrgDiagnosticsPayload>(`/api/platform/orgs/${encodeURIComponent(orgId)}/diagnostics`),
  platformRebuildFts: (orgId: string) =>
    request<{ ok: boolean; fts_drift: boolean }>(`/api/platform/orgs/${encodeURIComponent(orgId)}/rebuild-fts`, {
      method: 'POST',
    }),
  platformSendAdminOtp: (orgId: string, body?: { email?: string; note?: string }) =>
    request<{ ok: boolean; user_email: string; expires_in_sec: number; delivery?: string }>(
      `/api/platform/orgs/${encodeURIComponent(orgId)}/send-admin-otp`,
      { method: 'POST', body: JSON.stringify(body || {}) },
    ),
  platformUpdateOrgLifecycle: (
    orgId: string,
    body: {
      status?: 'active' | 'suspended';
      plan?: string;
      max_users?: number;
      storage_quota_gb?: number;
      disabled_modules?: string[];
      support_notice?: string;
    },
  ) =>
    request<OrgDiagnosticsPayload>(`/api/platform/orgs/${encodeURIComponent(orgId)}/lifecycle`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  platformSupportTickets: () =>
    request<{ tickets: SupportTicketItem[] }>('/api/platform/support-tickets'),
  platformUpdateSupportTicket: (id: string, body: { status?: 'open' | 'in_progress' | 'resolved'; resolution_note?: string }) =>
    request<SupportTicketItem>(`/api/platform/support-tickets/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify(body),
    }),
  platformBackupNow: () =>
    request<{ ok: boolean; file_name: string; path: string; size_bytes: number; retained_count: number }>(
      '/api/platform/backup/now',
      { method: 'POST' },
    ),

  // Startup Support & Temporary Consent
  getSupportTickets: () =>
    request<{ tickets: SupportTicketItem[]; support_access_until?: string | null; support_notice?: string }>(
      '/api/support/tickets',
    ),
  createSupportTicket: (body: {
    category: string;
    title: string;
    description: string;
    grant_support_access?: boolean;
  }) =>
    request<{ ticket: SupportTicketItem; support_access_until?: string | null }>('/api/support/tickets', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  setSupportAccess: (grant: boolean, minutes = 120) =>
    request<{ ok: boolean; support_access_until?: string | null }>('/api/support/access', {
      method: 'POST',
      body: JSON.stringify({ grant, minutes }),
    }),

  // R7: Lark Desktop Power Features
  getChannelTabs: (channelId: string) =>
    request<{ tabs: ChannelTabItem[] }>(`/api/lark/channels/${encodeURIComponent(channelId)}/tabs`),
  createChannelTab: (
    channelId: string,
    body: { title: string; tab_type: 'doc' | 'sheet' | 'base' | 'link'; target_id?: string | null; url?: string },
  ) =>
    request<ChannelTabItem>(`/api/lark/channels/${encodeURIComponent(channelId)}/tabs`, {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  deleteChannelTab: (channelId: string, tabId: string) =>
    request<{ ok: boolean }>(`/api/lark/channels/${encodeURIComponent(channelId)}/tabs/${encodeURIComponent(tabId)}`, {
      method: 'DELETE',
    }),
  getFavorites: (params?: { type?: string; q?: string }) => {
    const sp = new URLSearchParams();
    if (params?.type && params.type !== 'all') sp.set('type', params.type);
    if (params?.q) sp.set('q', params.q);
    const qs = sp.toString();
    return request<{ favorites: FavoriteItem[] }>(`/api/lark/favorites${qs ? `?${qs}` : ''}`);
  },
  addFavorite: (body: {
    item_type: 'message' | 'email' | 'doc' | 'file';
    item_id: string;
    title: string;
    preview?: string;
    source_label?: string;
    target_tab?: string;
  }) => request<FavoriteItem>('/api/lark/favorites', { method: 'POST', body: JSON.stringify(body) }),
  deleteFavorite: (id: string) =>
    request<{ ok: boolean }>(`/api/lark/favorites/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getMailOoo: () => request<MailOooSettings>('/api/lark/mail/ooo'),
  updateMailOoo: (body: {
    enabled: boolean;
    start_date?: string;
    end_date?: string;
    subject?: string;
    message_html?: string;
  }) => request<MailOooSettings>('/api/lark/mail/ooo', { method: 'PUT', body: JSON.stringify(body) }),
  updatePresence: (body: {
    status_emoji?: string;
    status_text?: string;
    status_duration_minutes?: number;
    dnd_minutes?: number;
    clear_dnd?: boolean;
  }) => request<User>('/api/lark/presence', { method: 'PATCH', body: JSON.stringify(body) }),
  getSystemDiagnostics: () => request<SystemDiagnostics>('/api/lark/diagnostics'),

  // R8: Deep Lark Desktop Modules
  getMoments: (params?: { category?: string; q?: string }) => {
    const sp = new URLSearchParams();
    if (params?.category && params.category !== 'all') sp.set('category', params.category);
    if (params?.q) sp.set('q', params.q);
    const qs = sp.toString();
    return request<{ posts: MomentPost[] }>(`/api/lark-power/moments${qs ? `?${qs}` : ''}`);
  },
  createMoment: (body: { category: string; content: string; is_anonymous?: boolean; image_url?: string | null }) =>
    request<MomentPost>('/api/lark-power/moments', { method: 'POST', body: JSON.stringify(body) }),
  updateMoment: (id: string, body: { category?: string; content?: string; image_url?: string | null }) =>
    request<MomentPost>(`/api/lark-power/moments/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  reactMoment: (id: string, emoji: string) =>
    request<{ id: string; reactions: Record<string, string[]> }>(`/api/lark-power/moments/${id}/react`, {
      method: 'POST',
      body: JSON.stringify({ emoji }),
    }),
  pinMoment: (id: string) =>
    request<{ id: string; is_pinned: boolean }>(`/api/lark-power/moments/${id}/pin`, { method: 'POST' }),
  commentMoment: (id: string, body: { content: string; is_anonymous?: boolean }) =>
    request<MomentComment>(`/api/lark-power/moments/${id}/comments`, { method: 'POST', body: JSON.stringify(body) }),
  deleteMoment: (id: string) =>
    request<{ ok: boolean }>(`/api/lark-power/moments/${id}`, { method: 'DELETE' }),

  getLingoTerms: (q?: string) =>
    request<{ terms: LingoTerm[] }>(`/api/lark-power/lingo${q ? `?q=${encodeURIComponent(q)}` : ''}`),
  createLingoTerm: (body: { term: string; aliases?: string[] | string; category?: string; definition: string }) =>
    request<LingoTerm>('/api/lark-power/lingo', { method: 'POST', body: JSON.stringify(body) }),
  updateLingoTerm: (id: string, body: { term?: string; aliases?: string[] | string; category?: string; definition?: string }) =>
    request<LingoTerm>(`/api/lark-power/lingo/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteLingoTerm: (id: string) =>
    request<{ ok: boolean }>(`/api/lark-power/lingo/${id}`, { method: 'DELETE' }),

  dingMessage: (id: string) => request<any>(`/api/lark-power/messages/${id}/ding`, { method: 'POST' }),
  ackDingMessage: (id: string) =>
    request<{ id: string; ding_acks: string[]; ack_count: number }>(`/api/lark-power/messages/${id}/ding-ack`, {
      method: 'POST',
    }),
  updateChannelAnnouncement: (channelId: string, announcement_text: string) =>
    request<any>(`/api/lark-power/channels/${channelId}/announcement`, {
      method: 'PUT',
      body: JSON.stringify({ announcement_text }),
    }),
  getChatFolders: () => request<{ folders: ChatFolderItem[] }>('/api/lark-power/chat-folders'),
  createChatFolder: (body: { name: string; channel_ids: string[] }) =>
    request<ChatFolderItem>('/api/lark-power/chat-folders', { method: 'POST', body: JSON.stringify(body) }),
  deleteChatFolder: (id: string) =>
    request<{ ok: boolean }>(`/api/lark-power/chat-folders/${id}`, { method: 'DELETE' }),
  updateChatFolder: (
    id: string,
    body: { name?: string; channel_ids?: string[]; add_channel_id?: string; remove_channel_id?: string },
  ) => request<ChatFolderItem>(`/api/lark-power/chat-folders/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),

  getMailAttachments: (q?: string) =>
    request<{ attachments: MailAttachmentHubItem[] }>(
      `/api/lark-power/mail/attachments${q ? `?q=${encodeURIComponent(q)}` : ''}`,
    ),
  createApprovalChat: (approvalId: string) =>
    request<{ channel: any }>(`/api/lark-power/approvals/${approvalId}/create-chat`, { method: 'POST' }),
  getCalendarCheckins: (eventId: string) =>
    request<{ checkins: CalendarCheckinItem[] }>(`/api/lark-power/calendar/${eventId}/checkins`),
  checkinCalendarEvent: (eventId: string) =>
    request<{ ok: boolean; checked_in: boolean; checkins: CalendarCheckinItem[] }>(
      `/api/lark-power/calendar/${eventId}/checkin`,
      { method: 'POST' },
    ),
  createCalendarChat: (eventId: string) =>
    request<{ channel: any; created: boolean }>(`/api/lark-power/calendar/${eventId}/create-chat`, { method: 'POST' }),

  // R16: Startup 15-Seat Billing (Card + VietQR), Sponsored Chat Ads & Mark-All-Read
  getBillingSummary: () => request<import('./types').BillingSummaryPayload>('/api/billing/summary'),
  getBillingQuote: (seats: number, billing_cycle: 'monthly' | 'annual') =>
    request<import('./types').BillingQuotePayload>('/api/billing/quote', {
      method: 'POST',
      body: JSON.stringify({ seats, billing_cycle }),
    }),
  checkoutBillingQr: (body: { seats: number; billing_cycle: 'monthly' | 'annual' }) =>
    request<{ invoice: import('./types').BillingInvoiceItem; bank_info: any }>('/api/billing/checkout/qr', {
      method: 'POST',
      body: JSON.stringify(body),
    }),
  confirmBillingInvoice: (invoiceId: string) =>
    request<{ ok: boolean; invoice: import('./types').BillingInvoiceItem; max_users: number }>(
      `/api/billing/invoices/${encodeURIComponent(invoiceId)}/confirm`,
      { method: 'POST', body: JSON.stringify({}) },
    ),
  getChatAds: () =>
    request<{ ads: import('./types').ChatAdItem[]; ad_free: boolean; dismiss_days: number }>('/api/ads/chat-feed'),
  markAllChannelsRead: () =>
    request<{ ok: boolean; count: number; channels_cleared: number }>('/api/channels/mark-all-read', { method: 'POST' }),

  // Ops Console Billing & Ads Management
  platformBillingOverview: () => request<any>('/api/platform/billing/overview'),
  platformUpdateBillingSettings: (body: {
    bank_bin?: string;
    bank_name?: string;
    account_no?: string;
    account_name?: string;
    usd_vnd_rate?: number;
  }) => request<any>('/api/platform/billing/settings', { method: 'PATCH', body: JSON.stringify(body) }),
  platformApproveInvoice: (invoiceId: string) =>
    request<any>(`/api/platform/billing/invoices/${encodeURIComponent(invoiceId)}/approve`, { method: 'POST' }),
  platformSaveAd: (body: Partial<import('./types').ChatAdItem>, id?: string) =>
    id
      ? request<any>(`/api/platform/ads/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(body) })
      : request<any>('/api/platform/ads', { method: 'POST', body: JSON.stringify(body) }),
  platformDeleteAd: (id: string) =>
    request<{ ok: boolean }>(`/api/platform/ads/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  platformGetRtcConfig: () =>
    request<{ turn_url: string; turn_user: string; has_turn_pass: boolean; livekit_url: string; livekit_api_key?: string; has_livekit_api_secret?: boolean }>('/api/platform/rtc-config'),
  platformUpdateRtcConfig: (body: { turn_url: string; turn_user?: string; turn_pass?: string; livekit_url?: string; livekit_api_key?: string; livekit_api_secret?: string }) =>
    request<{ ok: boolean; turn_url: string; turn_user: string; has_turn_pass: boolean; livekit_url: string; livekit_api_key?: string; has_livekit_api_secret?: boolean }>(
      '/api/platform/rtc-config',
      { method: 'PUT', body: JSON.stringify(body) },
    ),
  platformGetMailOAuthApps: () => request<{ apps: Record<string, any> }>('/api/platform/mail/oauth-apps'),
  platformSaveMailOAuthApp: (provider: 'google' | 'microsoft', body: { client_id: string; client_secret?: string; tenant_id?: string; enabled?: boolean }) =>
    request<{ app: any; apps: Record<string, any> }>(`/api/platform/mail/oauth-apps/${provider}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  platformGetInfraReadiness: () => request<any>('/api/platform/infra-readiness'),
  platformRunBackupNow: () => request<any>('/api/platform/infra-backup-now', { method: 'POST' }),
};

// Pure JS SHA-256 fallback when crypto.subtle is unavailable (e.g., plain HTTP on LAN IP)
function sha256Fallback(bytes: Uint8Array): string {
  const K = new Uint32Array([
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
  ]);
  const H = new Uint32Array([
    0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
  ]);
  const bitLen = bytes.length * 8;
  const paddedLen = Math.ceil((bytes.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(bytes);
  padded[bytes.length] = 0x80;
  const view = new DataView(padded.buffer);
  view.setUint32(paddedLen - 4, bitLen >>> 0, false);
  view.setUint32(paddedLen - 8, Math.floor(bitLen / 0x100000000), false);

  const W = new Uint32Array(64);
  const rotr = (n: number, x: number) => (x >>> n) | (x << (32 - n));

  for (let off = 0; off < paddedLen; off += 64) {
    for (let i = 0; i < 16; i++) W[i] = view.getUint32(off + i * 4, false);
    for (let i = 16; i < 64; i++) {
      const s0 = rotr(7, W[i - 15]) ^ rotr(18, W[i - 15]) ^ (W[i - 15] >>> 3);
      const s1 = rotr(17, W[i - 2]) ^ rotr(19, W[i - 2]) ^ (W[i - 2] >>> 10);
      W[i] = (W[i - 16] + s0 + W[i - 7] + s1) >>> 0;
    }
    let [a, b, c, d, e, f, g, h] = H;
    for (let i = 0; i < 64; i++) {
      const S1 = rotr(6, e) ^ rotr(11, e) ^ rotr(25, e);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + K[i] + W[i]) >>> 0;
      const S0 = rotr(2, a) ^ rotr(13, a) ^ rotr(22, a);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;
      h = g; g = f; f = e; e = (d + temp1) >>> 0; d = c; c = b; b = a; a = (temp1 + temp2) >>> 0;
    }
    H[0] = (H[0] + a) >>> 0; H[1] = (H[1] + b) >>> 0; H[2] = (H[2] + c) >>> 0; H[3] = (H[3] + d) >>> 0;
    H[4] = (H[4] + e) >>> 0; H[5] = (H[5] + f) >>> 0; H[6] = (H[6] + g) >>> 0; H[7] = (H[7] + h) >>> 0;
  }
  return Array.from(H).map((x) => x.toString(16).padStart(8, '0')).join('');
}

export async function hashBufferSha256(buf: ArrayBuffer): Promise<string> {
  if (window.crypto?.subtle) {
    const digest = await window.crypto.subtle.digest('SHA-256', buf);
    return Array.from(new Uint8Array(digest))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('');
  }
  return sha256Fallback(new Uint8Array(buf));
}

export type CallHistoryStatus = 'ringing' | 'answered' | 'declined' | 'missed';

export interface CallHistoryPeer {
  id: string;
  name: string;
  avatar_initials?: string;
  avatar_color?: string;
  status?: CallHistoryStatus;
}

export interface CallUsage {
  plan: string;
  tier: 'free' | 'standard' | 'pro' | 'enterprise';
  max_participants: number;
  max_duration_minutes: number;
  monthly_minutes: number | null;
  used_minutes: number;
  remaining_minutes: number | null;
  period_start: string;
}

export interface CallHistoryItem {
  id: string;
  huddle_id: string;
  channel_id: string | null;
  title: string | null;
  direction: 'incoming' | 'outgoing';
  status: CallHistoryStatus;
  peer: CallHistoryPeer | null;
  peers?: CallHistoryPeer[];
  seen?: boolean;
  created_at: string;
  started_at: string;
  ended_at: string | null;
  duration_text: string;
  call_active: boolean;
}

export interface ChunkUploadProgress {
  phase: 'hashing' | 'uploading' | 'completing';
  percent: number;
  currentChunk: number;
  totalChunks: number;
  deduplicatedChunks: number;
  speedBps: number;
}

export async function uploadToCloudChunked(
  file: File,
  opts: { folder_id?: string; file_id?: string | null; change_note?: string },
  onProgress?: (p: ChunkUploadProgress) => void,
  signal?: AbortSignal,
): Promise<{ file: CloudFile; version: CloudFileVersion }> {
  const CHUNK_SIZE = 2 * 1024 * 1024;
  const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE));
  const chunks: { index: number; blob: Blob; hash: string }[] = [];

  for (let i = 0; i < totalChunks; i++) {
    if (signal?.aborted) throw new Error(i18n.t('common:api.uploadCancelled'));
    const start = i * CHUNK_SIZE;
    const end = Math.min(file.size, start + CHUNK_SIZE);
    const blob = file.slice(start, end);
    const arrBuf = await blob.arrayBuffer();
    const hash = await hashBufferSha256(arrBuf);
    chunks.push({ index: i, blob, hash });
    onProgress?.({
      phase: 'hashing',
      percent: Math.round(((i + 1) / totalChunks) * 20),
      currentChunk: i + 1,
      totalChunks,
      deduplicatedChunks: 0,
      speedBps: 0,
    });
  }

  const initRes = await request<any>('/api/cloud/uploads/init', {
    method: 'POST',
    body: JSON.stringify({
      file_id: opts.file_id || null,
      folder_id: opts.folder_id || 'fld-root',
      name: file.name,
      mime_type: file.type || 'application/octet-stream',
      size_bytes: file.size,
      chunk_size: CHUNK_SIZE,
      chunk_hashes: chunks.map((c) => c.hash),
      change_note: opts.change_note || i18n.t('common:api.uploadNote'),
    }),
  });

  const existingSet = new Set<string>(initRes.existingChunkHashes || []);
  const dedupCount = existingSet.size;
  const token = getAuthToken();
  const startTime = Date.now();
  let uploadedBytes = 0;

  for (const chunk of chunks) {
    if (signal?.aborted) throw new Error(i18n.t('common:api.uploadCancelled'));
    if (!existingSet.has(chunk.hash)) {
      const res = await fetch(apiUrl(`/api/cloud/uploads/${initRes.sessionId}/chunk/${chunk.index}`), {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/octet-stream',
          'X-Chunk-Hash': chunk.hash,
          ...(token ? { Authorization: `Bearer ${token}` } : {}),
        },
        body: chunk.blob,
        signal,
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: res.statusText }));
        throw new Error(formatApiErrorMessage(res.status, err, i18n.t('common:api.uploadFailed')));
      }
      uploadedBytes += chunk.blob.size;
    }

    const elapsed = Math.max(0.1, (Date.now() - startTime) / 1000);
    onProgress?.({
      phase: 'uploading',
      percent: 20 + Math.round(((chunk.index + 1) / totalChunks) * 72),
      currentChunk: chunk.index + 1,
      totalChunks,
      deduplicatedChunks: dedupCount,
      speedBps: uploadedBytes / elapsed,
    });
  }

  onProgress?.({
    phase: 'completing',
    percent: 96,
    currentChunk: totalChunks,
    totalChunks,
    deduplicatedChunks: dedupCount,
    speedBps: 0,
  });

  const completed = await request<any>(`/api/cloud/uploads/${initRes.sessionId}/complete`, {
    method: 'POST',
  });

  onProgress?.({
    phase: 'completing',
    percent: 100,
    currentChunk: totalChunks,
    totalChunks,
    deduplicatedChunks: dedupCount,
    speedBps: 0,
  });

  return completed;
}

export interface UploadProgress {
  loaded: number;
  total: number;
  percent: number;
  speedBps: number;
}

export function uploadFilesWithProgress(
  files: File[],
  opts: { channel_id?: string | null; compressed?: boolean; thumbnails?: Array<File | null> },
  onProgress?: (p: UploadProgress) => void,
): { promise: Promise<FileRecord[]>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const startTime = Date.now();
  const token = getAuthToken();

  const promise = new Promise<FileRecord[]>((resolve, reject) => {
    const fd = new FormData();
    if (opts.channel_id) fd.append('channel_id', opts.channel_id);
    fd.append('compressed', opts.compressed ? 'true' : 'false');
    for (const file of files) fd.append('files', file, file.name);
    // Small previews go after the originals; thumb_for says which picture each one belongs to.
    const thumbFor: Array<number | null> = files.map(() => null);
    (opts.thumbnails || []).forEach((thumb, i) => {
      if (!thumb || i >= files.length) return;
      fd.append('files', thumb, thumb.name);
      thumbFor.push(i);
    });
    if (thumbFor.length > files.length) fd.append('thumb_for', JSON.stringify(thumbFor));

    xhr.upload.onprogress = (ev) => {
      if (!ev.lengthComputable || !onProgress) return;
      const elapsedSec = Math.max(0.1, (Date.now() - startTime) / 1000);
      onProgress({
        loaded: ev.loaded,
        total: ev.total,
        percent: Math.round((ev.loaded / ev.total) * 100),
        speedBps: ev.loaded / elapsedSec,
      });
    };

    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        try {
          resolve(JSON.parse(xhr.responseText).files || []);
        } catch {
          reject(new Error(i18n.t('common:api.uploadBadResponse')));
        }
      } else {
        let parsed: any = null;
        try {
          parsed = JSON.parse(xhr.responseText || '{}');
        } catch {}
        reject(new Error(formatApiErrorMessage(xhr.status, parsed, i18n.t('common:api.uploadStatus', { status: xhr.status }))));
      }
    };
    xhr.onerror = () => reject(new Error(i18n.t('common:api.uploadNetwork')));
    xhr.onabort = () => reject(new Error(i18n.t('common:api.uploadAborted')));
    xhr.open('POST', apiUrl('/api/upload'));
    if (token) xhr.setRequestHeader('Authorization', `Bearer ${token}`);
    xhr.send(fd);
  });

  return { promise, abort: () => xhr.abort() };
}

const THUMB_SOURCE_TYPES = /^image\/(png|jpe?g|webp|avif|bmp)$/i;

/**
 * Makes a small webp preview (longest side 480 px) of a picture, so the chat list loads
 * about 30 KB per picture instead of the whole photo. Returns null for small pictures,
 * GIFs, SVGs and anything the browser cannot draw.
 */
export async function makeImageThumbnail(file: File, maxDim = 480): Promise<File | null> {
  if (!THUMB_SOURCE_TYPES.test(file.type) || file.size < 80 * 1024) return null;
  return new Promise((resolve) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const ratio = Math.min(1, maxDim / Math.max(img.width || 1, img.height || 1));
      const width = Math.max(1, Math.round(img.width * ratio));
      const height = Math.max(1, Math.round(img.height * ratio));
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return resolve(null);
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        (blob) => {
          if (!blob || blob.type !== 'image/webp' || blob.size >= file.size || blob.size > 290 * 1024) return resolve(null);
          resolve(new File([blob], file.name.replace(/\.[^.]+$/, '') + '.thumb.webp', { type: 'image/webp' }));
        },
        'image/webp',
        0.72,
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(null);
    };
    img.src = objectUrl;
  });
}

const POSTER_SOURCE_TYPES = /^video\/(mp4|webm|quicktime|ogg|x-matroska|3gpp)$/i;

/**
 * Takes a still frame from a video (about one second in) as a small webp, so the chat can
 * show what the video is without downloading it. Returns null when the browser can't play it.
 */
export async function makeVideoPoster(file: File, maxDim = 480): Promise<File | null> {
  if (!POSTER_SOURCE_TYPES.test(file.type)) return null;
  return new Promise((resolve) => {
    const video = document.createElement('video');
    const objectUrl = URL.createObjectURL(file);
    let done = false;
    const finish = (result: File | null) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      video.removeAttribute('src');
      video.load();
      URL.revokeObjectURL(objectUrl);
      resolve(result);
    };
    const timer = setTimeout(() => finish(null), 8000);
    video.muted = true;
    video.playsInline = true;
    video.preload = 'auto';
    video.onloadedmetadata = () => {
      const duration = Number.isFinite(video.duration) ? video.duration : 0;
      video.currentTime = Math.min(1, duration / 4 || 0);
    };
    video.onseeked = () => {
      const w = video.videoWidth;
      const h = video.videoHeight;
      if (!w || !h) return finish(null);
      const ratio = Math.min(1, maxDim / Math.max(w, h));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(w * ratio));
      canvas.height = Math.max(1, Math.round(h * ratio));
      const ctx = canvas.getContext('2d');
      if (!ctx) return finish(null);
      ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
      canvas.toBlob(
        (blob) => {
          if (!blob || blob.type !== 'image/webp' || blob.size > 290 * 1024) return finish(null);
          finish(new File([blob], file.name.replace(/\.[^.]+$/, '') + '.poster.webp', { type: 'image/webp' }));
        },
        'image/webp',
        0.72,
      );
    };
    video.onerror = () => finish(null);
    video.src = objectUrl;
  });
}

/** Small preview to send with a file: a picture's thumbnail or a video's still frame. */
export function makeUploadPreview(file: File): Promise<File | null> {
  if (POSTER_SOURCE_TYPES.test(file.type)) return makeVideoPoster(file);
  return makeImageThumbnail(file);
}

/** Preview URL for a chat picture: the small preview when there is one, else the picture. */
export function imagePreviewUrl(file: { url: string; thumb_url?: string | null }): string {
  const thumb = file.thumb_url;
  return typeof thumb === 'string' && thumb.startsWith('/uploads/') ? thumb : file.url;
}

export async function compressImageFile(file: File): Promise<File> {
  if (!file.type.startsWith('image/') || file.type === 'image/svg+xml' || file.type === 'image/gif') return file;
  return new Promise((resolve) => {
    const img = new Image();
    const objectUrl = URL.createObjectURL(file);
    img.onload = () => {
      URL.revokeObjectURL(objectUrl);
      const maxDim = 1600;
      let { width, height } = img;
      if (width > maxDim || height > maxDim) {
        const ratio = Math.min(maxDim / width, maxDim / height);
        width = Math.round(width * ratio);
        height = Math.round(height * ratio);
      }
      const canvas = document.createElement('canvas');
      canvas.width = width;
      canvas.height = height;
      const ctx = canvas.getContext('2d');
      if (!ctx) return resolve(file);
      ctx.drawImage(img, 0, 0, width, height);
      canvas.toBlob(
        (blob) => {
          if (!blob || blob.size >= file.size) return resolve(file);
          resolve(new File([blob], file.name.replace(/\.[^.]+$/, '.webp'), { type: 'image/webp' }));
        },
        'image/webp',
        0.82,
      );
    };
    img.onerror = () => {
      URL.revokeObjectURL(objectUrl);
      resolve(file);
    };
    img.src = objectUrl;
  });
}

export type OrgConfig = {
  ai: {
    provider: 'gemini';
    model: string;
    key: { configured: boolean; masked: string; updated_at: string | null; readable: boolean };
    dictionary_mode: boolean;
  };
  mail: {
    company_account: { configured: boolean; email?: string; status?: string; smtp_host?: string; has_error?: boolean; updated_at?: string };
    system_driver: 'resend' | 'smtp' | null;
  };
  storage: { plan: string | null; quota_bytes: number; used_bytes: number; can_change_plan: boolean };
};

export type DiagnosticStatus = 'ok' | 'warn' | 'error' | 'info';
export interface DiagnosticRow {
  key: string;
  status: DiagnosticStatus;
  value: any;
  detail: string | null;
}
export interface AdminDiagnosticsReport {
  generated_at: string;
  version: string;
  uptime_sec: number;
  node: string;
  summary: Record<DiagnosticStatus, number>;
  rows: DiagnosticRow[];
  google_setup: { javascript_origin: string; redirect_uri: string };
}

export function formatBytes(bytes: number): string {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

export function formatVnd(amount: number): string {
  return formatCurrencyVnd(amount, { symbol: 'VND' });
}

export function formatTimeShort(iso: string): string {
  return fmtTime(iso, { hour: '2-digit', minute: '2-digit' });
}

export function formatDateShort(iso: string): string {
  return fmtDate(iso, { day: '2-digit', month: '2-digit' });
}

/**
 * Convert a local datetime input string ("YYYY-MM-DDTHH:mm") interpreted in Asia/Ho_Chi_Minh (+07:00)
 * to a canonical UTC ISO string.
 */
export function vnLocalToUtcIso(localDateTime: string): string {
  const raw = String(localDateTime || '').trim();
  if (!raw) return '';
  if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(raw)) {
    const withSec = raw.length === 16 ? `${raw}:00` : raw;
    return new Date(`${withSec}+07:00`).toISOString();
  }
  const d = new Date(raw);
  return Number.isFinite(d.getTime()) ? d.toISOString() : '';
}

/** Compute tomorrow 09:00 in Asia/Ho_Chi_Minh and return its UTC ISO string. */
export function getTomorrowVn9AmUtcIso(nowMs = Date.now()): string {
  const tomorrowVn = new Date(nowMs + 7 * 3600_000 + 86400_000);
  const y = tomorrowVn.getUTCFullYear();
  const m = String(tomorrowVn.getUTCMonth() + 1).padStart(2, '0');
  const d = String(tomorrowVn.getUTCDate()).padStart(2, '0');
  return new Date(`${y}-${m}-${d}T09:00:00+07:00`).toISOString();
}

export interface CloudShareLink {
  token: string;
  file_id: string;
  file_name: string;
  url: string;
  has_password: boolean;
  expires_at: string | null;
  expired: boolean;
  download_count: number;
  created_by: string;
  created_by_name: string | null;
  created_at: string;
}
