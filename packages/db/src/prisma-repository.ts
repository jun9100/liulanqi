import type { Task, TaskStatus } from "@liulanqi/shared";
import type { TaskRepository } from "./repository.js";

type PrismaTaskRecord = {
  id: string;
  goal: string;
  idempotencyKey: string | null;
  status: TaskStatus;
  result: string | null;
  error: string | null;
  createdAt: Date;
  updatedAt: Date;
};

type PrismaClientLike = {
  task: {
    create(args: { data: PrismaTaskRecord }): Promise<PrismaTaskRecord>;
    update(args: { where: { id: string }; data: Partial<PrismaTaskRecord> }): Promise<PrismaTaskRecord>;
    findUnique(args: { where: { id: string } }): Promise<PrismaTaskRecord | null>;
    findFirst(args: { where: { idempotencyKey: string } }): Promise<PrismaTaskRecord | null>;
    findMany(args: { where: { status: TaskStatus }; take: number; orderBy: { createdAt: "asc" } }): Promise<PrismaTaskRecord[]>;
  };
};

async function getPrismaClient(): Promise<PrismaClientLike> {
  const module = await import("@prisma/client");
  const PrismaClient = (module as { PrismaClient: new () => PrismaClientLike }).PrismaClient;
  return new PrismaClient();
}

function toTask(record: PrismaTaskRecord): Task {
  return {
    id: record.id,
    goal: record.goal,
    idempotencyKey: record.idempotencyKey ?? undefined,
    status: record.status,
    result: record.result ?? undefined,
    error: record.error ?? undefined,
    steps: [],
    createdAt: record.createdAt,
    updatedAt: record.updatedAt
  };
}

export class PrismaTaskRepository implements TaskRepository {
  private readonly clientPromise = getPrismaClient();

  async createTask(task: Task): Promise<Task> {
    const client = await this.clientPromise;
    const created = await client.task.create({
      data: {
        id: task.id,
        goal: task.goal,
        idempotencyKey: task.idempotencyKey ?? null,
        status: task.status,
        result: task.result ?? null,
        error: task.error ?? null,
        createdAt: task.createdAt,
        updatedAt: task.updatedAt
      }
    });
    return { ...task, ...toTask(created), steps: task.steps };
  }

  async updateTaskStatus(id: string, status: TaskStatus, patch?: Partial<Task>): Promise<Task | undefined> {
    const client = await this.clientPromise;
    try {
      const updated = await client.task.update({
        where: { id },
        data: {
          status,
          result: patch?.result ?? null,
          error: patch?.error ?? null,
          updatedAt: new Date()
        }
      });
      return toTask(updated);
    } catch {
      return undefined;
    }
  }

  async getTask(id: string): Promise<Task | undefined> {
    const client = await this.clientPromise;
    const found = await client.task.findUnique({ where: { id } });
    return found ? toTask(found) : undefined;
  }

  async findByIdempotencyKey(key: string): Promise<Task | undefined> {
    const client = await this.clientPromise;
    const found = await client.task.findFirst({ where: { idempotencyKey: key } });
    return found ? toTask(found) : undefined;
  }

  async listQueuedTasks(limit = 1): Promise<Task[]> {
    const client = await this.clientPromise;
    const rows = await client.task.findMany({ where: { status: "queued" }, take: limit, orderBy: { createdAt: "asc" } });
    return rows.map(toTask);
  }
}
