import test from 'node:test';
import assert from 'node:assert/strict';
import { parseBulkInviteText } from './bulkInvite';

test('one contact per line, optional role, Excel tabs', () => {
  const rows = parseBulkInviteText('an@cty.vn\n\nbinh@cty.vn, Manager\n0912345678\tguest\nchi@cty.vn; boss\n', 'member');
  assert.deepEqual(rows, [
    { email: 'an@cty.vn', role_key: 'member' },
    { email: 'binh@cty.vn', role_key: 'manager' },
    { phone: '0912345678', role_key: 'guest' },
    { email: 'chi@cty.vn', role_key: 'member' },
  ]);
});
