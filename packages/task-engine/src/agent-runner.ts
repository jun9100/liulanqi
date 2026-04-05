import {
  captureScreenshotSession,
  clickSession,
  closeSession,
  createSession,
  goBackSession,
  goForwardSession,
  navigateSession,
  pressSession,
  readFromSession,
  readManyFromSession,
  refreshSession,
  snapshotSession,
  typeIntoSession
} from "@liulanqi/browser-runtime";
import { planBrowserAgentAction, type BrowserAgentHistoryItem } from "@liulanqi/llm-core";
import { mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { BrowserAgentAction, BrowserPageElement, BrowserPageSnapshot } from "@liulanqi/shared";

export interface BrowserAgentStepRecord {
  step: number;
  action: BrowserAgentAction;
  snapshot: BrowserPageSnapshot;
  observation?: string;
}

export interface BrowserAgentRunResult {
  sessionId: string;
  result: string;
  steps: BrowserAgentStepRecord[];
  finalSnapshot: BrowserPageSnapshot;
}

export interface BrowserAgentRunnerOptions {
  maxSteps?: number;
  maxActionFailures?: number;
  planner?: (
    goal: string,
    snapshot: BrowserPageSnapshot,
    history: BrowserAgentHistoryItem[],
    step: number,
    maxSteps: number
  ) => Promise<BrowserAgentAction>;
}

export interface BrowserAgentRunHooks {
  onStep?: (record: BrowserAgentStepRecord) => void | Promise<void>;
  onObservation?: (step: number, action: BrowserAgentAction, observation: string) => void | Promise<void>;
  onActionError?: (step: number, action: BrowserAgentAction, message: string) => void | Promise<void>;
  onComplete?: (result: BrowserAgentRunResult) => void | Promise<void>;
}

function historyNote(action: BrowserAgentAction): string {
  switch (action.type) {
    case "navigate":
      return `navigate to ${action.url}`;
    case "back":
      return "go back";
    case "forward":
      return "go forward";
    case "refresh":
      return "refresh page";
    case "click":
      return `click ${action.selector}`;
    case "type":
      return `type into ${action.selector}: ${action.text}`;
    case "press":
      return `press ${action.key} on ${action.selector}`;
    case "read":
      return `read ${action.field} from ${action.selector}`;
    case "read_many":
      return `read many values from ${action.items.map((item) => item.selector).join(", ")}`;
    case "screenshot":
      return `take screenshot${action.fullPage ? " (full page)" : ""}`;
    case "wait":
      return `wait ${action.ms}ms`;
    case "done":
      return `done: ${action.result}`;
    case "fail":
      return `fail: ${action.reason}`;
  }
}

async function sleep(ms: number): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, ms));
}

async function saveScreenshotArtifact(sessionId: string, step: number, bytes: Uint8Array): Promise<string> {
  const outputDir = join(tmpdir(), "liulanqi-agent-screenshots");
  await mkdir(outputDir, { recursive: true });
  const filePath = join(outputDir, `${sessionId}-step-${step}.png`);
  await writeFile(filePath, Buffer.from(bytes).toString("base64"), "base64");
  return filePath;
}

function normalizeText(value: string | undefined): string {
  return (value ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}

function hasCookieBanner(snapshot: BrowserPageSnapshot): boolean {
  const combined = normalizeText(snapshot.text);
  if (
    combined.includes("cookie") ||
    combined.includes("cookies") ||
    combined.includes("cookie 首选项") ||
    combined.includes("我们使用 cookie") ||
    combined.includes("cookie 政策") ||
    combined.includes("cookie settings")
  ) {
    return true;
  }
  return snapshot.elements.some((element) => {
    const text = normalizeText(element.text);
    const label = normalizeText(element.ariaLabel);
    return text.includes("cookie") || label.includes("cookie");
  });
}

function elementText(element: BrowserPageElement): string {
  return normalizeText(element.text || element.ariaLabel || element.placeholder);
}

function findCookieButton(snapshot: BrowserPageSnapshot, texts: string[]): BrowserPageElement | undefined {
  return snapshot.elements.find((element) => {
    if (element.tagName !== "button" && element.tagName !== "div") return false;
    const text = elementText(element);
    return texts.some((candidate) => text === normalizeText(candidate) || text.includes(normalizeText(candidate)));
  });
}

function extractEmailFromGoal(goal: string): string | undefined {
  const match = goal.match(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i);
  return match?.[0];
}

function extractPasswordFromGoal(goal: string): string | undefined {
  const explicit = goal.match(/(?:密码(?:是|为)?|password(?: is|:)?)[^A-Za-z0-9]*([A-Za-z0-9!@#$%^&*()_\-+=]{6,})/i);
  if (explicit?.[1]) return explicit[1];
  const fallback = goal.match(/\b[A-Za-z0-9!@#$%^&*()_\-+=]{6,}\b/g);
  return fallback?.find((value) => /\d/.test(value));
}

function hasAttemptedType(history: BrowserAgentHistoryItem[], selector: string, text: string): boolean {
  return history.some((item) => item.action?.type === "type" && item.action.selector === selector && item.action.text === text);
}

function hasAttemptedClick(history: BrowserAgentHistoryItem[], selector: string): boolean {
  return history.some((item) => item.action?.type === "click" && item.action.selector === selector);
}

export function selectPreplannedAction(
  goal: string,
  snapshot: BrowserPageSnapshot,
  history: BrowserAgentHistoryItem[]
): BrowserAgentAction | undefined {
  const email = extractEmailFromGoal(goal);
  const password = extractPasswordFromGoal(goal);

  const emailField = snapshot.elements.find((element) => {
    if (element.tagName !== "input") return false;
    const selector = normalizeText(element.selector);
    const placeholder = normalizeText(element.placeholder);
    const label = normalizeText(element.ariaLabel);
    return element.type === "email" || selector.includes("email") || placeholder.includes("电子邮件") || placeholder.includes("email") || label.includes("电子邮件") || label.includes("email");
  });
  if (email && emailField && !hasAttemptedType(history, emailField.selector, email)) {
    return { type: "type", selector: emailField.selector, text: email };
  }

  const passwordField = snapshot.elements.find((element) => {
    if (element.tagName !== "input") return false;
    const selector = normalizeText(element.selector);
    const placeholder = normalizeText(element.placeholder);
    const label = normalizeText(element.ariaLabel);
    return element.type === "password" || selector.includes("password") || placeholder.includes("密码") || placeholder.includes("password") || label.includes("密码") || label.includes("password");
  });
  if (password && passwordField && !hasAttemptedType(history, passwordField.selector, password)) {
    return { type: "type", selector: passwordField.selector, text: password };
  }

  const continueButton = snapshot.elements.find((element) => {
    if (element.tagName !== "button" && element.tagName !== "a") return false;
    const text = elementText(element);
    return [
      "继续",
      "注册",
      "创建账户",
      "免费注册",
      "sign up",
      "continue",
      "create account"
    ].some((candidate) => text === normalizeText(candidate) || text.includes(normalizeText(candidate)));
  });
  if (continueButton && !hasAttemptedClick(history, continueButton.selector)) {
    return { type: "click", selector: continueButton.selector };
  }

  if (hasCookieBanner(snapshot)) {
    const reject = findCookieButton(snapshot, ["拒绝非必需", "拒绝全部", "reject non-essential", "reject all", "only necessary", "only essential"]);
    if (reject && !hasAttemptedClick(history, reject.selector)) {
      return { type: "click", selector: reject.selector };
    }

    const accept = findCookieButton(snapshot, ["全部接受", "接受全部", "accept all"]);
    if (accept && !hasAttemptedClick(history, accept.selector)) {
      return { type: "click", selector: accept.selector };
    }

    const close = snapshot.elements.find((element) => normalizeText(element.ariaLabel) === "关闭" || normalizeText(element.ariaLabel) === "close");
    if (close && !hasAttemptedClick(history, close.selector)) {
      return { type: "click", selector: close.selector };
    }
  }

  return undefined;
}

export class BrowserAgentRunner {
  private readonly maxSteps: number;
  private readonly planner: (
    goal: string,
    snapshot: BrowserPageSnapshot,
    history: BrowserAgentHistoryItem[],
    step: number,
    maxSteps: number
  ) => Promise<BrowserAgentAction>;
  private readonly maxActionFailures: number;

  constructor(options: BrowserAgentRunnerOptions = {}) {
    this.maxSteps = options.maxSteps ?? 8;
    this.maxActionFailures = options.maxActionFailures ?? 3;
    this.planner = options.planner ?? planBrowserAgentAction;
  }

  async run(goal: string, hooks: BrowserAgentRunHooks = {}): Promise<BrowserAgentRunResult> {
    const session = await createSession();
    const steps: BrowserAgentStepRecord[] = [];
    const history: BrowserAgentHistoryItem[] = [];
    let failures = 0;

    try {
      for (let step = 1; step <= this.maxSteps; step += 1) {
        const snapshot = await snapshotSession(session.id);
        if (!snapshot) {
          throw new Error("browser agent snapshot unavailable");
        }

        const action = selectPreplannedAction(goal, snapshot, history) ?? await this.planner(goal, snapshot, history, step, this.maxSteps);
        steps.push({ step, action, snapshot });
        history.push({ step, action, note: historyNote(action) });
        await hooks.onStep?.(steps[steps.length - 1]);

        try {
          switch (action.type) {
            case "navigate": {
              const next = await navigateSession(session.id, action.url);
              if (!next) throw new Error(`navigate failed: ${action.url}`);
              break;
            }
            case "back": {
              const ok = await goBackSession(session.id);
              if (!ok) throw new Error("back failed");
              break;
            }
            case "forward": {
              const ok = await goForwardSession(session.id);
              if (!ok) throw new Error("forward failed");
              break;
            }
            case "refresh": {
              const ok = await refreshSession(session.id);
              if (!ok) throw new Error("refresh failed");
              break;
            }
            case "click": {
              const ok = await clickSession(session.id, action.selector);
              if (!ok) throw new Error(`click failed: ${action.selector}`);
              break;
            }
            case "type": {
              const ok = await typeIntoSession(session.id, action.selector, action.text);
              if (!ok) throw new Error(`type failed: ${action.selector}`);
              break;
            }
            case "press": {
              const ok = await pressSession(session.id, action.selector, action.key);
              if (!ok) throw new Error(`press failed: ${action.selector}`);
              break;
            }
            case "read": {
              const value = await readFromSession(session.id, action.selector, action.field, action.attribute);
              if (value === undefined) throw new Error(`read failed: ${action.selector}`);
              steps[steps.length - 1] = { ...steps[steps.length - 1], observation: value };
              await hooks.onObservation?.(step, action, value);
              history.push({
                step,
                note: `read result from ${action.selector}: ${value}`
              });
              break;
            }
            case "read_many": {
              const values = await readManyFromSession(session.id, action.items);
              const observation = JSON.stringify(values);
              steps[steps.length - 1] = { ...steps[steps.length - 1], observation };
              await hooks.onObservation?.(step, action, observation);
              history.push({
                step,
                note: `read many result: ${observation}`
              });
              break;
            }
            case "screenshot": {
              const bytes = await captureScreenshotSession(session.id, { fullPage: action.fullPage });
              if (!bytes) throw new Error("screenshot failed");
              const observation = await saveScreenshotArtifact(session.id, step, bytes);
              steps[steps.length - 1] = { ...steps[steps.length - 1], observation };
              await hooks.onObservation?.(step, action, observation);
              history.push({
                step,
                note: `screenshot saved to ${observation}`
              });
              break;
            }
            case "wait": {
              await sleep(Math.max(0, Math.min(action.ms, 10000)));
              break;
            }
            case "done": {
              const finalSnapshot = await snapshotSession(session.id);
              if (!finalSnapshot) throw new Error("browser agent final snapshot unavailable");
              const result = {
                sessionId: session.id,
                result: action.result,
                steps,
                finalSnapshot
              };
              await hooks.onComplete?.(result);
              return result;
            }
            case "fail":
              throw new Error(action.reason);
          }
        } catch (error) {
          failures += 1;
          const message = error instanceof Error ? error.message : String(error);
          await hooks.onActionError?.(step, action, message);
          history.push({
            step,
            note: `action failed: ${message}`
          });
          if (failures >= this.maxActionFailures) {
            throw new Error(`browser agent exceeded action failures: ${message}`);
          }
        }
      }

      throw new Error(`browser agent exceeded max steps: ${this.maxSteps}`);
    } finally {
      await closeSession(session.id).catch(() => undefined);
    }
  }
}
