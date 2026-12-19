import { v4 as uuid } from 'uuid';
import { getCloudStats } from './cloud.mjs';
import { formatJsonSafe } from './bot_helpers.mjs';
import { decryptSecret, secretAad } from './cryptoVault.mjs';
import { generateGeminiText } from './utils/gemini.mjs';
import { cloudFileAccessLevel } from './utils/cloudAcl.mjs';
import { filterVisibleTasks } from './utils/taskAccess.mjs';
import { canViewApproval } from './db.mjs';
import { getOrgGeminiKeyRow } from './utils/orgAiSettings.mjs';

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

async function tryGeminiReply(apiKey, prompt, contextText) {
  try {
    return await generateGeminiText({
      apiKey,
      prompt: `Bạn là @EkoBot, trợ lý nội bộ của EkoTech Agency trong ứng dụng EkoFlow. Trả lời ngắn gọn, thực chiến bằng tiếng Việt dựa trên dữ liệu thực tế sau:\n${contextText}\n\nYêu cầu của nhân sự: ${prompt}`,
    });
  } catch {
    return null;
  }
}

export async function handleBotReply(db, { channelId, user, content, broadcast }) {
  const prompt = cleanPrompt(content);
  const lower = prompt.toLowerCase();
  const botChRow = channelId ? db.prepare('SELECT org_id FROM channels WHERE id = ?').get(channelId) : null;
  const orgId = botChRow?.org_id || user?.active_org_id || 'org-ekotech';
  const scopedUser = user ? { ...user, active_org_id: orgId } : null;
  const isGuest = scopedUser?.role_key === 'guest';
  const isPersonal = orgId === 'personal';

  let title = 'EkoBot Trợ lý Nội bộ';
  let summary = '';
  let items = [];
  let actions = [
    { label: 'Tóm tắt kênh', cmd: '@bot tóm tắt kênh' },
    { label: 'Thống kê Cloud', cmd: '@bot thống kê cloud' },
    { label: 'Ai chưa chấm công?', cmd: '@bot ai chưa chấm công' },
    { label: 'Việc cần làm', cmd: '@bot việc cần làm' },
  ];

  // 1. Tạo task trực tiếp: "@bot tạo task <tiêu đề>"
  if (/^(tạo|thêm|giao)\s+task\s+(.+)/i.test(prompt)) {
    if (isPersonal || isGuest) {
      title = 'Không có quyền thực hiện lệnh này';
      summary = isPersonal ? 'Lệnh tạo công việc chỉ khả dụng trong kênh công ty.' : 'Tài khoản khách không thể tạo công việc qua @EkoBot.';
    } else {
      const m = prompt.match(/^(?:tạo|thêm|giao)\s+task\s+(.+)/i);
      const taskTitle = m?.[1]?.trim() || 'Công việc từ EkoBot';
      const taskId = `task-${uuid().slice(0, 8)}`;
      const now = new Date().toISOString();
      db.prepare(
        `INSERT INTO tasks (id,org_id,title,description,status,priority,assignee_id,created_by,due_date,tags_json,subtasks_json,source_channel_id,source_message_id,estimate_hours,position,created_at)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ).run(taskId, orgId, taskTitle, `Tạo nhanh qua @EkoBot bởi ${user.name}`, 'todo', 'high', user.id, user.id, new Date(Date.now() + 2 * 86400000).toISOString().slice(0, 10), JSON.stringify(['EkoBot']), '[]', channelId, null, 2, 0, now);
      const createdTask = db.prepare('SELECT * FROM tasks WHERE id = ?').get(taskId);
      broadcast('task:created', { ...createdTask, tags: ['EkoBot'], subtasks: [] }, null, {
        orgId,
      });

      title = 'Đã tạo Task mới từ lệnh Chat';
      summary = `Đã giao việc "${taskTitle}" cho ${user.name} (Ưu tiên: High).`;
      items = [`Mã Task: ${taskId}`, `Kênh nguồn: #${channelId}`, 'Đã đồng bộ lên bảng Kanban Tasks'];
    }
  }
  // 2. Đặt nhắc việc: "@bot nhắc <nội dung>"
  else if (/^nhắc(\s+việc)?\s+(.+)/i.test(prompt)) {
    const m = prompt.match(/^nhắc(?:\s+việc)?\s+(.+)/i);
    const remText = m?.[1]?.trim() || 'Kiểm tra công việc';
    const remId = `rem-${uuid().slice(0, 8)}`;
    const remindAt = new Date(Date.now() + 3600000).toISOString();
    db.prepare('INSERT INTO reminders (id,user_id,org_id,channel_id,text,remind_at,done,created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run(remId, user.id, orgId, channelId, remText, remindAt, 0, new Date().toISOString());

    title = 'Đã đặt Nhắc việc';
    summary = `EkoBot sẽ nhắc ${user.name}: "${remText}" sau 1 giờ.`;
    items = [`Nội dung: ${remText}`, `Thời gian nhắc: ${new Date(remindAt).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit' })}`];
  }
  // 3. Tóm tắt kênh
  else if (lower.includes('tóm tắt') || lower.includes('recap') || lower.includes('summary')) {
    const msgs = db.prepare('SELECT * FROM messages WHERE channel_id = ? AND recalled = 0 ORDER BY created_at DESC LIMIT 40').all(channelId);
    const participants = new Set(msgs.filter((m) => m.sender_id !== 'u-ekobot').map((m) => m.sender_id));
    const pinnedCount = msgs.filter((m) => m.is_pinned).length;
    const urgentCount = msgs.filter((m) => m.is_urgent).length;
    const fileCount = msgs.reduce((acc, m) => acc + formatJsonSafe(m.attachments_json, []).length + formatJsonSafe(m.cloud_files_json, []).length, 0);
    const recentTexts = msgs
      .filter((m) => m.msg_type === 'user' && m.content?.trim())
      .slice(0, 4)
      .reverse()
      .map((m) => {
        const u = db.prepare('SELECT name FROM users WHERE id = ?').get(m.sender_id);
        return `${u?.name || 'Thành viên'}: ${m.content.slice(0, 85)}`;
      });

    title = 'Tóm tắt thảo luận kênh';
    summary = `Phân tích ${msgs.length} tin nhắn gần nhất với ${participants.size} thành viên tham gia.`;
    items = [
      `Tin ghim: ${pinnedCount} · Tin khẩn cấp (Buzz): ${urgentCount} · Tệp chia sẻ: ${fileCount}`,
      ...recentTexts,
    ];
  }
  // 4. Thống kê Local Cloud / Tìm file
  else if (lower.includes('cloud') || lower.includes('tìm file') || lower.includes('file') || lower.includes('tệp') || lower.includes('lưu trữ')) {
    if (isPersonal || isGuest) {
      title = 'Không có quyền truy cập';
      summary = 'Lệnh EkoDrive chỉ khả dụng cho thành viên nội bộ trong kênh công ty.';
    } else {
      const stats = getCloudStats(db, orgId);
      const accessibleFiles = db
        .prepare("SELECT * FROM cloud_files WHERE trashed = 0 AND COALESCE(org_id, 'org-ekotech') = ? ORDER BY updated_at DESC")
        .all(orgId)
        .filter((f) => cloudFileAccessLevel(db, f, scopedUser, orgId) !== null);
      const searchMatch = prompt.match(/tìm\s+(?:file|tệp)\s+(.+)/i);
      if (searchMatch?.[1]) {
        const q = searchMatch[1].trim().toLowerCase();
        const matched = accessibleFiles.filter((f) => f.name.toLowerCase().includes(q));
        title = `Kết quả tìm tệp "${searchMatch[1].trim()}"`;
        summary = `Tìm thấy ${matched.length} tệp bạn có quyền xem trên EkoDrive.`;
        items = matched.slice(0, 6).map((f) => `${f.name} · v${f.current_version_num} · ${formatBytesBot(f.size_bytes)}`);
      } else {
        const latest = accessibleFiles.slice(0, 4);
        title = 'Thống kê lưu trữ EkoDrive';
        summary = `Đang lưu ${stats.file_count} tệp (${stats.version_count} phiên bản) trên không gian lưu trữ công ty.`;
        items = [
          `Dung lượng tổng: ${formatBytesBot(stats.logical_bytes)} | Thực tế sử dụng: ${formatBytesBot(stats.physical_bytes)}`,
          `Dung lượng tiết kiệm nhờ chống trùng lặp: ${formatBytesBot(stats.saved_bytes)} (${stats.dedup_ratio_pct}%)`,
          ...latest.map((f) => `Mới cập nhật: ${f.name} (v${f.current_version_num})`),
        ];
      }
    }
  }
  // 5. Chấm công / Điểm danh
  else if (lower.includes('chấm công') || lower.includes('check-in') || lower.includes('checkin') || lower.includes('ai chưa') || lower.includes('điểm danh')) {
    if (isPersonal || isGuest) {
      title = 'Không có quyền truy cập';
      summary = 'Lệnh chấm công chỉ khả dụng cho thành viên nội bộ trong kênh công ty.';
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

      title = 'Báo cáo Chấm công Hôm nay';
      summary = `${checkedUsers.length}/${internalUsers.length} nhân sự nội bộ đang trong ca làm việc.`;
      items = [
        `Đã check-in: ${checkedUsers.map((u) => u.name).join(', ') || 'Chưa có'}`,
        `Chưa check-in: ${missingUsers.map((u) => u.name).join(', ') || 'Đầy đủ 100%'}`,
      ];
    }
  }
  // 6. Việc cần làm / Task trễ hạn
  else if (lower.includes('task') || lower.includes('việc') || lower.includes('trễ') || lower.includes('tiến độ')) {
    if (isPersonal || isGuest) {
      title = 'Không có quyền truy cập';
      summary = 'Lệnh công việc chỉ khả dụng cho thành viên nội bộ trong kênh công ty.';
    } else {
      const rawOpen = db
        .prepare("SELECT * FROM tasks WHERE status != 'done' AND COALESCE(org_id, 'org-ekotech') = ? ORDER BY created_at DESC")
        .all(orgId);
      const openTasks = filterVisibleTasks(db, scopedUser, rawOpen);
      const urgent = openTasks.filter((t) => t.priority === 'urgent' || t.priority === 'high');
      title = `Tiến độ Công việc (${openTasks.length} việc đang mở)`;
      summary = `Có ${urgent.length} việc ưu tiên Cao/Khẩn cấp cần chú ý.`;
      items = openTasks.slice(0, 5).map((t) => {
        const u = db.prepare('SELECT name FROM users WHERE id = ?').get(t.assignee_id);
        return `[${t.status}] ${t.title} — ${u?.name || 'Chưa giao'} (Hạn: ${t.due_date || 'Chưa đặt'})`;
      });
    }
  }
  // 7. Phê duyệt
  else if (lower.includes('duyệt') || lower.includes('đề xuất')) {
    if (isPersonal || isGuest) {
      title = 'Không có quyền truy cập';
      summary = 'Lệnh phê duyệt chỉ khả dụng cho thành viên nội bộ trong kênh công ty.';
    } else {
      const pending = db
        .prepare("SELECT * FROM approvals WHERE status = 'pending' AND COALESCE(org_id, 'org-ekotech') = ?")
        .all(orgId)
        .filter((a) => canViewApproval(scopedUser, a));
      title = `Phiếu Phê duyệt đang chờ (${pending.length})`;
      summary = pending.length ? 'Các đề xuất bạn có quyền xem đang chờ xử lý:' : 'Hiện không có phiếu nào chờ duyệt.';
      items = pending.map((a) => `${a.title} (${a.type})`);
    }
  }
  // 8. Help / Fallback (Optional Gemini API)
  else {
    const geminiKeyRow = !isPersonal && !isGuest ? getOrgGeminiKeyRow(db, orgId) : null;
    const geminiCipher = geminiKeyRow?.value || '';
    let aiText = null;
    if (geminiCipher && prompt && !lower.includes('help') && !lower.includes('hướng dẫn')) {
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
        `Cloud: ${stats.file_count} tệp, tiết kiệm ${stats.dedup_ratio_pct}%. Tasks đang mở: ${taskCount}. Người hỏi: ${user.name} (${user.role}).`,
      );
    }

    if (aiText) {
      title = 'EkoBot (Gemini Connected)';
      summary = aiText;
    } else {
      title = 'Hướng dẫn lệnh @EkoBot';
      summary = 'Tôi có thể truy vấn trực tiếp dữ liệu thật của công ty (EkoDrive, Công việc, Chấm công, Phê duyệt) hoặc thực thi lệnh nhanh:';
      items = [
        '@bot tóm tắt kênh — Tổng hợp thảo luận & tệp gần nhất',
        '@bot thống kê cloud | tìm file <tên> — Kiểm tra tệp trên EkoDrive',
        '@bot ai chưa chấm công — Xem nhân sự đã/chưa check-in',
        '@bot tạo task <tên việc> — Tạo nhanh công việc lên Kanban',
        '@bot nhắc <nội dung> — Đặt nhắc việc sau 1 giờ',
      ];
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
