import test from "node:test";
import assert from "node:assert/strict";
import { createApiServer } from "../apps/api/dist/server.js";

function startServer(handlerFactory) {
  const server = handlerFactory();
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolve({
        server,
        base: `http://127.0.0.1:${address.port}`
      });
    });
  });
}

test("agent API exposes sync and async task endpoints", async () => {
  const stubService = {
    createTask: async () => ({ task: { id: "task-1", status: "queued" }, deduplicated: false }),
    getTask: async () => undefined,
    getMetrics: () => ({ ok: true }),
    runAgent: async () => ({
      task: { id: "agent-1", status: "succeeded", result: "hello" },
      steps: [{ step: 1, action: { type: "done", result: "hello" }, snapshot: { url: "", title: "", text: "", elements: [] } }],
      finalSnapshot: { url: "http://example.com", title: "Done", text: "hello", elements: [] }
    }),
    enqueueAgentTask: async () => ({ id: "agent-task-1", status: "queued" }),
    getAgentTask: async (id) => id === "agent-task-1"
      ? {
          task: { id: "agent-task-1", status: "succeeded", result: "queued-result" },
          status: "succeeded",
          steps: [],
          finalSnapshot: { url: "", title: "", text: "", elements: [] }
        }
      : undefined,
    getAgentTaskEvents: async (id) => id === "agent-task-1"
      ? [{ at: new Date(), type: "completed", message: "queued-result" }]
      : undefined
  };

  const { server, base } = await startServer(() => createApiServer(stubService));

  try {
    const syncRes = await fetch(`${base}/agent/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ goal: "run now" })
    });
    assert.equal(syncRes.status, 200);
    const sync = await syncRes.json();
    assert.equal(sync.taskId, "agent-1");
    assert.equal(sync.result, "hello");

    const asyncRes = await fetch(`${base}/agent/tasks`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ goal: "run later" })
    });
    assert.equal(asyncRes.status, 202);
    const queued = await asyncRes.json();
    assert.equal(queued.taskId, "agent-task-1");
    assert.equal(queued.status, "queued");

    const getRes = await fetch(`${base}/agent/tasks/agent-task-1`);
    assert.equal(getRes.status, 200);
    const state = await getRes.json();
    assert.equal(state.taskId, "agent-task-1");
    assert.equal(state.status, "succeeded");
    assert.equal(state.result, "queued-result");

    const eventsRes = await fetch(`${base}/agent/tasks/agent-task-1/events`);
    assert.equal(eventsRes.status, 200);
    const events = await eventsRes.json();
    assert.equal(events.taskId, "agent-task-1");
    assert.equal(events.events.length, 1);
  } finally {
    server.close();
  }
});
