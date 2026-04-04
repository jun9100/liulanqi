import test from 'node:test';
import assert from 'node:assert/strict';
import { InMemoryTaskRepository } from '../packages/db/dist/index.js';
import { TaskEngine } from '../packages/task-engine/dist/index.js';

test('task engine processes queued task to succeeded', async () => {
  const repo = new InMemoryTaskRepository();
  const engine = new TaskEngine(repo);

  const task = await engine.enqueueTask('打开首页并提取标题');
  const result = await engine.processOneQueuedTask();

  assert.ok(result);
  assert.equal(result?.id, task.id);
  assert.equal(result?.status, 'succeeded');
  assert.match(result?.result ?? '', /执行完成/);

  const saved = await repo.getTask(task.id);
  assert.equal(saved?.status, 'succeeded');
});

test('task engine retries transient step failures', async () => {
  const repo = new InMemoryTaskRepository();
  let attempts = 0;

  const engine = new TaskEngine(repo, {
    stepMaxRetries: 2,
    planner: () => [{ id: 'one', instruction: 'only-once' }],
    runInstruction: async () => {
      attempts += 1;
      if (attempts < 2) throw new Error('transient fail');
      return 'ok';
    }
  });

  await engine.enqueueTask('retry case');
  const result = await engine.processOneQueuedTask();

  assert.equal(result?.status, 'succeeded');
  assert.equal(attempts, 2);
});

test('task engine marks task failed after timeout', async () => {
  const repo = new InMemoryTaskRepository();
  const engine = new TaskEngine(repo, {
    stepTimeoutMs: 5,
    stepMaxRetries: 0,
    planner: () => [{ id: 'one', instruction: 'timeout-step' }],
    runInstruction: async () => new Promise((resolve) => setTimeout(() => resolve('late'), 50))
  });

  const task = await engine.enqueueTask('timeout case');
  const result = await engine.processOneQueuedTask();

  assert.equal(result?.status, 'failed');
  assert.match(result?.error ?? '', /timeout/);
  const saved = await repo.getTask(task.id);
  assert.equal(saved?.status, 'failed');
});

test('task engine returns null when queue is empty', async () => {
  const repo = new InMemoryTaskRepository();
  const engine = new TaskEngine(repo);
  const result = await engine.processOneQueuedTask();
  assert.equal(result, null);
});


test('task engine stores idempotency key when provided', async () => {
  const repo = new InMemoryTaskRepository();
  const engine = new TaskEngine(repo);

  const task = await engine.enqueueTask('idempotency case', 'idem-abc');
  const stored = await repo.getTask(task.id);
  assert.equal(stored?.idempotencyKey, 'idem-abc');
});


test('task engine exposes metrics counters', async () => {
  const repo = new InMemoryTaskRepository();
  const engine = new TaskEngine(repo, {
    planner: () => [{ id: 'one', instruction: 'metrics-step' }]
  });

  await engine.enqueueTask('metrics case');
  await engine.processOneQueuedTask();

  const metrics = engine.getMetrics();
  assert.equal(metrics.enqueued, 1);
  assert.equal(metrics.started, 1);
  assert.equal(metrics.succeeded, 1);
  assert.equal(metrics.failed, 0);
});
