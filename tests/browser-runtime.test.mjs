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

const originalFetch = global.fetch;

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

test('remote browser runtime sends read-many items as an array payload', async () => {
  const calls = [];
  global.fetch = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          values: [
            { selector: '#title', value: 'Example Domain' },
            { selector: 'a', value: 'https://iana.org/domains/example' }
          ]
        };
      },
      async text() {
        return '';
      }
    };
  };

  const runtime = createBrowserRuntime({
    provider: 'remote',
    browserServiceUrl: 'http://127.0.0.1:8787',
    browserServiceAccessToken: 'bb-local'
  });

  const values = await runtime.readManyFromSession('session-1', [
    { selector: '#title', field: 'text' },
    { selector: 'a', field: 'href' }
  ]);

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:8787/sessions/session-1/read-many');
  const body = JSON.parse(calls[0].init.body);
  assert.deepEqual(body.items, [
    { selector: '#title', field: 'text' },
    { selector: 'a', field: 'href' }
  ]);
  assert.equal(values[0].value, 'Example Domain');
  assert.equal(values[1].value, 'https://iana.org/domains/example');
});

test('remote browser runtime downloads screenshot bytes', async () => {
  const calls = [];
  global.fetch = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      async arrayBuffer() {
        return Uint8Array.from([137, 80, 78, 71]).buffer;
      },
      async text() {
        return '';
      }
    };
  };

  const runtime = createBrowserRuntime({
    provider: 'remote',
    browserServiceUrl: 'http://127.0.0.1:8787',
    browserServiceAccessToken: 'bb-local'
  });

  const bytes = await runtime.captureScreenshot('session-1', { fullPage: true });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'http://127.0.0.1:8787/sessions/session-1/screenshot?fullPage=1');
  assert.deepEqual(Array.from(bytes ?? []), [137, 80, 78, 71]);
});

test.after(() => {
  global.fetch = originalFetch;
});
