import { getUserOrgId, hasPermission } from '../auth.mjs';
import {
  buildFtsMatchQuery,
  canAccessChannel,
  parseJson,
  searchFtsIds,
  serializeBaseTable,
  serializeCalendarEvent,
  serializeDoc,
  serializeEmail,
  serializeMessage,
  serializeTask,
} from '../db.mjs';
import { docAccessLevel, sheetAccessLevel } from '../routes/knowledgePro.mjs';
import { cloudFileAccessLevel } from './cloudAcl.mjs';
import { canViewBase } from './baseAccess.mjs';
import { foldVi } from './mailEngine.mjs';
import { buildTaskAccessContext, canViewTaskWith } from './taskAccess.mjs';
import { GLOBAL_SCAN_CAP, fieldEncryptionOn, filterRowsByDecryptedText } from './encryptedMessageSearch.mjs';

function extractSnippet(text, query, maxLen = 110) {
  const clean = String(text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (!query) return clean.slice(0, maxLen);
  const idx = foldVi(clean).indexOf(foldVi(query));
  if (idx === -1) return clean.slice(0, maxLen);
  const start = Math.max(0, idx - 28);
  const slice = clean.slice(start, start + maxLen);
  return (start > 0 ? '...' : '') + slice + (start + maxLen < clean.length ? '...' : '');
}

function extractDocBlocksText(blocksJson) {
  const blocks = parseJson(blocksJson, []);
  if (!Array.isArray(blocks)) return '';
  return blocks
    .map((b) => {
      if (!b || typeof b !== 'object') return '';
      const parts = [b.content || ''];
      if (Array.isArray(b.rows)) {
        parts.push(b.rows.map((r) => (Array.isArray(r) ? r.join(' ') : '')).join(' '));
      }
      return parts.filter(Boolean).join(' ');
    })
    .filter(Boolean)
    .join(' ');
}

function buildFtsFoldExpr(rawQuery) {
  const cleaned = String(rawQuery || '')
    .replace(/[đĐ]/g, 'd')
    .replace(/["*^():{}\[\]\\/-]+/g, ' ')
    .trim();
  const tokens = cleaned.match(/[\p{L}\p{N}_]+/gu);
  if (!tokens || tokens.length === 0) return '';
  return tokens.slice(0, 8).map((t) => `"${t}"*`).join(' ');
}

function scoreMatch(title, body, rawQ, ftsHit, createdAtIso) {
  const fQ = foldVi(rawQ);
  const fTitle = foldVi(title);
  const fBody = foldVi(body);
  let score = ftsHit ? 35 : 0;
  if (fTitle === fQ) score += 100;
  else if (fTitle.startsWith(fQ)) score += 65;
  else if (fTitle.includes(fQ)) score += 45;
  if (fBody.includes(fQ)) score += 20;

  if (createdAtIso) {
    const ms = Date.parse(createdAtIso);
    if (Number.isFinite(ms)) {
      const ageDays = Math.max(0, (Date.now() - ms) / 86_400_000);
      score += Math.max(0, Math.round(20 - ageDays * 0.4));
    }
  }
  return score;
}

function searchGlobalExtraIds(db, entityType, orgId, rawQuery, limit = 20) {
  const expr = buildFtsFoldExpr(rawQuery);
  if (!expr) return [];
  try {
    return db
      .prepare(
        'SELECT id FROM fts_global_extra WHERE org_id = ? AND entity_type = ? AND fts_global_extra MATCH ? ORDER BY bm25(fts_global_extra) LIMIT ?',
      )
      .all(orgId, entityType, expr, limit)
      .map((r) => r.id);
  } catch {
    return [];
  }
}

export function runUnifiedGlobalSearch(db, { req, qRaw, type = 'all' }) {
  const q = String(qRaw || '').trim();
  if (!q) {
    return {
      q: '',
      results: [],
      legacy: {
        messages: [],
        tasks: [],
        docs: [],
        cloudFiles: [],
        emails: [],
        spreadsheets: [],
        baseTables: [],
        events: [],
        approvals: [],
        okrs: [],
        moments: [],
        lingo: [],
        contacts: [],
        baseRecords: [],
      },
    };
  }

  const qLower = q.toLowerCase();
  const qFold = foldVi(q);
  const likeQ = `%${qLower}%`;
  const orgId = getUserOrgId(req);
  const isGuest = req.user.role_key === 'guest';
  const want = (t) => type === 'all' || type === t;
  const results = [];

  const legacy = {
    messages: [],
    tasks: [],
    docs: [],
    cloudFiles: [],
    emails: [],
    spreadsheets: [],
    baseTables: [],
    events: [],
    approvals: [],
    okrs: [],
    moments: [],
    lingo: [],
    contacts: [],
    baseRecords: [],
  };

  // 1. Messages (channel ACL + org + Vietnamese FTS5)
  let messageScanCapped = false;
  if (want('message')) {
    const msgStmt = db.prepare(
      "SELECT m.*, c.name as _ch_name, c.visibility as _ch_visibility, c.type as _ch_type, COALESCE(c.org_id, 'org-ekotech') as _ch_org_id FROM messages m JOIN channels c ON c.id = m.channel_id WHERE m.id = ? AND m.recalled = 0 AND COALESCE(c.org_id, 'org-ekotech') = ?",
    );
    const ftsIds = [
      ...searchFtsIds('messages_fts', orgId, qFold, 30),
      ...searchFtsIds('messages_fts', orgId, q, 20),
    ];
    const likeRows = db
      .prepare(
        "SELECT m.*, c.name as _ch_name, c.visibility as _ch_visibility, c.type as _ch_type, COALESCE(c.org_id, 'org-ekotech') as _ch_org_id FROM messages m JOIN channels c ON c.id = m.channel_id WHERE m.recalled = 0 AND COALESCE(c.org_id, 'org-ekotech') = ? AND lower(m.content) LIKE ? ORDER BY m.created_at DESC LIMIT 35",
      )
      .all(orgId, likeQ);

    // Personal DMs with contacts live outside any company; search the user's own ones too.
    const personalIds = db
      .prepare("SELECT c.id FROM channels c JOIN channel_members cm ON cm.channel_id = c.id WHERE c.org_id = 'personal' AND cm.user_id = ?")
      .all(req.user.id)
      .map((r) => r.id);
    if (personalIds.length) {
      const marks = personalIds.map(() => '?').join(',');
      const matchExpr = buildFtsMatchQuery(qFold);
      if (matchExpr) {
        try {
          for (const r of db
            .prepare(
              `SELECT id FROM messages_fts WHERE org_id = 'personal' AND channel_id IN (${marks}) AND messages_fts MATCH ? ORDER BY bm25(messages_fts) LIMIT 20`,
            )
            .all(...personalIds, matchExpr)) {
            ftsIds.push(r.id);
          }
        } catch {
          // bad FTS syntax: the LIKE pass below still runs
        }
      }
      likeRows.push(
        ...db
          .prepare(
            `SELECT m.*, c.name as _ch_name, c.visibility as _ch_visibility, c.type as _ch_type, c.org_id as _ch_org_id FROM messages m JOIN channels c ON c.id = m.channel_id WHERE m.recalled = 0 AND m.channel_id IN (${marks}) AND lower(m.content) LIKE ? ORDER BY m.created_at DESC LIMIT 20`,
          )
          .all(...personalIds, likeQ),
      );
    }
    const personalMsgStmt = db.prepare(
      "SELECT m.*, c.name as _ch_name, c.visibility as _ch_visibility, c.type as _ch_type, c.org_id as _ch_org_id FROM messages m JOIN channels c ON c.id = m.channel_id WHERE m.id = ? AND m.recalled = 0 AND c.org_id = 'personal'",
    );
    const dmPeerName = db.prepare(
      'SELECT u.name FROM channel_members cm JOIN users u ON u.id = cm.user_id WHERE cm.channel_id = ? AND cm.user_id != ? LIMIT 1',
    );

    const seen = new Set();
    const ftsSet = new Set(ftsIds);
    const candidates = [];
    for (const id of ftsIds) {
      if (seen.has(id)) continue;
      const row = msgStmt.get(id, orgId) || personalMsgStmt.get(id);
      if (row) {
        seen.add(id);
        candidates.push(row);
      }
    }
    for (const r of likeRows) {
      if (!seen.has(r.id)) {
        seen.add(r.id);
        candidates.push(r);
      }
    }

    // Field encryption: the index and LIKE only see ciphertext, so their hits on encrypted rows
    // are noise. Decrypt the newest messages of the chats this user can open and match those.
    if (fieldEncryptionOn()) {
      for (let i = candidates.length - 1; i >= 0; i--) {
        if (String(candidates[i].content || '').startsWith('ekof1:')) {
          seen.delete(candidates[i].id);
          candidates.splice(i, 1);
        }
      }
      const openChannelIds = db
        .prepare(
          "SELECT id, name, visibility, type, COALESCE(org_id, 'org-ekotech') AS org_id FROM channels WHERE COALESCE(org_id, 'org-ekotech') = ? OR id IN (SELECT value FROM json_each(?))",
        )
        .all(orgId, JSON.stringify(personalIds))
        .filter((c) => canAccessChannel(c, req.user))
        .map((c) => c.id);
      const scanned = openChannelIds.length
        ? db
            .prepare(
              "SELECT m.*, c.name as _ch_name, c.visibility as _ch_visibility, c.type as _ch_type, COALESCE(c.org_id, 'org-ekotech') as _ch_org_id FROM messages m JOIN channels c ON c.id = m.channel_id WHERE m.recalled = 0 AND m.channel_id IN (SELECT value FROM json_each(?)) ORDER BY m.created_at DESC LIMIT ?",
            )
            .all(JSON.stringify(openChannelIds), GLOBAL_SCAN_CAP)
        : [];
      for (const r of filterRowsByDecryptedText(db, scanned, q, (row) => row._ch_org_id)) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        candidates.push(r);
      }
      messageScanCapped = scanned.length >= GLOBAL_SCAN_CAP;
    }

    let added = 0;
    for (const m of candidates) {
      const chAcl = { id: m.channel_id, name: m._ch_name, visibility: m._ch_visibility, type: m._ch_type, org_id: m._ch_org_id };
      if (!canAccessChannel(chAcl, req.user)) continue;
      const { _plain, ...row } = m;
      const serialized = serializeMessage(row);
      const plainText = _plain ?? serialized.content;
      legacy.messages.push(serialized);
      results.push({
        type: 'message',
        id: m.id,
        title: extractSnippet(plainText, q, 120),
        subtitle:
          m._ch_org_id === 'personal' ? `@${dmPeerName.get(m.channel_id, req.user.id)?.name || m._ch_name || 'tin nhắn riêng'}` : `#${m._ch_name || 'kênh'}`,
        channel_id: m.channel_id,
        topic_id: m.topic_id || null,
        target_tab: 'chat',
        target_id: `${m.channel_id}#${m.id}`,
        score: scoreMatch(plainText, '', q, ftsSet.has(m.id) || _plain !== undefined, m.created_at),
        created_at: m.created_at,
      });
      added++;
      if (added >= 18) break;
    }
  }

  // 2. Tasks
  if (want('task')) {
    const taskStmt = db.prepare("SELECT * FROM tasks WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?");
    const ftsIds = searchFtsIds('fts_tasks', orgId, q, 15);
    const ftsSet = new Set(ftsIds);
    const likeRows = db
      .prepare("SELECT * FROM tasks WHERE COALESCE(org_id, 'org-ekotech') = ? AND (lower(title) LIKE ? OR lower(COALESCE(description, '')) LIKE ?) ORDER BY created_at DESC LIMIT 12")
      .all(orgId, likeQ, likeQ);

    const seen = new Set();
    const merged = [];
    for (const id of ftsIds) {
      if (seen.has(id)) continue;
      const row = taskStmt.get(id, orgId);
      if (row) {
        seen.add(id);
        merged.push(row);
      }
    }
    for (const r of likeRows) {
      if (!seen.has(r.id)) {
        seen.add(r.id);
        merged.push(r);
      }
    }

    const taskCtx = buildTaskAccessContext(db, req.user, orgId);
    for (const t of merged.filter((row) => canViewTaskWith(taskCtx, row)).slice(0, 12)) {
      legacy.tasks.push(serializeTask(t));
      const descSnippet = t.description && foldVi(t.description).includes(qFold) ? extractSnippet(t.description, q, 70) : '';
      const dueLabel = t.due_date ? `Hạn ${String(t.due_date).slice(0, 10)}` : 'Công việc';
      results.push({
        type: 'task',
        id: t.id,
        title: t.title,
        subtitle: descSnippet ? `${dueLabel} · ${descSnippet}` : dueLabel,
        target_tab: 'tasks',
        target_id: t.id,
        score: scoreMatch(t.title, t.description, q, ftsSet.has(t.id), t.created_at),
        created_at: t.created_at || null,
      });
    }
  }

  // 3. Docs (strict docAccessLevel)
  if (want('doc')) {
    const docStmt = db.prepare("SELECT * FROM docs WHERE id = ? AND deleted_at IS NULL AND COALESCE(org_id, 'org-ekotech') = ?");
    const ftsIds = searchFtsIds('fts_docs', orgId, q, 25);
    const ftsSet = new Set(ftsIds);
    const likeRows = db
      .prepare("SELECT * FROM docs WHERE deleted_at IS NULL AND COALESCE(org_id, 'org-ekotech') = ? AND (lower(title) LIKE ? OR lower(COALESCE(blocks_json, '')) LIKE ?) ORDER BY updated_at DESC LIMIT 25")
      .all(orgId, likeQ, likeQ);

    const seen = new Set();
    const candidates = [];
    for (const id of ftsIds) {
      if (seen.has(id)) continue;
      const row = docStmt.get(id, orgId);
      if (row) {
        seen.add(id);
        candidates.push(row);
      }
    }
    for (const r of likeRows) {
      if (!seen.has(r.id)) {
        seen.add(r.id);
        candidates.push(r);
      }
    }

    let docAdded = 0;
    for (const d of candidates) {
      if (docAccessLevel(d, req.user, db) === null) continue;
      legacy.docs.push(serializeDoc(d));
      const bodyText = extractDocBlocksText(d.blocks_json);
      const bodyHit = foldVi(bodyText).includes(qFold);
      results.push({
        type: 'doc',
        id: d.id,
        title: `${d.emoji || '📄'} ${d.title}`,
        subtitle: bodyHit ? `Tài liệu · ${extractSnippet(bodyText, q, 75)}` : 'Tài liệu',
        target_tab: 'notes',
        target_id: d.id,
        score: scoreMatch(d.title, bodyText, q, ftsSet.has(d.id), d.updated_at),
        created_at: d.updated_at || null,
      });
      docAdded++;
      if (docAdded >= 12) break;
    }
  }

  // 4. Emails (owner_user_id + org + emails_fts)
  if (want('email') && !isGuest) {
    const emailStmt = db.prepare("SELECT * FROM emails WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ? AND (owner_user_id = ? OR owner_user_id = 'all')");
    const expr = buildFtsFoldExpr(q);
    let ftsIds = [];
    if (expr) {
      try {
        ftsIds = db
          .prepare("SELECT id FROM emails_fts WHERE org_id = ? AND (owner_user_id = ? OR owner_user_id = 'all') AND emails_fts MATCH ? ORDER BY bm25(emails_fts) LIMIT 12")
          .all(orgId, req.user.id, expr)
          .map((r) => r.id);
      } catch {}
    }
    const ftsSet = new Set(ftsIds);
    const likeRows = db
      .prepare("SELECT * FROM emails WHERE COALESCE(org_id, 'org-ekotech') = ? AND (owner_user_id = ? OR owner_user_id = 'all') AND (lower(subject) LIKE ? OR lower(COALESCE(body, '')) LIKE ? OR lower(from_name) LIKE ? OR lower(from_email) LIKE ?) ORDER BY created_at DESC LIMIT 12")
      .all(orgId, req.user.id, likeQ, likeQ, likeQ, likeQ);

    const seen = new Set();
    const merged = [];
    for (const id of ftsIds) {
      if (seen.has(id)) continue;
      const row = emailStmt.get(id, orgId, req.user.id);
      if (row) {
        seen.add(id);
        merged.push(row);
      }
    }
    for (const r of likeRows) {
      if (!seen.has(r.id)) {
        seen.add(r.id);
        merged.push(r);
      }
    }
    for (const e of merged.slice(0, 12)) {
      legacy.emails.push(serializeEmail(e));
      const bodySnippet = e.body && foldVi(e.body).includes(qFold) ? extractSnippet(e.body, q, 70) : '';
      const sender = e.from_name || e.from_email || 'Email';
      results.push({
        type: 'email',
        id: e.id,
        thread_id: e.thread_id,
        title: e.subject || '(Không có tiêu đề)',
        subtitle: bodySnippet ? `${sender} · ${bodySnippet}` : `${sender} (${e.folder})`,
        target_tab: 'mail',
        target_id: e.id,
        score: scoreMatch(e.subject, e.body, q, ftsSet.has(e.id), e.created_at),
        created_at: e.created_at,
      });
    }
  }

  // 5. Spreadsheets (sheetAccessLevel + org)
  if (want('sheet') && !isGuest) {
    const rows = db
      .prepare("SELECT * FROM spreadsheets WHERE deleted_at IS NULL AND COALESCE(org_id, 'org-ekotech') = ? AND (lower(title) LIKE ? OR lower(COALESCE(tabs_json, '')) LIKE ?) ORDER BY updated_at DESC LIMIT 15")
      .all(orgId, likeQ, likeQ);
    for (const s of rows) {
      if (sheetAccessLevel(s, req.user, db) === null) continue;
      let cellHitText = '';
      if (!foldVi(s.title).includes(qFold)) {
        const tabs = parseJson(s.tabs_json, []);
        outer: for (const tab of Array.isArray(tabs) ? tabs : []) {
          const cells = tab?.cells && typeof tab.cells === 'object' ? tab.cells : {};
          for (const [coord, cell] of Object.entries(cells)) {
            const raw = String(cell?.v ?? cell?.raw ?? (typeof cell === 'string' || typeof cell === 'number' ? cell : ''));
            if (foldVi(raw).includes(qFold)) {
              cellHitText = `${tab.name || 'Trang tính'}!${coord}: ${extractSnippet(raw, q, 55)}`;
              break outer;
            }
          }
        }
        if (!cellHitText) continue;
      }
      legacy.spreadsheets.push({ id: s.id, title: s.title, folder: s.folder, owner_id: s.owner_id, updated_at: s.updated_at });
      results.push({
        type: 'sheet',
        id: s.id,
        title: s.title,
        subtitle: cellHitText || s.folder || 'Bảng tính',
        target_tab: 'sheets',
        target_id: s.id,
        score: scoreMatch(s.title, cellHitText, q, false, s.updated_at),
        created_at: s.updated_at || null,
      });
    }
  }

  // 6. EkoBase (tables + individual records via FTS & LIKE)
  if (want('base')) {
    const tableStmt = db.prepare("SELECT * FROM base_tables WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?");
    // Only tables the viewer may open (sharing settings, guests only see tables shared with them).
    const baseViewCache = new Map();
    const canSeeBaseTable = (tableId) => {
      if (!baseViewCache.has(tableId)) {
        const row = db.prepare('SELECT * FROM base_tables WHERE id = ?').get(tableId);
        baseViewCache.set(tableId, Boolean(row && canViewBase(db, row, req.user)));
      }
      return baseViewCache.get(tableId);
    };
    const ftsTableIds = searchGlobalExtraIds(db, 'base_table', orgId, q, 10);
    const ftsRecIds = searchGlobalExtraIds(db, 'base_record', orgId, q, 15);
    const likeTables = db
      .prepare("SELECT * FROM base_tables WHERE COALESCE(org_id, 'org-ekotech') = ? AND (lower(name) LIKE ? OR lower(COALESCE(description, '')) LIKE ?) LIMIT 8")
      .all(orgId, likeQ, likeQ);

    const seenTables = new Set();
    for (const tid of ftsTableIds) {
      const bt = tableStmt.get(tid, orgId);
      if (bt && !seenTables.has(bt.id) && canSeeBaseTable(bt.id)) {
        seenTables.add(bt.id);
        legacy.baseTables.push(serializeBaseTable(bt));
        results.push({
          type: 'base',
          id: bt.id,
          table_id: bt.id,
          title: bt.name,
          subtitle: bt.description ? extractSnippet(bt.description, q, 75) : 'Bảng dữ liệu EkoBase',
          target_tab: 'base',
          target_id: bt.id,
          score: scoreMatch(bt.name, bt.description, q, true, bt.created_at),
          created_at: bt.created_at || null,
        });
      }
    }
    for (const bt of likeTables) {
      if (!seenTables.has(bt.id) && canSeeBaseTable(bt.id)) {
        seenTables.add(bt.id);
        legacy.baseTables.push(serializeBaseTable(bt));
        results.push({
          type: 'base',
          id: bt.id,
          table_id: bt.id,
          title: bt.name,
          subtitle: bt.description ? extractSnippet(bt.description, q, 75) : 'Bảng dữ liệu EkoBase',
          target_tab: 'base',
          target_id: bt.id,
          score: scoreMatch(bt.name, bt.description, q, false, bt.created_at),
          created_at: bt.created_at || null,
        });
      }
    }

    const recStmt = db.prepare(
      "SELECT r.*, bt.name as table_name, bt.org_id as table_org_id FROM base_records r JOIN base_tables bt ON bt.id = r.table_id WHERE r.id = ? AND r.deleted_at IS NULL AND COALESCE(bt.org_id, 'org-ekotech') = ?",
    );
    const likeRecs = db
      .prepare(
        "SELECT r.*, bt.name as table_name, bt.org_id as table_org_id FROM base_records r JOIN base_tables bt ON bt.id = r.table_id WHERE r.deleted_at IS NULL AND COALESCE(bt.org_id, 'org-ekotech') = ? AND lower(COALESCE(r.values_json, '')) LIKE ? ORDER BY r.updated_at DESC LIMIT 12",
      )
      .all(orgId, likeQ);

    const seenRecs = new Set();
    const recCandidates = [];
    for (const rid of ftsRecIds) {
      if (seenRecs.has(rid)) continue;
      const r = recStmt.get(rid, orgId);
      if (r && canSeeBaseTable(r.table_id)) {
        seenRecs.add(rid);
        recCandidates.push(r);
      }
    }
    for (const r of likeRecs) {
      if (!seenRecs.has(r.id) && canSeeBaseTable(r.table_id)) {
        seenRecs.add(r.id);
        recCandidates.push(r);
      }
    }

    for (const r of recCandidates.slice(0, 12)) {
      const vals = parseJson(r.values_json, {});
      const primaryVal = Object.values(vals)
        .map((v) => (Array.isArray(v) ? v.join(', ') : String(v ?? '')))
        .find((v) => foldVi(v).includes(qFold)) || Object.values(vals)[0] || r.id;
      const recObj = { id: r.id, table_id: r.table_id, table_name: r.table_name, values: vals, updated_at: r.updated_at };
      legacy.baseRecords.push(recObj);
      if (!seenTables.has(r.table_id)) {
        const btRow = tableStmt.get(r.table_id, orgId);
        if (btRow) {
          seenTables.add(btRow.id);
          legacy.baseTables.push(serializeBaseTable(btRow));
        }
      }
      results.push({
        type: 'base',
        id: r.id,
        table_id: r.table_id,
        record_id: r.id,
        title: String(primaryVal),
        subtitle: `Bản ghi trong ${r.table_name}`,
        target_tab: 'base',
        target_id: `${r.table_id}#${r.id}`,
        score: scoreMatch(String(primaryVal), r.table_name, q, ftsRecIds.includes(r.id), r.updated_at),
        created_at: r.updated_at || null,
      });
    }
  }

  // 7. Approvals (participant/approver/admin ACL + org + FTS)
  if (want('approval') && !isGuest) {
    const canSeeAllApprovals = hasPermission(db, req.user, '*') || hasPermission(db, req.user, 'approval:decide');
    const appStmt = db.prepare("SELECT * FROM approvals WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?");
    const ftsIds = searchGlobalExtraIds(db, 'approval', orgId, q, 15);
    const ftsSet = new Set(ftsIds);
    const likeRows = db
      .prepare("SELECT * FROM approvals WHERE COALESCE(org_id,'org-ekotech') = ? AND (lower(title) LIKE ? OR lower(COALESCE(reason, '')) LIKE ?) ORDER BY created_at DESC LIMIT 15")
      .all(orgId, likeQ, likeQ);

    const seen = new Set();
    const candidates = [];
    for (const id of ftsIds) {
      if (seen.has(id)) continue;
      const row = appStmt.get(id, orgId);
      if (row) {
        seen.add(id);
        candidates.push(row);
      }
    }
    for (const r of likeRows) {
      if (!seen.has(r.id)) {
        seen.add(r.id);
        candidates.push(r);
      }
    }

    for (const a of candidates) {
      if (!canSeeAllApprovals) {
        const ccIds = parseJson(a.cc_user_ids_json, []);
        const isStepApprover = Boolean(
          db.prepare('SELECT 1 FROM approval_steps WHERE approval_id = ? AND approver_id = ? LIMIT 1').get(a.id, req.user.id),
        );
        if (a.requester_id !== req.user.id && !ccIds.includes(req.user.id) && !isStepApprover) continue;
      }
      legacy.approvals.push(a);
      const statusLabel = a.status === 'pending' ? 'Chờ duyệt' : a.status === 'approved' ? 'Đã duyệt' : a.status === 'rejected' ? 'Từ chối' : 'Đã xử lý';
      const reasonSnippet = a.reason && foldVi(a.reason).includes(qFold) ? extractSnippet(a.reason, q, 65) : '';
      results.push({
        type: 'approval',
        id: a.id,
        title: a.title,
        subtitle: reasonSnippet ? `${statusLabel} · ${reasonSnippet}` : statusLabel,
        target_tab: 'approvals',
        target_id: a.id,
        score: scoreMatch(a.title, a.reason, q, ftsSet.has(a.id), a.created_at),
        created_at: a.created_at || null,
      });
      if (legacy.approvals.length >= 10) break;
    }
  }

  // 8. Drive Files (cloudFileAccessLevel + org + FTS)
  if (want('file')) {
    const fileStmt = db.prepare("SELECT * FROM cloud_files WHERE id = ? AND trashed = 0 AND COALESCE(org_id, 'org-ekotech') = ?");
    const ftsIds = searchGlobalExtraIds(db, 'file', orgId, q, 18);
    const ftsSet = new Set(ftsIds);
    const likeRows = db
      .prepare("SELECT * FROM cloud_files WHERE trashed = 0 AND COALESCE(org_id, 'org-ekotech') = ? AND lower(name) LIKE ? ORDER BY updated_at DESC LIMIT 18")
      .all(orgId, likeQ);

    const seen = new Set();
    const candidates = [];
    for (const id of ftsIds) {
      if (seen.has(id)) continue;
      const row = fileStmt.get(id, orgId);
      if (row) {
        seen.add(id);
        candidates.push(row);
      }
    }
    for (const r of likeRows) {
      if (!seen.has(r.id)) {
        seen.add(r.id);
        candidates.push(r);
      }
    }
    for (const f of candidates) {
      if (cloudFileAccessLevel(db, f, req.user, orgId) === null) continue;
      legacy.cloudFiles.push(f);
      results.push({
        type: 'file',
        id: f.id,
        title: f.name,
        subtitle: `EkoDrive · v${f.current_version_num || 1}`,
        target_tab: 'cloud',
        target_id: f.id,
        score: scoreMatch(f.name, '', q, ftsSet.has(f.id), f.updated_at || f.created_at),
        created_at: f.updated_at || f.created_at || null,
      });
      if (legacy.cloudFiles.length >= 12) break;
    }
  }

  // 9. Calendar Events (private/busy_only privacy ACL + org + FTS)
  if (want('event')) {
    const evStmt = db.prepare("SELECT * FROM calendar_events WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?");
    const ftsIds = searchGlobalExtraIds(db, 'event', orgId, q, 15);
    const ftsSet = new Set(ftsIds);
    const likeRows = db
      .prepare("SELECT * FROM calendar_events WHERE COALESCE(org_id, 'org-ekotech') = ? AND (lower(title) LIKE ? OR lower(COALESCE(description, '')) LIKE ? OR lower(COALESCE(room_or_link, '')) LIKE ?) ORDER BY start_at DESC LIMIT 15")
      .all(orgId, likeQ, likeQ, likeQ);

    const seen = new Set();
    const candidates = [];
    for (const id of ftsIds) {
      if (seen.has(id)) continue;
      const row = evStmt.get(id, orgId);
      if (row) {
        seen.add(id);
        candidates.push(row);
      }
    }
    for (const r of likeRows) {
      if (!seen.has(r.id)) {
        seen.add(r.id);
        candidates.push(r);
      }
    }
    for (const rawEv of candidates) {
      const ev = serializeCalendarEvent(rawEv);
      const isParticipant = ev.creator_id === req.user.id || (Array.isArray(ev.attendees) && ev.attendees.includes(req.user.id));
      if (isGuest && !isParticipant) continue;
      if ((ev.visibility === 'private' || ev.visibility === 'busy_only') && !isParticipant) continue;
      legacy.events.push(ev);
      results.push({
        type: 'event',
        id: ev.id,
        title: ev.title,
        subtitle: `${ev.event_date} ${ev.start_time}${ev.room_or_link ? ` · ${ev.room_or_link}` : ''}`,
        target_tab: 'calendar',
        target_id: ev.id,
        score: scoreMatch(ev.title, ev.description, q, ftsSet.has(ev.id), ev.start_at || ev.created_at),
        created_at: ev.start_at || ev.created_at || null,
      });
      if (legacy.events.length >= 10) break;
    }
  }

  // 10. OKRs
  if (want('okr') && !isGuest) {
    const okrStmt = db.prepare("SELECT * FROM okrs WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?");
    const ftsIds = searchGlobalExtraIds(db, 'okr', orgId, q, 10);
    const ftsSet = new Set(ftsIds);
    const likeRows = db
      .prepare("SELECT * FROM okrs WHERE COALESCE(org_id, 'org-ekotech') = ? AND (lower(objective) LIKE ? OR lower(owner_dept) LIKE ? OR lower(COALESCE(key_results_json, '')) LIKE ?) LIMIT 10")
      .all(orgId, likeQ, likeQ, likeQ);

    const seen = new Set();
    const candidates = [];
    for (const id of ftsIds) {
      if (seen.has(id)) continue;
      const row = okrStmt.get(id, orgId);
      if (row) {
        seen.add(id);
        candidates.push(row);
      }
    }
    for (const r of likeRows) {
      if (!seen.has(r.id)) {
        seen.add(r.id);
        candidates.push(r);
      }
    }
    for (const o of candidates.slice(0, 8)) {
      legacy.okrs.push(o);
      results.push({
        type: 'okr',
        id: o.id,
        title: o.objective,
        subtitle: `OKR · ${o.owner_dept} · ${o.quarter}`,
        target_tab: 'goals',
        target_id: o.id,
        score: scoreMatch(o.objective, o.key_results_json, q, ftsSet.has(o.id), o.updated_at),
        created_at: o.updated_at || null,
      });
    }
  }

  // 11. Moments
  if (want('moment') && !isGuest) {
    const momStmt = db.prepare("SELECT * FROM moments_posts WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?");
    const ftsIds = searchGlobalExtraIds(db, 'moment', orgId, q, 10);
    const ftsSet = new Set(ftsIds);
    const likeRows = db
      .prepare("SELECT * FROM moments_posts WHERE COALESCE(org_id, 'org-ekotech') = ? AND (lower(content) LIKE ? OR lower(category) LIKE ?) ORDER BY created_at DESC LIMIT 10")
      .all(orgId, likeQ, likeQ);

    const seen = new Set();
    const candidates = [];
    for (const id of ftsIds) {
      if (seen.has(id)) continue;
      const row = momStmt.get(id, orgId);
      if (row) {
        seen.add(id);
        candidates.push(row);
      }
    }
    for (const r of likeRows) {
      if (!seen.has(r.id)) {
        seen.add(r.id);
        candidates.push(r);
      }
    }
    for (const m of candidates.slice(0, 8)) {
      legacy.moments.push(m);
      results.push({
        type: 'moment',
        id: m.id,
        title: extractSnippet(m.content, q, 95),
        subtitle: `EkoMoments · ${m.category || 'culture'}`,
        target_tab: 'moments',
        target_id: m.id,
        score: scoreMatch(m.content, m.category, q, ftsSet.has(m.id), m.created_at),
        created_at: m.created_at || null,
      });
    }
  }

  // 12. Lingo
  if (want('lingo') && !isGuest) {
    const lingoStmt = db.prepare("SELECT * FROM lingo_terms WHERE id = ? AND COALESCE(org_id, 'org-ekotech') = ?");
    const ftsIds = searchGlobalExtraIds(db, 'lingo', orgId, q, 10);
    const ftsSet = new Set(ftsIds);
    const likeRows = db
      .prepare("SELECT * FROM lingo_terms WHERE COALESCE(org_id, 'org-ekotech') = ? AND (lower(term) LIKE ? OR lower(definition) LIKE ? OR lower(COALESCE(aliases_json, '')) LIKE ?) LIMIT 10")
      .all(orgId, likeQ, likeQ, likeQ);

    const seen = new Set();
    const candidates = [];
    for (const id of ftsIds) {
      if (seen.has(id)) continue;
      const row = lingoStmt.get(id, orgId);
      if (row) {
        seen.add(id);
        candidates.push(row);
      }
    }
    for (const r of likeRows) {
      if (!seen.has(r.id)) {
        seen.add(r.id);
        candidates.push(r);
      }
    }
    for (const l of candidates.slice(0, 8)) {
      legacy.lingo.push(l);
      results.push({
        type: 'lingo',
        id: l.id,
        title: l.term,
        subtitle: `EkoLingo (${l.category}) · ${extractSnippet(l.definition, q, 70)}`,
        target_tab: 'lingo',
        target_id: l.id,
        score: scoreMatch(l.term, l.definition, q, ftsSet.has(l.id), l.updated_at),
        created_at: l.updated_at || null,
      });
    }
  }

  // 13. Contacts / People (scoped to orgId)
  if (want('person')) {
    const users = db
      .prepare(
        "SELECT id, name, department, role, email FROM users WHERE active = 1 AND id != 'u-ekobot' AND (id IN (SELECT user_id FROM organization_members WHERE org_id = ?) OR COALESCE(active_org_id, 'org-ekotech') = ?) LIMIT 100",
      )
      .all(orgId, orgId)
      .filter(
        (u) =>
          foldVi(u.name).includes(qFold) ||
          foldVi(u.email).includes(qFold) ||
          foldVi(u.department).includes(qFold) ||
          foldVi(u.role).includes(qFold),
      )
      .slice(0, 10);
    for (const u of users) {
      legacy.contacts.push(u);
      results.push({
        type: 'person',
        id: u.id,
        title: u.name,
        subtitle: u.department ? `${u.department}${u.role ? ` · ${u.role}` : ''}` : u.email,
        target_tab: 'contacts',
        target_id: u.id,
        score: scoreMatch(u.name, `${u.department || ''} ${u.email}`, q, false, null),
        created_at: null,
      });
    }
  }

  results.sort((a, b) => {
    const diff = (b.score || 0) - (a.score || 0);
    if (diff !== 0) return diff;
    return String(b.created_at || '').localeCompare(String(a.created_at || ''));
  });

  // message_scan_capped: field encryption is on and only the newest messages were searched.
  return { q: qLower, results, legacy, ...(messageScanCapped ? { message_scan_capped: true } : {}) };
}
