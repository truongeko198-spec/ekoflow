import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

// R105: reacting to or pinning a message no longer rewrites the search index; editing,
// recalling or moving it still does. Old databases get the new triggers on start-up.

const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'ekoflow-r105-fts-'));
process.env.EKOFLOW_DATA_ROOT = TMP_ROOT;
process.env.EKOFLOW_DB_PATH = path.join(TMP_ROOT, 'data', 'ekoflow-v2.db');

const { db, ensureFts5Search } = await import('./db.mjs');

let passed = 0;
const TOTAL = 5;
function step(name, fn) {
  try {
    fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    console.error(`  ✗ ${name}`);
    throw err;
  }
}

const TABLES = ['messages_fts'];
const ftsRowids = (id) => TABLES.map((t) => db.prepare(`SELECT rowid FROM ${t} WHERE id = ?`).get(id)?.rowid ?? null);
const triggerSql = (name) => db.prepare("SELECT sql FROM sqlite_master WHERE type = 'trigger' AND name = ?").get(name)?.sql || '';
const findIds = (word) => db.prepare('SELECT id FROM messages_fts WHERE messages_fts MATCH ?').all(`"${word}"*`).map((r) => r.id);

try {
  const now = new Date().toISOString();
  const insCh = db.prepare("INSERT INTO channels (id, name, slug, created_at) VALUES (?, ?, ?, ?)");
  insCh.run('ch-r105-a', 'R105 A', 'r105-a', now);
  insCh.run('ch-r105-b', 'R105 B', 'r105-b', now);
  const channel = [{ id: 'ch-r105-a' }, { id: 'ch-r105-b' }];
  const sender = 'u-r105';
  const id = 'msg-r105';
  db.prepare(
    "INSERT INTO messages (id, channel_id, sender_id, content, attachments_json, reactions_json, created_at) VALUES (?, ?, ?, 'Quarzite ban dau', '[]', '{}', ?)",
  ).run(id, channel[0].id, sender, new Date().toISOString());

  step('1. The update trigger fires only for content, recalled and channel_id; the old duplicate index is gone', () => {
    assert.match(triggerSql('trg_messages_fts_au'), /AFTER UPDATE OF content, recalled, channel_id ON messages/i);
    const leftovers = db
      .prepare("SELECT name FROM sqlite_master WHERE name = 'fts_messages' OR name LIKE 'trg_fts_messages_%'")
      .all()
      .map((r) => r.name);
    assert.deepEqual(leftovers, []);
  });

  step('2. Reactions, pins and mentions leave the index rows untouched', () => {
    const before = ftsRowids(id);
    assert.ok(before.every((r) => r !== null), 'message is indexed');
    db.prepare(`UPDATE messages SET reactions_json = '{"👍":["u-x"]}' WHERE id = ?`).run(id);
    db.prepare('UPDATE messages SET is_pinned = 1 WHERE id = ?').run(id);
    db.prepare(`UPDATE messages SET mentions_json = '["u-x"]' WHERE id = ?`).run(id);
    assert.deepEqual(ftsRowids(id), before, 'no delete + re-insert');
  });

  step('3. Editing the text re-indexes it', () => {
    db.prepare("UPDATE messages SET content = 'Obsidiane sau khi sua' WHERE id = ?").run(id);
    assert.deepEqual(findIds('Obsidiane'), [id]);
    assert.deepEqual(findIds('Quarzite'), []);
  });

  step('4. Moving and recalling still update the index', () => {
    db.prepare('UPDATE messages SET channel_id = ? WHERE id = ?').run(channel[1].id, id);
    assert.equal(db.prepare('SELECT channel_id FROM messages_fts WHERE id = ?').get(id).channel_id, channel[1].id);
    db.prepare('UPDATE messages SET recalled = 1 WHERE id = ?').run(id);
    assert.deepEqual(ftsRowids(id), [null], 'recalled message leaves the index');
  });

  step('5. A database with the old catch-all trigger and duplicate index is upgraded on start-up', () => {
    db.exec(`
      CREATE VIRTUAL TABLE fts_messages USING fts5(id UNINDEXED, org_id UNINDEXED, content);
      CREATE TRIGGER trg_fts_messages_ai AFTER INSERT ON messages BEGIN
        INSERT INTO fts_messages (id, org_id, content) VALUES (NEW.id, 'org-ekotech', NEW.content);
      END;
      DROP TRIGGER trg_messages_fts_au;
      CREATE TRIGGER trg_messages_fts_au AFTER UPDATE ON messages BEGIN
        DELETE FROM messages_fts WHERE id = OLD.id;
      END;
    `);
    assert.doesNotMatch(triggerSql('trg_messages_fts_au'), /UPDATE OF/i);
    ensureFts5Search();
    assert.match(triggerSql('trg_messages_fts_au'), /AFTER UPDATE OF content, recalled, channel_id ON messages/i);
    assert.equal(db.prepare("SELECT COUNT(*) AS c FROM sqlite_master WHERE name IN ('fts_messages', 'trg_fts_messages_ai')").get().c, 0);
  });
} finally {
  try {
    db.close();
  } catch {}
  try {
    fs.rmSync(TMP_ROOT, { recursive: true, force: true });
  } catch {}
}

console.log(`R105 FTS update trigger: ${passed}/${TOTAL} passed`);
if (passed !== TOTAL) process.exit(1);
process.exit(0);
