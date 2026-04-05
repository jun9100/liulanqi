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
import type { BrowserAgentAction, BrowserPageSnapshot } from "@liulanqi/shared";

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

        const action = await this.planner(goal, snapshot, history, step, this.maxSteps);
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
