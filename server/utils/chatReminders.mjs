// Chat reminders ("@bot nhắc ...", the remind skill, "remind me about this message")
// were saved but never went off. This sends each one once, when its time comes.
export function runDueChatReminders({ db, broadcast, createNotification, now = new Date() }) {
  const nowIso = now.toISOString();
  const due = db
    .prepare(
      `SELECT * FROM reminders
       WHERE done = 0 AND fired_at IS NULL AND remind_at <= ?
       ORDER BY remind_at ASC LIMIT 200`,
    )
    .all(nowIso);
  const markFired = db.prepare('UPDATE reminders SET fired_at = ? WHERE id = ? AND fired_at IS NULL');
  let fired = 0;
  for (const r of due) {
    // Claim it first so a second worker tick can't send it twice.
    if (markFired.run(nowIso, r.id).changes === 0) continue;
    const user = db.prepare('SELECT id, active FROM users WHERE id = ?').get(r.user_id);
    if (!user || !user.active) continue;
    let channelOk = false;
    if (r.channel_id) {
      channelOk = Boolean(
        db.prepare('SELECT 1 FROM channels WHERE id = ?').get(r.channel_id),
      );
    }
    try {
      createNotification(db, broadcast, {
        user_id: r.user_id,
        org_id: r.org_id || null,
        type: 'reminder',
        title: `Nhắc việc: ${String(r.text || '').slice(0, 120)}`,
        body: r.message_id ? 'Bạn hẹn xem lại một tin nhắn.' : '',
        target_tab: channelOk ? 'chat' : 'home',
        target_type: r.message_id ? 'message' : channelOk ? 'channel' : null,
        target_id: r.message_id || (channelOk ? r.channel_id : null),
        dedup_key: `chat-reminder:${r.id}`,
        meta: { reminder_id: r.id, channel_id: channelOk ? r.channel_id : null, message_id: r.message_id || null },
      });
      fired += 1;
    } catch {}
  }
  return { fired };
}
