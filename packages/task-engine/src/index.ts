import { runBrowserInstruction } from "@liulanqi/browser-runtime";
import { summarizeStepOutcome } from "@liulanqi/llm-core";
import { logger } from "@liulanqi/logger";
import { planFromGoal } from "@liulanqi/planner";
import type { Task } from "@liulanqi/shared";
import type { TaskRepository } from "@liulanqi/db";
import { randomUUID } from "node:crypto";
export { BrowserAgentRunner, selectPreplannedAction } from "./agent-runner.js";
export type { BrowserAgentRunHooks, BrowserAgentRunResult, BrowserAgentStepRecord } from "./agent-runner.js";

export interface TaskEngineOptions {
  stepTimeoutMs?: number;
  stepMaxRetries?: number;
  runInstruction?: (instruction: string) => Promise<string>;
  summarize?: (instruction: string, raw: string) => Promise<string>;
  planner?: (goal: string) => { id: string; instruction: string }[];
}

export interface TaskEngineMetrics {
  enqueued: number;
  started: number;
  succeeded: number;
  failed: number;
  retried: number;
  timedOut: number;
}

function buildTask(
  goal: string,
  plannerFn: (goal: string) => { id: string; instruction: string }[],
  idempotencyKey?: string
): Task {
  const now = new Date();
  return {
    id: randomUUID(),
    goal,
    idempotencyKey,
    steps: plannerFn(goal),
    status: "queued",
    createdAt: now,
    updatedAt: now
  };
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${label} timeout after ${timeoutMs}ms`)), timeoutMs);
    promise
      .then((value) => {
        clearTimeout(timer as never);
        resolve(value);
      })
      .catch((error) => {
        clearTimeout(timer as never);
        reject(error);
      });
  });
}

export class TaskEngine {
  private readonly stepTimeoutMs: number;
  private readonly stepMaxRetries: number;
  private readonly instructionRunner: (instruction: string) => Promise<string>;
  private readonly summarizer: (instruction: string, raw: string) => Promise<string>;
  private readonly plannerFn: (goal: string) => { id: string; instruction: string }[];
  private readonly metrics: TaskEngineMetrics = {
    enqueued: 0,
    started: 0,
    succeeded: 0,
    failed: 0,
    retried: 0,
    timedOut: 0
  };

  constructor(
    private readonly repository: TaskRepository,
    options: TaskEngineOptions = {}
  ) {
    this.stepTimeoutMs = options.stepTimeoutMs ?? 3000;
    this.stepMaxRetries = options.stepMaxRetries ?? 2;
    this.instructionRunner = options.runInstruction ?? runBrowserInstruction;
    this.summarizer = options.summarize ?? summarizeStepOutcome;
    this.plannerFn = options.planner ?? planFromGoal;
  }

  getMetrics(): TaskEngineMetrics {
    return { ...this.metrics };
  }

  async enqueueTask(goal: string, idempotencyKey?: string): Promise<Task> {
    const task = buildTask(goal, this.plannerFn, idempotencyKey);
    await this.repository.createTask(task);
    this.metrics.enqueued += 1;
    logger.info("task enqueued", { taskId: task.id, goal });
    return task;
  }

  private async runStepWithRetry(instruction: string): Promise<string> {
    let attempt = 0;
    let lastError: unknown;

    while (attempt <= this.stepMaxRetries) {
      attempt += 1;
      try {
        return await withTimeout(this.instructionRunner(instruction), this.stepTimeoutMs, `step:${instruction}`);
      } catch (error) {
        lastError = error;
        if (attempt > 1) this.metrics.retried += 1;
        const message = String(error);
        if (message.includes("timeout")) this.metrics.timedOut += 1;
        logger.error("step execution failed", { instruction, attempt, error: message });
      }
    }

    throw lastError instanceof Error ? lastError : new Error(String(lastError));
  }

  async executeTask(task: Task): Promise<Task> {
    await this.repository.updateTaskStatus(task.id, "running");
    this.metrics.started += 1;
    logger.info("task started", { taskId: task.id });

    try {
      const summaries: string[] = [];
      for (const step of task.steps) {
        const raw = await this.runStepWithRetry(step.instruction);
        summaries.push(await this.summarizer(step.instruction, raw));
      }

      const result = summaries.join("\n");
      const updated = await this.repository.updateTaskStatus(task.id, "succeeded", { result });
      if (!updated) throw new Error("task disappeared from store");

      this.metrics.succeeded += 1;
      logger.info("task succeeded", { taskId: task.id });
      return { ...task, ...updated, steps: task.steps };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const failed = await this.repository.updateTaskStatus(task.id, "failed", { error: message });
      this.metrics.failed += 1;
      logger.error("task failed", { taskId: task.id, message });
      if (!failed) throw new Error("failed task missing from store");
      return { ...task, ...failed, steps: task.steps };
    }
  }

  async processOneQueuedTask(): Promise<Task | null> {
    const [first] = await this.repository.listQueuedTasks(1);
    if (!first) return null;

    if (!first.steps.length) {
      first.steps = this.plannerFn(first.goal);
    }
    return this.executeTask(first);
  }
}
