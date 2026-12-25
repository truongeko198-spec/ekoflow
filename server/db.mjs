import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_ROLES, hashPassword, hasPermission, sanitizeUser, writeAudit } from './auth.mjs';
import { decryptField, encryptField } from './cryptoVault.mjs';
import { randomBytes } from 'node:crypto';
import { generateEkoTechBannerPng, getCloudStats, ingestBufferAsFile } from './cloud.mjs';
import { evaluateWorkflowGraph, compileLegacyStepsToGraph } from './utils/workflowEngine.mjs';
import { FREE_STORAGE_QUOTA_BYTES, getPlanStorageQuotaBytes } from './utils/planConfig.mjs';
import { filterVisibleTasks } from './utils/taskAccess.mjs';
import { baseAccessLevel } from './utils/baseAccess.mjs';
import { installSqlTiming } from './utils/runtimeMetrics.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DATA_ROOT = process.env.EKOFLOW_DATA_ROOT
  ? path.resolve(process.env.EKOFLOW_DATA_ROOT)
  : __dirname;
export const DATA_DIR = path.join(DATA_ROOT, 'data');
export const UPLOADS_DIR = path.join(DATA_ROOT, 'uploads');

fs.mkdirSync(DATA_DIR, { recursive: true });
fs.mkdirSync(UPLOADS_DIR, { recursive: true });

export const DB_PATH = process.env.EKOFLOW_DB_PATH
  ? path.resolve(process.env.EKOFLOW_DB_PATH)
  : path.join(DATA_DIR, 'ekoflow-v2.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
installSqlTiming();
export const db = new DatabaseSync(DB_PATH);

db.exec(`
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  PRAGMA synchronous = NORMAL;
  PRAGMA busy_timeout = 5000;
  PRAGMA cache_size = -32000;
  PRAGMA temp_store = MEMORY;

  CREATE TABLE IF NOT EXISTS users (
    id TEXT PRIMARY KEY,
    email TEXT UNIQUE NOT NULL,
    password_hash TEXT NOT NULL,
    role_key TEXT NOT NULL DEFAULT 'member',
    name TEXT NOT NULL,
    role TEXT NOT NULL,
    department TEXT NOT NULL,
    avatar_initials TEXT NOT NULL,
    avatar_color TEXT NOT NULL,
    vibe_emoji TEXT NOT NULL DEFAULT '⚡',
    vibe_text TEXT NOT NULL DEFAULT 'Sẵn sàng',
    status TEXT NOT NULL DEFAULT 'online',
    xp INTEGER NOT NULL DEFAULT 100,
    active INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS sessions (
    token TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS role_permissions (
    role_key TEXT PRIMARY KEY,
    label TEXT NOT NULL,
    permissions_json TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS audit_logs (
    id TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL,
    action TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT,
    detail_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS cloud_folders (
    id TEXT PRIMARY KEY,
    parent_id TEXT,
    name TEXT NOT NULL,
    visibility TEXT NOT NULL DEFAULT 'team',
    owner_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS cloud_chunks (
    hash TEXT PRIMARY KEY,
    size_bytes INTEGER NOT NULL,
    ref_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS cloud_files (
    id TEXT PRIMARY KEY,
    folder_id TEXT NOT NULL,
    name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    current_version_id TEXT NOT NULL,
    current_version_num INTEGER NOT NULL DEFAULT 1,
    full_hash TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    starred INTEGER NOT NULL DEFAULT 0,
    trashed INTEGER NOT NULL DEFAULT 0,
    visibility TEXT NOT NULL DEFAULT 'team',
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS cloud_file_versions (
    id TEXT PRIMARY KEY,
    file_id TEXT NOT NULL,
    version_num INTEGER NOT NULL,
    size_bytes INTEGER NOT NULL,
    chunk_size INTEGER NOT NULL,
    chunk_hashes_json TEXT NOT NULL,
    full_hash TEXT NOT NULL,
    editor_id TEXT NOT NULL,
    change_note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS cloud_upload_sessions (
    id TEXT PRIMARY KEY,
    file_id TEXT,
    folder_id TEXT NOT NULL,
    name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    chunk_size INTEGER NOT NULL,
    chunk_hashes_json TEXT NOT NULL,
    received_indices_json TEXT NOT NULL DEFAULT '[]',
    owner_id TEXT NOT NULL,
    change_note TEXT NOT NULL DEFAULT 'Tải lên',
    completed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS cloud_shares (
    token TEXT PRIMARY KEY,
    file_id TEXT NOT NULL,
    password_hash TEXT,
    expires_at TEXT,
    created_by TEXT NOT NULL,
    download_count INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS channels (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slug TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'channel',
    folder TEXT NOT NULL DEFAULT 'projects',
    visibility TEXT NOT NULL DEFAULT 'public',
    description TEXT NOT NULL DEFAULT '',
    icon TEXT NOT NULL DEFAULT 'hash',
    unread_count INTEGER NOT NULL DEFAULT 0,
    pinned_message_id TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS messages (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    sender_id TEXT NOT NULL,
    content TEXT NOT NULL DEFAULT '',
    reply_to_id TEXT,
    card_type TEXT,
    card_payload_json TEXT,
    attachments_json TEXT NOT NULL DEFAULT '[]',
    reactions_json TEXT NOT NULL DEFAULT '{}',
    is_pinned INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    edited_at TEXT
  );

  CREATE TABLE IF NOT EXISTS files (
    id TEXT PRIMARY KEY,
    original_name TEXT NOT NULL,
    stored_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    size_bytes INTEGER NOT NULL,
    category TEXT NOT NULL DEFAULT 'other',
    url TEXT NOT NULL,
    uploader_id TEXT NOT NULL,
    channel_id TEXT,
    compressed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  -- Channels that may open an uploaded chat file: the one it was sent in, plus
  -- any channel it was forwarded or re-sent to by someone who could open it.
  CREATE TABLE IF NOT EXISTS channel_invites (
    code TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    org_id TEXT NOT NULL,
    created_by TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    requires_approval INTEGER NOT NULL DEFAULT 0,
    max_uses INTEGER,
    use_count INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT,
    revoked_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_channel_invites_channel ON channel_invites(channel_id);
  CREATE TABLE IF NOT EXISTS channel_join_requests (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    invite_code TEXT,
    note TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    decided_by TEXT,
    decided_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_channel_join_requests_channel ON channel_join_requests(channel_id, status);
  CREATE TABLE IF NOT EXISTS file_channel_grants (
    stored_name TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    granted_by TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (stored_name, channel_id)
  );

  CREATE TABLE IF NOT EXISTS tasks (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'todo',
    priority TEXT NOT NULL DEFAULT 'medium',
    assignee_id TEXT,
    due_date TEXT,
    tags_json TEXT NOT NULL DEFAULT '[]',
    subtasks_json TEXT NOT NULL DEFAULT '[]',
    source_channel_id TEXT,
    source_message_id TEXT,
    estimate_hours REAL DEFAULT 2,
    position INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS docs (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    emoji TEXT NOT NULL DEFAULT '📄',
    category TEXT NOT NULL DEFAULT 'SOP',
    cover_gradient TEXT NOT NULL DEFAULT 'linear-gradient(135deg,#0052FF 0%,#0B1F5C 100%)',
    blocks_json TEXT NOT NULL DEFAULT '[]',
    author_id TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS approvals (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL DEFAULT 'expense',
    title TEXT NOT NULL,
    requester_id TEXT NOT NULL,
    amount_vnd INTEGER NOT NULL DEFAULT 0,
    date_range TEXT NOT NULL DEFAULT '',
    reason TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    decided_by TEXT,
    decided_at TEXT,
    channel_id TEXT,
    message_id TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS polls (
    id TEXT PRIMARY KEY,
    question TEXT NOT NULL,
    options_json TEXT NOT NULL DEFAULT '[]',
    anonymous INTEGER NOT NULL DEFAULT 0,
    multi_select INTEGER NOT NULL DEFAULT 0,
    creator_id TEXT NOT NULL,
    channel_id TEXT,
    message_id TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS standups (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    yesterday TEXT NOT NULL DEFAULT '',
    today TEXT NOT NULL DEFAULT '',
    blockers TEXT NOT NULL DEFAULT '',
    mood TEXT NOT NULL DEFAULT '🚀',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS checkins (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    mode TEXT NOT NULL DEFAULT 'onsite',
    mood TEXT NOT NULL DEFAULT '⚡',
    checked_in_at TEXT NOT NULL,
    checked_out_at TEXT,
    streak_days INTEGER NOT NULL DEFAULT 1
  );

  CREATE TABLE IF NOT EXISTS kudos (
    id TEXT PRIMARY KEY,
    from_user_id TEXT NOT NULL,
    to_user_id TEXT NOT NULL,
    badge TEXT NOT NULL DEFAULT 'Ship thần tốc',
    message TEXT NOT NULL,
    xp_amount INTEGER NOT NULL DEFAULT 25,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS deals (
    id TEXT PRIMARY KEY,
    brand_name TEXT NOT NULL,
    campaign_title TEXT NOT NULL,
    value_vnd INTEGER NOT NULL DEFAULT 0,
    stage TEXT NOT NULL DEFAULT 'lead',
    owner_id TEXT NOT NULL,
    koc_count INTEGER NOT NULL DEFAULT 10,
    deadline TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS okrs (
    id TEXT PRIMARY KEY,
    objective TEXT NOT NULL,
    owner_dept TEXT NOT NULL,
    quarter TEXT NOT NULL DEFAULT 'Q4 2026',
    key_results_json TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS okr_checkins (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    okr_id TEXT NOT NULL,
    kr_id TEXT,
    user_id TEXT NOT NULL,
    progress INTEGER NOT NULL DEFAULT 0,
    current_value REAL,
    confidence TEXT NOT NULL DEFAULT 'medium',
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS skills_config (
    key TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    slash_cmd TEXT NOT NULL,
    category TEXT NOT NULL,
    description TEXT NOT NULL,
    icon TEXT NOT NULL,
    accent TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    usage_count INTEGER NOT NULL DEFAULT 0
  );

  CREATE TABLE IF NOT EXISTS huddles (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    title TEXT NOT NULL,
    host_id TEXT NOT NULL,
    participants_json TEXT NOT NULL DEFAULT '[]',
    active INTEGER NOT NULL DEFAULT 1,
    started_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS reminders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    channel_id TEXT,
    text TEXT NOT NULL,
    remind_at TEXT NOT NULL,
    done INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS channel_members (
    channel_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    member_role TEXT NOT NULL DEFAULT 'member',
    muted INTEGER NOT NULL DEFAULT 0,
    pinned_chat INTEGER NOT NULL DEFAULT 0,
    joined_at TEXT NOT NULL,
    PRIMARY KEY (channel_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS message_reads (
    message_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    read_at TEXT NOT NULL,
    PRIMARY KEY (message_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS saved_messages (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    message_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    UNIQUE (user_id, message_id)
  );

  CREATE TABLE IF NOT EXISTS bot_settings (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS task_projects (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    code TEXT NOT NULL DEFAULT 'GEN',
    color TEXT NOT NULL DEFAULT '#0052FF',
    owner_id TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS task_comments (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    content TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS task_time_logs (
    id TEXT PRIMARY KEY,
    task_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    duration_minutes INTEGER NOT NULL DEFAULT 0,
    note TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS doc_revisions (
    id TEXT PRIMARY KEY,
    doc_id TEXT NOT NULL,
    version_num INTEGER NOT NULL,
    title TEXT NOT NULL,
    blocks_json TEXT NOT NULL,
    editor_id TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS emails (
    id TEXT PRIMARY KEY,
    thread_id TEXT NOT NULL,
    folder TEXT NOT NULL DEFAULT 'inbox',
    from_email TEXT NOT NULL,
    from_name TEXT NOT NULL,
    to_emails_json TEXT NOT NULL DEFAULT '[]',
    cc_emails_json TEXT NOT NULL DEFAULT '[]',
    subject TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    snippet TEXT NOT NULL DEFAULT '',
    labels_json TEXT NOT NULL DEFAULT '[]',
    cloud_files_json TEXT NOT NULL DEFAULT '[]',
    is_read INTEGER NOT NULL DEFAULT 0,
    is_starred INTEGER NOT NULL DEFAULT 0,
    priority TEXT NOT NULL DEFAULT 'normal',
    owner_user_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS spreadsheets (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    folder TEXT NOT NULL DEFAULT 'Tài chính & KPI',
    owner_id TEXT NOT NULL,
    tabs_json TEXT NOT NULL DEFAULT '[]',
    updated_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS base_tables (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT 'table',
    description TEXT NOT NULL DEFAULT '',
    fields_json TEXT NOT NULL DEFAULT '[]',
    owner_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS base_records (
    id TEXT PRIMARY KEY,
    table_id TEXT NOT NULL,
    values_json TEXT NOT NULL DEFAULT '{}',
    position INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS calendar_events (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    event_date TEXT NOT NULL,
    start_time TEXT NOT NULL DEFAULT '09:00',
    end_time TEXT NOT NULL DEFAULT '10:00',
    event_type TEXT NOT NULL DEFAULT 'meeting',
    room_or_link TEXT NOT NULL DEFAULT '',
    attendees_json TEXT NOT NULL DEFAULT '[]',
    creator_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS scheduled_messages (
    id TEXT PRIMARY KEY,
    channel_id TEXT NOT NULL,
    sender_id TEXT NOT NULL,
    content TEXT NOT NULL,
    send_at TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS organizations (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    org_code TEXT NOT NULL,
    plan TEXT NOT NULL DEFAULT 'Standard F3',
    storage_quota_bytes INTEGER NOT NULL DEFAULT 10737418240,
    api_quota_monthly INTEGER NOT NULL DEFAULT 10000,
    api_usage_count INTEGER NOT NULL DEFAULT 0,
    policies_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS departments (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    parent_id TEXT,
    manager_id TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS user_groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS user_group_members (
    group_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    PRIMARY KEY (group_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS mail_domains (
    id TEXT PRIMARY KEY,
    domain TEXT UNIQUE NOT NULL,
    is_primary INTEGER NOT NULL DEFAULT 0,
    mx_verified INTEGER NOT NULL DEFAULT 0,
    spf_verified INTEGER NOT NULL DEFAULT 0,
    dkim_verified INTEGER NOT NULL DEFAULT 0,
    dmarc_verified INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'pending',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS qr_login_challenges (
    id TEXT PRIMARY KEY,
    status TEXT NOT NULL DEFAULT 'pending',
    user_id TEXT,
    session_token TEXT,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS base_views (
    id TEXT PRIMARY KEY,
    table_id TEXT NOT NULL,
    name TEXT NOT NULL,
    view_type TEXT NOT NULL DEFAULT 'grid',
    config_json TEXT NOT NULL DEFAULT '{}',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS base_automations (
    id TEXT PRIMARY KEY,
    table_id TEXT NOT NULL,
    name TEXT NOT NULL,
    enabled INTEGER NOT NULL DEFAULT 1,
    trigger_json TEXT NOT NULL DEFAULT '{}',
    action_json TEXT NOT NULL DEFAULT '{}',
    last_run_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS organization_members (
    org_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role_key TEXT NOT NULL DEFAULT 'member',
    joined_at TEXT NOT NULL,
    PRIMARY KEY (org_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS storage_nodes (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    device_name TEXT NOT NULL,
    platform TEXT NOT NULL,
    allocated_bytes INTEGER NOT NULL,
    used_bytes INTEGER NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'online',
    endpoint_hint TEXT NOT NULL DEFAULT '',
    last_seen_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS mesh_manifests (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    owner_id TEXT NOT NULL,
    file_name TEXT NOT NULL,
    mime_type TEXT NOT NULL,
    original_size INTEGER NOT NULL,
    original_sha256 TEXT NOT NULL,
    cipher TEXT NOT NULL DEFAULT 'AES-256-GCM',
    k_required INTEGER NOT NULL DEFAULT 2,
    n_total INTEGER NOT NULL DEFAULT 4,
    key_envelope_json TEXT NOT NULL,
    shards_json TEXT NOT NULL,
    r2_buffer_status TEXT NOT NULL DEFAULT 'buffered',
    r2_expires_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS r2_buffer_configs (
    org_id TEXT PRIMARY KEY,
    account_id TEXT NOT NULL DEFAULT '',
    bucket TEXT NOT NULL DEFAULT 'ekoflow-edge-buffer',
    endpoint_url TEXT NOT NULL DEFAULT '',
    access_key_id TEXT NOT NULL DEFAULT '',
    secret_key_enc TEXT NOT NULL DEFAULT '',
    buffer_ttl_hours INTEGER NOT NULL DEFAULT 24,
    web_storage_mode TEXT NOT NULL DEFAULT 'read_only_redirect',
    quota_bytes INTEGER NOT NULL DEFAULT 53687091200,
    evict_threshold_pct INTEGER NOT NULL DEFAULT 80,
    adaptive_redundancy INTEGER NOT NULL DEFAULT 1,
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS mesh_repair_logs (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    action TEXT NOT NULL,
    manifests_checked INTEGER NOT NULL DEFAULT 0,
    manifests_healed INTEGER NOT NULL DEFAULT 0,
    shards_regenerated INTEGER NOT NULL DEFAULT 0,
    detail_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notifications (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    user_id TEXT NOT NULL,
    type TEXT NOT NULL,
    title TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    target_tab TEXT NOT NULL DEFAULT 'home',
    target_id TEXT,
    is_read INTEGER NOT NULL DEFAULT 0,
    urgent INTEGER NOT NULL DEFAULT 0,
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS push_subscriptions (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    user_id TEXT NOT NULL,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    user_agent TEXT NOT NULL DEFAULT '',
    device_label TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL,
    last_used_at TEXT
  );

  CREATE TABLE IF NOT EXISTS notification_preferences (
    user_id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    push_enabled INTEGER NOT NULL DEFAULT 1,
    sound_enabled INTEGER NOT NULL DEFAULT 1,
    desktop_enabled INTEGER NOT NULL DEFAULT 1,
    dnd_enabled INTEGER NOT NULL DEFAULT 0,
    dnd_start TEXT NOT NULL DEFAULT '22:00',
    dnd_end TEXT NOT NULL DEFAULT '07:00',
    mute_chat INTEGER NOT NULL DEFAULT 0,
    mute_tasks INTEGER NOT NULL DEFAULT 0,
    mute_calls INTEGER NOT NULL DEFAULT 0,
    mute_mail INTEGER NOT NULL DEFAULT 0,
    mute_approvals INTEGER NOT NULL DEFAULT 0,
    mute_calendar INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS notification_dedup (
    dedup_key TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS approval_workflows (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    name TEXT NOT NULL,
    type TEXT NOT NULL DEFAULT 'expense',
    description TEXT NOT NULL DEFAULT '',
    min_amount_vnd INTEGER NOT NULL DEFAULT 0,
    max_amount_vnd INTEGER,
    steps_json TEXT NOT NULL DEFAULT '[]',
    form_schema_json TEXT NOT NULL DEFAULT '[]',
    active INTEGER NOT NULL DEFAULT 1,
    created_by TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS approval_steps (
    id TEXT PRIMARY KEY,
    approval_id TEXT NOT NULL,
    step_order INTEGER NOT NULL,
    step_name TEXT NOT NULL,
    approver_role TEXT,
    approver_id TEXT,
    status TEXT NOT NULL DEFAULT 'pending',
    decided_by TEXT,
    comment TEXT NOT NULL DEFAULT '',
    decided_at TEXT
  );

  CREATE TABLE IF NOT EXISTS approval_comments (
    id TEXT PRIMARY KEY,
    approval_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    content TEXT NOT NULL,
    attachments_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS leave_balances (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    user_id TEXT NOT NULL,
    year INTEGER NOT NULL,
    annual_total REAL NOT NULL DEFAULT 12,
    annual_used REAL NOT NULL DEFAULT 0,
    sick_total REAL NOT NULL DEFAULT 5,
    sick_used REAL NOT NULL DEFAULT 0,
    unpaid_used REAL NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    UNIQUE (org_id, user_id, year)
  );

  CREATE TABLE IF NOT EXISTS work_shifts (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    name TEXT NOT NULL,
    start_time TEXT NOT NULL,
    end_time TEXT NOT NULL,
    grace_minutes INTEGER NOT NULL DEFAULT 10,
    lunch_minutes INTEGER NOT NULL DEFAULT 60,
    is_default INTEGER NOT NULL DEFAULT 0,
    is_flexible INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS base_automation_logs (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    automation_id TEXT NOT NULL,
    table_id TEXT NOT NULL,
    record_id TEXT,
    status TEXT NOT NULL DEFAULT 'success',
    detail_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS task_sprints (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    project_id TEXT NOT NULL,
    name TEXT NOT NULL,
    goal TEXT NOT NULL DEFAULT '',
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'planned',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS task_dependencies (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    task_id TEXT NOT NULL,
    depends_on_task_id TEXT NOT NULL,
    dep_type TEXT NOT NULL DEFAULT 'blocks',
    created_at TEXT NOT NULL,
    UNIQUE (task_id, depends_on_task_id)
  );

  CREATE TABLE IF NOT EXISTS channel_topics (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    channel_id TEXT NOT NULL,
    title TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT '💬',
    color TEXT NOT NULL DEFAULT '#0052FF',
    is_closed INTEGER NOT NULL DEFAULT 0,
    is_pinned INTEGER NOT NULL DEFAULT 0,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS email_templates (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    name TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'Chung',
    subject TEXT NOT NULL,
    body TEXT NOT NULL DEFAULT '',
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS calendar_rsvps (
    id TEXT PRIMARY KEY,
    event_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    note TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL,
    UNIQUE (event_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS doc_permissions (
    id TEXT PRIMARY KEY,
    doc_id TEXT NOT NULL,
    subject_type TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    access_level TEXT NOT NULL DEFAULT 'view',
    created_at TEXT NOT NULL,
    UNIQUE (doc_id, subject_type, subject_id)
  );

  CREATE TABLE IF NOT EXISTS sheet_permissions (
    id TEXT PRIMARY KEY,
    sheet_id TEXT NOT NULL,
    subject_type TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    access_level TEXT NOT NULL DEFAULT 'view',
    created_at TEXT NOT NULL,
    UNIQUE (sheet_id, subject_type, subject_id)
  );
  CREATE INDEX IF NOT EXISTS idx_sheet_permissions_sheet ON sheet_permissions(sheet_id);

  CREATE TABLE IF NOT EXISTS doc_comments (
    id TEXT PRIMARY KEY,
    doc_id TEXT NOT NULL,
    block_id TEXT,
    user_id TEXT NOT NULL,
    content TEXT NOT NULL,
    resolved INTEGER NOT NULL DEFAULT 0,
    resolved_by TEXT,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS entity_links (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    source_type TEXT NOT NULL,
    source_id TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    label TEXT NOT NULL DEFAULT '',
    created_by TEXT,
    created_at TEXT NOT NULL,
    UNIQUE (source_type, source_id, target_type, target_id)
  );

  CREATE TABLE IF NOT EXISTS enterprise_webhooks (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    name TEXT NOT NULL,
    url TEXT NOT NULL,
    secret TEXT NOT NULL,
    events_json TEXT NOT NULL DEFAULT '["*"]',
    enabled INTEGER NOT NULL DEFAULT 1,
    last_status INTEGER,
    last_triggered_at TEXT,
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS webhook_deliveries (
    id TEXT PRIMARY KEY,
    webhook_id TEXT NOT NULL,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    event_type TEXT NOT NULL,
    payload_json TEXT NOT NULL DEFAULT '{}',
    status_code INTEGER,
    response_body TEXT NOT NULL DEFAULT '',
    success INTEGER NOT NULL DEFAULT 0,
    duration_ms INTEGER NOT NULL DEFAULT 0,
    delivered_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS attendance_groups (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    name TEXT NOT NULL,
    owner_ids_json TEXT NOT NULL DEFAULT '[]',
    sub_owner_ids_json TEXT NOT NULL DEFAULT '[]',
    timezone TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh',
    relocation_sync INTEGER NOT NULL DEFAULT 1,
    required_mode TEXT NOT NULL DEFAULT 'all',
    required_rules_json TEXT NOT NULL DEFAULT '[]',
    optional_mode TEXT NOT NULL DEFAULT 'none',
    optional_rules_json TEXT NOT NULL DEFAULT '[]',
    shift_type TEXT NOT NULL DEFAULT 'fixed',
    default_shift_id TEXT DEFAULT 'shift-standard',
    weekly_shifts_json TEXT NOT NULL DEFAULT '{}',
    auto_public_holidays INTEGER NOT NULL DEFAULT 1,
    special_workdays_json TEXT NOT NULL DEFAULT '[]',
    special_offdays_json TEXT NOT NULL DEFAULT '[]',
    gps_enabled INTEGER NOT NULL DEFAULT 0,
    gps_locations_json TEXT NOT NULL DEFAULT '[]',
    wifi_enabled INTEGER NOT NULL DEFAULT 0,
    wifi_bssids_json TEXT NOT NULL DEFAULT '[]',
    ip_rules_json TEXT NOT NULL DEFAULT '[]',
    require_photo INTEGER NOT NULL DEFAULT 0,
    allow_offsite INTEGER NOT NULL DEFAULT 1,
    ooo_policy TEXT NOT NULL DEFAULT 'no_clock',
    business_trip_policy TEXT NOT NULL DEFAULT 'no_clock',
    created_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS attendance_shift_roster (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    group_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    work_date TEXT NOT NULL,
    shift_id TEXT,
    is_day_off INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    UNIQUE (group_id, user_id, work_date)
  );

  CREATE TABLE IF NOT EXISTS approval_delegations (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    delegator_id TEXT NOT NULL,
    delegate_to_id TEXT NOT NULL,
    start_date TEXT NOT NULL,
    end_date TEXT NOT NULL,
    note TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS huddle_messages (
    id TEXT PRIMARY KEY,
    huddle_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    content TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'text',
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS workplace_favorites (
    user_id TEXT NOT NULL,
    app_key TEXT NOT NULL,
    pinned_at TEXT NOT NULL,
    PRIMARY KEY (user_id, app_key)
  );

  CREATE TABLE IF NOT EXISTS huddle_recordings (
    id TEXT PRIMARY KEY,
    huddle_id TEXT NOT NULL,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    uploader_id TEXT NOT NULL,
    file_name TEXT NOT NULL,
    mime_type TEXT NOT NULL DEFAULT 'video/webm',
    size_bytes INTEGER NOT NULL DEFAULT 0,
    storage_path TEXT NOT NULL,
    duration_sec INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS org_keys (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    key_version INTEGER NOT NULL,
    wrapped_dek TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS vault_backups (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    file_name TEXT NOT NULL,
    storage_path TEXT NOT NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    sha256 TEXT NOT NULL,
    key_version INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'verified',
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS mail_accounts (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    user_id TEXT,
    email_address TEXT NOT NULL,
    display_name TEXT NOT NULL DEFAULT '',
    provider TEXT NOT NULL DEFAULT 'smtp_imap',
    smtp_host TEXT NOT NULL DEFAULT '',
    smtp_port INTEGER NOT NULL DEFAULT 587,
    smtp_secure INTEGER NOT NULL DEFAULT 0,
    smtp_user TEXT NOT NULL DEFAULT '',
    smtp_pass_enc TEXT NOT NULL DEFAULT '',
    imap_host TEXT NOT NULL DEFAULT '',
    imap_port INTEGER NOT NULL DEFAULT 993,
    imap_secure INTEGER NOT NULL DEFAULT 1,
    imap_user TEXT NOT NULL DEFAULT '',
    imap_pass_enc TEXT NOT NULL DEFAULT '',
    imap_last_uid INTEGER NOT NULL DEFAULT 0,
    last_sync_at TEXT,
    inbound_webhook_secret_enc TEXT NOT NULL DEFAULT '',
    dkim_selector TEXT NOT NULL DEFAULT '',
    dkim_private_key_enc TEXT NOT NULL DEFAULT '',
    active INTEGER NOT NULL DEFAULT 1,
    status TEXT NOT NULL DEFAULT 'configured',
    last_error TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS mail_outbox (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    email_id TEXT NOT NULL,
    account_id TEXT,
    to_emails_json TEXT NOT NULL DEFAULT '[]',
    cc_emails_json TEXT NOT NULL DEFAULT '[]',
    bcc_emails_json TEXT NOT NULL DEFAULT '[]',
    subject TEXT NOT NULL,
    body_text TEXT NOT NULL DEFAULT '',
    body_html TEXT NOT NULL DEFAULT '',
    message_id TEXT,
    in_reply_to TEXT,
    references_header TEXT,
    attachments_json TEXT NOT NULL DEFAULT '[]',
    status TEXT NOT NULL DEFAULT 'queued',
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 4,
    next_retry_at TEXT,
    last_error TEXT,
    remote_response TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS mail_folders (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    parent_id TEXT,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS mail_oauth_apps (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    provider TEXT NOT NULL,
    client_id TEXT NOT NULL DEFAULT '',
    client_secret_enc TEXT NOT NULL DEFAULT '',
    tenant_id TEXT NOT NULL DEFAULT 'common',
    redirect_uri TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    UNIQUE(org_id, provider)
  );

  CREATE TABLE IF NOT EXISTS mail_oauth_states (
    state TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    user_id TEXT NOT NULL,
    provider TEXT NOT NULL,
    redirect_uri TEXT NOT NULL,
    code_verifier TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#0052FF',
    is_default INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS sheet_snapshots (
    id TEXT PRIMARY KEY,
    sheet_id TEXT NOT NULL,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    version_num INTEGER NOT NULL DEFAULT 1,
    title TEXT NOT NULL DEFAULT '',
    tabs_json TEXT NOT NULL DEFAULT '[]',
    locale TEXT NOT NULL DEFAULT 'vi',
    editor_id TEXT,
    summary TEXT NOT NULL DEFAULT '',
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_sheet_snapshots_sheet_created
    ON sheet_snapshots(sheet_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS email_otps (
    id TEXT PRIMARY KEY,
    email TEXT NOT NULL,
    code_hash TEXT NOT NULL,
    purpose TEXT NOT NULL DEFAULT 'auth',
    locale TEXT NOT NULL DEFAULT 'vi',
    attempts INTEGER NOT NULL DEFAULT 0,
    max_attempts INTEGER NOT NULL DEFAULT 5,
    used_at TEXT,
    expires_at TEXT NOT NULL,
    ip_address TEXT,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_email_otps_email_created
    ON email_otps(email, created_at DESC);

  CREATE TABLE IF NOT EXISTS oauth_states (
    state TEXT PRIMARY KEY,
    code_verifier TEXT NOT NULL,
    platform TEXT NOT NULL DEFAULT 'web',
    return_to TEXT NOT NULL DEFAULT '/',
    redirect_uri TEXT NOT NULL DEFAULT '',
    invite_code TEXT,
    locale TEXT DEFAULT 'vi',
    app_challenge TEXT,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS org_sso_configs (
    org_id TEXT PRIMARY KEY,
    issuer TEXT NOT NULL,
    client_id TEXT NOT NULL,
    client_secret_enc TEXT,
    enabled INTEGER NOT NULL DEFAULT 0,
    enforce INTEGER NOT NULL DEFAULT 0,
    default_role TEXT NOT NULL DEFAULT 'member',
    updated_by TEXT,
    updated_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS org_sso_domains (
    org_id TEXT NOT NULL,
    domain TEXT NOT NULL,
    verify_token TEXT NOT NULL,
    verified_at TEXT,
    created_at TEXT NOT NULL,
    PRIMARY KEY (org_id, domain)
  );
  CREATE INDEX IF NOT EXISTS idx_org_sso_domains_domain ON org_sso_domains(domain, verified_at);

  CREATE TABLE IF NOT EXISTS wiki_spaces (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    name TEXT NOT NULL,
    icon TEXT NOT NULL DEFAULT '📚',
    description TEXT NOT NULL DEFAULT '',
    visibility TEXT NOT NULL DEFAULT 'org',
    default_access TEXT NOT NULL DEFAULT 'view',
    home_page_id TEXT,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_wiki_spaces_org ON wiki_spaces(org_id);

  CREATE TABLE IF NOT EXISTS wiki_space_members (
    space_id TEXT NOT NULL,
    subject_type TEXT NOT NULL,
    subject_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'view',
    created_at TEXT NOT NULL,
    PRIMARY KEY (space_id, subject_type, subject_id)
  );

  CREATE TABLE IF NOT EXISTS org_scim_tokens (
    org_id TEXT PRIMARY KEY,
    token_hash TEXT NOT NULL UNIQUE,
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_used_at TEXT
  );

  CREATE TABLE IF NOT EXISTS user_sso_identities (
    issuer TEXT NOT NULL,
    subject TEXT NOT NULL,
    org_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_login_at TEXT,
    PRIMARY KEY (issuer, subject)
  );
  CREATE INDEX IF NOT EXISTS idx_user_sso_identities_user ON user_sso_identities(user_id);

  CREATE TABLE IF NOT EXISTS auth_exchange_codes (
    code_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL,
    needs_onboarding INTEGER NOT NULL DEFAULT 0,
    onboarding_state TEXT NOT NULL DEFAULT 'ready',
    app_challenge TEXT,
    used_at TEXT,
    expires_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS org_invites (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    code TEXT UNIQUE NOT NULL,
    email TEXT,
    role_key TEXT NOT NULL DEFAULT 'member',
    created_by TEXT,
    max_uses INTEGER NOT NULL DEFAULT 10,
    uses_count INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT NOT NULL,
    revoked_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_org_invites_org_code
    ON org_invites(org_id, code);

  CREATE TABLE IF NOT EXISTS org_join_requests (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    email TEXT NOT NULL,
    name TEXT NOT NULL,
    message TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'pending',
    reviewed_by TEXT,
    reviewed_at TEXT,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_org_join_requests_org_status
    ON org_join_requests(org_id, status, created_at DESC);

  CREATE TABLE IF NOT EXISTS backup_runs (
    id TEXT PRIMARY KEY,
    started_at TEXT NOT NULL,
    finished_at TEXT,
    status TEXT NOT NULL,
    size_bytes INTEGER NOT NULL DEFAULT 0,
    file_count INTEGER NOT NULL DEFAULT 0,
    destination TEXT NOT NULL DEFAULT '',
    backup_type TEXT NOT NULL DEFAULT 'daily',
    message TEXT NOT NULL DEFAULT ''
  );

  CREATE TABLE IF NOT EXISTS rtc_relay_usage (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    user_id TEXT,
    huddle_id TEXT,
    month_key TEXT NOT NULL,
    bytes_sent INTEGER NOT NULL DEFAULT 0,
    bytes_received INTEGER NOT NULL DEFAULT 0,
    total_bytes INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_rtc_relay_usage_org_month
    ON rtc_relay_usage(org_id, month_key);
`);

function ensureColumn(table, col, defSql) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all().map((c) => c.name);
  if (!cols.includes(col)) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${defSql}`);
  }
}

// Multi-org tenant isolation columns
for (const tbl of [
  'channels',
  'tasks',
  'task_projects',
  'docs',
  'approvals',
  'base_tables',
  'spreadsheets',
  'calendar_events',
  'okrs',
  'deals',
  'audit_logs',
  'cloud_files',
  'cloud_folders',
  'emails',
  'checkins',
  'polls',
  'standups',
  'kudos',
  'huddles',
  'reminders',
  'departments',
  'user_groups',
  'mail_domains',
  'notifications',
  'role_permissions',
  'files',
]) {
  ensureColumn(tbl, 'org_id', "TEXT NOT NULL DEFAULT 'org-ekotech'");
}

ensureColumn('users', 'active_org_id', "TEXT DEFAULT 'org-ekotech'");
ensureColumn('users', 'auth_provider', "TEXT DEFAULT 'local'");
ensureColumn('users', 'is_platform_admin', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'dnd_until', 'TEXT');
ensureColumn('users', 'locale', "TEXT DEFAULT 'vi'");
ensureColumn('users', 'locale_explicit', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('notification_preferences', 'show_preview', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('reminders', 'fired_at', 'TEXT');
ensureColumn('reminders', 'message_id', 'TEXT');
ensureColumn('notifications', 'group_key', 'TEXT');
db.exec('CREATE INDEX IF NOT EXISTS idx_notifications_group ON notifications (user_id, group_key, is_read)');
db.exec('CREATE INDEX IF NOT EXISTS idx_push_subscriptions_user ON push_subscriptions (user_id)');
ensureColumn('users', 'last_seen_at', 'TEXT');
ensureColumn('channel_members', 'archived_at', 'TEXT');
ensureColumn('users', 'show_last_seen', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('users', 'email_verified', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'has_password', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('users', 'timezone', 'TEXT');
ensureColumn('oauth_states', 'app_challenge', 'TEXT');
ensureColumn('oauth_states', 'sso_org_id', 'TEXT');
ensureColumn('oauth_states', 'nonce', 'TEXT');
ensureColumn('organization_members', 'scim_external_id', 'TEXT');
ensureColumn('docs', 'wiki_space_id', 'TEXT');
ensureColumn('auth_exchange_codes', 'app_challenge', 'TEXT');
ensureColumn('auth_exchange_codes', 'totp_attempts', 'INTEGER DEFAULT 0');
ensureColumn('organizations', 'default_locale', "TEXT DEFAULT 'vi'");
ensureColumn('organizations', 'allowed_domains_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('organizations', 'domain_join_mode', "TEXT NOT NULL DEFAULT 'approval'");
ensureColumn('messages', 'thread_root_id', 'TEXT');
// files.org_id + in_cloud: chat files kept out of Cloud still count toward the company quota.
// Older rows were all copied into Cloud, so they default to in_cloud = 1.
ensureColumn('files', 'org_id', 'TEXT');
ensureColumn('files', 'in_cloud', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('files', 'thumb_name', 'TEXT');
ensureColumn('files', 'thumb_url', 'TEXT');
db.exec('CREATE INDEX IF NOT EXISTS idx_files_thumb_name ON files(thumb_name) WHERE thumb_name IS NOT NULL');
ensureColumn('messages', 'is_urgent', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('messages', 'recalled', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('messages', 'forwarded_from_json', 'TEXT');
ensureColumn('messages', 'mentions_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('messages', 'cloud_files_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('messages', 'msg_type', "TEXT NOT NULL DEFAULT 'user'");

ensureColumn('tasks', 'project_id', "TEXT DEFAULT 'proj-ekotech'");
ensureColumn('tasks', 'cloud_files_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('tasks', 'actual_minutes', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('tasks', 'completed_at', 'TEXT');
ensureColumn('tasks', 'assignee_ids_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('tasks', 'follower_ids_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('tasks', 'completion_mode', "TEXT NOT NULL DEFAULT 'any'");
ensureColumn('tasks', 'completed_by_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('tasks', 'start_date', 'TEXT');
ensureColumn('tasks', 'start_time', 'TEXT');
ensureColumn('tasks', 'due_time', 'TEXT');
ensureColumn('tasks', 'reminder_rule', "TEXT NOT NULL DEFAULT 'none'");
ensureColumn('tasks', 'reminder_at', 'TEXT');
ensureColumn('tasks', 'reminder_sent_at', 'TEXT');
ensureColumn('tasks', 'recurrence_rule', "TEXT DEFAULT 'none'");
ensureColumn('tasks', 'recurrence_config_json', "TEXT NOT NULL DEFAULT '{}'");
ensureColumn('tasks', 'recurrence_series_id', 'TEXT');
ensureColumn('tasks', 'parent_task_id', 'TEXT');
db.exec('CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_task_id)');

ensureColumn('checkins', 'work_date', 'TEXT');
ensureColumn('checkins', 'late_minutes', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('checkins', 'early_leave_minutes', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('checkins', 'ot_minutes', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('checkins', 'note', "TEXT NOT NULL DEFAULT ''");
ensureColumn('checkins', 'status_tag', "TEXT NOT NULL DEFAULT 'ontime'");
ensureColumn('checkins', 'group_id', 'TEXT');
ensureColumn('checkins', 'shift_id', 'TEXT');
ensureColumn('checkins', 'gps_lat', 'REAL');
ensureColumn('checkins', 'gps_lng', 'REAL');
ensureColumn('checkins', 'wifi_bssid', 'TEXT');
ensureColumn('checkins', 'photo_url', 'TEXT');
ensureColumn('checkins', 'is_offsite', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('checkins', 'attendance_context', "TEXT NOT NULL DEFAULT 'normal'");

ensureColumn('docs', 'doc_type', "TEXT NOT NULL DEFAULT 'wiki'");
ensureColumn('docs', 'folder', "TEXT NOT NULL DEFAULT 'SOP'");
ensureColumn('docs', 'tags_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('docs', 'pinned', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('docs', 'cloud_files_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('docs', 'current_version', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('docs', 'parent_id', 'TEXT');
ensureColumn('docs', 'full_width', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('docs', 'show_cover', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('docs', 'location_space', "TEXT NOT NULL DEFAULT 'drive'");
ensureColumn('docs', 'starred', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('docs', 'last_opened_at', 'TEXT');

ensureColumn('sessions', 'device_info', "TEXT NOT NULL DEFAULT 'Web Browser'");
ensureColumn('sessions', 'ip_address', "TEXT NOT NULL DEFAULT 'local'");
ensureColumn('sessions', 'last_active_at', 'TEXT');

ensureColumn('users', 'department_id', 'TEXT');
ensureColumn('users', 'bio', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'status_expires_at', 'TEXT');
ensureColumn('users', 'phone', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'qr_token', 'TEXT');
ensureColumn('users', 'must_change_password', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('users', 'shift_id', "TEXT DEFAULT 'shift-standard'");

// M2–M7 schema columns
ensureColumn('approvals', 'workflow_id', 'TEXT');
ensureColumn('approvals', 'current_step', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('approvals', 'total_steps', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('approvals', 'custom_fields_json', "TEXT NOT NULL DEFAULT '{}'");
ensureColumn('approvals', 'cloud_files_json', "TEXT NOT NULL DEFAULT '[]'");

ensureColumn('tasks', 'sprint_id', 'TEXT');
ensureColumn('tasks', 'story_points', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('tasks', 'okr_id', 'TEXT');
ensureColumn('tasks', 'okr_kr_id', 'TEXT');
ensureColumn('tasks', 'linked_doc_ids_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('tasks', 'custom_fields_json', "TEXT NOT NULL DEFAULT '{}'");

ensureColumn('okrs', 'owner_id', 'TEXT');
ensureColumn('okrs', 'parent_okr_id', 'TEXT');
ensureColumn('okrs', 'status', "TEXT NOT NULL DEFAULT 'on_track'");
ensureColumn('okrs', 'progress_mode', "TEXT NOT NULL DEFAULT 'manual'");
ensureColumn('okrs', 'weight', 'REAL NOT NULL DEFAULT 1');
ensureColumn('okrs', 'last_reminder_at', 'TEXT');
ensureColumn('okr_checkins', 'current_value', 'REAL');

ensureColumn('channels', 'channel_mode', "TEXT NOT NULL DEFAULT 'standard'");
ensureColumn('messages', 'topic_id', 'TEXT');
ensureColumn('messages', 'is_silent', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('calendar_events', 'minutes_doc_id', 'TEXT');

ensureColumn('cloud_folders', 'org_id', "TEXT DEFAULT 'org-ekotech'");
ensureColumn('cloud_files', 'org_id', "TEXT DEFAULT 'org-ekotech'");
ensureColumn('cloud_upload_sessions', 'org_id', "TEXT DEFAULT 'org-ekotech'");

ensureColumn('docs', 'visibility', "TEXT NOT NULL DEFAULT 'org'");
ensureColumn('docs', 'doc_status', "TEXT NOT NULL DEFAULT 'published'");
const hadDocOrgAccess = db.prepare('PRAGMA table_info(docs)').all().some((c) => c.name === 'org_access');
ensureColumn('docs', 'org_access', "TEXT NOT NULL DEFAULT 'view'");
if (!hadDocOrgAccess) {
  db.prepare("UPDATE docs SET org_access = 'edit' WHERE visibility = 'org' OR visibility IS NULL").run();
}
ensureColumn('docs', 'deleted_at', 'TEXT');

ensureColumn('doc_comments', 'anchor_text', 'TEXT');
ensureColumn('doc_comments', 'anchor_start', 'INTEGER');
ensureColumn('doc_comments', 'anchor_end', 'INTEGER');
ensureColumn('doc_comments', 'parent_comment_id', 'TEXT');
ensureColumn('doc_comments', 'mentions_json', "TEXT NOT NULL DEFAULT '[]'");

const hadSheetOrgAccess = db.prepare('PRAGMA table_info(spreadsheets)').all().some((c) => c.name === 'org_access');
ensureColumn('spreadsheets', 'visibility', "TEXT NOT NULL DEFAULT 'org'");
ensureColumn('spreadsheets', 'org_access', "TEXT NOT NULL DEFAULT 'view'");
if (!hadSheetOrgAccess) {
  db.prepare("UPDATE spreadsheets SET org_access = 'edit'").run();
}

ensureColumn('role_permissions', 'is_system', 'INTEGER NOT NULL DEFAULT 0');
db.prepare("UPDATE role_permissions SET is_system = 1 WHERE role_key IN ('admin','manager','member','guest')").run();

ensureColumn('huddles', 'meeting_code', 'TEXT');
ensureColumn('huddles', 'status_json', "TEXT NOT NULL DEFAULT '{}'");
ensureColumn('huddles', 'notes_md', "TEXT NOT NULL DEFAULT ''");
ensureColumn('huddles', 'notes_doc_id', 'TEXT');
ensureColumn('huddles', 'calendar_event_id', 'TEXT');
ensureColumn('huddles', 'ended_at', 'TEXT');
ensureColumn('huddles', 'duration_text', "TEXT NOT NULL DEFAULT ''");
ensureColumn('huddles', 'expires_at', 'TEXT');
ensureColumn('huddles', 'max_participants', 'INTEGER NOT NULL DEFAULT 5');
ensureColumn('huddles', 'max_duration_minutes', 'INTEGER NOT NULL DEFAULT 45');

ensureColumn('organizations', 'status', "TEXT NOT NULL DEFAULT 'active'");
ensureColumn('organizations', 'max_users', 'INTEGER NOT NULL DEFAULT 500');
ensureColumn('organizations', 'disabled_modules_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('organizations', 'support_access_until', 'TEXT');
ensureColumn('organizations', 'support_notice', "TEXT NOT NULL DEFAULT ''");
ensureColumn('organizations', 'founder_user_id', 'TEXT');

ensureColumn('tasks', 'version', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('spreadsheets', 'version', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('spreadsheets', 'locale', "TEXT NOT NULL DEFAULT 'vi'");
ensureColumn('spreadsheets', 'deleted_at', 'TEXT');
ensureColumn('base_tables', 'version', 'INTEGER NOT NULL DEFAULT 1');
// EkoBase sharing: 'org' (whole company, org_access view/edit) or 'restricted' (owner + members).
ensureColumn('base_tables', 'visibility', "TEXT NOT NULL DEFAULT 'org'");
ensureColumn('base_tables', 'org_access', "TEXT NOT NULL DEFAULT 'edit'");
db.exec(`CREATE TABLE IF NOT EXISTS base_table_members (
  table_id TEXT NOT NULL,
  user_id TEXT NOT NULL,
  access_level TEXT NOT NULL DEFAULT 'view',
  added_by TEXT,
  created_at TEXT NOT NULL,
  PRIMARY KEY (table_id, user_id)
)`);
ensureColumn('base_records', 'version', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('users', 'totp_secret_enc', "TEXT NOT NULL DEFAULT ''");
ensureColumn('users', 'totp_enabled', 'INTEGER NOT NULL DEFAULT 0');

// Contacts / friend requests (inside and outside the company)
ensureColumn('users', 'phone_normalized', "TEXT NOT NULL DEFAULT ''");
// How the plain company code works: 'approval' (default) sends a request an admin must approve,
// 'invite_only' turns the code off, 'open' lets anyone with the code in (the old behaviour).
ensureColumn('organizations', 'code_join_mode', "TEXT NOT NULL DEFAULT 'approval'");
ensureColumn('org_invites', 'phone', 'TEXT');
ensureColumn('users', 'discover_by_email', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('users', 'discover_by_phone', 'INTEGER NOT NULL DEFAULT 1');
db.exec(`
  CREATE TABLE IF NOT EXISTS contact_requests (
    id TEXT PRIMARY KEY,
    from_user_id TEXT NOT NULL,
    to_user_id TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    message TEXT NOT NULL DEFAULT '',
    suppressed INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    responded_at TEXT
  );
  CREATE INDEX IF NOT EXISTS idx_contact_requests_to ON contact_requests(to_user_id, status);
  CREATE INDEX IF NOT EXISTS idx_contact_requests_from ON contact_requests(from_user_id, status);
  CREATE TABLE IF NOT EXISTS user_contacts (
    user_id TEXT NOT NULL,
    contact_user_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, contact_user_id)
  );
  CREATE TABLE IF NOT EXISTS user_blocks (
    user_id TEXT NOT NULL,
    blocked_user_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (user_id, blocked_user_id)
  );
  CREATE TABLE IF NOT EXISTS contact_rate_events (
    user_id TEXT NOT NULL,
    kind TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_contact_rate_events ON contact_rate_events(user_id, kind, created_at);
`);
{
  const rows = db.prepare("SELECT id, phone FROM users WHERE COALESCE(phone,'') != '' AND COALESCE(phone_normalized,'') = ''").all();
  const upd = db.prepare('UPDATE users SET phone_normalized = ? WHERE id = ?');
  for (const r of rows) upd.run(normalizePhoneNumber(r.phone), r.id);
}
ensureColumn('mesh_manifests', 'e2ee_mode', "TEXT NOT NULL DEFAULT 'server'");
ensureColumn('mesh_manifests', 'client_wrap_meta_json', "TEXT NOT NULL DEFAULT '{}'");
try {
  db.prepare("UPDATE organizations SET max_users = 500 WHERE id = 'org-ekotech' AND max_users <= 50").run();
} catch {}

ensureColumn('audit_logs', 'prev_hash', 'TEXT');
ensureColumn('audit_logs', 'entry_hash', 'TEXT');
ensureColumn('sessions', 'token_prefix', 'TEXT');
ensureColumn('sessions', 'auth_method', 'TEXT');

ensureColumn('emails', 'bcc_emails_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('emails', 'message_id', 'TEXT');
ensureColumn('emails', 'in_reply_to', 'TEXT');
ensureColumn('emails', 'references_header', 'TEXT');
ensureColumn('emails', 'direction', "TEXT NOT NULL DEFAULT 'internal'");
ensureColumn('emails', 'delivery_status', "TEXT NOT NULL DEFAULT 'delivered'");
ensureColumn('emails', 'external_error', 'TEXT');
ensureColumn('emails', 'body_html', 'TEXT');
ensureColumn('emails', 'custom_folder_id', 'TEXT');
ensureColumn('emails', 'scheduled_at', 'TEXT');
ensureColumn('emails', 'separate_send', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('emails', 'read_receipt', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('emails', 'sender_account_id', 'TEXT');
ensureColumn('emails', 'account_id', 'TEXT');
ensureColumn('emails', 'imap_uid', 'INTEGER');
ensureColumn('emails', 'send_after', 'TEXT');
ensureColumn('emails', 'snoozed_until', 'TEXT');
ensureColumn('emails', 'is_pinned', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('emails', 'ics_raw', 'TEXT');
ensureColumn('emails', 'ics_event_json', 'TEXT');
ensureColumn('emails', 'linked_calendar_event_id', 'TEXT');
ensureColumn('approvals', 'cc_user_ids_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('mail_oauth_states', 'binder_hash', 'TEXT');
ensureColumn('mail_accounts', 'color', "TEXT DEFAULT '#0052FF'");
ensureColumn('mail_accounts', 'scope', "TEXT DEFAULT 'shared'");
ensureColumn('mail_accounts', 'is_default', 'INTEGER DEFAULT 0');
ensureColumn('mail_accounts', 'auth_type', "TEXT DEFAULT 'password'");
ensureColumn('mail_accounts', 'oauth_provider', 'TEXT');
ensureColumn('mail_accounts', 'oauth_access_token_enc', "TEXT DEFAULT ''");
ensureColumn('mail_accounts', 'oauth_refresh_token_enc', "TEXT DEFAULT ''");
ensureColumn('mail_accounts', 'oauth_expires_at', 'TEXT');
ensureColumn('mail_accounts', 'oauth_scope', "TEXT DEFAULT ''");
ensureColumn('mail_accounts', 'tls_allow_self_signed', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('approval_workflows', 'group_name', "TEXT NOT NULL DEFAULT 'Tài chính'");
ensureColumn('approval_workflows', 'icon_key', "TEXT NOT NULL DEFAULT 'receipt'");
ensureColumn('approval_workflows', 'process_graph_json', "TEXT NOT NULL DEFAULT '{}'");
ensureColumn('approval_workflows', 'settings_json', "TEXT NOT NULL DEFAULT '{}'");
ensureColumn('approval_steps', 'node_type', "TEXT NOT NULL DEFAULT 'approver'");
ensureColumn('approval_steps', 'branch_name', "TEXT NOT NULL DEFAULT ''");
ensureColumn('approval_steps', 'multi_mode', "TEXT NOT NULL DEFAULT 'or'");
ensureColumn('approval_steps', 'sla_hours', 'REAL NOT NULL DEFAULT 0');
ensureColumn('approval_steps', 'due_at', 'TEXT');
ensureColumn('approval_steps', 'sla_warned_at', 'TEXT');
ensureColumn('approval_steps', 'sla_escalated_at', 'TEXT');
ensureColumn('approval_steps', 'override_by', 'TEXT');
ensureColumn('approval_steps', 'override_reason', 'TEXT');
ensureColumn('approval_steps', 'added_by', 'TEXT');
ensureColumn('approvals', 'applied_effects_json', "TEXT NOT NULL DEFAULT '{}'");
ensureColumn('approvals', 'cancel_reason', 'TEXT');
ensureColumn('notifications', 'urgent', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('notifications', 'meta_json', "TEXT NOT NULL DEFAULT '{}'");
ensureColumn('notifications', 'target_type', 'TEXT');
ensureColumn('notifications', 'snoozed_until', 'TEXT');
ensureColumn('cloud_files', 'trashed_at', 'TEXT');
ensureColumn('base_records', 'auto_number', 'INTEGER');
ensureColumn('base_records', 'updated_by', 'TEXT');
ensureColumn('base_records', 'deleted_at', 'TEXT');
ensureColumn('base_records', 'deleted_by', 'TEXT');

db.exec(`
  CREATE TABLE IF NOT EXISTS base_record_history (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    table_id TEXT NOT NULL,
    record_id TEXT NOT NULL,
    actor_id TEXT,
    action TEXT NOT NULL,
    before_json TEXT NOT NULL DEFAULT '{}',
    after_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_base_rec_hist_rec ON base_record_history(record_id, created_at DESC);

  CREATE TABLE IF NOT EXISTS base_public_forms (
    token TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    table_id TEXT NOT NULL,
    view_id TEXT,
    title TEXT NOT NULL DEFAULT '',
    description TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    field_ids_json TEXT NOT NULL DEFAULT '[]',
    created_by TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_base_pub_forms_tbl ON base_public_forms(table_id);
`);

try {
  // Backfill auto_number for existing base_records per table without touching values_json
  const missingTables = db
    .prepare('SELECT DISTINCT table_id FROM base_records WHERE auto_number IS NULL')
    .all();
  const maxStmt = db.prepare('SELECT COALESCE(MAX(auto_number), 0) as m FROM base_records WHERE table_id = ?');
  const rowsStmt = db.prepare('SELECT id FROM base_records WHERE table_id = ? AND auto_number IS NULL ORDER BY position ASC, created_at ASC');
  const updStmt = db.prepare('UPDATE base_records SET auto_number = ? WHERE id = ?');
  for (const t of missingTables) {
    let nextNum = Number(maxStmt.get(t.table_id)?.m || 0) + 1;
    const rows = rowsStmt.all(t.table_id);
    for (const r of rows) {
      updStmt.run(nextNum, r.id);
      nextNum += 1;
    }
  }
} catch {}

try {
  // Migrate legacy base_automations (trigger.type -> trigger.event, action.type 'send_chat' -> 'chat_message')
  const autos = db.prepare('SELECT id, trigger_json, action_json FROM base_automations').all();
  const updAuto = db.prepare('UPDATE base_automations SET trigger_json = ?, action_json = ? WHERE id = ?');
  for (const a of autos) {
    let changed = false;
    let trig = {};
    let act = {};
    try { trig = JSON.parse(a.trigger_json || '{}'); } catch { trig = {}; }
    try { act = JSON.parse(a.action_json || '{}'); } catch { act = {}; }
    if (trig && typeof trig === 'object' && trig.type && !trig.event) {
      trig.event = trig.type;
      changed = true;
    }
    if (act && typeof act === 'object') {
      if (act.type === 'send_chat') {
        act.type = 'chat_message';
        changed = true;
      }
      if (Array.isArray(act.actions)) {
        for (const sub of act.actions) {
          if (sub && sub.type === 'send_chat') {
            sub.type = 'chat_message';
            changed = true;
          }
        }
      }
    }
    if (changed) {
      updAuto.run(JSON.stringify(trig), JSON.stringify(act), a.id);
    }
  }
} catch {}
ensureColumn('r2_buffer_configs', 'quota_bytes', 'INTEGER NOT NULL DEFAULT 53687091200');
ensureColumn('r2_buffer_configs', 'evict_threshold_pct', 'INTEGER NOT NULL DEFAULT 80');
ensureColumn('r2_buffer_configs', 'adaptive_redundancy', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('storage_nodes', 'free_disk_bytes', 'INTEGER DEFAULT 0');
ensureColumn('storage_nodes', 'battery_charging', 'INTEGER DEFAULT 1');
ensureColumn('storage_nodes', 'wifi_connected', 'INTEGER DEFAULT 1');
ensureColumn('storage_nodes', 'decommissioned_at', 'TEXT');
ensureColumn('storage_nodes', 'last_audit_at', 'TEXT');
ensureColumn('storage_nodes', 'audit_status', "TEXT DEFAULT 'pending'");

// R25: Attendance accuracy, overnight shifts, missing checkout, GPS accuracy/IP, configurable leave types
ensureColumn('work_shifts', 'overnight', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('work_shifts', 'early_grace_minutes', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('checkins', 'missing_checkout', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('checkins', 'gps_accuracy', 'REAL');
ensureColumn('checkins', 'client_ip', 'TEXT');
ensureColumn('attendance_groups', 'max_corrections_per_month', 'INTEGER NOT NULL DEFAULT 3');
ensureColumn('attendance_groups', 'ot_to_comp_leave', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('attendance_groups', 'ot_comp_rate', 'REAL NOT NULL DEFAULT 1');
ensureColumn('leave_balances', 'extra_balances_json', "TEXT NOT NULL DEFAULT '{}'");
ensureColumn('leave_balances', 'carryover_days', 'REAL NOT NULL DEFAULT 0');
ensureColumn('leave_balances', 'carryover_expires_at', 'TEXT');

db.exec(`
  CREATE TABLE IF NOT EXISTS leave_types (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    code TEXT NOT NULL,
    name TEXT NOT NULL,
    default_days REAL NOT NULL DEFAULT 0,
    accrual_per_month REAL NOT NULL DEFAULT 0,
    carryover_max REAL NOT NULL DEFAULT 0,
    expiry_month INTEGER,
    paid INTEGER NOT NULL DEFAULT 1,
    active INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL,
    UNIQUE (org_id, code)
  );
`);

export function ensureOrgLeaveTypes(dbInstance, orgId = 'org-ekotech') {
  const targetDb = dbInstance || db;
  const now = new Date().toISOString();
  const defaults = [
    ['annual', 'Phép năm', 12, 1, 5, 3, 1],
    ['sick', 'Nghỉ ốm', 5, 0, 0, null, 1],
    ['marriage', 'Nghỉ cưới', 3, 0, 0, null, 1],
    ['bereavement', 'Nghỉ tang', 3, 0, 0, null, 1],
    ['unpaid', 'Nghỉ không lương', 0, 0, 0, null, 0],
    ['comp', 'Nghỉ bù', 0, 0, 5, 6, 1],
  ];
  const ins = targetDb.prepare(
    `INSERT OR IGNORE INTO leave_types
      (id, org_id, code, name, default_days, accrual_per_month, carryover_max, expiry_month, paid, active, created_at)
     VALUES (?,?,?,?,?,?,?,?,?,1,?)`,
  );
  for (const [code, name, defDays, acc, carry, expMonth, paid] of defaults) {
    ins.run(`lt-${orgId}-${code}`, orgId, code, name, defDays, acc, carry, expMonth, paid, now);
  }
  return targetDb.prepare('SELECT * FROM leave_types WHERE org_id = ? ORDER BY created_at ASC, rowid ASC').all(orgId);
}
ensureOrgLeaveTypes(db, 'org-ekotech');

// R26 (Phần A - Tasks): Activity Log, @Mentions/Attachments in Comments, Task Lists & Sections, View Prefs
ensureColumn('tasks', 'created_by', 'TEXT');
ensureColumn('task_comments', 'attachments_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('task_comments', 'mentions_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('task_comments', 'edited_at', 'TEXT');

db.exec(`
  CREATE TABLE IF NOT EXISTS task_activities (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    task_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    action TEXT NOT NULL,
    summary TEXT NOT NULL DEFAULT '',
    meta_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_task_activities_task ON task_activities(task_id, created_at);

  CREATE TABLE IF NOT EXISTS task_lists (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    color TEXT NOT NULL DEFAULT '#0052FF',
    icon TEXT NOT NULL DEFAULT 'list',
    owner_id TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_task_lists_org ON task_lists(org_id, created_at);

  CREATE TABLE IF NOT EXISTS task_list_sections (
    id TEXT PRIMARY KEY,
    list_id TEXT NOT NULL,
    name TEXT NOT NULL,
    position REAL NOT NULL DEFAULT 1000,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_task_list_sections_list ON task_list_sections(list_id, position);

  CREATE TABLE IF NOT EXISTS task_list_members (
    list_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'editor',
    added_at TEXT NOT NULL,
    PRIMARY KEY (list_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS task_list_items (
    list_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    section_id TEXT,
    position REAL NOT NULL DEFAULT 1000,
    added_at TEXT NOT NULL,
    PRIMARY KEY (list_id, task_id)
  );
  CREATE INDEX IF NOT EXISTS idx_task_list_items_task ON task_list_items(task_id);

  CREATE TABLE IF NOT EXISTS user_task_view_prefs (
    user_id TEXT NOT NULL,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    prefs_json TEXT NOT NULL DEFAULT '{}',
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, org_id)
  );

  CREATE TABLE IF NOT EXISTS task_statuses (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    list_id TEXT,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#667085',
    category TEXT NOT NULL,
    position REAL NOT NULL DEFAULT 1000,
    created_by TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_task_statuses_org ON task_statuses(org_id, list_id);

  CREATE TABLE IF NOT EXISTS task_trash (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    task_id TEXT NOT NULL,
    title TEXT NOT NULL DEFAULT '',
    parent_task_id TEXT,
    child_count INTEGER NOT NULL DEFAULT 0,
    created_by TEXT,
    deleted_by TEXT,
    deleted_at TEXT NOT NULL,
    snapshot_json TEXT NOT NULL DEFAULT '{}'
  );
  CREATE INDEX IF NOT EXISTS idx_task_trash_org ON task_trash(org_id, deleted_at);

  CREATE TABLE IF NOT EXISTS task_templates (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'task',
    name TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    visibility TEXT NOT NULL DEFAULT 'org',
    payload_json TEXT NOT NULL DEFAULT '{}',
    created_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_task_templates_org ON task_templates(org_id, kind);
`);
ensureColumn('tasks', 'custom_status_id', 'TEXT');

// Task privacy: 'org' (everyone in the org) or 'private' (only people on the task).
ensureColumn('tasks', 'visibility', "TEXT NOT NULL DEFAULT 'org'");
// A list with restrict_tasks = 1 hides its tasks from anyone who is not a list member.
ensureColumn('task_lists', 'restrict_tasks', 'INTEGER NOT NULL DEFAULT 0');

export function recordTaskActivity(
  dbInstance,
  broadcast,
  { orgId = 'org-ekotech', taskId, actorId, action, summary = '', meta = {} },
) {
  const targetDb = dbInstance || db;
  if (!taskId || !actorId || !action) return null;
  const id = `tact-${Math.random().toString(36).slice(2, 10)}${Date.now().toString(36).slice(-4)}`;
  const now = new Date().toISOString();
  targetDb
    .prepare('INSERT INTO task_activities (id, org_id, task_id, actor_id, action, summary, meta_json, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(id, orgId, taskId, actorId, String(action), String(summary || ''), JSON.stringify(meta || {}), now);
  const actorRow = targetDb.prepare('SELECT id, name, avatar_initials, avatar_color FROM users WHERE id = ?').get(actorId);
  const activity = {
    id,
    org_id: orgId,
    task_id: taskId,
    actor_id: actorId,
    actor_name: actorRow?.name || actorId,
    actor_initials: actorRow?.avatar_initials || '',
    actor_color: actorRow?.avatar_color || '#64748B',
    action: String(action),
    summary: String(summary || ''),
    meta: meta || {},
    created_at: now,
  };
  if (typeof broadcast === 'function') {
    broadcast('task:activity_created', activity, null, { orgId });
  }
  return activity;
}

// R7: Lark Desktop Power Suite & EkoTech Platform Ops
db.exec(`
  CREATE TABLE IF NOT EXISTS channel_tabs (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    channel_id TEXT NOT NULL,
    title TEXT NOT NULL,
    tab_type TEXT NOT NULL DEFAULT 'link',
    target_id TEXT,
    url TEXT,
    created_by TEXT NOT NULL,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS user_favorites (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    user_id TEXT NOT NULL,
    item_type TEXT NOT NULL,
    item_id TEXT NOT NULL,
    title TEXT NOT NULL,
    preview TEXT NOT NULL DEFAULT '',
    source_label TEXT NOT NULL DEFAULT '',
    target_tab TEXT NOT NULL DEFAULT 'chat',
    created_at TEXT NOT NULL
  );
  CREATE UNIQUE INDEX IF NOT EXISTS idx_user_favorites_unique ON user_favorites(user_id, item_type, item_id);
  CREATE TABLE IF NOT EXISTS mail_ooo_settings (
    user_id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    enabled INTEGER NOT NULL DEFAULT 0,
    start_date TEXT NOT NULL DEFAULT '',
    end_date TEXT NOT NULL DEFAULT '',
    subject TEXT NOT NULL DEFAULT 'Phản hồi tự động: Hiện tôi đang vắng mặt',
    message_html TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  );
`);
db.prepare("UPDATE users SET is_platform_admin = 1 WHERE id = 'u-minhanh' OR lower(email) = 'minhanh@ekotech.io.vn'").run();
ensureColumn('mesh_manifests', 'redundancy_mode', "TEXT NOT NULL DEFAULT 'rs22'");
ensureColumn('mesh_manifests', 'last_accessed_at', 'TEXT');
ensureColumn('mesh_manifests', 'health_status', "TEXT NOT NULL DEFAULT 'healthy'");
ensureColumn('mesh_manifests', 'anti_affinity_ok', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('mesh_manifests', 'org_key_version', 'INTEGER DEFAULT 1');

// R8: Deep Lark Desktop Modules (Moments, Lingo, DING, Announcements, Chat Folders, Event Check-In)
ensureColumn('channels', 'announcement_text', "TEXT NOT NULL DEFAULT ''");
ensureColumn('channels', 'announcement_by', 'TEXT');
ensureColumn('channels', 'announcement_at', 'TEXT');
ensureColumn('channels', 'slow_mode_seconds', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('channels', 'pin_policy', "TEXT NOT NULL DEFAULT 'all'");
ensureColumn('notification_preferences', 'keywords_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('channels', 'auto_delete_seconds', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('messages', 'is_ding', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('messages', 'ding_acks_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('calendar_events', 'chat_channel_id', 'TEXT');
ensureColumn('calendar_events', 'start_at', 'TEXT');
ensureColumn('calendar_events', 'end_at', 'TEXT');
ensureColumn('calendar_events', 'timezone', "TEXT NOT NULL DEFAULT 'Asia/Ho_Chi_Minh'");
ensureColumn('calendar_events', 'all_day', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('calendar_events', 'rrule', 'TEXT');
ensureColumn('calendar_events', 'exdates_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('calendar_events', 'recurrence_parent_id', 'TEXT');
ensureColumn('calendar_events', 'external_attendees_json', "TEXT NOT NULL DEFAULT '[]'");
ensureColumn('calendar_events', 'ics_uid', 'TEXT');
ensureColumn('calendar_events', 'ics_sequence', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('mail_outbox', 'ics_method', 'TEXT');
ensureColumn('mail_outbox', 'ics_body', 'TEXT');
ensureColumn('calendar_events', 'recurrence_instance_start', 'TEXT');
ensureColumn('calendar_events', 'reminders_json', "TEXT NOT NULL DEFAULT '[15]'");
ensureColumn('calendar_events', 'room_id', 'TEXT');
ensureColumn('calendar_events', 'visibility', "TEXT NOT NULL DEFAULT 'public'");

db.exec(`
  CREATE TABLE IF NOT EXISTS moments_posts (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    author_id TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'culture',
    content TEXT NOT NULL,
    image_url TEXT,
    is_anonymous INTEGER NOT NULL DEFAULT 0,
    is_pinned INTEGER NOT NULL DEFAULT 0,
    reactions_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS moments_comments (
    id TEXT PRIMARY KEY,
    post_id TEXT NOT NULL,
    author_id TEXT NOT NULL,
    content TEXT NOT NULL,
    is_anonymous INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS lingo_terms (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    term TEXT NOT NULL,
    aliases_json TEXT NOT NULL DEFAULT '[]',
    category TEXT NOT NULL DEFAULT 'Vận hành',
    definition TEXT NOT NULL,
    created_by TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS chat_folders (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    channel_ids_json TEXT NOT NULL DEFAULT '[]',
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS calendar_checkins (
    event_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    checked_in_at TEXT NOT NULL,
    PRIMARY KEY (event_id, user_id)
  );
  CREATE TABLE IF NOT EXISTS org_role_permissions (
    org_id TEXT NOT NULL,
    role_key TEXT NOT NULL,
    label TEXT NOT NULL,
    permissions_json TEXT NOT NULL,
    updated_at TEXT,
    PRIMARY KEY (org_id, role_key)
  );
  CREATE TABLE IF NOT EXISTS support_tickets (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    requester_id TEXT NOT NULL,
    category TEXT NOT NULL DEFAULT 'general',
    title TEXT NOT NULL,
    description TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'open',
    grant_support_access INTEGER NOT NULL DEFAULT 0,
    access_expires_at TEXT,
    diagnostic_json TEXT NOT NULL DEFAULT '{}',
    resolution_note TEXT NOT NULL DEFAULT '',
    resolved_by TEXT,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS collab_yjs_states (
    room_key TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    room_type TEXT NOT NULL,
    entity_id TEXT NOT NULL,
    state_b64 TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS org_subscriptions (
    org_id TEXT PRIMARY KEY,
    plan_code TEXT NOT NULL DEFAULT 'free_15',
    billing_cycle TEXT NOT NULL DEFAULT 'free',
    seats_limit INTEGER NOT NULL DEFAULT 15,
    unit_price_usd REAL NOT NULL DEFAULT 0,
    status TEXT NOT NULL DEFAULT 'active',
    current_period_start TEXT,
    current_period_end TEXT,
    payment_method TEXT NOT NULL DEFAULT 'none',
    card_brand TEXT NOT NULL DEFAULT '',
    card_last4 TEXT NOT NULL DEFAULT '',
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS billing_invoices (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL,
    actor_id TEXT NOT NULL,
    invoice_code TEXT NOT NULL UNIQUE,
    billing_cycle TEXT NOT NULL,
    seats INTEGER NOT NULL,
    unit_price_usd REAL NOT NULL,
    total_usd REAL NOT NULL,
    total_vnd INTEGER NOT NULL,
    payment_method TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'pending',
    qr_payload TEXT NOT NULL DEFAULT '',
    qr_image_url TEXT NOT NULL DEFAULT '',
    transfer_content TEXT NOT NULL DEFAULT '',
    card_brand TEXT NOT NULL DEFAULT '',
    card_last4 TEXT NOT NULL DEFAULT '',
    provider_ref TEXT NOT NULL DEFAULT '',
    paid_at TEXT,
    created_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS billing_settings (
    id TEXT PRIMARY KEY,
    bank_bin TEXT NOT NULL DEFAULT '970422',
    bank_name TEXT NOT NULL DEFAULT 'MB Bank',
    account_no TEXT NOT NULL DEFAULT '0988868686',
    account_name TEXT NOT NULL DEFAULT 'CONG TY TNHH EKOTECH AGENCY',
    usd_vnd_rate INTEGER NOT NULL DEFAULT 25500,
    card_gateway_mode TEXT NOT NULL DEFAULT 'sandbox_luhn',
    updated_at TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS chat_ads (
    id TEXT PRIMARY KEY,
    badge TEXT NOT NULL DEFAULT 'Tài trợ',
    title TEXT NOT NULL,
    subtitle TEXT NOT NULL,
    cta_label TEXT NOT NULL DEFAULT 'Xem thêm',
    cta_action TEXT NOT NULL DEFAULT 'billing',
    cta_url TEXT NOT NULL DEFAULT '',
    accent_tone TEXT NOT NULL DEFAULT 'navy',
    active INTEGER NOT NULL DEFAULT 1,
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
`);

ensureColumn('collab_yjs_states', 'reset_epoch', 'INTEGER NOT NULL DEFAULT 1');

export function ensureBillingAndAdsDefaults(dbInstance = db) {
  const now = new Date().toISOString();
  dbInstance
    .prepare(
      `INSERT OR IGNORE INTO billing_settings (id, bank_bin, bank_name, account_no, account_name, usd_vnd_rate, card_gateway_mode, updated_at)
       VALUES (?,?,?,?,?,?,?,?)`,
    )
    .run('default', '970422', 'MB Bank', '0988868686', 'CONG TY TNHH EKOTECH AGENCY', 25500, 'sandbox_luhn', now);

  const defaultAds = [
    {
      id: 'ad-pro-annual',
      badge: 'Gói Startup Pro',
      title: 'Mở rộng >15 nhân sự · Chỉ $1.99/user/tháng',
      subtitle: 'Thanh toán năm tiết kiệm 20.4%, bỏ hoàn toàn quảng cáo.',
      cta_label: 'Nâng cấp',
      cta_action: 'billing',
      cta_url: '',
      accent_tone: 'navy',
      sort_order: 1,
    },
    {
      id: 'ad-e2ee-vault',
      badge: 'EkoDrive',
      title: 'Lưu tệp của cả đội ở một nơi',
      subtitle: 'Tệp được mã hóa trên máy bạn trước khi tải lên.',
      cta_label: 'Mở Cloud',
      cta_action: 'cloud',
      cta_url: '',
      accent_tone: 'blue',
      sort_order: 2,
    },
    {
      id: 'ad-vietqr-auto',
      badge: 'Thanh toán nhanh',
      title: 'Thanh toán bằng thẻ quốc tế hoặc VietQR',
      subtitle: 'Thêm thành viên từ $2.50/người/tháng.',
      cta_label: 'Xem bảng giá',
      cta_action: 'billing',
      cta_url: '',
      accent_tone: 'slate',
      sort_order: 3,
    },
  ];
  const insAd = dbInstance.prepare(
    `INSERT OR IGNORE INTO chat_ads (id, badge, title, subtitle, cta_label, cta_action, cta_url, accent_tone, active, sort_order, created_at)
     VALUES (?,?,?,?,?,?,?,?,1,?,?)`,
  );
  for (const ad of defaultAds) {
    insAd.run(ad.id, ad.badge, ad.title, ad.subtitle, ad.cta_label, ad.cta_action, ad.cta_url, ad.accent_tone, ad.sort_order, now);
  }
  const hasEkotech = dbInstance.prepare("SELECT id FROM organizations WHERE id = 'org-ekotech'").get();
  if (hasEkotech) {
    dbInstance
      .prepare(
        `INSERT OR IGNORE INTO org_subscriptions (org_id, plan_code, billing_cycle, seats_limit, unit_price_usd, status, current_period_start, current_period_end, payment_method, updated_at)
         VALUES (?,?,?,?,?,?,?,?,?,?)`,
      )
      .run('org-ekotech', 'distributor', 'annual', 500, 0, 'active', now, null, 'none', now);
  }
  // Keep org-ekotech Enterprise at 50 GB; new/free orgs use getPlanStorageQuotaBytes (5 GB default)
  const quota50Gb = 50 * 1024 * 1024 * 1024;
  try {
    dbInstance.prepare("UPDATE organizations SET storage_quota_bytes = ? WHERE id = 'org-ekotech' AND storage_quota_bytes = 10737418240").run(quota50Gb);
  } catch {}
  // Upgrade wf-expense-tier default workflow with realistic Lark-style VAT branching Mind-Map if empty
  try {
    const wfExp = dbInstance.prepare("SELECT * FROM approval_workflows WHERE id = 'wf-expense-tier'").get();
    if (wfExp && (!wfExp.process_graph_json || wfExp.process_graph_json === '{}')) {
      const sampleGraph = {
        version: 1,
        start_label: 'Người gửi đề xuất',
        nodes: [
          {
            id: 'nd-gd-check',
            type: 'approver',
            label: 'Trưởng bộ phận kiểm tra',
            approver_role: 'manager',
            approver_id: 'u-giahuy',
            threshold_min_vnd: 0,
          },
          {
            id: 'nd-vat-branch',
            type: 'condition_router',
            label: 'Phân nhánh hình thức thanh toán & ngân sách',
            branches: [
              {
                id: 'br-vat-yes',
                name: 'Chuyển khoản công ty (VAT)',
                priority: 1,
                is_default: false,
                condition: { field: 'payment_method', operator: 'eq', value: 'Chuyển khoản công ty' },
                nodes: [
                  {
                    id: 'nd-gd-budget',
                    type: 'approver',
                    label: 'Giám đốc phê duyệt ngân sách',
                    approver_role: 'admin',
                    approver_id: 'u-minhanh',
                    threshold_min_vnd: 10000000,
                  },
                  {
                    id: 'nd-wh-vat',
                    type: 'webhook',
                    label: 'Webhook Kế toán lập lệnh chi & VAT',
                    event_name: 'approval.vat_invoice_queued',
                    webhook_url: '',
                  },
                ],
              },
              {
                id: 'br-vat-no',
                name: 'Tạm ứng cá nhân (Mặc định)',
                priority: 2,
                is_default: true,
                condition: null,
                nodes: [
                  {
                    id: 'nd-cc-ops',
                    type: 'cc',
                    label: 'Thông báo Vận hành theo dõi',
                    cc_user_ids: ['u-linhchi'],
                  },
                ],
              },
            ],
          },
        ],
      };
      dbInstance
        .prepare("UPDATE approval_workflows SET group_name = 'Tài chính', icon_key = 'receipt', process_graph_json = ?, settings_json = ? WHERE id = 'wf-expense-tier'")
        .run(
          JSON.stringify(sampleGraph),
          JSON.stringify({ dedup_mode: 'none', allow_revoke: true, quick_card_approval: true }),
        );
    }
  } catch {}
}
ensureBillingAndAdsDefaults(db);

db.exec(`
  CREATE INDEX IF NOT EXISTS idx_channels_org_type ON channels(org_id, type, created_at);
  CREATE INDEX IF NOT EXISTS idx_messages_channel_time ON messages(channel_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_messages_channel_created_desc ON messages(channel_id, created_at DESC);
  -- Thread replies: counted for every message shown (reply count, unread replies) and listed
  -- when a thread opens. Without these each count scanned the whole messages table.
  CREATE INDEX IF NOT EXISTS idx_messages_thread_root ON messages(thread_root_id) WHERE thread_root_id IS NOT NULL;
  CREATE INDEX IF NOT EXISTS idx_messages_channel_thread ON messages(channel_id, thread_root_id) WHERE thread_root_id IS NOT NULL;
  -- Unread counts walk a channel's messages after the last-read rowid.
  CREATE INDEX IF NOT EXISTS idx_messages_channel_rowid ON messages(channel_id);
  CREATE INDEX IF NOT EXISTS idx_huddle_messages_huddle_time ON huddle_messages(huddle_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_huddle_recordings_huddle_time ON huddle_recordings(huddle_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_tasks_org_due ON tasks(org_id, due_date);
  CREATE INDEX IF NOT EXISTS idx_tasks_org_created_desc ON tasks(org_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_docs_org_updated_desc ON docs(org_id, updated_at DESC);
  CREATE INDEX IF NOT EXISTS idx_docs_wiki_space ON docs(wiki_space_id, parent_id);
  CREATE INDEX IF NOT EXISTS idx_emails_org_created_desc ON emails(org_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_checkins_org_user_date ON checkins(org_id, user_id, work_date);
  CREATE INDEX IF NOT EXISTS idx_checkins_org_in ON checkins(org_id, checked_in_at);
  CREATE TABLE IF NOT EXISTS known_devices (
    user_id TEXT NOT NULL,
    device_key TEXT NOT NULL,
    label TEXT NOT NULL,
    first_seen_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL,
    last_ip TEXT,
    PRIMARY KEY (user_id, device_key)
  );
  CREATE INDEX IF NOT EXISTS idx_standups_org_created ON standups(org_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_kudos_org_created ON kudos(org_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_calendar_org_date ON calendar_events(org_id, event_date);
  CREATE INDEX IF NOT EXISTS idx_calendar_org_start ON calendar_events(org_id, start_at);
  CREATE INDEX IF NOT EXISTS idx_calendar_room_start ON calendar_events(org_id, room_id, start_at);
  CREATE INDEX IF NOT EXISTS idx_files_stored_name ON files(stored_name);
  CREATE INDEX IF NOT EXISTS idx_files_org_in_cloud ON files(org_id, in_cloud);
  CREATE INDEX IF NOT EXISTS idx_base_records_table_del_pos ON base_records(table_id, deleted_at, position);
  CREATE INDEX IF NOT EXISTS idx_cloud_files_org_trashed_upd ON cloud_files(org_id, trashed, updated_at);
  CREATE INDEX IF NOT EXISTS idx_cloud_files_folder ON cloud_files(folder_id);
  CREATE INDEX IF NOT EXISTS idx_cloud_file_versions_file_num ON cloud_file_versions(file_id, version_num);
  CREATE INDEX IF NOT EXISTS idx_cloud_shares_file ON cloud_shares(file_id);
  CREATE INDEX IF NOT EXISTS idx_approvals_org_status_created ON approvals(org_id, status, created_at);
  CREATE INDEX IF NOT EXISTS idx_approval_steps_approval_order ON approval_steps(approval_id, step_order);
  CREATE INDEX IF NOT EXISTS idx_approval_steps_approver ON approval_steps(approver_id);
  CREATE INDEX IF NOT EXISTS idx_channel_members_user ON channel_members(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);
  CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
  CREATE INDEX IF NOT EXISTS idx_huddles_org_active_started ON huddles(org_id, active, started_at);

  CREATE TABLE IF NOT EXISTS meeting_rooms (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    name TEXT NOT NULL,
    location TEXT NOT NULL DEFAULT '',
    capacity INTEGER NOT NULL DEFAULT 8,
    equipment_json TEXT NOT NULL DEFAULT '[]',
    active INTEGER NOT NULL DEFAULT 1,
    created_by TEXT,
    created_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_meeting_rooms_org ON meeting_rooms(org_id, active);

  CREATE TABLE IF NOT EXISTS calendar_subscriptions (
    user_id TEXT NOT NULL,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    token TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    rotated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, org_id)
  );

  CREATE TABLE IF NOT EXISTS mail_labels (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    color TEXT NOT NULL DEFAULT '#0052FF',
    created_at TEXT NOT NULL,
    UNIQUE(org_id, user_id, name)
  );
  CREATE INDEX IF NOT EXISTS idx_mail_labels_org_user ON mail_labels(org_id, user_id);

  CREATE TABLE IF NOT EXISTS mail_user_prefs (
    user_id TEXT NOT NULL,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    undo_send_seconds INTEGER NOT NULL DEFAULT 10,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, org_id)
  );

  CREATE TABLE IF NOT EXISTS email_rules (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    match_field TEXT NOT NULL DEFAULT 'subject',
    match_value TEXT NOT NULL,
    action_type TEXT NOT NULL DEFAULT 'label',
    action_value TEXT NOT NULL DEFAULT '',
    enabled INTEGER NOT NULL DEFAULT 1,
    created_at TEXT NOT NULL
  );

  CREATE TABLE IF NOT EXISTS email_signatures (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    user_id TEXT NOT NULL,
    name TEXT NOT NULL,
    content TEXT NOT NULL,
    is_default INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );

  CREATE INDEX IF NOT EXISTS idx_emails_org_owner_created ON emails(org_id, owner_user_id, created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_emails_org_owner_folder_sort ON emails(org_id, owner_user_id, folder, is_pinned DESC, created_at DESC, id DESC);
  CREATE INDEX IF NOT EXISTS idx_emails_snoozed ON emails(snoozed_until);
  CREATE INDEX IF NOT EXISTS idx_emails_send_after ON emails(folder, send_after);
  CREATE INDEX IF NOT EXISTS idx_notifications_user_read ON notifications(user_id, is_read);
  CREATE INDEX IF NOT EXISTS idx_notifications_user_org_created ON notifications(user_id, org_id, created_at DESC);
  CREATE TABLE IF NOT EXISTS cloud_permissions (
    id TEXT PRIMARY KEY,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    resource_type TEXT NOT NULL DEFAULT 'file',
    resource_id TEXT NOT NULL,
    target_type TEXT NOT NULL,
    target_id TEXT NOT NULL,
    permission TEXT NOT NULL DEFAULT 'view',
    granted_by TEXT NOT NULL,
    created_at TEXT NOT NULL,
    UNIQUE(resource_type, resource_id, target_type, target_id)
  );
  CREATE INDEX IF NOT EXISTS idx_cloud_perms_res ON cloud_permissions(resource_type, resource_id);
  CREATE INDEX IF NOT EXISTS idx_cloud_perms_target ON cloud_permissions(org_id, target_type, target_id);
  CREATE INDEX IF NOT EXISTS idx_push_sub_user ON push_subscriptions(user_id);
  CREATE INDEX IF NOT EXISTS idx_notif_dedup_time ON notification_dedup(created_at);
  CREATE INDEX IF NOT EXISTS idx_org_keys_org_active ON org_keys(org_id, active);
  DROP INDEX IF EXISTS idx_audit_org_created;
  CREATE INDEX IF NOT EXISTS idx_audit_org_created_id ON audit_logs(org_id, created_at, id);
  CREATE INDEX IF NOT EXISTS idx_emails_message_id ON emails(message_id);
  CREATE INDEX IF NOT EXISTS idx_emails_thread_id ON emails(thread_id);
  CREATE INDEX IF NOT EXISTS idx_mail_outbox_status ON mail_outbox(status, next_retry_at);
  CREATE INDEX IF NOT EXISTS idx_mesh_repair_org_time ON mesh_repair_logs(org_id, created_at);
  CREATE INDEX IF NOT EXISTS idx_support_tickets_org_status ON support_tickets(org_id, status, created_at DESC);

  CREATE TABLE IF NOT EXISTS channel_reads (
    user_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    last_read_message_id TEXT,
    last_read_at TEXT NOT NULL,
    last_read_rowid INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, channel_id)
  );
  CREATE INDEX IF NOT EXISTS idx_channel_reads_ch ON channel_reads(channel_id);

  CREATE TABLE IF NOT EXISTS thread_reads (
    user_id TEXT NOT NULL,
    thread_root_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    last_read_at TEXT NOT NULL,
    last_read_rowid INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, thread_root_id)
  );
  CREATE INDEX IF NOT EXISTS idx_thread_reads_user_ch ON thread_reads(user_id, channel_id);
  CREATE TABLE IF NOT EXISTS thread_follows (
    thread_root_id TEXT NOT NULL,
    user_id TEXT NOT NULL,
    following INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (thread_root_id, user_id)
  );

  CREATE TABLE IF NOT EXISTS message_edit_history (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    editor_id TEXT NOT NULL,
    previous_content TEXT NOT NULL,
    new_content TEXT NOT NULL,
    edited_at TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS idx_msg_edit_hist_msg ON message_edit_history(message_id, edited_at DESC);

  CREATE TABLE IF NOT EXISTS message_drafts (
    user_id TEXT NOT NULL,
    channel_id TEXT NOT NULL,
    org_id TEXT NOT NULL DEFAULT 'org-ekotech',
    content TEXT NOT NULL DEFAULT '',
    reply_to_id TEXT,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (user_id, channel_id)
  );
  CREATE INDEX IF NOT EXISTS idx_message_drafts_user_org ON message_drafts(user_id, org_id);
`);
ensureColumn('channel_members', 'notification_mode', "TEXT NOT NULL DEFAULT 'all'");
ensureColumn('channel_members', 'muted_until', 'TEXT');
ensureColumn('scheduled_messages', 'error_reason', 'TEXT');
ensureColumn('email_signatures', 'account_id', 'TEXT');
ensureColumn('email_signatures', 'apply_on_reply', 'INTEGER NOT NULL DEFAULT 1');
ensureColumn('email_signatures', 'apply_on_forward', 'INTEGER NOT NULL DEFAULT 1');
try {
  db.exec("UPDATE channel_members SET notification_mode = 'mute' WHERE muted = 1 AND notification_mode = 'all'");
} catch {}

export function foldVietnameseText(raw) {
  return String(raw || '').replace(/đ/g, 'd').replace(/Đ/g, 'D');
}

export function buildFtsMatchQuery(raw) {
  const cleaned = String(raw || '')
    .replace(/["*^():{}\[\]\\/-]+/g, ' ')
    .trim();
  if (!cleaned) return '';
  const tokens = cleaned
    .split(/\s+/)
    .map((t) => t.trim())
    .filter((t) => t.length > 0)
    .slice(0, 8);
  if (tokens.length === 0) return '';
  return tokens.map((t) => `"${t}"*`).join(' ');
}

export function searchFtsIds(tableName, orgId, rawQuery, limit = 25) {
  const matchExpr = buildFtsMatchQuery(rawQuery);
  if (!matchExpr) return [];

  const allowed = new Set(['fts_docs', 'fts_tasks', 'fts_emails', 'messages_fts', 'emails_fts']);
  if (!allowed.has(tableName)) return [];
  try {
    return db
      .prepare(`SELECT id FROM ${tableName} WHERE org_id = ? AND ${tableName} MATCH ? ORDER BY bm25(${tableName}) LIMIT ?`)
      .all(orgId || 'org-ekotech', matchExpr, Math.max(1, Math.min(100, Number(limit) || 25)))
      .map((r) => r.id);
  } catch {
    return [];
  }
}

export function rebuildFts5Index() {
  db.exec(`
    DELETE FROM messages_fts;
    INSERT INTO messages_fts (id, channel_id, org_id, content, content_fold)
      SELECT m.id, m.channel_id, COALESCE(c.org_id, 'org-ekotech'), COALESCE(m.content, ''),
             REPLACE(REPLACE(COALESCE(m.content, ''), 'đ', 'd'), 'Đ', 'D')
      FROM messages m LEFT JOIN channels c ON c.id = m.channel_id
      WHERE COALESCE(m.recalled, 0) = 0;

    DELETE FROM fts_docs;
    INSERT INTO fts_docs (id, org_id, title, body)
      SELECT id, COALESCE(org_id, 'org-ekotech'), COALESCE(title, ''), COALESCE(blocks_json, '') FROM docs;

    DELETE FROM fts_tasks;
    INSERT INTO fts_tasks (id, org_id, title, description)
      SELECT id, COALESCE(org_id, 'org-ekotech'), COALESCE(title, ''), COALESCE(description, '') FROM tasks;

    DELETE FROM fts_emails;
    INSERT INTO fts_emails (id, org_id, subject, body, sender)
      SELECT id, COALESCE(org_id, 'org-ekotech'), COALESCE(subject, ''), COALESCE(body, ''), COALESCE(from_name, '') || ' ' || COALESCE(from_email, '') FROM emails;

    DELETE FROM emails_fts;
    INSERT INTO emails_fts (id, org_id, owner_user_id, subject, body, sender, recipients, text_fold)
      SELECT
        id,
        COALESCE(org_id, 'org-ekotech'),
        COALESCE(owner_user_id, ''),
        COALESCE(subject, ''),
        COALESCE(body, ''),
        COALESCE(from_name, '') || ' ' || COALESCE(from_email, ''),
        COALESCE(to_emails_json, '[]') || ' ' || COALESCE(cc_emails_json, '[]'),
        REPLACE(REPLACE(COALESCE(subject, '') || ' ' || COALESCE(body, '') || ' ' || COALESCE(from_name, '') || ' ' || COALESCE(from_email, '') || ' ' || COALESCE(to_emails_json, '[]'), 'đ', 'd'), 'Đ', 'D')
      FROM emails;

    DELETE FROM fts_global_extra;
    INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      SELECT id, 'event', COALESCE(org_id, 'org-ekotech'), COALESCE(title, ''), COALESCE(description, '') || ' ' || COALESCE(room_or_link, ''),
             REPLACE(REPLACE(COALESCE(title, '') || ' ' || COALESCE(description, '') || ' ' || COALESCE(room_or_link, ''), 'đ', 'd'), 'Đ', 'D')
      FROM calendar_events;
    INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      SELECT id, 'approval', COALESCE(org_id, 'org-ekotech'), COALESCE(title, ''), COALESCE(reason, '') || ' ' || COALESCE(date_range, ''),
             REPLACE(REPLACE(COALESCE(title, '') || ' ' || COALESCE(reason, '') || ' ' || COALESCE(date_range, ''), 'đ', 'd'), 'Đ', 'D')
      FROM approvals;
    INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      SELECT id, 'okr', COALESCE(org_id, 'org-ekotech'), COALESCE(objective, ''), COALESCE(owner_dept, '') || ' ' || COALESCE(key_results_json, ''),
             REPLACE(REPLACE(COALESCE(objective, '') || ' ' || COALESCE(owner_dept, '') || ' ' || COALESCE(key_results_json, ''), 'đ', 'd'), 'Đ', 'D')
      FROM okrs;
    INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      SELECT id, 'moment', COALESCE(org_id, 'org-ekotech'), COALESCE(category, ''), COALESCE(content, ''),
             REPLACE(REPLACE(COALESCE(category, '') || ' ' || COALESCE(content, ''), 'đ', 'd'), 'Đ', 'D')
      FROM moments_posts;
    INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      SELECT id, 'lingo', COALESCE(org_id, 'org-ekotech'), COALESCE(term, ''), COALESCE(aliases_json, '') || ' ' || COALESCE(definition, ''),
             REPLACE(REPLACE(COALESCE(term, '') || ' ' || COALESCE(aliases_json, '') || ' ' || COALESCE(definition, ''), 'đ', 'd'), 'Đ', 'D')
      FROM lingo_terms;
    INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      SELECT id, 'base_table', COALESCE(org_id, 'org-ekotech'), COALESCE(name, ''), COALESCE(description, ''),
             REPLACE(REPLACE(COALESCE(name, '') || ' ' || COALESCE(description, ''), 'đ', 'd'), 'Đ', 'D')
      FROM base_tables;
    INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      SELECT r.id, 'base_record', COALESCE(bt.org_id, 'org-ekotech'), COALESCE(bt.name, ''), COALESCE(r.values_json, ''),
             REPLACE(REPLACE(COALESCE(bt.name, '') || ' ' || COALESCE(r.values_json, ''), 'đ', 'd'), 'Đ', 'D')
      FROM base_records r LEFT JOIN base_tables bt ON bt.id = r.table_id
      WHERE r.deleted_at IS NULL;
    INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      SELECT id, 'file', COALESCE(org_id, 'org-ekotech'), COALESCE(name, ''), COALESCE(mime_type, ''),
             REPLACE(REPLACE(COALESCE(name, '') || ' ' || COALESCE(mime_type, ''), 'đ', 'd'), 'Đ', 'D')
      FROM cloud_files WHERE COALESCE(trashed, 0) = 0;
  `);
}

export function ensureFts5Search() {
  db.exec(`
    -- fts_messages was an older copy of messages_fts (same text and tokenizer, without channel_id
    -- or the folded column). Every reader now uses messages_fts, so drop the copy and its triggers.
    DROP TRIGGER IF EXISTS trg_fts_messages_ai;
    DROP TRIGGER IF EXISTS trg_fts_messages_au;
    DROP TRIGGER IF EXISTS trg_fts_messages_ad;
    DROP TABLE IF EXISTS fts_messages;
    CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
      id UNINDEXED,
      channel_id UNINDEXED,
      org_id UNINDEXED,
      content,
      content_fold,
      tokenize = 'unicode61 remove_diacritics 2'
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS fts_docs USING fts5(
      id UNINDEXED,
      org_id UNINDEXED,
      title,
      body,
      tokenize = 'unicode61 remove_diacritics 2'
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS fts_tasks USING fts5(
      id UNINDEXED,
      org_id UNINDEXED,
      title,
      description,
      tokenize = 'unicode61 remove_diacritics 2'
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS fts_emails USING fts5(
      id UNINDEXED,
      org_id UNINDEXED,
      subject,
      body,
      sender,
      tokenize = 'unicode61 remove_diacritics 2'
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS emails_fts USING fts5(
      id UNINDEXED,
      org_id UNINDEXED,
      owner_user_id UNINDEXED,
      subject,
      body,
      sender,
      recipients,
      text_fold,
      tokenize = 'unicode61 remove_diacritics 2'
    );
    CREATE VIRTUAL TABLE IF NOT EXISTS fts_global_extra USING fts5(
      id UNINDEXED,
      entity_type UNINDEXED,
      org_id UNINDEXED,
      title,
      body,
      text_fold,
      tokenize = 'unicode61 remove_diacritics 2'
    );

    CREATE TRIGGER IF NOT EXISTS trg_messages_fts_ai AFTER INSERT ON messages WHEN COALESCE(NEW.recalled, 0) = 0 BEGIN
      INSERT INTO messages_fts (id, channel_id, org_id, content, content_fold)
      VALUES (
        NEW.id,
        NEW.channel_id,
        COALESCE((SELECT org_id FROM channels WHERE id = NEW.channel_id), 'org-ekotech'),
        COALESCE(NEW.content, ''),
        REPLACE(REPLACE(COALESCE(NEW.content, ''), 'đ', 'd'), 'Đ', 'D')
      );
    END;
    -- Only edits that change what is searchable rewrite the index. Reactions, pins, read marks
    -- and the like update other columns and must not delete and re-insert the FTS row.
    -- Dropped first so databases created with the old "AFTER UPDATE ON messages" form pick it up.
    DROP TRIGGER IF EXISTS trg_messages_fts_au;
    CREATE TRIGGER trg_messages_fts_au AFTER UPDATE OF content, recalled, channel_id ON messages BEGIN
      DELETE FROM messages_fts WHERE id = OLD.id;
      INSERT INTO messages_fts (id, channel_id, org_id, content, content_fold)
      SELECT
        NEW.id,
        NEW.channel_id,
        COALESCE((SELECT org_id FROM channels WHERE id = NEW.channel_id), 'org-ekotech'),
        COALESCE(NEW.content, ''),
        REPLACE(REPLACE(COALESCE(NEW.content, ''), 'đ', 'd'), 'Đ', 'D')
      WHERE COALESCE(NEW.recalled, 0) = 0;
    END;
    CREATE TRIGGER IF NOT EXISTS trg_messages_fts_ad AFTER DELETE ON messages BEGIN
      DELETE FROM messages_fts WHERE id = OLD.id;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_fts_docs_ai AFTER INSERT ON docs BEGIN
      INSERT INTO fts_docs (id, org_id, title, body)
      VALUES (NEW.id, COALESCE(NEW.org_id, 'org-ekotech'), COALESCE(NEW.title, ''), COALESCE(NEW.blocks_json, ''));
    END;
    CREATE TRIGGER IF NOT EXISTS trg_fts_docs_au AFTER UPDATE ON docs BEGIN
      DELETE FROM fts_docs WHERE id = OLD.id;
      INSERT INTO fts_docs (id, org_id, title, body)
      VALUES (NEW.id, COALESCE(NEW.org_id, 'org-ekotech'), COALESCE(NEW.title, ''), COALESCE(NEW.blocks_json, ''));
    END;
    CREATE TRIGGER IF NOT EXISTS trg_fts_docs_ad AFTER DELETE ON docs BEGIN
      DELETE FROM fts_docs WHERE id = OLD.id;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_fts_tasks_ai AFTER INSERT ON tasks BEGIN
      INSERT INTO fts_tasks (id, org_id, title, description)
      VALUES (NEW.id, COALESCE(NEW.org_id, 'org-ekotech'), COALESCE(NEW.title, ''), COALESCE(NEW.description, ''));
    END;
    CREATE TRIGGER IF NOT EXISTS trg_fts_tasks_au AFTER UPDATE ON tasks BEGIN
      DELETE FROM fts_tasks WHERE id = OLD.id;
      INSERT INTO fts_tasks (id, org_id, title, description)
      VALUES (NEW.id, COALESCE(NEW.org_id, 'org-ekotech'), COALESCE(NEW.title, ''), COALESCE(NEW.description, ''));
    END;
    CREATE TRIGGER IF NOT EXISTS trg_fts_tasks_ad AFTER DELETE ON tasks BEGIN
      DELETE FROM fts_tasks WHERE id = OLD.id;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_fts_emails_ai AFTER INSERT ON emails BEGIN
      INSERT INTO fts_emails (id, org_id, subject, body, sender)
      VALUES (NEW.id, COALESCE(NEW.org_id, 'org-ekotech'), COALESCE(NEW.subject, ''), COALESCE(NEW.body, ''), COALESCE(NEW.from_name, '') || ' ' || COALESCE(NEW.from_email, ''));
    END;
    CREATE TRIGGER IF NOT EXISTS trg_fts_emails_au AFTER UPDATE ON emails BEGIN
      DELETE FROM fts_emails WHERE id = OLD.id;
      INSERT INTO fts_emails (id, org_id, subject, body, sender)
      VALUES (NEW.id, COALESCE(NEW.org_id, 'org-ekotech'), COALESCE(NEW.subject, ''), COALESCE(NEW.body, ''), COALESCE(NEW.from_name, '') || ' ' || COALESCE(NEW.from_email, ''));
    END;
    CREATE TRIGGER IF NOT EXISTS trg_fts_emails_ad AFTER DELETE ON emails BEGIN
      DELETE FROM fts_emails WHERE id = OLD.id;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_emails_fts_ai AFTER INSERT ON emails BEGIN
      INSERT INTO emails_fts (id, org_id, owner_user_id, subject, body, sender, recipients, text_fold)
      VALUES (
        NEW.id,
        COALESCE(NEW.org_id, 'org-ekotech'),
        COALESCE(NEW.owner_user_id, ''),
        COALESCE(NEW.subject, ''),
        COALESCE(NEW.body, ''),
        COALESCE(NEW.from_name, '') || ' ' || COALESCE(NEW.from_email, ''),
        COALESCE(NEW.to_emails_json, '[]') || ' ' || COALESCE(NEW.cc_emails_json, '[]'),
        REPLACE(REPLACE(COALESCE(NEW.subject, '') || ' ' || COALESCE(NEW.body, '') || ' ' || COALESCE(NEW.from_name, '') || ' ' || COALESCE(NEW.from_email, '') || ' ' || COALESCE(NEW.to_emails_json, '[]'), 'đ', 'd'), 'Đ', 'D')
      );
    END;
    CREATE TRIGGER IF NOT EXISTS trg_emails_fts_au AFTER UPDATE ON emails BEGIN
      DELETE FROM emails_fts WHERE id = OLD.id;
      INSERT INTO emails_fts (id, org_id, owner_user_id, subject, body, sender, recipients, text_fold)
      VALUES (
        NEW.id,
        COALESCE(NEW.org_id, 'org-ekotech'),
        COALESCE(NEW.owner_user_id, ''),
        COALESCE(NEW.subject, ''),
        COALESCE(NEW.body, ''),
        COALESCE(NEW.from_name, '') || ' ' || COALESCE(NEW.from_email, ''),
        COALESCE(NEW.to_emails_json, '[]') || ' ' || COALESCE(NEW.cc_emails_json, '[]'),
        REPLACE(REPLACE(COALESCE(NEW.subject, '') || ' ' || COALESCE(NEW.body, '') || ' ' || COALESCE(NEW.from_name, '') || ' ' || COALESCE(NEW.from_email, '') || ' ' || COALESCE(NEW.to_emails_json, '[]'), 'đ', 'd'), 'Đ', 'D')
      );
    END;
    CREATE TRIGGER IF NOT EXISTS trg_emails_fts_ad AFTER DELETE ON emails BEGIN
      DELETE FROM emails_fts WHERE id = OLD.id;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_fge_event_ai AFTER INSERT ON calendar_events BEGIN
      INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      VALUES (NEW.id, 'event', COALESCE(NEW.org_id, 'org-ekotech'), COALESCE(NEW.title, ''), COALESCE(NEW.description, '') || ' ' || COALESCE(NEW.room_or_link, ''),
              REPLACE(REPLACE(COALESCE(NEW.title, '') || ' ' || COALESCE(NEW.description, '') || ' ' || COALESCE(NEW.room_or_link, ''), 'đ', 'd'), 'Đ', 'D'));
    END;
    CREATE TRIGGER IF NOT EXISTS trg_fge_event_au AFTER UPDATE ON calendar_events BEGIN
      DELETE FROM fts_global_extra WHERE entity_type = 'event' AND id = OLD.id;
      INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      VALUES (NEW.id, 'event', COALESCE(NEW.org_id, 'org-ekotech'), COALESCE(NEW.title, ''), COALESCE(NEW.description, '') || ' ' || COALESCE(NEW.room_or_link, ''),
              REPLACE(REPLACE(COALESCE(NEW.title, '') || ' ' || COALESCE(NEW.description, '') || ' ' || COALESCE(NEW.room_or_link, ''), 'đ', 'd'), 'Đ', 'D'));
    END;
    CREATE TRIGGER IF NOT EXISTS trg_fge_event_ad AFTER DELETE ON calendar_events BEGIN
      DELETE FROM fts_global_extra WHERE entity_type = 'event' AND id = OLD.id;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_fge_approval_ai AFTER INSERT ON approvals BEGIN
      INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      VALUES (NEW.id, 'approval', COALESCE(NEW.org_id, 'org-ekotech'), COALESCE(NEW.title, ''), COALESCE(NEW.reason, '') || ' ' || COALESCE(NEW.date_range, ''),
              REPLACE(REPLACE(COALESCE(NEW.title, '') || ' ' || COALESCE(NEW.reason, '') || ' ' || COALESCE(NEW.date_range, ''), 'đ', 'd'), 'Đ', 'D'));
    END;
    CREATE TRIGGER IF NOT EXISTS trg_fge_approval_au AFTER UPDATE ON approvals BEGIN
      DELETE FROM fts_global_extra WHERE entity_type = 'approval' AND id = OLD.id;
      INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      VALUES (NEW.id, 'approval', COALESCE(NEW.org_id, 'org-ekotech'), COALESCE(NEW.title, ''), COALESCE(NEW.reason, '') || ' ' || COALESCE(NEW.date_range, ''),
              REPLACE(REPLACE(COALESCE(NEW.title, '') || ' ' || COALESCE(NEW.reason, '') || ' ' || COALESCE(NEW.date_range, ''), 'đ', 'd'), 'Đ', 'D'));
    END;
    CREATE TRIGGER IF NOT EXISTS trg_fge_approval_ad AFTER DELETE ON approvals BEGIN
      DELETE FROM fts_global_extra WHERE entity_type = 'approval' AND id = OLD.id;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_fge_okr_ai AFTER INSERT ON okrs BEGIN
      INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      VALUES (NEW.id, 'okr', COALESCE(NEW.org_id, 'org-ekotech'), COALESCE(NEW.objective, ''), COALESCE(NEW.owner_dept, '') || ' ' || COALESCE(NEW.key_results_json, ''),
              REPLACE(REPLACE(COALESCE(NEW.objective, '') || ' ' || COALESCE(NEW.owner_dept, '') || ' ' || COALESCE(NEW.key_results_json, ''), 'đ', 'd'), 'Đ', 'D'));
    END;
    CREATE TRIGGER IF NOT EXISTS trg_fge_okr_au AFTER UPDATE ON okrs BEGIN
      DELETE FROM fts_global_extra WHERE entity_type = 'okr' AND id = OLD.id;
      INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      VALUES (NEW.id, 'okr', COALESCE(NEW.org_id, 'org-ekotech'), COALESCE(NEW.objective, ''), COALESCE(NEW.owner_dept, '') || ' ' || COALESCE(NEW.key_results_json, ''),
              REPLACE(REPLACE(COALESCE(NEW.objective, '') || ' ' || COALESCE(NEW.owner_dept, '') || ' ' || COALESCE(NEW.key_results_json, ''), 'đ', 'd'), 'Đ', 'D'));
    END;
    CREATE TRIGGER IF NOT EXISTS trg_fge_okr_ad AFTER DELETE ON okrs BEGIN
      DELETE FROM fts_global_extra WHERE entity_type = 'okr' AND id = OLD.id;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_fge_moment_ai AFTER INSERT ON moments_posts BEGIN
      INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      VALUES (NEW.id, 'moment', COALESCE(NEW.org_id, 'org-ekotech'), COALESCE(NEW.category, ''), COALESCE(NEW.content, ''),
              REPLACE(REPLACE(COALESCE(NEW.category, '') || ' ' || COALESCE(NEW.content, ''), 'đ', 'd'), 'Đ', 'D'));
    END;
    CREATE TRIGGER IF NOT EXISTS trg_fge_moment_au AFTER UPDATE ON moments_posts BEGIN
      DELETE FROM fts_global_extra WHERE entity_type = 'moment' AND id = OLD.id;
      INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      VALUES (NEW.id, 'moment', COALESCE(NEW.org_id, 'org-ekotech'), COALESCE(NEW.category, ''), COALESCE(NEW.content, ''),
              REPLACE(REPLACE(COALESCE(NEW.category, '') || ' ' || COALESCE(NEW.content, ''), 'đ', 'd'), 'Đ', 'D'));
    END;
    CREATE TRIGGER IF NOT EXISTS trg_fge_moment_ad AFTER DELETE ON moments_posts BEGIN
      DELETE FROM fts_global_extra WHERE entity_type = 'moment' AND id = OLD.id;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_fge_lingo_ai AFTER INSERT ON lingo_terms BEGIN
      INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      VALUES (NEW.id, 'lingo', COALESCE(NEW.org_id, 'org-ekotech'), COALESCE(NEW.term, ''), COALESCE(NEW.aliases_json, '') || ' ' || COALESCE(NEW.definition, ''),
              REPLACE(REPLACE(COALESCE(NEW.term, '') || ' ' || COALESCE(NEW.aliases_json, '') || ' ' || COALESCE(NEW.definition, ''), 'đ', 'd'), 'Đ', 'D'));
    END;
    CREATE TRIGGER IF NOT EXISTS trg_fge_lingo_au AFTER UPDATE ON lingo_terms BEGIN
      DELETE FROM fts_global_extra WHERE entity_type = 'lingo' AND id = OLD.id;
      INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      VALUES (NEW.id, 'lingo', COALESCE(NEW.org_id, 'org-ekotech'), COALESCE(NEW.term, ''), COALESCE(NEW.aliases_json, '') || ' ' || COALESCE(NEW.definition, ''),
              REPLACE(REPLACE(COALESCE(NEW.term, '') || ' ' || COALESCE(NEW.aliases_json, '') || ' ' || COALESCE(NEW.definition, ''), 'đ', 'd'), 'Đ', 'D'));
    END;
    CREATE TRIGGER IF NOT EXISTS trg_fge_lingo_ad AFTER DELETE ON lingo_terms BEGIN
      DELETE FROM fts_global_extra WHERE entity_type = 'lingo' AND id = OLD.id;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_fge_btable_ai AFTER INSERT ON base_tables BEGIN
      INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      VALUES (NEW.id, 'base_table', COALESCE(NEW.org_id, 'org-ekotech'), COALESCE(NEW.name, ''), COALESCE(NEW.description, ''),
              REPLACE(REPLACE(COALESCE(NEW.name, '') || ' ' || COALESCE(NEW.description, ''), 'đ', 'd'), 'Đ', 'D'));
    END;
    CREATE TRIGGER IF NOT EXISTS trg_fge_btable_au AFTER UPDATE ON base_tables BEGIN
      DELETE FROM fts_global_extra WHERE entity_type = 'base_table' AND id = OLD.id;
      INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      VALUES (NEW.id, 'base_table', COALESCE(NEW.org_id, 'org-ekotech'), COALESCE(NEW.name, ''), COALESCE(NEW.description, ''),
              REPLACE(REPLACE(COALESCE(NEW.name, '') || ' ' || COALESCE(NEW.description, ''), 'đ', 'd'), 'Đ', 'D'));
    END;
    CREATE TRIGGER IF NOT EXISTS trg_fge_btable_ad AFTER DELETE ON base_tables BEGIN
      DELETE FROM fts_global_extra WHERE entity_type = 'base_table' AND id = OLD.id;
    END;

    DROP TRIGGER IF EXISTS trg_fge_brecord_ai;
    CREATE TRIGGER trg_fge_brecord_ai AFTER INSERT ON base_records WHEN NEW.deleted_at IS NULL BEGIN
      INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      VALUES (
        NEW.id, 'base_record',
        COALESCE((SELECT org_id FROM base_tables WHERE id = NEW.table_id), 'org-ekotech'),
        COALESCE((SELECT name FROM base_tables WHERE id = NEW.table_id), ''),
        COALESCE(NEW.values_json, ''),
        REPLACE(REPLACE(COALESCE((SELECT name FROM base_tables WHERE id = NEW.table_id), '') || ' ' || COALESCE(NEW.values_json, ''), 'đ', 'd'), 'Đ', 'D')
      );
    END;
    DROP TRIGGER IF EXISTS trg_fge_brecord_au;
    CREATE TRIGGER trg_fge_brecord_au AFTER UPDATE ON base_records BEGIN
      DELETE FROM fts_global_extra WHERE entity_type = 'base_record' AND id = OLD.id;
      INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      SELECT
        NEW.id, 'base_record',
        COALESCE((SELECT org_id FROM base_tables WHERE id = NEW.table_id), 'org-ekotech'),
        COALESCE((SELECT name FROM base_tables WHERE id = NEW.table_id), ''),
        COALESCE(NEW.values_json, ''),
        REPLACE(REPLACE(COALESCE((SELECT name FROM base_tables WHERE id = NEW.table_id), '') || ' ' || COALESCE(NEW.values_json, ''), 'đ', 'd'), 'Đ', 'D')
      WHERE NEW.deleted_at IS NULL;
    END;
    CREATE TRIGGER IF NOT EXISTS trg_fge_brecord_ad AFTER DELETE ON base_records BEGIN
      DELETE FROM fts_global_extra WHERE entity_type = 'base_record' AND id = OLD.id;
    END;

    CREATE TRIGGER IF NOT EXISTS trg_fge_file_ai AFTER INSERT ON cloud_files WHEN COALESCE(NEW.trashed, 0) = 0 BEGIN
      INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      VALUES (NEW.id, 'file', COALESCE(NEW.org_id, 'org-ekotech'), COALESCE(NEW.name, ''), COALESCE(NEW.mime_type, ''),
              REPLACE(REPLACE(COALESCE(NEW.name, '') || ' ' || COALESCE(NEW.mime_type, ''), 'đ', 'd'), 'Đ', 'D'));
    END;
    CREATE TRIGGER IF NOT EXISTS trg_fge_file_au AFTER UPDATE ON cloud_files BEGIN
      DELETE FROM fts_global_extra WHERE entity_type = 'file' AND id = OLD.id;
      INSERT INTO fts_global_extra (id, entity_type, org_id, title, body, text_fold)
      SELECT NEW.id, 'file', COALESCE(NEW.org_id, 'org-ekotech'), COALESCE(NEW.name, ''), COALESCE(NEW.mime_type, ''),
             REPLACE(REPLACE(COALESCE(NEW.name, '') || ' ' || COALESCE(NEW.mime_type, ''), 'đ', 'd'), 'Đ', 'D')
      WHERE COALESCE(NEW.trashed, 0) = 0;
    END;
    CREATE TRIGGER IF NOT EXISTS trg_fge_file_ad AFTER DELETE ON cloud_files BEGIN
      DELETE FROM fts_global_extra WHERE entity_type = 'file' AND id = OLD.id;
    END;
  `);

  const msgCount = db.prepare('SELECT COUNT(*) as c FROM messages WHERE COALESCE(recalled, 0) = 0').get().c;
  const messagesFtsCount = db.prepare('SELECT COUNT(*) as c FROM messages_fts').get().c;
  const docCount = db.prepare('SELECT COUNT(*) as c FROM docs').get().c;
  const ftsDocCount = db.prepare('SELECT COUNT(*) as c FROM fts_docs').get().c;
  const taskCount = db.prepare('SELECT COUNT(*) as c FROM tasks').get().c;
  const ftsTaskCount = db.prepare('SELECT COUNT(*) as c FROM fts_tasks').get().c;
  const mailCount = db.prepare('SELECT COUNT(*) as c FROM emails').get().c;
  const ftsMailCount = db.prepare('SELECT COUNT(*) as c FROM fts_emails').get().c;
  const emailsFtsCount = db.prepare('SELECT COUNT(*) as c FROM emails_fts').get().c;
  const fgeSrcCount =
    db.prepare('SELECT COUNT(*) as c FROM calendar_events').get().c +
    db.prepare('SELECT COUNT(*) as c FROM approvals').get().c +
    db.prepare('SELECT COUNT(*) as c FROM okrs').get().c +
    db.prepare('SELECT COUNT(*) as c FROM moments_posts').get().c +
    db.prepare('SELECT COUNT(*) as c FROM lingo_terms').get().c +
    db.prepare('SELECT COUNT(*) as c FROM base_tables').get().c +
    db.prepare('SELECT COUNT(*) as c FROM base_records WHERE deleted_at IS NULL').get().c +
    db.prepare('SELECT COUNT(*) as c FROM cloud_files WHERE COALESCE(trashed, 0) = 0').get().c;
  const fgeCount = db.prepare('SELECT COUNT(*) as c FROM fts_global_extra').get().c;

  if (
    msgCount !== messagesFtsCount ||
    docCount !== ftsDocCount ||
    taskCount !== ftsTaskCount ||
    mailCount !== ftsMailCount ||
    mailCount !== emailsFtsCount ||
    fgeSrcCount !== fgeCount
  ) {
    rebuildFts5Index();
  }
}

ensureFts5Search();

export function parseJson(str, fallback) {
  if (!str) return fallback;
  try {
    return JSON.parse(str);
  } catch {
    return fallback;
  }
}

function cardPayloadFields(row) {
  const payload = parseJson(row.card_payload_json, null);
  if (row.card_type === 'poll' && payload?.anonymous) {
    const safe = anonymizePollPayload(payload);
    return { card_payload: safe, card_payload_json: JSON.stringify(safe) };
  }
  return { card_payload: payload };
}

// Anonymous polls never expose who voted: only a per-option count leaves the server.
export function anonymizePollPayload(payload) {
  if (!payload || !payload.anonymous || !Array.isArray(payload.options)) return payload;
  return {
    ...payload,
    options: payload.options.map((o) => {
      const ids = Array.isArray(o?.votes) ? o.votes : [];
      const count = ids.length ? ids.length : Math.max(0, Number(o?.count) || 0);
      return { id: o?.id, text: o?.text, votes: [], count };
    }),
  };
}

export function serializeMessage(row) {
  if (!row) return null;
  let content = row.content;
  if (typeof content === 'string' && content.startsWith('ekof1:')) {
    try {
      const orgId = row.org_id || (row.channel_id ? db.prepare('SELECT org_id FROM channels WHERE id = ?').get(row.channel_id)?.org_id : null) || 'org-ekotech';
      content = decryptField(content, { db, orgId, aad: `msg:${row.id}` });
    } catch {
      // Leave ciphertext marker intact if DEK/AAD mismatch so tampering stays detectable
    }
  }
  return {
    ...row,
    content,
    is_pinned: Boolean(row.is_pinned),
    is_urgent: Boolean(row.is_urgent),
    is_ding: Boolean(row.is_ding),
    ding_acks: parseJson(row.ding_acks_json, []),
    is_silent: Boolean(row.is_silent),
    recalled: Boolean(row.recalled),
    topic_id: row.topic_id || null,
    msg_type: row.msg_type || 'user',
    ...cardPayloadFields(row),
    attachments: parseJson(row.attachments_json, []),
    cloud_files: parseJson(row.cloud_files_json, []),
    mentions: parseJson(row.mentions_json, []),
    forwarded_from: parseJson(row.forwarded_from_json, null),
    reactions: parseJson(row.reactions_json, {}),
  };
}

function getMessageRowId(row) {
  if (row && Number.isFinite(Number(row.rowid)) && Number(row.rowid) > 0) {
    return Number(row.rowid);
  }
  if (!row?.id) return 0;
  return Number(db.prepare('SELECT rowid FROM messages WHERE id = ?').get(row.id)?.rowid || 0);
}

/**
 * Neutral message payload safe for multi-user WebSocket broadcasts.
 * Never includes per-user fields like `is_saved`, `saved`, or `thread_unread_count`.
 */
export function serializeMessageForBroadcast(row) {
  const m = serializeMessage(row);
  if (!m) return null;
  const msgRowId = getMessageRowId(row);
  const directReads = db.prepare('SELECT user_id FROM message_reads WHERE message_id = ?').all(m.id).map((r) => r.user_id);
  const readSet = new Set(directReads);
  if (!m.thread_root_id && msgRowId > 0) {
    const crUsers = db
      .prepare('SELECT user_id FROM channel_reads WHERE channel_id = ? AND last_read_rowid >= ?')
      .all(m.channel_id, msgRowId);
    for (const r of crUsers) readSet.add(r.user_id);
  }
  const threadCount = db.prepare('SELECT COUNT(*) as c FROM messages WHERE thread_root_id = ?').get(m.id)?.c || 0;
  const editCount = db.prepare('SELECT COUNT(*) as c FROM message_edit_history WHERE message_id = ?').get(m.id)?.c || 0;
  return {
    ...m,
    read_by: [...readSet],
    thread_reply_count: threadCount,
    edit_count: editCount,
  };
}

export function enrichMessageForUser(row, userId) {
  const m = serializeMessageForBroadcast(row);
  if (!m) return null;
  const saved = userId
    ? Boolean(db.prepare('SELECT 1 FROM saved_messages WHERE user_id = ? AND message_id = ?').get(userId, m.id))
    : false;
  let threadUnreadCount = 0;
  if (userId && !m.thread_root_id && m.thread_reply_count > 0) {
    const tr = db
      .prepare('SELECT last_read_rowid FROM thread_reads WHERE user_id = ? AND thread_root_id = ?')
      .get(userId, m.id);
    const lastReadRowid = Number(tr?.last_read_rowid || 0);
    threadUnreadCount =
      db
        .prepare(
          `SELECT COUNT(*) as c FROM messages
           WHERE thread_root_id = ? AND COALESCE(recalled, 0) = 0 AND sender_id != ? AND rowid > ?`,
        )
        .get(m.id, userId, lastReadRowid)?.c || 0;
  }
  let cardPayload = m.card_payload;
  if (userId && m.card_type === 'poll' && cardPayload?.anonymous && cardPayload.pollId) {
    const poll = db.prepare('SELECT options_json FROM polls WHERE id = ?').get(cardPayload.pollId);
    const mine = new Set(
      parseJson(poll?.options_json, [])
        .filter((o) => Array.isArray(o?.votes) && o.votes.includes(userId))
        .map((o) => o.id),
    );
    cardPayload = { ...cardPayload, options: (cardPayload.options || []).map((o) => ({ ...o, voted: mine.has(o.id) })) };
  }
  return {
    ...m,
    ...(cardPayload !== m.card_payload ? { card_payload: cardPayload } : {}),
    is_saved: saved,
    thread_unread_count: threadUnreadCount,
  };
}

export const PERSONAL_CHANNEL_ORG = 'personal';

export function canAccessChannel(channel, user) {
  if (!channel || !user) return false;
  const chOrg = channel.org_id || 'org-ekotech';
  if (chOrg === PERSONAL_CHANNEL_ORG) {
    // Personal DMs between contacts live outside any company and follow the
    // users across orgs: only the two members can see them.
    if (channel.type !== 'dm') return false;
    return Boolean(db.prepare('SELECT 1 FROM channel_members WHERE channel_id = ? AND user_id = ?').get(channel.id, user.id));
  }
  const userOrg = user.active_org_id || 'org-ekotech';
  if (chOrg !== userOrg) return false;
  const isMember = Boolean(db.prepare('SELECT 1 FROM channel_members WHERE channel_id = ? AND user_id = ?').get(channel.id, user.id));
  if (user.role_key === 'guest') {
    return channel.visibility === 'guest' && isMember;
  }
  if (channel.visibility === 'private' || channel.type === 'dm') {
    return isMember;
  }
  return isMember || channel.visibility === 'public' || channel.visibility === 'guest';
}

export function checkMessageMentionsUser(content, mentionsRaw, user) {
  if (!user) return false;
  const mentions = Array.isArray(mentionsRaw) ? mentionsRaw : parseJson(mentionsRaw, []);
  if (mentions.includes(user.id) || mentions.includes('all')) return true;
  // A broad mention counts only when the server kept "all" in mentions_json. In a big group a
  // regular member's broad mention is blocked (nobody is pinged), so its text alone must not count.
  const lower = String(content || '').toLowerCase();
  if (!lower) return false;
  const lowerName = String(user.name || '').toLowerCase().trim();
  if (lowerName && lower.includes(`@${lowerName}`)) return true;
  const lastWord = lowerName.split(/\s+/).pop();
  if (
    lastWord &&
    lastWord.length >= 2 &&
    new RegExp(`(^|\\s)@${lastWord.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(\\b|\\s|$)`, 'i').test(lower)
  ) {
    return true;
  }
  return false;
}

const UNREAD_COUNT_CAP = 1000;

export function enrichChannelForUser(channel, userId) {
  const members = db
    .prepare('SELECT user_id, member_role, muted, notification_mode, muted_until, pinned_chat, archived_at, joined_at FROM channel_members WHERE channel_id = ? ORDER BY joined_at ASC')
    .all(channel.id);
  const myMem = members.find((m) => m.user_id === userId);
  // A timed mute ("for 1 hour") ends by itself once its time passes.
  const muteExpired = Boolean(myMem?.muted_until && Date.parse(myMem.muted_until) <= Date.now());
  const notifMode = muteExpired
    ? 'all'
    : myMem?.notification_mode && ['all', 'mentions', 'mute'].includes(myMem.notification_mode)
      ? myMem.notification_mode
      : myMem?.muted
      ? 'mute'
      : 'all';
  const mutedUntil = !muteExpired && notifMode === 'mute' ? myMem?.muted_until || null : null;
  const lastMsg = db
    .prepare('SELECT id, channel_id, content, msg_type, recalled, created_at FROM messages WHERE channel_id = ? AND thread_root_id IS NULL ORDER BY created_at DESC LIMIT 1')
    .get(channel.id);
  let lastPreview = '';
  if (lastMsg) {
    // With field encryption on, the stored text is a code: show the readable text.
    const lastText = lastMsg.recalled ? '' : serializeMessage({ ...lastMsg, org_id: channel.org_id })?.content;
    lastPreview = lastMsg.recalled ? 'Tin nhắn đã thu hồi' : (lastText || 'Đã gửi tệp đính kèm');
  }

  let unreadCount = 0;
  let mentionCount = 0;
  let threadUnreadCount = 0;
  let draftContent = '';

  let lastReadAt = null;
  if (userId) {
    const cr = db
      .prepare('SELECT last_read_message_id, last_read_at, last_read_rowid FROM channel_reads WHERE user_id = ? AND channel_id = ?')
      .get(userId, channel.id);
    const lastReadRowid = Number(cr?.last_read_rowid || 0);
    lastReadAt = cr?.last_read_at || null;
    // Count unread in SQL and only pull rows that could mention someone, instead of loading
    // every unread message into memory (a channel never opened could hold thousands).
    const unreadWhere = `channel_id = ?
           AND thread_root_id IS NULL
           AND COALESCE(recalled, 0) = 0
           AND COALESCE(msg_type, 'user') != 'system'
           AND sender_id != ?
           AND rowid > ?`;
    // Badges show 99+ / 999+, so stop counting at UNREAD_COUNT_CAP rather than walking a
    // channel's whole history for someone who never opened it.
    unreadCount =
      db
        .prepare(`SELECT COUNT(*) AS c FROM (SELECT 1 FROM messages WHERE ${unreadWhere} LIMIT ${UNREAD_COUNT_CAP})`)
        .get(channel.id, userId, lastReadRowid)?.c || 0;
    if (unreadCount > 0) {
      // With more than UNREAD_COUNT_CAP unread, only look for mentions in the newest ones.
      let mentionFloor = lastReadRowid;
      if (unreadCount >= UNREAD_COUNT_CAP) {
        const edge = db
          .prepare('SELECT rowid AS r FROM messages WHERE channel_id = ? AND rowid > ? ORDER BY rowid DESC LIMIT 1 OFFSET ?')
          .get(channel.id, lastReadRowid, UNREAD_COUNT_CAP - 1);
        if (edge?.r) mentionFloor = Math.max(lastReadRowid, Number(edge.r) - 1);
      }
      const mentionCandidates = db
        .prepare(
          `SELECT content, mentions_json FROM messages
           WHERE ${unreadWhere}
             AND (COALESCE(mentions_json, '[]') != '[]' OR instr(content, '@') > 0)
           ORDER BY rowid DESC LIMIT ${UNREAD_COUNT_CAP}`,
        )
        .all(channel.id, userId, mentionFloor);
      const userObj = db.prepare('SELECT id, name FROM users WHERE id = ?').get(userId);
      for (const r of mentionCandidates) {
        if (checkMessageMentionsUser(r.content, r.mentions_json, userObj)) {
          mentionCount += 1;
        }
      }
    }
    threadUnreadCount =
      db
        .prepare(
          `SELECT COUNT(*) as c
           FROM messages m
           LEFT JOIN thread_reads tr ON tr.thread_root_id = m.thread_root_id AND tr.user_id = ?
           WHERE m.channel_id = ?
             AND m.thread_root_id IS NOT NULL
             AND COALESCE(m.recalled, 0) = 0
             AND m.sender_id != ?
             AND m.rowid > COALESCE(tr.last_read_rowid, 0)`,
        )
        .get(userId, channel.id, userId)?.c || 0;
    const draftRow = db
      .prepare('SELECT content FROM message_drafts WHERE user_id = ? AND channel_id = ?')
      .get(userId, channel.id);
    draftContent = draftRow?.content || '';
  }

  return {
    ...channel,
    channel_mode: channel.channel_mode || 'standard',
    members: members.map((m) => ({ user_id: m.user_id, member_role: m.member_role, joined_at: m.joined_at })),
    member_count: members.length,
    unread_count: unreadCount,
    mention_count: mentionCount,
    thread_unread_count: threadUnreadCount,
    notification_mode: notifMode,
    muted: notifMode === 'mute',
    muted_until: mutedUntil,
    pinned_chat: Boolean(myMem?.pinned_chat),
    archived: Boolean(myMem?.archived_at),
    draft_content: draftContent,
    last_message_preview: lastPreview,
    last_message_at: lastMsg?.created_at || channel.created_at,
    last_read_at: lastReadAt,
    ...(channel.org_id === PERSONAL_CHANNEL_ORG ? personalDmFields(channel, members, userId) : {}),
  };
}

// Progress of a task from its child tasks (parent_task_id) and checklist items.
// A checklist item that was promoted to a child task counts once, as the child.
export function computeSubtaskProgress(taskId, checklist = []) {
  const agg = db
    .prepare("SELECT COUNT(*) AS total, SUM(CASE WHEN status = 'done' THEN 1 ELSE 0 END) AS done FROM tasks WHERE parent_task_id = ?")
    .get(taskId) || {};
  const items = (checklist || []).filter((s) => s && !s.promoted_task_id);
  const childrenTotal = Number(agg.total || 0);
  const childrenDone = Number(agg.done || 0);
  const checklistTotal = items.length;
  const checklistDone = items.filter((s) => Boolean(s.done)).length;
  const total = childrenTotal + checklistTotal;
  const done = childrenDone + checklistDone;
  return {
    children_total: childrenTotal,
    children_done: childrenDone,
    checklist_total: checklistTotal,
    checklist_done: checklistDone,
    total,
    done,
    percent: total > 0 ? Math.round((done / total) * 100) : null,
  };
}

function personalDmFields(channel, members, userId) {
  const peer = personalDmPeer(members, userId);
  // Show the other person's name, as a DM inside a company does.
  return { is_personal: true, dm_peer: peer, name: peer?.name || channel.name };
}

function personalDmPeer(members, userId) {
  const peerId = members.find((m) => m.user_id !== userId)?.user_id;
  if (!peerId) return null;
  const u = db.prepare('SELECT id, name, avatar_initials, avatar_color, vibe_emoji, status FROM users WHERE id = ?').get(peerId);
  return u || null;
}

// Channels a user sees in the org they have open, plus their personal DMs with contacts.
export function listChannelRowsForUser(orgId, userId) {
  return db
    .prepare(
      `SELECT * FROM channels
       WHERE COALESCE(org_id, 'org-ekotech') = ?
          OR (org_id = 'personal' AND id IN (SELECT channel_id FROM channel_members WHERE user_id = ?))
       ORDER BY type ASC, created_at ASC`,
    )
    .all(orgId, userId || '');
}

export function serializeTask(row) {
  if (!row) return null;
  const commentCount = db.prepare('SELECT COUNT(*) as c FROM task_comments WHERE task_id = ?').get(row.id)?.c || 0;
  const activeTimer = db.prepare('SELECT id, user_id, started_at FROM task_time_logs WHERE task_id = ? AND ended_at IS NULL LIMIT 1').get(row.id) || null;
  const parsedAssignees = parseJson(row.assignee_ids_json, []);
  const assigneeIds = Array.isArray(parsedAssignees) && parsedAssignees.length > 0
    ? parsedAssignees
    : (row.assignee_id ? [row.assignee_id] : []);
  const followerIds = parseJson(row.follower_ids_json, []);
  const completedBy = parseJson(row.completed_by_json, []);
  const subtasksRaw = parseJson(row.subtasks_json, []);
  const subtaskProgress = computeSubtaskProgress(row.id, Array.isArray(subtasksRaw) ? subtasksRaw : []);
  const sourceChannel = row.source_channel_id
    ? db.prepare('SELECT name FROM channels WHERE id = ?').get(row.source_channel_id)
    : null;
  const listRefs = db
    .prepare(
      `SELECT i.list_id, i.section_id, i.position, l.name AS list_name, l.color AS list_color, s.name AS section_name
       FROM task_list_items i
       JOIN task_lists l ON l.id = i.list_id
       LEFT JOIN task_list_sections s ON s.id = i.section_id
       WHERE i.task_id = ?
       ORDER BY l.created_at ASC`,
    )
    .all(row.id);
  // A custom status counts only while it still matches the task's category: other code
  // paths (bulk edits, member check-offs, recurrence) change `status` directly.
  let customStatus = null;
  if (row.custom_status_id) {
    const st = db.prepare('SELECT id, name, color, category, list_id FROM task_statuses WHERE id = ?').get(row.custom_status_id);
    const cat = row.status === 'doing' ? 'in_progress' : row.status;
    if (st && st.category === cat) customStatus = { id: st.id, name: st.name, color: st.color, category: st.category, list_id: st.list_id || null };
  }
  return {
    ...row,
    custom_status_id: customStatus ? customStatus.id : null,
    custom_status: customStatus,
    project_id: row.project_id || 'proj-ekotech',
    sprint_id: row.sprint_id || null,
    story_points: Number(row.story_points || 0),
    okr_id: row.okr_id || null,
    created_by: row.created_by || null,
    visibility: row.visibility === 'private' ? 'private' : 'org',
    position: Number(row.position ?? 0),
    source_channel_name: sourceChannel?.name || null,
    lists: listRefs.map((r) => ({
      list_id: r.list_id,
      list_name: r.list_name,
      list_color: r.list_color,
      section_id: r.section_id || null,
      section_name: r.section_name || null,
      position: Number(r.position ?? 1000),
    })),
    actual_minutes: Number(row.actual_minutes || 0),
    assignee_id: assigneeIds[0] || row.assignee_id || null,
    assignee_ids: assigneeIds,
    follower_ids: Array.isArray(followerIds) ? followerIds : [],
    completion_mode: row.completion_mode === 'all' ? 'all' : 'any',
    completed_by: Array.isArray(completedBy) ? completedBy : [],
    start_date: row.start_date || null,
    start_time: row.start_time || null,
    due_time: row.due_time || null,
    reminder_rule: row.reminder_rule || 'none',
    reminder_at: row.reminder_at || null,
    reminder_sent_at: row.reminder_sent_at || null,
    recurrence_rule: row.recurrence_rule || 'none',
    recurrence_config: parseJson(row.recurrence_config_json, {}),
    recurrence_series_id: row.recurrence_series_id || null,
    parent_task_id: row.parent_task_id || null,
    tags: parseJson(row.tags_json, []),
    subtasks: Array.isArray(subtasksRaw) ? subtasksRaw : [],
    subtask_progress: subtaskProgress,
    cloud_files: parseJson(row.cloud_files_json, []),
    linked_doc_ids: parseJson(row.linked_doc_ids_json, []),
    custom_fields: parseJson(row.custom_fields_json, {}),
    comment_count: commentCount,
    active_timer: activeTimer,
    version: Number(row.version || 1),
  };
}

export function serializeDoc(row) {
  if (!row) return null;
  let blocksJson = row.blocks_json;
  if (typeof blocksJson === 'string' && blocksJson.startsWith('ekof1:')) {
    try {
      blocksJson = decryptField(blocksJson, { db, orgId: row.org_id || 'org-ekotech', aad: `doc:${row.id}` });
    } catch {
      // Leave intact if unreadable
    }
  }
  return {
    ...row,
    blocks_json: blocksJson,
    doc_type: row.doc_type || 'wiki',
    folder: row.folder || row.category || 'SOP',
    visibility: row.visibility || 'org',
    org_access: row.org_access || 'view',
    deleted_at: row.deleted_at || null,
    doc_status: row.doc_status || 'published',
    pinned: Boolean(row.pinned),
    starred: Boolean(row.starred),
    location_space: row.location_space || 'drive',
    last_opened_at: row.last_opened_at || row.updated_at,
    parent_id: row.parent_id || null,
    full_width: Boolean(row.full_width),
    show_cover: Boolean(row.show_cover),
    current_version: Number(row.current_version || 1),
    tags: parseJson(row.tags_json, []),
    blocks: parseJson(blocksJson, []),
    cloud_files: parseJson(row.cloud_files_json, []),
  };
}

export function serializeApproval(row) {
  if (!row) return null;
  return {
    ...row,
    current_step: Number(row.current_step || 1),
    total_steps: Number(row.total_steps || 1),
    custom_fields: parseJson(row.custom_fields_json, {}),
    cloud_files: parseJson(row.cloud_files_json, []),
    cc_user_ids: parseJson(row.cc_user_ids_json, []),
    applied_effects: parseJson(row.applied_effects_json, {}),
  };
}

export function getEligibleApproversForStep(step, { orgId = 'org-ekotech', requesterId = null, todayVn = null } = {}) {
  if (!step) return { approverIds: [], approverRoles: [], delegatedUserIds: [] };
  const today = todayVn || toVnDateParts(new Date().toISOString()).workDate;
  const approverIds = [];
  const approverRoles = [];
  if (step.approver_id && step.approver_id !== requesterId) {
    approverIds.push(step.approver_id);
  } else if (step.approver_role) {
    approverRoles.push(step.approver_role);
  }

  let delegatedUserIds = [];
  if (step.approver_id) {
    delegatedUserIds = db
      .prepare(
        `SELECT DISTINCT delegate_to_id FROM approval_delegations
         WHERE org_id = ? AND delegator_id = ? AND active = 1 AND start_date <= ? AND end_date >= ?`,
      )
      .all(orgId, step.approver_id, today, today)
      .map((r) => r.delegate_to_id)
      .filter((uid) => uid && uid !== requesterId);
  } else if (step.approver_role) {
    delegatedUserIds = db
      .prepare(
        `SELECT DISTINCT d.delegate_to_id
         FROM approval_delegations d
         JOIN users u ON d.delegator_id = u.id
         WHERE d.org_id = ? AND d.active = 1 AND d.start_date <= ? AND d.end_date >= ?
           AND u.active = 1 AND u.role_key = ?
           AND (COALESCE(u.active_org_id, 'org-ekotech') = ? OR u.id IN (SELECT user_id FROM organization_members WHERE org_id = ?))`,
      )
      .all(orgId, today, today, step.approver_role, orgId, orgId)
      .map((r) => r.delegate_to_id)
      .filter((uid) => uid && uid !== requesterId);
  }

  return {
    approverIds: [...new Set(approverIds)],
    approverRoles: [...new Set(approverRoles)],
    delegatedUserIds: [...new Set(delegatedUserIds)],
  };
}

// Who may see an approval: admins and approvers by role (approval:decide) see the company's
// approvals; everyone else only those they take part in (requester, approver, CC), those
// they can act on through a delegation, or those posted to a channel they can open.
export function canViewApproval(user, approval) {
  if (!user || !approval) return false;
  if ((approval.org_id || 'org-ekotech') !== (user.active_org_id || 'org-ekotech')) return false;
  if (user.role_key !== 'guest' && (hasPermission(db, user, '*') || hasPermission(db, user, 'approval:decide'))) return true;
  if ([approval.requester_id, approval.approver_id, approval.decided_by].includes(user.id)) return true;
  const cc = parseJson(approval.cc_user_ids_json, []);
  if (Array.isArray(cc) && cc.includes(user.id)) return true;
  const steps = db.prepare('SELECT * FROM approval_steps WHERE approval_id = ?').all(approval.id);
  for (const st of steps) {
    if (st.approver_id === user.id || st.decided_by === user.id || st.added_by === user.id) return true;
    if (!st.approver_id && st.approver_role && st.approver_role === user.role_key && user.role_key !== 'guest') return true;
    if (canUserDecideStep(user, st, approval).allowed) return true;
  }
  if (approval.channel_id) {
    const ch = db.prepare('SELECT * FROM channels WHERE id = ?').get(approval.channel_id);
    if (ch && canAccessChannel(ch, user)) return true;
  }
  return false;
}

export function canUserDecideStep(user, step, approval, { allowAdminOverride = false, todayVn = null } = {}) {
  if (!user || !user.active || user.role_key === 'guest' || !step || !approval) {
    return { allowed: false };
  }
  if (approval.requester_id === user.id) {
    return { allowed: false, reason: 'Không thể tự phê duyệt đơn của chính mình' };
  }
  if (step.status !== 'pending' || Number(step.step_order) !== Number(approval.current_step)) {
    return { allowed: false };
  }
  const approvalOrg = approval.org_id || 'org-ekotech';
  const userOrg = user.active_org_id || 'org-ekotech';
  if (approvalOrg !== userOrg) {
    return { allowed: false };
  }
  const today = todayVn || toVnDateParts(new Date().toISOString()).workDate;

  if (step.approver_id) {
    if (step.approver_id === user.id) {
      return { allowed: true, viaDelegation: false, viaAdminOverride: false };
    }
    const delRow = db
      .prepare(
        `SELECT id FROM approval_delegations
         WHERE org_id = ? AND delegator_id = ? AND delegate_to_id = ?
           AND active = 1 AND start_date <= ? AND end_date >= ? LIMIT 1`,
      )
      .get(approvalOrg, step.approver_id, user.id, today, today);
    if (delRow) {
      return { allowed: true, viaDelegation: true, viaAdminOverride: false };
    }
  } else if (step.approver_role) {
    if (user.role_key === step.approver_role) {
      return { allowed: true, viaDelegation: false, viaAdminOverride: false };
    }
    const roleDelRow = db
      .prepare(
        `SELECT d.id
         FROM approval_delegations d
         JOIN users u ON d.delegator_id = u.id
         WHERE d.org_id = ? AND d.delegate_to_id = ? AND d.active = 1
           AND d.start_date <= ? AND d.end_date >= ?
           AND u.active = 1 AND u.role_key = ? AND u.id != ?
           AND (COALESCE(u.active_org_id, 'org-ekotech') = ? OR u.id IN (SELECT user_id FROM organization_members WHERE org_id = ?))
         LIMIT 1`,
      )
      .get(approvalOrg, user.id, today, today, step.approver_role, approval.requester_id, approvalOrg, approvalOrg);
    if (roleDelRow) {
      return { allowed: true, viaDelegation: true, viaAdminOverride: false };
    }
  }

  if (allowAdminOverride === true && hasPermission(db, user, '*')) {
    return { allowed: true, viaDelegation: false, viaAdminOverride: true };
  }
  return { allowed: false };
}

export function migrateLegacyPendingApprovals() {
  const orphans = db
    .prepare(
      `SELECT * FROM approvals
       WHERE status = 'pending'
         AND NOT EXISTS (SELECT 1 FROM approval_steps s WHERE s.approval_id = approvals.id)`,
    )
    .all();
  if (!orphans.length) return 0;

  const insStep = db.prepare(
    `INSERT INTO approval_steps
      (id, approval_id, step_order, step_name, approver_role, approver_id, status, decided_by, comment, decided_at, node_type, branch_name, multi_mode, sla_hours, due_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  );
  const updApp = db.prepare(
    'UPDATE approvals SET workflow_id = COALESCE(workflow_id, ?), current_step = 1, total_steps = ? WHERE id = ?',
  );
  const nowMs = Date.now();
  let migrated = 0;

  for (const row of orphans) {
    const orgId = row.org_id || 'org-ekotech';
    const wfRow =
      (row.workflow_id &&
        db.prepare('SELECT * FROM approval_workflows WHERE id = ? AND org_id = ?').get(row.workflow_id, orgId)) ||
      db
        .prepare('SELECT * FROM approval_workflows WHERE org_id = ? AND type = ? AND active = 1 ORDER BY created_at ASC LIMIT 1')
        .get(orgId, row.type || 'expense') ||
      db.prepare('SELECT * FROM approval_workflows WHERE org_id = ? AND active = 1 ORDER BY created_at ASC LIMIT 1').get(orgId);

    let steps = [];
    if (wfRow) {
      const legacySteps = parseJson(wfRow.steps_json, []);
      const rawGraph = parseJson(wfRow.process_graph_json, {});
      const graph =
        rawGraph && Array.isArray(rawGraph.nodes) && rawGraph.nodes.length > 0
          ? rawGraph
          : compileLegacyStepsToGraph(legacySteps);
      const settings = parseJson(wfRow.settings_json, { dedup_mode: 'none' });
      const evalFields = parseJson(row.custom_fields_json, {});
      if ((row.type || 'expense') === 'expense' && !evalFields.payment_method && Number(row.amount_vnd || 0) >= 10000000) {
        evalFields.payment_method = 'Chuyển khoản công ty';
      }
      const evalRes = evaluateWorkflowGraph(graph, {
        amountVnd: Number(row.amount_vnd || 0),
        customFields: evalFields,
        requesterId: row.requester_id,
        settings,
      });
      steps = evalRes.steps || [];
    }
    if (steps.length === 0) {
      steps = [
        {
          step_order: 1,
          step_name: 'Quản lý phê duyệt',
          approver_role: 'manager',
          approver_id: null,
          node_type: 'approver',
          branch_name: '',
          multi_mode: 'or',
          sla_hours: 24,
        },
      ];
    }

    let stageIdx = 0;
    for (const s of steps) {
      stageIdx += 1;
      const slaHours = Number(s.sla_hours || 0);
      const dueAt = stageIdx === 1 && slaHours > 0 ? new Date(nowMs + slaHours * 3600000).toISOString() : null;
      const multiMode = s.multi_mode === 'and' ? 'and' : 'or';
      const ids = Array.isArray(s.approver_ids) ? [...new Set(s.approver_ids.filter((uid) => uid && uid !== row.requester_id))] : [];
      if (ids.length > 0) {
        for (const uid of ids) {
          insStep.run(
            `ast-mig-${row.id.slice(0, 6)}-${stageIdx}-${uid.slice(0, 6)}-${Math.random().toString(36).slice(2, 6)}`,
            row.id,
            stageIdx,
            s.step_name || `Bước ${stageIdx}`,
            s.approver_role || null,
            uid,
            'pending',
            null,
            '',
            null,
            s.node_type || 'approver',
            s.branch_name || '',
            multiMode,
            slaHours,
            dueAt,
          );
        }
      } else {
        const directId = s.approver_id && s.approver_id !== row.requester_id ? s.approver_id : null;
        insStep.run(
          `ast-mig-${row.id.slice(0, 6)}-${stageIdx}-${Math.random().toString(36).slice(2, 6)}`,
          row.id,
          stageIdx,
          s.step_name || `Bước ${stageIdx}`,
          directId ? s.approver_role || null : s.approver_role || 'admin',
          directId,
          'pending',
          null,
          '',
          null,
          s.node_type || 'approver',
          s.branch_name || '',
          multiMode,
          slaHours,
          dueAt,
        );
      }
    }
    updApp.run(wfRow?.id || null, Math.max(1, stageIdx), row.id);
    migrated += 1;
  }
  return migrated;
}

export function serializePoll(row, viewerId = null) {
  if (!row) return null;
  const options = parseJson(row.options_json, []);
  if (!row.anonymous) {
    return { ...row, anonymous: false, multi_select: Boolean(row.multi_select), options };
  }
  const { options_json: _hidden, ...rest } = row;
  return {
    ...rest,
    anonymous: true,
    multi_select: Boolean(row.multi_select),
    options: options.map((o) => {
      const ids = Array.isArray(o?.votes) ? o.votes : [];
      return { id: o?.id, text: o?.text, votes: [], count: ids.length, voted: Boolean(viewerId && ids.includes(viewerId)) };
    }),
  };
}

export function serializeOkr(row) {
  if (!row) return null;
  const parsedWeight = Number(row.weight ?? 1);
  return {
    ...row,
    owner_id: row.owner_id || null,
    parent_okr_id: row.parent_okr_id || null,
    status: row.status || 'on_track',
    progress_mode: row.progress_mode || 'manual',
    weight: Number.isFinite(parsedWeight) && parsedWeight > 0 ? parsedWeight : 1,
    last_reminder_at: row.last_reminder_at || null,
    key_results: parseJson(row.key_results_json, []),
  };
}

export function serializeSkill(row) {
  if (!row) return null;
  return { ...row, enabled: Boolean(row.enabled) };
}

export function serializeHuddle(row) {
  if (!row) return null;
  const startedMs = row.started_at ? new Date(row.started_at).getTime() : Date.now();
  const maxDurMin = Number(row.max_duration_minutes || 45);
  const expiresAt = row.expires_at || new Date(startedMs + maxDurMin * 60 * 1000).toISOString();
  return {
    ...row,
    active: Boolean(row.active),
    participants: parseJson(row.participants_json, []),
    participant_states: parseJson(row.status_json, {}),
    meeting_code: row.meeting_code || '',
    notes_md: row.notes_md || '',
    notes_doc_id: row.notes_doc_id || null,
    calendar_event_id: row.calendar_event_id || null,
    ended_at: row.ended_at || null,
    duration_text: row.duration_text || '',
    expires_at: expiresAt,
    max_participants: Number(row.max_participants || 5),
    max_duration_minutes: maxDurMin,
  };
}

export function serializeEmail(row) {
  if (!row) return null;
  return {
    ...row,
    to_emails: parseJson(row.to_emails_json, []),
    cc_emails: parseJson(row.cc_emails_json, []),
    bcc_emails: parseJson(row.bcc_emails_json, []),
    labels: parseJson(row.labels_json, []),
    cloud_files: parseJson(row.cloud_files_json, []),
    is_read: Boolean(row.is_read),
    is_starred: Boolean(row.is_starred),
    message_id: row.message_id || null,
    in_reply_to: row.in_reply_to || null,
    references_header: row.references_header || null,
    direction: row.direction || 'internal',
    delivery_status: row.delivery_status || 'delivered',
    external_error: row.external_error || null,
    body_html: row.body_html || null,
    custom_folder_id: row.custom_folder_id || null,
    scheduled_at: row.scheduled_at || null,
    separate_send: Boolean(row.separate_send),
    read_receipt: Boolean(row.read_receipt),
    sender_account_id: row.sender_account_id || null,
    account_id: row.account_id || row.sender_account_id || null,
    imap_uid: row.imap_uid ?? null,
    send_after: row.send_after || null,
    snoozed_until: row.snoozed_until || null,
    is_pinned: Boolean(row.is_pinned),
    ics_raw: row.ics_raw || null,
    ics_event: parseJson(row.ics_event_json, null),
    linked_calendar_event_id: row.linked_calendar_event_id || null,
  };
}

export function serializeSpreadsheet(row) {
  if (!row) return null;
  return {
    ...row,
    visibility: row.visibility || 'org',
    org_access: row.org_access || 'view',
    version: Number(row.version || 1),
    locale: row.locale === 'en' ? 'en' : 'vi',
    tabs: parseJson(row.tabs_json, []),
  };
}

export function serializeBaseTable(row) {
  if (!row) return null;
  const recordCount = db.prepare('SELECT COUNT(*) as c FROM base_records WHERE table_id = ? AND deleted_at IS NULL').get(row.id)?.c || 0;
  return {
    ...row,
    version: Number(row.version || 1),
    fields: parseJson(row.fields_json, []),
    record_count: recordCount,
  };
}

export function serializeBaseRecord(row) {
  if (!row) return null;
  return {
    ...row,
    version: Number(row.version || 1),
    auto_number: row.auto_number !== undefined && row.auto_number !== null ? Number(row.auto_number) : undefined,
    updated_by: row.updated_by || null,
    deleted_at: row.deleted_at || null,
    deleted_by: row.deleted_by || null,
    values: parseJson(row.values_json, {}),
  };
}

function vnDateTimeToUtcIso(dateStr, timeStr = '09:00', dayDelta = 0) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dateStr || '').trim())) return null;
  const [y, m, d] = String(dateStr).trim().split('-').map(Number);
  const tM = String(timeStr || '09:00').trim().match(/^(\d{1,2}):(\d{2})$/);
  const hh = tM ? Number(tM[1]) : 9;
  const mm = tM ? Number(tM[2]) : 0;
  const ms = Date.UTC(y, m - 1, d + dayDelta, hh, mm, 0) - 7 * 3600_000;
  return new Date(ms).toISOString();
}

export function ensureOrgMeetingRooms(dbInstance, orgId = 'org-ekotech') {
  const targetDb = dbInstance || db;
  const oid = orgId || 'org-ekotech';
  const existing = targetDb
    .prepare("SELECT COUNT(*) as c FROM meeting_rooms WHERE COALESCE(org_id, 'org-ekotech') = ?")
    .get(oid)?.c || 0;
  if (existing > 0) return;
  const now = new Date().toISOString();
  const ins = targetDb.prepare(
    'INSERT OR IGNORE INTO meeting_rooms (id, org_id, name, location, capacity, equipment_json, active, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
  );
  ins.run(`room-${oid}-a`, oid, 'Phòng họp A · Tầng 3', 'Tầng 3 · Khu Innovation', 10, JSON.stringify(['TV 65"', 'Polycom Mic', 'Bảng trắng']), 1, 'u-minhanh', now);
  ins.run(`room-${oid}-b`, oid, 'Studio B · Content', 'Tầng 2 · KOC Lab', 6, JSON.stringify(['Camera 4K', 'Đèn livestream', 'Mic không dây']), 1, 'u-thaovy', now);
  ins.run(`room-${oid}-hall`, oid, 'Hội trường EkoHall', 'Tầng 5 · Hội trường chính', 30, JSON.stringify(['Máy chiếu 4K', 'Âm thanh hội nghị', 'Zoom Room']), 1, 'u-minhanh', now);
}

export function migrateLegacyCalendarEvents(dbInstance) {
  const targetDb = dbInstance || db;
  const rows = targetDb
    .prepare("SELECT * FROM calendar_events WHERE start_at IS NULL OR start_at = '' OR end_at IS NULL OR end_at = ''")
    .all();
  if (!rows || rows.length === 0) return 0;

  const upd = targetDb.prepare(
    "UPDATE calendar_events SET start_at = ?, end_at = ?, timezone = COALESCE(NULLIF(timezone, ''), 'Asia/Ho_Chi_Minh') WHERE id = ?",
  );
  let updated = 0;
  for (const row of rows) {
    const startTime = String(row.start_time || '09:00').trim();
    const endTime = String(row.end_time || '10:00').trim();
    const startIso = row.start_at || vnDateTimeToUtcIso(row.event_date, startTime, 0);
    const dayDelta = endTime <= startTime ? 1 : 0;
    const endIso = row.end_at || vnDateTimeToUtcIso(row.event_date, endTime, dayDelta);
    if (startIso && endIso) {
      upd.run(startIso, endIso, row.id);
      updated += 1;
    }
  }
  return updated;
}

migrateLegacyCalendarEvents(db);
ensureOrgMeetingRooms(db, 'org-ekotech');

export function serializeCalendarEvent(row) {
  if (!row) return null;
  const startAt = row.start_at || vnDateTimeToUtcIso(row.event_date, row.start_time || '09:00', 0);
  const endAt =
    row.end_at ||
    vnDateTimeToUtcIso(
      row.event_date,
      row.end_time || '10:00',
      row.end_time && row.start_time && row.end_time <= row.start_time ? 1 : 0,
    );
  const startVn = startAt ? toVnDateParts(startAt) : null;
  const endVn = endAt ? toVnDateParts(endAt) : null;
  const startHhmm = startAt
    ? `${String(new Date(Date.parse(startAt) + 7 * 3600_000).getUTCHours()).padStart(2, '0')}:${String(new Date(Date.parse(startAt) + 7 * 3600_000).getUTCMinutes()).padStart(2, '0')}`
    : row.start_time;
  const endHhmm = endAt
    ? `${String(new Date(Date.parse(endAt) + 7 * 3600_000).getUTCHours()).padStart(2, '0')}:${String(new Date(Date.parse(endAt) + 7 * 3600_000).getUTCMinutes()).padStart(2, '0')}`
    : row.end_time;
  return {
    ...row,
    start_at: startAt,
    end_at: endAt,
    timezone: row.timezone || 'Asia/Ho_Chi_Minh',
    all_day: Boolean(row.all_day),
    event_date: startVn?.workDate || row.event_date,
    start_time: row.all_day ? '00:00' : startHhmm,
    end_date: endVn?.workDate || row.event_date,
    end_time: row.all_day ? '23:59' : endHhmm,
    rrule: row.rrule || null,
    exdates: parseJson(row.exdates_json, []),
    recurrence_parent_id: row.recurrence_parent_id || null,
    recurrence_instance_start: row.recurrence_instance_start || null,
    reminders: parseJson(row.reminders_json, [15]),
    room_id: row.room_id || null,
    visibility: row.visibility || 'public',
    minutes_doc_id: row.minutes_doc_id || null,
    chat_channel_id: row.chat_channel_id || null,
    attendees: parseJson(row.attendees_json, []),
    external_attendees: parseJson(row.external_attendees_json, []),
    ics_sequence: Number(row.ics_sequence || 0),
  };
}

function seedLegacyChatFiles() {
  const posterSvg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 960 600" width="960" height="600">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0B1F5C"/>
      <stop offset="100%" stop-color="#0052FF"/>
    </linearGradient>
  </defs>
  <rect width="960" height="600" rx="24" fill="url(#bg)"/>
  <rect x="64" y="64" width="276" height="44" rx="22" fill="#FFFFFF" fill-opacity="0.16"/>
  <text x="88" y="92" font-family="Be Vietnam Pro, Segoe UI, Arial, sans-serif" font-size="16" font-weight="700" fill="#FFFFFF">EKOTECH · Q4 KOC LAB</text>
  <text x="64" y="235" font-family="Be Vietnam Pro, Segoe UI, Arial, sans-serif" font-size="56" font-weight="800" fill="#FFFFFF">Scale with real KOCs.</text>
  <text x="64" y="295" font-family="Be Vietnam Pro, Segoe UI, Arial, sans-serif" font-size="24" fill="#DBE7FF">Bộ nhận diện chiến dịch Mega Live 12.12 — EkoTech Agency</text>
</svg>`;
  const f1 = path.join(UPLOADS_DIR, 'sample-koc-poster.svg');
  if (!fs.existsSync(f1)) {
    fs.writeFileSync(f1, posterSvg, 'utf8');
  }
  return {
    poster: {
      id: 'file-poster-01',
      original_name: 'KOC-MegaLive-1212-KeyVisual.svg',
      stored_name: 'sample-koc-poster.svg',
      mime_type: 'image/svg+xml',
      size_bytes: Buffer.byteLength(posterSvg, 'utf8'),
      category: 'media',
      url: '/uploads/sample-koc-poster.svg',
    },
    posterSvg,
  };
}

export function seedIfEmpty() {
  const row = db.prepare('SELECT COUNT(*) as c FROM users').get();
  if (row && row.c > 0) return;

  const now = new Date();
  const minsAgo = (m) => new Date(now.getTime() - m * 60000).toISOString();

  // 1. Roles
  const insRole = db.prepare('INSERT INTO role_permissions (role_key, label, permissions_json) VALUES (?,?,?)');
  for (const [key, cfg] of Object.entries(DEFAULT_ROLES)) {
    insRole.run(key, cfg.label, JSON.stringify(cfg.permissions));
  }

  // 2. Users (default demo password: "123456")
  const defaultPass = hashPassword('123456');
  const users = [
    ['u-minhanh', 'minhanh@ekotech.io.vn', defaultPass, 'admin', 'Minh Anh', 'Founder & CEO', 'Ban Điều hành', 'MA', '#0052FF', '⚡', 'Đang chốt Deal Q4', 'online', 420, 1],
    ['u-giahuy', 'giahuy@ekotech.io.vn', defaultPass, 'manager', 'Gia Huy', 'Tech Lead', 'Engineering', 'GH', '#0B1F5C', '💻', 'Deep Work · Shipping', 'deep_work', 390, 1],
    ['u-thaovy', 'thaovy@ekotech.io.vn', defaultPass, 'manager', 'Thảo Vy', 'KOC Campaign Lead', 'Growth & KOC', 'TV', '#0E9F6E', '🔥', 'Booking 12.12 Live', 'online', 365, 1],
    ['u-ducminh', 'ducminh@ekotech.io.vn', defaultPass, 'member', 'Đức Minh', 'Product Designer', 'Design Lab', 'ĐM', '#D97706', '🎨', 'Chỉnh bộ nhận diện chiến dịch', 'online', 340, 1],
    ['u-linhchi', 'linhchi@ekotech.io.vn', defaultPass, 'member', 'Linh Chi', 'HR & Operations', 'Vận hành', 'LC', '#7C3AED', '📋', 'Duyệt chi phí & Bảng công', 'online', 310, 1],
    ['u-guest', 'koc.linh@ekotech.io.vn', defaultPass, 'guest', 'Linh KOC Partner', 'CTV / KOC Đối tác', 'Đối tác ngoài', 'LK', '#475569', '🎬', 'Nhận brief 12.12', 'online', 120, 1],
  ];
  const insUser = db.prepare(`INSERT INTO users (id,email,password_hash,role_key,name,role,department,avatar_initials,avatar_color,vibe_emoji,vibe_text,status,xp,active) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const u of users) insUser.run(...u);
  // Demo accounts are made by the system itself, so their addresses count as checked.
  db.prepare(`UPDATE users SET email_verified = 1 WHERE id IN (${users.map(() => '?').join(',')})`).run(...users.map((u) => u[0]));
  db.prepare("UPDATE users SET is_platform_admin = 1 WHERE id = 'u-minhanh' OR lower(email) = 'minhanh@ekotech.io.vn'").run();

  // 3. Thư mục và tệp mẫu
  const folders = [
    ['fld-root', null, 'Thư mục gốc EkoTech', 'team', 'u-minhanh', minsAgo(500)],
    ['fld-koc', 'fld-root', 'Chiến dịch KOC 12.12', 'guest', 'u-thaovy', minsAgo(450)],
    ['fld-design', 'fld-root', 'Tài sản Thiết kế & Brand', 'team', 'u-ducminh', minsAgo(400)],
    ['fld-ops', 'fld-root', 'SOP & Tài liệu Nội bộ', 'team', 'u-linhchi', minsAgo(350)],
  ];
  const insFld = db.prepare('INSERT INTO cloud_folders (id,parent_id,name,visibility,owner_id,created_at) VALUES (?,?,?,?,?,?)');
  for (const f of folders) insFld.run(...f);

  const { poster, posterSvg } = seedLegacyChatFiles();

  // Tệp mẫu
  const sopMd = `# SOP Vận hành Chiến dịch KOC EkoTech (v1)\n\n## 1. Mục tiêu\nTriển khai chiến dịch Mega Live 12.12 với quy mô 150 KOCs đạt ROAS >= 3.5.\n\n## 2. Quy trình 4 bước\n- Bước 1: Lọc KOC theo GMV thực tế 30 ngày gần nhất.\n- Bước 2: Gửi hợp đồng điện tử & tạm ứng 50% qua /approve.\n- Bước 3: Kiểm duyệt kịch bản video trước 48h.\n- Bước 4: Tổng hợp đơn hàng thật và nghiệm thu trên EkoFlow.\n`;
  const sopIngested = ingestBufferAsFile(db, {
    name: 'SOP-Van-hanh-EkoTech.md',
    folder_id: 'fld-ops',
    mime_type: 'text/markdown',
    buffer: Buffer.from(sopMd, 'utf8'),
    owner_id: 'u-linhchi',
    change_note: 'Khởi tạo SOP chuẩn v1',
    visibility: 'team',
  });
  // Phiên bản thứ hai của SOP
  ingestBufferAsFile(db, {
    file_id: sopIngested.file.id,
    name: 'SOP-Van-hanh-EkoTech.md',
    folder_id: 'fld-ops',
    mime_type: 'text/markdown',
    buffer: Buffer.from(sopMd + '\n## 3. Lưu trữ\nMọi tệp thiết kế gốc cần được lưu trong thư mục Tài sản Thiết kế & Brand.\n', 'utf8'),
    owner_id: 'u-minhanh',
    change_note: 'Bổ sung mục 3 về lưu trữ tệp',
    visibility: 'team',
  });

  const csvData = `\uFEFFKOC Handle,Nền tảng,Ngành hàng,GMV Dự kiến (VND),Trạng thái\n@linhlinh.review,TikTok Shop,Skincare,185000000,Đã ký hợp đồng\n@minhkhoa.tech,TikTok & Reels,Tech Gadget,240000000,Đang quay video\n@hanhan.home,TikTok Shop,Home Living,142000000,Đã duyệt kịch bản\n`;
  ingestBufferAsFile(db, {
    name: 'Ke-hoach-Booking-KOC-Q4.csv',
    folder_id: 'fld-koc',
    mime_type: 'text/csv',
    buffer: Buffer.from(csvData, 'utf8'),
    owner_id: 'u-thaovy',
    change_note: 'Danh sách booking KOC đợt 1',
    visibility: 'guest',
  });

  // Bản sao của danh sách booking cho team Design
  ingestBufferAsFile(db, {
    name: 'Ke-hoach-Booking-KOC-Q4-BanSao.csv',
    folder_id: 'fld-design',
    mime_type: 'text/csv',
    buffer: Buffer.from(csvData, 'utf8'),
    owner_id: 'u-ducminh',
    change_note: 'Bản sao cho team Design tham khảo',
    visibility: 'team',
  });

  const pngBuf = generateEkoTechBannerPng(720, 400);
  ingestBufferAsFile(db, {
    name: 'EkoTech-Campaign-Banner.png',
    folder_id: 'fld-koc',
    mime_type: 'image/png',
    buffer: pngBuf,
    owner_id: 'u-ducminh',
    change_note: 'Banner chiến dịch bản gốc',
    visibility: 'guest',
  });

  ingestBufferAsFile(db, {
    name: 'EkoTech-KeyVisual-1212.svg',
    folder_id: 'fld-design',
    mime_type: 'image/svg+xml',
    buffer: Buffer.from(posterSvg, 'utf8'),
    owner_id: 'u-ducminh',
    change_note: 'Key Visual vector 12.12',
    visibility: 'team',
  });

  ingestBufferAsFile(db, {
    name: 'Cau-hinh-EkoFlow.json',
    folder_id: 'fld-ops',
    mime_type: 'application/json',
    buffer: Buffer.from(JSON.stringify({ workspace: 'EkoTech Agency', timezone: 'Asia/Ho_Chi_Minh', language: 'vi' }, null, 2), 'utf8'),
    owner_id: 'u-giahuy',
    change_note: 'Thiết lập chung của công ty',
    visibility: 'team',
  });

  // 4. Channels (with guest visibility support)
  const channels = [
    ['ch-general', 'Tổng hợp', 'tong-hop', 'channel', 'departments', 'public', 'Kênh thông báo toàn công ty EkoTech và tin nhanh mỗi ngày.', 'hash', 0, minsAgo(720)],
    ['ch-koc', 'Chiến dịch KOC 12.12', 'chien-dich-koc', 'channel', 'projects', 'guest', 'Điều phối KOC, brief chiến dịch và tài nguyên 12.12 (CTV/KOC được phép truy cập).', 'hash', 0, minsAgo(600)],
    ['ch-dev', 'Dev & Shipping', 'dev-shipping', 'channel', 'projects', 'public', 'Trao đổi công việc của team kỹ thuật và lịch phát hành.', 'code', 0, minsAgo(540)],
    ['ch-design', 'Design Lab', 'design-lab', 'channel', 'departments', 'public', 'Bộ nhận diện thương hiệu, Key Visual và các bản thiết kế đang làm.', 'palette', 0, minsAgo(480)],
    ['ch-standup', 'Daily Standup', 'daily-standup', 'channel', 'departments', 'public', 'Báo cáo nhanh mỗi sáng: Hôm qua / Hôm nay / Vướng mắc.', 'zap', 0, minsAgo(420)],
    ['dm-vy', 'Thảo Vy', 'dm-thao-vy', 'dm', 'dm', 'public', 'Trao đổi trực tiếp với Thảo Vy · KOC Campaign Lead', 'user', 0, minsAgo(300)],
    ['dm-huy', 'Gia Huy', 'dm-gia-huy', 'dm', 'dm', 'public', 'Trao đổi trực tiếp với Gia Huy · Tech Lead', 'user', 0, minsAgo(240)],
  ];
  const insCh = db.prepare(`INSERT INTO channels (id,name,slug,type,folder,visibility,description,icon,unread_count,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`);
  for (const c of channels) insCh.run(...c);

  const insFile = db.prepare(`INSERT INTO files (id,original_name,stored_name,mime_type,size_bytes,category,url,uploader_id,channel_id,compressed,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`);
  insFile.run(poster.id, poster.original_name, poster.stored_name, poster.mime_type, poster.size_bytes, poster.category, poster.url, 'u-ducminh', 'ch-koc', 0, minsAgo(95));

  db.prepare(`INSERT INTO approvals (id,type,title,requester_id,amount_vnd,date_range,reason,status,decided_by,decided_at,channel_id,message_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('app-01', 'expense', 'Tạm ứng booking 15 KOC Beauty đợt 12.12', 'u-thaovy', 28500000, '28/11 - 12/12/2026', 'Đặt cọc 50% cho 15 KOC chủ lực kênh TikTok Shop.', 'pending', null, null, 'ch-koc', null, minsAgo(55));
  db.prepare(`INSERT INTO approvals (id,type,title,requester_id,amount_vnd,date_range,reason,status,decided_by,decided_at,channel_id,message_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run('app-02', 'leave', 'Xin nghỉ phép chiều thứ 6 (khám sức khỏe)', 'u-ducminh', 0, '27/11/2026 (13:30 - 17:30)', 'Đã bàn giao file PNG & SVG cho Thảo Vy.', 'pending', null, null, 'ch-general', null, minsAgo(140));

  // No sample chat messages: a new workspace starts with empty channels.

  // 5. Tasks, Docs, Checkins, Kudos, Deals, OKRs, Skills
  const tasks = [
    ['task-01', 'Chốt hợp đồng 15 KOC Beauty chiến dịch 12.12', 'Kiểm tra KPI view tối thiểu và lịch air video.', 'in_progress', 'urgent', 'u-thaovy', '2026-11-28', ['KOC', '12.12'], [{ id: 's1', text: 'Gửi brief sản phẩm', done: true }, { id: 's2', text: 'Ký phụ lục hợp đồng', done: false }], 'ch-koc', null, 4, 1],
    ['task-02', 'Kiểm tra tải lên tệp video dung lượng lớn', 'Thử tải lên và xem lại các tệp video trên 100MB, ghi lại lỗi nếu có.', 'in_progress', 'high', 'u-giahuy', '2026-11-29', ['Lưu trữ', 'Kiểm tra'], [{ id: 's1', text: 'Thử tải lên tệp 100MB', done: true }, { id: 's2', text: 'Thử xem lại video sau khi tải', done: true }], 'ch-dev', null, 5, 2],
    ['task-03', 'Hoàn thiện bộ banner chiến dịch 12.12', 'Chốt kích thước banner cho TikTok Shop và Facebook, gửi bản cuối cho team KOC.', 'done', 'high', 'u-ducminh', '2026-11-27', ['Design', 'Banner'], [{ id: 's1', text: 'Banner TikTok Shop', done: true }], 'ch-design', null, 3, 1],
    ['task-04', 'Đối soát bảng công tháng 11 & chi phí KOC', 'Xuất báo cáo chi phí và chấm công cuối tháng.', 'todo', 'medium', 'u-linhchi', '2026-12-01', ['Ops', 'HR'], [], null, null, 4, 1],
  ];
  const insTask = db.prepare(`INSERT INTO tasks (id,title,description,status,priority,assignee_id,due_date,tags_json,subtasks_json,source_channel_id,source_message_id,estimate_hours,position,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  for (const t of tasks) insTask.run(t[0], t[1], t[2], t[3], t[4], t[5], t[6], JSON.stringify(t[7]), JSON.stringify(t[8]), t[9], t[10], t[11], t[12], minsAgo(200));

  db.prepare(`INSERT INTO docs (id,title,emoji,category,cover_gradient,blocks_json,author_id,updated_at,created_at) VALUES (?,?,?,?,?,?,?,?,?)`)
    .run('doc-01', 'Sổ tay Vận hành EkoTech', '📘', 'SOP', 'linear-gradient(135deg,#0B1F5C 0%,#0052FF 100%)', JSON.stringify([
      { id: 'b1', type: 'h1', text: 'Quy chuẩn vận hành nội bộ EkoTech' },
      { id: 'b2', type: 'callout', text: 'Tài liệu nội bộ của công ty được lưu ở mục Tài liệu và Kho tệp.' },
      { id: 'b3', type: 'todo', text: 'Phân quyền cho từng nhóm: Quản trị, Quản lý, Thành viên, Khách.', checked: true },
    ]), 'u-minhanh', minsAgo(40), minsAgo(300));

  db.prepare('INSERT INTO checkins (id,user_id,mode,mood,checked_in_at,checked_out_at,streak_days) VALUES (?,?,?,?,?,?,?)')
    .run('chk-01', 'u-minhanh', 'onsite', '⚡', minsAgo(250), null, 14);
  db.prepare('INSERT INTO checkins (id,user_id,mode,mood,checked_in_at,checked_out_at,streak_days) VALUES (?,?,?,?,?,?,?)')
    .run('chk-02', 'u-giahuy', 'onsite', '💻', minsAgo(240), null, 21);

  db.prepare('INSERT INTO kudos (id,from_user_id,to_user_id,badge,message,xp_amount,created_at) VALUES (?,?,?,?,?,?,?)')
    .run('kud-01', 'u-thaovy', 'u-giahuy', 'Ship thần tốc', 'Chốt xong bộ tài liệu chiến dịch đúng tiến độ!', 35, minsAgo(80));

  db.prepare('INSERT INTO deals (id,brand_name,campaign_title,value_vnd,stage,owner_id,koc_count,deadline,created_at) VALUES (?,?,?,?,?,?,?,?,?)')
    .run('deal-01', 'Aura Skincare VN', 'Mega Live 12.12 Serum Launch', 185000000, 'negotiation', 'u-thaovy', 35, '2026-12-02', minsAgo(300));

  db.prepare('INSERT INTO okrs (id,objective,owner_dept,quarter,key_results_json,updated_at) VALUES (?,?,?,?,?,?)')
    .run('okr-01', 'Đưa toàn bộ tài liệu nội bộ lên EkoFlow', 'Engineering & Ops', 'Q4 2026', JSON.stringify([
      { id: 'kr1', title: 'Giảm 25% số tệp trùng lặp trong kho tệp', progress: 78, target: '25%' },
      { id: 'kr2', title: '100% tài liệu và ảnh chiến dịch có bản lưu theo lần sửa', progress: 92, target: '100%' },
    ]), minsAgo(60));

  const skills = [
    ['approve', 'Phê duyệt nhanh', '/approve', 'Vận hành', 'Tạo phiếu xin nghỉ phép, tạm ứng hoặc duyệt chi ngay trong chat.', 'check-circle', '#0052FF', 1, 24],
    ['task', 'Giao việc', '/task', 'Dự án', 'Biến câu chat thành công việc có người phụ trách và hạn chót.', 'list-todo', '#0E9F6E', 1, 41],
    ['poll', 'Bình chọn nhóm', '/poll', 'Cộng tác', 'Tạo khảo sát nhanh và xem tỷ lệ bình chọn ngay trong kênh.', 'bar-chart-2', '#D97706', 1, 18],
    ['standup', 'Daily Standup', '/standup', 'Agile', 'Báo cáo Hôm qua / Hôm nay / Vướng mắc gửi vào #daily-standup.', 'zap', '#0052FF', 1, 37],
    ['checkin', 'Chấm công', '/checkin', 'Nhân sự', 'Check-in Onsite/WFH và theo dõi giờ làm việc.', 'clock', '#0E9F6E', 1, 52],
    ['kudos', 'Ghi nhận Kudos', '/kudos', 'Văn hóa', 'Tuyên dương đồng đội và cộng điểm XP.', 'award', '#D97706', 1, 29],
    ['deal', 'CRM & KOC Deals', '/deal', 'Tăng trưởng', 'Theo dõi pipeline nhãn hàng và số lượng KOC.', 'trending-up', '#0B1F5C', 1, 15],
    ['doc', 'Tài liệu & SOP', '/doc', 'Tri thức', 'Tạo nhanh SOP và chia sẻ vào kênh chat.', 'file-text', '#0052FF', 1, 22],
    ['huddle', 'Họp nhanh Huddle', '/huddle', 'Giao tiếp', 'Mở thanh thoại nhanh ngay trên kênh.', 'headphones', '#7C3AED', 1, 19],
    ['remind', 'Nhắc việc', '/remind', 'Cá nhân', 'Đặt lịch nhắc nhở nhanh.', 'bell', '#DC2626', 1, 14],
    ['vault', 'Kho tệp', '/vault', 'Lưu trữ', 'Mở kho tệp của công ty.', 'hard-drive', '#0B1F5C', 1, 33],
    ['okr', 'OKR Quý', '/okr', 'Chiến lược', 'Theo dõi mục tiêu công ty.', 'target', '#0E9F6E', 1, 11],
  ];
  const insSkill = db.prepare(`INSERT INTO skills_config (key,name,slash_cmd,category,description,icon,accent,enabled,usage_count) VALUES (?,?,?,?,?,?,?,?,?)`);
  for (const s of skills) insSkill.run(...s);

  writeAudit(db, {
    actor_id: 'u-minhanh',
    action: 'system.bootstrap',
    target_type: 'cloud',
    target_id: 'ekoflow-v2',
    detail: { note: 'Khởi tạo không gian làm việc EkoTech' },
  });
}

export function ensurePhase2Seed() {
  const now = new Date().toISOString();

  // Ensure @EkoBot system user exists
  const botExists = db.prepare('SELECT id FROM users WHERE id = ?').get('u-ekobot');
  if (!botExists) {
    db.prepare(
      `INSERT INTO users (id,email,password_hash,role_key,name,role,department,avatar_initials,avatar_color,vibe_emoji,vibe_text,status,xp,active)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run('u-ekobot', 'ekobot@ekotech.io.vn', hashPassword('ekobot-locked-system'), 'member', 'EkoBot Trợ lý', 'Trợ lý Nội bộ', 'Automation', 'EB', '#0B1F5C', '🤖', 'Sẵn sàng hỗ trợ 24/7', 'online', 999, 1);
  }

  // Ensure @EkoBot DM channel exists
  const botCh = db.prepare('SELECT id FROM channels WHERE id = ?').get('dm-ekobot');
  if (!botCh) {
    db.prepare(`INSERT INTO channels (id,name,slug,type,folder,visibility,description,icon,unread_count,created_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
      .run('dm-ekobot', 'EkoBot Trợ lý', 'dm-ekobot', 'dm', 'dm', 'public', 'Trợ lý nội bộ giúp tra cứu tệp, công việc, chấm công và tóm tắt kênh.', 'bot', 0, now);
    db.prepare(`INSERT INTO messages (id,channel_id,sender_id,content,msg_type,card_type,card_payload_json,attachments_json,cloud_files_json,mentions_json,reactions_json,is_pinned,is_urgent,recalled,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .run(
        'msg-bot-welcome',
        'dm-ekobot',
        'u-ekobot',
        'Xin chào! Tôi là @EkoBot — trợ lý nội bộ của EkoTech.',
        'bot',
        'bot',
        JSON.stringify({
          title: 'EkoBot',
          summary: 'Bạn có thể bấm một lệnh bên dưới hoặc gõ trực tiếp:',
          items: [
            '@bot thống kê cloud — Xem dung lượng kho tệp đã dùng',
            '@bot ai chưa chấm công — Xem ai chưa chấm công hôm nay',
            '@bot việc cần làm — Xem các việc đang mở và việc khẩn',
            '@bot tạo task <tên việc> — Tạo nhanh một công việc mới',
          ],
          actions: [
            { label: 'Thống kê Cloud', cmd: '@bot thống kê cloud' },
            { label: 'Ai chưa chấm công?', cmd: '@bot ai chưa chấm công' },
            { label: 'Việc cần làm', cmd: '@bot việc cần làm' },
          ],
        }),
        '[]',
        '[]',
        '[]',
        '{}',
        0,
        0,
        0,
        now,
      );
  }

  // Backfill channel_members idempotently if empty
  const memCount = db.prepare('SELECT COUNT(*) as c FROM channel_members').get()?.c || 0;
  if (memCount === 0) {
    const insMem = db.prepare('INSERT OR IGNORE INTO channel_members (channel_id, user_id, member_role, muted, pinned_chat, joined_at) VALUES (?,?,?,?,?,?)');
    const internalIds = ['u-minhanh', 'u-giahuy', 'u-thaovy', 'u-ducminh', 'u-linhchi'];

    for (const chId of ['ch-general', 'ch-dev', 'ch-design', 'ch-standup']) {
      internalIds.forEach((uid, idx) => insMem.run(chId, uid, idx === 0 ? 'owner' : 'member', 0, chId === 'ch-general' ? 1 : 0, now));
    }
    // ch-koc intentionally leaves out u-giahuy and u-linhchi so "Add member to group" can add them!
    insMem.run('ch-koc', 'u-thaovy', 'owner', 0, 1, now);
    insMem.run('ch-koc', 'u-minhanh', 'admin', 0, 0, now);
    insMem.run('ch-koc', 'u-ducminh', 'member', 0, 0, now);
    insMem.run('ch-koc', 'u-guest', 'member', 0, 0, now);

    insMem.run('dm-vy', 'u-minhanh', 'owner', 0, 0, now);
    insMem.run('dm-vy', 'u-thaovy', 'owner', 0, 0, now);
    insMem.run('dm-huy', 'u-minhanh', 'owner', 0, 0, now);
    insMem.run('dm-huy', 'u-giahuy', 'owner', 0, 0, now);

    const allUsers = db.prepare('SELECT id FROM users').all();
    for (const u of allUsers) {
      insMem.run('dm-ekobot', u.id, 'member', 0, 1, now);
    }
  }
}

export function toVnDateParts(isoStr) {
  const d = new Date(new Date(isoStr).getTime() + 7 * 3600 * 1000);
  const workDate = d.toISOString().slice(0, 10);
  const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
  return { workDate, mins };
}

export function addVnCalendarDays(dateStr, deltaDays) {
  const dt = new Date(`${dateStr}T12:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

function parseHhmmMinutes(hhmm, fallbackMins) {
  const m = String(hhmm || '').match(/^(\d{2}):(\d{2})$/);
  if (!m) return fallbackMins;
  return Number(m[1]) * 60 + Number(m[2]);
}

export function isShiftOvernight(shift) {
  if (!shift) return false;
  if (Boolean(shift.overnight)) return true;
  const sMins = parseHhmmMinutes(shift.start_time, 8 * 60 + 30);
  const eMins = parseHhmmMinutes(shift.end_time, 17 * 60 + 30);
  return sMins > eMins;
}

export function computeShiftMetrics(checkedInIso, checkedOutIso = null, mode = 'onsite', shift = null, workDateOverride = null) {
  const inMs = Date.parse(checkedInIso);
  const { workDate: inVnDate, mins: inMins } = toVnDateParts(checkedInIso);
  const startTime = shift?.start_time && /^\d{2}:\d{2}$/.test(shift.start_time) ? shift.start_time : '08:30';
  const endTime = shift?.end_time && /^\d{2}:\d{2}$/.test(shift.end_time) ? shift.end_time : '17:30';
  const startMins = parseHhmmMinutes(startTime, 8 * 60 + 30);
  const endMins = parseHhmmMinutes(endTime, 17 * 60 + 30);
  const overnight = Boolean(shift?.overnight) || startMins > endMins;

  let workDate = workDateOverride || inVnDate;
  if (!workDateOverride && overnight && inMins < endMins + 240) {
    workDate = addVnCalendarDays(inVnDate, -1);
  }

  const shiftStartMs = Date.parse(`${workDate}T${startTime}:00+07:00`);
  const endDate = overnight ? addVnCalendarDays(workDate, 1) : workDate;
  const shiftEndMs = Date.parse(`${endDate}T${endTime}:00+07:00`);

  const graceMins = shift ? Math.max(0, Number(shift.grace_minutes || 0)) : 0;
  const earlyGraceMins = shift ? Math.max(0, Number(shift.early_grace_minutes || 0)) : 0;
  const isFlexible = Boolean(shift?.is_flexible);
  const isLeave = mode === 'leave' || mode === 'leave_half';

  const lateMinutes =
    isLeave || isFlexible ? 0 : Math.max(0, Math.round((inMs - (shiftStartMs + graceMins * 60000)) / 60000));
  let earlyLeaveMinutes = 0;
  let otMinutes = 0;
  let workedHours = 0;

  if (checkedOutIso) {
    const outMs = Date.parse(checkedOutIso);
    if (!Number.isNaN(outMs)) {
      earlyLeaveMinutes =
        isLeave || isFlexible
          ? 0
          : Math.max(0, Math.round((shiftEndMs - earlyGraceMins * 60000 - outMs) / 60000));
      const extraMins = Math.round((outMs - shiftEndMs) / 60000);
      otMinutes = !isLeave && extraMins >= 15 ? extraMins : 0;

      if (isLeave) {
        workedHours = mode === 'leave_half' ? 4 : 8;
      } else {
        const rawMins = Math.max(0, (outMs - inMs) / 60000);
        const lunchMinutes = shift && shift.lunch_minutes !== undefined ? Math.max(0, Number(shift.lunch_minutes || 0)) : 60;
        const netMins = rawMins > 300 ? Math.max(0, rawMins - lunchMinutes) : rawMins;
        workedHours = Math.round((netMins / 60) * 100) / 100;
      }
    }
  }

  let statusTag = 'ontime';
  if (mode === 'leave' || mode === 'leave_half') statusTag = 'leave';
  else if (lateMinutes > 0) statusTag = 'late';
  else if (earlyLeaveMinutes > 0) statusTag = 'early';
  else if (otMinutes > 0) statusTag = 'ot';
  return {
    workDate,
    lateMinutes,
    earlyLeaveMinutes,
    otMinutes,
    statusTag,
    shiftStartMs,
    shiftEndMs,
    workedHours,
    overnight,
  };
}

export function ensurePhase3Seed() {
  const now = new Date().toISOString();

  // 1. Task Projects
  const projCount = db.prepare('SELECT COUNT(*) as c FROM task_projects').get()?.c || 0;
  if (projCount === 0) {
    const insProj = db.prepare('INSERT INTO task_projects (id,name,code,color,owner_id,description,created_at) VALUES (?,?,?,?,?,?,?)');
    insProj.run('proj-ekotech', 'Công cụ nội bộ EkoTech', 'EKO', '#0052FF', 'u-minhanh', 'Các việc chung của công ty: lưu trữ, thiết kế và vận hành', now);
    insProj.run('proj-koc', 'Chiến dịch KOC Q4', 'KOC', '#0B1F5C', 'u-thaovy', 'Vận hành booking KOC & Media Kit Q4', now);
    insProj.run('proj-ops', 'Vận hành SME & HR', 'OPS', '#10B981', 'u-minhanh', 'Chấm công, tính lương và quy trình SOP nội bộ', now);

    // Map existing tasks into projects + ensure realistic November 2026 deadlines
    const allTasks = db.prepare('SELECT id, title, due_date, project_id FROM tasks').all();
    const dates = ['2026-11-26', '2026-11-27', '2026-11-28', '2026-11-29', '2026-11-30'];
    allTasks.forEach((t, idx) => {
      const pid = t.title.toLowerCase().includes('koc') ? 'proj-koc' : idx % 3 === 2 ? 'proj-ops' : 'proj-ekotech';
      const due = t.due_date && /^\d{4}-\d{2}-\d{2}/.test(t.due_date) ? t.due_date : dates[idx % dates.length];
      db.prepare('UPDATE tasks SET project_id = ?, due_date = ? WHERE id = ?').run(pid, due, t.id);
    });
  }

  // 2. Seed sample Task Comments & Time Logs if empty
  const firstTask = db.prepare('SELECT id FROM tasks ORDER BY created_at ASC LIMIT 1').get();
  if (firstTask) {
    const cmtCount = db.prepare('SELECT COUNT(*) as c FROM task_comments').get()?.c || 0;
    if (cmtCount === 0) {
      db.prepare('INSERT INTO task_comments (id,task_id,user_id,content,created_at) VALUES (?,?,?,?,?)')
        .run('tcmt-seed-1', firstTask.id, 'u-minhanh', 'Team kiểm tra checklist và đính kèm file thiết kế nhé.', now);
      db.prepare('INSERT INTO task_comments (id,task_id,user_id,content,created_at) VALUES (?,?,?,?,?)')
        .run('tcmt-seed-2', firstTask.id, 'u-giahuy', 'Đã thử lại việc tải tệp lớn, chạy ổn định.', now);
    }
    const logCount = db.prepare('SELECT COUNT(*) as c FROM task_time_logs').get()?.c || 0;
    if (logCount === 0) {
      db.prepare('INSERT INTO task_time_logs (id,task_id,user_id,started_at,ended_at,duration_minutes,note,created_at) VALUES (?,?,?,?,?,?,?,?)')
        .run('tlog-seed-1', firstTask.id, 'u-giahuy', '2026-11-26T09:00:00+07:00', '2026-11-26T10:35:00+07:00', 95, 'Kiểm tra và ghi lại kết quả', now);
      db.prepare('UPDATE tasks SET actual_minutes = 95 WHERE id = ?').run(firstTask.id);
    }
  }

  // 3. Backfill work_date & metrics for existing checkins, and seed November 2026 attendance matrix
  const existingCheckins = db.prepare('SELECT * FROM checkins WHERE work_date IS NULL').all();
  for (const c of existingCheckins) {
    const m = computeShiftMetrics(c.checked_in_at, c.checked_out_at, c.mode);
    db.prepare('UPDATE checkins SET work_date=?, late_minutes=?, early_leave_minutes=?, ot_minutes=?, status_tag=? WHERE id=?')
      .run(m.workDate, m.lateMinutes, m.earlyLeaveMinutes, m.otMinutes, m.statusTag, c.id);
  }

  const novCheckins = db.prepare("SELECT COUNT(*) as c FROM checkins WHERE work_date LIKE '2026-11-1%' OR work_date LIKE '2026-11-2%'").get()?.c || 0;
  if (novCheckins < 10) {
    const insChk = db.prepare('INSERT OR IGNORE INTO checkins (id,user_id,mode,mood,checked_in_at,checked_out_at,streak_days,work_date,late_minutes,early_leave_minutes,ot_minutes,note,status_tag) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)');
    const workDays = ['2026-11-16', '2026-11-17', '2026-11-18', '2026-11-19', '2026-11-20', '2026-11-23', '2026-11-24', '2026-11-25', '2026-11-26'];
    const staffSchedule = [
      { id: 'u-minhanh', inH: '08:20', outH: '18:10', mode: 'onsite', mood: '⚡' },
      { id: 'u-giahuy', inH: '08:42', outH: '18:50', mode: 'onsite', mood: '🚀' },
      { id: 'u-thaovy', inH: '08:25', outH: '17:35', mode: 'remote', mood: '🎯' },
      { id: 'u-ducminh', inH: '08:28', outH: '17:40', mode: 'onsite', mood: '🎨' },
      { id: 'u-linhchi', inH: '08:38', outH: '17:30', mode: 'onsite', mood: '☕' },
    ];
    workDays.forEach((day, dIdx) => {
      staffSchedule.forEach((st, uIdx) => {
        if (dIdx === 4 && uIdx === 4) return; // sample 1 leave/absent day
        const inTime = dIdx === 2 && st.id === 'u-giahuy' ? '08:55' : st.inH;
        const outTime = dIdx === 3 && st.id === 'u-giahuy' ? '19:15' : st.outH;
        const inIso = `${day}T${inTime}:00+07:00`;
        const outIso = `${day}T${outTime}:00+07:00`;
        const m = computeShiftMetrics(inIso, outIso, st.mode);
        insChk.run(`chk-nov-${day}-${st.id}`, st.id, st.mode, st.mood, inIso, outIso, dIdx + 1, m.workDate, m.lateMinutes, m.earlyLeaveMinutes, m.otMinutes, '', m.statusTag);
      });
    });
  }

  // 4. Seed Quick Notes (doc_type = 'note') & initial Doc Revisions
  const noteCount = db.prepare("SELECT COUNT(*) as c FROM docs WHERE doc_type = 'note'").get()?.c || 0;
  if (noteCount === 0) {
    const insDoc = db.prepare('INSERT INTO docs (id,title,emoji,category,cover_gradient,blocks_json,author_id,updated_at,created_at,doc_type,folder,tags_json,pinned,cloud_files_json,current_version) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)');
    insDoc.run(
      'note-daily-standup',
      'Ghi chú giao ban tuần Q4',
      '📝',
      'Quick Note',
      'linear-gradient(135deg,#0B1F5C 0%,#0052FF 100%)',
      JSON.stringify([
        { id: 'nb1', type: 'h2', text: 'Mục tiêu chốt tuần' },
        { id: 'nb2', type: 'todo', text: 'Chốt bảng công tháng 11 & xuất CSV gửi kế toán', done: false },
        { id: 'nb3', type: 'todo', text: 'Kiểm tra dung lượng kho tệp trước khi nhận thêm 3 KOC mới', done: true },
      ]),
      'u-minhanh',
      now,
      now,
      'note',
      'Họp nhanh',
      JSON.stringify(['sprint', 'hr', 'urgent']),
      1,
      '[]',
      1,
    );
    insDoc.run(
      'note-koc-ideas',
      'Ý tưởng Hook TikTok 3s EkoTech',
      '💡',
      'Quick Note',
      'linear-gradient(135deg,#0052FF 0%,#2563EB 100%)',
      JSON.stringify([
        { id: 'nk1', type: 'p', text: 'Tập trung góc quay bàn làm việc thực tế, hạn chế hiệu ứng màu mè.' },
        { id: 'nk2', type: 'todo', text: 'Quay thử phần mở đầu 3 giây cho video review', done: false },
      ]),
      'u-thaovy',
      now,
      now,
      'note',
      'Ý tưởng',
      JSON.stringify(['koc', 'content']),
      0,
      '[]',
      1,
    );
  }

  // Seed v1 revisions for any doc lacking revisions
  const allDocs = db.prepare('SELECT * FROM docs').all();
  const insRev = db.prepare('INSERT INTO doc_revisions (id,doc_id,version_num,title,blocks_json,editor_id,summary,created_at) VALUES (?,?,?,?,?,?,?,?)');
  for (const d of allDocs) {
    const revCount = db.prepare('SELECT COUNT(*) as c FROM doc_revisions WHERE doc_id = ?').get(d.id)?.c || 0;
    if (revCount === 0) {
      insRev.run(`rev-${d.id}-v1`, d.id, d.current_version || 1, d.title, d.blocks_json, d.author_id, 'Phiên bản khởi tạo', d.updated_at || now);
    }
  }
}

export function ensureV3Seed() {
  const now = new Date().toISOString();

  // 1. Seed EkoMail
  const mailCount = db.prepare('SELECT COUNT(*) as c FROM emails').get()?.c || 0;
  if (mailCount === 0) {
    const insMail = db.prepare(
      'INSERT INTO emails (id,thread_id,folder,from_email,from_name,to_emails_json,cc_emails_json,subject,body,snippet,labels_json,cloud_files_json,is_read,is_starred,priority,owner_user_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    );
    insMail.run(
      'mail-1',
      'thr-m1',
      'inbox',
      'partnership@haravan-demo.vn',
      'Nguyễn Quốc Bảo · Haravan',
      JSON.stringify(['team@ekotech.io.vn']),
      '[]',
      '[Hợp đồng Q4] Xác nhận triển khai EkoFlow Workspace 50 seats',
      'Chào Minh Anh và đội ngũ EkoTech,\n\nBên Haravan đã rà soát xong phụ lục hợp đồng gói Workspace Pro cho 50 nhân sự.\nĐề nghị team EkoTech phản hồi lịch onboarding buổi sáng Thứ 6 (09:30) và gửi kèm hóa đơn tạm ứng đợt 1.\n\nTrân trọng,\nQuốc Bảo',
      'Bên Haravan đã rà soát xong phụ lục hợp đồng gói Workspace Pro 50 nhân sự...',
      JSON.stringify(['Khách hàng', 'Hợp đồng']),
      '[]',
      0,
      1,
      'high',
      'all',
      new Date(Date.now() - 25 * 60000).toISOString(),
    );
    insMail.run(
      'mail-2',
      'thr-m2',
      'inbox',
      'billing@vnpt-einvoice.vn',
      'VNPT Hóa đơn điện tử',
      JSON.stringify(['ketoan@ekotech.io.vn', 'minhanh@ekotech.io.vn']),
      '[]',
      'Thông báo phát hành hóa đơn internet văn phòng T11/2026 (#INV-8821)',
      'Kính gửi Công ty Cổ phần Công nghệ EkoTech,\n\nHóa đơn điện tử số #INV-8821 trị giá 6.850.000 VND cho gói băng thông doanh nghiệp tháng 11/2026 đã được phát hành.\nVui lòng kiểm tra và hạch toán trước ngày 30/11/2026.',
      'Hóa đơn điện tử số #INV-8821 trị giá 6.850.000 VND đã phát hành...',
      JSON.stringify(['Hóa đơn']),
      '[]',
      0,
      0,
      'high',
      'all',
      new Date(Date.now() - 90 * 60000).toISOString(),
    );
    insMail.run(
      'mail-3',
      'thr-m3',
      'inbox',
      'studio@kocnetwork.vn',
      'Lê Minh Tú · KOC Studio',
      JSON.stringify(['thaovy@ekotech.io.vn']),
      JSON.stringify(['minhanh@ekotech.io.vn']),
      'Gửi lại kịch bản quay TikTok 3s & bảng báo giá 4 KOC Q4',
      'Hi Thảo Vy,\n\nGửi team EkoTech lịch quay dự kiến ngày 29/11 cho 4 KOC (Linh Ka, Tun Phạm, Khánh Vy Tech, Duy Thẩm Demo).\nTổng ngân sách dự kiến 36.500.000 VND, file chi tiết đã cập nhật trong Sheet Q4.',
      'Gửi team EkoTech lịch quay dự kiến ngày 29/11 cho 4 KOC Q4...',
      JSON.stringify(['KOC & Media']),
      '[]',
      1,
      1,
      'normal',
      'all',
      new Date(Date.now() - 5 * 3600000).toISOString(),
    );
    insMail.run(
      'mail-4',
      'thr-m4',
      'inbox',
      'hr@ekotech.io.vn',
      'Phòng Nhân sự EkoTech',
      JSON.stringify(['all@ekotech.io.vn']),
      '[]',
      'Chốt bảng công tháng 11 & quy định OT cuối tuần',
      'Thân gửi toàn thể thành viên EkoTech,\n\nMọi đơn xin nghỉ phép hoặc đăng ký OT tháng 11 cần được Manager duyệt trước 17:00 ngày 29/11 để kịp chốt bảng lương.',
      'Mọi đơn xin nghỉ phép hoặc đăng ký OT tháng 11 cần duyệt trước 17:00...',
      JSON.stringify(['Nội bộ', 'HR']),
      '[]',
      1,
      0,
      'normal',
      'all',
      new Date(Date.now() - 22 * 3600000).toISOString(),
    );
    insMail.run(
      'mail-5',
      'thr-m5',
      'sent',
      'minhanh@ekotech.io.vn',
      'Minh Anh',
      JSON.stringify(['partnership@haravan-demo.vn']),
      '[]',
      'Re: [Hợp đồng Q4] Xác nhận triển khai EkoFlow Workspace 50 seats',
      'Chào anh Bảo,\n\nEkoTech đã nhận được phụ lục hợp đồng. Team kỹ thuật sẽ chuẩn bị tài khoản và dữ liệu cho buổi onboarding trước 09:30 Thứ 6.\n\nTrân trọng,\nMinh Anh',
      'EkoTech đã nhận được phụ lục hợp đồng. Team kỹ thuật sẽ chuẩn bị sẵn sàng...',
      JSON.stringify(['Khách hàng']),
      '[]',
      1,
      0,
      'normal',
      'all',
      new Date(Date.now() - 18 * 60000).toISOString(),
    );
    insMail.run(
      'mail-6',
      'thr-m6',
      'drafts',
      'minhanh@ekotech.io.vn',
      'Minh Anh',
      JSON.stringify(['all@ekotech.io.vn']),
      '[]',
      '[Nháp] Thông báo bắt đầu dùng EkoFlow cho toàn công ty',
      'Chào cả nhà,\n\nTừ tuần này cả công ty sẽ dùng EkoFlow để trao đổi, quản lý công việc, bảng tính và email.',
      'Từ tuần này cả công ty sẽ dùng EkoFlow để trao đổi...',
      JSON.stringify(['Nội bộ']),
      '[]',
      1,
      0,
      'normal',
      'all',
      new Date(Date.now() - 3 * 3600000).toISOString(),
    );
  }

  // 2. Bảng tính mẫu
  const sheetCount = db.prepare('SELECT COUNT(*) as c FROM spreadsheets').get()?.c || 0;
  if (sheetCount === 0) {
    const insSheet = db.prepare('INSERT INTO spreadsheets (id,title,folder,owner_id,tabs_json,updated_at,created_at) VALUES (?,?,?,?,?,?,?)');
    insSheet.run(
      'sheet-koc-q4',
      'Ngân sách KOC & Marketing Q4',
      'KOC & Marketing',
      'u-thaovy',
      JSON.stringify([
        {
          id: 'tab-koc',
          name: 'Chi phí KOC',
          cells: {
            A1: { v: 'Tên KOC / KOL', bold: true, bg: '#F3F2EE' },
            B1: { v: 'Nền tảng', bold: true, bg: '#F3F2EE' },
            C1: { v: 'SL Video', bold: true, bg: '#F3F2EE', align: 'right' },
            D1: { v: 'Đơn giá', bold: true, bg: '#F3F2EE', align: 'right' },
            E1: { v: 'Thành tiền', bold: true, bg: '#F3F2EE', align: 'right' },
            F1: { v: 'Ghi chú', bold: true, bg: '#F3F2EE' },
            A2: { v: 'Khánh Vy Tech' },
            B2: { v: 'YouTube' },
            C2: { v: '2', align: 'right' },
            D2: { v: '6500000', fmt: 'vnd', align: 'right' },
            E2: { v: '=C2*D2', fmt: 'vnd', align: 'right', bold: true },
            F2: { v: 'Review Workspace' },
            A3: { v: 'Duy Thẩm Studio' },
            B3: { v: 'TikTok' },
            C3: { v: '3', align: 'right' },
            D3: { v: '4200000', fmt: 'vnd', align: 'right' },
            E3: { v: '=C3*D3', fmt: 'vnd', align: 'right', bold: true },
            F3: { v: 'Clip 45s unboxing' },
            A4: { v: 'Hà Linh KOC' },
            B4: { v: 'TikTok' },
            C4: { v: '2', align: 'right' },
            D4: { v: '3500000', fmt: 'vnd', align: 'right' },
            E4: { v: '=C4*D4', fmt: 'vnd', align: 'right', bold: true },
            F4: { v: 'Đã ký hợp đồng' },
            A5: { v: 'TechByte VN' },
            B5: { v: 'Facebook' },
            C5: { v: '1', align: 'right' },
            D5: { v: '3900000', fmt: 'vnd', align: 'right' },
            E5: { v: '=C5*D5', fmt: 'vnd', align: 'right', bold: true },
            F5: { v: 'Livestream Q&A' },
            A6: { v: 'Tổng cộng', bold: true, bg: '#EEF4FF' },
            B6: { v: '', bg: '#EEF4FF' },
            C6: { v: '=SUM(C2:C5)', bold: true, align: 'right', bg: '#EEF4FF' },
            D6: { v: '', bg: '#EEF4FF' },
            E6: { v: '=SUM(E2:E5)', fmt: 'vnd', bold: true, align: 'right', bg: '#EEF4FF', color: '#0052FF' },
            F6: { v: '=IF(E6<=45000000,"Đạt ngân sách","Vượt ngân sách")', bold: true, bg: '#EEF4FF', color: '#0E9F6E' },
            A7: { v: 'Trung bình / KOC', bold: true },
            E7: { v: '=AVERAGE(E2:E5)', fmt: 'vnd', align: 'right', bold: true },
            A8: { v: 'Hạn mức duyệt', bold: true },
            E8: { v: '45000000', fmt: 'vnd', align: 'right' },
          },
        },
        {
          id: 'tab-kpi',
          name: 'KPI Tổng hợp',
          cells: {
            A1: { v: 'Chỉ số KPI Q4', bold: true, bg: '#F3F2EE' },
            B1: { v: 'Mục tiêu', bold: true, bg: '#F3F2EE', align: 'right' },
            C1: { v: 'Thực đạt', bold: true, bg: '#F3F2EE', align: 'right' },
            D1: { v: 'Tỉ lệ hoàn thành', bold: true, bg: '#F3F2EE', align: 'right' },
            A2: { v: 'Tổng lượt xem (View)' },
            B2: { v: '500000', align: 'right' },
            C2: { v: '425000', align: 'right' },
            D2: { v: '=C2/B2', fmt: 'pct', align: 'right', bold: true },
            A3: { v: 'Lead SME đăng ký' },
            B3: { v: '120', align: 'right' },
            C3: { v: '108', align: 'right' },
            D3: { v: '=C3/B3', fmt: 'pct', align: 'right', bold: true },
          },
        },
      ]),
      now,
      now,
    );
    insSheet.run(
      'sheet-ops-t11',
      'Dự toán Vận hành T11',
      'Tài chính & KPI',
      'u-minhanh',
      JSON.stringify([
        {
          id: 'tab-ops',
          name: 'Chi phí T11',
          cells: {
            A1: { v: 'Hạng mục', bold: true, bg: '#F3F2EE' },
            B1: { v: 'Phòng ban', bold: true, bg: '#F3F2EE' },
            C1: { v: 'Dự kiến', bold: true, bg: '#F3F2EE', align: 'right' },
            D1: { v: 'Thực chi', bold: true, bg: '#F3F2EE', align: 'right' },
            E1: { v: 'Chênh lệch', bold: true, bg: '#F3F2EE', align: 'right' },
            A2: { v: 'Máy tính & thiết bị văn phòng' },
            B2: { v: 'Tech' },
            C2: { v: '12000000', fmt: 'vnd', align: 'right' },
            D2: { v: '11200000', fmt: 'vnd', align: 'right' },
            E2: { v: '=C2-D2', fmt: 'vnd', align: 'right' },
            A3: { v: 'Băng thông VNPT & Domain' },
            B3: { v: 'Tech' },
            C3: { v: '7000000', fmt: 'vnd', align: 'right' },
            D3: { v: '6850000', fmt: 'vnd', align: 'right' },
            E3: { v: '=C3-D3', fmt: 'vnd', align: 'right' },
            A4: { v: 'Văn phòng & Team Building' },
            B4: { v: 'HR' },
            C4: { v: '15000000', fmt: 'vnd', align: 'right' },
            D4: { v: '14200000', fmt: 'vnd', align: 'right' },
            E4: { v: '=C4-D4', fmt: 'vnd', align: 'right' },
            A5: { v: 'Tổng vận hành T11', bold: true, bg: '#EEF4FF' },
            C5: { v: '=SUM(C2:C4)', fmt: 'vnd', bold: true, align: 'right', bg: '#EEF4FF' },
            D5: { v: '=SUM(D2:D4)', fmt: 'vnd', bold: true, align: 'right', bg: '#EEF4FF', color: '#0052FF' },
            E5: { v: '=SUM(E2:E4)', fmt: 'vnd', bold: true, align: 'right', bg: '#EEF4FF', color: '#0E9F6E' },
          },
        },
      ]),
      now,
      now,
    );
  }

  // 3. Bảng dữ liệu mẫu
  const baseCount = db.prepare('SELECT COUNT(*) as c FROM base_tables').get()?.c || 0;
  if (baseCount === 0) {
    const insTable = db.prepare('INSERT INTO base_tables (id,name,icon,description,fields_json,owner_id,created_at) VALUES (?,?,?,?,?,?,?)');
    const insRec = db.prepare('INSERT INTO base_records (id,table_id,values_json,position,created_by,updated_at,created_at) VALUES (?,?,?,?,?,?,?)');

    const crmFields = [
      { id: 'f_name', name: 'Khách hàng SME', type: 'text', width: 210 },
      { id: 'f_pkg', name: 'Gói triển khai', type: 'single_select', width: 150, options: ['Workspace Pro', 'Workspace Plus', 'KOC Campaign', 'Gói theo yêu cầu'] },
      { id: 'f_status', name: 'Giai đoạn', type: 'single_select', width: 135, options: ['Tiềm năng', 'Báo giá', 'Đàm phán', 'Đã chốt'] },
      { id: 'f_val', name: 'Giá trị HĐ', type: 'currency_vnd', width: 145 },
      { id: 'f_owner', name: 'Phụ trách', type: 'person', width: 140 },
      { id: 'f_date', name: 'Ngày dự kiến', type: 'date', width: 125 },
      { id: 'f_rating', name: 'Tiềm năng', type: 'rating', width: 110 },
      { id: 'f_signed', name: 'Đã ký', type: 'checkbox', width: 85 },
    ];
    insTable.run('base-crm', 'CRM Khách hàng & Hợp đồng SME', 'briefcase', 'Theo dõi pipeline B2B, giá trị hợp đồng & phụ trách', JSON.stringify(crmFields), 'u-minhanh', now);

    const crmRecords = [
      { f_name: 'Haravan Retail JSC', f_pkg: 'Workspace Pro', f_status: 'Đàm phán', f_val: 185000000, f_owner: 'u-minhanh', f_date: '2026-11-29', f_rating: 5, f_signed: false },
      { f_name: 'Coolmate Partner Ops', f_pkg: 'KOC Campaign', f_status: 'Đã chốt', f_val: 120000000, f_owner: 'u-thaovy', f_date: '2026-11-22', f_rating: 5, f_signed: true },
      { f_name: 'Sapo Omni SME', f_pkg: 'Workspace Plus', f_status: 'Báo giá', f_val: 95000000, f_owner: 'u-giahuy', f_date: '2026-12-03', f_rating: 4, f_signed: false },
      { f_name: 'MISA Cloud Studio', f_pkg: 'Gói theo yêu cầu', f_status: 'Đã chốt', f_val: 240000000, f_owner: 'u-minhanh', f_date: '2026-11-18', f_rating: 5, f_signed: true },
      { f_name: 'FPT Smart Office Hub', f_pkg: 'Workspace Pro', f_status: 'Tiềm năng', f_val: 160000000, f_owner: 'u-ducminh', f_date: '2026-12-10', f_rating: 3, f_signed: false },
      { f_name: 'Biti’s Creator Lab', f_pkg: 'KOC Campaign', f_status: 'Báo giá', f_val: 88000000, f_owner: 'u-linhchi', f_date: '2026-12-05', f_rating: 4, f_signed: false },
    ];
    crmRecords.forEach((vals, idx) => {
      insRec.run(`rec-crm-${idx + 1}`, 'base-crm', JSON.stringify(vals), idx, 'u-minhanh', now, now);
    });

    const kocFields = [
      { id: 'f_koc', name: 'Tên KOC', type: 'text', width: 190 },
      { id: 'f_channel', name: 'Nền tảng', type: 'single_select', width: 125, options: ['TikTok', 'YouTube', 'Facebook'] },
      { id: 'f_status', name: 'Trạng thái', type: 'single_select', width: 145, options: ['Chờ kịch bản', 'Đang quay', 'Chờ duyệt', 'Đã đăng'] },
      { id: 'f_fee', name: 'Chi phí booking', type: 'currency_vnd', width: 145 },
      { id: 'f_owner', name: 'Phụ trách', type: 'person', width: 140 },
      { id: 'f_deadline', name: 'Deadline', type: 'date', width: 125 },
      { id: 'f_paid', name: 'Thanh toán', type: 'checkbox', width: 95 },
    ];
    insTable.run('base-koc', 'Quản lý Booking KOC Q4', 'sparkles', 'Lịch quay, duyệt video và quyết toán booking KOC', JSON.stringify(kocFields), 'u-thaovy', now);

    const kocRecords = [
      { f_koc: 'Khánh Vy Tech', f_channel: 'YouTube', f_status: 'Chờ duyệt', f_fee: 13000000, f_owner: 'u-thaovy', f_deadline: '2026-11-28', f_paid: false },
      { f_koc: 'Duy Thẩm Studio', f_channel: 'TikTok', f_status: 'Đang quay', f_fee: 12600000, f_owner: 'u-thaovy', f_deadline: '2026-11-29', f_paid: false },
      { f_koc: 'Hà Linh Review', f_channel: 'TikTok', f_status: 'Đã đăng', f_fee: 7000000, f_owner: 'u-linhchi', f_deadline: '2026-11-24', f_paid: true },
      { f_koc: 'TechByte VN', f_channel: 'Facebook', f_status: 'Chờ kịch bản', f_fee: 3900000, f_owner: 'u-ducminh', f_deadline: '2026-12-01', f_paid: false },
    ];
    kocRecords.forEach((vals, idx) => {
      insRec.run(`rec-koc-${idx + 1}`, 'base-koc', JSON.stringify(vals), idx, 'u-thaovy', now, now);
    });
  }
}

export function ensureWave2Seed() {
  const now = new Date().toISOString();

  // 1. Seed nested child Notion page if none exists
  const subDocCount = db.prepare('SELECT COUNT(*) as c FROM docs WHERE parent_id IS NOT NULL').get()?.c || 0;
  if (subDocCount === 0) {
    const parentExists = db.prepare("SELECT id FROM docs WHERE id = 'note-daily-standup'").get();
    const pid = parentExists ? 'note-daily-standup' : (db.prepare('SELECT id FROM docs ORDER BY created_at ASC LIMIT 1').get()?.id || null);
    if (pid) {
      const blocks = [
        { id: 'w2b1', type: 'h2', text: 'Chi tiết các việc cần làm trong tháng 11' },
        {
          id: 'w2b2',
          type: 'toggle',
          text: 'Lưu ý khi làm việc với KOC',
          open: true,
          childrenText: 'Xác nhận lịch quay và kịch bản với KOC trước ít nhất 48 giờ.',
        },
        {
          id: 'w2b3',
          type: 'table',
          text: 'Bảng tiến độ',
          rows: [
            ['Hạng mục', 'Phụ trách', 'Trạng thái'],
            ['Kho tệp chiến dịch', 'Gia Huy', 'Hoàn thành'],
            ['Email & bảng tính', 'Minh Anh', 'Hoàn thành'],
            ['Tài liệu & lịch họp', 'Cả team', 'Đang làm'],
          ],
        },
        { id: 'w2b4', type: 'todo', text: 'Rà lại checklist và giao việc cho từng người', checked: false },
      ];
      db.prepare(
        'INSERT OR IGNORE INTO docs (id,title,emoji,category,cover_gradient,blocks_json,author_id,updated_at,created_at,doc_type,folder,tags_json,pinned,cloud_files_json,current_version,parent_id,full_width,show_cover) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
      ).run(
        'doc-child-checklist',
        'Checklist công việc chi tiết T11',
        '🗂️',
        'Quick Note',
        'linear-gradient(135deg,#0B1F5C 0%,#3370FF 100%)',
        JSON.stringify(blocks),
        'u-minhanh',
        now,
        now,
        'note',
        'Họp nhanh',
        JSON.stringify(['ekodocs', 'checklist']),
        0,
        '[]',
        1,
        pid,
        0,
        1,
      );
      db.prepare('INSERT OR IGNORE INTO doc_revisions (id,doc_id,version_num,title,blocks_json,editor_id,summary,created_at) VALUES (?,?,?,?,?,?,?,?)')
        .run('rev-doc-child-checklist-v1', 'doc-child-checklist', 1, 'Checklist công việc chi tiết T11', JSON.stringify(blocks), 'u-minhanh', 'Phiên bản đầu tiên', now);
    }
  }

  // Idempotent brand cleanup on previously seeded records
  db.prepare("UPDATE emails SET body = replace(replace(body, 'Lark Sheet', 'EkoSheet'), 'Lark Base', 'EkoBase') WHERE id = 'mail-6'").run();
  db.prepare("UPDATE docs SET blocks_json = replace(replace(replace(blocks_json, 'Notion & Lark Calendar', 'EkoDocs & EkoCalendar'), 'Lark Sheet', 'EkoSheet'), 'Lark Base', 'EkoBase') WHERE id = 'doc-child-checklist'").run();
  db.prepare("UPDATE docs SET blocks_json = replace(blocks_json, 'Notion Block', 'EkoDocs'), tags_json = replace(tags_json, '\"notion\"', '\"ekodocs\"') WHERE id = 'doc-child-checklist'").run();
  db.prepare("UPDATE doc_revisions SET summary = 'Phiên bản đầu tiên', blocks_json = replace(replace(replace(blocks_json, 'Notion & Lark Calendar', 'EkoDocs & EkoCalendar'), 'Lark Sheet', 'EkoSheet'), 'Lark Base', 'EkoBase') WHERE id = 'rev-doc-child-checklist-v1'").run();

  // 2. Seed EkoCalendar Events (2026-11)
  const calCount = db.prepare('SELECT COUNT(*) as c FROM calendar_events').get()?.c || 0;
  if (calCount === 0) {
    const insCal = db.prepare(
      'INSERT INTO calendar_events (id,title,description,event_date,start_time,end_time,event_type,room_or_link,attendees_json,creator_id,created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    );
    insCal.run('cal-1', 'Họp giao ban tuần EkoTech', 'Rà soát tiến độ tuần và các việc đang vướng', '2026-11-27', '09:00', '09:45', 'meeting', 'Phòng họp A · Huddle', JSON.stringify(['u-minhanh', 'u-giahuy', 'u-thaovy', 'u-ducminh']), 'u-minhanh', now);
    insCal.run('cal-2', 'Duyệt kịch bản KOC Q4', 'Chốt 4 clip TikTok unboxing và review sản phẩm', '2026-11-27', '14:00', '15:00', 'review', 'Studio B', JSON.stringify(['u-thaovy', 'u-linhchi']), 'u-thaovy', now);
    insCal.run('cal-3', 'Onboarding Haravan 50 seats', 'Hướng dẫn đội ngũ của Haravan bắt đầu dùng EkoFlow', '2026-11-28', '10:00', '11:30', 'client', 'Google Meet / EkoHuddle', JSON.stringify(['u-minhanh', 'u-giahuy']), 'u-minhanh', now);
    insCal.run('cal-4', 'Chốt bảng công & lương tháng 11', 'Kiểm tra đi muộn, OT và duyệt đơn nghỉ phép', '2026-11-29', '16:00', '17:00', 'hr', 'Phòng Kế toán & HR', JSON.stringify(['u-minhanh', 'u-linhchi']), 'u-minhanh', now);
    insCal.run('cal-5', 'Tổng duyệt Mega Live 12.12', 'Chạy thử toàn bộ kịch bản livestream với cả team', '2026-11-30', '15:00', '16:30', 'milestone', 'Hội trường EkoTech', JSON.stringify(['u-minhanh', 'u-giahuy', 'u-thaovy', 'u-ducminh', 'u-linhchi']), 'u-minhanh', now);
  }
  migrateLegacyCalendarEvents(db);
  ensureOrgMeetingRooms(db, 'org-ekotech');
}

export function ensureEnterpriseSeed() {
  const now = new Date().toISOString();
  db.prepare("UPDATE users SET is_platform_admin = 1 WHERE id = 'u-minhanh' OR lower(email) = 'minhanh@ekotech.io.vn'").run();

  // 1. Default Organization ("Eko Tech Agency")
  const orgExists = db.prepare("SELECT id FROM organizations WHERE id = 'org-ekotech'").get();
  if (!orgExists) {
    const defaultPolicies = {
      allow_demo_switch: false,
      min_password_length: 6,
      session_ttl_days: 14,
      watermark_enabled: false,
      require_2fa_admin: false,
    };
    db.prepare(
      'INSERT INTO organizations (id,name,org_code,plan,storage_quota_bytes,api_quota_monthly,api_usage_count,policies_json,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
    ).run('org-ekotech', 'Eko Tech Agency', 'EKO-8842-VN', 'Standard F3', 10 * 1024 * 1024 * 1024, 10000, 1420, JSON.stringify(defaultPolicies), now);
  }

  // 2. Departments tree & link seeded users
  const deptCount = db.prepare('SELECT COUNT(*) as c FROM departments').get()?.c || 0;
  if (deptCount === 0) {
    const insDept = db.prepare('INSERT INTO departments (id,name,parent_id,manager_id,sort_order,created_at) VALUES (?,?,?,?,?,?)');
    insDept.run('dept-bod', 'Ban Điều hành', null, 'u-minhanh', 1, now);
    insDept.run('dept-eng', 'Kỹ thuật & Sản phẩm', 'dept-bod', 'u-giahuy', 2, now);
    insDept.run('dept-mkt', 'Marketing & KOC', 'dept-bod', 'u-thaovy', 3, now);
    insDept.run('dept-ops', 'Vận hành & Nhân sự', 'dept-bod', 'u-linhchi', 4, now);
  }

  db.prepare("UPDATE users SET department_id = 'dept-bod' WHERE department_id IS NULL AND (department LIKE '%Điều hành%' OR id = 'u-minhanh')").run();
  db.prepare("UPDATE users SET department_id = 'dept-eng' WHERE department_id IS NULL AND (department LIKE '%Engineering%' OR department LIKE '%Kỹ thuật%')").run();
  db.prepare("UPDATE users SET department_id = 'dept-mkt' WHERE department_id IS NULL AND (department LIKE '%Marketing%' OR department LIKE '%Content%' OR department LIKE '%KOC%' OR department LIKE '%Design%')").run();
  db.prepare("UPDATE users SET department_id = 'dept-ops' WHERE department_id IS NULL").run();

  // 3. User groups
  const grpCount = db.prepare('SELECT COUNT(*) as c FROM user_groups').get()?.c || 0;
  if (grpCount === 0) {
    db.prepare('INSERT INTO user_groups (id,name,description,created_by,created_at) VALUES (?,?,?,?,?)')
      .run('grp-all', 'Toàn thể Eko Tech Agency', 'Nhóm mặc định cho toàn bộ nhân sự chính thức', 'u-minhanh', now);
    db.prepare('INSERT INTO user_groups (id,name,description,created_by,created_at) VALUES (?,?,?,?,?)')
      .run('grp-leads', 'Quản lý & Trưởng bộ phận', 'Quyền duyệt đơn từ, ngân sách và báo cáo tuần', 'u-minhanh', now);

    const insGm = db.prepare('INSERT OR IGNORE INTO user_group_members (group_id, user_id) VALUES (?,?)');
    for (const u of db.prepare("SELECT id, role_key FROM users WHERE id != 'u-ekobot'").all()) {
      insGm.run('grp-all', u.id);
      if (u.role_key === 'admin' || u.role_key === 'manager') insGm.run('grp-leads', u.id);
    }
  }

  // 4. Primary Email Domain
  const domCount = db.prepare('SELECT COUNT(*) as c FROM mail_domains').get()?.c || 0;
  if (domCount === 0) {
    db.prepare(
      'INSERT INTO mail_domains (id,domain,is_primary,mx_verified,spf_verified,dkim_verified,dmarc_verified,status,created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    ).run('dom-ekotech', 'ekotech.io.vn', 1, 1, 1, 1, 1, 'verified', now);
  }

  // 5. Default Base Views per table
  const tables = db.prepare('SELECT id FROM base_tables').all();
  const insView = db.prepare('INSERT INTO base_views (id,table_id,name,view_type,config_json,sort_order,created_at) VALUES (?,?,?,?,?,?,?)');
  for (const t of tables) {
    const vc = db.prepare('SELECT COUNT(*) as c FROM base_views WHERE table_id = ?').get(t.id)?.c || 0;
    if (vc === 0) {
      insView.run(`vw-${t.id}-all`, t.id, 'Tất cả', 'grid', JSON.stringify({ rowHeight: 'medium', hiddenFields: [], filters: [], sorts: [] }), 0, now);
      insView.run(`vw-${t.id}-review`, t.id, 'Chờ kiểm tra', 'kanban', JSON.stringify({ rowHeight: 'medium', hiddenFields: [], filters: [], sorts: [] }), 1, now);
    }
  }

  // 6. Default Organization Memberships
  const allUsers = db.prepare('SELECT id, role_key FROM users').all();
  const insMember = db.prepare('INSERT OR IGNORE INTO organization_members (org_id, user_id, role_key, joined_at) VALUES (?,?,?,?)');
  for (const u of allUsers) {
    insMember.run('org-ekotech', u.id, u.role_key || 'member', now);
  }

  // 7. Default Cloudflare R2 Edge Buffer Config + Hybrid App Mesh Nodes
  const r2Exists = db.prepare("SELECT org_id FROM r2_buffer_configs WHERE org_id = 'org-ekotech'").get();
  if (!r2Exists) {
    db.prepare(
      `INSERT INTO r2_buffer_configs (org_id, account_id, bucket, endpoint_url, access_key_id, secret_key_enc, buffer_ttl_hours, web_storage_mode, enabled, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?)`,
    ).run('org-ekotech', '', 'ekoflow-edge-buffer', '', '', '', 24, 'read_only_redirect', 1, now);
  }

  const nodeCount = db.prepare('SELECT COUNT(*) as c FROM storage_nodes').get()?.c || 0;
  if (nodeCount === 0) {
    const insNode = db.prepare(
      `INSERT INTO storage_nodes (id, org_id, user_id, device_name, platform, allocated_bytes, used_bytes, status, endpoint_hint, last_seen_at, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    );
    insNode.run(
      'node-r2-edge',
      'org-ekotech',
      'u-minhanh',
      'Cloudflare R2 Edge Buffer (APAC-SGP)',
      'cloudflare_r2',
      50 * 1024 * 1024 * 1024,
      128 * 1024 * 1024,
      'online',
      'r2://ekoflow-edge-buffer',
      now,
      now,
    );
    insNode.run(
      'node-desk-minhanh',
      'org-ekotech',
      'u-minhanh',
      'Máy tính văn phòng · Minh Anh',
      'desktop',
      120 * 1024 * 1024 * 1024,
      64 * 1024 * 1024,
      'online',
      'tauri://192.168.1.24:4910',
      now,
      now,
    );
    insNode.run(
      'node-mob-thaovy',
      'org-ekotech',
      'u-thaovy',
      'iPhone · Thảo Vy',
      'mobile',
      32 * 1024 * 1024 * 1024,
      48 * 1024 * 1024,
      'online',
      'mobile://apns-mesh-thaovy',
      now,
      now,
    );
  }

  // 8. Seed Initial Notifications for Minh Anh
  const notifCount = db.prepare('SELECT COUNT(*) as c FROM notifications').get()?.c || 0;
  if (notifCount === 0) {
    const insNotif = db.prepare(
      'INSERT INTO notifications (id, user_id, type, title, body, target_tab, target_id, is_read, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    );
    insNotif.run(
      'notif-seed-1',
      'u-minhanh',
      'approval',
      'Có đề xuất chờ bạn phê duyệt',
      'Đức Minh vừa gửi yêu cầu mua thiết bị quay dựng tháng 11.',
      'approvals',
      null,
      0,
      now,
    );
    insNotif.run(
      'notif-seed-2',
      'u-minhanh',
      'task',
      'Cập nhật tiến độ Sprint Q4',
      'Thảo Vy đã chuyển 2 công việc sang trạng thái Chờ duyệt.',
      'tasks',
      null,
      0,
      now,
    );
  }

  // R8: Seed EkoMoments & EkoLingo for org-ekotech (idempotent)
  const momentsCount = db.prepare('SELECT COUNT(*) as c FROM moments_posts').get()?.c || 0;
  if (momentsCount === 0) {
    const insMoment = db.prepare(
      'INSERT INTO moments_posts (id, org_id, author_id, category, content, is_anonymous, is_pinned, reactions_json, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    );
    insMoment.run(
      'mom-seed-1',
      'org-ekotech',
      'u-minhanh',
      'announcement',
      'Chào mừng toàn thể anh chị em bước vào tuần nước rút chiến dịch 12.12! Mọi thông báo quan trọng và tài liệu phối hợp giữa KOC Team & Engineering đã được ghim sẵn tại các kênh dự án.',
      0,
      1,
      JSON.stringify({ '🎉': ['u-giahuy', 'u-thaovy'], '🔥': ['u-ducminh'] }),
      now,
    );
    insMoment.run(
      'mom-seed-2',
      'org-ekotech',
      'u-thaovy',
      'praise',
      'Gửi lời cảm ơn tới team Tech (@giahuy & @ducminh) đã hoàn thiện quy trình duyệt kịch bản Live trong 24h, giúp tỷ lệ ROAS đầu tuần vượt mốc 4.1x!',
      0,
      0,
      JSON.stringify({ '❤️': ['u-minhanh', 'u-linhchi'] }),
      now,
    );
    insMoment.run(
      'mom-seed-3',
      'org-ekotech',
      'u-ducminh',
      'culture',
      'Hỏi nhanh cuối tuần: Tuần tới công ty mình tổ chức Happy Hour trà sữa + Boardgame vào 16:30 thứ Sáu nhé cả nhà?',
      1,
      0,
      JSON.stringify({ '👍': ['u-thaovy', 'u-linhchi', 'u-giahuy'] }),
      now,
    );
  }

  const lingoCount = db.prepare('SELECT COUNT(*) as c FROM lingo_terms').get()?.c || 0;
  if (lingoCount === 0) {
    const insLingo = db.prepare(
      'INSERT INTO lingo_terms (id, org_id, term, aliases_json, category, definition, created_by, updated_at) VALUES (?,?,?,?,?,?,?,?)',
    );
    insLingo.run('lng-roas', 'org-ekotech', 'ROAS', JSON.stringify(['Return on Ad Spend']), 'Tăng trưởng', 'Chỉ số doanh thu tạo ra trên mỗi đồng chi phí quảng cáo. Mục tiêu chiến dịch 12.12 của EkoTech là >= 3.5.', 'u-minhanh', now);
    insLingo.run('lng-koc', 'org-ekotech', 'KOC', JSON.stringify(['Key Opinion Consumer']), 'Marketing', 'Người tiêu dùng có sức ảnh hưởng trực tiếp tới quyết định mua hàng qua review trải nghiệm thật và Livestream.', 'u-thaovy', now);
    insLingo.run('lng-gmv', 'org-ekotech', 'GMV', JSON.stringify(['Gross Merchandise Value']), 'Kinh doanh', 'Tổng giá trị hàng hóa giao dịch thành công trên các phiên Mega Live và sàn thương mại điện tử trước chiết khấu.', 'u-minhanh', now);
    insLingo.run('lng-okr', 'org-ekotech', 'OKR', JSON.stringify(['Objectives & Key Results']), 'Quản trị', 'Khung quản trị mục tiêu (Objective) và các kết quả then chốt đo lường được (Key Results) theo quý.', 'u-minhanh', now);
    insLingo.run('lng-sop', 'org-ekotech', 'SOP', JSON.stringify(['Standard Operating Procedure']), 'Vận hành', 'Quy trình thao tác chuẩn hóa giúp các bộ phận phối hợp thống nhất từ nhận brief tới nghiệm thu.', 'u-linhchi', now);
    insLingo.run('lng-sla', 'org-ekotech', 'SLA', JSON.stringify(['Service Level Agreement']), 'Kỹ thuật', 'Cam kết thời gian phản hồi & xử lý tối đa giữa các bộ phận nội bộ hoặc với khách hàng B2B.', 'u-giahuy', now);
  }
}

export function ensureEnterpriseV2Seed() {
  const now = new Date().toISOString();

  // 1. Ensure DLP default flags exist on org-ekotech (non-destructive merge)
  const ekoOrg = db.prepare("SELECT policies_json FROM organizations WHERE id = 'org-ekotech'").get();
  if (ekoOrg) {
    const cur = parseJson(ekoOrg.policies_json, {});
    const merged = {
      watermark_enabled: false,
      dlp_block_guest_download: false,
      dlp_require_share_password: false,
      dlp_external_share_disabled: false,
      ...cur,
    };
    db.prepare("UPDATE organizations SET policies_json = ? WHERE id = 'org-ekotech'").run(JSON.stringify(merged));
  }

  // 2. Work Shifts (M2)
  const shiftCount = db.prepare('SELECT COUNT(*) as c FROM work_shifts').get()?.c || 0;
  if (shiftCount === 0) {
    const insShift = db.prepare(
      'INSERT INTO work_shifts (id, org_id, name, start_time, end_time, grace_minutes, lunch_minutes, is_default, is_flexible, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    );
    insShift.run('shift-standard', 'org-ekotech', 'Ca Hành chính (08:30 – 17:30)', '08:30', '17:30', 10, 60, 1, 0, now);
    insShift.run('shift-flex', 'org-ekotech', 'Ca Linh hoạt Kỹ thuật (09:30 – 18:30)', '09:30', '18:30', 15, 60, 0, 1, now);
    insShift.run('shift-live', 'org-ekotech', 'Ca Mega Live Tối (13:00 – 22:00)', '13:00', '22:00', 10, 60, 0, 0, now);
  }
  db.prepare("UPDATE users SET shift_id = 'shift-standard' WHERE shift_id IS NULL").run();

  // 3. Leave Balances (M2)
  const lbCount = db.prepare('SELECT COUNT(*) as c FROM leave_balances').get()?.c || 0;
  if (lbCount === 0) {
    const staff = db.prepare("SELECT id FROM users WHERE active = 1 AND role_key != 'guest' AND id != 'u-ekobot'").all();
    const insLb = db.prepare(
      'INSERT OR IGNORE INTO leave_balances (id, org_id, user_id, year, annual_total, annual_used, sick_total, sick_used, unpaid_used, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    );
    for (const u of staff) {
      const used = u.id === 'u-ducminh' ? 1 : u.id === 'u-linhchi' ? 2 : 0;
      insLb.run(`lb-2026-${u.id}`, 'org-ekotech', u.id, 2026, 12, used, 5, 0, 0, now);
    }
  }

  // 4. Approval Workflows & Multi-step Backfill (M2)
  const wfCount = db.prepare('SELECT COUNT(*) as c FROM approval_workflows').get()?.c || 0;
  if (wfCount === 0) {
    const insWf = db.prepare(
      'INSERT INTO approval_workflows (id, org_id, name, type, description, min_amount_vnd, max_amount_vnd, steps_json, form_schema_json, active, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    );
    insWf.run(
      'wf-expense-tier',
      'org-ekotech',
      'Quy trình Tạm ứng & Chi phí Chiến dịch',
      'expense',
      'Dưới 10 triệu: Trưởng nhóm duyệt; Từ 10 triệu trở lên: Trưởng nhóm + Giám đốc điều hành duyệt.',
      0,
      null,
      JSON.stringify([
        { step_order: 1, step_name: 'Trưởng bộ phận kiểm tra', approver_role: 'manager', approver_id: 'u-giahuy', threshold_min_vnd: 0 },
        { step_order: 2, step_name: 'Giám đốc phê duyệt ngân sách', approver_role: 'admin', approver_id: 'u-minhanh', threshold_min_vnd: 10000000 },
      ]),
      JSON.stringify([
        { key: 'cost_center', label: 'Mã ngân sách / Chiến dịch', type: 'text', required: true },
        { key: 'payment_method', label: 'Hình thức chi', type: 'select', options: ['Chuyển khoản công ty', 'Tạm ứng cá nhân'], required: true },
      ]),
      1,
      'u-minhanh',
      now,
    );
    insWf.run(
      'wf-leave',
      'org-ekotech',
      'Quy trình Xin nghỉ phép & Công tác',
      'leave',
      'Đơn nghỉ phép được quản lý trực tiếp duyệt, sau đó nhân sự xác nhận số ngày phép còn lại.',
      0,
      null,
      JSON.stringify([
        { step_order: 1, step_name: 'Quản lý trực tiếp duyệt', approver_role: 'manager', approver_id: 'u-giahuy' },
        { step_order: 2, step_name: 'Nhân sự xác nhận quỹ phép', approver_role: 'member', approver_id: 'u-linhchi' },
      ]),
      JSON.stringify([
        { key: 'leave_category', label: 'Loại phép', type: 'select', options: ['Phép năm', 'Nghỉ ốm', 'Nghỉ không lương'], required: true },
        { key: 'leave_days', label: 'Số ngày nghỉ', type: 'number', required: true },
      ]),
      1,
      'u-minhanh',
      now,
    );
    insWf.run(
      'wf-correction',
      'org-ekotech',
      'Giải trình Chấm công & Quên Check-in',
      'attendance_correction',
      'Bổ sung giờ vào/ra thực tế khi quên chấm công.',
      0,
      null,
      JSON.stringify([
        { step_order: 1, step_name: 'Quản lý & Nhân sự xác nhận', approver_role: 'manager', approver_id: 'u-giahuy' },
      ]),
      JSON.stringify([
        { key: 'work_date', label: 'Ngày giải trình', type: 'date', required: true },
        { key: 'requested_check_in', label: 'Giờ vào thực tế', type: 'text', required: true },
        { key: 'requested_check_out', label: 'Giờ ra thực tế', type: 'text', required: false },
      ]),
      1,
      'u-minhanh',
      now,
    );

    const stepCount = db.prepare('SELECT COUNT(*) as c FROM approval_steps').get()?.c || 0;
    if (stepCount === 0) {
      const insStep = db.prepare(
        'INSERT INTO approval_steps (id, approval_id, step_order, step_name, approver_role, approver_id, status, decided_by, comment, decided_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      );
      if (db.prepare("SELECT id FROM approvals WHERE id = 'app-01'").get()) {
        db.prepare("UPDATE approvals SET workflow_id = 'wf-expense-tier', current_step = 1, total_steps = 2 WHERE id = 'app-01'").run();
        insStep.run('ast-app01-1', 'app-01', 1, 'Trưởng bộ phận kiểm tra', 'manager', 'u-giahuy', 'pending', null, '', null);
        insStep.run('ast-app01-2', 'app-01', 2, 'Giám đốc phê duyệt ngân sách', 'admin', 'u-minhanh', 'pending', null, '', null);
      }
      if (db.prepare("SELECT id FROM approvals WHERE id = 'app-02'").get()) {
        db.prepare("UPDATE approvals SET workflow_id = 'wf-leave', current_step = 1, total_steps = 2 WHERE id = 'app-02'").run();
        insStep.run('ast-app02-1', 'app-02', 1, 'Quản lý trực tiếp duyệt', 'manager', 'u-giahuy', 'pending', null, '', null);
        insStep.run('ast-app02-2', 'app-02', 2, 'Nhân sự xác nhận quỹ phép', 'member', 'u-linhchi', 'pending', null, '', null);
      }
    }
  }

  // 5. Task Sprints, Dependencies, OKRs & Deals (M4)
  const sprintCount = db.prepare('SELECT COUNT(*) as c FROM task_sprints').get()?.c || 0;
  if (sprintCount === 0) {
    const insSprint = db.prepare(
      'INSERT INTO task_sprints (id, org_id, project_id, name, goal, start_date, end_date, status, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    );
    insSprint.run('spr-q4-1', 'org-ekotech', 'proj-ekotech', 'Sprint 12 · Tài liệu & quy trình nội bộ', 'Hoàn thiện kho tệp, phân quyền và quy trình phê duyệt', '2026-11-16', '2026-11-30', 'active', now);
    insSprint.run('spr-q4-2', 'org-ekotech', 'proj-koc', 'Sprint Mega Live 12.12', 'Chốt 150 KOC & kiểm soát tiến độ sản xuất nội dung', '2026-11-23', '2026-12-12', 'active', now);

    db.prepare("UPDATE tasks SET sprint_id = 'spr-q4-1', story_points = 5, okr_id = 'okr-01' WHERE id = 'task-02'").run();
    db.prepare("UPDATE tasks SET sprint_id = 'spr-q4-1', story_points = 3, okr_id = 'okr-01' WHERE id = 'task-03'").run();
    db.prepare("UPDATE tasks SET sprint_id = 'spr-q4-2', story_points = 8 WHERE id = 'task-01'").run();
  }

  const depCount = db.prepare('SELECT COUNT(*) as c FROM task_dependencies').get()?.c || 0;
  if (depCount === 0 && db.prepare("SELECT id FROM tasks WHERE id = 'task-01'").get() && db.prepare("SELECT id FROM tasks WHERE id = 'task-04'").get()) {
    db.prepare('INSERT OR IGNORE INTO task_dependencies (id, org_id, task_id, depends_on_task_id, dep_type, created_at) VALUES (?,?,?,?,?,?)')
      .run('tdep-01', 'org-ekotech', 'task-04', 'task-01', 'blocks', now);
  }

  db.prepare("UPDATE okrs SET owner_id = COALESCE(owner_id, 'u-giahuy'), status = 'on_track', progress_mode = 'auto_tasks' WHERE id = 'okr-01'").run();
  if (!db.prepare("SELECT id FROM okrs WHERE id = 'okr-02'").get()) {
    db.prepare(
      'INSERT INTO okrs (id, org_id, objective, owner_dept, quarter, key_results_json, owner_id, status, progress_mode, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    ).run(
      'okr-02',
      'org-ekotech',
      'Đạt doanh thu chiến dịch Mega Live 12.12 vượt mốc 2,5 tỷ VND',
      'Growth & KOC',
      'Q4 2026',
      JSON.stringify([
        { id: 'kr21', title: 'Ký hợp đồng tối thiểu 120 KOC chủ lực', progress: 84, target: '120 KOC' },
        { id: 'kr22', title: 'Chốt 6 nhãn hàng tài trợ gói Live Studio', progress: 67, target: '6 Deals' },
      ]),
      'u-thaovy',
      'on_track',
      'manual',
      now,
    );
  }

  const dealCount = db.prepare('SELECT COUNT(*) as c FROM deals').get()?.c || 0;
  if (dealCount < 2) {
    const insDeal = db.prepare('INSERT OR IGNORE INTO deals (id, org_id, brand_name, campaign_title, value_vnd, stage, owner_id, koc_count, deadline, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)');
    insDeal.run('deal-02', 'org-ekotech', 'La Roche-Posay VN', 'Chuỗi Review Dược mỹ phẩm 12.12', 240000000, 'proposal', 'u-thaovy', 45, '2026-12-08', now);
    insDeal.run('deal-03', 'org-ekotech', 'Anker Vietnam', 'Livestream Công nghệ Cuối năm', 120000000, 'won', 'u-minhanh', 20, '2026-11-29', now);
  }

  // 6. Channel Topics, Email Templates & Calendar RSVPs (M5)
  const topicCount = db.prepare('SELECT COUNT(*) as c FROM channel_topics').get()?.c || 0;
  if (topicCount === 0) {
    db.prepare("UPDATE channels SET channel_mode = 'forum' WHERE id = 'ch-koc'").run();
    const insTopic = db.prepare(
      'INSERT INTO channel_topics (id, org_id, channel_id, title, icon, color, is_closed, is_pinned, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    );
    insTopic.run('top-koc-brief', 'org-ekotech', 'ch-koc', 'Brief & Key Visual 12.12', '🎨', '#0052FF', 0, 1, 'u-thaovy', now);
    insTopic.run('top-koc-budget', 'org-ekotech', 'ch-koc', 'Tạm ứng & Hợp đồng KOC', '💰', '#0E9F6E', 0, 0, 'u-thaovy', now);
  }

  const tplCount = db.prepare('SELECT COUNT(*) as c FROM email_templates').get()?.c || 0;
  if (tplCount === 0) {
    const insTpl = db.prepare(
      'INSERT INTO email_templates (id, org_id, name, category, subject, body, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)',
    );
    insTpl.run(
      'etpl-koc-brief',
      'org-ekotech',
      'Mời hợp tác KOC Chiến dịch',
      'KOC & Media',
      '[EkoTech] Thư mời hợp tác chiến dịch {{campaign}}',
      'Chào bạn,\n\nĐội ngũ EkoTech Agency trân trọng mời bạn tham gia chiến dịch Mega Live 12.12.\nVui lòng phản hồi báo giá và khung giờ livestream phù hợp trước 17:00 Thứ 6.\n\nTrân trọng,\nEkoTech KOC Team',
      'u-thaovy',
      now,
    );
    insTpl.run(
      'etpl-b2b-quote',
      'org-ekotech',
      'Báo giá Triển khai Doanh nghiệp',
      'Kinh doanh',
      '[Báo giá] Giải pháp vận hành EkoFlow cho {{company}}',
      'Kính gửi Quý đối tác,\n\nEkoTech gửi kèm đề xuất triển khai hệ thống EkoFlow Workspace cho quy mô 50 nhân sự.\nRất mong được hẹn buổi demo trực tiếp trong tuần này.\n\nTrân trọng,\nMinh Anh',
      'u-minhanh',
      now,
    );
    insTpl.run(
      'etpl-hr-welcome',
      'org-ekotech',
      'Chào mừng Nhân sự mới',
      'Nhân sự',
      'Chào mừng gia nhập đại gia đình EkoTech Agency!',
      'Thân gửi bạn,\n\nChào mừng bạn chính thức gia nhập EkoTech. Hãy đăng nhập EkoFlow để xem Sổ tay Vận hành, lịch họp onboarding và kết nối với đồng đội.\n\nChúc bạn có trải nghiệm tuyệt vời!',
      'u-linhchi',
      now,
    );
  }

  const rsvpCount = db.prepare('SELECT COUNT(*) as c FROM calendar_rsvps').get()?.c || 0;
  if (rsvpCount === 0) {
    const insRsvp = db.prepare('INSERT OR IGNORE INTO calendar_rsvps (id, event_id, user_id, status, note, updated_at) VALUES (?,?,?,?,?,?)');
    const calEvents = db.prepare('SELECT id, attendees_json, creator_id FROM calendar_events').all();
    for (const ev of calEvents) {
      const atts = parseJson(ev.attendees_json, []);
      for (const uid of atts) {
        insRsvp.run(`rsvp-${ev.id}-${uid}`, ev.id, uid, uid === ev.creator_id ? 'accepted' : 'pending', '', now);
      }
    }
  }

  // 7. Doc Comments & Entity Links (M6)
  const docCmtCount = db.prepare('SELECT COUNT(*) as c FROM doc_comments').get()?.c || 0;
  if (docCmtCount === 0 && db.prepare("SELECT id FROM docs WHERE id = 'doc-01'").get()) {
    db.prepare('INSERT INTO doc_comments (id, doc_id, block_id, user_id, content, resolved, resolved_by, created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run('dcmt-01', 'doc-01', 'b2', 'u-giahuy', 'Đã cập nhật lại quy chuẩn lưu trữ tệp nội bộ cho cả team.', 0, null, now);
  }

  const linkCount = db.prepare('SELECT COUNT(*) as c FROM entity_links').get()?.c || 0;
  if (linkCount === 0) {
    const insLink = db.prepare(
      'INSERT OR IGNORE INTO entity_links (id, org_id, source_type, source_id, target_type, target_id, label, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)',
    );
    insLink.run('lnk-01', 'org-ekotech', 'doc', 'doc-01', 'task', 'task-02', 'Tài liệu tham khảo', 'u-minhanh', now);
    insLink.run('lnk-02', 'org-ekotech', 'doc', 'note-daily-standup', 'project', 'proj-ekotech', 'Biên bản giao ban dự án', 'u-minhanh', now);
  }

  // 8. Sample disabled Webhook (M7)
  const whCount = db.prepare('SELECT COUNT(*) as c FROM enterprise_webhooks').get()?.c || 0;
  if (whCount === 0) {
    db.prepare(
      'INSERT INTO enterprise_webhooks (id, org_id, name, url, secret, events_json, enabled, last_status, last_triggered_at, created_by, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
    ).run(
      'wh-sample-erp',
      'org-ekotech',
      'Đồng bộ Kế toán ERP (Mẫu)',
      'https://erp.ekotech-demo.vn/hooks/ekoflow',
      'whsec_ekoflow_demo_2026',
      JSON.stringify(['approval.approved', 'deal.updated', 'task.created']),
      0,
      null,
      null,
      'u-minhanh',
      now,
      now,
    );
  }

  // 9. Default Attendance Group (M2)
  const grpCount = db.prepare('SELECT COUNT(*) as c FROM attendance_groups').get()?.c || 0;
  if (grpCount === 0) {
    db.prepare(
      `INSERT INTO attendance_groups (
        id, org_id, name, owner_ids_json, sub_owner_ids_json, timezone, relocation_sync,
        required_mode, required_rules_json, optional_mode, optional_rules_json,
        shift_type, default_shift_id, weekly_shifts_json, auto_public_holidays,
        special_workdays_json, special_offdays_json,
        gps_enabled, gps_locations_json, wifi_enabled, wifi_bssids_json, ip_rules_json,
        require_photo, allow_offsite, ooo_policy, business_trip_policy,
        created_by, created_at, updated_at
      ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    ).run(
      'grp-ekotech-hq',
      'org-ekotech',
      'Nhóm Văn phòng Chính EkoTech',
      JSON.stringify(['u-minhanh']),
      JSON.stringify(['u-linhchi']),
      'Asia/Ho_Chi_Minh',
      1,
      'all',
      '[]',
      'none',
      '[]',
      'fixed',
      'shift-standard',
      JSON.stringify({
        mon: 'shift-standard',
        tue: 'shift-standard',
        wed: 'shift-standard',
        thu: 'shift-standard',
        fri: 'shift-standard',
        sat: null,
        sun: null,
      }),
      1,
      '[]',
      '[]',
      1,
      JSON.stringify([
        {
          id: 'loc-hq',
          name: 'Trụ sở EkoTech Q1',
          address: '72 Lê Thánh Tôn, Quận 1, TP.HCM',
          lat: 10.7769,
          lng: 106.7009,
          radius_m: 300,
        },
      ]),
      1,
      JSON.stringify([
        {
          id: 'wifi-hq',
          ssid: 'EkoTech-Office-5G',
          bssid: 'AA:BB:CC:DD:EE:01',
        },
      ]),
      '[]',
      0,
      1,
      'no_clock',
      'no_clock',
      'u-minhanh',
      now,
      now,
    );
  }
  migrateLegacyPendingApprovals();
}

export function seedCleanProduction() {
  const existing = db.prepare('SELECT COUNT(*) as c FROM users').get()?.c || 0;
  if (existing > 0) return;

  const now = new Date().toISOString();
  const year = new Date().getFullYear();

  // 1. Roles
  const insRole = db.prepare('INSERT OR IGNORE INTO role_permissions (role_key, label, permissions_json) VALUES (?,?,?)');
  for (const [key, cfg] of Object.entries(DEFAULT_ROLES)) {
    insRole.run(key, cfg.label, JSON.stringify(cfg.permissions));
  }

  // 2. Organization (EKOTECH AGENCY)
  const policies = {
    allow_demo_switch: false,
    min_password_length: 6,
    session_ttl_days: 14,
    watermark_enabled: false,
    require_2fa_admin: false,
    dlp_block_guest_download: false,
    dlp_require_share_password: false,
    dlp_external_share_disabled: false,
    domain: 'ekotech.io.vn',
  };
  db.prepare(
    'INSERT INTO organizations (id,name,org_code,plan,storage_quota_bytes,api_quota_monthly,api_usage_count,policies_json,updated_at) VALUES (?,?,?,?,?,?,?,?,?)',
  ).run('org-ekotech', 'EKOTECH AGENCY', '0319610585', 'Enterprise', 50 * 1024 * 1024 * 1024, 100000, 0, JSON.stringify(policies), now);

  // 3. Departments
  const insDept = db.prepare('INSERT INTO departments (id,name,parent_id,manager_id,sort_order,created_at) VALUES (?,?,?,?,?,?)');
  insDept.run('dept-bod', 'Ban Giám đốc', null, 'u-admin-ekotech', 1, now);
  insDept.run('dept-eng', 'Kỹ thuật & Công nghệ', 'dept-bod', 'u-admin-ekotech', 2, now);
  insDept.run('dept-biz', 'Kinh doanh & Đối tác', 'dept-bod', 'u-admin-ekotech', 3, now);
  insDept.run('dept-hr', 'Hành chính - Nhân sự', 'dept-bod', 'u-admin-ekotech', 4, now);

  // 4. Primary Company Admin Account (Clean Start)
  const adminEmail = String(process.env.EKOFLOW_ADMIN_EMAIL || 'trantruong@ekotech.io.vn').trim().toLowerCase();
  const configuredPass = String(process.env.EKOFLOW_ADMIN_PASSWORD || '');
  const initialPass = configuredPass.length >= 8 ? configuredPass : randomBytes(12).toString('base64url');
  const defaultAdminPass = hashPassword(initialPass);
  db.prepare(
    `INSERT INTO users (id,email,password_hash,role_key,name,role,department,avatar_initials,avatar_color,vibe_emoji,vibe_text,status,xp,active,active_org_id,department_id,shift_id,is_platform_admin)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    'u-admin-ekotech',
    adminEmail,
    defaultAdminPass,
    'admin',
    'Trần Văn Trường',
    'Giám đốc',
    'Ban Giám đốc',
    'TT',
    '#0052FF',
    '⚡',
    'Sẵn sàng',
    'online',
    100,
    1,
    'org-ekotech',
    'dept-bod',
    'shift-standard',
    1,
  );

  db.prepare('INSERT INTO organization_members (org_id,user_id,role_key,joined_at) VALUES (?,?,?,?)').run(
    'org-ekotech',
    'u-admin-ekotech',
    'admin',
    now,
  );
  if (initialPass !== configuredPass) {
    db.prepare('UPDATE users SET must_change_password = 1 WHERE id = ?').run('u-admin-ekotech');
    console.log(`[EkoFlow] Initial admin account: ${adminEmail} / ${initialPass} (change it at first sign-in)`);
  }

  // 5. Default Clean Workspace Channel
  db.prepare(
    `INSERT INTO channels (id,name,slug,type,folder,visibility,description,icon,unread_count,created_at,org_id)
     VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    'ch-general',
    'Thông báo chung',
    'thong-bao-chung',
    'channel',
    'general',
    'public',
    'Kênh thông báo nội bộ chính thức của EKOTECH AGENCY.',
    'hash',
    0,
    now,
    'org-ekotech',
  );
  db.prepare('INSERT INTO channel_members (channel_id,user_id,member_role,muted,pinned_chat,joined_at) VALUES (?,?,?,?,?,?)').run(
    'ch-general',
    'u-admin-ekotech',
    'owner',
    0,
    1,
    now,
  );

  // 6. Default Work Shift & Attendance Group (5D Quoc Lo 1A, Dong Hung Thuan Ward, HCMC)
  db.prepare(
    'INSERT INTO work_shifts (id, org_id, name, start_time, end_time, grace_minutes, lunch_minutes, is_default, is_flexible, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run('shift-standard', 'org-ekotech', 'Ca Hành chính (08:30 – 17:30)', '08:30', '17:30', 10, 60, 1, 0, now);

  db.prepare(
    `INSERT INTO attendance_groups (
      id, org_id, name, owner_ids_json, sub_owner_ids_json, timezone, relocation_sync,
      required_mode, required_rules_json, optional_mode, optional_rules_json,
      shift_type, default_shift_id, weekly_shifts_json, auto_public_holidays,
      special_workdays_json, special_offdays_json,
      gps_enabled, gps_locations_json, wifi_enabled, wifi_bssids_json, ip_rules_json,
      require_photo, allow_offsite, ooo_policy, business_trip_policy,
      created_by, created_at, updated_at
    ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(
    'attgrp-ekotech-hq',
    'org-ekotech',
    'Nhóm Văn phòng EkoTech',
    JSON.stringify(['u-admin-ekotech']),
    '[]',
    'Asia/Ho_Chi_Minh',
    1,
    'all',
    '[]',
    'none',
    '[]',
    'fixed',
    'shift-standard',
    JSON.stringify({
      mon: 'shift-standard',
      tue: 'shift-standard',
      wed: 'shift-standard',
      thu: 'shift-standard',
      fri: 'shift-standard',
      sat: null,
      sun: null,
    }),
    1,
    '[]',
    '[]',
    1,
    JSON.stringify([
      {
        id: 'loc-ekotech-hq',
        name: 'Trụ sở EKOTECH AGENCY',
        address: '5D Quốc Lộ 1A, Phường Đông Hưng Thuận, TP.HCM',
        lat: 10.8428,
        lng: 106.6256,
        radius_m: 300,
      },
    ]),
    0,
    '[]',
    '[]',
    0,
    1,
    'no_clock',
    'no_clock',
    'u-admin-ekotech',
    now,
    now,
  );

  // 7. Initial Leave Balance
  db.prepare(
    'INSERT INTO leave_balances (id, org_id, user_id, year, annual_total, annual_used, sick_total, sick_used, unpaid_used, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
  ).run(`lb-${year}-u-admin-ekotech`, 'org-ekotech', 'u-admin-ekotech', year, 12, 0, 5, 0, 0, now);

  // 8. Standard Approval Workflows (No sample submissions)
  const insWf = db.prepare(
    'INSERT INTO approval_workflows (id, org_id, name, type, description, min_amount_vnd, max_amount_vnd, steps_json, form_schema_json, active, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)',
  );
  insWf.run(
    'wf-leave',
    'org-ekotech',
    'Xin nghỉ phép / Công tác',
    'leave',
    'Gửi đơn xin nghỉ phép năm, nghỉ ốm hoặc công tác và tự động đồng bộ bảng công.',
    0,
    null,
    JSON.stringify([{ step_order: 1, step_name: 'Quản lý trực tiếp duyệt', approver_role: 'admin', approver_id: 'u-admin-ekotech' }]),
    JSON.stringify([
      { key: 'leave_category', label: 'Loại phép', type: 'select', options: ['Phép năm', 'Nghỉ ốm', 'Nghỉ không lương'], required: true },
      { key: 'leave_days', label: 'Số ngày nghỉ', type: 'number', required: true },
    ]),
    1,
    'u-admin-ekotech',
    now,
  );
  insWf.run(
    'wf-expense-tier',
    'org-ekotech',
    'Đề xuất Tạm ứng & Duyệt chi',
    'expense',
    'Phê duyệt chi phí vận hành, mua sắm và tạm ứng phòng ban.',
    0,
    null,
    JSON.stringify([{ step_order: 1, step_name: 'Giám đốc duyệt chi', approver_role: 'admin', approver_id: 'u-admin-ekotech' }]),
    JSON.stringify([
      { key: 'cost_center', label: 'Hạng mục chi phí', type: 'text', required: true },
      { key: 'payment_method', label: 'Hình thức thanh toán', type: 'select', options: ['Chuyển khoản công ty', 'Tạm ứng cá nhân'], required: true },
    ]),
    1,
    'u-admin-ekotech',
    now,
  );
  insWf.run(
    'wf-correction',
    'org-ekotech',
    'Giải trình chấm công & Quên Check-in',
    'attendance_correction',
    'Bổ sung giờ vào/ra thực tế khi quên chấm công hoặc gặp đối tác.',
    0,
    null,
    JSON.stringify([{ step_order: 1, step_name: 'Quản lý xác nhận công', approver_role: 'admin', approver_id: 'u-admin-ekotech' }]),
    JSON.stringify([
      { key: 'work_date', label: 'Ngày giải trình', type: 'date', required: true },
      { key: 'requested_check_in', label: 'Giờ vào thực tế', type: 'text', required: true },
      { key: 'requested_check_out', label: 'Giờ ra thực tế', type: 'text', required: false },
    ]),
    1,
    'u-admin-ekotech',
    now,
  );
  insWf.run(
    'wf-ot',
    'org-ekotech',
    'Đăng ký Làm thêm giờ (OT)',
    'ot',
    'Đăng ký và ghi nhận số giờ tăng ca ngoài ca hành chính.',
    0,
    null,
    JSON.stringify([{ step_order: 1, step_name: 'Quản lý duyệt tăng ca', approver_role: 'admin', approver_id: 'u-admin-ekotech' }]),
    JSON.stringify([
      { key: 'ot_hours', label: 'Số giờ OT dự kiến', type: 'number', required: true },
    ]),
    1,
    'u-admin-ekotech',
    now,
  );

  // 9. Slash Skills Catalog
  const skills = [
    ['approve', 'Phê duyệt nhanh', '/approve', 'Vận hành', 'Tạo phiếu xin nghỉ phép, tạm ứng hoặc duyệt chi ngay trong chat.', 'check-circle', '#0052FF', 1, 0],
    ['task', 'Giao việc', '/task', 'Dự án', 'Biến câu chat thành công việc có người phụ trách và hạn chót.', 'list-todo', '#0E9F6E', 1, 0],
    ['poll', 'Bình chọn nhóm', '/poll', 'Cộng tác', 'Tạo khảo sát nhanh ngay trong kênh.', 'bar-chart-2', '#D97706', 1, 0],
    ['standup', 'Daily Standup', '/standup', 'Agile', 'Báo cáo Hôm qua / Hôm nay / Vướng mắc gửi vào kênh.', 'zap', '#0052FF', 1, 0],
    ['checkin', 'Chấm công', '/checkin', 'Nhân sự', 'Check-in Onsite/WFH và theo dõi giờ làm việc.', 'clock', '#0E9F6E', 1, 0],
    ['kudos', 'Ghi nhận Kudos', '/kudos', 'Văn hóa', 'Tuyên dương đồng đội và cộng điểm XP.', 'award', '#D97706', 1, 0],
    ['doc', 'Tài liệu & SOP', '/doc', 'Tri thức', 'Tạo nhanh SOP và chia sẻ vào kênh chat.', 'file-text', '#0052FF', 1, 0],
    ['huddle', 'Họp nhanh Video', '/huddle', 'Giao tiếp', 'Mở phòng họp trực tuyến ngay trên kênh.', 'headphones', '#0B1F5C', 1, 0],
    ['remind', 'Nhắc việc', '/remind', 'Cá nhân', 'Đặt lịch nhắc nhở nhanh.', 'bell', '#DC2626', 1, 0],
  ];
  const insSkill = db.prepare(
    'INSERT OR IGNORE INTO skills_config (key,name,slash_cmd,category,description,icon,accent,enabled,usage_count) VALUES (?,?,?,?,?,?,?,?,?)',
  );
  for (const s of skills) insSkill.run(...s);

  writeAudit(db, {
    actor_id: 'u-admin-ekotech',
    org_id: 'org-ekotech',
    action: 'system.clean_bootstrap',
    target_type: 'organization',
    target_id: 'org-ekotech',
    detail: { mode: 'clean_production', domain: 'ekotech.io.vn' },
  });
}

const BOOTSTRAP_RECENT_FILES = 300;
const BOOTSTRAP_RECENT_ITEMS = 50;
const BOOTSTRAP_RECENT_CHECKINS = 2000;
const BOOTSTRAP_CHECKIN_DAYS = 3;

export const BOOTSTRAP_CLOSED_APPROVALS = 200;
const OPEN_APPROVAL_STATUSES = ['pending', 'cancel_pending'];

export function decorateApprovalsForUser(rows, currentUser, activeOrgId) {
  const todayVn = toVnDateParts(new Date().toISOString()).workDate;
  const openIds = rows.filter((r) => OPEN_APPROVAL_STATUSES.includes(r.status)).map((r) => r.id);
  const pendingStepsByApproval = new Map();
  if (openIds.length > 0) {
    const activeSteps = db
      .prepare(
        `SELECT s.* FROM approval_steps s
         JOIN approvals a ON s.approval_id = a.id
         WHERE COALESCE(a.org_id, 'org-ekotech') = ?
           AND a.status IN ('pending', 'cancel_pending')
           AND s.step_order = a.current_step
           AND s.status = 'pending'`,
      )
      .all(activeOrgId);
    for (const s of activeSteps) {
      if (!pendingStepsByApproval.has(s.approval_id)) pendingStepsByApproval.set(s.approval_id, []);
      pendingStepsByApproval.get(s.approval_id).push(s);
    }
  }
  return rows.map((row) => {
    const base = serializeApproval(row);
    const activeRows = pendingStepsByApproval.get(row.id) || [];
    const canDecide =
      Boolean(currentUser) &&
      OPEN_APPROVAL_STATUSES.includes(row.status) &&
      activeRows.some((s) => canUserDecideStep(currentUser, s, row, { todayVn }).allowed);
    const eligibleSet = new Set();
    for (const s of activeRows) {
      const elig = getEligibleApproversForStep(s, {
        orgId: row.org_id || activeOrgId,
        requesterId: row.requester_id,
        todayVn,
      });
      for (const uid of elig.approverIds) eligibleSet.add(uid);
      for (const uid of elig.delegatedUserIds) eligibleSet.add(uid);
    }
    return {
      ...base,
      can_decide: canDecide,
      current_step_approvers: [...eligibleSet],
    };
  });
}

/** Closed approvals visible to the user, newest first, created before `before` (ISO time). */
export function loadClosedApprovalsPage(currentUser, activeOrgId, { before = null, limit = BOOTSTRAP_CLOSED_APPROVALS } = {}) {
  const picked = [];
  let cursor = before;
  const batch = 500;
  for (;;) {
    const rows = db
      .prepare(
        `SELECT * FROM approvals
         WHERE COALESCE(org_id, 'org-ekotech') = ? AND status NOT IN ('pending', 'cancel_pending')
           AND (? IS NULL OR created_at < ?)
         ORDER BY created_at DESC LIMIT ${batch}`,
      )
      .all(activeOrgId, cursor, cursor);
    for (const row of rows) {
      if (currentUser && !canViewApproval(currentUser, row)) continue;
      if (picked.length === limit) return { rows: picked, has_more: true };
      picked.push(row);
    }
    if (rows.length < batch) return { rows: picked, has_more: false };
    cursor = rows[rows.length - 1].created_at;
  }
}

function loadBootstrapApprovals(currentUser, activeOrgId) {
  const openRows = db
    .prepare(
      "SELECT * FROM approvals WHERE COALESCE(org_id, 'org-ekotech') = ? AND status IN ('pending', 'cancel_pending') ORDER BY created_at DESC",
    )
    .all(activeOrgId)
    .filter((row) => !currentUser || canViewApproval(currentUser, row));
  const closed = loadClosedApprovalsPage(currentUser, activeOrgId);
  const rows = [...openRows, ...closed.rows].sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));
  return { items: decorateApprovalsForUser(rows, currentUser, activeOrgId), has_more: closed.has_more };
}

export const TASK_DONE_WINDOW_DAYS = 90;
export const BOOTSTRAP_DONE_TASKS = 500;
const DONE_AT_SQL = 'COALESCE(completed_at, created_at)';

function visibleTaskRows(currentUser, rows, activeOrgId) {
  return currentUser ? filterVisibleTasks(db, currentUser, rows, activeOrgId) : rows;
}

/** Done tasks visible to the user, newest first, finished before `before` (ISO time). */
export function loadDoneTasksPage(currentUser, activeOrgId, { before = null, after = null, limit = 200 } = {}) {
  const picked = [];
  let cursor = before;
  const batch = 500;
  for (;;) {
    const rows = db
      .prepare(
        `SELECT * FROM tasks
         WHERE COALESCE(org_id, 'org-ekotech') = ? AND status = 'done'
           AND (? IS NULL OR ${DONE_AT_SQL} < ?) AND (? IS NULL OR ${DONE_AT_SQL} >= ?)
         ORDER BY ${DONE_AT_SQL} DESC, id DESC LIMIT ${batch}`,
      )
      .all(activeOrgId, cursor, cursor, after, after);
    const visible = visibleTaskRows(currentUser, rows, activeOrgId);
    for (const row of visible) {
      if (picked.length === limit) return { rows: picked, has_more: true };
      picked.push(row);
    }
    if (rows.length < batch) return { rows: picked, has_more: false };
    cursor = rows[rows.length - 1].completed_at || rows[rows.length - 1].created_at;
  }
}

function loadBootstrapTasks(currentUser, activeOrgId) {
  const openRows = visibleTaskRows(
    currentUser,
    db
      .prepare("SELECT * FROM tasks WHERE COALESCE(org_id, 'org-ekotech') = ? AND status != 'done' ORDER BY position ASC, created_at DESC")
      .all(activeOrgId),
    activeOrgId,
  );
  const windowStart = new Date(Date.now() - TASK_DONE_WINDOW_DAYS * 86400000).toISOString();
  const recent = loadDoneTasksPage(currentUser, activeOrgId, { after: windowStart, limit: BOOTSTRAP_DONE_TASKS });
  const picked = new Set([...openRows, ...recent.rows].map((r) => r.id));
  const openIds = openRows.map((r) => r.id);
  const extra = [];
  for (let i = 0; i < openIds.length; i += 400) {
    const chunk = openIds.slice(i, i + 400);
    const rows = db
      .prepare(`SELECT * FROM tasks WHERE status = 'done' AND parent_task_id IN (${chunk.map(() => '?').join(',')})`)
      .all(...chunk);
    for (const row of visibleTaskRows(currentUser, rows, activeOrgId)) {
      if (!picked.has(row.id)) {
        picked.add(row.id);
        extra.push(row);
      }
    }
  }
  const lastRecent = recent.rows[recent.rows.length - 1];
  const doneCursor = recent.has_more
    ? lastRecent.completed_at || lastRecent.created_at
    : db
        .prepare(`SELECT 1 FROM tasks WHERE COALESCE(org_id, 'org-ekotech') = ? AND status = 'done' AND ${DONE_AT_SQL} < ? LIMIT 1`)
        .get(activeOrgId, windowStart)
      ? windowStart
      : null;
  const rows = [...openRows, ...recent.rows, ...extra].sort(
    (a, b) => Number(a.position ?? 0) - Number(b.position ?? 0) || String(b.created_at).localeCompare(String(a.created_at)),
  );
  return { items: rows.map(serializeTask), done_cursor: doneCursor };
}

export function getBootstrapData(currentUser = null, permissions = [], opts = {}) {
  const isGuest = currentUser?.role_key === 'guest';
  if (currentUser && !currentUser.active_org_id) {
    const memberOrgs = db
      .prepare(
        `SELECT o.*, om.role_key as my_role_key, om.joined_at
         FROM organization_members om
         JOIN organizations o ON o.id = om.org_id
         WHERE om.user_id = ?
         ORDER BY om.joined_at ASC`,
      )
      .all(currentUser.id);
    if (memberOrgs.length === 0) {
      const pendingReq = db
        .prepare("SELECT id FROM org_join_requests WHERE user_id = ? AND status = 'pending' LIMIT 1")
        .get(currentUser.id);
      return {
        auth: { user: currentUser, permissions: [] },
        organization: null,
        organizations: [],
        departments: [],
        users: [currentUser],
        channels: [],
        skills: [],
        approvals: [],
        projects: [],
        tasks: [],
        docs: [],
        files: [],
        standups: [],
        checkins: [],
        kudos: [],
        deals: [],
        okrs: [],
        activeHuddle: null,
        reminders: [],
        unreadMailCount: 0,
        spreadsheets: [],
        baseTables: [],
        cloudStats: {
          logical_bytes: 0,
          recordings_bytes: 0,
          total_used_bytes: 0,
          quota_bytes: FREE_STORAGE_QUOTA_BYTES,
          physical_bytes: 0,
          saved_bytes: 0,
          dedup_ratio_pct: 0,
          chunk_count: 0,
          file_count: 0,
          version_count: 0,
        },
        needs_onboarding: true,
        onboarding_state: pendingReq ? 'pending_approval' : 'uninvited',
      };
    }
  }
  const activeOrgId = currentUser?.active_org_id || 'org-ekotech';

  const users = db
    .prepare(
      `SELECT * FROM users
       WHERE (id IN (SELECT user_id FROM organization_members WHERE org_id = ?) OR COALESCE(active_org_id, 'org-ekotech') = ?)
       ORDER BY xp DESC`,
    )
    .all(activeOrgId, activeOrgId)
    .map(sanitizeUser);

  const allChannels = listChannelRowsForUser(activeOrgId, currentUser?.id);
  const channels = allChannels
    .filter((c) => canAccessChannel(c, currentUser))
    .map((c) => enrichChannelForUser(c, currentUser?.id))
    .sort((a, b) => Number(b.pinned_chat) - Number(a.pinned_chat) || b.last_message_at.localeCompare(a.last_message_at));

  const skills = db.prepare('SELECT * FROM skills_config ORDER BY usage_count DESC').all().map(serializeSkill);
  const approvalPage = isGuest ? { items: [], has_more: false } : loadBootstrapApprovals(currentUser, activeOrgId);
  const approvals = approvalPage.items;
  const projects = db
    .prepare("SELECT * FROM task_projects WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at ASC")
    .all(activeOrgId);
  const taskPage = loadBootstrapTasks(currentUser, activeOrgId);
  const allBootTasks = taskPage.items;
  const hasExplicitTasksLimit = opts?.tasksLimit !== undefined || Boolean(process.env.EKOFLOW_BOOTSTRAP_TASKS_LIMIT);
  const rawTasksLimit = opts?.tasksLimit !== undefined ? Number(opts.tasksLimit) : Number(process.env.EKOFLOW_BOOTSTRAP_TASKS_LIMIT);
  const tasksLimit = hasExplicitTasksLimit && Number.isFinite(rawTasksLimit) ? Math.max(1, Math.min(1000, Math.round(rawTasksLimit))) : null;
  const tasks = tasksLimit !== null ? allBootTasks.slice(0, tasksLimit) : allBootTasks;
  const docs = isGuest
    ? []
    : db
        .prepare("SELECT * FROM docs WHERE deleted_at IS NULL AND COALESCE(org_id, 'org-ekotech') = ? ORDER BY pinned DESC, updated_at DESC")
        .all(activeOrgId)
        .filter((d) => {
          if (!currentUser) return true;
          if (d.author_id === currentUser.id || currentUser.role_key === 'admin') return true;
          const vis = d.visibility || 'org';
          if (vis === 'org') return true;
          const hasPermRow = db
            .prepare("SELECT 1 FROM doc_permissions WHERE doc_id = ? AND ((subject_type = 'user' AND subject_id = ?) OR (subject_type = 'department' AND subject_id = ?)) LIMIT 1")
            .get(d.id, currentUser.id, currentUser.department_id || '');
          if (hasPermRow) return true;
          return Boolean(
            db
              .prepare("SELECT 1 FROM doc_permissions dp JOIN user_group_members ugm ON dp.subject_id = ugm.group_id WHERE dp.doc_id = ? AND dp.subject_type = 'group' AND ugm.user_id = ? LIMIT 1")
              .get(d.id, currentUser.id),
          );
        })
        .map(serializeDoc);
  const accessibleChannelIds = new Set(channels.map((c) => c.id));
  const files = db
    .prepare(`SELECT * FROM files WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at DESC LIMIT ${BOOTSTRAP_RECENT_FILES}`)
    .all(activeOrgId)
    .filter((f) => {
      if (!currentUser) return false;
      if (f.uploader_id === currentUser.id) return true;
      if (f.channel_id) return accessibleChannelIds.has(f.channel_id);
      return !isGuest && (currentUser.role_key === 'admin' || currentUser.is_platform_admin);
    });
  const standups = isGuest
    ? []
    : db
        .prepare(`SELECT * FROM standups WHERE org_id = ? ORDER BY created_at DESC LIMIT ${BOOTSTRAP_RECENT_ITEMS}`)
        .all(activeOrgId);
  const checkins = isGuest
    ? []
    : db
        .prepare(
          `SELECT * FROM checkins WHERE org_id = ?
             AND (checked_out_at IS NULL OR checked_in_at >= ?)
           ORDER BY checked_in_at DESC LIMIT ${BOOTSTRAP_RECENT_CHECKINS}`,
        )
        .all(activeOrgId, new Date(Date.now() - BOOTSTRAP_CHECKIN_DAYS * 24 * 3600 * 1000).toISOString());
  const kudos = isGuest
    ? []
    : db
        .prepare(`SELECT * FROM kudos WHERE org_id = ? ORDER BY created_at DESC LIMIT ${BOOTSTRAP_RECENT_ITEMS}`)
        .all(activeOrgId);
  const deals = isGuest
    ? []
    : db.prepare("SELECT * FROM deals WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at DESC").all(activeOrgId);
  const okrs = isGuest
    ? []
    : db.prepare("SELECT * FROM okrs WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY id ASC").all(activeOrgId).map(serializeOkr);
  const activeHuddleRows = db
    .prepare("SELECT * FROM huddles WHERE active = 1 AND COALESCE(org_id, 'org-ekotech') = ? ORDER BY started_at DESC")
    .all(activeOrgId);
  const myActiveHuddle = currentUser
    ? activeHuddleRows.find((h) => parseJson(h.participants_json, []).includes(currentUser.id))
    : null;
  const activeHuddle = serializeHuddle(myActiveHuddle);
  const reminders = db
    .prepare("SELECT * FROM reminders WHERE user_id = ? AND COALESCE(org_id, 'org-ekotech') = ? ORDER BY done ASC, remind_at ASC")
    .all(currentUser?.id || 'u-minhanh', activeOrgId)
    .map((r) => ({ ...r, done: Boolean(r.done) }));
  const unreadMailCount = currentUser
    ? db
        .prepare(
          "SELECT COUNT(*) as c FROM emails WHERE folder = 'inbox' AND is_read = 0 AND COALESCE(org_id, 'org-ekotech') = ? AND (owner_user_id = ? OR owner_user_id = 'all')",
        )
        .get(activeOrgId, currentUser.id)?.c || 0
    : 0;
  const spreadsheets = isGuest
    ? []
    : db
        .prepare("SELECT id, org_id, title, folder, owner_id, visibility, org_access, updated_at, created_at FROM spreadsheets WHERE deleted_at IS NULL AND COALESCE(org_id, 'org-ekotech') = ? ORDER BY updated_at DESC")
        .all(activeOrgId)
        .filter((s) => {
          if (!currentUser || s.owner_id === currentUser.id || currentUser.role_key === 'admin') return true;
          const vis = s.visibility || 'org';
          if (vis !== 'private' && vis !== 'restricted') return true;
          try {
            if (
              db
                .prepare("SELECT 1 FROM sheet_permissions WHERE sheet_id = ? AND subject_type = 'user' AND subject_id = ? LIMIT 1")
                .get(s.id, currentUser.id)
            ) {
              return true;
            }
            if (
              currentUser.department &&
              db
                .prepare("SELECT 1 FROM sheet_permissions WHERE sheet_id = ? AND subject_type = 'department' AND lower(subject_id) = lower(?) LIMIT 1")
                .get(s.id, String(currentUser.department).trim())
            ) {
              return true;
            }
          } catch {}
          return false;
        });
  const baseTables = db
    .prepare("SELECT * FROM base_tables WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at ASC")
    .all(activeOrgId)
    .reduce((acc, t) => {
      const lvl = baseAccessLevel(db, t, currentUser);
      if (lvl) {
        acc.push({
          ...serializeBaseTable(t),
          my_access: lvl,
          visibility: t.visibility || 'org',
          org_access: t.org_access || 'edit',
        });
      }
      return acc;
    }, []);

  const orgRow =
    db.prepare('SELECT * FROM organizations WHERE id = ?').get(activeOrgId) ||
    db.prepare("SELECT * FROM organizations WHERE id = 'org-ekotech'").get();
  const serializeOrgRow = (row) =>
    row
      ? {
          id: row.id,
          name: row.name,
          org_code: row.org_code,
          plan: row.plan,
          status: row.status || 'active',
          max_users: Number(row.max_users || 50),
          default_locale: row.default_locale || 'vi',
          allowed_domains: parseJson(row.allowed_domains_json, []),
          domain_join_mode: row.domain_join_mode || 'approval',
          disabled_modules: parseJson(row.disabled_modules_json, []),
          support_access_until: row.support_access_until || null,
          support_notice: row.support_notice || '',
          storage_quota_bytes: row.storage_quota_bytes,
          api_quota_monthly: row.api_quota_monthly,
          api_usage_count: row.api_usage_count,
          policies: parseJson(row.policies_json, {}),
          updated_at: row.updated_at,
        }
      : null;
  const organization = serializeOrgRow(orgRow);
  const memberOrgRows = currentUser
    ? db
        .prepare(
          `SELECT o.*, om.role_key as my_role_key, om.joined_at
           FROM organization_members om
           JOIN organizations o ON o.id = om.org_id
           WHERE om.user_id = ?
           ORDER BY om.joined_at ASC`,
        )
        .all(currentUser.id)
    : [];
  const organizations =
    memberOrgRows.length > 0
      ? memberOrgRows.map((row) => ({
          ...serializeOrgRow(row),
          my_role_key: row.my_role_key,
          is_active: row.id === (organization?.id || activeOrgId),
        }))
      : organization
      ? [{ ...organization, my_role_key: currentUser?.role_key || 'member', is_active: true }]
      : [];
  const departments = db
    .prepare("SELECT * FROM departments WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY sort_order ASC, name ASC")
    .all(activeOrgId);

  return {
    auth: { user: currentUser, permissions },
    organization,
    organizations,
    departments,
    users,
    channels,
    skills,
    approvals,
    approvals_has_more: approvalPage.has_more,
    projects,
    tasks,
    tasks_done_cursor: taskPage.done_cursor,
    tasks_meta: {
      total: allBootTasks.length,
      loaded: tasks.length,
      limit: tasksLimit ?? tasks.length,
      has_more: tasks.length < allBootTasks.length || Boolean(taskPage.done_cursor),
      next_offset: tasks.length,
    },
    docs,
    files,
    standups,
    checkins,
    kudos,
    deals,
    okrs,
    activeHuddle,
    reminders,
    unreadMailCount,
    spreadsheets,
    baseTables,
    cloudStats: getCloudStats(db, activeOrgId),
  };
}

export function provisionStartupStarterKit(dbInstance, { orgId, orgName, founderUserId }) {
  if (!dbInstance || !orgId || !founderUserId) return;
  const now = new Date().toISOString();
  const suffix = String(orgId).replace(/[^a-zA-Z0-9_-]/g, '').slice(-8) || 'org';
  const year = new Date().getFullYear();

  // 1. Default Department
  const existingDept = dbInstance
    .prepare("SELECT id FROM departments WHERE COALESCE(org_id, 'org-ekotech') = ? LIMIT 1")
    .get(orgId);
  const deptId = existingDept?.id || `dept-hq-${suffix}`;
  if (!existingDept) {
    dbInstance
      .prepare('INSERT OR IGNORE INTO departments (id, org_id, name, parent_id, manager_id, sort_order, created_at) VALUES (?,?,?,?,?,?,?)')
      .run(deptId, orgId, 'Ban Điều hành', null, founderUserId, 1, now);
    dbInstance.prepare('UPDATE users SET department_id = COALESCE(department_id, ?) WHERE id = ?').run(deptId, founderUserId);
  }

  // 2. Default #chung public channel + welcome message
  const existingCh = dbInstance
    .prepare("SELECT id FROM channels WHERE COALESCE(org_id, 'org-ekotech') = ? LIMIT 1")
    .get(orgId);
  if (!existingCh) {
    const chId = `ch-chung-${suffix}`;
    dbInstance
      .prepare(
        'INSERT OR IGNORE INTO channels (id, org_id, name, slug, type, folder, visibility, description, icon, unread_count, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
      )
      .run(chId, orgId, 'chung', 'chung', 'channel', 'general', 'public', `Kênh thảo luận chung của ${orgName}`, 'hash', 0, now);
    dbInstance
      .prepare('INSERT OR IGNORE INTO channel_members (channel_id, user_id, member_role, muted, pinned_chat, joined_at) VALUES (?,?,?,?,?,?)')
      .run(chId, founderUserId, 'owner', 0, 1, now);
    dbInstance
      .prepare(
        'INSERT OR IGNORE INTO messages (id, channel_id, sender_id, content, msg_type, created_at) VALUES (?,?,?,?,?,?)',
      )
      .run(`msg-welcome-${suffix}`, chId, founderUserId, `Chào mừng ${orgName} khởi tạo không gian làm việc độc lập trên EkoFlow.`, 'system', now);
  }

  // 3. Default Work Shift
  const existingShift = dbInstance
    .prepare("SELECT id FROM work_shifts WHERE COALESCE(org_id, 'org-ekotech') = ? LIMIT 1")
    .get(orgId);
  const shiftId = existingShift?.id || `shift-std-${suffix}`;
  if (!existingShift) {
    dbInstance
      .prepare(
        'INSERT OR IGNORE INTO work_shifts (id, org_id, name, start_time, end_time, grace_minutes, lunch_minutes, is_default, is_flexible, created_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
      )
      .run(shiftId, orgId, 'Ca Hành chính (08:30 – 17:30)', '08:30', '17:30', 10, 60, 1, 0, now);
    dbInstance.prepare('UPDATE users SET shift_id = ? WHERE id = ? AND (shift_id IS NULL OR shift_id = ?)').run(shiftId, founderUserId, 'shift-standard');
  }

  // 4. Default Attendance Group
  const existingAttGrp = dbInstance
    .prepare("SELECT id FROM attendance_groups WHERE COALESCE(org_id, 'org-ekotech') = ? LIMIT 1")
    .get(orgId);
  if (!existingAttGrp) {
    dbInstance
      .prepare(
        `INSERT OR IGNORE INTO attendance_groups (
          id, org_id, name, owner_ids_json, sub_owner_ids_json, timezone, relocation_sync,
          required_mode, required_rules_json, optional_mode, optional_rules_json,
          shift_type, default_shift_id, weekly_shifts_json, auto_public_holidays,
          special_workdays_json, special_offdays_json,
          gps_enabled, gps_locations_json, wifi_enabled, wifi_bssids_json, ip_rules_json,
          require_photo, allow_offsite, ooo_policy, business_trip_policy,
          created_by, created_at, updated_at
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .run(
        `attgrp-hq-${suffix}`,
        orgId,
        `Nhóm Văn phòng Chính — ${orgName}`,
        JSON.stringify([founderUserId]),
        '[]',
        'Asia/Ho_Chi_Minh',
        1,
        'all',
        '[]',
        'none',
        '[]',
        'fixed',
        shiftId,
        JSON.stringify({ mon: shiftId, tue: shiftId, wed: shiftId, thu: shiftId, fri: shiftId, sat: null, sun: null }),
        1,
        '[]',
        '[]',
        0,
        '[]',
        0,
        '[]',
        '[]',
        0,
        1,
        'no_clock',
        'no_clock',
        founderUserId,
        now,
        now,
      );
  }

  // 5. Initial Leave Balance for Founder
  dbInstance
    .prepare(
      'INSERT OR IGNORE INTO leave_balances (id, org_id, user_id, year, annual_total, annual_used, sick_total, sick_used, unpaid_used, updated_at) VALUES (?,?,?,?,?,?,?,?,?,?)',
    )
    .run(`lb-${year}-${founderUserId}-${suffix}`, orgId, founderUserId, year, 12, 0, 5, 0, 0, now);

  // 6. Starter Approval Workflows (Full Lark Mind-Map + Form Widgets)
  const wfCount =
    dbInstance.prepare("SELECT COUNT(*) as c FROM approval_workflows WHERE COALESCE(org_id, 'org-ekotech') = ?").get(orgId)?.c || 0;
  if (wfCount === 0) {
    const insWf = dbInstance.prepare(
      'INSERT OR IGNORE INTO approval_workflows (id, org_id, name, type, description, group_name, icon_key, min_amount_vnd, max_amount_vnd, steps_json, form_schema_json, process_graph_json, active, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
    );
    const leaveGraph = {
      version: 1,
      start_label: 'Nhân sự gửi đơn nghỉ',
      nodes: [
        { id: `ap-lv-${suffix}`, type: 'approver', label: 'Quản lý trực tiếp duyệt', approver_role: 'manager', approver_id: '', threshold_min_vnd: 0 },
      ],
    };
    const expenseSchema = [
      { key: 'has_vat', label: 'Xuất hóa đơn VAT?', type: 'select', options: ['Có xuất VAT', 'Không VAT'], required: true },
      { key: 'note', label: 'Nội dung chi chi tiết', type: 'textarea', required: true },
    ];
    const expenseGraph = {
      version: 1,
      start_label: 'Nhân sự gửi đề xuất chi',
      nodes: [
        { id: `ap-exp1-${suffix}`, type: 'approver', label: 'Trưởng bộ phận xác nhận', approver_role: 'manager', approver_id: '', threshold_min_vnd: 0 },
        {
          id: `cr-exp-${suffix}`,
          type: 'condition_router',
          label: 'Rẽ nhánh theo hóa đơn VAT',
          branches: [
            {
              id: `br-vat-${suffix}`,
              name: 'Có xuất VAT',
              priority: 1,
              is_default: false,
              conditions: { logic: 'and', rules: [{ field: 'has_vat', operator: 'eq', value: 'Có xuất VAT' }] },
              nodes: [
                { id: `ap-exp2-${suffix}`, type: 'approver', label: 'Quản trị / Tài chính duyệt chi', approver_role: 'admin', approver_id: founderUserId, threshold_min_vnd: 0 },
              ],
            },
            {
              id: `br-def-${suffix}`,
              name: 'Tạm ứng cá nhân (Mặc định)',
              priority: 2,
              is_default: true,
              nodes: [
                { id: `hd-exp-${suffix}`, type: 'handler', label: 'Hành chính đối soát chứng từ', approver_role: 'manager', approver_id: founderUserId, threshold_min_vnd: 0 },
              ],
            },
          ],
        },
      ],
    };
    insWf.run(
      `wf-leave-${suffix}`,
      orgId,
      'Xin nghỉ phép',
      'leave',
      'Quy trình xin nghỉ phép / nghỉ ốm chuẩn cho startup',
      'Nhân sự',
      'plane',
      0,
      null,
      JSON.stringify([{ step_order: 1, step_name: 'Quản lý trực tiếp duyệt', approver_role: 'manager' }]),
      JSON.stringify([{ key: 'leave_kind', label: 'Loại nghỉ', type: 'select', options: ['Nghỉ phép năm', 'Nghỉ việc riêng', 'Công tác'], required: true }]),
      JSON.stringify(leaveGraph),
      1,
      founderUserId,
      now,
    );
    insWf.run(
      `wf-expense-${suffix}`,
      orgId,
      'Đề xuất chi phí & VAT',
      'expense',
      'Phê duyệt tạm ứng hoặc thanh toán có rẽ nhánh VAT tự động',
      'Tài chính',
      'receipt',
      0,
      null,
      JSON.stringify([
        { step_order: 1, step_name: 'Trưởng bộ phận xác nhận', approver_role: 'manager' },
        { step_order: 2, step_name: 'Quản trị / Tài chính duyệt chi', approver_role: 'admin' },
      ]),
      JSON.stringify(expenseSchema),
      JSON.stringify(expenseGraph),
      1,
      founderUserId,
      now,
    );
  }

  // 6b. Starter Day-0 Startup OS Bundle (Project, EkoBase + Reminder, Wiki Handbook, EkoSheet, Knowledge Link)
  const projId = `proj-ops-${suffix}`;
  dbInstance
    .prepare('INSERT OR IGNORE INTO task_projects (id, org_id, name, code, color, owner_id, description, created_at) VALUES (?,?,?,?,?,?,?,?)')
    .run(projId, orgId, `Vận hành & Tăng trưởng (${orgName})`, 'OPS', '#0052FF', founderUserId, 'Dự án khởi đầu điều phối công việc trọng tâm của công ty.', now);

  const baseId = `base-crm-${suffix}`;
  const baseFields = [
    { id: 'f_title', name: 'Hợp đồng / Hạng mục', type: 'text', width: 220 },
    { id: 'f_status', name: 'Trạng thái', type: 'single_select', width: 150, options: ['Đang thực hiện', 'Chờ thanh toán', 'Hoàn thành'] },
    { id: 'f_due', name: 'Hạn chót', type: 'date', width: 140 },
    { id: 'f_amount', name: 'Giá trị (VND)', type: 'currency_vnd', width: 150 },
  ];
  const baseExists = dbInstance.prepare('SELECT id FROM base_tables WHERE id = ?').get(baseId);
  if (!baseExists) {
    dbInstance
      .prepare('INSERT OR IGNORE INTO base_tables (id, org_id, name, icon, description, fields_json, owner_id, created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(baseId, orgId, 'Hợp đồng & Thu tiền', 'table', 'Theo dõi hợp đồng và tự động nhắc hạn thu tiền trước 1 ngày.', JSON.stringify(baseFields), founderUserId, now);
    const tomorrowIso = new Date(Date.now() + 7 * 3600 * 1000 + 86400 * 1000).toISOString().slice(0, 10);
    const recId = `rec-crm-${suffix}`;
    dbInstance
      .prepare('INSERT OR IGNORE INTO base_records (id, table_id, values_json, position, created_by, updated_at, created_at) VALUES (?,?,?,?,?,?,?)')
      .run(recId, baseId, JSON.stringify({ f_title: `Gói khởi tạo ${orgName}`, f_status: 'Chờ thanh toán', f_due: tomorrowIso, f_amount: 15000000 }), 0, founderUserId, now, now);
    const chRow = dbInstance.prepare("SELECT id FROM channels WHERE COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at ASC LIMIT 1").get(orgId);
    dbInstance
      .prepare('INSERT OR IGNORE INTO base_automations (id, table_id, name, enabled, trigger_json, action_json, created_at) VALUES (?,?,?,?,?,?,?)')
      .run(
        `bauto-rem-${suffix}`,
        baseId,
        'Nhắc hạn thu tiền trước 1 ngày',
        1,
        JSON.stringify({ event: 'date_reminder', date_field_id: 'f_due', offset_days: 1, include_overdue: true, field_id: 'f_status', operator: 'eq', equals: 'Chờ thanh toán' }),
        JSON.stringify({ type: 'remind_notify', actions: [{ type: 'remind_notify', template: 'Sắp đến hạn: {{Hợp đồng / Hạng mục}} ({{Hạn chót}})' }, { type: 'chat_message', channel_id: chRow?.id || `ch-chung-${suffix}`, template: 'Nhắc hạn thu tiền: {{Hợp đồng / Hạng mục}}' }] }),
        now,
      );

    const docId = `doc-sop-${suffix}`;
    dbInstance
      .prepare('INSERT OR IGNORE INTO docs (id, org_id, title, emoji, category, doc_type, location_space, folder, blocks_json, author_id, visibility, doc_status, updated_at, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)')
      .run(
        docId,
        orgId,
        `Cẩm nang Vận hành ${orgName}`,
        '📘',
        'SOP',
        'wiki',
        'wiki',
        'SOP',
        JSON.stringify([
          { id: `b1-${suffix}`, type: 'h1', text: `Không gian làm việc độc lập — ${orgName}` },
          { id: `b2-${suffix}`, type: 'p', text: 'Tài liệu SOP mặc định đã được liên kết sẵn với Bảng Hợp đồng & Thu tiền và Quy trình Phê duyệt.' },
        ]),
        founderUserId,
        'org',
        'published',
        now,
        now,
      );

    dbInstance
      .prepare('INSERT OR IGNORE INTO spreadsheets (id, org_id, title, folder, owner_id, tabs_json, updated_at, created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(
        `sh-budget-${suffix}`,
        orgId,
        'Ngân sách & Dòng tiền Startup',
        'Tài chính & KPI',
        founderUserId,
        JSON.stringify([{ id: 't1', name: 'Tháng hiện tại', cells: { A1: { v: 'Hạng mục' }, B1: { v: 'Dự kiến (VND)' }, A2: { v: 'Vận hành hệ thống' }, B2: { v: 0 } } }]),
        now,
        now,
      );

    dbInstance
      .prepare('INSERT OR IGNORE INTO entity_links (id, org_id, source_type, source_id, target_type, target_id, label, created_by, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .run(`lnk-init-${suffix}`, orgId, 'doc', docId, 'base_record', recId, 'Tài liệu & Theo dõi công nợ', founderUserId, now);
  }

  // 7. Root Cloud Folder + 50GB Internal Storage Quota & Buffer Config
  dbInstance
    .prepare('INSERT OR IGNORE INTO cloud_folders (id, org_id, parent_id, name, visibility, owner_id, created_at) VALUES (?,?,?,?,?,?,?)')
    .run(`fld-root-${orgId}`, orgId, null, `Thư mục gốc ${orgName}`, 'team', founderUserId, now);

  const orgRowMeta = dbInstance.prepare('SELECT plan, storage_quota_bytes FROM organizations WHERE id = ?').get(orgId);
  const quotaBytes = Number(orgRowMeta?.storage_quota_bytes || getPlanStorageQuotaBytes(orgRowMeta?.plan));
  dbInstance
    .prepare(
      `INSERT OR IGNORE INTO r2_buffer_configs (org_id, account_id, bucket, endpoint_url, access_key_id, secret_key_enc, buffer_ttl_hours, web_storage_mode, quota_bytes, evict_threshold_pct, adaptive_redundancy, enabled, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(orgId, '', `eko-${suffix}-buffer`, '', '', '', 24, 'read_only_redirect', quotaBytes, 80, 1, 1, now);

  dbInstance
    .prepare(
      `INSERT OR IGNORE INTO storage_nodes (id, org_id, user_id, device_name, platform, allocated_bytes, used_bytes, status, endpoint_hint, last_seen_at, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?)`,
    )
    .run(`node-r2-${suffix}`, orgId, founderUserId, `Cloudflare R2 Edge Buffer (${orgName})`, 'cloudflare_r2', quotaBytes, 0, 'online', `r2://eko-${suffix}-buffer`, now, now);

  dbInstance
    .prepare(
      `INSERT OR IGNORE INTO org_subscriptions (org_id, plan_code, billing_cycle, seats_limit, unit_price_usd, status, current_period_start, payment_method, updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
    )
    .run(orgId, 'free_15', 'free', 15, 0, 'active', now, 'none', now);
}

export function withTransaction(dbInstance, fn) {
  const targetDb = dbInstance || db;
  targetDb.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    targetDb.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      targetDb.exec('ROLLBACK');
    } catch {}
    throw err;
  }
}

// Digits-only phone key used for exact contact lookup. Vietnamese local numbers
// (0xxxxxxxxx) and +84 / 84 prefixes map to the same key.
export function normalizePhoneNumber(raw) {
  let d = String(raw || '').replace(/[^0-9+]/g, '');
  if (!d) return '';
  if (d.startsWith('+')) d = d.slice(1);
  else if (d.startsWith('00')) d = d.slice(2);
  else if (d.startsWith('0')) d = `84${d.slice(1)}`;
  d = d.replace(/[^0-9]/g, '');
  if (d.length < 8 || d.length > 15) return '';
  return d;
}

// One-time cleanup: older anonymous poll cards stored voter ids in the message payload.
try {
  const rows = db
    .prepare(`SELECT id, card_payload_json FROM messages WHERE card_type = 'poll' AND card_payload_json LIKE '%"anonymous":true%'`)
    .all();
  const update = db.prepare('UPDATE messages SET card_payload_json = ? WHERE id = ?');
  for (const r of rows) {
    const payload = parseJson(r.card_payload_json, null);
    const safe = anonymizePollPayload(payload);
    const next = JSON.stringify(safe);
    if (safe && next !== r.card_payload_json) update.run(next, r.id);
  }
} catch {
  // best effort; serializeMessage hides voter ids either way
}
