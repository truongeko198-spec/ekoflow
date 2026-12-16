import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..', '..');

export const FORBIDDEN_PATTERNS = [
  { term: 'Cloudflare R2', regex: /Cloudflare\s+R2/i },
  { term: 'GF(256)', regex: /GF\s*\(\s*256\s*\)/i },
  { term: 'SHA-256 / SHA256', regex: /SHA-?256/i },
  { term: 'OAuth Sandbox', regex: /OAuth\s+Sandbox/i },
  { term: 'Local Cloud / CAS Cloud', regex: /Local\s+(?:CAS\s+|Chunked\s+)?Cloud/i },
  { term: 'CAS', regex: /\bCAS\b/ },
  { term: 'Dedup', regex: /\bDedup\b/i },
  { term: 'chunk / Chunked', regex: /\b(?:chunks?|Chunked)\b/i },
  { term: 'Tauri', regex: /\bTauri\b/i },
  { term: 'Capacitor', regex: /\bCapacitor\b/i },
  { term: 'WebSocket', regex: /\bWebSocket\b/i },
  { term: 'Session Token', regex: /Session\s+Token/i },
  { term: 'RBAC', regex: /\bRBAC\b/ },
  { term: 'Admin Console', regex: /Admin\s+Console/i },
  { term: 'SQLite', regex: /\bSQLite\b/i },
  { term: 'Content-Addressed', regex: /Content-Addressed/i },
  { term: 'Encrypted Hybrid Mesh Storage', regex: /Encrypted\s+Hybrid\s+Mesh\s+Storage/i },
];

const IGNORED_JSX_ATTRS = new Set([
  'data-testid',
  'className',
  'class',
  'key',
  'id',
  'href',
  'src',
  'rel',
  'target',
  'type',
  'name',
  'value',
  'defaultValue',
  'accept',
  'htmlFor',
  'role',
  'method',
  'encType',
  'autoComplete',
  'inputMode',
]);

const TECHNICAL_HEADER_KEYS = new Set([
  'X-Chunk-Hash',
  'Content-Type',
  'Authorization',
  'X-Request-Id',
  'X-EkoFlow-Signature',
]);

const REGEX_PREV_KEYWORDS = new Set([
  'return',
  'throw',
  'case',
  'in',
  'instanceof',
  'typeof',
  'void',
  'delete',
  'await',
  'yield',
  'else',
]);

const JSX_PREV_KEYWORDS = new Set([
  'return',
  'yield',
  'await',
  'else',
  'case',
]);

function isIdentStart(ch) {
  return /[A-Za-z_$]/.test(ch);
}

function isIdentPart(ch) {
  return /[A-Za-z0-9_$]/.test(ch);
}

function isNonUiString(value, context = {}) {
  const trimmed = value.trim();
  if (!trimmed) return true;
  if (TECHNICAL_HEADER_KEYS.has(trimmed)) return true;
  if (/^(?:\/api\/|\/uploads\/|https?:\/\/|wss?:\/\/|ekoflow:\/\/)/i.test(trimmed)) return true;
  if (context.inDigestCall) return true;
  if (context.inWebSocketCall) return true;
  if (context.inDbPrepare) return true;
  if (context.inComparison) return true;
  if (context.inImport) return true;
  if (context.inTypeDecl) return true;
  if (context.attrName && IGNORED_JSX_ATTRS.has(context.attrName)) return true;
  return false;
}

/**
 * Tokenize TSX/TS/JS/MJS preserving exact 1-based line numbers and extracting
 * only user-facing JSX text and non-technical string/template literals.
 * For MeshR2Panel.tsx, tracks `adminMode` conditional branches and admin-only helper functions.
 */
function extractUiSegments(source, { isTsx = true, trackAdminMode = false, isBotFile = false } = {}) {
  const len = source.length;
  let i = 0;
  let line = 1;

  // Token stream with positions and adminMode / function scope tagging
  const segments = [];
  const fnRanges = []; // { name, startLine, endLine, bodyStartIdx, bodyEndIdx }
  const callSites = []; // { name, adminOnly }

  // Helper to read line number cleanly
  const advance = (count = 1) => {
    for (let k = 0; k < count && i < len; k += 1) {
      if (source[i] === '\n') line += 1;
      i += 1;
    }
  };

  // Recursive descent style scanner that handles JS/TS + JSX nesting cleanly
  let lastSigKind = 'punct'; // 'punct' | 'ident' | 'keyword' | 'close'
  let lastSigValue = ';';

  // Stack of frames:
  // - { type: 'block', adminOnly, ternaryState: null | 'true' | 'false', parenDepth, ... }
  // Better: maintain explicit expression context stack for adminMode & function tracking
  const adminStack = []; // boolean values pushed for ternary/&& scopes
  const isAdminOnly = () => adminStack.some(Boolean);

  function peekNextNonWs(pos) {
    let p = pos;
    while (p < len && /\s/.test(source[p])) p += 1;
    return p < len ? source[p] : '';
  }

  function looksLikeTernaryAdminMode(tokens) {
    // Check if recent tokens before '?' represent `adminMode` (or `!adminMode` handled separately)
    if (tokens.length === 0) return null;
    const last = tokens[tokens.length - 1];
    const prev = tokens.length >= 2 ? tokens[tokens.length - 2] : null;
    if (last === 'adminMode' && prev !== '!') return 'adminMode';
    if (last === 'adminMode' && prev === '!') return '!adminMode';
    return null;
  }

  function scanJs({ stopOnCloseBrace = false, stopOnTagClose = false, initialAdminOnly = false, insideFnName = null } = {}) {
    if (initialAdminOnly) adminStack.push(true);

    let braceDepth = 0;
    let parenDepth = 0;
    let bracketDepth = 0;
    const recentTokens = [];
    const ternaryStack = []; // { braceDepth, parenDepth, bracketDepth, mode: 'adminTrue' | 'adminFalse' | 'other' }
    let currentAttrName = null;
    let inImport = false;
    let inTypeDecl = false;
    let pendingFnName = null;
    const fnScopeStack = []; // { name, startLine, segStart, braceDepth }

    const pushTok = (tok) => {
      recentTokens.push(tok);
      if (recentTokens.length > 10) recentTokens.shift();
    };

    const currentFnName = () => (fnScopeStack.length > 0 ? fnScopeStack[fnScopeStack.length - 1].name : insideFnName);

    const currentContext = () => {
      const n = recentTokens.length;
      const prev1 = n >= 1 ? recentTokens[n - 1] : '';
      const prev2 = n >= 2 ? recentTokens[n - 2] : '';
      const prev3 = n >= 3 ? recentTokens[n - 3] : '';
      const last4 = recentTokens.slice(-4).join('');
      return {
        inImport,
        inTypeDecl,
        inComparison: ['===', '!==', '==', '!=', 'case'].includes(prev1),
        inDigestCall: last4.includes('digest(') || (prev1 === '(' && prev2 === 'digest'),
        inWebSocketCall: prev1 === '(' && prev2 === 'WebSocket' && prev3 === 'new',
        inDbPrepare: isBotFile && last4.includes('prepare('),
        attrName: currentAttrName,
      };
    };

    try {
      while (i < len) {
        const ch = source[i];

        // Stop conditions for nested JS calls
        if (stopOnCloseBrace && ch === '}' && braceDepth === 0 && parenDepth === 0 && bracketDepth === 0) {
          return;
        }
        if (stopOnTagClose && (ch === '>' || (ch === '/' && source[i + 1] === '>')) && braceDepth === 0 && parenDepth === 0 && bracketDepth === 0) {
          return;
        }

        // Whitespace
        if (/\s/.test(ch)) {
          if (ch === '\n' && inImport && braceDepth === 0 && parenDepth === 0) {
            // import might span lines only if '{' was opened
            inImport = false;
          }
          advance(1);
          continue;
        }

        // Line comment
        if (ch === '/' && source[i + 1] === '/') {
          while (i < len && source[i] !== '\n') advance(1);
          continue;
        }

        // Block comment
        if (ch === '/' && source[i + 1] === '*') {
          advance(2);
          while (i < len && !(source[i] === '*' && source[i + 1] === '/')) advance(1);
          if (i < len) advance(2);
          continue;
        }

        // JSX Opening Tag detection
        if (isTsx && ch === '<') {
          const next = source[i + 1] || '';
          const canBeJsx =
            (next === '>' || isIdentStart(next)) &&
            (lastSigKind === 'punct' ||
              (lastSigKind === 'keyword' && JSX_PREV_KEYWORDS.has(lastSigValue)));
          // Also guard against TypeScript generic arrows like `<T,>(...)` or `Array<Foo>`
          // Note: `Array<Foo>` has lastSigKind === 'ident', so `canBeJsx` is already false!
          if (canBeJsx) {
            scanJsxElement();
            lastSigKind = 'close';
            lastSigValue = '>';
            pushTok('>');
            continue;
          }
        }

        // Regex literal vs division
        if (ch === '/') {
          const canBeRegex =
            lastSigKind === 'punct' ||
            (lastSigKind === 'keyword' && REGEX_PREV_KEYWORDS.has(lastSigValue));
          if (canBeRegex && source[i + 1] !== '/' && source[i + 1] !== '*') {
            advance(1);
            let inCharClass = false;
            while (i < len) {
              const rc = source[i];
              if (rc === '\\') {
                advance(2);
                continue;
              }
              if (rc === '[') {
                inCharClass = true;
                advance(1);
                continue;
              }
              if (rc === ']' && inCharClass) {
                inCharClass = false;
                advance(1);
                continue;
              }
              if (rc === '/' && !inCharClass) {
                advance(1);
                while (i < len && /[a-z]/i.test(source[i])) advance(1);
                break;
              }
              if (rc === '\n') break;
              advance(1);
            }
            lastSigKind = 'close';
            lastSigValue = '/';
            pushTok('/regex/');
            continue;
          }
        }

        // String literal '...' or "..."
        if (ch === "'" || ch === '"') {
          const quote = ch;
          const startLine = line;
          advance(1);
          let val = '';
          while (i < len && source[i] !== quote) {
            if (source[i] === '\\') {
              val += source[i] + (source[i + 1] || '');
              advance(2);
              continue;
            }
            if (source[i] === '\n') break;
            val += source[i];
            advance(1);
          }
          if (i < len && source[i] === quote) advance(1);

          const ctx = currentContext();
          if (!isNonUiString(val, ctx)) {
            segments.push({
              line: startLine,
              text: val,
              adminOnly: isAdminOnly(),
              fnName: currentFnName(),
              kind: 'string',
            });
          }
          lastSigKind = 'close';
          lastSigValue = quote;
          pushTok('STR');
          continue;
        }

        // Template literal `...`
        if (ch === '`') {
          const ctx = currentContext();
          advance(1);
          let chunk = '';
          let chunkStartLine = line;
          let isFirstChunk = true;
          let tplNonUi = false;
          while (i < len && source[i] !== '`') {
            if (source[i] === '\\') {
              chunk += source[i] + (source[i + 1] || '');
              advance(2);
              continue;
            }
            if (source[i] === '$' && source[i + 1] === '{') {
              if (isFirstChunk) {
                tplNonUi = isNonUiString(chunk, ctx);
                isFirstChunk = false;
              }
              if (chunk.trim() && !tplNonUi && !isNonUiString(chunk, ctx)) {
                segments.push({
                  line: chunkStartLine,
                  text: chunk,
                  adminOnly: isAdminOnly(),
                  fnName: currentFnName(),
                  kind: 'template',
                });
              }
              chunk = '';
              advance(2); // skip ${
              lastSigKind = 'punct';
              lastSigValue = '{';
              scanJs({ stopOnCloseBrace: true, insideFnName: currentFnName() });
              if (source[i] === '}') advance(1);
              chunkStartLine = line;
              continue;
            }
            chunk += source[i];
            advance(1);
          }
          if (isFirstChunk) {
            tplNonUi = isNonUiString(chunk, ctx);
          }
          if (chunk.trim() && !tplNonUi && !isNonUiString(chunk, ctx)) {
            segments.push({
              line: chunkStartLine,
              text: chunk,
              adminOnly: isAdminOnly(),
              fnName: currentFnName(),
              kind: 'template',
            });
          }
          if (i < len && source[i] === '`') advance(1);
          lastSigKind = 'close';
          lastSigValue = '`';
          pushTok('TPL');
          continue;
        }

        // Identifiers & keywords
        if (isIdentStart(ch)) {
          let ident = '';
          while (i < len && isIdentPart(source[i])) {
            ident += source[i];
            advance(1);
          }

          if (ident === 'import' && braceDepth === 0 && parenDepth === 0) {
            inImport = true;
          } else if ((ident === 'interface' || ident === 'type') && braceDepth === 0 && parenDepth === 0 && lastSigValue === ';') {
            inTypeDecl = true;
          }

          if (trackAdminMode && recentTokens[recentTokens.length - 1] === 'function') {
            pendingFnName = { name: ident, parenDepth };
          }

          // Detect call sites / handler references in MeshR2Panel.tsx
          if (trackAdminMode && ident.startsWith('handle')) {
            const prevTok = recentTokens[recentTokens.length - 1];
            if (prevTok !== 'function') {
              callSites.push({ name: ident, adminOnly: isAdminOnly() });
            }
          }

          pushTok(ident);
          if (REGEX_PREV_KEYWORDS.has(ident) || JSX_PREV_KEYWORDS.has(ident)) {
            lastSigKind = 'keyword';
          } else {
            lastSigKind = 'ident';
          }
          lastSigValue = ident;
          continue;
        }

        // Multi-char operators
        const two = source.slice(i, i + 2);
        const three = source.slice(i, i + 3);
        if (three === '===' || three === '!==') {
          pushTok(three);
          advance(3);
          lastSigKind = 'punct';
          lastSigValue = three;
          continue;
        }
        if (two === '&&' || two === '||' || two === '==' || two === '!=' || two === '=>') {
          if (trackAdminMode && two === '&&') {
            const prevTok = recentTokens[recentTokens.length - 1];
            const prev2 = recentTokens[recentTokens.length - 2];
            if (prevTok === 'adminMode' && prev2 !== '!') {
              // `{adminMode && (...)}` -> push adminOnly scope until closing brace/paren of enclosing block
              adminStack.push(true);
              ternaryStack.push({
                braceDepth,
                parenDepth,
                bracketDepth,
                mode: 'andAdmin',
              });
            }
          }
          pushTok(two);
          advance(2);
          lastSigKind = 'punct';
          lastSigValue = two;
          continue;
        }

        // Single-char punctuation
        if (ch === '?') {
          if (trackAdminMode) {
            const mode = looksLikeTernaryAdminMode(recentTokens);
            if (mode === 'adminMode') {
              adminStack.push(true);
              ternaryStack.push({ braceDepth, parenDepth, bracketDepth, mode: 'adminTrue' });
            } else if (mode === '!adminMode') {
              adminStack.push(false);
              ternaryStack.push({ braceDepth, parenDepth, bracketDepth, mode: 'notAdminTrue' });
            } else {
              ternaryStack.push({ braceDepth, parenDepth, bracketDepth, mode: 'other' });
            }
          }
          pushTok('?');
          advance(1);
          lastSigKind = 'punct';
          lastSigValue = '?';
          continue;
        }

        if (ch === ':') {
          if (trackAdminMode && ternaryStack.length > 0) {
            const top = ternaryStack[ternaryStack.length - 1];
            if (top.braceDepth === braceDepth && top.parenDepth === parenDepth && top.bracketDepth === bracketDepth) {
              if (top.mode === 'adminTrue') {
                adminStack.pop();
                adminStack.push(false);
                top.mode = 'adminFalse';
              } else if (top.mode === 'notAdminTrue') {
                adminStack.pop();
                adminStack.push(true);
                top.mode = 'notAdminFalse';
              } else if (top.mode === 'other') {
                ternaryStack.pop();
              }
            }
          }
          pushTok(':');
          advance(1);
          lastSigKind = 'punct';
          lastSigValue = ':';
          continue;
        }

        if (ch === '{') {
          braceDepth += 1;
          if (trackAdminMode && pendingFnName && parenDepth === pendingFnName.parenDepth) {
            fnScopeStack.push({
              name: pendingFnName.name,
              startLine: line,
              segStart: segments.length,
              braceDepth,
            });
            pendingFnName = null;
          }
          pushTok('{');
          advance(1);
          lastSigKind = 'punct';
          lastSigValue = '{';
          continue;
        }

        if (ch === '}') {
          while (ternaryStack.length > 0 && ternaryStack[ternaryStack.length - 1].braceDepth >= braceDepth) {
            const popped = ternaryStack.pop();
            if (popped.mode !== 'other') adminStack.pop();
          }
          while (fnScopeStack.length > 0 && fnScopeStack[fnScopeStack.length - 1].braceDepth >= braceDepth) {
            const poppedFn = fnScopeStack.pop();
            fnRanges.push({
              name: poppedFn.name,
              startLine: poppedFn.startLine,
              endLine: line,
              segStart: poppedFn.segStart,
              segEnd: segments.length,
            });
          }
          if (braceDepth > 0) braceDepth -= 1;
          pushTok('}');
          advance(1);
          if (braceDepth === 0) {
            inImport = false;
            inTypeDecl = false;
          }
          lastSigKind = 'close';
          lastSigValue = '}';
          continue;
        }

        if (ch === '(') {
          parenDepth += 1;
          pushTok('(');
          advance(1);
          lastSigKind = 'punct';
          lastSigValue = '(';
          continue;
        }

        if (ch === ')') {
          while (
            ternaryStack.length > 0 &&
            ternaryStack[ternaryStack.length - 1].braceDepth === braceDepth &&
            ternaryStack[ternaryStack.length - 1].parenDepth >= parenDepth
          ) {
            const popped = ternaryStack.pop();
            if (popped.mode !== 'other') adminStack.pop();
          }
          if (parenDepth > 0) parenDepth -= 1;
          pushTok(')');
          advance(1);
          lastSigKind = 'close';
          lastSigValue = ')';
          continue;
        }

        if (ch === '[') {
          bracketDepth += 1;
          pushTok('[');
          advance(1);
          lastSigKind = 'punct';
          lastSigValue = '[';
          continue;
        }

        if (ch === ']') {
          if (bracketDepth > 0) bracketDepth -= 1;
          pushTok(']');
          advance(1);
          lastSigKind = 'close';
          lastSigValue = ']';
          continue;
        }

        if (ch === ';' || ch === ',') {
          while (
            ternaryStack.length > 0 &&
            ternaryStack[ternaryStack.length - 1].braceDepth === braceDepth &&
            ternaryStack[ternaryStack.length - 1].parenDepth === parenDepth &&
            ternaryStack[ternaryStack.length - 1].bracketDepth === bracketDepth
          ) {
            const popped = ternaryStack.pop();
            if (popped.mode !== 'other') adminStack.pop();
          }
          if (ch === ';' && braceDepth === 0 && parenDepth === 0) {
            inImport = false;
            inTypeDecl = false;
          }
          pushTok(ch);
          advance(1);
          lastSigKind = 'punct';
          lastSigValue = ch;
          continue;
        }

        // Track JSX attribute name when parsing tag attributes
        if (stopOnTagClose && ch === '=' && recentTokens.length > 0) {
          currentAttrName = recentTokens[recentTokens.length - 1];
        }

        pushTok(ch);
        advance(1);
        lastSigKind = 'punct';
        lastSigValue = ch;
      }
    } finally {
      while (ternaryStack.length > 0) {
        const popped = ternaryStack.pop();
        if (popped.mode !== 'other') adminStack.pop();
      }
      if (initialAdminOnly) adminStack.pop();
    }
  }

  function scanJsxElement() {
    // At '<'
    advance(1);
    // Fragment <>...</>
    if (source[i] === '>') {
      advance(1);
      scanJsxChildren('');
      return;
    }

    // Read tag name
    let tagName = '';
    while (i < len && /[A-Za-z0-9_.:$-]/.test(source[i])) {
      tagName += source[i];
      advance(1);
    }

    // Parse attributes until '>' or '/>'
    while (i < len) {
      if (/\s/.test(source[i])) {
        advance(1);
        continue;
      }
      if (source[i] === '/' && source[i + 1] === '>') {
        advance(2);
        return;
      }
      if (source[i] === '>') {
        advance(1);
        break;
      }

      // Attribute name
      let attrName = '';
      while (i < len && /[A-Za-z0-9_:-]/.test(source[i])) {
        attrName += source[i];
        advance(1);
      }
      if (!attrName) {
        advance(1);
        continue;
      }
      while (i < len && /\s/.test(source[i])) advance(1);
      if (source[i] !== '=') {
        continue;
      }
      advance(1); // '='
      while (i < len && /\s/.test(source[i])) advance(1);

      if (source[i] === '"' || source[i] === "'") {
        const q = source[i];
        const startLine = line;
        advance(1);
        let val = '';
        while (i < len && source[i] !== q) {
          if (source[i] === '\\') {
            val += source[i] + (source[i + 1] || '');
            advance(2);
            continue;
          }
          val += source[i];
          advance(1);
        }
        if (i < len && source[i] === q) advance(1);
        if (!IGNORED_JSX_ATTRS.has(attrName) && !isNonUiString(val, { attrName })) {
          segments.push({
            line: startLine,
            text: val,
            adminOnly: isAdminOnly(),
            fnName: null,
            kind: 'jsx-attr',
          });
        }
      } else if (source[i] === '{') {
        advance(1);
        lastSigKind = 'punct';
        lastSigValue = '{';
        // If attrName is ignored (like className={...}), still scan in case of rare side effects, or skip?
        // Actually in `MeshR2Panel.tsx`, only `className`, `key`, `value`, etc. are ignored when static;
        // dynamic expressions like `placeholder={topology?.r2Config?.has_secret ? ... : ...}` ARE scanned!
        const skipStrings = IGNORED_JSX_ATTRS.has(attrName);
        const beforeLen = segments.length;
        scanJs({ stopOnCloseBrace: true });
        if (skipStrings && segments.length > beforeLen) {
          segments.splice(beforeLen);
        }
        if (i < len && source[i] === '}') advance(1);
      }
    }

    scanJsxChildren(tagName);
  }

  function scanJsxChildren(tagName) {
    while (i < len) {
      // Closing tag </...>
      if (source[i] === '<' && source[i + 1] === '/') {
        advance(2);
        while (i < len && source[i] !== '>') advance(1);
        if (i < len && source[i] === '>') advance(1);
        return;
      }

      // JSX comment {/* ... */}
      if (source[i] === '{' && source[i + 1] === '/' && source[i + 2] === '*') {
        advance(3);
        while (i < len && !(source[i] === '*' && source[i + 1] === '/')) advance(1);
        if (i < len) advance(2);
        while (i < len && /\s/.test(source[i])) advance(1);
        if (source[i] === '}') advance(1);
        continue;
      }

      // Child JSX element
      if (source[i] === '<') {
        scanJsxElement();
        continue;
      }

      // Child JSX expression `{...}`
      if (source[i] === '{') {
        advance(1);
        lastSigKind = 'punct';
        lastSigValue = '{';
        scanJs({ stopOnCloseBrace: true });
        if (i < len && source[i] === '}') advance(1);
        continue;
      }

      // Raw JSX text until next '<' or '{'
      let textChunk = '';
      let chunkStartLine = line;
      while (i < len && source[i] !== '<' && source[i] !== '{') {
        if (source[i] === '\n') {
          if (textChunk.trim()) {
            segments.push({
              line: chunkStartLine,
              text: textChunk,
              adminOnly: isAdminOnly(),
              fnName: null,
              kind: 'jsx-text',
            });
          }
          textChunk = '';
          advance(1);
          chunkStartLine = line;
        } else {
          textChunk += source[i];
          advance(1);
        }
      }
      if (textChunk.trim()) {
        segments.push({
          line: chunkStartLine,
          text: textChunk,
          adminOnly: isAdminOnly(),
          fnName: null,
          kind: 'jsx-text',
        });
      }
    }
  }

  scanJs();

  // For MeshR2Panel.tsx: if a helper function (e.g. handleEvictR2, handleSaveR2) is
  // ONLY called inside adminOnly = true blocks, treat its body segments as adminOnly = true.
  if (trackAdminMode && fnRanges.length > 0) {
    const adminOnlyFns = new Set();
    for (const fn of fnRanges) {
      const sites = callSites.filter((c) => c.name === fn.name);
      if (sites.length > 0 && sites.every((c) => c.adminOnly)) {
        adminOnlyFns.add(fn.name);
      }
    }
    for (const seg of segments) {
      if (seg.fnName && adminOnlyFns.has(seg.fnName)) {
        seg.adminOnly = true;
      }
    }
  }

  return segments.filter((s) => !s.adminOnly);
}

function collectFilesRecursive(dirPath, exts, out = []) {
  if (!fs.existsSync(dirPath)) return out;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      collectFilesRecursive(full, exts, out);
    } else if (exts.some((ext) => entry.name.endsWith(ext))) {
      out.push(full);
    }
  }
  return out;
}

function toRelPosix(absPath) {
  return path.relative(REPO_ROOT, absPath).replace(/\\/g, '/');
}

function isExemptClientFile(relPosix) {
  if (relPosix.startsWith('client/src/views/admin/')) return true;
  if (relPosix === 'client/src/views/AdminView.tsx') return true;
  if (relPosix === 'client/src/types.ts') return true;
  if (relPosix.endsWith('.css')) return true;
  return false;
}

function scanHtmlFile(absPath, relPosix) {
  const source = fs.readFileSync(absPath, 'utf8');
  const violations = [];
  // Remove HTML comments and inline <script> blocks line-preserving
  const cleaned = source
    .replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, (m) => m.replace(/[^\n]/g, ' '));
  const lines = cleaned.split(/\r?\n/);
  lines.forEach((txt, idx) => {
    const visible = txt.replace(/<[^>]+>/g, ' ').trim();
    if (!visible) return;
    for (const { term, regex } of FORBIDDEN_PATTERNS) {
      if (regex.test(visible)) {
        violations.push({ file: relPosix, line: idx + 1, term, snippet: visible.slice(0, 140) });
      }
    }
  });
  return violations;
}

function scanManifestFile(absPath, relPosix) {
  const source = fs.readFileSync(absPath, 'utf8');
  const violations = [];
  const data = JSON.parse(source);
  const lines = source.split(/\r?\n/);
  for (const key of ['name', 'short_name', 'description']) {
    const val = data[key];
    if (typeof val !== 'string') continue;
    const lineIdx = lines.findIndex((l) => l.includes(`"${key}"`) && l.includes(val.slice(0, 20)));
    const lineNum = lineIdx >= 0 ? lineIdx + 1 : 1;
    for (const { term, regex } of FORBIDDEN_PATTERNS) {
      if (regex.test(val)) {
        violations.push({ file: relPosix, line: lineNum, term, snippet: val.slice(0, 140) });
      }
    }
  }
  return violations;
}

export function scanFileForR2(absPath) {
  const relPosix = toRelPosix(absPath);
  if (isExemptClientFile(relPosix)) return [];
  if (relPosix === 'client/index.html') return scanHtmlFile(absPath, relPosix);
  if (relPosix === 'client/public/manifest.webmanifest') return scanManifestFile(absPath, relPosix);

  const source = fs.readFileSync(absPath, 'utf8');
  const isMeshPanel = relPosix === 'client/src/views/cloud/MeshR2Panel.tsx';
  const isBotFile = relPosix === 'server/bot.mjs';
  const isTsx = relPosix.endsWith('.tsx');

  const segments = extractUiSegments(source, {
    isTsx,
    trackAdminMode: isMeshPanel,
    isBotFile,
  });

  const violations = [];
  const seen = new Set();
  for (const seg of segments) {
    for (const { term, regex } of FORBIDDEN_PATTERNS) {
      if (regex.test(seg.text)) {
        const key = `${relPosix}:${seg.line}:${term}`;
        if (seen.has(key)) continue;
        seen.add(key);
        violations.push({
          file: relPosix,
          line: seg.line,
          term,
          snippet: seg.text.replace(/\s+/g, ' ').trim().slice(0, 140),
        });
      }
    }
  }
  return violations;
}

export function getR2TargetFiles() {
  const clientFiles = collectFilesRecursive(path.join(REPO_ROOT, 'client', 'src'), ['.ts', '.tsx'])
    .filter((abs) => !isExemptClientFile(toRelPosix(abs)));
  const extras = [
    path.join(REPO_ROOT, 'client', 'index.html'),
    path.join(REPO_ROOT, 'client', 'public', 'manifest.webmanifest'),
    path.join(REPO_ROOT, 'server', 'bot.mjs'),
  ].filter((p) => fs.existsSync(p));
  return [...clientFiles, ...extras].sort();
}

export function runR2Audit({ filesFilter = null } = {}) {
  let targets = getR2TargetFiles();
  if (filesFilter && filesFilter.length > 0) {
    const normalizedFilters = filesFilter.map((f) => f.replace(/\\/g, '/'));
    targets = targets.filter((abs) => {
      const rel = toRelPosix(abs);
      return normalizedFilters.some((flt) => rel === flt || rel.endsWith(`/${flt}`) || rel.endsWith(flt));
    });
  }

  const violations = [];
  for (const abs of targets) {
    violations.push(...scanFileForR2(abs));
  }

  return {
    ok: violations.length === 0,
    scannedFiles: targets.length,
    scannedList: targets.map(toRelPosix),
    violations,
  };
}

// Standalone CLI execution
if (process.argv[1] && path.resolve(process.argv[1]) === __filename) {
  const report = runR2Audit();
  console.log(`\n=== Requirement R2 End-User UI & Bot Compliance Audit ===`);
  console.log(`Scanned files: ${report.scannedFiles}`);
  console.log(`Violations:    ${report.violations.length}`);
  if (report.violations.length > 0) {
    for (const v of report.violations) {
      console.log(`  [R2-LEAK] ${v.file}:${v.line} [${v.term}] -> "${v.snippet}"`);
    }
    process.exitCode = 1;
  } else {
    console.log('  [PASS] Zero forbidden technical/Admin terms found outside Admin Console.');
    process.exitCode = 0;
  }
}
