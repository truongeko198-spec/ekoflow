import { apiUrl, formatApiErrorMessage, getAcceptLanguageHeader, getAuthToken } from '../api';
import i18next from '../i18n';

async function extReq<T>(url: string, options?: RequestInit): Promise<T> {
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

export const workExtApi = {
  getTaskCustomFields: () => extReq<any[]>('/api/tasks/custom-fields'),
  createTaskCustomField: (body: { name: string; field_type: string; options?: string[] }) =>
    extReq<any>('/api/tasks/custom-fields', { method: 'POST', body: JSON.stringify(body) }),
  deleteTaskCustomField: (id: string) =>
    extReq<any>(`/api/tasks/custom-fields/${id}`, { method: 'DELETE' }),
  patchTaskMeta: (taskId: string, body: { recurrence_rule?: string; custom_fields?: Record<string, any>; story_points?: number; sprint_id?: string | null }) =>
    extReq<any>(`/api/tasks/${taskId}/meta`, { method: 'PATCH', body: JSON.stringify(body) }),
  spawnNextRecurringTask: (taskId: string) =>
    extReq<any>(`/api/tasks/${taskId}/spawn-next`, { method: 'POST', body: '{}' }),

  getOkrCheckins: (okrId: string) => extReq<any[]>(`/api/okrs/${okrId}/checkins`),
  createOkrCheckin: (
    okrId: string,
    body: { kr_id?: string | null; progress?: number; current?: number | null; confidence: 'high' | 'medium' | 'low'; note?: string },
  ) => extReq<any>(`/api/okrs/${okrId}/checkins`, { method: 'POST', body: JSON.stringify(body) }),
  setOkrParent: (okrId: string, parent_okr_id: string | null) =>
    extReq<any>(`/api/okrs/${okrId}/parent`, { method: 'PATCH', body: JSON.stringify({ parent_okr_id }) }),

  getDealsForecast: () => extReq<any>('/api/deals/forecast'),
  getDealActivities: (dealId: string) => extReq<any[]>(`/api/deals/${dealId}/activities`),
  addDealActivity: (dealId: string, body: { activity_type: string; content: string; next_action_date?: string }) =>
    extReq<any>(`/api/deals/${dealId}/activities`, { method: 'POST', body: JSON.stringify(body) }),
};
