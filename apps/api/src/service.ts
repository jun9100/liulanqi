import type { BrowserAgentAction, BrowserPageSnapshot, Task } from "@liulanqi/shared";
import { createTaskRepository, type TaskRepository } from "@liulanqi/db";
import { BrowserAgentRunner, TaskEngine, type BrowserAgentRunHooks, type BrowserAgentStepRecord } from "@liulanqi/task-engine";
import { randomUUID } from "node:crypto";

export interface CreateTaskResult {
  task: Task;
  deduplicated: boolean;
}

export interface AgentRunResult {
  task: Task;
  steps: BrowserAgentStepRecord[];
  finalSnapshot: BrowserPageSnapshot;
}

export interface AgentTaskState extends AgentRunResult {
  status: Task["status"];
}

export interface AgentTaskEvent {
  at: Date;
  type: "step" | "observation" | "action_failed" | "completed" | "failed";
  step?: number;
  action?: BrowserAgentAction;
  message?: string;
}

export class TaskService {
  private readonly engine: TaskEngine;
  private readonly agentRunner: BrowserAgentRunner;
  private readonly agentRuns = new Map<string, { steps: BrowserAgentStepRecord[]; finalSnapshot?: BrowserPageSnapshot; events: AgentTaskEvent[] }>();

  constructor(
    private readonly repository: TaskRepository = createTaskRepository(),
    agentRunner: BrowserAgentRunner = new BrowserAgentRunner()
  ) {
    this.engine = new TaskEngine(repository);
    this.agentRunner = agentRunner;
  }

  async createTask(goal: string, idempotencyKey?: string): Promise<CreateTaskResult> {
    if (idempotencyKey) {
      const existing = await this.repository.findByIdempotencyKey(idempotencyKey);
      if (existing) {
        return { task: existing, deduplicated: true };
      }
    }

    const task = await this.engine.enqueueTask(goal, idempotencyKey);
    return { task, deduplicated: false };
  }

  async getTask(id: string): Promise<Task | undefined> {
    return this.repository.getTask(id);
  }

  getMetrics() {
    return this.engine.getMetrics();
  }

  private getAgentRuntime(id: string) {
    const existing = this.agentRuns.get(id);
    if (existing) return existing;
    const created = { steps: [], finalSnapshot: undefined as BrowserPageSnapshot | undefined, events: [] as AgentTaskEvent[] };
    this.agentRuns.set(id, created);
    return created;
  }

  private async findExistingAgentTask(idempotencyKey?: string): Promise<AgentTaskState | undefined> {
    if (!idempotencyKey) return undefined;
    const task = await this.repository.findByIdempotencyKey(idempotencyKey);
    if (!task) return undefined;
    return await this.getAgentTask(task.id);
  }

  private createAgentHooks(taskId: string): BrowserAgentRunHooks {
    return {
      onStep: async (record) => {
        const runtime = this.getAgentRuntime(taskId);
        runtime.steps = [...runtime.steps.filter((item) => item.step !== record.step), record];
        runtime.events.push({
          at: new Date(),
          type: "step",
          step: record.step,
          action: record.action
        });
      },
      onObservation: async (step, action, observation) => {
        const runtime = this.getAgentRuntime(taskId);
        runtime.steps = runtime.steps.map((item) => item.step === step ? { ...item, observation } : item);
        runtime.events.push({
          at: new Date(),
          type: "observation",
          step,
          action,
          message: observation
        });
      },
      onActionError: async (step, action, message) => {
        const runtime = this.getAgentRuntime(taskId);
        runtime.events.push({
          at: new Date(),
          type: "action_failed",
          step,
          action,
          message
        });
      },
      onComplete: async (result) => {
        const runtime = this.getAgentRuntime(taskId);
        runtime.finalSnapshot = result.finalSnapshot;
        runtime.steps = result.steps;
        runtime.events.push({
          at: new Date(),
          type: "completed",
          message: result.result
        });
      }
    };
  }

  private async executeAgentTask(task: Task): Promise<AgentRunResult> {
    try {
      const run = await this.agentRunner.run(task.goal, this.createAgentHooks(task.id));
      const updated = await this.repository.updateTaskStatus(task.id, "succeeded", {
        result: run.result
      });
      if (!updated) {
        throw new Error("agent task disappeared from store");
      }

      return {
        task: updated,
        steps: run.steps,
        finalSnapshot: run.finalSnapshot
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.getAgentRuntime(task.id).events.push({
        at: new Date(),
        type: "failed",
        message
      });
      await this.repository.updateTaskStatus(task.id, "failed", { error: message });
      throw error;
    }
  }

  private async createAgentTaskRecord(goal: string, idempotencyKey?: string): Promise<Task> {
    if (idempotencyKey) {
      const existing = await this.repository.findByIdempotencyKey(idempotencyKey);
      if (existing) {
        return existing;
      }
    }

    const now = new Date();
    return {
      id: randomUUID(),
      goal,
      idempotencyKey,
      steps: [{ id: "agent", instruction: goal }],
      status: "queued",
      createdAt: now,
      updatedAt: now
    };
  }

  async runAgent(goal: string, idempotencyKey?: string): Promise<AgentRunResult> {
    const existing = await this.findExistingAgentTask(idempotencyKey);
    if (existing?.status === "succeeded") {
      return {
        task: existing.task,
        steps: existing.steps,
        finalSnapshot: existing.finalSnapshot
      };
    }

    const task = await this.createAgentTaskRecord(goal, idempotencyKey);
    const running = task.status === "queued"
      ? await this.repository.createTask({ ...task, status: "running" })
      : await this.repository.updateTaskStatus(task.id, "running") ?? task;
    return await this.executeAgentTask({ ...running, status: "running" });
  }

  async enqueueAgentTask(goal: string, idempotencyKey?: string): Promise<Task> {
    const existing = await this.findExistingAgentTask(idempotencyKey);
    if (existing) {
      return existing.task;
    }

    const task = await this.createAgentTaskRecord(goal, idempotencyKey);
    const created = await this.repository.createTask(task);
    void (async () => {
      const running = await this.repository.updateTaskStatus(created.id, "running");
      if (!running) return;
      await this.executeAgentTask(running).catch(() => undefined);
    })();
    return created;
  }

  async getAgentTask(id: string): Promise<AgentTaskState | undefined> {
    const task = await this.repository.getTask(id);
    if (!task) return undefined;
    const details = this.getAgentRuntime(id);
    return {
      task,
      steps: details.steps,
      finalSnapshot: details.finalSnapshot ?? {
        url: "",
        title: "",
        text: "",
        elements: []
      },
      status: task.status
    };
  }

  async getAgentTaskEvents(id: string): Promise<AgentTaskEvent[] | undefined> {
    const task = await this.repository.getTask(id);
    if (!task) return undefined;
    return [...this.getAgentRuntime(id).events];
  }
}
