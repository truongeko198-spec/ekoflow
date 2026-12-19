import fs from 'node:fs';
import path from 'node:path';
import mammoth from 'mammoth';
import {
  BorderStyle,
  Document,
  HeadingLevel,
  ImageRun,
  Packer,
  Paragraph,
  Table,
  TableCell,
  TableRow,
  TextRun,
  WidthType,
} from 'docx';
import { v4 as uuid } from 'uuid';
import { readVersionRangeBuffer } from '../cloud.mjs';

function detectImageType(buf, mimeHint = '') {
  const m = String(mimeHint || '').toLowerCase();
  if (m.includes('png')) return 'png';
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpg';
  if (m.includes('gif')) return 'gif';
  if (m.includes('bmp')) return 'bmp';
  if (buf && buf.length >= 4) {
    if (buf[0] === 0x89 && buf[1] === 0x50) return 'png';
    if (buf[0] === 0xff && buf[1] === 0xd8) return 'jpg';
    if (buf[0] === 0x47 && buf[1] === 0x49) return 'gif';
    if (buf[0] === 0x42 && buf[1] === 0x4d) return 'bmp';
  }
  return null;
}

function readBlockImageBuffer({ db, block, uploadsDir, viewer, orgId, canReadCloudFile, canReadUpload }) {
  const url = String(block?.imageUrl || '');
  if (url.startsWith('data:image/')) {
    const match = /^data:(image\/[a-zA-Z0-9+.-]+);base64,(.+)$/.exec(url);
    if (match) {
      const buf = Buffer.from(match[2], 'base64');
      const imgType = detectImageType(buf, match[1]);
      if (imgType && buf.length > 0) return { buf, imgType };
    }
  }
  if (block?.fileId && db) {
    try {
      const file = db.prepare('SELECT * FROM cloud_files WHERE id = ?').get(block.fileId);
      if (file) {
        const allowed = canReadCloudFile
          ? Boolean(canReadCloudFile(file))
          : viewer
            ? false
            : orgId
              ? (file.org_id || 'org-ekotech') === orgId && !file.trashed
              : !file.trashed;
        if (allowed && file.current_version_id && file.size_bytes > 0) {
          const ver = db.prepare('SELECT * FROM cloud_file_versions WHERE id = ?').get(file.current_version_id);
          if (ver) {
            const buf = readVersionRangeBuffer(ver, 0, Math.max(0, Number(ver.size_bytes || file.size_bytes) - 1));
            const imgType = detectImageType(buf, file.mime_type || block.mimeType);
            if (imgType && buf.length > 0) return { buf, imgType };
          }
        }
      }
    } catch {}
  }
  if (url.startsWith('/uploads/') && uploadsDir) {
    try {
      const safeName = path.basename(url.replace('/uploads/', '').split('?')[0]);
      const allowed = canReadUpload ? Boolean(canReadUpload(safeName)) : !viewer;
      if (allowed) {
        const fullPath = path.join(uploadsDir, safeName);
        if (fs.existsSync(fullPath)) {
          const buf = fs.readFileSync(fullPath);
          const imgType = detectImageType(buf, block.mimeType || safeName);
          if (imgType && buf.length > 0) return { buf, imgType };
        }
      }
    } catch {}
  }
  return null;
}

export async function exportDocToDocxBuffer({ db, doc, uploadsDir, viewer, orgId, canReadCloudFile, canReadUpload }) {
  const title = String(doc?.title || 'Tài liệu không có tiêu đề').trim();
  const blocks = Array.isArray(doc?.blocks) ? doc.blocks : [];
  const children = [
    new Paragraph({
      text: title,
      heading: HeadingLevel.TITLE,
      spacing: { after: 240 },
    }),
  ];

  for (const b of blocks) {
    if (!b || typeof b !== 'object') continue;
    const text = String(b.text || '');
    switch (b.type) {
      case 'h1':
        children.push(new Paragraph({ text, heading: HeadingLevel.HEADING_1, spacing: { before: 200, after: 120 } }));
        break;
      case 'h2':
        children.push(new Paragraph({ text, heading: HeadingLevel.HEADING_2, spacing: { before: 160, after: 100 } }));
        break;
      case 'h3':
        children.push(new Paragraph({ text, heading: HeadingLevel.HEADING_3, spacing: { before: 120, after: 80 } }));
        break;
      case 'bullet':
        children.push(new Paragraph({ text, bullet: { level: 0 } }));
        break;
      case 'number':
      case 'numbered':
        children.push(
          new Paragraph({
            numbering: { reference: 'ekodocs-num', level: 0 },
            children: [new TextRun(text)],
          }),
        );
        break;
      case 'todo':
        children.push(
          new Paragraph({
            children: [new TextRun({ text: `${b.checked ? '☑' : '☐'} ${text}` })],
            spacing: { after: 80 },
          }),
        );
        break;
      case 'quote':
      case 'callout':
        children.push(
          new Paragraph({
            indent: { left: 420 },
            border: {
              left: { color: '0052FF', space: 12, style: BorderStyle.SINGLE, size: 12 },
            },
            children: [
              new TextRun({
                text: b.type === 'callout' ? `Ghi chú: ${text}` : text,
                italics: b.type === 'quote',
              }),
            ],
            spacing: { before: 100, after: 100 },
          }),
        );
        break;
      case 'code':
        children.push(
          new Paragraph({
            children: [new TextRun({ text: String(b.code || text), font: 'Consolas', size: 20 })],
            spacing: { before: 100, after: 100 },
          }),
        );
        break;
      case 'divider':
        children.push(
          new Paragraph({
            border: { bottom: { color: 'CBD5E1', space: 1, style: BorderStyle.SINGLE, size: 6 } },
            spacing: { before: 120, after: 120 },
          }),
        );
        break;
      case 'toggle':
        children.push(new Paragraph({ children: [new TextRun({ text: `▸ ${text}`, bold: true })] }));
        if (b.childrenText || b.details) {
          children.push(new Paragraph({ text: String(b.childrenText || b.details), indent: { left: 360 } }));
        }
        break;
      case 'columns': {
        const cols = Array.isArray(b.columns) ? b.columns : [];
        children.push(
          new Table({
            width: { size: 100, type: WidthType.PERCENTAGE },
            rows: [
              new TableRow({
                children: cols.map(
                  (col) =>
                    new TableCell({
                      children: [new Paragraph({ text: String(col ?? '') })],
                    }),
                ),
              }),
            ],
          }),
        );
        break;
      }
      case 'table': {
        const rows = Array.isArray(b.rows) ? b.rows : [];
        if (rows.length > 0) {
          children.push(
            new Table({
              width: { size: 100, type: WidthType.PERCENTAGE },
              rows: rows.map(
                (row, rIdx) =>
                  new TableRow({
                    children: (Array.isArray(row) ? row : []).map(
                      (cell) =>
                        new TableCell({
                          children: [
                            new Paragraph({
                              children: [new TextRun({ text: String(cell ?? ''), bold: rIdx === 0 })],
                            }),
                          ],
                        }),
                    ),
                  }),
              ),
            }),
          );
        }
        break;
      }
      case 'image': {
        const resolved = readBlockImageBuffer({ db, block: b, uploadsDir, viewer, orgId, canReadCloudFile, canReadUpload });
        if (resolved) {
          children.push(
            new Paragraph({
              children: [
                new ImageRun({
                  data: resolved.buf,
                  type: resolved.imgType,
                  transformation: { width: 420, height: 260 },
                }),
              ],
              spacing: { before: 100, after: 80 },
            }),
          );
          if (text) {
            children.push(new Paragraph({ children: [new TextRun({ text, italics: true, size: 18 })] }));
          }
        } else if (text || b.fileName) {
          children.push(new Paragraph({ text: `[Hình ảnh: ${text || b.fileName}]` }));
        }
        break;
      }
      default:
        children.push(new Paragraph({ text, spacing: { after: 100 } }));
        break;
    }
  }

  const wordDoc = new Document({
    numbering: {
      config: [
        {
          reference: 'ekodocs-num',
          levels: [{ level: 0, format: 'decimal', text: '%1.', alignment: 'start' }],
        },
      ],
    },
    sections: [{ children }],
  });

  return Packer.toBuffer(wordDoc);
}

function decodeHtmlEntities(str) {
  return String(str || '')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .trim();
}

function stripTags(html) {
  return decodeHtmlEntities(String(html || '').replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, ''));
}

export async function importDocxBufferToBlocks({ buffer, filename = 'Tai-lieu.docx' }) {
  const result = await mammoth.convertToHtml(
    { buffer },
    {
      convertImage: mammoth.images.imgElement(async (image) => {
        const b64 = await image.read('base64');
        return { src: `data:${image.contentType || 'image/png'};base64,${b64}` };
      }),
    },
  );
  const html = String(result?.value || '');
  const blocks = [];

  // Tokenize top-level semantic blocks in document order
  const tokenRegex = /<(table|ul|ol|h1|h2|h3|h4|blockquote|pre|p|hr)\b[^>]*>([\s\S]*?)<\/\1>|<hr\s*\/?>|<img\b[^>]*src="([^"]+)"[^>]*\/?>/gi;
  let match;
  while ((match = tokenRegex.exec(html)) !== null) {
    const rawTag = (match[1] || (match[3] ? 'img' : 'hr')).toLowerCase();
    const inner = match[2] || '';
    const imgSrcDirect = match[3] || '';

    if (rawTag === 'hr') {
      blocks.push({ id: `imp-${uuid().slice(0, 6)}`, type: 'divider', text: '' });
      continue;
    }

    if (rawTag === 'img' && imgSrcDirect) {
      blocks.push({ id: `imp-${uuid().slice(0, 6)}`, type: 'image', text: '', imageUrl: imgSrcDirect });
      continue;
    }

    if (rawTag === 'table') {
      const rows = [];
      const trMatches = inner.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi);
      for (const tr of trMatches) {
        const cells = [];
        const cellMatches = tr[1].matchAll(/<(?:td|th)\b[^>]*>([\s\S]*?)<\/(?:td|th)>/gi);
        for (const td of cellMatches) {
          cells.push(stripTags(td[1]));
        }
        if (cells.length > 0) rows.push(cells);
      }
      if (rows.length > 0) {
        blocks.push({ id: `imp-${uuid().slice(0, 6)}`, type: 'table', text: '', rows });
      }
      continue;
    }

    if (rawTag === 'ul' || rawTag === 'ol') {
      const liMatches = inner.matchAll(/<li\b[^>]*>([\s\S]*?)<\/li>/gi);
      for (const li of liMatches) {
        const txt = stripTags(li[1]);
        if (txt) {
          blocks.push({ id: `imp-${uuid().slice(0, 6)}`, type: rawTag === 'ul' ? 'bullet' : 'number', text: txt });
        }
      }
      continue;
    }

    // Check embedded images inside <p>
    const embeddedImgs = Array.from(inner.matchAll(/<img\b[^>]*src="([^"]+)"[^>]*\/?>/gi));
    const txt = stripTags(inner);
    if (embeddedImgs.length > 0) {
      for (const im of embeddedImgs) {
        blocks.push({ id: `imp-${uuid().slice(0, 6)}`, type: 'image', text: txt, imageUrl: im[1] });
      }
      if (txt && embeddedImgs.length > 1) {
        blocks.push({ id: `imp-${uuid().slice(0, 6)}`, type: 'p', text: txt });
      }
      continue;
    }

    if (!txt) continue;

    if (rawTag === 'h1' || rawTag === 'h2' || rawTag === 'h3' || rawTag === 'h4') {
      const bType = rawTag === 'h4' ? 'h3' : rawTag;
      blocks.push({ id: `imp-${uuid().slice(0, 6)}`, type: bType, text: txt });
    } else if (rawTag === 'blockquote') {
      blocks.push({ id: `imp-${uuid().slice(0, 6)}`, type: 'quote', text: txt });
    } else if (rawTag === 'pre') {
      blocks.push({ id: `imp-${uuid().slice(0, 6)}`, type: 'code', text: txt, code: txt });
    } else {
      // Detect todo markers exported from EkoDocs
      if (txt.startsWith('☑ ') || txt.startsWith('☐ ')) {
        blocks.push({
          id: `imp-${uuid().slice(0, 6)}`,
          type: 'todo',
          text: txt.slice(2).trim(),
          checked: txt.startsWith('☑ '),
        });
      } else {
        blocks.push({ id: `imp-${uuid().slice(0, 6)}`, type: 'p', text: txt });
      }
    }
  }

  const baseName = path.basename(filename || 'Tai-lieu', path.extname(filename || '')).trim() || 'Tài liệu nhập Word';
  let title = baseName;
  if (blocks.length > 0 && blocks[0].type === 'h1' && blocks[0].text) {
    title = blocks[0].text;
  }

  return {
    title,
    blocks: blocks.length > 0 ? blocks : [{ id: 'b0', type: 'p', text: '' }],
    warnings: (result?.messages || []).map((m) => m.message),
  };
}
