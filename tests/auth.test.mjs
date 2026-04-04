import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertSessionAccess,
  assertSessionQuota,
  getAuditLogs,
  onSessionClosed,
  onSessionCreated
} from '../apps/api/dist/auth.js';

test('auth session audit records lifecycle', () => {
  const before = getAuditLogs().length;
  onSessionCreated('anonymous', 's-1');
  onSessionClosed('s-1');
  const after = getAuditLogs().length;
  assert.equal(after, before + 1); // anonymous only logs create
});

test('quota allows low volume for anonymous mode', () => {
  assert.doesNotThrow(() => assertSessionQuota('anonymous'));
});

test('session ownership blocks cross-key access', () => {
  onSessionCreated('key-a', 's-owner');
  assert.doesNotThrow(() => assertSessionAccess('key-a', 's-owner'));
  assert.throws(() => assertSessionAccess('key-b', 's-owner'), /forbidden session access/);
  onSessionClosed('s-owner');
});
