import React, { useEffect, useState } from 'react';
import { CheckCircle2, FileSpreadsheet } from 'lucide-react';
import { api } from '../api';

interface PublicBaseFormPageProps {
  token: string;
}

export const PublicBaseFormPage: React.FC<PublicBaseFormPageProps> = ({ token }) => {
  const [formMeta, setFormMeta] = useState<{
    token: string;
    title: string;
    description: string;
    table_name: string;
    fields: any[];
  } | null>(null);
  const [values, setValues] = useState<Record<string, any>>({});
  const [hp, setHp] = useState('');
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setLoading(true);
    setErrorMsg(null);
    api
      .getPublicBaseForm(token)
      .then((res) => setFormMeta(res))
      .catch((err: unknown) => setErrorMsg(err instanceof Error ? err.message : 'Không tải được biểu mẫu'))
      .finally(() => setLoading(false));
  }, [token]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!formMeta) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await api.submitPublicBaseForm(token, values, hp);
      setSubmitted(true);
      setValues({});
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Gửi biểu mẫu thất bại');
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div className="min-h-screen flex items-center justify-center p-4 bg-[var(--bg-subtle)]">
      <div className="w-full max-w-lg rounded-2xl border bg-[var(--bg-surface-1)] p-6 shadow-xl space-y-4" style={{ borderColor: 'var(--border-subtle)' }}>
        <div className="flex items-center gap-2.5 text-[#0052FF]">
          <FileSpreadsheet className="w-5 h-5" />
          <span className="text-xs font-extrabold uppercase tracking-wider">EkoBase · Biểu mẫu công khai</span>
        </div>

        {loading ? (
          <div className="py-10 text-center text-xs text-[var(--text-muted)]">Đang tải biểu mẫu...</div>
        ) : errorMsg && !formMeta ? (
          <div className="p-4 rounded-xl bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-300 text-xs">
            {errorMsg}
          </div>
        ) : submitted ? (
          <div className="py-8 text-center space-y-3">
            <CheckCircle2 className="w-10 h-10 mx-auto text-[#0E9F6E]" />
            <div className="text-base font-bold text-[var(--text-primary)]">Đã ghi nhận phản hồi!</div>
            <p className="text-xs text-[var(--text-muted)]">Cảm ơn bạn đã điền thông tin vào {formMeta?.title}.</p>
            <button
              type="button"
              onClick={() => setSubmitted(false)}
              className="studio-btn-primary rounded-lg px-4 py-2 text-xs cursor-pointer"
            >
              Gửi phản hồi khác
            </button>
          </div>
        ) : formMeta ? (
          <form onSubmit={handleSubmit} className="space-y-3 text-xs">
            <div>
              <h1 className="text-lg font-extrabold text-[var(--text-primary)]">{formMeta.title}</h1>
              {formMeta.description && (
                <p className="text-xs mt-1 text-[var(--text-muted)]">{formMeta.description}</p>
              )}
            </div>

            {errorMsg && (
              <div className="p-3 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-300 text-xs">
                {errorMsg}
              </div>
            )}

            {/* Hidden honeypot anti-spam trap */}
            <input
              type="text"
              name="website_hp"
              tabIndex={-1}
              autoComplete="off"
              value={hp}
              onChange={(e) => setHp(e.target.value)}
              className="hidden"
              aria-hidden="true"
            />

            {formMeta.fields.map((f) => (
              <div key={f.id} className="space-y-1">
                <label className="block font-semibold text-[var(--text-secondary)]">{f.name}</label>
                {f.type === 'single_select' ? (
                  <select
                    value={values[f.id] || ''}
                    onChange={(e) => setValues((p) => ({ ...p, [f.id]: e.target.value }))}
                    className="studio-input w-full rounded-lg px-3 py-2 text-xs"
                  >
                    <option value="">Chọn...</option>
                    {(f.options || []).map((o: string) => (
                      <option key={o} value={o}>
                        {o}
                      </option>
                    ))}
                  </select>
                ) : f.type === 'checkbox' ? (
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={Boolean(values[f.id])}
                      onChange={(e) => setValues((p) => ({ ...p, [f.id]: e.target.checked }))}
                    />
                    <span>Có / Đồng ý</span>
                  </label>
                ) : f.type === 'date' ? (
                  <input
                    type="date"
                    value={values[f.id] || ''}
                    onChange={(e) => setValues((p) => ({ ...p, [f.id]: e.target.value }))}
                    className="studio-input w-full rounded-lg px-3 py-2 text-xs"
                  />
                ) : f.type === 'number' || f.type === 'currency_vnd' ? (
                  <input
                    type="number"
                    value={values[f.id] ?? ''}
                    onChange={(e) => setValues((p) => ({ ...p, [f.id]: e.target.value === '' ? '' : Number(e.target.value) }))}
                    className="studio-input w-full rounded-lg px-3 py-2 text-xs"
                  />
                ) : (
                  <input
                    value={values[f.id] || ''}
                    onChange={(e) => setValues((p) => ({ ...p, [f.id]: e.target.value }))}
                    className="studio-input w-full rounded-lg px-3 py-2 text-xs"
                  />
                )}
              </div>
            ))}

            <button
              type="submit"
              disabled={submitting}
              className="studio-btn-primary w-full rounded-lg py-2.5 text-xs font-bold cursor-pointer disabled:opacity-50"
            >
              {submitting ? 'Đang gửi...' : 'Gửi biểu mẫu'}
            </button>
          </form>
        ) : null}
      </div>
    </div>
  );
};
