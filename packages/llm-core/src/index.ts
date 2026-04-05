interface OpenAiCompatibleMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

interface OpenAiCompatibleChatResponse {
  choices?: Array<{
    message?: {
      content?: string;
      reasoning_content?: string;
    };
  }>;
}

import type { BrowserAgentAction, BrowserPageSnapshot } from "@liulanqi/shared";

export interface BrowserAgentHistoryItem {
  step: number;
  action?: BrowserAgentAction;
  note: string;
}

export interface LlmRuntimeConfig {
  enabled: boolean;
  apiBaseUrl?: string;
  apiKey?: string;
  model?: string;
}

function validateLlmRuntimeConfig(runtime: LlmRuntimeConfig): void {
  if (!runtime.enabled) return;
  if (runtime.apiKey && /[^\x00-\xff]/.test(runtime.apiKey)) {
    throw new Error("LLM_API_KEY contains non-Latin characters. Replace placeholder text with the real API key before starting the API server.");
  }
}

function readLlmRuntimeConfig(): LlmRuntimeConfig {
  const apiBaseUrl = process.env.LLM_API_BASE_URL?.trim();
  const apiKey = process.env.LLM_API_KEY?.trim();
  const model = process.env.LLM_MODEL?.trim();

  return {
    enabled: Boolean(apiBaseUrl && apiKey && model),
    apiBaseUrl,
    apiKey,
    model
  };
}

function localSummary(instruction: string, raw: string): string {
  return `步骤“${instruction}”执行完成，原始输出长度 ${raw.length}`;
}

async function requestOpenAiCompatibleCompletion(
  runtime: LlmRuntimeConfig,
  messages: OpenAiCompatibleMessage[],
  temperature: number
): Promise<OpenAiCompatibleChatResponse> {
  const response = await fetch(`${runtime.apiBaseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${runtime.apiKey}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      model: runtime.model,
      temperature,
      stream: false,
      messages
    })
  });

  if (!response.ok) {
    const text = await response.text();
    throw new Error(`llm api request failed: ${response.status} ${text}`);
  }

  return await response.json() as OpenAiCompatibleChatResponse;
}

function extractJsonObject(text: string): string {
  const fenced = text.match(/```json\s*([\s\S]*?)```/i);
  if (fenced?.[1]) return fenced[1].trim();

  let depth = 0;
  let start = -1;
  let inString = false;
  let escaped = false;

  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (char === "\\") {
      escaped = true;
      continue;
    }
    if (char === "\"") {
      inString = !inString;
      continue;
    }
    if (inString) {
      continue;
    }
    if (char === "{") {
      if (depth === 0) {
        start = index;
      }
      depth += 1;
      continue;
    }
    if (char === "}") {
      if (depth === 0) continue;
      depth -= 1;
      if (depth === 0 && start >= 0) {
        const candidate = text.slice(start, index + 1).trim();
        try {
          JSON.parse(candidate);
          return candidate;
        } catch {
          start = -1;
        }
      }
    }
  }
  throw new Error("no json object found in llm response");
}

function isBrowserAgentAction(value: unknown): value is BrowserAgentAction {
  if (!value || typeof value !== "object") return false;
  const type = (value as { type?: unknown }).type;
  return type === "navigate" || type === "back" || type === "forward" || type === "refresh" || type === "click" || type === "type" || type === "press" || type === "read" || type === "read_many" || type === "screenshot" || type === "wait" || type === "done" || type === "fail";
}

function buildSummaryMessages(instruction: string, raw: string): OpenAiCompatibleMessage[] {
  return [
    {
      role: "system",
      content: "你是一个浏览器自动化任务的结果总结器。请用简体中文给出一到两句精炼总结，突出关键信息，不要编造。"
    },
    {
      role: "user",
      content: `任务指令：${instruction}\n\n原始执行结果：\n${raw}`
    }
  ];
}

function buildAgentMessages(
  goal: string,
  snapshot: BrowserPageSnapshot,
  history: BrowserAgentHistoryItem[],
  step: number,
  maxSteps: number
): OpenAiCompatibleMessage[] {
  const historyText = history.length
    ? history.map((item) => `#${item.step}: ${item.note}`).join("\n")
    : "暂无历史动作。";

  const elements = snapshot.elements
    .slice(0, 20)
    .map((element) => JSON.stringify(element))
    .join("\n");
  return [
    {
      role: "system",
      content:
        "你是一个浏览器自动化 agent。你必须严格输出一个 JSON 对象，不能输出额外解释。可用动作：" +
        ' {"type":"navigate","url":"..."}' +
        ' {"type":"back"}' +
        ' {"type":"forward"}' +
        ' {"type":"refresh"}' +
        ' {"type":"click","selector":"..."}' +
        ' {"type":"type","selector":"...","text":"..."}' +
        ' {"type":"press","selector":"...","key":"Enter"}' +
        ' {"type":"read","selector":"...","field":"text"}' +
        ' {"type":"read","selector":"...","field":"attribute","attribute":"href"}' +
        ' {"type":"read_many","items":[{"selector":"#output","field":"text"},{"selector":"#name","field":"value"}]}' +
        ' {"type":"screenshot","fullPage":true}' +
        ' {"type":"wait","ms":1000}' +
        ' {"type":"done","result":"..."}' +
        ' {"type":"fail","reason":"..."}' +
        "。优先复用页面里给出的 selector，不要编造不可见元素。当目标要求截图、截图结果、保存截图时，必须在 done 之前执行 screenshot 动作。" +
        "如果页面标题或正文出现 Cloudflare、Turnstile、安全验证、Just a moment、请稍候、Ray ID 等特征，说明当前处于挑战页。" +
        "遇到挑战页时，优先短暂 wait 1-2 次；若仍未出现可交互元素，就执行 screenshot 并 done，明确说明被挑战页拦截。"
    },
    {
      role: "user",
      content:
        `目标: ${goal}\n` +
        `当前第 ${step} / ${maxSteps} 步\n` +
        `当前页面 URL: ${snapshot.url}\n` +
        `当前页面标题: ${snapshot.title}\n` +
        `当前页面文本:\n${snapshot.text}\n\n` +
        `可交互元素:\n${elements || "无"}\n\n` +
        `历史动作:\n${historyText}\n\n` +
        "现在输出下一步 JSON。"
    }
  ];
}

async function summarizeWithOpenAiCompatibleApi(
  runtime: LlmRuntimeConfig,
  instruction: string,
  raw: string
): Promise<string> {
  validateLlmRuntimeConfig(runtime);
  const payload = await requestOpenAiCompatibleCompletion(runtime, buildSummaryMessages(instruction, raw), 0);
  const content = payload.choices?.[0]?.message?.content?.trim();
  if (content) {
    return content;
  }

  return localSummary(instruction, raw);
}

export async function summarizeStepOutcome(instruction: string, raw: string): Promise<string> {
  const runtime = readLlmRuntimeConfig();
  if (!runtime.enabled) {
    return localSummary(instruction, raw);
  }

  try {
    return await summarizeWithOpenAiCompatibleApi(runtime, instruction, raw);
  } catch {
    return localSummary(instruction, raw);
  }
}

export async function planBrowserAgentAction(
  goal: string,
  snapshot: BrowserPageSnapshot,
  history: BrowserAgentHistoryItem[],
  step: number,
  maxSteps: number
): Promise<BrowserAgentAction> {
  const runtime = readLlmRuntimeConfig();
  if (!runtime.enabled) {
    throw new Error("llm api is not configured for browser agent");
  }
  validateLlmRuntimeConfig(runtime);

  const payload = await requestOpenAiCompatibleCompletion(
    runtime,
    buildAgentMessages(goal, snapshot, history, step, maxSteps),
    0
  );
  const content = payload.choices?.[0]?.message?.content?.trim();
  if (!content) {
    throw new Error("llm did not return agent action content");
  }

  const parsed = JSON.parse(extractJsonObject(content)) as unknown;
  if (!isBrowserAgentAction(parsed)) {
    throw new Error("llm returned invalid browser agent action");
  }

  return parsed;
}
