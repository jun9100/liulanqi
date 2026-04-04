import type { Task, TaskStatus } from "@liulanqi/shared";
import type { TaskRepository } from "./repository.js";

export class InMemoryTaskRepository implements TaskRepository {
  private readonly taskStore = new Map<string, Task>();

  async createTask(task: Task): Promise<Task> {
    this.taskStore.set(task.id, task);
    return task;
  }

  async updateTaskStatus(id: string, status: TaskStatus, patch?: Partial<Task>): Promise<Task | undefined> {
    const current = this.taskStore.get(id);
    if (!current) return undefined;

    const next: Task = { ...current, ...patch, status, updatedAt: new Date() };
    this.taskStore.set(id, next);
    return next;
  }

  async getTask(id: string): Promise<Task | undefined> {
    return this.taskStore.get(id);
  }

  async findByIdempotencyKey(key: string): Promise<Task | undefined> {
    return [...this.taskStore.values()].find((task) => task.idempotencyKey === key);
  }

  async listQueuedTasks(limit = 1): Promise<Task[]> {
    return [...this.taskStore.values()].filter((task) => task.status === "queued").slice(0, limit);
  }

  async reset(): Promise<void> {
    this.taskStore.clear();
  }
}
