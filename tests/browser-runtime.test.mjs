import test from 'node:test';
import assert from 'node:assert/strict';
import {
  closeSession,
  createSession,
  extractFromSession,
  getRuntimeStats,
  getSession,
  heartbeatSession,
  listSessionEvents,
  listSessions,
  navigateSession
} from '../packages/browser-runtime/dist/index.js';
import { createBrowserRuntime } from '../packages/browser-runtime/dist/provider.js';

test('browser session lifecycle', async () => {
  const session = await createSession();
  assert.ok(session.id);
  assert.equal(session.status, 'active');

  const fetched = await getSession(session.id);
  assert.equal(fetched?.id, session.id);

  const navigated = await navigateSession(session.id, 'https://example.com');
  assert.equal(navigated?.currentUrl, 'https://example.com');

  const extracted = await extractFromSession(session.id, 'get title');
  assert.match(extracted ?? '', /example.com/);

  const extended = await heartbeatSession(session.id);
  assert.equal(extended?.status, 'active');

  const eventsBeforeClose = await listSessionEvents(session.id);
  assert.deepEqual(
    eventsBeforeClose.map((event) => event.type),
    ['created', 'navigated', 'extracted', 'heartbeat']
  );

  const allSessions = await listSessions();
  assert.ok(allSessions.some((item) => item.id === session.id));

  const closed = await closeSession(session.id);
  assert.equal(closed, true);

  const stats = await getRuntimeStats();
  assert.ok(stats.totalSessions >= 1);

  const eventsAfterClose = await listSessionEvents(session.id);
  assert.equal(eventsAfterClose.at(-1)?.type, 'closed');

  const missing = await navigateSession(session.id, 'https://example.org');
  assert.equal(missing, undefined);
});

test('session expires after ttl without heartbeat', async () => {
  const runtime = createBrowserRuntime({ provider: 'mock', sessionTtlMs: 5 });
  const session = await runtime.createSession();
  await new Promise((resolve) => setTimeout(resolve, 10));

  const fetched = await runtime.getSession(session.id);
  assert.equal(fetched?.status, 'expired');

  const afterExpire = await runtime.navigateSession(session.id, 'https://example.com');
  assert.equal(afterExpire, undefined);

  const events = await runtime.listSessionEvents(session.id);
  assert.equal(events.at(-1)?.type, 'expired');
});

test('session creation respects max concurrent capacity', async () => {
  const runtime = createBrowserRuntime({ provider: 'mock', maxConcurrentSessions: 1 });
  const first = await runtime.createSession();
  assert.ok(first.id);

  await assert.rejects(
    () => runtime.createSession(),
    /session capacity reached: 1/
  );
});
