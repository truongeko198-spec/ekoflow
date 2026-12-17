import React, { useEffect, useState } from 'react';
import { X, Link2, Copy, Check, Lock, Users, Trash2, Shield } from 'lucide-react';
import { api, publicUrl } from '../api';
import type { CloudFile, CloudPermissionItem, Department, User } from '../types';
import { ShareLinksList } from './ShareLinksList';

interface ShareModalProps {
  file: CloudFile | null;
  users?: User[];
  departments?: Department[];
  onClose: () => void;
  onCreated: () => void;
  onUpdated?: () => void;
}

export const ShareModal: React.FC<ShareModalProps> = ({
  file,
  users = [],
  departments = [],
  onClose,
  onCreated,
  onUpdated,
}) => {
  const [tab, setTab] = useState<'acl' | 'link'>('acl');
  const [password, setPassword] = useState('');
  const [hours, setHours] = useState('168');
  const [createdUrl, setCreatedUrl] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [linksVersion, setLinksVersion] = useState(0);

  const [visibility, setVisibility] = useState<'workspace' | 'private' | 'restricted'>(
    (file?.visibility as 'workspace' | 'private' | 'restricted') || 'workspace',
  );
  const [permissions, setPermissions] = useState<CloudPermissionItem[]>(file?.permissions || []);
  const [targetType, setTargetType] = useState<'user' | 'department'>('user');
  const [targetId, setTargetId] = useState('');
  const [permRole, setPermRole] = useState<'view' | 'edit'>('view');
  const [aclBusy, setAclBusy] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!file) return;
    setVisibility((file.visibility as 'workspace' | 'private' | 'restricted') || 'workspace');
    setPermissions(file.permissions || []);
    setErrorMsg(null);
    setCreatedUrl(null);
    api
      .getCloudPermissions('file', file.id)
      .then((res) => {
        if (Array.isArray(res?.permissions)) setPermissions(res.permissions);
      })
      .catch((err: unknown) => {
        setErrorMsg(err instanceof Error ? err.message : 'Không tải được danh sách phân quyền');
      });
  }, [file?.id]);

  useEffect(() => {
    if (targetType === 'user') {
      const first = users.find((u) => u.id !== 'u-ekobot' && u.active !== false);
      setTargetId(first?.id || '');
    } else {
      setTargetId(departments[0]?.name || '');
    }
  }, [targetType, users.length, departments.length]);

  if (!file) return null;

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!file) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      const res = await api.createShareLink(file.id, {
        password,
        expires_hours: hours === '0' ? null : Number(hours),
      });
      setCreatedUrl(publicUrl(res.url));
      setLinksVersion((v) => v + 1);
      onCreated();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Không tạo được liên kết chia sẻ');
    } finally {
      setBusy(false);
    }
  }

  async function handleVisibilityChange(nextVis: 'workspace' | 'private' | 'restricted') {
    if (!file) return;
    setAclBusy(true);
    setErrorMsg(null);
    try {
      await api.patchCloudFile(file.id, { visibility: nextVis });
      setVisibility(nextVis);
      onUpdated?.();
      onCreated();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Không cập nhật được phạm vi truy cập');
    } finally {
      setAclBusy(false);
    }
  }

  async function handleAddPermission(e: React.FormEvent) {
    e.preventDefault();
    if (!file || !targetId) return;
    setAclBusy(true);
    setErrorMsg(null);
    try {
      await api.setCloudPermission('file', file.id, {
        target_type: targetType,
        target_id: targetId,
        permission: permRole,
      });
      const list = await api.getCloudPermissions('file', file.id);
      if (Array.isArray(list?.permissions)) setPermissions(list.permissions);
      onUpdated?.();
      onCreated();
    } catch (err: unknown) {
      setErrorMsg(err instanceof Error ? err.message : 'Không thêm được quyền truy cập');
    } finally {
      setAclBusy(false);
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-[#0B101D]/50" onClick={onClose}>
      <div onClick={(e) => e.stopPropagation()} className="studio-popover w-full max-w-lg rounded-xl p-5 space-y-4">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0">
            <Shield className="w-4 h-4 text-[#0052FF] shrink-0" />
            <h3 className="text-sm font-bold truncate" style={{ color: 'var(--text-primary)' }}>
              Chia sẻ & Phân quyền: {file.name}
            </h3>
          </div>
          <button onClick={onClose} aria-label="Đóng" className="p-1 rounded hover:bg-[var(--bg-hover)] cursor-pointer shrink-0">
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex gap-1 p-1 rounded-lg bg-[var(--bg-subtle)]">
          <button
            type="button"
            data-testid="share-tab-acl"
            onClick={() => setTab('acl')}
            className={`flex-1 py-1.5 px-3 rounded-md text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
              tab === 'acl' ? 'bg-[var(--bg-surface)] text-[#0052FF] shadow-sm' : 'text-[var(--text-muted)]'
            }`}
          >
            <Users className="w-3.5 h-3.5" /> Người & Phòng ban
          </button>
          <button
            type="button"
            data-testid="share-tab-link"
            onClick={() => setTab('link')}
            className={`flex-1 py-1.5 px-3 rounded-md text-xs font-semibold flex items-center justify-center gap-1.5 cursor-pointer ${
              tab === 'link' ? 'bg-[var(--bg-surface)] text-[#0052FF] shadow-sm' : 'text-[var(--text-muted)]'
            }`}
          >
            <Link2 className="w-3.5 h-3.5" /> Liên kết chia sẻ
          </button>
        </div>

        {errorMsg && (
          <div className="px-3 py-2 rounded-lg bg-rose-50 dark:bg-rose-950/40 text-rose-600 dark:text-rose-300 text-xs">
            {errorMsg}
          </div>
        )}

        {tab === 'acl' ? (
          <div className="space-y-3">
            <div>
              <label className="block text-xs font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
                Phạm vi truy cập chung
              </label>
              <select
                data-testid="cloud-visibility-select"
                disabled={aclBusy}
                value={visibility}
                onChange={(e) => handleVisibilityChange(e.target.value as 'workspace' | 'private' | 'restricted')}
                className="studio-input w-full rounded-lg px-3 py-2 text-xs"
              >
                <option value="workspace">Toàn công ty (Ai trong tổ chức cũng xem/tải được)</option>
                <option value="restricted">Giới hạn (Chỉ người hoặc phòng ban được cấp quyền)</option>
                <option value="private">Riêng tư (Chỉ chủ sở hữu & quản trị viên)</option>
              </select>
            </div>

            <form onSubmit={handleAddPermission} className="space-y-2 pt-2 border-t" style={{ borderColor: 'var(--border-subtle)' }}>
              <div className="text-xs font-semibold" style={{ color: 'var(--text-secondary)' }}>
                Cấp quyền theo người dùng hoặc phòng ban
              </div>
              <div className="grid grid-cols-12 gap-2">
                <select
                  value={targetType}
                  onChange={(e) => setTargetType(e.target.value as 'user' | 'department')}
                  className="studio-input col-span-4 rounded-lg px-2 py-1.5 text-xs"
                >
                  <option value="user">Nhân sự</option>
                  <option value="department">Phòng ban</option>
                </select>
                <select
                  value={targetId}
                  onChange={(e) => setTargetId(e.target.value)}
                  className="studio-input col-span-5 rounded-lg px-2 py-1.5 text-xs"
                >
                  {targetType === 'user'
                    ? users
                        .filter((u) => u.id !== 'u-ekobot' && u.active !== false)
                        .map((u) => (
                          <option key={u.id} value={u.id}>
                            {u.name}
                          </option>
                        ))
                    : departments.map((d) => (
                        <option key={d.id} value={d.name}>
                          {d.name}
                        </option>
                      ))}
                </select>
                <select
                  value={permRole}
                  onChange={(e) => setPermRole(e.target.value as 'view' | 'edit')}
                  className="studio-input col-span-3 rounded-lg px-2 py-1.5 text-xs"
                >
                  <option value="view">Xem</option>
                  <option value="edit">Sửa</option>
                </select>
              </div>
              <button
                type="submit"
                disabled={aclBusy || !targetId}
                data-testid="cloud-add-perm-btn"
                className="studio-btn-primary w-full rounded-lg py-1.5 text-xs cursor-pointer disabled:opacity-50"
              >
                {aclBusy ? 'Đang cập nhật...' : 'Thêm quyền truy cập'}
              </button>
            </form>

            <div className="space-y-1.5 max-h-44 overflow-y-auto pt-1">
              {permissions.length === 0 ? (
                <div className="text-[11px] py-2 text-center" style={{ color: 'var(--text-muted)' }}>
                  Chưa có phân quyền riêng lẻ nào.
                </div>
              ) : (
                permissions.map((p) => {
                  const label =
                    p.target_type === 'user'
                      ? users.find((u) => u.id === p.target_id)?.name || p.target_id
                      : `Phòng ban: ${p.target_id}`;
                  return (
                    <div
                      key={p.id}
                      className="flex items-center justify-between gap-2 px-2.5 py-1.5 rounded-lg border text-xs"
                      style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}
                    >
                      <span className="truncate font-medium">{label}</span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        <select
                          value={p.permission}
                          disabled={aclBusy}
                          onChange={async (e) => {
                            try {
                              await api.setCloudPermission('file', file.id, {
                                target_type: p.target_type,
                                target_id: p.target_id,
                                permission: e.target.value as 'view' | 'edit',
                              });
                              const list = await api.getCloudPermissions('file', file.id);
                              if (Array.isArray(list?.permissions)) setPermissions(list.permissions);
                              onUpdated?.();
                            } catch (err: unknown) {
                              setErrorMsg(err instanceof Error ? err.message : 'Lỗi đổi quyền');
                            }
                          }}
                          className="studio-input rounded px-1.5 py-0.5 text-[11px]"
                        >
                          <option value="view">Xem</option>
                          <option value="edit">Sửa</option>
                        </select>
                        <button
                          type="button"
                          onClick={async () => {
                            try {
                              await api.deleteCloudPermission('file', file.id, p.id);
                              setPermissions((prev) => prev.filter((item) => item.id !== p.id));
                              onUpdated?.();
                            } catch (err: unknown) {
                              setErrorMsg(err instanceof Error ? err.message : 'Lỗi thu hồi quyền');
                            }
                          }}
                          className="p-1 rounded text-rose-500 hover:bg-rose-500/10 cursor-pointer"
                          title="Thu hồi quyền"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
                    </div>
                  );
                })
              )}
            </div>
          </div>
        ) : (
          <>
            <form onSubmit={handleCreate} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
                  Mật khẩu bảo vệ (tùy chọn)
                </label>
                <div className="relative">
                  <input
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="Để trống nếu ai có link đều tải được"
                    className="studio-input w-full rounded-lg px-3 py-2 text-xs pr-8"
                  />
                  <Lock className="w-3.5 h-3.5 absolute right-2.5 top-2.5" style={{ color: 'var(--text-muted)' }} />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold mb-1" style={{ color: 'var(--text-secondary)' }}>
                  Thời hạn liên kết
                </label>
                <select
                  value={hours}
                  onChange={(e) => setHours(e.target.value)}
                  className="studio-input w-full rounded-lg px-3 py-2 text-xs"
                >
                  <option value="24">24 giờ</option>
                  <option value="168">7 ngày</option>
                  <option value="720">30 ngày</option>
                  <option value="0">Không giới hạn</option>
                </select>
              </div>

              <button
                type="submit"
                disabled={busy}
                data-testid="share-create-btn"
                className="studio-btn-primary w-full rounded-lg py-2 text-xs cursor-pointer"
              >
                {busy ? 'Đang tạo liên kết...' : 'Tạo liên kết chia sẻ'}
              </button>
            </form>

            {createdUrl && (
              <div className="p-3 rounded-lg border space-y-2" style={{ borderColor: 'var(--border-subtle)', background: 'var(--bg-subtle)' }}>
                <div className="text-[11px] font-bold text-[#0E9F6E]">Đã tạo liên kết chia sẻ thành công</div>
                <div className="flex items-center gap-2">
                  <input
                    readOnly
                    value={createdUrl}
                    className="studio-input flex-1 rounded px-2 py-1 text-[11px] font-mono"
                  />
                  <button
                    onClick={() => {
                      navigator.clipboard?.writeText(createdUrl).catch(() => { /* Trình duyệt từ chối clipboard */ });
                      setCopied(true);
                    }}
                    className="px-2.5 py-1 rounded bg-[#0052FF] text-white text-[11px] font-semibold flex items-center gap-1 cursor-pointer"
                  >
                    {copied ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                    {copied ? 'Đã chép' : 'Chép'}
                  </button>
                </div>
              </div>
            )}

            <ShareLinksList fileId={file.id} refreshKey={linksVersion} />
          </>
        )}
      </div>
    </div>
  );
};
