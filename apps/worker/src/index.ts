import { config } from "@liulanqi/config";
import { createTaskRepository } from "@liulanqi/db";
import { logger } from "@liulanqi/logger";
import { TaskEngine } from "@liulanqi/task-engine";

const engine = new TaskEngine(createTaskRepository());

logger.info("worker started", { pollMs: config.workerPollMs });

setInterval(async () => {
  const result = await engine.processOneQueuedTask();
  if (result) {
    logger.info("worker processed one task", { taskId: result.id, status: result.status });
  }
}, config.workerPollMs);
