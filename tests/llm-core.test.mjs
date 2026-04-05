import test from "node:test";
import assert from "node:assert/strict";
import { planBrowserAgentAction, summarizeStepOutcome } from "../packages/llm-core/dist/index.js";

const originalFetch = global.fetch;
const originalEnv = { ...process.env };

function resetEnv() {
  for (const key of ["LLM_API_BASE_URL", "LLM_API_KEY", "LLM_MODEL"]) {
    if (originalEnv[key] === undefined) {
      delete process.env[key];
    } else {
      process.env[key] = originalEnv[key];
    }
  }
}

test("llm-core falls back to local summary when no api config is present", async () => {
  resetEnv();
  delete process.env.LLM_API_BASE_URL;
  delete process.env.LLM_API_KEY;
  delete process.env.LLM_MODEL;
  global.fetch = originalFetch;

  const summary = await summarizeStepOutcome("提取标题", "Example Domain");
  assert.match(summary, /执行完成/);
  assert.match(summary, /原始输出长度/);
});

test("llm-core calls openai-compatible api when env config is present", async () => {
  resetEnv();
  process.env.LLM_API_BASE_URL = "https://sg.fansoar.com:28081/v1";
  process.env.LLM_API_KEY = "test-key";
  process.env.LLM_MODEL = "coder-model";

  const calls = [];
  global.fetch = async (url, init) => {
    calls.push({ url, init });
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          choices: [
            {
              message: {
                content: "这是远程 LLM 的总结。"
              }
            }
          ]
        };
      },
      async text() {
        return "";
      }
    };
  };

  const summary = await summarizeStepOutcome("提取标题", "Example Domain");
  assert.equal(summary, "这是远程 LLM 的总结。");
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "https://sg.fansoar.com:28081/v1/chat/completions");
  const body = JSON.parse(calls[0].init.body);
  assert.equal(body.model, "coder-model");
  assert.equal(body.stream, false);
  assert.equal(body.messages[0].role, "system");
  assert.equal(body.messages[1].role, "user");
});

test("llm-core falls back to local summary when remote api fails", async () => {
  resetEnv();
  process.env.LLM_API_BASE_URL = "https://sg.fansoar.com:28081/v1";
  process.env.LLM_API_KEY = "test-key";
  process.env.LLM_MODEL = "coder-model";

  global.fetch = async () => ({
    ok: false,
    status: 401,
    async json() {
      return {};
    },
    async text() {
      return '{"error":"Invalid API key"}';
    }
  });

  const summary = await summarizeStepOutcome("提取标题", "Example Domain");
  assert.match(summary, /执行完成/);
});

test("llm-core rejects non-latin api keys for agent requests with a clear error", async () => {
  resetEnv();
  process.env.LLM_API_BASE_URL = "https://sg.fansoar.com:28081/v1";
  process.env.LLM_API_KEY = "你的Qwen key";
  process.env.LLM_MODEL = "coder-model";
  global.fetch = originalFetch;

  await assert.rejects(
    () => planBrowserAgentAction(
      "打开 https://example.com ，读取页面主标题，并只返回标题文本。",
      {
        url: "https://example.com/",
        title: "Example Domain",
        text: "Example Domain",
        elements: [{ selector: "h1", tagName: "h1", text: "Example Domain" }]
      },
      [],
      1,
      8
    ),
    /LLM_API_KEY contains non-Latin characters/
  );
});

test("llm-core accepts the first balanced json object when model output contains trailing text", async () => {
  resetEnv();
  process.env.LLM_API_BASE_URL = "https://api.norun.top/v1";
  process.env.LLM_API_KEY = "test-key";
  process.env.LLM_MODEL = "gpt-5.4";

  global.fetch = async () => ({
    ok: true,
    status: 200,
    async json() {
      return {
        choices: [
          {
            message: {
              content: '{"type":"done","result":"ok"}\n{"extra":"ignored"}'
            }
          }
        ]
      };
    },
    async text() {
      return "";
    }
  });

  const action = await planBrowserAgentAction(
    "读取标题",
    {
      url: "https://example.com/",
      title: "Example Domain",
      text: "Example Domain",
      elements: [{ selector: "h1", tagName: "h1", text: "Example Domain" }]
    },
    [],
    1,
    8
  );

  assert.deepEqual(action, { type: "done", result: "ok" });
});

test.after(() => {
  resetEnv();
  global.fetch = originalFetch;
});
