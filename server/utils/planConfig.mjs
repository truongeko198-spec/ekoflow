export const GB_BYTES = 1024 * 1024 * 1024;
export const FREE_STORAGE_QUOTA_BYTES = 5 * GB_BYTES; // 5 GB default for Free / Startup Free pilot orgs
export const PRO_STORAGE_QUOTA_BYTES = 50 * GB_BYTES;
export const ENTERPRISE_STORAGE_QUOTA_BYTES = 50 * GB_BYTES;

/**
 * Resolve default storage quota (bytes) from an organization plan name.
 */
export function getPlanStorageQuotaBytes(planName) {
  const low = String(planName || '').trim().toLowerCase();
  if (!low) return FREE_STORAGE_QUOTA_BYTES;
  if (low.includes('enterprise') || low.includes('pro') || low.includes('business')) {
    return ENTERPRISE_STORAGE_QUOTA_BYTES;
  }
  return FREE_STORAGE_QUOTA_BYTES;
}

/**
 * Call limits per plan: people per call, minutes per call, and call minutes per month for the
 * whole company (null = no monthly cap). Calls are relayed through TURN when peers can't connect
 * directly, so the monthly cap keeps relay costs predictable on cheap plans.
 */
export const CALL_PLAN_LIMITS = {
  free: { tier: 'free', maxParticipants: 5, maxMinutes: 45, monthlyMinutes: 1500, relayQuotaBytes: 5 * GB_BYTES },
  standard: { tier: 'standard', maxParticipants: 10, maxMinutes: 120, monthlyMinutes: 6000, relayQuotaBytes: 20 * GB_BYTES },
  pro: { tier: 'pro', maxParticipants: 25, maxMinutes: 240, monthlyMinutes: 30000, relayQuotaBytes: 100 * GB_BYTES },
  enterprise: { tier: 'enterprise', maxParticipants: 50, maxMinutes: 480, monthlyMinutes: null, relayQuotaBytes: null },
};

export function getPlanCallLimits(planName) {
  const low = String(planName || '').trim().toLowerCase();
  if (low.includes('enterprise')) return { ...CALL_PLAN_LIMITS.enterprise };
  if (low.includes('pro') || low.includes('business')) return { ...CALL_PLAN_LIMITS.pro };
  if (low.includes('standard')) return { ...CALL_PLAN_LIMITS.standard };
  return { ...CALL_PLAN_LIMITS.free };
}

/** Start of the current month in Vietnam time (UTC+7), as an ISO string in UTC. */
export function vnMonthStartIso(nowMs = Date.now()) {
  const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
  const vn = new Date(nowMs + VN_OFFSET_MS);
  return new Date(Date.UTC(vn.getUTCFullYear(), vn.getUTCMonth(), 1) - VN_OFFSET_MS).toISOString();
}

/** Current YYYY-MM month key in Vietnam time (UTC+7). */
export function vnMonthKey(nowMs = Date.now()) {
  const VN_OFFSET_MS = 7 * 60 * 60 * 1000;
  const vn = new Date(nowMs + VN_OFFSET_MS);
  const y = vn.getUTCFullYear();
  const m = String(vn.getUTCMonth() + 1).padStart(2, '0');
  return `${y}-${m}`;
}
