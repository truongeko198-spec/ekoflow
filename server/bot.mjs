import { v4 as uuid } from 'uuid';
import { getCloudStats } from './cloud.mjs';
import { formatJsonSafe } from './bot_helpers.mjs';
import { decryptSecret, secretAad } from './cryptoVault.mjs';
import { generateGeminiText } from './utils/gemini.mjs';
import { cloudFileAccessLevel } from './utils/cloudAcl.mjs';
import { filterVisibleTasks } from './utils/taskAccess.mjs';
import { canViewApproval } from './db.mjs';
import { getOrgGeminiKeyRow } from './utils/orgAiSettings.mjs';
import { getUserLocale, normalizeLocale, t as tServer } from './utils/i18n.mjs';

export function shouldTriggerBot(channel, content = '') {
  if (!channel) return false;
  if (channel.id === 'dm-ekobot') return true;
  return /(@bot|@ekobot|^\/bot)\b/i.test(content);
}

function formatBytesBot(bytes) {
  if (!bytes) return '0 B';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function cleanPrompt(text = '') {
  return text.replace(/(@bot|@ekobot|^\/bot)\b[:\s]*/gi, '').trim();
}

function formatBotTime(iso, locale = 'vi') {
  const intl = locale === 'zh' ? 'zh-CN' : locale === 'en' ? 'en-US' : 'vi-VN';
  return new Date(iso).toLocaleTimeString(intl, { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Ho_Chi_Minh' });
}

async function tryGeminiReply(apiKey, prompt, contextText, locale = 'vi') {
  try {
    return await generateGeminiText({
      apiKey,
      prompt: tServer(locale, 'bot.geminiSystemPrompt', { context: contextText, prompt }),
    });
  } catch {
    return null;
  }
}

export async function handleBotReply(db, { channelId, user, content, broadcast }) {
  const locale = user?.id ? getUserLocale(db, user.id) : normalizeLocale(user?.locale) || 'vi';
  const prompt = cleanPrompt(content);
  const lower = prompt.toLowerCase();
  const botChRow = channelId ? db.prepare('SELECT org_id FROM channels WHERE id = ?').get(channelId) : null;
  const orgId = botChRow?.org_id || user?.active_org_id || 'org-ekotech';
  const scopedUser = user ? { ...user, active_org_id: orgId } : null;
  const isGuest = scopedUser?.role_key === 'guest';
  const isPersonal = orgId === 'personal';

  let title = tServer(locale, 'bot.defaultTitle');
  let summary = '';
  let items = [];
  const actions = [
    { label: tServer(locale, 'bot.actions.summarize'), cmd: '@bot tóm tắt kênh' },
    { label: tServer(locale, 'bot.actions.cloudStats'), cmd: '@bot thống kê cloud' },
    { label: tServer(locale, 'bot.actions.attendanceCheck'), cmd: '@bot ai chưa chấm công' },
    { label: tServer(locale, 'bot.actions.openTasks'), cmd: '@bot việc cần làm' },
  ];
  const denyAccess = (scopeKey) => {
    title = tServer(locale, 'bot.denied.accessTitle');
    summary = tServer(locale, `bot.denied.${scopeKey}`);
  };

  // 1. Tạo task trực tiếp: "@bot tạo task <tiêu đề>" / "@bot create task <title>" / "@bot 创建任务 <标题>"
  if (/^(?:tạo|thêm|giao)\s+task\s+(.+)/i.test(prompt) || /^(?:create|add)\s+task\s+(.+)/i.test(prompt) || /^(?:创建|新建)任务\s+(.+)/i.test(prompt)) {
    if (isPersonal || isGuest) {
      title = tServer(locale, 'bot.denied.commandTitle');
      summary = tServer(locale, isPersonal ? 'bot.denied.taskPersonal' : 'bot.denied.taskGuest');
    } else {
      const m =
        prompt.match(/^(?:tạo|thêm|giao)\s+task\s+(.+)/i) ||
        prompt.match(/^(?:create|add)\s+task\s+(.+)/i) ||
        prompt.match(/^(?:创建|新建)任务\s+(.+)/i);
      const taskTitle = m?.[1]?.trim() || tServer(locale, 'bot.task.defaultTitle');
      const taskId = `task-${uuid().slice(0, 8)}`;
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO tasks (id,org_id,title,description,status,priority,assignee_id,created_by,due_date,tags_json,subtasks_json,source_channel_id,source_message_id,estimate_hours,position,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(taskId, orgId, taskTitle, tServer(locale, 'bot.task.descCreatedBy', { name: user.name }), 'todo', 'high', user.id, user.id, new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10), JSON.stringify(['EkoBot']), '[]', channelId, null, 2, 0, now);
      const createdTask = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
      broadcast('task:created', { ...createdTask, tags: ['EkoBot'], subtasks: [] }, null, {
        orgId,
      });

      title = tServer(locale, 'bot.task.replyTitle');
      summary = tServer(locale, 'bot.task.replySummary', { title: taskTitle, name: user.name });
      items = [
        tServer(locale, 'bot.task.itemId', { id: taskId }),
        tServer(locale, 'bot.task.itemChannel', { channelId }),
        tServer(locale, 'bot.task.itemSync'),
      ];
    }
  }
  // 2. Đặt nhắc việc: "@bot nhắc <nội dung>" / "@bot remind <text>" / "@bot 提醒 <内容>"
  else if (/^nhắc(?:\s+việc)?\s+(.+)/i.test(prompt) || /^remind(?:\s+me)?\s+(.+)/i.test(prompt) || /^提醒\s+(.+)/i.test(prompt)) {
    const m =
      prompt.match(/^nhắc(?:\s+việc)?\s+(.+)/i) ||
      prompt.match(/^remind(?:\s+me)?\s+(.+)/i) ||
      prompt.match(/^提醒\s+(.+)/i);
    const remText = m?.[1]?.trim() || tServer(locale, 'bot.reminder.defaultText');
    const remId = `rem-${uuid().slice(0, 8)}`;
    const remindAt = new Date(Date.now() + 3600000).toISOString();
    db.prepare('INSERT INTO reminders (id,user_id,org_id,channel_id,text,remind_at,done,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(remId, user.id, orgId, channelId, remText, remindAt, 0, new Date().toISOString());

    title = tServer(locale, 'bot.reminder.replyTitle');
    summary = tServer(locale, 'bot.reminder.replySummary', { name: user.name, text: remText });
    items = [
      tServer(locale, 'bot.reminder.itemText', { text: remText }),
      tServer(locale, 'bot.reminder.itemTime', { time: formatBotTime(remindAt, locale) }),
    ];
  }
  // 3. Tóm tắt kênh
  else if (lower.includes('tóm tắt') || lower.includes('recap') || lower.includes('summary') || lower.includes('总结') || lower.includes('汇总')) {
    const msgs = db.prepare('SELECT * FROM messages WHERE channel_id = ? AND recalled = 0 ORDER BY created_at DESC LIMIT 40').all(channelId);
    const participants = new Set(msgs.filter((m) => m.sender_id !== 'u-ekobot').map((m) => m.sender_id));
    const pinnedCount = msgs.filter((m) => m.is_pinned).length;
    const urgentCount = msgs.filter((m) => m.is_urgent).length;
    const fileCount = msgs.reduce((acc, m) => acc + formatJsonSafe(m.attachments_json, []).length + formatJsonSafe(m.cloud_files_json, []).length, 0);
    const memberFallback = tServer(locale, 'bot.summary.memberFallback');
    const recentTexts = msgs
      .filter((m) => m.msg_type === 'user' && m.content?.trim())
      .slice(0, 4)
      .reverse()
      .map((m) => {
        const u = db.prepare('SELECT name FROM users WHERE id = ?').get(m.sender_id);
        return `${u?.name || memberFallback}: ${m.content.slice(0, 85)}`;
      });

    title = tServer(locale, 'bot.summary.replyTitle');
    summary = tServer(locale, 'bot.summary.replySummary', { msgCount: msgs.length, participantCount: participants.size });
    items = [
      tServer(locale, 'bot.summary.itemStats', { pinned: pinnedCount, urgent: urgentCount, files: fileCount }),
      ...recentTexts,
    ];
  }
  // 4. Thống kê Local Cloud / Tìm file
  else if (
    lower.includes('cloud') ||
    lower.includes('drive') ||
    lower.includes('tìm file') ||
    lower.includes('find file') ||
    lower.includes('file') ||
    lower.includes('tệp') ||
    lower.includes('lưu trữ') ||
    lower.includes('云盘') ||
    lower.includes('找文件')
  ) {
    if (isPersonal || isGuest) {
      denyAccess('cloud');
    } else {
      const stats = getCloudStats(db, orgId);
      const accessibleFiles = db
        .prepare("SELECT * FROM cloud_files WHERE trashed = 0 AND COALESCE(org_id, 'org-ekotech') = ? ORDER BY updated_at DESC")
        .all(orgId)
        .filter((f) => cloudFileAccessLevel(db, f, scopedUser, orgId) !== null);
      const searchMatch = prompt.match(/(?:tìm\s+(?:file|tệp)|find\s+file|找文件)\s+(.+)/i);
      if (searchMatch?.[1]) {
        const q = searchMatch[1].trim().toLowerCase();
        const matched = accessibleFiles.filter((f) => f.name.toLowerCase().includes(q));
        title = tServer(locale, 'bot.cloud.searchTitle', { query: searchMatch[1].trim() });
        summary = tServer(locale, 'bot.cloud.searchSummary', { count: matched.length });
        items = matched.slice(0, 6).map((f) => `${f.name} · v${f.current_version_num} · ${formatBytesBot(f.size_bytes)}`);
      } else {
        const latest = accessibleFiles.slice(0, 4);
        title = tServer(locale, 'bot.cloud.statsTitle');
        summary = tServer(locale, 'bot.cloud.statsSummary', { files: stats.file_count, versions: stats.version_count });
        items = [
          tServer(locale, 'bot.cloud.itemTotal', {
            logical: formatBytesBot(stats.logical_bytes),
            physical: formatBytesBot(stats.physical_bytes),
          }),
          tServer(locale, 'bot.cloud.itemDedup', {
            saved: formatBytesBot(stats.saved_bytes),
            ratio: stats.dedup_ratio_pct,
          }),
          ...latest.map((f) => tServer(locale, 'bot.cloud.itemLatest', { name: f.name, version: f.current_version_num })),
        ];
      }
    }
  }
  // 5. Chấm công / Điểm danh
  else if (
    lower.includes('chấm công') ||
    lower.includes('check-in') ||
    lower.includes('checkin') ||
    lower.includes('attendance') ||
    lower.includes('ai chưa') ||
    lower.includes('điểm danh') ||
    lower.includes('考勤') ||
    lower.includes('打卡')
  ) {
    if (isPersonal || isGuest) {
      denyAccess('attendance');
    } else {
      const internalUsers = db
        .prepare(
          `SELECT u.* FROM users u
           JOIN organization_members om ON om.user_id = u.id
           WHERE om.org_id = ? AND u.active = 1 AND om.role_key != 'guest' AND u.id != 'u-ekobot'`,
        )
        .all(orgId);
      const activeShifts = db
        .prepare("SELECT * FROM checkins WHERE checked_out_at IS NULL AND COALESCE(org_id, 'org-ekotech') = ?")
        .all(orgId);
      const checkedIds = new Set(activeShifts.map((c) => c.user_id));
      const checkedUsers = internalUsers.filter((u) => checkedIds.has(u.id));
      const missingUsers = internalUsers.filter((u) => !checkedIds.has(u.id));

      title = tServer(locale, 'bot.attendance.replyTitle');
      summary = tServer(locale, 'bot.attendance.replySummary', {
        checked: checkedUsers.length,
        total: internalUsers.length,
      });
      items = [
        tServer(locale, 'bot.attendance.itemChecked', {
          names: checkedUsers.map((u) => u.name).join(', ') || tServer(locale, 'bot.attendance.noneChecked'),
        }),
        tServer(locale, 'bot.attendance.itemMissing', {
          names: missingUsers.map((u) => u.name).join(', ') || tServer(locale, 'bot.attendance.allPresent'),
        }),
      ];
    }
  }
  // 6. Việc cần làm / Task trễ hạn
  else if (lower.includes('task') || lower.includes('việc') || lower.includes('trễ') || lower.includes('tiến độ') || lower.includes('任务')) {
    if (isPersonal || isGuest) {
      denyAccess('tasks');
    } else {
      const rawOpen = db
        .prepare("SELECT * FROM tasks WHERE status != 'done' AND COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at DESC")
        .all(orgId);
      const openTasks = filterVisibleTasks(db, scopedUser, rawOpen);
      const urgent = openTasks.filter((t) => t.priority === 'urgent' || t.priority === 'high');
      title = tServer(locale, 'bot.tasks.replyTitle', { count: openTasks.length });
      summary = tServer(locale, 'bot.tasks.replySummary', { urgent: urgent.length });
      const unassigned = tServer(locale, 'bot.tasks.unassigned');
      const noDue = tServer(locale, 'bot.tasks.noDueDate');
      items = openTasks.slice(0, 5).map((t) => {
        const u = db.prepare('SELECT name FROM users WHERE id = ?').get(t.assignee_id);
        return tServer(locale, 'bot.tasks.itemDue', {
          status: t.status,
          title: t.title,
          assignee: u?.name || unassigned,
          due: t.due_date || noDue,
        });
      });
    }
  }
  // 7. Phê duyệt
  else if (lower.includes('duyệt') || lower.includes('đề xuất') || lower.includes('approval') || lower.includes('审批')) {
    if (isPersonal || isGuest) {
      denyAccess('approvals');
    } else {
      const pending = db
        .prepare("SELECT * FROM approvals WHERE status = 'pending' AND COALESCE(org_id, 'org-ekotech') = ?")
        .all(orgId)
        .filter((a) => canViewApproval(scopedUser, a));
      title = tServer(locale, 'bot.approvals.replyTitle', { count: pending.length });
      summary = pending.length ? tServer(locale, 'bot.approvals.hasPending') : tServer(locale, 'bot.approvals.nonePending');
      items = pending.map((a) => `${a.title} (${a.type})`);
    }
  }
  // 8. Help / Fallback (Optional Gemini API)
  else {
    const geminiKeyRow = !isPersonal && !isGuest ? getOrgGeminiKeyRow(db, orgId) : null;
    const geminiCipher = geminiKeyRow?.value || '';
    let aiText = null;
    if (geminiCipher && prompt && !lower.includes('help') && !lower.includes('hướng dẫn') && !lower.includes('帮助')) {
      const stats = getCloudStats(db, orgId);
      const taskCount = db.prepare("SELECT COUNT(*) as c FROM tasks WHERE status != 'done' AND COALESCE(org_id, 'org-ekotech') = ?").get(orgId)?.c || 0;
      const plainKey = decryptSecret(geminiCipher, {
        db,
        orgId,
        aad: secretAad('bot_settings', 'value', geminiKeyRow?.key || `${orgId}:gemini_api_key`),
      });
      aiText = await tryGeminiReply(
        plainKey,
        prompt,
        `Cloud: ${stats.file_count} files, dedup ${stats.dedup_ratio_pct}%. Open tasks: ${taskCount}. Requester: ${user.name} (${user.role}).`,
        locale,
      );
    }

    if (aiText) {
      title = tServer(locale, 'bot.help.geminiTitle');
      summary = aiText;
    } else {
      title = tServer(locale, 'bot.help.replyTitle');
      summary = tServer(locale, 'bot.help.replySummary');
      const helpItems = tServer(locale, 'bot.help.items');
      items = Array.isArray(helpItems) ? helpItems : [];
    }
  }

  const botMsgId = `msg-${uuid().slice(0, 8)}`;
  const now = new Date().toISOString();
  const payload = { title, summary, items, actions };
  const textContent = `${title}\n${summary}`;

  db.prepare(
    `INSERT INTO messages (id,channel_id,sender_id,content,msg_type,card_type,card_payload_json,attachments_json,cloud_files_json,mentions_json,reactions_json,is_pinned,is_urgent,recalled,created_at)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
  ).run(botMsgId, channelId, 'u-ekobot', textContent, 'bot', 'bot', JSON.stringify(payload), '[]', '[]', '[]', '{}', 0, 0, 0, now);

  const rawMsg = db.prepare('SELECT * FROM messages WHERE id = ?').get(botMsgId);
  const serialized = {
    ...rawMsg,
    is_pinned: false,
    is_urgent: false,
    recalled: false,
    card_payload: payload,
    attachments: [],
    cloud_files: [],
    mentions: [],
    reactions: {},
    forwarded_from: null,
    read_by: ['u-ekobot', user.id],
    thread_reply_count: 0,
    is_saved: false,
  };
  const msgOrgRow = rawMsg?.channel_id ? db.prepare('SELECT org_id FROM channels WHERE id = ?').get(rawMsg.channel_id) : null;
  broadcast('message:created', serialized, null, { orgId: msgOrgRow?.org_id || user?.active_org_id || 'org-ekotech' });
  return serialized;
}
