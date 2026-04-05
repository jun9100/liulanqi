import test from "node:test";
import assert from "node:assert/strict";
import { InMemoryTaskRepository } from "../packages/db/dist/index.js";
import { BrowserAgentRunner } from "../packages/task-engine/dist/index.js";
import { TaskService } from "../apps/api/dist/service.js";

test("task service can run agent task and persist succeeded result", async () => {
  const repository = new InMemoryTaskRepository();
  const agentRunner = new BrowserAgentRunner({
    planner: async (_goal, snapshot, history) => {
      if (snapshot.url === "about:blank") {
        return { type: "navigate", url: "https://webdriver.local.test/interaction" };
      }
      if (history.length === 1) {
        return { type: "type", selector: "#name", text: "hello" };
      }
      if (history.length === 2) {
        return { type: "click", selector: "#commit" };
      }
      return { type: "done", result: "agent completed" };
    },
    maxSteps: 6
  });

  const service = new TaskService(repository, agentRunner);
  const run = await service.runAgent("完成交互任务", "agent-idem-1");

  assert.equal(run.task.status, "succeeded");
  assert.equal(run.task.result, "agent completed");
  assert.equal(run.steps.length >= 3, true);
  const stored = await repository.getTask(run.task.id);
  assert.equal(stored?.status, "succeeded");
  assert.equal(stored?.result, "agent completed");
});

test("task service can enqueue async agent task and expose state", async () => {
  const repository = new InMemoryTaskRepository();
  const agentRunner = new BrowserAgentRunner({
    planner: async (_goal, snapshot, history) => {
      if (snapshot.url === "about:blank") {
        return { type: "navigate", url: "https://webdriver.local.test/interaction" };
      }
      if (history.length === 1) {
        return { type: "done", result: "queued-complete" };
      }
      return { type: "fail", reason: "unexpected state" };
    },
    maxSteps: 4
  });

  const service = new TaskService(repository, agentRunner);
  const queued = await service.enqueueAgentTask("排队执行 agent", "agent-idem-2");
  assert.equal(queued.status, "queued");

  await new Promise((resolve) => setTimeout(resolve, 50));

  const state = await service.getAgentTask(queued.id);
  assert.equal(state?.status, "succeeded");
  assert.equal(state?.task.result, "queued-complete");
  const events = await service.getAgentTaskEvents(queued.id);
  assert.equal((events ?? []).some((event) => event.type === "step"), true);
  assert.equal((events ?? []).some((event) => event.type === "completed"), true);
});
