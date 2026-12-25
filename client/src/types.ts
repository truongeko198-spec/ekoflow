export type ThemeMode = 'light' | 'dark';
export type NavTab =
  | 'home'
  | 'chat'
  | 'mail'
  | 'meetings'
  | 'calendar'
  | 'notes'
  | 'sheets'
  | 'base'
  | 'workplace'
  | 'contacts'
  | 'cloud'
  | 'tasks'
  | 'goals'
  | 'attendance'
  | 'approvals'
  | 'moments'
  | 'lingo'
  | 'admin';
export type RoleKey = 'admin' | 'manager' | 'member' | 'guest';

export interface User {
  id: string;
  email: string;
  role_key: RoleKey;
  name: string;
  role: string;
  department: string;
  department_id?: string | null;
  bio?: string;
  phone?: string;
  status_expires_at?: string | null;
  dnd_until?: string | null;
  show_last_seen?: boolean;
  last_seen_at?: string | null;
  locale?: 'vi' | 'en' | 'zh';
  timezone?: string | null;
  locale_explicit?: boolean;
  is_platform_admin?: boolean;
  must_change_password?: boolean;
  totp_enabled?: boolean;
  email_verified?: boolean;
  has_password?: boolean;
  avatar_initials: string;
  avatar_color: string;
  vibe_emoji: string;
  vibe_text: string;
  status: string;
  xp: number;
  active: boolean;
}

export interface Organization {
  id: string;
  name: string;
  org_code: string;
  plan: string;
  status?: 'active' | 'suspended';
  max_users?: number;
  default_locale?: 'vi' | 'en' | 'zh';
  disabled_modules?: string[];
  allowed_domains?: string[];
  domain_join_mode?: 'auto' | 'approval';
  code_join_mode?: 'approval' | 'invite_only' | 'open';
  support_access_until?: string | null;
  support_notice?: string;
  storage_quota_bytes: number;
  api_quota_monthly: number;
  api_usage_count: number;
  policies: {
    allow_demo_switch?: boolean;
    min_password_length?: number;
    session_ttl_days?: number;
    watermark_enabled?: boolean;
    require_2fa_admin?: boolean;
    chat_recall_window_minutes?: number;
    chat_edit_window_minutes?: number;
    login_ip_allowlist?: string[];
    upload_block_executables?: boolean;
    upload_blocked_extensions?: string[];
    require_2fa?: 'off' | 'admins' | 'all';
  };
  updated_at: string;
}

export interface OrgInviteItem {
  id: string;
  org_id: string;
  code: string;
  role_key: RoleKey;
  email?: string | null;
  phone?: string | null;
  max_uses: number;
  uses_count: number;
  expires_at?: string | null;
  revoked_at?: string | null;
  created_by?: string;
  created_at: string;
}

export interface OrgJoinRequestItem {
  id: string;
  org_id: string;
  org_name?: string;
  org_code?: string;
  user_id: string;
  email?: string;
  name?: string;
  message?: string;
  status: 'pending' | 'approved' | 'rejected';
  assigned_role_key?: RoleKey;
  reviewed_by?: string | null;
  reviewed_at?: string | null;
  created_at: string;
}

export interface Department {
  id: string;
  name: string;
  parent_id: string | null;
  manager_id: string | null;
  sort_order: number;
  member_count?: number;
  created_at: string;
}

export interface UserSessionItem {
  token_prefix: string;
  device_info: string;
  device_label?: string;
  ip_address: string;
  created_at: string;
  last_active_at: string;
  expires_at: string;
  is_current: boolean;
}

export interface SavedAccountEntry {
  token: string;
  user: Pick<User, 'id' | 'name' | 'email' | 'role' | 'role_key' | 'avatar_initials' | 'avatar_color'>;
  saved_at: string;
}

export interface UserGroupItem {
  id: string;
  name: string;
  description: string;
  created_by: string;
  created_at: string;
  member_ids: string[];
}

export interface MailDomainItem {
  id: string;
  domain: string;
  is_primary: boolean;
  mx_verified: boolean;
  spf_verified: boolean;
  dkim_verified: boolean;
  dmarc_verified: boolean;
  status: string;
  created_at: string;
}

export interface AdminSessionItem {
  token_prefix: string;
  user_id: string;
  user_name: string;
  user_email: string;
  device_info: string;
  device_label?: string;
  ip_address: string;
  created_at: string;
  last_active_at: string;
}

export interface ActivityDayPoint {
  date: string;
  events: number;
  active_users: number;
  active_pct: number;
}

export interface AdminConsolePayload {
  organization: Organization | null;
  departments: Department[];
  userGroups: UserGroupItem[];
  users: User[];
  roles: RolePermissionItem[];
  mailDomains: MailDomainItem[];
  activeSessions: AdminSessionItem[];
  activitySeries: ActivityDayPoint[];
  auditLogs: AuditLogItem[];
  auditLogsNextCursor?: string | null;
  cloudStats: CloudStats;
}

export interface RolePermissionItem {
  role_key: string;
  label: string;
  permissions: string[];
}

export interface AuditLogItem {
  id: string;
  actor_id: string;
  action: string;
  target_type: string;
  target_id: string | null;
  detail: Record<string, any>;
  created_at: string;
}

export interface CloudFolder {
  id: string;
  parent_id: string | null;
  name: string;
  visibility: string;
  owner_id: string;
  access_level?: 'view' | 'edit';
  permissions?: CloudPermissionItem[];
  created_at: string;
}

export interface CloudPermissionItem {
  id: string;
  org_id?: string;
  resource_type: 'file' | 'folder';
  resource_id: string;
  target_type: 'user' | 'department';
  target_id: string;
  permission: 'view' | 'edit';
  granted_by: string;
  created_at: string;
}

export interface CloudFile {
  id: string;
  folder_id: string;
  name: string;
  mime_type: string;
  size_bytes: number;
  current_version_id: string;
  current_version_num: number;
  full_hash: string;
  owner_id: string;
  starred: boolean;
  trashed: boolean;
  trashed_at?: string | null;
  trash_days_left?: number | null;
  visibility: string;
  access_level?: 'view' | 'edit';
  permissions?: CloudPermissionItem[];
  created_at: string;
  updated_at: string;
}

export interface CloudFileVersion {
  id: string;
  file_id: string;
  version_num: number;
  size_bytes: number;
  chunk_size: number;
  chunk_hashes: string[];
  full_hash: string;
  editor_id: string;
  change_note: string;
  created_at: string;
}

export interface CloudShare {
  token: string;
  file_id: string;
  has_password: boolean;
  expires_at: string | null;
  download_count: number;
  created_at: string;
}

export interface CloudStats {
  logical_bytes: number;
  physical_bytes: number;
  saved_bytes: number;
  dedup_ratio_pct: number;
  chunk_count: number;
  file_count: number;
  version_count: number;
  recording_bytes?: number;
  office_bytes?: number;
  total_used_bytes?: number;
  quota_bytes?: number;
}

export interface ChannelMember {
  user_id: string;
  member_role: 'owner' | 'admin' | 'member';
  joined_at: string;
}

export interface Channel {
  id: string;
  name: string;
  slug: string;
  type: 'channel' | 'dm';
  folder: 'projects' | 'departments' | 'dm';
  visibility: string;
  description: string;
  icon: string;
  unread_count: number;
  mention_count?: number;
  thread_unread_count?: number;
  notification_mode?: 'all' | 'mentions' | 'mute';
  muted_until?: string | null;
  draft_content?: string;
  pinned_message_id: string | null;
  created_at: string;
  members?: ChannelMember[];
  member_count?: number;
  muted?: boolean;
  pinned_chat?: boolean;
  archived?: boolean;
  last_message_preview?: string;
  last_message_at?: string;
  last_read_at?: string | null;
  announcement_text?: string;
  announcement_by?: string | null;
  announcement_at?: string | null;
  is_personal?: boolean;
  channel_mode?: 'standard' | 'announcement' | 'forum';
  slow_mode_seconds?: number;
  auto_delete_seconds?: number;
  pin_policy?: 'all' | 'admins';
  dm_peer?: { id: string; name: string; avatar_initials: string; avatar_color: string; vibe_emoji?: string; status?: string } | null;
}

export interface ChannelInvite {
  code: string;
  channel_id: string;
  label: string;
  requires_approval: boolean;
  max_uses: number | null;
  use_count: number;
  expires_at: string | null;
  revoked_at: string | null;
  created_by: string;
  created_by_name: string;
  created_at: string;
  state: 'valid' | 'revoked' | 'expired' | 'used_up';
}

export interface InvitePreview {
  state: 'valid' | 'revoked' | 'expired' | 'used_up';
  requires_approval: boolean;
  already_member: boolean;
  pending_request: boolean;
  needs_org_switch: boolean;
  org: { id: string; name: string };
  channel: { id: string; name: string; description: string; visibility: string; member_count: number };
}

export interface ChannelJoinRequest {
  id: string;
  user_id: string;
  name: string;
  email: string;
  avatar_initials: string;
  avatar_color: string;
  note: string;
  status: string;
  created_at: string;
}

export type ContactRelationship = 'contact' | 'blocked' | 'pending_out' | 'pending_in' | 'none';

export interface ContactCard {
  id: string;
  name: string;
  avatar_initials: string;
  avatar_color: string;
  vibe_emoji?: string;
  same_org: boolean;
  relationship: ContactRelationship;
  connected_at?: string;
}

export interface ContactRequest {
  id: string;
  direction: 'incoming' | 'outgoing';
  status: string;
  message: string;
  created_at: string;
  responded_at: string | null;
  user: ContactCard | null;
}

export interface ContactsOverview {
  contacts: ContactCard[];
  incoming: ContactRequest[];
  outgoing: ContactRequest[];
  blocked: ContactCard[];
  settings: { discover_by_email: boolean; discover_by_phone: boolean; has_phone: boolean };
  limits: { lookupPerHour: number; requestsPerDay: number };
}

export interface FileRecord {
  id: string;
  original_name: string;
  stored_name: string;
  mime_type: string;
  size_bytes: number;
  category: 'media' | 'doc' | 'design' | 'audio' | 'other';
  url: string;
  /** Small preview of a picture, made in the browser when it was sent. */
  thumb_url?: string | null;
  uploader_id?: string;
  channel_id?: string | null;
  compressed?: number;
  created_at?: string;
}

export interface ChatMessage {
  id: string;
  channel_id: string;
  sender_id: string;
  content: string;
  reply_to_id: string | null;
  thread_root_id?: string | null;
  thread_reply_count?: number;
  msg_type?: 'user' | 'system' | 'bot';
  is_urgent?: boolean;
  is_ding?: boolean;
  ding_acks?: string[];
  recalled?: boolean;
  forwarded_from?: { originalId: string; channelName: string; senderName: string } | null;
  mentions?: string[];
  cloud_files?: { id: string; name: string; mime_type: string; size_bytes: number; current_version_num: number }[];
  read_by?: string[];
  is_saved?: boolean;
  thread_unread_count?: number;
  edit_count?: number;
  card_type: 'approval' | 'poll' | 'task' | 'standup' | 'kudos' | 'deal' | 'doc' | 'huddle' | 'bot' | 'mail' | 'merged' | 'contact' | 'event' | 'sticker' | null;
  card_payload: any;
  attachments: FileRecord[];
  reactions: Record<string, string[]>;
  is_pinned: boolean;
  created_at: string;
  edited_at: string | null;
}

export interface SavedMessageItem extends ChatMessage {
  saved_id: string;
  saved_at: string;
  channel_name: string;
}

export interface MessageReadsResult {
  read_users: { id: string; name: string; avatar_initials: string; avatar_color: string; role: string; read_at: string }[];
  unread_users: { id: string; name: string; avatar_initials: string; avatar_color: string; role: string }[];
}

export interface Subtask {
  id: string;
  text: string;
  done: boolean;
  assignee_ids?: string[];
  due_date?: string | null;
  due_time?: string | null;
  priority?: 'urgent' | 'high' | 'medium' | 'low';
  notes?: string;
  completed_at?: string | null;
  completed_by?: string | null;
  promoted_task_id?: string | null;
}

export interface TaskProject {
  id: string;
  name: string;
  code: string;
  color: string;
  owner_id: string;
  description: string;
  created_at: string;
}

export interface TaskComment {
  id: string;
  task_id: string;
  user_id: string;
  user_name?: string;
  user_initials?: string;
  user_color?: string;
  content: string;
  attachments?: CloudFile[];
  mentions?: string[];
  edited_at?: string | null;
  created_at: string;
}

export interface TaskActivity {
  id: string;
  org_id: string;
  task_id: string;
  actor_id: string;
  actor_name: string;
  actor_initials?: string;
  actor_color?: string;
  action: string;
  summary: string;
  meta: Record<string, any>;
  created_at: string;
}

export interface TaskListSection {
  id: string;
  list_id: string;
  name: string;
  position: number;
  created_at: string;
}

export interface TaskListMember {
  list_id: string;
  user_id: string;
  role: 'owner' | 'editor' | 'viewer';
  name: string;
  avatar_initials?: string;
  avatar_color?: string;
  department?: string;
  added_at: string;
}

export interface TaskListItemRef {
  list_id: string;
  task_id: string;
  section_id: string | null;
  position: number;
  added_at: string;
}

export interface TaskStatusDef {
  id: string;
  org_id: string;
  list_id: string | null;
  name: string;
  color: string;
  category: 'todo' | 'in_progress' | 'review' | 'done';
  position: number;
  created_at: string;
}

export interface TaskList {
  id: string;
  org_id: string;
  name: string;
  description: string;
  color: string;
  icon: string;
  owner_id: string;
  my_role: 'owner' | 'editor' | 'viewer' | null;
  restrict_tasks?: boolean;
  sections: TaskListSection[];
  members: TaskListMember[];
  items: TaskListItemRef[];
  task_count: number;
  created_at: string;
  updated_at: string;
}

export interface TaskListRef {
  list_id: string;
  list_name: string;
  list_color: string;
  section_id: string | null;
  section_name: string | null;
  position: number;
}

export interface TaskViewPrefs {
  viewMode?: 'kanban' | 'list' | 'calendar' | 'timeline' | 'workload' | 'focus';
  groupBy?: 'none' | 'status' | 'assignee' | 'due_date' | 'list' | 'section';
  sortBy?: 'position' | 'due_date' | 'priority' | 'title' | 'created_at';
  sortDir?: 'asc' | 'desc';
  showSubtasks?: boolean;
  visibleColumns?: string[];
  sidebarFilter?: string;
  selectedListId?: string | null;
}

export interface TaskTimeLog {
  id: string;
  task_id: string;
  user_id: string;
  started_at: string;
  ended_at: string | null;
  duration_minutes: number;
  note: string;
  created_at: string;
}

export interface TaskRecurrenceConfig {
  interval?: number;
  unit?: 'day' | 'week' | 'month' | 'year';
  weekdays?: number[];
  end_type?: 'never' | 'date' | 'count';
  end_date?: string;
  max_count?: number;
  occurrence_index?: number;
}

export interface SubtaskProgress {
  children_total: number;
  children_done: number;
  checklist_total: number;
  checklist_done: number;
  total: number;
  done: number;
  percent: number | null;
}

export interface TaskTrashItem {
  id: string;
  task_id: string;
  title: string;
  child_count: number;
  deleted_by: string | null;
  deleted_by_name: string | null;
  deleted_at: string;
  purge_at: string;
}

export interface TaskTemplate {
  id: string;
  kind: 'task' | 'list';
  name: string;
  description: string;
  visibility: 'org' | 'private';
  created_by: string;
  created_by_name: string | null;
  created_at: string;
  updated_at: string;
  task_count: number;
  section_names: string[];
  preview: { title: string; checklist_count: number } | null;
}

export interface TaskItem {
  id: string;
  title: string;
  description: string;
  status: 'todo' | 'in_progress' | 'review' | 'done';
  priority: 'urgent' | 'high' | 'medium' | 'low';
  assignee_id: string | null;
  assignee_ids?: string[];
  follower_ids?: string[];
  completion_mode?: 'any' | 'all';
  custom_status_id?: string | null;
  custom_status?: { id: string; name: string; color: string; category: TaskItem['status']; list_id: string | null } | null;
  visibility?: 'org' | 'private';
  completed_by?: { user_id: string; completed_at: string }[];
  start_date?: string | null;
  start_time?: string | null;
  due_date: string;
  due_time?: string | null;
  reminder_rule?: string;
  reminder_at?: string | null;
  reminder_sent_at?: string | null;
  recurrence_rule?: string;
  recurrence_config?: TaskRecurrenceConfig;
  recurrence_series_id?: string | null;
  parent_task_id?: string | null;
  subtask_progress?: SubtaskProgress;
  tags: string[];
  subtasks: Subtask[];
  cloud_files?: CloudFile[];
  project_id?: string;
  actual_minutes?: number;
  completed_at?: string | null;
  comment_count?: number;
  active_timer?: { id: string; user_id: string; started_at: string } | null;
  source_channel_id: string | null;
  source_channel_name?: string | null;
  source_message_id: string | null;
  created_by?: string | null;
  lists?: TaskListRef[];
  estimate_hours: number;
  position: number;
  created_at: string;
  version?: number;
}

export type DocBlockType =
  | 'h1'
  | 'h2'
  | 'h3'
  | 'p'
  | 'bullet'
  | 'number'
  | 'todo'
  | 'toggle'
  | 'callout'
  | 'code'
  | 'quote'
  | 'divider'
  | 'table'
  | 'embed_base'
  | 'image'
  | 'file'
  | 'columns'
  | 'button';

export interface DocInlineRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  strike?: boolean;
  code?: boolean;
  color?: string;
  bg?: string;
  href?: string;
}

export interface DocBlock {
  id: string;
  type: DocBlockType;
  text: string;
  runs?: DocInlineRun[];
  checked?: boolean;
  open?: boolean;
  childrenText?: string;
  rows?: string[][];
  baseTableId?: string;
  columns?: [string, string];
  imageUrl?: string;
  fileId?: string;
  fileName?: string;
  mimeType?: string;
  sizeBytes?: number;
  buttonLabel?: string;
}

export interface DocItem {
  id: string;
  wiki_space_id?: string | null;
  title: string;
  emoji: string;
  category: string;
  doc_type?: 'wiki' | 'note';
  folder?: string;
  tags?: string[];
  pinned?: boolean;
  starred?: boolean;
  location_space?: 'drive' | 'wiki' | 'shared';
  last_opened_at?: string;
  parent_id?: string | null;
  full_width?: boolean;
  show_cover?: boolean;
  doc_status?: 'draft' | 'in_review' | 'published' | 'archived';
  visibility?: 'org' | 'restricted' | 'private';
  cloud_files?: CloudFile[];
  current_version?: number;
  cover_gradient: string;
  blocks: DocBlock[];
  author_id: string;
  updated_at: string;
  created_at: string;
}

export interface DocRevision {
  id: string;
  doc_id: string;
  version_num: number;
  title: string;
  blocks: DocBlock[];
  editor_id: string;
  summary: string;
  created_at: string;
}

export interface ApprovalItem {
  id: string;
  type: 'leave' | 'expense' | 'purchase' | 'attendance_correction' | string;
  title: string;
  requester_id: string;
  amount_vnd: number;
  date_range: string;
  reason: string;
  status: 'pending' | 'approved' | 'rejected' | 'returned' | 'withdrawn' | 'cancel_pending' | 'cancelled';
  decided_by: string | null;
  decided_at: string | null;
  channel_id: string | null;
  message_id: string | null;
  created_at: string;
  workflow_id?: string | null;
  current_step?: number;
  total_steps?: number;
  custom_fields?: Record<string, any>;
  cloud_files?: CloudFile[];
  cc_user_ids?: string[];
  can_decide?: boolean;
  can_admin_override?: boolean;
  can_request_cancel?: boolean;
  current_step_approvers?: string[];
  cancel_reason?: string | null;
  applied_effects?: Record<string, any>;
}

export interface StandupItem {
  id: string;
  user_id: string;
  yesterday: string;
  today: string;
  blockers: string;
  mood: string;
  created_at: string;
}

export interface CheckinItem {
  id: string;
  user_id: string;
  mode: 'onsite' | 'wfh' | 'remote' | 'leave' | 'ot';
  mood: string;
  checked_in_at: string;
  checked_out_at: string | null;
  streak_days: number;
  work_date?: string;
  late_minutes?: number;
  early_leave_minutes?: number;
  ot_minutes?: number;
  note?: string;
  status_tag?: string;
}

export interface TimesheetCell {
  status: 'ontime' | 'late' | 'early' | 'ot' | 'leave' | 'holiday' | 'absent' | 'missing_checkout';
  checkIn: string;
  checkOut: string;
  mode: string;
  lateMinutes: number;
  earlyLeaveMinutes: number;
  otMinutes: number;
  workedHours?: number;
  punchCount?: number;
  punches?: Array<{ checkIn: string; checkOut: string; missingCheckout?: boolean; isOffsite?: boolean }>;
  isOffsite?: boolean;
  needsCorrection?: boolean;
  note: string;
}

export interface TimesheetRow {
  user: User;
  summary: {
    workDays: number;
    lateDays: number;
    earlyLeaveDays?: number;
    lateMinutes: number;
    earlyLeaveMinutes?: number;
    otMinutes: number;
    leaveDays: number;
    absentDays?: number;
    holidayDays?: number;
    missingCheckoutDays?: number;
    offsiteDays?: number;
    totalHours: number;
  };
  cells: Record<string, TimesheetCell>;
}

export interface LeaveTypeConfig {
  id: string;
  org_id: string;
  code: string;
  name: string;
  default_days: number;
  accrual_per_month: number;
  carryover_max: number;
  expiry_month: number | null;
  paid: boolean;
  active: boolean;
}

export interface TimesheetResponse {
  month: string;
  canViewAll: boolean;
  days: { day: number; date: string; isWeekend: boolean }[];
  rows: TimesheetRow[];
}

export interface KudosItem {
  id: string;
  from_user_id: string;
  to_user_id: string;
  badge: string;
  message: string;
  xp_amount: number;
  created_at: string;
}

export interface DealItem {
  id: string;
  brand_name: string;
  campaign_title: string;
  value_vnd: number;
  stage: 'lead' | 'proposal' | 'negotiation' | 'won';
  owner_id: string;
  koc_count: number;
  deadline: string;
  created_at: string;
}

export interface KeyResult {
  id: string;
  title: string;
  progress: number;
  target: string;
}

export interface OkrItem {
  id: string;
  objective: string;
  owner_dept: string;
  quarter: string;
  key_results: KeyResult[];
  updated_at: string;
}

export interface SkillConfig {
  key: string;
  name: string;
  slash_cmd: string;
  category: string;
  description: string;
  icon: string;
  accent: string;
  enabled: boolean;
  usage_count: number;
}

export interface HuddleItem {
  id: string;
  channel_id: string;
  title: string;
  host_id: string;
  participants: string[];
  active: boolean;
  started_at: string;
  meeting_code?: string;
  notes_md?: string;
  notes_doc_id?: string | null;
  calendar_event_id?: string | null;
  ended_at?: string | null;
  duration_text?: string;
  expires_at?: string | null;
  max_participants?: number;
  max_duration_minutes?: number;
  message_count?: number;
  participant_states?: Record<
    string,
    { muted?: boolean; camOn?: boolean; screenOn?: boolean; handRaised?: boolean }
  >;
}

export interface HuddleMessageItem {
  id: string;
  huddle_id: string;
  user_id: string;
  content: string;
  kind: string;
  created_at: string;
}

export interface ReminderItem {
  id: string;
  user_id: string;
  channel_id: string | null;
  text: string;
  remind_at: string;
  done: boolean;
  created_at: string;
}

export interface MailFolderItem {
  id: string;
  org_id?: string;
  user_id: string;
  name: string;
  parent_id?: string | null;
  sort_order: number;
  count?: number;
  created_at: string;
}

export interface MailProviderPreset {
  id: string;
  name: string;
  short_name: string;
  smtp_host: string;
  smtp_port: number;
  smtp_secure: boolean;
  imap_host: string;
  imap_port: number;
  imap_secure: boolean;
  tip: string;
}

export interface MailOAuthProviderStatus {
  provider: 'google' | 'microsoft';
  configured: boolean;
  client_id: string;
  tenant_id: string;
  redirect_uri: string;
  enabled: boolean;
  source: 'org_db' | 'env' | 'unconfigured';
}

export interface MailAccountItem {
  id: string;
  org_id: string;
  user_id?: string | null;
  email_address: string;
  display_name: string;
  provider: string;
  color: string;
  scope: 'personal' | 'shared';
  is_default: boolean;
  auth_type?: 'password' | 'oauth2';
  oauth_provider?: string | null;
  oauth_expires_at?: string | null;
  has_oauth_token?: boolean;
  smtp_host: string;
  smtp_port: number;
  smtp_secure: boolean;
  smtp_user: string;
  imap_host: string;
  imap_port: number;
  imap_secure: boolean;
  imap_user: string;
  has_smtp_pass?: boolean;
  has_imap_pass?: boolean;
  active: boolean;
  status: string;
  last_error?: string | null;
  last_sync_at?: string | null;
  can_edit?: boolean;
  unread_count?: number;
}

export interface MailIdentity {
  id: string;
  name: string;
  email: string;
  label: string;
  is_default: boolean;
  provider?: string;
  auth_type?: string;
  color?: string;
  scope?: string;
  status?: string;
}

export interface MailLabelItem {
  id: string;
  org_id?: string;
  user_id?: string;
  name: string;
  color: string;
  count?: number;
  created_at?: string;
}

export interface MailIcsEvent {
  uid?: string | null;
  method?: string;
  title: string;
  description?: string;
  start_at: string;
  end_at: string;
  all_day?: boolean;
  timezone?: string;
  rrule?: string | null;
  room_or_link?: string;
  organizer?: string;
  attendees?: string[];
  rsvp_status?: 'pending' | 'accepted' | 'tentative' | 'declined';
}

export interface EmailItem {
  id: string;
  thread_id: string;
  folder: 'inbox' | 'sent' | 'drafts' | 'scheduled' | 'outbox' | 'snoozed' | 'archive' | 'trash' | 'spam';
  custom_folder_id?: string | null;
  scheduled_at?: string | null;
  send_after?: string | null;
  snoozed_until?: string | null;
  is_pinned?: boolean;
  ics_raw?: string | null;
  ics_event?: MailIcsEvent | null;
  linked_calendar_event_id?: string | null;
  separate_send?: boolean;
  read_receipt?: boolean;
  sender_account_id?: string | null;
  account_id?: string | null;
  imap_uid?: number | null;
  from_email: string;
  from_name: string;
  to_emails: string[];
  cc_emails: string[];
  bcc_emails?: string[];
  subject: string;
  body: string;
  body_html?: string | null;
  snippet: string;
  labels: string[];
  cloud_files: CloudFile[];
  is_read: boolean;
  is_starred: boolean;
  priority: 'high' | 'normal';
  message_id?: string | null;
  in_reply_to?: string | null;
  references_header?: string | null;
  direction?: 'internal' | 'outbound_external' | 'inbound_external';
  delivery_status?: 'delivered' | 'queued' | 'undo_pending' | 'sent_external' | 'failed' | 'draft';
  external_error?: string | null;
  outbox_id?: string | null;
  outbox_status?: string | null;
  outbox_error?: string | null;
  owner_user_id: string;
  created_at: string;
}

export interface SheetCell {
  v: string;
  bold?: boolean;
  italic?: boolean;
  underline?: boolean;
  wrap?: boolean;
  fontSize?: number;
  align?: 'left' | 'center' | 'right';
  fmt?: 'text' | 'number' | 'vnd' | 'pct' | 'date';
  decimals?: number;
  dateFormat?: 'dd/MM/yyyy' | 'yyyy-MM-dd' | 'dd/MM/yyyy HH:mm';
  border?: { top?: string; right?: string; bottom?: string; left?: string };
  bg?: string;
  color?: string;
}

export interface SheetConditionalRule {
  id: string;
  col: string;
  op: 'gt' | 'lt' | 'eq' | 'contains';
  value: string;
  tone: 'success' | 'warning' | 'danger' | 'info';
}

export interface SheetCellComment {
  text: string;
  author?: string;
  updated_at: string;
}

export interface SheetMergeRange {
  start: string;
  end: string;
}

export interface SheetDataValidation {
  range: string;
  type: 'list';
  options: string[];
  allowCustom?: boolean;
}

export interface SheetProtectedRange {
  id: string;
  range: string;
  label?: string;
  ownerId?: string;
  lockedByName?: string;
}

export interface SheetTab {
  id: string;
  name: string;
  cells: Record<string, SheetCell>;
  colWidths?: Record<string, number>;
  frozenRows?: number;
  frozenCols?: number;
  conditionalRules?: SheetConditionalRule[];
  comments?: Record<string, SheetCellComment>;
  merges?: SheetMergeRange[];
  validations?: SheetDataValidation[];
  protectedRanges?: SheetProtectedRange[];
}

export interface SpreadsheetDoc {
  id: string;
  title: string;
  folder: string;
  owner_id: string;
  version?: number;
  locale?: 'vi' | 'en';
  tabs?: SheetTab[];
  updated_at: string;
  created_at: string;
}

export interface SheetSnapshot {
  id: string;
  sheet_id: string;
  version_num: number;
  title: string;
  locale: 'vi' | 'en';
  editor_id?: string | null;
  editor_name?: string | null;
  summary: string;
  tab_count: number;
  cell_count: number;
  created_at: string;
}

export type BaseFieldType =
  | 'text'
  | 'single_select'
  | 'multi_select'
  | 'person'
  | 'date'
  | 'attachment'
  | 'number'
  | 'checkbox'
  | 'url'
  | 'phone'
  | 'email'
  | 'location'
  | 'barcode'
  | 'signature'
  | 'progress'
  | 'currency_vnd'
  | 'rating'
  | 'link_record'
  | 'lookup'
  | 'rollup'
  | 'formula'
  | 'auto_number'
  | 'created_by'
  | 'updated_by'
  | 'created_at'
  | 'updated_at';

export interface BaseField {
  id: string;
  name: string;
  type: BaseFieldType;
  width?: number;
  options?: string[];
  description?: string;
  defaultValue?: any;
  linkedTableId?: string;
  bidirectional?: boolean;
  config?: {
    link_field_id?: string;
    target_table_id?: string;
    target_field_id?: string;
    agg?: 'sum' | 'avg' | 'count' | 'min' | 'max';
    expression?: string;
    prefix?: string;
  };
}

export interface BaseTable {
  id: string;
  name: string;
  icon: string;
  description: string;
  fields: BaseField[];
  owner_id: string;
  version?: number;
  record_count?: number;
  my_access?: 'owner' | 'edit' | 'view';
  visibility?: 'org' | 'restricted';
  org_access?: 'view' | 'edit';
  created_at: string;
}

export interface BaseRecord {
  id: string;
  table_id: string;
  values: Record<string, any>;
  position: number;
  version?: number;
  auto_number?: number;
  created_by: string;
  updated_by?: string | null;
  deleted_at?: string | null;
  deleted_by?: string | null;
  updated_at: string;
  created_at: string;
}

export interface BaseRecordHistoryItem {
  id: string;
  record_id: string;
  actor_id: string | null;
  actor_name: string;
  action: string;
  before: Record<string, any>;
  after: Record<string, any>;
  created_at: string;
}

export interface BasePublicFormItem {
  token: string;
  table_id: string;
  view_id?: string | null;
  title: string;
  description: string;
  enabled: boolean;
  field_ids: string[];
  created_at: string;
}

export interface BaseViewFilter {
  id: string;
  field_id: string;
  op: 'contains' | 'equals' | 'not_equals' | 'is_empty' | 'not_empty';
  value: string;
}

export interface BaseViewSort {
  field_id: string;
  dir: 'asc' | 'desc';
}

export interface BaseColorRule {
  id: string;
  field_id: string;
  equals: string;
  bg: string;
}

export interface BaseViewConfig {
  rowHeight?: 'compact' | 'medium' | 'tall';
  hiddenFields?: string[];
  frozenCount?: number;
  filters?: BaseViewFilter[];
  filterMode?: 'and' | 'or';
  sorts?: BaseViewSort[];
  groupBy?: string;
  colorRules?: BaseColorRule[];
}

export interface BaseViewItem {
  id: string;
  table_id: string;
  name: string;
  view_type: 'grid' | 'kanban' | 'gallery' | 'calendar' | 'gantt' | 'form' | 'dashboard';
  config: BaseViewConfig;
  sort_order: number;
  created_at: string;
}

export interface BaseAutomationItem {
  id: string;
  table_id: string;
  name: string;
  enabled: boolean;
  trigger: { event: 'record_created' | 'record_updated'; field_id?: string; equals?: string };
  action: { type: 'chat_message' | 'create_task'; channel_id?: string; template?: string };
  last_run_at: string | null;
  created_at: string;
}

export interface MeetingRoom {
  id: string;
  name: string;
  location: string;
  capacity: number;
  equipment: string[];
  active: boolean;
}

export interface CalendarEvent {
  id: string;
  title: string;
  description: string;
  event_date: string;
  end_date?: string;
  start_time: string;
  end_time: string;
  start_at?: string;
  end_at?: string;
  timezone?: string;
  all_day?: boolean;
  rrule?: string | null;
  exdates?: string[];
  recurrence_parent_id?: string | null;
  recurrence_instance_start?: string | null;
  master_id?: string;
  occurrence_id?: string;
  occurrence_start?: string;
  is_recurring?: boolean;
  reminders?: number[];
  room_id?: string | null;
  visibility?: 'public' | 'busy_only' | 'private';
  masked?: boolean;
  rsvp_summary?: {
    accepted: number;
    tentative: number;
    declined: number;
    pending: number;
    my_status?: 'accepted' | 'tentative' | 'declined' | 'pending' | null;
  };
  event_type: 'meeting' | 'client' | 'review' | 'hr' | 'milestone';
  room_or_link: string;
  attendees: string[];
  external_attendees?: CalendarExternalAttendee[];
  ics_sequence?: number;
  external_invite?: { sent: boolean; queued?: number; reason?: string; error?: string } | null;
  creator_id: string;
  created_at: string;
}

export interface CalendarExternalAttendee {
  email: string;
  name?: string;
  status: 'needs-action' | 'accepted' | 'tentative' | 'declined';
  responded_at?: string | null;
}

export interface ScheduledMessage {
  id: string;
  channel_id: string;
  sender_id: string;
  content: string;
  send_at: string;
  status: 'pending' | 'sent';
  created_at: string;
}

export interface NotificationItem {
  id: string;
  user_id: string;
  type: string;
  title: string;
  body: string;
  target_tab: NavTab;
  target_type?: string | null;
  target_id?: string | null;
  is_read: boolean;
  urgent?: boolean;
  snoozed_until?: string | null;
  meta?: Record<string, any>;
  created_at: string;
}

export interface NotificationPreferences {
  user_id: string;
  org_id: string;
  push_enabled: boolean;
  sound_enabled: boolean;
  desktop_enabled: boolean;
  dnd_enabled: boolean;
  dnd_start: string;
  dnd_end: string;
  mute_chat: boolean;
  mute_tasks: boolean;
  mute_calls: boolean;
  mute_mail: boolean;
  mute_approvals: boolean;
  mute_calendar: boolean;
  show_preview?: boolean;
  keywords?: string[];
  updated_at: string;
}

export interface PushSubscriptionSummary {
  id: string;
  org_id: string;
  user_id: string;
  endpoint: string;
  device_label: string;
  created_at: string;
  last_used_at: string | null;
}

export interface IncomingCallPayload {
  user_id: string;
  huddle_id: string;
  title: string;
  meeting_code: string;
  channel_id: string;
  caller_id: string;
  caller_name: string;
  caller_initials: string;
  caller_color: string;
  started_at: string;
}

export interface OrganizationSummary extends Organization {
  my_role_key?: string;
  is_active?: boolean;
}

export interface StorageNode {
  id: string;
  org_id: string;
  user_id: string;
  device_name: string;
  platform: 'desktop' | 'mobile' | 'cloudflare_r2';
  allocated_bytes: number;
  used_bytes: number;
  status: 'online' | 'offline';
  endpoint_hint?: string;
  last_seen_at: string;
  created_at: string;
  free_disk_bytes?: number;
  battery_charging?: number | boolean;
  wifi_connected?: number | boolean;
  decommissioned_at?: string | null;
  last_audit_at?: string | null;
  audit_status?: string;
}

export interface MeshShardPlacement {
  index: number;
  role: string;
  hash: string;
  size_bytes: number;
  node_ids: string[];
  r2_buffered: boolean;
}

export interface MeshManifest {
  id: string;
  org_id: string;
  owner_id: string;
  file_name: string;
  mime_type: string;
  original_size: number;
  original_sha256?: string;
  cipher?: string;
  k_required?: number;
  n_total?: number;
  redundancy_mode?: 'rs22' | 'rs42';
  shards?: MeshShardPlacement[];
  r2_buffer_status?: 'buffered' | 'evicted_to_app_mesh' | 'app_mesh_only';
  r2_expires_at?: string | null;
  last_accessed_at?: string | null;
  health_status?: 'healthy' | 'degraded' | 'critical';
  protection_status?: 'protected' | 'syncing';
  live_shards?: number;
  distinct_users?: number;
  anti_affinity_ok?: boolean;
  org_key_version?: number;
  e2ee_mode?: 'server' | 'client_zk';
  client_wrap_meta?: any;
  created_at: string;
}

export interface R2BufferConfig {
  org_id: string;
  account_id: string;
  bucket: string;
  endpoint_url: string;
  access_key_id: string;
  has_secret: boolean;
  buffer_ttl_hours: number;
  web_storage_mode: 'read_only_redirect' | 'allow_web_cache';
  quota_bytes?: number;
  evict_threshold_pct?: number;
  adaptive_redundancy?: boolean;
  enabled: boolean;
  updated_at: string;
}

export interface MeshRepairLog {
  id: string;
  org_id: string;
  action: 'self_heal' | 'proof_of_storage' | string;
  manifests_checked: number;
  manifests_healed: number;
  shards_regenerated: number;
  detail?: any;
  created_at: string;
}

export interface MeshTopology {
  r2Config?: R2BufferConfig | null;
  nodes: StorageNode[];
  manifests: MeshManifest[];
  repairLogs?: MeshRepairLog[];
  summary: {
    storageUsedBytes?: number;
    storageQuotaBytes?: number;
    storageUsagePct?: number;
    devicePoolBytes?: number;
    totalProtectedFiles?: number;
    healthyFiles?: number;
    protectionHealthPct?: number;
    totalAllocatedBytes?: number;
    totalUsedBytes?: number;
    r2BufferedBytes?: number;
    r2QuotaBytes?: number;
    r2UsagePct?: number;
    estimatedMonthlyR2CostUsd?: number;
    adaptiveScheme?: 'rs22' | 'rs42';
    distinctStorageUsers?: number;
    healthyManifests?: number;
    degradedManifests?: number;
    criticalManifests?: number;
    desktopNodesOnline: number;
    mobileNodesOnline: number;
    r2NodesOnline?: number;
    webPolicy?: 'read_only_redirect' | 'allow_web_cache';
  };
}

export interface AttendanceRuleCondition {
  id?: string;
  field: 'dept_or_member' | 'department' | 'user' | 'role';
  operator: 'contains' | 'not_contains';
  values: string[];
}

export interface AttendanceGpsLocation {
  id: string;
  name: string;
  address: string;
  lat: number;
  lng: number;
  radius_m: number;
}

export interface AttendanceWifiBssid {
  id: string;
  ssid: string;
  bssid: string;
}

export interface AttendanceHoliday {
  date: string;
  name: string;
  type: string;
}

export interface AttendanceRosterEntry {
  id?: string;
  group_id: string;
  user_id: string;
  work_date: string;
  shift_id: string | null;
  is_day_off: boolean;
}

export interface AttendanceGroup {
  id: string;
  org_id: string;
  name: string;
  owner_ids: string[];
  sub_owner_ids: string[];
  timezone: string;
  relocation_sync: boolean;
  required_mode: 'all' | 'custom' | 'none';
  required_rules: AttendanceRuleCondition[];
  optional_mode: 'all' | 'custom' | 'none';
  optional_rules: AttendanceRuleCondition[];
  shift_type: 'fixed' | 'scheduled' | 'free';
  default_shift_id: string | null;
  weekly_shifts: Record<string, string | null>;
  auto_public_holidays: boolean;
  special_workdays: { date: string; shift_id?: string | null; reason?: string }[];
  special_offdays: { date: string; reason?: string }[];
  gps_enabled: boolean;
  gps_locations: AttendanceGpsLocation[];
  wifi_enabled: boolean;
  wifi_bssids: AttendanceWifiBssid[];
  ip_rules: string[];
  require_photo: boolean;
  allow_offsite: boolean;
  ooo_policy: 'no_clock' | 'shift_edges' | 'leave_and_return';
  business_trip_policy: 'no_clock' | 'shift_edges' | 'leave_and_return';
  max_corrections_per_month?: number;
  ot_to_comp_leave?: boolean;
  ot_comp_rate?: number;
  required_count?: number;
  optional_count?: number;
  required_member_ids?: string[];
  created_at?: string;
  updated_at?: string;
}

export interface MyAttendanceContext {
  group: AttendanceGroup | null;
  is_optional: boolean;
  today: {
    work_date: string;
    shift: {
      id: string;
      name: string;
      start_time: string;
      end_time: string;
      grace_minutes: number;
      is_flexible?: boolean;
    } | null;
    is_day_off: boolean;
    holiday_name: string | null;
  };
  shifts: any[];
}

export interface ApprovalDelegation {
  id: string;
  org_id: string;
  delegator_id: string;
  delegate_to_id: string;
  delegator_name?: string;
  delegate_to_name?: string;
  start_date: string;
  end_date: string;
  note: string;
  active: boolean;
  created_at: string;
}

export interface PlatformOrgSummary {
  id: string;
  name: string;
  org_code: string;
  plan: string;
  status?: 'active' | 'suspended';
  max_users?: number;
  is_distributor: boolean;
  members_count: number;
  storage_used_bytes?: number;
  storage_quota_bytes?: number;
  support_access_until?: string | null;
  support_access_active?: boolean;
  r2Config: R2BufferConfig;
  r2_live: boolean;
  r2_buffered_bytes: number;
  r2_quota_bytes: number;
  r2_usage_pct: number;
  desktop_nodes_online: number;
  mobile_nodes_online: number;
  device_pool_bytes: number;
  manifests_count: number;
  healthy_manifests: number;
  degraded_manifests: number;
  critical_manifests: number;
  adaptive_scheme: 'rs22' | 'rs42';
  estimated_monthly_r2_cost_usd: number;
}

export interface SupportTicketItem {
  id: string;
  org_id: string;
  org_name?: string;
  org_code?: string;
  requester_id: string;
  requester_name?: string;
  requester_email?: string;
  category: string;
  title: string;
  description: string;
  status: 'open' | 'in_progress' | 'resolved';
  grant_support_access: boolean;
  access_expires_at?: string | null;
  diagnostic?: Record<string, any>;
  resolution_note?: string;
  resolved_by?: string | null;
  created_at: string;
  updated_at: string;
}

export interface OrgDiagnosticsPayload {
  org_id: string;
  name: string;
  org_code: string;
  plan: string;
  status: 'active' | 'suspended';
  max_users: number;
  active_users: number;
  storage_quota_bytes: number;
  disabled_modules: string[];
  support_access_until?: string | null;
  support_access_active: boolean;
  support_notice: string;
  desktop_nodes_online: number;
  mobile_nodes_online: number;
  protection_health_pct: number;
  r2_usage_pct: number;
  mail_accounts_total: number;
  mail_error_count: number;
  failed_webhooks_count: number;
  fts_drift: boolean;
  open_tickets_count: number;
  recent_audits: { id: string; action: string; target_type: string; created_at: string }[];
}

export interface PendingMeshShardItem {
  manifest_id: string;
  file_name: string;
  shard_id: string;
  index: number;
  role: string;
  sha256: string;
  size_bytes: number;
}

export interface PlatformOverviewPayload {
  organizations: PlatformOrgSummary[];
  totals: {
    total_orgs: number;
    total_users: number;
    total_r2_buffered_bytes: number;
    total_device_pool_bytes: number;
    total_estimated_monthly_r2_cost_usd: number;
  };
  cloudStats?: {
    logical_bytes: number;
    physical_bytes: number;
    saved_bytes: number;
    dedup_ratio_pct: number;
    chunk_count: number;
  };
  server_status?: {
    uptime_sec: number;
    memory_mb: number;
    disk?: {
      total_bytes: number;
      free_bytes: number;
      free_pct: number;
    } | null;
    offsite_backup?: {
      configured: boolean;
      encryption_key_set: boolean;
      destination: string | null;
      schedule_hour_vn: number | null;
      last_run: { id: string; started_at: string; finished_at?: string; status: string; size_bytes?: number; file_count?: number; message?: string } | null;
    };
    last_backup?: {
      id: string;
      started_at: string;
      finished_at?: string | null;
      status: string;
      size_bytes: number;
      file_count: number;
      destination: string;
      backup_type: string;
      message?: string;
    } | null;
  };
}

export interface ChannelTabItem {
  id: string;
  org_id: string;
  channel_id: string;
  title: string;
  tab_type: 'doc' | 'sheet' | 'base' | 'link';
  target_id?: string | null;
  url?: string | null;
  created_by: string;
  sort_order: number;
  created_at: string;
}

export interface FavoriteItem {
  id: string;
  org_id: string;
  user_id: string;
  item_type: 'message' | 'email' | 'doc' | 'file';
  item_id: string;
  title: string;
  preview: string;
  source_label: string;
  target_tab: string;
  created_at: string;
}

export interface MailOooSettings {
  user_id: string;
  org_id?: string;
  enabled: boolean;
  start_date: string;
  end_date: string;
  subject: string;
  message_html: string;
  updated_at: string;
}

export interface SystemDiagnostics {
  ok: boolean;
  server_time: string;
  db_ok: boolean;
  org_id: string;
  push_subscriptions: number;
  active_sessions: number;
  dnd_active: boolean;
  dnd_until: string | null;
  tenant_isolated: boolean;
}

export interface MomentComment {
  id: string;
  post_id: string;
  content: string;
  is_anonymous: boolean;
  created_at: string;
  author: {
    id: string;
    name: string;
    avatar_initials: string;
    avatar_color: string;
    role?: string;
  };
  is_mine?: boolean;
}

export interface MomentPost {
  id: string;
  org_id: string;
  category: 'announcement' | 'culture' | 'praise' | 'qa';
  content: string;
  image_url?: string | null;
  is_anonymous: boolean;
  is_pinned: boolean;
  reactions: Record<string, string[]>;
  created_at: string;
  author: {
    id: string;
    name: string;
    avatar_initials: string;
    avatar_color: string;
    role?: string;
  };
  is_mine?: boolean;
  comments: MomentComment[];
}

export interface LingoTerm {
  id: string;
  org_id: string;
  term: string;
  aliases: string[];
  category: string;
  definition: string;
  created_by: string;
  updated_at: string;
}

export interface ChatFolderItem {
  id: string;
  org_id: string;
  user_id: string;
  name: string;
  channel_ids: string[];
  created_at: string;
}

export interface MailAttachmentHubItem {
  key: string;
  file_id: string | null;
  name: string;
  size: number;
  mime_type: string;
  email_id: string;
  email_subject: string;
  from_name: string;
  from_email: string;
  folder: string;
  created_at: string;
}

export interface CalendarCheckinItem {
  event_id: string;
  user_id: string;
  checked_in_at: string;
  name: string;
  avatar_initials: string;
  avatar_color: string;
}

export interface DesktopScreenSource {
  id: string;
  name: string;
  kind: 'screen' | 'window';
  thumbnailDataUrl: string;
}

export interface DesktopPermissionSnapshot {
  platform: string;
  isPackaged: boolean;
  osMedia: {
    camera: string;
    microphone: string;
    screen: string;
  };
  appPermissions: {
    camera: 'granted' | 'denied';
    microphone: 'granted' | 'denied';
    screen: 'granted' | 'denied';
    geolocation: 'granted' | 'denied';
    notifications: 'granted' | 'denied';
  };
}

export interface EkoflowDesktopApi {
  platform: string;
  isElectron: boolean;
  getPermissions: () => Promise<DesktopPermissionSnapshot>;
  setPermission: (key: string, state: 'granted' | 'denied') => Promise<DesktopPermissionSnapshot['appPermissions']>;
  requestMediaPermission: (kind: 'camera' | 'microphone') => Promise<{ granted: boolean; osMedia: any; appPermissions: any }>;
  openSystemPrivacy: (kind: 'camera' | 'microphone' | 'location' | 'notifications') => Promise<{ ok: boolean; uri?: string }>;
  getScreenSources: () => Promise<DesktopScreenSource[]>;
  selectScreenSource: (
    sourceOrOpts: string | { sourceId?: string | null; withSystemAudio?: boolean },
  ) => Promise<{ ok: boolean; sourceId: string | null; withSystemAudio?: boolean }>;
  getWifiInfo: () => Promise<{ connected: boolean; ssid: string; bssid: string }>;
  showNotification: (payload: {
    title: string;
    body?: string;
    targetTab?: NavTab;
    targetId?: string | null;
    targetType?: string | null;
    channelId?: string;
    meta?: Record<string, any>;
    urgent?: boolean;
    mention?: boolean;
  }) => Promise<{ ok: boolean; muted?: boolean }>;
  getMuteState?: () => Promise<{ mutedUntil: number }>;
  setBadgeCount?: (count: number) => Promise<{ ok: boolean; count: number }>;
  flashTaskbar?: (flag?: boolean) => Promise<{ ok: boolean }>;
  getLoginItem?: () => Promise<{ openAtLogin: boolean; supported: boolean }>;
  setLoginItem?: (enabled: boolean) => Promise<{ ok: boolean; openAtLogin: boolean; supported: boolean; error?: string }>;
  consumePendingDeepLink?: () => Promise<{
    target_tab?: NavTab;
    target_type?: string | null;
    target_id?: string | null;
    channel_id?: string;
    auth_code?: string | null;
    error?: string | null;
    server_url?: string | null;
    meta?: Record<string, any>;
    rawUrl?: string;
  } | null>;
  getServerConfig?: () => Promise<{
    mode: 'remote' | 'local';
    serverUrl: string;
    defaultServerUrl: string;
    allowedOrigin?: string;
    isPackaged?: boolean;
  }>;
  setServerConfig?: (payload: { mode: 'remote' | 'local'; serverUrl?: string }) => Promise<{
    ok: boolean;
    mode: 'remote' | 'local';
    serverUrl: string;
    defaultServerUrl: string;
  }>;
  retryConnection?: () => Promise<{ ok: boolean; serverUrl?: string }>;
  openExternalAuth?: (url?: string) => Promise<{ ok: boolean; error?: string }>;
  meshWriteShard?: (shardId: string, payloadBase64: string) => Promise<{ ok: boolean; sha256: string; sizeBytes: number }>;
  meshReadShard?: (shardId: string) => Promise<{ ok: boolean; payloadBase64?: string; sizeBytes?: number }>;
  meshStats?: () => Promise<{ shardCount: number; usedBytes: number; dirPath: string }>;
  checkForUpdates?: () => Promise<{
    currentVersion: string;
    isPackaged: boolean;
    feedConfigured: boolean;
    updateAvailable: boolean;
    latestVersion?: string;
    downloadUrl?: string | null;
    message: string;
  }>;
  onOpenNotification: (
    cb: (payload: {
      target_tab?: NavTab;
      target_id?: string | null;
      target_type?: string | null;
      channel_id?: string;
      meta?: Record<string, any>;
    }) => void,
  ) => () => void;
  onDeepLink?: (
    cb: (payload: {
      target_tab?: NavTab;
      target_type?: string | null;
      target_id?: string | null;
      channel_id?: string;
      auth_code?: string | null;
      error?: string | null;
      server_url?: string | null;
      meta?: Record<string, any>;
      rawUrl?: string;
    }) => void,
  ) => () => void;
  onMuteChanged?: (cb: (payload: { mutedUntil: number }) => void) => () => void;
}

export interface BillingSubscriptionItem {
  org_id: string;
  plan_code: string;
  billing_cycle: 'free' | 'monthly' | 'annual' | string;
  seats_limit: number;
  unit_price_usd: number;
  status: string;
  current_period_start?: string | null;
  current_period_end?: string | null;
  payment_method: string;
  card_brand?: string;
  card_last4?: string;
}

export interface BillingInvoiceItem {
  id: string;
  org_id: string;
  org_name?: string;
  org_code?: string;
  invoice_code: string;
  billing_cycle: 'monthly' | 'annual';
  seats: number;
  unit_price_usd: number;
  total_usd: number;
  total_vnd: number;
  payment_method: 'card' | 'vietqr' | string;
  status: 'pending' | 'paid' | 'failed';
  qr_payload?: string;
  qr_image_url?: string;
  transfer_content?: string;
  card_brand?: string;
  card_last4?: string;
  provider_ref?: string;
  paid_at?: string | null;
  created_at: string;
}

export interface BillingSummaryPayload {
  org: { id: string; name: string; org_code: string; plan: string; max_users: number };
  active_users: number;
  max_users: number;
  free_seat_limit: number;
  requires_upgrade: boolean;
  subscription: BillingSubscriptionItem;
  pricing: { monthly_usd: number; annual_usd: number; usd_vnd_rate: number };
  bank_info: { bank_bin: string; bank_name: string; account_no: string; account_name: string };
  invoices: BillingInvoiceItem[];
}

export interface BillingQuotePayload {
  seats: number;
  billing_cycle: 'monthly' | 'annual';
  months: number;
  unit_price_usd: number;
  total_usd: number;
  total_vnd: number;
  usd_vnd_rate: number;
  savings_usd: number;
}

export interface ChatAdItem {
  id: string;
  badge: string;
  title: string;
  subtitle: string;
  cta_label: string;
  cta_action: 'billing' | 'cloud' | 'url' | string;
  cta_url?: string;
  accent_tone?: 'navy' | 'blue' | 'slate' | string;
  active?: number | boolean;
  sort_order?: number;
}

export interface MessageEditHistoryItem {
  id: string;
  message_id: string;
  editor_id: string;
  editor_name?: string;
  previous_content: string;
  new_content: string;
  edited_at: string;
}

export interface ChannelDraftItem {
  channel_id: string;
  content: string;
  reply_to_id?: string | null;
  updated_at?: string | null;
}

declare global {
  interface Window {
    ekoflowDesktop?: EkoflowDesktopApi;
  }
}

export interface OrgSsoSettings {
  config: {
    issuer: string;
    client_id: string;
    has_secret: boolean;
    enabled: boolean;
    enforce: boolean;
    default_role: 'member' | 'guest';
    updated_at: string;
  } | null;
  domains: { domain: string; verified: boolean; verified_at: string | null; txt_name: string; txt_value: string }[];
  redirect_uri: string;
}

export interface OrgScimSettings {
  enabled: boolean;
  created_at: string | null;
  last_used_at: string | null;
  base_url: string;
}

export type WikiSpaceRole = 'view' | 'edit' | 'admin';

export interface WikiSpace {
  id: string;
  name: string;
  icon: string;
  description: string;
  visibility: 'org' | 'private';
  default_access: 'view' | 'edit';
  home_page_id: string | null;
  created_by: string;
  created_at: string;
  updated_at: string;
  page_count: number;
  my_role: WikiSpaceRole;
}

export interface WikiPageNode {
  id: string;
  title: string;
  emoji: string;
  parent_id: string | null;
  visibility: string;
  author_id: string;
  updated_at: string;
  my_access: 'owner' | 'edit' | 'comment' | 'view';
}

export interface WikiSpaceMember {
  subject_type: 'user' | 'department' | 'group';
  subject_id: string;
  role: WikiSpaceRole;
  label: string | null;
  created_at: string;
}
