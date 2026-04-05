import { createServer, type IncomingMessage } from "node:http";
import { createBrowserRuntime } from "@liulanqi/browser-runtime";
import { config } from "@liulanqi/config";
import { logger } from "@liulanqi/logger";
import { WebSocket, WebSocketServer } from "ws";
import { BrowserbaseCompatService, BrowserbaseContextStore } from "./browserbase.js";
import { BrowserSessionManager } from "./session-manager.js";
import { InMemoryPlaywrightWorkerPool, LocalPlaywrightWorkerPool } from "./playwright-worker.js";
import { SessionRecordingStore } from "./recording.js";

const runtime = createBrowserRuntime({
  provider: "mock",
  sessionTtlMs: config.browserSessionTtlMs,
  maxConcurrentSessions: config.browserMaxSessions
});

const workers = config.browserServiceRuntime === "local"
  ? new LocalPlaywrightWorkerPool({
      executablePath: config.browserExecutablePath,
      headless: config.browserHeadless,
      launchTimeoutMs: config.browserLaunchTimeoutMs,
      patchMouseScreenXY: config.browserPatchMouseScreenXY
    })
  : new InMemoryPlaywrightWorkerPool();

const browserbaseContexts = new BrowserbaseContextStore(config.browserbaseDataDir);
const browserbaseReady = browserbaseContexts.init();

const manager = new BrowserSessionManager(
  runtime,
  workers,
  new SessionRecordingStore(),
  Number(process.env.BROWSER_CDP_TOKEN_TTL_MS ?? 60000),
  Number(process.env.BROWSER_CDP_MAX_MESSAGES ?? 200)
);

const browserbase = new BrowserbaseCompatService(
  manager,
  browserbaseContexts,
  config.browserbaseProjectId,
  config.browserSessionTtlMs,
  config.browserbaseDataDir
);

type JsonResponse = { statusCode: number; setHeader(name: string, value: string): void; end(data?: string | Uint8Array): void };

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

function sendBinary(res: JsonResponse, status: number, contentType: string, payload: Uint8Array, fileName?: string): void {
  res.statusCode = status;
  res.setHeader("content-type", contentType);
  if (fileName) {
    res.setHeader("content-disposition", `attachment; filename="${fileName}"`);
  }
  res.end(payload);
}

function sendHtml(res: JsonResponse, status: number, html: string): void {
  res.statusCode = status;
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end(html);
}

async function readRawBody(req: IncomingMessage, maxBytes = 10 * 1024 * 1024): Promise<Uint8Array> {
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
  return Buffer.concat(chunks);
}

async function readJsonBody(req: IncomingMessage, maxBytes = 64 * 1024): Promise<unknown> {
  const raw = Buffer.from(await readRawBody(req, maxBytes)).toString("utf8").trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw) as unknown;
  } catch {
    throw new RequestError(400, "invalid json body");
  }
}

async function drainBody(req: IncomingMessage, maxBytes = 64 * 1024 * 1024): Promise<void> {
  await readRawBody(req, maxBytes);
}

async function readMultipartUpload(req: IncomingMessage): Promise<{ fileName: string; content: Uint8Array }> {
  const contentType = req.headers?.["content-type"];
  const boundaryMatch = contentType?.match(/boundary=([^;]+)/);
  if (!boundaryMatch) {
    throw new RequestError(400, "multipart boundary is required");
  }

  const boundary = `--${boundaryMatch[1]}`;
  const raw = Buffer.from(await readRawBody(req, 32 * 1024 * 1024)).toString("binary");
  const parts = raw.split(boundary).map((part) => part.trim()).filter(Boolean).filter((part) => part !== "--");
  for (const part of parts) {
    const [headerBlock, bodyBlock] = part.split("\r\n\r\n");
    if (!headerBlock || !bodyBlock) continue;
    const disposition = headerBlock.split("\r\n").find((line) => line.toLowerCase().startsWith("content-disposition"));
    const fileNameMatch = disposition?.match(/filename="([^"]+)"/);
    if (!fileNameMatch) continue;
    const content = bodyBlock.replace(/\r\n--$/, "").replace(/\r\n$/, "");
    return {
      fileName: fileNameMatch[1],
      content: Buffer.from(content, "binary")
    };
  }

  throw new RequestError(400, "multipart file field is required");
}

function isAuthorized(req: IncomingMessage): boolean {
  const required = config.browserbaseApiKey ?? config.browserServiceAccessToken;
  if (!required) return true;
  const bearer = req.headers?.authorization;
  const bbHeader = req.headers?.["x-bb-api-key"] ?? req.headers?.["x-browserbase-api-key"];
  return bearer === `Bearer ${required}` || bbHeader === required;
}

function getSigningKey(req: IncomingMessage): string | undefined {
  return req.headers?.["x-bb-signing-key"] ?? getQuery(req.url).get("token") ?? undefined;
}

function webdriverNotFound(kind = "webdriver session not found") {
  return { value: { error: "invalid session id", message: kind } };
}

function webdriverRespond<T>(res: JsonResponse, value: T | undefined, notFoundMessage?: string) {
  return sendJson(
    res,
    value !== undefined ? 200 : 404,
    value !== undefined ? { value } : webdriverNotFound(notFoundMessage)
  );
}

function webdriverRespondOk(res: JsonResponse, ok: boolean, notFoundMessage?: string) {
  return sendJson(
    res,
    ok ? 200 : 404,
    ok ? { value: null } : webdriverNotFound(notFoundMessage)
  );
}

async function sessionMissingPayload(sessionId: string, targetMissingMessage: string) {
  const session = await manager.getSession(sessionId);
  return { message: session?.status === "active" ? targetMissingMessage : "session not found" };
}

const server = createServer(async (req, res) => {
  const response = res as unknown as JsonResponse;
  try {
    await browserbaseReady;

    if (req.url === "/health" && req.method === "GET") {
      return sendJson(response, 200, {
        ok: true,
        service: "browser-service",
        runtime: config.browserServiceRuntime
      });
    }

    const segments = getSegments(req.url);
    const isWebDriverRoute = segments[0] === "v1" && segments[1] === "sessions" && segments[3] === "webdriver";
    const isContextUploadRoute = segments[0] === "v1" && segments[1] === "contexts" && segments[3] === "upload";
    if (!isWebDriverRoute && !isContextUploadRoute && !isAuthorized(req)) return sendJson(response, 401, { message: "unauthorized" });

    if (segments[0] === "v1" && segments[1] === "sessions") {
      if (segments.length === 2 && req.method === "POST") {
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        try {
          return sendJson(response, 201, await browserbase.createSession(body, req));
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (
            message.startsWith("context not found:") ||
            message.startsWith("unsupported region:") ||
            message.startsWith("timeout must be between")
          ) {
            const status = message.startsWith("context not found:") ? 404 : 400;
            return sendJson(response, status, { message });
          }
          throw error;
        }
      }

      if (segments.length === 2 && req.method === "GET") {
        const query = getQuery(req.url);
        try {
          return sendJson(
            response,
            200,
            await browserbase.listSessions(
              req,
              query.get("status") ?? undefined,
              query.get("projectId") ?? undefined,
              query.get("q") ?? undefined
            )
          );
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          if (message.startsWith("unsupported metadata query:")) {
            return sendJson(response, 400, { message });
          }
          throw error;
        }
      }

      const sessionId = segments[2];
      if (!sessionId) return sendJson(response, 404, { message: "session not found" });

      if (segments.length === 3 && req.method === "GET") {
        const session = await browserbase.getSession(sessionId, req);
        return sendJson(response, session ? 200 : 404, session ?? { message: "session not found" });
      }

      if (segments.length === 3 && (req.method === "POST" || req.method === "PATCH")) {
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        const session = await browserbase.updateSession(sessionId, body, req);
        return sendJson(response, session ? 200 : 404, session ?? { message: "session not found" });
      }

      if (segments.length === 4 && segments[3] === "debug" && req.method === "GET") {
        const debug = await browserbase.getDebugUrls(sessionId, req);
        return sendJson(response, debug ? 200 : 404, debug ?? { message: "session not found" });
      }

      if (segments.length === 4 && segments[3] === "live_urls" && req.method === "GET") {
        const debug = await browserbase.getDebugUrls(sessionId, req);
        return sendJson(response, debug ? 200 : 404, debug ?? { message: "session not found" });
      }

      if (segments.length === 4 && segments[3] === "logs" && req.method === "GET") {
        const logs = await browserbase.listLogs(sessionId);
        return sendJson(response, logs ? 200 : 404, logs ?? { message: "session not found" });
      }

      if (segments.length === 4 && segments[3] === "recording" && req.method === "GET") {
        const recording = await browserbase.getRecording(sessionId);
        return sendJson(response, recording ? 200 : 404, recording ?? { message: "session not found" });
      }

      if (segments.length === 4 && segments[3] === "downloads" && req.method === "GET") {
        const archive = await browserbase.getDownloadsArchive(sessionId);
        if (!archive) return sendJson(response, 404, { message: "session not found" });
        return sendBinary(response, 200, "application/zip", archive, `browserbase-session-${sessionId}-downloads.zip`);
      }

      if (segments.length === 4 && segments[3] === "uploads" && req.method === "POST") {
        const upload = await readMultipartUpload(req);
        const saved = await browserbase.uploadFile(sessionId, upload.fileName, upload.content);
        return sendJson(response, saved ? 201 : 404, saved ?? { message: "session not found" });
      }

      if (segments.length === 6 && segments[3] === "debug" && segments[4] === "pages" && req.method === "GET") {
        const page = await browserbase.renderLivePage(sessionId, segments[5] as string);
        if (!page) return sendJson(response, 404, { message: "page not found" });
        return sendHtml(response, 200, page);
      }

      if (segments.length === 7 && segments[3] === "debug" && segments[4] === "pages" && segments[6] === "screenshot" && req.method === "GET") {
        const image = await browserbase.captureLiveScreenshot(sessionId, segments[5] as string);
        if (!image) return sendJson(response, 404, { message: "page not found" });
        return sendBinary(response, 200, "image/png", image);
      }

      if (segments.length === 4 && segments[3] === "connect" && req.method === "GET") {
        return sendJson(response, 426, {
          message: "use websocket upgrade for this endpoint",
          hint: "connect your CDP client to the returned connectUrl"
        });
      }

      if (segments.length >= 4 && segments[3] === "webdriver") {
        const authorized = await browserbase.authorizeWebDriverSession(sessionId, getSigningKey(req));
        if (!authorized) {
          return sendJson(response, 401, { value: { error: "invalid argument", message: "invalid signing key" } });
        }

        if (segments.length === 4 && req.method === "GET") {
          const status = await browserbase.getWebDriverStatus(sessionId);
          return sendJson(
            response,
            status ? 200 : 404,
            status ? { value: status } : { value: { error: "invalid session id", message: "session not found" } }
          );
        }

        if (segments.length === 5 && segments[4] === "status" && req.method === "GET") {
          const status = await browserbase.getWebDriverStatus(sessionId);
          return sendJson(
            response,
            status ? 200 : 404,
            status ? { value: status } : { value: { error: "invalid session id", message: "session not found" } }
          );
        }

        if (segments.length === 5 && segments[4] === "session" && req.method === "POST") {
          const webdriverSession = await browserbase.createWebDriverSession(sessionId);
          if (!webdriverSession) {
            return sendJson(response, 404, { value: { error: "invalid session id", message: "session not found" } });
          }
          return sendJson(response, 200, { value: webdriverSession });
        }

        const webdriverSessionId = segments[5];
        if (!webdriverSessionId) {
          return sendJson(response, 404, { value: { error: "invalid session id", message: "webdriver session not found" } });
        }

        if (segments.length === 6 && segments[4] === "session" && req.method === "DELETE") {
          const deleted = await browserbase.deleteWebDriverSession(sessionId, webdriverSessionId);
          return sendJson(
            response,
            deleted ? 200 : 404,
            deleted ? { value: null } : { value: { error: "invalid session id", message: "webdriver session not found" } }
          );
        }

        if (segments.length === 7 && segments[4] === "session" && segments[6] === "title" && req.method === "GET") {
          const title = await browserbase.getWebDriverTitle(sessionId, webdriverSessionId);
          return webdriverRespond(response, title);
        }

        if (segments.length === 7 && segments[4] === "session" && segments[6] === "url" && req.method === "GET") {
          const currentUrl = await browserbase.getWebDriverCurrentUrl(sessionId, webdriverSessionId);
          return webdriverRespond(response, currentUrl);
        }

        if (segments.length === 7 && segments[4] === "session" && segments[6] === "url" && req.method === "POST") {
          const body = (await readJsonBody(req)) as { url?: string };
          if (!body.url?.trim()) {
            return sendJson(response, 400, { value: { error: "invalid argument", message: "url is required" } });
          }
          const ok = await browserbase.webDriverNavigate(sessionId, webdriverSessionId, body.url);
          return webdriverRespondOk(response, ok);
        }

        if (segments.length === 7 && segments[4] === "session" && segments[6] === "back" && req.method === "POST") {
          const url = await browserbase.webDriverGoBack(sessionId, webdriverSessionId);
          return webdriverRespondOk(response, url !== undefined);
        }

        if (segments.length === 7 && segments[4] === "session" && segments[6] === "forward" && req.method === "POST") {
          const url = await browserbase.webDriverGoForward(sessionId, webdriverSessionId);
          return webdriverRespondOk(response, url !== undefined);
        }

        if (segments.length === 7 && segments[4] === "session" && segments[6] === "refresh" && req.method === "POST") {
          const url = await browserbase.webDriverRefresh(sessionId, webdriverSessionId);
          return webdriverRespondOk(response, url !== undefined);
        }

        if (segments.length === 7 && segments[4] === "session" && segments[6] === "cookie" && req.method === "GET") {
          const cookies = await browserbase.getWebDriverCookies(sessionId, webdriverSessionId);
          return sendJson(
            response,
            cookies !== undefined ? 200 : 404,
            cookies !== undefined ? { value: cookies } : { value: { error: "invalid session id", message: "webdriver session not found" } }
          );
        }

        if (segments.length === 7 && segments[4] === "session" && segments[6] === "cookie" && req.method === "POST") {
          const body = (await readJsonBody(req)) as { cookie?: Record<string, unknown> };
          const cookie = body.cookie as Record<string, unknown> | undefined;
          if (!cookie?.name || !cookie?.value) {
            return sendJson(response, 400, { value: { error: "invalid argument", message: "cookie name and value are required" } });
          }
          const ok = await browserbase.addWebDriverCookie(sessionId, webdriverSessionId, cookie as never);
          return sendJson(
            response,
            ok ? 200 : 404,
            ok ? { value: null } : { value: { error: "invalid session id", message: "webdriver session not found" } }
          );
        }

        if (segments.length === 7 && segments[4] === "session" && segments[6] === "cookie" && req.method === "DELETE") {
          const ok = await browserbase.deleteAllWebDriverCookies(sessionId, webdriverSessionId);
          return sendJson(
            response,
            ok ? 200 : 404,
            ok ? { value: null } : { value: { error: "invalid session id", message: "webdriver session not found" } }
          );
        }

        if (segments.length === 8 && segments[4] === "session" && segments[6] === "cookie" && req.method === "GET") {
          const cookies = await browserbase.getWebDriverCookies(sessionId, webdriverSessionId);
          const cookie = cookies?.find((item) => item.name === segments[7]);
          return sendJson(
            response,
            cookies !== undefined ? 200 : 404,
            cookies !== undefined ? { value: cookie ?? null } : { value: { error: "invalid session id", message: "webdriver session not found" } }
          );
        }

        if (segments.length === 8 && segments[4] === "session" && segments[6] === "cookie" && req.method === "DELETE") {
          const ok = await browserbase.deleteWebDriverCookie(sessionId, webdriverSessionId, segments[7] as string);
          return sendJson(
            response,
            ok ? 200 : 404,
            ok ? { value: null } : { value: { error: "invalid session id", message: "webdriver session not found" } }
          );
        }

        if (segments.length === 7 && segments[4] === "session" && segments[6] === "timeouts" && req.method === "GET") {
          const timeouts = await browserbase.getWebDriverTimeouts(sessionId, webdriverSessionId);
          return sendJson(
            response,
            timeouts ? 200 : 404,
            timeouts ? { value: timeouts } : { value: { error: "invalid session id", message: "webdriver session not found" } }
          );
        }

        if (segments.length === 7 && segments[4] === "session" && segments[6] === "timeouts" && req.method === "POST") {
          const body = (await readJsonBody(req)) as Partial<{ script: number; pageLoad: number; implicit: number }>;
          const updated = await browserbase.setWebDriverTimeouts(sessionId, webdriverSessionId, body);
          return sendJson(
            response,
            updated ? 200 : 404,
            updated ? { value: null } : { value: { error: "invalid session id", message: "webdriver session not found" } }
          );
        }

        if (segments.length === 8 && segments[4] === "session" && segments[6] === "window" && segments[7] === "rect" && req.method === "GET") {
          const rect = await browserbase.getWebDriverWindowRect(sessionId, webdriverSessionId);
          return sendJson(
            response,
            rect ? 200 : 404,
            rect ? { value: rect } : { value: { error: "invalid session id", message: "webdriver session not found" } }
          );
        }

        if (segments.length === 8 && segments[4] === "session" && segments[6] === "window" && segments[7] === "rect" && req.method === "POST") {
          const body = (await readJsonBody(req)) as { x?: number; y?: number; width?: number; height?: number };
          const rect = await browserbase.setWebDriverWindowRect(sessionId, webdriverSessionId, body);
          return sendJson(
            response,
            rect ? 200 : 404,
            rect ? { value: rect } : { value: { error: "invalid session id", message: "webdriver session not found" } }
          );
        }

        if (segments.length === 7 && segments[4] === "session" && segments[6] === "window" && req.method === "GET") {
          const handle = await browserbase.getWebDriverCurrentWindowHandle(sessionId, webdriverSessionId);
          return sendJson(
            response,
            handle !== undefined ? 200 : 404,
            handle !== undefined ? { value: handle } : { value: { error: "invalid session id", message: "webdriver session not found" } }
          );
        }

        if (segments.length === 8 && segments[4] === "session" && segments[6] === "window" && segments[7] === "handles" && req.method === "GET") {
          const handles = await browserbase.getWebDriverWindowHandles(sessionId, webdriverSessionId);
          return sendJson(
            response,
            handles !== undefined ? 200 : 404,
            handles !== undefined ? { value: handles } : { value: { error: "invalid session id", message: "webdriver session not found" } }
          );
        }

        if (segments.length === 7 && segments[4] === "session" && segments[6] === "window" && req.method === "POST") {
          const body = (await readJsonBody(req)) as { handle?: string; name?: string };
          const handle = body.handle ?? body.name;
          if (!handle?.trim()) {
            return sendJson(response, 400, { value: { error: "invalid argument", message: "window handle is required" } });
          }
          const ok = await browserbase.switchWebDriverWindow(sessionId, webdriverSessionId, handle);
          return sendJson(
            response,
            ok ? 200 : 404,
            ok ? { value: null } : { value: { error: "no such window", message: "window not found" } }
          );
        }

        if (segments.length === 8 && segments[4] === "session" && segments[6] === "window" && segments[7] === "new" && req.method === "POST") {
          const body = (await readJsonBody(req)) as { type?: string };
          const created = await browserbase.createWebDriverWindow(sessionId, webdriverSessionId, body.type ?? "tab");
          return sendJson(
            response,
            created ? 200 : 404,
            created ? { value: created } : { value: { error: "invalid session id", message: "webdriver session not found" } }
          );
        }

        if (segments.length === 8 && segments[4] === "session" && segments[6] === "window" && segments[7] === "maximize" && req.method === "POST") {
          const rect = await browserbase.maximizeWebDriverWindow(sessionId, webdriverSessionId);
          return sendJson(
            response,
            rect ? 200 : 404,
            rect ? { value: rect } : { value: { error: "invalid session id", message: "webdriver session not found" } }
          );
        }

        if (segments.length === 8 && segments[4] === "session" && segments[6] === "window" && segments[7] === "minimize" && req.method === "POST") {
          const rect = await browserbase.minimizeWebDriverWindow(sessionId, webdriverSessionId);
          return sendJson(
            response,
            rect ? 200 : 404,
            rect ? { value: rect } : { value: { error: "invalid session id", message: "webdriver session not found" } }
          );
        }

        if (segments.length === 8 && segments[4] === "session" && segments[6] === "window" && segments[7] === "fullscreen" && req.method === "POST") {
          const rect = await browserbase.fullscreenWebDriverWindow(sessionId, webdriverSessionId);
          return sendJson(
            response,
            rect ? 200 : 404,
            rect ? { value: rect } : { value: { error: "invalid session id", message: "webdriver session not found" } }
          );
        }

        if (segments.length === 7 && segments[4] === "session" && segments[6] === "window" && req.method === "DELETE") {
          const handles = await browserbase.closeWebDriverWindow(sessionId, webdriverSessionId);
          return sendJson(
            response,
            handles !== undefined ? 200 : 404,
            handles !== undefined ? { value: handles } : { value: { error: "invalid session id", message: "webdriver session not found" } }
          );
        }

        if (segments.length === 8 && segments[4] === "session" && segments[6] === "element" && segments[7] === "active" && req.method === "GET") {
          const element = await browserbase.getWebDriverActiveElement(sessionId, webdriverSessionId);
          return sendJson(
            response,
            element ? 200 : 404,
            element ? { value: element } : { value: { error: "no such element", message: "element not found" } }
          );
        }

        if (segments.length === 7 && segments[4] === "session" && segments[6] === "frame" && req.method === "POST") {
          const body = (await readJsonBody(req)) as { id?: unknown };
          const ok = await browserbase.switchWebDriverFrame(sessionId, webdriverSessionId, Object.prototype.hasOwnProperty.call(body, "id") ? body.id : null);
          return sendJson(
            response,
            ok ? 200 : 404,
            ok ? { value: null } : { value: { error: "no such frame", message: "frame not found" } }
          );
        }

        if (segments.length === 8 && segments[4] === "session" && segments[6] === "frame" && segments[7] === "parent" && req.method === "POST") {
          const ok = await browserbase.switchWebDriverParentFrame(sessionId, webdriverSessionId);
          return sendJson(
            response,
            ok ? 200 : 404,
            ok ? { value: null } : { value: { error: "no such frame", message: "frame not found" } }
          );
        }

        if (segments.length === 7 && segments[4] === "session" && segments[6] === "source" && req.method === "GET") {
          const source = await browserbase.getWebDriverPageSource(sessionId, webdriverSessionId);
          return sendJson(
            response,
            source !== undefined ? 200 : 404,
            source !== undefined ? { value: source } : { value: { error: "invalid session id", message: "webdriver session not found" } }
          );
        }

        if (segments.length === 7 && segments[4] === "session" && segments[6] === "screenshot" && req.method === "GET") {
          const image = await browserbase.getWebDriverScreenshot(sessionId, webdriverSessionId);
          return sendJson(
            response,
            image !== undefined ? 200 : 404,
            image !== undefined ? { value: image } : { value: { error: "invalid session id", message: "webdriver session not found" } }
          );
        }

        if (segments.length === 7 && segments[4] === "session" && segments[6] === "element" && req.method === "POST") {
          const body = (await readJsonBody(req)) as { using?: string; value?: string };
          if (!body.using?.trim() || !body.value?.trim()) {
            return sendJson(response, 400, { value: { error: "invalid argument", message: "using and value are required" } });
          }
          const elements = await browserbase.findWebDriverElements(sessionId, webdriverSessionId, body.using, body.value);
          const [first] = elements ?? [];
          return sendJson(
            response,
            first ? 200 : 404,
            first ? { value: first } : { value: { error: "no such element", message: "element not found" } }
          );
        }

        if (segments.length === 7 && segments[4] === "session" && segments[6] === "elements" && req.method === "POST") {
          const body = (await readJsonBody(req)) as { using?: string; value?: string };
          if (!body.using?.trim() || !body.value?.trim()) {
            return sendJson(response, 400, { value: { error: "invalid argument", message: "using and value are required" } });
          }
          const elements = await browserbase.findWebDriverElements(sessionId, webdriverSessionId, body.using, body.value);
          return sendJson(response, 200, { value: elements ?? [] });
        }

        const elementId = segments[7];
        if (segments.length >= 8 && segments[4] === "session" && segments[6] === "element" && !elementId) {
          return sendJson(response, 404, { value: { error: "no such element", message: "element not found" } });
        }

        if (segments.length === 9 && segments[4] === "session" && segments[6] === "element" && segments[8] === "element" && req.method === "POST") {
          const body = (await readJsonBody(req)) as { using?: string; value?: string };
          if (!body.using?.trim() || !body.value?.trim()) {
            return sendJson(response, 400, { value: { error: "invalid argument", message: "using and value are required" } });
          }
          const elements = await browserbase.findChildWebDriverElements(sessionId, webdriverSessionId, elementId as string, body.using, body.value);
          const [first] = elements ?? [];
          return sendJson(
            response,
            first ? 200 : 404,
            first ? { value: first } : { value: { error: "no such element", message: "element not found" } }
          );
        }

        if (segments.length === 9 && segments[4] === "session" && segments[6] === "element" && segments[8] === "elements" && req.method === "POST") {
          const body = (await readJsonBody(req)) as { using?: string; value?: string };
          if (!body.using?.trim() || !body.value?.trim()) {
            return sendJson(response, 400, { value: { error: "invalid argument", message: "using and value are required" } });
          }
          const elements = await browserbase.findChildWebDriverElements(sessionId, webdriverSessionId, elementId as string, body.using, body.value);
          return sendJson(response, 200, { value: elements ?? [] });
        }

        if (segments.length === 9 && segments[4] === "session" && segments[6] === "element" && segments[8] === "text" && req.method === "GET") {
          const text = await browserbase.getWebDriverElementText(sessionId, webdriverSessionId, elementId as string);
          return sendJson(
            response,
            text !== undefined ? 200 : 404,
            text !== undefined ? { value: text } : { value: { error: "no such element", message: "element not found" } }
          );
        }

        if (segments.length === 9 && segments[4] === "session" && segments[6] === "element" && segments[8] === "name" && req.method === "GET") {
          const tagName = await browserbase.getWebDriverElementTagName(sessionId, webdriverSessionId, elementId as string);
          return sendJson(
            response,
            tagName !== undefined ? 200 : 404,
            tagName !== undefined ? { value: tagName } : { value: { error: "no such element", message: "element not found" } }
          );
        }

        if (segments.length === 10 && segments[4] === "session" && segments[6] === "element" && segments[8] === "attribute" && req.method === "GET") {
          const attribute = await browserbase.getWebDriverElementAttribute(sessionId, webdriverSessionId, elementId as string, segments[9] as string);
          return sendJson(
            response,
            attribute !== undefined ? 200 : 404,
            attribute !== undefined ? { value: attribute } : { value: { error: "no such element", message: "element not found" } }
          );
        }

        if (segments.length === 9 && segments[4] === "session" && segments[6] === "element" && segments[8] === "click" && req.method === "POST") {
          const clicked = await browserbase.clickWebDriverElement(sessionId, webdriverSessionId, elementId as string);
          return sendJson(
            response,
            clicked ? 200 : 404,
            clicked ? { value: null } : { value: { error: "no such element", message: "element not found" } }
          );
        }

        if (segments.length === 9 && segments[4] === "session" && segments[6] === "element" && segments[8] === "clear" && req.method === "POST") {
          const cleared = await browserbase.clearWebDriverElement(sessionId, webdriverSessionId, elementId as string);
          return sendJson(
            response,
            cleared ? 200 : 404,
            cleared ? { value: null } : { value: { error: "no such element", message: "element not found" } }
          );
        }

        if (segments.length === 9 && segments[4] === "session" && segments[6] === "element" && segments[8] === "value" && req.method === "POST") {
          const body = (await readJsonBody(req)) as { text?: string; value?: string[] };
          const text = body.text ?? (body.value ?? []).join("");
          const typed = await browserbase.typeIntoWebDriverElement(sessionId, webdriverSessionId, elementId as string, text);
          return sendJson(
            response,
            typed ? 200 : 404,
            typed ? { value: null } : { value: { error: "no such element", message: "element not found" } }
          );
        }

        if (segments.length === 8 && segments[4] === "session" && segments[6] === "execute" && segments[7] === "sync" && req.method === "POST") {
          const body = (await readJsonBody(req)) as { script?: string; args?: unknown[] };
          if (!body.script?.trim()) {
            return sendJson(response, 400, { value: { error: "invalid argument", message: "script is required" } });
          }
          const executed = await browserbase.executeWebDriverScript(sessionId, webdriverSessionId, body.script, body.args ?? []);
          return sendJson(
            response,
            executed.ok ? 200 : 404,
            executed.ok ? { value: executed.value } : { value: { error: "unknown command", message: "unsupported execute script command" } }
          );
        }

        if (segments.length === 8 && segments[4] === "session" && segments[6] === "execute" && segments[7] === "async" && req.method === "POST") {
          const body = (await readJsonBody(req)) as { script?: string; args?: unknown[] };
          if (!body.script?.trim()) {
            return sendJson(response, 400, { value: { error: "invalid argument", message: "script is required" } });
          }
          const executed = await browserbase.executeWebDriverAsyncScript(sessionId, webdriverSessionId, body.script, body.args ?? []);
          return sendJson(
            response,
            executed.ok ? 200 : 404,
            executed.ok ? { value: executed.value } : { value: { error: "unknown command", message: "unsupported async script command" } }
          );
        }

        return sendJson(response, 404, { value: { error: "unknown command", message: "unsupported webdriver command" } });
      }
    }

    if (segments[0] === "v1" && segments[1] === "contexts") {
      if (segments.length === 2 && req.method === "POST") {
        const body = (await readJsonBody(req)) as Record<string, unknown>;
        return sendJson(response, 201, await browserbase.createContext(body, req));
      }

      if (segments.length === 2 && req.method === "GET") {
        return sendJson(response, 200, await browserbase.listContexts());
      }

      const contextId = segments[2];
      if (!contextId) return sendJson(response, 404, { message: "context not found" });

      if (segments.length === 3 && (req.method === "POST" || req.method === "PATCH")) {
        const updated = await browserbase.updateContext(contextId, req);
        return sendJson(response, updated ? 200 : 404, updated ?? { message: "context not found" });
      }

      if (segments.length === 3 && req.method === "GET") {
        const context = await browserbase.getContext(contextId);
        return sendJson(response, context ? 200 : 404, context ?? { message: "context not found" });
      }

      if (segments.length === 3 && req.method === "DELETE") {
        const deleted = await browserbase.deleteContext(contextId);
        return sendJson(response, deleted ? 204 : 404, deleted ? null : { message: "context not found" });
      }

      if (segments.length === 4 && segments[3] === "upload" && (req.method === "PUT" || req.method === "POST")) {
        const authorized = await browserbase.authorizeContextUpload(contextId, getQuery(req.url).get("token") ?? undefined);
        if (!authorized) {
          return sendJson(response, 401, { message: "invalid context upload token" });
        }
        const content = await readRawBody(req, 128 * 1024 * 1024);
        const accepted = await browserbase.ingestContextUpload(contextId, content);
        return sendJson(response, accepted ? 204 : 404, accepted ? null : { message: "context not found" });
      }
    }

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

    if (segments.length === 3 && segments[2] === "back" && req.method === "POST") {
      const url = await manager.goBack(sessionId);
      return sendJson(response, url !== undefined ? 200 : 404, url !== undefined ? { ok: true } : { message: "session not found" });
    }

    if (segments.length === 3 && segments[2] === "forward" && req.method === "POST") {
      const url = await manager.goForward(sessionId);
      return sendJson(response, url !== undefined ? 200 : 404, url !== undefined ? { ok: true } : { message: "session not found" });
    }

    if (segments.length === 3 && segments[2] === "refresh" && req.method === "POST") {
      const url = await manager.refresh(sessionId);
      return sendJson(response, url !== undefined ? 200 : 404, url !== undefined ? { ok: true } : { message: "session not found" });
    }

    if (segments.length === 3 && segments[2] === "click" && req.method === "POST") {
      const body = (await readJsonBody(req)) as { selector?: string };
      if (!body.selector?.trim()) return sendJson(response, 400, { message: "selector is required" });
      const ok = await manager.click(sessionId, body.selector);
      return sendJson(response, ok ? 200 : 404, ok ? { ok: true } : await sessionMissingPayload(sessionId, "selector not found"));
    }

    if (segments.length === 3 && segments[2] === "type" && req.method === "POST") {
      const body = (await readJsonBody(req)) as { selector?: string; text?: string };
      if (!body.selector?.trim()) return sendJson(response, 400, { message: "selector is required" });
      if (typeof body.text !== "string") return sendJson(response, 400, { message: "text is required" });
      const ok = await manager.type(sessionId, body.selector, body.text);
      return sendJson(response, ok ? 200 : 404, ok ? { ok: true } : await sessionMissingPayload(sessionId, "selector not found"));
    }

    if (segments.length === 3 && segments[2] === "press" && req.method === "POST") {
      const body = (await readJsonBody(req)) as { selector?: string; key?: string };
      if (!body.selector?.trim()) return sendJson(response, 400, { message: "selector is required" });
      if (!body.key?.trim()) return sendJson(response, 400, { message: "key is required" });
      const ok = await manager.press(sessionId, body.selector, body.key);
      return sendJson(response, ok ? 200 : 404, ok ? { ok: true } : await sessionMissingPayload(sessionId, "selector not found"));
    }

    if (segments.length === 3 && segments[2] === "read" && req.method === "POST") {
      const body = (await readJsonBody(req)) as {
        selector?: string;
        field?: "text" | "value" | "href" | "html" | "attribute";
        attribute?: string;
      };
      if (!body.selector?.trim()) return sendJson(response, 400, { message: "selector is required" });
      if (!body.field) return sendJson(response, 400, { message: "field is required" });
      const value = await manager.read(sessionId, body.selector, body.field, body.attribute);
      return sendJson(
        response,
        value !== undefined ? 200 : 404,
        value !== undefined ? { value } : await sessionMissingPayload(sessionId, "selector not found")
      );
    }

    if (segments.length === 3 && segments[2] === "read-many" && req.method === "POST") {
      const body = (await readJsonBody(req)) as {
        items?: Array<{ selector: string; field: "text" | "value" | "href" | "html" | "attribute"; attribute?: string }>;
      };
      if (!Array.isArray(body.items) || body.items.length === 0) {
        return sendJson(response, 400, { message: "items is required" });
      }
      const values = await manager.readMany(sessionId, body.items);
      return sendJson(response, values ? 200 : 404, values ? { values } : { message: "session not found" });
    }

    if (segments.length === 3 && segments[2] === "screenshot" && req.method === "GET") {
      const fullPage = getQuery(req.url).get("fullPage") === "1";
      const image = await manager.captureScreenshot(sessionId, undefined, { fullPage });
      if (!image) {
        return sendJson(response, 404, { message: "session not found" });
      }
      return sendBinary(response, 200, "image/png", image);
    }

    if (segments.length === 3 && segments[2] === "snapshot" && req.method === "GET") {
      const snapshot = await manager.snapshot(sessionId);
      return sendJson(response, snapshot ? 200 : 404, snapshot ?? { message: "session not found" });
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
  on(event: "upgrade", listener: (req: IncomingMessage, socket: { write(data: string): void; end(): void }, head: Uint8Array) => void): void;
};

const proxyWebSocketServer = new WebSocketServer({ noServer: true });

function wireBrowserbaseProxy(sessionId: string, clientSocket: WebSocket, targetUrl: string): void {
  const upstreamSocket = new WebSocket(targetUrl);
  let closed = false;
  const pendingClientMessages: Array<{ data: Uint8Array | string; isBinary: boolean }> = [];

  const finish = () => {
    if (closed) return;
    closed = true;
    void browserbase.noteProxyClose(sessionId);
  };

  upstreamSocket.on("open", () => {
    browserbase.noteProxyOpen(sessionId);
    for (const message of pendingClientMessages.splice(0)) {
      const size = typeof message.data === "string" ? Buffer.from(message.data).length : message.data.length;
      browserbase.noteProxyTraffic(sessionId, size);
      upstreamSocket.send(message.data, { binary: message.isBinary });
    }
  });

  clientSocket.on("message", (data: Uint8Array | string, isBinary: boolean) => {
    browserbase.recordProxyClientMessage(sessionId, data);
    if (upstreamSocket.readyState !== WebSocket.OPEN) {
      pendingClientMessages.push({ data, isBinary });
      return;
    }
    const size = typeof data === "string" ? Buffer.from(data).length : data.length;
    browserbase.noteProxyTraffic(sessionId, size);
    upstreamSocket.send(data, { binary: isBinary });
  });

  upstreamSocket.on("message", (data: Uint8Array | string, isBinary: boolean) => {
    browserbase.recordProxyServerMessage(sessionId, data);
    if (clientSocket.readyState !== WebSocket.OPEN) return;
    const size = typeof data === "string" ? Buffer.from(data).length : data.length;
    browserbase.noteProxyTraffic(sessionId, size);
    clientSocket.send(data, { binary: isBinary });
  });

  clientSocket.on("close", () => {
    if (upstreamSocket.readyState === WebSocket.OPEN || upstreamSocket.readyState === WebSocket.CONNECTING) {
      upstreamSocket.close();
    }
    finish();
  });

  upstreamSocket.on("close", () => {
    if (clientSocket.readyState === WebSocket.OPEN || clientSocket.readyState === WebSocket.CONNECTING) {
      clientSocket.close();
    }
    finish();
  });

  clientSocket.on("error", () => {
    if (upstreamSocket.readyState === WebSocket.OPEN || upstreamSocket.readyState === WebSocket.CONNECTING) {
      upstreamSocket.close();
    }
    finish();
  });

  upstreamSocket.on("error", () => {
    if (clientSocket.readyState === WebSocket.OPEN || clientSocket.readyState === WebSocket.CONNECTING) {
      clientSocket.close(1011, "upstream websocket error");
    }
    finish();
  });
}

upgradeServer.on("upgrade", (req, socket, head) => {
  const segments = getSegments(req.url);
  const isBrowserbaseConnectRoute = segments[0] === "v1" && segments[1] === "sessions" && segments.length === 4 && segments[3] === "connect";
  if (isBrowserbaseConnectRoute) {
    void (async () => {
      await browserbaseReady;
      const token = getQuery(req.url).get("token") ?? undefined;
      const target = await browserbase.resolveProxyTarget(segments[2] as string, token);
      if (!target) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.end();
        return;
      }

      proxyWebSocketServer.handleUpgrade(req, socket as never, head, (clientSocket: WebSocket) => {
        wireBrowserbaseProxy(segments[2] as string, clientSocket, target.targetUrl);
      });
    })();
    return;
  }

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
  logger.info("browser service started", { port, runtime: config.browserServiceRuntime });
});
