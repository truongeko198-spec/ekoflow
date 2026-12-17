import i18next from 'i18next';
import viDocsWorkflow from '../locales/vi/docsWorkflow.json' with { type: 'json' };

export interface DocHeadingItem {
  id: string;
  level: 1 | 2 | 3;
  text: string;
}

export interface DocStatsSummary {
  words: number;
  chars: number;
  readingMinutes: number;
}

function escapeHtml(raw: string): string {
  return String(raw ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function blockTextParts(b: any): string[] {
  if (!b || typeof b !== 'object') return [];
  const parts: string[] = [];
  if (b.text) parts.push(String(b.text));
  if (b.content) parts.push(String(b.content));
  if (b.details) parts.push(String(b.details));
  if (b.caption) parts.push(String(b.caption));
  if (b.code) parts.push(String(b.code));
  if (Array.isArray(b.rows)) {
    for (const row of b.rows) {
      if (Array.isArray(row)) {
        for (const cell of row) parts.push(String(cell ?? ''));
      }
    }
  }
  return parts;
}

export function extractDocHeadings(blocks: any[]): DocHeadingItem[] {
  if (!Array.isArray(blocks)) return [];
  const out: DocHeadingItem[] = [];
  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue;
    if (b.type === 'h1' || b.type === 'h2' || b.type === 'h3') {
      const text = String(b.text || '').trim();
      if (text) {
        out.push({
          id: String(b.id || `h-${out.length}`),
          level: b.type === 'h1' ? 1 : b.type === 'h2' ? 2 : 3,
          text,
        });
      }
    }
  }
  return out;
}

export function computeDocStats(title: string, blocks: any[]): DocStatsSummary {
  const chunks: string[] = [];
  if (title && title.trim()) chunks.push(title.trim());
  if (Array.isArray(blocks)) {
    for (const b of blocks) {
      chunks.push(...blockTextParts(b));
    }
  }
  const combined = chunks.join(' ').trim();
  const words = combined ? combined.split(/\s+/).filter(Boolean).length : 0;
  const chars = combined.length;
  const readingMinutes = Math.max(1, Math.ceil(words / 220));
  return { words, chars, readingMinutes };
}

export function blocksToMarkdown(title: string, blocks: any[]): string {
  const lines: string[] = [
    `# ${title?.trim() || (i18next.isInitialized ? i18next.t('docsWorkflow:docExport.untitledMarkdown') : viDocsWorkflow.docExport.untitledMarkdown)}`,
    '',
  ];
  for (const b of Array.isArray(blocks) ? blocks : []) {
    if (!b || typeof b !== 'object') continue;
    const text = String(b.text || '');
    switch (b.type) {
      case 'h1':
        lines.push(`# ${text}`, '');
        break;
      case 'h2':
        lines.push(`## ${text}`, '');
        break;
      case 'h3':
        lines.push(`### ${text}`, '');
        break;
      case 'bullet':
        lines.push(`- ${text}`);
        break;
      case 'numbered':
        lines.push(`1. ${text}`);
        break;
      case 'todo':
        lines.push(`- [${b.checked ? 'x' : ' '}] ${text}`);
        break;
      case 'quote':
        lines.push(`> ${text}`, '');
        break;
      case 'callout':
        lines.push(
          `> **${i18next.isInitialized ? i18next.t('docsWorkflow:docExport.calloutNote') : viDocsWorkflow.docExport.calloutNote}:** ${text}`,
          '',
        );
        break;
      case 'code':
        lines.push('```' + String(b.lang || ''), String(b.code || text), '```', '');
        break;
      case 'divider':
        lines.push('---', '');
        break;
      case 'toggle':
        lines.push(`**${text}**`, ...(b.details ? [String(b.details)] : []), '');
        break;
      case 'table': {
        const rows: string[][] = Array.isArray(b.rows) ? b.rows : [];
        if (rows.length > 0) {
          const header = rows[0].map((c) => String(c ?? '').replace(/\|/g, '\\|'));
          lines.push(`| ${header.join(' | ')} |`);
          lines.push(`| ${header.map(() => '---').join(' | ')} |`);
          for (const row of rows.slice(1)) {
            lines.push(`| ${row.map((c) => String(c ?? '').replace(/\|/g, '\\|')).join(' | ')} |`);
          }
          lines.push('');
        }
        break;
      }
      case 'image':
        lines.push(
          `![${b.caption || b.name || (i18next.isInitialized ? i18next.t('docsWorkflow:docExport.imageAlt') : viDocsWorkflow.docExport.imageAlt)}](${b.url || ''})`,
          '',
        );
        break;
      case 'file':
      case 'video':
        lines.push(
          `[${b.name || text || (i18next.isInitialized ? i18next.t('docsWorkflow:docExport.attachmentLabel') : viDocsWorkflow.docExport.attachmentLabel)}](${b.url || ''})`,
          '',
        );
        break;
      case 'link':
        lines.push(
          `[${text || b.url || (i18next.isInitialized ? i18next.t('docsWorkflow:docExport.linkLabel') : viDocsWorkflow.docExport.linkLabel)}](${b.url || ''})`,
          '',
        );
        break;
      default:
        lines.push(text, '');
        break;
    }
  }
  return lines.join('\n').replace(/\n{3,}/g, '\n\n').trim() + '\n';
}

export function buildPrintableDocHtml(title: string, blocks: any[], authorName?: string): string {
  const safeTitle = escapeHtml(
    title?.trim() || (i18next.isInitialized ? i18next.t('docsWorkflow:docExport.defaultDocTitle') : viDocsWorkflow.docExport.defaultDocTitle),
  );
  const safeAuthor = escapeHtml(
    authorName ?? (i18next.isInitialized ? i18next.t('docsWorkflow:docExport.defaultAuthor') : viDocsWorkflow.docExport.defaultAuthor),
  );
  const bodyParts: string[] = [];

  for (const b of Array.isArray(blocks) ? blocks : []) {
    if (!b || typeof b !== 'object') continue;
    const t = escapeHtml(b.text || '');
    switch (b.type) {
      case 'h1':
        bodyParts.push(`<h1>${t}</h1>`);
        break;
      case 'h2':
        bodyParts.push(`<h2>${t}</h2>`);
        break;
      case 'h3':
        bodyParts.push(`<h3>${t}</h3>`);
        break;
      case 'bullet':
      case 'numbered':
        bodyParts.push(`<ul><li>${t}</li></ul>`);
        break;
      case 'todo':
        bodyParts.push(`<div class="todo">${b.checked ? '☑' : '☐'} ${t}</div>`);
        break;
      case 'quote':
        bodyParts.push(`<blockquote>${t}</blockquote>`);
        break;
      case 'callout':
        bodyParts.push(
          `<div class="callout"><strong>${escapeHtml(i18next.isInitialized ? i18next.t('docsWorkflow:docExport.calloutNote') : viDocsWorkflow.docExport.calloutNote)}:</strong> ${t}</div>`,
        );
        break;
      case 'code':
        bodyParts.push(`<pre><code>${escapeHtml(b.code || b.text || '')}</code></pre>`);
        break;
      case 'divider':
        bodyParts.push('<hr/>');
        break;
      case 'table': {
        const rows: string[][] = Array.isArray(b.rows) ? b.rows : [];
        if (rows.length > 0) {
          const trs = rows
            .map((row, idx) => {
              const tag = idx === 0 ? 'th' : 'td';
              return `<tr>${row.map((c) => `<${tag}>${escapeHtml(String(c ?? ''))}</${tag}>`).join('')}</tr>`;
            })
            .join('');
          bodyParts.push(`<table>${trs}</table>`);
        }
        break;
      }
      case 'toggle':
        bodyParts.push(`<p><strong>▸ ${t}</strong></p>${b.details ? `<p>${escapeHtml(b.details)}</p>` : ''}`);
        break;
      default:
        if (t) bodyParts.push(`<p>${t}</p>`);
        break;
    }
  }

  return `<!DOCTYPE html>
<html lang="${escapeHtml(i18next.language || 'vi')}">
<head>
  <meta charset="utf-8" />
  <title>${safeTitle}</title>
  <style>
    body { font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #1f2329; max-width: 780px; margin: 36px auto; padding: 0 24px; line-height: 1.65; }
    h1.doc-title { font-size: 28px; margin-bottom: 6px; color: #0B1F5C; }
    .meta { font-size: 12px; color: #64748b; margin-bottom: 24px; border-bottom: 1px solid #e2e8f0; padding-bottom: 12px; }
    h1 { font-size: 22px; margin-top: 22px; }
    h2 { font-size: 18px; margin-top: 18px; }
    h3 { font-size: 15px; margin-top: 14px; }
    blockquote { border-left: 3px solid #0052FF; margin: 12px 0; padding: 6px 14px; color: #475569; background: #f8fafc; }
    .callout { background: #F5F8FE; border: 1px solid #dbeafe; border-radius: 8px; padding: 10px 14px; margin: 12px 0; }
    pre { background: #f1f5f9; padding: 12px; border-radius: 8px; overflow-x: auto; font-size: 12.5px; }
    table { width: 100%; border-collapse: collapse; margin: 14px 0; font-size: 13px; }
    th, td { border: 1px solid #cbd5e1; padding: 6px 10px; text-align: left; }
    th { background: #f8fafc; font-weight: 700; }
    .todo { margin: 4px 0; }
    hr { border: none; border-top: 1px solid #e2e8f0; margin: 18px 0; }
    @media print { body { margin: 0; padding: 12px; } }
  </style>
</head>
<body>
  <h1 class="doc-title">${safeTitle}</h1>
  <div class="meta">${escapeHtml(i18next.isInitialized ? i18next.t('docsWorkflow:docExport.authorMeta', { author: safeAuthor }) : viDocsWorkflow.docExport.authorMeta.replace('{{author}}', safeAuthor))} · EkoTech Workspace</div>
  ${bodyParts.join('\n  ')}
</body>
</html>`;
}
