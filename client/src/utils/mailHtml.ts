const BLOCKED_TAGS = 'script, style, iframe, frame, frameset, object, embed, applet, form, input, button, textarea, select, link, meta, base, svg, math, template, noscript';
const URL_ATTRS = new Set(['href', 'src', 'xlink:href', 'action', 'formaction', 'background', 'poster', 'data', 'cite']);
const SAFE_DATA_IMAGE = /^data:image\/(png|jpe?g|gif|webp);base64,/i;

export function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function plainTextToHtml(value: unknown): string {
  return escapeHtml(value).replace(/\r?\n/g, '<br/>');
}

function isUnsafeUrl(name: string, value: string): boolean {
  const compact = value.replace(/[\s\u0000-\u001f]+/g, '').toLowerCase();
  if (compact.startsWith('javascript:') || compact.startsWith('vbscript:')) return true;
  if (compact.startsWith('data:')) return !(name === 'src' && SAFE_DATA_IMAGE.test(compact));
  return false;
}

/** Removes active content from untrusted e-mail HTML before it is shown or edited. */
export function sanitizeMailHtml(rawHtml: string): string {
  if (!rawHtml || typeof DOMParser === 'undefined') return '';
  try {
    const doc = new DOMParser().parseFromString(rawHtml, 'text/html');
    doc.querySelectorAll(BLOCKED_TAGS).forEach((el) => el.remove());
    doc.querySelectorAll('*').forEach((el) => {
      for (const attr of Array.from(el.attributes)) {
        const name = attr.name.toLowerCase();
        if (name.startsWith('on') || name === 'srcdoc' || name === 'srcset' || name === 'contenteditable') {
          el.removeAttribute(attr.name);
        } else if (URL_ATTRS.has(name) && isUnsafeUrl(name, attr.value)) {
          el.removeAttribute(attr.name);
        } else if (name === 'style' && /expression\s*\(|url\s*\(\s*['"]?\s*javascript:/i.test(attr.value)) {
          el.removeAttribute(attr.name);
        }
      }
      if (el.tagName.toLowerCase() === 'a') {
        el.setAttribute('target', '_blank');
        el.setAttribute('rel', 'noopener noreferrer');
      }
    });
    return doc.body.innerHTML;
  } catch {
    return '';
  }
}

export function mailBodyAsHtml(email: { body_html?: string | null; body?: string | null }): string {
  return email.body_html ? sanitizeMailHtml(email.body_html) : plainTextToHtml(email.body || '');
}
