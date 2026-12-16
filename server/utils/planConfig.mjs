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
