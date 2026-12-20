import { decryptField } from '../cryptoVault.mjs';

// Message search when EKOFLOW_FIELD_ENCRYPTION=1. The FTS index only holds ciphertext, and
// indexing plaintext would defeat field encryption, so matching runs in memory on decrypted
// rows, limited to the newest SCAN_CAP messages. EKOFLOW_ENC_SEARCH_SCAN_CAP overrides the caps.
const SCAN_CAP_OVERRIDE = Number(process.env.EKOFLOW_ENC_SEARCH_SCAN_CAP) || 0;
export const CHANNEL_SCAN_CAP = SCAN_CAP_OVERRIDE || 5000;
export const GLOBAL_SCAN_CAP = SCAN_CAP_OVERRIDE || 3000;

export function fieldEncryptionOn() {
  return process.env.EKOFLOW_FIELD_ENCRYPTION === '1';
}

// Same folding as the FTS tokenizer (unicode61 remove_diacritics 2) plus đ -> d.
export function foldForSearch(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

// Query words, cleaned the way buildFtsMatchQuery cleans them; at most 8.
export function queryTokens(raw) {
  return foldForSearch(raw)
    .replace(/["*^():{}\[\]\\/-]+/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .slice(0, 8);
}

// Every query word must start a word of the text, like the FTS prefix query "word"*.
export function textMatchesTokens(text, tokens) {
  if (!tokens.length) return false;
  const words = foldForSearch(text).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  return tokens.every((t) => words.some((w) => w.startsWith(t)));
}

export function plainMessageContent(db, row, orgId) {
  const content = row?.content;
  if (typeof content !== 'string' || !content.startsWith('ekof1:')) return content || '';
  try {
    return decryptField(content, { db, orgId: orgId || 'org-ekotech', aad: `msg:${row.id}` });
  } catch {
    return null; // wrong key or tampered: never matches
  }
}

/**
 * Filters rows (newest first) to those whose decrypted content matches the query.
 * orgIdOf(row) gives the org whose key encrypted the row.
 * Returns the matching rows with a `_plain` field holding the decrypted text.
 */
export function filterRowsByDecryptedText(db, rows, rawQuery, orgIdOf) {
  const tokens = queryTokens(rawQuery);
  if (!tokens.length) return [];
  const out = [];
  for (const row of rows) {
    const plain = plainMessageContent(db, row, orgIdOf(row));
    if (plain && textMatchesTokens(plain, tokens)) out.push({ ...row, _plain: plain });
  }
  return out;
}
