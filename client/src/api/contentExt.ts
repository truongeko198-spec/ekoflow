import { apiUrl, formatApiErrorMessage, getAcceptLanguageHeader, getAuthToken } from '../api';
import i18next from '../i18n';

async function contentReq<T>(url: string, options?: RequestInit): Promise<T> {
  const token = getAuthToken();
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    'Accept-Language': getAcceptLanguageHeader(),
    ...((options?.headers as Record<string, string>) || {}),
  };
  if (token) headers['Authorization'] = `Bearer ${token}`;
  const res = await fetch(apiUrl(url), { ...options, headers });
  if (!res.ok) {
    const err = await res.json().catch(() => ({ error: res.statusText }));
    const errorObj: any = new Error(formatApiErrorMessage(res.status, err, i18next.t('runtime:errors.httpStatus', { status: res.status })));
    errorObj.status = res.status;
    if (err?.code) errorObj.code = err.code;
    if (err?.params) errorObj.params = err.params;
    throw errorObj;
  }
  return res.json();
}

export const contentExtApi = {
  patchDocStatus: (docId: string, doc_status: 'draft' | 'in_review' | 'published' | 'archived') =>
    contentReq<{ doc_id: string; doc_status: string }>(`/api/docs/${docId}/status`, {
      method: 'PATCH',
      body: JSON.stringify({ doc_status }),
    }),
  deleteDocComment: (docId: string, commentId: string) =>
    contentReq<{ ok: boolean }>(`/api/docs/${docId}/comments/${commentId}`, { method: 'DELETE' }),
  deleteEntityLink: (linkId: string) =>
    contentReq<{ ok: boolean }>(`/api/links/${linkId}`, { method: 'DELETE' }),
};
