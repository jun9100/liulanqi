import type { Task, TaskStatus } from "@liulanqi/shared";

export interface TaskRepository {
  createTask(task: Task): Promise<Task>;
  updateTaskStatus(id: string, status: TaskStatus, patch?: Partial<Task>): Promise<Task | undefined>;
  getTask(id: string): Promise<Task | undefined>;
  findByIdempotencyKey(key: string): Promise<Task | undefined>;
  listQueuedTasks(limit?: number): Promise<Task[]>;
  reset?(): Promise<void>;
}
