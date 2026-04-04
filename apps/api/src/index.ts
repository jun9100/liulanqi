import { createServer } from "node:http";
import {
  closeSession,
  createSession,
  extractFromSession,
  getRuntimeStats,
  getSession,
  heartbeatSession,
  listSessionEvents,
  listSessions,
  navigateSession
} from "@liulanqi/browser-runtime";
import { logger } from "@liulanqi/logger";
import {
  assertSessionAccess,
  assertSessionQuota,
  authenticate,
  canAccessSession,
  getAuditLogs,
  onSessionClosed,
  onSessionCreated
} from "./auth.js";
import { handleApiError, HttpError, readJsonBody, sendJson } from "./http.js";
import { TaskService } from "./service.js";
import { config } from "@liulanqi/config";

const service = new TaskService();

function getSegments(url: string | undefined): string[] {
  return (url ?? "").split("/").filter(Boolean);
}

function getEntityId(segments: string[], entity: string): string | undefined {
  if (segments[0] !== entity) return undefined;
  return segments[1];
}

const server = createServer(async (req, res) => {
  try {
    const segments = getSegments(req.url);

    if (req.url === "/health" && req.method === "GET") {
      sendJson(res, 200, { ok: true });
      return;
    }

    const apiKey = authenticate(req);

    if (req.url === "/metrics" && req.method === "GET") {
      sendJson(res, 200, service.getMetrics());
      return;
    }

    if (req.url === "/audit" && req.method === "GET") {
      sendJson(res, 200, getAuditLogs());
      return;
    }

    if (req.url === "/tasks" && req.method === "POST") {
      const body = (await readJsonBody(req)) as { goal?: string; idempotencyKey?: string };
      if (!body.goal?.trim()) {
        throw new HttpError(400, "goal is required");
      }

      const { task, deduplicated } = await service.createTask(body.goal, body.idempotencyKey?.trim() || undefined);
      sendJson(res, deduplicated ? 200 : 202, {
        taskId: task.id,
        status: task.status,
        deduplicated
      });
      return;
    }

    const taskId = getEntityId(segments, "tasks");
    if (taskId && req.method === "GET") {
      const task = await service.getTask(taskId);
      if (!task) throw new HttpError(404, "task not found");
      sendJson(res, 200, task);
      return;
    }

    if (req.url === "/sessions/stats" && req.method === "GET") {
      sendJson(res, 200, await getRuntimeStats());
      return;
    }

    if (req.url === "/sessions" && req.method === "GET") {
      const sessions = await listSessions();
      const scoped = sessions.filter((session) => canAccessSession(apiKey, session.id));
      sendJson(res, 200, scoped);
      return;
    }

    if (req.url === "/sessions" && req.method === "POST") {
      assertSessionQuota(apiKey);
      try {
        const session = await createSession();
        onSessionCreated(apiKey, session.id);
        sendJson(res, 201, session);
        return;
      } catch (error) {
        if (error instanceof Error && error.message.startsWith("session capacity reached")) {
          throw new HttpError(429, error.message);
        }
        throw error;
      }
    }

    const sessionId = getEntityId(segments, "sessions");
    if (sessionId && segments.length === 3 && segments[2] === "navigate" && req.method === "POST") {
      assertSessionAccess(apiKey, sessionId);
      const body = (await readJsonBody(req)) as { url?: string };
      if (!body.url?.trim()) throw new HttpError(400, "url is required");

      const session = await navigateSession(sessionId, body.url);
      if (!session) throw new HttpError(404, "session not found");
      sendJson(res, 200, session);
      return;
    }

    if (sessionId && segments.length === 3 && segments[2] === "extract" && req.method === "POST") {
      assertSessionAccess(apiKey, sessionId);
      const body = (await readJsonBody(req)) as { instruction?: string };
      if (!body.instruction?.trim()) throw new HttpError(400, "instruction is required");

      const extracted = await extractFromSession(sessionId, body.instruction);
      if (!extracted) throw new HttpError(404, "session not found");
      sendJson(res, 200, { data: extracted });
      return;
    }

    if (sessionId && segments.length === 3 && segments[2] === "events" && req.method === "GET") {
      assertSessionAccess(apiKey, sessionId);
      const events = await listSessionEvents(sessionId);
      sendJson(res, 200, events);
      return;
    }

    if (sessionId && segments.length === 3 && segments[2] === "heartbeat" && req.method === "POST") {
      assertSessionAccess(apiKey, sessionId);
      const session = await heartbeatSession(sessionId);
      if (!session) throw new HttpError(404, "session not found");
      sendJson(res, 200, session);
      return;
    }

    if (sessionId && segments.length === 2 && req.method === "GET") {
      assertSessionAccess(apiKey, sessionId);
      const session = await getSession(sessionId);
      if (!session) throw new HttpError(404, "session not found");
      sendJson(res, 200, session);
      return;
    }

    if (sessionId && segments.length === 2 && req.method === "DELETE") {
      assertSessionAccess(apiKey, sessionId);
      const deleted = await closeSession(sessionId);
      if (!deleted) throw new HttpError(404, "session not found");
      onSessionClosed(sessionId);
      sendJson(res, 204, null);
      return;
    }

    throw new HttpError(404, "not found");
  } catch (error) {
    handleApiError(res, error);
  }
});

server.listen(config.port, () => {
  logger.info("api server started", { port: config.port });
});
