import test from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryTaskRepository } from '../packages/db/dist/index.js';

test('db can create and update task status', async () => {
  const repo = new InMemoryTaskRepository();
  const now = new Date();

  const created = await repo.createTask({
    id: 't-1',
    goal: 'test',
    idempotencyKey: 'idem-1',
    steps: [],
    status: 'queued',
    createdAt: now,
    updatedAt: now
  });

  assert.equal(created.id, 't-1');
  assert.equal((await repo.listQueuedTasks()).length, 1);

  const updated = await repo.updateTaskStatus('t-1', 'succeeded', { result: 'ok' });
  assert.equal(updated?.status, 'succeeded');
  assert.equal(updated?.result, 'ok');
  assert.equal((await repo.getTask('t-1'))?.status, 'succeeded');
  assert.equal((await repo.listQueuedTasks()).length, 0);

  const byKey = await repo.findByIdempotencyKey('idem-1');
  assert.equal(byKey?.id, 't-1');
});
