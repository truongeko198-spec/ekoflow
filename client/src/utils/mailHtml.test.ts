import test from 'node:test';
import assert from 'node:assert/strict';
import { escapeHtml, mailBodyAsHtml, plainTextToHtml } from './mailHtml';

test('escapeHtml neutralises markup in names and subjects', () => {
  assert.equal(escapeHtml('<img src=x onerror="alert(1)">'), '&lt;img src=x onerror=&quot;alert(1)&quot;&gt;');
  assert.equal(escapeHtml(null), '');
});

test('plain text bodies keep line breaks but no markup', () => {
  assert.equal(plainTextToHtml('a<b>\nc'), 'a&lt;b&gt;<br/>c');
  assert.equal(mailBodyAsHtml({ body: '<script>x</script>' }), '&lt;script&gt;x&lt;/script&gt;');
});
