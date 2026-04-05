import test from "node:test";
import assert from "node:assert/strict";
import { access, rm } from "node:fs/promises";
import { BrowserAgentRunner } from "../packages/task-engine/dist/index.js";

test("browser agent runner can complete a prompt-driven interaction task", async () => {
  const planner = async (_goal, snapshot, history) => {
    if (snapshot.url === "about:blank") {
      return { type: "navigate", url: "https://webdriver.local.test/interaction" };
    }
    if (history.length === 1) {
      return { type: "type", selector: "#name", text: "hello" };
    }
    if (history.length === 2) {
      return { type: "click", selector: "#commit" };
    }
    if (snapshot.elements.find((element) => element.selector === "#output")?.text === "hello") {
      return { type: "done", result: "output is hello" };
    }
    return { type: "fail", reason: "unexpected state" };
  };

  const runner = new BrowserAgentRunner({ planner, maxSteps: 6 });
  const result = await runner.run("在交互页面输入 hello 并提交");

  assert.equal(result.result, "output is hello");
  assert.equal(result.steps.length, 4);
  assert.equal(result.steps[0].action.type, "navigate");
  assert.equal(result.steps[1].action.type, "type");
  assert.equal(result.steps[2].action.type, "click");
  assert.equal(result.steps[3].action.type, "done");
  assert.equal(result.finalSnapshot.elements.find((element) => element.selector === "#output")?.text, "hello");
});

test("browser agent runner can recover after a failed action and continue", async () => {
  let calls = 0;
  const planner = async () => {
    calls += 1;
    if (calls === 1) {
      return { type: "click", selector: "#missing" };
    }
    if (calls === 2) {
      return { type: "navigate", url: "https://webdriver.local.test/interaction" };
    }
    if (calls === 3) {
      return { type: "done", result: "recovered" };
    }
    return { type: "fail", reason: "unexpected state" };
  };

  const runner = new BrowserAgentRunner({ planner, maxSteps: 6, maxActionFailures: 2 });
  const result = await runner.run("失败后恢复");

  assert.equal(result.result, "recovered");
  assert.equal(result.steps.some((item) => item.action.type === "click"), true);
  assert.equal(result.steps.some((item) => item.action.type === "navigate"), true);
});

test("browser agent runner can use read action to inspect page state", async () => {
  const planner = async (_goal, snapshot, history) => {
    if (snapshot.url === "about:blank") {
      return { type: "navigate", url: "https://webdriver.local.test/interaction" };
    }
    if (!history.some((item) => item.action?.type === "type")) {
      return { type: "type", selector: "#name", text: "hello" };
    }
    if (!history.some((item) => item.action?.type === "click")) {
      return { type: "click", selector: "#commit" };
    }
    if (!history.some((item) => item.action?.type === "read")) {
      return { type: "read", selector: "#output", field: "text" };
    }
    return { type: "done", result: history.at(-1)?.note.includes("hello") ? "read-ok" : "bad-read" };
  };

  const runner = new BrowserAgentRunner({ planner, maxSteps: 8 });
  const result = await runner.run("读取输出文本");

  assert.equal(result.result, "read-ok");
  assert.equal(result.steps.find((item) => item.action.type === "read")?.observation, "hello");
});

test("browser agent runner can use press action", async () => {
  const planner = async (_goal, snapshot, history) => {
    if (snapshot.url === "about:blank") {
      return { type: "navigate", url: "https://webdriver.local.test/interaction" };
    }
    if (!history.some((item) => item.action?.type === "type")) {
      return { type: "type", selector: "#name", text: "hello" };
    }
    if (!history.some((item) => item.action?.type === "press")) {
      return { type: "press", selector: "#name", key: "Enter" };
    }
    if (snapshot.elements.find((element) => element.selector === "#output")?.text === "hello") {
      return { type: "done", result: "press-ok" };
    }
    return { type: "fail", reason: "press failed" };
  };

  const runner = new BrowserAgentRunner({ planner, maxSteps: 6 });
  const result = await runner.run("按回车提交");

  assert.equal(result.result, "press-ok");
});

test("browser agent runner can use read_many action", async () => {
  const planner = async (_goal, snapshot, history) => {
    if (snapshot.url === "about:blank") {
      return { type: "navigate", url: "https://webdriver.local.test/interaction" };
    }
    if (!history.some((item) => item.action?.type === "type")) {
      return { type: "type", selector: "#name", text: "hello" };
    }
    if (!history.some((item) => item.action?.type === "click")) {
      return { type: "click", selector: "#commit" };
    }
    if (!history.some((item) => item.action?.type === "read_many")) {
      return {
        type: "read_many",
        items: [
          { selector: "#name", field: "value" },
          { selector: "#output", field: "text" }
        ]
      };
    }
    return { type: "done", result: history.at(-1)?.note.includes("hello") ? "many-ok" : "bad-many" };
  };

  const runner = new BrowserAgentRunner({ planner, maxSteps: 8 });
  const result = await runner.run("批量读取页面值");

  assert.equal(result.result, "many-ok");
  assert.match(result.steps.find((item) => item.action.type === "read_many")?.observation ?? "", /#name/);
});

test("browser agent runner can take a screenshot artifact", async () => {
  const planner = async (_goal, snapshot, history) => {
    if (snapshot.url === "about:blank") {
      return { type: "navigate", url: "https://webdriver.local.test/interaction" };
    }
    if (!history.some((item) => item.action?.type === "screenshot")) {
      return { type: "screenshot", fullPage: true };
    }
    return { type: "done", result: history.at(-1)?.note ?? "missing-screenshot-note" };
  };

  const runner = new BrowserAgentRunner({ planner, maxSteps: 4 });
  const result = await runner.run("截图");

  const observation = result.steps.find((item) => item.action.type === "screenshot")?.observation;
  assert.ok(observation);
  await access(observation);
  assert.match(observation, /liulanqi-agent-screenshots/);
  assert.match(result.result, /screenshot saved to/);
  await rm(observation, { force: true });
});
