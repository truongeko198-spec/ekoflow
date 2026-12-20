// Helpers for users who belong to more than one company. A user account (password, sign-in,
// the global `active` flag) is shared by every company the user belongs to, so one company's
// admin must not change it in ways that reach into the user's other companies.

const NON_COMPANY_ORGS = new Set(['personal']);

/** Company ids (other than `orgId`) the user is a member of. */
export function otherCompanyIds(db, userId, orgId) {
  return db
    .prepare('SELECT org_id FROM organization_members WHERE user_id = ? AND org_id != ? ORDER BY joined_at ASC')
    .all(userId, orgId)
    .map((r) => r.org_id)
    .filter((id) => id && !NON_COMPANY_ORGS.has(id));
}

export function isMultiCompanyUser(db, userId, orgId) {
  return otherCompanyIds(db, userId, orgId).length > 0;
}

/** True when the user has a membership row in the org, or the org is their explicit active org. */
export function isCompanyMember(db, userId, orgId) {
  if (!userId || !orgId) return false;
  if (db.prepare('SELECT 1 FROM organization_members WHERE org_id = ? AND user_id = ?').get(orgId, userId)) return true;
  const u = db.prepare('SELECT active_org_id FROM users WHERE id = ?').get(userId);
  return Boolean(u?.active_org_id && u.active_org_id === orgId);
}

// Whether the account has proved it owns its email (a code sent there, or a Google sign-in).
// An invitation made out to an email, or a company that lets in everyone on its domain, only
// applies once this is true: anyone can type someone else's address when registering.
export function isEmailVerified(user) {
  return user?.email_verified === true || Number(user?.email_verified) === 1;
}

export const MULTI_ORG_MESSAGE =
  'Nhân sự này còn thuộc công ty khác, nên tài khoản dùng chung không thể bị thay đổi từ công ty này. Hãy gỡ họ khỏi công ty thay vì khóa hoặc đặt lại mật khẩu.';
