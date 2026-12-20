import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express from 'express';
import { v4 as uuid } from 'uuid';
import { checkOutboundUrl } from '../utils/safeOutbound.mjs';
import {
  getUserOrgId,
  hasPlatformOpsHeader,
  hasPermission,
  isPlatformOperator,
  requireAuth,
  requireNonGuest,
  requirePlatformOperator,
  writeAudit,
} from '../auth.mjs';
import { encryptSecret, secretAad } from '../cryptoVault.mjs';
import { parseJson } from '../db.mjs';
import {
  MESH_NODES_DIR,
  putShardToR2,
  getShardFromR2,
  sha256Hex,
  createPresignedR2Url,
  encryptAndShardBuffer,
  evaluateManifestHealth,
  evictSyncedR2Buffers,
  healOrgMesh,
  hydrateManifestToR2,
  reconstructFromShards,
  runProofOfStorageAudit,
} from '../meshStorage.mjs';
import { FREE_STORAGE_QUOTA_BYTES } from '../utils/planConfig.mjs';

const DEFAULT_50GB = FREE_STORAGE_QUOTA_BYTES;

export function createMeshRouter({ db, broadcast }) {
  const router = express.Router();

  function activeOrgFor(user) {
    return user?.active_org_id || 'org-ekotech';
  }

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

  router.get('/topology', requireAuth, (req, res) => {
    const orgId = activeOrgFor(req.user);
    const platformOps = hasPlatformOpsHeader(req) || (isPlatformOperator(req) && req.query?.view === 'platform');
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
        e2ee_mode: m.e2ee_mode || 'server',
        client_wrap_meta: parseJson(m.client_wrap_meta_json, null),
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
    const storageUsagePct = r2QuotaBytes > 0 ? Math.min(100, Math.round((storageUsedBytes / r2QuotaBytes) * 1000) / 10) : 0;
    const protectionHealthPct = manifests.length === 0 ? 100 : Math.round((healthyCount / manifests.length) * 100);

    if (!platformOps) {
      return res.json({
        r2Config: null,
        nodes: [...desktopNodes, ...mobileNodes].map((n) => ({
          id: n.id,
          org_id: n.org_id,
          user_id: n.user_id,
          device_name: String(n.device_name || '').replace(/\s*\((Tauri App|Capacitor App)\)/gi, '').trim(),
          platform: n.platform,
          allocated_bytes: Number(n.allocated_bytes || 0),
          used_bytes: Number(n.used_bytes || 0),
          status: n.status,
          last_seen_at: n.last_seen_at,
          decommissioned_at: n.decommissioned_at || null,
          created_at: n.created_at,
        })),
        manifests: manifests.map((m) => ({
          id: m.id,
          org_id: m.org_id,
          owner_id: m.owner_id,
          file_name: m.file_name,
          mime_type: m.mime_type,
          original_size: m.original_size,
          last_accessed_at: m.last_accessed_at,
          created_at: m.created_at,
          e2ee_mode: m.e2ee_mode || 'server',
          client_wrap_meta: m.client_wrap_meta || null,
          protection_status: m.health_status === 'healthy' ? 'protected' : 'syncing',
        })),
        repairLogs: [],
        summary: {
          storageUsedBytes,
          storageQuotaBytes: r2QuotaBytes,
          storageUsagePct,
          devicePoolBytes,
          desktopNodesOnline: onlineDesktopCount,
          mobileNodesOnline: onlineMobileCount,
          totalProtectedFiles: manifests.length,
          healthyFiles: healthyCount,
          protectionHealthPct,
        },
      });
    }

    const repairLogs = db
      .prepare('SELECT * FROM mesh_repair_logs WHERE org_id = ? ORDER BY created_at DESC LIMIT 15')
      .all(orgId)
      .map((r) => ({ ...r, detail: parseJson(r.detail_json, {}) }));

    res.json({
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
        degradedManifests: manifests.filter((m) => m.health_status === 'degraded').length,
        criticalManifests: manifests.filter((m) => m.health_status === 'critical').length,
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
    });
  });

  router.post('/nodes/register', requireNonGuest, (req, res) => {
    const orgId = activeOrgFor(req.user);
    const platformOps = isPlatformOperator(req);
    const { device_name, platform = 'desktop', allocated_gb = 64, endpoint_hint = '', user_id = null } = req.body || {};
    if (!String(device_name || '').trim()) {
      return res.status(400).json({ error: 'Tên thiết bị không được trống' });
    }
    const validPlatform =
      platformOps && platform === 'cloudflare_r2'
        ? 'cloudflare_r2'
        : ['desktop', 'mobile'].includes(platform)
        ? platform
        : 'desktop';
    const id = `node-${validPlatform.slice(0, 4)}-${uuid().slice(0, 6)}`;
    const now = new Date().toISOString();
    const allocatedBytes = Math.max(1, Number(allocated_gb) || 32) * 1024 * 1024 * 1024;
    const hint =
      String(endpoint_hint || '').trim() ||
      (validPlatform === 'desktop'
        ? 'tauri://local-mesh-lan'
        : validPlatform === 'mobile'
        ? 'mobile://encrypted-app-vault'
        : 'r2://edge-buffer');

    const targetUserId =
      user_id && (hasPermission(db, req.user, '*') || req.user.role_key === 'admin' || req.user.role_key === 'manager')
        ? String(user_id)
        : req.user.id;

    db.prepare(
      `INSERT INTO storage_nodes (id, org_id, user_id, device_name, platform, allocated_bytes, used_bytes, status, endpoint_hint, last_seen_at, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(id, orgId, targetUserId, String(device_name).trim(), validPlatform, allocatedBytes, 0, 'online', hint, now, now);

    const created = db.prepare('SELECT * FROM storage_nodes WHERE id = ?').get(id);
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'mesh.node_register',
      target_type: 'storage_node',
      target_id: id,
      detail: { device_name, platform: validPlatform, user_id: targetUserId },
    });
    broadcast('mesh:updated', { orgId }, null, { orgId });
    if (!platformOps) {
      const { endpoint_hint: _eh, audit_status: _as, ...sanitized } = created;
      return res.status(201).json(sanitized);
    }
    res.status(201).json(created);
  });

  router.patch('/nodes/:id', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const existing = db.prepare('SELECT * FROM storage_nodes WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy thiết bị lưu trữ' });
    if ((existing.org_id || 'org-ekotech') !== orgId) {
      return res.status(403).json({ error: 'Thiết bị không thuộc công ty hiện tại' });
    }
    const { status, allocated_gb, device_name } = req.body || {};
    const nextStatus = status === 'offline' ? 'offline' : status === 'online' ? 'online' : existing.status;
    const nextAllocated = allocated_gb !== undefined ? Math.max(1, Number(allocated_gb)) * 1024 * 1024 * 1024 : existing.allocated_bytes;
    const nextName = typeof device_name === 'string' && device_name.trim() ? device_name.trim() : existing.device_name;
    const now = new Date().toISOString();

    db.prepare('UPDATE storage_nodes SET status = ?, allocated_bytes = ?, device_name = ?, last_seen_at = ? WHERE id = ?').run(
      nextStatus,
      nextAllocated,
      nextName,
      now,
      existing.id,
    );
    const updated = db.prepare('SELECT * FROM storage_nodes WHERE id = ?').get(existing.id);
    broadcast('mesh:updated', { orgId: existing.org_id }, null, { orgId: existing.org_id || 'org-ekotech' });
    res.json(updated);
  });

  router.post('/nodes/:id/heartbeat', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const existing = db.prepare('SELECT * FROM storage_nodes WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy thiết bị lưu trữ' });
    if ((existing.org_id || 'org-ekotech') !== orgId) {
      return res.status(403).json({ error: 'Thiết bị không thuộc công ty hiện tại' });
    }
    const now = new Date().toISOString();
    const freeBytes = req.body?.free_disk_bytes !== undefined ? Math.max(0, Number(req.body.free_disk_bytes)) : Number(existing.free_disk_bytes || 0);
    const charging = req.body?.battery_charging !== undefined ? (req.body.battery_charging ? 1 : 0) : Number(existing.battery_charging ?? 1);
    const wifi = req.body?.wifi_connected !== undefined ? (req.body.wifi_connected ? 1 : 0) : Number(existing.wifi_connected ?? 1);

    db.prepare(
      'UPDATE storage_nodes SET status = ?, free_disk_bytes = ?, battery_charging = ?, wifi_connected = ?, last_seen_at = ?, decommissioned_at = NULL WHERE id = ?',
    ).run('online', freeBytes, charging, wifi, now, existing.id);

    res.json(db.prepare('SELECT * FROM storage_nodes WHERE id = ?').get(existing.id));
  });

  router.post('/nodes/:id/decommission', requireNonGuest, async (req, res) => {
    const orgId = getUserOrgId(req);
    const existing = db.prepare('SELECT * FROM storage_nodes WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy thiết bị lưu trữ' });
    if ((existing.org_id || 'org-ekotech') !== orgId) {
      return res.status(403).json({ error: 'Thiết bị không thuộc công ty hiện tại' });
    }
    if (existing.platform === 'cloudflare_r2') {
      return res.status(400).json({ error: 'Không thể gỡ nút đệm mặc định của công ty' });
    }

    const now = new Date().toISOString();
    db.prepare("UPDATE storage_nodes SET status = 'offline', decommissioned_at = ?, used_bytes = 0 WHERE id = ?").run(
      now,
      existing.id,
    );

    const healRes = await healOrgMesh(db, orgId, broadcast);

    const nodeDir = path.join(MESH_NODES_DIR, existing.id);
    try {
      fs.rmSync(nodeDir, { recursive: true, force: true });
    } catch {}

    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'mesh.node_decommission',
      target_type: 'storage_node',
      target_id: existing.id,
      detail: { device_name: existing.device_name, ...healRes },
    });
    broadcast('mesh:updated', { orgId }, null, { orgId });
    if (!hasPlatformOpsHeader(req)) {
      return res.json({ ok: true, node_id: existing.id, migrated: true });
    }
    res.json({ ok: true, node_id: existing.id, ...healRes });
  });

  router.delete('/nodes/:id', requireNonGuest, (req, res) => {
    const orgId = getUserOrgId(req);
    const existing = db.prepare('SELECT * FROM storage_nodes WHERE id = ?').get(req.params.id);
    if (!existing) return res.status(404).json({ error: 'Không tìm thấy thiết bị' });
    if ((existing.org_id || 'org-ekotech') !== orgId) {
      return res.status(403).json({ error: 'Thiết bị không thuộc công ty hiện tại' });
    }
    if (existing.platform === 'cloudflare_r2') {
      return res.status(400).json({ error: 'Không thể xóa nút đệm mặc định' });
    }
    db.prepare('DELETE FROM storage_nodes WHERE id = ?').run(existing.id);
    broadcast('mesh:updated', { orgId: existing.org_id }, null, { orgId: existing.org_id || 'org-ekotech' });
    res.json({ ok: true });
  });

  router.post('/r2-config', requirePlatformOperator, (req, res) => {
    const orgId = activeOrgFor(req.user);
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
    writeAudit(db, { actor_id: req.user.id, org_id: orgId, action: 'mesh.r2_config_update', target_type: 'r2_config', target_id: orgId });
    broadcast('mesh:updated', { orgId }, null, { orgId });
    res.json(sanitizeR2Config(updated, orgId));
  });

  router.post('/presign', requirePlatformOperator, (req, res) => {
    const orgId = activeOrgFor(req.user);
    const { shard_hash, method = 'PUT', expires_sec = 900 } = req.body || {};
    const cleanHash = String(shard_hash || '').replace(/[^a-zA-Z0-9._-]/g, '');
    if (!cleanHash) return res.status(400).json({ error: 'Thiếu mã mảnh shard_hash' });
    const r2Row = db.prepare('SELECT * FROM r2_buffer_configs WHERE org_id = ?').get(orgId);
    const presigned = createPresignedR2Url({
      db,
      method,
      r2Config: r2Row,
      orgId,
      objectKey: `shards/${cleanHash}.shard`,
      expiresSec: Math.min(3600, Math.max(60, Number(expires_sec) || 900)),
    });
    res.json(presigned);
  });

  router.post('/encrypt-upload', requireNonGuest, async (req, res) => {
    try {
      const orgId = activeOrgFor(req.user);
      const { file_name, mime_type = 'application/octet-stream', content_base64, scheme = 'auto' } = req.body || {};
      if (!String(file_name || '').trim() || typeof content_base64 !== 'string') {
        return res.status(400).json({ error: 'Thiếu file_name hoặc dữ liệu content_base64' });
      }
      const buffer = Buffer.from(content_base64, 'base64');
      const manifestRow = await encryptAndShardBuffer(db, {
        orgId,
        ownerId: req.user.id,
        fileName: String(file_name).trim(),
        mimeType: String(mime_type),
        buffer,
        scheme: ['auto', 'rs22', 'rs42'].includes(scheme) ? scheme : 'auto',
      });

      // Safe LRU eviction only if org exceeds 50GB Hot/Transit threshold
      await evictSyncedR2Buffers(db, orgId, { respectQuota: true });

      writeAudit(db, {
        actor_id: req.user.id,
        org_id: orgId,
        action: 'mesh.encrypt_upload',
        target_type: 'mesh_manifest',
        target_id: manifestRow.id,
        detail: {
          file_name: manifestRow.file_name,
          original_size: manifestRow.original_size,
          redundancy_mode: manifestRow.redundancy_mode,
        },
      });
      broadcast('mesh:updated', { orgId }, null, { orgId });
      if (!hasPlatformOpsHeader(req)) {
        return res.status(201).json({
          id: manifestRow.id,
          org_id: manifestRow.org_id,
          owner_id: manifestRow.owner_id,
          file_name: manifestRow.file_name,
          mime_type: manifestRow.mime_type,
          original_size: manifestRow.original_size,
          created_at: manifestRow.created_at,
          protection_status: 'protected',
        });
      }
      res.status(201).json({
        ...manifestRow,
        shards: parseJson(manifestRow.shards_json, []),
      });
    } catch (err) {
      res.status(500).json({ error: err?.message || 'Lỗi mã hóa và phân mảnh file' });
    }
  });

  router.get('/manifests/:id/reconstruct', requireAuth, async (req, res) => {
    try {
      const orgId = getUserOrgId(req);
      const row = db.prepare('SELECT * FROM mesh_manifests WHERE id = ?').get(req.params.id);
      if (!row) return res.status(404).json({ error: 'Không tìm thấy manifest file mã hóa' });
      if ((row.org_id || 'org-ekotech') !== orgId) {
        return res.status(403).json({ error: 'Tệp mã hóa không thuộc công ty hiện tại' });
      }
      const { buffer, sourcesUsed } = await reconstructFromShards(db, row);
      db.prepare('UPDATE mesh_manifests SET last_accessed_at = ? WHERE id = ?').run(new Date().toISOString(), row.id);

      res.setHeader('Content-Type', row.mime_type || 'application/octet-stream');
      res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(row.file_name)}`);
      if (hasPlatformOpsHeader(req)) {
        res.setHeader('X-Mesh-Reconstructed-From', sourcesUsed.join(', '));
        res.setHeader('X-Mesh-Verified', row.original_sha256);
      }
      res.send(buffer);
    } catch (err) {
      res.status(503).json({ error: err?.message || 'Không thể tái tạo file từ các mảnh hiện có' });
    }
  });

  router.post('/manifests/:id/hydrate', requirePlatformOperator, async (req, res) => {
    try {
      const orgId = getUserOrgId(req);
      const row = db.prepare('SELECT * FROM mesh_manifests WHERE id = ?').get(req.params.id);
      if (!row) return res.status(404).json({ error: 'Không tìm thấy manifest' });
      if ((row.org_id || 'org-ekotech') !== orgId) {
        return res.status(403).json({ error: 'Tệp mã hóa không thuộc công ty hiện tại' });
      }
      const result = await hydrateManifestToR2(db, row);
      broadcast('mesh:updated', { orgId }, null, { orgId });
      res.json(result);
    } catch (err) {
      res.status(503).json({ error: err?.message || 'Không thể nạp lại tệp lên bộ đệm nóng' });
    }
  });

  router.post('/r2-evict', requirePlatformOperator, async (req, res) => {
    const orgId = activeOrgFor(req.user);
    const respectQuota = Boolean(req.body?.respect_quota);
    const result = await evictSyncedR2Buffers(db, orgId, { respectQuota });
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'mesh.r2_evict',
      target_type: 'r2_config',
      target_id: orgId,
      detail: result,
    });
    broadcast('mesh:updated', { orgId }, null, { orgId });
    res.json(result);
  });

  router.post('/heal', requirePlatformOperator, async (req, res) => {
    const orgId = activeOrgFor(req.user);
    const result = await healOrgMesh(db, orgId, broadcast);
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'mesh.self_heal',
      target_type: 'organization',
      target_id: orgId,
      detail: result,
    });
    res.json(result);
  });

  router.post('/audit-proof', requirePlatformOperator, async (req, res) => {
    const orgId = activeOrgFor(req.user);
    const result = await runProofOfStorageAudit(db, orgId, broadcast);
    writeAudit(db, {
      actor_id: req.user.id,
      org_id: orgId,
      action: 'mesh.proof_of_storage',
      target_type: 'organization',
      target_id: orgId,
      detail: result,
    });
    res.json(result);
  });

  // Real Device Shard Sync Agent Endpoints (Desktop disk + Mobile/Web OPFS/IndexedDB)
  function authorizeNodeAccess(req, nodeId) {
    const orgId = activeOrgFor(req.user);
    const node = db.prepare('SELECT * FROM storage_nodes WHERE id = ? AND org_id = ?').get(nodeId, orgId);
    if (!node || node.decommissioned_at) return { errorStatus: 404, error: 'Không tìm thấy node thiết bị' };
    if (node.user_id !== req.user.id && !hasPermission(db, req.user, '*')) {
      return { errorStatus: 403, error: 'Thiết bị này thuộc nhân sự khác' };
    }
    return { orgId, node };
  }

  router.get('/nodes/:nodeId/pending-shards', requireAuth, (req, res) => {
    const authRes = authorizeNodeAccess(req, req.params.nodeId);
    if (authRes.error) return res.status(authRes.errorStatus).json({ error: authRes.error });
    const { orgId, node } = authRes;
    db.prepare("UPDATE storage_nodes SET status = 'online', last_seen_at = ? WHERE id = ?").run(
      new Date().toISOString(),
      node.id,
    );

    const manifests = db.prepare('SELECT id, file_name, shards_json FROM mesh_manifests WHERE org_id = ? ORDER BY created_at DESC LIMIT 80').all(orgId);
    const pending = [];
    for (const m of manifests) {
      const shards = parseJson(m.shards_json, []);
      for (const p of shards) {
        if (Array.isArray(p.node_ids) && p.node_ids.includes(node.id) && !p.device_pinned) {
          pending.push({
            manifest_id: m.id,
            file_name: m.file_name,
            shard_id: p.hash,
            index: p.index,
            role: p.role,
            sha256: p.hash,
            size_bytes: Number(p.size_bytes || 0),
          });
        }
      }
    }
    res.json({ node_id: node.id, pending, total_pending: pending.length });
  });

  router.get('/nodes/:nodeId/shards/:shardId/payload', requireAuth, (req, res) => {
    const authRes = authorizeNodeAccess(req, req.params.nodeId);
    if (authRes.error) return res.status(authRes.errorStatus).json({ error: authRes.error });
    const shardId = String(req.params.shardId || '').trim();
    if (!/^[a-f0-9]{64}$/i.test(shardId)) {
      return res.status(400).json({ error: 'Mã mảnh SHA-256 không hợp lệ' });
    }
    const localPath = path.join(MESH_NODES_DIR, authRes.node.id, `${shardId}.shard`);
    if (!fs.existsSync(localPath)) {
      return res.status(404).json({ error: 'Chưa tìm thấy dữ liệu mảnh trên bộ đệm truyền dẫn' });
    }
    const buf = fs.readFileSync(localPath);
    res.setHeader('Content-Type', 'application/octet-stream');
    res.setHeader('X-Shard-Sha256', shardId);
    res.send(buf);
  });

  router.post('/nodes/:nodeId/shards/:shardId/ack', requireAuth, async (req, res) => {
    const authRes = authorizeNodeAccess(req, req.params.nodeId);
    if (authRes.error) return res.status(authRes.errorStatus).json({ error: authRes.error });
    const { orgId, node } = authRes;
    const shardId = String(req.params.shardId || '').trim().toLowerCase();
    const submittedHash = String(req.body?.sha256 || '').trim().toLowerCase();
    if (!/^[a-f0-9]{64}$/.test(shardId) || submittedHash !== shardId) {
      return res.status(400).json({ error: 'SHA-256 xác nhận không khớp với mảnh được giao' });
    }

    const nowIso = new Date().toISOString();
    const manifests = db.prepare('SELECT * FROM mesh_manifests WHERE org_id = ?').all(orgId);
    let matched = false;
    let newlyPinnedBytes = 0;

    for (const m of manifests) {
      const shards = parseJson(m.shards_json, []);
      let changed = false;
      for (const p of shards) {
        if (String(p.hash || '').toLowerCase() === shardId) {
          if (!Array.isArray(p.node_ids)) p.node_ids = [];
          if (!p.node_ids.includes(node.id)) p.node_ids.push(node.id);
          if (!p.device_pinned) newlyPinnedBytes += Number(p.size_bytes || 0);
          p.device_pinned = true;
          p.pinned_node_id = node.id;
          p.pinned_at = nowIso;
          changed = true;
          matched = true;
        }
      }
      if (changed) {
        db.prepare('UPDATE mesh_manifests SET shards_json = ? WHERE id = ?').run(JSON.stringify(shards), m.id);
      }
    }

    if (!matched) {
      return res.status(404).json({ error: 'Không tìm thấy mảnh tương ứng trong tổ chức' });
    }

    db.prepare('UPDATE storage_nodes SET status = ?, last_seen_at = ? WHERE id = ?').run('online', nowIso, node.id);
    const evictedR2 = await evictSyncedR2Buffers(db, orgId, { respectQuota: false });
    broadcast('mesh:updated', { orgId }, null, { orgId });
    res.json({ ok: true, device_pinned: true, newly_pinned_bytes: newlyPinnedBytes, evicted_r2: evictedR2 });
  });

  router.post('/nodes/:nodeId/shards/:shardId/upload', requireAuth, (req, res) => {
    const authRes = authorizeNodeAccess(req, req.params.nodeId);
    if (authRes.error) return res.status(authRes.errorStatus).json({ error: authRes.error });
    const shardId = String(req.params.shardId || '').trim().toLowerCase();
    const b64 = String(req.body?.content_base64 || '');
    if (!/^[a-f0-9]{64}$/.test(shardId) || !b64) {
      return res.status(400).json({ error: 'Thiếu dữ liệu mảnh tải lên' });
    }
    const buf = Buffer.from(b64, 'base64');
    const actualHash = crypto.createHash('sha256').update(buf).digest('hex');
    if (actualHash !== shardId) {
      return res.status(400).json({ error: 'SHA-256 dữ liệu mảnh không hợp lệ' });
    }
    const nodeDir = path.join(MESH_NODES_DIR, authRes.node.id);
    fs.mkdirSync(nodeDir, { recursive: true });
    fs.writeFileSync(path.join(nodeDir, `${shardId}.shard`), buf);
    db.prepare('UPDATE storage_nodes SET status = ?, last_seen_at = ? WHERE id = ?').run(
      'online',
      new Date().toISOString(),
      authRes.node.id,
    );
    res.json({ ok: true, sha256: actualHash, size_bytes: buf.length });
  });

  // Client-Side Zero-Knowledge E2EE + GF(256) RS(2,2) Shard Upload (server only stores opaque cipher shards)
  router.post('/e2ee-upload', requireNonGuest, async (req, res) => {
    try {
      const orgId = activeOrgFor(req.user);
      const {
        file_name,
        mime_type = 'application/octet-stream',
        original_size = 0,
        original_sha256,
        client_wrap_meta,
        shards,
      } = req.body || {};

      if (!String(file_name || '').trim() || !original_sha256 || !client_wrap_meta || !Array.isArray(shards) || shards.length < 4) {
        return res.status(400).json({ error: 'Thiếu dữ liệu shard E2EE hoặc metadata mã hóa phía máy khách' });
      }
      if ('passphrase' in (client_wrap_meta || {}) || 'file_dek' in (client_wrap_meta || {}) || 'raw_key' in (client_wrap_meta || {})) {
        return res.status(400).json({ error: 'Zero-Knowledge violation: không được gửi khóa thô hoặc passphrase lên máy chủ' });
      }

      const manifestId = `e2ee-${uuid().slice(0, 8)}`;
      const now = new Date().toISOString();
      const onlineNodes = db
        .prepare("SELECT * FROM storage_nodes WHERE org_id = ? AND status = 'online' AND platform IN ('desktop','mobile') ORDER BY used_bytes ASC")
        .all(orgId);
      const r2Config = db.prepare('SELECT * FROM r2_buffer_configs WHERE org_id = ?').get(orgId) || null;

      const placements = [];
      for (let i = 0; i < shards.length; i++) {
        const s = shards[i] || {};
        const b64 = typeof s.content_base64 === 'string' ? s.content_base64 : s.data_base64;
        if (typeof b64 !== 'string' || typeof s.sha256 !== 'string') {
          return res.status(400).json({ error: `Shard #${i} không hợp lệ` });
        }
        const buf = Buffer.from(b64, 'base64');
        const actualHash = sha256Hex(buf);
        if (actualHash !== s.sha256) {
          return res.status(400).json({ error: `Checksum shard #${i} không khớp` });
        }
        const shardId = `sh-${uuid().slice(0, 8)}`;
        const targetNode = onlineNodes.length > 0 ? onlineNodes[i % onlineNodes.length] : null;
        if (targetNode) {
          const nodeDir = path.join(MESH_NODES_DIR, targetNode.id);
          fs.mkdirSync(nodeDir, { recursive: true });
          fs.writeFileSync(path.join(nodeDir, `${shardId}.shard`), buf);
          db.prepare('UPDATE storage_nodes SET used_bytes = used_bytes + ?, last_seen_at = ? WHERE id = ?').run(buf.length, now, targetNode.id);
        }
        await putShardToR2(r2Config, actualHash, buf, { db, orgId });
        placements.push({
          shard_id: shardId,
          index: Number(s.index ?? i),
          role: s.role === 'parity' || i >= 2 ? 'parity' : 'data',
          label: s.label || (i < 2 ? `D${i}` : `P${i - 2}`),
          node_id: targetNode ? targetNode.id : 'r2-edge-buffer',
          user_id: targetNode ? targetNode.user_id : req.user.id,
          platform: targetNode ? targetNode.platform : 'cloudflare_r2',
          size: buf.length,
          hash: actualHash,
          sync_state: 'synced',
        });
      }

      const r2ExpiresAt = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
      const keyEnvelopeJson = JSON.stringify({
        alg: 'CLIENT-ZK-AES256GCM-RS22',
        iv_hex: String(client_wrap_meta.file_iv_hex || client_wrap_meta.data_iv_hex || ''),
        e2ee_mode: 'client_zk',
      });
      db.prepare(
        `INSERT INTO mesh_manifests (
          id, org_id, owner_id, file_name, mime_type, original_size, original_sha256,
          cipher, k_required, n_total, redundancy_mode, key_envelope_json,
          shards_json, r2_buffer_status, r2_expires_at, last_accessed_at,
          health_status, anti_affinity_ok, org_key_version, e2ee_mode, client_wrap_meta_json, created_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(
        manifestId,
        orgId,
        req.user.id,
        String(file_name).trim(),
        String(mime_type),
        Number(original_size) || 0,
        String(original_sha256),
        'CLIENT-ZK-AES256GCM-RS22',
        2,
        shards.length,
        'rs22',
        keyEnvelopeJson,
        JSON.stringify(placements),
        'buffered',
        r2ExpiresAt,
        now,
        'healthy',
        onlineNodes.length >= 2 ? 1 : 0,
        Number(client_wrap_meta.version || 1),
        'client_zk',
        JSON.stringify(client_wrap_meta),
        now,
      );

      writeAudit(db, {
        actor_id: req.user.id,
        org_id: orgId,
        action: 'mesh.e2ee_upload',
        target_type: 'mesh_manifest',
        target_id: manifestId,
        detail: { file_name: String(file_name).trim(), original_size: Number(original_size) || 0, e2ee_mode: 'client_zk' },
      });
      broadcast('mesh:updated', { orgId }, null, { orgId });

      return res.status(201).json({
        manifest: {
          id: manifestId,
          org_id: orgId,
          owner_id: req.user.id,
          file_name: String(file_name).trim(),
          mime_type: String(mime_type),
          original_size: Number(original_size) || 0,
          original_sha256: String(original_sha256),
          cipher: 'CLIENT-ZK-AES256GCM-RS22',
          k_required: 2,
          n_total: shards.length,
          redundancy_mode: 'rs22',
          e2ee_mode: 'client_zk',
          client_wrap_meta,
          shards: placements,
          health_status: 'healthy',
          protection_status: 'protected',
          created_at: now,
        },
      });
    } catch (err) {
      return res.status(500).json({ error: err.message || 'Lỗi tải tệp E2EE Zero-Knowledge' });
    }
  });

  // Download opaque client_zk shards so end-user browser/app verifies & decrypts locally
  router.get('/e2ee/:id/shards', requireAuth, async (req, res) => {
    const orgId = activeOrgFor(req.user);
    const row = db.prepare('SELECT * FROM mesh_manifests WHERE id = ?').get(req.params.id);
    if (!row || (row.org_id || 'org-ekotech') !== orgId) {
      return res.status(404).json({ error: 'Không tìm thấy tệp mã hóa Zero-Knowledge' });
    }
    if ((row.e2ee_mode || 'server') !== 'client_zk') {
      return res.status(400).json({ error: 'Tệp này không ở chế độ Client-Side Zero-Knowledge E2EE' });
    }
    const r2Config = db.prepare('SELECT * FROM r2_buffer_configs WHERE org_id = ?').get(orgId) || null;
    const placements = parseJson(row.shards_json, []);
    const collected = [];
    for (const p of placements) {
      let buf = null;
      if (p.node_id && p.node_id !== 'r2-edge-buffer') {
        const localPath = path.join(MESH_NODES_DIR, p.node_id, `${p.shard_id}.shard`);
        if (fs.existsSync(localPath)) {
          const candidate = fs.readFileSync(localPath);
          if (sha256Hex(candidate) === p.hash) buf = candidate;
        }
      }
      if (!buf && p.hash) {
        const r2Buf = await getShardFromR2(r2Config, p.hash, { db, orgId });
        if (r2Buf && sha256Hex(r2Buf) === p.hash) buf = r2Buf;
      }
      if (buf) {
        const b64 = buf.toString('base64');
        collected.push({
          index: Number(p.index),
          role: p.role || 'data',
          label: p.label || `S${p.index}`,
          sha256: p.hash,
          content_base64: b64,
          data_base64: b64,
        });
      }
    }
    if (collected.length < Number(row.k_required || 2)) {
      return res.status(503).json({ error: `Không đủ phân mảnh (${collected.length}/${row.k_required || 2}) để phục hồi tệp` });
    }
    res.json({
      manifest_id: row.id,
      file_name: row.file_name,
      mime_type: row.mime_type,
      original_size: Number(row.original_size || 0),
      original_sha256: row.original_sha256,
      client_wrap_meta: parseJson(row.client_wrap_meta_json, null),
      shards: collected,
    });
  });

  return router;
}
