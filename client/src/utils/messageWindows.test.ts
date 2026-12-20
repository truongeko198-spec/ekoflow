import test from 'node:test';
import assert from 'node:assert/strict';
import { messageWindowsFromPolicies, withinMessageWindow } from './messageWindows';

test('defaults: recall 24 hours, edit unlimited', () => {
  assert.deepEqual(messageWindowsFromPolicies(undefined), { recallMinutes: 1440, editMinutes: 0 });
  assert.deepEqual(messageWindowsFromPolicies({ chat_recall_window_minutes: 0, chat_edit_window_minutes: '15' }), {
    recallMinutes: 0,
    editMinutes: 15,
  });
  assert.deepEqual(messageWindowsFromPolicies({ chat_recall_window_minutes: -1 }), { recallMinutes: 1440, editMinutes: 0 });
});

test('window checks', () => {
  const now = Date.parse('2026-12-20T10:00:00Z');
  assert.equal(withinMessageWindow('2026-12-20T09:55:00Z', 10, now), true);
  assert.equal(withinMessageWindow('2026-12-20T09:45:00Z', 10, now), false);
  assert.equal(withinMessageWindow('2020-01-01T00:00:00Z', 0, now), true);
});
