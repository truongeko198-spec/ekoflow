/**
 * Per-company AI settings stored in bot_settings:
 *   `${orgId}:gemini_api_key`            encrypted Gemini key (org-ekotech may still use the legacy 'gemini_api_key')
 *   `${orgId}:translate_dictionary_mode` '1' when the admin allows the phrase dictionary as a labelled fallback
 */

function readSetting(db, key) {
  return db.prepare('SELECT key, value, updated_at FROM bot_settings WHERE key = ?').get(key) || null;
}

function writeSetting(db, key, value) {
  db.prepare(
    'INSERT INTO bot_settings (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at',
  ).run(key, value, new Date().toISOString());
}

export function getOrgGeminiKeyRow(db, orgId) {
  const oid = orgId || 'org-ekotech';
  const scoped = readSetting(db, `${oid}:gemini_api_key`);
  if (scoped?.value) return scoped;
  if (oid === 'org-ekotech') {
    const legacy = readSetting(db, 'gemini_api_key');
    if (legacy?.value) return legacy;
  }
  return null;
}

export function getOrgGeminiCipher(db, orgId) {
  return getOrgGeminiKeyRow(db, orgId)?.value || '';
}

export function setOrgGeminiCipher(db, orgId, cipher) {
  const oid = orgId || 'org-ekotech';
  if (!cipher) {
    db.prepare('DELETE FROM bot_settings WHERE key = ?').run(`${oid}:gemini_api_key`);
    if (oid === 'org-ekotech') db.prepare("DELETE FROM bot_settings WHERE key = 'gemini_api_key'").run();
    return;
  }
  writeSetting(db, `${oid}:gemini_api_key`, cipher);
}

export function getTranslateDictionaryMode(db, orgId) {
  return readSetting(db, `${orgId || 'org-ekotech'}:translate_dictionary_mode`)?.value === '1';
}

export function setTranslateDictionaryMode(db, orgId, enabled) {
  writeSetting(db, `${orgId || 'org-ekotech'}:translate_dictionary_mode`, enabled ? '1' : '0');
}

/** A Gemini key is one token of letters, digits, '-' or '_' (Google keys start with "AIza"). */
export function isPlausibleGeminiKey(value) {
  const s = String(value || '').trim();
  return s.length >= 16 && s.length <= 200 && /^[A-Za-z0-9_-]+$/.test(s);
}
