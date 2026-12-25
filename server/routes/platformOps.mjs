import { getPublicOrigin } from '../utils/requestOrigin.mjs';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { v4 as uuid } from 'uuid';
import { getUserOrgId, hashPassword, requirePermission, requirePlatformOperator, writeAudit } from '../auth.mjs';
import { getCloudStats, runGarbageCollect } from '../cloud.mjs';
import { decryptSecret, encryptSecret, secretAad } from '../cryptoVault.mjs';
import { DATA_DIR, ensureBillingAndAdsDefaults, parseJson, rebuildFts5Index } from '../db.mjs';
import { getPublicOAuthStatus, upsertOrgOAuthApp } from '../mailOAuth.mjs';
import { checkOutboundUrl } from '../utils/safeOutbound.mjs';
import { getInfraReadinessReport, performRollingBackup } from '../utils/infraBootstrap.mjs';
import { applyPaidSubscription, PRICE_ANNUAL_USD } from './billing.mjs';
import { FREE_STORAGE_QUOTA_BYTES, getPlanCallLimits, vnMonthKey } from '../utils/planConfig.mjs';
import { getDiskStatus, getLatestBackupRun } from '../utils/pilotBackup.mjs';
import { offsiteBackupStatus } from '../utils/offsiteBackup.mjs';
import { getPilotMailDriverStatus, sendPilotOtpMail } from '../utils/pilotMailer.mjs';
import { hashOtpCode } from '../utils/otpSecret.mjs';
import { getClientIp } from '../utils/clientIp.mjs';
import {
  evaluateManifestHealth,
  evictSyncedR2Buffers,
  healOrgMesh,
  hydrateManifestToR2,
  runProofOfStorageAudit,
} from '../meshStorage.mjs';

const DEFAULT_50GB = FREE_STORAGE_QUOTA_BYTES;

function sanitizeR2Config(row, orgId) {
  if (!row) {
    return {
      org_id: orgId,
      account_id: '',
      bucket: 'ekoflow-edge-buffer',
      endpoint_url: '',
      access_key_id: '',
      has_secret: Boolean(process.env.CF_R2_SECRET_ACCESS_KEY),
      buffer_ttl_hours: 24,
      web_storage_mode: 'read_only_redirect',
      quota_bytes: DEFAULT_50GB,
      evict_threshold_pct: 80,
      adaptive_redundancy: true,
      enabled: true,
      updated_at: new Date().toISOString(),
    };
  }
  return {
    org_id: row.org_id,
    account_id: row.account_id || '',
    bucket: row.bucket || 'ekoflow-edge-buffer',
    endpoint_url: row.endpoint_url || '',
    access_key_id: row.access_key_id || '',
    has_secret: Boolean(row.secret_key_enc || process.env.CF_R2_SECRET_ACCESS_KEY),
    buffer_ttl_hours: Number(row.buffer_ttl_hours || 24),
    web_storage_mode: row.web_storage_mode || 'read_only_redirect',
    quota_bytes: Number(row.quota_bytes || DEFAULT_50GB),
    evict_threshold_pct: Number(row.evict_threshold_pct || 80),
    adaptive_redundancy: row.adaptive_redundancy !== undefined ? Boolean(row.adaptive_redundancy) : true,
    enabled: Boolean(row.enabled),
    updated_at: row.updated_at,
  };
}

function buildOrgTopology(db, orgId) {
  const orgRow = db.prepare('SELECT * FROM organizations WHERE id = ?').get(orgId);
  if (!orgRow) return null;

  const r2Row = db.prepare('SELECT * FROM r2_buffer_configs WHERE org_id = ?').get(orgId);
  const r2Cfg = sanitizeR2Config(r2Row, orgId);

  const nodes = db
    .prepare('SELECT * FROM storage_nodes WHERE org_id = ? ORDER BY platform ASC, created_at ASC')
    .all(orgId);
  const onlineAppMap = new Map(
    nodes
      .filter((n) => (n.platform === 'desktop' || n.platform === 'mobile') && n.status === 'online' && !n.decommissioned_at)
      .map((n) => [n.id, n]),
  );

  const manifestsRaw = db
    .prepare('SELECT * FROM mesh_manifests WHERE org_id = ? ORDER BY created_at DESC LIMIT 80')
    .all(orgId);

  const manifests = manifestsRaw.map((m) => {
    const shards = parseJson(m.shards_json, []);
    const health = evaluateManifestHealth(m, onlineAppMap);
    return {
      id: m.id,
      org_id: m.org_id,
      owner_id: m.owner_id,
      file_name: m.file_name,
      mime_type: m.mime_type,
      original_size: m.original_size,
      original_sha256: m.original_sha256,
      cipher: m.cipher,
      k_required: m.k_required,
      n_total: m.n_total,
      redundancy_mode: m.redundancy_mode || (m.k_required === 4 ? 'rs42' : 'rs22'),
      shards,
      r2_buffer_status: m.r2_buffer_status,
      r2_expires_at: m.r2_expires_at,
      last_accessed_at: m.last_accessed_at || m.created_at,
      health_status: health.health_status,
      live_shards: health.live_shards,
      distinct_users: health.distinct_users,
      anti_affinity_ok: health.anti_affinity_ok,
      org_key_version: Number(m.org_key_version || 1),
      created_at: m.created_at,
    };
  });

  const desktopNodes = nodes.filter((n) => n.platform === 'desktop' && !n.decommissioned_at);
  const mobileNodes = nodes.filter((n) => n.platform === 'mobile' && !n.decommissioned_at);
  const r2Nodes = nodes.filter((n) => n.platform === 'cloudflare_r2');

  const totalAllocatedBytes = nodes.reduce((s, n) => s + Number(n.allocated_bytes || 0), 0);
  const totalUsedBytes = nodes.reduce((s, n) => s + Number(n.used_bytes || 0), 0);
  const r2BufferedBytes = manifests
    .filter((m) => m.r2_buffer_status === 'buffered')
    .reduce((s, m) => s + m.shards.filter((x) => x.r2_buffered).reduce((a, x) => a + Number(x.size_bytes || 0), 0), 0);

  const r2QuotaBytes = r2Cfg.quota_bytes;
  const r2UsagePct = r2QuotaBytes > 0 ? Math.min(100, Math.round((r2BufferedBytes / r2QuotaBytes) * 1000) / 10) : 0;
  const onlineDesktopCount = desktopNodes.filter((n) => n.status === 'online').length;
  const onlineMobileCount = mobileNodes.filter((n) => n.status === 'online').length;
  const adaptiveScheme = r2Cfg.adaptive_redundancy && onlineDesktopCount >= 6 ? 'rs42' : 'rs22';
  const distinctStorageUsers = new Set(
    [...desktopNodes, ...mobileNodes].filter((n) => n.status === 'online').map((n) => n.user_id).filter(Boolean),
  ).size;

  const storageUsedBytes = manifests.reduce((s, m) => s + Number(m.original_size || 0), 0);
  const devicePoolBytes = [...desktopNodes, ...mobileNodes].reduce((s, n) => s + Number(n.allocated_bytes || 0), 0);
  const healthyCount = manifests.filter((m) => m.health_status === 'healthy').length;
  const degradedCount = manifests.filter((m) => m.health_status === 'degraded').length;
  const criticalCount = manifests.filter((m) => m.health_status === 'critical').length;
  const storageUsagePct = r2QuotaBytes > 0 ? Math.min(100, Math.round((storageUsedBytes / r2QuotaBytes) * 1000) / 10) : 0;
  const protectionHealthPct = manifests.length === 0 ? 100 : Math.round((healthyCount / manifests.length) * 100);

  const repairLogs = db
    .prepare('SELECT * FROM mesh_repair_logs WHERE org_id = ? ORDER BY created_at DESC LIMIT 15')
    .all(orgId)
    .map((r) => ({ ...r, detail: parseJson(r.detail_json, {}) }));

  return {
    organization: {
      id: orgRow.id,
      name: orgRow.name,
      org_code: orgRow.org_code,
      plan: orgRow.plan,
    },
    r2Config: r2Cfg,
    nodes,
    manifests,
    repairLogs,
    summary: {
      totalAllocatedBytes,
      totalUsedBytes,
      r2BufferedBytes,
      r2QuotaBytes,
      r2UsagePct,
      estimatedMonthlyR2CostUsd: Math.max(0, Number(((r2BufferedBytes / (1024 * 1024 * 1024)) * 0.015).toFixed(4))),
      adaptiveScheme,
      distinctStorageUsers,
      healthyManifests: healthyCount,
      degradedManifests: degradedCount,
      criticalManifests: criticalCount,
      desktopNodesOnline: onlineDesktopCount,
      mobileNodesOnline: onlineMobileCount,
      r2NodesOnline: r2Nodes.filter((n) => n.status === 'online').length,
      webPolicy: r2Cfg.web_storage_mode,
      storageUsedBytes,
      storageQuotaBytes: r2QuotaBytes,
      storageUsagePct,
      devicePoolBytes,
      totalProtectedFiles: manifests.length,
      healthyFiles: healthyCount,
      protectionHealthPct,
    },
  };
}

export function createPlatformOpsRouter({ db, broadcast, createNotification }) {
  const router = express.Router();
  router.use(requirePlatformOperator);

  const BACKUP_DIR = path.join(path.dirname(DATA_DIR), 'backups');

  function computeOrgDiagnostics(orgId) {
    const orgRow = db.prepare('SELECT * FROM organizations WHERE id = ?').get(orgId);
    if (!orgRow) return null;
    const topo = buildOrgTopology(db, orgId);
    const activeUsersCount =
      db
        .prepare(
          `SELECT COUNT(*) as c FROM users
           WHERE active = 1 AND id != 'u-ekobot'
             AND (id IN (SELECT user_id FROM organization_members WHERE org_id = ?) OR COALESCE(active_org_id, 'org-ekotech') = ?)`,
        )
        .get(orgId, orgId)?.c || 0;
    let mailRows = [];
    try {
      mailRows = db
        .prepare("SELECT id, email_address, provider, active, last_sync_error FROM mail_accounts WHERE COALESCE(org_id, 'org-ekotech') = ?")
        .all(orgId);
    } catch {
      mailRows = db
        .prepare("SELECT id, email_address, provider, active FROM mail_accounts WHERE COALESCE(org_id, 'org-ekotech') = ?")
        .all(orgId);
    }
    const mailErrorCount = mailRows.filter((m) => Boolean(m.last_sync_error || m.last_error)).length;
    let failedWebhooksCount = 0;
    try {
      failedWebhooksCount =
        db
          .prepare("SELECT COUNT(*) as c FROM webhook_deliveries WHERE COALESCE(org_id, 'org-ekotech') = ? AND status_code >= 400")
          .get(orgId)?.c || 0;
    } catch {
      failedWebhooksCount = 0;
    }
    let ftsDrift = false;
    try {
      const msgC = db.prepare('SELECT COUNT(*) as c FROM messages WHERE COALESCE(recalled, 0) = 0').get()?.c || 0;
      const ftsC = db.prepare('SELECT COUNT(*) as c FROM messages_fts').get()?.c || 0;
      const docC = db.prepare('SELECT COUNT(*) as c FROM docs').get()?.c || 0;
      const ftsDocC = db.prepare('SELECT COUNT(*) as c FROM fts_docs').get()?.c || 0;
      ftsDrift = msgC !== ftsC || docC !== ftsDocC;
    } catch {
      ftsDrift = false;
    }
    const openTicketsCount =
      db.prepare("SELECT COUNT(*) as c FROM support_tickets WHERE org_id = ? AND status != 'resolved'").get(orgId)?.c || 0;
    const supportAccessUntil = orgRow.support_access_until || null;
    const supportAccessActive = Boolean(supportAccessUntil && new Date(supportAccessUntil).getTime() > Date.now());
    const recentAudits = db
      .prepare("SELECT id, action, target_type, created_at FROM audit_logs WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at DESC LIMIT 8")
      .all(orgId);

    return {
      org_id: orgRow.id,
      name: orgRow.name,
      org_code: orgRow.org_code,
      plan: orgRow.plan,
      status: orgRow.status || 'active',
      max_users: Number(orgRow.max_users || 50),
      active_users: activeUsersCount,
      storage_quota_bytes: Number(orgRow.storage_quota_bytes || FREE_STORAGE_QUOTA_BYTES),
      disabled_modules: parseJson(orgRow.disabled_modules_json, []),
      support_access_until: supportAccessUntil,
      support_access_active: supportAccessActive,
      support_notice: orgRow.support_notice || '',
      desktop_nodes_online: topo.summary.desktopNodesOnline,
      mobile_nodes_online: topo.summary.mobileNodesOnline,
      protection_health_pct: topo.summary.protectionHealthPct,
      r2_usage_pct: topo.summary.r2UsagePct,
      mail_accounts_total: mailRows.length,
      mail_error_count: mailErrorCount,
      failed_webhooks_count: failedWebhooksCount,
      fts_drift: ftsDrift,
      open_tickets_count: openTicketsCount,
      recent_audits: recentAudits,
    };
  }

  router.get('/overview', (_req, res) => {
    const orgRows = db
      .prepare("SELECT * FROM organizations ORDER BY CASE WHEN id = 'org-ekotech' THEN 0 ELSE 1 END, name ASC")
      .all();

    let totalR2BufferedBytes = 0;
    let totalDevicePoolBytes = 0;
    let totalCostUsd = 0;

    const orgSummaries = orgRows.map((o) => {
      const membersCount =
        db.prepare('SELECT COUNT(*) as c FROM organization_members WHERE org_id = ?').get(o.id)?.c ||
        db.prepare("SELECT COUNT(*) as c FROM users WHERE COALESCE(active_org_id, 'org-ekotech') = ?").get(o.id)?.c ||
        0;
      const topo = buildOrgTopology(db, o.id);
      const sum = topo.summary;
      const orgCloud = getCloudStats(db, o.id);
      const relayRow = db
        .prepare('SELECT COALESCE(SUM(total_bytes), 0) AS total FROM rtc_relay_usage WHERE org_id = ? AND month_key = ?')
        .get(o.id, vnMonthKey());
      const relayQuota = getPlanCallLimits(o.plan).relayQuotaBytes;
      const supportAccessUntil = o.support_access_until || null;
      const supportAccessActive = Boolean(supportAccessUntil && new Date(supportAccessUntil).getTime() > Date.now());
      totalR2BufferedBytes += Number(sum.r2BufferedBytes || 0);
      totalDevicePoolBytes += Number(sum.devicePoolBytes || 0);
      totalCostUsd += Number(sum.estimatedMonthlyR2CostUsd || 0);

      return {
        id: o.id,
        name: o.name,
        org_code: o.org_code,
        plan: o.plan,
        status: o.status || 'active',
        max_users: Number(o.max_users || 50),
        is_distributor: o.id === 'org-ekotech',
        members_count: membersCount,
        storage_used_bytes: Number(orgCloud?.total_used_bytes ?? orgCloud?.logical_bytes ?? 0),
        storage_quota_bytes: Number(o.storage_quota_bytes || FREE_STORAGE_QUOTA_BYTES),
        rtc_relay_bytes: Number(relayRow?.total || 0),
        rtc_relay_quota_bytes: relayQuota,
        support_access_until: supportAccessUntil,
        support_access_active: supportAccessActive,
        r2Config: topo.r2Config,
        r2_live: Boolean(topo.r2Config?.account_id),
        r2_buffered_bytes: sum.r2BufferedBytes,
        r2_quota_bytes: sum.r2QuotaBytes,
        r2_usage_pct: sum.r2UsagePct,
        desktop_nodes_online: sum.desktopNodesOnline,
        mobile_nodes_online: sum.mobileNodesOnline,
        device_pool_bytes: sum.devicePoolBytes,
        manifests_count: topo.manifests.length,
        healthy_manifests: sum.healthyManifests,
        degraded_manifests: sum.degradedManifests,
        critical_manifests: sum.criticalManifests,
        adaptive_scheme: sum.adaptiveScheme,
        estimated_monthly_r2_cost_usd: sum.estimatedMonthlyR2CostUsd,
      };
    });

    const totalUsers = db.prepare('SELECT COUNT(*) as c FROM users WHERE active = 1').get()?.c || 0;

    res.json({
      organizations: orgSummaries,
      totals: {
        total_orgs: orgSummaries.length,
        total_users: totalUsers,
        total_r2_buffered_bytes: totalR2BufferedBytes,
        total_device_pool_bytes: totalDevicePoolBytes,
        total_estimated_monthly_r2_cost_usd: Number(totalCostUsd.toFixed(4)),
      },
      cloudStats: getCloudStats(db),
      server_status: {
        uptime_sec: Math.round(process.uptime()),
        memory_mb: Math.round(process.memoryUsage().rss / 1048576),
        disk: getDiskStatus(DATA_DIR),
        last_backup: getLatestBackupRun(db),
        offsite_backup: offsiteBackupStatus(db),
      },
    });
  });

  router.get('/orgs/:orgId/mesh', (req, res) => {
    const topo = buildOrgTopology(db, req.params.orgId);
    if (!topo) return res.status(404).json({ error: 'Không tìm thấy tổ chức/brand' });
    res.json(topo);
  });

  router.post('/orgs/:orgId/r2-config', (req, res) => {
    const orgId = req.params.orgId;
    const orgRow = db.prepare('SELECT id FROM organizations WHERE id = ?').get(orgId);
    if (!orgRow) return res.status(404).json({ error: 'Không tìm thấy tổ chức/brand' });

    const existing = db.prepare('SELECT * FROM r2_buffer_configs WHERE org_id = ?').get(orgId);
    const {
      account_id,
      bucket,
      endpoint_url,
      access_key_id,
      secret_access_key,
      buffer_ttl_hours,
      web_storage_mode,
      quota_gb,
      evict_threshold_pct,
      adaptive_redundancy,
      enabled,
    } = req.body || {};

    const now = new Date().toISOString();
    const nextAccount = account_id !== undefined ? String(account_id).trim() : existing?.account_id || '';
    const nextBucket = bucket !== undefined && String(bucket).trim() ? String(bucket).trim() : existing?.bucket || 'ekoflow-edge-buffer';
    const nextEndpoint = endpoint_url !== undefined ? String(endpoint_url).trim() : existing?.endpoint_url || '';
    if (nextEndpoint) {
      const epCheck = checkOutboundUrl(nextEndpoint);
      if (!epCheck.ok) return res.status(400).json({ error: epCheck.error, code: 'R2_ENDPOINT_BLOCKED' });
    }
    const nextAccessKey = access_key_id !== undefined ? String(access_key_id).trim() : existing?.access_key_id || '';
    const nextSecret = secret_access_key
      ? encryptSecret(String(secret_access_key).trim(), {
          db,
          aad: secretAad('r2_buffer_configs', 'secret_key_enc', orgId),
        })
      : existing?.secret_key_enc || '';
    const nextTtl = buffer_ttl_hours !== undefined ? Math.max(1, Math.min(720, Number(buffer_ttl_hours) || 24)) : Number(existing?.buffer_ttl_hours || 24);
    const nextMode = web_storage_mode === 'allow_web_cache' ? 'allow_web_cache' : 'read_only_redirect';
    const nextQuotaBytes =
      quota_gb !== undefined
        ? Math.max(1, Math.min(5000, Number(quota_gb) || 50)) * 1024 * 1024 * 1024
        : Number(existing?.quota_bytes || DEFAULT_50GB);
    const nextThreshold =
      evict_threshold_pct !== undefined
        ? Math.max(20, Math.min(98, Number(evict_threshold_pct) || 80))
        : Number(existing?.evict_threshold_pct || 80);
    const nextAdaptive =
      adaptive_redundancy !== undefined
        ? adaptive_redundancy ? 1 : 0
        : existing?.adaptive_redundancy !== undefined ? existing.adaptive_redundancy : 1;
    const nextEnabled = enabled !== undefined ? (enabled ? 1 : 0) : existing ? existing.enabled : 1;

    db.prepare(
      `INSERT INTO r2_buffer_configs
         (org_id, account_id, bucket, endpoint_url, access_key_id, secret_key_enc, buffer_ttl_hours, web_storage_mode, quota_bytes, evict_threshold_pct, adaptive_redundancy, enabled, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
       ON CONFLICT(org_id) DO UPDATE SET
         account_id = excluded.account_id,
         bucket = excluded.bucket,
         endpoint_url = excluded.endpoint_url,
         access_key_id = excluded.access_key_id,
         secret_key_enc = excluded.secret_key_enc,
         buffer_ttl_hours = excluded.buffer_ttl_hours,
         web_storage_mode = excluded.web_storage_mode,
         quota_bytes = excluded.quota_bytes,
         evict_threshold_pct = excluded.evict_threshold_pct,
         adaptive_redundancy = excluded.adaptive_redundancy,
         enabled = excluded.enabled,
         updated_at = excluded.updated_at`,
    ).run(
      orgId,
      nextAccount,
      nextBucket,
      nextEndpoint,
      nextAccessKey,
      nextSecret,
      nextTtl,
      nextMode,
      nextQuotaBytes,
      nextThreshold,
      nextAdaptive,
      nextEnabled,
      now,
    );

    db.prepare("UPDATE storage_nodes SET allocated_bytes = ? WHERE org_id = ? AND platform = 'cloudflare_r2'").run(
      nextQuotaBytes,
      orgId,
    );

    const updated = db.prepare('SELECT * FROM r2_buffer_configs WHERE org_id = ?').get(orgId);
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'platform.r2_config_update', target_type: 'r2_config', target_id: orgId });
    broadcast('mesh:updated', { orgId }, null, { orgId });
    res.json(sanitizeR2Config(updated, orgId));
  });

  router.post('/orgs/:orgId/r2-evict', async (req, res) => {
    const orgId = req.params.orgId;
    if (!db.prepare('SELECT id FROM organizations WHERE id = ?').get(orgId)) {
      return res.status(404).json({ error: 'Không tìm thấy tổ chức/brand' });
    }
    const respectQuota = Boolean(req.body?.respect_quota);
    const result = await evictSyncedR2Buffers(db, orgId, { respectQuota });
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'platform.r2_evict',
      target_type: 'r2_config',
      target_id: orgId,
      detail: result,
    });
    broadcast('mesh:updated', { orgId }, null, { orgId });
    res.json(result);
  });

  router.post('/orgs/:orgId/heal', async (req, res) => {
    const orgId = req.params.orgId;
    if (!db.prepare('SELECT id FROM organizations WHERE id = ?').get(orgId)) {
      return res.status(404).json({ error: 'Không tìm thấy tổ chức/brand' });
    }
    const result = await healOrgMesh(db, orgId, broadcast);
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'platform.self_heal',
      target_type: 'organization',
      target_id: orgId,
      detail: result,
    });
    res.json(result);
  });

  router.post('/orgs/:orgId/audit-proof', async (req, res) => {
    const orgId = req.params.orgId;
    if (!db.prepare('SELECT id FROM organizations WHERE id = ?').get(orgId)) {
      return res.status(404).json({ error: 'Không tìm thấy tổ chức/brand' });
    }
    const result = await runProofOfStorageAudit(db, orgId, broadcast);
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'platform.proof_of_storage',
      target_type: 'organization',
      target_id: orgId,
      detail: result,
    });
    res.json(result);
  });

  router.post('/orgs/:orgId/manifests/:id/hydrate', async (req, res) => {
    try {
      const orgId = req.params.orgId;
      const row = db.prepare('SELECT * FROM mesh_manifests WHERE id = ?').get(req.params.id);
      if (!row || (row.org_id || 'org-ekotech') !== orgId) {
        return res.status(404).json({ error: 'Không tìm thấy tệp trong tổ chức này' });
      }
      const result = await hydrateManifestToR2(db, row);
      broadcast('mesh:updated', { orgId }, null, { orgId });
      res.json(result);
    } catch (err) {
      res.status(503).json({ error: err?.message || 'Không thể nạp lại tệp lên bộ đệm nóng' });
    }
  });

  router.post('/cloud/gc', (req, res) => {
    const result = runGarbageCollect(db);
    writeAudit(db, { actor_id: req.user.id, action: 'platform.cloud_gc', target_type: 'cloud', detail: result });
    res.json({ ...result, stats: getCloudStats(db) });
  });

  // One-click non-content tenant diagnostics (requires active tenant support consent)
  router.get('/orgs/:orgId/diagnostics', (req, res) => {
    const orgId = req.params.orgId;
    const orgRow = db.prepare('SELECT id, support_access_until FROM organizations WHERE id = ?').get(orgId);
    if (!orgRow) return res.status(404).json({ error: 'Không tìm thấy tổ chức' });
    const supportActive = Boolean(orgRow.support_access_until && new Date(orgRow.support_access_until).getTime() > Date.now());
    if (!supportActive) {
      return res.status(403).json({
        error: 'Công ty chưa bật ủy quyền hỗ trợ tạm thời (mặc định 2 giờ). Nhờ Admin công ty bật "Cho EkoTech hỗ trợ" trước khi xem chẩn đoán.',
        code: 'SUPPORT_ACCESS_REQUIRED',
      });
    }
    const diag = computeOrgDiagnostics(orgId);
    if (!diag) return res.status(404).json({ error: 'Không tìm thấy tổ chức' });
    res.json(diag);
  });

  // Rebuild FTS5 Vietnamese search index on demand
  router.post('/orgs/:orgId/rebuild-fts', (req, res) => {
    const orgId = req.params.orgId;
    if (!db.prepare('SELECT id FROM organizations WHERE id = ?').get(orgId)) {
      return res.status(404).json({ error: 'Không tìm thấy tổ chức' });
    }
    rebuildFts5Index();
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'platform.rebuild_fts5',
      target_type: 'organization',
      target_id: orgId,
    });
    res.json({ ok: true, fts_drift: false });
  });

  // Send an email OTP sign-in code to a verified org Admin (replaces direct password reset)
  router.post('/orgs/:orgId/send-admin-otp', async (req, res) => {
    try {
      const orgId = req.params.orgId;
      const orgRow = db.prepare('SELECT * FROM organizations WHERE id = ?').get(orgId);
      if (!orgRow) return res.status(404).json({ error: 'Không tìm thấy tổ chức' });

      const requestedEmail = String(req.body?.email || '').trim().toLowerCase();
      const adminUser = requestedEmail
        ? db
            .prepare(
              `SELECT u.* FROM users u
               LEFT JOIN organization_members om ON om.user_id = u.id AND om.org_id = ?
               WHERE (om.org_id = ? OR COALESCE(u.active_org_id, 'org-ekotech') = ?)
                 AND COALESCE(om.role_key, u.role_key) = 'admin'
                 AND u.active = 1
                 AND LOWER(u.email) = ?
               LIMIT 1`,
            )
            .get(orgId, orgId, orgId, requestedEmail)
        : db
            .prepare(
              `SELECT u.* FROM users u
               LEFT JOIN organization_members om ON om.user_id = u.id AND om.org_id = ?
               WHERE (om.org_id = ? OR COALESCE(u.active_org_id, 'org-ekotech') = ?)
                 AND COALESCE(om.role_key, u.role_key) = 'admin'
                 AND u.active = 1
               ORDER BY u.id ASC LIMIT 1`,
            )
            .get(orgId, orgId, orgId);

      if (!adminUser) {
        return res.status(404).json({ error: 'Không tìm thấy tài khoản Admin của tổ chức này' });
      }
      if (Number(adminUser.email_verified || 0) !== 1) {
        return res.status(400).json({
          error: 'Email quản trị viên chưa được xác minh nên không thể gửi OTP đăng nhập.',
          code: 'ADMIN_EMAIL_NOT_VERIFIED',
        });
      }
      if (!getPilotMailDriverStatus().configured) {
        return res.status(503).json({
          error: 'Hệ thống gửi email chưa được cấu hình (RESEND_API_KEY hoặc SMTP_HOST).',
          code: 'MAIL_NOT_CONFIGURED',
        });
      }

      const cleanEmail = String(adminUser.email).trim().toLowerCase();
      const code = String(crypto.randomInt(100000, 1000000));
      const id = `otp-${uuid().slice(0, 10)}`;
      const nowMs = Date.now();
      const nowIso = new Date(nowMs).toISOString();
      const expiresAt = new Date(nowMs + 10 * 60 * 1000).toISOString();
      const ip = getClientIp(req);
      const locale = adminUser.locale || 'vi';

      db.prepare('UPDATE email_otps SET used_at = ? WHERE email = ? AND used_at IS NULL').run(nowIso, cleanEmail);
      db.prepare(
        `INSERT INTO email_otps (id, email, code_hash, purpose, locale, attempts, max_attempts, expires_at, ip_address, created_at)
         VALUES (?,?,?,?,?,0,5,?,?,?)`,
      ).run(id, cleanEmail, hashOtpCode(cleanEmail, code), 'ops_admin_otp', locale, expiresAt, ip, nowIso);

      const mailRes = await sendPilotOtpMail({ to: cleanEmail, code, locale });
      const note = String(req.body?.note || '').trim();

      writeAudit(db, {
        actor_id: req.user.id,
        org_id: orgId,
        action: 'platform.send_admin_otp',
        target_type: 'user',
        target_id: adminUser.id,
        detail: {
          user_email: cleanEmail,
          note: note || 'Ops gửi mã OTP đăng nhập cho Admin',
        },
      });

      if (createNotification) {
        createNotification(db, broadcast, {
          user_id: adminUser.id,
          org_id: orgId,
          type: 'security',
          title: 'Đã gửi mã OTP đăng nhập quản trị',
          body: 'EkoTech Ops đã gửi mã đăng nhập OTP một lần tới email quản trị đã xác minh của bạn.',
          target_tab: 'admin',
          target_id: adminUser.id,
          urgent: true,
        });
      }

      res.json({
        ok: true,
        user_email: cleanEmail,
        expires_in_sec: 600,
        delivery: mailRes?.driver || 'mail',
      });
    } catch (err) {
      res.status(err?.status || 500).json({ error: err?.message || 'Không thể gửi mã OTP cho Admin' });
    }
  });

  // Update Startup lifecycle, quota limits, disabled modules, or support notice banner
  router.patch('/orgs/:orgId/lifecycle', (req, res) => {
    const orgId = req.params.orgId;
    const existing = db.prepare('SELECT * FROM organizations WHERE id = ?').get(orgId);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy tổ chức' });

    const { status, plan, max_users, storage_quota_gb, disabled_modules, support_notice } = req.body || {};
    const nextStatus = status === 'suspended' ? 'suspended' : status === 'active' ? 'active' : existing.status || 'active';
    const nextPlan = plan !== undefined ? String(plan).trim() || existing.plan : existing.plan;
    const nextMaxUsers = max_users !== undefined ? Math.max(1, Math.min(5000, Number(max_users) || 50)) : Number(existing.max_users || 50);
    const nextQuotaBytes =
      storage_quota_gb !== undefined
        ? Math.max(1, Number(storage_quota_gb) || 10) * 1024 * 1024 * 1024
        : Number(existing.storage_quota_bytes || FREE_STORAGE_QUOTA_BYTES);
    const nextDisabledModules = Array.isArray(disabled_modules)
      ? JSON.stringify(disabled_modules.map(String))
      : existing.disabled_modules_json || '[]';
    const nextNotice = support_notice !== undefined ? String(support_notice).trim() : existing.support_notice || '';
    const now = new Date().toISOString();

    db.prepare(
      `UPDATE organizations
       SET status = ?, plan = ?, max_users = ?, storage_quota_bytes = ?, disabled_modules_json = ?, support_notice = ?, updated_at = ?
       WHERE id = ?`,
    ).run(nextStatus, nextPlan, nextMaxUsers, nextQuotaBytes, nextDisabledModules, nextNotice, now, orgId);

    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'platform.org_lifecycle_update',
      target_type: 'organization',
      target_id: orgId,
      detail: { status: nextStatus, plan: nextPlan, max_users: nextMaxUsers },
    });
    broadcast('org:updated', { orgId, status: nextStatus }, null, { orgId });
    res.json(computeOrgDiagnostics(orgId));
  });

  // Support ticket attachment/resolution routes follow below

  // List & resolve Startup Support Tickets from 1 laptop
  router.get('/support-tickets', (_req, res) => {
    const rows = db
      .prepare(
        `SELECT t.*, o.name as org_name, o.org_code, u.name as requester_name, u.email as requester_email
         FROM support_tickets t
         LEFT JOIN organizations o ON o.id = t.org_id
         LEFT JOIN users u ON u.id = t.requester_id
         ORDER BY CASE WHEN t.status = 'open' THEN 0 ELSE 1 END, t.created_at DESC
         LIMIT 100`,
      )
      .all()
      .map((r) => ({
        ...r,
        grant_support_access: Boolean(r.grant_support_access),
        diagnostic: parseJson(r.diagnostic_json, {}),
      }));
    res.json({ tickets: rows });
  });

  router.patch('/support-tickets/:id', (req, res) => {
    const existing = db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy phiếu hỗ trợ' });

    const nextStatus = ['open', 'in_progress', 'resolved'].includes(req.body?.status) ? req.body.status : 'resolved';
    const note = req.body?.resolution_note !== undefined ? String(req.body.resolution_note).trim() : existing.resolution_note;
    const now = new Date().toISOString();

    db.prepare(
      'UPDATE support_tickets SET status = ?, resolution_note = ?, resolved_by = ?, updated_at = ? WHERE id = ?',
    ).run(nextStatus, note, req.user.id, now, req.params.id);

    writeAudit(db, {
      actor_id: req.user.id,
      org_id: existing.org_id,
      action: 'platform.support_ticket_update',
      target_type: 'support_ticket',
      target_id: req.params.id,
      detail: { status: nextStatus, resolution_note: note },
    });

    if (createNotification && existing.requester_id) {
      createNotification(db, broadcast, {
        user_id: existing.requester_id,
        org_id: existing.org_id,
        type: 'support',
        title: `Cập nhật phiếu hỗ trợ: ${existing.title}`,
        body: note || `Trạng thái mới: ${nextStatus}`,
        target_tab: 'admin',
        target_id: existing.id,
      });
    }

    const updated = db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(req.params.id);
    res.json({
      ...updated,
      grant_support_access: Boolean(updated.grant_support_access),
      diagnostic: parseJson(updated.diagnostic_json, {}),
    });
  });

  // Safe hot SQLite backup via VACUUM INTO with 14-file rotation
  router.post('/backup/now', (req, res) => {
    fs.mkdirSync(BACKUP_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const fileName = `ekoflow-backup-${stamp}.db`;
    const targetPath = path.join(BACKUP_DIR, fileName);
    const safeSqlPath = targetPath.replace(/'/g, "''");
    db.exec(`VACUUM INTO '${safeSqlPath}'`);
    const stat = fs.statSync(targetPath);

    // Keep latest 14 backups
    const allBackups = fs
      .readdirSync(BACKUP_DIR)
      .filter((f) => f.startsWith('ekoflow-backup-') && f.endsWith('.db'))
      .sort()
      .reverse();
    for (const oldFile of allBackups.slice(14)) {
      try {
        fs.unlinkSync(path.join(BACKUP_DIR, oldFile));
      } catch {}
    }

    writeAudit(db, {
      actor_id: req.user.id,
      action: 'platform.backup_now',
      target_type: 'database',
      target_id: fileName,
      detail: { size_bytes: stat.size, retained_count: Math.min(allBackups.length, 14) },
    });

    res.json({
      ok: true,
      file_name: fileName,
      path: targetPath,
      size_bytes: stat.size,
      retained_count: Math.min(allBackups.length, 14),
    });
  });

  // ================= PLATFORM OPS BILLING & CHAT ADS MANAGEMENT =================
  router.get('/billing/overview', (_req, res) => {
    ensureBillingAndAdsDefaults(db);
    const settings = db.prepare("SELECT * FROM billing_settings WHERE id = 'default'").get();
    const invoices = db
      .prepare(
        `SELECT i.*, o.name as org_name, o.org_code
         FROM billing_invoices i
         LEFT JOIN organizations o ON o.id = i.org_id
         ORDER BY i.created_at DESC
         LIMIT 50`,
      )
      .all();
    const subs = db.prepare('SELECT * FROM org_subscriptions').all();
    const paidSubs = subs.filter((s) => (s.plan_code === 'pro_monthly' || s.plan_code === 'pro_annual') && s.status === 'active');
    const estimatedMrrUsd = Number(
      paidSubs.reduce((acc, s) => acc + Number(s.seats_limit || 0) * Number(s.unit_price_usd || PRICE_ANNUAL_USD), 0).toFixed(2),
    );
    const ads = db.prepare('SELECT * FROM chat_ads ORDER BY sort_order ASC, created_at ASC').all();
    res.json({
      settings,
      invoices,
      ads,
      stats: {
        paid_orgs: paidSubs.length,
        pending_invoices: invoices.filter((i) => i.status === 'pending').length,
        estimated_mrr_usd: estimatedMrrUsd,
        active_ads: ads.filter((a) => Boolean(a.active)).length,
      },
    });
  });

  router.patch('/billing/settings', (req, res) => {
    ensureBillingAndAdsDefaults(db);
    const cur = db.prepare("SELECT * FROM billing_settings WHERE id = 'default'").get();
    const {
      bank_bin = cur.bank_bin,
      bank_name = cur.bank_name,
      account_no = cur.account_no,
      account_name = cur.account_name,
      usd_vnd_rate = cur.usd_vnd_rate,
    } = req.body || {};
    const now = new Date().toISOString();
    db.prepare(
      `UPDATE billing_settings SET bank_bin = ?, bank_name = ?, account_no = ?, account_name = ?, usd_vnd_rate = ?, updated_at = ? WHERE id = 'default'`,
    ).run(
      String(bank_bin || '970422').trim(),
      String(bank_name || 'MB Bank').trim(),
      String(account_no || '').trim(),
      String(account_name || '').trim(),
      Math.max(1000, Number(usd_vnd_rate) || 25500),
      now,
    );
    const updated = db.prepare("SELECT * FROM billing_settings WHERE id = 'default'").get();
    writeAudit(db, {
      actor_id: req.user.id,
      action: 'platform.billing_settings_updated',
      target_type: 'billing_settings',
      target_id: 'default',
      detail: { bank_name: updated.bank_name, account_no: updated.account_no, usd_vnd_rate: updated.usd_vnd_rate },
    });
    res.json({ settings: updated });
  });

  router.post('/billing/invoices/:id/approve', (req, res) => {
    const inv = db.prepare('SELECT * FROM billing_invoices WHERE id = ?').get(req.params.id);
    if (!inv) return res.status(404).json({ error: 'Không tìm thấy hóa đơn' });
    if (inv.status !== 'paid') {
      const now = new Date().toISOString();
      db.prepare("UPDATE billing_invoices SET status = 'paid', provider_ref = ?, paid_at = ? WHERE id = ?").run(
        `OPS-${Date.now().toString(36).toUpperCase()}`,
        now,
        inv.id,
      );
      applyPaidSubscription(db, {
        orgId: inv.org_id,
        seats: Number(inv.seats),
        cycle: inv.billing_cycle === 'annual' ? 'annual' : 'monthly',
        paymentMethod: inv.payment_method || 'vietqr',
        unitPriceUsd: Number(inv.unit_price_usd || PRICE_ANNUAL_USD),
      });
      broadcast('org:updated', { orgId: inv.org_id }, null, { orgId: inv.org_id });
    }
    const updated = db.prepare('SELECT * FROM billing_invoices WHERE id = ?').get(inv.id);
    res.json({ ok: true, invoice: updated });
  });

  router.post('/ads', (req, res) => {
    const {
      badge = 'Tài trợ',
      title = '',
      subtitle = '',
      cta_label = 'Xem thêm',
      cta_action = 'billing',
      cta_url = '',
      accent_tone = 'navy',
      sort_order = 10,
    } = req.body || {};
    if (!String(title).trim()) return res.status(400).json({ error: 'Thiếu tiêu đề thẻ quảng cáo' });
    const id = `ad-${uuid().slice(0, 8)}`;
    const now = new Date().toISOString();
    db.prepare(
      `INSERT INTO chat_ads (id, badge, title, subtitle, cta_label, cta_action, cta_url, accent_tone, active, sort_order, created_at)
       VALUES (?,?,?,?,?,?,?,?,1,?,?)`,
    ).run(
      id,
      String(badge).trim(),
      String(title).trim(),
      String(subtitle).trim(),
      String(cta_label).trim() || 'Xem thêm',
      String(cta_action).trim() || 'billing',
      String(cta_url).trim(),
      String(accent_tone).trim() || 'navy',
      Number(sort_order) || 10,
      now,
    );
    const created = db.prepare('SELECT * FROM chat_ads WHERE id = ?').get(id);
    res.status(201).json(created);
  });

  router.patch('/ads/:id', (req, res) => {
    const cur = db.prepare('SELECT * FROM chat_ads WHERE id = ?').get(req.params.id);
    if (!cur) return res.status(404).json({ error: 'Không tìm thấy quảng cáo' });
    const b = req.body || {};
    db.prepare(
      `UPDATE chat_ads SET badge = ?, title = ?, subtitle = ?, cta_label = ?, cta_action = ?, cta_url = ?, accent_tone = ?, active = ?, sort_order = ? WHERE id = ?`,
    ).run(
      b.badge !== undefined ? String(b.badge).trim() : cur.badge,
      b.title !== undefined ? String(b.title).trim() : cur.title,
      b.subtitle !== undefined ? String(b.subtitle).trim() : cur.subtitle,
      b.cta_label !== undefined ? String(b.cta_label).trim() : cur.cta_label,
      b.cta_action !== undefined ? String(b.cta_action).trim() : cur.cta_action,
      b.cta_url !== undefined ? String(b.cta_url).trim() : cur.cta_url,
      b.accent_tone !== undefined ? String(b.accent_tone).trim() : cur.accent_tone,
      b.active !== undefined ? (b.active ? 1 : 0) : cur.active,
      b.sort_order !== undefined ? Number(b.sort_order) : cur.sort_order,
      cur.id,
    );
    res.json(db.prepare('SELECT * FROM chat_ads WHERE id = ?').get(cur.id));
  });

  router.delete('/ads/:id', (req, res) => {
    const info = db.prepare('DELETE FROM chat_ads WHERE id = ?').run(req.params.id);
    if (info.changes === 0) return res.status(404).json({ error: 'Không tìm thấy quảng cáo' });
    res.json({ ok: true });
  });

  // Global Default WebRTC TURN / SFU Configuration (cascades to all Startups automatically)
  router.get('/rtc-config', (_req, res) => {
    const readVal = (field) =>
      db.prepare('SELECT value FROM bot_settings WHERE key = ?').get(`platform-global:${field}`)?.value || '';
    const turnPassEnc = readVal('rtc_turn_pass');
    const hasTurnPass = Boolean(
      (turnPassEnc &&
        decryptSecret(turnPassEnc, {
          db,
          orgId: 'platform-global',
          context: 'vault:rtc-turn',
          aad: secretAad('bot_settings', 'value', 'platform-global:rtc_turn_pass'),
        })) ||
        process.env.EKOFLOW_TURN_PASS,
    );
    res.json({
      turn_url: readVal('rtc_turn_url') || process.env.EKOFLOW_TURN_URL || '',
      turn_user: readVal('rtc_turn_user') || process.env.EKOFLOW_TURN_USER || '',
      has_turn_pass: hasTurnPass,
      livekit_url: readVal('rtc_livekit_url') || process.env.EKOFLOW_LIVEKIT_URL || '',
      livekit_api_key: readVal('rtc_livekit_api_key') || process.env.EKOFLOW_LIVEKIT_API_KEY || '',
      has_livekit_api_secret: Boolean(readVal('rtc_livekit_api_secret') || process.env.EKOFLOW_LIVEKIT_API_SECRET),
    });
  });

  router.put('/rtc-config', (req, res) => {
    const nowIso = new Date().toISOString();
    const turnUrl = String(req.body?.turn_url ?? '').trim();
    const turnUser = String(req.body?.turn_user ?? '').trim();
    const turnPassRaw = req.body?.turn_pass;
    const livekitUrl = String(req.body?.livekit_url ?? '').trim();

    if (turnUrl && !/^(turns?|stuns?):/i.test(turnUrl)) {
      return res.status(400).json({ error: 'TURN URL phải bắt đầu bằng turn:, turns:, stun: hoặc stuns:' });
    }
    if (livekitUrl && !/^(wss?|https?):\/\//i.test(livekitUrl)) {
      return res.status(400).json({ error: 'SFU WebSocket URL phải bắt đầu bằng wss://, ws://, https:// hoặc http://' });
    }
    const upsertGlobal = (field, value) => {
      const scopedKey = `platform-global:${field}`;
      if (!value) {
        db.prepare('DELETE FROM bot_settings WHERE key = ?').run(scopedKey);
        return;
      }
      db.prepare('INSERT INTO bot_settings (key, value, updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at')
        .run(scopedKey, String(value), nowIso);
    };
    upsertGlobal('rtc_turn_url', turnUrl);
    upsertGlobal('rtc_turn_user', turnUser);
    upsertGlobal('rtc_livekit_url', livekitUrl);
    upsertGlobal('rtc_livekit_api_key', livekitUrl ? String(req.body?.livekit_api_key ?? '').trim().slice(0, 200) : '');
    const livekitSecretRaw = req.body?.livekit_api_secret;
    if (!livekitUrl) {
      upsertGlobal('rtc_livekit_api_secret', '');
    } else if (typeof livekitSecretRaw === 'string' && livekitSecretRaw.trim()) {
      upsertGlobal(
        'rtc_livekit_api_secret',
        encryptSecret(livekitSecretRaw.trim(), {
          db,
          orgId: 'platform-global',
          context: 'vault:rtc-livekit',
          aad: secretAad('bot_settings', 'value', 'platform-global:rtc_livekit_api_secret'),
        }),
      );
    }
    if (!turnUrl) {
      upsertGlobal('rtc_turn_pass', '');
    } else if (typeof turnPassRaw === 'string' && turnPassRaw.trim()) {
      upsertGlobal(
        'rtc_turn_pass',
        encryptSecret(turnPassRaw.trim(), {
          db,
          orgId: 'platform-global',
          context: 'vault:rtc-turn',
          aad: secretAad('bot_settings', 'value', 'platform-global:rtc_turn_pass'),
        }),
      );
    }
    writeAudit(db, {
      actor_id: req.user.id,
      action: 'platform.rtc_config_update',
      target_type: 'platform_global',
      target_id: 'rtc',
      detail: { has_turn_url: Boolean(turnUrl), has_livekit_url: Boolean(livekitUrl) },
    });
    const turnPassEnc = db.prepare("SELECT value FROM bot_settings WHERE key = 'platform-global:rtc_turn_pass'").get()?.value || '';
    res.json({
      ok: true,
      turn_url: turnUrl,
      turn_user: turnUser,
      has_turn_pass: Boolean(turnPassEnc || process.env.EKOFLOW_TURN_PASS),
      livekit_url: livekitUrl,
      livekit_api_key: db.prepare("SELECT value FROM bot_settings WHERE key = 'platform-global:rtc_livekit_api_key'").get()?.value || '',
      has_livekit_api_secret: Boolean(db.prepare("SELECT value FROM bot_settings WHERE key = 'platform-global:rtc_livekit_api_secret'").get()?.value),
    });
  });

  // Global Default 1-Click OAuth2 Apps (Google & Microsoft) managed centrally by EkoTech Ops
  router.get('/mail/oauth-apps', (req, res) => {
    const origin = getPublicOrigin(req);
    res.json({ apps: getPublicOAuthStatus(db, 'platform-global', origin) });
  });

  router.put('/mail/oauth-apps/:provider', (req, res) => {
    const origin = getPublicOrigin(req);
    const provider = String(req.params.provider || '').trim();
    try {
      const saved = upsertOrgOAuthApp(db, 'platform-global', provider, req.body || {});
      writeAudit(db, {
        actor_id: req.user.id,
        action: 'platform.mail_oauth_updated',
        target_type: 'platform_global',
        target_id: provider,
        detail: { client_id: saved.client_id, enabled: saved.enabled },
      });
      res.json({ app: saved, apps: getPublicOAuthStatus(db, 'platform-global', origin) });
    } catch (err) {
      res.status(err?.statusCode || 400).json({ error: err?.message || 'Không thể lưu ứng dụng OAuth2' });
    }
  });

  // Plug-and-Play Infrastructure Readiness & Rolling Backup Control (EkoTech Ops Only)
  router.get('/infra-readiness', (_req, res) => {
    res.json(getInfraReadinessReport({ db, dataDir: DATA_DIR }));
  });

  router.post('/infra-backup-now', (req, res) => {
    const result = performRollingBackup({ db, dataDir: DATA_DIR, tag: 'manual' });
    writeAudit(db, {
      actor_id: req.user.id,
      action: 'platform.infra_backup_manual',
      target_type: 'platform_global',
      target_id: result.fileName,
      detail: { bytes: result.bytes },
    });
    res.json({ ok: true, backup: result, readiness: getInfraReadinessReport({ db, dataDir: DATA_DIR }) });
  });

  return router;
}

// Startup-facing Support & Temporary Consent Router (/api/support)
export function createSupportRouter({ db, broadcast, createNotification }) {
  const router = express.Router();
  const orgAdmin = requirePermission(db, '*');

  router.get('/tickets', orgAdmin, (req, res) => {
    const orgId = getUserOrgId(req);
    const orgRow = db.prepare('SELECT support_access_until, support_notice FROM organizations WHERE id = ?').get(orgId);
    const rows = db
      .prepare('SELECT * FROM support_tickets WHERE org_id = ? ORDER BY created_at DESC LIMIT 40')
      .all(orgId)
      .map((r) => ({
        ...r,
        grant_support_access: Boolean(r.grant_support_access),
        diagnostic: parseJson(r.diagnostic_json, {}),
      }));
    res.json({
      tickets: rows,
      support_access_until: orgRow?.support_access_until || null,
      support_notice: orgRow?.support_notice || '',
    });
  });

  router.post('/tickets', orgAdmin, (req, res) => {
    const orgId = getUserOrgId(req);
    const title = String(req.body?.title || '').trim();
    const description = String(req.body?.description || '').trim();
    const category = String(req.body?.category || 'general').trim() || 'general';
    const grantAccess = Boolean(req.body?.grant_support_access);
    if (title.length < 3) {
      return res.status(400).json({ error: 'Vui lòng nhập tiêu đề yêu cầu hỗ trợ (tối thiểu 3 ký tự)' });
    }

    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();
    const accessUntil = grantAccess ? new Date(nowMs + 120 * 60 * 1000).toISOString() : null;
    if (grantAccess) {
      db.prepare('UPDATE organizations SET support_access_until = ?, updated_at = ? WHERE id = ?').run(accessUntil, now, orgId);
    }

    // Non-PII health snapshot attached for faster remote troubleshooting
    const topo = buildOrgTopology(db, orgId);
    const snapshot = topo
      ? {
          desktop_nodes_online: topo.summary.desktopNodesOnline,
          mobile_nodes_online: topo.summary.mobileNodesOnline,
          protection_health_pct: topo.summary.protectionHealthPct,
          r2_usage_pct: topo.summary.r2UsagePct,
        }
      : {};

    const id = `sup-${uuid().slice(0, 8)}`;
    db.prepare(
      `INSERT INTO support_tickets (id, org_id, requester_id, category, title, description, status, grant_support_access, access_expires_at, diagnostic_json, created_at, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(id, orgId, req.user.id, category, title, description, 'open', grantAccess ? 1 : 0, accessUntil, JSON.stringify(snapshot), now, now);

    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'support.ticket_create',
      target_type: 'support_ticket',
      target_id: id,
      detail: { category, title, grant_support_access: grantAccess },
    });

    if (createNotification) {
      const platformAdmins = db.prepare('SELECT id FROM users WHERE is_platform_admin = 1 AND active = 1').all();
      for (const pa of platformAdmins) {
        createNotification(db, broadcast, {
          user_id: pa.id,
          org_id: 'org-ekotech',
          type: 'support',
          title: `Yêu cầu hỗ trợ mới: ${title}`,
          body: `${req.user.name} (${orgId}) vừa gửi yêu cầu hỗ trợ kỹ thuật.`,
          target_tab: 'admin',
          target_id: id,
        });
      }
    }

    const created = db.prepare('SELECT * FROM support_tickets WHERE id = ?').get(id);
    res.status(201).json({
      ticket: {
        ...created,
        grant_support_access: Boolean(created.grant_support_access),
        diagnostic: parseJson(created.diagnostic_json, {}),
      },
      support_access_until: accessUntil,
    });
  });

  router.post('/access', orgAdmin, (req, res) => {
    const orgId = getUserOrgId(req);
    const grant = req.body?.grant !== false;
    const minutes = Math.max(15, Math.min(480, Number(req.body?.minutes || 120)));
    const now = new Date().toISOString();
    const accessUntil = grant ? new Date(Date.now() + minutes * 60 * 1000).toISOString() : null;

    db.prepare('UPDATE organizations SET support_access_until = ?, updated_at = ? WHERE id = ?').run(accessUntil, now, orgId);
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: grant ? 'support.access_granted' : 'support.access_revoked',
      target_type: 'organization',
      target_id: orgId,
      detail: { support_access_until: accessUntil },
    });
    res.json({ ok: true, support_access_until: accessUntil });
  });

  return router;
}
