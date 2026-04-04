import type { Task } from "@liulanqi/shared";
import { createTaskRepository, type TaskRepository } from "@liulanqi/db";
import { TaskEngine } from "@liulanqi/task-engine";

export interface CreateTaskResult {
  task: Task;
  deduplicated: boolean;
}

export class TaskService {
  private readonly engine: TaskEngine;

  constructor(private readonly repository: TaskRepository = createTaskRepository()) {
    this.engine = new TaskEngine(repository);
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
}
