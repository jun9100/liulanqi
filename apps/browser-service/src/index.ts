import { createServer, type IncomingMessage } from "node:http";
import { createBrowserRuntime } from "@liulanqi/browser-runtime";
import { config } from "@liulanqi/config";
import { logger } from "@liulanqi/logger";
import { BrowserSessionManager } from "./session-manager.js";
import { InMemoryPlaywrightWorkerPool } from "./playwright-worker.js";
import { SessionRecordingStore } from "./recording.js";

const runtime = createBrowserRuntime({
  provider: "mock",
  sessionTtlMs: config.browserSessionTtlMs,
  maxConcurrentSessions: config.browserMaxSessions
});

const manager = new BrowserSessionManager(
  runtime,
  new InMemoryPlaywrightWorkerPool(),
  new SessionRecordingStore(),
  Number(process.env.BROWSER_CDP_TOKEN_TTL_MS ?? 60000),
  Number(process.env.BROWSER_CDP_MAX_MESSAGES ?? 200)
);

type JsonResponse = { statusCode: number; setHeader(name: string, value: string): void; end(data?: string): void };

class RequestError extends Error {
  constructor(public readonly statusCode: number, message: string) {
    super(message);
  }
}

function getSegments(url: string | undefined): string[] {
  return (url ?? "").split("?")[0].split("/").filter(Boolean);
}

function getQuery(url: string | undefined): URLSearchParams {
  const raw = url ?? "/";
  const path = raw.startsWith("http") ? raw : `http://localhost${raw}`;
  return new URL(path).searchParams;
}

function sendJson(res: JsonResponse, status: number, payload: unknown): void {
  res.statusCode = status;
  res.setHeader("content-type", "application/json; charset=utf-8");
  if (payload === null) {
    res.end();
    return;
  }
  res.end(JSON.stringify(payload));
}

async function readJsonBody(req: IncomingMessage, maxBytes = 64 * 1024): Promise<unknown> {
  const chunks: Uint8Array[] = [];
  let total = 0;
  for await (const chunk of req) {
    const bytes = typeof chunk === "string" ? Buffer.from(chunk) : chunk;
    total += bytes.length;
    if (total > maxBytes) {
      throw new RequestError(413, "payload too large");
    }
    chunks.push(bytes);
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new RequestError(400, "invalid json body");
  }
}

function isAuthorized(req: IncomingMessage): boolean {
  const required = config.browserServiceAccessToken;
  if (!required) return true;
  return req.headers?.authorization === `Bearer ${required}`;
}

const server = createServer(async (req, res) => {
  const response = res as unknown as JsonResponse;
  try {
    if (!isAuthorized(req)) return sendJson(response, 401, { message: "unauthorized" });

    if (req.url === "/health" && req.method === "GET") {
      return sendJson(response, 200, { ok: true, service: "browser-service" });
    }

    const segments = getSegments(req.url);
    if (req.url === "/sessions" && req.method === "POST") {
      const created = await manager.createSession();
      return sendJson(response, 201, { ...created.session, workerId: created.workerId, debugEndpoint: created.debugEndpoint });
    }
    if (req.url === "/sessions" && req.method === "GET") {
      return sendJson(response, 200, await manager.listSessions());
    }
    if (req.url === "/sessions/stats" && req.method === "GET") {
      return sendJson(response, 200, await manager.getStats());
    }

    const sessionId = segments[0] === "sessions" ? segments[1] : undefined;
    if (!sessionId) return sendJson(response, 404, { message: "not found" });

    if (segments.length === 2 && req.method === "GET") {
      const session = await manager.getSession(sessionId);
      return sendJson(response, session ? 200 : 404, session ?? { message: "session not found" });
    }
    if (segments.length === 2 && req.method === "DELETE") {
      const deleted = await manager.closeSession(sessionId);
      return sendJson(response, deleted ? 204 : 404, deleted ? null : { message: "session not found" });
    }

    if (segments.length === 3 && segments[2] === "navigate" && req.method === "POST") {
      const body = (await readJsonBody(req)) as { url?: string };
      if (!body.url?.trim()) return sendJson(response, 400, { message: "url is required" });
      const session = await manager.navigate(sessionId, body.url);
      return sendJson(response, session ? 200 : 404, session ?? { message: "session not found" });
    }

    if (segments.length === 3 && segments[2] === "extract" && req.method === "POST") {
      const body = (await readJsonBody(req)) as { instruction?: string };
      if (!body.instruction?.trim()) return sendJson(response, 400, { message: "instruction is required" });
      const data = await manager.extract(sessionId, body.instruction);
      return sendJson(response, data ? 200 : 404, data ? { data } : { message: "session not found" });
    }

    if (segments.length === 3 && segments[2] === "heartbeat" && req.method === "POST") {
      const session = await manager.heartbeat(sessionId);
      return sendJson(response, session ? 200 : 404, session ?? { message: "session not found" });
    }

    if (segments.length === 3 && segments[2] === "events" && req.method === "GET") {
      return sendJson(response, 200, await manager.listSessionEvents(sessionId));
    }

    if (segments.length === 3 && segments[2] === "connect" && req.method === "POST") {
      const channel = await manager.openCdpChannel(sessionId);
      return sendJson(response, channel ? 200 : 404, channel ?? { message: "session not found" });
    }

    if (segments.length === 3 && segments[2] === "trace" && req.method === "GET") {
      return sendJson(response, 200, manager.listTrace(sessionId));
    }

    if (segments.length === 3 && segments[2] === "replay" && req.method === "GET") {
      return sendJson(response, 200, await manager.getReplayTimeline(sessionId));
    }

    if (segments.length === 3 && segments[2] === "debug" && req.method === "GET") {
      return sendJson(response, 200, manager.getDebugSnapshot(sessionId));
    }

    if (segments.length === 3 && segments[2] === "video" && req.method === "GET") {
      return sendJson(response, 200, {
        sessionId,
        format: "mp4",
        segments: manager.listVideoSegments(sessionId)
      });
    }

    if (segments.length === 4 && segments[2] === "cdp" && segments[3] === "channels" && req.method === "GET") {
      return sendJson(response, 200, manager.listCdpChannels(sessionId));
    }


    if (segments.length === 4 && segments[2] === "cdp" && segments[3] === "messages" && req.method === "GET") {
      return sendJson(response, 200, manager.listCdpMessages(sessionId));
    }

    if (segments.length === 4 && segments[2] === "cdp" && segments[3] === "messages" && req.method === "POST") {
      const body = (await readJsonBody(req)) as { payload?: string };
      if (!body.payload?.trim()) return sendJson(response, 400, { message: "payload is required" });
      const accepted = manager.publishCdpMessage(sessionId, body.payload);
      return sendJson(response, accepted ? 202 : 409, accepted ? { accepted: true } : { message: "no active cdp channel" });
    }

    if (segments.length === 3 && segments[2] === "cdp" && req.method === "GET") {
      return sendJson(response, 426, {
        message: "use websocket upgrade for this endpoint",
        hint: "send Upgrade: websocket with cdp token"
      });
    }

    return sendJson(response, 404, { message: "not found" });
  } catch (error) {
    if (error instanceof RequestError) {
      return sendJson(response, error.statusCode, { message: error.message });
    }

    logger.error("browser service request failed", {
      message: error instanceof Error ? error.message : String(error)
    });
    return sendJson(response, 500, { message: "internal error" });
  }
});

const upgradeServer = server as unknown as {
  on(event: "upgrade", listener: (req: IncomingMessage, socket: { write(data: string): void; end(): void }) => void): void;
};

upgradeServer.on("upgrade", (req, socket) => {
  const segments = getSegments(req.url);
  const sessionId = segments[0] === "sessions" ? segments[1] : undefined;
  const isCdpRoute = Boolean(sessionId && segments.length === 3 && segments[2] === "cdp");
  if (!isCdpRoute) {
    socket.write("HTTP/1.1 404 Not Found\r\n\r\n");
    socket.end();
    return;
  }

  if (!isAuthorized(req)) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    socket.end();
    return;
  }

  const token = getQuery(req.url).get("token") ?? undefined;
  const channel = manager.consumeCdpToken(sessionId as string, token);
  if (!channel) {
    socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
    socket.end();
    return;
  }

  socket.write(
    "HTTP/1.1 101 Switching Protocols\r\n" +
      "Upgrade: websocket\r\n" +
      "Connection: Upgrade\r\n" +
      "\r\n"
  );

});

const sweepIntervalMs = Number(process.env.BROWSER_CHANNEL_SWEEP_MS ?? 30000);
setInterval(() => {
  const removed = manager.sweepExpiredChannels();
  if (removed > 0) {
    logger.info("browser service swept expired cdp channels", { removed });
  }
}, sweepIntervalMs);

const port = Number(process.env.BROWSER_SERVICE_PORT ?? 8787);
server.listen(port, () => {
  logger.info("browser service started", { port });
});
