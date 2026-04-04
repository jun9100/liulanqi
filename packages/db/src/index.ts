import { InMemoryTaskRepository } from "./memory-repository.js";
import { PrismaTaskRepository } from "./prisma-repository.js";
import type { TaskRepository } from "./repository.js";

export * from "./repository.js";
export * from "./memory-repository.js";
export * from "./prisma-repository.js";

export function createTaskRepository(provider = process.env.DB_PROVIDER ?? "memory"): TaskRepository {
  if (provider === "prisma") {
    return new PrismaTaskRepository();
  }
  return new InMemoryTaskRepository();
}
