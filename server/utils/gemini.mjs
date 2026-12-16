/**
 * Minimal Gemini client shared by translation, the admin key test and EkoBot.
 * The key travels in the x-goog-api-key header (never in the URL, so it can't leak into proxy logs).
 * GEMINI_API_BASE_URL and GEMINI_MODEL can be overridden (tests point the base URL at a local fake).
 */

export class GeminiError extends Error {
  constructor(message, { code = 'AI_SERVICE_ERROR', status = 502, upstreamStatus = null } = {}) {
    super(message);
    this.code = code;
    this.status = status;
    this.upstreamStatus = upstreamStatus;
  }
}

export function getGeminiBaseUrl() {
  return String(process.env.GEMINI_API_BASE_URL || 'https://generativelanguage.googleapis.com').replace(/\/+$/, '');
}

export function getGeminiModel() {
  const m = String(process.env.GEMINI_MODEL || 'gemini-2.0-flash').trim();
  return /^[a-zA-Z0-9._-]+$/.test(m) ? m : 'gemini-2.0-flash';
}

/** Mask a secret for display: only the last 4 characters stay visible. */
export function maskSecret(value) {
  const s = String(value || '');
  if (!s) return '';
  return `••••${s.slice(-4)}`;
}

function describeUpstream(status, bodyText) {
  let msg = '';
  try {
    msg = JSON.parse(bodyText)?.error?.message || '';
  } catch {
    msg = '';
  }
  msg = String(msg || '').replace(/\s+/g, ' ').slice(0, 160);
  if (status === 400 && /api key/i.test(msg)) return 'khóa Gemini không hợp lệ';
  if (status === 401 || status === 403) return 'khóa Gemini bị từ chối hoặc chưa bật Gemini API';
  if (status === 429) return 'đã vượt hạn mức gọi Gemini, thử lại sau';
  if (status >= 500) return `máy chủ Gemini đang lỗi (HTTP ${status})`;
  return msg ? `HTTP ${status}: ${msg}` : `HTTP ${status}`;
}

/**
 * Call Gemini generateContent with one text prompt.
 * Resolves to the reply text, or throws GeminiError with a short Vietnamese reason.
 */
export async function generateGeminiText({ apiKey, prompt, timeoutMs = 15000, fetchImpl = fetch }) {
  const key = String(apiKey || '').trim();
  if (!key) throw new GeminiError('Chưa cấu hình khóa Gemini', { code: 'AI_NOT_CONFIGURED', status: 503 });
  const url = `${getGeminiBaseUrl()}/v1beta/models/${getGeminiModel()}:generateContent`;
  let resp;
  try {
    resp = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': key },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: String(prompt || '') }] }] }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    throw new GeminiError(timedOut ? 'Gemini không phản hồi kịp' : 'không kết nối được tới Gemini', {
      code: 'AI_SERVICE_ERROR',
      status: 502,
    });
  }
  const bodyText = await resp.text().catch(() => '');
  if (!resp.ok) {
    throw new GeminiError(describeUpstream(resp.status, bodyText), {
      code: 'AI_SERVICE_ERROR',
      status: 502,
      upstreamStatus: resp.status,
    });
  }
  let data = null;
  try {
    data = JSON.parse(bodyText);
  } catch {
    data = null;
  }
  const text = data?.candidates?.[0]?.content?.parts?.map((p) => p?.text || '').join('').trim();
  if (!text) {
    const reason = data?.promptFeedback?.blockReason || data?.candidates?.[0]?.finishReason;
    throw new GeminiError(reason ? `Gemini không trả kết quả (${reason})` : 'Gemini trả về kết quả rỗng', {
      code: 'AI_SERVICE_ERROR',
      status: 502,
    });
  }
  return text;
}
