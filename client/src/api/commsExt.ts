import i18n from '../i18n';
import { apiUrl, getAuthToken, withAuthUrl } from '../api';
import type { AuditLogItem } from '../types';

async function commsReq<T>(url: string, options?: RequestInit): Promise<T> {
  const token = getAuthToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options?.headers as Record<string, string>) || {}),
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(apiUrl(url), { ...options, headers });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    throw new Error(err.error || i18n.t('common:api.status', { status: res.status }));
  }
  return res.json();
}

export const commsExtApi = {
  patchChannelMode: (channelId: string, channel_mode: 'standard' | 'announcement' | 'forum') =>
    commsReq<any>(`/api/channels/${channelId}/mode`, {
      method: 'PATCH',
      body: JSON.stringify({ channel_mode }),
    }),
  getTopicMessages: (channelId: string, topicId: string) =>
    commsReq<any[]>(`/api/channels/${channelId}/topics/${topicId}/messages`),

  getMailRules: () => commsReq<any[]>('/api/mail/rules'),
  createMailRule: (body: {
    name: string;
    match_field?: 'subject' | 'sender' | 'to' | 'body' | 'has_attachment' | 'attachment_name';
    match_value?: string;
    action_type?: 'label' | 'archive' | 'star' | 'mark_read' | 'pin' | 'spam' | 'folder';
    action_value?: string;
    match_mode?: 'all' | 'any';
    conditions?: Array<{
      field: 'subject' | 'sender' | 'to' | 'body' | 'has_attachment' | 'attachment_name';
      operator?: 'contains' | 'not_contains' | 'equals' | 'is';
      value: string;
    }>;
    actions?: Array<{
      type: 'label' | 'archive' | 'star' | 'mark_read' | 'pin' | 'spam' | 'folder';
      value: string;
    }>;
  }) => commsReq<any>('/api/mail/rules', { method: 'POST', body: JSON.stringify(body) }),
  patchMailRule: (id: string, body: any) =>
    commsReq<any>(`/api/mail/rules/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  applyMailRules: () => commsReq<{ ok: boolean; scanned: number; updated: number }>('/api/mail/rules/apply', { method: 'POST' }),
  deleteMailRule: (id: string) => commsReq<{ ok: boolean }>(`/api/mail/rules/${id}`, { method: 'DELETE' }),

  getMailSignatures: () => commsReq<any[]>('/api/mail/signatures'),
  createMailSignature: (body: {
    name: string;
    content: string;
    is_default?: boolean;
    account_id?: string | null;
    apply_on_reply?: boolean;
    apply_on_forward?: boolean;
  }) => commsReq<any>('/api/mail/signatures', { method: 'POST', body: JSON.stringify(body) }),
  patchMailSignature: (id: string, body: any) =>
    commsReq<any>(`/api/mail/signatures/${id}`, { method: 'PATCH', body: JSON.stringify(body) }),
  deleteMailSignature: (id: string) => commsReq<{ ok: boolean }>(`/api/mail/signatures/${id}`, { method: 'DELETE' }),

  deleteMailTemplate: (id: string) => commsReq<{ ok: boolean }>(`/api/mail/templates/${id}`, { method: 'DELETE' }),

  getAdminAuditLogsPage: (params: { q?: string; before?: string | null; limit?: number }) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', params.q);
    if (params.before) qs.set('before', params.before);
    qs.set('limit', String(params.limit || 100));
    return commsReq<{ items: AuditLogItem[]; next_cursor: string | null }>(`/api/admin/audit-logs/page?${qs.toString()}`);
  },
  getAdminAuditLogs: (q = '', limit = 100) =>
    commsReq<any[]>(`/api/admin/audit-logs?q=${encodeURIComponent(q)}&limit=${limit}`),
  downloadAdminAuditCsvUrl: (q = '') =>
    withAuthUrl(`/api/admin/audit-logs/export${q ? `?q=${encodeURIComponent(q)}` : ''}`),
};
